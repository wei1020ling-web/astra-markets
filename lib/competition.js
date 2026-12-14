'use strict';

const {parseIndexHistory} = require('./macro');
const {closedUsHistory} = require('./market-forecast');

const START = '2026-10-29';
const marketDate = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const STOCKS = [
  {code:'NVDA', name:'英伟达', earnings:{date:'2026-11-17', title:'2027 财年第三季度',
    url:'https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-third-quarter-fiscal-2027'}},
  {code:'MSFT', name:'微软', earnings:{date:'2026-10-28', title:'2027 财年第一季度',
    url:'https://www.microsoft.com/en-us/Investor/earnings/FY-2027-Q1/press-release-webcast'}},
  {code:'GOOGL', name:'谷歌 A 类股', earnings:{date:'2026-10-28', title:'2026 年第三季度',
    url:'https://abc.xyz/investor/news/news-details/2026/Alphabet-Announces-Third-Quarter-2026-Results-2026-FCcqxfIfmh/default.aspx'}},
];

function pearson(left, right) {
  const n = left.length;
  if (n < 3) return null;
  const meanLeft = left.reduce((sum, value) => sum + value, 0) / n;
  const meanRight = right.reduce((sum, value) => sum + value, 0) / n;
  let cross = 0, varianceLeft = 0, varianceRight = 0;
  for (let i = 0; i < n; i++) {
    const x = left[i] - meanLeft, y = right[i] - meanRight;
    cross += x * y;
    varianceLeft += x * x;
    varianceRight += y * y;
  }
  const scale = Math.sqrt(varianceLeft * varianceRight);
  return scale > 0 ? Math.max(-1, Math.min(1, cross / scale)) : null;
}

function summarizeCompetition(histories) {
  const prices = histories.map(history => new Map(history.filter(row => row.date >= START).map(row => [row.date,row.value])));
  const dates = [...prices[0].keys()].filter(date => prices.every(series => series.has(date))).sort();
  if (dates[0] !== START || dates.length < 2) throw new Error('缺少基准日或共同交易日的收盘数据');
  const returns = prices.map(series => {
    const rows = [...series.entries()].sort(([a],[b]) => a.localeCompare(b));
    return new Map(rows.slice(1).map(([date, close],i) => [date,{previous:rows[i][0],value:close / rows[i][1] - 1}]));
  });
  const returnDates = dates.slice(1).filter((date,i) => returns.every(series => series.get(date)?.previous === dates[i]));
  const correlations = [[0,1],[0,2],[1,2]].map(([a,b]) => ({
    left:STOCKS[a].code, right:STOCKS[b].code, count:returnDates.length,
    value:pearson(returnDates.map(date => returns[a].get(date).value),returnDates.map(date => returns[b].get(date).value)),
  }));
  const stocks = STOCKS.map((stock,i) => ({...stock, points:dates.map(date => {
    const close = prices[i].get(date);
    return {date,close,value:100 * close / prices[i].get(START)};
  })}));
  return {stocks, correlations, start:START, end:dates.at(-1), count:dates.length};
}

async function loadCompetition(request, now) {
  const start = Date.parse(START+'T00:00:00Z') / 1000;
  const end = Math.ceil(now / 1000);
  const histories = await Promise.all(STOCKS.map(async ({code,name}) => {
    for (const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']) {
      try {
        const url = `https://${host}/v8/finance/chart/${code}?period1=${start}&period2=${end}&interval=1d`;
        const body = await request(url,null,6000);
        const history = parseIndexHistory(body,code,'America/New_York');
        // Some feeds leave the latest daily bar empty while the regular close is already reported.
        const meta = JSON.parse(body).chart.result[0].meta;
        const closeTime = meta.currentTradingPeriod?.regular?.end;
        const quoteTime = meta.regularMarketTime;
        if (Number.isFinite(closeTime) && quoteTime >= closeTime && quoteTime <= closeTime + 300 &&
            closeTime * 1000 + 300000 <= now && quoteTime * 1000 <= now &&
            Number.isFinite(meta.regularMarketPrice) && meta.regularMarketPrice > 0) {
          const date = marketDate.format(closeTime * 1000);
          if (date > history.at(-1).date) history.push({date,value:meta.regularMarketPrice});
        }
        return closedUsHistory(history,now,16 * 60 + 5);
      } catch (_) { /* Try the alternate quote host. */ }
    }
    throw new Error(`${name}收盘数据暂不可用`);
  }));
  return {...summarizeCompetition(histories),source:'Yahoo Finance',fetchedAt:now};
}

module.exports = {loadCompetition,summarizeCompetition};
