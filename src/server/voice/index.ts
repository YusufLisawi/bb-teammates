// Every voice provider the Team plugin knows. The settings pick one for
// listening in calls, one for dictation and one for speaking; each provider's
// key comes from its own setting or an environment variable.
//
// Free defaults need no key: bb's own voice service (whatever is set up in bb's
// Settings → AI services) listens, and the browser's built-in voice speaks.
import { deepgramStt, deepgramTts } from "./deepgram.js";
import { elevenLabsStt, elevenLabsTts } from "./elevenlabs.js";
import { groqStt, openAiStt, openAiTts } from "./openai.js";
import { audioFile, type SpeechToText, type TextToSpeech } from "./types.js";

export * from "./types.js";

/** Spoken in the browser with its built-in voices; the server sends no audio. */
export const BROWSER_VOICE = "browser";

/** bb's own transcription, wired in by the plugin (it needs the bb SDK). */
export function bbStt(
  transcribe: (file: File, prompt: string, signal?: AbortSignal) => Promise<string>,
): SpeechToText {
  return {
    id: "bb",
    label: "bb voice service",
    needsKey: false,
    defaultModel: null,
    transcribe: (audio, mimeType, { signal }, names) =>
      transcribe(audioFile(audio, mimeType), names, signal),
  };
}

export const SPEECH_TO_TEXT: readonly SpeechToText[] = [
  elevenLabsStt,
  openAiStt,
  groqStt,
  deepgramStt,
];

export const TEXT_TO_SPEECH: readonly TextToSpeech[] = [
  elevenLabsTts,
  openAiTts,
  deepgramTts,
];

/** Where each provider's key can come from, in order after its setting. */
export const KEY_ENV: Record<string, readonly string[]> = {
  elevenlabs: ["ELEVENLABS_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  deepgram: ["DEEPGRAM_API_KEY"],
};

export interface ResolvedKey {
  key: string;
  /** Where it came from, for the status line; never the value. */
  source: string;
}

export function resolveKey(
  provider: string,
  secret: string,
  envOverride = "",
): ResolvedKey | null {
  if (secret.trim()) return { key: secret.trim(), source: "the Team settings" };
  const names = envOverride.trim()
    ? [envOverride.trim()]
    : (KEY_ENV[provider] ?? []);
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return { key: value, source: name };
  }
  return null;
}
