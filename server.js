const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { FALLBACK_RELEASE, LATEST_JSON_URL, resolveFromLatestJson } = require('./windows-release');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const HOST = '0.0.0.0'; // Bind to all interfaces for network access
const BASE_DIR = __dirname;
const RAZORPAY_API = 'https://api.razorpay.com/v1';
const WINDOWS_RELEASE_CACHE_TTL_MS = 5 * 60 * 1000;
const WINDOWS_FALLBACK_CACHE_TTL_MS = 60 * 1000;

let windowsReleaseCache = { url: null, expiresAt: 0 };
let pendingWindowsReleaseFetch = null;

async function resolveLatestWindowsDownloadUrl() {
  if (windowsReleaseCache.url && Date.now() < windowsReleaseCache.expiresAt) {
    return windowsReleaseCache.url;
  }
  if (pendingWindowsReleaseFetch) {
    return pendingWindowsReleaseFetch;
  }

  pendingWindowsReleaseFetch = (async () => {
    try {
      const response = await fetch(LATEST_JSON_URL, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'ElectroShorts-Web/1.0'
        },
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from latest.json`);
      }
      const payload = await response.json();
      const resolved = resolveFromLatestJson(payload);
      if (!resolved) {
        throw new Error('Missing windows-x86_64-msi URL in latest.json');
      }
      windowsReleaseCache = {
        url: resolved.url,
        expiresAt: Date.now() + WINDOWS_RELEASE_CACHE_TTL_MS
      };
      return resolved.url;
    } catch (error) {
      console.warn('Using fallback Windows .msi URL:', error.message);
      windowsReleaseCache = {
        url: FALLBACK_RELEASE.url,
        expiresAt: Date.now() + WINDOWS_FALLBACK_CACHE_TTL_MS
      };
      return FALLBACK_RELEASE.url;
    } finally {
      pendingWindowsReleaseFetch = null;
    }
  })();

  return pendingWindowsReleaseFetch;
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function safeEqualHex(a, b) {
  const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
  if (!isDigest(a) || !isDigest(b)) return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function razorpayRequest(endpoint, options = {}) {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) throw new Error('Razorpay keys are not configured');
  const response = await fetch(`${RAZORPAY_API}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error?.description || 'Razorpay request failed');
  return payload;
}

const trackedSubscriptions = new Set([
  'subscription.activated', 'subscription.charged', 'subscription.pending',
  'subscription.halted', 'subscription.cancelled', 'subscription.completed'
]);

const oneTimeAmount = 490000; // paise
const paymentStates = new Map([
  ['payment.authorized', 'authorized'],
  ['payment.captured', 'captured'],
  ['payment.failed', 'failed']
]);
const receiptPrefix = process.env.VERCEL_ENV === 'preview' ? 'preview/' : '';

function oneTimeOrder(order) {
  return typeof order?.id === 'string' && /^order_[A-Za-z0-9]+$/.test(order.id) &&
    order.amount === oneTimeAmount && order.currency === 'INR';
}

function orderFolder(orderId) {
  return receiptPrefix + 'razorpay-orders/' + orderId + '/';
}

async function recordCheckout(blobs, order) {
  if (!oneTimeOrder(order) || !Number.isSafeInteger(order.created_at)) {
    throw new Error('Invalid checkout order');
  }
  // Save before releasing the order ID to the browser. Never persist the email or notes.
  await storeReceipt(blobs, {
    id: order.id, event: 'checkout.initiated', order_id: order.id,
    amount: order.amount, currency: order.currency, created_at: order.created_at,
    received_at: new Date().toISOString()
  }, orderFolder(order.id) + 'checkout.initiated.json');
}

async function handleOneTimeEvent(req, res, raw, event, loadBlobs) {
  const payment = event.payload?.payment?.entity;
  const orderId = payment?.order_id;
  // Account-wide payment notifications include subscription and unrelated payments.
  if (!oneTimeOrder({ id: orderId, amount: payment?.amount, currency: payment?.currency })) {
    return sendJson(res, 200, { ignored: true });
  }
  const status = paymentStates.get(event.event);
  if (typeof payment.id !== 'string' || !payment.id || payment.status !== status ||
      (status === 'captured' && payment.captured !== true) || !Number.isSafeInteger(event.created_at)) {
    return sendJson(res, 400, { error: 'Invalid payment event.' });
  }
  try {
    const blobs = await loadBlobs();
    const folder = orderFolder(orderId);
    const origin = await blobs.get(folder + 'checkout.initiated.json', {
      access: 'private', useCache: false, abortSignal: AbortSignal.timeout(2000)
    });
    if (!origin) return sendJson(res, 200, { ignored: true });
    const order = await new Response(origin.stream).json();
    if (order.event !== 'checkout.initiated' || order.order_id !== orderId ||
        order.id !== orderId || !oneTimeOrder(order)) throw new Error('Invalid checkout record');
    // Keep separate immutable attempts. A failure may precede a later capture.
    const duplicate = await storeReceipt(blobs, {
      id: req.headers['x-razorpay-event-id'] || null, event: event.event,
      order_id: orderId, payment_id: payment.id, status,
      amount: payment.amount, currency: payment.currency, created_at: event.created_at,
      body_sha256: sha256(raw), received_at: new Date().toISOString()
    });
    return sendJson(res, 200, { received: true, duplicate });
  } catch {
    console.error('One-time payment receipt could not be confirmed.');
    return sendJson(res, 503, { error: 'Webhook storage unavailable.' });
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function storeReceipt(blobs, receipt, checkoutPath) {
  // A retry must never replace the first receipt. Keep previews out of the live prefix.
  const folder = receipt.order_id ? orderFolder(receipt.order_id) : receiptPrefix + 'razorpay-events/';
  const key = receipt.id ? sha256('id:' + receipt.id) : 'body-' + receipt.body_sha256;
  const pathname = checkoutPath || folder + key + '.json';
  const abortSignal = AbortSignal.timeout(4000);
  try {
    await blobs.put(pathname, JSON.stringify(receipt), {
      access: 'private', addRandomSuffix: false, allowOverwrite: false,
      contentType: 'application/json', abortSignal
    });
    return false;
  } catch (error) {
    // A conflict or lost response is only safe to acknowledge after a matching read.
    const existing = await blobs.get(pathname, { access: 'private', useCache: false, abortSignal });
    if (!existing?.stream) throw error;
    const saved = await new Response(existing.stream).json();
    if (saved.id !== receipt.id || saved.body_sha256 !== receipt.body_sha256 ||
        saved.event !== receipt.event || saved.subscription_id !== receipt.subscription_id ||
        saved.payment_id !== receipt.payment_id || saved.created_at !== receipt.created_at ||
        saved.order_id !== receipt.order_id || saved.amount !== receipt.amount ||
        saved.currency !== receipt.currency || saved.status !== receipt.status ||
        !saved.received_at) throw error;
    return true;
  }
}

async function handleApi(req, res, pathname, loadBlobs) {
  if (req.method === 'POST' && pathname === '/api/webhooks/razorpay') {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret?.trim()) return sendJson(res, 503, { error: 'Webhook is not configured.' });
    const raw = await readBody(req);
    const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    if (!safeEqualHex(expected, req.headers['x-razorpay-signature'])) {
      return sendJson(res, 400, { error: 'Invalid webhook signature.' });
    }
    let event;
    try {
      event = JSON.parse(raw.toString('utf8'));
      if (typeof event?.event !== 'string' || !event.event) throw new Error();
    } catch {
      return sendJson(res, 400, { error: 'Invalid webhook payload.' });
    }
    if (paymentStates.has(event.event)) return handleOneTimeEvent(req, res, raw, event, loadBlobs);
    if (!trackedSubscriptions.has(event.event)) return sendJson(res, 200, { ignored: true });
    const subscriptionId = event.payload?.subscription?.entity?.id;
    const paymentId = event.payload?.payment?.entity?.id ?? null;
    if (typeof subscriptionId !== 'string' || !subscriptionId ||
        (paymentId !== null && typeof paymentId !== 'string') || !Number.isSafeInteger(event.created_at)) {
      return sendJson(res, 400, { error: 'Invalid subscription event.' });
    }
    try {
      const duplicate = await storeReceipt(await loadBlobs(), {
        id: req.headers['x-razorpay-event-id'] || null,
        event: event.event,
        created_at: event.created_at,
        subscription_id: subscriptionId,
        payment_id: paymentId,
        body_sha256: sha256(raw),
        received_at: new Date().toISOString()
      });
      return sendJson(res, 200, { received: true, duplicate });
    } catch {
      console.error('Razorpay webhook receipt could not be confirmed.');
      return sendJson(res, 503, { error: 'Webhook storage unavailable.' });
    }
  }

  if (req.method === 'POST' && pathname === '/api/payments/create-order') {
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
      return sendJson(res, 503, { error: 'Checkout is not configured yet.' });
    }
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendJson(res, 400, { error: 'Enter a valid email address.' });
      const order = await razorpayRequest('/orders', {
        method: 'POST',
        body: JSON.stringify({ amount: oneTimeAmount, currency: 'INR', receipt: `es_${crypto.randomUUID().replaceAll('-', '').slice(0, 32)}`, notes: { product: 'ElectroShorts one-time license', email } })
      });
      try {
        await recordCheckout(await loadBlobs(), order);
      } catch {
        console.error('One-time checkout could not be recorded.');
        return sendJson(res, 503, { error: 'Could not start checkout. Please try again.' });
      }
      return sendJson(res, 200, { keyId: process.env.RAZORPAY_KEY_ID, orderId: order.id, amount: order.amount, currency: order.currency, email });
    } catch (error) {
      console.error('Razorpay order creation failed:', error.message);
      return sendJson(res, 400, { error: error.message || 'Could not start checkout.' });
    }
  }

  if (req.method === 'POST' && pathname === '/api/payments/create-subscription') {
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET || !process.env.RAZORPAY_MONTHLY_PLAN_ID) {
      return sendJson(res, 503, { error: 'Monthly checkout is not configured yet.' });
    }
    try {
      const plan = await razorpayRequest(`/plans/${encodeURIComponent(process.env.RAZORPAY_MONTHLY_PLAN_ID)}`);
      if (plan.period !== 'monthly' || plan.interval !== 1 || plan.item?.amount !== 33300 || plan.item?.currency !== 'INR') {
        return sendJson(res, 503, { error: 'Configured Razorpay plan must be ₹333 INR billed monthly.' });
      }
      const subscription = await razorpayRequest('/subscriptions', {
        method: 'POST',
        body: JSON.stringify({ plan_id: process.env.RAZORPAY_MONTHLY_PLAN_ID, total_count: 12, quantity: 1, customer_notify: 0, notes: { product: 'ElectroShorts monthly plan' } })
      });
      return sendJson(res, 200, { keyId: process.env.RAZORPAY_KEY_ID, subscriptionId: subscription.id });
    } catch (error) {
      console.error('Razorpay subscription creation failed:', error.message);
      return sendJson(res, 400, { error: error.message || 'Could not start monthly checkout.' });
    }
  }

  if (req.method === 'POST' && pathname === '/api/payments/verify-subscription') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const { razorpay_subscription_id: subscriptionId, razorpay_payment_id: paymentId, razorpay_signature: signature } = body;
      if (![subscriptionId, paymentId, signature].every(value => typeof value === 'string' && value.length < 200)) return sendJson(res, 400, { error: 'Invalid subscription response.' });
      const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || '').update(`${paymentId}|${subscriptionId}`).digest('hex');
      if (!process.env.RAZORPAY_KEY_SECRET || !safeEqualHex(expected, signature)) return sendJson(res, 400, { error: 'Subscription authorization verification failed.' });
      const subscription = await razorpayRequest(`/subscriptions/${encodeURIComponent(subscriptionId)}`);
      if (subscription.plan_id !== process.env.RAZORPAY_MONTHLY_PLAN_ID || !['authenticated', 'active'].includes(subscription.status)) {
        return sendJson(res, 400, { error: 'Subscription is not authorized for this plan.' });
      }
      return sendJson(res, 200, { verified: true, message: 'Monthly subscription authorized.' });
    } catch (error) {
      console.error('Razorpay subscription verification failed:', error.message);
      return sendJson(res, 400, { error: 'Could not verify subscription. Contact support.' });
    }
  }

  if (req.method === 'POST' && pathname === '/api/payments/verify') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = body;
      if (![orderId, paymentId, signature].every(value => typeof value === 'string' && value.length < 200)) return sendJson(res, 400, { error: 'Invalid payment response.' });
      const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || '').update(`${orderId}|${paymentId}`).digest('hex');
      if (!process.env.RAZORPAY_KEY_SECRET || !safeEqualHex(expected, signature)) return sendJson(res, 400, { error: 'Payment verification failed.' });
      const payment = await razorpayRequest(`/payments/${encodeURIComponent(paymentId)}`);
      if (payment.order_id !== orderId || payment.amount !== oneTimeAmount || payment.currency !== 'INR' || payment.status !== 'captured') {
        return sendJson(res, 400, { error: 'Payment is not captured for this order.' });
      }
      return sendJson(res, 200, { verified: true, message: 'Payment confirmed. We will send your license details to your email.' });
    } catch (error) {
      console.error('Razorpay payment verification failed:', error.message);
      return sendJson(res, 400, { error: 'Could not verify payment. Contact support with your payment ID.' });
    }
  }

  return false;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf'
};

function getNetworkAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        addresses.push({ name, address: net.address });
      }
    }
  }
  return addresses;
}

function serve(req, res, loadBlobs) {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = decodeURIComponent(urlObj.pathname);

  if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/download/windows' || pathname === '/download/windows/')) {
    resolveLatestWindowsDownloadUrl()
      .then(targetUrl => {
        res.writeHead(302, {
          Location: targetUrl,
          'Cache-Control': 'no-cache'
        });
        res.end();
      })
      .catch(error => {
        console.error('Windows download redirect error:', error.message);
        res.writeHead(302, {
          Location: FALLBACK_RELEASE.url,
          'Cache-Control': 'no-cache'
        });
        res.end();
      });
    return;
  }

  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname, loadBlobs).then(result => {
      if (result === false) sendJson(res, 404, { error: 'Not found.' });
    }).catch(error => {
      console.error('Payment API error:', error.message);
      sendJson(res, 500, { error: 'Payment service error.' });
    });
    return;
  }

  if (pathname === '/' || pathname === '') {
    pathname = '/index.html';
  }

  const safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
  let filePath = path.join(BASE_DIR, safePath);

  // Only serve site assets. Keep server code, configuration and tests private.
  const relative = path.relative(BASE_DIR, filePath).split(path.sep).join('/');
  if (!/^(?:[\w-]+\.html|styles\.css|script\.js|windows-release\.js|(?:images|vid)\/.+)$/.test(relative)) {
    res.writeHead(404);
    return res.end('404 Not Found');
  }

  fs.stat(filePath, (err, stats) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }

    if (stats.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('500 Internal Server Error');
      }
    });
    stream.pipe(res);
  });
}

function createServer(loadBlobs = () => import('@vercel/blob')) {
  return http.createServer((req, res) => serve(req, res, loadBlobs));
}

if (process.env.NODE_ENV === 'test') {
  module.exports = createServer;
} else createServer().listen(PORT, HOST, () => {
  const networkAddrs = getNetworkAddresses();
  console.log('\n  ⚡ ElectroShorts Web Server Running\n');
  console.log(`  ➜  Local:   http://localhost:${PORT}/`);
  networkAddrs.forEach(({ name, address }) => {
    console.log(`  ➜  Network: http://${address}:${PORT}/  (${name})`);
  });
  console.log('\n  Ready for access from other PCs, phones, or tablets on the same network!\n');
});
