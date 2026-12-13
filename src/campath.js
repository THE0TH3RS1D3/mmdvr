// MMD camera motion (VMD camera frames) sampled into an eye position / orientation.
import * as THREE from 'three';

export class CamPath {
  constructor(vmd, builder, name) {
    this.name = name;
    this.count = (vmd.cameras || []).length;
    this.valid = this.count > 0;
    this.duration = 0;
    if (!this.valid) return;
    const clip = builder.buildCameraAnimation(vmd);
    this.duration = clip.duration;
    this.dummy = new THREE.PerspectiveCamera();
    this.target = new THREE.Object3D();
    this.target.name = 'target';
    this.dummy.add(this.target);
    this.mixer = new THREE.AnimationMixer(this.dummy);
    this.mixer.clipAction(clip).play();
    this._qi = new THREE.Quaternion();
    this._m = new THREE.Matrix4();
    this._up = new THREE.Vector3();
  }

  /** t in seconds. out = { eye, quat, fov, center } */
  sample(t, out) {
    this.mixer.setTime(Math.min(Math.max(t, 0), this.duration));
    const d = this.dummy;
    const center = this.target.position;
    const R = d.quaternion;
    this._qi.copy(R).invert();
    // the builder stores position = R * (center + (0,0,-distance)); undo that to get the offset
    const off = d.position.clone().applyQuaternion(this._qi).sub(center);
    out.eye = (out.eye || new THREE.Vector3()).copy(center).add(off.applyQuaternion(R));
    out.center = (out.center || new THREE.Vector3()).copy(center);
    this._up.set(0, 1, 0).applyQuaternion(R);
    if (out.eye.distanceToSquared(center) < 1e-6) out.quat = (out.quat || new THREE.Quaternion()).copy(R);
    else {
      this._m.lookAt(out.eye, center, this._up);
      out.quat = (out.quat || new THREE.Quaternion()).setFromRotationMatrix(this._m);
    }
    out.fov = d.fov;
    return out;
  }
}
