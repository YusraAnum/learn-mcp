// How close is close enough? Something is always nearest, so without a lowest
// similarity the search would hand the model the closest WRONG rule. Below
// this number the tools abstain.
//
// Each model spreads its scores differently, so the number belongs to the
// model. bge-m3's 0.55 was measured, not guessed (NOTES.md): at 0.5 a question
// the policies don't cover got a rule back, and from 0.56 up real answers are lost.
// Measure again (npm run eval:retrieval) before changing it.
const MIN_SIMILARITY: Record<string, number> = {
  "@cf/baai/bge-m3": 0.55,
  "test-words-v1": 0.3,
};

export function minSimilarity(model: string): number {
  const value = MIN_SIMILARITY[model];
  if (value === undefined) throw new Error(`No similarity threshold is set for the model ${model}.`);
  return value;
}
