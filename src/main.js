import * as THREE from 'three';
import { MMDLoader } from 'three/addons/loaders/MMDLoader.js';
import { MMDAnimationHelper } from 'three/addons/animation/MMDAnimationHelper.js';
import { AssetBag, ingest, dirName } from './assets.js';
import { Avatar, solveTwoBone } from './avatar.js';
import { Input } from './input.js';
import { FloorMap } from './floor.js';
import { CamPath } from './campath.js';
import { Editor } from './editor.js';
import { VrMenu } from './vrmenu.js';
import { Library } from './library.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const MMD_UNIT_M = 0.08; // 1 MMD unit ~ 8 cm
const REAL_K = 1 / MMD_UNIT_M; // world units per metre at "real size"
const MODES = ['walk', 'fly', 'avatar', 'dance', 'edit'];
const MODE_LABEL = {
  walk: 'Immersive viewer', fly: 'Spectator (fly)', avatar: 'Avatar', dance: 'Character eye POV', edit: 'Editor', camera: 'Camera path',
};

// ---------------------------------------------------------------- settings / UI
const S = {
  mode: 'walk', physics: true, loop: true, hideHead: true, turn: 'snap', speed: 1.6, flySpeed: 5,
  vignette: 0.5, scaleMode: 'real', scaleMul: 1, eyeCm: 0, smooth: 90, yawFollow: false, fbScale: 1,
  limbPlus: false, limbMirror: false, mrStage: false, libUrl: '',
};
const UI_IDS = Object.keys(S);
try { Object.assign(S, JSON.parse(localStorage.getItem('mmdvr.settings') || '{}')); } catch { /* ignore */ }
if (!MODES.includes(S.mode)) S.mode = 'walk';
function writeUI() {
  for (const id of UI_IDS) {
    const el = $(id); if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!S[id]; else el.value = S[id];
  }
}
function readUI() {
  for (const id of UI_IDS) {
    const el = $(id); if (!el) continue;
    if (el.type === 'checkbox') S[id] = el.checked;
    else if (el.type === 'number' || el.type === 'range' || id === 'fbScale') S[id] = parseFloat(el.value) || 0;
    else S[id] = el.value;
  }
  try { localStorage.setItem('mmdvr.settings', JSON.stringify(S)); } catch { /* ignore */ }
}
writeUI();
function log(msg, cls = '') {
  const el = $('log');
  const line = document.createElement('div');
  if (cls) line.className = cls;
  line.textContent = msg;
  el.appendChild(line);
  el.scrollTop = el.scrollHeight;
  console.log('[vr]', msg);
}

// ---------------------------------------------------------------- three.js setup
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation(1);

const scene = new THREE.Scene();
const BG = new THREE.Color(0xa9bfd4);
const FOG = new THREE.Fog(0xa9bfd4, 300, 1500);
scene.background = BG;
scene.fog = FOG;
scene.add(new THREE.AmbientLight(0xffffff, 1.1));
const sun = new THREE.DirectionalLight(0xfff2e0, 1.6);
sun.position.set(-40, 90, 60);
scene.add(sun);

const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshLambertMaterial({ color: 0x7f8c99 }));
ground.rotation.x = -Math.PI / 2;
scene.add(ground);
const grid = new THREE.GridHelper(800, 100, 0x4a5866, 0x66798a);
grid.position.y = 0.03;
scene.add(grid);

const dolly = new THREE.Group(); // the player's playspace; scale = world units per real metre
scene.add(dolly);
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.04, 1200);
dolly.add(camera);

// controllers: grips carry the hand pose; a small marker shows where each hand is
const grips = [0, 1].map((i) => {
  const g = renderer.xr.getControllerGrip(i);
  g.userData = { hand: null, connected: false };
  g.addEventListener('connected', (e) => { g.userData.hand = e.data.handedness; g.userData.connected = true; });
  g.addEventListener('disconnected', () => { g.userData.connected = false; });
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.035, 0.11), new THREE.MeshBasicMaterial({ color: i ? 0xff9ec4 : 0x7cc4ff }));
  m.position.z = 0.03;
  g.add(m);
  dolly.add(g);
  return g;
});

// target-ray spaces: used to point at the in-VR menu
const rayCtl = [0, 1].map((i) => {
  const r = renderer.xr.getController(i);
  r.userData = { hand: null, connected: false };
  r.addEventListener('connected', (e) => { r.userData.hand = e.data.handedness; r.userData.connected = true; });
  r.addEventListener('disconnected', () => { r.userData.connected = false; });
  dolly.add(r);
  return r;
});

const vignette = new THREE.Mesh(
  new THREE.PlaneGeometry(1.2, 1.2),
  new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    uniforms: { uS: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader: 'varying vec2 vUv; uniform float uS; void main(){ float d=length(vUv-0.5)*2.0; float inner=mix(1.1,0.3,uS); float a=smoothstep(inner,inner+0.3,d); gl_FragColor=vec4(0.0,0.0,0.0,a*step(0.001,uS)); }',
  }),
);
vignette.position.z = -0.3;
vignette.renderOrder = 999;
vignette.frustumCulled = false;
camera.add(vignette);

const toastCanvas = document.createElement('canvas');
toastCanvas.width = 768; toastCanvas.height = 128;
const toastTex = new THREE.CanvasTexture(toastCanvas);
const toastMesh = new THREE.Mesh(
  new THREE.PlaneGeometry(0.6, 0.1),
  new THREE.MeshBasicMaterial({ map: toastTex, transparent: true, depthTest: false, opacity: 0 }),
);
toastMesh.position.set(0, -0.16, -0.7);
toastMesh.renderOrder = 1000;
camera.add(toastMesh);
let toastT = 0;
function toast(text) {
  const c = toastCanvas.getContext('2d');
  c.clearRect(0, 0, 768, 128);
  c.fillStyle = 'rgba(10,14,20,0.78)';
  c.beginPath(); c.roundRect(4, 14, 760, 100, 24); c.fill();
  c.fillStyle = '#fff'; c.font = '600 42px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText(text, 384, 66, 730);
  toastTex.needsUpdate = true;
  toastT = 2.4;
}

// ---------------------------------------------------------------- world state
const bag = new AssetBag();
const world = { chars: [], props: [], player: null, floor: new FloorMap(), camPath: null, audio: null, audioKey: '', loading: false, reloadAll: false };
let ammoReady = null;
let passthrough = false; // mixed-reality session: real room visible behind the cast
const player = { pos: new THREE.Vector3(), y: 0, yaw: 0, vy: 0, crouch: 0, crouchToggled: false, sprint: false, bodyYaw: 0, pitch: 0, grounded: true };
const state = {
  playing: false, t: 0, standEye: 1.6, calib: null, eyeS: new THREE.Vector3(), eyeInit: false,
  home: new THREE.Vector2(), prevMode: 'walk', camRef: new THREE.Quaternion(), camHave: false,
};
const input = new Input(renderer, canvas);
const povChar = () => world.player || world.chars[0] || null;

function loadAmmo() {
  if (!ammoReady) {
    ammoReady = (typeof window.Ammo === 'function' ? window.Ammo() : Promise.reject(new Error('ammo.js missing')))
      .then((lib) => { window.Ammo = lib; return true; })
      .catch((e) => { log('Physics engine failed to load: ' + e.message, 'warn'); return false; });
  }
  return ammoReady;
}

// ---------------------------------------------------------------- cast UI
const castEl = $('cast');
function optionList(items, none) {
  const o = [];
  if (none !== undefined) o.push(`<option value="">${none}</option>`);
  for (const it of items) o.push(`<option value="${it.key.replace(/"/g, '&quot;')}">${it.path.replace(/</g, '&lt;')}</option>`);
  return o.join('');
}
function addRow(init = {}, quiet = false) {
  const row = document.createElement('div');
  row.className = 'castrow';
  row.innerHTML = `
    <div class="r1"><select class="m"></select><button class="hd" title="Visible – click to hide">👁</button><button class="rm" title="Remove">×</button></div>
    <div class="r2">
      <select class="role"><option value="npc">NPC</option><option value="player">Player</option><option value="prop">Stage / prop</option></select>
      <select class="mo" title="Dance (VMD) for this character"></select>
    </div>
    <div class="r2"><select class="po" title="Pose (VPD)"></select><label class="wl"><input type="checkbox" class="wa"> wander</label></div>`;
  castEl.appendChild(row);
  fillRow(row);
  if (init.model) row.querySelector('.m').value = init.model;
  row.querySelector('.role').value = init.role || 'npc';
  if (init.motion) row.querySelector('.mo').value = init.motion;
  row.querySelector('.wa').checked = !!init.wander;
  row.querySelector('.rm').onclick = () => { row.remove(); scheduleSync(); };
  row.querySelector('.hd').onclick = () => {
    const e = allEntries().find((x) => x.row === row);
    const hide = row.dataset.hidden !== '1';
    if (e) applyHidden(e, hide);
    else { row.dataset.hidden = hide ? '1' : ''; row.querySelector('.hd').textContent = hide ? '🚫' : '👁'; }
  };
  row.querySelector('.role').addEventListener('change', (e) => {
    if (e.target.value === 'player') for (const r of castEl.children) if (r !== row && r.querySelector('.role').value === 'player') r.querySelector('.role').value = 'npc';
  });
  for (const sel of ['.m', '.role', '.mo', '.po', '.wa']) row.querySelector(sel).addEventListener('change', scheduleSync);
  if (!quiet) scheduleSync();
  return row;
}
function fillRow(row) {
  const keep = (sel) => sel.value;
  const set = (sel, html) => { const v = keep(sel); sel.innerHTML = html; if ([...sel.options].some((o) => o.value === v)) sel.value = v; };
  set(row.querySelector('.m'), optionList(bag.list('model')));
  set(row.querySelector('.mo'), optionList(bag.list('motion'), 'No dance'));
  set(row.querySelector('.po'), optionList(bag.list('pose'), 'No pose'));
}
function readCast() {
  return [...castEl.children].map((r) => ({
    model: r.querySelector('.m').value, role: r.querySelector('.role').value,
    motion: r.querySelector('.mo').value, pose: r.querySelector('.po').value, wander: r.querySelector('.wa').checked, row: r,
  })).filter((c) => c.model);
}
function refreshLists() {
  const models = bag.list('model'), motions = bag.list('motion'), audios = bag.list('audio');
  for (const r of castEl.children) fillRow(r);
  const sa = $('selAudio');
  const prevAudio = sa.value;
  sa.innerHTML = optionList(audios, 'No audio');
  sa.value = [...sa.options].some((o) => o.value === prevAudio) && prevAudio ? prevAudio : (audios.length ? audios[0].key : '');
  // camera path list: every VMD can be tried as a camera
  const cl = $('camList');
  cl.innerHTML = '';
  for (const m of motions) {
    const b = document.createElement('button');
    b.className = 'camitem';
    b.textContent = '🎥 ' + m.path;
    b.onclick = () => startCamPath(m);
    cl.appendChild(b);
  }
  if (!motions.length) cl.innerHTML = '<div class="sub">Add a VMD with camera frames to use it as a camera path.</div>';
  $('load').disabled = models.length === 0;
  $('addRow').disabled = models.length === 0;
  log(`${bag.size} files: ${models.length} model(s), ${motions.length} motion(s)`);
}

// ---------------------------------------------------------------- loading
// Meshes without morph targets must not advertise any, or the toon shader fails to compile.
function sanitize(mesh) {
  const g = mesh.geometry;
  const has = g.morphAttributes && g.morphAttributes.position && g.morphAttributes.position.length;
  if (!has) {
    g.morphAttributes = {};
    delete mesh.morphTargetInfluences;
    delete mesh.morphTargetDictionary;
    for (const m of [].concat(mesh.material)) { m.morphTargets = false; m.needsUpdate = true; }
  }
}
const promisify = (fn) => new Promise((res, rej) => fn(res, undefined, rej));

function killMesh(o) {
  if (!o) return;
  scene.remove(o);
  o.geometry?.dispose();
  for (const m of [].concat(o.material || [])) { m.map?.dispose(); m.dispose(); }
}

function disposeWorld() {
  if (world.audio) { world.audio.pause(); world.audio = null; }
  world.audioKey = '';
  for (const c of world.chars) { try { c.helper.remove(c.mesh); } catch { /* ignore */ } killMesh(c.mesh); }
  for (const p of world.props) killMesh(p.mesh);
  world.chars = []; world.props = []; world.player = null; world.camPath = null;
  world.floor.clear();
  editor.clearHistory();
}

function removeEntry(e) {
  if (e.isChar) {
    try { e.helper.remove(e.mesh); } catch { /* ignore */ }
    world.chars = world.chars.filter((c) => c !== e);
    if (world.player === e) world.player = null;
  } else {
    world.props = world.props.filter((p) => p !== e);
  }
  killMesh(e.mesh);
}

/** Loads one cast row into the scene and returns the new entry (character or stage/prop). */
async function loadEntry(spec, physicsAllowed) {
  const entry = bag.list('model').find((e) => e.key === spec.model);
  if (!entry) return null;
  log('Loading ' + entry.name + '…');
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((u) => bag.resolve(u));
  const loader = new MMDLoader(manager);
  loader.setResourcePath('res://' + dirName(entry.path));
  const mesh = await promisify((ok, p, err) => loader.load(bag.urlFor(entry.key), ok, p, err));
  mesh.name = entry.name;
  sanitize(mesh);
  const sig = [spec.model, spec.role === 'prop' ? 'prop' : 'char', spec.pose || ''].join('|');
  if (spec.role === 'prop') {
    scene.add(mesh);
    const p = { name: entry.name, mesh, row: spec.row, sig, isChar: false, hidden: false };
    world.props.push(p);
    return p;
  }
  const avatar = new Avatar(mesh);
  let clip = null;
  if (spec.motion) clip = await promisify((ok, p, err) => loader.loadAnimation(bag.urlFor(spec.motion), mesh, ok, p, err));
  // place new characters to the right of the existing ones
  const x = world.chars.length ? Math.max(...world.chars.map((c) => c.pos.x)) + 14 : 0;
  mesh.position.set(x, 0, 0);
  mesh.rotation.y = 0; // faces +Z
  const helper = new MMDAnimationHelper({ afterglow: 0 });
  try {
    helper.add(mesh, { animation: clip || undefined, physics: physicsAllowed, warmup: 60 });
  } catch (e) {
    log('Physics setup failed for ' + entry.name + ' (' + e.message + '), continuing without', 'warn');
    helper.add(mesh, { animation: clip || undefined, physics: false });
  }
  if (spec.pose && !clip) {
    const vpd = await promisify((ok, p, err) => loader.loadVPD(bag.urlFor(spec.pose), false, ok, p, err));
    helper.pose(mesh, vpd);
  }
  scene.add(mesh);
  const c = {
    name: entry.name, mesh, avatar, helper, clip, motionKey: spec.motion || '', wander: spec.wander, row: spec.row, scaled: false,
    sig, isChar: true, hidden: false,
    pos: new THREE.Vector3(x, 0, 0), yaw: Math.PI, speed: 0, ai: { target: null, wait: 1 + Math.random() * 2, home: new THREE.Vector3(x, 0, 0) },
  };
  world.chars.push(c);
  return c;
}

const rowSig = (s) => [s.model, s.role === 'prop' ? 'prop' : 'char', s.pose || ''].join('|');
const allEntries = () => [...world.chars, ...world.props];

const effHidden = (e) => e.hidden || (passthrough && !e.isChar && !S.mrStage);
const visibleProps = () => world.props.filter((p) => !effHidden(p));
function updateGround() { ground.visible = grid.visible = !passthrough && !visibleProps().length; }
function refreshStageVis() {
  for (const p of world.props) p.mesh.visible = !effHidden(p);
  world.floor.setMeshes(visibleProps().map((p) => p.mesh));
  updateGround();
}
function applyHidden(e, hidden) {
  e.hidden = hidden;
  e.mesh.visible = !effHidden(e);
  if (e.row) {
    e.row.dataset.hidden = hidden ? '1' : '';
    const b = e.row.querySelector('.hd');
    if (b) { b.textContent = hidden ? '🚫' : '👁'; b.title = hidden ? 'Hidden – click to show' : 'Visible – click to hide'; }
  }
  if (!e.isChar) refreshStageVis();
}
function toggleHidden(e) { applyHidden(e, !e.hidden); toast((e.hidden ? 'Hidden: ' : 'Shown: ') + e.name); }

let syncRun = null, syncAgain = false;
/** Makes the scene match the cast rows (add / remove / swap / motion / role / hide). Safe to call at any time. */
function syncCast() {
  syncAgain = true;
  if (!syncRun) {
    syncRun = (async () => { try { while (syncAgain) { syncAgain = false; await syncOnce(); } } finally { syncRun = null; } })();
  }
  return syncRun;
}
let syncTimer = 0;
function scheduleSync() { clearTimeout(syncTimer); syncTimer = setTimeout(syncCast, 150); }

async function syncOnce() {
  world.loading = true;
  $('load').disabled = true;
  try {
    if (world.reloadAll) { world.reloadAll = false; disposeWorld(); bag.missing.clear(); }
    const specs = readCast();
    const hadChars = world.chars.length;
    const rows = new Set(specs.map((s) => s.row));
    // remove entries whose row is gone or whose model / kind / pose changed
    for (const e of allEntries()) {
      const spec = specs.find((s) => s.row === e.row);
      if (!spec || rowSig(spec) !== e.sig) removeEntry(e);
    }
    void rows;
    const physicsAllowed = S.physics ? await loadAmmo() : false;
    world.physicsOn = physicsAllowed;
    for (const spec of specs) {
      if (allEntries().some((e) => e.row === spec.row)) continue;
      try {
        await loadEntry(spec, physicsAllowed);
      } catch (err) {
        console.error(err);
        log('Load failed for ' + spec.model.split('/').pop() + ': ' + (err && err.message ? err.message : err), 'warn');
      }
    }
    // update existing entries from their rows
    for (const spec of specs) {
      const e = allEntries().find((x) => x.row === spec.row);
      if (!e) continue;
      applyHidden(e, spec.row.dataset.hidden === '1');
      if (e.isChar) {
        e.wander = spec.wander;
        if ((spec.motion || '') !== e.motionKey) await assignMotion(e, spec.motion || '');
      }
    }
    // who is the player
    const wantPlayer = specs.find((s) => s.role === 'player' && world.chars.some((c) => c.row === s.row));
    const prevPlayer = world.player;
    if (wantPlayer) world.player = world.chars.find((c) => c.row === wantPlayer.row);
    if (!world.player && world.chars.length) world.player = world.chars[0];

    const audioKey = $('selAudio').value;
    if (audioKey !== (world.audioKey || '')) {
      if (world.audio) { world.audio.pause(); world.audio = null; }
      world.audioKey = audioKey;
      if (audioKey) { world.audio = new Audio(bag.urlFor(audioKey)); world.audio.preload = 'auto'; }
    }

    refreshStageVis();
    for (const c of world.chars) if (!c.placed) { c.pos.y = floorY(c.pos.x, c.pos.z, 200) ?? 0; c.ai.home.copy(c.pos); }
    for (const c of world.chars) c.placed = true;

    if (!hadChars || world.player !== prevPlayer) {
      if (!hadChars) { state.playing = world.chars.some((c) => c.clip); state.t = 0; }
      setupModeVisuals();
      respawn();
    } else setupModeVisuals();
    $('enterVR').disabled = !xrSupported;
    $('enterAR').disabled = !arSupported;
    log(`Ready: ${world.chars.length} character(s), ${world.props.length} stage/prop(s)` + (bag.missing.size ? `; ${bag.missing.size} texture(s) not found` : ''), 'ok');
    if (!hadChars) toast(MODE_LABEL[S.mode]);
  } catch (e) {
    console.error(e);
    log('Load failed: ' + (e && e.message ? e.message : e), 'warn');
  } finally {
    world.loading = false;
    $('load').disabled = bag.list('model').length === 0;
  }
}

/** Full reload of every row (the "Load / reload cast" button). */
async function loadScene() {
  readUI();
  if (!readCast().length) {
    const m = bag.list('model')[0];
    if (!m) { log('No model', 'warn'); return; }
    addRow({ model: m.key, role: 'player', motion: bag.list('motion')[0]?.key }, true);
  }
  world.reloadAll = true;
  return syncCast();
}

function floorY(x, z, maxY) {
  if (world.floor.empty) return 0;
  return world.floor.height(x, z, maxY);
}

// ---------------------------------------------------------------- camera path
async function startCamPath(entry) {
  try {
    const manager = new THREE.LoadingManager();
    const loader = new MMDLoader(manager);
    const vmd = await promisify((ok, p, err) => loader.loadVMD(bag.urlFor(entry.key), ok, p, err));
    const cp = new CamPath(vmd, loader.animationBuilder, entry.name);
    if (!cp.valid) { log(entry.name + ' has no camera frames', 'warn'); toast('No camera track'); return; }
    world.camPath = cp;
    log(`Camera path: ${entry.name} (${cp.count} keys, ${cp.duration.toFixed(1)} s)`, 'ok');
    enterCamera();
  } catch (e) { log('Camera VMD failed: ' + e.message, 'warn'); }
}
function enterCamera() {
  if (!world.camPath) { toast('Pick a camera VMD first'); return; }
  if (S.mode !== 'camera') state.prevMode = S.mode;
  restartMotion();
  state.camHave = false;
  setMode('camera');
  state.playing = true; // the camera track runs even when no character has a dance
}
function exitCamera() {
  camera.fov = 72; camera.updateProjectionMatrix();
  setMode(state.prevMode || 'walk');
}

// ---------------------------------------------------------------- modes & scale
function worldScale() {
  const mul = S.scaleMul || 1;
  const pc = povChar();
  if (!pc) return REAL_K * mul;
  if (passthrough && S.mode !== 'avatar' && S.mode !== 'dance') return REAL_K * mul; // the room is real, so the cast is too
  const fit = S.mode === 'avatar' || S.mode === 'dance' || (S.scaleMode === 'fit' && S.mode !== 'camera');
  if (fit) return (pc.avatar.eyeHeight * pc.mesh.scale.x / state.standEye) * mul;
  return REAL_K * mul;
}

function setupModeVisuals() {
  const pc = povChar();
  for (const c of world.chars) {
    c.avatar.setHeadHidden(S.hideHead && c === pc && (S.mode === 'avatar' || S.mode === 'dance'));
  }
  editor.setActive(S.mode === 'edit');
  state.eyeInit = false;
  state.home.set(camera.position.x, camera.position.z);
  resetPhysics();
}

function resetPhysics() {
  for (const c of world.chars) {
    const o = c.helper.objects.get(c.mesh);
    if (o && o.physics && !c.scaled) o.physics.reset();
  }
}

function respawn() {
  const k = worldScale();
  player.vy = 0; player.crouchToggled = false; player.crouch = 0;
  const pc = povChar();
  if (S.mode === 'avatar' && pc) {
    player.pos.set(pc.pos.x, 0, pc.pos.z); player.y = pc.pos.y; player.yaw = player.bodyYaw = pc.yaw;
  } else {
    const cx = world.chars.length ? world.chars.reduce((a, c) => a + c.pos.x, 0) / world.chars.length : 0;
    const cz = world.chars.length ? world.chars[0].pos.z : 0;
    player.pos.set(cx, 0, cz + (passthrough ? 1.6 : 2.4) * k); player.yaw = 0;
    player.y = floorY(player.pos.x, player.pos.z, 200) ?? 0;
  }
  state.eyeInit = false;
  resetPhysics();
}

function setMode(m, announce = true) {
  readUI();
  const prev = S.mode;
  S.mode = m;
  if ($('mode') && MODES.includes(m)) $('mode').value = m;
  try { localStorage.setItem('mmdvr.settings', JSON.stringify({ ...S, mode: MODES.includes(m) ? m : prev })); } catch { /* ignore */ }
  if (m === 'avatar' && prev !== 'avatar') respawn();
  if (prev === 'avatar' && m !== 'avatar' && povChar()) {
    // leave the character where it stands
    const pc = povChar();
    pc.pos.set(pc.mesh.position.x, pc.mesh.position.y, pc.mesh.position.z);
    pc.yaw = player.bodyYaw;
  }
  if (m === 'camera') state.camHave = false;
  setupModeVisuals();
  if (announce) toast(MODE_LABEL[m]);
}

// ---------------------------------------------------------------- calibration
function startCalibration() {
  if (S.eyeCm > 0) { state.standEye = S.eyeCm / 100; return; }
  state.calib = { n: 0, sum: 0 };
}
function stepCalibration() {
  const c = state.calib;
  if (!c) return;
  const y = camera.position.y;
  if (y > 0.5) { c.sum += y; c.n++; }
  if (c.n >= 40) {
    state.standEye = clamp(c.sum / c.n, 0.9, 2.15);
    state.calib = null;
    toast(`Height ${(state.standEye * 100).toFixed(0)} cm`);
    log(`Calibrated standing eye height: ${(state.standEye * 100).toFixed(0)} cm`);
  }
}

// ---------------------------------------------------------------- hands
const _m4 = new THREE.Matrix4();
const _s = new THREE.Vector3();
function handPose(side) {
  const fake = input.fakePoses && input.fakePoses[side];
  if (fake) return { present: true, pos: fake.pos.clone(), quat: (fake.quat || new THREE.Quaternion()).clone() };
  const g = grips.find((x) => x.userData.hand === side && x.userData.connected);
  if (!g || !renderer.xr.isPresenting) return { present: false, pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
  dolly.updateMatrixWorld(true);
  _m4.multiplyMatrices(dolly.matrixWorld, g.matrix);
  const pos = new THREE.Vector3(), quat = new THREE.Quaternion();
  _m4.decompose(pos, quat, _s);
  return { present: true, pos, quat };
}

function handRay(side) {
  const fake = input.fakeRays && input.fakeRays[side];
  if (fake) return { present: true, origin: fake.origin.clone(), dir: fake.dir.clone().normalize() };
  const r = rayCtl.find((x) => x.userData.hand === side && x.userData.connected);
  if (!r || !renderer.xr.isPresenting) return { present: false, origin: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, -1) };
  dolly.updateMatrixWorld(true);
  _m4.multiplyMatrices(dolly.matrixWorld, r.matrix);
  const origin = new THREE.Vector3(), quat = new THREE.Quaternion();
  _m4.decompose(origin, quat, _s);
  return { present: true, origin, dir: new THREE.Vector3(0, 0, -1).applyQuaternion(quat) };
}

// ---------------------------------------------------------------- editor
function afterPose(c) {
  c.mesh.updateMatrixWorld(true);
  c.helper.objects.get(c.mesh).grantSolver?.update();
  c.mesh.updateMatrixWorld(true);
}
const editor = new Editor({
  scene,
  k: () => dolly.scale.x,
  chars: () => world.chars.filter((c) => !c.hidden),
  props: () => world.props.filter((p) => !p.hidden),
  handPose,
  afterPose,
  toast,
  opts: () => ({ plus: S.limbPlus, mirror: S.limbMirror }),
  haptic: (side, a, ms) => input.haptic(side, a, ms),
  changed: () => { if (menu.isOpen) menu.refresh(); },
  disablePhysics: (c) => { c.helper.enable('physics', false); toast('Resized – physics off for ' + c.name); },
  released: (o) => {
    if (o.kind === 'prop') world.floor.rebuild();
    else if (!o.char.scaled) { const ob = o.char.helper.objects.get(o.char.mesh); ob?.physics?.reset(); }
  },
});

// ---------------------------------------------------------------- timeline / audio
function maxDuration() {
  let d = 0;
  for (const c of world.chars) if (c.clip) d = Math.max(d, c.clip.duration);
  if (S.mode === 'camera' && world.camPath) d = Math.max(d, world.camPath.duration);
  return d;
}
function mixerOf(c) { return c.helper.objects.get(c.mesh).mixer; }

function restartMotion() {
  state.t = 0;
  for (const c of world.chars) mixerOf(c)?.setTime(0);
  if (world.audio) world.audio.currentTime = 0;
  resetPhysics();
  state.playing = maxDuration() > 0;
}

function stepTimeline(dt) {
  const dur = maxDuration();
  if (!dur) return;
  if (state.playing) {
    state.t += dt;
    if (state.t >= dur) {
      if (S.loop) {
        state.t %= dur;
        for (const c of world.chars) mixerOf(c)?.setTime(state.t);
        if (world.audio) world.audio.currentTime = state.t;
      } else { state.playing = false; state.t = dur; }
    }
  }
  const a = world.audio;
  if (a) {
    if (state.playing && S.mode !== 'edit') {
      if (a.paused) a.play().catch(() => {});
      if (Math.abs(a.currentTime - state.t) > 0.3 && !(a.duration && a.duration < dur)) a.currentTime = state.t;
    } else if (!a.paused) a.pause();
  }
}

// ---------------------------------------------------------------- frame helpers
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const rotY = (x, z, a) => [x * Math.cos(a) + z * Math.sin(a), -x * Math.sin(a) + z * Math.cos(a)];
function camYawLocal() { _e.setFromQuaternion(camera.quaternion, 'YXZ'); return _e.y; }

function turnBy(angle) {
  const k = dolly.scale.x;
  const cx = camera.position.x, cz = camera.position.z;
  const [bx, bz] = rotY(cx, cz, player.yaw);
  const [ax, az] = rotY(cx, cz, player.yaw + angle);
  player.pos.x += k * (bx - ax);
  player.pos.z += k * (bz - az);
  player.yaw += angle;
}

function cycleMode() {
  if (S.mode === 'camera') { exitCamera(); return; }
  setMode(MODES[(MODES.indexOf(S.mode) + 1) % MODES.length]);
}

function cyclePlayer() {
  if (world.chars.length < 2) { toast('Only one character'); return; }
  const i = world.chars.indexOf(world.player);
  const prevPc = world.player;
  world.player = world.chars[(i + 1) % world.chars.length];
  for (const c of world.chars) if (c.row) c.row.querySelector('.role').value = c === world.player ? 'player' : (c.row.querySelector('.role').value === 'player' ? 'npc' : c.row.querySelector('.role').value);
  if (S.mode === 'avatar') {
    if (prevPc) { prevPc.pos.copy(prevPc.mesh.position); prevPc.yaw = player.bodyYaw; }
    respawn();
  }
  setupModeVisuals();
  toast('You: ' + world.player.name);
}

function doUndo() {
  if (editor.busy) { toast('Let go first'); return; }
  if (editor.undo()) { toast('Undo'); input.haptic('left', 0.3, 30); } else toast('Nothing to undo');
}
function doRedo() {
  if (editor.busy) { toast('Let go first'); return; }
  if (editor.redo()) { toast('Redo'); input.haptic('right', 0.3, 30); } else toast('Nothing to redo');
}

function handleEdges(edges) {
  if (edges.has('menu')) { menu.toggle(camera, dolly.scale.x); return; }
  if (menu.isOpen) return; // the menu owns the buttons while it is open
  if (S.mode === 'camera') {
    if (edges.has('anyFace') || edges.has('camToggle')) exitCamera();
    if (edges.has('play')) { state.playing = !state.playing; }
    return;
  }
  if (S.mode === 'edit') {
    if (edges.has('undo') || edges.has('jump')) { edges.delete('jump'); doUndo(); }
    if (edges.has('redo') || edges.has('camToggle')) { edges.delete('camToggle'); doRedo(); }
    if (edges.has('respawn')) { edges.delete('respawn'); edges.add('mode'); }
  }
  if (edges.has('mode')) cycleMode();
  if (edges.has('camToggle')) enterCamera();
  if (edges.has('cyclePlayer')) cyclePlayer();
  if (edges.has('play') && maxDuration() > 0) {
    state.playing = !state.playing;
    toast(state.playing ? 'Play' : 'Pause');
  }
  if (edges.has('restart') && maxDuration() > 0) restartMotion();
  if (edges.has('crouchToggle')) { player.crouchToggled = !player.crouchToggled; toast(player.crouchToggled ? 'Crouch' : 'Stand'); }
  if (edges.has('sprint')) { player.sprint = !player.sprint; toast(player.sprint ? 'Sprint on' : 'Sprint off'); }
  if (edges.has('jump') && player.grounded && (S.mode === 'walk' || S.mode === 'avatar')) { player.vy = 3.4 * dolly.scale.x; player.grounded = false; }
  if (edges.has('recalibrate')) { startCalibration(); toast('Stand straight…'); }
  if (edges.has('respawn')) { respawn(); toast('Back to start'); }
}

// ---------------------------------------------------------------- characters
const STEP = 0.5; // metres you can step up
function updateNpc(c, dt, frozen, dancing) {
  const mesh = c.mesh;
  const sc = mesh.scale.x;
  let speedM = 0;
  if (!frozen && !dancing) {
    if (c.wander) {
      const ai = c.ai;
      if (!ai.target) {
        ai.wait -= dt;
        if (ai.wait <= 0) {
          const r = 5 * REAL_K;
          const tx = ai.home.x + (Math.random() * 2 - 1) * r, tz = ai.home.z + (Math.random() * 2 - 1) * r;
          if (floorY(tx, tz, c.pos.y + STEP * REAL_K) !== null) ai.target = new THREE.Vector3(tx, 0, tz);
          else ai.wait = 0.2;
        }
      } else {
        const dx = ai.target.x - c.pos.x, dz = ai.target.z - c.pos.z;
        const dist = Math.hypot(dx, dz);
        const want = Math.atan2(-dx, -dz);
        c.yaw += wrap(want - c.yaw) * Math.min(1, dt * 4);
        if (dist < 1.5 * sc) { ai.target = null; ai.wait = 1 + Math.random() * 4; }
        else if (Math.abs(wrap(want - c.yaw)) < 0.8) {
          speedM = 1.2;
          const u = speedM / 1.55 * c.avatar.eyeHeight * sc * dt;
          const nx = c.pos.x + (dx / dist) * u, nz = c.pos.z + (dz / dist) * u;
          const gy = floorY(nx, nz, c.pos.y + STEP * REAL_K);
          if (gy === null) { ai.target = null; ai.wait = 0.5; } else { c.pos.x = nx; c.pos.z = nz; }
        }
      }
    }
    const gy = floorY(c.pos.x, c.pos.z, c.pos.y + STEP * REAL_K) ?? floorY(c.pos.x, c.pos.z, c.pos.y + 400);
    if (gy !== null) c.pos.y += (gy - c.pos.y) * Math.min(1, dt * 12);
  }
  c.speed += (speedM - c.speed) * Math.min(1, dt * 8);
  mesh.position.copy(c.pos);
  mesh.rotation.y = c.yaw + Math.PI;
  mesh.updateMatrixWorld(true);
  if (!frozen && !dancing) {
    c.avatar.stance(dt, { speed: c.speed, crouch: 0, dropUnits: 0 });
    mesh.updateMatrixWorld(true);
    c.helper.objects.get(mesh).grantSolver?.update();
  }
  c.helper.enable('animation', dancing);
  c.helper.update(dt);
  mesh.updateMatrixWorld(true);
}

const _pole = new THREE.Vector3();
function updateAvatarChar(c, dt, squat, moveSpeed, dropWorld, dancing) {
  const av = c.avatar, mesh = c.mesh;
  camera.getWorldPosition(_v);
  c.pos.set(_v.x, player.y, _v.z);
  const hy = player.yaw + camYawLocal();
  const diff = wrap(hy - player.bodyYaw);
  if (moveSpeed > 0.05 || Math.abs(diff) > 0.9) player.bodyYaw += diff * Math.min(1, dt * (moveSpeed > 0.05 ? 9 : 5));
  c.yaw = player.bodyYaw;
  mesh.position.copy(c.pos);
  mesh.rotation.y = c.yaw + Math.PI;
  mesh.updateMatrixWorld(true);
  if (!dancing) {
    av.stance(dt, { speed: moveSpeed, crouch: squat, dropUnits: dropWorld });
    camera.getWorldQuaternion(_q);
    av.lookWorld(_q);
    mesh.updateMatrixWorld(true);
    // arms follow the controllers
    for (const side of ['left', 'right']) {
      const hp = handPose(side);
      if (!hp.present) continue;
      const limb = av.limbs().find((l) => l.kind === 'arm' && l.side === (side === 'left' ? 'L' : 'R'));
      if (!limb) continue;
      const f = _pole.set(0, 0, 1).applyQuaternion(mesh.getWorldQuaternion(_q2)).clone();
      const out = new THREE.Vector3(side === 'left' ? 1 : -1, 0, 0).applyQuaternion(_q2);
      const pole = f.multiplyScalar(-0.5).add(out.multiplyScalar(0.6)).add(new THREE.Vector3(0, -0.8, 0));
      solveTwoBone(limb.chain[0], limb.chain[1], limb.chain[2], hp.pos, pole, true, mesh);
    }
    mesh.updateMatrixWorld(true);
    c.helper.objects.get(mesh).grantSolver?.update();
  }
  c.helper.enable('animation', dancing);
  c.helper.update(dt);
  mesh.updateMatrixWorld(true);
}


// ---------------------------------------------------------------- in-VR menu
function setS(key, val) {
  S[key] = val;
  writeUI();
  readUI();
}

function setPlayer(c) {
  if (c === world.player) return;
  const prevPc = world.player;
  world.player = c;
  for (const ch of world.chars) {
    const sel = ch.row && ch.row.querySelector('.role');
    if (sel && sel.value !== 'prop') sel.value = ch === c ? 'player' : 'npc';
  }
  if (S.mode === 'avatar') {
    if (prevPc) { prevPc.pos.copy(prevPc.mesh.position); prevPc.yaw = player.bodyYaw; }
    respawn();
  }
  setupModeVisuals();
  toast('You: ' + c.name);
}

async function assignMotion(c, key) {
  try {
    toast(key ? 'Loading dance…' : 'Dance removed');
    let clip = null;
    if (key) {
      const manager = new THREE.LoadingManager();
      const loader = new MMDLoader(manager);
      clip = await promisify((ok, p, err) => loader.loadAnimation(bag.urlFor(key), c.mesh, ok, p, err));
    }
    try { c.helper.remove(c.mesh); } catch { /* ignore */ }
    c.mesh.pose();
    const helper = new MMDAnimationHelper({ afterglow: 0 });
    helper.add(c.mesh, { animation: clip || undefined, physics: !!world.physicsOn && !c.scaled, warmup: 30 });
    c.helper = helper;
    c.clip = clip;
    c.motionKey = key;
    const moSel = c.row && c.row.querySelector('.mo');
    if (moSel && moSel.value !== key) moSel.value = key;
    if (clip) {
      mixerOf(c)?.setTime(state.t % Math.max(clip.duration, 1e-3));
      state.playing = true;
      toast('Dancing: ' + bag.files.get(key)?.path.split('/').pop());
    }
  } catch (e) { log('Dance failed: ' + e.message, 'warn'); }
}

const menuPage = { cast: 0, cam: 0, lib: 0 };
function stepper(label, value, onMinus, onPlus) {
  return [
    { label, disabled: true, flex: 2.2 }, { label: '−', onClick: onMinus, flex: 0.8 },
    { label: String(value), disabled: true, flex: 1.2 }, { label: '+', onClick: onPlus, flex: 0.8 },
  ];
}
function navRow(key, total, per) {
  const pages = Math.max(1, Math.ceil(total / per));
  menuPage[key] = clamp(menuPage[key], 0, pages - 1);
  return [
    { label: '◀ Prev', onClick: () => { menuPage[key] = Math.max(0, menuPage[key] - 1); }, disabled: menuPage[key] === 0 },
    { label: `${menuPage[key] + 1} / ${pages}`, disabled: true },
    { label: 'Next ▶', onClick: () => { menuPage[key] = Math.min(pages - 1, menuPage[key] + 1); }, disabled: menuPage[key] >= pages - 1 },
  ];
}
const short = (n, m = 22) => (n.length > m ? n.slice(0, m - 1) + '…' : n);

// ---- online library + loaded files -> cast (usable from inside VR)
const lib = new Library();
const libUi = { src: 'loaded', as: 'npc', busy: '' };
async function loadLibrary(explicit) {
  const url = S.libUrl || new URLSearchParams(location.search).get('lib') || '';
  const st = $('libState');
  if (st) st.textContent = 'Loading…';
  try {
    const n = await lib.load(url);
    if (st) st.textContent = `${n} item(s)${lib.name ? ' – ' + lib.name : ''}`;
    if (explicit) log(`Library: ${n} item(s)`, 'ok');
  } catch (e) {
    if (st) st.textContent = url ? 'Failed: ' + e.message : 'No library.json next to the app (optional)';
    if (explicit || url) log('Library failed: ' + e.message, 'warn');
  }
  if (menu.isOpen) menu.refresh();
}
async function addModelToCast(key, role) {
  const hadPlayer = world.chars.length > 0;
  addRow({ model: key, role: role === 'npc' && !hadPlayer ? 'player' : role }, true);
  await syncCast();
  if (menu.isOpen) menu.refresh();
}
async function libGet(item) {
  if (libUi.busy) return;
  libUi.busy = item.name;
  toast('Downloading ' + short(item.name, 24) + '…');
  if (menu.isOpen) menu.refresh();
  try {
    const keys = await lib.fetchItem(item, bag, log);
    refreshLists();
    const ext = (k) => k.split('.').pop();
    const models = keys.filter((k) => ['pmx', 'pmd'].includes(ext(k)));
    if (item.type === 'model' || item.type === 'stage') {
      if (!models.length) throw new Error('no PMX/PMD found in ' + item.name);
      await addModelToCast(models[0], item.type === 'stage' ? 'prop' : libUi.as);
      toast('Added ' + short(item.name, 24));
    } else if (item.type === 'audio') {
      const a = keys.find((k) => ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus', 'webm'].includes(ext(k)));
      if (a) { $('selAudio').value = a; await syncCast(); toast('Audio: ' + short(item.name, 24)); }
    } else toast(item.name + ' ready – assign under Cast → Dance');
  } catch (e) {
    log('Library download failed: ' + e.message, 'warn');
    toast('Download failed');
  } finally {
    libUi.busy = '';
    if (menu.isOpen) menu.refresh();
  }
}
function libraryRows() {
  const per = 4;
  const rows = [[
    { label: 'Loaded files', active: libUi.src === 'loaded', onClick: () => { libUi.src = 'loaded'; menuPage.lib = 0; } },
    { label: 'Online', active: libUi.src === 'online', onClick: () => { libUi.src = 'online'; menuPage.lib = 0; if (lib.state === 'idle' || lib.state === 'error') loadLibrary(true); } },
    { label: libUi.as === 'npc' ? 'Add as: character' : 'Add as: stage', onClick: () => { libUi.as = libUi.as === 'npc' ? 'prop' : 'npc'; }, flex: 1.5 },
  ]];
  let items;
  if (libUi.src === 'loaded') {
    items = bag.list('model').map((m) => {
      const used = readCast().some((c) => c.model === m.key);
      return { label: short(m.path.split('/').slice(-2).join('/'), 30) + (used ? '  ✓' : ''), onClick: () => addModelToCast(m.key, libUi.as) };
    });
    if (!items.length) items = [{ label: 'No models loaded – drop files on the flat panel or use Online', disabled: true }];
  } else if (lib.state === 'loading') items = [{ label: 'Loading library…', disabled: true }];
  else if (lib.state === 'error') items = [{ label: 'No library (' + short(lib.error, 24) + ')', disabled: true }, { label: 'Retry', onClick: () => loadLibrary(true), flex: 0.5 }];
  else {
    const icon = { model: '👤', stage: '🏟', motion: '💃', audio: '🎵', pose: '🧍' };
    items = lib.items.map((it) => ({
      label: (icon[it.type] || '') + ' ' + short(it.name, 28) + (it.done && it.done.length ? '  ✓' : libUi.busy === it.name ? '  …' : ''),
      disabled: !!libUi.busy, onClick: () => libGet(it),
    }));
    if (!items.length) items = [{ label: 'Library is empty', disabled: true }];
  }
  const page = items.slice((menuPage.lib || 0) * per, (menuPage.lib || 0) * per + per);
  for (const it of page) rows.push(Array.isArray(it) ? it : [it]);
  // items that are two-cell rows (error + retry) are already single objects; render them in one row
  if (lib.state === 'error' && libUi.src === 'online') { rows.length = 1; rows.push(items); }
  while (rows.length < 1 + per) rows.push([{ label: '', disabled: true }]);
  menuPage.lib = menuPage.lib || 0;
  const nav = navRow('lib', items.length, per);
  if (libUi.src === 'online') nav.push({ label: '↻', onClick: () => loadLibrary(true), flex: 0.5 });
  rows.push(nav);
  return rows;
}

function menuContent() {
  const motions = bag.list('motion');
  const modeBtn = (m, label) => ({ label, active: S.mode === m, onClick: () => { if (m === 'camera') enterCamera(); else { if (S.mode === 'camera') exitCamera(); setMode(m); } } });
  const tabs = [];
  tabs.push({
    name: 'Mode',
    rows: [
      [modeBtn('walk', 'Immersive viewer'), modeBtn('fly', 'Spectator (fly)')],
      [modeBtn('avatar', 'Avatar'), modeBtn('dance', 'Character eye POV')],
      [modeBtn('edit', 'Editor'), { label: world.camPath ? 'Camera path: ' + short(world.camPath.name, 14) : 'Camera path (pick in Camera tab)', active: S.mode === 'camera', disabled: !world.camPath, onClick: () => enterCamera() }],
      [{ label: 'Back to start', onClick: () => { respawn(); toast('Back to start'); } }, { label: 'Recalibrate height', onClick: () => { startCalibration(); toast('Stand straight…'); menu.close(); } }],
      [{ label: passthrough ? 'Passthrough: on' : 'Passthrough: off (start via “Enter passthrough”)', active: passthrough, disabled: true, flex: 2.2 },
        { label: S.mrStage ? 'Stage in passthrough: shown' : 'Stage in passthrough: hidden', onClick: () => { setS('mrStage', !S.mrStage); refreshStageVis(); }, flex: 1.6 }],
    ],
  });
  const per = 4;
  const everyone = allEntries();
  const castRows = everyone.slice(menuPage.cast * per, menuPage.cast * per + per).map((c) => {
    const hideBtn = { label: c.hidden ? 'Show' : 'Hide', active: c.hidden, onClick: () => toggleHidden(c), flex: 0.9 };
    if (!c.isChar) return [{ label: short(c.name, 22) + ' (stage)', disabled: true, flex: 3.4 }, { label: '', disabled: true, flex: 1.7 }, { label: '', disabled: true, flex: 1 }, hideBtn];
    const idx = motions.findIndex((m) => m.key === c.motionKey);
    const nextKey = idx + 1 < motions.length ? motions[idx + 1].key : '';
    const cur = c.motionKey ? short(c.motionKey.split('/').pop(), 13) : 'none';
    return [
      { label: short(c.name, 15), disabled: true, flex: 1.6, active: c === world.player },
      { label: c === world.player ? 'You' : 'Be this', active: c === world.player, onClick: () => setPlayer(c), flex: 0.9 },
      { label: 'Dance: ' + cur, onClick: () => assignMotion(c, c.motionKey ? nextKey : (motions[0] ? motions[0].key : '')), flex: 1.7, disabled: !motions.length },
      { label: c.wander ? 'Wander ✓' : 'Wander', active: c.wander, onClick: () => { c.wander = !c.wander; c.ai.target = null; c.ai.home.copy(c.pos); const wa = c.row && c.row.querySelector('.wa'); if (wa) wa.checked = c.wander; }, flex: 1 },
      hideBtn,
    ];
  });
  if (!castRows.length) castRows.push([{ label: 'No characters loaded', disabled: true }]);
  castRows.push(navRow('cast', everyone.length, per));
  tabs.push({ name: 'Cast', rows: castRows });
  tabs.push({ name: 'Library', rows: libraryRows() });
  const camPer = 5;
  const camRows = motions.slice(menuPage.cam * camPer, menuPage.cam * camPer + camPer).map((m) => [
    { label: '🎥 ' + short(m.path, 34), active: S.mode === 'camera' && world.camPath && world.camPath.name === m.name, onClick: () => { menu.close(); startCamPath(m); } },
  ]);
  if (!camRows.length) camRows.push([{ label: 'No VMD files loaded', disabled: true }]);
  camRows.push(navRow('cam', motions.length, camPer));
  tabs.push({ name: 'Camera', rows: camRows });
  tabs.push({
    name: 'Play',
    rows: [
      [{ label: state.playing ? 'Pause' : 'Play', onClick: () => { if (maxDuration() > 0) state.playing = !state.playing; }, disabled: maxDuration() <= 0 }, { label: 'Restart', onClick: () => restartMotion(), disabled: maxDuration() <= 0 }],
      [{ label: S.loop ? 'Loop: on' : 'Loop: off', active: S.loop, onClick: () => setS('loop', !S.loop) }, { label: S.hideHead ? 'Hide own head: on' : 'Hide own head: off', active: S.hideHead, onClick: () => { setS('hideHead', !S.hideHead); setupModeVisuals(); } }],
      [{ label: player.sprint ? 'Sprint: on' : 'Sprint: off', active: player.sprint, onClick: () => { player.sprint = !player.sprint; } }, { label: player.crouchToggled ? 'Crouch: on' : 'Crouch: off', active: player.crouchToggled, onClick: () => { player.crouchToggled = !player.crouchToggled; } }],
    ],
  });
  tabs.push({
    name: 'Edit',
    rows: [
      [{ label: S.limbPlus ? 'Advanced limb handles: ON' : 'Advanced limb handles: off', active: S.limbPlus, flex: 2, onClick: () => { setS('limbPlus', !S.limbPlus); toast(S.limbPlus ? 'Advanced limb handles on' : 'Advanced limb handles off'); } },
        { label: S.limbMirror ? 'Mirror: on' : 'Mirror: off', active: S.limbMirror && S.limbPlus, disabled: !S.limbPlus, onClick: () => setS('limbMirror', !S.limbMirror) }],
      [{ label: 'Undo' + (editor.undoStack.length ? ' (' + editor.undoStack.length + ')' : ''), disabled: !editor.canUndo, onClick: () => doUndo() },
        { label: 'Redo' + (editor.redoStack.length ? ' (' + editor.redoStack.length + ')' : ''), disabled: !editor.canRedo, onClick: () => doRedo() }],
      [{ label: S.mode === 'edit' ? 'Editor mode: on' : 'Switch to Editor mode', active: S.mode === 'edit', onClick: () => { if (S.mode === 'edit') setMode('walk'); else { if (S.mode === 'camera') exitCamera(); setMode('edit'); } } }],
      [{ label: 'Controller: A = undo · L grip + A = redo', disabled: true }],
      [{ label: 'Advanced: elbow/knee swivel, hand twist, head, torso, hips', disabled: true }],
    ],
  });
  const f1 = (v) => (Math.round(v * 100) / 100).toString();
  tabs.push({
    name: 'Settings',
    rows: [
      [{ label: S.turn === 'snap' ? 'Turning: snap 30°' : 'Turning: smooth', onClick: () => setS('turn', S.turn === 'snap' ? 'smooth' : 'snap') }, { label: S.scaleMode === 'real' ? 'Scale: real size' : 'Scale: fit character', onClick: () => setS('scaleMode', S.scaleMode === 'real' ? 'fit' : 'real') }],
      stepper('Vignette', f1(S.vignette), () => setS('vignette', clamp(S.vignette - 0.1, 0, 1)), () => setS('vignette', clamp(S.vignette + 0.1, 0, 1))),
      stepper('Walk speed m/s', f1(S.speed), () => setS('speed', clamp(S.speed - 0.2, 0.4, 6)), () => setS('speed', clamp(S.speed + 0.2, 0.4, 6))),
      stepper('Fly speed m/s', f1(S.flySpeed), () => setS('flySpeed', clamp(S.flySpeed - 1, 0.5, 40)), () => setS('flySpeed', clamp(S.flySpeed + 1, 0.5, 40))),
      stepper('Size tweak', f1(S.scaleMul), () => setS('scaleMul', clamp(S.scaleMul - 0.1, 0.4, 3)), () => setS('scaleMul', clamp(S.scaleMul + 0.1, 0.4, 3))),
      stepper('POV smoothing ms', S.smooth, () => setS('smooth', clamp(S.smooth - 20, 0, 500)), () => setS('smooth', clamp(S.smooth + 20, 0, 500))),
    ],
  });
  return { tabs };
}
const menu = new VrMenu(scene, menuContent);

// ---------------------------------------------------------------- main frame
let last = performance.now();
let moveSpeedNow = 0;
const camOut = {};
function frame() {
  const now = performance.now();
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  const xr = renderer.xr.isPresenting;
  const inp = input.poll(S.turn === 'snap');
  handleEdges(inp.edges);
  if (menu.isOpen) {
    inp.moveX = inp.moveY = inp.turn = inp.vert = 0; inp.crouchHold = false;
    menu.update(['left', 'right'].map((side) => ({ side, ...handRay(side), triggerDown: !!inp.hands[side].triggerDown && inp.hands[side].present !== false })));
    for (const h of ['left', 'right']) inp.hands[h] = { present: inp.hands[h].present, grip: false, trigger: false, gripDown: false, gripUp: true, triggerDown: false, triggerUp: false };
  }
  if (xr) stepCalibration();

  if (!xr) {
    player.yaw -= inp.lookDX * 0.004;
    player.pitch = clamp(player.pitch - inp.lookDY * 0.004, -1.4, 1.4);
    camera.rotation.set(player.pitch, 0, 0, 'YXZ');
    camera.position.set(0, state.standEye, 0);
    if (S.eyeCm > 0) state.standEye = S.eyeCm / 100;
  }

  const mode = S.mode;
  const k = worldScale();
  dolly.scale.setScalar(k);
  const dropM = 0.3 * state.standEye;
  const pc = povChar();

  // turning (not in camera mode)
  if (inp.turn && mode !== 'camera') {
    if (S.turn === 'snap') turnBy(-inp.turn * THREE.MathUtils.degToRad(30));
    else turnBy(-inp.turn * THREE.MathUtils.degToRad(110) * dt);
  }

  // locomotion
  let moving = 0;
  const grounded = mode === 'walk' || mode === 'avatar';
  const flying = mode === 'fly' || mode === 'edit';
  if (grounded || flying) {
    let mx = inp.moveX, my = inp.moveY;
    const mag = Math.min(1, Math.hypot(mx, my));
    if (mag > 0) { const l = Math.hypot(mx, my); mx /= l; my /= l; }
    if (grounded) {
      const hy = player.yaw + camYawLocal();
      const fx = -Math.sin(hy), fz = -Math.cos(hy), rx = Math.cos(hy), rz = -Math.sin(hy);
      const crouched = player.crouch > 0.4;
      const sp = S.speed * (player.sprint || inp.sprintHeld ? 1.9 : 1) * (crouched ? 0.55 : 1) * mag;
      player.pos.x += (rx * mx + fx * my) * sp * k * dt;
      player.pos.z += (rz * mx + fz * my) * sp * k * dt;
      moving = sp;
    } else {
      camera.getWorldDirection(_v);
      _v2.set(-_v.z, 0, _v.x).normalize(); // right vector (flat)
      const sp = S.flySpeed * (inp.fast || player.sprint ? 4 : 1);
      player.pos.x += (_v.x * my + _v2.x * mx) * sp * k * dt * mag;
      player.pos.z += (_v.z * my + _v2.z * mx) * sp * k * dt * mag;
      player.y += (_v.y * my * mag + inp.vert * 0.8) * sp * k * dt;
      moving = sp * mag;
    }
  }
  moveSpeedNow += (moving - moveSpeedNow) * Math.min(1, dt * 10);

  // ground / gravity
  if (grounded) {
    const step = STEP * k;
    const g = floorY(player.pos.x, player.pos.z, player.y + step);
    const gg = g === null ? -Infinity : g;
    if (player.vy <= 0 && gg > -Infinity && player.y <= gg + 0.04 * k) {
      player.y += (gg - player.y) * Math.min(1, dt * 30);
      player.vy = 0; player.grounded = true;
    } else {
      player.grounded = false;
      player.vy -= 9.8 * k * dt;
      player.y += player.vy * dt;
      if (player.y <= gg) { player.y = gg; player.vy = 0; player.grounded = true; }
    }
    if (player.y < -60 * k) { respawn(); toast('Fell out of the world'); }
  }

  const target = (inp.crouchHold || player.crouchToggled) && grounded ? 1 : 0;
  player.crouch += (target - player.crouch) * Math.min(1, dt * 10);
  const realCrouch = xr ? clamp((state.standEye - camera.position.y - 0.04) / dropM, 0, 1) : 0;
  const squat = clamp(player.crouch + realCrouch, 0, 1);

  if (mode !== 'dance' && mode !== 'camera') {
    dolly.rotation.set(0, player.yaw, 0);
    dolly.position.set(player.pos.x, player.y - (grounded ? player.crouch * dropM * k : 0), player.pos.z);
    dolly.updateMatrixWorld(true);
  }

  // timeline then characters
  stepTimeline(dt);
  const frozenAll = mode === 'edit';
  for (const c of world.chars) {
    const dancing = !!c.clip && state.playing && !frozenAll;
    const frozen = frozenAll || (!!c.clip && !state.playing);
    if (mode === 'avatar' && c === pc) updateAvatarChar(c, dt, squat, moveSpeedNow, dropM * k, dancing);
    else updateNpc(c, dt, frozen, dancing);
  }

  if (mode === 'edit') editor.update(inp.hands);

  let comfortSpeed = moveSpeedNow;
  if (mode === 'dance' && pc) {
    pc.avatar.eyeWorld(_v);
    const tau = Math.max(0.001, S.smooth / 1000);
    if (!state.eyeInit) { state.eyeS.copy(_v); state.eyeInit = true; }
    const prev = state.eyeS.clone();
    if (S.smooth <= 0) state.eyeS.copy(_v); else state.eyeS.lerp(_v, 1 - Math.exp(-dt / tau));
    comfortSpeed = state.eyeS.distanceTo(prev) / Math.max(dt, 1e-3) / k;
    if (S.yawFollow && pc.avatar.b.head) {
      pc.avatar.b.head.getWorldQuaternion(_q);
      const f = new THREE.Vector3(0, 0, 1).applyQuaternion(_q);
      const want = Math.atan2(-f.x, -f.z);
      player.yaw += wrap(want - player.yaw) * (1 - Math.exp(-dt / 0.45));
    }
    dolly.rotation.set(0, player.yaw, 0);
    const [hx, hz] = rotY(state.home.x * k, state.home.y * k, player.yaw);
    dolly.position.set(state.eyeS.x - hx, state.eyeS.y - k * state.standEye, state.eyeS.z - hz);
  }

  if (mode === 'camera') {
    if (!world.camPath) { exitCamera(); } else {
      const cp = world.camPath;
      if (!S.loop && state.t >= cp.duration - 1e-3 && !state.playing) { /* hold last frame */ }
      cp.sample(Math.min(state.t, cp.duration), camOut);
      const headQ = camera.quaternion, headP = camera.position;
      if (!state.camHave) { state.camRef.copy(headQ); state.camHave = true; }
      // small head turns only: scaled and clamped deviation from the pose at mode start
      _q.copy(state.camRef).invert().multiply(headQ);
      let ang = 2 * Math.acos(clamp(_q.w, -1, 1));
      if (ang > Math.PI) ang -= 2 * Math.PI;
      const axis = _v.set(_q.x, _q.y, _q.z);
      if (axis.lengthSq() > 1e-10) axis.normalize(); else axis.set(0, 1, 0);
      const look = _q2.setFromAxisAngle(axis, clamp(ang * 0.25, -0.35, 0.35));
      const dq = dolly.quaternion.copy(camOut.quat).multiply(look).multiply(_q.copy(headQ).invert());
      dolly.position.copy(camOut.eye).sub(_v2.copy(headP).multiplyScalar(k).applyQuaternion(dq));
      if (!xr) { camera.fov = camOut.fov; camera.updateProjectionMatrix(); }
      comfortSpeed = 0;
    }
  }

  const comfort = clamp((comfortSpeed - 0.4) / 2.5, 0, 1) * S.vignette;
  vignette.material.uniforms.uS.value += (comfort - vignette.material.uniforms.uS.value) * Math.min(1, dt * 6);
  toastMesh.position.y = menu.isOpen ? 0.3 : -0.16;
  if (toastT > 0) {
    toastT -= dt;
    toastMesh.material.opacity = clamp(toastT / 0.5, 0, 1);
  }
}

renderer.setAnimationLoop(() => {
  frame();
  renderer.render(scene, camera);
});

window.addEventListener('resize', () => {
  if (renderer.xr.isPresenting) return;
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
});

// ---------------------------------------------------------------- UI wiring
const dropEl = $('drop');
async function takeFiles(src) {
  try {
    const n = await ingest(bag, src, log);
    if (!n) { log('Nothing to import', 'warn'); return; }
    refreshLists();
    const models = bag.list('model');
    if (models.length && !castEl.children.length) {
      addRow({ model: models[0].key, role: 'player', motion: bag.list('motion')[0]?.key }, true);
      syncCast();
    } else if (castEl.children.length) syncCast();
  } catch (e) { log('Import failed: ' + e.message, 'warn'); }
}
['dragenter', 'dragover'].forEach((t) => window.addEventListener(t, (e) => { e.preventDefault(); dropEl.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => window.addEventListener(t, (e) => { e.preventDefault(); dropEl.classList.remove('over'); }));
window.addEventListener('drop', (e) => takeFiles(e.dataTransfer));
$('pickFiles').onclick = () => $('fFiles').click();
$('pickFolder').onclick = () => $('fFolder').click();
$('fFiles').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; takeFiles(f); };
$('fFolder').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; takeFiles(f); };
$('load').onclick = loadScene;
$('selAudio').addEventListener('change', scheduleSync);
$('addRow').onclick = () => {
  const models = bag.list('model');
  const used = new Set(readCast().map((c) => c.model));
  const next = models.find((m) => !used.has(m.key)) || models[0];
  if (next) addRow({ model: next.key, role: 'npc' });
};
$('toggle').onclick = () => $('panel').classList.toggle('hidden');
for (const id of UI_IDS) {
  const el = $(id);
  if (!el) continue;
  const h = () => { readUI(); if (id === 'mode') setMode(S.mode, false); };
  el.addEventListener('input', h);
  el.addEventListener('change', h);
}

let xrSupported = false, arSupported = false;
function setPassthrough(on) {
  if (passthrough === on) return;
  passthrough = on;
  scene.background = on ? null : BG;
  scene.fog = on ? null : FOG;
  renderer.setClearAlpha(on ? 0 : 1);
  refreshStageVis();
  state.eyeInit = false;
  if (world.chars.length) respawn(); // real-size cast in front of you
  setupModeVisuals();
}
async function checkXR() {
  const st = $('xrState');
  if (!navigator.xr) { st.textContent = window.isSecureContext ? 'No WebXR in this browser' : 'Needs HTTPS or localhost for VR'; return; }
  try {
    xrSupported = await navigator.xr.isSessionSupported('immersive-vr');
    try { arSupported = await navigator.xr.isSessionSupported('immersive-ar'); } catch { arSupported = false; }
    st.textContent = xrSupported ? (arSupported ? 'VR + passthrough ready' : 'VR ready') : 'No VR headset detected';
    $('enterVR').disabled = !(xrSupported && world.chars.length);
    $('enterAR').disabled = !(arSupported && world.chars.length);
  } catch (e) { st.textContent = 'VR check failed'; }
}
async function startXR(kind) {
  try {
    readUI();
    if (world.audio) { world.audio.play().then(() => world.audio.pause()).catch(() => {}); }
    renderer.xr.setFramebufferScaleFactor(S.fbScale || 1);
    const session = await navigator.xr.requestSession(kind, { optionalFeatures: ['local-floor', 'bounded-floor'] });
    await renderer.xr.setSession(session);
  } catch (e) { log('Could not start ' + (kind === 'immersive-ar' ? 'passthrough' : 'VR') + ': ' + e.message, 'warn'); }
}
$('enterVR').onclick = () => startXR('immersive-vr');
$('enterAR').onclick = () => startXR('immersive-ar');
renderer.xr.addEventListener('sessionstart', () => {
  $('panel').classList.add('hidden'); $('toggle').style.display = 'none';
  camera.rotation.set(0, 0, 0);
  const sess = renderer.xr.getSession();
  setPassthrough(!!(sess && sess.environmentBlendMode && sess.environmentBlendMode !== 'opaque'));
  startCalibration();
  setupModeVisuals();
  setTimeout(() => toast(MODE_LABEL[S.mode] + ' — B: next mode'), 800);
});
renderer.xr.addEventListener('sessionend', () => {
  setPassthrough(false);
  $('panel').classList.remove('hidden'); $('toggle').style.display = '';
  dolly.rotation.set(0, 0, 0);
});
$('libLoad').onclick = () => { readUI(); loadLibrary(true); };
$('libUrl').addEventListener('change', () => loadLibrary(true));
{ const q = new URLSearchParams(location.search).get('lib'); if (q && !S.libUrl) { S.libUrl = q; writeUI(); } }
loadLibrary(false);
checkXR();
loadAmmo();
log('Drop a model (PMX/PMD, with textures) and optionally VMD dances. A single .zip works best.');

window.__vr = { lib, libUi, libraryRows, loadLibrary, libGet, setPassthrough, refreshStageVis, doUndo, doRedo, syncCast, allEntries, toggleHidden, menu, handRay, assignMotion, S, player, state, world, dolly, camera, scene, renderer, setMode, takeFiles, bag, loadScene, frame, input, editor, handPose, addRow, readCast, startCamPath, cyclePlayer, THREE };
