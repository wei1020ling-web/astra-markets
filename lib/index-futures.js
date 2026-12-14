'use strict';

const MINUTE = 60000;
const markets = [
  {id:'nasdaq100', name:'纳斯达克 100', zone:'America/New_York', sessions:[[570,960]],
    index:'^NDX', futures:'NQ=F', futuresLabel:'CME E-mini NQ', checkRegularPeriod:true},
  {id:'hangSengTech', name:'恒生科技', zone:'Asia/Hong_Kong', sessions:[[570,720],[780,960]],
    index:'800700', indexUrl:'https://www.futunn.com/stock/800700-HK', indexDelaySeconds:900, asianCash:true,
    futures:'HTIMAIN', futuresUrl:'https://www.futunn.com/futures/HTIMAIN-HK', futuresLabel:'港交所 HTI 主连'},
  {id:'chinaA50', name:'富时中国 A50', zone:'Asia/Shanghai', sessions:[[570,690],[780,900]],
    index:'XIN9.FGI', futures:'CNMAIN', futuresUrl:'https://www.futunn.com/futures/CNMAIN-SG', futuresLabel:'新交所 CN 主连', asianCash:true},
  {id:'nikkei225', name:'日经 225', zone:'Asia/Tokyo', sessions:[[540,690],[750,930]],
    index:'^N225', indexDelaySeconds:1800, futures:'NIY=F', futuresLabel:'CME 日元 NIY', checkRegularPeriod:true, asianCash:true},
  {id:'kospi200', name:'韩国大盘', zone:'Asia/Seoul', sessions:[[540,930]],
    index:'KOSPI', indexLabel:'KOSPI 综合指数', indexUrl:'https://m.stock.naver.com/api/index/KOSPI/basic', indexYahooFallback:'^KS11',
    futuresUrl:'https://krxviz.com/api/futures/k200', futuresLabel:'KRX KOSPI 200', asianCash:true},
];

const formatters = new Map();
function marketTime(timestamp, zone) {
  if (!formatters.has(zone)) formatters.set(zone,new Intl.DateTimeFormat('en-CA',{
    timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',weekday:'short',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23',
  }));
  const fields = Object.fromEntries(formatters.get(zone).formatToParts(timestamp).map(p=>[p.type,p.value]));
  return {day:fields.year+'-'+fields.month+'-'+fields.day,weekday:fields.weekday,minute:Number(fields.hour)*60+Number(fields.minute)};
}

function scheduledSession(market, now) {
  const local = marketTime(now,market.zone);
  if (local.weekday==='Sat'||local.weekday==='Sun') return null;
  return market.sessions.find(([from,to])=>from<=local.minute&&local.minute<to)||null;
}

function isCashSession(market, now, quote, session) {
  if (!session) return false;
  if (!quote) return true;
  const local = marketTime(now,market.zone);
  const priceDay = marketTime(quote.at,market.zone).day;
  const regular = quote.regular;
  if (market.checkRegularPeriod&&regular) {
    const sessionDay = marketTime(regular.start,market.zone).day;
    if (sessionDay===local.day&&now>=regular.end) return false;
    if (sessionDay>local.day&&priceDay<local.day) return false;
  }
  // Delayed feeds can still show yesterday's close during the first few minutes.
  const delayMinutes=(quote.delaySeconds??0)/60;
  if (priceDay<local.day&&local.minute-session[0]>=Math.max(25,delayMinutes+5)) return false;
  return !quote.holiday && (!quote.closed || local.minute-session[0]<Math.max(20,delayMinutes+5));
}

function numeric(value) {
  if (typeof value!=='number'&&typeof value!=='string') return null;
  const raw = String(value).trim().replace(/,/g,'');
  if (!/^[-+]?\d+(?:\.\d+)?%?$/.test(raw)) return null;
  const number = Number(raw.replace(/%$/,''));
  return Number.isFinite(number)?number:null;
}

function checkedQuote(quote, now) {
  if (!(quote.price>0&&quote.at>0&&quote.at<=now+2*MINUTE)) throw Error('行情价格或时间无效');
  return quote;
}

function parseYahoo(body, symbol, kind, now) {
  const meta=JSON.parse(body).chart?.result?.[0]?.meta;
  // Yahoo's yen-denominated Nikkei futures alias is tagged ALTSYMBOL.
  const isNikkeiFuture=symbol==='NIY=F'&&kind==='FUTURE'&&meta?.instrumentType==='ALTSYMBOL'&&meta.currency==='JPY';
  if (meta?.symbol!==symbol||meta.instrumentType!==kind&&!isNikkeiFuture) throw Error('行情代码不匹配');
  const period=meta.currentTradingPeriod?.regular;
  const price=numeric(meta.regularMarketPrice);
  const previous=numeric(meta.chartPreviousClose)??numeric(meta.previousClose);
  const delayMinutes=numeric(meta.exchangeDataDelayedBy);
  return checkedQuote({
    price,percent:numeric(meta.regularMarketChangePercent)??(price>0&&previous>0?(price/previous-1)*100:null),
    at:numeric(meta.regularMarketTime)*1000, source:'Yahoo Finance',
    delaySeconds:delayMinutes!==null&&delayMinutes>=0?delayMinutes*60:null,
    regular:period?.start>0&&period.end>period.start?{start:period.start*1000,end:period.end*1000}:null,
  },now);
}

function pageJson(body) {
  const token = /window\.__INITIAL_STATE__\s*=\s*(?=\{)/.exec(body);
  if (!token) throw Error('缺少行情页面数据');
  const start = token.index + token[0].length;
  let depth=0, insideString=false;
  for(let i=start;i<body.length;i++){
    const char=body[i];
    if(insideString){
      if(char==='\\') i++;
      else if(char==='"') insideString=false;
    }else if(char==='"') insideString=true;
    else if(char==='{') depth++;
    else if(char==='}'&&--depth===0) return JSON.parse(body.slice(start,i+1));
  }
  throw Error('行情页面数据不完整');
}

function parseFutu(body, symbol, kind, now) {
  const data=pageJson(body).stock_info;
  if(data?.stockCode!==symbol||Boolean(data.isFutures)!==(kind==='FUTURE')) throw Error('行情代码不匹配');
  const label = typeof data.market_status_text==='string'?data.market_status_text:'';
  return checkedQuote({
    price:numeric(data.price),percent:numeric(data.changeRatio),at:numeric(data.exchangeDataTimeMs)||numeric(data.time),
    source:'富途牛牛', delaySeconds:numeric(data.delaySeconds), closed:/收市|收盘|休市|已结束|未开盘/.test(label),
    holiday:/假日|节日|周末/.test(label),
  },now);
}

function parseNaverIndex(body, symbol, now) {
  const data=JSON.parse(body);
  if(data.itemCode!==symbol||data.stockEndType!=='index'||data.stockExchangeType?.zoneId!=='Asia/Seoul'){
    throw Error('行情代码不匹配');
  }
  const delayMinutes=numeric(data.delayTime);
  return checkedQuote({
    price:numeric(data.closePrice),percent:numeric(data.fluctuationsRatio),at:Date.parse(data.localTradedAt),
    source:'Naver 证券',delaySeconds:delayMinutes===null?null:delayMinutes*60,closed:data.marketStatus!=='OPEN',
  },now);
}

function koreaNightTime(base, time) {
  const day=/^(\d{4})(\d{2})(\d{2})$/.exec(base||'');
  const minute=/^(1[89]|2[0-9]|30)([0-5]\d)$/.exec(time||'');
  if(!day||!minute||time>'3000') return NaN;
  // The provider reports post-midnight trades as 24:00–30:00 on the session's start date.
  return Date.UTC(+day[1],+day[2]-1,+day[3],+minute[1]-9,+minute[2]);
}

function parseKoreaFutures(body, now) {
  const data=JSON.parse(body);
  if(data.name!=='코스피200 선물'||data.error) throw Error('行情代码不匹配');
  const night=data.night;
  const dayQuote={price:numeric(data.price),percent:numeric(data.pct),at:Date.parse(data.at),
    delaySeconds:1200,closed:data.status!=='OPEN',instrument:'KRX KOSPI 200 日盘'};
  const nightQuote={price:numeric(night?.price),percent:numeric(night?.pct),at:koreaNightTime(night?.base,night?.last_hm),
    delaySeconds:null,closed:night?.live!==true||night?.stale===true,instrument:'KRX KOSPI 200 夜盘'};
  const quotes=[dayQuote,nightQuote].filter(quote=>quote.price>0&&quote.at>0&&quote.at<=now+2*MINUTE);
  const latest=quotes.reduce((best,quote)=>!best||quote.at>best.at?quote:best,null);
  if(!latest) throw Error('行情价格或时间无效');
  return {...latest,source:'KRXVIZ'};
}

async function loadYahooQuote(request, symbol, kind, now) {
  const filename='/v8/finance/chart/'+encodeURIComponent(symbol)+'?range=1d&interval=5m';
  for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']){
    try{return parseYahoo(await request('https://'+host+filename,'utf-8',4500),symbol,kind,now);}
    catch(_){/* Try the second Yahoo endpoint. */}
  }
  throw Error('行情暂不可用');
}

async function loadInstrument(request, market, which, now) {
  const symbol=market[which];
  const page=market[which+'Url'];
  const kind=which==='index'?'INDEX':'FUTURE';
  let quote;
  if(which==='index'&&market.indexYahooFallback){
    try{quote=parseNaverIndex(await request(page,'utf-8',5000),symbol,now);}
    catch(_){quote=await loadYahooQuote(request,market.indexYahooFallback,kind,now);}
  }else if(page){
    const body=await request(page,'utf-8',5000);
    quote=market.id==='kospi200'?parseKoreaFutures(body,now):parseFutu(body,symbol,kind,now);
  }else{
    quote=await loadYahooQuote(request,symbol,kind,now);
  }
  return {...quote,delaySeconds:quote.delaySeconds??(which==='index'?market.indexDelaySeconds:null)??null};
}

async function marketQuote(request, market, now, cashOnly) {
  const session=scheduledSession(market,now);
  const load=which=>loadInstrument(request,market,which,now).catch(()=>null);
  let cash=session||cashOnly?await load('index'):null;
  let usingIndex=cashOnly||isCashSession(market,now,cash,session);
  let quote=usingIndex?cash:await load('futures');
  let cashFallback=false;
  if(!cashOnly&&!usingIndex&&!quote&&market.asianCash){
    cash=cash||(session?null:await load('index'));
    if(cash){quote=cash;usingIndex=true;cashFallback=true;}
  }
  const type=usingIndex?'index':'futures';
  const instrument=quote?.instrument||(usingIndex?(market.indexLabel||market.index):market.futuresLabel);
  const item={id:market.id,name:market.name,type,instrument};
  if(!quote) return {...item,error:usingIndex?'指数报价暂不可用':'期货报价暂不可用'};
  const age=now-quote.at;
  const stale=Boolean(quote.closed||cashFallback||(cashOnly&&!session)||age>Math.max(25*MINUTE,((quote.delaySeconds||0)+600)*1000));
  return {...item,price:quote.price,percent:quote.percent,at:quote.at,source:quote.source,
    delaySeconds:quote.delaySeconds,stale,...(cashFallback?{cashFallback:true}:{})};
}

async function getIndexFutures(request,now,cashOnly=false) {
  const selected=cashOnly?markets.filter(market=>market.asianCash):markets;
  return Promise.all(selected.map(market=>marketQuote(request,market,now,cashOnly)));
}

module.exports={markets,scheduledSession,isCashSession,parseYahoo,parseFutu,getIndexFutures};
