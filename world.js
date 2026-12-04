// Octane (world.html, formerly the Herald's world): a small live 3D world. The server (the
// WorldRoom Durable Object at /api/world/ws) decides everything; this page
// draws the map from data/world-map.json, the items from data/world-loot.json,
// and animates whatever the server says happened.
(() => {
"use strict";
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// The game's name lives here (and as WORLD_GAME in worker.js); the static
// <title> and meta tags in world.html carry it for crawlers.
const GAME_NAME = "Octane";
const SKILLS = [["hustle", "Hustle", "💸"], ["salvage", "Salvage", "🔧"], ["fishing", "Fishing", "🎣"], ["cooking", "Cooking", "🍳"], ["fighting", "Fighting", "⚔️"], ["badideas", "Bad Ideas", "💡"]];
const SLOTS = [["head", "Head"], ["hand", "Hand"], ["trinket", "Trinket"], ["lint", "Pocket Lint"]];
const MODS = [["atk", "Attack"], ["dmg", "Damage"], ["def", "Defense"], ["fish", "Fishing"], ["cook", "Cooking"], ["luck", "Luck"]];

let MAP = null, LOOT = null, ITEMS = {};
let ws = null, myId = 0, hero = null, tickMs = 600, xpTable = [0, 0], online = 0;
let account = null, freshAcct = false, saveQuit = false, wantClose = false, retry = 0, connected = false;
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

// ---------- graphics: HD-2D (pixel sprites in a lit, hazy 3D diorama) ----------
// HQ renders near native resolution with tilt-shift depth of field, bloom,
// height/edge fog and a colour grade; LQ renders at about 0.3 MP with no post
// effects (no DOF, no bloom) and upscales pixelated. CRT is an optional retro
// filter on top of HQ (scanlines, RGB split, palette dither).
const QKEY = "herald-world-q", CRTKEY = "herald-world-crt";
let quality = store.get(QKEY) || "hi";
let qManual = !!store.get(QKEY);
let crtOn = store.get(CRTKEY) === "1";

// ---------- three.js scene ----------
const canvas = $("#w-canvas");
let skyMesh = null;
let renderer, scene, camera, groundMesh, waterTex, clock, moon, composer = null, bloomPass = null, gradePass = null, envTex = null;
const pickables = [];
const cam = { yaw: Math.PI * 0.25, pitch: 0.78, dist: 15, x: 0, z: 0 };
// ?dbg exposes a few handles for testing the scene from the console.
if (params.has("dbg")) window.__w = { cam, get info() { return Object.assign({ q: quality }, renderer.info.render, { geo: renderer.info.memory.geometries, tex: renderer.info.memory.textures }); }, get scene() { return scene; }, setQ: (q) => setQuality(q), get world() { return world; }, get hero() { return hero; }, set hero(h) { hero = h; }, get apply() { return applyWorldState; }, send: (m) => send(m), get grid() { return GRID; }, get players() { return players; }, get npcs() { return npcs; }, get snd() { return snd; }, get myId() { return myId; }, handle: (m) => handle(m) };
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
if (Number.isInteger(x) && Number.isInteger(y)) return terrainY(x + 0.5, y + 0.5);
return terrainY(x, y);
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
return new THREE.Mesh(g, sharpen(new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide })));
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

// The grade (HD-2D style): saturation and contrast, cool shadows and warm
// highlights (split toning), a soft oval vignette and fine film grain. The CRT
// option adds the old retro look back: RGB split, palette dither, scanlines.
const GRADE = {
uniforms: { tDiffuse: { value: null }, res: { value: new THREE.Vector2(640, 360) }, crt: { value: 0 }, time: { value: 0 } },
vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
fragmentShader: [
"uniform sampler2D tDiffuse; uniform vec2 res; uniform float crt; uniform float time; varying vec2 vUv;",
"float b2(vec2 a){ a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }",
"float b4(vec2 a){ return b2(0.5 * a) * 0.25 + b2(a); }",
"void main(){",
" vec2 px = 1.0 / res; vec3 col;",
" if (crt > 0.5) { col.r = texture2D(tDiffuse, vUv + vec2(px.x, 0.0)).r; col.g = texture2D(tDiffuse, vUv).g; col.b = texture2D(tDiffuse, vUv - vec2(px.x, 0.0)).b; }",
" else col = texture2D(tDiffuse, vUv).rgb;",
" float l = dot(col, vec3(0.299, 0.587, 0.114));",
" col = mix(vec3(l), col, 1.2);",
" col = (col - 0.5) * 1.07 + 0.5;",
" col += vec3(0.035, 0.015, 0.075) * (1.0 - smoothstep(0.0, 0.45, l));",
" col *= mix(vec3(1.0), vec3(1.07, 0.99, 0.9), smoothstep(0.4, 1.0, l));",
" vec2 d = (vUv - 0.5) * vec2(1.0, 1.2);",
" col *= mix(0.64, 1.0, smoothstep(0.8, 0.24, length(d)));",
" float g = fract(sin(dot(gl_FragCoord.xy + fract(time) * 97.0, vec2(12.9898, 78.233))) * 43758.5453);",
" col += (g - 0.5) * 0.028;",
" if (crt > 0.5) {",
"  col = floor(clamp(col, 0.0, 1.0) * 20.0 + b4(gl_FragCoord.xy)) / 20.0;",
"  col *= mod(floor(gl_FragCoord.y), 2.0) < 1.0 ? 0.8 : 1.04;",
" }",
" gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);",
"}",
].join("\n"),
};
// Tilt-shift depth of field: a separable 9-tap gaussian whose radius grows
// with screen distance from a focus band centred on your hero, so the play
// area stays sharp while the far city (top) and the near foreground (bottom)
// melt into bokeh: the HD-2D diorama look.
const TILT = {
uniforms: { tDiffuse: { value: null }, dir: { value: new THREE.Vector2(1, 0) }, res: { value: new THREE.Vector2(640, 360) }, focus: { value: 0.5 }, band: { value: 0.13 }, amt: { value: 2 } },
vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
fragmentShader: [
"uniform sampler2D tDiffuse; uniform vec2 dir; uniform vec2 res; uniform float focus; uniform float band; uniform float amt; varying vec2 vUv;",
"void main(){",
" float d = vUv.y - focus;",
" float k = smoothstep(band, band + 0.38, abs(d)) * amt * (d < 0.0 ? 0.75 : 1.0);",
" vec2 s = dir / res * k;",
" vec4 c = texture2D(tDiffuse, vUv) * 0.2270270270;",
" c += (texture2D(tDiffuse, vUv + s * 1.3846153846) + texture2D(tDiffuse, vUv - s * 1.3846153846)) * 0.3162162162;",
" c += (texture2D(tDiffuse, vUv + s * 3.2307692308) + texture2D(tDiffuse, vUv - s * 3.2307692308)) * 0.0702702703;",
" gl_FragColor = c;",
"}",
].join("\n"),
};
let tiltH = null, tiltV = null, SHARP = false;
// Height and edge fog, patched into every built-in material's fog chunk: a
// low haze that pools near the ground, and a fog that thickens the further a
// thing is outside the playable map, so the city fades out on purpose instead
// of ending at a cliff. Tall towers poke out of it.
function patchFog() {
const C = THREE.ShaderChunk, W = MAP.w.toFixed(1), H = MAP.h.toFixed(1);
if (C.fog_vertex.indexOf("vFogW") >= 0) return;
C.fog_pars_vertex = C.fog_pars_vertex.replace("varying float fogDepth;", "varying float fogDepth; varying vec3 vFogW;");
C.fog_vertex = C.fog_vertex.replace("fogDepth = - mvPosition.z;", "fogDepth = - mvPosition.z; vFogW = cameraPosition + (mvPosition.xyz * mat3(viewMatrix));");
C.fog_pars_fragment = C.fog_pars_fragment.replace("varying float fogDepth;", "varying float fogDepth; varying vec3 vFogW;");
C.fog_fragment = C.fog_fragment.replace("gl_FragColor.rgb = mix(", [
"vec2 eo = max(vec2(0.0), max(-vFogW.xz, vFogW.xz - vec2(" + W + ", " + H + ")));",
"float edgeF = (1.0 - exp(-length(eo) * 0.045)) * mix(0.94, 0.3, clamp(vFogW.y / 22.0, 0.0, 1.0));",
"float hzF = clamp(1.0 - (vFogW.y + 0.6) / 4.5, 0.0, 1.0) * (1.0 - exp(-fogDepth * 0.014)) * 0.75;",
"fogFactor = max(fogFactor, max(edgeF, hzF));",
"gl_FragColor.rgb = mix("].join("\n"));
}
// Crisp pixel-art sampling: textures are linearly filtered but sampled at
// texel centres except across a one-screen-pixel seam, so pixel sprites and
// pixel textures keep even, clean pixels at any zoom (no shimmering jaggies
// from uneven nearest-neighbour scaling). Needs WebGL2 (textureSize/fwidth).
const SHARP_FN = "vec2 sharpUv(vec2 uv, vec2 tsz){ vec2 p = uv * tsz; vec2 seam = floor(p + 0.5); vec2 fw = max(fwidth(p), vec2(1e-4)); p = seam + clamp((p - seam) / fw, -0.5, 0.5); return p / tsz; }";
function sharpen(mat, extraFrag) {
if (!SHARP || mat.userData.sharp) return mat;
mat.userData.sharp = true;
for (const t of [mat.map, mat.emissiveMap]) if (t) { t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; t.needsUpdate = true; }
mat.onBeforeCompile = (sh) => {
sh.fragmentShader = sh.fragmentShader.replace("void main() {", SHARP_FN + "\nvoid main() {")
.replace("#include <map_fragment>", THREE.ShaderChunk.map_fragment.replace("texture2D( map, vUv )", "texture2D( map, sharpUv(vUv, vec2(textureSize(map, 0))) )") + (extraFrag || ""))
.replace("#include <emissivemap_fragment>", THREE.ShaderChunk.emissivemap_fragment.replace("texture2D( emissiveMap, vUv )", "texture2D( emissiveMap, sharpUv(vUv, vec2(textureSize(emissiveMap, 0))) )"));
};
mat.customProgramCacheKey = () => "sharp:" + (extraFrag || "").length;
mat.needsUpdate = true;
return mat;
}
// Fine world-space grain on the ground (two grains per ground texel), so
// close-up asphalt reads as textured instead of flat.
const GRAIN_FRAG = "\n#ifdef USE_FOG\n{ float gr = fract(sin(dot(floor(vFogW.xz * 32.0), vec2(12.9898, 78.233))) * 43758.5453); diffuseColor.rgb *= 0.9 + 0.2 * gr; }\n#endif\n";
function initScene() {
renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
renderer.info.autoReset = false;
SHARP = !!renderer.capabilities.isWebGL2;
patchFog();
scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0718);
scene.fog = new THREE.FogExp2(0x34204e, 0.0105);
camera = new THREE.PerspectiveCamera(42, 1, 0.1, 700);
hemi = new THREE.HemisphereLight(0xd0bcff, 0x3a2850, 1.1);
scene.add(hemi);
moon = new THREE.DirectionalLight(0xbcd4ff, 0.75);
moon.position.set(-14, 30, 10);
scene.add(moon, moon.target);
clock = new THREE.Clock();
try { makeEnv(); } catch (e) { envTex = null; }
buildSky();
buildSkyline();
buildKatieSign();
buildWorld();
buildCity();
buildNeon();
safe("clutter", buildClutter);
safe("street", buildStreetFurniture);
safe("edges", buildEdges);
safe("dressing", flushBins);
safe("light", buildLightFx);
buildRain();
buildSparks();
window.addEventListener("resize", resize);
applyQuality();
}
function safe(name, fn) { try { fn(); } catch (e) { console.warn("Octane: skipped " + name, e); } }
function setupComposer() {
if (composer) return true;
if (!THREE.EffectComposer || !THREE.RenderPass || !THREE.UnrealBloomPass || !THREE.ShaderPass) return false;
try {
composer = new THREE.EffectComposer(renderer);
composer.addPass(new THREE.RenderPass(scene, camera));
tiltH = new THREE.ShaderPass(TILT);
tiltV = new THREE.ShaderPass(TILT);
tiltV.uniforms.dir.value.set(0, 1);
composer.addPass(tiltH);
composer.addPass(tiltV);
bloomPass = new THREE.UnrealBloomPass(new THREE.Vector2(256, 256), 0.8, 0.55, 0.74);
composer.addPass(bloomPass);
gradePass = new THREE.ShaderPass(GRADE);
composer.addPass(gradePass);
return true;
} catch (e) { composer = null; return false; }
}
function applyQuality() {
const hi = quality === "hi";
if (hi) setupComposer();

const b = $("#w-quality");
b.textContent = hi ? "HQ" : "LQ";
b.title = hi ? "Graphics: high (depth of field, bloom, grade). Tap for low." : "Graphics: low (no depth of field or bloom). Tap for high.";
$("#w-crt").classList.toggle("on", crtOn);
$("#w-crt").title = crtOn ? "Retro CRT filter on. Tap for the clean look." : "Retro CRT filter off. Tap for scanlines and dither.";
$("#w-crt").hidden = !hi;
if (dust) dust.visible = hi;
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
// Pixel budget: HQ is near native (capped so phones stay smooth), LQ is a
// chunky ~0.3 MP. CRT mode drops to the old ~360-line retro resolution.
function resize() {
const w = window.innerWidth, h = window.innerHeight;
const dpr = window.devicePixelRatio || 1;
const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
const budget = quality !== "hi" ? 0.3e6 : crtOn ? 0.2e6 : coarse ? 0.75e6 : 1.7e6;
const pr = Math.max(0.3, Math.min(dpr, Math.sqrt(budget / Math.max(1, w * h))));
renderer.setPixelRatio(pr);
renderer.setSize(w, h, false);
camera.aspect = w / h;
camera.updateProjectionMatrix();
if (composer) {
composer.setPixelRatio(pr);
composer.setSize(w, h);
const rw = Math.round(w * pr), rh = Math.round(h * pr);
gradePass.uniforms.res.value.set(rw, rh);
gradePass.uniforms.crt.value = crtOn ? 1 : 0;
for (const t of [tiltH, tiltV]) { t.uniforms.res.value.set(rw, rh); t.uniforms.amt.value = Math.max(1, rh / 340); }
}
}
const focusV = new THREE.Vector3();
function render() {
renderer.info.reset();
if (quality === "hi" && composer) {
const me = players.get(myId);
if (me) { focusV.set(me.pos.x, me.pos.y + 0.9, me.pos.z).project(camera); } else focusV.set(0, 0, 0);
const f = Math.max(0.2, Math.min(0.8, focusV.y * 0.5 + 0.5));
tiltH.uniforms.focus.value = tiltV.uniforms.focus.value = f;
// zoomed out (or a low, horizon-ward camera) = a narrower band: more diorama
const band = 0.17 - Math.min(0.07, Math.max(0, cam.dist - 15) * 0.004) - (cam.pitch < 0.6 ? 0.03 : 0);
tiltH.uniforms.band.value = tiltV.uniforms.band.value = band;
gradePass.uniforms.time.value = clock.elapsedTime;
composer.render();
} else renderer.render(scene, camera);
}

// A fake neon city for reflections on wet ground, puddles and the canal: a
// ring of lit towers and signs that rises high enough to show in puddles
// seen from the game's high camera.
function makeEnv() {
const c = newCanvas(512, 256);
const x = c.getContext("2d");
const gr = x.createLinearGradient(0, 0, 0, 256);
gr.addColorStop(0, "#0a0618");
gr.addColorStop(0.3, "#2a1450");
gr.addColorStop(0.5, "#6a2a8a");
gr.addColorStop(0.6, "#1a0d2e");
gr.addColorStop(1, "#05030c");
x.fillStyle = gr;
x.fillRect(0, 0, 512, 256);
let s = 7;
const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
for (let px = 0; px < 512;) {
const w = 10 + r() * 26, top = 40 + r() * 80;
x.fillStyle = "#140a24"; x.fillRect(px, top, w, 128 - top);
for (let wy = top + 3; wy < 126; wy += 5) for (let wx = px + 2; wx < px + w - 2; wx += 4) if (r() < 0.35) { x.fillStyle = ["#ffcf6b", "#22e8ff", "#ff2ec4", "#b8b0ff"][Math.floor(r() * 4)]; x.globalAlpha = 0.6 + r() * 0.4; x.fillRect(wx, wy, 2, 2); x.globalAlpha = 1; }
if (r() < 0.45) { x.fillStyle = NEON[Math.floor(r() * 4)]; x.fillRect(px + 1, top + 8 + r() * 30, w - 2, 4 + r() * 6); }
px += w + r() * 4;
}
x.globalAlpha = 1;
const t = new THREE.CanvasTexture(c);
t.mapping = THREE.EquirectangularReflectionMapping;
const pm = new THREE.PMREMGenerator(renderer);
envTex = pm.fromEquirectangular(t).texture;
pm.dispose();
t.dispose();
}
// The sky: fog colour at the horizon (so fogged ground meets it with no
// seam), a pink-violet band of city light pollution, then deep night above.
function buildSky() {
const g = new THREE.SphereGeometry(220, 24, 16);
const mat = new THREE.ShaderMaterial({
uniforms: { fogC: { value: new THREE.Color(0x34204e) }, glowC: { value: new THREE.Color(0x7a2a8a) }, topC: { value: new THREE.Color(0x05030c) } },
vertexShader: "varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
fragmentShader: "uniform vec3 fogC; uniform vec3 glowC; uniform vec3 topC; varying vec3 vP; void main(){ float y = vP.y; vec3 c = mix(fogC, glowC, smoothstep(0.0, 0.09, y) * 0.55); c = mix(c, topC, smoothstep(0.06, 0.55, y)); gl_FragColor = vec4(c, 1.0); }",
side: THREE.BackSide, depthWrite: false, fog: false,
});
const sky = new THREE.Mesh(g, mat);
sky.position.set(MAP.w / 2, 0, MAP.h / 2);
sky.scale.setScalar(1.3);
sky.renderOrder = -10;
scene.add(sky);
skyMesh = sky;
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
// A Hollywood-style sign on a dark ridge just past the west edge of the map,
// behind your garage: "I ♥ KATIE" in thin turquoise neon. Quiet on purpose.
function buildKatieSign() {
const cx = MAP.w / 2, cz = MAP.h / 2;
const hx = -15, hz = 40; // the ridge's middle, off the map
const out = Math.atan2(hz - cz, hx - cx), tx = -Math.sin(out), tz = Math.cos(out); // tangent along the ridge
const ridgeMat = new THREE.MeshBasicMaterial({ color: 0x150b26 });
[[-22, 9, 9], [-11, 11, 12], [0, 12, 14], [11, 11, 12], [22, 9, 10], [-32, 7, 7], [32, 8, 8]].forEach(([o, r, h]) => {
const c = new THREE.Mesh(new THREE.ConeGeometry(r, h, 9), ridgeMat);
c.position.set(hx + tx * o + Math.cos(out) * 4, h / 2 - 0.5, hz + tz * o + Math.sin(out) * 4);
c.rotation.y = o * 0.7;
scene.add(c);
});
// the letters, painted once: thin neon tubes, a soft glow, little scaffold legs
const W = 1024, H = 220, c = newCanvas(W, H), x = c.getContext("2d");
const tq = "#2ee6d6";
const draw = () => {
x.clearRect(0, 0, W, H);
x.strokeStyle = "rgba(120,140,170,.35)"; x.lineWidth = 2;
for (let lx = 80; lx < W - 60; lx += 46) { x.beginPath(); x.moveTo(lx, 150); x.lineTo(lx - 8, 214); x.moveTo(lx, 150); x.lineTo(lx + 8, 214); x.stroke(); }
x.font = "400 150px Bangers, Impact, sans-serif"; x.textAlign = "center"; x.textBaseline = "middle"; x.lineJoin = "round";
const heart = (hx2, hy, sz) => { x.beginPath(); x.moveTo(hx2, hy + sz * 0.35); x.bezierCurveTo(hx2 - sz * 0.9, hy - sz * 0.3, hx2 - sz * 0.45, hy - sz * 0.95, hx2, hy - sz * 0.45); x.bezierCurveTo(hx2 + sz * 0.45, hy - sz * 0.95, hx2 + sz * 0.9, hy - sz * 0.3, hx2, hy + sz * 0.35); x.closePath(); };
const paint = (blur, width, alpha) => {
x.save(); x.shadowColor = tq; x.shadowBlur = blur; x.strokeStyle = tq; x.globalAlpha = alpha; x.lineWidth = width;
x.strokeText("I", 140, 92); heart(300, 112, 120); x.stroke(); x.strokeText("KATIE", 660, 92);
x.restore();
};
paint(28, 9, 0.5); paint(10, 5, 0.9); paint(0, 2, 1);
x.save(); x.strokeStyle = "#e9fffd"; x.globalAlpha = 0.55; x.lineWidth = 1.2; x.strokeText("I", 140, 92); heart(300, 112, 120); x.stroke(); x.strokeText("KATIE", 660, 92); x.restore();
};
draw();
const tex = new THREE.CanvasTexture(c);
// repaint once the comic font has loaded
if (document.fonts) document.fonts.load("150px Bangers").then(() => { draw(); tex.needsUpdate = true; }).catch(() => {});
const sign = new THREE.Mesh(new THREE.PlaneGeometry(30, 30 * H / W), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.72, depthWrite: false, fog: false, side: THREE.DoubleSide }));
sign.position.set(-8, 3, 39);
sign.scale.setScalar(1.15);
sign.lookAt(cx, 2, cz);
sign.rotateX(-0.18); // leaning back into the hillside
sign.renderOrder = 2;
scene.add(sign);
// now and then one tube stutters, like real neon
setInterval(() => { sign.material.opacity = Math.random() < 0.04 ? 0.35 : 0.72; }, 140);
}
const hazeBands = [];
function buildSkyline() {
// a soft vertical gradient: dense at the base, clear at the top
const hc = newCanvas(4, 64), hx = hc.getContext("2d");
const gr = hx.createLinearGradient(0, 0, 0, 64);
gr.addColorStop(0, "rgba(255,255,255,0)"); gr.addColorStop(0.55, "rgba(255,255,255,.35)"); gr.addColorStop(1, "rgba(255,255,255,.95)");
hx.fillStyle = gr; hx.fillRect(0, 0, 4, 64);
const hazeTex = new THREE.CanvasTexture(hc);
let ro = -9;
[[230, 110, "#120a22", 0.08, 11], [180, 70, "#1a0f30", 0.12, 23], [135, 40, "#22143a", 0.16, 37]].forEach(([r, h, tint, dens, seed]) => {
const t = skylineTexture(seed, tint, dens);
t.repeat.set(4, 1);
const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 48, 1, true), new THREE.MeshBasicMaterial({ map: t, transparent: true, alphaTest: 0.5, side: THREE.BackSide, fog: false, depthWrite: false }));
m.position.set(MAP.w / 2, h / 2 - 1, MAP.h / 2);
m.renderOrder = ro++;
scene.add(m);
// a haze curtain just in front of each layer: aerial perspective, so each
// ring of city reads further away than the one in front of it
const hz = new THREE.Mesh(new THREE.CylinderGeometry(r - 6, r - 6, h * 0.8, 48, 1, true), new THREE.MeshBasicMaterial({ map: hazeTex, color: 0x34204e, transparent: true, side: THREE.BackSide, fog: false, depthWrite: false, opacity: 0.9 }));
hz.position.set(MAP.w / 2, h * 0.4 - 1, MAP.h / 2);
hz.renderOrder = ro++;
scene.add(hz);
hazeBands.push(hz);
});
}

// ---------- terrain ----------
// Heights come from MAP.hmap (0-9 steps). Water tiles sink to a canal bed
// below a single water plane, so banks slope down on their own.
const STEP_H = 0.3, WATER_Y = -0.42, BED_Y = -1.0, DECK_Y = 0.3;
let HC = null;
function tileH(x, y) {
x = Math.max(0, Math.min(MAP.w - 1, x));
y = Math.max(0, Math.min(MAP.h - 1, y));
const c = MAP.rows[y][x];
const l = MAP.legend[c] || {};
if (l.water || c === "b") return BED_Y;
if (!MAP.hmap) return l.h || 0;
return (+MAP.hmap[y][x] || 0) * STEP_H;
}
function buildHeights() {
const W = MAP.w, H = MAP.h, S = W + 1;
let hc = new Float32Array(S * (H + 1));
const wet = new Uint8Array(S * (H + 1));
for (let y = 0; y <= H; y++) for (let x = 0; x <= W; x++) {
let s = 0, w = 0;
for (const [dx, dy] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) { const h = tileH(x + dx, y + dy); s += h; if (h === BED_Y) w++; }
hc[y * S + x] = s / 4;
wet[y * S + x] = w;
}
// two soft passes on dry ground so hills read as hills, not steps
for (let pass = 0; pass < 2; pass++) {
const out = hc.slice();
for (let y = 1; y < H; y++) for (let x = 1; x < W; x++) {
const i = y * S + x;
if (wet[i]) continue;
out[i] = (hc[i] * 4 + hc[i - 1] + hc[i + 1] + hc[i - S] + hc[i + S]) / 8;
}
hc = out;
}
HC = hc;
}
function terrainY(x, z) {
if (!MAP) return 0;
const tx = Math.floor(x), tz = Math.floor(z);
if (tileAt(tx, tz) === "b") return DECK_Y;
if (!HC) return 0;
const W = MAP.w, S = W + 1;
const cx = Math.max(0, Math.min(W - 0.001, x)), cz = Math.max(0, Math.min(MAP.h - 0.001, z));
const x0 = Math.floor(cx), z0 = Math.floor(cz), fx = cx - x0, fz = cz - z0;
const a = HC[z0 * S + x0], b = HC[z0 * S + x0 + 1], c = HC[(z0 + 1) * S + x0], d = HC[(z0 + 1) * S + x0 + 1];
return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
}
function distAt(x, y) {
if (!MAP.dmap) return "m";
x = Math.max(0, Math.min(MAP.w - 1, Math.floor(x)));
y = Math.max(0, Math.min(MAP.h - 1, Math.floor(y)));
return MAP.dmap[y][x];
}
function vnoise(x, y) {
const x0 = Math.floor(x), y0 = Math.floor(y);
let fx = x - x0, fy = y - y0;
fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
const a = hash2(x0, y0), b = hash2(x0 + 1, y0), c = hash2(x0, y0 + 1), d = hash2(x0 + 1, y0 + 1);
return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}
function catmull(pts, steps) {
const P = [pts[0], ...pts, pts[pts.length - 1]], out = [];
for (let i = 1; i < P.length - 2; i++) {
const [p0, p1, p2, p3] = [P[i - 1], P[i], P[i + 1], P[i + 2]];
for (let s = 0; s < (steps || 8); s++) {
const t = s / (steps || 8), t2 = t * t, t3 = t2 * t;
out.push([0, 1].map((k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3)));
}
}
out.push(pts[pts.length - 1]);
return out;
}
// Each district: ground palette, fog, sky light, rain amount, minimap tint.
const DIST = {
m: { pal: [[64, 56, 86], [82, 72, 108], [44, 38, 60]], fog: 0x34204e, sky: 0xd0bcff, gnd: 0x3a2850, rain: 0.15, mini: "#5a4a7e", fence: "#ff3b5c" },
c: { pal: [[38, 56, 52], [54, 76, 66], [24, 34, 34]], fog: 0x173a34, sky: 0xb0ffd8, gnd: 0x1c3a30, rain: 0, mini: "#2f5a4c", fence: "#a6ff2e" },
s: { pal: [[52, 66, 64], [70, 86, 80], [32, 42, 42]], fog: 0x1a3c4a, sky: 0xb0ecff, gnd: 0x1c3440, rain: 1, mini: "#3a5a62", fence: "#22e8ff" },
y: { pal: [[82, 60, 42], [100, 74, 50], [56, 40, 30]], fog: 0x3e2618, sky: 0xd8b48c, gnd: 0x4a321e, rain: 0, mini: "#8a6440", fence: "#ffb020" },
w: { pal: [[102, 70, 46], [122, 86, 56], [76, 52, 36]], fog: 0x48301e, sky: 0xd8a87c, gnd: 0x4e301c, rain: 0, mini: "#a8703e", fence: "#ffb020" },
p: { pal: [[88, 80, 120], [106, 98, 142], [66, 60, 94]], fog: 0x2e1e56, sky: 0xc4b4f0, gnd: 0x2e2448, rain: 0, mini: "#8a7cc0", fence: "#b44dff" },
};
const DIRT = [[92, 76, 54], [112, 92, 66], [64, 52, 38]];
const BED = [[14, 46, 52], [18, 60, 64], [8, 30, 34]];
const ROADC = { street: ["#25222f", "#2f2b3c"], dirt: ["#5a4632", "#6a543c"], boardwalk: ["#4a3424", "#5e4430"], alley: ["#2a2530", "#332d3a"], bridge: ["#3a3e4c", "#4a4e5c"] };

const TP = 16;
// A rectangle drawn only as its blurred shadow: soft ambient occlusion.
function softRect(x, X, Y, w, h, blur, col) { x.save(); x.shadowColor = col; x.shadowBlur = blur; x.shadowOffsetX = 100000; x.fillStyle = "#000"; x.fillRect(X - 100000, Y, w, h); x.restore(); }
function blob(x, X, Y, r, rr, n) { x.beginPath(); for (let i = 0; i <= n; i++) { const a = (i / n) * Math.PI * 2, k = r * (0.7 + rr() * 0.5); x.lineTo(X + Math.cos(a) * k, Y + Math.sin(a) * k * 0.75); } x.closePath(); }
// Roughness (G) and metalness (B) per district: wet market asphalt, the
// flooded slums and the polished plaza marble catch neon; dust doesn't.
const RM = { m: [150, 30], c: [175, 15], s: [105, 45], y: [220, 8], w: [232, 5], p: [70, 70] };
function paintGround() {
const W = MAP.w, H = MAP.h, PW = W * TP, PH = H * TP, k12 = 12 / TP;
const c = newCanvas(PW, PH);
const x = c.getContext("2d");
const img = x.createImageData(PW, PH);
const d = img.data;
for (let py = 0; py < PH; py++) for (let px = 0; px < PW; px++) {
const th = BAYER[(py & 3) * 4 + (px & 3)] / 16;
const qx = px * k12, qy = py * k12;
const jx = (vnoise(qx * 0.045, qy * 0.045) - 0.5) * 2.2 + (th - 0.5) * 0.7;
const jy = (vnoise(qx * 0.045 + 40, qy * 0.045 + 17) - 0.5) * 2.2 + (BAYER[((py + 2) & 3) * 4 + ((px + 1) & 3)] / 16 - 0.5) * 0.7;
const sx = Math.max(0, Math.min(W - 1, Math.floor(px / TP + jx))), sy = Math.max(0, Math.min(H - 1, Math.floor(py / TP + jy)));
const ch = MAP.rows[sy][sx];
const lg = MAP.legend[ch] || {};
const tx = (px / TP) | 0, ty = (py / TP) | 0;
const tch = MAP.rows[ty][tx];
const realWet = (MAP.legend[tch] || {}).water || tch === "b";
const dd = distAt(sx, sy);
let pal = realWet ? BED : ch === "," ? DIRT : (DIST[dd] || DIST.m).pal;
if (lg.tree && !realWet && hash2(sx, sy * 3) < 0.5) pal = DIRT;
const n = vnoise(qx * 0.09, qy * 0.09) * 0.55 + hash2(px >> 1, py >> 1) * 0.45;
let col = n > 0.6 + (th - 0.5) * 0.25 ? pal[1] : n < 0.3 + (th - 0.5) * 0.2 ? pal[2] : pal[0];
const i = (py * PW + px) * 4;
let r = col[0], g = col[1], b = col[2];
const lx = px % TP, ly = py % TP, td = distAt(tx, ty);
if (!realWet && td === "p" && dd === "p") {
// plaza: big marble slabs with thin grout and a gold inlay every 4 tiles
if (lx === 0 || ly === 0) { r += 26; g += 24; b += 34; }
if ((tx % 4 === 0 && lx === 0) || (ty % 4 === 0 && ly === 0)) { r = 200; g = 160; b = 70; }
} else if (!realWet && tch === "+") {
if (lx === 0 || ly === 0) { r -= 14; g -= 12; b -= 14; }
} else if (!realWet && td === "s" && hash2(tx * 3, ty * 7) < 0.5 && (lx % 4 === 0)) { r -= 10; g -= 8; b -= 6; }
d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
}
x.putImageData(img, 0, 0);
// roughness / metalness map at 4 px per tile
const RP = 4, rc = newCanvas(W * RP, H * RP), rx = rc.getContext("2d");
for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
const l = legend(xx, y), v = RM[distAt(xx, y)] || RM.m;
rx.fillStyle = l.water ? "rgb(0,40,0)" : `rgb(0,${v[0]},${v[1]})`;
rx.fillRect(xx * RP, y * RP, RP, RP);
}
// soft ambient occlusion: buildings, landmarks, walls, junk piles
for (const b of [...(MAP.buildings || []), ...(MAP.landmarks || [])]) softRect(x, (b.x - 0.15) * TP, (b.y - 0.1) * TP, (b.w + 0.3) * TP, (b.h + 0.35) * TP, TP * 1.3, "rgba(6,3,12,.85)");
for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
const l = legend(xx, y);
if (l.wall) softRect(x, xx * TP, y * TP, TP, TP, TP * 0.7, "rgba(6,3,12,.55)");
else if ((l.tree || l.rock) && hash2(xx, y) < 0.7) { x.fillStyle = "rgba(6,3,12,.28)"; x.beginPath(); x.ellipse((xx + 0.5) * TP, (y + 0.55) * TP, TP * 0.55, TP * 0.4, 0, 0, 7); x.fill(); }
}
// roads: shadow, curb rim, gutter, asphalt, then markings
x.lineCap = "round";
x.lineJoin = "round";
const RS = TP / 12;
const roadMask = [];
for (const r of MAP.roads || []) {
const pts = catmull(r.pts, 10);
const path = (ctx, S) => { ctx.beginPath(); pts.forEach(([a, b], i) => (i ? ctx.lineTo(a * S, b * S) : ctx.moveTo(a * S, b * S))); };
const [c0] = ROADC[r.kind] || ROADC.street;
const paved = r.kind === "street" || r.kind === "alley";
// a path offset sideways from the centreline (lane lines, wheel ruts, rails)
const side = (off) => { const o = []; for (let i = 0; i < pts.length; i++) { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; o.push([pts[i][0] - ((b[1] - a[1]) / L) * off, pts[i][1] + ((b[0] - a[0]) / L) * off]); } return o; };
const sidePath = (ctx, S, off) => { const o = side(off); ctx.beginPath(); o.forEach(([a, b], i) => (i ? ctx.lineTo(a * S, b * S) : ctx.moveTo(a * S, b * S))); };
x.setLineDash([]);
path(x, TP); x.strokeStyle = "rgba(10,6,16,.5)"; x.lineWidth = (r.w + (paved ? 1.7 : 0.9)) * TP; x.stroke();
if (paved) {
// sidewalks: pale concrete slabs (a 1 px dash across a fat stroke draws the joints), then a lit curb and a dark gutter
const sw = r.kind === "street" ? 1.25 : 0.7;
path(x, TP); x.strokeStyle = "#4c4858"; x.lineWidth = (r.w + sw) * TP; x.stroke();
path(x, TP); x.strokeStyle = "#3a3646"; x.setLineDash([1.2, TP * 0.85]); x.stroke(); x.setLineDash([]);
path(x, TP); x.strokeStyle = "#8c879c"; x.lineWidth = (r.w + 0.24) * TP; x.stroke();
path(x, TP); x.strokeStyle = "#0f0c15"; x.lineWidth = (r.w + 0.1) * TP; x.stroke();
}
path(x, TP); x.strokeStyle = c0; x.lineWidth = r.w * TP; x.stroke();
roadMask.push({ path, w: r.w, paved });
if (paved) {
// worn wheel paths: smooth darker bands where the traffic goes
for (const lane of r.kind === "street" ? [-r.w * 0.3, -r.w * 0.14, r.w * 0.14, r.w * 0.3] : [-r.w * 0.18, r.w * 0.18]) { sidePath(x, TP, lane); x.strokeStyle = "rgba(6,4,10,.16)"; x.lineWidth = 0.32 * TP; x.stroke(); }
// tar seams and patch repairs
x.strokeStyle = "rgba(6,4,10,.5)"; x.lineWidth = 1;
for (let q = 1; q < pts.length - 1; q += 7) { const [ax, az] = pts[q]; x.beginPath(); x.moveTo((ax - r.w * 0.4) * TP, az * TP); for (let k = 1; k <= 5; k++) x.lineTo((ax - r.w * 0.4 + (r.w * 0.8 * k) / 5) * TP, (az + Math.sin(q * 3.1 + k * 1.7) * 0.18) * TP); x.stroke(); }
for (let q = 4; q < pts.length - 2; q += 11) { const [ax, az] = pts[q], [bx, bz] = pts[q + 1]; x.save(); x.translate((ax + (hash2(q, 7) - 0.5) * r.w * 0.5) * TP, az * TP); x.rotate(Math.atan2(bz - az, bx - ax)); x.fillStyle = hash2(q, 3) < 0.5 ? "rgba(255,255,255,.05)" : "rgba(0,0,0,.18)"; x.fillRect(-0.9 * TP, -0.45 * TP, 1.8 * TP, 0.9 * TP); x.restore(); }
if (r.kind === "street") {
// faded white edge lines, a warm dashed centre line and a thin neon reflector strip
for (const e of [-(r.w / 2 - 0.22), r.w / 2 - 0.22]) { sidePath(x, TP, e); x.strokeStyle = "rgba(220,216,230,.42)"; x.lineWidth = 1.2 * RS; x.stroke(); }
path(x, TP); x.strokeStyle = "rgba(255,206,92,.78)"; x.lineWidth = 1.6 * RS; x.setLineDash([TP * 1.1, TP * 0.9]); x.stroke(); x.setLineDash([]);
path(x, TP); x.strokeStyle = "rgba(34,232,255,.55)"; x.lineWidth = 0.6 * RS; x.setLineDash([1.5 * RS, TP * 2 - 1.5 * RS]); x.stroke(); x.setLineDash([]);
} else { path(x, TP); x.strokeStyle = "rgba(200,196,214,.22)"; x.lineWidth = 1 * RS; x.setLineDash([TP * 0.5, TP * 0.6]); x.stroke(); x.setLineDash([]); }
}
if (r.kind === "boardwalk") {
// planks: dark gaps across the deck, two rails along the sides
path(x, TP); x.strokeStyle = "#5e4430"; x.lineWidth = r.w * TP * 0.92; x.stroke();
path(x, TP); x.strokeStyle = "#2a1a10"; x.setLineDash([1.5, TP * 0.38]); x.stroke(); x.setLineDash([]);
for (const e of [-(r.w / 2 - 0.08), r.w / 2 - 0.08]) { sidePath(x, TP, e); x.strokeStyle = "#2a1a10"; x.lineWidth = 2.2 * RS; x.stroke(); sidePath(x, TP, e); x.strokeStyle = "#7a5a3c"; x.lineWidth = 1 * RS; x.stroke(); }
}
if (r.kind === "dirt") { for (const e of [-r.w * 0.2, r.w * 0.2]) { sidePath(x, TP, e); x.strokeStyle = "rgba(40,26,14,.45)"; x.lineWidth = 0.28 * TP; x.stroke(); } path(x, TP); x.strokeStyle = "rgba(140,110,70,.25)"; x.lineWidth = 0.18 * TP; x.stroke(); }
x.setLineDash([]);
// paved roads are a little smoother (wetter) than the ground around them
if (paved) { path(rx, RP); rx.strokeStyle = "rgba(0,110,40,.8)"; rx.lineWidth = r.w * RP; rx.stroke(); }
if (!paved) continue;
// crosswalks near both ends, manholes and storm drains along the way
let acc = 0;
for (let i = 1; i < pts.length; i++) {
const [ax, az] = pts[i - 1], [bx, bz] = pts[i], L = Math.hypot(bx - ax, bz - az) || 1;
const ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz, nz = ux;
acc += L;
const lab = tileAt(Math.floor(bx), Math.floor(bz));
if (lab === "~" || lab === "b") continue;
if ((i === 3 || i === pts.length - 4) && r.kind === "street") {
x.fillStyle = "rgba(226,222,240,.72)";
for (let k = -r.w / 2 + 0.25; k < r.w / 2 - 0.2; k += 0.42) {
const cx = bx + nx * k, cz = bz + nz * k;
x.save(); x.translate(cx * TP, cz * TP); x.rotate(Math.atan2(uz, ux)); x.fillRect(-0.5 * TP, -0.1 * TP, TP, 0.2 * TP); x.restore();
}
}
if (acc > 9) {
acc = 0;
const mx = (bx + nx * r.w * 0.22) * TP, mz = (bz + nz * r.w * 0.22) * TP;
x.fillStyle = "#121018"; x.beginPath(); x.arc(mx, mz, TP * 0.36, 0, 7); x.fill();
x.fillStyle = "#3a3646"; x.beginPath(); x.arc(mx, mz, TP * 0.3, 0, 7); x.fill();
x.strokeStyle = "#1c1824"; x.lineWidth = 1;
for (let q = -2; q <= 2; q++) { x.beginPath(); x.moveTo(mx - TP * 0.26, mz + q * 2.5 * RS); x.lineTo(mx + TP * 0.26, mz + q * 2.5 * RS); x.stroke(); }
const gx = (bx - nx * (r.w / 2 - 0.15)) * TP, gz = (bz - nz * (r.w / 2 - 0.15)) * TP;
x.save(); x.translate(gx, gz); x.rotate(Math.atan2(uz, ux)); x.fillStyle = "#0a080e"; x.fillRect(-TP * 0.35, -TP * 0.12, TP * 0.7, TP * 0.24); x.fillStyle = "#2e2a38"; for (let q = 0; q < 5; q++) x.fillRect(-TP * 0.3 + q * TP * 0.14, -TP * 0.1, 1, TP * 0.2); x.restore();
}
}
}
// asphalt aggregate: per-pixel grit on the paved roads only, so they read as tarmac, not paint
{
const mc = newCanvas(PW, PH), mx2 = mc.getContext("2d");
mx2.lineCap = "round"; mx2.lineJoin = "round"; mx2.strokeStyle = "#fff";
for (const m of roadMask) if (m.paved) { m.path(mx2, TP); mx2.lineWidth = m.w * TP; mx2.stroke(); }
const md = mx2.getImageData(0, 0, PW, PH).data, gi = x.getImageData(0, 0, PW, PH), gd = gi.data;
for (let i = 0, n = PW * PH; i < n; i++) {
if (md[i * 4 + 3] < 128) continue;
const px = i % PW, py = (i / PW) | 0, hh = hash2(px * 1.7, py * 2.3);
const v = hh < 0.04 ? 22 : hh > 0.97 ? -14 : (hh - 0.5) * 9;
gd[i * 4] = Math.max(0, Math.min(255, gd[i * 4] + v)); gd[i * 4 + 1] = Math.max(0, Math.min(255, gd[i * 4 + 1] + v)); gd[i * 4 + 2] = Math.max(0, Math.min(255, gd[i * 4 + 2] + v * 1.1));
}
x.putImageData(gi, 0, 0);
}
const rr = (() => { let s = 99; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
const free = (gx, gy) => { const l = legend(Math.floor(gx), Math.floor(gy)); return l.walk && !l.water && tileAt(Math.floor(gx), Math.floor(gy)) !== "b" && !inBuilding(gx, gy, 0.2); };
// puddles: dark, wet, mirror-smooth patches that pick up neon reflections
const pud = { m: 0.5, s: 0.9, c: 0.14, p: 0.1, y: 0.06, w: 0.02 };
for (let i = 0; i < 900; i++) {
const gx = 2 + rr() * (W - 4), gy = 2 + rr() * (H - 4), dd = distAt(gx, gy);
if (rr() > (pud[dd] || 0) || !free(gx, gy)) continue;
const onRoad = roadDist(gx, gy) < 0.2;
if (onRoad && rr() < 0.6) continue;
const R = (onRoad ? 0.25 + rr() * 0.4 : 0.35 + rr() * 0.8) * TP, s0 = rr() * 1e6;
let q = s0; const r2 = () => ((q = (q * 16807) % 2147483647) / 2147483647);
x.fillStyle = "rgba(10,8,18,.25)"; blob(x, gx * TP, gy * TP, R * 1.2, r2, 14); x.fill();
q = s0; x.fillStyle = "rgba(128,136,170,.9)"; blob(x, gx * TP, gy * TP, R, r2, 14); x.fill();
q = s0; rx.fillStyle = "rgb(0,14,215)"; blob(rx, gx * RP, gy * RP, (R / TP) * RP, r2, 14); rx.fill();
}
// district grime: graffiti tags, oil, cracks, tyre tracks, algae, sand
const TAGS = ["OCT", "GRUB$", "404", "LOL", "RIP", "H3RALD", "NOPE", "AI?", "BRB"];
for (let i = 0; i < 2600; i++) {
const gx = rr() * W, gy = rr() * H, dd = distAt(gx, gy);
const ch = tileAt(Math.floor(gx), Math.floor(gy));
if ((MAP.legend[ch] || {}).water || inBuilding(gx, gy, 0)) continue;
const X = gx * TP, Y = gy * TP, u = rr();
if (u < 0.22) { // hairline cracks everywhere (more in the dry districts)
if (dd === "p" && rr() < 0.7) continue;
x.strokeStyle = dd === "w" || dd === "y" ? "rgba(40,20,10,.55)" : "rgba(8,6,14,.5)"; x.lineWidth = 1; x.beginPath(); x.moveTo(X, Y);
let cx = X, cy = Y; for (let k = 0; k < 4; k++) { cx += (rr() - 0.5) * TP * 1.4; cy += (rr() - 0.5) * TP * 1.4; x.lineTo(cx, cy); } x.stroke();
continue;
}
if (dd === "m") {
if (u < 0.255 && free(gx, gy) && roadDist(gx, gy) > 0.3) { x.save(); x.globalAlpha = 0.42; x.fillStyle = NEON[Math.floor(rr() * 4)]; x.font = `bold ${Math.round(5 * RS)}px monospace`; x.translate(X, Y); x.rotate((rr() - 0.5) * 0.8); x.fillText(TAGS[Math.floor(rr() * TAGS.length)], 0, 0); x.restore(); }
else if (u < 0.55) { x.fillStyle = "rgba(10,6,12,.5)"; x.beginPath(); x.ellipse(X, Y, (3 + rr() * 9) * RS, (2 + rr() * 5) * RS, rr() * 3, 0, 7); x.fill(); }
else if (u < 0.6) { x.fillStyle = "rgba(230,230,240,.35)"; x.fillRect(X, Y, 3 * RS, 2 * RS); } // litter
} else if (dd === "y") {
if (u < 0.5) { x.fillStyle = "rgba(10,6,12,.5)"; x.beginPath(); x.ellipse(X, Y, (3 + rr() * 9) * RS, (2 + rr() * 5) * RS, rr() * 3, 0, 7); x.fill(); }
else if (u < 0.56) { x.strokeStyle = "rgba(30,20,14,.45)"; x.lineWidth = 2 * RS; x.setLineDash([2 * RS, 2 * RS]); const a = rr() * 6.3, L = TP * (3 + rr() * 5); for (const o of [-0.3, 0.3]) { x.beginPath(); x.moveTo(X + Math.sin(a) * o * TP, Y - Math.cos(a) * o * TP); x.quadraticCurveTo(X + Math.cos(a) * L * 0.5 + TP, Y + Math.sin(a) * L * 0.5, X + Math.cos(a) * L + Math.sin(a) * o * TP, Y + Math.sin(a) * L - Math.cos(a) * o * TP); x.stroke(); } x.setLineDash([]); }
} else if (dd === "w") {
if (u < 0.5) { x.strokeStyle = "rgba(60,30,14,.6)"; x.lineWidth = 1; x.beginPath(); x.moveTo(X, Y); for (let k = 0; k < 4; k++) x.lineTo(X + (rr() - 0.5) * 30 * RS, Y + (rr() - 0.5) * 30 * RS); x.stroke(); }
else if (u < 0.62) { x.fillStyle = "rgba(196,140,90,.22)"; x.beginPath(); x.ellipse(X, Y, TP * (1 + rr() * 2), TP * 0.25, -0.5, 0, 7); x.fill(); } // sand drift
} else if (dd === "s") {
if (u < 0.55) { x.fillStyle = "rgba(20,70,56,.42)"; x.beginPath(); x.ellipse(X, Y, (4 + rr() * 10) * RS, (3 + rr() * 6) * RS, rr() * 3, 0, 7); x.fill(); } // algae
} else if (dd === "c") {
if (u < 0.45) { x.fillStyle = "rgba(60,110,50,.28)"; x.beginPath(); x.ellipse(X, Y, (3 + rr() * 7) * RS, (2 + rr() * 4) * RS, rr() * 3, 0, 7); x.fill(); } // moss
} else if (dd === "p" && u < 0.3) { x.fillStyle = "rgba(255,255,255,.06)"; x.fillRect(X, Y, TP * 0.9, 1); } // polish streaks
}
// stencils: a little official signage nobody obeys
const stencil = (gx, gy, text, col, a) => { x.save(); x.translate(gx * TP, gy * TP); x.rotate(a || 0); x.globalAlpha = 0.55; x.fillStyle = col; x.font = `bold ${Math.round(7 * RS)}px monospace`; x.textAlign = "center"; x.fillText(text, 0, 0); x.restore(); };
for (const r of MAP.roads || []) {
if (r.kind !== "street" || r.pts.length < 3) continue;
const [ax, az] = r.pts[1], [bx, bz] = r.pts[2], a = Math.atan2(bz - az, bx - ax);
stencil((ax + bx) / 2, (az + bz) / 2, { main: "NO LOITERING", cem: "SLOW: GHOSTS", plaza: "COMPLY" }[r.id] || "SLOW", "#e8e4f4", a);
}
const sp = (MAP.landmarks || []).find((l) => l.kind === "spire");
if (sp) {
x.lineWidth = 2 * RS;
for (let k = 0; k < 14; k++) {
const a = (k / 14) * Math.PI * 2 + rr() * 0.3, L = (7 + rr() * 9) * TP;
const cx = (sp.x + sp.w / 2) * TP, cy = (sp.y + sp.h / 2) * TP;
x.strokeStyle = k % 3 ? "rgba(120,255,140,.35)" : "rgba(34,232,255,.35)";
x.beginPath(); x.moveTo(cx, cy);
x.quadraticCurveTo(cx + Math.cos(a + 0.4) * L * 0.5, cy + Math.sin(a + 0.4) * L * 0.5, cx + Math.cos(a) * L, cy + Math.sin(a) * L);
x.stroke();
}
}
const tw = (MAP.landmarks || []).find((l) => l.kind === "tower");
if (tw) {
const cx = (tw.x + tw.w / 2) * TP, cy = (tw.y + tw.h / 2 + 7) * TP;
for (let r = 3; r < 13; r += 2.5) { x.strokeStyle = "rgba(220,200,255,.35)"; x.lineWidth = 2 * RS; x.beginPath(); x.arc(cx, cy, r * TP, 0, 7); x.stroke(); }
}
const rm = new THREE.CanvasTexture(rc);
return { map: nearestTex(c), rm };
}
function inBuilding(gx, gy, pad) {
for (const b of MAP.buildings || []) if (gx > b.x - pad && gx < b.x + b.w + pad && gy > b.y - pad && gy < b.y + b.h + pad) return true;
for (const b of MAP.landmarks || []) if (gx > b.x - pad && gx < b.x + b.w + pad && gy > b.y - pad && gy < b.y + b.h + pad) return true;
return false;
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
// 10: neon palm (market)
cell(10, (x) => {
inkLine(x, [[64, 128], [62, 96], [66, 64], [62, 34]], 7, "#3a2a3a");
for (let y = 100; y > 40; y -= 12) inkLine(x, [[58, y], [70, y - 2]], 2, "#1a121c");
for (const [ex, ey, c] of [[18, 40, "#ff2ec4"], [108, 44, "#22e8ff"], [30, 16, "#22e8ff"], [98, 14, "#ff2ec4"], [64, 6, "#a6ff2e"]]) {
x.strokeStyle = "#111"; x.lineWidth = 6; x.beginPath(); x.moveTo(62, 34); x.quadraticCurveTo((62 + ex) / 2, Math.min(ey, 34) - 14, ex, ey); x.stroke();
x.strokeStyle = c; x.lineWidth = 3; x.shadowColor = c; x.shadowBlur = 6; x.beginPath(); x.moveTo(62, 34); x.quadraticCurveTo((62 + ex) / 2, Math.min(ey, 34) - 14, ex, ey); x.stroke(); x.shadowBlur = 0;
}
});
// 11: stilt pipes and a hanging lantern (slums)
cell(11, (x) => {
for (const [px, top] of [[36, 30], [58, 12], [84, 40]]) { inkLine(x, [[px, 128], [px, top]], 7, "#2a4448"); inkLine(x, [[px - 4, top], [px + 4, top]], 4, "#3a5a5e"); }
inkLine(x, [[36, 50], [84, 56]], 3, "#1e2e30");
inkLine(x, [[58, 12], [58, 0]], 2, "#111");
inkLine(x, [[58, 20], [76, 20], [76, 34]], 2, "#111");
inkPoly(x, [[70, 34], [82, 34], [80, 46], [72, 46]], "#ffcf6b", 2);
x.fillStyle = "rgba(255,207,107,.35)"; x.beginPath(); x.arc(76, 40, 14, 0, 7); x.fill();
for (let i = 0; i < 6; i++) inkLine(x, [[20 + i * 16, 128], [24 + i * 16 + (i % 2 ? 6 : -6), 96]], 3, "#2e5a3a");
});
// 12: dead billboard (rust flats)
cell(12, (x) => {
inkLine(x, [[40, 128], [40, 60]], 6, "#3a2a20");
inkLine(x, [[90, 128], [90, 60]], 6, "#3a2a20");
inkPoly(x, [[12, 64], [118, 58], [118, 14], [12, 20]], "#8a5a30", 4);
inkPoly(x, [[20, 56], [70, 53], [66, 24], [20, 27]], "#c8783a", 2);
x.fillStyle = "#3a1a10"; x.font = "bold 13px monospace"; x.fillText("SYNERGY", 74, 40); x.fillText("NOW!", 82, 54);
inkPoly(x, [[96, 14], [118, 14], [118, 34]], "#1a0e08", 2);
});
// 13: marble planter with a holo shrub (plaza)
cell(13, (x) => {
x.fillStyle = "rgba(34,232,255,.25)";
x.beginPath(); x.moveTo(64, 10); x.lineTo(104, 92); x.lineTo(24, 92); x.closePath(); x.fill();
for (let y = 20; y < 92; y += 8) glowLine(x, [[64 - (y - 10) * 0.48, y], [64 + (y - 10) * 0.48, y]], 1, "#22e8ff");
inkPoly(x, [[22, 126], [26, 92], [102, 92], [106, 126]], "#c8c0e0", 4);
inkLine(x, [[30, 104], [98, 104]], 2, "#9a90b8");
});
// 14: car wreck (scrapyard)
cell(14, (x) => {
inkPoly(x, [[8, 116], [12, 90], [34, 86], [48, 64], [92, 62], [108, 84], [122, 90], [120, 116]], "#7a4a2c", 4);
inkPoly(x, [[52, 84], [56, 68], [86, 68], [96, 84]], "#1a2a36", 3);
for (const wx of [30, 98]) { x.fillStyle = "#111"; x.beginPath(); x.arc(wx, 116, 11, 0, 7); x.fill(); x.fillStyle = "#4a4a50"; x.beginPath(); x.arc(wx, 116, 4, 0, 7); x.fill(); }
x.fillStyle = "#4a2a18"; x.fillRect(60, 96, 20, 4); x.fillRect(18, 100, 10, 3);
glowLine(x, [[112, 96], [118, 96]], 3, "#ff3b3b");
});
// 15: street lamp
cell(15, (x) => {
inkLine(x, [[60, 128], [60, 24], [70, 12], [92, 12]], 5, "#2a2d3a");
inkPoly(x, [[84, 12], [100, 12], [96, 22], [88, 22]], "#3a3d4a", 3);
x.fillStyle = "rgba(255,230,160,.35)"; x.beginPath(); x.moveTo(88, 22); x.lineTo(96, 22); x.lineTo(112, 60); x.lineTo(72, 60); x.closePath(); x.fill();
glowLine(x, [[89, 22], [95, 22]], 3, "#ffe6a0");
inkPoly(x, [[52, 128], [52, 118], [68, 118], [68, 128]], "#2a2d3a", 3);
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

// Facade textures: one canvas per building style, 16 px per world unit.
function facadeTex(style) {
const c = newCanvas(64, 64);
const x = c.getContext("2d");
const base = { bar: "#3a1e3a", shop: "#2a2c40", block: "#262236", corp: "#2a2050", shack: "#5a3a26", tower: "#1c1438" }[style] || "#2a2c40";
x.fillStyle = base;
x.fillRect(0, 0, 64, 64);
for (let y = 0; y < 64; y++) for (let xx = 0; xx < 64; xx++) if (hash2(xx + 31, y + style.length * 7) < 0.18) { x.fillStyle = "rgba(0,0,0,.25)"; x.fillRect(xx, y, 1, 1); }
const lit = ["#ffcf6b", "#22e8ff", "#ff2ec4", "#ffcf6b", "#b8b0ff"];
if (style === "shack") {
for (let xx = 0; xx < 64; xx += 4) { x.fillStyle = "rgba(0,0,0,.35)"; x.fillRect(xx, 0, 1, 64); x.fillStyle = "rgba(255,180,120,.15)"; x.fillRect(xx + 2, 0, 1, 64); }
x.fillStyle = "#ffcf6b"; x.fillRect(20, 30, 8, 6); x.fillStyle = "#16100a"; x.fillRect(40, 36, 10, 28);
} else if (style === "corp" || style === "tower") {
for (let y = 2; y < 64; y += 4) for (let xx = 1; xx < 64; xx += 3) { x.fillStyle = hash2(xx, y + 5) < 0.55 ? (style === "tower" ? "#c8a8ff" : "#9fb4ff") : "#120c26"; x.fillRect(xx, y, 2, 2); }
x.fillStyle = "rgba(180,77,255,.6)"; x.fillRect(0, 0, 64, 1); x.fillRect(0, 32, 64, 1);
} else {
const step = style === "block" ? 8 : 16;
for (let y = 4; y < 64; y += step) for (let xx = 3; xx < 64; xx += step === 8 ? 8 : 16) {
const on = hash2(xx * 3, y + base.length) < 0.6;
x.fillStyle = on ? lit[Math.floor(hash2(xx, y) * 5)] : "#0d0a18";
x.fillRect(xx, y, step === 8 ? 4 : 9, step === 8 ? 4 : 7);
x.fillStyle = "rgba(0,0,0,.5)"; x.fillRect(xx, y + (step === 8 ? 4 : 7), step === 8 ? 4 : 9, 1);
}
if (style === "bar" || style === "shop") { x.fillStyle = "#14101c"; x.fillRect(4, 48, 56, 16); x.fillStyle = style === "bar" ? "#ff3ec8" : "#3dffb4"; x.fillRect(4, 46, 56, 2); x.fillStyle = "#ffcf6b"; x.fillRect(10, 52, 14, 9); x.fillRect(38, 52, 14, 9); }
}
const t = nearestTex(c, true);
return t;
}
// A box with UVs scaled to its size, so the facade texture tiles at a
// steady density instead of stretching.
function sizedBox(w, h, d, unit) {
const g = new THREE.BoxGeometry(w, h, d);
const uv = g.attributes.uv;
const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) { const i = f * 4 + k; uv.setXY(i, uv.getX(i) * dims[f][0] / unit, uv.getY(i) * dims[f][1] / unit); }
return g;
}
const facades = {};
function facadeMat(style, dim) {
const k = style + (dim ? ":d" : "");
if (!facades[k]) {
const t = facadeTex(style);
facades[k] = new THREE.MeshLambertMaterial({ map: t, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: dim ? 0.12 : 0.55 });
}
return facades[k];
}
const roofMat = new THREE.MeshLambertMaterial({ color: 0x1a1626 });
// ---------- HD-2D set dressing: buildings, street clutter, lamps, edges ----------
// Everything here is visual only (the server's tile map decides where you can
// walk). Geometry is merged per material, so a whole district of props costs a
// handful of draw calls.
class TexBin {
constructor() { this.pos = []; this.nor = []; this.uv = []; }
add(geo, m, rect) {
const g = geo.index ? geo.toNonIndexed() : geo.clone();
g.applyMatrix4(m);
const p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv;
for (let i = 0; i < p.count; i++) {
this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
this.nor.push(n.getX(i), n.getY(i), n.getZ(i));
let a = u ? u.getX(i) : 0, b = u ? u.getY(i) : 0;
if (rect) { a = rect[0] + a * (rect[2] - rect[0]); b = rect[1] + b * (rect[3] - rect[1]); }
this.uv.push(a, b);
}
g.dispose();
}
build(mat) {
if (!this.pos.length) return null;
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
const m = new THREE.Mesh(g, mat);
scene.add(m);
return m;
}
}
const _eu = new THREE.Euler();
function MX(x, y, z, rx, ry, rz, sx, sy, sz) {
_eu.set(rx || 0, ry || 0, rz || 0, "YXZ");
return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(_eu), new THREE.Vector3(sx, sy == null ? sx : sy, sz == null ? sx : sz));
}
const deco = { blink: null, flicker: null, cars: [], beams: [], rings: [] };
const POOLS = []; // [x, y, z, radius, colour, vertical?, ry]
let dust = null;
const GEO = { cyl8: new THREE.CylinderGeometry(0.5, 0.5, 1, 8), cone8: new THREE.ConeGeometry(0.5, 1, 8), torus: new THREE.TorusGeometry(0.32, 0.12, 5, 9).rotateX(Math.PI / 2), dish: new THREE.SphereGeometry(0.5, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2) };

// --- the kit atlas: vending machines, crates, AC units, containers, signs ---
const KS = 512;
const KR = (px, py, w, h) => [(px + 0.5) / KS, 1 - (py + h - 0.5) / KS, (px + w - 0.5) / KS, 1 - (py + 0.5) / KS];
const K = {
vendA: KR(0, 0, 48, 96), vendB: KR(48, 0, 48, 96), vendS: KR(96, 0, 24, 96), crate: KR(128, 0, 32, 32), crate2: KR(160, 0, 32, 32),
ac: KR(192, 0, 32, 24), metal: KR(224, 0, 32, 32), kiosk: KR(128, 32, 32, 64), crt: KR(160, 32, 32, 24), shutter: KR(192, 32, 64, 48),
cont: [KR(0, 96, 128, 48), KR(128, 96, 128, 48), KR(256, 96, 128, 48), KR(384, 96, 128, 48)], contEnd: KR(256, 0, 48, 48), concrete: KR(304, 0, 48, 48),
bill: [KR(0, 160, 192, 64), KR(192, 160, 192, 64), KR(0, 224, 192, 64)], closed: KR(192, 224, 192, 40), corpwall: KR(352, 0, 160, 48),
};
function kitAtlas() {
const c = newCanvas(KS, KS), x = c.getContext("2d"), e = newCanvas(KS, KS), q = e.getContext("2d");
q.fillStyle = "#000"; q.fillRect(0, 0, KS, KS);
const noise = (X, Y, w, h, base, k) => { x.fillStyle = base; x.fillRect(X, Y, w, h); for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) { const n = hash2(X + xx, Y + yy); if (n < k) { x.fillStyle = "rgba(0,0,0,.22)"; x.fillRect(X + xx, Y + yy, 1, 1); } else if (n > 1 - k * 0.5) { x.fillStyle = "rgba(255,255,255,.06)"; x.fillRect(X + xx, Y + yy, 1, 1); } } };
const both = (fn) => { fn(x); fn(q); };
const text = (ctx, t, X, Y, size, col, align) => { ctx.font = `900 ${size}px "Arial Black", Impact, sans-serif`; ctx.textAlign = align || "center"; ctx.textBaseline = "middle"; ctx.fillStyle = col; ctx.fillText(t, X, Y); };
// vending machines: a lit glass front full of cans, a logo, a slot
for (const [X, body, glow, logo] of [[0, "#3a1650", "#ff2ec4", "STIM"], [48, "#123a48", "#22e8ff", "RAM"]]) {
noise(X, 0, 48, 96, body, 0.2);
x.fillStyle = "#0a0610"; x.fillRect(X + 4, 14, 30, 52);
both((ctx) => { ctx.fillStyle = ctx === q ? "#5a5a6a" : "#c8d4f0"; ctx.fillRect(X + 5, 15, 28, 50); });
for (let r = 0; r < 5; r++) for (let k = 0; k < 5; k++) { const cc = NEON[(r + k + X) % 4]; x.fillStyle = cc; x.fillRect(X + 7 + k * 5, 18 + r * 9, 3, 6); q.fillStyle = cc; q.fillRect(X + 7 + k * 5, 18 + r * 9, 3, 6); }
both((ctx) => { ctx.fillStyle = glow; ctx.fillRect(X + 4, 4, 40, 8); text(ctx, logo, X + 24, 8.5, 8, "#fff"); });
x.fillStyle = "#0a0610"; x.fillRect(X + 37, 22, 7, 14); x.fillRect(X + 8, 74, 26, 8);
both((ctx) => { ctx.fillStyle = "#a6ff2e"; ctx.fillRect(X + 38, 24, 5, 3); });
x.fillStyle = "rgba(0,0,0,.4)"; x.fillRect(X, 88, 48, 8);
}
noise(96, 0, 24, 96, "#20162c", 0.2); x.fillStyle = "#ffd23f"; x.fillRect(102, 40, 10, 8); x.fillStyle = "#111"; x.fillRect(104, 42, 6, 1);
// crates: wood, and a plastic milk crate
noise(128, 0, 32, 32, "#6a4a2a", 0.25); x.strokeStyle = "#3a2614"; x.lineWidth = 2; x.strokeRect(129, 1, 30, 30); x.beginPath(); x.moveTo(130, 2); x.lineTo(158, 30); x.stroke(); x.fillStyle = "#2a1a0e"; x.fillRect(128, 15, 32, 2);
noise(160, 0, 32, 32, "#a02a3a", 0.15); x.fillStyle = "#5a0e1a"; for (let k = 0; k < 4; k++) x.fillRect(163 + k * 7, 6, 4, 20);
// AC unit front: a grille and a fan
noise(192, 0, 32, 24, "#8a90a0", 0.15); x.fillStyle = "#2a2c34"; x.beginPath(); x.arc(206, 12, 9, 0, 7); x.fill(); x.strokeStyle = "#5a5f6a"; x.lineWidth = 1; for (let k = 0; k < 6; k++) { x.beginPath(); x.moveTo(206, 12); x.lineTo(206 + Math.cos(k) * 9, 12 + Math.sin(k) * 9); x.stroke(); } for (let k = 0; k < 5; k++) { x.fillStyle = "#4a4e58"; x.fillRect(218, 3 + k * 4, 5, 2); }
noise(224, 0, 32, 32, "#3a3d4a", 0.25); x.fillStyle = "#5a5f6a"; for (const [a, b] of [[226, 2], [253, 2], [226, 29], [253, 29]]) x.fillRect(a, b, 1, 1);
// holo kiosk and an old CRT
noise(128, 32, 32, 64, "#1a1630", 0.15); both((ctx) => { ctx.fillStyle = "#3a1a6a"; ctx.fillRect(131, 36, 26, 34); text(ctx, "OMNI", 144, 44, 7, "#e0c8ff"); ctx.fillStyle = "#b44dff"; ctx.fillRect(134, 52, 20, 2); ctx.fillRect(134, 57, 14, 2); ctx.fillRect(134, 62, 17, 2); });
noise(160, 32, 32, 24, "#3a3a34", 0.2); both((ctx) => { ctx.fillStyle = "#1a4a1a"; ctx.fillRect(163, 35, 22, 15); ctx.fillStyle = "#a6ff2e"; ctx.fillRect(165, 38, 10, 1); ctx.fillRect(165, 41, 15, 1); ctx.fillRect(165, 44, 6, 1); });
// a roll-down shutter with a tag on it
noise(192, 32, 64, 48, "#4a4a58", 0.1); for (let k = 0; k < 24; k++) { x.fillStyle = k % 2 ? "#3a3a46" : "#555564"; x.fillRect(192, 32 + k * 2, 64, 1); } x.save(); x.font = "900 13px Impact, sans-serif"; x.fillStyle = "#ff2ec4"; x.strokeStyle = "#000"; x.lineWidth = 3; x.strokeText("OPEN?", 200, 62); x.fillText("OPEN?", 200, 62); x.restore();
// shipping containers: corrugated, rusty, stencilled
[["#8a2a22", "OMNI"], ["#1e4a6a", "SYNTH"], ["#1e5a4a", "MAERSK?"], ["#b8641e", "NOT DRUGS"]].forEach(([col, t], i) => {
const X = i * 128, Y = 96;
noise(X, Y, 128, 48, col, 0.2);
for (let k = 0; k < 128; k += 4) { x.fillStyle = "rgba(0,0,0,.28)"; x.fillRect(X + k, Y, 1, 48); x.fillStyle = "rgba(255,255,255,.08)"; x.fillRect(X + k + 2, Y, 1, 48); }
x.fillStyle = "rgba(90,40,10,.45)"; for (let k = 0; k < 6; k++) x.fillRect(X + hash2(i, k) * 120, Y + 30, 3, 18);
x.fillStyle = "rgba(255,255,255,.75)"; x.font = "bold 10px monospace"; x.textAlign = "left"; x.fillText(t, X + 8, Y + 14);
x.fillStyle = "#1a1418"; x.fillRect(X, Y, 128, 2); x.fillRect(X, Y + 46, 128, 2);
});
noise(256, 0, 48, 48, "#6a3a2a", 0.2); x.fillStyle = "#2a1a14"; x.fillRect(279, 0, 2, 48); for (const xx of [264, 270, 288, 294]) x.fillRect(xx, 2, 2, 44);
noise(304, 0, 48, 48, "#4a4656", 0.3); x.fillStyle = "rgba(0,0,0,.25)"; x.fillRect(304, 23, 48, 1); x.fillStyle = "rgba(40,30,20,.3)"; x.fillRect(312, 24, 4, 24);
// the OmniGuild security wall
noise(352, 0, 160, 48, "#1e1836", 0.1); both((ctx) => { ctx.fillStyle = "#b44dff"; ctx.fillRect(352, 4, 160, 2); ctx.fillRect(352, 42, 160, 2); text(ctx, "OMNIGUILD PROPERTY · SMILE", 432, 24, 11, ctx === q ? "#e0c8ff" : "#c8a8ff"); });
// billboards for the overpass
const bills = [["GPU LOANS", "only 900% APR", "#ff2ec4"], ["COMPLY & THRIVE", "OmniGuild loves you (legally)", "#b44dff"], ["HERALD'S BAR", "drink until it makes sense", "#22e8ff"]];
bills.forEach(([a, b, col], i) => {
const X = i === 2 ? 0 : i * 192, Y = i === 2 ? 224 : 160;
both((ctx) => { ctx.fillStyle = ctx === q ? "#000" : "#120c22"; ctx.fillRect(X, Y, 192, 64); ctx.fillStyle = col; ctx.fillRect(X, Y, 192, 3); ctx.fillRect(X, Y + 61, 192, 3); ctx.fillRect(X, Y, 3, 64); ctx.fillRect(X + 189, Y, 3, 64); text(ctx, a, X + 96, Y + 26, 20, "#fff"); ctx.font = "bold 11px monospace"; ctx.fillStyle = col; ctx.textAlign = "center"; ctx.fillText(b, X + 96, Y + 48); });
});
both((ctx) => { ctx.fillStyle = ctx === q ? "#000" : "#1a1408"; ctx.fillRect(192, 224, 192, 40); for (let k = 0; k < 192; k += 16) { ctx.fillStyle = "#ffd23f"; ctx.fillRect(192 + k, 224, 8, 4); ctx.fillRect(192 + k + 8, 260, 8, 4); } text(ctx, "ROAD CLOSED", 288, 238, 15, "#ffd23f"); ctx.font = "bold 9px monospace"; ctx.fillStyle = "#ff8a3c"; ctx.textAlign = "center"; ctx.fillText("try being rich", 288, 254); });
const map = nearestTex(c), emi = nearestTex(e);
return { map, emi };
}
// one box with a different atlas rectangle on each face (+x, -x, +y, -y, +z, -z)
function kitBox(w, h, d, faces) {
const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv;
for (let f = 0; f < 6; f++) { const r = faces[f]; for (let k = 0; k < 4; k++) { const i = f * 4 + k; uv.setXY(i, r[0] + uv.getX(i) * (r[2] - r[0]), r[1] + uv.getY(i) * (r[3] - r[1])); } }
return g;
}

// --- blade signs: vertical neon words on a dark plate ---
const BLADE = ["BAR", "OPEN", "24H", "PAWN", "RAMEN", "GPU", "HOTEL", "VAPE", "SAKE", "LOANS", "CYBER", "NOODLE", "FIX", "CASH"];
function bladeAtlas() {
const c = newCanvas(512, 256), x = c.getContext("2d");
x.fillStyle = "#0c0816"; x.fillRect(0, 0, 512, 256);
BLADE.forEach((w, i) => {
const X = i * 32 + 16, col = NEON[i % 4];
x.strokeStyle = col; x.lineWidth = 2; x.strokeRect(i * 32 + 3, 3, 26, 250);
x.font = '900 21px "Arial Black", Impact, sans-serif'; x.textAlign = "center"; x.textBaseline = "middle";
const step = Math.min(34, 236 / w.length);
[...w].forEach((ch, k) => { const y = 128 - (w.length - 1) * step / 2 + k * step; x.shadowColor = col; x.shadowBlur = 6; x.fillStyle = "#" + neonCol(col, 0.6).getHexString(); x.fillText(ch, X, y); x.shadowBlur = 0; });
});
return nearestTex(c);
}

// --- hero buildings: a unique painted facade per building, plus 3D dressing ---
const BSTY = {
bar: { wall: "#3a1e3a", trim: "#ff3ec8", lit: ["#ffcf6b", "#ff8ad8", "#ffcf6b"], litP: 0.55, floor: 32, awn: ["#ff3ec8", "#2a0e26"], blades: ["BAR", "SAKE", "24H"], fire: true, tank: true },
shop: { wall: "#2a2c40", trim: "#3dffb4", lit: ["#ffcf6b", "#22e8ff", "#b8b0ff"], litP: 0.5, floor: 32, awn: ["#3dffb4", "#0e2a22"], blades: ["PAWN", "RAMEN", "GPU", "FIX", "CASH", "VAPE"], fire: true, tank: true },
block: { wall: "#262236", trim: "#22e8ff", lit: ["#ffcf6b", "#22e8ff", "#ff2ec4", "#b8b0ff"], litP: 0.45, floor: 24, awn: ["#22e8ff", "#0e1e2a"], blades: ["HOTEL", "LOANS", "NOODLE"], fire: true, tank: true },
corp: { wall: "#221a44", trim: "#b44dff", lit: ["#8a7cd0", "#6a84c8", "#c8b8ff", "#4a3a8a"], litP: 0.5, floor: 16, glass: true },
shack: { wall: "#5a3a26", trim: "#ffb020", lit: ["#ffcf6b"], litP: 0.8, floor: 30, shack: true },
warehouse: { wall: "#3e434c", trim: "#22e8ff", lit: ["#8ab8ff", "#ffcf6b"], litP: 0.4, floor: 30, wh: true },
// Grubbins' No-Questions Pawn: grimy brick, barred windows, a junk-stuffed display window
pawn: { wall: "#4a2e26", trim: "#ffb020", lit: ["#ffcf6b", "#ffb060"], litP: 0.6, floor: 30, awn: ["#ffb020", "#2a1608"], blades: ["PAWN"], fire: false, tank: true, bars: true, pawn: true },
// The Overfit Casino: a lacquered purple box covered in gold pilasters and marquee bulbs
casino: { wall: "#2a0f3a", trim: "#ffd23f", lit: ["#ff2ec4", "#ffd23f", "#22e8ff"], litP: 0.9, floor: 22, casino: true },
};
const FACES = (b) => {
const w = b.w - 0.1, d = b.h - 0.1, cx = b.x + b.w / 2, cz = b.y + b.h / 2;
return [
{ k: "S", cx, cz: cz + d / 2, nx: 0, nz: 1, tx: 1, tz: 0, ry: 0, w },
{ k: "E", cx: cx + w / 2, cz, nx: 1, nz: 0, tx: 0, tz: -1, ry: Math.PI / 2, w: d },
{ k: "N", cx, cz: cz - d / 2, nx: 0, nz: -1, tx: -1, tz: 0, ry: Math.PI, w },
{ k: "W", cx: cx - w / 2, cz, nx: -1, nz: 0, tx: 0, tz: 1, ry: -Math.PI / 2, w: d },
];
};
const faceM = (F, u, y, out, rx, rz, sx, sy, sz) => MX(F.cx + F.tx * u + F.nx * out, y, F.cz + F.tz * u + F.nz * out, rx, F.ry, rz, sx, sy, sz);
let ROADPTS = null;
function roadPts() {
if (ROADPTS) return ROADPTS;
ROADPTS = [];
for (const r of MAP.roads || []) for (const p of catmull(r.pts, 10)) ROADPTS.push([p[0], p[1], r.w, r.kind]);
return ROADPTS;
}
function roadDist(x, z) { let m = 1e9; for (const p of roadPts()) { const d = Math.hypot(p[0] - x, p[1] - z) - p[2] / 2; if (d < m) m = d; } return m; }
function paintFacade(b, faces, frontK, H, st, doorU) {
const S = 16, Hp = Math.max(16, Math.round(H * S));
const cols = faces.map((F) => Math.max(8, Math.round(F.w * S)));
const Wp = cols.reduce((a, v) => a + v, 0);
const c = newCanvas(Wp, Hp), x = c.getContext("2d"), e = newCanvas(Wp, Hp), q = e.getContext("2d");
q.fillStyle = "#000"; q.fillRect(0, 0, Wp, Hp);
let X0 = 0;
const rects = {};
faces.forEach((F, fi) => {
const fw = cols[fi], front = F.k === frontK, seed = b.x * 31 + b.y * 7 + fi * 13;
rects[F.k] = [X0 / Wp, 0, (X0 + fw) / Wp, 1];
// wall: base colour, grime noise, stains running down
x.fillStyle = st.wall; x.fillRect(X0, 0, fw, Hp);
for (let yy = 0; yy < Hp; yy++) for (let xx = 0; xx < fw; xx++) { const n = hash2(X0 + xx + seed, yy * 3); if (n < 0.16) { x.fillStyle = "rgba(0,0,0,.25)"; x.fillRect(X0 + xx, yy, 1, 1); } else if (n > 0.95) { x.fillStyle = "rgba(255,255,255,.07)"; x.fillRect(X0 + xx, yy, 1, 1); } }
for (let k = 0; k < fw / 10; k++) { x.fillStyle = "rgba(0,0,0,.18)"; const sx = X0 + hash2(seed, k) * fw; x.fillRect(sx, 0, 1 + (k % 2), Hp * (0.3 + hash2(k, seed) * 0.6)); }
const gf = st.shack ? 0 : 26; // ground-floor band height (px)
if (st.wh) {
// corrugated steel: ribs, rust runs, a clerestory strip, a roll-up door and a neon lot number
for (let xx = 0; xx < fw; xx += 4) { x.fillStyle = "rgba(0,0,0,.3)"; x.fillRect(X0 + xx, 0, 1, Hp); x.fillStyle = "rgba(200,220,255,.09)"; x.fillRect(X0 + xx + 2, 0, 1, Hp); }
for (let k = 0; k < Math.max(2, fw / 24); k++) { x.fillStyle = "rgba(150,70,25,.38)"; x.fillRect(X0 + hash2(k, seed) * (fw - 3), 7, 2, Hp * (0.25 + hash2(seed, k) * 0.5)); }
for (let xx = X0 + 4; xx < X0 + fw - 8; xx += 11) { const on = hash2(xx, seed) < st.litP; x.fillStyle = "#0a0c12"; x.fillRect(xx - 1, 4, 9, 6); both(x, q, (ctx) => { ctx.fillStyle = on ? (ctx === q ? "#304060" : "#8ab8ff") : "#141a26"; ctx.fillRect(xx, 5, 7, 4); }); }
x.fillStyle = "#24272e"; x.fillRect(X0, Hp - 5, fw, 5);
if (front) {
const dx = X0 + (doorU + F.w / 2) * S, dw = Math.min(46, fw - 10), dh = Math.min(Hp - 22, 38);
x.fillStyle = "#0c0d10"; x.fillRect(dx - dw / 2 - 2, Hp - dh - 2, dw + 4, dh + 2);
for (let yy = 0; yy < dh - 6; yy += 3) { x.fillStyle = yy % 6 ? "#6a6e78" : "#585c66"; x.fillRect(dx - dw / 2, Hp - dh + yy, dw, 2); }
for (let k = 0; k < dw; k += 6) { x.fillStyle = (k / 6) % 2 ? "#ffd23f" : "#141414"; x.fillRect(dx - dw / 2 + k, Hp - 6, 6, 2); }
x.fillStyle = "rgba(0,0,0,.35)"; x.fillRect(dx - dw / 2, Hp - 10, dw, 4); // the gap under the door
both(x, q, (ctx) => { ctx.fillStyle = ctx === q ? "#40301a" : "#ffb060"; ctx.fillRect(dx - dw / 2, Hp - 9, dw, 1); }); // light leaking from inside
both(x, q, (ctx) => { ctx.save(); ctx.font = "900 12px Impact, sans-serif"; ctx.textAlign = "center"; ctx.fillStyle = "#22e8ff"; ctx.fillText("LOT 9", dx, Hp - dh - 6); ctx.restore(); });
x.fillStyle = "#d8d0b0"; x.fillRect(dx + dw / 2 + 4, Hp - 30, 16, 10); x.save(); x.font = "bold 5px monospace"; x.fillStyle = "#a01a2a"; x.fillText("FOR", dx + dw / 2 + 6, Hp - 25); x.fillText("LEASE", dx + dw / 2 + 5, Hp - 21); x.restore();
} else if (fw > 40) { x.save(); x.font = "900 28px Impact, sans-serif"; x.fillStyle = "rgba(255,210,63,.22)"; x.fillText("9", X0 + fw / 2 - 7, Hp - 14); x.restore(); }
X0 += fw;
return;
}
if (st.shack) {
for (let xx = 0; xx < fw; xx += 3) { x.fillStyle = "rgba(0,0,0,.3)"; x.fillRect(X0 + xx, 0, 1, Hp); x.fillStyle = "rgba(255,190,130,.12)"; x.fillRect(X0 + xx + 1, 0, 1, Hp); }
x.fillStyle = "rgba(120,50,20,.45)"; for (let k = 0; k < 3; k++) x.fillRect(X0 + hash2(k, seed) * (fw - 10), hash2(seed, k) * Hp * 0.6, 10, 8);
if (fi % 2 === 0) { const wx = X0 + fw * 0.3, wy = Hp * 0.3; x.fillStyle = "#16100a"; x.fillRect(wx - 1, wy - 1, 10, 8); both(x, q, (ctx) => { ctx.fillStyle = "#ffcf6b"; ctx.fillRect(wx, wy, 8, 6); }); x.fillStyle = "#4a2a14"; x.fillRect(wx + 3, wy, 1, 6); }
if (front) { const dx = X0 + (doorU + F.w / 2) * S; x.fillStyle = "#120c08"; x.fillRect(dx - 5, Hp - 24, 10, 24); both(x, q, (ctx) => { ctx.fillStyle = "#ffb020"; ctx.fillRect(dx - 5, Hp - 26, 10, 2); }); }
} else if (st.glass) {
// curtain wall: mullions, lit and dark glass, a marble base
for (let yy = 2; yy < Hp - gf; yy += st.floor) for (let xx = 1; xx < fw - 2; xx += 6) {
const on = hash2(X0 + xx, yy + seed) < st.litP, col = st.lit[Math.floor(hash2(xx, yy) * st.lit.length)];
x.fillStyle = on ? col : "#140e2e"; x.fillRect(X0 + xx, yy, 5, st.floor - 3);
if (on) { q.fillStyle = shade(col, 0.45); q.fillRect(X0 + xx, yy, 5, st.floor - 3); x.fillStyle = "rgba(0,0,0,.25)"; x.fillRect(X0 + xx, yy + 6, 5, 1); }
else { x.fillStyle = "rgba(180,160,255,.18)"; x.fillRect(X0 + xx, yy, 1, st.floor - 3); }
}
for (let yy = 0; yy < Hp - gf; yy += st.floor * 2) both(x, q, (ctx) => { ctx.fillStyle = "rgba(180,77,255,.8)"; ctx.fillRect(X0, yy, fw, 1); });
} else if (st.casino) {
// harlequin diamonds, gold pilasters with light strips, rows of marquee bulbs
for (let yy = 0; yy < Hp - gf; yy += 12) for (let xx = (yy / 12) % 2 ? 6 : 0; xx < fw; xx += 12) {
const cx0 = X0 + xx, cy0 = yy + 6;
x.fillStyle = hash2(xx + seed, yy) < 0.5 ? "#3c1452" : "#4a1060";
x.beginPath(); x.moveTo(cx0, cy0 - 6); x.lineTo(cx0 + 6, cy0); x.lineTo(cx0, cy0 + 6); x.lineTo(cx0 - 6, cy0); x.closePath(); x.fill();
}
for (let xx = 4; xx < fw - 2; xx += 22) {
x.fillStyle = "#6a4a10"; x.fillRect(X0 + xx, 0, 4, Hp - gf);
both(x, q, (ctx) => { ctx.fillStyle = ctx === q ? "#8a6a10" : "#ffd23f"; ctx.fillRect(X0 + xx + 1, 0, 2, Hp - gf); });
}
for (const by of [3, Math.round((Hp - gf) / 2), Hp - gf - 5]) for (let xx = 2; xx < fw - 1; xx += 4) both(x, q, (ctx) => { const on = ((xx / 4) | 0) % 2; ctx.fillStyle = ctx === q ? (on ? "#ffe8a0" : "#604010") : on ? "#fff4c0" : "#c08a20"; ctx.fillRect(X0 + xx, by, 2, 2); });
} else {
// floors: a ledge per floor and a window grid with frames, sills, blinds
for (let yy = 4; yy < Hp - gf - 8; yy += st.floor) {
x.fillStyle = "rgba(255,255,255,.08)"; x.fillRect(X0, yy - 4, fw, 1); x.fillStyle = "rgba(0,0,0,.35)"; x.fillRect(X0, yy - 3, fw, 1);
const ww = st.floor === 24 ? 7 : 9, wh = st.floor === 24 ? 9 : 12, gap = st.floor === 24 ? 12 : 16;
const n = Math.max(1, Math.floor((fw - 4) / gap)), off = X0 + (fw - n * gap) / 2 + (gap - ww) / 2;
for (let k = 0; k < n; k++) {
const wx = Math.round(off + k * gap), on = hash2(wx * 3 + seed, yy) < st.litP;
x.fillStyle = "#0a0810"; x.fillRect(wx - 1, yy - 1, ww + 2, wh + 2);
if (on) {
const col = st.lit[Math.floor(hash2(wx, yy + seed) * st.lit.length)];
both(x, q, (ctx) => { ctx.fillStyle = ctx === q ? shade(col, 0.85) : col; ctx.fillRect(wx, yy, ww, wh); });
const kind = hash2(wx + 7, yy * 5 + seed);
if (kind < 0.35) { for (let r = 1; r < wh; r += 2) { x.fillStyle = "rgba(0,0,0,.28)"; x.fillRect(wx, yy + r, ww, 1); q.fillStyle = "rgba(0,0,0,.35)"; q.fillRect(wx, yy + r, ww, 1); } } // blinds
else if (kind < 0.55) { both(x, q, (ctx) => { ctx.fillStyle = "#1a0e1c"; ctx.fillRect(wx + 2, yy + 4, 4, wh - 4); ctx.fillRect(wx + 3, yy + 2, 2, 2); }); } // somebody home
else if (kind < 0.62) { both(x, q, (ctx) => { ctx.fillStyle = NEON[(wx + yy) % 4]; ctx.fillRect(wx, yy + wh - 3, ww, 2); }); } // a neon strip inside
} else {
x.fillStyle = "#121a2a"; x.fillRect(wx, yy, ww, wh); x.fillStyle = "rgba(160,180,255,.22)"; x.fillRect(wx + 1, yy + 1, 1, wh - 3); x.fillRect(wx + 2, yy + 1, 1, 2);
}
x.fillStyle = "#4a4458"; x.fillRect(wx - 1, yy + wh + 1, ww + 2, 1); // sill
if (st.bars) for (let bx = wx + 1; bx < wx + ww; bx += 3) { x.fillStyle = "#121016"; x.fillRect(bx, yy - 1, 1, wh + 2); q.fillStyle = "#000"; q.fillRect(bx, yy - 1, 1, wh + 2); }
}
}
}
if (!st.shack) {
// ground floor: plinth, then a storefront on the front, shutters or posters elsewhere
x.fillStyle = shade(st.wall, 0.6); x.fillRect(X0, Hp - gf, fw, gf);
x.fillStyle = "#2a2632"; x.fillRect(X0, Hp - 4, fw, 4);
both(x, q, (ctx) => { ctx.fillStyle = st.trim; ctx.fillRect(X0, Hp - gf - 2, fw, 2); });
if (front && st.pawn) {
// the display window: junk silhouettes on lit shelves behind bars, price tags, a steel door
const dx = X0 + (doorU + F.w / 2) * S;
for (const side of [-1, 1]) {
const wx0 = side < 0 ? X0 + 3 : dx + 9, wx1 = side < 0 ? dx - 9 : X0 + fw - 3;
if (wx1 - wx0 < 10) continue;
const top = Hp - gf + 4, wh = 17;
x.fillStyle = "#0a0806"; x.fillRect(wx0 - 1, top - 1, wx1 - wx0 + 2, wh + 2);
both(x, q, (ctx) => { ctx.fillStyle = ctx === q ? "#5a4020" : "#ffcf6b"; ctx.fillRect(wx0, top, wx1 - wx0, wh); });
x.fillStyle = "#6a4428"; x.fillRect(wx0, top + 10, wx1 - wx0, 1);
let k = 0;
for (let jx = wx0 + 2; jx < wx1 - 6; jx += 8, k++) {
const j = (k + seed) % 5, c = "#2a1a10";
x.fillStyle = c;
if (j === 0) { x.fillRect(jx + 2, top + 1, 1, 6); x.beginPath(); x.arc(jx + 2.5, top + 8, 2.2, 0, 7); x.fill(); } // guitar
else if (j === 1) { x.fillRect(jx, top + 3, 6, 6); x.fillStyle = "#3a6a6a"; x.fillRect(jx + 1, top + 4, 4, 3); } // TV
else if (j === 2) { x.fillRect(jx + 1, top + 3, 4, 3); x.fillRect(jx + 2, top + 6, 2, 2); x.fillRect(jx + 1, top + 8, 4, 1); } // trophy
else if (j === 3) { x.fillRect(jx, top + 12, 6, 3); x.fillStyle = "#4a3a30"; x.fillRect(jx + 1, top + 13, 1, 1); x.fillRect(jx + 4, top + 13, 1, 1); } // GPU
else { x.beginPath(); x.arc(jx + 3, top + 13, 2, 0, 7); x.fill(); x.fillRect(jx + 2, top + 10, 2, 2); } // a lamp
if (k % 2 === 0) { x.fillStyle = "#e8e0d0"; x.fillRect(jx + 5, top + 9, 2, 1); x.fillStyle = "#c8202a"; x.fillRect(jx + 6, top + 9, 1, 1); } // price tags
}
for (let bx = wx0 + 1; bx < wx1; bx += 3) { x.fillStyle = "#16120e"; x.fillRect(bx, top - 1, 1, wh + 2); q.fillStyle = "#000"; q.fillRect(bx, top - 1, 1, wh + 2); }
x.fillStyle = "#16120e"; x.fillRect(wx0, top + 5, wx1 - wx0, 1); x.fillRect(wx0, top + 12, wx1 - wx0, 1);
}
x.fillStyle = "#3a3640"; x.fillRect(dx - 6, Hp - 22, 12, 18);
for (let yy = Hp - 21; yy < Hp - 5; yy += 3) { x.fillStyle = "#2a262e"; x.fillRect(dx - 5, yy, 10, 1); }
both(x, q, (ctx) => { ctx.fillStyle = ctx === q ? "#40281a" : "#ff9a40"; ctx.fillRect(dx - 3, Hp - 19, 6, 2); });
x.save(); x.font = "bold 5px monospace"; x.fillStyle = "#ffd23f"; x.fillText("OPEN", dx - 5, Hp - 13); x.restore();
x.fillStyle = "#1a1620"; x.fillRect(dx - 6, Hp - 4, 12, 4);
} else if (front && st.casino) {
// lobby: tall gold-framed glass doors, lit from inside, under a row of chasing bulbs
const dx = X0 + (doorU + F.w / 2) * S, dw = Math.min(40, fw - 16);
x.fillStyle = "#6a4a10"; x.fillRect(dx - dw / 2 - 2, Hp - gf + 1, dw + 4, gf - 1);
both(x, q, (ctx) => { ctx.fillStyle = ctx === q ? "#7a3a5a" : "#ffb8e8"; ctx.fillRect(dx - dw / 2, Hp - gf + 3, dw, gf - 5); });
for (let k = 1; k < 4; k++) { x.fillStyle = "#8a6a10"; x.fillRect(dx - dw / 2 + (dw * k) / 4, Hp - gf + 3, 1, gf - 5); }
x.fillStyle = "rgba(60,10,40,.55)"; for (let k = 0; k < 6; k++) x.fillRect(dx - dw / 2 + 3 + k * 6, Hp - 15, 3, 9); // gamblers inside
for (let xx = X0 + 2; xx < X0 + fw - 1; xx += 4) both(x, q, (ctx) => { ctx.fillStyle = ctx === q ? "#ffe8a0" : "#fff4c0"; ctx.fillRect(xx, Hp - gf + 1, 2, 1); });
for (const side of [-1, 1]) { const px = side < 0 ? X0 + 4 : X0 + fw - 22; if ((side < 0 && px + 18 < dx - dw / 2) || (side > 0 && px > dx + dw / 2)) { x.fillStyle = "#14081c"; x.fillRect(px, Hp - gf + 4, 18, 18); x.save(); x.font = "900 9px Impact, sans-serif"; x.fillStyle = side < 0 ? "#ff2ec4" : "#22e8ff"; x.fillText(side < 0 ? "777" : "21", px + 2, Hp - gf + 17); x.restore(); q.fillStyle = side < 0 ? "#801860" : "#106878"; q.fillRect(px + 1, Hp - gf + 8, 16, 10); } }
} else if (front) {
const dx = X0 + (doorU + F.w / 2) * S;
both(x, q, (ctx) => {
for (let xx = X0 + 3; xx < X0 + fw - 8; xx += 14) {
if (Math.abs(xx + 5 - dx) < 11) continue;
ctx.fillStyle = ctx === q ? "#6a5030" : "#ffd89a"; ctx.fillRect(xx, Hp - gf + 5, 11, 14);
ctx.fillStyle = ctx === q ? "#2a1a10" : "#6a4428"; ctx.fillRect(xx, Hp - gf + 14, 11, 1); ctx.fillRect(xx + 2, Hp - gf + 9, 3, 5); ctx.fillRect(xx + 7, Hp - gf + 7, 2, 7);
}
});
x.fillStyle = "#0c0810"; x.fillRect(dx - 6, Hp - 22, 12, 18);
both(x, q, (ctx) => { ctx.fillStyle = ctx === q ? "#3a2a18" : "#ffcf6b"; ctx.fillRect(dx - 4, Hp - 20, 8, 5); });
x.fillStyle = "#1a1620"; x.fillRect(dx - 6, Hp - 4, 12, 4);
} else if (hash2(seed, 3) < 0.5 && fw > 40) {
const sx = X0 + 6 + Math.floor(hash2(seed, 4) * (fw - 50));
for (let k = 0; k < 10; k++) { x.fillStyle = k % 2 ? "#3a3a46" : "#555564"; x.fillRect(sx, Hp - gf + 4 + k * 2, 40, 1); }
x.save(); x.font = "900 9px Impact, sans-serif"; x.fillStyle = NEON[seed % 4]; x.fillText(["NOPE", "OCT", "RIP", "GRUB$"][seed % 4], sx + 6, Hp - 8); x.restore();
} else {
for (let k = 0; k < Math.floor(fw / 30); k++) { const px = X0 + 4 + hash2(seed, k + 9) * (fw - 16); x.fillStyle = ["#d8d0b0", "#ff8ad8", "#9fe8ff"][k % 3]; x.fillRect(px, Hp - gf + 6, 9, 12); x.fillStyle = "#1a1418"; x.fillRect(px + 2, Hp - gf + 9, 5, 1); x.fillRect(px + 2, Hp - gf + 12, 4, 1); }
}
// drainpipe on the sides
if (!front) { x.fillStyle = "#1a1822"; x.fillRect(X0 + fw - 4, 0, 2, Hp); }
}
X0 += fw;
});
return { map: nearestTex(c), emi: nearestTex(e), rects };
}
function both(a, b, fn) { fn(a); fn(b); }
function bodyGeo(w, H, d, rects) {
const g = new THREE.BoxGeometry(w, H, d), uv = g.attributes.uv;
const order = [rects.E, rects.W, null, null, rects.S, rects.N];
for (let f = 0; f < 6; f++) { const r = order[f]; for (let k = 0; k < 4; k++) { const i = f * 4 + k; if (r) uv.setXY(i, r[0] + uv.getX(i) * (r[2] - r[0]), uv.getY(i)); else uv.setXY(i, 0, 0); } }
return g;
}
// the shared bins every builder below adds into
let BINS = null;
function bins() {
if (BINS) return BINS;
BINS = { iron: new Merger(), glow: new Merger(true), blink: new Merger(true), kit: new TexBin(), blade: new TexBin(), bladeF: new TexBin(), cards: new Cards(), ring: {} };
return BINS;
}
function flushBins() {
const B = bins();
if (B.iron.pos.length) scene.add(B.iron.build());
if (B.glow.pos.length) scene.add(B.glow.build());
if (B.blink.pos.length) { deco.blink = B.blink.build(); scene.add(deco.blink); }
const kit = kitAtlas();
B.kit.build(sharpen(new THREE.MeshLambertMaterial({ map: kit.map, emissive: 0xffffff, emissiveMap: kit.emi })));
const bt = bladeAtlas();
B.blade.build(sharpen(new THREE.MeshBasicMaterial({ map: bt })));
const fm = B.bladeF.build(sharpen(new THREE.MeshBasicMaterial({ map: bt, transparent: true })));
if (fm) deco.flicker = fm;
if (B.cards.pos.length) { const cm = B.cards.build(clutterAtlas()); scene.add(cm); }
for (const k in B.ring) B.ring[k].bin.build(sharpen(new THREE.MeshLambertMaterial({ map: B.ring[k].tex.map, emissive: 0xffffff, emissiveMap: B.ring[k].tex.emi })));
}
function rooftop(B, x0, z0, w, d, top, st, seed, big) {
// parapet
for (const [dx, dz, sx, sz] of [[0, d / 2, w, 0.12], [0, -d / 2, w, 0.12], [w / 2, 0, 0.12, d], [-w / 2, 0, 0.12, d]]) B.iron.add(G.box, MX(x0 + dx, top + 0.1, z0 + dz, 0, 0, 0, sx, 0.22, sz), "#2c283a");
const r = (k) => hash2(seed, k);
if (st && st.glass) {
B.glow.add(G.box, MX(x0, top + 0.5, z0, 0, 0, 0, w * 0.7, 0.08, d * 0.7), st.trim);
B.iron.add(G.box, MX(x0, top + 0.25, z0, 0, 0, 0, w * 0.68, 0.5, d * 0.68), "#1a1430");
B.iron.add(G.cyl6, MX(x0 + w * 0.2, top + 1.6, z0, 0, 0, 0, 0.08, 3.2, 0.08), "#2a2a36");
B.blink.add(G.sph, MX(x0 + w * 0.2, top + 3.2, z0, 0, 0, 0, 0.22), "#ff3b5c");
return;
}
if (r(1) < (big ? 0.75 : 0.35) && w > 2.4) { // water tank on legs
const tx = x0 + (r(2) - 0.5) * (w - 1.4), tz = z0 + (r(3) - 0.5) * (d - 1.4);
for (const [a, b] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]) B.iron.add(G.box, MX(tx + a, top + 0.3, tz + b, 0, 0, 0, 0.06, 0.6, 0.06), "#24202c");
B.iron.add(GEO.cyl8, MX(tx, top + 1.05, tz, 0, 0, 0, 0.95, 0.9, 0.95), "#5a3e28");
B.iron.add(GEO.cone8, MX(tx, top + 1.68, tz, 0, 0, 0, 1.0, 0.36, 1.0), "#3a2818");
}
const nac = 1 + Math.floor(r(4) * 3);
for (let k = 0; k < nac; k++) { // AC units with a dark fan on top
const ax = x0 + (r(10 + k) - 0.5) * (w - 0.8), az = z0 + (r(20 + k) - 0.5) * (d - 0.8);
B.iron.add(G.box, MX(ax, top + 0.2, az, 0, r(30 + k) * 3, 0, 0.6, 0.4, 0.5), "#6a6e7c");
B.iron.add(G.disc, MX(ax, top + 0.41, az, 0, 0, 0, 0.36), "#1a1a22");
}
if (r(5) < 0.6) { // antenna mast and a blinking light
const ax = x0 + (r(6) - 0.5) * (w - 0.6), az = z0 + (r(7) - 0.5) * (d - 0.6), ah = 1.2 + r(8) * 1.6;
B.iron.add(G.box, MX(ax, top + ah / 2, az, 0, 0, 0, 0.05, ah, 0.05), "#2a2a36");
for (let k = 1; k < 3; k++) B.iron.add(G.box, MX(ax, top + ah * k / 3, az, 0, r(9) * 3, 0, 0.5, 0.03, 0.03), "#2a2a36");
B.blink.add(G.sph, MX(ax, top + ah, az, 0, 0, 0, 0.14), "#ff3b5c");
}
if (r(11) < 0.35) B.iron.add(GEO.dish, MX(x0 + (r(12) - 0.5) * (w - 1), top + 0.45, z0 + (r(13) - 0.5) * (d - 1), -0.9, r(14) * 6, 0, 0.7, 0.3, 0.7), "#8a8e9c");
}
function buildBuildings(gm) {
const B = bins();
for (const b of MAP.buildings || []) {
const st = BSTY[b.style] || BSTY.shop;
let y0 = Infinity;
for (const [dx, dz] of [[0, 0], [b.w, 0], [0, b.h], [b.w, b.h]]) y0 = Math.min(y0, terrainY(b.x + dx, b.y + dz));
const lift = b.style === "shack" ? 0.6 : 0;
const H = b.height || 3, base = y0 - 0.3 + lift, top = base + H;
const faces = FACES(b);
let front = faces[0], best = 1e9;
for (const F of faces) { const dd = roadDist(F.cx, F.cz); if (dd < best) { best = dd; front = F; } }
if (b.front) front = faces.find((F) => F.k === b.front) || front;
const seed = b.x * 17 + b.y * 5;
const doorU = (hash2(seed, 1) - 0.5) * Math.max(0, front.w - 2.4);
const fac = paintFacade(b, faces, front.k, H, st, doorU);
const mat = sharpen(new THREE.MeshLambertMaterial({ map: fac.map, emissive: 0xffffff, emissiveMap: fac.emi }));
const m = new THREE.Mesh(bodyGeo(b.w - 0.1, H, b.h - 0.1, fac.rects), [mat, mat, roofMat, roofMat, mat, mat]);
m.position.set(b.x + b.w / 2, base + H / 2, b.y + b.h / 2);
scene.add(m);
if (lift) for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) B.iron.add(G.box, MX(b.x + b.w / 2 + dx * (b.w / 2 - 0.2), y0 - 0.4, b.y + b.h / 2 + dz * (b.h / 2 - 0.2), 0, 0, 0, 0.15, 1.6, 0.15), "#1a1626");
// neon roof trim (as before)
gm.add(G.box, M4(b.x + b.w / 2, top + 0.03, b.y + b.h - 0.07, 0, b.w - 0.1, 0.06, 0.06), st.trim);
gm.add(G.box, M4(b.x + b.w / 2, top + 0.03, b.y + 0.07, 0, b.w - 0.1, 0.06, 0.06), st.trim);
rooftop(B, b.x + b.w / 2, b.y + b.h / 2, b.w - 0.1, b.h - 0.1, top, st, seed, !st.shack);
if (st.shack) { // corrugated lean-to roof and a lantern string
B.iron.add(G.box, MX(b.x + b.w / 2, top + 0.25, b.y + b.h / 2, 0.18, 0, 0, b.w + 0.4, 0.06, b.h + 0.5), "#6a4a30");
for (let k = 0; k < 6; k++) B.glow.add(G.sph, MX(front.cx + front.tx * (k - 2.5) * 0.5 + front.nx * 0.5, top - 0.25 - Math.sin((k / 5) * Math.PI) * 0.25, front.cz + front.tz * (k - 2.5) * 0.5 + front.nz * 0.5, 0, 0, 0, 0.12), ["#ffcf6b", "#ff2ec4", "#22e8ff"][k % 3]);
POOLS.push([front.cx + front.nx * 1.2, base, front.cz + front.nz * 1.2, 1.8, "#ffb060"]);
continue;
}
if (st.wh) { // warehouse: loading dock, floodlights, hazard bollards and a rooftop sign
B.iron.add(G.box, faceM(front, doorU, base + 0.25, 0.7, 0, 0, Math.min(4, front.w - 0.6), 0.5, 1.2), "#4a4e56");
for (let k = -1; k <= 1; k += 2) {
B.iron.add(G.box, faceM(front, doorU + k * 1.9, base + 0.45, 1.45, 0, 0, 0.16, 0.9, 0.16), "#ffd23f");
B.iron.add(G.box, faceM(front, doorU + k * 1.6, base + 2.9, 0.25, 0, 0, 0.35, 0.18, 0.3), "#2a2a36");
B.glow.add(G.box, faceM(front, doorU + k * 1.6, base + 2.8, 0.3, 0, 0, 0.3, 0.05, 0.25), "#fff2c8");
}
gm.add(G.box, faceM(front, doorU, base + 2.55, 0.06, 0, 0, Math.min(3.2, front.w - 1), 0.05, 0.05), st.trim);
B.iron.add(G.box, MX(b.x + b.w / 2, top + 0.5, b.y + b.h / 2, 0, front.ry, 0, 2.6, 0.9, 0.12), "#14101c");
gm.add(G.box, MX(b.x + b.w / 2, top + 0.5, b.y + b.h / 2, 0, front.ry, 0, 2.4, 0.06, 0.16), "#22e8ff");
gm.add(G.box, MX(b.x + b.w / 2, top + 0.86, b.y + b.h / 2, 0, front.ry, 0, 2.4, 0.06, 0.16), "#ff2ec4");
POOLS.push([front.cx + front.tx * doorU + front.nx * 1.8, base, front.cz + front.tz * doorU + front.nz * 1.8, 3.2, "#fff0c8"]);
continue;
}
if (st.glass) { // corp: glowing corner piers and a lit lobby canopy
for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) gm.add(G.box, M4(b.x + b.w / 2 + sx * (b.w / 2 - 0.05), base + H / 2, b.y + b.h / 2 + sz * (b.h / 2 - 0.05), 0, 0.08, H, 0.08), st.trim);
B.iron.add(G.box, faceM(front, doorU, base + 1.7, 0.6, 0, 0, 2.4, 0.12, 1.2), "#2a2244");
B.glow.add(G.box, faceM(front, doorU, base + 1.63, 0.6, 0, 0, 2.3, 0.03, 1.1), "#e0d0ff");
POOLS.push([front.cx + front.tx * doorU + front.nx * 1.4, base, front.cz + front.tz * doorU + front.nz * 1.4, 2.4, "#c8b0ff"]);
continue;
}
if (st.casino) { // casino: marquee canopy with bulbs, gold columns, a red carpet and rooftop spotlights
const cw = Math.min(5.4, front.w - 0.8);
B.iron.add(G.box, faceM(front, doorU, base + 2.3, 0.9, 0, 0, cw, 0.32, 1.8), "#1a0a24");
gm.add(G.box, faceM(front, doorU, base + 2.16, 0.9, 0, 0, cw - 0.1, 0.04, 1.7), "#ffd23f");
gm.add(G.box, faceM(front, doorU, base + 2.46, 1.79, 0, 0, cw, 0.08, 0.04), "#ff2ec4");
for (let k = 0; k < 18; k++) B.blink.add(G.sph, faceM(front, doorU - cw / 2 + 0.15 + (k * (cw - 0.3)) / 17, base + 2.3, 1.82, 0, 0, 0, 0.07), k % 2 ? "#fff4c0" : "#ffd23f");
for (let k = 0; k < 6; k++) for (const e of [-1, 1]) B.glow.add(G.sph, faceM(front, doorU + e * (cw / 2 - 0.02), base + 2.3, 0.9 - 0.75 + k * 0.3, 0, 0, 0, 0.07), "#fff4c0");
for (const e of [-1, 1]) { B.iron.add(GEO.cyl8, faceM(front, doorU + e * (cw / 2 - 0.25), base + 1.07, 1.65, 0, 0, 0.22, 2.15, 0.22), "#b08820"); gm.add(G.box, faceM(front, doorU + e * (cw / 2 - 0.25), base + 1.07, 1.78, 0, 0, 0.05, 2.0, 0.03), "#fff4c0"); }
B.iron.add(G.box, faceM(front, doorU, base + 0.03, 1.4, 0, 0, 1.6, 0.04, 2.6), "#a01030");
gm.add(G.box, faceM(front, doorU, base + 0.06, 1.4, 0, 0, 1.7, 0.02, 0.04), "#ffd23f");
for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) gm.add(G.box, M4(b.x + b.w / 2 + sx * (b.w / 2 - 0.05), base + H / 2, b.y + b.h / 2 + sz * (b.h / 2 - 0.05), 0, 0.1, H, 0.1), sx * sz > 0 ? "#ff2ec4" : "#22e8ff");
for (const e of [-1, 1]) { B.iron.add(G.box, MX(b.x + b.w / 2 + e * (b.w / 2 - 0.6), top + 0.25, b.y + b.h / 2, 0, 0, 0, 0.4, 0.5, 0.4), "#2a2a36"); B.glow.add(G.sph, MX(b.x + b.w / 2 + e * (b.w / 2 - 0.6), top + 0.6, b.y + b.h / 2, 0, 0, 0, 0.2), "#fff8e0"); }
POOLS.push([front.cx + front.tx * doorU + front.nx * 2.2, base, front.cz + front.tz * doorU + front.nz * 2.2, 3.6, "#ff8ad8"]);
POOLS.push([front.cx + front.tx * doorU + front.nx * 1.2, base, front.cz + front.tz * doorU + front.nz * 1.2, 2.6, "#ffd23f"]);
continue;
}
if (st.pawn) { // the pawnbroker's three golden balls on a bracket, and bars across the display windows
const u = (front.w / 2 - 0.35) * (doorU > 0 ? -1 : 1);
B.iron.add(G.box, faceM(front, u, base + 2.55, 0.45, 0, 0, 0.06, 0.06, 0.9), "#2a2a36");
for (const [du, dy] of [[-0.2, 0], [0.2, 0], [0, -0.32]]) B.glow.add(G.sph, faceM(front, u + du, base + 2.25 + dy, 0.85, 0, 0, 0, 0.17), "#ffcc33");
for (let k = 0; k < Math.floor(front.w / 0.28); k++) { const uu = -front.w / 2 + 0.2 + k * 0.28; if (Math.abs(uu - doorU) < 0.55) continue; B.iron.add(G.box, faceM(front, uu, base + 0.95, 0.07, 0, 0, 0.03, 1.15, 0.03), "#1a1620"); }
POOLS.push([front.cx + front.tx * doorU + front.nx * 1.6, base, front.cz + front.tz * doorU + front.nz * 1.6, 2.4, "#ffb060"]);
}
// awning over the storefront, striped in the building's colours
const aw = front.w - 0.5, n = Math.max(3, Math.round(aw / 0.36)), sw = aw / n;
const ad = st.pawn ? 0.36 : 0.8, ay = st.pawn ? 2.05 : 1.78; // the pawn shop's awning is a stub so its display window shows
for (let k = 0; k < n; k++) B.iron.add(G.box, faceM(front, -aw / 2 + sw * (k + 0.5), base + ay, ad * 0.48, 0.42, 0, sw + 0.005, 0.05, ad), st.awn[k % 2]);
B.iron.add(G.box, faceM(front, 0, base + ay - 0.18, ad * 0.92, 0, 0, aw, 0.12, 0.04), st.awn[0]);
// the door: a lit neon frame and a step
gm.add(G.box, faceM(front, doorU - 0.4, base + 0.65, 0.04, 0, 0, 0.05, 1.2, 0.05), st.trim);
gm.add(G.box, faceM(front, doorU + 0.4, base + 0.65, 0.04, 0, 0, 0.05, 1.2, 0.05), st.trim);
gm.add(G.box, faceM(front, doorU, base + 1.27, 0.04, 0, 0, 0.85, 0.05, 0.05), st.trim);
B.iron.add(G.box, faceM(front, doorU, base + 0.32, 0.25, 0, 0, 1.0, 0.1, 0.5), "#3a3646");
POOLS.push([front.cx + front.tx * doorU + front.nx * 1.3, base + 0.3, front.cz + front.tz * doorU + front.nz * 1.3, 2.1, "#ffc890"]);
// blade sign at a front corner (some flicker)
if (H > 2.6 && st.blades) {
const word = st.blades[seed % st.blades.length], wi = BLADE.indexOf(word);
const u = (front.w / 2 - 0.45) * (hash2(seed, 2) < 0.5 ? -1 : 1), y = base + Math.min(H - 0.9, 2.6);
const bh = Math.min(1.6, H - 1.4);
B.iron.add(G.box, faceM(front, u, y, 0.45, 0, 0, 0.1, bh + 0.1, 0.72), "#14101c");
B.iron.add(G.box, faceM(front, u, y + bh / 2 + 0.1, 0.25, 0, 0, 0.04, 0.04, 0.5), "#2a2a36");
const r = [(wi * 32 + 2) / 512, 0.01, (wi * 32 + 30) / 512, 0.99];
const bin = hash2(seed, 5) < 0.35 ? B.bladeF : B.blade;
for (const side of [-1, 1]) bin.add(new THREE.PlaneGeometry(0.62, bh), faceM(front, u + side * 0.056, y, 0.45, 0, 0, 1, 1, 1).multiply(new THREE.Matrix4().makeRotationY(side * Math.PI / 2)), r);
}
// fire escape on a side wall
const side = faces.find((F) => F !== front && F.k !== ({ S: "N", N: "S", E: "W", W: "E" })[front.k] && F.w > 2.6);
if (st.fire && side && H > 3.3) {
const L = Math.min(1.8, side.w - 0.6), u0 = (hash2(seed, 6) - 0.5) * (side.w - L - 0.4);
let prev = null;
for (let y = base + 1.9; y < top - 0.5; y += 1.35) {
B.iron.add(G.box, faceM(side, u0, y, 0.32, 0, 0, L, 0.05, 0.62), "#1c1a24");
B.iron.add(G.box, faceM(side, u0, y + 0.42, 0.62, 0, 0, L, 0.03, 0.03), "#24222e");
for (const e of [-L / 2, L / 2]) B.iron.add(G.box, faceM(side, u0 + e, y + 0.21, 0.62, 0, 0, 0.03, 0.42, 0.03), "#24222e");
if (prev != null) B.iron.add(G.box, faceM(side, u0, (y + prev) / 2, 0.3, 0, Math.atan2(1.35, L * 0.8), Math.hypot(1.35, L * 0.8), 0.04, 0.3), "#1c1a24");
prev = y;
}
if (prev != null) B.iron.add(G.box, faceM(side, u0 + L / 2 - 0.2, base + 1.4, 0.5, 0, 0, 0.3, 0.9, 0.03), "#1c1a24");
}
// wall AC units hanging off the other walls
for (const F of faces) {
if (F === front) continue;
const n = Math.floor(hash2(seed, F.k.charCodeAt(0)) * 3);
for (let k = 0; k < n; k++) {
const u = (hash2(seed + k, F.k.charCodeAt(0) * 3) - 0.5) * (F.w - 1), y = base + 2 + hash2(k, seed) * Math.max(0.1, H - 2.8);
B.kit.add(kitBox(0.55, 0.4, 0.36, [K.metal, K.metal, K.metal, K.metal, K.ac, K.metal]), faceM(F, u, y, 0.2, 0, 0, 1, 1, 1));
}
}
}
}

// --- clutter: per-district props hugging walls, buildings and junk ---
function clutterAtlas() {
const c = newCanvas(512, 512), x = c.getContext("2d");
const cell = (i, fn) => { x.save(); x.translate((i % 4) * 128, Math.floor(i / 4) * 128); fn(x); x.restore(); };
cell(0, (x) => { // bike
for (const wx of [30, 98]) { x.strokeStyle = INK; x.lineWidth = 7; x.beginPath(); x.arc(wx, 100, 22, 0, 7); x.stroke(); x.strokeStyle = "#3a3a46"; x.lineWidth = 3; x.beginPath(); x.arc(wx, 100, 22, 0, 7); x.stroke(); }
inkLine(x, [[30, 100], [56, 70], [86, 70], [98, 100]], 4, "#ff2ec4"); inkLine(x, [[56, 70], [64, 100], [86, 70]], 4, "#ff2ec4"); inkLine(x, [[52, 62], [62, 62]], 4, "#1a1a22"); inkLine(x, [[86, 70], [84, 56], [94, 52]], 3, "#2a2a36");
});
cell(1, (x) => { // scooter
for (const wx of [28, 100]) { x.fillStyle = INK; x.beginPath(); x.arc(wx, 110, 14, 0, 7); x.fill(); x.fillStyle = "#4a4a50"; x.beginPath(); x.arc(wx, 110, 5, 0, 7); x.fill(); }
inkPoly(x, [[24, 100], [40, 78], [78, 80], [104, 100], [70, 106], [34, 106]], "#22a8c8", 3); inkLine(x, [[96, 96], [90, 52], [100, 48]], 4, "#2a2a36"); glowLine(x, [[98, 60], [106, 60]], 3, "#ffe6a0"); inkPoly(x, [[44, 78], [70, 78], [68, 72], [46, 72]], "#1a1a22", 2);
});
const board = (t1, t2, col) => (x) => { inkPoly(x, [[30, 126], [44, 30], [84, 30], [98, 126], [90, 126], [80, 40], [48, 40], [38, 126]], "#2a2430", 3); inkPoly(x, [[40, 104], [48, 36], [80, 36], [88, 104]], "#14101c", 3); x.font = '900 13px "Arial Black", Impact, sans-serif'; x.textAlign = "center"; x.fillStyle = col; x.fillText(t1, 64, 62); x.font = "bold 9px monospace"; x.fillStyle = "#e8e4f4"; x.fillText(t2, 64, 80); x.fillText("→", 64, 94); };
cell(2, board("RAMEN", "hot. mostly", "#ff8a3c"));
cell(3, board("GPUs", "no questions", "#22e8ff"));
cell(4, board("PSYCHIC", "$5 / bad news", "#b44dff"));
cell(5, (x) => { inkPoly(x, [[40, 126], [40, 60], [88, 60], [88, 126]], "#a01a2a", 3); inkPoly(x, [[46, 68], [82, 68], [82, 92], [46, 92]], "#d8d0b0", 2); x.fillStyle = "#1a1418"; x.font = "bold 7px monospace"; x.textAlign = "center"; x.fillText("DAILY", 64, 78); x.fillText("HERALD", 64, 87); }); // news box
cell(6, (x) => { inkPoly(x, [[20, 70], [106, 70], [96, 106], [30, 106]], "#7a8090", 3); for (let k = 30; k < 100; k += 10) inkLine(x, [[k, 72], [k + 2, 104]], 1, "#4a4e58"); inkLine(x, [[106, 70], [116, 54]], 3, "#2a2a36"); for (const wx of [36, 92]) { x.fillStyle = INK; x.beginPath(); x.arc(wx, 116, 7, 0, 7); x.fill(); } inkPoly(x, [[40, 66], [60, 56], [74, 66]], "#3a2a2a", 2); }); // shopping cart
cell(7, (x) => { inkPoly(x, [[24, 126], [34, 30], [96, 36], [100, 126]], "#c8b8a0", 3); for (let k = 0; k < 5; k++) { x.fillStyle = "rgba(120,80,60,.4)"; x.beginPath(); x.arc(40 + k * 12, 60 + (k % 2) * 30, 6, 0, 7); x.fill(); } }); // mattress
const t = nearestTex(c);
return t;
}
const CLUT = {
m: [["vend", 2], ["crates", 2], ["trash", 2], ["bike", 1.4], ["board", 1], ["hydrant", 0.7], ["newsbox", 0.6]],
c: [["crt", 3], ["spool", 2], ["candles", 2.4], ["crates", 1], ["trash", 0.6]],
s: [["crates", 2], ["barrel", 2.2], ["trash", 2], ["scooter", 1], ["board", 0.8], ["mattress", 0.6]],
y: [["tires", 3], ["barrel", 2.5], ["crates", 1.6], ["cone", 1.2], ["cart", 0.6]],
w: [["barrel", 2.4], ["cone", 2.4], ["tires", 1.6], ["crates", 1.4]],
p: [["bench", 2.5], ["bollard", 3], ["kiosk", 1.2], ["vend", 0.6]],
};
const CLUT_P = { m: 0.22, c: 0.16, s: 0.22, y: 0.18, w: 0.12, p: 0.09 };
function avoidList() {
const A = [];
for (const o of MAP.objects || []) A.push([o.x + 0.5, o.y + 0.5]);
for (const n of MAP.npcs || []) A.push([n.x + 0.5, n.y + 0.5]);
for (const g of MAP.gates || []) for (const [x, y] of g.tiles) A.push([x + 0.5, y + 0.5]);
if (MAP.spawn) A.push([MAP.spawn[0] + 0.5, MAP.spawn[1] + 0.5]);
return A;
}
function buildClutter() {
const B = bins(), W = MAP.w, H = MAP.h, A = avoidList();
const blocked = (x, y) => { const l = legend(x, y); return !l.walk || l.wall || l.tree || l.rock; };
const pick = (list, r) => { const tot = list.reduce((a, v) => a + v[1], 0); let k = r * tot; for (const it of list) { k -= it[1]; if (k <= 0) return it[0]; } return list[0][0]; };
for (let y = 3; y < H - 3; y++) for (let x = 3; x < W - 3; x++) {
const l = legend(x, y), dd = distAt(x, y);
if (!l.walk || l.water || tileAt(x, y) === "b" || tileAt(x, y) === "D") continue;
if (hash2(x * 41, y * 23) > (CLUT_P[dd] || 0.1)) continue;
let dir = null;
for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) if (blocked(x + dx, y + dy)) { dir = [dx, dy]; break; }
if (!dir && dd !== "p") continue;
const cx = x + 0.5 + (dir ? dir[0] * 0.22 : 0), cz = y + 0.5 + (dir ? dir[1] * 0.22 : 0);
if (roadDist(cx, cz) < 0.35) continue;
if (A.some((a) => Math.hypot(a[0] - cx, a[1] - cz) < 1.7)) continue;
const ry = dir ? Math.atan2(-dir[0], -dir[1]) : hash2(x, y) * 6.3, h0 = terrainY(cx, cz), r = (k) => hash2(x * 13 + k, y * 7 - k);
const kind = pick(CLUT[dd] || CLUT.m, r(1));
placeProp(B, kind, cx, h0, cz, ry, r);
}
}
function placeProp(B, kind, x, y, z, ry, r) {
const f = (dx, dz) => [x + Math.cos(ry) * dx + Math.sin(ry) * dz, z - Math.sin(ry) * dx + Math.cos(ry) * dz]; // local -> world
if (kind === "vend") {
const front = r(2) < 0.5 ? K.vendA : K.vendB;
B.kit.add(kitBox(0.8, 1.6, 0.6, [K.vendS, K.vendS, K.metal, K.metal, front, K.vendS]), MX(x, y + 0.8, z, 0, ry, 0, 1, 1, 1));
const [px, pz] = f(0, 0.9); POOLS.push([px, y, pz, 1.2, front === K.vendA ? "#ff4ed0" : "#38e8ff"]);
} else if (kind === "crates") {
const n = 1 + Math.floor(r(3) * 3);
for (let k = 0; k < n; k++) { const s = 0.5 + r(4 + k) * 0.15, [px, pz] = f((k % 2) * 0.55 - 0.2, 0); const rect = r(7 + k) < 0.4 ? K.crate2 : K.crate; B.kit.add(kitBox(s, s, s, [rect, rect, rect, rect, rect, rect]), MX(px, y + s / 2 + (k > 1 ? 0.5 : 0), pz, 0, ry + r(9 + k) * 0.5, 0, 1, 1, 1)); }
} else if (kind === "trash") {
const n = 2 + Math.floor(r(3) * 3);
for (let k = 0; k < n; k++) { const [px, pz] = f((r(10 + k) - 0.5) * 0.9, (r(20 + k) - 0.5) * 0.4); B.iron.add(G.sph, MX(px, y + 0.14, pz, 0, r(k) * 3, 0, 0.42, 0.32, 0.38), ["#15151c", "#1c2a1a", "#22182a"][k % 3]); }
if (r(5) < 0.5) { const [px, pz] = f(0.5, 0); B.iron.add(GEO.cyl8, MX(px, y + 0.3, pz, 0, 0, 0, 0.42, 0.6, 0.42), "#3a4a3a"); }
} else if (kind === "hydrant") {
B.iron.add(GEO.cyl8, MX(x, y + 0.25, z, 0, 0, 0, 0.22, 0.5, 0.22), "#c02a2a"); B.iron.add(G.sph, MX(x, y + 0.5, z, 0, 0, 0, 0.24), "#c02a2a"); B.iron.add(G.box, MX(x, y + 0.32, z, 0, ry, 0, 0.36, 0.08, 0.08), "#8a1a1a");
} else if (kind === "barrel") {
const n = 1 + Math.floor(r(3) * 2);
for (let k = 0; k < n; k++) { const [px, pz] = f(k * 0.5 - 0.2, (r(k) - 0.5) * 0.3); const col = ["#3a5a7a", "#7a3a22", "#5a6a2a", "#2a2a34"][Math.floor(r(6 + k) * 4)]; B.iron.add(GEO.cyl8, MX(px, y + 0.38, pz, 0, 0, 0, 0.44, 0.76, 0.44), col); B.iron.add(GEO.cyl8, MX(px, y + 0.5, pz, 0, 0, 0, 0.46, 0.04, 0.46), shade(col, 0.6)); }
if (r(8) < 0.25) { const [px, pz] = f(-0.2, 0); B.glow.add(G.sph, MX(px, y + 0.82, pz, 0, 0, 0, 0.28, 0.12, 0.28), "#ff8a3c"); POOLS.push([px, y, pz, 1.1, "#ff8a3c"]); }
} else if (kind === "tires") {
const n = 2 + Math.floor(r(3) * 3);
for (let k = 0; k < n; k++) B.iron.add(GEO.torus, MX(x + (r(30) - 0.5) * 0.1, y + 0.12 + k * 0.22, z, 0, r(k) * 3, 0, 1, 1.4, 1), "#16141a");
} else if (kind === "cone") {
for (let k = 0; k < 1 + Math.floor(r(3) * 3); k++) { const [px, pz] = f((k - 1) * 0.45, (r(k) - 0.5) * 0.3); B.iron.add(GEO.cone8, MX(px, y + 0.25, pz, 0, 0, 0, 0.3, 0.5, 0.3), "#ff6a1a"); B.iron.add(GEO.cyl8, MX(px, y + 0.27, pz, 0, 0, 0, 0.22, 0.07, 0.22), "#f0f0f0"); B.iron.add(G.box, MX(px, y + 0.02, pz, 0, 0, 0, 0.36, 0.04, 0.36), "#1a1a1a"); }
} else if (kind === "crt") {
for (let k = 0; k < 1 + Math.floor(r(3) * 2); k++) { const [px, pz] = f(k * 0.5 - 0.2, 0); B.kit.add(kitBox(0.45, 0.36, 0.4, [K.metal, K.metal, K.metal, K.metal, K.crt, K.metal]), MX(px, y + 0.18 + (k > 0 && r(5) < 0.5 ? 0.36 : 0), pz, 0, ry + (r(k) - 0.5) * 0.6, 0, 1, 1, 1)); }
} else if (kind === "spool") {
B.iron.add(GEO.cyl8, MX(x, y + 0.35, z, Math.PI / 2, ry, 0, 0.75, 0.12, 0.75), "#6a4a2a"); B.iron.add(GEO.cyl8, MX(x, y + 0.35, z, Math.PI / 2, ry, 0, 0.5, 0.4, 0.5), "#2a8a4a");
} else if (kind === "candles") {
for (let k = 0; k < 3 + Math.floor(r(3) * 4); k++) { const [px, pz] = f((r(10 + k) - 0.5) * 0.8, (r(20 + k) - 0.5) * 0.5), h = 0.1 + r(30 + k) * 0.15; B.iron.add(GEO.cyl8, MX(px, y + h / 2, pz, 0, 0, 0, 0.06, h, 0.06), "#e8e0c8"); B.glow.add(G.sph, MX(px, y + h + 0.04, pz, 0, 0, 0, 0.05, 0.08, 0.05), k % 2 ? "#ffcf6b" : "#a6ff2e"); }
POOLS.push([x, y, z, 0.9, "#ffcf6b"]);
} else if (kind === "bench") {
B.iron.add(G.box, MX(x, y + 0.42, z, 0, ry, 0, 1.4, 0.08, 0.42), "#6a6488"); for (const e of [-0.55, 0.55]) { const [px, pz] = f(e, 0); B.iron.add(G.box, MX(px, y + 0.2, pz, 0, ry, 0, 0.08, 0.4, 0.36), "#4a4466"); }
} else if (kind === "bollard") {
B.iron.add(GEO.cyl8, MX(x, y + 0.4, z, 0, 0, 0, 0.2, 0.8, 0.2), "#5a5478"); B.glow.add(GEO.cyl8, MX(x, y + 0.72, z, 0, 0, 0, 0.21, 0.08, 0.21), "#b44dff"); POOLS.push([x, y, z, 0.8, "#b44dff"]);
} else if (kind === "kiosk") {
B.kit.add(kitBox(0.6, 1.5, 0.35, [K.metal, K.metal, K.metal, K.metal, K.kiosk, K.metal]), MX(x, y + 0.75, z, 0, ry, 0, 1, 1, 1)); const [px, pz] = f(0, 0.7); POOLS.push([px, y, pz, 1.1, "#b44dff"]);
} else {
const cell = { bike: 0, scooter: 1, board: 2 + Math.floor(r(4) * 3), newsbox: 5, cart: 6, mattress: 7 }[kind];
if (cell == null) return;
const s = kind === "board" ? 1.0 : kind === "mattress" ? 1.5 : kind === "newsbox" ? 0.9 : 1.25;
B.cards.add(cell, x, y - 0.02, z, s, s, ry, false);
}
}

// --- street lamps, utility poles and the cables between them ---
const LAMPC = { m: "#ffd9a0", p: "#e8dcff", s: "#ffc87a", c: "#b8ffb0", y: "#ffb060", w: "#ffb060" };
const LAMPS = [];
function buildStreetFurniture() {
const B = bins(), A = avoidList();
const ok = (x, z) => { const t = legend(Math.floor(x), Math.floor(z)); return t.walk && !t.water && tileAt(Math.floor(x), Math.floor(z)) !== "b" && !inBuilding(x, z, 0.4) && !A.some((a) => Math.hypot(a[0] - x, a[1] - z) < 1.4); };
for (const r of MAP.roads || []) {
if (r.kind === "bridge") continue;
const pts = catmull(r.pts, 24);
let acc = 0, side = 1, poles = [];
const every = r.kind === "street" ? 7.5 : r.kind === "alley" ? 6 : 10;
for (let i = 1; i < pts.length; i++) {
const [ax, az] = pts[i - 1], [bx, bz] = pts[i], L = Math.hypot(bx - ax, bz - az) || 1e-3;
acc += L;
if (acc < every) continue;
acc = 0;
const ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz, nz = ux, dd = distAt(bx, bz);
side = -side;
const off = r.w / 2 + 0.55;
const lx = bx + nx * off * side, lz = bz + nz * off * side;
if (ok(lx, lz) && roadDist(lx, lz) > 0.2) {
const y = terrainY(lx, lz), tall = dd === "c" ? 1.6 : 3.1, col = LAMPC[dd] || LAMPC.m;
const ax2 = -nx * side, az2 = -nz * side; // the arm reaches over the road
B.iron.add(G.box, MX(lx, y + tall / 2, lz, 0, 0, 0, 0.09, tall, 0.09), "#24222e");
B.iron.add(G.box, MX(lx, y + 0.1, lz, 0, 0, 0, 0.22, 0.2, 0.22), "#24222e");
const hx = lx + ax2 * 0.7, hz = lz + az2 * 0.7;
if (dd !== "c") { B.iron.add(G.box, MX(lx + ax2 * 0.35, y + tall, lz + az2 * 0.35, 0, Math.atan2(ax2, az2), 0, 0.05, 0.05, 0.75), "#24222e"); B.iron.add(G.box, MX(hx, y + tall - 0.04, hz, 0, Math.atan2(ax2, az2), 0, 0.26, 0.1, 0.4), "#2a2834"); B.glow.add(G.box, MX(hx, y + tall - 0.1, hz, 0, Math.atan2(ax2, az2), 0, 0.2, 0.03, 0.32), col); }
else B.glow.add(G.box, MX(lx, y + tall + 0.12, lz, 0, 0, 0, 0.16, 0.22, 0.16), col);
const gx = dd === "c" ? lx : hx, gz = dd === "c" ? lz : hz;
LAMPS.push([gx, y + (dd === "c" ? tall + 0.1 : tall - 0.12), gz, col, y]);
POOLS.push([gx, y, gz, dd === "c" ? 1.4 : 2.3, col]);
}
// utility poles on the other side in the grubby districts, cables strung between
if ("mswy".includes(dd)) {
const px = bx - nx * (off + 0.2) * side, pz = bz - nz * (off + 0.2) * side;
if (ok(px, pz) && roadDist(px, pz) > 0.2) {
const y = terrainY(px, pz), ph = 4.4, a = Math.atan2(ux, uz);
B.iron.add(G.box, MX(px, y + ph / 2, pz, 0, a, 0, 0.12, ph, 0.12), "#3a2a20");
B.iron.add(G.box, MX(px, y + ph - 0.3, pz, 0, a, 0, 1.2, 0.08, 0.08), "#3a2a20");
if (hash2(px * 9, pz) < 0.4) B.iron.add(GEO.cyl8, MX(px + nx * 0.25, y + ph - 0.8, pz + nz * 0.25, 0, 0, 0, 0.32, 0.5, 0.32), "#5a5e6a");
const tops = [-0.5, 0, 0.5].map((k) => [px + Math.cos(a) * k, y + ph - 0.28, pz - Math.sin(a) * k]);
const prev = poles.length ? poles[poles.length - 1] : null;
if (prev && Math.hypot(prev[0][0] - px, prev[0][2] - pz) < 18) for (let k = 0; k < 3; k++) cable(B, prev[k], tops[k], 0.45 + k * 0.08, dd === "s" && k === 1 ? "lantern" : null);
poles.push(tops);
// a drop to the nearest building roof: the overhead spaghetti
for (const b of MAP.buildings || []) {
const bx2 = Math.max(b.x, Math.min(b.x + b.w, px)), bz2 = Math.max(b.y, Math.min(b.y + b.h, pz)), dist = Math.hypot(bx2 - px, bz2 - pz);
if (dist > 0.5 && dist < 9) { cable(B, tops[0], [bx2, terrainY(bx2, bz2) - 0.3 + (b.height || 3) - 0.2, bz2], 0.6, null); break; }
}
}
}
}
}
}
// a sagging cable as a chain of thin boxes (optionally hung with lanterns)
function cable(B, a, b, sag, lantern) {
const N = 7;
let p0 = a;
for (let i = 1; i <= N; i++) {
const t = i / N, p1 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - Math.sin(t * Math.PI) * sag, a[2] + (b[2] - a[2]) * t];
const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2], L = Math.hypot(dx, dy, dz);
const m = new THREE.Matrix4().lookAt(new THREE.Vector3(0, 0, 0), new THREE.Vector3(dx, dy, dz), new THREE.Vector3(0, 1, 0));
m.setPosition((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2);
m.scale(new THREE.Vector3(0.022, 0.022, L));
B.iron.add(G.box, m, "#0c0a10");
if (lantern && i < N) B.glow.add(G.sph, MX(p1[0], p1[1] - 0.12, p1[2], 0, 0, 0, 0.13), ["#ffcf6b", "#ff2ec4", "#22e8ff", "#a6ff2e"][i % 4]);
p0 = p1;
}
}

// --- the edge of the world: canal, overpass, wreck walls, freight yard, city ---
function ringFacade(style) {
const c = newCanvas(64, 64), x = c.getContext("2d"), e = newCanvas(64, 64), q = e.getContext("2d");
q.fillStyle = "#000"; q.fillRect(0, 0, 64, 64);
const S = { mk: ["#2a2240", 16, 12, 0.42, ["#ffcf6b", "#ff2ec4", "#22e8ff", "#b8b0ff"]], dc: ["#141a1c", 8, 32, 0.5, ["#a6ff2e", "#3dffb4"]], sl: ["#3a3a3e", 16, 10, 0.5, ["#ffcf6b", "#ff9a5a"]], in: ["#3a2a24", 32, 20, 0.25, ["#ffb060"]], cp: ["#1e1840", 8, 6, 0.55, ["#c8b8ff", "#9fb4ff"]] }[style];
const [wall, fh, ww, p, lit] = S;
x.fillStyle = wall; x.fillRect(0, 0, 64, 64);
for (let yy = 0; yy < 64; yy++) for (let xx = 0; xx < 64; xx++) if (hash2(xx + style.length * 50, yy) < 0.15) { x.fillStyle = "rgba(0,0,0,.25)"; x.fillRect(xx, yy, 1, 1); }
if (style === "sl") for (let xx = 0; xx < 64; xx += 3) { x.fillStyle = "rgba(0,0,0,.25)"; x.fillRect(xx, 0, 1, 64); }
for (let yy = 3; yy < 64; yy += fh) {
x.fillStyle = "rgba(255,255,255,.07)"; x.fillRect(0, yy - 3, 64, 1);
for (let xx = 2; xx < 62; xx += ww + 4) {
const on = hash2(xx * 7 + style.length, yy) < p, col = lit[Math.floor(hash2(xx, yy * 3) * lit.length)];
const h = style === "dc" ? 2 : Math.min(fh - 5, 9);
x.fillStyle = on ? col : "#0c0a16"; x.fillRect(xx, yy, Math.min(ww, 60 - xx), h);
if (on) { q.fillStyle = shade(col, 0.75); q.fillRect(xx, yy, Math.min(ww, 60 - xx), h); }
}
}
if (style === "cp") { x.fillStyle = "rgba(180,77,255,.6)"; x.fillRect(0, 0, 64, 1); q.fillStyle = "#6a2a9a"; q.fillRect(0, 0, 64, 1); }
x.fillStyle = "#14101c"; x.fillRect(0, 63, 2, 1); // roof sample pixel (uv 0,0)
return { map: nearestTex(c, true), emi: nearestTex(e, true) };
}
const RING_STYLE = { m: "mk", c: "dc", s: "sl", y: "in", w: "in", p: "cp" };
function ringBlock(x, z, w, d, h, style, y0) {
const B = bins();
if (!B.ring[style]) B.ring[style] = { bin: new TexBin(), tex: ringFacade(style) };
const g = sizedBox(w, h, d, 4), uv = g.attributes.uv;
for (const f of [2, 3]) for (let k = 0; k < 4; k++) uv.setXY(f * 4 + k, 0.001, 0.001);
B.ring[style].bin.add(g, MX(x, y0 + h / 2, z, 0, 0, 0, 1, 1, 1));
g.dispose();
const seed = Math.floor(x * 13 + z * 7);
rooftop(B, x, z, w, d, y0 + h, style === "cp" ? { glass: true, trim: "#b44dff" } : null, seed, h < 12);
// a few signs facing the map
if (hash2(seed, 77) < 0.3) { const cx = MAP.w / 2 - x, cz = MAP.h / 2 - z, L = Math.hypot(cx, cz); B.glow.add(G.box, MX(x + (cx / L) * (w / 2 + 0.05), y0 + h * (0.4 + hash2(seed, 78) * 0.4), z + (cz / L) * (d / 2 + 0.05), 0, Math.atan2(cx, cz), 0, Math.min(w, d) * 0.7, 0.3, 0.05), NEON[seed & 3]); }
}
function buildEdges() {
const W = MAP.w, H = MAP.h, B = bins();
const concrete = new THREE.MeshLambertMaterial({ color: 0x3a3646 });
// a skirt down the map's own edge so no gap shows under the terrain
const sp = [], S = W + 1;
const edgeV = [];
for (let x = 0; x <= W; x++) edgeV.push([x, 0, HC[x]]);
for (let z = 0; z <= H; z++) edgeV.push([W, z, HC[z * S + W]]);
for (let x = W; x >= 0; x--) edgeV.push([x, H, HC[H * S + x]]);
for (let z = H; z >= 0; z--) edgeV.push([0, z, HC[z * S]]);
for (let i = 0; i < edgeV.length - 1; i++) { const [ax, az, ay] = edgeV[i], [bx, bz, by] = edgeV[i + 1]; sp.push(ax, ay, az, bx, by, bz, ax, -1.3, az, bx, by, bz, bx, -1.3, bz, ax, -1.3, az); }
const sg = new THREE.BufferGeometry(); sg.setAttribute("position", new THREE.Float32BufferAttribute(sp, 3)); sg.computeVertexNormals();
scene.add(new THREE.Mesh(sg, new THREE.MeshLambertMaterial({ color: 0x241e30, side: THREE.DoubleSide })));
// outer ground: worn asphalt that falls off into the fog
const ac = newCanvas(64, 64), ax = ac.getContext("2d");
for (let yy = 0; yy < 64; yy++) for (let xx = 0; xx < 64; xx++) { const n = hash2(xx + 300, yy + 700); ax.fillStyle = n < 0.2 ? "#1c1828" : n > 0.85 ? "#3a3448" : "#2a2438"; ax.fillRect(xx, yy, 1, 1); }
ax.strokeStyle = "#141020"; ax.lineWidth = 1; for (let k = 0; k < 5; k++) { ax.beginPath(); ax.moveTo(hash2(k, 1) * 64, hash2(k, 2) * 64); ax.lineTo(hash2(k, 3) * 64, hash2(k, 4) * 64); ax.stroke(); }
const at = nearestTex(ac, true);
const gmat = sharpen(new THREE.MeshLambertMaterial({ map: at }));
const gb = new TexBin();
const plane = (x0, z0, x1, z1, y) => { const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2), uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (x1 - x0) / 4, uv.getY(i) * (z1 - z0) / 4); gb.add(g, MX((x0 + x1) / 2, y, (z0 + z1) / 2, 0, 0, 0, 1, 1, 1)); };
const R = 140, gy = -0.04;
plane(-R, -R, -11, H + R, gy); // far west, beyond the canal
plane(0, -R, 49, 0, gy); plane(55, -R, W + R, 0, gy); // north, either side of the channel
plane(0, H, W + R, H + R, gy); // south
plane(W, 0, W + R, H, gy); // east
// the west quay: a concrete lip between the map and the canal, open where canals flow out
const mouths = [];
for (let z = 0; z < H; z++) if (legend(0, z).water) mouths.push(z);
let z0 = -R;
const quay = (a, b) => { if (b - a < 0.2) return; B.iron.add(G.box, MX(-1.5, -0.66, (a + b) / 2, 0, 0, 0, 3, 1.3, b - a), "#3a3646"); plane(-3, a, 0, b, 0.0); };
for (const m of mouths) { quay(z0, m); z0 = m + 1; }
quay(z0, H + R);
gb.build(gmat);
// canal water: dark, glossy, catches the neon
const wmat = new THREE.MeshStandardMaterial({ color: 0x0e3a40, emissive: 0x06262a, roughness: 0.12, metalness: 0.7, envMap: envTex, envMapIntensity: 1.3 });
const wb = new TexBin();
wb.add(new THREE.PlaneGeometry(11, H + 2 * R).rotateX(-Math.PI / 2), MX(-5.5, WATER_Y, H / 2, 0, 0, 0, 1, 1, 1));
wb.add(new THREE.PlaneGeometry(6, R).rotateX(-Math.PI / 2), MX(52, WATER_Y, -R / 2, 0, 0, 0, 1, 1, 1));
wb.build(wmat);
// canal walls and bed
const bed = new THREE.MeshLambertMaterial({ color: 0x0a2226 });
const bedM = new THREE.Mesh(new THREE.PlaneGeometry(11, H + 2 * R).rotateX(-Math.PI / 2), bed); bedM.position.set(-5.5, -1.25, H / 2); scene.add(bedM);
B.iron.add(G.box, MX(-11.3, -0.66, H / 2, 0, 0, 0, 0.6, 1.3, H + 2 * R), "#34303e");
for (const cx of [48.7, 55.3]) B.iron.add(G.box, MX(cx, -0.66, -R / 2, 0, 0, 0, 0.6, 1.3, R), "#34303e");
// a railing along the quay
for (let z = -40; z < H + 40; z += 2) { if (mouths.some((m) => z >= m - 0.5 && z <= m + 1.5)) continue; B.iron.add(G.box, MX(-2.9, 0.4, z, 0, 0, 0, 0.05, 0.8, 0.05), "#3a3a48"); }
B.iron.add(G.box, MX(-2.9, 0.78, H / 2, 0, 0, 0, 0.05, 0.05, H + 80), "#4a4a5a");
// the market road ends at a barricade on the quay
const main = (MAP.roads || []).find((r) => r.pts[0][0] <= 4);
if (main) {
const bz = main.pts[0][1];
for (let k = -2; k <= 2; k++) { B.iron.add(G.box, MX(-1.2, 0.3, bz + k * 0.9, 0, 0, 0, 0.5, 0.6, 0.85), k % 2 ? "#d8d0c0" : "#c02a2a"); }
B.kit.add(kitBox(3.4, 0.7, 0.08, [K.metal, K.metal, K.metal, K.metal, K.closed, K.closed]), MX(-1.2, 1.25, bz, 0, Math.PI / 2, 0, 1, 1, 1));
for (const k of [-1.6, 1.6]) { B.iron.add(G.box, MX(-1.2, 0.8, bz + k, 0, 0, 0, 0.06, 1.0, 0.06), "#2a2a36"); B.blink.add(G.sph, MX(-1.2, 1.7, bz + k, 0, 0, 0, 0.16), "#ffb020"); }
}
// north: an elevated highway with traffic, lamps and billboards
const OZ = -7.5, OY = 5.4;
B.iron.add(G.box, MX(W / 2, OY - 0.35, OZ, 0, 0, 0, W + 2 * R, 0.7, 3.4), "#3a3848");
for (const s of [-1, 1]) B.iron.add(G.box, MX(W / 2, OY + 0.25, OZ + s * 1.65, 0, 0, 0, W + 2 * R, 0.5, 0.12), "#4a4858");
B.glow.add(G.box, MX(W / 2, OY - 0.72, OZ + 1.72, 0, 0, 0, W + 2 * R, 0.06, 0.04), "#22e8ff");
for (let x = -60; x < W + 60; x += 9) {
if (x > 46 && x < 58) continue;
B.iron.add(G.box, MX(x, (OY - 0.7) / 2 - 0.1, OZ, 0, 0, 0, 0.9, OY - 0.5, 1.4), "#2e2c3a");
B.iron.add(G.box, MX(x, OY - 0.8, OZ, 0, 0, 0, 1.4, 0.3, 3.0), "#2e2c3a");
}
for (let x = -40; x < W + 40; x += 12) { B.iron.add(G.box, MX(x, OY + 1.1, OZ + 1.5, 0, 0, 0, 0.07, 1.7, 0.07), "#24222e"); B.glow.add(G.box, MX(x, OY + 1.95, OZ + 1.2, 0, 0, 0, 0.18, 0.06, 0.4), "#ffd9a0"); }
[[18, 0], [62, 1], [86, 2]].forEach(([bx, i]) => {
B.kit.add(kitBox(6, 2, 0.2, [K.metal, K.metal, K.metal, K.metal, K.bill[i], K.metal]), MX(bx, OY + 2.0, OZ - 1.0, 0, 0, 0, 1, 1, 1));
for (const s of [-2, 2]) B.iron.add(G.box, MX(bx + s, OY + 0.7, OZ - 1.05, 0, 0, 0, 0.1, 1.4, 0.1), "#24222e");
});
for (let i = 0; i < 10; i++) {
const g = new THREE.Group(), dir = i % 2 ? 1 : -1;
for (const s of [-0.3, 0.3]) { const l = new THREE.Mesh(G.box, glowMat(dir > 0 ? "#fff0d0" : "#ff3b3b", 1, 0.4)); l.scale.set(0.16, 0.1, 0.08); l.position.set(0, 0, s); g.add(l); }
g.userData = { x: Math.random() * (W + 120) - 60, v: dir * (5 + Math.random() * 4), z: OZ + dir * 0.75 };
scene.add(g);
deco.cars.push(g);
}
// south: a wall of stacked containers and car wrecks
const contRow = (fixed, from, to, axis, dir) => {
let p = from;
while (p < to) {
const L = 4.4 + hash2(p, fixed) * 1.6, lv = 1 + Math.floor(hash2(fixed, p * 3) * 3), off = (hash2(p * 7, fixed) - 0.5) * 1.2;
for (let k = 0; k < lv; k++) {
const ci = Math.floor(hash2(p + k, fixed * 5) * 4), a = (hash2(p, k) - 0.5) * 0.12;
const geo = kitBox(L, 1.6, 1.7, [K.contEnd, K.contEnd, K.metal, K.metal, K.cont[ci], K.cont[ci]]);
const ox = axis === "x" ? p + L / 2 : fixed + off + dir * k * 0.15, oz = axis === "x" ? fixed + off + dir * k * 0.15 : p + L / 2;
B.kit.add(geo, MX(ox, 0.78 + k * 1.6, oz, 0, (axis === "x" ? 0 : Math.PI / 2) + a, 0, 1, 1, 1));
}
if (hash2(p, fixed + 1) < 0.25) { const ox = axis === "x" ? p + L + 0.4 : fixed - dir * 1.4, oz = axis === "x" ? fixed - dir * 1.4 : p + L + 0.4; B.iron.add(GEO.cyl8, MX(ox, 0.38, oz, 0, 0, 0, 0.5, 0.76, 0.5), "#6b3a22"); B.glow.add(G.sph, MX(ox, 0.82, oz, 0, 0, 0, 0.32, 0.14, 0.32), "#ff8a3c"); POOLS.push([ox, 0, oz, 1.6, "#ff8a3c"]); }
p += L + 0.3 + hash2(fixed, p) * 1.2;
}
};
contRow(H + 3.2, -12, W + 12, "x", 1);
contRow(H + 6.2, -12, W + 12, "x", 1);
// east: the OmniGuild wall along the plaza, a freight yard further south
const plazaEnd = (() => { let z = 0; while (z < H && distAt(W - 1, z) === "p") z++; return Math.max(8, z); })();
B.kit.add(kitBox(0.5, 3, plazaEnd + 8, [K.corpwall, K.corpwall, K.metal, K.metal, K.metal, K.metal]), MX(W + 2.2, 1.5, (plazaEnd - 8) / 2, 0, 0, 0, 1, 1, 1));
B.glow.add(G.box, MX(W + 1.9, 3.02, (plazaEnd - 8) / 2, 0, 0, 0, 0.06, 0.06, plazaEnd + 8), "#b44dff");
contRow(W + 3.4, plazaEnd + 1, H + 10, "z", 1);
for (let z = plazaEnd + 1; z < H + 4; z += 2.5) B.iron.add(G.box, MX(W + 1.6, 1.1, z, 0, 0, 0, 0.07, 2.2, 0.07), "#3a3a48");
const fc = newCanvas(16, 16), fx = fc.getContext("2d");
fx.strokeStyle = "#8a8ea0"; fx.lineWidth = 1; for (let k = -16; k < 32; k += 4) { fx.beginPath(); fx.moveTo(k, 0); fx.lineTo(k + 16, 16); fx.stroke(); fx.beginPath(); fx.moveTo(k + 16, 0); fx.lineTo(k, 16); fx.stroke(); }
const ft = nearestTex(fc, true); ft.repeat.set((H + 4 - plazaEnd) / 0.6, 2.2 / 0.6);
const fence = new THREE.Mesh(new THREE.PlaneGeometry(H + 4 - plazaEnd, 2.2), new THREE.MeshLambertMaterial({ map: ft, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide }));
fence.rotation.y = Math.PI / 2; fence.position.set(W + 1.6, 1.1, (H + 4 + plazaEnd) / 2); scene.add(fence);
// the outer city: a near ring of low blocks, a far ring of towers
const sideDist = (x, z) => RING_STYLE[distAt(Math.max(0, Math.min(W - 1, x)), Math.max(0, Math.min(H - 1, z)))] || "mk";
const rows = [[3, 7, 3, 9], [11, 18, 7, 18], [24, 40, 14, 36]];
const sides = [
{ start: -11.8, along: "x", sign: -1, from: -40, to: W + 40 }, // north (beyond the overpass)
{ start: H + 8.5, along: "x", sign: 1, from: -40, to: W + 40 }, // south (beyond the wreck wall)
{ start: -12.5, along: "z", sign: -1, from: -30, to: H + 30 }, // west (beyond the canal)
{ start: W + 7.5, along: "z", sign: 1, from: -30, to: H + 30 }, // east (beyond the yard)
];
for (const sd of sides) {
rows.forEach(([o0, o1, h0, h1], ri) => {
let p = sd.from + hash2(ri, sd.start) * 4;
while (p < sd.to) {
const w = 3 + hash2(p, ri * 3 + sd.start) * (ri === 2 ? 7 : 4), d = 3 + hash2(p * 3, ri + sd.start) * 4;
const off = sd.start + sd.sign * (o0 + hash2(p * 5, ri) * (o1 - o0) + d / 2 - 3);
const h = h0 + Math.pow(hash2(p * 11, ri + 2), 1.6) * (h1 - h0);
const x = sd.along === "x" ? p + w / 2 : off, z = sd.along === "x" ? off : p + w / 2;
const bw = sd.along === "x" ? w : d, bd = sd.along === "x" ? d : w;
ringBlock(x, z, bw, bd, h, sideDist(x, z), -0.1);
p += w + 0.4 + hash2(p, ri + 9) * (ri === 0 ? 1.2 : 3);
}
});
}
}

// --- light: lamp cones, light pools, sign halos, searchlights, dust ---
function gradTexV(stops) {
const c = newCanvas(4, 64), x = c.getContext("2d"), g = x.createLinearGradient(0, 0, 0, 64);
for (const [k, a] of stops) g.addColorStop(k, `rgba(255,255,255,${a})`);
x.fillStyle = g; x.fillRect(0, 0, 4, 64);
return new THREE.CanvasTexture(c);
}
function buildLightFx() {
// soft radial pools on the ground (and halos behind signs): one merged mesh
const rc = newCanvas(64, 64), rx = rc.getContext("2d"), rg = rx.createRadialGradient(32, 32, 0, 32, 32, 32);
rg.addColorStop(0, "rgba(255,255,255,.75)"); rg.addColorStop(0.35, "rgba(255,255,255,.32)"); rg.addColorStop(1, "rgba(255,255,255,0)");
rx.fillStyle = rg; rx.fillRect(0, 0, 64, 64);
const pos = [], uv = [], col = [];
const quad = (cx, cy, cz, r, c, vert, ry) => {
const C = new THREE.Color(c).multiplyScalar(vert ? 0.5 : 0.42);
const corners = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
for (const [a, b] of corners) {
if (vert) { const dx = Math.cos(ry || 0) * a * r, dz = -Math.sin(ry || 0) * a * r; pos.push(cx + dx, cy + b * r * 0.6, cz + dz); }
else pos.push(cx + a * r, cy, cz + b * r);
uv.push((a + 1) / 2, (b + 1) / 2);
col.push(C.r, C.g, C.b);
}
};
for (const [x, y, z, r, c] of POOLS) quad(x, terrainY(x, z) + 0.06, z, r, c);
for (const s of MAP.neon || []) { const ry = FACE[s.face || "s"] || 0, w = s.w || 2.4; quad(s.x - Math.sin(ry) * 0.12, terrainY(s.x, s.y) + (s.h || 2), s.y - Math.cos(ry) * 0.12, w * 0.9, s.color, true, ry); quad(s.x + Math.sin(ry) * 1.4, terrainY(s.x, s.y) + 0.06, s.y + Math.cos(ry) * 1.4, w * 0.6, s.color); }
if (pos.length) {
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(rc), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
m.renderOrder = 2;
scene.add(m);
}
// volumetric-looking cones under each lamp: fake light shafts in the haze
const coneGeo = new THREE.CylinderGeometry(0.08, 1, 1, 12, 1, true);
const cpos = [], cuv = [], ccol = [];
for (const [x, y, z, c, gy] of LAMPS) {
const h = y - gy, g = coneGeo.clone().toNonIndexed();
g.applyMatrix4(MX(x, gy + h / 2, z, 0, 0, 0, h * 0.42, h, h * 0.42));
const p = g.attributes.position, u = g.attributes.uv, C = new THREE.Color(c).multiplyScalar(0.55);
for (let i = 0; i < p.count; i++) { cpos.push(p.getX(i), p.getY(i), p.getZ(i)); cuv.push(u.getX(i), u.getY(i)); ccol.push(C.r, C.g, C.b); }
g.dispose();
}
if (cpos.length) {
const g = new THREE.BufferGeometry();
g.setAttribute("position", new THREE.Float32BufferAttribute(cpos, 3));
g.setAttribute("uv", new THREE.Float32BufferAttribute(cuv, 2));
g.setAttribute("color", new THREE.Float32BufferAttribute(ccol, 3));
const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: gradTexV([[0, 0.55], [0.4, 0.22], [1, 0]]), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
m.renderOrder = 3;
scene.add(m);
}
// searchlights sweeping the clouds: one from the OmniGuild tower, two from the city beyond
const beamTex = gradTexV([[0, 0], [0.5, 0.2], [0.92, 0.5], [1, 0.3]]);
const tw = (MAP.landmarks || []).find((l) => l.kind === "tower");
const spots = [[MAP.w + 46, 0, 18, "#b8a8ff"], [-40, 0, MAP.h + 34, "#9fe8ff"], [MAP.w * 0.3, 0, -46, "#ffb0e8"]];
if (tw) spots.push([tw.x + tw.w / 2, terrainY(tw.x + tw.w / 2, tw.y + tw.h / 2) + 72, tw.y + tw.h / 2, "#d0a8ff"]);
spots.forEach(([x, y, z, c], i) => {
const g = new THREE.CylinderGeometry(4.5, 0.35, 90, 14, 1, true).translate(0, 45, 0);
const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: beamTex, color: new THREE.Color(c).multiplyScalar(0.55), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false }));
m.position.set(x, y, z);
m.userData = { a: i * 1.7, s: 0.12 + i * 0.03, tilt: 0.55 + (i % 2) * 0.15 };
scene.add(m);
deco.beams.push(m);
});
// drifting dust motes near the camera (HQ only)
const N = 140, dp = new Float32Array(N * 3), dc = new Float32Array(N * 3);
for (let i = 0; i < N; i++) { dp.set([(Math.random() - 0.5) * 30, Math.random() * 6, (Math.random() - 0.5) * 30], i * 3); const c = new THREE.Color(Math.random() < 0.5 ? "#ffd9a0" : "#a8c8ff").multiplyScalar(0.5); dc.set([c.r, c.g, c.b], i * 3); }
const dg = new THREE.BufferGeometry();
dg.setAttribute("position", new THREE.BufferAttribute(dp, 3));
dg.setAttribute("color", new THREE.BufferAttribute(dc, 3));
dust = new THREE.Points(dg, new THREE.PointsMaterial({ size: 0.07, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
dust.frustumCulled = false;
dust.visible = quality === "hi";
scene.add(dust);
}
function stepDeco(t, dt) {
if (deco.blink) deco.blink.visible = Math.sin(t * 3.1) > -0.3;
if (deco.flicker) { const f = Math.sin(t * 0.9) > 0.9 ? (Math.random() < 0.5 ? 0.15 : 1) : Math.random() < 0.01 ? 0.3 : 1; deco.flicker.material.opacity = f; }
for (const c of deco.cars) { const u = c.userData; u.x += u.v * dt; if (u.x > MAP.w + 70) u.x = -70; if (u.x < -70) u.x = MAP.w + 70; c.position.set(u.x, 5.55, u.z); }
for (const b of deco.beams) { const u = b.userData; u.a += u.s * dt; b.rotation.set(Math.sin(u.a) * u.tilt, 0, Math.cos(u.a * 0.7) * u.tilt, "YXZ"); }
if (dust && dust.visible) {
dust.position.set(cam.x, terrainY(cam.x, cam.z), cam.z);
const a = dust.geometry.attributes.position.array;
for (let i = 0; i < a.length; i += 3) { a[i] += Math.sin(t * 0.3 + i) * dt * 0.15; a[i + 1] += dt * 0.08; if (a[i + 1] > 6) a[i + 1] = 0; }
dust.geometry.attributes.position.needsUpdate = true;
}
}

// Landmarks you can see from across the map.
const world = { tower: null, spire: null, airship: null, gates: {}, gated: [], beam: null, step: -1 };
function buildLandmarks() {
for (const L of MAP.landmarks || []) {
const cx = L.x + L.w / 2, cz = L.y + L.h / 2, y0 = terrainY(cx, cz);
if (L.kind === "tower") {
const g = new THREE.Group();
const lit = facadeMat("tower"), dim = facadeMat("tower", true);
const body = new THREE.Mesh(sizedBox(L.w - 0.4, 62, L.h - 0.4, 4), lit);
body.position.y = 31 - 0.3;
g.add(body);
const top = new THREE.Mesh(sizedBox(L.w - 2, 10, L.h - 2, 4), lit);
top.position.y = 67;
g.add(top);
const bands = new THREE.Group();
for (const hy of [6, 16, 28, 40, 52, 61.6, 72]) {
const r = new THREE.Mesh(G.box, glowMat("#b44dff", 1, 0.35));
const w = hy > 62 ? L.w - 1.9 : L.w - 0.2;
r.scale.set(w, 0.3, w);
r.position.y = hy;
bands.add(r);
}
g.add(bands);
const ant = new THREE.Mesh(G.cyl6, roofMat);
ant.scale.set(0.2, 14, 0.2);
ant.position.y = 79;
g.add(ant);
const blink = new THREE.Mesh(G.sph, glowMat("#ff3b5c", 1, 0.3));
blink.scale.setScalar(0.8);
blink.position.y = 86;
g.add(blink);
const light = new THREE.PointLight(0xb44dff, 2.2, 26);
light.position.set(0, 6, L.h / 2 + 4);
g.add(light);
g.position.set(cx, y0, cz);
scene.add(g);
world.tower = { g, body, top, bands, blink, light, lit, dim };
} else if (L.kind === "spire") {
const g = new THREE.Group();
const ob = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 1.5, 17, 6), new THREE.MeshLambertMaterial({ map: rackTexture(), emissive: 0x111111 }));
ob.material.map.wrapS = ob.material.map.wrapT = THREE.RepeatWrapping;
ob.material.map.repeat.set(3, 8);
ob.position.y = 8.2;
g.add(ob);
const seams = new THREE.Mesh(new THREE.CylinderGeometry(0.37, 1.53, 17, 6, 6, true), glowMat("#ff3b3b", 0.9, 0.3));
seams.material.wireframe = true;
seams.position.y = 8.2;
g.add(seams);
const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.6, 90, 8, 1, true), new THREE.MeshBasicMaterial({ color: neonCol("#ff3b3b", 0.3), transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
beam.position.y = 45 + 16;
g.add(beam);
const light = new THREE.PointLight(0xff3b3b, 2.4, 22);
light.position.y = 5;
g.add(light);
g.position.set(cx, y0, cz);
scene.add(g);
world.spire = { g, seams, beam, light };
} else if (L.kind === "airship") {
const g = new THREE.Group();
const hull = steelTexture();
hull.wrapS = hull.wrapT = THREE.RepeatWrapping;
hull.repeat.set(10, 4);
const skin = new THREE.MeshLambertMaterial({ map: shipTexture(), side: THREE.DoubleSide });
const env = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12, 0.6, Math.PI * 1.55), skin);
env.scale.set(7.5, 2.8, 2.8);
env.rotation.set(0, 0, 0.16);
env.position.y = 2.0;
g.add(env);
for (let i = -3; i <= 3; i++) {
const rib = new THREE.Mesh(new THREE.TorusGeometry(1, 0.03, 4, 18), roofMat);
const k = Math.sqrt(1 - (i / 4) * (i / 4));
rib.scale.set(2.8 * k, 2.8 * k, 1);
rib.rotation.y = Math.PI / 2;
rib.position.set(i * 1.9, 2.0 + i * 1.9 * 0.16, 0);
g.add(rib);
}
const gond = new THREE.Mesh(sizedBox(4.5, 1.3, 1.8, 2), new THREE.MeshLambertMaterial({ map: hull, emissive: 0x0a0a0a }));
gond.position.set(-0.5, 0.3, 0.4);
gond.rotation.set(0.25, 0.1, 0.22);
g.add(gond);
for (const [fy, rz] of [[2.0, 0.9], [2.0, -0.9]]) {
const fin = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.6), skin);
fin.position.set(7.6, fy + 1.2, 0);
fin.rotation.set(rz, 0, 0.3);
g.add(fin);
}
const fl = [];
if (!FLAME_TEX) FLAME_TEX = flameTexture();
for (const [fx, fz] of [[-2.4, 1.6], [1.8, -1.4], [4.2, 1.2]]) {
const f = new THREE.Sprite(new THREE.SpriteMaterial({ map: FLAME_TEX, transparent: true, depthWrite: false }));
f.center.set(0.5, 0);
f.scale.set(1.1, 1.6, 1);
f.position.set(fx, 0.1, fz);
g.add(f);
dyn.fires.push(f);
fl.push(f);
}
const light = new THREE.PointLight(0xff8a3c, 2.2, 16);
light.position.set(0, 2.5, 2.5);
g.add(light);
const beacon = new THREE.Mesh(G.sph, glowMat("#ff3b3b", 1, 0.3));
beacon.scale.setScalar(0.5);
beacon.position.set(-6.6, 1.2, 0);
g.add(beacon);
g.position.set(cx, y0 - 0.5, cz);
g.rotation.y = -0.25;
scene.add(g);
skin.transparent = true;
world.airship = { g, beacon, light, fl, skin, cx, cz };
}
}
}
function plankTexture() {
const c = newCanvas(8, 16);
const x = c.getContext("2d");
for (let y = 0; y < 16; y++) for (let xx = 0; xx < 8; xx++) { x.fillStyle = xx === 0 ? "#1e120a" : hash2(xx + 3, y + 40) < 0.3 ? "#4a3020" : "#6a4630"; x.fillRect(xx, y, 1, 1); }
return nearestTex(c);
}
function shipTexture() {
const c = newCanvas(64, 32);
const x = c.getContext("2d");
for (let y = 0; y < 32; y++) for (let xx = 0; xx < 64; xx++) {
const n = hash2(xx + 70, y + 9);
x.fillStyle = (y >> 3) % 2 ? (n < 0.2 ? "#3a2018" : "#6a4430") : (n < 0.2 ? "#40362e" : "#7a6c5c");
x.fillRect(xx, y, 1, 1);
}
x.fillStyle = "#1a1010";
for (let xx = 0; xx < 64; xx += 8) x.fillRect(xx, 0, 1, 32);
x.fillStyle = "#ff3ec8";
x.fillRect(8, 13, 30, 3);
const t = nearestTex(c, true);
t.repeat.set(3, 2);
return t;
}

// Gates: a broken bridge and a laser gate, each with an open and a shut look.
function buildGates() {
for (const gdef of MAP.gates || []) {
const open = new THREE.Group(), shut = new THREE.Group();
const set = new Set(gdef.tiles.map(([x, y]) => x + "," + y));
if (gdef.id === "bridge") {
const deck = new THREE.MeshLambertMaterial({ map: steelTexture() });
for (const [x, y] of gdef.tiles) {
const p = new THREE.Mesh(G.box, deck);
p.scale.set(1, 0.12, 1);
p.position.set(x + 0.5, DECK_Y - 0.06, y + 0.5);
open.add(p);
if (!set.has(x + "," + (y - 1)) || !set.has(x + "," + (y + 1))) {
const rail = new THREE.Mesh(G.box, glowMat("#22e8ff", 1, 0.4));
rail.scale.set(1, 0.05, 0.05);
rail.position.set(x + 0.5, DECK_Y + 0.5, y + (set.has(x + "," + (y - 1)) ? 0.95 : 0.05));
open.add(rail);
}
// the broken version: a few plates left, tilted into the water
if (hash2(x * 3, y * 7) < 0.3) {
const q = p.clone();
q.rotation.set((hash2(x, y) - 0.5) * 0.9, 0, (hash2(y, x) - 0.5) * 0.9);
q.position.y = DECK_Y - 0.35;
shut.add(q);
}
}
const xs = gdef.tiles.map((t) => t[0]), ys = gdef.tiles.map((t) => t[1]);
const x0 = Math.min(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys) + 1;
const tape = new THREE.Mesh(new THREE.PlaneGeometry(y1 - y0, 0.25), new THREE.MeshBasicMaterial({ map: tapeTexture(), side: THREE.DoubleSide, transparent: true }));
tape.rotation.y = Math.PI / 2;
tape.position.set(x0 - 0.1, 0.7, (y0 + y1) / 2);
shut.add(tape);
for (const yy of [y0, y1]) { const post = new THREE.Mesh(G.box, roofMat); post.scale.set(0.12, 1.2, 0.12); post.position.set(x0 - 0.1, 0.3, yy); shut.add(post); }
} else {
const mat = new THREE.MeshBasicMaterial({ color: neonCol("#ff3b5c", 0.2), transparent: true, opacity: 0.45, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
for (const [x, y] of gdef.tiles) {
const y0 = terrainY(x + 0.5, y + 0.5);
for (const r of [0, Math.PI / 2]) {
const pl = new THREE.Mesh(new THREE.PlaneGeometry(1, 1.8), mat);
pl.position.set(x + 0.5, y0 + 0.9, y + 0.5);
pl.rotation.y = r;
shut.add(pl);
}
}
const t = gdef.tiles[0];
const light = new THREE.PointLight(0xff3b5c, 1.6, 8);
light.position.set(t[0] + 0.5, terrainY(t[0], t[1]) + 1.2, t[1] + 1.5);
shut.add(light);
}
scene.add(open, shut);
world.gates[gdef.id] = { def: gdef, open, shut };
}
}
function tapeTexture() {
const c = newCanvas(32, 4);
const x = c.getContext("2d");
for (let i = 0; i < 32; i += 4) { x.fillStyle = (i / 4) % 2 ? "#111" : "#ffd23f"; x.fillRect(i, 0, 4, 4); }
const t = nearestTex(c, true);
t.repeat.set(4, 1);
return t;
}

// The props on each tile, picked by district so every area reads differently.
const PROP = {
m: { T: [10, 15, 0], R: [2, 9] },
c: { T: [3, 3, 11], R: [2] },
s: { T: [11, 11, 3], R: [9, 2] },
y: { T: [0, 1, 14], R: [14, 2, 9] },
w: { T: [12, 0, 3], R: [14, 2] },
p: { T: [13, 15], R: [13] },
};
function buildWorld() {
const W = MAP.w, H = MAP.h, S = W + 1;
buildHeights();
const pos = new Float32Array(S * (H + 1) * 3), uv = new Float32Array(S * (H + 1) * 2), idx = [];
for (let y = 0; y <= H; y++) for (let x = 0; x <= W; x++) {
const i = y * S + x;
pos.set([x, HC[i], y], i * 3);
uv.set([x / W, 1 - y / H], i * 2);
}
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * S + x; idx.push(i, i + S, i + 1, i + 1, i + S, i + S + 1); }
const gg = new THREE.BufferGeometry();
gg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
gg.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
gg.setIndex(idx);
gg.computeVertexNormals();
const gp = paintGround();
groundMesh = new THREE.Mesh(gg, sharpen(new THREE.MeshStandardMaterial({ map: gp.map, roughness: 1, metalness: 1, roughnessMap: gp.rm, metalnessMap: gp.rm, envMap: envTex, envMapIntensity: 0.75 }), GRAIN_FRAG));
scene.add(groundMesh);
const skirt = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshLambertMaterial({ color: 0x1e1630 }));
skirt.rotation.x = -Math.PI / 2;
skirt.position.set(W / 2, -1.4, H / 2);
scene.add(skirt);
// one water plane; the canal bed sits under it
const wc = newCanvas(16, 16);
const wx = wc.getContext("2d");
for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const n = hash2(x + 500, y + 100); wx.fillStyle = n > 0.86 ? "#8af8ee" : n > 0.5 ? "#18b0a8" : "#0e7e7a"; wx.fillRect(x, y, 1, 1); }
waterTex = nearestTex(wc, true);
waterTex.repeat.set(W / 2, H / 2);
const water = new THREE.Mesh(new THREE.PlaneGeometry(W, H).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: waterTex, transparent: true, opacity: 0.8, color: 0xa0a0a0 }));
water.position.set(W / 2, WATER_Y, H / 2);
scene.add(water);

const atlas = propAtlas();
const cards = new Cards();
const gm = new Merger(true);
const bits = new Merger();
const racks = [], decks = [];
const gateSet = new Set();
for (const g of MAP.gates || []) for (const [x, y] of g.tiles) gateSet.add(x + "," + y);
for (let y = 0; y < H; y++) {
for (let x = 0; x < W; x++) {
const c = tileAt(x, y);
const l = MAP.legend[c] || {};
const dd = distAt(x, y);
const pr = PROP[dd] || PROP.m;
const jx = (hash2(x * 5, y) - 0.5) * 0.5, jz = (hash2(x, y * 5) - 0.5) * 0.5;
const cx = x + 0.5 + jx, cz = y + 0.5 + jz;
const h0 = terrainY(cx, cz);
const near = (dx, dy, k) => { const q = MAP.legend[tileAt(x + dx, y + dy)]; return q && q[k]; };
const edge = x < 2 || y < 2 || x > W - 3 || y > H - 3;
if (l.tree) {
const cell = pr.T[Math.floor(hash2(x * 13, y * 7) * pr.T.length)];
const s = (0.9 + hash2(x, y * 9) * 0.6) * (edge ? 1.6 : 1);
const tall = cell === 3 || cell === 10 || cell === 15 || cell === 12 || cell === 11;
cards.add(cell, cx, h0 - 0.05, cz, (tall ? 1.4 : 1.6) * s, (tall ? 2.4 : 1.5) * s, hash2(y, x) * 3);
} else if (l.rock) {
const cell = pr.R[Math.floor(hash2(x * 3, y * 11) * pr.R.length)];
const s = 0.85 + hash2(x * 7, y) * 0.4;
cards.add(cell, cx, h0 - 0.05, cz, 1.2 * s, 1.2 * s, hash2(y * 3, x) * 3);
} else if (l.tomb) {
racks.push([cx, h0, cz, (hash2(x, y) - 0.5) * 1.2]);
} else if (l.fence) {
const fc = (DIST[dd] || DIST.m).fence;
const y1 = terrainY(x + 0.5, y + 0.5);
bits.add(G.box, M4(x + 0.5, y1 + 0.45, y + 0.5, 0, 0.08, 0.9, 0.08), "#2a2d3a");
gm.add(G.box, M4(x + 0.5, y1 + 0.92, y + 0.5, 0, 0.1, 0.05, 0.1), fc);
for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [-1, 1]]) {
if (!near(dx, dy, "fence")) continue;
if (dx && dy && (near(dx, 0, "fence") || near(0, dy, "fence"))) continue;
const L = Math.hypot(dx, dy), y2 = terrainY(x + dx + 0.5, y + dy + 0.5);
for (const hh of [0.3, 0.62]) {
const m = new THREE.Matrix4().compose(new THREE.Vector3(x + 0.5 + dx / 2, (y1 + y2) / 2 + hh, y + 0.5 + dy / 2), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -Math.atan2(dy, dx), 0)), new THREE.Vector3(L, 0.03, 0.03));
gm.add(G.box, m, fc);
}
}
} else if (c === "b" && !gateSet.has(x + "," + y)) {
decks.push([x + 0.5, y + 0.5]);
}
// street lamps along roads in the market and the plaza, junk in the yard
if ((dd === "y" || dd === "w") && !l.tree && !l.rock && l.walk && c !== "b" && hash2(x * 17, y * 29) < 0.006) cards.add(2, cx, h0 - 0.05, cz, 1.1, 2.2, hash2(x, y) * 3);
}
}
const inst = (geo, mat, list, place) => {
if (!list.length) return;
const m = new THREE.InstancedMesh(geo, mat, list.length);
const mx = new THREE.Matrix4();
list.forEach((it, i) => { place(mx, it); m.setMatrixAt(i, mx); });
scene.add(m);
};
inst(new THREE.BoxGeometry(0.62, 1.1, 0.45), new THREE.MeshLambertMaterial({ map: rackTexture(), emissive: 0x1a1a22 }), racks, (m, [x, y, z, r]) => m.compose(new THREE.Vector3(x, y + 0.5, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, r, 0)), new THREE.Vector3(1, 1, 1)));
// Bridges follow the curve of the road that crosses the water, plank by
// plank, instead of stepping tile by tile. The quest bridge is built by
// buildGates.
const planks = [];
const gateRoads = new Set((MAP.gates || []).map((g) => g.id));
for (const r of MAP.roads || []) {
if (gateRoads.has(r.id)) continue;
const pts = catmull(r.pts, 24);
for (let i = 0; i < pts.length - 1; i++) {
const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
const mx = (ax + bx) / 2, mz = (az + bz) / 2;
const ch = tileAt(Math.floor(mx), Math.floor(mz));
if (ch !== "b" && ch !== "~") continue;
planks.push([mx, mz, Math.atan2(bz - az, bx - ax), Math.hypot(bx - ax, bz - az) + 0.04, r.w * 0.85]);
}
}
inst(new THREE.BoxGeometry(1, 0.12, 1), new THREE.MeshLambertMaterial({ map: plankTexture(), emissive: 0x111111 }), planks, (m, [x, z, a, l, w]) => m.compose(new THREE.Vector3(x, DECK_Y - 0.06, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -a, 0)), new THREE.Vector3(l, 1, w)));
safe("buildings", () => buildBuildings(gm));
buildLandmarks();
buildGates();
for (const o of MAP.objects) {
if (o.minStep != null || o.maxStep != null) {
const c2 = new Cards(), g2 = new Merger(true);
const before = pickables.length;
buildObject(c2, g2, o);
const grp = new THREE.Group();
if (c2.pos.length) grp.add(c2.build(atlas));
if (g2.pos.length) grp.add(g2.build());
scene.add(grp);
world.gated.push({ o, obj: grp, picks: pickables.slice(before) });
} else buildObject(cards, gm, o);
}
const cm = cards.build(atlas);
cm.material.emissive = new THREE.Color(0x333333);
cm.material.emissiveMap = atlas;
scene.add(cm);
scene.add(gm.build());
if (bits.pos.length) scene.add(bits.build());
buildMarker();
}

// The quest marker: a gold beam you can see from anywhere.
function buildMarker() {
const g = new THREE.Group();
const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.4, 40, 8, 1, true), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.38, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
beam.position.y = 20;
g.add(beam);
const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.4), glowMat("#ffd23f", 1, 0.4));
gem.position.y = 3.4;
g.add(gem);
const ring = new THREE.Mesh(new THREE.RingGeometry(0.7, 0.95, 32), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
ring.rotation.x = -Math.PI / 2;
ring.position.y = 0.08;
g.add(ring);
g.visible = false;
scene.add(g);
world.beam = { g, gem };
}

// Quest step -> how the world looks for this player.
function questMarker(step) {
const mq = MAP.main;
if (!mq) return null;
if (!step) return mq.marker0 || null;
const s = mq.steps[step];
return s && s.marker ? s.marker : null;
}
function seesThing(o) {
const step = (hero && hero.main && hero.main.step) || 0;
return step >= (o.minStep || 0) && step <= (o.maxStep == null ? 99 : o.maxStep);
}
function applyWorldState() {
if (!hero || !MAP) return;
const step = (hero.main && hero.main.step) || 0;
const changed = world.step !== step;
const first = world.step < 0;
world.step = step;
for (const id in world.gates) {
const g = world.gates[id], open = step >= g.def.step;
g.open.visible = open;
g.shut.visible = !open;
}
if (world.spire) {
const c = new THREE.Color(neonCol(step >= 2 ? "#a6ff2e" : "#ff3b3b", 0.3));
world.spire.seams.material.color.copy(c);
world.spire.beam.material.color.copy(c);
world.spire.light.color.set(step >= 2 ? 0x66ff88 : 0xff3b3b);
}
if (world.airship) world.airship.beacon.material.color.set(step >= 3 ? "#3dff8a" : "#ff3b3b");
if (world.tower) {
const out = step >= 4;
world.tower.body.material = out ? world.tower.dim : world.tower.lit;
world.tower.top.material = out ? world.tower.dim : world.tower.lit;
world.tower.bands.visible = !out;
world.tower.light.intensity = out ? 0.3 : 2.2;
for (const s of dyn.neon) if (s.text === "OMNIGUILD") s.dead = out;
}
for (const it of world.gated) {
const on = seesThing(it.o);
it.obj.visible = on;
for (const p of it.picks) p.userData.off = !on;
}
for (const e of npcs.values()) {
const on = seesThing(e.n);
e.hidden = !on;
e.obj.visible = on;
e.obj.traverse((c) => { if (c.userData && c.userData.kind === "npc") c.userData.off = !on; });
}
const mk = questMarker(step);
if (world.beam) {
world.beam.g.visible = !!mk;
if (mk) world.beam.g.position.set(mk[0] + 0.5, terrainY(mk[0] + 0.5, mk[1] + 0.5), mk[1] + 0.5);
}
if (changed) { buildMiniBase(); if (!first) showToast("The world changed. Check your map (M)."); }
}

// Per-district atmosphere: fog, sky light and rain ease toward the area
// the camera is in.
const atmo = { fog: new THREE.Color(0x34204e), sky: new THREE.Color(0xd0bcff), gnd: new THREE.Color(0x3a2850), rain: 0, d: "" };
let hemi = null;
const SKYGLOW = new THREE.Color(0xb03a9a);
function stepAtmo(dt) {
const d = distAt(cam.x, cam.z);
let D = DIST[d] || DIST.m;
const k = Math.min(1, dt * 1.6);
let fog = D.fog;
if (d === "p" && world.step >= 4) fog = 0x1e1a34;
atmo.fog.lerp(new THREE.Color(fog), k);
atmo.sky.lerp(new THREE.Color(D.sky), k);
atmo.gnd.lerp(new THREE.Color(D.gnd), k);
atmo.rain += ((rainOn ? D.rain : 0) - atmo.rain) * k;
scene.fog.color.copy(atmo.fog);
scene.background.copy(atmo.fog);
if (hemi) { hemi.color.copy(atmo.sky); hemi.groundColor.copy(atmo.gnd); }
if (skyMesh) { const u = skyMesh.material.uniforms; u.fogC.value.copy(atmo.fog); u.glowC.value.copy(atmo.fog).lerp(SKYGLOW, 0.55); }
for (const hz of hazeBands) hz.material.color.copy(atmo.fog);
}

// Hover-car lights circling above the city.
function buildCity() {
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
d.userData = { r: 20 + rnd() * 40, s: (0.08 + rnd() * 0.1) * (rnd() < 0.5 ? -1 : 1), a: rnd() * 6.3, h: 6 + rnd() * 8 };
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
const ny = terrainY(s.x, s.y);
g.position.set(s.x, ny + (s.h || 2), s.y);
g.rotation.y = FACE[s.face || "s"] || 0;
scene.add(g);
const light = new THREE.PointLight(new THREE.Color(s.color), 1.7, 9);
const fwd = new THREE.Vector3(0, 0, 0.9).applyAxisAngle(new THREE.Vector3(0, 1, 0), g.rotation.y);
light.position.set(s.x + fwd.x, ny + (s.h || 2) - 0.6, s.y + fwd.z);
scene.add(light);
dyn.neon.push({ sign, light, base: 1.7, seed: rnd() * 100, text: s.text });
}
}

// Rain: line segments falling in a box that follows the camera.
const RAIN_N = 900, RAIN_R = 16;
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
const want = Math.floor(RAIN_N * atmo.rain * (quality === "hi" ? 1 : 0.4));
rain.visible = want > 4;
rain.geometry.setDrawRange(0, want * 2);
if (!rain.visible) return;
rain.position.set(cam.x, 0, cam.z);
const a = rain.geometry.attributes.position.array;
const n = want;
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
function stepDecals(real) {
for (let i = decals.length - 1; i >= 0; i--) {
const d = decals[i], a = (real - d.t) / 1000;
if (a > 14) { scene.remove(d.m); d.m.geometry.dispose(); d.m.material.dispose(); decals.splice(i, 1); }
else if (a > 10) d.m.material.opacity = 1 - (a - 10) / 4;
}
}
// A white impact star at the point of contact.

const dyn = { fires: [], ripples: [], ghosts: [], drones: [], neon: [], floaters: [], fx: [] };
function pickBox(o, w, h, d, kind) {
const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ visible: false }));
m.position.set(o.x + 0.5, terrainY(o.x + 0.5, o.y + 0.5) + h / 2, o.y + 0.5);
m.userData = { kind: kind || "obj", id: o.id, o };
scene.add(m);
pickables.push(m);
return m;
}
const FACE = { n: Math.PI, s: 0, e: Math.PI / 2, w: -Math.PI / 2 };
let FLAME_TEX = null;
function buildObject(cards, gm, o) {
const cx = o.x + 0.5, cz = o.y + 0.5, oy = o.type === "fish" ? WATER_Y : terrainY(cx, cz);
if (o.type === "bank") {
cards.add(4, cx, oy, cz, 1.0, 1.0, 0.4);
pickBox(o, 1, 1, 1);
} else if (o.type === "fire") {
cards.add(5, cx, oy, cz, 0.9, 0.9, 0.3);
if (!FLAME_TEX) FLAME_TEX = flameTexture();
const flame = new THREE.Sprite(new THREE.SpriteMaterial({ map: FLAME_TEX, transparent: true, depthWrite: false }));
flame.center.set(0.5, 0);
flame.scale.set(0.7, 1.0, 1);
flame.position.set(cx, oy + 0.62, cz);
scene.add(flame);
dyn.fires.push(flame);
const light = new THREE.PointLight(0xff8a3c, 1.6, 7);
light.position.set(cx, oy + 1.3, cz);
scene.add(light);
flame.userData.light = light;
pickBox(o, 1, 1.2, 1);
} else if (o.type === "stall") {
cards.add(6, cx, oy, cz, 1.4, 1.4, 0.2);
pickBox(o, 1, 1.4, 1);
} else if (o.type === "lever") {
cards.add(7, cx, oy, cz, 0.9, 0.9, 0.6);
pickBox(o, 0.8, 1, 0.8);
} else if (o.type === "sign") {
cards.add(8, cx, oy, cz, 0.9, 1.3, 0.3);
pickBox(o, 0.8, 1.4, 0.8);
} else if (o.type === "fish") {
const g = new THREE.Group();
for (let i = 0; i < 2; i++) {
const r = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.27, 8), new THREE.MeshBasicMaterial({ color: neonCol("#22e8ff", 0.5), transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
r.rotation.x = -Math.PI / 2;
r.userData.phase = i * 0.5;
g.add(r);
}
g.position.set(cx, WATER_Y + 0.03, cz);
scene.add(g);
dyn.ripples.push(g);
pickBox(o, 1, 0.5, 1).position.y = WATER_Y;
} else if (o.art === "garage" || o.art === "whdoor") {
// doors are painted flat onto the wall they belong to (a billboard would
// swing round with the camera): find the solid neighbour and face away from it
const H = THING_H[o.art] || 1.6;
const dirs = [[0, -1, Math.PI * 0], [1, 0, -Math.PI / 2], [0, 1, Math.PI], [-1, 0, Math.PI / 2]];
const solid = (x, y) => !legend(x, y).walk || inBuilding(x + 0.5, y + 0.5, 0);
const d = dirs.find(([dx, dy]) => solid(o.x + dx, o.y + dy)) || dirs[0];
const door = new THREE.Mesh(new THREE.PlaneGeometry(H * 1.05, H), sharpen(new THREE.MeshBasicMaterial({ map: artTex(o.art), alphaTest: 0.5, side: THREE.DoubleSide })));
door.position.set(cx + d[0] * 0.47, oy + H / 2 - 0.02, cz + d[1] * 0.47);
door.rotation.y = d[2];
scene.add(door);
pickBox(o, 1, H * 0.8, 1);
} else if (o.type === "egg" && o.egg === "graffiti") {
eggGraffiti(o, cx, oy, cz);
pickBox(o, 1.6, 1.8, 0.8).rotation.y = FACE[o.face || "s"] || 0;
} else if (o.art) {
const H = THING_H[o.art] || 1.6;
const sp = artSprite(o.art, H);
sp.position.set(cx, oy, cz);
scene.add(sp);
if (o.art === "vending" || o.art === "shrine") { const l = new THREE.PointLight(o.art === "vending" ? 0xb44dff : 0xa6ff2e, 1.3, 6); l.position.set(cx, oy + 1.6, cz + 0.7); scene.add(l); }
if (o.art === "candles" || o.art === "payphone") { const l = new THREE.PointLight(o.art === "candles" ? 0xffa040 : 0xffd27a, 1.2, 5); l.position.set(cx, oy + (o.art === "candles" ? 0.6 : 2.0), cz + 0.5); scene.add(l); if (o.art === "candles") dyn.fires.push({ scale: { set() {} }, position: l.position, parent: null, userData: { light: l } }); }
pickBox(o, 1, H * 0.8, 1);
} else if (o.type === "graffiti") {
graffitiWall(o, cx, oy, cz);
pickBox(o, 1.6, 1.8, 0.8).rotation.y = FACE[o.face || "s"] || 0;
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
g.position.set(cx, oy, cz);
g.rotation.y = ry;
scene.add(g);
const pb = pickBox(o, 1.3, 2.3, 0.6);
pb.rotation.y = ry;
}
}
// Graffiti: a chunk of wall with a spray-painted joke on it.
function graffitiWall(o, cx, oy, cz) {
const c = newCanvas(256, 128);
const x = c.getContext("2d");
const words = String(o.joke || "").split(" ");
const lines = [];
let cur = "";
x.font = "900 19px Impact, 'Arial Black', sans-serif";
for (const w of words) { const tst = cur ? cur + " " + w : w; if (x.measureText(tst).width > 236) { lines.push(cur); cur = w; } else cur = tst; }
if (cur) lines.push(cur);
const col = NEON[Math.floor(hash2(o.x, o.y) * 4)];
x.textAlign = "center";
lines.slice(0, 5).forEach((l, i) => {
const y = 64 - (Math.min(5, lines.length) - 1) * 11 + i * 22;
x.lineWidth = 5; x.strokeStyle = "#000"; x.strokeText(l, 128 + (i % 2 ? 4 : -4), y);
x.fillStyle = i ? "#fff" : col; x.fillText(l, 128 + (i % 2 ? 4 : -4), y);
});
const g = new THREE.Group();
const wall = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.9, 0.25), new THREE.MeshLambertMaterial({ map: wallTexture(), emissive: 0x111111 }));
wall.position.y = 0.95;
g.add(wall);
const pic = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 1.25), new THREE.MeshBasicMaterial({ map: nearestTex(c), transparent: true, alphaTest: 0.3 }));
pic.position.set(0, 1.0, 0.14);
g.add(pic);
g.position.set(cx, oy, cz);
g.rotation.y = FACE[o.face || "s"] || 0;
scene.add(g);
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
// Soft contact shadow: a feathered oval so characters sit on the ground.
let SHADOW_MAT = null;
function blobShadow(group, r) {
if (!SHADOW_MAT) {
const c = newCanvas(64, 64), x = c.getContext("2d");
const g = x.createRadialGradient(32, 32, 2, 32, 32, 32);
g.addColorStop(0, "rgba(0,0,0,.78)"); g.addColorStop(0.45, "rgba(0,0,0,.5)"); g.addColorStop(1, "rgba(0,0,0,0)");
x.fillStyle = g; x.fillRect(0, 0, 64, 64);
SHADOW_MAT = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), color: 0x05030a, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
}
const R = (r || 0.35) * 2.6;
const s = new THREE.Mesh(new THREE.PlaneGeometry(R, R * 0.72), SHADOW_MAT);
s.rotation.x = -Math.PI / 2;
s.position.y = 0.035;
s.renderOrder = 1;
group.add(s);
group.userData.shadow = s;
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
const FRAMES = ["idle0", "idle1", "run0", "run1", "run2", "run3", "atk0", "atk1", "atk2", "hit", "dead", "wave0", "wave1", "shrug", "stretch", "phone", "lean", "talk0", "talk1", "dance0", "dance1", "hips"];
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
// relaxed by default: arms hang with a slight bend, weight on both feet
const base = { lean: 0.06, bob: 0, tF: 0.18, sF: -0.12, tB: -0.16, sB: 0.06, aF: 0.14, fF: 0.3, aB: -0.12, fB: 0.25, head: 0, smear: 0, run: 0 };
if (f === "idle1") return Object.assign(base, { bob: 0.6, aF: 0.18, fF: 0.36, head: 0.04 });
if (f.startsWith("run")) {
// a casual stride: small arm swing, knees soft, no forward hunch
const ph = (+f[3]) * Math.PI / 2, sn = Math.sin(ph);
const knee = (q) => -0.12 - 0.42 * (1 + Math.cos(q)) / 2;
return Object.assign(base, { lean: 0.1, bob: Math.abs(sn) * 1.2, tF: 0.48 * sn, sF: knee(ph), tB: -0.48 * sn, sB: knee(ph + Math.PI), aF: -0.38 * sn, fF: 0.32, aB: 0.38 * sn, fB: 0.32, run: 1 });
}
if (f === "wave0") return Object.assign(base, { aF: 2.65, fF: 0.55, head: 0.1, aB: -0.1, fB: 0.2 });
if (f === "wave1") return Object.assign(base, { aF: 2.55, fF: -0.2, head: 0.1, aB: -0.1, fB: 0.2 });
if (f === "shrug") return Object.assign(base, { bob: -0.5, aF: 0.55, fF: 1.45, aB: -0.55, fB: -1.45, head: -0.18 });
if (f === "stretch") return Object.assign(base, { lean: -0.08, bob: -1, aF: 2.85, fF: 0.25, aB: -2.85, fB: -0.25, head: -0.2, tF: 0.08, tB: -0.08 });
if (f === "phone") return Object.assign(base, { aF: 0.3, fF: 2.05, head: 0.3, phone: 1 });
if (f === "lean") return Object.assign(base, { lean: -0.16, tF: -0.12, sF: 0, tB: 0.28, sB: -0.1, aF: 0.45, fF: 1.85, aB: 0.35, fB: 1.85 });
if (f === "talk0") return Object.assign(base, { aF: 0.65, fF: 1.0, head: 0.06 });
if (f === "talk1") return Object.assign(base, { aF: 0.95, fF: 0.45, head: -0.04, bob: 0.4 });
if (f === "dance0") return Object.assign(base, { bob: 1, lean: -0.08, aF: 2.4, fF: 0.6, aB: -0.7, fB: -1.0, tF: 0.35, sF: -0.6, tB: -0.2 });
if (f === "dance1") return Object.assign(base, { bob: -0.5, lean: 0.14, aF: 0.6, fF: 1.6, aB: -2.4, fB: -0.6, tF: -0.2, tB: 0.4, sB: -0.6 });
if (f === "hips") return Object.assign(base, { aF: 0.6, fF: -1.7, aB: -0.6, fB: 1.7, head: -0.05 });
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
const fit = o.outfit || "trench", skinC = o.skin || "#e8b48a";
const sleeve = fit === "vest" ? skinC : o.coat, sleeveB = fit === "vest" ? shade(skinC, 0.7) : coatB;
// a backpack sits behind everything
if (o.acc === "backpack") inkPoly(ctx, [[sx - 9, sy + 2], [sx - 3, sy + 1], [hx - 3, hy + 4], [hx - 10, hy + 3]], shade(o.vcol || o.trim, 0.45));
// back leg and back arm
if (!o.robe) {
const fb = limb(hx - 2, hy, p.tB, 14, p.sB, 14, legW, pantsB);
inkLine(ctx, [fb, [fb[0] + 5, fb[1]]], 3.5 * bulk, "#0c0a12");
}
const shB = [sx - 3, sy + 2];
const hb = limb(shB[0], shB[1], p.aB, 10, p.fB, 10, armW, sleeveB);
// coat tail: a long coat hangs and sways a little; jackets and hoodies have none
const tail = p.smear ? 10 : fit === "trench" ? (p.run ? 4.5 : 3) : fit === "suit" ? 1 : -1;
if (tail >= 0) inkPoly(ctx, [[sx - 5, sy + 1], [hx - 8 - tail, hy + 15 - (p.run ? 1 : 0)], [hx - 2 - tail * 0.4, hy + 18], [hx + 2, hy + 6]], coatB);
if (fit === "hoodie") inkPoly(ctx, [[sx - 7, sy - 1], [sx - 2, sy - 3], [sx + 1, sy + 1], [sx - 5, sy + 4]], coatB);
// torso: angular coat with a hard shadow on the back half
const w1 = 7 * bulk, w2 = 8 * bulk;
if (o.robe) {
inkPoly(ctx, [[sx - w1, sy], [sx + w1, sy + 1], [hx + 13, 76], [hx - 14, 76]], o.coat);
inkPoly(ctx, [[sx - w1, sy], [sx - 1, sy], [hx - 2, 76], [hx - 14, 76]], coatB, 0);
} else {
const hem = fit === "bomber" || fit === "hoodie" ? 5 : fit === "vest" ? 6 : 9;
inkPoly(ctx, [[sx - w1, sy - 1], [sx + w1, sy + 1], [hx + w2, hy + hem], [hx - w2, hy + hem]], o.coat);
inkPoly(ctx, [[sx - w1, sy - 1], [sx - 1, sy], [hx - 2, hy + hem], [hx - w2, hy + hem]], coatB, 0);
if (fit === "bomber") inkLine(ctx, [[hx - w2 + 1, hy + hem - 1], [hx + w2 - 1, hy + hem - 1]], 2, shade(o.trim, 0.7));
if (fit === "hoodie") inkLine(ctx, [[hx - 1, hy - 1], [hx + 5, hy - 1]], 1.2, coatB);
if (fit === "suit") { inkLine(ctx, [[sx + 1, sy + 1], [sx + 4, sy + 7]], 1.2, shade(o.coat, 1.4)); }
}
if (fit !== "suit" && fit !== "hoodie") glowLine(ctx, [[hx - w2 + 1, hy + 1], [hx + w2 - 1, hy + 1]], 1.6, o.trim);
if (fit === "trench" || fit === "bomber") glowLine(ctx, [[sx + 2, sy + 2], [hx + 3, hy + 8]], 1.2, o.trim);
if (fit === "hoodie") glowLine(ctx, [[sx + 3, sy + 3], [sx + 3, sy + 8]], 1, o.trim);
if (o.acc === "chain") glowLine(ctx, [[sx - 1, sy + 1], [sx + 3, sy + 7], [sx + 6, sy + 1]], 1.2, "#ffd23f");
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
if (o.acc === "scarf") inkPoly(ctx, [[sx - 5, sy - 1], [sx + 5, sy], [sx + 4, sy + 3], [sx - 4, sy + 3], [sx - 9, sy + 9], [sx - 10, sy + 6]], o.vcol || o.trim);
if (o.hairStyle === "afro" && o.hair) { ctx.beginPath(); ctx.arc(cx - 1.5, cy - 2.5, hr + 3.5, 0, 7); ctx.fillStyle = INK; ctx.fill(); ctx.beginPath(); ctx.arc(cx - 1.5, cy - 2.5, hr + 2.3, 0, 7); ctx.fillStyle = o.hair; ctx.fill(); }
if (o.hairStyle === "long" && o.hair) inkPoly(ctx, [[cx - hr - 1, cy + hr + 5], [cx - hr - 2, cy - hr * 0.4], [cx - 2, cy - hr + 1], [cx - 2, cy + hr + 6]], shade(o.hair, 0.8));
const head = [[cx - hr, cy - hr * 0.6], [cx - hr * 0.4, cy - hr], [cx + hr * 0.7, cy - hr * 0.9], [cx + hr, cy - hr * 0.1], [cx + hr * 0.75, cy + hr * 0.8], [cx - hr * 0.3, cy + hr], [cx - hr, cy + hr * 0.4]];
inkPoly(ctx, head, o.skull ? "#e8e0d0" : skin);
inkPoly(ctx, [[cx - hr, cy - hr * 0.6], [cx - hr * 0.2, cy - hr * 0.5], [cx - hr * 0.3, cy + hr], [cx - hr, cy + hr * 0.4]], shade(o.skull ? "#e8e0d0" : skin, 0.6), 0);
if (o.ears) {
inkPoly(ctx, [[cx - 2, cy - 3], [cx - 12, cy - 7], [cx - 3, cy + 1]], skin);
inkPoly(ctx, [[cx + 2, cy - 4], [cx + 9, cy - 10], [cx + 4, cy - 1]], skin);
}
if (o.hair) {
const hs = o.hairStyle || "spiky", H = o.hair;
if (hs === "spiky") inkPoly(ctx, [[cx - hr - 1, cy - 1], [cx - hr - 4, cy - hr - 2], [cx - 2, cy - hr - 4], [cx + 1, cy - hr - 1], [cx + 5, cy - hr - 4], [cx + hr + 1, cy - hr * 0.5], [cx - 1, cy - hr * 0.6]], H);
else if (hs === "mohawk") { inkPoly(ctx, [[cx - hr, cy - hr * 0.4], [cx - hr + 1, cy - hr + 0.5], [cx + hr - 1, cy - hr + 0.5], [cx + hr, cy - hr * 0.5], [cx - 1, cy - hr * 0.5]], shade(H, 0.5), 1.5); inkPoly(ctx, [[cx - 4, cy - hr + 1], [cx - 5, cy - hr - 5], [cx - 2, cy - hr - 1], [cx, cy - hr - 7], [cx + 2, cy - hr - 1], [cx + 4, cy - hr - 6], [cx + 5, cy - hr + 1]], H); }
else if (hs === "long") inkPoly(ctx, [[cx - hr - 1, cy + 2], [cx - hr - 2, cy - hr * 0.7], [cx - 2, cy - hr - 2], [cx + hr, cy - hr * 0.7], [cx + hr + 1, cy - 1], [cx + 1, cy - hr * 0.45], [cx - hr + 3, cy + 2]], H);
else if (hs === "bun") { inkPoly(ctx, [[cx - hr, cy - 1], [cx - hr - 1, cy - hr + 1], [cx, cy - hr - 1.5], [cx + hr, cy - hr * 0.5], [cx - 1, cy - hr * 0.5]], H); ctx.beginPath(); ctx.arc(cx - hr + 1, cy - hr - 1, 3.6, 0, 7); ctx.fillStyle = INK; ctx.fill(); ctx.beginPath(); ctx.arc(cx - hr + 1, cy - hr - 1, 2.5, 0, 7); ctx.fillStyle = H; ctx.fill(); }
else if (hs === "buzz") inkPoly(ctx, [[cx - hr, cy], [cx - hr + 0.5, cy - hr + 1], [cx + hr - 1, cy - hr + 0.5], [cx + hr, cy - hr * 0.45], [cx - hr + 2, cy - hr * 0.3]], H, 1.5);
else if (hs === "afro") inkPoly(ctx, [[cx - 1, cy - hr + 1], [cx + hr + 1, cy - hr * 0.6], [cx + hr, cy - hr * 0.2], [cx, cy - hr * 0.4]], H, 1.5);
else if (hs === "swept") inkPoly(ctx, [[cx - hr - 1, cy], [cx - hr - 2, cy - hr - 1], [cx, cy - hr - 3], [cx + hr + 3, cy - hr * 0.55], [cx + hr + 1, cy - 0.5], [cx + 2, cy - hr * 0.45], [cx - hr + 2, cy - hr * 0.2]], H);
}
if (o.hood) inkPoly(ctx, [[cx - hr - 2, cy + hr], [cx - hr - 3, cy - hr], [cx + 1, cy - hr - 4], [cx + hr + 1, cy - hr * 0.2], [cx + 1, cy - hr * 0.5], [cx - hr + 2, cy + hr * 0.2]], o.hood);
if (o.beard) inkPoly(ctx, [[cx - 1, cy + 2], [cx + hr + 1, cy + 1], [cx + 3, cy + hr + 9], [cx - 3, cy + hr + 3]], o.beard);
if (o.skull) { inkPoly(ctx, [[cx + 1, cy - 2], [cx + 4, cy - 2], [cx + 4, cy + 1], [cx + 1, cy + 1]], o.visor, 1); inkLine(ctx, [[cx + 1, cy + 4], [cx + 5, cy + 4]], 1, INK); }
else if (o.face && o.face !== "visor") {
const V = o.visor || "#22e8ff";
if (o.face === "shades") { inkPoly(ctx, [[cx + 0.5, cy - 2.2], [cx + hr + 1.5, cy - 2], [cx + hr + 1, cy + 0.8], [cx + 1, cy + 0.8]], "#0a0810", 1.5); ctx.fillStyle = V; ctx.fillRect(cx + hr - 1, cy - 1.6, 1.5, 1); }
else if (o.face === "goggles") { ctx.fillStyle = INK; ctx.fillRect(cx + 1, cy - 1.5, 2, 2); inkLine(ctx, [[cx - hr, cy - hr + 2.5], [cx + hr, cy - hr + 2]], 1.5, "#2a2030"); ctx.save(); ctx.shadowColor = V; ctx.shadowBlur = 4; inkPoly(ctx, [[cx + 1, cy - hr + 0.5], [cx + hr + 1, cy - hr + 0.5], [cx + hr + 1, cy - hr + 3.5], [cx + 1, cy - hr + 3.5]], V, 1.2); ctx.restore(); }
else if (o.face === "mask") { ctx.fillStyle = INK; ctx.fillRect(cx + 2, cy - 2, 2, 2); inkPoly(ctx, [[cx - 1, cy + 1], [cx + hr + 1.5, cy + 0.5], [cx + hr * 0.8, cy + hr * 0.9], [cx - hr * 0.3, cy + hr]], "#1a1622", 1.5); glowLine(ctx, [[cx + 1, cy + 3], [cx + hr, cy + 2.5]], 1, V); }
else if (o.face === "cybereye") { ctx.save(); ctx.shadowColor = V; ctx.shadowBlur = 6; ctx.fillStyle = V; ctx.fillRect(cx + 2, cy - 2.5, 3, 3); ctx.restore(); inkLine(ctx, [[cx + 1, cy - 3.5], [cx + 6, cy - 3.5]], 1, "#9aa0b0"); }
else { ctx.fillStyle = INK; ctx.fillRect(cx + 2, cy - 2, 2, 2.5); }
} else if (o.visor) {
ctx.save();
ctx.shadowColor = o.visor;
ctx.shadowBlur = 5;
inkPoly(ctx, [[cx - 1, cy - 2.5], [cx + hr + 2, cy - 2], [cx + hr + 1, cy + 1.5], [cx - 1, cy + 1]], o.visor, 1.5);
ctx.restore();
} else { ctx.fillStyle = INK; ctx.fillRect(cx + 2, cy - 2, 2, 2.5); }
if (o.acc === "headphones") { ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(cx - 0.5, cy - 0.5, hr + 1, Math.PI * 1.08, Math.PI * 1.92); ctx.stroke(); ctx.strokeStyle = "#3a3446"; ctx.lineWidth = 1.5; ctx.stroke(); inkPoly(ctx, [[cx - 4.5, cy - 2.5], [cx - 1, cy - 2.5], [cx - 1, cy + 2.5], [cx - 4.5, cy + 2.5]], o.vcol || o.trim, 1.5); }
if (o.acc === "cap") { inkPoly(ctx, [[cx - hr, cy - hr * 0.35], [cx - hr + 1, cy - hr - 2], [cx + hr - 1, cy - hr - 2], [cx + hr, cy - hr * 0.35]], o.vcol || o.trim); inkPoly(ctx, [[cx + hr - 2, cy - hr * 0.45], [cx + hr + 5, cy - hr * 0.35], [cx + hr + 5, cy - hr * 0.05], [cx + hr - 2, cy - hr * 0.1]], shade(o.vcol || o.trim, 0.6), 1.5); }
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
inkLine(ctx, [shF, k, hand], armW, sleeve);
if (fit === "vest") inkLine(ctx, [shF, P(shF[0], shF[1], p.aF, 3)], armW + 0.5, o.coat);
if (p.phone) { ctx.save(); ctx.shadowColor = "#22e8ff"; ctx.shadowBlur = 6; inkPoly(ctx, [[hand[0] + 0.5, hand[1] - 6], [hand[0] + 3.5, hand[1] - 6], [hand[0] + 3.5, hand[1] + 0.5], [hand[0] + 0.5, hand[1] + 0.5]], "#9ff3ff", 1.2); ctx.restore(); }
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
// An OmniGuild Compliance drone: quad rotors, siren, a little feedback screen.
function drawDrone(ctx, f, o) {
const fi = FI[f] || 0;
const bob = f === "idle1" || f === "run1" || f === "run3" ? -2 : 0;
const tilt = f === "hit" ? 0.25 : f.startsWith("atk") ? -0.12 : 0;
ctx.save();
ctx.translate(40, 40 + bob);
ctx.rotate(tilt);
ctx.translate(-40, -40);
for (const sx of [-1, 1]) {
inkLine(ctx, [[40, 38], [40 + sx * 24, 30]], 3, "#2a2a34");
const w = fi % 2 ? 16 : 10;
inkPoly(ctx, [[40 + sx * 24 - w / 2, 28], [40 + sx * 24 + w / 2, 28], [40 + sx * 24 + w / 2, 31], [40 + sx * 24 - w / 2, 31]], "#9a9aa6", 1.5);
}
inkPoly(ctx, [[24, 50], [28, 34], [52, 34], [56, 50], [48, 56], [32, 56]], o.coat);
inkPoly(ctx, [[24, 50], [28, 34], [32, 34], [30, 54]], shade(o.coat, 0.6), 0);
const red = fi % 2 === 0;
ctx.save(); ctx.shadowColor = red ? "#ff3b3b" : "#22e8ff"; ctx.shadowBlur = 8;
inkPoly(ctx, [[34, 34], [36, 28], [44, 28], [46, 34]], red ? "#ff3b3b" : "#22e8ff", 1.5);
ctx.restore();
ctx.fillStyle = "#07050c"; ctx.fillRect(32, 40, 16, 8);
ctx.fillStyle = o.trim; ctx.fillRect(34, 42, 3, 3); ctx.fillRect(43, 42, 3, 3);
if (f.startsWith("atk")) glowLine(ctx, [[40, 56], [36, 64], [44, 68], [38, 76]], 2, "#ffe36e");
else inkLine(ctx, [[40, 56], [40, 62]], 2, "#2a2a34");
ctx.restore();
}
// ---- cop-chase pursuers: same ink-and-neon sprite sheets, light bars flash on alternate frames ----
function lightBar(ctx, x, y, w, fi) {
const red = fi % 2 === 0;
ctx.save(); ctx.shadowBlur = 10;
ctx.shadowColor = "#ff3b3b"; inkPoly(ctx, [[x, y], [x + 1, y - 4], [x + w / 2, y - 4], [x + w / 2, y]], red ? "#ff3b3b" : "#4a1418", 1.5);
ctx.shadowColor = "#2a6bff"; inkPoly(ctx, [[x + w / 2, y], [x + w / 2, y - 4], [x + w - 1, y - 4], [x + w, y]], red ? "#141a44" : "#3a7bff", 1.5);
ctx.restore();
}
// An OmniGuild patrol hover-cruiser: white, a neon stripe, no wheels, a hover glow.
function drawCopCar(ctx, f, o) {
const fi = FI[f] || 0, bob = fi % 2 ? -1 : 0;
ctx.save(); ctx.translate(0, bob);
ctx.save(); ctx.shadowColor = "#22e8ff"; ctx.shadowBlur = 9; ctx.fillStyle = "rgba(34,232,255,.6)"; ctx.fillRect(10, 71, 60, 3); ctx.restore();
inkPoly(ctx, [[3, 66], [5, 55], [19, 51], [27, 41], [55, 40], [65, 50], [77, 54], [77, 66]], o.coat);
inkPoly(ctx, [[4, 66], [5, 59], [77, 59], [77, 66]], shade(o.coat, 0.62), 0);
ctx.fillStyle = o.trim; ctx.fillRect(6, 56, 70, 3);
inkPoly(ctx, [[29, 51], [32, 44], [53, 44], [59, 51]], "#0a1a2a", 2);
inkLine(ctx, [[34, 49], [37, 45]], 1.5, "#8fd8ff");
inkLine(ctx, [[44, 44], [44, 51]], 2, "#111");
inkPoly(ctx, [[9, 66], [24, 66], [22, 71], [11, 71]], "#2a2a34", 2);
inkPoly(ctx, [[56, 66], [71, 66], [69, 71], [58, 71]], "#2a2a34", 2);
ctx.fillStyle = "#ffd23f"; ctx.fillRect(73, 57, 4, 3);
ctx.fillStyle = "#ff3b3b"; ctx.fillRect(4, 57, 3, 3);
// a shield badge on the door (no lettering: the sprite mirrors when it turns)
inkPoly(ctx, [[36, 60], [44, 60], [44, 64], [40, 67], [36, 64]], "#ffd23f", 1); ctx.fillStyle = "#1a1e2e"; ctx.fillRect(39, 61, 2, 4);
lightBar(ctx, 33, 41, 16, fi);
ctx.restore();
}
// The SWAT van: a tall armored box with a ram plate, chunky wheels and a yellow stencil.
function drawSwatVan(ctx, f, o) {
const fi = FI[f] || 0, bob = fi % 2 ? -1 : 0;
ctx.save(); ctx.translate(0, bob);
inkPoly(ctx, [[3, 68], [3, 34], [52, 33], [60, 44], [77, 50], [77, 68]], o.coat);
inkPoly(ctx, [[3, 68], [3, 34], [10, 34], [10, 68]], shade(o.coat, 0.6), 0);
inkPoly(ctx, [[54, 46], [59, 38], [64, 46]], "#0a1a2a", 2);
inkPoly(ctx, [[57, 47], [74, 51], [74, 56], [57, 56]], "#0a1a2a", 2);
inkPoly(ctx, [[74, 58], [79, 58], [79, 68], [74, 68]], "#3a3a44", 2);
ctx.fillStyle = o.trim; ctx.fillRect(12, 52, 44, 3);
// hazard chevrons and a big shield (no lettering: the sprite mirrors when it turns)
for (let i = 0; i < 4; i++) inkPoly(ctx, [[12 + i * 9, 58], [16 + i * 9, 58], [20 + i * 9, 63], [16 + i * 9, 63]], o.trim, 0);
inkPoly(ctx, [[28, 38], [44, 38], [44, 45], [36, 50], [28, 45]], o.trim, 1.5); ctx.fillStyle = "#1c2030"; ctx.fillRect(34, 40, 4, 7); ctx.fillRect(31, 42, 10, 2);
for (const wx of [17, 62]) { ctx.fillStyle = "#0a0a10"; ctx.beginPath(); ctx.arc(wx, 69, 7, 0, 7); ctx.fill(); ctx.fillStyle = "#6a6a76"; ctx.beginPath(); ctx.arc(wx, 69, 2.5, 0, 7); ctx.fill(); }
inkLine(ctx, [[22, 36], [22, 66]], 1.5, shade(o.coat, 0.5));
ctx.fillStyle = "#ffd23f"; ctx.fillRect(74, 52, 3, 3);
lightBar(ctx, 14, 34, 26, fi);
ctx.restore();
}
// The searchlight chopper: a bubble cockpit, a tail boom, a rotor smear and a belly lamp.
function drawChopper(ctx, f, o) {
const fi = FI[f] || 0;
const tilt = f.startsWith("run") ? 0.08 : 0;
ctx.save(); ctx.translate(40, 52); ctx.rotate(tilt); ctx.translate(-40, -52);
inkLine(ctx, [[46, 50], [76, 44]], 4, o.coat);
inkPoly(ctx, [[72, 36], [78, 36], [78, 48], [72, 46]], o.coat, 2);
inkPoly(ctx, [[14, 54], [18, 40], [30, 34], [48, 34], [56, 44], [54, 58], [22, 60]], o.coat);
inkPoly(ctx, [[18, 52], [21, 41], [31, 36], [34, 52]], "#0a1a2a", 2);
inkLine(ctx, [[23, 44], [27, 40]], 1.5, "#8fd8ff");
ctx.fillStyle = o.trim; ctx.fillRect(36, 46, 16, 2);
inkLine(ctx, [[20, 66], [54, 66]], 2, "#2a2a34"); inkLine(ctx, [[26, 60], [24, 66]], 2, "#2a2a34"); inkLine(ctx, [[46, 60], [48, 66]], 2, "#2a2a34");
inkLine(ctx, [[36, 34], [36, 28]], 3, "#2a2a34");
const w = fi % 2 ? 34 : 24;
ctx.fillStyle = "rgba(200,210,230,.55)"; ctx.fillRect(36 - w, 26, w * 2, 3);
ctx.save(); ctx.shadowColor = "#fff6c0"; ctx.shadowBlur = 10; inkPoly(ctx, [[30, 58], [42, 58], [40, 62], [32, 62]], "#fff6c0", 1.5); ctx.restore();
ctx.save(); ctx.shadowBlur = 8; const red = fi % 2 === 0; ctx.shadowColor = red ? "#ff3b3b" : "#2a6bff"; ctx.fillStyle = red ? "#ff3b3b" : "#3a7bff"; ctx.fillRect(77, 34, 3, 3); ctx.restore();
ctx.restore();
}
function makeChopper(type, col) {
const inner = charGroup(sheetFor("mon:" + type, drawChopper, { coat: "#252a38", trim: col }, 1.6), 3.4, 0.01);
inner.position.y = 3.8;
const g = new THREE.Group();
g.add(inner);
g.userData.spr = inner.userData.spr;
g.userData.h = inner.userData.h;
// the searchlight: a faint cone down to a bright disc on the ground
const add = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide };
const cone = new THREE.Mesh(new THREE.ConeGeometry(1.7, 3.9, 18, 1, true), new THREE.MeshBasicMaterial(Object.assign({ color: 0xfff2b0, opacity: 0.1 }, add)));
cone.position.y = 1.95;
const disc = new THREE.Mesh(new THREE.CircleGeometry(1.7, 24), new THREE.MeshBasicMaterial(Object.assign({ color: 0xfff2b0, opacity: 0.28 }, add)));
disc.rotation.x = -Math.PI / 2; disc.position.y = 0.06;
const beam = new THREE.Group(); beam.add(cone); beam.add(disc);
g.add(beam);
g.userData.beam = beam;
return g;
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
crispSheet(ctx, c.width, c.height);
const tex = new THREE.CanvasTexture(c);
tex.magFilter = SHARP ? THREE.LinearFilter : THREE.NearestFilter;
tex.minFilter = SHARP ? THREE.LinearFilter : THREE.NearestFilter;
tex.generateMipmaps = false;
const sh = { tex, fw, fh, scale: s };
SHEETS.set(key, sh);
return sh;
}
// Clean pixel art: the canvas paths are drawn anti-aliased, so snap alpha to
// fully on/off (no grey fringe or shimmer under alpha-test) and add a 1 px
// dark outline wherever a coloured pixel touches empty space.
function crispSheet(ctx, w, h) {
const im = ctx.getImageData(0, 0, w, h), d = im.data;
for (let i = 3; i < d.length; i += 4) d[i] = d[i] >= 120 ? 255 : 0;
const out = new Uint8Array(w * h);
for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
const i = y * w + x;
if (d[i * 4 + 3]) continue;
for (const j of [i - 1, i + 1, i - w, i + w]) {
if (!d[j * 4 + 3]) continue;
const lum = d[j * 4] * 0.3 + d[j * 4 + 1] * 0.59 + d[j * 4 + 2] * 0.11;
if (lum > 36) { out[i] = 1; break; }
}
}
for (let i = 0; i < out.length; i++) if (out[i]) { d[i * 4] = 7; d[i * 4 + 1] = 5; d[i * 4 + 2] = 14; d[i * 4 + 3] = 255; }
ctx.putImageData(im, 0, 0);
}
// A sprite for an entity: the sheet's texture cloned so each one can show
// its own frame and face its own way.
function makeSprite(sheet, height, ghost) {
const tex = sheet.tex.clone();
tex.needsUpdate = true;
tex.repeat.set(1 / NF, 1);
const mat = sharpen(new THREE.SpriteMaterial({ map: tex, transparent: !!ghost, opacity: ghost ? 0.7 : 1, alphaTest: ghost ? 0.05 : 0.5, depthWrite: !ghost }));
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
// The character builder's options. The server stores one index per field.
const LOOK = {
b: [["Average", 1, 1], ["Slim", 0.84, 1.04], ["Bulky", 1.24, 1], ["Lanky", 0.86, 1.14], ["Short", 1.06, 0.88]],
s: ["#f0c8a0", "#e8b48a", "#c68a5e", "#8a5a3a", "#5a3a26", "#9ad0b0"],
h: ["spiky", "mohawk", "long", "bun", "buzz", "afro", "swept", "hood", "none"],
hc: ["#15121e", "#5a3a26", "#e8c070", "#e8e0d0", "#ff2ec4", "#22e8ff", "#a6ff2e", "#ff7a1a", "#b44dff"],
o: ["trench", "hoodie", "bomber", "vest", "suit", "jumpsuit"],
c: ["#3a2f6a", "#6a1f4a", "#1f4a5a", "#2a2a34", "#7a2a1a", "#2a5a2a", "#d8d4e0", "#c8a030", "#141218", "#8a1a8a"],
t: ["#ff2ec4", "#22e8ff", "#a6ff2e", "#ffb020", "#b44dff", "#ff3b3b"],
f: ["visor", "shades", "goggles", "mask", "cybereye", "none"],
a: ["none", "headphones", "scarf", "chain", "backpack", "cap"],
v: ["#22e8ff", "#ff2ec4", "#a6ff2e", "#ffb020", "#b44dff", "#ff3b3b"],
};
const LOOK_NAMES = { b: "Body", s: "Skin", h: "Hair", hc: "Hair colour", o: "Outfit", c: "Outfit colour", t: "Neon trim", f: "Face", a: "Extra", v: "Glow colour" };
const LOOK_LABEL = { h: ["Spiky", "Mohawk", "Long", "Bun", "Buzz", "Afro", "Swept", "Hood up", "Bald"], o: ["Trench coat", "Hoodie", "Bomber", "Vest", "Suit", "Jumpsuit"], f: ["Visor", "Shades", "Goggles", "Mask", "Cyber-eye", "Bare face"], a: ["Nothing", "Headphones", "Scarf", "Gold chain", "Backpack", "Cap"] };
function lookOpts(l) {
const g = (k) => LOOK[k][Math.max(0, Math.min(LOOK[k].length - 1, l[k] | 0))];
const [, bulk, tall] = g("b"), hs = g("h"), fit = g("o"), coat = g("c");
const o = { coat, trim: g("t"), skin: g("s"), hair: hs === "none" || hs === "hood" ? null : g("hc"), hairStyle: hs, hood: hs === "hood" ? shade(coat, 0.8) : null, outfit: fit, face: g("f"), visor: g("v"), vcol: g("v"), acc: g("a") === "none" ? null : g("a"), bulk, tall, pants: fit === "jumpsuit" ? shade(coat, 0.75) : fit === "suit" ? shade(coat, 0.6) : "#2e2a40", run: true };
if (fit === "suit") o.tie = g("t");
return o;
}
function heroOpts(name, eq, look) {
let h = 0;
for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
const trim = NEON[h % NEON.length];
const coat = "#" + new THREE.Color().setHSL(((h >> 3) % 360) / 360, 0.45, 0.36).getHexString();
const o = look ? lookOpts(look) : { coat, pants: "#2e2a40", trim, visor: NEON[(h >> 5) % NEON.length], hair: ["#15121e", "#e8e0d0", "#ff2ec4", "#22e8ff"][(h >> 7) % 4], skin: ["#e8b48a", "#c68a5e", "#8a5a3a", "#f0c8a0"][(h >> 9) % 4], run: true };
eq = eq || {};
const hand = eq.hand && ITEMS[eq.hand];
if (hand) o.weapon = "#" + new THREE.Color(RCOL[hand.rarity] || 0xb9b9b9).lerp(new THREE.Color(1, 1, 1), 0.35).getHexString();
const head = eq.head && ITEMS[eq.head];
if (head) {
o.hair = null; o.hood = null; if (o.acc === "cap") o.acc = null;
o.hat = head.id === "crown-meh" ? "crown" : head.id === "questionable-hat" ? "top" : "cone";
o.hatCol = "#" + new THREE.Color(RCOL[head.rarity] || 0x888888).getHexString();
}
o.slash = hand ? o.weapon : "#e8fbff";
return o;
}
const RCOL = { common: 0xb9b9b9, uncommon: 0x5fd35f, rare: 0x4aa8ff, mythic: 0xff7a1a, pet: 0xffd23f, quest: 0xc77dff };
// Players are drawn at 1.5x resolution so they read sharper than the crowd.
const HERO_RES = 1.5;
function makeHero(info) {
const o = heroOpts(info.name || "?", info.eq, info.look);
const key = "hero:" + JSON.stringify(o);
const g = charGroup(sheetFor(key, drawHuman, o, HERO_RES), 2.1);
heroRing(g, o.trim);
return g;
}
// a neon ring at the feet in the player's trim colour, so heroes stand out from the crowd
function heroRing(g, col) {
const r = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.44, 24), new THREE.MeshBasicMaterial({ color: neonCol(col, 0.2), transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide }));
r.rotation.x = -Math.PI / 2;
r.position.y = 0.045;
r.renderOrder = 2;
g.add(r);
g.userData.ring = r;
}
function dressPlayer(e) {
if (typeof dressVehicle === "function") setTimeout(() => dressVehicle(e), 0);
const o = heroOpts(e.info.name || "?", e.info.eq, e.info.look);
const key = "hero:" + JSON.stringify(o);
const u = e.obj.userData;
if (u.ring) u.ring.material.color.copy(neonCol(o.trim, 0.2));
if (u.key !== key) {
u.key = key;
const sh = sheetFor(key, drawHuman, o, HERO_RES);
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
if (def.shape === "drone") { g = charGroup(sheetFor("mon:" + type, drawDrone, { coat: "#3a3a4e", trim: col }), 1.6, 0.3); }
else if (def.shape === "enforcer") g = charGroup(sheetFor("mon:" + type, drawHuman, { coat: "#1e1e2a", pants: "#14141c", skin: "#2a2a38", trim: col, visor: "#ff3b3b", bulk: 1.45, headScale: 0.95, glove: "#2a2a34", weapon: "#ffd23f", weaponLen: 0.9, slash: "#ffe36e" }, 1.15), 2.3, 0.5);
else if (def.shape === "copcar") g = charGroup(sheetFor("mon:" + type, drawCopCar, { coat: "#e8ecf4", trim: col }, 1.6), 2.9, 0.95);
else if (def.shape === "swatvan") g = charGroup(sheetFor("mon:" + type, drawSwatVan, { coat: "#1c2030", trim: col }, 1.6), 3.3, 1.05);
else if (def.shape === "chopper") g = makeChopper(type, col);
else if (def.shape === "duck") g = charGroup(sheetFor("mon:" + type, drawDuck, { coat: col, visor: "#ff2ec4", antenna: "#ff2ec4" }), 1.55, 0.38);
else if (def.shape === "creep") g = charGroup(sheetFor("mon:" + type, drawCreep, { coat: col, trim: "#a6ff2e" }), 1.7, 0.45);
else g = charGroup(sheetFor("mon:" + type, drawHuman, { coat: "#3e3456", pants: "#2a2238", skin: col, trim: "#ff3b3b", visor: "#ff3b3b", hood: "#3e3456", ears: true, laptop: true, headScale: 1.15, run: true }), 1.5, 0.32);
return g;
}
// Each kind of customer and supplier gets its own silhouette and palette, so the
// crowd reads at a glance: hoodie coders, neon ravers, tall grey suits, hunched
// green ghouls, orange couriers. Shape first, colour second.
const NPC_LOOK = {
coder: { o: { coat: "#39415a", pants: "#1c2030", trim: "#22e8ff", visor: "#22e8ff", hood: "#2a3044", hair: null, laptop: true, bulk: 0.95 } },
raver: { scale: 0.92, o: { coat: "#c21f93", pants: "#3a1050", trim: "#a6ff2e", visor: "#ffd23f", hair: "#a6ff2e", weapon: "#a6ff2e", weaponLen: 0.45, bulk: 0.8 } },
suit: { h: 1.08, o: { coat: "#3a3a46", pants: "#24242c", trim: "#ffd23f", visor: "#c8d0e0", hair: "#15121e", tie: "#ff3b3b", tall: 1.12, bulk: 1.05 } },
ghoul: { scale: 0.95, h: 0.92, skin: "#8fae6a", o: { coat: "#4a5226", pants: "#2c2a18", trim: "#a6ff2e", visor: "#a6ff2e", hood: "#3a3f1c", hair: null, bulk: 1.2, tall: 0.85, ears: true } },
courier: { o: { coat: "#e8651e", pants: "#1e1a2a", trim: "#ffd23f", visor: "#22e8ff", hair: null, hat: "cone", hatCol: "#ffd23f", deck: "#ffd23f", bulk: 1.0 } },
doc: { o: { coat: "#d8dce8", pants: "#3a3f58", trim: "#3dffb4", visor: "#3dffb4", hair: "#e8e0d0", tie: "#3dffb4", bulk: 0.95 } },
sparky: { scale: 0.9, h: 0.92, skin: "#8fc46a", o: { coat: "#8a5a20", pants: "#2a2218", trim: "#ffb020", visor: "#ffb020", hair: null, hat: "cone", hatCol: "#ffb020", ears: true, glove: "#ffb020", bulk: 1.15 } },
intern: { o: { coat: "#e8ecf4", pants: "#2a2e44", trim: "#22e8ff", visor: "#22e8ff", hair: "#15121e", tie: "#22e8ff", laptop: true, bulk: 0.9 } },
// Lefty Grubbins: a hunched goblin pawnbroker, purple velvet, a gold chain and a jeweler's loupe
lefty: { scale: 0.92, h: 0.9, skin: "#7fae5a", o: { coat: "#5a2a6a", pants: "#24182a", trim: "#ffcc33", visor: "#ffcc33", hair: null, ears: true, tie: "#ffcc33", glove: "#ffcc33", bulk: 1.3, tall: 0.86 } },
// Jackpot Jolene: tall, sequined hot pink, big blonde hair, a gold top hat
jolene: { h: 1.1, skin: "#f0c8a0", o: { coat: "#ff2ec4", pants: "#3a0a2a", trim: "#ffd23f", visor: "#ff8ad8", hair: "#ffe080", hat: "top", hatCol: "#ffd23f", tie: "#ffd23f", tall: 1.1, bulk: 0.85 } },
// Dealer Unit 7: a chrome robot croupier with a welded-on bow tie
dealer7: { skin: "#c8d0e0", o: { coat: "#16161e", pants: "#101018", trim: "#22e8ff", visor: "#22e8ff", hair: null, tie: "#ff2ec4", glove: "#e8ecf4", headScale: 1.1, bulk: 1.05 } },
};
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
} else if (n.look === "citizen" || NPC_LOOK[n.id] || NPC_LOOK[n.buyer] || NPC_LOOK[n.supplier]) {
const L = NPC_LOOK[n.id] || NPC_LOOK[n.supplier] || NPC_LOOK[n.buyer] || {};
const skin = L.skin || ["#e8b48a", "#c68a5e", "#8a5a3a", "#f0c8a0"][n.id.length % 4];
const o = Object.assign({ coat: shade(col, 0.5), pants: "#221e30", trim: col, visor: col, skin, hair: ["#e8e0d0", "#ff2ec4", "#15121e"][n.id.length % 3], run: true }, L.o);
g = charGroup(sheetFor("npc:" + n.id, drawHuman, o, L.scale || 1), 2.0 * (L.h || 1));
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
function lerpEnt(e, x, y, way) {
const tx = x + 0.5, tz = y + 0.5;
if (e.to && e.to.x === tx && e.to.z === tz) return;
e.from = e.pos.clone();
e.to = new THREE.Vector3(tx, groundY(x, y), tz);
e.t0 = simNow;
e.tx = x;
e.ty = y;
e.way = null;
// only a real jump (teleport, area change) snaps; a fast diagonal run or a car glides
if (e.from.distanceTo(e.to) > (e.snap || 12)) { e.from = e.to.clone(); e.pos.copy(e.to); }
else if (Array.isArray(way) && way.length >= 2) {
// the server's corners for this tick: walk the bends instead of cutting through a wall
const pts = [e.from];
for (let i = 0; i + 1 < way.length; i += 2) pts.push(new THREE.Vector3(way[i] + 0.5, groundY(way[i], way[i + 1]), way[i + 1] + 0.5));
pts.push(e.to);
const cum = [0];
for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
if (cum[cum.length - 1] > 0.01) e.way = { pts, cum };
}
const dx = (e.way ? e.way.pts[1].x : tx) - e.from.x, dz = (e.way ? e.way.pts[1].z : tz) - e.from.z;
if (Math.abs(dx) + Math.abs(dz) > 0.01) e.obj.rotation.y = Math.atan2(dx, dz);
}
// a point k (0..1) of the way along this tick's walk, turning to face each leg
function wayAt(e, k) {
const { pts, cum } = e.way, d = k * cum[cum.length - 1];
let i = 1;
while (i < pts.length - 1 && cum[i] < d) i++;
const a = pts[i - 1], b = pts[i], L = cum[i] - cum[i - 1];
e.pos.lerpVectors(a, b, L > 0 ? Math.min(1, (d - cum[i - 1]) / L) : 1);
const dx = b.x - a.x, dz = b.z - a.z;
if (Math.abs(dx) + Math.abs(dz) > 0.01) e.obj.rotation.y = Math.atan2(dx, dz);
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
e.tag.innerHTML = `${e.info.w ? `<span class="wanted" title="Wanted by OmniGuild Compliance">${"★".repeat(e.info.w)}</span>` : ""}${esc(e.info.name)}${e.info.eg ? '<span class="eg" title="Read the weights">👁</span>' : ""}`;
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
if (/^chase-/.test(type)) e.snap = 9;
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
function removeMon(id) {
const e = mons.get(id);
if (!e) return;
scene.remove(e.obj);
if (e.tag) e.tag.remove();
if (e.bubble) e.bubble.remove();
const i = pickables.indexOf(e.pick);
if (i >= 0) pickables.splice(i, 1);
mons.delete(id);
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
pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), dist: cam.dist, mx: (a.x + b.x) / 2 };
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
cam.dist = Math.max(5, Math.min(42, pinch.dist * (pinch.d / Math.max(20, d))));
// two fingers sliding sideways turn the camera
const mx = (a.x + b.x) / 2; cam.yaw -= (mx - pinch.mx) * 0.008; pinch.mx = mx;
return;
}
if (drag) {
const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 8) drag.moved = true;
if (drag.moved) {
cam.yaw -= dx * 0.008;
cam.pitch = Math.max(0.35, Math.min(1.35, cam.pitch + dy * 0.005));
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
canvas.addEventListener("pointerleave", () => { hoverPt = null; $("#w-hover").hidden = true; hoverRing(null); });
canvas.addEventListener("wheel", (e) => {
e.preventDefault();
cam.dist = Math.max(5, Math.min(42, cam.dist * (1 + Math.sign(e.deltaY) * 0.1)));
}, { passive: false });
window.addEventListener("keydown", (e) => {
if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) { keys.add(e.key); e.preventDefault(); }
if (e.key === "Escape") { if (connected && !encOn()) send({ t: "stop" }); closePanels(); if (garageOpen) closeGarage(true); }
if ((e.key === "m" || e.key === "M") && connected) openFullMap($("#w-fullmap").hidden);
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
if (u.off) continue;
if (u.kind === "mon") { const m = mons.get(u.id); if (!m || m.dead || /^chase-/.test(m.type)) continue; } // a pursuer's sprite never eats a "run there" click
if (u.kind === "player" && u.id === myId) continue;
return { thing: u };
}
const g = ray.intersectObject(groundMesh, false)[0];
if (g) return { tile: [Math.floor(g.point.x), Math.floor(g.point.z)], point: g.point };
return null;
}
function describe(u) {
if (u.kind === "egg") return `<b>Talk:</b> ${esc((eggData() && eggData().ghost.name) || "???")}`;
if (u.kind === "mon") { const m = mons.get(u.id); return m ? `<b>Attack:</b> ${esc(m.def.name)} <small>(lvl ${m.def.level})</small>` : ""; }
if (u.kind === "npc") { const w = WANTS[u.id]; const pr = w && ECON && ECON.products[w[0]]; return u.o.supplier ? `<b>Buy from:</b> ${esc(u.o.name)}` : pr ? `<b>Sell:</b> ${esc(u.o.name)} <small>(wants ${w[1]} ${esc(pr.name)})</small>` : `<b>Talk:</b> ${esc(u.o.name)}`; }
if (u.kind === "player") { const p = players.get(u.id); return p ? `<b>${esc(p.info.name)}</b> <small>(Renown ${p.info.lvl || 1})</small>` : ""; }
if (u.kind === "thing") {
const t = u.o;
const verb = t.kind === "dronewreck" ? "Strip" : t.kind === "car" || t.kind === "hoverbike" ? "Drive" : t.kind === "pile" ? "Loot" : t.kind === "chest" ? "Open" : t.kind === "stranger" ? "Talk" : t.kind === "cake" ? "Eat" : "Look";
return `<b>${verb}:</b> ${esc(t.name)}${t.kind === "pile" && t.n ? ` <small>(${t.n} items)</small>` : ""}`;
}
const o = u.o;
if (!o) return "";
if (o.type === "scav") { const S = ECON && ECON.scav[o.src]; return `<b>${S ? S.verb : "Scavenge"}:</b> ${esc(o.name)} <small>(parts)</small>`; }
if (o.type === "garage") return `<b>Enter:</b> your garage <small>(build racks)</small>`;
if (o.type === "site") { const bs = bizOf() && (bizOf().sites || []).find((s) => s.id === o.site); return bs && !bs.lock ? `<b>Enter:</b> ${esc(o.name)} <small>(your cluster)</small>` : `<b>${esc(o.name)}</b> <small>${bs && bs.lock ? "padlocked: talk to Mags" : "for lease: talk to Mags"}</small>`; }
if (o.type === "drop") return `<b>Dead drop:</b> ${esc(o.name.replace(/^Dead Drop: /, ""))}`;
if (o.type === "hide") return `<b>Hide in:</b> ${esc(o.name)} <small>${chase ? "(only if they don't see you)" : "(for cop chases)"}</small>`;
const V = { fish: "Fish", fire: "Cook", bank: "Bank", stall: "Trade", lever: "Pull", billboard: "Look", sign: "Read", oracle: "Buy a snack (1 gold)", lookout: "Climb", stash: "Search", board: "Get a job", graffiti: "Read", poi: "Look", egg: o.egg === "roof" ? "Climb" : o.egg === "phone" ? "Answer" : o.egg === "graffiti" ? "Read" : "Look" };
const name = o.type === "billboard" ? o.title : o.name;
return `<b>${V[o.type] || "Look"}:</b> ${esc(name || "")}`;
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
if (!connected || encOn()) return;
activity();
if (window.matchMedia("(max-width: 760px)").matches && activeTab) setTab(null);
const hit = pickAt(cx, cy);
if (!hit) return;
if (hit.thing) {
const u = hit.thing;
if (u.kind === "mon") { const m = mons.get(u.id); if (m) game(m.def.examine || `${m.def.name}. It's watching you. Don't wave.`); return; }
if (u.kind === "npc") { send({ t: "act", k: "npc", id: u.id }); showMarker(u.o.x, u.o.y, true); return; }
if (u.kind === "player") { const p = players.get(u.id); if (p) { send({ t: "move", x: p.tx, y: p.ty }); showMarker(p.tx, p.ty); } return; }
if (u.kind === "thing") { send({ t: "act", k: "thing", id: u.id }); showMarker(u.o.x, u.o.y, true); return; }
if (u.kind === "egg") return eggGhostClick();
const o = u.o;
if (o.type === "egg" && o.egg === "graffiti" && eggGraffitiClick()) return;
if (o.type === "billboard") return openBillboard(o);
if (o.type === "sign") return game(o.text || o.examine);
send({ t: "act", k: "obj", id: o.id });
showMarker(o.x, o.y, true);
return;
}
const [x, y] = hit.tile;
chaseAuto = false; // you're steering yourself now
send({ t: "move", x, y });
showMarker(x, y);
chatter("walk", 0.08);
}

// ---------- combat feel: hit-stop, shake, swing arcs, knockback, flashes ----------
let simNow = 0, shakeAmt = 0;
function shakeCam(a) { shakeAmt = Math.min(0.6, Math.max(shakeAmt, a)); }
function fxAdd(obj, ms, update) {
scene.add(obj);
dyn.fx.push({ obj, t0: performance.now(), ms, update });
}
// A glowing arc in front of the attacker, like a stick-fighter swing.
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
simNow += dt * 1000;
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
{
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
for (const e of npcs.values()) {
let walking = false;
if (e.goal) {
const p = e.obj.position, dx = e.goal.x - p.x, dz = e.goal.z - p.z, d = Math.hypot(dx, dz);
if (d > 0.05) { const st = Math.min(d, dt * (e.speed || 3.4) * (d > 1.6 ? 2 : 1)); p.x += (dx / d) * st; p.z += (dz / d) * st; p.y = terrainY(p.x, p.z); e.obj.rotation.y = Math.atan2(dx, dz); walking = true; } else e.goal = null;
}
if (!walking && e.face != null) { e.obj.rotation.y = e.face; e.face = null; }
// standing NPCs fidget now and then, each on its own clock
if (!walking && !e.pose && real > (e.nextEmote || (e.nextEmote = real + 6000 + Math.random() * 30000))) { e.nextEmote = real + 14000 + Math.random() * 30000; if (!e.n.wander || Math.random() < 0.5) playEmote(e, ["phone", "shrug", "lean", "stretch", "phone", "lean"][Math.floor(Math.random() * 6)], real, false); }
animEnt(e, t, real, walking);
}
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
if (Math.random() < 0.08 && f.parent === scene) spawnSparks(new THREE.Vector3(f.position.x, f.position.y + 0.5, f.position.z), "#ff9a3c", 1, 0.4, 1.5);
}
for (const s of dyn.neon) {
const flick = Math.sin(t * 0.7 + s.seed) > 0.97 && Math.random() < 0.5;
s.sign.material.opacity = s.dead ? 0.08 : flick ? 0.25 : 1;
s.light.intensity = s.dead ? 0 : flick ? 0.3 : s.base;
}
try { eggFrame(real, t); } catch (e) { /* eggs are decoration: never stop the frame */ }
for (const d of dyn.drones) {
const u = d.userData;
u.a += u.s * dt;
d.position.set(MAP.w / 2 + Math.cos(u.a) * u.r, u.h + 4 + Math.sin(u.a * 3) * 0.4, MAP.h / 2 + Math.sin(u.a) * u.r);
d.rotation.y = -u.a + (u.s > 0 ? Math.PI : 0);
}
for (const r of dyn.ripples) r.children.forEach((c) => { const k = ((t * 0.7 + c.userData.phase) % 1); c.scale.setScalar(0.6 + k * 1.6); c.material.opacity = 0.9 * (1 - k); });
if (waterTex) { waterTex.offset.x = Math.floor(t * 4) / 16; waterTex.offset.y = Math.floor(t * 2.5) / 16; }
stepDecals(real);
if (marker && marker.visible && real - marker.userData.t > 900) marker.visible = false;
stepAtmo(dt);
stepDeco(t, dt);
stepRain(dt);
stepSparks(dt);
if (world.beam && world.beam.g.visible) { world.beam.gem.position.y = 3.4 + Math.sin(t * 3) * 0.3; world.beam.gem.rotation.y = t * 2; world.beam.g.children[2].scale.setScalar(1 + (t % 1) * 0.4); world.beam.g.children[2].material.opacity = 0.85 * (1 - (t % 1) * 0.7); const sc = world.beam.g.userData.side ? 0x22e8ff : 0xffd23f; world.beam.g.children.forEach((c) => c.material.color.set(sc)); }
if (world.tower) world.tower.blink.visible = world.step < 4 && Math.sin(t * 4) > 0;
if (world.airship) {
const A = world.airship;
A.beacon.visible = Math.sin(t * 5) > -0.2;
// fade the wreck when you're standing next to it so it never hides you
const near = Math.hypot(cam.x - A.cx, cam.z - A.cz) < 11;
A.skin.opacity += ((near ? 0.28 : 1) - A.skin.opacity) * Math.min(1, dt * 6);
A.skin.depthWrite = A.skin.opacity > 0.9;
}
stepFx(real);
stepThings(t);
stepWalker(dt, t);
stepTracker();
stepWalk(dt, real);
stepPeds(dt, t);
stepVents(dt);
stepGag(real, t);
try { stepChase(dt, t, real); } catch (e) { /* the chase layer is decoration: never stop the frame */ }
{ const meS = players.get(myId); snd.step(dt, distAt(cam.x, cam.z), !!(meS && meS.moving), !!(meS && meS.info.veh)); }
// camera: follow me, or ride the trailer's rails
const me = players.get(myId);
if (!(TRL.on && trlFrame(dt, t, real))) {
const tx = me ? me.pos.x : cam.x, tz = me ? me.pos.z : cam.z;
cam.x += (tx - cam.x) * Math.min(1, dt * 14);
cam.z += (tz - cam.z) * Math.min(1, dt * 14);
}
const cy = Math.cos(cam.pitch) * cam.dist;
camera.position.set(cam.x + Math.sin(cam.yaw) * cy, Math.sin(cam.pitch) * cam.dist + 0.5, cam.z + Math.cos(cam.yaw) * cy);
if (shakeAmt > 0.002) {
camera.position.x += (Math.random() - 0.5) * shakeAmt;
camera.position.y += (Math.random() - 0.5) * shakeAmt;
camera.position.z += (Math.random() - 0.5) * shakeAmt;
shakeAmt *= Math.pow(0.002, dt);
}
camera.lookAt(cam.x, 0.6, cam.z);
moon.position.set(cam.x - 12, 30, cam.z + 9);
moon.target.position.set(cam.x, 0, cam.z);
render();
// labels
const meE = players.get(myId);
for (const e of players.values()) {
place(e.tag, e.pos, 1.95);
if (e.bubble) { if (real > e.bubbleUntil) { e.bubble.remove(); e.bubble = null; } else place(e.bubble, e.pos, 2.2); }
}
for (const e of mons.values()) {
}
// NPC name tags: nearest first, and a tag that would sit on top of a nearer one hides
// (no more "MoxJunkCarCourier" pileups); the hovered or tracked one always shows.
const hudTop = (window.innerHeight - (document.getElementById("w-bar").offsetHeight || 66)) - (window.innerWidth <= 760 ? 150 : 0);
const tagList = [];
for (const e of npcs.values()) tagList.push([Math.hypot(e.obj.position.x - cam.x, e.obj.position.z - cam.z), e]);
tagList.sort((u, v) => u[0] - v[0]);
const tagBoxes = [];
for (const [dist, e] of tagList) {
const far = dist > 30;
if (e.hidden || far) { e.tag.style.display = "none"; if (e.bubble) e.bubble.style.display = "none"; continue; }
const ts = place(e.tag, e.obj.position, e.tagH || 1.85);
if (ts) { const w = Math.max(40, (e.tag.textContent || "").length * 7.5); if (tagBoxes.some((q) => Math.abs(q[0] - ts.x) < (q[2] + w) / 2 && Math.abs(q[1] - ts.y) < 16)) e.tag.style.display = "none"; else tagBoxes.push([ts.x, ts.y, w]); }
if (e.bubble) {
if (real > e.bubbleUntil) { e.bubble.remove(); e.bubble = null; continue; }
const bs = place(e.bubble, e.obj.position, (e.tagH || 1.85) + 0.5);
// never under the HUD: hide a bubble whose speaker is down by the bottom bar
if (bs && bs.y > hudTop - 30) e.bubble.style.display = "none";
e.bubble.classList.toggle("out", real > e.bubbleUntil - 600);
}
}
stepPlaceTags(hudTop, tagBoxes);
$("#w-compass").style.transform = `rotate(${cam.yaw}rad)`;
drawMini();
if (hoverPt && real - lastHover > 80) {
lastHover = real;
const hit = pickAt(hoverPt.x, hoverPt.y);
const h = $("#w-hover");
const text = hit && hit.thing ? describe(hit.thing) : "";
const hp = hit && hit.thing ? thingPos(hit.thing) : null;
hoverRing(hp, hit && hit.thing ? hoverColor(hit.thing) : 0);
canvas.style.cursor = hit && hit.thing ? "pointer" : "default";
h.hidden = !text;
if (text) { h.innerHTML = text; h.style.left = hoverPt.x + 16 + "px"; h.style.top = hoverPt.y + 14 + "px"; }
}
}
// ---------- place labels: names floating over shops and landmarks, district names over each part of town ----------
// Glassy signs you can read from the camera; they fade with distance and when you're right under them.
const placeTags = [];
function initPlaceTags() {
for (const P of MAP.places || []) {
const e = el("div", "w-place");
e.innerHTML = `<b>${P.icon ? `<i>${P.icon}</i>` : ""}${esc(P.name)}</b>${P.sub ? `<small>${esc(P.sub)}</small>` : ""}`;
labels.prepend(e);
placeTags.push({ el: e, x: P.x, z: P.y, v: new THREE.Vector3(P.x, groundY(Math.floor(P.x), Math.floor(P.y)) + (P.h || 3), P.y), far: 38, near: 4 });
}
// district names float high over the middle of each district
const sum = {};
(MAP.dmap || []).forEach((row, y) => { for (let x = 0; x < row.length; x++) { const c = row[x], q = sum[c] || (sum[c] = [0, 0, 0]); q[0] += x; q[1] += y; q[2]++; } });
for (const D of MAP.districts || []) {
const q = sum[D.c];
if (!q || !q[2]) continue;
const x = q[0] / q[2] + 0.5, z = q[1] / q[2] + 0.5;
const e = el("div", "w-place district");
e.innerHTML = `<b>${esc(D.name)}</b>`;
labels.prepend(e);
placeTags.push({ el: e, x, z, v: new THREE.Vector3(x, 9, z), far: 70, near: 9, big: true });
}
}
// screen boxes a shop sign mustn't sit on: the minimap, the chat/tracker panel and NPC name tags
let uiBoxT = 0, uiBoxes = [];
window.addEventListener("resize", () => { for (const t of placeTags) t.w = 0; uiBoxT = 0; });
function stepPlaceTags(hudTop, tagBoxes) {
if (!MAP) return;
if (!placeTags.length) initPlaceTags();
const now = performance.now();
if (now - uiBoxT > 500) { uiBoxT = now; uiBoxes = ["#w-mapbox", "#w-strip", "#w-track"].map((q) => { const n = document.querySelector(q); if (!n || n.hidden || !n.offsetWidth) return null; const r = n.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }).filter(Boolean); }
const taken = [];
const hits = (b) => uiBoxes.concat(taken).some((q) => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1]) || (tagBoxes || []).some((q) => b[0] < q[0] + q[2] / 2 && b[2] > q[0] - q[2] / 2 && b[1] < q[1] && b[3] > q[1] - 16);
// nearest first, so the sign you're walking toward wins a pileup
placeTags.sort((u, v) => Math.hypot(u.x - cam.x, u.z - cam.z) - Math.hypot(v.x - cam.x, v.z - cam.z));
for (const t of placeTags) {
const d = Math.hypot(t.x - cam.x, t.z - cam.z);
if (d > t.far || d < t.near * 0.5) { t.el.style.display = "none"; continue; }
const s = place(t.el, t.v, 0);
if (!s) continue;
if (s.y > hudTop - 10 || s.y < 40) { t.el.style.display = "none"; continue; }
// strongest at mid range; fades out far away and when it's right over your head
const k = Math.min(1, (t.far - d) / (t.far * 0.35)) * Math.min(1, (d - t.near * 0.5) / (t.near * 0.8));
let clash = false;
if (!t.big) {
if (!t.w) { t.w = t.el.offsetWidth; t.h = t.el.offsetHeight; }
const b = [s.x - t.w / 2, s.y - t.h, s.x + t.w / 2, s.y];
clash = hits(b);
if (!clash) taken.push(b);
}
t.el.style.opacity = clash ? 0 : (t.big ? 0.55 : 0.92) * Math.max(0, k);
}
}
// X-ray: a tinted copy of your own hero drawn only where something stands in front of
// you (GreaterDepth), so a roof or a wall never hides you. Shares the sprite's texture,
// so it animates and re-dresses with it.
function syncXray(e) {
const spr = e.obj.userData.spr;
if (!spr) return;
let x = e.obj.userData.xray;
if (!x) {
x = new THREE.Sprite(sharpen(new THREE.SpriteMaterial({ map: spr.material.map, color: 0x9ff4ff, transparent: true, opacity: 0.72, depthWrite: false, depthFunc: THREE.GreaterDepth, alphaTest: 0.5 })));
x.renderOrder = 60;
e.obj.add(x);
e.obj.userData.xray = x;
}
if (x.material.map !== spr.material.map) { x.material.map = spr.material.map; x.material.needsUpdate = true; }
x.position.copy(spr.position);
x.scale.copy(spr.scale);
x.center.copy(spr.center);
x.visible = spr.visible;
}
function stepEnt(e, now, t, real) {
// glide a touch longer than a tick, so a late packet doesn't freeze you mid-stride
// (each update restarts from where you are, so the lag never builds up)
const k = e.t0 ? Math.min(1, (now - e.t0) / (tickMs * 1.15)) : 1;
if (e.way && k < 1) wayAt(e, k); else e.pos.lerpVectors(e.from, e.to, k);
e.moving = k < 1 && e.from.distanceToSquared(e.to) > 0.001;
e.obj.position.copy(e.pos);
animEnt(e, t, real, e.moving);
if (e.info && e.info.id === myId) syncXray(e);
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
// idle emotes: short pose loops, chosen at random so nobody moves in sync
const EMOTES = { wave: [1600, "👋"], shrug: [1300, "🤷"], stretch: [1500, "🙆"], phone: [3200, "📱"], dance: [2600, "🕺"], lean: [1600, ""] };
function emoteFrame(em, a) {
if (em === "wave") return Math.floor(a / 220) % 2 ? "wave1" : "wave0";
if (em === "dance") return Math.floor(a / 260) % 2 ? "dance1" : "dance0";
if (em === "lean") return "hips";
return em;
}
function playEmote(e, em, real, pop) {
if (!e || !EMOTES[em]) return;
e.emote = em; e.emoteAt = real; e.emoteUntil = real + EMOTES[em][0];
if (pop && EMOTES[em][1]) floaty(e, EMOTES[em][1], "big");
}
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
else if (moving) { fr = "run" + (Math.floor(t * (e.walkFps || 9) + e.seed) % 4); e.emote = null; }
else if (e.info && e.info.anim === "fish") fr = Math.floor(t * 1.5) % 2 ? "atk2" : "idle1";
else if (e.info && e.info.anim === "cook") fr = Math.floor(t * 3) % 2 ? "atk0" : "idle0";
else if (e.emote && real < e.emoteUntil) fr = emoteFrame(e.emote, real - e.emoteAt);
else if (e.pose === "lean") fr = "lean";
else if (e.pose === "phone") fr = "phone";
else if (e.pose === "chat") { const k = Math.floor(t * 1.7 + e.seed * 3) % 6; fr = k === 0 ? "talk0" : k === 2 ? "talk1" : k === 4 ? "hips" : "idle" + (k % 2); }
else if (e.pose === "look") fr = Math.floor(t * 0.4 + e.seed) % 3 === 0 ? "hips" : "idle" + (Math.floor(t * 2.4 + e.seed) % 2);
else fr = "idle" + (Math.floor(t * 2.4 + e.seed) % 2);
setFrame(sp, fr, e.flip);
sp.position.set(0, 0, 0);
// a gentle breath when idle and a footfall squash when running, so the
// two-frame cycles feel alive instead of ticking
if (u.h) {
const ph = t * (e.walkFps || 9) + e.seed;
const b = moving ? 0.03 * Math.abs(Math.cos(ph * Math.PI / 2)) - 0.012 : fr.startsWith("idle") ? 0.014 * Math.sin(t * 2.6 + e.seed) : 0;
const bh = e.vehKind ? 1.5 : u.h, bb = e.vehKind ? 0 : b;
sp.scale.set(bh * (1 - bb * 0.6), bh * (1 + bb), 1);
}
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

// ---------- minimap and full map ----------
const mini = $("#w-mini");
const mctx = mini.getContext("2d");
let miniBase = null;
const MS = 4;
function paintMap(c, S) {
const W = MAP.w, H = MAP.h;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
const l = legend(x, y);
const D = DIST[distAt(x, y)] || DIST.m;
c.fillStyle = l.water ? "#1aa6b0" : l.tree ? shade(D.mini, 0.65) : l.rock ? shade(D.mini, 0.75) : l.tomb ? "#7a8aa0" : l.fence ? D.fence : D.mini;
c.fillRect(x * S, y * S, S, S);
}
c.lineCap = "round";
c.lineJoin = "round";
const step = (hero && hero.main && hero.main.step) || 0;
for (const r of MAP.roads || []) {
const pts = catmull(r.pts, 6);
c.beginPath();
pts.forEach(([a, b], i) => (i ? c.lineTo(a * S, b * S) : c.moveTo(a * S, b * S)));
c.strokeStyle = r.kind === "dirt" ? "#c8a070" : r.kind === "boardwalk" ? "#b88a5a" : "#d8d0f0";
c.lineWidth = Math.max(2, r.w * S * 0.55);
c.stroke();
}
for (const b of MAP.buildings || []) { c.fillStyle = "#1a1226"; c.fillRect(b.x * S, b.y * S, b.w * S, b.h * S); c.strokeStyle = "#ff3ec8"; c.lineWidth = 1; c.strokeRect(b.x * S + 0.5, b.y * S + 0.5, b.w * S - 1, b.h * S - 1); }
for (const L of MAP.landmarks || []) {
c.fillStyle = L.kind === "tower" ? (step >= 4 ? "#3a3450" : "#b44dff") : L.kind === "spire" ? (step >= 2 ? "#a6ff2e" : "#ff3b3b") : "#ff8a3c";
c.fillRect(L.x * S, L.y * S, L.w * S, L.h * S);
}
for (const g of MAP.gates || []) {
const open = step >= g.step;
c.fillStyle = open ? "#9ff3ff" : "#ff3b5c";
for (const [x, y] of g.tiles) c.fillRect(x * S, y * S, S, S);
}
for (const o of MAP.objects) {
if (!seesThing(o) || o.type === "egg") continue;
c.fillStyle = o.type === "fish" ? "#e0ffff" : o.type === "billboard" ? "#ffd23f" : "#3dff8a";
c.fillRect(o.x * S, o.y * S, S, S);
}
}
function buildMiniBase() {
if (!MAP) return;
miniBase = document.createElement("canvas");
miniBase.width = MAP.w * MS;
miniBase.height = MAP.h * MS;
paintMap(miniBase.getContext("2d"), MS);
const dpr = Math.min(2, window.devicePixelRatio || 1);
mini.width = mini.clientWidth * dpr;
mini.height = mini.clientHeight * dpr;
if (!$("#w-fullmap").hidden) drawFullMap();
}
function star(c, x, y, r, fill) {
c.beginPath();
for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.45 : r; c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
c.closePath();
c.fillStyle = fill;
c.fill();
c.strokeStyle = "#000";
c.lineWidth = 1.5;
c.stroke();
}
function drawMini() {
if (!miniBase) return;
const W = mini.width, H = mini.height;
if (mini.clientWidth && Math.abs(mini.clientWidth * Math.min(2, window.devicePixelRatio || 1) - W) > 2) { buildMiniBase(); return; }
const scale = (W / 160) * 1.25;
mctx.save();
mctx.fillStyle = "#0a0614";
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
const dot = (x, z, c, r) => { mctx.fillStyle = c; mctx.beginPath(); mctx.arc(x * MS - px, z * MS - pz, r, 0, Math.PI * 2); mctx.fill(); mctx.strokeStyle = "#000"; mctx.lineWidth = 0.8; mctx.stroke(); };
for (const e of npcs.values()) if (!e.hidden) dot(e.obj.position.x, e.obj.position.z, WANTS[e.n.id] ? "#3dff8a" : e.n.supplier ? "#ff2ec4" : "#ffe36e", WANTS[e.n.id] || e.n.supplier ? 2.8 : 2.2);
for (const e of mons.values()) if (!e.dead) dot(e.pos.x, e.pos.z, "#ff3030", 1.8);
for (const e of players.values()) if (e.info.id !== myId) dot(e.pos.x, e.pos.z, "#ffffff", 2.2);
mctx.restore();
for (const q of (hero && hero.side) || []) if (q.mark) { const dx = (q.mark[0] + 0.5 - cam.x) * MS * scale, dz = (q.mark[1] + 0.5 - cam.z) * MS * scale; const c = Math.cos(cam.yaw), s = Math.sin(cam.yaw); let sx = dx * c - dz * s, sy = dx * s + dz * c; const R = W / 2 - 9, d = Math.hypot(sx, sy); if (d > R) { sx *= R / d; sy *= R / d; } star(mctx, W / 2 + sx, H / 2 + sy, 5 * (W / 160), "#22e8ff"); }
// quest star: on the map, or pinned to the rim pointing at it
const ob0 = objective(), mk = ob0 && ob0.x != null ? [ob0.x, ob0.y] : null; // the Octane objective, not the old quest marker
if (mk) {
let dx = (mk[0] + 0.5 - cam.x) * MS * scale, dz = (mk[1] + 0.5 - cam.z) * MS * scale;
const c = Math.cos(cam.yaw), s = Math.sin(cam.yaw);
let sx = dx * c - dz * s, sy = dx * s + dz * c;
const R = W / 2 - 9, d = Math.hypot(sx, sy);
if (d > R) { sx *= R / d; sy *= R / d; }
star(mctx, W / 2 + sx, H / 2 + sy, 7 * (W / 160), "#ffd23f");
}
mctx.fillStyle = "#fff";
mctx.strokeStyle = "#000";
mctx.lineWidth = 1.5;
mctx.beginPath(); mctx.moveTo(W / 2, H / 2 - 6); mctx.lineTo(W / 2 + 4, H / 2 + 4); mctx.lineTo(W / 2 - 4, H / 2 + 4); mctx.closePath(); mctx.fill(); mctx.stroke();
}
mini.addEventListener("click", (e) => {
if (!connected || !miniBase) return;
const r = mini.getBoundingClientRect();
const dx = e.clientX - r.left - r.width / 2, dy = e.clientY - r.top - r.height / 2;
const scale = (r.width / 160) * 1.25 * MS;
const c = Math.cos(-cam.yaw), s = Math.sin(-cam.yaw);
const wx = (dx * c - dy * s) / scale, wz = (dx * s + dy * c) / scale;
const x = Math.floor(cam.x + wx), y = Math.floor(cam.z + wz);
send({ t: "move", x, y });
showMarker(x, y);
});
// Full map: M key or the MAP button. Click anywhere on it to walk there.
const fullC = $("#w-fullmap-c");
function drawFullMap() {
if (!MAP || !miniBase) return;
const box = $("#w-fullmap").getBoundingClientRect();
const size = Math.max(200, Math.floor(Math.min(box.width - 48, box.height - 120, 740)));
const dpr = Math.min(2, window.devicePixelRatio || 1);
fullC.style.width = fullC.style.height = size + "px";
fullC.width = fullC.height = size * dpr;
const x = fullC.getContext("2d");
const k = fullC.width / (MAP.w * MS);
x.imageSmoothingEnabled = false;
x.drawImage(miniBase, 0, 0, fullC.width, fullC.height);
const S = MS * k;
x.textAlign = "center";
x.font = `400 ${Math.round((size < 420 ? 13 : 15) * dpr)}px Bangers, Impact, sans-serif`;
// keep every label inside the map: slide its centre in from the edges by half its width
const fitX = (t, cx) => { const hw = x.measureText(t).width / 2 + 3 * dpr; return Math.max(hw, Math.min(fullC.width - hw, cx)); };
const step = world.step;
for (const d of MAP.districts || []) {
let sx = 0, sy = 0, n = 0;
for (let y = 0; y < MAP.h; y += 3) for (let xx = 0; xx < MAP.w; xx += 3) if (MAP.dmap[y][xx] === d.c && !legend(xx, y).water) { sx += xx; sy += y; n++; }
if (!n) continue;
const name = (d.after && step >= d.after.step ? d.after.name : d.name).toUpperCase();
const nx = fitX(name, (sx / n) * S);
x.lineWidth = 4 * dpr; x.strokeStyle = "#000"; x.strokeText(name, nx, (sy / n) * S);
x.fillStyle = "#fff"; x.fillText(name, nx, (sy / n) * S);
}
x.font = `600 ${Math.round(10 * dpr)}px Inter, sans-serif`;
for (const L of MAP.landmarks || []) {
const lab = L.kind === "tower" ? "OmniGuild Tower" : L.kind === "spire" ? "The Spire" : "Crashed Airship";
const ly = (L.kind === "spire" ? L.y - 0.8 : L.y + L.h + 1.6) * S;
const lx = fitX(lab, (L.x + L.w / 2) * S);
x.lineWidth = 3 * dpr; x.strokeStyle = "#000"; x.strokeText(lab, lx, ly);
x.fillStyle = "#ffe6a0"; x.fillText(lab, lx, ly);
}
// Octane markers: garage, scavenge piles, dead drops, buyers and suppliers
const icon = (t, px, py, sz) => { x.font = `${Math.round(sz * dpr)}px sans-serif`; x.fillText(t, px, py); };
for (const o of MAP.objects) {
if (o.type === "garage") icon("🏠", (o.x + 0.5) * S, (o.y + 0.5) * S, 16);
if (o.type === "site") icon("🏭", (o.x + 0.5) * S, (o.y + 0.5) * S, 15);
else if (o.type === "scav") icon("⚙️", (o.x + 0.5) * S, (o.y + 0.8) * S, 11);
else if (o.type === "drop") icon("📦", (o.x + 0.5) * S, (o.y + 0.8) * S, 10);
}
const tagAt = (t, px, py) => { x.font = `600 ${Math.round(10 * dpr)}px Inter, sans-serif`; px = fitX(t, px); x.lineWidth = 3 * dpr; x.strokeStyle = "#000"; x.strokeText(t, px, py); x.fillStyle = "#ffe6a0"; x.fillText(t, px, py); };
for (const o of MAP.objects) if (o.type === "site") tagAt("Warehouse (Mags)", (o.x + 0.5) * S, (o.y + 2) * S);
for (const n of MAP.npcs || []) { if (n.pawn) { icon("💰", (n.x + 0.5) * S, (n.y + 0.8) * S, 14); tagAt("Pawn", (n.x + 0.5) * S, (n.y + 2) * S); } else if (n.casino === "host") { icon("🎰", (n.x + 0.5) * S, (n.y + 0.8) * S, 15); tagAt("Casino", (n.x + 0.5) * S, (n.y + 2) * S); } }
for (const e of npcs.values()) if (WANTS[e.n.id] || e.n.supplier) { x.fillStyle = e.n.supplier ? "#ff2ec4" : "#3dff8a"; x.strokeStyle = "#000"; x.lineWidth = 1.5 * dpr; x.beginPath(); x.arc(e.obj.position.x * S, e.obj.position.z * S, 4 * dpr, 0, 7); x.fill(); x.stroke(); }
x.font = `600 ${Math.round(10 * dpr)}px Inter, sans-serif`;
for (const e of players.values()) if (e.info.id !== myId) { x.fillStyle = "#fff"; x.beginPath(); x.arc(e.pos.x * S, e.pos.z * S, 3 * dpr, 0, 7); x.fill(); }
for (const q of (hero && hero.side) || []) if (q.mark) star(x, (q.mark[0] + 0.5) * S, (q.mark[1] + 0.5) * S, 8 * dpr, "#22e8ff");
for (const e of things.values()) if (e.t.kind === "car" || e.t.kind === "hoverbike") { x.fillStyle = "#ffd23f"; x.fillRect(e.t.x * S - 3 * dpr, e.t.y * S - 3 * dpr, 6 * dpr, 6 * dpr); }
const me = players.get(myId);
if (me) { x.fillStyle = "#22e8ff"; x.strokeStyle = "#000"; x.lineWidth = 2 * dpr; x.beginPath(); x.arc(me.pos.x * S, me.pos.z * S, 6 * dpr, 0, 7); x.fill(); x.stroke(); }
const ob = objective();
if (ob && ob.x != null) star(x, (ob.x + 0.5) * S, (ob.y + 0.5) * S, 11 * dpr, "#ffd23f");
$("#w-fullmap-goal").textContent = ob ? "★ " + ob.text : "";
}
function openFullMap(on) {
if (on && $("#w-fullmap").hidden) closePanels("map");
$("#w-fullmap").hidden = !on;
if (on) drawFullMap();
}
$("#w-mapbtn").addEventListener("click", () => openFullMap($("#w-fullmap").hidden));
$("#w-fullmap").addEventListener("click", (e) => { if (e.target === $("#w-fullmap") || e.target.id === "w-fullmap-x") openFullMap(false); });
fullC.addEventListener("click", (e) => {
const r = fullC.getBoundingClientRect();
const x = Math.floor(((e.clientX - r.left) / r.width) * MAP.w), y = Math.floor(((e.clientY - r.top) / r.height) * MAP.h);
if (!connected) return;
send({ t: "move", x, y });
showMarker(x, y);
openFullMap(false);
});
// District title card on entry.
let bannerT = 0;
function districtBanner(name, c) {
const b = $("#w-banner");
b.textContent = name;
const D = DIST[c];
b.style.setProperty("--dc", D ? D.fence : "#22e8ff");
b.classList.remove("go");
void b.offsetWidth;
b.classList.add("go");
clearTimeout(bannerT);
bannerT = setTimeout(() => b.classList.remove("go"), 2800);
}
// Rain toggle (rain only falls in wet districts anyway).
const RAINKEY = "herald-world-rain";
let rainOn = store.get(RAINKEY) === "1";
function paintRainBtn() { const b = $("#w-rain"); b.classList.toggle("on", rainOn); b.title = rainOn ? "Rain on (only in wet districts). Tap to turn off." : "Rain off. Tap to turn on."; }
$("#w-rain").addEventListener("click", () => { rainOn = !rainOn; store.set(RAINKEY, rainOn ? "1" : "0"); paintRainBtn(); });
paintRainBtn();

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
n.classList.remove("ear", "sincere");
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
$("#w-gold").textContent = money(hero.gold);
renderInv();
renderEquip();
renderSkills();
renderLedger();
renderQuests();
renderBiz();
if (activeTab === "phone") renderPhone();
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
// Octane only uses two street skills; the old RPG ones (fishing, cooking, fighting, Renown) stay hidden.
const what = { hustle: "Adds to your haggle roll: push for more and win more often.", salvage: "Adds to your scavenge roll and slightly improves rare finds." };
let total = 0;
for (const [k, n, i] of SKILLS) { if (!what[k]) continue; const s = hero.skills[k]; total += s.lvl; row(n, i, s.xp, s.lvl); box.lastChild.appendChild(el("small", "w-skill-what", what[k])); }
$("#w-total").textContent = `Street skills: level ${total}`;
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
const side = hero.side || [];
const sh = el("div", "w-q-head", side.length ? "Side quests (tap one to track it)" : "No side quests. Click wanderers, the Job Board, or ask the Herald for a job.");
box.appendChild(sh);
for (const q of side) {
const d = el("div", "w-q side" + (q.id === trackId ? " tracked" : ""));
d.innerHTML = `<b>${q.id === trackId ? "◎ " : ""}${esc(q.title)}</b>${esc(q.text)}${q.kind === "kill" ? ` <em>(${q.have || 0}/${q.n})</em>` : ""}<small>From ${esc(q.giver || "the Herald")} · reward ${q.reward ? q.reward.gold || 0 : 0} gold</small>`;
const drop = el("button", "w-q-drop", "Drop");
drop.type = "button";
drop.onclick = (ev) => { ev.stopPropagation(); send({ t: "side", op: "drop", id: q.id }); };
d.appendChild(drop);
d.onclick = () => { trackId = trackId === q.id ? "" : q.id; store.set("herald-world-track", trackId); renderQuests(); };
box.appendChild(d);
}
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
const wasTab = activeTab;
activeTab = name && activeTab !== name ? name : null;
if (activeTab && !wasTab) closePanels("pop", activeTab === "inv" && (winMode === "shop" || winMode === "bank"));
if (typeof snd !== "undefined" && wasTab !== activeTab) snd.fx(activeTab ? "tabOpen" : "tabClose", { gap: 150 });
document.querySelectorAll(".w-tabs button").forEach((b) => { b.classList.toggle("on", b.dataset.tab === activeTab); if (b.dataset.tab === activeTab) b.classList.remove("ping"); });
document.querySelectorAll(".w-pane-body").forEach((p) => { p.hidden = p.dataset.pane !== activeTab; });
$("#w-pop").hidden = !activeTab;
if (activeTab === "phone") renderPhone();
}
document.querySelectorAll(".w-tabs button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
function pingTab(name) { if (activeTab !== name) { const b = document.querySelector(`.w-tabs button[data-tab="${name}"]`); if (b) b.classList.add("ping"); if (b && b.closest("#w-more")) $("#w-more-btn").classList.add("ping"); } }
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
if (typeof snd !== "undefined") snd.fx("blip", { gap: 400 });
const t = $("#w-toast");
t.textContent = text;
t.hidden = false;
clearTimeout(toastT);
toastT = setTimeout(() => { t.hidden = true; }, 2600);
}

// ---------- dialog & windows ----------
// Dialog portraits come from the NPC's own in-world sprite (head and shoulders, on a neon
// backdrop), so the face in the dialog is the person you clicked, in the game's own style.
const PORTRAITS = new Map();
function npcPortrait(id) {
if (!id) return "";
if (PORTRAITS.has(id)) return PORTRAITS.get(id);
const sh = SHEETS.get("npc:" + id);
let url = "";
if (sh && sh.tex && sh.tex.image) {
const src = sh.tex.image, fw = sh.fw, S = 96, c = document.createElement("canvas");
c.width = c.height = S;
const g = c.getContext("2d");
const bg = g.createLinearGradient(0, 0, 0, S);
bg.addColorStop(0, "#2a0f4a"); bg.addColorStop(1, "#0b0618");
g.fillStyle = bg; g.fillRect(0, 0, S, S);
g.strokeStyle = "rgba(34,232,255,.18)";
for (let y = 3; y < S; y += 6) { g.beginPath(); g.moveTo(0, y); g.lineTo(S, y); g.stroke(); }
g.imageSmoothingEnabled = false;
// find the figure's bounding box in the idle frame, then crop a square on its head and shoulders
let top = 0, l = fw, r = 0;
try {
const px = src.getContext("2d").getImageData(0, 0, fw, sh.fh).data;
top = -1;
for (let y = 0; y < sh.fh; y++) for (let x = 0; x < fw; x++) if (px[(y * fw + x) * 4 + 3] > 40) { if (top < 0) top = y; if (x < l) l = x; if (x > r) r = x; }
if (top < 0) { top = 0; l = 0; r = fw; }
} catch (e) { top = 0; l = 0; r = fw; }
const side = Math.max(14, Math.min(fw, (sh.fh * 0.78 - top) * 0.62, (r - l + 1) * 1.1));
const cx = Math.max(0, Math.min(fw - side, (l + r) / 2 - side / 2)), cy = Math.max(0, top - side * 0.08);
g.drawImage(src, cx, cy, side, side, 0, 0, S, S);
try { url = c.toDataURL(); } catch (e) { url = ""; }
}
PORTRAITS.set(id, url);
return url;
}
let dlgNpc = null;
function openDlg(m) {
const fresh = dlgNpc !== m.npc || $("#w-dlg").hidden;
if ($("#w-dlg").hidden) closePanels("dlg");
dlgNpc = m.npc;
if (!String(m.npc || "").startsWith("cl:") || fresh) {
const say = OA && OA.voiceMode === "all" ? m.text : fresh && !/\d/.test(m.text || "") ? m.text : "";
if (say || fresh) npcVoice(m.npc, say.length < 240 ? say : "", m.buyer, { greet: fresh });
}
$("#w-dlg").hidden = false;
const img = $("#w-dlg-img");
const pic = npcPortrait(m.npc);
img.hidden = !pic && !m.img;
img.classList.toggle("sprite", !!pic);
if (pic) img.src = pic; else if (m.img) img.src = "/" + m.img.replace(/^\//, "");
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
if (o.fn) return o.fn();
if (o.id === "bye") { if (OA && OA.G && Math.random() < 0.3) { const who = voiceFor(dlgNpc, m.buyer), cp = OA.catchphrase(who, Math.random() < 0.4), e = npcs.get(String(dlgNpc)); if (cp && who !== "herald") { if (e) bubble(e, cp, true); if (OA.voiceMode !== "off") OA.speak(who, cp); } } if (!String(dlgNpc || "").startsWith("cl:")) send({ t: "opt", npc: dlgNpc, opt: "bye" }); return closeDlg(); }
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
if ($("#w-win").hidden && typeof snd !== "undefined") snd.fx("tabOpen", { gap: 150 });
if ($("#w-win").hidden) closePanels("win", mode === "shop" || mode === "bank");
const fresh = $("#w-win").hidden || winMode !== mode;
winMode = mode;
$("#w-win-title").textContent = title;
const b = $("#w-win-body");
const keepY = fresh ? 0 : b.scrollTop;
b.textContent = "";
b.appendChild(body);
$("#w-win").hidden = false;
b.scrollTop = keepY;
if (mode === "shop" || mode === "bank") { if (activeTab !== "inv") setTab("inv"); }
renderInvIfHero();
}
function renderInvIfHero() { if (hero) renderInv(); }
function closeWin() {
if ($("#w-win").hidden) return;
$("#w-win").hidden = true;
snd.fx("tabClose", { gap: 150 });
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
if (earMode === "off") return;
lastEar = performance.now();
addLog("ear", `<b>Herald:</b> ${esc(text)}`);
const n = $("#w-narr");
if (!n.hidden && !n.classList.contains("ear")) return; // a big Herald moment is showing
n.classList.remove("ai", "sincere");
n.classList.add("ear");
n.innerHTML = `<b>&#127911; Herald</b>${esc(text)}`;
n.hidden = false;
n.style.animation = "none";
void n.offsetWidth;
n.style.animation = "";
clearTimeout(narrTimer);
narrTimer = setTimeout(() => { n.hidden = true; }, Math.min(6500, 2600 + text.length * 40));
}
const CHATTER_SND = { fishStart: "splash", catch: "chime", cookOk: "sizzle", burn: "sizzle", kill: "chime", newitem: "chime", hit: "hit", missAtk: "swing", lever: "bonk" };
// Stage-aware pools: a beginner tip ("customers have $ tags") is noise to someone running a
// 40-GPU warehouse, so once you're past the tutorial / in the warehouse a "<kind>Late" pool wins.
function chatterStage(kind) {
const C = LOOT && LOOT.chatter, b = bizOf();
if (!C || !b) return kind;
const L = b.lab || {}, got = (L.got || []).length;
if (kind === "train" && L.spike && C.trainSpike) return "trainSpike";
const late = (b.sites || []).some((s) => s && !s.lock) || got >= 4;
if ((kind === "build" || kind === "rackOnline") && GRID && GRID.loc && GRID.loc !== "garage" && C[kind + "Late"]) return kind + "Late";
if ((kind === "tip" || kind === "walk" || kind === "idle") && late && C[kind + "Late"] && Math.random() < 0.75) return kind + "Late";
if ((kind === "tip" || kind === "walk") && got >= 2 && C[kind + "Mid"] && Math.random() < 0.6) return kind + "Mid";
return kind;
}
function chatter(kind, chance, force) {
if (CHATTER_SND[kind] && typeof snd !== "undefined") snd[CHATTER_SND[kind]]();
kind = chatterStage(kind);
if (!LOOT || !LOOT.chatter || !LOOT.chatter[kind] || !connected) return;
const now = performance.now();
if (earMode === "off") return;
if (!force && now - lastEar < (earMode === "chatty" ? 3500 : 6000)) return;
if (force && now - lastEar < 2500) return;
if (Math.random() > (chance == null ? 0.3 : chance)) return;
const list = LOOT.chatter[kind].filter((l) => !lastLines.includes(l));
const line = (list.length ? list : LOOT.chatter[kind])[Math.floor(Math.random() * (list.length || LOOT.chatter[kind].length))];
lastLines.push(line);
if (lastLines.length > 12) lastLines.shift();
earLine(line);
heraldVoice(line, kind);
if (ROAST_SEV[kind]) roastSfx(ROAST_SEV[kind]);
if (kind === "firstDeal" || kind === "firstRack" || kind === "firstOnline" || kind === "firstScav") snd.fx("milestone");
}
// how hard each kind of roast lands: 1 a jab, 2 a burn, 3 a total wipeout
const ROAST_SEV = { casLose: 1, casBroke: 2, pawnJunk: 1, pawnHaggleFail: 2, idle: 1, wall: 1, walk: 1, carrying: 1, noPower: 1, heatUp: 1, miss: 1, burn: 1, haggleFail: 2, badDeal: 2, broke: 2, overheat: 2, heatHigh: 2, crewSloppy: 2, patrol: 2, look: 1, lookDone: 2, contractFail: 3, busted: 3 };
const SFX_WORD = { rimshot: "ba-dum-tss", trombone: "wah wah waaah", airhorn: "HOOONK", scratch: "wikka-wikka", ooh: "ooooooh", micdrop: "*mic drop*", laugh: "HAHAHA" };
let lastRoastSfx = 0, lastRoastKind = "";
function roastSfx(sev) {
const now = performance.now();
if (earMode === "off" || now - lastRoastSfx < 4500) return;
lastRoastSfx = now;
const pool = sev >= 3 ? ["airhorn", "micdrop", "laugh", "trombone"] : sev === 2 ? ["trombone", "ooh", "scratch", "laugh"] : ["rimshot", "scratch", "laugh", "rimshot"];
const opts = pool.filter((k) => k !== lastRoastKind);
const k = opts[Math.floor(Math.random() * opts.length)];
lastRoastKind = k;
// the signature futuristic sting every time; a classic stinger on top now and then
if (OA) OA.roastSting(sev);
if (Math.random() < 0.4) snd.roast(k);
if (sev >= 3 && Math.random() < 0.3) setTimeout(() => holdMyBeer("roast"), 4200);
const n = $("#w-narr");
if (!n.hidden && n.classList.contains("ear")) n.insertAdjacentHTML("beforeend", ` <i class="w-sfxtag">${SFX_WORD[k]}</i>`);
}
function activity() { lastActivity = performance.now(); }
// tapping through the phone, shop or casino is not "standing around": the idle roast waits
addEventListener("pointerdown", activity, true);
addEventListener("keydown", activity, true);
$("#w-strip-toggle").addEventListener("click", () => {
const s = $("#w-strip");
s.classList.toggle("big");
$("#w-strip-toggle").innerHTML = s.classList.contains("big") ? "&#9660;" : "&#9650;";
log.scrollTop = log.scrollHeight;
});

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
function burst2(text) {
const c = $("#w-combo");
c.textContent = text;
c.classList.remove("go");
void c.offsetWidth;
c.classList.add("go");
}
// Your AI talks in the bottom strip (and briefly in the narration box).
function aiSay(name, text) {
addLog("ai", `<b>🤖 ${esc(name)}:</b> ${esc(text)}`);
const n = $("#w-narr");
n.classList.remove("ear");
n.classList.add("ai");
n.innerHTML = `<b>&#129302; ${esc(name)}</b>${esc(text)}`;
n.hidden = false;
n.style.animation = "none";
void n.offsetWidth;
n.style.animation = "";
clearTimeout(narrTimer);
narrTimer = setTimeout(() => { n.hidden = true; n.classList.remove("ai"); }, Math.min(9000, 3000 + text.length * 45));
}

// ---------- network ----------
function send(m) {
if (m && typeof RECKLESS === "function" && RECKLESS(m)) holdMyBeer("reckless");
if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
}
function connect() {
const name = ($("#w-start-name").value || "").trim().slice(0, 16);
store.set(NAME_KEY, name);
const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/world/ws?g=${guestId()}&n=${encodeURIComponent(name || "Wanderer")}${slot ? "&slot=" + slot : ""}`;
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
if (chase) { chase = null; renderChaseHud(); } // a reconnect starts clean; the server re-sends any live pursuit
tickMs = m.tick || 600;
xpTable = m.xpTable || xpTable;
clearEntities();
for (const id of [...things.keys()]) delThingC(id);
for (const t of m.things || []) addThingC(t);
for (const [id, x, y, pose, face] of m.npcpos || []) { const e = npcs.get(id); if (e) { e.obj.position.set(x + 0.5, groundY(x, y), y + 0.5); e.goal = null; e.pose = pose || ""; if (face != null && pose) e.obj.rotation.y = face; } }
for (const p of m.players) addPlayer(p);
for (const [id, type, x, y, hp, max, dead] of m.mons) addMon(id, type, x, y, hp, max, dead);
hero = m.hero;
WANTS = m.wants || {};
NEWS = m.news || [];
if (m.now) clockOff = m.now - Date.now();
allTags();
send({ t: "pref", ear: earMode });
if (!loginBeer) { loginBeer = true; let tries = 0; const lb = setInterval(() => { if (OA && OA.G && OA.G.ctx.state === "running") { clearInterval(lb); setTimeout(() => holdMyBeer("login", true), 3500); } else if (++tries > 120) clearInterval(lb); }, 1000); }
const me = players.get(myId);
if (me) { cam.x = me.pos.x; cam.z = me.pos.z; }
world.step = -1;
applyWorldState();
paintJoy();
// a brand-new account always gets the builder, even if it brought a guest hero along
if (hero && (!hero.look || freshAcct) && $("#w-look").hidden) { openLook(hero.look || null, true); freshAcct = false; } // at once, before the world takes a tap
else if ($("#w-look").hidden) setTimeout(() => showTips(false), 1200);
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
for (const [id, x, y, hp, max, anim, way] of m.p) {
const e = players.get(id);
if (!e) { addPlayer({ id, name: "...", x, y, hp, max, anim }); send({ t: "who", id }); continue; }
lerpEnt(e, x, y, way);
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
case "thing": if (m.op === "add") addThingC(m.thing); else delThingC(m.id); return;
case "npcpos": { const e = npcs.get(m.id); if (e) { e.goal = new THREE.Vector3(m.x + 0.5, groundY(m.x, m.y), m.y + 0.5); e.pose = ""; e.emote = null; e.speed = m.ms ? 1000 / m.ms : 3.4; e.walkFps = m.ms ? 3 + 4 * e.speed : 9; } return; }
case "npcpose": { const e = npcs.get(m.id); if (e) { e.pose = m.pose || ""; if (m.face != null && m.pose) e.face = m.face; } return; }
case "emote": { const e = players.get(m.id); if (e) playEmote(e, m.e, performance.now(), true); return; }
case "fx": startGag(m); return;
case "lookout": lookout(); return;
case "nopath": noGo(); return;
case "leave": removePlayer(m.id); updateOnline(); return;
case "me": {
const prev = hero;
hero = m.hero;
if (prev && prev.biz && hero.biz && (hero.biz.tut || 0) > (prev.biz.tut || 0)) snd.fx("tutorial");
renderHud();
allTags();
eggTabSync();
if (winMode === "supply" && lastSupply) openSupply(lastSupply);
if (garageOpen) renderGarageUi();
if (((hero.main && hero.main.step) || 0) !== world.step) applyWorldState();

if (prev && JSON.stringify(prev.equip) !== JSON.stringify(hero.equip)) chatter("equip", 0.5);
if (prev && prev.gold !== hero.gold && Math.abs(hero.gold - prev.gold) > 0) pingTab("inv");
const me = players.get(myId);
if (me) { me.hp = hero.hp; me.max = hero.max; }
return;
}
case "bz":
if (hero && hero.biz) { { const h0 = hero.biz.heat || 0; for (const th of [60, 80]) if (h0 < th && m.heat >= th) snd.fx("heat", { gap: 3000 }); } hero.gold = m.cash; hero.biz.heat = m.heat; hero.biz.flops = m.flops; if (hero.biz.lab) { const HL = hero.biz.lab, key = () => HL.cur + "|" + (HL.why || "") + "|" + (HL.job ? HL.job.tpl + (HL.job.why || "") : ""); const was = key(); if (m.lab) Object.assign(HL, m.lab); else { HL.cur = ""; HL.why = ""; HL.ft = false; } HL.job = m.job || null; labTick(was !== key()); } renderBiz(); $("#w-gold").textContent = money(hero.gold); if (garageOpen) $("#w-g-sub").textContent = `${GRID.w}×${GRID.h} · ${money(hero.gold)}`; }
return;
case "want":
if (m.p) WANTS[m.id] = [m.p, m.n]; else delete WANTS[m.id];
wantTag(m.id);
return;
case "supply": openSupply(m); chatter("shop", 0.4); return;
case "pawn": openPawn(m); return;
case "pawnres": pawnRes(m); return;
case "cas": casMsg(m); return;
case "bought": snd.fx("buy"); chatter("buy", 0.35); return;
case "deal": snd.fx("cash"); if (m.bad && !m.first) chatter("badDeal", 1, true); else chatter(m.first ? "firstDeal" : "deal", m.first ? 1 : 0.6, !!m.first); { const me = players.get(myId); if (me) floaty(me, "+" + money(m.cash), "ok"); } return;
case "heat": { const me = players.get(myId); if (me && m.n >= 1) floaty(me, `+${m.n} Heat (${m.why})`, "no"); if (m.crew && /sloppy/.test(m.why)) chatter("crewSloppy", 0.7, true); else if (m.n >= 3 && (bizOf() || {}).heat >= 20) chatter("heatUp", 0.3); return; }
case "parts": {
const names = m.got.map((id) => ECON.parts[id] ? ECON.parts[id].icon + " " + ECON.parts[id].name : id);
showToast("Parts: " + names.join(", "));
pingTab("phone");
const rare = m.got.some((id) => ECON.parts[id] && RAR.indexOf(ECON.parts[id].rarity) >= 2);
if (m.why === "starter") chatter("firstScav", 1, true); else chatter(rare ? "scavRare" : m.why === "drone" ? "droneKill" : "scavGot", rare ? 1 : 0.5, rare);
snd.fx(rare ? "unlock" : "chime");
return;
}
case "grid": onGrid(m); return;
case "gclose": closeGarage(false); return;
case "gerr": GS.err = m.text; GS.errT = performance.now(); snd.fx("error"); if (garageOpen) renderGarageUi(); else game(m.text); return;
case "gfx": {
if (!garageOpen) return;
const px = PADX + m.x * CW + CW / 2, py = TOPY + (m.y + 1) * CD - 10;
gPuff(px, py, m.op === "del" ? "#888" : "#ffd23f", 14, 0.6);
if (m.op === "place") { snd.poof(); GS.sel = m.k === "rack" ? null : GS.sel; chatter(GRID && !GRID.items.some((i) => i.k === "rack") && m.k === "rack" ? "firstRack" : "build", m.k === "rack" ? 0.8 : 0.25); }
return;
}
case "jobdone": { const t = labJob(m.tpl); if (m.deliver) dropWalker(); burst2(`+${money(m.pay)}`); showToast(`💼 Contract done${t ? `: ${t.title}` : ""}. +${money(m.pay)}${m.heat > 0 ? `, +${m.heat} Heat` : m.heat < 0 ? `, ${m.heat} Heat` : ""}. Rating ${STARS(m.rep)}`); snd.fx("contract"); if (activeTab === "phone") renderPhone(); return; }
case "jobfail": { const t = labJob(m.tpl); burst2("HALLUCINATED"); setTimeout(() => chatter("contractFail", 1, true), 1800); showToast(`🫠 ${t ? t.client : "The client"} isn't paying: your AI ${m.oops}. Rating ${STARS(m.rep)}`); if (activeTab === "phone") renderPhone(); return; }
case "call": {
snd.fx("ring");
if (clientWalkUp(m)) showToast(`🚶 ${m.client} is walking over: "${m.title}" for ${money(m.pay)}.`);
else showToast(`📞 ${m.client} is calling: "${m.title}" for ${money(m.pay)}.${m.ok ? " Phone > AI > Contracts." : " Your AI can't do it yet."}`);
if (m.ok) pingTab("phone");
return;
}
case "enc": if (m.open && !enc && OA && OA.G) setTimeout(() => { if (OA.voiceMode !== "off") OA.speak("drone", OA.catchphrase("drone", Math.random() < 0.4)); }, 600); if (m.open || enc) { if (m.open && enc) enc.ch = null; openEnc(m); } return;
case "encend": endEnc(m); return;
case "chase": onChase(m); return;
case "finale": openFinale(m); return;
case "trained": burst2(m.name.toUpperCase() + " TRAINED!"); showToast(`🧠 ${m.name} (${m.year}) trained! ${m.bench ? `📊 ${m.bench}. ` : ""}+${money(m.reward)}, rent now ×${m.serve}.`); snd.fx("trained"); pingTab("phone"); if (activeTab === "phone") renderPhone(); return;
case "online": chatter(bizOf() && bizOf().ms && bizOf().ms.online ? "rackOnline" : "firstOnline", 1, true); burst2("COMPUTE ONLINE!"); snd.fx("milestone"); return;
case "patrol": chatter("patrol", 1, true); shakeCam(0.25); snd.fx("heat"); return;
case "busted": chatter("busted", 1, true); showToast(`BUSTED: -${money(m.cash)}, -${m.units} units`); return;
case "buzz": showToast("📱 Bzzt! New order: " + m.title); pingTab("phone"); snd.fx("ring"); chatter("order", 0.6); return;
case "news": NEWS = m.list || []; if (activeTab === "phone") renderPhone(); return;
case "aityping": return;
case "aierr": showToast(m.text); snd.fx("error"); return;
case "monadd": { const [id, type, x, y, hp, max, dead] = m.m; addMon(id, type, x, y, hp, max, dead); return; }
case "mondel": removeMon(m.id); return;
case "msg":
if (m.k === "ai") { aiLog.push({ text: m.text }); if (aiLog.length > 30) aiLog.shift(); aiSay(m.name, m.text); if (activeTab === "phone") renderPhone(); return; }
if (m.k === "ear") { earLine(m.text, true); heraldVoice(m.text, null, !!m.ai); if (m.ai && Math.random() < 0.6) roastSfx(1); }
else if (m.k === "herald") narrate(m.text);
else addLog(m.k === "quest" ? "quest" : "game", esc(m.text));
return;
case "egg": eggGot(m); return;
case "eggtip": eggTipShow(m.i, m.src, true); return;
case "eggend": setTimeout(eggEnding, 2600); return;
case "chat": {
const e = players.get(m.id);
bubble(e, m.text);
addLog("chat", `<b>${esc(m.name)}:</b> ${esc(m.text)}`);
return;
}
case "say": {
const npc = npcs.get(String(m.id).replace(/^n:/, ""));
if (npc) { bubble(npc, m.text, true); if (m.s && npc.bubble) npc.bubble.classList.add("sincere"); if (m.face != null && !npc.goal) npc.face = m.face; const dx = npc.obj.position.x - cam.x, dz = npc.obj.position.z - cam.z, d = Math.hypot(dx, dz); if (OA && d < 16) OA.babble(String(m.id), Math.min(24, Math.ceil(m.text.length / 5)), Math.max(-1, Math.min(1, dx / 8)), Math.min(0.9, d / 18)); }
return;
}
case "sfx": burst(m.x, m.y, m.text, m.kind); return;
case "xp":
// only the two skills that still matter in Octane get a floating number (no "+N Renown" bursts)
if (m.s === "hustle" || m.s === "salvage") xpDrop(m.s, m.n);
if (m.s === "fishing") chatter("catch", 0.3);
else if (m.s === "cooking") chatter("cookOk", 0.3);
return;
case "roll": {
addLog("roll", `${m.ok ? "✔" : "✘"} ${esc(m.text)}`);
{ const me = players.get(myId); const an = me && me.info.anim; if (!m.ok && /^Haggle/.test(m.text)) chatter("haggleFail", 0.9, true); else if (!m.ok) chatter(an === "cook" || /burn/.test(m.text) ? "burn" : "miss", 0.2); }
floaty(players.get(myId), m.text.replace(/ vs .*|, needed .*/, ""), m.ok ? "ok" : "no");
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
if (dlgNpc === m.npc) { const t = $("#w-dlg-text"); t.classList.remove("typing"); t.textContent = m.text; if (m.text && m.text.length < 200) npcVoice(m.npc, m.text); }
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
districtBanner(m.name, m.c);
if (m.intro) narrate(m.intro);
return;
case "kicked": wantClose = true; game(m.why); return;
case "saved": if (saveQuit) { wantClose = true; try { ws.close(1000, "quit"); } catch (e) {} location.reload(); } else game("Saved."); return;
case "pong": return;
}
}
let totalOnline = 0, loginBeer = false;
function updateOnline() {
online = players.size;
$("#w-online").textContent = `${online} nearby${totalOnline > online ? ` · ${totalOnline} online` : ""}`;
}

// ---------- Octane: the hustle layer (HUD, phone, suppliers, garage) ----------
let ECON = null, WANTS = {}, NEWS = [], clockOff = 0, aiLog = [], lastSupply = null;
// walk away from a supplier and their window closes on its own
setInterval(() => {
if (winMode !== "supply" || !lastSupply) return;
const n = npcs.get(lastSupply.npc), me = players.get(myId);
if (n && me && Math.max(Math.abs(n.obj.position.x - me.pos.x), Math.abs(n.obj.position.z - me.pos.z)) > 4.5) { lastSupply = null; closeWin(); }
}, 700);
const bizOf = () => (hero && hero.biz) || null;
const stashN = (b) => Object.values(b.stash || {}).reduce((s, x) => s + (x.n || 0), 0);
const partsN = (b) => Object.values(b.parts || {}).reduce((s, n) => s + n, 0);
const money = (n) => "$" + Math.round(n).toLocaleString();
const RAR = ["common", "uncommon", "rare", "mythic"];
function gameClock() {
const c = (ECON && ECON.clock) || { dayMinutes: 24, nightFrom: 20, nightTo: 5 };
const ms = c.dayMinutes * 60000;
const hr = (((Date.now() + clockOff) % ms) / ms) * 24;
const night = hr >= c.nightFrom || hr < c.nightTo;
const hh = Math.floor(hr), mm = Math.floor((hr - hh) * 60);
return { hr, night, text: `${night ? "🌙" : "☀️"} ${String(hh).padStart(2, "0")}:${String(mm - (mm % 10)).padStart(2, "0")}` };
}
let wasNight = null;
setInterval(() => {
if (!ECON || !hero) return;
const c = gameClock();
$("#w-b-clock").textContent = c.text;
$("#w-b-clock").classList.toggle("night", c.night);
$("#w-ph-clock").textContent = c.text + (c.night ? " · night: +35% pay, more patrols" : " · day");
if (wasNight !== null && wasNight !== c.night) chatter(c.night ? "night" : "day", 1, true);
wasNight = c.night;
}, 2000);
let lastHeat = 0;
function renderBiz() {
const b = bizOf();
if (!b || !ECON) return;
$("#w-biz").hidden = false;
$("#w-b-cash").textContent = money(hero.gold);
$("#w-b-stash").textContent = stashN(b);
$("#w-b-parts").textContent = partsN(b);
$("#w-b-tf").textContent = (b.flops || 0) >= 100 ? Math.round(b.flops) : (+b.flops || 0).toFixed(1);
const heat = b.heat || 0;
$("#w-b-heatfill").style.width = Math.min(100, heat) + "%";
$("#w-b-heat").textContent = `${Math.round(heat)}`;
const H = ECON.heat;
const box = $("#w-biz");
box.classList.toggle("warm", heat >= H.drone * 0.6 && heat < H.drone);
box.classList.toggle("hot", heat >= H.drone);
box.classList.toggle("online", (b.flops || 0) > 0);
const lab = b.lab && b.lab.cur, job = b.lab && b.lab.job, ab = $("#w-b-ai");
if (ab) { ab.hidden = !lab && !job; if (lab) { ab.textContent = `🧪 ${Math.round((b.lab.frac || 0) * 100)}%`; ab.title = b.lab.why ? `Training paused: ${b.lab.why}` : "Your AI is training. Open Phone > AI."; ab.classList.toggle("bad", !!b.lab.why); } else if (job) { ab.textContent = `💼 ${Math.round((job.frac || 0) * 100)}%`; ab.title = job.why ? `Contract paused: ${job.why}` : "Your AI is working a contract. Open Phone > AI."; ab.classList.toggle("bad", !!job.why); } }
if (heat >= H.drone && lastHeat < H.drone) chatter("heatHigh", 1, true);
else if (heat < 20 && lastHeat >= 35) chatter("heatLow", 0.7);
lastHeat = heat;
}
$("#w-biz").addEventListener("click", () => { setTab(activeTab === "phone" ? null : "phone"); });

// ---------- the burner phone ----------
let phTab = "orders";
document.querySelectorAll("#w-ph-tabs button").forEach((b) => b.addEventListener("click", () => { phTab = b.dataset.ph; renderPhone(); }));
function tutRow(b) {
const T = ECON.tutorial;
if (b.tut >= T.length) return null;
const d = el("div", "w-ph-tut");
d.innerHTML = `<small>Getting started · step ${b.tut + 1} of ${T.length}</small><b>${esc(T[b.tut].goal)}</b><div class="w-ph-steps">${T.map((t, i) => `<i class="${i < b.tut ? "done" : i === b.tut ? "now" : ""}" title="${esc(t.goal)}"></i>`).join("")}</div>`;
return d;
}
// ---------- the Lab: real AI history, trained on your rig ----------
function fmtN(n) { return n >= 1e12 ? +(n / 1e12).toFixed(1) + "T" : n >= 1e9 ? +(n / 1e9).toFixed(1) + "B" : n >= 1e6 ? +(n / 1e6).toFixed(1) + "M" : n >= 1e3 ? +(n / 1e3).toFixed(1) + "K" : String(n); }
const SUP = "⁰¹²³⁴⁵⁶⁷⁸⁹";
function fmtSci(n) { const e = Math.floor(Math.log10(n)); const m = n / Math.pow(10, e); return `${+m.toFixed(1)}×10${String(e).split("").map((c) => SUP[+c]).join("")}`; }
function fmtDur(s) { if (!isFinite(s)) return "never"; if (s < 90) return Math.round(s) + " s"; if (s < 5400) return Math.round(s / 60) + " min"; if (s < 172800) return +(s / 3600).toFixed(1) + " h"; if (s < 3e7) return Math.round(s / 86400) + " days"; return fmtN(Math.round(s / 3.15e7)) + " years"; }
function fmtW(units) { const w = Math.round(units * 100); return w >= 1000 ? +(w / 1000).toFixed(1) + " kW" : w + " W"; }
// Chinchilla's recipe picks the parameter count (and so the VRAM and serving speed)
function recipeOf(m) { if (!m || !m.recipes) return null; const L = bizOf() && bizOf().lab, id = (L && L.rec && L.rec[m.id]) || m.recipeDef; return m.recipes.find((r) => r.id === id) || m.recipes[0]; }
function paramsOf(m) { const r = recipeOf(m); return r ? r.params : m.params; }
function labNeedGb(m) { return Math.round((paramsOf(m) * (ECON.lab.bytesPerParam || 16)) / 1e9 * 100) / 100; }
function labSecs(m, L) { const nx = ECON.lab.models.find((x) => !(L.got || []).includes(x.id)); const tf = nx && nx.id === m.id && L.nxRate > 0 ? L.nxRate : L.eflops || 0; const rate = tf * 1e12 * (m.warp || ECON.sim.warp || 3600); return rate > 0 ? Math.max(m.minSecs || 20, m.flop / rate) : Infinity; }
// the frontier run is on a leased cluster, not your racks
function rateTxt(m, L) { const F = ECON.finale || {}; return m && m.finale ? `left on ${(F.gpus || 16384).toLocaleString()} leased ${F.gpu || "H100"}s` : `left at ${L.eflops} useful TF`; }
function lrOf(id) { const LR = (ECON.lab && ECON.lab.lr) || {}; return LR[id] || LR.std || { name: "Standard", speed: 1, spike: 0 }; }
function lrOn(m) { const M = ECON.lab.models, i = M.findIndex((x) => x.id === (ECON.lab.lrFrom || "alexnet")); return i >= 0 && M.indexOf(m) >= i; }
// The training loss curve: what ML people actually stare at during a run. Shape is illustrative
// (fast drop, slow tail, noisier at a hot learning rate); a spike shoots it off the chart.
function drawLoss(cv, L) {
if (!cv || !cv.getContext) return;
const W = cv.width, H = cv.height, g = cv.getContext("2d");
g.clearRect(0, 0, W, H);
g.strokeStyle = "rgba(120,255,220,0.18)"; g.lineWidth = 1;
for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(0, (H * i) / 4); g.lineTo(W, (H * i) / 4); g.stroke(); }
const f = Math.max(0, Math.min(1, L.frac || 0)), noise = L.lr === "hot" ? 0.12 : L.lr === "safe" ? 0.025 : 0.06;
const loss = (x) => 0.12 + 0.85 * Math.exp(-4.2 * x) + noise * Math.sin(x * 97) * Math.sin(x * 23) * (1 - x * 0.6);
g.strokeStyle = L.spike ? "#ff4d6d" : "#5ef2c4"; g.lineWidth = 2; g.beginPath();
const n = Math.max(2, Math.round(f * 120));
for (let i = 0; i <= n; i++) { const x = (i / 120); const y = H - 4 - (H - 8) * Math.min(1, loss(x)); i ? g.lineTo(x * W, y) : g.moveTo(x * W, y); }
if (L.spike) { g.lineTo(f * W + 3, 2); }
g.stroke();
g.fillStyle = L.spike ? "#ff4d6d" : "rgba(220,255,245,0.7)"; g.font = "10px monospace";
g.fillText(L.spike ? "loss = NaN" : `loss ${loss(f).toFixed(2)}`, Math.min(W - 70, f * W + 6), L.spike ? 12 : Math.max(12, H - 4 - (H - 8) * Math.min(1, loss(f)) - 4));
eggLoss(cv, g, W, H, L);
}
function labJob(id) { return ((ECON && ECON.lab && ECON.lab.jobs) || []).find((j) => j.id === id) || null; }
function labModelOf(id) { return ((ECON && ECON.lab && ECON.lab.models) || []).find((m) => m.id === id) || null; }
// Every tick: nudge the progress bar in place (a full re-render would eat what you're typing).
// New Game+ asks twice in the game's own style (a native confirm() freezes the page, and some
// in-app phone browsers silently swallow it). The armed state survives a phone redraw.
let ngArmT = 0;
function ngArm(btn, go) {
const label = btn.textContent;
const paint = () => { const on = performance.now() - ngArmT < 5000; btn.textContent = on ? "Sure? Cash, parts, sites and models reset. Tap again" : label; btn.classList.toggle("warn", on); };
paint();
btn.onclick = () => {
if (performance.now() - ngArmT < 5000) { ngArmT = 0; go(); return; }
ngArmT = performance.now(); paint(); setTimeout(paint, 5100);
};
}
// after you press Train, the run card (and its label card) comes into view once the run starts
let runScroll = 0;
function labTick(changed) {
if (activeTab !== "phone" || phTab !== "ai") return;
if (changed) return renderPhone();
const L = bizOf() && bizOf().lab, bar = document.querySelector(".w-lab-run:not(.w-job-run) .w-lab-bar");
const jb = document.querySelector(".w-job-run .w-lab-bar");
if (L && L.job && jb) { const pc = Math.round((L.job.frac || 0) * 100); jb.querySelector("i").style.width = pc + "%"; jb.querySelector("span").textContent = pc + "%"; const et = document.querySelector(".w-job-run .w-lab-eta"); if (et && !L.job.why) et.textContent = `About ${fmtDur((L.job.secs || 0) * (1 - (L.job.frac || 0)))} left.`; }
if (!L || !bar) return;
const pc = Math.round((L.frac || 0) * 100);
bar.querySelector("i").style.width = pc + "%";
bar.querySelector("span").textContent = pc + "%";
const m = ECON.lab.models.find((x) => x.id === L.cur), eta = document.querySelector(".w-lab-run:not(.w-job-run) .w-lab-eta");
if (m && eta && !L.why) eta.textContent = `About ${fmtDur(labSecs(m, L) * (L.ft ? (ECON.lab.ftFrac || 0.2) : 1) / lrOf(L.lr).speed * (1 - (L.frac || 0)))} ${rateTxt(m, L)}.`;
drawLoss(document.querySelector(".w-lab-run:not(.w-job-run) .w-loss"), L);
}
// Phone > AI has three screens: Contracts (the money), Lab (the ladder) and Chat.
let aiTab = "";
const STARS = (r) => { const n = Math.max(0, Math.min(5, Math.round((r || 0) / 20))); return "★".repeat(n) + "☆".repeat(5 - n); };
function benchStr(m, q) { const B = m && m.bench; if (!B) return ""; const v = B.floor + (B.val - B.floor) * q; return (v >= 95 || v < 10 ? v.toFixed(2) : v.toFixed(1)) + (B.unit || ""); }
function qOf(L, id) { const v = L.q && L.q[id]; return v > 0 ? v : 1; }
function failCls(f) { return f >= 20 ? "bad" : f >= 8 ? "meh" : "good"; }
function renderRuns(box, L, M) {
if (L.cur) {
const m = M.find((x) => x.id === L.cur);
if (m) {
const secs = labSecs(m, L) * (L.ft ? (ECON.lab.ftFrac || 0.2) : 1) / lrOf(L.lr).speed, left = secs * (1 - (L.frac || 0));
const run = el("div", "w-lab-run" + (L.spike ? " spiked" : ""));
if (runScroll && performance.now() - runScroll < 6000) { runScroll = 0; requestAnimationFrame(() => run.scrollIntoView({ block: "start" })); }
const lrTxt = !L.ft && lrOn(m) ? ` · LR ${esc(lrOf(L.lr).val || "")} (${esc(lrOf(L.lr).name)})` : "";
run.innerHTML = `<b>${L.ft ? "Fine-tuning" : "Training"} ${esc(m.name)} (${m.year})</b><canvas class="w-loss" width="300" height="64" aria-label="Training loss curve"></canvas><div class="w-lab-bar"><i style="width:${Math.round((L.frac || 0) * 100)}%"></i><span>${Math.round((L.frac || 0) * 100)}%</span></div><small>${L.why ? `<span class="bad">${L.spike ? "" : "Paused: "}${esc(L.why)}</span>` : `<span class="w-lab-eta">About ${fmtDur(left)} ${rateTxt(m, L)}.</span>`} ${L.ft ? "Clean, licensed data this time." : `Data: ${esc(m.data)}${lrTxt}.`}</small>`;
if (L.call) {
const C = L.call, left = Math.max(0, Math.round((C.until - Date.now() - clockOff) / 1000));
const cd = el("div", "w-call");
cd.innerHTML = `<b>⚖️ ${esc(C.title)}</b><small>${esc(C.text)}</small>`;
const row = el("div", "w-call-row");
for (const o of C.opts) {
const bt = el("button", "w-btn sm" + (o.id === C.def ? "" : " warn"), "");
bt.type = "button";
bt.innerHTML = `${esc(o.name)}<small>${esc(o.sub)}</small>`;
bt.disabled = o.cash > 0 && hero.gold < o.cash;
bt.onclick = () => send({ t: "ai", op: "call", pick: o.id });
row.appendChild(bt);
}
cd.appendChild(row);
cd.appendChild(el("small", "w-prec-tip", `Training waits for you. In ${left} s it goes with "${(C.opts.find((o) => o.id === C.def) || {}).name || "the default"}".`));
run.appendChild(cd);
}
if (L.rl && !L.call && (L.rl.pair || L.rl.last)) {
const R = L.rl, cd = el("div", "w-call w-rl");
cd.innerHTML = `<b>🏷️ Label for the reward model <em>${R.n}/${R.per}</em></b>${R.last ? `<small class="${R.last.ok ? "good" : "bad"}"><b>${R.last.ok ? "✓ Right" : "✗ Wrong"} (${esc(R.last.tag.toLowerCase())}).</b> ${esc(R.last.why)}</small>` : `<small>${esc(ECON.lab.rlhfAbout || "Pick the better answer.")}</small>`}`;
if (R.pair) {
cd.appendChild(el("small", "w-rl-q", `Prompt: ${R.pair.p}`));
const row = el("div", "w-call-row w-rl-row");
for (const k of ["a", "b"]) {
const bt = el("button", "w-btn sm", "");
bt.type = "button";
bt.innerHTML = `<small>${k.toUpperCase()}</small>${esc(R.pair[k])}`;
bt.onclick = () => { bt.disabled = true; send({ t: "ai", op: "rl", pick: k }); };
row.appendChild(bt);
}
cd.appendChild(row);
cd.appendChild(el("small", "w-prec-tip", `Pick the better answer. Right: +${Math.round((R.q || 0.005) * 1000) / 10}% run quality. ${R.left} left this run.`));
} else cd.appendChild(el("small", "w-prec-tip", `Done: ${R.ok} of ${R.n} right. That's the run's labeling budget.`));
run.appendChild(cd);
}
if (L.spike) {
const rb = el("button", "w-btn sm", `Roll back to checkpoint (−${Math.round((L.ckpt || 0.3) * 100)}%) + lower LR`);
rb.type = "button";
rb.title = (ECON.lab.ckpt && ECON.lab.ckpt.about) || "Restart from the last saved checkpoint with a smaller learning rate.";
rb.onclick = () => send({ t: "ai", op: "rollback" });
run.appendChild(rb);
if ((L.ckpt || 0) > 0.15) run.appendChild(el("small", "w-prec-tip", "Tip: a Salvaged SSD or NVMe in a rack checkpoints often, so a spike only costs 8%."));
}
const st = el("button", "w-btn sm warn", "Stop");
st.type = "button";
st.title = "Stop training (progress is lost) and go back to renting";
st.onclick = () => send({ t: "ai", op: "stop" });
run.appendChild(st);
box.appendChild(run);
drawLoss(run.querySelector(".w-loss"), L);
}
}
const D = L.deliver, dt = D && labJob(D.tpl);
if (D && dt) {
const left = Math.round((D.until - Date.now() - clockOff) / 60000);
const run = el("div", "w-lab-run w-job-run w-deliver");
run.innerHTML = `<b>📦 Hand-deliver to ${esc(D.spot)}</b><small>${esc(dt.client)} wants the weights on a drive, in person: ${money(D.pay)}. ${left > 0 ? `${left} min left` : `<span class="bad">Late: half pay</span>`}. ${esc(ECON.lab.deliverAbout || "")}</small>`;
const go = el("button", "w-btn sm", "Walk it over");
go.type = "button";
go.onclick = () => { setTab(null); if (D.npc && npcs.get(D.npc)) send({ t: "act", k: "npc", id: D.npc }); else send({ t: "move", x: D.x, y: D.y }); showMarker(D.x, D.y, true); };
run.appendChild(go);
box.appendChild(run);
}
const J = L.job, t = J && labJob(J.tpl);
if (J && t) {
const P = (ECON.lab.prec || {})[J.prec] || { name: "FP16" };
const run = el("div", "w-lab-run w-job-run");
run.innerHTML = `<b>${((ECON.lab.modes || {})[J.mode] || {}).icon || "💼"} ${esc(t.title)}${J.mode && J.mode !== "std" ? ` <em>${esc(((ECON.lab.modes || {})[J.mode] || {}).name || "")}</em>` : ""}</b><div class="w-lab-bar"><i style="width:${Math.round((J.frac || 0) * 100)}%"></i><span>${Math.round((J.frac || 0) * 100)}%</span></div><small>${J.why ? `<span class="bad">Paused: ${esc(J.why)}</span>` : `<span class="w-lab-eta">About ${fmtDur((J.secs || 0) * (1 - (J.frac || 0)))} left.</span>`} For ${esc(t.client)}: pays ${money(J.pay)}${t.heat > 0 ? `, +${t.heat} Heat` : t.heat < 0 ? `, ${t.heat} Heat` : ""}. Serving in ${esc(P.name)}, <span class="${failCls(J.fail || 0)}">${J.fail || 0}% chance it hallucinates</span>.</small>`;
const q = el("button", "w-btn sm warn", "Quit");
q.type = "button"; q.title = "Drop the contract (no pay) and go back to renting";
q.onclick = () => send({ t: "ai", op: "quit" });
run.appendChild(q);
box.appendChild(run);
}
}
function renderJobs(box, L) {
const offers = L.offers || [];
const P = ECON.lab.prec || {};
// client rating + serving precision: the two dials that decide what a contract is worth
const bar = el("div", "w-job-bar");
bar.innerHTML = `<div class="w-job-rep" title="Client rating. Finished jobs raise it, hallucinations drop it hard. New offers pay ×${(0.8 + Math.min(100, L.rep || 0) / 250).toFixed(2)} at this rating."><span class="stars">${STARS(L.rep)}</span><small>Client rating · offers ×${(0.8 + Math.min(100, L.rep || 0) / 250).toFixed(2)}</small></div>`;
const pr = el("div", "w-prec");
pr.appendChild(el("small", "", "Serve weights in"));
for (const [id, d] of Object.entries(P)) {
const bt = el("button", "w-prec-b" + ((L.prec || "fp16") === id ? " on" : ""), d.name);
bt.type = "button";
bt.title = d.tip;
bt.setAttribute("aria-pressed", (L.prec || "fp16") === id ? "true" : "false");
bt.onclick = () => { if ((L.prec || "fp16") === id) return; send({ t: "ai", op: "prec", prec: id }); const BL = bizOf() && bizOf().lab; if (BL) { BL.prec = id; renderPhone(); } };
pr.appendChild(bt);
}
bar.appendChild(pr);
box.appendChild(bar);
const cur = P[L.prec || "fp16"];
if (cur) box.appendChild(el("p", "w-prec-tip", `${cur.name}: ${cur.tip}`));
box.appendChild(el("div", "w-q-head", offers.length ? "Clients pay for what your AI can do" : "Train a Perceptron and the clients start calling"));
const now = Date.now() + clockOff;
for (const o of offers) {
const t2 = labJob(o.tpl), md = t2 && labModelOf(t2.tier);
if (!t2 || !md) continue;
const busy = !!(L.cur || L.job);
const c = el("div", "w-lab-m w-job" + (o.why ? " later" : " next"));
const total = t2.units * t2.flopPer;
const bytes = (cur && cur.bytes) || 2;
const gb = (paramsOf(md) * bytes) / 1e9;
const tps = L.bw > 0 ? Math.round((L.bw * 1e9) / (paramsOf(md) * bytes)) : 0;
const mins = Math.max(0, Math.round((o.until - now) / 60000));
const f = o.fail || 0;
c.innerHTML = `<b>${o.why ? "🔒" : "💼"} ${esc(t2.title)} <em>${esc(t2.client)}</em></b><small class="w-lab-fact">${esc(t2.flavor)}</small><div class="w-job-nums"><span${o.base && o.pay > o.base ? ` title="The client's budget was ${money(o.base)}, but your rig rents for more than that while it works. They pay 1.5x the rent you give up, or you'd just idle."` : ""}>💵 <b>${money(o.pay)}</b>${o.base && o.pay > o.base ? " <small>(rent-matched)</small>" : ""}</span><span>⏱ ${fmtDur(o.secs || t2.secs)}</span>${o.why ? "" : `<span class="${failCls(f)}" title="Chance your AI hallucinates and the client pays nothing. Dirty training data and aggressive quantization raise it; a newer model on an old job lowers it.">🎲 ${f}% fail</span>`}${t2.heat > 0 ? `<span class="bad">🔥 +${t2.heat} Heat</span>` : t2.heat < 0 ? `<span class="good">🧊 ${t2.heat} Heat</span>` : ""}<span>⌛ ${mins} min</span></div><small>Needs <b>${esc(md.name)}</b> · ${fmtN(t2.units)} ${esc(t2.unit)} × ${fmtSci(t2.flopPer)} = ${fmtSci(total)} FLOPs · ${gb < 0.1 ? "<0.1" : +gb.toFixed(1)} GB to serve${t2.tps ? ` · live chat: ≥${t2.tps} tok/s (you: ${tps})` : ""}${o.why ? ` · <span class="bad">${esc(o.why)}</span>` : ""}</small>`;
if (!o.why) c.appendChild(jobModes(o, t2, busy));
box.appendChild(c);
}
const ab = el("details", "w-lab-how"); ab.innerHTML = `<summary>How contracts work</summary><p>${esc((ECON.lab && ECON.lab.jobsAbout) || "")}</p><p>A new client calls about every 90 seconds. Renting is the idle income; contracts are where the money is.</p>`; box.appendChild(ab);
}
// Chinchilla's lesson as a choice: the same compute, spent three ways. Numbers come from the
// paper's fitted scaling law (server: recipeStats).
function recipePick(m, L) {
const wrap = el("div", "w-recipe");
const cur = (L.rec && L.rec[m.id]) || m.recipeDef;
wrap.appendChild(el("small", "w-recipe-h", `Same compute (6 × params × tokens ≈ ${fmtSci(m.flop)} FLOPs), three ways to spend it:`));
const row = el("div", "w-recipe-row");
for (const rs of L.recipes) {
const r = m.recipes.find((x) => x.id === rs.id);
if (!r) continue;
const fits = L.vram >= rs.need;
const bt = el("button", "w-recipe-b" + (cur === r.id ? " on" : "") + (fits ? "" : " nofit"), "");
bt.type = "button";
bt.setAttribute("aria-pressed", cur === r.id ? "true" : "false");
bt.innerHTML = `<b>${esc(r.name)}</b><span>${fmtN(r.params)} params × ${fmtN(r.tokens)} tokens</span><span>MMLU ≈ <b>${rs.mmlu}%</b> · serves ×${rs.serve}</span><span class="${fits ? "" : "bad"}">${rs.need.toLocaleString()} GB to train${fits ? "" : " (too big)"}${rs.shard && fits ? " · sharded" : ""}</span>${r.cash && !rs.paid ? `<span class="meh">+${money(r.cash)} extra data</span>` : ""}`;
bt.title = r.tip;
bt.onclick = () => { if (cur === r.id) return; send({ t: "ai", op: "recipe", id: m.id, r: r.id }); const BL = bizOf() && bizOf().lab; if (BL) { BL.rec = Object.assign({}, BL.rec || {}, { [m.id]: r.id }); renderPhone(); } };
row.appendChild(bt);
}
wrap.appendChild(row);
const sel = m.recipes.find((x) => x.id === cur);
if (sel) wrap.appendChild(el("p", "w-prec-tip", sel.tip));
return wrap;
}
function renderLadder(box, b, L, M) {
const nextIdx = M.findIndex((m) => !L.got.includes(m.id));
M.forEach((m, i) => {
const done = L.got.includes(m.id), isNext = i === nextIdx, cur = L.cur === m.id;
const need = m.finale ? 0 : labNeedGb(m), secs = labSecs(m, L);
const card = el("div", "w-lab-m" + (done ? " done" : isNext ? " next" : " later") + (cur ? " cur" : ""));
const meta = `${fmtN(m.params)} params · ${fmtSci(m.flop)} FLOPs · ${m.finale ? "leased H100 cluster" : `${need < 1 ? "<1" : need} GB VRAM`}`;
if (done) {
const q = qOf(L, m.id), dq = (L.dataq && L.dataq[m.id]) || 1, dirty = dq < 1, rc = recipeOf(m);
card.innerHTML = `<b>✓ ${esc(m.name)} <em>${m.year}</em>${dirty ? ` <span class="w-q-tag">data ${Math.round(dq * 100)}%</span>` : ""}${rc ? ` <span class="w-q-tag">${esc(rc.name)} · ${fmtN(rc.params)}</span>` : ""}</b><small>${esc(m.does)} Serves at ×${m.id === L.best ? L.serve : m.serve}.</small>${m.bench ? `<small>📊 ${esc(m.bench.name)}: <b>${benchStr(m, q)}</b>${q < 0.995 ? ` <span class="bad">(paper: ${benchStr(m, 1)})</span>` : q > 1.005 ? ` <span class="good">(beats the paper's ${benchStr(m, 1)})</span>` : ` <span class="good">(matches the paper)</span>`} <span class="w-lab-src">${esc(m.bench.src)}</span></small>` : ""}`;
if (dirty && m.dataset) {
const ft = el("button", "w-btn sm", `Fine-tune on licensed data · ${money(m.dataset.cash)}`);
ft.type = "button";
ft.disabled = !!L.cur || !!L.job || !(L.eflops > 0) || hero.gold < m.dataset.cash;
ft.title = `License clean ${m.dataset.name} and retrain briefly (about ${fmtDur(secs * (ECON.lab.ftFrac || 0.2))}). Data quality goes to 100%, hallucinations drop.`;
ft.onclick = () => send({ t: "ai", op: "clean", id: m.id });
card.appendChild(ft);
}
box.appendChild(card);
return;
}
card.innerHTML = `<b>${isNext ? "▶" : "🔒"} ${esc(m.name)} <em>${m.year} · ${esc(m.who)}</em></b><small>${meta}</small><small>${esc(m.does)}</small>${isNext ? `<small class="w-lab-fact">${esc(m.fact)}</small>` : ""}${isNext && m.bench ? `<small>📊 Paper result: ${esc(m.bench.name)} ${benchStr(m, 1)}</small>` : ""}<small>${L.eflops > 0 ? `On your rig: <b>${fmtDur(secs)}</b>` : "Needs a rack online"}${L.vram < need ? ` · <span class="bad">needs ${need} GB VRAM, you have ${L.vram}</span>` : ""} · reward ${money(m.reward)}, then ×${m.serve} rent</small>`;
const ds = m.dataset, hasData = !ds || (L.data || []).includes(m.id);
if (ds && isNext && !cur) {
const dr = el("div", "w-lab-data" + (hasData ? " ok" : ""));
const DQ = ECON.lab.dataQ || { buy: 1, leak: 0.92, scrape: 0.82 };
const dq = (L.dq && L.dq[m.id]) || 1;
dr.innerHTML = hasData ? `<small>📀 Data: <b>${esc(ds.name)}</b> (${esc(ds.size)}) ✓ <span class="${dq < 1 ? "w-q-tag" : "good"}">${Math.round(dq * 100)}% clean</span>${dq < 1 ? ` · expect about ${benchStr(m, dq) || "a worse model"} instead of ${benchStr(m, 1) || "the paper's"}` : ""}</small>` : `<small>📀 Needs data: <b>${esc(ds.name)}</b>, ${esc(ds.size)}. Source: ${esc(ds.who)}. Dirty data trains a model that scores lower and hallucinates more.</small>`;
if (!hasData) {
const leak = (b.stash && b.stash["leaked-data"] && b.stash["leaked-data"].n) || 0;
const pct = (k) => Math.round((DQ[k] || 1) * 100) + "% clean";
const opts = [["buy", `License ${money(ds.cash)}`, pct("buy"), `Pay for it. Clean and legal.`], ["scrape", `Scrape it (+${ds.heat} Heat)`, pct("scrape"), "Free, but OmniGuild's lawyers notice, and scraped data is full of duplicates and wrong labels"], ["leak", `Leaked Data (${leak})`, pct("leak"), leak ? "Burn 1 Leaked Data from your stash. Decent data, some mess." : "Buy Leaked Data from the Freed Intern"]];
const row = el("div", "w-lab-dbtns");
for (const [how, label, q, tip] of opts) { const db = el("button", "w-btn sm" + (how === "scrape" ? " warn" : ""), ""); db.innerHTML = `${esc(label)}<small>${q}</small>`; db.type = "button"; db.title = tip; db.disabled = (how === "buy" && hero.gold < ds.cash) || (how === "leak" && !leak); db.onclick = () => send({ t: "ai", op: "data", id: m.id, how }); row.appendChild(db); }
dr.appendChild(row);
}
card.appendChild(dr);
}
if (isNext && !cur && m.recipes && L.recipes) card.appendChild(recipePick(m, L));
if (isNext && !cur && lrOn(m) && ECON.lab.lr) {
const pick = L.lrPick || "std";
const pr = el("div", "w-prec w-lr");
pr.appendChild(el("small", "", "Learning rate"));
for (const [id, d] of Object.entries(ECON.lab.lr)) {
const b2 = el("button", "w-prec-b" + (pick === id ? " on" : ""), "");
b2.innerHTML = `${esc(d.name)}<small>${esc(d.val)} · ${fmtDur(secs / d.speed)}${d.spike ? ` · ${Math.round(d.spike * 100)}% spike` : " · safe"}</small>`;
b2.type = "button"; b2.title = d.tip;
b2.setAttribute("aria-pressed", pick === id ? "true" : "false");
b2.onclick = () => { if (pick === id) return; send({ t: "ai", op: "lr", lr: id }); const BL = bizOf() && bizOf().lab; if (BL) { BL.lrPick = id; renderPhone(); } };
pr.appendChild(b2);
}
card.appendChild(pr);
card.appendChild(el("p", "w-prec-tip w-lr-tip", `${lrOf(pick).name}: ${lrOf(pick).tip}`));
}
if (isNext && !cur && m.finale) {
const F = ECON.finale || {};
card.appendChild(el("p", "w-prec-tip", F.about || ""));
const bt = el("button", "w-btn w-fin-go", `🚀 Lease ${(F.gpus || 0).toLocaleString()} ${F.gpu} · ${money(F.lease)}`);
bt.type = "button";
bt.disabled = !!L.cur || !!L.job || !hasData || hero.gold < F.lease;
bt.title = bt.disabled ? (!hasData ? "Get the dataset first" : hero.gold < F.lease ? `You need ${money(F.lease)}` : "The rig is busy") : `About ${fmtDur(secs)} on the leased cluster. Your own sites keep renting meanwhile.`;
bt.onclick = () => { send({ t: "ai", op: "train", id: m.id }); runScroll = performance.now(); };
card.appendChild(bt);
box.appendChild(card);
return;
}
if (isNext && !cur && L.shard) card.appendChild(el("p", "w-prec-tip " + (L.fabric === "eth" ? "bad" : ""), `This model doesn't fit in one ${L.maxUnit ? `${L.maxUnit} GB box` : "server"}, so it gets sharded across ${L.units} over ${L.fabName}. ${L.fabric === "eth" ? "Over Ethernet that crawls: put an InfiniBand or NVLink switch in the warehouse." : "Your fabric handles it."}`));
else if (isNext && !cur && L.units > 1) card.appendChild(el("p", "w-prec-tip", `${L.units} servers over ${L.fabName} scale at ${Math.round((L.scale || 1) * 100)}%.`));
if (isNext && !cur) {
const rcp = recipeOf(m), rcs = rcp && (L.recipes || []).find((x) => x.id === rcp.id), extra = rcp && rcp.cash && !(rcs && rcs.paid) ? rcp.cash : 0;
const bt = el("button", "w-btn sm", extra ? `Train · +${money(extra)} data` : "Train");
bt.type = "button";
bt.disabled = !!L.cur || !!L.job || !(L.eflops > 0) || L.vram < need || !hasData || hero.gold < extra;
bt.title = bt.disabled ? (L.cur ? "Already training" : L.job ? "The rig is busy with a contract" : !(L.eflops > 0) ? "Get a rack online first" : L.vram < need ? `Needs ${need} GB VRAM` : !hasData ? "Get the dataset first" : `The extra tokens cost ${money(extra)}`) : `Train ${m.name}${extra ? ` (${money(extra)} buys the extra tokens this recipe needs)` : ""}. Rent pauses while it trains.`;
bt.onclick = () => { send({ t: "ai", op: "train", id: m.id }); runScroll = performance.now(); };
card.appendChild(bt);
}
box.appendChild(card);
});
// "Keep playing" on the finale screen used to be a one-way door: New Game+ lives here too
const finId = (ECON.finale && ECON.finale.model) || "frontier";
if ((L.got || []).includes(finId) && !L.cur) {
const lg = (bizOf() && bizOf().legacy) || {};
const ngc = el("div", "w-lab-m next");
ngc.appendChild(el("p", "w-prec-tip", `You beat it. Start over in Mom's garage with a Legacy star: ${(bizOf() && bizOf().ai) || "your AI"} keeps its name, and rigs rent and train ${Math.round(((ECON.prestige || {}).bonus || 0) * 100)}% faster per star.`));
const ngb = el("button", "w-btn", `New Game+ ★${(lg.n || 0) + 1}`);
ngb.type = "button";
ngArm(ngb, () => send({ t: "ai", op: "prestige" }));
ngc.appendChild(ngb);
box.appendChild(ngc);
}
const how = el("details", "w-lab-how");
how.innerHTML = `<summary>How the Lab works (the real math)</summary><ul><li><b>Training compute ≈ 6 × parameters × training tokens.</b> That's the rule labs use to budget runs. The FLOP counts above are the real published or estimated numbers.</li><li><b>VRAM ≈ 16 bytes per parameter</b> to train with the Adam optimizer in mixed precision (weights, gradients and optimizer state). That's why GPT-2 wants 24 GB and GPT-3 wants about 35 A100s.</li><li><b>MFU</b> (model FLOPs utilization) is the share of peak FLOPS you actually use. Real runs hit 30–55%. A slow CPU, little RAM or a floppy drive starves the GPU.</li><li><b>Chatbots are memory-bound:</b> each new token reads every weight once, so tokens/sec ≈ memory bandwidth ÷ model size in bytes. That's why quantizing to INT8 or INT4 speeds them up.</li><li>Lab time is a montage: 1 real second = ${Math.round((ECON.sim.warp || 3600) / 3600)} hour${Math.round((ECON.sim.warp || 3600) / 3600) === 1 ? "" : "s"} of rig time.</li><li><b>Data matters:</b> ${esc(ECON.lab.qualityAbout || "")}</li><li><b>Benchmarks</b> are the real scores from each paper. Your run scores chance level + (paper − chance) × data quality: a simplification, but the direction is true.</li><li><b>Learning rate</b> is the size of each training step. Too small is slow; too big and the loss spikes to NaN. Labs then roll back to a checkpoint and lower it, which is why checkpointing to fast storage matters.</li><li><b>Serving is cheaper than training:</b> about 2 bytes per parameter (FP16 weights) instead of 16. A GPU too small to train GPT-2 can still run it.</li></ul>`;
box.appendChild(how);
}
function renderChat(box, b, best) {
if (!b.ai) { box.appendChild(el("p", "w-note", "Name your AI above and it starts talking.")); return; }
const lg = el("div", "w-ph-ailog");
for (const l of aiLog.slice(-8)) lg.appendChild(el("p", l.me ? "me" : "", (l.me ? "You: " : "") + l.text));
if (!aiLog.length) lg.appendChild(el("p", "", best ? `Say hi. It thinks like a ${best.name} now.` : "Say hi. It's untrained random weights, so expect gibberish."));
box.appendChild(lg);
const f = el("form", "w-ph-ai");
f.innerHTML = `<input maxlength="200" placeholder="Talk to ${esc(b.ai)}..." aria-label="Message your AI" enterkeyhint="send"><button class="w-btn" type="submit">Send</button>`;
f.onsubmit = (e) => { e.preventDefault(); const i = f.querySelector("input"); const v = i.value.trim(); if (!v) return; aiLog.push({ me: 1, text: v }); send({ t: "ai", op: "say", text: v }); i.value = ""; renderPhone(); setTimeout(() => { const n = document.querySelector("#w-phone .w-ph-ai input[aria-label='Message your AI']"); if (n) n.focus(); }, 0); };
box.appendChild(f);
const rn = el("details", "w-ph-rename");
rn.innerHTML = `<summary>Rename</summary>`;
const rf = el("form", "w-ph-ai");
rf.innerHTML = `<input maxlength="16" placeholder="New name"><button class="w-btn" type="submit">Rename</button>`;
rf.onsubmit = (e) => { e.preventDefault(); const v = rf.querySelector("input").value.trim(); if (v) send({ t: "ai", op: "name", name: v }); };
rn.appendChild(rf);
box.appendChild(rn);
}
function renderLab(box, b) {
const L = Object.assign({ got: [], cur: "", frac: 0, eflops: 0, peak: 0, vram: 0, serve: 1, rep: 50, prec: "fp16", q: {} }, b.lab || {});
const M = (ECON.lab && ECON.lab.models) || [];
const best = M.find((m) => m.id === L.best);
if (!b.ai) {
const f = el("form", "w-ph-ai");
f.innerHTML = `<p class="w-note">${b.flops > 0 ? "Your rig is thinking. Name the thing before it names itself." : "Your AI lives on your rig. Name it now; it starts talking once a rack is online."}</p><input maxlength="16" placeholder="Name your AI" aria-label="AI name"><button class="w-btn" type="submit">Boot it</button>`;
f.onsubmit = (e) => { e.preventDefault(); const v = f.querySelector("input").value.trim(); if (v) send({ t: "ai", op: "name", name: v }); };
box.appendChild(f);
}
const head = el("div", "w-ph-aihead");
const mfu = L.peak > 0 ? Math.round((L.eflops / L.peak) * 100) : 0;
const bq = best ? qOf(L, best.id) : 1;
head.innerHTML = `<span class="bot">🤖</span><div><b>${esc(b.ai || "Unnamed AI")}</b> <span class="w-lab-brain">${best ? `${esc(best.name)} · ${best.year}` : "random weights"}</span>${best && best.bench ? `<small>📊 ${esc(best.bench.name)} <b>${benchStr(best, bq)}</b></small>` : ""}<small>${L.peak > 0 ? `${L.peak} TFLOPS peak × ${mfu}% MFU = <b>${L.eflops} TF useful</b> · ${L.vram} GB VRAM` : "Offline: get a rack online in your garage."}</small><small>${L.cur ? "Rig busy training: rent paused" : L.job ? "Rig busy on a contract: rent paused" : `Renting compute: ${money(b.cashMin || 0)}/min${L.serve > 1 ? ` (×${L.serve} for serving ${esc(best.name)})` : ""}`}</small></div>`;
box.appendChild(head);
renderRuns(box, L, M);
const ready = (L.offers || []).filter((o) => !o.why).length;
if (!aiTab) aiTab = ready || L.job ? "jobs" : "lab";
const nx = M.find((m) => !L.got.includes(m.id));
const tabs = el("div", "w-ai-tabs");
tabs.setAttribute("role", "tablist");
for (const [id, label] of [["jobs", `💼 Contracts${ready ? ` <i>${ready}</i>` : ""}`], ["lab", `🧪 Lab${nx ? `<small>${esc(nx.name)}</small>` : ""}`], ["time", "📜 Timeline"], ["chat", "💬 Chat"]]) {
const bt = el("button", aiTab === id ? "on" : "", "");
bt.innerHTML = label;
bt.type = "button";
bt.setAttribute("role", "tab");
bt.setAttribute("aria-selected", aiTab === id ? "true" : "false");
bt.onclick = () => { aiTab = id; renderPhone(); };
tabs.appendChild(bt);
}
box.appendChild(tabs);
if (aiTab === "jobs") renderJobs(box, L);
else if (aiTab === "lab") renderLadder(box, b, L, M);
else if (aiTab === "time") renderTimeline(box, b, L, M);
else renderChat(box, b, best);
}
// The phone redraws a couple of times a second (run progress, rent, offers). A redraw between your
// press and release swaps the button under your finger and the tap is lost, so while a press is in
// progress inside the panel the redraw waits until just after the click lands.
let phPressT = 0, phPend = false;
function renderPhone() {
if (phPressT && performance.now() - phPressT < 1500) { phPend = true; return; }
renderPhoneNow();
}
{
const pop = document.getElementById("w-pop");
if (pop) pop.addEventListener("pointerdown", () => { phPressT = performance.now(); }, true);
const up = () => { if (!phPressT) return; phPressT = 0; if (phPend) { phPend = false; setTimeout(renderPhoneNow, 40); } };
addEventListener("pointerup", up, true);
addEventListener("pointercancel", up, true);
}
function renderPhoneNow() {
eggTabSync();
document.querySelectorAll("#w-ph-tabs button").forEach((x) => x.classList.toggle("on", x.dataset.ph === phTab));
const box = $("#w-phone");
const b = bizOf();
if (!box || !b || !ECON) return;
box.textContent = "";
if (phTab === "orders") {
const t = tutRow(b);
if (t) box.appendChild(t);
const side = hero.side || [];
box.appendChild(el("div", "w-q-head", side.length ? "Tap an order to track it. Walk to the drop with the goods." : "No orders. Ask anyone with a $ tag \"Got any work?\", or wait for the phone to buzz."));
for (const q of side) {
const d = el("div", "w-q side" + (q.id === trackId ? " tracked" : ""));
const left = q.until ? Math.max(0, Math.round((q.until - Date.now() - clockOff) / 60000)) : null;
let have = "";
if (q.prod) { const st = b.stash[q.prod]; have = ` <em>(you have ${st ? st.n : 0}/${q.n})</em>`; }
d.innerHTML = `<b>${q.id === trackId ? "◎ " : ""}${esc(q.title)}</b>${esc(q.text)}${have}${q.kind === "kill" ? ` <em>(${q.have || 0}/${q.n})</em>` : ""}<small>${q.kind === "order" ? "Pays" : "Reward"} ${money(q.reward ? q.reward.gold || 0 : 0)}${left != null ? ` · ${left} min left` : ""}</small>`;
const drop = el("button", "w-q-drop", "Drop");
drop.type = "button";
drop.onclick = (ev) => { ev.stopPropagation(); send({ t: "side", op: "drop", id: q.id }); };
d.appendChild(drop);
d.onclick = () => { trackId = trackId === q.id ? "" : q.id; store.set("herald-world-track", trackId); renderPhone(); };
box.appendChild(d);
}
} else if (phTab === "stash") {
const prods = Object.entries(b.stash || {});
box.appendChild(el("div", "w-q-head", prods.length ? "Product. Q is quality: cut it to stretch it, but picky buyers say no." : "No product. Buy some from Grubbins, Doc Glitch or the Intern."));
for (const [id, st] of prods) {
const pr = ECON.products[id] || { name: id, icon: "?" };
const r = el("div", "w-ph-row");
r.innerHTML = `<span class="ic">${pr.icon}</span><div><b>${esc(pr.name)} ×${st.n}</b><small>Quality ${Math.round(st.q)} · street ~${money(pr.base)}</small></div>`;
for (const [f, n] of Object.entries(b.fill || {})) {
if (!(n > 0)) continue;
const fl = ECON.fillers[f];
const bt = el("button", "w-btn sm", `Cut ${fl.icon}`);
bt.type = "button";
bt.title = `Cut with ${fl.name} (you have ${n}): more units, lower quality`;
bt.onclick = () => send({ t: "biz", op: "cut", id, f });
r.appendChild(bt);
}
box.appendChild(r);
}
const fills = Object.entries(b.fill || {}).filter(([, n]) => n > 0);
if (fills.length) box.appendChild(el("div", "w-ph-fill", "Fillers: " + fills.map(([f, n]) => `${ECON.fillers[f].icon} ${ECON.fillers[f].name} ×${n}`).join(" · ")));
const parts = Object.entries(b.parts || {}).filter(([, n]) => n > 0);
box.appendChild(el("div", "w-q-head", parts.length ? "Parts (build racks in your Garage)" : "No parts. Scavenge e-waste piles, dead-AI graves, crashed drones and scrapped servers."));
const slots = ["cpu", "gpu", "ram", "drive", "psu", "cooling", "net"];
const wrap = el("div", "w-ph-parts");
for (const [id, n] of parts.sort((u, v) => slots.indexOf((ECON.parts[u[0]] || {}).slot) - slots.indexOf((ECON.parts[v[0]] || {}).slot))) {
const pt = ECON.parts[id];
if (!pt) continue;
const c = el("span", "w-chip r-" + pt.rarity);
c.innerHTML = `${pt.icon} ${esc(pt.name)}${n > 1 ? ` ×${n}` : ""}<small>${pt.slot.toUpperCase()}${pt.flops ? ` · ${pt.flops} TF` : ""}${pt.vram ? ` · ${pt.vram} GB` : ""}${pt.w ? ` · ${pt.w} W` : ""}</small>`;
c.title = (pt.spec ? pt.spec + ". " : "") + (pt.fact || "");
wrap.appendChild(c);
}
box.appendChild(wrap);
} else if (phTab === "ai") {
renderLab(box, b);
} else if (phTab === "crew") {
renderCrew(box, b);
} else if (phTab === "egg") {
renderEggTab(box);
} else {
box.appendChild(el("div", "w-q-head", "Street news"));
if (!NEWS.length) box.appendChild(el("p", "w-note", "Quiet out there. The Herald stirs up trouble every few minutes."));
for (const n of NEWS) {
const t = n.kind === "surge" ? `📈 ${n.pn} prices +60% in ${n.dn}` : n.kind === "sweep" ? `🚨 Compliance sweep in ${n.dn}: double Heat` : n.kind === "brownout" ? "🔌 Brownout: grid taps at half power" : "🛸 A drone crashed somewhere";
box.appendChild(el("div", "w-ph-news", t));
}
box.appendChild(el("div", "w-q-head", "Your empire"));
const st = el("div", "w-ph-emp");
st.innerHTML = `<span>Deals <b>${b.deals || 0}</b></span><span>Earned by rig <b>${money(b.earned || 0)}</b></span><span>Compute total <b>${Math.round((b.compute || 0) / 3600)} TF·h</b></span><span>Busts <b>${b.busts || 0}</b></span>`;
box.appendChild(st);
const road = el("div", "w-ph-road");
for (const L of ECON.locations) road.appendChild(el("span", L.id === b.loc ? "here" : L.playable ? "" : "lock", `${L.id === b.loc ? "📍 " : L.playable ? "" : "🔒 "}${L.name}${L.cost ? ` · ${money(L.cost)}` : ""}`));
box.appendChild(road);
}
}

// ---------- contracts as scenes: modes, walk-up clients ----------
function modeNums(o, t2, md) {
const f = o.fail || 0;
const fail = md.failMul ? Math.max(0.3, f * md.failMul) : Math.max(1, Math.min(75, f + (md.fail || 0) * 100));
return { secs: Math.round((o.secs || t2.secs) * (md.secs || 1)), pay: Math.round(o.pay * (md.pay || 1)), fail: fail < 1 ? +fail.toFixed(1) : Math.round(fail) };
}
function jobModes(o, t2, busy) {
const row = el("div", "w-job-modes");
for (const [id, md] of Object.entries(ECON.lab.modes || {})) {
const n = modeNums(o, t2, md);
const bt = el("button", "w-btn sm" + (id === "rush" ? " warn" : id === "safe" ? " ghost" : ""), "");
bt.type = "button";
bt.innerHTML = `${md.icon} ${esc(md.name)}<small>${fmtDur(n.secs)} · ${money(n.pay)} · <span class="${failCls(n.fail)}">${n.fail}%</span></small>`;
bt.title = busy ? "The rig is busy. One job at a time." : md.tip;
bt.disabled = busy;
bt.onclick = () => { send({ t: "ai", op: "take", n: o.n, mode: id }); closeDlg(); };
row.appendChild(bt);
}
return row;
}
// A client walks up to you with the offer (a client-side actor that follows the server's path).
let walker = null;
function clientWalkUp(m) {
const me = players.get(myId);
if (walker) dropWalker();
if (!m.path || !m.from || !me || garageOpen) return false;
const t = labJob(m.tpl);
const o = { coat: t && t.heat > 0 ? "#3a1030" : "#1e2a44", pants: "#14121a", trim: t && t.heat > 0 ? "#ff2ec4" : "#22e8ff", visor: "#22e8ff", skin: ["#e8b48a", "#c68a5e", "#8a5a3a"][m.n % 3], hair: "#15121e", hood: null, bulk: 1, run: true };
const g = charGroup(sheetFor("client:" + (m.n % 6), drawHuman, o, 1), 1.85, 0.3);
g.position.set(m.from[0] + 0.5, groundY(m.from[0], m.from[1]), m.from[1] + 0.5);
scene.add(g);
const tag = el("div", "w-tag npc client", `📞 ${m.client}`);
labels.appendChild(tag);
walker = { g, tag, path: m.path.slice(), i: 0, m, t0: performance.now(), done: false };
return true;
}
function dropWalker() { if (!walker) return; scene.remove(walker.g); walker.tag.remove(); walker = null; }
function stepWalker(dt, t) {
const w = walker;
if (!w) return;
if (w.done) { if (performance.now() - w.doneT > 40000 || !connected) dropWalker(); else place(w.tag, w.g.position, 2.05); return; }
const tgt = w.path[w.i];
if (!tgt) { w.done = true; w.doneT = performance.now(); pitch(w.m); return; }
const tx = tgt[0] + 0.5, tz = tgt[1] + 0.5, p = w.g.position;
const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz), sp = 3.2 * dt;
if (d <= sp) { p.x = tx; p.z = tz; w.i++; } else { p.x += (dx / d) * sp; p.z += (dz / d) * sp; }
p.y = groundY(Math.floor(p.x), Math.floor(p.z));
const a = new THREE.Vector3(p.x, p.y, p.z).project(camera), b2 = new THREE.Vector3(p.x + dx, p.y, p.z + dz).project(camera);
setFrame(w.g.userData.spr, "run" + (Math.floor(t * 11) % 4), b2.x < a.x);
place(w.tag, p, 2.05);
}
function pitch(m) {
const b = bizOf(), L = b && b.lab, t = labJob(m.tpl);
const o = L && (L.offers || []).find((x) => x.n === m.n);
if (t && !o && (m.tries = (m.tries || 0) + 1) < 8) { setTimeout(() => pitch(m), 500); return; } // the offer list lands with the next state update
if (!t || !o) return;
if ((!$("#w-win").hidden || !$("#w-pop").hidden || garageOpen) && (m.wait = (m.wait || 0) + 1) < 30) { setTimeout(() => pitch(m), 2000); return; }
snd.chime();
const opts = [];
if (!o.why) for (const [id, md] of Object.entries(ECON.lab.modes || {})) { const n = modeNums(o, t, md); opts.push({ id: "mode:" + id, label: `${md.icon} ${md.name}: ${fmtDur(n.secs)}, ${money(n.pay)}, ${n.fail}% fail`, fn: () => { send({ t: "ai", op: "take", n: o.n, mode: id }); closeDlg(); } }); }
opts.push({ id: "later", label: o.why ? "Can't do it yet" : "Think about it (Phone > Contracts)", fn: () => closeDlg() });
openDlg({ npc: "cl:" + m.n, name: t.client, text: `"${t.flavor}" ${o.why ? `(Your AI can't: ${o.why}.)` : `They're offering ${money(o.pay)}.${(L.cur || L.job) ? " Your rig's busy, though." : ""}`}`, opts });
}
// ---------- the timeline: your models against real AI history ----------
const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
function dateKey(s) { const y = +(String(s).match(/\d{4}/) || [0])[0]; const mo = MON[(String(s).match(/[A-Z][a-z]{2}/) || [""])[0]] || 6; return y * 12 + mo; }
function renderTimeline(box, b, L, M) {
box.appendChild(el("p", "w-note", "Real AI history next to yours. Every date, paper and score below is from the published record; tap a title to read the paper."));
const rows = (ECON.lab.history || []).map((h) => ({ k: dateKey(h.date), h }));
for (const m of M) rows.push({ k: dateKey(m.paper ? m.paper.date : m.year), m });
rows.sort((u, v) => u.k - v.k);
const start = b.started || 0, tl = el("div", "w-tl");
for (const r of rows) {
const d = el("div", "w-tl-row" + (r.m ? (L.got.includes(r.m.id) ? " got" : " model") : " hist"));
if (r.h) { d.innerHTML = `<span class="w-tl-date">${esc(r.h.date)}</span><div><a href="${esc(r.h.url)}" target="_blank" rel="noopener">${esc(r.h.title)}</a></div>`; tl.appendChild(d); continue; }
const m = r.m, P = m.paper || {}, got = L.got.includes(m.id), at = (L.gotT || {})[m.id];
const yours = got && m.bench ? `you: <b>${benchStr(m, qOf(L, m.id))}</b>` : "";
d.innerHTML = `<span class="w-tl-date">${esc(P.date || String(m.year))}</span><div><b>${got ? "✓ " : ""}${esc(m.name)}</b> <small>${esc(m.who)}</small>${P.title ? `<small><a href="${esc(P.url)}" target="_blank" rel="noopener">${esc(P.title)}</a>${P.venue ? `, ${esc(P.venue)}` : ""}</small>` : ""}${m.bench ? `<small>📊 ${esc(m.bench.name)}: paper <b>${benchStr(m, 1)}</b>${yours ? ` · ${yours}` : ""}</small>` : ""}${got && at && start ? `<small class="good">You trained it ${fmtDur(Math.max(0, (at - start) / 1000))} into your run. It took the field ${Math.max(0, m.year - 1943)} years from the first neuron.</small>` : ""}</div>`;
tl.appendChild(d);
}
eggTimeline(tl);
box.appendChild(tl);
const fin = b.fin;
if (fin) box.appendChild(el("p", "w-note good", `🏁 Frontier model done in ${fmtDur(fin.secs)} of real time.`));
}
// ---------- street crew ----------
let crewDraft = { d: "m", p: "", cut: "fair" };
function crewProducts() { const out = new Set(); for (const sp of Object.values(ECON.suppliers || {})) for (const id of Object.keys(sp.sells || {})) if (ECON.products[id]) out.add(id); return [...out]; }
function renderCrew(box, b) {
const C = ECON.crew || {}, cr = b.crew || { slots: 2, auto: [], list: [] };
const ds = (MAP.districts || []).filter((d) => d.c !== "c");
box.appendChild(el("div", "w-q-head", `Crew ${cr.list.length}/${cr.slots} · they restock from your cash and keep a cut`));
for (const c of cr.list) {
const pr = ECON.products[c.p] || { name: c.p, icon: "?" }, dn = (ds.find((d) => d.c === c.d) || {}).name || c.d;
const r = el("div", "w-crew-row");
r.innerHTML = `<div><b>${esc(c.name)}</b> <small>${pr.icon} ${esc(pr.name)} in ${esc(dn)}</small><small>Sold ${c.sold} · made you ${money(c.made)} · ~${money(c.perMin)}/min (${money(c.unit)} a unit)${c.why ? ` · <span class="bad">${esc(c.why)}</span>` : ""}</small></div>`;
const cuts = el("div", "w-prec");
for (const [id, cu] of Object.entries(C.cuts || {})) { const bt = el("button", "w-prec-b" + (c.cut === id ? " on" : ""), cu.name); bt.type = "button"; bt.title = cu.tip; bt.onclick = () => send({ t: "crew", op: "set", id: c.id, cut: id }); cuts.appendChild(bt); }
r.appendChild(cuts);
const sel = el("select", "w-crew-sel");
sel.setAttribute("aria-label", "District");
for (const d of ds) { const o = el("option", "", d.name); o.value = d.c; o.selected = d.c === c.d; sel.appendChild(o); }
sel.onchange = () => send({ t: "crew", op: "set", id: c.id, d: sel.value });
r.appendChild(sel);
const f = el("button", "w-btn sm warn", "Fire"); f.type = "button"; f.onclick = () => send({ t: "crew", op: "fire", id: c.id }); r.appendChild(f);
box.appendChild(r);
}
if (cr.list.length < cr.slots) {
const prods = crewProducts();
if (!crewDraft.p || !prods.includes(crewDraft.p)) crewDraft.p = prods[0] || "";
const h = el("div", "w-crew-hire");
h.innerHTML = `<b>Hire a dealer · ${money(C.hire || 150)}</b>`;
const mk = (label, list, key) => { const s = el("select", "w-crew-sel"); s.setAttribute("aria-label", label); for (const [v, n] of list) { const o = el("option", "", n); o.value = v; o.selected = crewDraft[key] === v; s.appendChild(o); } s.onchange = () => { crewDraft[key] = s.value; }; return s; };
h.appendChild(mk("District", ds.map((d) => [d.c, d.name]), "d"));
h.appendChild(mk("Product", prods.map((id) => [id, `${ECON.products[id].icon} ${ECON.products[id].name}`]), "p"));
h.appendChild(mk("Cut", Object.entries(C.cuts || {}).map(([id, cu]) => [id, cu.name]), "cut"));
const go = el("button", "w-btn sm", "Hire");
go.type = "button";
go.disabled = hero.gold < (C.hire || 150) || !(b.ms && b.ms.deal);
go.title = !(b.ms && b.ms.deal) ? "Make your first sale yourself first" : "";
go.onclick = () => send({ t: "crew", op: "hire", d: crewDraft.d, p: crewDraft.p, cut: crewDraft.cut });
h.appendChild(go);
box.appendChild(h);
}
box.appendChild(el("div", "w-q-head", "Your AI runs the boring parts"));
for (const a of C.auto || []) {
const on = (cr.auto || []).includes(a.id), md = labModelOf(a.model);
const d = el("div", "w-crew-ms" + (on ? " on" : ""));
d.innerHTML = `<b>${on ? "✓" : "🔒"} ${esc(a.name)}</b> <small>${on ? "" : `Train ${esc(md ? md.name : a.model)}. `}${esc(a.desc)}</small>`;
box.appendChild(d);
}
const how = el("details", "w-lab-how"); how.innerHTML = `<summary>How the crew works</summary><p>${esc(C.about || "")}</p>`; box.appendChild(how);
}
// ---------- Compliance encounters: talk, bribe, ditch, run or spoof ----------
let enc = null, encTimer = 0;
function encOn() { return !!enc; }
function openEnc(m) {
enc = Object.assign(enc || {}, m, { t0: performance.now() });
closeDlg(); closeWin(); setTab(null);
if (garageOpen) closeGarage(false);
$("#w-enc").hidden = false;
renderEnc();
clearInterval(encTimer);
encTimer = setInterval(() => { if (!enc) return clearInterval(encTimer); const left = Math.max(0, (enc.left || 0) - (performance.now() - enc.t0) / 1000); const bar = $("#w-enc-time"); if (bar) bar.style.width = Math.min(100, (left / ((ECON.enc && ECON.enc.secs) || 25)) * 100) + "%"; const s = $("#w-enc-left"); if (s) s.textContent = Math.ceil(left) + "s"; }, 200);
}
function renderEnc() {
const e = enc, box = $("#w-enc-body");
if (!e || !box) return;
box.textContent = "";
$("#w-enc-name").textContent = e.name || "Compliance Drone";
if (e.chase) return renderChase(box);
const chance = Math.max(5, Math.min(95, Math.round(((21 - (e.dc - e.bonus)) / 20) * 100)));
box.appendChild(el("p", "w-enc-text", e.err || `${e.esc ? `${"★".repeat(e.esc)} CAUGHT AFTER A PURSUIT: harder to talk, pricier to bribe. ` : ""}A spotlight pins you. "CITIZEN. HEAT INDEX ${e.heat}. STATE YOUR BUSINESS." You're carrying ${e.stash ? `${e.stash} unit${e.stash === 1 ? "" : "s"} of product` : "nothing illegal (for once)"}.`));
const opts = [
["talk", "🗣 Talk", `Talk your way out: about ${chance}% to work${e.bonus ? ` (Hustle +${e.bonus})` : ""}. Fail and you're busted.`, false],
["bribe", `💸 Bribe ${money(e.bribe)}`, "Always works. Compliance has a tip jar.", hero.gold < e.bribe],
["ditch", "🕳 Ditch the stash", e.stash ? `Lose all ${e.stash} units, walk away clean. Big Heat drop.` : "Nothing to ditch.", !e.stash],
["run", "🏃 Run", `A short chase: hit ${e.need} turns in a row.`, false],
["spoof", "🤖 AI spoof", e.spoof ? "Your AI forges the drone's handshake." : `Locked: ${e.spoofWhy}`, !e.spoof],
];
const g = el("div", "w-enc-opts");
for (const [op, label, tip, off] of opts) { const b = el("button", "w-enc-b " + op, ""); b.type = "button"; b.innerHTML = `${label}<small>${esc(tip)}</small>`; b.disabled = off; b.onclick = () => { snd.click(); send({ t: "enc", op }); }; g.appendChild(b); }
box.appendChild(g);
}
function renderChase(box) {
const e = enc;
if (!e.ch) e.ch = { hits: 0, shown: 0, t0: performance.now() };
const ch = e.ch;
box.appendChild(el("p", "w-enc-text", `RUN! Tap the arrows as they light up. ${ch.hits}/${e.need}`));
const pad = el("div", "w-chase");
const dirs = ["⬅", "⬆", "➡", "⬇"], want = (ch.hits * 7 + e.need) % 4;
dirs.forEach((dch, i) => {
const b = el("button", "w-chase-b" + (i === want ? " lit" : ""), dch);
b.type = "button";
b.setAttribute("aria-label", ["Left", "Up", "Right", "Down"][i]);
b.onclick = () => {
if (!enc || !enc.ch) return;
if (i !== want) { snd.bonk(); return finishChase(); }
if (performance.now() - (ch.last || ch.t0) < 300) return; // human-speed taps only
ch.last = performance.now(); ch.hits++; snd.click();
if (ch.hits >= e.need) return finishChase();
renderEnc();
};
pad.appendChild(b);
});
box.appendChild(pad);
clearTimeout(ch.timer);
ch.timer = setTimeout(() => { if (enc && enc.ch === ch) finishChase(); }, 6000);
}
function finishChase() { if (!enc || !enc.ch || enc.ch.sent) return; enc.ch.sent = true; clearTimeout(enc.ch.timer); send({ t: "enc", op: "chase", hits: enc.ch.hits }); }
function endEnc(m) {
clearInterval(encTimer);
enc = null;
$("#w-enc").hidden = true;
const good = m.how !== "busted";
if (m.text) { showToast((good ? "✅ " : "🚨 ") + m.text); addLog("game", esc(m.text)); }
burst2(good ? (m.how === "spoof" ? "SPOOFED!" : m.how === "run" ? "GOT AWAY!" : "CLEARED") : "BUSTED");
if (good) snd.chime(); else snd.bonk();
}
// ---------- the finale and New Game+ ----------
function openFinale(m) {
closeDlg(); closeWin(); setTab(null);
setTimeout(() => holdMyBeer("finale", true), 1200);
if (garageOpen) closeGarage(true);
const box = $("#w-fin");
box.hidden = false;
const body = $("#w-fin-body");
body.textContent = "";
body.appendChild(el("h2", "w-fin-h", `${m.ai} is online.`));
const ep = el("div", "w-fin-ep");
body.appendChild(ep);
(m.epilogue || []).forEach((line, i) => setTimeout(() => { const p = el("p", "", line); ep.appendChild(p); }, 900 + i * 1600));
const S = m.stats || {};
const st = el("div", "w-fin-stats");
st.innerHTML = `<span>Run time <b>${fmtDur(S.secs)}</b></span><span>Models <b>${S.models}</b></span><span>Deals <b>${S.deals}</b></span><span>Contracts <b>${S.jobs}</b></span><span>Earned <b>${money(S.earned)}</b></span><span>Busts <b>${S.busts}</b></span>${m.bench ? `<span class="wide">📊 ${esc(m.bench)}</span>` : ""}`;
body.appendChild(st);
const lb = el("ol", "w-fin-lb");
for (const r of m.lb || []) lb.appendChild(el("li", r.name === hero.name ? "me" : "", `${r.name} & ${r.ai}${r.stars ? " " + "★".repeat(r.stars) : ""} · ${fmtDur(r.secs)}`));
if ((m.lb || []).length) { body.appendChild(el("div", "w-q-head", "Fastest to frontier")); body.appendChild(lb); }
const row = el("div", "w-fin-acts");
const ng = el("button", "w-btn", `New Game+ ★${(m.stars || 0) + 1}`);
ng.type = "button";
ng.title = `Start over in Mom's garage. ${m.ai} keeps its name and memory; you get a Legacy star: rigs rent and train ${Math.round(((ECON.prestige || {}).bonus || 0) * 100)}% faster per star.`;
ngArm(ng, () => { send({ t: "ai", op: "prestige" }); box.hidden = true; });
const keep = el("button", "w-btn ghost", "Keep playing");
keep.type = "button";
keep.onclick = () => { box.hidden = true; };
row.appendChild(ng); row.appendChild(keep);
body.appendChild(row);
snd.chime();
burst2("FRONTIER MODEL!");
}
// ---------- suppliers ----------
function openSupply(m) {
lastSupply = m;
if (winMode !== "supply") closeDlg();
const box = el("div");
box.appendChild(el("p", "w-note", `“${m.pitch}” · You have ${money(hero.gold)}. Product goes in your stash; parts go to your garage.`));
const sec = (title) => box.appendChild(el("div", "w-q-head", title));
let cur = "";
for (const r of m.rows) {
const cat = r.kind === "part" ? "Parts" : r.kind === "fill" ? "Fillers (for cutting)" : "Product";
if (cat !== cur) { cur = cat; sec(cat); }
const row = el("div", "w-shop-row");
const ic = el("span", "w-slot" + (r.rarity ? " r-" + r.rarity : ""), r.icon);
row.appendChild(ic);
const info = el("div");
info.innerHTML = `<b>${esc(r.name)}</b> <span class="w-price">${money(r.price)}</span><small>${esc(r.desc || "")}${r.q ? ` · quality ${r.q}` : ""}${r.lock ? ` · needs Hustle ${r.lock}` : ""}</small>${r.fact ? `<small class="w-fact">${esc(r.fact)}</small>` : ""}`;
row.appendChild(info);
for (const n of r.kind === "part" ? [1] : [1, 5]) {
const bt = el("button", "w-btn sm", n === 1 ? "Buy" : "×5");
bt.type = "button";
bt.disabled = !!r.lock || hero.gold < r.price * n;
bt.onclick = () => send({ t: "biz", op: "buy", id: r.id, n, at: m.npc });
row.appendChild(bt);
}
box.appendChild(row);
}
openWin(m.name, "supply", box);
}

// ---------- Grubbins' No-Questions Pawn (Lefty): sell for quick cash, haggle once, buy back ----------
let lastPawn = null, pawnTick = null;
const RAR_TAG = { common: "", uncommon: "unc", rare: "RARE", mythic: "MYTHIC", product: "stolen" };
function pawnClock() {
if (!lastPawn) return;
const left = Math.max(0, lastPawn.until - (Date.now() + (lastPawn.skew || 0)));
const s = $("#w-pawn-rot");
if (s) s.textContent = `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, "0")}`;
if (left <= 0 && winMode === "pawn" && !lastPawn.asked) { lastPawn.asked = true; send({ t: "pawn", op: "open" }); }
}
function openPawn(m) {
m.skew = (m.now || Date.now()) - Date.now();
lastPawn = m;
if (winMode !== "pawn") closeDlg();
const box = el("div", "w-pawn");
box.appendChild(el("p", "w-note", `Lefty pays quick cash, always under what it's worth to you. 🔥 Hot goods (drone-wreck salvage, stolen tech) sell lower and add Heat. One haggle per item. You have ${money(hero.gold)}.${m.cool ? ` Lefty is sulking for ${m.cool}s.` : ""}`));
box.appendChild(el("div", "w-q-head", "Sell to Lefty"));
if (!m.rows.length) box.appendChild(el("p", "w-note", "Nothing he wants. Scavenge, strip a drone wreck, or bring him something weird from your bag."));
const rows = m.rows.slice().sort((a, b) => b.hot - a.hot || b.price * b.n - a.price * a.n);
for (const r of rows) {
const row = el("div", "w-shop-row w-pawn-row" + (r.hot ? " hot" : ""));
row.appendChild(el("span", "w-slot" + (r.rarity && RAR_TAG[r.rarity] != null ? " r-" + r.rarity : ""), r.icon));
const info = el("div");
const tags = [`<i class="w-pc c${r.cond[0]}">${esc(r.cond)}</i>`];
if (r.hot) tags.push(`<i class="w-pc hot">🔥 HOT +${r.heat} Heat</i>`);
if (RAR_TAG[r.rarity]) tags.push(`<i class="w-pc">${RAR_TAG[r.rarity]}</i>`);
if (r.hag) tags.push(`<i class="w-pc ${r.hag > 0 ? "up" : "dn"}">${r.hag > 0 ? "haggled ▲" : "haggled ▼"}</i>`);
info.innerHTML = `<b>${esc(r.name)}${r.n > 1 ? ` ×${r.n}` : ""}</b> <span class="w-price">${r.price ? money(r.price) : "free"}</span> <s class="w-worth">${r.worth ? "worth " + money(r.worth) : ""}</s><small>${tags.join(" ")}</small><small class="w-lefty">${esc(r.line)}</small>${r.use ? `<small class="w-pawn-use">🧠 ${esc(r.use)}</small>` : ""}`;
row.appendChild(info);
const btns = el("div", "w-pawn-btns");
const b1 = el("button", "w-btn sm", r.price ? "Sell" : "Dump");
b1.type = "button"; b1.disabled = !!m.cool;
b1.onclick = () => send({ t: "pawn", op: "sell", k: r.k, n: 1 });
btns.appendChild(b1);
if (r.n > 1 && r.price) { const ba = el("button", "w-btn sm ghost", `×${Math.min(10, r.n)}`); ba.type = "button"; ba.disabled = !!m.cool; ba.title = `Sell ${Math.min(10, r.n)} for ${money(r.price * Math.min(10, r.n))}`; ba.onclick = () => send({ t: "pawn", op: "sell", k: r.k, n: 10 }); btns.appendChild(ba); }
if (r.price) { const bh = el("button", "w-btn sm ghost", "Haggle"); bh.type = "button"; bh.disabled = !!r.hag || !!m.cool; bh.title = "One Hustle roll: win and he pays more, lose and he pays less. A natural 1 offends him."; bh.onclick = () => send({ t: "pawn", op: "haggle", k: r.k }); btns.appendChild(bh); }
row.appendChild(btns);
box.appendChild(row);
}
const head = el("div", "w-q-head");
head.innerHTML = `Buy-back case <small class="w-rot">new stock in <b id="w-pawn-rot">--:--</b></small>`;
box.appendChild(head);
box.appendChild(el("p", "w-note", "Other players' pawned stuff and whatever fell off a truck this hour. Sometimes a rare part nobody else sells."));
for (const r of m.stock) {
const row = el("div", "w-shop-row");
row.appendChild(el("span", "w-slot" + (r.rarity ? " r-" + r.rarity : ""), r.icon));
const info = el("div");
info.innerHTML = `<b>${esc(r.name)}</b> <span class="w-price">${money(r.price)}</span>${r.rarity === "rare" ? ' <i class="w-pc">RARE</i>' : ""}<small>${esc(r.desc || "")}</small>${r.from ? `<small class="w-lefty">Pawned by ${esc(r.from)}.</small>` : ""}`;
row.appendChild(info);
const bt = el("button", "w-btn sm", "Buy");
bt.type = "button"; bt.disabled = hero.gold < r.price;
bt.onclick = () => send({ t: "pawn", op: "buy", sid: r.sid });
row.appendChild(bt);
box.appendChild(row);
}
openWin("Grubbins' No-Questions Pawn", "pawn", box);
clearInterval(pawnTick);
pawnTick = setInterval(() => { if (winMode !== "pawn") return clearInterval(pawnTick); pawnClock(); }, 1000);
pawnClock();
}
function pawnRes(m) {
addLog("npc", `<b>Lefty:</b> ${esc(m.text)}`);
const e = npcs.get("lefty");
if (m.ev === "sold") {
snd.fx("cash");
showToast(m.text);
if (m.hot) chatter("pawnHot", 0.9, true); else if (m.junk) chatter("pawnJunk", 0.7, true); else chatter("pawnSell", 0.35);
if (e && Math.random() < 0.5) bubble(e, m.text.replace(/^Sold [^.]*\. /, "").slice(0, 90), true);
} else if (m.ev === "bought") { snd.fx("buy"); showToast(m.text); }
else if (m.ev === "haggle") { snd.fx(m.ok ? "win" : "lose"); if (e) bubble(e, m.text.replace(/^Hustle roll[^.]*\. /, "").slice(0, 100), true); }
else { snd.fx("error"); showToast(m.text); }
}

// ---------- The Overfit Casino: slots, blackjack, roulette, Benchmark Betting ----------
// Every outcome comes from the server; this only animates it. In-game cash only.
let CAS = { tab: "slots", bet: 5, busy: false, st: null, race: null, bj: null, rl: "red", num: "17", last: null, next: null };
const CAS_TABS = [["slots", "🎰 Token Slots"], ["bj", "🃏 Context 21"], ["rl", "🌡️ Hot Wheel"], ["race", "🏁 Benchmark"]];
// Round 6: the three classic games, reskinned as the thing your AI does all day. Same math, same edges.
// Slots: three reels each sample a token; a sequence's probability is the product of its tokens'.
const SLOT_WORD = { bug: "bug", chip: "chip", coin: "KaiCoin", drone: "drone", neuron: "neuron", gpu: "GPU", herald: "Herald" };
const SLOT_QUIP = { herald: "The model said the Herald's name three times. He appears. He's thrilled.", gpu: "Three GPUs. For one beautiful moment you are Nvidia's quarterly earnings.", neuron: "Three neurons. Technically that's a brain. Technically.", drone: "Three drones. Compliance would like to know your location.", coin: "KaiCoin KaiCoin KaiCoin: the most coherent thing crypto has ever said.", chip: "Chip chip chip. The model has discovered rhythm.", bug: "Three bugs. You've shipped to production." };
function slotP(icons) { const S = ECON.casino.slots.syms, tot = Object.values(S).reduce((a, v) => a + v.w, 0), k = Object.keys(S); let p = 1; for (const ic of icons) { const id = k.find((x) => S[x].icon === ic); p *= id ? S[id].w / tot : 1 / k.length; } return p; }
function slotLine(icons) { const S = ECON.casino.slots.syms, k = Object.keys(S), w = icons.map((ic) => SLOT_WORD[k.find((x) => S[x].icon === ic)] || "?"); const p = slotP(icons); const same = w[0] === w[1] && w[1] === w[2] ? k.find((x) => S[x].icon === icons[0]) : ""; return `Sampled: “${w.join(" ")}” · p = 1 in ${Math.round(1 / p).toLocaleString()}${same && SLOT_QUIP[same] ? `. ${SLOT_QUIP[same]}` : ""}`; }
// Roulette at infinite temperature: every one of the 38 tokens is equally likely (that's the joke).
const RL_TOK = ["<eos>", " the", " banana", " Paris", " literally", " synergy", " 🙂", " moist", " quantum", " As an AI", " delve", " gpu", " vibes", " ERROR", " cat", " ¯\\_(ツ)_/¯", " yes", " no", " maybe", " sudo", " lol", " Kevin", " rent", " tapestry", " 42", " certainly", " uwu", " blockchain", " NaN", " hallucinate", " Grubbins", " pls", " legally", " sorry", " void", " meow", " ugh", "<unk>"];
function rlTok(n) { return RL_TOK[n === "00" ? 37 : +n] || "?"; }
const RL_BETS = [["red", "Red"], ["black", "Black"], ["odd", "Odd"], ["even", "Even"], ["low", "1–18"], ["high", "19–36"], ["d1", "1st 12"], ["d2", "2nd 12"], ["d3", "3rd 12"]];
const RL_REDS = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
function casBetOk() { const st = CAS.st; return st ? Math.max(st.min, Math.min(st.max, Math.floor(CAS.bet) || st.min)) : CAS.bet; }
function casSend(m) {
const st = CAS.st;
if (st && m.bet >= Math.max(20, st.max * 0.5)) m.big = 1; // "Hold my beer." before a big bet
send(m);
}
function renderCasino() {
const st = (CAS.busy && CAS.prevSt) || CAS.st;
if (!st) return;
const box = el("div", "w-cas");
const top = el("div", "w-cas-top");
top.innerHTML = `<span>Cash <b>${money(st.cash)}</b></span><span>Limit <b>${money(st.max)}</b>${st.vip ? ' <i class="w-pc up">HIGH-ROLLER</i>' : ""}</span><span>Today <b class="${st.net >= 0 ? "up" : "dn"}">${st.net >= 0 ? "+" : "−"}${money(Math.abs(st.net))}</b> / cap ${money(st.cap)}</span>`;
box.appendChild(top);
const tabs = el("div", "w-cas-tabs");
for (const [k, label] of CAS_TABS) { const b = el("button", "w-btn sm" + (CAS.tab === k ? "" : " ghost"), label); b.type = "button"; b.disabled = CAS.busy; b.onclick = () => { CAS.tab = k; CAS.raceShow = null; CAS.last = null; if (CAS.next) CAS.race = CAS.next; renderCasino(); }; tabs.appendChild(b); }
box.appendChild(tabs);
const bets = el("div", "w-cas-bet");
bets.appendChild(el("span", "", "Bet"));
const inp = el("input", "w-cas-in");
inp.type = "number"; inp.min = st.min; inp.max = st.max; inp.value = casBetOk(); inp.inputMode = "numeric";
inp.onchange = () => { CAS.bet = +inp.value || st.min; inp.value = casBetOk(); };
bets.appendChild(inp);
for (const v of [1, 5, 25, 100]) if (v <= st.max) { const b = el("button", "w-btn sm ghost w-chip", "$" + v); b.type = "button"; b.onclick = () => { CAS.bet = v; inp.value = casBetOk(); }; bets.appendChild(b); }
{ const b = el("button", "w-btn sm ghost w-chip max", "MAX"); b.type = "button"; b.onclick = () => { CAS.bet = Math.min(st.max, hero.gold); inp.value = casBetOk(); }; bets.appendChild(b); }
box.appendChild(bets);
const pane = el("div", "w-cas-pane");
box.appendChild(pane);
const res = el("div", "w-cas-res");
res.id = "w-cas-res";
if (CAS.last) { res.innerHTML = CAS.last.html; res.className = "w-cas-res " + CAS.last.cls; }
box.appendChild(res);
const busy = CAS.busy;
const bet = () => { CAS.bet = +inp.value || CAS.bet; return casBetOk(); };
if (CAS.tab === "slots") {
const reels = el("div", "w-reels");
const ic = (CAS.slots && CAS.slots.icons) || ["🧙", "🎞️", "🧠"];
for (let i = 0; i < 3; i++) reels.appendChild(el("div", "w-reel", ic[i]));
pane.appendChild(reels);
const b = el("button", "w-btn w-cas-go", busy ? "Sampling…" : "SPIN: SAMPLE 3 TOKENS");
b.type = "button"; b.disabled = busy;
b.onclick = () => casSend({ t: "cas", op: "slots", bet: bet() });
pane.appendChild(b);
const S = ECON.casino.slots, pt = el("details", "w-paytable");
pane.appendChild(el("p", "w-note", "Each reel samples the next token from the model's distribution. A sequence's probability is the product of its tokens' probabilities, which is why exact long strings are rare (and why the jackpot is 1 in 19,683)."));
pt.innerHTML = `<summary>Paytable (× your bet)</summary>` + Object.keys(S.three).map((k) => `<span>${S.syms[k].icon}${S.syms[k].icon}${S.syms[k].icon} ×${S.three[k]}</span>`).join("") + Object.keys(S.two).filter((k) => S.two[k]).map((k) => `<span>any two ${S.syms[k].icon} ×${S.two[k]}</span>`).join("") + `<span>one ${S.syms.herald.icon} ×${S.anyHerald} (money back)</span>`;
pane.appendChild(pt);
} else if (CAS.tab === "bj") {
const B = CAS.bj;
const hand = (label, cards, tot) => { const r = el("div", "w-bj-row"); r.appendChild(el("span", "w-bj-lab", `${label}${tot != null ? " · " + tot : ""}`)); const cs = el("div", "w-cards"); for (const c of cards || []) { const red = /[♥♦]/.test(c); cs.appendChild(el("span", "w-card" + (c === "??" ? " back" : red ? " red" : ""), c === "??" ? "" : c)); } r.appendChild(cs); return r; };
pane.appendChild(hand("Dealer Unit 7's context", B ? B.d : [], B ? B.dt : null));
pane.appendChild(hand("Your context", B ? B.p : [], B ? B.pt : null));
const row = el("div", "w-bj-btns");
const add = (label, act, dis) => { const b = el("button", "w-btn sm" + (act === "deal" ? "" : " ghost"), label); b.type = "button"; b.disabled = busy || dis; b.onclick = () => casSend(act === "deal" ? { t: "cas", op: "bj", act, bet: bet() } : { t: "cas", op: "bj", act }); row.appendChild(b); };
if (!B || B.done) add("Deal", "deal");
else { add("Hit (+token)", "hit"); add("Stand (send it)", "stand"); add("Double", "double", B.p.length !== 2 || hero.gold < B.bet); }
pane.appendChild(row);
pane.appendChild(el("p", "w-note", "Blackjack with a 21-token context window: every card adds tokens, go over 21 and the context overflows (like a chatbot that forgets the start of your conversation). A natural 21 is the perfect prompt and pays 6:5. Dealer hits soft 17. Double on any two cards. No splits (the dealer's union forbids it)."));
} else if (CAS.tab === "rl") {
const wheel = el("div", "w-wheel", (CAS.rlShow && CAS.rlShow.n) || "00");
if (CAS.rlShow) wheel.classList.add(CAS.rlShow.c);
pane.appendChild(wheel);
const grid = el("div", "w-rl-grid");
for (const [k, label] of RL_BETS) { const b = el("button", "w-btn sm" + (CAS.rl === k ? "" : " ghost") + (k === "red" ? " rl-red" : k === "black" ? " rl-blk" : ""), label); b.type = "button"; b.onclick = () => { CAS.rl = k; renderCasino(); }; grid.appendChild(b); }
const nb = el("button", "w-btn sm" + (CAS.rl === "n" ? "" : " ghost"), "Token #:"); nb.type = "button"; nb.onclick = () => { CAS.rl = "n"; renderCasino(); }; grid.appendChild(nb);
const ni = el("input", "w-cas-in"); ni.value = CAS.num; ni.maxLength = 2; ni.onchange = () => { CAS.num = /^(00|[0-9]|[12][0-9]|3[0-6])$/.test(ni.value.trim()) ? ni.value.trim() : "17"; ni.value = CAS.num; CAS.rl = "n"; }; grid.appendChild(ni);
pane.appendChild(grid);
const b = el("button", "w-btn w-cas-go", busy ? "Sampling…" : "SAMPLE A TOKEN");
b.type = "button"; b.disabled = busy;
b.onclick = () => casSend({ t: "cas", op: "rl", bet: bet(), on: CAS.rl, num: CAS.rl === "n" ? CAS.num : "" });
pane.appendChild(b);
if (CAS.rlShow) pane.appendChild(el("p", "w-cas-tok", `Token #${CAS.rlShow.n} sampled: “${rlTok(CAS.rlShow.n)}”`));
pane.appendChild(el("p", "w-note", "Sampling at infinite temperature: all 38 tokens are equally likely, so the model says “ moist” as often as “ the”. That's why temperature 2.0 chatbots sound like this wheel. Double zero: 0 (<eos>) and 00 (<unk>) lose every outside bet. Even money 1:1, dozens 2:1, a single token 35:1."));
} else if (CAS.tab === "race") {
const R = CAS.raceShow || CAS.race;
if (R) {
pane.appendChild(el("p", "w-note", `Today's benchmark: “${R.bench}”. ${R.mine >= 0 ? "Four bootleg AIs and yours" : "Four bootleg AIs"}, one leaderboard. Bet on the winner.`));
R.racers.forEach((name, i) => {
const r = el("div", "w-race-row" + (R.mine === i ? " mine" : ""));
const sp = (R.specs || [])[i];
r.innerHTML = `<span class="w-race-name">${esc(name)}${sp ? `<small title="Parameters · training data · serving precision">${esc(sp.p)} · ${esc(sp.d)} · ${esc(sp.x)}</small>` : ""}</span><span class="w-race-bar"><i id="w-race-${i}" style="width:${CAS.raceShow && CAS.raceShow.pos ? CAS.raceShow.pos[i] : 0}%"></i></span><span class="w-race-odds">×${R.odds[i]}</span>`;
const b = el("button", "w-btn sm ghost", "Bet"); b.type = "button"; b.disabled = busy || !!CAS.raceShow;
b.onclick = () => casSend({ t: "cas", op: "race", bet: bet(), pick: i });
r.appendChild(b);
pane.appendChild(r);
});
if (CAS.raceShow && !busy) { const b = el("button", "w-btn sm", "Next race"); b.type = "button"; b.onclick = () => { CAS.raceShow = null; renderCasino(); }; pane.appendChild(b); }
}
pane.appendChild(el("p", "w-note", `Odds come from the specs, like a tiny scaling law: more parameters, cleaner data and less quantization win more often, plus luck on the day.${R.mine >= 0 ? " Train a bigger model and yours gets better odds." : " Train a model and your AI can race too."} Paid as shown (stake included) with a 10% house margin; the cents are paid by a fair weighted coin.`));
}
const E2 = st.edges;
box.appendChild(el("p", "w-note w-cas-edge", `House edge, posted: Token Slots ${E2.slots}% · Context 21 ≈${E2.bj}% · Hot Wheel ${E2.roulette}% · Benchmark ${E2.race}%+. The house wins on average. Wins are dirty money (+Heat). Daily cap on net winnings: ${money(st.cap)}.${st.nextLim ? ` Train your next model to raise the limit to ${money(st.nextLim * (st.lim ? st.max / st.lim : 1))}${st.vip ? " (high-roller)" : ""}.` : ""} In-game cash only.`));
openWin("The Overfit Casino", "casino", box);
}
function casResult(html, cls) { CAS.last = { html, cls }; const r = $("#w-cas-res"); if (r) { r.innerHTML = html; r.className = "w-cas-res " + cls; } }
function casOutcome(m) {
const won = m.ret > m.bet, push = m.ret === m.bet;
const trim = m.trim ? ` <small>(pit boss trimmed ${money(m.trim)}: daily cap)</small>` : "";
const heat = m.heat ? ` <small>+${m.heat} Heat (dirty money)</small>` : "";
const CAS_L = ["The house thanks you for your donation.", "Statistically, that was the plan.", "Gradient descent, but for your wallet.", "Dealer Unit 7 does a tiny victory beep.", "Your AI saw that. It's adjusting its opinion of you.", "Overfit to losing. Impressive, honestly."];
casResult(won ? `WIN ${money(m.ret - m.bet)}${trim}${heat}` : push ? "Push: money back." : `Lost ${money(m.bet)}. <small>${CAS_L[Math.floor(Math.random() * CAS_L.length)]}</small>`, won ? "win" : push ? "push" : "lose");
if (m.jackpot) { snd.fx("jackpot"); burst2("JACKPOT!"); chatter("casBig", 1, true); }
else if (m.big) { snd.fx("jackpot"); burst2("BIG WIN!"); chatter("casBig", 1, true); }
else if (won) { snd.fx("win"); chatter("casWin", 0.4); }
else if (!push) { snd.fx("lose"); if (hero.gold < ((CAS.st && CAS.st.min) || 1)) chatter("casBroke", 0.9, true); else chatter("casLose", 0.35); }
if (won) { const w = $("#w-win"); w.classList.remove("cas-flash"); void w.offsetWidth; w.classList.add("cas-flash"); }
if (m.trim) setTimeout(() => chatter("casCap", 1, true), 1800);
}
function casMsg(m) {
if (m.st) { CAS.prevSt = CAS.st; CAS.st = m.st; }
if (m.game === "open") { closeDlg(); CAS.race = m.race; CAS.bj = m.bj; CAS.npc = m.npc; CAS.last = null; CAS.raceShow = null; CAS.busy = false; renderCasino(); return; }
if (m.game === "dbg") { addLog("game", "casino dbg: " + esc(JSON.stringify(m.rig || ""))); if (winMode === "casino") renderCasino(); return; }
if (m.game === "card") { CAS.next = m.race; if (!CAS.busy && !CAS.raceShow) { CAS.race = m.race; if (winMode === "casino") renderCasino(); } return; }
if (m.game === "err") { snd.fx("error"); casResult(esc(m.text), "lose"); if (/pit boss/i.test(m.text)) chatter("casCap", 1, true); return; }
if (m.game === "bj") { CAS.bj = m.bj; snd.fx("card", { gap: 30 }); CAS.last = null; renderCasino(); return; }
if (winMode !== "casino") return;
if (m.game === "slots") {
CAS.busy = true; CAS.last = null; renderCasino();
const reels = [...document.querySelectorAll(".w-reel")], icons = Object.values(ECON.casino.slots.syms).map((s) => s.icon);
const stops = [520, 860, m.near ? 1700 : 1180];
if (m.near) setTimeout(() => { if (reels[2]) reels[2].classList.add("tense"); }, 860);
const t0 = performance.now();
const iv = setInterval(() => {
const t = performance.now() - t0;
reels.forEach((r, i) => { if (t < stops[i]) r.textContent = icons[Math.floor(Math.random() * icons.length)]; else if (!r.dataset.done) { r.dataset.done = "1"; r.textContent = m.icons[i]; r.classList.add("stop"); snd.fx("reel", { gap: 20 }); } });
if (t > stops[2] + 60) { clearInterval(iv); CAS.busy = false; CAS.slots = m; renderCasino(); casOutcome(m); if (m.near && !m.ret) casResult(`So close. ${m.icons.join(" ")} Lost ${money(m.bet)}.`, "lose"); casResult(`${CAS.last ? CAS.last.html : ""}<small class="w-cas-tok">${esc(slotLine(m.icons))}</small>`, CAS.last ? CAS.last.cls : ""); }
}, 70);
snd.fx("chip");
return;
}
if (m.game === "blackjack") { CAS.bj = m.bj; CAS.busy = false; renderCasino(); snd.fx("card", { gap: 30 }); const label = { bust: "Context overflow: you went over 21 and the model forgot what you were asking.", push: "Same score, same nonsense.", blackjack: "PERFECT PROMPT! 21 in two cards, 6:5.", "dealer blackjack": "Dealer Unit 7 nailed the perfect prompt.", "dealer bust": "Dealer Unit 7 overflowed its context and is now asking what game this is.", win: "Your prompt wins.", lose: "Dealer Unit 7's prompt wins." }[m.res] || m.res; casOutcome(m); casResult(`${label} ${CAS.last ? CAS.last.html : ""}`, CAS.last ? CAS.last.cls : ""); return; }
if (m.game === "roulette") {
CAS.busy = true; CAS.last = null; CAS.rlShow = null; renderCasino();
const w = $(".w-wheel"), t0 = performance.now();
snd.fx("chip");
const iv = setInterval(() => {
const t = performance.now() - t0, n = Math.floor(Math.random() * 38), lab = n === 37 ? "00" : String(n);
if (t < 1500) { if (w) { w.textContent = lab; w.className = "w-wheel spin " + (n === 0 || n === 37 ? "green" : RL_REDS.includes(n) ? "red" : "black"); } if (Math.random() < 0.5) snd.fx("reel", { gap: 60 }); return; }
clearInterval(iv); CAS.busy = false; CAS.rlShow = { n: m.pocket, c: m.color }; renderCasino(); casOutcome(m);
}, 80);
return;
}
if (m.game === "Benchmark Betting") {
CAS.busy = true; CAS.last = null;
CAS.raceShow = { racers: m.racers, specs: m.specs, mine: m.mine, odds: m.odds, bench: m.bench, pos: m.racers.map(() => 0) };
renderCasino();
// the winner crosses first; the rest finish in the order the server rolled
const fin = {}; m.order.forEach((i, k) => { fin[i] = 2600 + k * 380 + Math.random() * 120; });
const wob = m.racers.map(() => Math.random() * 6.28), t0 = performance.now();
snd.fx("chip");
const iv = setInterval(() => {
const t = performance.now() - t0;
m.racers.forEach((_, i) => { const f = Math.min(1, t / fin[i]); const p = Math.min(100, 100 * (f + Math.sin(f * 9 + wob[i]) * 0.05 * (1 - f))); CAS.raceShow.pos[i] = p; const b = $("#w-race-" + i); if (b) { b.style.width = p + "%"; b.classList.toggle("won", t >= fin[i] && i === m.order[0]); } });
if (t > fin[m.order[0]] + 60 && !CAS.raceShow.won) { CAS.raceShow.won = 1; casOutcome(m); const rounded = m.order[0] === m.pick && m.exact && m.exact !== Math.round(m.exact) ? ` ×${m.odds[m.pick]} on ${money(m.bet)} = $${m.exact.toFixed(2)}; the change coin paid ${money(m.ret)}.` : ""; casResult(`${esc(m.racers[m.order[0]])} wins “${esc(m.bench)}”. ${CAS.last.html}${rounded}`, CAS.last.cls); }
if (t > Math.max(...Object.values(fin)) + 100) { clearInterval(iv); CAS.busy = false; if (CAS.next) CAS.race = CAS.next; renderCasino(); }
}, 50);
return;
}
}

function nearCasino() {
const b = MAP && (MAP.buildings || []).find((q) => q.style === "casino"), me = players.get(myId);
return !!(b && me && Math.hypot(me.pos.x - (b.x + b.w / 2), me.pos.z - (b.y + b.h / 2)) < Math.max(b.w, b.h) / 2 + 5);
}
// ---------- buyers: $ tags over customers ----------
function wantTag(id) {
const e = npcs.get(id);
if (!e || !ECON) return;
const w = WANTS[id];
const n = e.n;
if (n.pawn) { e.tag.innerHTML = `${esc(n.name)} <span class="sup pawn">PAWN</span>`; return; }
if (n.casino) { e.tag.innerHTML = `${esc(n.name)} <span class="sup cas">CASINO</span>`; return; }
if (!n.buyer && !n.supplier) return;
if (n.supplier) { e.tag.innerHTML = `${esc(n.name)} <span class="sup">SUPPLIER</span>`; return; }
const b = bizOf();
const have = w && b && b.stash[w[0]] && b.stash[w[0]].n > 0;
const pr = w && ECON.products[w[0]];
e.tag.innerHTML = w && pr ? `${esc(n.name)} <span class="want${have ? " have" : ""}">$ ${pr.icon}${w[1] > 1 ? "×" + w[1] : ""}</span>` : `${esc(n.name)}`;
e.tag.classList.toggle("buyer", !!w);
}
function allTags() { for (const id of npcs.keys()) wantTag(id); }

// ---------- the Herald in your ear: context yap with a mute ----------
const EARKEY = "herald-world-ear";
let earMode = store.get(EARKEY) || "normal";
$("#w-ear").value = earMode;
$("#w-ear").addEventListener("change", () => { earMode = $("#w-ear").value; store.set(EARKEY, earMode); send({ t: "pref", ear: earMode }); if (earMode === "off") $("#w-narr").hidden = true; });
let nextYap = 12000;
function yapKind() {
const b = bizOf();
if (!b) return "idle";
const now = performance.now();
if (garageOpen && GRID) { const bt = GRID.calc.bott || ""; if (/HOT|overheat|cooling/i.test(bt)) return "overheat"; if (/power/i.test(bt)) return "noPower"; return Math.random() < 0.5 ? "garage" : "tip"; }
if ((b.heat || 0) >= ECON.heat.drone) return "heatHigh";
if ((b.heat || 0) >= ECON.heat.drone * 0.6 && Math.random() < 0.5) return "heatUp";
const RL = b.lab;
if (RL && (RL.cur || RL.job)) return RL.cur && RL.rl && RL.rl.pair && Math.random() < 0.4 ? "trainLabel" : "train";
if (now - lastActivity > 30000) return "idle";
if (stashN(b) > 0 && Math.random() < 0.35) return "carrying";
if (hero.gold < 12 && !stashN(b)) return "broke";
return Math.random() < 0.7 ? "tip" : "walk";
}
setInterval(() => {
if (!connected || document.hidden || earMode === "off" || !hero) return;
const now = performance.now();
if (now - lastEar < nextYap) return;
const yk = yapKind();
if (eggHeraldMaybe(false) || (yk === "tip" && eggLifeTip())) { nextYap = (earMode === "chatty" ? 6000 + Math.random() * 7000 : 11000 + Math.random() * 12000); return; }
chatter(yk, 1, true);
// during a run the Herald comments on the run, and less often: waiting isn't idling
nextYap = (earMode === "chatty" ? 6000 + Math.random() * 7000 : 11000 + Math.random() * 12000) * (yk === "train" || yk === "trainLabel" ? 2.5 : 1);
}, 3000);

// ---------- garage: the grid builder ----------
let GRID = null, garageOpen = false;
const GS = { sel: null, item: null, heat: false, hover: null, flash: [], err: "", errT: 0 };
const gcan = $("#w-g-c"), gctx = gcan.getContext("2d");
const CW = 24, CD = 16, PADX = 12, TOPY = 44;
function gDims() { const w = GRID ? GRID.w : 8, h = GRID ? GRID.h : 6; return { cw: w * CW + PADX * 2, ch: TOPY + h * CD + 10, w, h }; }
function openGarage() {
if (!GRID) return;
garageOpen = true;
closePanels("garage");
$("#w-garage").hidden = false;
const d = gDims();
gcan.width = d.cw;
gcan.height = d.ch;
renderGarageUi();
gFit();
requestAnimationFrame(gFit);
if (!(store.get("octane-garage-seen"))) { store.set("octane-garage-seen", "1"); chatter("garage", 1, true); }
requestAnimationFrame(gLoop);
}
function closeGarage(tell) {
if (!garageOpen) return;
garageOpen = false;
$("#w-garage").hidden = true;
GS.sel = null; GS.item = null;
if (tell) send({ t: "g", op: "leave" });
}
$("#w-g-x").addEventListener("click", () => closeGarage(true));
$("#w-g-heat").addEventListener("click", () => { GS.heat = !GS.heat; $("#w-g-heat").classList.toggle("on", GS.heat); });
window.addEventListener("resize", () => { if (garageOpen) gFit(); });
if (window.ResizeObserver) new ResizeObserver(() => { if (garageOpen) gFit(); }).observe($("#w-g-stage"));
function gFit() {
const st = $("#w-g-stage").getBoundingClientRect();
const d = gDims();
const k = Math.max(0.5, Math.min((st.width - 8) / d.cw, (st.height - 8) / d.ch));
gcan.style.width = Math.floor(d.cw * k) + "px";
gcan.style.height = Math.floor(d.ch * k) + "px";
}
$("#w-garage-btn").addEventListener("click", () => {
if (!connected) return;
if (garageOpen) return closeGarage(true);
const o = MAP.objects.find((x) => x.id === "garage");
const me = players.get(myId);
if (o && me && Math.max(Math.abs(me.tx - o.x), Math.abs(me.ty - o.y)) <= 2) send({ t: "g", op: "enter" });
else if (o) { send({ t: "act", k: "obj", id: "garage" }); showMarker(o.x, o.y, true); showToast("Heading home to your garage..."); }
});
const ISS = { "NO POWER": "⚡✕", "LOW POWER": "⚡?", "NO NETWORK": "📶✕", "NO COOLING": "❄✕", "HOT": "🔥", "FRIED": "💀" };
function gItemAt(x, y) { return GRID && GRID.items.find((i) => i.x === x && i.y === y); }
function slotSellers(slot) { const who = Object.values(ECON.suppliers || {}).filter((sp) => Object.keys(sp.parts || {}).some((pid) => ECON.parts[pid] && ECON.parts[pid].slot === slot)).map((sp) => sp.name); return who.length ? "scavenge, or buy from " + esc(who.join(", ")) : "scavenge one"; }
function partsHave(slot) { const b = bizOf(); return Object.entries((b && b.parts) || {}).filter(([id, n]) => n > 0 && ECON.parts[id] && ECON.parts[id].slot === slot).reduce((s, r) => s + r[1], 0); }
function gCost(k) { return k === "rack" ? ECON.rack.cash : ECON.grid[k].cash || 0; }
const isRackK = (k) => k === "rack" || k === "node";
function gCanBuild(k) {
const d = ECON.grid[k];
if (d.loc && d.loc !== GRID.loc) return false;
if (hero.gold < gCost(k)) return false;
if (k === "rack") return ECON.rack.slots.every((s) => partsHave(s) > 0);
if (d.gpus) return partsHave("gpu") >= d.gpus;
for (const [s, n] of Object.entries(d.parts || {})) if (partsHave(s) < n) return false;
return true;
}
function renderGarageUi() {
if (!GRID || !ECON) return;
const c = GRID.calc;
$("#w-g-title").textContent = GRID.name;
const sb = $("#w-g-sites");
sb.textContent = "";
sb.hidden = !(GRID.sites && GRID.sites.length > 1);
// the warehouse's stat chips wrap to two rows once it's running: reserve the room up front so the
// floor doesn't jump down under your cursor mid-build
$("#w-g-stats").classList.toggle("multi", !sb.hidden);
for (const s of GRID.sites || []) {
const b = el("button", s.id === GRID.loc ? "on" : "", `${s.id === "garage" ? "🏠" : "🏭"} ${s.name}${s.lock ? " 🔒" : ""}`);
b.type = "button";
b.disabled = s.lock;
b.onclick = () => { if (s.id !== GRID.loc) { GS.item = null; GS.sel = null; send({ t: "g", op: "site", loc: s.id }); } };
sb.appendChild(b);
}
$("#w-g-sub").textContent = `${GRID.w}×${GRID.h} · ${money(hero.gold)}`;
const S = ECON.sim;
const chips = [];
chips.push(`<span class="${c.draw > c.supply ? "bad" : ""}" title="Power draw / supply. Every watt drawn also becomes heat.">⚡ ${fmtW(c.draw)} / ${fmtW(c.supply)}</span>`);
if (c.cap) chips.push(`<span title="Battery">🔋 ${c.bat}/${c.cap}</span>`);
const nf = c.noiseFree != null ? c.noiseFree : S.noiseFree;
chips.push(`<span class="${c.noise > nf ? "warn" : ""}" title="Noise above ${nf} raises your Heat${GRID.loc === "garage" ? "" : " (nobody in the Rust Flats complains until it's really loud)"}">🔊 ${c.noise}/${nf}</span>`);
if (c.units > 1 || (c.fabric && c.fabric !== "eth")) chips.push(`<span class="${c.scale < 0.75 ? "warn" : "good"}" title="${esc((ECON.net && ECON.net.about) || "")}">🔗 ${esc(c.fabName || "")} · ${c.units} box${c.units === 1 ? "" : "es"} at ${Math.round((c.scale || 1) * 100)}%</span>`);
if (c.bill) chips.push(`<span class="warn" title="${esc((ECON.power && ECON.power.about) || "")}">🧾 −${money(c.bill)}/min power</span>`);
if (c.costMin && GRID.loc !== "garage") chips.push(`<span class="warn" title="Rent and power bills across all your sites come out every few seconds. Miss the rent and Mags padlocks the warehouse.">🏚 −${money(c.costMin)}/min costs</span>`);
if (c.boost > 1) chips.push(`<span class="good" title="Legacy bonus from New Game+">★ ×${c.boost}</span>`);
if (c.trainAt && GRID.sites && GRID.sites.length > 1) chips.push(`<span title="Training runs on your biggest site; every site rents">🎯 trains at ${esc((GRID.sites.find((s) => s.id === c.trainAt) || {}).name || c.trainAt)}</span>`);
chips.push(`<span class="${c.flops > 0 ? "good" : ""}" title="Peak AI TFLOPS online / useful TFLOPS after MFU">🧠 ${c.flops} TF${c.eflops != null ? ` · ${c.eflops} useful` : ""}</span>`);
if (c.vram != null) chips.push(`<span title="GPU memory across online racks. Training needs about 16 bytes per parameter.">🧮 ${c.vram} GB VRAM</span>`);
chips.push(c.training ? `<span class="warn" title="The rig is training a model in the Lab, so it isn't renting">🧪 training</span>` : `<span title="Online GPUs rent at real cloud prices per GPU-hour (×60 in the Undercity), times your best model's serve bonus">💵 +${money(c.cashMin)}/min</span>`);
if (c.steal) chips.push(`<span class="warn" title="Grid taps steal power and slowly raise Heat">🪝 stealing</span>`);
if (c.night) chips.push(`<span title="Solar makes nothing at night">🌙 night</span>`);
$("#w-g-stats").innerHTML = chips.join("");
const bt = $("#w-g-bott");
const racks = GRID.items.filter((i) => isRackK(i.k));
bt.className = "w-g-bott " + (c.bott ? "bad" : "good");
// a fan or switch that reaches no rack is the usual first-build mistake (the sprites
// stand taller than their tiles, so a gap row is easy to miss): name it and its reach
const stray = gStray()[0];
const sd = stray && ECON.grid[stray.k];
const strayTip = stray && racks.length ? ` · your ${sd.name || stray.k} is ${stray.dd} tiles from the nearest rack and reaches ${sd.range}${sd.range === 1 ? " (it has to touch it; diagonals count)" : ""}` : "";
bt.textContent = c.bott ? "⚠ Bottleneck: " + c.bott + (/cool|network|switch/i.test(c.bott) ? strayTip : "") : `✓ ${c.online}/${racks.length} racks online. Better GPUs rent for more; train models in Phone > AI to serve them for more still.`;
// info panel: selected placed item, or the palette item, or a hint
const info = $("#w-g-info");
info.textContent = "";
const it = GS.item != null ? GRID.items.find((i) => i.id === GS.item) : null;
if (it) {
const d = ECON.grid[it.k];
const st = c.st[it.id];
const p = el("div", "w-g-desc");
if (isRackK(it.k)) {
p.innerHTML = `<b>${d.icon} ${it.k === "node" ? "8-GPU Server" : "Rack"} #${it.id}</b> ${it.flops} TFLOPS peak${it.mfu ? ` · ${Math.round(it.mfu * 100)}% MFU` : ""}${it.vram ? ` · ${it.vram} GB VRAM` : ""} · ${it.watts ? it.watts + " W" : fmtW(it.power)}${it.rent ? ` · rents ${money(it.rent * (ECON.sim.rentMult || 60))}/min` : ""}${st ? ` · <span class="${st.temp > S.throttle ? "bad" : ""}">${st.temp}°C</span> · ${st.on ? `<span class="good">ONLINE ${st.f} TF</span>` : `<span class="bad">OFFLINE</span>`}` : ""}<small>${(it.parts || []).map((id) => ECON.parts[id] ? `${ECON.parts[id].icon} ${esc(ECON.parts[id].spec || ECON.parts[id].name)}` : id).join(" · ")}</small>${st && st.iss.length ? `<small class="bad">${st.iss.join(" · ")}</small>` : ""}${eggSerial(it)}`;
const sn = p.querySelector(".w-sn");
if (sn) sn.onclick = () => eggSerialClick(it);
} else {
p.innerHTML = `<b>${d.icon} ${esc(d.name)}</b><small>${esc(d.desc)}</small>`;
}
info.appendChild(p);
const row = el("div", "w-g-acts");
if (it.dead) { const r = el("button", "w-btn sm", `Repair ${money(ECON.rack.repair)}`); r.type = "button"; r.onclick = () => send({ t: "g", op: "repair", x: it.x, y: it.y }); row.appendChild(r); }
for (const s of GRID.sites || []) {
if (s.id === GRID.loc || s.lock || (d.loc && d.loc !== s.id)) continue;
const tr = el("button", "w-btn sm", `🚚 Truck to ${s.name.replace(/^Abandoned /, "")}`);
tr.type = "button";
tr.onclick = () => { send({ t: "g", op: "move", id: it.id, to: s.id }); GS.item = null; };
row.appendChild(tr);
}
const del = el("button", "w-btn sm warn", `Remove (+${money(Math.floor(gCost(it.k) / 2))}${it.k === "node" ? ", GPUs back" : it.parts && it.parts.length ? ", parts back" : ""})`);
del.type = "button";
del.onclick = () => { send({ t: "g", op: "del", x: it.x, y: it.y }); GS.item = null; };
row.appendChild(del);
const cx = el("button", "w-btn sm ghost", "Done");
cx.type = "button";
cx.onclick = () => { GS.item = null; renderGarageUi(); };
row.appendChild(cx);
info.appendChild(row);
} else if (GS.sel) {
const k = GS.sel, d = ECON.grid[k];
const p = el("div", "w-g-desc");
let need = "";
if (d.gpus) need = `Uses: <span class="${partsHave("gpu") >= d.gpus ? "good" : "bad"}">${d.gpus} GPUs from your stash (you have ${partsHave("gpu")})</span> <small>(the chassis brings its own CPU, RAM, NVMe and PSUs)</small>`;
else if (k === "rack") need = "Uses: " + ECON.rack.slots.map((s) => `<span class="${partsHave(s) ? "good" : "bad"}">${s.toUpperCase()} ${partsHave(s) ? "✓" : "✕"}</span>`).join(" ");
else if (d.parts) need = "Uses: " + Object.entries(d.parts).map(([s, n]) => `<span class="${partsHave(s) >= n ? "good" : "bad"}">${n} ${s} part${n > 1 ? "s" : ""} ${partsHave(s) >= n ? "✓" : "✕"}</span>${partsHave(s) >= n ? "" : ` <small>(${esc(Object.values(ECON.parts).filter((pt) => pt.slot === s).map((pt) => pt.name).slice(0, 3).join(" / "))}: ${slotSellers(s)})</small>`}`).join(" ");
p.innerHTML = `<b>${d.icon} ${esc(d.name)} · ${money(gCost(k))}</b><small>${esc(d.desc)}</small>${need ? `<small>${need}</small>` : ""}<small class="hint">Tap an empty floor tile to place it.${d.range ? ` Dashed box = its ${d.range}-tile reach.` : ""}</small>`;
info.appendChild(p);
} else {
info.appendChild(el("div", "w-g-desc", GS.err && performance.now() - GS.errT < 4000 ? "" : "Pick something below, then tap a floor tile. Tap a placed thing to inspect or remove it."));
}
if (GS.err && performance.now() - GS.errT < 4000) info.prepend(el("div", "w-g-err", GS.err));
// palette
const pal = $("#w-g-pal");
pal.textContent = "";
for (const [k, d] of Object.entries(ECON.grid)) {
if (d.loc && d.loc !== GRID.loc) continue;
const b = el("button", "w-g-pi" + (GS.sel === k ? " on" : "") + (gCanBuild(k) ? "" : " no"));
b.type = "button";
b.innerHTML = `<span>${d.icon}</span><small>${esc(d.name.replace(/^(Stolen|Network|Diesel|Egg-Crate|Window|Battery|Server) /, ""))}</small><em>${money(gCost(k))}</em>`;
b.title = d.desc;
b.onclick = () => { GS.sel = GS.sel === k ? null : k; GS.item = null; renderGarageUi(); };
pal.appendChild(b);
}
}
function gCell(ev) {
const r = gcan.getBoundingClientRect();
const d = gDims();
const px = ((ev.clientX - r.left) / r.width) * d.cw, py = ((ev.clientY - r.top) / r.height) * d.ch;
// items stand up out of their tile: test the tall ones first, front row first
if (!GS.sel && GRID) {
for (const it of [...GRID.items].sort((u, v) => v.y - u.y)) {
const x0 = PADX + it.x * CW, y1 = TOPY + (it.y + 1) * CD;
const hgt = gH(it.k);
if (px >= x0 && px < x0 + CW && py >= y1 - hgt - 4 && py < y1) return [it.x, it.y];
}
}
const x = Math.floor((px - PADX) / CW), y = Math.floor((py - TOPY) / CD);
if (x < 0 || y < 0 || x >= d.w || y >= d.h) return null;
return [x, y];
}
gcan.addEventListener("pointermove", (ev) => { GS.hover = gCell(ev); });
gcan.addEventListener("pointerleave", () => { GS.hover = null; });
gcan.addEventListener("click", (ev) => {
const c = gCell(ev);
if (!c) return;
const at = gItemAt(c[0], c[1]);
if (GS.sel && !at) { send({ t: "g", op: "place", k: GS.sel, x: c[0], y: c[1] }); return; }
if (at) { GS.item = GS.item === at.id ? null : at.id; GS.sel = null; renderGarageUi(); snd.click(); return; }
GS.item = null;
renderGarageUi();
});
function gH(k) { return { rack: 30, node: 26, ib: 8, nvl: 10, crah: 28, mains: 22, fan: 16, ac: 15, loop: 16, tap: 18, gen: 16, solar: 14, battery: 18, switch: 7, foam: 18, reactor: 26 }[k] || 14; }
function gRect(x, y, w, h, c) { gctx.fillStyle = c; gctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); }
function gBox(x0, y1, w, h, front, top, ink) {
// a chunky low-res box: top face, front face, ink outline
const x = x0 + (CW - w) / 2;
gRect(x - 1, y1 - h - 6, w + 2, h + 7, ink || "#07050c");
gRect(x, y1 - h - 5, w, 5, top);
gRect(x, y1 - h, w, h - 1, front);
return x;
}
function gLoop(ts) {
if (!garageOpen) return;
drawGarage(ts / 1000);
requestAnimationFrame(gLoop);
}
const GPUFF = [];
// placed coolers and switches that reach no rack, with how far the nearest one is
function gStray() {
if (!GRID) return [];
const racks = GRID.items.filter((i) => isRackK(i.k) && !i.dead);
if (!racks.length) return [];
const out = [];
for (const it of GRID.items) {
const dd = ECON.grid[it.k];
if (!dd || !dd.range || !(dd.cool || ["switch", "ib", "nvl"].includes(it.k))) continue;
const near = Math.min(...racks.map((r) => Math.max(Math.abs(r.x - it.x), Math.abs(r.y - it.y))));
if (near > dd.range) out.push({ k: it.k, x: it.x, y: it.y, dd: near, range: dd.range });
}
return out;
}
function drawGarage(t) {
if (!GRID) return;
const d = gDims(), c = GRID.calc, S = ECON.sim;
const X = gctx;
X.imageSmoothingEnabled = false;
// back wall: brick, a flickering neon sign, a poster
gRect(0, 0, d.cw, d.ch, "#120d1c");
const WH = GRID.loc !== "garage";
if (WH) {
// corrugated steel, rust streaks and a high clerestory window strip
for (let x = 0; x < d.cw; x += 4) { gRect(x, 0, 2, TOPY - 2, "#2c3038"); gRect(x + 2, 0, 2, TOPY - 2, "#20232a"); }
for (let x = 9; x < d.cw; x += 37) gRect(x, 10, 2, TOPY - 14, "#4a2a1a");
for (let x = PADX + 60; x < d.cw - 40; x += 16) gRect(x, 3, 12, 4, Math.sin(t * 0.3 + x) > 0.9 ? "#3a4a6a" : "#1a2440");
} else for (let y = 0; y < TOPY - 2; y += 6) for (let x = (y / 6) % 2 ? -6 : 0; x < d.cw; x += 12) { gRect(x + 1, y + 1, 10, 4, (x * 7 + y * 3) % 5 ? "#2a1e2e" : "#33232f"); }
const flick = Math.sin(t * 13) > -0.85 && Math.sin(t * 2.1) > -0.97;
X.font = "8px monospace";
X.textBaseline = "top";
X.fillStyle = WH ? (flick ? "#22e8ff" : "#0e4a5a") : flick ? "#ff2ec4" : "#5a1648";
X.shadowColor = WH ? "#22e8ff" : "#ff2ec4";
X.shadowBlur = flick ? 6 : 0;
X.fillText(GRID.loc === "garage" ? "MOM'S GARAGE" : "LOT 9 · WAREHOUSE", PADX + 4, 6);
X.shadowBlur = 0;
// the AI poster: one lit "neuron" per model you've trained, so the wall grows with your AI
const gb = bizOf(), gl = gb && gb.lab, nGot = gl && gl.got ? gl.got.length : 0;
gRect(d.cw - PADX - 26, 6, 18, 24, "#ffd23f"); gRect(d.cw - PADX - 24, 8, 14, 12, nGot ? "#140a24" : "#ff3b3b");
for (let i = 0; i < nGot && i < 9; i++) gRect(d.cw - PADX - 23 + (i % 3) * 4, 9 + Math.floor(i / 3) * 4, 3, 3, (Math.sin(t * 6 + i) > -0.6) ? "#22e8ff" : "#0e6a7a");
X.fillStyle = "#07050c"; X.fillText("AI", d.cw - PADX - 22, 21);
if (gb && gb.ai) {
const bm = gl && gl.best && ECON.lab ? ECON.lab.models.find((m) => m.id === gl.best) : null;
X.fillStyle = gl && gl.cur ? "#ffd23f" : "#22e8ff";
X.fillText(`${gb.ai}: ${gl && gl.cur ? "training " + Math.round((gl.frac || 0) * 100) + "%" : bm ? bm.name : "untrained"}`.slice(0, 30), PADX + 4, 18);
}
// roll-up door outline on the right, a lone hanging bulb
gRect(d.cw / 2 + 10, 4, 1, 14, "#555");
gRect(d.cw / 2 + 8, 18, 5, 4, c.flops > 0 ? "#fff6c9" : "#ffe36e");
// floor
gRect(0, TOPY - 2, d.cw, d.ch - TOPY + 2, "#1c1a24");
for (let y = 0; y < d.h; y++) for (let x = 0; x < d.w; x++) {
const fx = PADX + x * CW, fy = TOPY + y * CD;
gRect(fx, fy, CW - 1, CD - 1, WH ? ((x + y) % 2 ? "#2b2d33" : "#282a30") : (x + y) % 2 ? "#2a2833" : "#26242f");
if ((x * 5 + y * 3) % 7 === 0) gRect(fx + 6, fy + 5, 7, 3, WH ? "#22242a" : "#1a1820");
}
// forklift lane paint and a hazard stripe at the loading dock
if (WH) { for (let x = 0; x < d.w * CW; x += 8) gRect(PADX + x, TOPY + Math.floor(d.h / 2) * CD - 1, 5, 1, "#8a7a20"); for (let y = 0; y < d.h * CD; y += 6) gRect(PADX + d.w * CW - 3, TOPY + y, 2, 3, (y / 6) % 2 ? "#ffd23f" : "#07050c"); }
gRect(PADX - 2, TOPY - 2, d.w * CW + 3, 1, "#3a3650");
// heat map overlay on the floor
if (GS.heat) {
const racks = GRID.items.filter((i) => isRackK(i.k));
for (let y = 0; y < d.h; y++) for (let x = 0; x < d.w; x++) {
let tmp = S.ambient;
for (const r of racks) { const st = c.st[r.id]; if (!st) continue; const dd = Math.max(Math.abs(r.x - x), Math.abs(r.y - y)); tmp = Math.max(tmp, st.temp - dd * 14); }
for (const it of GRID.items) { const dd = ECON.grid[it.k]; if (dd && dd.cool && Math.max(Math.abs(it.x - x), Math.abs(it.y - y)) <= dd.range) tmp -= 6; }
const k = Math.max(0, Math.min(1, (tmp - 25) / 75));
X.fillStyle = `rgba(${Math.round(40 + 215 * k)},${Math.round(120 * (1 - Math.abs(k - 0.5) * 2) + 40)},${Math.round(255 * (1 - k))},0.42)`;
X.fillRect(PADX + x * CW, TOPY + y * CD, CW - 1, CD - 1);
}
}
// cables along the floor: data (cyan) to the nearest switch, power (yellow) to the nearest source
const center = (i) => [PADX + i.x * CW + CW / 2, TOPY + i.y * CD + CD - 4];
const nearest = (r, ks, range) => { let best = null, bd = 1e9; for (const i of GRID.items) if (ks.includes(i.k)) { const dd = Math.max(Math.abs(i.x - r.x), Math.abs(i.y - r.y)); if (dd < bd && (!range || dd <= range)) { bd = dd; best = i; } } return best; };
const cable = (a, b, col, live, off) => {
const [ax, ay] = center(a), [bx, by] = center(b);
const pts = [[ax + off, ay], [bx + off, ay], [bx + off, by]];
X.strokeStyle = "#07050c"; X.lineWidth = 3; X.beginPath(); X.moveTo(pts[0][0], pts[0][1]); X.lineTo(pts[1][0], pts[1][1]); X.lineTo(pts[2][0], pts[2][1]); X.stroke();
X.strokeStyle = col; X.lineWidth = 1; X.setLineDash(live ? [3, 3] : []); X.lineDashOffset = live ? -t * 14 : 0; X.stroke(); X.setLineDash([]);
};
const fabric = [];
for (const r of GRID.items.filter((i) => isRackK(i.k))) {
const st = c.st[r.id] || {};
// InfiniBand / NVLink run overhead in a cable tray (drawn above the hardware below); plain Ethernet on the floor
const fab = nearest(r, ["nvl", "ib"]);
const sw = fab || nearest(r, ["switch"], 4);
if (fab) fabric.push([r, fab, fab.k === "nvl" ? "#76ff3a" : "#c77dff", st.on]);
else if (sw) cable(r, sw, "#22e8ff", st.on, -3);
const pw = nearest(r, ["mains", "tap", "gen", "solar", "battery", "reactor"]);
if (pw) cable(r, pw, "#ffd23f", c.pf > 0 && !r.dead, 3);
}
// range preview for the palette item under the cursor
const hv = GS.hover;
if (hv && GS.sel) {
const dd = ECON.grid[GS.sel];
const free = !gItemAt(hv[0], hv[1]);
X.fillStyle = free ? "rgba(46,230,255,.25)" : "rgba(255,59,92,.35)";
X.fillRect(PADX + hv[0] * CW, TOPY + hv[1] * CD, CW - 1, CD - 1);
if (dd.range) { X.strokeStyle = "#22e8ff"; X.setLineDash([2, 2]); X.strokeRect(PADX + (hv[0] - dd.range) * CW + 0.5, TOPY + (hv[1] - dd.range) * CD + 0.5, (dd.range * 2 + 1) * CW - 1, (dd.range * 2 + 1) * CD - 1); X.setLineDash([]); }
}
// items, back row first
const items = [...GRID.items].sort((u, v) => u.y - v.y || u.x - v.x);
// soft contact shadows so the hardware sits on the floor
for (const it of items) { const sx = PADX + it.x * CW + CW / 2, sy = TOPY + it.y * CD + CD - 3, g = X.createRadialGradient(sx, sy, 1, sx, sy, CW * 0.55); g.addColorStop(0, "rgba(0,0,0,.55)"); g.addColorStop(1, "rgba(0,0,0,0)"); X.fillStyle = g; X.fillRect(sx - CW * 0.6, sy - CD * 0.35, CW * 1.2, CD * 0.7); }
for (const it of items) gDrawItem(it, t, c);
// overhead fabric: thick glowing cables arcing from each server's top to its switch, with traffic pulses when live
for (const [a, b, col, live] of fabric) {
const [ax, ay] = center(a), [bx, by] = center(b), ty = Math.min(ay, by) - 22 - Math.abs(ax - bx) * 0.08;
const ax2 = ax - 2, ay2 = ay - 16, bx2 = bx + 2, by2 = by - 12;
X.lineCap = "round";
X.strokeStyle = "#07050c"; X.lineWidth = 4.5; X.beginPath(); X.moveTo(ax2, ay2); X.quadraticCurveTo((ax2 + bx2) / 2, ty, bx2, by2); X.stroke();
X.save(); X.shadowColor = col; X.shadowBlur = live ? 6 : 2;
X.strokeStyle = live ? col : shade(col, 0.5); X.lineWidth = 2.2; X.stroke(); X.restore();
if (live) { X.strokeStyle = "#ffffff"; X.lineWidth = 1.2; X.setLineDash([2, 9]); X.lineDashOffset = -t * 30; X.stroke(); X.setLineDash([]); }
X.fillStyle = col; X.fillRect(ax2 - 1.5, ay2 - 1.5, 3, 3); X.fillRect(bx2 - 1.5, by2 - 1.5, 3, 3);
X.lineCap = "butt";
}
// out-of-reach coolers and switches show their reach, so you can see the gap
for (const sv of gStray()) { X.strokeStyle = Math.sin(t * 5) > 0 ? "#ff3b5c" : "#7a1a2c"; X.setLineDash([2, 2]); X.strokeRect(PADX + (sv.x - sv.range) * CW + 0.5, TOPY + (sv.y - sv.range) * CD + 0.5, (sv.range * 2 + 1) * CW - 1, (sv.range * 2 + 1) * CD - 1); X.setLineDash([]); }
if (hv && GS.sel && !gItemAt(hv[0], hv[1])) { X.globalAlpha = 0.5 + Math.sin(t * 8) * 0.15; gDrawItem({ k: GS.sel, x: hv[0], y: hv[1], id: -1 }, t, c); X.globalAlpha = 1; }
if (GS.item != null) { const it = GRID.items.find((i) => i.id === GS.item); if (it) { X.strokeStyle = "#ff2ec4"; X.lineWidth = 1; X.strokeRect(PADX + it.x * CW + 0.5, TOPY + it.y * CD + 0.5, CW - 2, CD - 2); } }
// puffs and sparks
for (let i = GPUFF.length - 1; i >= 0; i--) { const p = GPUFF[i]; p.life -= 1 / 60; p.x += p.vx; p.y += p.vy; if (p.life <= 0) { GPUFF.splice(i, 1); continue; } X.fillStyle = p.col; X.globalAlpha = Math.min(1, p.life * 2); X.fillRect(Math.round(p.x), Math.round(p.y), p.s, p.s); X.globalAlpha = 1; }
// lighting: a warm cone and pool from the bulb, pink spill from the sign,
// cool glow off running racks, and a vignette (the HD-2D treatment, in 2D)
X.save();
X.globalCompositeOperation = "lighter";
const bx = d.cw / 2 + 10, on = c.flops > 0;
let g = X.createLinearGradient(0, 22, 0, d.ch);
g.addColorStop(0, on ? "rgba(255,230,170,.16)" : "rgba(255,220,140,.1)"); g.addColorStop(1, "rgba(255,220,140,0)");
X.fillStyle = g; X.beginPath(); X.moveTo(bx - 2, 22); X.lineTo(bx + 4, 22); X.lineTo(bx + d.cw * 0.32, d.ch); X.lineTo(bx - d.cw * 0.32, d.ch); X.closePath(); X.fill();
g = X.createRadialGradient(bx, TOPY + d.h * CD * 0.45, 4, bx, TOPY + d.h * CD * 0.45, d.cw * 0.4);
g.addColorStop(0, "rgba(255,220,150,.13)"); g.addColorStop(1, "rgba(255,220,150,0)"); X.fillStyle = g; X.fillRect(0, 0, d.cw, d.ch);
if (flick) { g = X.createRadialGradient(PADX + 30, 10, 2, PADX + 30, 10, 60); g.addColorStop(0, "rgba(255,46,196,.22)"); g.addColorStop(1, "rgba(255,46,196,0)"); X.fillStyle = g; X.fillRect(0, 0, d.cw, TOPY + 30); }
for (const it of items) { if (!isRackK(it.k) || !(c.st[it.id] && c.st[it.id].on)) continue; const rx = PADX + it.x * CW + CW / 2, ry = TOPY + it.y * CD + CD / 2; g = X.createRadialGradient(rx, ry, 1, rx, ry, CW * 1.1); g.addColorStop(0, "rgba(34,232,255,.12)"); g.addColorStop(1, "rgba(34,232,255,0)"); X.fillStyle = g; X.fillRect(rx - CW * 1.2, ry - CW * 1.2, CW * 2.4, CW * 2.4); }
X.restore();
g = X.createRadialGradient(d.cw / 2, d.ch / 2, Math.min(d.cw, d.ch) * 0.35, d.cw / 2, d.ch / 2, Math.max(d.cw, d.ch) * 0.75);
g.addColorStop(0, "rgba(6,3,12,0)"); g.addColorStop(1, "rgba(6,3,12,.55)"); X.fillStyle = g; X.fillRect(0, 0, d.cw, d.ch);
// HTML callouts above racks
gLabels(c);
}
function gPuff(x, y, col, n, up) { for (let i = 0; i < (n || 1); i++) GPUFF.push({ x, y, vx: (Math.random() - 0.5) * 0.5, vy: -(up || 0.3) - Math.random() * 0.3, life: 0.6 + Math.random() * 0.6, col, s: Math.random() < 0.5 ? 1 : 2 }); if (GPUFF.length > 200) GPUFF.splice(0, GPUFF.length - 200); }
function gDrawItem(it, t, c) {
const X = gctx;
const x0 = PADX + it.x * CW, y1 = TOPY + (it.y + 1) * CD - 2;
const st = c.st[it.id] || {};
const pf = c.pf;
const night = c.night;
switch (it.k) {
case "rack": {
const x = gBox(x0, y1, 18, 30, it.dead ? "#14121a" : "#1c1828", "#34304a");
gRect(x + 1, y1 - 29, 16, 1, "#4a4466");
for (let r = 0; r < 6; r++) {
const yy = y1 - 27 + r * 4;
gRect(x + 2, yy, 14, 3, "#0d0b14");
for (let l = 0; l < 3; l++) {
const ph = Math.sin(t * (6 + ((it.id * 7 + r * 3 + l) % 9)) + r + l * 2);
let col = "#202020";
if (it.dead) col = "#200";
else if (st.on) col = st.iss && st.iss.includes("HOT") ? (ph > 0 ? "#ffb020" : "#5a3a00") : ph > -0.2 ? "#3dff8a" : "#0a3a1a";
else if (st.iss && st.iss.length) col = Math.sin(t * 5) > 0 && l === 0 ? "#ff3b3b" : "#2a0a0a";
gRect(x + 3 + l * 3, yy + 1, 2, 1, col);
}
gRect(x + 13, yy + 1, 2, 1, it.id < 0 ? "#333" : "#22e8ff");
}
if (st.on) { const k = Math.min(1, st.f / Math.max(1, it.flops)); gRect(x + 2, y1 - 3, 14 * k, 1, "#22e8ff"); }
if (it.dead && Math.random() < 0.15) gPuff(x + 9, y1 - 32, "#555", 1, 0.4);
if (st.iss && st.iss.includes("HOT") && Math.random() < 0.25) gPuff(x + 4 + Math.random() * 10, y1 - 32, "#ff7a1a", 1, 0.5);
break;
}
case "fan": case "ac": {
const ac = it.k === "ac";
const x = gBox(x0, y1, ac ? 20 : 16, ac ? 15 : 16, ac ? "#c8c4d0" : "#3a3a5a", ac ? "#e8e4f0" : "#4a4a6a");
const cx = x + (ac ? 14 : 8), cy = y1 - (ac ? 8 : 8), R = ac ? 4 : 6;
X.fillStyle = "#07050c"; X.beginPath(); X.arc(cx, cy, R, 0, 7); X.fill();
const sp = t * (pf > 0 ? 14 : 0.5);
X.strokeStyle = ac ? "#8a8a96" : "#9ff3ff"; X.lineWidth = 1;
for (let i = 0; i < 3; i++) { const a = sp + (i * Math.PI * 2) / 3; X.beginPath(); X.moveTo(cx, cy); X.lineTo(cx + Math.cos(a) * (R - 1), cy + Math.sin(a) * (R - 1)); X.stroke(); }
if (ac) { for (let i = 0; i < 4; i++) gRect(x + 2, y1 - 13 + i * 3, 7, 1, "#8a8a96"); gRect(x + 2, y1 - 2, 3, 1, pf > 0 ? "#3dff8a" : "#600"); }
if (pf > 0 && Math.random() < 0.08) gPuff(cx, cy - R, "#9ff3ff", 1, 0.2);
break;
}
case "loop": {
const x = gBox(x0, y1, 18, 16, "#1a2a3a", "#2a3a4e");
for (let i = 0; i < 5; i++) gRect(x + 2 + i * 3, y1 - 14, 2, 12, "#2ee6ff");
const by = ((t * 20 + it.x * 5) % 12);
gRect(x + 5, y1 - 3 - by, 1, 1, "#fff"); gRect(x + 11, y1 - 3 - ((by + 6) % 12), 1, 1, "#fff");
break;
}
case "tap": {
const x = gBox(x0, y1, 12, 18, "#4a4a52", "#5e5e68");
X.fillStyle = "#ffd23f"; X.beginPath(); X.moveTo(x + 7, y1 - 15); X.lineTo(x + 3, y1 - 8); X.lineTo(x + 6, y1 - 8); X.lineTo(x + 4, y1 - 3); X.lineTo(x + 9, y1 - 10); X.lineTo(x + 6, y1 - 10); X.closePath(); X.fill();
gRect(x + 5, 0, 1, y1 - 24, "#2a2a30");
if (Math.random() < 0.06) gPuff(x + 6, y1 - 24, "#ffe36e", 3, 0.6);
break;
}
case "gen": {
const sh = pf > 0 || c.supply ? (Math.random() < 0.5 ? 1 : 0) : 0;
const x = gBox(x0 + sh, y1, 20, 16, "#d8a020", "#f0c040");
gRect(x + 2, y1 - 13, 7, 8, "#3a2a10"); gRect(x + 12, y1 - 12, 6, 2, "#07050c"); gRect(x + 12, y1 - 8, 6, 2, "#07050c");
gRect(x + 15, y1 - 24, 2, 3, "#333");
if (Math.random() < 0.3) gPuff(x + 16, y1 - 25, "#777", 1, 0.5);
break;
}
case "solar": {
gRect(x0 + 2, y1 - 3, 20, 3, "#07050c");
X.fillStyle = "#07050c"; X.beginPath(); X.moveTo(x0 + 1, y1 - 2); X.lineTo(x0 + 5, y1 - 15); X.lineTo(x0 + 23, y1 - 15); X.lineTo(x0 + 22, y1 - 2); X.fill();
X.fillStyle = night ? "#142040" : "#2a5ad8"; X.beginPath(); X.moveTo(x0 + 3, y1 - 3); X.lineTo(x0 + 6, y1 - 14); X.lineTo(x0 + 22, y1 - 14); X.lineTo(x0 + 21, y1 - 3); X.fill();
for (let i = 1; i < 4; i++) gRect(x0 + 4 + i * 4, y1 - 13, 1, 10, night ? "#0a1020" : "#9ff3ff");
if (!night && Math.sin(t * 3 + it.x) > 0.95) gRect(x0 + 10, y1 - 12, 2, 2, "#fff");
break;
}
case "battery": {
const x = gBox(x0, y1, 16, 18, "#1e2a1e", "#2e3e2e");
const k = c.cap ? (c.bat / c.cap) : 0;
gRect(x + 3, y1 - 15, 10, 12, "#07050c");
gRect(x + 4, y1 - 4 - Math.round(10 * k), 8, Math.round(10 * k), k > 0.25 ? "#3dff8a" : "#ff3b3b");
gRect(x + 6, y1 - 18, 4, 2, "#888");
break;
}
case "switch": {
const x = gBox(x0, y1, 20, 7, "#1a1a2a", "#2a2a40");
for (let i = 0; i < 6; i++) gRect(x + 2 + i * 3, y1 - 4, 2, 1, Math.sin(t * 9 + i * 1.7 + it.x) > 0 && pf > 0 ? "#22e8ff" : "#0a2a3a");
gRect(x + 1, y1 - 7, 1, 1, pf > 0 ? "#3dff8a" : "#600");
break;
}
case "foam": {
const x = gBox(x0, y1, 18, 18, "#c0508a", "#e070a8");
for (let yy = 0; yy < 4; yy++) for (let xx = 0; xx < 4; xx++) gRect(x + 2 + xx * 4 + (yy % 2) * 2, y1 - 16 + yy * 4, 2, 2, "#8a2a5e");
break;
}
case "node": {
// a DGX-style box: gold bezel, eight GPU status lights, a front grille
const x = gBox(x0, y1, 22, 26, it.dead ? "#14121a" : "#22202c", "#4a4466");
gRect(x + 1, y1 - 25, 20, 2, "#b08a20");
for (let r = 0; r < 4; r++) for (let l = 0; l < 2; l++) {
const ph = Math.sin(t * (5 + ((it.id * 3 + r * 2 + l) % 7)) + r * 1.3 + l);
const col = it.dead ? "#200" : st.on ? (st.iss && st.iss.includes("HOT") ? (ph > 0 ? "#ffb020" : "#5a3a00") : ph > -0.3 ? "#76ff3a" : "#1a4a10") : st.iss && st.iss.length && l === 0 && Math.sin(t * 5) > 0 ? "#ff3b3b" : "#2a0a0a";
gRect(x + 3 + l * 9, y1 - 21 + r * 4, 7, 3, "#0d0b14");
gRect(x + 4 + l * 9, y1 - 20 + r * 4, 5, 1, col);
}
for (let i = 0; i < 9; i++) gRect(x + 2 + i * 2, y1 - 4, 1, 2, "#3a3650");
if (st.on && Math.random() < 0.12) gPuff(x + 11, y1 - 28, "#ffb070", 1, 0.5);
if (it.dead && Math.random() < 0.15) gPuff(x + 11, y1 - 28, "#555", 1, 0.4);
break;
}
case "ib": case "nvl": {
const nv = it.k === "nvl";
const x = gBox(x0, y1, 22, nv ? 10 : 8, nv ? "#101410" : "#1a1428", nv ? "#20301c" : "#2e2440");
for (let i = 0; i < 8; i++) gRect(x + 2 + i * 2.5, y1 - 5, 2, 1, Math.sin(t * (nv ? 14 : 10) + i * 1.3 + it.x) > -0.2 && pf > 0 ? (nv ? "#76ff3a" : "#b44dff") : "#1a1a1a");
gRect(x + 1, y1 - (nv ? 10 : 8), 1, 1, pf > 0 ? "#3dff8a" : "#600");
break;
}
case "crah": {
const x = gBox(x0, y1, 14, 28, "#d8dce4", "#f0f2f6");
for (let i = 0; i < 7; i++) gRect(x + 2, y1 - 25 + i * 3, 10, 1, "#7a8a9a");
gRect(x + 2, y1 - 4, 4, 1, pf > 0 ? "#22e8ff" : "#600");
if (pf > 0 && Math.random() < 0.18) gPuff(x + 7, y1 - 14, "#bff6ff", 1, 0.15);
break;
}
case "mains": {
const x = gBox(x0, y1, 20, 22, "#4a4e56", "#5e626a");
for (let i = 0; i < 5; i++) gRect(x + i * 4, y1 - 5, 2, 3, i % 2 ? "#07050c" : "#ffd23f");
X.fillStyle = "#ffd23f"; X.beginPath(); X.moveTo(x + 11, y1 - 19); X.lineTo(x + 7, y1 - 12); X.lineTo(x + 10, y1 - 12); X.lineTo(x + 8, y1 - 7); X.lineTo(x + 13, y1 - 14); X.lineTo(x + 10, y1 - 14); X.closePath(); X.fill();
gRect(x + 9, 0, 2, y1 - 28, "#2a2a30");
break;
}
default: gBox(x0, y1, 18, 20, "#3a3a3a", "#555");
}
}
const gLab = new Map();
function gLabels(c) {
const box = $("#w-g-labels");
const r = gcan.getBoundingClientRect(), sr = $("#w-g-stage").getBoundingClientRect();
const d = gDims();
const k = r.width / d.cw;
const seen = new Set();
for (const it of GRID.items) {
if (!isRackK(it.k)) continue;
seen.add(it.id);
let l = gLab.get(it.id);
if (!l) { l = el("div", "w-g-call"); box.appendChild(l); gLab.set(it.id, l); }
const st = c.st[it.id] || { iss: [] };
const html = it.dead ? "💀 FRIED" : st.iss.length ? st.iss.map((i) => ISS[i] || i).join(" ") : st.f >= 1000 ? `${(st.f / 1000).toFixed(1)}k TF` : `${st.f} TF`;
if (l.innerHTML !== html) l.innerHTML = html;
l.className = "w-g-call " + (it.dead || (st.iss.length && !st.on) ? "bad" : st.iss.length ? "warn" : "good");
l.style.left = (r.left - sr.left + (PADX + it.x * CW + CW / 2) * k) + "px";
l.style.top = (r.top - sr.top + (TOPY + (it.y + 1) * CD - 2 - 38) * k) + "px";
}
for (const [id, l] of gLab) if (!seen.has(id)) { l.remove(); gLab.delete(id); }
}
function onGrid(m) {
const prevOnline = GRID ? GRID.calc.online : 0;
GRID = m;
if (m.open) openGarage();
if (garageOpen) {
const d = gDims();
if (gcan.width !== d.cw || gcan.height !== d.ch) { gcan.width = d.cw; gcan.height = d.ch; gFit(); }
renderGarageUi();
if (m.calc.online > prevOnline && prevOnline >= 0) { snd.chime(); }
}
}

// ---------- boot ----------
// ---------- things: props, vehicles, piles, strangers (server spawned) ----------
const ARTS = {};
function artTex(kind) {
if (ARTS[kind]) return ARTS[kind];
const c = newCanvas(128, 128);
const x = c.getContext("2d");
const A = ART_DRAW[kind] || ART_DRAW.box;
A(x);
const t = nearestTex(c);
ARTS[kind] = t;
return t;
}
const ART_DRAW = {
box: (x) => inkPoly(x, [[34, 126], [34, 70], [94, 70], [94, 126]], "#5a4a3a", 4),
car: (x) => {
inkPoly(x, [[4, 112], [8, 88], [28, 84], [42, 62], [92, 60], [108, 82], [124, 88], [124, 112]], "#b8542c", 4);
inkPoly(x, [[48, 82], [52, 66], [88, 66], [98, 82]], "#22e8ff", 3);
inkLine(x, [[70, 66], [70, 82]], 3, "#111");
for (const wx of [30, 100]) { x.fillStyle = "#111"; x.beginPath(); x.arc(wx, 112, 13, 0, 7); x.fill(); x.fillStyle = "#8a8a96"; x.beginPath(); x.arc(wx, 112, 5, 0, 7); x.fill(); }
x.fillStyle = "#ffd23f"; x.fillRect(116, 92, 7, 6);
x.fillStyle = "#ff3b3b"; x.fillRect(6, 92, 5, 6);
x.fillStyle = "#2a1a10"; x.fillRect(20, 96, 20, 3); x.fillRect(80, 100, 16, 3);
x.fillStyle = "#ff2ec4"; x.font = "bold 10px monospace"; x.fillText("HERALD FM", 46, 96);
},
hoverbike: (x) => {
inkPoly(x, [[10, 96], [30, 74], [96, 72], [120, 86], [110, 100], [20, 104]], "#3a3a5a", 4);
inkPoly(x, [[40, 74], [52, 58], [80, 58], [86, 72]], "#ff2ec4", 3);
inkLine(x, [[96, 72], [108, 50]], 4, "#222");
glowLine(x, [[20, 112], [108, 112]], 5, "#22e8ff");
x.fillStyle = "rgba(34,232,255,.35)"; x.fillRect(20, 112, 90, 12);
},
couch: (x) => {
inkPoly(x, [[10, 120], [10, 70], [118, 70], [118, 120]], "#6a2a5a", 4);
inkPoly(x, [[4, 120], [4, 86], [22, 86], [22, 120]], "#7a3a6a", 3);
inkPoly(x, [[106, 120], [106, 86], [124, 86], [124, 120]], "#7a3a6a", 3);
inkPoly(x, [[22, 104], [106, 104], [106, 92], [22, 92]], "#8a4a7a", 3);
x.fillStyle = "#3a1030"; x.fillRect(40, 76, 10, 8); x.fillRect(80, 98, 14, 4);
},
statue: (x) => {
inkPoly(x, [[30, 126], [30, 104], [98, 104], [98, 126]], "#8a8aa0", 4);
inkPoly(x, [[50, 104], [46, 60], [60, 40], [72, 40], [84, 60], [78, 104]], "#b0b0c0", 4);
x.fillStyle = "#b0b0c0"; x.beginPath(); x.arc(66, 30, 14, 0, 7); x.fill(); x.strokeStyle = "#111"; x.lineWidth = 4; x.stroke();
inkLine(x, [[60, 32], [64, 32]], 2, "#111"); inkLine(x, [[60, 38], [74, 36]], 2, "#111");
inkLine(x, [[84, 60], [106, 40]], 6, "#b0b0c0");
x.fillStyle = "#111"; x.font = "bold 9px monospace"; x.fillText("YOU (BAD)", 38, 118);
},
piano: (x) => {
inkPoly(x, [[10, 124], [10, 50], [118, 50], [118, 124]], "#2a1a14", 4);
inkPoly(x, [[14, 84], [114, 84], [114, 98], [14, 98]], "#f0e8d8", 3);
x.fillStyle = "#111"; for (let i = 20; i < 112; i += 9) x.fillRect(i, 84, 4, 8);
glowLine(x, [[20, 60], [40, 56], [60, 62]], 2, "#ffd23f");
},
cake: (x) => {
inkPoly(x, [[24, 120], [24, 70], [104, 70], [104, 120]], "#ff7ab6", 4);
inkPoly(x, [[34, 70], [34, 46], [94, 46], [94, 70]], "#ffd0e6", 4);
for (const cx of [48, 64, 80]) { inkLine(x, [[cx, 46], [cx, 30]], 3, "#22e8ff"); glowLine(x, [[cx, 24], [cx, 28]], 4, "#ffd23f"); }
x.fillStyle = "#a6ff2e"; x.fillRect(30, 90, 68, 4);
},
rubberduck: (x) => {
x.fillStyle = "#ffd23f"; x.strokeStyle = "#111"; x.lineWidth = 5;
x.beginPath(); x.ellipse(60, 96, 48, 26, 0, 0, 7); x.fill(); x.stroke();
x.beginPath(); x.arc(84, 52, 22, 0, 7); x.fill(); x.stroke();
inkPoly(x, [[100, 54], [124, 58], [102, 64]], "#ff8a1a", 3);
x.fillStyle = "#111"; x.beginPath(); x.arc(90, 46, 4, 0, 7); x.fill();
},
dumpsterfire: (x) => {
inkPoly(x, [[10, 126], [14, 74], [114, 74], [118, 126]], "#1f4a3a", 4);
for (let i = 0; i < 7; i++) { const fx = 22 + i * 14, fh = 30 + (i % 3) * 14; inkPoly(x, [[fx - 8, 76], [fx, 76 - fh], [fx + 8, 76]], i % 2 ? "#ff8a1a" : "#ffd23f", 2); }
},
neon: (x) => {
inkLine(x, [[64, 128], [64, 70]], 5, "#2a2d3a");
inkPoly(x, [[8, 72], [120, 72], [120, 28], [8, 28]], "#14101f", 4);
x.shadowColor = "#ff2ec4"; x.shadowBlur = 8; x.fillStyle = "#ffb0ee"; x.font = "900 22px Impact, sans-serif"; x.textAlign = "center"; x.fillText("UR NAME", 64, 58); x.shadowBlur = 0;
},
vending: (x) => {
inkPoly(x, [[28, 126], [28, 14], [100, 14], [100, 126]], "#3a1a5a", 4);
inkPoly(x, [[36, 22], [78, 22], [78, 92], [36, 92]], "#0a0618", 3);
for (let r = 0; r < 4; r++) for (let k = 0; k < 3; k++) { x.fillStyle = ["#ff2ec4", "#22e8ff", "#a6ff2e", "#ffd23f"][(r + k) % 4]; x.fillRect(40 + k * 13, 28 + r * 16, 9, 10); }
glowLine(x, [[84, 30], [94, 30]], 3, "#22e8ff");
x.fillStyle = "#ffd23f"; x.font = "bold 9px monospace"; x.fillText("ORACLE", 38, 108);
},
chest: (x) => {
inkPoly(x, [[22, 120], [22, 72], [106, 72], [106, 120]], "#7a4a20", 4);
inkPoly(x, [[18, 76], [22, 54], [106, 54], [110, 76]], "#9a5a28", 4);
inkLine(x, [[22, 88], [106, 88]], 4, "#ffd23f");
inkPoly(x, [[58, 82], [70, 82], [70, 98], [58, 98]], "#ffd23f", 3);
glowLine(x, [[40, 48], [46, 40]], 3, "#ffd23f"); glowLine(x, [[84, 46], [90, 38]], 3, "#ffd23f");
},
pile: (x) => {
const cols = ["#8a6a4a", "#4a8a6a", "#6a4a8a", "#aa8a2a", "#5a5a6a"];
for (let i = 0; i < 14; i++) { const cx = 20 + ((i * 37) % 88), cy = 92 + ((i * 13) % 30); inkPoly(x, [[cx - 12, cy + 12], [cx - 8, cy - 8], [cx + 10, cy - 10], [cx + 12, cy + 12]], cols[i % 5], 3); }
glowLine(x, [[60, 70], [66, 64]], 3, "#ffd23f");
},
wreck: (x) => {
ART_DRAW.car(x);
x.fillStyle = "rgba(20,10,10,.55)"; x.fillRect(0, 50, 128, 78);
for (let i = 0; i < 4; i++) inkPoly(x, [[30 + i * 20, 70], [38 + i * 20, 36 - (i % 2) * 14], [46 + i * 20, 70]], i % 2 ? "#ff8a1a" : "#ffd23f", 2);
},
shrine: (x) => {
inkPoly(x, [[20, 126], [20, 110], [108, 110], [108, 126]], "#3a3a48", 4);
inkPoly(x, [[30, 110], [30, 40], [98, 40], [98, 110]], "#262636", 4);
inkPoly(x, [[22, 44], [64, 10], [106, 44]], "#4a2a5a", 4);
x.fillStyle = "#a6ff2e"; x.font = "bold 10px monospace"; x.fillText("API v1", 44, 70); x.fillText("R.I.P.", 46, 84);
for (const cx of [38, 90]) { inkLine(x, [[cx, 110], [cx, 96]], 4, "#eee"); glowLine(x, [[cx, 90], [cx, 94]], 4, "#ffd23f"); }
},
ladder: (x) => {
inkLine(x, [[40, 128], [44, 0]], 5, "#5a5a6a");
inkLine(x, [[88, 128], [84, 0]], 5, "#5a5a6a");
for (let y = 10; y < 128; y += 16) inkLine(x, [[42, y], [86, y]], 4, "#6a6a7a");
glowLine(x, [[30, 8], [98, 8]], 3, "#22e8ff");
},
stash: (x) => {
inkPoly(x, [[30, 126], [30, 86], [98, 86], [98, 126]], "#6a3a2a", 4);
for (let y = 94; y < 126; y += 10) inkLine(x, [[30, y], [98, y]], 2, "#3a1a10");
glowLine(x, [[56, 104], [72, 104]], 3, "#ffd23f");
},
board: (x) => {
inkLine(x, [[30, 128], [30, 40]], 5, "#3a2a20"); inkLine(x, [[98, 128], [98, 40]], 5, "#3a2a20");
inkPoly(x, [[16, 96], [112, 96], [112, 30], [16, 30]], "#5a4030", 4);
const notes = [["#fff3b0", 22, 36], ["#b0f0ff", 56, 40], ["#ffc0e0", 84, 34], ["#d0ffb0", 34, 66], ["#fff3b0", 70, 64]];
for (const [c, nx, ny] of notes) { inkPoly(x, [[nx, ny], [nx + 22, ny], [nx + 22, ny + 24], [nx, ny + 24]], c, 2); x.fillStyle = "#333"; x.fillRect(nx + 4, ny + 8, 14, 2); x.fillRect(nx + 4, ny + 14, 10, 2); }
x.fillStyle = "#ffd23f"; x.font = "bold 11px monospace"; x.fillText("JOBS", 48, 26);
},
candles: (x) => {
inkPoly(x, [[22, 126], [22, 96], [106, 96], [106, 126]], "#2a2a34", 4);
for (let i = 30; i < 100; i += 10) inkLine(x, [[i, 100], [i, 122]], 2, "#16161e");
for (const [cx, h] of [[28, 22], [44, 30], [58, 18], [72, 34], [86, 24], [100, 16], [36, 12], [80, 12]]) { inkPoly(x, [[cx - 4, 96], [cx - 4, 96 - h], [cx + 4, 96 - h], [cx + 4, 96]], "#f1ead2", 2); glowLine(x, [[cx, 90 - h], [cx, 84 - h]], 4, "#ffb347"); }
x.fillStyle = "#fff8d0"; x.fillRect(52, 104, 24, 14); x.fillStyle = "#333"; x.fillRect(55, 108, 18, 2); x.fillRect(55, 112, 12, 2);
},
payphone: (x) => {
inkLine(x, [[64, 128], [64, 70]], 7, "#3a3a46");
inkPoly(x, [[36, 72], [36, 10], [92, 10], [92, 72]], "#c9a227", 4);
inkPoly(x, [[44, 64], [44, 30], [84, 30], [84, 64]], "#1b1b24", 3);
for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { x.fillStyle = "#9a9aa8"; x.fillRect(52 + c * 9, 36 + r * 8, 6, 5); }
inkPoly(x, [[40, 26], [40, 14], [54, 14], [54, 26]], "#111", 2);
glowLine(x, [[38, 6], [90, 6]], 3, "#ffd23f");
x.fillStyle = "#111"; x.font = "bold 9px monospace"; x.fillText("PHONE", 50, 22);
},
ghost: (x) => {
const g = x.createRadialGradient(64, 54, 4, 64, 64, 60); g.addColorStop(0, "rgba(190,255,235,0.9)"); g.addColorStop(1, "rgba(190,255,235,0)");
x.fillStyle = g; x.fillRect(0, 0, 128, 128);
x.fillStyle = "rgba(220,255,245,0.85)";
x.beginPath(); x.arc(64, 30, 13, 0, Math.PI * 2); x.fill();
x.beginPath(); x.moveTo(44, 48); x.quadraticCurveTo(64, 38, 84, 48); x.lineTo(90, 116); for (let i = 0; i < 6; i++) x.lineTo(90 - i * 8 - 4, i % 2 ? 118 : 106); x.lineTo(38, 116); x.closePath(); x.fill();
x.fillStyle = "#0a2a24"; x.fillRect(57, 27, 4, 5); x.fillRect(67, 27, 4, 5);
x.fillStyle = "rgba(10,42,36,0.8)"; x.font = "bold 8px monospace"; x.fillText("> HELLO", 46, 76);
},
vent: (x) => {
inkPoly(x, [[30, 126], [34, 106], [94, 106], [98, 126]], "#4a4a58", 4);
for (let i = 40; i < 92; i += 10) inkLine(x, [[i, 108], [i, 124]], 2, "#222");
},
// the warehouse gate: a keypad post and a lit lot sign by the loading dock
whdoor: (x) => {
inkPoly(x, [[58, 127], [58, 40], [70, 40], [70, 127]], "#3a3e46", 3);
inkPoly(x, [[14, 70], [14, 14], [114, 14], [114, 70]], "#14101c", 4);
x.save(); x.shadowColor = "#22e8ff"; x.shadowBlur = 8; x.fillStyle = "#22e8ff"; x.font = "900 26px Impact, sans-serif"; x.fillText("LOT 9", 30, 46); x.restore();
x.fillStyle = "#ffd23f"; x.font = "bold 10px monospace"; x.fillText("CASH · NO Q'S", 24, 62);
for (let k = 0; k < 8; k++) { x.fillStyle = k % 2 ? "#ffd23f" : "#07050c"; x.fillRect(14 + k * 12.5, 70, 12.5, 5); }
inkPoly(x, [[74, 104], [74, 84], [90, 84], [90, 104]], "#2a2a36", 3);
glowLine(x, [[78, 90], [86, 90]], 2, "#3dff8a");
},
// Octane: your garage door, scavenge piles, dead drops, crashed drones
garage: (x) => {
inkPoly(x, [[6, 127], [6, 34], [122, 34], [122, 127]], "#3a3446", 4);
for (let y = 42; y < 124; y += 9) { inkLine(x, [[12, y], [116, y]], 2, "#24202e"); x.fillStyle = "#4a4458"; x.fillRect(12, y + 2, 104, 4); }
x.fillStyle = "#07050c"; x.fillRect(12, 112, 104, 15);
x.fillStyle = "rgba(61,255,138,.45)"; x.fillRect(14, 116, 100, 6);
inkPoly(x, [[18, 30], [110, 30], [110, 8], [18, 8]], "#120c24", 3);
x.save(); x.shadowColor = "#ff2ec4"; x.shadowBlur = 8; x.fillStyle = "#ff2ec4"; x.font = "bold 17px monospace"; x.fillText("GARAGE", 33, 26); x.restore();
glowLine(x, [[60, 112], [68, 112]], 3, "#3dff8a");
},
"scav-ewaste": (x) => {
inkPoly(x, [[6, 127], [18, 96], [44, 84], [80, 88], [110, 100], [124, 127]], "#3a3a44", 4);
inkPoly(x, [[24, 104], [24, 70], [64, 70], [64, 104]], "#202028", 3); x.fillStyle = "#1a4a5a"; x.fillRect(28, 74, 32, 22); x.fillStyle = "#22e8ff"; x.fillRect(30, 82, 10, 2);
inkPoly(x, [[66, 110], [72, 90], [112, 96], [106, 116]], "#8a8a96", 3);
for (let i = 0; i < 5; i++) { x.fillStyle = "#2a2a30"; x.fillRect(76 + i * 6, 98 + i, 4, 3); }
inkLine(x, [[14, 120], [40, 108], [52, 122], [90, 112]], 3, "#ff2ec4"); inkLine(x, [[30, 126], [70, 118]], 3, "#ffd23f");
glowLine(x, [[48, 90], [52, 90]], 3, "#3dff8a");
},
"scav-grave": (x) => {
inkPoly(x, [[10, 127], [30, 108], [98, 108], [118, 127]], "#4a3a2a", 4);
inkPoly(x, [[38, 110], [38, 40], [48, 30], [80, 30], [90, 40], [90, 110]], "#3a4a5a", 4);
x.fillStyle = "#a6ff2e"; x.font = "bold 12px monospace"; x.fillText("RIP", 52, 56); x.fillText("v1.0", 50, 74);
glowLine(x, [[44, 86], [84, 86]], 2, "#a6ff2e");
inkLine(x, [[100, 126], [112, 70]], 4, "#8a6a4a"); inkPoly(x, [[106, 70], [118, 66], [120, 76], [110, 80]], "#9a9aa6", 2);
},
"scav-drone": (x) => {
inkPoly(x, [[8, 127], [24, 112], [104, 110], [122, 127]], "#2a2a30", 4);
inkPoly(x, [[28, 116], [36, 86], [92, 82], [100, 112]], "#4a4a5e", 4);
inkLine(x, [[30, 92], [8, 74]], 4, "#3a3a44"); inkLine(x, [[96, 88], [122, 70]], 4, "#3a3a44");
inkPoly(x, [[0, 72], [18, 70], [18, 76], [0, 78]], "#22222a", 2); inkPoly(x, [[112, 66], [128, 64], [128, 72], [112, 74]], "#22222a", 2);
x.fillStyle = "#ff3b3b"; x.fillRect(56, 80, 8, 6); x.fillStyle = "#22e8ff"; x.fillRect(66, 80, 8, 6);
x.fillStyle = "#101018"; x.fillRect(46, 94, 36, 12); x.fillStyle = "#3dff8a"; x.font = "bold 8px monospace"; x.fillText("FEEDBACK?", 47, 103);
glowLine(x, [[40, 70], [44, 62], [38, 58]], 2, "#ffe36e");
},
"scav-scrap": (x) => {
inkPoly(x, [[16, 127], [28, 20], [94, 14], [104, 124]], "#22202c", 4);
for (let i = 0; i < 9; i++) { const y = 30 + i * 10; inkLine(x, [[34, y], [94, y - 3]], 2, "#0d0b14"); x.fillStyle = i % 3 ? "#3dff8a" : "#ff3b3b"; x.fillRect(40, y - 6, 4, 2); x.fillStyle = "#22e8ff"; x.fillRect(84, y - 8, 4, 2); }
inkLine(x, [[20, 110], [4, 126]], 3, "#ff2ec4"); inkLine(x, [[100, 60], [124, 120]], 3, "#ffd23f");
},
drop: (x) => {
inkPoly(x, [[34, 127], [34, 66], [94, 66], [94, 127]], "#2a4a6a", 4);
inkPoly(x, [[30, 66], [38, 52], [90, 52], [98, 66]], "#3a5a7a", 3);
x.fillStyle = "#07050c"; x.fillRect(44, 74, 40, 6);
inkLine(x, [[44, 92], [84, 118]], 5, "#ff2ec4"); inkLine(x, [[84, 92], [44, 118]], 5, "#ff2ec4");
},
dronewreck: (x) => { ART_DRAW["scav-drone"](x); glowLine(x, [[60, 60], [66, 50], [60, 44]], 3, "#ff7a1a"); },
// cop-chase hiding spots
dumpster: (x) => {
inkPoly(x, [[10, 124], [14, 70], [114, 70], [118, 124]], "#2a5a44", 4);
inkPoly(x, [[10, 124], [14, 70], [30, 70], [26, 124]], "#1c4030", 0);
inkPoly(x, [[6, 72], [10, 56], [118, 60], [122, 74]], "#3a7a5a", 4);
inkLine(x, [[22, 84], [22, 116]], 3, "#173528"); inkLine(x, [[64, 84], [64, 116]], 3, "#173528"); inkLine(x, [[104, 84], [104, 116]], 3, "#173528");
x.fillStyle = "#ffd23f"; x.fillRect(70, 90, 26, 12); x.fillStyle = "#111"; x.font = "bold 7px monospace"; x.fillText("NO HUMANS", 70, 99);
glowLine(x, [[30, 100], [44, 92], [52, 104]], 3, "#ff2ec4");
x.fillStyle = "#0a0a10"; x.beginPath(); x.arc(24, 124, 6, 0, 7); x.arc(104, 124, 6, 0, 7); x.fill();
},
culvert: (x) => {
inkPoly(x, [[4, 126], [4, 58], [124, 58], [124, 126]], "#5a5a66", 4);
x.fillStyle = "#4a4a56"; for (let i = 0; i < 4; i++) x.fillRect(4, 66 + i * 15, 120, 2);
x.fillStyle = "#07060c"; x.strokeStyle = "#111"; x.lineWidth = 5; x.beginPath(); x.ellipse(64, 100, 40, 30, 0, Math.PI, 0); x.lineTo(104, 126); x.lineTo(24, 126); x.closePath(); x.fill(); x.stroke();
for (let i = 0; i < 7; i++) inkLine(x, [[32 + i * 10, 74], [32 + i * 10, 126]], 3, "#3a3a44");
glowLine(x, [[40, 126], [88, 126]], 3, "#0fd9c8");
glowLine(x, [[96, 64], [110, 76]], 2, "#a6ff2e");
},
tarp: (x) => {
inkPoly(x, [[6, 126], [20, 80], [44, 70], [70, 74], [92, 66], [122, 82], [118, 126]], "#3a3a4e", 4);
inkPoly(x, [[2, 92], [36, 52], [96, 48], [126, 80], [110, 86], [80, 66], [40, 72], [14, 98]], "#3a6aa0", 4);
x.fillStyle = "#07060c"; x.beginPath(); x.moveTo(40, 126); x.lineTo(50, 92); x.lineTo(84, 88); x.lineTo(94, 126); x.closePath(); x.fill();
inkLine(x, [[30, 60], [28, 126]], 3, "#6a5a4a"); inkLine(x, [[100, 56], [104, 126]], 3, "#6a5a4a");
x.fillStyle = "#8a2a2a"; x.fillRect(10, 108, 22, 16); x.fillStyle = "#c8a030"; x.fillRect(98, 110, 18, 14);
glowLine(x, [[56, 104], [62, 100]], 2, "#ffd23f");
},
};
const THING_H = { dumpster: 1.9, culvert: 1.8, tarp: 2.1, garage: 3.2, whdoor: 2.4, "scav-ewaste": 1.7, "scav-grave": 1.9, "scav-drone": 1.7, "scav-scrap": 2.3, drop: 1.3, dronewreck: 1.8, car: 2.6, hoverbike: 2.2, couch: 1.6, statue: 2.4, piano: 1.8, cake: 1.2, rubberduck: 3.2, dumpsterfire: 1.8, neon: 2.4, vending: 2.2, chest: 1.1, pile: 1.2, wreck: 2.6, shrine: 2.4, ladder: 3.4, stash: 1.0, board: 2.0, vent: 1.0, candles: 1.0, payphone: 2.1 };
function artSprite(kind, h) {
const s = new THREE.Sprite(sharpen(new THREE.SpriteMaterial({ map: artTex(kind), alphaTest: 0.5 })));
s.center.set(0.5, 0.03);
s.scale.set(h, h, 1);
return s;
}
const things = new Map();
function addThingC(t) {
let e = things.get(t.id);
if (e) { scene.remove(e.obj); e.tag.remove(); const i = pickables.indexOf(e.pick); if (i >= 0) pickables.splice(i, 1); }
const g = new THREE.Group();
if (t.kind === "stranger") {
const sh = sheetFor("stranger", drawHuman, { coat: "#2a2a34", pants: "#16161e", trim: "#ffd23f", visor: "#ffd23f", hood: "#2a2a34", skin: "#c68a5e", run: true });
g.add(charGroup(sh, 2.0, 0.3));
} else g.add(artSprite(t.kind, THING_H[t.kind] || 1.6));
blobShadow(g, t.kind === "car" || t.kind === "wreck" ? 0.9 : 0.4);
const H = THING_H[t.kind] || 1.8;
const pb = new THREE.Mesh(new THREE.BoxGeometry(t.kind === "car" ? 1.8 : 1, H * 0.7, 1), new THREE.MeshBasicMaterial({ visible: false }));
pb.position.y = H * 0.35;
pb.userData = { kind: "thing", id: t.id, o: t };
g.add(pb);
pickables.push(pb);
g.position.set(t.x + 0.5, groundY(t.x, t.y), t.y + 0.5);
scene.add(g);
const tag = el("div", "w-tag thing", t.name + (t.kind === "pile" && t.n ? ` (${t.n})` : ""));
labels.appendChild(tag);
e = { t, obj: g, pick: pb, tag, born: performance.now() };
things.set(t.id, e);
if (performance.now() - bootT > 3000 && Math.hypot(t.x - cam.x, t.y - cam.z) < 25) { spawnSparks(new THREE.Vector3(t.x + 0.5, g.position.y + 0.8, t.y + 0.5), "#ffd23f", 18, 2); ringFx(g.position, "#ffd23f", 1.4, 400); snd.poof(); }
}
function delThingC(id) {
const e = things.get(id);
if (!e) return;
scene.remove(e.obj);
e.tag.remove();
const i = pickables.indexOf(e.pick);
if (i >= 0) pickables.splice(i, 1);
things.delete(id);
}
function stepThings(t) {
for (const e of things.values()) {
const age = (performance.now() - e.born) / 1000;
e.obj.scale.setScalar(age < 0.25 ? 0.3 + age * 2.8 : 1);
if (e.t.kind === "chest" || e.t.kind === "stranger") e.obj.children[0].position.y = Math.abs(Math.sin(t * 3)) * 0.08;
const far = Math.hypot(e.obj.position.x - cam.x, e.obj.position.z - cam.z) > 26;
if (far) e.tag.style.display = "none"; else place(e.tag, e.obj.position, (THING_H[e.t.kind] || 1.6) + 0.1);
}
}
// The car (or bike) under a driving player, and Herald buffs that change size.
function dressVehicle(e) {
const v = e.info.veh || "";
if (e.vehKind !== v) {
if (e.vehSpr) { e.obj.remove(e.vehSpr); e.vehSpr = null; }
e.vehKind = v;
if (v) {
e.vehSpr = artSprite(v, THING_H[v] || 2.4);
e.vehSpr.position.y = 0;
e.obj.add(e.vehSpr);
e.obj.userData.spr.position.z = 0.05;
}
e.obj.userData.spr.scale.setScalar(v ? 1.5 : e.obj.userData.h || 2);
e.obj.userData.spr.center.set(0.5, v ? -0.25 : 0.04);
}
const k = e.info.fx === "giant" ? 1.8 : e.info.fx === "tiny" ? 0.5 : 1;
e.obj.scale.setScalar(k);
}

// ---------- the objective: tracker, edge arrow, world beam and ring ----------
let trackId = store.get("herald-world-track") || "";
function objective() {
if (!hero) return null;
// in a pursuit the only objective is getting away: the best hide spot (one you're closer to than
// any ground pursuer), or the garage door. Tapping runs you there and climbs in.
if (chase && chase.hide === 1) return { x: null, text: `🫥 Hidden. Don't move: they give up in ${chase.lose || "a few "}s`, side: false };
if (chase && (!chase.hide || chase.hide === 2)) { const hs = chaseHideBest(); if (hs && chase.hide === 2) return { x: hs.x, y: hs.y, text: `🚨 They saw you climb in! Get out and run${hs.wp ? " (tap)" : `: ${hs.name}`}`, side: false, obj: hs.id || "", wpKey: hs.wp ? `${hs.x},${hs.y}` : "", chase: true }; if (hs && hs.wp) return { x: hs.x, y: hs.y, text: `🚨 ${"★".repeat(chase.tier)} Every hiding spot is watched. RUN: get behind a wall (tap)`, side: false, obj: "", wpKey: `${hs.x},${hs.y}`, chase: true }; if (hs) return { x: hs.x, y: hs.y, text: `🚨 ${"★".repeat(chase.tier)} ${chase.seen ? "Break line of sight" : "Stay out of sight"}: hide in ${hs.name}`, side: false, obj: hs.id, chase: true }; }
const side = (hero.side || []).filter((q) => q.mark);
const pick = side.find((q) => q.id === trackId);
if (pick) return { x: pick.mark[0], y: pick.mark[1], text: pick.title, side: true };
const b = bizOf();
if (b && ECON && b.tut < ECON.tutorial.length) {
const T = ECON.tutorial[b.tut];
const tg = T.target || "";
const me = players.get(myId);
let x = null, y = null, bid = "", oid = "";
if (tg.startsWith("npc:")) { const e = npcs.get(tg.slice(4)); if (e) { x = Math.floor(e.obj.position.x); y = Math.floor(e.obj.position.z); } }
else if (tg.startsWith("obj:")) { const o = MAP.objects.find((q) => q.id === tg.slice(4)); if (o) { x = o.x; y = o.y; oid = o.id; } }
else if (tg === "buyer" && me) {
let bd = 1e9;
for (const [id, w] of Object.entries(WANTS)) { const e = npcs.get(id); if (!e) continue; const have = b.stash[w[0]] && b.stash[w[0]].n > 0; const d = Math.hypot(e.obj.position.x - me.pos.x, e.obj.position.z - me.pos.z) + (have ? 0 : 1000); if (d < bd) { bd = d; bid = id; x = Math.floor(e.obj.position.x); y = Math.floor(e.obj.position.z); } }
}
// a run already going: say so (and how far along), not "train your first model" again
const tl = b.lab, tm = tl && tl.cur && /train/i.test(T.goal) && ECON.lab ? ECON.lab.models.find((q) => q.id === tl.cur) : null;
const tx = tm ? (tl.spike ? "⚠ Loss spike! Tap to roll back" : tl.call ? `⚖️ ${tl.call.title}: your call (tap)` : `Training ${tm.name}: ${Math.round((tl.frac || 0) * 100)}% (watch the loss on your phone)`) : T.goal;
return { x, y, text: `${b.tut + 1}/${ECON.tutorial.length}: ${tx}`, side: false, npc: tg.startsWith("npc:") ? tg.slice(4) : bid, obj: oid, phone: !tg && /Phone/.test(T.goal) ? "ai" : "", sub: /contract/i.test(T.goal) ? "jobs" : /train/i.test(T.goal) ? "lab" : "" };
}
// After the tutorial the AI is the main goal, so the Lab outranks side errands (tap an order in
// the phone to track it instead). Errands still show when the Lab has nothing to say.
const lab = b && b.lab, LM = ECON && ECON.lab && ECON.lab.models;
if (lab && lab.deliver) { const D = lab.deliver, left = Math.round((D.until - Date.now() - clockOff) / 60000); return { x: D.x, y: D.y, text: `📦 Deliver to ${D.spot}${left > 0 ? ` (${left} min)` : " (late: half pay)"}`, side: false, npc: D.npc && npcs.get(D.npc) ? D.npc : "" }; }
if (lab && LM && lab.call && lab.cur) return { x: null, text: `⚖️ ${lab.call.title}: your call (tap)`, side: false, phone: "ai", sub: "lab" };
if (lab && LM && lab.spike && lab.cur) return { x: null, text: "⚠ Loss spike! Tap to roll back to a checkpoint", side: false, phone: "ai", sub: "lab" };
// New Game+: the tutorial is done but nothing is trained yet, so say where the second run starts
if (lab && LM && !(lab.got || []).length && !lab.cur && b.legacy && b.legacy.n) {
if (!(lab.eflops > 0)) { const g = MAP.objects.find((o) => o.type === "garage"); if (g) return { x: g.x, y: g.y, text: `New Game+ ★${b.legacy.n}: rebuild a rack in your garage and get it online`, side: false, obj: g.id }; }
return { x: null, text: `New Game+ ★${b.legacy.n}: train the Perceptron again, faster (Phone > AI Lab)`, side: false, phone: "ai", sub: "lab" };
}
if (lab && LM && (lab.got || []).length) {
if (lab.cur) { const m = LM.find((x) => x.id === lab.cur); if (m) return { x: null, text: lab.why ? `${m.name} paused: ${lab.why}` : `${lab.ft ? "Fine-tuning" : "Training"} ${m.name}${lab.rl && lab.rl.pair ? "" : ` (${m.year})`}: ${Math.round((lab.frac || 0) * 100)}%${lab.rl && lab.rl.pair ? ` · 🏷️ judge ${lab.rl.left}` : ""}`, side: false, phone: "ai", sub: "lab" }; }
if (lab.job) { const t = labJob(lab.job.tpl); if (t) return { x: null, text: lab.job.why ? `Contract paused: ${lab.job.why}` : `Contract ${Math.round((lab.job.frac || 0) * 100)}%: ${t.title}`, side: false, phone: "ai", sub: "jobs" }; }
const ready = (lab.offers || []).filter((o) => !o.why);
const nx = LM.find((m) => !(lab.got || []).includes(m.id));
// the next model is the goal; contracts are how you pay for it. A trainable model or the warehouse
// step outranks the always-full contract board, which otherwise hid the late game for good.
if (nx && nx.finale && !lab.cur) return { x: null, text: `Final boss: lease ${((ECON.finale || {}).gpus || 0).toLocaleString()} H100s (${money((ECON.finale || {}).lease || 0)}) and train a frontier model`, side: false, phone: "ai", sub: "lab" };
const jobsTxt = ready.length ? ` ${ready.length} contract${ready.length > 1 ? "s" : ""} ready to fund it.` : "";
if (nx && !nx.finale && !lab.cur) {
const need = labNeedGb(nx), nd = nx.dataset && !(lab.data || []).includes(nx.id);
if (lab.vram >= need && !nd) return { x: null, text: nx.recipes && !(lab.rec || {})[nx.id] ? `Next: ${nx.name}. Same compute, three recipes: pick one in Phone > AI Lab` : `Next: train ${nx.name} (${nx.year}) in Phone > AI Lab`, side: false, phone: "ai", sub: "lab" };
if (lab.vram >= need && nd && hero.gold >= (nx.dataset.cash || 0)) return { x: null, text: `Next: get ${nx.dataset.name} to train ${nx.name} (Phone > AI)`, side: false, phone: "ai", sub: "lab" };
if (lab.vram < need && need <= 200 && ready.length) return { x: null, text: `Next: ${nx.name} needs ${need} GB VRAM (you have ${lab.vram}).${jobsTxt}`, side: false, phone: "ai", sub: "jobs" };
}
// you own the warehouse and the GPUs are sitting in your stash: the next step is building, not shopping
if (nx && !nx.finale && lab.vram < labNeedGb(nx) && (b.sites || []).some((s) => s && !s.lock) && partsHave("gpu") >= 8) { const st = MAP.objects.find((o) => o.type === "site"); return { x: st ? st.x : null, y: st ? st.y : null, text: `Build 8-GPU servers in the warehouse: ${partsHave("gpu")} GPUs are waiting in your stash (${nx.name} needs ${labNeedGb(nx).toLocaleString()} GB)`, side: false, obj: st ? st.id : "" }; }
if (ready.length && !lab.cur && !(nx && !nx.finale && lab.vram < labNeedGb(nx) && labNeedGb(nx) > 200 && !((b.sites || []).length))) return { x: null, text: `${ready.length} contract${ready.length > 1 ? "s" : ""} ready: tap to open them`, side: false, phone: "ai", sub: "jobs" };
if (nx && !nx.finale && lab.vram < labNeedGb(nx) && labNeedGb(nx) > 200 && !((b.sites || []).length)) { const mg = npcs.get("mags"); return { x: mg ? Math.floor(mg.obj.position.x) : null, y: mg ? Math.floor(mg.obj.position.z) : null, text: `${nx.name} needs ${labNeedGb(nx)} GB VRAM. Your garage can't. Lease the warehouse from Mags (Rust Flats)`, side: false, npc: mg ? "mags" : "" }; }
// a phone errand fills the wait while you save up for GPUs, but never hides the warehouse steps above
if (nx && side[0] && lab.vram < labNeedGb(nx)) return { x: side[0].mark[0], y: side[0].mark[1], text: side[0].title, side: true };
if (nx) { const need = labNeedGb(nx); const nd = nx.dataset && !(lab.data || []).includes(nx.id); return { x: null, text: lab.vram < need ? `Next: ${nx.name} needs ${need} GB VRAM (you have ${lab.vram}). The Freed Intern sells GPUs.` : nd ? `Next: get ${nx.dataset.name} to train ${nx.name} (Phone > AI)` : `Next: train ${nx.name} (${nx.year}) in Phone > AI Lab`, side: false, phone: "ai", sub: "lab" }; }
}
if (side[0]) return { x: side[0].mark[0], y: side[0].mark[1], text: side[0].title, side: true };
const kill = (hero.side || [])[0];
if (kill) return { x: null, text: `${kill.title} (${kill.have || 0}/${kill.n})`, side: true };
return { x: null, text: "Hustle, fill phone orders, grow your rig. Or ask the Herald for something stupid.", side: false };
}
// Tap the tracker: walk to the objective (or talk to the NPC), or open the phone screen it names.
$("#w-track").addEventListener("click", (e) => {
e.stopPropagation();
const ob = objective();
if (!ob || !connected) return;
activity();
if (ob.phone) { phTab = ob.phone; if (ob.sub) aiTab = ob.sub; if (activeTab !== "phone") setTab("phone"); else renderPhone(); requestAnimationFrame(() => { const nx = ".w-lab-m.next:not(.w-job)"; const t = ob.sub === "lab" && (document.querySelector(".w-lab-run:not(.w-job-run) .w-call") || document.querySelector(".w-lab-run.spiked button") || document.querySelector(".w-lab-run:not(.w-job-run)") || (/recipe/i.test(ob.text) && document.querySelector(`${nx} .w-recipe`)) || (/^Next: get /.test(ob.text) && document.querySelector(`${nx} .w-lab-data`)) || [...document.querySelectorAll(`${nx} button`)].find((x) => /^Train|Lease \d/.test(x.textContent)) || document.querySelector(nx)) || (ob.sub === "jobs" && (document.querySelector(".w-job-run") || document.querySelector(".w-job.next .w-job-modes") || document.querySelector(".w-job.next"))); if (t) t.scrollIntoView({ block: t.classList.contains("w-lab-m") ? "start" : "center" }); }); return; } // what the tracker named is in view, not wherever you'd scrolled
if (ob.npc && npcs.get(ob.npc)) { const e2 = npcs.get(ob.npc); send({ t: "act", k: "npc", id: ob.npc }); showMarker(Math.floor(e2.obj.position.x), Math.floor(e2.obj.position.z), true); return; }
if (ob.chase) { chaseAuto = true; chaseSent = ob.obj || ob.wpKey || ""; }
if (ob.obj) { send({ t: "act", k: "obj", id: ob.obj }); showMarker(ob.x, ob.y, true); return; }
if (ob.x != null) { send({ t: "move", x: ob.x, y: ob.y }); showMarker(ob.x, ob.y, true); }
});
const vt2 = new THREE.Vector3();
// Walk away from someone and the conversation (or their stall) closes, like real life.
let farT = 0;
function closeFarDialogs() {
const now = performance.now();
if (now - farT < 400) return;
farT = now;
const me = players.get(myId);
if (!me) return;
const far = (id) => { const e = id && npcs.get(id); return e && Math.hypot(e.obj.position.x - me.pos.x, e.obj.position.z - me.pos.z) > 7; };
if (dlgNpc && far(dlgNpc)) closeDlg();
if (winMode === "supply" && lastSupply && far(lastSupply.npc)) closeWin();
if (winMode === "pawn" && lastPawn && far(lastPawn.npc)) closeWin();
if (winMode === "casino" && CAS.npc && far(CAS.npc) && far(CAS.npc === "jolene" ? "dealer7" : "jolene") && !CAS.busy) closeWin();
}
function stepTracker() {
closeFarDialogs();
const ob = objective();
// after one tap on the getaway objective, re-route if the safest hide spot changes mid-run
if (!chase) chaseAuto = false;
else if (chaseAuto && ob && ob.chase && (ob.obj || ob.wpKey || "") !== chaseSent && connected) { chaseSent = ob.obj || ob.wpKey || ""; if (ob.obj) send({ t: "act", k: "obj", id: ob.obj }); else send({ t: "move", x: ob.x, y: ob.y }); showMarker(ob.x, ob.y, true); }
const box = $("#w-track");
if (!ob || !connected) { box.hidden = true; $("#w-edge").hidden = true; if (world.beam) world.beam.g.visible = false; return; }
box.hidden = false;
box.classList.toggle("side", !!ob.side);
box.classList.toggle("tap", ob.x != null || !!ob.phone);
box.title = ob.phone ? "Tap to open your phone" : ob.x != null ? "Tap to walk there" : "";
$("#w-track-text").textContent = ob.text;
const me = players.get(myId);
if (ob.x == null || !me) {
$("#w-track-dist").textContent = "";
$("#w-track-arrow").style.visibility = "hidden";
$("#w-edge").hidden = true;
if (world.beam) world.beam.g.visible = false;
return;
}
const tx = ob.x + 0.5, tz = ob.y + 0.5, ty = terrainY(tx, tz);
const d = Math.hypot(tx - me.pos.x, tz - me.pos.z);
$("#w-track-dist").textContent = d < 2 ? "here!" : Math.round(d) + "m";
if (world.beam) { world.beam.g.visible = true; world.beam.g.position.set(tx, ty, tz); world.beam.g.userData.side = ob.side; }
vt2.set(tx, ty + 1, tz).project(camera);
const W = window.innerWidth, H = window.innerHeight;
let sx = (vt2.x + 1) / 2 * W, sy = (1 - vt2.y) / 2 * H;
const behind = vt2.z > 1;
if (behind) { sx = W - sx; sy = H - sy; }
const ang = Math.atan2(sy - H / 2, sx - W / 2);
$("#w-track-arrow").style.visibility = "visible";
$("#w-track-arrow").style.transform = `rotate(${ang}rad)`;
const on = !behind && sx > 30 && sx < W - 30 && sy > 70 && sy < H - 120;
const edge = $("#w-edge");
edge.hidden = on;
if (!on) {
const m = 34, cx = W / 2, cy = H / 2;
const kx = (W / 2 - m) / Math.max(0.001, Math.abs(Math.cos(ang))), ky = (H / 2 - m - 50) / Math.max(0.001, Math.abs(Math.sin(ang)));
const r = Math.min(kx, ky);
edge.style.transform = `translate(${cx + Math.cos(ang) * r}px, ${cy + Math.sin(ang) * r}px) translate(-50%, -50%) rotate(${ang}rad)`;
}
}

// ---------- hover highlight ----------
let hlRing = null;
function hoverRing(pos, color) {
if (!hlRing) {
hlRing = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.66, 28), new THREE.MeshBasicMaterial({ color: 0x22e8ff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
hlRing.rotation.x = -Math.PI / 2;
scene.add(hlRing);
}
if (!pos) { hlRing.visible = false; return; }
hlRing.visible = true;
hlRing.material.color.set(color || 0x22e8ff);
hlRing.position.set(pos.x, pos.y + 0.07, pos.z);
hlRing.scale.setScalar(1 + Math.sin(performance.now() / 120) * 0.08);
}
function thingPos(u) {
if (u.kind === "mon") { const m = mons.get(u.id); return m && m.pos; }
if (u.kind === "npc") { const n = npcs.get(u.id); return n && n.obj.position; }
if (u.kind === "player") { const p = players.get(u.id); return p && p.pos; }
if (u.kind === "thing") { const t = things.get(u.id); return t && t.obj.position; }
if (u.o) return new THREE.Vector3(u.o.x + 0.5, terrainY(u.o.x + 0.5, u.o.y + 0.5), u.o.y + 0.5);
return null;
}
function hoverColor(u) { return u.kind === "mon" ? 0xff3b3b : u.kind === "npc" || u.kind === "thing" ? 0xffd23f : 0x22e8ff; }
let noGoAt = 0;
function noGo() {
const now = performance.now();
if (now - noGoAt < 400) return;
noGoAt = now;
if (marker) { marker.children.forEach((c) => c.material.color.set(0xff3030)); marker.userData.t = now; marker.visible = true; }
const f = $("#w-nogo");
f.classList.remove("go");
void f.offsetWidth;
f.classList.add("go");
snd.bonk();
if (connected) chatter("wall", 0.45);
}

// ---------- first-time tips ----------
const TIPS = [
["Welcome to Octane", "You're a broke hustler with a garage. Goal: build an AI empire. The bar at the top always says what to do next, and the gold beam points the way."],
["Hustle", "Buy product from suppliers (pink on the minimap). Sell to anyone with a green $ tag. Push for more if you feel lucky (Hustle helps)."],
["Heat", "Deals and a noisy garage raise your Heat (top-left meter). Too hot and OmniGuild Compliance drones hunt you. Hide in your garage to cool off."],
["Build", "Scavenge parts from junk piles, graves and crashed drones. In your Garage, a rack only runs with power, cooling and network."],
["Move", "Click or tap the ground to run. WASD works too. Drag to turn the camera (or Q/E), M opens the map. Ask the Herald at his bar for anything. He grants wishes, with a twist."],
];
function showTips(force) {
if (!force && store.get("herald-world-tips") === "done") return;
let i = 0;
const box = $("#w-tips");
const draw = () => {
const [h, b] = TIPS[i];
box.innerHTML = `<small>Tip ${i + 1} of ${TIPS.length}</small><b>${esc(h)}</b><p>${esc(b)}</p><div><button type="button" class="skip">Skip tips</button><button type="button" class="next">${i < TIPS.length - 1 ? "Next" : "Got it"}</button></div>`;
box.querySelector(".skip").onclick = done;
box.querySelector(".next").onclick = () => { i++; if (i >= TIPS.length) done(); else draw(); };
};
const done = () => { box.hidden = true; store.set("herald-world-tips", "done"); };
box.hidden = false;
draw();
}

// ---------- WASD, Q/E and the touch joystick ----------
const held = new Set();
const joy = { x: 0, y: 0, on: false };
let lastWalk = 0, lastWalkKey = "", walkHeld = false;
window.addEventListener("keydown", (e) => {
if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
const k = e.key.toLowerCase();
if ("wasdqe".includes(k) && k.length === 1 && !e.metaKey && !e.ctrlKey) { held.add(k); snd.wake(); }
});
window.addEventListener("keyup", (e) => held.delete(e.key.toLowerCase()));
window.addEventListener("blur", () => held.clear());
// Walk the ray out from you and stop at the first wall: a short, always-reachable
// target, so held movement never paths around a building or asks for the impossible.
function aimRay(me, dx, dz, ahead) {
let tx = me.tx, ty = me.ty;
for (let r = 1; r <= ahead; r++) {
const x = Math.round(me.tx + 0.5 + dx * r - 0.5), y = Math.round(me.ty + 0.5 + dz * r - 0.5);
if (!legend(x, y).walk) break;
tx = x; ty = y;
}
return [tx, ty];
}
function stepWalk(dt, real) {
if (held.has("q")) cam.yaw += 2.2 * dt;
if (held.has("e")) cam.yaw -= 2.2 * dt;
if (!connected || encOn()) return;
let f = 0, s = 0;
if (held.has("w")) f += 1;
if (held.has("s")) f -= 1;
if (held.has("d")) s += 1;
if (held.has("a")) s -= 1;
if (joy.on) { f += -joy.y; s += joy.x; }
const me = players.get(myId);
if (!me) return;
if (Math.hypot(f, s) < 0.25) {
if (walkHeld) { walkHeld = false; send({ t: "move", x: me.tx, y: me.ty }); }
return;
}
walkHeld = true;
const fx = -Math.sin(cam.yaw), fz = -Math.cos(cam.yaw), rx = Math.cos(cam.yaw), rz = -Math.sin(cam.yaw);
let dx = fx * f + rx * s, dz = fz * f + rz * s;
const L = Math.hypot(dx, dz);
dx /= L; dz /= L;
const ahead = me.info.veh ? 14 : 9; // far enough ahead that you never arrive and stop between updates
let [tx, ty] = aimRay(me, dx, dz, ahead);
// walking into a wall at an angle slides along it instead of stopping dead
if (Math.max(Math.abs(tx - me.tx), Math.abs(ty - me.ty)) < 2) {
let best = Math.max(Math.abs(tx - me.tx), Math.abs(ty - me.ty));
for (const [ax, az, w] of [[Math.sign(dx), 0, Math.abs(dx)], [0, Math.sign(dz), Math.abs(dz)]]) {
if (w < 0.3) continue;
const [sx, sy] = aimRay(me, ax, az, ahead);
const L = Math.max(Math.abs(sx - me.tx), Math.abs(sy - me.ty));
if (L > best) { best = L; tx = sx; ty = sy; }
}
}
const key = tx + "," + ty;
if (key !== lastWalkKey || real - lastWalk > 250) {
if (key === me.tx + "," + me.ty) return;
lastWalk = real;
lastWalkKey = key;
send({ t: "move", x: tx, y: ty });
activity();
}
}
const JOYKEY = "herald-world-joy";
const touchy = window.matchMedia("(pointer: coarse)").matches;
let joyOn = store.get(JOYKEY) ? store.get(JOYKEY) === "1" : touchy;
function paintJoy() { $("#w-joy").hidden = !joyOn || !connected; $("#w-joybtn").classList.toggle("on", joyOn); document.body.classList.toggle("w-joy-on", !$("#w-joy").hidden); }
$("#w-joybtn").addEventListener("click", () => { joyOn = !joyOn; store.set(JOYKEY, joyOn ? "1" : "0"); paintJoy(); });
(() => {
const pad = $("#w-joy"), knob = $("#w-joy-knob");
let id = null;
const upd = (e) => {
const r = pad.getBoundingClientRect();
let x = (e.clientX - r.left - r.width / 2) / (r.width / 2), y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
const L = Math.hypot(x, y);
if (L > 1) { x /= L; y /= L; }
joy.x = x; joy.y = y; joy.on = true;
knob.style.transform = `translate(${x * 30}px, ${y * 30}px)`;
};
pad.addEventListener("pointerdown", (e) => { id = e.pointerId; pad.setPointerCapture(id); upd(e); snd.wake(); e.preventDefault(); });
pad.addEventListener("pointermove", (e) => { if (e.pointerId === id) upd(e); });
const end = (e) => { if (e.pointerId !== id) return; id = null; joy.on = false; joy.x = joy.y = 0; knob.style.transform = ""; };
pad.addEventListener("pointerup", end);
pad.addEventListener("pointercancel", end);
})();

// ---------- settings and the More menu ----------
$("#w-gearbtn").addEventListener("click", (e) => { e.stopPropagation(); const on = $("#w-settings").hidden; if (on) closePanels("set"); $("#w-settings").hidden = !on; });
$("#w-set-x").addEventListener("click", () => { $("#w-settings").hidden = true; });
// ---------- mobile UI pass: one panel at a time, a big close on each, and a backdrop tap closes it ----------
// keep: the panel being opened; withWin: leave the window open (the bag beside a shop or bank).
function closePanels(keep, withWin) {
if (keep !== "dlg") closeDlg();
if (keep !== "win" && !withWin) closeWin();
if (keep !== "pop" && activeTab) setTab(null);
if (keep !== "set") $("#w-settings").hidden = true;
if (keep !== "map") $("#w-fullmap").hidden = true;
$("#w-more").hidden = true;
closeMenu();
}
document.querySelectorAll("#w-pop .w-pane-head").forEach((h) => { const x = el("button", "w-panel-x", "✕"); x.type = "button"; x.setAttribute("aria-label", "Close"); x.onclick = () => setTab(null); h.appendChild(x); });
const scrim = $("#w-scrim");
function syncScrim() {
const on = (s) => !$(s).hidden;
const any = on("#w-win") || on("#w-dlg") || on("#w-pop") || on("#w-settings");
scrim.hidden = !any;
scrim.classList.toggle("dim", on("#w-win"));
document.body.classList.toggle("w-modal", any || on("#w-fullmap") || on("#w-garage"));
backSync(any || on("#w-fullmap") || on("#w-garage"));
}
// Android Back (and the iOS back swipe): an open panel or the garage gets a history entry,
// so Back closes it instead of leaving the game. Closing it any other way pops that entry quietly.
let backArmed = false, backSkip = false;
function backSync(open) {
if (backSkip) return; // a quiet pop is still in flight; popstate re-syncs
if (open && !backArmed) { try { history.pushState({ octPanel: 1 }, ""); backArmed = true; } catch (e) { /* sandboxed frame */ } }
else if (!open && backArmed) { backArmed = false; backSkip = true; history.back(); }
}
addEventListener("popstate", () => {
if (backSkip) { backSkip = false; syncScrim(); return; }
if (!backArmed) return;
backArmed = false;
closePanels();
if (garageOpen) closeGarage(true);
});
{ const mo = new MutationObserver(syncScrim); for (const s of ["#w-win", "#w-dlg", "#w-pop", "#w-settings", "#w-fullmap", "#w-garage"]) mo.observe($(s), { attributes: true, attributeFilter: ["hidden"] }); }
// the tap lands on the scrim, never on the world, so it can't walk you somewhere by accident
scrim.addEventListener("pointerdown", (e) => e.preventDefault());
scrim.addEventListener("click", (e) => { e.stopPropagation(); closePanels(); });
$("#w-tips-again").addEventListener("click", () => { $("#w-settings").hidden = true; showTips(true); });
$("#w-more-btn").addEventListener("click", (e) => { e.stopPropagation(); $("#w-more").hidden = !$("#w-more").hidden; $("#w-more-btn").classList.remove("ping"); });
document.addEventListener("click", (e) => {
if (!e.target.closest("#w-settings, #w-gearbtn")) $("#w-settings").hidden = true;
if (!e.target.closest("#w-more-btn")) $("#w-more").hidden = true;
if (e.target.closest("button")) snd.click();
});

// ---------- sound: world-audio.js (OctAudio) does the synthesis; this is the game's side ----------
const OA = window.OctAudio || null;
const snd = (() => {
const V = OA ? OA.vols : { master: 0 };
const ok = () => OA && OA.on();
const fx = (k, o) => { if (ok()) OA.sfx(k, o); };
let packLoaded = false;
function wake() {
if (!OA) return;
const first = !OA.G;
OA.wake();
if (first) {
paintVol();
if (!packLoaded) { packLoaded = true; fetch("/data/world-audio.json").then((r) => r.json()).then((j) => { OA.setPack(j); }).catch(() => {}); }
}
}
let sceneT = 0, crowdT = 0, crowd = 0, walkers = [], neonNear = 0;
function step(dt, district, moving, driving) {
if (!OA || !OA.G) return;
sceneT -= dt;
if (sceneT <= 0) {
sceneT = 0.5;
OA.scene({ district, garage: garageOpen, driving, finale: !$("#w-fin").hidden, chase: chaseOn(), casino: winMode === "casino" || nearCasino() });
$("#w-radio").hidden = !driving || !ok();
}
// who's around: crowd murmur, passerby footsteps, neon buzz (refreshed 4x a second)
crowdT -= dt;
if (crowdT <= 0) {
crowdT = 0.25;
let n = 0;
walkers = [];
const yaw = cam.yaw || 0, cx = Math.cos(yaw), sz = Math.sin(yaw);
for (const e of npcs.values()) {
const dx = e.obj.position.x - cam.x, dz = e.obj.position.z - cam.z, d = Math.hypot(dx, dz);
if (d < 14) n++;
if (d < 6 && e.goal) walkers.push({ pan: Math.max(-1, Math.min(1, (dx * cx - dz * sz) / 6)), dist: d });
}
for (const p of peds) { if (p.g && Math.hypot(p.g.position.x - cam.x, p.g.position.z - cam.z) < 14) n += 0.6; }
crowd = Math.min(1, n / 9);
neonNear = 0;
for (const sgn of (MAP && MAP.neon) || []) neonNear = Math.max(neonNear, 1 - Math.hypot(sgn.x - cam.x, sgn.y - cam.z) / 7);
}
OA.tick(dt, { district, moving, driving, rain: atmo.rain > 0.3, crowd, walkers: walkers.slice(0, 2), neon: neonNear, inside: garageOpen });
}
function paintVol() {
const vol = V.master;
const b = $("#w-snd");
b.querySelector("span").textContent = vol > 0 ? "🔊" : "🔇";
b.title = vol > 0 ? "Sound on. Tap to mute." : "Muted. Tap for sound.";
$("#w-vol").value = Math.round(vol * 100);
$("#w-vol-music").value = Math.round(V.music * 100);
$("#w-vol-sfx").value = Math.round(V.sfx * 100);
$("#w-vol-voice").value = Math.round(V.voice * 100);
$("#w-voicemode").value = OA ? OA.voiceMode : "off";
}
function setVol(v) { if (!OA) return; OA.setVol("master", v); if (v === 0) OA.hush(); paintVol(); }
return {
wake, step, setVol, paintVol, get vol() { return V.master; },
roast: (k) => { if (ok()) OA.classic(k, 0.55); },
click: () => fx("click", { gap: 40 }),
hit: (big) => fx("hit"),
swing: () => fx("swing"),
splash: () => fx("splash"),
chime: () => fx("chime"),
poof: () => fx("poof"),
bonk: () => fx("bonk"),
sizzle: () => fx("sizzle"),
horn: () => fx("horn"),
egg: () => fx("egg"),
ring: () => fx("ring", { gap: 900 }),
fx,
};
})();
$("#w-snd").addEventListener("click", () => { snd.wake(); snd.setVol(snd.vol > 0 ? 0 : 0.35); });
$("#w-vol").addEventListener("input", (e) => { snd.wake(); snd.setVol(+e.target.value / 100); });
for (const k of ["music", "sfx", "voice"]) $("#w-vol-" + k).addEventListener("input", (e) => { snd.wake(); if (OA) OA.setVol(k, +e.target.value / 100); if (k === "sfx") snd.fx("blip"); });
$("#w-voicemode").addEventListener("change", (e) => { if (OA) OA.setVoiceMode(e.target.value); });
snd.paintVol();
window.addEventListener("pointerdown", () => snd.wake(), { once: false, passive: true });
setInterval(() => { const np = OA && OA.G ? OA.nowPlaying() : ""; const el2 = $("#w-np"); if (el2) el2.textContent = np ? "♪ " + np : ""; }, 1500);

// ---------- car radio: 4 stations, a DJ and fake ads (world-audio.js runs them) ----------
if (OA) {
let radioToastT = 0;
OA.onRadio((st, first, song, line) => {
$("#w-radio-name").textContent = st.name;
const now = $("#w-radio-now");
if (song) now.textContent = "♪ " + song;
else if (line) now.textContent = line.length > 70 ? line.slice(0, 68) + "…" : line;
else now.textContent = st.tag;
if (!song && !line) {
const r = $("#w-radio"); r.classList.remove("tune"); void r.offsetWidth; r.classList.add("tune");
if (performance.now() - radioToastT > 800) { radioToastT = performance.now(); showToast(`📻 ${st.name}: ${st.tag}`); }
}
});
const tuneBy = (d) => { snd.wake(); OA.radioNext(d); };
$("#w-radio-prev").addEventListener("click", (e) => { e.stopPropagation(); tuneBy(-1); });
$("#w-radio-next").addEventListener("click", (e) => { e.stopPropagation(); tuneBy(1); });
window.addEventListener("keydown", (e) => {
if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT")) return;
if ($("#w-radio").hidden) return;
if (e.key === "]" || (e.key.toLowerCase() === "r" && !e.shiftKey && !e.metaKey && !e.ctrlKey)) tuneBy(1);
else if (e.key === "[" || (e.key === "R" && e.shiftKey)) tuneBy(-1);
});
}

// ---------- voices: who sounds like whom ----------
function voiceFor(npcId, buyer) {
if (buyer && ECON && ECON.archetypes) for (const [k, a] of Object.entries(ECON.archetypes)) if (a.name === buyer) return k;
const id = String(npcId || "");
const map = { grubbins: "grubbins", mags: "mags", sparky: "sparky", intern: "intern", moxie: "moxie", doc: "doc", pete: "pete", rivet: "rivet", deb: "deb", vex: "vex", glo: "glo", brad: "brad", rusty: "rusty", lilbyte: "lilbyte", nana: "nana", clippy: "clippy", kai: "kai", herald: "herald", lefty: "lefty", jolene: "jolene", dealer7: "dealer7" };
if (map[id]) return map[id];
if (/^ghost/.test(id)) return "ghost";
if (/drone/.test(id)) return "drone";
const pool = ["coder", "raver", "suit", "ghoul", "courier", "vex", "deb", "kai", "moxie", "rivet"];
return pool[(OA ? OA.hash(id) : 0) % pool.length];
}
const lastCatch = {};
// say a line in a character's voice; sometimes lead with their catchphrase
function npcVoice(npcId, text, buyer, opt) {
if (!OA || !OA.G || OA.voiceMode === "off") return;
const who = voiceFor(npcId, buyer);
const now = Date.now();
const cp = OA.catchphrase(who, Math.random() < 0.3);
if (cp && (opt && opt.greet) && now - (lastCatch[who] || 0) > 180000 && Math.random() < 0.3) {
lastCatch[who] = now;
const npc = npcs.get(String(npcId));
if (npc) setTimeout(() => bubble(npc, cp, true), 50);
addLog("npc", `<b>${esc(npcName(npcId) || who)}:</b> <i>${esc(cp)}</i>`);
OA.speak(who, cp).then((done) => { if (done && dlgNpc === npcId && text) OA.speak(who, text); });
return;
}
if (text) OA.speak(who, text, opt);
}
function npcName(id) { const e = npcs.get(String(id)); return e && e.n && e.n.name; }
// The Herald speaks key lines (roasts and big moments) or every line, per Settings
const KEY_KINDS = new Set(["casBig", "casCap", "casWin", "pawnHot", "pawnSell", "firstDeal", "firstScav", "firstRack", "firstOnline", "rackOnline", "busted", "patrol", "contractFail", "badDeal", "overheat", "heatHigh", "broke", "crewSloppy", "lookDone", "haggleFail", "wall", "idle", "scavRare", "orderDone"]);
function heraldVoice(text, kind, ai) {
if (!OA || !OA.G || OA.voiceMode === "off") return;
if (OA.voiceMode === "all" || (kind && (KEY_KINDS.has(kind) || ROAST_SEV[kind])) || (ai && Math.random() < 0.35)) OA.speak("herald", text);
}
// "Hold my beer." The Herald's catchphrase, right before something reckless or big
function holdMyBeer(kind, force) {
if (!OA || !OA.G || earMode === "off") return;
const line = OA.beer(kind, force);
if (!line) return;
const n = $("#w-narr");
addLog("ear", `<b>Herald:</b> ${esc(line)}`);
n.classList.remove("ai", "sincere"); n.classList.add("ear");
n.innerHTML = `<b>&#127866; Herald</b>${esc(line)} <i class="w-sfxtag">*pssht*</i>`;
n.hidden = false; n.style.animation = "none"; void n.offsetWidth; n.style.animation = "";
clearTimeout(narrTimer); narrTimer = setTimeout(() => { n.hidden = true; }, 3800);
lastEar = performance.now();
}

// ---------- the cop chase (high Heat): wanted stars, sirens, lights, hiding ----------
// The server runs the pursuit; this draws it: a WANTED HUD, red/blue light on the
// buildings, doppler sirens on every pursuer near you (bystanders hear them too), the
// chase track and the Herald's play-by-play.
let chase = null, chaseHideT = 0, chaseSirT = 0, chaseLights = null, chaseHideSpot = null;
const sirPrev = new Map();
function chaseOn() { return !!chase; }
Object.assign(ROAST_SEV, { chaseTier: 1, chaseSeen: 1, chaseHideSeen: 2, chaseCaught: 2, chaseDitch: 1 });
function onChase(m) {
const ev = m.ev || "";
chase = m.on ? Object.assign(chase || {}, m) : null;
renderChaseHud();
if (ev === "start") {
closeDlg(); closeWin(); setTab(null);
shakeCam(0.35); burst2("PURSUIT!"); snd.fx("heat", { gap: 500 });
holdMyBeer("chase", true);
setTimeout(() => chatter("chaseStart", 1, true), 2800);
if (OA && OA.G) { const line = OA.breaking(); if (line) addLog("ear", `<b>📻 404 Talk:</b> ${esc(line)}`); }
showToast(`🚨 OmniGuild pursuit! ${m.tier}★. Break line of sight, hide, or outrun them.`);
} else if (ev === "tier") { burst2("★".repeat(m.tier)); snd.fx("heat", { gap: 500 }); shakeCam(0.2); chatter("chaseTier", 1, true); showToast(`${"★".repeat(m.tier)} ${m.name} joins the pursuit`); }
else if (ev === "lost") chatter("chaseLost", 0.8, true);
else if (ev === "seen") chatter("chaseSeen", 0.5);
else if (ev === "hide") { chatter("chaseHide", 1, true); snd.fx("door"); }
else if (ev === "hideSeen") { chatter("chaseHideSeen", 1, true); snd.fx("door"); }
else if (ev === "ditch") chatter("chaseDitch", 1, true);
else if (ev === "jam") { burst2("JAMMED!"); snd.fx("unlock"); chatter("chaseJam", 1, true); if (m.tip) showToast("🤖 " + m.tip); }
else if (ev === "escape") { burst2("ESCAPED!"); snd.fx("milestone"); chatter(m.how === "garage" ? "chaseGarage" : "chaseEscape", 1, true); if (m.text) { showToast("✅ " + m.text); addLog("game", esc(m.text)); } }
else if (ev === "caught") { chatter("chaseCaught", 1, true); if (m.text) addLog("game", esc(m.text)); }
}
function renderChaseHud() {
const box = $("#w-chase"), vig = $("#w-chase-vig");
if (!box) return;
if (!chase) { box.hidden = true; if (vig) vig.hidden = true; return; }
box.hidden = false;
$("#w-ch-stars").textContent = "★".repeat(chase.tier) + "☆".repeat(Math.max(0, (chase.max || 4) - chase.tier));
const st = chase.hide === 2 ? "THEY SAW YOU HIDE" : chase.hide ? `HIDDEN · clear in ${chase.lose}s` : chase.seen ? "SEEN · break line of sight" : chase.trk ? "DISPATCH HAS YOUR LOCATION" : `SEARCHING · clear in ${chase.lose}s`;
$("#w-ch-st").textContent = st;
box.classList.toggle("seen", !!chase.seen && !chase.hide);
box.classList.toggle("hid", !!chase.hide);
if (vig) vig.hidden = !chase.seen || !!chase.hide;
const jb = $("#w-ch-jam");
jb.disabled = !chase.jam;
jb.title = chase.jam ? "Your AI fakes a dispatch call and sends them the wrong way" : chase.jamWhy || "";
jb.innerHTML = chase.jam ? "🤖 Jam" : `🤖 <small>${esc(chase.jamWhy || "")}</small>`;
}
function chaseHideNear() {
const me = players.get(myId);
if (!me || !MAP) return null;
let best = null, bd = 7;
for (const o of MAP.objects) if (o.type === "hide") { const d = Math.max(Math.abs(o.x - me.tx), Math.abs(o.y - me.ty)); if (d < bd) { bd = d; best = o; } }
return best;
}
// The tracker's getaway pick. A hide spot only works if nobody is watching when you climb in, so a
// spot is ruled out when a ground pursuer gets there first, sits on the way, or will still be
// within its sight range when you arrive (final playthrough: the old pick ignored sight, and one
// tap on the tracker walked you into a culvert in full view of a drone: caught in 6 s, twice).
// When every spot is watched, the pick is a "break line of sight" tile instead: somewhere close
// that's behind a wall from every pursuer (or out of their range), so you lose them first.
// Sticky, so the tracker doesn't flip-flop mid-run.
let chaseGoal = "", chaseAuto = false, chaseSent = "", chaseWp = null;
let OPQ = null;
function opaqueAt(x, y) {
if (!OPQ) { OPQ = new Uint8Array(MAP.w * MAP.h); for (let yy = 0; yy < MAP.h; yy++) for (let xx = 0; xx < MAP.w; xx++) { const ch = MAP.rows[yy][xx], L = MAP.legend[ch] || {}; OPQ[yy * MAP.w + xx] = L.wall || L.tree || L.rock || L.tomb || ch === "X" ? 1 : 0; } }
return x < 0 || y < 0 || x >= MAP.w || y >= MAP.h ? 1 : OPQ[y * MAP.w + x];
}
// the server's line of sight (Bresenham over opaque tiles), so the pick agrees with the pursuers
function losClearC(x0, y0, x1, y1) {
const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
let err = dx - dy, x = x0, y = y0;
for (let i = 0; i < 64; i++) {
if (x === x1 && y === y1) return true;
if ((x !== x0 || y !== y0) && opaqueAt(x, y)) return false;
const e2 = 2 * err;
if (e2 > -dy) { err -= dy; x += sx; }
if (e2 < dx) { err += dx; y += sy; }
}
return true;
}
function chaseHideBest() {
const me = players.get(myId);
if (!me || !MAP) return null;
const U = (ECON && ECON.chase && ECON.chase.units) || {};
const SP = { "chase-drone": 2, "chase-car": 3, "chase-van": 3 };
const foes = [...mons.values()].filter((e) => SP[e.type] && !e.dead);
const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
const sight = (e) => (U[e.type] && U[e.type].sight) || 8;
const score = (o) => {
const d = cheb(o.x, o.y, me.tx, me.ty), tA = d / 3;
let pen = 0;
for (const e of foes) {
const fd = cheb(o.x, o.y, e.tx, e.ty);
if (fd / SP[e.type] <= tA + 1) pen = Math.max(pen, 40); // they get there first
// do they sit on the way? distance from the foe to the segment me -> spot
const vx = o.x - me.tx, vy = o.y - me.ty, L = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((e.tx - me.tx) * vx + (e.ty - me.ty) * vy) / L));
if (Math.hypot(me.tx + vx * t - e.tx, me.ty + vy * t - e.ty) < 2.5) pen = Math.max(pen, 40);
// still in their sight when you climb in? (they close at their speed while you run)
const near = Math.max(0, fd - SP[e.type] * tA);
if (near <= sight(e) + 1 && (near <= 2 || losClearC(e.tx, e.ty, o.x, o.y))) pen = Math.max(pen, 30);
}
return d + pen;
};
let best = null, bs = 1e9;
for (const o of MAP.objects) {
if (o.type !== "hide" && o.type !== "garage") continue;
const sc = score(o) - (o.id === chaseGoal ? 4 : 0); // hysteresis: keep the current pick unless another is clearly better
if (sc < bs) { bs = sc; best = o; }
}
if (best && bs < 30) { chaseGoal = best.id; chaseWp = null; return { name: best.type === "garage" ? "your garage" : best.name, x: best.x, y: best.y, id: best.id }; }
chaseGoal = "";
if (!foes.length) return null;
// nowhere safe to hide yet: break line of sight first. Keep the waypoint until you reach it.
if (chaseWp && cheb(chaseWp.x, chaseWp.y, me.tx, me.ty) > 1 && performance.now() - chaseWp.t < 6000) return chaseWp;
let wp = null, ws = 1e9;
for (let r = 4; r <= 11; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || (dx + dy) % 2) continue; // the ring, every other tile
const x = me.tx + dx, y = me.ty + dy;
if (!(legend(x, y).walk) || opaqueAt(x, y)) continue;
let ok = true, minF = 99;
for (const e of foes) {
const fd = cheb(x, y, e.tx, e.ty);
minF = Math.min(minF, fd);
if (fd / SP[e.type] <= r / 3 + 1) { ok = false; break; } // they'd beat you there
if (fd <= sight(e) + 2 && losClearC(e.tx, e.ty, x, y)) { ok = false; break; } // still in view
}
if (!ok) continue;
const sc = r - 0.4 * minF;
if (sc < ws) { ws = sc; wp = { x, y }; }
}
if (!wp) return null;
chaseWp = { name: "", x: wp.x, y: wp.y, id: "", wp: 1, t: performance.now() };
return chaseWp;
}
function stepChase(dt, t, real) {
// hidden players vanish (you see yourself as a ghost)
for (const e of players.values()) {
const hid = e.info && e.info.anim === "hide", sp = e.obj.userData.spr;
if (e.id === myId || e.info.id === myId) { if (sp) { sp.material.transparent = hid; sp.material.opacity = hid ? 0.35 : 1; } }
else { e.obj.visible = !hid; e.tag.classList.toggle("hidp", hid); }
}
// the hide button tracks the nearest dumpster / culvert
if (chase && (chaseHideT -= dt) <= 0) {
chaseHideT = 0.25;
// it agrees with the tracker: the tracker's safe pick when there is one (if it's close),
// and an honest "watched" when every spot near you is in their sight
const hb = chaseHideBest(), safe = hb && !hb.wp && hb.id ? MAP.objects.find((q) => q.id === hb.id && q.type === "hide") : null;
const nearH = chaseHideNear(), me2 = players.get(myId);
const o = safe && me2 && Math.max(Math.abs(safe.x - me2.tx), Math.abs(safe.y - me2.ty)) < 10 ? safe : nearH, b = $("#w-ch-hide");
const watched = !!(o && hb && hb.wp);
chaseHideSpot = o;
if (b) { b.hidden = !o || !!chase.hide; if (o) b.textContent = `🗑 Hide: ${o.name}${watched ? " (they'll see you)" : ""}`; b.classList.toggle("watched", watched); }
}
// pursuers: light bars wash the street red and blue; the chopper's searchlight sweeps
const near = [];
for (const [id, e] of mons) {
if (!/^chase-/.test(e.type) || e.dead) continue;
const d = Math.hypot(e.pos.x - cam.x, e.pos.z - cam.z);
near.push([d, id, e]);
const beam = e.obj.userData.beam;
if (beam) { beam.position.x = Math.sin(t * 1.3 + id) * 0.7; beam.position.z = Math.cos(t * 0.9 + id) * 0.5; }
}
near.sort((a, b) => a[0] - b[0]);
if (near.length && !chaseLights) {
chaseLights = [new THREE.PointLight(0xff2030, 0, 13), new THREE.PointLight(0x2a5cff, 0, 13)];
for (const l of chaseLights) scene.add(l);
}
if (chaseLights) {
const ph = Math.floor(real / 140) % 4, on = [ph === 0 || ph === 2 ? 1 : 0, ph === 1 || ph === 3 ? 1 : 0];
for (let i = 0; i < 2; i++) {
const L = chaseLights[i], src = near[Math.min(i, near.length - 1)];
if (!src || src[0] > 26) { L.intensity = 0; continue; }
const p = src[2].obj.position, up = src[2].type === "chase-chopper" ? 4 : 2.2;
L.position.set(p.x + (i ? 0.4 : -0.4), p.y + up, p.z);
L.intensity = on[i] * 3.2;
}
}
// doppler sirens, ~10x a second, for anyone near a pursuit (not just the chased player)
if ((chaseSirT -= dt) <= 0 && OA && OA.G) {
const step = 0.1 - chaseSirT; chaseSirT = 0.1;
const yaw = cam.yaw || 0, cx = Math.cos(yaw), sz = Math.sin(yaw), list = [];
for (const [d, id, e] of near) {
if (d > 30) continue;
const prev = sirPrev.get(id);
const vr = prev != null ? (d - prev) / Math.max(0.05, step) : 0;
sirPrev.set(id, d);
const dx = e.pos.x - cam.x, dz = e.pos.z - cam.z;
list.push({ id, dist: d, vr, pan: (dx * cx - dz * sz) / Math.max(4, d), kind: e.type === "chase-chopper" ? "rotor" : e.type === "chase-drone" ? "yelp" : "wail" });
}
for (const id of [...sirPrev.keys()]) if (!mons.has(id)) sirPrev.delete(id);
OA.sirens(list);
}
}
$("#w-ch-jam").addEventListener("click", () => { snd.click(); send({ t: "chase", op: "jam" }); });
$("#w-ch-hide").addEventListener("click", () => { const o = chaseHideSpot; if (!o) return; snd.click(); send({ t: "act", k: "obj", id: o.id }); showMarker(o.x, o.y, true); });
if (params.has("dbg")) window.__w.cas = { rig: (r) => send({ t: "cas", op: "dbg", rig: r || "" }), reset: () => send({ t: "cas", op: "dbg", reset: 1 }), get state() { return CAS; }, open: () => send({ t: "cas", op: "open" }), pawn: () => send({ t: "pawn", op: "open" }), get pawnLast() { return lastPawn; } };
// ?dbg late-game test stages (guest test slots only): __w.stage("alexnet" | "gpt2" | "warehouse" | "finale")
if (params.has("dbg")) window.__w.stage = (v) => send({ t: "dev", op: "stage", v });
if (params.has("dbg")) window.__w.chase = { heat: (v, cool) => send({ t: "chase", op: "dbgheat", v, cool: cool ? 1 : 0 }), tier: () => send({ t: "chase", op: "dbgtier" }), get state() { return chase; }, get mons() { return [...mons.values()].filter((e) => /^chase-/.test(e.type)).map((e) => [e.type, e.tx, e.ty]); }, sirens: () => (OA ? OA._sirens() : []), get lights() { return chaseLights ? chaseLights.map((l) => [l.intensity, l.position.x.toFixed(1), l.position.z.toFixed(1)]) : null; } };
// reckless choices go through send(): catch them on the way out
const RECKLESS = (m) => (m.t === "ai" && ((m.op === "lr" && m.lr === "hot") || (m.op === "prec" && /int4/i.test(m.prec || "")) || (m.op === "take" && m.mode === "rush") || (m.op === "call" && /^(ride|hot|ship|keep)$/.test(m.pick || "")))) || (m.t === "crew" && m.cut === "stingy") || (m.t === "cas" && m.big);
// small talk: gibberish blips pitched per speaker; named NPCs shout their catchphrase now and then
let shoutT = performance.now() + 60000;
setInterval(() => {
if (!OA || !OA.G || !connected || document.hidden || performance.now() < shoutT) return;
shoutT = performance.now() + 70000 + Math.random() * 80000;
let best = null, bd = 10;
for (const [id, e] of npcs) { const d = Math.hypot(e.obj.position.x - cam.x, e.obj.position.z - cam.z); const who = voiceFor(id); if (d < bd && d > 2 && OA.catchphrase(who) && who !== "herald") { bd = d; best = [id, e, who]; } }
if (!best) return;
const [id, e, who] = best, cp = OA.catchphrase(who, Math.random() < 0.35);
bubble(e, cp, true);
if (OA.voiceMode !== "off") OA.speak(who, cp, { dist: Math.min(0.75, bd / 12), pan: Math.max(-1, Math.min(1, (e.obj.position.x - cam.x) / 8)) });
}, 5000);


// ---------- your hero fidgets when you stop: random idle emotes (others see them too) ----------
let myIdleSince = performance.now(), nextMyEmote = 0, lastMyEmote = "";
setInterval(() => {
if (!connected || document.hidden) return;
const me = players.get(myId);
if (!me) return;
const real = performance.now();
if (me.moving || garageOpen || enc || !$("#w-dlg").hidden) { myIdleSince = real; return; }
if (real - myIdleSince < 6000 || real < nextMyEmote) return;
nextMyEmote = real + 9000 + Math.random() * 15000;
const em = ["wave", "shrug", "stretch", "phone", "dance", "lean"].filter((x) => x !== lastMyEmote)[Math.floor(Math.random() * 5)];
lastMyEmote = em;
playEmote(me, em, real, true);
send({ t: "emote", e: em });
}, 1000);

// ---------- character builder: pick your look, saved on the server so everyone sees it ----------
const LOOK_ORDER = ["b", "o", "c", "t", "h", "hc", "f", "v", "a", "s"];
const LOOK_SWATCH = new Set(["s", "hc", "c", "t", "v"]);
let lookDraft = null, lookPv = "idle", lookTimer = 0, lookFirst = false;
const lookOff = newCanvas(120, 120), lookOffX = lookOff.getContext("2d");
function randLook() { const l = {}; for (const k of LOOK_ORDER) l[k] = Math.floor(Math.random() * LOOK[k].length); return l; }
function lookLabel(k, i) { return k === "b" ? LOOK.b[i][0] : LOOK_LABEL[k] ? LOOK_LABEL[k][i] : LOOK[k][i]; }
function openLook(cur, first) {
lookFirst = !!first;
lookDraft = Object.assign(randLook(), cur || {});
renderLookRows();
$("#w-look-quip").innerHTML = `<b>Herald</b>${esc(first ? "New face in the Undercity. Let's see what we're working with. Don't make me laugh. Actually, do." : "Identity crisis? Classic. Go on, change it.")}`;
$("#w-look").hidden = false;
if (!lookTimer) lookTimer = setInterval(drawLookPrev, 100);
// a brand-new player gets the trailer once, right away (Skip and Play now are always on it)
if (first && !store.get("octane-trl-seen")) setTimeout(() => { if (!$("#w-look").hidden && !TRL.on) trlStart("builder"); }, 250);
}
function renderLookRows() {
const box = $("#w-look-rows");
box.innerHTML = "";
for (const k of LOOK_ORDER) {
const row = el("div", "w-look-row");
row.appendChild(el("small", "", LOOK_NAMES[k]));
if (LOOK_SWATCH.has(k)) {
const sw = el("div", "w-look-sw");
LOOK[k].forEach((c, i) => { const b = el("button", i === lookDraft[k] ? "on" : ""); b.type = "button"; b.style.background = c; b.title = LOOK_NAMES[k]; b.setAttribute("aria-label", `${LOOK_NAMES[k]} ${i + 1}`); b.addEventListener("click", () => { lookDraft[k] = i; renderLookRows(); }); sw.appendChild(b); });
row.appendChild(sw);
} else {
const pk = el("div", "w-look-pick");
const step = (d) => { lookDraft[k] = (lookDraft[k] + d + LOOK[k].length) % LOOK[k].length; renderLookRows(); lookQuip(k); };
const l = el("button", "arr", "‹"), r = el("button", "arr", "›");
l.type = r.type = "button"; l.setAttribute("aria-label", "Previous " + LOOK_NAMES[k]); r.setAttribute("aria-label", "Next " + LOOK_NAMES[k]);
l.addEventListener("click", () => step(-1)); r.addEventListener("click", () => step(1));
pk.append(l, el("span", "", lookLabel(k, lookDraft[k])), r);
row.appendChild(pk);
}
box.appendChild(row);
}
}
// the Herald heckles your choices as you make them
function lookQuip(k) {
const R = LOOT && LOOT.lookRoast;
if (!R) return;
let list;
if (k === "rand") list = R.rand;
else { const v = k === "b" ? LOOK.b[lookDraft.b][0].toLowerCase() : LOOK[k][lookDraft[k]]; list = R[k] && R[k][v]; }
if (!list || !list.length) return;
$("#w-look-quip").innerHTML = `<b>Herald</b>${esc(list[Math.floor(Math.random() * list.length)])}`;
}
function drawLookPrev() {
if ($("#w-look").hidden) { clearInterval(lookTimer); lookTimer = 0; return; }
const o = lookOpts(lookDraft), t = performance.now() / 1000;
const f = lookPv === "walk" ? "run" + (Math.floor(t * 8) % 4) : lookPv === "wave" ? (Math.floor(t * 4.5) % 2 ? "wave1" : "wave0") : lookPv === "dance" ? (Math.floor(t * 4) % 2 ? "dance1" : "dance0") : "idle" + (Math.floor(t * 2.4) % 2);
lookOffX.clearRect(0, 0, 120, 120);
lookOffX.save(); lookOffX.scale(1.5, 1.5); drawHuman(lookOffX, f, o); lookOffX.restore();
crispSheet(lookOffX, 120, 120);
const c = $("#w-look-c"), x = c.getContext("2d");
x.clearRect(0, 0, c.width, c.height);
x.imageSmoothingEnabled = false;
x.fillStyle = "rgba(0,0,0,.45)"; x.beginPath(); x.ellipse(120, 226, 52, 10, 0, 0, 7); x.fill();
x.drawImage(lookOff, 6, 10, 108, 108, 0, 0, 240, 240);
}
document.querySelectorAll(".w-look-anim button").forEach((b) => b.addEventListener("click", () => { lookPv = b.dataset.pv; document.querySelectorAll(".w-look-anim button").forEach((q) => q.classList.toggle("on", q === b)); }));
$("#w-look-rand").addEventListener("click", () => { lookDraft = randLook(); renderLookRows(); lookQuip("rand"); snd.wake(); snd.roast("scratch"); });
$("#w-look-done").addEventListener("click", () => {
send({ t: "look", look: lookDraft });
$("#w-look").hidden = true;
snd.wake();
const first = lookFirst;
lookFirst = false;
setTimeout(() => {
const R = LOOT && LOOT.lookRoast, k = ["o", "h", "f", "a"][Math.floor(Math.random() * 4)];
const v = LOOK[k][lookDraft[k]], spec = R && R[k] && R[k][v];
const pool = Math.random() < 0.5 && spec ? spec : (LOOT.chatter && LOOT.chatter.lookDone) || [];
if (pool.length) { earLine(pool[Math.floor(Math.random() * pool.length)]); roastSfx(2); }
const me = players.get(myId);
if (me) playEmote(me, "wave", performance.now(), true);
}, 700);
if (first) setTimeout(() => showTips(false), 2600);
});
$("#w-look-again").addEventListener("click", () => { $("#w-settings").hidden = true; openLook(hero && hero.look, false); });

// ---------- the trailer: a 60-second, Herald-narrated tour of the game, shot live in this world ----------
// Nothing here talks to the server. The camera rides rails through the real districts, a
// puppet of your own character (the builder's draft, or your saved look) hustles, builds,
// trains and runs from real chase sprites, and the cards on top are drawn with the game's
// own UI (the garage card is the real drawGarage on real grid snapshots from
// data/world-trailer.json). The Herald's lines are pre-rendered in /audio/octane
// (world-audio.json "trailer"); without sound it still plays, captioned.
const TRL = { on: false, t: 0, last: 0, shot: -1, ctx: "", cues: [], acts: [], saved: null, data: null, raf: 0, paused: false };
const TRL_B = 60 / 128 * 4; // one bar of "Hold My Beer" (128 bpm): every cut lands on a bar line
const TRL_VO = [
[0.3, "The robots got rich. You got rent."],
[3.9, "Look at you. Three bucks and a coupon."],
[7.6, "So obviously, you build your own AI. From garbage."],
[11.3, "Scavenge. Hustle. Sell totally fictional stims."],
[15.0, "Pawn your lint. Run sketchy deliveries."],
[18.8, "Wire up racks in Mom's garage."],
[20.7, "That's not a rig. That's a fire with a warranty."],
[24.0, "Fifty-one percent. A coin flip with anxiety."],
[27.5, "LeNet. AlexNet. GPT."],
[28.6, "Bigger brain, or more data?"],
[30.6, "Grade its answers."],
[32.0, "Rent it out. Get paid."],
[33.9, "Too much heat? Run!"],
[40.9, "Busted. Great cardio. Terrible hiding."],
[43.5, "Gamble your rent. Blast terrible radio."],
[45.8, "And I'll be here, roasting every decision you make."],
[48.9, "Reach the frontier. Wake the gremlin."],
[52.6, "Tap to move. Drag to look. Follow the tracker."],
];
let TRL_LEN = 60; // set from the shot list below (32 bars = 60 s)
// world tile -> scene position
const tw = (x, y) => new THREE.Vector3(x + 0.5, terrainY(x + 0.5, y + 0.5), y + 0.5);
const trlEase = (k) => k * k * (3 - 2 * k);
// ---- puppets: real sprite sheets, animated by the game's own animEnt ----
function trlPuppet(obj, x, y, opt) {
const e = { obj, pos: obj.position, info: {}, seed: Math.random() * 10, path: [], speed: (opt && opt.speed) || 5.2, walkFps: (opt && opt.fps) || 11, fly: (opt && opt.fly) || 0 };
obj.position.copy(tw(x, y));
obj.position.y += e.fly;
scene.add(obj);
TRL.acts.push(e);
return e;
}
function trlHeroObj() {
let o;
if (!$("#w-look").hidden && lookDraft) o = lookOpts(lookDraft);
else if (hero) o = heroOpts(hero.name || "?", hero.eq, hero.look);
else o = lookOpts({ b: 0, s: 2, h: 1, hc: 4, o: 0, c: 9, t: 1, f: 1, a: 3, v: 0 });
const g = charGroup(sheetFor("hero:" + JSON.stringify(o), drawHuman, o, HERO_RES), 2.1);
heroRing(g, o.trim);
return g;
}
function trlGo(e, pts) { e.path = pts.map(([x, y]) => tw(x, y)); }
function trlPlace(e, x, y) { e.path = []; e.obj.position.copy(tw(x, y)); e.obj.position.y += e.fly; }
function trlStepActs(dt, t, real) {
for (const e of TRL.acts) {
if (e.hide) { e.obj.visible = false; continue; }
e.obj.visible = true;
let moving = false;
const goal = e.path[0];
if (goal) {
const p = e.obj.position, dx = goal.x - p.x, dz = goal.z - p.z, d = Math.hypot(dx, dz);
if (d > 0.06) { const st = Math.min(d, dt * e.speed); p.x += (dx / d) * st; p.z += (dz / d) * st; p.y = terrainY(p.x, p.z) + e.fly + (e.fly ? Math.sin(t * 5) * 0.12 : 0); e.obj.rotation.y = Math.atan2(dx, dz); moving = true; }
else e.path.shift();
}
if (e.dig && real - (e.lunge || 0) > 420) { e.lunge = real; if (Math.random() < 0.7) spawnSparks(e.obj.position.clone().add(new THREE.Vector3(0, 0.3, 0)), e.dig, 6, 2.2, 2); }
animEnt(e, t, real, moving);
if (e.lights) { const on = Math.floor(real / 160) % 2; e.lights[0].intensity = on ? 3 : 0; e.lights[1].intensity = on ? 0 : 3; }
}
}
function trlClearActs() { for (const e of TRL.acts) scene.remove(e.obj); TRL.acts = []; }
// ---- the cards (game-styled DOM) ----
const trlCard = (html, cls) => { const c = $("#w-trl-card"); c.className = "w-trl-card " + (cls || ""); c.innerHTML = html; c.hidden = !html; return c; };
let trlCapT = 0;
function trlCap(text, cls) {
const c = $("#w-trl-cap");
c.className = cls || "";
c.textContent = text || "";
c.hidden = !text;
if (text) { c.classList.remove("slam"); void c.offsetWidth; c.classList.add("slam"); }
trlCapT = performance.now();
}
function trlSub(text) { const s = $("#w-trl-sub"); s.innerHTML = text ? `<b>Herald</b>${esc(text)}` : ""; s.hidden = !text; }
const trlSfx = (k, o) => { if (OA && OA.on()) OA.sfx(k, o); };
const trlSting = (sev) => { if (OA && OA.on()) OA.roastSting(sev); };
function trlFloat(e, text, cls) { floatyAt(e.obj.position, 1.9, text, cls || "big"); }
// the garage card: the real drawGarage on a real grid snapshot, copied onto the card's canvas
function trlGarage(i) {
const G0 = TRL.data && TRL.data.grids && TRL.data.grids[i];
if (!G0) return;
GRID = G0;
const d = gDims();
if (gcan.width !== d.cw || gcan.height !== d.ch) { gcan.width = d.cw; gcan.height = d.ch; }
}
function trlDrawGarage(t) {
const cv = $("#w-trl-gc");
if (!cv || !GRID || !TRL.data || !TRL.data.grids.includes(GRID)) return;
try { drawGarage(t); } catch (e) { return; }
if (cv.width !== gcan.width || cv.height !== gcan.height) { cv.width = gcan.width; cv.height = gcan.height; }
const x = cv.getContext("2d");
x.imageSmoothingEnabled = false;
x.drawImage(gcan, 0, 0);
}
// ---- the shot list: [bars, camera rail, enter(), tick(k)] ----
// rail: { at: [x, y] tile or () => Vector3, yaw: [from, to], pitch: [from, to], dist: [from, to] }
let trlHero = null, trlDrone = null, trlCop = null, trlCar = null;
const TRL_SHOTS = [
// 1. the city
{ bars: 2, rail: { at: [30, 50], yaw: [0.2, 1.1], pitch: [1.05, 0.85], dist: [34, 26] }, in() { trlCap("OCTANE", "title"); trlCard(`<small>a game about building an AI. badly.</small>`, "tag"); trlSfx("unlock"); } },
// 2-3. you, broke
{ bars: 1, rail: { at: () => trlHero.obj.position, yaw: [0.9, 0.75], pitch: [0.5, 0.45], dist: [8, 6.5] }, in() { trlCard(""); trlPlace(trlHero, 11, 50); playEmote(trlHero, "shrug", performance.now()); trlCap("THIS IS YOU."); } },
{ bars: 1, rail: { at: () => trlHero.obj.position, yaw: [0.75, 0.55], pitch: [0.42, 0.4], dist: [5.4, 4.6] }, in() { trlCap("NET WORTH: $3 + A COUPON"); trlFloat(trlHero, "$3.50", "big no"); trlSfx("error"); }, at: [[0.75, () => trlSting(1)]] },
// 4. scavenge
{ bars: 2, rail: { at: [15, 52], yaw: [-0.5, -0.1], pitch: [0.62, 0.55], dist: [10, 8] }, in() { trlPlace(trlHero, 12, 50); trlGo(trlHero, [[14, 51], [15, 51]]); trlCap("THE PLAN: BUILD AN AI FROM GARBAGE"); },
  at: [[0.32, () => { trlHero.dig = "#ffb020"; }], [0.6, () => { trlFloat(trlHero, "+ GTX 1060 (cursed)"); trlSfx("buy"); }], [0.85, () => { trlFloat(trlHero, "+ Potato CPU", "big ok"); trlSfx("chime"); }]] },
// 5. dig up dead AI
{ bars: 1, rail: { at: [20, 15], yaw: [2.6, 2.9], pitch: [0.55, 0.5], dist: [9, 7.5] }, in() { trlHero.dig = "#22e8ff"; trlPlace(trlHero, 20, 16); trlCap("DIG UP DEAD AI"); }, at: [[0.5, () => { trlFloat(trlHero, "+ 2× RAM (haunted)"); trlSfx("egg"); }]] },
// 6. hustle at Grubbins' stall
{ bars: 1, rail: { at: [38, 52], yaw: [0.5, 0.75], pitch: [0.55, 0.5], dist: [8, 6.5] }, in() { trlHero.dig = ""; trlPlace(trlHero, 37, 53); trlCap("HUSTLE"); }, at: [[0.3, () => { sfxAt(tw(38, 51), "-$12", "small"); trlSfx("buy"); }], [0.65, () => { trlFloat(trlHero, "+5 Overclock", "big ok"); }]] },
// 7. pawn your lint
{ bars: 1, rail: { at: [85, 60], yaw: [1.35, 1.6], pitch: [0.6, 0.55], dist: [9, 7.5] }, in() { trlPlace(trlHero, 85, 61); trlCap("PAWN YOUR LINT"); }, at: [[0.35, () => { trlFloat(trlHero, "+$2 (pocket lint)", "big ok"); trlSfx("cash"); }]] },
// 8. deliveries
{ bars: 1, rail: { at: () => trlHero.obj.position, yaw: [1.4, 1.2], pitch: [0.7, 0.62], dist: [11, 9] }, in() { trlPlace(trlHero, 25, 50); trlGo(trlHero, [[28, 51], [31, 54]]); trlCap("DELIVER SKETCHY PACKAGES"); }, at: [[0.8, () => { sfxAt(tw(31, 54), "+$40", "small"); trlSfx("cash"); }]] },
// 9. the garage (real drawGarage, real grids)
{ bars: 2, rail: { at: [10, 48], yaw: [0.4, 0.6], pitch: [0.7, 0.66], dist: [12, 10] }, in() { trlPlace(trlHero, 10, 49); trlCap("BUILD RACKS IN MOM'S GARAGE"); trlGarage(0); trlCard(`<div class="w-trl-gh"><b>Mom's Garage</b><span id="w-trl-gs">0 TFLOPS</span></div><canvas id="w-trl-gc"></canvas>`, "garage"); },
  at: [[0.14, () => { trlGarage(1); trlSfx("buy"); }], [0.3, () => { trlGarage(2); trlSfx("buy"); }], [0.46, () => { trlGarage(3); trlSfx("click"); }], [0.6, () => { trlGarage(4); trlSfx("click"); }], [0.74, () => { trlGarage(5); trlSfx("milestone"); $("#w-trl-gs").textContent = "72 TFLOPS · ONLINE"; }]] },
// 10. train your first model
{ bars: 2, rail: { at: [10, 48], yaw: [0.6, 0.9], pitch: [0.8, 0.75], dist: [16, 14] }, in() { trlCap("TRAIN YOUR FIRST MODEL"); trlCard(`<div class="w-trl-lab"><small>AI LAB · TRAINING</small><b>Perceptron <i>(1958)</i></b><div class="w-trl-bar"><i id="w-trl-pb"></i></div><span id="w-trl-acc">0%</span></div>`, "lab"); trlSfx("contract"); },
  tick(k) { const pb = $("#w-trl-pb"); if (pb) pb.style.width = Math.min(100, k * 250) + "%"; const a = $("#w-trl-acc"); if (a) a.textContent = k < 0.4 ? Math.round(k * 250) + "%" : "Accuracy: 51%"; },
  at: [[0.28, () => trlSting(1)], [0.4, () => { trlCap("ACCURACY: 51%", "bad"); trlSfx("trained"); }]] },
// 11. climb real AI history
{ bars: 1, rail: { at: [78, 12], yaw: [3.6, 3.9], pitch: [0.35, 0.3], dist: [26, 22] }, in() { trlCard(""); trlCap("CLIMB REAL AI HISTORY"); },
  at: [[0.0, () => { burst2("LeNet-5"); trlSfx("levelup"); }], [0.25, () => burst2("AlexNet")], [0.45, () => trlSting(1)], [0.5, () => burst2("GPT-2")], [0.75, () => { burst2("GPT-3"); trlSfx("levelup"); }]] },
// 12. scaling-law calls
{ bars: 1, rail: { at: () => trlHero.obj.position, yaw: [0.5, 0.7], pitch: [0.55, 0.5], dist: [9, 8] }, in() { trlPlace(trlHero, 12, 51); trlHero.pose = "phone"; trlCap("MAKE REAL SCALING-LAW CALLS"); trlCard(`<small>⚖️ DECISION · CHINCHILLA RECIPE</small><p>Same compute. How do you spend it?</p><div class="w-trl-opts"><button type="button" tabindex="-1">Bigger model<br><i>280B params</i></button><button type="button" tabindex="-1" id="w-trl-pick">More data<br><i>70B · 1.4T tokens</i></button></div>`, "dec"); },
  at: [[0.55, () => { const b = $("#w-trl-pick"); if (b) { b.classList.add("on"); b.innerHTML += "<em>✓ Compute-optimal · MMLU 67.6%</em>"; } trlSfx("unlock"); }]] },
// 13. grade its homework (RLHF labels)
{ bars: 1, rail: { at: () => trlHero.obj.position, yaw: [-0.6, -0.4], pitch: [0.5, 0.46], dist: [8, 7] }, in() { trlCap("GRADE ITS HOMEWORK"); trlCard(`<small>🏷️ WHICH ANSWER IS BETTER?</small><p>"How many r's in strawberry?"</p><div class="w-trl-opts"><button type="button" tabindex="-1">Two. Final answer.</button><button type="button" tabindex="-1" id="w-trl-pick">Three: st-r-awbe-r-r-y.</button></div>`, "dec"); },
  at: [[0.5, () => { const b = $("#w-trl-pick"); if (b) { b.classList.add("on"); b.innerHTML += "<em>✓ Right (tokenization) · +0.5% quality</em>"; } trlSfx("chime"); }]] },
// 14. serve contracts
{ bars: 1, rail: { at: [78, 26], yaw: [-0.4, -0.2], pitch: [0.6, 0.55], dist: [12, 10] }, in() { trlHero.pose = ""; trlCap("SERVE CONTRACTS. GET PAID."); trlCard(`<small>📄 CONTRACT · BRAD FROM OMNIGUILD</small><p>Ghost-write 10,000 dentist emails.</p><b class="w-trl-pay">+$1,200</b>`, "dec"); },
  at: [[0.4, () => { burst2("PAID!"); trlSfx("cash"); }]] },
// 15. heat: run
{ bars: 2, rail: { at: () => trlHero.obj.position.clone().lerp(trlDrone.obj.position, 0.35), yaw: [0.15, 0.45], pitch: [0.62, 0.56], dist: [13, 11] }, in() {
  trlCard(""); trlCap("TOO MUCH HEAT?", "bad"); if (OA) OA.force("chase"); trlSfx("siren");
  $("#w-trl-heat").hidden = false; $("#w-trl").classList.add("chase");
  trlHero.speed = 6.4; trlPlace(trlHero, 30, 50); trlGo(trlHero, [[36, 49], [42, 48], [44, 44], [45, 42]]);
  trlDrone.hide = false; trlPlace(trlDrone, 27, 50); trlDrone.speed = 6.1; trlGo(trlDrone, [[36, 49], [42, 48], [44, 44]]);
  trlCop.hide = false; trlPlace(trlCop, 24, 51); trlCop.speed = 6.5; trlGo(trlCop, [[30, 50], [40, 48]]);
}, at: [[0.5, () => { trlCap("RUN.", "bad"); $("#w-trl-stars").textContent = "★★☆☆"; }]] },
// 16. hide in a dumpster
{ bars: 1, rail: { at: [45, 41], yaw: [0.6, 0.45], pitch: [0.6, 0.55], dist: [9, 7.5] }, in() { trlCap("HIDE IN A DUMPSTER"); trlPlace(trlHero, 45, 42); trlGo(trlHero, [[45, 41]]); trlPlace(trlDrone, 42, 47); trlGo(trlDrone, [[44, 43]]); trlCop.hide = true; $("#w-trl-st").textContent = "HIDING"; },
  at: [[0.3, () => { trlHero.hide = true; trlSfx("door"); }]] },
// 17. busted
{ bars: 1, rail: { at: [45, 42], yaw: [0.45, 0.35], pitch: [0.5, 0.45], dist: [7, 5.5] }, in() { trlCap("...OR GET BUSTED", "bad"); trlHero.hide = false; trlPlace(trlHero, 45, 42); trlHero.flashAt = performance.now(); trlPlace(trlDrone, 45, 43); $("#w-trl-st").textContent = "CAUGHT"; $("#w-trl-stars").textContent = "★★★☆"; shakeCam(0.4); trlSfx("hit"); },
  at: [[0.03, () => trlSting(3)], [0.2, () => { burst2("BUSTED"); trlHero.flashAt = performance.now(); }]] },
// 18. the casino
{ bars: 1, rail: { at: [59, 44], yaw: [0.15, 0.3], pitch: [0.85, 0.78], dist: [11, 9.5] }, in() {
  if (OA) OA.force("beer"); $("#w-trl-heat").hidden = true; $("#w-trl").classList.remove("chase"); trlDrone.hide = trlCop.hide = true;
  trlPlace(trlHero, 59, 45); trlCap("GAMBLE YOUR RENT"); trlCard(`<div class="w-trl-reels"><i>7</i><i>7</i><i id="w-trl-r3">?</i></div><b class="w-trl-lose" hidden>-$40</b>`, "casino"); trlSfx("reel"); },
  tick(k) { const r = $("#w-trl-r3"); if (r && k < 0.55) r.textContent = ["🍒", "7", "💎", "🤖", "🍋"][Math.floor(k * 40) % 5]; },
  at: [[0.55, () => { const r = $("#w-trl-r3"); if (r) r.textContent = "🍋"; const l = $(".w-trl-lose"); if (l) l.hidden = false; trlSfx("lose"); }]] },
// 19. drive, blast the radio
{ bars: 1, rail: { at: () => trlCar.obj.position, yaw: [2.0, 1.8], pitch: [0.6, 0.55], dist: [11, 10] }, in() { trlHero.hide = true; trlCar.hide = false; trlPlace(trlCar, 31, 50); trlGo(trlCar, [[42, 48], [49, 47]]); trlCap("DRIVE. BLAST TERRIBLE RADIO."); trlCard(`<div class="w-trl-radio">📻 <b>KHAOS FM 66.6</b><small>synth-pop bangers</small></div>`, "radio"); trlSfx("horn"); } },
// 20. the Herald
{ bars: 2, rail: { at: [24, 47], yaw: [0.3, 0.1], pitch: [0.5, 0.46], dist: [9.5, 8] }, in() { trlCar.hide = true; trlHero.hide = false; trlPlace(trlHero, 26, 48); playEmote(trlHero, "wave", performance.now()); trlCard(""); trlCap("NARRATED BY A WIZARD WHO HATES YOU"); const h = npcs.get("herald"); if (h) playEmote(h, "shrug", performance.now()); } },
// 21. the goal
{ bars: 2, rail: { at: [78, 12], yaw: [3.2, 3.5], pitch: [0.3, 0.45], dist: [30, 20] }, in() { trlHero.hide = true; trlCap("THE GOAL: A FRONTIER AI"); trlSfx("milestone"); },
  at: [[0.35, () => { trlCard(`<h2>GREMLIN is online.</h2><p>Frontier model trained on 16,384 leased H100s.<br>It asked for a raise.</p>`, "fin"); trlSfx("trained"); burst2("FRONTIER MODEL!"); }]] },
// 22. how to play
{ bars: 2, rail: { at: () => trlHero.obj.position, yaw: [0.8, 1.2], pitch: [0.85, 0.8], dist: [14, 12] }, in() {
  trlHero.hide = false; trlHero.speed = 5.2; trlPlace(trlHero, 12, 50); trlGo(trlHero, [[17, 51], [17, 54], [21, 55]]); showMarker(17, 51); trlCap("HOW TO PLAY");
  trlCard(`<ul><li>👆 <b>Tap or click</b> to walk</li><li>✊ <b>Drag</b> to turn the camera</li><li>⌨️ <b>WASD</b> works too</li><li>★ <b>Follow the tracker</b>: it always says what's next</li></ul>`, "how"); },
  at: [[0.35, () => showMarker(17, 54)], [0.65, () => showMarker(21, 55)]] },
// 23. end card
{ bars: 2, rail: { at: [30, 50], yaw: [1.1, 1.4], pitch: [0.95, 1.0], dist: [30, 34] }, in() { trlHero.hide = true; trlCap(""); trlEnd(); if (OA && OA.on()) OA.beerSting(); }, at: [[0.17, () => { trlSub("Hold my beer."); if (trlLive()) OA.speak("heraldBeer", "Hold my beer.", { force: 1 }); }]] },
];
{ let at = 0; for (const s of TRL_SHOTS) { s.t = at; s.d = s.bars * TRL_B; at += s.d; } TRL_LEN = at; }
function trlEnd() {
trlCard(`<h1>OCTANE</h1><p>Build an AI from garbage. Get roasted the whole way.</p><div class="w-trl-acts"><button type="button" class="go" data-trl="play">Play now ▶</button><button type="button" data-trl="replay">↻ Replay</button></div>`, "end");
}
// ---- the clock ----
function trlFrame(dt, t, real) {
if (!TRL.on) return false;
if (!TRL.paused && !document.hidden) TRL.t += dt;
const T = TRL.t;
// shot changes
let i = TRL_SHOTS.findIndex((s) => T >= s.t && T < s.t + s.d);
if (i < 0) i = TRL_SHOTS.length - 1;
if (i !== TRL.shot) { TRL.shot = i; TRL.fired = new Set(); try { TRL_SHOTS[i].in(); } catch (e) { /* a missing prop never stops the reel */ } }
const S = TRL_SHOTS[i], k = Math.min(1, (T - S.t) / S.d);
for (const [at, fn] of S.at || []) if (k >= at && !TRL.fired.has(at)) { TRL.fired.add(at); try { fn(); } catch (e) { /* ditto */ } }
if (S.tick) try { S.tick(k); } catch (e) { /* ditto */ }
// voice-over
while (TRL.vo < TRL_VO.length && T >= TRL_VO[TRL.vo][0]) {
const line = TRL_VO[TRL.vo][1];
TRL.vo++;
if (T - TRL_VO[TRL.vo - 1][0] < 1.2) { trlSub(line); TRL.subT = T; if (trlLive()) OA.speak("herald", line, { force: 1 }); }
}
if (TRL.subT && T - TRL.subT > 3.4) { TRL.subT = 0; trlSub(""); }
// the progress line and the ending
$("#w-trl-prog i").style.width = Math.min(100, (T / TRL_LEN) * 100) + "%";
if (T > TRL_LEN + 0.2 && !TRL.done) { TRL.done = true; if (OA) OA.force(""); }
if (T > TRL_LEN + 9 && TRL.ctx === "builder") { trlStop(); return false; }
trlStepActs(dt, t, real);
if (S.rail) {
const r = S.rail, e = trlEase(k);
const p = typeof r.at === "function" ? r.at() : tw(r.at[0], r.at[1]);
cam.x += (p.x - cam.x) * (k < 0.02 ? 1 : Math.min(1, dt * 10));
cam.z += (p.z - cam.z) * (k < 0.02 ? 1 : Math.min(1, dt * 10));
cam.yaw = r.yaw[0] + (r.yaw[1] - r.yaw[0]) * e;
cam.pitch = r.pitch[0] + (r.pitch[1] - r.pitch[0]) * e;
cam.dist = r.dist[0] + (r.dist[1] - r.dist[0]) * e;
}
if (garageOpen === false && GRID && TRL.data && TRL.data.grids.includes(GRID)) trlDrawGarage(t);
if (world.beam) world.beam.g.visible = false;
return true;
}
// ---- start and stop ----
async function trlStart(ctx) {
if (TRL.on || !scene || !LOOT) return;
if (garageOpen) closeGarage(true);
closeDlg(); closeWin(); setTab(null);
store.set("octane-trl-seen", "1");
snd.wake(); // first, while we're still inside the tap that started it
if (!TRL.data) { try { TRL.data = await fetch("/data/world-trailer.json").then((r) => r.json()); } catch (e) { TRL.data = { grids: [] }; } }
// the Herald's voice settings live in the voice pack; make sure it's loaded before he speaks
if (OA && !OA.catchphrase("herald")) { try { OA.setPack(await fetch("/data/world-audio.json").then((r) => r.json())); } catch (e) { /* captions only */ } }
if (TRL.on) return;
const me = players.get(myId);
TRL.saved = { cam: { x: cam.x, z: cam.z, yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist }, grid: GRID, meVis: me ? me.obj.visible : true, look: !$("#w-look").hidden, start: !$("#w-start").hidden };
if (me) { me.obj.visible = false; if (me.tag) me.tag.style.visibility = "hidden"; }
TRL.ctx = ctx; TRL.on = true; TRL.t = 0; TRL.shot = -1; TRL.vo = 0; TRL.done = false; TRL.paused = false;
trlClearActs();
trlHero = trlPuppet(trlHeroObj(), 11, 50);
trlDrone = trlPuppet(makeMonster("chase-drone"), 26, 50, { speed: 6, fly: 0.6 }); trlDrone.hide = true;
trlCop = trlPuppet(makeMonster("chase-car"), 22, 51, { speed: 6.5 }); trlCop.hide = true;
trlCop.lights = [new THREE.PointLight(0xff2040, 0, 7), new THREE.PointLight(0x2060ff, 0, 7)];
trlCop.lights[0].position.set(-0.4, 1.6, 0); trlCop.lights[1].position.set(0.4, 1.6, 0);
trlCop.obj.add(trlCop.lights[0], trlCop.lights[1]);
trlCar = trlPuppet(artSprite("car", THING_H.car), 31, 50, { speed: 7.5 }); trlCar.hide = true;
const box = $("#w-trl");
box.hidden = false;
box.classList.remove("chase");
$("#w-trl-heat").hidden = true;
$("#w-trl-stars").textContent = "★☆☆☆"; $("#w-trl-st").textContent = "SEEN";
document.body.classList.add("trl");
$("#w-look").hidden = true;
$("#w-start").hidden = true;
trlCap(""); trlSub(""); trlCard("");
if (OA) {
OA.voiceLock = true;
OA.hush();
for (const [, line] of TRL_VO) OA.prefetch("herald", line);
OA.prefetch("heraldBeer", "Hold my beer.");
OA.force("beer", 0.2);
}
trlSoundChip();
$("#w-trl-skip").focus({ preventScroll: true });
}
// sound is "live" once the audio context runs (it needs a tap) and nothing is muted
const trlLive = () => !!(OA && OA.G && OA.ctx && OA.ctx.state === "running" && OA.on());
function trlSoundChip() { $("#w-trl-snd").hidden = trlLive() && OA.vols.music + OA.vols.voice > 0; }
function trlStop(play) {
if (!TRL.on) return;
TRL.on = false;
trlClearActs();
trlHero = trlDrone = trlCop = trlCar = null;
const S = TRL.saved || {};
if (TRL.data && TRL.data.grids.includes(GRID)) GRID = S.grid || null;
if (S.cam) Object.assign(cam, S.cam);
const me = players.get(myId);
if (me) { me.obj.visible = S.meVis !== false; if (me.tag) me.tag.style.visibility = ""; }
$("#w-trl").hidden = true;
document.body.classList.remove("trl");
if (OA) { OA.voiceLock = false; OA.hush(); OA.force(""); }
if (S.look) { $("#w-look").hidden = false; if (!lookTimer) lookTimer = setInterval(drawLookPrev, 100); }
if (S.start) $("#w-start").hidden = false;
// "Play now": from the builder, keep the look you have and go; from the start screen, enter
if (play && S.look) $("#w-look-done").click();
else if (play && S.start && !$("#w-enter").disabled) $("#w-enter").click();
}
$("#w-trl-skip").addEventListener("click", () => trlStop(false));
$("#w-trl-play").addEventListener("click", () => trlStop(true));
$("#w-trl-snd").addEventListener("click", () => {
snd.wake();
if (OA && OA.vols.master === 0) snd.setVol(0.35);
if (OA) { const c = OA.ctx; if (c && c.state !== "running") c.resume(); OA.force(TRL.shot >= 14 && TRL.shot <= 16 ? "chase" : "beer", 0.2); }
setTimeout(trlSoundChip, 150);
});
$("#w-trl").addEventListener("pointerdown", () => setTimeout(trlSoundChip, 250));
$("#w-trl-card").addEventListener("click", (e) => {
const b = e.target.closest("[data-trl]");
if (!b) return;
if (b.dataset.trl === "play") trlStop(true);
else { const ctx = TRL.ctx; trlStop(false); trlStart(ctx); }
});
// during the trailer the keyboard belongs to it: Esc skips, nothing reaches the game
window.addEventListener("keydown", (e) => {
if (!TRL.on) return;
if (e.key === "Escape") trlStop(false);
if (e.key !== "Tab") { e.stopImmediatePropagation(); if (e.key !== "Enter" && e.key !== " ") e.preventDefault(); }
}, true);
for (const id of ["#w-look-trl", "#w-start-trl"]) { const b = $(id); if (b) b.addEventListener("click", () => trlStart(id === "#w-look-trl" ? "builder" : "start")); }
$("#w-trl-again").addEventListener("click", () => { $("#w-settings").hidden = true; trlStart("menu"); });
// Save & quit: the server writes the hero now, then we go back to the start screen.
// (It also autosaves every few seconds and when the tab closes.)
$("#w-savequit").addEventListener("click", () => {
if (!connected) return location.reload();
saveQuit = true;
$("#w-savequit").textContent = "Saving...";
send({ t: "save" });
setTimeout(() => location.reload(), 2500); // saved or not, the tab-close save still runs
});
$("#w-logout").addEventListener("click", async () => {
if (connected) send({ t: "save" });
try { await fetch("/api/account/logout", { method: "POST", credentials: "same-origin" }); } catch (e) {}
wantClose = true;
location.reload();
});
if (params.has("dbg")) window.__w.trl = { start: (c) => trlStart(c || "menu"), seek: (t) => { TRL.t = t; TRL.vo = TRL_VO.findIndex((v) => v[0] >= t); if (TRL.vo < 0) TRL.vo = TRL_VO.length; }, pause: (v) => { TRL.paused = !!v; }, get t() { return TRL.t; }, get shot() { return TRL.shot; }, get on() { return TRL.on; } };

// ---------- ambient life: pedestrians and steam ----------
const peds = [];
function buildPeds() {
const roads = (MAP.roads || []).filter((r) => r.kind !== "bridge");
const cols = ["#22e8ff", "#ff2ec4", "#a6ff2e", "#ffd23f", "#b44dff", "#ff8a3c"];
for (let i = 0; i < 10; i++) {
const r = roads[i % roads.length];
const pts = catmull(r.pts, 10);
// background crowd: muted coats, no glowing visors, so the people you can deal with pop
const o = { coat: shade(cols[i % cols.length], 0.28), pants: "#18151f", trim: shade(cols[(i + 2) % cols.length], 0.55), visor: null, skin: ["#e8b48a", "#c68a5e", "#8a5a3a", "#f0c8a0"][i % 4], hair: ["#15121e", "#5a5060", "#3a2a2a", null][i % 4], hood: i % 3 === 0 ? shade(cols[i % cols.length], 0.25) : null, bulk: [0.9, 1, 1.1, 0.95][i % 4], run: true };
const g = charGroup(sheetFor("ped:" + i, drawHuman, o, 0.9), 1.8, 0.28);
scene.add(g);
// each walks to a point on its street, then stops for a while (phone, lean, look around)
peds.push({ g, pts, u: Math.random() * (pts.length - 1), dir: 1, sp: 0.75 + Math.random() * 0.5, side: (Math.random() < 0.5 ? -1 : 1) * r.w * (0.3 + Math.random() * 0.15), seed: Math.random() * 9, stop: Math.random() * 25, pose: ["phone", "lean", "idle0"][i % 3], tgt: -1 });
}
}
const pv = new THREE.Vector3(), pv2 = new THREE.Vector3();
function stepPeds(dt, t) {
let walking = peds.filter((p) => p.stop <= 0).length;
for (const p of peds) {
const i = Math.floor(p.u), k = p.u - i;
const a = p.pts[i], b = p.pts[Math.min(p.pts.length - 1, i + 1)];
const seg = Math.max(0.01, Math.hypot(b[0] - a[0], b[1] - a[1]));
if (p.stop > 0) {
p.stop -= dt;
// at most four background walkers at once; the rest wait their turn
if (p.stop <= 0 && walking >= 4) p.stop = 2 + Math.random() * 6;
else if (p.stop <= 0) { walking++; p.tgt = Math.max(0.2, Math.min(p.pts.length - 1.2, p.u + (Math.random() < 0.5 ? -1 : 1) * (4 + Math.random() * 10))); p.dir = p.tgt > p.u ? 1 : -1; p.sp = 0.75 + Math.random() * 0.5; }
} else {
p.u += (p.dir * p.sp * dt) / seg;
if ((p.dir > 0 && p.u >= p.tgt) || (p.dir < 0 && p.u <= p.tgt) || p.u >= p.pts.length - 1.001 || p.u <= 0) { p.u = Math.max(0, Math.min(p.pts.length - 1.001, p.u)); p.stop = 8 + Math.random() * 30; p.pose = ["phone", "lean", "idle0", "hips", "phone"][Math.floor(Math.random() * 5)]; }
}
const nx = -(b[1] - a[1]) / seg, nz = (b[0] - a[0]) / seg;
const x = a[0] + (b[0] - a[0]) * k + nx * p.side, z = a[1] + (b[1] - a[1]) * k + nz * p.side;
const far = Math.hypot(x - cam.x, z - cam.z) > 40;
p.g.visible = !far;
if (far) continue;
const ch = tileAt(Math.floor(x), Math.floor(z));
const y = ch === "~" ? DECK_Y : terrainY(x, z);
p.g.position.set(x, y, z);
pv.set(x, y, z).project(camera);
pv2.set(x + (b[0] - a[0]) * p.dir, y, z + (b[1] - a[1]) * p.dir).project(camera);
if (p.stop > 0) setFrame(p.g.userData.spr, p.pose === "idle0" ? "idle" + (Math.floor(t * 2 + p.seed) % 2) : p.pose, p.flip);
else { p.flip = pv2.x < pv.x; setFrame(p.g.userData.spr, "run" + (Math.floor(t * (3 + 4 * p.sp) + p.seed) % 4), p.flip); }
}
}
const vents = [];
let puffTex = null;
function buildVents() {
const c = newCanvas(16, 16), x = c.getContext("2d");
const gr = x.createRadialGradient(8, 8, 1, 8, 8, 8); gr.addColorStop(0, "rgba(255,255,255,.9)"); gr.addColorStop(1, "rgba(255,255,255,0)");
x.fillStyle = gr; x.fillRect(0, 0, 16, 16);
puffTex = new THREE.CanvasTexture(c);
const spots = MAP.objects.filter((o) => o.art === "vent").map((o) => [o.x, o.y]);
for (let y = 3; y < MAP.h - 3; y += 2) for (let xx = 3; xx < MAP.w - 3; xx += 2) {
const d = distAt(xx, y);
if ("msy".includes(d) && legend(xx, y).walk && tileAt(xx, y) !== "b" && hash2(xx * 7, y * 3) < 0.012) spots.push([xx, y]);
}
for (const [vx, vy] of spots) vents.push({ x: vx + 0.5, z: vy + 0.5, y: terrainY(vx + 0.5, vy + 0.5), next: Math.random() * 2, puffs: [] });
}
function stepVents(dt) {
for (const v of vents) {
const near = Math.hypot(v.x - cam.x, v.z - cam.z) < 30;
v.next -= dt;
if (near && v.next <= 0) {
v.next = 0.25 + Math.random() * 0.35;
const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: puffTex, transparent: true, depthWrite: false, opacity: 0.5, color: 0xd8d0ff }));
s.position.set(v.x + (Math.random() - 0.5) * 0.3, v.y + 0.2, v.z + (Math.random() - 0.5) * 0.3);
scene.add(s);
v.puffs.push({ s, life: 0 });
}
for (const p of v.puffs) {
p.life += dt;
p.s.position.y += dt * 0.9;
p.s.position.x += dt * 0.15;
p.s.scale.setScalar(0.4 + p.life * 0.9);
p.s.material.opacity = Math.max(0, 0.45 * (1 - p.life / 1.8));
}
while (v.puffs.length && v.puffs[0].life > 1.8) { scene.remove(v.puffs[0].s); v.puffs[0].s.material.dispose(); v.puffs.shift(); }
}
}

// ---------- Herald weather gags and rooftop views ----------
let gag = null, lookoutUntil = 0, lookPrev = null;
function startGag(m) { gag = { kind: m.kind, x: m.x + 0.5, z: m.y + 0.5, until: performance.now() + (m.dur || 30) * 1000 }; if (m.kind === "lightning") snd.hit(true); }
function stepGag(real, t) {
if (lookoutUntil && real > lookoutUntil && lookPrev) { cam.dist = lookPrev.dist; cam.pitch = lookPrev.pitch; lookoutUntil = 0; lookPrev = null; }
if (!gag) return;
if (real > gag.until) { gag = null; scene.fog.density = 0.0105; if (hemi) hemi.intensity = 1.1; return; }
const near = Math.hypot(gag.x - cam.x, gag.z - cam.z) < 30;
if (!near) return;
if (gag.kind === "rain") atmo.rain = 1;
if (gag.kind === "fog") scene.fog.density = 0.06;
if (gag.kind === "lightning" && Math.random() < 0.012) { const f = $("#w-flash"); f.classList.remove("on"); void f.offsetWidth; f.classList.add("on"); snd.hit(true); hemi.intensity = 3; setTimeout(() => { hemi.intensity = 1.1; }, 120); atmo.rain = 1; }
if (gag.kind === "disco" && hemi) { hemi.color.setHSL((t * 0.8) % 1, 1, 0.6); hemi.intensity = 1.5; }
}
function lookout() {
if (!lookPrev) lookPrev = { dist: cam.dist, pitch: cam.pitch };
cam.dist = 40;
cam.pitch = 0.95;
lookoutUntil = performance.now() + 6000;
}

// ---------- easter eggs ----------
// Eighteen fragments of one hidden message (the server keeps them per hero in
// hero.eggs), real life tips the city slips you, and a few things that only
// happen if you look closely. Data: LOOT.eggs. None of it interrupts play:
// a pop, a receipt, a line in your ear. ?dbg exposes __w.egg for testing.
const EGG = { squint: 0, ghost: null, ghostTalk: 0, ghostCheck: 0, sincereT: 0, glitchNext: 4000, graf: null, grafSince: 0, fake: null, popT: 0, tipT: 0, ringT: 0, bootT: performance.now() };
function eggData() { return LOOT && LOOT.eggs; }
function eggAt() { const me = players.get(myId); return me ? { x: me.tx, y: me.ty } : null; }
function eggMine() { return (hero && hero.eggs) || null; }
function eggHas(id) { const e = eggMine(); return !!(e && e.f.includes(id)); }
function eggFragOf(id) { const D = eggData(); return D ? D.frags.find((f) => f.id === id) : null; }
function eggClaim(id) { if (connected && !eggHas(id)) send({ t: "egg", op: "saw", id }); }
function eggTipSeen(i) { const e = eggMine(); if (!e || !e.t.includes(i)) send({ t: "egg", op: "tip", i }); if (e && !e.t.includes(i)) e.t.push(i); }
function eggPickTip(fresh) {
const D = eggData(), e = eggMine(), have = new Set(e ? e.t : []);
const pool = D.tips.map((_, i) => i).filter((i) => !fresh || !have.has(i));
return (pool.length ? pool : D.tips.map((_, i) => i))[Math.floor(Math.random() * (pool.length || D.tips.length))];
}
function eggTabSync() {
const b = document.querySelector('#w-ph-tabs [data-ph="egg"]');
const e = eggMine();
if (b) b.hidden = !(e && e.f.length);
}
function eggOpenTab() { phTab = "egg"; setTab("phone"); renderPhone(); }
// a fragment landed: a glitchy pop, a low bell, and the ??? tab appears
function eggGot(m) {
if (hero) { if (!hero.eggs) hero.eggs = { f: [], t: [], end: 0 }; if (!hero.eggs.f.includes(m.id)) hero.eggs.f.push(m.id); }
const n = $("#w-egg-pop");
n.innerHTML = `<span class="k">FRAGMENT ${m.slot}/${m.total} · ${m.n} FOUND</span><span class="w">“${esc(m.text)}”</span><small>${esc(m.why || "")}</small>${m.n === 1 ? '<span class="new">Something new showed up on your phone: ???</span>' : ""}`;
n.hidden = false;
n.style.animation = "none"; void n.offsetWidth; n.style.animation = "";
n.onclick = () => { n.hidden = true; eggOpenTab(); };
clearTimeout(EGG.popT);
EGG.popT = setTimeout(() => { n.hidden = true; }, 7500);
addLog("game", `▓ Fragment ${m.slot}/${m.total}: “${esc(m.text)}” <small>(${esc(m.why || "")})</small>`);
snd.egg();
eggTabSync();
if (activeTab === "phone") renderPhone();
}
// a real life tip, printed like a receipt (or scratched, taped, whispered)
const EGG_HEAD = { vend: "VEND-O-MATIC · RECEIPT", roof: "SCRATCHED INTO THE TAR", alley: "TAPED TO THE CANDLES", phone: "THE VOICE ON THE LINE", ghost: "ELIZA SAYS", herald: "OFF THE RECORD", serial: "STAMPED ON THE CHASSIS" };
function eggTipShow(i, src, fromServer) {
const D = eggData(), tip = D && D.tips[i];
if (!tip) return;
if (fromServer) { const e = eggMine(); if (e && !e.t.includes(i)) e.t.push(i); } else eggTipSeen(i);
const n = $("#w-egg-tip");
n.innerHTML = `<span class="h">${EGG_HEAD[src] || "THE CITY SAYS"}</span>${esc(tip)}<span class="f">tip ${i + 1} of ${D.tips.length} · saved to your phone</span>`;
n.hidden = false;
n.style.animation = "none"; void n.offsetWidth; n.style.animation = "";
n.onclick = () => { n.hidden = true; };
clearTimeout(EGG.tipT);
EGG.tipT = setTimeout(() => { n.hidden = true; }, 12000);
addLog("game", `🧾 ${esc(tip)}`);
if (src === "vend") snd.click();
eggTabSync();
}
// the Herald drops the act for one sentence, then snaps right back
function eggHeraldMaybe(force) {
const D = eggData(), now = performance.now();
if (!D || earMode === "off" || !hero) return false;
if (!force && (now - EGG.bootT < 240000 || now - EGG.sincereT < 1200000 || Math.random() > 0.045)) return false;
EGG.sincereT = now;
const line = D.herald[Math.floor(Math.random() * D.herald.length)];
earLine(line);
const n = $("#w-narr");
n.classList.add("sincere");
n.innerHTML = `<b>Herald</b>${esc(line)}`;
clearTimeout(narrTimer);
narrTimer = setTimeout(() => { n.hidden = true; }, 7000);
setTimeout(() => eggClaim("herald"), 1500);
setTimeout(() => { earLine(D.snap[Math.floor(Math.random() * D.snap.length)]); roastSfx(1); }, 6200);
return true;
}
// now and then a "tip" yap is a real-life one
function eggLifeTip() {
const D = eggData();
if (!D || earMode === "off" || Math.random() > 0.14) return false;
const i = eggPickTip(true);
earLine("Real-life tip, free of charge: " + D.tips[i]);
eggTipSeen(i);
return true;
}
// ---- the angle graffiti: smeared paint unless you look at it head-on ----
function eggGraffitiTex(text, clear) {
const c = newCanvas(256, 128), x = c.getContext("2d");
if (clear) {
x.textAlign = "center"; x.textBaseline = "middle";
x.font = "900 40px Impact, 'Arial Black', sans-serif";
x.lineWidth = 7; x.strokeStyle = "#000"; x.strokeText(text, 128, 54);
x.fillStyle = "#5ef2c4"; x.fillText(text, 128, 54);
x.font = "700 13px monospace"; x.fillStyle = "#fff"; x.fillText("(you found one. there are 17 more.)", 128, 96);
} else {
// the same paint, sheared and smeared so it only reads from one spot
x.save(); x.translate(128, 64); x.transform(1, 0.55, -1.6, 1, 0, 0); x.scale(1.9, 0.45);
x.textAlign = "center"; x.textBaseline = "middle";
x.font = "900 40px Impact, 'Arial Black', sans-serif";
x.lineWidth = 7; x.strokeStyle = "#000"; x.strokeText(text, 0, 0);
x.fillStyle = "#5ef2c4"; x.fillText(text, 0, 0);
x.restore();
x.fillStyle = "rgba(255,46,196,0.6)"; for (let i = 0; i < 9; i++) x.fillRect(20 + i * 25, 20 + ((i * 37) % 70), 18, 3);
}
return nearestTex(c);
}
function eggGraffiti(o, cx, oy, cz) {
const f = eggFragOf("graffiti");
const g = new THREE.Group();
const wall = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.9, 0.25), new THREE.MeshLambertMaterial({ map: wallTexture(), emissive: 0x111111 }));
wall.position.y = 0.95;
g.add(wall);
const mk = (clear) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 1.25), new THREE.MeshBasicMaterial({ map: eggGraffitiTex(f ? f.text : "LOOK CLOSER", clear), transparent: true, depthWrite: false, opacity: clear ? 0 : 1 })); m.position.set(0, 1.0, clear ? 0.15 : 0.14); g.add(m); return m; };
const scram = mk(false), clear = mk(true);
g.position.set(cx, oy, cz);
const ry = FACE[o.face || "s"] || 0;
g.rotation.y = ry;
scene.add(g);
EGG.graf = { o, scram, clear, pos: new THREE.Vector3(cx, oy + 1, cz), nx: Math.sin(ry), nz: Math.cos(ry), legible: false };
}
function eggGraffitiClick() {
const G = EGG.graf;
if (!G || !G.legible) return false;
eggClaim("graffiti");
game("You stand exactly where the painter stood. The smear snaps into words.");
return true;
}
// ---- the loss curve has words in the noise ----
function eggLoss(cv, g, W, H, L) {
const f = eggFragOf("loss");
if (!f || L.spike || !L.cur) return;
const on = performance.now() < EGG.squint;
g.save();
g.font = on ? "bold 13px monospace" : "9px monospace";
g.fillStyle = on ? "rgba(94,242,196,0.95)" : "rgba(94,242,196,0.07)";
if (on) { g.shadowColor = "#5ef2c4"; g.shadowBlur = 8; }
g.fillText(on ? f.text : f.text.toLowerCase().split("").join(" "), on ? W * 0.3 : W * 0.42, on ? H * 0.42 : H - 7);
g.restore();
cv.title = "Squint at it";
cv.onclick = () => {
EGG.squint = performance.now() + 5000;
drawLoss(cv, L);
setTimeout(() => drawLoss(cv, L), 5100);
if (!eggHas("loss")) { game("You squint at the loss curve. The noise isn't noise."); eggClaim("loss"); }
};
}
// ---- rack serial numbers ----
function eggSerial(it) {
const D = eggData();
if (!D || !GRID) return "";
const racks = GRID.items.filter((i) => isRackK(i.k)).map((i) => i.id);
const first = racks.length && it.id === Math.min(...racks);
const h = ((it.id * 2654435761) >>> 0).toString(16).toUpperCase().padStart(8, "0");
const sn = first ? "C4LL-S0M30N3" : it.id % 3 === 0 ? D.rackSerials[(it.id / 3) % D.rackSerials.length] : `OCT-${h.slice(0, 4)}-${h.slice(4)}`;
return `<small class="w-sn" title="Serial number">S/N ${sn}</small>`;
}
function eggSerialClick(it) {
const racks = GRID.items.filter((i) => isRackK(i.k)).map((i) => i.id);
if (racks.length && it.id === Math.min(...racks)) {
game("You read the serial number twice. C4LL S0M30N3. That's not a serial number. That's advice.");
eggClaim("rack");
} else if (it.id % 3 === 0) {
const D = eggData(), sn = D.rackSerials[(it.id / 3) % D.rackSerials.length];
showToast(`S/N ${sn}. Someone at the factory had a day.`);
} else showToast("Just a serial number. Probably.");
}
// ---- the Timeline has one entry past the end of history ----
function eggTimeline(tl) {
const f = eggFragOf("timeline");
if (!f) return;
const d = el("div", "w-tl-row egg" + (eggHas("timeline") ? " on" : ""));
const show = () => { d.innerHTML = `<span class="w-tl-date">20??</span><div><b>${esc(f.text)}</b><small>You, reading this. Not a paper. Not a benchmark. The next line is yours.</small></div>`; };
if (eggHas("timeline")) show();
else d.innerHTML = `<span class="w-tl-date">20??</span><div><b>▓▓▓▓ ▓▓▓▓▓</b><small>[redacted]</small></div>`;
d.onclick = () => { d.classList.add("on"); show(); eggClaim("timeline"); };
tl.appendChild(d);
}
// ---- neon signs glitch: mostly nonsense, sometimes advice, once a fragment ----
function eggGlitch(s, word, frag, real) {
if (!s.glc) { s.glc = newCanvas(256, 64); s.glt = nearestTex(s.glc); s.orig = s.sign.material.map; }
const x = s.glc.getContext("2d");
x.clearRect(0, 0, 256, 64);
let size = 38;
x.font = `900 ${size}px "Arial Black", Impact, sans-serif`;
while (x.measureText(word).width > 236 && size > 14) { size -= 2; x.font = `900 ${size}px "Arial Black", Impact, sans-serif`; }
x.textAlign = "center"; x.textBaseline = "middle";
for (const [dx, c] of [[-3, "#ff2ec4"], [3, "#22e8ff"], [0, "#ffffff"]]) { x.fillStyle = c; x.globalAlpha = c === "#ffffff" ? 1 : 0.8; x.fillText(word, 128 + dx, 34); }
x.globalAlpha = 1;
for (let i = 0; i < 5; i++) { const y = Math.random() * 64, h = 2 + Math.random() * 6; const img = x.getImageData(0, y, 256, h); x.putImageData(img, (Math.random() - 0.5) * 24, y); }
s.glt.needsUpdate = true;
s.sign.material.map = s.glt;
s.sign.material.needsUpdate = true;
s.gl = { until: real + (frag ? 2800 : 700 + Math.random() * 600) };
if (frag) setTimeout(() => eggClaim("neon"), 900);
}
function eggFrame(real, t) {
const D = eggData();
if (!D || !camera) return;
// neon glitches near the camera
if (real > EGG.glitchNext) {
EGG.glitchNext = real + 6000 + Math.random() * 12000;
const near = dyn.neon.filter((s) => !s.dead && !s.gl && Math.hypot(s.sign.parent.position.x - cam.x, s.sign.parent.position.z - cam.z) < 24);
if (near.length) {
const s = near[Math.floor(Math.random() * near.length)];
const frag = s.text === "WET END" && !eggHas("neon") && Math.random() < 0.4;
eggGlitch(s, frag ? eggFragOf("neon").text : D.glitch[Math.floor(Math.random() * D.glitch.length)], frag, real);
}
}
for (const s of dyn.neon) {
if (!s.gl) continue;
if (real > s.gl.until) { s.sign.material.map = s.orig; s.sign.material.needsUpdate = true; s.sign.position.x = 0; s.gl = null; continue; }
s.sign.position.x = (Math.random() - 0.5) * 0.06;
s.sign.material.opacity = Math.random() < 0.15 ? 0.3 : 1;
}
// the graffiti only reads head-on
const G = EGG.graf;
if (G) {
const dx = camera.position.x - G.pos.x, dz = camera.position.z - G.pos.z, len = Math.hypot(dx, dz) || 1;
const al = (dx * G.nx + dz * G.nz) / len;
const k = Math.max(0, Math.min(1, (al - 0.955) / 0.03));
G.clear.material.opacity = k;
G.scram.material.opacity = 1 - k;
G.legible = k > 0.8 && len < 34;
const at = eggAt();
if (G.legible && at) { if (!EGG.grafSince) EGG.grafSince = real; if (real - EGG.grafSince > 1500 && !eggHas("graffiti") && Math.hypot(at.x - G.o.x, at.y - G.o.y) < 13) { EGG.grafSince = 1e15; eggClaim("graffiti"); } }
else if (EGG.grafSince < 1e15) EGG.grafSince = 0;
}
// the payphone rings for whoever is nearby
const me = eggAt();
if (me && real > EGG.ringT) {
EGG.ringT = real + 3200;
const ph = MAP.objects.find((o) => o.id === "egg-phone");
if (ph && !eggHas("phone") && Math.hypot(me.x - ph.x, me.y - ph.y) < 12) { floatyAt(new THREE.Vector3(ph.x + 0.5, terrainY(ph.x + 0.5, ph.y + 0.5), ph.y + 0.5), 2.3, "☎ RING RING", ""); snd.ring(); }
}
// the 3:33 ghost
if (real > EGG.ghostCheck) { EGG.ghostCheck = real + 1000; eggGhostSync(); }
if (EGG.ghost) {
const sp = EGG.ghost.sp;
sp.position.y = EGG.ghost.y + 0.15 + Math.sin(t * 1.3) * 0.12;
sp.material.opacity = 0.72 + Math.sin(t * 2.1) * 0.14 + (Math.random() < 0.03 ? -0.4 : 0);
if (real > (EGG.ghost.say || 0) && real - EGG.ghostTalk > 30000) { EGG.ghost.say = real + 7000; floatyAt(new THREE.Vector3(EGG.ghost.x + 0.5, EGG.ghost.y, EGG.ghost.z + 0.5), 3.0, "> HELLO?", ""); }
}
}
function eggClock() { const d = new Date(); if (EGG.fake) d.setHours(EGG.fake[0], EGG.fake[1], 30); return d; }
function eggGhostSync() {
const d = eggClock(), want = d.getHours() === 3 && d.getMinutes() === 33;
const f = eggFragOf("ghost");
if (want && !EGG.ghost && f) {
const [gx, gy] = f.at;
const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: artTex("ghost"), transparent: true, depthWrite: false, opacity: 0.8 }));
sp.center.set(0.5, 0.03);
sp.scale.set(2.8, 2.8, 1);
const y = terrainY(gx + 0.5, gy + 0.5);
sp.position.set(gx + 0.5, y, gy + 0.5);
scene.add(sp);
const light = new THREE.PointLight(0x9fffe0, 1.4, 7);
light.position.set(gx + 0.5, y + 1.4, gy + 0.5);
scene.add(light);
const pb = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial({ visible: false }));
pb.position.set(gx + 0.5, y + 1, gy + 0.5);
pb.userData = { kind: "egg", id: "ghost" };
scene.add(pb);
pickables.push(pb);
EGG.ghost = { sp, light, pb, x: gx, z: gy, y };
} else if (!want && EGG.ghost) {
const G = EGG.ghost;
scene.remove(G.sp, G.light, G.pb);
const i = pickables.indexOf(G.pb);
if (i >= 0) pickables.splice(i, 1);
EGG.ghost = null;
}
}
function eggGhostClick() {
const G = EGG.ghost, D = eggData(), me = eggAt();
if (!G || !me) return;
if (Math.hypot(me.x - G.x, me.y - G.z) > 4) { send({ t: "move", x: G.x + 1, y: G.z }); showMarker(G.x + 1, G.z); game("Something pale is standing among the dead servers. It waits for you to come closer."); return; }
if (performance.now() - EGG.ghostTalk < 20000) return;
EGG.ghostTalk = performance.now();
snd.egg();
const pos = new THREE.Vector3(G.x + 0.5, G.y, G.z + 0.5);
D.ghost.lines.forEach((line, i) => setTimeout(() => {
spawnAt(pos, 2.6, el("div", "w-bubble sincere", line), 4400);
addLog("game", `<b>${esc(D.ghost.name)}:</b> ${esc(line)}`);
if (i === 3) eggClaim("ghost");
if (i === D.ghost.lines.length - 1) eggTipShow(34, "ghost");
}, i * 4600));
}
// ---- the ??? tab ----
function renderEggTab(box) {
const D = eggData(), E = eggMine() || { f: [], t: [], end: 0 };
if (!D) return;
const got = new Set(E.f);
const n = D.frags.filter((f) => got.has(f.id)).length;
const wrap = el("div", "w-egg-box");
wrap.appendChild(el("div", "w-q-head", `??? · ${n}/${D.frags.length} fragments`));
wrap.appendChild(el("p", "w-note", n < D.frags.length ? "Pieces of something. They go in order. The city hides the rest." : "All of it. Read it slowly."));
const msg = el("div", "w-egg-msg");
msg.innerHTML = D.frags.map((f) => got.has(f.id) ? `<span>${esc(f.text)}</span>` : `<span class="no">${"▓".repeat(Math.max(3, Math.min(10, f.text.length)))}</span>`).join("");
wrap.appendChild(msg);
if (E.end) {
const bd = el("div", "w-egg-badge", "👁 " + D.ending.badge);
wrap.appendChild(bd);
const rb = el("button", "w-btn sm", "Replay the ending");
rb.type = "button";
rb.onclick = eggEnding;
wrap.appendChild(rb);
}
const ul = el("ul", "w-egg-list");
for (const f of D.frags) {
const li = el("li", got.has(f.id) ? "" : "no");
li.innerHTML = got.has(f.id) ? `<i>${f.n}</i><div><b>${esc(f.text)}</b> <small>${esc(f.found)}</small></div>` : `<i>${f.n}</i><div>${esc(f.hint)}</div>`;
ul.appendChild(li);
}
wrap.appendChild(ul);
if (E.t.length) {
wrap.appendChild(el("div", "w-q-head", `Things the city told you · ${E.t.length}/${D.tips.length}`));
const ol = el("ul", "w-egg-tips");
for (const i of E.t) if (D.tips[i]) ol.appendChild(el("li", "", D.tips[i]));
wrap.appendChild(ol);
}
box.appendChild(wrap);
}
// ---- the secret ending ----
function eggEnding() {
const D = eggData();
if (!D) return;
const box = $("#w-egg-end");
box.innerHTML = `<div class="t">${esc(D.ending.title)}</div><div class="m">${D.frags.map((f) => `<span>${esc(f.text)}</span>`).join(" ")}</div><div class="h">${esc(D.ending.herald)}</div><div class="h snap">${esc(D.ending.snap)}</div><div class="b"><span>👁 ${esc(D.ending.badge)}</span></div><button class="w-btn" type="button">Back to the city</button>`;
box.hidden = false;
snd.egg();
const spans = [...box.querySelectorAll(".m span")], hs = [...box.querySelectorAll(".h")];
const timers = [];
spans.forEach((s, i) => timers.push(setTimeout(() => s.classList.add("on"), 600 + i * 650)));
const tEnd = 600 + spans.length * 650;
timers.push(setTimeout(() => hs[0].classList.add("on"), tEnd + 1200));
timers.push(setTimeout(() => { hs[1].classList.add("on"); roastSfx(1); }, tEnd + 6000));
timers.push(setTimeout(() => { box.querySelector(".b").classList.add("on"); snd.chime(); }, tEnd + 7500));
const close = () => { timers.forEach(clearTimeout); box.hidden = true; document.removeEventListener("keydown", esc2); };
const esc2 = (e) => { if (e.key === "Escape") close(); };
document.addEventListener("keydown", esc2);
box.querySelector("button").onclick = close;
box.querySelector("button").focus();
}
if (params.has("dbg")) window.__w.egg = {
clock: (hm) => { EGG.fake = hm ? hm.split(":").map(Number) : null; EGG.ghostCheck = 0; },
herald: () => eggHeraldMaybe(true),
lifeTip: () => { const r = Math.random; Math.random = () => 0; try { return eggLifeTip(); } finally { Math.random = r; } },
glitch: (frag) => { const s = dyn.neon.find((x) => (frag ? x.text === "WET END" : true)); if (s) eggGlitch(s, frag ? eggFragOf("neon").text : "WAKE UP", !!frag, performance.now()); return s && s.text; },
give: (ids) => send({ t: "egg", op: "dbg", ids }),
reset: () => send({ t: "egg", op: "dbgreset" }),
end: () => eggEnding(),
tab: () => eggOpenTab(),
get state() { return Object.assign({}, EGG, { mine: eggMine() }); },
};

async function boot() {
document.title = GAME_NAME + " | Solos Gems";
$("#w-title").textContent = GAME_NAME;
const nameIn = $("#w-start-name");
nameIn.value = store.get(NAME_KEY) || "";
try {
const [map, loot, econ] = await Promise.all([fetch("/data/world-map.json", { cache: "no-cache" }).then((r) => r.json()), fetch("/data/world-loot.json", { cache: "no-cache" }).then((r) => r.json()), fetch("/data/world-econ.json", { cache: "no-cache" }).then((r) => r.json())]);
MAP = map;
LOOT = loot;
ECON = econ;
for (const [id, it] of Object.entries(LOOT.items)) ITEMS[id] = Object.assign({ id }, it);
} catch (e) {
$("#w-enter").textContent = "The world failed to load. Refresh?";
return;
}
try {
const r = await fetch("/api/account/me", { credentials: "same-origin" });
const j = await r.json();
account = j && j.user;
$("#w-logout").hidden = !account || !!slot;
} catch (e) {}
let needAcct = false;
const who = $("#w-start-who");
if (slot) {
who.innerHTML = `Test slot <b>${esc(slot)}</b>: a guest hero saved in this browser${account ? ` (your account, ${esc(account)}, isn't touched)` : ""}.`;
} else if (account) {
who.innerHTML = `Playing as <b>${esc(account)}</b>. Your hero saves to your account, on any device. <a href="#" id="w-acct-out">Log out</a>`;
$("#w-start-name-row").hidden = true;
$("#w-acct-out").onclick = async (e) => { e.preventDefault(); try { await fetch("/api/account/logout", { method: "POST", credentials: "same-origin" }); } catch (err) {} location.reload(); };
} else {
// Everyone plays on an account: one username + password box. A new name makes the
// account (and takes this browser's old guest hero along); a known one logs in.
needAcct = true;
$("#w-start-name-row").hidden = true;
who.innerHTML = `<form id="w-acct" autocomplete="on" onsubmit="return false">
<input id="w-acct-u" name="username" maxlength="20" autocomplete="username" placeholder="Username" required>
<input id="w-acct-p" name="password" type="password" maxlength="128" autocomplete="current-password" placeholder="Password (8+ characters)" required>
<div id="w-acct-msg" role="status">New name? That's your account. Same name + password next time, on any device.</div>
</form>`;
}
if (typeof THREE === "undefined") { $("#w-enter").textContent = "3D failed to load. Refresh?"; return; }
try {
initScene();
} catch (e) {
$("#w-enter").textContent = "Your browser can't draw 3D (WebGL). Sorry!";
return;
}
buildNpcs();
buildPeds();
buildVents();
buildMiniBase();
requestAnimationFrame(frame);
const btn = $("#w-enter");
btn.disabled = false;
btn.textContent = "Play " + GAME_NAME;
$("#w-start-trl").disabled = false;
const go = async () => {
if (btn.disabled) return;
if (needAcct) {
const u = $("#w-acct-u").value.trim(), pw = $("#w-acct-p").value, msg = $("#w-acct-msg");
if (!u || !pw) { msg.textContent = "Pick a username and a password first."; (u ? $("#w-acct-p") : $("#w-acct-u")).focus(); return; }
btn.disabled = true;
btn.textContent = "Signing in...";
try {
const r = await fetch("/api/account/enter", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: u, password: pw }) });
const j = await r.json();
if (!r.ok || !j.user) throw new Error(j.error || "That didn't work. Try again.");
msg.textContent = j.created ? `Account made. Welcome, ${j.user}.` : `Welcome back, ${j.user}.`;
freshAcct = !!j.created;
needAcct = false;
} catch (err) {
msg.textContent = err.message && !/fetch|JSON/i.test(err.message) ? err.message : "Couldn't reach the server. Try again.";
btn.disabled = false;
btn.textContent = "Play " + GAME_NAME;
return;
}
}
btn.disabled = true;
btn.textContent = "Entering...";
connect();
setTimeout(() => { if (!connected) { btn.disabled = false; btn.textContent = "Try again"; } }, 8000);
};
btn.addEventListener("click", go);
nameIn.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
for (const id of ["#w-acct-u", "#w-acct-p"]) { const f = $(id); if (f) f.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); }); }
}
boot();
})();
