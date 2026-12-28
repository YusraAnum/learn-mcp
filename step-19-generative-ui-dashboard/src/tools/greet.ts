import { z } from "zod";

// The greet tool: takes a required name string and returns a friendly greeting.
// Input schema validated with Zod 4; tight and specific.
export const greetInput = z.object({
  name: z.string().describe("The name to greet"),
});

export type GreetInput = z.infer<typeof greetInput>;

// Output: simple text response with the greeting
export const greetOutput = z.object({
  greeting: z.string().describe("The friendly greeting message"),
});

export type GreetOutput = z.infer<typeof greetOutput>;