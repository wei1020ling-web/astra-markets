'use strict';

const hk=require('./sim-hk');
const {isUS,clock:usClock}=require('./sim-us');
const {loadUSChart}=require('./sim-us-chart');
const {parseBars,parseFactors}=require('./aiko');
const {shanghaiNow}=require('./market-forecast');

const tencent='https://web.ifzq.gtimg.cn/appstock/app/';
const eastmoney='https://push2his.eastmoney.com/api/qt/stock/trends2/get';
const sina='https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20series=/CN_MarketDataService.getKLineData';
const dateKey=/^\d{4}-\d{2}-\d{2}$/;
const positive=n=>Number.isFinite(n)&&n>0;

function validDay(date,market) {
  if(!dateKey.test(date)||date>market.date)return false;
  const time=new Date(date+'T00:00:00Z'),day=time.getUTCDay();
  return day>=1&&day<=5&&time.toISOString().slice(0,10)===date;
}

function validMinute(date,time,market,code) {
  if(!validDay(date,market)||!/^\d{2}:\d{2}$/.test(time)||Number(time.slice(3))>=60)return false;
  const minute=Number(time.slice(0,2))*60+Number(time.slice(3));
  if(hk.isHK(code))return (minute>=570&&minute<=720||minute>=780&&minute<=hk.end(date))&&
    (date!==market.date||minute<=market.minutes);
  return ((minute>=570&&minute<=690)||(minute>=780&&minute<=900))&&(date!==market.date||minute<=market.minutes);
}

function approximateVolumeFactor(amount,volume,price,otherwise=100) {
  const ratio=amount/volume/price;
  if(ratio>.5&&ratio<1.5)return 1;
  if(ratio>50&&ratio<150)return 100;
  return otherwise;
}

function parseTencentTape(raw,code,market) {
  const block=JSON.parse(raw).data?.[code];
  if(!Array.isArray(block?.data))return [];
  const result=new Map();
  for(const session of block.data){
    if(!/^\d{8}$/.test(session.date??'')||!Array.isArray(session.data))continue;
    const date=session.date.slice(0,4)+'-'+session.date.slice(4,6)+'-'+session.date.slice(6,8);
    const rawPoints=new Map();
    for(const tick of session.data){
      const [hhmm,price,volume,amount]=String(tick).trim().split(/\s+/);
      if(!/^\d{4}$/.test(hhmm))continue;
      const time=hhmm.slice(0,2)+':'+hhmm.slice(2);
      const size=Number(volume);
      if(validMinute(date,time,market,code)&&positive(Number(price))&&Number.isFinite(size)&&size>=0){
        rawPoints.set(time,{time,price:Number(price),size,amount:Number(amount)});
      }
    }
    const sorted=[...rawPoints.values()].sort((a,b)=>a.time.localeCompare(b.time));
    const last=sorted.at(-1);
    if(!last)continue;
    const factor=approximateVolumeFactor(last.amount,last.size,last.price);
    let previous=0;
    const points=[];
    for(const tick of sorted){
      if(tick.size<previous)continue;
      const average=tick.amount/(tick.size*factor);
      points.push([tick.time,tick.price,positive(average)&&Math.abs(average/tick.price-1)<.35?average:null,
        Math.round((tick.size-previous)*factor)]);
      previous=tick.size;
    }
    if(points.length)result.set(date,{date,points});
  }
  return [...result.values()].sort((a,b)=>a.date.localeCompare(b.date)).slice(-5);
}

function parseEastmoneyTape(raw,code,market) {
  const block=JSON.parse(raw).data;
  if(String(block?.code)!==code.slice(2))return [];
  const byDate=new Map();
  for(const entry of block.trends??[]){
    const [stamp,,price,,,rawVolume,rawAmount,rawAverage]=entry.split(',');
    const [date,time]=stamp.split(' ');
    const close=Number(price),volume=Number(rawVolume),average=Number(rawAverage);
    if(!validMinute(date,time,market,code)||!positive(close)||!Number.isFinite(volume)||volume<0)continue;
    const multiplier=approximateVolumeFactor(Number(rawAmount),volume,close);
    if(!byDate.has(date))byDate.set(date,new Map());
    byDate.get(date).set(time,[time,close,positive(average)?average:null,Math.round(volume*multiplier)]);
  }
  return [...byDate].sort(([a],[b])=>a.localeCompare(b)).slice(-5).map(([date,points])=>({
    date,points:[...points.values()].sort(([a],[b])=>a.localeCompare(b)),
  }));
}

function tencentBars(raw,code,market,adjust='') {
  const block=JSON.parse(raw).data?.[code];
  const rows=block?.[adjust+'day']??block?.day;
  const lot=hk.isHK(code)||code.startsWith('sh688')?1:100;
  return parseBars((Array.isArray(rows)?rows:[]).filter(row=>validDay(row[0],market))
    .map(([day,open,close,high,low,volume])=>[day,+open,+high,+low,+close,Math.round(+volume*lot)]));
}

function sinaBars(raw,market) {
  const array=raw.slice(raw.indexOf('['),raw.lastIndexOf(']')+1);
  const rows=JSON.parse(array);
  return parseBars((Array.isArray(rows)?rows:[]).filter(row=>validDay(row.day,market))
    .map(row=>[row.day,+row.open,+row.high,+row.low,+row.close,+row.volume]));
}

function fetchOlderBars(request,code,before,market){
  const end=new Date(Date.parse(before)-86400000).toISOString().slice(0,10);
  const url=tencent+'fqkline/get?param='+code+',day,,'+end+',640,';
  return request(url,'utf-8',4500).then(raw=>{
    const parsed=JSON.parse(raw);
    if(parsed.code!==0||!parsed.data?.[code])throw Error('更早行情暂不可用');
    const bars=tencentBars(raw,code,market).filter(([date])=>date<before);
    return {code,date:bars.at(-1)?.[0]??null,partial:false,bars};
  });
}

function createSimChart(request,cached,now,nightReader) {
  return async function load(code,kind,before){
    const market=shanghaiNow(now()),tape=kind==='tape';
    if(isUS(code))return cached('sim-us:'+kind+':'+code+':'+(before??market.date)+(tape?':'+usClock(now()).phase:''),before?3600000:tape?20000:60000,
      ()=>loadUSChart(request,code,kind,before,now(),nightReader));
    if(hk.isHK(code)&&!tape){
      if(!['bars','qfq','hfq'].includes(kind))throw Error('港股请选择复权方式');
      return cached('sim-hk-bars:'+code+':'+kind+':'+(before??market.date),before?3600000:60000,async()=>{
        const end=before?new Date(Date.parse(before)-86400000).toISOString().slice(0,10):'';
        const adjust=kind==='bars'?'':kind;
        const url=tencent+'hkfqkline/get?param='+code+',day,,'+end+',640,'+adjust;
        const raw=await request(url,'utf-8',4500);
        const bars=tencentBars(raw,code,market,adjust).filter(([day])=>!before||day<before);
        if(!before&&!bars.length)throw Error('港股 K 线暂不可用');
        const date=bars.at(-1)?.[0]??null;
        return {code,bars,date,partial:date===market.date&&market.minutes<hk.end(date)};
      });
    }
    if(kind==='factors')return cached('sim-chart:factors:'+code+':'+market.date,300000,async()=>{
      const raw=await request('https://finance.sina.com.cn/realstock/company/'+code+'/hfq.js','utf-8',4500);
      const factors=parseFactors(raw).filter(([date])=>date<=market.date);
      if(!factors.length)throw Error('复权因子暂不可用');
      return {code,factors};
    });
    if(before)return cached('sim-chart:older:'+code+':'+before,3600000,()=>fetchOlderBars(request,code,before,market));
    return cached('sim-chart:'+kind+':'+code+':'+market.date,tape?20000:60000,async()=>{
      const secid=(hk.isHK(code)?'116.':code.startsWith('sh')?'1.':'0.')+code.slice(2);
      const query=new URLSearchParams({secid,fields1:'f1,f2,f3,f4,f5,f6,f7,f8',
        fields2:'f51,f52,f53,f54,f55,f56,f57,f58',iscr:'0',ndays:'5'});
      const inputs=tape?[
        ['腾讯财经',tencent+'day/query?code='+code,body=>parseTencentTape(body,code,market)],
        ['东方财富',eastmoney+'?'+query,body=>parseEastmoneyTape(body,code,market)],
      ]:[
        ['新浪财经',sina+'?symbol='+code+'&scale=240&ma=no&datalen=640',body=>sinaBars(body,market)],
        ['腾讯财经',tencent+'fqkline/get?param='+code+',day,,,640,',body=>tencentBars(body,code,market)],
      ];
      if(tape&&code.startsWith('bj'))inputs.reverse();
      const minimum=tape?5:25;
      const complete=row=>row&&row.rows.length>=minimum;
      const fresh=row=>complete(row)&&(market.weekday==='Sat'||market.weekday==='Sun'||market.minutes<570||row.date===market.date);
      const fetchChart=async ([source,url,parse])=>{
        try{
          const rows=parse(await request(url,'utf-8',4500));
          if(!rows.length)return null;
          const date=tape?rows.at(-1).date:rows.at(-1)[0];
          const stamp=tape?date+' '+rows.at(-1).points.at(-1)[0]:date;
          return {rows,source,stamp,date};
        }catch(_){return null;}
      };
      const preferred=fetchChart(inputs[0]);
      let timer;
      const initial=await Promise.race([preferred,new Promise(resolve=>{timer=setTimeout(resolve,700);})]);
      clearTimeout(timer);
      let best=initial;
      if(!fresh(initial)){
        const backup=fetchChart(inputs[1]);
        // A complete current session can be displayed as soon as either feed returns it.
        // Otherwise reconcile both results before choosing or extending the history.
        best=await new Promise(resolve=>{
          preferred.then(row=>{if(fresh(row))resolve(row);});
          backup.then(row=>{if(complete(row)&&row.date===market.date)resolve(row);});
          Promise.all([preferred,backup]).then(([first,second])=>{
            if(!first||!second){resolve(first??second);return;}
            if(!tape&&second.stamp>first.stamp&&second.rows[0][0]>first.rows[0][0]){
              const added=second.rows.filter(([day])=>day>first.date);
              resolve({...second,rows:[...first.rows,...added].slice(-641),source:first.source+' / '+second.source});
              return;
            }
            resolve(second.stamp>first.stamp||second.stamp===first.stamp&&second.rows.length>first.rows.length?second:first);
          });
        });
      }
      if(!best)throw Error(tape?'分时暂不可用，请切换到 K 线':'历史 K 线暂不可用');
      return {code,source:best.source,date:best.date,partial:best.date===market.date&&market.minutes<(hk.isHK(code)?hk.end(best.date):900),
        ...(tape?{days:best.rows}:{bars:best.rows})};
    });
  };
}

module.exports={createSimChart,parseTencentTape,parseEastmoneyTape,tencentBars,sinaBars};
