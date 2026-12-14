'use strict';
const {schedule}=require('./release-lifecycle');

const fs = require('node:fs/promises');
const path = require('node:path');
const {shanghaiNow} = require('./market-forecast');
const history = (require('./market-data').loadMarketData('nasdaq-quota-notices.json'));
const overseasHistory = (require('./market-data').loadMarketData('overseas-quota-notices.json'));
const dayMs = 86400000;

// Full market holidays. Half-day sessions remain in the series.
const holidays = new Set([
  '2025-10-01', '2025-10-02', '2025-10-03', '2025-10-06', '2025-10-07', '2025-10-08',
  '2025-11-27', '2025-12-25', '2026-01-01', '2026-01-02', '2026-01-19',
  '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-23',
  '2026-04-03', '2026-04-06', '2026-05-01', '2026-05-04', '2026-05-05', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-09-25',
  '2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07',
  '2026-11-26', '2026-12-25',
]);

function isDealingDay(date) {
  const day = new Date(date).getUTCDay();
  return day !== 0 && day !== 6 && !holidays.has(date);
}

function summarize(values) {
  const amounts = values.filter(Number.isFinite);
  return {
    total: amounts.length ? Math.round(amounts.reduce((sum, value) => sum + value, 0) * 100) / 100 : null,
    unknown: values.filter(value => value === null).length,
    unlimited: values.filter(value => value === 'open').length,
    shares: values.length,
  };
}

function currentShares(funds) {
  return funds.map(({name,code,status,dailyLimit,notice}) => {
    const limit = status === 'open' ? 'open' : status === 'limited' ? dailyLimit :
      ['paused', 'closed', 'offering'].includes(status) ? 0 : null;
    return {name,code,limit,notice};
  });
}

function announcementShares(date) {
  return history.products.flatMap(({name,shares,events}) => {
    const notice = events.findLast(event => event[0] <= date);
    return shares.map(([code,shareClass]) => ({
      name:shareClass ? `${name} ${shareClass}` : name,code,limit:notice?.[1] ?? null,
      effective:notice?.[0],notice:notice?.[2],
    }));
  });
}

function overseasPoint(fund, date, snapshot) {
  const closure = fund.closures[date];
  const announcement = date <= overseasHistory.through ? fund.events.findLast(event=>event[0]<=date) : null;
  const confirmed = snapshot && snapshot.limit !== null;
  const limit = closure ? 0 : confirmed ? snapshot.limit : announcement?.[1] ?? null;
  const notice = closure || (limit === announcement?.[1] ? announcement[2] : null);
  const sourceUrl = !notice ? null : notice.startsWith('AN') ? `https://pdf.dfcfw.com/pdf/H2_${notice}_1.pdf` : notice;
  return {date,limit,sourceUrl};
}

function createNasdaqQuotaYear(refreshQuota, dataDir, now) {
  const archivePath = dataDir && path.join(dataDir, 'nasdaq-quota-daily.jsonl');
  let archived = false, snapshots = new Map(), pending;

  function loadArchive() {
    if (!archivePath || archived) return Promise.resolve();
    if (!pending) pending = fs.readFile(archivePath, 'utf8').then(text => {
      for (const line of text.split('\n')) {
        if (!line) continue;
        try {
          const row = JSON.parse(line);
          // Earlier records grouped share classes and cannot establish individual limits.
          if (/^\d{4}-\d{2}-\d{2}$/.test(row.date) && Number.isInteger(row.shares)) snapshots.set(row.date,row);
        } catch (_) { /* Skip an incomplete archive record. */ }
      }
    }).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    }).then(() => { archived = true; }).finally(() => { pending = null; });
    return pending;
  }

  let recording;
  async function record() {
    const local = shanghaiNow(now());
    if (recording || !isDealingDay(local.date) || local.minutes < 9 * 60 || local.minutes >= 17 * 60) return;
    recording = (async () => {
      await loadArchive();
      const shouldArchive = local.minutes >= 14 * 60 && !snapshots.has(local.date);
      const quota = await refreshQuota(shouldArchive ? undefined : {ifMissingOnDate:local.date});
      if (!shouldArchive || quota.stale || shanghaiNow(quota.fetchedAt).date !== local.date) return;
      const funds = currentShares(quota.funds);
      const overseas = currentShares(quota.comparisonFunds ?? []);
      const row = {date:local.date,...summarize(funds.map(fund=>fund.limit)),source:'snapshot',funds,overseas};
      await fs.appendFile(archivePath,JSON.stringify(row)+'\n',{mode:0o600});
      snapshots.set(row.date,row);
    })();
    try { await recording; } finally { recording = null; }
  }

  if (archivePath) {
    const tick = () => record().catch(error => console.error('[纳指申购额度归档]',error.message));
    schedule(tick,10 * 60 * 1000);
  }

  return async function read(quota, detailDate) {
    await loadArchive();
    const today = shanghaiNow(now()).date;
    const liveDate = quota && shanghaiNow(quota.fetchedAt).date;
    const liveFunds = quota ? currentShares(quota.funds) : [];
    const current = quota && {date:liveDate,...summarize(liveFunds.map(fund=>fund.limit)),dealing:isDealingDay(liveDate)};
    const through = Date.parse(today);
    const start = history.start ?? [...snapshots.keys()].sort()[0] ?? today;
    const comparisonStart = new Date(through - 365 * dayMs).toISOString().slice(0,10);
    const useQuotaToday = today === liveDate && (!quota.stale || !snapshots.has(today));
    const liveOverseas = useQuotaToday ? currentShares(quota.comparisonFunds ?? []) : [];
    if (detailDate) {
      let funds = [];
      if (detailDate >= start && detailDate <= today && isDealingDay(detailDate)) {
        if (detailDate === today && useQuotaToday) funds = liveFunds;
        else if (snapshots.has(detailDate)) funds = snapshots.get(detailDate).funds ?? [];
        else if (detailDate <= history.through) funds = announcementShares(detailDate);
      }
      const amount = fund => Number.isFinite(fund.limit) ? fund.limit : -1;
      const ranked = funds.slice().sort((a,b)=>amount(b)-amount(a)||a.code.localeCompare(b.code));
      return {date:detailDate,funds:ranked};
    }
    const series = [];
    for (let t = Date.parse(start); t <= through; t += dayMs) {
      const date = new Date(t).toISOString().slice(0,10);
      if (!isDealingDay(date)) continue;
      if (date === today && useQuotaToday) {
        series.push({date,...current,source:quota.stale?'snapshot':'live'});
      } else if (snapshots.has(date)) {
        const {funds,overseas,...summary} = snapshots.get(date);
        series.push(summary);
      } else if (date <= history.through) {
        const totals = summarize(announcementShares(date).map(fund=>fund.limit));
        series.push({date,...totals,source:'announcement'});
      } else {
        series.push({date,total:null,source:'missing'});
      }
    }
    const comparisonDates = series.filter(point=>point.date>=comparisonStart);
    const comparison = overseasHistory.funds.map(fund=>({
      code:fund.code,name:fund.name,points:comparisonDates.map(({date})=>{
        const rows = date===today && useQuotaToday ? liveOverseas : snapshots.get(date)?.overseas;
        return overseasPoint(fund,date,rows?.find(row=>row.code===fund.code));
      }),
    }));
    const latestSaved = series.findLast(point=>point.source!=='missing');
    const latest = latestSaved && (!current || latestSaved.date > current.date)
      ? {date:latestSaved.date,total:latestSaved.total,unknown:latestSaved.unknown,
        unlimited:latestSaved.unlimited,shares:latestSaved.shares,dealing:true}
      : current;
    return {start,end:today,current:latest,series,comparisonStart,comparison};
  };
}

module.exports = {createNasdaqQuotaYear};
