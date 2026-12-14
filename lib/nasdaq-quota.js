'use strict';
const {track}=require('./release-lifecycle');

const fs = require('node:fs/promises');
const path = require('node:path');
const {shanghaiNow} = require('./market-forecast');

const freshnessMs = 5 * 60 * 1000;
const quotaUrl = 'https://fund.eastmoney.com/Data/Fund_JJJZ_Data.aspx?t=8&page=1,50000&js=reData&sort=fcode,asc';
const states = {
  '开放申购': 'open',
  '限大额': 'limited',
  '暂停申购': 'paused',
  '封闭期': 'closed',
  '认购期': 'offering',
};
const stateOrder = ['open', 'limited', 'paused', 'closed', 'offering', 'unknown'];
const extraShares = new Set(['022525', '022664']);
const comparisonCodes = new Set((require('./market-data').loadMarketData('overseas-quota-notices.json')).funds.map(fund=>fund.code));
const tianhongNotice = 'AN202609181829590491';

function parseNasdaqQuota(raw) {
  const batch = raw.match(/^\s*var reData\s*=\s*\{datas\s*:\s*(\[[\s\S]*\])\s*,\s*record\s*:\s*"(\d+)"/);
  if (!batch) throw new Error('暂时无法读取基金申购数据');
  const rows = JSON.parse(batch[1]);
  if (rows.length !== Number(batch[2])) throw new Error('基金申购数据未齐全');

  const funds = [], comparisonFunds = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 10) continue;
    const [code, name, type, , , purchaseStatus, , , , amount] = row;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code) || typeof name !== 'string') continue;
    const comparison = comparisonCodes.has(code);
    if (!comparison && (
        type !== '指数型-海外股票' || !/(纳斯达克|纳指)\s*100/i.test(name) || /美元|港币|港元/.test(name) ||
        /^(15[69]|51[0-9])/.test(code) || (/ETF/i.test(name) && !/联接/.test(name)) ||
        (code !== '160213' && !extraShares.has(code) && !/[AC](?:[（(]?人民币[）)]?)?$/.test(name)))) continue;

    const status = Object.hasOwn(states, purchaseStatus) ? states[purchaseStatus] : 'unknown';
    const value = Number(amount);
    const dailyLimit = status === 'limited' && Number.isFinite(value) && value > 0 ? value : null;
    const fund = {code, name, status, dailyLimit};
    if (comparison) {
      comparisonFunds.push(fund);
      continue;
    }
    // This share may be sold through selected channels. The feed identifies the limit status but leaves the amount empty.
    if (code === '022525' && status === 'limited' && dailyLimit === null) {
      Object.assign(fund, {dailyLimit:100, notice:tianhongNotice, note:'部分渠道可申购 · 公告上限'});
    }
    if (['019524', '019525', '022664'].includes(code)) fund.note = 'A、C、I 共用额度';
    funds.push(fund);
  }
  if (!funds.length) throw new Error('暂未找到纳斯达克 100 基金申购数据');
  funds.sort((a, b) => stateOrder.indexOf(a.status) - stateOrder.indexOf(b.status) ||
    (b.dailyLimit ?? 0) - (a.dailyLimit ?? 0) || a.code.localeCompare(b.code));
  return {funds,comparisonFunds};
}

function createNasdaqQuotaLoader(request, cached, now, dataDir) {
  const file = dataDir && path.join(dataDir, 'nasdaq-quota-latest.json');
  const report = error => console.error('[纳指申购额度缓存]', error.code || error.message);
  let last;
  const ready = file ? fs.readFile(file, 'utf8').then(text => {
    const saved = JSON.parse(text);
    if (!Number.isFinite(saved?.fetchedAt) || !Array.isArray(saved.funds) ||
        !saved.funds.length || !Array.isArray(saved.comparisonFunds)) {
      throw Error('快照格式无效');
    }
    last = {...saved, stale: false};
  }).catch(error => {
    if (error.code !== 'ENOENT') report(error);
  }) : Promise.resolve();

  async function refresh({ifMissingOnDate} = {}) {
    await ready;
    if (ifMissingOnDate && last && shanghaiNow(last.fetchedAt).date === ifMissingOnDate) return last;

    return cached('nasdaq-quota', freshnessMs, async () => {
      let data;
      try {
        data = parseNasdaqQuota(await request(quotaUrl, 'utf-8', 12000, 8000000));
      } catch (error) {
        if (!last) throw error;
        return {...last, stale: true};
      }

      last = {...data, fetchedAt: now(), stale: false};
      if (file) {
        try {
          await fs.writeFile(file+'.tmp', JSON.stringify(last), {mode:0o600});
          await fs.rename(file+'.tmp', file);
        } catch (error) {
          report(error);
        }
      }
      return last;
    });
  }

  async function read({waitForFirst = true} = {}) {
    await ready;
    if (last && now() - last.fetchedAt < freshnessMs) return last;

    const update = track(refresh);
    if (!last && waitForFirst) return update;
    void update.catch(() => {});
    return last ? {...last, stale: true} : null;
  }

  return {read, refresh};
}

module.exports = {createNasdaqQuotaLoader};
