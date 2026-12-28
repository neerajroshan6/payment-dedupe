import { hmacSha256 } from "./util.js";
import { paytmParamString, paytmSign } from "./gateways/paytmChecksum.js";

// Signers for building test deliveries. Use test secrets only.

export const signRazorpay = (rawBody: string, secret: string): string => hmacSha256(secret, rawBody, "hex");

export const signCashfree = (rawBody: string, timestampMs: number, secret: string): string =>
  hmacSha256(secret, String(timestampMs) + rawBody, "base64");

/** CHECKSUMHASH for a form-encoded Paytm callback. */
export const signPaytmForm = (fields: Record<string, string>, merchantKey: string): string =>
  paytmSign(paytmParamString(fields), merchantKey);

/** `head.signature` for a JSON Paytm body; pass the exact serialized `body` text. */
export const signPaytmJson = (bodyJson: string, merchantKey: string): string => paytmSign(bodyJson, merchantKey);
