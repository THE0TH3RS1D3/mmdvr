// In-VR menu: a world-locked canvas panel you point at with a controller ray and click with the trigger.
// Content is rebuilt from a builder callback so it always reflects the current app state.
import * as THREE from 'three';

const W = 1024, H = 768, ROW_H = 84, GAP = 10, TOP = 112, PAD = 24;

export class VrMenu {
  /** builder() -> { tabs: [{ name, rows: [[{label,onClick,active,disabled,flex}]] }] } */
  constructor(scene, builder) {
    this.scene = scene;
    this.builder = builder;
    this.isOpen = false;
    this.tab = 0;
    this.hits = [];
    this.hover = { left: null, right: null };
    this.canvas = document.createElement('canvas');
    this.canvas.width = W; this.canvas.height = H;
    this.ctx2d = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.anisotropy = 4;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.2, 0.9),
      new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthTest: false, side: THREE.DoubleSide }),
    );
    this.mesh.renderOrder = 950;
    this.mesh.visible = false;
    scene.add(this.mesh);
    this.ray = new THREE.Raycaster();
    this.lines = {};
    this.dots = {};
    for (const side of ['left', 'right']) {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: side === 'right' ? 0xff9ec4 : 0x7cc4ff, depthTest: false, transparent: true }));
      l.renderOrder = 960; l.visible = false; l.frustumCulled = false;
      scene.add(l);
      this.lines[side] = l;
      const d = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
      d.renderOrder = 961; d.visible = false;
      scene.add(d);
      this.dots[side] = d;
    }
    this.content = { tabs: [] };
    this.dirty = true;
  }

  open(camera, k) {
    const cp = camera.getWorldPosition(new THREE.Vector3());
    const dir = camera.getWorldDirection(new THREE.Vector3());
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
    dir.normalize();
    const pos = cp.clone().addScaledVector(dir, 0.95 * k);
    pos.y = cp.y - 0.08 * k;
    this.mesh.position.copy(pos);
    this.mesh.rotation.set(0, Math.atan2(cp.x - pos.x, cp.z - pos.z), 0);
    this.mesh.scale.setScalar(k);
    this.mesh.visible = true;
    this.isOpen = true;
    this.k = k;
    this.refresh();
  }

  close() {
    this.isOpen = false;
    this.mesh.visible = false;
    for (const s of ['left', 'right']) { this.lines[s].visible = false; this.dots[s].visible = false; }
  }

  toggle(camera, k) { if (this.isOpen) this.close(); else this.open(camera, k); }

  refresh() {
    this.content = this.builder();
    this.tab = Math.min(this.tab, Math.max(0, this.content.tabs.length - 1));
    this.dirty = true;
  }

  _draw() {
    const c = this.ctx2d;
    c.clearRect(0, 0, W, H);
    c.fillStyle = 'rgba(14,17,22,0.93)';
    c.beginPath(); c.roundRect(0, 0, W, H, 36); c.fill();
    c.strokeStyle = '#2a313c'; c.lineWidth = 4; c.stroke();
    this.hits = [];
    const tabs = this.content.tabs;
    // tab bar
    const tw = (W - PAD * 2 - 140) / Math.max(1, tabs.length);
    tabs.forEach((t, i) => {
      const r = { x: PAD + i * tw, y: PAD, w: tw - 8, h: 68 };
      this._cell(r, t.name, i === this.tab, false, () => { this.tab = i; this.refresh(); }, undefined, 27);
    });
    this._cell({ x: W - PAD - 124, y: PAD, w: 124, h: 68 }, 'Close', false, false, () => this.close(), '#5a2a2a');
    const rows = (tabs[this.tab] && tabs[this.tab].rows) || [];
    rows.forEach((row, ri) => {
      const total = row.reduce((a, cell) => a + (cell.flex || 1), 0);
      let x = PAD;
      const usable = W - PAD * 2 - GAP * (row.length - 1);
      for (const cell of row) {
        const w = usable * (cell.flex || 1) / total;
        const y = TOP + ri * (ROW_H + GAP);
        this._cell({ x, y, w, h: ROW_H }, cell.label, !!cell.active, !!cell.disabled, cell.onClick);
        x += w + GAP;
      }
    });
    this.tex.needsUpdate = true;
    this.dirty = false;
  }

  _cell(r, label, active, disabled, onClick, tint, fontPx = 32) {
    const c = this.ctx2d;
    r.key = this.hits.length;
    this.hits.push({ ...r, label, onClick: disabled ? null : onClick });
    const hv = !disabled && onClick && (this.hover.left === r.key || this.hover.right === r.key);
    c.fillStyle = disabled ? '#171b22' : active ? '#1d6aa5' : hv ? '#34404f' : (tint || '#232a35');
    c.beginPath(); c.roundRect(r.x, r.y, r.w, r.h, 18); c.fill();
    if (active) { c.strokeStyle = '#7cc4ff'; c.lineWidth = 3; c.stroke(); }
    c.fillStyle = disabled ? '#9aa4b2' : '#ffffff';
    c.font = `600 ${fontPx}px system-ui, sans-serif`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(label, r.x + r.w / 2, r.y + r.h / 2 + 2, r.w - 20);
  }

  /** rays: [{side, origin, dir, present, triggerDown}] */
  update(rays) {
    if (!this.isOpen) return;
    const prevHover = JSON.stringify(this.hover);
    for (const r of rays) {
      const line = this.lines[r.side], dot = this.dots[r.side];
      if (!r.present) { line.visible = false; dot.visible = false; this.hover[r.side] = null; continue; }
      this.mesh.updateMatrixWorld(true);
      this.ray.set(r.origin, r.dir);
      const hit = this.ray.intersectObject(this.mesh, false)[0];
      const pts = line.geometry.attributes.position;
      pts.setXYZ(0, r.origin.x, r.origin.y, r.origin.z);
      const end = hit ? hit.point : r.origin.clone().addScaledVector(r.dir, 1.5 * this.k);
      pts.setXYZ(1, end.x, end.y, end.z);
      pts.needsUpdate = true;
      line.visible = true;
      dot.visible = !!hit;
      let over = null;
      if (hit) {
        dot.position.copy(hit.point);
        dot.scale.setScalar(0.008 * this.k);
        const px = hit.uv.x * W, py = (1 - hit.uv.y) * H;
        over = this.hits.findIndex((h) => px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h);
        if (over < 0) over = null;
      }
      this.hover[r.side] = over;
      if (over !== null && r.triggerDown && this.hits[over].onClick) {
        this.hits[over].onClick();
        if (this.isOpen) this.refresh();
        return;
      }
    }
    if (prevHover !== JSON.stringify(this.hover)) this.dirty = true;
    if (this.dirty) this._draw();
  }

  /** world position of the cell with this label (tests, tooling) */
  cellWorldPos(label) {
    const h = this.hits.find((x) => x.label === label);
    if (!h) return null;
    const local = new THREE.Vector3(((h.x + h.w / 2) / W - 0.5) * 1.2, (0.5 - (h.y + h.h / 2) / H) * 0.9, 0);
    this.mesh.updateMatrixWorld(true);
    return local.applyMatrix4(this.mesh.matrixWorld);
  }
}
