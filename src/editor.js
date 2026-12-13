// Editor mode: grab objects with the grip (move / turn, both hands = resize) and grab arm / leg
// points on characters with the trigger (move the controller to re-aim the limb).
import * as THREE from 'three';
import { solveTwoBone, aimBone } from './avatar.js';

const COLORS = { idle: 0x57c7ff, hover: 0xffe14d, active: 0xff8a3d };
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

function yawOf(q) { return _e.setFromQuaternion(q, 'YXZ').y; }

export class Editor {
  /**
   * ctx: { scene, k(), chars(), props(), handPose(side), afterPose(char), released(obj), toast(msg) }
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
  }

  setActive(on) {
    this.group.visible = on;
    if (!on) { this.drag.left = this.drag.right = null; this.hold.left = this.hold.right = null; this.two = null; }
  }

  // ---- handles ---------------------------------------------------------------------
  collect() {
    const out = [];
    for (const c of this.ctx.chars()) {
      if (!c.avatar) continue;
      c.mesh.updateMatrixWorld(true);
      for (const l of c.avatar.limbs()) {
        const [A, B, C] = l.chain;
        out.push({ char: c, kind: l.kind, side: l.side, part: 'mid', chain: l.chain, bone: B, pos: B.getWorldPosition(new THREE.Vector3()) });
        out.push({ char: c, kind: l.kind, side: l.side, part: 'end', chain: l.chain, bone: C, pos: C.getWorldPosition(new THREE.Vector3()) });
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

    for (const side of ['left', 'right']) {
      const h = hands[side], p = poses[side];
      if (!p.present) continue;

      // --- limb dragging (trigger)
      if (h.triggerDown && near[side]) {
        const hd = near[side];
        this.drag[side] = { handle: hd, off: hd.pos.clone().sub(p.pos) };
      }
      const dr = this.drag[side];
      if (dr) {
        if (!h.trigger) this.drag[side] = null;
        else {
          const target = p.pos.clone().add(dr.off);
          const c = dr.handle.char, ch = dr.handle.chain;
          if (dr.handle.part === 'end') solveTwoBone(ch[0], ch[1], ch[2], target, this._pole(dr.handle), false, c.mesh);
          else aimBone(ch[0], ch[1], target, c.mesh);
          ctx.afterPose(c);
        }
      }

      // --- object grabbing (grip)
      if (h.gripDown && !dr) {
        const obj = this._nearestObject(p, objR);
        if (obj) {
          const other = side === 'left' ? 'right' : 'left';
          this._recordSingle(obj, side, p);
          if (this.hold[other] && this.hold[other].obj.mesh === obj.mesh && poses[other].present) {
            const L = poses.left.pos, R = poses.right.pos;
            this.two = {
              obj, d0: Math.max(1e-4, L.distanceTo(R)), mid0: L.clone().add(R).multiplyScalar(0.5),
              ang0: Math.atan2(-(R.z - L.z), R.x - L.x), s0: obj.mesh.scale.x,
              pos0: obj.mesh.position.clone(), yaw0: obj.mesh.rotation.y,
            };
          }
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
      m.scale.setScalar(r * (hd.part === 'end' ? 1.2 : 0.8));
      m.material.color.setHex(active ? COLORS.active : hover ? COLORS.hover : COLORS.idle);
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
    if (!this.hold[other] || this.hold[other].obj.mesh !== hd.obj.mesh) this.ctx.released(hd.obj);
  }
}
