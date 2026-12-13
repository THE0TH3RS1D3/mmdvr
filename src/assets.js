// Asset intake: files, folders, drag & drop and zip archives -> one virtual file tree.
// Mirrors MMD Studio's "open like a folder" idea: everything dropped is flattened into
// a bag, classified by extension and textures are resolved by relative path or file name.

const KINDS = {
  model: ['pmx', 'pmd'],
  motion: ['vmd'],
  pose: ['vpd'],
  audio: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus', 'webm'],
  zip: ['zip'],
};

export const extOf = (name) => (name.split('.').pop() || '').toLowerCase();
export const baseName = (path) => path.split('/').pop();
export const dirName = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '');

export function normalizePath(path) {
  const out = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') { out.pop(); continue; }
    out.push(part);
  }
  return out.join('/');
}

const TRANSPARENT_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export class AssetBag {
  constructor() {
    this.files = new Map(); // normalized lower-case path -> { path, blob }
    this.urls = new Map();
    this.byName = new Map(); // lower-case base name -> [keys]
    this.missing = new Set();
  }

  add(path, blob) {
    const clean = normalizePath(path);
    if (!clean) return;
    const key = clean.toLowerCase();
    this.files.set(key, { path: clean, blob });
    const b = baseName(key);
    if (!this.byName.has(b)) this.byName.set(b, []);
    if (!this.byName.get(b).includes(key)) this.byName.get(b).push(key);
  }

  list(kind) {
    const exts = KINDS[kind];
    return [...this.files.entries()]
      .filter(([, f]) => exts.includes(extOf(f.path)))
      .map(([key, f]) => ({ key, path: f.path, name: baseName(f.path), blob: f.blob }));
  }

  get size() { return this.files.size; }

  urlFor(key) {
    if (!this.urls.has(key)) this.urls.set(key, URL.createObjectURL(this.files.get(key).blob));
    return this.urls.get(key);
  }

  // Used as LoadingManager URL modifier. Texture URLs look like res://<model dir>/<relative path>.
  resolve(url) {
    if (!url.startsWith('res://')) return url;
    let raw = url.slice(6);
    try { raw = decodeURIComponent(raw); } catch { /* keep raw */ }
    const key = normalizePath(raw).toLowerCase();
    if (this.files.has(key)) return this.urlFor(key);
    const hits = this.byName.get(baseName(key));
    if (hits && hits.length) {
      // prefer the candidate whose path shares the longest suffix with the request
      const parts = key.split('/').reverse();
      let best = hits[0], score = -1;
      for (const h of hits) {
        const hp = h.split('/').reverse();
        let s = 0;
        while (s < parts.length && s < hp.length && parts[s] === hp[s]) s++;
        if (s > score) { score = s; best = h; }
      }
      return this.urlFor(best);
    }
    this.missing.add(baseName(key));
    return TRANSPARENT_PNG;
  }
}

function decodeName(bytes) {
  const u8 = Uint8Array.from(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch { /* fall through */ }
  try { return new TextDecoder('shift_jis').decode(u8); } catch { return new TextDecoder().decode(u8); }
}

async function addZip(bag, blob, prefix, depth, log) {
  if (typeof JSZip === 'undefined') throw new Error('JSZip is not loaded');
  const zip = await JSZip.loadAsync(blob, { decodeFileName: decodeName });
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  for (const name of names) {
    const entry = zip.files[name];
    const safe = normalizePath(name);
    if (!safe) continue;
    const ext = extOf(safe);
    const wanted = KINDS.model.includes(ext) || KINDS.motion.includes(ext) || KINDS.pose.includes(ext) ||
      KINDS.audio.includes(ext) || /^(png|jpe?g|bmp|tga|gif|spa|sph|webp|dds)$/.test(ext);
    if (ext === 'zip' && depth < 2) {
      await addZip(bag, await entry.async('blob'), prefix + safe.replace(/\.zip$/i, '') + '/', depth + 1, log);
    } else if (wanted) {
      bag.add(prefix + safe, await entry.async('blob'));
    }
  }
  log?.(`zip: ${names.length} entries`);
}

export async function addFile(bag, file, path, log) {
  const ext = extOf(path);
  if (ext === 'zip') await addZip(bag, file, '', 0, log);
  else bag.add(path, file);
}

async function readEntry(entry, path, out) {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej));
    out.push([file, path + file.name]);
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const child of batch) await readEntry(child, path + entry.name + '/', out);
    }
  }
}

// FileList from <input> (optionally with webkitRelativePath) or a drop DataTransfer.
export async function ingest(bag, source, log) {
  const pairs = [];
  if (source && source.items && source.items.length && source.items[0].webkitGetAsEntry) {
    const entries = [...source.items].map((i) => i.webkitGetAsEntry()).filter(Boolean);
    for (const e of entries) await readEntry(e, '', pairs);
  } else {
    for (const f of source.files || source) pairs.push([f, f.webkitRelativePath || f.name]);
  }
  for (const [file, path] of pairs) await addFile(bag, file, path, log);
  return pairs.length;
}
