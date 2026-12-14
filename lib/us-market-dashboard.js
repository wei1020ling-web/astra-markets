'use strict';

const {inflateRawSync}=require('node:zlib');
const {parseIndexHistory}=require('./macro');
const {closedUsHistory}=require('./market-forecast');

const eastern='America/New_York';
const usTime=new Intl.DateTimeFormat('sv-SE',{
  timeZone:eastern,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
});
const stateStreetHoldings='https://www.ssga.com/library-content/products/fund-data/etfs/us/holdings-daily-us-en-';
const invescoHoldings='https://dng-api.invesco.com/cache/v1/accounts/en_US/shareclasses/QQQ/holdings/fund?idType=ticker&interval=daily&productType=ETF';
const nasdaqHoldings='https://stockanalysis.com/etf/qqq/holdings/';
const validDate=/^\d{4}-\d{2}-\d{2}$/;
const validSymbol=/^[A-Z]{1,6}(?:[.][A-Z])?$/;
const cleanText=text=>String(text).replace(/<[^>]*>/g,'').replace(/&(?:amp|#38);/g,'&').replace(/&#(?:39|x27);/gi,"'").trim();

function xmlFromZip(bytes, paths) {
  const entries=new Map();
  const end=bytes.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
  if(end<0||end+22>bytes.length)throw Error('持仓文件无效');
  let position=bytes.readUInt32LE(end+16);
  for(let i=0;i<bytes.readUInt16LE(end+10);i++){
    if(bytes.readUInt32LE(position)!==0x02014b50)throw Error('持仓文件目录无效');
    const method=bytes.readUInt16LE(position+10), size=bytes.readUInt32LE(position+20);
    const nameLength=bytes.readUInt16LE(position+28), local=bytes.readUInt32LE(position+42);
    const path=bytes.toString('utf8',position+46,position+46+nameLength);
    position+=46+nameLength+bytes.readUInt16LE(position+30)+bytes.readUInt16LE(position+32);
    if(!paths.includes(path))continue;
    if(bytes.readUInt32LE(local)!==0x04034b50||size>2000000)throw Error('持仓文件内容无效');
    const start=local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28);
    const raw=bytes.subarray(start,start+size);
    if(raw.length!==size||![0,8].includes(method))throw Error('持仓文件压缩格式无效');
    entries.set(path,(method===8?inflateRawSync(raw,{maxOutputLength:2000000}):raw).toString('utf8'));
  }
  if(entries.size!==paths.length)throw Error('持仓表格缺失');
  return paths.map(path=>entries.get(path));
}

function dateFromEnglish(text) {
  const stamp=Date.parse(text+' 12:00 UTC');
  return Number.isFinite(stamp)?new Date(stamp).toISOString().slice(0,10):null;
}

function parseStateStreetHoldings(bytes, fund) {
  const [strings,sheet]=xmlFromZip(bytes,['xl/sharedStrings.xml','xl/worksheets/sheet1.xml']);
  const texts=[...strings.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(match=>cleanText(match[1]));
  const date=dateFromEnglish(texts.find(text=>text.startsWith('As of '))?.slice(6));
  const rows=new Map();
  for(const row of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){
    const cells=new Map([...row[1].matchAll(/<c\b[^>]*\br="([A-Z]+)\d+"[^>]*>\s*<v>([^<]+)<\/v><\/c>/g)]
      .map(match=>[match[1],match[2]]));
    if(texts[cells.get('H')]!=='USD')continue;
    const symbol=texts[cells.get('B')]?.replace(/[ /-]/g,'.');
    const name=texts[cells.get('A')],weight=Number(cells.get('E'));
    if(validSymbol.test(symbol||'')&&name&&weight>0)rows.set(symbol,{symbol,name,weight});
  }
  const [min,max]=fund==='SPY'?[480,530]:[90,110];
  if(!date||!texts.includes(fund)||rows.size<min||rows.size>max)throw Error('成分清单不完整');
  return {date,rows:[...rows.values()]};
}

function parseNasdaqHoldingsPage(html) {
  const date=dateFromEnglish(html.match(/Updated<\/span>\s*([A-Za-z]{3}\s+\d{1,2},\s+\d{4})/i)?.[1]);
  const table=html.match(/<table\b[^>]*>([\s\S]*?)<\/table>/i)?.[1]??'';
  const rows=[];
  for(const line of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
    const cells=[...line[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(cell=>cleanText(cell[1].replace(/<!--[\s\S]*?-->/g,'')));
    const symbol=cells[1], weight=Number(cells[3]?.replace('%',''));
    if(validSymbol.test(symbol||'')&&cells[2]&&weight>0)rows.push({symbol,name:cells[2],weight});
  }
  if(!date||rows.length<20)throw Error('QQQ 权重缺失');
  return {date,rows,source:'Stock Analysis 公布的 QQQ 持仓',partial:rows.length<90};
}

function parseInvescoHoldings(raw) {
  const payload=JSON.parse(raw);
  const block=Array.isArray(payload)?payload[0]:(payload.data??payload);
  const list=Array.isArray(block)?block:block?.holdings??block?.holdingData;
  const stamped=block?.asOfDate??block?.holdingsDate??payload.asOfDate??list?.[0]?.asOfDate;
  const date=validDate.test(stamped||'')?stamped:dateFromEnglish(stamped);
  const rows=(list??[]).map(row=>({
    symbol:row.ticker??row.symbol??row.holdingTicker,name:row.name??row.securityName??row.holdingName,
    weight:Number(String(row.weight??row.weightPercentage??row.holdingWeight??'').replace('%','')),
  })).filter(row=>validSymbol.test(row.symbol||'')&&row.name&&row.weight>0);
  if(!date||rows.length<90||rows.reduce((sum,row)=>sum+row.weight,0)<90)throw Error('Invesco QQQ 权重不可用');
  return {date,rows,source:'Invesco QQQ',partial:false};
}

function regularQuotes(text, now) {
  const quotes=new Map(), latest=usTime.format(now);
  for(const match of text.matchAll(/v_us([A-Z]+(?:\.[A-Z])?)="([^"\r\n]*)"/g)){
    const fields=match[2].split('~'),price=Number(fields[3]),previous=Number(fields[4]),time=fields[30];
    if(!(price>0&&previous>0&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time||'')&&time<=latest))continue;
    quotes.set(match[1],{time,date:time.slice(0,10),change:(price/previous-1)*100});
  }
  return quotes;
}

function sameSession(symbols, quotes, dates) {
  const counts=new Map();
  for(const symbol of symbols){
    const date=quotes.get(symbol)?.date;
    if(date&&date>=dates.since&&date<=dates.until)counts.set(date,(counts.get(date)||0)+1);
  }
  const picked=[...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a)||b.localeCompare(a))[0];
  return symbols.map(symbol=>({symbol,...quotes.get(symbol)})).filter(quote=>quote.date===picked&&quote.date);
}

function summarizeBreadth(holdings, quotes, now) {
  const rows=sameSession(holdings.symbols,quotes,{since:holdings.date,until:usTime.format(now).slice(0,10)});
  if(rows.length<holdings.symbols.length*.75)return null;
  const up=rows.filter(row=>row.change>0).length,down=rows.filter(row=>row.change<0).length;
  const time=rows.map(row=>row.time).sort().at(-1);
  return {date:time.slice(0,10),time,holdingsDate:holdings.date,quoted:rows.length,total:holdings.symbols.length,
    up,down,flat:rows.length-up-down};
}

function summarizeContributions(holdings, quotes, now) {
  const bySymbol=new Map(holdings.rows.map(row=>[row.symbol,row]));
  const quotesOnDate=sameSession([...bySymbol.keys()],quotes,{since:holdings.date,until:usTime.format(now).slice(0,10)});
  const rows=quotesOnDate.map(quote=>{
    const {symbol,name,weight}=bySymbol.get(quote.symbol);
    return {symbol,name,weight,change:quote.change,contribution:weight*quote.change/100};
  }).sort((a,b)=>b.contribution-a.contribution||a.symbol.localeCompare(b.symbol));
  const coveredWeight=rows.reduce((sum,row)=>sum+row.weight,0);
  if(coveredWeight<40)return null;
  const time=quotesOnDate.map(row=>row.time).sort().at(-1);
  return {time,date:time.slice(0,10),holdingsDate:holdings.date,source:holdings.source,partial:holdings.partial,
    total:bySymbol.size,quoted:rows.length,coveredWeight,sum:rows.reduce((sum,row)=>sum+row.contribution,0),
    gainers:rows.filter(row=>row.contribution>0).slice(0,5),losers:rows.filter(row=>row.contribution<0).slice(-5).reverse()};
}

function alignHistory(cap, equal, labels, source) {
  const byDate=new Map(equal.map(row=>[row.date,row.value]));
  const history=cap.filter(row=>byDate.has(row.date)).slice(-61).map(row=>({date:row.date,cap:row.value,equal:byDate.get(row.date)}));
  if(history.length<2)return null;
  const current=history.at(-1),previous=history.at(-2);
  return {labels,source,history,daily:[(current.cap/previous.cap-1)*100,(current.equal/previous.equal-1)*100]};
}

async function trySource(loaders) {
  for(const load of loaders){
    try {const result=await load();if(result)return result;} catch (_) { /* Try another public feed. */ }
  }
  throw Error('数据源暂不可用');
}

async function loadComparison(request, now) {
  const closed=rows=>closedUsHistory(rows,now,16*60+5);
  const [indexCap,indexEqual]=await Promise.all(['^GSPC','^SPXEW'].map(code=>trySource(
    ['query1.finance.yahoo.com','query2.finance.yahoo.com'].map(host=>async()=>{
      const response=await request(`https://${host}/v8/finance/chart/${encodeURIComponent(code)}?range=4mo&interval=1d`,null,2500);
      return closed(parseIndexHistory(response,code,eastern));
    })).catch(()=>null)));
  if(indexCap?.length&&indexEqual?.length){
    const real=alignHistory(indexCap,indexEqual,['标普 500','标普 500 等权'],'Yahoo Finance 指数收盘');
    if(real)return real;
  }
  const [cap,equal]=await Promise.all(['usSPY.AM','usRSP.AM'].map(async code=>{
    const response=await request('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='+code+',day,,,70,qfq',null,5500);
    const item=JSON.parse(response).data?.[code],rows=item?.qfqday??item?.day;
    if(!Array.isArray(rows))throw Error('ETF 历史报价缺失');
    return closed(rows.filter(row=>validDate.test(row[0])&&Number(row[2])>0).map(row=>({date:row[0],value:Number(row[2])})));
  }));
  return alignHistory(cap,equal,['标普 500 ETF（SPY）','标普等权 ETF（RSP）'],'腾讯财经 ETF 收盘代理');
}

function createUsMarketDashboard(request, cached, now) {
  let lastSpy, lastNasdaq, lastComparison;
  const street=async fund=>parseStateStreetHoldings(await request(
    stateStreetHoldings+fund.toLowerCase()+'.xlsx','bytes',5000,350000),fund);
  const loadSpy=()=>cached('us-breadth-holdings',3600000,async()=>{
    const {date,rows}=await street('SPY');
    if(!lastSpy||date>=lastSpy.date)lastSpy={date,symbols:rows.map(row=>row.symbol)};
    return lastSpy;
  }).catch(()=>lastSpy);
  const loadNasdaq=()=>cached('us-nasdaq-holdings',1800000,async()=>{
    const result=await trySource([
      async()=>({...await street('QNDX'),source:'State Street QNDX 日度持仓',partial:false}),
      async()=>parseInvescoHoldings(await request(invescoHoldings,null,3500)),
      async()=>parseNasdaqHoldingsPage(await request(nasdaqHoldings,null,5500)),
    ]);
    if(!lastNasdaq||result.date>lastNasdaq.date||(result.date===lastNasdaq.date&&(!result.partial||lastNasdaq.partial)))lastNasdaq=result;
    return lastNasdaq;
  }).catch(()=>lastNasdaq);
  const market=async()=>{
    const comparisonTask=cached('us-breadth-indices',300000,async()=>{
      lastComparison=await loadComparison(request,now())??lastComparison;
      return lastComparison;
    }).catch(()=>lastComparison);
    const [spy,nasdaq]=await Promise.all([loadSpy(),loadNasdaq()]);
    const date=usTime.format(now()).slice(0,10);
    const fresh=holdings=>holdings&&holdings.date<=date&&Date.parse(date)-Date.parse(holdings.date)<=14*86400000;
    const symbols=[...new Set([...(fresh(spy)?spy.symbols:[]),...(fresh(nasdaq)?nasdaq.rows.map(row=>row.symbol):[])])];
    const tasks=[];
    for(let i=0;i<symbols.length;i+=85){
      const group=symbols.slice(i,i+85);
      tasks.push(cached('us-breadth-quotes:'+group.join(','),60000,async()=>{
        const quotes=regularQuotes(await request('https://qt.gtimg.cn/q='+group.map(code=>'us'+code).join(','),'gb18030',4500),now());
        if(!quotes.size)throw Error('个股行情暂缺');
        return quotes;
      }));
    }
    const data=await Promise.allSettled(tasks);
    const quotes=new Map(data.flatMap(item=>item.status==='fulfilled'?[...item.value]:[]));
    return {comparison:await comparisonTask,breadth:fresh(spy)?summarizeBreadth(spy,quotes,now()):null,
      contributions:fresh(nasdaq)?summarizeContributions(nasdaq,quotes,now()):null};
  };
  return {market,loadNasdaq};
}

module.exports={createUsMarketDashboard,parseStateStreetHoldings,parseNasdaqHoldingsPage,regularQuotes,summarizeBreadth,summarizeContributions,alignHistory};
