'use strict';

const {FEATURE_KEYS, fitLogistic, estimateReturn, directionModels, predictWithBreakdown} = require('./forecast-premarket-v2');
const {WEIGHT_WINDOW, ensembleWindow, preComparison, atOpen, compareSessions} = require('./forecast-comparison');
const {Worker} = require('node:worker_threads');
const {createHash} = require('node:crypto');

const RULES = {
  probability: 0.60, gap: 0.5, strongGap: 1,
  returnThreshold: 0.35, strongReturn: 0.5, referenceMove: 0.75, openingMultiplier: 0.7,
};
const agreementKeys = ['ashrIntra', 'fxiIntra', 'ashrOvernightGap'];

function crossCheck(sign, estimate, moves, hasIntraday) {
  if (!moves || !Number.isFinite(moves.long) || moves.long <= 0 ||
      !Number.isFinite(moves.short) || moves.short <= 0) return null;
  const scale = Math.sqrt(moves.long / RULES.referenceMove);
  const threshold = RULES.returnThreshold * scale;
  const strongThreshold = RULES.strongReturn * scale;
  const valid = hasIntraday && Number.isFinite(estimate);
  return {
    estimate: valid ? estimate : null, threshold, strongThreshold,
    selected: valid ? sign * estimate >= threshold : null,
    strong: valid ? sign * estimate >= strongThreshold : null,
    gapThreshold: RULES.openingMultiplier * moves.short,
  };
}

function premarketDecision(probUp, values, hasIntraday, estimate, moves, baseOnly = false) {
  const sign = probUp >= 0.5 ? 1 : -1;
  if (baseOnly) return {
    probUp, direction: sign > 0 ? '偏涨' : '偏跌', baseOnly: true,
    selected: false, check: null, reason: '市场日期未对齐，仅用基础方向',
  };
  const confidence = Math.max(probUp, 1 - probUp);
  const agrees = hasIntraday && agreementKeys.every(key => sign * values[key] > 0);
  return {
    probUp,
    check: crossCheck(sign, estimate, moves, hasIntraday),
    direction: sign > 0 ? '偏涨' : '偏跌',
    selected: agrees && confidence >= RULES.probability,
    reason: !hasIntraday ? '缺少海外 ETF 开盘价' :
      confidence < RULES.probability ? '方向概率低于 60%' :
      agrees ? '三项海外信号同向' : '海外信号存在分歧',
  };
}

function openingDecision(direction, open, previous, gapThreshold) {
  if (![open, previous].every(value => Number.isFinite(value) && value > 0)) return null;
  const gap = (open - previous) * 100 / previous;
  const aligned = direction === '偏涨' ? gap : -gap;
  return {
    adaptive: Number.isFinite(gapThreshold) && gapThreshold > 0 ? aligned >= gapThreshold : null,
    gap, selected: aligned >= RULES.gap, strong: aligned >= RULES.strongGap,
    reason: Math.abs(gap) < RULES.gap ? '开盘偏离昨收不足 0.5%' :
      aligned < 0 ? '与盘前方向相反' : '与盘前方向一致',
  };
}

function summarize(records) {
  const selected = records.filter(row => row.selected);
  const hits = selected.filter(row => row.hit).length;
  const count = selected.length;
  const intraday = selected.filter(row => row.intradayHit != null);
  let misses = 0;
  let maxMisses = 0;
  for (const row of selected) {
    misses = row.hit ? 0 : misses + 1;
    maxMisses = Math.max(maxMisses, misses);
  }
  return {
    count, hits, eligible: records.length, maxMisses,
    hitRate: count ? hits / count : null,
    coverage: records.length ? count / records.length : null,
    intradayRate: intraday.length ? intraday.filter(row => row.intradayHit).length / intraday.length : null,
  };
}

function signalFlags(pre, open) {
  if (pre.baseOnly) return {
    daily: true, premarket: false, dual: false, dualStrong: false,
    opening: false, adaptive: false, strong: false,
  };
  return {
    daily: true, premarket: pre.selected, dual: pre.check?.selected, dualStrong: pre.check?.strong,
    opening: open?.selected, adaptive: open?.adaptive, strong: open?.strong,
  };
}

function rankSignals(pre, open, scores) {
  if (!pre) return [];
  return Object.entries(signalFlags(pre, open))
    .filter(([, selected]) => selected === true)
    .map(([key]) => {
      const {hits = 0, count = 0} = scores[key] || {};
      return {key, hits, count, hitRate: count ? hits / count : null};
    })
    .sort((a, b) => (b.hitRate ?? -1) - (a.hitRate ?? -1) || b.count - a.count);
}

function priorityHistory(days, sessions) {
  const scores = {};
  const byDate = new Map();
  const window = sessions.slice(-100);
  for (const {row, pre, open} of days) {
    const correct = pre.direction === '偏涨' ? row.y > 0 : row.y < 0;
    // Rank before settling the day, including for the first day of the visible window.
    if (window.length && row.date >= window[0].date) {
      byDate.set(row.date, {direction: pre.direction, baseOnly: Boolean(pre.baseOnly), correct, ranking: rankSignals(pre, open, scores)});
    }
    for (const [key, triggered] of Object.entries(signalFlags(pre, open))) {
      if (!triggered) continue;
      const score = scores[key] ??= {hits: 0, count: 0};
      score.count++;
      if (correct) score.hits++;
    }
  }
  const history = window.map(({date, change}) => ({
    date, change, ...(byDate.get(date) || {direction: null, correct: null, ranking: []}),
  }));
  const picks = history.filter(day => day.ranking.length);
  const selected = picks.filter(day => day.ranking[0].key !== 'daily');
  const base = picks.filter(day => day.ranking[0].key === 'daily');
  function results(group) {
    const hits = group.filter(day => day.correct).length;
    return {hits, count: group.length, hitRate: group.length ? hits / group.length : null};
  }
  return {
    start: history[0]?.date, end: history.at(-1)?.date, history: history.reverse(),
    coverage: window.length ? picks.length / window.length : null,
    fallback: results(picks.filter(day => day.baseOnly)),
    all: results(picks), selected: results(selected), base: results(base), skipped: window.length - picks.length,
  };
}

function evaluate(days) {
  const records = {daily: [], premarket: [], dual: [], dualStrong: [], opening: [], adaptive: [], strong: []};
  for (const {pre, open, row} of days) {
    const up = pre.direction === '偏涨';
    const hit = up ? row.close > row.previous : row.close < row.previous;
    const intradayHit = row.open > 0 ? (up ? row.close > row.open : row.close < row.open) : null;
    const triggers = signalFlags(pre, open);
    for (const [key, selected] of Object.entries(triggers)) {
      // Archived signals from earlier releases lack these flags. Never reconstruct them after the fact.
      if (typeof selected === 'boolean') records[key].push({selected, hit, intradayHit});
    }
  }
  return Object.fromEntries(Object.entries(records).map(([key, group]) => [key, summarize(group)]));
}

// Only the training prefix is fitted. Today's open is used exclusively by the second stage.
function replay(rows, minTrain, sessions = rows.slice(minTrain).map(row => ({date: row.date, change: row.y}))) {
  const days = [];
  const training = rows.slice(0, minTrain);
  const weights = ensembleWindow();
  const first = sessions.at(-1000)?.date ?? sessions[0]?.date;
  const warmup = Math.max(minTrain, rows.findIndex(row => row.date >= first) - WEIGHT_WINDOW);
  for (let i = minTrain; i < rows.length; i++) {
    const row = rows[i];
    const model = fitLogistic(training);
    const {probUp} = predictWithBreakdown(model, row.x);
    const values = Object.fromEntries(agreementKeys.map(key => [key, row.x[FEATURE_KEYS.indexOf(key)]]));
    const estimate = row.fresh ? estimateReturn(training, row.x) : null;
    const pre = premarketDecision(probUp, values, row.hasIntraday, estimate, row.moves, !row.fresh);
    const open = openingDecision(pre.direction, row.open, row.previous, pre.check?.gapThreshold);
    if (i >= warmup) {
      const models = directionModels(training, row.x);
      Object.assign(pre, preComparison(probUp, models, weights.weight()));
      if (open) Object.assign(open, atOpen(pre, open.gap));
      weights.settle(probUp, models.lightScore, row.y);
    }
    days.push({row, pre, open});
    if (row.y !== 0 && !row.imputed) training.push(row);
  }
  return {
    start: days[0]?.row.date, end: days.at(-1)?.row.date,
    total: rows.length - minTrain, stats: evaluate(days),
    priority: priorityHistory(days, sessions),
    comparison: compareSessions(days, sessions), nextLightWeight: weights.weight(),
    since2025: evaluate(days.filter(day => day.row.date >= '2025-01-01')),
    recent: days.filter(({pre, open}) => !pre.baseOnly && (pre.selected || pre.check?.selected || open?.selected || open?.adaptive))
      .slice(-10).reverse().map(({row, pre, open}) => ({
        dual: pre.check?.selected, dualStrong: pre.check?.strong, adaptive: open?.adaptive,
        date: row.date, direction: pre.direction, premarket: pre.selected, opening: Boolean(open?.selected),
        strong: Boolean(open?.strong), gap: open?.gap, change: row.y,
        correct: pre.direction === '偏涨' ? row.y > 0 : row.y < 0,
      })),
  };
}

function loadStudy(cached, rows, minTrain, sessions) {
  const key = createHash('sha256').update(JSON.stringify([minTrain, rows, sessions])).digest('hex');
  return cached('forecast-selection:' + key, 86400000, () => new Promise((resolve, reject) => {
    const worker = new Worker(require.resolve('./forecast-selection-worker'), {workerData: {rows, minTrain, sessions}});
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('回测线程提前退出')));
  }));
}

module.exports = {RULES, premarketDecision, openingDecision, evaluate, rankSignals, priorityHistory, replay, loadStudy};
