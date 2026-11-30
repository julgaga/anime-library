// Connexion en direct à la passerelle Discord. C'est par elle qu'arrivent les
// clics droits « Télécharger avec Shelf » faits depuis n'importe quel serveur :
// une appli de bureau n'a pas d'adresse web publique, donc pas d'« Interactions
// Endpoint URL », et dans ce cas Discord livre les interactions sur cette
// connexion (événement INTERACTION_CREATE).
//
// Client volontairement minimal : Hello → Identify sans aucun intent (les
// interactions arrivent sans) → battements de cœur → reprise de la session
// après une coupure.

const WebSocket = require('ws');

const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
const QUERY = '/?v=10&encoding=json';
const OP = {
  DISPATCH: 0, HEARTBEAT: 1, IDENTIFY: 2, RESUME: 6,
  RECONNECT: 7, INVALID_SESSION: 9, HELLO: 10, HEARTBEAT_ACK: 11,
};
// Fermetures après lesquelles réessayer ne servirait à rien.
const FATAL_CLOSE = new Map([
  [4004, 'Discord refuse ce token.'],
  [4010, 'Shard invalide.'],
  [4011, 'Discord exige un découpage en shards.'],
  [4012, "Version d'API refusée."],
  [4013, 'Intents invalides.'],
  [4014, 'Intent non autorisé pour ce bot.'],
]);
// Fermetures après lesquelles la session ne peut pas reprendre : il faut se
// réidentifier.
const SESSION_LOST = new Set([4007, 4009]);

function createGateway(token, { url = GATEWAY_URL, onStatus, onReady, onInteraction } = {}) {
  let socket = null;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let acknowledged = true;
  let seq = null;
  let sessionId = null;
  let resumeUrl = null;
  let retries = 0;
  let stopped = false;

  const status = (state, detail = '') => { if (onStatus) onStatus({ state, detail }); };

  function send(op, d) {
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ op, d }));
  }

  function stopHeartbeat() {
    clearTimeout(heartbeatTimer);
    heartbeatTimer = null;
  }

  function startHeartbeat(interval) {
    stopHeartbeat();
    acknowledged = true;
    // Le premier battement part après un délai aléatoire, comme le demande
    // Discord pour étaler la charge.
    const beat = () => {
      if (!acknowledged) {
        // Pas d'accusé depuis le battement précédent : la connexion est morte
        // sans s'être fermée. On la coupe, la reconnexion suit.
        socket.terminate();
        return;
      }
      acknowledged = false;
      send(OP.HEARTBEAT, seq);
      heartbeatTimer = setTimeout(beat, interval);
    };
    heartbeatTimer = setTimeout(beat, Math.floor(interval * Math.random()));
  }

  function handle(payload) {
    if (payload.s != null) seq = payload.s;
    switch (payload.op) {
      case OP.HELLO:
        startHeartbeat(payload.d.heartbeat_interval);
        if (sessionId) {
          send(OP.RESUME, { token, session_id: sessionId, seq });
        } else {
          send(OP.IDENTIFY, {
            token,
            intents: 0,
            properties: { os: process.platform, browser: 'Shelf', device: 'Shelf' },
          });
        }
        break;
      case OP.HEARTBEAT_ACK:
        acknowledged = true;
        break;
      case OP.HEARTBEAT:
        send(OP.HEARTBEAT, seq);
        break;
      case OP.RECONNECT:
        // Discord demande de se reconnecter : la session est conservée.
        socket.close(4000);
        break;
      case OP.INVALID_SESSION:
        // d vaut true si la session peut encore reprendre.
        if (!payload.d) {
          sessionId = null;
          seq = null;
        }
        socket.close(4000);
        break;
      case OP.DISPATCH:
        if (payload.t === 'READY') {
          sessionId = payload.d.session_id;
          resumeUrl = payload.d.resume_gateway_url || null;
          retries = 0;
          status('connected', payload.d.user && payload.d.user.username);
          if (onReady) onReady(payload.d);
        } else if (payload.t === 'RESUMED') {
          retries = 0;
          status('connected');
        } else if (payload.t === 'INTERACTION_CREATE' && onInteraction) {
          onInteraction(payload.d);
        }
        break;
      default:
        break;
    }
  }

  function connect() {
    if (stopped) return;
    status(sessionId ? 'reconnecting' : 'connecting');
    const target = sessionId && resumeUrl ? resumeUrl.replace(/\/+$/, '') + QUERY : url;
    const current = new WebSocket(target);
    socket = current;

    current.on('message', (raw) => {
      let payload;
      try {
        payload = JSON.parse(raw.toString());
      } catch (e) {
        return;
      }
      handle(payload);
    });
    // Une erreur est toujours suivie d'une fermeture, qui gère la suite.
    current.on('error', () => {});
    current.on('close', (code) => {
      if (socket !== current) return;
      stopHeartbeat();
      if (stopped) {
        status('stopped');
        return;
      }
      if (FATAL_CLOSE.has(code)) {
        stopped = true;
        status('error', FATAL_CLOSE.get(code));
        return;
      }
      if (SESSION_LOST.has(code)) {
        sessionId = null;
        seq = null;
      }
      // Attente croissante (1 s, 2 s, 4 s… jusqu'à 30 s) pour ne pas
      // marteler Discord pendant une panne de connexion.
      const delay = Math.min(30000, 1000 * 2 ** retries) + Math.floor(Math.random() * 400);
      retries++;
      status('reconnecting');
      reconnectTimer = setTimeout(connect, delay);
    });
  }

  function stop() {
    stopped = true;
    stopHeartbeat();
    clearTimeout(reconnectTimer);
    if (socket) {
      try {
        socket.close(1000);
      } catch (e) {
        // déjà fermée
      }
    }
  }

  connect();
  return { stop };
}

module.exports = { createGateway };
