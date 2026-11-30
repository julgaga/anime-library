// Local HTTP server exposing the notebook ("Mon carnet") to a phone on the
// same Wi-Fi. Deliberately limited: no video, no filesystem browsing, and
// every request must carry the PIN shown in the desktop settings.

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const MOBILE_DIR = path.join(__dirname, 'src', 'mobile');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const MAX_ATTEMPTS = 8;
const LOCKOUT_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;

let server = null;
let deps = null;
let activePort = null;
const failures = new Map();

function generatePin() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

// Tailscale hands out addresses in the CGNAT range, which is worth labelling
// separately: that's the one that keeps working away from home.
function addressKind(address) {
  const [a, b] = String(address).split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127 ? 'tailscale' : 'lan';
}

// Every IPv4 address a phone could reach the PC on.
function lanAddresses() {
  const found = [];
  const interfaces = os.networkInterfaces();
  Object.values(interfaces).forEach((list) => {
    (list || []).forEach((iface) => {
      if (iface.family === 'IPv4' && !iface.internal) {
        found.push({ address: iface.address, kind: addressKind(iface.address) });
      }
    });
  });
  // Tailscale first — it's the one you need when you're not at home.
  return found.sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'tailscale' ? -1 : 1));
}

function clientKey(req) {
  return req.socket.remoteAddress || 'unknown';
}

// Node hands back IPv4-mapped IPv6 ("::ffff:192.168.1.5") on a dual-stack
// socket, and link-local addresses can carry a zone suffix ("fe80::1%eth0").
function normaliseAddress(address) {
  if (!address) return '';
  const value = String(address).trim().toLowerCase().split('%')[0];
  const mapped = value.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  return mapped ? mapped[1] : value;
}

// Belt and braces: even if a port forward were ever set up by accident, a
// request arriving from a public address is refused before anything is served.
function isPrivateAddress(address) {
  const host = normaliseAddress(address);
  if (!host) return false;

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split('.').map(Number);
    if (parts.some((n) => Number.isNaN(n) || n > 255)) return false;
    const [a, b] = parts;
    if (a === 10) return true;                    // 10.0.0.0/8
    if (a === 127) return true;                   // loopback
    if (a === 192 && b === 168) return true;      // 192.168.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 169 && b === 254) return true;      // link-local
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 — Tailscale / WireGuard
    return false;
  }

  if (host === '::1') return true;                // IPv6 loopback
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;   // fc00::/7 unique local
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true;   // fe80::/10 link-local
  return false;
}

function isLockedOut(key) {
  const record = failures.get(key);
  if (!record) return false;
  if (Date.now() > record.until) {
    failures.delete(key);
    return false;
  }
  return record.count >= MAX_ATTEMPTS;
}

function noteFailure(key) {
  const record = failures.get(key) || { count: 0, until: 0 };
  record.count += 1;
  record.until = Date.now() + LOCKOUT_MS;
  failures.set(key, record);
}

// Constant-time comparison so the PIN can't be guessed by timing the response.
function pinMatches(supplied, expected) {
  if (typeof supplied !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Corps de requête trop volumineux'));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('JSON invalide'));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(res, requestPath) {
  const relative = requestPath === '/' ? 'index.html' : requestPath.replace(/^\/+/, '');
  const target = path.join(MOBILE_DIR, relative);
  // Never let a crafted path escape the mobile folder.
  if (!target.startsWith(MOBILE_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const data = await fsp.readFile(target);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch (e) {
    res.writeHead(404).end('Not found');
  }
}

// Images are served by entry id only, so the PIN never unlocks arbitrary paths.
async function serveEntryImage(res, entryId) {
  const data = deps.loadData();
  const entry = (data.notebook || []).find((e) => e.id === entryId);
  if (!entry || !entry.image) {
    res.writeHead(404).end('Not found');
    return;
  }
  try {
    const bytes = await fsp.readFile(entry.image);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(entry.image).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'private, max-age=300',
    });
    res.end(bytes);
  } catch (e) {
    res.writeHead(404).end('Not found');
  }
}

function publicEntry(entry) {
  return {
    id: entry.id,
    profileId: entry.profileId || null,
    title: entry.title,
    watched: !!entry.watched,
    createdAt: entry.createdAt || 0,
    hasImage: !!entry.image,
    meta: entry.meta
      ? {
        averageScore: entry.meta.averageScore || null,
        seasonYear: entry.meta.seasonYear || null,
        format: entry.meta.format || null,
        totalEpisodes: entry.meta.totalEpisodes || null,
        genres: (entry.meta.genres || []).slice(0, 3),
      }
      : null,
  };
}

function notebookPayload(data) {
  return {
    entries: (data.notebook || []).map(publicEntry),
    profiles: (data.profiles || []).map((p) => ({ id: p.id, name: p.name, color: p.color })),
    activeProfileId: data.settings ? data.settings.activeProfileId : null,
  };
}

// Falls back to the desktop's current profile when the phone sends nothing.
function resolveProfileId(data, requested) {
  const known = (data.profiles || []).map((p) => p.id);
  if (requested && known.includes(requested)) return requested;
  const active = data.settings && data.settings.activeProfileId;
  if (active && known.includes(active)) return active;
  return known[0] || null;
}

function commit(data) {
  deps.saveData(data);
  if (deps.onChange) deps.onChange(data.notebook || []);
  return notebookPayload(data);
}

function newEntry(title, profileId) {
  return {
    id: 'nb_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'),
    profileId: profileId || null,
    title: title || 'Nouvel anime',
    image: null,
    watched: false,
    createdAt: Date.now(),
    meta: null,
  };
}

async function attachCandidate(entry, candidate) {
  const coverPath = await deps.downloadCover(candidate.coverUrl, deps.coverKey(candidate));
  entry.meta = {
    aniId: candidate.aniId || null,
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
  if (candidate.title) entry.title = candidate.title;
  if (coverPath) entry.image = coverPath;
}

async function handleApi(req, res, url) {
  const route = url.pathname.replace(/^\/api/, '') || '/';
  const method = req.method;

  if (route === '/auth' && method === 'POST') {
    return sendJson(res, 200, { ok: true });
  }

  if (route === '/notebook' && method === 'GET') {
    return sendJson(res, 200, notebookPayload(deps.loadData()));
  }

  if (route === '/notebook' && method === 'POST') {
    const body = await readBody(req);
    const data = deps.loadData();
    const entry = newEntry(
      String(body.title || '').trim().slice(0, 120),
      resolveProfileId(data, body.profileId)
    );
    data.notebook.unshift(entry);
    return sendJson(res, 200, commit(data));
  }

  // Search then add in one gesture — the main reason this exists.
  if (route === '/notebook/anilist' && method === 'POST') {
    const body = await readBody(req);
    // Un candidat venu de Kitsu n'a pas forcément d'id AniList : le titre suffit.
    if (!body.candidate || !body.candidate.title) {
      return sendJson(res, 400, { error: 'Candidat manquant' });
    }
    const data = deps.loadData();
    const entry = newEntry(body.candidate.title, resolveProfileId(data, body.profileId));
    await attachCandidate(entry, body.candidate);
    data.notebook.unshift(entry);
    return sendJson(res, 200, commit(data));
  }

  const entryMatch = route.match(/^\/notebook\/([^/]+)(\/anilist)?$/);
  if (entryMatch) {
    const entryId = decodeURIComponent(entryMatch[1]);
    const data = deps.loadData();
    const entry = (data.notebook || []).find((e) => e.id === entryId);
    if (!entry) return sendJson(res, 404, { error: 'Entrée introuvable' });

    if (entryMatch[2] && method === 'POST') {
      const body = await readBody(req);
      if (!body.candidate) return sendJson(res, 400, { error: 'Candidat manquant' });
      await attachCandidate(entry, body.candidate);
      return sendJson(res, 200, commit(data));
    }
    if (method === 'PATCH') {
      const body = await readBody(req);
      if (typeof body.watched === 'boolean') entry.watched = body.watched;
      if (typeof body.title === 'string') entry.title = body.title.trim().slice(0, 120) || 'Sans titre';
      return sendJson(res, 200, commit(data));
    }
    if (method === 'DELETE') {
      data.notebook = data.notebook.filter((e) => e.id !== entryId);
      return sendJson(res, 200, commit(data));
    }
  }

  if (route === '/search' && method === 'GET') {
    const query = (url.searchParams.get('q') || '').trim();
    if (!query) return sendJson(res, 200, { results: [] });
    // Même chaîne que sur le bureau : AniList d'abord, Kitsu en secours.
    const outcome = await deps.searchMetadata(query);
    if (!outcome.ok) return sendJson(res, 502, { error: outcome.error });
    return sendJson(res, 200, { results: outcome.results, source: outcome.source, notice: outcome.notice || null });
  }

  if (route === '/image' && method === 'GET') {
    return serveEntryImage(res, url.searchParams.get('id') || '');
  }

  return sendJson(res, 404, { error: 'Route inconnue' });
}

async function handleRequest(req, res) {
  if (!isPrivateAddress(req.socket.remoteAddress)) {
    res.writeHead(403, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end("Shelf n'accepte que les connexions venant du réseau local.");
    return;
  }

  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (e) {
    res.writeHead(400).end('Bad request');
    return;
  }

  if (!url.pathname.startsWith('/api/')) {
    return serveStatic(res, url.pathname);
  }

  const key = clientKey(req);
  if (isLockedOut(key)) {
    return sendJson(res, 429, { error: 'Trop de tentatives. Réessaie dans quelques minutes.' });
  }

  const supplied = req.headers['x-shelf-pin'];
  if (!pinMatches(Array.isArray(supplied) ? supplied[0] : supplied, deps.getPin())) {
    noteFailure(key);
    return sendJson(res, 401, { error: 'Code incorrect' });
  }
  failures.delete(key);

  try {
    await handleApi(req, res, url);
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { error: e.message || 'Erreur interne' });
  }
}

function start(options) {
  deps = options;
  return new Promise((resolve) => {
    if (server) {
      resolve(status());
      return;
    }
    server = http.createServer(handleRequest);
    server.on('error', (err) => {
      server = null;
      activePort = null;
      resolve({ ...status(), error: err.code === 'EADDRINUSE'
        ? `Le port ${options.port} est déjà utilisé.`
        : err.message });
    });
    server.listen(options.port, '0.0.0.0', () => {
      activePort = options.port;
      resolve(status());
    });
  });
}

function stop() {
  return new Promise((resolve) => {
    if (!server) return resolve(status());
    server.close(() => {
      server = null;
      activePort = null;
      resolve(status());
    });
  });
}

function status() {
  return {
    running: !!server,
    port: activePort,
    addresses: lanAddresses(),
  };
}

module.exports = { start, stop, status, generatePin, isPrivateAddress };
