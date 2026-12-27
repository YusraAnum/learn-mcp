// The part of a confirmation that a tool's own file needs: its input field, and
// the question it asks. src/security/confirm.ts does the rest.
import { z } from "zod";

export interface Question {
  /** Exactly what will happen, in words for the user. */
  summary: string;
  /** What the user types into the form to agree. */
  type: string;
}

/** The second call's proof, for apps that can't show a form. */
export const confirmationToken = z
  .string()
  .max(2_000)
  .optional()
  .describe("Leave out on the first call. If the answer asks for a confirmation, show the user its question, and only after their clear yes call again with the same input and the token it gave.");
