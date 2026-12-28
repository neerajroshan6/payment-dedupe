import type { DedupeStore, GatewayAdapter, WebhookRequest } from "./types.js";

export type DedupeEvent =
  | { type: "invalid_signature"; gateway: string }
  | { type: "missing_key"; gateway: string }
  | { type: "duplicate"; gateway: string; key: string; state: "completed" | "in_progress" }
  | { type: "processed"; gateway: string; key: string }
  | { type: "handler_failed"; gateway: string; key: string; error: unknown }
  | { type: "lock_lost"; gateway: string; key: string };

export interface DedupeOptions {
  gateway: GatewayAdapter;
  store: DedupeStore;
  /** Webhook secret, or several during rotation. Load from env or a secrets manager. */
  secrets: string | readonly string[];
  /** How long a delivery holds the processing lock. Should exceed the handler's worst-case run time. Default 60s. */
  lockTtlMs?: number;
  /** How long a completed key blocks redeliveries. Should exceed the gateway's retry window. Default 7 days. */
  retainMs?: number;
  /** Observability hook. Receives keys and outcomes only, never the payload. */
  onEvent?: (event: DedupeEvent) => void;
  now?: () => number;
}

export interface WebhookContext<P = unknown> {
  key: string;
  payload: P;
}

export interface DedupeResult {
  status: 200 | 400 | 401 | 409 | 500;
  body: { ok: boolean; duplicate?: boolean; error?: string };
}

export interface Dedupe {
  /** Verifies, claims the event key, runs `handler` once, and returns the response to send. */
  handle<P = unknown>(req: WebhookRequest, handler: (ctx: WebhookContext<P>) => Promise<void> | void): Promise<DedupeResult>;
  /** Verify and claim only; the caller must later call `complete` or `release`. */
  begin(req: WebhookRequest): Promise<BeginResult>;
}

export type BeginResult =
  | { proceed: true; key: string; payload: unknown; complete: () => Promise<boolean>; release: () => Promise<void> }
  | { proceed: false; response: DedupeResult };

const DAY_MS = 86_400_000;

export function createDedupe(opts: DedupeOptions): Dedupe {
  const secrets = typeof opts.secrets === "string" ? [opts.secrets] : [...opts.secrets];
  if (secrets.length === 0 || secrets.some((s) => !s)) throw new TypeError("secrets must be non-empty");
  const { gateway, store, lockTtlMs = 60_000, retainMs = 7 * DAY_MS, now = Date.now } = opts;
  const emit = (e: DedupeEvent) => {
    try {
      opts.onEvent?.(e);
    } catch {
      // A failing observer must not change webhook handling.
    }
  };

  async function begin(req: WebhookRequest): Promise<BeginResult> {
    if (!gateway.verify(req, secrets, now())) {
      emit({ type: "invalid_signature", gateway: gateway.name });
      return { proceed: false, response: { status: 401, body: { ok: false, error: "invalid_signature" } } };
    }
    const payload = gateway.parse(req);
    const eventKey = gateway.eventKey(req, payload);
    if (!eventKey) {
      emit({ type: "missing_key", gateway: gateway.name });
      return { proceed: false, response: { status: 400, body: { ok: false, error: "missing_event_key" } } };
    }
    const key = `${gateway.name}:${eventKey}`;
    const claim = await store.acquire(key, lockTtlMs);
    if (claim.status === "completed") {
      emit({ type: "duplicate", gateway: gateway.name, key, state: "completed" });
      return { proceed: false, response: { status: 200, body: { ok: true, duplicate: true } } };
    }
    if (claim.status === "in_progress") {
      emit({ type: "duplicate", gateway: gateway.name, key, state: "in_progress" });
      // Non-2xx makes the gateway retry later, in case the in-flight delivery fails.
      return { proceed: false, response: { status: 409, body: { ok: false, duplicate: true, error: "in_progress" } } };
    }
    return {
      proceed: true,
      key,
      payload,
      complete: async () => {
        const ok = await store.complete(key, claim.token, retainMs);
        emit(ok ? { type: "processed", gateway: gateway.name, key } : { type: "lock_lost", gateway: gateway.name, key });
        return ok;
      },
      release: () => store.release(key, claim.token),
    };
  }

  async function handle<P>(req: WebhookRequest, handler: (ctx: WebhookContext<P>) => Promise<void> | void): Promise<DedupeResult> {
    const started = await begin(req);
    if (!started.proceed) return started.response;
    try {
      await handler({ key: started.key, payload: started.payload as P });
    } catch (error) {
      emit({ type: "handler_failed", gateway: gateway.name, key: started.key, error });
      await started.release();
      return { status: 500, body: { ok: false, error: "handler_failed" } };
    }
    await started.complete();
    return { status: 200, body: { ok: true } };
  }

  return { handle, begin };
}
