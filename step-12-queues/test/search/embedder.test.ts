// The embedders and the splitter. No network: the Workers AI answers here are made up.
import { env } from "cloudflare:test";
import { describe, it, expect, vi, afterEach } from "vitest";
import { DIMENSIONS, EmbeddingError, MAX_BATCH, embed, toVector, type Embedder } from "../../src/search/embedder";
import { splitPolicy } from "../../src/search/policy-text";
import { testEmbedder } from "../../src/search/test-embedder";
import { currentEmbedder, workersAiEmbedder } from "../../src/search/workers-ai";

const answering = (data: unknown): Embedder => ({ model: "fake", embed: async () => data as number[][] });
const ones = (length = DIMENSIONS) => new Array<number>(length).fill(1);

/** Cosine similarity: 1 for the same direction, 0 for nothing in common. */
function similarity(a: number[], b: number[]): number {
  const dot = (x: number[], y: number[]) => x.reduce((sum, n, i) => sum + n * y[i], 0);
  return dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("embed() fails loudly", () => {
  it.each([
    ["1,023 numbers", [ones(1023)]],
    ["1,025 numbers", [ones(1025)]],
    ["no embeddings", []],
    ["one too many", [ones(), ones()]],
    ["nothing at all", undefined],
    ["a NaN", [[...ones(1023), Number.NaN]]],
    ["text", [[...ones(1023), "1"]]],
    ["all zeros", [new Array(DIMENSIONS).fill(0)]],
  ])("on %s", async (_name, data) => {
    await expect(embed(answering(data), ["a question"])).rejects.toBeInstanceOf(EmbeddingError);
  });

  it("on an empty text, before calling the model", async () => {
    const run = vi.fn();
    await expect(embed({ model: "fake", embed: run }, ["fine", "  "])).rejects.toBeInstanceOf(EmbeddingError);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("embed()", () => {
  it("sends long lists in batches and keeps the order", async () => {
    const sizes: number[] = [];
    const counting: Embedder = {
      model: "fake",
      embed: async (texts) => {
        sizes.push(texts.length);
        return texts.map((t) => [Number(t), ...ones(DIMENSIONS - 1)]);
      },
    };
    const texts = Array.from({ length: MAX_BATCH + 5 }, (_, i) => String(i));
    expect((await embed(counting, texts)).map((v) => v[0])).toEqual(texts.map(Number));
    expect(sizes).toEqual([MAX_BATCH, 5]);
  });

  it("writes a vector the way pgvector reads it", () => {
    expect(toVector([0.5, -1, 2])).toBe("[0.5,-1,2]");
  });
});

describe("the Workers AI embedder", () => {
  it("asks bge-m3 and returns its embeddings", async () => {
    const run = vi.fn(async () => ({ data: [ones()] }));
    const embedder = workersAiEmbedder({ run } as unknown as Ai);
    expect(await embed(embedder, ["a question"])).toEqual([ones()]);
    expect(run).toHaveBeenCalledWith("@cf/baai/bge-m3", { text: ["a question"] });
    expect(embedder.model).toBe("@cf/baai/bge-m3");
  });

  it("turns a failed call into a clear error, and logs neither the text nor the message", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = async () => {
      throw new Error("could not embed: my private question");
    };
    await expect(embed(workersAiEmbedder({ run } as unknown as Ai), ["my private question"])).rejects.toThrow(/did not answer/);
    expect(JSON.stringify(logged.mock.calls)).not.toContain("private");
  });

  it("is not used by the tests: EMBEDDER is 'test' here", () => {
    expect((env as unknown as { EMBEDDER: string }).EMBEDDER).toBe("test");
    expect(currentEmbedder()).toBe(testEmbedder);
  });
});

describe("the test embedder", () => {
  it("gives the same numbers every time, and passes the same checks as the real one", async () => {
    const text = ["Can I give a first-time customer 15% off?", "the and of"];
    expect(await embed(testEmbedder, text)).toEqual(await embed(testEmbedder, text));
  });

  it("puts words that mean the same together, and unrelated text apart", async () => {
    const [question, rule, unrelated] = await embed(testEmbedder, [
      "discount for a new client",
      "A first-time customer may get a discount.",
      "What is the capital of France?",
    ]);
    expect(similarity(question, rule)).toBeGreaterThan(0.9);
    expect(similarity(question, unrelated)).toBeLessThan(0.1);
  });
});

describe("splitPolicy", () => {
  it("makes one passage per rule, each with its line in the document", () => {
    expect(splitPolicy("# Discounts\n\n1. First rule.\n2. Second rule,\n   on two lines.\n\n## More\n- A bullet.\n\nA plain paragraph.")).toEqual({
      title: "Discounts",
      passages: [
        { line: 3, content: "First rule." },
        { line: 4, content: "Second rule, on two lines." },
        { line: 8, content: "A bullet." },
        { line: 10, content: "A plain paragraph." },
      ],
    });
  });

  it("counts lines the same with Windows line endings and a byte order mark", () => {
    expect(splitPolicy("\uFEFF# T\r\n\r\n1. A\r\n2. B")).toEqual(splitPolicy("# T\n\n1. A\n2. B"));
  });

  it("finds nothing in an empty document", () => {
    expect(splitPolicy(" \n\n")).toEqual({ title: "", passages: [] });
  });
});
