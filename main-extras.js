// Fonctions ajoutées en 2.3.0 : recherche dans les sous-titres, calendrier de
// diffusion (AniList) et visionnage synchronisé entre amis (« salon »).
// Branché par main.js : require('./main-extras')({ ... }).
//
// Rien ici ne touche à library.json : l'index des sous-titres a son propre
// fichier dans userData, qui n'est donc PAS synchronisé par Syncthing
// (seul library.json l'est).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');

module.exports = function extras({ app, ipcMain, loadData, findFfmpeg, getWindow }) {
  const envoyer = (canal, donnees) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) w.webContents.send(canal, donnees);
  };

  /* ================================================================
     1. Recherche dans les sous-titres
     ================================================================ */

  const INDEX_PATH = () => path.join(app.getPath('userData'), 'sous-titres-index.json');
  let index = null; // { [clé]: { mtime, size, cues: [[secondes, texte], …] } }
  let indexation = null; // promesse en cours

  function chargerIndex() {
    if (index) return index;
    try { index = JSON.parse(fs.readFileSync(INDEX_PATH(), 'utf-8')); } catch { index = {}; }
    return index;
  }

  let ecritureEnAttente = null;
  function enregistrerIndex() {
    clearTimeout(ecritureEnAttente);
    ecritureEnAttente = setTimeout(() => {
      const tmp = INDEX_PATH() + '.tmp';
      fs.writeFile(tmp, JSON.stringify(index), (e) => { if (!e) fs.rename(tmp, INDEX_PATH(), () => {}); });
    }, 1500);
  }

  // « 01:02:03,456 », « 02:03.456 » ou « 0:02:03.45 » (ASS) → secondes.
  function enSecondes(tc) {
    const m = String(tc).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d+))?$/);
    if (!m) return null;
    const frac = m[4] ? Number('0.' + m[4]) : 0;
    return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]) + frac;
  }

  const nettoyer = (t) => t.replace(/<[^>]+>/g, '').replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, ' ')
    .replace(/\\h/g, ' ').replace(/\s+/g, ' ').trim();

  function analyserSrtVtt(texte) {
    const cues = [];
    const blocs = texte.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split(/\n\s*\n/);
    for (const bloc of blocs) {
      const lignes = bloc.split('\n');
      const i = lignes.findIndex((l) => l.includes('-->'));
      if (i === -1) continue;
      const debut = enSecondes(lignes[i].split('-->')[0]);
      const t = nettoyer(lignes.slice(i + 1).join(' '));
      if (debut != null && t) cues.push([Math.round(debut * 10) / 10, t]);
    }
    return cues;
  }

  function analyserAss(texte) {
    const cues = [];
    for (const ligne of texte.replace(/\r\n?/g, '\n').split('\n')) {
      if (!ligne.startsWith('Dialogue:')) continue;
      const champs = ligne.slice(9).split(',');
      if (champs.length < 10) continue;
      const debut = enSecondes(champs[1]);
      const t = nettoyer(champs.slice(9).join(','));
      // Les lignes de karaoké/effets (styles « OP », « ED », « Sign ») gênent la recherche.
      if (/^(op|ed|kara|sign)/i.test(champs[3] || '')) continue;
      if (debut != null && t) cues.push([Math.round(debut * 10) / 10, t]);
    }
    return cues;
  }

  async function lireFichierSousTitres(fichier) {
    const ext = path.extname(fichier).toLowerCase();
    const brut = await fsp.readFile(fichier, 'utf-8');
    if (ext === '.ass' || ext === '.ssa') return analyserAss(brut);
    if (ext === '.srt' || ext === '.vtt') return analyserSrtVtt(brut);
    return [];
  }

  // Sous-titres intégrés à la vidéo (mkv surtout) : ffmpeg liste les pistes,
  // on prend la première piste texte en français, sinon la première piste texte.
  function executer(fichier, args, delai) {
    return new Promise((ok) => {
      execFile(fichier, args, { maxBuffer: 64 * 1024 * 1024, timeout: delai, windowsHide: true },
        (err, stdout, stderr) => ok({ err, stdout: stdout || '', stderr: stderr || '' }));
    });
  }

  async function sousTitresIntegres(video) {
    const ffmpeg = findFfmpeg();
    if (!ffmpeg) return [];
    const sonde = await executer(ffmpeg, ['-hide_banner', '-i', video], 30000);
    const pistes = [];
    let n = 0;
    for (const l of sonde.stderr.split('\n')) {
      const m = l.match(/Stream #0:(\d+)(?:\[\w+\])?(?:\((\w+)\))?: Subtitle: (\w+)/);
      if (!m) continue;
      pistes.push({ idx: Number(m[1]), langue: m[2] || '', codec: m[3], n: n++ });
    }
    const texte = pistes.filter((p) => /ass|ssa|subrip|srt|mov_text|webvtt|text/.test(p.codec));
    if (!texte.length) return [];
    const choisie = texte.find((p) => /^(fr|fre|fra)$/i.test(p.langue)) || texte[0];
    const r = await executer(ffmpeg, ['-v', 'error', '-i', video, '-map', `0:${choisie.idx}`, '-f', 'srt', 'pipe:1'], 180000);
    return r.err ? [] : analyserSrtVtt(r.stdout);
  }

  // Toutes les sources de sous-titres d'un épisode : fichiers à côté, puis la vidéo elle-même.
  function sourcesEpisode(ep) {
    // Le fichier français d'abord (« .fr.ass », « VF », « french »…) : c'est lui qu'on cherche.
    const francais = (f) => (/[._\- [](fr|fre|fra|french|vf|vostfr)[._\- \]]/i.test(path.basename(f)) ? 0 : 1);
    const s = (ep.subtitles || []).filter((f) => /\.(srt|vtt|ass|ssa)$/i.test(f))
      .sort((a, b) => francais(a) - francais(b))
      .map((f) => ({ cle: f, fichier: f, integre: false }));
    if (/\.(mkv|mp4|m4v|webm)$/i.test(ep.path)) s.push({ cle: ep.path + '#integre', fichier: ep.path, integre: true });
    return s;
  }

  async function indexerSource(src) {
    const idx = chargerIndex();
    let st;
    try { st = await fsp.stat(src.fichier); } catch { delete idx[src.cle]; return false; }
    const deja = idx[src.cle];
    if (deja && deja.mtime === st.mtimeMs && deja.size === st.size) return false;
    let cues = [];
    try { cues = src.integre ? await sousTitresIntegres(src.fichier) : await lireFichierSousTitres(src.fichier); } catch { cues = []; }
    idx[src.cle] = { mtime: st.mtimeMs, size: st.size, cues };
    return true;
  }

  function tousLesEpisodes() {
    const data = loadData();
    const liste = [];
    for (const show of Object.values(data.shows || {})) {
      for (const ep of show.episodes || []) liste.push({ show, ep });
    }
    return liste;
  }

  // integres=false : seulement les fichiers de sous-titres (rapide, fait à chaque recherche).
  async function indexer(integres) {
    if (indexation) return indexation;
    indexation = (async () => {
      const sources = [];
      for (const { ep } of tousLesEpisodes()) {
        for (const s of sourcesEpisode(ep)) if (integres || !s.integre) sources.push(s);
      }
      let fait = 0;
      let change = false;
      for (const s of sources) {
        if (await indexerSource(s)) change = true;
        fait++;
        if (integres && (fait % 3 === 0 || fait === sources.length)) envoyer('subs-progress', { fait, total: sources.length });
      }
      if (change) enregistrerIndex();
      return { total: sources.length };
    })();
    try { return await indexation; } finally { indexation = null; }
  }

  const sansAccents = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  ipcMain.handle('subs-index', async () => {
    await indexer(true);
    const idx = chargerIndex();
    const liste = tousLesEpisodes();
    const couverts = liste.filter(({ ep }) => sourcesEpisode(ep).some((src) => idx[src.cle] && idx[src.cle].cues.length)).length;
    return { ok: true, couverts, total: liste.length };
  });

  ipcMain.handle('subs-search', async (event, requete) => {
    const q = sansAccents(String(requete || '').trim());
    if (q.length < 2) return { resultats: [], couverts: 0, total: 0 };
    await indexer(false);
    const idx = chargerIndex();
    const resultats = [];
    let couverts = 0;
    let total = 0;
    for (const { show, ep } of tousLesEpisodes()) {
      total++;
      const sources = sourcesEpisode(ep).map((s) => idx[s.cle]).filter((x) => x && x.cues.length);
      if (sources.length) couverts++;
      // Une seule source par épisode : la première qui a des répliques (évite les doublons fr/en).
      const cues = sources.length ? sources[0].cues : [];
      for (let i = 0; i < cues.length && resultats.length < 300; i++) {
        if (!sansAccents(cues[i][1]).includes(q)) continue;
        resultats.push({
          showId: show.id, showTitle: show.title, epPath: ep.path, epName: ep.name,
          season: ep.season, epNum: ep.epNum, t: cues[i][0], texte: cues[i][1],
          avant: i > 0 ? cues[i - 1][1] : '', apres: i + 1 < cues.length ? cues[i + 1][1] : '',
        });
      }
    }
    return { resultats, couverts, total, tronque: resultats.length >= 300 };
  });

  /* ================================================================
     2. Calendrier de diffusion (AniList)
     ================================================================ */

  let cacheCalendrier = null; // { a: horodatage, donnees }

  ipcMain.handle('calendar-fetch', async (event, forcer) => {
    if (!forcer && cacheCalendrier && Date.now() - cacheCalendrier.a < 30 * 60 * 1000) return cacheCalendrier.donnees;
    const data = loadData();
    // Séries de la bibliothèque et fiches du carnet associées à AniList.
    const origines = new Map(); // aniId → [{ type, id, titre }]
    const ajouter = (aniId, o) => {
      if (!Number.isInteger(aniId)) return;
      if (!origines.has(aniId)) origines.set(aniId, []);
      origines.get(aniId).push(o);
    };
    for (const show of Object.values(data.shows || {})) {
      if (show.meta && show.meta.source !== 'kitsu') ajouter(show.meta.aniId, { type: 'serie', id: show.id, titre: show.title });
    }
    for (const e of data.notebook || []) {
      if (e.meta && e.meta.source !== 'kitsu') ajouter(e.meta.aniId, { type: 'carnet', id: e.id, titre: e.title });
    }
    const ids = [...origines.keys()];
    const medias = [];
    const QUERY = `query ($ids: [Int], $page: Int) {
      Page(page: $page, perPage: 50) {
        pageInfo { hasNextPage }
        media(id_in: $ids, type: ANIME) {
          id status episodes siteUrl
          title { romaji english }
          coverImage { medium }
          nextAiringEpisode { airingAt episode }
          airingSchedule(notYetAired: true, perPage: 25) { nodes { airingAt episode } }
        }
      }
    }`;
    for (let page = 1; ids.length && page <= 5; page++) {
      let r;
      try {
        r = await fetch('https://graphql.anilist.co', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: QUERY, variables: { ids, page } }),
        });
      } catch {
        throw new Error('Impossible de joindre AniList : vérifie ta connexion internet.');
      }
      if (!r.ok) throw new Error(`AniList a répondu ${r.status}${r.status === 429 ? ' (trop de requêtes, réessaie dans une minute)' : ''}.`);
      const j = await r.json();
      const p = j.data && j.data.Page;
      if (!p) break;
      medias.push(...p.media);
      if (!p.pageInfo.hasNextPage) break;
    }
    const donnees = {
      maintenant: Date.now(),
      suivies: ids.length,
      series: medias.map((m) => ({
        aniId: m.id,
        titre: m.title.romaji || m.title.english,
        statut: m.status,
        totalEpisodes: m.episodes,
        affiche: m.coverImage && m.coverImage.medium,
        lien: m.siteUrl,
        origines: origines.get(m.id) || [],
        diffusions: ((m.airingSchedule && m.airingSchedule.nodes) || [])
          .map((n) => ({ a: n.airingAt * 1000, episode: n.episode })),
      })),
    };
    cacheCalendrier = { a: Date.now(), donnees };
    return donnees;
  });

  /* ================================================================
     3. Visionnage synchronisé (salon)
     ================================================================
     L'hôte ouvre un petit serveur HTTP (port 8478). Les invités s'y connectent
     par Tailscale ou par le réseau local : flux d'évènements (SSE) pour
     recevoir, POST pour envoyer. Chacun lit SON fichier : on se repère par
     série + saison + numéro d'épisode (et l'identifiant AniList s'il existe),
     jamais par chemin. Seules les adresses privées et Tailscale sont acceptées,
     et il faut le code du salon. */

  const PORT_SALON = 8478;
  let salon = null; // côté hôte : { code, serveur, clients: Map, etat, nom }
  let invite = null; // côté invité : { requete, adresse, code, nom }

  function adressePrivee(ip) {
    const v4 = String(ip || '').replace(/^::ffff:/, '');
    if (v4 === '127.0.0.1' || v4 === '::1') return true;
    const p = v4.split('.').map(Number);
    if (p.length !== 4 || p.some((x) => !Number.isInteger(x))) return false;
    return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)
      || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || (p[0] === 169 && p[1] === 254);
  }

  function mesAdresses() {
    const res = [];
    for (const [nom, liste] of Object.entries(os.networkInterfaces())) {
      for (const a of liste || []) {
        if (a.family !== 'IPv4' || a.internal || !adressePrivee(a.address)) continue;
        res.push({ adresse: a.address, tailscale: a.address.startsWith('100.') || /tailscale/i.test(nom) });
      }
    }
    return res.sort((x, y) => Number(y.tailscale) - Number(x.tailscale));
  }

  const nomPropre = (s) => String(s || '').replace(/[^\p{L}\p{N} _.'-]/gu, '').trim().slice(0, 24) || 'Invité';

  function membres() {
    return [salon.nom, ...[...salon.clients.values()].map((c) => c.nom)];
  }

  function diffuser(evt, sauf) {
    const ligne = `data: ${JSON.stringify(evt)}\n\n`;
    for (const [id, c] of salon.clients) if (id !== sauf) c.res.write(ligne);
    // L'hôte reçoit aussi les actions des invités (et les arrivées/départs).
    if (sauf !== 'hote') envoyer('party-event', evt);
  }

  // Une action (épisode choisi, lecture/pause/position) venue de n'importe qui.
  function appliquerAction(action, de, sauf) {
    if (action.type === 'episode' && action.episode) {
      salon.etat = { episode: action.episode, lecture: false, t: 0, a: Date.now() };
    } else if (action.type === 'etat') {
      salon.etat = { ...(salon.etat || {}), lecture: !!action.lecture, t: Number(action.t) || 0, a: Date.now() };
    } else if (action.type !== 'message') {
      return;
    }
    diffuser({ ...action, de, a: Date.now() }, sauf);
  }

  ipcMain.handle('party-host', async (event, nom) => {
    if (invite) throw new Error('Quitte d’abord le salon que tu as rejoint.');
    if (salon) return { code: salon.code, port: PORT_SALON, adresses: mesAdresses(), membres: membres() };
    const code = String(crypto.randomInt(100000, 1000000));
    const clients = new Map();
    const serveur = http.createServer((req, res) => {
      const ip = req.socket.remoteAddress;
      if (!adressePrivee(ip)) { res.writeHead(403); return res.end(); }
      const url = new URL(req.url, 'http://x');
      if (url.searchParams.get('code') !== salon.code) { res.writeHead(401); return res.end(); }
      if (req.method === 'GET' && url.pathname === '/salon') {
        if (clients.size >= 8) { res.writeHead(429); return res.end(); }
        const id = crypto.randomBytes(6).toString('hex');
        const nomInvite = nomPropre(url.searchParams.get('nom'));
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify({ type: 'bienvenue', id, hote: salon.nom, etat: salon.etat, membres: [...membres(), nomInvite], maintenant: Date.now() })}\n\n`);
        clients.set(id, { res, nom: nomInvite });
        diffuser({ type: 'arrivee', nom: nomInvite, membres: membres() }, id);
        const battement = setInterval(() => res.write(': ping\n\n'), 20000);
        req.on('close', () => {
          clearInterval(battement);
          if (!clients.delete(id) || !salon) return;
          diffuser({ type: 'depart', nom: nomInvite, membres: membres() });
        });
        return undefined;
      }
      if (req.method === 'POST' && url.pathname === '/action') {
        let corps = '';
        req.on('data', (c) => { corps += c; if (corps.length > 8192) req.destroy(); });
        req.on('end', () => {
          try {
            const a = JSON.parse(corps);
            const c = clients.get(String(a.id));
            if (!c) { res.writeHead(403); return res.end(); }
            appliquerAction(a, c.nom, a.id);
            res.writeHead(204); res.end();
          } catch { res.writeHead(400); res.end(); }
          return undefined;
        });
        return undefined;
      }
      res.writeHead(404); return res.end();
    });
    await new Promise((ok, ko) => {
      serveur.once('error', (e) => ko(new Error(e.code === 'EADDRINUSE'
        ? `Le port ${PORT_SALON} est déjà utilisé : un autre Shelf a peut-être déjà un salon ouvert.` : e.message)));
      serveur.listen(PORT_SALON, '0.0.0.0', ok);
    });
    salon = { code, serveur, clients, etat: null, nom: nomPropre(nom) };
    return { code, port: PORT_SALON, adresses: mesAdresses(), membres: membres() };
  });

  ipcMain.handle('party-close', async () => {
    if (salon) {
      for (const c of salon.clients.values()) {
        c.res.write(`data: ${JSON.stringify({ type: 'fin' })}\n\n`);
        c.res.end();
      }
      salon.serveur.close();
      salon = null;
    }
    if (invite) {
      invite.requete.destroy();
      invite = null;
    }
    return true;
  });

  ipcMain.handle('party-join', async (event, adresse, code, nom) => {
    if (salon) throw new Error('Tu as déjà ouvert un salon : ferme-le pour en rejoindre un autre.');
    if (invite) invite.requete.destroy();
    let hote = String(adresse || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!hote) throw new Error('Indique l’adresse de ton ami (son adresse Tailscale, par ex. 100.x.y.z).');
    if (!/:\d+$/.test(hote)) hote += `:${PORT_SALON}`;
    const [h, p] = [hote.replace(/:\d+$/, ''), Number(hote.match(/:(\d+)$/)[1])];
    code = String(code || '').replace(/\D/g, '');
    return new Promise((ok, ko) => {
      const req = http.get({ host: h, port: p, path: `/salon?code=${code}&nom=${encodeURIComponent(nomPropre(nom))}`, timeout: 8000 }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return ko(new Error(res.statusCode === 401 ? 'Code du salon incorrect.' : res.statusCode === 403
            ? 'Connexion refusée : passez par Tailscale ou le même réseau.' : `Le salon a répondu ${res.statusCode}.`));
        }
        req.setTimeout(0);
        invite = { requete: req, hote: h, port: p, code, id: null };
        let tampon = '';
        res.setEncoding('utf8');
        res.on('data', (morceau) => {
          tampon += morceau;
          let i;
          while ((i = tampon.indexOf('\n\n')) !== -1) {
            const bloc = tampon.slice(0, i);
            tampon = tampon.slice(i + 2);
            const ligne = bloc.split('\n').find((l) => l.startsWith('data: '));
            if (!ligne) continue;
            let evt;
            try { evt = JSON.parse(ligne.slice(6)); } catch { continue; }
            if (evt.type === 'bienvenue') { invite.id = evt.id; ok(evt); }
            envoyer('party-event', evt);
          }
        });
        res.on('end', () => {
          if (invite && invite.requete === req) { invite = null; envoyer('party-event', { type: 'fin' }); }
        });
        return undefined;
      });
      req.on('timeout', () => req.destroy(new Error('Pas de réponse : vérifie l’adresse et que ton ami a bien ouvert le salon.')));
      req.on('error', (e) => {
        if (invite && invite.requete === req) { invite = null; envoyer('party-event', { type: 'fin' }); }
        ko(new Error(e.code === 'ECONNREFUSED' ? 'Aucun salon ouvert à cette adresse.' : e.message));
      });
    });
  });

  // Une action locale (je lance un épisode, je mets en pause, je déplace la lecture…).
  ipcMain.handle('party-action', async (event, action) => {
    if (salon) {
      appliquerAction(action, salon.nom, 'hote');
      return true;
    }
    if (invite && invite.id) {
      const corps = JSON.stringify({ ...action, id: invite.id });
      await new Promise((ok) => {
        const req = http.request({ host: invite.hote, port: invite.port, path: `/action?code=${invite.code}`, method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(corps) }, timeout: 5000 }, (res) => { res.resume(); ok(); });
        req.on('error', ok);
        req.on('timeout', () => { req.destroy(); ok(); });
        req.end(corps);
      });
      return true;
    }
    return false;
  });

  app.on('before-quit', () => { if (salon) salon.serveur.close(); if (invite) invite.requete.destroy(); });
};
