'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomBytes} = require('node:crypto');

const SAMPLE_INTERVAL = 15_000;
const FINE_WINDOW = 24 * 60 * 60_000;
const COARSE_INTERVAL = 5 * 60_000;
const HISTORY_DAYS = 30;
const HISTORY_WINDOW = HISTORY_DAYS * 24 * 60 * 60_000;
const MAX_STORED_POINTS = Math.ceil(FINE_WINDOW / SAMPLE_INTERVAL) + Math.ceil(HISTORY_WINDOW / COARSE_INTERVAL) + 64;

function compactPoints(list, referenceTime) {
  const minTime = referenceTime - HISTORY_WINDOW;
  const fineCutoff = referenceTime - FINE_WINDOW;
  const coarseBuckets = new Map();
  const finePoints = [];

  for (const [time, count] of list) {
    if (time <= minTime || time > referenceTime) continue;
    if (time > fineCutoff) {
      finePoints.push([time, count]);
    } else {
      const bucket = Math.floor(time / COARSE_INTERVAL) * COARSE_INTERVAL;
      const previous = coarseBuckets.get(bucket);
      if (previous === undefined || count > previous) coarseBuckets.set(bucket, count);
    }
  }

  const compacted = [...coarseBuckets.entries()].sort((a, b) => a[0] - b[0]);
  for (const point of finePoints) {
    if (compacted.length && compacted[compacted.length - 1][0] >= point[0]) continue;
    compacted.push(point);
  }
  return compacted;
}

function createPresenceHistory(dataDir, {flushIntervalMs = 0} = {}) {
  const file = path.join(dataDir, 'finance-presence-history.json');
  let samples;
  let dirty = false;
  let lastFlushAt = -Infinity;
  let lastReferenceTime = 0;
  let flushChain = Promise.resolve();

  function load() {
    if (samples) return samples;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(saved) || saved.length > MAX_STORED_POINTS ||
          saved.some((point, index) => !Array.isArray(point) || point.length !== 2 ||
            !point.every(value => Number.isSafeInteger(value) && value >= 0) ||
            point[0] % SAMPLE_INTERVAL !== 0 || (index > 0 && point[0] <= saved[index - 1][0]))) {
        throw new Error('Unexpected finance presence history format');
      }
      samples = saved;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      samples = [];
    }
    return samples;
  }

  function writeSnapshotSync(snapshot) {
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    fs.mkdirSync(dataDir, {recursive: true});
    try {
      fs.writeFileSync(temporary, JSON.stringify(snapshot), {mode: 0o600, flag: 'wx'});
      fs.renameSync(temporary, file);
    } finally {
      fs.rmSync(temporary, {force: true});
    }
  }

  async function writeSnapshotAsync(snapshot) {
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    await fs.promises.mkdir(dataDir, {recursive: true});
    try {
      await fs.promises.writeFile(temporary, JSON.stringify(snapshot), {mode: 0o600, flag: 'wx'});
      await fs.promises.rename(temporary, file);
    } finally {
      await fs.promises.rm(temporary, {force: true}).catch(() => {});
    }
  }

  function ensureCompacted(referenceTime) {
    if (!samples) return load();
    const minTime = referenceTime - HISTORY_WINDOW;
    const fineCutoff = referenceTime - FINE_WINDOW;
    const needsCompact =
      samples.length >= MAX_STORED_POINTS - 32 ||
      (samples.length > 0 && samples[0][0] <= minTime) ||
      samples.some(([at], index) =>
        (at <= fineCutoff && at % COARSE_INTERVAL !== 0) ||
        (index > 0 && at <= fineCutoff && samples[index - 1][0] <= fineCutoff &&
          Math.floor(at / COARSE_INTERVAL) === Math.floor(samples[index - 1][0] / COARSE_INTERVAL))
      );
    if (needsCompact) samples = compactPoints(samples, referenceTime);
    return samples;
  }

  function read(now) {
    const list = ensureCompacted(Math.max(now, lastReferenceTime));
    const points = list.filter(([time]) => time > now - HISTORY_WINDOW && time <= now);
    return {
      points,
      intervalMs: SAMPLE_INTERVAL,
      fineWindowMs: FINE_WINDOW,
      coarseIntervalMs: COARSE_INTERVAL,
      historyDays: HISTORY_DAYS,
    };
  }

  function flush() {
    if (!dirty || !samples) return;
    samples = compactPoints(samples, lastReferenceTime);
    writeSnapshotSync(samples);
    dirty = false;
    lastFlushAt = lastReferenceTime;
  }

  function scheduleAsyncFlush(referenceTime) {
    const snapshot = compactPoints(samples, referenceTime);
    samples = snapshot;
    dirty = false;
    lastFlushAt = referenceTime;
    flushChain = flushChain.then(() => writeSnapshotAsync(snapshot)).catch(error => {
      dirty = true;
      console.error('[金融在线历史写入]', error.code || error.name);
    });
    return flushChain;
  }

  function record(now, count) {
    const time = Math.floor(now / SAMPLE_INTERVAL) * SAMPLE_INTERVAL;
    const current = load();
    lastReferenceTime = Math.max(lastReferenceTime, time);
    const last = current.at(-1);
    if (!last || time > last[0]) {
      current.push([time, count]);
      if (current.length >= MAX_STORED_POINTS - 32 || (current.length > 0 && current[0][0] <= time - HISTORY_WINDOW)) {
        samples = compactPoints(current, time);
      }
    } else if (time === last[0]) {
      last[1] = count;
    } else {
      const base = current.filter(([at]) => at > time - HISTORY_WINDOW && at < time);
      base.push([time, count]);
      samples = compactPoints(base, time);
    }

    if (flushIntervalMs <= 0) {
      samples = compactPoints(samples, time);
      writeSnapshotSync(samples);
      dirty = false;
      lastFlushAt = time;
      return;
    }

    dirty = true;
    if (time - lastFlushAt >= flushIntervalMs) {
      return scheduleAsyncFlush(time);
    }
  }

  return {read, record, flush};
}

module.exports = {
  createPresenceHistory,
  SAMPLE_INTERVAL,
  FINE_WINDOW,
  COARSE_INTERVAL,
  HISTORY_WINDOW,
  HISTORY_DAYS,
};
