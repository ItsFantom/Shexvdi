'use strict';
// PostgreSQL storage for bans, reports, activity history, daily stats and the announcement.
// Built for small shared databases (e.g. Clever Cloud's free plan: ~5 connections, 256 MB):
//  - at most DB_POOL_MAX (default 2) connections, released after 10s idle
//  - everything lives in its own "shexvdi" schema, never touching other apps' tables
//  - frequent writes (stats, visitors, activity) are batched and flushed every 15 seconds
//  - old rows are deleted automatically so the database stays small

const crypto = require('crypto');
const { Pool } = require('pg');

const S = 'shexvdi';
const EVENTS_DAYS = Number(process.env.EVENTS_KEEP_DAYS || 90);
const MAX_EVENTS_PER_DAY = 5000;
const SALT = `${process.env.ADMIN_KEY || 'shexvdi'}:visitors`;

const dayKey = (t = Date.now()) => new Date(t + 4 * 3600e3).toISOString().slice(0, 10); // Tbilisi day

function poolFor(url, ssl) {
  const u = new URL(url);
  ['sslmode', 'ssl', 'sslrootcert'].forEach((k) => u.searchParams.delete(k));
  return new Pool({
    connectionString: u.toString(),
    ssl,
    max: Number(process.env.DB_POOL_MAX || 2),
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 8000,
    application_name: 'shexvdi',
  });
}

async function connect(url) {
  const want = process.env.DB_SSL;
  const tries = want === 'false' || /sslmode=disable/.test(url) ? [false]
    : want === 'true' || /sslmode=(require|verify)/.test(url) ? [{ rejectUnauthorized: false }]
      : [{ rejectUnauthorized: false }, false];
  let last;
  for (const ssl of tries) {
    const pool = poolFor(url, ssl);
    try {
      await pool.query('select 1');
      pool.on('error', (e) => console.warn('[db] idle client error:', e.message));
      return { pool, ssl: !!ssl };
    } catch (e) {
      last = e;
      await pool.end().catch(() => {});
    }
  }
  throw last;
}

const SCHEMA = `
create schema if not exists ${S};
create table if not exists ${S}.bans (
  ip text primary key, until timestamptz not null, reason text, created_at timestamptz not null default now());
create table if not exists ${S}.reports (
  id bigserial primary key, target_ip text not null, reporter_ip text not null, kind text not null,
  created_at timestamptz not null default now());
create index if not exists reports_target_idx on ${S}.reports (target_ip, created_at);
create table if not exists ${S}.events (
  id bigserial primary key, t timestamptz not null default now(), type text not null,
  ip text, country text, detail text, msg text, data jsonb);
create index if not exists events_t_idx on ${S}.events (t desc);
create index if not exists events_ip_idx on ${S}.events (ip, t desc);
create table if not exists ${S}.daily_stats (
  day date not null, name text not null, value bigint not null default 0, primary key (day, name));
create table if not exists ${S}.daily_visitors (
  day date not null, ip_hash text not null, primary key (day, ip_hash));
create table if not exists ${S}.settings (
  key text primary key, value jsonb, updated_at timestamptz not null default now());
`;

async function open(url) {
  const { pool, ssl } = await connect(url);
  await pool.query(SCHEMA);

  /* ---------- in-memory caches and write buffers ---------- */
  const bans = new Map(); // ip -> { until, reason }
  let statBuf = new Map(); // "day|name" -> n
  let visitBuf = new Set(); // "day|hash"
  let eventBuf = []; // pending rows, newest last
  let eventsToday = { day: dayKey(), n: 0 };
  let announcement = null;
  let announcementLoaded = false;

  async function loadBans() {
    const r = await pool.query(`select ip, extract(epoch from until)*1000 as until, reason from ${S}.bans where until > now()`);
    bans.clear();
    for (const row of r.rows) bans.set(row.ip, { until: Number(row.until), reason: row.reason });
  }
  await loadBans();

  async function flush() {
    const stats = statBuf; statBuf = new Map();
    const visits = visitBuf; visitBuf = new Set();
    const evs = eventBuf; eventBuf = [];
    if (!stats.size && !visits.size && !evs.length) return;
    const client = await pool.connect();
    try {
      await client.query('begin');
      if (stats.size) {
        const vals = []; const params = [];
        [...stats].forEach(([k, n], i) => { const [d, name] = k.split('|'); vals.push(`($${i * 3 + 1}::date,$${i * 3 + 2},$${i * 3 + 3})`); params.push(d, name, n); });
        await client.query(`insert into ${S}.daily_stats (day,name,value) values ${vals.join(',')}
          on conflict (day,name) do update set value = ${S}.daily_stats.value + excluded.value`, params);
      }
      if (visits.size) {
        const vals = []; const params = [];
        [...visits].forEach((k, i) => { const [d, h] = k.split('|'); vals.push(`($${i * 2 + 1}::date,$${i * 2 + 2})`); params.push(d, h); });
        await client.query(`insert into ${S}.daily_visitors (day,ip_hash) values ${vals.join(',')} on conflict do nothing`, params);
      }
      if (evs.length) {
        const vals = []; const params = [];
        evs.forEach((e, i) => {
          const b = i * 7;
          vals.push(`(to_timestamp($${b + 1}/1000.0),$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7})`);
          params.push(e.t, e.type, e.ip || null, e.country || null, e.detail || null, e.text || null, e.data ? JSON.stringify(e.data) : null);
        });
        await client.query(`insert into ${S}.events (t,type,ip,country,detail,msg,data) values ${vals.join(',')}`, params);
      }
      await client.query('commit');
    } catch (e) {
      await client.query('rollback').catch(() => {});
      console.warn('[db] flush failed, will retry:', e.message);
      // put everything back so nothing is lost
      for (const [k, n] of stats) statBuf.set(k, (statBuf.get(k) || 0) + n);
      for (const k of visits) visitBuf.add(k);
      eventBuf = evs.concat(eventBuf).slice(-5000);
    } finally {
      client.release();
    }
  }

  async function cleanup() {
    try {
      await pool.query(`delete from ${S}.events where t < now() - make_interval(days => $1)`, [EVENTS_DAYS]);
      await pool.query(`delete from ${S}.reports where created_at < now() - interval '7 days'`);
      await pool.query(`delete from ${S}.daily_visitors where day < current_date - 45`);
      await pool.query(`delete from ${S}.daily_stats where day < current_date - 400`);
      await pool.query(`delete from ${S}.bans where until < now() - interval '1 day'`);
    } catch (e) { console.warn('[db] cleanup:', e.message); }
  }

  const flushTimer = setInterval(() => flush().catch(() => {}), 15000);
  const banTimer = setInterval(() => loadBans().catch(() => {}), 120000);
  const cleanTimer = setInterval(cleanup, 3600e3);
  cleanup();

  const rowToEvent = (r) => ({
    t: Number(r.t), type: r.type, ip: r.ip, country: r.country, detail: r.detail, text: r.msg, ...(r.data || {}),
  });

  return {
    kind: 'postgres',
    ssl,

    async getBan(ip) {
      const b = bans.get(ip);
      if (!b) return null;
      if (b.until <= Date.now()) { bans.delete(ip); return null; }
      return b.until;
    },

    async setBan(ip, ms, reason = null) {
      const until = Date.now() + ms;
      bans.set(ip, { until, reason });
      await pool.query(
        `insert into ${S}.bans (ip, until, reason) values ($1, to_timestamp($2/1000.0), $3)
         on conflict (ip) do update set until = excluded.until, reason = excluded.reason, created_at = now()`,
        [ip, until, reason],
      );
      await pool.query(`delete from ${S}.reports where target_ip = $1`, [ip]);
      return until;
    },

    async unban(ip) {
      bans.delete(ip);
      await pool.query(`delete from ${S}.bans where ip = $1`, [ip]);
      await pool.query(`delete from ${S}.reports where target_ip = $1`, [ip]);
    },

    async listBans() {
      const t = Date.now();
      return [...bans].filter(([, b]) => b.until > t)
        .map(([ip, b]) => ({ ip, until: b.until, reason: b.reason || null }))
        .sort((a, b) => a.until - b.until);
    },

    /** Records a report; returns how many different people reported this IP in the last 24h. */
    async addReport(target, reporter, kind = 'user') {
      await pool.query(`insert into ${S}.reports (target_ip, reporter_ip, kind) values ($1,$2,$3)`, [target, reporter, kind]);
      const r = await pool.query(
        `select count(distinct reporter_ip)::int as n from ${S}.reports where target_ip = $1 and created_at > now() - interval '24 hours'`,
        [target],
      );
      return r.rows[0].n;
    },

    incr(name, by = 1) {
      const k = `${dayKey()}|${name}`;
      statBuf.set(k, (statBuf.get(k) || 0) + by);
    },

    seen(ip) {
      const h = crypto.createHash('sha256').update(`${SALT}:${ip}`).digest('base64url').slice(0, 22);
      visitBuf.add(`${dayKey()}|${h}`);
    },

    async getStats(days = 7) {
      const list = [];
      for (let i = days - 1; i >= 0; i--) list.push(dayKey(Date.now() - i * 864e5));
      const out = new Map(list.map((d) => [d, { day: d, visitors: 0 }]));
      const [st, vi] = await Promise.all([
        pool.query(`select to_char(day,'YYYY-MM-DD') d, name, value from ${S}.daily_stats where day >= $1::date`, [list[0]]),
        pool.query(`select to_char(day,'YYYY-MM-DD') d, count(*)::int n from ${S}.daily_visitors where day >= $1::date group by day`, [list[0]]),
      ]);
      for (const r of st.rows) { const o = out.get(r.d); if (o) o[r.name] = Number(r.value); }
      for (const r of vi.rows) { const o = out.get(r.d); if (o) o.visitors = r.n; }
      // include what's still waiting in the write buffer
      for (const [k, n] of statBuf) { const [d, name] = k.split('|'); const o = out.get(d); if (o) o[name] = (o[name] || 0) + n; }
      const pendingVisitors = new Map();
      for (const k of visitBuf) { const d = k.split('|')[0]; pendingVisitors.set(d, (pendingVisitors.get(d) || 0) + 1); }
      for (const [d, n] of pendingVisitors) { const o = out.get(d); if (o) o.visitors += n; } // may slightly overcount until flushed
      return list.map((d) => out.get(d));
    },

    addEvent(e) {
      const d = dayKey();
      if (eventsToday.day !== d) eventsToday = { day: d, n: 0 };
      eventsToday.n += 1;
      if (eventsToday.n > MAX_EVENTS_PER_DAY && e.type === 'spam') return; // protects the small database during spam floods
      const { t, type, ip, country, detail, text, ...rest } = e;
      eventBuf.push({ t, type, ip, country, detail, text, data: Object.keys(rest).length ? rest : null });
      if (eventBuf.length > 5000) eventBuf.shift();
    },

    async listEvents({ type, ip, limit = 200 } = {}) {
      const where = []; const params = [];
      if (type) { params.push(type === 'ban' ? ['ban', 'unban'] : [type]); where.push(`type = any($${params.length})`); }
      if (ip) { params.push(ip); where.push(`ip = $${params.length}`); }
      params.push(Math.min(500, limit));
      const r = await pool.query(
        `select extract(epoch from t)*1000 as t, type, ip, country, detail, msg, data from ${S}.events
         ${where.length ? `where ${where.join(' and ')}` : ''} order by t desc limit $${params.length}`, params,
      );
      const pending = eventBuf.filter((e) => (!type || e.type === type || (type === 'ban' && e.type === 'unban')) && (!ip || e.ip === ip))
        .map((e) => ({ ...e, ...(e.data || {}) })).reverse();
      return pending.concat(r.rows.map(rowToEvent)).slice(0, limit);
    },

    async getAnnouncement() {
      if (!announcementLoaded) {
        const r = await pool.query(`select value from ${S}.settings where key = 'announce'`);
        announcement = r.rows[0] ? r.rows[0].value : null;
        announcementLoaded = true;
      }
      return announcement && announcement.until > Date.now() ? announcement : null;
    },

    async setAnnouncement(a) {
      announcement = a;
      announcementLoaded = true;
      if (a) {
        await pool.query(`insert into ${S}.settings (key, value) values ('announce', $1)
          on conflict (key) do update set value = excluded.value, updated_at = now()`, [JSON.stringify(a)]);
      } else {
        await pool.query(`delete from ${S}.settings where key = 'announce'`);
      }
    },

    async size() {
      const r = await pool.query(`select coalesce(sum(pg_total_relation_size(format('%I.%I', schemaname, tablename))),0)::bigint as bytes
        from pg_tables where schemaname = $1`, [S]);
      return Number(r.rows[0].bytes);
    },

    async close() {
      clearInterval(flushTimer); clearInterval(banTimer); clearInterval(cleanTimer);
      await flush().catch(() => {});
      await pool.end();
    },

    flush,
  };
}

module.exports = { open };
