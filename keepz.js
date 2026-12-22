'use strict';
// Minimal Keepz eCommerce client (https://www.developers.keepz.me).
// Every request/response/callback is wrapped in a hybrid envelope:
//   payload JSON --AES-256-CBC(PKCS7)--> encryptedData (base64)
//   base64(key) + "." + base64(iv) --RSA-OAEP(SHA-256)--> encryptedKeys (base64)
// Requests are encrypted with KEEPZ's public key; responses and callbacks come back
// encrypted with OUR public key, so we decrypt them with our private key.

const crypto = require('crypto');

const BASE = {
  dev: 'https://gateway.dev.keepz.me/ecommerce-service',
  prod: 'https://gateway.keepz.me/ecommerce-service',
};

function loadKey(raw, kind) {
  if (!raw) return null;
  const text = String(raw).replace(/\\n/g, '\n').trim();
  if (text.includes('-----BEGIN')) {
    return kind === 'public' ? crypto.createPublicKey(text) : crypto.createPrivateKey(text);
  }
  // Keepz sometimes hands out bare base64 DER without PEM armour.
  const der = Buffer.from(text.replace(/\s+/g, ''), 'base64');
  const tries = kind === 'public' ? ['spki', 'pkcs1'] : ['pkcs8', 'pkcs1'];
  for (const type of tries) {
    try {
      return kind === 'public'
        ? crypto.createPublicKey({ key: der, format: 'der', type })
        : crypto.createPrivateKey({ key: der, format: 'der', type });
    } catch { /* try next */ }
  }
  throw new Error(`Could not read ${kind} key`);
}

function encrypt(payload, publicKey) {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-256-cbc', key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]);
  const keys = crypto.publicEncrypt(
    { key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(`${key.toString('base64')}.${iv.toString('base64')}`)
  );
  return { encryptedData: data.toString('base64'), encryptedKeys: keys.toString('base64'), aes: true };
}

function decrypt(msg, privateKey) {
  const material = crypto.privateDecrypt(
    { key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(msg.encryptedKeys, 'base64')
  ).toString('utf8');
  const [k, iv] = material.split('.');
  if (!k || !iv) throw new Error('Bad encryptedKeys');
  const d = crypto.createDecipheriv('aes-256-cbc', Buffer.from(k, 'base64'), Buffer.from(iv, 'base64'));
  const plain = Buffer.concat([d.update(Buffer.from(msg.encryptedData, 'base64')), d.final()]).toString('utf8');
  return JSON.parse(plain);
}

function createClient(env = process.env) {
  const cfg = {
    identifier: env.KEEPZ_IDENTIFIER || env.KEEPZ_INTEGRATOR_ID,
    integratorId: env.KEEPZ_INTEGRATOR_ID || env.KEEPZ_IDENTIFIER,
    receiverId: env.KEEPZ_RECEIVER_ID,
    receiverType: env.KEEPZ_RECEIVER_TYPE || 'BRANCH',
    base: env.KEEPZ_BASE_URL || (env.KEEPZ_ENV === 'dev' ? BASE.dev : BASE.prod),
  };
  let keepzPub = null;
  let ourPriv = null;
  try {
    keepzPub = loadKey(env.KEEPZ_PUBLIC_KEY, 'public');
    ourPriv = loadKey(env.KEEPZ_PRIVATE_KEY, 'private');
  } catch (e) {
    console.warn('[keepz] key problem:', e.message);
  }
  const ready = !!(cfg.identifier && cfg.receiverId && keepzPub && ourPriv);

  async function call(method, path, payload) {
    const env_ = { identifier: cfg.identifier, ...encrypt(payload, keepzPub) };
    const url = new URL(cfg.base.replace(/\/$/, '') + path);
    const init = { method, headers: { Accept: 'application/json' } };
    if (method === 'GET' || method === 'DELETE') {
      for (const [k, v] of Object.entries(env_)) url.searchParams.set(k, String(v));
    } else {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(env_);
    }
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* not json */ }
    if (!res.ok || (body && !body.encryptedData && (body.message || body.statusCode))) {
      const err = new Error(`Keepz ${res.status}: ${(body && (body.message || body.statusCode)) || text.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    return body && body.encryptedData ? decrypt(body, ourPriv) : body;
  }

  return {
    ready,
    /** Creates a checkout; returns { integratorOrderId, urlForQR }. */
    createOrder({ orderId, amount, currency = 'GEL', successUrl, failUrl, callbackUrl, description, language = 'KA' }) {
      return call('POST', '/api/integrator/order', {
        amount,
        currency,
        receiverId: cfg.receiverId,
        receiverType: cfg.receiverType,
        integratorId: cfg.integratorId,
        integratorOrderId: orderId,
        successRedirectUri: successUrl,
        failRedirectUri: failUrl,
        callbackUri: callbackUrl,
        language,
        ...(description ? { orderProperties: { INTEGRATOR_PRODUCT_NAME: { value: description } } } : {}),
      });
    },
    /** Returns { integratorOrderId, status, ... } straight from Keepz. */
    orderStatus(orderId) {
      return call('GET', '/api/integrator/order/status', { integratorId: cfg.integratorId, integratorOrderId: orderId });
    },
    /** Decrypts a callback body ({ encryptedData, encryptedKeys, aes }). */
    parseCallback(body) {
      return decrypt(body, ourPriv);
    },
  };
}

module.exports = { createClient, encrypt, decrypt, loadKey, BASE };
