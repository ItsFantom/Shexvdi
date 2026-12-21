// Tiny synthesized sounds — no audio files needed.
window.ShexSounds = (() => {
  'use strict';
  let ctx = null;
  let muted = false;
  try { muted = localStorage.getItem('shexvdi.muted') === '1'; } catch { /* ignore */ }

  function ac() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tone(freq, start, dur, gain = 0.12, type = 'sine') {
    const c = ac();
    if (!c) return;
    const t = c.currentTime + start;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  return {
    get muted() { return muted; },
    setMuted(v) {
      muted = !!v;
      try { localStorage.setItem('shexvdi.muted', muted ? '1' : '0'); } catch { /* ignore */ }
    },
    unlock() { ac(); }, // call from a click so browsers allow audio later
    match() { if (!muted) { tone(660, 0, 0.35); tone(990, 0.09, 0.45); } },
    message() { if (!muted) tone(880, 0, 0.16, 0.07, 'triangle'); },
    leave() { if (!muted) { tone(520, 0, 0.2, 0.07); tone(390, 0.1, 0.28, 0.06); } },
  };
})();
