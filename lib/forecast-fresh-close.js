'use strict';
const {previousWeekday,shanghaiNow}=require('./market-forecast');
function sydneyDate(ms){const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Sydney',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(ms).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;}
// 1d chartPreviousClose is a previous-session reference only after today's
// ASX session has actually begun. Confirm the missing session exists in 5d data.
function supplementAsxClose(oneDay,fiveDay,history,now){
 try{
  const a=JSON.parse(oneDay)?.chart?.result?.[0],b=JSON.parse(fiveDay)?.chart?.result?.[0],m=a?.meta;
  if(m?.symbol!=='^AXJO'||b?.meta?.symbol!=='^AXJO'||m.exchangeTimezoneName!=='Australia/Sydney'||!Array.isArray(b.timestamp)||!Array.isArray(b.indicators?.quote?.[0]?.close)||!Array.isArray(history)||!history.length)return {history,used:false};
  const t=Number(m.regularMarketTime)*1000,start=Number(m.currentTradingPeriod?.regular?.start)*1000,value=Number(m.chartPreviousClose),today=sydneyDate(now);
  if(!Number.isFinite(t)||!Number.isFinite(start)||!Number.isFinite(value)||value<=0||sydneyDate(t)!==today||sydneyDate(start)!==today||today!==shanghaiNow(now).date||now<start||t<start||t>now+120000||now-t>3600000)return {history,used:false};
  const date=previousWeekday(today),prior=previousWeekday(date),quotes=b.indicators.quote[0].close;
  const i=b.timestamp.findIndex(x=>Number.isFinite(x)&&sydneyDate(x*1000)===date),anchor=history.find(x=>x.date===prior);
  if(i<0||!anchor||!Number.isFinite(anchor.value)||anchor.value<=0||Math.abs(value/anchor.value-1)>0.2)return {history,used:false};
  const known=quotes[i];if(known!==null&&known!==undefined&&(!Number.isFinite(known)||Math.abs(known/value-1)>0.002))return {history,used:false};
  if(history.some(x=>x.date===date))return {history,used:false};
  return {history:[...history,{date,value}].sort((x,y)=>x.date.localeCompare(y.date)),used:true,date,value};
 }catch(_){return {history,used:false};}
}
module.exports={supplementAsxClose};
function marketParts(ms,timeZone){return Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(ms).map(x=>[x.type,x.value]));}
function marketDate(ms,timeZone){const p=marketParts(ms,timeZone);return `${p.year}-${p.month}-${p.day}`;}
// The 1d last quote can represent a completed prior session before the next
// market opens. Never use it unless its local timestamp is after regular close.
function supplementClosedIndex(oneDay,fiveDay,history,now,config){
 try{
  const a=JSON.parse(oneDay)?.chart?.result?.[0],b=JSON.parse(fiveDay)?.chart?.result?.[0],m=a?.meta,q=a?.indicators?.quote?.[0]?.close;
  if(!config||m?.symbol!==config.code||b?.meta?.symbol!==config.code||m.exchangeTimezoneName!==config.tz||!Array.isArray(q)||!Array.isArray(a.timestamp)||!Array.isArray(b.timestamp)||!Array.isArray(b.indicators?.quote?.[0]?.close)||!Array.isArray(history)||!history.length)return {history,used:false};
  const target=previousWeekday(shanghaiNow(now).date),t=Number(m.regularMarketTime)*1000,value=Number(m.regularMarketPrice),p=marketParts(t,config.tz),minute=Number(p.hour)*60+Number(p.minute);
  if(!Number.isFinite(t)||!Number.isFinite(value)||value<=0||marketDate(t,config.tz)!==target||minute<config.closeMinute||t>now||now-t>5*86400000)return {history,used:false};
  const i=b.timestamp.findIndex(x=>Number.isFinite(x)&&marketDate(x*1000,config.tz)===target),j=a.timestamp.findIndex(x=>Number.isFinite(x)&&Math.abs(x*1000-t)<60000),anchor=history.find(x=>x.date===previousWeekday(target));
  if(i<0||j<0||!anchor||!Number.isFinite(anchor.value)||anchor.value<=0||!Number.isFinite(q[j])||Math.abs(q[j]/value-1)>0.002||Math.abs(value/anchor.value-1)>0.2)return {history,used:false};
  const known=b.indicators.quote[0].close[i];if(known!==null&&known!==undefined&&(!Number.isFinite(known)||Math.abs(known/value-1)>0.002))return {history,used:false};
  if(history.some(x=>x.date===target))return {history,used:false};
  return {history:[...history,{date:target,value}].sort((x,y)=>x.date.localeCompare(y.date)),used:true,date:target,value};
 }catch(_){return {history,used:false};}
}
module.exports.supplementClosedIndex=supplementClosedIndex;
