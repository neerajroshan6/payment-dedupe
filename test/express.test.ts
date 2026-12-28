import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { MemoryStore, razorpay } from "../src/index.js";
import { paymentDedupe } from "../src/express.js";
import { signRazorpay } from "../src/testing.js";

const SECRET = "test_webhook_secret";
let server: Server;
let base: string;
let processed = 0;
let failNext = false;

beforeAll(async () => {
  const app = express();
  app.post("/webhooks/razorpay", express.raw({ type: "*/*" }), paymentDedupe({ gateway: razorpay, store: new MemoryStore(), secrets: SECRET }), (req, res) => {
    if (failNext) {
      failNext = false;
      res.status(503).end();
      return;
    }
    processed++;
    res.json({ ok: true, key: req.paymentWebhook?.key });
  });
  app.post("/no-raw", express.json(), paymentDedupe({ gateway: razorpay, store: new MemoryStore(), secrets: SECRET }), (_req, res) => res.end());
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(500).json({ error: err.message }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => {
  server.closeAllConnections();
  server.close(() => r());
}));

const send = (path: string, id: string) => {
  const body = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id } } } });
  return fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": signRazorpay(body, SECRET) }, body });
};

describe("express middleware", () => {
  it("passes the first delivery and answers duplicates", async () => {
    const first = await send("/webhooks/razorpay", "pay_e1");
    expect(await first.json()).toEqual({ ok: true, key: "razorpay:payment.captured:pay_e1" });
    const dup = await send("/webhooks/razorpay", "pay_e1");
    expect(await dup.json()).toEqual({ ok: true, duplicate: true });
    expect(processed).toBe(1);
  });

  it("releases on a non-2xx response so the retry is processed", async () => {
    failNext = true;
    expect((await send("/webhooks/razorpay", "pay_e2")).status).toBe(503);
    await new Promise((r) => setTimeout(r, 20));
    expect((await send("/webhooks/razorpay", "pay_e2")).status).toBe(200);
    expect(processed).toBe(2);
  });

  it("errors clearly when the raw body is missing", async () => {
    const r = await send("/no-raw", "pay_e3");
    expect(r.status).toBe(500);
    expect((await r.json()).error).toMatch(/raw request body/);
  });
});
