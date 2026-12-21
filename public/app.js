(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  const els = {
    online: $('online-count'), gate: $('gate'), gateYes: $('gate-yes'), gateNo: $('gate-no'), gateMsg: $('gate-msg'),
    retryCam: $('retry-cam'), filter: $('filter'), sound: $('btn-sound'), flag: $('flag'),
    nocam: $('nocam'), nocamSkip: $('nocam-skip'), nsfw: $('nsfw'), flip: $('btn-flip'), mirror: $('btn-mirror'),
    remote: $('remote'), local: $('local'), status: $('status'), statusText: $('status-text'),
    mic: $('btn-mic'), cam: $('btn-cam'), action: $('btn-next'), actionLabel: $('action-label'), report: $('btn-report'),
    messages: $('messages'), typing: $('typing'), form: $('chat-form'), input: $('chat-input'), send: $('send'), toast: $('toast'),
  };

  els.filter = null; // set up below once helpers exist
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  };

  /* ---------------- state ---------------- */
  let socket = null;
  let stream = null;
  let pc = null;
  let matchId = null;
  let pending = [];
  let iceConfig = null;
  let active = false; // in the chat room
  let mode = 'ended'; // 'searching' | 'connected' | 'ended'
  let confirmStop = false;
  let typingTimer = null;
  let facing = 'user';
  let mirrored = store.get('shexvdi.mirror') !== '0';
  let myCountry = null;
  const Snd = window.ShexSounds;
  const regionNames = (() => { try { return new Intl.DisplayNames([navigator.language || 'en', 'en'], { type: 'region' }); } catch { return null; } })();
  const countryName = (cc) => (cc && regionNames ? regionNames.of(cc) : cc) || cc;
  const flagImg = (cc) => {
    const img = document.createElement('img');
    img.className = 'flag-img';
    img.src = `/flags/${cc.toLowerCase()}.svg`;
    img.alt = cc;
    return img;
  };
  const globeIcon = () => {
    const sp = document.createElement('span');
    sp.className = 'globe';
    sp.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm6.93 6h-2.95a15.65 15.65 0 0 0-1.38-3.56A8.03 8.03 0 0 1 18.93 8zM12 4.04c.83 1.2 1.48 2.53 1.91 3.96h-3.82c.43-1.43 1.08-2.76 1.91-3.96zM4.26 14A8.2 8.2 0 0 1 4 12c0-.69.1-1.36.26-2h3.38a16.5 16.5 0 0 0 0 4H4.26zm.82 2h2.95c.32 1.25.78 2.45 1.38 3.56A7.99 7.99 0 0 1 5.08 16zm2.95-8H5.08a7.99 7.99 0 0 1 4.33-3.56A15.65 15.65 0 0 0 8.03 8zM12 19.96c-.83-1.2-1.48-2.53-1.91-3.96h3.82c-.43 1.43-1.08 2.76-1.91 3.96zM14.34 14H9.66a14.7 14.7 0 0 1 0-4h4.68a14.7 14.7 0 0 1 0 4zm.25 5.56c.6-1.11 1.06-2.31 1.38-3.56h2.95a8.03 8.03 0 0 1-4.33 3.56zM16.36 14a16.5 16.5 0 0 0 0-4h3.38c.16.64.26 1.31.26 2s-.1 1.36-.26 2h-3.38z"/></svg>';
    return sp;
  };

  // Custom dropdown so flags render as real images on every OS.
  const Picker = (root) => {
    const btn = root.querySelector('.picker-btn');
    const cur = root.querySelector('.picker-cur');
    const menu = root.querySelector('.picker-menu');
    const opts = new Map();
    const listeners = [];
    let value = null;
    const content = (o) => {
      const frag = document.createDocumentFragment();
      frag.appendChild(o.icon());
      frag.appendChild(document.createTextNode(o.label));
      return frag;
    };
    function render() {
      const o = opts.get(value);
      cur.innerHTML = '';
      if (o) cur.appendChild(content(o));
      menu.querySelectorAll('li').forEach((li) => li.setAttribute('aria-selected', li.dataset.value === value));
    }
    function close() { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
      btn.setAttribute('aria-expanded', String(!menu.hidden));
    });
    document.addEventListener('click', (e) => { if (!root.contains(e.target)) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { e.stopImmediatePropagation(); close(); } }, true);
    return {
      get value() { return value; },
      set value(v) { if (opts.has(v)) { value = v; render(); } },
      has: (v) => opts.has(v),
      add(v, label, icon) {
        opts.set(v, { label, icon });
        const li = document.createElement('li');
        li.role = 'option';
        li.dataset.value = v;
        li.appendChild(content(opts.get(v)));
        li.addEventListener('click', () => {
          close();
          if (v === value) return;
          value = v;
          render();
          listeners.forEach((f) => f());
        });
        menu.appendChild(li);
        if (value === null) value = v;
        render();
      },
      onChange: (f) => listeners.push(f),
    };
  };
  els.filter = Picker($('filter'));
  els.filter.add('any', 'Anyone', globeIcon);
  els.filter.add('GE', 'Georgia only', () => flagImg('GE'));
  const session = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } },
  };

  /* ---------------- helpers ---------------- */
  function toast(text, ms = 2600) {
    els.toast.textContent = text;
    els.toast.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => els.toast.classList.remove('show'), ms);
  }

  function line(cls, label, text) {
    const p = document.createElement('p');
    p.className = `line ${cls}`;
    if (label) {
      const b = document.createElement('b');
      b.textContent = `${label}: `;
      p.appendChild(b);
    }
    p.appendChild(document.createTextNode(text));
    els.messages.appendChild(p);
    els.messages.scrollTop = els.messages.scrollHeight;
    return p;
  }
  const sys = (text) => line('sys', null, text);

  function setMode(next) {
    mode = next;
    confirmStop = false;
    els.action.classList.remove('really', 'new');
    els.action.disabled = false;
    const chatting = mode === 'connected';
    els.input.disabled = !chatting;
    els.send.disabled = !chatting;
    els.report.disabled = !chatting;
    els.typing.hidden = true;

    if (mode === 'searching') {
      els.actionLabel.textContent = 'Stop';
      els.status.hidden = false;
      els.status.classList.remove('idle');
      const f = els.filter.value;
      els.statusText.textContent = f === 'any' ? 'Looking for someone…' : `Looking for someone in ${countryName(f)}…`;
      hideCovers();
    } else if (mode === 'connected') {
      els.actionLabel.textContent = 'Stop';
      els.statusText.textContent = 'Connecting video…';
      els.input.focus();
    } else {
      els.actionLabel.textContent = 'New';
      els.action.classList.add('new');
      els.status.hidden = false;
      els.status.classList.add('idle');
      els.statusText.textContent = 'Press New to meet someone';
    }
  }

  function hideCovers() {
    els.nocam.hidden = true;
    els.flag.hidden = true;
    watch.reset();
  }

  function showFlag(cc) {
    els.flag.innerHTML = '';
    if (!cc) { els.flag.hidden = true; return; }
    const img = document.createElement('img');
    img.src = `/flags/${cc.toLowerCase()}.svg`;
    img.alt = cc;
    els.flag.appendChild(img);
    els.flag.appendChild(document.createTextNode(countryName(cc)));
    els.flag.title = countryName(cc);
    els.flag.hidden = false;
  }

  /* ---------------- socket ---------------- */
  function connectSocket() {
    if (socket) return;
    socket = io({ transports: ['websocket', 'polling'] });

    socket.on('online', (n) => { els.online.textContent = n; });
    socket.on('hello', ({ country }) => {
      myCountry = country;
      if (country && !els.filter.has(country)) {
        els.filter.add(country, `${countryName(country)} only`, () => flagImg(country));
        if (store.get('shexvdi.filter') === country) els.filter.value = country;
      }
    });
    socket.on('waiting', () => { if (active && mode !== 'ended') setMode('searching'); });
    socket.on('matched', onMatched);
    socket.on('signal', onSignal);
    socket.on('partner-left', () => {
      teardownPeer();
      if (!active) return;
      sys('Stranger has disconnected.');
      Snd.leave();
      setMode('ended');
    });
    socket.on('chat', (text) => { els.typing.hidden = true; line('them', 'Stranger', text); Snd.message(); });
    socket.on('typing', () => {
      els.typing.hidden = false;
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => { els.typing.hidden = true; }, 2500);
    });
    socket.on('reported', ({ kind } = {}) => toast(kind === 'auto'
      ? 'Inappropriate content was hidden and reported. Finding someone new.'
      : 'Thanks — report sent. Finding someone new.'));
    socket.on('error-msg', (m) => toast(m));
    socket.on('banned', ({ until }) => {
      const when = new Date(until).toLocaleString();
      active = false;
      teardownPeer();
      setMode('ended');
      els.action.disabled = true;
      els.statusText.textContent = 'Temporarily banned';
      sys(`You've been temporarily banned after multiple reports. Try again after ${when}.`);
    });
    socket.on('disconnect', () => {
      if (active && mode !== 'ended') {
        teardownPeer();
        sys('Connection lost. Reconnecting…');
        setMode('searching');
      }
    });
    socket.on('connect', () => {
      if (active && mode === 'searching') socket.emit('join', { adult: true, filter: els.filter.value });
    });
  }

  /* ---------------- WebRTC ---------------- */
  async function getIce() {
    if (iceConfig) return iceConfig;
    try {
      const r = await fetch('/api/ice');
      iceConfig = await r.json();
    } catch {
      iceConfig = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
    }
    return iceConfig;
  }

  function teardownPeer() {
    matchId = null;
    pending = [];
    if (pc) {
      pc.ontrack = pc.onicecandidate = pc.onconnectionstatechange = null;
      try { pc.close(); } catch { /* ignore */ }
      pc = null;
    }
    els.remote.srcObject = null;
  }

  async function onMatched({ id, initiator, country }) {
    if (!active) return;
    teardownPeer();
    matchId = id;
    els.messages.innerHTML = '';
    els.nsfw.hidden = true;
    els.remote.classList.remove('blurred');
    if (country) {
      const p = sys("You're now chatting with a random stranger from ");
      const em = document.createElement('em');
      em.appendChild(flagImg(country));
      em.appendChild(document.createTextNode(countryName(country)));
      p.appendChild(em);
      p.appendChild(document.createTextNode('. Say hi!'));
    } else {
      sys("You're now chatting with a random stranger. Say hi!");
    }
    setMode('connected');
    showFlag(country);
    Snd.match();

    const cfg = await getIce();
    if (matchId !== id) return;
    pc = new RTCPeerConnection(cfg);
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));

    pc.ontrack = (e) => {
      if (els.remote.srcObject !== e.streams[0]) els.remote.srcObject = e.streams[0];
      els.status.hidden = true;
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) socket.emit('signal', { id, candidate: e.candidate });
    };
    pc.onconnectionstatechange = () => {
      if (!pc || matchId !== id) return;
      if (pc.connectionState === 'failed') {
        sys("Couldn't connect video with this stranger. Finding someone else…");
        newChat(false);
      }
    };

    if (initiator) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('signal', { id, sdp: pc.localDescription });
    }
  }

  async function onSignal(data) {
    if (!data || data.id !== matchId) return;
    if (!pc) { setTimeout(() => onSignal(data), 100); return; }
    try {
      if (data.sdp) {
        await pc.setRemoteDescription(data.sdp);
        for (const c of pending) await pc.addIceCandidate(c).catch(() => {});
        pending = [];
        if (data.sdp.type === 'offer') {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('signal', { id: data.id, sdp: pc.localDescription });
        }
      } else if (data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
        else pending.push(data.candidate);
      }
    } catch (err) {
      console.warn('signal error', err);
    }
  }

  /* ---------------- actions ---------------- */
  async function start() {
    els.retryCam.hidden = true;
    els.statusText.textContent = 'Waiting for camera…';
    try {
      facing = 'user';
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      els.status.classList.add('idle');
      els.statusText.textContent = 'Shexvdi needs your camera and microphone.';
      els.retryCam.hidden = false;
      sys('Allow camera and microphone access in your browser, then press "Allow camera".');
      return;
    }
    els.local.srcObject = stream;
    applyMirror();
    navigator.mediaDevices.enumerateDevices?.().then((ds) => {
      els.flip.hidden = ds.filter((d) => d.kind === 'videoinput').length < 2;
    }).catch(() => {});
    active = true;
    newChat(true);
    Guard.load();
  }

  function applyMirror() {
    const on = facing === 'user' && mirrored;
    els.local.classList.toggle('mirrored', on);
    els.mirror.classList.toggle('active', on);
  }

  async function flipCamera() {
    if (!stream) return;
    const next = facing === 'user' ? 'environment' : 'user';
    let fresh;
    try {
      fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: next }, width: { ideal: 1280 }, height: { ideal: 720 } } });
    } catch {
      try { fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: next } }); } catch { return toast("Couldn't switch camera."); }
    }
    const newTrack = fresh.getVideoTracks()[0];
    const old = stream.getVideoTracks()[0];
    if (old) { newTrack.enabled = old.enabled; stream.removeTrack(old); old.stop(); }
    stream.addTrack(newTrack);
    const sender = pc?.getSenders().find((x) => x.track && x.track.kind === 'video') || pc?.getSenders().find((x) => !x.track);
    if (sender) await sender.replaceTrack(newTrack).catch(() => {});
    els.local.srcObject = stream;
    facing = next;
    applyMirror();
  }

  function newChat(clear = true) {
    teardownPeer();
    if (clear) els.messages.innerHTML = '';
    setMode('searching');
    connectSocket();
    if (socket.connected) socket.emit('join', { adult: true, filter: els.filter.value });
  }

  function stopChat() {
    teardownPeer();
    socket.emit('stop');
    sys(mode === 'searching' ? 'Stopped looking.' : 'You have disconnected.');
    setMode('ended');
  }

  // Classic flow: Stop → Really? → (ends) → New
  function onAction() {
    if (!active) return;
    if (mode === 'ended') return newChat(true);
    if (mode === 'searching') return stopChat();
    if (!confirmStop) {
      confirmStop = true;
      els.actionLabel.textContent = 'Really?';
      els.action.classList.add('really');
      clearTimeout(onAction.t);
      onAction.t = setTimeout(() => { if (mode === 'connected') setMode('connected'); }, 3000);
      return;
    }
    stopChat();
  }

  function skip() {
    if (!active || mode === 'ended') return newChat(true);
    newChat(true);
  }

  function report() {
    if (mode !== 'connected') return;
    if (!confirm("Report this person for breaking the rules? You'll be moved to someone new.")) return;
    teardownPeer();
    els.messages.innerHTML = '';
    setMode('searching');
    socket.emit('report');
  }

  function sendMsg() {
    const text = els.input.value.trim();
    if (!text || mode !== 'connected') return;
    socket.emit('chat', text);
    line('me', 'You', text);
    els.input.value = '';
  }

  function toggleTrack(kind, btn) {
    if (!stream) return;
    const tracks = kind === 'audio' ? stream.getAudioTracks() : stream.getVideoTracks();
    const on = !tracks[0]?.enabled;
    tracks.forEach((t) => { t.enabled = on; });
    btn.classList.toggle('off', !on);
  }

  /* ---------------- events ---------------- */
  els.gateYes.addEventListener('click', () => {
    session.set('shexvdi.adult', '1');
    Snd.unlock();
    els.gate.hidden = true;
    start();
  });
  els.gateNo.addEventListener('click', () => {
    els.gateMsg.hidden = false;
    els.gateYes.disabled = true;
    els.gateNo.disabled = true;
  });
  els.retryCam.addEventListener('click', start);
  els.nocamSkip.addEventListener('click', skip);
  els.flip.addEventListener('click', flipCamera);
  els.mirror.addEventListener('click', () => {
    if (facing !== 'user') return toast('Mirroring only applies to the front camera.');
    mirrored = !mirrored;
    store.set('shexvdi.mirror', mirrored ? '1' : '0');
    applyMirror();
  });
  const syncSoundBtn = () => {
    els.sound.classList.toggle('muted', Snd.muted);
    els.sound.title = Snd.muted ? 'Sound off' : 'Sound on';
  };
  els.sound.addEventListener('click', () => { Snd.setMuted(!Snd.muted); Snd.unlock(); syncSoundBtn(); if (!Snd.muted) Snd.message(); });
  syncSoundBtn();
  const savedFilter = store.get('shexvdi.filter');
  if (savedFilter && els.filter.has(savedFilter)) els.filter.value = savedFilter;
  els.filter.onChange(() => {
    store.set('shexvdi.filter', els.filter.value);
    if (active && mode === 'searching') newChat(true);
    else if (active && mode === 'connected') toast('Applies from your next chat.');
  });
  els.action.addEventListener('click', onAction);
  els.report.addEventListener('click', report);
  els.mic.addEventListener('click', () => toggleTrack('audio', els.mic));
  els.cam.addEventListener('click', () => toggleTrack('video', els.cam));

  els.form.addEventListener('submit', (e) => { e.preventDefault(); sendMsg(); });
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMsg(); }
  });
  els.input.addEventListener('input', () => { if (mode === 'connected') socket.emit('typing'); });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && active) {
      e.preventDefault();
      if (!els.nocam.hidden && mode === 'connected') skip();
      else onAction();
    }
  });
  window.addEventListener('beforeunload', () => { if (socket) socket.emit('stop'); });

  /* ---------------- video watchers ---------------- */
  // 1) "Stranger has no camera": remote picture is (nearly) black for 5 seconds.
  const watch = (() => {
    const c = document.createElement('canvas');
    c.width = 32; c.height = 18;
    const g = c.getContext('2d', { willReadFrequently: true });
    let dark = 0;
    setInterval(() => {
      if (mode !== 'connected' || !els.status.hidden) { dark = 0; return; }
      const v = els.remote;
      if (v.readyState < 2 || !v.videoWidth) { dark += 1; } else {
        try {
          g.drawImage(v, 0, 0, c.width, c.height);
          const d = g.getImageData(0, 0, c.width, c.height).data;
          let sum = 0, sq = 0;
          const n = d.length / 4;
          for (let i = 0; i < d.length; i += 4) {
            const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
            sum += y; sq += y * y;
          }
          const mean = sum / n;
          const sd = Math.sqrt(Math.max(0, sq / n - mean * mean));
          dark = mean < 16 && sd < 8 ? dark + 1 : 0;
        } catch { dark = 0; }
      }
      els.nocam.hidden = dark < 5;
    }, 1000);
    return { reset() { dark = 0; els.nocam.hidden = true; } };
  })();

  // 2) Nudity check: runs entirely in this browser, nothing is uploaded.
  const Guard = (() => {
    let model = null;
    let loading = false;
    let strikes = 0;
    let busy = false;
    function loadScript(src) {
      return new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = src; s.onload = res; s.onerror = rej;
        document.head.appendChild(s);
      });
    }
    async function load() {
      if (model || loading) return;
      loading = true;
      try {
        await loadScript('/vendor/nsfwjs.min.js');
        model = await window.nsfwjs.load('/models/nsfw/', { size: 224 });
      } catch (e) {
        console.warn('nudity check unavailable', e);
      } finally { loading = false; }
    }
    async function check() {
      if (!model || busy || mode !== 'connected' || !els.status.hidden || !els.nocam.hidden) { if (mode !== 'connected') strikes = 0; return; }
      const v = els.remote;
      if (v.readyState < 2 || !v.videoWidth) return;
      busy = true;
      const id = matchId;
      try {
        const preds = await model.classify(v, 5);
        if (id !== matchId) return;
        const p = Object.fromEntries(preds.map((x) => [x.className, x.probability]));
        const score = (p.Porn || 0) + (p.Hentai || 0);
        if (score > 0.8) {
          strikes += 1;
          v.classList.add('blurred');
          if (strikes >= 2 || score > 0.95) {
            strikes = 0;
            els.nsfw.hidden = false;
            teardownPeer();
            els.messages.innerHTML = '';
            setMode('searching');
            socket.emit('nsfw-flag');
          }
        } else {
          strikes = 0;
          v.classList.remove('blurred');
        }
      } catch { /* ignore a bad frame */ } finally { busy = false; }
    }
    setInterval(check, 2000);
    return { load };
  })();

  setMode('ended');
  els.action.disabled = true;
  els.status.classList.add('idle');
  els.statusText.textContent = 'Welcome to Shexvdi';
  connectSocket(); // live online counter
  if (session.get('shexvdi.adult') === '1') { els.gate.hidden = true; start(); }
  else els.gateYes.focus();
})();
