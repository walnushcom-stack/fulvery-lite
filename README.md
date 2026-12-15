# Fulvery Lite

Sell one file using Stripe Checkout or a Payment Link. After payment, the buyer gets a download button on the checkout completion page. The file stays in your private Cloudflare R2 bucket; a small Worker checks access before streaming it. No email service or customer account is needed.

## Five-minute local walkthrough

With Node.js 26 installed, open a terminal in this directory:

```sh
node examples/demo.mjs
node --test
```

The demo submits a signed synthetic purchase to the real Worker handler, follows the completion-page link to read the sample file, then submits a full refund. The same link now returns **404**. The tests exercise the SQL against in-memory SQLite; Stripe and R2 are simulated. No package installation, API credentials, network, deployment or payment is required. Five minutes is for the local walkthrough, not a hosted store setup.

## What the buyer gets

One unit of one configured one-time **Stripe Price** unlocks one file. The link expires 24 hours after the successful event and permits three download starts in total, including simultaneous requests. Refreshing the completion page or replaying the webhook does not reset either limit. If the redirect arrives before the webhook, the page asks the buyer to refresh. A full refund revokes further downloads; partial refunds do not. Links can be shared, and a disconnected download may consume an attempt.

| Need | Lite (MIT) | [Fulvery delivery kit](https://walnushlabs.com/fulvery/) |
| --- | --- | --- |
| Completion-page delivery, limited downloads | One file, one Price, quantity one | Configurable product catalog |
| More than one line or quantity-based keys | Not supported | Multiple lines and quantities |
| License keys and device activation | Not included | Included |
| Lemon Squeezy-style license endpoints and import tools | Not included | Included; validate your own clients and migration data |
| Bulk resend and admin CLI | Not included | Included |

Lite does not create Checkout Sessions, send email, fulfill subscriptions, handle disputes or support Stripe Connect. It ignores carts outside its single-item scope instead of delivering the wrong file.

## Wire it to your own test store

1. Create one one-time Stripe test Price. Use it as the only item in a Checkout Session (`mode=payment`) or Payment Link with quantity fixed at one. Use a test Worker, a dedicated D1 database and a private R2 bucket; upload the file at the key you will put in `FILE_KEY`. Keep public bucket access disabled.
2. Use the supplied `wrangler.toml` as a template. Set your own D1 name/ID, bucket name, file key and test Price ID; leave `STRIPE_MODE="test"`. Apply `schema.sql` to that database (for example, `wrangler d1 execute fulvery-lite-test --remote --file=schema.sql` if using the example database name). This setup section, unlike the demo, requires Cloudflare tooling and accounts.
3. Choose the Worker's HTTPS URL. In the same Stripe test account, add an **account** (not connected-account) snapshot webhook at `https://YOUR-WORKER/webhook` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, and `charge.refunded`. Supply its signing secret as Worker secret `STRIPE_WEBHOOK_SECRET` and a test API key permitted to read Checkout Session line items as Worker secret `STRIPE_API_KEY`. Never put either in TOML or Git. Deploy your configured Worker to the chosen URL.
4. Set Checkout's `success_url`, or Payment Link's **After payment → redirect**, to `https://YOUR-WORKER/thanks?session_id={CHECKOUT_SESSION_ID}`. Keep the braces literal: Stripe substitutes the buyer's session ID. Do not substitute a static ID or send the buyer to R2.
5. Validate your own integration in test mode: complete a test checkout, download from the completion page, fully refund the charge, wait for successful webhook delivery, then retry the same link. It must no longer serve the file. Retest the three-attempt limit with a separate order.

The Worker verifies the raw Stripe signature and timestamp before processing an event, checks the purchased line items against your Price, and never grants access on the redirect alone. D1 stores hashed references, counters, expiry and refund state, not email addresses or raw bearer links. Delivery counts download starts, not completed transfers. Replacing the R2 object changes what existing valid links serve; use a dedicated Worker/database/bucket per independently sold file. Use separate credentials and resources for test and live. See [security and reporting](SECURITY.md) before enabling real sales.

## Guides

- [Stripe Managed Payments doesn't deliver files or license keys — how to add delivery yourself](https://walnushlabs.com/guides/stripe-managed-payments-delivery/)
- [Migrating Lemon Squeezy license keys before March 31, 2027 — a checklist](https://walnushlabs.com/guides/lemon-squeezy-license-key-migration/)
- [Your license check returns 403 from a Cloudflare-hosted API? Browser Integrity Check and User-Agent](https://walnushlabs.com/guides/cloudflare-403-browser-integrity-check-user-agent/)

Need license keys, a Lemon Squeezy–shaped license API, multiple items or a migration rehearsal? The full [Fulvery kit](https://walnushlabs.com/fulvery/) is US$29 one-time.

Developed with AI assistance.

[MIT License](LICENSE) · [Full kit and documentation](https://walnushlabs.com/fulvery/)
