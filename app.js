'use strict';
/* Gossip — fitxes de persones i llocs/grups, relacionades entre elles.
   Tot es guarda en local (IndexedDB) al dispositiu. */

// Versió (semver). Es canvia amb ./release.sh, que també actualitza version.json i sw.js.
const VERSION = '1.2.0';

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
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
  fit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
};

/* ---------- Base de dades ---------- */
let db, needBackfill = false;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('gossip', 2);
    r.onupgradeneeded = e => {
      // v2: «log», el diari d'accions. Si ja hi havia dades, es reconstrueix a partir d'elles.
      if (e.oldVersion > 0 && !r.result.objectStoreNames.contains('log')) needBackfill = true;
      for (const s of ['nodes', 'entries', 'links', 'blobs', 'log'])
        if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' });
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
const put = (s, v) => { v._ts = now(); return rawPut(s, v).then(r => { enqueue(s, v.id); return r; }); };
const del = (s, id) => rawDel(s, id).then(r => { enqueue(s, id); return r; });

/* ---------- Cua de sincronització ---------- */
const syncOn = () => !!lsGet('syncUid');
const syncQueue = () => { try { return JSON.parse(lsGet('syncq') || '{}'); } catch { return {}; } };
function enqueue(store, id) {
  if (!syncOn()) return;
  const q = syncQueue(); q[store + '|' + id] = now() + Math.random(); lsSet('syncq', JSON.stringify(q));
  cloud?.flushSoon();
}
function dequeue(key, mark) {
  const q = syncQueue();
  if (q[key] === mark) { delete q[key]; lsSet('syncq', JSON.stringify(q)); }
}
const getAll = s => tx(s, 'readonly', st => st.getAll());
const getOne = (s, id) => tx(s, 'readonly', st => st.get(id));

// Estat en memòria (les fotos es carreguen sota demanda)
const S = { nodes: new Map(), entries: new Map(), links: new Map(), log: new Map() };
async function loadAll() {
  for (const k of ['nodes', 'entries', 'links', 'log']) {
    S[k].clear();
    (await getAll(k)).forEach(x => S[k].set(x.id, x));
  }
}

/* ---------- Diari d'accions ----------
   Cada acció: {id, date, type: create|note|field|link|rename, node, other?, text?, k?, v?, entry?, photo?, old?} */
function logAct(ev) {
  const e = { id: uid(), date: now(), ...ev };
  S.log.set(e.id, e); put('log', e);
  if (lastRoute === '/') drawDiary();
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
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2200);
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
  const others = linksOf(n.id).filter(x => !isP(x.other)).map(x => nameOf(x.other));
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
      <div class="brow"><h1>Gossip</h1><div class="sp"></div>
        <span id="cdot" class="cdot" hidden></span>
        <button class="icon-btn" data-act="theme" title="Canvia clar / fosc" aria-label="Canvia clar / fosc">${isDark() ? ICON.sun : ICON.moon}</button>
        <a class="icon-btn" href="#/mapa" title="Mapa de relacions" aria-label="Mapa de relacions">${ICON.graph}</a>
        <button class="icon-btn" data-act="menu" aria-label="Menú">${ICON.more}</button></div>
      <form class="qline" id="qf" autocomplete="off">
        <div class="qactor" id="qactor"></div>
        <input id="qt" class="qtext" enterkeyhint="send" placeholder="Què n'has sabut?" aria-label="Què n'has sabut">
        <button class="qsend" aria-label="Afegeix">${ICON.send}</button>
        <div class="sugg" id="sugg" hidden></div>
      </form>
    </header>
    <main class="diary" id="diary"></main>
    <footer class="foot"><button data-act="about">Gossip v${VERSION}</button></footer>`;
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
  const txt = $('#qt').value, m = txt.match(FIELD_RE);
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
function submitQuick() {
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
  if (m) setField(n, m[1].trim().replace(/^\p{Ll}/u, c => c.toUpperCase()), m[2].trim());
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
    case 'note': {
      const gone = e.entry && !S.entries.has(e.entry);
      const en = !gone && e.entry && S.entries.get(e.entry);
      const text = en ? en.text : e.text, photo = en ? en.photo : (gone ? null : e.photo);
      const t = text ? `<span class="evt">${esc(text)}</span>` : (gone && e.photo ? K('(foto)') : '');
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
function drawDiary() {
  const el = $('#diary'); if (!el) return;
  const evs = [...S.log.values()].filter(e => S.nodes.has(e.node) || e.type === 'delete').sort((a, b) => b.date - a.date);
  if (!evs.length) {
    el.innerHTML = `<div class="empty"><b>El teu diari és buit</b>
      Escriu a dalt de qui parles («el del bigoti», «Bar Manolo»…) i prem Intro: si no existeix, es crea.
      Després escriu què n'has sabut.<br><br><span class="muted">Truc: «Professió: taxista» es desa com a dada de la fitxa.</span></div>`;
    return;
  }
  let html = '', last = '';
  for (const e of evs.slice(0, diaryLimit)) {
    const body = evHTML(e); if (!body) continue;
    const k = dayKey(e.date), first = k !== last; last = k;
    html += `<div class="ev ${first ? 'first' : ''}"><div class="evd">${first ? `<b>${esc(dayLabel(e.date))}</b>` : ''}<span>${hm(e.date)}</span></div>
      ${S.nodes.has(e.node) ? `<a class="evav" href="#/n/${e.node}" tabindex="-1">${avatar(S.nodes.get(e.node), 'sm')}</a>` : `<span class="av sm evgone">✕</span>`}<div class="evb">${body}</div></div>`;
  }
  if (evs.length > diaryLimit) html += `<button class="btn link more" data-act="more">Mostra'n més</button>`;
  el.innerHTML = html;
  hydrate(el);
}

/* ---------- Fitxa (persona o lloc/grup) ---------- */
function linkRows(items, placeholder) {
  return items.map(({ link, other }) => `<div class="lrow">${avatar(other, 'sm')}<div class="lmid">
      <a href="#/n/${other.id}" class="ell">${nameHTML(other)}</a>
      <input class="lbl" data-link="${link.id}" value="${esc(link.label)}" placeholder="${esc(placeholder)}" autocomplete="off"></div>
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
  const es = entriesOf(n.id);
  return `<section><h3>Notes i fotos <span>${es.length || ''}</span></h3>
    <div class="composer"><textarea id="note" rows="2" placeholder="${isP(n) ? 'Què n\'has sabut? «Avui ha dit que treballa a l\'hospital»' : 'Alguna cosa d\'aquest lloc…'}"></textarea>
      <div class="row"><button class="btn ghost" data-act="note-photo">📷 Foto</button><div class="sp"></div>
      <button class="btn primary" data-act="note-add">Afegeix</button></div></div>
    ${es.map(e => `<article class="entry"><div class="row"><time>${DF.format(e.date)}</time><div class="sp"></div>
        <button class="icon-btn sm" data-act="e-edit" data-e="${e.id}" aria-label="Edita">✎</button>
        <button class="icon-btn sm" data-act="e-del" data-e="${e.id}" aria-label="Esborra">✕</button></div>
      ${e.photo ? `<img class="ephoto" data-blob="${e.photo}" data-act="view" data-e="${e.id}" alt="">` : ''}
      ${e.text ? `<p>${esc(e.text)}</p>` : ''}</article>`).join('')}</section>`;
}

let curId = null;
function renderNode(id) {
  const n = S.nodes.get(id);
  if (!n) { location.replace('#/'); return; }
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
    : `<section><h3>Persones <span>${people.length || ''}</span></h3><div class="pgrid">
         ${people.map(({ link, other }) => `<a class="pcell" href="#/n/${other.id}">${avatar(other, 'lg')}<b>${nameHTML(other)}</b>${link.label ? `<small>${esc(link.label)}</small>` : (other.name && other.alias ? `<small>${esc(other.alias)}</small>` : '')}</a>`).join('')}
         <button class="pcell add" data-act="quick-person"><span class="plus">＋</span><b>Persona nova</b><small>buida, ja l'aniràs omplint</small></button>
       </div><button class="btn link" data-act="link" data-kind="person">＋ Afegeix una persona que ja tens</button></section>
       ${notesSec(n)}${fieldsSec(n)}${groupsSec}`;

  app.innerHTML = `<header class="bar"><button class="icon-btn" data-act="back" aria-label="Enrere">${ICON.back}</button>
      <h2 class="grow ell" id="ttl">${esc(nameOf(n))}</h2>
      <a class="icon-btn" href="#/mapa/${n.id}" title="Veure al mapa" aria-label="Veure al mapa">${ICON.graph}</a>
      <button class="icon-btn" data-act="node-menu" aria-label="Opcions">${ICON.more}</button></header>
    <main class="node">${hero}${body}</main>`;
  hydrate(app);
}

/* ---------- Accions ---------- */
let inApp = false;
function goBack() { if (inApp) history.back(); else location.hash = '#/'; }

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]');
  if (!t || dlg.contains(t)) return;
  const n = curId && S.nodes.get(curId);
  switch (t.dataset.act) {
    case 'back': goBack(); break;
    case 'menu': return mainMenu();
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
      if (!(await confirmDlg('Treure la relació?', `${esc(nameOf(n))} ↔ ${esc(nameOf(other))}. Les fitxes no s'esborren.`, 'Treu-la'))) return;
      await removeLink(l.id);
      logAct({ type: 'unlink', node: n.id, other: other.id, text: l.label, link: l.id });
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
      const [f] = n.fields.splice(+t.dataset.i, 1); saveNode(n);
      if (f && (f.k.trim() || f.v.trim())) logAct({ type: 'field-del', node: n.id, k: f.k.trim(), v: f.v.trim() });
      renderNode(n.id);
      break;
    }
    case 'note-add': {
      const ta = $('#note'), text = ta.value.trim();
      if (!text) { ta.focus(); return; }
      addEntry(n, { text });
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
      const r = await form('Edita la nota', [
        { name: 'text', label: 'Text', type: 'textarea', value: en.text },
        { name: 'date', label: 'Data', type: 'date', value: toDateInput(en.date) }]);
      if (!r) return;
      const oldText = en.text, oldDate = en.date;
      en.text = r.text.trim();
      if (r.date && r.date !== toDateInput(en.date)) en.date = new Date(r.date + 'T12:00').getTime();
      await put('entries', en);
      if (en.text !== oldText || en.date !== oldDate)
        logAct({ type: 'note-edit', node: n.id, entry: en.id, text: en.text, old: oldText, ...(en.date !== oldDate ? { moved: en.date } : {}) });
      renderNode(n.id);
      break;
    }
    case 'e-del': {
      if (!(await confirmDlg('Esborrar la nota?', 'No es pot desfer.', 'Esborra'))) return;
      const en = S.entries.get(t.dataset.e);
      S.entries.delete(en.id); await del('entries', en.id); await dropBlob(en.photo);
      logAct({ type: 'note-del', node: n.id, text: en.text, hadPhoto: !!en.photo, entry: en.id });
      renderNode(n.id);
      break;
    }
    case 'photo': return photoMenu(n);
    case 'node-menu': {
      const k = await sheet(nameOf(n), [{ k: 'del', label: `Elimina ${isP(n) ? 'aquesta persona' : 'aquest lloc/grup'}`, danger: true }]);
      if (k !== 'del') return;
      const extra = isP(n) ? '' : ' Les persones que hi ha no s\'esborren.';
      if (!(await confirmDlg(`Eliminar «${nameOf(n)}»?`, `S'esborraran totes les seves dades, notes i fotos.${extra} No es pot desfer.`))) return;
      const snap = { name: nameOf(n), kind: n.kind, emoji: n.emoji };
      await deleteNode(n.id); curId = null;
      logAct({ type: 'delete', node: n.id, ...snap });
      toast('Eliminat'); goBack();
      break;
    }
  }
});

function addEntry(n, { text = '', photo = null }, rerender = true) {
  const en = { id: uid(), node: n.id, text, photo, date: now() };
  S.entries.set(en.id, en); put('entries', en); saveNode(n);
  logAct({ type: 'note', node: n.id, text, photo, entry: en.id });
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
  const blobs = await getAll('blobs');
  const data = {
    app: 'gossip', v: 1, exported: new Date().toISOString(),
    nodes: [...S.nodes.values()], entries: [...S.entries.values()], links: [...S.links.values()],
    log: [...S.log.values()],
    blobs: blobs.map(b => ({ id: b.id, type: b.type, data: abToB64(b.data) })),
  };
  const file = new File([JSON.stringify(data)], `gossip-${toDateInput(now())}.json`, { type: 'application/json' });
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
    `${data.nodes.length} fitxes, ${data.entries.length} notes. Es combinen amb les que ja tens; si una fitxa ja existeix, es substitueix per la de la còpia.`, 'Importa');
  if (!ok) return;
  for (const b of data.blobs) await put('blobs', { id: b.id, type: b.type, data: b64ToAb(b.data) });
  for (const k of ['nodes', 'entries', 'links']) for (const x of data[k]) await put(k, x);
  const fresh = (arr, map) => arr.filter(x => !map.has(x.id));
  for (const x of data.log || backfillEvents(fresh(data.nodes, S.nodes), fresh(data.entries, S.entries), fresh(data.links, S.links))) await put('log', x);
  await loadAll();
  toast('Còpia importada');
  route();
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
    { k: 'exp', label: '⬆︎ Exporta una còpia de seguretat' },
    { k: 'imp', label: '⬇︎ Importa una còpia' },
    { k: 'theme', label: `◐ Tema: ${THEMES[lsGet('theme') || 'auto'].split(' (')[0]}` },
    ...(window.FIREBASE_CONFIG ? [{ k: 'cloud', label: syncOn() ? `☁ Núvol: ${esc(cloud?.state.user?.email || 'connectant…')}` : '☁ Inicia sessió amb Google i desa al núvol' }] : []),
    { k: 'about', label: `ⓘ Quant a Gossip · v${VERSION}` },
    { k: 'reset', label: '⚠ Reset: esborra totes les dades', danger: true }], note);
  if (k === 'about') aboutMenu();
  if (k === 'cloud') cloudMenu();
  if (k === 'exp') exportAll();
  if (k === 'imp') importAll();
  if (k === 'theme') themeMenu();
  if (k === 'reset') resetAll();
}

// Esborra totes les fitxes, notes, fotos, relacions i el diari d'aquest dispositiu (amb doble confirmació)
async function resetAll() {
  const total = S.nodes.size;
  const k = await sheet('Esborrar totes les dades?',
    [{ k: 'exp', label: '⬆︎ Primer fes una còpia de seguretat' }, { k: 'ok', label: 'Continua i esborra-ho tot', danger: true }],
    `S'esborraran les ${total} fitxes amb totes les notes, fotos, relacions i el diari${syncOn() ? ', també del núvol i dels altres dispositius connectats' : ''}. No es pot desfer.`);
  if (k === 'exp') return exportAll();
  if (k !== 'ok') return;
  const r = await form('Confirma el reset', [{ name: 'w', label: 'Escriu ESBORRA per confirmar' }]);
  if (!r) return;
  if (r.w.trim().toUpperCase() !== 'ESBORRA') return toast('No s\'ha esborrat res');
  // amb el núvol actiu, cada element esborrat s'hi marca com a esborrat (així es propaga als altres dispositius)
  if (syncOn()) for (const st of ['nodes', 'entries', 'links', 'blobs', 'log'])
    for (const id of await tx(st, 'readonly', o => o.getAllKeys())) enqueue(st, id);
  for (const st of ['nodes', 'entries', 'links', 'blobs', 'log']) await tx(st, 'readwrite', o => o.clear());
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
      changed: onRemoteChange,
    });
    cloud = m;
    m.onState(drawCloudDot);
    return m;
  }).catch(e => { cloudLoading = null; console.warn('Núvol no disponible', e); toast('No s\'ha pogut connectar amb el núvol'); return null; });
}
// Canvis arribats d'un altre dispositiu: es redibuixa sense molestar si estàs escrivint
let remoteT = 0;
function onRemoteChange() {
  clearTimeout(remoteT);
  remoteT = setTimeout(() => {
    const a = document.activeElement;
    if (dlg.open || (a && /INPUT|TEXTAREA/.test(a.tagName) && lastRoute !== '/')) return onRemoteChange();
    if (lastRoute === '/') drawDiary();
    else if (curId) S.nodes.has(curId) ? renderNode(curId) : (location.hash = '#/');
  }, 400);
}
// Punt d'estat a la capçalera: verd = sincronitzat, parpelleja = pujant, vermell = error
function drawCloudDot() {
  const el = $('#cdot'); if (!el) return;
  const st = cloud?.state, n = cloud?.pending() || 0;
  el.hidden = !syncOn();
  el.className = 'cdot' + (st?.error ? ' err' : n || !st?.ready ? ' busy' : '');
  el.title = st?.error ? 'Error del núvol: ' + st.error : n ? `${n} canvis per pujar` : 'Tot desat al núvol';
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

/* ---------- Mapa de relacions ---------- */
const pos = new Map();
let graphStop = null;

/* Mapa per exploració: comença buit; tries un node i surt amb les seves relacions directes.
   Un toc → selecciona i centra el node. Doble toc → obre la fitxa. «Expandeix» (barra de baix) → hi afegeix les seves relacions.
   L'estat es manté mentre l'app és oberta, per tornar-hi després de mirar una fitxa. */
const G = { shown: new Set(), open: new Set(), sel: null };
const neighbors = id => linksOf(id).map(x => x.other.id);
function graphStart(id) {
  G.shown = new Set([id, ...neighbors(id)]); G.open = new Set([id]); G.sel = id;
}
function graphExpand(id) {
  G.open.add(id); for (const o of neighbors(id)) G.shown.add(o);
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
    const p = pos.get(n.id), ang = Math.random() * Math.PI * 2, rr = 90 + Math.random() * 40;
    o = { n, x: p?.x ?? (near ? near.x + Math.cos(ang) * rr : 0), y: p?.y ?? (near ? near.y + Math.sin(ang) * rr : 0),
      vx: 0, vy: 0, r: isP(n) ? 20 : 26, img: null, fixed: false, label: nameOf(n) };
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

  let W = 0, H = 0, dpr = 1, raf = 0, dead = false, alpha = 1, drag = null, pinch = null, moved = false, lastTap = null;
  const view = { x: 0, y: 0, k: 1 };
  const ptrs = new Map();

  function tick() {
    for (let i = 0; i < N.length; i++) {
      const a = N[i];
      for (let j = i + 1; j < N.length; j++) {
        const b = N[j];
        let dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
        if (d2 > 360000) continue;
        if (d2 < 1) { dx = Math.random() - .5; dy = Math.random() - .5; d2 = 1; }
        const d = Math.sqrt(d2), f = 4200 / d2 * alpha;
        dx /= d; dy /= d;
        a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f;
      }
    }
    for (const e of E) {
      const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y, d = Math.hypot(dx, dy) || 1;
      const target = isP(e.a.n) && isP(e.b.n) ? 110 : 140;
      const f = (d - target) * 0.05 * alpha, ux = dx / d, uy = dy / d;
      e.a.vx += ux * f; e.a.vy += uy * f; e.b.vx -= ux * f; e.b.vy -= uy * f;
    }
    for (const o of N) {
      o.vx -= o.x * 0.003 * alpha; o.vy -= o.y * 0.003 * alpha;
      if (o.fixed) { o.vx = o.vy = 0; continue; }
      o.vx *= 0.55; o.vy *= 0.55; o.x += o.vx; o.y += o.vy;
    }
    alpha *= 0.985;
  }
  function savePos() { N.forEach(o => pos.set(o.n.id, { x: o.x, y: o.y })); }
  function loop() {
    if (dead) return;
    tick(); draw();
    if (alpha > 0.01 || drag?.node) raf = requestAnimationFrame(loop);
    else { raf = 0; savePos(); }
  }
  function kick(a = 0.3) { alpha = Math.max(alpha, a); if (!raf && !dead) raf = requestAnimationFrame(loop); }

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
    for (const e of E) {
      const hl = sel && (e.a === sel || e.b === sel);
      ctx.lineWidth = hl ? 2 : 1.2; ctx.strokeStyle = hl ? C.acc : C.line;
      ctx.beginPath(); ctx.moveTo(e.a.x, e.a.y); ctx.lineTo(e.b.x, e.b.y); ctx.stroke();
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (view.k > 0.55) {
      ctx.font = '10px "Share Tech Mono", ui-monospace, monospace'; ctx.fillStyle = C.muted;
      for (const e of E) if (e.label) ctx.fillText(e.label.slice(0, 22), (e.a.x + e.b.x) / 2, (e.a.y + e.b.y) / 2 - 6);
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
      if (view.k > 0.35) {
        ctx.font = '12px "Share Tech Mono", ui-monospace, monospace';
        const txt = o.label.length > 20 ? o.label.slice(0, 19) + '…' : o.label;
        ctx.lineWidth = 3; ctx.strokeStyle = C.bg; ctx.strokeText(txt, o.x, o.y + o.r + 12);
        ctx.fillStyle = o === sel ? C.acc : C.fg; ctx.fillText(txt, o.x, o.y + o.r + 12);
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
  function fit() {
    if (!N.length) { view.x = W / 2; view.y = H / 2; return draw(); }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const o of N) { x0 = Math.min(x0, o.x - o.r); y0 = Math.min(y0, o.y - o.r - 10); x1 = Math.max(x1, o.x + o.r + 10); y1 = Math.max(y1, o.y + o.r + 18); }
    const pad = 40;
    view.k = Math.min((W - pad * 2) / (x1 - x0), (H - pad * 2 - 70) / (y1 - y0), 1.4);
    view.x = W / 2 - (x0 + x1) / 2 * view.k; view.y = (H - 70) / 2 - (y0 + y1) / 2 * view.k;
    draw();
  }
  const toWorld = (sx, sy) => ({ x: (sx - view.x) / view.k, y: (sy - view.y) / view.k });
  function zoomAt(sx, sy, k) {
    k = Math.max(0.15, Math.min(4, k));
    const w = toWorld(sx, sy);
    view.k = k; view.x = sx - w.x * k; view.y = sy - w.y * k; draw();
  }
  function hit(w) {
    for (let i = N.length - 1; i >= 0; i--) { const o = N[i]; if (Math.hypot(o.x - w.x, o.y - w.y) < o.r + 8) return o; }
    return null;
  }
  // Simula fins que s'estabilitza i encaixa la vista (l'animació després és suau)
  function settle(steps = 300) { alpha = 1; for (let i = 0; i < steps; i++) tick(); alpha = Math.min(alpha, 0.12); fit(); kick(alpha); }

  /* --- barra inferior amb el node seleccionat --- */
  function drawSel() {
    const n = G.sel && S.nodes.get(G.sel);
    if (!n || !G.shown.has(n.id)) { gsel.hidden = true; return; }
    const o = objs.get(n.id), total = neighbors(n.id).length;
    gsel.hidden = false;
    gsel.innerHTML = `${avatar(n, 'sm')}<div class="grow"><b class="ell">${nameHTML(n)}</b>
      <small class="muted">${total} ${total === 1 ? 'relació' : 'relacions'}${o?.hidden ? ` · ${o.hidden} per mostrar` : ''}</small></div>
      ${o?.hidden ? `<button class="btn ghost" data-gs="expand">Expandeix</button>` : ''}
      <a class="btn primary" href="#/n/${n.id}">Fitxa</a>`;
    hydrate(gsel);
  }
  gsel.addEventListener('click', e => {
    if (e.target.closest('[data-gs="expand"]')) expand(G.sel);
    else if (e.target.closest('a')) savePos();
  });
  function expand(id) {
    const o = objs.get(id); if (!o) return;
    const before = G.shown.size;
    graphExpand(id); rebuild(o);
    if (G.shown.size === before) { toast('No té més relacions'); draw(); drawSel(); return; }
    alpha = 1; o.fixed = true; for (let i = 0; i < 200; i++) tick(); o.fixed = false;
    // si algun node queda fora de la pantalla, reencaixa la vista
    const out = N.some(n => { const sx = n.x * view.k + view.x, sy = n.y * view.k + view.y; return sx < 20 || sx > W - 20 || sy < 20 || sy > H - 90; });
    if (out) fit(); else draw();
    alpha = Math.min(alpha, 0.1); kick(alpha); drawSel();
  }
  function select(id) { G.sel = id; draw(); drawSel(); }
  // Desplaça la vista suaument fins a tenir el node al mig (deixant lloc per a la barra de baix)
  let camRaf = 0;
  function center(o) {
    cancelAnimationFrame(camRaf);
    const x0 = view.x, y0 = view.y, x1 = W / 2 - o.x * view.k, y1 = (H - 70) / 2 - o.y * view.k, t0 = performance.now();
    const step = t => {
      const p = Math.min(1, (t - t0) / 320), e = 1 - Math.pow(1 - p, 3);
      view.x = x0 + (x1 - x0) * e; view.y = y0 + (y1 - y0) * e; draw();
      if (p < 1 && !dead) camRaf = requestAnimationFrame(step);
    };
    camRaf = requestAnimationFrame(step);
  }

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
    if (o && G.shown.has(id)) { select(id); center(o); return; } // ja és al mapa: només el centra
    graphStart(id);
    objs.clear(); pos.clear(); rebuild(); settle(); drawSel();
  });

  /* --- gestos --- */
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (ptrs.size === 2) {
      if (drag?.node) drag.node.fixed = false;
      const [p, q] = [...ptrs.values()];
      pinch = { d: Math.hypot(p.x - q.x, p.y - q.y), k: view.k }; drag = null; moved = true; return;
    }
    moved = false;
    const o = hit(toWorld(e.offsetX, e.offsetY));
    drag = o ? { node: o, sx: e.offsetX, sy: e.offsetY } : { sx: e.offsetX, sy: e.offsetY, vx: view.x, vy: view.y };
    if (o) o.fixed = true;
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
    if (drag.node) { const w = toWorld(e.offsetX, e.offsetY); drag.node.x = w.x; drag.node.y = w.y; kick(0.25); }
    else { view.x = drag.vx + e.offsetX - drag.sx; view.y = drag.vy + e.offsetY - drag.sy; draw(); }
  });
  const up = e => {
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = null;
    if (e.type === 'pointerup' && drag && !moved) {
      const o = drag.node, t = performance.now();
      // un toc: selecciona i centra · doble toc: obre la fitxa
      if (o && lastTap && lastTap.id === o.n.id && t - lastTap.t < 350) { lastTap = null; savePos(); location.hash = '#/n/' + o.n.id; }
      else { lastTap = o ? { id: o.n.id, t } : null; select(o ? o.n.id : null); if (o) center(o); }
    }
    if (drag?.node) drag.node.fixed = false;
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
  else if (N.some(o => !pos.has(o.n.id))) settle();
  else { alpha = 0.05; fit(); kick(alpha); }
  drawSel();
  addEventListener('resize', size);
  graphStop = () => { dead = true; cancelAnimationFrame(raf); savePos(); removeEventListener('resize', size); };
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
function route() {
  flush();
  graphStop?.(); graphStop = null;
  if (dlg.open) dlg.close();
  const h = location.hash.slice(1) || '/';
  const [, a, b] = h.split('/');
  if (lastRoute === '/' && h !== '/') homeScroll = scrollY;
  if (a === 'n' && b) { renderNode(b); if (h !== lastRoute) scrollTo(0, 0); }
  else if (a === 'mapa') renderGraph(b);
  else { curId = null; renderHome(); scrollTo(0, lastRoute === '/' ? scrollY : homeScroll); }
  lastRoute = h;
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
  route();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  checkVersion();
  if (syncOn() || lsGet('syncRedirect')) startCloud();
  // en tornar a l'app (des d'una altra app o pestanya) mira si hi ha versió nova
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });
})();
