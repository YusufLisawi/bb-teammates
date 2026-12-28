// Deepgram: Nova for speech to text, Aura for speech. Aura's voice is part of
// the model name (aura-2-thalia-en), so the voice picks the model.
import { check, type SpeechToText, type TextToSpeech } from "./types.js";

const API = "https://api.deepgram.com/v1";
const NAME = "Deepgram";

export const deepgramStt: SpeechToText = {
  id: "deepgram",
  label: NAME,
  needsKey: true,
  defaultModel: "nova-3",
  async transcribe(audio, mimeType, { key, model, signal }) {
    const params = new URLSearchParams({
      model: model ?? "nova-3",
      smart_format: "true",
      detect_language: "true",
    });
    const response = await check(
      await fetch(`${API}/listen?${params.toString()}`, {
        method: "POST",
        headers: {
          authorization: `Token ${key ?? ""}`,
          "content-type": mimeType.split(";")[0] || "audio/wav",
        },
        body: new Uint8Array(audio),
        signal,
      }),
      NAME,
      "transcription",
    );
    const body = (await response.json()) as {
      results?: {
        channels?: { alternatives?: { transcript?: string }[] }[];
      };
    };
    return (
      body.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? ""
    );
  },
};

const AURA_VOICES = [
  ["aura-2-thalia-en", "Thalia", "Clear, confident (US)"],
  ["aura-2-andromeda-en", "Andromeda", "Casual, expressive (US)"],
  ["aura-2-helena-en", "Helena", "Caring, natural (US)"],
  ["aura-2-apollo-en", "Apollo", "Confident, casual (US)"],
  ["aura-2-arcas-en", "Arcas", "Natural, smooth (US)"],
  ["aura-2-aries-en", "Aries", "Warm, energetic (US)"],
  ["aura-2-draco-en", "Draco", "Warm, approachable (UK)"],
  ["aura-2-pandora-en", "Pandora", "Smooth, calm (UK)"],
] as const;

export const deepgramTts: TextToSpeech = {
  id: "deepgram",
  label: NAME,
  needsKey: true,
  defaultModel: null,
  async voices() {
    return AURA_VOICES.map(([id, name, description]) => ({
      id,
      name,
      category: "aura-2",
      description,
    }));
  },
  async speak(text, voice, { key, signal }) {
    const params = new URLSearchParams({ model: voice, encoding: "mp3" });
    return check(
      await fetch(`${API}/speak?${params.toString()}`, {
        method: "POST",
        headers: {
          authorization: `Token ${key ?? ""}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ text }),
        signal,
      }),
      NAME,
      "speech",
    );
  },
};
