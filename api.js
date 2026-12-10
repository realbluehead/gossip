/* API per a automatitzacions (la skill /gossip de Claude): window.gossipAPI.
   Fa servir les mateixes funcions que la interfície, així que tot passa pel diari d'accions,
   els permisos de lectura/edició i la sincronització amb el núvol. Sempre retorna dades simples (JSON). */
window.gossipAPI = {
  version: VERSION,
  // Obre el diari pel nom (sense distingir majúscules ni accents). Retorna un resum.
  async open(name) {
    const want = norm(name.trim());
    const d = [...S.diaries.values()].find(x => norm(x.name) === want)
      || [...S.diaries.values()].find(x => norm(x.name).includes(want));
    if (!d) throw new Error('No hi ha cap diari «' + name + '». Diaris: ' + [...S.diaries.values()].map(x => x.name).join(', '));
    if (!canEdit(d.id)) throw new Error('El diari «' + d.name + '» és només de lectura');
    location.hash = '#/d/' + d.id;
    await openDiary(d.id);
    return { diary: d.name, nodes: S.nodes.size, links: S.links.size, notes: S.entries.size };
  },
  // Crea un diari meu (si ja n'hi ha un amb el mateix nom, no en fa cap de nou) i l'obre
  async createDiary(name, color = '#3a7bd5') {
    let d = [...S.diaries.values()].find(x => norm(x.name) === norm(name.trim()));
    if (!d) {
      d = { id: uid(), name: name.trim(), color, owner: myUid || null, ownerEmail: myEmail || '', public: false, editors: [], readers: [], created: now() };
      S.diaries.set(d.id, d); await put('diaries', d);
    }
    return this.open(d.name);
  },
  diaries: () => [...S.diaries.values()].map(d => ({ name: d.name, role: roleOf(d) })),
  // Estat del diari obert, compacte, per decidir què és nou i què ja existeix
  state() {
    const out = [];
    for (const n of S.nodes.values()) {
      out.push({
        id: n.id, kind: n.kind === 'person' ? 'persona' : 'lloc', name: n.name || '', alias: n.alias || '',
        fields: Object.fromEntries(n.fields.map(f => [f.k, f.v])),
        tags: n.tags || [],
        ...(n.type ? { type: n.type } : {}), ...(n.floors ? { floors: floorsText(n) } : {}),
        links: linksOf(n.id).map(({ link, other }) => (other.name || other.alias || other.id) + (link.label ? ' (' + link.label + (link.unit ? ' ' + unitName(isEscala(other) ? other : n, link.unit) : '') + ')' : '')),
        notes: entriesOf(n.id).slice(0, 5).map(e => e.text).filter(Boolean),
      });
    }
    return out;
  },
  // Aplica una llista d'operacions. Les fitxes es poden referenciar per «ref» (definida en un op node), id o nom/àlies.
  //  { op:'node', ref, kind:'person'|'group', name, alias? }   crea la fitxa si no existeix (per nom o àlies); si existeix, la reaprofita
  //  { op:'alias', node, alias }                                posa o canvia el «com el reconec» / descripció del lloc
  //  { op:'rename', node, name }
  //  { op:'field', node, k, v }                                 dada clau: valor (si la clau ja hi és, la substitueix)
  //  { op:'note', node, text, todo? }                           nota (el que n'has sabut); todo:true = pendent («pregunta-li…»), amb due:'AAAA-MM-DD' opcional (si no, es dedueix del text: «dijous», «demà»…). «@Nom» menciona una altra fitxa
  //  { op:'link', a, b, label }                                 relació; si ja existeix i l'etiqueta canvia, l'actualitza
  //  { op:'link', a, b, label, unit }                          unit: porta d'una escala («2n 1a»)
  //  { op:'escala', node, floors }                             converteix un lloc en escala de veïns amb pisos i portes
  //  { op:'tag', node, tag | tags:[] }                       etiquetes de la fitxa (#candidat, #futbol…)
  //  { op:'merge', node, into }                                fusiona dues fitxes que són la mateixa (queda «into»)
  async apply(ops) {
    const refs = {}, log = [];
    const find = key => {
      if (!key) return null;
      if (refs[key]) return refs[key];
      if (S.nodes.has(key)) return S.nodes.get(key);
      const q = norm(String(key).trim());
      return [...S.nodes.values()].find(n => norm(n.name || '') === q)
        || [...S.nodes.values()].find(n => n.alias && norm(n.alias) === q) || null;
    };
    for (const o of ops) {
      try {
        if (o.op === 'node') {
          // només pel nom: buscar per l'àlies faria que dues fitxes amb la mateixa descripció es fusionessin
          let n = o.name ? find(o.name) : (o.alias && find(o.alias));
          if (n) log.push('= ' + nameOf(n));
          else {
            n = createNode(o.kind === 'group' ? 'group' : 'person', { name: o.name || '', alias: o.alias || '', ...(o.emoji ? { emoji: o.emoji } : {}) });
            log.push('+ ' + (o.kind === 'group' ? 'lloc ' : 'persona ') + nameOf(n));
          }
          if (o.ref) refs[o.ref] = n;
          continue;
        }
        const n = find(o.node || o.a);
        if (!n) { log.push('! no trobo «' + (o.node || o.a) + '»'); continue; }
        if (o.op === 'alias') {
          const old = n.alias; n.alias = o.alias; await saveNode(n);
          logAct({ type: 'alias', node: n.id, text: o.alias, old });
          log.push('~ ' + nameOf(n) + ': ' + o.alias);
        } else if (o.op === 'rename') {
          const old = n.name; n.name = o.name; await saveNode(n);
          logAct({ type: 'rename', node: n.id, name: o.name, old: old || n.alias || '' });
          log.push('~ ' + (old || '?') + ' → ' + o.name);
        } else if (o.op === 'field') {
          const cur = n.fields.find(f => norm(f.k) === norm(o.k));
          if (cur && cur.v.trim() === String(o.v).trim()) { log.push('= ' + nameOf(n) + ' · ' + o.k); continue; }
          setField(n, o.k, String(o.v));
          log.push('· ' + nameOf(n) + ' · ' + o.k + ': ' + o.v);
        } else if (o.op === 'note') {
          if (entriesOf(n.id).some(e => norm(e.text || '') === norm(o.text))) { log.push('= nota repetida'); continue; }
          addEntry(n, { text: o.text, todo: !!o.todo }, false);
          if (o.todo && o.due) { const en = [...S.entries.values()].filter(e => e.node === n.id).sort((a, b) => b.date - a.date)[0]; en.due = new Date(o.due + 'T12:00').getTime(); await put('entries', en); }
          log.push((o.todo ? '⏰ ' : '✎ ') + nameOf(n) + ': ' + o.text.slice(0, 60));
        } else if (o.op === 'link') {
          const b = find(o.b);
          if (!b) { log.push('! no trobo «' + o.b + '»'); continue; }
          let ex = linksOf(n.id).find(x => x.other.id === b.id);
          if (ex) {
            if (o.label && ex.link.label !== o.label) {
              const old = ex.link.label; ex.link.label = o.label; await put('links', ex.link);
              logAct({ type: 'link-label', node: n.id, other: b.id, text: o.label, old, link: ex.link.id });
              log.push('~ ' + nameOf(n) + ' ↔ ' + nameOf(b) + ': ' + o.label);
            } else log.push('= ' + nameOf(n) + ' ↔ ' + nameOf(b));
          } else {
            addLink(n.id, b.id, o.label || '');
            log.push('↔ ' + nameOf(n) + ' ↔ ' + nameOf(b) + (o.label ? ' (' + o.label + ')' : ''));
            ex = linksOf(n.id).find(x => x.other.id === b.id);
          }
          if (o.unit && ex) {
            // porta d'una escala: «2n 1a» (el nom del pis i la porta, com surten a floors)
            const e = isEscala(b) ? b : isEscala(n) ? n : null;
            const u = e && unitKeys(e).find(x => norm(x.name) === norm(o.unit));
            if (!u) log.push('! «' + o.unit + '» no és cap porta de ' + (e ? nameOf(e) : 'cap escala'));
            else if (ex.link.unit !== u.key) { await setUnit(ex.link, u.key); log.push('🚪 ' + nameOf(n) + ' → ' + u.name); }
          }
        } else if (o.op === 'escala') {
          // { op:'escala', node, floors: "4t: 1a, 2a\n3r: 1a, 2a\n…" }  el lloc passa a ser una escala de veïns amb aquests pisos (de dalt a baix)
          if (isP(n)) { log.push('! ' + nameOf(n) + ' és una persona'); continue; }
          await setPlaceType(n, 'escala');
          if (o.floors) { n.floors = parseFloors(o.floors, floorsOf(n)); await saveNode(n); logAct({ type: 'floors', node: n.id, text: `${n.floors.length} pisos · ${unitKeys(n).length} portes` }); }
          log.push('🏢 ' + nameOf(n) + ': ' + floorsOf(n).length + ' pisos, ' + unitKeys(n).length + ' portes');
        } else if (o.op === 'tag') {
          // { op:'tag', node, tag }  (o tags: [..]) etiqueta la fitxa: #candidat, #futbol…
          const add = addTags(n, [].concat(o.tags || o.tag || []));
          log.push((add.length ? '# ' : '= ') + nameOf(n) + ' ' + [].concat(o.tags || o.tag || []).map(t => '#' + cleanTag(t)).join(' '));
        } else if (o.op === 'merge') {
          // { op:'merge', node, into }: «node» i «into» són la mateixa fitxa; queda «into»
          const into = find(o.into);
          if (!into) { log.push('! no trobo «' + o.into + '»'); continue; }
          const nm = nameOf(n); await mergeNodes(n, into);
          log.push('⇄ ' + nm + ' → ' + nameOf(into));
        } else log.push('! operació desconeguda: ' + o.op);
      } catch (e) { log.push('! ' + (e.message || e)); }
    }
    route();
    try { (await startCloud())?.flush(); } catch {}
    return log;
  },
  // Quants canvis queden per pujar al núvol (0 = tot desat) i si hi ha error
  async cloud() {
    if (!syncOn()) return { signedIn: false };
    const m = await startCloud();
    return { signedIn: true, pending: m.pending(), error: m.state.error };
  },
};
