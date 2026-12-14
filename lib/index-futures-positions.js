'use strict';

const products = new Set(['IF', 'IH', 'IC', 'IM']);
const rankingUrl = 'http://www.cffex.com.cn/sj/ccpm/';

function summarizeNet(long, short) {
  const longTotal = long.reduce((total, row) => total + row.volume, 0);
  const shortTotal = short.reduce((total, row) => total + row.volume, 0);
  const shortByMember = new Map(short.filter(row => row.member).map(row => [row.member, row]));
  const members = long.flatMap(buy => {
    const sell = shortByMember.get(buy.member);
    if (!sell) return [];
    return [{ name: buy.name, long: buy.volume, short: sell.volume, volume: buy.volume - sell.volume,
      change: buy.change === null || sell.change === null ? null : buy.change - sell.change }];
  }).sort((a, b) => b.volume - a.volume || a.name.localeCompare(b.name, 'zh-CN'));
  return { longTotal, shortTotal, volume: longTotal - shortTotal, members };
}

function parsePositions(text, product, day) {
  if (!/<positionRank>\s*[\s\S]*<\/positionRank>\s*$/.test(text)) return [];
  const contracts = new Map();
  const read = (row, tag) => row.match(new RegExp('<' + tag + '>\\s*([^<>]*?)\\s*</' + tag + '>', 'i'))?.[1];
  for (const [, side, row] of text.matchAll(/<data\s+Value="([12])"[^>]*>([\s\S]*?)<\/data>/g)) {
    const contract = read(row, 'instrumentid');
    if (read(row, 'tradingday') !== day || read(row, 'datatypeid') !== side ||
        read(row, 'productid') !== product || !contract?.startsWith(product) || !/^[A-Z]{2}\d{4}$/.test(contract)) continue;
    const name = read(row, 'shortname');
    const rawRank = read(row, 'rank'), rawVolume = read(row, 'volume');
    const rank = Number(rawRank), volume = Number(rawVolume);
    if (!name || name.length > 80 || !/^\d+$/.test(rawRank ?? '') || rank < 1 || rank > 20 ||
        !/^\d+$/.test(rawVolume ?? '') || !Number.isSafeInteger(volume)) continue;
    const rawChange = read(row, 'varvolume');
    const parsedChange = Number(rawChange);
    const change = /^[-+]?\d+$/.test(rawChange ?? '') && Number.isSafeInteger(parsedChange) ? parsedChange : null;
    const member = read(row, 'partyid');
    if (!contracts.has(contract)) contracts.set(contract, { contract, long: new Map(), short: new Map() });
    (side === '1' ? contracts.get(contract).long : contracts.get(contract).short).set(rank, { rank, name, volume, change, member });
  }
  const ranked = positions => [...positions.values()].sort((a, b) => a.rank - b.rank);
  const publicRows = rows => rows.map(({ rank, name, volume, change }) => ({ rank, name, volume, change }));
  return [...contracts.values()].filter(({ long, short }) => long.size && short.size)
    .sort((a, b) => a.contract.localeCompare(b.contract))
    .map(({ contract, long, short }) => {
      const buy = ranked(long), sell = ranked(short);
      return { contract, long: publicRows(buy), short: publicRows(sell), net: summarizeNet(buy, sell) };
    });
}

function createIndexFuturesPositions({ request, cached, now, shanghaiNow }) {
  const previous = new Map();
  return product => cached('state-team-futures:' + product, 5 * 60_000, async () => {
    const local = shanghaiNow(now());
    const date = new Date(local.date + 'T00:00:00Z');
    if (local.minutes < 15 * 60) date.setUTCDate(date.getUTCDate() - 1);
    let connectionFailures = 0;
    for (let offset = 0; offset < 14; offset++, date.setUTCDate(date.getUTCDate() - 1)) {
      if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
      const tradingDay = date.toISOString().slice(0, 10);
      const day = tradingDay.replaceAll('-', '');
      try {
        const xml = await request(rankingUrl + day.slice(0, 6) + '/' + day.slice(6) + '/' + product + '.xml',
          'utf-8', 3500, 300000);
        const contracts = parsePositions(xml, product, day);
        if (!contracts.length) continue;
        const result = { product, tradingDay, contracts };
        const latest = previous.get(product);
        if (latest?.tradingDay > tradingDay) return { ...latest, stale: true };
        previous.set(product, result);
        return result;
      } catch (error) {
        if (['TimeoutError', 'AbortError', 'TypeError'].includes(error.name) && ++connectionFailures >= 2) break;
      }
    }
    if (previous.has(product)) return { ...previous.get(product), stale: true };
    throw new Error('机构多空持仓暂不可用，请稍后刷新。');
  });
}

module.exports = { createIndexFuturesPositions, products };
