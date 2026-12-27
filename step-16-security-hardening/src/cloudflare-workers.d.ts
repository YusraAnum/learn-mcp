declare module "cloudflare:workers" {
  export const env: any;
  /** This Worker's own exports: its Durable Object classes, ready to call. */
  export const exports: unknown;
  /** Keeps the Worker alive for work that goes on after the answer. */
  export function waitUntil(promise: Promise<unknown>): void;
  export abstract class DurableObject {}
}