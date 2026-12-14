'use strict';
const {ordinaryShare}=require('./sim-equities');

// HKEX securities calendars. Unknown years must not inherit the mainland calendar.
const holidays={
  2026:new Set('0101 0217 0218 0219 0403 0406 0407 0501 0525 0619 0701 1001 1019 1225'.split(' ')),
  2027:new Set('0101 0208 0209 0326 0329 0405 0513 0609 0701 0916 1001 1008 1227'.split(' ')),
};
const halfDays=new Set(['2026-02-16','2026-12-24','2026-12-31','2027-02-05','2027-12-24','2027-12-31']);
const end=date=>halfDays.has(date)?720:960;
const isHK=code=>/^hk\d{5}$/.test(code);
function normalize(input){
  const match=/^(?:hk(\d{1,5})|(\d{1,5})\.hk|(\d{4,5}))$/i.exec(input);
  if(!match)return null;
  const number=(match[1]||match[2]||match[3]).padStart(5,'0');
  return +number>0&&+number<80000?'hk'+number:null;
}
function session({date,minutes}){
  const closed=holidays[date.slice(0,4)];
  if(!closed)return 'calendar';
  const day=new Date(date+'T00:00:00Z').getUTCDay();
  if(day===0||day===6||closed.has(date.slice(5).replace('-',''))||minutes<570||minutes>=end(date))return 'closed';
  return minutes>=720&&minutes<780?'break':'open';
}
// HKEX spread table 01, Phase 2. Prices are integer thousandths of HKD.
const spreads=[[250,1],[10000,5],[20000,10],[50000,20],[100000,50],[200000,100],
  [500000,200],[1000000,500],[2000000,1000],[5000000,2000],[9995000,5000]];
function spread(price){
  return spreads.find(([ceiling])=>price<=ceiling)?.[1]??5000;
}
const onTick=p=>Number.isSafeInteger(p)&&p>=10&&p<=9995000&&p%spread(p)===0;
function range(price,side){
  // Limit orders use the latest trade as the reference when depth is unavailable.
  let low=price,high=price,buyMax,sellMin;
  for(let i=0;i<24;i++){
    low-=spread(low);
    high+=spread(high+1);
    // Enhanced limit orders can cross at most nine spreads.
    if(i===8){buyMax=high;sellMin=low;}
  }
  const lower=price*95/100,upper=price*105/100;
  low=Math.max(10,Math.floor(price/5)+1,Math.min(low,Math.ceil(lower/spread(lower))*spread(lower)));
  high=Math.min(9995000,price*5-1,Math.max(high,Math.floor(upper/spread(upper))*spread(upper)));
  return side==='buy'?[low,Math.min(buyMax,high)]:[Math.max(sellMin,low),high];
}
function board(lot){
  return {name:'港股',minimum:lot,step:lot,maximum:lot*3000,cage:null};
}
// Amounts in HK cents. Commission is the simulator's own, not a statutory charge.
function charges(amount,fx){
  const hkd={commission:Math.max(500,Math.round(amount*3/10000)),stamp:Math.ceil(amount/100000)*100,
    trading:Math.round(amount*565/10000000),sfc:Math.round(amount*27/1000000),
    afrc:Math.round(amount*15/10000000),settlement:Math.round(amount*42/1000000)};
  const total=Object.values(hkd).reduce((sum,value)=>sum+value,0);
  return {hkd,total:Math.round(total*fx)};
}
function parse(raw,marks){
  const fields=raw.match(/v_whHKDCNY="([^"\r\n]+)"/)?.[1].split('~');
  const fx=Number(fields?.[3]),stamp=fields?.[5];
  if(fields?.[2]!=='HKDCNY'||!(fx>0&&fx<10)||!/^\d{14}$/.test(stamp))return;
  const fxTime=stamp.replace(/^(....)(..)(..)(..)(..)(..)$/,'$1-$2-$3 $4:$5:$6');
  for(const [,code,body] of raw.matchAll(/v_r_(hk\d{5})="([^"\r\n]+)"/g)){
    const f=body.split('~'),lot=Number(f[60]),time=f[30]?.replaceAll('/','-');
    const price=Math.round(Number(f[3])*1000),previous=Math.round(Number(f[4])*1000);
    if(!ordinaryShare(code,f)||!onTick(price)||!(previous>0)||
      !Number.isSafeInteger(lot)||lot<1||lot>100000||!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(time))continue;
    const volume=Number(f[6]);
    marks.set(code,{code,name:f[1],time,price,previous,lot,dayTrade:true,fx,fxTime,
      floatShares:Number(f[69])>0?Number(f[69]):null,active:!f[40]&&Number(f[5])>0&&Number.isSafeInteger(volume)&&volume>=lot,volume,
      buyRange:range(price,'buy'),sellRange:range(price,'sell'),spread:spread(price)});
  }
}
function book(mark){
  if(!mark?.active)return null;
  // A single simulated price level, never advertised as a live bid or ask.
  const levels=[{price:mark.price,quantity:Math.min(100,Math.floor(mark.volume/mark.lot))*mark.lot}];
  return {time:mark.time,price:mark.price,bids:levels,asks:levels};
}
module.exports={isHK,normalize,end,session,board,charges,parse,book,onTick,spread,spreads};
