// Turns text into embeddings, the 1,024 numbers that search by meaning compares.
//
// The question and the passages must be embedded by the SAME model. Each model
// places meanings in its own way, so a distance between numbers from two models
// means nothing. That is why every embedder has a model name, every stored
// embedding carries it, and a search reads only the rows of its own model.
//
// This file has no Worker or Node imports, so the Worker, npm run embed and the
// tests all share it.

export const DIMENSIONS = 1024; // vector(1024) in migration 0008
export const WORKERS_AI_MODEL = "@cf/baai/bge-m3";
/** Texts sent in one call. A long document goes in several, so no single call grows too large. */
export const MAX_BATCH = 100;

export interface Embedder {
  /** Stored beside every embedding this embedder makes. */
  model: string;
  /** One embedding for each text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

/** The model didn't answer, or answered with something that isn't an embedding. */
export class EmbeddingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingError";
  }
}

/** Fails loudly unless there is one embedding per text, each exactly 1,024 real numbers and not all zeros. */
export function checkEmbeddings(value: unknown, expected: number): number[][] {
  if (!Array.isArray(value) || value.length !== expected) {
    throw new EmbeddingError(`Expected ${expected} embeddings, got ${Array.isArray(value) ? value.length : "none"}.`);
  }
  for (const embedding of value as unknown[]) {
    if (!Array.isArray(embedding) || embedding.length !== DIMENSIONS) {
      throw new EmbeddingError(`Expected ${DIMENSIONS} numbers in an embedding, got ${Array.isArray(embedding) ? embedding.length : "none"}.`);
    }
    if (!embedding.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new EmbeddingError("An embedding holds something that isn't a number.");
    }
    // An arrow of length 0 has no direction, so its cosine distance is undefined.
    if (embedding.every((n) => n === 0)) throw new EmbeddingError("An embedding is all zeros.");
  }
  return value as number[][];
}

/** Embeds any number of texts, a batch at a time, and checks every answer. */
export async function embed(embedder: Embedder, texts: string[]): Promise<number[][]> {
  if (texts.some((t) => !t.trim())) throw new EmbeddingError("There is no meaning in an empty text.");
  const all: number[][] = [];
  for (let i = 0; i < texts.length; i += MAX_BATCH) {
    const batch = texts.slice(i, i + MAX_BATCH);
    all.push(...checkEmbeddings(await embedder.embed(batch), batch.length));
  }
  return all;
}

/** The text form pgvector reads, for a parameter cast with $n::vector. */
export function toVector(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}
