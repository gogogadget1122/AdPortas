// Small helpers for lists of units: distances, grouping and choosing.

const EXHAUSTED = 15; // below this stamina a unit counts as tired
const CLUSTER_GAP = 2.5; // units of a legion further apart than this are separate clusters

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const round1 = value => (Math.round(value * 10) / 10).toString();
const sum = (units, field) => units.reduce((total, unit) => total + (unit[field] || 0), 0);

function centre(units) {
  return {
    x: units.reduce((total, unit) => total + unit.x, 0) / units.length,
    y: units.reduce((total, unit) => total + unit.y, 0) / units.length,
  };
}

const myUnits = state => state.units.filter(unit => unit.mine);
const foesInSight = state => state.units.filter(unit => !unit.mine && !unit.hidden);
const foesOutOfSight = state => state.units.filter(unit => !unit.mine && unit.hidden);

// Returns [legion number, units] pairs, sorted by legion number.
function byLegion(units) {
  const legions = new Map();
  for (const unit of units) {
    if (!legions.has(unit.legion)) legions.set(unit.legion, []);
    legions.get(unit.legion).push(unit);
  }
  return [...legions].sort((a, b) => a[0] - b[0]);
}

// The two units, one from each list, that are closest to each other. Null if a list is empty.
function closestPair(units, others) {
  let best = null;
  for (const unit of units) {
    for (const other of others) {
      const apart = distance(unit, other);
      if (!best || apart < best.distance) best = { distance: apart, unit, other };
    }
  }
  return best;
}

// Splits units into clusters of neighbours, largest first.
function clusters(units) {
  const left = new Set(units);
  const found = [];
  for (const start of units) {
    if (!left.delete(start)) continue;
    const cluster = [start];
    // The cluster grows while we walk through it, until no neighbour is left.
    for (const member of cluster) {
      for (const other of [...left]) {
        if (distance(member, other) < CLUSTER_GAP) {
          left.delete(other);
          cluster.push(other);
        }
      }
    }
    found.push(cluster);
  }
  return found.sort((a, b) => b.length - a.length);
}

// For example "8lightInfantry+2heavyCavalry".
function countTypes(units, shortNames = {}) {
  const counts = {};
  for (const unit of units) {
    const name = shortNames[unit.type] || unit.type;
    counts[name] = (counts[name] || 0) + 1;
  }
  return Object.entries(counts).map(([name, count]) => count + name).join('+');
}

// WHO as written in an order: L3, L1+L2, L3i (only its units not in melee) or U12,13.
function selectUnits(units, who) {
  return who.split('+').flatMap(part => {
    if (part[0] === 'U') {
      const ids = part.slice(1).split(',');
      return units.filter(unit => ids.includes(String(unit.id)));
    }
    const legion = parseInt(part.slice(1));
    const idleOnly = part.endsWith('i');
    return units.filter(unit => unit.legion === legion && !(idleOnly && unit.combat));
  });
}

module.exports = {
  EXHAUSTED, distance, round1, sum, centre, myUnits, foesInSight, foesOutOfSight,
  byLegion, closestPair, clusters, countTypes, selectUnits,
};
