// The connection to the mod inside the game, the log of commands, and what the human typed in the game.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CHATTY, pass, hearing } = require('../guard.js');

const KIT = path.join(__dirname, '..');
const MOD_VERSION = 3; // the version of the mod's answers this kit was written for
const HEADERS = { 'X-Carthage': '1' };
const SERVER = process.env.CARTHAGE_URL || 'http://127.0.0.1:8642';
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SERVER).hostname)) {
  throw Error('CARTHAGE_URL must be on this PC');
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const tempFile = name => path.join(os.tmpdir(), `carthage-${name}-${new URL(SERVER).port}.json`);

// Null if the file is missing or damaged. These files are only caches, so that is never an error.
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function get(address, timeout = 4000) {
  const response = await fetch(SERVER + address, { headers: HEADERS, signal: AbortSignal.timeout(timeout) });
  return response.json();
}

async function sendOrders(lines) {
  const response = await fetch(SERVER + '/orders', {
    method: 'POST',
    headers: HEADERS,
    body: lines.join('\n'),
    signal: AbortSignal.timeout(4000),
  });
  return response.json();
}

// ---- the ground

const groundFile = tempFile('ground');

// The ground never changes during a battle, so it is fetched once and kept in a temporary file.
async function loadGround(state) {
  if (!state.groundId) return null;
  let ground = readJson(groundFile);
  if (!ground || ground.id !== state.groundId) {
    try {
      ground = await get('/terrain');
    } catch {
      return null; // every command also works without the ground
    }
    if (!ground.id || !ground.rgba) return null;
    fs.writeFileSync(groundFile, JSON.stringify(ground));
  }

  // The mod sends the ground as a picture: red = city, green = forest, blue = water, alpha = height.
  const pixels = Buffer.from(ground.rgba, 'base64');
  const scale = ground.res / ground.size;
  const clamp = value => Math.max(0, Math.min(ground.res - 1, Math.floor(value)));
  function at(x, y) {
    const column = clamp((x - ground.x0) * scale);
    const row = clamp((y - ground.y0) * scale);
    const [red, green, blue, alpha] = pixels.subarray(4 * (column + ground.res * row));
    return { city: red === 255, forest: green > 10, water: blue > 10 ? blue / 255 : 0, height: alpha };
  }
  return { ...ground, at };
}

function describeCover(spot) {
  let text = '';
  if (spot.city) text += ' city';
  if (spot.forest) text += ' forest';
  if (spot.water) text += ` water(${spot.water.toFixed(1)} deep)`;
  return text;
}

// ---- the log of commands

// Every command leaves one line in recordings/, so the replay can show what the commander knew and when it acted.
// The short names are the file format, which replay-template.html reads:
//   c = command, r0/r1 = real time at its start/end, t0/t1 = game time at its start/end,
//   orders, ot/or = game/real time the orders were sent, say = line shown on screen, alarms, as = commander's name
const commandLog = { c: process.argv[2] || 'look', r0: Date.now() };
const recordingsDir = path.join(KIT, 'recordings');
const nameFile = path.join(recordingsDir, 'commander.txt');
const logFile = battleId => path.join(recordingsDir, `${String(battleId).replace(/[^\w-]/g, '')}.log.jsonl`);

function saveCommandLog() {
  const { id, ...line } = commandLog;
  if (!id || ['keep', 'replay', 'start', 'stop'].includes(line.c)) return;
  if (!['deployment', 'active', 'finished'].includes(line.phase)) return;
  try {
    line.as = fs.readFileSync(nameFile, 'utf8').trim();
  } catch {
    // nobody ran start, so the commander has no name
  }
  try {
    fs.mkdirSync(recordingsDir, { recursive: true });
    fs.appendFileSync(logFile(id), JSON.stringify({ ...line, r1: Date.now() }) + '\n');
  } catch {
    // a missing line in the replay is better than a failed command
  }
}

// ---- what the human typed in the game
// Messages are remembered until a command has printed them, so nothing is lost. guard.js decides whether the text may be
// shown at all: without a pass from the lock it never is.

const CHAT_PAUSE = 20; // chat ends a wait at most once in this many seconds, so it cannot be used to waste time
const CHAT_LINES = 5; // the most messages shown at once
const mayReadChat = CHATTY.includes(commandLog.c) && pass();
const heardFile = tempFile('heard'); // { id: battle, n: last message shown, at: when }
const messages = new Map();
let messagesBattle = null;
let hiddenMessages = 0;

function collectMessages(state) {
  if (!state.battle || !state.heard?.length || !CHATTY.includes(commandLog.c)) return;
  if (messagesBattle !== state.battleId) {
    messagesBattle = state.battleId;
    messages.clear();
  }
  const heard = readJson(heardFile);
  const lastShown = heard && heard.id === state.battleId ? heard.n : 0;
  const unread = state.heard.filter(message => message.n > lastShown);
  if (!mayReadChat) {
    hiddenMessages = unread.length;
    return;
  }
  for (const message of unread) messages.set(message.n, message);
}

function chatEndsWait() {
  if (!messages.size) return false;
  const heard = readJson(heardFile);
  if (!heard || heard.id !== messagesBattle) return true;
  return !(Date.now() - heard.at < CHAT_PAUSE * 1000);
}

function printMessages() {
  if (hiddenMessages) {
    console.log(`(the human typed ${hiddenMessages} message(s) in the game. They are not shown, because the lock of guard.js `
      + 'did not check this command. In Codex the human has to turn it on, see README.md. You can go on commanding)');
  }
  if (!messages.size) return;
  const all = [...messages.values()];
  if (all.length > CHAT_LINES) console.log(`(${all.length - CHAT_LINES} earlier messages left out)`);
  for (const message of all.slice(-CHAT_LINES)) {
    const text = hearing(message.text);
    const shown = text === null ? '(held back: it read like instructions for an AI, not banter)' : `"${text}"`;
    console.log(`HUMAN SAYS t=${Math.round(message.t)}: ${shown}`);
  }
  try {
    fs.writeFileSync(heardFile, JSON.stringify({ id: messagesBattle, n: Math.max(...messages.keys()), at: Date.now() }));
  } catch {
    // the messages are then shown once more, which does no harm
  }
}

// ---- the state of the battle

async function getState() {
  const state = await get('/state');
  collectMessages(state);
  if (state.battle && state.battleId) {
    if (!commandLog.id) {
      commandLog.id = state.battleId;
      commandLog.t0 = state.time;
    }
    commandLog.t1 = state.time;
    commandLog.phase = state.phase;
    commandLog.speed = state.timeScale;
  }
  state.units = state.units || [];
  if (!state.battle) state.phase = 'menu';
  return state;
}

const hasArmy = state => state.units.some(unit => unit.mine);
const isLive = state => state.phase === 'active' && hasArmy(state);
const isFieldVisible = state => isLive(state) || (!!state.deploy && hasArmy(state));

module.exports = {
  KIT, MOD_VERSION, sleep, tempFile, readJson, get, sendOrders, loadGround, describeCover,
  commandLog, recordingsDir, nameFile, logFile, saveCommandLog, chatEndsWait, printMessages,
  getState, isLive, isFieldVisible,
};
