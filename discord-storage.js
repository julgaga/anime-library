// Stockage déporté sur un forum Discord : un post par série, une pièce jointe
// par épisode. Ce module ne parle qu'à l'API REST de Discord, avec le token
// d'un bot — jamais avec un compte utilisateur, ce que Discord interdit et
// sanctionne. Il ne sait rien de la bibliothèque locale : c'est main.js qui
// décide où ranger ce qu'on télécharge.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const API_BASE = 'https://discord.com/api/v10';
// Discord exige ce format d'User-Agent pour les bots ; sans lui, Cloudflare
// peut rejeter la requête.
const USER_AGENT = 'DiscordBot (https://github.com/shelf-local/shelf, 1.0)';
const FORUM_TYPES = new Set([15, 16]); // GUILD_FORUM, GUILD_MEDIA
const MESSAGE_TYPES = new Set([0, 19]); // DEFAULT, REPLY : les autres sont des messages système
const VIDEO_EXT = new Set(['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm', '.m4v', '.ts']);
// Les pièces jointes ne sont servies que par ces hôtes : refuser le reste évite
// d'écrire sur le disque un fichier venu d'ailleurs.
const CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

class DiscordStorageError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function extensionOf(name) {
  const i = String(name).lastIndexOf('.');
  return i < 0 ? '' : String(name).slice(i).toLowerCase();
}

function isVideo(attachment) {
  return VIDEO_EXT.has(extensionOf(attachment.filename || ''))
    || String(attachment.content_type || '').startsWith('video/');
}

// Toutes les pièces jointes d'un message, y compris celles d'un message
// transféré (bouton « Transférer » de Discord) : l'API ne les met pas dans
// `attachments` mais dans une copie du message d'origine, `message_snapshots`.
function allAttachments(message) {
  if (!message) return [];
  const found = [...(message.attachments || [])];
  for (const snapshot of message.message_snapshots || []) {
    found.push(...((snapshot.message && snapshot.message.attachments) || []));
  }
  return found;
}

function videoAttachments(message) {
  return allAttachments(message).filter(isVideo).map((a) => ({
    messageId: message.id,
    attachmentId: a.id,
    filename: a.filename,
    size: a.size || 0,
    url: a.url,
  }));
}

function createClient(token, { apiBase = API_BASE, fetchImpl = fetch } = {}) {
  // `auth: false` pour les réponses aux interactions : Discord les
  // authentifie par le jeton de l'interaction, pas par celui du bot.
  async function request(route, { method = 'GET', body, auth = true } = {}) {
    const headers = { 'User-Agent': USER_AGENT };
    if (auth) headers.Authorization = `Bot ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetchImpl(apiBase + route, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (e) {
        throw new DiscordStorageError('Impossible de joindre Discord — vérifie ta connexion internet.', 'network');
      }
      // Limite de débit : Discord dit combien de temps attendre, on obéit.
      if (res.status === 429 && attempt < 5) {
        const body = await res.json().catch(() => ({}));
        const seconds = Number(body.retry_after) || Number(res.headers.get('retry-after')) || 1;
        await sleep(Math.min(seconds, 30) * 1000 + 100);
        continue;
      }
      if (res.status === 401) {
        throw new DiscordStorageError(
          "Discord refuse ce token. Copie bien le token du bot (onglet « Bot » du portail développeur), pas l'ID de l'application.",
          'unauthorized'
        );
      }
      if (res.status === 403) {
        throw new DiscordStorageError(
          "Le bot n'a pas accès à ce salon : donne-lui « Voir le salon » et « Voir l'historique des messages » sur le forum.",
          'forbidden'
        );
      }
      if (res.status === 404) {
        throw new DiscordStorageError('Salon introuvable : il a peut-être été supprimé, ou le bot a quitté le serveur.', 'not-found');
      }
      if (!res.ok) throw new DiscordStorageError(`Discord a répondu ${res.status}.`, 'http');
      return res.status === 204 ? null : res.json();
    }
  }

  function me() {
    return request('/users/@me');
  }

  // Tous les forums visibles par le bot, sur tous les serveurs où il est.
  async function forums() {
    const guilds = await request('/users/@me/guilds');
    const found = [];
    for (const guild of guilds) {
      let channels;
      try {
        channels = await request(`/guilds/${guild.id}/channels`);
      } catch (e) {
        if (e.code === 'forbidden') continue;
        throw e;
      }
      for (const channel of channels) {
        if (FORUM_TYPES.has(channel.type)) {
          found.push({ id: channel.id, name: channel.name, guildId: guild.id, guildName: guild.name });
        }
      }
    }
    return found;
  }

  // Les posts d'un forum sont des fils. Discord les archive après quelques
  // jours d'inactivité : sans la seconde requête, seules les séries postées
  // récemment apparaîtraient.
  async function posts(forum) {
    const byId = new Map();
    const active = await request(`/guilds/${forum.guildId}/threads/active`);
    for (const thread of active.threads || []) {
      if (thread.parent_id === forum.id) byId.set(thread.id, { id: thread.id, name: thread.name });
    }

    let before = null;
    for (let page = 0; page < 50; page++) {
      const query = new URLSearchParams({ limit: '100' });
      if (before) query.set('before', before);
      const archived = await request(`/channels/${forum.id}/threads/archived/public?${query}`);
      const threads = archived.threads || [];
      for (const thread of threads) byId.set(thread.id, { id: thread.id, name: thread.name });
      if (!archived.has_more || threads.length === 0) break;
      before = threads[threads.length - 1].thread_metadata.archive_timestamp;
    }
    return [...byId.values()];
  }

  // Pièces jointes vidéo d'un post. `silent` compte les messages ordinaires
  // arrivés sans texte ni fichier : c'est la signature d'un bot à qui il
  // manque l'intent « Message Content », que Discord laisse lire les messages
  // mais pas leur contenu.
  async function attachments(threadId) {
    const files = [];
    let silent = 0;
    let before = null;
    for (let page = 0; page < 100; page++) {
      const query = new URLSearchParams({ limit: '100' });
      if (before) query.set('before', before);
      const messages = await request(`/channels/${threadId}/messages?${query}`);
      for (const message of messages) {
        if (MESSAGE_TYPES.has(message.type) && !message.content && allAttachments(message).length === 0
          && (message.embeds || []).length === 0 && (message.message_snapshots || []).length === 0) {
          silent++;
        }
        for (const file of videoAttachments(message)) {
          files.push({ messageId: file.messageId, attachmentId: file.attachmentId, filename: file.filename, size: file.size });
        }
      }
      if (messages.length < 100) break;
      before = messages[messages.length - 1].id;
    }
    return { files: files.reverse(), silent };
  }

  // Les liens de pièces jointes expirent au bout d'environ 24 h : on en
  // redemande un frais juste avant de télécharger, même si la liste est récente.
  async function freshAttachment(threadId, messageId, attachmentId) {
    const message = await request(`/channels/${threadId}/messages/${messageId}`);
    const found = allAttachments(message).find((a) => a.id === attachmentId);
    if (!found) throw new DiscordStorageError('Ce fichier a été retiré du serveur Discord.', 'gone');
    return { url: found.url, size: found.size || 0, filename: found.filename };
  }

  function application() {
    return request('/applications/@me');
  }

  // Déclare la commande du clic droit, réservée aux installations sur un
  // compte (integration_types 1) et utilisable partout : serveurs, messages
  // privés, groupes (contexts 0, 1, 2). POST remplace la commande du même nom
  // sans toucher aux autres : un PUT effacerait toutes les commandes de
  // l'application, celles d'un bot réutilisé comme Dark Kun comprises.
  async function ensureMessageCommand(applicationId, name) {
    const existing = await request(`/applications/${applicationId}/commands`);
    const current = (existing || []).find((c) => c.type === 3 && c.name === name);
    const sameSet = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...b].sort());
    if (current && sameSet(current.integration_types, [1]) && sameSet(current.contexts, [0, 1, 2])) return current;
    return request(`/applications/${applicationId}/commands`, {
      method: 'POST',
      body: { name, type: 3, integration_types: [1], contexts: [0, 1, 2] },
    });
  }

  function respondToInteraction(interactionId, interactionToken, body) {
    return request(`/interactions/${interactionId}/${interactionToken}/callback`, { method: 'POST', body, auth: false });
  }

  function editInteractionReply(applicationId, interactionToken, body) {
    return request(`/webhooks/${applicationId}/${interactionToken}/messages/@original`, { method: 'PATCH', body, auth: false });
  }

  return {
    me, forums, posts, attachments, freshAttachment,
    application, ensureMessageCommand, respondToInteraction, editInteractionReply,
  };
}

// Téléchargement en flux vers un fichier « .part » renommé à la toute fin :
// un téléchargement interrompu ne peut jamais passer pour un épisode complet
// au scan suivant. Le token n'est pas envoyé : le CDN n'en a pas besoin.
// `trustedHosts` n'existe que pour les tests contre un faux serveur local.
async function download(url, dest, { onProgress, signal, fetchImpl = fetch, trustedHosts = CDN_HOSTS } = {}) {
  const host = new URL(url).hostname;
  if (!trustedHosts.has(host)) {
    throw new DiscordStorageError(`Adresse de téléchargement inattendue (${host}).`, 'bad-host');
  }

  const partial = `${dest}.part`;
  await fsp.mkdir(path.dirname(dest), { recursive: true });

  let res;
  try {
    res = await fetchImpl(url, { signal });
  } catch (e) {
    if (signal && signal.aborted) throw new DiscordStorageError('Téléchargement annulé.', 'aborted');
    throw new DiscordStorageError('Connexion perdue pendant le téléchargement.', 'network');
  }
  if (!res.ok || !res.body) {
    throw new DiscordStorageError(`Le CDN de Discord a répondu ${res.status}.`, 'http');
  }

  const total = Number(res.headers.get('content-length')) || 0;
  let received = 0;
  let lastEmit = 0;
  const counter = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      const now = Date.now();
      if (onProgress && now - lastEmit > 250) {
        lastEmit = now;
        onProgress(received, total);
      }
      callback(null, chunk);
    },
  });

  try {
    await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(partial), { signal });
  } catch (e) {
    await fsp.rm(partial, { force: true });
    if (signal && signal.aborted) throw new DiscordStorageError('Téléchargement annulé.', 'aborted');
    throw new DiscordStorageError(`Téléchargement interrompu : ${e.message}`, 'io');
  }

  if (total && received !== total) {
    await fsp.rm(partial, { force: true });
    throw new DiscordStorageError('Fichier reçu incomplet, réessaie.', 'truncated');
  }
  await fsp.rename(partial, dest);
  if (onProgress) onProgress(received, total || received);
  return received;
}

module.exports = { createClient, download, DiscordStorageError, isVideo, videoAttachments };
