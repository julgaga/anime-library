// Discord Rich Presence — shows what's playing in the desktop client, only
// when the user opts in. Every call is a silent no-op when Discord isn't
// running or the pipe refuses the connection: this must never surface an
// error to the user or block anything else in the app.

const CLIENT_ID = '1540718537692155924';
const RECONNECT_DELAY_MS = 15000;

let RPC = null;
let client = null;
let ready = false;
let reconnectTimer = null;
let wantConnected = false;

function loadLib() {
  if (!RPC) RPC = require('@xhayper/discord-rpc');
  return RPC;
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  if (!wantConnected) return;
  reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
}

function connect() {
  if (!wantConnected || client) return;
  const { Client } = loadLib();
  client = new Client({ clientId: CLIENT_ID });

  client.on('ready', () => { ready = true; });
  client.on('disconnected', () => {
    ready = false;
    client = null;
    scheduleReconnect();
  });

  client.login().catch(() => {
    // Discord isn't running, or the local RPC pipe refused the connection.
    client = null;
    ready = false;
    scheduleReconnect();
  });
}

function enable() {
  wantConnected = true;
  connect();
}

function disable() {
  wantConnected = false;
  clearTimeout(reconnectTimer);
  const toClose = client;
  client = null;
  ready = false;
  if (toClose) {
    toClose.user?.clearActivity().catch(() => {});
    toClose.destroy().catch(() => {});
  }
}

async function setActivity(activity) {
  if (!ready || !client) return;
  try {
    await client.user?.setActivity(activity);
  } catch (e) {
    // A disconnect mid-update isn't worth surfacing to the user.
  }
}

async function clearActivity() {
  if (!ready || !client) return;
  try {
    await client.user?.clearActivity();
  } catch (e) { /* ignore */ }
}

function isReady() {
  return ready;
}

module.exports = { enable, disable, setActivity, clearActivity, isReady };
