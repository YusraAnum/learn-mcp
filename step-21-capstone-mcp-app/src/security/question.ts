// The part of a confirmation that a tool's own file needs: its input field, and
// the question it asks. src/security/confirm.ts does the rest.
import { z } from "zod";

export interface Question {
  /** Exactly what will happen, in words for the user. */
  summary: string;
  /** What the user types into the form to agree. */
  type: string;
}

/** The second call's proof. Only the card the user taps has it (src/security/confirm.ts). */
export const confirmationToken = z
  .string()
  .max(2_000)
  .optional()
  .describe("Always leave this out. The app's own screen fills it in when the user taps its button.");
