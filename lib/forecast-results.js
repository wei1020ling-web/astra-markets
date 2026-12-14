'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {shanghaiNow} = require('./market-forecast');
const {RELEASE_MINUTE} = require('./forecast-morning');

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const isDirection = value => value === '偏涨' || value === '偏跌';

function isPublished(date, direction, timestamp) {
  if (!datePattern.test(date) || !isDirection(direction) || !Number.isFinite(timestamp)) return false;
  const local = shanghaiNow(timestamp);
  return local.date === date && local.minutes >= RELEASE_MINUTE && local.minutes < 570;
}

async function savePublishedForecast(dataDir, signal, timestamp) {
  if (!dataDir || !signal || !isPublished(signal.date,signal.direction,timestamp)) return;
  const directory = path.join(dataDir,'forecast-published');
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const data = JSON.stringify({date:signal.date,direction:signal.direction,at:timestamp});
  await fs.writeFile(path.join(directory,signal.date+'.json'),data,{flag:'wx',mode:0o600})
    .catch(error => { if (error.code !== 'EEXIST') throw error; });
}

async function readPublishedForecasts(dataDir, dates) {
  const forecasts = new Map();
  if (!dataDir) return forecasts;
  const archive = await fs.readFile(path.join(dataDir,'forecast-morning.jsonl'),'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const wanted = new Set(dates);
  for (const line of archive.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (wanted.has(row.date) && isPublished(row.date,row.baseline?.direction,Date.parse(row.capturedAt))) {
        forecasts.set(row.date,row.baseline.direction);
      }
    } catch (_) { /* Ignore an incomplete archive line. */ }
  }
  await Promise.all(dates.map(async date => {
    const file = await fs.readFile(path.join(dataDir,'forecast-published',date+'.json'),'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!file) return;
    try {
      const row = JSON.parse(file);
      if (row.date === date && isPublished(date,row.direction,row.at)) forecasts.set(date,row.direction);
    } catch (_) { /* Fall back to the morning archive or historical replay. */ }
  }));
  return forecasts;
}

function completedSessions(series, now) {
  const local = shanghaiNow(now);
  const closed = series.filter(row => datePattern.test(row.date) && Number.isFinite(row.value) && row.value > 0 &&
    (row.date < local.date || (row.date === local.date && local.minutes >= 905)));
  const recent = closed.slice(-11);
  return recent.slice(1).map((row,index) => {
    const previous = recent[index];
    return {date:row.date,actual:row.value > previous.value?'偏涨':row.value < previous.value?'偏跌':'平盘'};
  });
}

function latestResults(sessions, published, replayRows) {
  const replay = new Map(replayRows.filter(row => Number.isFinite(row.predicted))
    .map(row => [row.date,row.predicted >= 0?'偏涨':'偏跌']));
  return sessions.slice().reverse().map(({date,actual}) => {
    const live = published.get(date);
    const predicted = live || replay.get(date) || null;
    return {date,predicted,actual,correct:predicted === null?null:predicted === actual,
      source:live?'published':predicted?'replay':null};
  });
}

module.exports = {savePublishedForecast,readPublishedForecasts,completedSessions,latestResults};
