import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

function database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  function prepare(sql, args = []) {
    const stmt = sqlite.prepare(sql);
    function execute() {
      const results = stmt.all(...args);
      const meta = { changes: sqlite.prepare('select changes() as n').get().n };
      return { success: true, results, meta };
    }
    return {
      bind: (...values) => prepare(sql, values),
      async first(col) {
        const row = stmt.get(...args);
        return col == null ? row ?? null : row?.[col] ?? null;
      },
      async all() { return execute(); }, async run() { return execute(); },
      execute,
    };
  }
  return {
    close: () => sqlite.close(),
    prepare, withSession() { return this; },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const result = statements.map(s => s.execute());
        sqlite.exec('COMMIT');
        return result;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

export const session = 'cs_test_' + 'SyntheticCheckoutSessionForFulveryLiteTestsOnly12345678';
export const intent = 'pi_SyntheticFulveryLitePaymentIntent';
export const price = 'price_SyntheticFulveryLiteDownload';
export const now = () => Math.floor(Date.now() / 1000);
export const item = (priceId = price, quantity = 1) => ({
  object: 'item', price: { object: 'price', id: priceId }, quantity,
});
const key = () => randomBytes(32).toString('hex');
let seq = 0;
function event(type, object, overrides) {
  return { id: 'evt_Synthetic' + (++seq), object: 'event', created: now(),
    type, livemode: false, data: { object }, ...overrides };
}
export function checkout(fields = {}, type = 'checkout.session.completed', overrides = {}) {
  return event(type, { id: session, object: 'checkout.session', livemode: false,
    mode: 'payment', status: 'complete', payment_status: 'paid', payment_intent: intent,
    amount_total: 1000, currency: 'usd', ...fields }, overrides);
}
export function refund(full = true, overrides = {}) {
  return event('charge.refunded', { id: 'ch_SyntheticFulveryCharge', object: 'charge',
    payment_intent: intent, livemode: false, refunded: full, amount: 1000,
    amount_refunded: full ? 1000 : 100 }, overrides);
}

export function fixture(t, worker) {
  const DB = database();
  t.after(() => DB.close());
  const bytes = new TextEncoder().encode('Synthetic file for local tests.');
  const env = {
    DB, STRIPE_WEBHOOK_SECRET: key(), STRIPE_API_KEY: key(),
    STRIPE_PRICE_ID: price, FILE_KEY: 'fixture.bin', STRIPE_MODE: 'test',
    FILES: { async get(name) {
      assert.equal(name, env.FILE_KEY);
      return { body: new Response(bytes).body, size: bytes.length };
    } },
  };
  const stripe = { status: 200, data: [item()], has_more: false, calls: [] };
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(request.method, 'GET');
    assert.equal(url.origin, 'https://api.stripe.com');
    assert.equal(url.pathname, '/v1/checkout/sessions/' + session + '/line_items');
    assert.equal(request.headers.get('authorization'), 'Bearer ' + env.STRIPE_API_KEY);
    stripe.calls.push(url);
    const result = stripe.status === 200
      ? { object: 'list', data: stripe.data, has_more: stripe.has_more }
      : { error: { type: 'api_error' } };
    return Response.json(result, { status: stripe.status });
  });
  const req = (path, init) => worker.fetch(new Request(new URL(path, 'https://shop.example'), init), env);
  async function post(evt, options = {}) {
    const body = JSON.stringify(evt);
    const ts = options.ts ?? now();
    const mac = createHmac('sha256', options.secret ?? env.STRIPE_WEBHOOK_SECRET)
      .update(ts + '.' + body).digest('hex');
    return req('/webhook', { method: 'POST', body, headers: {
      'Content-Type': 'application/json', 'Stripe-Signature': 't=' + ts + ',v1=' + mac,
    } });
  }
  async function link(id = session) {
    const response = await req('/thanks?session_id=' + encodeURIComponent(id));
    const html = await response.text();
    return /href\s*=\s*["'](\/download\/[^"'<>\s]+)["']/i.exec(html)?.[1] ?? null;
  }
  return { req, post, link, stripe, env, bytes };
}
