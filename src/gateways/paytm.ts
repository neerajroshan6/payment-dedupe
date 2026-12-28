import type { GatewayAdapter, WebhookRequest } from "../types.js";
import { bodyString, header, parseJson, pick, str } from "../util.js";
import { paytmParamString, paytmVerify } from "./paytmChecksum.js";

type Fields = Record<string, string>;

function formFields(req: WebhookRequest): Fields | undefined {
  const type = header(req.headers, "content-type") ?? "";
  if (!type.includes("application/x-www-form-urlencoded")) return undefined;
  return Object.fromEntries(new URLSearchParams(bodyString(req.rawBody)));
}

/**
 * Paytm: form-encoded callbacks carry `CHECKSUMHASH` over the sorted fields; JSON
 * bodies carry `head.signature` over the serialized `body`, which is extracted from
 * the raw text so no re-serialization changes the signed bytes.
 * Key: order id + transaction id + status.
 */
export const paytm: GatewayAdapter = {
  name: "paytm",
  verify(req, secrets) {
    const form = formFields(req);
    if (form) {
      const checksum = form.CHECKSUMHASH;
      return !!checksum && secrets.some((s) => paytmVerify(paytmParamString(form), s, checksum));
    }
    const raw = bodyString(req.rawBody);
    const signature = str(pick(parseJson(raw), ["head", "signature"]));
    const signedBody = extractJsonMember(raw, "body");
    return !!signature && signedBody !== undefined && secrets.some((s) => paytmVerify(signedBody, s, signature));
  },
  parse: (req) => formFields(req) ?? parseJson(req.rawBody),
  eventKey(_req, payload) {
    const src = (pick(payload, ["body"]) ?? payload) as Record<string, unknown>;
    const order = str(pick(src, ["ORDERID"])) ?? str(pick(src, ["orderId"]));
    const txn = str(pick(src, ["TXNID"])) ?? str(pick(src, ["txnId"]));
    const status = str(pick(src, ["STATUS"])) ?? str(pick(pick(src, ["resultInfo"]), ["resultStatus"]));
    return order && txn && status ? `${order}:${txn}:${status}` : undefined;
  },
};

/** Raw source text of a top-level object member, or undefined. Single pass; assumes valid JSON. */
export function extractJsonMember(json: string, member: string): string | undefined {
  let depth = 0;
  let lastSignificant = "";
  for (let i = 0; i < json.length; i++) {
    const c = json[i]!;
    if (c === " " || c === "\n" || c === "\r" || c === "\t") continue;
    if (c === '"') {
      const end = stringEnd(json, i);
      if (end < 0) return undefined;
      if (depth === 1 && (lastSignificant === "{" || lastSignificant === ",") && json.slice(i + 1, end) === member) {
        let j = end + 1;
        while (/\s/.test(json[j] ?? "")) j++;
        if (json[j] !== ":") return undefined;
        j++;
        while (/\s/.test(json[j] ?? "")) j++;
        return readValue(json, j);
      }
      i = end;
      lastSignificant = '"';
      continue;
    }
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    lastSignificant = c;
  }
  return undefined;
}

/** Index of the closing quote of the string starting at `start`, or -1. */
function stringEnd(json: string, start: number): number {
  for (let i = start + 1; i < json.length; i++) {
    if (json[i] === "\\") i++;
    else if (json[i] === '"') return i;
  }
  return -1;
}

function readValue(json: string, start: number): string | undefined {
  let depth = 0;
  for (let i = start; i < json.length; i++) {
    const c = json[i];
    if (c === '"') {
      const end = stringEnd(json, i);
      if (end < 0) return undefined;
      if (depth === 0) return json.slice(start, end + 1);
      i = end;
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      if (depth === 0) return json.slice(start, i).trimEnd();
      if (--depth === 0) return json.slice(start, i + 1);
    } else if (c === "," && depth === 0) return json.slice(start, i).trimEnd();
  }
  return undefined;
}
