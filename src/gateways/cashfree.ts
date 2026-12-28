import type { GatewayAdapter } from "../types.js";
import { bodyString, header, hmacSha256, parseJson, pick, safeEqual, str } from "../util.js";

export interface CashfreeOptions {
  /** Rejects deliveries whose `x-webhook-timestamp` is further than this from now. Default 5 minutes. */
  maxSkewMs?: number;
}

/**
 * Cashfree PG: `x-webhook-signature` is base64 HMAC-SHA256 of `x-webhook-timestamp` + raw body.
 * Key: `x-idempotency-key`, else event type plus cf_payment_id (or order id).
 */
export function cashfree({ maxSkewMs = 5 * 60_000 }: CashfreeOptions = {}): GatewayAdapter {
  return {
    name: "cashfree",
    verify(req, secrets, now) {
      const sig = header(req.headers, "x-webhook-signature");
      const ts = header(req.headers, "x-webhook-timestamp");
      if (!sig || !ts || !/^\d+$/.test(ts)) return false;
      if (Math.abs(now - Number(ts)) > maxSkewMs) return false;
      const signed = ts + bodyString(req.rawBody);
      return secrets.some((s) => safeEqual(hmacSha256(s, signed, "base64"), sig));
    },
    parse: (req) => parseJson(req.rawBody),
    eventKey(req, payload) {
      const idem = header(req.headers, "x-idempotency-key");
      if (idem) return idem;
      const type = str(pick(payload, ["type"]));
      const id = str(pick(payload, ["data", "payment", "cf_payment_id"])) ?? str(pick(payload, ["data", "order", "order_id"]));
      return type && id ? `${type}:${id}` : undefined;
    },
  };
}
