// Online library: a small JSON manifest listing downloadable models / motions / audio, so content can be
// pulled into the scene from inside VR (no file picker needed). Hosting: any static host with CORS
// (GitHub Pages, Cloudflare R2 / a Worker, ...). Relative URLs resolve against the manifest URL.
//
//   { "name": "My library",
//     "items": [
//       { "name": "Model A", "type": "model",  "url": "models/model-a.zip" },
//       { "name": "Dance B", "type": "motion", "url": "motions/dance-b.vmd" },
//       { "name": "Song",    "type": "audio",  "url": "audio/song.mp3" },
//       { "name": "Stage",   "type": "stage",  "url": "stages/stage.zip" } ] }
//
// "model" is added as a character, "stage" as a stage / prop. A model zip may hold the PMX with its textures.
import { addFile, extOf } from './assets.js';

export const TYPES = ['model', 'stage', 'motion', 'audio', 'pose'];

export class Library {
  constructor() {
    this.url = '';
    this.name = '';
    this.items = [];
    this.state = 'idle'; // idle | loading | ready | error
    this.error = '';
  }

  /** Loads a manifest. `url` may be relative to the page; empty = ./library.json. Returns the item count. */
  async load(url) {
    this.url = url || 'library.json';
    this.state = 'loading'; this.error = '';
    try {
      const base = new URL(this.url, location.href);
      const res = await fetch(base.href, { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      const list = Array.isArray(json) ? json : (json.items || []);
      this.name = json.name || '';
      this.items = list
        .filter((it) => it && it.url)
        .map((it) => {
          const href = new URL(it.url, base).href;
          const guess = (extOf(it.url.split('?')[0]) === 'vmd' ? 'motion' : extOf(it.url.split('?')[0]) === 'vpd' ? 'pose' : 'model');
          const type = TYPES.includes(it.type) ? it.type : guess;
          return { name: String(it.name || decodeURIComponent(it.url.split('/').pop())), type, url: href, done: null, busy: false };
        });
      this.state = 'ready';
      return this.items.length;
    } catch (e) {
      this.items = [];
      this.state = 'error';
      this.error = e.message || String(e);
      throw e;
    }
  }

  /** Downloads an item into the asset bag. Returns the bag keys that were added (models / motions / ...). */
  async fetchItem(item, bag, log, onProgress) {
    if (item.done && item.done.length) return item.done;
    if (item.busy) return [];
    item.busy = true;
    try {
      const res = await fetch(item.url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const total = +res.headers.get('content-length') || 0;
      let blob;
      if (res.body && total && onProgress) {
        const reader = res.body.getReader();
        const parts = [];
        let got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value); got += value.length;
          onProgress(got / total);
        }
        blob = new Blob(parts);
      } else blob = await res.blob();
      const before = new Set(bag.files.keys());
      const fname = decodeURIComponent(new URL(item.url).pathname.split('/').pop() || item.name);
      await addFile(bag, blob, fname, log);
      item.done = [...bag.files.keys()].filter((k) => !before.has(k));
      if (!item.done.length) item.done = [...bag.files.keys()].filter((k) => k.endsWith(fname.toLowerCase()));
      return item.done;
    } finally {
      item.busy = false;
    }
  }
}
