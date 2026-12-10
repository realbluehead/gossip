/* Sincronització amb Firebase: inici de sessió amb Google i diaris a Firestore.

   Estructura al núvol:
     diaries/{diari}                 → { name, color, owner, ownerEmail, public, editors[], readers[], created, ts, sts, deleted }
     diaries/{diari}/{magatzem}/{id} → { ts, sts, deleted, json | bytes+type }   (magatzem: nodes, entries, links, log, blobs)
   Les regles (firestore.rules) deixen llegir el diari al propietari, als convidats (editors/readers, per correu)
   i a tothom amb sessió si és públic; editar-ne el contingut, al propietari i als editors.

   Model local: IndexedDB és la font; cada canvi s'apunta a la cua «syncq» (clau magatzem|id → { m, d: diari }).
   Conflictes: guanya el ts (hora del dispositiu) més recent. Per rebre canvis s'escolten els documents amb
   sts (hora del servidor) posterior a l'última vista, per diari i magatzem. */

const V = '13.5.0', CDN = `https://www.gstatic.com/firebasejs/${V}/`;
const { initializeApp } = await import(CDN + 'firebase-app.js');
const { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult, signOut: fbSignOut }
  = await import(CDN + 'firebase-auth.js');
const { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, getDoc, getDocs, setDoc,
  onSnapshot, query, where, Timestamp, Bytes, serverTimestamp } = await import(CDN + 'firebase-firestore.js');

const CONTENT = ['nodes', 'entries', 'links', 'log', 'blobs'];
const MAX_DOC = 1_000_000;
let api, auth, db, user = null, email = '', baseUnsubs = [], flushT = 0, warnedBig = false, flushing = false;
const diaryUnsubs = new Map(); // diari → [unsub] del contingut
const inflight = new Set(), failed = new Set(), listeners = new Set();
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
    db = initializeFirestore(app, {}); // sense cache persistent (p. ex. navegació privada)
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
export const signOut = () => fbSignOut(auth);

/* ---------- sessió ---------- */
const keyTs = () => 'syncTs2:' + user.uid;
const loadSince = () => { try { return JSON.parse(localStorage.getItem(keyTs()) || '{}'); } catch { return {}; } };
const saveSince = s => localStorage.setItem(keyTs(), JSON.stringify(s));
let since = {};

async function attach(u) {
  if (user?.uid === u.uid) return;
  detach();
  user = u; email = (u.email || '').toLowerCase();
  state.user = { uid: u.uid, email, name: u.displayName }; state.error = null;
  since = loadSince();
  await api.claim(u.uid, email); // els diaris locals sense propietari passen a ser meus i es pugen
  notify();
  try {
    const col = collection(db, 'diaries');
    for (const q of [where('owner', '==', u.uid), where('editors', 'array-contains', email), where('readers', 'array-contains', email)])
      baseUnsubs.push(onSnapshot(query(col, q), snap => snap.docChanges().forEach(ch => onDiaryChange(ch)), onErr));
    for (const id of api.followed()) watchDiary(id);
    // diaris meus que encara no s'han ajuntat mai amb el núvol en aquest dispositiu: es pugen
    for (const d of api.S.diaries.values())
      if (d.owner === u.uid && !since[d.id]) { api.enqueue('diaries', d.id, d.id); startDiary(d.id); }
    state.ready = true; notify();
    flush();
  } catch (e) { onErr(e); }
}
function detach() {
  baseUnsubs.forEach(f => f()); baseUnsubs = [];
  for (const id of [...diaryUnsubs.keys()]) stopDiary(id);
  if (user) { localStorage.removeItem('syncUid'); localStorage.removeItem('syncq'); }
  user = null; state.user = null; state.ready = false; notify();
}
function onErr(e) { state.error = e.message || String(e); notify(); }

/* ---------- diaris ---------- */
// Un diari obert amb l'enllaç (públic o compartit): es llegeix i s'escolta
export async function follow(id) {
  const d = await getDoc(doc(db, 'diaries', id)); // llança permission-denied si no és públic ni t'hi han convidat
  if (!d.exists() || d.data().deleted) throw Object.assign(new Error('not-found'), { code: 'not-found' });
  await applyDiary(d.id, d.data());
  watchDiary(id);
  startDiary(id);
}
function watchDiary(id) {
  baseUnsubs.push(onSnapshot(doc(db, 'diaries', id), d => {
    if (!d.exists() || d.data().deleted) return removeDiary(id);
    onDiaryChange({ type: 'modified', doc: d });
  }, () => removeDiary(id)));
}
async function onDiaryChange(ch) {
  const id = ch.doc.id, r = ch.doc.data();
  if (ch.type === 'removed' || r.deleted) {
    // ja no hi tens accés (o l'han esborrat): fora, si no és teu
    const local = await api.getOne('diaries', id);
    if (r.deleted || (local && local.owner !== user?.uid && !local.public)) return removeDiary(id);
    return;
  }
  if (api.hidden(id)) return;
  if (!ch.doc.metadata.hasPendingWrites) await applyDiary(id, r);
  startDiary(id);
}
async function applyDiary(id, r) {
  const l = await api.getOne('diaries', id);
  if (l && (l._ts || 0) >= r.ts) return;
  if (api.queued('diaries', id)) return;
  const v = { id, name: r.name, color: r.color, owner: r.owner, ownerEmail: r.ownerEmail, public: !!r.public,
    editors: r.editors || [], readers: r.readers || [], created: r.created, _ts: r.ts };
  await api.rawPut('diaries', v);
  api.S.diaries.set(id, v);
  api.changed(id);
}
async function removeDiary(id) {
  stopDiary(id);
  if (!(await api.getOne('diaries', id))) return;
  await api.dropDiaryLocal(id);
  api.changed(id);
}
function stopDiary(id) { (diaryUnsubs.get(id) || []).forEach(f => f()); diaryUnsubs.delete(id); }

async function startDiary(id) {
  if (diaryUnsubs.has(id)) return;
  diaryUnsubs.set(id, []);
  try {
    if (!since[id]) await fullMerge(id); // primer cop en aquest dispositiu: ajunta-ho tot
    for (const s of CONTENT) listen(id, s);
  } catch (e) {
    diaryUnsubs.delete(id); onErr(e);
    setTimeout(() => { if (user && api.S.diaries.has(id)) startDiary(id); }, 30000); // torna-ho a provar
  }
}

/* ---------- contingut ---------- */
const sub = (d, s) => collection(db, 'diaries', d, s);
const msOf = t => (t && t.toMillis ? t.toMillis() : 0);

function decode(store, r, id, diary) {
  if (store === 'blobs') {
    const u8 = r.bytes.toUint8Array();
    return { id, diary, type: r.type, data: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength), _ts: r.ts };
  }
  return { ...JSON.parse(r.json), diary };
}
function encode(store, v) {
  const base = { ts: v._ts || Date.now(), sts: serverTimestamp(), deleted: false };
  if (store === 'blobs') return { ...base, type: v.type, bytes: Bytes.fromUint8Array(new Uint8Array(v.data)) };
  return { ...base, json: JSON.stringify(v) };
}
function encodeDiary(v) {
  return { name: v.name, color: v.color, owner: v.owner, ownerEmail: v.ownerEmail || '', public: !!v.public,
    editors: v.editors || [], readers: v.readers || [], created: v.created || Date.now(),
    ts: v._ts || Date.now(), sts: serverTimestamp(), deleted: false };
}

// Aplica un document remot a la base local si és més nou
async function apply(diary, store, id, r) {
  if (api.queued(store, id)) return false; // hi ha un canvi local pendent: aquest mana
  const l = await api.getOne(store, id);
  const lts = l?._ts || 0;
  if (r.deleted) {
    if (!l || lts > r.ts) return false;
    await api.rawDel(store, id);
    if (diary === api.cur()) api.S[store]?.delete(id);
    if (store === 'blobs') api.forgetBlob(id);
    return true;
  }
  if (l && lts >= r.ts) return false;
  const v = decode(store, r, id, diary);
  await api.rawPut(store, v);
  if (diary === api.cur()) api.S[store]?.set(id, v);
  if (store === 'blobs') api.forgetBlob(id);
  return true;
}

async function fullMerge(id) {
  const s0 = {};
  let changed = false;
  const editable = api.canEdit(id);
  for (const s of CONTENT) {
    const snap = await getDocs(sub(id, s));
    const remote = new Map();
    let max = 0;
    snap.forEach(d => { const r = d.data(); remote.set(d.id, r); max = Math.max(max, msOf(r.sts)); });
    for (const [k, r] of remote) if (await apply(id, s, k, r)) changed = true;
    if (editable) for (const l of await api.getAll(s)) {
      if (l.diary !== id) continue;
      const r = remote.get(l.id);
      if (!r || (l._ts || 0) > r.ts) api.enqueue(s, l.id, id);
    }
    s0[s] = max;
  }
  since[id] = s0; saveSince(since);
  if (changed) api.changed(id);
}

function listen(id, s) {
  const q = query(sub(id, s), where('sts', '>', Timestamp.fromMillis(since[id]?.[s] || 0)));
  diaryUnsubs.get(id)?.push(onSnapshot(q, async snap => {
    let changed = false, max = since[id]?.[s] || 0;
    for (const ch of snap.docChanges()) {
      if (ch.type === 'removed' || ch.doc.metadata.hasPendingWrites) continue;
      const r = ch.doc.data();
      max = Math.max(max, msOf(r.sts));
      if (await apply(id, s, ch.doc.id, r)) changed = true;
    }
    if (max > (since[id]?.[s] || 0)) { (since[id] ||= {})[s] = max; saveSince(since); }
    if (changed) api.changed(id);
  }, e => {
    onErr(e);
    setTimeout(() => { if (user && diaryUnsubs.has(id)) { state.error = null; listen(id, s); } }, 30000); // torna a escoltar
  }));
}

/* ---------- pujar la cua ---------- */
let retryT = 0;
function retrySoon() { clearTimeout(retryT); retryT = setTimeout(() => { failed.clear(); flush(); }, 20000); }
export function flushSoon() { clearTimeout(flushT); flushT = setTimeout(flush, 400); }
function send(key, ref, data, mark, own) {
  inflight.add(key); failed.delete(key);
  // amb la cache persistent, setDoc es resol quan el servidor ho confirma (sense connexió, quan torni)
  return setDoc(ref, data)
    .then(() => { api.dequeue(key, mark); if (state.error && !failed.size) state.error = null; })
    .catch(e => {
      // sense permís en un diari d'una altra persona (p. ex. et van treure l'edició): no insistim.
      // En un de meu és que les regles encara no hi són o no s'han propagat: es torna a provar.
      if (e.code === 'permission-denied' && !own) api.dequeue(key, mark);
      else { failed.add(key); retrySoon(); }
      onErr(e);
    })
    .finally(() => { inflight.delete(key); notify(); });
}
export async function flush() {
  if (!user || flushing) return;
  flushing = true;
  try {
    const q = api.queue(), keys = Object.keys(q).filter(k => !inflight.has(k));
    // primer els diaris: les regles del contingut miren el document del diari
    const dWrites = [];
    for (const key of keys.filter(k => k.startsWith('diaries|'))) {
      const id = key.split('|')[1], v = await api.getOne('diaries', id);
      if (v && v.owner !== user.uid) { api.dequeue(key, q[key].m); continue; } // no és meu: no el toco
      const data = v ? encodeDiary(v) : { owner: user.uid, name: api.deletedName?.(id) || null, ts: Date.now(), sts: serverTimestamp(), deleted: true };
      dWrites.push(send(key, doc(db, 'diaries', id), data, q[key].m, true));
    }
    await Promise.all(dWrites);
    for (const key of keys.filter(k => !k.startsWith('diaries|'))) {
      const [s, id] = key.split('|');
      const v = await api.getOne(s, id), diary = v?.diary || q[key].d;
      if (!diary || !api.canEdit(diary) || !api.S.diaries.has(diary)) { api.dequeue(key, q[key].m); continue; }
      const data = v ? encode(s, v) : { ts: Date.now(), sts: serverTimestamp(), deleted: true };
      if (data.bytes && data.bytes.toUint8Array().byteLength > MAX_DOC) {
        if (!warnedBig) { warnedBig = true; api.toast('Una foto és massa gran per al núvol; es queda només aquí'); }
        api.dequeue(key, q[key].m); continue;
      }
      send(key, doc(db, 'diaries', diary, s, id), data, q[key].m, api.S.diaries.get(diary)?.owner === user.uid);
    }
  } finally { flushing = false; notify(); }
}
/* ---------- diaris eliminats ----------
   En eliminar un diari només es marca el document del diari; el contingut queda al núvol i es pot recuperar. */
export async function deletedDiaries() {
  if (!user) return [];
  const snap = await getDocs(query(collection(db, 'diaries'), where('owner', '==', user.uid)));
  const out = [];
  for (const d of snap.docs) {
    const r = d.data();
    if (!r.deleted || api.S.diaries.has(d.id)) continue;
    const ns = await getDocs(sub(d.id, 'nodes'));
    const names = []; let count = 0;
    ns.forEach(x => {
      const v = x.data(); if (v.deleted) return;
      count++;
      try { const j = JSON.parse(v.json); if (names.length < 5 && j.name) names.push(j.name); } catch {}
    });
    if (count) out.push({ id: d.id, ts: r.ts, name: r.name || '', count, names });
  }
  return out.sort((a, b) => b.ts - a.ts);
}
export async function restoreDiary(id, name, color) {
  stopDiary(id);
  delete since[id]; saveSince(since); // que el torni a ajuntar sencer
  const v = { id, name, color, owner: user.uid, ownerEmail: email, public: false, editors: [], readers: [], created: Date.now() };
  await api.rawPut('diaries', v); api.S.diaries.set(id, v);
  api.enqueue('diaries', id, id);
  await flush();
  await startDiary(id);
  api.changed(id);
}

export const pending = () => Object.keys(api?.queue() || {}).length;
