import { mountButton } from "./mount-button";
import { mountCopyAction } from "./controls";

const ICON_ATTRS = 'width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const EDIT_ICON = `<svg ${ICON_ATTRS}><path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/></svg>`;
const TRASH_ICON = `<svg ${ICON_ATTRS}><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;
const CONFIRM_MS = 4000;
const MAX_EDIT_HEIGHT_PX = 240;

export interface UserMessageDeps {
  signal: AbortSignal;
  unlimitedEdit?: boolean;
  /** Replace this message and everything after it; resolves to an error, or null once sent. */
  edit(text: string): Promise<string | null>;
  /** Remove this message and everything after it; resolves to an error, or null when done. */
  remove(): Promise<string | null>;
  /** True when replies follow this message, so editing or deleting also drops them. */
  hasFollowing(): boolean;
}

export interface UserMessage {
  element: HTMLElement;
  update(text: string): void;
  /** While locked the actions are hidden and an open editor cannot submit. */
  setLocked(locked: boolean): void;
  dispose(): void;
}

/** A sent message with inline edit and a two-step delete. */
export function createUserMessage(initialText: string, deps: UserMessageDeps): UserMessage {
  const local = new AbortController();
  const signal = AbortSignal.any([deps.signal, local.signal]);
  let text = initialText;
  let locked = false;
  let pending = false;
  let armTimer: ReturnType<typeof setTimeout> | null = null;
  let editor: { input: HTMLTextAreaElement; error: HTMLElement; send: ReturnType<typeof mountButton>; cancel: ReturnType<typeof mountButton> } | null = null;

  const element = document.createElement("div");
  element.className = "slp-assistant-user-turn";
  const actions = document.createElement("div");
  actions.className = "slp-assistant-user-actions";
  const bubble = document.createElement("article");
  bubble.className = "slp-assistant-message slp-assistant-message--user";
  const textEl = document.createElement("span");
  textEl.className = "slp-assistant-user-text";
  textEl.textContent = text;
  bubble.append(textEl);

  const editButton = actionButton("slp-assistant-user-edit", EDIT_ICON, "Edit message");
  const deleteButton = actionButton("slp-assistant-user-delete", TRASH_ICON, "Delete message");
  const copyButton = mountCopyAction(() => text, "message", signal);
  copyButton.classList.add("slp-assistant-msg-action");
  actions.append(copyButton, editButton, deleteButton);
  element.append(actions, bubble);

  editButton.addEventListener("click", () => {
    if (!locked && !pending) openEditor();
  }, { signal });
  deleteButton.addEventListener("click", () => {
    if (locked || pending) return;
    if (armTimer) void confirmDelete();
    else arm();
  }, { signal });
  deleteButton.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && armTimer) {
      event.stopPropagation();
      disarm();
    }
  }, { signal });
  deleteButton.addEventListener("blur", () => disarm(), { signal });

  function actionButton(className: string, icon: string, label: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `slp-assistant-msg-action ${className} lh-no-drag`;
    button.innerHTML = icon;
    button.title = label;
    button.setAttribute("aria-label", label);
    return button;
  }

  function followingNote(action: "edit" | "delete"): string {
    if (!deps.hasFollowing()) return "";
    return action === "edit" ? "Later replies will be replaced." : "Later replies will also be deleted.";
  }

  function arm(): void {
    armTimer = setTimeout(() => disarm(), CONFIRM_MS);
    deleteButton.className = "lh-pill slp-assistant-user-confirm lh-no-drag";
    deleteButton.textContent = "Delete";
    const note = followingNote("delete");
    deleteButton.title = note || "Confirm deletion";
    deleteButton.setAttribute("aria-label", note ? `Confirm deletion. ${note}` : "Confirm deletion");
    element.classList.add("is-armed");
  }

  function disarm(): void {
    if (!armTimer) return;
    clearTimeout(armTimer);
    armTimer = null;
    deleteButton.className = "slp-assistant-msg-action slp-assistant-user-delete lh-no-drag";
    deleteButton.innerHTML = TRASH_ICON;
    deleteButton.title = "Delete message";
    deleteButton.setAttribute("aria-label", "Delete message");
    element.classList.remove("is-armed");
  }

  async function confirmDelete(): Promise<void> {
    disarm();
    pending = true;
    deleteButton.setAttribute("aria-disabled", "true");
    const error = await deps.remove();
    if (signal.aborted) return;
    pending = false;
    deleteButton.removeAttribute("aria-disabled");
    if (error) deleteButton.focus();
  }

  function autoGrow(input: HTMLTextAreaElement): void {
    input.style.height = "auto";
    const height = input.scrollHeight;
    input.style.height = `${Math.min(height, MAX_EDIT_HEIGHT_PX)}px`;
    input.style.overflowY = height > MAX_EDIT_HEIGHT_PX ? "auto" : "hidden";
  }

  function syncEditor(): void {
    if (!editor) return;
    editor.send.update({ disabled: locked || pending || editor.input.value.trim() === "" });
    editor.cancel.update({ disabled: pending });
  }

  function openEditor(): void {
    if (editor) return;
    disarm();
    element.classList.add("is-editing");
    bubble.replaceChildren();
    const input = document.createElement("textarea");
    input.className = "slp-assistant-edit-input lh-no-drag";
    input.value = text;
    if (!deps.unlimitedEdit) input.maxLength = 2000;
    input.rows = 1;
    input.setAttribute("aria-label", "Edit message");
    const note = document.createElement("p");
    note.className = "slp-assistant-edit-note";
    note.textContent = followingNote("edit");
    note.hidden = note.textContent === "";
    const error = document.createElement("p");
    error.className = "slp-assistant-edit-error";
    error.setAttribute("role", "alert");
    error.hidden = true;
    const row = document.createElement("div");
    row.className = "slp-assistant-edit-actions";
    const cancel = mountButton(row, { label: "Cancel", variant: "ghost", size: "xs", onClick: () => closeEditor(true) }, { signal });
    const send = mountButton(row, { label: "Send", size: "xs", onClick: () => void submit() }, { signal });
    bubble.append(input, note, error, row);
    editor = { input, error, send, cancel };
    input.addEventListener("input", () => {
      autoGrow(input);
      syncEditor();
    }, { signal });
    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeEditor(true);
      } else if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        void submit();
      }
    }, { signal });
    syncEditor();
    requestAnimationFrame(() => {
      if (signal.aborted || !editor) return;
      autoGrow(input);
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }

  function closeEditor(restoreFocus: boolean): void {
    if (!editor || pending) return;
    editor.send.dispose();
    editor.cancel.dispose();
    editor = null;
    element.classList.remove("is-editing");
    bubble.replaceChildren(textEl);
    if (restoreFocus) editButton.focus();
  }

  async function submit(): Promise<void> {
    if (!editor || locked || pending) return;
    const next = editor.input.value.trim();
    if (!next) return;
    pending = true;
    editor.error.hidden = true;
    editor.input.readOnly = true;
    syncEditor();
    const error = await deps.edit(next);
    if (signal.aborted) return;
    pending = false;
    if (!editor) return;
    editor.input.readOnly = false;
    syncEditor();
    if (error) {
      editor.error.textContent = error;
      editor.error.hidden = false;
      editor.input.focus();
    } else {
      closeEditor(false);
    }
  }

  return {
    element,
    update(next) {
      if (next === text) return;
      text = next;
      textEl.textContent = next;
    },
    setLocked(next) {
      if (next === locked) return;
      locked = next;
      actions.hidden = next;
      if (next) disarm();
      syncEditor();
    },
    dispose() {
      disarm();
      local.abort();
      element.remove();
    },
  };
}
