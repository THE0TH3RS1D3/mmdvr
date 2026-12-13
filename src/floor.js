// Walkable-floor lookup for stage / prop meshes: triangles are baked to world space (bind pose)
// and bucketed in an XZ grid so height queries are cheap enough to run every frame.
import * as THREE from 'three';

const _v = new THREE.Vector3();

export class FloorMap {
  constructor(cell = 6) {
    this.cell = cell;
    this.clear();
  }

  clear() {
    this.tris = [];      // Float32Array(9) per triangle (world space)
    this.grid = new Map();
    this.big = [];       // huge triangles (ground planes) are tested every query
    this.sources = [];
  }

  get empty() { return this.tris.length === 0; }

  setMeshes(meshes) {
    this.clear();
    this.sources = meshes;
    for (const m of meshes) this._addMesh(m);
  }

  rebuild() { this.setMeshes(this.sources); }

  _addMesh(mesh) {
    mesh.updateMatrixWorld(true);
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const idx = g.index;
    const n = idx ? idx.count : pos.count;
    const w = mesh.matrixWorld;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), nrm = new THREE.Vector3();
    for (let i = 0; i < n; i += 3) {
      const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2;
      a.fromBufferAttribute(pos, ia).applyMatrix4(w);
      b.fromBufferAttribute(pos, ib).applyMatrix4(w);
      c.fromBufferAttribute(pos, ic).applyMatrix4(w);
      nrm.subVectors(b, a).cross(_v.subVectors(c, a));
      const len = nrm.length();
      if (len < 1e-9 || Math.abs(nrm.y) / len < 0.3) continue; // walls are not floors
      const t = new Float32Array([a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z]);
      this._insert(t);
    }
  }

  _insert(t) {
    const id = this.tris.length;
    this.tris.push(t);
    const minx = Math.min(t[0], t[3], t[6]), maxx = Math.max(t[0], t[3], t[6]);
    const minz = Math.min(t[2], t[5], t[8]), maxz = Math.max(t[2], t[5], t[8]);
    const x0 = Math.floor(minx / this.cell), x1 = Math.floor(maxx / this.cell);
    const z0 = Math.floor(minz / this.cell), z1 = Math.floor(maxz / this.cell);
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > 400) { this.big.push(id); return; }
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const key = x * 73856093 ^ z * 19349663;
        let list = this.grid.get(key);
        if (!list) this.grid.set(key, (list = []));
        list.push(id);
      }
    }
  }

  _test(id, x, z, maxY, best) {
    const t = this.tris[id];
    const d = (t[2] - t[8]) * (t[3] - t[6]) + (t[6] - t[0]) * (t[5] - t[8]);
    if (Math.abs(d) < 1e-12) return best;
    const l1 = ((t[5] - t[8]) * (x - t[6]) + (t[6] - t[3]) * (z - t[8])) / ((t[5] - t[8]) * (t[0] - t[6]) + (t[6] - t[3]) * (t[2] - t[8]));
    const l2 = ((t[8] - t[2]) * (x - t[6]) + (t[0] - t[6]) * (z - t[8])) / ((t[5] - t[8]) * (t[0] - t[6]) + (t[6] - t[3]) * (t[2] - t[8]));
    const l3 = 1 - l1 - l2;
    const e = -1e-4;
    if (l1 < e || l2 < e || l3 < e) return best;
    const y = l1 * t[1] + l2 * t[4] + l3 * t[7];
    return y <= maxY && y > best ? y : best;
  }

  /** Highest walkable surface at (x, z) that is not above maxY, or null. */
  height(x, z, maxY) {
    let best = -Infinity;
    const list = this.grid.get(Math.floor(x / this.cell) * 73856093 ^ Math.floor(z / this.cell) * 19349663);
    if (list) for (const id of list) best = this._test(id, x, z, maxY, best);
    for (const id of this.big) best = this._test(id, x, z, maxY, best);
    return best === -Infinity ? null : best;
  }
}
