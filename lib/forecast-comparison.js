'use strict';

// Forecast the sign of close vs previous close. Only the second pair can use today's open.
// Store actual predictions alongside their inputs so upgrades never relabel older live calls.
function direction(score) {
  return Number.isFinite(score) ? (score >= 0 ? '偏涨' : '偏跌') : null;
}

const WEIGHT_WINDOW = 125;

// Compare the same completed sessions. A hit for only one model changes
// its relative log weight by 0.25. Use equal weights during warm-up.
function ensembleWindow() {
  const margins = [];
  let lead = 0;
  function settle(probUp, lightScore, actual) {
    if (![probUp,lightScore,actual].every(Number.isFinite)) return;
    const hit = up => up ? actual > 0 : actual < 0;
    const margin = Number(hit(lightScore >= 0)) - Number(hit(probUp >= 0.5));
    margins.push(margin);
    lead += margin;
    if (margins.length > WEIGHT_WINDOW) lead -= margins.shift();
  }
  const weight = () => margins.length < WEIGHT_WINDOW ? 0.5 : 1 / (1 + Math.exp(-0.25 * lead));
  return {settle, weight};
}

function preComparison(probUp, models, lightWeight) {
  const weighted = [probUp, models.lightScore, lightWeight].every(Number.isFinite)
    ? direction((1 - lightWeight) * (2 * probUp - 1) + lightWeight * models.lightScore)
    : null;
  return {
    ridgeDirection: direction(models.ridgeScore),
    weightedDirection: weighted, lightWeight: weighted ? lightWeight : null,
    openingFit: models.openingFit ?? null,
  };
}

function atOpen(pre, gap) {
  if (!Number.isFinite(gap) || !Number.isFinite(pre.probUp)) return null;
  const combined = gap + (pre.probUp - 0.5);
  const fit = pre.openingFit;
  let corrected = null;
  if (fit && [fit.offset,fit.slope,fit.center,fit.scale].every(Number.isFinite) && fit.scale > 0) {
    const z = Math.min(3, Math.max(-3, (gap - fit.center) / fit.scale));
    corrected = direction(gap + fit.offset + fit.slope * z);
  }
  return {
    ...(corrected ? {correctedDirection: corrected} : {}),
    gapDirection: gap === 0 ? pre.direction : direction(gap),
    blendDirection: combined === 0 ? pre.direction : direction(combined),
  };
}

function directions(pre, open) {
  return {
    pre: pre?.direction ?? null,
    ridge: pre?.ridgeDirection ?? null,
    weighted: pre?.weightedDirection ?? null,
    corrected: open?.correctedDirection ?? null,
    gap: open?.gapDirection ?? null,
    blend: open?.blendDirection ?? null,
  };
}

function comparisonSummary(days) {
  const scores = {};
  for (const key of ['pre', 'ridge', 'weighted', 'gap', 'blend', 'corrected']) {
    const baseline = ['gap','blend','corrected'].includes(key) ? 'gap' : 'pre';
    let hits = 0, count = 0, improved = 0, lost = 0;
    for (const row of days) {
      if (!row[key] || !Number.isFinite(row.change)) continue;
      const actual = row.change > 0 ? '偏涨' : row.change < 0 ? '偏跌' : null;
      count++;
      if (row[key] === actual) hits++;
      if (row[baseline] && row[baseline] !== row[key]) {
        if (row[key] === actual) improved++;
        if (row[baseline] === actual) lost++;
      }
    }
    scores[key] = {hits, count, hitRate: count ? hits / count : null, improved, lost};
  }
  return {start: days[0]?.date, end: days.at(-1)?.date, sessions: days.length, scores};
}

function compareSessions(days, sessions) {
  const byDate = new Map(days.map(day => [day.row.date, day]));
  const history = sessions.slice(-1000).map(({date, change}) => {
    const day = byDate.get(date);
    return {date, change, ...directions(day?.pre, day?.open), imputed: day?.row.imputed};
  });
  const periods = [];
  for (let end = history.length; end > 0; end -= 250) {
    periods.push(comparisonSummary(history.slice(Math.max(0, end - 250), end)));
  }
  return {...comparisonSummary(history), periods, history};
}

module.exports = {WEIGHT_WINDOW, ensembleWindow, preComparison, direction, atOpen, directions, compareSessions, comparisonSummary};
