/**
 * The app's data: the reducer state (tabs, conversations, settings), the
 * active tab and theme, and the two helpers every other hook uses.
 *
 * `stateRef` always holds the latest state, for callbacks that outlive a
 * render (session events, timers, async file operations).
 */
import { useCallback, useReducer, useRef } from "react";
import { reducer } from "../../state/reducer.js";
import type { AppState, Tab } from "../../state/types.js";
import { themeByName } from "../../theme.js";

export type NoticeTone = "info" | "error";

export function useAppCore(initial: AppState) {
  const [state, dispatch] = useReducer(reducer, initial);
  const stateRef = useRef(state);
  stateRef.current = state;

  const tab = state.tabs[state.active]!;
  const theme = themeByName(state.theme);

  /** The tab with this id in the latest state (it may have closed). */
  const findTab = useCallback((id: string): Tab | undefined => stateRef.current.tabs.find((x) => x.id === id), []);

  /** A one-line system message in the chat of `tabId` (default: the active tab). */
  const notice = (text: string, tone: NoticeTone = "info", tabId = tab.id) => dispatch({ type: "notice", tabId, text, tone });

  return { state, dispatch, stateRef, tab, theme, findTab, notice };
}

export type AppCore = ReturnType<typeof useAppCore>;
