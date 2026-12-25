// Turns orders written in words into orders for the mod, and reports what became of them.
const { speaking } = require('../guard.js');
const { commandLog, sendOrders, getState, loadGround } = require('./game.js');
const { distance, round1, centre, myUnits, foesInSight, selectUnits } = require('./units.js');
const { status, showField, showMap } = require('./view.js');

const DEGREES = 180 / Math.PI;
const words = order => order.trim().split(/\s+/);

// ---- giving orders

function requireNumbers(order, ...values) {
  if (values.some(value => !Number.isFinite(+value))) throw Error('bad numbers: ' + order);
}

// Gives every unit a target. A target that already has attackers counts as further away, so the units spread out.
function chooseTargets(units, foes) {
  const attackers = new Map();
  const targets = new Map();
  const width = Math.max(0.6, ...units.map(unit => unit.width));
  const toNearestFoe = unit => Math.min(...foes.map(foe => distance(unit, foe)));

  for (const unit of [...units].sort((a, b) => toNearestFoe(a) - toNearestFoe(b))) {
    let best = null;
    let bestCost = Infinity;
    for (const foe of foes) {
      const taken = attackers.get(foe.id)?.length || 0;
      const cost = distance(unit, foe) + 2 * width * taken;
      if (cost < bestCost) {
        best = foe;
        bestCost = cost;
      }
    }
    attackers.set(best.id, [...(attackers.get(best.id) || []), unit.id]);
    targets.set(unit.id, best.id);
  }
  return { attackers, targets };
}

// One order in words -> the lines to send to the mod, plus who was told and what they were told to attack.
function translate(state, order) {
  const [who, kind, ...args] = words(order);
  const units = selectUnits(myUnits(state).filter(unit => !unit.routing), who);
  if (!units.length) throw Error('nobody to obey: ' + order);
  const foes = foesInSight(state).filter(unit => !unit.routing);
  const ids = units.map(unit => unit.id).join(',');
  const result = { order, kind, ids: units.map(unit => unit.id), lines: [], targets: new Map() };

  switch (kind) {
    case 'attack': {
      const wanted = selectUnits(foes, args[0] || '');
      if (!wanted.length) throw Error('no visible target (routing units do not count): ' + order);
      const { attackers, targets } = chooseTargets(units, wanted);
      result.targets = targets;
      result.lines = [...attackers].map(([foe, attackerIds]) => `attack ${attackerIds.join(',')} ${foe}`);
      break;
    }
    case 'move': {
      const [x, y, rotation] = args;
      requireNumbers(order, x, y, rotation ?? 0);
      const from = centre(units);
      // With nobody in sight, face the way we march.
      const towards = foes.length ? centre(foes) : { x: 2 * x - from.x, y: 2 * y - from.y };
      const facing = rotation ?? Math.atan2(towards.y - y, towards.x - x) * DEGREES - 90;
      result.lines = [`form ${ids} ${x} ${y} ${round1(+facing)}`];
      break;
    }
    case 'adv': {
      const [howFar, dx, dy] = args;
      requireNumbers(order, howFar, dx, dy);
      result.lines = [`dir ${ids} ${howFar} ${dx} ${dy}`];
      break;
    }
    case 'path': {
      const [speed, waypoints] = args;
      requireNumbers(order, speed, ...(waypoints || 'x').split(/[;,]/));
      result.lines = [`path ${ids} ${speed} ${waypoints}`];
      break;
    }
    case 'free':
    case 'join':
      result.lines = [`${kind} ${ids}`];
      break;
    default:
      throw Error('unknown order: ' + order);
  }
  return result;
}

// ---- is one of my own lines in the way?

const PACKED = 1.1; // units closer together than this stand shoulder to shoulder
const LANE = 0.5; // how close to its straight way a friend must stand to block a unit

// The points a unit will walk through, in a straight line from one to the next.
function plannedWay(order, units, foes) {
  const args = words(order.order).slice(2);
  switch (order.kind) {
    case 'attack': {
      const foeById = new Map(foes.map(foe => [foe.id, foe]));
      return unit => [foeById.get(order.targets.get(unit.id))].filter(Boolean);
    }
    case 'move': {
      const from = centre(units);
      return unit => [{ x: unit.x + +args[0] - from.x, y: unit.y + +args[1] - from.y }];
    }
    case 'adv': {
      const [howFar, dx, dy] = args;
      const length = Math.hypot(dx, dy) || 1;
      return unit => [{ x: unit.x + howFar * dx / length, y: unit.y + howFar * dy / length }];
    }
    case 'path': {
      const waypoints = args[1].split(';').map(point => {
        const [x, y] = point.split(',').map(Number);
        return { x, y };
      });
      return () => waypoints;
    }
    default:
      return null;
  }
}

// The first unit of the wall that stands on the straight way from one point to another.
function firstInTheWay(from, to, wall) {
  const length = distance(from, to);
  const dx = (to.x - from.x) / (length || 1);
  const dy = (to.y - from.y) / (length || 1);
  let first = null;
  let firstAhead = Infinity;
  for (const unit of wall) {
    const ahead = (unit.x - from.x) * dx + (unit.y - from.y) * dy;
    const aside = Math.abs((unit.x - from.x) * dy - (unit.y - from.y) * dx);
    if (aside < LANE && ahead > 0.2 && ahead < length - 0.3 && ahead < firstAhead) {
      first = unit;
      firstAhead = ahead;
    }
  }
  return first;
}

// Which units of an order have a packed friendly line across their way. The wall is made of friends who fight or stand,
// shoulder to shoulder, and were not told to move themselves. It is a fact about now: they may still move off.
function findBlocked(state, order) {
  const mine = myUnits(state).filter(unit => !unit.routing);
  const told = new Set(order.ids);
  const units = mine.filter(unit => told.has(unit.id) && !unit.combat);
  if (!units.length) return null;
  const wayOf = plannedWay(order, units, foesInSight(state));
  if (!wayOf) return null;

  const standing = mine.filter(unit => unit.combat || (!unit.moving && !told.has(unit.id)));
  const wall = standing.filter(unit => standing.some(other => other !== unit && distance(unit, other) < PACKED));
  const blockedIds = [];
  const blockers = new Map(); // legion -> how many units it blocks
  for (const unit of units) {
    const others = wall.filter(other => other !== unit);
    let from = unit;
    for (const to of wayOf(unit)) {
      const blocker = firstInTheWay(from, to, others);
      if (blocker) {
        blockedIds.push(unit.id);
        blockers.set(blocker.legion, (blockers.get(blocker.legion) || 0) + 1);
        break;
      }
      from = to;
    }
  }
  return { total: units.length, blockedIds, blockers };
}

function describeLine(state, legion) {
  const units = myUnits(state).filter(unit => unit.legion === legion && !unit.routing);
  const range = values => `${round1(Math.min(...values))}..${round1(Math.max(...values))}`;
  return `L${legion} (x ${range(units.map(unit => unit.x))}, y ${range(units.map(unit => unit.y))})`;
}

// A single blocked unit of many is not worth a warning, unless the commander asked with check.
function warnBlocked(state, orders, asked) {
  for (const order of orders) {
    const result = findBlocked(state, order);
    if (!result) {
      if (asked) console.log(`= ${order.order}: nothing to check: the units are in melee, or the order has no way to go`);
      continue;
    }
    const { total, blockedIds, blockers } = result;
    if (!blockedIds.length) {
      const inMelee = order.ids.length - total;
      if (asked) {
        console.log(`= ${order.order}: way clear of my own lines for ${total} units`
          + (inMelee ? `, ${inMelee} in melee not checked` : ''));
      }
      continue;
    }
    if (!asked && blockedIds.length < 2 && blockedIds.length < total) continue;
    const lines = [...blockers].sort((a, b) => b[1] - a[1]).map(([legion]) => describeLine(state, legion)).join(', ');
    console.log(`? BLOCKED ${order.order}: ${blockedIds.length} of ${total} units have my own line in the way: `
      + `${lines} | U${blockedIds.join(',')}`);
  }
}

// ---- what became of the orders

// What one unit is doing about its order, comparing the field before and after.
function progress(unit, before, target) {
  if (!unit) return 'lost';
  if (unit.routing) return 'routing';
  if (unit.combat) return unit.disengaging ? 'disengaging' : 'in melee';

  const goal = target || (unit.ox !== undefined ? { x: unit.ox, y: unit.oy } : null);
  if (goal && !target && distance(unit, goal) < 1) return 'arrived';
  const moved = before ? distance(unit, before) : 0;
  if (moved < 0.3) {
    const canShoot = unit.ammo > 0 && target && distance(unit, target) < (unit.range || 0);
    return canShoot ? 'shooting' : 'STALLED';
  }
  return goal && distance(before, goal) > distance(unit, goal) ? 'on the way' : 'moving elsewhere';
}

const orderChanged = (now, before) => now.orderT !== before.orderT || now.ox !== before.ox || now.oy !== before.oy
  || now.target !== before.target;

function report(orders, before, after) {
  const byId = units => new Map(units.map(unit => [unit.id, unit]));
  const mineBefore = byId(myUnits(before));
  const mineAfter = byId(myUnits(after));
  const foes = byId(foesInSight(after));

  for (const { order, kind, ids, targets } of orders) {
    if (kind === 'free' || kind === 'join') {
      const wantFree = kind === 'free';
      const done = ids.filter(id => !!mineAfter.get(id)?.free === wantFree).length;
      console.log(`> ${order}: ${done} of ${ids.length} units are now ${wantFree ? 'free of' : 'back under'} their legion`);
      continue;
    }
    const outcomes = new Map();
    let changed = 0;
    for (const id of ids) {
      const unit = mineAfter.get(id);
      const was = mineBefore.get(id);
      if (unit && was && orderChanged(unit, was)) changed++;
      let outcome = progress(unit, was, foes.get(targets.get(id)));
      if (outcome === 'STALLED' && after.timeScale === 0) outcome = 'waiting (the game is paused)';
      outcomes.set(outcome, [...(outcomes.get(outcome) || []), id]);
    }
    const summary = [...outcomes].map(([outcome, unitIds]) => {
      const names = /STALLED|elsewhere/.test(outcome) ? ` (U${unitIds.join(',')})` : '';
      return `${unitIds.length} ${outcome}${names}`;
    });
    console.log(`> ${order}: ${ids.length} told, ${changed} changed orders | ${summary.join(', ')}`);
  }
}

// ---- deployment. Rotation 0 faces +y. Without a rotation, units face straight towards the front edge.

const UNIT_GAP = 0.65; // how far apart the game itself draws up its units
const MOST_ERRORS = 6;

function toNumber(value) {
  if (!Number.isFinite(+value)) throw Error('bad number: ' + value);
  return +value;
}

// Moves the units together and turns them around their centre, keeping their shape.
function placeInShape(units, x, y, rotation) {
  const middle = centre(units);
  const turn = (rotation - (units[0].facing || 0)) / DEGREES;
  return units.map(unit => {
    const dx = unit.x - middle.x;
    const dy = unit.y - middle.y;
    return [unit.id, {
      x: x + dx * Math.cos(turn) - dy * Math.sin(turn),
      y: y + dx * Math.sin(turn) + dy * Math.cos(turn),
      facing: rotation,
    }];
  });
}

// Draws the units up side by side in rows. Those furthest forward now form the front row, and nobody swaps sides.
function placeInRows(units, x, y, rotation, wantedRows) {
  const angle = rotation / DEGREES;
  const right = { x: Math.cos(angle), y: Math.sin(angle) };
  const ahead = { x: -right.y, y: right.x };
  const along = (unit, direction) => unit.x * direction.x + unit.y * direction.y;

  const rows = Math.max(1, Math.min(units.length, Math.round(wantedRows)));
  const perRow = Math.ceil(units.length / rows);
  const frontFirst = [...units].sort((a, b) => along(b, ahead) - along(a, ahead));
  const placed = [];
  for (let row = 0; row < rows; row++) {
    const members = frontFirst.slice(row * perRow, (row + 1) * perRow);
    members.sort((a, b) => along(a, right) - along(b, right));
    const forward = ((rows - 1) / 2 - row) * UNIT_GAP;
    members.forEach((unit, i) => {
      const aside = (i - (members.length - 1) / 2) * UNIT_GAP;
      placed.push([unit.id, {
        x: x + right.x * aside + ahead.x * forward,
        y: y + right.y * aside + ahead.y * forward,
        facing: rotation,
      }]);
    });
  }
  return placed;
}

// Where every unit goes. Later orders start from the places that earlier ones gave.
function planDeployment(state, orders) {
  const places = new Map();
  const straightAhead = Math.atan2(-state.deploy.dx, state.deploy.dy) * DEGREES;
  for (const order of orders) {
    const [who, kind, xText, yText, rotationText, rowsText] = words(order);
    const units = selectUnits(myUnits(state), who).map(unit => ({ ...unit, ...places.get(unit.id) }));
    if (!units.length) throw Error('nobody to place: ' + order);
    const x = toNumber(xText);
    const y = toNumber(yText);
    const rotation = rotationText === undefined ? straightAhead : toNumber(rotationText);

    let placed;
    if (kind === 'at') placed = placeInShape(units, x, y, rotation);
    else if (kind === 'line') placed = placeInRows(units, x, y, rotation, toNumber(rowsText ?? 1));
    else throw Error(`unknown: ${order}. Use WHO at X Y [ROT] or WHO line X Y [ROT] [ROWS]`);
    for (const [id, place] of placed) places.set(id, place);
  }
  return places;
}

async function sendDeployment(state, orders) {
  let places;
  try {
    places = planDeployment(state, orders);
  } catch (error) {
    console.log('!!', error.message);
    return;
  }
  const list = [...places].map(([id, { x, y, facing }]) => [id, x.toFixed(3), y.toFixed(3), round1(facing)].join(','));
  const answer = await sendOrders(['deploy ' + list.join(';')]);
  const after = await getState();

  if (answer.error || answer.errors?.length) {
    let why = answer.error;
    if (!why) {
      why = answer.errors.slice(0, MOST_ERRORS).join(' | ');
      if (answer.errors.length > MOST_ERRORS) why += ` | and ${answer.errors.length - MOST_ERRORS} more`;
    }
    console.log('!! nothing was moved: ' + why);
  } else {
    const placedUnits = myUnits(after).filter(unit => places.has(unit.id));
    const shifts = placedUnits.map(unit => distance(unit, places.get(unit.id))).filter(shift => shift > 0.3);
    console.log(`placed ${answer.ok} units` + (shifts.length
      ? `; the game shifted ${shifts.length} of them to free ground, by up to ${round1(Math.max(...shifts))}`
      : ', all where I wanted them'));
    commandLog.orders = orders.map(order => 'deploy ' + order);
    commandLog.ot = after.time;
    commandLog.or = Date.now();
  }
  showField(after);
}

async function deploy(orders) {
  const state = await getState();
  if (!state.deploy) {
    console.log(state.phase === 'deployment'
      ? 'not yet: the human is still placing their camp. Run await deploy'
      : status(state) + '\ntoo late or no battle: armies can only be placed before the human starts the battle');
    return;
  }
  if (orders.length) return sendDeployment(state, orders);

  showField(state);
  const { x, y, dx, dy } = state.deploy;
  const rotation = Math.atan2(-dx, dy) * DEGREES;
  console.log(`FRONT EDGE of my deployment area: through ${round1(x)},${round1(y)}, my army must stay behind it. `
    + `The other army is on the far side, towards ${round1(dx)},${round1(dy)} `
    + `(rotation ${round1(rotation <= -179.95 ? 180 : rotation)}). Nothing is known of how it is drawn up.`);
  const ground = await loadGround(state);
  if (ground) showMap(state, ground, true);
}

// ---- talking to the human

// Shows a line on the human's screen. Problems are only printed, so a taunt never stops an order.
async function say(text) {
  const line = String(text).replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!line) return;
  const refusal = speaking(line);
  if (refusal) return console.log(`not shown on screen: ${refusal}. Say it another way`);
  commandLog.say = line;
  const answer = await sendOrders(['say ' + line]).catch(() => ({ error: 'no answer' }));
  if (answer.ok) console.log(`said on screen: "${line}"`);
  else console.log('not shown on screen: ' + (answer.error || answer.errors?.join(' | ') || 'no answer'));
}

module.exports = { translate, warnBlocked, report, deploy, say };
