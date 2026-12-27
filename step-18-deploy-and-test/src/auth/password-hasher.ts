// Password hashing, in a Durable Object because of its CPU limit.
//
// Better Auth hashes with scrypt, which is slow on purpose: about 66 ms of CPU
// on a laptop. The free plan gives a Worker 10 ms a request, so sign-in failed
// with error 1102 on the live server. A Durable Object gets 30 seconds, on the
// free plan too. The hash itself is unchanged, so it is just as strong and
// every password saved before still works.
//
// It stores nothing: no storage call, no field. The password arrives over a
// call inside this Worker, is hashed and is forgotten. Never log an argument.
import { DurableObject, exports } from "cloudflare:workers";
import { hashPassword as scryptHash, verifyPassword as scryptVerify } from "better-auth/crypto";

export class PasswordHasher extends DurableObject {
  hash(password: string): Promise<string> {
    return scryptHash(password);
  }

  verify(hash: string, password: string): Promise<boolean> {
    return scryptVerify({ hash, password });
  }
}

// One object for everyone. Unlike the per-user objects of step 11 its name
// carries no company: nobody has signed in yet, and it keeps no data to mix up.
const hasher = () => (exports as unknown as { PasswordHasher: DurableObjectNamespace<PasswordHasher> }).PasswordHasher.getByName("shared");

/** What Better Auth's emailAndPassword.password option takes. */
export const passwordInDurableObject = {
  hash: async (password: string): Promise<string> => hasher().hash(password),
  verify: async ({ hash, password }: { hash: string; password: string }): Promise<boolean> => hasher().verify(hash, password),
};
