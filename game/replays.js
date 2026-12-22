// Replays in IndexedDB: a replay is the match's settings and seed and the player's inputs by tick
// (the controls when they changed, and seat requests). The engine is deterministic (the per-tick
// state hash equals the native Mosaic module's), so playing the same inputs remakes the match.
const DB = "chads-web-game", STORE = "replays";

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
function done(t) { return new Promise((resolve, reject) => { t.oncomplete = resolve; t.onerror = () => reject(t.error); t.onabort = () => reject(t.error); }); }

export async function saveReplay(record) {
  const db = await open();
  const t = db.transaction(STORE, "readwrite");
  const req = t.objectStore(STORE).put(record);
  await done(t);
  db.close();
  return req.result;
}
export async function listReplays() {
  const db = await open();
  const t = db.transaction(STORE, "readonly");
  const req = t.objectStore(STORE).getAll();
  await done(t);
  db.close();
  return req.result.map(({ events, ...rest }) => ({ ...rest, eventCount: events.length })).sort((a, b) => b.id - a.id);
}
export async function loadReplay(id) {
  const db = await open();
  const t = db.transaction(STORE, "readonly");
  const req = t.objectStore(STORE).get(id);
  await done(t);
  db.close();
  return req.result;
}
// The native game keeps the newest 20 (it prunes to 19 before each new recording): so here.
export async function pruneReplays(keep) {
  const db = await open();
  const t = db.transaction(STORE, "readwrite");
  const store = t.objectStore(STORE);
  const req = store.getAllKeys();
  req.onsuccess = () => {
    const keys = [...req.result].sort((a, b) => b - a);
    for (const key of keys.slice(keep)) store.delete(key);
  };
  await done(t);
  db.close();
}
