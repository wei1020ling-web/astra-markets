'use strict';

const historyUrl='https://cdn-api.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv';
const quoteUrl='https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX?range=5d&interval=1d';
const easternDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const {parseFredCsv}=require('./us-macro');
const positive=value=>Number.isFinite(value)&&value>0;

function cboeCloses(text,today){
  const [header,...lines]=text.trim().split(/\r?\n/);
  if(header.replace(/^\uFEFF/,'')!=='DATE,OPEN,HIGH,LOW,CLOSE')throw Error('Cboe VIX 历史格式不符');
  const days=new Map();
  for(const line of lines){
    const [date,,,,value]=line.split(',');
    const match=date.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    const close=Number(value);
    if(!match||!positive(close))continue;
    const iso=match[3]+'-'+match[1]+'-'+match[2];
    if(iso<=today)days.set(iso,close);
  }
  return [...days].sort(([a],[b])=>a.localeCompare(b)).slice(-60).map(([date,close])=>({date,close}));
}

function delayedQuote(text,now){
  const result=JSON.parse(text).chart?.result?.[0],meta=result?.meta;
  if(meta?.symbol!=='^VIX'||meta.instrumentType!=='INDEX'||!positive(meta.regularMarketPrice)||!positive(meta.regularMarketTime))return null;
  const stamp=meta.regularMarketTime*1000;
  if(stamp>now)return null;
  const date=easternDate.format(stamp);
  const closes=result.indicators?.quote?.[0]?.close;
  const previous=(result.timestamp??[]).flatMap((time,i)=>{
    const close=closes?.[i];
    if(!positive(time)||!positive(close))return [];
    const day=easternDate.format(time*1000);
    return day<date?[{date:day,close}]:[];
  }).at(-1);
  return {date,price:meta.regularMarketPrice,time:new Date(stamp).toISOString(),previous};
}

function createVixLoader(request,cached,now){
  let recent=null;
  async function history(){
    const today=easternDate.format(now());
    const primary=await request(historyUrl,'utf-8',6500,1000000).then(text=>cboeCloses(text,today)).catch(()=>[]);
    if(primary.length>=2&&(!recent||primary.at(-1).date>=recent.history.at(-1).date)){
      recent={history:primary,historySource:'Cboe',historyStale:false};
      return recent;
    }
    const start=new Date(now()-120*86400000).toISOString().slice(0,10);
    const fallback=await request('https://fred.stlouisfed.org/graph/fredgraph.csv?id=VIXCLS&cosd='+start,'utf-8',5000)
      .then(text=>[...parseFredCsv(text,['VIXCLS'],today).VIXCLS].filter(([,close])=>positive(close))
        .sort(([a],[b])=>a.localeCompare(b)).slice(-60).map(([date,close])=>({date,close}))).catch(()=>[]);
    if(fallback.length>=2&&(!recent||fallback.at(-1).date>=recent.history.at(-1).date)){
      recent={history:fallback,historySource:'FRED',historyStale:false};
      return recent;
    }
    return recent?{...recent,historyStale:true}:null;
  }
  return async()=>{
    const [series,delayed]=await Promise.all([
      cached('vix:history',300000,history),
      cached('vix:quote',60000,()=>request(quoteUrl,'utf-8',5000).then(text=>delayedQuote(text,now())).catch(()=>null))
    ]);
    const last=series?.history.at(-1);
    const live=delayed&&(!last||delayed.date>last.date);
    if(!live&&!last)throw Error('VIX 暂无可用行情');
    const quote=live?delayed:{date:last.date,price:last.close,time:null};
    const previous=live?(last?.date===delayed.previous?.date?last:delayed.previous):series.history.at(-2);
    const change=previous?quote.price-previous.close:null;
    return {
      date:quote.date,price:quote.price,time:quote.time,change,percent:previous?100*change/previous.close:null,
      quoteSource:live?'Yahoo Finance':series.historySource,
      history:series?.history??[],historySource:series?.historySource??null,historyStale:series?.historyStale??true
    };
  };
}

module.exports={createVixLoader};
