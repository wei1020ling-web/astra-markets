'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const archive=(require('./market-data').loadMarketData('aiko-history.json'));
const baseFactors=(require('./market-data').loadMarketData('aiko-factors.json'));
const flowSnapshot=(require('./market-data').loadMarketData('aiko-flow-snapshot.json'));
const stock='sh600732';
const tencent='https://web.ifzq.gtimg.cn/appstock/app/';
const validDate=date=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date));
const timestamp=date=>date.slice(0,4)+'-'+date.slice(4,6)+'-'+date.slice(6,8);
const number=value=>typeof value==='string'&&value.trim()!==''&&Number.isFinite(Number(value))?Number(value):null;
const validPrice=price=>Number.isFinite(price)&&price>0;
const duration=6*60*60*1000;

function parseBars(rows){
  const dated=new Map();
  for(const row of rows??[]){
    const [date,...values]=row;
    if(!validDate(date)||values.length!==5||!values.every(Number.isFinite))continue;
    const [open,high,low,close,volume]=values;
    if(low<=0||volume<0||low>Math.min(open,close)||high<Math.max(open,close))continue;
    dated.set(date,[date,...values]);
  }
  return [...dated.values()].sort(([a],[b])=>a.localeCompare(b));
}

function parseFactors(raw){
  const start=raw.indexOf('{'),end=raw.lastIndexOf('}');
  if(start<0||end<start)throw Error('复权因子结构异常');
  const {data}=JSON.parse(raw.slice(start,end+1));
  const factors=new Map();
  for(const {d,f,s,u} of Array.isArray(data)?data:[]){
    if(!validDate(d))continue;
    const shares=Number(s),cash=Number(u);
    // ETF records can carry separate share conversion and cumulative cash.
    if(u!=null&&validPrice(shares)&&Number.isFinite(cash)){
      factors.set(d,[d,shares,cash]);
      continue;
    }
    const factor=Number(f);
    if(validPrice(factor))factors.set(d,[d,factor]);
  }
  return [...factors.values()].sort(([a],[b])=>a.localeCompare(b));
}

function parseTape(raw,market){
  const body=JSON.parse(raw);
  const sessions=body.data?.[stock]?.data;
  const tape=[];
  for(const session of Array.isArray(sessions)?sessions:[]){
    if(!/^\d{8}$/.test(session.date)||!Array.isArray(session.data))continue;
    const date=timestamp(session.date);
    if(!validDate(date)||date<archive.listing||date>market.date)continue;
    let previous=0,lastTime='';
    const points=[];
    for(const tick of session.data){
      const [hhmm,priceText,volumeText,amountText]=String(tick).trim().split(/\s+/);
      if(!/^\d{4}$/.test(hhmm)||hhmm<=lastTime)continue;
      const mins=Number(hhmm.slice(0,2))*60+Number(hhmm.slice(2,4));
      if(!((mins>=570&&mins<=690)||(mins>=780&&mins<=900)))continue;
      if(date===market.date&&mins>market.minutes)continue;
      const price=Number(priceText),lots=Number(volumeText),amount=Number(amountText);
      if(!validPrice(price)||!Number.isFinite(lots)||lots<previous)continue;
      const average=lots>0&&amount>0?amount/(lots*100):null;
      points.push([hhmm.slice(0,2)+':'+hhmm.slice(2),price,lots>0?average:null,(lots-previous)*100]);
      previous=lots;
      lastTime=hhmm;
    }
    if(points.length)tape.push({date,points});
  }
  return tape.sort((a,b)=>a.date.localeCompare(b.date)).slice(-5);
}

function parseEastmoneyTape(raw,market){
  const {data}=JSON.parse(raw);
  if(String(data?.code)!=='600732')return [];
  const dates=new Map();
  for(const row of data.trends??[]){
    const [stamp,,price,,,lots,,average]=row.split(',');
    const [date,time]=stamp.split(' ');
    if(!validDate(date)||date>market.date||!/^\d{2}:\d{2}$/.test(time)||!validPrice(Number(price)))continue;
    const minute=Number(time.slice(0,2))*60+Number(time.slice(3));
    if(!((minute>=570&&minute<=690)||(minute>=780&&minute<=900))||date===market.date&&minute>market.minutes)continue;
    if(!dates.has(date))dates.set(date,new Map());
    dates.get(date).set(time,[time,+price,validPrice(+average)?+average:null,Math.max(0,Number(lots)||0)*100]);
  }
  return [...dates].sort(([a],[b])=>a.localeCompare(b)).slice(-5).map(([date,values])=>
    ({date,points:[...values.values()].sort(([a],[b])=>a.localeCompare(b))}));
}

function createAiko({request,cached,now,shanghaiNow,parseQuotes,dataDir}){
  let factors=baseFactors,lastBars=archive.history.slice(-320),lastTape=null;
  let lastFlows=flowSnapshot;
  const archiveDate=archive.history.at(-1)?.[0] ?? archive.listing;
  const filename=dataDir&&path.join(dataDir,'aiko-daily-tail.json');
  let savedTail=[],savedJson='',initialized,tailWrite=Promise.resolve();
  async function readTail(){
    if(!filename)return;
    try{
      savedJson=await fs.readFile(filename,'utf8');
      savedTail=parseBars(JSON.parse(savedJson)).filter(([date])=>date>archiveDate);
    }catch{/* The bundled archive and live history remain available. */}
  }
  async function retainTail(rows){
    if(!filename)return;
    savedTail=parseBars([...savedTail,...rows.filter(([date])=>date>archiveDate)]);
    if(!savedTail.length)return;
    const snapshot=JSON.stringify(savedTail);
    if(snapshot===savedJson)return;
    try{
      const temp=filename+'.tmp';
      await fs.writeFile(temp,snapshot,{mode:0o600});
      await fs.rename(temp,filename);
      savedJson=snapshot;
    }catch{/* Continue serving the checked in-memory session on a storage failure. */}
  }
  const checkFactors=()=>cached('aiko:factors',duration,async()=>{
    try{
      const raw=await request('https://finance.sina.com.cn/realstock/company/sh600732/hfq.js','utf-8',5000);
      const data=parseFactors(raw);
      if(data.length>=factors.length&&data.at(-1)[0]>=(factors.at(-1)?.[0]??''))factors=data;
    }catch{/* Keep the last available corporate-action factors. */}
    return factors;
  });
  const history=()=> {
    const market=shanghaiNow(now()),closed=market.minutes>=15*60;
    return cached(`aiko:bars:${market.date}:${closed}`,120000,async()=>{
      await (initialized??=readTail());
      const providers=[
        ['腾讯财经',async()=>{
          const text=await request(tencent+'fqkline/get?param=sh600732,day,,,640,','utf-8',5500);
          return JSON.parse(text).data[stock].day.map(([d,o,c,h,l,v])=>[d,+o,+h,+l,+c,Math.round(+v*100)]);
        }],
        ['新浪财经',async()=>{
          const raw=await request('https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_kline=/CN_MarketDataService.getKLineData?symbol=sh600732&scale=240&ma=no&datalen=1023','utf-8',5500);
          return JSON.parse(raw.slice(raw.indexOf('['),raw.lastIndexOf(']')+1))
            .map(({day,open,high,low,close,volume})=>[day,+open,+high,+low,+close,+volume]);
        }]
      ];
      const cutoff=([date])=>date>=archive.listing&&(closed?date<=market.date:date<market.date);
      let source=archive.source,stale=true;
      for(const [provider,read] of providers)try{
        const rows=parseBars((await read()).filter(cutoff));
        if(rows.length<2||rows.at(-1)[0]<(lastBars.filter(cutoff).at(-1)?.[0]??''))continue;
        lastBars=parseBars([...lastBars,...rows]).slice(-1023);
        tailWrite=tailWrite.then(()=>retainTail(rows));
        await tailWrite;
        source=provider;
        stale=false;
        break;
      }catch{/* The other feed has raw daily OHLC as well. */}
      return {code:archive.code,bars:parseBars([...savedTail,...lastBars]).filter(cutoff),source,stale};
    });
  };
  async function bars(){
    const [latest,factor]=await Promise.all([history(),checkFactors()]);
    return {...latest,factors:factor.filter(([date])=>date<=shanghaiNow(now()).date)};
  }
  function tape(){
    const market=shanghaiNow(now());
    return cached('aiko:tape:'+market.date,30000,async()=>{
      const feeds=[
        ['腾讯财经',async()=>parseTape(await request(tencent+'day/query?code='+stock,'utf-8',5000),market)],
        ['东方财富',async()=>parseEastmoneyTape(await request(
          'https://push2his.eastmoney.com/api/qt/stock/trends2/get?fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=5&secid=1.600732',
          'utf-8',5000),market)]
      ];
      const stamp=days=>days.at(-1)?.date+' '+days.at(-1)?.points.at(-1)?.[0];
      for(const [source,read] of feeds)try{
        const days=await read();
        if(days.length&&(!lastTape||stamp(days)>=stamp(lastTape.days))){
          lastTape={source,days};
          return lastTape;
        }
      }catch{/* The other provider can supply dated intraday bars. */}
      if(lastTape)return {...lastTape,stale:true};
      throw Error('分时行情暂不可用');
    });
  }
  function quote(){
    return cached('aiko:quote',30000,async()=>{
      const raw=await request('https://qt.gtimg.cn/q='+stock,'gb18030',5000);
      const [base]=parseQuotes(raw,[stock]);
      if(!validPrice(base.price))throw Error('报价暂不可用');
      const item=raw.match(/v_sh600732="([^"\r\n]*)"/)?.[1].split('~')??[];
      const floatMarketCap=number(item[44]),marketCap=number(item[45]);
      return {...base,volume:(number(item[36])??0)*100,turnover:number(item[38]),
        amount:number(item[57])!==null?number(item[57])*10000:null,
        floatMarketCap,marketCap,pb:number(item[46]),pe:number(item[39]),
        floatShares:floatMarketCap>0?Math.round(floatMarketCap*1e8/base.price):null};
    });
  }
  function flows(){
    const market=shanghaiNow(now());
    return cached('aiko:flows:'+market.date,180000,async()=>{
      const url='https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?lmt=40&klt=101&secid=1.600732&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56';
      for(const suffix of ['', '&ut=b2884a393a59ad64002292a3e90d46a5'])try{
        const {data}=JSON.parse(await request(url+suffix,'utf-8',5000));
        if(String(data?.code)!=='600732')continue;
        const rows=data.klines.map(row=>row.split(',')).filter(([date,...values])=>
          validDate(date)&&date<=market.date&&values.length===5&&values.every(value=>number(value)!==null))
          .map(([date,...values])=>[date,...values.map(Number)]).sort(([a],[b])=>a.localeCompare(b));
        if(!rows.length||rows.at(-1)[0]<(lastFlows.filter(([date])=>date<=market.date).at(-1)?.[0]??''))continue;
        lastFlows=rows;
        return {source:'东方财富',rows};
      }catch{/* Serve the previously verified source snapshot if both requests fail. */}
      return {source:'东方财富',rows:lastFlows.filter(([date])=>date<=market.date),stale:true};
    });
  }
  return {history,bars,tape,quote,flows};
}
module.exports={createAiko,archive,parseTape,parseBars,parseFactors};
