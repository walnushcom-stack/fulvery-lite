const utf8 = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
const digest = async (label, value) => hex(await crypto.subtle.digest('SHA-256', utf8.encode(label + ':' + value)));
const now = () => Math.floor(Date.now() / 1000);
const sessionId = /^cs_(test|live)_[A-Za-z0-9_]{24,220}$/;
const paymentId = /^pi_[A-Za-z0-9_]{1,240}$/;
const defaults = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" };
function reply(body, status = 200, headers = {}) {
  return new Response(body, { status, headers: { ...defaults, ...headers } });
}
async function boundedBody(request) {
  const max = 256 * 1024;
  if (Number(request.headers.get('content-length')) > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts = []; let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel(); return null; }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let cursor = 0;
  for (const p of parts) { bytes.set(p, cursor); cursor += p.length; }
  return bytes;
}
async function signed(bytes, header, secret) {
  const parts = (header ?? '').split(',').map(s => s.trim());
  const ts = parts.filter(s => /^t=\d{1,12}$/.test(s));
  if (ts.length !== 1 || Math.abs(now() - Number(ts[0].slice(2))) > 300) return false;
  const prefix = utf8.encode(ts[0].slice(2) + '.');
  const data = new Uint8Array(prefix.length + bytes.length);
  data.set(prefix); data.set(bytes, prefix.length);
  const key = await crypto.subtle.importKey('raw', utf8.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  for (const s of parts.filter(s => /^v1=[\da-f]{64}$/i.test(s))) {
    const mac = Uint8Array.from(s.slice(3).match(/../g), pair => parseInt(pair, 16));
    if (await crypto.subtle.verify('HMAC', key, mac, data)) return true;
  }
  return false;
}
async function webhook(request, env) {
  if (!env.STRIPE_WEBHOOK_SECRET || !['test','live'].includes(env.STRIPE_MODE)) return reply('Configuration unavailable.', 503);
  const body = await boundedBody(request);
  if (body === null) return reply('Event too large.', 413);
  if (!await signed(body, request.headers.get('Stripe-Signature'), env.STRIPE_WEBHOOK_SECRET)) return reply('Invalid signature.', 400);
  let event;
  try { event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); }
  catch { return reply('Invalid event.', 400); }
  const obj = event?.data?.object, live = env.STRIPE_MODE === 'live';
  if (!obj || event.object !== 'event') return reply('Invalid event.', 400);
  if (event.livemode !== live || obj.livemode !== live || event.account) return reply('Ignored.');
  const pi = obj.payment_intent;
  if (!paymentId.test(pi)) return reply('Ignored.');
  const payment = await digest('payment', pi);
  if (event.type === 'charge.refunded' && obj.object === 'charge' && obj.refunded === true &&
      obj.amount > 0 && obj.amount_refunded === obj.amount) {
    await env.DB.prepare('INSERT INTO deliveries(payment,revoked) VALUES(?,1) ON CONFLICT(payment) DO UPDATE SET revoked=1')
      .bind(payment).run();
    return reply('OK');
  }
  if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) ||
      obj.object !== 'checkout.session' || obj.mode !== 'payment' || obj.status !== 'complete' ||
      obj.payment_status !== 'paid' || !sessionId.test(obj.id) || !obj.id.startsWith('cs_' + env.STRIPE_MODE + '_') ||
      !Number.isSafeInteger(event.created)) return reply('Ignored.');
  if (!env.STRIPE_API_KEY || !env.STRIPE_PRICE_ID) return reply('Configuration unavailable.', 503);
  if (await env.DB.prepare('SELECT 1 FROM deliveries WHERE payment=?').bind(payment).first()) return reply('OK');
  const res = await fetch('https://api.stripe.com/v1/checkout/sessions/' + obj.id + '/line_items?limit=2', {
    headers: { Authorization: 'Bearer ' + env.STRIPE_API_KEY }, redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return reply('Cannot verify purchase yet.', 503);
  const list = await res.json();
  if (!Array.isArray(list?.data) || typeof list.has_more !== 'boolean') return reply('Invalid line items response.', 503);
  const line = list.data[0];
  if (list.has_more || list.data.length !== 1 || line?.quantity !== 1 || line.price?.id !== env.STRIPE_PRICE_ID)
    return reply('Ignored.');
  const token = await digest('link', obj.id);
  // The payment key makes distinct success events idempotent and preserves a racing refund.
  await env.DB.prepare('INSERT INTO deliveries(payment,claim,token_hash,expires,remaining) VALUES(?,?,?,?,3) ON CONFLICT(payment) DO NOTHING')
    .bind(payment, await digest('claim', obj.id), await digest('token', token), event.created + 86400).run();
  return reply('OK');
}
function page(content, status = 200) {
  return reply('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your download</title><main><h1>Your download</h1>' +
    content + '</main></html>', status, { 'Content-Type': 'text/html; charset=utf-8' });
}
async function thanks(url, env) {
  const id = url.searchParams.get('session_id');
  if (!sessionId.test(id)) return page('<p>Open the completion page from your checkout.</p>', 400);
  const row = await env.DB.prepare('SELECT revoked,expires,remaining FROM deliveries WHERE claim=?').bind(await digest('claim', id)).first();
  if (!row) return page('<p>No download is ready yet. If you just paid, refresh this page in a moment.</p>', 202);
  if (row.revoked || row.expires <= now() || row.remaining < 1) return page('<p>This download is no longer available.</p>', 410);
  return page('<p>Your file is ready. <a href="/download/' + await digest('link', id) + '" download>Download file</a></p><p>Downloads remaining: ' + row.remaining + '.</p>');
}
const eligible = 'token_hash=? AND revoked=0 AND expires>? AND remaining>0';
async function download(token, env) {
  const hash = await digest('token', token);
  if (!await env.DB.prepare('SELECT 1 FROM deliveries WHERE ' + eligible).bind(hash, now()).first()) return reply('Unavailable.', 404);
  const file = await env.FILES.get(env.FILE_KEY);
  if (!file?.body) return reply('File temporarily unavailable.', 503);
  // Recheck eligibility atomically *after* opening R2 and before streaming any bytes.
  const taken = await env.DB.prepare('UPDATE deliveries SET remaining=remaining-1 WHERE ' + eligible).bind(hash, now()).run();
  if (taken.meta.changes !== 1) { await file.body.cancel?.(); return reply('Unavailable.', 404); }
  const filename = env.FILE_KEY.split('/').pop().replace(/[^A-Za-z0-9._-]/g, '_').slice(0,96) || 'download';
  return reply(file.body, 200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="' + filename + '"' });
}
export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const dl = /^\/download\/([0-9a-f]{64})$/.exec(url.pathname);
      if (!dl && !['/thanks','/webhook'].includes(url.pathname)) return reply('Not found.', 404);
      const method = url.pathname === '/webhook' ? 'POST' : 'GET';
      if (request.method !== method) return reply('Method not allowed.', 405, { Allow: method });
      if (url.pathname === '/webhook') return await webhook(request, env);
      if (dl) return await download(dl[1], env);
      return await thanks(url, env);
    } catch {
      // Never log bearer URLs, event payloads, or provider errors containing identifiers.
      return reply('Temporarily unavailable.', 503);
    }
  },
};
