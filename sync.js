/* Sincronització amb Firebase: inici de sessió amb Google i còpia de tot a Firestore.
   Es carrega només si hi ha configuració (firebase-config.js) i l'usuari activa el núvol.

   Model:
   - IndexedDB continua sent la font local; l'app funciona igual sense connexió.
   - Cada desada local s'apunta a una cua (localStorage «syncq») i aquí es puja a
     users/{uid}/{magatzem}/{id} com { ts, sts, deleted, json | bytes+type }.
   - Esborrar puja una «làpida» (deleted: true) perquè els altres dispositius també ho esborrin.
   - Conflictes: guanya el canvi amb el ts (hora del dispositiu) més recent.
   - Per rebre canvis s'escolten els documents amb sts (hora del servidor) posterior a l'última vista. */

const V = '13.5.0', CDN = `https://www.gstatic.com/firebasejs/${V}/`;
const { initializeApp } = await import(CDN + 'firebase-app.js');
const { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult, signOut: fbSignOut }
  = await import(CDN + 'firebase-auth.js');
const { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, getDocs, setDoc, onSnapshot,
  query, where, Timestamp, Bytes, serverTimestamp } = await import(CDN + 'firebase-firestore.js');

const STORES = ['nodes', 'entries', 'links', 'log', 'blobs'];
const MAX_DOC = 1_000_000;
let api, auth, db, user = null, unsubs = [], flushT = 0, warnedBig = false;
const inflight = new Set();
const listeners = new Set();
export const state = { user: null, ready: false, error: null };
const notify = () => listeners.forEach(f => f(state));
export const onState = f => { listeners.add(f); f(state); return () => listeners.delete(f); };

export async function init(a) {
  api = a;
  const app = initializeApp(api.config);
  auth = getAuth(app);
  try {
    db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  } catch {
    db = initializeFirestore(app, {}); // navegadors sense IndexedDB persistent: només memòria
  }
  getRedirectResult(auth).catch(e => { state.error = e.message; notify(); })
    .finally(() => localStorage.removeItem('syncRedirect'));
  await new Promise(res => {
    let first = true;
    onAuthStateChanged(auth, async u => {
      if (u) await attach(u); else detach();
      if (first) { first = false; res(); }
    });
  });
}

export async function signIn() {
  const p = new GoogleAuthProvider();
  p.setCustomParameters({ prompt: 'select_account' });
  try { await signInWithPopup(auth, p); }
  catch (e) {
    if (/popup-blocked|operation-not-supported|popup-closed-by-browser/.test(e.code || '')) {
      localStorage.setItem('syncRedirect', '1'); // en tornar de Google, l'app ha de carregar aquest mòdul per recollir la sessió
      return signInWithRedirect(auth, p);
    }
    if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return;
    throw e;
  }
}
export async function signOut() {
  await fbSignOut(auth);
}

const keyTs = () => 'syncTs:' + user.uid;
const loadSince = () => { try { return JSON.parse(localStorage.getItem(keyTs()) || 'null'); } catch { return null; } };
const saveSince = s => localStorage.setItem(keyTs(), JSON.stringify(s));

async function attach(u) {
  if (user?.uid === u.uid) return;
  detach();
  user = u; state.user = { uid: u.uid, email: u.email, name: u.displayName }; state.error = null;
  localStorage.setItem('syncUid', u.uid);
  notify();
  try {
    let since = loadSince();
    if (!since) since = await fullMerge(); // primer cop en aquest dispositiu: ajunta-ho tot
    for (const s of STORES) listen(s, since);
    state.ready = true; notify();
    flush();
  } catch (e) { state.error = e.message || String(e); notify(); }
}
function detach() {
  unsubs.forEach(f => f()); unsubs = [];
  if (user) { localStorage.removeItem('syncUid'); localStorage.removeItem('syncq'); }
  user = null; state.user = null; state.ready = false; notify();
}

const col = s => collection(db, 'users', user.uid, s);
const ref = (s, id) => doc(db, 'users', user.uid, s, id);
const msOf = t => (t && t.toMillis ? t.toMillis() : 0);

function decode(store, r) {
  if (store === 'blobs') {
    const u8 = r.bytes.toUint8Array();
    return { id: r.id, type: r.type, data: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength), _ts: r.ts };
  }
  return JSON.parse(r.json);
}
function encode(store, v) {
  const base = { ts: v._ts || Date.now(), sts: serverTimestamp(), deleted: false };
  if (store === 'blobs') return { ...base, id: v.id, type: v.type, bytes: Bytes.fromUint8Array(new Uint8Array(v.data)) };
  return { ...base, json: JSON.stringify(v) };
}

// Aplica un document remot a la base local si és més nou que el que hi ha
async function apply(store, id, r) {
  if (api.queued(store, id)) return false; // hi ha un canvi local pendent de pujar: aquest mana
  const l = await api.getOne(store, id);
  const lts = l?._ts || 0;
  if (r.deleted) {
    if (!l || lts > r.ts) return false;
    await api.rawDel(store, id);
    api.S[store]?.delete(id);
    if (store === 'blobs') api.forgetBlob(id);
    return true;
  }
  if (l && lts >= r.ts) return false;
  const v = decode(store, { ...r, id });
  await api.rawPut(store, v);
  api.S[store]?.set(id, v);
  if (store === 'blobs') api.forgetBlob(id);
  return true;
}

async function fullMerge() {
  const since = {};
  let changed = false;
  for (const s of STORES) {
    const snap = await getDocs(col(s));
    const remote = new Map();
    let max = 0;
    snap.forEach(d => { const r = d.data(); remote.set(d.id, r); max = Math.max(max, msOf(r.sts)); });
    for (const [id, r] of remote) if (await apply(s, id, r)) changed = true;
    for (const l of await api.getAll(s)) {
      const r = remote.get(l.id);
      if (!r || (l._ts || 0) > r.ts) api.enqueue(s, l.id);
    }
    since[s] = max;
  }
  saveSince(since);
  if (changed) api.changed();
  return since;
}

function listen(s, since) {
  const q = query(col(s), where('sts', '>', Timestamp.fromMillis(since[s] || 0)));
  unsubs.push(onSnapshot(q, async snap => {
    let changed = false, max = since[s] || 0;
    for (const ch of snap.docChanges()) {
      if (ch.type === 'removed' || ch.doc.metadata.hasPendingWrites) continue;
      const r = ch.doc.data();
      max = Math.max(max, msOf(r.sts));
      if (await apply(s, ch.doc.id, r)) changed = true;
    }
    if (max > (since[s] || 0)) { since[s] = max; saveSince(since); }
    if (changed) api.changed();
  }, e => {
    state.error = e.message; notify();
    setTimeout(() => { if (user) { state.error = null; listen(s, since); } }, 30000); // torna a escoltar
  }));
}

// Si una pujada falla (sense permís momentani, xarxa…), es torna a provar al cap d'una estona
const failed = new Set();
let retryT = 0;
function retrySoon() { clearTimeout(retryT); retryT = setTimeout(() => { failed.clear(); flush(); }, 20000); }
export function flushSoon() { clearTimeout(flushT); flushT = setTimeout(flush, 400); }
export async function flush() {
  if (!user) return;
  const q = api.queue();
  for (const key of Object.keys(q)) {
    if (inflight.has(key)) continue;
    const [s, id] = key.split('|');
    const v = await api.getOne(s, id);
    const data = v ? encode(s, v) : { ts: Date.now(), sts: serverTimestamp(), deleted: true };
    if (data.bytes && data.bytes.toUint8Array().byteLength > MAX_DOC) {
      if (!warnedBig) { warnedBig = true; api.toast('Una foto és massa gran per al núvol; es queda només aquí'); }
      api.dequeue(key, q[key]); continue;
    }
    inflight.add(key); failed.delete(key);
    const mark = q[key];
    // amb la cache persistent, setDoc es resol quan el servidor ho confirma (sense connexió, quan torni)
    setDoc(ref(s, id), data)
      .then(() => { api.dequeue(key, mark); if (state.error && !failed.size) state.error = null; })
      .catch(e => { failed.add(key); state.error = e.message; retrySoon(); })
      .finally(() => { inflight.delete(key); notify(); });
  }
  notify();
}
export const pending = () => Object.keys(api?.queue() || {}).length;
