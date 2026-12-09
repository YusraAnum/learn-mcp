import { z } from "zod";

// The get_time tool: takes an optional IANA timezone and returns the current time.
// If no timezone is provided, defaults to UTC.
// Input schema validated with Zod 4.
export const getTimeInput = z.object({
  timezone: z
    .string()
    .optional()
    .describe("IANA timezone name, e.g. America/New_York. Defaults to UTC."),
});

export type GetTimeInput = z.infer<typeof getTimeInput>;

// Output: simple text response with the current time
export const getTimeOutput = z.object({
  time: z.string().describe("The current time in the given timezone"),
});

export type GetTimeOutput = z.infer<typeof getTimeOutput>;