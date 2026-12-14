'use strict';
const {schedule}=require('./release-lifecycle');

const fs = require('node:fs/promises');
const path = require('node:path');
const {parseIndexHistory} = require('./macro');
const {shanghaiNow} = require('./market-forecast');

const RELEASE_MINUTE = 8 * 60 + 40;
const FIVE_MINUTES = 300000;
const MINUTE = 60000;
const DAY = 86400000;
const KEY = 'forecast-morning.jsonl';
const MARKETS = [
  {key:'nikkei', symbol:'^N225', zone:'Asia/Tokyo', session:'日本早盘', delay:20},
  {key:'kospi', symbol:'^KS11', zone:'Asia/Seoul', session:'韩国早盘', delay:20},
  {key:'qqq', symbol:'QQQ', zone:'America/New_York', session:'美股盘后', delay:5, extended:true},
  {key:'nasdaqFuture', symbol:'NQ=F', zone:'America/New_York', session:'纳指期货夜间', delay:10, extended:true}
];

function releaseTime(date) {
  return Date.parse(date + 'T08:40:00+08:00');
}

function parseBars(body, market) {
  const quote = JSON.parse(body).chart?.result?.[0];
  if (quote?.meta?.symbol !== market.symbol || quote.meta.exchangeTimezoneName !== market.zone ||
      !Array.isArray(quote.timestamp) || !Array.isArray(quote.indicators?.quote?.[0]?.close)) {
    throw new Error('分钟行情数据格式异常');
  }
  const closes = quote.indicators.quote[0].close;
  return quote.timestamp.flatMap((time, index) => {
    const start = time * 1000;
    const price = closes[index];
    return Number.isInteger(time) && start % FIVE_MINUTES === 0 && Number.isFinite(price) && price > 0
      ? [{start, end:start + FIVE_MINUTES, price}] : [];
  }).sort((a,b) => a.start-b.start);
}

function newYorkSession(cutoff) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', hourCycle:'h23'
  }).formatToParts(cutoff).map(part => [part.type,part.value]));
  const date = parts.year + '-' + parts.month + '-' + parts.day;
  const midnight = cutoff - (Number(parts.hour) * 60 + Number(parts.minute)) * MINUTE;
  return {date, close:midnight+16*60*MINUTE, futuresOpen:midnight+18*60*MINUTE};
}

function getFeature(market, bars, daily, date) {
  const cutoff = releaseTime(date);
  const midnight = Date.parse(date + 'T00:00:00Z');
  const previous = daily.filter(row => row.date < date).at(-1);
  let start = midnight;
  // Historical bars are available now but a delayed feed might not have published
  // the final minutes when the forecast went out.
  let end = cutoff - market.delay*MINUTE;
  let reference = previous?.value;
  if (market.key === 'nasdaqFuture') {
    const {futuresOpen} = newYorkSession(cutoff);
    const first = bars.find(bar => bar.start >= futuresOpen && bar.start <= futuresOpen + 15*MINUTE);
    if (!first) return null;
    reference = first.price;
    start = first.end;
  } else {
    if (!previous || Date.parse(previous.date) < midnight - 5*DAY) return null;
    if (market.key === 'qqq') {
      const session = newYorkSession(cutoff);
      if (previous.date !== session.date) return null;
      start = session.close;
      end = Math.min(end, start + 4*60*MINUTE);
    }
  }
  const quote = bars.findLast(bar => bar.start >= start && bar.end <= end && bar.end > end - 20*MINUTE);
  if (!quote || !Number.isFinite(reference) || reference <= 0) return null;
  return {symbol:market.symbol, session:market.session, barEnd:new Date(quote.end).toISOString(),
    change:(quote.price/reference - 1)*100};
}

async function fetchMorningMarkets(request, range = '5d') {
  return Promise.all(MARKETS.map(async market => {
    const query = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(market.symbol);
    try {
      const [intraday, daily] = await Promise.all([
        request(query + '?range=' + range + '&interval=5m&includePrePost=' + Boolean(market.extended)),
        market.key === 'nasdaqFuture' ? null : request(query + '?range=3mo&interval=1d')
      ]);
      return {market, bars:parseBars(intraday,market), daily:daily ? parseIndexHistory(daily,market.symbol,market.zone) : []};
    } catch (_) {
      return {market,bars:[],daily:[]};
    }
  }));
}

function morningFeatures(markets, date) {
  return Object.fromEntries(markets.map(({market,bars,daily}) => [market.key,getFeature(market,bars,daily,date)]));
}

function startMorningCollection({dataDir, request, loadForecast, now = Date.now}) {
  let attemptedDate;
  function tick() {
    const local = shanghaiNow(now());
    if (local.date === attemptedDate || ['Sat','Sun'].includes(local.weekday) ||
        local.minutes < RELEASE_MINUTE || local.minutes >= RELEASE_MINUTE + 2) return;
    attemptedDate = local.date;
    const file = path.join(dataDir,KEY);
    return (async () => {
      const history = await fs.readFile(file,'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      if (history.split('\n').some(line => line.startsWith('{"date":"' + local.date + '"'))) return;
      const [snapshot, forecast] = await Promise.all([
        fetchMorningMarkets(request).then(markets => ({
          date:local.date, cutoff:new Date(releaseTime(local.date)).toISOString(),
          capturedAt:new Date(now()).toISOString(), features:morningFeatures(markets,local.date)
        })),
        loadForecast(local).catch(() => null)
      ]);
      const signal = forecast?.leader?.signal;
      snapshot.baseline = signal?.date === local.date
        ? {model:forecast.leader.id,direction:signal.direction} : null;
      await fs.appendFile(file,JSON.stringify(snapshot)+'\n',{mode:0o600});
    })().catch(error => console.error('[早盘行情采集]',error.message));
  }
  schedule(tick,15000);
}

module.exports = {RELEASE_MINUTE, releaseTime, getFeature, parseBars, fetchMorningMarkets, morningFeatures, startMorningCollection};
