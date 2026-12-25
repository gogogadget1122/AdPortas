// Everything that prints the field: the list, the short list and the maps. Plain facts, never advice.
const { tempFile, readJson, isLive, isFieldVisible } = require('./game.js');
const {
  EXHAUSTED, distance, round1, sum, centre, myUnits, foesInSight, foesOutOfSight,
  byLegion, closestPair, clusters, countTypes,
} = require('./units.js');

const RESULTS = { me: 'YOU WON', them: 'YOU LOST', nobody: 'DRAW' };
const DIRECTIONS = ['east', 'north-east', 'north', 'north-west', 'west', 'south-west', 'south', 'south-east'];
const SHORT_TYPES = {
  lightInfantry: 'light', mediumInfantry: 'medium', heavyInfantry: 'heavy',
  lightCavalry: 'ltcav', mediumCavalry: 'medcav', heavyCavalry: 'hvcav',
};

const notRouting = units => units.filter(unit => !unit.routing);
const count = (units, test) => units.filter(test).length;
const average = (units, field) => Math.round(sum(units, field) / units.length);
const place = point => `${round1(point.x)},${round1(point.y)}`;

// ---- the first line: phase, speed and whether orders count

function status(state) {
  if (state.phase === 'menu') return 'phase=menu: no battle is open';
  let text = `phase=${state.phase} speed=${state.timeScale}x`;
  if (state.realSpeed > 0 && state.timeScale > 1 && state.realSpeed < 0.8 * state.timeScale) {
    text += ` (real speed ${round1(state.realSpeed)}x at ${Math.round(state.fps)} fps)`;
  }
  if (state.phase === 'finished') {
    text += ` result=${RESULTS[state.winner] || 'not reported by the game'}`;
    return state.endReason ? `${text} (${state.endReason})` : text;
  }
  if (state.phase === 'active') return `${text} command=${state.controlled}`;
  if (state.deploy) {
    return text + ' my army is on the field and can be placed with deploy, until the human starts the battle';
  }
  text += ` orders blocked: ${state.blocked || 'still marching out of camp'}`;
  return text + marchProgress(state.march);
}

function marchProgress(march) {
  if (!march || !march.walking) return '';
  const { walking, halted, total, inCamp, seconds } = march;
  let text = ` | ${halted} of ${total} units halted in line, ${walking.length} walking, ${inCamp} yet to leave camp, `
    + `${Math.round(seconds)}s of game time so far`;
  if (walking.length && walking.length <= 5 && !inCamp) text += `, waiting for U${walking.join(',')}`;
  return text;
}

// ---- single units

// Which side of my nearest unit an opposing unit is on, seen from the way my unit faces.
function sideOf(foe, mine) {
  const pair = closestPair([foe], notRouting(mine));
  if (!pair) return null;
  const unit = pair.other;
  const facing = unit.facing * Math.PI / 180;
  const ahead = { x: -Math.sin(facing), y: Math.cos(facing) };
  const dx = foe.x - unit.x;
  const dy = foe.y - unit.y;
  const angle = Math.atan2(ahead.x * dy - ahead.y * dx, ahead.x * dx + ahead.y * dy) * 180 / Math.PI;

  let side = angle > 0 ? 'left of' : 'right of';
  if (Math.abs(angle) < 70) side = 'front';
  else if (Math.abs(angle) > 125) side = 'behind';
  return { distance: pair.distance, unit, side };
}

function describeSide(position) {
  if (!position) return '';
  const side = position.side === 'front' ? 'in front of' : position.side;
  return `${round1(position.distance)} ${side} L${position.unit.legion} U${position.unit.id}`;
}

// What watch.js saw last. Used to tell how units have moved since.
const lastSnapshot = () => readJson(tempFile('field'));

// Movement over the last few seconds, from positions seen by earlier commands.
function motion(unit, state, snapshot) {
  const sightings = snapshot ? [snapshot.earlier, snapshot] : [];
  for (const sighting of sightings) {
    if (!sighting || !sighting.positions) continue;
    const seconds = state.time - sighting.time;
    const before = sighting.positions[unit.id];
    if (seconds < 2 || seconds > 30 || !before) continue;
    const dx = unit.x - before[0];
    const dy = unit.y - before[1];
    const speed = Math.hypot(dx, dy) / seconds;
    if (speed < 0.05) return 'standing';
    const eighth = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
    return `going ${DIRECTIONS[(eighth + 8) % 8]} at ${speed.toFixed(2)}/s`;
  }
  return unit.moving ? 'moving' : 'standing';
}

function activity(unit, state, snapshot) {
  let text;
  if (unit.routing) text = 'routing';
  else if (unit.combat) text = 'in melee';
  else text = motion(unit, state, snapshot);
  if (unit.behind) text += unit.mine ? ', BEHIND THEIR LINES' : ', BEHIND MY LINES';
  return text;
}

function describeLand(units) {
  const forest = count(units, unit => unit.forest);
  const water = count(units, unit => unit.water);
  return ` h=${average(units, 'height')}` + (forest ? ` forest=${forest}` : '') + (water ? ` water=${water}` : '');
}

// ---- look: every legion with full detail

function legionLine(id, units, others, isMine) {
  const steady = notRouting(units);
  const main = steady.length ? steady : units;
  const xs = units.map(unit => unit.x);
  const general = isMine && units.some(unit => unit.hq) ? '(HQ)' : '';
  const nearest = closestPair(units, others);

  let line = ` ${isMine ? 'L' : 'E'}${id}${general} @${place(centre(main))}`
    + ` x[${round1(Math.min(...xs))}..${round1(Math.max(...xs))}] ${countTypes(units)}`
    + ` men=${Math.trunc(sum(units, 'soldiers'))}${describeLand(main)}`
    + ` move=${count(units, unit => unit.moving && !unit.combat)}`
    + ` fight=${count(units, unit => unit.combat)}`
    + ` idle=${count(units, unit => !unit.moving && !unit.combat && !unit.routing)}`
    + ` rout=${count(units, unit => unit.routing)}`;
  if (isMine) {
    line += ` mor=${average(units, 'morale')} sta=${average(units, 'stamina')}`
      + ` tired=${count(units, unit => unit.stamina < EXHAUSTED)} ammo=${average(units, 'ammo')}`;
  }
  if (nearest) line += ` nearest=${isMine ? 'E' : 'L'}${nearest.other.legion}:${round1(nearest.distance)}`;
  return line;
}

function showField(state) {
  console.log(status(state));
  if (!isFieldVisible(state)) return;
  const mine = myUnits(state);
  const foes = foesInSight(state);
  const lost = foesOutOfSight(state);
  const snapshot = lastSnapshot();
  console.log(`t=${Math.round(state.time)} objective=${state.objective}`);

  console.log(`MINE ${mine.length} units, ${Math.round(sum(mine, 'soldiers'))} men`);
  for (const [id, units] of byLegion(mine)) console.log(legionLine(id, units, foes, true));

  console.log(`THEIRS in sight ${foes.length} units, ${Math.round(sum(foes, 'soldiers'))} men`);
  for (const [id, units] of byLegion(foes)) {
    console.log(legionLine(id, units, mine, false));
    for (const cluster of clusters(notRouting(units)).slice(1)) {
      const closest = closestPair(cluster, notRouting(mine))?.unit || cluster[0];
      console.log(`    apart: U${cluster.map(unit => unit.id).join(',')} ${countTypes(cluster)} @${place(closest)}`
        + ` ${activity(closest, state, snapshot)}, ${describeSide(sideOf(closest, mine))}`);
    }
  }

  if (lost.length) console.log('OUT OF SIGHT (last seen, may have moved, routed or died since)');
  for (const [id, units] of byLegion(lost)) {
    const ages = units.map(unit => unit.age).filter(age => age !== undefined);
    const ago = ages.length ? `, ${Math.round(Math.min(...ages))}-${Math.round(Math.max(...ages))}s ago` : '';
    console.log(` E${id} ${units.length} units near @${place(centre(units))}${ago}`);
  }
}

// ---- turn: one short line per legion. Zeros are left out.

function shortLegionLine(id, units, others, isMine) {
  const steady = notRouting(units);
  const general = isMine && units.some(unit => unit.hq) ? '(HQ)' : '';
  const nearest = closestPair(units, others);
  const part = (name, value) => value ? ` ${name}${value}` : '';

  let line = ` ${isMine ? 'L' : 'E'}${id}${general} @${place(centre(steady.length ? steady : units))}`
    + ` ${Math.trunc(sum(units, 'soldiers'))}m ${countTypes(units, SHORT_TYPES)} |`
    + part('fight', count(steady, unit => unit.combat))
    + part('move', count(steady, unit => unit.moving && !unit.combat))
    + part('idle', count(steady, unit => !unit.moving && !unit.combat))
    + part('ROUT', units.length - steady.length);
  if (isMine) {
    line += ` | mor${average(units, 'morale')} sta${average(units, 'stamina')}`
      + part('tired', count(units, unit => unit.stamina < EXHAUSTED))
      + part('ammo', average(units, 'ammo'));
  }
  line += part('water', count(units, unit => unit.water));
  if (nearest) line += ` | ${isMine ? 'E' : 'L'}${nearest.other.legion} ${round1(nearest.distance)}`;
  return line;
}

function showShort(state) {
  if (!isLive(state)) return console.log(status(state));
  console.log(`${status(state)} t=${Math.round(state.time)}`);
  const mine = myUnits(state);
  const foes = foesInSight(state);
  const lost = foesOutOfSight(state);

  console.log(`MINE ${mine.length}u ${Math.round(sum(mine, 'soldiers'))} men`);
  for (const [id, units] of byLegion(mine)) console.log(shortLegionLine(id, units, notRouting(foes), true));

  const lostLegions = byLegion(lost).map(([id, units]) => `E${id} x${units.length}`).join(' ');
  const unseen = lost.length ? ` (+${lost.length}u out of sight: ${lostLegions})` : '';
  console.log(`THEIRS ${foes.length}u ${Math.round(sum(foes, 'soldiers'))} men${unseen}`);
  for (const [id, units] of byLegion(foes)) console.log(shortLegionLine(id, units, notRouting(mine), false));
}

// ---- map and terrain: the field drawn with letters. North (+y) is up.

const MAP_COLUMNS = 99;
const MAP_ROWS = 78;
const FOE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWYZ';

// Where my legions are ordered to go: one point per legion, only for units with some way left.
function destinations(mine) {
  const marching = mine.filter(unit => !unit.combat && !unit.routing && unit.ox !== undefined
    && Math.hypot(unit.ox - unit.x, unit.oy - unit.y) > 1.5);
  return byLegion(marching).map(([, units]) => centre(units.map(unit => ({ x: unit.ox, y: unit.oy }))));
}

// While deploying: the front edge as a row of points, and a point some way ahead so that the ground there is drawn too.
function deploymentEdge(deploy, mine) {
  if (!deploy) return { edge: [], ahead: [] };
  const middle = centre(mine);
  const along = (middle.x - deploy.x) * deploy.dy - (middle.y - deploy.y) * deploy.dx;
  const half = Math.max(10, ...mine.map(unit => distance(unit, middle))) + 6;
  const edge = Array.from({ length: 160 }, (_, i) => {
    const offset = along - half + half * i / 79.5;
    return { x: deploy.x + deploy.dy * offset, y: deploy.y - deploy.dx * offset };
  });
  return { edge, ahead: [{ x: middle.x + deploy.dx * 45, y: middle.y + deploy.dy * 45 }] };
}

// An empty map that is just large enough for all points.
function makeGrid(points) {
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const left = Math.min(...xs);
  const top = Math.max(...ys);
  const width = Math.max(...xs) - left;
  const height = top - Math.min(...ys);
  const columnSize = Math.max(0.3, width / MAP_COLUMNS, height / MAP_ROWS);
  const rowSize = columnSize * 2; // letters are about twice as high as they are wide
  const columns = Math.floor(width / columnSize) + 1;
  const rows = Math.floor(height / rowSize) + 1;
  const cells = Array.from({ length: rows }, () => Array(columns).fill('.'));

  return {
    cells, rowSize, columns, rows,
    put(point, letter) {
      cells[Math.floor((top - point.y) / rowSize)][Math.floor((point.x - left) / columnSize)] = letter;
    },
    middleOf: (row, column) => [left + (column + 0.5) * columnSize, top - (row + 0.5) * rowSize],
    printRow(row) {
      console.log(`${round1(top - row * rowSize).padStart(6)} ${cells[row].join('')}`);
    },
    printScale() {
      console.log(`       x from ${round1(left)} to ${round1(left + (columns - 1) * columnSize)}, `
        + `one column = ${columnSize.toFixed(2)}, one row = ${rowSize.toFixed(2)}`);
    },
  };
}

// Fills the map with city, forest and water, and with heights 0-9 if wanted. Returns the lowest and highest ground.
function drawGround(grid, ground, withHeights) {
  const spots = grid.cells.map((cells, row) => cells.map((_, column) => ground.at(...grid.middleOf(row, column))));
  const heights = spots.flat().map(spot => spot.height);
  const lowest = heights.reduce((a, b) => Math.min(a, b));
  const highest = heights.reduce((a, b) => Math.max(a, b));
  spots.forEach((line, row) => line.forEach((spot, column) => {
    let letter = '.';
    if (spot.city) letter = '%';
    else if (spot.water) letter = '=';
    else if (spot.forest) letter = '*';
    else if (withHeights) letter = String(Math.min(9, Math.floor((spot.height - lowest) * 10 / (highest - lowest + 1))));
    grid.cells[row][column] = letter;
  }));
  return { lowest, highest };
}

// ground may be null, unless withHeights is set.
function showMap(state, ground, withHeights) {
  console.log(status(state));
  if (!isFieldVisible(state)) return;
  const mine = myUnits(state);
  const foes = foesInSight(state);
  const lost = foesOutOfSight(state);
  const goals = destinations(mine);
  const { edge, ahead } = deploymentEdge(state.deploy, mine);
  const grid = makeGrid([...mine, ...foes, ...lost, ...goals, ...edge, ...ahead]);
  const range = ground ? drawGround(grid, ground, withHeights) : null;
  edge.forEach(point => grid.put(point, '|'));

  if (withHeights) {
    for (const unit of foes) grid.put(unit, 'E');
    for (const unit of mine) grid.put(unit, unit.hq ? '@' : 'M');
    grid.cells.forEach((_, row) => grid.printRow(row));
    grid.printScale();
    console.log(`0-9 = height, from ${range.lowest} (0) to ${range.highest} (9)  * forest  = water  % city`
      + '  M mine  @ my general  E theirs in sight');
    return;
  }

  const myLegions = byLegion(mine).map(([id]) => id);
  const theirLegions = byLegion([...foes, ...lost]).map(([id]) => id);
  const myLetter = legion => legion < 10 ? String(legion) : '#';
  const theirLetter = legion => FOE_LETTERS[theirLegions.indexOf(legion) % FOE_LETTERS.length];

  for (const goal of goals) grid.put(goal, '+');
  for (const unit of lost) grid.put(unit, '?');
  for (const unit of foes) grid.put(unit, unit.routing ? '~' : theirLetter(unit.legion));
  for (const unit of mine) grid.put(unit, unit.routing ? '~' : unit.hq ? '@' : myLetter(unit.legion));

  let emptyRows = 0;
  grid.cells.forEach((cells, row) => {
    if (cells.every(letter => letter === '.')) {
      emptyRows++;
      return;
    }
    if (emptyRows) console.log(`       (${emptyRows} empty rows, ${round1(emptyRows * grid.rowSize)} deep)`);
    emptyRows = 0;
    grid.printRow(row);
  });
  grid.printScale();
  console.log(`mine: ${myLegions.map(id => `${myLetter(id)}=L${id}`).join(' ')} @=my general`
    + `  theirs: ${theirLegions.map(id => `${theirLetter(id)}=E${id}`).join(' ')}`
    + '  +=where a legion is ordered  ?=last seen  ~=routing'
    + (ground ? '  *=forest  ==water  %=city' : ''));
}

module.exports = {
  status, sideOf, describeSide, activity, describeLand, lastSnapshot, showField, showShort, showMap,
};
