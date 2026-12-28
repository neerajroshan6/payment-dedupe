import type { GatewayAdapter } from "../types.js";
import { header, hmacSha256, parseJson, pick, safeEqual, str } from "../util.js";

/**
 * Razorpay: `X-Razorpay-Signature` is hex HMAC-SHA256 of the raw body with the webhook secret.
 * Key: `X-Razorpay-Event-Id`, else event name plus payment/refund/order entity id.
 */
export const razorpay: GatewayAdapter = {
  name: "razorpay",
  verify(req, secrets) {
    const sig = header(req.headers, "x-razorpay-signature");
    if (!sig) return false;
    return secrets.some((s) => safeEqual(hmacSha256(s, req.rawBody, "hex"), sig));
  },
  parse: (req) => parseJson(req.rawBody),
  eventKey(req, payload) {
    const eventId = header(req.headers, "x-razorpay-event-id");
    if (eventId) return eventId;
    const event = str(pick(payload, ["event"]));
    const entityId = ["payment", "refund", "order"].map((e) => str(pick(payload, ["payload", e, "entity", "id"]))).find(Boolean);
    return event && entityId ? `${event}:${entityId}` : undefined;
  },
};
