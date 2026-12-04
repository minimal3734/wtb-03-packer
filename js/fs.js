// File System Access helpers (Chrome/Edge): remember folder handles in
// IndexedDB, list Serum tables, read/write pack files.

const DB = 'wtb03-packer', STORE = 'handles';

function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function remember(key, handle) {
  const d = await db();
  await new Promise((res, rej) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(handle, key); t.oncomplete = res; t.onerror = () => rej(t.error); });
}

export async function recall(key) {
  const d = await db();
  return new Promise((res, rej) => { const r = d.transaction(STORE).objectStore(STORE).get(key); r.onsuccess = () => res(r.result || null); r.onerror = () => rej(r.error); });
}

export async function ensurePermission(handle, mode) {
  const opts = { mode };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  return (await handle.requestPermission(opts)) === 'granted';
}

// Recursive listing of *.wav below a folder: [{folder, name, handle}], sorted.
export async function listTables(root) {
  const out = [];
  async function walk(dir, path) {
    for await (const [name, h] of dir.entries()) {
      if (name.startsWith('.')) continue;
      if (h.kind === 'directory') await walk(h, path ? `${path}/${name}` : name);
      else if (/\.wav$/i.test(name)) out.push({ folder: path || '(Hauptordner)', name: name.replace(/\.wav$/i, ''), file: name, path: path ? `${path}/${name}` : name, handle: h });
    }
  }
  await walk(root, '');
  const coll = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
  out.sort((a, b) => coll.compare(a.folder, b.folder) || coll.compare(a.name, b.name));
  return out;
}

export async function readBytes(handle) {
  return new Uint8Array(await (await handle.getFile()).arrayBuffer());
}

export async function writeBytes(dir, name, bytes) {
  const h = await dir.getFileHandle(name, { create: true });
  const w = await h.createWritable();
  await w.write(bytes);
  await w.close();
}

export async function exists(dir, name) {
  try { await dir.getFileHandle(name); return true; } catch { return false; }
}
