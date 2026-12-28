import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Headers } from "./types.js";

export function header(headers: Headers, name: string): string | undefined {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === want) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

export const bodyString = (raw: Buffer | string): string => (typeof raw === "string" ? raw : raw.toString("utf8"));

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export const hmacSha256 = (secret: string, data: string | Buffer, encoding: "hex" | "base64") =>
  createHmac("sha256", secret).update(data).digest(encoding);

export const newToken = (): string => randomUUID();

export function parseJson(raw: Buffer | string): unknown {
  try {
    return JSON.parse(bodyString(raw));
  } catch {
    return undefined;
  }
}

/** Reads a nested property path; returns undefined on any missing step. */
export function pick(obj: unknown, path: string[]): unknown {
  let cur: unknown = obj;
  for (const p of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

export const str = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : typeof v === "number" ? String(v) : undefined;
