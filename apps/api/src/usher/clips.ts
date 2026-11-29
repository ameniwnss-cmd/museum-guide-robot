import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { speechChunks } from "@museum/voice/text";
import type { Voice } from "../agent/speech.ts";

export class StoredVoice implements Voice {
  private readonly voice: Voice;
  private readonly directory: string;
  private readonly name: string;
  private readonly chunks: ReadonlySet<string>;

  constructor(voice: Voice, directory: string, name: string, lines: readonly string[]) {
    this.voice = voice;
    this.directory = directory;
    this.name = name;
    this.chunks = new Set(lines.flatMap((line) => speechChunks(line)));
  }

  async say(text: string, name: string, urgent = true): Promise<Buffer> {
    if (name !== this.name || !this.chunks.has(text)) return this.voice.say(text, name, urgent);
    const id = createHash("sha256").update(`${name}|${text}`).digest("hex").slice(0, 24);
    const file = join(this.directory, `${id}.wav`);
    const stored = await readFile(file).catch(() => null);
    if (stored) return stored;
    const clip = await this.voice.say(text, name, urgent);
    await mkdir(this.directory, { recursive: true });
    const part = `${file}.${process.hrtime.bigint()}`;
    await writeFile(part, clip);
    await rename(part, file);
    return clip;
  }

  async prepare(): Promise<number> {
    for (const chunk of this.chunks) await this.say(chunk, this.name, false);
    return this.chunks.size;
  }
}
