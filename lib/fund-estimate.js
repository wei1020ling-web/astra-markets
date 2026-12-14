'use strict';
function num(x){const n=Number(String(x??'').replace(/[$,%\s]/g,''));return String(x??'').trim()&&Number.isFinite(n)?n:null}
function parseOverseasQuotes(text){
 const out=new Map();
 for(const m of String(text).matchAll(/v_((?:us[A-Z]+(?:\.[A-Z]+)?|hk\d{5}))="([^"\r\n]*)"/g)){
  const f=m[2].split('~'),price=num(f[3]),previous=num(f[4]);
  if(price>0&&previous>0&&f[30])out.set(m[1],{price,previous,time:f[30],name:f[1]});
 }
 return out;
}
function easternParts(now){const f=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',weekday:'short'});return Object.fromEntries(f.formatToParts(now).map(p=>[p.type,p.value]));}
function extendedSession(now){const p=easternParts(now),t=+p.hour*60+(+p.minute);if(p.weekday==='Sat'||p.weekday==='Sun')return null;if(t>=240&&t<570)return 'pre';if(t>=960&&t<1200)return 'post';return null;}
function marketSession(now){const p=easternParts(now),t=+p.hour*60+(+p.minute);if(p.weekday==='Sat'||p.weekday==='Sun')return 'closed';if(t>=240&&t<570)return 'pre';if(t>=570&&t<960)return 'regular';if(t>=960&&t<1200)return 'post';return 'closed';}
function parseChartExtended(raw,symbol,session){
 let item;try{item=JSON.parse(raw).chart.result[0]}catch(_){return null}
 if(item?.meta?.symbol?.toUpperCase()!==symbol||!Array.isArray(item.timestamp))return null;
 const target=session==='pre'?'pre':'post',periods=item.meta?.tradingPeriods?.[target];
 if(!Array.isArray(periods))return null;
 const windows=periods.flat().filter(p=>Number.isFinite(p.start)&&Number.isFinite(p.end)),prices=item.indicators?.quote?.[0]?.close;if(!Array.isArray(prices))return null;
 let best=null;for(let i=0;i<item.timestamp.length;i++){const time=item.timestamp[i],price=prices[i];if(!(Number.isFinite(time)&&Number.isFinite(price)&&price>0&&windows.some(p=>time>=p.start&&time<p.end)))continue;if(!best||time>best.time)best={time,price};}
 if(!best)return null;const p=easternParts(best.time*1000);return {price:best.price,date:`${p.year}-${p.month}-${p.day}`,time:new Date(best.time*1000).toISOString(),source:'Yahoo Finance',kind:target};
}
function parseExtendedQuote(raw,symbol,session,now){
 let d;try{d=JSON.parse(raw).data}catch(_){return null}if(!d||d.symbol!==symbol)return null;
 const status=String(d.marketStatus||'').toLowerCase(),match=session==='pre'?/pre.market/.test(status):/after.hours|post.market/.test(status);
 const p=d.primaryData||{},price=num(p.lastSalePrice),stamp=String(p.lastTradeTimestamp||'');
 const day=easternParts(now),expected=`${day.year}-${day.month}-${day.day}`;
 if(!match||!(price>0)||!/(?:\d{1,2}:\d{2})/.test(stamp)||easternPartsDate(stamp)!==expected)return null;
 return {price,time:stamp,date:expected,kind:session,isRealTime:p.isRealTime===true};
}
function estimateFund(fund,quotes,extended,session){
 let regular=0,covered=0,extra=0,extraCovered=0;const times={US:new Set(),HK:new Set()},holdings=[];
 const latest={};for(const h of fund.holdings){const q=quotes.get(h.market==='US'?'us'+h.symbol:'hk'+h.symbol.padStart(5,'0'));if(q){const date=q.time.slice(0,10).replaceAll('/','-');if(date>String(latest[h.market]||''))latest[h.market]=date;}}
 for(const h of fund.holdings){const key=h.market==='US'?'us'+h.symbol:'hk'+h.symbol.padStart(5,'0'),q=quotes.get(key);
  if(!q||q.time.slice(0,10).replaceAll('/','-')!==latest[h.market]){holdings.push({symbol:h.symbol,market:h.market,weight:h.weight,name:h.name||h.symbol,change:null,regularContribution:null,time:null,extendedChange:null,extendedContribution:null,extendedTime:null});continue;}
  const change=(q.price/q.previous-1)*100,regularContribution=h.weight*change/100;regular+=regularContribution;covered+=h.weight;times[h.market].add(q.time);
  const e=h.market==='US'&&extended.get(h.symbol);let extChange=null,extendedContribution=null;
  if(e&&e.kind==='post'&&q.time.slice(0,10)===e.date){extChange=(e.price/q.price-1)*100;extendedContribution=h.weight*(e.price-q.price)/q.previous;}
  if(e&&e.kind==='pre'&&e.date>q.time.slice(0,10)){extChange=(e.price/q.price-1)*100;extendedContribution=h.weight*extChange/100;}
  if(extendedContribution!==null){extra+=extendedContribution;extraCovered+=h.weight;}
  holdings.push({symbol:h.symbol,market:h.market,weight:h.weight,name:h.name||q.name,change,regularContribution,time:q.time,extendedChange:extChange,extendedContribution,extendedTime:extChange===null?null:e.time});
 }
 const round=x=>Math.round(x*10000)/10000;
 return {code:fund.code,name:fund.name,reportedStockWeight:fund.total,covered:round(covered),regular:covered?round(regular):null,extended:extraCovered?round(extra):null,extendedCovered:round(extraCovered),times:{US:[...times.US].sort().slice(-1)[0]||null,HK:[...times.HK].sort().slice(-1)[0]||null},holdings:holdings.sort((a,b)=>b.weight-a.weight)};
}
function easternPartsDate(stamp){const m=String(stamp).match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2}),?\s+(\d{4})/i);if(!m)return '';const month=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[1].toLowerCase())+1;return `${m[3]}-${String(month).padStart(2,'0')}-${m[2].padStart(2,'0')}`;}

function createHoldingsEstimate({report,request,cached,now}){
 const symbols=[...new Set(report.funds.flatMap(({holdings})=>holdings.map(h=>
  h.market==='US'?'us'+h.symbol:'hk'+h.symbol.padStart(5,'0'))))];
 const batches=[];
 for(let start=0;start<symbols.length;start+=80)batches.push(symbols.slice(start,start+80));
 const extendedSymbols=[...new Set(report.funds.flatMap(({holdings})=>holdings
  .filter(h=>h.market==='US').sort((a,b)=>b.weight-a.weight).slice(0,25).map(h=>h.symbol)))];

 async function regularQuotes(){
  const results=await Promise.allSettled(batches.map(batch=>request(
   'https://qt.gtimg.cn/q='+batch.join(','),'gb18030',5000).then(parseOverseasQuotes)));
  const quotes=new Map();
  for(const result of results){
   if(result.status==='fulfilled')for(const [symbol,quote] of result.value)quotes.set(symbol,quote);
  }
  return quotes;
 }

 async function extendedQuotes(session){
  const quotes=new Map();
  const deadline=performance.now()+8000;
  let next=0;
  await Promise.all(Array.from({length:8},async()=>{
   while(next<extendedSymbols.length){
    const remaining=Math.ceil(deadline-performance.now());
    if(remaining<=0)return;
    const symbol=extendedSymbols[next++],yahooSymbol=symbol.replace('.','-');
    try{
     const raw=await request('https://query1.finance.yahoo.com/v8/finance/chart/'+
      encodeURIComponent(yahooSymbol)+'?range=5d&interval=5m&includePrePost=true',null,Math.min(3000,remaining));
     const quote=parseChartExtended(raw,yahooSymbol,session);
     if(quote)quotes.set(symbol,quote);
    }catch{}
   }
  }));
  return quotes;
 }

 return ()=>cached('holdings-estimate',120000,async()=>{
  const session=marketSession(now());
  const [quotes,extended]=await Promise.all([regularQuotes(),extendedQuotes(session)]);
  if(!quotes.size)throw new Error('常规持仓行情暂不可用');
  return {reportDate:report.date,session,funds:report.funds.map(fund=>estimateFund(fund,quotes,extended,session)),fetchedAt:now()};
 });
}

module.exports={parseOverseasQuotes,extendedSession,marketSession,parseExtendedQuote,parseChartExtended,estimateFund,createHoldingsEstimate};
