// After a battle: writes the replay page and measures how fast the commander reacted.
const fs = require('fs');
const path = require('path');
const { hearing } = require('../guard.js');
const { KIT, get, recordingsDir, logFile } = require('./game.js');
const { round1 } = require('./units.js');

// The lines that saveCommandLog() in game.js wrote. The names of the fields are explained there.
function readCommandLog(battleId) {
  let text;
  try {
    text = fs.readFileSync(logFile(battleId), 'utf8');
  } catch {
    return []; // nobody gave a command in this battle
  }
  const entries = [];
  for (const line of text.split('\n')) {
    try {
      entries.push(JSON.parse(line));
    } catch {
      // an empty or half-written line
    }
  }
  return entries.filter(Boolean);
}

function pageName(date) {
  const two = number => String(number).padStart(2, '0');
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return `battle-${day}-${two(date.getHours())}${two(date.getMinutes())}`;
}

async function saveReplay() {
  let recording;
  try {
    recording = await get('/replay', 20000);
  } catch {
    return { error: 'the game is not running' };
  }
  if (!recording.frames) return { error: recording.error || 'no recording' };

  const log = readCommandLog(recording.id);
  const started = new Date(log[0]?.r0 || Date.now());
  const name = pageName(started);
  const stats = measureReactions(log);
  const data = {
    ...recording,
    log: log.map(({ c, r0, r1, t0, t1, ot, orders, say, alarms }) => ({ c, r0, r1, t0, t1, ot, orders, say, alarms })),
    stats,
    name,
    as: log.findLast(entry => entry.as)?.as || 'the AI',
    day: started.toDateString(),
  };
  // An AI may read the page later, so chat is filtered here too.
  if (Array.isArray(data.talk)) data.talk = data.talk.map(([time, text]) => [time, hearing(text) ?? '(held back)']);
  if (data.ground?.rgba) {
    const { x0, y0, size, res, rgba } = data.ground;
    data.ground = { x0, y0, size, res, rgba };
  }

  const template = fs.readFileSync(path.join(KIT, 'replay-template.html'), 'utf8');
  const json = JSON.stringify(data).replace(/</g, '\\u003c'); // so that no text can close the script tag
  const file = path.join(recordingsDir, name + '.html');
  fs.mkdirSync(recordingsDir, { recursive: true });
  fs.writeFileSync(file, template.replace('/*DATA*/null', () => json));
  return { file, stats, id: recording.id };
}

// ---- reaction times

const isDeployment = entry => /^deploy/.test(entry.orders?.[0] || '');

function median(values) {
  if (!values.length) return null;
  const middle = [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return +middle.toFixed(1);
}

// Thinking = from the end of one command, when the commander has read the field, to the start of the next with orders.
// Reacting = from an alarm to the first order sent after it. Both in real seconds and in game seconds.
function measureReactions(log) {
  const commands = log
    .filter(entry => entry.t1 !== undefined && entry.c !== 'march' && entry.c !== 'await')
    .sort((a, b) => a.r0 - b.r0);
  const decisions = commands.filter(entry => entry.orders?.length && entry.ot !== undefined && !isDeployment(entry));

  const thinking = [];
  commands.forEach((entry, i) => {
    const previous = commands[i - 1];
    if (!previous || !entry.orders?.length || isDeployment(entry) || isDeployment(previous)) return;
    if (!(entry.speed > 0 && previous.speed > 0)) return; // paused
    thinking.push({ real: (entry.r0 - previous.r1) / 1000, game: entry.t0 - previous.t1 });
  });

  const reactions = [];
  let alarms = 0;
  for (const entry of commands) {
    const alarm = entry.alarms?.find(([, , hot, text]) => hot && !/PAUSED|PHASE|SIGHTED/.test(text));
    if (!alarm) continue;
    alarms++;
    const [t, realTime, , text] = alarm;
    const answer = decisions.find(decision => decision.or >= realTime);
    if (answer) reactions.push({ t, text, game: answer.ot - t, real: (answer.or - realTime) / 1000 });
  }
  reactions.sort((a, b) => b.game - a.game);

  return {
    orders: decisions.reduce((total, entry) => total + entry.orders.length, 0),
    decisions: decisions.length,
    thinkReal: median(thinking.map(time => time.real)),
    thinkGame: median(thinking.map(time => time.game)),
    reactReal: median(reactions.map(time => time.real)),
    reactGame: median(reactions.map(time => time.game)),
    slowest: reactions[0] || null,
    alarms,
  };
}

function printStats(stats) {
  const times = (real, game) => real === null ? 'not measured' : `${real} s of real time, ${game} s in the game`;
  console.log(`orders: ${stats.orders} in ${stats.decisions} decisions`);
  console.log(`thinking before an order (median): ${times(stats.thinkReal, stats.thinkGame)}`);
  console.log(`from an alarm to the next order (median of ${stats.alarms} reports): ${times(stats.reactReal, stats.reactGame)}`);
  if (stats.slowest) {
    console.log(`slowest: ${round1(stats.slowest.game)} s in the game after "${stats.slowest.text.slice(0, 90)}"`);
  }
}

module.exports = { saveReplay, printStats };
