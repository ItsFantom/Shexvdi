(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const regionNames = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch { return null; } })();
  const cname = (cc) => (cc && cc !== '??' && regionNames ? regionNames.of(cc) : 'Unknown') || cc;
  const flag = (cc) => {
    if (!cc || cc === '??') return el('span', 'ad-flag none', '?');
    const i = el('img', 'ad-flag');
    i.src = `/flags/${cc.toLowerCase()}.svg`;
    i.alt = cc;
    return i;
  };
  const ago = (t) => {
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
    return `${Math.floor(s / 86400)}d`;
  };
  const left = (t) => {
    const s = Math.max(0, Math.round((t - Date.now()) / 1000));
    if (s < 3600) return `${Math.ceil(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
    return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
  };
  const when = (t) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const fmtDur = (secs) => (secs < 60 ? `${Math.round(secs)}s` : `${Math.floor(secs / 60)}m ${Math.round(secs % 60)}s`);

  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toast.h);
    toast.h = setTimeout(() => t.classList.remove('show'), 2600);
  }

  async function api(path, body) {
    const r = await fetch(path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (r.status === 401) { showLogin(); throw new Error('login'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'error'), { status: r.status });
    return j;
  }

  /* ---------- login ---------- */
  function showLogin() { $('panel').hidden = true; $('login').hidden = false; stopPolling(); }
  function showPanel() { $('login').hidden = true; $('panel').hidden = false; refreshAll(); startPolling(); }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('login-msg');
    msg.textContent = 'Checking…';
    try {
      const r = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('password').value }) });
      if (r.ok) { $('password').value = ''; msg.textContent = ''; showPanel(); return; }
      msg.textContent = r.status === 429 ? 'Too many tries. Wait 15 minutes.' : r.status === 503 ? 'Admin is turned off (no ADMIN_KEY set).' : 'Wrong password.';
    } catch { msg.textContent = 'Network error.'; }
  });
  $('logout').addEventListener('click', async () => { await fetch('/api/admin/logout', { method: 'POST' }); showLogin(); });

  /* ---------- tabs ---------- */
  let tab = 'overview';
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    $('tabs').querySelectorAll('button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    document.querySelectorAll('.ad-tab').forEach((s) => { s.hidden = s.id !== `tab-${tab}`; });
    if (tab === 'activity') { seenEvents = lastEventT; $('c-act').hidden = true; }
    refreshAll();
  });

  /* ---------- overview ---------- */
  function card(label, value, sub, accent) {
    const c = el('div', `ad-card${accent ? ` ${accent}` : ''}`);
    c.append(el('span', 'ad-card-label', label), el('strong', 'ad-card-value', String(value)));
    if (sub) c.append(el('span', 'ad-card-sub', sub));
    return c;
  }

  function renderOverview(o) {
    const today = o.week[o.week.length - 1] || {};
    const yest = o.week[o.week.length - 2] || {};
    const avg = today.chats_ended ? today.chat_secs / today.chats_ended : 0;
    const cards = $('cards');
    cards.innerHTML = '';
    cards.append(
      card('Online now', o.online, `${o.landing} on the welcome pop-up`, 'hl'),
      card('In a chat', o.chatting, `${o.chats} conversation${o.chats === 1 ? '' : 's'}`),
      card('Waiting', o.waiting, 'looking for someone'),
      card('Visitors today', today.visitors || 0, `yesterday ${yest.visitors || 0}`),
      card('Chats today', today.chats || 0, `${today.chats_video || 0} video · ${today.chats_text || 0} text`),
      card('Avg chat length', avg ? fmtDur(avg) : '—', `${today.messages || 0} message${today.messages === 1 ? '' : 's'} sent`),
    );

    // chart
    const chart = $('chart');
    chart.innerHTML = '';
    const max = Math.max(1, ...o.week.map((d) => Math.max(d.visitors || 0, d.chats || 0)));
    for (const d of o.week) {
      const col = el('div', 'ad-col');
      const bars = el('div', 'ad-bars');
      const v = el('div', 'ad-bar v'); v.style.height = `${((d.visitors || 0) / max) * 100}%`; v.title = `${d.visitors || 0} visitors`;
      const c = el('div', 'ad-bar c'); c.style.height = `${((d.chats || 0) / max) * 100}%`; c.title = `${d.chats || 0} chats`;
      bars.append(v, c);
      const day = new Date(`${d.day}T12:00:00`);
      col.append(el('span', 'ad-col-n', `${d.visitors || 0}/${d.chats || 0}`), bars, el('span', 'ad-col-d', day.toLocaleDateString(undefined, { weekday: 'short' })));
      chart.append(col);
    }

    // countries
    const ul = $('countries');
    ul.innerHTML = '';
    if (!o.countries.length) ul.append(el('li', 'ad-empty', 'Nobody online right now'));
    const top = Math.max(1, ...o.countries.map((c) => c[1]));
    for (const [cc, n] of o.countries) {
      const li = el('li');
      const name = el('span', 'ad-cname');
      name.append(flag(cc), document.createTextNode(cname(cc)));
      const bar = el('span', 'ad-meter'); const fill = el('span'); fill.style.width = `${(n / top) * 100}%`; bar.append(fill);
      li.append(name, bar, el('strong', null, String(n)));
      ul.append(li);
    }

    const split = $('split');
    split.innerHTML = '';
    split.append(
      card('Video', o.modes.video || 0), card('Text', o.modes.text || 0),
      card('Men', o.genders.m || 0), card('Women', o.genders.f || 0), card('Not said', o.genders.x || 0),
    );
    const safety = $('safety');
    safety.innerHTML = '';
    safety.append(
      card('Reports', today.reports || 0, null, today.reports ? 'warn' : ''),
      card('Nudity flags', today.auto_flags || 0, null, today.auto_flags ? 'warn' : ''),
      card('Spam blocked', today.spam_blocked || 0),
      card('Bans', today.bans || 0, null, today.bans ? 'warn' : ''),
    );
    $('sys').textContent = `Server up ${ago(Date.now() - o.uptime * 1000)} · bans & stats ${o.kv ? 'saved in Key Value' : 'in memory only (Key Value not connected)'}${o.announcement ? ` · banner live: “${o.announcement.text}”` : ''}`;
    $('c-live').textContent = o.online;
  }

  /* ---------- live users ---------- */
  let users = [];
  const GENDER = { m: 'man', f: 'woman', x: '—' };
  const WANT = { any: 'anyone', m: 'men', f: 'women' };
  function renderUsers() {
    const q = $('live-filter').value.trim().toLowerCase();
    const tb = $('users');
    tb.innerHTML = '';
    const list = users.filter((u) => !q || u.ip.includes(q) || (u.country || '').toLowerCase().includes(q) || cname(u.country).toLowerCase().includes(q));
    if (!list.length) {
      const tr = el('tr'); const td = el('td', 'ad-empty', q ? 'No matches' : 'Nobody online right now'); td.colSpan = 7; tr.append(td); tb.append(tr);
      return;
    }
    for (const u of list) {
      const tr = el('tr');
      const st = el('td'); st.append(el('span', `ad-pill ${u.state}`, u.state)); if (u.muted) st.append(el('span', 'ad-pill muted', 'muted'));
      const co = el('td'); const cn = el('span', 'ad-cname'); cn.append(flag(u.country), document.createTextNode(cname(u.country))); co.append(cn);
      const ipTd = el('td', 'ad-mono', u.ip);
      const mode = el('td', null, u.state === 'landing' ? '—' : u.mode);
      const who = el('td', null, u.state === 'landing' ? '—' : `${GENDER[u.gender] || '—'} → ${WANT[u.want] || 'anyone'}${u.filter && u.filter !== 'any' ? ` · ${u.filter} only` : ''}`);
      const dur = el('td', 'ad-mono', ago(u.since));
      const act = el('td', 'ad-actions');
      const kick = el('button', 'ad-btn ghost xs', 'Kick');
      kick.onclick = async () => { try { await api('/api/admin/kick', { id: u.id }); toast('Disconnected.'); refreshAll(); } catch { toast('Already gone.'); } };
      const ban = el('button', 'ad-btn danger xs', 'Ban');
      ban.onclick = () => banIp(u.ip);
      act.append(kick, ban);
      tr.append(st, co, ipTd, mode, who, dur, act);
      tb.append(tr);
    }
  }
  $('live-filter').addEventListener('input', renderUsers);

  /* ---------- activity ---------- */
  let events = [];
  let evFilter = 'all';
  let seenEvents = Date.now();
  let lastEventT = 0;
  const EV = {
    report: ['Report', 'warn'], 'auto-flag': ['Nudity flag', 'warn'], spam: ['Spam blocked', ''], mute: ['Muted', ''],
    ban: ['Banned', 'danger'], unban: ['Unbanned', 'ok'], kick: ['Kicked', ''],
  };
  const SPAM = { link: 'link', phone: 'phone number', contact: 'contact / social handle', ad: 'copy-pasted ad' };
  function renderEvents() {
    const ul = $('events');
    ul.innerHTML = '';
    const list = events.filter((e) => evFilter === 'all' || e.type === evFilter || (evFilter === 'ban' && e.type === 'unban'));
    if (!list.length) ul.append(el('li', 'ad-empty', 'Nothing yet — that\'s good news.'));
    for (const e of list.slice(0, 150)) {
      const li = el('li', 'ad-ev');
      const [label, tone] = EV[e.type] || [e.type, ''];
      const head = el('div', 'ad-ev-head');
      head.append(el('span', `ad-pill ${tone}`, label));
      const who = el('span', 'ad-cname');
      if (e.country !== undefined) who.append(flag(e.country));
      who.append(el('span', 'ad-mono', e.ip || ''));
      head.append(who, el('span', 'ad-ev-time', `${ago(e.t)} ago`));
      li.append(head);
      let detail = '';
      if (e.type === 'report' || e.type === 'auto-flag') detail = `${e.count} report${e.count === 1 ? '' : 's'} in the last 24h (auto-ban at 3)`;
      else if (e.type === 'spam') detail = `Blocked ${SPAM[e.detail] || e.detail}`;
      else if (e.type === 'ban') detail = `${e.detail || ''}${e.until ? ` · until ${when(e.until)}` : ''}`;
      else detail = e.detail || '';
      if (detail) li.append(el('p', 'ad-ev-detail', detail));
      if (e.text) li.append(el('blockquote', 'ad-ev-text', e.text));
      if (e.ip && e.type !== 'ban' && e.type !== 'unban') {
        const b = el('button', 'ad-btn danger xs', 'Ban this IP');
        b.onclick = () => banIp(e.ip);
        li.append(b);
      }
      ul.append(li);
    }
  }
  $('act-filter').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-f]');
    if (!b) return;
    evFilter = b.dataset.f;
    $('act-filter').querySelectorAll('button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    renderEvents();
  });

  /* ---------- bans ---------- */
  function renderBans(bans) {
    $('c-bans').textContent = bans.length;
    const tb = $('bans');
    tb.innerHTML = '';
    if (!bans.length) { const tr = el('tr'); const td = el('td', 'ad-empty', 'No active bans'); td.colSpan = 4; tr.append(td); tb.append(tr); return; }
    for (const b of bans.slice().reverse()) {
      const tr = el('tr');
      const act = el('td', 'ad-actions');
      const un = el('button', 'ad-btn ghost xs', 'Unban');
      un.onclick = async () => {
        if (!confirm(`Unban ${b.ip}?`)) return;
        await api('/api/admin/unban', { ip: b.ip });
        toast(`${b.ip} unbanned.`);
        refreshAll();
      };
      act.append(un);
      tr.append(el('td', 'ad-mono', b.ip), el('td', null, when(b.until)), el('td', 'ad-mono', left(b.until)), act);
      tb.append(tr);
    }
  }

  async function banIp(ip, hours = 24, reason = '') {
    if (!confirm(`Ban ${ip} for ${hours >= 24 ? `${hours / 24} day(s)` : `${hours} hour(s)`}?\n\nEveryone on this IP will be disconnected.`)) return;
    try {
      const r = await api('/api/admin/ban', { ip, hours, reason });
      toast(`Banned ${ip}${r.kicked ? ` — ${r.kicked} disconnected` : ''}.`);
      refreshAll();
    } catch { toast("Couldn't ban."); }
  }
  $('ban-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const ip = $('ban-ip').value.trim();
    if (!/^[0-9a-f:.]+$/i.test(ip)) return toast('That doesn\'t look like an IP address.');
    banIp(ip, Number($('ban-hours').value), $('ban-reason').value.trim()).then(() => { $('ban-ip').value = ''; $('ban-reason').value = ''; });
  });

  /* ---------- announcement ---------- */
  function renderAnn(a) {
    $('ann-current').textContent = a ? `Live now until ${when(a.until)}: “${a.text}”` : 'No banner is showing.';
  }
  $('ann-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('ann-text').value.trim();
    if (!text) return toast('Write a message first.');
    const r = await api('/api/admin/announce', { text, hours: Number($('ann-hours').value) });
    renderAnn(r.announcement);
    toast('Banner published.');
  });
  $('ann-clear').addEventListener('click', async () => {
    const r = await api('/api/admin/announce', { text: '' });
    renderAnn(r.announcement);
    $('ann-text').value = '';
    toast('Banner removed.');
  });

  /* ---------- refresh loop ---------- */
  let busy = false;
  async function refreshAll() {
    if (busy) return;
    busy = true;
    try {
      const [o, u, ev, b] = await Promise.all([
        api('/api/admin/overview'), api('/api/admin/users'), api('/api/admin/events'), api('/api/admin/bans'),
      ]);
      renderOverview(o);
      users = u.users;
      renderUsers();
      events = ev.events;
      lastEventT = events[0] ? events[0].t : 0;
      if (tab === 'activity') seenEvents = lastEventT;
      const fresh = events.filter((e) => e.t > seenEvents && ['report', 'auto-flag', 'ban'].includes(e.type)).length;
      $('c-act').hidden = !fresh;
      $('c-act').textContent = fresh;
      renderEvents();
      renderBans(b.bans);
      renderAnn(o.announcement);
    } catch { /* login screen shown on 401 */ } finally { busy = false; }
  }
  let timer = null;
  function startPolling() { stopPolling(); timer = setInterval(() => { if (!document.hidden) refreshAll(); }, 4000); }
  function stopPolling() { clearInterval(timer); timer = null; }

  // Start: try the session cookie; fall back to the login form.
  fetch('/api/admin/overview').then((r) => (r.ok ? showPanel() : showLogin())).catch(showLogin);
})();
