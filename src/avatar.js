// First-person avatar helpers for an MMD SkinnedMesh (three.js MMDLoader output).
//  - bone lookup (Japanese standard names and common English names)
//  - hiding the head geometry so you never see the inside of your own face
//  - procedural stance: walk cycle, squat/crouch with a two-bone leg solver, head look
// All angles are applied in parent space on top of the rest quaternion, so it works with any
// rig whose rest pose is identity-rotated (which is what MMDLoader produces).
import * as THREE from 'three';

const NAMES = {
  center: ['センター', 'center', 'hips'],
  head: ['頭', 'head'],
  neck: ['首', 'neck'],
  torso: ['上半身', 'spine', 'upper body'],
  eyes: ['両目', 'eyes'],
  eyeL: ['左目', 'eye_L'],
  eyeR: ['右目', 'eye_R'],
  thighL: ['左足', 'thigh_L'], kneeL: ['左ひざ', 'shin_L'], ankleL: ['左足首', 'foot_L'],
  thighR: ['右足', 'thigh_R'], kneeR: ['右ひざ', 'shin_R'], ankleR: ['右足首', 'foot_R'],
  armL: ['左腕', 'arm_L'], elbowL: ['左ひじ', 'fore_L'], wristL: ['左手首', 'hand_L'],
  armR: ['右腕', 'arm_R'], elbowR: ['右ひじ', 'fore_R'], wristR: ['右手首', 'hand_R'],
};

const X = new THREE.Vector3(1, 0, 0);
const Z = new THREE.Vector3(0, 0, 1);
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// Forward flexion of a limb is a negative rotation about +X because MMDLoader models face +Z.
const FWD = -1;

function leg(angles, D0, L1, L2, d) {
  const solve = (D) => {
    const dd = clamp(D, Math.abs(L1 - L2) + 0.02, L1 + L2 - 1e-3);
    const hip = Math.acos(clamp((L1 * L1 + dd * dd - L2 * L2) / (2 * L1 * dd), -1, 1));
    const knee = Math.PI - Math.acos(clamp((L1 * L1 + L2 * L2 - dd * dd) / (2 * L1 * L2), -1, 1));
    return { hip, knee };
  };
  const a = solve(D0), b = solve(D0 - d);
  angles.hip = b.hip - a.hip;
  angles.knee = b.knee - a.knee;
}

export class Avatar {
  constructor(mesh) {
    this.mesh = mesh;
    this.bones = mesh.skeleton.bones;
    this.b = {};
    for (const [key, names] of Object.entries(NAMES)) {
      this.b[key] = names.map((n) => this.bones.find((bn) => bn.name === n)).find(Boolean) || null;
    }
    mesh.updateMatrixWorld(true);
    this.rest = new Map();
    for (const bone of Object.values(this.b)) {
      if (bone) this.rest.set(bone, { p: bone.position.clone(), q: bone.quaternion.clone(), w: bone.getWorldPosition(new THREE.Vector3()) });
    }
    const head = this.b.head;
    const headW = head ? this.rest.get(head).w : new THREE.Vector3(0, 15, 0);
    this.eyeLocal = this.b.eyes
      ? this.rest.get(this.b.eyes).w.clone()
      : headW.clone().add(new THREE.Vector3(0, 1.7, 0.4));
    // Model height measure used for scaling (units): eye height above the floor.
    this.eyeHeight = Math.max(1, this.eyeLocal.y);

    this.legs = ['L', 'R'].map((s) => {
      const t = this.b['thigh' + s], k = this.b['knee' + s], a = this.b['ankle' + s];
      if (!t || !k || !a) return null;
      const pt = this.rest.get(t).w, pk = this.rest.get(k).w, pa = this.rest.get(a).w;
      return { t, k, a, L1: pt.distanceTo(pk), L2: pk.distanceTo(pa), D0: pt.y - pa.y, ang: { hip: 0, knee: 0 } };
    });
    this.arms = ['L', 'R'].map((s) => {
      const a = this.b['arm' + s], e = this.b['elbow' + s];
      if (!a || !e) return null;
      const dir = this.rest.get(e).w.clone().sub(this.rest.get(a).w).normalize();
      // T-pose arms get lowered about Z; A-pose arms already hang
      const relax = Math.abs(dir.y) > 0.5 ? 0 : -Math.sign(dir.x || 1) * 1.15;
      return { a, relax };
    });
    this.hasLegs = !!(this.legs[0] && this.legs[1]);
    this.phase = 0;
    this.amp = 0;
    this.headSet = new Set();
    if (head) head.traverse((o) => { if (o.isBone) this.headSet.add(o); });
    this._orig = null;
    this.headHidden = false;
  }

  // ---- head hiding ---------------------------------------------------------------------
  setHeadHidden(hide) {
    const g = this.mesh.geometry;
    if (hide === this.headHidden || !this.b.head || !g.index) return;
    if (!hide) {
      if (this._orig) {
        g.setIndex(this._orig.index);
        g.clearGroups();
        for (const gr of this._orig.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
      }
      this.headHidden = false;
      return;
    }
    if (!this._orig) this._orig = { index: g.index, groups: g.groups.map((x) => ({ ...x })) };
    const skinIdx = g.attributes.skinIndex, skinW = g.attributes.skinWeight;
    const headIdx = new Set();
    this.bones.forEach((bn, i) => { if (this.headSet.has(bn)) headIdx.add(i); });
    const n = skinIdx.count;
    const hidden = new Uint8Array(n);
    for (let v = 0; v < n; v++) {
      let w = 0;
      for (let c = 0; c < 4; c++) if (headIdx.has(skinIdx.getComponent(v, c))) w += skinW.getComponent(v, c);
      hidden[v] = w >= 0.5 ? 1 : 0;
    }
    const src = this._orig.index.array;
    const out = new Uint32Array(src.length);
    let o = 0;
    const groups = this._orig.groups.length ? this._orig.groups : [{ start: 0, count: src.length, materialIndex: 0 }];
    g.clearGroups();
    for (const gr of groups) {
      const start = o;
      for (let i = gr.start; i < gr.start + gr.count; i += 3) {
        const a = src[i], b = src[i + 1], c = src[i + 2];
        if (hidden[a] + hidden[b] + hidden[c] >= 2) continue;
        out[o++] = a; out[o++] = b; out[o++] = c;
      }
      g.addGroup(start, o - start, gr.materialIndex);
    }
    g.setIndex(new THREE.BufferAttribute(out.slice(0, o), 1));
    this.headHidden = true;
  }

  // ---- pose ----------------------------------------------------------------------------
  resetPose() {
    for (const [bone, r] of this.rest) { bone.position.copy(r.p); bone.quaternion.copy(r.q); }
    this.amp = 0;
  }

  _rotX(bone, angle) {
    const r = this.rest.get(bone);
    if (!r) return;
    bone.quaternion.copy(r.q).premultiply(_q.setFromAxisAngle(X, angle));
  }

  /**
   * @param dt seconds
   * @param s { speed: m/s horizontal, crouch: 0..1, dropUnits: full-crouch hip drop in model units }
   */
  stance(dt, s) {
    const walking = clamp(s.speed / 1.6, 0, 2.2);
    this.amp += (clamp(walking, 0, 1.3) - this.amp) * Math.min(1, dt * 8);
    this.phase += (s.speed * dt / 1.35) * Math.PI * 2;
    const squat = clamp(s.crouch, 0, 1);
    const drop = squat * s.dropUnits;

    if (this.b.center) {
      const r = this.rest.get(this.b.center);
      const bob = Math.abs(Math.sin(this.phase)) * 0.012 * this.eyeHeight * this.amp;
      this.b.center.position.set(r.p.x, r.p.y - drop - bob, r.p.z);
    }
    if (this.hasLegs) {
      this.legs.forEach((lg, i) => {
        leg(lg.ang, lg.D0, lg.L1, lg.L2, drop);
        const ph = this.phase + (i ? Math.PI : 0);
        const swing = Math.sin(ph) * 0.55 * this.amp;
        const kneeW = Math.max(0, Math.cos(ph)) * 0.9 * this.amp;
        const hip = lg.ang.hip + swing; // positive = forward
        const knee = lg.ang.knee + kneeW;
        this._rotX(lg.t, FWD * hip);
        this._rotX(lg.k, -FWD * knee);
        this._rotX(lg.a, FWD * (knee - hip)); // keeps the sole level
      });
    }
    this.arms.forEach((arm, i) => {
      if (!arm) return;
      const ph = this.phase + (i ? Math.PI : 0); // same-side leg phase; the arm swings opposite
      const swing = FWD * -Math.sin(ph) * 0.45 * this.amp;
      const r = this.rest.get(arm.a);
      arm.a.quaternion.copy(r.q)
        .premultiply(_q.setFromAxisAngle(Z, arm.relax))
        .premultiply(_q2.setFromAxisAngle(X, swing));
    });
  }

  /** Limb chains for IK / editing: [{side, kind, chain:[A,B,C]}] */
  limbs() {
    const out = [];
    for (const s of ['L', 'R']) {
      const arm = [this.b['arm' + s], this.b['elbow' + s], this.b['wrist' + s]];
      if (arm.every(Boolean)) out.push({ side: s, kind: 'arm', chain: arm });
      const leg = [this.b['thigh' + s], this.b['knee' + s], this.b['ankle' + s]];
      if (leg.every(Boolean)) out.push({ side: s, kind: 'leg', chain: leg });
    }
    return out;
  }

  // Make the head bone's world orientation equal to `worldQuat` (headset orientation).
  lookWorld(worldQuat, strengthNeck = 0.35) {
    const head = this.b.head;
    if (!head) return;
    const neck = this.b.neck;
    this.mesh.updateMatrixWorld(true);
    // target for head = camera orientation turned to face model +Z at neutral
    _q2.setFromAxisAngle(_v.set(0, 1, 0), Math.PI);
    const target = worldQuat.clone().multiply(_q2);
    if (neck) {
      const parentW = neck.parent.getWorldQuaternion(_q).clone();
      const neckTarget = new THREE.Quaternion().slerpQuaternions(this.mesh.getWorldQuaternion(new THREE.Quaternion()), target, strengthNeck);
      neck.quaternion.copy(parentW.invert().multiply(neckTarget));
      this.mesh.updateMatrixWorld(true);
    }
    const pw = head.parent.getWorldQuaternion(_q).clone();
    head.quaternion.copy(pw.invert().multiply(target));
  }

  eyeWorld(out) {
    const head = this.b.head;
    if (this.b.eyes) return this.b.eyes.getWorldPosition(out);
    if (!head) return out.copy(this.eyeLocal).applyMatrix4(this.mesh.matrixWorld);
    head.getWorldPosition(out);
    head.getWorldQuaternion(_q);
    _v2.set(0, 1.7, 0.4).multiplyScalar(this.mesh.scale.x).applyQuaternion(_q);
    return out.add(_v2);
  }
}

// ---- world-space limb IK ---------------------------------------------------------------
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _u = new THREE.Vector3(), _p = new THREE.Vector3(), _n = new THREE.Vector3();
const _wq = new THREE.Quaternion(), _pq = new THREE.Quaternion(), _dq = new THREE.Quaternion();

function rotateBoneWorld(bone, qWorld) {
  bone.getWorldQuaternion(_wq);
  bone.parent.getWorldQuaternion(_pq).invert();
  bone.quaternion.copy(_pq.multiply(qWorld).multiply(_wq));
}

/** Set a bone's world orientation (the bone keeps its position). */
export function orientBone(bone, targetWorld, root) {
  bone.getWorldQuaternion(_q);
  _dq.copy(targetWorld).multiply(_q.invert());
  rotateBoneWorld(bone, _dq);
  root.updateMatrixWorld(true);
}

/** Like aimBone, but the "tip" is a world point P that moves with the bone (e.g. the eyes). */
export function aimBonePoint(A, P, T, root) {
  const pa = A.getWorldPosition(_a);
  const from = _u.copy(P).sub(pa).normalize();
  const to = _p.copy(T).sub(pa).normalize();
  if (!isFinite(to.x) || from.lengthSq() < 1e-8) return;
  _dq.setFromUnitVectors(from, to);
  rotateBoneWorld(A, _dq);
  root.updateMatrixWorld(true);
}

/** Rotate bone A so that the direction A->B points at target T (single-bone aim). */
export function aimBone(A, B, T, root) {
  const pa = A.getWorldPosition(_a), pb = B.getWorldPosition(_b);
  const from = _u.copy(pb).sub(pa).normalize();
  const to = _p.copy(T).sub(pa).normalize();
  if (!isFinite(to.x) || from.lengthSq() < 1e-8) return;
  _dq.setFromUnitVectors(from, to);
  rotateBoneWorld(A, _dq);
  root.updateMatrixWorld(true);
}

/**
 * Analytic two-bone IK in world space (shoulder A, elbow B, wrist C -> target T).
 * `pole` is a world direction the middle joint should bend toward when the limb is straight,
 * or always when `forcePole` is set.
 */
export function solveTwoBone(A, B, C, T, pole, forcePole, root) {
  const pa = A.getWorldPosition(new THREE.Vector3());
  const pb = B.getWorldPosition(new THREE.Vector3());
  const pc = C.getWorldPosition(new THREE.Vector3());
  const L1 = pa.distanceTo(pb), L2 = pb.distanceTo(pc);
  if (L1 < 1e-5 || L2 < 1e-5) return;
  const to = new THREE.Vector3().subVectors(T, pa);
  let d = to.length();
  if (d < 1e-5) return;
  const u = to.clone().divideScalar(d);
  d = clamp(d, Math.abs(L1 - L2) + 1e-3 * (L1 + L2), L1 + L2 - 1e-3 * (L1 + L2));
  const hint = forcePole ? pole.clone() : new THREE.Vector3().subVectors(pb, pa);
  let perp = hint.sub(u.clone().multiplyScalar(hint.dot(u)));
  if (perp.lengthSq() < 1e-6 * d * d) perp = pole.clone().sub(u.clone().multiplyScalar(pole.dot(u)));
  perp.normalize();
  const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
  const pbNew = pa.clone().addScaledVector(u, a).addScaledVector(perp, h);
  _dq.setFromUnitVectors(pb.clone().sub(pa).normalize(), pbNew.clone().sub(pa).normalize());
  rotateBoneWorld(A, _dq);
  root.updateMatrixWorld(true);
  const pb2 = B.getWorldPosition(new THREE.Vector3());
  const pc2 = C.getWorldPosition(new THREE.Vector3());
  const reach = pa.clone().addScaledVector(u, d);
  _dq.setFromUnitVectors(pc2.sub(pb2).normalize(), reach.sub(pb2).normalize());
  rotateBoneWorld(B, _dq);
  root.updateMatrixWorld(true);
}
