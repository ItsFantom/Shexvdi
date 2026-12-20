(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  const els = {
    landing: $('landing'), chat: $('chat'), online: $('online-count'), online2: $('online-count-2'),
    tags: $('tags'), tagInput: $('tag-input'), adult: $('adult'), start: $('start'), landingError: $('landing-error'),
    remote: $('remote'), local: $('local'), status: $('status'), statusText: $('status-text'),
    mic: $('btn-mic'), cam: $('btn-cam'), action: $('btn-next'), actionLabel: $('action-label'), report: $('btn-report'), home: $('home'),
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
  let active = false; // in the chat room
  let mode = 'ended'; // 'searching' | 'connected' | 'ended'
  let confirmStop = false;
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
      els.statusText.textContent = 'Looking for someone…';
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

    socket.on('online', (n) => { els.online.textContent = n; els.online2.textContent = n; });
    socket.on('waiting', () => { if (active && mode !== 'ended') setMode('searching'); });
    socket.on('matched', onMatched);
    socket.on('signal', onSignal);
    socket.on('partner-left', () => {
      teardownPeer();
      if (!active) return;
      sys('Stranger has disconnected.');
      setMode('ended');
    });
    socket.on('chat', (text) => { els.typing.hidden = true; line('them', 'Stranger', text); });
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
      if (active && mode !== 'ended') {
        teardownPeer();
        sys('Connection lost. Reconnecting…');
        setMode('searching');
      }
    });
    socket.on('connect', () => {
      if (active && mode === 'searching') socket.emit('join', { adult: true, interests });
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
    if (!active) return;
    teardownPeer();
    matchId = id;
    els.messages.innerHTML = '';
    sys("You're now chatting with a random stranger. Say hi!");
    if (common) {
      const p = sys('You both like ');
      const em = document.createElement('em');
      em.textContent = common;
      p.appendChild(em);
      p.appendChild(document.createTextNode('.'));
    }
    setMode('connected');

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
    els.landingError.textContent = '';
    if (!els.adult.checked) return;
    store.set('shexvdi.adult', '1');
    els.start.disabled = true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      els.start.disabled = false;
      els.landingError.textContent = 'Camera and microphone access is needed to video chat. Please allow it in your browser.';
      return;
    }
    els.local.srcObject = stream;
    active = true;
    els.landing.hidden = true;
    els.chat.hidden = false;
    els.start.disabled = false;
    newChat(true);
  }

  function newChat(clear = true) {
    teardownPeer();
    if (clear) els.messages.innerHTML = '';
    setMode('searching');
    connectSocket();
    if (socket.connected) socket.emit('join', { adult: true, interests });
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
    mode = 'ended';
    updateStart();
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

  function updateStart() { els.start.disabled = !els.adult.checked; }

  /* ---------------- events ---------------- */
  els.adult.addEventListener('change', updateStart);
  els.start.addEventListener('click', start);
  els.action.addEventListener('click', onAction);
  els.home.addEventListener('click', leave);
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

  els.form.addEventListener('submit', (e) => { e.preventDefault(); sendMsg(); });
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMsg(); }
  });
  els.input.addEventListener('input', () => { if (mode === 'connected') socket.emit('typing'); });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && active) { e.preventDefault(); onAction(); }
  });
  window.addEventListener('beforeunload', () => { if (socket) socket.emit('stop'); });

  renderTags();
  updateStart();
  connectSocket();
})();
