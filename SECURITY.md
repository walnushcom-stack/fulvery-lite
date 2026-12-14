# Security

Report a suspected vulnerability privately to **support@walnushlabs.com** before opening a public issue. Include the affected commit and what happened using synthetic data. Never send keys, webhook payloads, customer records, or working checkout/download links.

- Use a dedicated snapshot webhook endpoint and signing secret for one Stripe account and mode. Limit its API credential to reading Checkout line items. Rotate compromised credentials at the provider and in Worker secrets.
- Session IDs and download links are bearer credentials. Keep them out of analytics, access logs, error reports, screenshots and support tickets. Disable edge caching and URL logging for both paths, including any proxy in front. Avoid third-party assets on the completion page.
- Keep the bucket private (no public development URL or custom domain); never expose D1. Limit access to backups. Keep refund tombstones when restoring or migrating the database: restoring old counters or forgetting refunds can re-enable downloads. Reconcile with Stripe before serving restored data.
- Monitor webhook failures (status only) and retry failed deliveries from Stripe. Refunds take effect when their webhook is processed, not when the refund button is clicked. Already delivered bytes and accepted streams cannot be recalled.
