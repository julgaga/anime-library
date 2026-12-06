// ---------- Mises en page de l'accueil ----------
// Dix façons de dessiner la bibliothèque, plus « Classique » (l'accueil
// historique, dans index.html). Chaque mise en page ne fait que dessiner :
// ses boutons portent un data-act que le gestionnaire unique en bas de ce
// fichier relie aux fonctions déjà présentes dans renderer.js. Les panneaux
// (fiche, lecteur, Paramètres, carnet, Anime-Sama…) restent communs à toutes.
//
// Chargé après renderer.js : on y lit library, settings, activeFilter,
// sortMode, searchTerm, activeTag, et on appelle ses fonctions.

const LAYOUTS = [
  { id: 'classique', name: 'Classique', desc: 'La mise en page historique de Shelf : barre latérale et grille d\'affiches.' },
  { id: 'vitrine', name: 'Vitrine', desc: 'Une série en grand pour reprendre tout de suite, puis tes rangées.' },
  { id: 'rail', name: 'Rail + liste', desc: 'Une colonne d\'icônes et ta collection en tableau détaillé.' },
  { id: 'bento', name: 'Bento', desc: 'Des tuiles de toutes tailles : reprises, chiffres et affiches.' },
  { id: 'split', name: 'Liste / détail', desc: 'Tes séries à gauche, la série choisie et ses épisodes à droite.' },
  { id: 'droite', name: 'Panneau à droite', desc: 'Une grille d\'affiches, ton profil et tes reprises sur le côté.' },
  { id: 'etagere', name: 'Étagère', desc: 'Tes séries rangées comme des livres, et un dock en bas.' },
  { id: 'carrousel', name: 'Carrousel', desc: 'Une série à la fois, au centre, que tu fais défiler.' },
  { id: 'dense', name: 'Compact', desc: 'Un maximum d\'affiches à l\'écran, tout se pilote au clavier (Ctrl K).' },
  { id: 'kanban', name: 'Colonnes', desc: 'Tes séries rangées par statut : en cours, à commencer, terminées, films.' },
  { id: 'anneaux', name: 'Anneaux', desc: 'Ta progression en anneaux et une séance du jour toute prête.' },
];

const layoutState = { splitId: null, carIndex: 0 };

function currentLayout() {
  const id = settings.layout || 'classique';
  return LAYOUTS.some((l) => l.id === id) ? id : 'classique';
}

// ---------- Données communes ----------

function layoutTint(title) {
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  return 't' + (hash % 6);
}

function layoutStatus(watched, total, kind) {
  if (kind === 'movie') return 'movie';
  if (total > 0 && watched === total) return 'done';
  if (watched > 0) return 'inprogress';
  return 'unstarted';
}

function layoutInfo(show) {
  const { total, watched, pct } = showProgress(show);
  const next = nextEpisodeFor(show);
  const idx = next ? show.episodes.indexOf(next) : -1;
  return {
    id: show.id,
    title: show.title,
    poster: show.poster ? fileUrl(show.poster) : null,
    tint: layoutTint(show.title),
    watched,
    total,
    pct,
    size: formatBytes(show.totalSizeBytes),
    kind: show.kind,
    status: layoutStatus(watched, total, show.kind),
    activity: lastActivity(show),
    next: next ? { path: next.path, code: episodeCode(next, idx), name: next.name || '', resume: next.resumeSec || 0 } : null,
    episodes: show.episodes.map((e, i) => ({
      path: e.path,
      code: episodeCode(e, i),
      name: e.name || '',
      state: e.watched ? 'Vu' : (e.resumeSec > 0 ? `En cours · ${formatTimecode(e.resumeSec)}` : 'À voir'),
    })),
  };
}

function layoutModel() {
  const all = Object.values(library.shows);
  const infos = all.map(layoutInfo);
  const byId = new Map(infos.map((s) => [s.id, s]));
  const visible = visibleShows().map((s) => byId.get(s.id));
  const continueList = infos
    .filter((s) => s.total > 0 && s.watched < s.total
      && (s.watched > 0 || library.shows[s.id].episodes.some((e) => e.resumeSec > 0 && !e.watched)))
    .sort((a, b) => b.activity - a.activity)
    .slice(0, 10);
  const name = (settings.userName || '').trim();
  return {
    demo: false,
    empty: all.length === 0,
    shows: visible,
    all: infos,
    continue: continueList,
    stats: {
      series: all.length,
      watched: infos.reduce((n, s) => n + s.watched, 0),
      total: infos.reduce((n, s) => n + s.total, 0),
      size: formatBytes(all.reduce((n, s) => n + (s.totalSizeBytes || 0), 0)),
    },
    filter: activeFilter,
    sort: sortMode,
    search: searchTerm,
    tags: allTags().map(([t]) => t),
    activeTag,
    folders: library.watchFolders.slice(),
    user: { name: name || 'Profil', initial: name ? name[0].toUpperCase() : '·' },
  };
}

// Bibliothèque fictive pour l'aperçu de quelqu'un qui n'a encore rien ajouté.
function layoutDemoModel() {
  const raw = [
    ['Frieren', 14, 28, 13.4, 'inprogress'], ['One Piece', 69, 199, 41.0, 'inprogress'],
    ['Dr. Stone', 24, 37, 9.5, 'inprogress'], ['Oshi no Ko', 0, 24, 8.2, 'unstarted'],
    ['Chainsmoker Cat', 0, 7, 2.0, 'unstarted'], ['Re:Zero', 0, 26, 10.1, 'unstarted'],
    ['Darling in the FranXX', 24, 24, 10.1, 'done'], ['Miss Nagatoro', 18, 18, 3.8, 'done'],
    ['Your Name', 0, 1, 1.8, 'movie'], ['Spy × Family', 0, 25, 9.0, 'unstarted'],
  ];
  const infos = raw.map(([title, watched, total, go, status], i) => ({
    id: 'demo' + i, title, poster: null, tint: layoutTint(title), watched, total,
    pct: Math.round((watched / total) * 100), size: `${go.toFixed(1)} Go`,
    kind: status === 'movie' ? 'movie' : 'series', status, activity: 100 - i,
    next: watched < total ? { path: '', code: `E${String(watched + 1).padStart(2, '0')}`, name: `Épisode ${watched + 1}`, resume: 0 } : null,
    episodes: Array.from({ length: Math.min(total, 12) }, (_, k) => ({
      path: '', code: `E${String(k + 1).padStart(2, '0')}`, name: `Épisode ${k + 1}`,
      state: k < watched ? 'Vu' : (k === watched ? 'En cours · 12:04' : 'À voir'),
    })),
  }));
  return {
    demo: true, empty: false, shows: infos, all: infos,
    continue: infos.filter((s) => s.status === 'inprogress'),
    stats: { series: 10, watched: 149, total: 389, size: '109.0 Go' },
    filter: 'all', sort: 'title', search: '', tags: ['Fantasy', 'Action'], activeTag: null,
    folders: ['D:\\Animes'], user: { name: 'Toi', initial: 'T' },
  };
}

// ---------- Petits morceaux réutilisés ----------

const FILTERS = [['all', 'Tout'], ['inprogress', 'En cours'], ['unstarted', 'Jamais commencées'], ['done', 'Terminées'], ['movie', 'Films']];
const STATUS_LABEL = { inprogress: 'En cours', unstarted: 'Jamais commencées', done: 'Terminées', movie: 'Films' };
const SORTS = [['title', 'Titre (A→Z)'], ['recent', 'Vus récemment'], ['progress', 'Progression'], ['remaining', 'Épisodes restants'], ['size', 'Taille'], ['rating', 'Note']];

const h = (v) => escapeHtml(String(v == null ? '' : v));

function art(s, cls = '') {
  return s.poster
    ? `<div class="art ${cls}" style="background-image:url(&quot;${s.poster}&quot;)"></div>`
    : `<div class="art ${cls} ${s.tint}"></div>`;
}

function filterButtons(m, cls, short) {
  return FILTERS.map(([f, label]) => {
    const text = short && f === 'unstarted' ? 'Jamais' : (short && f === 'done' ? 'Terminées' : label);
    return `<button class="${cls}${m.filter === f ? ' on' : ''}" data-act="filter" data-f="${f}">${text}</button>`;
  }).join('');
}

function sortSelect(m, cls = 'lay-select') {
  return `<select class="${cls}" data-act="sort" aria-label="Trier">${SORTS.map(([v, l]) => `<option value="${v}"${m.sort === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
}

function searchBox(m, cls = 'lay-search', placeholder = 'Chercher dans ta collection…') {
  return `<label class="${cls}">${icon('search')}<input data-act="search" value="${h(m.search)}" placeholder="${placeholder}" spellcheck="false" /></label>`;
}

function avatar(m, cls = 'lay-avatar') {
  return `<button class="${cls}" data-act="profile" title="Profil et statistiques">${h(m.user.initial)}</button>`;
}

function iconBtn(act, ic, title, cls = 'lay-ibtn') {
  return `<button class="${cls}" data-act="${act}" title="${title}" aria-label="${title}">${icon(ic)}</button>`;
}

// Les outils de Shelf, présents dans chaque mise en page.
function toolButtons(cls = 'lay-ibtn') {
  return iconBtn('notebook', 'book', 'Mon carnet', cls)
    + iconBtn('franime', 'download', 'Anime-Sama', cls)
    + iconBtn('palette', 'command', 'Toutes les commandes (Ctrl K)', cls)
    + iconBtn('settings', 'settings', 'Paramètres', cls);
}

function progressBar(pct, cls = 'lay-bar') {
  return `<div class="${cls}"><div style="width:${Math.max(pct, pct > 0 ? 2 : 0)}%"></div></div>`;
}

function statsText(m) {
  return `${m.stats.series} séries · ${m.stats.watched}/${m.stats.total} ép. · ${m.stats.size}`;
}

function emptyBlock(m) {
  if (m.empty) {
    return `<div class="lay-empty"><p>Ta bibliothèque est vide.</p><span>Ajoute le dossier où sont rangés tes animés : chaque sous-dossier deviendra une série.</span><button class="lay-primary" data-act="addFolder">${icon('plus')} Ajouter un dossier</button></div>`;
  }
  if (m.shows.length === 0) return '<div class="lay-empty"><p>Aucune série ne correspond.</p><span>Change de filtre ou de recherche.</span></div>';
  return '';
}

function playLabel(s) {
  if (!s.next) return 'Revoir';
  return s.watched > 0 || s.next.resume ? `Reprendre ${s.next.code}` : `Commencer ${s.next.code}`;
}

// ---------- 1. Vitrine ----------

function layoutVitrine(m) {
  const hero = m.continue[0] || m.shows[0];
  const heroHtml = hero ? `
    <section class="v-hero">
      ${art(hero, 'v-hero-art')}
      <div class="v-hero-shade"></div>
      <div class="v-hero-body">
        <span class="lay-kicker">${hero.next ? `${hero.watched > 0 ? 'REPRENDRE' : 'COMMENCER'} · ${h(hero.next.code)}` : 'TERMINÉE'}</span>
        <h1>${h(hero.title)}</h1>
        ${progressBar(hero.pct, 'lay-bar v-hero-bar')}
        <div class="v-hero-btns">
          <button class="lay-primary" data-act="play" data-id="${h(hero.id)}">${icon('play')} ${h(playLabel(hero))}</button>
          <button class="lay-ghost" data-act="open" data-id="${h(hero.id)}">Fiche</button>
        </div>
      </div>
      <div class="v-hero-stats">
        <div><b>${m.stats.series}</b>séries</div>
        <div><b>${m.stats.watched}/${m.stats.total}</b>épisodes vus</div>
        <div><b>${h(m.stats.size)}</b>sur le disque</div>
      </div>
    </section>` : '';
  const card = (s) => `
    <button class="v-card" data-act="open" data-id="${h(s.id)}">
      <div class="v-thumb">${art(s)}<span class="lay-badge">${s.watched}/${s.total}</span><div class="v-line" style="width:${Math.max(s.pct, 2)}%"></div></div>
      <span class="v-title">${h(s.title)}</span>
      <span class="lay-mono">${s.pct}% vu · ${h(s.size)}</span>
    </button>`;
  return `
    <header class="v-head">
      <span class="lay-brand">SHELF</span>
      <nav class="v-nav">${filterButtons(m, 'v-link')}</nav>
      <div class="lay-grow"></div>
      ${searchBox(m, 'lay-search v-search', 'Chercher…')}
      ${toolButtons()}
      ${avatar(m)}
    </header>
    <div class="lay-scroll v-scroll">
      ${m.empty ? emptyBlock(m) : heroHtml}
      ${m.continue.length > 1 ? `
      <section class="v-row">
        <div class="v-row-head"><h2>À continuer</h2>
          <button class="lay-link" data-act="session">Dose du jour</button><span class="lay-dot">·</span><button class="lay-link" data-act="random">Surprends-moi</button>
        </div>
        <div class="v-strip">${m.continue.slice(1).map(card).join('')}</div>
      </section>` : ''}
      ${m.empty ? '' : `
      <section class="v-row">
        <div class="v-row-head"><h2>Ta collection</h2><span class="lay-muted">${m.shows.length} série(s)</span><div class="lay-grow"></div>${sortSelect(m)}</div>
        ${m.shows.length ? `<div class="v-grid">${m.shows.map(card).join('')}</div>` : emptyBlock(m)}
      </section>`}
    </div>`;
}

// ---------- 2. Rail + liste ----------

function layoutRail(m) {
  const row = (s) => `
    <div class="r-row" data-act="open" data-id="${h(s.id)}">
      ${art(s, 'r-art')}
      <span class="r-title">${h(s.title)}</span>
      <div class="r-prog">${progressBar(s.pct)}<span class="lay-mono">${s.pct}%</span></div>
      <span class="lay-mono">${s.watched} / ${s.total}</span>
      <span class="lay-mono lay-muted">${h(s.size)}</span>
      <button class="lay-outline" data-act="play" data-id="${h(s.id)}">${icon('play')} Lire</button>
    </div>`;
  return `
    <aside class="r-rail">
      <span class="r-logo">S</span>
      <div class="r-gap"></div>
      ${iconBtn('home', 'shelf', 'Bibliothèque', 'r-ibtn on')}
      ${iconBtn('notebook', 'book', 'Mon carnet', 'r-ibtn')}
      ${iconBtn('franime', 'download', 'Anime-Sama', 'r-ibtn')}
      ${iconBtn('rescan', 'refresh', 'Rescanner les dossiers', 'r-ibtn')}
      ${iconBtn('palette', 'command', 'Toutes les commandes (Ctrl K)', 'r-ibtn')}
      <div class="lay-grow"></div>
      ${iconBtn('settings', 'settings', 'Paramètres', 'r-ibtn')}
      ${avatar(m)}
    </aside>
    <main class="r-main lay-scroll">
      <div class="r-head">
        <h1>Bibliothèque</h1>
        <span class="lay-mono lay-muted">${statsText(m)}</span>
        <div class="lay-grow"></div>
        ${searchBox(m, 'lay-search r-search', 'Chercher… (Ctrl K pour les commandes)')}
        <button class="lay-primary" data-act="addFolder">${icon('plus')} Dossier</button>
      </div>
      <div class="r-bar">
        <div class="lay-seg">${filterButtons(m, 'lay-seg-btn')}</div>
        <div class="lay-grow"></div>
        ${sortSelect(m)}
      </div>
      ${m.shows.length ? `
      <div class="r-table">
        <div class="r-row r-th"><span></span><span>TITRE</span><span>PROGRESSION</span><span>ÉPISODES</span><span>TAILLE</span><span></span></div>
        ${m.shows.map(row).join('')}
      </div>` : emptyBlock(m)}
    </main>`;
}

// ---------- 3. Bento ----------

function layoutBento(m) {
  const [a, b] = m.continue;
  const posters = m.shows.filter((s) => s !== a && s !== b);
  const featured = posters.slice(0, 4);
  const rest = posters.slice(4);
  const heroTile = (s, cls) => `
    <div class="b-tile ${cls}" data-act="open" data-id="${h(s.id)}">
      ${art(s, 'b-bg')}<div class="b-shade"></div>
      <div class="b-in">
        <span class="lay-kicker">${s.watched > 0 ? 'REPRENDRE' : 'COMMENCER'}</span>
        <span class="b-name">${h(s.title)}</span>
        <span class="lay-mono">${s.next ? h(s.next.code) : ''} · ${s.watched}/${s.total}</span>
        ${cls === 'b-big' ? `<button class="lay-primary" data-act="play" data-id="${h(s.id)}">${icon('play')} ${h(playLabel(s))}</button>` : progressBar(s.pct)}
      </div>
    </div>`;
  const poster = (s, cls = '') => `
    <div class="b-tile b-poster ${cls}" data-act="open" data-id="${h(s.id)}">
      ${art(s, 'b-bg')}<div class="b-shade"></div>
      <span class="lay-badge b-count">${s.watched}/${s.total}</span>
      <span class="b-ptitle">${h(s.title)}</span>
    </div>`;
  const pct = m.stats.total ? Math.round((m.stats.watched / m.stats.total) * 100) : 0;
  return `
    <header class="b-head">
      <span class="lay-brand">SHELF</span>
      ${searchBox(m, 'lay-search b-search')}
      <button class="lay-primary" data-act="addFolder">${icon('plus')} Ajouter un dossier</button>
      ${toolButtons()}
      ${avatar(m)}
    </header>
    <div class="lay-scroll b-scroll">
      ${m.empty ? emptyBlock(m) : `
      <div class="b-grid">
        ${a ? heroTile(a, 'b-big') : ''}
        ${b ? heroTile(b, 'b-mid') : ''}
        <div class="b-tile b-stat"><span>Séries</span><b class="lay-accent">${m.stats.series}</b></div>
        <div class="b-tile b-stat"><span>Sur le disque</span><b>${h(m.stats.size)}</b></div>
        ${featured.map((s) => poster(s, 'b-tall')).join('')}
        <div class="b-tile b-wide b-progress"><span>Épisodes vus · ${m.stats.watched} / ${m.stats.total}</span>${progressBar(pct, 'lay-bar b-fat')}</div>
        <div class="b-tile b-wide b-actions">
          <button data-act="session">Dose du jour</button><button data-act="random">Surprends-moi</button>
          <button data-act="organise">Ranger</button><button data-act="rescan">Rescanner</button>
        </div>
      </div>
      <div class="b-filters"><div class="lay-seg">${filterButtons(m, 'lay-seg-btn')}</div><div class="lay-grow"></div>${sortSelect(m)}</div>
      ${rest.length ? `<div class="b-rest">${rest.map((s) => poster(s)).join('')}</div>` : (m.shows.length ? '' : emptyBlock(m))}`}
    </div>`;
}

// ---------- 4. Liste / détail ----------

function layoutSplit(m) {
  const pick = m.shows.find((s) => s.id === layoutState.splitId) || m.continue[0] || m.shows[0];
  if (pick) layoutState.splitId = pick.id;
  const item = (s) => `
    <div class="s-item${pick && s.id === pick.id ? ' on' : ''}" data-act="select" data-id="${h(s.id)}">
      ${art(s, 's-art')}
      <div class="s-info"><span class="s-title">${h(s.title)}</span>${progressBar(s.pct)}</div>
      <span class="lay-mono lay-muted">${s.watched}/${s.total}</span>
    </div>`;
  const detail = pick ? `
    <section class="s-hero">
      ${art(pick, 's-hero-bg')}<div class="s-hero-shade"></div>
      ${art(pick, 's-cover')}
      <div class="s-hero-text">
        <h1>${h(pick.title)}</h1>
        <span class="lay-mono">${pick.total} épisode(s) · ${h(pick.size)} · ${pick.pct}% vu</span>
      </div>
      <div class="s-hero-btns">
        ${pick.next ? `<button class="lay-primary" data-act="play" data-id="${h(pick.id)}">${icon('play')} ${h(pick.next.code)}</button>` : ''}
        <button class="lay-ghost" data-act="open" data-id="${h(pick.id)}">Fiche complète</button>
      </div>
    </section>
    <div class="s-tabs"><span class="on">Épisodes</span><span class="lay-muted">${pick.episodes.length} au total</span></div>
    <div class="s-eps">
      ${pick.episodes.map((e) => `
        <button class="s-ep${e.state === 'Vu' ? ' seen' : ''}" data-act="playEp" data-id="${h(pick.id)}" data-path="${h(e.path)}">
          <span class="s-ep-code">${h(e.code)}</span>
          <span class="s-ep-text"><b>${h(e.name || e.code)}</b><span class="lay-mono">${h(e.state)}</span></span>
        </button>`).join('')}
    </div>` : emptyBlock(m);
  return `
    <aside class="s-list">
      <div class="s-top">
        <div class="s-brandrow"><span class="lay-brand">SHELF</span><span class="lay-mono lay-muted">${m.stats.series} · ${h(m.stats.size)}</span></div>
        ${searchBox(m, 'lay-search s-search', 'Chercher…')}
        <div class="s-chips">${filterButtons(m, 's-chip', true)}</div>
        <div class="s-tools">${toolButtons()}${iconBtn('addFolder', 'plus', 'Ajouter un dossier')}${avatar(m)}</div>
      </div>
      <div class="lay-scroll s-items">${m.shows.map(item).join('')}</div>
    </aside>
    <main class="lay-scroll s-main">${detail}</main>`;
}

// ---------- 5. Panneau à droite ----------

function layoutDroite(m) {
  const tile = (s) => `
    <button class="d-card" data-act="open" data-id="${h(s.id)}">
      <div class="d-square">${art(s)}<span class="lay-badge">${s.watched}/${s.total}</span></div>
      <div class="d-meta"><span>${h(s.title)}</span><span class="lay-mono lay-muted">${h(s.size)}</span></div>
    </button>`;
  const resume = (s) => `
    <button class="d-resume" data-act="play" data-id="${h(s.id)}">
      ${art(s, 'd-resume-bg')}<div class="d-shade"></div>
      <span class="d-rname">${h(s.title)}</span><span class="lay-mono">${s.next ? h(s.next.code) : ''}</span>
    </button>`;
  const pct = m.stats.total ? Math.round((m.stats.watched / m.stats.total) * 100) : 0;
  return `
    <main class="d-main">
      <header class="d-head">
        <span class="lay-brand">SHELF</span>
        <nav class="d-nav">${filterButtons(m, 'd-tab')}</nav>
        <div class="lay-grow"></div>
        ${searchBox(m, 'lay-search d-search', 'Chercher…')}
        ${sortSelect(m)}
      </header>
      <div class="lay-scroll d-scroll">${m.shows.length ? `<div class="d-grid">${m.shows.map(tile).join('')}</div>` : emptyBlock(m)}</div>
    </main>
    <aside class="d-side lay-scroll">
      <div class="d-profile">
        ${avatar(m)}
        <button class="d-who" data-act="notebook"><b>${h(m.user.name)}</b><span>Mon carnet</span></button>
        <div class="lay-grow"></div>
        ${iconBtn('franime', 'download', 'Anime-Sama')}
        ${iconBtn('settings', 'settings', 'Paramètres')}
      </div>
      ${m.continue.length ? `<div class="d-block"><span class="lay-kicker">REPRENDRE</span>${m.continue.slice(0, 3).map(resume).join('')}</div>` : ''}
      <div class="d-stats">
        <div><b>${m.stats.series}</b><span>séries</span></div>
        <div><b>${pct}%</b><span>vus</span></div>
        <div><b>${h(String(m.stats.size).replace(/ (Go|Mo)$/, ''))}</b><span>${/Mo$/.test(m.stats.size) ? 'Mo' : 'Go'}</span></div>
      </div>
      <div class="d-block">
        <span class="lay-kicker">DOSSIERS SUIVIS</span>
        ${m.folders.map((f) => `<div class="d-folder"><span title="${h(f)}">${h(f.split(/[\\/]/).filter(Boolean).pop() || f)}</span><button data-act="removeFolder" data-path="${h(f)}" title="Retirer" aria-label="Retirer">${icon('close')}</button></div>`).join('') || '<span class="lay-muted">Aucun dossier.</span>'}
      </div>
      <div class="d-actions"><button data-act="session">Dose du jour</button><button data-act="random">Surprends-moi</button><button data-act="organise">Ranger</button></div>
      <div class="lay-grow"></div>
      <button class="lay-primary d-add" data-act="addFolder">${icon('plus')} Ajouter un dossier</button>
    </aside>`;
}

// ---------- 6. Étagère ----------

function layoutEtagere(m) {
  // Les étagères remplacent les filtres : on montre tout, rangé par statut.
  const pool = m.demo ? m.all : layoutSearchOnly(m);
  const groups = ['inprogress', 'unstarted', 'done', 'movie']
    .map((st) => ({ st, items: pool.filter((s) => s.status === st) }))
    .filter((g) => g.items.length);
  const spine = (s) => {
    const width = 46 + Math.min(s.total, 30) * 1.4;
    const height = 176 + (s.total % 5) * 9;
    return `
    <button class="e-spine ${s.tint}" style="width:${width}px;height:${height}px" data-act="open" data-id="${h(s.id)}" title="${h(s.title)}">
      ${s.poster ? `<span class="e-spine-img" style="background-image:url(&quot;${s.poster}&quot;)"></span>` : ''}
      <span class="e-spine-title">${h(s.title)}</span>
      <span class="e-spine-n">${s.status === 'inprogress' ? s.pct + '%' : s.total + ' ép.'}</span>
    </button>`;
  };
  const feature = (s) => `
    <div class="e-feature" data-act="open" data-id="${h(s.id)}">
      ${art(s, 'e-cover')}
      <div class="e-fbody">
        <span class="e-fname">${h(s.title)}</span>
        <span class="lay-mono">${s.next ? h(s.next.code) : ''} · ${s.watched}/${s.total}</span>
        <button class="lay-primary" data-act="play" data-id="${h(s.id)}">${icon('play')} Reprendre</button>
      </div>
    </div>`;
  return `
    <header class="e-head">
      <span class="lay-brand">SHELF</span>
      <span class="lay-muted">${statsText(m)}</span>
      <div class="lay-grow"></div>
      ${searchBox(m, 'lay-search e-search', 'Chercher…')}
    </header>
    <div class="lay-scroll e-scroll">
      ${m.empty ? emptyBlock(m) : (groups.length ? groups.map((g) => `
        <section class="e-shelf">
          <span class="lay-kicker">${STATUS_LABEL[g.st].toUpperCase()} · ${g.items.length}</span>
          <div class="e-board">
            ${g.st === 'inprogress' ? feature(g.items[0]) + g.items.slice(1).map(spine).join('') : g.items.map(spine).join('')}
          </div>
        </section>`).join('') : '<div class="lay-empty"><p>Aucune série ne correspond.</p></div>')}
    </div>
    <nav class="e-dock">
      <button class="on" data-act="home">Étagère</button>
      <button data-act="notebook">Carnet</button>
      <button data-act="session">Dose du jour</button>
      <button data-act="random">Surprends-moi</button>
      <button data-act="franime">Anime-Sama</button>
      <span class="e-sep"></span>
      ${iconBtn('addFolder', 'plus', 'Ajouter un dossier', 'e-sq')}
      ${iconBtn('settings', 'settings', 'Paramètres', 'e-sq')}
      ${avatar(m, 'e-sq e-me')}
    </nav>`;
}

// Recherche et étiquette seulement, sans le filtre de statut (pour les vues
// qui rangent déjà par statut).
function layoutSearchOnly(m) {
  const term = (m.search || '').trim().toLowerCase();
  return m.all.filter((s) => {
    const show = library.shows[s.id];
    if (m.activeTag && !(show.tags || []).includes(m.activeTag)) return false;
    if (!term) return true;
    return [show.title, ...(show.tags || []), show.meta ? show.meta.title : ''].filter(Boolean).join(' ').toLowerCase().includes(term);
  }).sort((a, b) => a.title.localeCompare(b.title));
}

// ---------- 7. Carrousel ----------

function layoutCarrousel(m) {
  const list = m.shows;
  if (!list.length) {
    return `<header class="c-head"><span class="lay-brand">SHELF</span><div class="lay-seg">${filterButtons(m, 'lay-seg-btn', true)}</div><div class="c-right">${toolButtons()}${avatar(m)}</div></header>${emptyBlock(m)}`;
  }
  const n = list.length;
  const i = ((layoutState.carIndex % n) + n) % n;
  layoutState.carIndex = i;
  const at = (k) => list[((i + k) % n + n) % n];
  const offsets = n >= 5 ? [-2, -1, 0, 1, 2] : (n >= 3 ? [-1, 0, 1] : [0]);
  const cur = list[i];
  const dots = n <= 14
    ? list.map((_, k) => `<button class="c-dot${k === i ? ' on' : ''}" data-act="carGo" data-i="${k}" aria-label="Série ${k + 1}"></button>`).join('')
    : `<span class="lay-mono lay-muted">${i + 1} / ${n}</span>`;
  return `
    <header class="c-head">
      <span class="lay-brand">SHELF</span>
      <div class="lay-seg">${filterButtons(m, 'lay-seg-btn', true)}</div>
      <div class="c-right">${searchBox(m, 'lay-search c-search', 'Chercher…')}${toolButtons()}${avatar(m)}</div>
    </header>
    <div class="c-stage">
      ${offsets.map((o) => `<button class="c-card c-o${Math.abs(o)}" data-act="${o === 0 ? 'open' : 'carStep'}" data-step="${o}" data-id="${h(at(o).id)}">${art(at(o))}${o === 0 ? `<span class="lay-badge">${cur.watched}/${cur.total}</span>` : ''}</button>`).join('')}
    </div>
    <div class="c-info">
      <h1>${h(cur.title)}</h1>
      <span class="lay-mono lay-muted">${cur.pct}% vu · ${h(cur.size)}${cur.next ? ` · prochain : ${h(cur.next.code)}` : ''}</span>
      <div class="c-btns">
        <button class="c-arrow" data-act="carStep" data-step="-1" aria-label="Précédente">‹</button>
        <button class="lay-primary" data-act="play" data-id="${h(cur.id)}">${icon('play')} ${h(playLabel(cur))}</button>
        <button class="lay-outline" data-act="open" data-id="${h(cur.id)}">Fiche</button>
        <button class="c-arrow" data-act="carStep" data-step="1" aria-label="Suivante">›</button>
      </div>
      <div class="c-dots">${dots}</div>
    </div>`;
}

// ---------- 8. Compact ----------

function layoutDense(m) {
  const tile = (s) => `
    <button class="n-tile" data-act="open" data-id="${h(s.id)}">
      <div class="n-art">${art(s)}<div class="n-line" style="width:${s.pct}%"></div></div>
      <span>${h(s.title)}</span>
    </button>`;
  const filterSel = `<select class="n-sel" data-act="filterSel" aria-label="Filtre">${FILTERS.map(([f, l]) => `<option value="${f}"${m.filter === f ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  const tagSel = m.tags.length
    ? `<select class="n-sel" data-act="tagSel" aria-label="Étiquette"><option value="">Étiquettes</option>${m.tags.map((t) => `<option value="${h(t)}"${m.activeTag === t ? ' selected' : ''}>${h(t)}</option>`).join('')}</select>`
    : '';
  return `
    <header class="n-head">
      <span class="lay-brand n-brand">SHELF</span><span class="lay-muted">/</span><span>Bibliothèque</span>
      <div class="lay-grow"></div>
      ${searchBox(m, 'lay-search n-search', 'Filtrer…')}
      ${filterSel}${sortSelect(m, 'n-sel')}${tagSel}
      <button class="n-add" data-act="addFolder">+ Dossier</button>
      ${toolButtons('lay-ibtn n-ibtn')}
    </header>
    <div class="lay-scroll n-scroll">${m.shows.length ? `<div class="n-grid">${m.shows.map(tile).join('')}</div>` : emptyBlock(m)}</div>
    <footer class="n-foot lay-mono">
      <span>${m.stats.series} séries</span><span>${m.stats.watched} / ${m.stats.total} épisodes vus</span><span>${h(m.stats.size)}</span>
      <div class="lay-grow"></div><button data-act="palette">Ctrl K : toutes les commandes</button>
    </footer>`;
}

// ---------- 9. Colonnes ----------

function layoutKanban(m) {
  const pool = m.demo ? m.all : layoutSearchOnly(m);
  const cols = [
    ['inprogress', 'En cours', 'var(--accent)'], ['unstarted', 'Jamais commencées', '#8b8fb0'],
    ['done', 'Terminées', '#c5c8de'], ['movie', 'Films', '#c5c8de'],
  ];
  const card = (s) => `
    <button class="k-card" data-act="open" data-id="${h(s.id)}">
      ${art(s, 'k-art')}
      <div class="k-text"><span class="k-title">${h(s.title)}</span><span class="lay-mono lay-muted">${s.watched}/${s.total} · ${h(s.size)}</span>${progressBar(s.pct)}</div>
    </button>`;
  return `
    <header class="k-head">
      <span class="lay-brand">SHELF</span>
      ${searchBox(m, 'lay-search k-search', 'Chercher…')}
      <div class="lay-grow"></div>
      <span class="lay-mono lay-muted">${m.stats.watched} / ${m.stats.total} ép. · ${h(m.stats.size)}</span>
      <button class="lay-primary" data-act="addFolder">${icon('plus')} Dossier</button>
      ${toolButtons()}
      ${avatar(m)}
    </header>
    ${m.empty ? emptyBlock(m) : `
    <div class="k-board">
      ${cols.map(([st, label, dot]) => {
        const items = pool.filter((s) => s.status === st);
        return `
        <section class="k-col">
          <div class="k-colhead"><span class="k-dotc" style="background:${dot}"></span><b>${label}</b><span class="lay-mono lay-muted">${items.length}</span></div>
          <div class="lay-scroll k-items">${items.map(card).join('') || `<div class="k-none">${st === 'done' ? 'Aucune série terminée' : 'Rien ici'}</div>`}</div>
        </section>`;
      }).join('')}
    </div>`}`;
}

// ---------- 10. Anneaux ----------

function layoutAnneaux(m) {
  const now = m.continue[0];
  const then = m.continue[1];
  const discover = (m.demo ? m.all : m.all).find((s) => s.status === 'unstarted');
  const step = (label, s, primary) => s ? `
    <div class="a-step${primary ? ' now' : ''}">
      <span class="a-node"></span>
      ${primary ? `<div class="a-nowcard"><span class="lay-mono">${label}</span><b>${h(s.title)}${s.next ? ' · ' + h(s.next.code) : ''}</b><button class="lay-primary" data-act="play" data-id="${h(s.id)}">${icon('play')} Reprendre</button></div>`
        : `<button class="a-later" data-act="open" data-id="${h(s.id)}"><span class="lay-mono lay-muted">${label}</span><b>${h(s.title)}${s.next ? ' · ' + h(s.next.code) : ''}</b></button>`}
    </div>` : '';
  const ring = (s) => {
    const p = Math.max(s.pct, s.pct > 0 ? 1 : 0);
    return `
    <button class="a-item" data-act="open" data-id="${h(s.id)}">
      <div class="a-ring" style="background:conic-gradient(var(--accent) 0 ${p}%, #262b4d ${p}% 100%)">
        <div class="a-disc">${art(s)}<span class="a-pct">${s.pct}%</span></div>
      </div>
      <span class="a-title">${h(s.title)}</span>
      <span class="lay-mono lay-muted">${s.watched}/${s.total} · ${h(s.size)}</span>
    </button>`;
  };
  return `
    <aside class="a-side">
      <div class="a-top"><span class="lay-brand">SHELF</span>${avatar(m)}</div>
      <div class="a-dose"><h2>Dose du jour</h2><button class="lay-link" data-act="session">Composer selon mon temps</button></div>
      <div class="a-timeline">
        ${step('Maintenant', now, true)}${step('Ensuite', then, false)}${step('Découverte', discover, false)}
        ${!now && !discover ? '<span class="lay-muted">Rien à proposer pour l\'instant.</span>' : ''}
      </div>
      <div class="lay-grow"></div>
      <div class="a-tools">${toolButtons()}</div>
      <div class="a-stats lay-mono">
        <span><b class="lay-accent">${m.stats.watched}</b> / ${m.stats.total} épisodes vus</span>
        <span><b class="lay-accent">${h(m.stats.size)}</b> sur le disque</span>
      </div>
    </aside>
    <main class="lay-scroll a-main">
      <div class="a-head">
        ${searchBox(m, 'lay-search a-search')}
        ${filterButtons(m, 'a-pill', true)}
        ${iconBtn('addFolder', 'plus', 'Ajouter un dossier', 'a-plus')}
      </div>
      ${m.shows.length ? `<div class="a-grid">${m.shows.map(ring).join('')}</div>` : emptyBlock(m)}
    </main>`;
}

const LAYOUT_RENDERERS = {
  vitrine: layoutVitrine, rail: layoutRail, bento: layoutBento, split: layoutSplit, droite: layoutDroite,
  etagere: layoutEtagere, carrousel: layoutCarrousel, dense: layoutDense, kanban: layoutKanban, anneaux: layoutAnneaux,
};

function layoutHtml(id, model) {
  const fn = LAYOUT_RENDERERS[id];
  return fn ? fn(model) : '';
}

// ---------- Rendu dans la fenêtre ----------

// Appelé à la fin de render(). Garde le champ de recherche et sa position de
// curseur : on redessine à chaque frappe.
function renderCustomLayout() {
  const root = document.getElementById('layoutRoot');
  const id = currentLayout();
  const custom = id !== 'classique';
  document.body.classList.toggle('has-layout', custom);
  root.classList.toggle('hidden', !custom);
  if (!custom) { root.innerHTML = ''; return; }

  const focused = document.activeElement;
  const typing = focused && focused.dataset && focused.dataset.act === 'search' && root.contains(focused);
  const caret = typing ? focused.selectionStart : null;
  // Positions de défilement gardées d'un rendu à l'autre, mais pas en
  // changeant de mise en page : l'ancienne n'a rien à voir avec la nouvelle.
  const sameLayout = root.dataset.layoutId === id;
  const scrolls = sameLayout ? [...root.querySelectorAll('.lay-scroll')].map((el) => el.scrollTop) : [];
  root.dataset.layoutId = id;

  root.className = `lay lay-${id}`;
  root.innerHTML = layoutHtml(id, layoutModel());

  root.querySelectorAll('.lay-scroll').forEach((el, i) => { if (scrolls[i]) el.scrollTop = scrolls[i]; });
  if (typing) {
    const input = root.querySelector('[data-act="search"]');
    if (input) { input.focus(); input.setSelectionRange(caret, caret); }
  }
}

function setLayoutFilter(f) {
  activeFilter = f;
  document.querySelectorAll('#filterChips .chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === f));
  layoutState.carIndex = 0;
  sfx.click();
  render();
}

function playNext(id) {
  const show = library.shows[id];
  if (!show) return;
  const next = nextEpisodeFor(show) || show.episodes[0];
  if (next) startPlayback(id, next.path);
  else openDetail(id);
}

const LAYOUT_PROXIES = {
  addFolder: 'addFolderBtn', rescan: 'rescanBtn', session: 'sessionBtn', organise: 'organiseBtn',
  random: 'randomBtn', franime: 'franimeBtn',
};

document.getElementById('layoutRoot').addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'INPUT' || el.tagName === 'SELECT') return;
  const act = el.dataset.act;
  e.stopPropagation();
  if (LAYOUT_PROXIES[act]) { document.getElementById(LAYOUT_PROXIES[act]).click(); return; }
  switch (act) {
    case 'open': openDetail(el.dataset.id); break;
    case 'play': playNext(el.dataset.id); break;
    case 'playEp': startPlayback(el.dataset.id, el.dataset.path); break;
    case 'filter': setLayoutFilter(el.dataset.f); break;
    case 'select': layoutState.splitId = el.dataset.id; sfx.click(); renderCustomLayout(); break;
    case 'carStep': layoutState.carIndex += Number(el.dataset.step); sfx.click(); renderCustomLayout(); break;
    case 'carGo': layoutState.carIndex = Number(el.dataset.i); sfx.click(); renderCustomLayout(); break;
    case 'settings': openSettings(); break;
    case 'profile': openStats(); break;
    case 'notebook': openNotebook(); break;
    case 'palette': openPalette(); break;
    case 'home': document.querySelector('#layoutRoot .lay-scroll')?.scrollTo({ top: 0, behavior: 'smooth' }); break;
    case 'removeFolder':
      library = await window.api.removeFolder(el.dataset.path);
      render();
      break;
    default: break;
  }
});

document.getElementById('layoutRoot').addEventListener('input', (e) => {
  if (e.target.dataset.act !== 'search') return;
  searchTerm = e.target.value;
  document.getElementById('search').value = searchTerm;
  layoutState.carIndex = 0;
  render();
});

document.getElementById('layoutRoot').addEventListener('change', (e) => {
  const act = e.target.dataset.act;
  if (act === 'sort') {
    sortMode = e.target.value;
    document.getElementById('sortSelect').value = sortMode;
    render();
  } else if (act === 'filterSel') {
    setLayoutFilter(e.target.value);
  } else if (act === 'tagSel') {
    activeTag = e.target.value || null;
    render();
  }
});

// Carrousel au clavier, seulement quand rien d'autre n'est ouvert.
document.addEventListener('keydown', (e) => {
  if (currentLayout() !== 'carrousel' || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  const busy = document.querySelector('.overlay:not(.hidden), #playerView:not(.hidden), #layoutPicker:not(.hidden)');
  if (typing || busy) return;
  layoutState.carIndex += e.key === 'ArrowRight' ? 1 : -1;
  renderCustomLayout();
});

// ---------- Choix de la mise en page ----------
// Proposé une fois à tout le monde (nouveaux comme anciens utilisateurs,
// grâce à settings.layoutChosen), puis depuis les Paramètres.

let pickerSelection = 'classique';
let pickerMandatory = false;

function renderPicker() {
  const list = document.getElementById('layoutPickerList');
  list.innerHTML = LAYOUTS.map((l, i) => `
    <button class="lp-item${l.id === pickerSelection ? ' on' : ''}" data-id="${l.id}">
      <span class="lp-num">${i === 0 ? '·' : i}</span>
      <span class="lp-text"><b>${h(l.name)}${l.id === currentLayout() && !pickerMandatory ? ' <em>actuelle</em>' : ''}</b><span>${h(l.desc)}</span></span>
    </button>`).join('');

  const hasData = Object.keys(library.shows).length > 0;
  const model = hasData ? layoutModel() : layoutDemoModel();
  document.getElementById('layoutPickerNote').textContent = hasData ? 'Aperçu avec ta bibliothèque' : 'Aperçu avec des séries de démonstration';
  const frame = document.getElementById('layoutPickerFrame');
  if (pickerSelection === 'classique') {
    frame.className = 'lp-frame lay lay-classique-preview';
    frame.innerHTML = classicPreviewHtml(model);
  } else {
    frame.className = `lp-frame lay lay-${pickerSelection}`;
    frame.innerHTML = layoutHtml(pickerSelection, { ...model, search: '', filter: 'all' });
  }
  fitPickerFrame();
  document.getElementById('layoutPickerUse').textContent = `Utiliser « ${LAYOUTS.find((l) => l.id === pickerSelection).name} »`;
  document.getElementById('layoutPickerCancel').classList.toggle('hidden', pickerMandatory);
}

// Aperçu de la mise en page historique, dessiné à la main : la vraie vit
// dans index.html et ne peut pas être recopiée dans un cadre.
function classicPreviewHtml(m) {
  const cards = m.shows.slice(0, 10).map((s) => `<div class="cp-card">${art(s, 'cp-art')}<span>${h(s.title)}</span></div>`).join('');
  return `<div class="cp-top"><span class="lay-brand">SHELF</span><span class="cp-search"></span><span class="cp-pill"></span></div>
    <div class="cp-body"><div class="cp-side"><span class="cp-btn"></span><span></span><span></span><span></span></div>
    <div class="cp-content"><div class="cp-row"><span></span><span></span></div><div class="cp-grid">${cards}</div></div></div>`;
}

function fitPickerFrame() {
  const box = document.getElementById('layoutPickerStage');
  const frame = document.getElementById('layoutPickerFrame');
  const scale = Math.min(box.clientWidth / 1280, box.clientHeight / 780);
  frame.style.transform = `scale(${scale})`;
  frame.style.left = `${(box.clientWidth - 1280 * scale) / 2}px`;
  frame.style.top = `${(box.clientHeight - 780 * scale) / 2}px`;
}

function openLayoutPicker(mandatory) {
  pickerMandatory = !!mandatory;
  pickerSelection = currentLayout();
  document.getElementById('layoutPickerTitle').textContent = mandatory ? 'Choisis ta mise en page' : 'Changer de mise en page';
  document.getElementById('layoutPickerSub').textContent = mandatory
    ? 'Shelf peut ranger ta bibliothèque de onze façons. Choisis celle qui te plaît : tu pourras en changer à tout moment dans les Paramètres.'
    : 'Clique sur une mise en page pour la voir. Rien ne change tant que tu n\'as pas validé.';
  document.getElementById('layoutPicker').classList.remove('hidden');
  renderPicker();
  requestAnimationFrame(fitPickerFrame);
}

function closeLayoutPicker() {
  document.getElementById('layoutPicker').classList.add('hidden');
}

async function chooseLayout(id) {
  settings.layout = id;
  settings.layoutChosen = true;
  await persistSettings({ layout: id, layoutChosen: true });
  closeLayoutPicker();
  sfx.add();
  render();
  renderLayoutSetting();
}

function maybeAskLayout() {
  if (!settings.layoutChosen) openLayoutPicker(true);
}

function renderLayoutSetting() {
  const el = document.getElementById('layoutCurrentName');
  if (el) el.textContent = LAYOUTS.find((l) => l.id === currentLayout()).name;
}

document.getElementById('layoutPickerList').addEventListener('click', (e) => {
  const item = e.target.closest('.lp-item');
  if (!item) return;
  pickerSelection = item.dataset.id;
  sfx.click();
  renderPicker();
});
document.getElementById('layoutPickerUse').addEventListener('click', () => chooseLayout(pickerSelection));
document.getElementById('layoutPickerCancel').addEventListener('click', () => { sfx.close(); closeLayoutPicker(); });
document.getElementById('layoutChangeBtn').addEventListener('click', () => { closeSettings(); openLayoutPicker(false); });
window.addEventListener('resize', () => {
  if (!document.getElementById('layoutPicker').classList.contains('hidden')) fitPickerFrame();
});
document.addEventListener('keydown', (e) => {
  if (document.getElementById('layoutPicker').classList.contains('hidden')) return;
  const idx = LAYOUTS.findIndex((l) => l.id === pickerSelection);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    e.stopPropagation();
    pickerSelection = LAYOUTS[(idx + (e.key === 'ArrowDown' ? 1 : LAYOUTS.length - 1)) % LAYOUTS.length].id;
    renderPicker();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    chooseLayout(pickerSelection);
  } else if (e.key === 'Escape' && !pickerMandatory) {
    e.stopPropagation();
    closeLayoutPicker();
  }
}, true);

renderLayoutSetting();
