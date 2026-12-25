// The AI player's hands and eyes. Makes no tactical decisions of its own. Guide: AGENTS.md
//   node general.js start [NAME] | stop       take / give up command (background heartbeat). NAME is shown in the replay
//   node general.js await deploy              wait until both armies are being deployed
//   node general.js deploy ["ORDER" ...]      show my army and its deployment line; with orders, place it:
//        WHO at X Y [ROT]   move, keeping its shape      WHO line X Y [ROT] [ROWS]   draw up in ROWS rows, centred on X Y
//   node general.js say "TEXT"                show TEXT on the human's screen (also as say="TEXT" inside turn or do)
//        What the human answers in the game is printed at the end of your next command, as HUMAN SAYS
//   node general.js replay                    after a battle: write the replay page and print the reaction times
//   node general.js await                     wait for the battle to become commandable (or to finish)
//   node general.js turn "ORDER" ... [wait=S] the fast one: send orders, watch (4 s), report, short view of the field. No orders = just look
//   node general.js check "ORDER" ...         would my own units block this order? Sends nothing
//   node general.js look | map                the field as a list, or drawn as a map
//   node general.js units L3 | E6             every unit of a legion, mine or (in sight) theirs
//   node general.js terrain                   heights, forest and water drawn as a map
//   node general.js ground X,Y;X,Y            the ground at points, and the slope between them
//   node general.js watch [SECONDS]           wait, but return early when something important happens
//   node general.js do "ORDER" "ORDER" ... [wait=SECONDS] [brief] [full]
//        send orders, watch, then report on each order. brief = no field list. full = never return early.
//   node general.js march U1,2 X,Y;X,Y [E4]   keep a detachment on its task (run in the background). '-' = no waypoints, U45 = one target
// WHO = L3, L1+L2 (my legions) or U12,13 (my units).  L3i = only its units not in melee.  Orders:
//   WHO attack E4        each unit takes a nearby unit of opposing legion E4 (or E4+E5, or U45)
//   WHO move X Y [ROT]   move in formation, centred on X Y (default: face the enemy you can see)
//   WHO adv DIST DX DY   advance keeping formation
//   WHO path SPEED X,Y;X,Y   march along waypoints
//   WHO free | WHO join  let units leave their legion without being called back | undo that
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const {
  MOD_VERSION, sleep, sendOrders, loadGround, describeCover, commandLog, recordingsDir, nameFile,
  saveCommandLog, chatEndsWait, printMessages, getState, isLive,
} = require('./lib/game.js');
const { distance, round1, myUnits, foesInSight, selectUnits } = require('./lib/units.js');
const {
  status, sideOf, describeSide, activity, describeLand, lastSnapshot, showField, showShort, showMap,
} = require('./lib/view.js');
const { translate, warnBlocked, report, deploy, say } = require('./lib/orders.js');
const { watch } = require('./lib/watch.js');
const { saveReplay, printStats } = require('./lib/replay.js');

// ---- taking and giving up command

const pidFile = path.join(__dirname, 'keep.pid'); // guard.js reads it too

// The heartbeat ends by itself once its pid file is gone or names another process.
async function endHeartbeat() {
  if (!fs.existsSync(pidFile)) return;
  fs.unlinkSync(pidFile);
  await sleep(2500);
}

async function start(name) {
  await endHeartbeat();
  const heartbeat = spawn(process.execPath, [__filename, 'keep'], { detached: true, stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(pidFile, String(heartbeat.pid));
  heartbeat.unref();
  fs.mkdirSync(recordingsDir, { recursive: true });
  fs.writeFileSync(nameFile, name.join(' ').slice(0, 60));
  await sleep(2500);

  let state;
  try {
    state = await getState();
  } catch {
    console.log('heartbeat running, but the game or the mod is not answering yet: start the game. '
      + 'If it is running, the mod is not installed: see Setting up in AGENTS.md');
    return;
  }
  console.log('bridge connected, heartbeat running');
  if (!isLive(state)) console.log('not in command yet: it is taken automatically once the armies have left camp');
  else if (!state.controlled) console.log('not in command yet: run look again in a few seconds');
  else console.log('ARMY UNDER YOUR COMMAND');
  console.log(status(state));
  if (state.battle && state.version !== MOD_VERSION) {
    console.log('!!! the game runs another version of the mod than this folder: close the game and run Install.bat again');
  }
}

async function stop() {
  await endHeartbeat();
  try {
    await sendOrders(['release']);
  } catch {
    // the game is closed, so there is nothing to give back
  }
  const replayPage = await saveReplay();
  if (replayPage.file) console.log('replay: ' + replayPage.file);
  console.log('command released; the game AI takes over');
}

// The heartbeat, a background process that start leaves running. It keeps command, never gives orders, and writes the
// replay a little after the end of each battle, so that the commander's last command is in it.
async function keep() {
  const isCurrent = () => {
    try {
      return fs.readFileSync(pidFile, 'utf8') === String(process.pid);
    } catch {
      return false;
    }
  };
  let battleId = null;
  let endedAt = 0;
  let savedId = null;

  await sleep(1000);
  while (isCurrent()) {
    try {
      const state = await getState();
      if (isLive(state)) {
        await sendOrders(['hold']);
        battleId = state.battleId;
        endedAt = 0;
      } else if (battleId && battleId !== savedId && ['finished', 'menu'].includes(state.phase)) {
        endedAt = endedAt || Date.now();
        const waited = Date.now() - endedAt;
        if (waited > (state.phase === 'menu' ? 25000 : 5000)) {
          const saved = await saveReplay();
          if (saved.id === battleId || waited > 90000) savedId = battleId; // done, or give up
        }
      }
    } catch {
      // the game is closed or busy: try again
    }
    await sleep(2000);
  }
}

async function replay() {
  const result = await saveReplay();
  if (result.error) return console.log('no replay: ' + result.error);
  console.log('replay: ' + result.file);
  printStats(result.stats);
}

// ---- waiting for the battle

// Waits until the battle can be commanded, or with "deploy" until my army can be placed.
async function awaitBattle([what]) {
  const toDeploy = what === 'deploy';
  let lastPrinted = '';
  let printedAt = 0;
  let hasBegun = false;

  for (; ; await sleep(1000)) {
    let state;
    try {
      state = await getState();
    } catch {
      state = { phase: 'game not running', units: [] };
    }
    const { phase } = state;
    const isPaused = state.timeScale === 0;

    if (toDeploy && state.deploy && state.units.length) return deploy([]);
    if (toDeploy && ['camp_march', 'active'].includes(phase)) {
      return console.log(status(state) + '\ntoo late to deploy: the battle has started. Use await');
    }
    if (isLive(state) && state.controlled && state.timeScale > 0) return showField(state);
    if (chatEndsWait()) {
      return console.log(status(state) + '\nthe human spoke, so I stopped waiting: run the same await again');
    }
    if (['deployment', 'camp_march', 'active'].includes(phase)) hasBegun = true;
    else if (phase === 'finished' && hasBegun) return console.log(status(state));

    // Print each change, and the march out of camp once a minute.
    const current = [phase, isPaused, phase === 'active' && !state.controlled].join();
    const marchIsDue = phase === 'camp_march' && Date.now() - printedAt > 60000;
    if (current !== lastPrinted || marchIsDue) {
      console.log(state.units.length ? status(state) : 'phase=' + phase);
      lastPrinted = current;
      printedAt = Date.now();
    }
  }
}

// ---- looking

const NO_GROUND = '\nno terrain: it needs an open battle';

async function map() {
  const state = await getState();
  showMap(state, await loadGround(state));
}

async function terrain() {
  const state = await getState();
  const ground = await loadGround(state);
  if (ground) showMap(state, ground, true);
  else console.log(status(state) + NO_GROUND);
}

// The ground at each point, and between one point and the next.
async function describeGround([spots = '']) {
  const state = await getState();
  const ground = await loadGround(state);
  if (!ground) return console.log(status(state) + NO_GROUND);
  const points = spots.split(';').map(point => point.split(',').map(Number));
  if (points.some(point => point.length !== 2 || !point.every(Number.isFinite))) {
    return console.log('use: ground X,Y;X,Y');
  }
  points.forEach(([x, y], i) => {
    if (i > 0) console.log(describeWay(ground, points[i - 1], [x, y]));
    const spot = ground.at(x, y);
    console.log(`${x},${y} height ${spot.height}${describeCover(spot) || ' open'}`);
  });
}

function describeWay(ground, [x1, y1], [x2, y2]) {
  const length = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(1, Math.ceil(length / 0.5));
  const spots = Array.from({ length: steps + 1 }, (_, i) => {
    return ground.at(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps);
  });
  const heights = spots.map(spot => spot.height);
  const forest = Math.round(100 * spots.filter(spot => spot.forest).length / spots.length);
  const water = Math.round(100 * spots.filter(spot => spot.water).length / spots.length);
  return `   ${round1(length)} long, height ${heights[0]} -> ${heights[steps]} `
    + `(lowest ${Math.min(...heights)}, highest ${Math.max(...heights)})`
    + (forest ? `, ${forest}% forest` : '') + (water ? `, ${water}% water` : '');
}

async function units([who = 'L0']) {
  const state = await getState();
  console.log(status(state));
  const isMine = !who.startsWith('E');
  if (!isLive(state) && !(isMine && state.deploy)) return; // while deploying, only my own units can be looked at
  if (isMine) {
    for (const unit of selectUnits(myUnits(state), who)) console.log(describeMyUnit(unit));
    return;
  }
  const snapshot = lastSnapshot();
  for (const foe of selectUnits(foesInSight(state), who)) {
    console.log(`U${foe.id} E${foe.legion} ${foe.type} @${round1(foe.x)},${round1(foe.y)}`
      + ` men=${Math.round(foe.soldiers)}/${Math.round(foe.max)} ${activity(foe, state, snapshot)},`
      + ` ${describeSide(sideOf(foe, myUnits(state)))}${describeLand([foe])}`);
  }
}

function describeMyUnit(unit) {
  let doing = 'standing';
  if (unit.routing) doing = 'ROUTING';
  else if (unit.combat) doing = unit.disengaging ? 'disengaging' : 'in melee';
  else if (unit.moving) doing = `moving at ${unit.speed}`;

  let line = `U${unit.id} L${unit.legion}${unit.hq ? ' HQ' : ''} ${unit.type} @${round1(unit.x)},${round1(unit.y)}`
    + ` men=${Math.round(unit.soldiers)}/${Math.round(unit.max)} mor=${Math.round(unit.morale)}`
    + ` sta=${Math.round(unit.stamina)} ammo=${unit.ammo} ${doing}`;
  const toGo = Math.hypot(unit.ox - unit.x, unit.oy - unit.y);
  if (toGo > 1) line += `, ordered to ${round1(unit.ox)},${round1(unit.oy)} (${round1(toGo)} away)`;
  if (unit.target !== undefined) line += `, target U${unit.target}`;
  if (unit.why) line += `, reason ${unit.why}`;
  if (unit.free) line += ', free of its legion';
  if (unit.waiting) line += ', path blocked';
  if (unit.hidden) line += ', hidden from the enemy';
  if (unit.behind) line += ', BEHIND THEIR LINES';
  return line + describeLand([unit]);
}

// ---- commanding

async function check(orders) {
  const state = await getState();
  if (!isLive(state)) return console.log(status(state));
  for (const order of orders) {
    try {
      warnBlocked(state, [translate(state, order)], true);
    } catch (error) {
      console.log('!!', error.message);
    }
  }
}

// Sorts the words after do or turn into orders and options.
function readOptions(words, state) {
  const options = { orders: [], wait: null, brief: false, full: false, line: '' };
  for (const word of words) {
    const wait = /^wait=(\d+)$/.exec(word);
    if (wait) options.wait = +wait[1];
    else if (word.startsWith('say=')) options.line = word.slice(4);
    else if (word === 'brief') options.brief = true;
    else if (word === 'full') options.full = true;
    else {
      try {
        options.orders.push(translate(state, word));
      } catch (error) {
        console.log('!!', error.message);
      }
    }
  }
  return options;
}

// do and turn: send orders, watch the field, report. turn waits less and prints less.
async function command(words, isTurn) {
  const show = isTurn ? showShort : showField;
  const before = await getState();
  if (!isLive(before)) return show(before);

  const { orders, wait, brief, full, line } = readOptions(words, before);
  if (orders.length) {
    warnBlocked(before, orders);
    const answer = await sendOrders(orders.flatMap(order => order.lines));
    if (answer.error || answer.errors?.length) console.log('!! refused:', answer.error || answer.errors.join(' | '));
    commandLog.orders = orders.map(order => order.order);
    commandLog.ot = before.time;
    commandLog.or = Date.now();
  }
  if (line) await say(line);

  let seconds = isTurn ? 4 : 3;
  if (isTurn && !orders.length) seconds = 0; // just a look
  const after = await watch(wait ?? seconds, !full, isTurn ? 2 : 5);
  if (isLive(after) && orders.length) report(orders, before, after);
  if (brief) console.log(status(after));
  else show(after);
}

// Repeats a march order every few seconds, so that detached units are not recalled to their legion. Then they attack.
async function march([who = '', way = '-', target]) {
  const ids = who.slice(1).split(',').map(Number);
  const waypoints = (way === '-' ? [] : way.split(';')).map(point => {
    const [x, y] = point.split(',').map(Number);
    return { x, y };
  });
  if (!/^U\d/.test(who) || !waypoints.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))) {
    return console.log('use: march U15,16 "X,Y;X,Y" [E4 or U45], or - instead of the waypoints');
  }

  const reached = new Map(); // unit -> how many waypoints it has behind it
  for (const end = Date.now() + 240000; Date.now() < end; await sleep(5000)) {
    let state;
    try {
      state = await getState();
    } catch {
      continue; // one missed answer is no reason to give up
    }
    if (!isLive(state)) break;
    if (!state.timeScale) continue;
    const marching = myUnits(state).filter(unit => ids.includes(unit.id) && !unit.routing);
    if (!marching.length) break;

    const lines = [];
    for (const unit of marching) {
      let next = reached.get(unit.id) || 0;
      while (next < waypoints.length && distance(unit, waypoints[next]) < 3) next++;
      reached.set(unit.id, next);
      if (unit.combat) continue;
      if (next < waypoints.length) {
        const rest = waypoints.slice(next).map(point => `${point.x},${point.y}`).join(';');
        lines.push(`path ${unit.id} 1 ${rest}`);
      } else if (target) {
        try {
          lines.push(...translate(state, `U${unit.id} attack ${target}`).lines);
        } catch {
          // the target is out of sight for now
        }
      }
    }
    try {
      if (lines.length) await sendOrders(lines);
    } catch {
      continue;
    }
    const places = marching.map(unit => {
      return `${unit.id}@${round1(unit.x)},${round1(unit.y)}/${reached.get(unit.id)}${unit.combat ? 'F' : ''}`;
    });
    console.log(Math.round(state.time), places.join(' '));
  }
}

// ---- the command line

const COMMANDS = {
  start,
  stop,
  keep,
  await: awaitBattle,
  deploy,
  look: async () => showField(await getState()),
  map,
  terrain,
  ground: describeGround,
  units,
  watch: async ([seconds]) => console.log(status(await watch(Number(seconds) || 20))),
  check,
  do: words => command(words, false),
  turn: words => command(words, true),
  march,
  say: words => say(words.join(' ')),
  replay,
};

async function main() {
  const [name = 'look', ...words] = process.argv.slice(2);
  try {
    if (Object.hasOwn(COMMANDS, name)) {
      await COMMANDS[name](words);
    } else {
      const known = Object.keys(COMMANDS).filter(other => other !== 'keep').join(', ');
      console.log(`unknown command: ${name}. There is: ${known}`);
    }
  } catch (error) {
    const isOffline = /fetch failed|timeout/i.test(error.message);
    console.log(isOffline ? 'fetch failed: the game is not running, or the mod did not load' : 'error: ' + error.message);
    process.exitCode = 1;
  }
  printMessages();
  saveCommandLog();
}

main();
