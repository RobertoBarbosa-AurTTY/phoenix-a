/**
 * Sync with the user's other computers (lib/sync.ts). When it runs:
 * - when the app opens;
 * - a few seconds after a synced setting changes;
 * - when a local agent/flow/ticket file changed (checked every 20 s, no network);
 * - every 10 min while the window has focus, to bring in the other machines' changes.
 * Neon suspends the database when idle, so there is no constant polling.
 */
import { useEffect, useRef, useState } from "react";
import { SYNCED_SETTINGS, type SyncedSettings, defaultEngine, syncConfigured } from "../../lib/sync.js";
import { applySyncedFree } from "../../lib/freeQuota.js";

const engine = () => defaultEngine();
import { relativeTime } from "../../lib/system.js";
import type { AppState } from "../../state/types.js";
import type { Agents } from "./useAgents.js";
import type { AppCore } from "./useAppCore.js";
import type { Flows } from "./useFlows.js";
import type { Sessions } from "./useSessions.js";
import type { Tickets } from "./useTickets.js";
import type { ViewState } from "./useViewState.js";

export type SyncStatus = "off" | "idle" | "running" | "error";

const REMOTE_EVERY = 10 * 60_000;
const LOCAL_CHECK = 20_000;
const pick = (s: AppState): SyncedSettings => Object.fromEntries(SYNCED_SETTINGS.map((k) => [k, s[k]]));

/** Settings that restart idle sessions when they change (they go into the backend's arguments). */
const LABEL: Record<string, string> = { theme: "theme", defaultModel: "default model", effort: "effort", details: "details", agent: "agent", redact: "filter", tickets: "tickets", prune: "economy" };

const SESSION_KEYS = new Set(["effort", "agent", "redact", "tickets", "prune"]);

export function useSync(core: AppCore, view: ViewState, deps: { sessions: Sessions; agents: Agents; flows: Flows; tickets: Tickets }) {
  const { state, stateRef, dispatch, notice } = core;
  const [status, setStatus] = useState<SyncStatus>(syncConfigured() ? "idle" : "off");
  const [error, setError] = useState<string>();
  const running = useRef(false);
  const again = useRef(false);
  const lastRemote = useRef(0);
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);
  const depsRef = useRef(deps);
  depsRef.current = deps;

  /** `manual`: from /sync, reports the result even when nothing changed. */
  async function sync(manual = false) {
    if (!syncConfigured()) {
      setStatus("off");
      if (manual) notice("sync off: missing ~/.config/phoenix-a/neon.url with the Neon connection string", "error");
      return;
    }
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    setStatus("running");
    try {
      const r = await engine().sync(pick(stateRef.current));
      lastRemote.current = Date.now();
      setError(undefined);
      setStatus("idle");
      const d = depsRef.current;
      const settings = Object.keys(r.settings);
      if (settings.length) {
        const s = { ...r.settings } as Record<string, unknown>;
        if (s.agent === null) s.agent = undefined;
        if (s.defaultModel === null) s.defaultModel = undefined;
        dispatch({ type: "apply-synced", settings: s });
        if (settings.some((k) => SESSION_KEYS.has(k))) d.sessions.restartIdleSessions();
      }
      if (r.pulled.agents) d.agents.reloadAgents();
      if (r.free) applySyncedFree(r.free.day, r.free.mine, r.free.others);
      if (r.pulled.flows) d.flows.reloadFlows();
      if (r.pulled.tickets) d.tickets.reloadTickets();
      const pulled = r.pulled.agents + r.pulled.flows + r.pulled.tickets + (r.secrets?.pulled ?? 0);
      const peer = engine().info().peer?.machine;
      if (settings.length || pulled) {
        const what = [
          settings.length ? `settings (${settings.map((k) => LABEL[k] ?? k).join(", ")})` : "",
          r.pulled.agents ? `${r.pulled.agents} agent(s)` : "",
          r.pulled.flows ? `${r.pulled.flows} flow(s)` : "",
          r.pulled.tickets ? `${r.pulled.tickets} ticket(s)` : "",
          r.secrets?.pulled ? `${r.secrets.pulled} API key(s)` : "",
        ].filter(Boolean);
        notice(`⟳ received${peer ? ` from ${peer}` : ""}: ${what.join(", ")}`);
      }
      if (r.secrets?.failed.length) {
        notice(`⟳ could not open ${r.secrets.failed.join(", ")} from the database: use the same neon.url as your other computers`, "error");
      }
      for (const c of r.conflicts) notice(`⟳ conflict: both versions were kept; the other one is in ${c}`, "error");
      if (manual) notice(statusText(r.pushed));
    } catch (err) {
      const msg = (err as Error).message || String(err);
      setError(msg);
      setStatus("error");
      if (manual) notice(`⟳ could not sync: ${msg} (keeping the local files)`, "error");
    } finally {
      running.current = false;
      if (again.current) {
        again.current = false;
        void sync();
      }
    }
  }

  const ago = (iso: string) => {
    const r = relativeTime(Date.parse(iso));
    return r.endsWith("min") ? `${r} ago` : r;
  };

  const statusText = (pushed?: number) => {
    const info = engine().info();
    const parts = [`⟳ this computer: ${info.machine}${engine().machineNamed() ? "" : " (system name; /sync name work changes it)"}`];
    if (pushed) parts.push(`${pushed} change(s) sent`);
    if (info.lastSync) parts.push(`last sync ${ago(info.lastSync)}`);
    if (info.peer) parts.push(`last change from another PC: ${info.peer.machine} ${ago(info.peer.at)}`);
    return parts.join(" · ");
  };

  /** /sync [name <x>] */
  function syncCommand(arg: string) {
    const m = arg.match(/^name\s+(.+)$/);
    if (m) {
      const err = engine().setMachineName(m[1]!);
      if (err) return notice(`invalid name: ${err}`, "error");
      notice(`⟳ this computer is now called "${engine().info().machine}" in sync`);
      return void sync();
    }
    if (arg) return notice("usage: /sync (sync now) · /sync name <work|personal|school>", "error");
    void sync(true);
  }

  // Open: first sync. Then the timers.
  useEffect(() => {
    void sync();
    const timer = setInterval(() => {
      if (!syncConfigured() || running.current) return;
      if (engine().localChanged()) return void sync();
      if (view.windowFocused.current && Date.now() - lastRemote.current > REMOTE_EVERY) void sync();
    }, LOCAL_CHECK);
    return () => {
      clearInterval(timer);
      clearTimeout(debounce.current);
    };
  }, []);

  // A synced setting changed here: send it a moment later (several changes go together).
  useEffect(() => {
    if (!engine().noteLocalSettings(pick(state))) return;
    clearTimeout(debounce.current);
    debounce.current = setTimeout(() => void sync(), 3000);
  }, SYNCED_SETTINGS.map((k) => state[k]));

  return { syncStatus: status, syncError: error, syncNow: () => void sync(true), syncCommand };
}

export type Sync = ReturnType<typeof useSync>;
