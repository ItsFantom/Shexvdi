'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const { Server } = require('socket.io');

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
        scriptSrc: ["'self'"],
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

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: '1h' }));

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 64 * 1024 });

/* ---------------- state ---------------- */
const waiting = []; // sockets waiting for a partner
const partners = new Map(); // socket.id -> partner socket
const socketsPerIp = new Map(); // ip -> count
const bans = new Map(); // ip -> expiry timestamp
const reports = new Map(); // reported ip -> Map(reporter ip -> timestamp)

const now = () => Date.now();

function clientIp(socket) {
  const xff = socket.handshake.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return socket.handshake.address;
}

function isBanned(ip) {
  const until = bans.get(ip);
  if (!until) return false;
  if (until < now()) {
    bans.delete(ip);
    return false;
  }
  return true;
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
  partner.emit('partner-left', { reason });
}

function sharedInterest(a, b) {
  if (!a.data.interests.length || !b.data.interests.length) return null;
  return a.data.interests.find((t) => b.data.interests.includes(t)) || null;
}

function tryMatch(socket) {
  if (!socket.connected || partners.has(socket.id)) return;
  removeFromQueue(socket);

  const live = waiting.filter((s) => s.connected && s.id !== socket.id);
  // Avoid re-matching the last few people unless they're the only ones around.
  const fresh = live.filter((s) => !socket.data.recent.has(s.id));
  const candidates = fresh.length ? fresh : live;
  // Prefer someone with a common interest, otherwise anyone.
  let match = null;
  let common = null;
  for (const c of candidates) {
    const t = sharedInterest(socket, c);
    if (t) {
      match = c;
      common = t;
      break;
    }
  }
  if (!match) match = candidates[0] || null;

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
  socket.emit('matched', { id, initiator: true, common });
  match.emit('matched', { id, initiator: false, common });
}

function rateOk(socket, key, minMs) {
  const t = now();
  const last = socket.data.rate[key] || 0;
  if (t - last < minMs) return false;
  socket.data.rate[key] = t;
  return true;
}

function cleanInterests(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(
    raw
      .map((s) => String(s).toLowerCase().trim().replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 24))
      .filter(Boolean)
  )].slice(0, 8);
}

/* ---------------- sockets ---------------- */
io.on('connection', (socket) => {
  const ip = clientIp(socket);
  socket.data = { ip, interests: [], rate: {}, recent: new Set(), agreed: false, chatTimes: [] };

  if (isBanned(ip)) {
    socket.emit('banned', { until: bans.get(ip) });
    return socket.disconnect(true);
  }
  const count = (socketsPerIp.get(ip) || 0) + 1;
  if (count > MAX_SOCKETS_PER_IP) {
    socket.emit('error-msg', 'Too many open tabs. Close one and try again.');
    return socket.disconnect(true);
  }
  socketsPerIp.set(ip, count);

  socket.on('join', (payload = {}) => {
    if (!rateOk(socket, 'join', 600)) return;
    if (payload.adult !== true) return socket.emit('error-msg', 'You must confirm you are 18+.');
    socket.data.agreed = true;
    socket.data.interests = cleanInterests(payload.interests);
    unpair(socket, 'next');
    tryMatch(socket);
  });

  socket.on('next', () => {
    if (!socket.data.agreed || !rateOk(socket, 'next', 600)) return;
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

  socket.on('chat', (text) => {
    const partner = partners.get(socket.id);
    if (!partner || typeof text !== 'string') return;
    const t = now();
    socket.data.chatTimes = socket.data.chatTimes.filter((x) => t - x < 5000);
    if (socket.data.chatTimes.length >= 8) return socket.emit('error-msg', 'Slow down a little.');
    socket.data.chatTimes.push(t);
    const clean = text.trim().slice(0, 500);
    if (clean) partner.emit('chat', clean);
  });

  socket.on('typing', () => {
    const partner = partners.get(socket.id);
    if (partner && rateOk(socket, 'typing', 1000)) partner.emit('typing');
  });

  socket.on('report', () => {
    const partner = partners.get(socket.id);
    if (!partner) return;
    const target = partner.data.ip;
    const t = now();
    if (target === ip) {
      socket.emit('reported');
      unpair(socket, 'next');
      return tryMatch(socket);
    }
    const byReporter = reports.get(target) || new Map();
    byReporter.set(ip, t);
    for (const [r, ts] of byReporter) if (t - ts > 24 * 3600e3) byReporter.delete(r);
    reports.set(target, byReporter);

    socket.emit('reported');
    unpair(socket, 'next');

    if (byReporter.size >= REPORTS_TO_BAN) {
      bans.set(target, t + BAN_HOURS * 3600e3);
      reports.delete(target);
      for (const s of io.sockets.sockets.values()) {
        if (s.data.ip === target) {
          unpair(s, 'left');
          s.emit('banned', { until: bans.get(target) });
          s.disconnect(true);
        }
      }
      console.log(`[ban] ${target} banned for ${BAN_HOURS}h after ${REPORTS_TO_BAN} reports`);
    } else {
      tryMatch(socket);
    }
  });

  socket.on('disconnect', () => {
    unpair(socket, 'left');
    removeFromQueue(socket);
    const c = (socketsPerIp.get(ip) || 1) - 1;
    if (c <= 0) socketsPerIp.delete(ip);
    else socketsPerIp.set(ip, c);
  });
});

// Broadcast online count.
setInterval(() => io.emit('online', io.engine.clientsCount), 5000);

// Housekeeping for expired bans / reports.
setInterval(() => {
  const t = now();
  for (const [k, v] of bans) if (v < t) bans.delete(k);
  for (const [k, m] of reports) {
    for (const [r, ts] of m) if (t - ts > 24 * 3600e3) m.delete(r);
    if (!m.size) reports.delete(k);
  }
}, 10 * 60e3);

server.listen(PORT, () => console.log(`Shexvdi listening on :${PORT}`));
