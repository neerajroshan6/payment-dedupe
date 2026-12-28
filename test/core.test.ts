import { describe, expect, it, vi } from "vitest";
import { createDedupe, MemoryStore, razorpay, type DedupeEvent } from "../src/index.js";
import { signRazorpay } from "../src/testing.js";

const SECRET = "test_webhook_secret";
const delivery = (id = "pay_1") => {
  const rawBody = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id } } } });
  return { headers: { "x-razorpay-signature": signRazorpay(rawBody, SECRET) }, rawBody };
};

function setup(clock = { t: 1_000_000 }) {
  const events: DedupeEvent[] = [];
  const store = new MemoryStore(() => clock.t);
  const dedupe = createDedupe({ gateway: razorpay, store, secrets: SECRET, lockTtlMs: 1_000, retainMs: 10_000, onEvent: (e) => events.push(e), now: () => clock.t });
  return { dedupe, events, clock, store };
}

describe("createDedupe", () => {
  it("processes once and answers redeliveries with 200 duplicate", async () => {
    const { dedupe } = setup();
    const handler = vi.fn();
    expect(await dedupe.handle(delivery(), handler)).toEqual({ status: 200, body: { ok: true } });
    expect(await dedupe.handle(delivery(), handler)).toEqual({ status: 200, body: { ok: true, duplicate: true } });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0]![0].key).toBe("razorpay:payment.captured:pay_1");
  });

  it("runs the handler once under concurrent deliveries and returns 409 to the rest", async () => {
    const { dedupe } = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const handler = vi.fn(() => gate);
    const first = dedupe.handle(delivery(), handler);
    const others = await Promise.all(Array.from({ length: 5 }, () => dedupe.handle(delivery(), handler)));
    expect(others.every((r) => r.status === 409)).toBe(true);
    release();
    expect((await first).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("releases on handler failure so a retry can succeed", async () => {
    const { dedupe, events } = setup();
    expect((await dedupe.handle(delivery(), () => { throw new Error("db down"); })).status).toBe(500);
    expect(events.some((e) => e.type === "handler_failed")).toBe(true);
    const handler = vi.fn();
    expect((await dedupe.handle(delivery(), handler)).status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("lets a new delivery take over an expired lock; the stale worker sees lock_lost", async () => {
    const { dedupe, events, clock } = setup();
    const stale = await dedupe.begin(delivery());
    clock.t += 2_000;
    const fresh = await dedupe.begin(delivery());
    expect(fresh.proceed).toBe(true);
    if (stale.proceed) expect(await stale.complete()).toBe(false);
    expect(events.some((e) => e.type === "lock_lost")).toBe(true);
  });

  it("forgets completed keys after retention", async () => {
    const { dedupe, clock } = setup();
    await dedupe.handle(delivery(), () => undefined);
    clock.t += 20_000;
    const handler = vi.fn();
    await dedupe.handle(delivery(), handler);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("returns 401 on bad signature and 400 when no key can be derived", async () => {
    const { dedupe } = setup();
    expect((await dedupe.handle({ headers: { "x-razorpay-signature": "bad" }, rawBody: "{}" }, vi.fn())).status).toBe(401);
    expect((await dedupe.handle({ headers: { "x-razorpay-signature": signRazorpay("{}", SECRET) }, rawBody: "{}" }, vi.fn())).status).toBe(400);
  });

  it("ignores a throwing observer", async () => {
    const dedupe = createDedupe({ gateway: razorpay, store: new MemoryStore(), secrets: SECRET, onEvent: () => { throw new Error("x"); } });
    expect((await dedupe.handle(delivery(), () => undefined)).status).toBe(200);
  });

  it("requires secrets", () => {
    expect(() => createDedupe({ gateway: razorpay, store: new MemoryStore(), secrets: [] })).toThrow();
    expect(() => createDedupe({ gateway: razorpay, store: new MemoryStore(), secrets: "" })).toThrow();
  });
});
