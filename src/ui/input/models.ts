/** Opening and using the model picker (keys, clicks, /modelo and the palette all come here). */
import { deepseekKey, isDeepseekModel } from "../../providers/deepseek.js";
import { MODEL_CHOICES } from "../../providers/models.js";
import { isFreeModel, sandbaseKey } from "../../providers/sandbase.js";
import { tabModel } from "../../state/reducer.js";
import type { Ctl } from "../app/controller.js";
import * as ed from "../editor.js";

/** Opens the picker on the active tab's model. */
export function openModels(ctl: Ctl): void {
  const { state, tab } = ctl.core;
  const current = tabModel(tab, state, ctl.agents.activeAgent?.model);
  const i = MODEL_CHOICES.findIndex((m) => m.id === current);
  ctl.view.setOverlay({ kind: "models", index: i >= 0 ? i : current ? MODEL_CHOICES.length : 0 });
}

/** Uses entry `i` of the model picker: a model, or "outro…" (type a name). DeepSeek without a key asks for it first. */
export function pickModel(ctl: Ctl, i: number): void {
  const { setOverlay } = ctl.view;
  const choice = MODEL_CHOICES[i];
  if (!choice)
    return setOverlay({ kind: "prompt", purpose: "model", title: "Nome do modelo desta aba (vazio = padrão)", editor: ed.emptyEditor });
  if (isDeepseekModel(choice.id) && !deepseekKey())
    return setOverlay({ kind: "prompt", purpose: "deepseek-key", name: choice.id, title: "Chave de API do DeepSeek (fica só neste computador, fora do chat)", editor: ed.emptyEditor });
  if (isFreeModel(choice.id) && !sandbaseKey())
    return setOverlay({ kind: "prompt", purpose: "sandbase-key", name: choice.id, title: "Chave de API do SandBase (fica só neste computador, fora do chat)", editor: ed.emptyEditor });
  setOverlay(null);
  ctl.workspace.setModel(choice.id);
}

