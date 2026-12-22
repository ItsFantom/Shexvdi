(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  const els = {
    online: $('online-count'), gate: $('gate'), gateVideo: $('gate-video'), gateText: $('gate-text'), gateNo: $('gate-no'),
    gateMsg: $('gate-msg'), gateGender: $('gate-gender'), modeSwitch: $('mode-switch'), install: $('btn-install'),
    retryCam: $('retry-cam'), useText: $('use-text'), sound: $('btn-sound'), flag: $('flag'),
    nocam: $('nocam'), nocamSkip: $('nocam-skip'), nsfw: $('nsfw'), flip: $('btn-flip'), mirror: $('btn-mirror'),
    fxBtn: $('btn-fx'), fxPanel: $('fx-panel'), fxSoft: $('fx-soft'), fxBlur: $('fx-blur'), fxNote: $('fx-note'),
    remote: $('remote'), local: $('local'), status: $('status'), statusText: $('status-text'),
    mic: $('btn-mic'), cam: $('btn-cam'), action: $('btn-next'), actionLabel: $('action-label'),
    report: $('btn-report'), reportText: $('btn-report-text'), ice: $('btn-ice'), reacts: $('reacts'),
    floatLog: $('float-log'), floatStranger: $('float-stranger'), floatYou: $('float-you'),
    plusBtn: $('btn-plus'), plusLabel: $('plus-label'), plus: $('plus'), plusClose: $('plus-close'), plusActive: $('plus-active'),
    plusUntil: $('plus-until'), plusCode: $('plus-code'), plusCopy: $('plus-copy'), plusPasses: $('plus-passes'),
    plusSoon: $('plus-soon'), plusPayNote: $('plus-pay-note'), plusBuyTitle: $('plus-buy-title'), plusMsg: $('plus-msg'),
    plusRedeemForm: $('plus-redeem-form'), plusRedeemInput: $('plus-redeem-input'), partnerPlus: $('partner-plus'),
    messages: $('messages'), typing: $('typing'), form: $('chat-form'), input: $('chat-input'), send: $('send'), toast: $('toast'),
  };

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  };
  const session = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } },
  };

  /* ---------------- state ---------------- */
  let socket = null;
  let cam = null; // raw camera + mic stream
  let pc = null;
  let matchId = null;
  let pending = [];
  let iceConfig = null;
  let active = false; // in the chat room
  let mode = 'ended'; // 'searching' | 'connected' | 'ended'
  const urlMode = new URLSearchParams(location.search).get('mode');
  let chatMode = ['video', 'text'].includes(urlMode) ? urlMode : (store.get('shexvdi.mode') === 'text' ? 'text' : 'video');
  let gender = ['m', 'f', 'x'].includes(store.get('shexvdi.gender')) ? store.get('shexvdi.gender') : 'x';
  let confirmStop = false;
  let typingTimer = null;
  let facing = 'user';
  let mirrored = store.get('shexvdi.mirror') !== '0';
  let plusCode = store.get('shexvdi.plus') || '';
  let plusUntil = 0;
  const isPlus = () => plusUntil > Date.now();
  const Snd = window.ShexSounds;

  /* ---------------- small helpers ---------------- */
  const regionNames = (() => { try { return new Intl.DisplayNames([navigator.language || 'en', 'en'], { type: 'region' }); } catch { return null; } })();
  const countryName = (cc) => (cc && regionNames ? regionNames.of(cc) : cc) || cc;
  const flagImg = (cc) => {
    const img = document.createElement('img');
    img.className = 'flag-img';
    img.src = `/flags/${cc.toLowerCase()}.svg`;
    img.alt = cc;
    return img;
  };
  const svgIcon = (cls, path) => () => {
    const sp = document.createElement('span');
    sp.className = cls;
    sp.innerHTML = `<svg viewBox="0 0 24 24"><path d="${path}"/></svg>`;
    return sp;
  };
  const globeIcon = svgIcon('globe', 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm6.93 6h-2.95a15.65 15.65 0 0 0-1.38-3.56A8.03 8.03 0 0 1 18.93 8zM12 4.04c.83 1.2 1.48 2.53 1.91 3.96h-3.82c.43-1.43 1.08-2.76 1.91-3.96zM4.26 14A8.2 8.2 0 0 1 4 12c0-.69.1-1.36.26-2h3.38a16.5 16.5 0 0 0 0 4H4.26zm.82 2h2.95c.32 1.25.78 2.45 1.38 3.56A7.99 7.99 0 0 1 5.08 16zm2.95-8H5.08a7.99 7.99 0 0 1 4.33-3.56A15.650 15.650 0 0 0 8.03 8zM12 19.96c-.83-1.2-1.48-2.53-1.91-3.96h3.82c-.43 1.43-1.08 2.76-1.910 3.96zM14.34 14H9.66a14.7 14.7 0 0 1 0-4h4.68a14.7 14.7 0 0 1 0 4zm.25 5.56c.6-1.11 1.06-2.31 1.38-3.56h2.95a8.03 8.03 0 0 1-4.33 3.56zM16.36 14a16.5 16.5 0 0 0 0-4h3.38c.16.64.26 1.31.26 2s-.1 1.36-.26 2h-3.38z');
  const everyoneIcon = svgIcon('gicon any', 'M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z');
  const maleIcon = svgIcon('gicon m', 'M9.5 11c1.93 0 3.5 1.57 3.5 3.5S11.43 18 9.5 18 6 16.43 6 14.5 7.57 11 9.5 11zm0-2C6.46 9 4 11.46 4 14.5S6.46 20 9.5 20s5.5-2.46 5.5-5.5c0-1.16-.36-2.23-.97-3.12L18 7.42V10h2V4h-6v2h2.58l-3.97 3.97C11.73 9.36 10.66 9 9.5 9z');
  const femaleIcon = svgIcon('gicon f', 'M12 4c2.76 0 5 2.24 5 5s-2.24 5-5 5-5-2.24-5-5 2.24-5 5-5zm0-2C8.13 2 5 5.13 5 9c0 3.52 2.61 6.43 6 6.92V18H9v2h2v2h2v-2h2v-2h-2v-2.08c3.39-.49 6-3.4 6-6.92 0-3.87-3.13-7-7-7z');

  function toast(text, ms = 2800) {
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
    if (text) p.appendChild(document.createTextNode(text));
    els.messages.appendChild(p);
    els.messages.scrollTop = els.messages.scrollHeight;
    return p;
  }
  const sys = (text) => line('sys', null, text);

  /* ---------------- dropdown with real images ---------------- */
  const Picker = (root, guard = () => true) => {
    const btn = root.querySelector('.picker-btn');
    const cur = root.querySelector('.picker-cur');
    const menu = root.querySelector('.picker-menu');
    const opts = new Map();
    const listeners = [];
    let value = null;
    const content = (o) => {
      const frag = document.createDocumentFragment();
      frag.appendChild(o.icon());
      const t = document.createElement('span');
      t.className = 'picker-text';
      t.textContent = o.label;
      frag.appendChild(t);
      return frag;
    };
    function render() {
      const o = opts.get(value);
      cur.innerHTML = '';
      if (o) cur.appendChild(content(o));
      menu.querySelectorAll('li').forEach((li) => {
        li.setAttribute('aria-selected', li.dataset.value === value);
        li.classList.toggle('locked', !guard(li.dataset.value, true));
      });
    }
    function close() { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = menu.hidden;
      document.querySelectorAll('.picker-menu').forEach((m) => { m.hidden = true; });
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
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
        li.setAttribute('role', 'option');
        li.dataset.value = v;
        li.appendChild(content(opts.get(v)));
        li.addEventListener('click', () => {
          close();
          if (v === value) return;
          if (!guard(v, false)) return;
          value = v;
          render();
          listeners.forEach((f) => f());
        });
        menu.appendChild(li);
        if (value === null) value = v;
        render();
      },
      onChange: (f) => listeners.push(f),
      refresh: render,
    };
  };

  // Non-"any" filter choices are Plus perks: show a lock and open the Plus window instead.
  const plusGuard = (v, quiet) => {
    if (v === 'any' || isPlus()) return true;
    if (!quiet) openPlus('filter');
    return false;
  };

  const countryPick = Picker($('filter'), plusGuard);
  countryPick.add('any', 'Anyone', globeIcon);
  countryPick.add('GE', 'Georgia only', () => flagImg('GE'));
  const wantPick = Picker($('want'), plusGuard);
  wantPick.add('any', 'Everyone', everyoneIcon);
  wantPick.add('f', 'Women', femaleIcon);
  wantPick.add('m', 'Men', maleIcon);
  {
    const c = store.get('shexvdi.filter');
    if (c && countryPick.has(c)) countryPick.value = c;
    const w = store.get('shexvdi.want');
    if (w && wantPick.has(w)) wantPick.value = w;
  }

  const prefs = () => ({ filter: countryPick.value, want: wantPick.value, gender, mode: chatMode, plusCode });

  /* ---------------- UI state ---------------- */
  function hideCovers() {
    els.nocam.hidden = true;
    els.flag.hidden = true;
    watch.reset();
  }

  function showFlag(cc) {
    els.flag.innerHTML = '';
    if (!cc) { els.flag.hidden = true; return; }
    els.flag.appendChild(flagImg(cc));
    els.flag.appendChild(document.createTextNode(countryName(cc)));
    els.flag.title = countryName(cc);
    els.flag.hidden = false;
  }

  function searchingText() {
    const where = countryPick.value !== 'any' ? ` in ${countryName(countryPick.value)}` : '';
    const who = { any: 'someone', m: 'a man', f: 'a woman' }[wantPick.value];
    return `Looking for ${who}${where}…`;
  }

  function setMode(next) {
    mode = next;
    confirmStop = false;
    els.action.classList.remove('really', 'new');
    els.action.disabled = false;
    const chatting = mode === 'connected';
    els.input.disabled = !chatting;
    els.send.disabled = !chatting;
    els.report.disabled = !chatting;
    els.reportText.disabled = !chatting;
    els.ice.disabled = !chatting;
    els.reacts.querySelectorAll('button').forEach((b) => { b.disabled = !chatting; });
    els.typing.hidden = true;
    els.messages.querySelector('.searching')?.remove();

    if (mode === 'searching') {
      els.actionLabel.textContent = 'Stop';
      els.status.hidden = false;
      els.status.classList.remove('idle');
      els.statusText.textContent = searchingText();
      hideCovers();
      if (chatMode === 'text') {
        const p = sys(searchingText());
        p.classList.add('searching');
        p.prepend(Object.assign(document.createElement('span'), { className: 'mini-spin' }));
      }
    } else if (mode === 'connected') {
      els.actionLabel.textContent = 'Stop';
      els.statusText.textContent = 'Connecting video…';
      if (chatMode === 'text') els.status.hidden = true;
      if (matchMedia('(pointer:fine)').matches) els.input.focus();
    } else {
      els.actionLabel.textContent = 'New';
      els.action.classList.add('new');
      els.status.hidden = false;
      els.status.classList.add('idle');
      els.statusText.textContent = 'Press New to meet someone';
    }
  }

  function renderModeSwitch() {
    els.modeSwitch.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === chatMode)));
    document.body.classList.toggle('text-mode', chatMode === 'text');
  }

  /* ---------------- socket ---------------- */
  function connectSocket() {
    if (socket) return;
    socket = io({ transports: ['websocket', 'polling'] });

    socket.on('online', (n) => { els.online.textContent = n; });
    socket.on('hello', ({ country }) => {
      if (country && !countryPick.has(country)) {
        countryPick.add(country, `${countryName(country)} only`, () => flagImg(country));
        if (store.get('shexvdi.filter') === country) countryPick.value = country;
      }
    });
    socket.on('waiting', () => { if (active && mode === 'connected') setMode('searching'); });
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
    socket.on('ice', ({ q, by }) => {
      const p = line('ice', null, null);
      const k = document.createElement('span');
      k.className = 'ice-who';
      k.textContent = by === 'you' ? '🎲 You asked' : '🎲 Stranger asked';
      const qq = document.createElement('span');
      qq.className = 'ice-q';
      qq.textContent = q;
      p.append(k, qq);
      if (by !== 'you') Snd.message();
    });
    socket.on('react', (e) => floatEmoji(chatMode === 'text' ? els.floatLog : els.floatStranger, e));
    socket.on('typing', () => {
      els.typing.hidden = false;
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => { els.typing.hidden = true; }, 2500);
    });
    socket.on('reported', ({ kind } = {}) => toast(kind === 'auto'
      ? 'Inappropriate content was hidden and reported. Finding someone new.'
      : 'Thanks — report sent. Finding someone new.'));
    socket.on('error-msg', (m) => toast(m));
    socket.on('plus-status', ({ active, until }) => setPlus(active ? until : 0));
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
      if (active && mode === 'searching') socket.emit('join', { adult: true, ...prefs() });
    });
  }

  /* ---------------- camera effects (soft skin / background blur) ---------------- */
  const Effects = (() => {
    const src = document.createElement('video');
    src.muted = true;
    src.playsInline = true;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    let outTrack = null;
    let soft = false;
    let blur = false;
    let running = false;
    let seg = null;
    let segLoading = null;
    let mask = null;
    let segBusy = false;
    const changeListeners = [];

    function loadSegmenter() {
      if (seg) return Promise.resolve(seg);
      if (segLoading) return segLoading;
      segLoading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '/vendor/selfie/selfie_segmentation.js';
        s.onload = async () => {
          try {
            const m = new window.SelfieSegmentation({ locateFile: (f) => `/vendor/selfie/${f}` });
            m.setOptions({ modelSelection: 1, selfieMode: false });
            m.onResults((r) => { mask = r.segmentationMask; });
            await m.initialize();
            seg = m;
            resolve(m);
          } catch (e) { reject(e); }
        };
        s.onerror = reject;
        document.head.appendChild(s);
      });
      segLoading.catch(() => { segLoading = null; });
      return segLoading;
    }

    function frame() {
      if (!running) return;
      const vw = src.videoWidth;
      const vh = src.videoHeight;
      if (vw && vh) {
        const scale = Math.min(1, 640 / vw);
        const w = Math.round(vw * scale);
        const h = Math.round(vh * scale);
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        const softFilter = 'brightness(1.06) contrast(0.95) saturate(1.08)';
        ctx.save();
        ctx.clearRect(0, 0, w, h);
        if (blur && mask) {
          ctx.filter = 'blur(3px)';
          ctx.drawImage(mask, 0, 0, w, h); // person area becomes opaque
          ctx.filter = soft ? softFilter : 'none';
          ctx.globalCompositeOperation = 'source-in';
          ctx.drawImage(src, 0, 0, w, h);
          ctx.globalCompositeOperation = 'destination-over';
          ctx.filter = 'blur(14px)';
          ctx.drawImage(src, -20, -20, w + 40, h + 40);
        } else {
          ctx.filter = soft ? softFilter : 'none';
          ctx.drawImage(src, 0, 0, w, h);
        }
        ctx.restore();
        if (soft) {
          // gentle glow: a blurred copy on top smooths skin without hiding detail
          ctx.save();
          ctx.globalAlpha = 0.32;
          ctx.filter = 'blur(2.5px) brightness(1.08)';
          ctx.drawImage(canvas, 0, 0);
          ctx.restore();
        }
        if (blur && seg && !segBusy) {
          segBusy = true;
          seg.send({ image: src }).catch(() => {}).finally(() => { segBusy = false; });
        }
      }
      if (src.requestVideoFrameCallback) src.requestVideoFrameCallback(frame);
      else requestAnimationFrame(frame);
    }

    function start() {
      if (running) return;
      running = true;
      outTrack = canvas.captureStream(30).getVideoTracks()[0];
      frame();
    }
    function stop() {
      running = false;
      if (outTrack) { outTrack.stop(); outTrack = null; }
      mask = null;
    }
    function emit() { changeListeners.forEach((f) => f()); }

    async function set(next) {
      soft = !!next.soft;
      const wantBlur = !!next.blur;
      if (wantBlur && !seg) {
        els.fxNote.hidden = false;
        els.fxNote.textContent = 'Loading background blur…';
        try { await loadSegmenter(); } catch (e) {
          console.warn(e);
          els.fxNote.textContent = "Background blur isn't supported on this device.";
          els.fxBlur.checked = false;
          blur = false;
          if (!soft && running) { stop(); emit(); }
          return;
        }
        els.fxNote.hidden = true;
      }
      blur = wantBlur;
      const on = soft || blur;
      if (on && !running) { start(); emit(); }
      else if (!on && running) { stop(); emit(); }
    }

    return {
      setSource(stream) {
        src.srcObject = stream ? new MediaStream(stream.getVideoTracks()) : null;
        if (stream) src.play().catch(() => {});
      },
      outputTrack() { return running ? outTrack : cam?.getVideoTracks()[0] || null; },
      set,
      off() { stop(); soft = false; blur = false; els.fxSoft.checked = false; els.fxBlur.checked = false; els.fxBtn.classList.remove('active'); },
      onChange: (f) => changeListeners.push(f),
    };
  })();

  function refreshLocalPreview() {
    const t = Effects.outputTrack();
    els.local.srcObject = t ? new MediaStream([t]) : null;
    applyMirror();
  }

  async function swapOutgoingVideo() {
    refreshLocalPreview();
    const t = Effects.outputTrack();
    const sender = pc?.getSenders().find((x) => x.track && x.track.kind === 'video');
    if (sender && t) await sender.replaceTrack(t).catch(() => {});
  }
  Effects.onChange(swapOutgoingVideo);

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

  async function onMatched({ id, initiator, country, mode: matchMode, plus: partnerIsPlus }) {
    els.partnerPlus.hidden = !partnerIsPlus;
    if (!active) return;
    teardownPeer();
    matchId = id;
    els.messages.innerHTML = '';
    els.nsfw.hidden = true;
    els.remote.classList.remove('blurred');
    const kind = matchMode === 'text' ? 'text chatting' : 'chatting';
    if (country) {
      const p = sys(`You're now ${kind} with a random stranger from `);
      const em = document.createElement('em');
      em.appendChild(flagImg(country));
      em.appendChild(document.createTextNode(countryName(country)));
      p.appendChild(em);
      p.appendChild(document.createTextNode('. Say hi!'));
    } else {
      sys(`You're now ${kind} with a random stranger. Say hi!`);
    }
    setMode('connected');
    showFlag(country);
    Snd.match();
    if (matchMode === 'text' || chatMode === 'text' || !cam) return;

    const cfg = await getIce();
    if (matchId !== id) return;
    pc = new RTCPeerConnection(cfg);
    const out = new MediaStream();
    cam.getAudioTracks().forEach((t) => out.addTrack(t));
    const v = Effects.outputTrack();
    if (v) out.addTrack(v);
    out.getTracks().forEach((t) => pc.addTrack(t, out));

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

  /* ---------------- camera ---------------- */
  async function openCamera() {
    facing = 'user';
    cam = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    Effects.setSource(cam);
    refreshLocalPreview();
    els.mic.classList.remove('off');
    els.cam.classList.remove('off');
    navigator.mediaDevices.enumerateDevices?.().then((ds) => {
      els.flip.hidden = ds.filter((d) => d.kind === 'videoinput').length < 2;
    }).catch(() => {});
  }

  function closeCamera() {
    Effects.off();
    Effects.setSource(null);
    if (cam) { cam.getTracks().forEach((t) => t.stop()); cam = null; }
    els.local.srcObject = null;
    els.fxPanel.hidden = true;
  }

  function applyMirror() {
    const on = facing === 'user' && mirrored;
    els.local.classList.toggle('mirrored', on);
    els.mirror.classList.toggle('active', on);
  }

  async function flipCamera() {
    if (!cam) return;
    const next = facing === 'user' ? 'environment' : 'user';
    let fresh;
    try {
      fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: next }, width: { ideal: 1280 }, height: { ideal: 720 } } });
    } catch {
      try { fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: next } }); } catch { return toast("Couldn't switch camera."); }
    }
    const newTrack = fresh.getVideoTracks()[0];
    const old = cam.getVideoTracks()[0];
    if (old) { newTrack.enabled = old.enabled; cam.removeTrack(old); old.stop(); }
    cam.addTrack(newTrack);
    facing = next;
    Effects.setSource(cam);
    await swapOutgoingVideo();
  }

  /* ---------------- actions ---------------- */
  async function start() {
    els.retryCam.hidden = true;
    els.useText.hidden = true;
    renderModeSwitch();
    if (chatMode === 'video') {
      els.statusText.textContent = 'Waiting for camera…';
      try {
        await openCamera();
      } catch {
        els.status.hidden = false;
        els.status.classList.add('idle');
        els.statusText.textContent = 'Shexvdi needs your camera and microphone.';
        els.retryCam.hidden = false;
        els.useText.hidden = false;
        sys('Allow camera and microphone access in your browser, or switch to text chat.');
        return;
      }
      Guard.load();
    }
    active = true;
    newChat(true);
  }

  function newChat(clear = true) {
    teardownPeer();
    if (clear) els.messages.innerHTML = '';
    setMode('searching');
    connectSocket();
    if (socket.connected) socket.emit('join', { adult: true, ...prefs() });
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

  function skip() { newChat(true); }

  async function setChatMode(next) {
    if (next === chatMode) return;
    chatMode = next;
    store.set('shexvdi.mode', next);
    renderModeSwitch();
    if (session.get('shexvdi.adult') !== '1') return; // pop-up still open; applies on enter
    teardownPeer();
    if (socket) socket.emit('stop');
    if (next === 'text') {
      closeCamera();
      active = true;
      newChat(true);
    } else {
      active = false;
      els.messages.innerHTML = '';
      await start();
    }
  }

  function report() {
    if (mode !== 'connected') return;
    if (!confirm("Report this person for breaking the rules? You'll be moved to someone new.")) return;
    teardownPeer();
    els.messages.innerHTML = '';
    setMode('searching');
    socket.emit('report');
  }

  const BLOCKED = {
    link: "Not sent — links aren't allowed.",
    phone: "Not sent — phone numbers aren't allowed.",
    contact: "Not sent — sharing social media or contacts isn't allowed.",
    ad: 'Not sent — this looks like a copy-pasted ad.',
    muted: "You're muted for 10 minutes for sending spam.",
    slow: 'Not sent — slow down a little.',
  };

  function sendMsg() {
    const text = els.input.value.trim();
    if (!text || mode !== 'connected') return;
    const p = line('me', 'You', text);
    els.input.value = '';
    socket.emit('chat', text, (res) => {
      if (!res || res.ok || !BLOCKED[res.reason]) return;
      p.classList.add('blocked');
      const note = document.createElement('span');
      note.className = 'blocked-note';
      note.textContent = BLOCKED[res.reason];
      p.appendChild(note);
      els.messages.scrollTop = els.messages.scrollHeight;
    });
  }

  function floatEmoji(layer, e) {
    if (!layer) return;
    const n = document.createElement('span');
    n.className = 'floaty';
    n.textContent = e;
    n.style.left = `${15 + Math.random() * 70}%`;
    n.style.setProperty('--drift', `${Math.round(Math.random() * 60 - 30)}px`);
    n.style.setProperty('--rot', `${Math.round(Math.random() * 40 - 20)}deg`);
    layer.appendChild(n);
    n.addEventListener('animationend', () => n.remove());
  }

  function react(e) {
    if (mode !== 'connected') return;
    socket.emit('react', e);
    floatEmoji(chatMode === 'text' ? els.floatLog : els.floatYou, e);
  }

  function toggleTrack(kind, btn) {
    if (!cam) return;
    const tracks = kind === 'audio' ? cam.getAudioTracks() : cam.getVideoTracks();
    const on = !tracks[0]?.enabled;
    tracks.forEach((t) => { t.enabled = on; });
    btn.classList.toggle('off', !on);
  }

  /* ---------------- video watchers ---------------- */
  // 1) "Stranger has no camera": remote picture is (nearly) black for 5 seconds.
  const watch = (() => {
    const c = document.createElement('canvas');
    c.width = 32; c.height = 18;
    const g = c.getContext('2d', { willReadFrequently: true });
    let dark = 0;
    setInterval(() => {
      if (chatMode !== 'video' || mode !== 'connected' || !els.status.hidden) { dark = 0; return; }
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
      if (!model || busy || chatMode !== 'video' || mode !== 'connected' || !els.status.hidden || !els.nocam.hidden) {
        if (mode !== 'connected') strikes = 0;
        return;
      }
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

  /* ---------------- Shexvdi Plus ---------------- */
  let passes = null;
  const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const daysLeft = (t) => Math.max(1, Math.ceil((t - Date.now()) / 864e5));

  function setPlus(until) {
    plusUntil = until || 0;
    const on = isPlus();
    els.plusBtn.classList.toggle('on', on);
    els.plusLabel.textContent = on ? `Plus · ${daysLeft(plusUntil)}d` : 'Get Plus';
    els.plusActive.hidden = !on;
    if (on) {
      els.plusUntil.textContent = fmtDate(plusUntil);
      els.plusCode.textContent = plusCode;
      els.plusBuyTitle.textContent = 'Add more time';
    } else {
      els.plusBuyTitle.textContent = 'Choose a pass — pay once, no subscription';
      let changed = false;
      if (countryPick.value !== 'any') { countryPick.value = 'any'; changed = true; }
      if (wantPick.value !== 'any') { wantPick.value = 'any'; changed = true; }
      if (changed) { store.set('shexvdi.filter', 'any'); store.set('shexvdi.want', 'any'); }
    }
    countryPick.refresh();
    wantPick.refresh();
  }

  function plusMsg(text, ok = false) {
    els.plusMsg.hidden = !text;
    els.plusMsg.textContent = text || '';
    els.plusMsg.classList.toggle('ok', ok);
  }

  async function loadPasses() {
    if (passes) return passes;
    try { passes = await (await fetch('/api/plus/passes')).json(); } catch { passes = { payments: false, passes: [] }; }
    els.plusPasses.innerHTML = '';
    const names = { day: '1 day', week: '7 days', month: '30 days' };
    for (const p of passes.passes) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `pass${p.id === 'week' ? ' best' : ''}`;
      b.disabled = !passes.payments;
      const perDay = p.days > 1 ? `<small>${(p.price / p.days).toFixed(2)} ₾ / day</small>` : '<small>try it out</small>';
      b.innerHTML = `${p.id === 'week' ? '<span class="pop">Popular</span>' : ''}<strong>${names[p.id] || `${p.days} days`}</strong><span class="price">${p.price} ₾</span>${perDay}`;
      b.addEventListener('click', () => buy(p.id, b));
      els.plusPasses.appendChild(b);
    }
    els.plusSoon.hidden = passes.payments;
    els.plusPayNote.hidden = !passes.payments;
    return passes;
  }

  function openPlus(reason) {
    plusMsg(reason === 'filter' && !isPlus() ? 'Choosing who you meet is a Plus feature.' : '');
    els.plus.hidden = false;
    loadPasses();
  }
  function closePlus() { els.plus.hidden = true; }

  async function buy(passId, btn) {
    btn.disabled = true;
    plusMsg('Opening secure payment…', true);
    try {
      const r = await fetch('/api/plus/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pass: passId, code: plusCode }),
      });
      const j = await r.json();
      if (!r.ok || !j.url) throw new Error(j.error || 'failed');
      store.set('shexvdi.pendingOrder', j.order);
      location.href = j.url;
    } catch (e) {
      btn.disabled = false;
      plusMsg(e.message === 'payments-not-ready' ? 'Payments are coming very soon.' : "Couldn't open payment. Please try again.");
    }
  }

  async function activateCode(code) {
    const r = await fetch('/api/plus/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    const j = await r.json().catch(() => ({}));
    if (j.active) {
      plusCode = j.code;
      store.set('shexvdi.plus', plusCode);
      setPlus(j.until);
      if (socket && socket.connected && active && mode === 'searching') socket.emit('next', { ...prefs() });
      return true;
    }
    return false;
  }

  // Returning from Keepz: confirm the payment, then switch Plus on.
  async function handlePaymentReturn() {
    const q = new URLSearchParams(location.search);
    const state = q.get('plus');
    const order = q.get('order') || store.get('shexvdi.pendingOrder');
    if (!state || !order) return;
    history.replaceState(null, '', location.pathname);
    openPlus();
    if (state === 'failed') { plusMsg("The payment didn't go through. You weren't charged — try again."); return; }
    plusMsg('Confirming your payment…', true);
    for (let i = 0; i < 45; i++) {
      try {
        const j = await (await fetch(`/api/plus/order/${encodeURIComponent(order)}`)).json();
        if (j.status === 'paid') {
          plusCode = j.code;
          store.set('shexvdi.plus', plusCode);
          store.set('shexvdi.pendingOrder', '');
          setPlus(j.until);
          plusMsg('🎉 Plus is on! Save your code to use Plus on your other devices.', true);
          Snd.match();
          return;
        }
        if (j.status === 'failed') { plusMsg("The payment didn't go through. You weren't charged — try again."); return; }
      } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 2000));
    }
    plusMsg("We haven't received the payment confirmation yet. If you paid, Plus will switch on automatically — refresh in a minute.");
  }

  els.plusBtn.addEventListener('click', () => openPlus());
  els.plusClose.addEventListener('click', closePlus);
  els.plus.addEventListener('click', (e) => { if (e.target === els.plus) closePlus(); });
  els.plusCopy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(plusCode); toast('Plus code copied.'); } catch { toast(plusCode, 5000); }
  });
  els.plusRedeemForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = els.plusRedeemInput.value.trim();
    if (!code) return;
    plusMsg('Checking…', true);
    if (await activateCode(code)) { plusMsg('✦ Plus is on!', true); els.plusRedeemInput.value = ''; }
    else plusMsg("That code isn't valid or has run out.");
  });
  if (plusCode) activateCode(plusCode).then((ok) => { if (!ok) setPlus(0); }).catch(() => setPlus(0));
  else setPlus(0);
  handlePaymentReturn();

  /* ---------------- install as app ---------------- */
  let installPrompt = null;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    els.install.hidden = false;
  });
  window.addEventListener('appinstalled', () => { els.install.hidden = true; toast('Shexvdi installed — find it on your home screen.'); });
  if (isIOS && !standalone) els.install.hidden = false;
  els.install.addEventListener('click', async () => {
    if (installPrompt) {
      installPrompt.prompt();
      await installPrompt.userChoice.catch(() => {});
      installPrompt = null;
      els.install.hidden = true;
    } else if (isIOS) {
      toast('To install: tap the Share button, then "Add to Home Screen".', 5000);
    }
  });

  /* ---------------- events ---------------- */
  function renderGateGender() {
    els.gateGender.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.v === gender)));
  }
  els.gateGender.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    gender = b.dataset.v;
    store.set('shexvdi.gender', gender);
    renderGateGender();
  });
  const enter = (m) => {
    session.set('shexvdi.adult', '1');
    chatMode = m;
    store.set('shexvdi.mode', m);
    Snd.unlock();
    els.gate.hidden = true;
    start();
  };
  els.gateVideo.addEventListener('click', () => enter('video'));
  els.gateText.addEventListener('click', () => enter('text'));
  els.gateNo.addEventListener('click', () => {
    els.gateMsg.hidden = false;
    els.gateVideo.disabled = true;
    els.gateText.disabled = true;
    els.gateNo.disabled = true;
  });

  els.modeSwitch.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b) setChatMode(b.dataset.mode);
  });
  els.retryCam.addEventListener('click', start);
  els.useText.addEventListener('click', () => setChatMode('text'));
  els.nocamSkip.addEventListener('click', skip);
  els.flip.addEventListener('click', flipCamera);
  els.mirror.addEventListener('click', () => {
    if (facing !== 'user') return toast('Mirroring only applies to the front camera.');
    mirrored = !mirrored;
    store.set('shexvdi.mirror', mirrored ? '1' : '0');
    applyMirror();
  });
  els.fxBtn.addEventListener('click', (e) => { e.stopPropagation(); els.fxPanel.hidden = !els.fxPanel.hidden; });
  document.addEventListener('click', (e) => { if (!els.fxPanel.contains(e.target) && !els.fxBtn.contains(e.target)) els.fxPanel.hidden = true; });
  const applyFx = () => {
    els.fxBtn.classList.toggle('active', els.fxSoft.checked || els.fxBlur.checked);
    Effects.set({ soft: els.fxSoft.checked, blur: els.fxBlur.checked });
  };
  els.fxSoft.addEventListener('change', applyFx);
  els.fxBlur.addEventListener('change', applyFx);

  const syncSoundBtn = () => {
    els.sound.classList.toggle('muted', Snd.muted);
    els.sound.title = Snd.muted ? 'Sound off' : 'Sound on';
  };
  els.sound.addEventListener('click', () => { Snd.setMuted(!Snd.muted); Snd.unlock(); syncSoundBtn(); if (!Snd.muted) Snd.message(); });
  syncSoundBtn();

  const onFilterChange = () => {
    store.set('shexvdi.filter', countryPick.value);
    store.set('shexvdi.want', wantPick.value);
    if (active && mode === 'searching') newChat(true);
    else if (active && mode === 'connected') toast('Applies from your next chat.');
  };
  countryPick.onChange(onFilterChange);
  wantPick.onChange(onFilterChange);

  els.action.addEventListener('click', onAction);
  els.ice.addEventListener('click', () => { if (mode === 'connected') socket.emit('ice'); });
  els.reacts.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-e]');
    if (b) react(b.dataset.e);
  });
  els.report.addEventListener('click', report);
  els.reportText.addEventListener('click', report);
  els.mic.addEventListener('click', () => toggleTrack('audio', els.mic));
  els.cam.addEventListener('click', () => toggleTrack('video', els.cam));

  els.form.addEventListener('submit', (e) => { e.preventDefault(); sendMsg(); });
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMsg(); }
  });
  els.input.addEventListener('input', () => { if (mode === 'connected') socket.emit('typing'); });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.plus.hidden) { closePlus(); return; }
    if (e.key === 'Escape' && active) {
      e.preventDefault();
      if (!els.nocam.hidden && mode === 'connected') skip();
      else onAction();
    }
  });
  window.addEventListener('beforeunload', () => { if (socket) socket.emit('stop'); });

  /* ---------------- boot ---------------- */
  renderGateGender();
  renderModeSwitch();
  setMode('ended');
  els.action.disabled = true;
  els.status.classList.add('idle');
  els.statusText.textContent = 'Welcome to Shexvdi';
  connectSocket(); // live online counter
  if (session.get('shexvdi.adult') === '1') { els.gate.hidden = true; start(); }
  else els.gateVideo.focus();
})();
