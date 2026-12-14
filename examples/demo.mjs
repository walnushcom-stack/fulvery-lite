// Offline walkthrough. No server, accounts, dependencies, or outbound network.
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.mjs';
import { fixture, checkout, refund } from '../tests/support.mjs';

const cleanup = [];
try {
  const shop = fixture({ mock, after: fn => cleanup.push(fn) }, worker);
  assert.ok((await shop.post(checkout())).ok);
  const link = await shop.link();
  assert.ok(link);
  console.log('1. Signed test purchase accepted; /thanks now offers a download.');
  const file = await shop.req(link);
  assert.equal(file.status, 200);
  console.log('2. Downloaded:', await file.text());
  assert.ok((await shop.post(refund())).ok);
  const denied = await shop.req(link);
  assert.equal(denied.status, 404);
  console.log('3. Full refund accepted; the same link now returns HTTP 404.');
} finally {
  mock.restoreAll();
  for (const fn of cleanup) fn();
}
