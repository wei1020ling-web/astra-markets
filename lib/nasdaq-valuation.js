'use strict';

const {markets,scheduledSession,isCashSession,parseYahoo}=require('./index-futures');

const valuationUrl='https://chartinmotion.com/markets/nasdaq-100-pe/';
const nasdaq=markets.find(market=>market.id==='nasdaq100');
const marketDay=new Intl.DateTimeFormat('sv-SE',{timeZone:nasdaq.zone,dateStyle:'short'});
const DAY=86400000;
const months=['January','February','March','April','May','June','July','August','September','October','November','December'];
const verifiedClose={asOf:'2026-11-20',pe:24.9};

const sources={
  beta:{name:'BetaShares 研究图',url:'https://rainmaker-s3-media.s3-ap-southeast-2.amazonaws.com/prod/media/library/Events/ABDO/2016/Vic_Tas/BetaShares/BetaShares.pdf#page=27'},
  factset:{name:'Nasdaq / FactSet',url:'https://www.nasdaq.com/articles/is-ai-another-bubble-for-the-nasdaq-100'},
  weekly:{name:'指数估值 · NDX',url:'https://guzhi.suilang.net/i/NDX/'},
};

// The older chart does not specify an earnings convention. Its readings are kept as context.
// Weekly TTM is the earnings yield (ERP + US 10Y yield) inverted on the trigger week's rows.
const historical=[
  {triggerDate:'1987-10-19',kind:'chart',period:'1987-10',low:22,high:36,source:sources.beta},
  {triggerDate:'1990-08-17',kind:'chart',period:'1990-08',low:14,high:17,source:sources.beta},
  {triggerDate:'1998-08-31',kind:'chart',period:'1998-08',low:34,high:40,source:sources.beta},
  {triggerDate:'2000-04-12',kind:'other-date',period:'2000-12-29',pe:113,source:sources.factset},
  {triggerDate:'2008-01-23',kind:'chart',period:'2008-01',low:22,high:28,source:sources.beta},
  {triggerDate:'2018-12-21',kind:'week',period:'2018-12-17',pe:23.82,source:sources.weekly},
  {triggerDate:'2020-03-12',kind:'week',period:'2020-03-09',pe:23.17,source:sources.weekly},
  {triggerDate:'2022-03-14',kind:'week',period:'2022-03-14',pe:26.26,source:sources.weekly},
  {triggerDate:'2025-04-04',kind:'week',period:'2025-03-31',pe:31.41,source:sources.weekly},
];

function parsePublishedPe(html,now){
  if(!/<h1>Nasdaq-100 PE ratio today<\/h1>/i.test(html))throw Error('估值来源与 NDX 不匹配');
  const match=/<span class="market-figure-num">\s*(\d+(?:\.\d+)?)\s*<\/span>\s*<span class="market-figure-label">PE ratio, (\d{1,2}) ([A-Za-z]+) (\d{4})<\/span>/i.exec(html);
  if(!match)throw Error('缺少滚动市盈率');
  const [,value,day,month,year]=match;
  const timestamp=Date.UTC(Number(year),months.indexOf(month),Number(day));
  const date=new Date(timestamp);
  if(date.getUTCMonth()!==months.indexOf(month)||date.getUTCDate()!==Number(day)||!(Number(value)>0)||timestamp>now){
    throw Error('市盈率日期或数值无效');
  }
  return {asOf:date.toISOString().slice(0,10),pe:Number(value)};
}

function parseIndexSeries(body,now){
  const quote=parseYahoo(body,nasdaq.index,'INDEX',now);
  const series=JSON.parse(body).chart.result[0];
  const values=series.indicators?.quote?.[0]?.close||[];
  const closes=new Map((series.timestamp||[]).flatMap((timestamp,i)=>
    Number.isFinite(values[i])&&values[i]>0?[[marketDay.format(timestamp*1000),values[i]]]:[]));
  return {quote,closes};
}

async function loadIndexSeries(request,now){
  for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']){
    try{
      return parseIndexSeries(await request('https://'+host+'/v8/finance/chart/%5ENDX?range=1mo&interval=1d','utf-8',4500),now);
    }catch(_){/* Try the other Yahoo endpoint. */}
  }
  return null;
}

function latestValuation(anchor,series,now){
  const result={pe:anchor.pe,asOf:anchor.asOf,anchorDate:anchor.asOf,anchorPe:anchor.pe,
    source:'Chart in Motion',sourceUrl:valuationUrl,kind:'published'};
  if(!series)return result;
  const {quote,closes}=series;
  const quoteDate=marketDay.format(quote.at);
  const anchorClose=closes.get(anchor.asOf);
  const gap=Date.parse(quoteDate)-Date.parse(anchor.asOf);
  if(gap<=0||gap>5*DAY||!(anchorClose>0))return result;
  const session=scheduledSession(nasdaq,now);
  const open=isCashSession(nasdaq,now,quote,session);
  const live=open&&quoteDate===marketDay.format(now)&&now-quote.at<=30*60000;
  return {...result,pe:Number((anchor.pe*quote.price/anchorClose).toFixed(2)),asOf:quoteDate,
    quoteAt:quote.at,quoteSource:quote.source,kind:live?'intraday-estimate':'latest-estimate'};
}

module.exports={historical,valuationUrl,verifiedClose,parsePublishedPe,parseIndexSeries,loadIndexSeries,latestValuation};
