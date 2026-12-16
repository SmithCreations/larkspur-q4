// Saved data. The tape (audio chunks) lives in IndexedDB; the small session
// record (knob positions, counter, settings) lives in localStorage.

const DB = 'larkspur-q4', STORE = 'chunks', SESSION = 'larkspur.session.v1';
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  });
  return dbp;
}

function tx(mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(out && out.value !== undefined ? out.value : out);
    t.onerror = t.onabort = () => reject(t.error || new Error('Storage write failed'));
  }));
}

export const store = {
  available: true,
  async check() {
    try { await open(); this.available = true; } catch { this.available = false; }
    return this.available;
  },
  putChunks(list) {
    return tx('readwrite', s => { for (const c of list) s.put(c.buf, c.t + ':' + c.i); });
  },
  loadChunks() {
    return tx('readonly', s => {
      const out = { value: [] };
      s.openCursor().onsuccess = e => {
        const cur = e.target.result;
        if (!cur) return;
        const [t, i] = String(cur.key).split(':').map(Number);
        out.value.push({ t, i, buf: cur.value });
        cur.continue();
      };
      return out;
    });
  },
  clearChunks() { return tx('readwrite', s => { s.clear(); }); },
  async replaceChunks(list) { await this.clearChunks(); if (list.length) await this.putChunks(list); },

  loadSession() {
    try { return JSON.parse(localStorage.getItem(SESSION)); } catch { return null; }
  },
  saveSession(s) {
    try { localStorage.setItem(SESSION, JSON.stringify(s)); return true; } catch { return false; }
  },
  async space() {
    try {
      const e = await navigator.storage.estimate();
      return { used: e.usage || 0, free: Math.max(0, (e.quota || 0) - (e.usage || 0)) };
    } catch { return null; }
  },
  async persist() {
    try { return !!(navigator.storage && navigator.storage.persist && await navigator.storage.persist()); } catch { return false; }
  },
};
