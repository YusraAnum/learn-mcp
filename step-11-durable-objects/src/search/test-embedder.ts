// A stand-in for the real model, for unit tests and CI: no network, no account,
// and the same text always gives the same numbers.
//
// It is NOT a language model. Each word adds 1 at a place chosen from its
// letters, and a short fixed list sends words that mean the same to the same
// place ("new", "first-time"). So it shows the search is wired correctly (the
// right company, citations, abstaining), not how good the real model is.
import { DIMENSIONS, type Embedder } from "./embedder.ts";

/** Each line is one idea: every word on it lands on the first word's place. */
const SAME_IDEA = [
  "discount off cheaper reduction percent promotion",
  "new first first-time",
  "return refund back",
  "open unsealed used",
  "sealed unopened",
  "damaged broken faulty spoiled crushed",
  "late overdue",
  "pay pays paid payment invoice bill settle",
  "credit owe debt",
  "approve approval approved",
  "customer client buyer account shop",
  "purchase order buy sale",
  "delivery deliver delivered arrive arrived shipped here",
  "sweet sweeten sugar syrup",
  "cold fridge chilled",
  "warm hot",
  "combined stack",
  "food coffee",
  "report send",
  "dairy milk butter",
  "fee charge",
  "restocking warehouse",
  "days long",
];
const IDEAS = new Map(SAME_IDEA.flatMap((line) => line.split(" ").map((word) => [stem(word), stem(line.split(" ")[0])] as const)));

const COMMON = new Set(
  "a an and any are as at be been before by can can't do does each for from get gets give has have how i if in is it its may more most must my no not of on one or our so than that the their them then they this to too up us we what when which who will with without you your".split(" "),
);

/** "discounted" becomes "discount"; "expire" and "expires" both become "expir". Rough, but always the same. */
function stem(word: string): string {
  return word.length > 4 ? word.replace(/(ings?|ed|es|e|s)$/, "") : word;
}

/** FNV-1a, a small hash: turns a word into a place from 0 to 1023. */
function place(word: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 0x01000193) >>> 0;
  return hash % DIMENSIONS;
}

export const testEmbedder: Embedder = {
  model: "test-words-v1",
  async embed(texts) {
    return texts.map((text) => {
      const numbers = new Array<number>(DIMENSIONS).fill(0);
      const words = text.toLowerCase().replaceAll("%", " percent ").match(/[a-z0-9]+(?:['.,-][a-z0-9]+)*/g) ?? [];
      const used = words.filter((w) => !COMMON.has(w));
      // A text of only common words still needs a direction.
      for (const word of used.length ? used : ["(nothing)"]) {
        const root = stem(word);
        numbers[place(IDEAS.get(root) ?? root)] += 1;
      }
      return numbers;
    });
  },
};
