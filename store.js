'use strict';
// Bans and reports. Saved in Render Key Value (Redis) when REDIS_URL is set, so they survive
// restarts and deploys; kept in memory as a fallback (and as a fast cache).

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

module.exports = { getBan, setBan, addReport, usingKv: () => online() };
