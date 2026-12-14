'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {json, readBody} = require('./http');
const {shanghaiNow} = require('./market-forecast');

const CUTOFF = 9 * 60 + 15;
const SETTLEMENT_START = 15 * 60 + 15;
const POOL_PER_PARTICIPANT_CENTS = 200_000;
const LEGACY_POOL_CENTS = 1_000_000;
const rankNameOrder = new Intl.Collator('zh-CN-u-co-pinyin', {numeric:true, sensitivity:'base'});
const HOLIDAYS = ['元旦', '春节', '清明节', '劳动节', '端午节', '中秋节', '国庆节'];
const SSE_2026 = [
  ['2026-01-01','2026-01-03'], ['2026-02-15','2026-02-23'], ['2026-04-04','2026-04-06'],
  ['2026-05-01','2026-05-05'], ['2026-06-19','2026-06-21'], ['2026-09-25','2026-09-27'],
  ['2026-10-01','2026-10-07'],
];

function exchangeCalendar(html, year) {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|　/g, ' ').replace(/\s+/g, ' ');
  const body = text.split(new RegExp(year + '\\s*年\\s*休市安排'))[1]?.split(/相关公告|\d{4}\s*年\s*休市安排/)[0];
  if (!body) return null;
  const iso = (y, m, d) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const ranges = HOLIDAYS.map(name => {
    const match = body.match(new RegExp(name + '\\s*[：:]\\s*(?:(\\d{4})年)?(\\d{1,2})月(\\d{1,2})日\\s*(?:[（(][^）)]*[）)]\\s*)?(?:(?:至|—|－)\\s*(?:(\\d{4})年)?(?:(\\d{1,2})月)?(\\d{1,2})日\\s*(?:[（(][^）)]*[）)]\\s*)?)?休市'));
    if (!match) return null;
    const [, startYear, startMonth, startDay, endYear, endMonth, endDay] = match;
    const start = iso(startYear || year, startMonth, startDay);
    const end = iso(endYear || startYear || year, endMonth || startMonth, endDay || startDay);
    return end >= start ? [start, end] : null;
  });
  return ranges.every(Boolean) ? ranges : null;
}

function tradingDay(date, calendar) {
  const weekday = new Date(date).getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  if (!calendar) return null;
  return !calendar.some(([start, end]) => date >= start && date <= end);
}

function prevTradingDay(date, calendars) {
  const day = new Date(date);
  for (let i = 0; i < 25; i++) {
    day.setUTCDate(day.getUTCDate() - 1);
    const key = day.toISOString().slice(0, 10);
    const open = tradingDay(key, calendars.get(key.slice(0, 4)));
    if (open !== false) return open ? key : null;
  }
  return null;
}

function communityRound(date, round, open, signedIn) {
  const votes = Object.values(round?.votes ?? {});
  const up = votes.filter(vote => vote.direction === 'up').length;
  const summary = {
    date,
    open,
    up,
    down: votes.length - up,
    ...(round?.outcome ? {outcome: {direction: round.outcome.direction, change: round.outcome.change}} : {}),
  };
  if (signedIn) {
    summary.votes = votes
      .map(({username, direction}) => ({username, direction}))
      .sort((a, b) => a.username.localeCompare(b.username, 'zh-CN'));
  }
  return summary;
}

function poolFor(votes = {}) {
  return Object.keys(votes).length * POOL_PER_PARTICIPANT_CENTS;
}

function distributePool(votes, outcome, poolCents = poolFor(votes)) {
  if (outcome.direction === 'flat') return {poolCents, payouts:{}};
  const winners = Object.keys(votes).filter(id => votes[id].direction === outcome.direction);
  if (!winners.length) return {poolCents, payouts:{}};
  const share = Math.floor(poolCents / winners.length);
  const remainder = poolCents % winners.length;
  // Use the date and account ID to distribute rounding cents consistently on retries.
  const ordered = remainder ? winners.map(id => [id,createHash('sha256').update(outcome.date+'\0'+id).digest('hex')])
    .sort((a,b)=>a[1].localeCompare(b[1])).map(([id])=>id) : winners;
  return {poolCents, payouts:Object.fromEntries(ordered.map((id,i)=>[id,share+(i<remainder?1:0)]))};
}

function awardSummary(award, userId) {
  const {poolCents, payouts} = award;
  const amounts = Object.values(payouts);
  const winners = amounts.length;
  return {poolCents, winners, paidCents:amounts.reduce((sum,amount)=>sum+amount,0),
    minCents:winners?amounts.reduce((min,amount)=>Math.min(min,amount),Infinity):0,
    maxCents:amounts.reduce((max,amount)=>Math.max(max,amount),0),
    ...(award.recordsRemoved?{recordsRemoved:true}:{}),
    ownCents:userId?(Object.hasOwn(payouts,userId)?payouts[userId]:0):null};
}

function leaderboard(rounds, userId) {
  const people = new Map();
  for (const {votes, outcome, award} of Object.values(rounds)) {
    const scored = outcome && outcome.direction !== 'flat';
    if (!scored && !userId) continue;
    for (const [id, {username, direction}] of Object.entries(votes)) {
      const item = people.get(id) ?? {id, username, coinsCents: 0, hits: 0, total: 0};
      if (scored) {
        item.total++;
        if (direction === outcome.direction) item.hits++;
        if (Object.hasOwn(award.payouts,id)) item.coinsCents += award.payouts[id];
      }
      people.set(id, item);
    }
  }
  const ordered = [...people.values()].sort((a,b)=>
    b.coinsCents-a.coinsCents || rankNameOrder.compare(a.username,b.username));
  let rankedCount = 0;
  let rank = 0;
  let previousScore;
  const ranking = ordered.map(({id,...row}) => {
    if (!row.total) return {...row,rank:null,own:id===userId};
    rankedCount++;
    if (row.coinsCents !== previousScore) rank = rankedCount;
    previousScore = row.coinsCents;
    return {...row,rank,own:id===userId};
  });
  return {ranking, mine:ranking.find(row=>row.own) ?? null};
}

function createFinancePredictions({dataDir, userFor, loadCalendar, loadHistory, loadQuote, balanceFor, now = Date.now}) {
  const filename = path.join(dataDir, 'finance-predictions.json');
  const calendars = new Map([['2026', SSE_2026]]);
  let rounds;
  let pending;

  function readRounds() {
    if (rounds) return rounds;
    let saved;
    try { saved = JSON.parse(fs.readFileSync(filename, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return rounds = {};
    }
    if (saved?.version !== 1 || !saved.rounds || Array.isArray(saved.rounds) || typeof saved.rounds !== 'object') {
      throw new Error('竞猜数据版本不受支持');
    }
    const legacy = Object.entries(saved.rounds).filter(([,round])=>round.outcome&&!round.award);
    if (!legacy.length) return rounds = saved.rounds;
    const migrated = {...saved.rounds};
    for (const [date, round] of legacy) {
      migrated[date] = {...round, award:distributePool(round.votes,round.outcome,LEGACY_POOL_CENTS)};
    }
    save(migrated);
    return rounds;
  }

  function save(next) {
    const temporary = filename + '.tmp';
    fs.mkdirSync(dataDir, {recursive: true});
    try {
      fs.writeFileSync(temporary, JSON.stringify({version: 1, rounds: next}), {mode: 0o600});
      fs.renameSync(temporary, filename);
    } catch (error) {
      fs.rmSync(temporary, {force: true});
      throw error;
    }
    rounds = next;
  }

  function earnedCents(id){
    return Object.values(readRounds()).reduce((sum,round)=>sum+(round.award?.payouts[id]??0),0);
  }

  function purgeUser(id) {
    const current=readRounds();
    const next={...current};
    let changed=false;
    for (const [date,round] of Object.entries(current)) {
      const vote=Object.hasOwn(round.votes,id);
      const payout=round.award&&Object.hasOwn(round.award.payouts,id);
      if (!vote&&!payout) continue;
      const updated={...round,votes:{...round.votes}};
      delete updated.votes[id];
      if (payout) {
        updated.award={...round.award,recordsRemoved:true,payouts:{...round.award.payouts}};
        delete updated.award.payouts[id];
      }
      next[date]=updated;
      changed=true;
    }
    if (changed) save(next);
  }

  async function calendarFor(year) {
    if (calendars.has(year)) return calendars.get(year);
    try {
      const ranges = exchangeCalendar(await loadCalendar(), year);
      if (ranges) calendars.set(year, ranges);
      return ranges;
    } catch {
      return null;
    }
  }

  async function isTradingDay(date) {
    const year = date.slice(0,4);
    return tradingDay(date, calendars.get(year)) ?? tradingDay(date, await calendarFor(year));
  }

  async function openRound() {
    for (;;) {
      const snapshot = shanghaiNow(now());
      const afterCutoff = snapshot.minutes >= CUTOFF;
      const day = new Date(snapshot.date);
      if (afterCutoff) day.setUTCDate(day.getUTCDate() + 1);

      let date = null;
      for (let i = 0; i < 25; i++) {
        const candidate = day.toISOString().slice(0, 10);
        const trading = await isTradingDay(candidate);
        if (trading === null) break;
        if (trading) {
          date = candidate;
          break;
        }
        day.setUTCDate(day.getUTCDate() + 1);
      }

      const current = shanghaiNow(now());
      if (current.date === snapshot.date && (current.minutes >= CUTOFF) === afterCutoff) {
        return {date, today: current.date};
      }
    }
  }

  async function updateOutcomes() {
    const {date, minutes} = shanghaiNow(now());
    const dates = Object.entries(readRounds()).filter(([key, round]) => key < date && !round.outcome).map(([key]) => key);
    if (minutes >= SETTLEMENT_START && !rounds[date]?.outcome && await isTradingDay(date)) dates.push(date);
    if (!dates.length) return;
    const years = new Set(dates.map(day=>day.slice(0,4)));
    for (const day of dates) if (day.slice(5,7) === '01') years.add(String(Number(day.slice(0,4))-1));
    const [history, quote] = await Promise.all([
      loadHistory(),
      dates.includes(date) ? loadQuote().catch(()=>null) : null,
      ...[...years].map(calendarFor),
    ]);
    const prices = new Map(history.map(row => [row.date, row.value]));
    const next = {...rounds};
    let changed = false;
    for (const day of dates) {
      const prior = prevTradingDay(day, calendars);
      const close = prices.get(day), previous = prices.get(prior);
      if (!(close > 0 && previous > 0)) continue;
      if (day === date) {
        if (quote?.time?.slice(0,10) !== day || quote.time.slice(11,16) < '15:00' ||
            !(quote.price > 0 && quote.previous > 0) ||
            Math.abs(quote.price - close) > 0.005 || Math.abs(quote.previous - previous) > 0.005) continue;
      }
      const comparison = Math.sign(Math.round(close * 100) - Math.round(previous * 100));
      const outcome = {date:day, close, previous, change:(close / previous - 1) * 100,
        direction:comparison > 0 ? 'up' : comparison < 0 ? 'down' : 'flat'};
      const round = next[day] ?? {votes:{}};
      next[day] = {...round, outcome, award:distributePool(round.votes,outcome)};
      changed = true;
    }
    if (changed) save(next);
  }

  function settle() {
    pending ??= updateOutcomes().finally(()=>{ pending = null; });
    return pending;
  }

  async function route(req, res) {
    if (req.method !== 'GET' && req.method !== 'POST') return json(res,405,{error:'方法不支持'});
    let user = userFor(req);
    if (req.method === 'POST' && !user) return json(res,401,{error:'登录 Astra Markets 后即可竞猜'});
    const body = req.method === 'POST' ? await readBody(req) : null;
    const {date, today} = await openRound();
    const current = readRounds()[date];
    const status = date ? 'open' : 'calendar';
    if (req.method === 'POST') {
      user = userFor(req);
      if (!user) return json(res,401,{error:'登录已过期，请重新登录'});
      if (!['up','down'].includes(body?.direction)) return json(res,400,{error:'请选择看涨或看跌'});
      const submittedAt = shanghaiNow(now());
      if (body.date !== date || status !== 'open' || current?.outcome || submittedAt.date !== today ||
          (date === today && submittedAt.minutes >= CUTOFF)) {
        return json(res,409,{error:'本轮提交已截止或尚未开放，请刷新查看'});
      }
      const vote = {username:user.username, direction:body.direction};
      const round = {...current, votes:{...current?.votes, [user.id]:vote}};
      save({...rounds,[date]:round});
      return json(res,200,{date, direction:vote.direction});
    }
    const own = current?.votes[user?.id]?.direction ?? null;
    const todayOwn = rounds[today]?.votes[user?.id]?.direction ?? null;
    const dates = Object.keys(rounds).sort().reverse();
    const settled = dates.map(key => rounds[key]).find(round=>round.outcome);
    const latest = settled ? {...settled.outcome, award:awardSummary(settled.award,user?.id)} : null;
    const closedDates = dates.filter(key => key <= today && key !== date).slice(0, 60);
    const community = [];
    if (date) community.push(communityRound(date, current, true, !!user));
    for (const closedDate of closedDates) {
      community.push(communityRound(closedDate, rounds[closedDate], false, !!user));
    }
    return json(res,200,{
      date, today, status, signedIn:!!user, own, todayOwn, dailyPoolCents:poolFor(current?.votes),
      ...(user&&balanceFor?{walletBalanceCents:balanceFor(user.id)}:{}),
      latest, community, ...leaderboard(rounds,user?.id),
    });
  }

  function userPredictions(userId) {
    const all = readRounds();
    const items = [];
    for (const [date, round] of Object.entries(all)) {
      const vote = round?.votes?.[userId];
      if (!vote) continue;
      const outcome = round.outcome ?? null;
      const payout = outcome ? (Object.hasOwn(round.award?.payouts ?? {}, userId) ? round.award.payouts[userId] : 0) : null;
      const status = !outcome ? 'pending'
        : outcome.direction === 'flat' ? 'refund'
        : vote.direction === outcome.direction ? 'won' : 'lost';
      items.push({
        id: 'ashare-' + date,
        category: 'ashare',
        isParlay: false,
        date,
        placedAt: null,
        sortAt: Date.parse(date + 'T15:00:00+08:00') || 0,
        stakeCents: 0,
        payoutCents: payout,
        poolCents: round.award?.poolCents ?? poolFor(round.votes),
        status,
        selections: [{
          match: `${date} 上证指数涨跌竞猜`,
          date,
          choice: vote.direction === 'up' ? '看涨' : '看跌',
          result: outcome
            ? (outcome.direction === 'up' ? '收涨' : outcome.direction === 'down' ? '收跌' : '平盘作废') +
              (Number.isFinite(outcome.change) ? ` (${outcome.change >= 0 ? '+' : ''}${outcome.change.toFixed(2)}%)` : '')
            : '待收盘结算',
        }],
      });
    }
    return items.sort((a, b) => (b.sortAt ?? 0) - (a.sortAt ?? 0));
  }

  return {route, settle, purgeUser, earnedCents, userPredictions};
}

module.exports = {createFinancePredictions, exchangeCalendar, SSE_2026, tradingDay, prevTradingDay};
