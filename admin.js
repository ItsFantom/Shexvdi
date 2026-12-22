'use strict';
// Admin panel API. The page itself is public/admin.html; every /api/admin/* call needs a signed
// session cookie, which you get by logging in with ADMIN_KEY (set in Render → Environment).

const crypto = require('crypto');
const express = require('express');
const store = require('./store');

const COOKIE = 'sx_admin';
const SESSION_MS = 12 * 3600e3;

module.exports = function mountAdmin(app, io, ctx) {
  const KEY = process.env.ADMIN_KEY || '';
  if (!KEY) console.log('[admin] ADMIN_KEY not set — /admin is disabled');
  const secret = crypto.createHash('sha256').update(`shexvdi-admin:${KEY}`).digest();

  const sign = (exp) => crypto.createHmac('sha256', secret).update(String(exp)).digest('base64url');
  const makeToken = () => { const exp = Date.now() + SESSION_MS; return `${exp}.${sign(exp)}`; };
  function validToken(tok) {
    if (!KEY || !tok) return false;
    const [exp, mac] = String(tok).split('.');
    if (!exp || !mac || Number(exp) < Date.now()) return false;
    const want = Buffer.from(sign(exp));
    const got = Buffer.from(mac);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }
  const readCookie = (req) => {
    const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
    return m ? decodeURIComponent(m[1]) : null;
  };

  // Brute-force protection: 6 wrong passwords per IP per 15 minutes.
  const fails = new Map();
  const tooMany = (ip) => (fails.get(ip) || []).filter((t) => Date.now() - t < 15 * 60e3).length >= 6;

  const r = express.Router();
  r.use('/api/admin', express.json({ limit: '32kb' }), (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  r.post('/api/admin/login', async (req, res) => {
    const ip = req.ip;
    if (!KEY) return res.status(503).json({ error: 'disabled' });
    if (tooMany(ip)) return res.status(429).json({ error: 'too-many' });
    const given = String((req.body && req.body.password) || '');
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(KEY).digest();
    if (!crypto.timingSafeEqual(a, b)) {
      fails.set(ip, [...(fails.get(ip) || []), Date.now()].slice(-10));
      await new Promise((ok) => setTimeout(ok, 700));
      console.log(`[admin] failed login from ${ip}`);
      return res.status(403).json({ error: 'wrong' });
    }
    fails.delete(ip);
    console.log(`[admin] login from ${ip}`);
    res.set('Set-Cookie', `${COOKIE}=${encodeURIComponent(makeToken())}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`);
    res.json({ ok: true });
  });

  r.post('/api/admin/logout', (_req, res) => {
    res.set('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
    res.json({ ok: true });
  });

  // Everything below needs a valid session. Writes must be JSON (blocks simple cross-site form posts).
  r.use('/api/admin', (req, res, next) => {
    if (!validToken(readCookie(req))) return res.status(401).json({ error: 'login' });
    if (req.method !== 'GET' && !req.is('application/json')) return res.status(415).json({ error: 'json' });
    next();
  });

  const sockets = () => [...io.sockets.sockets.values()];
  const validIp = (ip) => typeof ip === 'string' && ip.length <= 64 && /^[0-9a-f:.]+$/i.test(ip);
  const stateOf = (s) => (ctx.partners.has(s.id) ? 'chatting' : ctx.waiting.includes(s) ? 'waiting' : s.data.agreed ? 'idle' : 'landing');

  r.get('/api/admin/overview', async (_req, res) => {
    const all = sockets();
    const countries = {};
    const by = { landing: 0, idle: 0, waiting: 0, chatting: 0 };
    const modes = { video: 0, text: 0 };
    const genders = { m: 0, f: 0, x: 0 };
    for (const s of all) {
      const st = stateOf(s);
      by[st] += 1;
      if (s.data.agreed) {
        modes[s.data.mode] = (modes[s.data.mode] || 0) + 1;
        genders[s.data.gender] = (genders[s.data.gender] || 0) + 1;
      }
      const c = s.data.country || '??';
      countries[c] = (countries[c] || 0) + 1;
    }
    const week = await store.getStats(7);
    res.json({
      online: all.length,
      ...by,
      chats: Math.floor(by.chatting / 2),
      modes,
      genders,
      countries: Object.entries(countries).sort((x, y) => y[1] - x[1]).slice(0, 12),
      week,
      kv: store.usingKv(),
      backend: store.backend(),
      dbBytes: await store.size().catch(() => null),
      uptime: Math.round(process.uptime()),
      announcement: await store.getAnnouncement(),
    });
  });

  r.get('/api/admin/users', (_req, res) => {
    const list = sockets().map((s) => {
      const p = ctx.partners.get(s.id);
      return {
        id: s.id,
        ip: s.data.ip,
        country: s.data.country,
        state: stateOf(s),
        mode: s.data.mode,
        gender: s.data.gender,
        want: s.data.want,
        filter: s.data.filter,
        partner: p ? p.id : null,
        since: s.data.chatStart || s.data.connectedAt,
        connectedAt: s.data.connectedAt,
        muted: (ctx.mutedUntil.get(s.data.ip) || 0) > Date.now(),
      };
    });
    const order = { chatting: 0, waiting: 1, idle: 2, landing: 3 };
    list.sort((a, b) => order[a.state] - order[b.state] || a.connectedAt - b.connectedAt);
    res.json({ users: list.slice(0, 500), total: list.length });
  });

  r.get('/api/admin/events', async (req, res) => {
    const type = ['report', 'auto-flag', 'spam', 'ban', 'mute', 'kick'].includes(req.query.type) ? req.query.type : undefined;
    const ip = validIp(req.query.ip) ? req.query.ip : undefined;
    try { res.json({ events: await store.listEvents({ type, ip, limit: 200 }) }); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Everything known about one IP: ban status, who's online from it, and its history.
  r.get('/api/admin/ip/:ip', async (req, res) => {
    const ip = req.params.ip;
    if (!validIp(ip)) return res.status(400).json({ error: 'bad-ip' });
    const [ban, events] = await Promise.all([store.getBan(ip), store.listEvents({ ip, limit: 300 })]);
    const online = sockets().filter((s) => s.data.ip === ip).map((s) => ({ id: s.id, state: stateOf(s), country: s.data.country }));
    res.json({ ip, bannedUntil: ban || null, online, events });
  });

  r.get('/api/admin/bans', async (_req, res) => res.json({ bans: await store.listBans() }));

  function kickIp(ip, until) {
    let n = 0;
    for (const s of sockets()) {
      if (s.data.ip !== ip) continue;
      ctx.unpair(s, 'left');
      ctx.removeFromQueue(s);
      if (until) s.emit('banned', { until });
      s.disconnect(true);
      n += 1;
    }
    return n;
  }


  r.post('/api/admin/ban', async (req, res) => {
    const { ip, hours, reason } = req.body || {};
    if (!validIp(ip)) return res.status(400).json({ error: 'bad-ip' });
    const h = Math.min(24 * 365, Math.max(1, Number(hours) || 24));
    const until = await store.setBan(ip, h * 3600e3, `admin: ${String(reason || '').slice(0, 80) || `${h}h`}`);
    const kicked = kickIp(ip, until);
    store.incr('bans');
    ctx.logEvent('ban', { ip, until, detail: `admin: ${String(reason || '').slice(0, 80) || `${h}h`}` });
    console.log(`[admin] banned ${ip} for ${h}h`);
    res.json({ ok: true, until, kicked });
  });

  r.post('/api/admin/unban', async (req, res) => {
    const { ip } = req.body || {};
    if (!validIp(ip)) return res.status(400).json({ error: 'bad-ip' });
    await store.unban(ip);
    ctx.logEvent('unban', { ip, detail: 'admin' });
    console.log(`[admin] unbanned ${ip}`);
    res.json({ ok: true });
  });

  r.post('/api/admin/kick', (req, res) => {
    const s = io.sockets.sockets.get(String((req.body && req.body.id) || ''));
    if (!s) return res.status(404).json({ error: 'gone' });
    ctx.unpair(s, 'left');
    ctx.removeFromQueue(s);
    s.emit('error-msg', 'You were disconnected by a moderator.');
    s.disconnect(true);
    ctx.logEvent('kick', { ip: s.data.ip, country: s.data.country, detail: 'admin' });
    res.json({ ok: true });
  });

  r.post('/api/admin/announce', async (req, res) => {
    const text = String((req.body && req.body.text) || '').trim().slice(0, 200);
    if (!text) {
      await store.setAnnouncement(null);
      io.emit('announce', null);
      return res.json({ ok: true, announcement: null });
    }
    const hours = Math.min(24 * 30, Math.max(1, Number(req.body.hours) || 24));
    const a = { text, until: Date.now() + hours * 3600e3, id: Date.now() };
    await store.setAnnouncement(a);
    io.emit('announce', a);
    res.json({ ok: true, announcement: a });
  });

  app.use(r);
};
