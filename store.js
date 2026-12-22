'use strict';
// Storage for bans, reports, activity history, daily stats and the announcement.
//  1. PostgreSQL when DATABASE_URL is set (see db.js) — the main store.
//  2. Otherwise Render Key Value (REDIS_URL), otherwise memory only.
// When the database is connected, bans still in Key Value are copied into it once.

const DAY = 24 * 3600e3;
let redis = null;

if (process.env.REDIS_URL) {
  const Redis = require('ioredis');
  redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 2, connectTimeout: 5000 });
  redis.on('ready', () => console.log('[kv] connected — bans are saved permanently'));
  redis.on('error', (e) => console.warn('[kv] error:', e.message));
} else {
  console.log('[kv] REDIS_URL not set — bans are kept in memory only');
}

const memBans = new Map(); // ip -> until
const memReports = new Map(); // target ip -> Map(reporter ip -> ts)
const online = () => redis && redis.status === 'ready';

async function getBan(ip) {
  const t = Date.now();
  const m = memBans.get(ip);
  if (m && m > t) return m;
  if (m) memBans.delete(ip);
  if (!online()) return null;
  try {
    const ttl = await redis.pttl(`ban:${ip}`);
    if (ttl > 0) {
      const until = t + ttl;
      memBans.set(ip, until);
      return until;
    }
  } catch (e) { console.warn('[kv] getBan', e.message); }
  return null;
}

async function setBan(ip, ms) {
  const until = Date.now() + ms;
  memBans.set(ip, until);
  memReports.delete(ip);
  if (online()) {
    try {
      await redis.multi().set(`ban:${ip}`, String(until), 'PX', ms).del(`reports:${ip}`).exec();
    } catch (e) { console.warn('[kv] setBan', e.message); }
  }
  return until;
}

/** Records a report and returns how many different people reported this IP in the last 24h. */
async function addReport(target, reporter) {
  const t = Date.now();
  if (online()) {
    try {
      const key = `reports:${target}`;
      const [, , [, all]] = await redis.multi().hset(key, reporter, String(t)).pexpire(key, DAY).hgetall(key).exec();
      const stale = Object.entries(all || {}).filter(([, ts]) => t - Number(ts) > DAY).map(([r]) => r);
      if (stale.length) await redis.hdel(key, ...stale);
      return Object.keys(all || {}).length - stale.length;
    } catch (e) { console.warn('[kv] addReport', e.message); }
  }
  const m = memReports.get(target) || new Map();
  m.set(reporter, t);
  for (const [r, ts] of m) if (t - ts > DAY) m.delete(r);
  memReports.set(target, m);
  return m.size;
}

setInterval(() => {
  const t = Date.now();
  for (const [k, v] of memBans) if (v < t) memBans.delete(k);
  for (const [k, m] of memReports) {
    for (const [r, ts] of m) if (t - ts > DAY) m.delete(r);
    if (!m.size) memReports.delete(k);
  }
}, 10 * 60e3).unref();

/** All active bans: [{ ip, until }], newest expiry last. */
async function listBans() {
  const t = Date.now();
  const out = new Map();
  for (const [ip, until] of memBans) if (until > t) out.set(ip, until);
  if (online()) {
    try {
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', 'ban:*', 'COUNT', 200);
        cursor = next;
        if (keys.length) {
          const p = redis.pipeline();
          keys.forEach((k) => p.pttl(k));
          const ttls = await p.exec();
          keys.forEach((k, i) => { const ttl = ttls[i][1]; if (ttl > 0) out.set(k.slice(4), t + ttl); });
        }
      } while (cursor !== '0' && out.size < 5000);
    } catch (e) { console.warn('[kv] listBans', e.message); }
  }
  return [...out].map(([ip, until]) => ({ ip, until })).sort((a, b) => a.until - b.until);
}

async function unban(ip) {
  memBans.delete(ip);
  memReports.delete(ip);
  if (online()) {
    try { await redis.del(`ban:${ip}`, `reports:${ip}`); } catch (e) { console.warn('[kv] unban', e.message); }
  }
}

/* ---------- daily stats (Tbilisi days), kept 45 days ---------- */
const dayKey = (t = Date.now()) => new Date(t + 4 * 3600e3).toISOString().slice(0, 10);
const memStats = new Map(); // day -> { counter: n }
const memUniq = new Map(); // day -> Set(ip)

function incr(name, by = 1) {
  const d = dayKey();
  const m = memStats.get(d) || {};
  m[name] = (m[name] || 0) + by;
  memStats.set(d, m);
  if (memStats.size > 50) memStats.delete(memStats.keys().next().value);
  if (online()) redis.multi().hincrby(`stats:${d}`, name, by).expire(`stats:${d}`, 45 * 86400).exec().catch(() => {});
}

function seen(ip) {
  const d = dayKey();
  const s = memUniq.get(d) || new Set();
  s.add(ip);
  memUniq.set(d, s);
  if (memUniq.size > 3) memUniq.delete(memUniq.keys().next().value);
  if (online()) redis.multi().pfadd(`uniq:${d}`, ip).expire(`uniq:${d}`, 45 * 86400).exec().catch(() => {});
}

/** Last `days` days of counters, oldest first: [{ day, visitors, chats, ... }]. */
async function getStats(days = 7) {
  const list = [];
  for (let i = days - 1; i >= 0; i--) list.push(dayKey(Date.now() - i * 864e5));
  if (online()) {
    try {
      const p = redis.pipeline();
      list.forEach((d) => { p.hgetall(`stats:${d}`); p.pfcount(`uniq:${d}`); });
      const r = await p.exec();
      return list.map((d, i) => {
        const h = r[i * 2][1] || {};
        const o = { day: d, visitors: Number(r[i * 2 + 1][1]) || 0 };
        for (const [k, v] of Object.entries(h)) o[k] = Number(v);
        return o;
      });
    } catch (e) { console.warn('[kv] getStats', e.message); }
  }
  return list.map((d) => ({ day: d, visitors: memUniq.get(d)?.size || 0, ...(memStats.get(d) || {}) }));
}

/* ---------- site-wide announcement ---------- */
let announcement = null; // { text, until }
async function getAnnouncement() {
  if (announcement && announcement.until > Date.now()) return announcement;
  announcement = null;
  if (online()) {
    try { const v = await redis.get('announce'); if (v) announcement = JSON.parse(v); } catch { /* ignore */ }
  }
  return announcement && announcement.until > Date.now() ? announcement : null;
}
async function setAnnouncement(a) {
  announcement = a;
  if (online()) {
    try {
      if (a) await redis.set('announce', JSON.stringify(a), 'PX', Math.max(1000, a.until - Date.now()));
      else await redis.del('announce');
    } catch (e) { console.warn('[kv] announce', e.message); }
  }
}

const memEvents = []; // fallback activity list (newest first)
function kvAddEvent(e) { memEvents.unshift(e); if (memEvents.length > 300) memEvents.length = 300; }
async function kvListEvents({ type, ip, limit = 200 } = {}) {
  return memEvents.filter((e) => (!type || e.type === type || (type === 'ban' && e.type === 'unban')) && (!ip || e.ip === ip)).slice(0, limit);
}

const fallback = {
  kind: 'memory',
  getBan, setBan: (ip, ms) => setBan(ip, ms), addReport: (t, r) => addReport(t, r), listBans, unban, incr, seen, getStats,
  getAnnouncement, setAnnouncement, addEvent: kvAddEvent, listEvents: kvListEvents, size: async () => null,
};

/* ---------- PostgreSQL, when configured ---------- */
let db = null;
const ready = (async () => {
  if (!process.env.DATABASE_URL) {
    console.log('[db] DATABASE_URL not set — using', process.env.REDIS_URL ? 'Key Value' : 'memory');
    return;
  }
  for (let attempt = 1; attempt <= 5 && !db; attempt++) {
    try {
      db = await require('./db').open(process.env.DATABASE_URL);
      console.log(`[db] connected to PostgreSQL${db.ssl ? ' (SSL)' : ''} — bans, reports, activity and stats are saved in the database`);
    } catch (e) {
      console.warn(`[db] connection failed (try ${attempt}/5): ${e.message}`);
      await new Promise((r) => setTimeout(r, attempt * 3000));
    }
  }
  if (!db) { console.warn('[db] giving up — falling back to', process.env.REDIS_URL ? 'Key Value' : 'memory'); return; }
  // One-time move of bans that were saved in Key Value before the database existed.
  try {
    if (redis) await new Promise((r) => (online() ? r() : redis.once('ready', r) && setTimeout(r, 5000)));
    if (online()) {
      const old = await listBans();
      let moved = 0;
      for (const b of old) {
        if (!(await db.getBan(b.ip)) && b.until > Date.now()) { await db.setBan(b.ip, b.until - Date.now(), 'moved from Key Value'); moved += 1; }
      }
      const a = await getAnnouncement();
      if (a && !(await db.getAnnouncement())) await db.setAnnouncement(a);
      if (moved) console.log(`[db] moved ${moved} ban(s) from Key Value into the database`);
    }
  } catch (e) { console.warn('[db] moving old bans:', e.message); }
})();

const use = () => db || fallback;
module.exports = {
  ready,
  getBan: (ip) => use().getBan(ip),
  setBan: (ip, ms, reason) => use().setBan(ip, ms, reason),
  addReport: (target, reporter, kind) => use().addReport(target, reporter, kind),
  listBans: () => use().listBans(),
  unban: (ip) => use().unban(ip),
  incr: (name, by) => use().incr(name, by),
  seen: (ip) => use().seen(ip),
  getStats: (days) => use().getStats(days),
  getAnnouncement: () => use().getAnnouncement(),
  setAnnouncement: (a) => use().setAnnouncement(a),
  addEvent: (e) => use().addEvent(e),
  listEvents: (q) => use().listEvents(q),
  size: () => use().size(),
  backend: () => (db ? 'postgres' : online() ? 'keyvalue' : 'memory'),
  usingKv: () => !!db || online(),
  close: () => (db ? db.close() : Promise.resolve()),
};
