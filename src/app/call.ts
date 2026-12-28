// The live voice call, app-wide. It runs in the Team bridge (always mounted),
// so it keeps going while you open other chats, threads or bb pages. The chat
// it belongs to shows it full screen; anywhere else, or once you minimize it, a
// small floating bar keeps the controls at hand.
import { useSyncExternalStore } from "react";
import type { useVoiceChat } from "./useVoiceChat.js";

export type Voice = ReturnType<typeof useVoiceChat>;

export interface CallState {
  /** The chat the call is with, or null when there's no call. */
  channel: string | null;
  minimized: boolean;
  startedAt: number;
  /** Whether live voice can start (an ElevenLabs key); null while checking. */
  ready: { ok: boolean; message: string | null } | null;
}

let state: CallState = {
  channel: null,
  minimized: false,
  startedAt: 0,
  ready: null,
};
let voice: Voice | null = null;
const listeners = new Set<() => void>();
const voiceListeners = new Set<() => void>();

function set(patch: Partial<CallState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const call = {
  /** Starts a call with a chat (ending any other), shown full screen. */
  start(channel: string) {
    if (state.channel === channel) {
      set({ minimized: false });
      return;
    }
    set({ channel, minimized: false, startedAt: Date.now() });
  },
  end() {
    set({ channel: null, minimized: false, startedAt: 0 });
  },
  minimize(minimized: boolean) {
    if (state.channel) set({ minimized });
  },
  setReady(ready: CallState["ready"]) {
    set({ ready });
  },
  /** The running call's voice controls, published by the bridge each render. */
  setVoice(next: Voice | null) {
    voice = next;
    for (const listener of voiceListeners) listener();
  },
};

export function useCall(): CallState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

export function useCallVoice(): Voice | null {
  return useSyncExternalStore(
    (listener) => {
      voiceListeners.add(listener);
      return () => voiceListeners.delete(listener);
    },
    () => voice,
  );
}
