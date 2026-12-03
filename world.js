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

// ---------- three.js scene ----------
const canvas = $("#w-canvas");
let renderer, scene, camera, groundMesh, waterMat, clock;
const pickables = [];
const cam = { yaw: Math.PI * 0.25, pitch: 0.9, dist: 15, x: 0, z: 0 };
const gradTex = (() => {
const t = new THREE.DataTexture(new Uint8Array([105, 105, 105, 255, 175, 175, 175, 255, 230, 230, 230, 255]), 3, 1, THREE.RGBAFormat);
t.minFilter = t.magFilter = THREE.NearestFilter;
t.needsUpdate = true;
return t;
})();
const toon = (color, extra) => new THREE.MeshToonMaterial(Object.assign({ color, gradientMap: gradTex }, extra || {}));
const OUTLINE = new THREE.MeshBasicMaterial({ color: 0x111111, side: THREE.BackSide });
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
// static world is a handful of draw calls (phones like that).
class Merger {
constructor() { this.pos = []; this.col = []; this.opos = []; }
add(geo, m, color, outline, olScale) {
const g = geo.index ? geo.toNonIndexed() : geo.clone();
const c = new THREE.Color(color);
const jitter = 0.92 + rnd() * 0.12;
const p = g.attributes.position;
const v = new THREE.Vector3();
for (let i = 0; i < p.count; i++) {
v.fromBufferAttribute(p, i).applyMatrix4(m);
this.pos.push(v.x, v.y, v.z);
this.col.push(c.r * jitter, c.g * jitter, c.b * jitter);
}
if (outline !== false) {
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
out.add(new THREE.Mesh(g, new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: gradTex })));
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
cone6: new THREE.ConeGeometry(0.5, 1, 6),
cone4: new THREE.ConeGeometry(0.5, 1, 4),
ico: new THREE.IcosahedronGeometry(0.5, 0),
dodec: new THREE.DodecahedronGeometry(0.5, 0),
sph: new THREE.SphereGeometry(0.5, 8, 6),
};

function initScene() {
renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fd3f0);
scene.fog = new THREE.Fog(0x9fd3f0, 30, 70);
camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
scene.add(new THREE.HemisphereLight(0xfffbe8, 0x5a6a3a, 0.55));
const sun = new THREE.DirectionalLight(0xffffff, 0.6);
sun.position.set(-20, 40, 12);
scene.add(sun);
clock = new THREE.Clock();
buildWorld();
resize();
window.addEventListener("resize", resize);
}
function resize() {
const w = window.innerWidth, h = window.innerHeight;
renderer.setSize(w, h, false);
camera.aspect = w / h;
camera.updateProjectionMatrix();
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
cornerH[y][x] = water ? -0.32 : s / n + (rnd() - 0.5) * 0.06;
}
}
const pos = [], col = [];
for (let y = 0; y < H; y++) {
for (let x = 0; x < W; x++) {
const l = legend(x, y);
const c = new THREE.Color(l.water ? "#2b6aa8" : l.color);
const j = 0.94 + rnd() * 0.1 + ((x + y) % 2 ? 0.02 : -0.02);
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
groundMesh = new THREE.Mesh(gg, new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: gradTex }));
scene.add(groundMesh);
// A big skirt so the edge of the world isn't a void.
const skirt = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshBasicMaterial({ color: 0x4f8a3a }));
skirt.rotation.x = -Math.PI / 2;
skirt.position.set(W / 2, -0.4, H / 2);
scene.add(skirt);
// Water surface.
const wp = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (legend(x, y).water) wp.push(x, -0.12, y, x, -0.12, y + 1, x + 1, -0.12, y, x + 1, -0.12, y, x, -0.12, y + 1, x + 1, -0.12, y + 1);
const wg = new THREE.BufferGeometry();
wg.setAttribute("position", new THREE.Float32BufferAttribute(wp, 3));
wg.computeVertexNormals();
waterMat = new THREE.MeshBasicMaterial({ color: 0x4aa3e8, transparent: true, opacity: 0.82 });
scene.add(new THREE.Mesh(wg, waterMat));

const mg = new Merger();
const tufts = new Merger();
for (let y = 0; y < H; y++) {
for (let x = 0; x < W; x++) {
const c = tileAt(x, y);
const l = MAP.legend[c] || {};
const cx = x + 0.5, cz = y + 0.5;
const h0 = cornerH[y][x];
if (l.tree) {
const s = 0.85 + rnd() * 0.4, r = rnd() * 6;
mg.add(G.cyl6, M4(cx, h0 + 0.35 * s, cz, r, 0.22 * s, 0.7 * s, 0.22 * s), "#6b4527");
if (rnd() < 0.55) {
mg.add(G.cone6, M4(cx, h0 + 1.0 * s, cz, r, 1.1 * s, 1.0 * s, 1.1 * s), "#3f8a3a");
mg.add(G.cone6, M4(cx, h0 + 1.55 * s, cz, r, 0.8 * s, 0.85 * s, 0.8 * s), "#4fa047");
} else {
mg.add(G.ico, M4(cx, h0 + 1.15 * s, cz, r, 1.15 * s, 1.0 * s, 1.15 * s), x < 18 && y < 17 ? "#6c7a4a" : "#5aa83e");
}
} else if (l.rock) {
const s = 0.6 + rnd() * 0.3;
mg.add(G.dodec, M4(cx, h0 + 0.2, cz, rnd() * 6, s, s * 0.7, s), "#8d8d96");
} else if (l.tomb) {
mg.add(G.box, M4(cx, h0 + 0.35, cz, (rnd() - 0.5) * 0.3, 0.55, 0.7, 0.16), "#9c9ca8");
mg.add(G.cyl6, new THREE.Matrix4().compose(new THREE.Vector3(cx, h0 + 0.7, cz), new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0)), new THREE.Vector3(0.55, 0.16, 0.55)), "#9c9ca8");
mg.add(G.box, M4(cx, h0 + 0.02, cz + 0.45, 0, 0.6, 0.06, 0.8), "#6a5a3a", false);
} else if (l.fence) {
mg.add(G.box, M4(cx, h0 + 0.35, cz, 0, 0.14, 0.7, 0.14), "#7a5230");
for (const [dx, dy] of [[1, 0], [0, 1]]) {
if (MAP.legend[tileAt(x + dx, y + dy)] && MAP.legend[tileAt(x + dx, y + dy)].fence) {
for (const hh of [0.25, 0.52]) mg.add(G.box, M4(cx + dx * 0.5, h0 + hh, cz + dy * 0.5, 0, dx ? 1 : 0.07, 0.07, dy ? 1 : 0.07), "#8a6238");
}
}
} else if (l.wall) {
mg.add(G.box, M4(cx, 0.7, cz, 0, 1, 1.4, 1), "#e9dcc0");
mg.add(G.box, M4(cx, 1.45, cz, 0, 1.04, 0.14, 1.04), "#7a4f2c");
} else if (c === "b") {
mg.add(G.box, M4(cx, 0.12, cz, 0, 1.0, 0.1, 1.0), "#a7774a");
mg.add(G.box, M4(cx, 0.35, cz - 0.45, 0, 1, 0.08, 0.08), "#7a5230");
mg.add(G.box, M4(cx, 0.35, cz + 0.45, 0, 1, 0.08, 0.08), "#7a5230");
} else if (c === "," && rnd() < 0.7) {
for (let i = 0; i < 2; i++) tufts.add(G.cone4, M4(x + 0.2 + rnd() * 0.6, h0 + 0.12, y + 0.2 + rnd() * 0.6, rnd() * 3, 0.14, 0.28, 0.14), "#6f9a2e", false);
} else if (c === "." && rnd() < 0.05) {
tufts.add(G.sph, M4(x + 0.3 + rnd() * 0.4, h0 + 0.06, y + 0.3 + rnd() * 0.4, 0, 0.12), ["#ffd23f", "#ff7ab6", "#ffffff"][Math.floor(rnd() * 3)], false);
}
}
}
for (const o of MAP.objects) buildObject(mg, o);
scene.add(mg.build());
scene.add(tufts.build());
}

const dyn = { fires: [], ripples: [], ghosts: [] };
function pickBox(o, w, h, d, kind) {
const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ visible: false }));
m.position.set(o.x + 0.5, h / 2, o.y + 0.5);
m.userData = { kind: kind || "obj", id: o.id, o };
scene.add(m);
pickables.push(m);
return m;
}
const FACE = { n: Math.PI, s: 0, e: Math.PI / 2, w: -Math.PI / 2 };
function buildObject(mg, o) {
const cx = o.x + 0.5, cz = o.y + 0.5;
if (o.type === "bank") {
mg.add(G.box, M4(cx, 0.25, cz, 0.3, 0.8, 0.5, 0.55), "#7a4a22");
mg.add(G.box, M4(cx, 0.56, cz, 0.3, 0.84, 0.14, 0.58), "#8a5a2a");
mg.add(G.box, M4(cx, 0.4, cz, 0.3, 0.86, 0.5, 0.1), "#ffd23f", false);
mg.add(G.box, M4(cx, 0.4, cz, 0.3, 0.12, 0.5, 0.6), "#ffd23f", false);
pickBox(o, 1, 1, 1);
} else if (o.type === "fire") {
for (let i = 0; i < 3; i++) mg.add(G.cyl6, new THREE.Matrix4().compose(new THREE.Vector3(cx, 0.1, cz), new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, i * 1.05)), new THREE.Vector3(0.14, 0.8, 0.14)), "#5a3418");
for (let i = 0; i < 8; i++) mg.add(G.dodec, M4(cx + Math.cos(i * 0.785) * 0.42, 0.06, cz + Math.sin(i * 0.785) * 0.42, 0, 0.18), "#77777f", false);
const flame = new THREE.Group();
const f1 = new THREE.Mesh(G.cone6, new THREE.MeshBasicMaterial({ color: 0xff7a1a }));
f1.scale.set(0.5, 0.8, 0.5);
f1.position.y = 0.45;
const f2 = new THREE.Mesh(G.cone6, new THREE.MeshBasicMaterial({ color: 0xffe36e }));
f2.scale.set(0.28, 0.5, 0.28);
f2.position.y = 0.38;
flame.add(f1, f2);
flame.position.set(cx, 0, cz);
scene.add(flame);
dyn.fires.push(flame);
const light = new THREE.PointLight(0xff9a3c, 0.8, 6);
light.position.set(cx, 1, cz);
scene.add(light);
pickBox(o, 1, 1, 1);
} else if (o.type === "stall") {
mg.add(G.box, M4(cx, 0.4, cz, 0, 0.9, 0.08, 0.7), "#8a5a34");
for (const [dx, dz] of [[-0.4, -0.3], [0.4, -0.3], [-0.4, 0.3], [0.4, 0.3]]) mg.add(G.box, M4(cx + dx, 0.6, cz + dz, 0, 0.06, 1.2, 0.06), "#6b4527");
mg.add(G.cone4, M4(cx, 1.35, cz, Math.PI / 4, 1.5, 0.5, 1.2), "#c1121f");
mg.add(G.box, M4(cx - 0.2, 0.52, cz, 0.4, 0.2, 0.16, 0.2), "#ffd23f", false);
mg.add(G.sph, M4(cx + 0.2, 0.52, cz + 0.1, 0, 0.18), "#9b5de5", false);
pickBox(o, 1, 1.4, 1);
} else if (o.type === "lever") {
mg.add(G.box, M4(cx, 0.15, cz, 0, 0.4, 0.3, 0.3), "#555560");
const m = new THREE.Matrix4().compose(new THREE.Vector3(cx + 0.12, 0.45, cz), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -0.5)), new THREE.Vector3(0.06, 0.6, 0.06));
mg.add(G.cyl6, m, "#333");
mg.add(G.sph, M4(cx + 0.27, 0.72, cz, 0, 0.16), "#e8413c");
mg.add(G.box, M4(cx, 0.55, cz - 0.3, 0, 0.5, 0.25, 0.04), "#ffd23f");
pickBox(o, 0.8, 1, 0.8);
} else if (o.type === "sign") {
mg.add(G.box, M4(cx, 0.6, cz, 0, 0.1, 1.2, 0.1), "#6b4527");
mg.add(G.box, M4(cx, 1.0, cz, 0.3, 0.9, 0.3, 0.06), "#c9a36b");
pickBox(o, 0.8, 1.4, 0.8);
} else if (o.type === "fish") {
const g = new THREE.Group();
for (let i = 0; i < 2; i++) {
const r = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.27, 16), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
r.rotation.x = -Math.PI / 2;
r.userData.phase = i * 0.5;
g.add(r);
}
g.position.set(cx, -0.08, cz);
scene.add(g);
dyn.ripples.push(g);
pickBox(o, 1, 0.5, 1).position.y = 0;
} else if (o.type === "billboard") {
const ry = FACE[o.face || "s"] || 0;
const g = new THREE.Group();
const post = toon(0x6b4527);
for (const dx of [-0.55, 0.55]) {
const p = new THREE.Mesh(G.box, post);
p.scale.set(0.1, 1.9, 0.1);
p.position.set(dx, 0.95, 0);
g.add(p);
}
const frame = new THREE.Mesh(G.box, toon(0x2b1f14));
frame.scale.set(1.22, 1.22, 0.08);
frame.position.set(0, 1.35, 0);
g.add(frame);
const ol = new THREE.Mesh(G.box, OUTLINE);
ol.scale.set(1.3, 1.3, 0.12);
ol.position.copy(frame.position);
g.add(ol);
const roof = new THREE.Mesh(G.cone4, toon(0x8a3a2a));
roof.scale.set(1.6, 0.35, 0.45);
roof.rotation.y = Math.PI / 4;
roof.position.set(0, 2.1, 0);
g.add(roof);
const pic = new THREE.Mesh(new THREE.PlaneGeometry(1.08, 1.08), new THREE.MeshBasicMaterial({ color: 0xece0c0 }));
pic.position.set(0, 1.35, 0.045);
g.add(pic);
loadSvgTexture(o.img, (tex) => { pic.material = new THREE.MeshBasicMaterial({ map: tex }); });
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
const mat = opts && opts.mat ? opts.mat : toon(color);
const m = new THREE.Mesh(geo, mat);
m.scale.set(sx, sy, sz);
m.position.set(x, y, z);
group.add(m);
if (!(opts && opts.noOutline)) {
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
const s = new THREE.Mesh(new THREE.CircleGeometry(r || 0.35, 12), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.25, depthWrite: false }));
s.rotation.x = -Math.PI / 2;
s.position.y = 0.03;
group.add(s);
}
function makeHuman(color, skin) {
const g = new THREE.Group();
const body = new THREE.Group();
g.add(body);
blobShadow(g);
part(body, G.box, 0x3a3a4a, 0.14, 0.38, 0.14, -0.1, 0.19, 0);
part(body, G.box, 0x3a3a4a, 0.14, 0.38, 0.14, 0.1, 0.19, 0);
part(body, G.box, color, 0.42, 0.45, 0.26, 0, 0.6, 0);
part(body, G.box, color, 0.11, 0.4, 0.11, -0.28, 0.62, 0);
part(body, G.box, color, 0.11, 0.4, 0.11, 0.28, 0.62, 0);
part(body, G.sph, skin || 0xf2c79a, 0.36, 0.36, 0.36, 0, 1.02, 0);
part(body, G.box, 0x111111, 0.05, 0.07, 0.02, -0.07, 1.04, 0.17, { noOutline: true });
part(body, G.box, 0x111111, 0.05, 0.07, 0.02, 0.07, 1.04, 0.17, { noOutline: true });
g.userData.body = body;
return g;
}
const RCOL = { common: 0xb9b9b9, uncommon: 0x5fd35f, rare: 0x4aa8ff, mythic: 0xff7a1a, pet: 0xffd23f, quest: 0xc77dff };
function dressPlayer(e) {
const body = e.obj.userData.body;
if (e.gear) { body.remove(e.gear); }
const gear = new THREE.Group();
const eq = e.info.eq || {};
const head = eq.head && ITEMS[eq.head], hand = eq.hand && ITEMS[eq.hand], trinket = eq.trinket && ITEMS[eq.trinket];
if (head) {
const c = head.id === "crown-meh" ? 0xffd23f : head.id === "soggy-boot" ? 0x6b4527 : RCOL[head.rarity] || 0x888888;
if (head.id === "crown-meh") part(gear, G.cyl6, c, 0.3, 0.14, 0.3, 0, 1.25, 0);
else if (head.id === "questionable-hat") { part(gear, G.cyl6, 0x222222, 0.26, 0.3, 0.26, 0, 1.33, 0); part(gear, G.cyl6, 0x222222, 0.42, 0.03, 0.42, 0, 1.19, 0); }
else part(gear, G.cone6, c, 0.4, 0.3, 0.4, 0, 1.3, 0);
}
if (hand) part(gear, G.box, RCOL[hand.rarity] || 0x8a6238, 0.06, 0.6, 0.06, 0.34, 0.6, 0.18);
if (trinket) part(gear, G.sph, RCOL[trinket.rarity] || 0xffd23f, 0.1, 0.1, 0.1, 0, 0.72, 0.15, { noOutline: true });
body.add(gear);
e.gear = gear;
// the goose
if (e.info.pet && !e.pet) {
const p = new THREE.Group();
part(p, G.sph, 0xffffff, 0.3, 0.24, 0.42, 0, 0.2, 0);
part(p, G.cyl6, 0xffffff, 0.07, 0.3, 0.07, 0, 0.42, 0.14);
part(p, G.sph, 0xffffff, 0.13, 0.12, 0.15, 0, 0.58, 0.17);
rot(part(p, G.cone4, 0xff9a1a, 0.06, 0.12, 0.06, 0, 0.58, 0.28, { noOutline: true }), "x", Math.PI / 2);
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
part(body, G.sph, col, 0.55, 0.45, 0.7, 0, 0.32, 0);
part(body, G.sph, col, 0.34, 0.34, 0.34, 0, 0.72, 0.22);
part(body, G.box, 0xff8c1a, 0.2, 0.06, 0.2, 0, 0.68, 0.42);
part(body, G.sph, 0xffffff, 0.1, 0.1, 0.06, -0.09, 0.78, 0.36, { noOutline: true });
part(body, G.sph, 0x111111, 0.05, 0.05, 0.04, -0.09, 0.78, 0.39, { noOutline: true });
part(body, G.sph, 0xffffff, 0.1, 0.1, 0.06, 0.09, 0.78, 0.36, { noOutline: true });
part(body, G.sph, 0x111111, 0.05, 0.05, 0.04, 0.12, 0.8, 0.39, { noOutline: true });
rot(part(body, G.box, 0xffffff, 0.2, 0.26, 0.02, 0.34, 0.85, 0, { noOutline: false }), "z", 0.2);
} else if (def.shape === "creep") {
part(body, G.ico, col, 0.8, 0.6, 0.8, 0, 0.3, 0);
part(body, G.ico, "#6fb86f", 0.55, 0.5, 0.55, 0.05, 0.75, 0.05);
part(body, G.ico, "#8fd18f", 0.3, 0.32, 0.3, 0, 1.08, 0);
for (let i = 0; i < 4; i++) rot(part(body, G.cone4, "#3f7a3f", 0.12, 0.6, 0.12, Math.cos(i * 1.57) * 0.42, 0.55, Math.sin(i * 1.57) * 0.42), "z", Math.cos(i * 1.57) * -0.6);
part(body, G.sph, 0xffe36e, 0.12, 0.12, 0.06, -0.1, 0.8, 0.3, { noOutline: true });
part(body, G.sph, 0xffe36e, 0.12, 0.12, 0.06, 0.12, 0.8, 0.3, { noOutline: true });
part(body, G.sph, 0xff7ab6, 0.14, 0.14, 0.14, 0.12, 1.25, 0, { noOutline: true });
} else {
part(body, G.box, col, 0.42, 0.42, 0.36, 0, 0.3, 0);
part(body, G.box, col, 0.42, 0.36, 0.36, 0, 0.7, 0);
rot(part(body, G.cone4, col, 0.14, 0.34, 0.1, -0.28, 0.92, 0), "z", 0.7);
rot(part(body, G.cone4, col, 0.14, 0.34, 0.1, 0.28, 0.92, 0), "z", -0.7);
part(body, G.sph, 0xff3030, 0.1, 0.1, 0.05, -0.09, 0.74, 0.18, { noOutline: true });
part(body, G.sph, 0xff3030, 0.1, 0.1, 0.05, 0.09, 0.74, 0.18, { noOutline: true });
part(body, G.box, 0xffffff, 0.2, 0.04, 0.02, 0, 0.6, 0.19, { noOutline: true });
}
g.userData.body = body;
return g;
}
function makeNpc(n) {
let g;
if (n.look === "ghost") {
g = new THREE.Group();
const body = new THREE.Group();
g.add(body);
blobShadow(g, 0.3);
const mat = new THREE.MeshToonMaterial({ color: n.color || "#ffffff", gradientMap: gradTex, transparent: true, opacity: 0.8 });
part(body, G.sph, 0, 0.6, 0.6, 0.6, 0, 1.05, 0, { mat });
rot(part(body, G.cone6, 0, 0.6, 0.8, 0.6, 0, 0.6, 0, { mat }), "x", Math.PI);
part(body, G.sph, 0x111111, 0.1, 0.16, 0.05, -0.11, 1.1, 0.27, { noOutline: true });
part(body, G.sph, 0x111111, 0.1, 0.16, 0.05, 0.11, 1.1, 0.27, { noOutline: true });
part(body, G.sph, 0x111111, 0.12, 0.08, 0.05, 0, 0.93, 0.28, { noOutline: true });
if (n.id === "ghost-pin") part(body, G.box, 0xd0d0d0, 0.14, 0.14, 0.05, 0.16, 0.75, 0.28);
if (n.id === "ghost-tay") part(body, G.sph, 0xff7ab6, 0.16, 0.12, 0.12, 0.2, 1.38, 0);
if (n.id === "ghost-neeva") part(body, G.box, 0x3ddc4a, 0.3, 0.03, 0.05, 0, 0.78, 0.28, { noOutline: true });
g.userData.body = body;
dyn.ghosts.push(g);
} else if (n.look === "herald") {
g = makeHuman(new THREE.Color(n.color || "#7b4dff"));
const b = g.userData.body;
part(b, G.cone6, 0x4b2a9e, 0.5, 0.6, 0.5, 0, 1.45, 0);
part(b, G.cone6, n.color || 0x7b4dff, 0.6, 0.55, 0.5, 0, 0.35, 0);
part(b, G.sph, 0xffd23f, 0.16, 0.16, 0.16, 0.34, 0.95, 0.14);
} else {
g = makeHuman(new THREE.Color(n.color || "#c9822b"), 0x8fc46a);
const b = g.userData.body;
rot(part(b, G.cone4, 0x8fc46a, 0.08, 0.26, 0.08, -0.22, 1.08, 0), "z", 1.2);
rot(part(b, G.cone4, 0x8fc46a, 0.08, 0.26, 0.08, 0.22, 1.08, 0), "z", -1.2);
part(b, G.sph, 0x7aa85a, 0.12, 0.12, 0.18, 0, 1.0, 0.2);
part(b, G.cyl6, 0x3a2a1a, 0.36, 0.08, 0.36, 0, 1.2, 0);
part(b, G.cyl6, 0x3a2a1a, 0.22, 0.2, 0.22, 0, 1.3, 0);
}
g.position.set(n.x + 0.5, groundY(n.x, n.y), n.y + 0.5);
g.rotation.y = 0;
scene.add(g);
const pb = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.6, 0.8), new THREE.MeshBasicMaterial({ visible: false }));
pb.position.y = 0.8;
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
e.t0 = performance.now();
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
const obj = makeHuman(hashColor(info.name || "?"), 0xf2c79a);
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
const tag = el("div", "w-tag npc", n.name);
labels.appendChild(tag);
npcs.set(n.id, { n, obj, tag, pos: obj.position.clone() });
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
if (e.key === "Escape") { closeDlg(); closeWin(); closeMenu(); }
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
if (u.kind === "npc") return `Talk-to <em>${esc(u.o.name)}</em>`;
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
function clickAt(cx, cy, alt) {
if (!connected) return;
const hit = pickAt(cx, cy);
if (!hit) return;
if (hit.thing) {
const u = hit.thing;
if (u.kind === "mon") { const m = mons.get(u.id); send({ t: "act", k: "mon", id: u.id }); if (m) showMarker(m.tx, m.ty, true); if (alt && m) game(m.def.examine || m.def.name); return; }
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
}

// ---------- the frame loop ----------
function frame() {
requestAnimationFrame(frame);
const now = performance.now();
const dt = Math.min(0.05, clock.getDelta());
const t = clock.elapsedTime;
if (keys.has("ArrowLeft")) cam.yaw += 1.8 * dt;
if (keys.has("ArrowRight")) cam.yaw -= 1.8 * dt;
if (keys.has("ArrowUp")) cam.pitch = Math.min(1.35, cam.pitch + dt);
if (keys.has("ArrowDown")) cam.pitch = Math.max(0.45, cam.pitch - dt);
for (const e of players.values()) stepEnt(e, now, t);
for (const e of mons.values()) {
if (e.dying) {
const k = Math.min(1, (now - e.dying) / 600);
e.obj.rotation.z = k * 1.4;
e.obj.scale.setScalar(1 - k * 0.6);
if (k >= 1) e.obj.visible = false;
continue;
}
stepEnt(e, now, t);
}
for (const g of dyn.ghosts) g.userData.body.position.y = Math.sin(t * 2 + g.position.x) * 0.12 + 0.1;
for (const f of dyn.fires) { f.scale.set(1 + Math.sin(t * 13) * 0.08, 1 + Math.sin(t * 9) * 0.15, 1 + Math.cos(t * 11) * 0.08); f.rotation.y = t; }
for (const r of dyn.ripples) r.children.forEach((c) => { const k = ((t * 0.7 + c.userData.phase) % 1); c.scale.setScalar(0.6 + k * 1.6); c.material.opacity = 0.9 * (1 - k); });
if (waterMat) waterMat.color.setHSL(0.57, 0.65, 0.58 + Math.sin(t * 0.8) * 0.03);
if (marker && marker.visible && now - marker.userData.t > 900) marker.visible = false;
// Camera follows me.
const me = players.get(myId);
if (me) { cam.x += (me.pos.x - cam.x) * Math.min(1, dt * 8); cam.z += (me.pos.z - cam.z) * Math.min(1, dt * 8); }
const cy = Math.cos(cam.pitch) * cam.dist;
camera.position.set(cam.x + Math.sin(cam.yaw) * cy, Math.sin(cam.pitch) * cam.dist + 0.5, cam.z + Math.cos(cam.yaw) * cy);
camera.lookAt(cam.x, 0.6, cam.z);
renderer.render(scene, camera);
// Labels.
for (const e of players.values()) {
place(e.tag, e.pos, 1.55);
if (e.bubble) { if (now > e.bubbleUntil) { e.bubble.remove(); e.bubble = null; } else place(e.bubble, e.pos, 2.05); }
if (e.hpbar) { if (now > e.hpUntil) { e.hpbar.remove(); e.hpbar = null; } else place(e.hpbar, e.pos, 1.7); }
}
for (const e of mons.values()) {
if (e.hpbar) { if (now > e.hpUntil || e.dead) { e.hpbar.remove(); e.hpbar = null; } else place(e.hpbar, e.pos, 1.45); }
}
for (const e of npcs.values()) {
place(e.tag, e.obj.position, 1.75);
if (e.bubble) { if (now > e.bubbleUntil) { e.bubble.remove(); e.bubble = null; } else place(e.bubble, e.obj.position, 2.2); }
}
$("#w-compass").style.transform = `rotate(${cam.yaw}rad)`;
drawMini();
if (hoverPt && now - lastHover > 80) {
lastHover = now;
const hit = pickAt(hoverPt.x, hoverPt.y);
const h = $("#w-hover");
const text = hit && hit.thing ? describe(hit.thing) : hit && hit.tile ? "Walk here" : "";
h.hidden = !text;
if (text) { h.innerHTML = text; h.style.left = hoverPt.x + 16 + "px"; h.style.top = hoverPt.y + 14 + "px"; }
}
}
function stepEnt(e, now, t) {
const k = e.t0 ? Math.min(1, (now - e.t0) / tickMs) : 1;
e.pos.lerpVectors(e.from, e.to, k);
e.obj.position.copy(e.pos);
const moving = k < 1 && e.from.distanceToSquared(e.to) > 0.001;
const body = e.obj.userData.body;
if (body) {
body.position.y = moving ? Math.abs(Math.sin(t * 14)) * 0.08 : 0;
if (e.lunge && now - e.lunge < 300) body.position.z = Math.sin(((now - e.lunge) / 300) * Math.PI) * 0.3;
else body.position.z = 0;
if (e.info && e.info.anim === "fish") body.rotation.x = Math.sin(t * 3) * 0.08 - 0.1;
else if (e.info && e.info.anim === "cook") body.rotation.x = 0.2;
else body.rotation.x = 0;
}
if (e.pet) {
const off = new THREE.Vector3(-Math.sin(e.obj.rotation.y) * 0.8, 0, -Math.cos(e.obj.rotation.y) * 0.8);
const target = e.pos.clone().add(off);
e.petPos.lerp(target, 0.06);
e.pet.position.copy(e.petPos);
e.pet.position.y = e.pos.y + Math.abs(Math.sin(t * 8)) * 0.04;
e.pet.lookAt(e.pos.x, e.pet.position.y, e.pos.z);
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
c.fillStyle = l.water ? "#2f7fd0" : l.tree ? "#2f6a2a" : l.wall ? "#e9dcc0" : l.tomb ? "#999" : l.fence ? "#6b4527" : l.rock ? "#777" : l.color;
c.fillRect(x * MS, y * MS, MS, MS);
}
for (const o of MAP.objects) {
c.fillStyle = o.type === "fish" ? "#9ff3ea" : o.type === "billboard" ? "#ffb703" : "#ff7ab6";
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
for (const e of npcs.values()) dot(e.obj.position.x, e.obj.position.z, "#ffe36e", 1.8);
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
$("#w-chat").classList.remove("min");
for (const p of log.children) p.classList.toggle("hidden", chatFilter !== "all" && !matchFilter(p.dataset.k));
log.scrollTop = log.scrollHeight;
}));
$("#w-chat-min").addEventListener("click", () => $("#w-chat").classList.toggle("min"));
const game = (t) => addLog("game", esc(t));
let narrTimer = 0;
function narrate(text) {
addLog("herald", `<b>Herald:</b> ${esc(text)}`);
const n = $("#w-narr");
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
$("#w-orb-num").textContent = hero.hp;
$("#w-orb-fill").style.height = Math.max(0, Math.min(100, (hero.hp / hero.max) * 100)) + "%";
$("#w-orb").classList.toggle("low", hero.hp <= hero.max * 0.3);
$("#w-orb").title = `Hitpoints ${hero.hp} / ${hero.max}`;
$("#w-renown-lvl").textContent = hero.renown.lvl;
$("#w-gold").textContent = `${hero.gold} gold`;
renderInv();
renderEquip();
renderSkills();
renderLedger();
renderQuests();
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
activeTab = activeTab === name ? null : name;
document.querySelectorAll("#w-tabs button").forEach((b) => { b.classList.toggle("on", b.dataset.tab === activeTab); if (b.dataset.tab === activeTab) b.classList.remove("ping"); });
document.querySelectorAll(".w-pane-body").forEach((p) => { p.hidden = p.dataset.pane !== activeTab; });
$("#w-pane").hidden = !activeTab;
}
document.querySelectorAll("#w-tabs button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
function pingTab(name) { if (activeTab !== name) { const b = document.querySelector(`#w-tabs button[data-tab="${name}"]`); if (b) b.classList.add("ping"); } }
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
const b = el("button", o.id === "accept" || o.id === "turnin" ? "quest" : "", o.label);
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
clearEntities();
for (const p of m.players) addPlayer(p);
for (const [id, type, x, y, hp, max, dead] of m.mons) addMon(id, type, x, y, hp, max, dead);
hero = m.hero;
const me = players.get(myId);
if (me) { cam.x = me.pos.x; cam.z = me.pos.z; }
renderHud();
$("#w-start").hidden = true;
updateOnline();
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
if (prev && prev.gold !== hero.gold && Math.abs(hero.gold - prev.gold) > 0) pingTab("inv");
const me = players.get(myId);
if (me) { me.hp = hero.hp; me.max = hero.max; }
return;
}
case "msg":
if (m.k === "herald") narrate(m.text);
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
if (attacker) {
attacker.lunge = performance.now();
if (target) attacker.obj.rotation.y = Math.atan2(target.pos.x - attacker.pos.x, target.pos.z - attacker.pos.z);
}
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
} else if (m.on === "p" && m.id === myId) {
const name = attacker ? attacker.def.name : "Something";
addLog("roll", `🛡️ ${esc(name)}: d20 ${r.d} +${r.b} = ${r.tot} vs your AC ${r.vs}: ${m.miss ? "miss" : `hits you for ${m.dmg}`}`);
}
return;
}
case "die": { const e = mons.get(m.id); if (e) { e.hp = 0; setMonDead(e, true); } return; }
case "sfx": burst(m.x, m.y, m.text, m.kind); return;
case "xp": xpDrop(m.s, m.n); return;
case "roll": {
addLog("roll", `${m.ok ? "✔" : "✘"} ${esc(m.text)}`);
floaty(players.get(myId), m.text.replace(/ vs .*/, "").replace("d20 ", "d20 "), m.ok ? "ok" : "no");
return;
}
case "got": {
const it = ITEMS[m.id];
pingTab("inv");
if (it && m.first) { showToast(`New Ledger entry: ${it.icon} ${it.name}`); pingTab("ledger"); }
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
case "shop": openShop(m); return;
case "bank": openBank(m.items); return;
case "closewin": closeWin(); return;
case "zone":
$("#w-zone").textContent = m.name;
if (m.intro) narrate(m.intro);
return;
case "dead":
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
if (window.matchMedia("(min-width: 761px)").matches) setTab("inv");
}
boot();
})();
