// OpenAI's audio API, and Groq's, which speaks the same transcription protocol.
import {
  audioFile,
  check,
  type SpeechToText,
  type TextToSpeech,
} from "./types.js";

/** Speech to text for any OpenAI-compatible /audio/transcriptions endpoint. */
function compatibleStt(options: {
  id: string;
  label: string;
  base: string;
  defaultModel: string;
}): SpeechToText {
  return {
    id: options.id,
    label: options.label,
    needsKey: true,
    defaultModel: options.defaultModel,
    async transcribe(audio, mimeType, { key, model, signal }, names) {
      const form = new FormData();
      form.set("model", model ?? options.defaultModel);
      form.set("file", audioFile(audio, mimeType));
      form.set("response_format", "json");
      if (names) form.set("prompt", names);
      const response = await check(
        await fetch(`${options.base}/audio/transcriptions`, {
          method: "POST",
          headers: { authorization: `Bearer ${key ?? ""}` },
          body: form,
          signal,
        }),
        options.label,
        "transcription",
      );
      const body = (await response.json()) as { text?: unknown };
      return typeof body.text === "string" ? body.text.trim() : "";
    },
  };
}

export const openAiStt = compatibleStt({
  id: "openai",
  label: "OpenAI",
  base: "https://api.openai.com/v1",
  defaultModel: "gpt-4o-mini-transcribe",
});

export const groqStt = compatibleStt({
  id: "groq",
  label: "Groq",
  base: "https://api.groq.com/openai/v1",
  defaultModel: "whisper-large-v3-turbo",
});

/** OpenAI's built-in voices; the API has no endpoint that lists them. */
const OPENAI_VOICES = [
  ["alloy", "Neutral, balanced"],
  ["ash", "Warm, clear"],
  ["ballad", "Soft, expressive"],
  ["coral", "Bright, friendly"],
  ["echo", "Calm, low"],
  ["fable", "Storyteller"],
  ["nova", "Upbeat"],
  ["onyx", "Deep"],
  ["sage", "Even, thoughtful"],
  ["shimmer", "Light, gentle"],
  ["verse", "Lively"],
] as const;

export const openAiTts: TextToSpeech = {
  id: "openai",
  label: "OpenAI",
  needsKey: true,
  defaultModel: "gpt-4o-mini-tts",
  async voices() {
    return OPENAI_VOICES.map(([id, description]) => ({
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
      category: "built-in",
      description,
    }));
  },
  async speak(text, voice, { key, model, signal }) {
    return check(
      await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: {
          authorization: `Bearer ${key ?? ""}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: model ?? "gpt-4o-mini-tts",
          voice,
          input: text,
          response_format: "mp3",
        }),
        signal,
      }),
      "OpenAI",
      "speech",
    );
  },
};
