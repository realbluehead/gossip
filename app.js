'use strict';
/* Gossip — fitxes de persones i llocs/grups, relacionades entre elles.
   Tot es guarda en local (IndexedDB) al dispositiu. */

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
  fit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
};

/* ---------- Base de dades ---------- */
let db;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('gossip', 1);
    r.onupgradeneeded = () => {
      for (const s of ['nodes', 'entries', 'links', 'blobs'])
        if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function tx(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && 'result' in req ? req.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
const put = (s, v) => tx(s, 'readwrite', st => st.put(v));
const del = (s, id) => tx(s, 'readwrite', st => st.delete(id));
const getAll = s => tx(s, 'readonly', st => st.getAll());
const getOne = (s, id) => tx(s, 'readonly', st => st.get(id));

// Estat en memòria (les fotos es carreguen sota demanda)
const S = { nodes: new Map(), entries: new Map(), links: new Map() };
async function loadAll() {
  for (const k of ['nodes', 'entries', 'links']) {
    S[k].clear();
    (await getAll(k)).forEach(x => S[k].set(x.id, x));
  }
}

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
  return n;
}
function addLink(a, b, label = '') {
  if (a === b || linksOf(a).some(x => x.other.id === b)) return;
  const l = { id: uid(), a, b, label, created: now() };
  S.links.set(l.id, l);
  put('links', l); touch(a); touch(b);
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

/* ---------- Pantalla inicial ---------- */
let homeTab = lsGet('tab') || 'groups', homeQ = '', homeScroll = 0;

function renderHome() {
  const groups = [...S.nodes.values()].filter(n => !isP(n)).length;
  const people = S.nodes.size - groups;
  app.innerHTML = `
    <header class="bar"><h1>Gossip</h1><div class="sp"></div>
      <button class="icon-btn" data-act="ai" aria-label="Escriu el que has sabut">✍️</button>
      <a class="icon-btn" href="#/mapa" title="Mapa de relacions" aria-label="Mapa de relacions">${ICON.graph}</a>
      <button class="icon-btn" data-act="menu" aria-label="Menú">${ICON.more}</button></header>
    <main>
      <input class="search" id="q" type="search" placeholder="Cerca noms, dades, notes…" value="${esc(homeQ)}" autocomplete="off">
      <div class="seg">
        <button data-tab="groups" class="${homeTab === 'groups' ? 'on' : ''}">Llocs i grups <span>${groups}</span></button>
        <button data-tab="people" class="${homeTab === 'people' ? 'on' : ''}">Persones <span>${people}</span></button>
      </div>
      <div id="list"></div>
    </main>
    <button class="fab" data-act="new" aria-label="${homeTab === 'groups' ? 'Nou lloc o grup' : 'Nova persona'}">＋</button>`;
  drawHomeList();
  $('#q').oninput = e => { homeQ = e.target.value; drawHomeList(); };
}
function drawHomeList() {
  const q = norm(homeQ.trim());
  const want = homeTab === 'groups' ? n => !isP(n) : isP;
  const items = [...S.nodes.values()].filter(n => want(n) && matches(n, q)).sort((a, b) => b.updated - a.updated);
  const list = $('#list');
  if (!items.length) {
    list.innerHTML = q ? `<p class="empty">Cap resultat per «${esc(homeQ)}»</p>`
      : homeTab === 'groups'
        ? `<div class="empty"><b>Cap lloc encara</b>Crea un lloc o grup (el bar, el gimnàs, la feina…) amb el ＋ i afegeix-hi les persones que hi veus, encara que no en sàpigues el nom.</div>`
        : `<div class="empty"><b>Cap persona encara</b>Afegeix-ne una amb el ＋. Pot començar buida: només «el de la gorra vermella».</div>`;
    return;
  }
  list.innerHTML = items.map(n => isP(n) ? personCard(n) : groupCard(n)).join('');
  hydrate(list);
}
function groupCard(g) {
  const mem = linksOf(g.id).filter(x => isP(x.other)).map(x => x.other);
  return `<a class="card" href="#/n/${g.id}">${avatar(g)}<div class="grow">
    <b class="ell">${nameHTML(g)}</b><small class="ell">${esc(subline(g))}</small>
    ${mem.length ? `<div class="stack">${mem.slice(0, 8).map(p => avatar(p, 'xs')).join('')}</div>` : ''}</div></a>`;
}
function personCard(p) {
  const nf = p.fields.filter(f => f.v?.trim()).length, ne = entriesOf(p.id).length;
  const sub = subline(p);
  return `<a class="card" href="#/n/${p.id}">${avatar(p)}<div class="grow">
    <b class="ell">${nameHTML(p)}</b>${sub ? `<small class="ell">${esc(sub)}</small>` : ''}
    <small class="meta">${nf} ${nf === 1 ? 'dada' : 'dades'} · ${ne} ${ne === 1 ? 'nota' : 'notes'}</small></div></a>`;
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
  curId = id;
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
      <button class="icon-btn" data-act="ai" aria-label="Escriu el que has sabut">✍️</button>
      <button class="icon-btn" data-act="node-menu" aria-label="Opcions">${ICON.more}</button></header>
    <main class="node">${hero}${body}</main>`;
  hydrate(app);
}

/* ---------- Accions ---------- */
let inApp = false;
function goBack() { if (inApp) history.back(); else location.hash = '#/'; }

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act],[data-tab]');
  if (!t || dlg.contains(t)) return;
  if (t.dataset.tab) {
    homeTab = t.dataset.tab; lsSet('tab', homeTab); renderHome(); return;
  }
  const n = curId && S.nodes.get(curId);
  switch (t.dataset.act) {
    case 'back': goBack(); break;
    case 'menu': return mainMenu();
    case 'ai': return aiDialog(curId);
    case 'new': {
      if (homeTab === 'people') { const p = createNode('person'); location.hash = '#/n/' + p.id; return; }
      const r = await form('Nou lloc o grup', [
        { name: 'name', label: 'Nom', placeholder: 'Bar de la cantonada, gimnàs, la feina…' },
        { name: 'emoji', label: 'Icona (un emoji)', value: '📍' }], 'Crea');
      if (!r) return;
      const g = createNode('group', { name: r.name.trim(), emoji: r.emoji.trim() || '📍' });
      location.hash = '#/n/' + g.id;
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
      if (!(await confirmDlg('Treure la relació?', `${esc(nameOf(n))} ↔ ${esc(nameOf(other))}. Les fitxes no s'esborren.`, 'Treu-la'))) return;
      await removeLink(l.id); renderNode(n.id);
      break;
    }
    case 'fadd': {
      n.fields.push({ k: t.dataset.k, v: '' });
      saveNode(n); renderNode(n.id);
      const sel = t.dataset.k ? '.fv' : '.fk';
      const inputs = $$(sel); inputs[inputs.length - 1]?.focus();
      break;
    }
    case 'fdel': n.fields.splice(+t.dataset.i, 1); saveNode(n); renderNode(n.id); break;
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
      en.text = r.text.trim();
      if (r.date && r.date !== toDateInput(en.date)) en.date = new Date(r.date + 'T12:00').getTime();
      await put('entries', en); renderNode(n.id);
      break;
    }
    case 'e-del': {
      if (!(await confirmDlg('Esborrar la nota?', 'No es pot desfer.', 'Esborra'))) return;
      const en = S.entries.get(t.dataset.e);
      S.entries.delete(en.id); await del('entries', en.id); await dropBlob(en.photo);
      renderNode(n.id);
      break;
    }
    case 'photo': return photoMenu(n);
    case 'node-menu': {
      const k = await sheet(nameOf(n), [{ k: 'del', label: `Elimina ${isP(n) ? 'aquesta persona' : 'aquest lloc/grup'}`, danger: true }]);
      if (k !== 'del') return;
      const extra = isP(n) ? '' : ' Les persones que hi ha no s\'esborren.';
      if (!(await confirmDlg(`Eliminar «${nameOf(n)}»?`, `S'esborraran totes les seves dades, notes i fotos.${extra} No es pot desfer.`))) return;
      await deleteNode(n.id); curId = null;
      toast('Eliminat'); goBack();
      break;
    }
  }
});

function addEntry(n, { text = '', photo = null }) {
  const en = { id: uid(), node: n.id, text, photo, date: now() };
  S.entries.set(en.id, en); put('entries', en); saveNode(n);
  renderNode(n.id);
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
  } else if (k === 'rm') {
    const old = n.photo; n.photo = null; await saveNode(n); await dropBlob(old);
  } else if (k === 'emoji') {
    const r = await form('Icona', [{ name: 'emoji', label: 'Un emoji', value: n.emoji }]);
    if (!r) return;
    n.emoji = r.emoji.trim() || '📍'; await saveNode(n);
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
  await loadAll();
  toast('Còpia importada');
  route();
}
/* ---------- Escriure en text lliure → canvis proposats per Claude ---------- */
const SDK_URL = 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.14.0/+esm';
const AI_MODEL = 'claude-opus-5-5';

const OPS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['summary', 'ops'],
  properties: {
    summary: { type: 'string' },
    ops: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['type', 'target', 'name', 'alias', 'emoji', 'fields', 'text', 'other', 'label'],
        properties: {
          type: { type: 'string', enum: ['create_person', 'create_group', 'update', 'note', 'link'] },
          target: { type: 'string' }, name: { type: 'string' }, alias: { type: 'string' }, emoji: { type: 'string' },
          fields: {
            type: 'array',
            items: { type: 'object', additionalProperties: false, required: ['k', 'v'], properties: { k: { type: 'string' }, v: { type: 'string' } } },
          },
          text: { type: 'string' }, other: { type: 'string' }, label: { type: 'string' },
        },
      },
    },
  },
};

const AI_SYSTEM = `Ets l'ajudant de Gossip, una llibreta personal on l'usuari apunta el que sap de la gent que es troba (al bar, al gimnàs, a la feina…) i com es relacionen.
L'usuari t'escriu, en llenguatge natural, coses que ha vist o sentit. Converteix-ho en canvis sobre les fitxes existents.

Tipus d'operació (camp "type"); els camps que no facis servir, deixa'ls buits ("" o []):
- create_person: persona nova. "target" = una referència nova inventada ("n1", "n2"…). Omple "name" si se'n sap el nom; si no, "alias" amb com la reconeix l'usuari («el del bigoti»). "fields" amb les dades estables que se'n sàpiguen.
- create_group: lloc o grup nou. "target" = referència nova ("n3"…), "name", "emoji" (un sol emoji que el representi), "alias" amb una descripció breu si escau, "fields" (Adreça, Horari…).
- update: canvia una fitxa existent o nova ("target"). "name"/"alias" només si canvien (si no, ""). "fields": dades a afegir o corregir; si la clau ja existeix se'n substitueix el valor.
- note: afegeix una nota a la fitxa "target": "text" amb el fet o l'anècdota, ben redactat en català i en una frase o dues.
- link: relaciona "target" amb "other" (persona–lloc, persona–persona o lloc–lloc). "label" curt: el paper al lloc (cambrer, client habitual…) o la relació entre persones (germans, parella, companys de feina…). Si la relació ja existeix, torna-la a enviar només si cal canviar-ne l'etiqueta.

Regles:
- Les fitxes existents tenen referències com [p3] (persones) i [g1] (llocs i grups). Fes-les servir quan el text parli clarament d'algú que ja hi és: per nom, per com el reconeix l'usuari o pel context (lloc, relacions, dades). No dupliquis gent.
- Si dubtes de si és una persona existent, crea'n una de nova i explica el dubte al resum.
- Dades estables (professió, edat, on viu, d'on és, parella, fills, aficions, equip…) van a "fields", amb claus curtes en català i coherents amb les que ja existeixen. Fets puntuals, anècdotes o coses dites un dia concret van a "note".
- Quan sàpigues el nom d'algú que fins ara era «el del bigoti», fes un update amb "name" i conserva l'alias.
- No t'inventis res que el text no digui. No posis dades a fitxes on no toquen.
- "summary": una o dues frases en català explicant què has entès i qualsevol dubte.`;

function aiContext(focusId) {
  const ref = new Map(); let np = 0, ng = 0;
  const all = [...S.nodes.values()].sort((a, b) => a.created - b.created);
  for (const n of all) ref.set(n.id, isP(n) ? `p${++np}` : `g${++ng}`);
  const line = n => {
    const parts = [`[${ref.get(n.id)}]`];
    if (!isP(n)) parts.push(n.emoji || '📍');
    parts.push(`nom: "${n.name || ''}"`);
    if (n.alias) parts.push(`${isP(n) ? 'com el/la reconec' : 'descripció'}: "${n.alias}"`);
    const fs = n.fields.filter(f => f.k && f.v).map(f => `${f.k}=${f.v}`);
    if (fs.length) parts.push(`dades: ${fs.join('; ')}`);
    const ls = linksOf(n.id).map(x => `${ref.get(x.other.id)}${x.link.label ? ` (${x.link.label})` : ''}`);
    if (ls.length) parts.push(`relacionat amb: ${ls.join(', ')}`);
    const notes = entriesOf(n.id).filter(e => e.text).slice(0, 3).map(e => e.text.slice(0, 140).replace(/\s+/g, ' '));
    if (notes.length) parts.push(`notes recents: ${notes.map(t => `«${t}»`).join(' ')}`);
    return parts.join(' · ');
  };
  const groups = all.filter(n => !isP(n)).map(line), people = all.filter(isP).map(line);
  let txt = `Avui és ${new Date().toLocaleDateString('ca', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.\n\n`
    + `LLOCS I GRUPS:\n${groups.join('\n') || '(cap)'}\n\nPERSONES:\n${people.join('\n') || '(cap)'}\n`;
  if (focusId && ref.has(focusId)) txt += `\nL'usuari està mirant la fitxa [${ref.get(focusId)}]: si el text no diu de qui parla, probablement és d'aquesta.\n`;
  const back = new Map([...ref].map(([id, r]) => [r, id]));
  return { txt, back };
}

async function askClaude(text, focusId) {
  const { default: Anthropic } = await import(SDK_URL);
  const client = new Anthropic({ apiKey: lsGet('apiKey'), dangerouslyAllowBrowser: true });
  const { txt, back } = aiContext(focusId);
  try {
    const res = await client.beta.messages.create({
      model: AI_MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: OPS_SCHEMA } },
      system: AI_SYSTEM,
      messages: [{ role: 'user', content: `${txt}\n---\nEl que l'usuari ha escrit:\n${text}` }],
    });
    if (res.stop_reason === 'refusal') throw new Error('Claude no ha volgut processar aquest text.');
    if (res.stop_reason === 'max_tokens') throw new Error('La resposta era massa llarga. Prova amb un text més curt.');
    const out = res.content.find(b => b.type === 'text')?.text;
    if (!out) throw new Error('Resposta buida.');
    return { plan: JSON.parse(out), back };
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new Error('La clau de l\'API no és vàlida. Canvia-la al menú ⋯.');
    if (err instanceof Anthropic.PermissionDeniedError) throw new Error('Aquesta clau no té permís per fer servir el model.');
    if (err instanceof Anthropic.RateLimitError) throw new Error('Massa peticions seguides. Espera un moment i torna-ho a provar.');
    if (err instanceof Anthropic.APIConnectionError) throw new Error('No hi ha connexió amb Claude. Comprova internet.');
    if (err instanceof Anthropic.APIError) throw new Error(`Error de l'API (${err.status ?? '?'}): ${err.message}`);
    throw err;
  }
}

async function askKey() {
  const r = await form('Clau de l\'API de Claude', [{
    name: 'key', label: 'Crea-la a platform.claude.com → API keys. Només es guarda en aquest dispositiu.',
    type: 'password', value: lsGet('apiKey') || '', placeholder: 'sk-ant-…',
  }]);
  if (!r) return false;
  const k = r.key.trim();
  if (k) lsSet('apiKey', k); else { try { localStorage.removeItem('apiKey'); } catch {} }
  return !!k;
}

function describeOps(plan, back) {
  const label = new Map();
  plan.ops.forEach(o => { if (o.type.startsWith('create_')) label.set(o.target, o.name || o.alias || 'sense nom'); });
  const who = r => { const id = back.get(r); const n = id && S.nodes.get(id); return n ? nameOf(n) : label.get(r) ? `${label.get(r)} (nova)` : null; };
  const fs = o => o.fields.filter(f => f.k).map(f => `${f.k}: ${f.v}`).join(' · ');
  return plan.ops.map(o => {
    switch (o.type) {
      case 'create_person': return `➕ Persona nova: <b>${esc(o.name || o.alias || 'sense nom')}</b>${o.name && o.alias ? ` <i>(${esc(o.alias)})</i>` : ''}${fs(o) ? `<br><small>${esc(fs(o))}</small>` : ''}`;
      case 'create_group': return `➕ Lloc nou: <b>${esc(o.emoji || '📍')} ${esc(o.name || o.alias)}</b>${fs(o) ? `<br><small>${esc(fs(o))}</small>` : ''}`;
      case 'update': {
        const ch = [o.name && `nom: ${o.name}`, o.alias && `es reconeix com: ${o.alias}`, fs(o)].filter(Boolean).join(' · ');
        return who(o.target) && ch ? `✎ <b>${esc(who(o.target))}</b><br><small>${esc(ch)}</small>` : null;
      }
      case 'note': return who(o.target) && o.text ? `📝 <b>${esc(who(o.target))}</b>: ${esc(o.text)}` : null;
      case 'link': return who(o.target) && who(o.other) ? `🔗 <b>${esc(who(o.target))}</b> ↔ <b>${esc(who(o.other))}</b>${o.label ? ` <small>(${esc(o.label)})</small>` : ''}` : null;
    }
    return null;
  });
}

function applyOps(ops, back) {
  const ids = new Map(back);
  const node = r => S.nodes.get(ids.get(r));
  let n = 0;
  for (const o of ops.filter(o => o.type.startsWith('create_'))) {
    const kind = o.type === 'create_person' ? 'person' : 'group';
    const created = createNode(kind, {
      name: o.name.trim(), alias: o.alias.trim(),
      fields: o.fields.filter(f => f.k.trim()).map(f => ({ k: f.k.trim(), v: f.v.trim() })),
      ...(kind === 'group' ? { emoji: o.emoji.trim() || '📍' } : {}),
    });
    ids.set(o.target, created.id); n++;
  }
  for (const o of ops) {
    const t = node(o.target);
    if (!t) continue;
    if (o.type === 'update') {
      if (o.name.trim()) t.name = o.name.trim();
      if (o.alias.trim()) t.alias = o.alias.trim();
      for (const f of o.fields) {
        if (!f.k.trim()) continue;
        const cur = t.fields.find(x => norm(x.k) === norm(f.k));
        if (cur) cur.v = f.v.trim(); else t.fields.push({ k: f.k.trim(), v: f.v.trim() });
      }
      saveNode(t); n++;
    } else if (o.type === 'note' && o.text.trim()) {
      const en = { id: uid(), node: t.id, text: o.text.trim(), photo: null, date: now() };
      S.entries.set(en.id, en); put('entries', en); saveNode(t); n++;
    } else if (o.type === 'link') {
      const other = node(o.other);
      if (!other || other.id === t.id) continue;
      const ex = linksOf(t.id).find(x => x.other.id === other.id);
      if (ex) { if (o.label.trim()) { ex.link.label = o.label.trim(); put('links', ex.link); } }
      else addLink(t.id, other.id, o.label.trim());
      n++;
    }
  }
  return n;
}

async function aiDialog(focusId) {
  if (!lsGet('apiKey') && !(await askKey())) return;
  const focus = focusId && S.nodes.get(focusId);
  resetDlg();
  let state = 'write', plan = null, back = null, rows = [];
  const draft = lsGet('aiDraft') || '';
  dlg.innerHTML = `<div class="dform ai">
    <div class="row"><h3 class="grow">✍️ Què has sabut?</h3><button class="icon-btn sm" data-k="close" aria-label="Tanca">✕</button></div>
    <div class="ai-body"><textarea id="aiText" placeholder="${focus ? `Sobre ${esc(nameOf(focus))} o qui sigui…` : '«Avui al Bar Manolo el del bigoti ha dit que es diu Jordi i que és taxista. La cambrera nova és la seva neboda.»'}">${esc(draft)}</textarea></div>
    <p class="ai-msg muted"></p>
    <div class="actions"><button class="btn primary" data-k="go">Analitza</button><button class="btn ghost" data-k="close">Cancel·la</button></div></div>`;
  const body = $('.ai-body', dlg), msg = $('.ai-msg', dlg), go = $('[data-k=go]', dlg), ta = $('#aiText', dlg);
  ta.oninput = () => lsSet('aiDraft', ta.value);
  dlg.onclick = async e => {
    const k = e.target.closest('[data-k]')?.dataset.k;
    if (k === 'close') { if (state !== 'busy') dlg.close(); return; }
    if (k !== 'go' || state === 'busy') return;
    if (state === 'write') {
      const text = ta.value.trim();
      if (!text) return ta.focus();
      state = 'busy'; go.disabled = true; go.textContent = 'Pensant…'; msg.textContent = 'Claude està llegint el text i les teves fitxes…';
      try {
        ({ plan, back } = await askClaude(text, focusId));
        rows = describeOps(plan, back);
        const shown = rows.map((h, i) => h && `<label class="aiop"><input type="checkbox" data-i="${i}" checked><span>${h}</span></label>`).filter(Boolean);
        msg.textContent = '';
        body.innerHTML = `<p class="ai-sum">${esc(plan.summary)}</p>${shown.length ? `<div class="aiops">${shown.join('')}</div>` : '<p class="muted">No hi ha cap canvi a fer.</p>'}`;
        state = 'review'; go.textContent = shown.length ? 'Aplica els canvis' : 'Torna a escriure';
        if (!shown.length) state = 'empty';
      } catch (err) {
        state = 'write'; go.textContent = 'Torna-ho a provar';
        msg.textContent = err?.message || String(err);
      }
      go.disabled = false;
    } else if (state === 'empty') {
      dlg.close(); aiDialog(focusId);
    } else if (state === 'review') {
      const keep = new Set($$('.aiop input:checked', dlg).map(c => +c.dataset.i));
      const n = applyOps(plan.ops.filter((o, i) => keep.has(i)), back);
      try { localStorage.removeItem('aiDraft'); } catch {}
      dlg.close();
      toast(`${n} canvi${n === 1 ? '' : 's'} aplicat${n === 1 ? '' : 's'}`);
      route();
    }
  };
  dlg.showModal();
  ta.focus();
}

/* ---------- Tema ---------- */
const THEMES = { auto: 'Automàtic (com el sistema)', light: 'Clar', dark: 'Fosc' };
const isDark = () => document.documentElement.dataset.theme === 'dark'
  || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
function applyTheme(t) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  $('meta[name="theme-color"]').content = isDark() ? '#141716' : '#1f6f5c';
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
  const last = +lsGet('lastExport');
  const note = `Les dades només es guarden en aquest dispositiu i navegador. Fes còpies de tant en tant per no perdre-les.
    <br>Última còpia: <b>${last ? DF.format(last) : 'mai'}</b>`;
  const k = await sheet('Gossip', [
    { k: 'exp', label: '⬆︎ Exporta una còpia de seguretat' },
    { k: 'imp', label: '⬇︎ Importa una còpia' },
    { k: 'theme', label: `◐ Tema: ${THEMES[lsGet('theme') || 'auto'].split(' (')[0]}` },
    { k: 'key', label: `🔑 Clau de l'API de Claude: ${lsGet('apiKey') ? 'posada' : 'no posada'}` }], note);
  if (k === 'key') { if (await askKey()) toast('Clau desada en aquest dispositiu'); }
  if (k === 'exp') exportAll();
  if (k === 'imp') importAll();
  if (k === 'theme') themeMenu();
}

/* ---------- Mapa de relacions ---------- */
const pos = new Map();
let graphStop = null;

function renderGraph() {
  curId = null;
  app.innerHTML = `<header class="bar"><button class="icon-btn" data-act="back" aria-label="Enrere">${ICON.back}</button>
      <h2 class="grow">Mapa</h2>
      <button class="icon-btn" data-g="out" aria-label="Allunya">−</button>
      <button class="icon-btn" data-g="in" aria-label="Apropa">＋</button>
      <button class="icon-btn" data-g="fit" aria-label="Encaixa">${ICON.fit}</button></header>
    <canvas id="cv"></canvas>
    ${S.nodes.size ? '' : '<p class="empty graph-empty">Encara no hi ha ningú al mapa.</p>'}`;
  const cv = $('#cv'), ctx = cv.getContext('2d'), bar = $('.bar');
  const cs = getComputedStyle(document.documentElement);
  const C = Object.fromEntries(['fg', 'muted', 'line', 'acc', 'acc-soft', 'card', 'bg'].map(k => [k, cs.getPropertyValue('--' + k).trim()]));
  const dark = isDark();

  const N = [...S.nodes.values()].map(n => {
    const p = pos.get(n.id);
    return { n, x: p?.x ?? (Math.random() - .5) * 400, y: p?.y ?? (Math.random() - .5) * 400, vx: 0, vy: 0, r: isP(n) ? 20 : 26, img: null, fixed: false, label: nameOf(n) };
  });
  const idx = new Map(N.map(o => [o.n.id, o]));
  const E = [...S.links.values()].map(l => ({ a: idx.get(l.a), b: idx.get(l.b), label: l.label })).filter(e => e.a && e.b);
  for (const o of N) if (!pos.has(o.n.id)) {
    const e = E.find(e => (e.a === o && pos.has(e.b.n.id)) || (e.b === o && pos.has(e.a.n.id)));
    if (e) { const m = e.a === o ? e.b : e.a; o.x = m.x + (Math.random() - .5) * 80; o.y = m.y + (Math.random() - .5) * 80; }
  }
  N.forEach(o => { if (o.n.photo) blobURL(o.n.photo).then(u => { if (!u) return; const im = new Image(); im.onload = () => { o.img = im; draw(); }; im.src = u; }); });

  const view = { x: 0, y: 0, k: 1 };
  let W = 0, H = 0, dpr = 1, raf = 0, dead = false, alpha = 1, drag = null, pinch = null, moved = false;
  const ptrs = new Map();

  function tick() {
    for (let i = 0; i < N.length; i++) {
      const a = N[i];
      for (let j = i + 1; j < N.length; j++) {
        const b = N[j];
        let dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
        if (d2 > 360000) continue;
        if (d2 < 1) { dx = Math.random() - .5; dy = Math.random() - .5; d2 = 1; }
        const d = Math.sqrt(d2), f = 2600 / d2 * alpha;
        dx /= d; dy /= d;
        a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f;
      }
    }
    for (const e of E) {
      const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y, d = Math.hypot(dx, dy) || 1;
      const target = isP(e.a.n) && isP(e.b.n) ? 90 : 120;
      const f = (d - target) * 0.05 * alpha, ux = dx / d, uy = dy / d;
      e.a.vx += ux * f; e.a.vy += uy * f; e.b.vx -= ux * f; e.b.vy -= uy * f;
    }
    for (const o of N) {
      o.vx -= o.x * 0.006 * alpha; o.vy -= o.y * 0.006 * alpha;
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

  function shape(o) {
    ctx.beginPath();
    if (isP(o.n)) ctx.arc(o.x, o.y, o.r, 0, Math.PI * 2);
    else if (ctx.roundRect) ctx.roundRect(o.x - o.r, o.y - o.r, o.r * 2, o.r * 2, 10);
    else ctx.rect(o.x - o.r, o.y - o.r, o.r * 2, o.r * 2);
  }
  function draw() {
    if (!W) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);
    ctx.lineWidth = 1.5; ctx.strokeStyle = C.line;
    ctx.beginPath();
    for (const e of E) { ctx.moveTo(e.a.x, e.a.y); ctx.lineTo(e.b.x, e.b.y); }
    ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (view.k > 0.55) {
      ctx.font = '10px system-ui, sans-serif'; ctx.fillStyle = C.muted;
      for (const e of E) if (e.label) ctx.fillText(e.label.slice(0, 22), (e.a.x + e.b.x) / 2, (e.a.y + e.b.y) / 2 - 6);
    }
    for (const o of N) {
      ctx.save(); shape(o);
      if (isP(o.n)) { const h = hue(o.n.id); ctx.fillStyle = dark ? `hsl(${h} 42% 30%)` : `hsl(${h} 42% 84%)`; }
      else ctx.fillStyle = C['acc-soft'];
      ctx.fill();
      if (o.img) {
        ctx.clip();
        const s = Math.max(o.r * 2 / o.img.width, o.r * 2 / o.img.height);
        ctx.drawImage(o.img, o.x - o.img.width * s / 2, o.y - o.img.height * s / 2, o.img.width * s, o.img.height * s);
      } else if (isP(o.n)) {
        const h = hue(o.n.id), t = o.n.name?.trim();
        ctx.fillStyle = dark ? `hsl(${h} 45% 86%)` : `hsl(${h} 45% 26%)`;
        ctx.font = 'bold 14px system-ui, sans-serif';
        ctx.fillText(t ? t.split(/\s+/).map(w => [...w][0]).slice(0, 2).join('').toUpperCase() : '?', o.x, o.y + 1);
      } else {
        ctx.font = '24px system-ui, sans-serif';
        ctx.fillText(o.n.emoji || '📍', o.x, o.y + 2);
      }
      ctx.restore();
      if (!isP(o.n)) { shape(o); ctx.strokeStyle = C.acc; ctx.lineWidth = 2; ctx.stroke(); }
      if (view.k > 0.35) {
        ctx.font = `${isP(o.n) ? '' : 'bold '}12px system-ui, sans-serif`;
        const txt = o.label.length > 20 ? o.label.slice(0, 19) + '…' : o.label;
        ctx.lineWidth = 3; ctx.strokeStyle = C.bg; ctx.strokeText(txt, o.x, o.y + o.r + 12);
        ctx.fillStyle = C.fg; ctx.fillText(txt, o.x, o.y + o.r + 12);
      }
    }
  }
  function size() {
    dpr = devicePixelRatio || 1;
    const top = bar.getBoundingClientRect().bottom;
    W = innerWidth; H = innerHeight - top;
    cv.style.top = top + 'px'; cv.style.height = H + 'px';
    cv.width = W * dpr; cv.height = H * dpr;
    draw();
  }
  function fit() {
    if (!N.length) { view.x = W / 2; view.y = H / 2; return draw(); }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const o of N) { x0 = Math.min(x0, o.x - o.r); y0 = Math.min(y0, o.y - o.r); x1 = Math.max(x1, o.x + o.r); y1 = Math.max(y1, o.y + o.r + 18); }
    const pad = 30;
    view.k = Math.min((W - pad * 2) / (x1 - x0), (H - pad * 2) / (y1 - y0), 1.6);
    view.x = W / 2 - (x0 + x1) / 2 * view.k; view.y = H / 2 - (y0 + y1) / 2 * view.k;
    draw();
  }
  const toWorld = (sx, sy) => ({ x: (sx - view.x) / view.k, y: (sy - view.y) / view.k });
  function zoomAt(sx, sy, k) {
    k = Math.max(0.15, Math.min(4, k));
    const w = toWorld(sx, sy);
    view.k = k; view.x = sx - w.x * k; view.y = sy - w.y * k; draw();
  }
  function hit(w) {
    for (let i = N.length - 1; i >= 0; i--) { const o = N[i]; if (Math.hypot(o.x - w.x, o.y - w.y) < o.r + 6) return o; }
    return null;
  }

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
    if (Math.hypot(e.offsetX - drag.sx, e.offsetY - drag.sy) > 5) moved = true;
    if (!moved) return;
    if (drag.node) { const w = toWorld(e.offsetX, e.offsetY); drag.node.x = w.x; drag.node.y = w.y; kick(0.25); }
    else { view.x = drag.vx + e.offsetX - drag.sx; view.y = drag.vy + e.offsetY - drag.sy; draw(); }
  });
  const up = e => {
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = null;
    if (drag?.node) {
      drag.node.fixed = false;
      if (!moved && e.type === 'pointerup') { savePos(); location.hash = '#/n/' + drag.node.n.id; }
    }
    drag = null;
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', e => { e.preventDefault(); zoomAt(e.offsetX, e.offsetY, view.k * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  bar.addEventListener('click', e => {
    const g = e.target.closest('[data-g]')?.dataset.g;
    if (g === 'in') zoomAt(W / 2, H / 2, view.k * 1.3);
    if (g === 'out') zoomAt(W / 2, H / 2, view.k / 1.3);
    if (g === 'fit') fit();
  });

  const fresh = N.some(o => !pos.has(o.n.id));
  size();
  if (fresh) { for (let i = 0; i < 220; i++) tick(); alpha = Math.min(alpha, 0.15); }
  else alpha = 0.05;
  fit(); kick(alpha);
  addEventListener('resize', size);
  graphStop = () => { dead = true; cancelAnimationFrame(raf); savePos(); removeEventListener('resize', size); };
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
  else if (a === 'mapa') renderGraph();
  else { curId = null; renderHome(); scrollTo(0, lastRoute === '/' ? scrollY : homeScroll); }
  lastRoute = h;
}
addEventListener('hashchange', () => { inApp = true; route(); });

(async function init() {
  try {
    db = await openDB();
    await loadAll();
  } catch (err) {
    app.innerHTML = `<p class="empty">No s'ha pogut obrir la base de dades local (${esc(err?.message || err)}).<br>Prova en un navegador que no sigui en mode privat.</p>`;
    return;
  }
  navigator.storage?.persist?.();
  route();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
