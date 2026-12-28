// ElevenLabs: Scribe for speech to text, Flash (fast and cheap) for speech.
import {
  audioFile,
  check,
  type SpeechToText,
  type TextToSpeech,
  type VoiceInfo,
} from "./types.js";

const API = "https://api.elevenlabs.io/v1";
const NAME = "ElevenLabs";

export const elevenLabsStt: SpeechToText = {
  id: "elevenlabs",
  label: NAME,
  needsKey: true,
  defaultModel: "scribe_v2",
  async transcribe(audio, mimeType, { key, model, signal }) {
    const form = new FormData();
    form.set("model_id", model ?? "scribe_v2");
    form.set("tag_audio_events", "false");
    form.set("file", audioFile(audio, mimeType));
    const response = await check(
      await fetch(`${API}/speech-to-text`, {
        method: "POST",
        headers: { "xi-api-key": key ?? "" },
        body: form,
        signal,
      }),
      NAME,
      "transcription",
    );
    const body = (await response.json()) as { text?: unknown };
    return typeof body.text === "string" ? body.text.trim() : "";
  },
};

export const elevenLabsTts: TextToSpeech = {
  id: "elevenlabs",
  label: NAME,
  needsKey: true,
  defaultModel: "eleven_flash_v2_5",
  async voices({ key, signal }): Promise<VoiceInfo[]> {
    const response = await check(
      await fetch(`${API}/voices`, {
        headers: { "xi-api-key": key ?? "" },
        signal,
      }),
      NAME,
      "voice list",
    );
    const body = (await response.json()) as {
      voices?: Array<{
        voice_id?: string;
        name?: string;
        category?: string;
        labels?: Record<string, string>;
      }>;
    };
    return (body.voices ?? [])
      .filter((voice) => typeof voice.voice_id === "string")
      .map((voice) => ({
        id: voice.voice_id!,
        name: voice.name ?? voice.voice_id!,
        category: voice.category ?? "",
        description: Object.values(voice.labels ?? {})
          .filter(Boolean)
          .join(", "),
      }));
  },
  async speak(text, voice, { key, model, signal }) {
    return check(
      await fetch(
        `${API}/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=mp3_44100_128`,
        {
          method: "POST",
          headers: {
            "xi-api-key": key ?? "",
            "content-type": "application/json",
            accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text,
            model_id: model ?? "eleven_flash_v2_5",
          }),
          signal,
        },
      ),
      NAME,
      "speech",
    );
  },
};
