import {
  AutoModel,
  AutoProcessor,
  CLIPVisionModelWithProjection,
  type PreTrainedModel,
  type Processor,
  RawImage,
  type Tensor,
} from "@huggingface/transformers";

export interface ImageEmbedder {
  readonly name: string;
  embed(image: Uint8Array): Promise<number[]>;
}

export function normalize(vector: ArrayLike<number>): number[] {
  const values = Array.from(vector);
  const length = Math.hypot(...values) || 1;
  return values.map((value) => value / length);
}

type Pick = (output: Record<string, Tensor>) => ArrayLike<number> | undefined;

class TransformersEmbedder implements ImageEmbedder {
  readonly name: string;
  private readonly processor: Processor;
  private readonly model: PreTrainedModel;
  private readonly pick: Pick;

  constructor(name: string, processor: Processor, model: PreTrainedModel, pick: Pick) {
    this.name = name;
    this.processor = processor;
    this.model = model;
    this.pick = pick;
  }

  async embed(image: Uint8Array): Promise<number[]> {
    const raw = await RawImage.fromBlob(new Blob([new Uint8Array(image)]));
    const output = (await this.model(await this.processor(raw))) as Record<string, Tensor>;
    const vector = this.pick(output);
    if (!vector) throw new Error(`${this.name} returned no embedding`);
    return normalize(vector);
  }
}

function classToken(hidden: Tensor | undefined): Float32Array | undefined {
  if (!hidden) return undefined;
  const width = hidden.dims.at(-1) ?? 0;
  return (hidden.data as Float32Array).subarray(0, width);
}

export const DINO_MODEL = "onnx-community/dinov2-small";
export const CLIP_MODEL = "Xenova/clip-vit-base-patch32";

export async function loadDino(): Promise<ImageEmbedder> {
  const [processor, model] = await Promise.all([
    AutoProcessor.from_pretrained(DINO_MODEL),
    AutoModel.from_pretrained(DINO_MODEL, { dtype: "fp32" }),
  ]);
  return new TransformersEmbedder("dinov2-small", processor, model, (o) =>
    classToken(o.last_hidden_state),
  );
}

export async function loadClip(): Promise<ImageEmbedder> {
  const [processor, model] = await Promise.all([
    AutoProcessor.from_pretrained(CLIP_MODEL),
    CLIPVisionModelWithProjection.from_pretrained(CLIP_MODEL, { dtype: "fp32" }),
  ]);
  return new TransformersEmbedder(
    "clip-vit-base-patch32",
    processor,
    model,
    (o) => o.image_embeds?.data as Float32Array | undefined,
  );
}
