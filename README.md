# payment-dedupe

[![CI](https://github.com/neerajroshan6/payment-dedupe/actions/workflows/ci.yml/badge.svg)](https://github.com/neerajroshan6/payment-dedupe/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/payment-dedupe)](https://www.npmjs.com/package/payment-dedupe) [![license](https://img.shields.io/npm/l/payment-dedupe)](https://github.com/neerajroshan6/payment-dedupe/blob/main/LICENSE) [![node](https://img.shields.io/node/v/payment-dedupe)](https://www.npmjs.com/package/payment-dedupe) [![GitHub](https://img.shields.io/badge/GitHub-neerajroshan6%2Fpayment--dedupe-181717?logo=github)](https://github.com/neerajroshan6/payment-dedupe)

Stops duplicate payment webhooks from Razorpay, Paytm and Cashfree from being processed twice. It verifies the signature, derives an idempotency key per event, and claims that key in Redis or Postgres before your handler runs.

Gateways redeliver webhooks on timeouts and non-2xx responses, and sometimes send the same event twice anyway. Without a shared lock, two app instances can both mark the same order paid, issue the same policy or send the same payout.

```sh
npm install payment-dedupe
```

## How it decides

| State of the event key | Response | Gateway behaviour |
|---|---|---|
| Signature invalid | `401` | Retries, then gives up. Alert on these. |
| No key derivable | `400` | Retries. Investigate the payload. |
| New | Handler runs | |
| Handler succeeded | `200`, key marked **completed** for `retainMs` (default 7 days) | Stops retrying |
| Handler threw | `500`, key **released** | Retries; the retry is processed |
| Already completed | `200 { duplicate: true }` | Stops retrying |
| Another delivery is processing it | `409` | Retries later, which covers the case where that delivery fails |

The processing lock expires after `lockTtlMs` (default 60 s). After that a new delivery can take over from a crashed worker. A worker that finishes after losing its lock cannot mark the key completed, and an `onEvent` `lock_lost` event is emitted. Set `lockTtlMs` above the handler's worst-case run time and `retainMs` above the gateway's retry window.

The keys are `<gateway>:<event key>`:

| Gateway | Signature | Event key |
|---|---|---|
| `razorpay` | `X-Razorpay-Signature` = hex HMAC-SHA256(raw body) | `X-Razorpay-Event-Id`, else `event:entityId` |
| `cashfree()` | `x-webhook-signature` = base64 HMAC-SHA256(`x-webhook-timestamp` + raw body); timestamps more than 5 min off are rejected | `x-idempotency-key`, else `type:cf_payment_id` |
| `paytm` | Form `CHECKSUMHASH` or JSON `head.signature`, Paytm AES checksum | `orderId:txnId:status` |

Status is part of the Paytm key, so a `PENDING` notification followed by `TXN_SUCCESS` is processed twice: once per status. Each gateway's header names and signing scheme come from its public docs. Check them against the docs for the API version your account is on. A local clone of each gateway's docs makes that easy.

## Express

```ts
import express from "express";
import Redis from "ioredis";
import { RedisStore, razorpay } from "payment-dedupe";
import { paymentDedupe } from "payment-dedupe/express";

const redis = new Redis(process.env.REDIS_URL!);
const app = express();

app.post(
  "/webhooks/razorpay",
  express.raw({ type: "*/*", limit: "256kb" }), // the signature is over the raw bytes
  paymentDedupe({
    gateway: razorpay,
    store: new RedisStore({ send: (args) => redis.call(args[0]!, ...args.slice(1)) }),
    secrets: [process.env.RAZORPAY_WEBHOOK_SECRET!], // add the old secret here while rotating
    onEvent: (e) => logger.info({ dedupe: e.type, key: "key" in e ? e.key : undefined }),
  }),
  async (req, res) => {
    await markOrderPaid(req.paymentWebhook!.payload); // finish the work first...
    res.sendStatus(200); // ...then respond: a 2xx marks the event completed
  },
);
```

Respond only after the work is done. A 2xx marks the key completed. Any other status, or a dropped connection, releases it.

## Framework-agnostic

```ts
import { createDedupe, cashfree, PostgresStore } from "payment-dedupe";

const dedupe = createDedupe({ gateway: cashfree(), store: new PostgresStore({ client: pool }), secrets: process.env.CASHFREE_SECRET! });
const { status, body } = await dedupe.handle({ headers, rawBody }, async ({ key, payload }) => {
  await applyPayment(payload);
});
```

`dedupe.begin(req)` splits the flow so you can call `complete()` or `release()` yourself.

## Stores

- **`RedisStore({ send, prefix })`** uses `SET NX PX` to claim. Completing and releasing are compare-and-set Lua scripts. `send` takes a raw command array, so it works with ioredis (`client.call`) and node-redis (`client.sendCommand`).
- **`PostgresStore({ client, table })`** uses `INSERT ... ON CONFLICT DO UPDATE WHERE expires_at <= now()`, so only one concurrent claim wins. Create the table from `postgresSchema(table)` in your migrations, and schedule `purgeExpired()`. Table names must be plain lowercase identifiers.
- **`MemoryStore`** is for a single process only. Use it in tests.

## Testing your handlers

`payment-dedupe/testing` exports `signRazorpay`, `signCashfree`, `signPaytmForm` and `signPaytmJson`, for building signed deliveries with test secrets.

To run the Redis integration suite, point `REDIS_URL` at a disposable instance. The Postgres store contract runs on PGlite by default, and also against a real server when `DATABASE_URL` is set.

## Security and compliance notes

- Secrets come from your environment or secrets manager. Pass several to rotate without downtime. Signatures are compared in constant time.
- Signatures are verified before any parsing that reaches your handler, and before any store write. Cap the body size in your body parser.
- `onEvent` receives keys and outcomes, never payloads. Webhook payloads can carry payer name, VPA, phone and email, which are personal data under the DPDP Act 2023. Keep them out of logs.
- Keep the Redis and Postgres used here in the same region as the rest of your payment data. RBI's payment data storage directive requires payment system data to be stored in India.

## Releasing

Releases run from GitHub Actions with [changesets](https://github.com/changesets/changesets) and npm trusted publishing. Nobody publishes from a laptop, and there is no npm token in the repo.

1. With your change, run `npx changeset`, pick patch, minor or major, describe the change, and commit the generated file.
2. On push to `main`, the Release workflow opens or updates a "chore: version packages" PR with the version bump and CHANGELOG entry.
3. Merging that PR publishes to npm with provenance and creates a GitHub release.

## License

MIT
