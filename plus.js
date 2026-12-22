'use strict';
// Shexvdi Plus: time-limited passes unlocked by a Plus code.
// A code is created when a Keepz payment succeeds (or by the admin page) and is stored in Key Value
// as plus:<CODE> -> { until }. The browser keeps the code and sends it when it connects.

const crypto = require('crypto');
const express = require('express');
const { kv } = require('./store');
const { createClient } = require('./keepz');

const DAY = 24 * 3600e3;
const SITE = (process.env.SITE_URL || 'https://shexvdi.life').replace(/\/$/, '');

// Prices in GEL. Override with PLUS_PRICES="day:2,week:5,month:12".
const PASSES = { day: { days: 1, price: 2 }, week: { days: 7, price: 5 }, month: { days: 30, price: 12 } };
for (const part of String(process.env.PLUS_PRICES || '').split(',')) {
  const [k, v] = part.split(':').map((x) => x && x.trim());
  if (PASSES[k] && Number(v) > 0) PASSES[k].price = Number(v);
}

const keepz = createClient();
if (keepz.ready) console.log('[plus] Keepz payments enabled');
else console.log('[plus] Keepz not configured yet — payments show "coming soon"; Plus codes still work');

const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
function newCode() {
  const b = crypto.randomBytes(16);
  let s = '';
  for (let i = 0; i < 16; i++) s += ALPH[b[i] % ALPH.length];
  return s.match(/.{4}/g).join('-');
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
const pretty = (c) => normCode(c).match(/.{1,4}/g)?.join('-') || '';

async function getPlus(code) {
  const c = normCode(code);
  if (c.length !== 16) return null;
  const rec = await kv.get(`plus:${c}`);
  if (!rec || !rec.until || rec.until < Date.now()) return null;
  return { code: pretty(c), until: rec.until };
}

/** Adds days to a code (creating it if new). Extends from the current expiry if still active. */
async function addDays(code, days) {
  const c = normCode(code);
  const cur = await kv.get(`plus:${c}`);
  const start = cur && cur.until > Date.now() ? cur.until : Date.now();
  const until = start + days * DAY;
  await kv.set(`plus:${c}`, { until, created: cur?.created || Date.now() }, until - Date.now() + 30 * DAY);
  return { code: pretty(c), until };
}

async function fulfil(orderId, source) {
  const order = await kv.get(`order:${orderId}`);
  if (!order) return null;
  if (!(await kv.claim(`order-done:${orderId}`, 400 * DAY))) return kv.get(`order:${orderId}`); // already done
  const pass = PASSES[order.pass];
  const res = await addDays(order.code, pass.days);
  const done = { ...order, status: 'paid', until: res.until, paidAt: Date.now() };
  await kv.set(`order:${orderId}`, done, 400 * DAY);
  console.log(`[plus] order ${orderId} paid (${order.pass}, ${pass.price} GEL) via ${source} → code active until ${new Date(res.until).toISOString()}`);
  return done;
}

function rate(map, key, ms) {
  const t = Date.now();
  if ((map.get(key) || 0) > t - ms) return false;
  map.set(key, t);
  if (map.size > 5000) map.clear();
  return true;
}
const checkoutRate = new Map();
const codeRate = new Map();

function router() {
  const r = express.Router();
  r.use(express.json({ limit: '64kb' }));

  r.get('/api/plus/passes', (_req, res) => {
    res.json({ payments: keepz.ready, currency: 'GEL', passes: Object.entries(PASSES).map(([id, p]) => ({ id, ...p })) });
  });

  // Check a code (also used for "enter a code" on a new device).
  r.post('/api/plus/check', async (req, res) => {
    if (!rate(codeRate, req.ip, 1000)) return res.status(429).json({ error: 'slow' });
    const p = await getPlus(req.body && req.body.code);
    res.json(p ? { active: true, ...p } : { active: false });
  });

  // Start a Keepz payment for a pass. Re-uses the buyer's current code so time is added to it.
  r.post('/api/plus/checkout', async (req, res) => {
    const passId = req.body && req.body.pass;
    const pass = PASSES[passId];
    if (!pass) return res.status(400).json({ error: 'bad-pass' });
    if (!keepz.ready) return res.status(503).json({ error: 'payments-not-ready' });
    if (!rate(checkoutRate, req.ip, 3000)) return res.status(429).json({ error: 'slow' });

    const existing = normCode(req.body.code).length === 16 ? normCode(req.body.code) : null;
    const code = existing || normCode(newCode());
    const orderId = crypto.randomUUID();
    await kv.set(`order:${orderId}`, { pass: passId, code, status: 'pending', created: Date.now() }, 400 * DAY);
    try {
      const out = await keepz.createOrder({
        orderId,
        amount: pass.price,
        currency: 'GEL',
        successUrl: `${SITE}/?plus=return&order=${orderId}`,
        failUrl: `${SITE}/?plus=failed&order=${orderId}`,
        callbackUrl: `${SITE}/api/keepz/callback`,
        description: `Shexvdi Plus — ${pass.days} ${pass.days === 1 ? 'day' : 'days'}`,
        language: /^ka/i.test(req.get('accept-language') || '') ? 'KA' : 'EN',
      });
      if (!out || !out.urlForQR) throw new Error('No checkout URL from Keepz');
      res.json({ url: out.urlForQR, order: orderId });
    } catch (e) {
      console.warn('[plus] checkout failed:', e.message);
      res.status(502).json({ error: 'keepz' });
    }
  });

  // Polled by the browser after it returns from Keepz.
  r.get('/api/plus/order/:id', async (req, res) => {
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'bad-id' });
    let order = await kv.get(`order:${id}`);
    if (!order) return res.status(404).json({ status: 'unknown' });
    // If the callback hasn't arrived yet, ask Keepz directly (at most every 4s per order).
    if (order.status === 'pending' && keepz.ready && rate(checkoutRate, `poll:${id}`, 4000)) {
      try {
        const st = await keepz.orderStatus(id);
        if (st && st.status === 'SUCCESS') order = (await fulfil(id, 'status-check')) || order;
        else if (st && ['FAILED', 'CANCELLED', 'EXPIRED'].includes(st.status)) {
          order = { ...order, status: 'failed' };
          await kv.set(`order:${id}`, order, 30 * DAY);
        }
      } catch (e) { console.warn('[plus] status check:', e.message); }
    }
    if (order.status === 'paid') return res.json({ status: 'paid', code: pretty(order.code), until: order.until });
    res.json({ status: order.status });
  });

  // Keepz calls this on every order status change. We never trust the callback alone:
  // the payment is confirmed by asking Keepz for the order status.
  r.post('/api/keepz/callback', async (req, res) => {
    res.sendStatus(200);
    if (!keepz.ready) return;
    try {
      const cb = keepz.parseCallback(req.body || {});
      const id = cb && cb.integratorOrderId;
      if (!id || cb.status !== 'SUCCESS') return;
      const st = await keepz.orderStatus(id);
      if (st && st.status === 'SUCCESS') await fulfil(id, 'callback');
    } catch (e) {
      console.warn('[plus] callback error:', e.message);
    }
  });

  // Admin: create free Plus codes. Only works when ADMIN_KEY is set.
  r.post('/api/admin/plus-code', async (req, res) => {
    const key = process.env.ADMIN_KEY;
    const given = String(req.get('x-admin-key') || '');
    const ok = key && given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key));
    if (!ok) { await new Promise((r2) => setTimeout(r2, 800)); return res.status(403).json({ error: 'forbidden' }); }
    const days = Math.min(365, Math.max(1, Math.round(Number(req.body && req.body.days) || 1)));
    const out = await addDays(req.body && normCode(req.body.code).length === 16 ? req.body.code : newCode(), days);
    console.log(`[plus] admin added ${days} day(s) to a code`);
    res.json(out);
  });

  return r;
}

module.exports = { router, getPlus, PASSES, newCode, addDays, normCode };
