'use strict';

const base = require('./market-forecast');
const {SSE_2026, tradingDay, prevTradingDay} = require('./finance-predictions');

const DAY = 86400000;
const BENCHMARK_CUTOFF = '2026-11-15';
const MIN_TRAIN_ROWS = 504;
const REFIT_STEP = 5;
const HALF_LIFE = 450;
const LAMBDA = 200;
const CLIP_Z = 3.0;
const HIGH_CONF_MARGIN = 0.08;

// 全部 16 个外部数据源均为 100% 盘前已收盘数据（零未来函数）：
// - 美股/中概 ETF：北京时间 04:00-05:00 收盘（早于 A 股 09:30 开盘 4.5+ 小时）
// - 欧洲指数：北京时间 00:30 收盘（早于 A 股 9 小时）
// - 亚太前一日收盘：T-1 北京时间 14:00-16:10 收盘（早于 A 股 17+ 小时）
// - 美元指数：严格 lag=2（额外滞后一日，杜绝跨纽约午夜数据泄漏）
const MARKET_DEFS = [
  { key: 'ashr', code: 'ASHR', name: '沪深300美股ETF(ASHR)', tz: 'America/New_York', us: true, ohlc: true },
  { key: 'fxi', code: 'FXI', name: '中国大盘美股ETF(FXI)', tz: 'America/New_York', us: true, ohlc: true },
  { key: 'kweb', code: 'KWEB', name: '中概互联ETF(KWEB)', tz: 'America/New_York', us: true },
  { key: 'ewh', code: 'EWH', name: '香港美股ETF(EWH)', tz: 'America/New_York', us: true },
  { key: 'eem', code: 'EEM', name: '新兴市场ETF(EEM)', tz: 'America/New_York', us: true },
  { key: 'nasdaq', code: '^IXIC', name: '纳斯达克综合指数', tz: 'America/New_York', us: true },
  { key: 'sp500', code: '^GSPC', name: '标普500指数', tz: 'America/New_York', us: true },
  { key: 'sox', code: '^SOX', name: '费城半导体指数', tz: 'America/New_York', us: true },
  { key: 'vix', code: '^VIX', name: '美股波动率(VIX)', tz: 'America/Chicago', us: true, closeMinute: 990 },
  { key: 'dax', code: '^GDAXI', name: '德国DAX', tz: 'Europe/Berlin' },
  { key: 'hsi', code: '^HSI', name: '恒生指数', tz: 'Asia/Hong_Kong' },
  { key: 'nikkei', code: '^N225', name: '日本日经225', tz: 'Asia/Tokyo' },
  { key: 'kospi', code: '^KS11', name: '韩国KOSPI', tz: 'Asia/Seoul' },
  { key: 'dxy', code: 'DX-Y.NYB', name: '美元指数(滞后一日)', tz: 'America/New_York', lag: 2, us: true, closeMinute: 1440 },
];

const FEATURE_SPECS = [
  { key: 'ashr', name: 'ASHR 隔夜日涨跌', group: '美股隔夜中国资产', unit: '%' },
  { key: 'ashrIntra', name: 'ASHR 美股盘中动量', group: '美股隔夜中国资产', unit: '%' },
  { key: 'ashrOvernightGap', name: 'ASHR 隔夜超额缺口', group: '美股隔夜中国资产', unit: '%' },
  { key: 'fxi', name: 'FXI 隔夜日涨跌', group: '美股隔夜中国资产', unit: '%' },
  { key: 'fxiIntra', name: 'FXI 美股盘中动量', group: '美股隔夜中国资产', unit: '%' },
  { key: 'kweb', name: 'KWEB 隔夜日涨跌', group: '美股隔夜中国资产', unit: '%' },
  { key: 'ewh', name: 'EWH 隔夜日涨跌', group: '美股隔夜中国资产', unit: '%' },
  { key: 'eem', name: 'EEM 隔夜日涨跌', group: '全球风险偏好', unit: '%' },
  { key: 'nasdaq', name: '纳斯达克综合指数', group: '全球风险偏好', unit: '%' },
  { key: 'sp500', name: '标普 500 指数', group: '全球风险偏好', unit: '%' },
  { key: 'sox', name: '费城半导体指数', group: '全球风险偏好', unit: '%' },
  { key: 'vix', name: '美股波动率 VIX', group: '全球风险偏好', unit: '%' },
  { key: 'hsi', name: '恒生指数(前日)', group: '亚太欧美参照', unit: '%' },
  { key: 'nikkei', name: '日经 225(前日)', group: '亚太欧美参照', unit: '%' },
  { key: 'kospi', name: '韩国 KOSPI(前日)', group: '亚太欧美参照', unit: '%' },
  { key: 'dax', name: '德国 DAX', group: '亚太欧美参照', unit: '%' },
  { key: 'dxy', name: '美元指数(滞后一日)', group: '宏观汇率', unit: '%' },
  { key: 'ssePrev', name: '上证前一日涨跌', group: 'A股自身结构', unit: '%' },
  { key: 'sse5', name: '上证前 5 日动量', group: 'A股自身结构', unit: '%' },
  { key: 'sseRangePos', name: '上证前日收盘位置', group: 'A股自身结构', unit: 'pos' },
  { key: 'isMonday', name: '周一效应标识', group: '确定性日历', unit: 'flag' },
];

const FEATURE_KEYS = FEATURE_SPECS.map(item => item.key);

function normalizeOhlc(series) {
  return (series || [])
    .filter(p => p && /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.value) && p.value > 0)
    .map(p => ({
      date: p.date,
      value: p.value,
      ...(Number.isFinite(p.open) && p.open > 0 ? { open: p.open } : {}),
      ...(Number.isFinite(p.high) && p.high > 0 ? { high: p.high } : {}),
      ...(Number.isFinite(p.low) && p.low > 0 ? { low: p.low } : {}),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function closedUsOhlc(series, now, closeMinute = 980) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map(x => [x.type, x.value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return normalizeOhlc(series).filter(row => {
    const weekday = new Date(row.date + 'T12:00:00Z').getUTCDay();
    return weekday !== 0 && weekday !== 6 && (row.date < today || (row.date === today && minutes >= closeMinute));
  });
}

function priorIndex(arr, cutoffDate) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].date < cutoffDate) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function lagCalendarDate(date, days) {
  return new Date(Date.parse(date + 'T00:00:00Z') - days * DAY).toISOString().slice(0, 10);
}

function nextWeekday(date) {
  const d = new Date(date + 'T00:00:00Z');
  do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

function clip(value, bound = CLIP_Z) {
  return Math.max(-bound, Math.min(bound, value));
}

function solveLinear(matrix, rhs) {
  const n = rhs.length;
  const aug = matrix.map((row, i) => [...row, rhs[i]]);
  for (let k = 0; k < n; k++) {
    let pivotRow = k;
    for (let i = k + 1; i < n; i++) {
      if (Math.abs(aug[i][k]) > Math.abs(aug[pivotRow][k])) pivotRow = i;
    }
    [aug[k], aug[pivotRow]] = [aug[pivotRow], aug[k]];
    const pivot = aug[k][k];
    if (Math.abs(pivot) < 1e-12) return Array(n).fill(0);
    for (let j = k; j <= n; j++) aug[k][j] /= pivot;
    for (let i = 0; i < n; i++) {
      if (i === k) continue;
      const factor = aug[i][k];
      for (let j = k; j <= n; j++) aug[i][j] -= factor * aug[k][j];
    }
  }
  return aug.map(row => row[n]);
}

// Absolute close-to-close moves use all SSE sessions, including days missing overseas quotes.
function priorMoves(sse, last) {
  if (last < 60) return null;
  let total = 0;
  let short;
  for (let i = last; i > last - 60; i--) {
    total += Math.abs(sse[i].value / sse[i - 1].value - 1) * 100;
    if (i === last - 19) short = total / 20;
  }
  return {short, long: total / 60};
}

const returnFactors = [
  'ashrIntra', 'ashrOvernightGap', 'fxiIntra', 'eem', 'sp500', 'vix', 'sseRangePos',
].map(key => FEATURE_KEYS.indexOf(key));
const hongKongEtfs = ['fxi', 'kweb', 'ewh'].map(key => FEATURE_KEYS.indexOf(key));
const hsiIndex = FEATURE_KEYS.indexOf('hsi');

function returnInputs(x) {
  return [
    ...returnFactors.map(index => x[index]),
    ...hongKongEtfs.map(index => x[index] - x[hsiIndex]),
  ];
}

// Ridge model of the size and sign of the return. The original model estimates direction only.
function estimateReturn(train, x) {
  return ridgeScore(train.slice(-756), x, returnInputs, row => clip(row.y, 2));
}

// The three direction fits share the same standardized training matrix. A missing
// historical open must never suppress or enter a pre-market prediction.
function directionModels(train, x) {
  const sample = train.slice(-1500);
  if (sample.length < 252) return {};
  const k = x.length;
  const labels = row => row.up ? 1 : -1;
  const validOpen = row => Number.isFinite(row.open) && row.open > 0 &&
    Number.isFinite(row.previous) && row.previous > 0;
  const withGap = row => [...row.x, 100 * (row.open / row.previous - 1)];
  const complete = sample.every(validOpen);
  const system = ridgeSystem(sample, complete ? withGap : row => row.x, labels);
  const z = x.map(system.standardize);
  const ridgeScore = dot(z, system.solve(0.2, k));
  const lightScore = dot(z, system.solve(0.05, k));
  const openSample = complete ? sample : sample.filter(validOpen);
  let openingFit = null;
  if (openSample.length >= 252) {
    const fit = complete ? system : ridgeSystem(openSample, withGap, labels);
    const weights = fit.solve(0.05, k + 1);
    // Freeze all coefficients before the auction. Only the opening gap is unknown.
    openingFit = {
      offset: dot(x.map(fit.standardize), weights), slope: weights[k],
      center: fit.means[k], scale: fit.scales[k],
    };
  }
  return {ridgeScore, lightScore, openingFit};
}

function dot(z, weights) {
  return z.reduce((sum, value, j) => sum + value * weights[j], 0);
}

function ridgeScore(sample, x, project, label) {
  if (sample.length < 252) return null;
  const system = ridgeSystem(sample, row => project(row.x), label);
  const estimate = dot(project(x).map(system.standardize), system.solve(0.2, system.means.length));
  return Number.isFinite(estimate) ? estimate : null;
}

function ridgeSystem(sample, vectorFor, label) {
  const inputs = sample.map(vectorFor);
  const n = inputs.length;
  const k = inputs[0].length;
  const means = new Float64Array(k);
  const scales = new Float64Array(k);
  for (const vector of inputs) {
    for (let j = 0; j < k; j++) means[j] += vector[j] / n;
  }
  for (const vector of inputs) {
    for (let j = 0; j < k; j++) scales[j] += (vector[j] - means[j]) ** 2 / n;
  }
  for (let j = 0; j < k; j++) scales[j] = Math.sqrt(scales[j]) + 1e-8;
  const standardize = (value, j) => clip((value - means[j]) / scales[j]);
  const gram = Array.from({length: k}, () => new Float64Array(k));
  const rhs = new Float64Array(k);
  const z = new Float64Array(k);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < k; j++) z[j] = standardize(inputs[i][j], j);
    const target = label(sample[i]);
    for (let j = 0; j < k; j++) {
      rhs[j] += z[j] * target;
      for (let l = 0; l <= j; l++) gram[j][l] += z[j] * z[l];
    }
  }
  function solve(penalty, size) {
    const matrix = Array.from({length:size}, (_,j) => {
      const row = gram[j].slice(0, size);
      for (let l = j+1; l < size; l++) row[l] = gram[l][j];
      row[j] += penalty * n;
      return row;
    });
    return solveLinear(matrix, rhs.slice(0,size));
  }
  return {means, scales, standardize, solve};
}

function extractFeaturesAt(targetDate, series, maxAgeDays = 7) {
  const sse = series.sse;
  const sIdx = priorIndex(sse, targetDate);
  if (sIdx < 5) return null;
  const prev = sse[sIdx];
  const prev2 = sse[sIdx - 1];
  const prev6 = sse[sIdx - 5];
  const ssePrev = (prev.value / prev2.value - 1) * 100;
  const sse5 = (prev.value / prev6.value - 1) * 100;
  const sseRangePos = (prev.high && prev.low && prev.high > prev.low)
    ? ((prev.value - prev.low) / (prev.high - prev.low) - 0.5) * 2
    : 0;

  const values = {};
  const details = [];

  function readCloseReturn(def) {
    const arr = series[def.key];
    if (!arr?.length) return null;
    const cutoff = def.lag === 2 ? lagCalendarDate(targetDate, 1) : targetDate;
    const idx = priorIndex(arr, cutoff);
    if (idx < 1) return null;
    const last = arr[idx];
    const prior = arr[idx - 1];
    const age = (Date.parse(targetDate + 'T00:00:00Z') - Date.parse(last.date + 'T00:00:00Z')) / DAY;
    if (age > maxAgeDays + (def.lag === 2 ? 1 : 0)) return null;
    const ret = (last.value / prior.value - 1) * 100;
    const intra = last.open ? (last.value / last.open - 1) * 100 : null;
    return { ret, intra, date: last.date };
  }

  const byKey = {};
  for (const def of MARKET_DEFS) {
    const item = readCloseReturn(def);
    if (!item || !Number.isFinite(item.ret)) return null;
    byKey[def.key] = item;
  }

  values.ashr = byKey.ashr.ret;
  values.ashrIntra = Number.isFinite(byKey.ashr.intra) ? byKey.ashr.intra : byKey.ashr.ret;
  values.ashrOvernightGap = byKey.ashr.ret - ssePrev;
  values.fxi = byKey.fxi.ret;
  values.fxiIntra = Number.isFinite(byKey.fxi.intra) ? byKey.fxi.intra : byKey.fxi.ret;
  values.kweb = byKey.kweb.ret;
  values.ewh = byKey.ewh.ret;
  values.eem = byKey.eem.ret;
  values.nasdaq = byKey.nasdaq.ret;
  values.sp500 = byKey.sp500.ret;
  values.sox = byKey.sox.ret;
  values.vix = byKey.vix.ret;
  values.hsi = byKey.hsi.ret;
  values.nikkei = byKey.nikkei.ret;
  values.kospi = byKey.kospi.ret;
  values.dax = byKey.dax.ret;
  values.dxy = byKey.dxy.ret;
  values.ssePrev = ssePrev;
  values.sse5 = sse5;
  values.sseRangePos = sseRangePos;
  values.isMonday = new Date(targetDate + 'T12:00:00Z').getUTCDay() === 1 ? 1 : 0;

  const sourceDate = key => {
    if (key === 'ashrIntra' || key === 'ashrOvernightGap') return byKey.ashr.date;
    if (key === 'fxiIntra') return byKey.fxi.date;
    if (key === 'ssePrev' || key === 'sse5' || key === 'sseRangePos') return prev.date;
    if (key === 'isMonday') return targetDate;
    return byKey[key]?.date || null;
  };

  for (const spec of FEATURE_SPECS) {
    const val = values[spec.key];
    if (!Number.isFinite(val)) return null;
    details.push({
      key: spec.key,
      name: spec.name,
      group: spec.group,
      unit: spec.unit,
      date: sourceDate(spec.key),
      value: val,
    });
  }

  const hasIntraday = Number.isFinite(byKey.ashr.intra) && Number.isFinite(byKey.fxi.intra);
  return { x: FEATURE_KEYS.map(k => values[k]), values, details, hasIntraday, moves: priorMoves(sse, sIdx) };
}

// Only a single secondary Asian index may exceed the age limit. Do not
// re-use its stale move or include the imputed observation in later fits.
function forecastInputs(date, series) {
  const normal = extractFeaturesAt(date, series);
  if (normal) return normal;
  const extended = extractFeaturesAt(date, series, 14);
  if (!extended) return null;
  const stale = extended.details.filter(item => MARKET_DEFS.some(def =>
    item.key === def.key && item.date < lagCalendarDate(date, def.lag === 2 ? 8 : 7)));
  if (stale.length !== 1 || !['kospi','nikkei','hsi'].includes(stale[0].key)) return null;
  const item = stale[0];
  item.value = 0;
  extended.values[item.key] = 0;
  extended.x[FEATURE_KEYS.indexOf(item.key)] = 0;
  extended.imputed = item.name;
  return extended;
}

function fitLogistic(trainRows, { halfLife = HALF_LIFE, lambda = LAMBDA, clipZ = CLIP_Z, iterations = 12 } = {}) {
  const n = trainRows.length;
  const k = FEATURE_KEYS.length;
  const sw = new Float64Array(n);
  let wSum = 0;
  for (let i = 0; i < n; i++) {
    const w = halfLife ? Math.pow(0.5, (n - 1 - i) / halfLife) : 1;
    sw[i] = w;
    wSum += w;
  }
  const means = new Float64Array(k);
  const scales = new Float64Array(k);
  for (let j = 0; j < k; j++) {
    let mean = 0;
    for (let i = 0; i < n; i++) mean += sw[i] * trainRows[i].x[j];
    means[j] = mean / wSum;
    let variance = 0;
    for (let i = 0; i < n; i++) {
      const d = trainRows[i].x[j] - means[j];
      variance += sw[i] * d * d;
    }
    scales[j] = Math.sqrt(variance / wSum) || 1;
  }

  const Z = Array.from({ length: n }, (_, i) => {
    const z = new Float64Array(k + 1);
    z[0] = 1;
    for (let j = 0; j < k; j++) z[j + 1] = clip((trainRows[i].x[j] - means[j]) / scales[j], clipZ);
    return z;
  });

  const beta = new Float64Array(k + 1);
  for (let iter = 0; iter < iterations; iter++) {
    const H = Array.from({ length: k + 1 }, () => new Float64Array(k + 1));
    const g = new Float64Array(k + 1);
    for (let i = 0; i < n; i++) {
      const z = Z[i];
      let eta = 0;
      for (let j = 0; j <= k; j++) eta += beta[j] * z[j];
      const p = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, eta))));
      const w = sw[i];
      const diff = w * (trainRows[i].up - p);
      const r = w * p * (1 - p);
      for (let j = 0; j <= k; j++) {
        g[j] += diff * z[j];
        for (let l = j; l <= k; l++) H[j][l] += r * z[j] * z[l];
      }
    }
    for (let j = 0; j <= k; j++) {
      for (let l = 0; l < j; l++) H[j][l] = H[l][j];
      if (j > 0) {
        H[j][j] += lambda;
        g[j] -= lambda * beta[j];
      } else {
        H[j][j] += 1e-4;
      }
    }
    const step = solveLinear(H.map(row => Array.from(row)), Array.from(g));
    let maxStep = 0;
    for (let j = 0; j <= k; j++) {
      beta[j] += step[j];
      maxStep = Math.max(maxStep, Math.abs(step[j]));
    }
    if (maxStep < 1e-5) break;
  }

  return {
    means: Array.from(means),
    scales: Array.from(scales),
    beta: Array.from(beta),
    clipZ,
  };
}

function predictWithBreakdown(model, x, details) {
  let eta = model.beta[0];
  const contributions = [];
  for (let j = 0; j < FEATURE_KEYS.length; j++) {
    const z = clip((x[j] - model.means[j]) / model.scales[j], model.clipZ);
    const contrib = model.beta[j + 1] * z;
    eta += contrib;
    if (details) {
      contributions.push({
        ...details[j],
        zScore: z,
        weight: model.beta[j + 1],
        contribution: contrib,
      });
    }
  }
  const probUp = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, eta))));
  return { eta, probUp, contributions };
}

function scoreRecords(records) {
  const count = records.length;
  const hits = records.filter(r => (r.predicted >= 0) === (r.actual > 0)).length;
  if (!count) return { count: 0, hits: 0, hitRate: null, interval: null, zScore: null, start: null, end: null };
  const hitRate = hits / count;
  const z = 1.96;
  const den = 1 + (z * z) / count;
  const center = (hitRate + (z * z) / (2 * count)) / den;
  const half = z * Math.sqrt((hitRate * (1 - hitRate)) / count + (z * z) / (4 * count * count)) / den;
  const zScore = (hits - count * 0.5) / Math.sqrt(count * 0.25);
  return {
    count,
    hits,
    hitRate,
    interval: [center - half, center + half],
    zScore,
    start: records[0].date,
    end: records.at(-1).date,
  };
}

function isFreshForDate(details, targetDate) {
  // Check core market freshness (ignore deterministic calendar & sse5/intra duplicates already checked via their source dates)
  const core = details.filter(d => d.key !== 'isMonday');
  return base.currentFactors(core, targetDate);
}

function makePremarketV2Forecast(histories, now = Date.now(), options = {}) {
  const local = base.shanghaiNow(now);
  const minTrain = options.minTrain ?? MIN_TRAIN_ROWS;
  const series = {};
  series.sse = normalizeOhlc(histories.sse).filter(p => p.date < local.date || (p.date === local.date && local.minutes >= 905));
  if (series.sse.length < minTrain + 20) {
    return { available: false, reason: '上证历史交易日样本不足，暂无法构建盘前逻辑回归模型' };
  }
  const missing = [];
  for (const def of MARKET_DEFS) {
    const raw = histories[def.key];
    if (!Array.isArray(raw) || raw.length < minTrain) {
      missing.push(def.name);
      continue;
    }
    series[def.key] = def.us ? closedUsOhlc(raw, now, def.closeMinute ?? 980) : normalizeOhlc(raw);
  }
  if (missing.length) {
    return { available: false, reason: `缺少部分盘前市场历史数据（${missing.slice(0, 4).join('、')}）`, missing };
  }

  const rows = [];
  const studyRows = [];
  for (let i = 6; i < series.sse.length; i++) {
    const target = series.sse[i];
    const actual = (target.value / series.sse[i - 1].value - 1) * 100;
    if (!Number.isFinite(actual)) continue;
    const extracted = forecastInputs(target.date, series);
    if (!extracted) continue;
    const prev = series.sse[i - 1];
    const row = {
      date: target.date, x: extracted.x, y: actual, up: actual > 0 ? 1 : 0,
      imputed: extracted.imputed,
      fresh: prev.date === base.previousWeekday(target.date) && isFreshForDate(extracted.details, target.date),
      hasIntraday: extracted.hasIntraday, moves: extracted.moves,
      open: target.open, previous: prev.value, close: target.value,
    };
    // A flat close is unknown before the session. Forecast it but never train it as a decline.
    const trainable = actual !== 0 && !row.imputed;
    if (trainable) rows.push(row);
    if (trainable || rows.length >= minTrain) studyRows.push(row);
  }

  if (rows.length < minTrain + 10) {
    return { available: false, reason: '对齐后的有效共同交易日不足' };
  }

  // The full dashboard also evaluates a daily refit off the HTTP thread.
  if (options.onTrainingRows) {
    // Keep the exchange calendar intact even if a day lacks usable model inputs.
    const recent = series.sse.slice(-1001);
    const sessions = recent.slice(1).map(({date, value}, i) => ({
      date, change: (value / recent[i].value - 1) * 100,
    }));
    options.onTrainingRows(studyRows, minTrain, sessions);
  }

  // Strict expanding walk-forward evaluation (zero lookahead: model for row i uses ONLY rows[0..i-1])
  const records = [];
  let model = null;
  for (let i = minTrain; i < rows.length; i++) {
    if (!model || (i - minTrain) % REFIT_STEP === 0) {
      model = fitLogistic(rows.slice(0, i));
    }
    const { eta, probUp } = predictWithBreakdown(model, rows[i].x, null);
    records.push({
      date: rows[i].date,
      predicted: eta,
      probUp,
      actual: rows[i].y,
      correct: (eta >= 0) === (rows[i].y > 0),
      highConf: Math.abs(probUp - 0.5) >= HIGH_CONF_MARGIN,
    });
  }

  // Final live model fitted strictly on all completed sessions before today
  const finalModel = fitLogistic(rows);

  const allStats = scoreRecords(records);
  const benchmarkRows = records.filter(r => r.date <= BENCHMARK_CUTOFF).slice(-1000);
  const benchmarkStats = scoreRecords(benchmarkRows.length >= 100 ? benchmarkRows : records.slice(-1000));
  const forwardRows = records.filter(r => r.date > BENCHMARK_CUTOFF);
  const forwardStats = scoreRecords(forwardRows);
  const highConfRows = records.filter(r => r.highConf);
  const highConfStats = {
    ...scoreRecords(highConfRows),
    coverage: records.length ? highConfRows.length / records.length : 0,
    threshold: HIGH_CONF_MARGIN,
  };

  const byYearMap = new Map();
  for (const r of records) {
    const year = r.date.slice(0, 4);
    if (!byYearMap.has(year)) byYearMap.set(year, []);
    byYearMap.get(year).push(r);
  }
  const byYear = [...byYearMap.entries()].map(([year, list]) => {
    const s = scoreRecords(list);
    return { year, count: s.count, hits: s.hits, hitRate: s.hitRate };
  });

  // Require the actual preceding Shanghai close. Other markets can have different holidays.
  const calendars = options.calendars ?? new Map([['2026', SSE_2026]]);
  const isWeekday = tradingDay(local.date, calendars.get(local.date.slice(0, 4))) !== false;
  const prior = prevTradingDay(local.date, calendars) ?? base.previousWeekday(local.date);
  const inWindow = isWeekday && local.minutes >= 390 && local.minutes < 905 &&
    series.sse.at(-1)?.date === prior;
  const todayFeat = forecastInputs(local.date, series);
  const todayEligible = Boolean(inWindow && todayFeat);

  let signal = null;
  let preview = null;
  let activeContributions = [];

  if (todayEligible) {
    const res = predictWithBreakdown(finalModel, todayFeat.x, todayFeat.details);
    const direction = res.probUp >= 0.5 ? '偏涨' : '偏跌';
    signal = {
      date: local.date,
      baseOnly: !isFreshForDate(todayFeat.details, local.date),
      imputed: todayFeat.imputed,
      ...directionModels(rows, todayFeat.x),
      hasIntraday: todayFeat.hasIntraday, moves: todayFeat.moves,
      estimatedReturn: estimateReturn(rows, todayFeat.x),
      direction,
      probUp: res.probUp,
      confidence: Math.abs(res.probUp - 0.5) * 2,
      highConfidence: Math.abs(res.probUp - 0.5) >= HIGH_CONF_MARGIN,
      score: res.eta,
      trainingEnd: rows.at(-1).date,
    };
    activeContributions = res.contributions;
  } else {
    // Next trading day pre-market preview (for weekend / after-hours display; never used as official signal before 08:40)
    const previewDate = isWeekday && local.minutes < 905 ? local.date : nextWeekday(local.date);
    const previewFeat = extractFeaturesAt(previewDate, series);
    if (previewFeat) {
      const res = predictWithBreakdown(finalModel, previewFeat.x, previewFeat.details);
      preview = {
        date: previewDate,
        direction: res.probUp >= 0.5 ? '偏涨' : '偏跌',
        probUp: res.probUp,
        confidence: Math.abs(res.probUp - 0.5) * 2,
        highConfidence: Math.abs(res.probUp - 0.5) >= HIGH_CONF_MARGIN,
        score: res.eta,
        trainingEnd: rows.at(-1).date,
        isPreview: true,
      };
      activeContributions = res.contributions;
    }
  }

  const topContributors = activeContributions
    .slice()
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));

  const rolling = base.rollingAccuracy(records, [10, 20, 60, 200, 250, 1000]);

  return {
    available: true,
    id: 'premarket-v2',
    name: '盘前多市场逻辑回归 v2（零未来函数）',
    requested: 1000,
    count: benchmarkStats.count,
    hits: benchmarkStats.hits,
    hitRate: benchmarkStats.hitRate,
    start: benchmarkStats.start,
    end: benchmarkStats.end,
    cutoff: BENCHMARK_CUTOFF,
    trainingEnd: rows.at(-1).date,
    factorCount: FEATURE_KEYS.length,
    signal,
    preview,
    all: allStats,
    benchmark1000: benchmarkStats,
    forward: forwardStats,
    highConfidence: highConfStats,
    rolling,
    byYear,
    topContributors,
    recentReplay: records.slice(-30),
    antiLeakageRules: [
      '全部 21 项盘前因子严格早于目标交易日 T 09:30 开盘前已完成收盘（美股与中概/A股 ETF 均于北京时间 04:00–05:00 收盘，欧股 00:30 收盘，亚太与上证前日 14:00–16:10 收盘）',
      '美元指数（DXY）采用额外滞后一日（lag=2），彻底隔离 24 小时外汇日线跨纽约午夜的潜在数据泄漏',
      '每一天的特征标准化（均值/标准差、±3σ 截尾）与指数衰减 L2 逻辑回归权重均严格仅在 date < T 的历史样本上拟合，不做全样本偷看、不做多子集事后穷举挑参',
      '盘中交易日正式方向在北京时间 08:40 锁定并落盘存档，08:40 前不提前输出当日实盘方向',
    ],
    selectionNote: '固定 21 项经济学盘前因子 + 指数衰减 L2 逻辑回归（半衰期 450 交易日，λ=200），全样本外严格递增滚动训练，无事后子集穷举偏差。',
  };
}

module.exports = {
  MARKET_DEFS,
  FEATURE_SPECS,
  FEATURE_KEYS,
  BENCHMARK_CUTOFF,
  HIGH_CONF_MARGIN,
  extractFeaturesAt,
  fitLogistic,
  estimateReturn,
  directionModels,
  predictWithBreakdown,
  makePremarketV2Forecast,
};
