let library = { watchFolders: [], shows: {} };
let settings = {
  userName: '',
  theme: 'dark',
  accentPrimary: '#ff4b5c',
  accentSecondary: '#4fd1c5',
  cardSize: 'normal',
  animations: true,
  customCursor: true,
  soundEffects: true,
  storageLimit: 0,
  internalPlayer: true,
  autoMarkWatched: true,
  backgroundImage: null,
  blur: 10,
  dim: 45,
};
let storageBannerDismissed = false;
let activeShowId = null;
let searchTerm = '';
let activeFilter = 'all';
let activeTag = null;
let sortMode = 'title';

const grid = document.getElementById('grid');
const emptyState = document.getElementById('emptyState');
const noResults = document.getElementById('noResults');
const folderList = document.getElementById('folderList');
const statsEl = document.getElementById('stats');
const overlay = document.getElementById('overlay');
const detailPanel = document.getElementById('detailPanel');
const statsOverlay = document.getElementById('statsOverlay');
const statsPanel = document.getElementById('statsPanel');
const settingsOverlay = document.getElementById('settingsOverlay');
const settingsPanel = document.getElementById('settingsPanel');
const notebookOverlay = document.getElementById('notebookOverlay');
const notebookPanel = document.getElementById('notebookPanel');
const metaOverlay = document.getElementById('metaOverlay');
const metaModal = document.getElementById('metaModal');
const playerView = document.getElementById('playerView');
const paletteOverlay = document.getElementById('paletteOverlay');

// ---------- Sound engine (synthesized, no audio files) ----------

let audioCtx = null;
function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function playTone({ freq = 440, duration = 0.1, type = 'sine', volume = 0.12, delay = 0, glideTo = null }) {
  if (!settings.soundEffects) return;
  try {
    const ctx = getAudioCtx();
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, t0 + duration);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(volume, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.03);
  } catch (e) { /* audio unavailable, fail silently */ }
}

// Shared feedback-delay bus: gives the futuristic sounds their metallic tail.
let fxBus = null;
function getFxBus() {
  const ctx = getAudioCtx();
  if (fxBus && fxBus.ctx === ctx) return fxBus;
  const input = ctx.createGain();
  const delay = ctx.createDelay(1);
  delay.delayTime.value = 0.17;
  const feedback = ctx.createGain();
  feedback.gain.value = 0.34;
  const tone = ctx.createBiquadFilter();
  tone.type = 'highpass';
  tone.frequency.value = 700;
  input.connect(delay);
  delay.connect(tone).connect(feedback).connect(delay);
  delay.connect(ctx.destination);
  fxBus = { ctx, input };
  return fxBus;
}

// Filtered (optionally detuned) sweep — the building block of the boot sequence.
function playSweep({
  from = 440, to = null, duration = 0.3, type = 'sawtooth', volume = 0.1, delay = 0,
  filterFrom = 900, filterTo = 6000, detune = 0, attack = 0.012, send = 0.25,
}) {
  if (!settings.soundEffects) return;
  try {
    const ctx = getAudioCtx();
    const t0 = ctx.currentTime + delay;
    const target = to || from;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 5;
    filter.frequency.setValueAtTime(filterFrom, t0);
    filter.frequency.exponentialRampToValueAtTime(filterTo, t0 + duration);

    const voices = detune ? [-detune, detune] : [0];
    voices.forEach((cents) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.detune.setValueAtTime(cents, t0);
      osc.frequency.setValueAtTime(from, t0);
      if (target !== from) osc.frequency.exponentialRampToValueAtTime(target, t0 + duration);
      osc.connect(filter);
      osc.start(t0);
      osc.stop(t0 + duration + 0.05);
    });

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(volume / voices.length, t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    filter.connect(gain).connect(ctx.destination);

    if (send > 0) {
      const sendGain = ctx.createGain();
      sendGain.gain.value = send;
      gain.connect(sendGain).connect(getFxBus().input);
    }
  } catch (e) { /* audio unavailable, fail silently */ }
}

// White noise through a rising band-pass: the "whoosh" that opens the sequence.
function playNoiseSweep({ duration = 0.8, volume = 0.05, delay = 0, from = 250, to = 8000, send = 0.2 }) {
  if (!settings.soundEffects) return;
  try {
    const ctx = getAudioCtx();
    const t0 = ctx.currentTime + delay;
    const frames = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 1.4;
    band.frequency.setValueAtTime(from, t0);
    band.frequency.exponentialRampToValueAtTime(to, t0 + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(volume, t0 + duration * 0.72);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    src.connect(band).connect(gain).connect(ctx.destination);
    if (send > 0) {
      const sendGain = ctx.createGain();
      sendGain.gain.value = send;
      gain.connect(sendGain).connect(getFxBus().input);
    }
    src.start(t0);
    src.stop(t0 + duration + 0.05);
  } catch (e) { /* audio unavailable, fail silently */ }
}

const sfx = {
  click: () => playTone({ freq: 720, duration: 0.05, type: 'sine', volume: 0.07 }),
  toggleOn: () => {
    playTone({ freq: 520, duration: 0.08, type: 'sine', volume: 0.11 });
    playTone({ freq: 780, duration: 0.12, type: 'sine', volume: 0.09, delay: 0.05 });
  },
  toggleOff: () => playTone({ freq: 420, duration: 0.09, type: 'sine', volume: 0.09, glideTo: 240 }),
  open: () => playTone({ freq: 320, duration: 0.16, type: 'sine', volume: 0.08, glideTo: 620 }),
  close: () => playTone({ freq: 560, duration: 0.13, type: 'sine', volume: 0.07, glideTo: 280 }),
  delete: () => playTone({ freq: 220, duration: 0.18, type: 'triangle', volume: 0.11, glideTo: 90 }),
  add: () => {
    playTone({ freq: 600, duration: 0.07, type: 'sine', volume: 0.09 });
    playTone({ freq: 920, duration: 0.1, type: 'sine', volume: 0.08, delay: 0.06 });
  },
  // Boot sequence: whoosh -> sub impact -> rising arpeggio -> shimmering tail.
  welcome: () => {
    playNoiseSweep({ duration: 0.75, volume: 0.045, from: 220, to: 9000, send: 0.25 });
    playSweep({
      from: 42, to: 96, duration: 0.9, type: 'sine', volume: 0.14,
      filterFrom: 220, filterTo: 220, attack: 0.05, send: 0,
    });
    [
      { freq: 440, delay: 0.42 },
      { freq: 587.33, delay: 0.55 },
      { freq: 880, delay: 0.68 },
    ].forEach(({ freq, delay }) => playSweep({
      from: freq, duration: 0.26, type: 'sawtooth', volume: 0.075,
      filterFrom: 900, filterTo: 5200, detune: 9, delay, send: 0.3,
    }));
    playSweep({
      from: 1174.66, to: 1760, duration: 1.1, type: 'triangle', volume: 0.05,
      filterFrom: 2000, filterTo: 7000, detune: 5, delay: 0.84, attack: 0.06, send: 0.45,
    });
  },
};

const PALETTES = [
  { name: 'Corail & Teal', primary: '#ff4b5c', secondary: '#4fd1c5' },
  { name: 'Violet & Or', primary: '#8b5cf6', secondary: '#f5b942' },
  { name: 'Bleu & Rose', primary: '#4f8dff', secondary: '#ff6fae' },
  { name: 'Vert & Corail', primary: '#ff7849', secondary: '#34d399' },
  { name: 'Rouge & Cyan', primary: '#ef4444', secondary: '#22d3ee' },
];

function hexToRgba(hex, alpha) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.substring(0, 2), 16);
  const g = parseInt(clean.substring(2, 4), 16);
  const b = parseInt(clean.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 Mo';
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(1)} Go`;
  const mb = bytes / (1024 ** 2);
  return `${Math.round(mb)} Mo`;
}

function formatDuration(totalSeconds) {
  if (!totalSeconds || totalSeconds <= 0) return '0min';
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.round((totalSeconds % 3600) / 60);
  if (h === 0) return `${m}min`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}min`;
}

function formatTimecode(seconds) {
  if (!seconds || seconds < 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const WEEKDAYS_FR = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MONTHS_FR = ['jan', 'fév', 'mar', 'avr', 'mai', 'juin', 'juil', 'août', 'sep', 'oct', 'nov', 'déc'];

function formatRelativeTime(ts) {
  const diffMs = Date.now() - ts;
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "à l'instant";
  if (diffMin < 60) return `il y a ${diffMin} min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `il y a ${diffH}h`;
  const diffD = Math.floor(diffH / 24);
  if (diffD === 1) return 'hier';
  if (diffD < 7) return `il y a ${diffD} jours`;
  const d = new Date(ts);
  return d.toLocaleDateString('fr-FR');
}

function watchedCount(show) {
  return show.episodes.filter((e) => e.watched).length;
}

function showProgress(show) {
  const total = show.episodes.length;
  const watched = watchedCount(show);
  return { total, watched, pct: total > 0 ? Math.round((watched / total) * 100) : 0 };
}

function lastActivity(show) {
  return show.episodes.reduce((max, e) => Math.max(max, e.watchedAt || 0), 0);
}

function fileUrl(p) {
  if (!p) return null;
  let normalized = p.split(path_sep()).join('/');
  if (!normalized.startsWith('/')) normalized = '/' + normalized;
  return 'file://' + encodeURI(normalized).replace(/#/g, '%23');
}

function path_sep() {
  // best-effort: works for both win/posix since we only split on the OS's own separator
  return navigator.platform.toLowerCase().includes('win') ? '\\' : '/';
}

function extensionOf(filePath) {
  const idx = filePath.lastIndexOf('.');
  return idx === -1 ? '' : filePath.slice(idx).toLowerCase();
}

// Containers Chromium can actually decode; everything else goes to the system player.
const PLAYABLE_EXT = new Set(['.mp4', '.m4v', '.webm', '.mov']);

function isPlayableInternally(filePath) {
  return PLAYABLE_EXT.has(extensionOf(filePath));
}

// Short HUD label for an episode: "S02·E05", "E05", or its index as a fallback.
function episodeCode(ep, idx) {
  if (ep.epNum != null && ep.season != null) {
    return `S${String(ep.season).padStart(2, '0')}·E${String(ep.epNum).padStart(2, '0')}`;
  }
  if (ep.epNum != null) return `E${String(ep.epNum).padStart(2, '0')}`;
  return String(idx + 1).padStart(2, '0');
}

// The episode to offer next: an unfinished one first, otherwise the first unwatched.
function nextEpisodeFor(show) {
  const started = show.episodes.find((e) => !e.watched && e.resumeSec > 0);
  if (started) return started;
  return show.episodes.find((e) => !e.watched) || null;
}

function allTags() {
  const counts = new Map();
  Object.values(library.shows).forEach((s) => {
    (s.tags || []).forEach((t) => counts.set(t, (counts.get(t) || 0) + 1));
  });
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// ---------- Filtering / sorting ----------

function matchesFilter(show) {
  const { total, watched } = showProgress(show);
  switch (activeFilter) {
    case 'inprogress': return watched > 0 && watched < total;
    case 'unstarted': return watched === 0;
    case 'done': return total > 0 && watched === total;
    case 'movie': return show.kind === 'movie';
    default: return true;
  }
}

function sortShows(shows) {
  const byTitle = (a, b) => a.title.localeCompare(b.title);
  const sorted = [...shows];
  switch (sortMode) {
    case 'recent':
      return sorted.sort((a, b) => lastActivity(b) - lastActivity(a) || byTitle(a, b));
    case 'progress':
      return sorted.sort((a, b) => showProgress(b).pct - showProgress(a).pct || byTitle(a, b));
    case 'remaining':
      return sorted.sort((a, b) => {
        const ra = a.episodes.length - watchedCount(a);
        const rb = b.episodes.length - watchedCount(b);
        return rb - ra || byTitle(a, b);
      });
    case 'size':
      return sorted.sort((a, b) => (b.totalSizeBytes || 0) - (a.totalSizeBytes || 0));
    case 'rating':
      return sorted.sort((a, b) => (b.rating || 0) - (a.rating || 0) || byTitle(a, b));
    default:
      return sorted.sort(byTitle);
  }
}

function visibleShows() {
  const term = searchTerm.trim().toLowerCase();
  return sortShows(
    Object.values(library.shows).filter((s) => {
      if (!matchesFilter(s)) return false;
      if (activeTag && !(s.tags || []).includes(activeTag)) return false;
      if (!term) return true;
      const haystack = [s.title, ...(s.tags || []), s.meta ? s.meta.title : '']
        .filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(term);
    })
  );
}

// ---------- Rendering ----------

function render() {
  const allShows = Object.values(library.shows);
  const filtered = visibleShows();

  emptyState.classList.toggle('hidden', allShows.length > 0);
  noResults.classList.toggle('hidden', allShows.length === 0 || filtered.length > 0);
  grid.classList.toggle('hidden', filtered.length === 0);
  document.getElementById('libraryToolbar').classList.toggle('hidden', allShows.length === 0);

  grid.innerHTML = '';
  filtered.forEach((show, i) => {
    const card = renderCard(show);
    card.style.animationDelay = `${Math.min(i * 0.04, 0.4)}s`;
    grid.appendChild(card);
  });

  renderContinueRow();
  renderFolders();
  renderTagCloud();
  renderActiveTagFilter();
  renderStats(allShows);

  if (activeShowId && library.shows[activeShowId]) {
    renderDetail(library.shows[activeShowId]);
  } else if (activeShowId) {
    closeDetail();
  }
}

// A series without artwork gets a gradient of its own, stable across sessions
// because it is derived from the title rather than the render order.
function gradientClass(title) {
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  return ' g' + (hash % 6);
}

function renderCard(show) {
  const { total, watched, pct } = showProgress(show);

  const card = document.createElement('div');
  card.className = 'card';
  const ratingMark = show.rating
    ? `<div class="card-rating">${icon('star', 'solid').repeat(show.rating)}</div>`
    : '';
  card.innerHTML = `
    <div class="card-poster${show.poster ? '' : gradientClass(show.title)}">
      ${show.poster
        ? `<img src="${fileUrl(show.poster)}" alt="" />`
        : `<div class="placeholder">${escapeHtml(show.title)}</div>`}
      <div class="spine"><div class="spine-fill" style="--pct:${pct}%;height:${pct}%"></div></div>
      <div class="card-badge">${watched}/${total}</div>
      ${ratingMark}
      ${show.kind === 'movie' ? '<div class="card-kind">FILM</div>' : ''}
    </div>
    <div class="card-title">${escapeHtml(show.title)}</div>
    <div class="card-progress-label">${pct}% vu · ${formatBytes(show.totalSizeBytes)}</div>
  `;
  card.addEventListener('click', () => openDetail(show.id));
  return card;
}

// "Reprendre": every started-but-unfinished show, most recent first.
function renderContinueRow() {
  const section = document.getElementById('continueSection');
  const row = document.getElementById('continueRow');

  const candidates = Object.values(library.shows)
    .filter((s) => {
      const { total, watched } = showProgress(s);
      const hasResume = s.episodes.some((e) => e.resumeSec > 0 && !e.watched);
      return total > 0 && watched < total && (watched > 0 || hasResume);
    })
    .sort((a, b) => lastActivity(b) - lastActivity(a))
    .slice(0, 10);

  section.classList.toggle('hidden', candidates.length === 0);
  row.innerHTML = '';

  candidates.forEach((show, i) => {
    const next = nextEpisodeFor(show);
    if (!next) return;
    const idx = show.episodes.indexOf(next);
    const { pct } = showProgress(show);
    const item = document.createElement('div');
    item.className = 'continue-card';
    item.style.animationDelay = `${Math.min(i * 0.04, 0.3)}s`;
    item.innerHTML = `
      <div class="continue-thumb">
        ${next.resumeThumb ? `<img class="continue-frame" src="${fileUrl(next.resumeThumb)}?v=${Date.now()}" alt="" />` : (show.poster ? `<img src="${fileUrl(show.poster)}" alt="" />` : icon('image'))}
        <span class="continue-play">${icon('play', 'solid')}</span>
      </div>
      <div class="continue-info">
        <div class="continue-title">${escapeHtml(show.title)}</div>
        <div class="continue-sub">${episodeCode(next, idx)} · ${escapeHtml(next.name)}</div>
        <div class="continue-track"><div class="continue-fill" style="width:${pct}%"></div></div>
        ${next.resumeSec ? `<div class="continue-resume">reprend à ${formatTimecode(next.resumeSec)}</div>` : ''}
      </div>
    `;
    item.querySelector('.continue-thumb').addEventListener('click', (e) => {
      e.stopPropagation();
      startPlayback(show.id, next.path);
    });
    item.addEventListener('click', () => openDetail(show.id));
    row.appendChild(item);
  });
}

function renderFolders() {
  folderList.innerHTML = '';
  if (library.watchFolders.length === 0) {
    folderList.innerHTML = '<div class="folder-empty">Aucun dossier ajouté pour l\'instant.</div>';
    return;
  }
  library.watchFolders.forEach((folder, i) => {
    const item = document.createElement('div');
    item.className = 'folder-item';
    item.style.animationDelay = `${Math.min(i * 0.05, 0.3)}s`;
    const shortName = folder.split(/[\\/]/).filter(Boolean).pop() || folder;
    item.innerHTML = `<span class="name" title="${escapeHtml(folder)}">${escapeHtml(shortName)}</span><button title="Retirer">${icon('close')}</button>`;
    item.querySelector('button').addEventListener('click', async (e) => {
      e.stopPropagation();
      library = await window.api.removeFolder(folder);
      render();
    });
    folderList.appendChild(item);
  });
}

function renderTagCloud() {
  const cloud = document.getElementById('tagCloud');
  const tags = allTags();
  cloud.innerHTML = '';
  if (tags.length === 0) {
    cloud.innerHTML = '<div class="folder-empty">Aucune étiquette. Ajoute-en depuis la fiche d\'une série.</div>';
    return;
  }
  tags.forEach(([tag, count], i) => {
    const chip = document.createElement('button');
    chip.className = 'tag-chip' + (activeTag === tag ? ' active' : '');
    chip.style.animationDelay = `${Math.min(i * 0.03, 0.3)}s`;
    chip.innerHTML = `${escapeHtml(tag)} <span class="tag-count">${count}</span>`;
    chip.addEventListener('click', () => {
      activeTag = activeTag === tag ? null : tag;
      sfx.click();
      render();
    });
    cloud.appendChild(chip);
  });
}

function renderActiveTagFilter() {
  const el = document.getElementById('activeTagFilter');
  el.classList.toggle('hidden', !activeTag);
  if (!activeTag) return;
  el.innerHTML = `<span>Filtré par étiquette : <b>${escapeHtml(activeTag)}</b></span><button class="chip-clear">${icon('close')} retirer</button>`;
  el.querySelector('.chip-clear').addEventListener('click', () => {
    activeTag = null;
    sfx.close();
    render();
  });
}

function checkStorageLimit(totalBytes) {
  const banner = document.getElementById('storageWarningBanner');
  const limitGb = settings.storageLimit || 0;
  if (limitGb <= 0) {
    banner.classList.add('hidden');
    storageBannerDismissed = false;
    return;
  }
  const limitBytes = limitGb * 1024 ** 3;
  if (totalBytes > limitBytes) {
    if (!storageBannerDismissed) {
      document.getElementById('storageBannerText').textContent =
        `Espace de stockage rempli — ${formatBytes(totalBytes)} utilisés sur une limite de ${limitGb} Go.`;
      banner.classList.remove('hidden');
    }
  } else {
    banner.classList.add('hidden');
    storageBannerDismissed = false;
  }
}

// ---------- Notebook profiles ----------

let profiles = [];
let activeProfileId = null;

function profileEntries() {
  return (library.notebook || []).filter((e) => e.profileId === activeProfileId);
}

function renderProfileBar() {
  const bar = document.getElementById('profileBar');
  bar.innerHTML = '';

  profiles.forEach((profile, i) => {
    const count = (library.notebook || []).filter((e) => e.profileId === profile.id).length;
    const chip = document.createElement('div');
    chip.className = 'profile-chip' + (profile.id === activeProfileId ? ' active' : '');
    chip.style.setProperty('--profile-color', profile.color || 'var(--teal)');
    chip.style.animationDelay = `${Math.min(i * 0.04, 0.3)}s`;
    chip.innerHTML = `
      <span class="profile-dot"></span>
      <span class="profile-name" contenteditable="true" spellcheck="false"
            data-id="${profile.id}">${escapeHtml(profile.name)}</span>
      <span class="profile-count">${count}</span>
      ${profiles.length > 1 ? `<button class="profile-del" title="Supprimer ce carnet">${icon('close')}</button>` : ''}
    `;

    chip.addEventListener('click', async (e) => {
      if (e.target.closest('.profile-del') || e.target.closest('.profile-name')) return;
      if (profile.id === activeProfileId) return;
      const result = await window.api.setActiveProfile(profile.id);
      profiles = result.profiles;
      activeProfileId = result.activeProfileId;
      sfx.click();
      renderNotebookPanel();
    });

    const del = chip.querySelector('.profile-del');
    if (del) {
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        const result = await window.api.deleteProfile(profile.id);
        if (result.cancelled) return;
        profiles = result.profiles;
        activeProfileId = result.activeProfileId;
        library.notebook = result.notebook;
        sfx.delete();
        renderNotebookPanel();
      });
    }
    bar.appendChild(chip);
  });

  const addChip = document.createElement('button');
  addChip.className = 'profile-add';
  addChip.textContent = '+ carnet';
  addChip.addEventListener('click', async () => {
    const result = await window.api.addProfile('Nouveau carnet');
    profiles = result.profiles;
    activeProfileId = result.activeProfileId;
    sfx.add();
    renderNotebookPanel();
    // Drop straight into renaming the fresh profile.
    const fresh = document.querySelector('.profile-chip.active .profile-name');
    if (fresh) {
      fresh.focus();
      const range = document.createRange();
      range.selectNodeContents(fresh);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
  });
  bar.appendChild(addChip);
}

function renderNotebookPanel() {
  renderProfileBar();

  const entries = profileEntries();
  const watched = entries.filter((e) => e.watched).length;
  const current = profiles.find((p) => p.id === activeProfileId);
  document.getElementById('notebookSummary').textContent =
    `${current ? current.name + ' — ' : ''}${watched} / ${entries.length} regardés`;

  const list = document.getElementById('notebookList');
  const emptyMsg = document.getElementById('notebookEmpty');
  list.classList.toggle('hidden', entries.length === 0);
  emptyMsg.classList.toggle('hidden', entries.length > 0);

  list.innerHTML = '';
  entries.forEach((entry, i) => {
    const row = document.createElement('div');
    row.className = 'notebook-entry';
    row.style.animationDelay = `${Math.min(i * 0.03, 0.3)}s`;
    const meta = entry.meta;
    const facts = meta ? `
      <div class="notebook-facts">
        ${meta.averageScore ? `<span class="meta-fact">${icon('star', 'solid')} ${meta.averageScore}/100</span>` : ''}
        ${meta.seasonYear ? `<span class="meta-fact">${meta.seasonYear}</span>` : ''}
        ${meta.format ? `<span class="meta-fact">${escapeHtml(meta.format)}</span>` : ''}
        ${meta.totalEpisodes ? `<span class="meta-fact">${meta.totalEpisodes} ép.</span>` : ''}
      </div>
      ${meta.genres && meta.genres.length
        ? `<div class="notebook-genres">${meta.genres.slice(0, 4).map((g) => `<span class="genre-chip">${escapeHtml(g)}</span>`).join('')}</div>`
        : ''}
      ${meta.description ? `<div class="notebook-desc">${escapeHtml(meta.description)}</div>` : ''}
    ` : '';

    row.innerHTML = `
      <div class="notebook-thumb" data-id="${entry.id}" title="Cliquer pour changer l'image">
        ${entry.image ? `<img src="${fileUrl(entry.image)}" alt="" />` : icon('plus')}
      </div>
      <div class="notebook-info">
        <div class="notebook-title" contenteditable="true" spellcheck="false" data-id="${entry.id}">${escapeHtml(entry.title)}</div>
        ${facts}
        ${meta && meta.siteUrl ? `<button class="notebook-link" data-url="${escapeHtml(meta.siteUrl)}">${icon('external')} ${sourceName(meta)}</button>` : ''}
      </div>
      <button class="notebook-identify" data-id="${entry.id}" data-title="${escapeHtml(entry.title)}" title="${meta ? 'Ré-identifier' : 'Identifier en ligne'}">${icon('scan')}</button>
      ${meta ? `<button class="notebook-meta-clear" data-id="${entry.id}" title="Dissocier la fiche">${icon('unlink')}</button>` : ''}
      <span class="ep-checkbox ${entry.watched ? 'watched' : ''}" data-id="${entry.id}" title="Marquer comme vu"></span>
      <button class="notebook-delete" data-id="${entry.id}" title="Supprimer">${icon('close')}</button>
    `;
    list.appendChild(row);
  });
}

async function openNotebook() {
  library.notebook = library.notebook || [];
  const result = await window.api.getProfiles();
  profiles = result.profiles;
  activeProfileId = result.activeProfileId;
  renderNotebookPanel();
  notebookOverlay.classList.remove('hidden');
  notebookPanel.classList.remove('hidden');
  sfx.open();
}

function closeNotebook() {
  notebookOverlay.classList.add('hidden');
  notebookPanel.classList.add('hidden');
}

function renderStats(shows) {
  const totalEpisodes = shows.reduce((sum, s) => sum + s.episodes.length, 0);
  const totalWatched = shows.reduce((sum, s) => sum + watchedCount(s), 0);
  const totalSize = shows.reduce((sum, s) => sum + (s.totalSizeBytes || 0), 0);
  statsEl.innerHTML = `
    <div><b>${shows.length}</b> séries</div>
    <div><b>${totalWatched}</b> / ${totalEpisodes} épisodes vus</div>
    <div><b>${formatBytes(totalSize)}</b> sur le disque</div>
  `;
  checkStorageLimit(totalSize);
}

function computeStats() {
  const shows = Object.values(library.shows);
  const history = library.history || [];

  // Watched episodes come from the ledger, not the disk, so freeing space
  // never erases what you have already seen.
  const watchedEpisodes = history.map((entry) => ({
    ...entry,
    showTitle: entry.showTitle,
  }));
  const archived = history.filter((entry) => entry.missing);

  const liveEpisodes = [];
  shows.forEach((s) => s.episodes.forEach((e) => liveEpisodes.push({ ...e, showId: s.id, showTitle: s.title })));

  // Archived episodes are gone from disk but still count towards the total.
  const totalEpisodes = liveEpisodes.length + archived.length;

  const watchedWithDuration = watchedEpisodes.filter((e) => e.durationSec);
  const totalSeconds = watchedWithDuration.reduce((sum, e) => sum + e.durationSec, 0);
  const avgSec = watchedWithDuration.length > 0 ? totalSeconds / watchedWithDuration.length : null;

  const unwatchedCount = Math.max(0, totalEpisodes - watchedEpisodes.length);
  const timeLeftSec = avgSec ? avgSec * unwatchedCount : null;

  // Most-watched series is counted from the ledger, so a series whose files
  // were deleted entirely still shows up.
  const perShow = new Map();
  watchedEpisodes.forEach((e) => {
    const key = e.showId || e.showTitle;
    const record = perShow.get(key) || { title: e.showTitle, count: 0 };
    record.count++;
    record.title = e.showTitle || record.title;
    perShow.set(key, record);
  });
  let topShow = null;
  let maxWatched = 0;
  perShow.forEach((record) => {
    if (record.count > maxWatched) { maxWatched = record.count; topShow = { title: record.title }; }
  });

  let marathonShow = null;
  let maxRemaining = 0;
  shows.forEach((s) => {
    const remaining = s.episodes.filter((e) => !e.watched).length;
    if (remaining > maxRemaining) { maxRemaining = remaining; marathonShow = s; }
  });

  // streak: distinct days with at least one watched episode
  const dayStrings = [...new Set(
    watchedEpisodes.filter((e) => e.watchedAt).map((e) => new Date(e.watchedAt).toDateString())
  )].map((ds) => new Date(ds));
  dayStrings.sort((a, b) => a - b);

  let currentStreak = 0;
  if (dayStrings.length > 0) {
    const oneDay = 86400000;
    const today = new Date(); today.setHours(0,0,0,0);
    const lastDay = new Date(dayStrings[dayStrings.length - 1]); lastDay.setHours(0,0,0,0);
    const gapFromToday = Math.round((today - lastDay) / oneDay);
    if (gapFromToday <= 1) {
      currentStreak = 1;
      for (let i = dayStrings.length - 1; i > 0; i--) {
        const diff = Math.round((dayStrings[i] - dayStrings[i - 1]) / oneDay);
        if (diff === 1) currentStreak++;
        else break;
      }
    }
  }

  const weekdayCounts = [0, 0, 0, 0, 0, 0, 0];
  watchedEpisodes.forEach((e) => {
    if (e.watchedAt) weekdayCounts[new Date(e.watchedAt).getDay()]++;
  });
  let bestDayIdx = null;
  let bestDayCount = 0;
  weekdayCounts.forEach((c, i) => { if (c > bestDayCount) { bestDayCount = c; bestDayIdx = i; } });

  const recentActivity = watchedEpisodes
    .filter((e) => e.watchedAt)
    .sort((a, b) => b.watchedAt - a.watchedAt)
    .slice(0, 8);

  const probedCount = watchedWithDuration.length + liveEpisodes.filter((e) => e.durationSec && !e.watched).length;

  return {
    shows, totalEpisodes, watchedEpisodes, totalSeconds, watchedWithDurationCount: watchedWithDuration.length,
    timeLeftSec, topShow, maxWatched, marathonShow, maxRemaining, currentStreak,
    bestDayIdx, bestDayCount, recentActivity, probedCount, totalAllEpisodes: totalEpisodes,
    archivedCount: archived.length,
    archivedSeconds: archived.reduce((sum, e) => sum + (e.durationSec || 0), 0),
  };
}

function dayKey(date) {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

// A year of activity as 53 weekly columns of 7 day-cells, GitHub style.
function renderHeatmap(watchedEpisodes) {
  const container = document.getElementById('activityHeatmap');
  const monthsRow = document.getElementById('heatmapMonths');

  const counts = new Map();
  watchedEpisodes.forEach((e) => {
    if (!e.watchedAt) return;
    const key = dayKey(new Date(e.watchedAt));
    counts.set(key, (counts.get(key) || 0) + 1);
  });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  // Start on the Sunday that begins the week 52 weeks back.
  const start = new Date(today);
  start.setDate(start.getDate() - 364 - today.getDay());

  const max = Math.max(1, ...counts.values());
  container.innerHTML = '';
  monthsRow.innerHTML = '';

  let lastMonth = -1;
  for (let week = 0; week < 53; week++) {
    const column = document.createElement('div');
    column.className = 'heatmap-col';
    column.style.animationDelay = `${week * 0.008}s`;

    const firstOfWeek = new Date(start);
    firstOfWeek.setDate(start.getDate() + week * 7);
    const label = document.createElement('span');
    label.className = 'heatmap-month';
    if (firstOfWeek.getMonth() !== lastMonth && firstOfWeek <= today) {
      label.textContent = MONTHS_FR[firstOfWeek.getMonth()];
      lastMonth = firstOfWeek.getMonth();
    }
    monthsRow.appendChild(label);

    for (let day = 0; day < 7; day++) {
      const date = new Date(start);
      date.setDate(start.getDate() + week * 7 + day);
      const cell = document.createElement('span');
      if (date > today) {
        cell.className = 'heatmap-cell empty';
      } else {
        const count = counts.get(dayKey(date)) || 0;
        const level = count === 0 ? 0 : Math.min(4, Math.ceil((count / max) * 4));
        cell.className = `heatmap-cell level-${level}`;
        cell.title = `${date.toLocaleDateString('fr-FR')} — ${count} épisode${count > 1 ? 's' : ''}`;
      }
      column.appendChild(cell);
    }
    container.appendChild(column);
  }
}

function renderStatsPanel() {
  const s = computeStats();

  document.getElementById('statTotalTime').textContent = formatDuration(s.totalSeconds);
  document.getElementById('statEpisodesWatched').textContent = `${s.watchedEpisodes.length} / ${s.totalEpisodes}`;
  document.getElementById('statShowsCount').textContent = s.shows.length;
  document.getElementById('statTimeLeft').textContent = s.timeLeftSec != null ? formatDuration(s.timeLeftSec) : '—';
  document.getElementById('statTopShow').textContent = s.topShow ? `${s.topShow.title} (${s.maxWatched} ép.)` : '—';
  document.getElementById('statMarathonShow').textContent = s.marathonShow && s.maxRemaining > 0
    ? `${s.marathonShow.title} (${s.maxRemaining} restants)` : 'Tout est vu !';
  document.getElementById('statStreak').textContent = s.currentStreak > 0
    ? `${s.currentStreak} jour${s.currentStreak > 1 ? 's' : ''}` : '—';
  document.getElementById('statBestDay').textContent = s.bestDayIdx != null
    ? `${WEEKDAYS_FR[s.bestDayIdx]} (${s.bestDayCount} ép.)` : '—';

  const cards = document.querySelectorAll('.stats-grid .stat-card');
  cards.forEach((c, i) => { c.style.animationDelay = `${i * 0.05}s`; });

  const archiveNote = document.getElementById('archiveNote');
  if (s.archivedCount > 0) {
    archiveNote.classList.remove('hidden');
    archiveNote.innerHTML = `<strong>${s.archivedCount} épisode(s)</strong> supprimés du disque mais conservés dans ton historique`
      + (s.archivedSeconds ? ` — ${formatDuration(s.archivedSeconds)} de visionnage préservées.` : '.');
  } else {
    archiveNote.classList.add('hidden');
    archiveNote.textContent = '';
  }

  const note = document.getElementById('statsProbeNote');
  if (s.probedCount < s.totalAllEpisodes) {
    note.textContent = `Durées détectées pour ${s.probedCount}/${s.totalAllEpisodes} vidéos — l'analyse continue en arrière-plan (certains formats comme .mkv peuvent ne pas être mesurables).`;
  } else {
    note.textContent = '';
  }

  renderHeatmap(s.watchedEpisodes);
  renderHealth();

  const list = document.getElementById('recentActivity');
  list.innerHTML = '';
  if (s.recentActivity.length === 0) {
    list.innerHTML = '<div class="folder-empty">Rien coché comme vu pour l\'instant.</div>';
  }
  s.recentActivity.forEach((e, i) => {
    const row = document.createElement('div');
    row.className = 'activity-row';
    row.style.animationDelay = `${i * 0.04}s`;
    row.innerHTML = `
      <span class="activity-show">${escapeHtml(e.showTitle)}</span>
      <span class="activity-ep">${escapeHtml(e.name)}</span>
      <span class="activity-time">${formatRelativeTime(e.watchedAt)}</span>
    `;
    list.appendChild(row);
  });
}

function openStats() {
  renderStatsPanel();
  statsOverlay.classList.remove('hidden');
  statsPanel.classList.remove('hidden');
  sfx.open();
}

function closeStats() {
  statsOverlay.classList.add('hidden');
  statsPanel.classList.add('hidden');
}

// ---------- Background duration probing ----------

function probeDuration(filePath) {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      video.src = '';
      video.remove();
      resolve(val);
    };
    video.onloadedmetadata = () => finish(video.duration && isFinite(video.duration) ? video.duration : null);
    video.onerror = () => finish(null);
    setTimeout(() => finish(null), 6000);
    video.src = fileUrl(filePath);
  });
}

let probingActive = false;

async function probeMissingDurations() {
  if (probingActive) return;
  probingActive = true;

  const targets = [];
  Object.values(library.shows).forEach((s) => {
    s.episodes.forEach((e) => {
      if (!e.durationSec) targets.push({ showId: s.id, ep: e });
    });
  });

  for (const t of targets) {
    const sec = await probeDuration(t.ep.path);
    if (sec) {
      await window.api.setDuration(t.showId, t.ep.path, sec);
      const show = library.shows[t.showId];
      if (show) {
        const liveEp = show.episodes.find((e) => e.path === t.ep.path);
        if (liveEp) liveEp.durationSec = sec;
      }
      if (!statsPanel.classList.contains('hidden')) renderStatsPanel();
    }
  }
  probingActive = false;
}

function renderPaletteRow() {
  const row = document.getElementById('paletteRow');
  row.innerHTML = '';
  PALETTES.forEach((p) => {
    const btn = document.createElement('button');
    const isActive = settings.accentPrimary === p.primary && settings.accentSecondary === p.secondary;
    btn.className = 'palette-swatch' + (isActive ? ' active' : '');
    btn.title = p.name;
    btn.innerHTML = `<span style="background:${p.primary}"></span><span style="background:${p.secondary}"></span>`;
    btn.addEventListener('click', async () => {
      settings.accentPrimary = p.primary;
      settings.accentSecondary = p.secondary;
      applySettings();
      await persistSettings({ accentPrimary: p.primary, accentSecondary: p.secondary });
    });
    row.appendChild(btn);
  });
}

function applySettings() {
  document.documentElement.style.setProperty('--accent', settings.accentPrimary);
  document.documentElement.style.setProperty('--accent-dim', hexToRgba(settings.accentPrimary, 0.2));
  document.documentElement.style.setProperty('--teal', settings.accentSecondary);
  document.documentElement.style.setProperty('--teal-dim', hexToRgba(settings.accentSecondary, 0.2));

  const cardMinMap = { compact: '120px', normal: '160px', large: '210px' };
  document.documentElement.style.setProperty('--card-min-width', cardMinMap[settings.cardSize] || '160px');

  document.body.classList.toggle('theme-light', settings.theme === 'light');
  document.body.classList.toggle('no-animations', !settings.animations);
  document.body.classList.toggle('custom-cursor', !!settings.customCursor);

  applyBackground();

  const profileBtn = document.getElementById('profileBtn');
  const displayName = (settings.userName || '').trim();
  profileBtn.innerHTML = `<span>${escapeHtml(displayName || 'Profil')}</span>`
    + `<span class="avatar-badge">${displayName ? escapeHtml(displayName[0].toUpperCase()) : icon('user')}</span>`;

  document.getElementById('userNameInput').value = settings.userName || '';
  document.getElementById('accentPrimaryPicker').value = settings.accentPrimary;
  document.getElementById('accentSecondaryPicker').value = settings.accentSecondary;
  document.getElementById('animationsToggle').checked = settings.animations;
  document.getElementById('cursorToggle').checked = settings.customCursor;
  document.getElementById('soundToggle').checked = settings.soundEffects;
  document.getElementById('internalPlayerToggle').checked = settings.internalPlayer !== false;
  document.getElementById('autoWatchedToggle').checked = settings.autoMarkWatched !== false;
  document.getElementById('autoSkipToggle').checked = !!settings.autoSkipIntro;
  document.getElementById('discordToggle').checked = !!settings.discordPresence;
  document.getElementById('discordTitleToggle').checked = settings.discordShowTitle !== false;
  document.getElementById('storageLimitInput').value = settings.storageLimit || '';
  document.getElementById('translateToggle').checked = settings.translateSynopsis !== false;
  document.getElementById('deeplKeyInput').value = settings.deeplKey || '';
  document.getElementById('mobileAccessToggle').checked = !!settings.mobileAccess;
  document.getElementById('mobilePortInput').value = settings.mobilePort || 8477;

  document.querySelectorAll('#cardSizeSegmented .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.value === settings.cardSize);
  });
  document.querySelectorAll('#themeSegmented .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.value === settings.theme);
  });

  renderPaletteRow();
}

// The wallpaper is a fixed layer under the interface. Blur and dim are applied
// to the image itself so the panels above it keep their exact colours.
function applyBackground() {
  const backdrop = document.getElementById('appBackdrop');
  const preview = document.getElementById('bgPreview');
  const url = fileUrl(settings.backgroundImage);
  const blur = Number.isFinite(Number(settings.blur)) ? Number(settings.blur) : 10;
  const dim = Number.isFinite(Number(settings.dim)) ? Number(settings.dim) : 45;

  document.body.classList.toggle('has-bg', !!url);
  backdrop.style.backgroundImage = url ? `url("${url}")` : '';
  backdrop.style.setProperty('--bg-blur', blur + 'px');
  backdrop.style.setProperty('--bg-dim', dim / 100);

  preview.style.backgroundImage = url ? `url("${url}")` : '';
  preview.classList.toggle('filled', !!url);
  document.getElementById('bgControls').classList.toggle('hidden', !url);
  document.getElementById('clearBgBtn').disabled = !url;
  document.getElementById('bgBlurRange').value = blur;
  document.getElementById('bgDimRange').value = dim;
  document.getElementById('bgBlurValue').textContent = blur + ' px';
  document.getElementById('bgDimValue').textContent = dim + ' %';
}

async function persistSettings(partial) {
  const updated = await window.api.updateSettings(partial);
  settings = updated;
}

function renderDiscordStatus(status) {
  const el = document.getElementById('discordStatus');
  if (!status.enabled) { el.textContent = ''; return; }
  el.textContent = status.connected
    ? 'Connecté à Discord.'
    : "Discord non détecté — assure-toi que l'application est ouverte.";
}

function openSettings() {
  applySettings();
  window.api.getMobileStatus().then(renderMobileStatus);
  window.api.getDiscordStatus().then(renderDiscordStatus);
  refreshCloudSettings();
  window.api.updateStatus().then(renderUpdate);
  settingsOverlay.classList.remove('hidden');
  settingsPanel.classList.remove('hidden');
  sfx.open();
}

function closeSettings() {
  settingsOverlay.classList.add('hidden');
  settingsPanel.classList.add('hidden');
}

function openDetail(showId) {
  activeShowId = showId;
  overlay.classList.remove('hidden');
  detailPanel.classList.remove('hidden');
  sfx.open();
  renderDetail(library.shows[showId]);
}

function closeDetail() {
  activeShowId = null;
  overlay.classList.add('hidden');
  detailPanel.classList.add('hidden');
}

let showOriginalSynopsis = false;

// Une fiche peut venir d'AniList ou de Kitsu : ne jamais afficher un nom en dur,
// sinon un bouton « Voir sur AniList » ouvrirait une page Kitsu.
function sourceName(meta) {
  return meta && meta.source === 'kitsu' ? 'Kitsu' : 'AniList';
}

function renderMetaBlock(show) {
  const block = document.getElementById('detailMetaBlock');
  const meta = show.meta;
  if (!meta) {
    block.classList.add('hidden');
    block.innerHTML = '';
    return;
  }
  block.classList.remove('hidden');

  const missing = meta.totalEpisodes && meta.totalEpisodes > show.episodes.length
    ? `<div class="meta-missing">${icon('warning')} ${meta.totalEpisodes - show.episodes.length} épisode(s) manquant(s) sur ton disque — ${show.episodes.length}/${meta.totalEpisodes}</div>`
    : '';

  block.innerHTML = `
    <div class="settings-section-title">Fiche ${sourceName(meta)}</div>
    <div class="meta-facts">
      ${meta.averageScore ? `<span class="meta-fact">${icon('star', 'solid')} ${meta.averageScore}/100</span>` : ''}
      ${meta.seasonYear ? `<span class="meta-fact">${meta.seasonYear}</span>` : ''}
      ${meta.format ? `<span class="meta-fact">${escapeHtml(meta.format)}</span>` : ''}
      ${meta.totalEpisodes ? `<span class="meta-fact">${meta.totalEpisodes} ép.</span>` : ''}
      ${meta.status ? `<span class="meta-fact">${escapeHtml(meta.status)}</span>` : ''}
    </div>
    ${missing}
    ${meta.genres && meta.genres.length
      ? `<div class="meta-genres">${meta.genres.map((g) => `<span class="genre-chip">${escapeHtml(g)}</span>`).join('')}</div>`
      : ''}
    ${meta.description ? `
      <p class="meta-description">${escapeHtml(showOriginalSynopsis ? meta.description : (meta.descriptionFr || meta.description))}</p>
      ${meta.descriptionFr
        ? `<button class="synopsis-toggle" id="synopsisToggle">${showOriginalSynopsis ? 'Voir la traduction' : 'Voir l’original'}</button>`
        : `<span class="synopsis-note">${meta.translationError ? 'Traduction indisponible : ' + escapeHtml(meta.translationError) : 'Synopsis en anglais'}</span>`}
    ` : ''}
    <div class="detail-buttons">
      ${meta.siteUrl ? `<button class="btn ghost small" id="metaLinkBtn">${icon('external')} Voir sur ${sourceName(meta)}</button>` : ''}
      <button class="btn ghost small" id="metaClearBtn">${icon('unlink')} Dissocier</button>
    </div>
  `;

  const toggle = document.getElementById('synopsisToggle');
  if (toggle) {
    toggle.addEventListener('click', () => {
      showOriginalSynopsis = !showOriginalSynopsis;
      renderPace(show);
  renderMetaBlock(show);
    });
  }

  const linkBtn = document.getElementById('metaLinkBtn');
  if (linkBtn) linkBtn.addEventListener('click', () => window.api.openExternal(meta.siteUrl));

  document.getElementById('metaClearBtn').addEventListener('click', async () => {
    const updated = await window.api.clearMetadata(show.id);
    if (updated) {
      library.shows[show.id] = updated;
      sfx.close();
      render();
    }
  });
}

function renderRating(show) {
  const container = document.getElementById('ratingStars');
  container.innerHTML = '';
  for (let value = 1; value <= 5; value++) {
    const star = document.createElement('button');
    star.className = 'rating-star' + (value <= (show.rating || 0) ? ' on' : '');
    star.innerHTML = icon('star', 'solid');
    star.title = `${value} / 5`;
    star.addEventListener('click', async () => {
      const newValue = show.rating === value ? 0 : value;
      const updated = await window.api.setShowRating(show.id, newValue);
      library.shows[show.id] = updated;
      sfx.toggleOn();
      render();
    });
    container.appendChild(star);
  }
}

function renderShowTags(show) {
  const container = document.getElementById('showTags');
  container.innerHTML = '';
  (show.tags || []).forEach((tag, i) => {
    const chip = document.createElement('span');
    chip.className = 'show-tag';
    chip.style.animationDelay = `${Math.min(i * 0.04, 0.3)}s`;
    chip.innerHTML = `${escapeHtml(tag)} <button class="show-tag-remove" title="Retirer">${icon('close')}</button>`;
    chip.querySelector('button').addEventListener('click', async () => {
      const next = (show.tags || []).filter((t) => t !== tag);
      const updated = await window.api.setShowTags(show.id, next);
      library.shows[show.id] = updated;
      sfx.close();
      render();
    });
    container.appendChild(chip);
  });
}

function renderDetail(show) {
  const { total, watched, pct } = showProgress(show);

  const posterImg = document.getElementById('detailPoster');
  posterImg.src = show.poster ? fileUrl(show.poster) : '';
  posterImg.style.display = show.poster ? 'block' : 'none';

  const titleEl = document.getElementById('detailTitle');
  if (document.activeElement !== titleEl) titleEl.textContent = show.title;

  document.getElementById('detailCount').textContent =
    `${total} épisode${total > 1 ? 's' : ''} · ${watched} vu${watched > 1 ? 's' : ''}`;
  document.getElementById('detailSize').textContent = formatBytes(show.totalSizeBytes);
  document.getElementById('detailProgressFill').style.width = pct + '%';

  const next = nextEpisodeFor(show);
  const playNextBtn = document.getElementById('playNextBtn');
  playNextBtn.disabled = !next;
  playNextBtn.innerHTML = next
    ? icon('play', 'solid') + (next.resumeSec ? ` Reprendre à ${formatTimecode(next.resumeSec)}` : ' Lire le prochain')
    : icon('check') + ' Série terminée';

  renderMetaBlock(show);
  renderRating(show);
  renderShowTags(show);

  const notesEl = document.getElementById('showNotes');
  if (document.activeElement !== notesEl) notesEl.value = show.notes || '';

  renderEpisodeList(show);
}

// Which season tab is open, per show.
const seasonTabs = new Map();

// The folder prefix ("S2 — ") is redundant once episodes sit under a season
// heading, and a bare "EP6" filename carries no more information than its number.
function episodeLabel(ep) {
  let name = ep.name || '';
  const dash = name.indexOf(' — ');
  if (dash !== -1) name = name.slice(dash + 3);
  const bare = name.match(/^(?:ep|episode|e)[\s._-]*(\d{1,4})$/i);
  if (bare) return `Épisode ${Number(bare[1])}`;
  return name;
}

function groupBySeason(episodes) {
  const groups = new Map();
  episodes.forEach((ep, idx) => {
    const key = ep.season == null ? 'none' : ep.season;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ep, idx });
  });
  return groups;
}

function buildEpisodeRow(show, ep, idx, grouped) {
  const row = document.createElement('div');
  row.className = 'episode-row' + (ep.watched ? ' is-watched' : '');
  const number = ep.epNum != null ? ep.epNum : idx + 1;
  const code = grouped
    ? String(number).padStart(2, '0')
    : episodeCode(ep, idx);

  const subBadge = ep.subtitles && ep.subtitles.length
    ? `<span class="ep-sub" title="${ep.subtitles.length} fichier(s) de sous-titres">SUB</span>`
    : '';

  row.innerHTML = `
    <span class="ep-num">${code}</span>
    <span class="ep-checkbox ${ep.watched ? 'watched' : ''}"></span>
    <span class="ep-name ${ep.watched ? 'watched' : ''}">${escapeHtml(episodeLabel(ep))}</span>
    ${subBadge}
    <span class="ep-resume ${ep.resumeAt ? 'set' : ''}" title="Cliquer pour noter où tu t'es arrêté">${ep.resumeAt ? icon('play', 'solid') + ' ' + escapeHtml(ep.resumeAt) : '+ reprise'}</span>
    <span class="ep-play" title="Lire">${icon('play', 'solid')}</span>
    <span class="ep-ext" title="Ouvrir dans le lecteur externe">${icon('external')}</span>
  `;

  row.querySelector('.ep-checkbox').addEventListener('click', async (e) => {
    e.stopPropagation();
    const updated = await window.api.toggleWatched(show.id, ep.path);
    library.shows[show.id] = updated;
    const newEp = updated.episodes.find((x) => x.path === ep.path);
    if (newEp && newEp.watched) sfx.toggleOn(); else sfx.toggleOff();
    render();
  });
  row.querySelector('.ep-play').addEventListener('click', (e) => {
    e.stopPropagation();
    startPlayback(show.id, ep.path);
  });
  row.querySelector('.ep-ext').addEventListener('click', async (e) => {
    e.stopPropagation();
    await window.api.playEpisode(ep.path);
  });
  row.querySelector('.ep-resume').addEventListener('click', (e) => {
    e.stopPropagation();
    startResumeEdit(row.querySelector('.ep-resume'), show.id, ep);
  });
  return row;
}

function renderEpisodeList(show) {
  const list = document.getElementById('episodeList');
  list.innerHTML = '';

  const groups = groupBySeason(show.episodes);
  const seasonKeys = [...groups.keys()].filter((k) => k !== 'none').sort((a, b) => a - b);

  // No season information in the filenames: a plain list, no tabs.
  if (seasonKeys.length === 0) {
    groups.get('none').forEach(({ ep, idx }, i) => {
      const row = buildEpisodeRow(show, ep, idx, false);
      row.style.animationDelay = `${Math.min(i * 0.02, 0.4)}s`;
      list.appendChild(row);
    });
    return;
  }

  const orderedKeys = [...seasonKeys, ...(groups.has('none') ? ['none'] : [])];

  // Open on the season holding the next episode to watch.
  let active = seasonTabs.get(show.id);
  if (active === undefined || !groups.has(active)) {
    const next = nextEpisodeFor(show);
    active = orderedKeys.find(
      (k) => next && groups.get(k).some((it) => it.ep.path === next.path)
    );
    if (active === undefined) active = orderedKeys[0];
    seasonTabs.set(show.id, active);
  }

  const tabs = document.createElement('div');
  tabs.className = 'season-tabs';
  orderedKeys.forEach((key) => {
    const items = groups.get(key);
    const watched = items.filter((it) => it.ep.watched).length;
    const complete = watched === items.length;

    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'season-tab'
      + (key === active ? ' active' : '')
      + (complete ? ' complete' : '');
    tab.innerHTML = `
      <span class="season-tab-name">${key === 'none' ? 'Hors saison' : 'S' + key}</span>
      <span class="season-tab-count">${watched}/${items.length}</span>
    `;
    tab.addEventListener('click', () => {
      if (seasonTabs.get(show.id) === key) return;
      seasonTabs.set(show.id, key);
      sfx.click();
      renderEpisodeList(show);
    });
    tabs.appendChild(tab);
  });
  list.appendChild(tabs);

  const panel = document.createElement('div');
  panel.className = 'season-panel';
  groups.get(active).forEach(({ ep, idx }, i) => {
    const row = buildEpisodeRow(show, ep, idx, true);
    row.style.animationDelay = `${Math.min(i * 0.018, 0.28)}s`;
    panel.appendChild(row);
  });
  list.appendChild(panel);
}

function startResumeEdit(el, showId, ep) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'ep-resume-input';
  input.placeholder = 'ex: 12:34';
  input.value = ep.resumeAt || '';
  el.replaceWith(input);
  input.focus();
  input.select();

  const commit = async () => {
    const value = input.value.trim();
    const updated = await window.api.setResume(showId, ep.path, value);
    library.shows[showId] = updated;
    render();
  };

  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') input.blur();
    if (e.key === 'Escape') { input.value = ep.resumeAt || ''; input.blur(); }
  });
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('blur', commit);
}

// Inline reference to a symbol from the sprite in index.html.
function icon(name, extra) {
  return `<svg class="ico${extra ? ' ' + extra : ''}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ---------- Built-in player ----------

const video = document.getElementById('playerVideo');
let playerShowId = null;
let playerEpPath = null;
let lastSavedAt = 0;
let markedWatchedThisSession = false;
let subtitleUrls = [];

function currentPlayerEpisode() {
  const show = library.shows[playerShowId];
  if (!show) return null;
  return show.episodes.find((e) => e.path === playerEpPath) || null;
}

function releaseSubtitles() {
  subtitleUrls.forEach((url) => URL.revokeObjectURL(url));
  subtitleUrls = [];
  [...video.querySelectorAll('track')].forEach((t) => t.remove());
}

// Chromium only understands WebVTT, so main.js converts .srt on the way in.
async function loadSubtitles(ep) {
  releaseSubtitles();
  const select = document.getElementById('playerSubSelect');
  const loadable = (ep.subtitles || []).filter((p) => ['.srt', '.vtt'].includes(extensionOf(p)));

  select.innerHTML = '<option value="-1">Sous-titres : aucun</option>';
  select.classList.toggle('hidden', loadable.length === 0);
  if (loadable.length === 0) return;

  for (let i = 0; i < loadable.length; i++) {
    const vtt = await window.api.readSubtitle(loadable[i]);
    if (!vtt) continue;
    const url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
    subtitleUrls.push(url);
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = loadable[i].split(/[\\/]/).pop();
    track.src = url;
    video.appendChild(track);

    const option = document.createElement('option');
    option.value = String(video.textTracks.length - 1);
    option.textContent = track.label;
    select.appendChild(option);
  }

  // Show the first track by default when one is available.
  if (video.textTracks.length > 0) {
    for (let i = 0; i < video.textTracks.length; i++) video.textTracks[i].mode = 'disabled';
    video.textTracks[0].mode = 'showing';
    select.value = '0';
  }
}

let statusTimer = null;

// Transient by default: the chip announces an event then gets out of the way.
// Only states that persist (external format, decode failure) stay pinned.
function setPlayerStatus(text, sticky) {
  const node = document.getElementById('playerStatus');
  node.textContent = text || '';
  clearTimeout(statusTimer);
  if (text && !sticky) {
    statusTimer = setTimeout(() => { node.textContent = ''; }, 3000);
  }
}

// Entry point used everywhere: routes to the built-in player or the system one.
async function startPlayback(showId, episodePath) {
  const show = library.shows[showId];
  if (!show) return;
  const ep = show.episodes.find((e) => e.path === episodePath);
  if (!ep) return;

  if (settings.internalPlayer === false) {
    await window.api.playEpisode(episodePath);
    return;
  }

  playerShowId = showId;
  playerEpPath = episodePath;
  markedWatchedThisSession = false;
  lastSavedAt = 0;

  const idx = show.episodes.indexOf(ep);
  document.getElementById('playerTitle').textContent = `${show.title} — ${episodeCode(ep, idx)} · ${ep.name}`;
  playerView.classList.remove('hidden');
  sfx.open();
  updatePlayerNav();

  const fallback = document.getElementById('playerFallback');
  if (!isPlayableInternally(episodePath)) {
    video.pause();
    video.removeAttribute('src');
    releaseSubtitles();
    video.classList.add('hidden');
    fallback.classList.remove('hidden');
    playerShell.classList.add('no-video');
    document.getElementById('playerSubSelect').classList.add('hidden');
    document.getElementById('playerFallbackText').textContent =
      `Le format ${extensionOf(episodePath)} n'est pas décodable par le moteur intégré. Ouvre-le dans ton lecteur habituel — la progression restera à noter à la main.`;
    setPlayerStatus('Format externe', true);
    return;
  }

  video.classList.remove('hidden');
  fallback.classList.add('hidden');
  playerShell.classList.remove('no-video');
  video.playbackRate = Number(speedSelect.value) || 1;
  seekPlayed.style.width = '0%';
  seekBuffered.style.width = '0%';
  seekKnob.style.left = '0%';
  showControls(true);
  video.src = fileUrl(episodePath);
  await loadSubtitles(ep);
  loadSkipForCurrent();
  updateMarkButton();
  setPlayerStatus(ep.resumeSec ? `Reprise à ${formatTimecode(ep.resumeSec)}` : 'Lecture');
  video.play().catch(() => { /* autoplay may be refused; the user can press play */ });
}

function closePlayer() {
  saveResumePosition(true);
  captureResumeThumb();
  window.api.clearDiscordActivity();
  clearTimeout(controlsTimer);
  clearTimeout(statusTimer);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  playerShowId = null;
  playerEpPath = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
  releaseSubtitles();
  playerView.classList.add('hidden');
  render();
}

function saveResumePosition(force) {
  if (!playerShowId || !playerEpPath || !video.duration) return;
  const time = video.currentTime;
  const nearEnd = time > video.duration - 15;
  if (!force && Date.now() - lastSavedAt < 5000) return;
  lastSavedAt = Date.now();

  const seconds = nearEnd || time < 5 ? 0 : time;
  window.api.setResumeSec(playerShowId, playerEpPath, seconds, seconds ? formatTimecode(seconds) : null);
  const ep = currentPlayerEpisode();
  if (ep) {
    ep.resumeSec = seconds || null;
    ep.resumeAt = seconds ? formatTimecode(seconds) : null;
  }
}

async function markPlayerEpisodeWatched() {
  if (markedWatchedThisSession || !playerShowId || !playerEpPath) return;
  markedWatchedThisSession = true;
  const updated = await window.api.setWatched(playerShowId, playerEpPath, true);
  if (updated) library.shows[playerShowId] = updated;
  sfx.toggleOn();
  setPlayerStatus('Marqué comme vu');
  updatePlayerNav();
}

function siblingEpisode(offset) {
  const show = library.shows[playerShowId];
  if (!show) return null;
  const idx = show.episodes.findIndex((e) => e.path === playerEpPath);
  if (idx === -1) return null;
  return show.episodes[idx + offset] || null;
}

function updatePlayerNav() {
  document.getElementById('playerPrevBtn').disabled = !siblingEpisode(-1);
  document.getElementById('playerNextBtn').disabled = !siblingEpisode(1);
}

function goToSibling(offset) {
  const target = siblingEpisode(offset);
  if (!target) return;
  saveResumePosition(true);
  startPlayback(playerShowId, target.path);
}

// Discord activity is only pushed on meaningful events (play, pause, seek) —
// never on timeupdate, since Discord renders the live elapsed bar itself
// once startTimestamp is set.
function pushDiscordActivity() {
  if (!playerShowId || !playerEpPath) return;
  const show = library.shows[playerShowId];
  const ep = currentPlayerEpisode();
  if (!show || !ep) return;
  const idx = show.episodes.indexOf(ep);
  window.api.updateDiscordActivity({
    showTitle: show.title,
    episodeLabel: `${episodeCode(ep, idx)} · ${ep.name}`,
    elapsedSec: video.currentTime,
    durationSec: video.duration && isFinite(video.duration) ? video.duration : null,
    paused: video.paused,
  });
}

video.addEventListener('playing', pushDiscordActivity);
video.addEventListener('pause', pushDiscordActivity);
video.addEventListener('seeked', pushDiscordActivity);

video.addEventListener('loadedmetadata', () => {
  const ep = currentPlayerEpisode();
  if (!ep) return;
  if (video.duration && isFinite(video.duration)) {
    window.api.setDuration(playerShowId, playerEpPath, video.duration);
    ep.durationSec = video.duration;
  }
  if (ep.resumeSec && ep.resumeSec < video.duration - 10) {
    video.currentTime = ep.resumeSec;
  }
});

video.addEventListener('timeupdate', () => {
  if (!video.duration) return;
  saveResumePosition(false);
  if (settings.autoMarkWatched !== false && video.currentTime / video.duration >= 0.9) {
    markPlayerEpisodeWatched();
  }
});

video.addEventListener('ended', async () => {
  await markPlayerEpisodeWatched();
  const next = siblingEpisode(1);
  if (next) {
    setPlayerStatus('Épisode suivant…');
    setTimeout(() => goToSibling(1), 1200);
  } else {
    setPlayerStatus('Fin de la série', true);
  }
});

video.addEventListener('error', () => {
  if (!playerEpPath) return;
  video.classList.add('hidden');
  playerShell.classList.add('no-video');
  document.getElementById('playerFallback').classList.remove('hidden');
  document.getElementById('playerFallbackText').textContent =
    "Le moteur intégré n'a pas réussi à décoder cette vidéo (codec non supporté). Ouvre-la dans ton lecteur habituel.";
  setPlayerStatus('Lecture impossible', true);
});

document.getElementById('playerBack').addEventListener('click', () => { sfx.close(); closePlayer(); });
document.getElementById('playerPrevBtn').addEventListener('click', () => goToSibling(-1));
document.getElementById('playerNextBtn').addEventListener('click', () => goToSibling(1));
document.getElementById('playerExternalBtn').addEventListener('click', () => {
  if (playerEpPath) window.api.playEpisode(playerEpPath);
});
document.getElementById('playerFallbackOpen').addEventListener('click', () => {
  if (playerEpPath) window.api.playEpisode(playerEpPath);
});
document.getElementById('playerSubSelect').addEventListener('change', (e) => {
  const chosen = Number(e.target.value);
  for (let i = 0; i < video.textTracks.length; i++) {
    video.textTracks[i].mode = i === chosen ? 'showing' : 'disabled';
  }
});

// ---------- Player chrome (custom controls) ----------
// The native <video controls> used to handle Space itself, which fought with
// the keyboard shortcut below and made playback resume instantly after a pause.
// Everything is hand-rolled now, so there is exactly one handler per action.

const playerShell = document.getElementById('playerShell');
const playerControls = document.getElementById('playerControls');
const seekBar = document.getElementById('seekBar');
const seekPlayed = document.getElementById('seekPlayed');
const seekBuffered = document.getElementById('seekBuffered');
const seekKnob = document.getElementById('seekKnob');
const seekTooltip = document.getElementById('seekTooltip');
const btnPlay = document.getElementById('btnPlay');
const centerToggle = document.getElementById('centerToggle');
const centerGlyph = document.getElementById('centerGlyph');
const timeCurrent = document.getElementById('timeCurrent');
const timeTotal = document.getElementById('timeTotal');
const btnMute = document.getElementById('btnMute');
const volumeSlider = document.getElementById('volumeSlider');
const speedSelect = document.getElementById('speedSelect');

let controlsTimer = null;
let scrubbing = false;

// A clicked button keeps focus, so the next Space press would activate it on
// top of the shortcut. Dropping focus keeps the two from stacking.
document.querySelectorAll('.pc-btn, .center-toggle').forEach((button) => {
  button.addEventListener('click', (e) => e.currentTarget.blur());
});

function togglePlayback() {
  if (!video.getAttribute('src')) return;
  if (video.paused) video.play().catch(() => { /* user can press play */ });
  else video.pause();
}

function showControls(sticky) {
  playerControls.classList.remove('idle');
  playerShell.classList.remove('cursor-hidden');
  clearTimeout(controlsTimer);
  if (sticky || video.paused) return;
  controlsTimer = setTimeout(() => {
    if (video.paused || scrubbing) return;
    playerControls.classList.add('idle');
    playerShell.classList.add('cursor-hidden');
  }, 2600);
}

function syncPlayGlyph() {
  const glyph = icon(video.paused ? 'play' : 'pause', 'solid');
  btnPlay.innerHTML = glyph;
  centerGlyph.innerHTML = glyph;
  playerShell.classList.toggle('is-paused', video.paused);
  showControls(video.paused);
}

function syncVolumeUi() {
  const level = video.muted ? 0 : video.volume;
  btnMute.innerHTML = icon(level === 0 ? 'volume-mute' : (level < 0.5 ? 'volume-low' : 'volume-high'));
  volumeSlider.value = String(level);
}

function renderProgress() {
  const duration = video.duration;
  if (!duration || !isFinite(duration)) return;
  const pct = Math.min(100, (video.currentTime / duration) * 100);
  seekPlayed.style.width = pct + '%';
  seekKnob.style.left = pct + '%';
  timeCurrent.textContent = formatTimecode(video.currentTime);
  timeTotal.textContent = formatTimecode(duration);
  if (video.buffered.length > 0) {
    const end = video.buffered.end(video.buffered.length - 1);
    seekBuffered.style.width = Math.min(100, (end / duration) * 100) + '%';
  }
}

function ratioFromEvent(e) {
  const rect = seekBar.getBoundingClientRect();
  return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
}

function seekTo(ratio) {
  if (video.duration && isFinite(video.duration)) {
    video.currentTime = ratio * video.duration;
    renderProgress();
  }
}

video.addEventListener('play', syncPlayGlyph);
video.addEventListener('pause', syncPlayGlyph);
video.addEventListener('timeupdate', renderProgress);
video.addEventListener('progress', renderProgress);
video.addEventListener('loadedmetadata', renderProgress);
video.addEventListener('volumechange', syncVolumeUi);
video.addEventListener('click', togglePlayback);

btnPlay.addEventListener('click', togglePlayback);
centerToggle.addEventListener('click', togglePlayback);
document.getElementById('btnBack10').addEventListener('click', () => {
  video.currentTime = Math.max(0, video.currentTime - 10);
});
document.getElementById('btnFwd10').addEventListener('click', () => {
  video.currentTime = Math.min(video.duration || 0, video.currentTime + 10);
});

btnMute.addEventListener('click', () => { video.muted = !video.muted; });
volumeSlider.addEventListener('input', (e) => {
  video.muted = false;
  video.volume = Number(e.target.value);
});
speedSelect.addEventListener('change', (e) => {
  video.playbackRate = Number(e.target.value) || 1;
  e.target.blur();
});

document.getElementById('btnFullscreen').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else playerShell.requestFullscreen().catch(() => { /* not permitted */ });
});

// Scrubbing: pointer capture keeps tracking even outside the bar.
seekBar.addEventListener('pointerdown', (e) => {
  scrubbing = true;
  seekBar.setPointerCapture(e.pointerId);
  seekTo(ratioFromEvent(e));
});
seekBar.addEventListener('pointermove', (e) => {
  const ratio = ratioFromEvent(e);
  if (scrubbing) seekTo(ratio);
  if (video.duration && isFinite(video.duration)) {
    seekTooltip.classList.remove('hidden');
    seekTooltip.textContent = formatTimecode(ratio * video.duration);
    seekTooltip.style.left = (ratio * 100) + '%';
  }
});
seekBar.addEventListener('pointerup', (e) => {
  scrubbing = false;
  seekBar.releasePointerCapture(e.pointerId);
  showControls();
});
seekBar.addEventListener('pointerleave', () => {
  if (!scrubbing) seekTooltip.classList.add('hidden');
});

playerShell.addEventListener('mousemove', () => showControls());
playerControls.addEventListener('mouseenter', () => showControls(true));
playerControls.addEventListener('mouseleave', () => showControls());

// ---------- Skip intro ----------

let currentSkip = null;
let skipAlreadyUsed = false;
let markingStart = null;

function skipInterval() {
  if (!currentSkip || !currentSkip.op) return null;
  const { start, end } = currentSkip.op;
  if (!(end > start)) return null;
  return { start, end };
}

function updateSkipButton() {
  const button = document.getElementById('skipIntroBtn');
  const interval = skipInterval();
  if (!interval || !video.duration) {
    button.classList.add('hidden');
    return;
  }

  const t = video.currentTime;
  // Stop offering it a second before the end, so a click always moves forward.
  const inside = t >= interval.start && t < interval.end - 1;

  if (inside && settings.autoSkipIntro && !skipAlreadyUsed) {
    skipAlreadyUsed = true;
    video.currentTime = interval.end;
    setPlayerStatus('Intro passée');
    button.classList.add('hidden');
    return;
  }
  button.classList.toggle('hidden', !inside);
}

function doSkipIntro() {
  const interval = skipInterval();
  if (!interval) return;
  skipAlreadyUsed = true;
  video.currentTime = interval.end;
  document.getElementById('skipIntroBtn').classList.add('hidden');
  sfx.click();
  setPlayerStatus('Intro passée');
}

async function loadSkipForCurrent() {
  currentSkip = null;
  skipAlreadyUsed = false;
  updateSkipButton();
  if (!playerShowId || !playerEpPath) return;

  const requestedFor = playerEpPath;
  try {
    const resolved = await window.api.resolveSkip(playerShowId, playerEpPath);
    // The user may have moved on while the request was in flight.
    if (requestedFor !== playerEpPath) return;
    currentSkip = resolved;
    updateSkipButton();
  } catch (e) { /* offline: the manual range still applies next time */ }
}

// --- Manual marking, two clicks ---

function updateMarkButton() {
  const button = document.getElementById('markIntroBtn');
  const show = library.shows[playerShowId];
  if (markingStart != null) {
    button.textContent = 'Fin de l’intro';
    button.classList.add('marking');
    return;
  }
  button.classList.remove('marking');
  const manual = show && show.introRange;
  button.textContent = manual ? 'Remarquer l’intro' : 'Marquer l’intro';
}

async function toggleIntroMarking() {
  if (!playerShowId) return;

  if (markingStart == null) {
    markingStart = video.currentTime;
    setPlayerStatus(`Début d’intro à ${formatTimecode(markingStart)}`);
    updateMarkButton();
    return;
  }

  const start = markingStart;
  const end = video.currentTime;
  markingStart = null;
  updateMarkButton();

  if (end <= start + 2) {
    setPlayerStatus('Marquage annulé — intervalle trop court');
    return;
  }

  const updated = await window.api.setIntroRange(playerShowId, start, end);
  if (updated) library.shows[playerShowId] = updated;
  currentSkip = { op: { start, end }, source: 'manual' };
  skipAlreadyUsed = false;
  sfx.add();
  setPlayerStatus(`Intro mémorisée : ${formatTimecode(start)} → ${formatTimecode(end)}`);
  updateSkipButton();
}

video.addEventListener('timeupdate', updateSkipButton);
document.getElementById('skipIntroBtn').addEventListener('click', doSkipIntro);
document.getElementById('markIntroBtn').addEventListener('click', toggleIntroMarking);

// ---------- Bookmarks and resume thumbnail ----------

function renderBookmarks() {
  const bar = document.getElementById('bookmarkBar');
  const ep = currentPlayerEpisode();
  const marks = (ep && ep.bookmarks) || [];

  bar.innerHTML = '';
  bar.classList.toggle('hidden', marks.length === 0);
  if (!video.duration || !isFinite(video.duration)) return;

  marks.forEach((mark) => {
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'bookmark-pin';
    pin.style.left = `${(mark.t / video.duration) * 100}%`;
    pin.title = `${formatTimecode(mark.t)}${mark.note ? ' — ' + mark.note : ''}\n(clic droit pour supprimer)`;
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      video.currentTime = mark.t;
      setPlayerStatus(`Repère ${formatTimecode(mark.t)}`);
    });
    pin.addEventListener('contextmenu', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const updated = await window.api.removeBookmark(playerShowId, playerEpPath, mark.id);
      if (updated) library.shows[playerShowId] = updated;
      sfx.close();
      renderBookmarks();
    });
    bar.appendChild(pin);
  });
}

async function addBookmarkHere() {
  if (!playerShowId || !playerEpPath || !video.duration) return;
  const seconds = video.currentTime;
  const wasPlaying = !video.paused;
  video.pause();

  const note = await promptForNote(formatTimecode(seconds));
  const updated = await window.api.addBookmark(playerShowId, playerEpPath, seconds, note || '');
  if (updated) library.shows[playerShowId] = updated;
  sfx.add();
  setPlayerStatus(`Repère posé à ${formatTimecode(seconds)}`);
  renderBookmarks();
  if (wasPlaying) video.play().catch(() => {});
}

// Electron has no window.prompt, so the note is captured inline.
function promptForNote(timecode) {
  return new Promise((resolve) => {
    const box = document.getElementById('bookmarkPrompt');
    const input = document.getElementById('bookmarkNote');
    document.getElementById('bookmarkTime').textContent = timecode;
    box.classList.remove('hidden');
    input.value = '';
    input.focus();

    const finish = (value) => {
      box.classList.add('hidden');
      input.removeEventListener('keydown', onKey);
      document.getElementById('bookmarkSave').removeEventListener('click', onSave);
      resolve(value);
    };
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(input.value.trim());
      if (e.key === 'Escape') finish('');
    };
    const onSave = () => finish(input.value.trim());
    input.addEventListener('keydown', onKey);
    document.getElementById('bookmarkSave').addEventListener('click', onSave);
  });
}

// Grab the current frame so the "Reprendre" card shows where you stopped.
function captureResumeThumb() {
  if (!playerShowId || !playerEpPath) return;
  if (!video.videoWidth || video.currentTime < 5) return;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = Math.round((video.videoHeight / video.videoWidth) * 320) || 180;
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    const ep = currentPlayerEpisode();
    window.api.saveResumeThumb(playerShowId, playerEpPath, dataUrl).then((saved) => {
      if (saved && ep) ep.resumeThumb = saved;
    });
  } catch (e) { /* tainted canvas or codec quirk: not worth failing over */ }
}

video.addEventListener('pause', captureResumeThumb);
video.addEventListener('loadedmetadata', renderBookmarks);
document.getElementById('bookmarkBtn').addEventListener('click', addBookmarkHere);

// ---------- Random episode ----------

function pickRandomUnwatched() {
  const pool = [];
  Object.values(library.shows).forEach((s) => {
    s.episodes.forEach((e) => { if (!e.watched) pool.push({ showId: s.id, path: e.path }); });
  });
  if (pool.length === 0) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

document.getElementById('randomBtn').addEventListener('click', () => {
  const pick = pickRandomUnwatched();
  if (!pick) {
    setPlayerStatus('');
    return;
  }
  sfx.add();
  startPlayback(pick.showId, pick.path);
});

// ---------- Metadata identification ----------

let metaSearchAbort = false;
// Which record the modal is currently identifying: a scanned show or a notebook entry.
let metaTarget = null;

function openMetaModal(target, presetQuery) {
  if (!target || !target.id) return;
  metaTarget = target;
  metaOverlay.classList.remove('hidden');
  metaModal.classList.remove('hidden');
  document.getElementById('metaModalSub').textContent = target.type === 'notebook'
    ? "Récupère l'affiche, le synopsis et la note de cet anime de ton carnet."
    : 'Récupère le synopsis, la note, les genres et l\'affiche depuis AniList, ou Kitsu si AniList est indisponible.';
  const input = document.getElementById('metaSearchInput');
  input.value = presetQuery || '';
  document.getElementById('metaResults').innerHTML = '';
  sfx.open();
  input.focus();
  input.select();
  runMetaSearch();
}

function closeMetaModal() {
  metaSearchAbort = true;
  metaTarget = null;
  metaOverlay.classList.add('hidden');
  metaModal.classList.add('hidden');
}

async function runMetaSearch() {
  const query = document.getElementById('metaSearchInput').value.trim();
  const results = document.getElementById('metaResults');
  if (!query) return;

  metaSearchAbort = false;
  results.innerHTML = '<div class="meta-loading">Interrogation des bases en ligne…</div>';
  const response = await window.api.searchMetadata(query);
  if (metaSearchAbort) return;

  if (!response.ok) {
    // Le message vient déjà de main.js et porte sa propre explication :
    // ne rien ajouter, sous peine d'accuser le réseau quand AniList est en panne.
    results.innerHTML = `<div class="meta-error">${escapeHtml(response.error)}</div>`;
    return;
  }
  if (response.results.length === 0) {
    results.innerHTML = '<div class="meta-error">Aucun résultat pour cette recherche.</div>';
    return;
  }

  results.innerHTML = '';
  // Quand AniList est tombé, dire d'où viennent les fiches proposées.
  if (response.notice) {
    const note = document.createElement('div');
    note.className = 'meta-notice';
    note.textContent = response.notice;
    results.appendChild(note);
  }
  response.results.forEach((candidate, i) => {
    const card = document.createElement('div');
    card.className = 'meta-result';
    card.style.animationDelay = `${Math.min(i * 0.04, 0.3)}s`;
    card.innerHTML = `
      <div class="meta-result-info">
        <div class="meta-result-title">${escapeHtml(candidate.title)}</div>
        <div class="meta-result-sub">
          ${candidate.seasonYear || '—'} · ${escapeHtml(candidate.format || '—')} ·
          ${candidate.episodes ? candidate.episodes + ' ép.' : 'ép. inconnus'}
          ${candidate.averageScore ? ' · ' + icon('star', 'solid') + ' ' + candidate.averageScore : ''}
        </div>
        <div class="meta-result-desc">${escapeHtml((candidate.description || '').slice(0, 180))}${(candidate.description || '').length > 180 ? '…' : ''}</div>
      </div>
      <button class="btn primary small">Associer</button>
    `;
    card.querySelector('button').addEventListener('click', async () => {
      if (!metaTarget) return;
      const target = metaTarget;
      card.querySelector('button').textContent = '…';

      if (target.type === 'notebook') {
        const notebook = await window.api.applyNotebookMetadata(target.id, candidate);
        if (notebook) {
          library.notebook = notebook;
          sfx.add();
          closeMetaModal();
          renderNotebookPanel();
        }
        return;
      }

      const updated = await window.api.applyMetadata(target.id, candidate);
      if (updated) {
        library.shows[target.id] = updated;
        sfx.add();
        closeMetaModal();
        render();
      }
    });
    results.appendChild(card);
  });
}

document.getElementById('identifyBtn').addEventListener('click', () => {
  if (!activeShowId) return;
  openMetaModal({ type: 'show', id: activeShowId }, library.shows[activeShowId].title);
});
document.getElementById('closeMeta').addEventListener('click', () => { sfx.close(); closeMetaModal(); });
metaOverlay.addEventListener('click', () => { sfx.close(); closeMetaModal(); });
document.getElementById('metaSearchBtn').addEventListener('click', runMetaSearch);
document.getElementById('metaSearchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') runMetaSearch();
});

// ---------- Command palette ----------

let paletteItems = [];
let paletteIndex = 0;

function buildPaletteItems(query) {
  const term = query.trim().toLowerCase();
  const items = [];

  const commands = [
    { label: 'Rescanner les dossiers', hint: 'bibliothèque', run: () => document.getElementById('rescanBtn').click() },
    { label: 'Ajouter un dossier', hint: 'bibliothèque', run: addFolderFlow },
    { label: 'Ouvrir mon profil', hint: 'panneau', run: openStats },
    { label: 'Ouvrir les paramètres', hint: 'panneau', run: openSettings },
    { label: 'Ouvrir mon carnet', hint: 'panneau', run: openNotebook },
    { label: 'Lancer un épisode au hasard', hint: 'lecture', run: () => document.getElementById('randomBtn').click() },
    {
      label: settings.theme === 'dark' ? 'Passer en thème clair' : 'Passer en thème sombre',
      hint: 'apparence',
      run: async () => {
        const next = settings.theme === 'dark' ? 'light' : 'dark';
        settings.theme = next;
        applySettings();
        await persistSettings({ theme: next });
      },
    },
    { label: 'Exporter la bibliothèque', hint: 'sauvegarde', run: () => document.getElementById('exportLibraryBtn').click() },
  ];

  // Resume entries first — they are what you usually reach for.
  Object.values(library.shows)
    .filter((s) => {
      const { total, watched } = showProgress(s);
      return total > 0 && watched < total && watched > 0;
    })
    .sort((a, b) => lastActivity(b) - lastActivity(a))
    .slice(0, 6)
    .forEach((s) => {
      const next = nextEpisodeFor(s);
      if (!next) return;
      items.push({
        label: `Reprendre ${s.title}`,
        hint: episodeCode(next, s.episodes.indexOf(next)),
        run: () => startPlayback(s.id, next.path),
      });
    });

  Object.values(library.shows).forEach((s) => {
    items.push({ label: s.title, hint: 'série', run: () => openDetail(s.id) });
  });

  commands.forEach((c) => items.push(c));

  if (!term) return items.slice(0, 12);
  return items.filter((i) => i.label.toLowerCase().includes(term)).slice(0, 12);
}

function renderPaletteResults() {
  const list = document.getElementById('paletteResults');
  list.innerHTML = '';
  if (paletteItems.length === 0) {
    list.innerHTML = '<div class="palette-empty">Aucune correspondance.</div>';
    return;
  }
  paletteItems.forEach((item, i) => {
    const row = document.createElement('div');
    row.className = 'palette-row-item' + (i === paletteIndex ? ' active' : '');
    row.style.animationDelay = `${Math.min(i * 0.02, 0.16)}s`;
    row.innerHTML = `<span class="palette-label">${escapeHtml(item.label)}</span><span class="palette-hint-tag">${escapeHtml(item.hint)}</span>`;
    row.addEventListener('click', () => runPaletteItem(i));
    list.appendChild(row);
  });
}

function refreshPalette() {
  paletteItems = buildPaletteItems(document.getElementById('paletteInput').value);
  paletteIndex = 0;
  renderPaletteResults();
}

function openPalette() {
  paletteOverlay.classList.remove('hidden');
  const input = document.getElementById('paletteInput');
  input.value = '';
  refreshPalette();
  sfx.open();
  input.focus();
}

function closePalette() {
  paletteOverlay.classList.add('hidden');
}

function runPaletteItem(index) {
  const item = paletteItems[index];
  if (!item) return;
  closePalette();
  sfx.click();
  item.run();
}

document.getElementById('paletteBtn').addEventListener('click', openPalette);
paletteOverlay.addEventListener('click', (e) => {
  if (e.target === paletteOverlay) { sfx.close(); closePalette(); }
});
document.getElementById('paletteInput').addEventListener('input', refreshPalette);
document.getElementById('paletteInput').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    paletteIndex = Math.min(paletteIndex + 1, paletteItems.length - 1);
    renderPaletteResults();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    paletteIndex = Math.max(paletteIndex - 1, 0);
    renderPaletteResults();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    runPaletteItem(paletteIndex);
  }
});

// ---------- Health check ----------
// Everything here comes from data already collected during the scan, so
// spotting a broken download costs nothing extra.

const DEFAULT_EPISODE_SEC = 24 * 60;

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// A file far below its siblings is almost always a truncated download.
function inspectShow(show) {
  const issues = [];
  const episodes = show.episodes || [];
  if (episodes.length === 0) return issues;

  const sizes = episodes.map((e) => e.sizeBytes || 0).filter((s) => s > 0);
  const medianSize = median(sizes);
  const durations = episodes.map((e) => e.durationSec || 0).filter((d) => d > 0);
  const medianDuration = median(durations);

  episodes.forEach((ep) => {
    if (!ep.sizeBytes) {
      issues.push({ ep, kind: 'empty', label: 'fichier vide ou illisible' });
      return;
    }
    if (medianSize > 0 && ep.sizeBytes < medianSize * 0.45) {
      issues.push({
        ep,
        kind: 'truncated',
        label: `taille anormale (${formatBytes(ep.sizeBytes)} contre ${formatBytes(medianSize)} en médiane)`,
      });
      return;
    }
    if (ep.durationSec && medianDuration > 0 && ep.durationSec < medianDuration * 0.5) {
      issues.push({
        ep,
        kind: 'short',
        label: `durée anormale (${formatDuration(ep.durationSec)} contre ${formatDuration(medianDuration)})`,
      });
    }
  });

  // Two files claiming the same season/episode number.
  const seen = new Map();
  episodes.forEach((ep) => {
    if (ep.epNum == null) return;
    const key = `${ep.season == null ? 'x' : ep.season}-${ep.epNum}`;
    if (seen.has(key)) {
      issues.push({ ep, kind: 'duplicate', label: `doublon de ${episodeCode(ep, 0)}` });
    } else {
      seen.set(key, ep);
    }
  });

  return issues;
}

function libraryIssues() {
  const report = [];
  Object.values(library.shows).forEach((show) => {
    const issues = inspectShow(show);
    if (issues.length) report.push({ show, issues });
  });
  return report;
}

function renderHealth() {
  const wrap = document.getElementById('healthReport');
  const report = libraryIssues();
  const total = report.reduce((sum, r) => sum + r.issues.length, 0);

  document.getElementById('healthSummary').textContent = total === 0
    ? 'Aucun problème détecté sur ta bibliothèque.'
    : `${total} fichier(s) suspects dans ${report.length} série(s).`;

  wrap.innerHTML = '';
  report.forEach((entry) => {
    const block = document.createElement('div');
    block.className = 'health-block';
    block.innerHTML = `
      <div class="health-show">${escapeHtml(entry.show.title)}</div>
      ${entry.issues.map((issue) => `
        <div class="health-row">
          <span class="health-kind health-${issue.kind}"></span>
          <span class="health-name">${escapeHtml(issue.ep.name)}</span>
          <span class="health-label">${escapeHtml(issue.label)}</span>
        </div>
      `).join('')}
    `;
    wrap.appendChild(block);
  });
}

// ---------- Finish-by estimate ----------

function paceFor(show) {
  return show.pace && show.pace > 0 ? show.pace : 2;
}

function finishEstimate(show) {
  const { total, watched } = showProgress(show);
  const remaining = total - watched;
  if (remaining <= 0) return null;
  const perDay = paceFor(show);
  const days = Math.ceil(remaining / perDay);
  const date = new Date();
  date.setDate(date.getDate() + days);
  return { remaining, perDay, days, date };
}

function renderPace(show) {
  const wrap = document.getElementById('paceBlock');
  const estimate = finishEstimate(show);
  if (!estimate) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }
  wrap.classList.remove('hidden');
  wrap.innerHTML = `
    <div class="pace-row">
      <span class="pace-label">À</span>
      <input id="paceInput" class="pace-input" type="number" min="1" max="24" value="${estimate.perDay}" />
      <span class="pace-label">épisode(s) par jour, terminé le</span>
      <span class="pace-date">${estimate.date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}</span>
    </div>
    <div class="pace-sub">${estimate.remaining} restants · ${estimate.days} jour(s)</div>
  `;
  document.getElementById('paceInput').addEventListener('change', async (e) => {
    const updated = await window.api.setShowPace(show.id, e.target.value);
    library.shows[show.id] = updated;
    renderPace(library.shows[show.id]);
  });
}

// ---------- Tonight's session ----------

function episodeLength(ep) {
  return ep.durationSec && ep.durationSec > 0 ? ep.durationSec : DEFAULT_EPISODE_SEC;
}

// Fill the available time: unfinished episodes first, then the next unwatched
// of series already started, then everything else.
function buildSession(minutes) {
  const budget = minutes * 60;
  const shows = Object.values(library.shows);

  const scored = shows
    .map((show) => {
      const next = nextEpisodeFor(show);
      if (!next) return null;
      const { watched } = showProgress(show);
      let priority = 2;
      if (next.resumeSec > 0) priority = 0;
      else if (watched > 0) priority = 1;
      return { show, priority, activity: lastActivity(show) };
    })
    .filter(Boolean)
    .sort((a, b) => a.priority - b.priority || b.activity - a.activity);

  const queue = [];
  let used = 0;
  const consumed = new Map();

  for (const { show } of scored) {
    const episodes = show.episodes.filter((e) => !e.watched);
    for (const ep of episodes) {
      const already = consumed.get(show.id) || 0;
      const remaining = episodeLength(ep) - (ep.resumeSec || 0);
      if (used + remaining > budget) break;
      queue.push({ show, ep, seconds: remaining });
      used += remaining;
      consumed.set(show.id, already + 1);
      if (queue.length >= 12) break;
    }
    if (used >= budget * 0.9 || queue.length >= 12) break;
  }
  return { queue, used };
}

function renderSession(minutes) {
  const list = document.getElementById('sessionList');
  const { queue, used } = buildSession(minutes);

  document.getElementById('sessionSummary').textContent = queue.length === 0
    ? 'Rien à proposer — tout est vu, ou le temps est trop court pour un épisode.'
    : `${queue.length} épisode(s) · ${formatDuration(used)} sur ${minutes} min disponibles`;

  list.innerHTML = '';
  queue.forEach((item, i) => {
    const idx = item.show.episodes.indexOf(item.ep);
    const row = document.createElement('div');
    row.className = 'session-row';
    row.style.animationDelay = `${Math.min(i * 0.04, 0.3)}s`;
    row.innerHTML = `
      <span class="session-index">${i + 1}</span>
      <div class="session-info">
        <div class="session-title">${escapeHtml(item.show.title)}</div>
        <div class="session-sub">${episodeCode(item.ep, idx)} · ${formatDuration(item.seconds)}${item.ep.resumeSec ? ' (reprise)' : ''}</div>
      </div>
      <button class="btn ghost small session-play">${icon('play', 'solid')} Lancer</button>
    `;
    row.querySelector('.session-play').addEventListener('click', () => {
      closeSession();
      startPlayback(item.show.id, item.ep.path);
    });
    list.appendChild(row);
  });
}

function openSession() {
  document.getElementById('sessionOverlay').classList.remove('hidden');
  document.getElementById('sessionPanel').classList.remove('hidden');
  sfx.open();
  const active = document.querySelector('.session-time.active');
  renderSession(Number(active ? active.dataset.minutes : 60));
}

function closeSession() {
  document.getElementById('sessionOverlay').classList.add('hidden');
  document.getElementById('sessionPanel').classList.add('hidden');
}

document.getElementById('sessionBtn').addEventListener('click', openSession);
document.getElementById('closeSession').addEventListener('click', () => { sfx.close(); closeSession(); });
document.getElementById('sessionOverlay').addEventListener('click', () => { sfx.close(); closeSession(); });

document.getElementById('sessionTimes').addEventListener('click', (e) => {
  const button = e.target.closest('.session-time');
  if (!button) return;
  document.querySelectorAll('.session-time').forEach((b) => b.classList.toggle('active', b === button));
  sfx.click();
  renderSession(Number(button.dataset.minutes));
});

// ---------- Automatic filing ----------

let organisePlan = [];

async function openOrganise() {
  document.getElementById('organiseOverlay').classList.remove('hidden');
  document.getElementById('organisePanel').classList.remove('hidden');
  sfx.open();

  const list = document.getElementById('organiseList');
  const summary = document.getElementById('organiseSummary');
  const apply = document.getElementById('organiseApply');
  apply.disabled = true;
  summary.textContent = 'Analyse des fichiers isolés…';
  list.innerHTML = '';

  const result = await window.api.planOrganise();
  organisePlan = result.plan || [];
  const movable = organisePlan.filter((p) => !p.collision);

  if (organisePlan.length === 0 && (result.problems || []).length === 0) {
    summary.textContent = 'Aucun fichier isolé — tout est déjà rangé.';
    return;
  }

  summary.textContent = `${movable.length} fichier(s) à ranger`
    + (organisePlan.length - movable.length ? `, ${organisePlan.length - movable.length} déjà présent(s)` : '');
  apply.disabled = movable.length === 0;

  organisePlan.forEach((item, i) => {
    const row = document.createElement('div');
    row.className = 'organise-row' + (item.collision ? ' skipped' : '');
    row.style.animationDelay = `${Math.min(i * 0.02, 0.3)}s`;
    row.innerHTML = `
      <div class="organise-from">${escapeHtml(item.fromName)}</div>
      <div class="organise-to">
        <span class="organise-arrow">→</span>
        <span>${escapeHtml(item.toName)}</span>
        ${item.isNewShow ? '<span class="organise-tag">nouvelle série</span>' : ''}
        ${item.collision ? '<span class="organise-tag warn">déjà présent</span>' : ''}
      </div>
    `;
    list.appendChild(row);
  });

  (result.problems || []).forEach((problem) => {
    const row = document.createElement('div');
    row.className = 'organise-row skipped';
    row.innerHTML = `
      <div class="organise-from">${escapeHtml(problem.file)}</div>
      <div class="organise-to"><span class="organise-tag warn">${escapeHtml(problem.reason)}</span></div>
    `;
    list.appendChild(row);
  });
}

function closeOrganise() {
  document.getElementById('organiseOverlay').classList.add('hidden');
  document.getElementById('organisePanel').classList.add('hidden');
}

document.getElementById('organiseBtn').addEventListener('click', openOrganise);
document.getElementById('closeOrganise').addEventListener('click', () => { sfx.close(); closeOrganise(); });
document.getElementById('organiseOverlay').addEventListener('click', () => { sfx.close(); closeOrganise(); });

document.getElementById('organiseApply').addEventListener('click', async (e) => {
  e.target.disabled = true;
  document.getElementById('organiseSummary').textContent = 'Rangement en cours…';
  const result = await window.api.applyOrganise(organisePlan);
  library = result.data;
  sfx.add();
  render();
  closeOrganise();
  const failed = (result.failures || []).length;
  document.getElementById('organiseSummary').textContent = failed
    ? `${result.moved} rangés, ${failed} en échec.`
    : `${result.moved} fichier(s) rangés.`;
});

// ---------- Stockage Discord ----------
// Le panneau n'affiche que ce que main.js lui renvoie : des clés, des noms et
// des chemins relatifs. Il ne voit jamais le token ni les liens Discord.

let cloudCatalog = null;
let cloudForums = null;
let cloudLoadTicket = 0;
let cloudReport = '';
const cloudExpanded = new Set();
const cloudDownloads = {
  current: null,
  currentName: '',
  received: 0,
  total: 0,
  queued: new Set(),
  failed: new Map(),
};

function cloudEpisodeState(ep) {
  if (ep.local) return 'local';
  if (cloudDownloads.current === ep.key) return 'downloading';
  if (cloudDownloads.queued.has(ep.key)) return 'queued';
  if (cloudDownloads.failed.has(ep.key)) return 'failed';
  return 'remote';
}

function cloudPercent() {
  const { received, total } = cloudDownloads;
  return total ? Math.min(100, Math.round((received / total) * 100)) : 0;
}

function renderCloudEpisode(ep, idx) {
  const state = cloudEpisodeState(ep);
  let action;
  if (state === 'local') action = `<span class="cloud-tag ok">${icon('check')} Sur le disque</span>`;
  else if (state === 'downloading') action = `<span class="cloud-tag live" data-progress="${escapeHtml(ep.key)}">${cloudPercent()} %</span>`;
  else if (state === 'queued') action = '<span class="cloud-tag">En file</span>';
  else {
    action = `<button class="btn tiny ghost cloud-get" data-key="${escapeHtml(ep.key)}">${icon('download')} `
      + `${state === 'failed' ? 'Réessayer' : 'Télécharger'}</button>`;
  }
  const error = state === 'failed'
    ? `<div class="cloud-ep-error">${escapeHtml(cloudDownloads.failed.get(ep.key))}</div>`
    : '';
  return `
    <div class="cloud-ep ${state}">
      <span class="cloud-ep-code">${episodeCode(ep, idx)}</span>
      <div class="cloud-ep-info">
        <div class="cloud-ep-name" title="${escapeHtml(ep.filename)}">${escapeHtml(ep.filename)}</div>
        <div class="cloud-ep-target">${formatBytes(ep.size)} · rangé dans ${escapeHtml(ep.target)}</div>
        ${error}
      </div>
      ${action}
    </div>`;
}

function renderCloudSeries(series) {
  const open = cloudExpanded.has(series.id);
  const total = series.episodes.length;
  const pending = series.episodes.filter((ep) => ['remote', 'failed'].includes(cloudEpisodeState(ep)));
  const sub = series.missingCount === 0
    ? `${total} épisode(s) · tout est sur le disque`
    : `${total} épisode(s) · ${series.missingCount} à télécharger · ${formatBytes(series.missingBytes)}`;
  // Quand le titre du post diffère du dossier local (« Re:Zero » → « Re Zero »),
  // on montre le rattachement pour qu'il ne surprenne pas.
  const folder = series.localName && series.localName !== series.name
    ? `<span class="cloud-folder">dossier « ${escapeHtml(series.localName)} »</span>`
    : '';
  const getAll = pending.length
    ? `<button class="btn small primary cloud-get-all" data-series="${escapeHtml(series.id)}">${icon('download')} `
      + `${pending.length === total ? 'Tout télécharger'
        : pending.length === 1 ? 'Le manquant' : `Les ${pending.length} manquants`}</button>`
    : '';
  return `
    <div class="cloud-series${open ? ' open' : ''}${series.missingCount === 0 ? ' complete' : ''}">
      <div class="cloud-series-head">
        <button class="cloud-series-toggle" data-toggle="${escapeHtml(series.id)}" aria-expanded="${open}">
          <span class="cloud-series-name">${escapeHtml(series.name)}</span>
          <span class="cloud-series-sub">${sub}${folder ? ' · ' + folder : ''}</span>
        </button>
        ${getAll}
      </div>
      ${open ? `<div class="cloud-eps">${series.episodes.map(renderCloudEpisode).join('')}</div>` : ''}
    </div>`;
}

function renderCloud() {
  if (!cloudCatalog) return;
  const panel = document.getElementById('cloudPanel');
  const keepScroll = panel.scrollTop;
  const { series, forumName, warning } = cloudCatalog;
  const missing = series.reduce((n, s) => n + s.missingCount, 0);
  const bytes = series.reduce((n, s) => n + s.missingBytes, 0);

  document.getElementById('cloudSummary').textContent = series.length === 0
    ? (warning ? '' : `Aucune vidéo trouvée sur #${forumName}.`)
    : `${series.length} série(s) sur #${forumName} — `
      + (missing ? `${missing} épisode(s) à télécharger, ${formatBytes(bytes)}` : 'tout est déjà sur ton disque');

  document.getElementById('cloudList').innerHTML =
    (warning ? `<div class="meta-notice">${escapeHtml(warning)}</div>` : '')
    + (cloudReport ? `<div class="cloud-report">${escapeHtml(cloudReport)}</div>` : '')
    + series.map(renderCloudSeries).join('');
  panel.scrollTop = keepScroll;
}

function updateCloudNow() {
  const box = document.getElementById('cloudNow');
  const { current, currentName, received, total, queued, remaining } = cloudDownloads;
  box.classList.toggle('hidden', !current);
  if (!current) return;
  // Les clics droits faits dans Discord n'apparaissent pas dans le catalogue :
  // seul main.js connaît la longueur réelle de la file, transmise au départ
  // de chaque épisode.
  const waiting = Math.max(queued.size, remaining || 0);
  document.getElementById('cloudNowName').textContent = currentName || 'Téléchargement…';
  document.getElementById('cloudNowFill').style.width = `${cloudPercent()}%`;
  document.getElementById('cloudNowMeta').textContent = `${formatBytes(received)} sur ${formatBytes(total)}`
    + (waiting ? ` · ${waiting} autre(s) en file` : '');
  const live = document.querySelector(`[data-progress="${CSS.escape(current)}"]`);
  if (live) live.textContent = `${cloudPercent()} %`;
}

// La progression reste visible dans la barre même panneau fermé.
function updateCloudButton() {
  const busy = !!cloudDownloads.current;
  document.getElementById('cloudBtnLabel').textContent = busy ? `Discord · ${cloudPercent()} %` : 'Discord';
  document.getElementById('cloudBtn').classList.toggle('busy', busy);
}

function markCloudLocal(key) {
  if (!cloudCatalog) return;
  for (const series of cloudCatalog.series) {
    const ep = series.episodes.find((x) => x.key === key);
    if (ep && !ep.local) {
      ep.local = true;
      series.missingCount--;
      series.missingBytes -= ep.size;
    }
  }
}

async function loadCloudCatalog() {
  const ticket = ++cloudLoadTicket;
  const list = document.getElementById('cloudList');
  const summary = document.getElementById('cloudSummary');
  summary.textContent = '';
  list.innerHTML = '<div class="meta-loading">Lecture du forum Discord…</div>';

  const result = await window.api.discordStorageCatalog();
  if (ticket !== cloudLoadTicket) return; // une actualisation plus récente a pris le relais

  if (result.needsSetup) {
    cloudCatalog = null;
    list.innerHTML = `
      <div class="cloud-empty">
        <p>Branche d'abord ton bot Discord et choisis le forum où sont rangés tes animés.</p>
        <button class="btn primary small" id="cloudSetupBtn">${icon('settings')} Ouvrir les paramètres</button>
      </div>`;
    document.getElementById('cloudSetupBtn').addEventListener('click', () => {
      closeCloud();
      openSettings();
      setTimeout(() => document.getElementById('botTokenInput')
        .scrollIntoView({ block: 'center', behavior: 'smooth' }), 250);
    });
    return;
  }
  if (!result.ok) {
    cloudCatalog = null;
    list.innerHTML = `<div class="meta-error">${escapeHtml(result.error)}</div>`;
    return;
  }

  cloudCatalog = result;
  // La file a pu tourner pendant que le panneau était fermé.
  cloudDownloads.current = result.downloading || cloudDownloads.current;
  cloudDownloads.queued = new Set(result.queued || []);
  renderCloud();
  updateCloudNow();
}

async function openCloud() {
  document.getElementById('cloudOverlay').classList.remove('hidden');
  document.getElementById('cloudPanel').classList.remove('hidden');
  sfx.open();
  updateCloudNow();
  await loadCloudCatalog();
}

function closeCloud() {
  document.getElementById('cloudOverlay').classList.add('hidden');
  document.getElementById('cloudPanel').classList.add('hidden');
}

document.getElementById('cloudBtn').addEventListener('click', openCloud);
document.getElementById('closeCloud').addEventListener('click', () => { sfx.close(); closeCloud(); });
document.getElementById('cloudOverlay').addEventListener('click', () => { sfx.close(); closeCloud(); });
document.getElementById('cloudRefresh').addEventListener('click', () => { cloudReport = ''; loadCloudCatalog(); });
document.getElementById('cloudCancel').addEventListener('click', () => window.api.discordStorageCancel());

document.getElementById('cloudList').addEventListener('click', async (e) => {
  const toggle = e.target.closest('[data-toggle]');
  if (toggle) {
    const id = toggle.dataset.toggle;
    if (cloudExpanded.has(id)) cloudExpanded.delete(id);
    else cloudExpanded.add(id);
    renderCloud();
    return;
  }

  let keys = [];
  const one = e.target.closest('.cloud-get');
  const all = e.target.closest('.cloud-get-all');
  if (one) keys = [one.dataset.key];
  else if (all) {
    const series = cloudCatalog.series.find((s) => s.id === all.dataset.series);
    keys = series.episodes
      .filter((ep) => ['remote', 'failed'].includes(cloudEpisodeState(ep)))
      .map((ep) => ep.key);
  }
  if (keys.length === 0) return;

  cloudReport = '';
  keys.forEach((key) => {
    cloudDownloads.failed.delete(key);
    cloudDownloads.queued.add(key);
  });
  sfx.click();
  renderCloud();
  updateCloudNow();
  await window.api.discordStorageDownload(keys);
});

window.api.onDiscordDownload((event) => {
  const d = cloudDownloads;
  if (event.phase === 'progress') {
    d.received = event.received;
    d.total = event.total || d.total;
    updateCloudNow();
    updateCloudButton();
    return;
  }

  if (event.phase === 'start') {
    d.current = event.key;
    d.currentName = event.filename;
    d.received = 0;
    d.total = event.size || 0;
    d.remaining = event.remaining || 0;
    d.queued.delete(event.key);
    d.failed.delete(event.key);
  } else if (event.phase === 'done') {
    markCloudLocal(event.key);
    if (d.current === event.key) d.current = null;
  } else if (event.phase === 'error') {
    d.failed.set(event.key, event.error);
    if (d.current === event.key) d.current = null;
  } else if (event.phase === 'cancelled') {
    d.queued.delete(event.key);
    if (d.current === event.key) d.current = null;
  } else if (event.phase === 'idle') {
    d.current = null;
    d.queued.clear();
    if (event.data) {
      library = event.data;
      render();
    }
    const failed = (event.failures || []).length;
    if (event.completed) {
      sfx.add();
      cloudReport = `${event.completed} épisode(s) téléchargé(s) et rangé(s) dans ta bibliothèque`
        + (failed ? `, ${failed} en échec.` : '.');
    } else if (failed) {
      cloudReport = `${failed} téléchargement(s) en échec — le détail est sous chaque épisode.`;
    }
  }
  renderCloud();
  updateCloudNow();
  updateCloudButton();
});

// --- Réglages : brancher le bot et choisir le forum ---

function setCloudStatus(text, isError) {
  const el = document.getElementById('cloudStatus');
  el.textContent = text || '';
  el.classList.toggle('mobile-error', !!isError);
}

async function refreshCloudSettings() {
  const status = await window.api.discordStorageStatus();
  const input = document.getElementById('botTokenInput');
  input.value = '';
  input.placeholder = status.hasToken
    ? 'Token enregistré sur ce PC (colle-en un autre pour le remplacer)'
    : 'Colle le token ici';
  document.getElementById('botConnectBtn').textContent = status.hasToken ? 'Actualiser' : 'Connecter';
  document.getElementById('botForgetBtn').classList.toggle('hidden', !status.hasToken);

  // Sans liste fraîche, on montre au moins le forum déjà choisi (il peut venir
  // d'un autre appareil par la synchro).
  const options = cloudForums || (status.forum ? [{ ...status.forum, guildName: '' }] : []);
  const current = status.forum ? options.findIndex((f) => f.id === status.forum.id) : -1;
  const select = document.getElementById('forumSelect');
  select.innerHTML = (current < 0 ? '<option value="">Choisis un forum…</option>' : '')
    + options.map((f, i) => `<option value="${i}">${f.guildName ? `${escapeHtml(f.guildName)} › ` : ''}#${escapeHtml(f.name)}</option>`).join('');
  select.value = current >= 0 ? String(current) : '';
  document.getElementById('forumPickRow').classList.toggle('hidden', options.length === 0);

  if (!status.hasToken && status.forum) {
    setCloudStatus(`Le forum #${status.forum.name} a été choisi sur un autre appareil : connecte le bot sur ce PC pour l'utiliser ici.`);
  } else if (status.hasToken && !status.forum) {
    setCloudStatus(options.length ? 'Bot connecté : choisis le forum pour la liste des animés.' : 'Bot connecté.');
  } else if (status.hasToken && status.forum) {
    setCloudStatus(`Prêt : les animés de #${status.forum.name} sont accessibles par le bouton « Discord ».`);
  } else {
    setCloudStatus('');
  }
  renderUserAppStatus(await window.api.discordUserAppStatus());
  return status;
}

document.getElementById('botConnectBtn').addEventListener('click', async () => {
  const button = document.getElementById('botConnectBtn');
  const input = document.getElementById('botTokenInput');
  button.disabled = true;
  setCloudStatus('Connexion à Discord…');
  const result = await window.api.discordStorageConnect(input.value);
  button.disabled = false;
  if (!result.ok) {
    setCloudStatus(result.error, true);
    return;
  }

  cloudForums = result.forums;
  let status = await refreshCloudSettings();
  // Sans forum visible, le clic droit dans Discord reste possible : ce n'est
  // pas une erreur, seulement l'absence de liste.
  if (result.forums.length === 0) {
    setCloudStatus(`Connecté en tant que ${result.botName}. Le bot ne voit aucun forum : invite-le sur ton serveur pour avoir la liste, ou utilise le clic droit dans Discord ci-dessous.`);
    sfx.add();
    return;
  }
  // Un seul forum visible : inutile de le faire choisir.
  if (!status.forum && result.forums.length === 1) {
    await window.api.discordStorageSelectForum(result.forums[0]);
    status = await refreshCloudSettings();
  }
  sfx.add();
  if (!status.forum) setCloudStatus(`Connecté en tant que ${result.botName} : choisis le forum.`);
});

document.getElementById('botTokenInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('botConnectBtn').click();
});

document.getElementById('forumSelect').addEventListener('change', async (e) => {
  const forum = (cloudForums || [])[Number(e.target.value)];
  if (!forum) return;
  await window.api.discordStorageSelectForum(forum);
  cloudCatalog = null;
  await refreshCloudSettings();
});

document.getElementById('botForgetBtn').addEventListener('click', async () => {
  await window.api.discordStorageForget();
  cloudForums = null;
  cloudCatalog = null;
  await refreshCloudSettings();
  setCloudStatus('Token effacé de ce PC.');
});

// --- Réglages : le clic droit dans Discord ---

function renderUserAppStatus(status) {
  const toggle = document.getElementById('userAppToggle');
  const line = document.getElementById('userAppStatus');
  const install = document.getElementById('userAppInstallBtn');
  toggle.checked = !!status.enabled;
  toggle.disabled = !status.hasToken;
  install.dataset.url = status.installUrl || '';
  install.classList.toggle('hidden', !(status.enabled && status.installUrl && status.state !== 'error'));

  let text = '';
  if (!status.hasToken) text = "Connecte d'abord le bot ci-dessus.";
  else if (!status.enabled) text = '';
  else if (status.state === 'connecting') text = 'Connexion à Discord…';
  else if (status.state === 'reconnecting') text = 'Connexion perdue, nouvelle tentative…';
  else if (status.state === 'connected') {
    // Shelf ne peut pas savoir si l'appli est déjà sur le compte : le compteur
    // de Discord n'est qu'approximatif et en retard. On rappelle donc l'étape.
    text = "Connecté. Si ce n'est pas déjà fait, ajoute l'appli à ton compte avec le bouton ci-dessous. "
      + 'Ensuite, dans Discord : clic droit sur un message → Applications → « Télécharger avec Shelf » '
      + "(si la commande n'apparaît pas, recharge Discord avec Ctrl+R). Shelf doit rester ouvert.";
  } else if (status.state === 'error') text = status.detail;
  line.textContent = text;
  line.classList.toggle('mobile-error', status.enabled && status.state === 'error');
}

document.getElementById('userAppToggle').addEventListener('change', async (e) => {
  const status = await window.api.discordUserAppEnable(e.target.checked);
  renderUserAppStatus(status);
  if (e.target.checked) sfx.add();
});

document.getElementById('userAppInstallBtn').addEventListener('click', (e) => {
  const url = e.currentTarget.dataset.url;
  if (url) window.api.openExternal(url);
});

// La connexion vit sa vie dans main.js (coupures, reprises) : l'interface
// suit ses changements d'état en direct.
window.api.onDiscordUserAppStatus(renderUserAppStatus);

// ---------- Mises à jour ----------
// main.js fait tout le travail ; ici on affiche son état. Rien ne se
// télécharge sans un clic (choix de Julien).

let updateBannerDismissedFor = null;

function renderUpdate(s) {
  if (!s) return;
  const line = document.getElementById('updateLine');
  const action = document.getElementById('updateActionBtn');
  const check = document.getElementById('updateCheckBtn');
  const track = document.getElementById('updateTrack');
  const banner = document.getElementById('updateBanner');
  const bannerText = document.getElementById('updateBannerText');
  const bannerBtn = document.getElementById('updateBannerBtn');

  document.getElementById('updateVersion').textContent =
    `Version installée : ${s.current}${s.portable ? ' (portable)' : ''}`;

  let text = '';
  let actionLabel = '';
  if (s.state === 'checking') text = 'Recherche en cours…';
  else if (s.state === 'up-to-date') text = 'Shelf est à jour.';
  else if (s.state === 'available') {
    text = `La version ${s.version} est disponible.`;
    actionLabel = s.portable ? 'Ouvrir la page de téléchargement' : `Télécharger la ${s.version}`;
  } else if (s.state === 'downloading') text = `Téléchargement… ${s.percent || 0} %`;
  else if (s.state === 'ready') {
    text = `La ${s.version} est prête. Elle s'installera au plus tard à la fermeture de Shelf.`;
    actionLabel = 'Redémarrer et installer';
  } else if (s.state === 'error') text = s.error;
  line.textContent = text;
  line.classList.toggle('update-error', s.state === 'error');

  action.textContent = actionLabel;
  action.classList.toggle('hidden', !actionLabel);
  check.disabled = ['checking', 'downloading'].includes(s.state);
  track.classList.toggle('hidden', s.state !== 'downloading');
  document.getElementById('updateFill').style.width = `${s.percent || 0}%`;

  // Le bandeau : visible tant qu'il y a quelque chose à faire, sauf si on l'a
  // fermé pour cette version-là.
  const showBanner = ['available', 'downloading', 'ready'].includes(s.state)
    && updateBannerDismissedFor !== `${s.state}:${s.version}`;
  banner.classList.toggle('hidden', !showBanner);
  if (s.state === 'available') {
    bannerText.textContent = `Shelf ${s.version} est disponible (tu as la ${s.current}).`;
    bannerBtn.textContent = s.portable ? 'Voir la page' : 'Télécharger';
  } else if (s.state === 'downloading') {
    bannerText.textContent = `Téléchargement de Shelf ${s.version}… ${s.percent || 0} %`;
  } else if (s.state === 'ready') {
    bannerText.textContent = `Shelf ${s.version} est prête à être installée.`;
    bannerBtn.textContent = 'Redémarrer maintenant';
  }
  bannerBtn.classList.toggle('hidden', s.state === 'downloading');
}

async function runUpdateAction() {
  const s = await window.api.updateStatus();
  if (s.state === 'available') renderUpdate(await window.api.updateDownload());
  else if (s.state === 'ready') window.api.updateInstall();
}

document.getElementById('updateCheckBtn').addEventListener('click', async () => {
  updateBannerDismissedFor = null;
  renderUpdate(await window.api.updateCheck());
});
document.getElementById('updateActionBtn').addEventListener('click', runUpdateAction);
document.getElementById('updateBannerBtn').addEventListener('click', runUpdateAction);
document.getElementById('dismissUpdateBanner').addEventListener('click', async () => {
  const s = await window.api.updateStatus();
  updateBannerDismissedFor = `${s.state}:${s.version}`;
  document.getElementById('updateBanner').classList.add('hidden');
});
window.api.onUpdateStatus(renderUpdate);
window.api.updateStatus().then(renderUpdate);

// ---------- Scan progress ----------

window.api.onScanProgress((payload) => {
  const bar = document.getElementById('scanProgress');
  const fill = document.getElementById('scanProgressFill');
  const label = document.getElementById('scanProgressLabel');

  if (payload.phase === 'done' || payload.total === 0) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const pct = payload.total > 0 ? Math.round((payload.done / payload.total) * 100) : 0;
  fill.style.width = `${pct}%`;
  label.textContent = payload.label
    ? `Analyse — ${payload.label}`
    : `Analyse — ${payload.done}/${payload.total} dossier(s)`;
});

// ---------- Events ----------

document.getElementById('addFolderBtn').addEventListener('click', addFolderFlow);
document.getElementById('emptyAddBtn').addEventListener('click', addFolderFlow);

async function addFolderFlow() {
  const folder = await window.api.selectFolder();
  if (!folder) return;
  library = await window.api.addFolder(folder);
  sfx.add();
  render();
  probeMissingDurations();
}

document.getElementById('rescanBtn').addEventListener('click', async () => {
  const btn = document.getElementById('rescanBtn');
  sfx.click();
  btn.classList.add('spinning');
  library = await window.api.rescan();
  render();
  btn.classList.remove('spinning');
});

document.getElementById('search').addEventListener('input', (e) => {
  searchTerm = e.target.value;
  render();
});

document.getElementById('filterChips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  activeFilter = chip.dataset.filter;
  document.querySelectorAll('#filterChips .chip').forEach((c) => {
    c.classList.toggle('active', c === chip);
  });
  sfx.click();
  render();
});

document.getElementById('sortSelect').addEventListener('change', (e) => {
  sortMode = e.target.value;
  render();
});

document.getElementById('closeDetail').addEventListener('click', () => { sfx.close(); closeDetail(); });
overlay.addEventListener('click', () => { sfx.close(); closeDetail(); });

document.getElementById('profileBtn').addEventListener('click', openStats);
document.getElementById('closeStats').addEventListener('click', () => { sfx.close(); closeStats(); });
statsOverlay.addEventListener('click', () => { sfx.close(); closeStats(); });

document.getElementById('playNextBtn').addEventListener('click', () => {
  if (!activeShowId) return;
  const show = library.shows[activeShowId];
  const next = nextEpisodeFor(show);
  if (next) startPlayback(show.id, next.path);
});

document.getElementById('markAllBtn').addEventListener('click', async () => {
  if (!activeShowId) return;
  const updated = await window.api.markAllWatched(activeShowId, true);
  library.shows[activeShowId] = updated;
  sfx.toggleOn();
  render();
});

document.getElementById('markNoneBtn').addEventListener('click', async () => {
  if (!activeShowId) return;
  const updated = await window.api.markAllWatched(activeShowId, false);
  library.shows[activeShowId] = updated;
  sfx.toggleOff();
  render();
});

document.getElementById('changePosterBtn').addEventListener('click', async () => {
  if (!activeShowId) return;
  const updated = await window.api.setPoster(activeShowId);
  if (updated) {
    library.shows[activeShowId] = updated;
    render();
  }
});

document.getElementById('detailTitle').addEventListener('blur', async (e) => {
  if (!activeShowId) return;
  const newTitle = e.target.textContent.trim();
  const updated = await window.api.setTitle(activeShowId, newTitle);
  library.shows[activeShowId] = updated;
  render();
});

document.getElementById('showNotes').addEventListener('blur', async (e) => {
  if (!activeShowId) return;
  const updated = await window.api.setShowNotes(activeShowId, e.target.value);
  library.shows[activeShowId] = updated;
});

document.getElementById('tagInput').addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter' || !activeShowId) return;
  const value = e.target.value.trim();
  if (!value) return;
  const show = library.shows[activeShowId];
  const updated = await window.api.setShowTags(activeShowId, [...(show.tags || []), value]);
  library.shows[activeShowId] = updated;
  e.target.value = '';
  sfx.add();
  render();
});

document.getElementById('deleteWatchedBtn').addEventListener('click', async () => {
  if (!activeShowId) return;
  const result = await window.api.deleteWatchedInShow(activeShowId);
  if (!result.cancelled) {
    library = result.data;
    sfx.delete();
    render();
  }
});

document.getElementById('deleteShowBtn').addEventListener('click', async () => {
  if (!activeShowId) return;
  const result = await window.api.deleteShow(activeShowId);
  if (!result.cancelled) {
    library = result.data;
    sfx.delete();
    closeDetail();
    render();
  }
});

document.getElementById('deleteAllWatchedBtn').addEventListener('click', async () => {
  const result = await window.api.deleteAllWatched();
  if (!result.cancelled) {
    library = result.data;
    sfx.delete();
    render();
  }
});

document.getElementById('notebookBtn').addEventListener('click', openNotebook);
document.getElementById('closeNotebook').addEventListener('click', () => { sfx.close(); closeNotebook(); });
notebookOverlay.addEventListener('click', () => { sfx.close(); closeNotebook(); });

document.getElementById('addNotebookEntryBtn').addEventListener('click', async () => {
  library.notebook = await window.api.addNotebookEntry(activeProfileId);
  sfx.add();
  renderNotebookPanel();
});

// Profile names are edited in place; Enter commits, Escape reverts.
document.getElementById('profileBar').addEventListener('keydown', (e) => {
  if (!e.target.classList.contains('profile-name')) return;
  e.stopPropagation();
  if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  if (e.key === 'Escape') {
    const original = profiles.find((p) => p.id === e.target.dataset.id);
    if (original) e.target.textContent = original.name;
    e.target.blur();
  }
});

document.getElementById('profileBar').addEventListener('blur', async (e) => {
  if (!e.target.classList || !e.target.classList.contains('profile-name')) return;
  const id = e.target.dataset.id;
  const original = profiles.find((p) => p.id === id);
  const newName = e.target.textContent.trim();
  if (!original || newName === original.name) return;
  const result = await window.api.renameProfile(id, newName);
  profiles = result.profiles;
  renderNotebookPanel();
}, true);

document.getElementById('notebookList').addEventListener('click', async (e) => {
  const identify = e.target.closest('.notebook-identify');
  if (identify) {
    openMetaModal({ type: 'notebook', id: identify.dataset.id }, identify.dataset.title);
    return;
  }
  const clearMeta = e.target.closest('.notebook-meta-clear');
  if (clearMeta) {
    library.notebook = await window.api.clearNotebookMetadata(clearMeta.dataset.id);
    sfx.close();
    renderNotebookPanel();
    return;
  }
  const link = e.target.closest('.notebook-link');
  if (link) {
    window.api.openExternal(link.dataset.url);
    return;
  }
  const checkbox = e.target.closest('.ep-checkbox');
  if (checkbox) {
    library.notebook = await window.api.toggleNotebookWatched(checkbox.dataset.id);
    const entry = library.notebook.find((x) => x.id === checkbox.dataset.id);
    if (entry && entry.watched) sfx.toggleOn(); else sfx.toggleOff();
    renderNotebookPanel();
    return;
  }
  const thumb = e.target.closest('.notebook-thumb');
  if (thumb) {
    const updated = await window.api.setNotebookImage(thumb.dataset.id);
    if (updated) {
      library.notebook = updated;
      renderNotebookPanel();
    }
    return;
  }
  const del = e.target.closest('.notebook-delete');
  if (del) {
    library.notebook = await window.api.deleteNotebookEntry(del.dataset.id);
    sfx.delete();
    renderNotebookPanel();
  }
});

document.getElementById('notebookList').addEventListener('blur', async (e) => {
  if (!e.target.classList || !e.target.classList.contains('notebook-title')) return;
  const id = e.target.dataset.id;
  const newTitle = e.target.textContent.trim() || 'Sans titre';
  library.notebook = await window.api.setNotebookTitle(id, newTitle);
}, true);

document.getElementById('settingsBtn').addEventListener('click', openSettings);
document.getElementById('closeSettings').addEventListener('click', () => { sfx.close(); closeSettings(); });
settingsOverlay.addEventListener('click', () => { sfx.close(); closeSettings(); });

document.getElementById('userNameInput').addEventListener('blur', async (e) => {
  const val = e.target.value.trim();
  settings.userName = val;
  await persistSettings({ userName: val });
});

document.querySelectorAll('#themeSegmented .seg-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    settings.theme = btn.dataset.value;
    applySettings();
    await persistSettings({ theme: btn.dataset.value });
  });
});

document.getElementById('accentPrimaryPicker').addEventListener('input', (e) => {
  settings.accentPrimary = e.target.value;
  applySettings();
});
document.getElementById('accentPrimaryPicker').addEventListener('change', (e) => persistSettings({ accentPrimary: e.target.value }));

document.getElementById('accentSecondaryPicker').addEventListener('input', (e) => {
  settings.accentSecondary = e.target.value;
  applySettings();
});
document.getElementById('accentSecondaryPicker').addEventListener('change', (e) => persistSettings({ accentSecondary: e.target.value }));

document.querySelectorAll('#cardSizeSegmented .seg-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    settings.cardSize = btn.dataset.value;
    applySettings();
    await persistSettings({ cardSize: btn.dataset.value });
  });
});

document.getElementById('animationsToggle').addEventListener('change', async (e) => {
  settings.animations = e.target.checked;
  applySettings();
  await persistSettings({ animations: e.target.checked });
});

document.getElementById('cursorToggle').addEventListener('change', async (e) => {
  settings.customCursor = e.target.checked;
  applySettings();
  await persistSettings({ customCursor: e.target.checked });
});

document.getElementById('soundToggle').addEventListener('change', async (e) => {
  settings.soundEffects = e.target.checked;
  await persistSettings({ soundEffects: e.target.checked });
  if (e.target.checked) sfx.click();
});

// ---------- Background image ----------

async function pickBackground() {
  const updated = await window.api.selectBackground();
  if (!updated) return;
  settings = updated;
  applyBackground();
  sfx.click();
}

document.getElementById('chooseBgBtn').addEventListener('click', pickBackground);
document.getElementById('bgPreview').addEventListener('click', pickBackground);

document.getElementById('clearBgBtn').addEventListener('click', async () => {
  settings = await window.api.clearBackground();
  applyBackground();
  sfx.close();
});

// Sliders repaint live; only the released value reaches the disk.
document.getElementById('bgBlurRange').addEventListener('input', (e) => {
  settings.blur = Number(e.target.value);
  applyBackground();
});
document.getElementById('bgBlurRange').addEventListener('change', (e) =>
  persistSettings({ blur: Number(e.target.value) }));

document.getElementById('bgDimRange').addEventListener('input', (e) => {
  settings.dim = Number(e.target.value);
  applyBackground();
});
document.getElementById('bgDimRange').addEventListener('change', (e) =>
  persistSettings({ dim: Number(e.target.value) }));

document.getElementById('internalPlayerToggle').addEventListener('change', async (e) => {
  settings.internalPlayer = e.target.checked;
  await persistSettings({ internalPlayer: e.target.checked });
});

document.getElementById('autoWatchedToggle').addEventListener('change', async (e) => {
  settings.autoMarkWatched = e.target.checked;
  await persistSettings({ autoMarkWatched: e.target.checked });
});

document.getElementById('autoSkipToggle').addEventListener('change', async (e) => {
  settings.autoSkipIntro = e.target.checked;
  await persistSettings({ autoSkipIntro: e.target.checked });
});

document.getElementById('storageLimitInput').addEventListener('change', async (e) => {
  const val = Math.max(0, Number(e.target.value) || 0);
  settings.storageLimit = val;
  storageBannerDismissed = false;
  await persistSettings({ storageLimit: val });
  render();
});

// ---------- Mobile companion ----------

function renderMobileStatus(status) {
  const details = document.getElementById('mobileDetails');
  const error = document.getElementById('mobileError');
  details.classList.toggle('hidden', !status.running);

  error.textContent = status.error || '';
  document.getElementById('mobilePin').textContent = status.pin || '------';

  const urls = document.getElementById('mobileUrls');
  urls.innerHTML = '';
  if (!status.running) return;

  if (!status.addresses || status.addresses.length === 0) {
    urls.innerHTML = '<span class="mobile-url">Aucune adresse réseau détectée — es-tu connecté au Wi-Fi ?</span>';
    return;
  }
  status.addresses.forEach((entry) => {
    const row = document.createElement('div');
    row.className = 'mobile-url-row';
    const isTailscale = entry.kind === 'tailscale';
    row.innerHTML = `
      <span class="mobile-url">http://${escapeHtml(entry.address)}:${status.port}</span>
      <span class="mobile-url-tag ${isTailscale ? 'vpn' : ''}">${isTailscale ? 'Tailscale — partout' : 'Wi-Fi local'}</span>
    `;
    urls.appendChild(row);
  });

  if (!status.addresses.some((a) => a.kind === 'tailscale')) {
    const hint = document.createElement('p');
    hint.className = 'settings-note';
    hint.textContent = "Installe Tailscale sur ton PC et ton téléphone pour y accéder hors du Wi-Fi : son adresse apparaîtra ici automatiquement.";
    urls.appendChild(hint);
  }
}

document.getElementById('discordToggle').addEventListener('change', async (e) => {
  settings.discordPresence = e.target.checked;
  await window.api.setDiscordPresence(e.target.checked);
  sfx.click();
  setTimeout(() => window.api.getDiscordStatus().then(renderDiscordStatus), 800);
});

document.getElementById('discordTitleToggle').addEventListener('change', async (e) => {
  settings.discordShowTitle = e.target.checked;
  await window.api.setDiscordShowTitle(e.target.checked);
});

document.getElementById('mobileAccessToggle').addEventListener('change', async (e) => {
  settings.mobileAccess = e.target.checked;
  const status = await window.api.setMobileAccess(e.target.checked);
  renderMobileStatus(status);
  if (e.target.checked) sfx.toggleOn(); else sfx.toggleOff();
});

document.getElementById('mobilePortInput').addEventListener('change', async (e) => {
  const status = await window.api.setMobilePort(e.target.value);
  settings.mobilePort = status.port || settings.mobilePort;
  e.target.value = settings.mobilePort;
  renderMobileStatus(status);
});

document.getElementById('regenPinBtn').addEventListener('click', async () => {
  const status = await window.api.regenerateMobilePin();
  renderMobileStatus(status);
  sfx.add();
});

// The phone writes straight to library.json, so mirror its changes live.
window.api.onNotebookChanged((notebook) => {
  library.notebook = notebook;
  if (!notebookPanel.classList.contains('hidden')) renderNotebookPanel();
});

document.getElementById('exportLibraryBtn').addEventListener('click', async () => {
  const status = document.getElementById('backupStatus');
  const result = await window.api.exportLibrary();
  if (result.cancelled) return;
  status.textContent = result.ok
    ? `Sauvegarde écrite dans ${result.filePath}`
    : `Échec de l'export : ${result.error}`;
  if (result.ok) sfx.add();
});

document.getElementById('importLibraryBtn').addEventListener('click', async () => {
  const status = document.getElementById('backupStatus');
  const result = await window.api.importLibrary();
  if (result.cancelled) return;
  if (result.ok) {
    library = result.data;
    settings = library.settings || settings;
    applySettings();
    render();
    status.textContent = 'Sauvegarde importée.';
    sfx.add();
  } else {
    status.textContent = `Échec de l'import : ${result.error}`;
  }
});

document.getElementById('translateToggle').addEventListener('change', async (e) => {
  settings.translateSynopsis = e.target.checked;
  await persistSettings({ translateSynopsis: e.target.checked });
});

document.getElementById('deeplKeyInput').addEventListener('change', async (e) => {
  const key = e.target.value.trim();
  settings.deeplKey = key;
  await persistSettings({ deeplKey: key });
});

window.api.onTranslateProgress(({ done, total, title }) => {
  const status = document.getElementById('translateStatus');
  status.textContent = total
    ? `Traduction ${done}/${total}${title ? ' — ' + title : ''}…`
    : '';
});

document.getElementById('translateAllBtn').addEventListener('click', async (e) => {
  const status = document.getElementById('translateStatus');
  e.target.disabled = true;
  status.textContent = 'Recherche des fiches à traduire…';
  const result = await window.api.translateLibrary();
  e.target.disabled = false;

  if (result.total === 0) {
    status.textContent = 'Toutes les fiches sont déjà traduites.';
    return;
  }
  if (result.data) {
    library = result.data;
    render();
  }
  status.textContent = result.ok
    ? `${result.done} synopsis traduits.`
    : `${result.done}/${result.total} traduits, puis interrompu : ${result.error}`;
  if (result.ok) sfx.add();
});

document.getElementById('dismissStorageBanner').addEventListener('click', () => {
  storageBannerDismissed = true;
  document.getElementById('storageWarningBanner').classList.add('hidden');
  sfx.close();
});

document.getElementById('resetSettingsBtn').addEventListener('click', async () => {
  const defaults = {
    userName: '', theme: 'dark', accentPrimary: '#ff4b5c', accentSecondary: '#4fd1c5',
    cardSize: 'normal', animations: true, customCursor: true, soundEffects: true, storageLimit: 0,
    internalPlayer: true, autoMarkWatched: true,
    backgroundImage: null, blur: 10, dim: 45,
  };
  settings = await window.api.updateSettings(defaults);
  storageBannerDismissed = false;
  applySettings();
  render();
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (paletteOverlay.classList.contains('hidden')) openPalette(); else closePalette();
    return;
  }
  if (e.key === 'Escape') {
    if (!paletteOverlay.classList.contains('hidden')) { closePalette(); return; }
    if (!playerView.classList.contains('hidden')) { closePlayer(); return; }
    if (!metaModal.classList.contains('hidden')) { closeMetaModal(); return; }
    closeDetail(); closeStats(); closeSettings(); closeNotebook(); closeCloud(); closeFranime();
    return;
  }
  // Player shortcuts, only while it is on screen and no field has focus.
  const focused = document.activeElement;
  const typing = !!focused
    && (['INPUT', 'TEXTAREA', 'SELECT'].includes(focused.tagName) || focused.isContentEditable);
  if (typing || playerView.classList.contains('hidden')) return;

  if (e.key === ' ') {
    e.preventDefault();
    togglePlayback();
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    video.currentTime = Math.min(video.duration || 0, video.currentTime + 10);
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    video.currentTime = Math.max(0, video.currentTime - 10);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    video.muted = false;
    video.volume = Math.min(1, video.volume + 0.1);
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    video.volume = Math.max(0, video.volume - 0.1);
  } else if (e.key.toLowerCase() === 'f') {
    document.getElementById('btnFullscreen').click();
  } else if (e.key.toLowerCase() === 'm') {
    video.muted = !video.muted;
  } else if (e.key.toLowerCase() === 'b') {
    addBookmarkHere();
  } else if (e.key.toLowerCase() === 'n') {
    goToSibling(1);
  } else if (e.key.toLowerCase() === 'p') {
    goToSibling(-1);
  }
  showControls();
});

window.addEventListener('beforeunload', () => saveResumePosition(true));

// ---------- Welcome screen ----------

function showWelcome() {
  const el = document.getElementById('welcomeScreen');
  const textEl = document.getElementById('welcomeText');
  textEl.textContent = settings.userName ? `Bienvenue ${settings.userName}` : 'Bienvenue';
  sfx.welcome();
  const dismiss = () => {
    el.classList.add('fade-out');
    setTimeout(() => el.remove(), 500);
  };
  setTimeout(dismiss, 2200);
  el.addEventListener('click', dismiss, { once: true });
}

// ---------- Init ----------

(async function init() {
  library = await window.api.getLibrary();
  settings = library.settings || settings;
  applySettings();
  render();
  probeMissingDurations();
  showWelcome();
})();

// Recharge périodiquement la progression synchronisée depuis l'autre PC, sans avoir
// à fermer/rouvrir Shelf ni à faire un geste particulier. "focus" ne suffit pas ici :
// les deux PC sont deux machines physiques distinctes, Shelf peut très bien rester la
// fenêtre au premier plan sur chacune pendant qu'on passe de l'une à l'autre, donc
// aucun événement de focus ne se déclenche dans ce cas. On évite de le faire pendant
// une lecture en cours pour ne pas perturber le lecteur.
async function autoRefreshLibrary() {
  if (playerShowId) return;
  // peekLibrary (pas getLibrary) : ne rescanne pas les dossiers et ne réécrit le
  // fichier que si la réconciliation a vraiment changé quelque chose, pour ne pas que
  // les deux PC réécrivent sans arrêt leur propre version et empêchent la synchro.
  library = await window.api.peekLibrary();
  // On coupe les animations d'apparition le temps de ce re-rendu silencieux, sinon
  // toute la grille rejoue son animation d'entrée toutes les 15 secondes.
  document.body.classList.add('no-anim');
  render();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.body.classList.remove('no-anim');
  }));
}
window.api.onWindowFocused(autoRefreshLibrary);
setInterval(autoRefreshLibrary, 15000);

// ---------- Anime-Sama : catalogue anime-sama.to ----------

let asAnimeCache = null;   // current anime detail { slug, saisons }
let asOpenSaisons = new Set();
let asSaisonEps = {};      // saisonPath → episode data from backend
const asDownloads = { current: null, done: new Set(), errors: new Map() };
const asHistory = [];

function openFranime() {
  document.getElementById('franimeOverlay').classList.remove('hidden');
  document.getElementById('franimePanel').classList.remove('hidden');
  sfx.open();
  if (!document.getElementById('franimeResults').innerHTML) loadAsSearch('');
}

function closeFranime() {
  document.getElementById('franimeOverlay').classList.add('hidden');
  document.getElementById('franimePanel').classList.add('hidden');
}

document.getElementById('franimeBtn').addEventListener('click', openFranime);
document.getElementById('closeFranime').addEventListener('click', () => { sfx.close(); closeFranime(); });
document.getElementById('franimeOverlay').addEventListener('click', () => { sfx.close(); closeFranime(); });

let asSearchTicket = 0;
async function loadAsSearch(query) {
  const ticket = ++asSearchTicket;
  const container = document.getElementById('franimeResults');
  const detail = document.getElementById('franimeDetail');
  detail.classList.add('hidden');
  container.classList.remove('hidden');
  container.innerHTML = '<div class="fra-loading">Chargement du catalogue…</div>';

  const result = await window.api.franimeSearch(query);
  if (ticket !== asSearchTicket) return;

  if (!result.ok) {
    container.innerHTML = `<div class="fra-empty">${escapeHtml(result.error)}</div>`;
    return;
  }
  if (result.results.length === 0) {
    container.innerHTML = '<div class="fra-empty">Aucun resultat.</div>';
    return;
  }

  container.innerHTML = result.results.map((a) => {
    const poster = a.thumb
      ? `<img class="fra-card-poster" src="${escapeHtml(a.thumb)}" alt="" loading="lazy" />`
      : a.img ? `<img class="fra-card-poster" src="${escapeHtml(a.img)}" alt="" loading="lazy" />` : '<div class="fra-card-poster"></div>';
    const langTags = (a.langs || []).map((l) => l.toUpperCase()).join(' / ');
    return `
      <div class="fra-card" data-fraslug="${escapeHtml(a.slug)}">
        ${poster}
        <div class="fra-card-info">
          <div class="fra-card-title">${escapeHtml(a.title)}</div>
          <div class="fra-card-sub">${escapeHtml(langTags || '?')}</div>
        </div>
      </div>`;
  }).join('');
}

document.getElementById('franimeSearchBtn').addEventListener('click', () => {
  loadAsSearch(document.getElementById('franimeSearch').value.trim());
});
document.getElementById('franimeSearch').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') loadAsSearch(e.target.value.trim());
});

document.getElementById('franimeResults').addEventListener('click', (e) => {
  const card = e.target.closest('.fra-card');
  if (card) {
    sfx.click();
    showAsAnime(card.dataset.fraslug);
  }
});

async function showAsAnime(slug) {
  const container = document.getElementById('franimeResults');
  const detail = document.getElementById('franimeDetail');
  container.classList.add('hidden');
  detail.classList.remove('hidden');
  detail.innerHTML = '<div class="fra-loading">Chargement…</div>';

  const result = await window.api.franimeAnime(slug);
  if (!result.ok) {
    detail.innerHTML = `<div class="fra-empty">${escapeHtml(result.error)}</div>`;
    return;
  }

  asAnimeCache = result.anime;
  asSaisonEps = {};
  asOpenSaisons = new Set(result.anime.saisons.length <= 2 ? [0] : []);
  renderAsDetail();
  // Auto-load episodes for initially open seasons
  for (const idx of asOpenSaisons) {
    const s = asAnimeCache.saisons[idx];
    if (s && !s.disabled) loadSaisonEpisodes(asAnimeCache.slug, s.path, idx);
  }
}

async function loadSaisonEpisodes(slug, saisonPath, saisonIdx) {
  if (asSaisonEps[saisonPath]) return;
  asSaisonEps[saisonPath] = { loading: true };
  renderAsDetail();
  const result = await window.api.franimeEpisodes(slug, saisonPath);
  if (!result.ok) {
    asSaisonEps[saisonPath] = { error: result.error };
  } else {
    asSaisonEps[saisonPath] = result;
  }
  renderAsDetail();
}

function renderAsDetail() {
  const a = asAnimeCache;
  if (!a) return;
  const detail = document.getElementById('franimeDetail');
  const keepScroll = document.getElementById('franimePanel').scrollTop;

  const saisons = (a.saisons || []).map((s, idx) => {
    const open = asOpenSaisons.has(idx);
    const disabled = s.disabled ? ' (indisponible)' : '';
    let epsHtml = '';
    if (open && !s.disabled) {
      const data = asSaisonEps[s.path];
      if (!data || data.loading) {
        epsHtml = '<div class="fra-loading" style="padding:8px 12px">Chargement des episodes…</div>';
      } else if (data.error) {
        epsHtml = `<div class="fra-empty" style="padding:8px 12px">${escapeHtml(data.error)}</div>`;
      } else {
        // Find max episode count across all languages
        const langs = data.availLangs || [data.currentLang || 'vostfr'];
        let epCount = 0;
        for (const lang of langs) {
          const ld = (data.langData || {})[lang];
          if (ld && ld.allEps && ld.allEps[1]) epCount = Math.max(epCount, ld.allEps[1].length);
          else if (ld && ld.episodes) epCount = Math.max(epCount, ld.episodes.length);
        }
        const rows = [];
        for (let i = 0; i < epCount; i++) {
          rows.push(renderAsEp(a.slug, s, idx, i, data));
        }
        epsHtml = rows.join('');
      }
    }
    return `
      <div class="fra-saison">
        <div class="fra-saison-head" data-frasaison="${idx}">
          <span class="fra-saison-title">${escapeHtml(s.title)}${disabled}</span>
        </div>
        ${open ? `<div class="fra-eps">${epsHtml}</div>` : ''}
      </div>`;
  }).join('');

  detail.innerHTML = `
    <button class="fra-back" id="franimeBack">${icon('arrow-left')} Resultats</button>
    <div class="fra-hero">
      <div class="fra-hero-info">
        <div class="fra-hero-title">${escapeHtml(a.title || a.slug.replace(/-/g, ' '))}</div>
      </div>
    </div>
    ${saisons}`;

  document.getElementById('franimeBack').addEventListener('click', () => {
    sfx.close();
    detail.classList.add('hidden');
    document.getElementById('franimeResults').classList.remove('hidden');
  });

  document.getElementById('franimePanel').scrollTop = keepScroll;
}

function asEpKey(slug, saisonPath, epIdx, lang) {
  return `${slug}:${saisonPath}:${epIdx}:${lang}`;
}

function renderAsEp(slug, saison, saisonIdx, epIdx, data) {
  const langs = data.availLangs || [data.currentLang || 'vostfr'];
  const langButtons = [];
  const errors = [];

  for (const lang of langs) {
    const ld = (data.langData || {})[lang];
    if (!ld) continue;
    const hasEp = ld.allEps && ld.allEps[1] && epIdx < ld.allEps[1].length;
    if (!hasEp) continue;

    const key = asEpKey(slug, saison.path, epIdx, lang);
    const status = asDownloads.done.has(key) ? 'ok' : asDownloads.current === key ? 'busy' : '';
    const error = asDownloads.errors.get(key);
    if (error) errors.push(error);

    const lecteurCount = ld.lecteurCount || 1;
    const label = lang.toUpperCase();

    if (status === 'ok') {
      langButtons.push(`<span class="fra-status ok">${icon('check')} ${label}</span>`);
    } else if (status === 'busy') {
      langButtons.push(`<span class="fra-status busy">${label}…</span>`);
    } else if (lecteurCount > 1) {
      langButtons.push(`<button class="fra-lang-btn" data-fraep="${epIdx}" data-frasaison="${saisonIdx}" data-fralang="${lang}">${label}</button>`);
    } else {
      langButtons.push(`<button class="fra-lang-btn" data-fraep="${epIdx}" data-frasaison="${saisonIdx}" data-fralang="${lang}" data-lecteur="1">${label}</button>`);
    }
  }

  const errorLine = errors.length ? `<div class="cloud-ep-error">${escapeHtml(errors[0])}</div>` : '';
  return `
    <div class="fra-ep">
      <span class="fra-ep-num">EP${String(epIdx + 1).padStart(2, '0')}</span>
      <span class="fra-ep-title">Episode ${epIdx + 1}</span>
      <div class="fra-ep-action">
        <div class="fra-ep-langs">${langButtons.join('')}</div>
      </div>
    </div>${errorLine ? `<div style="padding:0 12px 4px 44px">${errorLine}</div>` : ''}`;
}

document.getElementById('franimeDetail').addEventListener('click', async (e) => {
  const saisonHead = e.target.closest('.fra-saison-head');
  if (saisonHead && !e.target.closest('.fra-lang-btn')) {
    const idx = parseInt(saisonHead.dataset.frasaison, 10);
    if (asOpenSaisons.has(idx)) {
      asOpenSaisons.delete(idx);
    } else {
      asOpenSaisons.add(idx);
      const s = asAnimeCache.saisons[idx];
      if (s && !s.disabled) loadSaisonEpisodes(asAnimeCache.slug, s.path, idx);
    }
    renderAsDetail();
    return;
  }

  const langBtn = e.target.closest('.fra-lang-btn');
  if (langBtn && asAnimeCache) {
    const saisonIdx = parseInt(langBtn.dataset.frasaison, 10);
    const epIdx = parseInt(langBtn.dataset.fraep, 10);
    const lang = langBtn.dataset.fralang;
    const saison = asAnimeCache.saisons[saisonIdx];
    if (!saison) return;
    const saisonData = asSaisonEps[saison.path];
    if (!saisonData || saisonData.loading || saisonData.error) return;
    const langEpData = (saisonData.langData || {})[lang];
    if (!langEpData) return;

    if (langBtn.dataset.lecteur) {
      startAsDownload(asAnimeCache, saison, saisonIdx, epIdx, lang, parseInt(langBtn.dataset.lecteur, 10), langEpData);
    } else {
      showAsLecteurPicker(langBtn, asAnimeCache, saison, saisonIdx, epIdx, lang, langEpData);
    }
  }
});

function showAsLecteurPicker(anchor, anime, saison, saisonIdx, epIdx, lang, ld) {
  document.querySelectorAll('.fra-lecteur-picker').forEach((el) => el.remove());

  const picker = document.createElement('div');
  picker.className = 'fra-lecteur-picker';
  const infos = ld.lecteursInfos || {};
  const meta = ld.meta || {};
  for (let n = 1; n <= (ld.lecteurCount || 1); n++) {
    const lienRaw = ld.allEps && ld.allEps[n] ? ld.allEps[n][epIdx] : '';
    const lienId = lienRaw.startsWith('lien:') ? lienRaw.split(':')[1] : '';
    const domains = lienId && meta[lienId] ? meta[lienId] : [];
    const domain = domains[0] || '';
    const info = domain ? infos[domain] : null;
    const hostName = info ? info.nom : (domain || `Lecteur ${n}`);
    const hd = info && info.hd ? ' HD' : '';
    const btn = document.createElement('button');
    btn.className = 'fra-lecteur-item';
    btn.dataset.lecteur = n;
    btn.textContent = `${hostName}${hd}`;
    if (!lienRaw) { btn.disabled = true; btn.textContent += ' (vide)'; }
    picker.appendChild(btn);
  }

  picker.addEventListener('click', (ev) => {
    const item = ev.target.closest('.fra-lecteur-item');
    if (item && !item.disabled) {
      picker.remove();
      startAsDownload(anime, saison, saisonIdx, epIdx, lang, parseInt(item.dataset.lecteur, 10), ld);
    }
  });

  anchor.closest('.fra-ep-action').appendChild(picker);
  const dismiss = (ev) => {
    if (!picker.contains(ev.target) && ev.target !== anchor) {
      picker.remove();
      document.removeEventListener('click', dismiss, true);
    }
  };
  setTimeout(() => document.addEventListener('click', dismiss, true), 0);
}

async function startAsDownload(anime, saison, saisonIdx, epIdx, lang, lecteurNum, ld) {
  sfx.click();
  const key = asEpKey(anime.slug, saison.path, epIdx, lang);
  asDownloads.errors.delete(key);
  renderAsDetail();

  const lienRaw = ld.allEps && ld.allEps[lecteurNum] ? ld.allEps[lecteurNum][epIdx] : '';
  const lienId = lienRaw.startsWith('lien:') ? lienRaw.split(':')[1] : '';

  const res = await window.api.franimeStartDownload({
    animeTitle: anime.title || anime.slug.replace(/-/g, ' '),
    saisonTitle: saison.title || `S${String(saisonIdx + 1).padStart(2, '0')}`,
    epIdx,
    lang,
    lienId,
    jeton: ld.jeton || '',
    embedUrl: lienRaw.startsWith('http') ? lienRaw : '',
  });
  if (res && !res.ok && res.error) {
    asDownloads.errors.set(key, res.error);
    renderAsDetail();
  }
}

function renderAsDownloads() {
  const container = document.getElementById('franimeDownloads');
  if (asHistory.length === 0) {
    container.classList.add('hidden');
    return;
  }
  container.classList.remove('hidden');

  container.innerHTML = asHistory.map((dl, i) => {
    const pct = dl.total ? Math.min(100, Math.round((dl.received / dl.total) * 100)) : 0;
    let iconName, meta, cls = '';

    if (dl.phase === 'browser') {
      iconName = 'external';
      meta = 'Chargement du lecteur…';
      cls = 'active';
    } else if (dl.phase === 'downloading') {
      iconName = 'download';
      if (dl.totalBytes && dl.total) {
        meta = `Segment ${dl.received}/${dl.total} — ${Math.round(dl.totalBytes / 1048576)} Mo — ${pct} %`;
      } else if (dl.totalBytes) {
        meta = `Segment ${dl.received} — ${Math.round(dl.totalBytes / 1048576)} Mo`;
      } else if (dl.total) {
        meta = `${formatBytes(dl.received)} / ${formatBytes(dl.total)} — ${pct} %`;
      } else {
        meta = 'Demarrage…';
      }
      cls = 'active';
    } else if (dl.phase === 'done') {
      iconName = 'check';
      meta = 'Telecharge et range';
      cls = 'done';
    } else if (dl.phase === 'error') {
      iconName = 'warning';
      meta = dl.error || 'Echec';
      cls = 'error';
    }

    const track = dl.phase === 'downloading'
      ? `<div class="fra-dl-track"><div class="fra-dl-fill" style="width:${pct}%"></div></div>` : '';
    const dismiss = dl.phase === 'done' || dl.phase === 'error'
      ? `<button class="fra-dl-dismiss" data-fradismiss="${i}" title="Retirer">${icon('close')}</button>` : '';

    return `<div class="fra-dl ${cls}">
      <span class="fra-dl-icon">${icon(iconName)}</span>
      <div class="fra-dl-info">
        <div class="fra-dl-name">${escapeHtml(dl.filename)}</div>
        <div class="fra-dl-meta">${escapeHtml(meta)}</div>
        ${track}
      </div>
      ${dismiss}
    </div>`;
  }).join('');
}

document.getElementById('franimeDownloads').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-fradismiss]');
  if (btn) {
    asHistory.splice(parseInt(btn.dataset.fradismiss, 10), 1);
    renderAsDownloads();
  }
});

function updateAsButton() {
  const active = asHistory.find((dl) => dl.phase === 'downloading' || dl.phase === 'browser');
  if (active && active.phase === 'downloading' && active.total) {
    const pct = Math.min(100, Math.round((active.received / active.total) * 100));
    document.getElementById('franimeBtnLabel').textContent = `Anime-Sama · ${pct} %`;
    document.getElementById('franimeBtn').classList.toggle('busy', true);
  } else if (active) {
    document.getElementById('franimeBtnLabel').textContent = 'Anime-Sama · …';
    document.getElementById('franimeBtn').classList.toggle('busy', true);
  } else {
    document.getElementById('franimeBtnLabel').textContent = 'Anime-Sama';
    document.getElementById('franimeBtn').classList.toggle('busy', false);
  }
}

function findOrCreateDl(key, filename) {
  let dl = asHistory.find((h) => h.key === key);
  if (!dl) {
    dl = { key, filename: filename || key, phase: 'browser', received: 0, total: 0, error: '' };
    asHistory.unshift(dl);
  }
  return dl;
}

window.api.onFranimeEvent((event) => {
  const d = asDownloads;

  if (event.phase === 'progress') {
    d.received = event.received;
    d.total = event.total || d.total;
    if (event.totalBytes) d.totalBytes = event.totalBytes;
    const dl = asHistory.find((h) => h.phase === 'downloading');
    if (dl) { dl.received = d.received; dl.total = d.total; if (event.totalBytes) dl.totalBytes = event.totalBytes; }
    renderAsDownloads();
    updateAsButton();
    return;
  }

  if (event.phase === 'browser') {
    d.current = event.key;
    const dl = findOrCreateDl(event.key, event.filename);
    dl.phase = 'browser';
  } else if (event.phase === 'downloading') {
    d.current = event.key;
    d.received = 0; d.total = 0;
    const dl = findOrCreateDl(event.key, event.filename);
    dl.phase = 'downloading'; dl.received = 0; dl.total = 0;
  } else if (event.phase === 'done') {
    d.done.add(event.key || '');
    if (d.current === event.key) d.current = null;
    const dl = findOrCreateDl(event.key, event.filename);
    dl.phase = 'done';
  } else if (event.phase === 'retry') {
    const dl = findOrCreateDl(event.key, event.filename);
    dl.phase = 'browser'; dl.error = '';
    dl.retries = (dl.retries || 0) + 1;
  } else if (event.phase === 'error') {
    if (event.error) d.errors.set(event.key || '', event.error);
    if (d.current === event.key) d.current = null;
    const dl = findOrCreateDl(event.key, event.filename);
    dl.phase = 'error'; dl.error = event.error || 'Echec';
  } else if (event.phase === 'idle') {
    d.current = null;
    if (event.data) { library = event.data; render(); }
    if (event.completed) sfx.add();
  }

  renderAsDownloads();
  renderAsDetail();
  updateAsButton();
});
