// UI state shared by surfaces that live in different trees: the chat page, its
// title bar, the list in the sidebar and the app-wide bridge.
import { useSyncExternalStore } from "react";

interface UiState {
  /** The chat the Team page shows, or null when it isn't open. */
  channel: string | null;
  /** The "New" dialog, and which tab it's on. */
  adding: boolean;
  addKind: "teammate" | "channel";
  /** The folder a new teammate goes in, when added from a folder. */
  addTo: string | null;
  /** The channel being edited, or null. */
  editingChannel: string | null;
  /** The Reminders page is open. */
  reminders: boolean;
  /** A message to show once its chat is open. */
  showMessage: { channel: string; id: number } | null;
  /** Chats also show what teammates say to each other; remembered on this device. */
  teamTalk: boolean;
}

const TALK_KEY = "teammates:talk:v1";

function rememberedTalk(): boolean {
  try {
    return window.localStorage.getItem(TALK_KEY) === "1";
  } catch {
    return false;
  }
}

export function showTeamTalk(show: boolean): void {
  try {
    window.localStorage.setItem(TALK_KEY, show ? "1" : "0");
  } catch {
    // Only the remembered choice is lost.
  }
  setUi({ teamTalk: show });
}

let state: UiState = {
  channel: null,
  adding: false,
  addKind: "teammate",
  addTo: null,
  editingChannel: null,
  reminders: false,
  showMessage: null,
  teamTalk: rememberedTalk(),
};
const listeners = new Set<() => void>();

export function setUi(patch: Partial<UiState>): void {
  const next = { ...state, ...patch };
  if (
    (Object.keys(next) as (keyof UiState)[]).every(
      (key) => next[key] === state[key],
    )
  )
    return;
  state = next;
  for (const listener of listeners) listener();
}

export function useUi(): UiState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

/**
 * Opening a file preview only works from a page, not the app-wide bridge, so
 * the chat page registers its opener; a file asked for while no chat is open
 * waits until one is.
 */
let fileOpener: ((path: string) => void) | null = null;
let pendingFile: string | null = null;

export function registerFileOpener(
  open: ((path: string) => void) | null,
): void {
  fileOpener = open;
  if (open && pendingFile) {
    const path = pendingFile;
    pendingFile = null;
    open(path);
  }
}

/** Opens the file now if a chat page is showing; returns false if it has to wait for one. */
export function openFileFromAnywhere(path: string): boolean {
  if (fileOpener) {
    fileOpener(path);
    return true;
  }
  pendingFile = path;
  return false;
}
