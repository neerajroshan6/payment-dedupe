import { describe, expect, it } from "vitest";
import { cashfree, paytm, paytmParamString, paytmSign, paytmVerify, razorpay } from "../src/index.js";
import { extractJsonMember } from "../src/gateways/paytm.js";
import { signCashfree, signPaytmForm, signPaytmJson, signRazorpay } from "../src/testing.js";

// Test-only secrets.
const SECRET = "test_webhook_secret";
const OLD_SECRET = "test_old_secret";
const PAYTM_KEY = "testmerchantkey1";
const NOW = 1_780_000_000_000;

describe("razorpay", () => {
  const body = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_test1" } } } });
  const req = (sig: string, extra: Record<string, string> = {}) => ({ headers: { "X-Razorpay-Signature": sig, ...extra }, rawBody: body });

  it("verifies with current or rotated secrets", () => {
    expect(razorpay.verify(req(signRazorpay(body, SECRET)), [SECRET], NOW)).toBe(true);
    expect(razorpay.verify(req(signRazorpay(body, OLD_SECRET)), [SECRET, OLD_SECRET], NOW)).toBe(true);
    expect(razorpay.verify(req(signRazorpay(body, "wrong")), [SECRET], NOW)).toBe(false);
    expect(razorpay.verify({ headers: {}, rawBody: body }, [SECRET], NOW)).toBe(false);
  });
  it("rejects a body changed after signing", () => {
    expect(razorpay.verify({ headers: { "x-razorpay-signature": signRazorpay(body, SECRET) }, rawBody: body + " " }, [SECRET], NOW)).toBe(false);
  });
  it("prefers the event id header, else event + entity id", () => {
    const withHeader = req("x", { "x-razorpay-event-id": "evt_1" });
    expect(razorpay.eventKey(withHeader, razorpay.parse(withHeader))).toBe("evt_1");
    expect(razorpay.eventKey(req("x"), razorpay.parse(req("x")))).toBe("payment.captured:pay_test1");
    expect(razorpay.eventKey({ headers: {}, rawBody: "{}" }, {})).toBeUndefined();
  });
});

describe("cashfree", () => {
  const body = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: "ord_1" }, payment: { cf_payment_id: 991 } } });
  const gw = cashfree();
  const req = (ts: number, sig: string) => ({ headers: { "x-webhook-timestamp": String(ts), "x-webhook-signature": sig }, rawBody: body });

  it("verifies timestamp + body", () => {
    expect(gw.verify(req(NOW, signCashfree(body, NOW, SECRET)), [SECRET], NOW)).toBe(true);
    expect(gw.verify(req(NOW, signCashfree(body, NOW + 1, SECRET)), [SECRET], NOW)).toBe(false);
  });
  it("rejects stale timestamps", () => {
    const old = NOW - 10 * 60_000;
    expect(gw.verify(req(old, signCashfree(body, old, SECRET)), [SECRET], NOW)).toBe(false);
  });
  it("derives a key", () => {
    expect(gw.eventKey(req(NOW, ""), gw.parse(req(NOW, "")))).toBe("PAYMENT_SUCCESS_WEBHOOK:991");
    expect(gw.eventKey({ headers: { "x-idempotency-key": "idem-1" }, rawBody: body }, {})).toBe("idem-1");
  });
});

describe("paytm checksum", () => {
  it("round-trips and fails on tamper or wrong key", () => {
    const sig = paytmSign("a|b|c", PAYTM_KEY);
    expect(paytmVerify("a|b|c", PAYTM_KEY, sig)).toBe(true);
    expect(paytmVerify("a|b|d", PAYTM_KEY, sig)).toBe(false);
    expect(paytmVerify("a|b|c", "othermerchantkey", sig)).toBe(false);
    expect(paytmVerify("a|b|c", PAYTM_KEY, "not-base64!!")).toBe(false);
  });
  it("is deterministic for a fixed salt", () => {
    expect(paytmSign("x", PAYTM_KEY, "abcd")).toBe(paytmSign("x", PAYTM_KEY, "abcd"));
  });
  it("builds the sorted param string", () => {
    expect(paytmParamString({ b: "2", a: "1", c: "null", CHECKSUMHASH: "zz", d: null })).toBe("1|2||");
  });
  it("rejects keys that are not 16 bytes", () => {
    expect(() => paytmSign("x", "short")).toThrow(/16 bytes/);
  });
});

describe("paytm adapter", () => {
  it("verifies form callbacks", () => {
    const fields = { ORDERID: "ORD1", TXNID: "TXN1", STATUS: "TXN_SUCCESS", TXNAMOUNT: "100.00" };
    const form = new URLSearchParams({ ...fields, CHECKSUMHASH: signPaytmForm(fields, PAYTM_KEY) }).toString();
    const req = { headers: { "content-type": "application/x-www-form-urlencoded" }, rawBody: form };
    expect(paytm.verify(req, [PAYTM_KEY], NOW)).toBe(true);
    expect(paytm.eventKey(req, paytm.parse(req))).toBe("ORD1:TXN1:TXN_SUCCESS");
    const tampered = { ...req, rawBody: form.replace("100.00", "1.00") };
    expect(paytm.verify(tampered, [PAYTM_KEY], NOW)).toBe(false);
  });
  it("verifies JSON bodies over the exact body text", () => {
    const bodyJson = '{"orderId":"ORD2","txnId":"TXN2","resultInfo":{"resultStatus":"TXN_SUCCESS"}, "note":"a,}\\"b"}';
    const raw = `{"head":{"signature":"${signPaytmJson(bodyJson, PAYTM_KEY)}"},"body":${bodyJson}}`;
    const req = { headers: { "content-type": "application/json" }, rawBody: raw };
    expect(paytm.verify(req, [PAYTM_KEY], NOW)).toBe(true);
    expect(paytm.eventKey(req, paytm.parse(req))).toBe("ORD2:TXN2:TXN_SUCCESS");
  });
});

describe("extractJsonMember", () => {
  it("returns raw member text, ignoring nested and string look-alikes", () => {
    const json = '{ "x": "\\"body\\": 1", "nested": {"body": 2}, "body" : {"a":[1,{"b":"}"}]} , "z": 3}';
    expect(extractJsonMember(json, "body")).toBe('{"a":[1,{"b":"}"}]}');
    expect(extractJsonMember('{"body": 42}', "body")).toBe("42");
    expect(extractJsonMember('{"body": "s"}', "body")).toBe('"s"');
    expect(extractJsonMember('{"other": 1}', "body")).toBeUndefined();
  });
  it("is linear on large input", () => {
    const big = `{"pad":"${"a".repeat(2_000_000)}","body":1}`;
    const t = Date.now();
    expect(extractJsonMember(big, "body")).toBe("1");
    expect(Date.now() - t).toBeLessThan(500);
  });
});
