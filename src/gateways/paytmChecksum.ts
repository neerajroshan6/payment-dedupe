import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { safeEqual } from "../util.js";

// Paytm checksum: base64(AES-128-CBC(sha256hex(data + "|" + salt) + salt)) with a fixed IV.
const IV = "@@@@&&&&####$$$$";
const SALT_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Sorted values joined with "|"; null/"null" become empty. CHECKSUMHASH is excluded. */
export function paytmParamString(params: Record<string, string | null | undefined>): string {
  return Object.keys(params)
    .filter((k) => k !== "CHECKSUMHASH")
    .sort()
    .map((k) => {
      const v = params[k];
      return v === null || v === undefined || v.toLowerCase() === "null" ? "" : v;
    })
    .join("|");
}

const hashWithSalt = (data: string, salt: string) => createHash("sha256").update(`${data}|${salt}`).digest("hex") + salt;

function cipherKey(merchantKey: string): Buffer {
  const key = Buffer.from(merchantKey, "utf8");
  if (key.length !== 16) throw new TypeError("Paytm merchant key must be 16 bytes");
  return key;
}

export function paytmSign(data: string, merchantKey: string, salt?: string): string {
  const s = salt ?? Array.from(randomBytes(4), (b) => SALT_CHARS[b % SALT_CHARS.length]).join("");
  const cipher = createCipheriv("aes-128-cbc", cipherKey(merchantKey), IV);
  return Buffer.concat([cipher.update(hashWithSalt(data, s), "utf8"), cipher.final()]).toString("base64");
}

export function paytmVerify(data: string, merchantKey: string, checksum: string): boolean {
  try {
    const decipher = createDecipheriv("aes-128-cbc", cipherKey(merchantKey), IV);
    const decoded = Buffer.concat([decipher.update(checksum, "base64"), decipher.final()]).toString("utf8");
    if (decoded.length < 5) return false;
    return safeEqual(decoded, hashWithSalt(data, decoded.slice(-4)));
  } catch {
    return false;
  }
}
