// The real embedder inside the Worker: bge-m3, through the AI binding, so the
// Worker needs no API token. npm run embed calls the same model over HTTPS.
import { env } from "cloudflare:workers";
import { EmbeddingError, WORKERS_AI_MODEL, type Embedder } from "./embedder";
import { testEmbedder } from "./test-embedder";

export function workersAiEmbedder(ai: Pick<Ai, "run">): Embedder {
  return {
    model: WORKERS_AI_MODEL,
    async embed(texts) {
      let answer: unknown;
      try {
        answer = await ai.run(WORKERS_AI_MODEL, { text: texts });
      } catch (error) {
        // The name only: the message could repeat the text that was sent.
        console.error(JSON.stringify({ event: "embedding_error", error: error instanceof Error ? error.name : "unknown" }));
        throw new EmbeddingError("The embeddings model did not answer. Try again in a few seconds.");
      }
      return (answer as { data?: number[][] }).data ?? [];
    },
  };
}

/** The embedder this Worker uses. Only the tests set EMBEDDER to "test" (vitest.config.ts). */
export function currentEmbedder(): Embedder {
  const choice: string = env.EMBEDDER;
  if (choice === "test") return testEmbedder;
  if (choice === "workers-ai") return workersAiEmbedder(env.AI);
  throw new Error('EMBEDDER must be "workers-ai" or "test". Check cloudflare.config.ts.');
}
