import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryStore, PostgresStore, postgresSchema, RedisStore, type DedupeStore } from "../src/index.js";

// Redis and Postgres suites run when REDIS_URL / DATABASE_URL point at disposable local instances.
const REDIS_URL = process.env.REDIS_URL;
const DATABASE_URL = process.env.DATABASE_URL;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uniq = () => `test:${Math.random().toString(36).slice(2)}`;

function contract(name: string, getStore: () => DedupeStore) {
  describe(`${name} store contract`, () => {
    it("acquires once, then reports in_progress, then completed", async () => {
      const store = getStore();
      const key = uniq();
      const a = await store.acquire(key, 5_000);
      expect(a.status).toBe("acquired");
      expect((await store.acquire(key, 5_000)).status).toBe("in_progress");
      if (a.status === "acquired") expect(await store.complete(key, a.token, 5_000)).toBe(true);
      expect((await store.acquire(key, 5_000)).status).toBe("completed");
    });

    it("grants exactly one of many concurrent claims", async () => {
      const store = getStore();
      const key = uniq();
      const results = await Promise.all(Array.from({ length: 25 }, () => store.acquire(key, 5_000)));
      expect(results.filter((r) => r.status === "acquired")).toHaveLength(1);
    });

    it("release frees the key; a wrong token cannot release or complete", async () => {
      const store = getStore();
      const key = uniq();
      const a = await store.acquire(key, 5_000);
      if (a.status !== "acquired") throw new Error("expected acquire");
      await store.release(key, "00000000-0000-0000-0000-000000000000");
      expect((await store.acquire(key, 5_000)).status).toBe("in_progress");
      expect(await store.complete(key, "00000000-0000-0000-0000-000000000000", 5_000)).toBe(false);
      await store.release(key, a.token);
      expect((await store.acquire(key, 5_000)).status).toBe("acquired");
    });

    it("expires locks so a new claim can take over", async () => {
      const store = getStore();
      const key = uniq();
      const a = await store.acquire(key, 50);
      await sleep(120);
      const b = await store.acquire(key, 5_000);
      expect(b.status).toBe("acquired");
      if (a.status === "acquired") expect(await store.complete(key, a.token, 5_000)).toBe(false);
    });
  });
}

contract("memory", () => new MemoryStore());

describe.runIf(!!REDIS_URL)("redis", async () => {
  const { default: Redis } = await import("ioredis");
  const client = new Redis(REDIS_URL ?? "");
  afterAll(async () => {
    await client.quit();
  });
  contract("redis", () => new RedisStore({ send: (args) => client.call(args[0]!, ...args.slice(1)), prefix: "pd-test:" }));
});

describe.runIf(!!DATABASE_URL)("postgres", async () => {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  const table = `pd_test_${process.pid}`;
  beforeAll(async () => {
    await pool.query(postgresSchema(table));
  });
  afterAll(async () => {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.end();
  });
  contract("postgres", () => new PostgresStore({ client: pool, table }));

  it("purges expired rows", async () => {
    const store = new PostgresStore({ client: pool, table });
    await store.acquire(uniq(), 1);
    await sleep(20);
    expect(await store.purgeExpired()).toBeGreaterThanOrEqual(1);
  });
});

// Real Postgres engine (WASM) so the SQL is exercised without a server. Single connection,
// so the concurrency case checks SQL correctness rather than lock contention.
describe("postgres (pglite)", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  const client = { query: (text: string, params?: unknown[]) => db.query<Record<string, unknown>>(text, params) };
  beforeAll(async () => {
    await db.exec(postgresSchema("billing_dedupe"));
  });
  afterAll(async () => {
    await db.close();
  });
  contract("pglite", () => new PostgresStore({ client, table: "billing_dedupe" }));

  it("purges expired rows", async () => {
    const store = new PostgresStore({ client, table: "billing_dedupe" });
    await store.acquire(uniq(), 1);
    await sleep(20);
    expect(await store.purgeExpired()).toBeGreaterThanOrEqual(1);
  });
});

describe("postgres identifiers", () => {
  it("rejects unsafe table names", () => {
    expect(() => postgresSchema("x; DROP TABLE users")).toThrow();
    expect(() => new PostgresStore({ client: { query: async () => ({ rows: [] }) }, table: 'a"b' })).toThrow();
    expect(postgresSchema("billing.webhook_dedupe")).toContain("billing_webhook_dedupe_expires_at_idx");
  });
});
