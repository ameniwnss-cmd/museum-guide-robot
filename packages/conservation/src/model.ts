import { readFile } from "node:fs/promises";
import { InferenceSession, Tensor } from "onnxruntime-node";
import { z } from "zod";
import { FEATURE_NAMES } from "./features.ts";

const MODEL_DIR = new URL("../model/", import.meta.url);

const Metadata = z.object({
  features: z.array(z.string()),
  threshold: z.number().min(0).max(1),
  horizonMinutes: z.int().positive(),
  trees: z.int().positive(),
});
export type RiskMetadata = z.infer<typeof Metadata>;

export interface RiskScorer {
  readonly threshold: number;
  score(rows: readonly (readonly number[])[]): Promise<number[]>;
}

export class RiskModel implements RiskScorer {
  readonly threshold: number;
  readonly metadata: RiskMetadata;
  private readonly session: InferenceSession;

  private constructor(session: InferenceSession, metadata: RiskMetadata) {
    this.session = session;
    this.metadata = metadata;
    this.threshold = metadata.threshold;
  }

  static async load(directory: URL = MODEL_DIR): Promise<RiskModel> {
    const metadata = Metadata.parse(
      JSON.parse(await readFile(new URL("model.json", directory), "utf8")),
    );
    if (metadata.features.join() !== FEATURE_NAMES.join()) {
      throw new Error("model was trained on different features; retrain it");
    }
    const session = await InferenceSession.create(
      new Uint8Array(await readFile(new URL("conservation-risk.onnx", directory))),
      { logSeverityLevel: 3 },
    );
    return new RiskModel(session, metadata);
  }

  async score(rows: readonly (readonly number[])[]): Promise<number[]> {
    if (rows.length === 0) return [];
    const width = FEATURE_NAMES.length;
    const input = new Float32Array(rows.length * width);
    rows.forEach((row, i) => {
      if (row.length !== width) throw new Error(`expected ${width} features, got ${row.length}`);
      input.set(row, i * width);
    });
    const output = await this.session.run({
      features: new Tensor("float32", input, [rows.length, width]),
    });
    const probabilities = output.probabilities?.data as Float32Array | undefined;
    if (!probabilities) throw new Error("model returned no probabilities");
    return rows.map((_, i) => probabilities[i * 2 + 1] ?? 0);
  }
}
