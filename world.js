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

// ---------- graphics quality (HQ: bloom, shadows, full rain; LQ: plain) ----------
const QKEY = "herald-world-q";
let quality = store.get(QKEY) || "hi";
let qManual = !!store.get(QKEY);

// ---------- three.js scene ----------
const canvas = $("#w-canvas");
let renderer, scene, camera, groundMesh, waterMat, clock, moon, composer = null, bloomPass = null, gradePass = null, envTex = null;
const pickables = [];
const cam = { yaw: Math.PI * 0.25, pitch: 0.9, dist: 15, x: 0, z: 0 };
const gradTex = (() => {
const t = new THREE.DataTexture(new Uint8Array([120, 120, 120, 255, 190, 190, 190, 255, 255, 255, 255, 255]), 3, 1, THREE.RGBAFormat);
t.minFilter = t.magFilter = THREE.NearestFilter;
t.needsUpdate = true;
return t;
})();
const toon = (color, extra) => new THREE.MeshToonMaterial(Object.assign({ color, gradientMap: gradTex }, extra || {}));
const WHITE = new THREE.Color(1, 1, 1);
// Emissive "neon" colors: pushed toward white so the bloom pass catches them.
const neonCol = (c, k) => new THREE.Color(c).lerp(WHITE, k == null ? 0.3 : k);
const glowMat = (c, op, k) => new THREE.MeshBasicMaterial({ color: neonCol(c, k), transparent: op != null && op < 1, opacity: op == null ? 1 : op });
const OUTLINE = new THREE.MeshBasicMaterial({ color: 0x07050f, side: THREE.BackSide });
const rnd = (() => { let s = 1234567; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();

function tileAt(x, y) {
if (!MAP || x < 0 || y < 0 || x >= MAP.w || y >= MAP.h) return "T";
return MAP.rows[y][x];
}
function legend(x, y) { return MAP.legend[tileAt(x, y)] || MAP.legend["."]; }
function groundY(x, y) {
const l = legend(Math.floor(x), Math.floor(y));
return l.water ? -0.3 : (l.h || 0);
}

// Merge many small props into one mesh plus one outline mesh, so the whole
// static world is a handful of draw calls (phones like that). A "glow" merger
// makes one unlit mesh of all the neon strips, LEDs and laser beams.
class Merger {
constructor(glow) { this.glow = !!glow; this.pos = []; this.col = []; this.opos = []; }
add(geo, m, color, outline, olScale) {
const g = geo.index ? geo.toNonIndexed() : geo.clone();
const c = this.glow ? neonCol(color) : new THREE.Color(color);
const jitter = this.glow ? 1 : 0.92 + rnd() * 0.12;
const p = g.attributes.position;
const v = new THREE.Vector3();
for (let i = 0; i < p.count; i++) {
v.fromBufferAttribute(p, i).applyMatrix4(m);
this.pos.push(v.x, v.y, v.z);
this.col.push(c.r * jitter, c.g * jitter, c.b * jitter);
}
if (outline !== false && !this.glow) {
g.computeBoundingBox();
const ctr = new THREE.Vector3();
g.boundingBox.getCenter(ctr);
const s = olScale || 1.08;
const om = new THREE.Matrix4().multiplyMatrices(m, new THREE.Matrix4().makeTranslation(ctr.x, ctr.y, ctr.z)).multiply(new THREE.Matrix4().makeScale(s, s, s)).multiply(new THREE.Matrix4().makeTranslation(-ctr.x, -ctr.y, -ctr.z));
for (let i = 0; i < p.count; i++) {
v.fromBufferAttribute(p, i).applyMatrix4(om);
this.opos.push(v.x, v.y, v.z);
}
}
g.dispose();
}
build() {
const out = new THREE.Group();
if (this.pos.length) {
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
g.computeVertexNormals();
const mesh = new THREE.Mesh(g, this.glow ? new THREE.MeshBasicMaterial({ vertexColors: true }) : new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: gradTex }));
if (!this.glow) { mesh.castShadow = true; mesh.receiveShadow = true; }
out.add(mesh);
}
if (this.opos.length) {
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.Float32BufferAttribute(this.opos, 3));
out.add(new THREE.Mesh(g, OUTLINE));
}
return out;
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
cyl8: new THREE.CylinderGeometry(0.5, 0.5, 1, 8),
cone6: new THREE.ConeGeometry(0.5, 1, 6),
cone4: new THREE.ConeGeometry(0.5, 1, 4),
ico: new THREE.IcosahedronGeometry(0.5, 0),
dodec: new THREE.DodecahedronGeometry(0.5, 0),
sph: new THREE.SphereGeometry(0.5, 8, 6),
disc: new THREE.CircleGeometry(0.5, 12).rotateX(-Math.PI / 2),
};

// The color grade: a bit more contrast and saturation, a purple lift in the
// shadows and a vignette. Runs after bloom.
const GRADE = {
uniforms: { tDiffuse: { value: null } },
vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
fragmentShader: "uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ vec4 c = texture2D(tDiffuse, vUv); vec3 col = c.rgb; col = (col - 0.5) * 1.1 + 0.5; float l = dot(col, vec3(0.299, 0.587, 0.114)); col = mix(vec3(l), col, 1.2); col *= vec3(1.03, 0.97, 1.08); col += vec3(0.035, 0.0, 0.06) * (1.0 - l); vec2 d = vUv - 0.5; col *= 1.0 - dot(d, d) * 0.85; gl_FragColor = vec4(clamp(col, 0.0, 1.0), c.a); }",
};
function initScene() {
renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0718);
scene.fog = new THREE.FogExp2(0x1b1032, 0.03);
camera = new THREE.PerspectiveCamera(45, 1, 0.1, 260);
scene.add(new THREE.HemisphereLight(0xa496ff, 0x2a1838, 0.95));
moon = new THREE.DirectionalLight(0xa8d8ff, 0.6);
moon.position.set(-14, 30, 10);
moon.shadow.mapSize.set(1024, 1024);
const sc = moon.shadow.camera;
sc.left = sc.bottom = -15;
sc.right = sc.top = 15;
sc.near = 1;
sc.far = 80;
moon.shadow.bias = -0.0015;
scene.add(moon, moon.target);
clock = new THREE.Clock();
try { makeEnv(); } catch (e) { envTex = null; }
buildSky();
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
bloomPass = new THREE.UnrealBloomPass(new THREE.Vector2(512, 512), 1.05, 0.55, 0.62);
composer.addPass(bloomPass);
gradePass = new THREE.ShaderPass(GRADE);
composer.addPass(gradePass);
return true;
} catch (e) { composer = null; return false; }
}
function applyQuality() {
const hi = quality === "hi";
const dpr = window.devicePixelRatio || 1;
renderer.setPixelRatio(hi ? Math.min(dpr, 1.75) : Math.min(dpr, 1));
renderer.shadowMap.enabled = hi;
moon.castShadow = hi;
if (hi) setupComposer();
if (rain) rain.geometry.setDrawRange(0, (hi ? RAIN_N : Math.floor(RAIN_N / 3)) * 2);
scene.traverse((o) => { if (o.material && !Array.isArray(o.material)) o.material.needsUpdate = true; });
const b = $("#w-quality");
b.textContent = hi ? "HQ" : "LQ";
b.title = hi ? "Graphics: high (bloom, shadows). Tap for low." : "Graphics: low. Tap for high (bloom, shadows).";
resize();
}
function setQuality(q, manual) {
if (q === quality) return;
quality = q;
if (manual) { qManual = true; store.set(QKEY, q); }
applyQuality();
}
$("#w-quality").addEventListener("click", () => setQuality(quality === "hi" ? "lo" : "hi", true));
function resize() {
const w = window.innerWidth, h = window.innerHeight;
renderer.setSize(w, h, false);
camera.aspect = w / h;
camera.updateProjectionMatrix();
if (composer) {
composer.setPixelRatio(renderer.getPixelRatio());
composer.setSize(w, h);
}
}
function render() {
if (quality === "hi" && composer) composer.render();
else renderer.render(scene, camera);
}

// A fake city sky for reflections: purple haze with blobs of neon, which
// makes the wet ground and puddles shine without real-time reflections.
function makeEnv() {
const c = document.createElement("canvas");
c.width = 512;
c.height = 256;
const x = c.getContext("2d");
const gr = x.createLinearGradient(0, 0, 0, 256);
gr.addColorStop(0, "#05030c");
gr.addColorStop(0.45, "#2a1450");
gr.addColorStop(0.5, "#5a2a7a");
gr.addColorStop(0.6, "#1a0d2e");
gr.addColorStop(1, "#05030c");
x.fillStyle = gr;
x.fillRect(0, 0, 512, 256);
const cols = ["#ff3ec8", "#2ee6ff", "#3dffb4", "#ffb020", "#b44dff"];
for (let i = 0; i < 40; i++) {
x.fillStyle = cols[i % cols.length];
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
const g = new THREE.SphereGeometry(200, 16, 12);
const col = [];
const p = g.attributes.position;
const top = new THREE.Color(0x05030c), mid = new THREE.Color(0x3a1a5e), low = new THREE.Color(0x1b1032);
for (let i = 0; i < p.count; i++) {
const y = p.getY(i) / 200;
const c = y > 0.05 ? mid.clone().lerp(top, Math.min(1, y * 2.2)) : mid.clone().lerp(low, Math.min(1, -y * 4));
col.push(c.r, c.g, c.b);
}
g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
const sky = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
sky.position.set(24, 0, 24);
scene.add(sky);
}

function buildWorld() {
const W = MAP.w, H = MAP.h;
// Ground: one flat-colored quad per tile, corners shared so it reads as terrain.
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
cornerH[y][x] = water ? -0.32 : s / n + (rnd() - 0.5) * 0.05;
}
}
const pos = [], col = [];
for (let y = 0; y < H; y++) {
for (let x = 0; x < W; x++) {
const l = legend(x, y);
const c = new THREE.Color(l.water ? "#0a2a30" : l.color);
const j = 0.9 + rnd() * 0.16 + ((x + y) % 2 ? 0.03 : -0.03);
const quad = [[x, y], [x, y + 1], [x + 1, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]];
for (const [qx, qy] of quad) {
pos.push(qx, cornerH[qy][qx], qy);
col.push(c.r * j, c.g * j, c.b * j);
}
}
}
const gg = new THREE.BufferGeometry();
gg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
gg.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
gg.computeVertexNormals();
// Wet asphalt: low roughness plus the fake neon sky as a reflection.
groundMesh = new THREE.Mesh(gg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.25, envMap: envTex, envMapIntensity: 0.9 }));
groundMesh.receiveShadow = true;
scene.add(groundMesh);
const skirt = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0x120c1e, roughness: 0.5, metalness: 0.2, envMap: envTex, envMapIntensity: 0.5 }));
skirt.rotation.x = -Math.PI / 2;
skirt.position.set(W / 2, -0.4, H / 2);
scene.add(skirt);
// Coolant: glowing teal water.
const wp = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (legend(x, y).water) wp.push(x, -0.12, y, x, -0.12, y + 1, x + 1, -0.12, y, x + 1, -0.12, y, x, -0.12, y + 1, x + 1, -0.12, y + 1);
const wg = new THREE.BufferGeometry();
wg.setAttribute("position", new THREE.Float32BufferAttribute(wp, 3));
wg.computeVertexNormals();
waterMat = new THREE.MeshBasicMaterial({ color: 0x0fb8a8, transparent: true, opacity: 0.8 });
scene.add(new THREE.Mesh(wg, waterMat));

const mg = new Merger();
const gm = new Merger(true);
const puddles = new Merger();
const tufts = new Merger();
const scrapCols = ["#4a3f36", "#5a4b40", "#3c3a44", "#6b4a32", "#2f3340"];
const ledCols = ["#3dff8a", "#2ee6ff", "#3dff8a", "#ff3b5c", "#ffd23f"];
for (let y = 0; y < H; y++) {
for (let x = 0; x < W; x++) {
const c = tileAt(x, y);
const l = MAP.legend[c] || {};
const cx = x + 0.5, cz = y + 0.5;
const h0 = cornerH[y][x];
const near = (dx, dy, k) => { const q = MAP.legend[tileAt(x + dx, y + dy)]; return q && q[k]; };
if (l.tree) {
// scrap heap: a pile of crates, panels and the odd blinking antenna
const s = 0.85 + rnd() * 0.35, r = rnd() * 6;
mg.add(G.box, M4(cx, h0 + 0.3 * s, cz, r, 0.9 * s, 0.6 * s, 0.8 * s), scrapCols[Math.floor(rnd() * 5)]);
mg.add(G.box, M4(cx + (rnd() - 0.5) * 0.3, h0 + 0.8 * s, cz + (rnd() - 0.5) * 0.3, r + 0.7, 0.6 * s, 0.45 * s, 0.55 * s), scrapCols[Math.floor(rnd() * 5)]);
if (rnd() < 0.5) mg.add(G.cyl6, M4(cx - 0.2, h0 + 1.2 * s, cz, r, 0.3 * s, 0.4 * s, 0.3 * s), "#7a5a3a");
if (rnd() < 0.35) {
mg.add(G.cyl6, M4(cx + 0.15, h0 + 1.5 * s, cz, 0, 0.04, 0.9, 0.04), "#555", false);
gm.add(G.sph, M4(cx + 0.15, h0 + 1.95 * s, cz, 0, 0.09), rnd() < 0.5 ? "#ff3b5c" : "#3dff8a");
}
} else if (l.rock) {
const s = 0.55 + rnd() * 0.25;
if (rnd() < 0.5) mg.add(G.box, M4(cx, h0 + s * 0.35, cz, rnd() * 6, s, s * 0.7, s), "#3a3d4a");
else mg.add(G.cyl8, M4(cx, h0 + s * 0.45, cz, 0, s * 0.7, s * 0.9, s * 0.7), rnd() < 0.5 ? "#7a2a2a" : "#2a5a7a");
gm.add(G.box, M4(cx, h0 + s * 0.5, cz, 0, s * 0.72, 0.04, s * 0.72), rnd() < 0.5 ? "#ffb020" : "#2ee6ff");
} else if (l.tomb) {
// a server rack headstone with blinking LEDs
const ry = (rnd() - 0.5) * 0.25;
mg.add(G.box, M4(cx, h0 + 0.55, cz, ry, 0.62, 1.1, 0.45), "#262a36");
mg.add(G.box, M4(cx, h0 + 1.12, cz, ry, 0.68, 0.06, 0.5), "#3c4252");
for (let i = 0; i < 4; i++) gm.add(G.box, M4(cx - 0.18 + rnd() * 0.36, h0 + 0.3 + i * 0.2, cz + 0.231, ry, 0.08 + rnd() * 0.1, 0.035, 0.02), ledCols[Math.floor(rnd() * ledCols.length)]);
gm.add(G.box, M4(cx, h0 + 0.02, cz + 0.4, 0, 0.5, 0.02, 0.04), "#a6ff3e");
} else if (l.fence) {
// laser fence: steel posts with red beams
mg.add(G.box, M4(cx, h0 + 0.45, cz, 0, 0.12, 0.9, 0.12), "#3a3d4a");
gm.add(G.box, M4(cx, h0 + 0.92, cz, 0, 0.13, 0.05, 0.13), "#ff3b5c");
for (const [dx, dy] of [[1, 0], [0, 1]]) {
if (near(dx, dy, "fence")) for (const hh of [0.28, 0.6]) gm.add(G.box, M4(cx + dx * 0.5, h0 + hh, cz + dy * 0.5, 0, dx ? 1 : 0.025, 0.025, dy ? 1 : 0.025), "#ff3b5c");
}
} else if (l.wall) {
mg.add(G.box, M4(cx, 0.85, cz, 0, 1, 1.7, 1), "#2c2540");
mg.add(G.box, M4(cx, 1.75, cz, 0, 1.04, 0.12, 1.04), "#1a1628");
gm.add(G.box, M4(cx, 1.68, cz, 0, 1.05, 0.04, 1.05), "#ff3ec8");
for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
if (near(dx, dy, "wall") || rnd() > 0.45) continue;
gm.add(G.box, M4(cx + dx * 0.505, 0.95, cz + dy * 0.505, 0, dx ? 0.02 : 0.34, 0.3, dy ? 0.02 : 0.34), rnd() < 0.6 ? "#ffcf6b" : "#2ee6ff");
}
} else if (c === "b") {
mg.add(G.box, M4(cx, 0.12, cz, 0, 1.0, 0.1, 1.0), "#4b4f5c");
for (const s of [-0.45, 0.45]) {
mg.add(G.box, M4(cx, 0.38, cz + s, 0, 1, 0.06, 0.06), "#6a6f80");
gm.add(G.box, M4(cx, 0.18, cz + s * 1.05, 0, 1, 0.03, 0.03), "#2ee6ff");
}
} else if (c === "," && rnd() < 0.5) {
for (let i = 0; i < 2; i++) tufts.add(G.box, M4(x + 0.2 + rnd() * 0.6, h0 + 0.05, y + 0.2 + rnd() * 0.6, rnd() * 3, 0.12 + rnd() * 0.1, 0.08, 0.1), scrapCols[Math.floor(rnd() * 5)], false);
} else if (c === "=" && rnd() < 0.2) {
gm.add(G.box, M4(cx, h0 + 0.012, cz, rnd() < 0.5 ? 0 : Math.PI / 2, 0.5, 0.01, 0.06), rnd() < 0.5 ? "#2ee6ff" : "#ff3ec8");
}
if (!l.water && !l.wall && !l.tomb && (c === "." || c === "=" || c === "+") && rnd() < 0.07) {
const s = 0.5 + rnd() * 0.6;
puddles.add(G.disc, M4(x + 0.3 + rnd() * 0.4, h0 + 0.015, y + 0.3 + rnd() * 0.4, 0, s, 1, s * (0.6 + rnd() * 0.4)), "#0b1020", false);
}
}
}
for (const o of MAP.objects) buildObject(mg, gm, o);
scene.add(mg.build());
scene.add(gm.build());
scene.add(tufts.build());
const pm = puddles.build();
// Puddles: almost a mirror of the neon sky.
pm.children.forEach((m) => { if (m.material !== OUTLINE) m.material = new THREE.MeshStandardMaterial({ color: 0x8a90c8, roughness: 0.04, metalness: 1, envMap: envTex, envMapIntensity: 1.5, transparent: true, opacity: 0.85 }); m.castShadow = false; });
scene.add(pm);
}

// Megastructures around the edge: dark towers with lit windows and red
// aircraft beacons, fading into the fog.
function windowTexture() {
const c = document.createElement("canvas");
c.width = c.height = 128;
const x = c.getContext("2d");
x.fillStyle = "#0d0a18";
x.fillRect(0, 0, 128, 128);
const cols = ["#ffcf6b", "#2ee6ff", "#ff3ec8", "#ffcf6b", "#b8b0ff"];
for (let yy = 4; yy < 128; yy += 10) for (let xx = 4; xx < 128; xx += 8) {
if (Math.random() < 0.38) { x.fillStyle = cols[Math.floor(Math.random() * cols.length)]; x.globalAlpha = 0.5 + Math.random() * 0.5; x.fillRect(xx, yy, 4, 5); }
}
x.globalAlpha = 1;
const t = new THREE.CanvasTexture(c);
t.wrapS = t.wrapT = THREE.RepeatWrapping;
return t;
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
const side = Math.abs(n.getY(i)) > 0.5;
uv.push(side ? 0 : u.getX(i) * (Math.abs(n.getX(i)) > 0.5 ? d : w) / 4, side ? 0 : u.getY(i) * h / 4);
}
g.dispose();
if (rnd() < 0.7) gm.add(G.sph, M4(x, h - 0.2, z, 0, 0.35), "#ff3b5c");
if (rnd() < 0.3) gm.add(G.box, M4(x, h * (0.4 + rnd() * 0.4), z + d / 2 + 0.01, 0, w * 0.8, 0.25, 0.02), ["#ff3ec8", "#2ee6ff", "#b44dff"][Math.floor(rnd() * 3)]);
};
// the OmniGuild Tower, east of the gate
tower(W + 4, 21.5, 5, 5, 46);
gm.add(G.box, M4(W + 4, 23, 21.5, 0, 5.1, 0.3, 5.1), "#b44dff");
gm.add(G.box, M4(W + 4, 46, 21.5, 0, 5.1, 0.3, 5.1), "#b44dff");
for (const yy of [8, 14, 30]) gm.add(G.box, M4(W + 1.45, yy, 21.5, 0, 0.05, 0.4, 5.1), "#b44dff");
for (let i = 0; i < 46; i++) {
const side = i % 4, t = rnd();
const off = 4 + rnd() * 16;
let x, z;
if (side === 0) { x = -8 + t * (W + 16); z = -off; }
else if (side === 1) { x = -8 + t * (W + 16); z = H + off; }
else if (side === 2) { x = -off; z = -8 + t * (H + 16); }
else { x = W + off; z = -8 + t * (H + 16); if (Math.abs(z - 21.5) < 7 && off < 9) continue; }
tower(x, z, 3 + rnd() * 5, 3 + rnd() * 5, 8 + rnd() * 30);
}
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
scene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: windowTexture() })));
scene.add(gm.build());
// drones and hover-cars drifting between the towers
for (let i = 0; i < 7; i++) {
const d = new THREE.Group();
const body = new THREE.Mesh(G.box, toon(0x2a2a38));
body.scale.set(0.6, 0.18, 0.9);
d.add(body);
const l = new THREE.Mesh(G.sph, glowMat(i % 2 ? "#ff3ec8" : "#2ee6ff", 1, 0.5));
l.scale.setScalar(0.22);
l.position.z = 0.45;
d.add(l);
const r = new THREE.Mesh(G.sph, glowMat("#ff3b5c", 1, 0.3));
r.scale.setScalar(0.16);
r.position.z = -0.45;
d.add(r);
d.userData = { r: 14 + rnd() * 18, s: (0.04 + rnd() * 0.07) * (rnd() < 0.5 ? -1 : 1), a: rnd() * 6.3, h: 6 + rnd() * 8 };
scene.add(d);
dyn.drones.push(d);
}
}

// Neon signs: canvas text on a plane, a dark backing and a colored light.
function buildNeon() {
for (const s of MAP.neon || []) {
const c = document.createElement("canvas");
c.width = 512;
c.height = 128;
const x = c.getContext("2d");
let size = 84;
x.font = `900 ${size}px "Arial Black", Impact, sans-serif`;
while (x.measureText(s.text).width > 470 && size > 30) { size -= 4; x.font = `900 ${size}px "Arial Black", Impact, sans-serif`; }
x.textAlign = "center";
x.textBaseline = "middle";
x.shadowColor = s.color;
x.shadowBlur = 22;
x.strokeStyle = s.color;
x.lineWidth = 7;
x.strokeText(s.text, 256, 66);
x.shadowBlur = 8;
x.fillStyle = "#" + neonCol(s.color, 0.65).getHexString();
x.fillText(s.text, 256, 66);
const t = new THREE.CanvasTexture(c);
const w = s.w || 2.4;
const g = new THREE.Group();
const back = new THREE.Mesh(G.box, toon(0x14101f));
back.scale.set(w * 1.04, w * 0.3, 0.06);
back.position.z = -0.05;
g.add(back);
const sign = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 4), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }));
g.add(sign);
g.position.set(s.x, s.h || 2, s.y);
g.rotation.y = FACE[s.face || "s"] || 0;
scene.add(g);
const light = new THREE.PointLight(new THREE.Color(s.color), 1.6, 9);
const fwd = new THREE.Vector3(0, 0, 0.9).applyAxisAngle(new THREE.Vector3(0, 1, 0), g.rotation.y);
light.position.set(s.x + fwd.x, (s.h || 2) - 0.6, s.y + fwd.z);
scene.add(light);
dyn.neon.push({ sign, light, base: 1.6, seed: rnd() * 100 });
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
p.set([x, y, z, x + 0.03, y + 0.45, z + 0.02], i * 6);
rainV[i] = 14 + Math.random() * 6;
}
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.BufferAttribute(p, 3));
rain = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x9fb4ff, transparent: true, opacity: 0.32, depthWrite: false }));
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
a[k + 4] = y + 0.45;
}
}
rain.geometry.attributes.position.needsUpdate = true;
}

// Sparks: a pool of additive points with velocity and gravity.
const SPARK_N = 260;
let sparkPts = null;
const sparks = [];
function buildSparks() {
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(SPARK_N * 3), 3));
g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(SPARK_N * 3), 3));
sparkPts = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.14, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
sparkPts.frustumCulled = false;
scene.add(sparkPts);
}
function spawnSparks(v, color, n, speed, up) {
const c = neonCol(color || "#ffd23f", 0.4);
for (let i = 0; i < n; i++) {
if (sparks.length >= SPARK_N) sparks.shift();
const a = Math.random() * Math.PI * 2, s = (speed || 3) * (0.4 + Math.random());
sparks.push({ x: v.x, y: v.y, z: v.z, vx: Math.cos(a) * s, vy: (up == null ? 2 : up) + Math.random() * 2.5, vz: Math.sin(a) * s, life: 0.35 + Math.random() * 0.4, c });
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
function buildObject(mg, gm, o) {
const cx = o.x + 0.5, cz = o.y + 0.5;
if (o.type === "bank") {
mg.add(G.box, M4(cx, 0.28, cz, 0.3, 0.8, 0.56, 0.55), "#2a3040");
mg.add(G.box, M4(cx, 0.6, cz, 0.3, 0.84, 0.12, 0.58), "#3a4255");
gm.add(G.box, M4(cx, 0.42, cz, 0.3, 0.86, 0.04, 0.6), "#2ee6ff");
gm.add(G.box, M4(cx + 0.1, 0.32, cz + 0.27, 0.3, 0.14, 0.14, 0.03), "#3dff8a");
pickBox(o, 1, 1, 1);
} else if (o.type === "fire") {
mg.add(G.cyl8, M4(cx, 0.32, cz, 0, 0.55, 0.64, 0.55), "#6b3a22");
for (const yy of [0.12, 0.52]) mg.add(G.cyl8, M4(cx, yy, cz, 0, 0.58, 0.05, 0.58), "#3a2a22", false);
const flame = new THREE.Group();
const f1 = new THREE.Mesh(G.cone6, glowMat("#ff7a1a", 1, 0.2));
f1.scale.set(0.42, 0.75, 0.42);
f1.position.y = 0.95;
const f2 = new THREE.Mesh(G.cone6, glowMat("#ffe36e", 1, 0.4));
f2.scale.set(0.24, 0.45, 0.24);
f2.position.y = 0.88;
flame.add(f1, f2);
flame.position.set(cx, 0, cz);
scene.add(flame);
dyn.fires.push(flame);
const light = new THREE.PointLight(0xff8a3c, 1.4, 7);
light.position.set(cx, 1.3, cz);
scene.add(light);
flame.userData.light = light;
pickBox(o, 1, 1.2, 1);
} else if (o.type === "stall") {
mg.add(G.box, M4(cx, 0.45, cz, 0, 0.95, 0.08, 0.7), "#3a3346");
for (const [dx, dz] of [[-0.42, -0.3], [0.42, -0.3], [-0.42, 0.3], [0.42, 0.3]]) mg.add(G.box, M4(cx + dx, 0.65, cz + dz, 0, 0.06, 1.3, 0.06), "#2a2a36");
mg.add(G.box, M4(cx, 1.32, cz, 0, 1.2, 0.06, 0.95), "#1a3a30");
gm.add(G.box, M4(cx, 1.28, cz + 0.48, 0, 1.2, 0.04, 0.03), "#3dffb4");
gm.add(G.box, M4(cx - 0.22, 0.56, cz, 0.4, 0.2, 0.14, 0.2), "#ffd23f");
gm.add(G.sph, M4(cx + 0.2, 0.56, cz + 0.1, 0, 0.16), "#b44dff");
gm.add(G.box, M4(cx + 0.05, 0.53, cz - 0.15, 0.2, 0.25, 0.04, 0.16), "#2ee6ff");
pickBox(o, 1, 1.4, 1);
} else if (o.type === "lever") {
mg.add(G.box, M4(cx, 0.15, cz, 0, 0.4, 0.3, 0.3), "#3a3d4a");
const m = new THREE.Matrix4().compose(new THREE.Vector3(cx + 0.12, 0.45, cz), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -0.5)), new THREE.Vector3(0.06, 0.6, 0.06));
mg.add(G.cyl6, m, "#222");
gm.add(G.sph, M4(cx + 0.27, 0.72, cz, 0, 0.16), "#ff3b5c");
gm.add(G.box, M4(cx, 0.55, cz - 0.3, 0, 0.5, 0.22, 0.03), "#ffd23f");
pickBox(o, 0.8, 1, 0.8);
} else if (o.type === "sign") {
mg.add(G.box, M4(cx, 0.6, cz, 0, 0.08, 1.2, 0.08), "#3a3d4a");
gm.add(G.box, M4(cx, 1.05, cz, 0.3, 0.8, 0.28, 0.03), "#2ee6ff");
pickBox(o, 0.8, 1.4, 0.8);
} else if (o.type === "fish") {
const g = new THREE.Group();
for (let i = 0; i < 2; i++) {
const r = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.26, 20), new THREE.MeshBasicMaterial({ color: neonCol("#2ee6ff", 0.5), transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
r.rotation.x = -Math.PI / 2;
r.userData.phase = i * 0.5;
g.add(r);
}
g.position.set(cx, -0.08, cz);
scene.add(g);
dyn.ripples.push(g);
pickBox(o, 1, 0.5, 1).position.y = 0;
} else if (o.type === "billboard") {
// a holo billboard: steel posts, a glowing frame, the comic panel
const ry = FACE[o.face || "s"] || 0;
const g = new THREE.Group();
const post = toon(0x3a3d4a);
for (const dx of [-0.55, 0.55]) {
const p = new THREE.Mesh(G.box, post);
p.scale.set(0.08, 1.9, 0.08);
p.position.set(dx, 0.95, -0.02);
g.add(p);
}
const col = o.id && o.id.indexOf("grave") === 0 ? "#a6ff3e" : o.id && o.id.indexOf("wall") === 0 ? "#ff3ec8" : "#2ee6ff";
const frame = new THREE.Mesh(G.box, glowMat(col, 1, 0.25));
frame.scale.set(1.24, 1.24, 0.05);
frame.position.set(0, 1.35, -0.01);
g.add(frame);
const inner = new THREE.Mesh(G.box, toon(0x0d0a18));
inner.scale.set(1.14, 1.14, 0.07);
inner.position.set(0, 1.35, 0);
g.add(inner);
const pic = new THREE.Mesh(new THREE.PlaneGeometry(1.08, 1.08), new THREE.MeshBasicMaterial({ color: 0x8a8a8a }));
pic.position.set(0, 1.35, 0.04);
g.add(pic);
loadSvgTexture(o.img, (tex) => { pic.material = new THREE.MeshBasicMaterial({ map: tex, color: 0xa8a8a8 }); });
const beam = new THREE.Mesh(new THREE.ConeGeometry(0.75, 0.5, 4, 1, true), glowMat(col, 0.18, 0.3));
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
const c = document.createElement("canvas");
c.width = c.height = 256;
const ctx = c.getContext("2d");
ctx.fillStyle = "#ece0c0";
ctx.fillRect(0, 0, 256, 256);
try { ctx.drawImage(img, 0, 0, 256, 256); } catch (e) {}
// holo scanlines
ctx.fillStyle = "rgba(20,40,80,0.18)";
for (let y = 0; y < 256; y += 4) ctx.fillRect(0, y, 256, 1);
const t = new THREE.CanvasTexture(c);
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
function makeHuman(color, skin, o) {
o = o || {};
const trim = o.trim || "#2ee6ff";
const coat = new THREE.Color(color);
const dark = coat.clone().multiplyScalar(0.55);
const g = new THREE.Group();
const body = new THREE.Group();
g.add(body);
blobShadow(g);
const legL = pivot(body, -0.1, 0.4, 0), legR = pivot(body, 0.1, 0.4, 0);
for (const leg of [legL, legR]) {
part(leg, G.box, 0x1d1b2a, 0.14, 0.36, 0.15, 0, -0.18, 0);
part(leg, G.box, 0x121018, 0.16, 0.1, 0.22, 0, -0.35, 0.03);
part(leg, G.box, trim, 0.15, 0.03, 0.02, 0, -0.12, 0.08, { glow: true });
}
part(body, G.box, coat, 0.44, 0.46, 0.28, 0, 0.64, 0);
part(body, G.box, dark, 0.46, 0.26, 0.3, 0, 0.36, -0.01);
part(body, G.box, trim, 0.47, 0.035, 0.31, 0, 0.44, 0, { glow: true });
part(body, G.box, trim, 0.03, 0.42, 0.02, 0.1, 0.64, 0.145, { glow: true });
part(body, G.box, dark, 0.52, 0.1, 0.32, 0, 0.88, 0);
const armL = pivot(body, -0.29, 0.84, 0), armR = pivot(body, 0.29, 0.84, 0);
for (const arm of [armL, armR]) {
part(arm, G.box, coat, 0.12, 0.38, 0.13, 0, -0.18, 0);
part(arm, G.box, trim, 0.13, 0.035, 0.14, 0, -0.33, 0, { glow: true });
part(arm, G.box, skin || 0xf2c79a, 0.09, 0.08, 0.09, 0, -0.41, 0, { noOutline: true });
}
const head = pivot(body, 0, 1.05, 0);
part(head, G.sph, skin || 0xf2c79a, 0.34, 0.34, 0.34, 0, 0, 0);
part(head, G.box, 0x15121e, 0.36, 0.14, 0.36, 0, 0.12, -0.02);
part(head, G.box, trim, 0.32, 0.075, 0.06, 0, 0.01, 0.16, { glow: true, k: 0.45 });
let cape = null;
if (o.cape !== false) {
cape = pivot(body, 0, 0.88, -0.16);
part(cape, G.box, dark, 0.42, 0.62, 0.03, 0, -0.31, 0);
part(cape, G.box, trim, 0.42, 0.025, 0.035, 0, -0.61, 0, { glow: true });
}
g.userData = { body, legL, legR, armL, armR, head, cape };
return g;
}
const RCOL = { common: 0xb9b9b9, uncommon: 0x5fd35f, rare: 0x4aa8ff, mythic: 0xff7a1a, pet: 0xffd23f, quest: 0xc77dff };
function dressPlayer(e) {
const u = e.obj.userData;
if (e.gear) e.gear.forEach((g) => g.parent && g.parent.remove(g));
e.gear = [];
const eq = e.info.eq || {};
const head = eq.head && ITEMS[eq.head], hand = eq.hand && ITEMS[eq.hand], trinket = eq.trinket && ITEMS[eq.trinket];
if (head) {
const g = new THREE.Group();
const c = head.id === "crown-meh" ? 0xffd23f : head.id === "soggy-boot" ? 0x6b4527 : RCOL[head.rarity] || 0x888888;
if (head.id === "crown-meh") part(g, G.cyl6, c, 0.3, 0.14, 0.3, 0, 0.22, 0);
else if (head.id === "questionable-hat") { part(g, G.cyl6, 0x222222, 0.26, 0.3, 0.26, 0, 0.3, 0); part(g, G.cyl6, 0x222222, 0.42, 0.03, 0.42, 0, 0.16, 0); part(g, G.cyl6, "#ff3ec8", 0.27, 0.04, 0.27, 0, 0.2, 0, { glow: true }); }
else part(g, G.cone6, c, 0.4, 0.3, 0.4, 0, 0.27, 0);
u.head.add(g);
e.gear.push(g);
}
// The hand slot is a glowing blade (fists get a faint energy knuckle).
const g = new THREE.Group();
if (hand) {
const c = "#" + new THREE.Color(RCOL[hand.rarity] || 0x8a6238).getHexString();
part(g, G.box, 0x222230, 0.05, 0.12, 0.05, 0, -0.44, 0.06);
part(g, G.box, c, 0.045, 0.62, 0.02, 0, -0.44, 0.38, { glow: true, k: 0.5 });
g.children[g.children.length - 1].rotation.x = Math.PI / 2;
} else part(g, G.box, "#2ee6ff", 0.1, 0.05, 0.1, 0, -0.43, 0.04, { glow: true, op: 0.7 });
u.armR.add(g);
e.gear.push(g);
if (trinket) { const t = new THREE.Group(); part(t, G.sph, RCOL[trinket.rarity] || 0xffd23f, 0.1, 0.1, 0.1, 0, 0.72, 0.16, { glow: true }); u.body.add(t); e.gear.push(t); }
e.mats = null;
// the goose
if (e.info.pet && !e.pet) {
const p = new THREE.Group();
part(p, G.sph, 0xffffff, 0.3, 0.24, 0.42, 0, 0.2, 0);
part(p, G.cyl6, 0xffffff, 0.07, 0.3, 0.07, 0, 0.42, 0.14);
part(p, G.sph, 0xffffff, 0.13, 0.12, 0.15, 0, 0.58, 0.17);
rot(part(p, G.cone4, 0xff9a1a, 0.06, 0.12, 0.06, 0, 0.58, 0.28, { noOutline: true }), "x", Math.PI / 2);
part(p, G.box, "#ff3ec8", 0.16, 0.035, 0.05, 0, 0.61, 0.24, { glow: true });
blobShadow(p, 0.2);
scene.add(p);
e.pet = p;
e.petPos = new THREE.Vector3(e.pos.x, 0, e.pos.z);
}
}
function makeMonster(type) {
const def = LOOT.monsters[type] || {};
const g = new THREE.Group();
const body = new THREE.Group();
g.add(body);
blobShadow(g, 0.4);
const col = def.color || "#8fd14f";
if (def.shape === "duck") {
// a robo-duck with a visor
part(body, G.sph, col, 0.55, 0.45, 0.7, 0, 0.32, 0);
part(body, G.sph, col, 0.34, 0.34, 0.34, 0, 0.72, 0.22);
part(body, G.box, 0xff8c1a, 0.2, 0.06, 0.2, 0, 0.68, 0.42);
part(body, G.box, "#ff3ec8", 0.3, 0.07, 0.06, 0, 0.8, 0.36, { glow: true, k: 0.4 });
part(body, G.box, 0x333344, 0.04, 0.3, 0.04, 0.1, 0.98, 0.2, { noOutline: true });
part(body, G.sph, "#ff3ec8", 0.07, 0.07, 0.07, 0.1, 1.14, 0.2, { glow: true });
rot(part(body, G.box, 0xffffff, 0.2, 0.26, 0.02, 0.34, 0.85, 0), "z", 0.2);
} else if (def.shape === "creep") {
// a cable vine with a product roadmap
part(body, G.ico, col, 0.8, 0.6, 0.8, 0, 0.3, 0);
part(body, G.ico, "#2f6a4a", 0.55, 0.5, 0.55, 0.05, 0.75, 0.05);
part(body, G.ico, "#3f8a5a", 0.3, 0.32, 0.3, 0, 1.08, 0);
for (let i = 0; i < 4; i++) {
rot(part(body, G.cone4, "#1f3a2f", 0.1, 0.6, 0.1, Math.cos(i * 1.57) * 0.42, 0.55, Math.sin(i * 1.57) * 0.42), "z", Math.cos(i * 1.57) * -0.6);
part(body, G.sph, "#3dff8a", 0.08, 0.08, 0.08, Math.cos(i * 1.57) * 0.6, 0.82, Math.sin(i * 1.57) * 0.6, { glow: true });
}
part(body, G.sph, 0xffe36e, 0.12, 0.12, 0.06, -0.1, 0.8, 0.3, { glow: true });
part(body, G.sph, 0xffe36e, 0.12, 0.12, 0.06, 0.12, 0.8, 0.3, { glow: true });
} else {
// a prompt gremlin: hooded goblin hacker with a glowing laptop
part(body, G.box, 0x2a2438, 0.44, 0.42, 0.36, 0, 0.3, 0);
part(body, G.box, col, 0.4, 0.34, 0.34, 0, 0.7, 0.02);
part(body, G.box, 0x2a2438, 0.48, 0.24, 0.42, 0, 0.84, -0.03);
rot(part(body, G.cone4, col, 0.12, 0.34, 0.1, -0.3, 0.86, 0), "z", 1.0);
rot(part(body, G.cone4, col, 0.12, 0.34, 0.1, 0.3, 0.86, 0), "z", -1.0);
part(body, G.sph, 0xff3030, 0.1, 0.07, 0.05, -0.09, 0.72, 0.19, { glow: true, k: 0.3 });
part(body, G.sph, 0xff3030, 0.1, 0.07, 0.05, 0.09, 0.72, 0.19, { glow: true, k: 0.3 });
rot(part(body, G.box, 0x1a1a24, 0.34, 0.03, 0.22, 0, 0.42, 0.3), "x", -0.3);
rot(part(body, G.box, "#2ee6ff", 0.3, 0.2, 0.02, 0, 0.52, 0.22, { glow: true, k: 0.3 }), "x", 0.4);
}
g.userData.body = body;
return g;
}
function makeNpc(n) {
let g, pickH = 1.6, pickW = 0.8;
if (n.look === "ghost") {
// a flickering hologram
g = new THREE.Group();
const body = new THREE.Group();
g.add(body);
const col = n.color || "#9ff3ff";
const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(col).multiplyScalar(0.75), transparent: true, opacity: 0.45, depthWrite: false });
part(body, G.sph, 0, 0.6, 0.6, 0.6, 0, 1.05, 0, { mat, noOutline: true });
rot(part(body, G.cone6, 0, 0.6, 0.8, 0.6, 0, 0.6, 0, { mat, noOutline: true }), "x", Math.PI);
part(body, G.sph, 0x111111, 0.1, 0.16, 0.05, -0.11, 1.1, 0.27, { noOutline: true });
part(body, G.sph, 0x111111, 0.1, 0.16, 0.05, 0.11, 1.1, 0.27, { noOutline: true });
part(body, G.sph, 0x111111, 0.12, 0.08, 0.05, 0, 0.93, 0.28, { noOutline: true });
if (n.id === "ghost-pin") part(body, G.box, 0xd0d0d0, 0.14, 0.14, 0.05, 0.16, 0.75, 0.28);
if (n.id === "ghost-tay") part(body, G.sph, 0xff7ab6, 0.16, 0.12, 0.12, 0.2, 1.38, 0, { glow: true });
if (n.id === "ghost-neeva") part(body, G.box, 0x3ddc4a, 0.3, 0.03, 0.05, 0, 0.78, 0.28, { glow: true });
const base = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.42, 0.08, 16), glowMat(col, 0.8, 0.3));
base.position.y = 0.04;
g.add(base);
const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.35, 1.6, 16, 1, true), glowMat(col, 0.05, 0));
beam.position.y = 0.85;
g.add(beam);
body.userData.mat = mat;
g.userData.body = body;
dyn.ghosts.push(g);
} else if (n.look === "herald") {
g = makeHuman(new THREE.Color(n.color || "#7b4dff"), 0xf2c79a, { trim: "#ffd23f" });
const h = g.userData.head, b = g.userData.body;
part(h, G.cone6, 0x2a1660, 0.5, 0.6, 0.5, 0, 0.4, 0);
part(h, G.cyl6, "#ffd23f", 0.46, 0.04, 0.46, 0, 0.16, 0, { glow: true });
part(h, G.box, 0xeeeeee, 0.24, 0.2, 0.06, 0, -0.17, 0.15);
part(b, G.box, "#2ee6ff", 0.2, 0.14, 0.03, 0.3, 0.6, 0.15, { glow: true, k: 0.3 });
} else if (n.look === "golem") {
g = new THREE.Group();
const body = new THREE.Group();
g.add(body);
blobShadow(g, 0.7);
const c = n.color || "#ff7a1a";
part(body, G.box, 0x3a3640, 0.4, 0.6, 0.4, -0.25, 0.3, 0);
part(body, G.box, 0x3a3640, 0.4, 0.6, 0.4, 0.25, 0.3, 0);
part(body, G.box, 0x4a4450, 1.1, 0.9, 0.7, 0, 1.05, 0);
part(body, G.box, 0x4a4450, 0.55, 0.45, 0.5, 0, 1.75, 0.05);
part(body, G.box, c, 0.4, 0.08, 0.05, 0, 1.78, 0.31, { glow: true, k: 0.3 });
part(body, G.box, c, 0.5, 0.5, 0.05, 0, 1.05, 0.36, { glow: true, k: 0.2 });
for (const s of [-1, 1]) {
part(body, G.box, 0x4a4450, 0.35, 0.85, 0.4, s * 0.75, 0.95, 0);
part(body, G.box, c, 0.36, 0.05, 0.41, s * 0.75, 0.7, 0, { glow: true });
}
g.userData.body = body;
g.userData.light = new THREE.PointLight(new THREE.Color(c), 1.2, 5);
g.userData.light.position.set(0, 1.4, 0.8);
g.add(g.userData.light);
pickH = 2.2; pickW = 1.4;
} else if (n.look === "bigduck") {
g = new THREE.Group();
const body = new THREE.Group();
g.add(body);
blobShadow(g, 0.9);
const c = n.color || "#ffd84a";
part(body, G.sph, c, 1.2, 1.0, 1.5, 0, 0.7, 0);
part(body, G.sph, c, 0.75, 0.75, 0.75, 0, 1.55, 0.5);
part(body, G.box, 0xff8c1a, 0.45, 0.12, 0.45, 0, 1.48, 0.95);
part(body, G.box, "#ff3ec8", 0.7, 0.14, 0.1, 0, 1.68, 0.8, { glow: true, k: 0.4 });
part(body, G.cyl6, 0x222230, 0.85, 0.06, 0.06, 0, 1.95, 0.5);
part(body, G.sph, "#2ee6ff", 0.16, 0.16, 0.16, -0.42, 1.6, 0.5, { glow: true });
part(body, G.sph, "#2ee6ff", 0.16, 0.16, 0.16, 0.42, 1.6, 0.5, { glow: true });
g.userData.body = body;
pickH = 2.2; pickW = 1.6;
} else if (n.look === "lich") {
g = new THREE.Group();
const body = new THREE.Group();
g.add(body);
blobShadow(g, 0.5);
const c = n.color || "#b44dff";
rot(part(body, G.cone6, 0x1a1428, 0.8, 1.4, 0.8, 0, 0.9, 0), "x", 0);
part(body, G.box, 0x22202e, 0.6, 0.5, 0.4, 0, 1.5, 0);
part(body, G.box, 0xeeeeee, 0.16, 0.36, 0.02, 0, 1.52, 0.205, { noOutline: true });
part(body, G.box, c, 0.06, 0.3, 0.02, 0, 1.5, 0.215, { glow: true, k: 0.3 });
part(body, G.sph, 0xe8e0d0, 0.42, 0.46, 0.42, 0, 2.02, 0);
part(body, G.sph, c, 0.09, 0.09, 0.05, -0.09, 2.05, 0.19, { glow: true, k: 0.5 });
part(body, G.sph, c, 0.09, 0.09, 0.05, 0.09, 2.05, 0.19, { glow: true, k: 0.5 });
part(body, G.cyl6, 0x111111, 0.42, 0.25, 0.42, 0, 2.3, 0);
const orbit = new THREE.Group();
for (let i = 0; i < 3; i++) {
const ch = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.35), glowMat(c, 0.55, 0.3));
ch.material.side = THREE.DoubleSide;
ch.position.set(Math.cos(i * 2.1) * 0.9, 1.9, Math.sin(i * 2.1) * 0.9);
ch.lookAt(0, 1.9, 0);
orbit.add(ch);
}
body.add(orbit);
body.userData.orbit = orbit;
g.userData.body = body;
g.userData.light = new THREE.PointLight(new THREE.Color(c), 1.2, 5);
g.userData.light.position.set(0, 2, 0.8);
g.add(g.userData.light);
dyn.floaters.push(g);
pickH = 2.5;
} else {
// Grubbins: goblin fence in a trench coat with neon goggles
g = makeHuman(new THREE.Color(n.color || "#5a4a3a"), 0x8fc46a, { trim: "#3dffb4" });
const h = g.userData.head;
rot(part(h, G.cone4, 0x8fc46a, 0.08, 0.26, 0.08, -0.22, 0.04, 0), "z", 1.2);
rot(part(h, G.cone4, 0x8fc46a, 0.08, 0.26, 0.08, 0.22, 0.04, 0), "z", -1.2);
part(h, G.sph, 0x7aa85a, 0.12, 0.12, 0.18, 0, -0.02, 0.2);
part(h, G.cyl6, 0x3a2a1a, 0.44, 0.06, 0.44, 0, 0.18, 0);
part(h, G.cyl6, 0x3a2a1a, 0.26, 0.2, 0.26, 0, 0.28, 0);
}
g.position.set(n.x + 0.5, groundY(n.x, n.y), n.y + 0.5);
g.rotation.y = 0;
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
const obj = makeHuman(hashColor(info.name || "?", 0.5, 0.3), 0xf2c79a, { trim: hashColor((info.name || "?") + "~", 1, 0.6) });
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
cam.dist = Math.max(6, Math.min(30, pinch.dist * (pinch.d / Math.max(20, d))));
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
cam.dist = Math.max(6, Math.min(30, cam.dist * (1 + Math.sign(e.deltaY) * 0.1)));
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
const g = ray.intersectObject(groundMesh, false)[0];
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
function entMats(e) {
if (!e.mats) {
e.mats = [];
e.obj.traverse((m) => { if (m.material && m.material.emissive && m.material !== OUTLINE) e.mats.push(m.material); });
}
return e.mats;
}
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
const k = Math.min(1, (real - e.dying) / 600);
e.obj.rotation.z = k * 1.4;
e.obj.scale.setScalar(1 - k * 0.6);
if (k >= 1) e.obj.visible = false;
continue;
}
stepEnt(e, now, t, real);
}
for (const e of npcs.values()) animEnt(e, t, real, false);
for (const g of dyn.ghosts) {
const b = g.userData.body;
b.position.y = Math.sin(t * 2 + g.position.x) * 0.12 + 0.1;
if (b.userData.mat) b.userData.mat.opacity = Math.random() < 0.03 ? 0.15 : 0.42 + Math.sin(t * 7 + g.position.z) * 0.05;
}
for (const g of dyn.floaters) { const b = g.userData.body; b.position.y = 0.25 + Math.sin(t * 1.6) * 0.15; if (b.userData.orbit) b.userData.orbit.rotation.y = t * 0.8; }
for (const f of dyn.fires) {
f.scale.set(1 + Math.sin(t * 13) * 0.08, 1 + Math.sin(t * 9) * 0.15, 1 + Math.cos(t * 11) * 0.08);
f.rotation.y = t;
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
if (waterMat) waterMat.color.setHSL(0.48, 0.85, 0.3 + Math.sin(t * 0.8) * 0.025);
if (marker && marker.visible && real - marker.userData.t > 900) marker.visible = false;
stepRain(dt);
stepSparks(dt);
stepFx(real);
// camera: follow me, or frame the duel
const me = players.get(myId);
let tx = me ? me.pos.x : cam.x, tz = me ? me.pos.z : cam.z;
if (battle && battle.foe && me) { tx = (me.pos.x + battle.foe.obj.position.x) / 2; tz = (me.pos.z + battle.foe.obj.position.z) / 2; }
cam.x += (tx - cam.x) * Math.min(1, dt * 6);
cam.z += (tz - cam.z) * Math.min(1, dt * 6);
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
for (const e of players.values()) {
place(e.tag, e.pos, 1.7);
if (e.bubble) { if (real > e.bubbleUntil) { e.bubble.remove(); e.bubble = null; } else place(e.bubble, e.pos, 2.2); }
if (e.hpbar) { if (real > e.hpUntil) { e.hpbar.remove(); e.hpbar = null; } else place(e.hpbar, e.pos, 1.85); }
}
for (const e of mons.values()) {
if (e.hpbar) { if (real > e.hpUntil || e.dead) { e.hpbar.remove(); e.hpbar = null; } else place(e.hpbar, e.pos, 1.45); }
}
for (const e of npcs.values()) {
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
e.pet.lookAt(e.pos.x, e.pet.position.y, e.pos.z);
}
}
// Poses: walk cycle, idle sway, wind-up then swing, knockback, dodge, flash.
function animEnt(e, t, real, moving) {
const u = e.obj.userData;
const body = u.body;
if (!body) return;
const w = moving ? Math.sin(t * 13) : 0;
body.position.set(0, moving ? Math.abs(Math.sin(t * 13)) * 0.07 : Math.sin(t * 2.2) * 0.012, 0);
body.rotation.set(0, 0, 0);
if (u.legL) {
u.legL.rotation.x = w * 0.7;
u.legR.rotation.x = -w * 0.7;
u.armL.rotation.set(-w * 0.6, 0, 0);
u.armR.rotation.set(w * 0.6, 0, 0);
if (u.cape) u.cape.rotation.x = 0.12 + (moving ? 0.35 + Math.sin(t * 9) * 0.1 : Math.sin(t * 1.7) * 0.05);
if (e.info && e.info.anim === "fish") { u.armR.rotation.x = -1.1 + Math.sin(t * 3) * 0.1; u.armL.rotation.x = -1.0; }
else if (e.info && e.info.anim === "cook") { u.armR.rotation.x = -0.9 + Math.sin(t * 6) * 0.2; u.armL.rotation.x = -0.9; }
}
// attack: 110ms wind-up, 140ms swing, 200ms recover
if (e.lunge) {
const a = real - e.lunge;
if (a < 450) {
let lean = 0, fwd = 0, arm = 0;
if (a < 110) { const k = a / 110; arm = 1.2 * k; lean = -0.25 * k; fwd = -0.08 * k; }
else if (a < 250) { const k = (a - 110) / 140; arm = 1.2 - 3.0 * k; lean = -0.25 + 0.6 * k; fwd = -0.08 + 0.48 * k; }
else { const k = (a - 250) / 200; arm = -1.8 * (1 - k); lean = 0.35 * (1 - k); fwd = 0.4 * (1 - k); }
body.rotation.x = lean;
body.position.z = fwd * (e.lungeScale || 1);
if (u.armR) { u.armR.rotation.x = arm; u.armR.rotation.z = -0.3; }
} else e.lunge = 0;
}
// knockback: a quick shove that springs back
if (e.kb) {
const a = (real - e.kbAt) / 260;
if (a < 1) {
const k = Math.sin(a * Math.PI) * (1 - a * 0.3);
const local = e.kb.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -e.obj.rotation.y);
body.position.x += local.x * k;
body.position.z += local.z * k;
body.rotation.x -= 0.3 * k;
} else e.kb = null;
}
// dodge: a sidestep with a lean
if (e.dodgeAt) {
const a = (real - e.dodgeAt) / 380;
if (a < 1) { const k = Math.sin(a * Math.PI); body.position.x += k * 0.55; body.rotation.z = -k * 0.45; }
else e.dodgeAt = 0;
}
if (e.flashAt) {
const a = (real - e.flashAt) / 160;
const k = a < 1 ? 1 - a : 0;
for (const m of entMats(e)) m.emissive.setHex(e.flashCol).multiplyScalar(k * 0.9);
if (!k) e.flashAt = 0;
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
if (e) { e.hp = 0; setMonDead(e, true); spawnSparks(new THREE.Vector3(e.pos.x, e.pos.y + 0.5, e.pos.z), "#ffd23f", 30, 3.5, 3); }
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
