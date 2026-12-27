// Names and numbers of the MCP Events extension (io.modelcontextprotocol/events).
export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

export const HEADER_MISMATCH = -32020;
export const NOT_FOUND = -32023;
export const FORBIDDEN = -32024;
export const RESOURCE_EXHAUSTED = -32025;
export const UNSUPPORTED = -32026;
export const CALLBACK_ENDPOINT_ERROR = -32027;

/**
 * A cursor says "I have seen everything up to here". It is a place in ONE
 * company's own list, and the company comes from the token, so another
 * company's cursor is only a number here.
 */
export const cursorOf = (position: number) => `p${position}`;
/** The place in a cursor, or null if we never made it. */
export function positionOf(cursor: string): number | null {
  const match = /^p(\d{1,9})$/.exec(cursor);
  return match ? Number(match[1]) : null;
}
