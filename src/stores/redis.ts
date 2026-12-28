import type { AcquireResult, DedupeStore } from "../types.js";
import { newToken } from "../util.js";

/**
 * Sends one raw Redis command and resolves its reply. Adapts any client:
 * ioredis `(args) => client.call(...args)`, node-redis `(args) => client.sendCommand(args)`.
 */
export type RedisSend = (args: string[]) => Promise<unknown>;

export interface RedisStoreOptions {
  send: RedisSend;
  /** Prefix for every key. Default "payment-dedupe:". */
  prefix?: string;
}

const PROCESSING = "processing:";
const COMPLETED = "completed";

// Compare-and-set so a worker whose lock expired cannot overwrite a newer claim.
const COMPLETE_LUA = `if redis.call("GET", KEYS[1]) == ARGV[1] then redis.call("SET", KEYS[1], ARGV[2], "PX", ARGV[3]) return 1 end return 0`;
const RELEASE_LUA = `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0`;

export class RedisStore implements DedupeStore {
  private readonly send: RedisSend;
  private readonly prefix: string;

  constructor({ send, prefix = "payment-dedupe:" }: RedisStoreOptions) {
    this.send = send;
    this.prefix = prefix;
  }

  async acquire(key: string, lockTtlMs: number): Promise<AcquireResult> {
    const k = this.prefix + key;
    const token = newToken();
    const set = await this.send(["SET", k, PROCESSING + token, "PX", String(lockTtlMs), "NX"]);
    if (set === "OK") return { status: "acquired", token };
    // Key expired between SET and GET: report in progress so the gateway retries.
    return (await this.send(["GET", k])) === COMPLETED ? { status: "completed" } : { status: "in_progress" };
  }

  async complete(key: string, token: string, retainMs: number): Promise<boolean> {
    const r = await this.send(["EVAL", COMPLETE_LUA, "1", this.prefix + key, PROCESSING + token, COMPLETED, String(retainMs)]);
    return Number(r) === 1;
  }

  async release(key: string, token: string): Promise<void> {
    await this.send(["EVAL", RELEASE_LUA, "1", this.prefix + key, PROCESSING + token]);
  }
}
