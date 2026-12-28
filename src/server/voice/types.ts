// The shape every voice provider fits. Speech to text turns one spoken take
// (or a dictation) into text; text to speech turns a reply into audio. To add a
// provider, copy one of the files next to this one, change the requests, and
// add it to the lists in index.ts.

export interface VoiceInfo {
  id: string;
  name: string;
  /** "premade", "cloned"… or a short tag; free text. */
  category: string;
  description: string;
}

export interface Call {
  /** The provider's API key; null for providers that need none. */
  key: string | null;
  /** The model the user picked, or null for the provider's default. */
  model: string | null;
  signal?: AbortSignal;
}

export interface SpeechToText {
  id: string;
  label: string;
  /** False for providers that work without a key (bb's own voice service). */
  needsKey: boolean;
  defaultModel: string | null;
  /**
   * `audio` is a recording: a 16 kHz WAV from a live call, or the browser's
   * own format (webm, mp4…) from dictation. `names` are words to expect
   * (teammates' names), for providers that take a hint.
   */
  transcribe(
    audio: Uint8Array,
    mimeType: string,
    call: Call,
    names: string,
  ): Promise<string>;
}

export interface TextToSpeech {
  id: string;
  label: string;
  needsKey: boolean;
  defaultModel: string | null;
  /** Voices to pick from for teammates. */
  voices(call: Call): Promise<VoiceInfo[]>;
  /** Audio for `text` in `voice`, usually MP3. */
  speak(text: string, voice: string, call: Call): Promise<Response>;
}

/** Throws a readable error for a failed provider request. */
export async function check(
  response: Response,
  provider: string,
  what: string,
): Promise<Response> {
  if (response.ok) return response;
  const detail = (await response.text().catch(() => "")).slice(0, 300);
  throw new Error(`${provider} ${what} failed (${response.status}): ${detail}`);
}

/** The file name a provider sees: services pick the format from the extension. */
export function fileName(mimeType: string): string {
  const type = mimeType.toLowerCase();
  const extension = type.includes("wav")
    ? "wav"
    : type.includes("mp4") || type.includes("m4a")
      ? "m4a"
      : type.includes("ogg")
        ? "ogg"
        : type.includes("mpeg")
          ? "mp3"
          : "webm";
  return `speech.${extension}`;
}

export function audioFile(audio: Uint8Array, mimeType: string): File {
  return new File([new Uint8Array(audio)], fileName(mimeType), {
    type: mimeType.split(";")[0] || "application/octet-stream",
  });
}

export { speakable } from "../../speakable.js";
