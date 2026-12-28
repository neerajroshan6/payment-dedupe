import type { AcquireResult, DedupeStore } from "../types.js";
import { newToken } from "../util.js";

/** Minimal `pg`-compatible client: `Pool` and `Client` from `pg` both satisfy it. */
export interface PgQueryable {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface PostgresStoreOptions {
  client: PgQueryable;
  /** Table name, optionally schema-qualified. Default "payment_webhook_dedupe". */
  table?: string;
}

const IDENT = /^[a-z_][a-z0-9_]{0,62}(\.[a-z_][a-z0-9_]{0,62})?$/;

function checkTable(table: string): string {
  // Identifiers cannot be bound as parameters, so only plain lowercase names are accepted.
  if (!IDENT.test(table)) throw new TypeError("table must be a lowercase identifier, optionally schema-qualified");
  return table;
}

/** DDL for the dedupe table. Run once from your migration tool. */
export function postgresSchema(table = "payment_webhook_dedupe"): string {
  const t = checkTable(table);
  const idx = `${t.replace(".", "_")}_expires_at_idx`;
  return [
    `CREATE TABLE IF NOT EXISTS ${t} (`,
    `  key text PRIMARY KEY,`,
    `  status text NOT NULL CHECK (status IN ('processing', 'completed')),`,
    `  token uuid NOT NULL,`,
    `  expires_at timestamptz NOT NULL,`,
    `  updated_at timestamptz NOT NULL DEFAULT now()`,
    `);`,
    `CREATE INDEX IF NOT EXISTS ${idx} ON ${t} (expires_at);`,
  ].join("\n");
}

export class PostgresStore implements DedupeStore {
  private readonly client: PgQueryable;
  private readonly table: string;

  constructor({ client, table = "payment_webhook_dedupe" }: PostgresStoreOptions) {
    this.client = client;
    this.table = checkTable(table);
  }

  async acquire(key: string, lockTtlMs: number): Promise<AcquireResult> {
    const token = newToken();
    // Inserts, or takes over a row whose lock or retention has expired; otherwise returns nothing.
    const claimed = await this.client.query(
      `INSERT INTO ${this.table} AS d (key, status, token, expires_at, updated_at)
       VALUES ($1, 'processing', $2, now() + $3::bigint * interval '1 millisecond', now())
       ON CONFLICT (key) DO UPDATE SET status = 'processing', token = EXCLUDED.token, expires_at = EXCLUDED.expires_at, updated_at = now()
       WHERE d.expires_at <= now()
       RETURNING token`,
      [key, token, lockTtlMs],
    );
    if (claimed.rows.length > 0) return { status: "acquired", token };
    const existing = await this.client.query(`SELECT status FROM ${this.table} WHERE key = $1`, [key]);
    return existing.rows[0]?.status === "completed" ? { status: "completed" } : { status: "in_progress" };
  }

  async complete(key: string, token: string, retainMs: number): Promise<boolean> {
    const r = await this.client.query(
      `UPDATE ${this.table} SET status = 'completed', expires_at = now() + $3::bigint * interval '1 millisecond', updated_at = now()
       WHERE key = $1 AND token = $2 AND status = 'processing' RETURNING key`,
      [key, token, retainMs],
    );
    return r.rows.length > 0;
  }

  async release(key: string, token: string): Promise<void> {
    await this.client.query(`DELETE FROM ${this.table} WHERE key = $1 AND token = $2 AND status = 'processing'`, [key, token]);
  }

  /** Deletes expired rows. Schedule periodically; returns the number removed. */
  async purgeExpired(limit = 10_000): Promise<number> {
    const r = await this.client.query(
      `DELETE FROM ${this.table} WHERE key IN (SELECT key FROM ${this.table} WHERE expires_at <= now() LIMIT $1) RETURNING key`,
      [limit],
    );
    return r.rows.length;
  }
}
