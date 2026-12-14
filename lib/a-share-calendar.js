'use strict';

const archive = (require('./market-data').loadMarketData('a-share-calendar-history.json'));
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const archiveSource = {name:'东方财富', url:'https://quote.eastmoney.com/zs000001.html'};
const supplementalSource = {name:'腾讯财经', url:'https://gu.qq.com/sh000001'};

function parseShanghaiCloses(body) {
  const data = JSON.parse(body).data;
  if (data?.code !== '000001' || data.market !== 1 || !Array.isArray(data.klines)) {
    throw new Error('上证指数收盘数据暂不可用');
  }
  return data.klines.map(row => {
    const [date,, close] = row.split(',');
    return {date,value:Number(close)};
  }).filter(row => datePattern.test(row.date) && Number.isFinite(row.value) && row.value > 0)
    .sort((a,b) => a.date.localeCompare(b.date));
}

function dailyReturn(previous, current) {
  return Math.round((current / previous - 1) * 1e8) / 1e8;
}

function summarize(samples) {
  const count = samples.length;
  return {
    average:count ? samples.reduce((sum,[,change]) => sum + change,0) / count : null,
    count,
  };
}

function buildCalendar(history, {today, through, sources = [archiveSource]}) {
  const closed = history.filter(row => row.date <= through);
  const months = Array.from({length:12},() => []);
  const monthTrading = Array.from({length:12},() => ({upDays:0,totalDays:0,sumReturn:0}));
  const days = Object.create(null);
  const monthEnds = new Map();

  for (let index = 0; index < closed.length; index++) {
    const {date,value} = closed[index];
    const month = date.slice(0,7);
    monthEnds.set(month,value);
    if (index === 0) continue;
    const change = dailyReturn(closed[index - 1].value,value);
    const key = date.slice(5);
    (days[key] ??= []).push([Number(date.slice(0,4)),change]);
    const bucket = monthTrading[Number(date.slice(5,7)) - 1];
    bucket.totalDays++;
    if (change > 0) bucket.upDays++;
    bucket.sumReturn += change;
  }

  // Calendar months must be over, with a previous month-end close available.
  let previousMonthEnd;
  for (const [month,value] of monthEnds) {
    if (month >= today.slice(0,7)) break;
    if (previousMonthEnd !== undefined) {
      months[Number(month.slice(5)) - 1].push([Number(month.slice(0,4)),dailyReturn(previousMonthEnd,value)]);
    }
    previousMonthEnd = value;
  }
  const monthSummaries = months.map((samples,index) => {
    const summary = summarize(samples);
    const {upDays,totalDays,sumReturn} = monthTrading[index];
    return {
      ...summary,
      upDays,
      totalDays,
      upDayRate:totalDays ? upDays / totalDays : null,
      dailyAverage:totalDays ? sumReturn / totalDays : null,
    };
  });
  const dayEntries = Object.fromEntries(Object.entries(days).map(([date,samples]) => [date,{
    ...summarize(samples),
    up:samples.filter(([,change]) => change > 0).length,
    samples:samples.reverse(),
  }]));
  const monthsByUpRate = monthSummaries
    .map((summary,index) => ({
      month:index + 1,
      upDays:summary.upDays,
      totalDays:summary.totalDays,
      upDayRate:summary.upDayRate,
      dailyAverage:summary.dailyAverage,
      monthAverage:summary.average,
      monthCount:summary.count,
    }))
    .filter(item => item.totalDays > 0)
    .sort((a,b) => (b.upDayRate - a.upDayRate) || (b.totalDays - a.totalDays) || ((b.dailyAverage ?? -Infinity) - (a.dailyAverage ?? -Infinity)) || (a.month - b.month));
  const daysByUpRate = Object.entries(dayEntries)
    .filter(([,item]) => item.count > 0)
    .map(([key,item]) => ({
      key,
      month:Number(key.slice(0,2)),
      day:Number(key.slice(3,5)),
      up:item.up,
      count:item.count,
      upRate:item.up / item.count,
      average:item.average,
    }))
    .sort((a,b) => (b.upRate - a.upRate) || (b.count - a.count) || ((b.average ?? -Infinity) - (a.average ?? -Infinity)) || a.key.localeCompare(b.key));
  return {
    start:closed[0]?.date ?? null,
    end:closed.at(-1)?.date ?? null,
    sources,
    months:monthSummaries,
    days:dayEntries,
    rankings:{
      monthsByUpRate,
      daysByUpRate,
    },
  };
}

function createAshareCalendar({request,cached,shanghaiNow,now,latestClosedIndexDate,tencentSse,mergeRecentIndex}) {
  let history = archive.map(([date,value]) => ({date,value}));
  let sources = [archiveSource];

  return function loadAshareCalendar() {
    const {date:today} = shanghaiNow(now());
    const through = latestClosedIndexDate();
    return cached('a-share-calendar:'+today+':'+through,600000,async () => {
      const last = history.at(-1).date;
      if (last < through) {
        const query = new URLSearchParams({
          secid:'1.000001',fields1:'f1,f2,f3',fields2:'f51,f52,f53',
          klt:'101',fqt:'0',beg:last.replaceAll('-',''),end:through.replaceAll('-',''),lmt:'10000',
        });
        const loaders = [
          [archiveSource,async () => parseShanghaiCloses(await request('https://push2his.eastmoney.com/api/qt/stock/kline/get?'+query,null,6000))],
          [supplementalSource,tencentSse],
        ];
        for (const [source,load] of loaders) {
          try {
            const recent = (await load()).filter(row => row.date <= through);
            const merged = mergeRecentIndex(history,recent);
            if (merged.usedSecondary) {
              history = merged.history;
              if (!sources.includes(source)) sources = [...sources,source];
              break;
            }
          } catch (_) { /* The verified history can still serve the calendar. */ }
        }
      }
      return buildCalendar(history,{today,through,sources});
    });
  };
}

module.exports = {buildCalendar,createAshareCalendar,parseShanghaiCloses};
