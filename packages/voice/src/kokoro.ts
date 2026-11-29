import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  AutoTokenizer,
  env,
  type PreTrainedTokenizer,
  StyleTextToSpeech2Model,
  Tensor,
} from "@huggingface/transformers";
import { phonemize } from "phonemizer";
import { fixPhonemes, normalize, pieces } from "./text.ts";

export const KOKORO_MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
export const SAMPLE_RATE = 24_000;

const STYLE_SIZE = 256;
const SILENCE_LEVEL = 0.01;
const KEEP_BEFORE_S = 0.05;
const KEEP_AFTER_S = 0.12;
const MAX_TOKENS = 510;

export interface Speech {
  readonly samples: Float32Array;
  readonly sampleRate: number;
}

export interface Synthesizer {
  speak(text: string, voice: string, speed?: number): Promise<Speech>;
}

async function voiceStyles(voice: string): Promise<Float32Array> {
  if (!/^[a-z]{2}_[a-z]+$/.test(voice)) throw new Error(`invalid voice "${voice}"`);
  const folder = `${env.cacheDir}/kokoro-voices`;
  const file = `${folder}/${voice}.bin`;
  const cached = await readFile(file).catch(() => null);
  if (cached) return new Float32Array(cached.buffer, cached.byteOffset, cached.byteLength / 4);
  const response = await fetch(
    `https://huggingface.co/${KOKORO_MODEL}/resolve/main/voices/${voice}.bin`,
  );
  if (!response.ok)
    throw new Error(`voice "${voice}" could not be downloaded (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await mkdir(folder, { recursive: true });
  await writeFile(file, bytes);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

async function toPhonemes(text: string, british: boolean): Promise<string> {
  const language = british ? "en" : "en-us";
  const parts = await Promise.all(
    pieces(normalize(text)).map(async (piece) =>
      piece.punctuation ? piece.text : (await phonemize(piece.text, language)).join(" "),
    ),
  );
  return fixPhonemes(parts.join(""));
}

export class Kokoro implements Synthesizer {
  private readonly model: StyleTextToSpeech2Model;
  private readonly tokenizer: PreTrainedTokenizer;
  private readonly styles = new Map<string, Promise<Float32Array>>();
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(model: StyleTextToSpeech2Model, tokenizer: PreTrainedTokenizer) {
    this.model = model;
    this.tokenizer = tokenizer;
  }

  static async load(): Promise<Kokoro> {
    const [model, tokenizer] = await Promise.all([
      StyleTextToSpeech2Model.from_pretrained(KOKORO_MODEL, {
        dtype: "fp32",
      }),
      AutoTokenizer.from_pretrained(KOKORO_MODEL),
    ]);
    return new Kokoro(model, tokenizer);
  }

  private style(voice: string): Promise<Float32Array> {
    let styles = this.styles.get(voice);
    if (!styles) {
      styles = voiceStyles(voice);
      styles.catch(() => this.styles.delete(voice));
      this.styles.set(voice, styles);
    }
    return styles;
  }

  speak(text: string, voice: string, speed = 1): Promise<Speech> {
    const run = async (): Promise<Speech> => {
      const phonemes = await toPhonemes(text, voice.startsWith("b"));
      const { input_ids } = this.tokenizer(phonemes, { truncation: true });
      const tokens = Math.min(Math.max((input_ids.dims.at(-1) ?? 2) - 2, 0), MAX_TOKENS - 1);
      const styles = await this.style(voice);
      const style = styles.slice(tokens * STYLE_SIZE, (tokens + 1) * STYLE_SIZE);
      const { waveform } = await this.model({
        input_ids,
        style: new Tensor("float32", style, [1, STYLE_SIZE]),
        speed: new Tensor("float32", [speed], [1]),
      });
      return trimSilence({ samples: waveform.data as Float32Array, sampleRate: SAMPLE_RATE });
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }
}

export function trimSilence({ samples, sampleRate }: Speech): Speech {
  let first = 0;
  while (first < samples.length && Math.abs(samples[first] ?? 0) < SILENCE_LEVEL) first++;
  if (first === samples.length) return { samples: samples.slice(0, 0), sampleRate };
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last] ?? 0) < SILENCE_LEVEL) last--;
  const start = Math.max(0, first - Math.round(KEEP_BEFORE_S * sampleRate));
  const end = Math.min(samples.length, last + 1 + Math.round(KEEP_AFTER_S * sampleRate));
  return { samples: samples.slice(start, end), sampleRate };
}

export function toWav({ samples, sampleRate }: Speech): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, i) => {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), i * 2);
  });
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
