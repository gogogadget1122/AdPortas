// Waits with open eyes: compares the field with the last look and reports what changed.
// The last look is kept in a temporary file, so that nothing is missed between two commands.
const fs = require('fs');
const { commandLog, tempFile, readJson, sleep, getState, chatEndsWait } = require('./game.js');
const {
  EXHAUSTED, distance, round1, centre, myUnits, foesInSight, byLegion, closestPair, clusters, countTypes,
} = require('./units.js');
const { sideOf, describeSide, activity } = require('./view.js');

const NEAR = 6; // an opposing unit this close to a legion is closing in
const NEAR_GENERAL = 4; // the same for my general
const AROUND = 8; // how far away a unit beside or behind mine is still reported
const QUIET = 60; // game seconds before the same alarm sounds again
const LONG_AGO = -999;

const RANK = { URGENT: 0, FIGHT: 1, SIGHTING: 2, NOTE: 3 }; // urgent = my general, command, the phase or a pause
const snapshotFile = tempFile('field');
const notRouting = units => units.filter(unit => !unit.routing);
const idsOf = units => units.map(unit => unit.id);

// ---- one look at the field

// Seconds until a foe that moves with this velocity reaches the unit, or 0 if it is not heading for it.
function secondsToReach(foe, velocity, unit, limit) {
  const away = distance(foe, unit);
  const speed = Math.hypot(velocity.x, velocity.y);
  if (speed < 0.25 || away <= 1.5 || away / speed > limit) return 0;
  const straightness = (velocity.x * (unit.x - foe.x) + velocity.y * (unit.y - foe.y)) / away / speed;
  return straightness > 0.8 ? away / speed : 0;
}

// Opposing units not in melee that head straight for one of mine, judged by their movement over the last seconds.
function findCharges(foes, mine, general, earlier, time) {
  const seconds = earlier ? time - earlier.time : 0;
  if (seconds < 2 || seconds > 30) return [];
  const charges = [];
  for (const foe of foes) {
    const before = earlier.positions[foe.id];
    if (!before || foe.combat || foe.routing) continue;
    const pair = closestPair([foe], notRouting(mine));
    if (!pair) continue;
    const velocity = { x: (foe.x - before[0]) / seconds, y: (foe.y - before[1]) / seconds };

    if (general && !general.combat && distance(foe, general) < 14) {
      const arrival = secondsToReach(foe, velocity, general, 30);
      if (arrival) charges.push({ id: foe.id, legion: foe.legion, at: 'HQ', arrival });
    }
    if (pair.distance < 10) {
      const arrival = secondsToReach(foe, velocity, pair.other, 20);
      if (arrival) charges.push({ id: foe.id, legion: foe.legion, at: 'L' + pair.other.legion, arrival });
    }
  }
  return charges;
}

function lookAtLegions(mine, foes, time, previous) {
  const legions = {};
  for (const [id, units] of byLegion(mine)) {
    const pair = closestPair(units, notRouting(foes));
    const before = previous?.legions[id] || {};
    const legion = {
      fighting: units.filter(unit => unit.combat).length,
      nearest: pair ? pair.distance : 99,
      foeLegion: pair ? pair.other.legion : -1,
      foeClass: pair ? pair.other.cls : '',
    };
    legion.lastFought = legion.fighting ? time : before.lastFought ?? LONG_AGO;
    legion.lastClose = legion.nearest < NEAR ? time : before.lastClose ?? LONG_AGO;
    legions[id] = legion;
  }
  return legions;
}

// Opposing units on the move away from the main body of their legion.
function findApart(foes) {
  const apart = {};
  for (const [, units] of byLegion(notRouting(foes))) {
    for (const unit of clusters(units).slice(1).flat()) {
      if (unit.moving && !unit.combat) apart[unit.id] = 1;
    }
  }
  return apart;
}

function findAround(foes, mine) {
  const around = {};
  for (const foe of notRouting(foes)) {
    const position = sideOf(foe, mine);
    const inFront = position?.side === 'front';
    if (position && position.distance < AROUND && !inFront) {
      around[foe.id] = position.side === 'behind' ? 'behind' : 'beside';
    }
    // The game's own judgement. It also names units that are only off to one side.
    if (foe.behind && !inFront) around[foe.id] = 'behind my lines';
  }
  return around;
}

function takeSnapshot(state, previous) {
  const mine = myUnits(state);
  const foes = foesInSight(state);
  const general = mine.find(unit => unit.hq);
  const generalPair = general && closestPair([general], notRouting(foes));
  const fighting = mine.filter(unit => unit.combat).length;

  // Movement is measured against a look a few seconds back, because one second is too short to tell.
  let earlier = null;
  if (previous) {
    earlier = previous.earlier && state.time - previous.earlier.time < 6
      ? previous.earlier
      : { time: previous.time, positions: previous.positions };
  }
  return {
    time: state.time,
    phase: state.phase,
    speed: state.timeScale,
    controlled: state.controlled,
    earlier,
    positions: Object.fromEntries(foes.map(foe => [foe.id, [+foe.x.toFixed(2), +foe.y.toFixed(2)]])),
    toldAt: previous?.toldAt || {}, // when each alarm last sounded

    hasGeneral: !!general,
    generalFights: !!general?.combat,
    generalNearest: generalPair ? generalPair.distance : 99,
    generalFoe: generalPair ? generalPair.other.legion : -1,

    legions: lookAtLegions(mine, foes, state.time, previous),
    legionOf: Object.fromEntries(mine.map(unit => [unit.id, unit.legion])),
    mine: idsOf(mine),
    routing: idsOf(mine.filter(unit => unit.routing)),
    tired: idsOf(mine.filter(unit => unit.stamina < EXHAUSTED)),
    bigMelee: mine.length > 0 && fighting / mine.length >= 0.25,

    foeLegions: byLegion(foes).map(([id, units]) => ({ id, size: units.length, at: centre(units) })),
    foesRouting: idsOf(foes.filter(foe => foe.routing)),
    apart: findApart(foes),
    around: findAround(foes, mine),
    charges: findCharges(foes, mine, general, earlier, state.time),
  };
}

// The last command's look, unless it is too old or from another phase.
function loadSnapshot(state) {
  const saved = readJson(snapshotFile);
  const usable = saved && saved.phase === state.phase && state.time >= saved.time && state.time - saved.time < 180;
  return usable ? saved : takeSnapshot(state);
}

function saveSnapshot(snapshot) {
  try {
    fs.writeFileSync(snapshotFile, JSON.stringify(snapshot));
  } catch {
    // the next command then starts with a fresh look
  }
}

// ---- what changed between two looks

// The legion of every unit of mine seen during this command, so that units already gone can still be named.
const knownLegions = {};
function listByLegion(ids) {
  const legions = {};
  for (const id of ids) (legions[knownLegions[id]] ||= []).push(id);
  return Object.entries(legions).map(([legion, units]) => `L${legion}: U${units.join(',')}`).join('; ');
}

// Compares two looks and returns events: { hot, rank, key, text, ids, retell }. Only changes count, never standing conditions.
// Hot events end the wait. Events with the same key become one line: retell(ids) writes the text for all of them together.
function findEvents(before, now, state) {
  const events = [];
  const add = (hot, rank, text) => events.push({ hot, rank, key: text, text });
  const addUnits = (hot, rank, key, ids, retell) => {
    if (ids.length) events.push({ hot, rank, key, text: retell(ids), ids, retell });
  };

  if (before.phase !== now.phase) add(true, RANK.URGENT, `PHASE ${before.phase} -> ${now.phase}`);
  if (before.speed !== now.speed) {
    if (now.speed === 0) add(true, RANK.URGENT, 'PAUSED by the human');
    else add(false, RANK.NOTE, `SPEED ${now.speed}x`);
  }
  if (now.phase !== 'active') return events;

  const mine = myUnits(state);
  const foes = foesInSight(state);
  Object.assign(knownLegions, before.legionOf, now.legionOf);
  const toldRecently = key => now.time - now.toldAt[key] < QUIET;
  const markTold = key => { now.toldAt[key] = now.time; };
  const foesWith = ids => foes.filter(foe => ids.includes(foe.id));
  const closestToMe = units => closestPair(units, notRouting(mine))?.unit || units[0];
  const describe = units => {
    const closest = closestToMe(units);
    return `${countTypes(units)} @${round1(closest.x)},${round1(closest.y)} ${activity(closest, state, now)}, `
      + describeSide(sideOf(closest, mine));
  };

  addGeneralEvents();
  addCharges();
  addContacts();
  addSingleUnits();
  addSightings();
  addLosses();
  return events;

  function addGeneralEvents() {
    if (before.controlled && !now.controlled) add(true, RANK.URGENT, 'COMMAND LOST: run start');
    if (before.hasGeneral && !now.hasGeneral) add(true, RANK.URGENT, 'MY GENERAL IS GONE');
    if (now.generalFights && !before.generalFights) {
      add(true, RANK.URGENT, 'MY GENERAL IS IN MELEE');
    } else if (now.generalNearest < NEAR_GENERAL && before.generalNearest >= NEAR_GENERAL) {
      add(true, RANK.URGENT, `HQ THREATENED by E${now.generalFoe} at ${round1(now.generalNearest)}`);
    }
  }

  // One line per opposing legion and target, when three or more of its units charge it.
  // For my general, one mounted unit is enough.
  function addCharges() {
    const groups = new Map();
    for (const charge of now.charges || []) {
      const key = `come${charge.legion}>${charge.at}`;
      groups.set(key, [...(groups.get(key) || []), charge]);
    }
    for (const [key, charges] of groups) {
      const { legion, at } = charges[0];
      const riders = foesWith(charges.map(charge => charge.id));
      const atGeneral = at === 'HQ';
      const enough = charges.length >= 3 || (atGeneral && riders.some(foe => foe.cls === 'cav'));
      if (!enough || toldRecently(key)) continue;
      markTold(key);
      const closest = closestToMe(riders);
      const seconds = Math.round(Math.min(...charges.map(charge => charge.arrival)));
      add(true, atGeneral ? RANK.URGENT : RANK.FIGHT,
        `${atGeneral ? 'HQ THREATENED: riding at my general' : `INCOMING on ${at}`}: E${legion} ${countTypes(riders)}`
        + ` @${round1(closest.x)},${round1(closest.y)}, about ${seconds}s away, ${describeSide(sideOf(closest, mine))}`);
    }
  }

  function addContacts() {
    for (const [id, legion] of Object.entries(now.legions)) {
      const was = before.legions[id];
      if (!was) continue;
      if (legion.fighting && !was.fighting && now.time - was.lastFought > QUIET) {
        add(true, RANK.FIGHT, `CONTACT L${id} with E${legion.foeLegion}, ${legion.fighting} units in melee`);
      } else if (!legion.fighting && legion.nearest < NEAR && was.nearest >= NEAR && now.time - was.lastClose > QUIET) {
        const cavalry = legion.foeClass === 'cav' ? 'CAVALRY ' : '';
        add(true, RANK.FIGHT, `CLOSING ${cavalry}E${legion.foeLegion} is ${round1(legion.nearest)} from L${id}`);
      }
    }
  }

  // Single units: reported when one leaves its legion, and again when it gets beside or behind mine.
  function addSingleUnits() {
    const aroundKey = foe => foe.id + now.around[foe.id];
    const apartKey = foe => foe.id + 'apart';
    const isNew = (foe, current, old, key) => current[foe.id] && current[foe.id] !== old?.[foe.id] && !toldRecently(key(foe));
    const around = foes.filter(foe => isNew(foe, now.around, before.around, aroundKey));
    const apart = foes.filter(foe => isNew(foe, now.apart, before.apart, apartKey) && !around.includes(foe));
    around.forEach(foe => markTold(aroundKey(foe)));
    apart.forEach(foe => markTold(apartKey(foe)));

    if (now.bigMelee) {
      addMeleeNotes(around, apart);
      return;
    }
    for (const side of ['behind my lines', 'behind', 'beside']) {
      addGroup(side.toUpperCase(), around.filter(foe => now.around[foe.id] === side));
    }
    addGroup('APART', apart);
  }

  function addGroup(name, units) {
    for (const [legion, members] of byLegion(units)) {
      addUnits(true, RANK.SIGHTING, name + legion, idsOf(members), ids => {
        const label = `${name} E${legion} U${ids.join(',')}`;
        const inSight = foesWith(ids);
        return inSight.length ? `${label} ${describe(inSight)}` : label;
      });
    }
  }

  // In a big melee units shift around all the time, so that becomes one note per legion and does not end the wait.
  // Mounted units that ride off or get behind mine still do, at most once per legion in QUIET seconds.
  function addMeleeNotes(around, apart) {
    const away = [...around.filter(foe => now.around[foe.id] !== 'beside'), ...apart];
    const riders = away.filter(foe => foe.cls === 'cav' && !foe.combat && !toldRecently('riders' + foe.legion));
    for (const [legion, units] of byLegion(riders)) {
      markTold('riders' + legion);
      add(true, RANK.SIGHTING, `RIDERS E${legion} U${idsOf(units).join(',')} ${describe(units)}`);
    }

    const others = [...around, ...apart].filter(foe => !riders.includes(foe));
    for (const [legion, units] of byLegion(others)) {
      addUnits(false, RANK.NOTE, 'around' + legion, idsOf(units), ids => {
        const sides = foesWith(ids).map(foe => now.around[foe.id]);
        const behind = sides.filter(side => side === 'behind' || side === 'behind my lines').length;
        const beside = sides.filter(side => side === 'beside').length;
        const parts = [behind && `${behind} behind`, beside && `${beside} beside`].filter(Boolean);
        return `AROUND E${legion}: ${ids.length} units shifted${parts.length ? ', now ' + parts.join(', ') : ''} my nearest units`;
      });
    }
  }

  function addSightings() {
    const seenBefore = before.foeLegions.map(legion => legion.id);
    const seenNow = now.foeLegions.map(legion => legion.id);
    for (const { id, size, at } of now.foeLegions) {
      if (seenBefore.includes(id)) continue;
      add(true, RANK.SIGHTING, `SIGHTED E${id}, ${size} units at ${round1(at.x)},${round1(at.y)}`);
    }
    for (const id of seenBefore) {
      if (!seenNow.includes(id)) add(false, RANK.NOTE, `E${id} no longer in sight`);
    }
  }

  function addLosses() {
    const newIn = (current, old) => current.filter(id => !old.includes(id));
    addUnits(true, RANK.FIGHT, 'rout', newIn(now.routing, before.routing), ids => `ROUTING mine ${listByLegion(ids)}`);
    addUnits(false, RANK.NOTE, 'lost', newIn(before.mine, now.mine), ids => `LOST ${listByLegion(ids)}`);
    addUnits(false, RANK.NOTE, 'tired', newIn(now.tired, before.tired), ids => `EXHAUSTED ${listByLegion(ids)}`);
    addUnits(false, RANK.NOTE, 'foerout', newIn(now.foesRouting, before.foesRouting),
      ids => `ENEMY ROUTING ${ids.length} units`);
  }
}

// ---- the wait itself

function printEvents(events) {
  const sorted = [...events].sort((a, b) => a.rank - b.rank || a.time - b.time);
  for (const { time, realTime, hot, rank, text } of sorted) {
    (commandLog.alarms ||= []).push([time, realTime, hot, text]);
    const mark = !hot ? '-' : rank === RANK.URGENT ? '!!!' : '!';
    console.log(`${mark} t=${Math.round(time)} ${text}`);
  }
}

// Looks once a second. Stops soon after the first important change, but never within `least` seconds, so that one report
// covers a whole burst of them.
async function watch(seconds, stopEarly = true, least = 5) {
  const started = Date.now();
  const elapsed = () => (Date.now() - started) / 1000;
  const reported = new Map();
  let before = null;
  let urgent = false;
  let failures = 0;

  while (true) {
    let state;
    try {
      state = await getState();
      failures = 0;
    } catch (error) {
      failures++;
      if (failures > 3) {
        printEvents(reported.values());
        throw error;
      }
      await sleep(1000);
      continue;
    }

    before ||= loadSnapshot(state);
    const now = takeSnapshot(state, before);
    for (const event of findEvents(before, now, state)) {
      const known = reported.get(event.key);
      if (!known) {
        reported.set(event.key, { ...event, time: state.time, realTime: Date.now() });
      } else if (event.ids) {
        known.ids = [...new Set([...known.ids, ...event.ids])];
        known.text = event.retell(known.ids);
        known.hot ||= event.hot;
      }
      urgent ||= event.hot;
    }
    before = now;
    saveSnapshot(now);

    const battleOver = state.phase === 'menu' || state.phase === 'finished';
    const interrupted = stopEarly && (urgent || chatEndsWait()) && elapsed() >= Math.min(least, seconds);
    if (elapsed() >= seconds || battleOver || interrupted) {
      printEvents(reported.values());
      return state;
    }
    await sleep(Math.min(1000, Math.max(50, (seconds - elapsed()) * 1000)));
  }
}

module.exports = { watch };
