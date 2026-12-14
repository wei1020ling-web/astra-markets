'use strict';

const {parseTencentIndex}=require('./macro');

const symbols=['sh000001','sz399001','sh000300','sh000905','sh000852','sz399006'];
const lookback=252;
const sourceDays=1800;
const minimumSourceDays=1600;
const median=values=>{
  const sorted=[...values].sort((a,b)=>a-b),middle=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2;
};

function calculateFearGreed(histories,through){
  const [first,...rest]=histories.map(history=>new Map(history.filter(row=>row.date<=through&&row.value>0)
    .map(row=>[row.date,row.value])));
  const dates=[...first.keys()].filter(date=>rest.every(history=>history.has(date))).sort();
  const closes=[first,...rest].map(history=>dates.map(date=>history.get(date)));
  const observations=dates.slice(59).map((date,i)=>{
    const end=i+59;
    const data=closes.map(series=>{
      const close=series[end],high=Math.max(...series.slice(end-59,end+1));
      const mean=series.slice(end-49,end+1).reduce((sum,value)=>sum+value,0)/50;
      const losses=series.slice(end-19,end+1).map((value,j)=>Math.min(0,value/series[end-20+j]-1));
      return {momentum:close/series[end-20]-1,breadth:Number(close>mean),drawdown:close/high-1,
        downside:-Math.sqrt(losses.reduce((sum,value)=>sum+value*value,0)/20)};
    });
    const aboveAverage=data.reduce((sum,index)=>sum+index.breadth,0);
    return {date,aboveAverage,inputs:{momentum:median(data.map(index=>index.momentum)),breadth:aboveAverage,
      drawdown:median(data.map(index=>index.drawdown)),downside:median(data.map(index=>index.downside))}};
  });
  const scores=observations.slice(lookback).map(({date,inputs,aboveAverage},i)=>{
    const benchmark=observations.slice(i,i+lookback);
    const components=Object.fromEntries(Object.entries(inputs).map(([key,value])=>{
      const rank=benchmark.reduce((sum,prior)=>sum+(prior.inputs[key]<value?1:prior.inputs[key]===value?0.5:0),0);
      return [key,100*rank/lookback];
    }));
    const score=Object.values(components).reduce((sum,value)=>sum+value,0)/Object.keys(components).length;
    return {date,score,components,aboveAverage};
  });
  if(scores.length<2)throw Error('A 股恐贪指数历史行情不足');
  const latest=scores.at(-1);
  const end=new Date(latest.date);
  const start=new Date(Date.UTC(end.getUTCFullYear()-5,end.getUTCMonth(),end.getUTCDate()));
  if(start.getUTCMonth()!==end.getUTCMonth())start.setUTCDate(0);
  const firstDate=start.toISOString().slice(0,10);
  return {latest,change:latest.score-scores.at(-2).score,indexCount:closes.length,
    history:scores.filter(({date})=>date>=firstDate).map(({date,score})=>({date,score,shanghaiClose:first.get(date)}))};
}

async function loadIndexHistory(request,symbol){
  try{
    const url=`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,${sourceDays},qfq`;
    const history=parseTencentIndex(await request(url,null,4500),symbol);
    if(history.length>=minimumSourceDays)return {history,source:'腾讯财经'};
  }catch(_){/* Try the second provider. */}
  const code=symbol.slice(2);
  const params=new URLSearchParams({secid:(symbol.startsWith('sh')?'1.':'0.')+code,
    fields1:'f1,f2',fields2:'f51,f52,f53',klt:'101',fqt:'0',lmt:String(sourceDays),end:'20500101'});
  const {data}=JSON.parse(await request('https://push2his.eastmoney.com/api/qt/stock/kline/get?'+params,null,4500));
  if(data?.code!==code||!Array.isArray(data.klines))throw Error('A 股指数历史行情缺失');
  const history=data.klines.map(row=>{
    const [date,,close]=row.split(',');
    return {date,value:Number(close)};
  }).filter(row=>/^\d{4}-\d{2}-\d{2}$/.test(row.date)&&Number.isFinite(row.value)&&row.value>0);
  if(history.length<minimumSourceDays)throw Error('A 股指数历史行情不足');
  return {history,source:'东方财富'};
}

function createAshareFearGreed(request,cached,latestClosedDate){
  let last;
  return ()=>{
    const through=latestClosedDate();
    return cached('a-share-fear-greed:'+through,300000,async()=>{
      try{
        const results=await Promise.all(symbols.map(symbol=>loadIndexHistory(request,symbol)));
        const data=calculateFearGreed(results.map(result=>result.history),through);
        if(last&&data.latest.date<last.latest.date)return {...last,stale:true};
        const pending=results.some(result=>result.history.some(row=>row.date<=through&&row.date>data.latest.date));
        last={...data,sources:[...new Set(results.map(result=>result.source))],stale:pending};
        return last;
      }catch(error){
        if(last)return {...last,stale:true};
        throw error;
      }
    });
  };
}

module.exports={calculateFearGreed,createAshareFearGreed};
