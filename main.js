const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Notification, net, session } = require('electron');

if (process.platform === 'linux') {
  // Chromium bascule sur SwiftShader (rendu logiciel) par défaut sur cette carte Intel
  // (pas dans sa liste blanche GPU), ce qui sature un cœur en continu. Ces flags forcent
  // le vrai rendu matériel et le décodage vidéo accéléré (VA-API).
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  app.commandLine.appendSwitch('use-angle', 'gl');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
  app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder,VaapiVideoDecodeLinuxGL');
}

const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const discordPresence = require('./discord-presence');

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm', '.m4v', '.ts']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const SUBTITLE_EXT = new Set(['.srt', '.vtt', '.ass', '.ssa', '.sub']);
const MAX_DEPTH = 5;
const STAT_CONCURRENCY = 24;

const DATA_PATH = () => path.join(app.getPath('userData'), 'library.json');
// watchFolders/shows contiennent des chemins de fichiers absolus propres à cette
// machine (D:\... vs /home/...). Gardés à part pour ne jamais être écrasés par une
// synchro venant d'un autre ordinateur (cf. incident du 13/09 où toute la progression
// avait été remise à zéro par une synchro croisée des chemins).
const LOCAL_DATA_PATH = () => path.join(app.getPath('userData'), 'library.local.json');
const LOCAL_KEYS = ['watchFolders', 'shows'];
const COVER_DIR = () => path.join(app.getPath('userData'), 'covers');

const DEFAULT_SETTINGS = {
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
  activeProfileId: null,
  translateSynopsis: true,
  deeplKey: '',
  autoSkipIntro: false,
  discordPresence: false,
  discordShowTitle: true,
  backgroundImage: null,
  blur: 10,
  dim: 45,
  // Mise en page de l'accueil (src/layouts.js). layoutChosen reste faux tant que
  // l'utilisateur n'a pas choisi : l'écran de choix s'affiche alors au démarrage,
  // y compris pour ceux qui avaient Shelf avant cette version.
  layout: 'classique',
  layoutChosen: false,
};

const PROFILE_COLORS = ['#4fd1c5', '#ff6fae', '#f5b942', '#8b5cf6', '#34d399', '#4f8dff'];

// Notebook entries live in one flat list keyed by profileId. Anything written
// before profiles existed is adopted by the first profile on load.
function ensureProfiles(data) {
  if (!Array.isArray(data.profiles) || data.profiles.length === 0) {
    data.profiles = [{
      id: 'p_default',
      name: 'Moi',
      color: PROFILE_COLORS[0],
      createdAt: Date.now(),
    }];
  }
  const fallbackId = data.profiles[0].id;
  const known = new Set(data.profiles.map((p) => p.id));

  data.notebook.forEach((entry) => {
    if (!entry.profileId || !known.has(entry.profileId)) entry.profileId = fallbackId;
  });
  if (!data.settings.activeProfileId || !known.has(data.settings.activeProfileId)) {
    data.settings.activeProfileId = fallbackId;
  }
  return data;
}

function loadData() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(DATA_PATH(), 'utf-8'));
  } catch (e) {
    data = {};
  }
  if (!data || typeof data !== 'object') data = {};

  // Si library.local.json n'existe pas encore (première ouverture après mise à jour),
  // on garde ce qui vient de library.json le temps que saveData() fasse la migration.
  let local;
  try {
    local = JSON.parse(fs.readFileSync(LOCAL_DATA_PATH(), 'utf-8'));
  } catch (e) {
    local = null;
  }
  if (local && typeof local === 'object') {
    for (const key of LOCAL_KEYS) {
      if (local[key] !== undefined) data[key] = local[key];
    }
  }

  if (!Array.isArray(data.watchFolders)) data.watchFolders = [];
  if (!data.shows || typeof data.shows !== 'object') data.shows = {};
  if (!Array.isArray(data.notebook)) data.notebook = [];
  data.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  if (!Array.isArray(data.history)) data.history = [];
  if (!data.resumePoints || typeof data.resumePoints !== 'object') data.resumePoints = {};
  const changedWatched = reconcileWatchedFromHistory(data);
  const changedResume = reconcileResumeFromShared(data);
  lastLoadReconciledSomething = changedWatched || changedResume;
  return ensureHistory(ensureProfiles(data));
}

// Positionné par loadData(), lu juste après par les appelants qui ont besoin de savoir
// si la réconciliation a modifié quelque chose (pour décider s'il faut réécrire le
// fichier sur disque, cf. 'peek-library' plus bas).
let lastLoadReconciledSomething = false;

// Auto-réparation : si un épisode a une entrée d'historique (donc a réellement été
// regardé) mais n'est plus marqué "vu" dans shows (bug de scan/fusion, quelle qu'en
// soit la cause), on le recoche automatiquement à chaque chargement. Recoupement par
// titre de série + saison + numéro d'épisode, indépendant du chemin exact du fichier.
function reconcileWatchedFromHistory(data) {
  let changed = false;
  const byTitle = new Map();
  for (const show of Object.values(data.shows)) {
    if (!byTitle.has(show.title)) byTitle.set(show.title, []);
    byTitle.get(show.title).push(show);
  }
  for (const entry of data.history) {
    const shows = byTitle.get(entry.showTitle);
    if (!shows) continue;
    for (const show of shows) {
      for (const ep of show.episodes || []) {
        if (ep.season === entry.season && ep.epNum === entry.epNum && !ep.watched) {
          ep.watched = true;
          ep.watchedAt = ep.watchedAt || entry.watchedAt;
          changed = true;
        }
      }
    }
  }
  return changed;
}

// Même principe pour la position de lecture : resumeSec est local (attaché au chemin
// de fichier). Bidirectionnel : on applique le point de reprise partagé s'il est plus
// frais que celui de cette machine, et on publie le nôtre dans le registre partagé
// s'il est plus frais (ou pas encore connu là-bas) — y compris pour une position déjà
// enregistrée avant l'existence de ce mécanisme (pas de resumeUpdatedAt).
function reconcileResumeFromShared(data) {
  let changed = false;
  const now = Date.now();
  for (const show of Object.values(data.shows)) {
    for (const ep of show.episodes || []) {
      const key = `${show.title}::${ep.season}::${ep.epNum}`;
      const shared = data.resumePoints[key];
      if (shared && (!ep.resumeUpdatedAt || shared.updatedAt > ep.resumeUpdatedAt)) {
        ep.resumeSec = shared.resumeSec;
        ep.resumeAt = shared.resumeAt;
        ep.resumeUpdatedAt = shared.updatedAt;
        changed = true;
      } else if (ep.resumeSec && (!shared || (ep.resumeUpdatedAt || 0) >= shared.updatedAt)) {
        const updatedAt = ep.resumeUpdatedAt || now;
        if (!shared || shared.updatedAt !== updatedAt || shared.resumeSec !== ep.resumeSec) changed = true;
        data.resumePoints[key] = { resumeSec: ep.resumeSec, resumeAt: ep.resumeAt, updatedAt };
        ep.resumeUpdatedAt = updatedAt;
      } else if (!ep.resumeSec && shared) {
        delete data.resumePoints[key];
        changed = true;
      }
    }
  }
  return changed;
}

function saveData(data) {
  fs.mkdirSync(path.dirname(DATA_PATH()), { recursive: true });

  const local = {};
  for (const key of LOCAL_KEYS) local[key] = data[key];
  fs.writeFileSync(LOCAL_DATA_PATH(), JSON.stringify(local, null, 2), 'utf-8');

  const shared = { ...data };
  for (const key of LOCAL_KEYS) delete shared[key];
  fs.writeFileSync(DATA_PATH(), JSON.stringify(shared, null, 2), 'utf-8');
}

// Natural sort so "Episode 2" comes before "Episode 10"
function naturalCompare(a, b) {
  const re = /(\d+)|(\D+)/g;
  const aParts = a.match(re) || [];
  const bParts = b.match(re) || [];
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    const ap = aParts[i] || '';
    const bp = bParts[i] || '';
    const an = Number(ap);
    const bn = Number(bp);
    if (!isNaN(an) && !isNaN(bn) && ap !== '' && bp !== '') {
      if (an !== bn) return an - bn;
    } else if (ap !== bp) {
      return ap < bp ? -1 : 1;
    }
  }
  return 0;
}

// Run an async mapper over a list with a bounded number of parallel workers.
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

// ---------- Season / episode numbering ----------

// Release names are wildly inconsistent; try the common shapes in order of confidence.
function parseEpisodeInfo(baseName, relDir) {
  // Strip release-group brackets and parenthesised junk before looking for numbers.
  const cleaned = baseName.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ');
  let season = null;
  let epNum = null;
  let m;

  if ((m = cleaned.match(/[Ss](\d{1,2})[\s._-]*[EeXx](\d{1,3})(?![\dp])/))) {
    season = Number(m[1]);
    epNum = Number(m[2]);
  } else if ((m = cleaned.match(/(?:^|[\s._-])(\d{1,2})x(\d{1,3})(?![\dp])/))) {
    season = Number(m[1]);
    epNum = Number(m[2]);
  } else if ((m = cleaned.match(/(?:^|[\s._-])(?:[EeÉé]p(?:isode)?)[\s._-]*(\d{1,3})(?![\dp])/i))) {
    epNum = Number(m[1]);
  } else if ((m = cleaned.match(/[\s._]-[\s._]*(\d{1,3})(?![\dp])(?=[\s._-]|$)/))) {
    // "Serie Name - 07 [1080p]" — the most common fansub layout.
    epNum = Number(m[1]);
  } else if ((m = cleaned.match(/(?:^|[\s._-])(\d{1,3})(?=[\s._-]|$)/))) {
    const candidate = Number(m[1]);
    // Reject obvious resolutions/years that slipped through.
    if (candidate > 0 && candidate < 400) epNum = candidate;
  }

  // A "Season 2" / "S02" parent folder wins when the filename didn't say.
  if (season == null && relDir && relDir !== '.') {
    const dm = relDir.match(/(?:saison|season|s)[\s._-]*(\d{1,2})(?![\d])/i);
    if (dm) season = Number(dm[1]);
  }

  return { season, epNum };
}

// ---------- Filesystem scanning ----------

async function collectVideos(dir, depth, out) {
  if (depth > MAX_DEPTH) return;
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (e) {
    return;
  }

  const subdirs = [];
  const subtitles = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      subdirs.push(full);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (VIDEO_EXT.has(ext)) out.videos.push(full);
      else if (SUBTITLE_EXT.has(ext)) subtitles.push(full);
    }
  }
  if (subtitles.length > 0) out.subsByDir.set(dir, subtitles);

  for (const sub of subdirs) {
    await collectVideos(sub, depth + 1, out);
  }
}

// A subtitle belongs to a video when its name starts with the video's base name,
// which covers "ep01.srt" as well as "ep01.fr.srt" / "ep01.VOSTFR.ass".
function subtitlesFor(videoPath, subsByDir) {
  const siblings = subsByDir.get(path.dirname(videoPath));
  if (!siblings || siblings.length === 0) return [];
  const base = path.basename(videoPath, path.extname(videoPath)).toLowerCase();
  return siblings.filter((s) => path.basename(s, path.extname(s)).toLowerCase().startsWith(base));
}

async function findPosterInFolder(dir) {
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const preferred = ['poster', 'cover', 'folder'];
    const images = entries.filter(
      (e) => e.isFile() && IMAGE_EXT.has(path.extname(e.name).toLowerCase())
    );
    for (const p of preferred) {
      const match = images.find((e) => e.name.toLowerCase().startsWith(p));
      if (match) return path.join(dir, match.name);
    }
    if (images.length > 0) return path.join(dir, images[0].name);
  } catch (e) {
    // ignore
  }
  return null;
}

// Fields the user owns — they must survive every rescan.
function carryOverShowFields(existing) {
  return {
    customTitle: existing ? existing.customTitle || null : null,
    customPoster: existing ? existing.customPoster || null : null,
    notes: existing ? existing.notes || '' : '',
    tags: existing && Array.isArray(existing.tags) ? existing.tags : [],
    rating: existing ? existing.rating || 0 : 0,
    meta: existing ? existing.meta || null : null,
    pace: existing ? existing.pace || 0 : 0,
    introRange: existing ? existing.introRange || null : null,
  };
}

function carryOverEpisodeFields(prevEp) {
  return {
    watched: prevEp ? !!prevEp.watched : false,
    resumeAt: prevEp ? prevEp.resumeAt || null : null,
    resumeSec: prevEp ? prevEp.resumeSec || null : null,
    durationSec: prevEp ? prevEp.durationSec || null : null,
    watchedAt: prevEp ? prevEp.watchedAt || null : null,
    bookmarks: prevEp && Array.isArray(prevEp.bookmarks) ? prevEp.bookmarks : [],
    resumeThumb: prevEp ? prevEp.resumeThumb || null : null,
    skip: prevEp ? prevEp.skip || null : null,
  };
}

async function buildEpisodes(videoPaths, rootDir, existing, subsByDir) {
  return mapLimit(videoPaths, STAT_CONCURRENCY, async (p) => {
    const relDir = path.dirname(path.relative(rootDir, p));
    const baseName = path.basename(p, path.extname(p));
    const displayName = relDir && relDir !== '.' ? `${relDir} — ${baseName}` : baseName;
    const { season, epNum } = parseEpisodeInfo(baseName, relDir);

    // Correspondance par chemin exact d'abord ; repli par saison+numéro si le chemin a
    // légèrement changé (casse, tri, réorganisation) pour ne jamais perdre la progression.
    const existingEpisodes = existing && Array.isArray(existing.episodes) ? existing.episodes : [];
    const prevEp = existingEpisodes.find((e) => e.path === p)
      || (season != null && epNum != null
        ? existingEpisodes.find((e) => e.season === season && e.epNum === epNum)
        : null);

    let sizeBytes = 0;
    try {
      const stat = await fsp.stat(p);
      sizeBytes = stat.size;
    } catch (e) {
      sizeBytes = 0;
    }
    return {
      path: p,
      name: displayName,
      season,
      epNum,
      subtitles: subtitlesFor(p, subsByDir),
      sizeBytes,
      ...carryOverEpisodeFields(prevEp),
    };
  });
}

async function scanFolder(rootFolder, existingShows, onProgress) {
  const shows = {};
  let entries;
  try {
    entries = await fsp.readdir(rootFolder, { withFileTypes: true });
  } catch (e) {
    return shows;
  }

  for (const entry of entries) {
    const full = path.join(rootFolder, entry.name);
    if (onProgress) onProgress(entry.name);

    if (entry.isDirectory()) {
      const collected = { videos: [], subsByDir: new Map() };
      await collectVideos(full, 0, collected);
      if (collected.videos.length === 0) continue;
      collected.videos.sort(naturalCompare);

      const showId = full;
      const existing = existingShows[showId];
      const carried = carryOverShowFields(existing);
      const episodes = await buildEpisodes(collected.videos, full, existing, collected.subsByDir);

      shows[showId] = {
        id: showId,
        title: carried.customTitle || entry.name,
        path: full,
        poster: carried.customPoster
          || (carried.meta && carried.meta.coverPath)
          || (await findPosterInFolder(full)),
        episodes,
        kind: 'show',
        totalSizeBytes: episodes.reduce((sum, e) => sum + (e.sizeBytes || 0), 0),
        ...carried,
      };
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!VIDEO_EXT.has(ext)) continue;

      const showId = full;
      const existing = existingShows[showId];
      const carried = carryOverShowFields(existing);
      let sizeBytes = 0;
      try {
        const stat = await fsp.stat(full);
        sizeBytes = stat.size;
      } catch (e) {
        sizeBytes = 0;
      }
      const subsByDir = new Map();
      try {
        const siblings = (await fsp.readdir(rootFolder, { withFileTypes: true }))
          .filter((e) => e.isFile() && SUBTITLE_EXT.has(path.extname(e.name).toLowerCase()))
          .map((e) => path.join(rootFolder, e.name));
        if (siblings.length > 0) subsByDir.set(rootFolder, siblings);
      } catch (e) { /* ignore */ }

      const prevEp = existing && Array.isArray(existing.episodes) ? existing.episodes[0] : null;
      shows[showId] = {
        id: showId,
        title: carried.customTitle || path.basename(entry.name, ext),
        path: full,
        poster: carried.customPoster || (carried.meta && carried.meta.coverPath) || null,
        episodes: [
          {
            path: full,
            name: path.basename(entry.name, ext),
            season: null,
            epNum: null,
            subtitles: subtitlesFor(full, subsByDir),
            sizeBytes,
            ...carryOverEpisodeFields(prevEp),
          },
        ],
        kind: 'movie',
        totalSizeBytes: sizeBytes,
        ...carried,
      };
    }
  }

  return shows;
}

let lastProgressSentAt = 0;

// Throttled so a folder holding hundreds of series doesn't flood the renderer.
function sendProgress(payload, throttle) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (throttle) {
    const now = Date.now();
    if (now - lastProgressSentAt < 120) return;
    lastProgressSentAt = now;
  }
  mainWindow.webContents.send('scan-progress', payload);
}

async function rescanAll(data) {
  let allShows = {};
  const folders = data.watchFolders.filter((f) => fs.existsSync(f));
  let done = 0;

  sendProgress({ phase: 'start', done: 0, total: folders.length, label: '' });
  for (const folder of folders) {
    const found = await scanFolder(folder, data.shows, (label) => {
      sendProgress({ phase: 'scanning', done, total: folders.length, label }, true);
    });
    allShows = { ...allShows, ...found };
    done++;
    sendProgress({ phase: 'scanning', done, total: folders.length, label: path.basename(folder) });
  }
  sendProgress({ phase: 'done', done: folders.length, total: folders.length, label: '' });

  // Un scan qui ne trouve plus rien, ou qui ferait chuter d'un coup le nombre
  // d'épisodes marqués "vu" (bug de fusion, dossier momentanément inaccessible,
  // disque pas encore monté...) est suspect : on garde l'état précédent plutôt
  // que d'effacer silencieusement la progression de l'utilisateur.
  const countWatched = (shows) => Object.values(shows || {})
    .reduce((n, s) => n + (s.episodes || []).filter((e) => e.watched).length, 0);
  const prevWatched = countWatched(data.shows);
  const newWatched = countWatched(allShows);
  const foundNothingUnexpectedly = Object.keys(allShows).length === 0
    && Object.keys(data.shows).length > 0
    && folders.length > 0;
  const lostWatchedUnexpectedly = prevWatched >= 3 && newWatched === 0;
  if (!foundNothingUnexpectedly && !lostWatchedUnexpectedly) data.shows = allShows;
  ensureHistory(data);
  saveData(data);
  return data;
}

// ---------- Subtitles ----------

function timecodeToVtt(line) {
  return line.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
}

// Chromium's <track> only understands WebVTT, and SRT is one comma away from it.
function srtToVtt(srt) {
  const body = srt
    .replace(/^﻿/, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(timecodeToVtt)
    .join('\n');
  return 'WEBVTT\n\n' + body;
}

// ---------- Online metadata (AniList) ----------

const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const ANILIST_QUERY = `
query ($search: String) {
  Page(perPage: 8) {
    media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
      id
      idMal
      title { romaji english native }
      description(asHtml: false)
      coverImage { large }
      genres
      averageScore
      episodes
      status
      seasonYear
      format
      siteUrl
    }
  }
}`;

function stripHtml(str) {
  if (!str) return '';
  return str.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
}

// AniList renvoie un corps JSON explicite quand il refuse la requête : on le lit
// pour distinguer une panne de leur côté d'un vrai problème de connexion, sinon
// l'interface accuse le réseau de l'utilisateur à tort.
async function anilistErrorMessage(response) {
  let detail = '';
  try {
    const body = await response.json();
    detail = (body && body.errors && body.errors[0] && body.errors[0].message) || '';
  } catch (e) {
    // corps vide ou non-JSON : on se rabat sur le code HTTP seul
  }
  if (response.status === 403 && /disabled/i.test(detail)) {
    return "L'API d'AniList est désactivée par AniList en ce moment (instabilité de leur service). "
      + 'Rien à corriger de ton côté : les fiches déjà associées restent intactes, réessaie plus tard.';
  }
  if (response.status === 429) return 'Trop de requêtes envoyées à AniList : attends une minute avant de réessayer.';
  if (response.status >= 500) return `AniList est en panne (erreur ${response.status}), réessaie plus tard.`;
  return `AniList a répondu ${response.status}${detail ? ' — ' + detail : ''}`;
}

async function anilistSearch(query) {
  let response;
  try {
    response = await fetch(ANILIST_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: ANILIST_QUERY, variables: { search: query } }),
    });
  } catch (e) {
    throw new Error('Impossible de joindre AniList — vérifie ta connexion internet.');
  }
  if (!response.ok) throw new Error(await anilistErrorMessage(response));
  const json = await response.json();
  const media = (json.data && json.data.Page && json.data.Page.media) || [];
  return media.map((m) => ({
    aniId: m.id,
    idMal: m.idMal || null,
    title: m.title.romaji || m.title.english || m.title.native,
    titleEnglish: m.title.english || null,
    description: stripHtml(m.description),
    coverUrl: m.coverImage ? m.coverImage.large : null,
    genres: m.genres || [],
    averageScore: m.averageScore || null,
    episodes: m.episodes || null,
    status: m.status || null,
    seasonYear: m.seasonYear || null,
    format: m.format || null,
    siteUrl: m.siteUrl || null,
    source: 'anilist',
  }));
}

// ---------- Source de secours : Kitsu ----------
// AniList coupe périodiquement son API publique (403 « temporarily disabled »).
// Kitsu expose les mêmes champs sans clé ni inscription, et ses « mappings »
// redonnent l'identifiant MyAnimeList : une fiche identifiée ici garde donc le
// skip d'intro, qui a besoin de cet id pour interroger AniSkip.

const KITSU_ENDPOINT = 'https://kitsu.app/api/edge/anime';

// Kitsu a son propre vocabulaire ; on le traduit vers celui d'AniList pour que
// l'interface affiche la même chose quelle que soit la source des données.
const KITSU_STATUS = {
  finished: 'FINISHED',
  current: 'RELEASING',
  upcoming: 'NOT_YET_RELEASED',
  unreleased: 'NOT_YET_RELEASED',
  tba: 'NOT_YET_RELEASED',
};
const KITSU_FORMAT = {
  TV: 'TV', movie: 'MOVIE', OVA: 'OVA', ONA: 'ONA', special: 'SPECIAL', music: 'MUSIC',
};

// JSON:API sépare l'objet de ses relations : les objets liés arrivent à plat
// dans `included`, il faut les rapprocher soi-même.
function kitsuRelated(payload, entry, relation, type) {
  const refs = ((entry.relationships || {})[relation] || {}).data || [];
  const wanted = new Set(refs.map((r) => String(r.id)));
  return (payload.included || []).filter((i) => i.type === type && wanted.has(String(i.id)));
}

async function kitsuSearch(query) {
  const params = new URLSearchParams();
  params.set('filter[text]', query);
  params.set('page[limit]', '8');
  params.set('include', 'categories,mappings');
  params.set('fields[categories]', 'title');
  params.set('fields[mappings]', 'externalSite,externalId');

  let response;
  try {
    response = await fetch(`${KITSU_ENDPOINT}?${params}`, {
      headers: { Accept: 'application/vnd.api+json' },
    });
  } catch (e) {
    throw new Error('Impossible de joindre Kitsu — vérifie ta connexion internet.');
  }
  if (!response.ok) throw new Error(`Kitsu a répondu ${response.status}`);
  const payload = await response.json();

  return (payload.data || []).map((entry) => {
    const at = entry.attributes || {};
    const poster = at.posterImage || {};
    const mappings = {};
    for (const m of kitsuRelated(payload, entry, 'mappings', 'mappings')) {
      mappings[m.attributes.externalSite] = m.attributes.externalId;
    }
    const malId = parseInt(mappings['myanimelist/anime'], 10);
    const aniId = parseInt(mappings['anilist/anime'], 10);
    const year = at.startDate ? parseInt(at.startDate.slice(0, 4), 10) : null;
    const titles = at.titles || {};

    return {
      // On garde l'id AniList quand Kitsu le connaît : si la fiche est un jour
      // réassociée à AniList, elle retombe sur le même dossier de couverture.
      aniId: Number.isFinite(aniId) ? aniId : null,
      kitsuId: entry.id,
      idMal: Number.isFinite(malId) ? malId : null,
      title: at.canonicalTitle || titles.en_jp || titles.en || 'Sans titre',
      titleEnglish: titles.en || null,
      description: stripHtml(at.synopsis || at.description || ''),
      coverUrl: poster.large || poster.original || poster.medium || poster.small || null,
      genres: kitsuRelated(payload, entry, 'categories', 'categories').map((c) => c.attributes.title),
      averageScore: at.averageRating ? Math.round(Number(at.averageRating)) : null,
      episodes: at.episodeCount || null,
      status: KITSU_STATUS[at.status] || at.status || null,
      seasonYear: Number.isFinite(year) ? year : null,
      format: KITSU_FORMAT[at.subtype] || at.subtype || null,
      siteUrl: at.slug ? `https://kitsu.app/anime/${at.slug}` : null,
      source: 'kitsu',
    };
  });
}

// AniList d'abord — c'est la source de référence et celle des fiches déjà
// enregistrées. Kitsu ne prend le relais que si AniList refuse de répondre.
async function searchMetadata(query) {
  try {
    return { ok: true, results: await anilistSearch(query), source: 'anilist' };
  } catch (anilistError) {
    try {
      return {
        ok: true,
        results: await kitsuSearch(query),
        source: 'kitsu',
        // Kitsu ayant répondu, la panne est forcément du côté d'AniList et non
        // de la connexion : inutile de recopier ici leur message d'erreur.
        notice: 'AniList ne répond pas en ce moment — ces résultats viennent de Kitsu. '
          + "L'identifiant MyAnimeList est récupéré au passage, donc le skip d'intro fonctionnera quand même.",
      };
    } catch (kitsuError) {
      return { ok: false, error: `${anilistError.message} Kitsu non plus n'a pas répondu (${kitsuError.message})` };
    }
  }
}


// Covers are downloaded locally so the library keeps working offline
// and the renderer never needs a remote image source.
// Le nom du fichier porte la source : deux fiches d'origines différentes ne
// doivent pas se marcher dessus, et une fiche sans id AniList (cas Kitsu) ne
// doit pas écraser le fichier « anilist_null ».
function coverKey(candidate) {
  if (candidate.source === 'kitsu' && candidate.kitsuId) return `kitsu_${candidate.kitsuId}`;
  if (candidate.aniId) return `anilist_${candidate.aniId}`;
  if (candidate.idMal) return `mal_${candidate.idMal}`;
  return `cover_${Date.now()}`;
}

async function downloadCover(url, key) {
  if (!url) return null;
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    await fsp.mkdir(COVER_DIR(), { recursive: true });
    const ext = path.extname(new URL(url).pathname) || '.jpg';
    const dest = path.join(COVER_DIR(), `${key}${ext}`);
    await fsp.writeFile(dest, buffer);
    return dest;
  } catch (e) {
    return null;
  }
}

// ---------- Synopsis translation ----------
// AniList only ships English descriptions. Translations are cached on the
// record so a synopsis is only ever fetched once. Two backends: DeepL when
// the user supplies a key (much better French), MyMemory otherwise since it
// needs no signup at all.

const MYMEMORY_ENDPOINT = 'https://api.mymemory.translated.net/get';
const DEEPL_ENDPOINT = 'https://api-free.deepl.com/v2/translate';
const MYMEMORY_LIMIT = 450;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// MyMemory caps each request, so cut on sentence boundaries rather than
// mid-word, which would wreck the translation.
function splitForTranslation(text, limit = MYMEMORY_LIMIT) {
  const sentences = text.replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]*\s*/g) || [text];
  const chunks = [];
  let current = '';
  for (const sentence of sentences) {
    if (sentence.length > limit) {
      if (current) { chunks.push(current.trim()); current = ''; }
      for (let i = 0; i < sentence.length; i += limit) chunks.push(sentence.slice(i, i + limit));
      continue;
    }
    if ((current + sentence).length > limit) {
      chunks.push(current.trim());
      current = sentence;
    } else {
      current += sentence;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}

async function translateWithDeepl(text, key) {
  const response = await fetch(DEEPL_ENDPOINT, {
    method: 'POST',
    headers: {
      'Authorization': `DeepL-Auth-Key ${key}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ text, target_lang: 'FR', source_lang: 'EN' }).toString(),
  });
  if (!response.ok) {
    throw new Error(response.status === 403
      ? 'Clé DeepL refusée'
      : `DeepL a répondu ${response.status}`);
  }
  const json = await response.json();
  return (json.translations || []).map((t) => t.text).join(' ');
}

async function translateWithMyMemory(text) {
  const parts = [];
  const chunks = splitForTranslation(text);
  for (let i = 0; i < chunks.length; i++) {
    const url = `${MYMEMORY_ENDPOINT}?q=${encodeURIComponent(chunks[i])}&langpair=en|fr`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Service de traduction: ${response.status}`);
    const json = await response.json();
    if (json.responseStatus !== 200 && json.responseStatus !== '200') {
      throw new Error(String(json.responseDetails || 'quota de traduction atteint'));
    }
    parts.push(json.responseData.translatedText);
    if (i < chunks.length - 1) await wait(400); // stay polite with the free tier
  }
  return parts.join(' ');
}

async function translateToFrench(text) {
  if (!text || !text.trim()) return null;
  const key = (loadData().settings.deeplKey || '').trim();
  const translated = key
    ? await translateWithDeepl(text, key)
    : await translateWithMyMemory(text);
  const clean = (translated || '').trim();
  // A backend that hands the English straight back adds nothing worth storing.
  return clean && clean !== text.trim() ? clean : null;
}

// Best-effort: a failed translation must never block applying the metadata.
async function attachTranslation(meta) {
  if (!meta || !meta.description) return meta;
  if (loadData().settings.translateSynopsis === false) return meta;
  try {
    meta.descriptionFr = await translateToFrench(meta.description);
  } catch (e) {
    meta.descriptionFr = null;
    meta.translationError = e.message || 'traduction indisponible';
  }
  return meta;
}

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#04060e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  // Reprendre le focus (ex: alt-tab depuis l'autre PC via un bureau distant, ou
  // simplement recliquer sur la fenêtre) déclenche un rechargement des données —
  // pour voir la progression synchronisée sans avoir à fermer/rouvrir l'app.
  mainWindow.on('focus', () => {
    mainWindow.webContents.send('window-focused');
  });
}

app.whenReady().then(() => {
  createWindow();
  if (loadData().settings.discordPresence) discordPresence.enable();
  // Laisse la fenêtre et le premier scan démarrer avant d'aller sur internet.
  setTimeout(() => checkForUpdates(false), 8000);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// ---- Mises à jour ----
// Source : les releases GitHub de julgaga/anime-library (dépôt public, donc pas
// de jeton). Choix de Julien : on prévient, et rien ne se télécharge sans un
// clic. La version portable ne peut pas se remplacer elle-même : pour elle on
// propose seulement la page de téléchargement.

const RELEASES_URL = 'https://github.com/julgaga/anime-library/releases/latest';
// « Portable » = pas de mise à jour automatique, on prévient seulement : l'exe portable
// Windows, et sous Linux tout sauf l'AppImage (paquet .deb, lancement depuis le code…).
const isPortable = !!process.env.PORTABLE_EXECUTABLE_DIR
  || (process.platform === 'linux' && !process.env.APPIMAGE);
let updater = null;
// Vrai pendant la vérification automatique du démarrage : un échec (pas
// d'internet…) n'a alors rien à faire à l'écran.
let silentCheck = false;
let updateState = { state: 'idle', current: app.getVersion(), portable: isPortable };

function setUpdateState(patch) {
  updateState = { ...updateState, ...patch };
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-status', updateState);
  return updateState;
}

function getUpdater() {
  if (updater) return updater;
  updater = require('electron-updater').autoUpdater;
  updater.autoDownload = false;
  // Une fois téléchargée, elle s'installe au plus tard à la fermeture de Shelf.
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => setUpdateState({ state: 'checking', error: null }));
  updater.on('update-available', (info) => setUpdateState({
    state: 'available', version: info.version, notes: releaseNotesText(info.releaseNotes),
  }));
  updater.on('update-not-available', () => setUpdateState({ state: 'up-to-date', checkedAt: Date.now() }));
  updater.on('download-progress', (p) => setUpdateState({
    state: 'downloading', percent: Math.round(p.percent || 0), transferred: p.transferred, total: p.total,
  }));
  updater.on('update-downloaded', (info) => setUpdateState({ state: 'ready', version: info.version }));
  updater.on('error', (e) => setUpdateState(silentCheck
    ? { state: 'idle', error: null }
    : { state: 'error', error: friendlyUpdateError(e) }));
  return updater;
}

function releaseNotesText(notes) {
  if (!notes) return '';
  const text = Array.isArray(notes) ? notes.map((n) => n.note || '').join('\n') : String(notes);
  return stripHtml(text).slice(0, 1500);
}

function friendlyUpdateError(e) {
  const msg = String((e && e.message) || e);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::ERR_/i.test(msg)) return 'Pas de connexion à GitHub pour le moment.';
  if (/latest\.yml|404/i.test(msg)) return "La dernière release GitHub n'a pas les fichiers de mise à jour (latest.yml).";
  if (/sha512|checksum/i.test(msg)) return 'Le fichier téléchargé est corrompu, réessaie.';
  return msg.split('\n')[0].slice(0, 200);
}

// `manual` : demandé depuis les Paramètres. Au démarrage on reste silencieux en
// cas d'échec (pas d'internet = pas de quoi alerter).
async function checkForUpdates(manual) {
  if (!app.isPackaged) {
    return setUpdateState({ state: 'error', error: 'Mode développement : les mises à jour ne concernent que la version installée.' });
  }
  if (['checking', 'downloading', 'ready'].includes(updateState.state)) return updateState;
  if (isPortable) return checkPortable(manual);
  try {
    silentCheck = !manual;
    await getUpdater().checkForUpdates();
  } catch (e) {
    if (!manual) return setUpdateState({ state: 'idle', error: null });
    setUpdateState({ state: 'error', error: friendlyUpdateError(e) });
  }
  return updateState;
}

// Version portable : on lit seulement le numéro de la dernière release.
async function checkPortable(manual) {
  setUpdateState({ state: 'checking', error: null });
  try {
    const res = await fetch('https://api.github.com/repos/julgaga/anime-library/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Shelf' },
    });
    if (!res.ok) throw new Error(`GitHub a répondu ${res.status}`);
    const release = await res.json();
    const latest = String(release.tag_name || '').replace(/^v/, '');
    if (latest && compareVersions(latest, app.getVersion()) > 0) {
      return setUpdateState({ state: 'available', version: latest, notes: releaseNotesText(release.body) });
    }
    return setUpdateState({ state: 'up-to-date', checkedAt: Date.now() });
  } catch (e) {
    return setUpdateState(manual ? { state: 'error', error: friendlyUpdateError(e) } : { state: 'idle' });
  }
}

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

ipcMain.handle('update-status', () => updateState);
ipcMain.handle('update-check', () => checkForUpdates(true));
ipcMain.handle('update-download', async () => {
  if (isPortable) {
    shell.openExternal(RELEASES_URL);
    return updateState;
  }
  if (updateState.state !== 'available') return updateState;
  silentCheck = false;
  setUpdateState({ state: 'downloading', percent: 0 });
  try {
    await getUpdater().downloadUpdate();
  } catch (e) {
    setUpdateState({ state: 'error', error: friendlyUpdateError(e) });
  }
  return updateState;
});
ipcMain.handle('update-install', () => {
  if (updateState.state !== 'ready') return updateState;
  // Arrêt propre de la présence Discord d'abord.
  discordPresence.disable();
  setImmediate(() => getUpdater().quitAndInstall(false, true));
  return updateState;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => { discordPresence.disable(); });

// ---- IPC ----

ipcMain.handle('get-library', async () => {
  const data = loadData();
  return rescanAll(data);
});

ipcMain.handle('rescan', async () => {
  const data = loadData();
  return rescanAll(data);
});

// Rafraîchissement périodique léger (voir renderer.js) : relit et réconcilie sans
// rescanner les dossiers ni réécrire le fichier si rien n'a changé. Contrairement à
// get-library/rescan (qui sauvegardent à chaque appel), ça évite que les deux PC ne se
// marchent dessus en réécrivant sans arrêt leur propre version, ce qui empêchait
// autrement la vraie mise à jour de l'autre machine de jamais arriver par Syncthing.
ipcMain.handle('peek-library', () => {
  const data = loadData();
  if (lastLoadReconciledSomething) saveData(data);
  return data;
});

ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('add-folder', async (event, folderPath) => {
  const data = loadData();
  if (!data.watchFolders.includes(folderPath)) {
    data.watchFolders.push(folderPath);
  }
  return rescanAll(data);
});

ipcMain.handle('remove-folder', async (event, folderPath) => {
  const data = loadData();
  data.watchFolders = data.watchFolders.filter((f) => f !== folderPath);
  for (const id of Object.keys(data.shows)) {
    if (id.startsWith(folderPath)) delete data.shows[id];
  }
  saveData(data);
  return rescanAll(data);
});

ipcMain.handle('toggle-watched', (event, showId, episodePath) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) {
    const ep = show.episodes.find((e) => e.path === episodePath);
    if (ep) {
      ep.watched = !ep.watched;
      ep.watchedAt = ep.watched ? Date.now() : null;
      if (ep.watched) { ep.resumeSec = null; ep.resumeAt = null; }
      syncHistoryForEpisode(data, show, ep);
    }
  }
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('set-watched', (event, showId, episodePath, watched) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) {
    const ep = show.episodes.find((e) => e.path === episodePath);
    if (ep) {
      ep.watched = !!watched;
      ep.watchedAt = watched ? (ep.watchedAt || Date.now()) : null;
      if (watched) { ep.resumeSec = null; ep.resumeAt = null; }
      syncHistoryForEpisode(data, show, ep);
    }
  }
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('mark-all-watched', (event, showId, watched) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) {
    const now = Date.now();
    show.episodes.forEach((e) => {
      e.watched = watched;
      e.watchedAt = watched ? (e.watchedAt || now) : null;
      syncHistoryForEpisode(data, show, e);
    });
  }
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('set-duration', (event, showId, episodePath, durationSec) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) {
    const ep = show.episodes.find((e) => e.path === episodePath);
    if (ep) {
      ep.durationSec = durationSec;
      const record = (data.history || []).find((h) => h.path === episodePath);
      if (record) record.durationSec = durationSec;
    }
  }
  saveData(data);
  return true;
});

// "MM:SS" ou "H:MM:SS" -> secondes. Sert à propager une édition manuelle du
// timecode (voir set-resume ci-dessous) vers le registre partagé resumePoints.
function timecodeToSeconds(timecode) {
  const parts = (timecode || '').trim().split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

ipcMain.handle('set-resume', (event, showId, episodePath, timecode) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) {
    const ep = show.episodes.find((e) => e.path === episodePath);
    if (ep) {
      const value = timecode && timecode.trim() ? timecode.trim() : null;
      ep.resumeAt = value;
      ep.resumeSec = value ? timecodeToSeconds(value) : null;
      const now = Date.now();
      ep.resumeUpdatedAt = now;
      const key = `${show.title}::${ep.season}::${ep.epNum}`;
      if (!data.resumePoints || typeof data.resumePoints !== 'object') data.resumePoints = {};
      if (ep.resumeSec) data.resumePoints[key] = { resumeSec: ep.resumeSec, resumeAt: ep.resumeAt, updatedAt: now };
      else delete data.resumePoints[key];
    }
  }
  saveData(data);
  return data.shows[showId];
});

// Written by the built-in player on a throttle, so it stays cheap.
ipcMain.handle('set-resume-sec', (event, showId, episodePath, seconds, timecode) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) {
    const ep = show.episodes.find((e) => e.path === episodePath);
    if (ep) {
      const now = Date.now();
      ep.resumeSec = seconds && seconds > 0 ? seconds : null;
      ep.resumeAt = seconds && seconds > 0 ? timecode || null : null;
      ep.resumeUpdatedAt = now;
      // La position de lecture est locale au fichier (chemin propre à cette machine),
      // donc on la reporte aussi dans un registre partagé (titre + saison + épisode,
      // indépendant du chemin) pour qu'elle se retrouve sur l'autre PC.
      if (!data.resumePoints || typeof data.resumePoints !== 'object') data.resumePoints = {};
      const key = `${show.title}::${ep.season}::${ep.epNum}`;
      if (ep.resumeSec) {
        data.resumePoints[key] = { resumeSec: ep.resumeSec, resumeAt: ep.resumeAt, updatedAt: now };
      } else {
        delete data.resumePoints[key];
      }
    }
  }
  saveData(data);
  return true;
});

ipcMain.handle('play-episode', (event, filePath) => {
  shell.openPath(filePath);
  return true;
});

ipcMain.handle('read-subtitle', async (event, filePath) => {
  try {
    const ext = path.extname(filePath).toLowerCase();
    if (ext !== '.srt' && ext !== '.vtt') return null;
    const raw = await fsp.readFile(filePath, 'utf-8');
    return ext === '.vtt' ? raw : srtToVtt(raw);
  } catch (e) {
    return null;
  }
});

ipcMain.handle('set-poster', async (event, showId) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const data = loadData();
  const show = data.shows[showId];
  if (show) {
    show.customPoster = result.filePaths[0];
    show.poster = result.filePaths[0];
  }
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('set-title', (event, showId, title) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) {
    show.customTitle = title || null;
    show.title = title || path.basename(show.path);
  }
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('set-show-notes', (event, showId, notes) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) show.notes = notes || '';
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('set-show-rating', (event, showId, rating) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) show.rating = Math.max(0, Math.min(5, Number(rating) || 0));
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('set-show-tags', (event, showId, tags) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) {
    const clean = (Array.isArray(tags) ? tags : [])
      .map((t) => String(t).trim())
      .filter(Boolean)
      .slice(0, 20);
    show.tags = [...new Set(clean)];
  }
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('search-metadata', (event, query) => searchMetadata(query));

ipcMain.handle('apply-metadata', async (event, showId, candidate) => {
  const data = loadData();
  const show = data.shows[showId];
  if (!show) return null;

  const coverPath = await downloadCover(candidate.coverUrl, coverKey(candidate));
  show.meta = {
    aniId: candidate.aniId,
    kitsuId: candidate.kitsuId || null,
    source: candidate.source || 'anilist',
    idMal: candidate.idMal || null,
    title: candidate.title,
    titleEnglish: candidate.titleEnglish || null,
    description: candidate.description || '',
    genres: candidate.genres || [],
    averageScore: candidate.averageScore || null,
    totalEpisodes: candidate.episodes || null,
    status: candidate.status || null,
    seasonYear: candidate.seasonYear || null,
    format: candidate.format || null,
    siteUrl: candidate.siteUrl || null,
    coverPath: coverPath || null,
    fetchedAt: Date.now(),
  };
  await attachTranslation(show.meta);
  // Only adopt the online cover when the user hasn't chosen their own.
  if (coverPath && !show.customPoster) show.poster = coverPath;
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('clear-metadata', (event, showId) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) {
    show.meta = null;
    if (!show.customPoster) show.poster = null;
  }
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('open-external', (event, url) => {
  if (typeof url === 'string' && /^https?:\/\//.test(url)) shell.openExternal(url);
  return true;
});

ipcMain.handle('translate-library', async () => {
  const data = loadData();
  const targets = [];
  Object.values(data.shows).forEach((show) => {
    if (show.meta && show.meta.description && !show.meta.descriptionFr) {
      targets.push({ kind: 'show', id: show.id, meta: show.meta });
    }
  });
  (data.notebook || []).forEach((entry) => {
    if (entry.meta && entry.meta.description && !entry.meta.descriptionFr) {
      targets.push({ kind: 'notebook', id: entry.id, meta: entry.meta });
    }
  });

  if (targets.length === 0) return { ok: true, done: 0, total: 0 };

  let done = 0;
  let failure = null;
  for (const target of targets) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('translate-progress', {
        done, total: targets.length, title: target.meta.title || '',
      });
    }
    try {
      target.meta.descriptionFr = await translateToFrench(target.meta.description);
      delete target.meta.translationError;
    } catch (e) {
      failure = e.message || 'traduction indisponible';
      break; // a quota error will hit every following request too
    }
    done++;
    saveData(data); // persist as we go, so a interruption keeps the work done
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('translate-progress', { done, total: targets.length, title: '' });
  }
  return { ok: !failure, done, total: targets.length, error: failure, data: loadData() };
});

// ---- Discord Rich Presence ----

ipcMain.handle('set-discord-presence', (event, enabled) => {
  const data = loadData();
  data.settings.discordPresence = !!enabled;
  saveData(data);
  if (data.settings.discordPresence) discordPresence.enable();
  else discordPresence.disable();
  return data.settings;
});

ipcMain.handle('set-discord-show-title', (event, show) => {
  const data = loadData();
  data.settings.discordShowTitle = !!show;
  saveData(data);
  return data.settings;
});

ipcMain.handle('get-discord-status', () => ({
  enabled: loadData().settings.discordPresence,
  connected: discordPresence.isReady(),
}));

// Called by the renderer on play/pause/seek — never on every timeupdate,
// Discord renders the live elapsed bar itself once timestamps are set.
ipcMain.handle('update-discord-activity', (event, info) => {
  const data = loadData();
  if (!data.settings.discordPresence || !info) return;
  const showTitle = data.settings.discordShowTitle !== false;

  const activity = {
    // ActivityType 3 = Watching. Without it Discord defaults to "Playing",
    // which reads as a video game rather than an anime library.
    type: 3,
    largeImageKey: 'shelf_cover',
    largeImageText: "Shelf — bibliothèque d'anime",
    instance: false,
  };

  const details = showTitle ? String(info.showTitle || 'Anime') : 'Anime';
  if (details.length >= 2) activity.details = details.slice(0, 128);

  let state = String(info.episodeLabel || '');
  if (info.paused) state = state ? `${state} (en pause)` : 'En pause';
  if (state.length >= 2) activity.state = state.slice(0, 128);

  if (!info.paused && info.elapsedSec != null) {
    activity.startTimestamp = Date.now() - Math.max(0, info.elapsedSec) * 1000;
    if (info.durationSec) activity.endTimestamp = activity.startTimestamp + info.durationSec * 1000;
  }

  discordPresence.setActivity(activity);
});

ipcMain.handle('clear-discord-activity', () => {
  discordPresence.clearActivity();
});

ipcMain.handle('update-settings', (event, partial) => {
  const data = loadData();
  data.settings = { ...data.settings, ...partial };
  saveData(data);
  return data.settings;
});

// The wallpaper stays where the user put it: only its path is stored, so the
// image keeps living in their own folders and is never copied into userData.
ipcMain.handle('select-background', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const data = loadData();
  data.settings.backgroundImage = result.filePaths[0];
  saveData(data);
  return data.settings;
});

ipcMain.handle('clear-background', () => {
  const data = loadData();
  data.settings.backgroundImage = null;
  saveData(data);
  return data.settings;
});

// ---- Backup ----

ipcMain.handle('export-library', async () => {
  const stamp = new Date().toISOString().slice(0, 10);
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Exporter la bibliothèque',
    defaultPath: `shelf-sauvegarde-${stamp}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, cancelled: true };
  try {
    const data = loadData();
    await fsp.writeFile(result.filePath, JSON.stringify(data, null, 2), 'utf-8');
    return { ok: true, filePath: result.filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('import-library', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Importer une sauvegarde',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return { ok: false, cancelled: true };

  let incoming;
  try {
    incoming = JSON.parse(await fsp.readFile(result.filePaths[0], 'utf-8'));
  } catch (e) {
    return { ok: false, error: 'Fichier illisible ou JSON invalide.' };
  }
  if (!incoming || typeof incoming !== 'object' || !incoming.shows) {
    return { ok: false, error: "Ce fichier n'est pas une sauvegarde Shelf." };
  }

  const confirmed = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Annuler', 'Remplacer la bibliothèque'],
    defaultId: 0,
    cancelId: 0,
    message: 'Importer cette sauvegarde ?',
    detail:
      'Ton historique de visionnage, tes points de reprise, ton carnet, ses profils et tes réglages seront remplacés par ceux du fichier. '
      + "Les dossiers suivis du fichier ne sont repris que s'ils existent sur ce PC. Aucun fichier vidéo ne sera touché.",
  });
  if (confirmed.response !== 1) return { ok: false, cancelled: true };

  saveData(mergeImportedLibrary(loadData(), incoming, (f) => fs.existsSync(f)));
  return { ok: true, data: await rescanAll(loadData()) };
});

// Construit les données après import d'une sauvegarde.
// - Tout ce que contient le fichier remplace l'existant : historique, points de
//   reprise, carnet, profils, réglages. Avant, seuls 4 champs étaient repris et
//   l'historique était effacé, alors que la confirmation promettait l'inverse.
// - Un champ ABSENT du fichier (sauvegarde d'une ancienne version de Shelf)
//   garde la valeur actuelle au lieu d'être vidé.
// - Les dossiers suivis ne sont repris que s'ils existent sur cette machine :
//   une sauvegarde faite sur le PC Linux contient des chemins /home/… qui
//   videraient la bibliothèque. Les séries suivent leurs dossiers ; la coche
//   « vu » est de toute façon reconstruite depuis l'historique au chargement.
function mergeImportedLibrary(current, incoming, folderExists) {
  const has = (key) => Object.prototype.hasOwnProperty.call(incoming, key);
  const list = (key) => (has(key) && Array.isArray(incoming[key]) ? incoming[key] : current[key]);

  const importedFolders = (Array.isArray(incoming.watchFolders) ? incoming.watchFolders : [])
    .filter((f) => typeof f === 'string' && folderExists(f));
  const useImportedFolders = importedFolders.length > 0;

  return {
    watchFolders: useImportedFolders ? importedFolders : current.watchFolders,
    shows: useImportedFolders && incoming.shows && typeof incoming.shows === 'object'
      ? incoming.shows
      : current.shows,
    notebook: list('notebook'),
    profiles: list('profiles'),
    history: list('history'),
    resumePoints: has('resumePoints') && incoming.resumePoints && typeof incoming.resumePoints === 'object'
      && !Array.isArray(incoming.resumePoints)
      ? incoming.resumePoints
      : current.resumePoints,
    settings: { ...DEFAULT_SETTINGS, ...(incoming.settings || current.settings) },
  };
}

// ---- Notebook ----

// ---- Notebook profiles ----

ipcMain.handle('get-profiles', () => {
  const data = loadData();
  return { profiles: data.profiles, activeProfileId: data.settings.activeProfileId };
});

ipcMain.handle('add-profile', (event, name) => {
  const data = loadData();
  const profile = {
    id: 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    name: String(name || '').trim().slice(0, 40) || 'Nouveau carnet',
    color: PROFILE_COLORS[data.profiles.length % PROFILE_COLORS.length],
    createdAt: Date.now(),
  };
  data.profiles.push(profile);
  data.settings.activeProfileId = profile.id;
  saveData(data);
  return { profiles: data.profiles, activeProfileId: profile.id };
});

ipcMain.handle('rename-profile', (event, id, name) => {
  const data = loadData();
  const profile = data.profiles.find((p) => p.id === id);
  if (profile) profile.name = String(name || '').trim().slice(0, 40) || profile.name;
  saveData(data);
  return { profiles: data.profiles, activeProfileId: data.settings.activeProfileId };
});

ipcMain.handle('set-active-profile', (event, id) => {
  const data = loadData();
  if (data.profiles.some((p) => p.id === id)) data.settings.activeProfileId = id;
  saveData(data);
  return { profiles: data.profiles, activeProfileId: data.settings.activeProfileId };
});

ipcMain.handle('delete-profile', async (event, id) => {
  const data = loadData();
  if (data.profiles.length <= 1) {
    return { cancelled: true, error: 'Il faut garder au moins un carnet.' };
  }
  const profile = data.profiles.find((p) => p.id === id);
  if (!profile) return { cancelled: true };

  const owned = data.notebook.filter((e) => e.profileId === id);
  const confirmed = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Annuler', 'Supprimer le carnet'],
    defaultId: 0,
    cancelId: 0,
    message: `Supprimer le carnet "${profile.name}" ?`,
    detail: owned.length > 0
      ? `Ses ${owned.length} anime(s) seront retirés. Tes fichiers vidéo ne sont pas concernés.`
      : 'Ce carnet est vide.',
  });
  if (confirmed.response !== 1) return { cancelled: true };

  data.profiles = data.profiles.filter((p) => p.id !== id);
  data.notebook = data.notebook.filter((e) => e.profileId !== id);
  if (data.settings.activeProfileId === id) data.settings.activeProfileId = data.profiles[0].id;
  saveData(data);
  return {
    cancelled: false,
    profiles: data.profiles,
    activeProfileId: data.settings.activeProfileId,
    notebook: data.notebook,
  };
});

ipcMain.handle('add-notebook-entry', (event, profileId) => {
  const data = loadData();
  const target = data.profiles.some((p) => p.id === profileId)
    ? profileId
    : data.settings.activeProfileId;
  const entry = {
    id: 'nb_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
    profileId: target,
    title: 'Nouvel anime',
    image: null,
    watched: false,
    createdAt: Date.now(),
  };
  data.notebook.unshift(entry);
  saveData(data);
  return data.notebook;
});

ipcMain.handle('toggle-notebook-watched', (event, id) => {
  const data = loadData();
  const entry = data.notebook.find((e) => e.id === id);
  if (entry) entry.watched = !entry.watched;
  saveData(data);
  return data.notebook;
});

ipcMain.handle('set-notebook-title', (event, id, title) => {
  const data = loadData();
  const entry = data.notebook.find((e) => e.id === id);
  if (entry) entry.title = title || 'Sans titre';
  saveData(data);
  return data.notebook;
});

ipcMain.handle('set-notebook-image', async (event, id) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const data = loadData();
  const entry = data.notebook.find((e) => e.id === id);
  if (entry) entry.image = result.filePaths[0];
  saveData(data);
  return data.notebook;
});

ipcMain.handle('apply-notebook-metadata', async (event, id, candidate) => {
  const data = loadData();
  const entry = data.notebook.find((e) => e.id === id);
  if (!entry) return null;

  const coverPath = await downloadCover(candidate.coverUrl, coverKey(candidate));
  entry.meta = {
    aniId: candidate.aniId,
    kitsuId: candidate.kitsuId || null,
    source: candidate.source || 'anilist',
    idMal: candidate.idMal || null,
    title: candidate.title,
    titleEnglish: candidate.titleEnglish || null,
    description: candidate.description || '',
    genres: candidate.genres || [],
    averageScore: candidate.averageScore || null,
    totalEpisodes: candidate.episodes || null,
    status: candidate.status || null,
    seasonYear: candidate.seasonYear || null,
    format: candidate.format || null,
    siteUrl: candidate.siteUrl || null,
    coverPath: coverPath || null,
    fetchedAt: Date.now(),
  };
  await attachTranslation(entry.meta);
  // Identifying an entry means adopting its canonical title and artwork.
  if (candidate.title) entry.title = candidate.title;
  if (coverPath) entry.image = coverPath;
  saveData(data);
  return data.notebook;
});

ipcMain.handle('clear-notebook-metadata', (event, id) => {
  const data = loadData();
  const entry = data.notebook.find((e) => e.id === id);
  if (entry) entry.meta = null;
  saveData(data);
  return data.notebook;
});

ipcMain.handle('delete-notebook-entry', (event, id) => {
  const data = loadData();
  data.notebook = data.notebook.filter((e) => e.id !== id);
  saveData(data);
  return data.notebook;
});

// ---------- Automatic filing of loose downloads ----------
// Files land in the watch folder root named however the source felt like.
// This works out which series they belong to, then reuses the naming
// convention that series already follows instead of imposing one.

const THUMB_DIR = () => path.join(app.getPath('userData'), 'thumbs');

function normaliseName(value) {
  return String(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

// "One_Piece_-_Saison_04_-_Episode_0112_-_Titre_VF" -> "One Piece"
function guessSeriesName(fileName) {
  let base = fileName.replace(/\.[^.]+$/, '');
  const cut = base.search(/[\s_.-]+(?:saison|season|episode|ep)[\s_.-]*\d/i);
  if (cut > 0) base = base.slice(0, cut);
  return base.replace(/[_.]+/g, ' ').replace(/[\s-]+$/, '').trim();
}

function parseLooseFile(fileName) {
  const season = fileName.match(/(?:saison|season)[\s_.-]*(\d{1,2})/i);
  const episode = fileName.match(/(?:episode|ep)[\s_.-]*(\d{1,4})/i);
  return {
    series: guessSeriesName(fileName),
    season: season ? Number(season[1]) : null,
    epNum: episode ? Number(episode[1]) : null,
  };
}

// Read back how a series already names things, so new files blend in.
async function detectConvention(showPath) {
  const convention = { seasonDir: null, pad: 2, prefix: 'EP' };
  let entries;
  try {
    entries = await fsp.readdir(showPath, { withFileTypes: true });
  } catch (e) {
    return convention;
  }

  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const shortSeason = dirs.find((d) => /^s\s*\d{1,2}$/i.test(d));
  const longSeason = dirs.find((d) => /^(?:saison|season)\s*\d{1,2}$/i.test(d));
  if (longSeason) convention.seasonDir = longSeason.replace(/\d+/, '').trim() + ' %d';
  else if (shortSeason) convention.seasonDir = 'S%d';

  // Sample an existing episode to copy its prefix and zero padding.
  const sampleDir = convention.seasonDir ? path.join(showPath, longSeason || shortSeason) : showPath;
  try {
    const files = (await fsp.readdir(sampleDir)).filter((f) => VIDEO_EXT.has(path.extname(f).toLowerCase()));
    const sample = files.map((f) => f.match(/^([A-Za-z]*?)(\d+)\./)).find(Boolean);
    if (sample) {
      convention.prefix = sample[1] || '';
      convention.pad = sample[2].length;
    }
  } catch (e) { /* keep defaults */ }

  return convention;
}

function targetNameFor(convention, epNum, ext) {
  const number = String(epNum).padStart(convention.pad, '0');
  return `${convention.prefix}${number}${ext}`;
}

// Où doit atterrir un épisode pour se fondre dans la façon dont sa série est
// déjà rangée. Partagé par « Ranger » et par les téléchargements Discord.
function matchShowDir(showDirs, series) {
  const wanted = normaliseName(series);
  // Un titre sans lettre latine (« 【推しの子】 ») se normalise en chaîne vide,
  // qui serait le préfixe de n'importe quel nom : on n'accepte alors que
  // l'égalité stricte. Même garde côté dossiers, sinon un dossier au nom
  // japonais aspirait toutes les séries inconnues.
  if (!wanted) return showDirs.find((d) => d === series) || null;
  const exact = showDirs.find((d) => normaliseName(d) === wanted);
  if (exact) return exact;
  return showDirs
    .filter((d) => {
      const n = normaliseName(d);
      return n && (wanted.startsWith(n) || n.startsWith(wanted));
    })
    .sort((a, b) => normaliseName(b).length - normaliseName(a).length)[0] || null;
}

// Un titre de post Discord peut contenir ce que Windows refuse dans un nom de
// fichier (« Re:Zero »), ou finir par un point que l'explorateur ignore.
function safeName(name) {
  const cleaned = String(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  if (!cleaned) return 'Sans titre';
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) ? `${cleaned} (série)` : cleaned;
}

// `conventions` (facultatif) mémorise la convention de chaque série existante
// pendant un même calcul, pour ne pas relire son dossier à chaque épisode.
async function resolveDestination(folder, showDirs, series, season, epNum, ext, conventions) {
  const match = matchShowDir(showDirs, series);
  const isNew = !match;
  const showName = match || safeName(series);
  const showPath = path.join(folder, showName);

  let convention;
  if (isNew) {
    convention = { seasonDir: season != null ? 'Saison %d' : null, pad: 2, prefix: 'EP' };
  } else if (conventions && conventions.has(showPath)) {
    convention = conventions.get(showPath);
  } else {
    convention = await detectConvention(showPath);
    if (conventions) conventions.set(showPath, convention);
  }

  let destDir = showPath;
  if (season != null && convention.seasonDir) {
    destDir = path.join(showPath, convention.seasonDir.replace('%d', String(season)));
  }
  return { target: path.join(destDir, targetNameFor(convention, epNum, ext)), showName, showPath, isNew };
}

async function planOrganise() {
  const data = loadData();
  const plan = [];
  const problems = [];

  for (const folder of data.watchFolders) {
    let entries;
    try {
      entries = await fsp.readdir(folder, { withFileTypes: true });
    } catch (e) {
      continue;
    }

    const showDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    const loose = entries.filter(
      (e) => e.isFile() && VIDEO_EXT.has(path.extname(e.name).toLowerCase())
    );

    for (const file of loose) {
      const parsed = parseLooseFile(file.name);
      const ext = path.extname(file.name);

      if (parsed.epNum == null) {
        problems.push({ file: file.name, reason: "numéro d'épisode illisible" });
        continue;
      }

      const { target, showName, isNew } = await resolveDestination(
        folder, showDirs, parsed.series, parsed.season, parsed.epNum, ext
      );

      plan.push({
        from: path.join(folder, file.name),
        to: target,
        fromName: file.name,
        toName: path.relative(folder, target),
        series: showName,
        season: parsed.season,
        epNum: parsed.epNum,
        isNewShow: isNew,
        collision: fs.existsSync(target),
      });
    }
  }

  plan.sort((a, b) => a.series.localeCompare(b.series)
    || (a.season || 0) - (b.season || 0)
    || a.epNum - b.epNum);
  return { plan, problems };
}

ipcMain.handle('plan-organise', () => planOrganise());

ipcMain.handle('apply-organise', async (event, plan) => {
  let moved = 0;
  const failures = [];
  for (const item of plan || []) {
    if (item.collision) continue;
    try {
      await fsp.mkdir(path.dirname(item.to), { recursive: true });
      await fsp.rename(item.from, item.to);
      moved++;
    } catch (e) {
      failures.push({ file: item.fromName, error: e.message });
    }
  }
  const data = loadData();
  return { moved, failures, data: await rescanAll(data) };
});

// ---------- Timestamped bookmarks ----------

function findEpisode(data, showId, episodePath) {
  const show = data.shows[showId];
  if (!show) return null;
  return show.episodes.find((e) => e.path === episodePath) || null;
}

ipcMain.handle('add-bookmark', (event, showId, episodePath, seconds, note) => {
  const data = loadData();
  const ep = findEpisode(data, showId, episodePath);
  if (!ep) return null;
  if (!Array.isArray(ep.bookmarks)) ep.bookmarks = [];
  ep.bookmarks.push({
    id: 'bm_' + Date.now(),
    t: Math.max(0, Math.round(seconds)),
    note: String(note || '').slice(0, 200),
    createdAt: Date.now(),
  });
  ep.bookmarks.sort((a, b) => a.t - b.t);
  saveData(data);
  return data.shows[showId];
});

ipcMain.handle('remove-bookmark', (event, showId, episodePath, bookmarkId) => {
  const data = loadData();
  const ep = findEpisode(data, showId, episodePath);
  if (ep && Array.isArray(ep.bookmarks)) {
    ep.bookmarks = ep.bookmarks.filter((b) => b.id !== bookmarkId);
  }
  saveData(data);
  return data.shows[showId];
});

// ---------- Resume thumbnail ----------
// The renderer grabs the frame; here we only persist it, keeping library.json
// free of megabytes of base64.

ipcMain.handle('save-resume-thumb', async (event, showId, episodePath, dataUrl) => {
  const data = loadData();
  const ep = findEpisode(data, showId, episodePath);
  if (!ep || typeof dataUrl !== 'string') return null;

  const match = dataUrl.match(/^data:image\/(png|jpeg);base64,(.+)$/);
  if (!match) return null;

  try {
    await fsp.mkdir(THUMB_DIR(), { recursive: true });
    const name = crypto.createHash('sha1').update(episodePath).digest('hex') + '.jpg';
    const dest = path.join(THUMB_DIR(), name);
    await fsp.writeFile(dest, Buffer.from(match[2], 'base64'));
    ep.resumeThumb = dest;
    saveData(data);
    return dest;
  } catch (e) {
    return null;
  }
});

// ---------- Viewing pace ----------

ipcMain.handle('set-show-pace', (event, showId, perDay) => {
  const data = loadData();
  const show = data.shows[showId];
  if (show) show.pace = Math.max(0, Math.min(24, Number(perDay) || 0));
  saveData(data);
  return data.shows[showId];
});

// ---------- Opening / ending skip intervals ----------
// Primary source is AniSkip, a community database of opening and ending
// timecodes keyed by MyAnimeList id. When a series is not covered, the user
// marks the opening once and the range is reused across the whole series.

const ANISKIP_ENDPOINT = 'https://api.aniskip.com/v2/skip-times';

async function fetchSkipTimes(malId, episodeNumber, episodeLength) {
  const params = new URLSearchParams();
  params.append('types', 'op');
  params.append('types', 'ed');
  params.append('episodeLength', String(Math.round(episodeLength || 0)));

  const response = await fetch(`${ANISKIP_ENDPOINT}/${malId}/${episodeNumber}?${params}`, {
    headers: { Accept: 'application/json' },
  });
  if (response.status === 404) return null; // simply not catalogued
  if (!response.ok) throw new Error(`AniSkip a répondu ${response.status}`);

  const json = await response.json();
  if (!json.found || !Array.isArray(json.results)) return null;

  const found = {};
  json.results.forEach((result) => {
    const type = result.skipType === 'op' ? 'op' : (result.skipType === 'ed' ? 'ed' : null);
    if (!type || !result.interval) return;
    found[type] = {
      start: Number(result.interval.startTime) || 0,
      end: Number(result.interval.endTime) || 0,
    };
  });
  return Object.keys(found).length ? found : null;
}

ipcMain.handle('resolve-skip', async (event, showId, episodePath) => {
  const data = loadData();
  const show = data.shows[showId];
  if (!show) return null;
  const ep = show.episodes.find((e) => e.path === episodePath);
  if (!ep) return null;

  const manual = show.introRange
    ? { op: show.introRange, source: 'manual' }
    : null;

  // Already resolved for this episode.
  if (ep.skip && ep.skip.op) return ep.skip;

  const malId = show.meta && show.meta.idMal;
  if (!ep.skip && malId) {
    const number = ep.epNum != null ? ep.epNum : show.episodes.indexOf(ep) + 1;
    try {
      const times = await fetchSkipTimes(malId, number, ep.durationSec);
      if (times) {
        ep.skip = { ...times, source: 'aniskip', fetchedAt: Date.now() };
        saveData(data);
        return ep.skip;
      }
      // Remember the miss so we don't ask again on every playback.
      ep.skip = { none: true, source: 'aniskip', fetchedAt: Date.now() };
      saveData(data);
    } catch (e) {
      // A network hiccup must not be cached as "not found".
      return manual;
    }
  }

  return manual;
});

ipcMain.handle('set-intro-range', (event, showId, start, end) => {
  const data = loadData();
  const show = data.shows[showId];
  if (!show) return null;
  if (start == null || end == null || end <= start) {
    show.introRange = null;
  } else {
    show.introRange = { start: Math.max(0, Math.round(start)), end: Math.round(end) };
  }
  saveData(data);
  return data.shows[showId];
});

// ---------- Watch history ----------
// The scan rebuilds `shows` from disk, so a deleted file takes its watched
// flag, duration and date with it. This ledger keeps one record per episode
// ever watched, independent of whether the file still exists — freeing disk
// space must never cost the user their statistics.

function historyEntryFor(show, ep, previous) {
  return {
    path: ep.path,
    showId: show.id,
    showTitle: show.title,
    name: ep.name,
    season: ep.season == null ? null : ep.season,
    epNum: ep.epNum == null ? null : ep.epNum,
    // Duration is often probed after the episode was ticked, so never let a
    // missing value overwrite one we already captured.
    durationSec: ep.durationSec || (previous ? previous.durationSec : null),
    watchedAt: ep.watchedAt || (previous ? previous.watchedAt : Date.now()),
    missing: false,
  };
}

// Called whenever an episode's watched flag changes.
function syncHistoryForEpisode(data, show, ep) {
  if (!Array.isArray(data.history)) data.history = [];
  const index = data.history.findIndex((h) => h.path === ep.path);

  if (!ep.watched) {
    // Un-ticking means "I did not actually watch this": drop the record.
    if (index !== -1) data.history.splice(index, 1);
    return;
  }
  const previous = index === -1 ? null : data.history[index];
  const entry = historyEntryFor(show, ep, previous);
  if (index === -1) data.history.push(entry);
  else data.history[index] = entry;
}

// Reconciles the ledger with whatever the scan found.
function ensureHistory(data) {
  if (!Array.isArray(data.history)) data.history = [];
  const byPath = new Map(data.history.map((h) => [h.path, h]));
  const livePaths = new Set();

  Object.values(data.shows).forEach((show) => {
    (show.episodes || []).forEach((ep) => {
      livePaths.add(ep.path);
      if (!ep.watched) return;
      const previous = byPath.get(ep.path);
      const entry = historyEntryFor(show, ep, previous);
      if (previous) Object.assign(previous, entry);
      else {
        data.history.push(entry);
        byPath.set(ep.path, entry);
      }
    });
  });

  // Anything the scan no longer sees is archived rather than forgotten.
  data.history.forEach((entry) => { entry.missing = !livePaths.has(entry.path); });
  return data;
}

ipcMain.handle('forget-history-entry', (event, entryPath) => {
  const data = loadData();
  data.history = (data.history || []).filter((h) => h.path !== entryPath);
  saveData(data);
  return data.history;
});

ipcMain.handle('clear-archived-history', () => {
  const data = loadData();
  data.history = (data.history || []).filter((h) => !h.missing);
  saveData(data);
  return data.history;
});

// ---- Destructive operations ----

async function confirmDelete(message, detail) {
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Annuler', 'Supprimer définitivement'],
    defaultId: 0,
    cancelId: 0,
    message,
    detail,
  });
  return result.response === 1;
}

ipcMain.handle('delete-episodes', async (event, showId, episodePaths) => {
  const data = loadData();
  const show = data.shows[showId];
  if (!show || !episodePaths || episodePaths.length === 0) return { data, cancelled: true };

  const names = episodePaths.map((p) => path.basename(p));
  const ok = await confirmDelete(
    `Supprimer ${episodePaths.length} episode(s) ?`,
    names.join('\n')
  );
  if (!ok) return { data, cancelled: true };

  episodePaths.forEach((p) => {
    try { fs.unlinkSync(p); } catch {}
  });
  return { data: await rescanAll(data), cancelled: false };
});

ipcMain.handle('delete-show', async (event, showId) => {
  const data = loadData();
  const show = data.shows[showId];
  if (!show) return { data, cancelled: true };

  const ok = await confirmDelete(
    `Supprimer "${show.title}" ?`,
    `${show.episodes.length} fichier(s) vidéo seront supprimés définitivement de ton disque. Cette action est irréversible.`
  );
  if (!ok) return { data, cancelled: true };

  try {
    const stat = fs.statSync(show.path);
    if (stat.isDirectory()) fs.rmSync(show.path, { recursive: true, force: true });
    else fs.unlinkSync(show.path);
  } catch (e) {
    // ignore missing files
  }
  return { data: await rescanAll(data), cancelled: false };
});

ipcMain.handle('delete-watched-in-show', async (event, showId) => {
  const data = loadData();
  const show = data.shows[showId];
  if (!show) return { data, cancelled: true };

  const watchedEps = show.episodes.filter((e) => e.watched);
  if (watchedEps.length === 0) return { data, cancelled: true };

  const ok = await confirmDelete(
    `Supprimer les épisodes vus de "${show.title}" ?`,
    `${watchedEps.length} fichier(s) vidéo seront supprimés définitivement de ton disque.`
  );
  if (!ok) return { data, cancelled: true };

  watchedEps.forEach((e) => {
    try { fs.unlinkSync(e.path); } catch (err) { /* ignore */ }
  });
  return { data: await rescanAll(data), cancelled: false };
});

ipcMain.handle('delete-all-watched', async () => {
  const data = loadData();
  let count = 0;
  Object.values(data.shows).forEach((s) => {
    count += s.episodes.filter((e) => e.watched).length;
  });
  if (count === 0) return { data, cancelled: true };

  const ok = await confirmDelete(
    'Supprimer tous les épisodes vus de la bibliothèque ?',
    `${count} fichier(s) vidéo seront supprimés définitivement de ton disque, dans toutes les séries confondues.`
  );
  if (!ok) return { data, cancelled: true };

  Object.values(data.shows).forEach((s) => {
    s.episodes.filter((e) => e.watched).forEach((e) => {
      try { fs.unlinkSync(e.path); } catch (err) { /* ignore */ }
    });
  });
  return { data: await rescanAll(data), cancelled: false };
});

// ---------- Anime-Sama : catalogue et téléchargement depuis Anime-Sama ----------

// Anime-Sama change régulièrement de domaine (.fr → .to → .tv…) et l'ancien redirige
// vers la page d'accueil du nouveau : on suit ce changement au chargement du catalogue.
let ANIMESAMA_BASE = 'https://anime-sama.tv';

function animeSamaResoudreDomaine() {
  return new Promise((resolve) => {
    const https = require('https');
    const req = https.request(`${ANIMESAMA_BASE}/catalogue/`, { method: 'HEAD', timeout: 8000,
      headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      res.resume();
      const loc = res.headers.location;
      if (res.statusCode >= 300 && res.statusCode < 400 && loc) {
        try {
          const origine = new URL(loc, ANIMESAMA_BASE).origin;
          if (/^https:\/\/anime-sama\.[a-z]+$/.test(origine) && origine !== ANIMESAMA_BASE) {
            console.log(`[AnimeSama] Nouveau domaine : ${origine}`);
            ANIMESAMA_BASE = origine;
          }
        } catch { /* adresse illisible : on garde l'actuelle */ }
      }
      resolve(ANIMESAMA_BASE);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(ANIMESAMA_BASE));
    req.end();
  });
}
function animeSamaFetch(urlStr, extraHeaders) {
  return new Promise((resolve, reject) => {
    const https = require('https');
    const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', ...extraHeaders };
    https.get(urlStr, { headers }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return animeSamaFetch(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.destroy(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve(body));
      res.on('error', reject);
    }).on('error', reject);
  });
}

function parseAnimeSamaCards(html) {
  const cardRe = /<div class="as-carte as-carte-oeuvre"[^>]*data-url="([^"]*)"[^>]*data-nom="([^"]*)"[^>]*data-img="([^"]*)"[^>]*>/g;
  const animes = [];
  const vus = new Set();
  let m;
  while ((m = cardRe.exec(html)) !== null) {
    const slug = m[1].replace(/^\/catalogue\//, '').replace(/\/$/, '');
    if (!slug || slug.includes('/') || vus.has(slug)) continue;
    vus.add(slug);
    const nom = m[2].replace(/&#039;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    const img = m[3];
    const thumb = img.replace('/contenu/', '/contenu/thumb/').replace(/\.(jpg|png)$/, '.webp');
    const cardEnd = html.indexOf('</div></a>', cardRe.lastIndex);
    const cardHtml = html.substring(cardRe.lastIndex, cardEnd > 0 ? cardEnd : cardRe.lastIndex + 500);
    const langs = [];
    if (cardHtml.includes('flag_jp.png')) langs.push('vostfr');
    if (cardHtml.includes('flag_fr.png')) langs.push('vf');
    animes.push({ slug, title: nom, img, thumb, langs });
  }
  return animes;
}

async function animeSamaSearch(query) {
  await animeSamaResoudreDomaine();
  const params = query ? `?search=${encodeURIComponent(query)}` : '';
  const url = `${ANIMESAMA_BASE}/catalogue/fragment.php${params}`;
  console.log(`[AnimeSama] Search: ${url}`);
  const resp = await animeSamaFetch(url, { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' });
  let html;
  try { html = JSON.parse(resp).liste || ''; } catch { html = resp; }
  const animes = parseAnimeSamaCards(html);
  console.log(`[AnimeSama] Search "${query}": ${animes.length} results`);
  return animes;
}

async function animeSamaGetAnimeDetail(slug) {
  const html = await animeSamaFetch(`${ANIMESAMA_BASE}/catalogue/${slug}/`);
  // Extract seasons from panneauAnime calls
  const saisons = [];
  // Match active panneauAnime calls (not inside comments)
  // Use negative lookbehind to skip ones preceded by /* or //
  const pRe = /(?<!\*\s*)(?<!\/\/\s*)panneauAnime\("([^"]*)",\s*"([^"]*)"\)/g;
  let m;
  while ((m = pRe.exec(html)) !== null) {
    if (m[1] === 'nom' || m[1] === 'url') continue;
    const epRange = m[1].match(/\[(?:Episode|Ep\.?)\s*(\d+)\s*[àa-]\s*(\d+)\]/i);
    saisons.push({ title: m[1], path: m[2], startEp: epRange ? parseInt(epRange[1], 10) : null });
  }
  // Commented out seasons (explicitly in /* ... */)
  const cRe = /\/\*\s*panneauAnime\("([^"]*)",\s*"([^"]*)"\)\s*\*\//g;
  while ((m = cRe.exec(html)) !== null) {
    if (m[1] === 'nom' || m[1] === 'url') continue;
    const epRange2 = m[1].match(/\[(?:Episode|Ep\.?)\s*(\d+)\s*[àa-]\s*(\d+)\]/i);
    saisons.push({ title: m[1] + ' (indisponible)', path: m[2], disabled: true, startEp: epRange2 ? parseInt(epRange2[1], 10) : null });
  }
  // Extract title from page
  const titleMatch = html.match(/<h1[^>]*class="oe-titre"[^>]*>([^<]+)<\/h1>/);
  const title = titleMatch ? titleMatch[1].trim() : slug.replace(/-/g, ' ');
  return { slug, title, saisons };
}

function parseEpisodesHtml(html) {
  const epsMatch = html.match(/var eps1\s*=\s*\[([^\]]*)\]/);
  if (!epsMatch) return null;
  const episodes = [...epsMatch[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  const metaMatch = html.match(/var epsMeta\s*=\s*(\{[^;]+\});/);
  const meta = metaMatch ? JSON.parse(metaMatch[1]) : {};
  const jetonMatch = html.match(/var epsJeton\s*=\s*"([^"]*)"/);
  const jeton = jetonMatch ? jetonMatch[1] : '';
  const infosMatch = html.match(/var lecteursInfos\s*=\s*(\{[^;]+\});/);
  const lecteursInfos = infosMatch ? JSON.parse(infosMatch[1]) : {};
  const lecteurCount = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((n) => html.includes(`var eps${n}`)).length;
  const allEps = {};
  for (let n = 1; n <= lecteurCount; n++) {
    const re = new RegExp(`var eps${n}\\s*=\\s*\\[([^\\]]*)\\]`);
    const em = html.match(re);
    if (em) allEps[n] = [...em[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
  }
  return { episodes, meta, jeton, lecteursInfos, lecteurCount, allEps };
}

async function animeSamaGetEpisodes(slug, saisonPath) {
  const url = `${ANIMESAMA_BASE}/catalogue/${slug}/${saisonPath}`;
  const html = await animeSamaFetch(url);

  // Detect available languages from ct-langue links
  const availLangs = [];
  const langRe = /id="switch(VOSTFR|VF\d*|VO)"\s*class="ct-langue([^"]*)"/g;
  let lm;
  while ((lm = langRe.exec(html)) !== null) {
    const langCode = lm[1].toLowerCase();
    availLangs.push(langCode);
  }
  if (availLangs.length === 0) {
    // Fallback: deduce from path
    if (saisonPath.includes('vostfr')) availLangs.push('vostfr');
    else if (saisonPath.includes('vf')) availLangs.push('vf');
  }

  // Parse episodes for the current language
  const currentLang = saisonPath.split('/').pop();
  const parsed = parseEpisodesHtml(html);
  if (!parsed) return { langData: {}, availLangs, currentLang };

  // Build base path (without language) for fetching other languages
  const basePath = saisonPath.replace(/\/(vostfr|vf\d*|vo)$/, '');

  // Fetch other available languages in parallel
  const langData = {};
  langData[currentLang] = parsed;

  const otherLangs = availLangs.filter((l) => l !== currentLang);
  const fetches = otherLangs.map(async (lang) => {
    try {
      const langUrl = `${ANIMESAMA_BASE}/catalogue/${slug}/${basePath}/${lang}`;
      const langHtml = await animeSamaFetch(langUrl);
      const langParsed = parseEpisodesHtml(langHtml);
      if (langParsed) langData[lang] = langParsed;
    } catch (e) {
      console.log(`[AnimeSama] Failed to fetch ${lang}: ${e.message}`);
    }
  });
  await Promise.all(fetches);

  return { langData, availLangs, currentLang };
}

ipcMain.handle('franime-search', async (_e, query) => {
  try {
    const animes = await animeSamaSearch(query || '');
    return { ok: true, results: animes.slice(0, 60) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('franime-anime', async (_e, slug) => {
  try {
    const detail = await animeSamaGetAnimeDetail(slug);
    return { ok: true, anime: detail };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('franime-episodes', async (_e, slug, saisonPath) => {
  try {
    const data = await animeSamaGetEpisodes(slug, saisonPath);
    return { ok: true, ...data };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

function sendFranimeEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('franime-event', payload);
}

let franimeWin = null;
let franimeBrowserWin = null;

function getFranimeSession() {
  return session.fromPartition('persist:franime');
}

// Ad-blocker patterns for the anime download browser window
const AD_DOMAIN_PATTERNS = [
  /doubleclick\.net/i, /googlesyndication\.com/i, /googleadservices\.com/i,
  /google-analytics\.com/i, /googletagmanager\.com/i, /googletagservices\.com/i,
  /adservice\.google\./i, /pagead2\.googlesyndication\./i,
  /amazon-adsystem\.com/i, /ads\.yahoo\.com/i,
  /facebook\.com\/tr/i, /connect\.facebook\.net/i,
  /adsrvr\.org/i, /adnxs\.com/i, /rubiconproject\.com/i, /pubmatic\.com/i,
  /casalemedia\.com/i, /criteo\./i, /outbrain\.com/i, /taboola\.com/i,
  /popads\.net/i, /popcash\.net/i, /propellerads\./i, /pushance\.com/i,
  /juicyads\.com/i, /exoclick\.com/i, /trafficjunky\.com/i,
  /adsterra\./i, /hilltopads\.com/i, /clickadu\.com/i,
  /betterads\.org/i, /ad-maven\.com/i, /admaven\./i,
  /tsyndicate\.com/i, /a-ads\.com/i,
  /popunder\./i, /clickaine\./i, /monetag\./i, /profitablegatecpm\./i,
  /trk\.cpmrevenuegate\./i, /revenuenetwork\./i,
  /disqus\.com/i, /sharethis\.com/i, /addthis\.com/i,
  /cdn\.onesignal\.com/i, /pushnami\.com/i,
  /cdn\.cxense\.com/i, /scorecardresearch\.com/i, /quantserve\.com/i,
  /hotjar\.com/i, /mouseflow\.com/i, /fullstory\.com/i,
  /whos\.amung\.us/i, /statcounter\.com/i,
  /adf\.ly/i, /bc\.vc/i, /sh\.st/i, /linkvertise\./i,
  /jads\.co/i, /juicycodes\./i,
  /dolohen\./i, /dolehen\./i, /thaudray\./i, /gldrdr\./i, /yandex\.ru\/ads/i,
  /notifpush\./i, /pushnotifications\./i, /sspush\./i,
  /meetrics\./i, /aniview\.com/i, /vidoomy\.com/i,
  /prebid\.org/i, /bidswitch\.net/i, /openx\.net/i, /indexexchange\.com/i,
];

const AD_URL_PATTERNS = [
  /\/ads?\//i, /\/adserv/i, /\/advert/i, /\/adchoice/i,
  /\/popup\./i, /\/popunder\./i,
  /\/banner[s]?\//i, /\/sponsor/i,
  /\/vast\//i, /\/vpaid\//i, /\/vmap\//i,
];

function isAdUrl(url) {
  if (isKnownVideoHost(url)) return false;
  try {
    const hostname = new URL(url).hostname;
    if (AD_DOMAIN_PATTERNS.some((p) => p.test(hostname))) return true;
  } catch {}
  return AD_URL_PATTERNS.some((p) => p.test(url));
}

const ANIMESAMA_VIDEO_HOSTS = [
  /uqload\./i, /vidmoly\./i, /sendvid\./i, /filemoon\./i, /sibnet\./i,
  /voe\.sx/i, /streamtape\./i, /doodstream\./i, /mp4upload\./i,
  /mixdrop\./i, /upstream\./i, /streamlare\./i, /netu\./i,
  /gounlimited\./i, /supervideo\./i, /vidoza\./i, /yourupload\./i,
  /myvi\./i, /okru\./i, /ok\.ru/i, /dailymotion\./i,
  /bunnycdn\./i, /b-cdn\./i, /cdnlayer\./i,
  /vmpx\./i, /ansembed\./i, /earnvids\./i, /smoothpre\./i, /morencius\./i,
  /movearnpre\./i, /dingtezuni\./i, /minochinos\./i,
  /derricknationtop\./i, /shanelocaldog\./i, /jamespatterncamera\./i,
  /jamesbornmain\./i, /claireguessthousand\./i, /shannoncoldalready\./i,
  /susanexpectcare\./i, /jeremyparticipantanything\./i, /megankiddifference\./i,
  /teresapoliticallearn\./i,
  /vkvideo\./i, /vk\.com/i,
];
const ANIMESAMA_IGNORE_EXT = /\.(js|css|png|jpg|jpeg|gif|svg|ico|woff2?|ttf|json|html?|php|xml)(\?|$)/i;

function isKnownVideoHost(url) {
  try {
    const host = new URL(url).hostname;
    return ANIMESAMA_VIDEO_HOSTS.some((p) => p.test(host));
  } catch { return false; }
}

function isVideoFileUrl(url) {
  if (ANIMESAMA_IGNORE_EXT.test(url)) return false;
  return /\.mp4(\?|$)|\.m3u8(\?|$)|\.webm(\?|$)|\.mkv(\?|$)|\/hls\/|master\.m3u8|index\.m3u8|mediadelivery/i.test(url);
}

// ffmpeg est livré avec Shelf (paquet ffmpeg-static) : personne n'a à l'installer à côté.
// Dans l'app installée, le binaire est sorti de l'archive asar (asarUnpack dans
// electron-builder.yml), d'où le remplacement de « app.asar » par « app.asar.unpacked ».
// À défaut (développement sans le paquet, plateforme non prise en charge), on prend
// celui du PATH, puis une copie posée dans le dossier de données de Shelf.
let ffmpegTrouve;
function findFfmpeg() {
  if (ffmpegTrouve !== undefined) return ffmpegTrouve;
  const { execFileSync } = require('child_process');
  const candidats = [];
  try {
    const livre = require('ffmpeg-static');
    if (livre) candidats.push(livre.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'));
  } catch {}
  candidats.push('ffmpeg');
  candidats.push(path.join(app.getPath('userData'), 'ffmpeg' + (process.platform === 'win32' ? '.exe' : '')));
  for (const c of candidats) {
    if (c !== 'ffmpeg' && !fs.existsSync(c)) continue;
    try {
      execFileSync(c, ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 10000 });
      console.log(`[ffmpeg] utilisé : ${c}`);
      return (ffmpegTrouve = c);
    } catch {}
  }
  console.log('[ffmpeg] introuvable');
  return (ffmpegTrouve = null);
}

function franimeDownloadHls(m3u8Url, target, key) {
  const ffmpeg = findFfmpeg();
  if (ffmpeg) return franimeDownloadHlsFfmpeg(ffmpeg, m3u8Url, target, key);
  console.log('[AnimeSama] ffmpeg not found, using native HLS downloader');
  return franimeDownloadHlsNative(m3u8Url, target, key);
}

function franimeDownloadHlsFfmpeg(ffmpeg, m3u8Url, target, key) {
  const partPath = target + '.part';
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });

  return new Promise((resolve, reject) => {
    const { spawn } = require('child_process');
    const args = ['-y', '-headers', `Referer: ${ANIMESAMA_BASE}/\r\n`,
      '-i', m3u8Url, '-c', 'copy', '-bsf:a', 'aac_adtstoasc',
      // Le fichier temporaire finit en « .part » : sans -f, ffmpeg ne saurait pas quel format écrire.
      '-f', 'mp4', '-movflags', '+faststart', partPath];
    const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr = (stderr + d.toString()).slice(-4000);   // la fin suffit : progression et message d'erreur
      const m = stderr.match(/time=(\d+):(\d+):(\d+)/g);
      if (m) sendFranimeEvent({ phase: 'progress', key, received: 0, total: 0, time: m[m.length - 1] });
    });
    proc.on('close', (code) => {
      if (code !== 0) {
        try { fs.unlinkSync(partPath); } catch {}
        const derniere = stderr.trim().split('\n').pop() || '';
        return reject(new Error(`ffmpeg exit ${code}${derniere ? ' : ' + derniere : ''}`));
      }
      try { fs.renameSync(partPath, target); } catch {}
      resolve();
    });
    proc.on('error', reject);
  });
}

function hlsFetch(url) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? require('https') : require('http');
    const req = mod.get(url, { headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': `${ANIMESAMA_BASE}/` }, timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        hlsFetch(res.headers.location).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.destroy(); reject(new Error(`HTTP ${res.statusCode}`)); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

function hlsDownloadSegment(url, ws) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? require('https') : require('http');
    const req = mod.get(url, { headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': `${ANIMESAMA_BASE}/` }, timeout: 60000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        hlsDownloadSegment(res.headers.location, ws).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.destroy(); reject(new Error(`HTTP ${res.statusCode} for segment`)); return; }
      let bytes = 0;
      res.on('data', (c) => { ws.write(c); bytes += c.length; });
      res.on('end', () => resolve(bytes));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('segment timeout')); });
  });
}

async function franimeDownloadHlsNative(m3u8Url, target, key) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });

  // Extract auth token from master URL to propagate to variant/segment URLs
  const masterParsed = new URL(m3u8Url);
  const masterToken = masterParsed.search; // ?t=...&s=...

  function resolveHlsUrl(relative, base) {
    if (relative.startsWith('http')) return relative;
    const resolved = new URL(relative, base).href;
    // Propagate auth token if the resolved URL has no query params and master had some
    if (masterToken && !resolved.includes('?')) return resolved + masterToken;
    return resolved;
  }

  console.log(`[AnimeSama] HLS: fetching master → ${m3u8Url.substring(0, 120)}`);
  const masterBuf = await hlsFetch(m3u8Url);
  const masterText = masterBuf.toString('utf8');
  const lines = masterText.split('\n').map((l) => l.trim());
  console.log(`[AnimeSama] HLS: master content (${lines.length} lines):\n${masterText.substring(0, 500)}`);

  let playlistUrl = m3u8Url;
  if (masterText.includes('#EXT-X-STREAM-INF')) {
    let bestBw = -1, bestUri = '';
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/#EXT-X-STREAM-INF.*BANDWIDTH=(\d+)/);
      if (m && i + 1 < lines.length && lines[i + 1] && !lines[i + 1].startsWith('#')) {
        const bw = parseInt(m[1], 10);
        if (bw > bestBw) { bestBw = bw; bestUri = lines[i + 1]; }
      }
    }
    if (bestUri) {
      playlistUrl = resolveHlsUrl(bestUri, m3u8Url);
      console.log(`[AnimeSama] HLS: best variant ${bestBw} bps → ${playlistUrl.substring(0, 150)}`);
    }
  }

  let playlistText = masterText;
  if (playlistUrl !== m3u8Url) {
    console.log(`[AnimeSama] HLS: fetching variant playlist…`);
    const plBuf = await hlsFetch(playlistUrl);
    playlistText = plBuf.toString('utf8');
    console.log(`[AnimeSama] HLS: variant content (${playlistText.split('\n').length} lines):\n${playlistText.substring(0, 500)}`);
  }

  const plLines = playlistText.split('\n').map((l) => l.trim());
  const segments = [];
  for (const line of plLines) {
    if (line && !line.startsWith('#')) {
      segments.push(resolveHlsUrl(line, playlistUrl));
    }
  }

  if (segments.length === 0) throw new Error('No segments found in HLS playlist');
  console.log(`[AnimeSama] HLS: ${segments.length} segments to download`);
  console.log(`[AnimeSama] HLS: first segment → ${segments[0].substring(0, 150)}`);

  const partPath = target + '.part.ts';
  const ws = fs.createWriteStream(partPath);
  let totalBytes = 0;

  for (let i = 0; i < segments.length; i++) {
    const bytes = await hlsDownloadSegment(segments[i], ws);
    totalBytes += bytes;
    sendFranimeEvent({ phase: 'progress', key, received: i + 1, total: segments.length, totalBytes });
    if ((i + 1) % 10 === 0 || i === 0) console.log(`[AnimeSama] HLS: ${i + 1}/${segments.length} segments (${Math.round(totalBytes / 1048576)} MB)`);
  }

  await new Promise((r) => ws.end(r));
  console.log(`[AnimeSama] HLS: all ${segments.length} segments downloaded (${Math.round(totalBytes / 1048576)} MB)`);

  if (totalBytes < 500000) {
    try { fs.unlinkSync(partPath); } catch {}
    throw new Error(`HLS download too small (${totalBytes} bytes) — probably not a video`);
  }

  const tsTarget = target.replace(/\.mp4$/i, '.ts');
  fs.renameSync(partPath, tsTarget);
  if (tsTarget !== target) {
    try { fs.renameSync(tsTarget, target); } catch { /* .ts is fine too */ }
  }
}

async function franimeDownloadFile(videoUrl, target, key) {
  if (/\.m3u8(\?|$)/i.test(videoUrl) || /\/hls\//i.test(videoUrl)) {
    return franimeDownloadHls(videoUrl, target, key);
  }

  const partPath = target + '.part';
  await fsp.mkdir(path.dirname(target), { recursive: true });

  return new Promise((resolve, reject) => {
    const mod = videoUrl.startsWith('https') ? require('https') : require('http');
    const req = mod.get(videoUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': `${ANIMESAMA_BASE}/` },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        franimeDownloadFile(res.headers.location, target, key).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const ct = (res.headers['content-type'] || '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('text/xml')) {
        res.destroy();
        reject(new Error('Réponse HTML, pas une vidéo'));
        return;
      }
      const total = parseInt(res.headers['content-length'], 10) || 0;
      let received = 0;
      const ws = fs.createWriteStream(partPath);
      res.on('data', (chunk) => {
        received += chunk.length;
        ws.write(chunk);
        sendFranimeEvent({ phase: 'progress', key, received, total });
      });
      res.on('end', () => {
        ws.end(() => {
          if (received < 500000) {
            try { fs.unlinkSync(partPath); } catch {}
            reject(new Error('Fichier trop petit (< 500 KB) — probablement pas une vidéo'));
            return;
          }
          fs.renameSync(partPath, target);
          resolve();
        });
      });
      res.on('error', (e) => { ws.destroy(); reject(e); });
    });
    req.on('error', reject);
    req.setTimeout(300000, () => { req.destroy(); reject(new Error('timeout')); });
  });
}

const franimeQueue = [];
let franimeProcessing = false;

function franimeResolveJob(params) {
  const data = loadData();
  const folder = data.watchFolders.find((f) => fs.existsSync(f));
  if (!folder) return { ok: false, error: "Ajoute d'abord un dossier suivi dans Shelf." };

  const { animeTitle, saisonTitle, epIdx, lang, startEp } = params;
  const epNum = startEp ? startEp + epIdx : epIdx + 1;
  const filename = safeName(`${animeTitle} - ${saisonTitle || 'S01'} - EP${String(epNum).padStart(2, '0')} [${lang.toUpperCase()}]`);

  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const normTitle = norm(animeTitle);
  let destDir = null;
  for (const show of Object.values(data.shows || {})) {
    if (norm(show.title) === normTitle && show.path && show.path.startsWith(folder)) {
      const showPath = show.kind === 'show' ? show.path : path.dirname(show.path);
      if (fs.existsSync(showPath)) { destDir = showPath; break; }
    }
  }
  if (!destDir) destDir = path.join(folder, safeName(animeTitle));

  const exts = ['.mp4', '.webm'];
  const alreadyExists = exts.some((ext) => fs.existsSync(path.join(destDir, filename + ext)));
  if (alreadyExists) return { ok: false, error: 'Cet épisode est déjà téléchargé.', skip: true };

  return { ok: true, filename, destDir };
}

async function franimeProcessQueue() {
  if (franimeProcessing || franimeQueue.length === 0) return;
  franimeProcessing = true;

  while (franimeQueue.length > 0) {
    const params = franimeQueue[0];
    const job = franimeResolveJob(params);
    if (!job.ok) {
      franimeQueue.shift();
      if (!job.skip) sendFranimeEvent({ phase: 'error', key: params._queueKey || '', error: job.error });
      else sendFranimeEvent({ phase: 'skipped', key: params._queueKey || '', error: job.error });
      continue;
    }
    try {
      await franimeProcessOne(params, job.filename, job.destDir);
    } catch (e) {
      sendFranimeEvent({ phase: 'error', key: job.filename, filename: job.filename, error: e.message });
    }
    franimeQueue.shift();
  }

  franimeProcessing = false;
  const d = await rescanAll(loadData());
  sendFranimeEvent({ phase: 'idle', completed: 1, data: d });
}

async function franimeProcessOne(params, filename, destDir) {
  const { animeTitle, epIdx, lienId, jeton, embedUrl: preResolvedUrl } = params;
  const epNum = epIdx + 1;

  let embedUrl = preResolvedUrl;
  if (!embedUrl && lienId && jeton) {
    const apiUrl = `${ANIMESAMA_BASE}/api/lien.php?j=${encodeURIComponent(jeton)}&l=${encodeURIComponent(lienId)}`;
    const resp = await animeSamaFetch(apiUrl);
    const json = JSON.parse(resp);
    if (json.u) embedUrl = json.u;
    else throw new Error(json.erreur || 'Impossible de résoudre le lien');
  }
  if (!embedUrl) throw new Error('Pas d\'URL de lecteur disponible');
  console.log(`[AnimeSama] Embed URL: ${embedUrl}`);

  const fraSession = getFranimeSession();
  const win = new BrowserWindow({
    width: 800, height: 600,
    title: `Anime-Sama — ${animeTitle} EP${epNum}`,
    autoHideMenuBar: true, skipTaskbar: true,
    opacity: 0, focusable: false,
    webPreferences: {
      session: fraSession,
      nodeIntegration: false, contextIsolation: true,
      sandbox: false, webSecurity: false,
    },
  });
  franimeBrowserWin = win;

  win.webContents.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
  win.webContents.setAudioMuted(true);

  // Block popup windows (ads opening new tabs/windows)
  win.webContents.setWindowOpenHandler(({ url }) => {
    console.log(`[AnimeSama] BLOCKED popup → ${url.substring(0, 150)}`);
    return { action: 'deny' };
  });

  win.webContents.on('did-navigate', (_e2, url) => console.log(`[AnimeSama] NAV → ${url}`));
  win.webContents.on('did-fail-load', (_e2, code, desc, url) => console.log(`[AnimeSama] FAIL-LOAD ${code} ${desc} → ${url}`));
  win.webContents.on('did-finish-load', () => console.log(`[AnimeSama] LOADED → ${win.webContents.getURL()}`));

  let downloading = false;
  const triedUrls = new Set();
  const MIN_VIDEO_BYTES = 2_000_000;
  const hlsCandidates = [];
  const tsSegments = [];
  let hlsTimer = null;
  let jobResolve, jobReject;
  const jobDone = new Promise((res, rej) => { jobResolve = res; jobReject = rej; });

  function headCheck(url) {
    return new Promise((resolve) => {
      const mod = url.startsWith('https') ? require('https') : require('http');
      const req = mod.request(url, { method: 'HEAD', headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': `${ANIMESAMA_BASE}/` }, timeout: 8000 }, (res) => {
        const len = parseInt(res.headers['content-length'], 10) || 0;
        const ct = (res.headers['content-type'] || '').toLowerCase();
        res.destroy();
        resolve({ len, ct, status: res.statusCode, location: res.headers.location });
      });
      req.on('error', () => resolve({ len: 0, ct: '', status: 0 }));
      req.on('timeout', () => { req.destroy(); resolve({ len: 0, ct: '', status: 0 }); });
      req.end();
    });
  }

  function finishWin() {
    try { win.close(); } catch {}
    franimeBrowserWin = null;
  }

  function startDownload(videoUrl) {
    if (downloading) return;
    downloading = true;
    sendFranimeEvent({ phase: 'downloading', key: filename, filename, received: 0, total: 0 });
    const ext = /\.webm/i.test(videoUrl) ? '.webm' : '.mp4';
    const target = path.join(destDir, filename + ext);
    fs.mkdirSync(destDir, { recursive: true });
    console.log(`[AnimeSama] >>> DOWNLOADING ${videoUrl.substring(0, 100)} → ${target}`);

    franimeDownloadFile(videoUrl, target, filename)
      .then(() => {
        console.log(`[AnimeSama] DONE → ${target}`);
        sendFranimeEvent({ phase: 'done', key: filename, filename });
        finishWin();
        jobResolve();
      })
      .catch((e) => {
        console.log(`[AnimeSama] FAIL: ${e.message}`);
        downloading = false;
        sendFranimeEvent({ phase: 'retry', key: filename, error: e.message });
      });
  }

  function fetchSegmentViaSession(segUrl) {
    const { net } = require('electron');
    return new Promise((resolve, reject) => {
      const request = net.request({ url: segUrl, session: fraSession, useSessionCookies: true });
      request.setHeader('Referer', 'https://uqload.vc/');
      request.setHeader('Origin', 'https://uqload.vc');
      request.setHeader('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');

      request.on('response', (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const data = Buffer.concat(chunks);
          resolve({ status: response.statusCode, data });
        });
        response.on('error', reject);
      });
      request.on('error', reject);
      request.end();
    });
  }

  function startSegmentPatternDownload(firstSegUrl) {
    if (downloading) return;
    downloading = true;
    sendFranimeEvent({ phase: 'downloading', key: filename, filename, received: 0, total: 0 });
    const target = path.join(destDir, filename + '.mp4');
    fs.mkdirSync(destDir, { recursive: true });

    const parsed = new URL(firstSegUrl);
    const pathPart = parsed.pathname;
    const segMatch = pathPart.match(/(.*\/seg-)(\d+)(-[^/]+\.ts)$/i);
    if (!segMatch) {
      console.log(`[AnimeSama] Cannot extract segment pattern from: ${firstSegUrl}`);
      downloading = false;
      sendFranimeEvent({ phase: 'retry', key: filename, error: 'Cannot extract segment pattern' });
      return;
    }
    const basePath = segMatch[1];
    const suffix = segMatch[3];
    const baseUrl = `${parsed.protocol}//${parsed.host}${basePath}`;
    const queryStr = parsed.search || '';
    console.log(`[AnimeSama] >>> SEGMENT PATTERN: ${baseUrl}{N}${suffix}${queryStr ? '?...' : ''}`);
    console.log(`[AnimeSama] >>> TARGET: ${target}`);

    (async () => {
      const partPath = target + '.part.ts';
      const ws = fs.createWriteStream(partPath);
      let totalBytes = 0;
      let segNum = 1;
      const MAX_SEGMENTS = 2000;

      while (segNum <= MAX_SEGMENTS) {
        const segUrl = `${baseUrl}${segNum}${suffix}${queryStr}`;
        try {
          const result = await fetchSegmentViaSession(segUrl);
          if (result.status !== 200) {
            console.log(`[AnimeSama] SEG: segment ${segNum} → HTTP ${result.status} — end of stream`);
            break;
          }
          if (!result.data || result.data.length === 0) {
            console.log(`[AnimeSama] SEG: segment ${segNum} → empty — end of stream`);
            break;
          }
          if (result.data.length < 1024 && result.data[0] === 0x3C) {
            console.log(`[AnimeSama] SEG: segment ${segNum} → HTML error (${result.data.length} bytes) — end of stream`);
            break;
          }
          ws.write(result.data);
          totalBytes += result.data.length;
          sendFranimeEvent({ phase: 'progress', key: filename, received: segNum, total: 0, totalBytes });
          if (segNum % 20 === 0) console.log(`[AnimeSama] SEG: ${segNum} segments (${Math.round(totalBytes / 1048576)} MB)`);
          if (segNum === 1) console.log(`[AnimeSama] SEG: first segment OK — ${result.data.length} bytes`);
        } catch (e) {
          console.log(`[AnimeSama] SEG: segment ${segNum} error: ${e.message} — end of stream`);
          break;
        }
        segNum++;
      }

      await new Promise((r) => ws.end(r));
      const downloaded = segNum - 1;
      console.log(`[AnimeSama] SEG: ${downloaded} segments downloaded (${Math.round(totalBytes / 1048576)} MB)`);

      if (totalBytes < 500000) {
        try { fs.unlinkSync(partPath); } catch {}
        throw new Error(`Too small (${totalBytes} bytes) — download failed`);
      }

      fs.renameSync(partPath, target);
    })()
    .then(() => {
      console.log(`[AnimeSama] DONE → ${path.join(destDir, filename + '.mp4')}`);
      sendFranimeEvent({ phase: 'done', key: filename, filename });
      finishWin();
      jobResolve();
    })
    .catch((e) => {
      console.log(`[AnimeSama] FAIL: ${e.message}`);
      downloading = false;
      sendFranimeEvent({ phase: 'retry', key: filename, error: e.message });
    });
  }

  async function tryCapture(videoUrl, resourceType) {
    if (triedUrls.has(videoUrl)) return;
    triedUrls.add(videoUrl);

    const host = (() => { try { return new URL(videoUrl).hostname; } catch { return '?'; } })();
    const knownHost = isKnownVideoHost(videoUrl);
    const isHls = /\.m3u8(\?|$)/i.test(videoUrl) || /\/hls\//i.test(videoUrl);

    // Collect HLS m3u8 and .ts segments from known hosts (accumulate even during download)
    const isTsSegment = knownHost && /seg-\d+[^/]*\.ts(\?|$)/i.test(videoUrl);
    if (knownHost && (isHls || isTsSegment)) {
      if (isTsSegment) {
        tsSegments.push(videoUrl);
        console.log(`[AnimeSama] ★ TS segment #${tsSegments.length} | ${host} | ${videoUrl.substring(0, 150)}`);
      } else {
        hlsCandidates.push(videoUrl);
        console.log(`[AnimeSama] ★ HLS candidate #${hlsCandidates.length} | ${host} | ${videoUrl.substring(0, 150)}`);
      }
      if (hlsTimer) clearTimeout(hlsTimer);
      hlsTimer = setTimeout(() => {
        if (downloading) return;
        if (tsSegments.length > 0) {
          // We have real .ts segments — download by pattern (much more reliable)
          console.log(`[AnimeSama] HLS: ${tsSegments.length} .ts segments seen — using pattern download`);
          startSegmentPatternDownload(tsSegments[0]);
        } else if (hlsCandidates.length > 0) {
          const best = hlsCandidates.find((u) => /index-v\d/i.test(u))
            || hlsCandidates.find((u) => !/master\.m3u8/i.test(u) && !/\.urlset\//i.test(u))
            || hlsCandidates[hlsCandidates.length - 1];
          console.log(`[AnimeSama] HLS: picked best m3u8 from ${hlsCandidates.length} candidates → ${best.substring(0, 150)}`);
          startDownload(best);
        }
      }, 4000);
      return;
    }

    if (downloading) return;

    console.log(`[AnimeSama] ${knownHost ? '★' : '·'} ${resourceType} | ${host} | ${videoUrl.substring(0, 120)}`);

    if (knownHost) {
      if (ANIMESAMA_IGNORE_EXT.test(videoUrl)) {
        console.log('[AnimeSama]   SKIP (non-video extension from known host)');
        return;
      }
      if (/\/e\/|\/embed\/|\/player|\/v\/|\/d\/|\/f\//i.test(videoUrl)) {
        console.log('[AnimeSama]   SKIP (embed page, not video file)');
        return;
      }
      const head = await headCheck(videoUrl);
      if (downloading) return;
      console.log(`[AnimeSama]   HEAD → ${head.status} | ${Math.round(head.len / 1024)} KB | ${head.ct || 'no-ct'}`);
      if (head.status === 0) { console.log('[AnimeSama]   SKIP (connection error)'); return; }
      if (head.status >= 300 && head.status < 400 && head.location) {
        return tryCapture(head.location, 'redirect');
      }
      if (head.ct.includes('text/html')) { console.log('[AnimeSama]   SKIP (html)'); return; }
      if (head.ct.includes('text/css') || head.ct.includes('javascript')) { console.log('[AnimeSama]   SKIP (css/js content-type)'); return; }
      if (head.len > 0 && head.len < MIN_VIDEO_BYTES) { console.log('[AnimeSama]   SKIP (too small for known host)'); return; }
      startDownload(videoUrl);
      return;
    }

    if (resourceType !== 'media') return;

    if (isHls) {
      console.log('[AnimeSama]   HLS from unknown host → checking…');
      if (!downloading) startDownload(videoUrl);
      return;
    }

    const head = await headCheck(videoUrl);
    if (downloading) return;
    console.log(`[AnimeSama]   HEAD → ${head.status} | ${Math.round(head.len / 1024)} KB | ${head.ct || 'no-ct'}`);
    if (head.status === 0) { console.log('[AnimeSama]   SKIP (connection error)'); return; }
    if (head.status >= 300 && head.status < 400 && head.location) {
      return tryCapture(head.location, 'redirect');
    }
    if (head.ct.includes('text/html')) { console.log('[AnimeSama]   SKIP (html)'); return; }
    if (head.len > 0 && head.len < MIN_VIDEO_BYTES) { console.log(`[AnimeSama]   SKIP (${Math.round(head.len/1024)} KB < 2 MB = pub)`); return; }
    if (head.len === 0) { console.log('[AnimeSama]   SKIP (unknown size from unknown host)'); return; }
    startDownload(videoUrl);
  }

  fraSession.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, cb) => {
    if (details.resourceType === 'mainFrame') return cb({});

    // Ad blocker: block known ad/tracking domains and URL patterns
    if (isAdUrl(details.url)) {
      console.log(`[AnimeSama] AD-BLOCK → ${details.url.substring(0, 100)}`);
      return cb({ cancel: true });
    }

    // Let HLS/TS URLs from known hosts through even during download (for candidate collection)
    const knownHost = isKnownVideoHost(details.url);
    const isHlsOrTs = /\.m3u8(\?|$)|\/hls\/|seg-\d+[^/]*\.ts(\?|$)/i.test(details.url);
    if (downloading && !(knownHost && isHlsOrTs)) return cb({});

    // Log API calls to understand SPA behavior
    if (details.url.includes('/api/')) {
      console.log(`[AnimeSama] API ${details.resourceType} → ${details.url.substring(0, 200)}`);
    }

    const isMedia = details.resourceType === 'media';
    const isVideo = isVideoFileUrl(details.url);

    if (details.resourceType === 'subFrame') {
      console.log(`[AnimeSama] IFRAME → ${details.url.substring(0, 150)}`);
    }

    // For known video hosts: skip non-video resource types and non-video extensions
    if (knownHost && !isMedia && !isVideo) {
      const skipTypes = ['stylesheet', 'script', 'image', 'font', 'ping', 'preflight', 'subFrame'];
      if (skipTypes.includes(details.resourceType)) return cb({});
      if (ANIMESAMA_IGNORE_EXT.test(details.url)) return cb({});
    }

    if (!isMedia && !isVideo && !knownHost) return cb({});

    tryCapture(details.url, details.resourceType);
    cb({});
  });

  win.on('closed', () => {
    franimeBrowserWin = null;
    if (hlsTimer) { clearTimeout(hlsTimer); hlsTimer = null; }
    if (!downloading) {
      fraSession.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (d, cb2) => cb2({}));
      jobReject(new Error('Fenêtre fermée avant téléchargement'));
    }
  });

  console.log(`[AnimeSama] Loading embed: ${embedUrl}`);
  sendFranimeEvent({ phase: 'browser', key: filename, filename });

  win.webContents.on('did-finish-load', () => {
    // Inject ad-removal CSS + JS to strip overlays, fake buttons, and ad containers
    if (!win.isDestroyed()) {
      win.webContents.insertCSS(`
        [class*="ad-"], [class*="ads-"], [id*="ad-"], [id*="ads-"],
        [class*="popup"], [class*="overlay"]:not(video):not([class*="player"]),
        [class*="banner"], [class*="sponsor"],
        iframe[src*="ad"], iframe[src*="pop"], iframe[src*="banner"],
        div[onclick]:not([class*="play"]):not([class*="player"]),
        a[target="_blank"][href*="?"] { display: none !important; pointer-events: none !important; }
      `).catch(() => {});
      win.webContents.executeJavaScript(`
        (function() {
          // Remove onclick handlers on body/document that open ad tabs
          document.body.removeAttribute('onclick');
          // Kill ad-opening event listeners via overlay div
          var cover = document.createElement('style');
          cover.textContent = '[class*="popunder"], [class*="preroll"], [class*="adblock"] { display:none!important; }';
          document.head.appendChild(cover);
          // Remove elements that look like ad overlays
          document.querySelectorAll('div[onclick], a[onclick]').forEach(function(el) {
            var r = el.getBoundingClientRect();
            if (r.width > 300 && r.height > 200 && !el.querySelector('video')) el.remove();
          });
        })()
      `).catch(() => {});
    }

    setTimeout(async () => {
      if (win.isDestroyed() || downloading) return;
      try {
        await win.webContents.executeJavaScript(`
          (function() {
            var btn = document.querySelector('.jw-icon-display, .vjs-big-play-button, .play-button, [aria-label="Play"], button.play, .plyr__control--overlaid, #play-btn');
            if (btn) { btn.click(); return 'clicked play button'; }
            var vid = document.querySelector('video');
            if (vid) { vid.play().catch(function(){}); return 'called video.play()'; }
            var el = document.elementFromPoint(window.innerWidth/2, window.innerHeight/2);
            if (el) { el.click(); return 'clicked center'; }
            return 'no play target found';
          })()
        `).then((r) => console.log(`[AnimeSama] Auto-play: ${r}`));
      } catch (e) { console.log(`[AnimeSama] Auto-play error: ${e.message}`); }
    }, 2000);
    setTimeout(async () => {
      if (win.isDestroyed() || downloading) return;
      try {
        await win.webContents.executeJavaScript(`
          (function() {
            var vid = document.querySelector('video');
            if (vid && vid.paused) { vid.play().catch(function(){}); return 'retried video.play()'; }
            return 'video already playing or not found';
          })()
        `).then((r) => console.log(`[AnimeSama] Auto-play retry: ${r}`));
      } catch (e) {}
    }, 5000);
  });

  win.webContents.on('did-frame-finish-load', (_e3, isMain) => {
    if (isMain) return;
    setTimeout(async () => {
      if (win.isDestroyed() || downloading) return;
      try {
        for (const frame of win.webContents.mainFrame.frames) {
          await frame.executeJavaScript(`
            (function() {
              var vid = document.querySelector('video');
              if (vid && vid.paused) { vid.play().catch(function(){}); return 'frame: played video'; }
              return 'frame: no paused video';
            })()
          `).then((r) => console.log(`[AnimeSama] Frame auto-play: ${r}`));
        }
      } catch (e) {}
    }, 3000);
  });

  // Timeout de sécurité : si rien ne se passe après 90s, on abandonne cet épisode
  const safetyTimeout = setTimeout(() => {
    if (win.isDestroyed() || downloading) return;
    console.log('[AnimeSama] TIMEOUT: 90s sans téléchargement, abandon');
    sendFranimeEvent({ phase: 'error', key: filename, filename, error: 'Timeout — lecteur non chargé' });
    finishWin();
    jobReject(new Error('Timeout: lecteur non chargé après 90s'));
  }, 90000);
  const origFinish = finishWin;
  finishWin = () => { clearTimeout(safetyTimeout); origFinish(); };

  win.loadURL(embedUrl);
  return jobDone;
}

ipcMain.handle('franime-start-download', async (_e, params) => {
  const job = franimeResolveJob(params);
  if (!job.ok && job.skip) return { ok: false, error: job.error };
  if (!job.ok) return { ok: false, error: job.error };

  params._queueKey = job.filename;
  franimeQueue.push(params);
  sendFranimeEvent({ phase: 'queued', key: job.filename, filename: job.filename, queueSize: franimeQueue.length });
  franimeProcessQueue();
  return { ok: true, key: job.filename, queued: true };
});

ipcMain.handle('franime-cancel-downloads', () => {
  franimeQueue.length = 0;
  if (franimeBrowserWin && !franimeBrowserWin.isDestroyed()) franimeBrowserWin.close();
  franimeBrowserWin = null;
  franimeProcessing = false;
  sendFranimeEvent({ phase: 'idle' });
  return true;
});

// ---------- 2.3.0 : sous-titres, calendrier, salon (voir main-extras.js) ----------
require('./main-extras')({ app, ipcMain, loadData, findFfmpeg, getWindow: () => mainWindow });
