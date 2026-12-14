'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {marketDataDir}=require('./market-data');
const {schedule,requestSignal,isQuiescing}=require('./release-lifecycle');
const fundUsWeightHistory=(require('./market-data').loadMarketData('fund-us-weight-history.json'));
const holdingsReport=(require('./market-data').loadMarketData('fund-holdings-2026.json'));
const {createMarginBalanceLoader}=require('./margin-balance');
const {assembleMacro,parseIndexHistory,parseTencentIndex,parseIndexOhlcHistory,parseTencentOhlcIndex}=require('./macro');
const {makeForecast,shanghaiNow}=require('./market-forecast');
const {RELEASE_MINUTE,releaseTime,startMorningCollection}=require('./forecast-morning');
const {savePublishedForecast,readPublishedForecasts,completedSessions,latestResults}=require('./forecast-results');
const {FORWARD_CODE,FORWARD_SOURCE,loadPeSnapshots}=require('./forward-pe');
const {makeOptimizedForecast}=require('./forecast-optimizer');
const globalResearch=require('./forecast-global-research');
const {makeForecastLeader}=require('./forecast-leader');
const {supplementAsxClose,supplementClosedIndex}=require('./forecast-fresh-close');
const {makeAdaptiveForecast}=require('./forecast-adaptive-frozen');
const {makePremarketV2Forecast}=require('./forecast-premarket-v2');
const {loadStudy,rankSignals,RULES}=require('./forecast-selection');
const {createSelectionArchive,PRE_CUTOFF,OPEN_MINUTE,LAST_CAPTURE}=require('./forecast-selection-live');
const {createFundIncome}=require('./fund-income');
const {createHoldingsEstimate}=require('./fund-estimate');
const usThemes=require('./us-themes');
// These responses contain market data only. Account details and trading writes use their own routes.
const compressibleMarketData=new Set([
  'sim-chart','fund-comparison','nasdaq-history','fund-us-weight','holdings-estimate',
  'state-team','state-team-etfs','state-team-benchmark','state-team-futures','dividend-turnover-strategy',
  'aiko/archive','aiko/history','aiko/intraday','us-dashboard','us-valuation-ranges',
  'nasdaq-drawdown-study','presidential-cycle','nasdaq-rate-cycles','us-full-rate-cycles',
  'a-share-calendar','a-share-forecast','growth-dividend-ratio','index-valuations','us-themes','margin-balance',
  'nasdaq-quota','nasdaq-quota-history',
].map(name=>'/api/finance/'+name));
const {loadUsMacro,loadUsReleaseCalendar}=require('./us-macro');
const {createUsMarketDashboard}=require('./us-market-dashboard');
const {loadUsEvents}=require('./us-event-calendar');
const {createVixLoader}=require('./vix');
const {createAshareFearGreed}=require('./a-share-fear-greed');
const {createAshareCalendar}=require('./a-share-calendar');
const {createAshareMarket,listFilters:ashareListFilters}=require('./a-share-market');
const {createWatchSearch}=require('./watch-search');
const {createNasdaqQuotaLoader}=require('./nasdaq-quota');
const {createNasdaqQuotaYear}=require('./nasdaq-quota-year');
const {createNasdaqEtfPremium}=require('./nasdaq-etf-premium');
const stateTeam=require('./state-team');
const {createIndexFuturesPositions,products:positionProducts}=require('./index-futures-positions');
const {createF1}=require('./f1');
const stateTeamEtfs=(require('./market-data').loadMarketData('state-team-etfs.json'));
const {createStateTeamFlow,stateTeamStart}=require('./state-team-flow');
const {loadStateTeamIntraday}=require('./state-team-intraday');
const nasdaqDrawdownStudy=(require('./market-data').loadMarketData('nasdaq-drawdown-study.json'));
const nasdaqRateCycles=(require('./market-data').loadMarketData('nasdaq-rate-cycles.json'));
const usFullRateCycles=(require('./market-data').loadMarketData('us-full-rate-cycles.json'));
const presidentialCycle=(require('./market-data').loadMarketData('presidential-cycle.json'));
const nasdaqValuation=require('./nasdaq-valuation');
const {indices:usValuationIndices,parseValuationRange,summarizeValuationHistory,loadIndexCloses,loadRecentIndexCloses,
  buildValuationCharts,inUsCashHours,loadCashQuote,cashQuoteState,intradayValuation}=require('./us-valuation-range');
const chinextValuationSnapshot=(require('./market-data').loadMarketData('chinext-valuation-snapshot.json'));
const verifiedUsValuations=(require('./market-data').loadMarketData('us-valuation-range-snapshot.json'));
const {getIndexFutures}=require('./index-futures');
const {createAiko,archive:aikoArchive}=require('./aiko');
const {isHK}=require('./sim-hk');
const {isUS}=require('./sim-us');
const {ordinaryShare}=require('./sim-equities');
const {loadExtended,loadNight}=require('./sim-us-chart');
const {createSimChart}=require('./sim-chart');
const {stockCode:simSecurityCode}=require('./sim-trading');
const {createAikoNews}=require('./aiko-news');
const {loadCompetition}=require('./competition');
const competitionFinancials=(require('./market-data').loadMarketData('competition-financials.json'));
const {CHINEXT_PE_URL,parseChinextPe}=require('./chinext-pe');
const INDEX_CODES=['sh000001','sz399001','sz399006'];
function stockCode(value) {
  if(isUS(value))return value;
  const code=String(value||'').trim().toLowerCase();
  if(isHK(code)||/^(sh|sz|bj)\d{6}$/.test(code))return code;
  if(!/^\d{6}$/.test(code))return null;
  if(/^920|^[48]/.test(code))return 'bj'+code;
  return (/^[569]/.test(code)?'sh':'sz')+code;
}
function number(value){if(value===undefined||value===null||String(value).trim()==='')return null;const n=Number(value);return Number.isFinite(n)?n:null;}
function quoteTime(value){return /^\d{14}$/.test(value)?`${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6,8)} ${value.slice(8,10)}:${value.slice(10,12)}:${value.slice(12,14)}`:String(value||'');}
function parseQuotes(text,codes) {
  const found=new Map();
  for(const match of String(text).matchAll(/v_(?:r_)?((?:sh|sz|bj)\d{6}|hk\d{5}|us[A-Z]{1,5}(?:\.[A-Z])?)="([^"\r\n]*)"/g)) {
    const f=match[2].split('~');if(f.length<35||!f[1]||number(f[3])===null)continue;
    found.set(match[1],{code:match[1],...(isHK(match[1])||isUS(match[1])?{ordinary:ordinaryShare(match[1],f)}:{}),name:f[1],price:number(f[3]),previous:number(f[4]),open:number(f[5]),change:number(f[31]),percent:number(f[32]),high:number(f[33]),low:number(f[34]),time:quoteTime(f[30])+(isUS(match[1])?' 美东':''),source:'腾讯财经',sourceUrl:'https://gu.qq.com/'+match[1]});
  }
  return codes.map(code=>found.get(code)||{code,error:'没有找到该代码的行情'});
}
function parseFund(text,code,includeHistory=false) {
  const name=String(text).match(/var\s+fS_name\s*=\s*("(?:\\.|[^"\\])*")\s*;/);
  const savedCode=String(text).match(/var\s+fS_code\s*=\s*"(\d{6})"\s*;/);
  const trend=String(text).match(/var\s+Data_netWorthTrend\s*=\s*(\[[\s\S]*?\])\s*;/);
  if(!name||!trend||savedCode?.[1]!==code)throw new Error('没有找到该基金的净值数据');
  let points,title;try{points=JSON.parse(trend[1]);title=JSON.parse(name[1]);}catch(_){throw new Error('基金数据暂时不可用');}
  const valid=points.filter(p=>p&&number(p.x)!==null&&number(p.y)!==null&&Number(p.y)>0&&Number.isFinite(new Date(Number(p.x)).getTime())).sort((a,b)=>a.x-b.x),last=valid.at(-1),previous=valid.at(-2);
  if(!last)throw new Error('该基金尚无可用净值');
  const percent=number(last.equityReturn)??(previous?.y?((last.y-previous.y)/previous.y*100):null);
  const dateOf=x=>new Date(Number(x)+8*3600000).toISOString().slice(0,10);
  const accumulated=String(text).match(/var\s+Data_ACWorthTrend\s*=\s*(\[[\s\S]*?\])\s*;/);
  let accumulatedPoints=[];
  if(accumulated){try{const raw=JSON.parse(accumulated[1]);if(Array.isArray(raw))accumulatedPoints=raw.filter(p=>Array.isArray(p)&&number(p[0])!==null&&number(p[1])!==null&&Number(p[1])>0&&Number.isFinite(new Date(Number(p[0])+8*3600000).getTime())).map(p=>({date:dateOf(p[0]),cumulativeNav:Number(p[1])})).sort((a,b)=>a.date.localeCompare(b.date));}catch(_){}}
  const cumulativeLast=accumulatedPoints.at(-1),cumulativePrevious=accumulatedPoints.at(-2);
  const historyByDate=new Map(valid.map(p=>{const date=dateOf(p.x);return [date,{date,nav:Number(p.y),cumulativeNav:null,dailyReturn:number(p.equityReturn)}]}));
  for(const point of accumulatedPoints)historyByDate.set(point.date,{...(historyByDate.get(point.date)||{nav:null}),...point});
  return {code,name:title,nav:number(last.y),percent,date:dateOf(last.x),cumulativeNav:cumulativeLast?.cumulativeNav??null,cumulativeDate:cumulativeLast?.date??null,cumulativePercent:cumulativePrevious?(cumulativeLast.cumulativeNav/cumulativePrevious.cumulativeNav-1)*100:null,source:'天天基金',sourceUrl:'https://fund.eastmoney.com/'+code+'.html',...(includeHistory?{history:[...historyByDate.values()].sort((a,b)=>a.date.localeCompare(b.date))}:{})};
}
function validNavDate(value){return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;}
function parseTencentFunds(text,codes){
 const byCode=new Map();
 for(const m of String(text).matchAll(/v_jj(\d{6})="([^"\r\n]*)"/g)){
  const f=m[2].split('~'),nav=number(f[5]),cumulativeNav=number(f[6]),date=f[8];
  if(f[0]!==m[1]||!codes.includes(m[1])||!validNavDate(date)||nav===null||nav<=0)continue;
  byCode.set(m[1],{date,nav,cumulativeNav:cumulativeNav!==null&&cumulativeNav>0?cumulativeNav:null,dailyReturn:number(f[7]),source:'腾讯基金'});
 }
 return byCode;
}
function parseFullgoalNav(text){
 const rows=[];
 for(const m of String(text).matchAll(/<tr[^>]*>\s*<td[^>]*>\s*(\d{4}-\d{2}-\d{2})\s*<\/td>\s*<td[^>]*>\s*([0-9.]+)\s*<\/td>\s*<td[^>]*>\s*([0-9.]+)\s*<\/td>/gi)){
  const nav=number(m[2]),cumulativeNav=number(m[3]);if(validNavDate(m[1])&&nav>0&&cumulativeNav>0)rows.push({date:m[1],nav,cumulativeNav,source:'汇添富基金官网'});
 }
 if(!rows.length)throw new Error('基金公司净值数据不可用');return rows;
}
function parseSinaNav(text,code,asOf){
 const input=String(text),identity=input.match(/fund_app\.code\s*=\s*['"](\d{6})['"]/);if(identity?.[1]!==code)throw new Error('新浪基金代码不匹配');
 const rows=[];for(const m of input.matchAll(/<tr\b[^>]*>\s*<td\b[^>]*>\s*(\d{4})\/(\d{2})\/(\d{2})\s*<\/td>\s*<td\b[^>]*>\s*([\d.]+)\s*<\/td>\s*<td\b[^>]*>\s*([\d.]+)\s*<\/td>\s*<td\b[^>]*>\s*([+-]?[\d.]+)%\s*<\/td>/gi)){
  const date=`${m[1]}-${m[2]}-${m[3]}`,nav=number(m[4]),cumulativeNav=number(m[5]),dailyReturn=number(m[6]);if(validNavDate(date)&&date<=asOf&&nav>0&&cumulativeNav>0&&dailyReturn!==null)rows.push({date,nav,cumulativeNav,dailyReturn,source:'新浪基金'});
 }
 if(!rows.length)throw new Error('新浪基金净值暂不可用');return rows;
}
function parseRecentFundNav(text,asOf){
 const payload=JSON.parse(text),list=payload.Data?.LSJZList;
 if(payload.ErrCode!==0||!Array.isArray(list))throw Error('天天基金近期净值不可用');
 return list.map(row=>({
  date:row.FSRQ,nav:number(row.DWJZ),cumulativeNav:number(row.LJJZ),dailyReturn:number(row.JZZZL),source:'天天基金近期净值'
 })).filter(p=>validNavDate(p.date)&&p.date<=asOf&&p.nav>0&&p.cumulativeNav>0);
}
const VALUATION_INDICES=[{code:'399006',name:'创业板指',market:'SZSE',launch:'2010-06-01'},{code:'399667',name:'创业成长',market:'SZSE',launch:'2013-01-07'},{code:'000690',name:'科创成长',market:'SSE',launch:'2022-11-04'}];
const chinextValuationIndex={...VALUATION_INDICES[0],daily:true,includeAll:true,url:'https://www.etf.run/index/SZSE/399006'};
function parseIndexValuationRows(text,config){
 const match=String(text).match(/compressedIndexDaily\\":(\{[\s\S]*?\})/);
 if(!match)throw new Error('估值历史暂不可用');
 let data;try{data=JSON.parse(match[1].replace(/\\"/g,'"'));}catch(_){throw new Error('估值历史格式异常');}
 const fields=data.fieldNames||[],dateIdx=fields.indexOf('date'),closeIdx=fields.indexOf('close'),peIdx=fields.indexOf('equalWeightedPeTtm');
 if(dateIdx<0||closeIdx<0||peIdx<0||!Array.isArray(data.values))throw new Error('缺少估值字段');
 const rows=data.values.map(r=>({date:r[dateIdx],close:number(r[closeIdx]),pe:number(r[peIdx])})).filter(r=>validNavDate(r.date)&&r.date>=config.launch&&r.close!==null&&r.close>0).sort((a,b)=>a.date.localeCompare(b.date));
 if(!rows.length)throw new Error('暂无指数历史');
 return rows;
}
function summarizeIndexValuation(rows,config){
 const available=rows.filter(r=>r.pe!==null&&r.pe>0),latest=rows.at(-1);if(!available.length||!Number.isFinite(latest.pe)||latest.pe<=0)throw new Error('最新市盈率暂不可用');
 const min=available.reduce((a,b)=>a.pe<=b.pe?a:b),rank=available.filter(r=>r.pe<=latest.pe).length/available.length*100;
 return {code:config.code,name:config.name,date:latest.date,close:latest.close,pe:latest.pe,percentile:rank,minPe:min.pe,minPeDate:min.date,firstPeDate:available[0].date,launch:config.launch,declineToMin:Math.max(0,(1-min.pe/latest.pe)*100),history:rows.map(r=>({date:r.date,close:r.close})),source:'ETF.run',sourceUrl:'https://www.etf.run/index/'+config.market+'/'+config.code};
}
function parseIndexValuation(text,config){
 return summarizeIndexValuation(parseIndexValuationRows(text,config),config);
}
function buildChinextValuation(rows,through){
  const history=rows.filter(row=>row.date<=through);
  const valuation=summarizeValuationHistory(history.filter(row=>row.pe>0),chinextValuationIndex);
  const closes=history.map(row=>({date:row.date,price:row.close}));
  return {...buildValuationCharts(valuation,closes,{nativeDaily:true}),metric:'等权 PE-TTM'};
}
const verifiedChinextValuation=chinextValuationSnapshot.length?buildChinextValuation(chinextValuationSnapshot.map(([date,close,pe])=>({date,close,pe})),
  chinextValuationSnapshot.at(-1)[0]):null;
// 按南方基金实际净值日期对齐 QDII 的前一净值日，保留每条原始日期。
function alignDailyNav(funds){
 const southern=funds.find(f=>f.code==='008163'),days=[...new Set((southern?.history||[]).map(p=>p.date))].sort(),rows=new Map();
 function row(key,date,kind,sortDate){if(!rows.has(key))rows.set(key,{date,kind,sortDate,records:{}});return rows.get(key);}
 for(const p of southern?.history||[])row('aligned:'+p.date,p.date,'aligned',p.date).records['008163']=p;
 for(const fund of funds){if(fund.code==='008163')continue;
  for(const p of [...(fund.history||[])].sort((a,b)=>b.date.localeCompare(a.date))){
   const next=days.find(date=>date>p.date),target=next?row('aligned:'+next,next,'aligned',next):row('pending:'+p.date,p.date,'pending',p.date);
   if(target.records[fund.code])row('extra:'+next+':'+p.date,next,'extra',next).records[fund.code]=p;else target.records[fund.code]=p;
  }
 }
 return [...rows.values()].sort((a,b)=>b.sortDate.localeCompare(a.sortDate)||(a.kind==='pending'?-1:b.kind==='pending'?1:a.kind==='aligned'?-1:1)).slice(0,10);
}
// 仅在重叠收盘点位一致时，补入腾讯比原来源更新的上证日期。
function mergeRecentIndex(primary,secondary){
 if(!Array.isArray(primary)||!primary.length||!Array.isArray(secondary)||!secondary.length)return {history:primary,usedSecondary:false};
 const source=new Map(primary.map(x=>[x.date,x.value])),overlap=secondary.filter(x=>source.has(x.date)).at(-1);
 if(!overlap||!Number.isFinite(overlap.value)||Math.abs(overlap.value/source.get(overlap.date)-1)>0.002)return {history:primary,usedSecondary:false};
 const last=primary.at(-1).date,extra=secondary.filter(x=>x.date>last);
 return {history:extra.length?[...primary,...extra]:primary,usedSecondary:extra.length>0};
}
function createFinanceRoutes({json,fetcher=fetch,now=()=>Date.now(),dataDir,etfFlowToken=process.env.TUSHARE_ETF_FLOW_TOKEN?.trim()}) {
  const cache=new Map(),pending=new Map();
  const MAX_CACHE_ENTRIES=200;
  function sweepCache(){
    const current=now();
    for(const [key,item] of cache){
      if(item.until<=current)cache.delete(key);
    }
  }
  setInterval(sweepCache,120_000).unref();
  function limiter(limit){
    let active=0;
    const waiting=[];
    return async action=>{
      if(active<limit)active++;
      else{
        if(waiting.length>=40)throw new Error('查询较多，请稍后重试');
        await new Promise(resolve=>waiting.push(resolve));
      }
      try{return await action();}
      finally{
        const next=waiting.shift();
        if(next)next();
        else active--;
      }
    };
  }
  const limited=limiter(4),indexQuotes=limiter(5),simQuotes=limiter(6),simCharts=limiter(2);
  const orderMarks=limiter(6),orderBooks=limiter(6),pendingExecution=new Map();
  async function request(url,encoding,timeout=12000,maxBytes=3000000,run=limited) {
    let referer='https://fund.eastmoney.com/';
    const nasdaqApi=url.startsWith('https://api.nasdaq.com/');
    if(nasdaqApi)referer='https://www.nasdaq.com/';
    if(url.startsWith('https://hq.sinajs.cn/'))referer='https://finance.sina.com.cn/';
    if(url.startsWith('https://money.finance.sina.com.cn/')||url.startsWith('https://vip.stock.finance.sina.com.cn/'))referer='https://finance.sina.com.cn/';
    if(url.startsWith('https://datacenter-web.eastmoney.com/'))referer='https://data.eastmoney.com/';
    if(url.startsWith('https://query.sse.com.cn/'))referer='https://www.sse.com.cn/';
    if(url.startsWith('https://push2his.eastmoney.com/'))referer='https://quote.eastmoney.com/';
    if(/^https?:\/\/push2(?:ex|delay)\.eastmoney\.com\//.test(url))referer='https://quote.eastmoney.com/';
    if(url.startsWith('https://quotes.sina.cn/'))referer='https://finance.sina.com.cn/';
    if(url.startsWith('https://fund.szse.cn/'))referer='https://fund.szse.cn/';
    if(url.startsWith('https://www.szse.cn/'))referer='https://www.szse.cn/market/fund/volume/etf/index.html';
    if(url.startsWith('https://www.futunn.com/'))referer='https://www.futunn.com/';
    if(url===CHINEXT_PE_URL)referer='https://baifenwei.com/';
    return run(async()=>{
      if(isQuiescing())throw new Error('服务正在切换');
      const headers={'User-Agent':nasdaqApi?
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36':
        'Mozilla/5.0','Referer':referer};
      if(nasdaqApi)headers.Accept='application/json,text/html,*/*';
      const response=await fetcher(url,{signal:requestSignal(timeout),headers});
      if(!response.ok)throw new Error('行情暂时不可用');
      const bytes=await response.arrayBuffer();
      if(bytes.byteLength>maxBytes)throw new Error('行情数据过大');
      return encoding==='bytes'?Buffer.from(bytes):new TextDecoder(encoding||'utf-8').decode(bytes);
    });
  }
  async function cached(key,ttl,load){
    const current=now(),item=cache.get(key);
    if(item&&item.until>current){
      cache.delete(key);
      cache.set(key,item);
      return item.value;
    }
    if(item)cache.delete(key);
    if(pending.has(key))return pending.get(key);
    const task=load().then(value=>{
      if(cache.has(key))cache.delete(key);
      else if(cache.size>=MAX_CACHE_ENTRIES){
        sweepCache();
        while(cache.size>=MAX_CACHE_ENTRIES)cache.delete(cache.keys().next().value);
      }
      cache.set(key,{value,until:now()+ttl});
      return value;
    }).finally(()=>pending.delete(key));
    pending.set(key,task);
    return task;
  }
  function executionQuote(url,queue){
    let task=pendingExecution.get(url);
    if(!task){
      task=request(url,'gb18030',3500,3000000,queue).finally(()=>pendingExecution.delete(url));
      pendingExecution.set(url,task);
    }
    return task;
  }
  const searchWatch=createWatchSearch((url,encoding,timeout)=>request(url,encoding,timeout,3000000,simQuotes),cached);
  const incomeRequests=limiter(6);
  const incomeReport={...holdingsReport,funds:holdingsReport.funds.filter(fund=>['001668','016701'].includes(fund.code))};
  const loadFundIncome=createFundIncome({report:incomeReport,
    request:(url,encoding,timeout)=>request(url,encoding,timeout,3000000,incomeRequests),fetcher,cached,now});
  const estimateRequests=limiter(8);
  const loadHoldingsEstimate=createHoldingsEstimate({report:holdingsReport,
    request:(url,encoding,timeout)=>request(url,encoding,timeout,3000000,estimateRequests),cached,now});
  const loadVix=createVixLoader(request,cached,now);
  const usMarketRequests=limiter(4),usCalendarRequests=limiter(2);
  const requestUsMarket=(url,encoding,timeout)=>request(url,encoding,timeout,3000000,usMarketRequests);
  const requestUsCalendar=(url,encoding,timeout)=>request(url,encoding,timeout,3000000,usCalendarRequests);
  const usDashboard=createUsMarketDashboard(requestUsMarket,cached,now);
  const loadUsDashboardMarket=()=>cached('us-dashboard-market',60000,usDashboard.market);
  const loadUsDashboardEvents=()=>cached('us-dashboard-events',300000,()=>
    loadUsEvents({request:requestUsCalendar,cached,now:now(),loadNasdaq:usDashboard.loadNasdaq}));
  const loadAshareFearGreed=createAshareFearGreed(request,cached,latestClosedIndexDate);
  const ashareMarketRequests=limiter(4);
  const loadAshareMarket=createAshareMarket({cached,now,
    request:(url,encoding,timeout,maxBytes)=>request(url,encoding,timeout,maxBytes,ashareMarketRequests)});
  const nasdaqQuota=createNasdaqQuotaLoader(request,cached,now,dataDir);
  const loadNasdaqQuotaYear=createNasdaqQuotaYear(nasdaqQuota.refresh,dataDir,now);
  const loadNasdaqEtfPremium=createNasdaqEtfPremium(request,cached,now,dataDir);
  const loadValuationPage=url=>cached('us-valuation-page:'+url,300000,()=>request(url,'utf-8',5000));
  const lastUsValuationBases=new Map(verifiedUsValuations.map(item=>[item.valuation.code,item]));
  const lastUsValuationCloses=new Map();
  const loadUsValuationBase=index=>cached('us-valuation-base:'+index.code,600000,async()=>{
    const previous=lastUsValuationBases.get(index.code);
    try{
      const valuation=parseValuationRange(await request(index.url,'utf-8',10000,8000000),index,now());
      if(valuation.asOf<previous.valuation.asOf)return previous;
      const closes=previous.closes.some(row=>row.date===valuation.asOf)?previous.closes:
        await loadIndexCloses(request,index,valuation.asOf,now());
      const next={valuation,closes};
      lastUsValuationBases.set(index.code,next);
      return next;
    }catch(_){return previous;}
  });
  const loadUsValuation=index=>cached('us-valuation-range:'+index.code,120000,async()=>{
    const [base,recent]=await Promise.all([
      loadUsValuationBase(index),
      loadRecentIndexCloses(request,index,now()).catch(()=>null),
    ]);
    const previous=lastUsValuationCloses.get(index.code)??[];
    const retained=recent?.length&&(!previous.length||recent.at(-1).date>=previous.at(-1).date)?recent:previous;
    lastUsValuationCloses.set(index.code,retained);
    const data=new Map([...base.closes,...retained].map(row=>[row.date,row]));
    const closes=[...data.values()].sort((a,b)=>a.date.localeCompare(b.date));
    const result=buildValuationCharts(base.valuation,closes,{extendToClose:true});
    return recent?result:{...result,stale:true};
  });
  async function loadUsValuationIntraday(){
    if(!inUsCashHours(now()))return {session:'closed',indices:[]};
    const quotes=await Promise.all(usValuationIndices.map(index=>cached('us-valuation-cash:'+index.code,12000,
      ()=>loadCashQuote(request,index,now()))));
    const states=quotes.map(quote=>cashQuoteState(quote,now()));
    const results=await Promise.all(usValuationIndices.map(async(index,i)=>{
      if(states[i]!=='live')return null;
      try{return intradayValuation(await loadUsValuation(index),quotes[i],now());}catch(_){return null;}
    }));
    const indices=results.filter(Boolean);
    const session=indices.length?'open':!inUsCashHours(now())||states.every(state=>state==='closed')?'closed':'waiting';
    return {session,indices};
  }
  let lastNasdaqPe=nasdaqValuation.verifiedClose;
  const loadNasdaqPe=()=>cached('ndx-pe-close',300000,async()=>{
    try{
      const html=await loadValuationPage(nasdaqValuation.valuationUrl);
      const next=nasdaqValuation.parsePublishedPe(html,now());
      if(next.asOf>=lastNasdaqPe.asOf)lastNasdaqPe=next;
    }catch(_){/* Keep the last dated close when the source cannot be reached. */}
    return lastNasdaqPe;
  });
  const fundRequests=limiter(6);
  const requestFund=(url,encoding,timeout=6000)=>request(url,encoding,timeout,3000000,fundRequests);
  const loadFund=code=>cached('fund:'+code,60000,async()=>{
    const history=await requestFund('https://fund.eastmoney.com/pingzhongdata/'+code+'.js',null,9000);
    return {...parseFund(history,code,true),fetchedAt:now()};
  });
  const loadStateTeamFlow=createStateTeamFlow({request,loadFund,now,dataDir});
  const chinaDate=()=>new Date(now()+8*3600000).toISOString().slice(0,10);
  const loadSinaNav=code=>cached('daily:sina:'+code,60000,async()=>
    parseSinaNav(await requestFund('https://stock.finance.sina.com.cn/fundInfo/view/FundInfo_LSJZ.php?symbol='+code,'gb18030',5000),code,chinaDate()));
  const loadTencentNav=()=>cached('daily:tencent',60000,async()=>{
    const codes=dailyNavCodes;
    return parseTencentFunds(await requestFund('https://qt.gtimg.cn/q='+codes.map(code=>'jj'+code).join(','),'gb18030',5000),codes);
  });
  const loadRecentNav=code=>cached('daily:recent:'+code,60000,async()=>parseRecentFundNav(
    await requestFund('https://api.fund.eastmoney.com/f10/lsjz?fundCode='+code+'&pageIndex=1&pageSize=20',null,5000),chinaDate()));
  const dailyNavCodes=['001668','016701','008163','519981'];
  const lastPublishedNav=new Map();
  const loadManagerNav=()=>cached('daily:manager:001668',60000,async()=>parseFullgoalNav(await requestFund(
    'https://www.99fund.com/cgi-bin/fundproduct/FundProductAction?function=AjaxFundTotalNav&fundid=001668','gb18030',5000)));
  function mergeDailyRecord(byDate,point,through){
    if(!validNavDate(point.date)||point.date>through||!(point.nav>0))return;
    const previous=byDate.get(point.date);
    if(previous?.cumulativeNav>0&&!(point.cumulativeNav>0))return;
    byDate.set(point.date,point);
  }
  function recentDailyRecords(byDate){
    return [...byDate.values()].sort((a,b)=>a.date.localeCompare(b.date)).slice(-16);
  }
  function loadDailyPublished(){
    return cached('daily:published',60000,async()=>{
      const through=chinaDate();
      const [tencentResult,managerResult,...results]=await Promise.allSettled([
        loadTencentNav(),loadManagerNav(),
        ...dailyNavCodes.flatMap(code=>[loadSinaNav(code),loadRecentNav(code)])
      ]);
      const value=(result,defaultValue=[])=>result.status==='fulfilled'?result.value:defaultValue;
      const tencent=value(tencentResult,new Map()),manager=value(managerResult);
      const unavailable=[];
      if(tencent.size<dailyNavCodes.length)unavailable.push('腾讯基金');
      if(managerResult.status==='rejected')unavailable.push('汇添富官网');
      for(const [i,code] of dailyNavCodes.entries()){
        const byDate=new Map((lastPublishedNav.get(code)??[]).map(point=>[point.date,point]));
        const quote=tencent.get(code);
        const [sina,east]=results.slice(i*2,i*2+2);
        for(const point of [...(quote?[quote]:[]),...value(sina),...value(east),...(code==='001668'?manager:[])]){
          mergeDailyRecord(byDate,point,through);
        }
        if(sina.status==='rejected'&&!unavailable.includes('新浪基金部分数据'))unavailable.push('新浪基金部分数据');
        lastPublishedNav.set(code,recentDailyRecords(byDate));
      }
      return {manager,unavailable};
    });
  }
  async function loadDailyNav(){
    const through=chinaDate();
    const [published,results]=await Promise.all([
      loadDailyPublished(),
      Promise.allSettled(dailyNavCodes.map(loadFund)),
    ]);
    return dailyNavResponse(through,published,results);
  }
  async function loadQuickDailyNav(){
    const through=chinaDate();
    const quotes=await loadTencentNav().catch(()=>new Map());
    return dailyNavResponse(through,{manager:[],unavailable:[]},[],quotes);
  }
  function dailyNavResponse(through,published,results,quickQuotes){
    const funds=dailyNavCodes.map((code,i)=>{
      const eastern=results[i]?.status==='fulfilled'?results[i].value:null;
      const byDate=new Map((lastPublishedNav.get(code)??[]).map(point=>[point.date,point]));
      for(const p of eastern?.history??[])mergeDailyRecord(byDate,{...p,source:p.source||'天天基金'},through);
      if(code==='001668')for(const p of published.manager)mergeDailyRecord(byDate,p,through);
      const fast=quickQuotes?.get(code);
      if(fast&&!byDate.get(fast.date)?.cumulativeNav)mergeDailyRecord(byDate,fast,through);
      const recent=recentDailyRecords(byDate);
      if(!quickQuotes)lastPublishedNav.set(code,recent);
      const history=recent.map((point,j)=>{
        const previous=recent[j-1];
        let dailyReturn=Number.isFinite(point.dailyReturn)?point.dailyReturn:null;
        if(dailyReturn===null&&previous?.cumulativeNav>0&&previous.nav>0&&point.cumulativeNav>0){
          const dividend=(point.cumulativeNav-point.nav)-(previous.cumulativeNav-previous.nav);
          if(dividend>=-.000001)dailyReturn=((point.nav+Math.max(0,dividend))/previous.nav-1)*100;
        }
        return {...point,dailyReturn};
      }).slice(-15),latest=history.findLast(point=>point.cumulativeNav>0)??history.at(-1);
      if(!latest)return {code,error:'暂时无法获取净值'};
      return {code,name:eastern?.name||code,nav:latest.nav,date:latest.date,cumulativeNav:latest.cumulativeNav??null,
        cumulativeDate:latest.cumulativeNav>0?latest.date:null,dailyReturn:latest.dailyReturn,source:latest.source,
        sourceUrl:'https://fund.eastmoney.com/'+code+'.html',history};
    });
    const unavailable=published.unavailable.slice();
    if(results.some(result=>result.status==='rejected'))unavailable.push('天天基金部分数据');
    const complete=funds.map(fund=>({...fund,history:fund.history?.filter(point=>point.cumulativeNav>0)}));
    return {funds,alignedRows:alignDailyNav(complete),sources:['天天基金','腾讯基金','汇添富基金官网','新浪基金'],unavailable,fetchedAt:now()};
  }
  if(dataDir){
    const refreshDailyPublished=()=>{
      const {weekday,minutes}=shanghaiNow(now());
      if(weekday==='Sat'||weekday==='Sun')return;
      if(minutes>=15*60||(minutes>=8*60&&minutes<12*60))return loadDailyPublished().catch(()=>{});
    };
    schedule(refreshDailyPublished,120000);
  }
  const loadIndexValuation=config=>cached('valuation-rows:'+config.code,600000,async()=>{
    const body=await request('https://www.etf.run/index/'+config.market+'/'+config.code);
    return parseIndexValuationRows(body,config);
  });
  function latestClosedIndexDate(){
    const time=shanghaiNow(now());
    if(time.minutes>=905)return time.date;
    return new Date(Date.parse(time.date+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  }
  function loadStateTeamCostClose(symbol,date){
    return cached('state-team-cost-close:'+symbol+':'+date,300000,async()=>{
      if(date>latestClosedIndexDate())return null;
      try{
        const history=parseTencentIndex(await request(
          `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,60,qfq`,null,4500),symbol);
        const close=history.find(row=>row.date===date);
        if(close)return {value:close.value,source:'腾讯财经'};
      }catch(_){/* Use the verified historical snapshot for the same date. */}
      const code=symbol.slice(2),day=date.replaceAll('-','');
      try{
        const query=new URLSearchParams({secid:(symbol.startsWith('sh')?'1.':'0.')+code,
          fields1:'f1,f2',fields2:'f51,f52,f53',klt:'101',fqt:'0',beg:day,end:day,lmt:'1'});
        const {data}=JSON.parse(await request('https://push2his.eastmoney.com/api/qt/stock/kline/get?'+query,null,4500));
        const [closeDate,,price]=data?.klines?.[0]?.split(',')??[];
        const value=Number(price);
        if(data?.code===code&&closeDate===date&&value>0)return {value,source:'东方财富'};
      }catch(_){/* Skip the point conversion if neither source returns the same session. */}
      const historical=symbol==='sz399006'&&chinextValuationSnapshot.find(([day])=>day===date);
      return historical?{value:historical[1],source:'ETF.run'}:null;
    });
  }
  let lastChinextValuation=verifiedChinextValuation;
  const loadChinextValuation=()=>cached('chinext-valuation-ranges',600000,async()=>{
    try{
      const next=buildChinextValuation(await loadIndexValuation(chinextValuationIndex),latestClosedIndexDate());
      if(lastChinextValuation&&next.asOf<lastChinextValuation.asOf)return {...lastChinextValuation,stale:true};
      lastChinextValuation=next;
      return next;
    }catch(error){
      if(lastChinextValuation)return {...lastChinextValuation,stale:true};
      throw error;
    }
  });
  const loadAlternativePe=(metric,rows,through)=>cached(metric+'-pe:'+through,600000,()=>
    loadPeSnapshots({metric,dataDir,request:url=>cached('guchacha-pe-page',600000,()=>request(url,null,8000)),rows,through}));
  const sseMarket={key:'sse',code:'000001.SS',tz:'Asia/Shanghai'};
  const cnyMarket={key:'cny',code:'CNY=X',tz:'Europe/London'};
  const tencentSse=(key='forecast-sse-tencent')=>cached(key,300000,async()=>{
    const body=await request('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000001,day,,,1000,qfq',null,5000);
    return parseTencentIndex(body);
  });
  const tencentSseOhlc=(key='forecast-sse-tencent-ohlc')=>cached(key,300000,async()=>{
    const body=await request('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000001,day,,,1000,qfq',null,5000);
    return parseTencentOhlcIndex(body);
  });
  let lastStateTeamBenchmark=null;
  function loadStateTeamBenchmark(){
    const market=shanghaiNow(now()),closed=market.minutes>=15*60;
    return cached('state-team-benchmark:'+market.date+':'+closed,300000,async()=>{
      const providers=[
        ['腾讯财经',async()=>parseTencentIndex(await request(
          'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000300,day,,,1000,qfq',null,5000),'sh000300')],
        ['东方财富',async()=>{
          const query=new URLSearchParams({
            secid:'1.000300',fields1:'f1,f2',fields2:'f51,f52,f53',klt:'101',fqt:'0',
            beg:stateTeamStart.replaceAll('-',''),end:market.date.replaceAll('-',''),lmt:'10000'
          });
          const {data}=JSON.parse(await request('https://push2his.eastmoney.com/api/qt/stock/kline/get?'+query,null,5000));
          if(data?.code!=='000300'||!Array.isArray(data.klines))throw new Error('沪深 300 历史行情暂不可用');
          return data.klines.map(row=>{
            const [date,,close]=row.split(',');
            return {date,value:Number(close)};
          }).sort((a,b)=>a.date.localeCompare(b.date));
        }]
      ];
      for(const [source,read] of providers)try{
        const history=(await read()).filter(({date,value})=>validNavDate(date)&&date>=stateTeamStart&&
          (closed?date<=market.date:date<market.date)&&Number.isFinite(value)&&value>0);
        if(history.length<2||history[0].date!==stateTeamStart||
          (lastStateTeamBenchmark&&history.at(-1).date<lastStateTeamBenchmark.history.at(-1).date))continue;
        lastStateTeamBenchmark={code:'000300',name:'沪深 300',history,source};
        return lastStateTeamBenchmark;
      }catch(_){/* Try the next close source. */}
      if(lastStateTeamBenchmark)return {...lastStateTeamBenchmark,stale:true};
      throw new Error('沪深 300 历史行情暂不可用');
    });
  }
  const loadAshareCalendar=createAshareCalendar({
    request,cached,shanghaiNow,now,latestClosedIndexDate,tencentSse,mergeRecentIndex,
  });
  function loadSeries(item,range='10y'){
    const key='forecast-series-'+range+(item.ohlc?':ohlc':'')+':'+item.code;
    return cached(key,300000,async()=>{
      for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com'])try{
        const body=await request('https://'+host+'/v8/finance/chart/'+encodeURIComponent(item.code)+'?range='+range+'&interval=1d',null,5000);
        return item.ohlc?parseIndexOhlcHistory(body,item.code,item.tz):parseIndexHistory(body,item.code,item.tz);
      }catch(_){}
      throw new Error(item.key+' 历史行情暂不可用');
    });
  }
  async function loadForecastResults(){
    const markets=[sseMarket,cnyMarket,...globalResearch.MARKETS.filter(m=>['sox','brazil','dax','india'].includes(m.key))];
    const data=await Promise.allSettled([...markets.map(m=>loadSeries(m,'3mo')),tencentSse()]);
    const histories=Object.fromEntries(markets.map((m,i)=>[m.key,data[i].status==='fulfilled'?data[i].value:null]));
    const secondary=data.at(-1).status==='fulfilled'?data.at(-1).value:null;
    const sse=histories.sse?mergeRecentIndex(histories.sse,secondary).history:secondary;
    if(!sse?.length)throw new Error('上证指数历史行情暂不可用');
    const time=now(),sessions=completedSessions(sse,time);
    const published=await readPublishedForecasts(dataDir,sessions.map(row=>row.date));
    histories.sse=sse.slice(-50);
    const replay=makeAdaptiveForecast(histories,time).recentReplay||[];
    return {results:latestResults(sessions,published,replay)};
  }
  const {SSE_2026, exchangeCalendar, tradingDay} = require('./finance-predictions');
  const calendars = new Map([['2026', SSE_2026]]);
  async function forecastCalendars(date) {
    const year = Number(date.slice(0, 4));
    const years = date.slice(5, 7) === '01' ? [year, year - 1] : [year];
    for (const key of years.map(String)) {
      if (calendars.has(key)) continue;
      const ranges = await route.loadPredictionCalendar().then(html => exchangeCalendar(html, key)).catch(() => null);
      if (ranges) calendars.set(key, ranges);
    }
    return calendars;
  }
  const studyInputs = new WeakMap();
  function loadForecast(local){
    const liveMarkets=new Set(['nikkei','kospi','taiwan','sox','russell','dow','australia','jpy','dax','india','brazil','ashr','fxi','kweb']);
    const definitions=[
      {key:'sse',code:'000001.SS',tz:'Asia/Shanghai',ohlc:true},
      {key:'nasdaq',code:'^IXIC',tz:'America/New_York'},
      {key:'sp500',code:'^GSPC',tz:'America/New_York'},
      {key:'hsi',code:'^HSI',tz:'Asia/Hong_Kong'},
      {key:'dxy',code:'DX-Y.NYB',tz:'America/New_York'},
      {key:'vix',code:'^VIX',tz:'America/Chicago'},
      {key:'cny',code:'CNY=X',tz:'Europe/London'},
      {key:'gold',code:'GC=F',tz:'America/New_York'},
      {key:'brent',code:'BZ=F',tz:'America/New_York'},
      ...globalResearch.MARKETS.filter(m=>liveMarkets.has(m.key)).map(m=>m.key==='ashr'||m.key==='fxi'?{...m,ohlc:true}:m),
      {key:'ewh',code:'EWH',tz:'America/New_York'},
      {key:'eem',code:'EEM',tz:'America/New_York'},
    ];
    return cached('a-share-forecast:'+local.date+':'+(local.minutes<905?'open':'closed'),300000,async()=>{
      const jobs=definitions.map(item=>loadSeries(item));
      jobs.push(tencentSseOhlc());
      for(const range of ['1d','5d'])jobs.push(cached('forecast-asx-quote:'+range,300000,async()=>request('https://query1.finance.yahoo.com/v8/finance/chart/%5EAXJO?range='+range+'&interval=1d',null,5000)));
      const closeMarkets=[{key:'dax',code:'^GDAXI',tz:'Europe/Berlin',closeMinute:17*60+30},{key:'india',code:'^NSEI',tz:'Asia/Kolkata',closeMinute:15*60+30}];
      for(const market of closeMarkets)for(const range of ['1d','5d'])jobs.push(cached('forecast-close:'+market.code+':'+range,300000,async()=>{for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com'])try{return await request('https://'+host+'/v8/finance/chart/'+encodeURIComponent(market.code)+'?range='+range+'&interval=1d',null,5000)}catch(_){}throw Error('市场行情暂不可用')}));
      const results=await Promise.allSettled(jobs);
      if(results.slice(0,5).some(r=>r.status!=='fulfilled'))throw new Error('基础指数行情暂不可用，请稍后重试');
      const histories=Object.fromEntries(definitions.map((item,i)=>[item.key,results[i].status==='fulfilled'?results[i].value:null]));
      const merged=mergeRecentIndex(histories.sse,results[definitions.length].status==='fulfilled'?results[definitions.length].value:null);histories.sse=merged.history;
      const short=results[definitions.length+1],long=results[definitions.length+2];
      const asx=short.status==='fulfilled'&&long.status==='fulfilled'?supplementAsxClose(short.value,long.value,histories.australia,now()):{history:histories.australia,used:false};histories.australia=asx.history;
      const marketSupplements=[];closeMarkets.forEach((market,i)=>{const x=results[definitions.length+3+i*2],y=results[definitions.length+4+i*2];if(x.status==='fulfilled'&&y.status==='fulfilled'){const r=supplementClosedIndex(x.value,y.value,histories[market.key],now(),market);histories[market.key]=r.history;if(r.used)marketSupplements.push({key:market.key,date:r.date})}});
      if(results.slice(5,9).some(r=>r.status!=='fulfilled'))return {...makeForecast(histories,now()),optimization:{available:false,reason:'部分新增行情暂不可用，继续显示原模型'}};
      const forecast=makeOptimizedForecast(histories,now());forecast.sseSupplement=merged.usedSecondary?'腾讯财经':'未启用';forecast.asxSupplement=asx.used?{date:asx.date,source:'Yahoo Finance 前一交易日收盘'}:null;forecast.marketSupplements=marketSupplements;
      const comparison=[];
      try{
        forecast.globalResearch=globalResearch.makeGlobalResearch(histories,now());
        forecast.leader=makeForecastLeader(histories,now(),forecast);
        if(forecast.evaluation?.hitRate!=null)comparison.push({id:'base',name:'原版五指标岭回归',hitRate:forecast.evaluation.hitRate,count:forecast.evaluation.count,note:'5 指标 504 日滚动岭回归'});
        if(forecast.optimization?.available&&forecast.optimization.test?.hitRate!=null)comparison.push({id:'legacy',name:'九指标优化回归',hitRate:forecast.optimization.test.hitRate,count:forecast.optimization.test.count,note:'9 指标子集验证留出测试'});
        if(forecast.globalResearch?.available&&forecast.globalResearch.test?.hitRate!=null)comparison.push({id:'global',name:'全球扩展研究',hitRate:forecast.globalResearch.test.hitRate,count:forecast.globalResearch.test.count,note:'全球 25+ 指标留出测试'});
      }catch(_){forecast.globalResearch={available:false,reason:'扩展研究数据不足或计算失败，原模型继续可用'};forecast.leader={available:false,reason:'暂无法比较所有候选模型'}}
      try{const candidate=makeAdaptiveForecast(histories,now()),existing=forecast.leader;
        if(candidate.available)comparison.push({id:'adaptive',name:candidate.name,hitRate:candidate.hitRate,count:candidate.count,note:'每 50 日滚动选 5 模型投票（1000日）'});
        if(candidate.available&&existing?.available&&candidate.count===existing.count&&candidate.start===existing.start&&candidate.end===existing.end&&candidate.hitRate>existing.hitRate){if(candidate.signal||!existing.signal)forecast.leader=candidate;else existing.availabilityNote='新策略需要的近期海外收盘暂不完整，当前临时显示可用的原模型。';}
      }catch(_){}
      try{
        const v2=makePremarketV2Forecast(histories,now(),{
          calendars:await forecastCalendars(local.date),
          onTrainingRows(rows,minTrain,sessions) { studyInputs.set(forecast,{rows,minTrain,sessions}); },
        });
        forecast.premarketV2=v2;
        if(v2.available){
          comparison.push({id:v2.id,name:v2.name,hitRate:v2.hitRate,count:v2.count,allHitRate:v2.all?.hitRate,allCount:v2.all?.count,highConfHitRate:v2.highConfidence?.hitRate,note:'固定21项盘前因子 · 递增滚动L2逻辑回归（零选参偏差）'});
          const existing=forecast.leader;
          if(!existing?.available||(v2.hitRate>existing.hitRate&&(v2.signal||!existing.signal))){
            forecast.leader=v2;
          }else if(v2.hitRate>existing.hitRate&&!v2.signal&&existing.signal){
            existing.availabilityNote='新版盘前逻辑回归所需的海外收盘暂未完整，当前临时显示上一版可用模型。';
          }
        }
      }catch(error){
        forecast.premarketV2={available:false,reason:'盘前逻辑回归 v2 计算失败：'+error.message};
      }
      forecast.comparison=comparison.sort((a,b)=>(b.hitRate??0)-(a.hitRate??0));
      if(dataDir&&forecast.leader?.signal&&tradingDay(local.date,calendars.get(local.date.slice(0,4)))!==false&&local.minutes>=RELEASE_MINUTE){
        try {
          const logged=await readPublishedForecasts(dataDir,[local.date]);
          const published=logged.get(local.date);
          if(published)forecast.leader.signal={...forecast.leader.signal,date:local.date,direction:published};
          else await savePublishedForecast(dataDir,forecast.leader.signal,now());
        }catch(error){console.error('[方向记录]',error.message);}
      }
      return forecast;
    });
  }
  function selectionStudy(forecast) {
    const {rows,minTrain,sessions} = studyInputs.get(forecast);
    return loadStudy(cached,rows,minTrain,sessions);
  }
  const selectionArchive = dataDir && createSelectionArchive({
    loadScores: selectionStudy,
    dataDir, now, loadForecast, loadQuote: () => route.loadPredictionQuote(),
  });
  if (selectionArchive) {
    schedule(() => {
      const {minutes} = shanghaiNow(now());
      if (minutes >= RELEASE_MINUTE && minutes < LAST_CAPTURE) return selectionArchive.capture();
    }, 60000, {immediate:false});
  }

  async function loadSelection(forecast) {
    const inputs = studyInputs.get(forecast);
    if (!inputs) return null;
    const {rows} = inputs;
    const [study, live, settled] = await Promise.all([
      selectionStudy(forecast),
      selectionArchive ? selectionArchive.capture() : {},
      selectionArchive ? selectionArchive.settled(rows) : null,
    ]);
    const local = shanghaiNow(now());
    // Earlier archives have no score snapshot. Use completed results only up to the prior session.
    let scores = live.pre?.scores;
    if (live.pre && !scores?.daily) {
      scores = study.stats;
      const latest = study.priority.history[0];
      if (latest?.date === live.pre.date && latest.ranking.length) {
        scores = {...scores};
        for (const prior of latest.ranking) scores[prior.key] = prior;
      }
    }
    const ranking = rankSignals(live.pre, live.open, scores);
    return {
      ...study, rules:RULES, live:{...live,ranking}, settled, date:local.date,
      preClosed:local.minutes >= PRE_CUTOFF, openingDue:local.minutes >= OPEN_MINUTE,
      openingClosed:local.minutes >= LAST_CAPTURE,
    };
  }

  if(dataDir)startMorningCollection({dataDir,now,loadForecast,request:async url=>{
    try{return await request(url,null,5000)}
    catch(_){return request(url.replace('query1.finance.yahoo.com','query2.finance.yahoo.com'),null,5000)}
  }});
  const loadMarginBalance=createMarginBalanceLoader({request,cached,now});
  const positionsQueue=limiter(2);
  const loadIndexFuturesPositions=createIndexFuturesPositions({cached,now,shanghaiNow,
    request:(url,encoding,timeout,maxBytes)=>request(url,encoding,timeout,maxBytes,positionsQueue)});
  const f1Queue=limiter(3);
  const {board:loadF1,contest:loadF1Contest,result:loadF1Result}=createF1({cached,now,shanghaiNow,
    request:(url,encoding,timeout,maxBytes)=>request(url,encoding,timeout,maxBytes,f1Queue)});
  if(dataDir){
    let marginWarmed=false;
    const refreshMarginBalance=()=>{
      const {weekday,minutes}=shanghaiNow(now());
      if(marginWarmed&&(weekday==='Sat'||weekday==='Sun'||minutes<8*60+30))return;
      return loadMarginBalance().then(()=>{marginWarmed=true;}).catch(error=>console.error('[融资余额更新]',error.message));
    };
    schedule(refreshMarginBalance,15*60*1000);
  }
  let lastChinextPe=null;
  const aiko=createAiko({request,cached,now,shanghaiNow,parseQuotes,dataDir});
  const extendedRequests=limiter(6);
  const extendedRequest=(url,encoding,timeout)=>request(url,encoding,timeout,1500000,extendedRequests);
  const nightReader=(code,time)=>cached('sim-night:'+code,8000,()=>loadNight(extendedRequest,code,time));
  const loadSimChart=createSimChart((url,encoding,timeout)=>request(url,encoding,timeout,3000000,simCharts),cached,now,nightReader);
  const loadAikoNews=createAikoNews({request,cached,now,shanghaiNow});
  const loadMacroQuotes=()=>cached('macro-quotes',60000,async()=>{
    const [tencent,sina]=await Promise.allSettled([
      request('https://qt.gtimg.cn/q=hf_XAU,hf_XAG,hf_OIL,whUSDCNY','gb18030'),
      request('https://hq.sinajs.cn/list=hf_XAU,hf_XAG,hf_OIL,fx_susdcny','gb18030')
    ]);
    return {quotes:assembleMacro(tencent.status==='fulfilled'?tencent.value:'',sina.status==='fulfilled'?sina.value:''),fetchedAt:now()};
  });
  async function route(req,res,pathname) {
    if(!pathname.startsWith('/api/finance/'))return false;
    const compression=compressibleMarketData.has(pathname)?{acceptEncoding:req.headers?.['accept-encoding']}:undefined;
    const reply=async(status,data)=>{await json(res,status,data,compression);return true};
    if(req.method!=='GET')return reply(405,{error:'方法不支持'});
    const params=new URL(req.url,'http://localhost').searchParams;
    try {
      if(pathname==='/api/finance/f1'){
        const data=await loadF1();
        const available=[data.races,data.latest,data.drivers,data.teams].some(value=>value!==null);
        return available?reply(200,data):reply(502,{error:'F1 数据暂不可用，请稍后刷新。'});
      }
      if(pathname==='/api/finance/state-team-futures'){
        const product=params.get('product')??'IF';
        if(!positionProducts.has(product))return reply(400,{error:'请选择有效的股指期货品种'});
        return reply(200,await loadIndexFuturesPositions(product));
      }
      if(pathname==='/api/finance/state-team'){
        const sort=params.get('sort')??'value',requested=params.get('report');
        if(!Object.hasOwn(stateTeam.rankings,sort))return reply(400,{error:'请选择有效的持仓排序'});
        if(requested!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(requested))return reply(400,{error:'请选择有效的报告期'});
        const reports=await cached('state-team:dates',3600000,()=>stateTeam.reportDates(request,stateTeamStart));
        const report=requested===null?(reports.find(row=>row.complete)??reports[0]):reports.find(row=>row.date===requested);
        if(!report)return reply(400,{error:'该报告期暂无可查数据'});
        const [holdings,institutions]=await Promise.all([
          cached('state-team:stocks:'+report.date+':'+sort,1800000,()=>stateTeam.stockHoldings(request,report.date,sort)),
          cached('state-team:institutions:'+report.date,1800000,()=>stateTeam.institutionHoldings(request,report.date))
        ]);
        return reply(200,{reports,report,holdings,institutions,source:stateTeam.source});
      }
      if(pathname==='/api/finance/state-team-etfs')return reply(200,stateTeamEtfs);
      if(pathname==='/api/finance/dividend-turnover-strategy'){
        const data=await cached('dividend-turnover-strategy',600000,async()=>{
          const [studyRaw,backtestRaw]=await Promise.all([
            fs.readFile(path.join(marketDataDir,'dividend-turnover-study.json'),'utf8'),
            fs.readFile(path.join(marketDataDir,'dividend-turnover-backtest.json'),'utf8'),
          ]);
          return {...JSON.parse(studyRaw),backtest:JSON.parse(backtestRaw)};
        });
        return reply(200,data);
      }
      if(pathname==='/api/finance/state-team-intraday'){
        const current=now(),market=shanghaiNow(current);
        const open=market.minutes>=9*60+15;
        const data=await cached(`state-team-intraday:${market.date}:${open}`,market.minutes>=15*60+10?600000:60000,
          ()=>loadStateTeamIntraday({token:etfFlowToken,market,now:current,fetcher:(url,options)=>limited(()=>fetcher(url,options))}));
        return reply(200,data);
      }
      if(pathname==='/api/finance/state-team-flow'){
        const date=params.get('date');
        if(date!==null&&!validNavDate(date))return reply(400,{error:'请选择有效的交易日'});
        const data=await loadStateTeamFlow(date,{refresh:date===null&&params.get('refresh')==='1'});
        const cost=data.chinextCost;
        if(!cost||!(cost.nav>0))return reply(200,data);
        const close=await loadStateTeamCostClose('sz399006',cost.date);
        return reply(200,{...data,chinextCost:{...cost,indexClose:close?.value??null,indexSource:close?.source??null,
          indexCost:close?close.value*cost.unitCost/cost.nav:null,
          breakEvenIndex:close&&cost.netCapital>0?close.value*cost.netCapital/(cost.shares*cost.nav):null}});
      }
      if(pathname==='/api/finance/state-team-index-costs'){
        const {indexCosts}=await loadStateTeamFlow();
        const groups=await Promise.all(indexCosts.map(async group=>{
          if(group.partial)return group;
          const close=await loadStateTeamCostClose(group.symbol,group.date);
          const pointsPerYuan=close&&group.value>0?close.value/group.value:null;
          return {...group,indexClose:close?.value??null,indexSource:close?.source??null,
            indexCost:pointsPerYuan===null?null:pointsPerYuan*group.cost,
            breakEvenIndex:pointsPerYuan!==null&&group.netCapital>0?pointsPerYuan*group.netCapital:null};
        }));
        return reply(200,{groups});
      }
      if(pathname==='/api/finance/state-team-benchmark')return reply(200,await loadStateTeamBenchmark());
      if(pathname==='/api/finance/watch-search'){
        const kind=params.get('kind');
        const query=(params.get('q') ?? '').normalize('NFKC').trim();
        if (kind !== 'stock' && kind !== 'fund' && kind !== 'sim') return reply(400,{error:'请选择品种类型'});
        if (!query || query.length > 64 || !/[\p{L}\p{N}]/u.test(query) ||
            !/^[\p{L}\p{N}\p{M}\p{Zs}().+&*·•-]+$/u.test(query)) {
          return reply(400,{error:'请输入有效的名称或代码'});
        }
        return reply(200,{matches:await searchWatch(kind,query)});
      }
      if(pathname==='/api/finance/a-share-market'){
        const view=params.get('view')??'main';
        if(view!=='main'&&!Object.hasOwn(ashareListFilters,view))return reply(400,{error:'请选择有效的 A 股行情栏目'});
        return reply(200,await loadAshareMarket(view));
      }
      if(pathname==='/api/finance/indices'||pathname==='/api/finance/quotes'){
        const indices=pathname.endsWith('/indices');
        const raw=indices?INDEX_CODES:params.get('codes')?.split(',');
        if(!raw?.length||raw.length>20)return reply(400,{error:'每次可查询 1 至 20 个股票代码'});
        const codes=[...new Set(raw.map(stockCode))];if(codes.includes(null))return reply(400,{error:'请输入 6 位代码，也可使用 sh、sz、bj 前缀'});
        const key='quotes:'+codes.slice().sort().join(',');
        const data=await cached(key,60000,async()=>{
          const symbols=codes.map(code=>isHK(code)?'r_'+code:code).join(',');
          const quotes=await request('https://qt.gtimg.cn/q='+symbols,'gb18030',
            indices?6000:12000,3000000,indices?indexQuotes:limited);
          return {quotes:parseQuotes(quotes,codes),fetchedAt:now()};
        });
        return reply(200,{...data,source:'腾讯财经'});
      }
      if(pathname==='/api/finance/a-share-forecast'){
        const local=shanghaiNow(now());
        const fullView=params.get('view')==='full';
        const calendar=(await forecastCalendars(local.date)).get(local.date.slice(0,4));
        const isClosedDay=tradingDay(local.date,calendar)===false;
        const isScheduled=!isClosedDay&&local.minutes<RELEASE_MINUTE;
        if(!fullView){
          if(isClosedDay)return reply(200,{status:'closed',leader:null});
          if(isScheduled)return reply(200,{status:'scheduled',publishAt:releaseTime(local.date),leader:null});
          return reply(200,await loadForecast(local));
        }
        const data=await loadForecast(local);
        const status=isClosedDay?'closed':isScheduled?'scheduled':local.minutes>=905?'after-hours':'live';
        const selection=await loadSelection(data).catch(error=>{
          console.error('[上证精选预测]',error.message);
          return null;
        });
        const recentDates=(data.premarketV2?.recentReplay||[]).map(row=>row.date);
        const published=dataDir&&recentDates.length?await readPublishedForecasts(dataDir,recentDates).catch(()=>new Map()):new Map();
        const recentVerification=(data.premarketV2?.recentReplay||[]).slice(-15).reverse().map(row=>{
          const liveDir=published.get(row.date);
          const predicted=liveDir||(row.predicted>=0?'偏涨':'偏跌');
          const actualDir=row.actual>0?'偏涨':'偏跌';
          return {
            date:row.date,predicted,probUp:row.probUp,actualChange:row.actual,actual:actualDir,
            correct:predicted===actualDir,highConf:row.highConf,source:liveDir?'published':'walkforward',
          };
        });
        const sanitize=model=>{
          if(!model)return model;
          if(isScheduled)return {...model,signal:null,preview:null};
          if(isClosedDay)return {...model,signal:null};
          return model;
        };
        return reply(200,{
          status,
          ...(isScheduled?{publishAt:releaseTime(local.date)}:{}),
          asOf:data.asOf,
          latestSse:data.latestSse,
          leader:sanitize(data.leader),
          premarketV2:sanitize(data.premarketV2),
          selection,
          comparison:data.comparison||[],
          recentVerification,
        });
      }
      if(pathname==='/api/finance/a-share-forecast/results'){
        return reply(200,await loadForecastResults());
      }
      if(pathname==='/api/finance/dollar-shanghai-history'){
        const indices=[{code:'DX-Y.NYB',name:'美元指数',timeZone:'America/New_York'},{code:'000001.SS',name:'上证指数',timeZone:'Asia/Shanghai'}];
        const results=await Promise.allSettled(indices.map(item=>cached('macro-index:'+item.code,300000,async()=>{
          for(const host of ['query2.finance.yahoo.com','query1.finance.yahoo.com'])try{
            const raw=await request('https://'+host+'/v8/finance/chart/'+encodeURIComponent(item.code)+'?range=10y&interval=1d',null,5000);
            return {code:item.code,name:item.name,history:parseIndexHistory(raw,item.code,item.timeZone),source:'Yahoo Finance'};
          }catch(_){}
          if(item.code==='000001.SS')return {code:item.code,name:item.name,history:parseTencentIndex(await request('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000001,day,,,1000,qfq',null,5000)),source:'腾讯财经'};
          throw new Error('指数历史暂不可用');
        })));
        return reply(200,{indices:results.map((r,i)=>r.status==='fulfilled'?r.value:{code:indices[i].code,name:indices[i].name,error:'指数历史暂不可用'}),source:'Yahoo Finance',fetchedAt:now()});
      }
      if(pathname==='/api/finance/competition'){
        const data=await cached('competition',300000,()=>loadCompetition(request,now()));
        return reply(200,data);
      }
      if(pathname==='/api/finance/competition/financials')return reply(200,competitionFinancials);
      if(pathname==='/api/finance/aiko/archive')return reply(200,aikoArchive);
      if(pathname==='/api/finance/aiko/intraday')return reply(200,await aiko.tape());
      if(pathname==='/api/finance/sim-chart'){
        const code=simSecurityCode(params.get('code')),kind=params.get('kind');
        if(!code||(isUS(code)&&kind==='factors')||!(['tape','bars','factors'].includes(kind)||isHK(code)&&['qfq','hfq'].includes(kind)))return reply(400,{error:'请选择股票或场内 ETF 及图表周期'});
        const before=params.get('before');
        if(kind==='factors'&&before===null)return reply(200,await loadSimChart(code,kind));
        if(before!==null&&(!['bars','qfq','hfq'].includes(kind)||!validNavDate(before)||before>shanghaiNow(now()).date)){
          return reply(400,{error:'请选择有效的历史 K 线日期'});
        }
        const {date,partial,days,bars}=await loadSimChart(code,kind,before);
        return reply(200,{code,date,partial,...(kind==='tape'?{days}:{bars})});
      }
      if(pathname==='/api/finance/aiko/quote')return reply(200,await aiko.quote());
      if(pathname==='/api/finance/aiko/flows')return reply(200,await aiko.flows());
      if(pathname==='/api/finance/aiko/news')return reply(200,await loadAikoNews());
      if(pathname==='/api/finance/aiko/history'){
        if(params.get('detail')==='1')return reply(200,await aiko.bars());
        const {code,bars,source}=await aiko.history();
        return reply(200,{code,source,history:bars.map(([date,,,,value])=>({date,value}))});
      }
      if(pathname==='/api/finance/index-futures'){
        const cashOnly=params.get('view')==='asia-cash';
        const data=await cached(cashOnly?'asia-cash':'index-futures',30000,async()=>{
          const timestamp=now();
          const requestIndex=(url,encoding,timeout)=>request(url,encoding,timeout,3000000,indexQuotes);
          return {quotes:await getIndexFutures(requestIndex,timestamp,cashOnly),fetchedAt:timestamp};
        });
        return reply(200,data);
      }
      if(pathname==='/api/finance/a-share-fear-greed')return reply(200,await loadAshareFearGreed());
      if(pathname==='/api/finance/a-share-calendar')return reply(200,await loadAshareCalendar());
      if(pathname==='/api/finance/vix')return reply(200,await loadVix());
      if(pathname==='/api/finance/us-dashboard'){
        const part=params.get('part');
        if(part==='market')return reply(200,await loadUsDashboardMarket());
        if(part==='events')return reply(200,{events:await loadUsDashboardEvents()});
        if(part!==null)return reply(400,{error:'未知美股看板栏目'});
        const [market,events]=await Promise.all([loadUsDashboardMarket(),loadUsDashboardEvents()]);
        return reply(200,{...market,events});
      }
      if(pathname==='/api/finance/us-macro'){
        const [data,releases]=await Promise.all([
          cached('us-macro',300000,()=>loadUsMacro(request,now())),
          cached('us-release-calendar',3600000,()=>loadUsReleaseCalendar(request,now())),
        ]);
        if(!Object.values(data.metrics).some(Boolean))return reply(502,{error:'美国宏观数据暂未更新'});
        return reply(200,{...data,releases});
      }
      if(pathname==='/api/finance/margin-balance')return reply(200,await loadMarginBalance());
      if(pathname==='/api/finance/macro-quotes')return reply(200,await loadMacroQuotes());
      if(pathname==='/api/finance/presidential-cycle')return reply(200,presidentialCycle);
      if(pathname==='/api/finance/nasdaq-drawdown-study'){
        return reply(200,{...nasdaqDrawdownStudy,valuations:nasdaqValuation.historical});
      }
      if(pathname==='/api/finance/nasdaq-rate-cycles')return reply(200,nasdaqRateCycles);
      if(pathname==='/api/finance/us-full-rate-cycles')return reply(200,usFullRateCycles);
      if(pathname==='/api/finance/us-valuation-ranges'){
        if(params.get('view')==='intraday')return reply(200,await loadUsValuationIntraday());
        return reply(200,{indices:await Promise.all(usValuationIndices.map(loadUsValuation))});
      }
      if(pathname==='/api/finance/nasdaq-valuation'){
        const [anchor,series]=await Promise.all([
          loadNasdaqPe(),cached('ndx-pe-index',60000,()=>nasdaqValuation.loadIndexSeries(request,now())),
        ]);
        return reply(200,nasdaqValuation.latestValuation(anchor,series,now()));
      }
      if(pathname==='/api/finance/us-themes'){
        const data=await cached('us-themes',60000,async()=>{const symbols=[...new Set(usThemes.themes.flatMap(x=>x.symbols))];const text=await request('https://qt.gtimg.cn/q='+symbols.map(s=>'us'+s).join(','),'gb18030');return {themes:usThemes.calculate(usThemes.parseUs(text)),fetchedAt:now()};});return reply(200,data);
      }
      if(pathname==='/api/finance/chinext-valuation-ranges'){
        return reply(200,await loadChinextValuation());
      }
      if(pathname==='/api/finance/chinext-pe'){
        const key='chinext-pe';
        try{
          const data=await cached(key,600000,async()=>parseChinextPe(await request(CHINEXT_PE_URL,null,6000),latestClosedIndexDate()));
          lastChinextPe=data;
          return reply(200,data);
        }catch(error){
          const previous=lastChinextPe??cache.get(key)?.value;
          if(!previous)throw error;
          return reply(200,{...previous,stale:true});
        }
      }
      if(pathname==='/api/finance/index-valuations'){
        const latestOnly=params.get('view')==='latest';
        const through=latestOnly?latestClosedIndexDate():null;
        const metric=params.get('metric');
        if(latestOnly&&['forward','aggregate'].includes(metric)){
          const config=VALUATION_INDICES.find(index=>index.code===FORWARD_CODE);
          const rows=await loadIndexValuation(config);
          const snapshots=await loadAlternativePe(metric,rows,through);
          const latest=rows.findLast(row=>snapshots.has(row.date));
          return reply(200,{indices:[{code:config.code,name:config.name,pe:snapshots.get(latest.date),
            date:latest.date,sourceUrl:FORWARD_SOURCE}],source:'股叉叉',fetchedAt:now()});
        }
        const results=await Promise.allSettled(VALUATION_INDICES.map(async config=>{
          const rows=await loadIndexValuation(config);
          if(!latestOnly)return summarizeIndexValuation(rows,config);
          const latest=rows.findLast(row=>row.date<=through&&row.pe>0);
          if(!latest)throw new Error('暂无市盈率数据');
          return {code:config.code,name:config.name,pe:latest.pe,date:latest.date,
            sourceUrl:'https://www.etf.run/index/'+config.market+'/'+config.code};
        }));
        const indices=results.map((r,i)=>r.status==='fulfilled'?r.value:{code:VALUATION_INDICES[i].code,name:VALUATION_INDICES[i].name,error:'暂时无法获取该指数的估值历史'});
        return reply(200,{indices,source:'ETF.run',fetchedAt:now()});
      }
      if(pathname==='/api/finance/growth-dividend-ratio'){
        const configs=[{code:'399006',name:'创业板指',market:'SZSE',launch:'2010-06-01'},{code:'000922',name:'中证红利',market:'CSI',launch:'2008-05-26'}];
        const indices=await Promise.all(configs.map(async c=>summarizeIndexValuation(await loadIndexValuation(c),c)));
        return reply(200,{indices:indices.map(x=>({code:x.code,name:x.name,launch:x.launch,history:x.history})),source:'ETF.run',fetchedAt:now()});
      }
      if(pathname==='/api/finance/fund-income')return reply(200,await loadFundIncome());
      if(pathname==='/api/finance/fund-us-weight')return reply(200,fundUsWeightHistory);
      if(pathname==='/api/finance/holdings-estimate')return reply(200,await loadHoldingsEstimate());
      if(pathname==='/api/finance/daily-nav')return reply(200,
        params.get('view')==='quick'?await loadQuickDailyNav():await loadDailyNav());
      if(pathname==='/api/finance/nasdaq-quota')return reply(200,await nasdaqQuota.read());
      if(pathname==='/api/finance/nasdaq-etf-premium')return reply(200,await loadNasdaqEtfPremium());
      if(pathname==='/api/finance/nasdaq-quota-history'){
        const date=params.get('date');
        if(date!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(date))return reply(400,{error:'请选择有效的日期'});
        const quota=date&&date!==shanghaiNow(now()).date?null:
          await nasdaqQuota.read({waitForFirst:date!==null}).catch(()=>null);
        return reply(200,await loadNasdaqQuotaYear(quota,date));
      }
      if(pathname==='/api/finance/nasdaq-history'){
        return reply(200,{fund:await loadFund('160213'),source:'天天基金',fetchedAt:now()});
      }
      if(pathname==='/api/finance/fund-comparison'){
        const pair=params.get('pair')??'core';
        if(pair!=='core'&&pair!=='overseas')return reply(400,{error:'请选择有效的基金对比'});
        const codes=pair==='overseas'?['001668','016701']:['008163','519981'];
        const funds=await Promise.all(codes.map(loadFund));
        if(funds.some(f=>!f.history?.length))throw new Error('暂时缺少历史净值数据，请稍后刷新');
        return reply(200,{funds,source:'天天基金',fetchedAt:now()});
      }
      if(pathname==='/api/finance/watch-funds'){
        const codes=(params.get('codes')??'').split(',');
        if(codes.length>20||codes.some(code=>!/^\d{6}$/.test(code))){
          return reply(400,{error:'请输入 1 至 20 个有效的公募基金代码'});
        }
        const unique=[...new Set(codes)];
        const funds=await Promise.all(unique.map(async code=>{
          try{
            const {history,...quote}=await loadFund(code);
            return quote;
          }catch(_){
            return {code,error:'行情暂不可用'};
          }
        }));
        return reply(200,{funds});
      }
      if(pathname==='/api/finance/fund'){
        const code=params.get('code')||'';if(!/^\d{6}$/.test(code))return reply(400,{error:'请输入 6 位公募基金代码'});
        const {history,...fund}=await loadFund(code);
        return reply(200,{fund});
      }
      return reply(404,{error:'接口不存在'});
    }catch(error){return reply(502,{error:error.name==='TimeoutError'?'行情响应较慢，请稍后刷新':error.message||'暂时无法获取行情'});}
  }
  route.loadCnyQuote=async()=>(await loadMacroQuotes()).quotes.find(quote=>quote.code==='fx_susdcny'&&!quote.error);
  route.readSimQuotes=(codes,execution=false)=>{
    const symbols=codes.map(code=>isHK(code)?'r_'+code:code);
    if(codes.some(isHK))symbols.push('whHKDCNY');
    if(codes.some(isUS))symbols.push('whUSDCNY');
    const url='https://qt.gtimg.cn/q='+symbols.join(',');
    return execution?executionQuote(url,orderMarks):request(url,'gb18030',4500,3000000,simQuotes);
  };
  route.readSimExtended=async(code,phase)=>phase==='night'?(await nightReader(code,now()))?.last??null:
    cached('sim-extended:'+phase+':'+code,phase?8000:180000,()=>loadExtended(extendedRequest,code,now()));
  route.readSimTape=code=>loadSimChart(code,'tape');
  route.readSimBook=(code,execution=false)=>{
    const url='https://hq.sinajs.cn/list='+code;
    return execution?executionQuote(url,orderBooks):request(url,'gb18030',4500);
  };
  route.readSimEtfCategory=async code=>{
    const symbol=code.slice(2);
    const matches=await searchWatch('fund',symbol);
    return matches.find(item=>item.code===symbol)?.category??null;
  };
  route.readSimClose=(code,end,precision=2)=>cached('sim-close:'+code+':'+end+':'+precision,300000,async()=>{
    if(isHK(code)||isUS(code)){
      // Only use stock and currency closes available by the end of this season.
      const daily=async symbol=>{
        const url='https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='+symbol+',day,,'+end+',30,';
        const rows=JSON.parse(await request(url,null,4500)).data?.[symbol]?.day;
        return rows?.filter(([day,,price])=>validNavDate(day)&&day<=end&&Number(price)>0)
          .sort(([a],[b])=>b.localeCompare(a))?.[0];
      };
      if(isUS(code)){
        const before=new Date(Date.parse(end)+86400000).toISOString().slice(0,10);
        const [{bars},rate]=await Promise.all([loadSimChart(code,'bars',before),
          cached('sim-us-fx:'+end,300000,()=>daily('whUSDCNY'))]);
        const last=bars.at(-1);
        if(!last||last[0]>end||!rate||!(Number(rate[2])>=1&&Number(rate[2])<=15)||
          Date.parse(end)-Date.parse(rate[0])>7*86400000)throw Error('美股收盘价或汇率暂缺');
        // Include the final extended mark in both weekly awards and archived standings.
        const recent=now()-Date.parse(end+'T00:00Z')<5*86400000;
        const tape=recent?await loadSimChart(code,'tape'):null;
        const post=tape?.days.find(day=>day.date===last[0])?.post;
        return {date:last[0],price:Math.round((post?.price??last[4])*100),fx:Number(rate[2]),fxDate:rate[0],
          ...(post?{postTime:post.ms}:{})};
      }
      const [close,rate]=await Promise.all([daily(code),cached('sim-fx:'+end,300000,()=>daily('whHKDCNY'))]);
      if(!close||!rate||Date.parse(end)-Date.parse(rate[0])>7*86400000)throw Error('港股收盘价或汇率暂缺');
      return {date:close[0],price:Math.round(Number(close[2])*1000),fx:Number(rate[2]),fxDate:rate[0]};
    }
    const param=[code,'day','',end,'30',''].join(',');
    const begin=new Date(Date.parse(end)-30*86400000).toISOString().slice(0,10);
    const secid=(code.startsWith('sh')?'1.':'0.')+code.slice(2);
    const feeds=[
      async()=>{
        const raw=await request('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='+param,null,4500);
        return JSON.parse(raw).data?.[code]?.day?.map(([date,,close])=>({date,close}));
      },
      async()=>{
        const query=new URLSearchParams({secid,klt:'101',fqt:'0',beg:begin.replaceAll('-',''),end:end.replaceAll('-',''),
          fields1:'f1,f2,f3,f4,f5,f6',fields2:'f51,f52,f53'});
        const raw=await request('https://push2his.eastmoney.com/api/qt/stock/kline/get?'+query,null,4500);
        const item=JSON.parse(raw).data;
        return item?.code===code.slice(2)?item.klines?.map(line=>{
          const [date,,close]=line.split(',');
          return {date,close};
        }):null;
      },
      async()=>{
        const url='https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20book=/CN_MarketDataService.getKLineData?symbol='+code+'&scale=240&ma=no&datalen=250';
        const raw=await request(url,null,4500);
        return JSON.parse(raw.match(/var\s+book\s*=\s*\((\[[\s\S]*\])\);?/)?.[1]??'[]').map(row=>({date:row.day,close:row.close}));
      },
    ];
    for(const load of feeds){
      try{
        const rows=await load();
        const close=rows?.filter(row=>validNavDate(row.date)&&row.date<=end&&Number(row.close)>0)
          .sort((a,b)=>b.date.localeCompare(a.date))[0];
        if(close)return {date:close.date,price:Math.round(Number(close.close)*10**precision)};
      }catch(_){ /* Try the next source for completed daily bars. */ }
    }
    throw Error('收盘价暂缺');
  });
  route.loadPredictionCalendar=()=>cached('sse-trading-calendar',21600000,()=>
    request('https://www.sse.com.cn/disclosure/dealinstruc/closed/',null,6000));
  route.loadPredictionHistory=()=> {
    const {date,minutes}=shanghaiNow(now());
    return tencentSse('prediction-sse-close:'+date+':'+(minutes>=915));
  };
  route.loadPredictionQuote=()=>cached('prediction-sse-quote',60000,async()=>
    parseQuotes(await request('https://qt.gtimg.cn/q=sh000001','gb18030',5000),['sh000001'])[0]);
  route.loadF1Contest=loadF1Contest;
  route.loadF1Result=loadF1Result;
  return route;
}
module.exports={mergeRecentIndex,createFinanceRoutes,parseQuotes,parseFund,parseTencentFunds,parseFullgoalNav,parseSinaNav,alignDailyNav,parseIndexValuation,stockCode};
