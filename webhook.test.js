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
