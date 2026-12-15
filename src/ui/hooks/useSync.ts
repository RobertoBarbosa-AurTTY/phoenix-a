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
const LABEL: Record<string, string> = { theme: "tema", defaultModel: "modelo padrão", effort: "esforço", details: "detalhes", agent: "agente", redact: "filtro", tickets: "tickets", prune: "economia" };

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
      if (manual) notice("sync desligado: falta o arquivo ~/.config/phoenix-a/neon.url com a string de conexão do Neon", "error");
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
      if (r.pulled.agentes) d.agents.reloadAgents();
      if (r.free) applySyncedFree(r.free.day, r.free.mine, r.free.others);
      if (r.pulled.orquestracao) d.flows.reloadFlows();
      if (r.pulled.tickets) d.tickets.reloadTickets();
      const pulled = r.pulled.agentes + r.pulled.orquestracao + r.pulled.tickets + (r.secrets?.pulled ?? 0);
      const peer = engine().info().peer?.machine;
      if (settings.length || pulled) {
        const what = [
          settings.length ? `configuração (${settings.map((k) => LABEL[k] ?? k).join(", ")})` : "",
          r.pulled.agentes ? `${r.pulled.agentes} agente(s)` : "",
          r.pulled.orquestracao ? `${r.pulled.orquestracao} orquestração(ões)` : "",
          r.pulled.tickets ? `${r.pulled.tickets} ticket(s)` : "",
          r.secrets?.pulled ? `${r.secrets.pulled} chave(s) de API` : "",
        ].filter(Boolean);
        notice(`⟳ veio${peer ? ` de ${peer}` : ""}: ${what.join(", ")}`);
      }
      if (r.secrets?.failed.length) {
        notice(`⟳ não consegui abrir ${r.secrets.failed.join(", ")} do banco: use o mesmo neon.url dos outros computadores`, "error");
      }
      for (const c of r.conflicts) notice(`⟳ conflito: as duas versões foram mantidas; a outra está em ${c}`, "error");
      if (manual) notice(statusText(r.pushed));
    } catch (err) {
      const msg = (err as Error).message || String(err);
      setError(msg);
      setStatus("error");
      if (manual) notice(`⟳ não consegui sincronizar: ${msg} (sigo com os arquivos locais)`, "error");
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
    return r.endsWith("min") ? `há ${r}` : r;
  };

  const statusText = (pushed?: number) => {
    const info = engine().info();
    const parts = [`⟳ este computador: ${info.machine}${engine().machineNamed() ? "" : " (nome do sistema; /sync nome trabalho muda)"}`];
    if (pushed) parts.push(`${pushed} alteração(ões) enviada(s)`);
    if (info.lastSync) parts.push(`último sync ${ago(info.lastSync)}`);
    if (info.peer) parts.push(`última alteração de outro PC: ${info.peer.machine} ${ago(info.peer.at)}`);
    return parts.join(" · ");
  };

  /** /sync [nome <x>] */
  function syncCommand(arg: string) {
    const m = arg.match(/^nome\s+(.+)$/);
    if (m) {
      const err = engine().setMachineName(m[1]!);
      if (err) return notice(`nome inválido: ${err}`, "error");
      notice(`⟳ este computador agora se chama "${engine().info().machine}" no sync`);
      return void sync();
    }
    if (arg) return notice("use: /sync (sincroniza agora) · /sync nome <trabalho|pessoal|facul>", "error");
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
