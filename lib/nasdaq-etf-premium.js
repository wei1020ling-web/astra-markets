'use strict';
const {schedule}=require('./release-lifecycle');

const fs = require('node:fs/promises');
const path = require('node:path');
const {shanghaiNow} = require('./market-forecast');
const historicalCloses = (require('./market-data').loadMarketData('nasdaq-etf-premium-history.json'));

const etfs = [
  ['sh513100', '国泰'], ['sh513110', '华泰柏瑞'], ['sh513300', '华夏'],
  ['sh513390', '博时'], ['sh513870', '富国'], ['sz159501', '嘉实'],
  ['sz159513', '大成'], ['sz159632', '华安'], ['sz159659', '招商'],
  ['sz159660', '汇添富'], ['sz159696', '易方达'], ['sz159941', '广发'],
];
const quoteUrl = 'https://qt.gtimg.cn/q=' + etfs.map(([symbol]) => symbol).join(',');

function parseQuotes(text, fetchedAt) {
  const quotes = new Map();
  for (const [, symbol, payload] of text.matchAll(/v_((?:sh|sz)\d{6})="([^"\r\n]*)"/g)) {
    const fields = payload.split('~');
    const timestamp = fields[30];
    const price = Number(fields[3]);
    if (fields[2] !== symbol.slice(2) || fields[61] !== 'ETF' || fields[82] !== 'CNY' ||
        !/^\d{14}$/.test(timestamp) || !Number.isFinite(price) || price <= 0) continue;
    const time = timestamp.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3 $4:$5:$6');
    const tradedAt = Date.parse(time.replace(' ', 'T') + '+08:00');
    if (!Number.isFinite(tradedAt) || tradedAt > fetchedAt + 60000) continue;
    // Tencent pairs the ETF reference value at field 78 with its premium at 77.
    const reference = Number(fields[78]);
    const premium = reference > 0 ? (price / reference - 1) * 100 : NaN;
    const quotedPremium = fields[77]?.trim() ? Number(fields[77]) : NaN;
    const valid = Number.isFinite(premium) && Number.isFinite(quotedPremium) && Math.abs(premium - quotedPremium) <= 0.05;
    quotes.set(symbol, {
      time, price, reference:valid ? reference : null, premium:valid ? premium : null,
      traded:Number(fields[6]) > 0,
    });
  }
  return quotes;
}

function createNasdaqEtfPremium(request, cached, now, dataDir) {
  const lastQuotes = new Map();
  const loadQuotes = () => cached('nasdaq-etf-premium', 60000, async () => {
    const fetchedAt = now();
    const quotes = await request(quoteUrl, 'gb18030', 8000).then(body => parseQuotes(body, fetchedAt)).catch(() => new Map());
    const funds = etfs.map(([symbol, manager]) => {
      const quote = quotes.get(symbol);
      const last = lastQuotes.get(symbol);
      const useNew = quote && (!last || quote.time > last.time ||
        (quote.time === last.time && (quote.premium !== null || last.premium === null)));
      if (useNew) lastQuotes.set(symbol, quote);
      return {symbol, code:symbol.slice(2), manager, ...(useNew ? quote : last), retained:!useNew && Boolean(last)};
    });
    const asOf = funds.map(fund => fund.time ?? '').sort().at(-1) || null;
    const coverage = funds.filter(fund => Number.isFinite(fund.premium) &&
      !fund.retained && fund.time.slice(0,10) === asOf.slice(0,10)).length;
    return {funds, asOf, coverage, source:'腾讯财经'};
  });

  const archive = dataDir && path.join(dataDir, 'nasdaq-etf-premium-daily.jsonl');
  // Historical rows contain the instrument code, unadjusted close, and closing IOPV.
  const closes = new Map(historicalCloses);
  let loaded, recording;
  function loadArchive() {
    if (!archive) return Promise.resolve();
    loaded ??= fs.readFile(archive, 'utf8').then(text => {
      for (const line of text.split('\n').filter(Boolean)) {
        try {
          const [date, rows] = JSON.parse(line);
          if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Array.isArray(rows) &&
              rows.length > (closes.get(date)?.length ?? 0)) closes.set(date, rows);
        } catch (_) { /* Ignore an incomplete archive entry. */ }
      }
    }).catch(error => {
      if (error.code === 'ENOENT') return;
      loaded = null;
      throw error;
    });
    return loaded;
  }

  function recordClose(snapshot, local) {
    const date = snapshot.asOf?.slice(0,10);
    if (!date || date > local.date || (date === local.date && local.minutes < 15 * 60 + 5)) return;
    recording ??= (async () => {
      await loadArchive();
      const previous = closes.get(date) ?? [];
      if (previous.length === etfs.length) return;
      const rows = new Map(previous.map(row => [row[0], row]));
      for (const fund of snapshot.funds) {
        if (!fund.retained && fund.traded && Number.isFinite(fund.premium) &&
            fund.time.slice(0,10) === date && fund.time.slice(11,16) >= '15:00' && !rows.has(fund.code)) {
          rows.set(fund.code, [fund.code, fund.price, fund.reference]);
        }
      }
      if (rows.size === previous.length) return;
      const next = [...rows.values()].sort((a,b) => a[0].localeCompare(b[0]));
      if (archive) await fs.appendFile(archive, JSON.stringify([date, next])+'\n', {mode:0o600});
      closes.set(date, next);
    })().finally(() => { recording = null; });
    return recording;
  }

  const reportError = error => console.error('[纳指 ETF 收盘折溢价归档]', error.message);
  if (archive) {
    const tick = async () => {
      const local = shanghaiNow(now());
      if (local.weekday === 'Sat' || local.weekday === 'Sun' || local.minutes < 15 * 60 + 5) return;
      await loadArchive();
      if (closes.get(local.date)?.length !== etfs.length) await recordClose(await loadQuotes(), local);
    };
    const collect = () => tick().catch(reportError);
    schedule(collect, 10 * 60 * 1000);
  }

  return async () => {
    const local = shanghaiNow(now());
    const quote = await loadQuotes();
    try {
      await loadArchive();
      await recordClose(quote, local);
    } catch (error) { reportError(error); }
    const through = local.minutes >= 15 * 60 + 5 ? local.date : '';
    const history = [...closes].filter(([date]) => date < local.date || date === through)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, rows]) => ({
        date, count:rows.length,
        average:rows.reduce((sum, [, price, reference]) => sum + (price / reference - 1) * 100, 0) / rows.length,
      }));
    return {...quote, history};
  };
}

module.exports = {createNasdaqEtfPremium};
