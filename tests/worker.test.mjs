import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.mjs';
import { fixture, checkout, refund, item, now, session, intent } from './support.mjs';

const accepted = res => assert.ok(res.ok, 'webhook returned ' + res.status);
const pathAfterPurchase = async f => {
  accepted(await f.post(checkout()));
  const path = await f.link();
  assert.ok(path, 'Completion page should offer a download.');
  return path;
};
const unavailable = async (f, path) => {
  const response = await f.req(path);
  assert.ok(!response.ok, 'File was unexpectedly available.');
  assert.notDeepEqual(new Uint8Array(await response.arrayBuffer()), f.bytes);
};

test('paid single item: thanks links to the private file, without exposing Stripe identifiers in the URL', async t => {
  const f = fixture(t, worker);
  assert.equal(await f.link(), null);
  const path = await pathAfterPurchase(f);
  assert.equal(f.stripe.calls.length, 1);
  assert.ok(!path.includes(session) && !path.includes(intent));
  const r = await f.req(path);
  assert.equal(r.status, 200);
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), f.bytes);
  assert.equal(await f.link(session + 'wrong'), null);
});

test('pending completion does not deliver; a later paid async event does', async t => {
  const f = fixture(t, worker);
  accepted(await f.post(checkout({ payment_status: 'unpaid' })));
  assert.equal(await f.link(), null);
  accepted(await f.post(checkout({}, 'checkout.session.async_payment_succeeded')));
  assert.ok(await f.link());
});

test('invalid MAC and stale or future signed timestamps cannot create a grant', async t => {
  const f = fixture(t, worker), evt = checkout();
  for (const opt of [{ secret: 'wrong' }, { ts: now() - 86400 }, { ts: now() + 86400 }]) {
    assert.ok(!(await f.post(evt, opt)).ok);
    assert.equal(await f.link(), null);
  }
  assert.equal(f.stripe.calls.length, 0);
  accepted(await f.post(evt));
  assert.ok(await f.link());
});

test('duplicate and distinct successful events for the same session never replenish the cap', async t => {
  const f = fixture(t, worker), evt = checkout();
  accepted(await f.post(evt));
  const path = await f.link();
  assert.ok(path);
  assert.equal((await f.req(path)).status, 200);
  accepted(await f.post(evt));
  accepted(await f.post(checkout({}, 'checkout.session.async_payment_succeeded')));
  const next = await f.link();
  assert.ok(next);
  const results = await Promise.all(Array.from({ length: 7 }, () => f.req(next)));
  assert.equal(results.filter(r => r.status === 200).length, 2);
  await unavailable(f, path);
  accepted(await f.post(evt));
  await unavailable(f, next);
});

test('partial refund keeps file; full refund invalidates existing link and replay cannot recover it', async t => {
  const f = fixture(t, worker);
  const path = await pathAfterPurchase(f);
  accepted(await f.post(refund(false)));
  assert.equal((await f.req(path)).status, 200);
  const evt = refund();
  accepted(await f.post(evt));
  accepted(await f.post(evt));
  accepted(await f.post(checkout()));
  await unavailable(f, path);
  assert.equal(await f.link(), null);
});

test('full refund received before checkout prevents a later grant', async t => {
  const f = fixture(t, worker);
  accepted(await f.post(refund()));
  accepted(await f.post(checkout()));
  assert.equal(await f.link(), null);
});

test('receiving a valid event after its 24h delivery window cannot open a fresh window', async t => {
  const f = fixture(t, worker);
  accepted(await f.post(checkout({}, undefined, { created: now() - 86401 })));
  assert.equal(await f.link(), null);
});

test('a download issued shortly before expiry stops working at 24h even after replay', async t => {
  const f = fixture(t, worker);
  const base = now() * 1000;
  t.mock.timers.enable({ apis: ['Date'], now: base });
  const evt = checkout({}, undefined, { created: now() - 86300 });
  accepted(await f.post(evt));
  const path = await f.link();
  assert.ok(path);
  t.mock.timers.tick(101000);
  accepted(await f.post(evt));
  await unavailable(f, path);
  assert.equal(await f.link(), null);
});

for (const [label, data, more] of [
  ['wrong price', [item('price_SyntheticOther')], false],
  ['multiple lines', [item(), item()], false],
  ['quantity greater than one', [item(undefined, 2)], false],
  ['truncated list', [item()], true],
]) test(label + ' cannot authorize delivery', async t => {
  const f = fixture(t, worker);
  f.stripe.data = data;
  f.stripe.has_more = more;
  await f.post(checkout());
  assert.equal(f.stripe.calls.length, 1);
  assert.equal(await f.link(), null);
});

test('a transient Stripe failure returns a retryable error and identical event can recover', async t => {
  const f = fixture(t, worker), evt = checkout();
  f.stripe.status = 503;
  assert.ok((await f.post(evt)).status >= 500);
  assert.equal(await f.link(), null);
  f.stripe.status = 200;
  accepted(await f.post(evt));
  assert.ok(await f.link());
});

test('cross-mode charge does not revoke a valid test grant', async t => {
  const f = fixture(t, worker);
  const path = await pathAfterPurchase(f);
  const evt = refund(true, { livemode: true });
  evt.data.object.livemode = true;
  await f.post(evt);
  assert.equal((await f.req(path)).status, 200);
});

test('wrong event mode, subscription, and incomplete checkout cannot grant a file', async t => {
  const f = fixture(t, worker);
  for (const evt of [checkout({ livemode: true }, undefined, { livemode: true }),
    checkout({ mode: 'subscription' }), checkout({ status: 'open' })]) {
    await f.post(evt);
    assert.equal(await f.link(), null);
  }
});

test('HEAD and POST do not deliver the file or consume attempts', async t => {
  const f = fixture(t, worker), path = await pathAfterPurchase(f);
  for (const method of ['HEAD', 'POST']) assert.ok(!(await f.req(path, { method })).ok);
  for (let n = 0; n < 3; n++) assert.equal((await f.req(path)).status, 200);
  await unavailable(f, path);
});

test('R2 missing file is retryable and does not consume a download', async t => {
  const f = fixture(t, worker), path = await pathAfterPurchase(f);
  const stub = t.mock.method(f.env.FILES, 'get', async () => null);
  assert.equal((await f.req(path)).status, 503);
  stub.mock.restore();
  for (let n = 0; n < 3; n++) assert.equal((await f.req(path)).status, 200);
  await unavailable(f, path);
});

test('refund processed while R2 opens wins before a download is admitted', async t => {
  const f = fixture(t, worker), path = await pathAfterPurchase(f);
  const originalGet = f.env.FILES.get.bind(f.env.FILES);
  t.mock.method(f.env.FILES, 'get', async key => {
    accepted(await f.post(refund()));
    return originalGet(key);
  });
  await unavailable(f, path);
});

test('bearer pages and file responses are private, do not send referrers and serve as attachments', async t => {
  const f = fixture(t, worker), path = await pathAfterPurchase(f);
  for (const url of ['/thanks?session_id=' + session, path]) {
    const r = await f.req(url);
    assert.match(r.headers.get('cache-control'), /no-store/);
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    if (url === path) assert.match(r.headers.get('content-disposition'), /^attachment;/);
  }
});
