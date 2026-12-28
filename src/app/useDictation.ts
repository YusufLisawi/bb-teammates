// Dictation for the composer: press the mic, talk, then put the words in the
// message box (or send them). Transcribed by bb's own voice service, the one
// set in Settings → AI services, the same as bb's prompt mic.
import { useEffect, useRef, useState } from "react";
import type { useTeamRpc } from "./data.js";

export type DictationState = "idle" | "recording" | "transcribing";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function recorderType(): string {
  for (const type of [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ]) {
    if (
      typeof MediaRecorder !== "undefined" &&
      MediaRecorder.isTypeSupported(type)
    )
      return type;
  }
  return "";
}

export function useDictation(
  rpc: ReturnType<typeof useTeamRpc>,
  onText: (text: string, send: boolean) => void,
) {
  const [state, setState] = useState<DictationState>("idle");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  /** What to do when the recording stops: insert, send, or throw away. */
  const outcome = useRef<"insert" | "send" | "cancel">("insert");
  const latestOnText = useRef(onText);
  latestOnText.current = onText;

  const release = (media: MediaStream | null) => {
    for (const track of media?.getTracks() ?? []) track.stop();
    setStream(null);
  };

  const start = async () => {
    if (state !== "idle") return;
    setError(null);
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (cause) {
      const name = cause instanceof Error ? cause.name : "";
      setError(
        name === "NotAllowedError"
          ? "Microphone access was blocked."
          : name === "NotFoundError"
            ? "No microphone found."
            : String(cause),
      );
      return;
    }
    const type = recorderType();
    const next = new MediaRecorder(
      media,
      type ? { mimeType: type } : undefined,
    );
    chunks.current = [];
    outcome.current = "insert";
    next.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.current.push(event.data);
    };
    next.onstop = async () => {
      release(media);
      recorder.current = null;
      if (outcome.current === "cancel" || chunks.current.length === 0) {
        setState("idle");
        return;
      }
      setState("transcribing");
      try {
        const blob = new Blob(chunks.current, {
          type: next.mimeType || type || "audio/webm",
        });
        const audio = toBase64(new Uint8Array(await blob.arrayBuffer()));
        const { text } = await rpc.call("voice_dictate", {
          audio,
          mimeType: blob.type,
        });
        if (text) latestOnText.current(text, outcome.current === "send");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setState("idle");
      }
    };
    recorder.current = next;
    next.start(250);
    setStream(media);
    setState("recording");
  };

  const stop = (how: "insert" | "send" | "cancel") => {
    outcome.current = how;
    if (recorder.current?.state === "recording") recorder.current.stop();
  };

  useEffect(
    () => () => {
      outcome.current = "cancel";
      if (recorder.current?.state === "recording") recorder.current.stop();
    },
    [],
  );

  return {
    state,
    stream,
    error,
    start,
    confirm: () => stop("insert"),
    send: () => stop("send"),
    cancel: () => stop("cancel"),
  };
}
