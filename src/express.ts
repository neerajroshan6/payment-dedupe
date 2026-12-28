import type { NextFunction, Request, RequestHandler, Response } from "express";
import { createDedupe, type DedupeOptions } from "./core.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      paymentWebhook?: { key: string; payload: unknown };
      rawBody?: Buffer;
    }
  }
}

/**
 * Express middleware. Mount after `express.raw({ type: "*\/*" })` (or a body parser that
 * sets `req.rawBody`). Duplicates are answered here; first deliveries reach the next
 * handler with `req.paymentWebhook`. A 2xx response marks the event completed; any other
 * status, or a dropped connection, releases it for redelivery.
 */
export function paymentDedupe(opts: DedupeOptions): RequestHandler {
  const dedupe = createDedupe(opts);
  return (req: Request, res: Response, next: NextFunction) => {
    const rawBody = req.rawBody ?? (Buffer.isBuffer(req.body) ? req.body : undefined);
    if (!rawBody) {
      next(new Error("payment-dedupe needs the raw request body: mount express.raw() before this middleware"));
      return;
    }
    dedupe
      .begin({ headers: req.headers, rawBody })
      .then((started) => {
        if (!started.proceed) {
          res.status(started.response.status).json(started.response.body);
          return;
        }
        let settled = false;
        const settle = (success: boolean) => {
          if (settled) return;
          settled = true;
          (success ? started.complete() : started.release()).catch(() => undefined);
        };
        res.on("finish", () => settle(res.statusCode >= 200 && res.statusCode < 300));
        res.on("close", () => settle(false));
        req.paymentWebhook = { key: started.key, payload: started.payload };
        next();
      })
      .catch(next);
  };
}
