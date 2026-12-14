'use strict';

const {parseBars}=require('./aiko');
const us=require('./sim-us');

async function chart(request,code,query){
  const symbol=code.slice(2).replace('.','-');
  const url='https://query1.finance.yahoo.com/v8/finance/chart/'+symbol+'?'+query;
  const raw=await request(url,'utf-8',5000);
  const result=JSON.parse(raw).chart?.result?.[0],meta=result?.meta,data=result?.indicators?.quote?.[0];
  if(meta?.symbol!==symbol||meta.currency!=='USD'||meta.exchangeTimezoneName!=='America/New_York'||
    !['EQUITY','ETF'].includes(meta.instrumentType)||!Array.isArray(data?.close)||!Array.isArray(result.timestamp))
    throw Error('美股图表暂不可用');
  return {meta,data,timestamps:result.timestamp};
}

function extendedPeriods(meta){
  return ['pre','post'].flatMap(phase=>{
    const periods=meta.tradingPeriods?.[phase];
    return [...(Array.isArray(periods)?periods.flat():[]),meta.currentTradingPeriod?.[phase]]
      .filter(p=>Number.isFinite(p?.start)&&Number.isFinite(p.end)&&p.end>p.start)
      .map(({start,end})=>({phase,start,end}));
  });
}
const minutesQuery='range=5d&interval=1m&includePrePost=true';
// Nasdaq's chart x encodes Eastern wall time as if UTC. Validate the label
// before interpreting it. Never substitute retrieval time for a missing trade.
async function loadNight(request,code,now){
  const market=us.clock(now);
  if(market.phase!=='night')return null;
  const symbol=code.slice(2);
  const raw=await request('https://api.nasdaq.com/api/quote/'+symbol+'/chart?assetclass=stocks','utf-8',4500);
  const data=JSON.parse(raw)?.data;
  if(data?.symbol?.toUpperCase()!==symbol||!Array.isArray(data.chart))return null;
  const wallNow=Date.parse(us.eastern(now).replace(' ','T')+'Z');
  const start=Date.parse(market.date+'T00:00Z')-3*3600000;
  const rows=new Map();
  for(const {x,y,z} of data.chart){
    if(!Number.isSafeInteger(x)||x<start||x>wallNow||!Number.isFinite(y)||y<=0||y>=1e6)continue;
    const time=new Date(x).toISOString().slice(11,16),hour=Number(time.slice(0,2));
    if(z?.dateTime!==(hour%12||12)+time.slice(2)+(hour>=12?' PM ET':' AM ET'))continue;
    rows.set(x,[time,y,null,null]);
  }
  if(!rows.size)return null;
  const keys=[...rows.keys()].sort((a,b)=>a-b);
  const last=keys.at(-1);
  const stamp=new Date(last).toISOString().slice(0,19).replace('T',' ');
  const ms=us.epoch(us.toBeijing(stamp));
  if(!Number.isFinite(ms)||ms>now||us.clock(ms).phase!=='night')return null;
  return {date:market.date,points:keys.map(x=>rows.get(x)),last:{phase:'night',price:rows.get(last)[1],ms}};
}

async function loadExtended(request,code,now){
  if(us.clock(now).phase==='night')return (await loadNight(request,code,now))?.last??null;
  const {meta,data,timestamps}=await chart(request,code,minutesQuery);
  const windows=extendedPeriods(meta);
  for(let i=timestamps.length-1;i>=0;i--){
    const t=timestamps[i],price=data.close[i];
    if(!Number.isFinite(t)||t*1000>now||!Number.isFinite(price)||price<=0)continue;
    const period=windows.find(p=>t>=p.start&&t<p.end);
    if(period)return {phase:period.phase,price,ms:t*1000};
  }
  return null;
}

async function loadUSChart(request,code,kind,before,now,nightReader){
  const tape=kind==='tape';
  const last=before?Date.parse(before+'T00:00:00Z')/1000:Math.floor(now/1000)+1;
  const query=tape?minutesQuery:'interval=1d&period1='+Math.max(0,last-950*86400)+'&period2='+last;
  const needNight=tape&&!before&&us.clock(now).phase==='night';
  const [series,night]=await Promise.all([
    chart(request,code,query).catch(error=>{if(!needNight)throw error;return null;}),
    needNight?(nightReader?nightReader(code,now):loadNight(request,code,now)).catch(()=>null):null
  ]);
  const {meta,data,timestamps}=series??{meta:{},timestamps:[]};
  const windows=extendedPeriods(meta);
  const daily=[],sessions=new Map(),market=us.clock(now);
  for(const [i,timestamp] of timestamps.entries()){
    const ms=timestamp*1000,close=data.close[i];
    if(!Number.isFinite(ms)||ms>now||!Number.isFinite(close)||close<=0)continue;
    const stamp=us.eastern(ms),date=stamp.slice(0,10),time=stamp.slice(11,16);
    if(before&&date>=before)continue;
    const volume=data.volume?.[i]??0;
    if(!tape){
      daily.push([date,data.open[i],data.high[i],data.low[i],close,volume]);
      continue;
    }
    const ny=us.clock(ms);
    if(!ny.phase||volume<0)continue;
    if(ny.phase!=='regular'&&!windows.some(p=>p.phase===ny.phase&&timestamp>=p.start&&timestamp<p.end))continue;
    if(!sessions.has(date))sessions.set(date,{date,points:[],closeMinute:us.end(date),lastMinute:us.lateEnd(date)});
    const day=sessions.get(date);
    if(day.points.at(-1)?.[0]===time)day.points.pop();
    day.points.push([time,close,null,volume]);
    if(ny.phase==='post')day.post={price:close,ms};
  }
  if(night?.date===market.date){
    sessions.set(night.date,{date:night.date,points:night.points,closeMinute:us.end(night.date),lastMinute:us.lateEnd(night.date)});
  }
  const days=[...sessions.values()].slice(-5),bars=parseBars(daily);
  const date=tape?days.at(-1)?.date:bars.at(-1)?.[0];
  if(!date&&!before)throw Error('美股图表暂无数据');
  return {code,date:date??null,partial:date===market.date&&market.session==='open',...(tape?{days}:{bars})};
}
module.exports={loadUSChart,loadExtended,loadNight};
