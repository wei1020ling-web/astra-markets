'use strict';

const { shanghaiNow } = require('./market-forecast');
const {
  parseTencentIntradaySessions,
  lookupCumulativeAt,
  computeSameTimeAndForecast,
} = require('./a-share-turnover-model');

const topicHost = 'push2ex.eastmoney.com';
const listHost = 'https://push2delay.eastmoney.com/api/qt/clist/get';
const sinaList = 'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData';
const sinaSectors = 'https://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php';
const listFilters = { sectors: 'm:90 t:2', chinext: 'm:0 t:80', star: 'm:1 t:23' };
const stockLists = {
  chinext: { node: 'cyb', code: /^30[01]\d{3}$/ },
  star: { node: 'kcb', code: /^68[89]\d{3}$/ },
};
const turnoverMarkets = [['sh000001', '1.000001'], ['sz399106', '0.399106']];
const bands = [
  [-11, -11, '跌停'], [-10, -8, '≤−8'], [-7, -5, '−7～−5'], [-4, -3, '−4～−3'], [-2, -1, '−2～−1'],
  [0, 0, '平盘'],
  [1, 2, '+1～+2'], [3, 4, '+3～+4'], [5, 7, '+5～+7'], [8, 10, '≥+8'], [11, 11, '涨停'],
];

function number(value) {
  const valid = typeof value === 'number' || (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value));
  return valid && Number.isFinite(Number(value)) ? Number(value) : null;
}

function dayFromDigits(value) {
  const text = String(value);
  if (!/^\d{8}$/.test(text)) return null;
  const date = text.slice(0, 4) + '-' + text.slice(4, 6) + '-' + text.slice(6);
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(date) ? date : null;
}

function readDistribution(data, today) {
  const date = dayFromDigits(data?.qdate);
  if (!date || date > today || !Array.isArray(data.fenbu)) throw new Error('涨跌分布暂不可用');
  const sizes = new Map();
  for (const item of data.fenbu) {
    const [pair, extra] = Object.entries(item || {});
    const bucket = Number(pair?.[0]), count = pair?.[1];
    if (extra || !Number.isInteger(bucket) || Math.abs(bucket) > 11 || sizes.has(bucket) ||
        !Number.isInteger(count) || count < 0 || count > 20000) throw new Error('涨跌分布格式异常');
    sizes.set(bucket, count);
  }
  const sum = (min, max) => {
    let count = 0;
    for (let bucket = min; bucket <= max; bucket++) count += sizes.get(bucket) ?? 0;
    return count;
  };
  const up = sum(1, 11), down = sum(-11, -1), flat = sum(0, 0);
  if (!up && !down && !flat) throw new Error('暂无有效的涨跌分布');
  return { date, up, down, flat, limitUp: sum(11, 11), limitDown: sum(-11, -11), bands: bands.map(([min, max, label]) =>
    ({ label, count: sum(min, max), direction: Math.sign(min || max) })) };
}

function turnoverQuotes(text, today) {
  const quotes = new Map();
  for (const [, code, line] of text.matchAll(/v_((?:sh|sz)\d{6})="([^"\r\n]*)"/g)) {
    const fields = line.split('~');
    const rawStamp = fields[30] || '';
    const date = dayFromDigits(rawStamp.slice(0, 8));
    const minute = /^\d{4}$/.test(rawStamp.slice(8, 12)) ? rawStamp.slice(8, 12) : null;
    const amount = number(fields[35]?.split('/')[2]);
    if (date && date <= today && amount > 0) quotes.set(code, { date, minute, amount });
  }
  return quotes;
}

function dailyTurnover(text) {
  const { data } = JSON.parse(text);
  return new Map((data?.klines ?? []).flatMap(line => {
    const [date, , , , , , value] = line.split(',');
    const amount = number(value);
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && amount > 0 ? [[date, amount]] : [];
  }));
}

function tencentCloseAmounts(text, code) {
  const sessions = JSON.parse(text).data?.[code]?.data;
  if (!Array.isArray(sessions)) return new Map();
  return new Map(sessions.flatMap(session => {
    const date = dayFromDigits(session.date);
    const close = (session.data ?? []).find(point => typeof point === 'string' && /^1500\s/.test(point));
    const amount = number(close?.trim().split(/\s+/)[3]);
    return date && amount > 0 ? [[date, amount]] : [];
  }));
}

function readSinaList(text, codePattern) {
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(row => {
    const percent = number(row?.changepercent);
    const price = number(row?.trade);
    if (!codePattern.test(row?.code) || typeof row.name !== 'string' || !row.name.trim() ||
        percent === null || !(price > 0)) return [];
    return [{ code: row.code, name: row.name, price, percent, turnover: number(row.amount), up: null, down: null }];
  }).sort((a, b) => b.percent - a.percent);
}

function readSinaSectors(text) {
  const rows = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  return Object.values(rows).flatMap(row => {
    if (typeof row !== 'string') return [];
    const [code, name, , , , change, , amount] = row.split(',');
    const percent = number(change);
    if (!name || percent === null) return [];
    return [{ code, name, price: null, percent, turnover: number(amount), up: null, down: null }];
  }).sort((a, b) => b.percent - a.percent).slice(0, 10);
}

function createAshareMarket({ request, cached, now }) {
  const loadDistribution = today => cached('a-share-market:distribution', 60_000, async () => {
    const query = new URLSearchParams({ ut: '7eea3edcaed734bea9cbfc24409ed989', dpt: 'wz.ztzt' });
    const pathWithQuery = topicHost + '/getTopicZDFenBu?' + query;
    const read = async scheme => readDistribution(JSON.parse(
      await request(scheme + '://' + pathWithQuery, 'utf-8', 2500, 200000)).data, today);
    try {
      return await read('https');
    } catch {
      return read('http');
    }
  });
  const loadIntradaySessions = code => cached('a-share-market:intraday:' + code, 60_000, async () => {
    const raw = await request('https://web.ifzq.gtimg.cn/appstock/app/day/query?code=' + code, 'utf-8', 3500, 250000);
    return parseTencentIntradaySessions(raw, code);
  });
  const closeAmountsFromSessions = sessions => {
    const map = new Map();
    for (const [day, minuteMap] of sessions.entries()) {
      const close = lookupCumulativeAt(minuteMap, '1500');
      if (close > 0) map.set(day, close);
    }
    return map;
  };
  const loadFallbackDailyTurnover = (key, date) => cached('a-share-market:kline:' + key + ':' + date, 20 * 60_000, async () => {
    const query = new URLSearchParams({ secid: key, klt: '101', fqt: '0', lmt: '8', end: date.replaceAll('-', ''),
      fields1: 'f1,f2,f3,f4,f5,f6', fields2: 'f51,f52,f53,f54,f55,f56,f57' });
    const raw = await request('https://push2his.eastmoney.com/api/qt/stock/kline/get?' + query, 'utf-8', 3000, 200000);
    return dailyTurnover(raw);
  });
  const loadTurnoverBundle = today => cached('a-share-market:turnover', 60_000, async () => {
    const codes = turnoverMarkets.map(([code]) => code);
    const quotes = turnoverQuotes(await request('https://qt.gtimg.cn/q=' + codes.join(','), 'gb18030', 3500, 200000), today);
    const [shanghai, shenzhen] = codes.map(code => quotes.get(code));
    if (!shanghai || shanghai.date !== shenzhen?.date) throw new Error('沪深成交额暂不可用');
    const { date } = shanghai;
    const amount = shanghai.amount + shenzhen.amount;
    const quoteMinute = shanghai.minute && shenzhen.minute
      ? (shanghai.minute <= shenzhen.minute ? shanghai.minute : shenzhen.minute)
      : (shanghai.minute || shenzhen.minute || null);

    let change = null, previousDate = null, turnoverSameTime = null, turnoverForecast = null;
    try {
      const [shSessions, szSessions] = await Promise.all(
        turnoverMarkets.map(([code]) => loadIntradaySessions(code).catch(() => new Map()))
      );
      let shDays = closeAmountsFromSessions(shSessions);
      let szDays = closeAmountsFromSessions(szSessions);
      if (![...shDays.keys()].some(day => day < date)) {
        shDays = await loadFallbackDailyTurnover(turnoverMarkets[0][1], date).catch(() => shDays);
      }
      if (![...szDays.keys()].some(day => day < date)) {
        szDays = await loadFallbackDailyTurnover(turnoverMarkets[1][1], date).catch(() => szDays);
      }
      previousDate = [...shDays.keys()].filter(day => day < date && szDays.has(day)).sort().at(-1) ?? null;
      if (previousDate) change = Math.round((amount - (shDays.get(previousDate) + szDays.get(previousDate))) * 100) / 100;

      const modelOut = computeSameTimeAndForecast({
        date,
        quoteMinute,
        currentAmount: amount,
        shSessions,
        szSessions,
      });
      turnoverSameTime = modelOut.sameTime;
      turnoverForecast = modelOut.forecast;
    } catch { /* Current turnover stays available if the historical source is down. */ }

    return {
      turnover: { date, amount, change, previousDate },
      turnoverSameTime,
      turnoverForecast,
    };
  });

  const loadList = view => cached('a-share-market:list:' + view, 120_000, async () => {
    const stockList = stockLists[view];
    if (stockList) {
      const query = new URLSearchParams({ page: '1', num: '10', sort: 'changepercent', asc: '0', node: stockList.node, symbol: '' });
      const rows = await request(sinaList + '?' + query, 'utf-8', 4500, 200000)
        .then(raw => readSinaList(raw, stockList.code)).catch(() => []);
      if (rows.length) return { rows, source: '新浪财经' };
    }
    const query = new URLSearchParams({ pn: '1', pz: '10', po: '1', np: '1', fltt: '2', invt: '2', fid: 'f3',
      fs: listFilters[view], fields: 'f2,f3,f6,f12,f14,f104,f105', ut: 'bd1d9ddb04089700cf9c27f6f7426281' });
    const url = listHost + '?' + query;
    const readList = async address => {
      const { data } = JSON.parse(await request(address, 'utf-8', 3000, 200000));
      if (!Array.isArray(data?.diff)) throw new Error('榜单暂不可用，请稍后刷新');
      return data.diff;
    };
    const diff = await readList(url).catch(async error => {
      if (view !== 'sectors') return readList(url.replace('push2delay.', 'push2.'));
      const rows = await request(sinaSectors, 'gb18030', 4500, 200000).then(readSinaSectors).catch(() => []);
      if (!rows.length) throw error;
      return { rows, source: '新浪行业' };
    });
    if (!Array.isArray(diff)) return diff;
    const rows = diff.flatMap(row => {
      const percent = number(row?.f3);
      if (typeof row?.f12 !== 'string' || typeof row.f14 !== 'string' || !row.f14.trim() || percent === null) return [];
      return [{ code: row.f12, name: row.f14, price: number(row.f2), percent, turnover: number(row.f6),
        up: number(row.f104), down: number(row.f105) }];
    });
    return { rows, source: '东方财富' };
  });

  return async view => {
    if (view !== 'main') return { ...await loadList(view), fetchedAt: now() };
    const today = shanghaiNow(now()).date;
    const orNull = promise => promise.catch(() => null);
    const [distribution, bundle] = await Promise.all([orNull(loadDistribution(today)), orNull(loadTurnoverBundle(today))]);
    const turnover = bundle?.turnover ?? null;
    if (!distribution && !turnover) throw new Error('大盘数据暂不可用，请稍后刷新');
    return {
      distribution,
      turnover,
      turnoverSameTime: bundle?.turnoverSameTime ?? null,
      turnoverForecast: bundle?.turnoverForecast ?? null,
      fetchedAt: now(),
    };
  };
}

module.exports = { createAshareMarket, listFilters };
