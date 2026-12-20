(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  const els = {
    landing: $('landing'), chat: $('chat'), online: $('online-count'),
    tags: $('tags'), tagInput: $('tag-input'), adult: $('adult'), start: $('start'), landingError: $('landing-error'),
    remote: $('remote'), local: $('local'), status: $('status'), statusText: $('status-text'), common: $('common'),
    mic: $('btn-mic'), cam: $('btn-cam'), next: $('btn-next'), report: $('btn-report'), stop: $('btn-stop'),
    messages: $('messages'), typing: $('typing'), form: $('chat-form'), input: $('chat-input'), send: $('send'), toast: $('toast'),
  };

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
  let active = false;
  let interests = [];
  let typingTimer = null;

  try { interests = JSON.parse(store.get('shexvdi.interests') || '[]').slice(0, 8); } catch { interests = []; }
  if (store.get('shexvdi.adult') === '1') els.adult.checked = true;

  /* ---------------- helpers ---------------- */
  function toast(text, ms = 2600) {
    els.toast.textContent = text;
    els.toast.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => els.toast.classList.remove('show'), ms);
  }

  function sys(text) { addMsg(text, 'sys'); }
  function addMsg(text, who) {
    const d = document.createElement('div');
    d.className = `msg ${who}`;
    d.textContent = text;
    els.messages.appendChild(d);
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function setSearching(text = 'Looking for someone…') {
    els.status.hidden = false;
    els.statusText.textContent = text;
    els.common.hidden = true;
    els.report.disabled = true;
    els.input.disabled = true;
    els.send.disabled = true;
    els.typing.hidden = true;
  }

  function setConnected(common) {
    els.report.disabled = false;
    els.input.disabled = false;
    els.send.disabled = false;
    if (common) {
      els.common.textContent = `You both like: ${common}`;
      els.common.hidden = false;
    }
  }

  function renderTags() {
    els.tags.querySelectorAll('.tag').forEach((t) => t.remove());
    interests.forEach((t, i) => {
      const s = document.createElement('span');
      s.className = 'tag';
      s.textContent = t;
      const x = document.createElement('button');
      x.type = 'button';
      x.setAttribute('aria-label', `Remove ${t}`);
      x.textContent = '×';
      x.onclick = () => { interests.splice(i, 1); saveTags(); renderTags(); };
      s.appendChild(x);
      els.tags.insertBefore(s, els.tagInput);
    });
  }
  function saveTags() { store.set('shexvdi.interests', JSON.stringify(interests)); }

  /* ---------------- socket ---------------- */
  function connectSocket() {
    if (socket) return;
    socket = io({ transports: ['websocket', 'polling'] });

    socket.on('online', (n) => { els.online.textContent = n; });
    socket.on('waiting', () => setSearching());
    socket.on('matched', onMatched);
    socket.on('signal', onSignal);
    socket.on('partner-left', () => {
      teardownPeer();
      sys('Stranger left.');
      if (active) { setSearching(); socket.emit('next'); }
    });
    socket.on('chat', (text) => { els.typing.hidden = true; addMsg(text, 'them'); });
    socket.on('typing', () => {
      els.typing.hidden = false;
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => { els.typing.hidden = true; }, 2500);
    });
    socket.on('reported', () => toast('Thanks — report sent. Finding someone new.'));
    socket.on('error-msg', (m) => { toast(m); els.landingError.textContent = m; });
    socket.on('banned', ({ until }) => {
      const when = new Date(until).toLocaleString();
      leave();
      els.landingError.textContent = `You've been temporarily banned after multiple reports. Try again after ${when}.`;
    });
    socket.on('disconnect', () => {
      if (active) { teardownPeer(); setSearching('Reconnecting…'); }
    });
    socket.on('connect', () => {
      if (active) socket.emit('join', { adult: true, interests });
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

  async function onMatched({ id, initiator, common }) {
    teardownPeer();
    matchId = id;
    els.messages.innerHTML = '';
    sys('You\'re now chatting with a stranger. Say hi! 👋');
    els.statusText.textContent = 'Connecting…';
    setConnected(common);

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
        sys('Couldn\'t connect video. Finding someone else…');
        next();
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
    // Signal may arrive before the peer connection exists (ICE fetch in flight).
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
    els.landingError.textContent = '';
    if (!els.adult.checked) return;
    store.set('shexvdi.adult', '1');
    els.start.disabled = true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (e) {
      els.start.disabled = false;
      els.landingError.textContent = 'Camera and microphone access is needed to video chat. Please allow it in your browser.';
      return;
    }
    els.local.srcObject = stream;
    active = true;
    els.landing.hidden = true;
    els.chat.hidden = false;
    els.messages.innerHTML = '';
    setSearching();
    connectSocket();
    if (socket.connected) socket.emit('join', { adult: true, interests });
    els.start.disabled = false;
  }

  function next() {
    if (!active) return;
    teardownPeer();
    els.messages.innerHTML = '';
    setSearching();
    socket.emit('next');
  }

  function leave() {
    active = false;
    teardownPeer();
    if (socket) socket.emit('stop');
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    els.local.srcObject = null;
    els.chat.hidden = true;
    els.landing.hidden = false;
    els.mic.classList.remove('off');
    els.cam.classList.remove('off');
    updateStart();
  }

  function report() {
    if (!matchId) return;
    if (!confirm('Report this person for breaking the rules? You\'ll be moved to someone new.')) return;
    teardownPeer();
    els.messages.innerHTML = '';
    setSearching();
    socket.emit('report');
  }

  function toggleTrack(kind, btn) {
    if (!stream) return;
    const tracks = kind === 'audio' ? stream.getAudioTracks() : stream.getVideoTracks();
    const on = !tracks[0]?.enabled;
    tracks.forEach((t) => { t.enabled = on; });
    btn.classList.toggle('off', !on);
  }

  function updateStart() { els.start.disabled = !els.adult.checked; }

  /* ---------------- events ---------------- */
  els.adult.addEventListener('change', updateStart);
  els.start.addEventListener('click', start);
  els.next.addEventListener('click', next);
  els.stop.addEventListener('click', leave);
  els.report.addEventListener('click', report);
  els.mic.addEventListener('click', () => toggleTrack('audio', els.mic));
  els.cam.addEventListener('click', () => toggleTrack('video', els.cam));

  els.tags.addEventListener('click', () => els.tagInput.focus());
  els.tagInput.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ',') && els.tagInput.value.trim()) {
      e.preventDefault();
      const v = els.tagInput.value.trim().toLowerCase().slice(0, 24);
      if (!interests.includes(v) && interests.length < 8) interests.push(v);
      els.tagInput.value = '';
      saveTags();
      renderTags();
    } else if (e.key === 'Backspace' && !els.tagInput.value && interests.length) {
      interests.pop();
      saveTags();
      renderTags();
    }
  });

  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.input.value.trim();
    if (!text || !matchId) return;
    socket.emit('chat', text);
    addMsg(text, 'me');
    els.input.value = '';
  });
  els.input.addEventListener('input', () => { if (matchId) socket.emit('typing'); });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && active) { e.preventDefault(); next(); }
  });
  window.addEventListener('beforeunload', () => { if (socket) socket.emit('stop'); });

  renderTags();
  updateStart();
  connectSocket(); // for the live "online" counter on the landing page
})();
