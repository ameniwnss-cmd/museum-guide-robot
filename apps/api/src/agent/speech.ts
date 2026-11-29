import { artworkById } from "@museum/collection";
import type { Venue } from "@museum/venue";
import { z } from "zod";
import { RateLimitedError } from "./llm.ts";

export interface Transcriber {
  transcribe(audio: Uint8Array, mimeType: string): Promise<string>;
}

export interface WhisperOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  vocabulary?: string;
  fetch?: typeof fetch;
}

const EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "mp4",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
};

export function extensionFor(mimeType: string): string {
  return EXTENSIONS[mimeType.split(";")[0]?.trim() ?? ""] ?? "webm";
}

export class WhisperTranscriber implements Transcriber {
  private readonly options: Required<WhisperOptions>;

  constructor(options: WhisperOptions) {
    this.options = { fetch: globalThis.fetch, vocabulary: "", ...options };
  }

  async transcribe(audio: Uint8Array, mimeType: string): Promise<string> {
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(audio)], { type: mimeType }),
      `speech.${extensionFor(mimeType)}`,
    );
    form.append("model", this.options.model);
    form.append("language", "en");
    form.append("response_format", "json");
    form.append("temperature", "0");
    if (this.options.vocabulary) form.append("prompt", this.options.vocabulary);

    const response = await this.options.fetch(`${this.options.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.options.apiKey}` },
      body: form,
    });
    if (response.status === 429) throw new RateLimitedError("speech model is rate limited");
    if (!response.ok) {
      throw new Error(`transcription failed with ${response.status}: ${await response.text()}`);
    }
    return z
      .object({ text: z.string() })
      .parse(await response.json())
      .text.trim();
  }
}

export function galleryVocabulary(venue: Venue): string {
  const works = venue.exhibits.flatMap((exhibit) => {
    const artwork = artworkById(exhibit.artworkId);
    if (!artwork) return [];
    const title = artwork.title.split(" — ")[0] ?? artwork.title;
    return [artwork.artist ? `${title} by ${artwork.artist}` : title];
  });
  return `A visit to an art gallery. Paintings and artists: ${works.join("; ")}.`;
}

export const MAX_SPOKEN_CHARS = 600;
export const CACHED_CLIPS = 120;

export interface Voice {
  say(text: string, voice: string, urgent?: boolean): Promise<Buffer>;
}

export function cachedVoice(voice: Voice, size = CACHED_CLIPS): Voice {
  const clips = new Map<string, Promise<Buffer>>();
  const background = new Set<string>();
  return {
    say(text, name, urgent = true) {
      const key = `${name}|${text}`;
      const hit = clips.get(key);
      if (hit) {
        clips.delete(key);
        clips.set(key, hit);
        if (urgent && background.has(key)) voice.say(text, name, true).catch(() => {});
        return hit;
      }
      const pending = voice.say(text, name, urgent);
      clips.set(key, pending);
      if (!urgent) background.add(key);
      pending.catch(() => clips.delete(key)).finally(() => background.delete(key));
      if (clips.size > size) {
        const oldest = clips.keys().next();
        if (!oldest.done) clips.delete(oldest.value);
      }
      return pending;
    },
  };
}
