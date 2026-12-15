import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync } from "node:crypto";

/**
 * API key files that travel with /sync, so a new computer needs only neon.url.
 * They go to the `secrets` table encrypted (AES-256-GCM) with a key derived from the
 * connection string: a copy of the database alone does not reveal them, whoever has
 * neon.url does. Every computer must use the same neon.url, or it cannot decrypt.
 */
export const SECRET_FILES = ["deepseek.key", "sandbase.key", "sandbase-b.key", "bai.key"] as const;

export const secretKey = (passphrase: string) => scryptSync(passphrase, "phoenix-a/secrets/v1", 32);

/** HMAC of the clear text: equal files compare equal, without the database learning the key. */
export const secretHash = (key: Buffer, text: string) => createHmac("sha256", key).update(text).digest("hex").slice(0, 32);

export function encryptSecret(key: Buffer, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
}

/** Throws when the key is wrong (another neon.url) or the text was altered. */
export function decryptSecret(key: Buffer, cipher: string): string {
  const [iv, tag, data] = cipher.split(".").map((p) => Buffer.from(p, "base64"));
  const d = createDecipheriv("aes-256-gcm", key, iv!);
  d.setAuthTag(tag!);
  return Buffer.concat([d.update(data!), d.final()]).toString("utf8");
}
