// The Herald's world (world.html): a small live 3D world. The server (the
// WorldRoom Durable Object at /api/world/ws) decides everything; this page
// draws the map from data/world-map.json, the items from data/world-loot.json,
// and animates whatever the server says happened.
(() => {
"use strict";
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SKILLS = [["fishing", "Fishing", "🎣"], ["cooking", "Cooking", "🍳"], ["fighting", "Fighting", "⚔️"], ["badideas", "Bad Ideas", "💡"]];
const SLOTS = [["head", "Head"], ["hand", "Hand"], ["trinket", "Trinket"], ["lint", "Pocket Lint"]];
const MODS = [["atk", "Attack"], ["dmg", "Damage"], ["def", "Defense"], ["fish", "Fishing"], ["cook", "Cooking"], ["luck", "Luck"]];

let MAP = null, LOOT = null, ITEMS = {};
let ws = null, myId = 0, hero = null, tickMs = 600, xpTable = [0, 0], online = 0;
let account = null, wantClose = false, retry = 0, connected = false;
const params = new URLSearchParams(location.search);

// ---------- storage helpers (a private window may block these) ----------
const store = {
get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
};
// ?slot=2 (or any short code) plays a second guest hero in the same browser.
const slot = (params.get("slot") || "").replace(/[^a-z0-9]/gi, "").slice(0, 4);
const NAME_KEY = "herald-world-name" + (slot ? "-" + slot : "");
function guestId() {
const key = "herald-world-gid" + (slot ? "-" + slot : "");
let id = store.get(key);
if (!id || id.length < 16) {
const b = new Uint8Array(12);
crypto.getRandomValues(b);
id = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
store.set(key, id);
}
return id;
}

// ---------- graphics: low internal resolution, nearest upscale, bloom, CRT ----------
// HQ renders about 360 lines tall with bloom, dither and an optional CRT pass;
// LQ renders about 270 lines with no post effects. Both upscale pixelated.
const QKEY = "herald-world-q", CRTKEY = "herald-world-crt";
let quality = store.get(QKEY) || "hi";
let qManual = !!store.get(QKEY);
let crtOn = store.get(CRTKEY) !== "0";

// ---------- three.js scene ----------
const canvas = $("#w-canvas");
let renderer, scene, camera, groundMesh, waterTex, clock, moon, composer = null, bloomPass = null, gradePass = null, envTex = null;
const pickables = [];
const cam = { yaw: Math.PI * 0.25, pitch: 0.72, dist: 9.5, x: 0, z: 0 };
const gradTex = (() => {
const t = new THREE.DataTexture(new Uint8Array([120, 120, 120, 255, 190, 190, 190, 255, 255, 255, 255, 255]), 3, 1, THREE.RGBAFormat);
t.minFilter = t.magFilter = THREE.NearestFilter;
t.needsUpdate = true;
return t;
})();
const toon = (color, extra) => new THREE.MeshToonMaterial(Object.assign({ color, gradientMap: gradTex }, extra || {}));
const WHITE = new THREE.Color(1, 1, 1);
const neonCol = (c, k) => new THREE.Color(c).lerp(WHITE, k == null ? 0.3 : k);
const glowMat = (c, op, k) => new THREE.MeshBasicMaterial({ color: neonCol(c, k), transparent: op != null && op < 1, opacity: op == null ? 1 : op });
const OUTLINE = new THREE.MeshBasicMaterial({ color: 0x07050f, side: THREE.BackSide });
const rnd = (() => { let s = 1234567; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
const nearestTex = (c, repeat) => {
const t = new THREE.CanvasTexture(c);
t.magFilter = THREE.NearestFilter;
t.minFilter = THREE.NearestFilter;
t.generateMipmaps = false;
if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
return t;
};
function newCanvas(w, h) { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
function hash2(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }

function tileAt(x, y) {
if (!MAP || x < 0 || y < 0 || x >= MAP.w || y >= MAP.h) return "T";
return MAP.rows[y][x];
}
function legend(x, y) { return MAP.legend[tileAt(x, y)] || MAP.legend["."]; }
function groundY(x, y) {
const l = legend(Math.floor(x), Math.floor(y));
return l.water ? -0.3 : (l.h || 0);
}

// Merge small bits into one mesh (and the neon bits into one unlit mesh).
class Merger {
constructor(glow) { this.glow = !!glow; this.pos = []; this.col = []; }
add(geo, m, color) {
const g = geo.index ? geo.toNonIndexed() : geo.clone();
const c = this.glow ? neonCol(color) : new THREE.Color(color);
const p = g.attributes.position;
const v = new THREE.Vector3();
for (let i = 0; i < p.count; i++) {
v.fromBufferAttribute(p, i).applyMatrix4(m);
this.pos.push(v.x, v.y, v.z);
this.col.push(c.r, c.g, c.b);
}
g.dispose();
}
build() {
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
g.computeVertexNormals();
return new THREE.Mesh(g, this.glow ? new THREE.MeshBasicMaterial({ vertexColors: true }) : new THREE.MeshLambertMaterial({ vertexColors: true }));
}
}
// Billboard "cards": crossed textured quads from a prop atlas, all merged
// into one mesh, the classic N64 tree trick.
class Cards {
constructor() { this.pos = []; this.uv = []; this.nor = []; }
add(cell, x, y, z, w, h, ry, cross) {
const col = cell % 4, row = Math.floor(cell / 4);
const u0 = col / 4 + 0.002, u1 = (col + 1) / 4 - 0.002, v1 = 1 - row / 4 - 0.002, v0 = 1 - (row + 1) / 4 + 0.002;
for (const a of cross === false ? [ry] : [ry, ry + Math.PI / 2]) {
const dx = Math.cos(a) * w / 2, dz = -Math.sin(a) * w / 2;
const nx = Math.sin(a), nz = Math.cos(a);
const A = [x - dx, y, z - dz], B = [x + dx, y, z + dz], C = [x + dx, y + h, z + dz], D = [x - dx, y + h, z - dz];
for (const [p, uv] of [[A, [u0, v0]], [B, [u1, v0]], [C, [u1, v1]], [A, [u0, v0]], [C, [u1, v1]], [D, [u0, v1]]]) {
this.pos.push(...p);
this.uv.push(...uv);
this.nor.push(nx, 0, nz);
}
}
}
build(tex) {
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide }));
}
}
const M4 = (x, y, z, ry, sx, sy, sz) => {
const m = new THREE.Matrix4();
m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry || 0, 0)), new THREE.Vector3(sx || 1, sy == null ? sx || 1 : sy, sz == null ? sx || 1 : sz));
return m;
};
const G = {
box: new THREE.BoxGeometry(1, 1, 1),
cyl6: new THREE.CylinderGeometry(0.5, 0.5, 1, 6),
sph: new THREE.SphereGeometry(0.5, 8, 6),
disc: new THREE.CircleGeometry(0.5, 12).rotateX(-Math.PI / 2),
};

// The grade: contrast, saturation, a purple lift, vignette, an ordered
// dither down to a small palette, and an optional CRT (scanlines plus a
// little RGB split).
const GRADE = {
uniforms: { tDiffuse: { value: null }, res: { value: new THREE.Vector2(640, 360) }, crt: { value: 1 } },
vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
fragmentShader: [
"uniform sampler2D tDiffuse; uniform vec2 res; uniform float crt; varying vec2 vUv;",
"float b2(vec2 a){ a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }",
"float b4(vec2 a){ return b2(0.5 * a) * 0.25 + b2(a); }",
"void main(){",
" vec2 px = 1.0 / res; vec3 col;",
" if (crt > 0.5) { col.r = texture2D(tDiffuse, vUv + vec2(px.x, 0.0)).r; col.g = texture2D(tDiffuse, vUv).g; col.b = texture2D(tDiffuse, vUv - vec2(px.x, 0.0)).b; }",
" else col = texture2D(tDiffuse, vUv).rgb;",
" col = (col - 0.5) * 1.12 + 0.5;",
" float l = dot(col, vec3(0.299, 0.587, 0.114));",
" col = mix(vec3(l), col, 1.25);",
" col *= vec3(1.04, 0.96, 1.08); col += vec3(0.03, 0.0, 0.05) * (1.0 - l);",
" col = floor(clamp(col, 0.0, 1.0) * 20.0 + b4(gl_FragCoord.xy)) / 20.0;",
" if (crt > 0.5) col *= mod(floor(gl_FragCoord.y), 2.0) < 1.0 ? 0.8 : 1.04;",
" vec2 d = vUv - 0.5; col *= 1.0 - dot(d, d) * 0.9;",
" gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);",
"}",
].join("\n"),
};
function initScene() {
renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0718);
scene.fog = new THREE.FogExp2(0x1b1032, 0.034);
camera = new THREE.PerspectiveCamera(42, 1, 0.1, 300);
scene.add(new THREE.HemisphereLight(0xa496ff, 0x2a1838, 0.85));
moon = new THREE.DirectionalLight(0xa8d8ff, 0.45);
moon.position.set(-14, 30, 10);
scene.add(moon, moon.target);
clock = new THREE.Clock();
try { makeEnv(); } catch (e) { envTex = null; }
buildSky();
buildSkyline();
buildWorld();
buildCity();
buildNeon();
buildRain();
buildSparks();
window.addEventListener("resize", resize);
applyQuality();
}
function setupComposer() {
if (composer) return true;
if (!THREE.EffectComposer || !THREE.RenderPass || !THREE.UnrealBloomPass || !THREE.ShaderPass) return false;
try {
composer = new THREE.EffectComposer(renderer);
composer.addPass(new THREE.RenderPass(scene, camera));
bloomPass = new THREE.UnrealBloomPass(new THREE.Vector2(256, 256), 1.1, 0.5, 0.6);
composer.addPass(bloomPass);
gradePass = new THREE.ShaderPass(GRADE);
composer.addPass(gradePass);
return true;
} catch (e) { composer = null; return false; }
}
function applyQuality() {
const hi = quality === "hi";
if (hi) setupComposer();
if (rain) rain.geometry.setDrawRange(0, (hi ? RAIN_N : Math.floor(RAIN_N / 3)) * 2);
const b = $("#w-quality");
b.textContent = hi ? "HQ" : "LQ";
b.title = hi ? "Graphics: high (bloom, dither). Tap for low." : "Graphics: low. Tap for high (bloom, dither).";
$("#w-crt").classList.toggle("on", crtOn);
$("#w-crt").hidden = !hi;
resize();
}
function setQuality(q, manual) {
if (q === quality) return;
quality = q;
if (manual) { qManual = true; store.set(QKEY, q); }
applyQuality();
}
$("#w-quality").addEventListener("click", () => setQuality(quality === "hi" ? "lo" : "hi", true));
$("#w-crt").addEventListener("click", () => { crtOn = !crtOn; store.set(CRTKEY, crtOn ? "1" : "0"); applyQuality(); });
function resize() {
const w = window.innerWidth, h = window.innerHeight;
const target = quality === "hi" ? 360 : 270;
const pr = Math.min(1, Math.max(target / h, 240 / w));
renderer.setPixelRatio(pr);
renderer.setSize(w, h, false);
camera.aspect = w / h;
camera.updateProjectionMatrix();
if (composer) {
composer.setPixelRatio(pr);
composer.setSize(w, h);
gradePass.uniforms.res.value.set(Math.round(w * pr), Math.round(h * pr));
gradePass.uniforms.crt.value = crtOn ? 1 : 0;
}
}
function render() {
if (quality === "hi" && composer) composer.render();
else renderer.render(scene, camera);
}

// A fake neon city sky for reflections on wet ground and puddles.
function makeEnv() {
const c = newCanvas(512, 256);
const x = c.getContext("2d");
const gr = x.createLinearGradient(0, 0, 0, 256);
gr.addColorStop(0, "#05030c");
gr.addColorStop(0.45, "#2a1450");
gr.addColorStop(0.5, "#5a2a7a");
gr.addColorStop(0.6, "#1a0d2e");
gr.addColorStop(1, "#05030c");
x.fillStyle = gr;
x.fillRect(0, 0, 512, 256);
for (let i = 0; i < 40; i++) {
x.fillStyle = NEON[i % NEON.length];
x.globalAlpha = 0.5 + Math.random() * 0.5;
x.fillRect(Math.random() * 512, 90 + Math.random() * 50, 6 + Math.random() * 30, 3 + Math.random() * 10);
}
x.globalAlpha = 1;
const t = new THREE.CanvasTexture(c);
t.mapping = THREE.EquirectangularReflectionMapping;
const pm = new THREE.PMREMGenerator(renderer);
envTex = pm.fromEquirectangular(t).texture;
pm.dispose();
t.dispose();
}
function buildSky() {
const g = new THREE.SphereGeometry(220, 16, 12);
const col = [];
const p = g.attributes.position;
const top = new THREE.Color(0x05030c), mid = new THREE.Color(0x4a1a6e), low = new THREE.Color(0x1b1032);
for (let i = 0; i < p.count; i++) {
const y = p.getY(i) / 220;
const c = y > 0.02 ? mid.clone().lerp(top, Math.min(1, y * 2.5)) : mid.clone().lerp(low, Math.min(1, -y * 4));
col.push(c.r, c.g, c.b);
}
g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
const sky = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
sky.position.set(24, 0, 24);
scene.add(sky);
}
// Layered skyline cards: three painted rings of city at different
// distances, so the city parallaxes as you move.
function skylineTexture(seed, tint, dens) {
const c = newCanvas(1024, 256);
const x = c.getContext("2d");
let s = seed;
const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
let px = 0;
while (px < 1024) {
const w = 20 + r() * 60, h = 50 + r() * 190;
x.fillStyle = tint;
x.fillRect(px, 256 - h, w, h);
if (r() < 0.4) x.fillRect(px + w / 2 - 1, 256 - h - 14, 2, 14);
for (let wy = 256 - h + 6; wy < 252; wy += 6) for (let wx = px + 3; wx < px + w - 3; wx += 5) if (r() < dens) { x.fillStyle = NEON[Math.floor(r() * 4)]; x.globalAlpha = 0.35 + r() * 0.5; x.fillRect(wx, wy, 2, 2); x.globalAlpha = 1; }
if (r() < 0.18) { x.fillStyle = NEON[Math.floor(r() * 4)]; x.fillRect(px + 2, 256 - h + 10 + r() * 30, w - 4, 5); }
x.fillStyle = tint;
px += w + r() * 6;
}
return nearestTex(c, true);
}
function buildSkyline() {
[[150, 80, "#120a22", 0.08, 11], [105, 50, "#1a0f30", 0.12, 23], [72, 30, "#22143a", 0.16, 37]].forEach(([r, h, tint, dens, seed]) => {
const t = skylineTexture(seed, tint, dens);
t.repeat.set(4, 1);
const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 48, 1, true), new THREE.MeshBasicMaterial({ map: t, transparent: true, alphaTest: 0.5, side: THREE.BackSide, fog: false, depthWrite: false }));
m.position.set(24, h / 2 - 1, 24);
m.renderOrder = -1;
scene.add(m);
});
}

// ---------- painted textures ----------
// The ground: one dithered 16-pixel tile per map square, painted into a
// single texture.
const TP = 16;
function paintGround() {
const W = MAP.w, H = MAP.h;
const c = newCanvas(W * TP, H * TP);
const x = c.getContext("2d");
const img = x.createImageData(W * TP, H * TP);
const d = img.data;
const PAL = {
".": [[38, 38, 52], [52, 50, 68], [24, 22, 32]], ",": [[56, 48, 38], [76, 64, 50], [30, 26, 20]], "=": [[26, 26, 38], [36, 34, 50], [16, 16, 24]],
s: [[74, 50, 36], [110, 70, 40], [44, 30, 22]], f: [[44, 40, 48], [64, 58, 70], [20, 18, 24]], D: [[42, 34, 36], [60, 50, 50], [24, 20, 22]],
"+": [[28, 36, 42], [36, 46, 52], [16, 20, 24]], b: [[70, 74, 90], [96, 100, 118], [40, 42, 52]], "~": [[10, 40, 46], [14, 60, 64], [6, 24, 28]],
};
for (let py = 0; py < H * TP; py++) for (let px = 0; px < W * TP; px++) {
const tx = (px / TP) | 0, ty = (py / TP) | 0, lx = px % TP, ly = py % TP;
let ch = tileAt(tx, ty);
const lg = MAP.legend[ch] || {};
if (lg.tree || lg.rock || lg.wall) ch = ",";
if (lg.tomb || lg.fence) ch = "+";
const pal = PAL[ch] || PAL["."];
const n = hash2(px >> 1, py >> 1) * 0.55 + hash2(px >> 3, py >> 3) * 0.45;
const th = BAYER[(py & 3) * 4 + (px & 3)] / 16;
let col = n > 0.62 + (th - 0.5) * 0.25 ? pal[1] : n < 0.2 + (th - 0.5) * 0.2 ? pal[2] : pal[0];
if (ch === "f" && (lx % 4 === 0 || ly % 4 === 0)) col = pal[2];
if (ch === "+" && (lx === 0 || ly === 0)) col = (tx + ty) % 3 ? pal[2] : [40, 70, 40];
if (ch === "+" && ((tx + ty) & 1) && col === pal[0]) col = [32, 40, 48];
if (ch === "b" && (lx === 0 || lx === 8)) col = pal[2];
if (ch === "b" && ly % 8 === 3 && (lx === 3 || lx === 12)) col = [140, 146, 160];
if (ch === "D" && ((lx + ly) & 4)) col = [120, 100, 20];
if (ch === "." && hash2(tx * 7, ty * 13) < 0.25 && Math.abs(lx - ly - ((tx * 3) % 7)) < 1) col = pal[2];
const i = (py * W * TP + px) * 4;
d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = 255;
}
x.putImageData(img, 0, 0);
// neon lane markings, grime and graffiti
for (let ty = 0; ty < H; ty++) for (let tx = 0; tx < W; tx++) {
const ch = tileAt(tx, ty);
if (ch === "=" && hash2(tx, ty * 3) < 0.3) { x.fillStyle = hash2(tx * 5, ty) < 0.5 ? "#22e8ff" : "#ff2ec4"; x.fillRect(tx * TP + 2, ty * TP + 7, 10, 2); }
if ((ch === "." || ch === ",") && hash2(tx * 11, ty * 7) < 0.05) { x.fillStyle = "rgba(10,6,14,.7)"; x.beginPath(); x.ellipse(tx * TP + 8, ty * TP + 8, 6, 4, hash2(tx, ty) * 3, 0, 7); x.fill(); }
if (ch === "." && hash2(tx * 3, ty * 17) < 0.03) { x.fillStyle = NEON[Math.floor(hash2(tx, ty * 2) * 4)]; x.globalAlpha = 0.6; x.fillRect(tx * TP + 3, ty * TP + 5, 9, 2); x.fillRect(tx * TP + 5, ty * TP + 8, 6, 2); x.globalAlpha = 1; }
}
return nearestTex(c);
}
function wallTexture() {
const c = newCanvas(32, 54);
const x = c.getContext("2d");
for (let y = 0; y < 54; y++) for (let px = 0; px < 32; px++) {
const n = hash2(px + 900, y + 300);
const th = BAYER[(y & 3) * 4 + (px & 3)] / 16;
x.fillStyle = n > 0.6 + th * 0.2 ? "#3a3248" : n < 0.15 ? "#1a1624" : "#2a2438";
if (px % 16 === 0 || y % 18 === 0) x.fillStyle = "#14101c";
x.fillRect(px, y, 1, 1);
}
x.fillStyle = "#14101c";
x.fillRect(0, 48, 32, 6);
for (const [rx, ry] of [[2, 2], [29, 2], [2, 20], [29, 20]]) { x.fillStyle = "#5a5268"; x.fillRect(rx, ry, 1, 1); }
x.fillStyle = "#ff2ec4";
x.globalAlpha = 0.7;
x.fillRect(5, 30, 8, 2); x.fillRect(7, 32, 2, 7); x.fillRect(12, 32, 1, 4);
x.globalAlpha = 1;
x.fillStyle = "#ffcf6b";
x.fillRect(20, 24, 7, 6);
x.fillStyle = "#14101c";
x.fillRect(23, 24, 1, 6);
return nearestTex(c);
}
function rackTexture() {
const c = newCanvas(32, 48);
const x = c.getContext("2d");
x.fillStyle = "#1c1f2a";
x.fillRect(0, 0, 32, 48);
for (let y = 3; y < 46; y += 6) {
x.fillStyle = "#0c0e14";
x.fillRect(3, y, 26, 4);
for (let i = 0; i < 4; i++) if (hash2(i + 50, y) < 0.6) { x.fillStyle = ["#a6ff2e", "#22e8ff", "#ff3b3b", "#a6ff2e"][i]; x.fillRect(5 + i * 3, y + 1, 1, 2); }
x.fillStyle = "#2c3040";
x.fillRect(18, y + 1, 9, 2);
}
x.fillStyle = "#30364a";
x.fillRect(0, 0, 32, 2);
x.fillRect(0, 0, 2, 48);
x.fillRect(30, 0, 2, 48);
return nearestTex(c);
}
function steelTexture() {
const c = newCanvas(16, 16);
const x = c.getContext("2d");
for (let y = 0; y < 16; y++) for (let px = 0; px < 16; px++) { x.fillStyle = hash2(px + 70, y + 40) > 0.6 ? "#5a5f72" : "#464a5c"; x.fillRect(px, y, 1, 1); }
x.fillStyle = "#2c2f3c";
x.fillRect(0, 0, 16, 1);
x.fillRect(0, 8, 16, 1);
return nearestTex(c);
}
// The prop atlas: 4x4 cells of 128 px, painted with ink outlines.
function propAtlas() {
const c = newCanvas(512, 512);
const x = c.getContext("2d");
const cell = (i, fn) => { x.save(); x.translate((i % 4) * 128, Math.floor(i / 4) * 128); fn(x); x.restore(); };
const junkCols = ["#4a3a30", "#3a3a48", "#5a3a26", "#2c3040", "#6a4a2a"];
// 0, 1: scrap heaps
for (const [i, seed] of [[0, 3], [1, 9]]) cell(i, (x) => {
let s = seed;
const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
for (let k = 0; k < 9; k++) {
const cx = 20 + r() * 88, w = 18 + r() * 30, h = 14 + r() * 26, y = 126 - h - (k > 4 ? 26 + r() * 30 : r() * 12);
inkPoly(x, [[cx - w / 2, y + h], [cx - w / 2 + r() * 6, y + r() * 5], [cx + w / 2 - r() * 4, y], [cx + w / 2, y + h]], junkCols[k % 5], 3);
x.fillStyle = "rgba(0,0,0,.35)";
x.fillRect(cx - w / 2 + 2, y + h * 0.6, w - 4, h * 0.4);
}
if (i === 0) { inkPoly(x, [[46, 70], [80, 66], [82, 92], [48, 96]], "#1a1a24", 3); x.fillStyle = "#22e8ff"; x.fillRect(52, 72, 24, 16); x.fillStyle = "#0a3a44"; for (let y = 74; y < 88; y += 3) x.fillRect(52, y, 24, 1); }
else { inkPoly(x, [[54, 64], [78, 60], [84, 84], [58, 88]], "#6a6a78", 3); x.fillStyle = "#ff3b3b"; x.fillRect(64, 70, 6, 5); inkLine(x, [[30, 110], [110, 92]], 5, "#2a2a30"); }
});
// 2: junk crates and an oil drum
cell(2, (x) => {
inkPoly(x, [[10, 126], [10, 78], [60, 78], [60, 126]], "#5a4028", 3);
inkLine(x, [[10, 102], [60, 102]], 2, "#3a2818");
inkPoly(x, [[24, 78], [24, 46], [62, 46], [62, 78]], "#4a3420", 3);
inkPoly(x, [[70, 126], [70, 70], [112, 70], [112, 126]], "#7a2a22", 3);
for (const y of [82, 112]) inkLine(x, [[70, y], [112, y]], 3, "#4a1a16");
x.fillStyle = "#ffd23f";
x.fillRect(80, 92, 22, 8);
x.fillStyle = "#111";
for (let i = 0; i < 4; i++) x.fillRect(82 + i * 6, 92, 3, 8);
});
// 3: dead cable tree
cell(3, (x) => {
inkLine(x, [[64, 128], [60, 80], [66, 40], [58, 10]], 9, "#2a2430");
inkLine(x, [[62, 70], [30, 40]], 5, "#2a2430");
inkLine(x, [[64, 56], [98, 30]], 5, "#2a2430");
x.strokeStyle = "#111";
x.lineWidth = 2;
for (const [sx, sy, ex, ey] of [[30, 40, 26, 90], [98, 30, 104, 84], [60, 20, 52, 70], [80, 42, 84, 96]]) { x.beginPath(); x.moveTo(sx, sy); x.quadraticCurveTo((sx + ex) / 2 - 8, (sy + ey) / 2 + 10, ex, ey); x.stroke(); glowLine(x, [[ex - 1, ey], [ex + 1, ey]], 3, NEON[(sx + ey) % 4]); }
});
// 4: bank chest
cell(4, (x) => {
inkPoly(x, [[18, 126], [18, 60], [110, 60], [110, 126]], "#2a3040", 4);
inkPoly(x, [[14, 64], [14, 44], [114, 44], [114, 64]], "#3a4255", 4);
glowLine(x, [[18, 68], [110, 68]], 3, "#22e8ff");
inkPoly(x, [[74, 80], [96, 80], [96, 104], [74, 104]], "#101418", 3);
x.fillStyle = "#a6ff2e";
for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) x.fillRect(78 + i * 6, 84 + j * 6, 3, 3);
for (const rx of [26, 100]) for (const ry of [76, 116]) { x.fillStyle = "#6a7088"; x.fillRect(rx, ry, 3, 3); }
});
// 5: burn barrel
cell(5, (x) => {
inkPoly(x, [[34, 126], [30, 56], [98, 56], [94, 126]], "#6b3a22", 4);
for (const y of [70, 100]) inkLine(x, [[31, y], [97, y]], 4, "#3a2016");
x.fillStyle = "#ff8a3c";
x.fillRect(44, 80, 10, 6);
x.fillRect(70, 108, 8, 5);
inkPoly(x, [[30, 56], [98, 56], [94, 50], [34, 50]], "#1a0e08", 3);
});
// 6: salvage stall
cell(6, (x) => {
inkPoly(x, [[8, 34], [120, 34], [112, 14], [16, 14]], "#1a3a30", 3);
for (let i = 0; i < 6; i++) { x.fillStyle = i % 2 ? "#3dffb4" : "#0e2a22"; x.fillRect(12 + i * 18, 34, 18, 6); }
inkLine(x, [[16, 40], [16, 126]], 4, "#2a2a36");
inkLine(x, [[112, 40], [112, 126]], 4, "#2a2a36");
inkPoly(x, [[10, 96], [118, 96], [118, 106], [10, 106]], "#3a3346", 3);
inkPoly(x, [[24, 96], [36, 80], [48, 96]], "#ffd23f", 2);
inkPoly(x, [[56, 96], [56, 82], [72, 82], [72, 96]], "#b44dff", 2);
inkPoly(x, [[82, 96], [86, 84], [104, 86], [100, 96]], "#22e8ff", 2);
x.fillStyle = "#3dffb4";
x.font = "bold 13px monospace";
x.fillText("NO REFUNDS", 26, 64);
});
// 7: the lever
cell(7, (x) => {
inkPoly(x, [[40, 126], [40, 90], [88, 90], [88, 126]], "#3a3d4a", 3);
inkLine(x, [[64, 92], [86, 46]], 5, "#222");
inkPoly(x, [[80, 36], [94, 36], [94, 50], [80, 50]], "#ff3b3b", 3);
inkPoly(x, [[22, 70], [56, 70], [56, 86], [22, 86]], "#ffd23f", 2);
x.fillStyle = "#111";
x.font = "bold 8px monospace";
x.fillText("DO NOT", 25, 78);
x.fillText("PULL", 29, 85);
});
// 8: signpost
cell(8, (x) => {
inkLine(x, [[64, 126], [64, 30]], 6, "#3a3d4a");
inkPoly(x, [[30, 34], [96, 34], [108, 44], [96, 54], [30, 54]], "#0e2a36", 3);
glowLine(x, [[34, 44], [92, 44]], 2, "#22e8ff");
inkPoly(x, [[98, 62], [32, 62], [20, 72], [32, 82], [98, 82]], "#2a0e26", 3);
glowLine(x, [[36, 72], [94, 72]], 2, "#ff2ec4");
});
// 9: dumpster with trash bags
cell(9, (x) => {
inkPoly(x, [[10, 126], [14, 70], [100, 70], [104, 126]], "#1f4a3a", 3);
inkPoly(x, [[8, 72], [16, 58], [104, 58], [106, 72]], "#163628", 3);
x.fillStyle = "#ff2ec4";
x.fillRect(30, 90, 30, 3);
x.fillRect(34, 96, 18, 3);
inkPoly(x, [[90, 126], [86, 102], [100, 92], [118, 104], [116, 126]], "#15151c", 3);
});
return nearestTex(c);
}
function splatTexture(main, dark) {
const c = newCanvas(32, 32);
const x = c.getContext("2d");
x.fillStyle = main;
x.beginPath();
for (let i = 0; i < 12; i++) { const a = (i / 12) * 6.283, r = 7 + (i % 3) * 3 + Math.random() * 3; x.lineTo(16 + Math.cos(a) * r, 16 + Math.sin(a) * r); }
x.fill();
for (let i = 0; i < 6; i++) { const a = Math.random() * 6.3, r = 11 + Math.random() * 4; x.fillRect(16 + Math.cos(a) * r, 16 + Math.sin(a) * r, 2, 2); }
x.fillStyle = dark;
x.fillRect(12, 12, 6, 4);
return nearestTex(c);
}
function starTexture() {
const c = newCanvas(32, 32);
const x = c.getContext("2d");
x.fillStyle = "#fff";
x.beginPath();
for (let i = 0; i < 16; i++) { const a = (i / 16) * 6.283, r = i % 2 ? 5 : 15; x.lineTo(16 + Math.cos(a) * r, 16 + Math.sin(a) * r); }
x.fill();
x.fillStyle = "#fff6a0";
x.fillRect(12, 12, 8, 8);
return nearestTex(c);
}
function flameTexture() {
const c = newCanvas(16, 24);
const x = c.getContext("2d");
inkPoly(x, [[2, 23], [1, 14], [5, 8], [6, 2], [10, 9], [12, 5], [15, 14], [14, 23]], "#ff6a1a", 0);
inkPoly(x, [[5, 23], [4, 16], [7, 11], [9, 15], [11, 12], [12, 23]], "#ffd23f", 0);
inkPoly(x, [[7, 23], [7, 18], [9, 16], [10, 23]], "#fff6c0", 0);
return nearestTex(c);
}

function buildWorld() {
const W = MAP.w, H = MAP.h;
const cornerH = [];
for (let y = 0; y <= H; y++) {
cornerH[y] = [];
for (let x = 0; x <= W; x++) {
let s = 0, n = 0, water = false;
for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
const l = legend(x + dx, y + dy);
if (l.water) water = true;
s += l.h || 0;
n++;
}
cornerH[y][x] = water ? -0.32 : s / n;
}
}
const pos = [], uv = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
if (legend(x, y).water) continue;
for (const [qx, qy] of [[x, y], [x, y + 1], [x + 1, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]]) {
pos.push(qx, cornerH[qy][qx], qy);
uv.push(qx / W, 1 - qy / H);
}
}
const gg = new THREE.BufferGeometry();
gg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
gg.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
gg.computeVertexNormals();
// wet, slightly glossy painted ground
groundMesh = new THREE.Mesh(gg, new THREE.MeshStandardMaterial({ map: paintGround(), roughness: 0.5, metalness: 0.2, envMap: envTex, envMapIntensity: 0.7 }));
scene.add(groundMesh);
// Picking needs ground everywhere, water included.
const pickGround = new THREE.Mesh(new THREE.PlaneGeometry(W, H).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ visible: false }));
pickGround.position.set(W / 2, 0, H / 2);
scene.add(pickGround);
groundMesh.userData.pick = pickGround;
const skirt = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0x120c1e, roughness: 0.5, metalness: 0.2, envMap: envTex, envMapIntensity: 0.5 }));
skirt.rotation.x = -Math.PI / 2;
skirt.position.set(W / 2, -0.4, H / 2);
scene.add(skirt);
// Coolant: a dithered glowing texture that scrolls.
const wc = newCanvas(16, 16);
const wx = wc.getContext("2d");
for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const n = hash2(x + 500, y + 100); wx.fillStyle = n > 0.82 ? "#7af6ea" : n > 0.5 ? "#0fb8a8" : "#0a8a80"; wx.fillRect(x, y, 1, 1); }
waterTex = nearestTex(wc, true);
const wp = [], wuv = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (legend(x, y).water) for (const [qx, qy] of [[x, y], [x, y + 1], [x + 1, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]]) { wp.push(qx, -0.12, qy); wuv.push(qx, qy); }
const wg = new THREE.BufferGeometry();
wg.setAttribute("position", new THREE.Float32BufferAttribute(wp, 3));
wg.setAttribute("uv", new THREE.Float32BufferAttribute(wuv, 2));
scene.add(new THREE.Mesh(wg, new THREE.MeshBasicMaterial({ map: waterTex, transparent: true, opacity: 0.85, color: 0x9a9a9a })));

const atlas = propAtlas();
const cards = new Cards();
const gm = new Merger(true);
const bits = new Merger();
const puddles = new Merger();
const walls = [], racks = [], decks = [];
for (let y = 0; y < H; y++) {
for (let x = 0; x < W; x++) {
const c = tileAt(x, y);
const l = MAP.legend[c] || {};
const cx = x + 0.5, cz = y + 0.5;
const h0 = cornerH[y][x];
const near = (dx, dy, k) => { const q = MAP.legend[tileAt(x + dx, y + dy)]; return q && q[k]; };
if (l.tree) {
const cem = x < 18 && y < 17;
const s = 0.9 + rnd() * 0.35;
if (cem) cards.add(3, cx, h0, cz, 1.3 * s, 2.1 * s, rnd() * 3);
else cards.add(rnd() < 0.5 ? 0 : 1, cx, h0, cz, 1.4 * s, 1.4 * s, rnd() * 3);
} else if (l.rock) {
const s = 0.8 + rnd() * 0.3;
cards.add(rnd() < 0.6 ? 2 : 9, cx, h0, cz, 1.1 * s, 1.1 * s, rnd() * 3);
} else if (l.tomb) {
racks.push([cx, h0, cz, (rnd() - 0.5) * 0.25]);
gm.add(G.box, M4(cx, h0 + 0.02, cz + 0.4, 0, 0.5, 0.02, 0.04), "#a6ff2e");
} else if (l.fence) {
bits.add(G.box, M4(cx, h0 + 0.45, cz, 0, 0.08, 0.9, 0.08), "#2a2d3a");
gm.add(G.box, M4(cx, h0 + 0.92, cz, 0, 0.1, 0.05, 0.1), "#ff3b5c");
for (const [dx, dy] of [[1, 0], [0, 1]]) if (near(dx, dy, "fence")) for (const hh of [0.28, 0.6]) gm.add(G.box, M4(cx + dx * 0.5, h0 + hh, cz + dy * 0.5, 0, dx ? 1 : 0.025, 0.025, dy ? 1 : 0.025), "#ff3b5c");
} else if (l.wall) {
walls.push([cx, cz]);
gm.add(G.box, M4(cx, 1.71, cz, 0, 1.02, 0.04, 1.02), "#ff2ec4");
} else if (c === "b") {
decks.push([cx, cz]);
for (const s of [-0.45, 0.45]) gm.add(G.box, M4(cx, 0.4, cz + s, 0, 1, 0.03, 0.03), "#22e8ff");
}
if (!l.water && !l.wall && !l.tomb && (c === "." || c === "=" || c === "+") && rnd() < 0.06) {
const s = 0.5 + rnd() * 0.6;
puddles.add(G.disc, M4(x + 0.3 + rnd() * 0.4, h0 + 0.015, y + 0.3 + rnd() * 0.4, 0, s, 1, s * (0.6 + rnd() * 0.4)), "#8a90c8");
}
}
}
const inst = (geo, mat, list, place) => {
if (!list.length) return;
const m = new THREE.InstancedMesh(geo, mat, list.length);
const mx = new THREE.Matrix4();
list.forEach((it, i) => { place(mx, it); m.setMatrixAt(i, mx); });
scene.add(m);
};
inst(new THREE.BoxGeometry(1, 1.7, 1), new THREE.MeshLambertMaterial({ map: wallTexture() }), walls, (m, [x, z]) => m.makeTranslation(x, 0.85, z));
inst(new THREE.BoxGeometry(0.62, 1.1, 0.45), new THREE.MeshLambertMaterial({ map: rackTexture(), emissive: 0x1a1a22 }), racks, (m, [x, y, z, r]) => m.compose(new THREE.Vector3(x, y + 0.55, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, r, 0)), new THREE.Vector3(1, 1, 1)));
inst(new THREE.BoxGeometry(1, 0.1, 1), new THREE.MeshLambertMaterial({ map: steelTexture() }), decks, (m, [x, z]) => m.makeTranslation(x, 0.12, z));
for (const o of MAP.objects) buildObject(cards, gm, o);
scene.add(cards.build(atlas));
scene.add(gm.build());
if (bits.pos.length) scene.add(bits.build());
const pm = puddles.build();
pm.material = new THREE.MeshStandardMaterial({ color: 0x8a90c8, roughness: 0.04, metalness: 1, envMap: envTex, envMapIntensity: 1.5, transparent: true, opacity: 0.85 });
scene.add(pm);
}

// Megastructure towers just outside the map, with lit windows.
function windowTexture() {
const c = newCanvas(64, 64);
const x = c.getContext("2d");
x.fillStyle = "#0d0a18";
x.fillRect(0, 0, 64, 64);
for (let yy = 2; yy < 64; yy += 5) for (let xx = 2; xx < 64; xx += 4) if (Math.random() < 0.38) { x.fillStyle = ["#ffcf6b", "#22e8ff", "#ff2ec4", "#ffcf6b", "#b8b0ff"][Math.floor(Math.random() * 5)]; x.globalAlpha = 0.5 + Math.random() * 0.5; x.fillRect(xx, yy, 2, 2); }
x.globalAlpha = 1;
return nearestTex(c, true);
}
function buildCity() {
const W = MAP.w, H = MAP.h;
const pos = [], uv = [], nor = [];
const gm = new Merger(true);
const tower = (x, z, w, d, h) => {
const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
g.translate(x, h / 2 - 0.4, z);
const p = g.attributes.position, u = g.attributes.uv, n = g.attributes.normal;
for (let i = 0; i < p.count; i++) {
pos.push(p.getX(i), p.getY(i), p.getZ(i));
nor.push(n.getX(i), n.getY(i), n.getZ(i));
const top = Math.abs(n.getY(i)) > 0.5;
uv.push(top ? 0 : u.getX(i) * (Math.abs(n.getX(i)) > 0.5 ? d : w) / 4, top ? 0 : u.getY(i) * h / 4);
}
g.dispose();
if (rnd() < 0.7) gm.add(G.sph, M4(x, h - 0.2, z, 0, 0.35), "#ff3b5c");
if (rnd() < 0.35) gm.add(G.box, M4(x, h * (0.4 + rnd() * 0.4), z + d / 2 + 0.01, 0, w * 0.8, 0.25, 0.02), NEON[Math.floor(rnd() * 3)]);
};
tower(W + 4, 21.5, 5, 5, 46);
gm.add(G.box, M4(W + 4, 23, 21.5, 0, 5.1, 0.3, 5.1), "#b44dff");
gm.add(G.box, M4(W + 4, 46, 21.5, 0, 5.1, 0.3, 5.1), "#b44dff");
for (const yy of [8, 14, 30]) gm.add(G.box, M4(W + 1.45, yy, 21.5, 0, 0.05, 0.4, 5.1), "#b44dff");
for (let i = 0; i < 26; i++) {
const side = i % 4, t = rnd();
const off = 5 + rnd() * 14;
let x, z;
if (side === 0) { x = -8 + t * (W + 16); z = -off; }
else if (side === 1) { x = -8 + t * (W + 16); z = H + off; }
else if (side === 2) { x = -off; z = -8 + t * (H + 16); }
else { x = W + off; z = -8 + t * (H + 16); if (Math.abs(z - 21.5) < 7 && off < 9) continue; }
tower(x, z, 3 + rnd() * 5, 3 + rnd() * 5, 8 + rnd() * 26);
}
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
scene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: windowTexture() })));
scene.add(gm.build());
// hover-cars drifting between the towers: just their lights
for (let i = 0; i < 8; i++) {
const d = new THREE.Group();
const l = new THREE.Mesh(G.sph, glowMat(i % 2 ? "#ff2ec4" : "#22e8ff", 1, 0.5));
l.scale.set(0.5, 0.2, 0.2);
d.add(l);
const r = new THREE.Mesh(G.sph, glowMat("#ff3b5c", 1, 0.3));
r.scale.setScalar(0.16);
r.position.x = -0.5;
d.add(r);
d.userData = { r: 14 + rnd() * 18, s: (0.08 + rnd() * 0.1) * (rnd() < 0.5 ? -1 : 1), a: rnd() * 6.3, h: 6 + rnd() * 8 };
scene.add(d);
dyn.drones.push(d);
}
}

// Neon signs: canvas text on a plane, a dark backing and a colored light.
function buildNeon() {
for (const s of MAP.neon || []) {
const c = newCanvas(256, 64);
const x = c.getContext("2d");
let size = 42;
x.font = `900 ${size}px "Arial Black", Impact, sans-serif`;
while (x.measureText(s.text).width > 236 && size > 16) { size -= 2; x.font = `900 ${size}px "Arial Black", Impact, sans-serif`; }
x.textAlign = "center";
x.textBaseline = "middle";
x.shadowColor = s.color;
x.shadowBlur = 10;
x.strokeStyle = s.color;
x.lineWidth = 4;
x.strokeText(s.text, 128, 34);
x.shadowBlur = 4;
x.fillStyle = "#" + neonCol(s.color, 0.65).getHexString();
x.fillText(s.text, 128, 34);
const t = nearestTex(c);
const w = s.w || 2.4;
const g = new THREE.Group();
const back = new THREE.Mesh(G.box, new THREE.MeshLambertMaterial({ color: 0x14101f }));
back.scale.set(w * 1.04, w * 0.3, 0.06);
back.position.z = -0.05;
g.add(back);
const sign = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 4), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }));
g.add(sign);
g.position.set(s.x, s.h || 2, s.y);
g.rotation.y = FACE[s.face || "s"] || 0;
scene.add(g);
const light = new THREE.PointLight(new THREE.Color(s.color), 1.7, 9);
const fwd = new THREE.Vector3(0, 0, 0.9).applyAxisAngle(new THREE.Vector3(0, 1, 0), g.rotation.y);
light.position.set(s.x + fwd.x, (s.h || 2) - 0.6, s.y + fwd.z);
scene.add(light);
dyn.neon.push({ sign, light, base: 1.7, seed: rnd() * 100 });
}
}

// Rain: line segments falling in a box that follows the camera.
const RAIN_N = 1500, RAIN_R = 16;
let rain = null, rainV = null;
function buildRain() {
const p = new Float32Array(RAIN_N * 6);
rainV = new Float32Array(RAIN_N);
for (let i = 0; i < RAIN_N; i++) {
const x = (Math.random() * 2 - 1) * RAIN_R, z = (Math.random() * 2 - 1) * RAIN_R, y = Math.random() * 16;
p.set([x, y, z, x + 0.03, y + 0.5, z + 0.02], i * 6);
rainV[i] = 16 + Math.random() * 6;
}
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.BufferAttribute(p, 3));
rain = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x9fb4ff, transparent: true, opacity: 0.35, depthWrite: false }));
rain.frustumCulled = false;
scene.add(rain);
}
function stepRain(dt) {
if (!rain) return;
rain.position.set(cam.x, 0, cam.z);
const a = rain.geometry.attributes.position.array;
const n = rain.geometry.drawRange.count === Infinity ? RAIN_N : rain.geometry.drawRange.count / 2;
for (let i = 0; i < n; i++) {
const k = i * 6;
const dy = rainV[i] * dt;
a[k + 1] -= dy;
a[k + 4] -= dy;
if (a[k + 1] < 0) {
if (Math.random() < 0.04) splash(cam.x + a[k], cam.z + a[k + 2]);
const y = 14 + Math.random() * 3;
a[k + 1] = y;
a[k + 4] = y + 0.5;
}
}
rain.geometry.attributes.position.needsUpdate = true;
}

// Sparks: a pool of additive points with velocity and gravity.
const SPARK_N = 300;
let sparkPts = null;
const sparks = [];
function buildSparks() {
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(SPARK_N * 3), 3));
g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(SPARK_N * 3), 3));
sparkPts = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.16, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
sparkPts.frustumCulled = false;
scene.add(sparkPts);
}
function spawnSparks(v, color, n, speed, up) {
const c = neonCol(color || "#ffd23f", 0.4);
for (let i = 0; i < n; i++) {
if (sparks.length >= SPARK_N) sparks.shift();
const a = Math.random() * Math.PI * 2, s = (speed || 3) * (0.4 + Math.random());
sparks.push({ x: v.x, y: v.y, z: v.z, vx: Math.cos(a) * s, vy: (up == null ? 2 : up) + Math.random() * 2.5, vz: Math.sin(a) * s, life: 0.3 + Math.random() * 0.35, c });
}
}
function splash(x, z) {
if (sparks.length > SPARK_N - 20) return;
const l = legend(Math.floor(x), Math.floor(z));
if (l.wall) return;
sparks.push({ x, y: groundY(x, z) + 0.02, z, vx: 0, vy: 1.2, vz: 0, life: 0.18, c: new THREE.Color(0x6f80c0) });
}
function stepSparks(dt) {
if (!sparkPts) return;
const p = sparkPts.geometry.attributes.position.array, c = sparkPts.geometry.attributes.color.array;
let j = 0;
for (let i = sparks.length - 1; i >= 0; i--) {
const s = sparks[i];
s.life -= dt;
if (s.life <= 0) { sparks.splice(i, 1); continue; }
s.vy -= 9 * dt;
s.x += s.vx * dt;
s.y = Math.max(0.02, s.y + s.vy * dt);
s.z += s.vz * dt;
}
for (const s of sparks) {
p[j * 3] = s.x; p[j * 3 + 1] = s.y; p[j * 3 + 2] = s.z;
const k = Math.min(1, s.life * 3);
c[j * 3] = s.c.r * k; c[j * 3 + 1] = s.c.g * k; c[j * 3 + 2] = s.c.b * k;
j++;
}
sparkPts.geometry.setDrawRange(0, j);
sparkPts.geometry.attributes.position.needsUpdate = true;
sparkPts.geometry.attributes.color.needsUpdate = true;
}
// Cartoon "blood" and oil splats on the ground; they fade after a while.
let SPLAT_TEX = null, STAR_TEX = null;
const decals = [];
function groundSplat(pos, oil) {
if (!SPLAT_TEX) SPLAT_TEX = { blood: splatTexture("#c0102a", "#ff4060"), oil: splatTexture("#141a10", "#3a5a20") };
const m = new THREE.Mesh(new THREE.PlaneGeometry(0.7 + Math.random() * 0.5, 0.7 + Math.random() * 0.5).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: oil ? SPLAT_TEX.oil : SPLAT_TEX.blood, transparent: true, depthWrite: false }));
m.rotation.y = Math.random() * 6.3;
m.position.set(pos.x + (Math.random() - 0.5) * 0.5, groundY(pos.x, pos.z) + 0.02 + decals.length * 0.0005, pos.z + (Math.random() - 0.5) * 0.5);
scene.add(m);
decals.push({ m, t: performance.now() });
if (decals.length > 36) { const d = decals.shift(); scene.remove(d.m); d.m.geometry.dispose(); d.m.material.dispose(); }
}
function stepDecals(real) {
for (let i = decals.length - 1; i >= 0; i--) {
const d = decals[i], a = (real - d.t) / 1000;
if (a > 14) { scene.remove(d.m); d.m.geometry.dispose(); d.m.material.dispose(); decals.splice(i, 1); }
else if (a > 10) d.m.material.opacity = 1 - (a - 10) / 4;
}
}
// A white impact star at the point of contact.
function impactStar(pos, y, big) {
if (!STAR_TEX) STAR_TEX = starTexture();
const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: STAR_TEX, transparent: true, depthTest: false, blending: THREE.AdditiveBlending }));
s.position.set(pos.x, pos.y + (y || 0.8), pos.z);
s.material.rotation = Math.random() * 3;
fxAdd(s, big ? 180 : 120, (k) => { s.scale.setScalar((big ? 1.8 : 1.1) * (0.4 + k)); s.material.opacity = 1 - k; });
}

const dyn = { fires: [], ripples: [], ghosts: [], drones: [], neon: [], floaters: [], fx: [] };
function pickBox(o, w, h, d, kind) {
const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ visible: false }));
m.position.set(o.x + 0.5, h / 2, o.y + 0.5);
m.userData = { kind: kind || "obj", id: o.id, o };
scene.add(m);
pickables.push(m);
return m;
}
const FACE = { n: Math.PI, s: 0, e: Math.PI / 2, w: -Math.PI / 2 };
let FLAME_TEX = null;
function buildObject(cards, gm, o) {
const cx = o.x + 0.5, cz = o.y + 0.5;
if (o.type === "bank") {
cards.add(4, cx, 0, cz, 1.0, 1.0, 0.4);
pickBox(o, 1, 1, 1);
} else if (o.type === "fire") {
cards.add(5, cx, 0, cz, 0.9, 0.9, 0.3);
if (!FLAME_TEX) FLAME_TEX = flameTexture();
const flame = new THREE.Sprite(new THREE.SpriteMaterial({ map: FLAME_TEX, transparent: true, depthWrite: false }));
flame.center.set(0.5, 0);
flame.scale.set(0.7, 1.0, 1);
flame.position.set(cx, 0.62, cz);
scene.add(flame);
dyn.fires.push(flame);
const light = new THREE.PointLight(0xff8a3c, 1.6, 7);
light.position.set(cx, 1.3, cz);
scene.add(light);
flame.userData.light = light;
pickBox(o, 1, 1.2, 1);
} else if (o.type === "stall") {
cards.add(6, cx, 0, cz, 1.4, 1.4, 0.2);
pickBox(o, 1, 1.4, 1);
} else if (o.type === "lever") {
cards.add(7, cx, 0, cz, 0.9, 0.9, 0.6);
pickBox(o, 0.8, 1, 0.8);
} else if (o.type === "sign") {
cards.add(8, cx, 0, cz, 0.9, 1.3, 0.3);
pickBox(o, 0.8, 1.4, 0.8);
} else if (o.type === "fish") {
const g = new THREE.Group();
for (let i = 0; i < 2; i++) {
const r = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.27, 8), new THREE.MeshBasicMaterial({ color: neonCol("#22e8ff", 0.5), transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
r.rotation.x = -Math.PI / 2;
r.userData.phase = i * 0.5;
g.add(r);
}
g.position.set(cx, -0.08, cz);
scene.add(g);
dyn.ripples.push(g);
pickBox(o, 1, 0.5, 1).position.y = 0;
} else if (o.type === "billboard") {
// a holo billboard: thin posts, a glowing frame, the comic panel
const ry = FACE[o.face || "s"] || 0;
const g = new THREE.Group();
const post = new THREE.MeshLambertMaterial({ color: 0x2a2d3a });
for (const dx of [-0.55, 0.55]) {
const p = new THREE.Mesh(G.box, post);
p.scale.set(0.06, 1.9, 0.06);
p.position.set(dx, 0.95, -0.02);
g.add(p);
}
const col = o.id && o.id.indexOf("grave") === 0 ? "#a6ff2e" : o.id && o.id.indexOf("wall") === 0 ? "#ff2ec4" : "#22e8ff";
const frame = new THREE.Mesh(new THREE.PlaneGeometry(1.24, 1.24), glowMat(col, 1, 0.25));
frame.position.set(0, 1.35, -0.01);
g.add(frame);
const back = new THREE.Mesh(new THREE.PlaneGeometry(1.24, 1.24), new THREE.MeshBasicMaterial({ color: 0x0d0a18 }));
back.rotation.y = Math.PI;
back.position.set(0, 1.35, -0.02);
g.add(back);
const pic = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.1), new THREE.MeshBasicMaterial({ color: 0x8a8a8a }));
pic.position.set(0, 1.35, 0.01);
g.add(pic);
loadSvgTexture(o.img, (tex) => { pic.material = new THREE.MeshBasicMaterial({ map: tex, color: 0xa8a8a8 }); });
const beam = new THREE.Mesh(new THREE.ConeGeometry(0.75, 0.5, 4, 1, true), glowMat(col, 0.16, 0.3));
beam.rotation.y = Math.PI / 4;
beam.position.set(0, 0.3, 0.15);
g.add(beam);
g.position.set(cx, 0, cz);
g.rotation.y = ry;
scene.add(g);
const pb = pickBox(o, 1.3, 2.3, 0.6);
pb.rotation.y = ry;
}
}
const texCache = new Map();
function loadSvgTexture(src, cb) {
if (texCache.has(src)) return cb(texCache.get(src));
const img = new Image();
img.onload = () => {
const c = newCanvas(128, 128);
const ctx = c.getContext("2d");
ctx.fillStyle = "#ece0c0";
ctx.fillRect(0, 0, 128, 128);
try { ctx.drawImage(img, 0, 0, 128, 128); } catch (e) {}
ctx.fillStyle = "rgba(20,40,80,0.2)";
for (let y = 0; y < 128; y += 2) ctx.fillRect(0, y, 128, 1);
const t = nearestTex(c);
texCache.set(src, t);
cb(t);
};
img.src = "/" + src.replace(/^\//, "");
}

// ---------- characters ----------
function hashColor(s, sat, lig) {
let h = 0;
for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
return new THREE.Color().setHSL((h % 360) / 360, sat || 0.55, lig || 0.5);
}
function part(group, geo, color, sx, sy, sz, x, y, z, opts) {
const mat = opts && opts.mat ? opts.mat : opts && opts.glow ? glowMat(color, opts.op, opts.k) : toon(color);
const m = new THREE.Mesh(geo, mat);
m.scale.set(sx, sy, sz);
m.position.set(x, y, z);
m.castShadow = !(opts && opts.glow);
group.add(m);
if (!(opts && (opts.noOutline || opts.glow))) {
const o = new THREE.Mesh(geo, OUTLINE);
o.scale.set(sx * 1.12 + 0.03, sy * 1.08 + 0.03, sz * 1.12 + 0.03);
o.position.set(x, y, z);
group.add(o);
m.userData.ol = o;
}
return m;
}
function rot(m, axis, v) {
m.rotation[axis] = v;
if (m.userData.ol) m.userData.ol.rotation[axis] = v;
return m;
}
function blobShadow(group, r) {
const s = new THREE.Mesh(new THREE.CircleGeometry(r || 0.35, 12), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }));
s.rotation.x = -Math.PI / 2;
s.position.y = 0.03;
group.add(s);
}
function pivot(parent, x, y, z) {
const p = new THREE.Group();
p.position.set(x, y, z);
parent.add(p);
return p;
}
// A cyber-fantasy hero: long coat, glowing visor and trims, a cape, and
// limbs on pivots so they can walk, wind up and swing.
// ---------- 2D sprites: canvas-drawn, ink-outlined, hard cel shading ----------
// Every character is a side-view sprite sheet drawn at low resolution with
// frames for idle, run, attack (wind-up, smear, follow-through), hit and
// death, then billboarded into the 3D world with nearest-neighbor filtering.
const FB = 80; // base frame size (px); figures stand on y=76, centered at x=40
const FRAMES = ["idle0", "idle1", "run0", "run1", "run2", "run3", "atk0", "atk1", "atk2", "hit", "dead"];
const FI = Object.fromEntries(FRAMES.map((f, i) => [f, i]));
const NF = FRAMES.length;
const INK = "#07050c";
const NEON = ["#ff2ec4", "#22e8ff", "#a6ff2e", "#ffb020"];
function shade(hex, k) { return "#" + new THREE.Color(hex).multiplyScalar(k).getHexString(); }
function cpath(ctx, pts, close) {
ctx.beginPath();
ctx.moveTo(pts[0][0], pts[0][1]);
for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
if (close) ctx.closePath();
}
function inkLine(ctx, pts, w, col) {
ctx.lineJoin = "miter";
ctx.lineCap = "square";
cpath(ctx, pts);
ctx.strokeStyle = INK;
ctx.lineWidth = w + 2.5;
ctx.stroke();
ctx.strokeStyle = col;
ctx.lineWidth = w;
ctx.stroke();
}
function inkPoly(ctx, pts, col, ink) {
ctx.lineJoin = "miter";
cpath(ctx, pts, true);
ctx.strokeStyle = INK;
ctx.lineWidth = ink == null ? 2.5 : ink;
if (ctx.lineWidth) ctx.stroke();
ctx.fillStyle = col;
ctx.fill();
}
function glowLine(ctx, pts, w, col) {
ctx.save();
ctx.shadowColor = col;
ctx.shadowBlur = 4;
ctx.lineCap = "square";
cpath(ctx, pts);
ctx.strokeStyle = col;
ctx.lineWidth = w;
ctx.stroke();
ctx.restore();
}
const P = (x, y, a, l) => [x + Math.sin(a) * l, y + Math.cos(a) * l];
// Poses: angles in radians, 0 = straight down, positive = toward facing.
function humanPose(f) {
const base = { lean: 0.08, bob: 0, tF: 0.3, sF: -0.15, tB: -0.3, sB: 0.1, aF: 0.7, fF: -1.6, aB: 0.35, fB: -1.3, head: 0, smear: 0, run: 0 };
if (f === "idle1") return Object.assign(base, { bob: 1, aF: 0.6, fF: -1.5, head: 0.05 });
if (f.startsWith("run")) {
const ph = (+f[3]) * Math.PI / 2;
return Object.assign(base, { lean: 0.32, bob: Math.abs(Math.sin(ph)) * 2 - 1, tF: 0.85 * Math.sin(ph), sF: -0.9 * (1 + Math.cos(ph)) / 2 - 0.15, tB: 0.85 * Math.sin(ph + Math.PI), sB: -0.9 * (1 + Math.cos(ph + Math.PI)) / 2 - 0.15, aF: -0.8 * Math.sin(ph), fF: -1.3, aB: 0.8 * Math.sin(ph), fB: -1.3, run: 1 });
}
if (f === "atk0") return Object.assign(base, { lean: -0.22, tF: 0.45, sF: -0.3, tB: -0.5, sB: 0.2, aF: -2.6, fF: -0.6, aB: 0.9, fB: -1.2, head: -0.1 });
if (f === "atk1") return Object.assign(base, { lean: 0.5, bob: 2, tF: 1.0, sF: -0.7, tB: -0.9, sB: 0.3, aF: 1.6, fF: 0, aB: -0.6, fB: -0.8, smear: 1 });
if (f === "atk2") return Object.assign(base, { lean: 0.35, bob: 1, tF: 0.8, sF: -0.5, tB: -0.7, sB: 0.2, aF: 1.15, fF: -0.25, aB: -0.3, fB: -1.0 });
if (f === "hit") return Object.assign(base, { lean: -0.45, tF: 0.2, sF: 0, tB: -0.45, sB: 0.2, aF: -1.3, fF: -0.4, aB: -1.7, fB: -0.3, head: -0.45 });
return base;
}
// A humanoid: hero, Herald, Grubbins, gremlins, the golem and the lich.
function drawHuman(ctx, f, o) {
const p = humanPose(f);
const bulk = o.bulk || 1;
const hx = 40, hy = 47 + p.bob + (o.robe ? -2 : 0);
const torso = 17 * (o.tall || 1);
const [sx, sy] = P(hx, hy, Math.PI - p.lean, torso);
const legW = 5 * bulk, armW = 4 * bulk;
const pants = o.pants || "#1a1726", pantsB = shade(pants, 0.6);
const coatB = shade(o.coat, 0.55);
const limb = (x, y, a1, l1, a2, l2, w, col) => { const k = P(x, y, a1, l1); const e = P(k[0], k[1], a1 + a2, l2); inkLine(ctx, [[x, y], k, e], w, col); return e; };
// smear arc and motion lines go behind the figure
if (p.smear) {
ctx.save();
ctx.globalAlpha = 0.85;
ctx.fillStyle = o.slash || "#e8fbff";
ctx.beginPath();
ctx.moveTo(sx, sy);
ctx.arc(sx, sy, 30 * bulk, -2.3, 0.5);
ctx.closePath();
ctx.fill();
ctx.globalAlpha = 1;
ctx.fillStyle = o.trim;
ctx.beginPath();
ctx.arc(sx, sy, 31 * bulk, -2.0, 0.45);
ctx.arc(sx, sy, 24 * bulk, 0.45, -2.0, true);
ctx.fill();
ctx.strokeStyle = "rgba(230,250,255,.85)";
ctx.lineWidth = 1.5;
for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.moveTo(4 + i * 3, 30 + i * 9); ctx.lineTo(22 + i * 2, 30 + i * 9); ctx.stroke(); }
ctx.restore();
}
if (o.run && p.run) { // speed lines when sprinting
ctx.strokeStyle = "rgba(200,230,255,.45)";
ctx.lineWidth = 1;
for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(6, 34 + i * 10); ctx.lineTo(16, 34 + i * 10); ctx.stroke(); }
}
// back leg and back arm
if (!o.robe) {
const fb = limb(hx - 2, hy, p.tB, 14, p.sB, 14, legW, pantsB);
inkLine(ctx, [fb, [fb[0] + 5, fb[1]]], 3.5 * bulk, "#0c0a12");
}
const shB = [sx - 3, sy + 2];
const hb = limb(shB[0], shB[1], p.aB, 10, p.fB, 10, armW, coatB);
// coat tail / cape trailing behind
const tail = p.run ? 8 : p.smear ? 10 : 3;
inkPoly(ctx, [[sx - 5, sy + 1], [hx - 8 - tail, hy + 15 - (p.run ? 3 : 0)], [hx - 2 - tail * 0.4, hy + 18], [hx + 2, hy + 6]], coatB);
// torso: angular coat with a hard shadow on the back half
const w1 = 7 * bulk, w2 = 8 * bulk;
if (o.robe) {
inkPoly(ctx, [[sx - w1, sy], [sx + w1, sy + 1], [hx + 13, 76], [hx - 14, 76]], o.coat);
inkPoly(ctx, [[sx - w1, sy], [sx - 1, sy], [hx - 2, 76], [hx - 14, 76]], coatB, 0);
} else {
inkPoly(ctx, [[sx - w1, sy - 1], [sx + w1, sy + 1], [hx + w2, hy + 9], [hx - w2, hy + 9]], o.coat);
inkPoly(ctx, [[sx - w1, sy - 1], [sx - 1, sy], [hx - 2, hy + 9], [hx - w2, hy + 9]], coatB, 0);
}
glowLine(ctx, [[hx - w2 + 1, hy + 1], [hx + w2 - 1, hy + 1]], 1.6, o.trim);
glowLine(ctx, [[sx + 2, sy + 2], [hx + 3, hy + 8]], 1.2, o.trim);
if (o.tie) inkLine(ctx, [[sx + 2, sy + 2], [sx + 3, sy + 12]], 2, o.tie);
if (o.cracks) { glowLine(ctx, [[sx - 2, sy + 4], [sx + 3, sy + 9], [hx - 1, hy + 2]], 1.5, o.cracks); glowLine(ctx, [[sx + 4, sy + 3], [hx + 4, hy + 5]], 1.2, o.cracks); }
if (o.deck) inkPoly(ctx, [[hx + 3, hy - 1], [hx + 9, hy - 1], [hx + 9, hy + 4], [hx + 3, hy + 4]], o.deck);
// front leg
if (!o.robe) {
const ff = limb(hx + 2, hy, p.tF, 14, p.sF, 14, legW, pants);
inkLine(ctx, [ff, [ff[0] + 5, ff[1]]], 3.5 * bulk, "#0c0a12");
glowLine(ctx, [[ff[0] - 1, ff[1] - 4], [ff[0] + 3, ff[1] - 4]], 1, o.trim);
}
// head: angular, with a visor
const hr = 6 * (o.headScale || 1);
const [cx, cy] = P(sx, sy, Math.PI - p.lean - p.head, hr + 1);
const skin = o.skin || "#e8b48a";
const head = [[cx - hr, cy - hr * 0.6], [cx - hr * 0.4, cy - hr], [cx + hr * 0.7, cy - hr * 0.9], [cx + hr, cy - hr * 0.1], [cx + hr * 0.75, cy + hr * 0.8], [cx - hr * 0.3, cy + hr], [cx - hr, cy + hr * 0.4]];
inkPoly(ctx, head, o.skull ? "#e8e0d0" : skin);
inkPoly(ctx, [[cx - hr, cy - hr * 0.6], [cx - hr * 0.2, cy - hr * 0.5], [cx - hr * 0.3, cy + hr], [cx - hr, cy + hr * 0.4]], shade(o.skull ? "#e8e0d0" : skin, 0.6), 0);
if (o.ears) {
inkPoly(ctx, [[cx - 2, cy - 3], [cx - 12, cy - 7], [cx - 3, cy + 1]], skin);
inkPoly(ctx, [[cx + 2, cy - 4], [cx + 9, cy - 10], [cx + 4, cy - 1]], skin);
}
if (o.hair) inkPoly(ctx, [[cx - hr - 1, cy - 1], [cx - hr - 4, cy - hr - 2], [cx - 2, cy - hr - 4], [cx + 1, cy - hr - 1], [cx + 5, cy - hr - 4], [cx + hr + 1, cy - hr * 0.5], [cx - 1, cy - hr * 0.6]], o.hair);
if (o.hood) inkPoly(ctx, [[cx - hr - 2, cy + hr], [cx - hr - 3, cy - hr], [cx + 1, cy - hr - 4], [cx + hr + 1, cy - hr * 0.2], [cx + 1, cy - hr * 0.5], [cx - hr + 2, cy + hr * 0.2]], o.hood);
if (o.beard) inkPoly(ctx, [[cx - 1, cy + 2], [cx + hr + 1, cy + 1], [cx + 3, cy + hr + 9], [cx - 3, cy + hr + 3]], o.beard);
if (o.skull) { inkPoly(ctx, [[cx + 1, cy - 2], [cx + 4, cy - 2], [cx + 4, cy + 1], [cx + 1, cy + 1]], o.visor, 1); inkLine(ctx, [[cx + 1, cy + 4], [cx + 5, cy + 4]], 1, INK); }
else if (o.visor) {
ctx.save();
ctx.shadowColor = o.visor;
ctx.shadowBlur = 5;
inkPoly(ctx, [[cx - 1, cy - 2.5], [cx + hr + 2, cy - 2], [cx + hr + 1, cy + 1.5], [cx - 1, cy + 1]], o.visor, 1.5);
ctx.restore();
}
if (o.hat === "wizard") { inkPoly(ctx, [[cx - hr - 4, cy - hr + 2], [cx + hr + 4, cy - hr + 1], [cx - 6, cy - hr - 20], [cx - 12, cy - hr - 16]], o.hatCol || "#3a1a7a"); glowLine(ctx, [[cx - hr - 2, cy - hr], [cx + hr + 2, cy - hr - 1]], 2, o.trim); }
else if (o.hat === "crown") inkPoly(ctx, [[cx - hr, cy - hr + 1], [cx - hr, cy - hr - 6], [cx - 2, cy - hr - 2], [cx + 1, cy - hr - 8], [cx + 3, cy - hr - 2], [cx + hr, cy - hr - 6], [cx + hr, cy - hr + 1]], "#ffd23f");
else if (o.hat === "top") { inkPoly(ctx, [[cx - hr - 3, cy - hr + 1], [cx + hr + 3, cy - hr + 1], [cx + hr + 3, cy - hr - 1], [cx - hr - 3, cy - hr - 1]], "#15121e"); inkPoly(ctx, [[cx - hr + 1, cy - hr - 1], [cx + hr - 1, cy - hr - 1], [cx + hr - 1, cy - hr - 10], [cx - hr + 1, cy - hr - 10]], "#15121e"); glowLine(ctx, [[cx - hr + 1, cy - hr - 3], [cx + hr - 1, cy - hr - 3]], 1.5, "#ff2ec4"); }
else if (o.hat === "cone") inkPoly(ctx, [[cx - hr - 1, cy - hr + 2], [cx + hr + 1, cy - hr + 2], [cx, cy - hr - 9]], o.hatCol || "#8a8a8a");
// front arm, glove and weapon
const shF = [sx + 3, sy + 2];
const k = P(shF[0], shF[1], p.aF, 10);
const hand = P(k[0], k[1], p.aF + p.fF, 10);
if (o.weapon) {
const a = p.aF + p.fF + (p.smear ? 0.2 : 0.9);
const tip = P(hand[0], hand[1], Math.PI - a, -18 * (o.weaponLen || 1));
ctx.save();
ctx.shadowColor = o.weapon;
ctx.shadowBlur = 6;
inkLine(ctx, [hand, tip], 2, o.weapon);
ctx.restore();
}
inkLine(ctx, [shF, k, hand], armW, o.coat);
glowLine(ctx, [[hand[0] - 2, hand[1] - 2], [hand[0] + 2, hand[1] - 2]], 1.2, o.trim);
inkPoly(ctx, [[hand[0] - 2, hand[1] - 2], [hand[0] + 2.5, hand[1] - 2], [hand[0] + 2.5, hand[1] + 2.5], [hand[0] - 2, hand[1] + 2.5]], o.glove || "#121018", 1.5);
if (o.laptop) { inkPoly(ctx, [[hand[0], hand[1] - 1], [hand[0] + 9, hand[1] - 1], [hand[0] + 9, hand[1] + 2], [hand[0], hand[1] + 2]], "#222"); glowLine(ctx, [[hand[0] + 1, hand[1] - 2], [hand[0] + 8, hand[1] - 8]], 2, "#22e8ff"); }
}
// A robo-duck (and the boss duck, and the goose).
function drawDuck(ctx, f, o) {
let lean = 0, bob = 0, leg = 0, thrust = 0, smear = 0;
if (f === "idle1") bob = 1;
if (f.startsWith("run")) { leg = (+f[3]) % 2 ? 1 : -1; bob = (+f[3]) % 2; lean = 0.1; }
if (f === "atk0") { lean = -0.25; thrust = -3; }
if (f === "atk1") { lean = 0.35; thrust = 8; smear = 1; }
if (f === "atk2") { lean = 0.2; thrust = 4; }
if (f === "hit") { lean = -0.4; bob = -2; }
ctx.save();
ctx.translate(40, 76);
ctx.rotate(lean * 0.5);
ctx.translate(-40 + thrust * 0.5, -76 - bob);
const c = o.coat, cB = shade(c, 0.6);
if (smear) { ctx.fillStyle = "rgba(255,240,200,.8)"; ctx.beginPath(); ctx.moveTo(30, 42); ctx.lineTo(66, 34); ctx.lineTo(66, 50); ctx.closePath(); ctx.fill(); for (let i = 0; i < 3; i++) { ctx.fillStyle = "rgba(255,255,255,.6)"; ctx.fillRect(4 + i * 4, 44 + i * 7, 12, 1); } }
inkLine(ctx, [[36, 66], [34 + leg * 3, 76]], 2.5, "#ff8c1a");
inkLine(ctx, [[44, 66], [46 - leg * 3, 76]], 2.5, "#ff8c1a");
inkPoly(ctx, [[18, 56], [26, 47], [44, 48], [54, 58], [48, 69], [26, 70]], c);
inkPoly(ctx, [[18, 56], [26, 47], [30, 70], [26, 70]], cB, 0);
inkPoly(ctx, [[26, 52], [42, 54], [34, 62]], cB);
const hx = 47 + thrust, hy = 40;
inkLine(ctx, [[44, 50], [hx - 1, hy + 4]], 5, c);
inkPoly(ctx, [[hx - 7, hy - 2], [hx - 2, hy - 8], [hx + 6, hy - 6], [hx + 7, hy + 2], [hx + 1, hy + 6], [hx - 6, hy + 4]], c);
inkPoly(ctx, [[hx + 6, hy - 1], [hx + 15, hy + 1], [hx + 6, hy + 4]], "#ff8c1a");
if (o.visor) { ctx.save(); ctx.shadowColor = o.visor; ctx.shadowBlur = 5; inkPoly(ctx, [[hx - 3, hy - 4], [hx + 7, hy - 3], [hx + 7, hy - 1], [hx - 3, hy - 1]], o.visor, 1.5); ctx.restore(); }
else inkPoly(ctx, [[hx + 2, hy - 4], [hx + 4, hy - 4], [hx + 4, hy - 2], [hx + 2, hy - 2]], INK, 0);
if (o.antenna) { inkLine(ctx, [[hx - 2, hy - 7], [hx - 4, hy - 16]], 1, "#444"); glowLine(ctx, [[hx - 5, hy - 17], [hx - 3, hy - 17]], 3, o.antenna); }
if (o.bow) inkPoly(ctx, [[hx - 4, hy + 7], [hx + 2, hy + 4], [hx + 2, hy + 10]], o.bow, 1);
ctx.restore();
}
// The cable vine: a knot of wires with glowing tips and one big eye.
function drawCreep(ctx, f, o) {
const ph = FI[f] * 0.9;
const atk = f === "atk1" ? 1 : f === "atk2" ? 0.5 : 0;
ctx.strokeStyle = INK;
for (let i = 0; i < 5; i++) {
const a = -1.2 + i * 0.6 + Math.sin(ph + i) * 0.25 + (i === 4 ? atk * 0.9 : 0);
const len = 22 + (i === 4 ? atk * 14 : 0);
const ex = 40 + Math.sin(a) * len, ey = 52 - Math.cos(a) * len;
ctx.lineWidth = 5.5; ctx.beginPath(); ctx.moveTo(40, 56); ctx.quadraticCurveTo(40 + Math.sin(a + 0.6) * 12, 48, ex, ey); ctx.stroke();
ctx.lineWidth = 3; ctx.strokeStyle = shade(o.coat, 0.8); ctx.stroke(); ctx.strokeStyle = INK;
glowLine(ctx, [[ex - 1, ey], [ex + 1, ey]], 3, o.trim);
}
if (atk === 1) { ctx.fillStyle = "rgba(200,255,200,.6)"; ctx.beginPath(); ctx.moveTo(40, 50); ctx.arc(40, 50, 34, -1.4, 0.3); ctx.closePath(); ctx.fill(); }
const sq = f === "hit" ? 3 : 0;
inkPoly(ctx, [[24 + sq, 76], [20, 62], [30, 50], [46, 48], [58, 58], [56, 76]], o.coat);
inkPoly(ctx, [[24 + sq, 76], [20, 62], [30, 50], [34, 76]], shade(o.coat, 0.55), 0);
ctx.save(); ctx.shadowColor = "#ffe36e"; ctx.shadowBlur = 6;
inkPoly(ctx, [[38, 57], [46, 55], [48, 61], [40, 63]], "#ffe36e", 1.5);
ctx.restore();
inkPoly(ctx, [[42, 58], [45, 58], [45, 61], [42, 61]], INK, 0);
}
// A flickering hologram ghost.
function drawGhost(ctx, f, o) {
const g = f === "idle1" ? 2 : 0;
ctx.save();
ctx.translate(g, 0);
inkPoly(ctx, [[26, 74], [22, 40], [30, 24], [44, 20], [56, 30], [58, 50], [56, 74], [50, 68], [44, 75], [38, 68], [32, 75]], o.coat, 2);
ctx.fillStyle = shade(o.coat, 0.6);
cpath(ctx, [[26, 74], [22, 40], [30, 24], [34, 30], [32, 75]], true);
ctx.fill();
ctx.fillStyle = INK;
ctx.fillRect(38, 36, 4, 7);
ctx.fillRect(48, 36, 4, 7);
ctx.fillRect(41, 49, 8, 3);
if (o.extra) o.extra(ctx);
ctx.fillStyle = "rgba(0,0,0,.25)";
for (let y = 20; y < 76; y += 3) ctx.fillRect(18, y, 44, 1);
ctx.restore();
}
function drawGolemOrBoss(ctx, f, o) { drawHuman(ctx, f, o); }
// Build (and cache) a sprite sheet for a look + palette.
const SHEETS = new Map();
function sheetFor(key, draw, opts, scale) {
if (SHEETS.has(key)) return SHEETS.get(key);
const s = scale || 1;
const fw = Math.round(FB * s), fh = Math.round(FB * s);
const c = document.createElement("canvas");
c.width = fw * NF;
c.height = fh;
const ctx = c.getContext("2d");
FRAMES.forEach((f, i) => {
ctx.save();
ctx.translate(i * fw, 0);
ctx.beginPath();
ctx.rect(0, 0, fw, fh);
ctx.clip();
ctx.scale(s, s);
if (f === "dead") {
// lying flat on the ground, knocked out cold
ctx.translate(40, 76);
ctx.rotate(-Math.PI / 2);
ctx.translate(-40 + 4, -76 + 34);
ctx.scale(0.9, 0.9);
draw(ctx, "hit", opts);
} else draw(ctx, f, opts);
ctx.restore();
});
const tex = new THREE.CanvasTexture(c);
tex.magFilter = THREE.NearestFilter;
tex.minFilter = THREE.NearestFilter;
tex.generateMipmaps = false;
const sh = { tex, fw, fh, scale: s };
SHEETS.set(key, sh);
return sh;
}
// A sprite for an entity: the sheet's texture cloned so each one can show
// its own frame and face its own way.
function makeSprite(sheet, height, ghost) {
const tex = sheet.tex.clone();
tex.needsUpdate = true;
tex.repeat.set(1 / NF, 1);
const mat = new THREE.SpriteMaterial({ map: tex, transparent: !!ghost, opacity: ghost ? 0.7 : 1, alphaTest: ghost ? 0.05 : 0.5, depthWrite: !ghost });
const s = new THREE.Sprite(mat);
s.center.set(0.5, 0.04);
s.scale.set(height, height, 1);
s.userData.frame = -1;
return s;
}
function setFrame(s, name, flip) {
const i = FI[name] == null ? 0 : FI[name];
const key = i * 2 + (flip ? 1 : 0);
if (s.userData.frame === key) return;
s.userData.frame = key;
const m = s.material.map;
m.repeat.x = (flip ? -1 : 1) / NF;
m.offset.x = (flip ? i + 1 : i) / NF;
}
function charGroup(sheet, height, shadowR, ghost) {
const g = new THREE.Group();
blobShadow(g, shadowR || 0.35);
const spr = makeSprite(sheet, height, ghost);
g.add(spr);
g.userData.spr = spr;
g.userData.h = height;
return g;
}
function heroOpts(name, eq) {
let h = 0;
for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
const trim = NEON[h % NEON.length];
const coat = "#" + new THREE.Color().setHSL(((h >> 3) % 360) / 360, 0.45, 0.36).getHexString();
const o = { coat, pants: "#2e2a40", trim, visor: NEON[(h >> 5) % NEON.length], hair: ["#15121e", "#e8e0d0", "#ff2ec4", "#22e8ff"][(h >> 7) % 4], skin: ["#e8b48a", "#c68a5e", "#8a5a3a", "#f0c8a0"][(h >> 9) % 4], run: true };
eq = eq || {};
const hand = eq.hand && ITEMS[eq.hand];
if (hand) o.weapon = "#" + new THREE.Color(RCOL[hand.rarity] || 0xb9b9b9).lerp(new THREE.Color(1, 1, 1), 0.35).getHexString();
const head = eq.head && ITEMS[eq.head];
if (head) {
o.hair = null;
o.hat = head.id === "crown-meh" ? "crown" : head.id === "questionable-hat" ? "top" : "cone";
o.hatCol = "#" + new THREE.Color(RCOL[head.rarity] || 0x888888).getHexString();
}
o.slash = hand ? o.weapon : "#e8fbff";
return o;
}
const RCOL = { common: 0xb9b9b9, uncommon: 0x5fd35f, rare: 0x4aa8ff, mythic: 0xff7a1a, pet: 0xffd23f, quest: 0xc77dff };
function makeHero(info) {
const o = heroOpts(info.name || "?", info.eq);
const key = "hero:" + JSON.stringify(o);
return charGroup(sheetFor(key, drawHuman, o), 2.0);
}
function dressPlayer(e) {
const o = heroOpts(e.info.name || "?", e.info.eq);
const key = "hero:" + JSON.stringify(o);
const u = e.obj.userData;
if (u.key !== key) {
u.key = key;
const sh = sheetFor(key, drawHuman, o);
const old = u.spr.material.map;
const tex = sh.tex.clone();
tex.needsUpdate = true;
tex.repeat.copy(old.repeat);
tex.offset.copy(old.offset);
u.spr.material.map = tex;
u.spr.material.needsUpdate = true;
old.dispose();
}
if (e.info.pet && !e.pet) {
const sh = sheetFor("goose", drawDuck, { coat: "#f4f0e8", bow: "#ff2ec4" }, 0.55);
const p = charGroup(sh, 0.8, 0.18);
scene.add(p);
e.pet = p;
e.petPos = new THREE.Vector3(e.pos.x, 0, e.pos.z);
}
}
function makeMonster(type) {
const def = LOOT.monsters[type] || {};
const col = def.color || "#8fd14f";
let g;
if (def.shape === "duck") g = charGroup(sheetFor("mon:" + type, drawDuck, { coat: col, visor: "#ff2ec4", antenna: "#ff2ec4" }), 1.55, 0.38);
else if (def.shape === "creep") g = charGroup(sheetFor("mon:" + type, drawCreep, { coat: col, trim: "#a6ff2e" }), 1.7, 0.45);
else g = charGroup(sheetFor("mon:" + type, drawHuman, { coat: "#3e3456", pants: "#2a2238", skin: col, trim: "#ff3b3b", visor: "#ff3b3b", hood: "#3e3456", ears: true, laptop: true, headScale: 1.15, run: true }), 1.5, 0.32);
return g;
}
function makeNpc(n) {
let g, pickH = 1.6, pickW = 0.8;
const col = n.color || "#9ff3ff";
if (n.look === "ghost") {
const extra = n.id === "ghost-tay" ? (c) => { inkPoly(c, [[50, 20], [58, 16], [56, 26]], "#ff7ab6", 1); } : n.id === "ghost-pin" ? (c) => { inkPoly(c, [[50, 54], [56, 54], [56, 60], [50, 60]], "#d0d0d0", 1); } : n.id === "ghost-neeva" ? (c) => { glowLine(c, [[34, 58], [56, 58]], 2, "#3ddc4a"); } : null;
g = charGroup(sheetFor("npc:" + n.id, drawGhost, { coat: shade(col, 1), extra }), 1.8, 0.3, true);
const base = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.42, 0.06, 12), glowMat(col, 0.7, 0.2));
base.position.y = 0.03;
g.add(base);
dyn.ghosts.push(g);
} else if (n.look === "herald") {
g = charGroup(sheetFor("npc:herald", drawHuman, { coat: "#3a1a7a", trim: "#ffd23f", visor: "#22e8ff", skin: "#e8b48a", beard: "#e8e0d0", hat: "wizard", hatCol: "#2a1260", deck: "#22e8ff", weapon: "#b44dff", weaponLen: 1.3 }), 2.1);
} else if (n.look === "golem") {
g = charGroup(sheetFor("npc:golem", drawHuman, { coat: "#6a6274", pants: "#4a4454", skin: "#7a7284", trim: col, visor: col, cracks: col, bulk: 1.9, headScale: 0.9, glove: "#3a3640", slash: "#ffb070" }, 1.4), 3.0, 0.75);
pickH = 2.4; pickW = 1.4;
} else if (n.look === "bigduck") {
g = charGroup(sheetFor("npc:bigduck", drawDuck, { coat: col, visor: "#ff2ec4", antenna: "#22e8ff" }, 1.6), 2.6, 0.9);
pickH = 2.2; pickW = 1.6;
} else if (n.look === "lich") {
g = charGroup(sheetFor("npc:lich", drawHuman, { coat: "#1a1428", trim: col, skull: true, visor: col, robe: true, tie: col, hat: "top", weapon: col, weaponLen: 1.2, slash: "#e0b0ff" }, 1.3), 2.7, 0.5);
dyn.floaters.push(g);
pickH = 2.6;
} else {
g = charGroup(sheetFor("npc:" + n.id, drawHuman, { coat: "#4a3a2a", pants: "#2a2218", trim: "#3dffb4", skin: "#8fc46a", ears: true, visor: "#3dffb4", hood: null, hat: null }, 0.9), 1.85);
}
if (g.userData.light === undefined && (n.look === "golem" || n.look === "lich")) {
const l = new THREE.PointLight(new THREE.Color(col), 1.4, 6);
l.position.set(0, 1.6, 0.6);
g.add(l);
}
g.position.set(n.x + 0.5, groundY(n.x, n.y), n.y + 0.5);
scene.add(g);
const pb = new THREE.Mesh(new THREE.BoxGeometry(pickW, pickH, pickW), new THREE.MeshBasicMaterial({ visible: false }));
pb.position.y = pickH / 2;
pb.userData = { kind: "npc", id: n.id, o: n };
g.add(pb);
pickables.push(pb);
return g;
}

// ---------- entities ----------
const players = new Map(); // id -> {info, obj, pos, from, to, t0, tag, ...}
const mons = new Map();
const npcs = new Map();
const labels = $("#w-labels");
function lerpEnt(e, x, y) {
const tx = x + 0.5, tz = y + 0.5;
if (e.to && e.to.x === tx && e.to.z === tz) return;
e.from = e.pos.clone();
e.to = new THREE.Vector3(tx, groundY(x, y), tz);
e.t0 = simNow;
e.tx = x;
e.ty = y;
const dx = tx - e.from.x, dz = tz - e.from.z;
if (Math.abs(dx) + Math.abs(dz) > 0.01) e.obj.rotation.y = Math.atan2(dx, dz);
if (e.from.distanceTo(e.to) > 4) { e.from = e.to.clone(); e.pos.copy(e.to); }
}
function newEnt(obj, x, y) {
const e = { obj, pos: new THREE.Vector3(x + 0.5, groundY(x, y), y + 0.5), tx: x, ty: y };
e.from = e.pos.clone();
e.to = e.pos.clone();
e.t0 = 0;
obj.position.copy(e.pos);
scene.add(obj);
return e;
}
function addPlayer(info) {
let e = players.get(info.id);
if (!e) {
const isMe = info.id === myId;
const obj = makeHero(info);
e = newEnt(obj, info.x, info.y);
e.info = info;
e.tag = el("div", "w-tag" + (isMe ? " me" : ""));
labels.appendChild(e.tag);
const pb = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.4, 0.7), new THREE.MeshBasicMaterial({ visible: false }));
pb.position.y = 0.7;
pb.userData = { kind: "player", id: info.id };
obj.add(pb);
e.pick = pb;
pickables.push(pb);
players.set(info.id, e);
} else {
lerpEnt(e, info.x, info.y);
}
e.info = Object.assign(e.info || {}, info);
e.hp = info.hp;
e.max = info.max;
e.tag.innerHTML = `${esc(e.info.name)}${e.info.guest ? ' <span class="g">guest</span>' : ""}${e.info.lvl ? ` <span class="g">R${e.info.lvl}</span>` : ""}`;
dressPlayer(e);
return e;
}
function removePlayer(id) {
const e = players.get(id);
if (!e) return;
scene.remove(e.obj);
if (e.pet) scene.remove(e.pet);
e.tag.remove();
if (e.bubble) e.bubble.remove();
if (e.hpbar) e.hpbar.remove();
const i = pickables.indexOf(e.pick);
if (i >= 0) pickables.splice(i, 1);
players.delete(id);
}
function addMon(id, type, x, y, hp, max, dead) {
let e = mons.get(id);
if (!e) {
const obj = makeMonster(type);
e = newEnt(obj, x, y);
e.type = type;
e.def = LOOT.monsters[type] || { name: type, level: 1 };
const pb = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.2, 0.9), new THREE.MeshBasicMaterial({ visible: false }));
pb.position.y = 0.6;
pb.userData = { kind: "mon", id };
obj.add(pb);
e.pick = pb;
pickables.push(pb);
mons.set(id, e);
}
e.hp = hp;
e.max = max;
if (!dead && e.dead) { e.tx = x; e.ty = y; }
setMonDead(e, dead);
if (!dead) lerpEnt(e, x, y);
return e;
}
function setMonDead(e, dead) {
dead = !!dead;
if (e.dead === dead) return;
e.dead = dead;
if (dead) {
e.dying = performance.now();
} else {
e.dying = 0;
e.obj.visible = true;
e.obj.scale.set(1, 1, 1);
e.obj.rotation.z = 0;
e.pos.set(e.tx + 0.5, groundY(e.tx, e.ty), e.ty + 0.5);
e.from = e.pos.clone();
e.to = e.pos.clone();
}
}
function clearEntities() {
for (const id of [...players.keys()]) removePlayer(id);
for (const e of mons.values()) {
scene.remove(e.obj);
if (e.hpbar) e.hpbar.remove();
const i = pickables.indexOf(e.pick);
if (i >= 0) pickables.splice(i, 1);
}
mons.clear();
}
function buildNpcs() {
for (const n of MAP.npcs) {
const obj = makeNpc(n);
const tag = el("div", "w-tag npc" + (n.battle ? " boss" : ""), n.name);
labels.appendChild(tag);
npcs.set(n.id, { n, obj, tag, pos: obj.position.clone(), tagH: n.look === "lich" ? 3.0 : n.look === "golem" || n.look === "bigduck" ? 2.6 : 1.85 });
}
}

// ---------- overlay: projected labels, bubbles, splats, bursts ----------
const vtmp = new THREE.Vector3();
function screenOf(v3, yOff) {
vtmp.set(v3.x, v3.y + (yOff || 0), v3.z).project(camera);
if (vtmp.z > 1) return null;
return { x: (vtmp.x + 1) / 2 * window.innerWidth, y: (1 - vtmp.y) / 2 * window.innerHeight };
}
function place(elm, v3, yOff) {
const s = screenOf(v3, yOff);
if (!s || s.x < -100 || s.y < -100 || s.x > window.innerWidth + 100 || s.y > window.innerHeight + 100) { elm.style.display = "none"; return null; }
elm.style.display = "";
elm.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
elm.style.left = "0";
elm.style.top = "0";
return s;
}
function bubble(e, text, npc) {
if (!e) return;
if (e.bubble) e.bubble.remove();
e.bubble = el("div", "w-bubble" + (npc ? " npc" : ""), text);
labels.appendChild(e.bubble);
e.bubbleUntil = performance.now() + 4500;
}
function spawnAt(v3, yOff, node, ms) {
const s = screenOf(v3, yOff);
if (!s) return;
node.style.left = s.x + "px";
node.style.top = s.y + "px";
labels.appendChild(node);
setTimeout(() => node.remove(), ms || 1100);
}
function splat(e, dmg, miss, crit) {
if (!e) return;
const n = el("div", "w-splat" + (miss ? " miss" : "") + (crit ? " crit" : ""), String(dmg));
spawnAt(e.pos, 0.7 + Math.random() * 0.3, n, 1000);
}
function floaty(e, text, cls) {
if (!e) return;
spawnAt(e.pos, 1.7, el("div", "w-floaty " + (cls || ""), text), 1600);
}
function burst(x, y, text, kind) {
const s = screenOf(new THREE.Vector3(x + 0.5, groundY(x, y), y + 0.5), 1.4);
if (!s) return;
const n = el("div", "w-burst " + (kind || ""), text);
n.style.left = Math.max(70, Math.min(window.innerWidth - 70, s.x)) + "px";
n.style.top = Math.max(60, s.y) + "px";
$("#w-sfx").appendChild(n);
setTimeout(() => n.remove(), 1500);
}
function hpbar(e) {
if (!e.hpbar) { e.hpbar = el("div", "w-hpbar"); e.hpbar.appendChild(el("i")); labels.appendChild(e.hpbar); }
e.hpbar.firstChild.style.width = Math.max(0, Math.min(100, (e.hp / e.max) * 100)) + "%";
e.hpUntil = performance.now() + 6000;
}

// ---------- camera & input ----------
const keys = new Set();
let hoverPt = null, lastHover = 0;
const ptrs = new Map();
let drag = null, pinch = null;
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("pointerdown", (e) => {
canvas.setPointerCapture(e.pointerId);
ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
closeMenu();
if (ptrs.size === 2) {
const [a, b] = [...ptrs.values()];
pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), dist: cam.dist };
drag = null;
} else if (ptrs.size === 1) {
drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false, button: e.button };
}
});
canvas.addEventListener("pointermove", (e) => {
const p = ptrs.get(e.pointerId);
if (e.pointerType === "mouse" && !p) { hoverPt = { x: e.clientX, y: e.clientY }; return; }
if (!p) return;
p.x = e.clientX;
p.y = e.clientY;
if (pinch && ptrs.size === 2) {
const [a, b] = [...ptrs.values()];
const d = Math.hypot(a.x - b.x, a.y - b.y);
cam.dist = Math.max(5, Math.min(22, pinch.dist * (pinch.d / Math.max(20, d))));
return;
}
if (drag) {
const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 8) drag.moved = true;
if (drag.moved) {
cam.yaw -= dx * 0.008;
cam.pitch = Math.max(0.45, Math.min(1.35, cam.pitch + dy * 0.005));
}
drag.x = e.clientX;
drag.y = e.clientY;
}
hoverPt = e.pointerType === "mouse" ? { x: e.clientX, y: e.clientY } : null;
});
function endPtr(e) {
const had = ptrs.has(e.pointerId);
ptrs.delete(e.pointerId);
if (!had) return;
if (pinch) { if (ptrs.size < 2) pinch = null; drag = null; return; }
if (drag && !drag.moved && e.type === "pointerup") clickAt(e.clientX, e.clientY, drag.button === 2);
drag = null;
}
canvas.addEventListener("pointerup", endPtr);
canvas.addEventListener("pointercancel", endPtr);
canvas.addEventListener("pointerleave", () => { hoverPt = null; $("#w-hover").hidden = true; });
canvas.addEventListener("wheel", (e) => {
e.preventDefault();
cam.dist = Math.max(5, Math.min(22, cam.dist * (1 + Math.sign(e.deltaY) * 0.1)));
}, { passive: false });
window.addEventListener("keydown", (e) => {
if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) { keys.add(e.key); e.preventDefault(); }
if (e.key === "Escape") { closeDlg(); closeWin(); closeMenu(); setTab(null); }
if (/^[1-9]$/.test(e.key)) {
if (battle) { const id = battle.moves[+e.key - 1]; if (id) battleMove(id); }
else useSkill(["strike", "dodge", "eat", "stop"][+e.key - 1]);
}
if (e.key === "Enter" && connected) { $("#w-chat-input").focus(); e.preventDefault(); }
});
window.addEventListener("keyup", (e) => keys.delete(e.key));
window.addEventListener("blur", () => keys.clear());
$("#w-compass").addEventListener("click", () => { cam.yaw = 0; });

const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function pickAt(cx, cy) {
const r = canvas.getBoundingClientRect();
ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
ray.setFromCamera(ndc, camera);
const hits = ray.intersectObjects(pickables, false);
for (const h of hits) {
const u = h.object.userData;
if (u.kind === "mon") { const m = mons.get(u.id); if (!m || m.dead) continue; }
if (u.kind === "player" && u.id === myId) continue;
return { thing: u };
}
const g = ray.intersectObject(groundMesh.userData.pick || groundMesh, false)[0];
if (g) return { tile: [Math.floor(g.point.x), Math.floor(g.point.z)], point: g.point };
return null;
}
function describe(u) {
if (u.kind === "mon") { const m = mons.get(u.id); return m ? `Attack <em>${esc(m.def.name)}</em> (level ${m.def.level})` : ""; }
if (u.kind === "npc") return u.o.battle ? `Challenge <em>${esc(u.o.name)}</em>` : `Talk-to <em>${esc(u.o.name)}</em>`;
if (u.kind === "player") { const p = players.get(u.id); return p ? `<em>${esc(p.info.name)}</em> (Renown ${p.info.lvl || 1})` : ""; }
const o = u.o;
if (!o) return "";
if (o.type === "fish") return `Fish <em>${esc(o.name)}</em>`;
if (o.type === "fire") return `Cook-at <em>${esc(o.name)}</em>`;
if (o.type === "bank") return `Open <em>${esc(o.name)}</em>`;
if (o.type === "stall") return `Trade <em>${esc(o.name)}</em>`;
if (o.type === "lever") return `Pull <em>${esc(o.name)}</em>`;
if (o.type === "billboard") return `Look-at <em>${esc(o.title)}</em>`;
if (o.type === "sign") return `Read <em>Signpost</em>`;
return esc(o.name || "");
}
let marker = null;
function showMarker(x, y, red) {
if (!marker) {
marker = new THREE.Group();
for (const r of [0.785, -0.785]) {
const b = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.04, 0.1), new THREE.MeshBasicMaterial({ color: 0xffe36e }));
b.rotation.y = r;
marker.add(b);
}
scene.add(marker);
}
marker.children.forEach((c) => c.material.color.set(red ? 0xff3030 : 0xffe36e));
marker.position.set(x + 0.5, groundY(x, y) + 0.06, y + 0.5);
marker.userData.t = performance.now();
marker.visible = true;
}
let lastTarget = null;
function clickAt(cx, cy, alt) {
if (!connected || battle) return;
activity();
if (window.matchMedia("(max-width: 760px)").matches && activeTab) setTab(null);
const hit = pickAt(cx, cy);
if (!hit) return;
if (hit.thing) {
const u = hit.thing;
if (u.kind === "mon") { const m = mons.get(u.id); lastTarget = u.id; send({ t: "act", k: "mon", id: u.id }); if (m) showMarker(m.tx, m.ty, true); if (alt && m) game(m.def.examine || m.def.name); return; }
if (u.kind === "npc") { send({ t: "act", k: "npc", id: u.id }); showMarker(u.o.x, u.o.y, true); return; }
if (u.kind === "player") { const p = players.get(u.id); if (p) { send({ t: "move", x: p.tx, y: p.ty }); showMarker(p.tx, p.ty); } return; }
const o = u.o;
if (o.type === "billboard") return openBillboard(o);
if (o.type === "sign") return game(o.text || o.examine);
send({ t: "act", k: "obj", id: o.id });
showMarker(o.x, o.y, true);
return;
}
const [x, y] = hit.tile;
send({ t: "move", x, y });
showMarker(x, y);
chatter("walk", 0.08);
}

// ---------- combat feel: hit-stop, shake, swing arcs, knockback, flashes ----------
let simNow = 0, hitStopUntil = 0, shakeAmt = 0;
function hitStop(ms) { hitStopUntil = Math.max(hitStopUntil, performance.now() + ms); }
function shakeCam(a) { shakeAmt = Math.min(0.6, Math.max(shakeAmt, a)); }
function flashEnt(e, color) { e.flashAt = performance.now(); e.flashCol = color || 0xffffff; }
function knock(e, from, amt) {
if (!e || !from) return;
const d = new THREE.Vector3(e.pos.x - from.x, 0, e.pos.z - from.z);
if (d.lengthSq() < 0.0001) d.set(0, 0, 1);
d.normalize().multiplyScalar(amt);
e.kb = d;
e.kbAt = performance.now();
}
function fxAdd(obj, ms, update) {
scene.add(obj);
dyn.fx.push({ obj, t0: performance.now(), ms, update });
}
// A glowing arc in front of the attacker, like a stick-fighter swing.
function swingArc(e, color, big) {
const g = new THREE.Mesh(new THREE.RingGeometry(0.55, big ? 1.0 : 0.8, 20, 1, -1.1, 2.2), new THREE.MeshBasicMaterial({ color: neonCol(color || "#ffffff", 0.5), transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
const holder = new THREE.Group();
holder.add(g);
g.rotation.x = -Math.PI / 2 + 0.35;
g.rotation.z = Math.PI / 2;
holder.position.set(e.pos.x, e.pos.y + 0.75, e.pos.z);
holder.rotation.y = e.obj.rotation.y;
fxAdd(holder, 260, (k) => { g.material.opacity = 0.9 * (1 - k); g.rotation.z = Math.PI / 2 - 0.6 + k * 1.4; holder.scale.setScalar(0.85 + k * 0.3); });
}
function ringFx(pos, color, r, ms) {
const m = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.42, 28), new THREE.MeshBasicMaterial({ color: neonCol(color, 0.4), transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
m.rotation.x = -Math.PI / 2;
m.position.set(pos.x, pos.y + 0.08, pos.z);
fxAdd(m, ms || 500, (k) => { m.scale.setScalar(1 + k * (r || 2)); m.material.opacity = 0.9 * (1 - k); });
}
function bolt(from, to, color) {
const pts = [];
const a = new THREE.Vector3(from.x, from.y + 1, from.z), b = new THREE.Vector3(to.x, to.y + 1, to.z);
for (let i = 0; i <= 8; i++) {
const p = a.clone().lerp(b, i / 8);
if (i && i < 8) p.add(new THREE.Vector3((Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.5));
pts.push(p);
}
const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: neonCol(color || "#b44dff", 0.6), transparent: true }));
fxAdd(l, 220, (k) => { l.material.opacity = 1 - k; });
}
function stepFx(now) {
for (let i = dyn.fx.length - 1; i >= 0; i--) {
const f = dyn.fx[i];
const k = (now - f.t0) / f.ms;
if (k >= 1) {
scene.remove(f.obj);
f.obj.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
dyn.fx.splice(i, 1);
continue;
}
f.update(k);
}
}

// ---------- the frame loop ----------
let fpsN = 0, fpsT = 0, slowWins = 0, bootT = 0;
function frame() {
requestAnimationFrame(frame);
const real = performance.now();
const dt = Math.min(0.05, clock.getDelta());
const t = clock.elapsedTime;
// hit-stop freezes the world (not the camera) for a beat
if (real >= hitStopUntil) simNow += dt * 1000;
const now = simNow;
// auto-lower quality on slow devices
fpsN++;
if (!fpsT) fpsT = real;
if (real - fpsT > 2500) {
const fps = (fpsN * 1000) / (real - fpsT);
fpsN = 0;
fpsT = real;
if (!bootT) bootT = real;
if (quality === "hi" && !qManual && real - bootT > 4000 && !document.hidden) {
slowWins = fps < 32 ? slowWins + 1 : 0;
if (slowWins >= 2) { setQuality("lo"); showToast("Graphics lowered so things stay smooth. Tap LQ to switch back."); }
}
}
if (!battle) {
if (keys.has("ArrowLeft")) cam.yaw += 1.8 * dt;
if (keys.has("ArrowRight")) cam.yaw -= 1.8 * dt;
if (keys.has("ArrowUp")) cam.pitch = Math.min(1.35, cam.pitch + dt);
if (keys.has("ArrowDown")) cam.pitch = Math.max(0.45, cam.pitch - dt);
}
for (const e of players.values()) stepEnt(e, now, t, real);
for (const e of mons.values()) {
if (e.dying) {
const k = (real - e.dying) / 900;
const sp = e.obj.userData.spr;
setFrame(sp, k < 0.12 ? "hit" : "dead", e.flip);
sp.material.color.setRGB(1, 1, 1);
if (k > 0.6) e.obj.visible = Math.floor(real / 60) % 2 === 0;
if (k >= 1) e.obj.visible = false;
continue;
}
stepEnt(e, now, t, real);
}
for (const e of npcs.values()) animEnt(e, t, real, false);
for (const g of dyn.ghosts) {
const sp = g.userData.spr;
sp.position.y = Math.sin(t * 2 + g.position.x) * 0.12 + 0.12;
sp.material.opacity = Math.random() < 0.04 ? 0.15 : 0.62 + Math.sin(t * 7 + g.position.z) * 0.06;
sp.position.x = Math.random() < 0.03 ? (Math.random() - 0.5) * 0.15 : 0;
}
for (const g of dyn.floaters) g.userData.spr.position.y += 0.3 + Math.sin(t * 1.6) * 0.15;
for (const f of dyn.fires) {
f.scale.set((Math.sin(t * 23) > 0 ? 0.7 : -0.7) * (1 + Math.sin(t * 13) * 0.08), 1 + Math.sin(t * 9) * 0.18, 1);
if (f.userData.light) f.userData.light.intensity = 1.3 + Math.sin(t * 17) * 0.2 + Math.sin(t * 7.3) * 0.15;
if (Math.random() < 0.08) spawnSparks(new THREE.Vector3(f.position.x, 1.1, f.position.z), "#ff9a3c", 1, 0.4, 1.5);
}
for (const s of dyn.neon) {
const flick = Math.sin(t * 0.7 + s.seed) > 0.97 && Math.random() < 0.5;
s.sign.material.opacity = flick ? 0.25 : 1;
s.light.intensity = flick ? 0.3 : s.base;
}
for (const d of dyn.drones) {
const u = d.userData;
u.a += u.s * dt;
d.position.set(24 + Math.cos(u.a) * u.r, u.h + Math.sin(u.a * 3) * 0.4, 24 + Math.sin(u.a) * u.r);
d.rotation.y = -u.a + (u.s > 0 ? Math.PI : 0);
}
for (const r of dyn.ripples) r.children.forEach((c) => { const k = ((t * 0.7 + c.userData.phase) % 1); c.scale.setScalar(0.6 + k * 1.6); c.material.opacity = 0.9 * (1 - k); });
if (waterTex) { waterTex.offset.x = Math.floor(t * 4) / 16; waterTex.offset.y = Math.floor(t * 2.5) / 16; }
stepDecals(real);
if (marker && marker.visible && real - marker.userData.t > 900) marker.visible = false;
stepRain(dt);
stepSparks(dt);
stepFx(real);
// camera: follow me, or frame the duel
const me = players.get(myId);
let tx = me ? me.pos.x : cam.x, tz = me ? me.pos.z : cam.z;
if (battle && battle.foe && me) { tx = (me.pos.x + battle.foe.obj.position.x) / 2; tz = (me.pos.z + battle.foe.obj.position.z) / 2; }
cam.x += (tx - cam.x) * Math.min(1, dt * 14);
cam.z += (tz - cam.z) * Math.min(1, dt * 14);
const cy = Math.cos(cam.pitch) * cam.dist;
camera.position.set(cam.x + Math.sin(cam.yaw) * cy, Math.sin(cam.pitch) * cam.dist + 0.5, cam.z + Math.cos(cam.yaw) * cy);
if (shakeAmt > 0.002) {
camera.position.x += (Math.random() - 0.5) * shakeAmt;
camera.position.y += (Math.random() - 0.5) * shakeAmt;
camera.position.z += (Math.random() - 0.5) * shakeAmt;
shakeAmt *= Math.pow(0.002, dt);
}
camera.lookAt(cam.x, battle ? 1 : 0.6, cam.z);
moon.position.set(cam.x - 12, 30, cam.z + 9);
moon.target.position.set(cam.x, 0, cam.z);
render();
// labels
const meE = players.get(myId);
for (const e of players.values()) {
if (battle && e !== meE) { e.tag.style.display = "none"; continue; }
place(e.tag, e.pos, 1.95);
if (e.bubble) { if (real > e.bubbleUntil) { e.bubble.remove(); e.bubble = null; } else place(e.bubble, e.pos, 2.2); }
if (e.hpbar) { if (real > e.hpUntil) { e.hpbar.remove(); e.hpbar = null; } else place(e.hpbar, e.pos, 1.85); }
}
for (const e of mons.values()) {
if (e.hpbar) { if (real > e.hpUntil || e.dead) { e.hpbar.remove(); e.hpbar = null; } else place(e.hpbar, e.pos, 1.45); }
}
for (const e of npcs.values()) {
if (battle && e !== battle.foe) { e.tag.style.display = "none"; if (e.bubble) e.bubble.style.display = "none"; continue; }
place(e.tag, e.obj.position, e.tagH || 1.85);
if (e.bubble) { if (real > e.bubbleUntil) { e.bubble.remove(); e.bubble = null; } else place(e.bubble, e.obj.position, (e.tagH || 1.85) + 0.5); }
}
$("#w-compass").style.transform = `rotate(${cam.yaw}rad)`;
drawMini();
if (hoverPt && real - lastHover > 80 && !battle) {
lastHover = real;
const hit = pickAt(hoverPt.x, hoverPt.y);
const h = $("#w-hover");
const text = hit && hit.thing ? describe(hit.thing) : hit && hit.tile ? "Walk here" : "";
h.hidden = !text;
if (text) { h.innerHTML = text; h.style.left = hoverPt.x + 16 + "px"; h.style.top = hoverPt.y + 14 + "px"; }
}
}
function stepEnt(e, now, t, real) {
const k = e.t0 ? Math.min(1, (now - e.t0) / tickMs) : 1;
e.pos.lerpVectors(e.from, e.to, k);
e.moving = k < 1 && e.from.distanceToSquared(e.to) > 0.001;
e.obj.position.copy(e.pos);
animEnt(e, t, real, e.moving);
if (e.pet) {
const off = new THREE.Vector3(-Math.sin(e.obj.rotation.y) * 0.8, 0, -Math.cos(e.obj.rotation.y) * 0.8);
const target = e.pos.clone().add(off);
e.petPos.lerp(target, 0.06);
e.pet.position.copy(e.petPos);
e.pet.position.y = e.pos.y + Math.abs(Math.sin(t * 8)) * 0.04;

}
}
// Sprite frames: idle, run, wind-up / smear / follow-through, hit; plus a
// sprite offset for lunges, knockback and dodges, and a flash tint.
const UPV = new THREE.Vector3(0, 1, 0);
function animEnt(e, t, real, moving) {
const u = e.obj.userData;
const sp = u.spr;
if (!sp) return;
if (e.seed == null) e.seed = Math.random() * 10;
// face left or right on screen, from the world facing and the camera
const r = e.obj.rotation.y;
const side = Math.sin(r) * Math.cos(cam.yaw) - Math.cos(r) * Math.sin(cam.yaw);
if (Math.abs(side) > 0.12) e.flip = side < 0;
let fr;
const lungeA = e.lunge ? real - e.lunge : 1e9;
if (e.flashAt && real - e.flashAt < 190) fr = "hit";
else if (lungeA < 380) fr = lungeA < 90 ? "atk0" : lungeA < 210 ? "atk1" : "atk2";
else if (moving) fr = "run" + (Math.floor(t * 16 + e.seed) % 4);
else if (e.info && e.info.anim === "fish") fr = Math.floor(t * 1.5) % 2 ? "atk2" : "idle1";
else if (e.info && e.info.anim === "cook") fr = Math.floor(t * 3) % 2 ? "atk0" : "idle0";
else fr = "idle" + (Math.floor(t * 2.4 + e.seed) % 2);
setFrame(sp, fr, e.flip);
sp.position.set(0, 0, 0);
if (lungeA < 380) {
const k = lungeA < 90 ? -0.15 * (lungeA / 90) : lungeA < 210 ? -0.15 + 0.6 * ((lungeA - 90) / 120) : 0.45 * (1 - (lungeA - 210) / 170);
sp.position.z = k * (e.lungeScale || 1);
} else if (e.lunge) e.lunge = 0;
if (e.kb) {
const a = (real - e.kbAt) / 220;
if (a < 1) {
const k = Math.sin(a * Math.PI) * (1 - a * 0.3);
const local = e.kb.clone().applyAxisAngle(UPV, -e.obj.rotation.y);
sp.position.x += local.x * k;
sp.position.z += local.z * k;
} else e.kb = null;
}
if (e.dodgeAt) {
const a = (real - e.dodgeAt) / 300;
if (a < 1) { sp.position.x += Math.sin(a * Math.PI) * 0.6; sp.material.opacity = sp.material.transparent ? sp.material.opacity : 1; }
else e.dodgeAt = 0;
}
const c = sp.material.color;
if (e.flashAt && real - e.flashAt < 160) {
const k = 1 - (real - e.flashAt) / 160;
if (e.flashCol === 0xffffff) c.setRGB(1 + 5 * k, 1 + 5 * k, 1 + 5 * k);
else c.setRGB(1 + 3 * k, 1 - 0.6 * k, 1 - 0.6 * k);
} else if (e.dodgeAt) c.setRGB(0.6, 1.6, 2.2);
else c.setRGB(1, 1, 1);
if (e.pet) {
const ps = e.pet.userData.spr;
setFrame(ps, moving ? "run" + (Math.floor(t * 14) % 4) : "idle" + (Math.floor(t * 2) % 2), e.flip);
}
}

// ---------- minimap ----------
const mini = $("#w-mini");
const mctx = mini.getContext("2d");
let miniBase = null;
const MS = 4;
function buildMiniBase() {
miniBase = document.createElement("canvas");
miniBase.width = MAP.w * MS;
miniBase.height = MAP.h * MS;
const c = miniBase.getContext("2d");
for (let y = 0; y < MAP.h; y++) for (let x = 0; x < MAP.w; x++) {
const l = legend(x, y);
c.fillStyle = l.water ? "#0fb8a8" : l.tree ? "#5a4b40" : l.wall ? "#ff3ec8" : l.tomb ? "#5a6a80" : l.fence ? "#ff3b5c" : l.rock ? "#4a4d5a" : "#" + new THREE.Color(l.color).multiplyScalar(1.6).getHexString();
c.fillRect(x * MS, y * MS, MS, MS);
}
for (const o of MAP.objects) {
c.fillStyle = o.type === "fish" ? "#9ff3ff" : o.type === "billboard" ? "#ffd23f" : "#3dff8a";
c.fillRect(o.x * MS, o.y * MS, MS, MS);
}
const dpr = Math.min(2, window.devicePixelRatio || 1);
mini.width = mini.clientWidth * dpr;
mini.height = mini.clientHeight * dpr;
}
function drawMini() {
if (!miniBase) return;
const W = mini.width, H = mini.height;
if (mini.clientWidth && Math.abs(mini.clientWidth * Math.min(2, window.devicePixelRatio || 1) - W) > 2) { buildMiniBase(); return; }
const scale = (W / 160) * 1.6;
mctx.save();
mctx.fillStyle = "#000";
mctx.fillRect(0, 0, W, H);
mctx.beginPath();
mctx.arc(W / 2, H / 2, W / 2, 0, Math.PI * 2);
mctx.clip();
mctx.translate(W / 2, H / 2);
mctx.rotate(cam.yaw);
mctx.scale(scale, scale);
const px = cam.x * MS, pz = cam.z * MS;
mctx.imageSmoothingEnabled = false;
mctx.drawImage(miniBase, -px, -pz);
const dot = (x, z, c, r) => { mctx.fillStyle = c; mctx.beginPath(); mctx.arc(x * MS - px, z * MS - pz, r, 0, Math.PI * 2); mctx.fill(); };
for (const e of npcs.values()) dot(e.obj.position.x, e.obj.position.z, e.n.battle ? "#ff3ec8" : "#ffe36e", e.n.battle ? 2.4 : 1.8);
for (const e of mons.values()) if (!e.dead) dot(e.pos.x, e.pos.z, "#ff3030", 1.6);
for (const e of players.values()) if (e.info.id !== myId) dot(e.pos.x, e.pos.z, "#ffffff", 1.8);
mctx.restore();
mctx.fillStyle = "#fff";
mctx.fillRect(W / 2 - 2, H / 2 - 2, 4, 4);
}
mini.addEventListener("click", (e) => {
if (!connected || !miniBase) return;
const r = mini.getBoundingClientRect();
const dx = e.clientX - r.left - r.width / 2, dy = e.clientY - r.top - r.height / 2;
const scale = (r.width / 160) * 1.6 * MS;
const c = Math.cos(-cam.yaw), s = Math.sin(-cam.yaw);
const wx = (dx * c - dy * s) / scale, wz = (dx * s + dy * c) / scale;
const x = Math.floor(cam.x + wx), y = Math.floor(cam.z + wz);
send({ t: "move", x, y });
showMarker(x, y);
});

// ---------- chat log ----------
const log = $("#w-log");
let chatFilter = "all";
function addLog(kind, html) {
const p = el("p", kind);
p.innerHTML = html;
p.dataset.k = kind;
if (chatFilter !== "all" && !matchFilter(kind)) p.classList.add("hidden");
const stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
log.appendChild(p);
while (log.children.length > 200) log.firstChild.remove();
if (stick) log.scrollTop = log.scrollHeight;
}
function matchFilter(kind) {
if (chatFilter === "herald") return kind === "herald" || kind === "npc";
if (chatFilter === "chat") return kind === "chat";
if (chatFilter === "game") return kind === "game" || kind === "roll" || kind === "quest";
return true;
}
document.querySelectorAll(".w-chat-tabs button[data-f]").forEach((b) => b.addEventListener("click", () => {
chatFilter = b.dataset.f;
document.querySelectorAll(".w-chat-tabs button[data-f]").forEach((x) => x.classList.toggle("on", x === b));
for (const p of log.children) p.classList.toggle("hidden", chatFilter !== "all" && !matchFilter(p.dataset.k));
log.scrollTop = log.scrollHeight;
}));
const game = (t) => addLog("game", esc(t));
let narrTimer = 0;
function narrate(text) {
addLog("herald", `<b>Herald:</b> ${esc(text)}`);
const n = $("#w-narr");
n.classList.remove("ear");
lastEar = performance.now();
n.innerHTML = `<b>The Herald</b>${esc(text)}`;
n.hidden = false;
n.style.animation = "none";
void n.offsetWidth;
n.style.animation = "";
clearTimeout(narrTimer);
narrTimer = setTimeout(() => { n.hidden = true; }, Math.min(9000, 3500 + text.length * 45));
}
$("#w-chat-form").addEventListener("submit", (e) => {
e.preventDefault();
const i = $("#w-chat-input");
const text = i.value.trim();
if (!text) return;
send({ t: "chat", text });
i.value = "";
if (window.matchMedia("(max-width: 760px)").matches) i.blur();
});

// ---------- HUD ----------
function lvlFor(xp) { let l = 1; while (l < 99 && xp >= xpTable[l + 1]) l++; return l; }
function renderHud() {
if (!hero) return;
renderVitals();
$("#w-gold").textContent = `${hero.gold} gold`;
renderInv();
renderEquip();
renderSkills();
renderLedger();
renderQuests();
renderTree();
}
function slotEl(id, extra) {
const it = ITEMS[id];
const b = el("button", "w-slot" + (it ? " r-" + it.rarity : " empty") + (extra ? " " + extra : ""));
b.type = "button";
if (it) { b.textContent = it.icon || "?"; b.setAttribute("aria-label", it.name); }
return b;
}
let lastInv = [];
function renderInv() {
const box = $("#w-inv");
box.textContent = "";
hero.inv.forEach((id, i) => {
const b = slotEl(id, id && lastInv[i] !== id && lastInv.length ? "new" : "");
if (id) {
b.addEventListener("click", (e) => itemClick(i, e));
b.addEventListener("contextmenu", (e) => { e.preventDefault(); itemMenu(i, e.clientX, e.clientY); });
longPress(b, (x, y) => itemMenu(i, x, y));
tipOn(b, () => itemTip(id));
}
box.appendChild(b);
});
lastInv = hero.inv.slice();
}
function longPress(node, cb) {
let t = 0, fired = false;
node.addEventListener("touchstart", (e) => { fired = false; const p = e.touches[0]; t = setTimeout(() => { fired = true; cb(p.clientX, p.clientY); }, 480); }, { passive: true });
node.addEventListener("touchend", (e) => { clearTimeout(t); if (fired) e.preventDefault(); });
node.addEventListener("touchmove", () => clearTimeout(t), { passive: true });
}
function itemTip(id) {
const it = ITEMS[id];
if (!it) return "";
const r = LOOT.rarities[it.rarity] || { label: it.rarity, color: "#fff" };
const mods = it.mod ? Object.entries(it.mod).filter(([, v]) => v).map(([k, v]) => `${(MODS.find((m) => m[0] === k) || [k, k])[1]} ${v > 0 ? "+" : ""}${v}`).join(", ") : "";
const slot = it.slot && it.slot !== "none" ? (SLOTS.find((s) => s[0] === it.slot) || [0, it.slot])[1] : "";
return `<b style="color:${r.color}">${esc(it.name)}</b><span style="color:${r.color}">${esc(r.label)}</span>${slot ? ` · ${esc(slot)}` : ""}${mods ? `<br>${esc(mods)}` : ""}${it.heal ? `<br>Heals ${it.heal}` : ""}<br><i>${esc(it.quirk || "")}</i>`;
}
const tip = $("#w-tip");
function tipOn(node, html) {
node.addEventListener("mouseenter", (e) => { const h = html(); if (!h) return; tip.innerHTML = h; tip.hidden = false; moveTip(e); });
node.addEventListener("mousemove", moveTip);
node.addEventListener("mouseleave", () => { tip.hidden = true; });
}
function moveTip(e) {
const w = tip.offsetWidth, h = tip.offsetHeight;
tip.style.left = Math.max(4, Math.min(window.innerWidth - w - 4, e.clientX - w - 12)) + "px";
tip.style.top = Math.max(4, Math.min(window.innerHeight - h - 4, e.clientY - h / 2)) + "px";
}
function primary(i) {
const it = ITEMS[hero.inv[i]];
if (!it) return null;
if (winMode === "shop") return ["Sell", () => send({ t: "shop", op: "sell", slot: i })];
if (winMode === "bank") return ["Deposit", () => send({ t: "bank", op: "dep", slot: i })];
if (it.heal != null) return ["Eat", () => send({ t: "item", slot: i, op: "use" })];
if (it.open) return ["Open", () => send({ t: "item", slot: i, op: "use" })];
if (it.slot && it.slot !== "none") return ["Equip", () => send({ t: "item", slot: i, op: "equip" })];
return null;
}
function itemClick(i, e) {
tip.hidden = true;
const p = primary(i);
if (p) p[1]();
else itemMenu(i, e.clientX, e.clientY);
}
function itemMenu(i, x, y) {
const id = hero.inv[i];
const it = ITEMS[id];
if (!it) return;
const opts = [];
const p = primary(i);
if (p) opts.push(p);
if (winMode !== "shop" && it.heal != null && !(p && p[0] === "Eat")) opts.push(["Eat", () => send({ t: "item", slot: i, op: "use" })]);
if (winMode && it.slot && it.slot !== "none") opts.push(["Equip", () => send({ t: "item", slot: i, op: "equip" })]);
opts.push(["Examine", () => game(`${it.name}: ${it.quirk || "It's a thing."}`)]);
opts.push(["Drop", () => send({ t: "item", slot: i, op: "drop" })]);
openMenu(it.name, opts, x, y);
}
const menu = $("#w-menu");
function openMenu(title, opts, x, y) {
menu.textContent = "";
menu.appendChild(el("div", "t", title));
for (const [label, fn] of opts) {
const b = el("button", "", label);
b.type = "button";
b.addEventListener("click", () => { closeMenu(); fn(); });
menu.appendChild(b);
}
menu.hidden = false;
const w = menu.offsetWidth, h = menu.offsetHeight;
menu.style.left = Math.max(4, Math.min(window.innerWidth - w - 4, x - w / 2)) + "px";
menu.style.top = Math.max(4, Math.min(window.innerHeight - h - 4, y - 10)) + "px";
}
function closeMenu() { menu.hidden = true; }
document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); }, true);

function renderEquip() {
const box = $("#w-equip");
box.textContent = "";
for (const [s, label] of SLOTS) {
const id = hero.equip[s];
const row = el("button", "w-eq");
row.type = "button";
const sl = slotEl(id);
sl.tabIndex = -1;
row.appendChild(sl);
const txt = el("div");
txt.appendChild(el("small", "", label));
txt.appendChild(el("span", "", id && ITEMS[id] ? ITEMS[id].name : "Empty"));
row.appendChild(txt);
if (id) {
row.addEventListener("click", () => send({ t: "unequip", slot: s }));
tipOn(row, () => itemTip(id) + "<br><i>Click to take off.</i>");
}
box.appendChild(row);
}
const m = hero.mods || {};
$("#w-mods").innerHTML = MODS.map(([k, n]) => `<span>${n} <b>${(m[k] || 0) >= 0 ? "+" : ""}${m[k] || 0}</b></span>`).join("");
$("#w-pet").textContent = hero.pet ? "Pet: Judgmental Goose 🪿" : "";
}
function renderSkills() {
const box = $("#w-skills");
box.textContent = "";
const row = (name, icon, xp, lvl, cls) => {
const nextXp = lvl >= 99 ? xp : xpTable[lvl + 1];
const base = xpTable[lvl] || 0;
const pct = lvl >= 99 ? 100 : Math.max(0, Math.min(100, ((xp - base) / Math.max(1, nextXp - base)) * 100));
const d = el("div", "w-skill" + (cls ? " " + cls : ""));
d.innerHTML = `<div class="w-skill-top">${icon} ${esc(name)}<span>${lvl} / 99</span></div><div class="w-bar"><i style="width:${pct}%"></i></div><small>${xp.toLocaleString()} XP${lvl < 99 ? ` · ${(nextXp - xp).toLocaleString()} to level ${lvl + 1}` : ""}</small>`;
box.appendChild(d);
};
row("Renown", "⭐", hero.renown.xp, hero.renown.lvl, "renown");
let total = 0;
for (const [k, n, i] of SKILLS) { const s = hero.skills[k]; total += s.lvl; row(n, i, s.xp, s.lvl); }
$("#w-total").textContent = `Total level ${total}`;
}
function renderLedger() {
const box = $("#w-ledger");
box.textContent = "";
const ids = Object.keys(ITEMS);
let found = 0;
for (const id of ids) {
const have = hero.ledger[id];
if (have) found++;
const b = slotEl(id, have ? "" : "unfound");
if (!have) b.textContent = "?";
if (have) b.appendChild(el("span", "n", String(have)));
tipOn(b, () => (have ? itemTip(id) : `<b>???</b><i>Not found yet. ${esc((LOOT.rarities[ITEMS[id].rarity] || {}).label || "")}.</i>`));
b.addEventListener("click", (e) => { if (e.pointerType !== "mouse") showToast(have ? `${ITEMS[id].name}: ${ITEMS[id].quirk}` : `Not found yet (${(LOOT.rarities[ITEMS[id].rarity] || {}).label}).`); });
box.appendChild(b);
}
$("#w-ledger-count").textContent = `${found} / ${ids.length} found`;
}
function renderQuests() {
const box = $("#w-quests");
box.textContent = "";
const mq = MAP.main;
if (mq) {
const step = (hero.main && hero.main.step) || 0;
const s = mq.steps[step];
const d = el("div", "w-q main");
const line = step === 0 ? "Talk to the Herald in his bar to start." : s ? `Step ${step} of ${mq.steps.length - 1}: ${s.goal}` : "Done! " + mq.after;
d.innerHTML = `<b>${!s && step ? "✔ " : "★ "}${esc(mq.name)}</b>${esc(line)}`;
box.appendChild(d);
}
for (const [id, ms] of Object.entries(MAP.missions || {})) {
const st = hero.missions[id];
const npc = MAP.npcs.find((n) => n.id === ms.npc);
const d = el("div", "w-q " + (!st ? "new" : st.s));
let line;
if (!st) line = `Talk to ${npc ? npc.name : "someone"} to start.`;
else if (st.s === "done") line = "Done! " + ms.done;
else line = ms.offer + (ms.goal.type === "kill" ? ` (${Math.min(st.n || 0, ms.goal.n)} of ${ms.goal.n})` : "");
d.innerHTML = `<b>${st && st.s === "done" ? "✔ " : ""}${esc(ms.name)}</b>${esc(line)}`;
box.appendChild(d);
}
}
let activeTab = null;
function setTab(name) {
activeTab = name && activeTab !== name ? name : null;
document.querySelectorAll(".w-tabs button").forEach((b) => { b.classList.toggle("on", b.dataset.tab === activeTab); if (b.dataset.tab === activeTab) b.classList.remove("ping"); });
document.querySelectorAll(".w-pane-body").forEach((p) => { p.hidden = p.dataset.pane !== activeTab; });
$("#w-pop").hidden = !activeTab;
if (activeTab === "tree") renderTree();
}
document.querySelectorAll(".w-tabs button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
function pingTab(name) { if (activeTab !== name) { const b = document.querySelector(`.w-tabs button[data-tab="${name}"]`); if (b) b.classList.add("ping"); } }
function xpDrop(skill, n) {
const s = SKILLS.find((x) => x[0] === skill);
const d = el("div", "w-xp");
d.innerHTML = `+${n} <small>${s ? s[2] + " " + s[1] : "⭐ Renown"}</small>`;
const box = $("#w-xpdrops");
d.style.right = (box.children.length % 3) * 6 + "px";
box.appendChild(d);
setTimeout(() => d.remove(), 1800);
}
let toastT = 0;
function showToast(text) {
const t = $("#w-toast");
t.textContent = text;
t.hidden = false;
clearTimeout(toastT);
toastT = setTimeout(() => { t.hidden = true; }, 2600);
}

// ---------- dialog & windows ----------
let dlgNpc = null;
function openDlg(m) {
dlgNpc = m.npc;
$("#w-dlg").hidden = false;
const img = $("#w-dlg-img");
img.hidden = !m.img;
if (m.img) img.src = "/" + m.img.replace(/^\//, "");
$("#w-dlg-name").textContent = m.name;
const t = $("#w-dlg-text");
t.textContent = m.text;
t.classList.remove("typing");
const box = $("#w-dlg-opts");
box.textContent = "";
$("#w-dlg-form").hidden = true;
for (const o of m.opts || []) {
const b = el("button", o.id === "accept" || o.id === "turnin" || o.id === "main" ? "quest" : o.id === "fight" ? "fight" : "", o.label);
b.type = "button";
b.addEventListener("click", () => {
if (o.id === "ask") { $("#w-dlg-form").hidden = false; $("#w-dlg-input").focus(); return; }
if (o.id === "bye") { send({ t: "opt", npc: dlgNpc, opt: "bye" }); return closeDlg(); }
send({ t: "opt", npc: dlgNpc, opt: o.id });
});
box.appendChild(b);
}
addLog("npc", `<b>${esc(m.name)}:</b> ${esc(m.text)}`);
}
function closeDlg() { $("#w-dlg").hidden = true; dlgNpc = null; }
$("#w-dlg-x").addEventListener("click", closeDlg);
$("#w-dlg-form").addEventListener("submit", (e) => {
e.preventDefault();
const i = $("#w-dlg-input");
const text = i.value.trim();
if (!text || !dlgNpc) return;
addLog("chat", `<b>You:</b> ${esc(text)}`);
send({ t: "say", npc: dlgNpc, text });
i.value = "";
$("#w-dlg-text").textContent = "";
$("#w-dlg-text").classList.add("typing");
});
let winMode = null;
function openWin(title, mode, body) {
winMode = mode;
$("#w-win-title").textContent = title;
const b = $("#w-win-body");
b.textContent = "";
b.appendChild(body);
$("#w-win").hidden = false;
if (mode === "shop" || mode === "bank") { if (activeTab !== "inv") setTab("inv"); }
renderInvIfHero();
}
function renderInvIfHero() { if (hero) renderInv(); }
function closeWin() {
if ($("#w-win").hidden) return;
$("#w-win").hidden = true;
if (winMode === "shop" || winMode === "bank") send({ t: "close" });
winMode = null;
renderInvIfHero();
}
$("#w-win-x").addEventListener("click", closeWin);
function openShop(m) {
const box = el("div");
box.appendChild(el("p", "w-note", "Click to buy. While this is open, click items in your bag to sell them for half their value. Gold only; nothing here costs real money."));
for (const row of m.stock) {
const it = ITEMS[row.id];
if (!it) continue;
const r = el("div", "w-shop-row");
r.appendChild(slotEl(row.id));
const d = el("div");
d.innerHTML = `${esc(it.name)}<small>${esc(it.quirk || "")}</small>`;
r.appendChild(d);
const b = el("button", "w-btn", `${row.price}g`);
b.type = "button";
b.addEventListener("click", () => send({ t: "shop", op: "buy", id: row.id }));
r.appendChild(b);
tipOn(r, () => itemTip(row.id));
box.appendChild(r);
}
openWin(m.name, "shop", box);
}
function openBank(items) {
const box = el("div");
const top = el("div", "w-shop-row");
const note = el("div", "w-note", "Click an item to take one out. Click items in your bag to put them in.");
top.appendChild(note);
const all = el("button", "w-btn", "Deposit all");
all.type = "button";
all.addEventListener("click", () => send({ t: "bank", op: "depall" }));
top.appendChild(all);
box.appendChild(top);
const grid = el("div", "w-grid");
const ids = Object.keys(items);
if (!ids.length) box.appendChild(el("p", "w-note", "Empty. The chest echoes judgmentally."));
for (const id of ids) {
const b = slotEl(id);
b.appendChild(el("span", "n", String(items[id])));
b.addEventListener("click", () => send({ t: "bank", op: "wd", id }));
tipOn(b, () => itemTip(id));
grid.appendChild(b);
}
box.appendChild(grid);
openWin("Bank Chest", "bank", box);
}
function openBillboard(o) {
const box = el("div", "w-bill");
const img = el("img");
img.src = "/" + o.img.replace(/^\//, "");
img.alt = o.title;
box.appendChild(img);
box.appendChild(el("p", "", o.caption));
if (o.link) {
const a = el("a", "", o.link.includes("deathstack") ? "Read the full DeathStack story" : o.link.includes("database") ? "See it in the Database" : "Visit");
a.href = o.link;
a.target = "_blank";
a.rel = "noopener";
box.appendChild(a);
}
openWin(o.title, "bill", box);
}

// ---------- the Herald in your ear: frequent free template lines ----------
let lastEar = 0, lastActivity = performance.now(), lastLines = [];
function earLine(text, fromAi) {
lastEar = performance.now();
addLog("ear", `<b>Herald:</b> ${esc(text)}`);
if (battle) return;
const n = $("#w-narr");
if (!n.hidden && !n.classList.contains("ear")) return; // a big Herald moment is showing
n.classList.add("ear");
n.innerHTML = `<b>&#127911; Herald</b>${esc(text)}`;
n.hidden = false;
n.style.animation = "none";
void n.offsetWidth;
n.style.animation = "";
clearTimeout(narrTimer);
narrTimer = setTimeout(() => { n.hidden = true; }, Math.min(6500, 2600 + text.length * 40));
}
function chatter(kind, chance, force) {
if (!LOOT || !LOOT.chatter || !LOOT.chatter[kind] || !connected) return;
const now = performance.now();
if (!force && now - lastEar < 7000) return;
if (Math.random() > (chance == null ? 0.3 : chance)) return;
const list = LOOT.chatter[kind].filter((l) => !lastLines.includes(l));
const line = (list.length ? list : LOOT.chatter[kind])[Math.floor(Math.random() * (list.length || LOOT.chatter[kind].length))];
lastLines.push(line);
if (lastLines.length > 12) lastLines.shift();
earLine(line);
}
function activity() { lastActivity = performance.now(); }
setInterval(() => {
if (!connected || battle || document.hidden) return;
const now = performance.now();
if (now - lastActivity > 30000 && now - lastEar > 40000) chatter("idle", 1);
if (hero && hero.hp > 0 && hero.hp <= hero.max * 0.3 && now - lastEar > 12000) chatter("lowhp", 0.8, true);
}, 3000);

// ---------- bottom bar: vitals and hotbar ----------
function renderVitals() {
if (!hero) return;
const hpPct = Math.max(0, Math.min(100, (hero.hp / hero.max) * 100));
$("#w-hp-fill").style.width = hpPct + "%";
$("#w-hp-num").textContent = `${hero.hp} / ${hero.max} HP`;
$(".w-meter.hp").classList.toggle("low", hero.hp <= hero.max * 0.3);
const en = hero.en == null ? 100 : hero.en;
$("#w-en-fill").style.width = Math.max(0, Math.min(100, en)) + "%";
$("#w-en-num").textContent = `${en} energy`;
$("#w-renown-lvl").textContent = hero.renown.lvl;
for (const b of document.querySelectorAll(".w-hotbar button[data-skill]")) {
const c = RT_COST[b.dataset.skill] || 0;
b.classList.toggle("dim", en < c);
}
}
const RT_COST = { strike: 25, dodge: 20 };
function useSkill(id) {
if (!connected || battle) return;
activity();
if (id === "stop") { send({ t: "stop" }); return; }
send({ t: "skill", id });
}
document.querySelectorAll(".w-hotbar button[data-skill]").forEach((b) => b.addEventListener("click", () => useSkill(b.dataset.skill)));
function fireBtn(id) {
const b = document.querySelector(`.w-hotbar button[data-skill="${id}"]`);
if (!b) return;
b.classList.add("fire");
setTimeout(() => b.classList.remove("fire"), 350);
}
$("#w-strip-toggle").addEventListener("click", () => {
const s = $("#w-strip");
s.classList.toggle("big");
$("#w-strip-toggle").innerHTML = s.classList.contains("big") ? "&#9660;" : "&#9650;";
log.scrollTop = log.scrollHeight;
});

// ---------- skill tree ----------
let MOVES = {}, BRANCHES = {};
const BR_PASSIVE = { netrunner: "+1 Luck", samurai: "+1 Attack", mage: "+1 Defense" };
function renderTree() {
const box = $("#w-tree");
if (!box || !hero) return;
box.textContent = "";
const tree = hero.tree || {};
$("#w-tp").textContent = `${hero.tp || 0} point${hero.tp === 1 ? "" : "s"} to spend`;
const cols = el("div", "w-tree-cols");
for (const [br, label] of Object.entries(BRANCHES)) {
const col = el("div", "w-branch " + br);
col.appendChild(el("h4", "", label));
const have = tree[br] || 0;
for (let tier = 1; tier <= 3; tier++) {
const mv = Object.values(MOVES).find((m) => m.branch === br && m.tier === tier);
if (!mv) continue;
const node = el("div", "w-node" + (have >= tier ? " got" : tier > have + 1 ? " lock" : ""));
node.innerHTML = `<b>${esc(mv.name)}</b>${esc(mv.desc)} <i>(${mv.cost} focus)</i>`;
if (tier === have + 1 && (hero.tp || 0) > 0) {
const b = el("button", "w-btn", "Learn");
b.type = "button";
b.addEventListener("click", () => { send({ t: "learn", branch: br }); chatter("tree", 1, true); });
node.appendChild(b);
}
col.appendChild(node);
}
cols.appendChild(col);
}
box.appendChild(cols);
box.appendChild(el("p", "w-tree-note", `Moves you learn show up in turn-based boss fights. Each point also gives a passive: Netrunner ${BR_PASSIVE.netrunner}, Street Samurai ${BR_PASSIVE.samurai}, Techno-Mage ${BR_PASSIVE.mage}. Points come from main-quest wins and every 5 Renown levels.`));
}

// ---------- turn-based boss fights ----------
let battle = null;
const bQueue = [];
let bPlaying = false;
function battleUiShow(on) {
$("#w-battle").hidden = !on;
for (const id of ["#w-bar", "#w-strip", "#w-mapbox", "#w-xpdrops"]) $(id).hidden = on;
if (on) { setTab(null); closeDlg(); closeWin(); closeMenu(); $("#w-hover").hidden = true; }
}
function startBattleUi(m) {
const foe = npcs.get(m.npc);
const me = players.get(myId);
battle = { npc: m.npc, foe, enemy: m.enemy, moves: m.moves, state: m.state, busy: false, prevCam: { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist }, ended: null };
if (foe && me) {
const dx = foe.obj.position.x - me.pos.x, dz = foe.obj.position.z - me.pos.z;
me.obj.rotation.y = Math.atan2(dx, dz);
foe.obj.rotation.y = Math.atan2(-dx, -dz);
// side-on camera, like a fighting game
cam.yaw = Math.atan2(dx, dz) + Math.PI / 2;
cam.pitch = 0.45;
cam.dist = Math.max(8.5, Math.hypot(dx, dz) * 3);
}
$("#w-b-ename").textContent = m.enemy.name + (m.practice ? " (practice)" : "");
$("#w-b-log").innerHTML = `<b>${esc(m.enemy.name)}:</b> ${esc(m.intro || "")}`;
battleUiShow(true);
$("#w-narr").hidden = true;
renderBattle();
burst(me ? me.tx : 0, me ? me.ty : 0, "FIGHT!", "level");
shakeCam(0.25);
chatter("battle", 1, true);
}
function renderBattle() {
if (!battle) return;
const s = battle.state;
$("#w-b-ehp").style.width = Math.max(0, (s.ehp / s.emax) * 100) + "%";
$("#w-b-ehp-num").textContent = `${s.ehp} / ${s.emax}`;
$("#w-b-hp").style.width = Math.max(0, (s.hp / s.max) * 100) + "%";
$("#w-b-hp-num").textContent = `You ${s.hp} / ${s.max} HP`;
$("#w-b-focus").style.width = Math.max(0, s.focus) + "%";
$("#w-b-focus-num").textContent = `Focus ${s.focus}`;
const nx = $("#w-b-next");
const fx = s.fx || {};
const tags = [];
if (fx.hacked) tags.push(`hacked ${fx.hacked}`);
if (fx.virus) tags.push(`virus ${fx.virus}`);
if (fx.drone) tags.push(`drone ${fx.drone}/turn`);
nx.textContent = `Next: ${s.next}${s.tele ? ". " + s.tele : ""}${tags.length ? " | " + tags.join(", ") : ""}`;
nx.classList.toggle("warn", !!s.tele);
const box = $("#w-b-moves");
box.textContent = "";
battle.moves.forEach((id, i) => {
const mv = MOVES[id];
if (!mv) return;
const b = el("button", mv.branch || "");
b.type = "button";
b.innerHTML = `${i < 9 ? `<small style="float:right">${i + 1}</small>` : ""}${esc(mv.name)}<small>${mv.cost ? mv.cost + " focus" : "free"}</small>`;
b.title = mv.desc;
b.disabled = battle.busy || !!battle.ended || s.focus < mv.cost;
b.addEventListener("click", () => battleMove(id));
box.appendChild(b);
});
}
function battleMove(id) {
if (!battle || battle.busy || battle.ended) return;
const mv = MOVES[id];
if (!mv || battle.state.focus < mv.cost) return;
battle.busy = true;
renderBattle();
send({ t: "bmove", mv: id });
clearTimeout(battle.busyT);
battle.busyT = setTimeout(() => { if (battle && battle.busy && !bPlaying) { battle.busy = false; renderBattle(); } }, 2500);
}
$("#w-b-flee").addEventListener("click", () => { if (battle && !battle.ended) send({ t: "bflee" }); });
function bLog(html) {
const l = $("#w-b-log");
l.innerHTML = html;
addLog("roll", html);
}
const FX_COL = { slash: "#ffffff", hack: "#3dff8a", bolt: "#b44dff", drone: "#2ee6ff", shield: "#2ee6ff", heal: "#3dff8a" };
const HIT_WORDS = ["POW!", "WHAM!", "KRAK!", "SLASH!", "BONK!", "THWACK!"];
function playEvent(ev) {
const me = players.get(myId);
const foe = battle && battle.foe;
if (!me || !foe) return;
const fe = { pos: foe.obj.position, obj: foe.obj };
const mvName = ev.mv && MOVES[ev.mv] ? MOVES[ev.mv].name : ev.mv || "";
if (ev.a === "p") {
const col = FX_COL[ev.fx] || "#ffffff";
if (ev.kind === "dot" || ev.kind === "drone") {
spawnSparks(new THREE.Vector3(fe.pos.x, fe.pos.y + 1, fe.pos.z), col, 14, 2);
if (ev.kind === "drone") bolt({ x: me.pos.x, y: me.pos.y + 1.2, z: me.pos.z }, fe.pos, col);
splatAt(fe.pos, 1.4, ev.dmg, false, false);
flashEnt(foe, 0x3dff8a);
bLog(`${esc(ev.text)} <b>${ev.dmg}</b> damage.`);
return;
}
if (ev.fx === "slash" || ev.fx === "hack") { me.lunge = performance.now(); me.lungeScale = 2.2; }
if (ev.kind === "buff") {
ringFx(me.pos, col, 1.6, 600);
spawnSparks(new THREE.Vector3(me.pos.x, me.pos.y + 0.8, me.pos.z), col, 18, 1.5);
bLog(`<b>${esc(mvName)}</b>: ${esc(ev.text || "")}`);
return;
}
if (ev.kind === "heal") {
ringFx(me.pos, "#3dff8a", 1.4, 600);
spawnSparks(new THREE.Vector3(me.pos.x, me.pos.y + 0.6, me.pos.z), "#3dff8a", 20, 1, 3);
splatAt(me.pos, 1.4, "+" + ev.amt, false, false, "heal");
bLog(`<b>${esc(mvName)}</b>: you heal ${ev.amt}.`);
return;
}
const delay = ev.fx === "slash" ? 200 : 60;
setTimeout(() => {
if (ev.fx === "bolt") bolt(me.pos, fe.pos, col);
if (ev.fx === "hack") { bolt(me.pos, fe.pos, "#3dff8a"); }
if (ev.fx === "slash") swingArc(me, ev.crit ? "#ffd23f" : "#2ee6ff", ev.crit);
if (ev.kind === "miss") { splatAt(fe.pos, 1.4, "miss", true); return; }
splatAt(fe.pos, 1.4, ev.dmg, false, ev.crit);
flashEnt(foe);
knock(foe, me.pos, 0.35);
impactStar(fe.pos, 1.2, ev.crit);
groundSplat(fe.pos, true);
spawnSparks(new THREE.Vector3(fe.pos.x, fe.pos.y + 1, fe.pos.z), ev.crit ? "#ffd23f" : col, ev.crit ? 34 : 18, 3.5);
hitStop(ev.crit ? 130 : 70);
shakeCam(ev.crit || ev.dmg >= 8 ? 0.35 : 0.15);
sfxAt(fe.pos, ev.crit ? "CRIT!" : ev.fx === "bolt" ? "ZZAP!" : ev.fx === "hack" ? "HACKED!" : HIT_WORDS[Math.floor(Math.random() * HIT_WORDS.length)], ev.crit ? "crit" : "small");
}, delay);
const r = ev.roll;
bLog(`<b>${esc(mvName)}</b>${r ? ` (d20 ${r.d} +${r.b} = ${r.tot} vs AC ${r.vs})` : ""}: ${ev.kind === "miss" ? "miss!" : `<b>${ev.dmg}</b> damage${ev.crit ? ", CRIT" : ""}.`}${ev.text ? " " + esc(ev.text) : ""}`);
} else {
const name = battle.enemy.name;
if (ev.kind === "stunned") { floatyAt(fe.pos, 2.2, "REBOOTING...", "no"); bLog(esc(ev.text)); return; }
if (ev.kind === "tele") {
flashEnt(foe, 0xff3b5c);
ringFx(fe.pos, "#ff3b5c", 2.4, 700);
spawnSparks(new THREE.Vector3(fe.pos.x, fe.pos.y + 1.2, fe.pos.z), "#ff3b5c", 14, 1);
bLog(`<b>${esc(name)}</b> uses ${esc(ev.mv)}. ${esc(ev.text || "")}`);
return;
}
if (ev.kind === "heal") {
ringFx(fe.pos, "#3dff8a", 1.8, 600);
splatAt(fe.pos, 1.6, "+" + ev.amt, false, false, "heal");
bLog(`<b>${esc(name)}</b> uses ${esc(ev.mv)}: heals ${ev.amt}. ${esc(ev.text || "")}`);
return;
}
foe.lunge = performance.now();
foe.lungeScale = 2.5;
setTimeout(() => {
swingArc({ pos: fe.pos, obj: foe.obj }, "#ff3b5c", ev.big);
if (ev.kind === "miss") { splatAt(me.pos, 1.2, "miss", true); me.dodgeAt = performance.now(); return; }
if (ev.kind === "countered") {
sfxAt(me.pos, "COUNTER!", "crit");
splatAt(fe.pos, 1.4, ev.back, false, true);
flashEnt(foe);
knock(foe, me.pos, 0.5);
hitStop(140);
shakeCam(0.35);
spawnSparks(new THREE.Vector3(fe.pos.x, fe.pos.y + 1, fe.pos.z), "#2ee6ff", 30, 4);
return;
}
splatAt(me.pos, 1.2, ev.dmg, false, ev.big);
flashEnt(me, 0xff3b5c);
knock(me, fe.pos, ev.big ? 0.6 : 0.35);
impactStar(me.pos, 0.8, ev.big);
groundSplat(me.pos, false);
hurtFlash();
hitStop(ev.big ? 150 : 70);
shakeCam(ev.big ? 0.5 : 0.2);
spawnSparks(new THREE.Vector3(me.pos.x, me.pos.y + 0.9, me.pos.z), "#ff3b5c", ev.big ? 30 : 14, 3);
if (ev.big) sfxAt(me.pos, "OOF!", "death");
if (ev.guarded) ringFx(me.pos, "#2ee6ff", 1.2, 400);
}, 200);
const r = ev.roll;
bLog(`<b>${esc(name)}</b> uses ${esc(ev.mv)}${r ? ` (d20 ${r.d} +${r.b} = ${r.tot} vs your AC ${r.vs})` : ""}: ${ev.kind === "miss" ? "miss!" : ev.kind === "countered" ? `COUNTERED for <b>${ev.back}</b>!` : `<b>${ev.dmg}</b> damage${ev.guarded ? " (guarded)" : ""}.`}${ev.text && ev.kind !== "miss" ? " " + esc(ev.text) : ""}`);
}
}
function queueB(fn, ms) { bQueue.push([fn, ms]); if (!bPlaying) pumpB(); }
function pumpB() {
const next = bQueue.shift();
if (!next) { bPlaying = false; return; }
bPlaying = true;
try { next[0](); } catch (e) { console.error(e); }
setTimeout(pumpB, next[1]);
}
function onBTurn(m) {
if (!battle) return;
for (const ev of m.ev) queueB(() => playEvent(ev), 650);
queueB(() => {
if (!battle) return;
battle.state = m.state;
battle.busy = false;
if (hero) { hero.hp = m.state.hp; renderVitals(); }
renderBattle();
}, 10);
}
function onBEnd(m) {
if (!battle) return;
queueB(() => {
if (!battle) return;
battle.ended = m.how;
renderBattle();
const word = m.how === "win" ? "VICTORY!" : m.how === "lose" ? "DEFEATED" : "ESCAPED";
const col = m.how === "win" ? "#ffd23f" : m.how === "lose" ? "#ff3b5c" : "#2ee6ff";
const r = el("div", "w-b-result", word);
r.style.color = col;
$("#w-battle").appendChild(r);
setTimeout(() => r.remove(), 2400);
if (m.how === "win" && battle.foe) {
spawnSparks(new THREE.Vector3(battle.foe.obj.position.x, 1.2, battle.foe.obj.position.z), "#ffd23f", 60, 5, 4);
shakeCam(0.4);
}
bLog(esc(m.text));
narrate(m.text);
if (m.points) { showToast(`+${m.points} skill tree points! Open the Tree tab.`); pingTab("tree"); }
}, 2600);
queueB(() => endBattleUi(), 10);
}
function endBattleUi() {
if (!battle) return;
clearTimeout(battle.busyT);
const pc = battle.prevCam;
cam.yaw = pc.yaw;
cam.pitch = pc.pitch;
cam.dist = pc.dist;
battle = null;
bQueue.length = 0;
bPlaying = false;
battleUiShow(false);
renderHud();
}
function hurtFlash() {
const f = $("#w-flash");
f.classList.add("on");
setTimeout(() => f.classList.remove("on"), 90);
}
function splatAt(pos, yOff, text, miss, crit, cls) {
const n = el("div", "w-splat" + (miss ? " miss" : "") + (crit ? " crit" : "") + (cls ? " " + cls : ""), String(text));
spawnAt(pos, yOff + Math.random() * 0.3, n, 1000);
}
function floatyAt(pos, yOff, text, cls) { spawnAt(pos, yOff, el("div", "w-floaty " + (cls || ""), text), 1600); }
function sfxAt(pos, text, kind) {
const s = screenOf(pos, 1.6);
if (!s) return;
const n = el("div", "w-burst " + (kind || ""), text);
n.style.left = Math.max(70, Math.min(window.innerWidth - 70, s.x + (Math.random() - 0.5) * 60)) + "px";
n.style.top = Math.max(60, s.y) + "px";
$("#w-sfx").appendChild(n);
setTimeout(() => n.remove(), 1400);
}
function comboText(n) {
const c = $("#w-combo");
c.textContent = `${n} HIT COMBO!`;
c.classList.remove("go");
void c.offsetWidth;
c.classList.add("go");
}

// ---------- network ----------
function send(m) {
if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
}
function connect() {
const name = ($("#w-start-name").value || "").trim().slice(0, 16);
store.set(NAME_KEY, name);
const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/world/ws?g=${guestId()}&n=${encodeURIComponent(name || "Wanderer")}`;
ws = new WebSocket(url);
ws.onopen = () => { retry = 0; };
ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } try { handle(m); } catch (e) { console.error(e); } };
ws.onclose = (ev) => {
connected = false;
if (battle) endBattleUi();
if (wantClose) return;
if (ev.code === 4001) { game("You opened the world in another tab, so this one stepped aside. Reload to play here."); showToast("Playing in another tab"); return; }
retry++;
const wait = Math.min(10000, 800 * retry);
game(`Connection lost. Reconnecting in ${Math.round(wait / 1000)}s...`);
setTimeout(connect, wait);
};
}
setInterval(() => send({ t: "ping", n: Date.now() }), 20000);
function handle(m) {
switch (m.t) {
case "init": {
connected = true;
myId = m.me;
tickMs = m.tick || 600;
xpTable = m.xpTable || xpTable;
MOVES = m.moves || MOVES;
BRANCHES = m.branches || BRANCHES;
if (battle) endBattleUi();
clearEntities();
for (const p of m.players) addPlayer(p);
for (const [id, type, x, y, hp, max, dead] of m.mons) addMon(id, type, x, y, hp, max, dead);
hero = m.hero;
const me = players.get(myId);
if (me) { cam.x = me.pos.x; cam.z = me.pos.z; }
renderHud();
$("#w-start").hidden = true;
updateOnline();
activity();
return;
}
case "tick": {
if (m.full) {
const seenP = new Set(m.p.map((r) => r[0]));
for (const id of [...players.keys()]) if (!seenP.has(id) && id !== myId) removePlayer(id);
}
for (const [id, x, y, hp, max, anim] of m.p) {
const e = players.get(id);
if (!e) { addPlayer({ id, name: "...", x, y, hp, max, anim }); send({ t: "who", id }); continue; }
lerpEnt(e, x, y);
if (e.hp !== hp && id !== myId && hp < max) { e.hp = hp; e.max = max; hpbar(e); }
e.hp = hp;
e.max = max;
e.info.anim = anim;
}
for (const [id, x, y, hp, max, dead] of m.m) {
const e = mons.get(id);
if (!e) continue;
if (!dead && e.dead) { e.tx = x; e.ty = y; }
e.hp = hp;
e.max = max;
setMonDead(e, dead);
if (!dead) lerpEnt(e, x, y);
}
if (m.on) totalOnline = m.on;
updateOnline();
return;
}
case "pinfo": addPlayer(m.p); updateOnline(); return;
case "leave": removePlayer(m.id); updateOnline(); return;
case "me": {
const prev = hero;
hero = m.hero;
renderHud();
if (prev && (hero.tp || 0) > (prev.tp || 0)) { pingTab("tree"); showToast(`+${hero.tp - (prev.tp || 0)} skill tree point! Open the Tree tab.`); }
if (prev && JSON.stringify(prev.equip) !== JSON.stringify(hero.equip)) chatter("equip", 0.5);
if (prev && prev.gold !== hero.gold && Math.abs(hero.gold - prev.gold) > 0) pingTab("inv");
const me = players.get(myId);
if (me) { me.hp = hero.hp; me.max = hero.max; }
return;
}
case "st":
if (hero) { hero.hp = m.hp; hero.max = m.max; hero.en = m.en; renderVitals(); }
{ const me = players.get(myId); if (me) { me.hp = m.hp; me.max = m.max; } }
return;
case "rt": {
fireBtn(m.id);
const me = players.get(myId);
if (m.id === "strike" && me) { floaty(me, "POWER UP!", "ok"); ringFx(me.pos, "#ffd23f", 1.2, 350); spawnSparks(new THREE.Vector3(me.pos.x, me.pos.y + 0.8, me.pos.z), "#ffd23f", 12, 1.2); }
return;
}
case "dodge": {
const e = players.get(m.id);
if (e) { e.dodgeAt = performance.now(); spawnSparks(new THREE.Vector3(e.pos.x, e.pos.y + 0.6, e.pos.z), "#2ee6ff", 10, 1.5); ringFx(e.pos, "#2ee6ff", 1, 300); }
if (m.id === myId) chatter("dodge", 0.4);
return;
}
case "bstart": startBattleUi(m); return;
case "bturn": onBTurn(m); return;
case "bend": onBEnd(m); return;
case "msg":
if (m.k === "ear") earLine(m.text, true);
else if (m.k === "herald") narrate(m.text);
else addLog(m.k === "quest" ? "quest" : "game", esc(m.text));
return;
case "chat": {
const e = players.get(m.id);
bubble(e, m.text);
addLog("chat", `<b>${esc(m.name)}${m.guest ? "*" : ""}:</b> ${esc(m.text)}`);
return;
}
case "say": {
const npc = npcs.get(String(m.id).replace(/^n:/, ""));
if (npc) bubble(npc, m.text, true);
return;
}
case "hit": {
const target = m.on === "m" ? mons.get(m.id) : players.get(m.id);
const attacker = m.on === "m" ? players.get(m.by) : mons.get(m.by);
const mine = (m.on === "m" && m.by === myId) || (m.on === "p" && m.id === myId);
if (attacker) {
attacker.lunge = performance.now();
attacker.lungeScale = 1;
if (target) attacker.obj.rotation.y = Math.atan2(target.pos.x - attacker.pos.x, target.pos.z - attacker.pos.z);
}
if (target) setTimeout(() => {
if (attacker && m.on === "m") swingArc(attacker, m.power ? "#ffd23f" : m.crit ? "#ffd23f" : "#2ee6ff", m.power || m.crit);
if (m.miss) { if (m.dodge) { target.dodgeAt = performance.now(); floaty(target, "DODGED!", "ok"); } return; }
flashEnt(target, m.on === "p" ? 0xff3b5c : 0xffffff);
knock(target, attacker ? attacker.pos : null, m.power || m.crit ? 0.55 : 0.3);
impactStar(target.pos, 0.7, m.crit || m.power);
if (Math.random() < 0.6) groundSplat(target.pos, m.on === "m" && target.type !== "prompt-gremlin");
spawnSparks(new THREE.Vector3(target.pos.x, target.pos.y + 0.7, target.pos.z), m.on === "p" ? "#ff3b5c" : m.crit || m.power ? "#ffd23f" : "#2ee6ff", m.crit || m.power ? 26 : 12, 3);
if (mine) {
hitStop(m.crit || m.power ? 120 : 60);
shakeCam(m.crit || m.power ? 0.3 : 0.12);
if (m.on === "p") hurtFlash();
else if (m.power || m.crit || Math.random() < 0.35) sfxAt(target.pos, m.power ? "POWER STRIKE!" : m.crit ? "CRIT!" : HIT_WORDS[Math.floor(Math.random() * HIT_WORDS.length)], m.crit || m.power ? "crit" : "small");
}
}, attacker ? 200 : 0);
if (target) {
splat(target, m.dmg, m.miss, m.crit);
if (m.on === "m") { target.hp = Math.max(0, target.hp - m.dmg); hpbar(target); }
else if (m.id !== myId) hpbar(target);
}
const r = m.roll;
if (m.on === "m" && m.by === myId) {
const name = target ? target.def.name : "it";
addLog("roll", `⚔️ You: d20 ${r.d} +${r.b} = ${r.tot} vs AC ${r.vs}: ${m.miss ? "miss" : `hit for ${m.dmg}`}${m.crit ? " (CRIT)" : ""} on the ${esc(name)}`);
floaty(players.get(myId), `d20 ${r.d}+${r.b}=${r.tot}`, m.miss ? "no" : "ok");
if (m.combo >= 3) { comboText(m.combo); if (m.combo === 3 || m.combo % 5 === 0) chatter("combo", 0.6, true); }
else chatter(m.miss ? "missAtk" : "hit", m.miss ? 0.2 : 0.1);
} else if (m.on === "p" && m.id === myId) {
const name = attacker ? attacker.def.name : "Something";
addLog("roll", `🛡️ ${esc(name)}: d20 ${r.d} +${r.b} = ${r.tot} vs your AC ${r.vs}: ${m.dodge ? "dodged" : m.miss ? "miss" : `hits you for ${m.dmg}`}`);
if (!m.miss && m.dmg > 0) chatter("hurt", 0.15);
}
return;
}
case "die": {
const e = mons.get(m.id);
if (e) { e.hp = 0; setMonDead(e, true); groundSplat(e.pos, e.type !== "prompt-gremlin"); groundSplat(e.pos, e.type !== "prompt-gremlin"); spawnSparks(new THREE.Vector3(e.pos.x, e.pos.y + 0.5, e.pos.z), "#ffd23f", 30, 3.5, 3); }
if (m.id === lastTarget) { chatter("kill", 0.4); lastTarget = null; }
return;
}
case "sfx": burst(m.x, m.y, m.text, m.kind); return;
case "xp":
xpDrop(m.s, m.n);
if (m.s === "fishing") chatter("catch", 0.3);
else if (m.s === "cooking") chatter("cookOk", 0.3);
return;
case "roll": {
addLog("roll", `${m.ok ? "✔" : "✘"} ${esc(m.text)}`);
{ const me = players.get(myId); const an = me && me.info.anim; if (!m.ok) chatter(an === "cook" || /burn/.test(m.text) ? "burn" : "miss", 0.2); }
floaty(players.get(myId), m.text.replace(/ vs .*/, "").replace("d20 ", "d20 "), m.ok ? "ok" : "no");
return;
}
case "got": {
const it = ITEMS[m.id];
pingTab("inv");
if (it && m.first) { showToast(`New Ledger entry: ${it.icon} ${it.name}`); pingTab("ledger"); chatter("newitem", 0.4); }
{ const me = players.get(myId); if (me) spawnSparks(new THREE.Vector3(me.pos.x, me.pos.y + 1.2, me.pos.z), it && (it.rarity === "rare" || it.rarity === "mythic") ? "#ffd23f" : "#3dff8a", 8, 1, 2); }
return;
}
case "dlg": openDlg(m); return;
case "npcsay": {
if (dlgNpc === m.npc) { const t = $("#w-dlg-text"); t.classList.remove("typing"); t.textContent = m.text; }
addLog("npc", `<b>${esc(m.name)}:</b> ${esc(m.text)}`);
const npc = npcs.get(m.npc);
if (npc) bubble(npc, m.text.slice(0, 90), true);
return;
}
case "typing": if (dlgNpc === m.npc) $("#w-dlg-text").classList.add("typing"); return;
case "shop": openShop(m); chatter("shop", 0.5); return;
case "bank": openBank(m.items); chatter("bank", 0.4); return;
case "closewin": closeWin(); return;
case "zone":
$("#w-zone").textContent = m.name;
if (m.intro) narrate(m.intro);
return;
case "dead":
if (battle) endBattleUi();
closeDlg();
closeWin();
return;
case "kicked": wantClose = true; game(m.why); return;
case "pong": return;
}
}
let totalOnline = 0;
function updateOnline() {
online = players.size;
$("#w-online").textContent = `${online} nearby${totalOnline > online ? ` · ${totalOnline} online` : ""}`;
}

// ---------- boot ----------
async function boot() {
const nameIn = $("#w-start-name");
nameIn.value = store.get(NAME_KEY) || "";
try {
const [map, loot] = await Promise.all([fetch("/data/world-map.json").then((r) => r.json()), fetch("/data/world-loot.json").then((r) => r.json())]);
MAP = map;
LOOT = loot;
for (const [id, it] of Object.entries(LOOT.items)) ITEMS[id] = Object.assign({ id }, it);
} catch (e) {
$("#w-enter").textContent = "The world failed to load. Refresh?";
return;
}
try {
const r = await fetch("/api/account/me", { credentials: "same-origin" });
const j = await r.json();
account = j && j.user;
} catch (e) {}
const who = $("#w-start-who");
if (account) {
who.innerHTML = `Playing as <b>${esc(account)}</b>. Your hero saves to your account.`;
$("#w-start-name-row").hidden = true;
} else {
who.innerHTML = `You're a guest: your hero saves in this browser. <a href="/herald">Sign in on the Herald page</a> to keep it on any device.`;
}
if (typeof THREE === "undefined") { $("#w-enter").textContent = "3D failed to load. Refresh?"; return; }
try {
initScene();
} catch (e) {
$("#w-enter").textContent = "Your browser can't draw 3D (WebGL). Sorry!";
return;
}
buildNpcs();
buildMiniBase();
requestAnimationFrame(frame);
const btn = $("#w-enter");
btn.disabled = false;
btn.textContent = "Enter the World";
const go = () => {
if (btn.disabled) return;
btn.disabled = true;
btn.textContent = "Entering...";
connect();
setTimeout(() => { if (!connected) { btn.disabled = false; btn.textContent = "Try again"; } }, 8000);
};
btn.addEventListener("click", go);
nameIn.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
}
boot();
})();
