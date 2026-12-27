declare module "cloudflare:workers" {
  export const env: any;
  /** This Worker's own exports: its Durable Object classes, ready to call. */
  export const exports: unknown;
  export abstract class DurableObject {}
}