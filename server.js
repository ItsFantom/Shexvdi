'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const { Server } = require('socket.io');
const geoip = require('fast-geoip');
const store = require('./store');
const { checkMessage, RepeatTracker } = require('./spam');
const QUESTIONS = require('./icebreakers');
const REACTIONS = ['😂', '❤️', '👋', '🔥'];
const repeats = new RepeatTracker();
const spamStrikes = new Map(); // ip -> [timestamps]
const mutedUntil = new Map(); // ip -> timestamp

const PORT = process.env.PORT || 3000;
const REPORTS_TO_BAN = Number(process.env.REPORTS_TO_BAN || 3);
const BAN_HOURS = Number(process.env.BAN_HOURS || 24);
const MAX_SOCKETS_PER_IP = Number(process.env.MAX_SOCKETS_PER_IP || 3);

const app = express();
app.set('trust proxy', true);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'", 'wss:', 'ws:'],
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);

app.get('/healthz', (_req, res) => res.send('ok'));

// ICE servers: free public STUN + optional TURN from env vars.
app.get('/api/ice', (_req, res) => {
  const iceServers = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ];
  if (process.env.TURN_URLS) {
    iceServers.push({
      urls: process.env.TURN_URLS.split(',').map((s) => s.trim()).filter(Boolean),
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_CREDENTIAL || '',
    });
  }
  res.set('Cache-Control', 'no-store').json({ iceServers });
});

app.use(
  express.static(path.join(__dirname, 'public'), {
    extensions: ['html'],
    maxAge: '7d',
    setHeaders(res, file) {
      // Pages, code and the service worker always revalidate so updates show up immediately.
      if (/\.(html|js|css|webmanifest)$/.test(file) && !file.includes(`${path.sep}vendor${path.sep}`)) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  })
);

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 64 * 1024 });

/* ---------------- state ---------------- */
const waiting = []; // sockets waiting for a partner
const partners = new Map(); // socket.id -> partner socket
const socketsPerIp = new Map(); // ip -> count

const now = () => Date.now();

// Moderation activity for the admin panel (saved in the database when one is connected).
function logEvent(type, data = {}) {
  store.addEvent({ t: now(), type, ...data });
}

function clientIp(socket) {
  const xff = socket.handshake.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return socket.handshake.address;
}

function removeFromQueue(socket) {
  const i = waiting.indexOf(socket);
  if (i !== -1) waiting.splice(i, 1);
}

function unpair(socket, reason = 'left') {
  const partner = partners.get(socket.id);
  if (!partner) return;
  partners.delete(socket.id);
  partners.delete(partner.id);
  if (socket.data.chatStart) {
    const secs = Math.round((now() - socket.data.chatStart) / 1000);
    store.incr('chat_secs', Math.min(secs, 4 * 3600));
    store.incr('chats_ended');
  }
  socket.data.chatStart = partner.data.chatStart = 0;
  partner.emit('partner-left', { reason });
}

// Same chat mode, and each side's country + gender filters must accept the other side.
function compatible(a, b) {
  if (a.data.mode !== b.data.mode) return false;
  const country = (x, y) => x.data.filter === 'any' || x.data.filter === y.data.country;
  const gender = (x, y) => x.data.want === 'any' || x.data.want === y.data.gender;
  return country(a, b) && country(b, a) && gender(a, b) && gender(b, a);
}

const PRIVATE_IP = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80|::ffff:127\.)/i;
async function lookupCountry(ip) {
  if (!ip || PRIVATE_IP.test(ip)) return process.env.DEV_COUNTRY || null;
  try {
    const r = await geoip.lookup(ip.replace(/^::ffff:/, ''));
    return r?.country || null;
  } catch {
    return null;
  }
}

function tryMatch(socket) {
  if (!socket.connected || partners.has(socket.id)) return;
  removeFromQueue(socket);

  const live = waiting.filter((s) => s.connected && s.id !== socket.id && compatible(socket, s));
  // Avoid re-matching the last few people unless they're the only ones around.
  const fresh = live.filter((s) => !socket.data.recent.has(s.id));
  const candidates = fresh.length ? fresh : live;
  const match = candidates[0] || null;

  if (!match) {
    waiting.push(socket);
    socket.emit('waiting');
    return;
  }

  removeFromQueue(match);
  partners.set(socket.id, match);
  partners.set(match.id, socket);
  for (const [a, b] of [[socket, match], [match, socket]]) {
    a.data.recent.add(b.id);
    if (a.data.recent.size > 5) a.data.recent.delete(a.data.recent.values().next().value);
  }
  const id = Math.random().toString(36).slice(2, 10);
  const mode = socket.data.mode;
  socket.data.chatStart = match.data.chatStart = now();
  store.incr('chats');
  store.incr(`chats_${mode}`);
  socket.emit('matched', { id, initiator: true, mode, country: match.data.country });
  match.emit('matched', { id, initiator: false, mode, country: socket.data.country });
}

function rateOk(socket, key, minMs) {
  const t = now();
  const last = socket.data.rate[key] || 0;
  if (t - last < minMs) return false;
  socket.data.rate[key] = t;
  return true;
}

const pick = (v, allowed, dflt) => (allowed.includes(v) ? v : dflt);
function applyPrefs(socket, payload) {
  if (!payload || typeof payload !== 'object') return;
  if ('filter' in payload) socket.data.filter = cleanFilter(payload.filter);
  if ('mode' in payload) socket.data.mode = pick(payload.mode, ['video', 'text'], 'video');
  if ('gender' in payload) socket.data.gender = pick(payload.gender, ['m', 'f', 'x'], 'x');
  if ('want' in payload) socket.data.want = pick(payload.want, ['any', 'm', 'f'], 'any');
}

function cleanFilter(raw) {
  const f = String(raw || 'any').toUpperCase();
  return /^[A-Z]{2}$/.test(f) ? f : 'any';
}

// Count a report (manual or automatic) against the reporter's current partner.
async function fileReport(socket, kind) {
  const partner = partners.get(socket.id);
  if (!partner) return;
  const ip = socket.data.ip;
  const target = partner.data.ip;
  socket.emit('reported', { kind });
  unpair(socket, 'next');
  tryMatch(socket);
  if (target === ip) return;

  const count = await store.addReport(target, ip, kind);
  console.log(`[report:${kind}] ${target} now has ${count} report(s)`);
  store.incr(kind === 'auto' ? 'auto_flags' : 'reports');
  logEvent(kind === 'auto' ? 'auto-flag' : 'report', { ip: target, country: partner.data.country, by: ip, count });
  if (count >= REPORTS_TO_BAN) {
    const until = await store.setBan(target, BAN_HOURS * 3600e3, `auto: ${count} reports`);
    store.incr('bans');
    logEvent('ban', { ip: target, country: partner.data.country, until, detail: `auto: ${count} reports` });
    for (const s of io.sockets.sockets.values()) {
      if (s.data.ip === target) {
        unpair(s, 'left');
        removeFromQueue(s);
        s.emit('banned', { until });
        s.disconnect(true);
      }
    }
    console.log(`[ban] ${target} banned for ${BAN_HOURS}h after ${REPORTS_TO_BAN} reports`);
  }
}

// Spam: block the message, and mute chat for 10 minutes after 5 blocked messages in 15 minutes.
function spamStrike(ip) {
  const t = now();
  const list = (spamStrikes.get(ip) || []).filter((x) => t - x < 15 * 60e3);
  list.push(t);
  spamStrikes.set(ip, list);
  if (list.length >= 5) {
    mutedUntil.set(ip, t + 10 * 60e3);
    spamStrikes.delete(ip);
    console.log(`[spam] ${ip} muted for 10 min`);
    logEvent('mute', { ip, detail: 'muted 10 min for spam' });
    return true;
  }
  return false;
}

/* ---------------- sockets ---------------- */
io.on('connection', (socket) => {
  const ip = clientIp(socket);
  socket.data = { ip, country: null, filter: 'any', mode: 'video', gender: 'x', want: 'any', rate: {}, recent: new Set(), agreed: false, chatTimes: [], connectedAt: Date.now() };
  store.seen(ip);
  store.getAnnouncement().then((a) => { if (a) socket.emit('announce', a); }).catch(() => {});
  const countryReady = lookupCountry(ip).then((c) => {
    socket.data.country = c;
    socket.emit('hello', { country: c });
  });

  const banCheck = store.getBan(ip).then((until) => {
    if (!until) return false;
    socket.emit('banned', { until });
    socket.disconnect(true);
    return true;
  });
  const count = (socketsPerIp.get(ip) || 0) + 1;
  if (count > MAX_SOCKETS_PER_IP) {
    socket.emit('error-msg', 'Too many open tabs. Close one and try again.');
    return socket.disconnect(true);
  }
  socketsPerIp.set(ip, count);

  socket.on('join', async (payload = {}) => {
    if (!rateOk(socket, 'join', 600)) return;
    if (payload.adult !== true) return socket.emit('error-msg', 'You must confirm you are 18+.');
    await countryReady;
    if (await banCheck) return;
    socket.data.agreed = true;
    applyPrefs(socket, payload);
    unpair(socket, 'next');
    tryMatch(socket);
  });

  socket.on('next', (payload = {}) => {
    if (!socket.data.agreed || !rateOk(socket, 'next', 600)) return;
    applyPrefs(socket, payload);
    unpair(socket, 'next');
    tryMatch(socket);
  });

  socket.on('stop', () => {
    unpair(socket, 'left');
    removeFromQueue(socket);
  });

  // WebRTC signaling relay — only ever to the current partner.
  socket.on('signal', (data) => {
    const partner = partners.get(socket.id);
    if (partner && data && typeof data === 'object') partner.emit('signal', data);
  });

  socket.on('chat', (text, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const partner = partners.get(socket.id);
    if (!partner || typeof text !== 'string') return reply({ ok: false, reason: 'nochat' });
    const t = now();
    if ((mutedUntil.get(ip) || 0) > t) return reply({ ok: false, reason: 'muted', until: mutedUntil.get(ip) });
    socket.data.chatTimes = socket.data.chatTimes.filter((x) => t - x < 5000);
    if (socket.data.chatTimes.length >= 8) return reply({ ok: false, reason: 'slow' });
    socket.data.chatTimes.push(t);
    const clean = text.trim().slice(0, 500);
    if (!clean) return reply({ ok: false, reason: 'empty' });
    const bad = checkMessage(clean) || (repeats.isRepeatedAd(ip, clean, partner.id) ? 'ad' : null);
    if (bad) {
      store.incr('spam_blocked');
      logEvent('spam', { ip, country: socket.data.country, detail: bad, text: clean.slice(0, 120) });
      const muted = spamStrike(ip);
      return reply({ ok: false, reason: muted ? 'muted' : bad, until: mutedUntil.get(ip) });
    }
    partner.emit('chat', clean);
    store.incr('messages');
    reply({ ok: true });
  });

  socket.on('ice', () => {
    const partner = partners.get(socket.id);
    if (!partner || !rateOk(socket, 'ice', 3000)) return;
    const used = (socket.data.iceUsed ||= new Set());
    let i;
    do { i = Math.floor(Math.random() * QUESTIONS.length); } while (used.has(i) && used.size < QUESTIONS.length);
    used.add(i);
    if (used.size >= QUESTIONS.length) used.clear();
    socket.emit('ice', { q: QUESTIONS[i], by: 'you' });
    partner.emit('ice', { q: QUESTIONS[i], by: 'stranger' });
  });

  socket.on('react', (emoji) => {
    const partner = partners.get(socket.id);
    if (!partner || !REACTIONS.includes(emoji) || !rateOk(socket, 'react', 250)) return;
    partner.emit('react', emoji);
  });

  socket.on('typing', () => {
    const partner = partners.get(socket.id);
    if (partner && rateOk(socket, 'typing', 1000)) partner.emit('typing');
  });

  socket.on('report', () => fileReport(socket, 'user'));
  // Sent by the in-browser nudity check; counts the same as a user report.
  socket.on('nsfw-flag', () => {
    if (rateOk(socket, 'nsfw', 3000)) fileReport(socket, 'auto');
  });

  socket.on('disconnect', () => {
    unpair(socket, 'left');
    removeFromQueue(socket);
    const c = (socketsPerIp.get(ip) || 1) - 1;
    if (c <= 0) socketsPerIp.delete(ip);
    else socketsPerIp.set(ip, c);
  });
});

// Admin panel at /admin (same service, password = ADMIN_KEY).
require('./admin')(app, io, { partners, waiting, logEvent, removeFromQueue, unpair, mutedUntil });

// Broadcast online count.
setInterval(() => io.emit('online', io.engine.clientsCount), 5000);

// Housekeeping.
setInterval(() => {
  const t = now();
  repeats.sweep();
  for (const [k, v] of mutedUntil) if (v < t) mutedUntil.delete(k);
  for (const [k, l] of spamStrikes) if (!l.some((x) => t - x < 15 * 60e3)) spamStrikes.delete(k);
}, 10 * 60e3);

server.listen(PORT, () => console.log(`Shexvdi listening on :${PORT}`));

// Render sends SIGTERM before a deploy/restart: save anything still waiting to be written.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, async () => {
    console.log(`[server] ${sig} — saving and shutting down`);
    const timer = setTimeout(() => process.exit(0), 8000);
    try { await store.close(); } catch { /* ignore */ }
    clearTimeout(timer);
    process.exit(0);
  });
}
