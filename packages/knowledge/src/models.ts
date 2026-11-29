import {
  AutoModelForSequenceClassification,
  AutoTokenizer,
  type FeatureExtractionPipeline,
  type PreTrainedModel,
  type PreTrainedTokenizer,
  pipeline,
} from "@huggingface/transformers";

export const EMBEDDING_MODEL = "Xenova/bge-small-en-v1.5";
export const EMBEDDING_DIMENSIONS = 384;
export const RERANKER_MODEL = "Xenova/ms-marco-MiniLM-L-6-v2";

const QUERY_INSTRUCTION = "Represent this sentence for searching relevant passages: ";
const EMBED_BATCH = 16;
const RERANK_MAX_TOKENS = 192;

export interface TextEmbedder {
  embedDocuments(texts: readonly string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

export interface PassageReranker {
  score(query: string, passages: readonly string[]): Promise<number[]>;
}

export class Embedder implements TextEmbedder {
  private readonly extract: FeatureExtractionPipeline;

  private constructor(extract: FeatureExtractionPipeline) {
    this.extract = extract;
  }

  static async load(): Promise<Embedder> {
    return new Embedder(await pipeline("feature-extraction", EMBEDDING_MODEL, { dtype: "q8" }));
  }

  private async run(texts: string[]): Promise<number[][]> {
    const output = await this.extract(texts, { pooling: "cls", normalize: true });
    return output.tolist() as number[][];
  }

  async embedDocuments(texts: readonly string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      vectors.push(...(await this.run(texts.slice(i, i + EMBED_BATCH))));
    }
    return vectors;
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vector] = await this.run([QUERY_INSTRUCTION + text]);
    if (!vector) throw new Error("embedding model returned no vector");
    return vector;
  }
}

export class Reranker implements PassageReranker {
  private readonly tokenizer: PreTrainedTokenizer;
  private readonly model: PreTrainedModel;

  private constructor(tokenizer: PreTrainedTokenizer, model: PreTrainedModel) {
    this.tokenizer = tokenizer;
    this.model = model;
  }

  static async load(): Promise<Reranker> {
    const [tokenizer, model] = await Promise.all([
      AutoTokenizer.from_pretrained(RERANKER_MODEL),
      AutoModelForSequenceClassification.from_pretrained(RERANKER_MODEL, { dtype: "q8" }),
    ]);
    return new Reranker(tokenizer, model);
  }

  async score(query: string, passages: readonly string[]): Promise<number[]> {
    if (passages.length === 0) return [];
    const inputs = this.tokenizer(
      passages.map(() => query),
      { text_pair: [...passages], padding: true, truncation: true, max_length: RERANK_MAX_TOKENS },
    );
    const { logits } = await this.model(inputs);
    return (logits.tolist() as number[][]).map((row) => row[0] ?? Number.NEGATIVE_INFINITY);
  }
}
