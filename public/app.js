(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);

  const els = {
    online: $('online-count'), gate: $('gate'), gateYes: $('gate-yes'), gateNo: $('gate-no'), gateMsg: $('gate-msg'),
    retryCam: $('retry-cam'),
    remote: $('remote'), local: $('local'), status: $('status'), statusText: $('status-text'),
    mic: $('btn-mic'), cam: $('btn-cam'), action: $('btn-next'), actionLabel: $('action-label'), report: $('btn-report'),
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
  let typingTimer = null;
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

  /* ---------------- socket ---------------- */
  function connectSocket() {
    if (socket) return;
    socket = io({ transports: ['websocket', 'polling'] });

    socket.on('online', (n) => { els.online.textContent = n; });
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
      if (active && mode === 'searching') socket.emit('join', { adult: true });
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
    els.retryCam.hidden = true;
    els.statusText.textContent = 'Waiting for camera…';
    try {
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
    active = true;
    newChat(true);
  }

  function newChat(clear = true) {
    teardownPeer();
    if (clear) els.messages.innerHTML = '';
    setMode('searching');
    connectSocket();
    if (socket.connected) socket.emit('join', { adult: true });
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
    els.gate.hidden = true;
    start();
  });
  els.gateNo.addEventListener('click', () => {
    els.gateMsg.hidden = false;
    els.gateYes.disabled = true;
    els.gateNo.disabled = true;
  });
  els.retryCam.addEventListener('click', start);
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
    if (e.key === 'Escape' && active) { e.preventDefault(); onAction(); }
  });
  window.addEventListener('beforeunload', () => { if (socket) socket.emit('stop'); });

  setMode('ended');
  els.action.disabled = true;
  els.status.classList.add('idle');
  els.statusText.textContent = 'Welcome to Shexvdi';
  connectSocket(); // live online counter
  if (session.get('shexvdi.adult') === '1') { els.gate.hidden = true; start(); }
  else els.gateYes.focus();
})();
