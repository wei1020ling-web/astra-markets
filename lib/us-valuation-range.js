'use strict';

const {parseYahoo,scheduledSession}=require('./index-futures');
const indices=[
  {code:'sp500',name:'标普 500',label:'S&P 500',symbol:'^GSPC',url:'https://www.thefilings.report/indices/sp-500'},
  {code:'ndx',name:'纳斯达克 100',label:'Nasdaq-100',symbol:'^NDX',url:'https://www.thefilings.report/indices/nasdaq-100'},
];
const windows={'6m':6,'1y':12,'3y':36,'5y':60,'10y':120};
const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const dayMs=86400000;
const returnNearbyFraction=.02;
const nyDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',dateStyle:'short'});
const nyClock=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const cashMarket={zone:'America/New_York',sessions:[[570,960]]};

function readDate(day,month,year){
  const monthIndex=months.indexOf(month);
  const date=new Date(Date.UTC(Number(year),monthIndex,Number(day)));
  if(monthIndex<0||date.getUTCMonth()!==monthIndex||date.getUTCDate()!==Number(day))throw Error('估值日期无效');
  return date.toISOString().slice(0,10);
}

function periodStart(through,monthsBack){
  const [year,month,day]=through.split('-').map(Number);
  const start=new Date(Date.UTC(year,month-1-monthsBack,1));
  const lastDay=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0)).getUTCDate();
  start.setUTCDate(Math.min(day,lastDay));
  return start.toISOString().slice(0,10);
}

function summarize(rows,current,monthsBack,daily){
  const cutoff=monthsBack===null?rows[0].date:periodStart(current.date,monthsBack);
  const observations=rows.filter(row=>row.date>=cutoff&&row.date<current.date);
  const expected=(Date.parse(current.date)-Date.parse(cutoff))/(7*dayMs)*(daily?4.6:1);
  if(!observations.length||(monthsBack!==null&&(observations.length<expected*.85||Date.parse(observations[0].date)-Date.parse(cutoff)>10*dayMs)))return null;
  const sorted=observations.map(row=>row.pe).sort((a,b)=>a-b);
  function quantile(fraction){
    const i=(sorted.length-1)*fraction,lo=Math.floor(i),hi=Math.ceil(i);
    return Number((sorted[lo]+(i-lo)*(sorted[hi]-sorted[lo])).toFixed(1));
  }
  return {cutoff,start:observations[0].date,end:observations.at(-1).date,samples:sorted.length,min:sorted[0],max:sorted.at(-1),
    percentile:Math.round(100*sorted.filter(pe=>pe<current.pe).length/sorted.length),
    lowThreshold:quantile(.2),median:quantile(.5),highThreshold:quantile(.8)};
}

function parseValuationRange(html,index,now){
  const from=html.indexOf('<h3 id="pe">');
  const until=html.indexOf('</section>',from);
  if(from<0||until<0)throw Error('找不到指数滚动市盈率历史');
  const section=html.slice(from,until).replaceAll('&amp;','&');
  const label=index.label+' members: price to earnings';
  const rows=[];
  for(const entry of section.matchAll(/<title>week to ([A-Z][a-z]{2}) (\d{1,2}), (\d{4}): ([^<]+) (\d+(?:\.\d+)?)<\/title>/g)){
    const [,month,day,year,name,value]=entry;
    if(name===label)rows.push({date:readDate(day,month,year),pe:Number(value)});
  }
  const current=rows.at(-1);
  if(!current||Date.parse(current.date)>now||rows.some((row,i)=>!(row.pe>0)||i&&row.date<=rows[i-1].date)){
    throw Error('周度市盈率历史无效');
  }
  return summarizeValuationHistory(rows,index);
}

function summarizeValuationHistory(rows,index){
  const current=rows.at(-1);
  if(!current)throw Error('缺少有效市盈率历史');
  const ranges=Object.fromEntries(Object.entries(windows).map(([id,monthsBack])=>[id,summarize(rows,current,monthsBack,index.daily)]));
  if(index.includeAll)ranges.all=summarize(rows,current,null,index.daily);
  if(Object.values(ranges).some(range=>!range))throw Error('市盈率历史不足以覆盖所需区间');
  return {code:index.code,name:index.name,sourceUrl:index.url,pe:current.pe,asOf:current.date,...ranges['5y'],ranges,
    valuationHistory:index.includeAll?rows:rows.filter(row=>row.date>=periodStart(current.date,134))};
}

function parseIndexCloses(body,index,now=Infinity){
  const chart=JSON.parse(body).chart?.result?.[0];
  if(chart?.meta?.symbol!==index.symbol||!Array.isArray(chart.timestamp))throw Error('指数收盘价来源不匹配');
  const closes=chart.indicators?.quote?.[0]?.close??[];
  let rows=chart.timestamp.flatMap((timestamp,i)=>Number.isFinite(timestamp)&&closes[i]>0?
    [{date:nyDate.format(timestamp*1000),price:Number(closes[i].toFixed(2))}]:[]);
  if(Number.isFinite(now)){
    const today=nyDate.format(now),session=chart.meta.currentTradingPeriod?.regular;
    const sessionKnown=session?.start>0&&session.end>session.start&&nyDate.format(session.start*1000)===today;
    const settled=sessionKnown?now>=session.end*1000+15*60000:nyClock.format(now)>='16:15';
    rows=rows.filter(({date})=>date<today||(date===today&&settled));
  }
  if(rows.length<2||rows.some((row,i)=>i&&row.date<=rows[i-1].date))throw Error('指数收盘价日期无效');
  return rows;
}

async function requestIndexCloses(request,index,query,now,accept){
  const symbol=encodeURIComponent(index.symbol);
  for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']){
    try{
      const body=await request(`https://${host}/v8/finance/chart/${symbol}?${query}&interval=1d`,'utf-8',5000);
      const rows=parseIndexCloses(body,index,now);
      if(accept(rows))return rows;
    }catch(_){/* Try the other public history endpoint. */}
  }
  throw Error('缺少完整的指数收盘价历史');
}

function loadIndexCloses(request,index,asOf,now){
  const start=Math.floor(Date.parse(periodStart(asOf,134))/1000);
  const end=Math.floor(Date.parse(asOf)/1000)+86400;
  return requestIndexCloses(request,index,`period1=${start}&period2=${end}`,now,
    rows=>rows[0].date<=periodStart(asOf,132)&&rows.at(-1).date>=asOf);
}

function loadRecentIndexCloses(request,index,now){
  return requestIndexCloses(request,index,'range=1mo',now,()=>true);
}

function inUsCashHours(now){
  return Boolean(scheduledSession(cashMarket,now));
}

async function loadCashQuote(request,index,now){
  for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']){
    try{
      const url=`https://${host}/v8/finance/chart/${encodeURIComponent(index.symbol)}?range=1d&interval=1m`;
      return parseYahoo(await request(url,'utf-8',4500),index.symbol,'INDEX',now);
    }catch(_){/* Try the other public quote endpoint. */}
  }
  return null;
}

function cashQuoteState(quote,now){
  if(!inUsCashHours(now))return 'closed';
  const session=quote?.regular,today=nyDate.format(now);
  if(!session)return 'waiting';
  if(nyDate.format(session.start)>today||
    (nyDate.format(session.start)===today&&now>=session.end))return 'closed';
  if(nyDate.format(session.start)!==today||now<session.start||quote.at<session.start||
    quote.at>=session.end||quote.at>now||now-quote.at>Math.max(180,(quote.delaySeconds??0)+120)*1000)return 'waiting';
  return 'live';
}

function stats(values){
  if(!values.length)return {count:0};
  const sorted=values.map(row=>row.change).sort((a,b)=>a-b);
  const middle=Math.floor(sorted.length/2);
  return {count:sorted.length,average:sorted.reduce((sum,value)=>sum+value,0)/sorted.length,
    median:sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2,
    positive:sorted.filter(value=>value>0).length/sorted.length};
}

function dailyTrend(closes,anchors,start){
  const references=anchors.filter(row=>row.price);
  let next=0,anchor=null;
  const series=[];
  for(const row of closes){
    while(next<references.length&&references[next].date<=row.date)anchor=references[next++];
    if(row.date<start||!anchor||Date.parse(row.date)-Date.parse(anchor.date)>10*dayMs)continue;
    const estimated=row.date!==anchor.date;
    const pe=estimated?Number((anchor.pe*row.price/anchor.price).toFixed(2)):anchor.pe;
    series.push([row.date,row.price,pe,estimated?anchor.date:null]);
  }
  return series;
}

function buildValuationCharts({valuationHistory,asOf,pe,ranges,...valuation},closes,{nativeDaily=false,extendToClose=false}={}){
  const publishedAsOf=asOf,publishedPe=pe;
  const priceByDate=new Map(closes.map(row=>[row.date,row.price]));
  const matched=valuationHistory.map(row=>({...row,price:priceByDate.get(row.date)??null}));
  if(extendToClose){
    const recentClose=closes.at(-1);
    const anchorClose=priceByDate.get(publishedAsOf);
    if(recentClose?.date>publishedAsOf&&anchorClose>0&&Date.parse(recentClose.date)-Date.parse(publishedAsOf)<=10*dayMs){
      const current={date:recentClose.date,pe:Number((publishedPe*recentClose.price/anchorClose).toFixed(2))};
      asOf=current.date;
      pe=current.pe;
      ranges=Object.fromEntries(Object.entries(windows).map(([id,monthsBack])=>[id,summarize(valuationHistory,current,monthsBack,false)]));
      Object.assign(valuation,ranges['5y']);
    }
  }
  const usableCloses=closes.filter(row=>row.date<=asOf);
  const recent=matched.filter(row=>row.date>=(ranges.all??ranges['10y']).cutoff);
  const aligned=recent.filter(row=>row.price);
  if(aligned.length<recent.length*.95||!recent.at(-1)?.price)throw Error('估值日和指数收盘价未能对齐');
  const trend=nativeDaily?[]:recent;
  const daily=nativeDaily?aligned.map(row=>[row.date,row.price,row.pe,null]):dailyTrend(usableCloses,matched,ranges['10y'].cutoff);
  if(daily.length<(nativeDaily?2300:2400)||daily.at(-1)?.[0]!==asOf)throw Error('日度估值历史不足以覆盖十年');

  let target=0;
  const mature=[];
  for(const row of matched){
    if(!row.price)continue;
    const anniversary=periodStart(row.date,-12);
    while(target<usableCloses.length&&usableCloses[target].date<anniversary)target++;
    const exit=usableCloses[target];
    if(!exit)break;
    if(Date.parse(exit.date)-Date.parse(anniversary)>(nativeDaily?14:7)*dayMs)continue;
    mature.push({date:row.date,pe:row.pe,end:exit.date,change:exit.price/row.price-1});
  }
  const through=mature.at(-1)?.date;
  if(!through)throw Error('没有持有满一年的估值样本');
  const monthly=new Map(mature.map(row=>[row.date.slice(0,7),row]));
  const allMonthly=[...monthly.values()];
  const scatter=allMonthly.filter(row=>row.date>=periodStart(through,120));
  if(scatter.length<114)throw Error('一年收益样本不足十年');
  const returnWindows=Object.fromEntries(Object.entries(windows).map(([id,monthsBack])=>{
    const start=periodStart(through,monthsBack);
    const rows=scatter.filter(row=>row.date>=start);
    const nearby=rows.filter(row=>Math.abs(row.pe/pe-1)<=returnNearbyFraction+1e-12);
    return [id,{start,through,all:stats(rows),nearby:stats(nearby)}];
  }));
  if(ranges.all) {
    const nearby=allMonthly.filter(row=>Math.abs(row.pe/pe-1)<=returnNearbyFraction+1e-12);
    returnWindows.all={start:allMonthly[0].date,through,all:stats(allMonthly),nearby:stats(nearby)};
  }
  const source=extendToClose?{publishedAsOf,publishedPe,estimated:asOf!==publishedAsOf,
    ...(closes.at(-1)?.date>asOf?{stale:true}:{})}:{};
  return {...valuation,...source,asOf,pe,ranges,charts:{trend,daily,scatter,returnWindows,returnNearbyFraction,...(ranges.all?{scatterAll:allMonthly}:{})}};
}

function intradayValuation(base,quote,now){
  if(cashQuoteState(quote,now)!=='live')return null;
  const date=nyDate.format(quote.at);
  const anchor=base.charts.trend.find(row=>row.date===base.publishedAsOf);
  const lag=Date.parse(date)-Date.parse(base.publishedAsOf);
  if(!(lag>0&&lag<=10*dayMs&&anchor?.price>0&&base.publishedPe>0))return null;
  const pe=Number((base.publishedPe*quote.price/anchor.price).toFixed(2));
  if(!(pe>0&&Number.isFinite(pe)))return null;
  const ranges=Object.fromEntries(Object.entries(windows).map(([id,monthsBack])=>
    [id,summarize(base.charts.trend,{date,pe},monthsBack,false)]));
  if(Object.values(ranges).some(range=>!range))return null;
  const fraction=base.charts.returnNearbyFraction;
  const nearby=stats(base.charts.scatter.filter(row=>Math.abs(row.pe/pe-1)<=fraction+1e-12));
  return {code:base.code,date,pe,ranges,nearby,publishedAsOf:base.publishedAsOf,publishedPe:base.publishedPe,
    quoteAt:quote.at,quoteSource:quote.source,delaySeconds:quote.delaySeconds};
}

module.exports={indices,parseValuationRange,summarizeValuationHistory,parseIndexCloses,loadIndexCloses,loadRecentIndexCloses,
  buildValuationCharts,inUsCashHours,loadCashQuote,cashQuoteState,intradayValuation};
