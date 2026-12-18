# wangbons-pay

Cloudflare Worker that creates **Waffo Pancake** checkout sessions and receives signed Waffo payment webhooks for the wangbons shop.

Public source of the tiny payment backend behind [shop.wangbon.xyz](https://shop.wangbon.xyz/). No credentials are stored in this repository — the Merchant ID and RSA private key are Cloudflare Worker secrets.

## Endpoints

| Method + path | What it does |
|---|---|
| `GET /health` | `{ ok: true, service: "wangbons-pay", env }` |
| `GET /api/checkout` | Server-side `client.checkout.anonymous.create(...)` with the product + USD price, then `302` to the hosted Waffo checkout URL. Errors return JSON `502 { error: "checkout_unavailable", message }` |
| `POST /webhook/waffo` | Verifies `X-Waffo-Signature` with `verifyWebhook(rawBody, signature)` from `@waffo/pancake-ts` (raw text body, prod/test keys auto-tried), then stores the raw event in Workers KV under `event:<iso-time>:<uuid>` (TTL 60 days). Bad signatures → `401`. |

## Files

- `index.js` — Worker entry (ES module, ~60 lines)
- `wrangler.example.toml` — bindings/vars template
- `package.json` — `@waffo/pancake-ts` dependency + `wrangler deploy` script

## Deploy it yourself

```bash
npm install
npx wrangler kv namespace create ORDERS        # copy the returned id
cp wrangler.example.toml wrangler.toml         # then fill in the KV id + your product id
npx wrangler secret put WAFFO_MERCHANT_ID      # MER_...
npx wrangler secret put WAFFO_PRIVATE_KEY      # RSA private key (PEM or raw base64; SDK normalizes it)
npx wrangler deploy
```

`wrangler.toml` vars:

| Var | Example | Meaning |
|---|---|---|
| `WAFFO_ENV` | `prod` | `prod` or `test` |
| `WAFFO_PRODUCT_ID` | `PROD_...` | Waffo product to sell |
| `WAFFO_SUCCESS_URL` | `https://shop.wangbon.xyz/` | Where the buyer lands after checkout |

Then register your webhook in Waffo: URL `https://<worker>.<subdomain>.workers.dev/webhook/waffo`, events `order.completed` and `checkout.completed`.

## Design notes

- **Raw body only.** Signature verification runs on `await request.text()` before any parsing.
- **No card data or keys here.** Waffo is the merchant of record; this Worker only asks for a checkout URL and receives events.
- **Idempotency note:** webhook storage is append-only in KV for auditing. If you add fulfilment (emailing files), make it idempotent on `event.id` / `data.orderId`.
- **Runtime:** needs the `nodejs_compat` compatibility flag (the SDK uses Node crypto). Workers bundle ≈ 80 KiB.

## Email fulfilment

When `BREVO_API_KEY` is set, a verified `order.completed` webhook sends a Brevo transactional email to `data.buyerEmail` with the product ZIP attached (the ZIP is stored base64 in KV as `kit:zip.b64`). Fulfilment is deduplicated on `eventId` with `fulfilled:<eventId>` KV keys. Optional vars: `EMAIL_FROM` (verified Brevo sender, default `wangbon3@outlook.com`), `ORDER_BCC`.

## Status

Waffo **production** checkout is live: `/api/checkout` returns a 302 to the hosted checkout, and the production webhook (`order.completed`, `checkout.completed`) is registered. Email fulfilment is deployed and shows `emailConfigured:false` in `/health` until `BREVO_API_KEY` is set. Creem stays the primary checkout on shop.wangbon.xyz until the Waffo button is enabled.
