// Octane sound: an original WebAudio soundtrack, tonal city ambience, a family
// of futuristic event sounds, effects-processed voices (Workers AI TTS with a
// speechSynthesis fallback) and a 4-station car radio with fake commercials.
// Everything is synthesized here except the voice clips. Exposed as
// window.OctAudio; world.js drives it. Nothing makes sound before a click.
"use strict";
(() => {
const LS = {
get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
};
const VOLK = { master: "herald-world-vol", music: "octane-vol-music", sfx: "octane-vol-sfx", voice: "octane-vol-voice" };
const VDEF = { master: 0.35, music: 0.5, sfx: 0.8, voice: 0.9 };
const vols = {};
for (const k in VOLK) { const v = LS.get(VOLK[k]); vols[k] = v != null && v !== "" && !isNaN(+v) ? Math.max(0, Math.min(1, +v)) : VDEF[k]; }
let voiceMode = LS.get("octane-voice-mode") || "key"; // key | all | off

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function nm(s) { const m = /^([A-G])([#b]?)(-?\d)$/.exec(s); if (!m) return 60; return NOTE[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + (+m[3] + 1) * 12; }
// chord name -> semitones above the root, root pitch class
const QUAL = { "": [0, 4, 7], m: [0, 3, 7], "7": [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], "6": [0, 4, 7, 9], m6: [0, 3, 7, 9], sus2: [0, 2, 7], sus4: [0, 5, 7], "7sus4": [0, 5, 7, 10], add9: [0, 4, 7, 14], m9: [0, 3, 7, 10, 14], maj9: [0, 4, 7, 11, 14], "9": [0, 4, 7, 10, 14], "13": [0, 4, 10, 14, 21], dim: [0, 3, 6], aug: [0, 4, 8] };
function chord(name) {
const m = /^([A-G][#b]?)(.*)$/.exec(name);
const pc = NOTE[m[1][0]] + (m[1][1] === "#" ? 1 : m[1][1] === "b" ? -1 : 0);
return { pc: (pc + 12) % 12, iv: QUAL[m[2]] || QUAL[""] };
}
// voice a chord close to middle C (smooth, no big jumps)
function voicing(c, center) {
const base = center - 6 + ((c.pc - (center - 6)) % 12 + 12) % 12;
return c.iv.map((i) => base + i).map((n) => (n > center + 9 ? n - 12 : n)).sort((a, b) => a - b);
}
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

// ================= the graph =================
function impulse(ctx, secs, decay) {
const n = Math.floor(ctx.sampleRate * secs), b = ctx.createBuffer(2, n, ctx.sampleRate);
for (let c = 0; c < 2; c++) {
const d = b.getChannelData(c);
let y = 0;
for (let i = 0; i < n; i++) { y = y * 0.55 + (Math.random() * 2 - 1) * 0.45; d[i] = y * Math.pow(1 - i / n, decay) * (i < 80 ? i / 80 : 1); }
}
return b;
}
function makeGraph(ctx, live) {
const G = { ctx, live };
const g = (v, to) => { const n = ctx.createGain(); n.gain.value = v; if (to) n.connect(to); return n; };
G.g = g;
G.comp = ctx.createDynamicsCompressor();
G.comp.threshold.value = -16; G.comp.knee.value = 12; G.comp.ratio.value = 3; G.comp.attack.value = 0.004; G.comp.release.value = 0.25;
G.master = g(live ? vols.master : 1, ctx.destination);
G.comp.connect(G.master);
// music bus -> car-radio filter (open unless you're driving) -> master
G.carLP = ctx.createBiquadFilter(); G.carLP.type = "lowpass"; G.carLP.frequency.value = 18000; G.carLP.Q.value = 0.6;
G.carHP = ctx.createBiquadFilter(); G.carHP.type = "highpass"; G.carHP.frequency.value = 20;
G.carPk = ctx.createBiquadFilter(); G.carPk.type = "peaking"; G.carPk.frequency.value = 1400; G.carPk.gain.value = 0; G.carPk.Q.value = 0.8;
G.musicVol = g(live ? vols.music * 0.8 : 1);
G.musicVol.connect(G.carHP); G.carHP.connect(G.carLP); G.carLP.connect(G.carPk); G.carPk.connect(G.comp);
G.music = g(1, G.musicVol);
G.radio = g(1, G.musicVol); // radio talk + ads share the car filter
G.sfx = g(live ? vols.sfx : 1, G.comp);
G.amb = g(0.85, G.sfx);
G.voice = g(live ? vols.voice : 1, G.comp);
G.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
{ const d = G.noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
G.ir = impulse(ctx, 2.6, 2.4);
G.irShort = impulse(ctx, 1.1, 3);
// a shared reverb for sfx/voices
G.fxVerb = ctx.createConvolver(); G.fxVerb.buffer = G.ir;
G.fxVerbIn = g(1); G.fxVerbIn.connect(G.fxVerb); G.fxVerb.connect(g(0.5, G.sfx));
G.vVerb = ctx.createConvolver(); G.vVerb.buffer = G.irShort;
G.vVerbIn = g(1); G.vVerbIn.connect(G.vVerb); G.vVerb.connect(g(0.8, G.voice));
// bit-crush curve (shared)
G.crushCurve = (() => { const n = 2048, c = new Float32Array(n), steps = 12; for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.round(x * steps) / steps; } return c; })();
G.driveCurve = (() => { const n = 2048, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(x * 3) / Math.tanh(3); } return c; })();
return G;
}

// ================= instruments =================
// Every instrument: (G, out, t, ...). They build a small graph and stop themselves.
function E(G, t, a, peak, hold, rel) {
const n = G.ctx.createGain();
n.gain.setValueAtTime(0, t);
n.gain.linearRampToValueAtTime(peak, t + a);
if (hold > 0) n.gain.setValueAtTime(peak, t + a + hold);
n.gain.exponentialRampToValueAtTime(0.0001, t + a + Math.max(0, hold) + rel);
return n;
}
function O(G, type, f, t) { const o = G.ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t); return o; }
function F(G, type, f, q) { const b = G.ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q == null ? 0.7 : q; return b; }
function N(G, t, off) { const s = G.ctx.createBufferSource(); s.buffer = G.noise; s.loop = true; return s; }
function play(src, t, dur) { src.start(t, src.buffer ? Math.random() : undefined); src.stop(t + dur + 0.05); }

const DR = {
kick(G, out, t, v) {
const o = O(G, "sine", 155, t); o.frequency.exponentialRampToValueAtTime(46, t + 0.12);
const e = E(G, t, 0.002, 0.95 * v, 0.03, 0.34); o.connect(e); e.connect(out); play(o, t, 0.45);
const c = O(G, "triangle", 900, t); c.frequency.exponentialRampToValueAtTime(200, t + 0.02); const ce = E(G, t, 0.001, 0.12 * v, 0, 0.02); c.connect(ce); ce.connect(out); play(c, t, 0.04);
},
snare(G, out, t, v) {
const s = N(G), b = F(G, "bandpass", 1900, 0.9), e = E(G, t, 0.001, 0.26 * v, 0.01, 0.15); s.connect(b); b.connect(e); e.connect(out); play(s, t, 0.2);
const o = O(G, "triangle", 196, t); o.frequency.exponentialRampToValueAtTime(150, t + 0.08); const oe = E(G, t, 0.001, 0.3 * v, 0.01, 0.09); o.connect(oe); oe.connect(out); play(o, t, 0.13);
},
clap(G, out, t, v) {
const s = N(G), b = F(G, "bandpass", 1250, 1.6), e = G.ctx.createGain();
e.gain.setValueAtTime(0, t);
for (const d of [0, 0.011, 0.023]) { e.gain.setValueAtTime(0.3 * v, t + d); e.gain.exponentialRampToValueAtTime(0.03, t + d + 0.009); }
e.gain.setValueAtTime(0.22 * v, t + 0.032); e.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
s.connect(b); b.connect(e); e.connect(out); play(s, t, 0.22);
},
hat(G, out, t, v, open) {
const s = N(G), b = F(G, "highpass", 7800, 0.7), e = E(G, t, 0.001, 0.07 * v, 0, open ? 0.22 : 0.035); s.connect(b); b.connect(e); e.connect(out); play(s, t, open ? 0.26 : 0.06);
},
rim(G, out, t, v) {
const o = O(G, "triangle", 1750, t), e = E(G, t, 0.001, 0.12 * v, 0, 0.03); o.connect(e); e.connect(out); play(o, t, 0.05);
const o2 = O(G, "sine", 520, t), e2 = E(G, t, 0.001, 0.15 * v, 0, 0.05); o2.connect(e2); e2.connect(out); play(o2, t, 0.07);
},
shaker(G, out, t, v) { const s = N(G), b = F(G, "bandpass", 6500, 1.2), e = E(G, t, 0.008, 0.05 * v, 0, 0.05); s.connect(b); b.connect(e); e.connect(out); play(s, t, 0.08); },
tom(G, out, t, v, f) { const o = O(G, "sine", f || 160, t); o.frequency.exponentialRampToValueAtTime((f || 160) * 0.6, t + 0.18); const e = E(G, t, 0.002, 0.5 * v, 0, 0.22); o.connect(e); e.connect(out); play(o, t, 0.3); },
crash(G, out, t, v) { const s = N(G), b = F(G, "highpass", 5200, 0.5), e = E(G, t, 0.002, 0.08 * v, 0, 1.4); s.connect(b); b.connect(e); e.connect(out); play(s, t, 1.5); },
};

function vib(G, o, t, rate, depth, delay) {
const l = O(G, "sine", rate, t), lg = G.ctx.createGain();
lg.gain.setValueAtTime(0, t); lg.gain.linearRampToValueAtTime(depth, t + (delay || 0.2));
l.connect(lg); lg.connect(o.frequency); return l;
}
const BASS = {
saw(G, out, t, m, d, v) {
const f = mtof(m), o = O(G, "sawtooth", f, t), s = O(G, "sine", f, t), lp = F(G, "lowpass", 200, 5);
lp.frequency.setValueAtTime(220, t); lp.frequency.linearRampToValueAtTime(900 + 700 * v, t + 0.015); lp.frequency.exponentialRampToValueAtTime(240, t + Math.min(0.25, d));
const e = E(G, t, 0.005, 0.2 * v, d - 0.05, 0.07), se = E(G, t, 0.005, 0.32 * v, d - 0.05, 0.07);
o.connect(lp); lp.connect(e); e.connect(out); s.connect(se); se.connect(out); play(o, t, d + 0.1); play(s, t, d + 0.1);
},
sub(G, out, t, m, d, v) {
const f = mtof(m), o = O(G, "sine", f, t), o2 = O(G, "triangle", f * 2, t), e = E(G, t, 0.01, 0.42 * v, d - 0.08, 0.12), e2 = E(G, t, 0.01, 0.05 * v, d - 0.1, 0.1);
o.connect(e); e.connect(out); o2.connect(e2); e2.connect(out); play(o, t, d + 0.15); play(o2, t, d + 0.15);
},
funk(G, out, t, m, d, v) {
const f = mtof(m), o = O(G, "square", f, t), o2 = O(G, "sawtooth", f * 1.003, t), lp = F(G, "lowpass", 300, 9);
lp.frequency.setValueAtTime(1500 * v + 300, t); lp.frequency.exponentialRampToValueAtTime(260, t + 0.16);
const e = E(G, t, 0.004, 0.16 * v, Math.min(d, 0.25) - 0.03, 0.06), s = O(G, "sine", f, t), se = E(G, t, 0.004, 0.3 * v, Math.min(d, 0.25) - 0.03, 0.06);
o.connect(lp); o2.connect(lp); lp.connect(e); e.connect(out); s.connect(se); se.connect(out); play(o, t, d + 0.1); play(o2, t, d + 0.1); play(s, t, d + 0.1);
},
walk(G, out, t, m, d, v) {
const f = mtof(m), o = O(G, "triangle", f, t), s = O(G, "sine", f, t), e = E(G, t, 0.006, 0.3 * v, 0.02, d * 0.9), se = E(G, t, 0.006, 0.3 * v, 0.02, d * 0.9);
o.connect(e); e.connect(out); s.connect(se); se.connect(out); play(o, t, d + 0.1); play(s, t, d + 0.1);
},
tuba(G, out, t, m, d, v, R) {
const f = mtof(m) * (1 + ((R ? R() : 0.5) - 0.5) * 0.03), o = O(G, "sawtooth", f, t), lp = F(G, "lowpass", 420, 2), e = E(G, t, 0.03, 0.24 * v, d * 0.5, d * 0.4);
o.connect(lp); lp.connect(e); e.connect(out); vib(G, o, t, 5, f * 0.02, 0.1).start(t); play(o, t, d + 0.1);
},
};
const KEYS = {
pad(G, out, t, notes, d, v, opt) {
for (const m of notes) for (const det of [-7, 7]) {
const o = O(G, "sawtooth", mtof(m), t); o.detune.value = det;
const lp = F(G, "lowpass", (opt && opt.cut) || 1300, 0.6), e = E(G, t, 0.28, 0.038 * v, d - 0.3, 0.55);
o.connect(lp); lp.connect(e); e.connect(out); play(o, t, d + 0.65);
}
},
supersaw(G, out, t, notes, d, v) {
for (const m of notes) for (const det of [-14, 0, 13]) {
const o = O(G, "sawtooth", mtof(m), t); o.detune.value = det;
const lp = F(G, "lowpass", 2600, 0.7); lp.frequency.setValueAtTime(3400, t); lp.frequency.exponentialRampToValueAtTime(1500, t + d);
const e = E(G, t, 0.01, 0.03 * v, d - 0.06, 0.12); o.connect(lp); lp.connect(e); e.connect(out); play(o, t, d + 0.2);
}
},
// harpsichord: bright plucked chord that dies away, nothing sustained
harpsi(G, out, t, notes, d, v) {
for (const m of notes) { const f = mtof(m), o = O(G, "sawtooth", f, t), lp = F(G, "lowpass", 2400, 0.5), e = E(G, t, 0.002, 0.03 * v, 0, 0.35); lp.frequency.setValueAtTime(3200, t); lp.frequency.exponentialRampToValueAtTime(700, t + 0.3); o.connect(lp); lp.connect(e); e.connect(out); play(o, t, 0.4); }
},
rhodes(G, out, t, notes, d, v) {
for (const m of notes) {
const f = mtof(m), c = O(G, "sine", f, t), mo = O(G, "sine", f, t), mg = G.ctx.createGain();
mg.gain.setValueAtTime(f * 2.4, t); mg.gain.exponentialRampToValueAtTime(f * 0.25, t + 0.6);
mo.connect(mg); mg.connect(c.frequency);
const e = E(G, t, 0.005, 0.07 * v, 0.05, Math.max(0.4, d)); c.connect(e); e.connect(out); play(c, t, d + 0.5); play(mo, t, d + 0.5);
}
},
organ(G, out, t, notes, d, v) {
for (const m of notes) for (const [h, a] of [[1, 1], [2, 0.5], [3, 0.3], [4, 0.12]]) {
const o = O(G, "sine", mtof(m) * h, t), e = E(G, t, 0.006, 0.045 * a * v, d - 0.04, 0.06); o.connect(e); e.connect(out); play(o, t, d + 0.12);
}
},
vibes(G, out, t, notes, d, v) {
for (const m of notes) {
const f = mtof(m), c = O(G, "sine", f, t), mo = O(G, "sine", f * 3.5, t), mg = G.ctx.createGain();
mg.gain.setValueAtTime(f * 1.3, t); mg.gain.exponentialRampToValueAtTime(f * 0.05, t + 0.3);
mo.connect(mg); mg.connect(c.frequency);
const tr = G.ctx.createGain(), l = O(G, "sine", 5.2, t), lg = G.ctx.createGain(); lg.gain.value = 0.25; tr.gain.value = 0.75; l.connect(lg); lg.connect(tr.gain);
const e = E(G, t, 0.003, 0.08 * v, 0, Math.max(0.6, d * 1.2)); c.connect(tr); tr.connect(e); e.connect(out); play(c, t, d * 1.3 + 0.6); play(mo, t, d * 1.3 + 0.6); play(l, t, d * 1.3 + 0.6);
}
},
accordion(G, out, t, notes, d, v, opt, R) {
for (const m of notes) for (const det of [-18, 16]) {
const o = O(G, "sawtooth", mtof(m), t); o.detune.value = det + ((R ? R() : 0.5) - 0.5) * 40;
const b = F(G, "bandpass", 1100, 0.9), e = E(G, t, 0.03, 0.04 * v, d - 0.08, 0.08); o.connect(b); b.connect(e); e.connect(out); play(o, t, d + 0.15);
}
},
};
const LEAD = {
// bright detuned saw/square lead with delayed vibrato; glides when told
saw(G, out, t, m, d, v, from) {
const f = mtof(m), lp = F(G, "lowpass", 3200, 1.2), e = E(G, t, 0.012, 0.075 * v, d - 0.05, 0.12);
for (const [type, det] of [["sawtooth", -6], ["square", 6]]) {
const o = O(G, type, from ? mtof(from) : f, t); o.detune.value = det;
if (from) o.frequency.exponentialRampToValueAtTime(f, t + 0.07);
vib(G, o, t, 5.5, f * 0.012, 0.25).start(t);
o.connect(lp); play(o, t, d + 0.2);
}
lp.connect(e); e.connect(out);
},
square(G, out, t, m, d, v) {
const f = mtof(m), o = O(G, "square", f, t), lp = F(G, "lowpass", 2400, 1), e = E(G, t, 0.008, 0.06 * v, d - 0.04, 0.1);
vib(G, o, t, 6, f * 0.01, 0.2).start(t); o.connect(lp); lp.connect(e); e.connect(out); play(o, t, d + 0.15);
},
bell(G, out, t, m, d, v) {
const f = mtof(m), c = O(G, "sine", f, t), mo = O(G, "sine", f * 2, t), mg = G.ctx.createGain();
mg.gain.setValueAtTime(f * 3, t); mg.gain.exponentialRampToValueAtTime(f * 0.1, t + 0.5);
mo.connect(mg); mg.connect(c.frequency);
const e = E(G, t, 0.002, 0.1 * v, 0, Math.max(0.5, d * 1.5)); c.connect(e); e.connect(out); play(c, t, d * 1.5 + 0.5); play(mo, t, d * 1.5 + 0.5);
},
// bouncy analog hook: short filtered square blip, no vibrato, no glide
hook(G, out, t, m, d, v) {
const f = mtof(m), o = O(G, "square", f, t), o2 = O(G, "triangle", f / 2, t), lp = F(G, "lowpass", 2200, 2), len = Math.min(d, 0.22), e = E(G, t, 0.004, 0.06 * v, len * 0.4, 0.12);
lp.frequency.setValueAtTime(2600, t); lp.frequency.exponentialRampToValueAtTime(600, t + len + 0.1);
o.connect(lp); o2.connect(lp); lp.connect(e); e.connect(out); play(o, t, len + 0.2); play(o2, t, len + 0.2);
},
flute(G, out, t, m, d, v) {
const f = mtof(m), o = O(G, "triangle", f, t), o2 = O(G, "sine", f * 2, t), e = E(G, t, 0.06, 0.09 * v, d - 0.1, 0.18), e2 = E(G, t, 0.06, 0.015 * v, d - 0.1, 0.18);
vib(G, o, t, 4.8, f * 0.01, 0.3).start(t); o.connect(e); e.connect(out); o2.connect(e2); e2.connect(out); play(o, t, d + 0.25); play(o2, t, d + 0.25);
},
melodica(G, out, t, m, d, v) {
const f = mtof(m), o = O(G, "square", f, t), o2 = O(G, "sawtooth", f * 1.004, t), b = F(G, "bandpass", 1500, 0.8), e = E(G, t, 0.03, 0.09 * v, d - 0.06, 0.1);
vib(G, o, t, 5, f * 0.008, 0.3).start(t); o.connect(b); o2.connect(b); b.connect(e); e.connect(out); play(o, t, d + 0.15); play(o2, t, d + 0.15);
},
kazoo(G, out, t, m, d, v, from, R) {
const wrong = R && R() < 0.12 ? (R() < 0.5 ? 1 : -1) : 0;
const f = mtof(m + wrong) * (1 + ((R ? R() : 0.5) - 0.5) * 0.04), o = O(G, "sawtooth", f, t), b = F(G, "bandpass", 850, 3), e = E(G, t, 0.02, 0.11 * v, d - 0.05, 0.08);
vib(G, o, t, 7, f * 0.03, 0.05).start(t); o.connect(b); b.connect(e); e.connect(out); play(o, t, d + 0.12);
},
};
const ARP = {
pluck(G, out, t, m, d, v) {
const f = mtof(m), o = O(G, "square", f, t), lp = F(G, "lowpass", 3000, 3);
lp.frequency.setValueAtTime(3200, t); lp.frequency.exponentialRampToValueAtTime(500, t + 0.12);
const e = E(G, t, 0.002, 0.045 * v, 0, 0.16); o.connect(lp); lp.connect(e); e.connect(out); play(o, t, 0.22);
},
glass(G, out, t, m, d, v) {
const f = mtof(m), c = O(G, "sine", f, t), mo = O(G, "sine", f * 3.01, t), mg = G.ctx.createGain();
mg.gain.setValueAtTime(f * 1.5, t); mg.gain.exponentialRampToValueAtTime(f * 0.05, t + 0.2);
mo.connect(mg); mg.connect(c.frequency);
const e = E(G, t, 0.002, 0.05 * v, 0, 0.35); c.connect(e); e.connect(out); play(c, t, 0.4); play(mo, t, 0.4);
},
tri(G, out, t, m, d, v) { const o = O(G, "triangle", mtof(m), t), e = E(G, t, 0.004, 0.06 * v, 0, 0.2); o.connect(e); e.connect(out); play(o, t, 0.26); },
};

// ================= the songs (all original) =================
// Patterns are 16 steps per bar. Bass digits pick a chord tone (0 root, 1 third,
// 2 fifth, 3 seventh, 7 octave), '-' holds. Arp digits index the chord spread over
// two octaves. Melodies are "NOTE:16ths" tokens, "r" is a rest, "~" glides in.
const DRUMS = {
four: { k: "x...x...x...x...", s: "....c.......c...", h: "..x...x...x...x.", o: "..o...o...o...o." },
fourB: { k: "x...x...x...x...", s: "....c.......c...", h: "xxx.xxx.xxx.xxx.", o: "..o.......o....." },
boombap: { k: "x......x..x.....", s: "....s.......s...", h: "x.x.x.x.x.x.x.x." },
break: { k: "x.........x.....", s: "....s..s.s..s..s", h: "xxxxxxxxxxxxxxxx", k2: "x.x.......x..x.." },
polka: { k: "x.......x.......", s: "....s.......s...", h: "" },
lounge: { k: "x.........x.....", s: "....r.......r...", h: "x..x..x.x..x..x." },
sparse: { k: "x...............", s: "........r.......", h: "" },
soft: { k: "x.......x.......", s: "....s.......s...", h: "..x...x...x...x." },
bounce: { k: "x..x..x.x...x...", s: "....c.......c...", h: "x.xxx.xxx.xxx.x." },
};
const TRACKS = {
overture: { name: "Octane Overture", mood: "the streets", bpm: 112, drums: "four", bass: "sub", keys: "harpsi", arp: "pluck", lead: "hook", pump: 1, delay: 0.75,
prog: { A: ["D", "A", "Bm", "F#m"], B: ["G", "D", "Em", "A"] },
bp: "0.7.0.7.0.7.0.7.", bpB: "0...0.7.0...2.7.", ap: "0212021202120212", cp: "x.x.x.x.x.x.x.x.",
mel: { A: "A4:2 F#4:2 A4:2 D5:3 C#5:1 B4:2 A4:4|C#5:2 A4:2 E4:2 A4:2 C#5:2 E5:2 C#5:4|D5:2 B4:2 F#4:2 B4:2 D5:2 F#5:2 E5:2 D5:2|C#5:4 A4:2 F#4:2 A4:4 r:4", B: "B4:4 A4:4 G4:4 D4:4|F#4:4 E4:4 D4:8|G4:4 B4:4 E5:4 D5:4|C#5:8 E5:4 A4:4" },
form: "IAABDAB" },
neon: { name: "Neon Undercity", mood: "Neon Market theme", bpm: 118, drums: "four", bass: "saw", keys: "pad", arp: "pluck", lead: "saw", pump: 1, delay: 0.75,
prog: { A: ["Fmaj7", "G6", "Am7", "Em7"], B: ["Dm7", "Fmaj7", "Am", "G"] },
bp: "0.7.0.7.0.7.0.7.", bpB: "0..0..7.0..0.2.3", ap: "0246024602460246", cp: "x---------------",
mel: { A: "E5:2 G5:2 A5:3 C6:1 B5:2 A5:2 G5:2 E5:2|D5:2 E5:2 G5:4 A5:2 G5:2 E5:4|E5:2 G5:2 A5:3 C6:1 D6:2 C6:2 A5:2 G5:2|A5:6 G5:2 E5:4 r:4", B: "A4:4 C5:4 D5:4 F5:4|E5:8 C5:4 A4:4|A4:4 C5:4 E5:4 A5:4|G5:12 r:4" },
form: "IAABDBAC" },
plaza: { name: "Quarterly Growth", mood: "OmniGuild Plaza", bpm: 124, drums: "fourB", bass: "sub", keys: "pad", arp: "glass", lead: "bell", pump: 1, delay: 0.5,
prog: { A: ["Bm9", "Gmaj7", "D", "A6"], B: ["Em7", "Gmaj7", "Bm", "A"] },
bp: "0...0.0...0...0.", ap: "0123456701234567", cp: "x-------x-------",
mel: { A: "F#5:3 E5:3 D5:2 C#5:2 D5:2 E5:4|B4:6 C#5:2 D5:8|F#5:3 A5:3 G5:2 F#5:2 E5:2 D5:4|E5:12 r:4", B: "D5:4 E5:4 F#5:4 A5:4|G5:8 F#5:8|B5:4 A5:4 F#5:4 D5:4|E5:16" },
form: "IAABAB" },
canal: { name: "Canal Glow", mood: "Flooded Slums", bpm: 80, swing: 0.2, drums: "boombap", bass: "sub", keys: "rhodes", arp: "", lead: "flute", delay: 0.75,
prog: { A: ["Cmaj9", "Am9", "Dm9", "G13"], B: ["Fmaj7", "Em7", "Dm9", "G13"] },
bp: "0-----.2..0-----", cp: "x-------..x-----",
mel: { A: "E5:6 D5:2 C5:4 A4:4|r:8 G4:2 A4:2 C5:4|D5:6 E5:2 F5:4 E5:4|D5:8 r:8", B: "r:4 A5:4 G5:4 E5:4|D5:8 C5:8|F5:4 E5:4 D5:4 C5:4|B4:16" },
form: "IABAD" },
junk: { name: "Junk Funk", mood: "The Scrapyard", bpm: 92, swing: 0.12, drums: "boombap", bass: "funk", keys: "organ", arp: "", lead: "melodica", delay: 0.75,
prog: { A: ["Dm7", "G7", "Dm7", "Am7"], B: ["Bbmaj7", "C", "Dm7", "A7"] },
bp: "0..0.7.2..0.3...", cp: "..x-..x-..x-..x-",
mel: { A: "D5:3 F5:3 G5:2 A5:4 G5:2 F5:2|E5:3 D5:3 C5:2 D5:8|D5:3 F5:3 G5:2 C6:4 A5:2 G5:2|A5:16", B: "F5:2 F5:2 D5:4 F5:2 G5:2 A5:4|G5:4 E5:4 C5:8|F5:2 G5:2 A5:4 D6:4 C6:4|C#6:8 A5:8" },
form: "IAABAD" },
rust: { name: "Rust Highway", mood: "The Rust Flats", bpm: 100, drums: "soft", bass: "sub", keys: "pad", arp: "tri", lead: "saw", glide: 1, delay: 0.75,
prog: { A: ["Em", "Cmaj7", "G", "D"], B: ["Am7", "Cmaj7", "Em", "D"] },
bp: "0-------0---2---", ap: "0.2.4.2.0.2.4.2.", cp: "x---------------",
mel: { A: "B4:8 E5:4 F#5:4|G5:8 F#5:4 E5:4|D5:8 E5:4 G5:4|F#5:16", B: "A5:8 G5:4 E5:4|G5:8 E5:8|B5:8 A5:4 G5:4|F#5:8 D5:8" },
form: "IAABDA" },
crypt: { name: "Deprecated", mood: "DeathStack Server Cemetery", bpm: 72, drums: "sparse", bass: "sub", keys: "pad", arp: "", lead: "bell", delay: 0.75, cut: 900,
prog: { A: ["Am", "Fmaj7", "Dm6", "E7sus4"], B: ["F", "C", "Dm", "E"] },
bp: "0---------------", cp: "x---------------",
mel: { A: "A5:2 E5:2 C5:2 E5:2 B5:4 A5:4|C6:2 A5:2 F5:2 A5:2 G5:8|F5:2 A5:2 D6:4 C6:4 B5:4|G#5:8 E5:8", B: "C6:4 B5:4 A5:4 G5:4|E5:8 G5:8|F5:4 A5:4 D6:4 F5:4|E5:16" },
form: "IAABA" },
garage: { name: "Rack & Roll", mood: "your garage", bpm: 105, drums: "soft", bass: "saw", keys: "pad", arp: "pluck", lead: "square", pump: 1, delay: 0.75,
prog: { A: ["Cmaj7", "Em7", "Fmaj7", "G6"], B: ["Am7", "Fmaj7", "C", "G"] },
bp: "0.0.0.0.0.0.0.2.", ap: "0241024102410241", cp: "x---------------",
mel: { A: "G5:2 E5:2 C5:2 D5:2 E5:4 G5:4|A5:2 G5:2 E5:4 D5:8|C5:2 D5:2 E5:2 G5:2 A5:4 C6:4|B5:8 G5:8", B: "E5:4 C5:4 A4:4 C5:4|D5:8 A4:8|E5:4 G5:4 C6:4 E6:4|D6:16" },
form: "IABDAB" },
beer: { name: "Hold My Beer", mood: "the finale", bpm: 128, drums: "fourB", bass: "saw", keys: "supersaw", arp: "pluck", lead: "saw", pump: 1, delay: 0.75,
prog: { A: ["D", "A", "Bm", "G"], B: ["G", "A", "F#m", "Bm"] },
bp: "0.0.7.0.0.0.7.0.", ap: "0246024602460246", cp: "..x-..x-..x-..x-",
mel: { A: "F#5:4 A5:4 B5:2 A5:2 F#5:4|E5:4 F#5:2 E5:2 D5:8|F#5:4 A5:4 D6:4 C#6:2 B5:2|A5:16", B: "B5:4 A5:4 G5:4 B5:4|C#6:4 B5:4 A5:8|A5:4 F#5:4 C#6:4 A5:4|B5:16" },
form: "IAABAC" },
chase: { name: "Heat Five", mood: "a police chase", bpm: 150, drums: "break", bass: "saw", keys: "supersaw", arp: "pluck", lead: "saw", pump: 1, delay: 0.5,
prog: { A: ["Dm", "Bb", "C", "A"], B: ["Dm", "Gm", "Bb", "A7"] },
bp: "0000000000000000", ap: "0123012301230123", cp: "x.....x.....x...",
mel: { A: "D5:2 D5:2 F5:2 D5:2 A5:4 G5:4|F5:2 E5:2 D5:2 E5:2 F5:8|D5:2 D5:2 F5:2 A5:2 C6:4 Bb5:4|A5:8 C#5:8", B: "A5:4 A5:4 G5:4 F5:4|G5:8 D5:8|Bb5:4 A5:4 G5:4 F5:4|E5:8 C#5:8" },
form: "AABAB" },
lounge: { name: "Overfit Lounge", mood: "the casino", bpm: 110, swing: 0.28, drums: "lounge", bass: "walk", keys: "vibes", arp: "", lead: "bell", delay: 0.75,
prog: { A: ["Fmaj7", "Dm7", "Gm7", "C7"], B: ["Am7", "D7", "Gm7", "C7"] },
bp: "0...1...2...3...", cp: "x-----..x-------",
mel: { A: "A5:3 C6:3 A5:2 G5:4 F5:4|D5:3 F5:3 A5:2 C6:8|Bb5:3 A5:3 G5:2 F5:4 D5:4|E5:16", B: "C6:4 A5:4 E5:4 G5:4|F#5:8 A5:8|Bb5:4 G5:4 D5:4 F5:4|E5:8 G5:8" },
form: "IABA" },
glitter: { name: "Glitter Riot", mood: "KHAOS FM", bpm: 122, drums: "bounce", bass: "saw", keys: "pad", arp: "pluck", lead: "saw", glide: 1, pump: 1, delay: 0.75,
prog: { A: ["G", "Em", "C", "D"], B: ["Am7", "C", "G", "D"] },
bp: "0.7.0.7.0.7.0.7.", ap: "0242024202420242", cp: "x-------x-------",
mel: { A: "B5:2 D6:2 B5:2 G5:2 A5:4 B5:4|G5:2 E5:2 D5:4 E5:8|B5:2 D6:2 E6:2 D6:2 B5:4 A5:4|G5:16", B: "C6:4 B5:4 A5:4 E5:4|G5:8 E5:8|D5:4 G5:4 B5:4 D6:4|C6:8 A5:8" },
form: "IAABAB" },
spin: { name: "Spin Cycle", mood: "Lo-Fi Laundromat", bpm: 84, swing: 0.22, drums: "boombap", bass: "sub", keys: "rhodes", arp: "", lead: "flute", delay: 0.75,
prog: { A: ["Bbmaj7", "Am7", "Gm7", "C9"], B: ["Dm7", "Am7", "Bbmaj7", "C9"] },
bp: "0-----..0-2-....", cp: "x-------.x------",
mel: { A: "F5:4 E5:2 C5:2 D5:8|r:4 C5:2 D5:2 F5:4 A5:4|G5:6 F5:2 E5:4 C5:4|D5:16", B: "A5:6 G5:2 F5:8|E5:4 C5:4 r:8|D5:4 F5:4 A5:4 C6:4|Bb5:16" },
form: "IABA" },
sorrow: { name: "Polka for a Dead Hard Drive", mood: "Static & Sorrow", bpm: 132, drums: "polka", bass: "tuba", keys: "accordion", arp: "", lead: "kazoo", delay: 0, wobble: 1,
prog: { A: ["C", "G7", "C", "F"], B: ["F", "C", "G7", "C"] },
bp: "0.......2.......", cp: "....x-......x-..",
mel: { A: "G5:2 E5:2 C5:2 E5:2 G5:4 r:4|F5:2 D5:2 B4:2 D5:2 F5:4 r:4|E5:2 G5:2 C6:2 G5:2 E5:2 C5:2 E5:4|D5:4 B4:4 C5:8", B: "A5:4 A5:4 F5:8|G5:2 E5:2 C5:4 r:8|D5:2 F5:2 B5:4 A5:2 G5:2 F5:4|E5:4 D5:4 C5:8" },
form: "AABA" },
talkbed: { name: "404 Talk bed", mood: "404 Talk", bpm: 90, drums: "soft", bass: "sub", keys: "rhodes", arp: "", lead: "", delay: 0.75, quiet: 1,
prog: { A: ["Fmaj7", "Em7", "Dm7", "Cmaj7"], B: ["Fmaj7", "Em7", "Dm7", "G6"] },
bp: "0-------0-------", cp: "x-------x-------", mel: {}, form: "AB" },
adbed: { name: "Ad bed", mood: "commercials", bpm: 116, drums: "bounce", bass: "walk", keys: "organ", arp: "glass", lead: "", delay: 0.5, quiet: 1,
prog: { A: ["C", "Am", "F", "G"], B: ["C", "Am", "F", "G"] },
bp: "0.2.0.2.0.2.0.2.", ap: "0.2.4.2.0.2.4.2.", cp: "..x...x...x...x.", mel: {}, form: "A" },
};
// what each section turns on
const SEC = {
I: { d: "intro", b: 0, c: 1, a: 1, l: 0 },
A: { d: 1, b: 1, c: 1, a: 1, l: "A" },
B: { d: 1, b: 1, c: 1, a: 1, l: "B" },
D: { d: 0, b: 0, c: 1, a: 1, l: "A", soft: 1, riser: 1 },
C: { d: 1, b: 1, c: 1, a: 1, l: "A", up: 1 },
};
function parseMel(s) {
const bars = [];
for (const bar of (s || "").split("|")) {
const out = [];
let step = 0;
for (const tok of bar.trim().split(/\s+/)) {
if (!tok) continue;
const [n, d] = tok.split(":");
const len = +d || 1;
if (n !== "r") out.push({ s: step, m: nm(n.replace("~", "")), d: len, gl: n[0] === "~" });
step += len;
}
bars.push(out);
}
return bars;
}
for (const k in TRACKS) { const T = TRACKS[k]; T.id = k; T.melP = {}; for (const s in T.mel) T.melP[s] = parseMel(T.mel[s]); T.chords = {}; for (const s in T.prog) T.chords[s] = T.prog[s].map(chord); }

// A Player schedules one track bar by bar into its own fader.
class Player {
constructor(G, id, dest, startBar) {
const ctx = G.ctx;
this.G = G; this.T = TRACKS[id]; this.id = id;
this.fader = G.g(0, dest || G.music);
this.bus = G.g(this.T.quiet ? 0.6 : 1, this.fader);
this.pump = G.g(1, this.bus); // pads/bass/arps duck under the kick
this.drum = G.g(0.85, this.bus);
this.lead = G.g(1, this.bus);
const T = this.T, beat = 60 / T.bpm;
this.step = beat / 4; this.barDur = beat * 4;
if (T.delay) {
const dl = ctx.createDelay(2); dl.delayTime.value = beat * T.delay;
const fb = G.g(0.32), lp = F(G, "lowpass", 2600, 0.5), wet = G.g(0.22, this.bus);
this.dIn = G.g(1); this.dIn.connect(dl); dl.connect(lp); lp.connect(fb); fb.connect(dl); lp.connect(wet);
}
this.vIn = G.g(1);
const cv = ctx.createConvolver(); cv.buffer = G.ir; this.vIn.connect(cv); cv.connect(G.g(0.32, this.bus));
this.bar = startBar || 0;
this.R = rng((Date.now() ^ (id.length * 7919)) >>> 0);
this.next = 0; this.stopped = false; this.lastLead = 0;
this.formLen = T.form.length * 4;
}
start(at, fadeIn) {
const g = this.fader.gain;
this.next = at;
g.cancelScheduledValues(at); g.setValueAtTime(fadeIn ? 0.0001 : 1, at);
if (fadeIn) g.exponentialRampToValueAtTime(1, at + fadeIn);
return this;
}
stop(at, fade) {
this.stopped = true;
const g = this.fader.gain;
g.cancelScheduledValues(at); g.setValueAtTime(Math.max(0.0001, g.value), at); g.exponentialRampToValueAtTime(0.0001, at + (fade || 0.1));
setTimeout(() => { try { this.fader.disconnect(); } catch (e) { /* gone */ } }, ((fade || 0.1) + 3) * 1000);
}
sectionAt(bar) {
const T = this.T, f = T.form, i = Math.floor(bar / 4);
// after the first pass, loop without the intro
const L = f.length, idx = i < L ? i : (f[0] === "I" ? 1 + ((i - L) % (L - 1)) : i % L);
const nidx = i + 1 < L ? i + 1 : (f[0] === "I" ? 1 + ((i + 1 - L) % (L - 1)) : (i + 1) % L);
return { s: f[idx], next: f[nidx], pass: Math.floor(i / L), inPhrase: bar % 4 };
}
schedule(until) {
while (!this.stopped && this.next < until) { try { this.playBar(this.bar, this.next); } catch (e) { /* keep going */ } this.next += this.barDur; this.bar++; }
}
send(node) { if (this.dIn) node.connect(this.dIn); node.connect(this.vIn); }
playBar(bar, t0) {
const G = this.G, T = this.T, R = this.R, st = this.step;
const { s, next, pass, inPhrase } = this.sectionAt(bar);
const S = SEC[s] || SEC.A;
const harm = s === "B" ? "B" : s === "D" ? (T.chords.B ? "B" : "A") : "A";
const ch = (T.chords[harm] || T.chords.A)[inPhrase];
const at = (i) => t0 + i * st + (i % 2 ? (T.swing || 0) * st : 0) + (T.wobble ? (R() - 0.5) * 0.02 : 0);
const lastBar = inPhrase === 3, fill = lastBar && next !== s;
// drums
const D = DRUMS[T.drums];
if (S.d && D) {
const intro = S.d === "intro";
const k = (D.k2 && (bar % 2)) ? D.k2 : D.k;
for (let i = 0; i < 16; i++) {
if (fill && i >= 12) { DR.snare(G, this.drum, at(i), 0.5 + (i - 12) * 0.15); continue; }
if (k[i] === "x" && !(intro && i % 8)) { DR.kick(G, this.drum, at(i), 1); if (T.pump) this.duck(at(i)); }
if (!intro) {
const sc = D.s[i];
if (sc === "c") DR.clap(G, this.drum, at(i), 1); else if (sc === "s") DR.snare(G, this.drum, at(i), T.drums === "polka" ? 0.6 : 1); else if (sc === "r") DR.rim(G, this.drum, at(i), 1);
if (T.drums === "boombap" && i === 14 && R() < 0.4) DR.snare(G, this.drum, at(i), 0.25);
}
if (D.h && D.h[i] === "x") DR.hat(G, this.drum, at(i), (i % 4 === 2 ? 1 : 0.6) * (0.85 + R() * 0.3), false);
if (!intro && D.o && D.o[i] === "o" && (pass > 0 || s !== "A" || inPhrase % 2)) DR.hat(G, this.drum, at(i), 0.7, true);
}
if (T.drums === "lounge") for (let i = 0; i < 16; i += 2) DR.shaker(G, this.drum, at(i), 0.6);
if (inPhrase === 0 && (s === "C" || (s === "A" && pass > 0 && bar % 16 === 0))) DR.crash(G, this.drum, at(0), 1);
}
// chords
if (S.c) {
const notes = voicing(ch, 64), cp = T.cp;
const KI = KEYS[T.keys];
for (let i = 0; i < 16; i++) {
if (cp[i] !== "x") continue;
let n = 1; while (i + n < 16 && cp[i + n] === "-") n++;
KI(G, this.pump, at(i), notes, n * st, S.soft ? 0.8 : 1, { cut: (T.cut || 1300) * (S.soft ? 0.7 : 1) }, R);
}
}
// bass
if (S.b) {
const bp = (s === "B" && T.bpB) || T.bp, root = 33 + ((ch.pc - 9 + 12) % 12);
const tones = [root, root + ch.iv[1], root + ch.iv[2], root + (ch.iv[3] != null && ch.iv[3] < 12 ? ch.iv[3] : 12)];
for (let i = 0; i < 16; i++) {
const c = bp[i];
if (c === "." || c === "-") continue;
let n = 1; while (i + n < 16 && bp[i + n] === "-") n++;
let m = c === "7" ? root + 12 : tones[+c] != null ? tones[+c] : root;
if (fill && i >= 12 && R() < 0.5) m += 12;
BASS[T.bass](G, this.pump, at(i), m, Math.max(st * 0.9, n * st * 0.95), i % 4 ? 0.8 : 1, R);
}
}
// arp
if (S.a && T.arp && T.ap) {
const base = voicing(ch, 72), spread = base.concat(base.map((x) => x + 12));
for (let i = 0; i < 16; i++) {
const c = T.ap[i];
if (c === "." || c == null) continue;
const node = this.G.g(1, this.pump);
ARP[T.arp](G, node, at(i), spread[+c % spread.length], st, S.soft ? 0.6 : 0.9);
if (i % 4 === 2) this.send(node);
}
}
// lead
if (S.l && T.lead && T.melP[S.l]) {
const ph = T.melP[S.l][inPhrase] || [];
const up = (S.up || (pass % 2 === 1 && s === "A" && R() < 0.5)) ? 12 : 0;
const soft = S.soft ? 0.55 : 1;
for (const nt of ph) {
const node = this.G.g(1, this.lead);
const from = T.glide && this.lastLead && Math.abs(this.lastLead - nt.m) <= 7 && R() < 0.5 ? this.lastLead + up : 0;
LEAD[T.lead](G, node, at(nt.s), nt.m + up, nt.d * st * 0.95, soft, from, R);
this.send(node);
this.lastLead = nt.m;
}
}
// a pad swell leading out of a breakdown
if (S.riser && lastBar) {
const o = O(G, "sawtooth", 110, t0), lp = F(G, "lowpass", 300, 6), e = E(G, t0, this.barDur * 0.9, 0.05, 0, 0.1);
o.frequency.exponentialRampToValueAtTime(440, t0 + this.barDur); lp.frequency.exponentialRampToValueAtTime(5000, t0 + this.barDur);
o.connect(lp); lp.connect(e); e.connect(this.bus); play(o, t0, this.barDur + 0.1);
}
}
duck(t) { const g = this.pump.gain; g.setValueAtTime(1, t); g.linearRampToValueAtTime(0.45, t + 0.01); g.linearRampToValueAtTime(1, t + 0.22); }
}

// ================= state =================
let G = null, timer = 0;
const A = window.OctAudio = {
tracks: TRACKS, get ctx() { return G && G.ctx; }, get G() { return G; }, vols, get voiceMode() { return voiceMode; },
};
function wake() {
if (G) { if (G.ctx.state === "suspended") G.ctx.resume(); return G; }
const AC = window.AudioContext || window.webkitAudioContext;
if (!AC) return null;
G = makeGraph(new AC({ latencyHint: "playback" }), true);
timer = setInterval(pump, 80);
document.addEventListener("visibilitychange", pump);
return G;
}
A.wake = wake;
A.setVol = (k, v) => {
vols[k] = Math.max(0, Math.min(1, v));
LS.set(VOLK[k], String(vols[k]));
if (!G) return;
const t = G.ctx.currentTime;
const node = k === "master" ? G.master : k === "music" ? G.musicVol : k === "sfx" ? G.sfx : G.voice;
node.gain.setTargetAtTime(k === "music" ? vols[k] * 0.8 : vols[k], t, 0.05);
if (k === "voice" && vols.voice === 0) A.hush();
};
A.setVoiceMode = (m) => { voiceMode = m; LS.set("octane-voice-mode", m); if (m === "off") A.hush(); };
const on = () => G && vols.master > 0;
A.on = on;

// ================= music director =================
const mus = { cur: null, want: "", players: [], radioOn: false };
function lookahead() { return document.hidden ? 1.6 : 0.45; }
function pump() {
if (!G) return;
const until = G.ctx.currentTime + lookahead();
for (const p of mus.players) p.schedule(until);
mus.players = mus.players.filter((p) => !p.stopped);
radioPump();
}
function playTrack(id, fade) {
if (!G) return;
if (mus.cur && mus.cur.id === id && !mus.cur.stopped) return;
const t = G.ctx.currentTime + 0.06;
if (mus.cur) mus.cur.stop(t, fade || 2.5);
mus.cur = null;
if (!id) return;
const p = new Player(G, id, G.music, 0).start(t, fade || 2.5);
mus.cur = p;
mus.players.push(p);
p.schedule(t + lookahead());
}
// scene -> track. Priority: finale > chase > car radio > garage > casino > district
const DISTRICT_TRACK = { m: "overture", p: "overture", s: "overture", y: "overture", w: "overture", c: "overture" };
// the trailer drives the music itself: force a track (or "" to hand it back to the scene)
A.force = (id, fade) => {
mus.force = id || "";
if (!G) return;
if (id) { if (mus.want === "@radio") radioExit(); mus.want = "!" + id; if (vols.music > 0 && vols.master > 0) playTrack(id, fade || 0.3); }
else { mus.want = ""; playTrack("", fade || 1.2); }
};
A.scene = (sc) => {
if (!G || mus.force) return;
let want;
if (sc.finale) want = "beer";
else if (sc.chase) want = "chase";
else if (sc.driving) want = "@radio";
else if (sc.garage) want = "overture";
else if (sc.casino) want = "lounge";
else want = DISTRICT_TRACK[sc.district] || "overture";
if (vols.music === 0 || vols.master === 0) want = want === "@radio" ? "@radio" : "";
if (want === mus.want) return;
const was = mus.want;
mus.want = want;
if (want === "@radio") { playTrack("", 1.2); radioEnter(); return; }
if (was === "@radio") radioExit();
playTrack(want, 3);
};
A.nowPlaying = () => (mus.want === "@radio" ? radio.nowName : mus.cur ? mus.cur.T.name : "");

// ================= sound effects: one futuristic OS family, in A =================
// Each has a transient, a tonal body and a tail.
function fm(G, out, t, f, ratio, index, dur, peak, a) {
const c = O(G, "sine", f, t), mo = O(G, "sine", f * ratio, t), mg = G.ctx.createGain();
mg.gain.setValueAtTime(f * index, t); mg.gain.exponentialRampToValueAtTime(Math.max(0.01, f * index * 0.04), t + dur);
mo.connect(mg); mg.connect(c.frequency);
const e = E(G, t, a || 0.002, peak, 0, dur); c.connect(e); e.connect(out); play(c, t, dur + 0.05); play(mo, t, dur + 0.05);
return e;
}
function sweep(G, out, t, f1, f2, dur, peak, type, q) {
const o = O(G, type || "sawtooth", f1, t), b = F(G, "bandpass", f1, q || 4), e = E(G, t, dur * 0.3, peak, 0, dur * 0.7);
o.frequency.exponentialRampToValueAtTime(f2, t + dur); b.frequency.exponentialRampToValueAtTime(f2, t + dur);
o.connect(b); b.connect(e); e.connect(out); play(o, t, dur + 0.05); return e;
}
function thoom(G, out, t, peak) {
const o = O(G, "sine", 110, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.5);
const e = E(G, t, 0.004, peak, 0.05, 0.9); o.connect(e); e.connect(out); play(o, t, 1.1);
const o2 = O(G, "triangle", 55, t), e2 = E(G, t, 0.01, peak * 0.4, 0.1, 1.2); o2.connect(e2); e2.connect(out); play(o2, t, 1.4);
}
function tick(G, out, t, f, peak) { const o = O(G, "square", f, t), b = F(G, "highpass", 1500, 0.7), e = E(G, t, 0.0005, peak, 0, 0.012); o.connect(b); b.connect(e); e.connect(out); play(o, t, 0.03); }
function sparkle(G, out, t, n, base, span, peak) {
for (let i = 0; i < n; i++) fm(G, out, t + i * span / n + Math.random() * 0.02, base * Math.pow(2, [0, 4, 7, 12, 16, 19, 24][i % 7] / 12), 3.01, 0.8, 0.25, peak * (1 - i / (n + 2)));
}
const A4 = 440;
const SFX = {
click(G, o, t) { tick(G, o, t, 2640, 0.035); fm(G, o, t, 1760, 2, 0.4, 0.05, 0.02); },
blip(G, o, t) { fm(G, o, t, A4 * 4, 3.01, 0.6, 0.12, 0.05); fm(G, o, t + 0.06, A4 * 6, 3.01, 0.5, 0.18, 0.04); },
tabOpen(G, o, t) { sweep(G, o, t, 400, 2600, 0.16, 0.05, "sawtooth", 3); tick(G, o, t + 0.15, 3520, 0.04); },
tabClose(G, o, t) { sweep(G, o, t, 2600, 380, 0.14, 0.045, "sawtooth", 3); tick(G, o, t + 0.12, 1760, 0.03); },
buy(G, o, t) { tick(G, o, t, 3000, 0.05); tick(G, o, t + 0.05, 2200, 0.05); fm(G, o, t + 0.08, A4 * 2, 2, 1.2, 0.2, 0.07); fm(G, o, t + 0.14, A4 * 3, 2, 1, 0.3, 0.06); },
cash(G, o, t) { const sc = [0, 2, 4, 7, 9, 12, 14, 16]; sc.forEach((s, i) => fm(G, o, t + i * 0.045, A4 * 2 * Math.pow(2, s / 12), 3.01, 0.9, 0.22, 0.055)); fm(G, o, t + 0.4, A4 * 4 * Math.pow(2, 4 / 12), 3.01, 0.4, 0.8, 0.04); },
contract(G, o, t) { sweep(G, o, t, 300, 5200, 0.13, 0.08, "sawtooth", 6); tick(G, o, t + 0.13, 4000, 0.06); for (const s of [0, 4, 7, 12]) fm(G, o, t + 0.15, A4 * 2 * Math.pow(2, s / 12), 3.5, 1.4, 0.9, 0.045); thoom(G, o, t + 0.13, 0.25); sparkle(G, o, t + 0.3, 5, A4 * 4, 0.4, 0.03); },
trained(G, o, t) {
const ch = [[0, 4, 7], [5, 9, 12], [7, 11, 14], [12, 16, 19]];
ch.forEach((c, i) => { for (const s of c) for (const det of [-8, 8]) { const f = A4 * Math.pow(2, s / 12), os = O(G, "sawtooth", f, t + i * 0.16); os.detune.value = det; const lp = F(G, "lowpass", 2400, 1), e = E(G, t + i * 0.16, 0.02, 0.028, i === 3 ? 0.6 : 0.1, i === 3 ? 0.9 : 0.12); os.connect(lp); lp.connect(e); e.connect(o); play(os, t + i * 0.16, 2); } });
sweep(G, o, t, 200, 4000, 0.5, 0.05, "sawtooth", 2); thoom(G, o, t + 0.48, 0.35); sparkle(G, o, t + 0.5, 7, A4 * 4, 0.6, 0.035);
},
milestone(G, o, t) { [0, 4, 7, 11, 14].forEach((s, i) => fm(G, o, t + i * 0.07, A4 * 2 * Math.pow(2, s / 12), 3.01, 1, 1.2, 0.05)); thoom(G, o, t, 0.3); sparkle(G, o, t + 0.35, 6, A4 * 4, 0.5, 0.025); },
unlock(G, o, t) { tick(G, o, t, 2800, 0.06); tick(G, o, t + 0.04, 2000, 0.06); thoom(G, o, t + 0.06, 0.45); fm(G, o, t + 0.1, A4, 1.5, 2, 1.4, 0.06, 0.05); fm(G, o, t + 0.1, A4 * 1.5, 1.5, 2, 1.4, 0.04, 0.05); },
levelup(G, o, t) { sweep(G, o, t, 220, 1760, 0.4, 0.06, "square", 3); for (const s of [0, 4, 7, 12]) fm(G, o, t + 0.38, A4 * Math.pow(2, s / 12), 2, 1.5, 1, 0.04); },
ring(G, o, t) { for (let k = 0; k < 2; k++) for (let i = 0; i < 6; i++) fm(G, o, t + k * 0.55 + i * 0.06, i % 2 ? A4 * 3 : A4 * 4, 1.41, 0.9, 0.05, 0.035); },
error(G, o, t) { for (const k of [0, 0.13]) for (const f of [110, 116.5]) { const os = O(G, "square", f, t + k), lp = F(G, "lowpass", 900, 2), e = E(G, t + k, 0.004, 0.06, 0.06, 0.04); os.connect(lp); lp.connect(e); e.connect(o); play(os, t + k, 0.15); } },
siren(G, o, t) { const os = O(G, "sine", 660, t); for (let k = 0; k < 4; k++) { os.frequency.linearRampToValueAtTime(k % 2 ? 660 : 990, t + 0.3 * (k + 1)); } const rm = O(G, "sine", 31, t), rg = G.ctx.createGain(); rg.gain.value = 0.5; const e = E(G, t, 0.03, 0.06, 1.1, 0.15); rm.connect(rg.gain); os.connect(rg); rg.connect(e); e.connect(o); play(os, t, 1.35); play(rm, t, 1.35); },
tutorial(G, o, t) { fm(G, o, t, A4 * 2 * Math.pow(2, 4 / 12), 3.01, 0.8, 0.3, 0.05); fm(G, o, t + 0.09, A4 * 3, 3.01, 0.8, 0.5, 0.05); },
chime(G, o, t) { fm(G, o, t, A4 * 2, 3.01, 1, 0.4, 0.05); fm(G, o, t + 0.08, A4 * 3, 3.01, 1, 0.5, 0.045); },
poof(G, o, t) { sweep(G, o, t, 300, 1800, 0.22, 0.06, "triangle", 2); tick(G, o, t, 1200, 0.04); },
bonk(G, o, t) { const os = O(G, "square", 160, t); os.frequency.exponentialRampToValueAtTime(90, t + 0.1); const lp = F(G, "lowpass", 700, 2), e = E(G, t, 0.003, 0.08, 0, 0.12); os.connect(lp); lp.connect(e); e.connect(o); play(os, t, 0.16); },
win(G, o, t) { SFX.cash(G, o, t); fm(G, o, t + 0.35, A4 * 2, 2, 1.5, 0.6, 0.05); },
jackpot(G, o, t) { for (let i = 0; i < 20; i++) fm(G, o, t + i * 0.05, A4 * 2 * Math.pow(2, [0, 4, 7, 12][i % 4] / 12 + Math.floor(i / 8)), 3.01, 0.9, 0.2, 0.05); SFX.trained(G, o, t + 0.9); },
// casino: a reel clunking into place, a card flick, a little chip stack
reel(G, o, t) { tick(G, o, t, 1400, 0.05); thoom(G, o, t, 0.08); fm(G, o, t + 0.01, A4 * 2 * Math.pow(2, 7 / 12), 3.01, 0.6, 0.12, 0.03); },
card(G, o, t) { sweep(G, o, t, 3200, 900, 0.06, 0.03, "triangle", 2); tick(G, o, t + 0.05, 2600, 0.03); },
chip(G, o, t) { for (let i = 0; i < 4; i++) tick(G, o, t + i * 0.045 + Math.random() * 0.01, 3600 + i * 260, 0.035); fm(G, o, t + 0.2, A4 * 4, 3.01, 0.4, 0.15, 0.02); },
lose(G, o, t) { for (const [s, k] of [[0, 0], [-1, 0.18], [-2, 0.36], [-5, 0.54]]) fm(G, o, t + k, A4 * Math.pow(2, s / 12), 1, 0.8, 0.3, 0.04); },
door(G, o, t) { sweep(G, o, t, 120, 60, 0.4, 0.08, "sawtooth", 1); tick(G, o, t + 0.38, 900, 0.05); },
hit(G, o, t) { thoom(G, o, t, 0.35); tick(G, o, t, 1800, 0.05); },
egg(G, o, t) { for (const [f, d] of [[220, 2.4], [221.5, 2.4], [330, 1.6]]) fm(G, o, t, f, 1, 0.3, d, 0.05, 0.02); thoom(G, o, t, 0.18); fm(G, o, t + 0.35, 880, 3.01, 0.5, 1.2, 0.025); },
splash(G, o, t) { for (let i = 0; i < 5; i++) fm(G, o, t + i * 0.03, 600 + Math.random() * 900, 1.3, 1, 0.15, 0.03); },
sizzle(G, o, t) { for (let i = 0; i < 8; i++) tick(G, o, t + i * 0.05 + Math.random() * 0.03, 3000 + Math.random() * 3000, 0.02); },
swing(G, o, t) { sweep(G, o, t, 900, 2500, 0.1, 0.03, "triangle", 2); },
horn(G, o, t) { for (const f of [330, 415]) { const os = O(G, "square", f, t), lp = F(G, "lowpass", 1500, 1), e = E(G, t, 0.01, 0.04, 0.25, 0.08); os.connect(lp); lp.connect(e); e.connect(o); play(os, t, 0.4); } },
heat(G, o, t) { SFX.siren(G, o, t); thoom(G, o, t, 0.2); },
};
const lastSfx = {};
A.sfx = (name, opt) => {
if (!on() || !SFX[name]) return;
const now = performance.now();
if (lastSfx[name] && now - lastSfx[name] < ((opt && opt.gap) || 60)) return;
lastSfx[name] = now;
try {
const out = G.g(opt && opt.gain != null ? opt.gain : 1, G.sfx);
const t = G.ctx.currentTime + 0.01;
SFX[name](G, out, t);
if (name !== "click" && name !== "bonk" && name !== "error") { const s = G.g(0.35, G.fxVerbIn); out.connect(s); }
setTimeout(() => { try { out.disconnect(); } catch (e) { /* gone */ } }, 4000);
} catch (e) { /* best-effort */ }
};
// for render tests
A._sfxInto = (g2, name, out, t) => SFX[name](g2, out, t);

// ---- the signature roast sting: a glitchy vocoder "ooh" or a digital rimshot,
// with a bit-crushed laugh tail. Severity 1 jab, 2 burn, 3 wipeout.
function vocoderOoh(G, o, t, dur, drop) {
const shaper = G.ctx.createWaveShaper(); shaper.curve = G.crushCurve;
const gate = G.ctx.createGain(); gate.gain.setValueAtTime(1, t);
for (let k = 0; k < 6; k++) { gate.gain.setValueAtTime(k % 2 ? 0.15 : 1, t + 0.18 + k * 0.045); }
gate.gain.setValueAtTime(1, t + 0.45);
for (const [f0, fmt] of [[196, 380], [247, 900], [294, 2400]]) {
const s = O(G, "sawtooth", f0, t); s.frequency.exponentialRampToValueAtTime(f0 * drop, t + dur);
const b1 = F(G, "bandpass", 350, 8), b2 = F(G, "bandpass", fmt, 9);
b1.frequency.setValueAtTime(320, t); b1.frequency.linearRampToValueAtTime(420, t + dur);
const e = E(G, t, 0.06, 0.16, dur - 0.2, 0.2);
s.connect(b1); s.connect(b2); b1.connect(e); b2.connect(e); play(s, t, dur + 0.1);
e.connect(shaper);
}
shaper.connect(gate); gate.connect(o);
}
function digiRim(G, o, t) {
fm(G, o, t, 196, 1.4, 2, 0.16, 0.3); tick(G, o, t, 2500, 0.06);
fm(G, o, t + 0.16, 147, 1.4, 2, 0.16, 0.3); tick(G, o, t + 0.16, 2200, 0.06);
fm(G, o, t + 0.34, 3520, 1.41, 3, 0.9, 0.05); fm(G, o, t + 0.34, 5280, 1.73, 2, 0.7, 0.03);
}
function crushLaugh(G, o, t) {
const sh = G.ctx.createWaveShaper(); sh.curve = G.crushCurve; sh.connect(o);
for (let v = 0; v < 3; v++) { const f = 260 + v * 70; for (let k = 0; k < 5; k++) { const os = O(G, "square", f * (1 - k * 0.05), t + v * 0.05 + k * 0.12), b = F(G, "bandpass", 1100 + v * 200, 3), e = E(G, t + v * 0.05 + k * 0.12, 0.005, 0.07, 0.03, 0.05); os.connect(b); b.connect(e); e.connect(sh); play(os, t + v * 0.05 + k * 0.12, 0.1); } }
}
let lastSting = 0;
A.roastSting = (sev) => {
if (!on()) return;
try {
const out = G.g(0.9, G.sfx), t = G.ctx.currentTime + 0.01;
const v = Math.random();
if (sev >= 3) { vocoderOoh(G, out, t, 1.0, 0.6); digiRim(G, out, t + 0.75); crushLaugh(G, out, t + 1.2); thoom(G, out, t, 0.3); }
else if (sev === 2) { if (v < 0.5) { vocoderOoh(G, out, t, 0.9, 0.7); crushLaugh(G, out, t + 0.8); } else { digiRim(G, out, t); vocoderOoh(G, out, t + 0.5, 0.8, 0.72); } }
else if (v < 0.6) digiRim(G, out, t); else { vocoderOoh(G, out, t, 0.6, 0.8); }
out.connect(G.g(0.3, G.fxVerbIn));
lastSting = performance.now();
setTimeout(() => { try { out.disconnect(); } catch (e) { /* gone */ } }, 4000);
} catch (e) { /* best-effort */ }
};
// "Hold my beer." sting: a can cracks, a glass chord rises, a bass drop lands
A.beerSting = () => {
if (!on()) return;
try {
const out = G.g(0.9, G.sfx), t = G.ctx.currentTime + 0.01;
const s = N(G), b = F(G, "bandpass", 3500, 1.2), e = E(G, t, 0.002, 0.25, 0.02, 0.25); s.connect(b); b.connect(e); e.connect(out); play(s, t, 0.3);
tick(G, out, t, 1800, 0.08);
for (let i = 0; i < 12; i++) fm(G, out, t + 0.1 + i * 0.03, 1800 + Math.random() * 2400, 1.3, 0.6, 0.06, 0.015);
sweep(G, out, t + 0.2, 220, 1760, 0.9, 0.05, "sawtooth", 3);
for (const s2 of [0, 7, 12, 16]) fm(G, out, t + 1.0, 220 * Math.pow(2, s2 / 12), 2, 1.2, 1.4, 0.04);
thoom(G, out, t + 1.0, 0.45);
out.connect(G.g(0.4, G.fxVerbIn));
setTimeout(() => { try { out.disconnect(); } catch (e) { /* gone */ } }, 5000);
} catch (e) { /* best-effort */ }
};

// ---- the classic roast stingers from the polish pass, now through the SFX bus ----
function note(type, f, t0, dur, peak, opt, out) {
const o = O(G, type, f, t0), g = G.ctx.createGain();
if (opt && opt.to) o.frequency.exponentialRampToValueAtTime(opt.to, t0 + dur);
if (opt && opt.vib) vib(G, o, t0, opt.vib, f * 0.03, 0.01).start(t0);
let node = o;
if (opt && opt.lp) { const b = F(G, "lowpass", opt.lp, opt.q || 1); if (opt.lp2) b.frequency.linearRampToValueAtTime(opt.lp2, t0 + dur); o.connect(b); node = b; }
if (opt && opt.bp) { const b = F(G, "bandpass", opt.bp, opt.q || 4); node.connect(b); node = b; }
const a = (opt && opt.a) || 0.01;
g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(peak, t0 + a); g.gain.setValueAtTime(peak, t0 + Math.max(a, dur - 0.06)); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.05);
node.connect(g); g.connect(out); o.start(t0); o.stop(t0 + dur + 0.1);
}
function hiss(t0, dur, peak, type, f, q, f2, out) {
const s = N(G), b = F(G, type, f, q || 1), g = G.ctx.createGain();
if (f2) b.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(peak, t0 + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
s.connect(b); b.connect(g); g.connect(out); play(s, t0, dur);
}
const CLASSIC = {
rimshot: (o, at) => { note("sine", 190, at(0), 0.16, 0.5, { to: 110 }, o); hiss(at(0), 0.05, 0.25, "bandpass", 1800, 2, 0, o); note("sine", 150, at(0.16), 0.16, 0.5, { to: 85 }, o); hiss(at(0.16), 0.05, 0.22, "bandpass", 1500, 2, 0, o); hiss(at(0.36), 0.9, 0.2, "highpass", 6500, 0.7, 0, o); },
trombone: (o, at) => { [293.7, 277.2, 261.6].forEach((f, i) => note("sawtooth", f, at(i * 0.38), 0.34, 0.18, { lp: 500, lp2: 1400, q: 3, a: 0.04 }, o)); note("sawtooth", 246.9, at(1.14), 1.0, 0.18, { lp: 1400, lp2: 400, q: 3, a: 0.04, vib: 6, to: 233 }, o); },
airhorn: (o, at) => { for (const [t0, d] of [[0, 0.16], [0.22, 0.16], [0.44, 0.6]]) for (const f of [415, 420, 523, 528]) note("sawtooth", f, at(t0), d, 0.07, { lp: 3200, a: 0.006 }, o); },
scratch: (o, at) => { for (const t0 of [0, 0.2]) { note("sawtooth", 180, at(t0), 0.09, 0.16, { to: 900, lp: 2500 }, o); note("sawtooth", 900, at(t0 + 0.09), 0.09, 0.16, { to: 150, lp: 2500 }, o); } },
ooh: (o, at) => { for (let i = 0; i < 9; i++) { const f = 190 + Math.random() * 120; note(i % 2 ? "sawtooth" : "triangle", f, at(Math.random() * 0.08), 1.3, 0.05, { to: f * 0.72, bp: 520, q: 5, a: 0.18, vib: 4 + Math.random() * 3 }, o); } },
micdrop: (o, at) => { note("sine", 90, at(0), 0.4, 0.7, { to: 32 }, o); hiss(at(0), 0.35, 0.3, "lowpass", 400, 1, 0, o); note("sine", 2350, at(0.15), 0.9, 0.04, { vib: 7, a: 0.3 }, o); },
laugh: (o, at) => { for (let v = 0; v < 5; v++) { const f = 180 + v * 45 + Math.random() * 30, n = 4 + Math.floor(Math.random() * 3), off = Math.random() * 0.15; for (let k = 0; k < n; k++) note("sawtooth", f * (1 - k * 0.04), at(off + k * 0.15), 0.09, 0.045, { bp: 900 + v * 120, q: 4, a: 0.01 }, o); } },
};
A.classic = (k, delay) => {
if (!on() || !CLASSIC[k]) return;
try { const o = G.g(0.8, G.sfx), base = G.ctx.currentTime + (delay || 0); CLASSIC[k](o, (d) => base + d); setTimeout(() => { try { o.disconnect(); } catch (e) { /* gone */ } }, 5000); } catch (e) { /* best-effort */ }
};

// ================= ambience: tonal beds and detailed one-shots, no static =================
const amb = { beds: {}, t: 0, step: 0, engine: null, neon: null, rain: null, lastDistrict: "" };
// district beds are quiet chords + a pitched city hum with slow movement
const BEDS = {
m: { notes: [45, 52, 57, 64], hum: 55, cut: 700 },
p: { notes: [47, 54, 59, 66], hum: 61.7, cut: 900 },
s: { notes: [48, 55, 60, 64], hum: 49, cut: 600 },
y: { notes: [38, 45, 50, 57], hum: 41.2, cut: 500 },
w: { notes: [40, 47, 52, 59], hum: 46.2, cut: 650 },
c: { notes: [45, 48, 52, 57], hum: 55, cut: 800 },
};
function bed(c) {
if (amb.beds[c]) return amb.beds[c];
const B = BEDS[c] || BEDS.m, ctx = G.ctx, t = ctx.currentTime;
const out = G.g(0, G.amb);
const lp = F(G, "lowpass", B.cut, 0.8); lp.connect(out);
const lfo = O(G, "sine", 0.05 + Math.random() * 0.04, t), lg = G.g(B.cut * 0.4); lfo.connect(lg); lg.connect(lp.frequency); lfo.start(t);
if (0) for (const m of B.notes) { const o = O(G, "triangle", mtof(m), t); o.detune.value = (Math.random() - 0.5) * 10; const g = G.g(0.012, lp); o.connect(g); o.start(t); }
// city hum: a pitched mains-ish tone with gentle beating, not noise
for (const [h, a] of [[1, 0.02], [2, 0.012], [3, 0.006]]) { const o = O(G, "sine", B.hum * h, t), o2 = O(G, "sine", B.hum * h * 1.004, t), g = G.g(a, out); o.connect(g); o2.connect(g); o.start(t); o2.start(t); }
amb.beds[c] = out;
return out;
}
function oneShot(kind, pan, dist) {
const ctx = G.ctx, t = ctx.currentTime + 0.02;
const p = ctx.createStereoPanner ? ctx.createStereoPanner() : G.g(1);
if (p.pan) p.pan.value = Math.max(-1, Math.min(1, pan || 0));
const g = G.g(Math.max(0.05, 1 - (dist || 0)), p); p.connect(G.amb);
const vs = G.g(0.4 + (dist || 0) * 0.6, G.fxVerbIn); g.connect(vs);
const o = g;
if (kind === "drip") { const f = 1200 + Math.random() * 1600, os = O(G, "sine", f, t); os.frequency.exponentialRampToValueAtTime(f * 1.9, t + 0.05); const e = E(G, t, 0.002, 0.05, 0, 0.12); os.connect(e); e.connect(o); play(os, t, 0.2); }
else if (kind === "clank") { const f = 180 + Math.random() * 300; fm(G, o, t, f, 2.76, 3, 0.9, 0.06); fm(G, o, t + 0.02, f * 1.6, 1.41, 2, 0.6, 0.03); }
else if (kind === "siren") { const os = O(G, "sine", 700, t), lp = F(G, "lowpass", 1400, 0.7); for (let k = 0; k < 6; k++) os.frequency.linearRampToValueAtTime(k % 2 ? 700 : 960, t + 0.55 * (k + 1)); const e = E(G, t, 0.8, 0.018, 1.6, 1.0); os.connect(lp); lp.connect(e); e.connect(o); play(os, t, 3.5); }
else if (kind === "drone") { const f = 180 + Math.random() * 60; for (const r of [1, 1.012, 2.01]) { const os = O(G, "sawtooth", f * r, t), b = F(G, "bandpass", f * 4, 6); os.frequency.linearRampToValueAtTime(f * r * 0.9, t + 4); const e = E(G, t, 1.4, 0.016, 1.0, 1.6); os.connect(b); b.connect(e); e.connect(o); play(os, t, 4.2); } if (p.pan) { p.pan.setValueAtTime(-0.9, t); p.pan.linearRampToValueAtTime(0.9, t + 4); } }
else if (kind === "car") { const f = 62 + Math.random() * 20, os = O(G, "sawtooth", f * 1.12, t), lp = F(G, "lowpass", 380, 1.2); os.frequency.linearRampToValueAtTime(f * 0.88, t + 2.4); const e = E(G, t, 1.1, 0.06, 0.1, 1.2); os.connect(lp); lp.connect(e); e.connect(o); play(os, t, 2.6); if (p.pan) { p.pan.setValueAtTime(-1, t); p.pan.linearRampToValueAtTime(1, t + 2.4); } }
else if (kind === "horn") { for (const f of [349, 440]) { const os = O(G, "square", f * (0.97 + Math.random() * 0.06), t), lp = F(G, "lowpass", 1100, 1), e = E(G, t, 0.01, 0.018, 0.22, 0.1); os.connect(lp); lp.connect(e); e.connect(o); play(os, t, 0.4); } }
else if (kind === "whistle") { const os = O(G, "sine", 640, t); os.frequency.linearRampToValueAtTime(820, t + 1.2); os.frequency.linearRampToValueAtTime(700, t + 2.4); vib(G, os, t, 4, 8, 0.4).start(t); const e = E(G, t, 0.8, 0.012, 0.6, 1.0); os.connect(e); e.connect(o); play(os, t, 2.6); }
else if (kind === "servers") { for (const m of [69, 76, 81]) fm(G, o, t + Math.random() * 0.3, mtof(m), 2, 0.4, 2.2, 0.01, 0.6); }
else if (kind === "step") { const os = O(G, "sine", 95 + Math.random() * 25, t); os.frequency.exponentialRampToValueAtTime(55, t + 0.06); const e = E(G, t, 0.002, 0.09, 0, 0.07); os.connect(e); e.connect(o); play(os, t, 0.1); tick(G, o, t, 1400 + Math.random() * 600, 0.012); }
else if (kind === "plink") { const f = 2000 + Math.random() * 2500, os = O(G, "sine", f, t), e = E(G, t, 0.001, 0.02, 0, 0.05); os.connect(e); e.connect(o); play(os, t, 0.08); }
setTimeout(() => { try { p.disconnect(); } catch (e) { /* gone */ } }, 6000);
}
A.oneShot = (k, pan, dist) => { if (on()) try { oneShot(k, pan, dist); } catch (e) { /* best-effort */ } };
const SHOTS = { m: ["horn", "clank", "car"], p: ["servers", "car", "horn"], s: ["drip", "drip", "drip", "horn"], y: ["clank", "clank", "car"], w: ["car", "car", "horn"], c: ["servers", "servers", "clank"] };
// Called every frame. env: { district, moving, driving, rain, crowd (0..1), neon (0..1 closeness), walkers: [{pan, dist}] }
A.tick = (dt, env) => {
if (!on()) return;
const ctx = G.ctx;
// beds crossfade
for (const c of Object.keys(BEDS)) {
const want = c === env.district ? (env.inside ? 0.3 : 1) : 0;
if (!amb.beds[c] && !want) continue;
const g = bed(c).gain;
g.value += (want - g.value) * Math.min(1, dt * 0.8);
}
// detailed one-shots, a few per minute
amb.t -= dt;
if (amb.t <= 0) {
amb.t = 4 + Math.random() * 9;
const list = SHOTS[env.district] || SHOTS.m;
oneShot(list[Math.floor(Math.random() * list.length)], Math.random() * 1.6 - 0.8, 0.4 + Math.random() * 0.5);
}
// crowd murmur: soft pitched babble when people are around
if (env.crowd > 0.05 && Math.random() < dt * env.crowd * 0.8) A.babble("crowd" + Math.floor(Math.random() * 9), 1 + Math.floor(Math.random() * 3), Math.random() * 1.6 - 0.8, 0.75 + Math.random() * 0.2);
// passerby footsteps
if (env.walkers) for (const w of env.walkers) { w.acc = (w.acc || 0); if (Math.random() < dt * 2.4) oneShot("step", w.pan, Math.min(0.95, 0.55 + w.dist * 0.08)); }
// your footsteps
amb.step -= dt;
if (env.moving && !env.driving && amb.step <= 0) { amb.step = 0.3; oneShot("step", (Math.random() - 0.5) * 0.2, 0.35); }
// neon buzz near signs: a 120 Hz harmonic hum, tonal
if (!amb.neon) {
amb.neon = G.g(0, G.amb);
const t = ctx.currentTime;
for (const [f, a] of [[120, 0.5], [240, 0.3], [360, 0.15], [480, 0.08]]) { const o = O(G, "sawtooth", f, t), lp = F(G, "lowpass", 900, 1), g = G.g(a * 0.006, amb.neon); o.connect(lp); lp.connect(g); o.start(t); }
}
amb.neon.gain.setTargetAtTime(Math.max(0, Math.min(1, env.neon || 0)) * 0.7, ctx.currentTime, 0.3);
// rain only where it rains: soft low wash + droplet plinks
if (!amb.rain) {
const s = N(G), lp = F(G, "lowpass", 900, 0.5), hp = F(G, "highpass", 200, 0.5);
amb.rain = G.g(0, G.amb); s.connect(hp); hp.connect(lp); lp.connect(amb.rain); s.start();
}
amb.rain.gain.setTargetAtTime(env.rain ? 0.035 : 0, ctx.currentTime, 0.8);
if (env.rain && Math.random() < dt * 9) oneShot("plink", Math.random() * 2 - 1, 0.5 + Math.random() * 0.4);
// engine when driving: a tuned, filtered hum
if (env.driving && !amb.engine) {
const t = ctx.currentTime, o = O(G, "sawtooth", 52, t), o2 = O(G, "square", 26, t), lp = F(G, "lowpass", 320, 1.5), g = G.g(0.05, G.amb);
const l = O(G, "sine", 9, t), lg = G.g(6); l.connect(lg); lg.connect(o.frequency); l.start(t);
o.connect(lp); o2.connect(lp); lp.connect(g); o.start(t); o2.start(t);
amb.engine = { o, o2, l, g };
} else if (!env.driving && amb.engine) {
const e = amb.engine, t = ctx.currentTime; e.g.gain.setTargetAtTime(0, t, 0.1); setTimeout(() => { try { e.o.stop(); e.o2.stop(); e.l.stop(); } catch (er) { /* gone */ } }, 600); amb.engine = null;
}
if (amb.engine) { const f = env.moving ? 74 : 50; amb.engine.o.frequency.setTargetAtTime(f, ctx.currentTime, 0.3); amb.engine.o2.frequency.setTargetAtTime(f / 2, ctx.currentTime, 0.3); }
};

// ---- gibberish voice blips (Animal Crossing style), pitched per character ----
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
A.hash = hashStr;
A.babble = (who, syllables, pan, dist) => {
if (!on() || vols.voice === 0) return;
try {
const ctx = G.ctx, h = hashStr(who), base = 150 + (h % 260), t0 = ctx.currentTime + 0.02;
const p = ctx.createStereoPanner ? ctx.createStereoPanner() : G.g(1);
if (p.pan) p.pan.value = Math.max(-1, Math.min(1, pan || 0));
const g = G.g(Math.max(0.03, (1 - (dist || 0)) * 0.9), p); p.connect(G.voice);
const fmt = 700 + (h >> 8) % 900, n = Math.min(40, syllables || 6), R = rng(h ^ Date.now());
for (let i = 0; i < n; i++) {
const t = t0 + i * (0.075 + ((h >> 4) % 4) * 0.01) + R() * 0.012, f = base * Math.pow(2, (Math.floor(R() * 7) - 3) / 12);
const o = O(G, (h & 1) ? "square" : "triangle", f, t), b = F(G, "bandpass", fmt, 3), e = E(G, t, 0.006, 0.06, 0.02, 0.03);
o.connect(b); b.connect(e); e.connect(g); play(o, t, 0.08);
}
setTimeout(() => { try { p.disconnect(); } catch (e) { /* gone */ } }, n * 100 + 1000);
} catch (e) { /* best-effort */ }
};

// ================= voices: Workers AI TTS through an effects chain =================
let PACK = null, packIdx = null, VOICES = {};
A.setPack = (j) => { PACK = j; VOICES = (j && j.voices) || {}; };
async function loadIndex() {
if (packIdx) return packIdx;
packIdx = fetch("/audio/octane/index.json", { cache: "force-cache" }).then((r) => (r.ok ? r.json() : {})).then((j) => new Set(j.files || [])).catch(() => new Set());
return packIdx;
}
async function sha(s) { const b = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s)); return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join(""); }
const clipCache = new Map();
let ttsBlocked = 0;
A.clipKey = async (sp, text) => (await sha(sp + "|" + text)).slice(0, 16);
async function getClip(sp, text) {
const k = sp + "|" + text;
if (clipCache.has(k)) return clipCache.get(k);
const p = (async () => {
const idx = await loadIndex(), key = (await sha(k)).slice(0, 16);
let url = idx.has(key) ? "/audio/octane/" + key + ".mp3" : null;
if (!url) {
if (Date.now() < ttsBlocked) return null;
url = "/api/world/tts?s=" + encodeURIComponent(sp) + "&t=" + encodeURIComponent(text);
}
const r = await fetch(url);
if (r.status === 429) { ttsBlocked = Date.now() + 10 * 60000; return null; }
if (!r.ok) return null;
const buf = await r.arrayBuffer();
return await new Promise((res, rej) => G.ctx.decodeAudioData(buf, res, rej));
})().catch(() => null);
clipCache.set(k, p);
if (clipCache.size > 160) clipCache.delete(clipCache.keys().next().value);
return p;
}
A.prefetch = (who, text) => { const V = VOICES[who] || VOICES.herald; if (G && V) getClip(V.sp, text); };
// Build the per-character effects chain. Returns { input, extra(start,dur), done() }.
function chain(V, dest, dur) {
const ctx = G.ctx, t = ctx.currentTime, fx = V.fx || {};
const input = G.g(1);
let node = input;
const link = (n) => { node.connect(n); node = n; return n; };
if (fx.band) { link(F(G, "highpass", fx.band[0], 0.7)); link(F(G, "lowpass", fx.band[1], 0.7)); }
if (fx.peak) { const p = F(G, "peaking", fx.peak[0], 1); p.gain.value = fx.peak[1]; link(p); }
if (fx.drive) { const s = ctx.createWaveShaper(); s.curve = G.driveCurve; const pre = G.g(fx.drive); link(pre); link(s); link(G.g(0.7)); }
if (fx.crush) { const s = ctx.createWaveShaper(); s.curve = G.crushCurve; const dry = G.g(1 - fx.crush), wet = G.g(fx.crush), m = G.g(1); node.connect(dry); node.connect(s); s.connect(wet); dry.connect(m); wet.connect(m); node = m; }
if (fx.ring) { const rg = G.g(0), o = O(G, "sine", fx.ring[0], t), dry = G.g(1 - fx.ring[1]), wet = G.g(fx.ring[1]), m = G.g(1); o.connect(rg.gain); o.start(t); o.stop(t + dur + 2); node.connect(rg); rg.connect(wet); node.connect(dry); dry.connect(m); wet.connect(m); node = m; }
if (fx.trem) { const tg = G.g(1 - fx.trem[1]), o = O(G, "sine", fx.trem[0], t), og = G.g(fx.trem[1]); o.connect(og); og.connect(tg.gain); o.start(t); o.stop(t + dur + 2); link(tg); }
const out = G.g(fx.gain || 1, dest);
node.connect(out);
if (fx.delay) { const d = ctx.createDelay(1), fb = G.g(fx.delay[1]), w = G.g(fx.delay[2], dest); d.delayTime.value = fx.delay[0]; node.connect(d); d.connect(fb); fb.connect(d); d.connect(w); }
if (fx.verb) { const s = G.g(fx.verb, dest === G.voice ? G.vVerbIn : dest); if (dest === G.voice) node.connect(s); else { const cv = ctx.createConvolver(); cv.buffer = G.irShort; node.connect(cv); cv.connect(s); } }
if (fx.buzz) { const o = O(G, "sawtooth", fx.buzz[0], t), lp = F(G, "lowpass", 1200, 1), g = G.g(0); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(fx.buzz[1], t + 0.05); g.gain.setValueAtTime(fx.buzz[1], t + dur); g.gain.linearRampToValueAtTime(0, t + dur + 0.1); o.connect(lp); lp.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.3); for (let i = 0; i < 4; i++) tick(G, out, t + Math.random() * dur, 3000 + Math.random() * 3000, 0.03); }
if (fx.squeak) { const o = O(G, "sine", 1800, t + dur), e = E(G, t + dur, 0.01, 0.04, 0, 0.12); o.frequency.exponentialRampToValueAtTime(3200, t + dur + 0.1); o.connect(e); e.connect(out); play(o, t + dur, 0.2); }
if (fx.comms) { tick(G, out, t, 2400, 0.03); tick(G, out, t + dur + 0.02, 1800, 0.025); }
return { input, out };
}
// one voice at a time: a new line cuts the old one
let cur = null, speakSeq = 0;
function stopCur() {
if (cur) { try { const c = cur; c.out.gain.setTargetAtTime(0, G.ctx.currentTime, 0.04); setTimeout(() => { try { c.src.stop(); c.out.disconnect(); } catch (e) { /* gone */ } }, 200); } catch (e) { /* gone */ } cur = null; }
if (window.speechSynthesis) try { speechSynthesis.cancel(); } catch (e) { /* none */ }
}
A.hush = stopCur;
function fallbackSpeak(V, text, onend) {
const S = window.speechSynthesis;
if (!S || !window.SpeechSynthesisUtterance) { if (onend) setTimeout(onend, 300); return; }
try {
const u = new SpeechSynthesisUtterance(text), fb = V.fb || {};
u.pitch = fb.pitch != null ? fb.pitch : 1; u.rate = fb.rate != null ? fb.rate : 1; u.volume = Math.min(1, vols.voice * vols.master * 2.2);
const vs = S.getVoices().filter((v) => /^en/i.test(v.lang));
if (vs.length) u.voice = vs[(fb.pick || 0) % vs.length];
u.onend = () => { if (onend) onend(); };
u.onerror = () => { if (onend) onend(); };
S.speak(u);
} catch (e) { if (onend) onend(); }
}
// speak(who, text, {dest:"radio"|"voice", pan, dist, rate})
A.speak = (who, text, opt) => new Promise((resolve) => {
opt = opt || {};
// the trailer narrates with opt.force and holds everyone else's voice (A.voiceLock) meanwhile
if (!G || !text || vols.voice === 0 || vols.master === 0 || (voiceMode === "off" && !opt.radio && !opt.force) || (A.voiceLock && !opt.force)) return resolve(false);
const V = VOICES[who] || VOICES.npc || { sp: "orion", rate: 1, fx: {} };
const seq = ++speakSeq;
if (!opt.radio) stopCur();
getClip(V.sp, text).then((buf) => {
if (seq !== speakSeq && !opt.radio) return resolve(false);
if (!buf) { fallbackSpeak(V, text, () => resolve(true)); return; }
const rate = (opt.rate || 1) * (V.rate || 1), dur = buf.duration / rate;
const dest = opt.radio ? G.radio : G.voice;
const p = G.ctx.createStereoPanner && opt.pan ? G.ctx.createStereoPanner() : null;
const dg = G.g(opt.dist != null ? Math.max(0.15, 1 - opt.dist) : 1, dest);
if (p) { p.pan.value = opt.pan; p.connect(dg); }
const ch = chain(V, p || dg, dur);
const src = G.ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
src.connect(ch.input);
const c = { src, out: ch.out };
if (!opt.radio) cur = c; else radio.srcs.add(c);
src.onended = () => { if (cur === c) cur = null; radio.srcs.delete(c); resolve(true); };
src.start();
}).catch(() => resolve(false));
});

// ================= catchphrases =================
A.catchphrase = (who, riff) => {
const C = PACK && PACK.catch && PACK.catch[who];
if (!C) return "";
return riff && C.riffs && C.riffs.length ? C.riffs[Math.floor(Math.random() * C.riffs.length)] : C.main;
};
let lastBeer = 0;
// The Herald's line. kind: "login" | "reckless" | "roast" | "milestone" | "finale"
A.beer = (kind, force) => {
const now = Date.now();
if (!force && now - lastBeer < 150000) return "";
lastBeer = now;
const C = PACK && PACK.catch && PACK.catch.herald;
if (!C) return "";
const line = Math.random() < 0.22 && C.riffs ? C.riffs[Math.floor(Math.random() * C.riffs.length)] : C.main;
A.beerSting();
setTimeout(() => A.speak("heraldBeer", line), 650);
return line;
};

// ================= car radio =================
const STATIONS = [
{ id: "khaos", name: "KHAOS FM 66.6", tag: "synth-pop bangers", list: ["neon", "glitter", "beer", "plaza"], dj: "djKhaos" },
{ id: "lofi", name: "Lo-Fi Laundromat 88.1", tag: "chill beats to launder money to", list: ["canal", "spin", "garage"], dj: "djLofi" },
{ id: "talk", name: "404 Talk 104.4", tag: "news, nonsense and ads", list: ["talkbed"], dj: "djTalk", talk: 1 },
{ id: "sorrow", name: "Static & Sorrow 13.0", tag: "the worst station in the city", list: ["sorrow"], dj: "djSorrow" },
];
const radio = { srcs: new Set(), idx: +(LS.get("octane-radio") || 0) % STATIONS.length, active: false, st: {}, player: null, bed: null, busy: false, nowName: "", lastAds: [], seq: 0, onChange: null };
A.stations = STATIONS;
function stState(id) { return radio.st[id] || (radio.st[id] = { song: Math.floor(Math.random() * 3), bar: 0, phase: "song", adsSince: 0 }); }
function radioEnter() {
if (!G) return;
radio.active = true;
G.carLP.frequency.setTargetAtTime(3400, G.ctx.currentTime, 0.2);
G.carHP.frequency.setTargetAtTime(140, G.ctx.currentTime, 0.2);
G.carPk.gain.setTargetAtTime(5, G.ctx.currentTime, 0.2);
tune(radio.idx, true);
}
function radioExit() {
radio.active = false;
radio.seq++;
const t = G.ctx.currentTime;
G.carLP.frequency.setTargetAtTime(18000, t, 0.4); G.carHP.frequency.setTargetAtTime(20, t, 0.4); G.carPk.gain.setTargetAtTime(0, t, 0.4);
radioStopAudio(1.5);
}
function radioStopAudio(fade) {
const t = G.ctx.currentTime;
if (radio.player) {
const S = stState(STATIONS[radio.idx].id);
if (S.phase === "song") S.bar = Math.max(0, radio.player.bar - 1);
radio.player.stop(t, fade); radio.player = null;
}
if (radio.bed) { radio.bed.stop(t, fade); radio.bed = null; }
for (const c of radio.srcs) { try { c.out.gain.setTargetAtTime(0, t, 0.05); c.src.stop(t + 0.3); } catch (e) { /* gone */ } }
radio.srcs.clear();
radio.busy = false;
}
function staticBurst() {
const t = G.ctx.currentTime, s = N(G), b = F(G, "bandpass", 2200, 0.8), e = E(G, t, 0.005, 0.12, 0.18, 0.12);
s.connect(b); b.connect(e); e.connect(G.radio); play(s, t, 0.4);
const o = O(G, "sine", 1200, t); o.frequency.exponentialRampToValueAtTime(400, t + 0.3); const oe = E(G, t, 0.005, 0.03, 0.15, 0.1); o.connect(oe); oe.connect(G.radio); play(o, t, 0.35);
}
function tune(i, first) {
radioStopAudio(0.3);
radio.seq++;
radio.idx = (i + STATIONS.length) % STATIONS.length;
LS.set("octane-radio", String(radio.idx));
if (on()) staticBurst();
const S = STATIONS[radio.idx];
if (radio.onChange) radio.onChange(S, first);
// resume where this station left off
const st = stState(S.id);
const seq = radio.seq;
setTimeout(() => { if (seq === radio.seq && radio.active) runStation(); }, 450);
}
A._dbg = () => ({ active: radio.active, idx: radio.idx, seq: radio.seq, want: mus.want, players: mus.players.map((p) => p.id + (p.stopped ? "x" : "")) });
A.radioNext = (d) => { if (radio.active) tune(radio.idx + (d || 1)); };
A.radioStation = () => STATIONS[radio.idx];
A.onRadio = (fn) => { radio.onChange = fn; };
function radioPlay(id, bar) {
const t = G.ctx.currentTime + 0.05, p = new Player(G, id, G.radio, bar || 0).start(t, 0.6);
mus.players.push(p);
p.schedule(t + lookahead());
return p;
}
const SONG_BARS = 32;
async function runStation() {
const S = STATIONS[radio.idx], st = stState(S.id), seq = radio.seq;
const alive = () => seq === radio.seq && radio.active;
if (S.talk) {
// talk radio: the DJ and the ads, over a soft bed
radio.bed = radioPlay("talkbed", 0);
radio.bed.bus.gain.value = 0.35;
radio.nowName = S.name;
while (alive()) {
const r = Math.random();
if (r < 0.45) await djLine(S, "news", alive); else await playAd(alive);
if (!alive()) return;
await wait(1500 + Math.random() * 2000, alive);
}
return;
}
while (alive()) {
if (st.phase === "song") {
const id = S.list[st.song % S.list.length];
radio.nowName = `${S.name}: "${TRACKS[id].name}"`;
if (radio.onChange) radio.onChange(S, false, TRACKS[id].name);
radio.player = radioPlay(id, st.bar);
const p = radio.player;
while (alive() && p.bar < SONG_BARS) await wait(500, alive);
if (!alive()) return;
p.stop(G.ctx.currentTime, 2.5);
radio.player = null;
st.bar = 0; st.song++; st.phase = "break";
}
if (st.phase === "break") {
radio.nowName = S.name + ": ad break";
await wait(1200, alive);
if (!alive()) return;
await djLine(S, "id", alive);
const n = S.id === "sorrow" ? 1 : 1 + (Math.random() < 0.4 ? 1 : 0);
for (let k = 0; k < n && alive(); k++) await playAd(alive);
if (!alive()) return;
if (Math.random() < 0.6) await djLine(S, "outro", alive);
st.phase = "song";
}
}
}
function wait(ms, alive) { return new Promise((res) => { const t0 = Date.now(); const iv = setInterval(() => { if (!alive() || Date.now() - t0 >= ms) { clearInterval(iv); res(); } }, 100); }); }
async function djLine(S, kind, alive) {
const D = PACK && PACK.dj && PACK.dj[S.id];
const list = D && D[kind];
if (!list || !list.length) return;
const line = list[Math.floor(Math.random() * list.length)];
if (radio.onChange) radio.onChange(S, false, null, line);
await A.speak(S.dj, line, { radio: true });
}
function jingle(t, kind) {
const out = G.g(0.7, G.radio), sc = kind === "sad" ? [0, 3, 7, 10] : [0, 4, 7, 12];
sc.forEach((s, i) => fm(G, out, t + i * 0.13, 523 * Math.pow(2, s / 12), 2, 1.2, 0.35, 0.06));
for (const s of sc) fm(G, out, t + 0.55, 262 * Math.pow(2, s / 12), 1, 0.8, 0.8, 0.035);
setTimeout(() => { try { out.disconnect(); } catch (e) { /* gone */ } }, 3000);
}
async function playAd(alive) {
const ads = (PACK && PACK.ads) || [];
if (!ads.length) return;
let ad, tries = 0;
do { ad = ads[Math.floor(Math.random() * ads.length)]; } while (radio.lastAds.includes(ad.id) && ++tries < 20);
radio.lastAds.push(ad.id); if (radio.lastAds.length > Math.min(8, ads.length - 1)) radio.lastAds.shift();
const S = STATIONS[radio.idx];
if (radio.onChange) radio.onChange(S, false, null, "AD: " + ad.title);
jingle(G.ctx.currentTime + 0.05, S.id === "sorrow" ? "sad" : "");
await wait(1100, alive);
if (!alive()) return;
const bed = radioPlay("adbed", 0); bed.bus.gain.value = 0.28;
const hadBed = radio.bed; radio.bed = bed;
for (const part of ad.parts) { if (!alive()) break; await A.speak(part.v, part.t, { radio: true }); await wait(250, alive); }
if (alive() && ad.disc) await A.speak("disclaimer", ad.disc, { radio: true, rate: 1.0 });
bed.stop(G.ctx.currentTime, 0.8);
radio.bed = hadBed;
await wait(700, alive);
}
function radioPump() { /* stations run on their own async loops */ }

// ================= cop chase: doppler sirens and breaking news =================
// A.sirens([{id, kind: "wail"|"yelp"|"rotor", dist (tiles), pan (-1..1), vr (tiles/s, + = moving away)}])
// is called ~10x a second. The nearest three get a voice; pitch follows the doppler
// shift f' = f * c / (c + vr), with the speed of sound scaled down so it's audible.
const sir = new Map();
const SOUND_C = 26;
function makeSiren(kind) {
const t = G.ctx.currentTime, out = G.g(0, G.sfx);
const pan = G.ctx.createStereoPanner ? G.ctx.createStereoPanner() : null;
if (pan) { pan.connect(out); }
const dest = pan || out, lp = F(G, "lowpass", kind === "rotor" ? 420 : 2600, 0.8); lp.connect(dest);
const oscs = [], lfos = [];
if (kind === "rotor") {
// a chopper: low thump, amplitude-chopped at the blade rate
const o = O(G, "triangle", 62, t), o2 = O(G, "sine", 31, t), am = G.g(0.5); o.connect(am); o2.connect(am); am.connect(lp);
const l = O(G, "square", 11, t), lg = G.g(0.5); l.connect(lg); lg.connect(am.gain);
oscs.push(o, o2); lfos.push(l);
} else {
// the two classic siren sweeps: a slow wail (cars, van) and a fast yelp (drones)
const base = kind === "yelp" ? 980 : 760, depth = kind === "yelp" ? 260 : 300, rate = kind === "yelp" ? 3.2 : 0.28;
for (const [ty, mul, gn] of [["sawtooth", 1, 0.55], ["square", 2, 0.12]]) {
const o = O(G, ty, base * mul, t), og = G.g(gn); o.connect(og); og.connect(lp);
const l = O(G, kind === "yelp" ? "triangle" : "sine", rate, t), lg = G.g(depth * mul); l.connect(lg); lg.connect(o.frequency);
oscs.push(o); lfos.push(l);
}
}
for (const o of oscs.concat(lfos)) o.start(t);
return { out, pan, oscs, lfos, kind };
}
function dropSiren(id) {
const v = sir.get(id);
if (!v) return;
sir.delete(id);
try { const t = G.ctx.currentTime; v.out.gain.setTargetAtTime(0, t, 0.15); setTimeout(() => { try { for (const o of v.oscs.concat(v.lfos)) o.stop(); v.out.disconnect(); } catch (e) { /* gone */ } }, 900); } catch (e) { /* gone */ }
}
A.sirens = (list) => {
if (!G) return;
if (!on()) { for (const id of [...sir.keys()]) dropSiren(id); return; }
const keep = new Set(), t = G.ctx.currentTime;
for (const s of (list || []).slice().sort((a, b) => a.dist - b.dist).slice(0, 3)) {
keep.add(s.id);
let v = sir.get(s.id);
if (v && v.kind !== s.kind) { dropSiren(s.id); v = null; }
if (!v) { try { v = makeSiren(s.kind); } catch (e) { continue; } sir.set(s.id, v); }
const dop = Math.max(0.75, Math.min(1.35, SOUND_C / (SOUND_C + Math.max(-20, Math.min(20, s.vr || 0)))));
const cents = 1200 * Math.log2(dop);
for (const o of v.oscs) o.detune.setTargetAtTime(cents, t, 0.06);
const peak = s.kind === "rotor" ? 0.09 : s.kind === "yelp" ? 0.028 : 0.04;
v.out.gain.setTargetAtTime(peak / (1 + Math.max(0, s.dist) / 5), t, 0.12);
if (v.pan) v.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, s.pan || 0)), t, 0.1);
}
for (const id of [...sir.keys()]) if (!keep.has(id)) dropSiren(id);
};
A._sirens = () => [...sir.entries()].map(([id, v]) => ({ id, kind: v.kind, gain: +v.out.gain.value.toFixed(4), detune: v.oscs[0] ? Math.round(v.oscs[0].detune.value) : 0 }));
// 404 Talk cuts in with breaking news (through the radio bus, so it sounds like a broadcast)
A.breaking = () => {
const D = PACK && PACK.dj && PACK.dj.talk, list = D && D.breaking;
if (!G || !on() || !list || !list.length) return "";
const line = list[Math.floor(Math.random() * list.length)];
try { staticBurst(); jingle(G.ctx.currentTime + 0.35, ""); } catch (e) { /* best-effort */ }
setTimeout(() => { A.speak("djTalk", line, { radio: true }); }, 1500);
return line;
};

// ================= offline render test =================
// Renders a few seconds of a track and reports loudness and how tonal it is.
function fftMag(re) {
const n = re.length, im = new Float32Array(n);
for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; } }
for (let len = 2; len <= n; len <<= 1) {
const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const a = i + k, b = a + len / 2, tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr; re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti; const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr; } }
}
const m = new Float32Array(n / 2); for (let i = 0; i < n / 2; i++) m[i] = Math.hypot(re[i], im[i]); return m;
}
function analyze(buf) {
const d = buf.getChannelData(0), sr = buf.sampleRate, N2 = 4096;
let sum = 0, peak = 0; for (let i = 0; i < d.length; i++) { sum += d[i] * d[i]; peak = Math.max(peak, Math.abs(d[i])); }
const rms = Math.sqrt(sum / d.length);
let flat = 0, frames = 0, peakRatio = 0, cent = 0; const avg = new Float32Array(N2 / 2);
for (let s = 0; s + N2 < d.length; s += N2 * 2) {
const re = new Float32Array(N2); for (let i = 0; i < N2; i++) re[i] = d[s + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N2));
const m = fftMag(re);
let lg = 0, ar = 0, mx = 0, tot = 0, c = 0; const lo = 2, hi = Math.floor(8000 / (sr / N2));
for (let i = lo; i < hi; i++) { const v = m[i] + 1e-9; lg += Math.log(v); ar += v; mx = Math.max(mx, v); tot += v; c += v * i * sr / N2; avg[i] += v; }
const k = hi - lo;
flat += Math.exp(lg / k) / (ar / k); peakRatio += mx / (ar / k); cent += c / tot; frames++;
}
// strongest pitches in the average spectrum
const peaks = [];
for (let i = 3; i < avg.length - 1 && i * sr / N2 < 4000; i++) if (avg[i] > avg[i - 1] && avg[i] >= avg[i + 1]) peaks.push([avg[i], Math.round(i * sr / N2)]);
peaks.sort((a, b) => b[0] - a[0]);
return { rms: +rms.toFixed(4), peak: +peak.toFixed(3), flatness: +(flat / frames).toFixed(4), peakToMean: +(peakRatio / frames).toFixed(1), centroidHz: Math.round(cent / frames), topHz: peaks.slice(0, 6).map((p) => p[1]) };
}
A.render = async (what, secs) => {
const sr = 22050, OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
const ctx = new OAC(2, Math.floor(sr * (secs || 8)), sr), g2 = makeGraph(ctx, false);
if (TRACKS[what]) { const p = new Player(g2, what, g2.music, 4).start(0, 0); p.schedule(secs || 8); }
else if (what.startsWith("amb:")) { const c = what.slice(4), keep = G, keepBeds = amb.beds; G = g2; amb.beds = {}; try { bed(c).gain.value = 1; for (const k of SHOTS[c]) oneShot(k, 0, 0.5); } finally { G = keep; amb.beds = keepBeds; } }
else if (SFX[what]) SFX[what](g2, g2.sfx, 0.05);
const buf = await ctx.startRendering();
return analyze(buf);
};
A.analyze = analyze;
// white noise for comparison
A.renderNoise = async () => { const sr = 22050, ctx = new OfflineAudioContext(1, sr * 3, sr), g2 = makeGraph(ctx, false); const s = ctx.createBufferSource(); s.buffer = g2.noise; s.loop = true; const g = ctx.createGain(); g.gain.value = 0.2; s.connect(g); g.connect(ctx.destination); s.start(); return analyze(await ctx.startRendering()); };
})();
