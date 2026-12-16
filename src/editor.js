// Editor mode: grab objects with the grip (move / turn, both hands = resize) and grab arm / leg
// points on characters with the trigger (move the controller to re-aim the limb).
// Every finished edit goes onto an undo stack.
// Optional "advanced limb handles" (ctx.opts().plus): elbow/knee swivel that keeps the hand planted,
// hand/foot rotation that follows the controller, plus head, torso and hip handles; with
// ctx.opts().mirror the opposite limb copies the move.
import * as THREE from 'three';
import { solveTwoBone, aimBone, aimBonePoint, orientBone } from './avatar.js';

const COLORS = { idle: 0x57c7ff, hover: 0xffe14d, active: 0xff8a3d, head: 0x7dff9a, torso: 0xc89bff, hips: 0xff9fd0, pole: 0x8fe0ff };
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const HISTORY = 120;

function yawOf(q) { return _e.setFromQuaternion(q, 'YXZ').y; }

export class Editor {
  /**
   * ctx: { scene, k(), chars(), props(), handPose(side), afterPose(char), released(obj), toast(msg),
   *        disablePhysics(char), opts() -> {plus, mirror}, haptic?(side, strength, ms), changed?() }
   */
  constructor(ctx) {
    this.ctx = ctx;
    this.group = new THREE.Group();
    this.group.visible = false;
    ctx.scene.add(this.group);
    this.pool = [];
    this.drag = { left: null, right: null };
    this.hold = { left: null, right: null }; // { obj, off: Vector3 (hand local), yawOff }
    this.two = null; // { obj, d0, mid0, ang0, s0, pos0, yaw0 }
    this.geo = new THREE.SphereGeometry(1, 12, 8);
    this.undoStack = [];
    this.redoStack = [];
    this.snaps = new Map(); // mesh -> transform snapshot taken when the grab started
  }

  setActive(on) {
    this.group.visible = on;
    if (!on) { this.drag.left = this.drag.right = null; this.hold.left = this.hold.right = null; this.two = null; this.snaps.clear(); }
  }

  get busy() { return !!(this.drag.left || this.drag.right || this.hold.left || this.hold.right); }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  clearHistory() { this.undoStack = []; this.redoStack = []; }

  // ---- undo / redo -----------------------------------------------------------------
  _push(entry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.ctx.changed?.();
  }

  _valid(e) { return e.kind === 'obj' ? !!e.mesh.parent : !!e.char.mesh.parent; }

  _applyEntry(e, which) {
    if (e.kind === 'obj') {
      const t = e[which], m = e.mesh;
      m.position.copy(t.pos); m.rotation.y = t.rotY; m.scale.setScalar(t.scale);
      if (e.obj.char) { e.obj.char.pos.copy(t.pos); e.obj.char.yaw = t.rotY - Math.PI; }
      m.updateMatrixWorld(true);
      this.ctx.released(e.obj);
    } else {
      for (const b of e.bones) { b.bone.quaternion.copy(b[which].q); b.bone.position.copy(b[which].p); }
      this.ctx.afterPose(e.char);
    }
  }

  undo() {
    if (this.busy) return false;
    while (this.undoStack.length) {
      const e = this.undoStack.pop();
      if (!this._valid(e)) continue;
      this._applyEntry(e, 'before');
      this.redoStack.push(e);
      this.ctx.changed?.();
      return true;
    }
    return false;
  }

  redo() {
    if (this.busy) return false;
    while (this.redoStack.length) {
      const e = this.redoStack.pop();
      if (!this._valid(e)) continue;
      this._applyEntry(e, 'after');
      this.undoStack.push(e);
      this.ctx.changed?.();
      return true;
    }
    return false;
  }

  _snapObj(m) { return { pos: m.position.clone(), rotY: m.rotation.y, scale: m.scale.x }; }
  _sameObj(a, b) { return a.pos.distanceTo(b.pos) < 1e-4 && Math.abs(a.rotY - b.rotY) < 1e-4 && Math.abs(a.scale - b.scale) < 1e-5; }
  _snapBones(bones) { return bones.map((bone) => ({ bone, q: bone.quaternion.clone(), p: bone.position.clone() })); }

  // ---- handles ---------------------------------------------------------------------
  collect() {
    const out = [];
    const plus = !!this.ctx.opts().plus;
    for (const c of this.ctx.chars()) {
      if (!c.avatar) continue;
      c.mesh.updateMatrixWorld(true);
      for (const l of c.avatar.limbs()) {
        const [, B, C] = l.chain;
        out.push({ char: c, kind: l.kind, side: l.side, part: 'mid', chain: l.chain, bone: B, pos: B.getWorldPosition(new THREE.Vector3()) });
        out.push({ char: c, kind: l.kind, side: l.side, part: 'end', chain: l.chain, bone: C, pos: C.getWorldPosition(new THREE.Vector3()) });
      }
      if (plus) {
        const b = c.avatar.b;
        if (b.head) out.push({ char: c, kind: 'head', part: 'head', chain: [b.head], bone: b.head, pos: c.avatar.eyeWorld(new THREE.Vector3()) });
        if (b.torso && (b.neck || b.head)) {
          const tip = b.neck || b.head;
          out.push({ char: c, kind: 'torso', part: 'torso', chain: [b.torso, tip], bone: b.torso, pos: tip.getWorldPosition(new THREE.Vector3()) });
        }
        if (b.center) out.push({ char: c, kind: 'hips', part: 'hips', chain: [b.center], bone: b.center, pos: b.center.getWorldPosition(new THREE.Vector3()) });
      }
    }
    return out;
  }

  _marker(i) {
    if (!this.pool[i]) {
      const m = new THREE.Mesh(this.geo, new THREE.MeshBasicMaterial({ color: COLORS.idle, depthTest: false, transparent: true, opacity: 0.85 }));
      m.renderOrder = 900;
      this.group.add(m);
      this.pool[i] = m;
    }
    return this.pool[i];
  }

  _pole(handle) {
    const f = _v.set(0, 0, 1).applyQuaternion(handle.char.mesh.getWorldQuaternion(_q)).clone();
    return handle.kind === 'arm'
      ? f.multiplyScalar(-0.8).add(new THREE.Vector3(0, -0.6, 0))
      : f.multiplyScalar(0.8).add(new THREE.Vector3(0, 0.1, 0));
  }

  _nearestHandle(handles, p, radius) {
    let best = null, bd = radius;
    for (const h of handles) {
      const d = h.pos.distanceTo(p);
      if (d < bd) { bd = d; best = h; }
    }
    return best;
  }

  _objects() {
    const list = [];
    for (const c of this.ctx.chars()) list.push({ kind: 'char', mesh: c.mesh, char: c, name: c.name });
    for (const p of this.ctx.props()) list.push({ kind: 'prop', mesh: p.mesh, name: p.name });
    return list;
  }

  _nearestObject(pose, radius) {
    let best = null, bd = radius;
    const box = new THREE.Box3();
    for (const o of this._objects()) {
      o.mesh.updateMatrixWorld(true);
      box.setFromObject(o.mesh);
      const d = box.distanceToPoint(pose.pos);
      if (d < bd) { bd = d; best = o; }
    }
    return best;
  }

  _sync(obj) {
    if (obj.kind !== 'char') return;
    obj.char.pos.copy(obj.mesh.position);
    obj.char.yaw = obj.mesh.rotation.y - Math.PI;
  }

  _recordSingle(obj, side, pose) {
    const off = obj.mesh.position.clone().sub(pose.pos).applyQuaternion(_q.copy(pose.quat).invert());
    const base = obj.kind === 'char' ? Math.PI : 0;
    this.hold[side] = { obj, off, yawOff: obj.mesh.rotation.y - yawOf(pose.quat), base };
  }

  // ---- limb dragging ---------------------------------------------------------------
  _mirrorHandle(hd) {
    if (hd.kind !== 'arm' && hd.kind !== 'leg') return null;
    const l = hd.char.avatar.limbs().find((x) => x.kind === hd.kind && x.side !== hd.side);
    if (!l) return null;
    const [, B, C] = l.chain;
    return { char: hd.char, kind: l.kind, side: l.side, part: hd.part, chain: l.chain, bone: hd.part === 'end' ? C : B };
  }

  /** Mirror a world point across the character's symmetry plane (through `origin`, normal = model X axis). */
  _mirrorP(mesh, p, origin) {
    mesh.updateMatrixWorld(true);
    const l = mesh.worldToLocal(p.clone());
    const ox = origin ? mesh.worldToLocal(origin.clone()).x : 0;
    l.x = 2 * ox - l.x;
    return mesh.localToWorld(l);
  }

  _mirrorQ(mesh, q) {
    const mq = mesh.getWorldQuaternion(new THREE.Quaternion());
    const l = mq.clone().invert().multiply(q);
    l.set(l.x, -l.y, -l.z, l.w);
    return mq.multiply(l);
  }

  _beginDrag(side, hd, p) {
    const opts = this.ctx.opts();
    const c = hd.char;
    c.mesh.updateMatrixWorld(true);
    const dr = { handle: hd, off: hd.pos.clone().sub(p.pos), plus: !!opts.plus, mirror: null, q0: p.quat.clone() };
    if (opts.plus && opts.mirror) dr.mirror = this._mirrorHandle(hd);
    // symmetry plane through the middle of the two limb roots, so a moved hip / leaning torso still mirrors correctly
    if (dr.mirror) dr.mo = hd.chain[0].getWorldPosition(new THREE.Vector3()).add(dr.mirror.chain[0].getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
    const bones = new Set(hd.chain);
    if (dr.mirror) for (const b of dr.mirror.chain) bones.add(b);
    dr.before = this._snapBones([...bones]);
    // end positions / hand orientation captured once so swivel and twist are relative to the grab moment
    const prep = (h) => {
      const A = h.chain[0], C = h.chain[2];
      const o = {};
      if (C) { o.end = C.getWorldPosition(new THREE.Vector3()); o.w0 = C.getWorldQuaternion(new THREE.Quaternion()); }
      void A;
      return o;
    };
    if (hd.kind === 'arm' || hd.kind === 'leg') {
      dr.main = prep(hd);
      if (dr.mirror) { dr.mir = prep(dr.mirror); dr.mir.end = this._mirrorP(c.mesh, dr.main.end, dr.mo); dr.mir.w0 = this._mirrorQ(c.mesh, dr.main.w0); }
    }
    this.drag[side] = dr;
    this.ctx.haptic?.(side, 0.5, 40);
  }

  _applyHandle(hd, target, pose, info, ctrlQ) {
    const c = hd.char, ch = hd.chain;
    const plus = this.drag.left?.plus || this.drag.right?.plus;
    switch (hd.part) {
      case 'end':
        solveTwoBone(ch[0], ch[1], ch[2], target, this._pole(hd), false, c.mesh);
        if (plus && info && ctrlQ) orientBone(ch[2], ctrlQ, c.mesh);
        break;
      case 'mid':
        if (plus && info) {
          const pa = ch[0].getWorldPosition(new THREE.Vector3());
          solveTwoBone(ch[0], ch[1], ch[2], info.end, target.clone().sub(pa), true, c.mesh);
        } else aimBone(ch[0], ch[1], target, c.mesh);
        break;
      case 'head': aimBonePoint(ch[0], c.avatar.eyeWorld(new THREE.Vector3()), target, c.mesh); break;
      case 'torso': aimBone(ch[0], ch[1], target, c.mesh); break;
      case 'hips': {
        c.mesh.updateMatrixWorld(true);
        ch[0].position.copy(ch[0].parent.worldToLocal(target.clone()));
        c.mesh.updateMatrixWorld(true);
        break;
      }
      default: break;
    }
  }

  _updateDrag(side, p) {
    const dr = this.drag[side];
    const c = dr.handle.char;
    const target = p.pos.clone().add(dr.off);
    let ctrlQ = null;
    if (dr.plus && dr.main && dr.handle.part === 'end') {
      ctrlQ = p.quat.clone().multiply(dr.q0.clone().invert()).multiply(dr.main.w0);
    }
    this._applyHandle(dr.handle, target, p, dr.main, ctrlQ);
    if (dr.mirror) {
      const mt = this._mirrorP(c.mesh, target, dr.mo);
      const mq = ctrlQ ? this._mirrorQ(c.mesh, ctrlQ) : null;
      this._applyHandle(dr.mirror, mt, p, dr.mir, mq);
    }
    this.ctx.afterPose(c);
  }

  _endDrag(side) {
    const dr = this.drag[side];
    this.drag[side] = null;
    const after = this._snapBones(dr.before.map((b) => b.bone));
    let changed = false;
    const bones = dr.before.map((b, i) => {
      if (b.q.angleTo(after[i].q) > 1e-4 || b.p.distanceTo(after[i].p) > 1e-4) changed = true;
      return { bone: b.bone, before: { q: b.q, p: b.p }, after: { q: after[i].q, p: after[i].p } };
    });
    if (changed) this._push({ kind: 'pose', char: dr.handle.char, bones });
  }

  // ---- per frame -------------------------------------------------------------------
  update(hands) {
    const ctx = this.ctx, k = ctx.k();
    const poses = { left: ctx.handPose('left'), right: ctx.handPose('right') };
    const handles = this.collect();
    const hoverR = 0.13 * k, objR = 0.2 * k;
    const near = {};
    for (const side of ['left', 'right']) {
      const p = poses[side];
      near[side] = p.present && !this.drag[side] ? this._nearestHandle(handles, p.pos, hoverR) : null;
    }
    if (near.left !== this._hoverL || near.right !== this._hoverR) {
      if (near.left && near.left !== this._hoverL) ctx.haptic?.('left', 0.15, 15);
      if (near.right && near.right !== this._hoverR) ctx.haptic?.('right', 0.15, 15);
      this._hoverL = near.left; this._hoverR = near.right;
    }

    for (const side of ['left', 'right']) {
      const h = hands[side], p = poses[side];
      if (!p.present) continue;

      // --- limb dragging (trigger)
      if (h.triggerDown && near[side]) this._beginDrag(side, near[side], p);
      const dr = this.drag[side];
      if (dr) {
        if (!h.trigger) this._endDrag(side);
        else this._updateDrag(side, p);
      }

      // --- object grabbing (grip)
      if (h.gripDown && !this.drag[side]) {
        const obj = this._nearestObject(p, objR);
        if (obj) {
          const other = side === 'left' ? 'right' : 'left';
          if (!this.snaps.has(obj.mesh)) this.snaps.set(obj.mesh, this._snapObj(obj.mesh));
          this._recordSingle(obj, side, p);
          if (this.hold[other] && this.hold[other].obj.mesh === obj.mesh && poses[other].present) {
            const L = poses.left.pos, R = poses.right.pos;
            this.two = {
              obj, d0: Math.max(1e-4, L.distanceTo(R)), mid0: L.clone().add(R).multiplyScalar(0.5),
              ang0: Math.atan2(-(R.z - L.z), R.x - L.x), s0: obj.mesh.scale.x,
              pos0: obj.mesh.position.clone(), yaw0: obj.mesh.rotation.y,
            };
          }
          ctx.haptic?.(side, 0.4, 40);
          ctx.toast('Grab ' + obj.name);
        }
      }
      if (h.gripUp && this.hold[side]) this._release(side, poses);
    }

    // apply held objects
    for (const side of ['left', 'right']) {
      const hd = this.hold[side];
      if (!hd) continue;
      if (this.two && this.two.obj.mesh === hd.obj.mesh) {
        if (side === 'left') this._applyTwo(poses); // once per frame
        continue;
      }
      const p = poses[side];
      if (!p.present) continue;
      const m = hd.obj.mesh;
      m.position.copy(hd.off).applyQuaternion(p.quat).add(p.pos);
      m.rotation.y = yawOf(p.quat) + hd.yawOff;
      this._sync(hd.obj);
    }

    // markers
    let n = 0;
    const r = 0.03 * k;
    for (const hd of handles) {
      const m = this._marker(n++);
      m.visible = true;
      m.position.copy(hd.pos);
      const active = (this.drag.left && this.drag.left.handle.bone === hd.bone) || (this.drag.right && this.drag.right.handle.bone === hd.bone);
      const hover = near.left === hd || near.right === hd;
      const base = hd.kind === 'head' ? COLORS.head : hd.kind === 'torso' ? COLORS.torso : hd.kind === 'hips' ? COLORS.hips
        : (hd.part === 'mid' && this.ctx.opts().plus ? COLORS.pole : COLORS.idle);
      const size = hd.part === 'end' ? 1.2 : (hd.part === 'mid' ? 0.8 : 1.5);
      m.scale.setScalar(r * size * (hover ? 1.25 : 1));
      m.material.color.setHex(active ? COLORS.active : hover ? COLORS.hover : base);
    }
    for (let i = n; i < this.pool.length; i++) this.pool[i].visible = false;
  }

  _applyTwo(poses) {
    const t = this.two;
    if (!poses.left.present || !poses.right.present) return;
    const L = poses.left.pos, R = poses.right.pos;
    const ratio = Math.min(10, Math.max(0.1, L.distanceTo(R) / t.d0));
    const ang = Math.atan2(-(R.z - L.z), R.x - L.x);
    const d = ang - t.ang0;
    const mid = L.clone().add(R).multiplyScalar(0.5);
    const m = t.obj.mesh;
    m.position.copy(t.pos0).add(mid).sub(t.mid0); // carried by the midpoint, resized and turned about its own origin
    m.rotation.y = t.yaw0 + d;
    m.scale.setScalar(t.s0 * ratio);
    if (t.obj.char && !t.obj.char.scaled) {
      t.obj.char.scaled = true; // physics assumes unscaled meshes
      this.ctx.disablePhysics(t.obj.char);
    }
    this._sync(t.obj);
  }

  _release(side, poses) {
    const hd = this.hold[side];
    const other = side === 'left' ? 'right' : 'left';
    this.hold[side] = null;
    if (this.two && this.two.obj.mesh === hd.obj.mesh) {
      this.two = null;
      if (this.hold[other] && poses[other].present) this._recordSingle(this.hold[other].obj, other, poses[other]);
    }
    if (!this.hold[other] || this.hold[other].obj.mesh !== hd.obj.mesh) {
      const before = this.snaps.get(hd.obj.mesh);
      this.snaps.delete(hd.obj.mesh);
      if (before) {
        const after = this._snapObj(hd.obj.mesh);
        if (!this._sameObj(before, after)) this._push({ kind: 'obj', obj: hd.obj, mesh: hd.obj.mesh, before, after });
      }
      this.ctx.released(hd.obj);
    }
  }
}
