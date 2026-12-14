'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {shanghaiNow} = require('./market-forecast');
const {RELEASE_MINUTE} = require('./forecast-morning');
const {premarketDecision, openingDecision, evaluate} = require('./forecast-selection');

const {preComparison, atOpen, directions, comparisonSummary} = require('./forecast-comparison');

const PRE_CUTOFF = 9 * 60 + 15;
const OPEN_MINUTE = 9 * 60 + 26;
const LAST_CAPTURE = 10 * 60;

async function read(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Publish a complete, immutable record even when the timer and dashboard race.
async function freeze(file, value) {
  await fs.mkdir(path.dirname(file), {recursive: true, mode: 0o700});
  const temp = file + '.' + randomUUID();
  await fs.writeFile(temp, JSON.stringify(value), {mode: 0o600, flag: 'wx'});
  try {
    await fs.link(temp, file);
    return value;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return await read(file);
  } finally {
    await fs.unlink(temp);
  }
}

function createSelectionArchive({dataDir, now, loadForecast, loadQuote, loadScores}) {
  const dir = path.join(dataDir, 'forecast-selection-v1');
  const filename = (date, stage) => path.join(dir, date + '-' + stage + '.json');

  async function capture() {
    const local = shanghaiNow(now());
    const {date, minutes} = local;
    if (['Sat', 'Sun'].includes(local.weekday) || minutes < RELEASE_MINUTE) return {};
    const preFile = filename(date, 'pre');
    let pre = await read(preFile);
    if (!pre && minutes < PRE_CUTOFF) {
      const forecast = await loadForecast(local);
      const model = forecast.premarketV2;
      const signal = model?.signal;
      const scores = {};
      let lightWeight;
      if (signal?.date === date && loadScores) {
        try {
          const {stats, nextLightWeight} = await loadScores(forecast);
          lightWeight = nextLightWeight;
          for (const [key, {hits, count}] of Object.entries(stats)) scores[key] = {hits, count};
        } catch (error) {
          // Still freeze the direction if the historical worker is temporarily unavailable.
          console.error('[盘前历史排名]', error.message);
        }
      }
      const at = now();
      const stamp = shanghaiNow(at);
      if (signal?.date === date && stamp.date === date && stamp.minutes >= RELEASE_MINUTE &&
          stamp.minutes < PRE_CUTOFF && Number.isFinite(signal.probUp)) {
        const values = Object.fromEntries(model.topContributors.map(item => [item.key, item.value]));
        const decision = premarketDecision(signal.probUp, values, signal.hasIntraday, signal.estimatedReturn, signal.moves, signal.baseOnly);
        pre = await freeze(preFile, {date, at, scores, ...decision,
          imputed: signal.imputed ?? null, ...preComparison(signal.probUp, signal, lightWeight)});
      }
    }
    if (!pre || minutes < OPEN_MINUTE) return {pre};
    const openFile = filename(date, 'open');
    let open = await read(openFile);
    if (!open && minutes < LAST_CAPTURE) {
      const quote = await loadQuote().catch(() => null);
      const at = now();
      const stamp = shanghaiNow(at);
      const quoteTime = Date.parse(quote?.time?.replace(' ', 'T') + '+08:00');
      const earliest = Date.parse(date + 'T09:25:00+08:00');
      if (quoteTime >= earliest && quoteTime <= at && stamp.date === date && stamp.minutes < LAST_CAPTURE) {
        const decision = openingDecision(pre.direction, quote.open, quote.previous, pre.check?.gapThreshold);
        if (decision) open = await freeze(openFile, {date, at, ...decision, ...atOpen(pre, decision.gap)});
      }
    }
    return {pre, open};
  }

  async function settled(rows) {
    const files = await fs.readdir(dir).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const names = new Set(files);
    const days = [];
    for (const row of rows) {
      if (!names.has(row.date + '-pre.json')) continue;
      const pre = await read(filename(row.date, 'pre'));
      const open = await read(filename(row.date, 'open'));
      if (pre) days.push({pre, open, row});
    }
    const comparison = comparisonSummary(days.map(({pre, open, row}) => ({
      date:row.date, change:row.close - row.previous, ...directions(pre, open),
    })));
    return {...evaluate(days), comparison};
  }

  return {capture, settled};
}

module.exports = {createSelectionArchive, PRE_CUTOFF, OPEN_MINUTE, LAST_CAPTURE};
