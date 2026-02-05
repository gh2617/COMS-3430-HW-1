console.log("script.js loaded ");

const EPS = 0.0001;
const MAX_GAIN = 1.0;
const MAX_PEAK = 0.9;
const MAX_SUSTAIN = 0.25;
const GLOBAL_HEADROOM = 0.8;

// ---------- Audio globals ----------
let audioCtx = null;
let globalGain = null;
let waveform = "sine";

// canonicalCode -> { osc, gain, releaseTimer }
const activeVoices = {};

// ---------- DOM ----------
const startBtn = document.getElementById("startAudio");
const waveSel = document.getElementById("waveform");
const keyboardEl = document.getElementById("keyboard");

// ---------- Piano tutorial visuals ----------
let laneEl = null;

// Multi-bar visuals:
// - heldBars: the one currently-growing bar for each held key
// - bars: all bars on screen (including released ones floating away)
const heldBars = {}; // code -> barObj
const bars = [];     // barObj[]

const PX_PER_SEC_GROW = 220;
const PX_PER_SEC_FLOAT = 220;

// ---------- Note helpers ----------
function noteToMidi(note) {
  const m = note.match(/^([A-G])(#?)(-?\d+)$/);
  if (!m) throw new Error("Bad note: " + note);
  const [, letter, sharp, octStr] = m;
  const octave = parseInt(octStr, 10);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[letter];
  const semitone = base + (sharp ? 1 : 0);
  return (octave + 1) * 12 + semitone;
}

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function noteToFreq(note) {
  return midiToFreq(noteToMidi(note));
}

function canonicalCode(code) {
  if (code === "IntlBackslash") return "Backslash";
  return code;
}

function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

function clampFreq(freq) {
  if (!audioCtx) return freq;
  const nyquist = audioCtx.sampleRate / 2;
  const maxAllowed = nyquist * 0.49;
  return clamp(freq, 0, maxAllowed);
}

// ---------- Key mapping ----------
const keyMap = {
  // WHITE keys
  KeyA:      { note: "F3",  label: "A",  isBlack: false },
  KeyS:      { note: "G3",  label: "S",  isBlack: false },
  KeyD:      { note: "A3",  label: "D",  isBlack: false },
  KeyF:      { note: "B3",  label: "F",  isBlack: false },
  KeyG:      { note: "C4",  label: "G",  isBlack: false },
  KeyH:      { note: "D4",  label: "H",  isBlack: false },
  KeyJ:      { note: "E4",  label: "J",  isBlack: false },
  KeyK:      { note: "F4",  label: "K",  isBlack: false },
  KeyL:      { note: "G4",  label: "L",  isBlack: false },
  Semicolon: { note: "A4",  label: ";",  isBlack: false },
  Quote:     { note: "B4",  label: "'",  isBlack: false },
  Backslash: { note: "C5",  label: "\\", isBlack: false },
  IntlBackslash: { note: "C5", label: "\\", isBlack: false },

  // BLACK keys (row above)
  KeyW:        { note: "F#3", label: "W", isBlack: true },
  KeyE:        { note: "G#3", label: "E", isBlack: true },
  KeyR:        { note: "A#3", label: "R", isBlack: true },
  KeyY:        { note: "C#4", label: "Y", isBlack: true },
  KeyU:        { note: "D#4", label: "U", isBlack: true },
  KeyO:        { note: "F#4", label: "O", isBlack: true },
  KeyP:        { note: "G#4", label: "P", isBlack: true },
  BracketLeft: { note: "A#4", label: "[", isBlack: true },
};

const whiteOrder = [
  "KeyA","KeyS","KeyD","KeyF","KeyG","KeyH","KeyJ","KeyK","KeyL","Semicolon","Quote","Backslash"
];

const blackLayout = [
  { code: "KeyW", afterWhiteIndex: 0 },
  { code: "KeyE", afterWhiteIndex: 1 },
  { code: "KeyR", afterWhiteIndex: 2 },
  { code: "KeyY", afterWhiteIndex: 4 },
  { code: "KeyU", afterWhiteIndex: 5 },
  { code: "KeyO", afterWhiteIndex: 7 },
  { code: "KeyP", afterWhiteIndex: 8 },
  { code: "BracketLeft", afterWhiteIndex: 9 },
];

// ---------- UI ----------
function buildKeyboardUI() {
  keyboardEl.innerHTML = "";

  laneEl = document.createElement("div");
  laneEl.className = "lane";
  keyboardEl.appendChild(laneEl);

  const piano = document.createElement("div");
  piano.className = "piano";
  keyboardEl.appendChild(piano);

  const whiteRow = document.createElement("div");
  whiteRow.className = "whiteRow";
  piano.appendChild(whiteRow);

  const blackRow = document.createElement("div");
  blackRow.className = "blackRow";
  piano.appendChild(blackRow);

  whiteOrder.forEach((code) => {
    const meta = keyMap[code];
    const div = document.createElement("div");
    div.className = "whiteKey";
    div.dataset.code = code;
    div.innerHTML = `<div class="k">${meta.label}</div><div class="f">${meta.note}</div>`;
    whiteRow.appendChild(div);
  });

  blackLayout.forEach(({ code, afterWhiteIndex }) => {
    const meta = keyMap[code];
    const div = document.createElement("div");
    div.className = "blackKey";
    div.dataset.code = code;
    div.style.setProperty("--after", afterWhiteIndex);
    div.innerHTML = `<div class="k">${meta.label}</div><div class="f">${meta.note}</div>`;
    blackRow.appendChild(div);
  });
}

function highlightKey(code, pressed) {
  const c = canonicalCode(code);
  const el = keyboardEl.querySelector(`[data-code="${c}"]`);
  if (!el) return;
  el.classList.toggle("pressed", pressed);
}

// ---------- Audio ----------
function initAudio() {
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  globalGain = audioCtx.createGain();
  globalGain.gain.setValueAtTime(0.6, audioCtx.currentTime);
  globalGain.connect(audioCtx.destination);
}

function updateVoiceGain() {
  if (!audioCtx) return;
  const n = Object.keys(activeVoices).length || 1;
  const target = clamp(GLOBAL_HEADROOM / Math.sqrt(n), 0, MAX_GAIN);
  globalGain.gain.setValueAtTime(target, audioCtx.currentTime);
}

function applyAttackDecay(gainNode) {
  const now = audioCtx.currentTime;
  const attack = 0.01;
  const decay = 0.08;

  const peak = clamp(MAX_PEAK, EPS, MAX_GAIN);
  const sustain = clamp(MAX_SUSTAIN, EPS, MAX_GAIN);

  gainNode.gain.cancelScheduledValues(now);
  gainNode.gain.setValueAtTime(EPS, now);
  gainNode.gain.linearRampToValueAtTime(peak, now + attack);
  gainNode.gain.linearRampToValueAtTime(sustain, now + attack + decay);
}

function retriggerVoice(voice) {
  if (voice.releaseTimer) {
    clearTimeout(voice.releaseTimer);
    voice.releaseTimer = null;
  }
  applyAttackDecay(voice.gain);
}

function playNote(code) {
  const c = canonicalCode(code);
  const meta = keyMap[code] || keyMap[c];
  if (!meta) return;
  if (!audioCtx || audioCtx.state !== "running") return;

  if (activeVoices[c]) {
    retriggerVoice(activeVoices[c]);
    return;
  }

  let freq = clampFreq(noteToFreq(meta.note));
  const now = audioCtx.currentTime;

  const osc = audioCtx.createOscillator();
  osc.type = waveform;
  osc.frequency.setValueAtTime(freq, now);

  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(EPS, now);
  applyAttackDecay(gain);

  osc.connect(gain).connect(globalGain);
  osc.start(now);

  activeVoices[c] = { osc, gain, releaseTimer: null };
  updateVoiceGain();
}

function releaseNote(code) {
  const c = canonicalCode(code);
  const voice = activeVoices[c];
  if (!voice || !audioCtx) return;

  const now = audioCtx.currentTime;
  const release = 0.12;

  if (voice.releaseTimer) {
    clearTimeout(voice.releaseTimer);
    voice.releaseTimer = null;
  }

  voice.gain.gain.cancelScheduledValues(now);
  const current = clamp(voice.gain.gain.value, EPS, MAX_GAIN);
  voice.gain.gain.setValueAtTime(current, now);
  voice.gain.gain.linearRampToValueAtTime(EPS, now + release);

  voice.releaseTimer = setTimeout(() => {
    try { voice.osc.stop(); } catch (_) {}
    delete activeVoices[c];
    updateVoiceGain();
  }, (release + 0.03) * 1000);
}

// ---------- Visuals (bars) ----------
function getKeyRectInLane(code) {
  const c = canonicalCode(code);
  const keyEl = keyboardEl.querySelector(`[data-code="${c}"]`);
  if (!keyEl || !laneEl) return null;

  const keyRect = keyEl.getBoundingClientRect();
  const laneRect = laneEl.getBoundingClientRect();
  return { x: keyRect.left - laneRect.left, w: keyRect.width };
}

function barColorForCode(code) {
  const meta = keyMap[code] || keyMap[canonicalCode(code)];
  if (meta?.isBlack) return "rgba(80, 140, 255, 0.85)";
  return "rgba(160, 255, 120, 0.85)";
}

function visualNoteOn(code) {
  const c = canonicalCode(code);
  if (!laneEl || !audioCtx) return;

  // If already held, don't start another held bar (prevents odd growth)
  if (heldBars[c]) return;

  const rect = getKeyRectInLane(code);
  if (!rect) return;

  const el = document.createElement("div");
  el.className = "note-bar";
  el.style.left = `${rect.x}px`;
  el.style.width = `${rect.w}px`;
  el.style.height = `0px`;
  el.style.background = barColorForCode(code);
  laneEl.appendChild(el);

  const bar = {
    code: c,
    el,
    startTime: audioCtx.currentTime,
    releasedTime: null,
    frozenHeight: 0,
  };

  bars.push(bar);
  heldBars[c] = bar;
}

function visualNoteOff(code) {
  const c = canonicalCode(code);
  const bar = heldBars[c];
  if (!bar || !audioCtx) return;

  const heldSec = audioCtx.currentTime - bar.startTime;
  bar.frozenHeight = Math.max(0, heldSec * PX_PER_SEC_GROW);
  bar.releasedTime = audioCtx.currentTime;
  bar.el.classList.add("released");

  delete heldBars[c];
}

function visualsAllOff() {
  if (!audioCtx) {
    // clear everything
    for (let i = bars.length - 1; i >= 0; i--) {
      bars[i].el.remove();
      bars.splice(i, 1);
    }
    for (const k of Object.keys(heldBars)) delete heldBars[k];
    return;
  }

  // release all held bars so they float away
  for (const c of Object.keys(heldBars)) {
    visualNoteOff(c);
  }
}

function tickVisuals() {
  if (laneEl && audioCtx) {
    const now = audioCtx.currentTime;
    const laneH = laneEl.clientHeight;

    for (let i = bars.length - 1; i >= 0; i--) {
      const bar = bars[i];

      if (bar.releasedTime == null) {
        const h = Math.min(laneH + 80, (now - bar.startTime) * PX_PER_SEC_GROW);
        bar.el.style.height = `${h}px`;
        bar.el.style.transform = `translateY(0px)`;
      } else {
        const floatSec = now - bar.releasedTime;
        const dy = floatSec * PX_PER_SEC_FLOAT;

        bar.el.style.height = `${bar.frozenHeight}px`;
        bar.el.style.transform = `translateY(${-dy}px)`;

        const PAD = 30; // extra buffer so it disappears only after fully out
        if (dy > laneH + PAD) {
            bar.el.remove();
            bars.splice(i, 1)
        }

      }
    }
  }

  requestAnimationFrame(tickVisuals);
}

// ---------- Panic / All notes off ----------
function allNotesOff() {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;

  for (const c of Object.keys(activeVoices)) {
    const v = activeVoices[c];

    if (v.releaseTimer) clearTimeout(v.releaseTimer);

    v.gain.gain.cancelScheduledValues(now);
    const current = clamp(v.gain.gain.value, EPS, MAX_GAIN);
    v.gain.gain.setValueAtTime(current, now);
    v.gain.gain.linearRampToValueAtTime(EPS, now + 0.05);

    setTimeout(() => {
      try { v.osc.stop(); } catch (_) {}
    }, 80);

    delete activeVoices[c];
    highlightKey(c, false);
  }

  updateVoiceGain();
  visualsAllOff();
}

window.addEventListener("blur", allNotesOff);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) allNotesOff();
});

// ---------- Controls ----------
startBtn.addEventListener("click", async () => {
  if (!audioCtx) initAudio();
  await audioCtx.resume();

  // tiny beep
  const now = audioCtx.currentTime;
  const o = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(EPS, now);
  g.gain.linearRampToValueAtTime(0.05, now + 0.01);
  g.gain.linearRampToValueAtTime(EPS, now + 0.11);
  o.frequency.setValueAtTime(clampFreq(440), now);
  o.connect(g).connect(audioCtx.destination);
  o.start(now);
  setTimeout(() => { try { o.stop(); } catch (_) {} }, 140);

  startBtn.textContent = "Audio Started";
  startBtn.disabled = true;
});

waveSel.addEventListener("change", (e) => {
  waveform = e.target.value;
  for (const c of Object.keys(activeVoices)) {
    try { activeVoices[c].osc.type = waveform; } catch (_) {}
  }
});

// ---------- Keyboard listeners ----------
window.addEventListener("keydown", (e) => {
  if (e.repeat) return;
  const code = e.code;
  if (!keyMap[code] && !keyMap[canonicalCode(code)]) return;
  if (!audioCtx) return;

  playNote(code);
  visualNoteOn(code);
  highlightKey(code, true);
});

window.addEventListener("keyup", (e) => {
  const code = e.code;
  if (!keyMap[code] && !keyMap[canonicalCode(code)]) return;
  if (!audioCtx) return;

  releaseNote(code);
  visualNoteOff(code);
  highlightKey(code, false);
});

// Build UI on load, THEN start visuals loop
buildKeyboardUI();
requestAnimationFrame(tickVisuals);
