// Runs only in a separate test process. Never send a request to Razorpay.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
process.env.NODE_ENV = 'test';
const createServer = require('./server');
const key = crypto.randomBytes(32).toString('hex');
const sign = body => crypto.createHmac('sha256', key).update(body).digest('hex');
const digest = text => crypto.createHash('sha256').update(text).digest('hex');
const sample = (type = 'charged') => JSON.stringify({
  event: 'subscription.' + type, created_at: 1700000000,
  payload: {
    subscription: { entity: { id: 'sub_synthetic', notes: { note: 'omit ₹' } } },
    payment: { entity: { id: 'pay_synthetic' } }
  }
}, null, 2) + '\n';

async function withServer(load, check) {
  const server = createServer(load);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + server.address().port;
  async function post(id, body, status, signature = sign(body)) {
    const headers = { 'content-type': 'application/json' };
    if (signature) headers['x-razorpay-signature'] = signature;
    if (id) headers['x-razorpay-event-id'] = id;
    const res = await fetch(root + '/api/webhooks/razorpay', {
      method: 'POST', headers, body, signal: AbortSignal.timeout(6000)
    });
    assert.equal(res.status, status, 'HTTP ' + res.status + ' expected ' + status);
    return res.json();
  }
  try { await check(post, root); }
  finally { server.close(); await once(server, 'close'); }
}

async function exerciseOneTimeCheckout(fake, data) {
  const orderId = 'order_Synthetic4900';
  const paymentId = 'pay_Synthetic4900';
  const email = 'fixture@example.invalid';
  const originalFetch = globalThis.fetch;
  const mockKey = crypto.randomBytes(32).toString('hex');
  process.env.RAZORPAY_KEY_ID = 'synthetic';
  process.env.RAZORPAY_KEY_SECRET = mockKey;
  let state = 'authorized';
  let offline = false;
  const folder = (process.env.VERCEL_ENV === 'preview' ? 'preview/' : '') + 'razorpay-orders/' + orderId + '/';
  const origin = folder + 'checkout.initiated.json';
  const records = () => [...data].filter(([path]) => path.startsWith(folder));
  const storage = {
    async get(...args) {
      if (offline) throw Error('read unavailable');
      return fake.get(...args);
    },
    async put(...args) {
      if (offline) throw Error('write unavailable');
      return fake.put(...args);
    }
  };
  const payment = (status, overrides = {}) => ({
    id: paymentId, amount: 490000, currency: 'INR', order_id: orderId,
    status, captured: status === 'captured', email, ...overrides
  });
  const event = (status, overrides) => JSON.stringify({
    event: 'payment.' + status, created_at: 1700000100,
    payload: { payment: { entity: payment(status, overrides) } }
  });
  // Only the loopback HTTP server is reachable. No request leaves this test process.
  globalThis.fetch = async (url, options) => {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1') return originalFetch(url, options);
    if (u.pathname === '/v1/orders' && options.method === 'POST') {
      const order = JSON.parse(options.body);
      assert.equal(order.amount, 490000);
      assert.equal(order.currency, 'INR');
      return Response.json({ ...order, id: orderId, created_at: 1700000000 });
    }
    if (u.pathname === '/v1/payments/' + paymentId) return Response.json(payment(state));
    throw Error('External network disabled');
  };
  try {
    await withServer(() => storage, async (post, root) => {
      const call = (route, body) => fetch(root + '/api/payments/' + route, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      });
      const capture = event('captured');
      assert.equal((await post('unmatched', capture, 200)).ignored, true);
      assert.equal((await call('create-order', { email: 'invalid' })).status, 400);
      offline = true;
      assert.equal((await call('create-order', { email })).status, 503);
      assert.equal(records().length, 0);
      offline = false;
      const order = await call('create-order', { email });
      assert.equal(order.status, 200);
      assert.equal((await order.json()).orderId, orderId);
      const start = JSON.parse(data.get(origin));
      assert.equal(start.event, 'checkout.initiated');
      assert.equal(start.amount, 490000);
      assert.equal(start.currency, 'INR');
      assert.equal(start.order_id, orderId);
      console.log('PASS synthetic checkout initiation before response and storage outage');
      await post('invalid', capture, 400, '0'.repeat(64));
      for (const other of [{ amount: 33300 }, { currency: 'USD' }, { order_id: 'order_Other' }]) {
        assert.equal((await post('unrelated', event('captured', other), 200)).ignored, true);
      }
      await post('false-capture', event('captured', { captured: false }), 400);
      assert.equal(records().length, 1);
      for (const status of ['failed', 'authorized']) {
        assert.equal((await post('attempt-' + status, event(status), 200)).duplicate, false);
      }
      const verify = () => call('verify', {
        razorpay_payment_id: paymentId, razorpay_order_id: orderId,
        razorpay_signature: crypto.createHmac('sha256', mockKey).update(orderId + '|' + paymentId).digest('hex')
      });
      assert.equal((await verify()).status, 400);
      state = 'captured';
      assert.equal((await verify()).status, 200);
      offline = true;
      await post('capture', capture, 503);
      offline = false;
      const race = await Promise.all([post('capture', capture, 200), post('capture', capture, 200)]);
      assert.deepEqual(race.map(r => r.duplicate).sort(), [false, true]);
      await post('capture', event('failed'), 503);
      assert.deepEqual(records().map(([, text]) => JSON.parse(text).event), [
        'checkout.initiated', 'payment.failed', 'payment.authorized', 'payment.captured'
      ]);
      assert.ok(!JSON.stringify(records()).includes(email));
      console.log('PASS INR 4900 authorized, failed, captured, retry, duplicates, order binding and privacy');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function run() {
  console.log('Webhook HTTP checks on ' + process.version);
  const data = new Map();
  const fake = {
    async put(path, text, opts) {
      assert.equal(opts.access, 'private');
      assert.equal(opts.allowOverwrite, false);
      assert.equal(opts.addRandomSuffix, false);
      if (data.has(path)) throw Error('duplicate');
      data.set(path, text);
    },
    async get(path, opts) {
      assert.equal(opts.access, 'private');
      assert.equal(opts.useCache, false);
      return data.has(path) ? { stream: new Response(data.get(path)).body } : null;
    }
  };
  const body = sample();
  const sig = sign(body);
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
  await withServer(() => fake, async (post, root) => {
    for (const path of ['/', '/windows-release.js', '/styles.css', '/script.js']) {
      const res = await fetch(root + path);
      assert.equal(res.status, 200, path);
      await res.arrayBuffer();
    }
    for (const path of ['/server.js', '/webhook.test.js', '/package.json']) {
      assert.equal((await fetch(root + path)).status, 404);
    }
    await post('none', body, 503);
    process.env.RAZORPAY_WEBHOOK_SECRET = key;
    for (const invalid of ['', sig + 'a', sig.slice(1), 'x'.repeat(64), '0'.repeat(64)]) {
      await post('invalid', body, 400, invalid);
    }
    await post('tampered', body.trim(), 400, sig);
    await post('bad', '{', 400);
    await post('missing', '{"event":"subscription.charged"}', 400);
    assert.equal((await post('ignored', sample('paused'), 200)).ignored, true);
    assert.equal(data.size, 0);
    console.log('PASS assets, missing secret, exact raw HMAC, invalid JSON, ignored events');
    for (const type of ['completed', 'charged', 'pending', 'cancelled', 'halted', 'activated']) {
      assert.equal((await post(type, sample(type), 200)).duplicate, false);
    }
    const first = [...data];
    assert.equal(first.length, 6);
    assert.equal((await post('charged', body, 200)).duplicate, true);
    await post('charged', sample('completed'), 503);
    assert.deepEqual([...data], first);
    assert.equal((await post(null, body, 200)).duplicate, false);
    assert.equal((await post(null, body, 200)).duplicate, true);
    const race = await Promise.all([post('race', body, 200), post('race', body, 200)]);
    assert.deepEqual(race.map(x => x.duplicate).sort(), [false, true]);
    assert.equal(data.size, 8);
    console.log('PASS six events, duplicate, ID conflict, no-ID fallback and concurrent delivery');
  });
  let offline = true;
  const unreliable = {
    ...fake,
    async put(...args) {
      if (offline) throw Error('offline');
      await fake.put(...args);
      throw Error('lost response after write');
    }
  };
  await withServer(() => unreliable, async post => {
    await post('retry', body, 503);
    assert.equal(data.size, 8);
    offline = false;
    assert.equal((await post('retry', body, 200)).duplicate, true);
    assert.equal(data.size, 9);
    console.log('PASS failed store returns 503, retry and lost write acknowledgement');
  });

  await exerciseOneTimeCheckout(fake, data);

  if (process.env.VERCEL_ENV !== 'preview' || process.env.VERCEL_GIT_COMMIT_REF !== 'webhook-blob-storage') return;
  assert.ok(process.env.BLOB_STORE_ID, 'Preview store connection missing');
  assert.ok(!process.env.BLOB_READ_WRITE_TOKEN, 'Expected an OIDC-only connection');
  const blobs = await import('@vercel/blob');
  const id = 'synthetic-' + crypto.randomUUID();
  const path = 'preview/razorpay-events/' + digest('id:' + id) + '.json';
  async function read() {
    const result = await blobs.get(path, { access: 'private', useCache: false });
    assert.ok(result?.stream, 'Private preview receipt missing');
    return new Response(result.stream).json();
  }
  // Simulate a write outage for this ID, then retry through the real SDK.
  const outage = { get: blobs.get, async put() { throw Error('offline'); } };
  await withServer(() => outage, async post => {
    await post(id, body, 503);
  });
  await withServer(undefined, async post => {
    await post(id, body, 400, sig + '0');
    assert.equal(await blobs.get(path, { access: 'private', useCache: false }), null);
    console.log('PASS OIDC-only preview, no receipt after outage or invalid signature');
    const race = await Promise.all([post(id, body, 200), post(id, body, 200)]);
    assert.deepEqual(race.map(r => r.duplicate).sort(), [false, true]);
    console.log('PASS retry after 503 and simultaneous first deliveries to private Blob');
  });
  const first = await read();
  assert.equal(first.id, id);
  assert.equal(first.body_sha256, digest(body));
  assert.equal(first.subscription_id, 'sub_synthetic');
  assert.equal(first.payment_id, 'pay_synthetic');
  assert.ok(!JSON.stringify(first).includes('omit'));
  await withServer(undefined, async post => {
    const repeats = await Promise.all([post(id, body, 200), post(id, body, 200)]);
    assert.ok(repeats.every(r => r.duplicate === true));
    await post(id, sample('pending'), 503);
  });
  assert.deepEqual(await read(), first);
  console.log('PASS private Blob write, uncached read, new server, parallel replays, unchanged original');
}

run().catch(error => {
  console.error('Webhook checks failed:', error.name, error.code || '', error.name === 'AssertionError' ? error.message : '');
  process.exitCode = 1;
});
