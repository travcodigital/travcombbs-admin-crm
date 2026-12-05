import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * 039 · NEET portal password encryption (server only). AES-256-GCM with a 32-byte key from NEET_CREDENTIALS_KEY
 * (64 hex characters, never NEXT_PUBLIC_). Every encryption uses a fresh random 12-byte IV; the student id is bound as
 * additional authenticated data, so a ciphertext copied onto another student fails to decrypt. There is no plaintext
 * fallback: a missing or malformed key raises NeetCredentialsKeyError.
 *
 * Generate a key with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 */

export type EncryptedSecret = { ciphertext: string; iv: string; auth_tag: string; key_version: number };

export const NEET_KEY_VERSION = 1;
export const NEET_KEY_MISSING_MESSAGE =
  "NEET credential encryption is not configured: set NEET_CREDENTIALS_KEY (64 hex characters) on the server and restart.";

export class NeetCredentialsKeyError extends Error {
  readonly code = "CONFIG_MISSING";
}

type Env = Record<string, string | undefined>;

/** Version 1 = NEET_CREDENTIALS_KEY; a later rotation adds NEET_CREDENTIALS_KEY_V<n>. */
function keyFor(version: number, env: Env) {
  const hex = (version === 1 ? env.NEET_CREDENTIALS_KEY : env[`NEET_CREDENTIALS_KEY_V${version}`])?.trim();
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) throw new NeetCredentialsKeyError(NEET_KEY_MISSING_MESSAGE);
  return Buffer.from(hex, "hex");
}

/** Throws NeetCredentialsKeyError when the current key is missing or malformed (checked before any audited action). */
export function assertNeetKey(env: Env = process.env) {
  keyFor(NEET_KEY_VERSION, env);
}

const aad = (studentId: string) => Buffer.from(`neet-credentials:${studentId}`, "utf8");

export function encryptNeetPassword(plain: string, studentId: string, env: Env = process.env): EncryptedSecret {
  const key = keyFor(NEET_KEY_VERSION, env);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(studentId));
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), auth_tag: cipher.getAuthTag().toString("base64"), key_version: NEET_KEY_VERSION };
}

/** Throws on a wrong key, a tampered ciphertext / IV / tag, or a ciphertext belonging to another student. */
export function decryptNeetPassword(secret: EncryptedSecret, studentId: string, env: Env = process.env): string {
  const key = keyFor(secret.key_version, env);
  const iv = Buffer.from(secret.iv, "base64");
  const tag = Buffer.from(secret.auth_tag, "base64");
  if (iv.length !== 12 || tag.length !== 16) throw new Error("Malformed encrypted password.");
  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  decipher.setAAD(aad(studentId));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(secret.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
