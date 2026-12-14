'use strict';

const {ordinaryShare}=require('./sim-equities');
const {parseTencentCny}=require('./macro');

// NYSE core sessions https://www.nyse.com/trade/hours-calendars
const holidays={
  2026:'0101 0119 0216 0403 0525 0619 0703 0907 1126 1225',
  2027:'0101 0118 0215 0326 0531 0618 0705 0906 1125 1224',
  2028:'0117 0221 0414 0529 0619 0704 0904 1123 1225',
};
const early=new Set(['2026-11-27','2026-12-24','2027-11-26','2028-07-03','2028-11-24']);
const end=date=>early.has(date)?780:960;
const lateEnd=date=>early.has(date)?1020:1200;
// Nasdaq ETA2026-46. Sunday evening is part of Monday's trade date.
const nightLaunch='2026-12-07';
const shiftDay=(date,n)=>new Date(Date.parse(date+'T00:00Z')+n*86400000).toISOString().slice(0,10);
const sessionStart=date=>date>=nightLaunch?-180:240;
const tapeDate=(date,time)=>time>='21:00'?shiftDay(date,-1):date;
const phaseEnd=(date,phase)=>phase==='night'?240:phase==='pre'?570:phase==='post'?lateEnd(date):end(date);
const easternClock=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',
  day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const eastern=ms=>easternClock.format(ms);
const epoch=beijing=>Date.parse(beijing.replace(' ','T')+'+08:00');
function toBeijing(time){
  // All simulated US sessions are outside the DST transition hours.
  const wall=Date.parse(time.replace(' ','T')+'Z');
  if(!Number.isFinite(wall))return null;
  const instant=wall+(eastern(wall+4*3600000)===time?4:5)*3600000;
  if(eastern(instant)!==time)return null;
  return new Date(instant+8*3600000).toISOString().slice(0,19).replace('T',' ');
}
function clock(ms){
  const time=eastern(ms),wallDate=time.slice(0,10);
  const wallMinute=Number(time.slice(11,13))*60+Number(time.slice(14,16));
  // Signed minutes relative to midnight keep a working order in one session.
  const rollover=wallMinute>=1260&&wallDate>='2026-12-06';
  const date=rollover?shiftDay(wallDate,1):wallDate;
  const minutes=rollover?wallMinute-1440:wallMinute;
  const closed=holidays[date.slice(0,4)];
  const weekday=new Date(date+'T00:00Z').getUTCDay();
  const tradingDay=closed&&weekday>0&&weekday<6&&!closed.split(' ').includes(date.slice(5).replace('-',''));
  const phase=!tradingDay||minutes<sessionStart(date)||minutes>=lateEnd(date)?null:
    minutes<240?'night':minutes<570?'pre':minutes<end(date)?'regular':'post';
  return {date,minutes,phase,session:!closed?'calendar':phase?'open':'closed'};
}
const isUS=code=>/^us[A-Z]{1,5}(?:\.[A-Z])?$/.test(code);
function normalize(value){
  if(isUS(value))return value;
  const code='us'+value.toUpperCase().replace(/\.US$/,'').replace('-','.');
  return isUS(code)?code:null;
}
const board={name:'美股',minimum:1,step:1,maximum:100000,cage:null};
function parse(raw,marks){
  const rate=parseTencentCny(raw);
  if(!rate||rate.price<1||rate.price>15)return;
  for(const [,code,body] of raw.matchAll(/v_(us[A-Z]{1,5}(?:\.[A-Z])?)="([^"\r\n]+)"/g)){
    const f=body.split('~'),easternTime=f[30];
    if(!f[1]||!(/\.(OQ|N|AM)$/.test(f[2]))||f[2].replace(/\.[^.]+$/,'')!==code.slice(2)||
      f[35]!=='USD'||!['GP','GP-ETF'].includes(f[56])||!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(easternTime))continue;
    const price=Math.round(Number(f[3])*100),previous=Math.round(Number(f[4])*100),volume=Number(f[6]);
    const time=toBeijing(easternTime);
    if(!time||!(price>0&&price<1e8&&previous>0&&previous<1e8))continue;
    marks.set(code,{code,name:f[1],price,previous,time,easternTime,dayTrade:true,volume,lot:1,
      phase:'regular',suspended:!!f[40],reduceOnly:!ordinaryShare(code,f),
      fx:rate.price,fxTime:rate.time,floatShares:Number(f[63])>0?Number(f[63]):null,
      active:!f[40]&&Number(f[5])>0&&Number.isSafeInteger(volume)&&volume>0});
  }
}
function extendedMark(mark,point,now){
  if(!mark||mark.suspended||!point||point.ms>now||point.ms<=epoch(mark.time))return mark;
  const ny=clock(point.ms),current=clock(now);
  if(!['night','pre','post'].includes(ny.phase)||point.phase!==ny.phase||
    (current.phase&&(current.phase!==ny.phase||current.date!==ny.date)))return mark;
  const price=Math.round(point.price*100);
  if(!(price>0&&price<1e8))return mark;
  const easternTime=eastern(point.ms),time=toBeijing(easternTime);
  // The reference is the most recent regular close. Never treat its timestamp as an extended trade.
  const regularDate=mark.easternTime.slice(0,10);
  if(ny.phase==='post'&&regularDate!==ny.date)return mark;
  const previous=ny.phase!=='post'&&regularDate===ny.date?mark.previous:mark.price;
  return {...mark,price,previous,usDate:ny.date,chartPrevious:ny.phase==='post'?mark.previous:previous,time,easternTime,phase:ny.phase,active:true,volume:null};
}
function validFx(mark,now,phase){
  const age=now-epoch(mark.fxTime);
  // Onshore FX closes before the US post-market session ends.
  return Number.isFinite(age)&&age>=-5000&&age<=(phase==='post'?7:3)*3600000;
}
function canQueueNight(mark,now){
  return !!mark&&!mark.suspended&&clock(now).phase==='night'&&validFx(mark,now,'night');
}
function unavailable(mark,now){
  const ny=clock(now);
  if(!ny.phase)return '美股休市';
  if(mark?.phase!==ny.phase)return '等待本时段报价，暂停撮合';
  if(!mark?.active)return '暂无有效美股成交报价';
  const age=now-epoch(mark.time);
  if(!validFx(mark,now,ny.phase))return '美元汇率过期，暂停撮合';
  const quoted=Number.isFinite(age)&&clock(epoch(mark.time));
  if(!quoted||age< -2000||age>(ny.phase==='regular'?40000:90000)||quoted.phase!==ny.phase||quoted.date!==ny.date)
    return '美股报价延迟，暂停撮合';
  return null;
}
function book(mark){
  if(!mark?.active)return null;
  const levels=[{price:mark.price,quantity:mark.phase==='regular'?Math.min(1000,mark.volume):100}];
  return {time:mark.time,price:mark.price,bids:levels,asks:levels};
}
module.exports={clock,sessionStart,tapeDate,eastern,epoch,toBeijing,end,lateEnd,phaseEnd,extendedMark,isUS,normalize,board,parse,unavailable,canQueueNight,book};
