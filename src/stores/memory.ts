import type { AcquireResult, DedupeStore } from "../types.js";
import { newToken } from "../util.js";

type Entry = { status: "processing" | "completed"; token: string; expiresAt: number };

/** Single-process store for tests and local development. Not shared across instances. */
export class MemoryStore implements DedupeStore {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  async acquire(key: string, lockTtlMs: number): Promise<AcquireResult> {
    const existing = this.entries.get(key);
    if (existing && existing.expiresAt > this.now()) {
      return { status: existing.status === "completed" ? "completed" : "in_progress" };
    }
    const token = newToken();
    this.entries.set(key, { status: "processing", token, expiresAt: this.now() + lockTtlMs });
    return { status: "acquired", token };
  }

  async complete(key: string, token: string, retainMs: number): Promise<boolean> {
    const e = this.entries.get(key);
    if (!e || e.token !== token || e.status !== "processing") return false;
    this.entries.set(key, { status: "completed", token, expiresAt: this.now() + retainMs });
    return true;
  }

  async release(key: string, token: string): Promise<void> {
    const e = this.entries.get(key);
    if (e && e.token === token && e.status === "processing") this.entries.delete(key);
  }
}
