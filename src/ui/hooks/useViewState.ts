/**
 * Screen state that is not part of the conversation: focus, the open overlay,
 * the input editor and its history, scroll, selection, sidebar cursor,
 * pending image attachments. None of it is saved; it resets on restart.
 */
import { useRef, useState } from "react";
import type { ImageAttachment } from "../../lib/image.js";
import type { ReplyRef } from "../../state/types.js";
import type { Point, Selection } from "../../view/selection.js";
import type { Focus, Overlay } from "../app/types.js";
import * as ed from "../editor.js";

export function useViewState() {
  const [focus, setFocus] = useState<Focus>("input");
  const [overlay, setOverlay] = useState<Overlay | null>(null);

  // ---- main input
  const [editor, setEditor] = useState<ed.Editor>(ed.emptyEditor);
  /** Unsent input per tab id (and `<tab>:before-edit` while a permission is being edited). */
  const drafts = useRef(new Map<string, ed.Editor>());
  /** Sent messages, newest first, for ↑/↓ in the input. */
  const history = useRef<string[]>([]);
  const historyPos = useRef(-1);
  /** Images pasted with ctrl+v, per tab id, sent with the next message. */
  /** Long pastes folded to a marker in the input (`[colado #1 · 54 linhas]` → full text), expanded on send. */
  const pastes = useRef(new Map<string, string>());
  const [attachments, setAttachments] = useState<Record<string, ImageAttachment[]>>({});
  /** Message the next send replies to, per tab id. Cleared on send. */
  const [replyTo, setReplyTo] = useState<Record<string, ReplyRef | undefined>>({});
  const clearReply = (tabId: string) => setReplyTo((r) => (r[tabId] ? { ...r, [tabId]: undefined } : r));
  /** Composer on "fora": the next message is a side question and will not stay in the session. */
  const [asideOn, setAsideOn] = useState<Record<string, boolean>>({});
  const toggleAside = (tabId: string) => setAsideOn((a) => ({ ...a, [tabId]: !a[tabId] }));
  const clearAside = (tabId: string) => setAsideOn((a) => (a[tabId] ? { ...a, [tabId]: false } : a));
  /** Highlighted entry of the `/` or `@` completion list. */
  const [suggestIndex, setSuggestIndex] = useState(0);
  /** Completion closed with esc, as `<kind><start>`, until that token changes. */
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  /** File list of the active tab, for `@` completion. */
  const [files, setFiles] = useState<string[]>([]);

  // ---- chat pane
  /** Rows scrolled up from the bottom (0 = following the end). */
  const [scroll, setScroll] = useState(0);
  /** Tool or group row with keyboard focus in the chat. */
  const [selectedTool, setSelectedTool] = useState<string | undefined>(undefined);
  /** Copy button that just copied, to show a ✓ for a moment. */
  const [copied, setCopied] = useState<string | undefined>(undefined);
  /** Text selected by dragging in the chat; the anchor is where the button went down. */
  const [selection, setSelection] = useState<Selection | undefined>(undefined);
  const selAnchor = useRef<Point | undefined>(undefined);
  /** Folded tool groups the user opened. */
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const toggleGroup = (action: string) =>
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(action)) next.delete(action);
      else next.add(action);
      return next;
    });

  // ---- sidebar
  const [sidebarCursor, setSidebarCursor] = useState(0);

  /** Spinner/animation counter, bumped every 120 ms while something is busy or the welcome screen shows. */
  const [frame, setFrame] = useState(0);
  /** False while the terminal window is unfocused (focus reports, mode 1004). */
  const windowFocused = useRef(true);

  return {
    focus, setFocus, overlay, setOverlay,
    editor, setEditor, drafts, history, historyPos, pastes, attachments, setAttachments, replyTo, setReplyTo, clearReply,
    asideOn, toggleAside, clearAside,
    suggestIndex, setSuggestIndex, dismissed, setDismissed, files, setFiles,
    scroll, setScroll, selectedTool, setSelectedTool, copied, setCopied,
    selection, setSelection, selAnchor, expandedGroups, toggleGroup,
    sidebarCursor, setSidebarCursor,
    frame, setFrame, windowFocused,
  };
}

export type ViewState = ReturnType<typeof useViewState>;
