export type HeaderValue = string | string[] | undefined;
export type Headers = Record<string, HeaderValue>;

export interface WebhookRequest {
  /** Header names are matched case-insensitively. */
  headers: Headers;
  /** Exact bytes received. Signatures are computed over the raw body, never a re-serialized one. */
  rawBody: Buffer | string;
}

export interface GatewayAdapter {
  readonly name: string;
  /** True when any of the secrets produced the request's signature. */
  verify(req: WebhookRequest, secrets: readonly string[], now: number): boolean;
  /** Parsed payload passed to the handler. */
  parse(req: WebhookRequest): unknown;
  /** Stable key for this event across redeliveries, or undefined when none can be derived. */
  eventKey(req: WebhookRequest, payload: unknown): string | undefined;
}

export type AcquireResult =
  | { status: "acquired"; token: string }
  | { status: "in_progress" }
  | { status: "completed" };

export interface DedupeStore {
  /** Atomically claims `key` for `lockTtlMs`, unless it is already processing or completed. */
  acquire(key: string, lockTtlMs: number): Promise<AcquireResult>;
  /** Marks a claimed key completed for `retainMs`. Returns false when the claim was lost. */
  complete(key: string, token: string, retainMs: number): Promise<boolean>;
  /** Drops a claim so the next delivery can process the event. */
  release(key: string, token: string): Promise<void>;
}
