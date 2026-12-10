'use strict';
/* Gossip — fitxes de persones i llocs/grups, relacionades entre elles.
   Tot es guarda en local (IndexedDB) al dispositiu. */

// Versió (semver). Es canvia amb ./release.sh, que també actualitza version.json i sw.js.
const VERSION = '2.10.0';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const now = () => Date.now();
const norm = s => String(s ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const hue = id => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

const app = $('#app'), dlg = $('#dlg');

const PERSON_KEYS = ['Professió', 'Edat', 'Viu a', "D'on és", 'Parella', 'Fills', 'Aficions', 'Equip', 'Aniversari', 'Telèfon', 'Instagram', 'Mascota'];
const GROUP_KEYS = ['Adreça', 'Horari', 'Quan hi vaig', 'Telèfon', 'Web'];

const ICON = {
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  graph: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M10.8 7.2L6.2 15.8M13.2 7.2l4.6 8.6M7.5 18h9"/></svg>',
  prep: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M19 8v6M16 11h6"/></svg>',
  fit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
};

/* ---------- Base de dades ---------- */
let db, needBackfill = false, wipedV3 = false;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('gossip', 3);
    r.onupgradeneeded = e => {
      // v2: «log», el diari d'accions. v3: «diaries»; cada element porta el camp «diary».
      // En passar a v3 les dades d'abans (sense diari) s'esborren, com va decidir l'usuari.
      for (const s of ['nodes', 'entries', 'links', 'blobs', 'log', 'diaries'])
        if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' });
      if (e.oldVersion > 0 && e.oldVersion < 3) {
        for (const s of ['nodes', 'entries', 'links', 'blobs', 'log']) e.target.transaction.objectStore(s).clear();
        wipedV3 = true;
      }
    };
    r.onsuccess = () => {
      const d = r.result;
      // Una versió nova de l'app (en una altra pestanya) vol actualitzar la base de dades:
      // cedim la connexió i recarreguem per agafar el codi nou.
      d.onversionchange = () => {
        d.close(); if (db === d) db = null;
        toast('Hi ha una versió nova de Gossip. Recarregant…');
        setTimeout(() => location.reload(), 1200);
      };
      d.onclose = () => { if (db === d) db = null; }; // tancada pel navegador
      res(d);
    };
    r.onerror = () => rej(r.error);
  });
}
let dbOpening = null;
async function getDB() {
  if (!db) db = await (dbOpening ||= openDB().finally(() => { dbOpening = null; }));
  return db;
}
// Si la connexió s'ha tancat pel camí, es torna a obrir i es reintenta un cop
async function tx(store, mode, fn, retry = true) {
  const d = await getDB();
  try {
    return await new Promise((res, rej) => {
      const t = d.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req && 'result' in req ? req.result : undefined);
      t.onerror = t.onabort = () => rej(t.error);
    });
  } catch (err) {
    if (retry && err?.name === 'InvalidStateError') { if (db === d) db = null; return tx(store, mode, fn, false); }
    throw err;
  }
}
addEventListener('unhandledrejection', e => {
  if (e.reason?.name?.match(/InvalidState|Abort|QuotaExceeded|Unknown/)) toast('No s\'ha pogut desar. Recarrega l\'app i torna-ho a provar.');
});
// rawPut/rawDel: només local (els fa servir la sincronització per aplicar canvis remots).
// put/del: local + apuntat a la cua per pujar al núvol si hi ha la sessió iniciada.
const rawPut = (s, v) => tx(s, 'readwrite', st => st.put(v));
const rawDel = (s, id) => tx(s, 'readwrite', st => st.delete(id));
function put(s, v) {
  if (s !== 'diaries') {
    v.diary ||= curDiary;
    if (!canEdit(v.diary)) { roToast(); return Promise.resolve(); }
  }
  v._ts = now();
  return rawPut(s, v).then(r => { enqueue(s, v.id, s === 'diaries' ? v.id : v.diary); return r; });
}
function del(s, id, diary = curDiary) {
  if (s !== 'diaries' && !canEdit(diary)) { roToast(); return Promise.resolve(); }
  return rawDel(s, id).then(r => { enqueue(s, id, s === 'diaries' ? id : diary); return r; });
}
let roT = 0;
function roToast() { if (now() - roT > 3000) { roT = now(); toast('Aquest diari és només de lectura'); } }

/* ---------- Cua de sincronització ---------- */
const syncOn = () => !!lsGet('syncUid');
const syncQueue = () => { try { return JSON.parse(lsGet('syncq') || '{}'); } catch { return {}; } };
// Cua: clau «magatzem|id» → { m: marca, d: diari }. La marca evita treure un canvi més nou que el que s'ha pujat.
function enqueue(store, id, diary) {
  if (!syncOn()) return;
  const q = syncQueue(); q[store + '|' + id] = { m: now() + Math.random(), d: diary }; lsSet('syncq', JSON.stringify(q));
  cloud?.flushSoon();
}
function dequeue(key, mark) {
  const q = syncQueue();
  if (q[key]?.m === mark) { delete q[key]; lsSet('syncq', JSON.stringify(q)); }
}
const getAll = s => tx(s, 'readonly', st => st.getAll());
const getOne = (s, id) => tx(s, 'readonly', st => st.get(id));

// Estat en memòria (les fotos es carreguen sota demanda)
// S.diaries té tots els diaris; la resta només els elements del diari obert (curDiary).
const S = { nodes: new Map(), entries: new Map(), links: new Map(), log: new Map(), diaries: new Map() };
const CONTENT = ['nodes', 'entries', 'links', 'log'];
let curDiary = lsGet('curDiary') || null;
async function loadAll() {
  S.diaries.clear();
  (await getAll('diaries')).forEach(x => S.diaries.set(x.id, x));
  if (curDiary && !S.diaries.has(curDiary)) curDiary = null;
  for (const k of CONTENT) {
    S[k].clear();
    if (curDiary) (await getAll(k)).forEach(x => { if (x.diary === curDiary) S[k].set(x.id, x); });
  }
}
async function openDiary(id) {
  if (id === curDiary) return;
  flush();
  curDiary = id; lsSet('curDiary', id || '');
  pos.clear(); G.shown.clear(); G.open.clear(); G.sel = null; qActor = null; diaryLimit = 100; feedRange = 'all';
  await loadAll();
}
const diaryHash = () => curDiary ? '#/d/' + curDiary : '#/';
const onDiaryHome = () => lastRoute.startsWith('/d/');
// Rol sobre un diari: own (meu o local), edit, read
let myUid = lsGet('meUid') || lsGet('syncUid'), myEmail = (lsGet('syncEmail') || '').toLowerCase();
function roleOf(d) {
  if (!d) return 'read';
  if (!d.owner || d.owner === myUid) return 'own';
  if ((d.editors || []).includes(myEmail)) return 'edit';
  return 'read';
}
const canEdit = id => roleOf(S.diaries.get(id)) !== 'read';
const readOnly = () => !!curDiary && !canEdit(curDiary);

/* ---------- Diari d'accions ----------
   Cada acció: {id, date, type: create|note|field|link|rename, node, other?, text?, k?, v?, entry?, photo?, old?} */
function logAct(ev) {
  const e = { id: uid(), date: now(), ...ev };
  S.log.set(e.id, e); put('log', e);
  if (onDiaryHome()) drawDiary();
  return e;
}
// Reconstrueix el diari a partir de dades que no en tenien (versió antiga o còpia antiga)
function backfillEvents(nodes, entries, links) {
  const out = [];
  for (const n of nodes) out.push({ id: uid(), date: n.created || now(), type: 'create', node: n.id });
  for (const e of entries) out.push({ id: uid(), date: e.date, type: 'note', node: e.node, text: e.text, photo: e.photo, entry: e.id });
  for (const l of links) out.push({ id: uid(), date: l.created || now(), type: 'link', node: l.a, other: l.b, text: l.label });
  return out;
}
async function storeEvents(evs) { for (const e of evs) { S.log.set(e.id, e); await put('log', e); } }

// Desades diferides (mentre s'escriu) — es buiden si l'app passa a segon pla
const pending = new Map();
function later(key, fn, ms = 400) {
  clearTimeout(pending.get(key)?.t);
  pending.set(key, { fn, t: setTimeout(() => { pending.delete(key); fn(); }, ms) });
}
function flush() { for (const [k, p] of pending) { clearTimeout(p.t); pending.delete(k); p.fn(); } }
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
window.addEventListener('pagehide', flush);

/* ---------- Model ---------- */
const isP = n => n.kind === 'person';
function nameOf(n) {
  return n.name?.trim() || n.alias?.trim() || (isP(n) ? `Sense nom #${n.num}` : 'Lloc sense nom');
}
const nameHTML = n => `<span class="${n.name?.trim() ? '' : 'unk'}">${esc(nameOf(n))}</span>`;

function linksOf(id) {
  const out = [];
  for (const l of S.links.values()) {
    if (l.a !== id && l.b !== id) continue;
    const other = S.nodes.get(l.a === id ? l.b : l.a);
    if (other) out.push({ link: l, other });
  }
  return out.sort((x, y) => (x.link.created || 0) - (y.link.created || 0));
}
const entriesOf = id => [...S.entries.values()].filter(e => e.node === id).sort((a, b) => b.date - a.date);
// Notes d'altres fitxes que mencionen aquesta amb «@Nom»
const mentionsOf = id => [...S.entries.values()].filter(e => e.node !== id && e.ment?.some(m => m.id === id)).sort((a, b) => b.date - a.date);
// Troba les mencions «@Nom» d'un text: pel nom sencer (fins a 4 paraules) o pel primer nom si només hi ha una fitxa que el tingui
function findMentions(text, selfId) {
  const out = [], all = [...S.nodes.values()].filter(n => n.id !== selfId && n.name?.trim());
  for (const m of (text || '').matchAll(/@([\p{L}\p{N}][\p{L}\p{N}'’-]*(?:[ \t]+[\p{L}\p{N}][\p{L}\p{N}'’-]*){0,3})/gu)) {
    const words = m[1].split(/[ \t]+/);
    let hit = null;
    for (let k = words.length; k >= 1 && !hit; k--) {
      const q = norm(words.slice(0, k).join(' '));
      const ex = all.filter(n => norm(n.name.trim()) === q);
      if (ex.length === 1) hit = { id: ex[0].id, t: '@' + words.slice(0, k).join(' ') };
    }
    if (!hit) {
      const q = norm(words[0]), ex = all.filter(n => norm(n.name.trim()).split(/\s+/)[0] === q);
      if (ex.length === 1) hit = { id: ex[0].id, t: '@' + words[0] };
    }
    if (hit && !out.some(x => x.id === hit.id && x.t === hit.t)) out.push(hit);
  }
  return out;
}
// Text d'una nota amb les mencions convertides en enllaços a la fitxa i les #etiquetes destacades
function noteHTML(e) {
  let h = esc(e.text || '');
  for (const m of e.ment || []) if (S.nodes.has(m.id)) h = h.split(esc(m.t)).join(`<a href="#/n/${m.id}" class="ment">${esc(m.t)}</a>`);
  return h.replace(TAG_RE, (all, pre, t) => `${pre}<button class="htag" data-act="tag-go" data-t="${t.toLowerCase()}">#${t}</button>`);
}
/* ---------- Etiquetes (#candidat, #futbol…) ---------- */
const TAG_RE = /(^|[\s(])#([\p{L}\p{N}][\p{L}\p{N}_-]{1,29})/gu;
const tagsOf = n => n.tags || [];
const tagsInText = text => [...String(text || '').matchAll(TAG_RE)].map(m => m[2].toLowerCase());
const cleanTag = t => String(t || '').trim().replace(/^#+/, '').replace(/\s+/g, '-').toLowerCase().slice(0, 30);
function addTags(n, tags) {
  const have = new Set(tagsOf(n).map(norm)), add = [];
  for (const t of tags.map(cleanTag)) if (t && !have.has(norm(t))) { have.add(norm(t)); add.push(t); }
  if (!add.length) return [];
  n.tags = [...tagsOf(n), ...add]; saveNode(n);
  for (const t of add) logAct({ type: 'tag', node: n.id, text: t });
  return add;
}
function removeTag(n, t) {
  const before = tagsOf(n).length;
  n.tags = tagsOf(n).filter(x => norm(x) !== norm(t));
  if (n.tags.length === before) return;
  saveNode(n); logAct({ type: 'untag', node: n.id, text: t });
}
// Totes les etiquetes del diari, de la més usada a la menys
function allTags() {
  const m = new Map();
  for (const n of S.nodes.values()) for (const t of tagsOf(n)) { const k = norm(t); const c = m.get(k) || { t, count: 0 }; c.count++; m.set(k, c); }
  return [...m.values()].sort((a, b) => b.count - a.count || a.t.localeCompare(b.t, 'ca'));
}
const tagsInline = n => tagsOf(n).length ? `<p class="tagl">${tagsOf(n).map(t => `<span class="tag">#${esc(t)}</span>`).join(' ')}</p>` : '';

function saveNode(n) { n.updated = now(); S.nodes.set(n.id, n); return put('nodes', n); }
function touch(id) { const n = S.nodes.get(id); if (n) return saveNode(n); }

function createNode(kind, props = {}) {
  const nums = [...S.nodes.values()].filter(n => n.kind === kind).map(n => n.num || 0);
  const n = {
    id: uid(), kind, name: '', alias: '', photo: null, fields: [],
    num: Math.max(0, ...nums) + 1, created: now(), updated: now(),
    ...(kind === 'group' ? { emoji: '📍' } : {}), ...props,
  };
  saveNode(n);
  logAct({ type: 'create', node: n.id });
  return n;
}
function addLink(a, b, label = '') {
  if (a === b || linksOf(a).some(x => x.other.id === b)) return;
  const l = { id: uid(), a, b, label, created: now() };
  S.links.set(l.id, l);
  put('links', l); touch(a); touch(b);
  logAct({ type: 'link', node: a, other: b, text: label, link: l.id });
}
async function removeLink(id) { S.links.delete(id); await del('links', id); }

async function dropBlob(id) {
  if (!id) return;
  if (holdBlobs) { holdBlobs.push(id); return; }
  const used = [...S.nodes.values()].some(n => n.photo === id) || [...S.entries.values()].some(e => e.photo === id);
  if (!used) { await del('blobs', id); urlCache.delete(id); }
}
async function deleteNode(id) {
  const n = S.nodes.get(id);
  const ents = entriesOf(id);
  S.nodes.delete(id); await del('nodes', id);
  for (const e of ents) { S.entries.delete(e.id); await del('entries', e.id); }
  for (const { link } of linksOf(id)) await removeLink(link.id);
  for (const l of [...S.links.values()]) if (l.a === id || l.b === id) await removeLink(l.id);
  for (const e of ents) await dropBlob(e.photo);
  await dropBlob(n?.photo);
  for (const ev of [...S.log.values()]) if (ev.node === id || ev.other === id) { S.log.delete(ev.id); await del('log', ev.id); }
}
// Fusiona dues fitxes que són la mateixa: tot el de «src» passa a «dst» i «src» desapareix
async function mergeNodes(src, dst) {
  if (!src || !dst || src.id === dst.id) return;
  if (!dst.name && src.name) dst.name = src.name;
  if (!dst.alias && src.alias) dst.alias = src.alias;
  else if (src.alias && norm(src.alias) !== norm(dst.alias) && !norm(dst.alias).includes(norm(src.alias))) dst.alias += ' · ' + src.alias;
  if (!dst.photo && src.photo) { dst.photo = src.photo; src.photo = null; }
  if (tagsOf(src).length) dst.tags = [...tagsOf(dst), ...tagsOf(src).filter(t => !tagsOf(dst).some(x => norm(x) === norm(t)))];
  for (const f of src.fields) {
    const cur = dst.fields.find(g => norm(g.k) === norm(f.k));
    if (!cur) dst.fields.push({ k: f.k, v: f.v });
    else if (!cur.v.trim()) cur.v = f.v;
    else if (f.v.trim() && !norm(cur.v).includes(norm(f.v))) cur.v += ' / ' + f.v;
  }
  for (const e of entriesOf(src.id)) { e.node = dst.id; await put('entries', e); }
  for (const { link, other } of linksOf(src.id)) {
    const dup = other.id !== dst.id && linksOf(dst.id).find(x => x.other.id === other.id);
    if (other.id === dst.id || dup) {
      if (dup && !dup.link.label && link.label) { dup.link.label = link.label; await put('links', dup.link); }
      await removeLink(link.id);
    } else {
      if (link.a === src.id) link.a = dst.id; else link.b = dst.id;
      await put('links', link);
    }
  }
  for (const ev of [...S.log.values()]) {
    if (ev.node !== src.id && ev.other !== src.id) continue;
    // la creació de la fitxa absorbida sobra; la resta de l'historial passa a la fitxa que queda
    if (ev.type === 'create' && ev.node === src.id) { S.log.delete(ev.id); await del('log', ev.id); continue; }
    if (ev.node === src.id) ev.node = dst.id;
    if (ev.other === src.id) ev.other = dst.id;
    await put('log', ev);
  }
  await saveNode(dst);
  S.nodes.delete(src.id); await del('nodes', src.id);
  logAct({ type: 'merge', node: dst.id, text: nameOf(src) });
}
async function dropLogFor(key, val) {
  for (const ev of [...S.log.values()]) if (ev[key] === val) { S.log.delete(ev.id); await del('log', ev.id); }
}

function matches(n, q) {
  if (!q) return true;
  const hay = [n.name, n.alias, ...n.fields.flatMap(f => [f.k, f.v]),
    ...linksOf(n.id).flatMap(x => [nameOf(x.other), x.link.label]),
    ...entriesOf(n.id).map(e => e.text)].map(norm).join(' \n ');
  return q.split(/\s+/).every(w => hay.includes(w));
}

/* ---------- Fotos ---------- */
const urlCache = new Map();
async function blobURL(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const r = await getOne('blobs', id);
  if (!r) return '';
  const u = URL.createObjectURL(new Blob([r.data], { type: r.type }));
  urlCache.set(id, u);
  return u;
}
function hydrate(root = document) {
  $$('img[data-blob]', root).forEach(async img => { const u = await blobURL(img.dataset.blob); if (u) img.src = u; });
}
async function storeImage(file, max = 1400) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * sc); c.height = Math.round(img.naturalHeight * sc);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    const id = uid();
    await put('blobs', { id, type: 'image/jpeg', data: await blob.arrayBuffer() });
    return id;
  } catch {
    toast('No s\'ha pogut llegir la imatge');
    return null;
  } finally { URL.revokeObjectURL(url); }
}
function pickFile(accept = 'image/*') {
  return new Promise(res => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept;
    i.onchange = () => res(i.files[0] || null);
    i.click();
  });
}

/* ---------- UI comuna ---------- */
function avatar(n, cls = '') {
  const grp = isP(n) ? '' : 'grp';
  if (n.photo) return `<span class="av ${grp} ${cls}"><img data-blob="${n.photo}" alt=""></span>`;
  if (!isP(n)) return `<span class="av grp ${cls}">${esc(n.emoji || '📍')}</span>`;
  const t = n.name?.trim();
  const ini = t ? t.split(/\s+/).map(w => [...w][0]).slice(0, 2).join('').toUpperCase() : '?';
  return `<span class="av ${cls}" style="--h:${hue(n.id)}">${esc(ini)}</span>`;
}
let toastT;
function toast(msg, action) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on'); t.classList.toggle('act', !!action);
  if (action) {
    const b = document.createElement('button'); b.textContent = action.label;
    b.onclick = () => { t.classList.remove('on', 'act'); action.fn(); };
    t.append(b);
  }
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on', 'act'), action ? 6000 : 2200);
}

/* ---------- Desfer ----------
   Abans d'una acció que esborra (fitxa, nota, relació, dada, fusió) es fa una foto de tot el diari obert;
   «Desfés» torna cada element a com era. Les fotos esborrades s'esperen fins que ja no es pot desfer. */
let holdBlobs = null;
async function undoable(msg, fn) {
  const diary = curDiary;
  const snap = Object.fromEntries(CONTENT.map(k => [k, new Map([...S[k]].map(([id, v]) => [id, structuredClone(v)]))]));
  const held = holdBlobs = [];
  try { await fn(); } finally { holdBlobs = null; }
  let undone = false;
  toast(msg, { label: 'Desfés', fn: async () => {
    if (undone || curDiary !== diary) return; undone = true;
    for (const k of CONTENT) {
      for (const id of [...S[k].keys()]) if (!snap[k].has(id)) { S[k].delete(id); await del(k, id); }
      for (const [id, v] of snap[k]) {
        const cur = S[k].get(id);
        if (cur && JSON.stringify(cur) === JSON.stringify(v)) continue;
        S[k].set(id, v); await put(k, v);
      }
    }
    toast('Desfet'); route();
  } });
  // passat el temps de desfer, ara sí que s'esborren les fotos que ja no fa servir ningú
  setTimeout(() => { if (!undone) held.forEach(id => dropBlob(id)); }, 7000);
}
const DF = new Intl.DateTimeFormat('ca', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const toDateInput = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function resetDlg(cls = '') { dlg.className = cls; dlg.onclick = null; dlg.onclose = null; dlg.returnValue = ''; }

// Formulari en diàleg: retorna {camp: valor} o null
function form(title, fields, ok = 'Desa') {
  return new Promise(res => {
    resetDlg();
    dlg.innerHTML = `<form method="dialog" class="dform"><h3>${esc(title)}</h3>
      ${fields.map(f => `<label>${esc(f.label)}${f.type === 'textarea'
        ? `<textarea name="${f.name}" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea>`
        : `<input name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" autocomplete="off">`}</label>`).join('')}
      <div class="actions"><button value="ok" class="btn primary">${esc(ok)}</button><button value="cancel" class="btn ghost" formnovalidate>Cancel·la</button></div></form>`;
    dlg.onclick = e => { if (e.target === dlg) dlg.close(); };
    dlg.onclose = () => res(dlg.returnValue === 'ok' ? Object.fromEntries(new FormData($('form', dlg))) : null);
    dlg.showModal();
    $('input, textarea', dlg)?.focus();
  });
}
// Llista d'opcions: retorna la clau triada o null
function sheet(title, opts, note = '') {
  return new Promise(res => {
    resetDlg();
    let r = null;
    dlg.innerHTML = `<div class="sheet">${title ? `<h3>${esc(title)}</h3>` : ''}${note ? `<p>${note}</p>` : ''}
      ${opts.map(o => `<button class="opt ${o.danger ? 'danger' : ''}" data-k="${o.k}">${esc(o.label)}</button>`).join('')}
      <button class="opt cancel" data-k="">Cancel·la</button></div>`;
    dlg.onclick = e => {
      const b = e.target.closest('[data-k]');
      if (b) { r = b.dataset.k || null; dlg.close(); } else if (e.target === dlg) dlg.close();
    };
    dlg.onclose = () => res(r);
    dlg.showModal();
  });
}
const confirmDlg = async (title, note, ok = 'Elimina') => (await sheet(title, [{ k: 'ok', label: ok, danger: true }], note)) === 'ok';

// Selector de fitxes existents (amb opció de crear-ne una de nova)
function pick({ title, kind, exclude = new Set(), createLabel }) {
  return new Promise(res => {
    resetDlg();
    let result = null;
    dlg.innerHTML = `<div class="picker"><div class="row"><h3 class="grow">${esc(title)}</h3><button class="icon-btn sm" data-close>✕</button></div>
      <input class="search" type="search" placeholder="Cerca…" autocomplete="off"><div class="plist"></div></div>`;
    const inp = $('input', dlg), list = $('.plist', dlg);
    const draw = () => {
      const q = norm(inp.value.trim());
      const items = [...S.nodes.values()]
        .filter(n => (!kind || n.kind === kind) && !exclude.has(n.id) && matches(n, q))
        .sort((a, b) => b.updated - a.updated).slice(0, 80);
      const typed = inp.value.trim();
      list.innerHTML = (createLabel ? `<button class="pitem create" data-create>＋ ${esc(createLabel)}${typed ? `: «${esc(typed)}»` : ''}</button>` : '')
        + items.map(n => `<button class="pitem" data-id="${n.id}">${avatar(n, 'sm')}<span><b>${nameHTML(n)}</b><small>${esc(subline(n))}</small></span></button>`).join('')
        + (items.length ? '' : `<p class="muted" style="padding:8px">${q ? 'Cap resultat' : 'Encara no n\'hi ha cap'}</p>`);
      hydrate(list);
    };
    inp.oninput = draw; draw();
    dlg.onclick = e => {
      const b = e.target.closest('[data-id],[data-create],[data-close]');
      if (!b) { if (e.target === dlg) dlg.close(); return; }
      if (b.dataset.id) result = S.nodes.get(b.dataset.id);
      else if (b.hasAttribute('data-create')) result = { create: inp.value.trim() };
      dlg.close();
    };
    dlg.onclose = () => res(result);
    dlg.showModal();
  });
}
function subline(n) {
  const others = linksOf(n.id).filter(x => !isP(x.other)).map(x => nameOf(x.other) + (x.link.unit && unitName(x.other, x.link.unit) ? ` (${unitName(x.other, x.link.unit)})` : ''));
  if (isP(n)) return [n.name && n.alias ? n.alias : '', others.join(', ')].filter(Boolean).join(' · ');
  const np = linksOf(n.id).filter(x => isP(x.other)).length;
  return `${np} ${np === 1 ? 'persona' : 'persones'}${n.alias ? ' · ' + n.alias : ''}`;
}

async function viewPhoto(blobId, node) {
  resetDlg('viewer');
  const canAvatar = node && node.photo !== blobId;
  dlg.innerHTML = `<div class="vwrap"><img src="${await blobURL(blobId)}" alt="">
    <div class="vbar">${canAvatar ? '<button class="btn ghost" data-k="avatar">Fes-la foto de la fitxa</button>' : ''}<button class="btn primary" data-k="close">Tanca</button></div></div>`;
  dlg.onclick = e => {
    const k = e.target.closest('[data-k]')?.dataset.k;
    if (k === 'avatar') { const old = node.photo; node.photo = blobId; saveNode(node).then(() => dropBlob(old)); renderNode(node.id); toast('Foto de la fitxa canviada'); }
    if (k) dlg.close();
  };
  dlg.showModal();
}

/* ---------- Pantalla inicial: diari ---------- */
let qActor = null, homeScroll = 0, diaryLimit = 100, sugg = [], suggIdx = 0, suggMode = 'actor';
const FIELD_RE = /^([^:\n]{1,30}):\s*(.*)$/s;

function renderHome() {
  app.innerHTML = `
    <header class="bar home">
      <div class="brow"><a class="icon-btn" href="#/" aria-label="Tots els diaris">${ICON.back}</a>
        <h1 class="dtitle grow" id="dtitle"></h1>
        <a class="icon-btn" href="#/mapa" title="Mapa de relacions" aria-label="Mapa de relacions">${ICON.graph}</a>
        ${window.FIREBASE_CONFIG && roleOf(S.diaries.get(curDiary)) === 'own' ? `<button class="icon-btn" data-act="share" title="Comparteix" aria-label="Comparteix">${ICON.share}</button>` : ''}
        ${cloudBtn()}
        <button class="icon-btn" data-act="theme" title="Canvia clar / fosc" aria-label="Canvia clar / fosc">${isDark() ? ICON.sun : ICON.moon}</button>
        <button class="icon-btn" data-act="dmenu" aria-label="Opcions del diari">${ICON.more}</button></div>
      ${readOnly() ? `<p class="roband">Només lectura · diari de ${esc(S.diaries.get(curDiary)?.ownerEmail || 'una altra persona')}</p>` : ''}
      <form class="qline" id="qf" autocomplete="off"${readOnly() ? ' hidden' : ''}>
        <div class="qactor" id="qactor"></div>
        <input id="qt" class="qtext" enterkeyhint="send" placeholder="Què n'has sabut?" aria-label="Què n'has sabut">
        ${SR ? `<button type="button" class="qmic" data-act="mic" data-for="qt" title="Dicta la nota" aria-label="Dicta la nota">${ICON.mic}</button>` : ''}
        <button class="qsend" aria-label="Afegeix">${ICON.send}</button>
        <div class="sugg" id="sugg" hidden></div>
      </form>
    </header>
    <nav class="htabs" id="htabs"></nav>
    <main class="diary" id="diary"></main>
    <footer class="foot"><button data-act="about">Gossip v${VERSION}</button></footer>`;
  drawDiaryHead();
  drawActor();
  drawDiary();
  drawCloudDot();
  $('#qf').onsubmit = e => { e.preventDefault(); submitQuick(); };
  const qt = $('#qt');
  qt.oninput = () => showValSugg();
  qt.onpaste = onQuickPaste;
  qt.onblur = () => setTimeout(() => { if (suggMode === 'val') hideSugg(); }, 150);
  qt.onkeydown = e => {
    if (suggMode !== 'val' || $('#sugg').hidden || !sugg.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      // -1 = cap suggeriment marcat: Intro desa el text tal com està
      e.preventDefault();
      const n = sugg.length + 1;
      suggIdx = ((suggIdx + 1 + (e.key === 'ArrowDown' ? 1 : -1) + n) % n) - 1;
      paintSugg();
    } else if (e.key === 'Enter' && suggIdx >= 0) { e.preventDefault(); chooseSugg(suggIdx); }
    else if (e.key === 'Escape') hideSugg();
  };
}

// Després de «Clau:», suggereix els valors que ja has fet servir per a aquesta clau
function showValSugg() {
  const qt = $('#qt'), txt = qt.value;
  // «@Nom»: suggereix fitxes per mencionar-les a la nota
  const at = txt.slice(0, qt.selectionStart ?? txt.length).match(/(?:^|\s)@([\p{L}\p{N}'’ -]{0,25})$/u);
  const done = at && /\s$/.test(at[1]) && [...S.nodes.values()].some(n => norm(n.name?.trim()) === norm(at[1].trim()));
  if (at && !done) {
    const q = norm(at[1].trim());
    sugg = [...S.nodes.values()].filter(n => n.name?.trim() && n.id !== qActor
        && (!q || norm(n.name).startsWith(q) || norm(n.name).split(/\s+/).some(w => w.startsWith(q))))
      .sort((a, b) => (norm(b.name).startsWith(q) - norm(a.name).startsWith(q)) || b.updated - a.updated)
      .slice(0, 6).map(n => ({ node: n, ment: at[1] }));
    suggMode = 'val'; suggIdx = sugg.length ? 0 : -1;
    return paintSugg();
  }
  const m = txt.match(FIELD_RE);
  if (!m) return showKeySugg(txt);
  const key = norm(m[1].trim()), q = norm(m[2].trim());
  const seen = new Map();
  for (const n of S.nodes.values()) for (const f of n.fields) {
    if (norm(f.k.trim()) !== key || !f.v.trim()) continue;
    const v = f.v.trim(), k = norm(v);
    const cur = seen.get(k) || { val: v, count: 0 };
    cur.count++; seen.set(k, cur);
  }
  sugg = [...seen.entries()]
    .filter(([k]) => k !== q && (!q || k.startsWith(q) || k.split(/\s+/).some(w => w.startsWith(q)) || k.includes(q)))
    .sort((a, b) => (b[0].startsWith(q) - a[0].startsWith(q)) || b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, 6).map(([, v]) => v);
  suggMode = 'val'; suggIdx = -1;
  paintSugg();
}
// Abans dels dos punts: suggereix les claus que ja existeixen (i les habituals, al final)
function showKeySugg(txt) {
  const q = norm(txt.trim());
  if (!q || txt.length > 30 || txt.includes('\n')) { if (suggMode === 'val') { sugg = []; hideSugg(); } return; }
  const actor = qActor && S.nodes.get(qActor);
  const keys = new Map();
  for (const n of S.nodes.values()) for (const f of n.fields) {
    const k = f.k.trim(); if (!k) continue;
    const cur = keys.get(norm(k)) || { key: k, count: 0 };
    cur.count++; keys.set(norm(k), cur);
  }
  for (const k of (actor && !isP(actor) ? GROUP_KEYS : PERSON_KEYS)) if (!keys.has(norm(k))) keys.set(norm(k), { key: k, count: 0 });
  sugg = [...keys.entries()]
    .filter(([k]) => k.startsWith(q) || k.split(/\s+/).some(w => w.startsWith(q)))
    .sort((a, b) => (b[0].startsWith(q) - a[0].startsWith(q)) || b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, 5).map(([, v]) => v);
  suggMode = 'val'; suggIdx = -1;
  paintSugg();
}

// Camp «qui»: un xip amb la fitxa triada, o un camp amb autocompletat
function drawActor() {
  const box = $('#qactor'); if (!box) return;
  const n = qActor && S.nodes.get(qActor);
  if (!n) qActor = null;
  if (n) {
    box.innerHTML = `<span class="qchip"><a href="#/n/${n.id}" title="Obre la fitxa">${avatar(n, 'xs')}<b class="ell">${nameHTML(n)}</b></a>
      <button type="button" data-act="q-clear" aria-label="Canvia">✕</button></span>`;
    hydrate(box);
    return;
  }
  box.innerHTML = `<input id="qa" class="qwho" enterkeyhint="next" placeholder="Qui?" aria-label="Qui o quin lloc" autocomplete="off">`;
  const qa = $('#qa');
  qa.oninput = () => showSugg();
  qa.onpaste = onQuickPaste;
  qa.onfocus = () => showSugg();
  qa.onblur = () => setTimeout(() => { if (suggMode === 'actor') hideSugg(); }, 150);
  qa.onkeydown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!sugg.length) return showSugg();
      suggIdx = (suggIdx + (e.key === 'ArrowDown' ? 1 : -1) + sugg.length) % sugg.length; paintSugg();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (qa.value.trim() || sugg.length) chooseSugg(suggIdx);
    } else if (e.key === 'Escape') hideSugg();
  };
}
function showSugg() {
  const qa = $('#qa'); if (!qa) return;
  const txt = qa.value.trim(), q = norm(txt);
  const score = n => {
    const names = [n.name, n.alias].filter(Boolean).map(norm);
    if (names.some(s => s === q)) return 0;
    if (names.some(s => s.startsWith(q) || s.split(/\s+/).some(w => w.startsWith(q)))) return 1;
    return names.some(s => s.includes(q)) ? 2 : 9;
  };
  const found = [...S.nodes.values()]
    .map(n => ({ n, s: q ? score(n) : 1 })).filter(x => x.s < 9)
    .sort((a, b) => a.s - b.s || b.n.updated - a.n.updated).slice(0, 6).map(x => ({ node: x.n }));
  sugg = found;
  if (txt && !found.some(x => x.node && [x.node.name, x.node.alias].map(norm).includes(q)))
    sugg.push({ create: 'person', text: txt }, { create: 'group', text: txt });
  suggIdx = 0; suggMode = 'actor';
  paintSugg();
}
function paintSugg() {
  const box = $('#sugg'); if (!box) return;
  if (!sugg.length) { box.hidden = true; return; }
  box.innerHTML = sugg.map((s, i) => `<button type="button" class="sitem ${i === suggIdx ? 'on' : ''}" data-si="${i}">${s.node
    ? `${avatar(s.node, 'sm')}<span><b>${nameHTML(s.node)}</b><small>${esc(subline(s.node))}</small></span>`
    : s.key !== undefined
      ? `<span class="sval"><b>${esc(s.key)}:</b><small>${s.count ? `${s.count} ${s.count === 1 ? 'fitxa' : 'fitxes'}` : 'suggerida'}</small></span>`
    : s.val !== undefined
      ? `<span class="sval"><b>${esc(s.val)}</b><small>${s.count} ${s.count === 1 ? 'fitxa' : 'fitxes'}</small></span>`
      : `<span class="av sm ${s.create === 'group' ? 'grp' : ''} snew">＋</span><span><b>${s.create === 'person' ? 'Persona nova' : 'Lloc o grup nou'}: «${esc(s.text)}»</b></span>`}</button>`).join('');
  box.hidden = false;
  hydrate(box);
  $$('[data-si]', box).forEach(b => b.onpointerdown = e => { e.preventDefault(); chooseSugg(+b.dataset.si); });
}
function hideSugg() { const b = $('#sugg'); if (b) b.hidden = true; }

// Text en minúscula («el del bigoti») = com el reconeixes; en majúscula («Jordi») = nom
const nameOrAlias = t => (/^\p{Ll}/u.test(t) ? { alias: t } : { name: t });

function chooseSugg(i) {
  const s = sugg[i]; if (!s) return;
  if (s.ment !== undefined) {
    const qt = $('#qt'), end = qt.selectionStart ?? qt.value.length;
    const before = qt.value.slice(0, end - s.ment.length) + s.node.name.trim() + ' ';
    qt.value = before + qt.value.slice(end); qt.focus(); qt.setSelectionRange(before.length, before.length);
    sugg = []; hideSugg();
    return;
  }
  if (s.key !== undefined) {
    const qt = $('#qt');
    qt.value = `${s.key}: `; qt.focus();
    showValSugg();
    return;
  }
  if (s.val !== undefined) {
    const qt = $('#qt'), m = qt.value.match(FIELD_RE);
    qt.value = `${m ? m[1].trim() : ''}: ${s.val}`;
    sugg = []; hideSugg(); submitQuick();
    return;
  }
  qActor = s.node ? s.node.id : createNode(s.create, nameOrAlias(s.text)).id;
  sugg = []; hideSugg(); drawActor();
  $('#qt')?.focus();
}
/* ---------- Dictat per veu (Web Speech API: Chrome, Safari) ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const DICT_LANGS = { 'ca-ES': 'Català', 'es-ES': 'Castellà', 'en-US': 'Anglès' };
const dictLang = () => DICT_LANGS[lsGet('dictLang')] ? lsGet('dictLang') : 'ca-ES';
let rec = null;
function stopDictation() { const r = rec; rec = null; if (r) { r.onend?.(); r.onend = null; try { r.abort(); } catch {} } }
function dictate(el, btn) {
  if (!el || !SR) return;
  if (rec) { const r = rec; try { r.stop(); } catch { stopDictation(); } return; }
  const me = rec = new SR();
  me.lang = dictLang(); me.interimResults = true; me.continuous = true;
  const base = el.value.trim() ? el.value.replace(/\s*$/, ' ') : '';
  let said = '';
  btn.classList.add('rec'); el.placeholder = 'T\'escolto… (toca el micròfon per acabar)';
  me.onresult = e => {
    if (rec !== me) return;
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) said += (said ? ' ' : '') + r[0].transcript.trim(); else interim += r[0].transcript;
    }
    const t = (said + (interim ? ' ' + interim.trim() : '')).trim();
    el.value = base + (base ? t : t.replace(/^\p{Ll}/u, c => c.toUpperCase()));
  };
  me.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Cal donar permís al micròfon');
    else if (e.error === 'no-speech') toast('No t\'he sentit');
    else if (e.error !== 'aborted') toast('El dictat ha fallat');
  };
  me.onend = () => {
    if (rec === me) rec = null;
    btn.classList.remove('rec');
    el.placeholder = el.id === 'qt' ? 'Què n\'has sabut?' : el.placeholder;
    el.focus();
  };
  try { me.start(); } catch { rec = null; btn.classList.remove('rec'); toast('No s\'ha pogut iniciar el dictat'); }
}
function submitQuick() {
  stopDictation();
  const qa = $('#qa'), qt = $('#qt');
  if (!qActor) {
    if (qa?.value.trim()) {
      if (suggMode !== 'actor' || !sugg.length) showSugg();
      const s = sugg[suggIdx];
      qActor = s.node ? s.node.id : createNode(s.create, nameOrAlias(s.text)).id;
      sugg = []; hideSugg(); drawActor();
    }
    else { qa?.focus(); toast('Primer tria de qui o d\'on parles'); return; }
  }
  const n = S.nodes.get(qActor), text = qt.value.trim();
  if (!n || !text) { qt.focus(); return; }
  // «Clau: valor» es desa com a dada de la fitxa; la resta, com a nota
  hideSugg(); sugg = [];
  const m = text.match(/^([^:\n]{1,30}):\s*(\S.*)$/s);
  if (tagsInText(text).length && !text.replace(TAG_RE, '$1').trim()) {
    const add = addTags(n, tagsInText(text));
    toast(add.length ? `Etiqueta${add.length > 1 ? 'des' : ''} ${add.map(t => '#' + t).join(' ')}` : 'Ja tenia aquestes etiquetes');
  } else if (/^!\s*\S/.test(text)) { addEntry(n, { text: text.replace(/^!\s*/, ''), todo: true }, false); toast('Afegit als pendents'); }
  else if (m) setField(n, m[1].trim().replace(/^\p{Ll}/u, c => c.toUpperCase()), m[2].trim());
  else addEntry(n, { text }, false);
  qt.value = ''; qt.focus();
}

/* ---------- Enganxar text de diverses línies a la línia ràpida ----------
   Cada bloc (separat per una línia en blanc) és d'una persona o lloc:
     Jordi                    ← primera línia: de qui parla (si no n'hi ha cap de triada a dalt)
     Professió: taxista       ← «Clau: valor» → dada de la fitxa
     Lloc: Bar Manolo, Gimnàs ← «Lloc:» / «Grup:» → el relaciona amb aquests llocs
     Diu que té un gos        ← la resta → una nota                                       */
const PASTE_FIELD = /^([^:\n]{1,30}):\s*(\S.*)$/;
const PLACE_KEYS = new Set(['lloc', 'llocs', 'grup', 'grups']);
const capFirst = s => s.replace(/^\p{Ll}/u, c => c.toUpperCase());
const findByName = (txt, kind) => {
  const q = norm(txt.trim());
  return [...S.nodes.values()].find(n => (!kind || n.kind === kind) && [n.name, n.alias].some(s => s && norm(s.trim()) === q));
};

function onQuickPaste(e) {
  const text = e.clipboardData?.getData('text') || '';
  if (!/\n\s*\S/.test(text.trim())) return; // una sola línia: s'enganxa normal
  e.preventDefault();
  hideSugg();
  pasteDialog(parsePaste(text));
}
function parsePaste(text) {
  const blocks = text.replace(/\r/g, '').split(/\n\s*\n/)
    .map(b => b.split('\n').map(l => l.trim()).filter(Boolean)).filter(b => b.length);
  const cur = qActor && S.nodes.get(qActor);
  return blocks.map(lines => {
    let actor = null;
    const useCur = cur && blocks.length === 1;
    if (!useCur && !PASTE_FIELD.test(lines[0]) && lines[0].length <= 60) {
      const t = lines.shift(), found = findByName(t);
      actor = found ? { node: found } : { create: 'person', text: t };
    } else if (cur) actor = { node: cur };
    const items = [], note = [];
    for (const l of lines) {
      const m = l.match(PASTE_FIELD);
      if (!m) { note.push(l); continue; }
      const k = capFirst(m[1].trim()), v = m[2].trim();
      if (PLACE_KEYS.has(norm(k))) {
        for (const name of v.split(/[,;]/).map(s => s.trim()).filter(Boolean))
          items.push({ type: 'place', name, node: findByName(name, 'group') });
      } else items.push({ type: 'field', k, v });
    }
    if (note.length) items.push({ type: 'note', text: note.join('\n') });
    return { actor, items };
  });
}
function pasteDialog(plan) {
  resetDlg();
  const head = a => !a ? `<p class="pwarn">No sé de qui és: tria primer a dalt de qui parles, o posa el nom a la primera línia.</p>`
    : a.node ? `${avatar(a.node, 'sm')}<b>${nameHTML(a.node)}</b>`
      : `<span class="av sm snew">＋</span><b>${esc(a.text)}</b><small class="muted">persona nova</small>`;
  const item = it => it.type === 'field' ? `<span class="evk">${esc(it.k)}:</span> ${esc(it.v)}`
    : it.type === 'place' ? `📍 ${esc(it.node ? nameOf(it.node) : it.name)}${it.node ? '' : ' <small class="muted">(lloc nou)</small>'}`
      : `📝 <span class="evt">${esc(it.text)}</span>`;
  dlg.innerHTML = `<div class="paste"><div class="row"><h3 class="grow">Text enganxat</h3><button class="icon-btn sm" data-k="close" aria-label="Tanca">✕</button></div>
    <div class="pblocks">${plan.map((b, bi) => `<div class="pblock">
      ${b.actor ? `<label class="pchk phead"><input type="checkbox" data-b="${bi}" checked>${head(b.actor)}</label>` : head(null)}
      ${b.items.map((it, ii) => `<label class="pchk"><input type="checkbox" data-b="${bi}" data-i="${ii}" ${b.actor ? 'checked' : 'disabled'}><span>${item(it)}</span></label>`).join('')
        || '<p class="muted pnone">Res més a afegir.</p>'}</div>`).join('')}</div>
    <p class="muted phint">«Clau: valor» → dada · «Lloc: …» → relació amb el lloc · la resta → nota</p>
    <div class="actions"><button class="btn primary" data-k="ok">Afegeix</button><button class="btn ghost" data-k="close">Cancel·la</button></div></div>`;
  hydrate(dlg);
  dlg.onclick = e => {
    const k = e.target.closest('[data-k]')?.dataset.k;
    if (e.target === dlg || k === 'close') return dlg.close();
    if (k !== 'ok') return;
    const on = (bi, ii) => $(`input[data-b="${bi}"]${ii === undefined ? ':not([data-i])' : `[data-i="${ii}"]`}`, dlg)?.checked;
    let last = null, count = 0;
    plan.forEach((b, bi) => {
      if (!b.actor || !on(bi)) return;
      const n = b.actor.node || createNode(b.actor.create, nameOrAlias(b.actor.text));
      last = n;
      b.items.forEach((it, ii) => {
        if (!on(bi, ii)) return;
        count++;
        if (it.type === 'field') setField(n, it.k, it.v);
        else if (it.type === 'note') addEntry(n, { text: it.text }, false);
        else {
          const g = it.node && S.nodes.has(it.node.id) ? it.node : (findByName(it.name, 'group') || createNode('group', { name: it.name }));
          addLink(n.id, g.id);
        }
      });
    });
    dlg.close();
    if (last && plan.length === 1) { qActor = last.id; drawActor(); }
    toast(`${count} ${count === 1 ? 'cosa afegida' : 'coses afegides'}`);
  };
  dlg.showModal();
}

const dayKey = t => toDateInput(t);
function dayLabel(t) {
  const d = new Date(t), today = new Date();
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (dayKey(t) === dayKey(today)) return 'Avui';
  if (dayKey(t) === dayKey(y)) return 'Ahir';
  return d.toLocaleDateString('ca', { day: 'numeric', month: 'short', ...(d.getFullYear() !== today.getFullYear() ? { year: '2-digit' } : {}) })
    .replace(/ d(e |’|')/, ' ').replace(/ del? /, ' ');
}
const hm = t => new Date(t).toLocaleTimeString('ca', { hour: '2-digit', minute: '2-digit' });

function evHTML(e) {
  const n = S.nodes.get(e.node), o = e.other && S.nodes.get(e.other);
  const N = x => `<a href="#/n/${x.id}" class="evn">${nameHTML(x)}</a>`;
  const K = t => `<span class="evk">${t}</span>`;
  const was = old => old ? ` <small class="muted">(abans: ${esc(old)})</small>` : '';
  if (e.type === 'delete') return `${K(e.kind === 'person' ? 'Persona eliminada:' : 'Lloc eliminat:')} <s>${esc(e.name)}</s>`;
  if (!n) return null;
  switch (e.type) {
    case 'create': return `<span class="evtag">${isP(n) ? 'Persona nova' : 'Lloc nou'}</span> ${N(n)}`;
    case 'unit': return o ? (e.text ? `${N(n)} ${K('viu a')} ${N(o)} ${esc(e.text)}` : `${N(n)} ${K('ja no se sap a quina porta de')} ${N(o)}`) : null;
    case 'ptype': return `${N(n)} ${K('ara és:')} ${esc(e.text)}`;
    case 'floors': return `${N(n)} ${K('pisos i portes:')} ${esc(e.text)}`;
    case 'tag': return `${N(n)} ${K('etiqueta')} <button class="htag" data-act="tag-go" data-t="${esc(e.text)}">#${esc(e.text)}</button>`;
    case 'untag': return `${N(n)} ${K('sense l\'etiqueta')} <s class="gone">#${esc(e.text)}</s>`;
    case 'todo-done': return `${N(n)} ${K('✓ fet:')} <s class="gone"><span class="evt">${esc(e.text)}</span></s>`;
    case 'merge': return `${N(n)} ${K('fusionada amb')} ${esc(e.text)}`;
    case 'note': {
      const gone = e.entry && !S.entries.has(e.entry);
      const en = !gone && e.entry && S.entries.get(e.entry);
      const text = en ? en.text : e.text, photo = en ? en.photo : (gone ? null : e.photo);
      const t = text ? `${e.todo ? K('⏰ pendent:') + ' ' : ''}<span class="evt">${en ? noteHTML(en) : esc(text)}</span>` : (gone && e.photo ? K('(foto)') : '');
      return `${N(n)} ${gone ? `<s class="gone">${t}</s>` : t}${photo ? `<img class="evph" data-blob="${photo}" alt="">` : ''}`;
    }
    case 'note-edit': return `${N(n)} ${K('nota editada:')} <span class="evt">${esc(e.text)}</span>${e.moved ? ` <small class="muted">(ara amb data ${esc(dayLabel(e.moved))})</small>` : ''}`;
    case 'note-del': return `${N(n)} ${K('nota esborrada:')} <s class="gone">${e.text ? `<span class="evt">${esc(e.text)}</span>` : ''}${e.hadPhoto ? ' (foto)' : ''}</s>`;
    case 'field': return `${N(n)} ${K(esc(e.k) + ':')} ${esc(e.v)}${was(e.old)}${e.oldK ? ` <small class="muted">(abans es deia «${esc(e.oldK)}»)</small>` : ''}`;
    case 'field-del': return `${N(n)} ${K('dada treta:')} <s class="gone">${esc(e.k)}${e.v ? `: ${esc(e.v)}` : ''}</s>`;
    case 'link': {
      if (!o) return null;
      const gone = e.link && !S.links.has(e.link);
      const label = (!gone && e.link && S.links.get(e.link)?.label) || e.text;
      const body = `${N(n)} ${K('↔')} ${N(o)}${label ? ` <small class="muted">(${esc(label)})</small>` : ''}`;
      return gone ? `<s class="gone">${body}</s>` : body;
    }
    case 'link-label': return o ? `${N(n)} ${K('↔')} ${N(o)} ${K('ara:')} ${e.text ? esc(e.text) : '<i class="muted">sense etiqueta</i>'}${was(e.old)}` : null;
    case 'unlink': return o ? `${K('Relació treta:')} <s class="gone">${N(n)} ↔ ${N(o)}${e.text ? ` (${esc(e.text)})` : ''}</s>` : null;
    case 'rename': return `${e.old ? `<span class="muted">${esc(e.old)}</span> ` : ''}${K('ara es diu')} ${e.name ? `<a href="#/n/${n.id}" class="evn">${esc(e.name)}</a>` : N(n)}`;
    case 'unname': return `${N(n)} ${K('ja no té nom')}${was(e.old)}`;
    case 'alias': return `${N(n)} ${e.text ? `${K('es reconeix com')} «${esc(e.text)}»` : K('sense descripció')}${was(e.old)}`;
    case 'photo': return `${N(n)} ${K('foto nova de la fitxa')}<img class="evph sm" data-blob="${e.photo}" alt="" onerror="this.remove()">`;
    case 'photo-del': return `${N(n)} ${K('ha tret la foto de la fitxa')}`;
    case 'emoji': return `${N(n)} ${K('icona nova:')} ${esc(e.text)}${was(e.old)}`;
  }
  return null;
}
/* ---------- Pestanyes de l'inici: Diari (cronologia) · Fitxes (índex amb cercador) ---------- */
let idxTag = '';
let homeTab = lsGet('homeTab') || 'diari', idxQ = '', idxKind = 'all', idxSort = lsGet('idxSort') || 'az';
// Coses per esbrinar d'una fitxa: dades sense valor i persones sense nom
const unknownsOf = n => [...(n.name?.trim() ? [] : ['Nom']), ...n.fields.filter(f => f.k.trim() && !f.v.trim()).map(f => f.k.trim())];
// Darrera notícia d'una fitxa: la nota o el canvi més recent
function newsMap() {
  const m = new Map([...S.nodes.values()].map(n => [n.id, n.created || 0]));
  for (const e of S.log.values()) for (const id of [e.node, e.other]) if (m.has(id) && e.date > m.get(id)) m.set(id, e.date);
  return m;
}
function ago(t) {
  const d = Math.floor((now() - t) / 864e5);
  return d < 1 ? 'avui' : d === 1 ? 'ahir' : d < 30 ? `fa ${d} dies` : d < 60 ? 'fa un mes' : d < 365 ? `fa ${Math.floor(d / 30)} mesos` : d < 730 ? 'fa un any' : `fa ${Math.floor(d / 365)} anys`;
}
function drawTabs() {
  const el = $('#htabs'); if (!el) return;
  const np = [...S.nodes.values()].filter(isP).length, ng = S.nodes.size - np;
  el.innerHTML = `<button data-act="tab" data-tab="diari" class="${homeTab === 'diari' ? 'on' : ''}">Diari</button>
    <button data-act="tab" data-tab="fitxes" class="${homeTab === 'fitxes' ? 'on' : ''}">Fitxes <span>${S.nodes.size || ''}</span></button>`;
  el.hidden = !S.nodes.size;
  if (!S.nodes.size) homeTab = 'diari';
}
// Aniversaris: la dada «Aniversari» (o similar) en formats com «28 d'agost», «28/08», «1985-08-28»
const MONTHS = { gen: 1, ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, mai: 5, may: 5, jun: 6, jul: 7, ago: 8, aug: 8,
  set: 9, sep: 9, oct: 10, nov: 11, des: 12, dic: 12, dec: 12 };
function parseDayMonth(v) {
  const t = norm(v).trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return { d: +m[3], m: +m[2] };
  m = t.match(/^(\d{1,2})\s*[\/.-]\s*(\d{1,2})\b/); if (m) return { d: +m[1], m: +m[2] };
  m = t.match(/^(\d{1,2})\s*(?:de\s+|d')?\s*([a-z]{3})/); if (m && MONTHS[m[2]]) return { d: +m[1], m: MONTHS[m[2]] };
  return null;
}
function upcomingBirthdays(days = 30) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const out = [];
  for (const n of S.nodes.values()) {
    const f = n.fields.find(f => /aniversari|cumple|naixement|birthday|data de naix/i.test(f.k) && f.v.trim()); if (!f) continue;
    const dm = parseDayMonth(f.v); if (!dm || dm.m < 1 || dm.m > 12 || dm.d < 1 || dm.d > 31) continue;
    let next = new Date(today.getFullYear(), dm.m - 1, dm.d);
    if (next < today) next = new Date(today.getFullYear() + 1, dm.m - 1, dm.d);
    const inDays = Math.round((next - today) / 864e5);
    if (inDays <= days) out.push({ n, inDays, next });
  }
  return out.sort((a, b) => a.inDays - b.inDays);
}
// Data d'un pendent dins el text: «avui», «demà», «dijous», «la setmana que ve», «el 15», «15/12», «15 de desembre»…
const WDAYS = { diumenge: 0, dilluns: 1, dimarts: 2, dimecres: 3, dijous: 4, divendres: 5, dissabte: 6,
  domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6 };
function parseDue(text, from = now()) {
  const t = norm(text), d0 = new Date(from); d0.setHours(12, 0, 0, 0);
  const add = n => { const d = new Date(d0); d.setDate(d.getDate() + n); return d.getTime(); };
  if (/\b(dema passat|passat dema|pasado manana)\b/.test(t)) return add(2);
  if (/\b(dema|manana)\b/.test(t)) return add(1);
  if (/\b(avui|hoy|aquesta tarda|aquest vespre|aquesta nit|esta tarde)\b/.test(t)) return add(0);
  if (/\b(setmana que ve|setmana vinent|proxima setmana|semana que viene|proxima semana)\b/.test(t)) return add(7);
  let m = t.match(/\b(dilluns|dimarts|dimecres|dijous|divendres|dissabte|diumenge|lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/);
  if (m) return add((WDAYS[m[1]] - d0.getDay() + 7) % 7 || 7);
  if (/\b(mes que ve|mes vinent|proxim mes|mes que viene|proximo mes)\b/.test(t)) { const d = new Date(d0); d.setMonth(d.getMonth() + 1, 1); return d.getTime(); }
  const next = (dd, mm) => {
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
    let d = new Date(d0.getFullYear(), mm - 1, dd, 12);
    if (d.getTime() < add(-1)) d = new Date(d0.getFullYear() + 1, mm - 1, dd, 12);
    return d.getTime();
  };
  m = t.match(/\b(\d{1,2})\s*\/\s*(\d{1,2})\b/); if (m) return next(+m[1], +m[2]);
  m = t.match(/\b(\d{1,2})\s+(?:de\s+|d')?([a-z]{3})[a-z]*\b/); if (m && MONTHS[m[2]]) return next(+m[1], MONTHS[m[2]]);
  m = t.match(/\b(?:el dia|dia|el)\s+(\d{1,2})\b(?!\s*(?:h|hores|minuts|anys|euros|%|persones))/);
  if (m && +m[1] >= 1 && +m[1] <= 31) {
    let d = new Date(d0.getFullYear(), d0.getMonth(), +m[1], 12);
    if (d.getTime() < add(0)) d = new Date(d0.getFullYear(), d0.getMonth() + 1, +m[1], 12);
    return d.getTime();
  }
  return null;
}
const dayStart = (t = now()) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
function dueLabel(t) {
  const days = Math.round((dayStart(t) - dayStart()) / 864e5);
  if (days === 0) return 'avui';
  if (days === 1) return 'demà';
  if (days === -1) return 'ahir';
  if (days < 0) return `fa ${-days} dies`;
  const d = new Date(t);
  if (days < 7) return d.toLocaleDateString('ca', { weekday: 'long' }) + ' ' + d.getDate();
  return d.toLocaleDateString('ca', { day: 'numeric', month: 'short' }).replace(/ d(e |’|')/, ' ').replace(/ del? /, ' ');
}
const dueCls = t => { const d = Math.round((dayStart(t) - dayStart()) / 864e5); return d < 0 ? 'late' : d === 0 ? 'today' : d <= 2 ? 'soon' : ''; };
const openTodos = () => [...S.entries.values()].filter(e => e.todo && !e.done && S.nodes.has(e.node))
  .sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity) || a.date - b.date);
// Pendents («pregunta-li…»): surten a dalt del diari fins que es marquen com a fets; els que tenen data, per ordre de data
function todosHTML() {
  const ts = openTodos();
  if (!ts.length) return '';
  const urgent = ts.filter(e => e.due && dayStart(e.due) <= dayStart()).length;
  return `<div class="todos${urgent ? ' urgent' : ''}"><b class="todoh">⏰ Pendents <span>${ts.length}${urgent ? ` · ${urgent} per avui` : ''}</span></b>${ts.map(e => `<div class="todoi">
    <button class="tchk" data-act="todo" data-e="${e.id}" aria-label="Marca com a feta"></button>
    <span><a href="#/n/${e.node}" class="evn">${nameHTML(S.nodes.get(e.node))}</a> ${noteHTML(e)}
      ${e.due ? `<small class="due ${dueCls(e.due)}">${esc(dueLabel(e.due))}</small>` : `<small class="muted">${esc(ago(e.date))}</small>`}</span></div>`).join('')}</div>`;
}
function bdaysHTML() {
  const bs = upcomingBirthdays(); if (!bs.length) return '';
  const when = d => d === 0 ? '<b>avui!</b>' : d === 1 ? 'demà' : `d'aquí ${d} dies`;
  return `<div class="bdays">${bs.map(({ n, inDays, next }) => `<a href="#/n/${n.id}" class="bday${inDays === 0 ? ' now' : ''}">🎂 ${nameHTML(n)}
    <small>${when(inDays)} · ${next.toLocaleDateString('ca', { day: 'numeric', month: 'long' })}</small></a>`).join('')}</div>`;
}
// Índex de fitxes amb cerca a tot arreu: nom, àlies, dades, notes i etiquetes de relació
function drawIndex(el) {
  el.classList.add('idx');
  if (!$('#ixq', el)) {
    el.innerHTML = `<div class="ixbar"><input id="ixq" type="search" placeholder="Busca a les fitxes, dades i notes…" autocomplete="off" aria-label="Busca a les fitxes">
      <div class="ixk" id="ixk"></div><div class="ixk ixtags" id="ixt"></div></div><div id="ixl"></div>`;
    const q = $('#ixq', el); q.value = idxQ;
    q.oninput = () => { idxQ = q.value; drawIndexList(); };
  }
  drawIndexList();
}
function drawIndexList() {
  const l = $('#ixl'); if (!l) return;
  const np = [...S.nodes.values()].filter(isP).length;
  const nq = [...S.nodes.values()].filter(n => unknownsOf(n).length).length;
  $('#ixk').innerHTML = [['all', 'Tot', S.nodes.size], ['p', 'Persones', np], ['g', 'Llocs i grups', S.nodes.size - np], ...(nq ? [['q', 'Per esbrinar', nq]] : [])]
    .map(([k, t, c]) => `<button class="chip${idxKind === k ? ' on' : ''}" data-act="ixk" data-k="${k}">${t} ${c}</button>`).join('')
    + `<select class="ixs" id="ixs" aria-label="Ordena">${[['az', 'A–Z'], ['new', 'Novetats'], ['old', 'Fa temps que no en sé res'], ['big', 'Més relacions']]
      .map(([k, t]) => `<option value="${k}"${idxSort === k ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  const tags = allTags();
  if (idxTag && !tags.some(x => norm(x.t) === norm(idxTag))) idxTag = '';
  $('#ixt').innerHTML = tags.map(x => `<button class="chip tagc${norm(idxTag) === norm(x.t) ? ' on' : ''}" data-act="ixt" data-t="${esc(x.t)}">#${esc(x.t)} ${x.count}</button>`).join('');
  $('#ixs').onchange = e => { idxSort = e.target.value; lsSet('idxSort', idxSort); drawIndexList(); };
  const toks = norm(idxQ).split(/\s+/).filter(Boolean);
  const rows = [];
  for (const n of S.nodes.values()) {
    if (idxKind === 'p' && !isP(n) || idxKind === 'g' && isP(n) || idxKind === 'q' && !unknownsOf(n).length) continue;
    if (idxTag && !tagsOf(n).some(t => norm(t) === norm(idxTag))) continue;
    if (!toks.length) { rows.push({ n, sc: 0 }); continue; }
    const name = norm(nameOf(n) + ' ' + (n.alias || '') + ' ' + tagsOf(n).map(t => '#' + t).join(' '));
    const parts = [...n.fields.map(f => ({ t: `${f.k}: ${f.v}` })), ...entriesOf(n.id).map(e => ({ t: e.text || '' })), ...mentionsOf(n.id).map(e => ({ t: e.text || '' })),
      ...linksOf(n.id).filter(x => x.link.label).map(x => ({ t: `${nameOf(x.other)} (${x.link.label})` }))];
    const hay = name + ' ' + parts.map(p => norm(p.t)).join(' ');
    if (!toks.every(t => hay.includes(t))) continue;
    const sc = toks.reduce((a, t) => a + (name.includes(t) ? (name.startsWith(t) ? 3 : 2) : 0), 0);
    const hit = sc ? null : parts.find(p => toks.some(t => norm(p.t).includes(t)));
    rows.push({ n, sc, hit: hit?.t });
  }
  const news = idxSort === 'new' || idxSort === 'old' ? newsMap() : null;
  const ord = { new: (a, b) => news.get(b.n.id) - news.get(a.n.id), old: (a, b) => news.get(a.n.id) - news.get(b.n.id),
    big: (a, b) => linksOf(b.n.id).length - linksOf(a.n.id).length }[idxSort];
  rows.sort((a, b) => b.sc - a.sc || (ord ? ord(a, b) : 0) || nameOf(a.n).localeCompare(nameOf(b.n), 'ca'));
  const mark = txt => {
    // ressalta les paraules buscades (sense tenir en compte accents) en un tros curt de text
    let t = txt; const nt = norm(t);
    const i = toks.map(k => nt.indexOf(k)).filter(i => i >= 0).sort((a, b) => a - b)[0] ?? 0;
    const a = Math.max(0, i - 30); t = (a ? '…' : '') + t.slice(a, a + 110) + (t.length > a + 110 ? '…' : '');
    const nn = norm(t); let html = '', j = 0;
    const re = new RegExp(toks.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    for (const m of nn.matchAll(re)) { html += esc(t.slice(j, m.index)) + '<mark>' + esc(t.slice(m.index, m.index + m[0].length)) + '</mark>'; j = m.index + m[0].length; }
    return html + esc(t.slice(j));
  };
  l.innerHTML = rows.length ? rows.map(({ n, hit }) => {
    const k = linksOf(n.id).length, ne = entriesOf(n.id).length, uk = idxKind === 'q' && unknownsOf(n);
    const info = hit ? mark(hit) : uk ? `<span class="ixq">Falta: ${esc(uk.join(', '))}</span>`
      : esc(subline(n) || `${k} ${k === 1 ? 'relació' : 'relacions'}${ne ? ` · ${ne} ${ne === 1 ? 'nota' : 'notes'}` : ''}`);
    return `<a class="sitem ixi" href="#/n/${n.id}">${avatar(n, 'sm')}<span><b>${nameHTML(n)}</b>
      <small>${info}</small></span>${news ? `<time class="ixt">${ago(news.get(n.id))}</time>` : ''}</a>`;
  }).join('') : `<p class="muted gnone">Cap fitxa coincideix amb «${esc(idxQ)}».</p>`;
  hydrate(l);
}
// Filtre de dates del diari: tot, últims 7 o 30 dies, o un mes concret («2026-12»)
let feedRange = 'all';
const monthKey = t => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const monthName = k => { const [y, m] = k.split('-'); return new Date(+y, +m - 1, 1).toLocaleDateString('ca', { month: 'long', year: 'numeric' }).replace(/^de /, ''); };
function inRange(e) {
  if (feedRange === 'all') return true;
  if (/^\d+$/.test(feedRange)) return e.date >= now() - feedRange * 864e5;
  return monthKey(e.date) === feedRange;
}
function rangeBar(evs) {
  const months = [...new Set(evs.map(e => monthKey(e.date)))].sort().reverse();
  const opts = [['all', 'Tot el diari'], ['7', 'Últims 7 dies'], ['30', 'Últims 30 dies'], ...months.map(k => [k, monthName(k)])];
  return `<div class="frange"><select id="frange" aria-label="Període">${opts.map(([k, t]) => `<option value="${k}"${feedRange === k ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></div>`;
}
// Resum d'un període: quantes coses noves i de qui s'ha parlat més
function rangeSummary(evs) {
  const c = t => evs.filter(e => e.type === t).length;
  const np = evs.filter(e => e.type === 'create' && S.nodes.has(e.node) && isP(S.nodes.get(e.node))).length;
  const ng = evs.filter(e => e.type === 'create' && S.nodes.has(e.node) && !isP(S.nodes.get(e.node))).length;
  const parts = [[np, 'persona nova', 'persones noves'], [ng, 'lloc nou', 'llocs nous'], [c('note'), 'nota', 'notes'],
    [c('field'), 'dada', 'dades'], [c('link'), 'relació nova', 'relacions noves'], [c('todo-done'), 'pendent fet', 'pendents fets']]
    .filter(x => x[0]).map(([n, a, b]) => `<b>${n}</b> ${n === 1 ? a : b}`);
  const cnt = new Map();
  for (const e of evs) for (const id of [e.node, e.other]) if (S.nodes.has(id)) cnt.set(id, (cnt.get(id) || 0) + 1);
  const top = [...cnt].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return `<div class="fsum">${parts.length ? `<p>${parts.join(' · ')}</p>` : '<p class="muted">En aquest període no hi ha res.</p>'}
    ${top.length ? `<p class="muted">De qui més n'has sabut: ${top.map(([id, k]) => `<a href="#/n/${id}" class="evn">${nameHTML(S.nodes.get(id))}</a> (${k})`).join(', ')}</p>` : ''}</div>`;
}
function drawDiary() {
  const el = $('#diary'); if (!el) return;
  drawTabs();
  if (homeTab === 'fitxes') return drawIndex(el);
  el.classList.remove('idx');
  const evs = [...S.log.values()].filter(e => S.nodes.has(e.node) || e.type === 'delete').sort((a, b) => b.date - a.date);
  if (!evs.length && readOnly()) { el.innerHTML = `<div class="empty"><b>Aquest diari encara és buit</b>Quan qui el porta hi apunti coses, les veuràs aquí.</div>`; return; }
  if (!evs.length) {
    el.innerHTML = `<div class="empty"><b>El teu diari és buit</b>
      Escriu a dalt de qui parles («el del bigoti», «Bar Manolo»…) i prem Intro: si no existeix, es crea.
      Després escriu què n'has sabut.<br><br><span class="muted">Trucs: «Professió: taxista» es desa com a dada de la fitxa; «!preguntar-li per les vacances» queda com a pendent; «@Nom» menciona una altra fitxa.</span></div>`;
    return;
  }
  const fevs = evs.filter(inRange);
  let html = rangeBar(evs) + (feedRange === 'all' ? todosHTML() + bdaysHTML() : rangeSummary(fevs)), last = '';
  for (const e of fevs.slice(0, diaryLimit)) {
    const body = evHTML(e); if (!body) continue;
    const k = dayKey(e.date), first = k !== last; last = k;
    html += `<div class="ev ${first ? 'first' : ''}"><div class="evd">${first ? `<b>${esc(dayLabel(e.date))}</b>` : ''}<span>${hm(e.date)}</span></div>
      ${S.nodes.has(e.node) ? `<a class="evav" href="#/n/${e.node}" tabindex="-1">${avatar(S.nodes.get(e.node), 'sm')}</a>` : `<span class="av sm evgone">✕</span>`}<div class="evb">${body}</div></div>`;
  }
  if (fevs.length > diaryLimit) html += `<button class="btn link more" data-act="more">Mostra'n més</button>`;
  el.innerHTML = html;
  $('#frange').onchange = e => { feedRange = e.target.value; diaryLimit = 100; drawDiary(); };
  hydrate(el);
}

/* ---------- Tipus de lloc ----------
   Un lloc pot tenir un tipus amb una estructura pròpia. De moment: «escala» (escala de veïns), amb pisos i portes.
   n.floors = [{ id, name: '2n', doors: ['1a', '2a'] }, …] de dalt a baix; una persona hi viu amb una relació
   (etiqueta «viu a») que porta link.unit = 'idDelPis|porta'. */
const PLACE_TYPES = { '': { label: 'Lloc o grup', emoji: '📍' }, escala: { label: 'Escala de veïns', emoji: '🏢' } };
const isEscala = n => n && !isP(n) && n.type === 'escala';
const floorsOf = n => n.floors || [];
function unitName(esc, key) {
  if (!key) return '';
  const [fid, d] = key.split('|'), f = floorsOf(esc).find(x => x.id === fid);
  return f ? f.name + (d ? ' ' + d : '') : '';
}
const unitKeys = esc => floorsOf(esc).flatMap(f => (f.doors.length ? f.doors : ['']).map(d => ({ key: f.id + '|' + d, name: f.name + (d ? ' ' + d : '') })));
// Text editable dels pisos: una línia per pis, de dalt a baix, «Pis: porta, porta»
const floorsText = n => floorsOf(n).map(f => f.doors.length ? `${f.name}: ${f.doors.join(', ')}` : f.name).join('\n');
function parseFloors(text, old = []) {
  const out = [], used = new Set();
  for (const line of String(text).split('\n')) {
    const t = line.trim(); if (!t) continue;
    const i = t.indexOf(':');
    const name = (i >= 0 ? t.slice(0, i) : t).trim(); if (!name) continue;
    const doors = i >= 0 ? t.slice(i + 1).split(/[,;]+|\s{2,}/).map(d => d.trim()).filter(Boolean) : [];
    const prev = old.find(f => norm(f.name) === norm(name) && !used.has(f.id));
    const id = prev ? prev.id : uid(); used.add(id);
    out.push({ id, name, doors: [...new Set(doors)] });
  }
  return out;
}
const FLOORS_TEMPLATE = 'Àtic: 1a, 2a\n4t: 1a, 2a, 3a, 4a\n3r: 1a, 2a, 3a, 4a\n2n: 1a, 2a, 3a, 4a\n1r: 1a, 2a, 3a, 4a\nEntresòl: 1a, 2a\nBaixos: Botiga';
async function editFloors(n) {
  const r = await form(`Pisos i portes · ${nameOf(n)}`, [{ name: 't', label: 'Una línia per pis, de dalt a baix: «Pis: porta, porta, …». Un pis sense portes és un sol habitatge.', type: 'textarea',
    value: floorsText(n) || FLOORS_TEMPLATE }], 'Desa');
  if (!r) return false;
  const before = floorsText(n);
  n.floors = parseFloors(r.t, floorsOf(n));
  if (floorsText(n) === before) return true;
  await saveNode(n);
  const nd = unitKeys(n).length;
  logAct({ type: 'floors', node: n.id, text: `${n.floors.length} pisos · ${nd} portes` });
  return true;
}
async function setPlaceType(n, type) {
  const old = n.type || '';
  if (old === type) return;
  n.type = type || undefined; if (!type) delete n.type;
  if (n.emoji === PLACE_TYPES[old].emoji || !n.emoji) n.emoji = PLACE_TYPES[type].emoji;
  await saveNode(n);
  logAct({ type: 'ptype', node: n.id, text: PLACE_TYPES[type].label });
}
// Posa (o treu) la porta on viu una persona d'una escala
async function setUnit(link, key) {
  const esc = S.nodes.get(link.a), other = S.nodes.get(link.b);
  const [e, p] = isEscala(esc) ? [esc, other] : [other, esc];
  if ((link.unit || '') === (key || '')) return;
  if (key) link.unit = key; else delete link.unit;
  if (key && !link.label.trim()) link.label = 'viu a';
  await put('links', link); touch(p.id);
  logAct({ type: 'unit', node: p.id, other: e.id, text: key ? unitName(e, key) : '', link: link.id });
}
// Graella de l'escala: cada pis amb les seves portes i qui hi viu
function escalaSec(n) {
  const ls = linksOf(n.id).filter(x => isP(x.other));
  const keys = new Set(unitKeys(n).map(u => u.key));
  const at = key => ls.filter(x => x.link.unit === key);
  const loose = ls.filter(x => !keys.has(x.link.unit) && /viu|ve[ïi]|llog|propiet/i.test(x.link.label || ''));
  const nres = ls.filter(x => keys.has(x.link.unit)).length;
  const res = x => `<a class="res" href="#/n/${x.other.id}">${avatar(x.other, 'xs')}<span class="ell">${nameHTML(x.other)}</span></a>`;
  return `<section><h3>Pisos i portes <span>${nres ? `${nres} ${nres === 1 ? 'veí' : 'veïns'}` : ''}</span></h3>
    ${floorsOf(n).length ? `<div class="bld">${floorsOf(n).map(f => `<div class="flr"><b class="fname">${esc(f.name)}</b><div class="doors">
      ${(f.doors.length ? f.doors : ['']).map(d => { const key = f.id + '|' + d, rs = at(key); return `<div class="door${rs.length ? '' : ' empty'}">
        <span class="dname">${esc(d || f.name)}</span>${rs.map(res).join('')}
        <button class="dadd" data-act="door-add" data-u="${esc(key)}" aria-label="Afegeix qui viu a ${esc(f.name + ' ' + d)}">＋</button></div>`; }).join('')}
      </div></div>`).join('')}</div>`
      : '<p class="muted">Encara no has dit quins pisos i portes té.</p>'}
    ${loose.length ? `<p class="muted loose">Hi viuen, però no saps a quina porta: ${loose.map(x => `<button class="chip" data-act="door-set" data-link="${x.link.id}">${nameHTML(x.other)} → porta?</button>`).join(' ')}</p>` : ''}
    <button class="btn link" data-act="floors">✎ ${floorsOf(n).length ? 'Edita els pisos i portes' : 'Defineix els pisos i portes'}</button></section>`;
}
async function pickUnit(esc, cur) {
  const us = unitKeys(esc);
  if (!us.length) { toast('Primer defineix els pisos i portes de l\'escala'); return null; }
  const k = await sheet(`On viu, a ${nameOf(esc)}?`, [...us.map(u => ({ k: u.key, label: (u.key === cur ? '✓ ' : '') + u.name })), ...(cur ? [{ k: '__none', label: 'No ho sé', danger: true }] : [])]);
  return k === '__none' ? '' : k;
}

async function placeTypeMenu(n) {
  const k = await sheet('Tipus de lloc', Object.entries(PLACE_TYPES).map(([k, t]) => ({ k: k || '__gen', label: `${(n.type || '') === k ? '✓ ' : '　 '}${t.emoji} ${t.label}` })),
    'Una escala de veïns té pisos i portes, i pots veure qui viu a cada porta.');
  if (!k) return;
  const type = k === '__gen' ? '' : k;
  await setPlaceType(n, type);
  if (type === 'escala' && !floorsOf(n).length) await editFloors(n);
  renderNode(n.id);
}

/* ---------- Fitxa (persona o lloc/grup) ---------- */
function linkRows(items, placeholder) {
  return items.map(({ link, other }) => `<div class="lrow">${avatar(other, 'sm')}<div class="lmid">
      <a href="#/n/${other.id}" class="ell">${nameHTML(other)}</a>
      <input class="lbl" data-link="${link.id}" value="${esc(link.label)}" placeholder="${esc(placeholder)}" autocomplete="off">
      ${isEscala(other) && unitKeys(other).length ? `<select class="unit" data-unit="${link.id}" aria-label="Porta"><option value="">Porta?</option>${unitKeys(other).map(u => `<option value="${esc(u.key)}"${u.key === link.unit ? ' selected' : ''}>${esc(u.name)}</option>`).join('')}</select>` : ''}</div>
      <button class="icon-btn sm" data-act="unlink" data-link="${link.id}" aria-label="Treu la relació">✕</button></div>`).join('');
}
function fieldsSec(n) {
  const keys = isP(n) ? PERSON_KEYS : GROUP_KEYS;
  const used = new Set(n.fields.map(f => norm(f.k)));
  const sugg = keys.filter(k => !used.has(norm(k))).slice(0, 6);
  return `<section><h3>Dades</h3>
    ${n.fields.map((f, i) => `<div class="frow">
      <input class="fk" data-fi="${i}" data-fk value="${esc(f.k)}" placeholder="Camp" list="fkeys" autocomplete="off">
      <input class="fv" data-fi="${i}" data-fv value="${esc(f.v)}" placeholder="Encara no ho sé" autocomplete="off">
      <button class="icon-btn sm" data-act="fdel" data-i="${i}" aria-label="Esborra la dada">✕</button></div>`).join('')}
    <div class="chips">${sugg.map(k => `<button class="chip" data-act="fadd" data-k="${esc(k)}">+ ${esc(k)}</button>`).join('')}
      <button class="chip" data-act="fadd" data-k="">+ Altra dada</button></div></section>`;
}
function notesSec(n) {
  const own = entriesOf(n.id), es = [...own, ...mentionsOf(n.id)]
    .sort((a, b) => ((b.todo && !b.done) - (a.todo && !a.done)) || b.date - a.date);
  const P = isP(n);
  return `<section><h3>Notes i fotos <span>${own.length || ''}</span></h3>
    <div class="composer"><textarea id="note" rows="2" placeholder="${P ? 'Què n\'has sabut? «Avui ha dit que treballa a l\'hospital» · @Nom per mencionar algú' : 'Alguna cosa d\'aquest lloc… · @Nom per mencionar algú'}"></textarea>
      <div class="row"><button class="btn ghost" data-act="note-photo">📷 Foto</button>
      ${SR ? `<button class="btn ghost" data-act="mic" data-for="note" title="Dicta la nota">🎙 Dicta</button>` : ''}
      <button class="btn ghost" data-act="note-todo" title="Una cosa per preguntar o fer: surt a dalt del diari fins que la marquis">⏰ Pendent</button><div class="sp"></div>
      <button class="btn primary" data-act="note-add">Afegeix</button></div></div>
    ${es.map(e => {
      const other = e.node !== n.id && S.nodes.get(e.node);
      return `<article class="entry${e.todo ? ' todo' : ''}${e.done ? ' done' : ''}${other ? ' ment-in' : ''}"><div class="row">
        ${e.todo ? `<button class="tchk" data-act="todo" data-e="${e.id}" aria-label="${e.done ? 'Torna-la a pendent' : 'Marca com a feta'}">${e.done ? '✓' : ''}</button>` : ''}
        <time>${e.todo && !e.done ? `Pendent${e.due ? ` <b class="due ${dueCls(e.due)}">per ${esc(dueLabel(e.due))}</b>` : ''} · ` : ''}${DF.format(e.date)}</time><div class="sp"></div>
        ${other ? `<small class="muted">a la fitxa de <a href="#/n/${other.id}">${nameHTML(other)}</a></small>` : `
        <button class="icon-btn sm" data-act="e-edit" data-e="${e.id}" aria-label="Edita">✎</button>
        <button class="icon-btn sm" data-act="e-del" data-e="${e.id}" aria-label="Esborra">✕</button>`}</div>
      ${e.photo ? `<img class="ephoto" data-blob="${e.photo}" data-act="view" data-e="${e.id}" alt="">` : ''}
      ${e.text ? `<p>${noteHTML(e)}</p>` : ''}</article>`;
    }).join('')}</section>`;
}

// Historial d'una fitxa: tot el que ha passat amb ella (dades, relacions, noms…), del més nou al més vell
function histSec(n) {
  const evs = [...S.log.values()].filter(e => e.node === n.id || e.other === n.id).sort((a, b) => b.date - a.date);
  const rows = evs.map(e => [e, evHTML(e)]).filter(x => x[1]);
  if (!rows.length) return '';
  return `<section><details class="hist"><summary><h3>Historial <span>${rows.length}</span></h3></summary>
    ${rows.map(([e, body]) => `<div class="hrow"><time>${esc(dayLabel(e.date))}</time><div>${body}</div></div>`).join('')}</details></section>`;
}
// La fitxa en text pla, per enviar-la o enganxar-la a una altra banda
function nodeText(n) {
  const L = [nameOf(n) + (n.name && n.alias ? ` (${n.alias})` : '')];
  if (tagsOf(n).length) L.push(tagsOf(n).map(t => '#' + t).join(' '));
  const fs = n.fields.filter(f => f.k.trim() && f.v.trim());
  if (fs.length) L.push('', ...fs.map(f => `${f.k}: ${f.v}`));
  const ls = linksOf(n.id);
  if (ls.length) L.push('', 'Relacions:', ...ls.map(x => `- ${nameOf(x.other)}${x.link.label ? ` (${x.link.label}${x.link.unit ? ' ' + unitName(x.other, x.link.unit) : ''})` : ''}`));
  const es = entriesOf(n.id).filter(e => e.text);
  if (es.length) L.push('', 'Notes:', ...es.map(e => `- ${new Date(e.date).toLocaleDateString('ca')}: ${e.text}`));
  return L.join('\n');
}
// «Prepara'm»: tot el que cal recordar abans de veure algú (o d'anar a un lloc), en una sola pantalla
function prepDialog(n) {
  resetDlg('prep');
  const P = isP(n), ls = linksOf(n.id);
  const places = ls.filter(x => !isP(x.other)), people = ls.filter(x => isP(x.other));
  const fs = n.fields.filter(f => f.k.trim() && f.v.trim());
  const todos = [...entriesOf(n.id), ...mentionsOf(n.id)].filter(e => e.todo && !e.done).sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity));
  const notes = [...entriesOf(n.id), ...mentionsOf(n.id)].filter(e => !e.todo && e.text).sort((a, b) => b.date - a.date).slice(0, 4);
  const bday = upcomingBirthdays(45).find(b => b.n.id === n.id);
  // gent que comparteix lloc amb aquesta persona (companys), sense repetir les relacions directes
  const direct = new Set(people.map(x => x.other.id));
  const mates = P ? places.map(({ other: g }) => ({ g, ps: linksOf(g.id).map(x => x.other).filter(o => isP(o) && o.id !== n.id && !direct.has(o.id)) })).filter(x => x.ps.length) : [];
  const last = newsMap().get(n.id);
  const link = o => `<a href="#/n/${o.id}" class="evn" data-close>${nameHTML(o)}</a>`;
  const sec = (t, body) => body ? `<section><h4>${t}</h4>${body}</section>` : '';
  dlg.innerHTML = `<div class="prepw"><div class="prephd">${avatar(n, 'lg')}<div><h3>${nameHTML(n)}</h3>
      ${n.name && n.alias ? `<p class="muted">${esc(n.alias)}</p>` : ''}${tagsInline(n)}
      <p class="muted">${last ? `En vas saber alguna cosa ${esc(ago(last))}` : ''}</p></div>
      <button class="icon-btn sm" data-close aria-label="Tanca">✕</button></div>
    ${bday ? `<p class="prepb">🎂 Aniversari ${bday.inDays === 0 ? '<b>avui!</b>' : bday.inDays === 1 ? 'demà' : `d'aquí ${bday.inDays} dies`}</p>` : ''}
    ${sec('⏰ Pendents', todos.map(e => `<p>${noteHTML(e)}${e.due ? ` <small class="due ${dueCls(e.due)}">${esc(dueLabel(e.due))}</small>` : ''}${e.node !== n.id ? ` <small class="muted">(a ${esc(nameOf(S.nodes.get(e.node)))})</small>` : ''}</p>`).join(''))}
    ${sec('Dades', fs.length ? `<dl>${fs.map(f => `<dt>${esc(f.k)}</dt><dd>${esc(f.v)}</dd>`).join('')}</dl>` : '')}
    ${sec(P ? 'On és' : 'Relacionat amb', places.map(({ link: l, other }) => `<p>${link(other)}${l.label ? ` <small class="muted">${esc(l.label)}</small>` : ''}${l.unit && unitName(other, l.unit) ? ` <b>${esc(unitName(other, l.unit))}</b>` : ''}</p>`).join(''))}
    ${sec(P ? 'La seva gent' : 'Persones', people.slice(0, 20).map(({ link: l, other }) => `<span class="prepp">${link(other)}${l.label ? ` <small class="muted">${esc(l.label)}</small>` : ''}</span>`).join(''))}
    ${sec('Gent en comú', mates.map(({ g, ps }) => `<p><small class="muted">També a ${esc(nameOf(g))}:</small> ${ps.slice(0, 12).map(link).join(', ')}${ps.length > 12 ? '…' : ''}</p>`).join(''))}
    ${sec('Últimes notes', notes.map(e => `<p><small class="muted">${esc(dayLabel(e.date))}${e.node !== n.id ? ` · a ${esc(nameOf(S.nodes.get(e.node)))}` : ''}</small> ${noteHTML(e)}</p>`).join(''))}
    ${!fs.length && !notes.length && !todos.length && !ls.length ? '<p class="muted">Encara no en saps res. Toca «Obre la fitxa» per començar.</p>' : ''}
    <div class="actions"><button class="btn ghost" data-k="copy">⧉ Copia</button><div class="sp"></div><a class="btn primary" href="#/n/${n.id}" data-close>Obre la fitxa</a></div></div>`;
  hydrate(dlg);
  dlg.onclick = e => {
    if (e.target === dlg || e.target.closest('[data-close]')) return dlg.close();
    if (e.target.closest('[data-k="copy"]')) shareNode(n);
  };
  dlg.showModal();
}
async function shareNode(n) {
  const text = nodeText(n);
  if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ title: nameOf(n), text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('Fitxa copiada'); } catch { toast("No s'ha pogut copiar"); }
}

// Persones d'un lloc, agrupades per departament / equip / càrrec si en tenen
function peopleGrid(people) {
  const cell = ({ link, other }) => `<a class="pcell" href="#/n/${other.id}">${avatar(other, 'lg')}<b>${nameHTML(other)}</b>${link.label ? `<small>${esc(link.label)}</small>` : (other.name && other.alias ? `<small>${esc(other.alias)}</small>` : '')}</a>`;
  const add = `<button class="pcell add" data-act="quick-person"><span class="plus">＋</span><b>Persona nova</b><small>buida, ja l'aniràs omplint</small></button>`;
  const key = subgroupKey(people.map(x => x.other));
  if (!key) return `<div class="pgrid">${people.map(cell).join('')}${add}</div>`;
  const by = new Map();
  for (const x of people) { const g = subgroupOf(x.other, key); const k = norm(g); if (!by.has(k)) by.set(k, { g, xs: [] }); by.get(k).xs.push(x); }
  const gs = [...by.values()].sort((a, b) => (!a.g - !b.g) || a.g.localeCompare(b.g, 'ca'));
  return gs.map(({ g, xs }) => `<h4 class="pgh">${g ? esc(g) : `Sense ${esc(key.toLowerCase())}`} <span>${xs.length}</span></h4>
    <div class="pgrid">${xs.map(cell).join('')}</div>`).join('') + `<div class="pgrid">${add}</div>`;
}

let curId = null;
function renderNode(id) {
  const n = S.nodes.get(id);
  if (!n) { location.replace(diaryHash()); return; }
  curId = id; lsSet('lastNode', id);
  const P = isP(n);
  const ls = linksOf(id);
  const groups = ls.filter(x => !isP(x.other)), people = ls.filter(x => isP(x.other));

  const allKeys = new Set([...(P ? PERSON_KEYS : GROUP_KEYS)]);
  for (const m of S.nodes.values()) if (m.kind === n.kind) m.fields.forEach(f => f.k && allKeys.add(f.k));
  $('#fkeys').innerHTML = [...allKeys].map(k => `<option value="${esc(k)}">`).join('');

  const hero = `<section class="hero">
      <button class="avwrap" data-act="photo" aria-label="Foto">${avatar(n, 'xl')}<span class="cam">📷</span></button>
      <input class="h-name" data-f="name" value="${esc(n.name)}" placeholder="${P ? 'Nom (encara no el sé)' : 'Nom del lloc o grup'}" autocomplete="off">
      <input class="h-alias" data-f="alias" value="${esc(n.alias)}" placeholder="${P ? 'Com el/la reconec: «el de la gorra vermella»' : 'Descripció, on és…'}" autocomplete="off">
      ${!P && n.type ? `<button class="ptype" data-act="ptype">${PLACE_TYPES[n.type]?.emoji || ''} ${esc(PLACE_TYPES[n.type]?.label || n.type)}</button>` : ''}
      <div class="tags">${tagsOf(n).map(t => `<span class="tag"><button data-act="tag-go" data-t="${esc(t)}">#${esc(t)}</button><button data-act="tag-rm" data-t="${esc(t)}" aria-label="Treu l'etiqueta">✕</button></span>`).join('')}
        <button class="chip" data-act="tag-add">＋ Etiqueta</button></div>
    </section>`;

  const groupsSec = `<section><h3>${P ? 'Llocs i grups' : 'Llocs i grups relacionats'}</h3>
      ${linkRows(groups, P ? 'Paper: cambrer, client, entrenador…' : 'Relació')}
      <button class="btn link" data-act="link" data-kind="group">＋ ${P ? 'Afegeix a un lloc o grup' : 'Relaciona amb un altre lloc'}</button></section>`;

  const body = P
    ? `${fieldsSec(n)}${groupsSec}
       <section><h3>Relacions amb altres persones</h3>
         ${linkRows(people, 'Relació: parella, germà, amics, companys…')}
         <button class="btn link" data-act="link" data-kind="person">＋ Relaciona amb una persona</button></section>
       ${notesSec(n)}`
    : `${isEscala(n) ? escalaSec(n) : ''}<section><h3>Persones <span>${people.length || ''}</span></h3>${peopleGrid(people)}<button class="btn link" data-act="link" data-kind="person">＋ Afegeix una persona que ja tens</button></section>
       ${notesSec(n)}${fieldsSec(n)}${groupsSec}`;

  app.innerHTML = `<header class="bar"><button class="icon-btn" data-act="back" aria-label="Enrere">${ICON.back}</button>
      <h2 class="grow ell" id="ttl">${esc(nameOf(n))}</h2>
      <button class="icon-btn" data-act="prep" title="Prepara'm: el resum per quan la vegis" aria-label="Prepara'm">${ICON.prep}</button>
      <a class="icon-btn" href="#/mapa/${n.id}" title="Veure al mapa" aria-label="Veure al mapa">${ICON.graph}</a>
      <button class="icon-btn" data-act="node-menu" aria-label="Opcions">${ICON.more}</button></header>
    <main class="node">${hero}${body}${histSec(n)}</main>`;
  hydrate(app);
}

/* ---------- Accions ---------- */
let inApp = false;
function goBack() { if (inApp) history.back(); else location.hash = lastRoute.startsWith('/d/') ? '#/' : diaryHash(); }

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]');
  if (!t || dlg.contains(t)) return;
  const n = curId && S.nodes.get(curId);
  switch (t.dataset.act) {
    case 'back': goBack(); break;
    case 'menu': return mainMenu();
    case 'dmenu': return diaryMenu();
    case 'new-diary': return newDiary();
    case 'share': return S.diaries.has(curDiary) && shareDialog(S.diaries.get(curDiary));
    case 'cloud': return cloudMenu();
    case 'about': return aboutMenu();
    case 'theme': {
      // alterna clar / fosc (el mode automàtic continua al menú ⋯)
      const k = isDark() ? 'light' : 'dark';
      lsSet('theme', k); applyTheme(k);
      t.innerHTML = isDark() ? ICON.sun : ICON.moon;
      return;
    }
    case 'q-clear': qActor = null; drawActor(); $('#qa')?.focus(); break;
    case 'more': diaryLimit += 100; drawDiary(); break;
    case 'tab': homeTab = t.dataset.tab; lsSet('homeTab', homeTab); $('#diary').innerHTML = ''; drawDiary(); break;
    case 'ixk': idxKind = t.dataset.k; drawIndexList(); break;
    case 'ixt': idxTag = idxTag === t.dataset.t ? '' : t.dataset.t; drawIndexList(); break;
    case 'tag-go': {
      if (dlg.open) dlg.close();
      homeTab = 'fitxes'; lsSet('homeTab', homeTab); idxTag = t.dataset.t; idxQ = ''; idxKind = 'all';
      if (onDiaryHome()) { $('#diary').innerHTML = ''; drawDiary(); } else location.hash = diaryHash();
      break;
    }
    case 'tag-rm': removeTag(n, t.dataset.t); renderNode(n.id); break;
    case 'tag-add': {
      const have = new Set(tagsOf(n).map(norm));
      const known = allTags().filter(x => !have.has(norm(x.t))).slice(0, 12);
      let k = known.length ? await sheet('Etiqueta', [...known.map(x => ({ k: x.t, label: `#${x.t} · ${x.count}` })), { k: '__new', label: '＋ Etiqueta nova…' }]) : '__new';
      if (!k) return;
      if (k === '__new') { const r = await form('Etiqueta nova', [{ name: 't', label: 'Etiqueta', placeholder: 'candidat, futbol, veí…' }], 'Afegeix'); if (!r?.t.trim()) return; k = r.t; }
      addTags(n, k.split(/[,\s]+/)); renderNode(n.id);
      break;
    }
    case 'quick-person': {
      const p = createNode('person');
      addLink(p.id, n.id);
      renderNode(n.id);
      toast(`Afegida «${nameOf(p)}». Toca-la per omplir-la.`);
      break;
    }
    case 'link': {
      const kind = t.dataset.kind;
      const exclude = new Set([n.id, ...linksOf(n.id).map(x => x.other.id)]);
      const r = await pick({
        title: kind === 'person' ? 'Tria una persona' : 'Tria un lloc o grup', kind, exclude,
        createLabel: kind === 'person' ? 'Persona nova' : 'Lloc o grup nou',
      });
      if (!r) return;
      const other = r.create !== undefined ? createNode(kind, { name: r.create }) : r;
      addLink(n.id, other.id);
      renderNode(n.id);
      break;
    }
    case 'unlink': {
      const l = S.links.get(t.dataset.link);
      const other = S.nodes.get(l.a === n.id ? l.b : l.a);
      await undoable('Relació treta', async () => {
        await removeLink(l.id);
        logAct({ type: 'unlink', node: n.id, other: other.id, text: l.label, link: l.id });
      });
      renderNode(n.id);
      break;
    }
    case 'fadd': {
      n.fields.push({ k: t.dataset.k, v: '' });
      saveNode(n); renderNode(n.id);
      const sel = t.dataset.k ? '.fv' : '.fk';
      const inputs = $$(sel); inputs[inputs.length - 1]?.focus();
      break;
    }
    case 'fdel': {
      const f = n.fields[+t.dataset.i];
      const go = async () => { n.fields.splice(+t.dataset.i, 1); await saveNode(n); if (f && (f.k.trim() || f.v.trim())) logAct({ type: 'field-del', node: n.id, k: f.k.trim(), v: f.v.trim() }); };
      if (f && (f.k.trim() || f.v.trim())) await undoable('Dada treta', go); else await go();
      renderNode(n.id);
      break;
    }
    case 'note-add': {
      const ta = $('#note'), text = ta.value.trim();
      if (!text) { ta.focus(); return; }
      addEntry(n, { text });
      break;
    }
    case 'prep': return n && prepDialog(n);
    case 'ptype': return placeTypeMenu(n);
    case 'floors': if (await editFloors(n)) renderNode(n.id); return;
    case 'door-add': {
      const r = await pick({ title: `Qui viu a ${unitName(n, t.dataset.u)}?`, kind: 'person', createLabel: 'Persona nova' });
      if (!r) return;
      const p = r.create !== undefined ? createNode('person', nameOrAlias(r.create || '')) : r;
      let l = linksOf(n.id).find(x => x.other.id === p.id)?.link;
      if (!l) { addLink(p.id, n.id, 'viu a'); l = linksOf(n.id).find(x => x.other.id === p.id)?.link; }
      if (l) await setUnit(l, t.dataset.u);
      renderNode(n.id);
      break;
    }
    case 'door-set': {
      const l = S.links.get(t.dataset.link); if (!l) return;
      const k = await pickUnit(n, l.unit); if (k === null || k === undefined) return;
      await setUnit(l, k); renderNode(n.id);
      break;
    }
    case 'mic': return dictate($('#' + t.dataset.for), t);
    case 'note-todo': {
      const ta = $('#note'), text = ta.value.trim();
      if (!text) { ta.focus(); toast('Escriu què has de preguntar o fer'); return; }
      addEntry(n, { text, todo: true });
      break;
    }
    case 'todo': {
      const en = S.entries.get(t.dataset.e); if (!en) return;
      en.done = en.done ? null : now(); await put('entries', en);
      if (en.done) logAct({ type: 'todo-done', node: en.node, entry: en.id, text: en.text });
      else for (const ev of [...S.log.values()]) if (ev.type === 'todo-done' && ev.entry === en.id) { S.log.delete(ev.id); await del('log', ev.id); }
      if (onDiaryHome()) drawDiary(); else if (curId) renderNode(curId);
      break;
    }
    case 'note-photo': {
      const f = await pickFile(); if (!f) return;
      const photo = await storeImage(f); if (!photo) return;
      addEntry(n, { photo, text: $('#note').value.trim() });
      break;
    }
    case 'view': {
      const en = S.entries.get(t.dataset.e);
      if (en?.photo) viewPhoto(en.photo, n);
      break;
    }
    case 'e-edit': {
      const en = S.entries.get(t.dataset.e);
      const r = await form(en.todo ? 'Edita el pendent' : 'Edita la nota', [
        { name: 'text', label: 'Text', type: 'textarea', value: en.text },
        ...(en.todo ? [{ name: 'due', label: 'Per quan (opcional)', type: 'date', value: en.due ? toDateInput(en.due) : '' }] : []),
        { name: 'date', label: en.todo ? 'Apuntat el' : 'Data', type: 'date', value: toDateInput(en.date) }]);
      if (!r) return;
      if (en.todo) { if (r.due) en.due = new Date(r.due + 'T12:00').getTime(); else delete en.due; }
      const oldText = en.text, oldDate = en.date;
      en.text = r.text.trim();
      const ment = findMentions(en.text, n.id); if (ment.length) en.ment = ment; else delete en.ment;
      if (r.date && r.date !== toDateInput(en.date)) en.date = new Date(r.date + 'T12:00').getTime();
      await put('entries', en);
      if (en.text !== oldText || en.date !== oldDate)
        logAct({ type: 'note-edit', node: n.id, entry: en.id, text: en.text, old: oldText, ...(en.date !== oldDate ? { moved: en.date } : {}) });
      renderNode(n.id);
      break;
    }
    case 'e-del': {
      const en = S.entries.get(t.dataset.e);
      await undoable('Nota esborrada', async () => {
        S.entries.delete(en.id); await del('entries', en.id); await dropBlob(en.photo);
        logAct({ type: 'note-del', node: n.id, text: en.text, hadPhoto: !!en.photo, entry: en.id });
      });
      renderNode(n.id);
      break;
    }
    case 'photo': return photoMenu(n);
    case 'node-menu': {
      const k = await sheet(nameOf(n), [{ k: 'text', label: '⧉ Copia la fitxa com a text' },
        ...(isP(n) ? [] : [{ k: 'ptype', label: `🏷 Tipus: ${PLACE_TYPES[n.type || '']?.label}` }]),
        ...(isEscala(n) ? [{ k: 'floors', label: '🏢 Pisos i portes…' }] : []),
        { k: 'merge', label: '⇄ És la mateixa que una altra fitxa…' },
        { k: 'del', label: `Elimina ${isP(n) ? 'aquesta persona' : 'aquest lloc/grup'}`, danger: true }]);
      if (k === 'text') return shareNode(n);
      if (k === 'ptype') return placeTypeMenu(n);
      if (k === 'floors') { if (await editFloors(n)) renderNode(n.id); return; }
      if (k === 'merge') {
        const other = await pick({ title: `Fusiona «${nameOf(n)}» amb…`, kind: n.kind, exclude: new Set([n.id]) });
        if (!other?.id) return;
        if (!(await confirmDlg(`Fusionar amb «${nameOf(other)}»?`, `Les dades, notes, fotos i relacions de «${esc(nameOf(n))}» passaran a «${esc(nameOf(other))}», i «${esc(nameOf(n))}» desapareixerà.`, 'Fusiona'))) return;
        curId = null;
        await undoable('Fitxes fusionades', () => mergeNodes(n, other));
        location.replace('#/n/' + other.id);
        return;
      }
      if (k !== 'del') return;
      const extra = isP(n) ? '' : ' Les persones que hi ha no s\'esborren.';
      if (!(await confirmDlg(`Eliminar «${nameOf(n)}»?`, `S'esborraran totes les seves dades, notes i fotos.${extra} Ho podràs desfer durant uns segons.`))) return;
      const snap = { name: nameOf(n), kind: n.kind, emoji: n.emoji };
      curId = null;
      await undoable('Eliminat', async () => { await deleteNode(n.id); logAct({ type: 'delete', node: n.id, ...snap }); });
      goBack();
      break;
    }
  }
});

function addEntry(n, { text = '', photo = null, todo = false }, rerender = true) {
  const ment = findMentions(text, n.id);
  const due = todo ? parseDue(text) : null;
  const en = { id: uid(), node: n.id, text, photo, date: now(), ...(ment.length ? { ment } : {}), ...(todo ? { todo: true, done: null, ...(due ? { due } : {}) } : {}) };
  S.entries.set(en.id, en); put('entries', en); saveNode(n);
  logAct({ type: 'note', node: n.id, text, photo, entry: en.id, ...(todo ? { todo: true } : {}) });
  addTags(n, tagsInText(text));
  if (rerender) renderNode(n.id);
}
function setField(n, k, v) {
  const cur = n.fields.find(f => norm(f.k) === norm(k));
  const old = cur?.v.trim() || '';
  if (cur) cur.v = v; else n.fields.push({ k, v });
  saveNode(n);
  logAct({ type: 'field', node: n.id, k, v, ...(old && old !== v ? { old } : {}) });
}

async function photoMenu(n) {
  const opts = [{ k: 'pick', label: n.photo ? 'Canvia la foto' : 'Posa una foto' }];
  if (!isP(n)) opts.push({ k: 'emoji', label: 'Canvia la icona' });
  if (n.photo) opts.push({ k: 'rm', label: 'Treu la foto', danger: true });
  const k = (isP(n) && !n.photo) ? 'pick' : await sheet('', opts);
  if (k === 'pick') {
    const f = await pickFile(); if (!f) return;
    const id = await storeImage(f, 900); if (!id) return;
    const old = n.photo; n.photo = id; await saveNode(n); await dropBlob(old);
    logAct({ type: 'photo', node: n.id, photo: id });
  } else if (k === 'rm') {
    const old = n.photo; n.photo = null; await saveNode(n); await dropBlob(old);
    logAct({ type: 'photo-del', node: n.id });
  } else if (k === 'emoji') {
    const r = await form('Icona', [{ name: 'emoji', label: 'Un emoji', value: n.emoji }]);
    if (!r) return;
    const old = n.emoji;
    n.emoji = r.emoji.trim() || '📍'; await saveNode(n);
    if (n.emoji !== old) logAct({ type: 'emoji', node: n.id, text: n.emoji, old });
  } else return;
  renderNode(n.id);
}

document.addEventListener('input', e => {
  const el = e.target;
  if (dlg.contains(el)) return;
  const n = curId && S.nodes.get(curId);
  if (el.dataset.f && n) {
    n[el.dataset.f] = el.value;
    later('n' + n.id, () => saveNode(n));
    $('#ttl').textContent = nameOf(n);
  } else if ((el.hasAttribute('data-fk') || el.hasAttribute('data-fv')) && n) {
    const f = n.fields[+el.dataset.fi]; if (!f) return;
    f[el.hasAttribute('data-fk') ? 'k' : 'v'] = el.value;
    later('n' + n.id, () => saveNode(n));
  } else if (el.dataset.link) {
    const l = S.links.get(el.dataset.link); if (!l) return;
    l.label = el.value;
    later('l' + l.id, () => put('links', l));
  }
});
// Al diari només hi va el resultat final d'una edició (quan surts del camp), no cada lletra
document.addEventListener('focusin', e => {
  if (e.target.matches?.('[data-f], [data-fk], [data-fv], [data-link]') && !('orig' in e.target.dataset)) e.target.dataset.orig = e.target.value;
});
document.addEventListener('change', e => {
  const el = e.target, n = curId && S.nodes.get(curId);
  if (el.dataset.unit && n) { const l = S.links.get(el.dataset.unit); if (l) setUnit(l, el.value).then(() => renderNode(n.id)); return; }
  if (!n || dlg.contains(el) || !('orig' in el.dataset)) return;
  const val = el.value.trim(), old = el.dataset.orig.trim();
  el.dataset.orig = el.value;
  if (val === old) return;
  if (el.dataset.f === 'name') {
    logAct(val ? { type: 'rename', node: n.id, name: val, old: old || n.alias || '' } : { type: 'unname', node: n.id, old });
  } else if (el.dataset.f === 'alias') {
    logAct({ type: 'alias', node: n.id, text: val, old });
  } else if (el.hasAttribute('data-fv')) {
    const f = n.fields[+el.dataset.fi]; if (!f?.k.trim()) return;
    logAct(val ? { type: 'field', node: n.id, k: f.k.trim(), v: val, ...(old ? { old } : {}) }
      : { type: 'field-del', node: n.id, k: f.k.trim(), v: old });
  } else if (el.hasAttribute('data-fk')) {
    const f = n.fields[+el.dataset.fi]; if (!f?.v.trim()) return;
    logAct({ type: 'field', node: n.id, k: val, v: f.v.trim(), ...(old ? { oldK: old } : {}) });
  } else if (el.dataset.link) {
    const l = S.links.get(el.dataset.link); if (!l) return;
    logAct({ type: 'link-label', node: n.id, other: l.a === n.id ? l.b : l.a, text: val, old, link: l.id });
  }
});

/* ---------- Còpies de seguretat ---------- */
function abToB64(buf) {
  const b = new Uint8Array(buf); let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToAb(s) { const bin = atob(s); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b.buffer; }

async function exportAll() {
  flush();
  const blobs = (await getAll('blobs')).filter(b => b.diary === curDiary);
  const data = {
    app: 'gossip', v: 2, exported: new Date().toISOString(), diary: S.diaries.get(curDiary)?.name,
    nodes: [...S.nodes.values()], entries: [...S.entries.values()], links: [...S.links.values()],
    log: [...S.log.values()],
    blobs: blobs.map(b => ({ id: b.id, type: b.type, data: abToB64(b.data) })),
  };
  const slug = norm(S.diaries.get(curDiary)?.name || 'diari').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const file = new File([JSON.stringify(data)], `gossip-${slug}-${toDateInput(now())}.json`, { type: 'application/json' });
  lsSet('lastExport', String(now()));
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Còpia de Gossip' }); return; }
    catch (err) { if (err.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
async function importAll() {
  const f = await pickFile('application/json,.json'); if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch { return toast('Aquest fitxer no és una còpia vàlida'); }
  if (data?.app !== 'gossip') return toast('Aquest fitxer no és una còpia de Gossip');
  const ok = await confirmDlg('Importar la còpia?',
    `${data.nodes.length} fitxes, ${data.entries.length} notes a «${esc(S.diaries.get(curDiary)?.name)}». Es combinen amb les que ja hi ha; si una fitxa ja existeix, es substitueix per la de la còpia.`, 'Importa');
  if (!ok) return;
  for (const b of data.blobs) await put('blobs', { id: b.id, type: b.type, data: b64ToAb(b.data), diary: curDiary });
  for (const k of ['nodes', 'entries', 'links']) for (const x of data[k]) await put(k, { ...x, diary: curDiary });
  const fresh = (arr, map) => arr.filter(x => !map.has(x.id));
  for (const x of data.log || backfillEvents(fresh(data.nodes, S.nodes), fresh(data.entries, S.entries), fresh(data.links, S.links))) await put('log', { ...x, diary: curDiary });
  await loadAll();
  toast('Còpia importada');
  route();
}
// Importa una còpia com a diari nou. Tots els identificadors es renoven perquè no trepitgi el diari original.
async function importAsNew() {
  const f = await pickFile('application/json,.json'); if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch { return toast('Aquest fitxer no és una còpia vàlida'); }
  if (data?.app !== 'gossip' || !Array.isArray(data.nodes)) return toast('Aquest fitxer no és una còpia de Gossip');
  const r = await diaryForm({ name: data.diary || f.name.replace(/\.json$/i, ''), color: COVERS[0] }); if (!r) return;
  const M = new Map(), id = x => x ? (M.has(x) ? M.get(x) : (M.set(x, uid()), M.get(x))) : x;
  data.entries ||= []; data.links ||= []; data.blobs ||= [];
  const log = data.log || backfillEvents(data.nodes, data.entries, data.links);
  for (const n of data.nodes) { n.id = id(n.id); n.photo = id(n.photo); }
  for (const e of data.entries) { e.id = id(e.id); e.node = id(e.node); e.photo = id(e.photo); e.ment?.forEach(m => m.id = id(m.id)); }
  for (const l of data.links) { l.id = id(l.id); l.a = id(l.a); l.b = id(l.b); }
  for (const e of log) for (const k of ['id', 'node', 'other', 'entry', 'link', 'photo']) if (e[k]) e[k] = id(e[k]);
  const d = { id: uid(), name: r.name, color: r.color, owner: myUid || null, ownerEmail: myEmail || '', public: false, editors: [], readers: [], created: now() };
  S.diaries.set(d.id, d); await put('diaries', d);
  for (const b of data.blobs) await put('blobs', { id: id(b.id), type: b.type, data: b64ToAb(b.data), diary: d.id });
  for (const [k, arr] of [['nodes', data.nodes], ['entries', data.entries], ['links', data.links], ['log', log]])
    for (const x of arr) { delete x._ts; await put(k, { ...x, diary: d.id }); }
  toast(`«${r.name}» importat: ${data.nodes.length} fitxes`);
  location.hash = '#/d/' + d.id;
}
/* ---------- Tema ---------- */
const THEMES = { auto: 'Automàtic (com el sistema)', light: 'Clar', dark: 'Fosc' };
const isDark = () => document.documentElement.dataset.theme === 'dark'
  || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
function applyTheme(t) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  $('meta[name="theme-color"]').content = isDark() ? '#020807' : '#e6efe9';
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { applyTheme(lsGet('theme')); if (location.hash === '#/mapa') route(); });
applyTheme(lsGet('theme'));

async function themeMenu() {
  const cur = lsGet('theme') || 'auto';
  const k = await sheet('Tema', Object.entries(THEMES).map(([k, label]) => ({ k, label: (k === cur ? '✓ ' : '　 ') + label })));
  if (!k) return;
  lsSet('theme', k); applyTheme(k);
  if (location.hash === '#/mapa') route();
}

async function mainMenu() {
  if (window.FIREBASE_CONFIG) startCloud(); // es carrega mentre mires el menú: així la finestra de Google s'obre a l'instant
  const last = +lsGet('lastExport');
  const note = `${syncOn() ? 'Tot es desa en aquest dispositiu i al teu núvol de Google.' : 'Les dades només es guarden en aquest dispositiu i navegador. Fes còpies de tant en tant per no perdre-les.'}
    <br>Última còpia: <b>${last ? DF.format(last) : 'mai'}</b>`;
  const k = await sheet('Gossip', [
    { k: 'theme', label: `◐ Tema: ${THEMES[lsGet('theme') || 'auto'].split(' (')[0]}` },
    ...(SR ? [{ k: 'dict', label: `🎙 Idioma del dictat: ${DICT_LANGS[dictLang()]}` }] : []),
    { k: 'impnew', label: '⬇︎ Importa una còpia com a diari nou' },
    ...(syncOn() ? [{ k: 'trash', label: '♻ Recupera un diari eliminat' }] : []),
    { k: 'about', label: `ⓘ Quant a Gossip · v${VERSION}` },
    { k: 'reset', label: '⚠ Reset: esborra totes les dades', danger: true }], note);
  if (k === 'about') aboutMenu();
  if (k === 'cloud') cloudMenu();
  if (k === 'exp') exportAll();
  if (k === 'imp') importAll();
  if (k === 'theme') themeMenu();
  if (k === 'reset') resetAll();
  if (k === 'trash') trashMenu();
  if (k === 'impnew') importAsNew();
  if (k === 'dict') {
    const l = await sheet('Idioma del dictat', Object.entries(DICT_LANGS).map(([k, label]) => ({ k, label: (k === dictLang() ? '✓ ' : '　 ') + label })));
    if (l) { lsSet('dictLang', l); toast(`Dictat en ${DICT_LANGS[l].toLowerCase()}`); }
  }
}
// Diaris que has eliminat: el contingut encara és al núvol i es poden tornar a posar
async function trashMenu() {
  const m = await startCloud(); if (!m) return;
  toast('Buscant diaris eliminats…');
  let list;
  try { list = await m.deletedDiaries(); } catch (e) { return toast('No s\'ha pogut consultar el núvol'); }
  if (!list.length) return toast('No hi ha cap diari eliminat per recuperar');
  const k = await sheet('Diaris eliminats', list.map(x => ({ k: x.id,
    label: `${x.name || 'Diari eliminat'} · ${x.count} ${x.count === 1 ? 'fitxa' : 'fitxes'} (${x.names.join(', ')}${x.count > x.names.length ? '…' : ''}) · ${DF.format(x.ts)}` })),
    'Tria quin vols recuperar. Tornarà amb totes les fitxes, notes i relacions; els convidats que tenia s\'hauran de tornar a convidar.');
  const x = list.find(y => y.id === k); if (!x) return;
  const r = await diaryForm({ name: x.name || x.names[0] || 'Diari recuperat', color: COVERS[0] }); if (!r) return;
  await m.restoreDiary(x.id, r.name, r.color);
  toast(`«${r.name}» recuperat`);
  location.hash = '#/d/' + x.id;
}

// Esborra totes les fitxes, notes, fotos, relacions i el diari d'aquest dispositiu (amb doble confirmació)
async function resetAll() {
  const k = await sheet('Esborrar totes les dades?',
    [{ k: 'exp', label: '⬆︎ Primer fes una còpia de seguretat' }, { k: 'ok', label: 'Continua i esborra-ho tot', danger: true }],
    `S'esborraran tots els diaris d'aquest dispositiu (${S.diaries.size}) amb totes les fitxes, notes, fotos i relacions${syncOn() ? '. Els teus diaris també s\'esborraran del núvol' : ''}. No es pot desfer.`);
  if (k === 'exp') return exportAll();
  if (k !== 'ok') return;
  const r = await form('Confirma el reset', [{ name: 'w', label: 'Escriu ESBORRA per confirmar' }]);
  if (!r) return;
  if (r.w.trim().toUpperCase() !== 'ESBORRA') return toast('No s\'ha esborrat res');
  // amb el núvol actiu, cada element esborrat s'hi marca com a esborrat (així es propaga als altres dispositius)
  const own = [...S.diaries.values()].filter(d => roleOf(d) === 'own').map(d => d.id);
  for (const st of ['nodes', 'entries', 'links', 'blobs', 'log', 'diaries']) await tx(st, 'readwrite', o => o.clear());
  if (syncOn()) for (const id of own) enqueue('diaries', id, id); // al núvol, els meus diaris queden esborrats
  curDiary = null; lsSet('curDiary', '');
  for (const m of Object.values(S)) m.clear();
  pos.clear(); G.shown.clear(); G.open.clear(); G.sel = null; qActor = null;
  try { localStorage.removeItem('lastNode'); } catch {}
  toast('Totes les dades esborrades');
  if (location.hash === '#/' || !location.hash) route(); else location.hash = '#/';
}

/* ---------- Núvol (Firebase) ---------- */
let cloud = null, cloudLoading = null;
function startCloud() {
  if (!window.FIREBASE_CONFIG) return Promise.resolve(null);
  return cloudLoading ||= import('./sync.js').then(async m => {
    await m.init({
      config: window.FIREBASE_CONFIG, S, getAll, getOne, rawPut, rawDel, toast,
      queue: syncQueue, enqueue, dequeue, queued: (s, id) => (s + '|' + id) in syncQueue(),
      forgetBlob: id => { const u = urlCache.get(id); if (u) URL.revokeObjectURL(u); urlCache.delete(id); },
      changed: onRemoteChange, cur: () => curDiary, canEdit, followed, hidden: id => hiddenDiaries().includes(id),
      dropDiaryLocal, claim: claimDiaries, deletedName: id => JSON.parse(lsGet('deletedNames') || '{}')[id],
    });
    cloud = m;
    m.onState(drawCloudDot);
    return m;
  }).catch(e => { cloudLoading = null; console.warn('Núvol no disponible', e); toast('No s\'ha pogut connectar amb el núvol'); return null; });
}
// En iniciar sessió: qui sóc, i els diaris locals sense propietari passen a ser meus (i es pugen amb tot el contingut)
async function claimDiaries(uidv, email) {
  myUid = uidv; myEmail = email; lsSet('syncUid', uidv); lsSet('meUid', uidv); lsSet('syncEmail', email);
  for (const d of [...S.diaries.values()]) {
    if (d.owner) continue;
    d.owner = uidv; d.ownerEmail = email;
    await put('diaries', d);
    for (const st of ['nodes', 'entries', 'links', 'log', 'blobs'])
      for (const x of await getAll(st)) if (x.diary === d.id) enqueue(st, x.id, d.id);
  }  onRemoteChange();
}
// Canvis arribats d'un altre dispositiu: es redibuixa sense molestar si estàs escrivint
let remoteT = 0;
function onRemoteChange() {
  clearTimeout(remoteT);
  remoteT = setTimeout(() => {
    const a = document.activeElement;
    if (dlg.open || (a && /INPUT|TEXTAREA/.test(a.tagName) && !onDiaryHome())) return onRemoteChange();
    if (lastRoute === '/') renderDiaries();
    else if (onDiaryHome()) { if (S.diaries.has(curDiary)) { drawDiary(); drawDiaryHead(); } else location.hash = '#/'; }
    else if (curId) S.nodes.has(curId) ? renderNode(curId) : (location.hash = diaryHash());
  }, 400);
}
// Punt d'estat a la capçalera: verd = sincronitzat, parpelleja = pujant, vermell = error
// Botó del compte a la capçalera: «G» per iniciar sessió; amb sessió, la inicial i un punt d'estat del núvol
const GLOGO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.5 12.3c0-.8-.1-1.5-.2-2.2H12v4.2h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2.1-1.9 3.2-4.8 3.2-8z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.7c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.8A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.8 14.2a6.6 6.6 0 0 1 0-4.3V7.1H2.1a11 11 0 0 0 0 9.9z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.6l3.2-3.2A11 11 0 0 0 2.1 7.1l3.7 2.8C6.7 7.3 9.1 5.4 12 5.4z"/></svg>';
function cloudBtn() {
  if (!window.FIREBASE_CONFIG) return '';
  return `<button class="icon-btn cbtn" id="cbtn" data-act="cloud"></button>`;
}
function drawCloudDot() {
  const el = $('#cbtn'); if (!el) return;
  const st = cloud?.state, n = cloud?.pending() || 0;
  if (!syncOn()) {
    el.innerHTML = GLOGO; el.className = 'icon-btn cbtn out';
    el.title = 'Inicia sessió amb Google'; el.setAttribute('aria-label', el.title);
    return;
  }
  const who = st?.user?.name || st?.user?.email || myEmail || '?';
  el.innerHTML = `<span class="cav">${esc(who.trim()[0].toUpperCase())}</span><i class="cdot${st?.error ? ' err' : n || !st?.ready ? ' busy' : ''}"></i>`;
  el.className = 'icon-btn cbtn in';
  el.title = (st?.error ? 'Error del núvol: ' + st.error : n ? `${n} canvis per pujar` : 'Tot desat al núvol') + (st?.user?.email ? ` · ${st.user.email}` : '');
  el.setAttribute('aria-label', 'Compte: ' + el.title);
}
async function cloudMenu() {
  if (!syncOn()) {
    const m = await startCloud(); if (!m) return;
    try { await m.signIn(); } catch (e) { return toast('No s\'ha pogut iniciar la sessió: ' + (e.code || e.message)); }
    if (m.state.user) toast('Sessió iniciada. Desant-ho tot al núvol…');
    return;
  }
  const m = await startCloud(); if (!m) return;
  const st = m.state, n = m.pending();
  const k = await sheet('Núvol', [{ k: 'sync', label: '↻ Sincronitza ara' }, { k: 'out', label: 'Tanca la sessió', danger: true }],
    `Sessió: <b>${esc(st.user?.email || '…')}</b><br>Tot el que fas es desa automàticament al teu Firebase i arriba als altres dispositius on hagis iniciat la sessió.
     <br><br>${st.error ? `<span class="pwarn">Error: ${esc(st.error)}</span>` : n ? `${n} canvis pendents de pujar.` : 'Tot està desat al núvol.'}`);
  if (k === 'sync') { m.flush(); toast('Sincronitzant…'); }
  if (k === 'out') {
    if (!(await confirmDlg('Tancar la sessió?', `Les dades es queden en aquest dispositiu, però els canvis nous ja no es desaran al núvol.${n ? ` <b>Hi ha ${n} canvis que encara no s'han pujat i es perdran del núvol.</b>` : ''}`, 'Tanca la sessió'))) return;
    await m.signOut(); drawCloudDot(); toast('Sessió tancada');
  }
}

/* ---------- Diaris ---------- */
const COVERS = ['#6dffd6', '#ffb547', '#ff6b8b', '#7aa8ff', '#c08bff', '#9be36d', '#ff8a4c', '#d9d9d9'];
const followed = () => { try { return JSON.parse(lsGet('followed') || '[]'); } catch { return []; } };
const hiddenDiaries = () => { try { return JSON.parse(lsGet('hiddenDiaries') || '[]'); } catch { return []; } };
function drawDiaryHead() {
  const d = S.diaries.get(curDiary), el = $('#dtitle'); if (!el || !d) return;
  el.textContent = d.name; el.style.setProperty('--cv', d.color);
  document.title = d.name + ' · Gossip';
}
function diaryBadge(d) {
  const r = roleOf(d), n = (d.editors?.length || 0) + (d.readers?.length || 0);
  if (r !== 'own') return `De ${esc(d.ownerEmail || '?')} · ${r === 'edit' ? 'pots editar' : 'només lectura'}`;
  return [d.public && 'públic', n && `compartit amb ${n}`, !syncOn() && 'només en aquest dispositiu'].filter(Boolean).join(' · ') || 'privat';
}
async function renderDiaries() {
  curId = null; document.title = 'Gossip';
  const all = [...S.diaries.values()].sort((a, b) => (a.created || 0) - (b.created || 0));
  const mine = all.filter(d => roleOf(d) === 'own'), shared = all.filter(d => roleOf(d) !== 'own');
  const book = d => `<a class="book" href="#/d/${d.id}" style="--cv:${esc(d.color || COVERS[0])}">
      <span class="bspine"></span><b>${esc(d.name)}</b><small class="bcount" data-d="${d.id}">&nbsp;</small>
      <small class="bmeta">${diaryBadge(d)}</small>${roleOf(d) !== 'own' && !lsGet('seen:' + d.id) ? '<i class="bnew">Nou</i>' : ''}</a>`;
  app.innerHTML = `<header class="bar home"><div class="brow"><h1>Gossip</h1><div class="sp"></div>
        ${cloudBtn()}
        <button class="icon-btn" data-act="theme" title="Canvia clar / fosc" aria-label="Canvia clar / fosc">${isDark() ? ICON.sun : ICON.moon}</button>
        <button class="icon-btn" data-act="menu" aria-label="Menú">${ICON.more}</button></div></header>
    <main class="shelf">
      ${all.length ? '' : `<div class="empty"><b>Encara no tens cap diari</b>Crea'n un per començar a apuntar gent i llocs.
        Cada diari té les seves pròpies fitxes i el pots compartir.</div>`}
      <h3 class="shelf-h">Els meus diaris</h3>
      <div class="books">${mine.map(book).join('')}<button class="book new" data-act="new-diary"><span>＋</span><b>Nou diari</b></button></div>
      ${shared.length ? `<h3 class="shelf-h">Compartits amb tu</h3><div class="books">${shared.map(book).join('')}</div>` : ''}
      ${window.FIREBASE_CONFIG && !syncOn() ? `<p class="muted shelf-tip">Per compartir diaris o veure els que t'han compartit,
        <button class="btn link" data-act="cloud">inicia sessió amb Google</button>.</p>` : ''}
    </main>
    <footer class="foot"><button data-act="about">Gossip v${VERSION}</button></footer>`;
  drawCloudDot();
  // quantes fitxes té cada diari
  const count = new Map();
  for (const n of await getAll('nodes')) count.set(n.diary, (count.get(n.diary) || 0) + 1);
  $$('.bcount').forEach(el => { const c = count.get(el.dataset.d) || 0; el.textContent = c ? `${c} ${c === 1 ? 'fitxa' : 'fitxes'}` : 'buit'; });
}
async function diaryForm(d) {
  resetDlg();
  let color = d?.color || COVERS[Math.floor(Math.random() * COVERS.length)];
  dlg.innerHTML = `<form class="dform" method="dialog"><h3>${d ? 'Diari' : 'Nou diari'}</h3>
    <label>Nom<input name="name" required maxlength="60" value="${esc(d?.name || '')}" placeholder="El bar, la feina, el veïnat…"></label>
    <label>Color de la coberta</label>
    <div class="swatches">${COVERS.map(c => `<button type="button" class="sw${c === color ? ' on' : ''}" data-c="${c}" style="--cv:${c}" aria-label="Color ${c}"></button>`).join('')}</div>
    <div class="actions"><button class="btn primary" value="ok">${d ? 'Desa' : 'Crea'}</button><button class="btn ghost" value="" formnovalidate>Cancel·la</button></div></form>`;
  dlg.onclick = e => {
    const b = e.target.closest('.sw'); if (!b) return;
    color = b.dataset.c; $$('.sw', dlg).forEach(x => x.classList.toggle('on', x === b));
  };
  dlg.showModal(); setTimeout(() => $('input', dlg).focus(), 50);
  const ok = await new Promise(r => { dlg.onclose = () => r(dlg.returnValue === 'ok'); });
  const name = $('input', dlg)?.value.trim();
  if (!ok || !name) return null;
  return { name, color };
}
async function newDiary() {
  const r = await diaryForm(null); if (!r) return;
  const d = { id: uid(), name: r.name, color: r.color, owner: myUid || null, ownerEmail: myEmail || '', public: false,
    editors: [], readers: [], created: now() };
  S.diaries.set(d.id, d); await put('diaries', d);
  location.hash = '#/d/' + d.id;
}
async function diaryMenu() {
  const d = S.diaries.get(curDiary); if (!d) return;
  const r = roleOf(d), cloudOk = !!window.FIREBASE_CONFIG;
  const opts = r === 'own' ? [
    { k: 'edit', label: '✎ Nom i color' },
    ...(cloudOk ? [{ k: 'share', label: `👥 Comparteix${(d.editors.length + d.readers.length) ? ` (${d.editors.length + d.readers.length})` : ''}` },
      { k: 'public', label: d.public ? '🌐 Públic: sí · fes-lo privat' : '🔒 Privat · fes-lo públic' },
      ...(d.public ? [{ k: 'link', label: '🔗 Comparteix l\'enllaç' }] : [])] : []),
    { k: 'exp', label: '⬆︎ Exporta una còpia del diari' },
    { k: 'imp', label: '⬇︎ Importa una còpia en aquest diari' },
    { k: 'del', label: 'Elimina el diari', danger: true },
  ] : [
    { k: 'exp', label: '⬆︎ Exporta una còpia del diari' },
    ...(r === 'edit' ? [{ k: 'imp', label: '⬇︎ Importa una còpia en aquest diari' }] : []),
    { k: 'leave', label: 'Treu-lo de la meva llista', danger: true },
  ];
  const k = await sheet(d.name, opts, diaryBadge(d));
  if (k === 'edit') { const x = await diaryForm(d); if (x) { Object.assign(d, x); await put('diaries', d); drawDiaryHead(); } }
  if (k === 'share') shareDialog(d);
  if (k === 'public') {
    if (!(await needCloud())) return;
    d.public = !d.public; await put('diaries', d);
    toast(d.public ? 'Ara qualsevol amb l\'enllaç (i sessió de Google) el pot llegir' : 'Ara és privat');
    if (d.public) shareLink(d);
  }
  if (k === 'link') shareLink(d);
  if (k === 'exp') exportAll();
  if (k === 'imp') importAll();
  if (k === 'del') deleteDiary(d);
  if (k === 'leave') leaveDiary(d);
}
async function needCloud() {
  if (syncOn() && cloud?.state.user) return true;
  toast('Primer inicia sessió amb Google');
  await cloudMenu();
  return false;
}
async function shareLink(d) {
  const url = location.origin + location.pathname + '#/d/' + d.id;
  if (navigator.share) { try { await navigator.share({ title: d.name, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); toast('Enllaç copiat'); } catch { prompt('Enllaç del diari', url); }
}
async function shareDialog(d) {
  if (!(await needCloud())) return;
  const people = [...d.editors.map(e => ({ e, r: 'edit' })), ...d.readers.map(e => ({ e, r: 'read' }))];
  const draw = () => `<div class="dform share"><div class="row"><h3 class="grow">Comparteix «${esc(d.name)}»</h3>
      <button class="icon-btn sm" data-k="close" aria-label="Tanca">✕</button></div>
    <p class="muted">Les persones convidades el veuran a «Compartits amb tu» quan iniciïn sessió a Gossip amb aquest correu de Google.</p>
    <div class="plist">${people.length ? people.map((p, i) => `<div class="prow"><span class="grow ell">${esc(p.e)}</span>
        <select data-i="${i}"><option value="edit"${p.r === 'edit' ? ' selected' : ''}>Pot editar</option><option value="read"${p.r === 'read' ? ' selected' : ''}>Només llegir</option></select>
        <button class="icon-btn sm" data-rm="${i}" aria-label="Treu">✕</button></div>`).join('') : '<p class="muted">Encara no l\'has compartit amb ningú.</p>'}</div>
    <form class="prow add" id="shf"><input type="email" required placeholder="correu@gmail.com" autocomplete="off">
      <select><option value="edit">Pot editar</option><option value="read">Només llegir</option></select>
      <button class="btn primary">Convida</button></form></div>`;
  resetDlg();
  const save = async () => {
    d.editors = people.filter(p => p.r === 'edit').map(p => p.e);
    d.readers = people.filter(p => p.r === 'read').map(p => p.e);
    await put('diaries', d);
  };
  const paint = () => {
    dlg.innerHTML = draw();
    $('#shf', dlg).onsubmit = async e => {
      e.preventDefault();
      const em = $('#shf input', dlg).value.trim().toLowerCase(), r = $('#shf select', dlg).value;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return toast('Aquest correu no sembla vàlid');
      if (em === myEmail) return toast('Aquest ets tu');
      const ex = people.find(p => p.e === em);
      if (ex) ex.r = r; else people.push({ e: em, r });
      await save(); paint(); toast('Convidat: ' + em);
    };
  };
  dlg.onclick = async e => {
    if (e.target === dlg || e.target.closest('[data-k="close"]')) return dlg.close();
    const rm = e.target.closest('[data-rm]');
    if (rm) { people.splice(+rm.dataset.rm, 1); await save(); paint(); }
  };
  dlg.onchange = async e => {
    const sel = e.target.closest('select[data-i]'); if (!sel) return;
    people[+sel.dataset.i].r = sel.value; await save();
  };
  paint(); dlg.showModal();
}
// Esborra del dispositiu un diari i tot el seu contingut (sense tocar el núvol)
async function dropDiaryLocal(id) {
  for (const st of ['nodes', 'entries', 'links', 'log', 'blobs'])
    for (const x of await getAll(st)) if (x.diary === id) await rawDel(st, x.id);
  await rawDel('diaries', id);
  S.diaries.delete(id);
  if (curDiary === id) { await openDiary(null); if (location.hash !== '#/') location.hash = '#/'; }
}
async function deleteDiary(d) {
  const shared = d.editors.length + d.readers.length;
  if (!(await confirmDlg(`Eliminar «${d.name}»?`, `S'esborraran totes les seves fitxes, notes, fotos i relacions${syncOn() ? ', també del núvol' : ''}${shared ? `, i les ${shared} persones convidades ja no el veuran` : ''}. No es pot desfer.`))) return;
  const dn = JSON.parse(lsGet('deletedNames') || '{}'); dn[d.id] = d.name; lsSet('deletedNames', JSON.stringify(dn));
  await dropDiaryLocal(d.id);
  enqueue('diaries', d.id, d.id); // al núvol queda marcat com a esborrat (amb el nom, per si es vol recuperar)
  toast('Diari eliminat');
  location.hash = '#/';
}
async function leaveDiary(d) {
  if (!(await confirmDlg(`Treure «${d.name}» de la llista?`, 'Deixaràs de veure\'l en aquest dispositiu. Si te\'l tornen a compartir, tornarà a sortir.', 'Treu-lo'))) return;
  lsSet('hiddenDiaries', JSON.stringify([...hiddenDiaries(), d.id]));
  lsSet('followed', JSON.stringify(followed().filter(x => x !== d.id)));
  await dropDiaryLocal(d.id);
  location.hash = '#/';
}
// Enllaç a un diari que no tenim (públic o compartit): el busquem al núvol
async function renderMissingDiary(id) {
  app.innerHTML = `<header class="bar"><a class="icon-btn" href="#/" aria-label="Tots els diaris">${ICON.back}</a><h2 class="grow">Diari</h2></header>
    <main><div class="empty" id="miss"><b>Obrint el diari…</b></div></main>`;
  const box = $('#miss');
  if (!window.FIREBASE_CONFIG) { box.innerHTML = '<b>Aquest diari no és en aquest dispositiu</b>'; return; }
  if (!syncOn()) {
    box.innerHTML = `<b>Inicia sessió per veure aquest diari</b>Els diaris compartits i públics només es poden obrir amb un compte de Google.
      <br><br><button class="btn primary" data-act="cloud">Inicia sessió amb Google</button>`;
    return;
  }
  const m = await startCloud();
  try {
    lsSet('hiddenDiaries', JSON.stringify(hiddenDiaries().filter(x => x !== id)));
    await m.follow(id);
    if (!followed().includes(id)) lsSet('followed', JSON.stringify([...followed(), id]));
    route();
  } catch (e) {
    box.innerHTML = e.code === 'permission-denied' ? `<b>No tens accés a aquest diari</b>Demana a qui te l'ha passat que te'l comparteixi amb el teu correu (${esc(myEmail)}) o que el faci públic.`
      : `<b>No s'ha trobat el diari</b>Potser l'han eliminat.`;
  }
}

/* ---------- Mapa de relacions ---------- */
const pos = new Map();
let graphStop = null;

/* Mapa per exploració: comença buit; tries un node i surt amb les seves relacions directes.
   Un toc → selecciona i centra el node. Doble toc → obre la fitxa. «Expandeix» (barra de baix) → hi afegeix les seves relacions.
   L'estat es manté mentre l'app és oberta, per tornar-hi després de mirar una fitxa. */
const G = { shown: new Set(), open: new Set(), sel: null };
const neighbors = id => linksOf(id).map(x => x.other.id);
// Tipus de relació, per agrupar el mapa en sectors (es dedueix de l'etiqueta)
const REL = {
  fam: { label: 'Família i amor', re: /casa[dt]|matrimoni|marit|esposa|dona d|fill|filla|pare|mare|germ[àa]|bessons|cos[íi]|nebo[td]|padr[íi]|padrina|avi\b|[àa]via|net[a]?\b|n[ée]t\b|cunya|sogr|tiet|tia\b|oncle|madrastr|padrastr|parella|prome[sz]|nòvi|novi|nuvi|estim|enamor|amant|famíl|família/i },
  enemy: { label: 'Enemics', re: /enemi|rival|tra[ïi]|denunci|mata|mort|assassin|enverin|segrest|empreson|castig|apunyal|xantatj|arru[ïi]n|enfronta|odi|venjan|veng|ataca|amena/i },
  ally: { label: 'Amics i aliats', re: /amic|amig|alia|mestre|mentor|protect|ajud|salva|confia|fidel|company|col·leg|col.leg|soci|deu favors|majordom|criat|valet|servent|esclau|metge|professor|alumne|seguidor|cap\b|membre|rescat|ve[ïi]|conei|padrí de casament|equip/i },
  other: { label: 'Altres' },
  place: { label: 'Llocs i grups' },
};
const REL_ORDER = ['fam', 'ally', 'other', 'enemy', 'place'];
// Com s'agrupa la gent d'un lloc: per la primera d'aquestes dades que tinguin almenys dues persones
const GROUP_BY = ['Departament', 'Equip', 'Àrea', 'Secció', 'Càrrec', 'Professió', 'Paper'];
const subgroupOf = (p, k) => p.fields.find(f => norm(f.k.trim()) === norm(k))?.v.trim() || '';
function subgroupKey(people) {
  for (const k of GROUP_BY) if (people.filter(p => subgroupOf(p, k)).length >= 2) return k;
  return null;
}
function relCat(label, other) {
  if (other && other.kind === 'group') return 'place';
  // mana la paraula clau que surt primer («el va empresonar per salvar el pare» → enemic)
  const t = label || '';
  let best = 'other', at = Infinity;
  for (const k of ['fam', 'enemy', 'ally']) { const m = REL[k].re.exec(t); if (m && m.index < at) { at = m.index; best = k; } }
  return best;
}
function graphStart(id) {
  G.shown = new Set([id, ...neighbors(id)]); G.open = new Set([id]); G.sel = id;
}

function renderGraph(startId) {
  curId = null;
  for (const id of [...G.shown]) if (!S.nodes.has(id)) { G.shown.delete(id); G.open.delete(id); }
  if (startId && S.nodes.has(startId)) { graphStart(startId); history.replaceState(null, '', '#/mapa'); lastRoute = '/mapa'; }
  app.innerHTML = `<header class="bar"><button class="icon-btn" data-act="back" aria-label="Enrere">${ICON.back}</button>
      <h2 class="grow">Mapa</h2>
      <button class="icon-btn" data-g="out" aria-label="Allunya">−</button>
      <button class="icon-btn" data-g="in" aria-label="Apropa">＋</button>
      <button class="icon-btn" data-g="fit" aria-label="Encaixa">${ICON.fit}</button></header>
    <canvas id="cv"></canvas>
    <div class="gsearch" id="gs"><input id="gq" type="search" placeholder="Busca una persona o un lloc…" autocomplete="off"><div id="gl" class="gdrop" hidden></div></div>
    <div class="gsel" id="gsel" hidden></div>`;
  const cv = $('#cv'), ctx = cv.getContext('2d'), bar = $('.bar'), gs = $('#gs'), gq = $('#gq'), gl = $('#gl'), gsel = $('#gsel');
  const cs = getComputedStyle(document.documentElement);
  const C = Object.fromEntries(['fg', 'muted', 'line', 'acc', 'acc-soft', 'card', 'bg'].map(k => [k, cs.getPropertyValue('--' + k).trim()]));

  const objs = new Map(); // id → objecte de simulació (es reutilitza en afegir nodes)
  let N = [], E = [];
  function obj(n, near) {
    let o = objs.get(n.id);
    if (o) return o;
    const p = pos.get(n.id);
    o = { n, x: near ? near.x : p?.x ?? 0, y: near ? near.y : p?.y ?? 0,
      vx: 0, vy: 0, r: isP(n) ? 20 : 26, r0: isP(n) ? 20 : 26, img: null, fixed: false, label: nameOf(n) };
    if (n.photo) blobURL(n.photo).then(u => { if (!u) return; const im = new Image(); im.onload = () => { o.img = im; draw(); }; im.src = u; });
    objs.set(n.id, o);
    return o;
  }
  function rebuild(near) {
    // els nodes nous apareixen al voltant del que s'ha expandit (sense posició guardada: no sortirien d'on eren)
    for (const id of G.shown) if (near && !objs.has(id)) pos.delete(id);
    N = [...G.shown].map(id => obj(S.nodes.get(id), near));
    const idx = new Map(N.map(o => [o.n.id, o]));
    E = [...S.links.values()].map(l => ({ a: idx.get(l.a), b: idx.get(l.b), label: l.label })).filter(e => e.a && e.b);
    for (const o of N) o.hidden = neighbors(o.n.id).filter(id => !G.shown.has(id)).length;
  }

  let W = 0, H = 0, dpr = 1, dead = false, drag = null, pinch = null, moved = false, lastTap = null;
  const view = { x: 0, y: 0, k: 1 };
  const ptrs = new Map();

  // Disposició en sectors: el node triat al mig; els veïns en cercle, agrupats per tipus de relació.
  // Les posicions es calculen (no hi ha simulació), així que res no se superposa.
  let sectors = [];
  const SLOT = 62; // espai de cada veí al cercle: hi cap un lloc (quadrat de 52) amb marge
  function layout() {
    sectors = [];
    const c = objs.get(G.sel) || N[0]; if (!c) return;
    c.tx = 0; c.ty = 0; c.ang = null; c.cat = null; c.rel = '';
    const groups = Object.fromEntries(REL_ORDER.map(k => [k, []]));
    for (const { link, other } of linksOf(c.n.id)) {
      const o = objs.get(other.id); if (!o) continue;
      o.cat = relCat(link.label, other); o.rel = link.label || '';
      groups[o.cat].push(o);
    }
    const used = REL_ORDER.filter(k => groups[k].length);
    if (!used.length) return;
    // si el del mig és un lloc, la gent s'agrupa per departament / equip (amb un buit i el nom de cada grup)
    const key = !isP(c.n) && subgroupKey(used.flatMap(k => groups[k]).filter(o => isP(o.n)).map(o => o.n));
    const sg = o => key && isP(o.n) ? subgroupOf(o.n, key) : null;
    const seq = [], secs = [], subs = [];
    for (const k of used) {
      if (seq.length) seq.push(null); // un buit entre sectors
      const a0 = seq.length;
      const list = groups[k].sort((a, b) => (sg(a) || '\uffff').localeCompare(sg(b) || '\uffff', 'ca') || a.label.localeCompare(b.label));
      let cur, s0;
      for (const o of list) {
        const g = sg(o);
        if (g !== null && norm(g) !== norm(cur ?? '\u0000')) {
          if (cur != null) { if (cur) subs.push({ t: cur, a: s0, b: seq.length - 1 }); seq.push(null); }
          cur = g; s0 = seq.length;
        }
        seq.push(o);
      }
      if (cur) subs.push({ t: cur, a: s0, b: seq.length - 1 });
      secs.push({ k, a: a0, b: seq.length - 1 });
    }
    const slots = seq.length + (used.length > 1 ? 1 : 0);
    const R = Math.max(150, slots * SLOT / (2 * Math.PI));
    const angle = i => i / slots * Math.PI * 2 - Math.PI / 2;
    seq.forEach((o, i) => { if (!o) return; o.ang = angle(i); o.tx = Math.cos(o.ang) * R; o.ty = Math.sin(o.ang) * R; });
    if (used.length > 1) for (const x of secs) sectors.push({ k: x.k, ang: angle((x.a + x.b) / 2), r: R * (subs.length ? 0.42 : 0.66) });
    for (const x of subs) sectors.push({ t: x.t, ang: angle((x.a + x.b) / 2), r: R * 0.74 });
    c.R = R;
  }
  // Mou els nodes (i la vista) fins a la disposició nova
  let animRaf = 0;
  function animate(ms = 450) {
    cancelAnimationFrame(animRaf);
    const from = N.map(o => ({ o, x: o.x, y: o.y }));
    const v0 = { ...view }, v1 = fitView(true), t0 = performance.now();
    const step = t => {
      const p = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - p, 3);
      for (const f of from) { f.o.x = f.x + (f.o.tx - f.x) * e; f.o.y = f.y + (f.o.ty - f.y) * e; }
      view.x = v0.x + (v1.x - v0.x) * e; view.y = v0.y + (v1.y - v0.y) * e; view.k = v0.k + (v1.k - v0.k) * e;
      draw();
      if (p < 1 && !dead) animRaf = requestAnimationFrame(step); else savePos();
    };
    animRaf = requestAnimationFrame(step);
  }
  function snap() { for (const o of N) { o.x = o.tx ?? o.x; o.y = o.ty ?? o.y; } }
  function savePos() { N.forEach(o => pos.set(o.n.id, { x: o.x, y: o.y })); }
  const CATC = { fam: '#e0567a', enemy: '#e08a2b', ally: C.acc, other: C.muted, place: C.muted };
  const catColor = k => CATC[k] || C.muted;
  function shape(o, grow = 0) {
    ctx.beginPath();
    const r = o.r + grow;
    if (isP(o.n)) ctx.arc(o.x, o.y, r, 0, Math.PI * 2);
    else if (ctx.roundRect) ctx.roundRect(o.x - r, o.y - r, r * 2, r * 2, 6);
    else ctx.rect(o.x - r, o.y - r, r * 2, r * 2);
  }
  function draw() {
    if (!W) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);
    const sel = G.sel && objs.get(G.sel);
    // mida mínima dels nodes en pantalla (sense que es toquin entre veïns)
    const rmin = Math.min(11, SLOT * view.k * 0.42) / view.k;
    for (const o of N) o.r = Math.max(o.r0, o === sel ? 16 / view.k : rmin);
    // relacions entre veïns: molt suaus, per no tapar res
    ctx.lineWidth = 1; ctx.strokeStyle = C.line; ctx.globalAlpha = 0.35;
    for (const e of E) if (e.a !== sel && e.b !== sel) { ctx.beginPath(); ctx.moveTo(e.a.x, e.a.y); ctx.lineTo(e.b.x, e.b.y); ctx.stroke(); }
    ctx.globalAlpha = 1;
    for (const e of E) {
      if (e.a !== sel && e.b !== sel) continue;
      const o = e.a === sel ? e.b : e.a;
      ctx.lineWidth = 1.4; ctx.strokeStyle = catColor(o.cat);
      ctx.beginPath(); ctx.moveTo(e.a.x, e.a.y); ctx.lineTo(e.b.x, e.b.y); ctx.stroke();
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // nom de cada sector
    const px = n => n / view.k; // mida de lletra fixa en pantalla
    {
      ctx.font = `${px(10)}px "Share Tech Mono", ui-monospace, monospace`;
      for (const sc of sectors) {
        const x = Math.cos(sc.ang) * sc.r, y = Math.sin(sc.ang) * sc.r, t = (sc.t || REL[sc.k].label).toUpperCase();
        ctx.lineWidth = px(4); ctx.strokeStyle = C.bg; ctx.strokeText(t, x, y);
        ctx.fillStyle = sc.t ? C.fg : catColor(sc.k); ctx.fillText(t, x, y);
      }
    }
    for (const o of N) {
      ctx.save(); shape(o); ctx.fillStyle = C['acc-soft']; ctx.fill();
      if (o.img) {
        ctx.clip();
        // persones: omplen el cercle; llocs: foto sencera dins el quadrat
        const s = (isP(o.n) ? Math.max : Math.min)(o.r * 2 / o.img.width, o.r * 2 / o.img.height);
        ctx.drawImage(o.img, o.x - o.img.width * s / 2, o.y - o.img.height * s / 2, o.img.width * s, o.img.height * s);
      } else if (isP(o.n)) {
        const t = o.n.name?.trim();
        ctx.fillStyle = C.fg; ctx.font = '400 14px "Share Tech Mono", ui-monospace, monospace';
        ctx.fillText(t ? t.split(/\s+/).map(w => [...w][0]).slice(0, 2).join('').toUpperCase() : '?', o.x, o.y + 1);
      } else {
        ctx.font = '22px system-ui, sans-serif'; ctx.fillStyle = C.fg;
        ctx.fillText(o.n.emoji || '📍', o.x, o.y + 2);
      }
      ctx.restore();
      // vora: plena si ja està expandit, discontínua si encara té relacions per mostrar
      shape(o); ctx.lineWidth = G.open.has(o.n.id) ? 2 : 1.2; ctx.strokeStyle = G.open.has(o.n.id) ? C.acc : C.muted;
      ctx.setLineDash(o.hidden ? [4, 3] : []); ctx.stroke(); ctx.setLineDash([]);
      if (o === sel) { shape(o, 5); ctx.lineWidth = 1.5; ctx.strokeStyle = C.acc; ctx.stroke(); }
      if (o.hidden) {
        const bx = o.x + o.r * .8, by = o.y - o.r * .8, t = '+' + o.hidden;
        ctx.font = '11px "Share Tech Mono", ui-monospace, monospace';
        const w = Math.max(18, ctx.measureText(t).width + 8);
        ctx.fillStyle = C.acc; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(bx - w / 2, by - 8, w, 16, 3) : ctx.rect(bx - w / 2, by - 8, w, 16); ctx.fill();
        ctx.fillStyle = C.bg; ctx.fillText(t, bx, by + 1);
      }
      {
        const mc = o === sel ? 26 : maxChars(), txt = o.label.length > mc ? o.label.slice(0, mc - 1) + '…' : o.label;
        const gap = SLOT * view.k; // espai en pantalla entre dos veïns
        if (o === sel && sectors.length) { /* el nom ja surt a la barra de baix */ }
        else if (o.ang == null || o === sel) {
          ctx.font = `${px(13)}px "Share Tech Mono", ui-monospace, monospace`;
          ctx.lineWidth = px(3); ctx.strokeStyle = C.bg; ctx.strokeText(txt, o.x, o.y + o.r + px(12));
          ctx.fillStyle = o === sel ? C.acc : C.fg; ctx.fillText(txt, o.x, o.y + o.r + px(12));
        } else if (gap >= 9) {
          // nom en la direcció del radi, cap enfora; a l'esquerra es gira perquè no quedi cap per avall
          const left = Math.cos(o.ang) < -1e-6;
          ctx.save(); ctx.translate(o.x, o.y); ctx.rotate(left ? o.ang + Math.PI : o.ang);
          ctx.textAlign = left ? 'right' : 'left';
          const two = o.rel && gap >= 24, fs = Math.min(12, gap * 0.85);
          const dx = (o.r + px(6)) * (left ? -1 : 1), y1 = two ? -px(5) : 0;
          ctx.font = `${px(fs)}px "Share Tech Mono", ui-monospace, monospace`;
          ctx.lineWidth = px(3); ctx.strokeStyle = C.bg; ctx.strokeText(txt, dx, y1);
          ctx.fillStyle = C.fg; ctx.fillText(txt, dx, y1);
          if (two) {
            const r = o.rel.length > mc + 4 ? o.rel.slice(0, mc + 3) + '…' : o.rel;
            ctx.font = `${px(10)}px "Share Tech Mono", ui-monospace, monospace`;
            ctx.strokeText(r, dx, px(7)); ctx.fillStyle = catColor(o.cat); ctx.fillText(r, dx, px(7));
          }
          ctx.restore();
        }
      }
    }
  }
  function size() {
    dpr = devicePixelRatio || 1;
    gs.style.top = bar.getBoundingClientRect().bottom + 'px';
    const top = gs.getBoundingClientRect().bottom, W0 = W, H0 = H;
    W = innerWidth; H = innerHeight - top;
    if (W0) { view.x += (W - W0) / 2; view.y += (H - H0) / 2; } // en girar el mòbil, conserva el centre
    cv.style.top = top + 'px'; cv.style.height = H + 'px';
    cv.width = W * dpr; cv.height = H * dpr;
    draw();
  }
  // Vista que hi fa cabre tot: el cercle i els noms (que surten enfora uns 120 px)
  function fitView(target) {
    if (!N.length) return { x: W / 2, y: H / 2, k: 1 };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const o of N) {
      const x = target ? o.tx ?? o.x : o.x, y = target ? o.ty ?? o.y : o.y;
      x0 = Math.min(x0, x - o.r0); y0 = Math.min(y0, y - o.r0); x1 = Math.max(x1, x + o.r0); y1 = Math.max(y1, y + o.r0);
    }
    // marge en píxels per als noms (que es dibuixen a mida fixa de pantalla)
    const pad = 12, L = N.length > 1 ? maxChars() * 7 + 10 : 30;
    const k = Math.max(0.12, Math.min((W - pad * 2 - L * 2) / (x1 - x0 || 1), (H - pad * 2 - 70 - L * 1.4) / (y1 - y0 || 1), 1.3));
    return { k, x: W / 2 - (x0 + x1) / 2 * k, y: (H - 70) / 2 - (y0 + y1) / 2 * k };
  }
  function fit() { Object.assign(view, fitView(false)); draw(); }
  const maxChars = () => Math.max(10, Math.min(22, Math.floor(W * 0.22 / 7)));
  const toWorld = (sx, sy) => ({ x: (sx - view.x) / view.k, y: (sy - view.y) / view.k });
  function zoomAt(sx, sy, k) {
    k = Math.max(0.15, Math.min(4, k));
    const w = toWorld(sx, sy);
    view.k = k; view.x = sx - w.x * k; view.y = sy - w.y * k; draw();
  }
  function hit(w) {
    for (let i = N.length - 1; i >= 0; i--) { const o = N[i]; if (Math.hypot(o.x - w.x, o.y - w.y) < o.r + 6 / view.k) return o; }
    return null;
  }
  function settle() { layout(); snap(); fit(); savePos(); }

  /* --- barra inferior amb el node seleccionat --- */
  function drawSel() {
    const n = G.sel && S.nodes.get(G.sel);
    if (!n || !G.shown.has(n.id)) { gsel.hidden = true; return; }
    const o = objs.get(n.id), total = neighbors(n.id).length;
    gsel.hidden = false;
    gsel.innerHTML = `${avatar(n, 'sm')}<div class="grow"><b class="ell">${nameHTML(n)}</b>
      <small class="muted">${total} ${total === 1 ? 'relació' : 'relacions'}${o?.hidden ? ` · ${o.hidden} per mostrar` : ''}</small></div>
      <a class="btn primary" href="#/n/${n.id}">Fitxa</a>`;
    hydrate(gsel);
  }
  gsel.addEventListener('click', e => {
    if (e.target.closest('a')) savePos();
  });
  // Anar a un node: es queda ell (al mig) i les seves relacions directes, per sectors; la resta desapareix.
  // Els que ja hi eren es desplacen fins al lloc nou; els nous surten del node triat.
  function focus(id) {
    const o = objs.get(id); if (!o) return;
    graphStart(id);
    for (const k of [...objs.keys()]) if (!G.shown.has(k)) objs.delete(k);
    rebuild(o);
    layout(); animate();
    drawSel();
  }
  function select(id) { G.sel = id; draw(); drawSel(); }
  /* --- buscador --- */
  // El cercador sempre és a dalt; la llista de resultats només es desplega mentre l'uses
  // (o quan el mapa és buit).
  function showList(show) { gl.hidden = !show; if (show) drawList(); }
  gq.addEventListener('focus', () => showList(true));
  gq.addEventListener('blur', () => setTimeout(() => { if (G.shown.size && document.activeElement !== gq) showList(false); }, 150));
  function drawList() {
    const q = norm(gq.value.trim());
    let items;
    if (q) {
      items = [...S.nodes.values()].map(n => {
        const nm = norm(n.name), al = norm(n.alias);
        const sc = nm.startsWith(q) ? 3 : al.startsWith(q) ? 2 : (nm.includes(q) || al.includes(q)) ? 1 : 0;
        return { n, sc };
      }).filter(x => x.sc).sort((a, b) => b.sc - a.sc || nameOf(a.n).localeCompare(nameOf(b.n))).slice(0, 8).map(x => x.n);
    } else {
      const last = S.nodes.get(lsGet('lastNode'));
      const rest = [...S.nodes.values()].filter(n => n !== last).sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, last ? 5 : 6);
      items = last ? [last, ...rest] : rest;
    }
    const lastId = !q && lsGet('lastNode');
    gl.innerHTML = items.length ? items.map(n => {
      const k = neighbors(n.id).length;
      return `<button class="sitem" data-id="${n.id}">${avatar(n, 'sm')}<span><b>${nameHTML(n)}</b>
        <small>${n.id === lastId ? 'Últim consultat · ' : ''}${k} ${k === 1 ? 'relació' : 'relacions'}</small></span></button>`;
    }).join('') : `<p class="muted gnone">${S.nodes.size ? 'No hi ha cap coincidència.' : 'Encara no hi ha ningú. Afegeix gent des del diari.'}</p>`;
    hydrate(gl);
  }
  gq.addEventListener('input', drawList);
  gq.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const b = $('.sitem', gl); if (b) b.click(); }
    if (e.key === 'Escape') { gq.value = ''; gq.blur(); if (G.shown.size) showList(false); }
  });
  gl.addEventListener('pointerdown', e => e.preventDefault()); // que el camp no perdi el focus abans del clic
  gl.addEventListener('click', e => {
    const id = e.target.closest('[data-id]')?.dataset.id; if (!id) return;
    gq.value = ''; gq.blur(); showList(false);
    const o = objs.get(id);
    if (o && G.shown.has(id)) { focus(id); return; } // ja és al mapa: hi anem
    graphStart(id);
    objs.clear(); pos.clear(); rebuild(); settle(); drawSel();
  });

  /* --- gestos --- */
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (ptrs.size === 2) {
      const [p, q] = [...ptrs.values()];
      pinch = { d: Math.hypot(p.x - q.x, p.y - q.y), k: view.k }; drag = null; moved = true; return;
    }
    moved = false;
    const o = hit(toWorld(e.offsetX, e.offsetY));
    drag = { node: o, sx: e.offsetX, sy: e.offsetY, vx: view.x, vy: view.y };
  });
  cv.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (pinch && ptrs.size === 2) {
      const [p, q] = [...ptrs.values()];
      zoomAt((p.x + q.x) / 2, (p.y + q.y) / 2, pinch.k * Math.hypot(p.x - q.x, p.y - q.y) / pinch.d);
      return;
    }
    if (!drag) return;
    if (Math.hypot(e.offsetX - drag.sx, e.offsetY - drag.sy) > 6) moved = true;
    if (!moved) return;
    view.x = drag.vx + e.offsetX - drag.sx; view.y = drag.vy + e.offsetY - drag.sy; draw();
  });
  const up = e => {
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = null;
    if (e.type === 'pointerup' && drag && !moved) {
      const o = drag.node, t = performance.now();
      // un toc: selecciona i centra · doble toc: obre la fitxa
      if (o && lastTap && lastTap.id === o.n.id && t - lastTap.t < 350) { lastTap = null; savePos(); location.hash = '#/n/' + o.n.id; }
      else if (o) { lastTap = { id: o.n.id, t }; if (o.n.id === G.sel) animate(); else focus(o.n.id); }
      else { lastTap = null; select(null); }
    }
    drag = null;
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  cv.addEventListener('dblclick', e => e.preventDefault());
  cv.addEventListener('wheel', e => { e.preventDefault(); zoomAt(e.offsetX, e.offsetY, view.k * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  bar.addEventListener('click', e => {
    const g = e.target.closest('[data-g]')?.dataset.g;
    if (g === 'in') zoomAt(W / 2, H / 2, view.k * 1.3);
    if (g === 'out') zoomAt(W / 2, H / 2, view.k / 1.3);
    if (g === 'fit') fit();
  });

  rebuild();
  size();
  if (!G.shown.size) { showList(true); setTimeout(() => gq.focus(), 50); }
  else settle();
  drawSel();
  addEventListener('resize', size);
  graphStop = () => { dead = true; cancelAnimationFrame(animRaf); savePos(); removeEventListener('resize', size); };
}

/* ---------- Versions noves ---------- */
async function aboutMenu() {
  const k = await sheet(`Gossip v${VERSION}`, [{ k: 'check', label: '↻ Busca actualitzacions' }],
    `Fitxes de persones i llocs, i les seves relacions.<br>${syncOn() ? 'Les dades es desen en aquest dispositiu i al teu núvol.' : 'Les dades només es guarden en aquest dispositiu.'}<br><br>
     <small>Versió ${VERSION} · ${S.nodes.size} ${S.nodes.size === 1 ? 'fitxa' : 'fitxes'} · ${S.log.size} ${S.log.size === 1 ? 'entrada' : 'entrades'} al diari</small>`);
  if (k !== 'check') return;
  try { sessionStorage.removeItem('updTried'); } catch {}
  const found = await checkVersion(true);
  if (!found) toast(navigator.onLine ? `Ja tens l'última versió (${VERSION})` : 'Sense connexió');
}
const semverGt = (a, b) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};
let checking = false;
async function checkVersion() {
  if (checking || !location.protocol.startsWith('http') || !navigator.onLine) return;
  checking = true;
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const v = String((await r.json()).version || '');
    if (!/^\d+\.\d+\.\d+$/.test(v) || !semverGt(v, VERSION)) return false;
    // si ja hem provat d'actualitzar a aquesta versió en aquesta sessió i no ha arribat, no insistim (evita bucles)
    let tried = null; try { tried = sessionStorage.getItem('updTried'); } catch {}
    if (tried === v) return;
    try { sessionStorage.setItem('updTried', v); } catch {}
    await updateTo(v);
    return true;
  } catch { /* sense connexió o error: ja ho provarem més tard */ } finally { checking = false; }
}
async function updateTo(v) {
  flush();
  const box = document.createElement('div');
  box.className = 'upd';
  box.innerHTML = `<div><b>Nova versió ${esc(v)}</b><span>Ara tens la ${esc(VERSION)}. Actualitzant…</span></div>`;
  document.body.append(box);
  await new Promise(r => setTimeout(r, 1400));
  // «hard reload»: buida la cache de l'app, força la descàrrega dels fitxers nous i recarrega
  try { for (const k of await caches.keys()) await caches.delete(k); } catch {}
  await Promise.all(['./', 'index.html', 'app.js', 'style.css', 'firebase-config.js', 'sync.js', 'sw.js', 'manifest.webmanifest']
    .map(u => fetch(u, { cache: 'reload' }).catch(() => {})));
  try { await (await navigator.serviceWorker?.getRegistration())?.update(); } catch {}
  location.reload();
}

/* ---------- Navegació ---------- */
let lastRoute = '';
// Rutes: #/ llista de diaris · #/d/<diari> diari · #/n/<fitxa> · #/mapa[/<fitxa>]  (fitxa i mapa: del diari obert)
let routing = 0;
async function route() {
  const my = ++routing;
  flush();
  graphStop?.(); graphStop = null;
  if (dlg.open) dlg.close();
  const h = location.hash.slice(1) || '/';
  const [, a, b] = h.split('/');
  if (onDiaryHome() && h !== lastRoute) homeScroll = scrollY;
  const prev = lastRoute;
  if (a === 'd' && b) {
    if (!S.diaries.has(b)) { lastRoute = h; document.body.classList.remove('ro'); return renderMissingDiary(b); }
    if (b !== curDiary) { await openDiary(b); if (my !== routing) return; }
    lsSet('seen:' + b, '1');
    lastRoute = h;
    document.body.classList.toggle('ro', readOnly());
    renderHome();
    scrollTo(0, prev === h ? scrollY : (prev.startsWith('/n/') || prev.startsWith('/mapa')) ? homeScroll : 0);
    return;
  }
  if ((a === 'n' || a === 'mapa') && !curDiary) return location.replace('#/');
  lastRoute = h;
  document.body.classList.toggle('ro', a !== undefined && a !== '' && readOnly());
  if (a === 'n' && b) { renderNode(b); if (h !== prev) scrollTo(0, 0); }
  else if (a === 'mapa') renderGraph(b);
  else { curId = null; document.body.classList.remove('ro'); renderDiaries(); scrollTo(0, 0); }
}
addEventListener('hashchange', () => { inApp = true; route(); });

(async function init() {
  try {
    await getDB();
    await loadAll();
    if (needBackfill) await storeEvents(backfillEvents([...S.nodes.values()], [...S.entries.values()], [...S.links.values()]));
  } catch (err) {
    app.innerHTML = `<p class="empty">No s'ha pogut obrir la base de dades local (${esc(err?.message || err)}).<br>Prova en un navegador que no sigui en mode privat.</p>`;
    return;
  }
  navigator.storage?.persist?.();
  if (wipedV3) {
    // v2.0: les dades d'abans no tenien diari; es van esborrar en actualitzar
    for (const k of Object.keys(localStorage)) if (/^syncTs:/.test(k)) localStorage.removeItem(k);
    localStorage.removeItem('syncq');
    setTimeout(() => toast('Gossip 2.0: ara tot va per diaris. Crea el primer!'), 600);
  }
  route();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  checkVersion();
  if (syncOn() || lsGet('syncRedirect')) startCloud();
  // en tornar a l'app (des d'una altra app o pestanya) mira si hi ha versió nova
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });
})();
