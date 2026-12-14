'use strict';
const {schedule,track,isQuiescing}=require('./release-lifecycle');

const fs=require('node:fs/promises');
const path=require('node:path');
const history=(require('./market-data').loadMarketData('state-team-huijin-history.json'));
const earlierQuotes=(require('./market-data').loadMarketData('state-team-etf-2020-history.json'));
const disclosures=(require('./market-data').loadMarketData('state-team-etfs.json'));
const dividendSeed=(require('./market-data').loadMarketData('state-team-dividends.json'));
const {parseEtfDividends,summarizeProfit,summarizeIndexCosts}=require('./state-team-profit');
const {modelHuijinHoldings}=require('./state-team-huijin-model');
const exchangeShareBackfill=new Map((require('./market-data').loadMarketData('state-team-exchange-share-backfill.json')));
const huijinNavBackfill=new Map((require('./market-data').loadMarketData('state-team-huijin-nav-backfill.json')));
// The SZSE requests timed out for both funds. Restore the validated net creations
// from Qihan's dated exchange-share series against the prior exact SZSE totals.
// Published daily NAVs and unadjusted closes are kept alongside the share counts.
const delayedSettlementQuotes=new Map([['2026-11-24',{
  '159915':[53463454900,2.2946,2.292],
  '159919':[21332916600,4.2154,4.210]
}]]);
const annualDate='2025-12-31';
const start='2023-10-23';
const holdingReferenceDate='2024-09-23';
// Eastmoney daily closing prices for the starting session, without adjustment.
const startCloses={
  '510050':2.441,'510300':3.544,'159919':3.598,'510500':5.376,
  '512100':2.268,'159915':1.815,'510230':.999,'588080':.859
};
const star50ListingDate='2020-11-16';
const shareConversions={
  '2020-08-14':{'510230':5},
  '2022-08-26':{'510500':1.14539},
  '2022-09-02':{'512100':.36555},
  ...history.conversions
};
const listedOn=(code,date)=>code!=='588080'||date>=star50ListingDate;
const collectionInterval=300000;
const snapshotCheckInterval=60000;
const manualCheckInterval=60000;
const refreshWait=20000;

const yearMonths=['06-30','12-31'];
function nextHalfYear(date){
  const year=date.slice(0,4);
  const next=yearMonths.find(month=>date<year+'-'+month);
  return next?year+'-'+next:(Number(year)+1)+'-'+yearMonths[0];
}

function holdingTotals(detail){
  const eligible=detail.length;
  const coverage=detail.filter(fund=>Number.isFinite(fund.value)).length;
  const flowCoverage=detail.filter(fund=>Number.isFinite(fund.flow)).length;
  const total=field=>eligible&&detail.every(fund=>Number.isFinite(fund[field]))
    ?detail.reduce((sum,fund)=>sum+fund[field],0):null;
  return {eligible,coverage,flowCoverage,shares:total('shares'),value:total('value'),
    flow:total('flow'),modelTrade:total('modelTrade')};
}

function summarizeHoldings(series,ledger,start,lastReport,trackedFunds){
  const visible=series.filter(point=>point.date>=start);
  const latestIndex=visible.findLastIndex(point=>point.value!==null);
  const latest=visible[latestIndex]??null;
  return {
    series:visible,latest,previous:visible.findLast((point,index)=>index<latestIndex&&point.value!==null)??null,
    funds:ledger.get(latest?.date)??[],ledger,lastReport,trackedFunds
  };
}

function estimate({funds,rows,periods,conversions={},start}){
  const positions=new Map();
  const ledger=new Map();
  const series=[];
  let report=null,periodIndex=0;
  for(const [index,[date,quotes]] of rows.entries()){
    let reanchor=false;
    const nextDate=rows[index+1]?.[0];
    // A report dated on a market holiday describes the previous session's close.
    while(periodIndex<periods.length){
      const [period,holdings]=periods[periodIndex];
      if(period>date&&(!nextDate||period>=nextDate))break;
      periodIndex++;
      positions.clear();
      for(const [code,owners] of Object.entries(holdings)){
        positions.set(code,{
          owners,report:period,shares:owners.reduce((total,[,shares])=>total+shares,0),factor:1
        });
      }
      report=period;
      reanchor=true;
    }
    const detail=[];
    for(const [code,position] of positions){
      const [listed,nav]=quotes[code]??[];
      const prior=position.quote;
      const event=conversions[date]?.[code];
      if(event&&!reanchor)position.factor*=event;
      const pending=position.pending||(!event&&position.factor===1&&prior&&nav&&Math.abs(nav/prior.nav-1)>.25);
      position.pending=Boolean(pending);
      const available=listed>0&&nav>0&&!pending;
      let flow=null,modelTrade=null;
      if(available){
        const before=Math.round(position.shares*position.factor);
        if(prior){
          const change=listed-Math.round(prior.listed*position.factor);
          position.shares=Math.max(0,Math.min(listed,before+change));
          if(prior.date===series.at(-1)?.date){
            flow=change*nav;
            modelTrade=(position.shares-before)*nav;
          }
        }else{
          position.shares=before;
        }
        position.factor=1;
        position.quote={listed,nav,date};
      }
      detail.push({
        code,name:funds[code],owners:position.owners,report:position.report,
        shares:available?position.shares:null,value:available?position.shares*nav:null,
        flow,modelTrade,adjustmentPending:Boolean(pending)
      });
    }
    series.push({
      date,report,reanchor,carried:Boolean(report&&date>=nextHalfYear(report)),
      ...holdingTotals(detail)
    });
    ledger.set(date,detail);
  }
  return summarizeHoldings(series,ledger,start,periods.at(-1)?.[0]??null,Object.keys(funds).length);
}

const amount=text=>Math.round(Number(String(text??'').replaceAll(',',''))*10000);
const isSh=code=>code.startsWith('5');
const positive=value=>Number.isFinite(value)&&value>0;
const hasShares=quote=>Array.isArray(quote)&&positive(quote[0]);
const hasQuote=quote=>hasShares(quote)&&positive(quote[1]);
const isWeekday=date=>[1,2,3,4,5].includes(new Date(date).getUTCDay());

const hasClose=quote=>hasShares(quote)&&positive(quote[2]);
const complete=quote=>hasQuote(quote)&&hasClose(quote);
const marketValue=quote=>hasClose(quote)?quote[0]*quote[2]:null;

function compareValues(rows,ledger){
  const reference=rows.find(([date])=>date===start)?.[1]??{};
  const referenceShares=exchangeShareBackfill.get(start)??{};
  const annual=rows.find(([date])=>date===annualDate)?.[1]??{};
  const funds=disclosures.funds.map(({code,name,holders})=>{
    const last=rows.findLast(([,quotes])=>hasClose(quotes[code]));
    const date=last?.[0]??null;
    const current=last?.[1][code];
    const referenceQuote=[reference[code]?.[0]??referenceShares[code],null,reference[code]?.[2]??startCloses[code]];
    const referenceValue=marketValue(referenceQuote);
    const annualValue=marketValue(annual[code]);
    const currentValue=marketValue(current);
    const gap=referenceValue===null||currentValue===null?null:currentValue-referenceValue;
    const estimated=ledger.get(date)?.find(item=>item.code===code)?.shares;
    return {
      code,name,date,referenceValue,annualValue,currentValue,gap,
      gapPercent:gap===null?null:gap/referenceValue*100,
      referenceClose:referenceQuote[2]??null,annualClose:annual[code]?.[2]??null,
      currentClose:current?.[2]??null,
      annualHuijinValue:annualValue===null?null:holders.reduce((sum,holder)=>sum+holder.shares,0)*annual[code][2],
      estimatedHuijinValue:Number.isFinite(estimated)&&hasClose(current)?estimated*current[2]:null
    };
  });
  return {referenceDate:start,annualDate,latestDate:funds.map(fund=>fund.date).filter(Boolean).sort().at(-1)??null,funds};
}

function compareAnnualHoldings(rows,ledger,comparison,trackedFunds){
  const funds=comparison.funds;
  const referenceValue=funds.length===trackedFunds&&funds.every(fund=>Number.isFinite(fund.annualHuijinValue))
    ?funds.reduce((sum,fund)=>sum+fund.annualHuijinValue,0):null;
  let date=null,value=null;
  for(let i=rows.length-1;i>=0&&rows[i][0]>=comparison.annualDate;i--){
    const [day,quotes]=rows[i];
    const positions=ledger.get(day);
    if(positions.length!==trackedFunds||!positions.every(fund=>Number.isFinite(fund.shares)&&hasClose(quotes[fund.code])))continue;
    date=day;
    value=positions.reduce((sum,fund)=>sum+fund.shares*quotes[fund.code][2],0);
    break;
  }
  return {
    referenceDate:comparison.annualDate,referenceValue,date,value,
    percent:value!==null&&referenceValue>0?value/referenceValue*100:null
  };
}

function compareStartingHoldings(series,latest,trackedFunds){
  const reference=series.find(point=>point.date===holdingReferenceDate&&point.coverage===trackedFunds);
  const referenceValue=reference?.value??null;
  return {referenceDate:holdingReferenceDate,referenceValue,date:latest?.date??null,value:latest?.value??null,
    percent:latest&&referenceValue>0?latest.value/referenceValue*100:null};
}

const exchangeFunds=disclosures.funds.map(({code,name})=>({
  code,name,listedSince:code==='588080'?star50ListingDate:null
}));
function buildExchangeShareSeries(rows,marketDates,start,through){
  const quotesByDate=new Map(rows);
  const dates=[...new Set([...quotesByDate.keys(),...marketDates])].sort();
  const series=[];
  let previous=null;
  for(const date of dates){
    if(date>through)break;
    const quotes=quotesByDate.get(date)??{};
    const backfill=exchangeShareBackfill.get(date)??{};
    const listed=exchangeFunds.filter(({code})=>listedOn(code,date)).length;
    const perFund=exchangeFunds.map(({code})=>{
      if(!listedOn(code,date))return null;
      return hasShares(quotes[code])?quotes[code][0]:backfill[code]??null;
    });
    const coverage=perFund.filter(Number.isFinite).length;
    const shares=coverage===listed?perFund.reduce((sum,value)=>sum+(value??0),0):null;
    const entry=Boolean(previous&&previous.listed!==listed);
    if(date>=start){
      const changes=perFund.map((value,index)=>Number.isFinite(value)&&Number.isFinite(previous?.perFund[index])
        ?value-previous.perFund[index]:null);
      series.push({date,previousDate:previous?.date??null,shares,coverage,listed,perFund,changes,entry,
        converted:Object.keys(shareConversions[date]??{}),
        change:!entry&&shares!==null&&previous?.shares!=null?shares-previous.shares:null});
    }
    previous={date,perFund,shares,listed};
  }
  return {funds:exchangeFunds,series};
}

function estimateDailyFlow(rows,codes,date,marketDates){
  const result={date,value:null,coverage:0,navCoverage:0,trackedFunds:codes.length,weekday:isWeekday(date)};
  const index=rows.findLastIndex(([day])=>day===date);
  if(!result.weekday||index<1)return result;
  const [previousDay,previous]=rows[index-1];
  if(marketDates.some(day=>day>previousDay&&day<date))return result;
  const [,today]=rows[index];
  for(const code of codes){
    const current=today[code],prior=previous[code];
    if(!hasShares(current)||!hasShares(prior))continue;
    const nav=hasQuote(current),price=nav?current[1]:current[2];
    if(!positive(price))continue;
    const sameBasis=hasQuote(current)&&hasQuote(prior)?1:2;
    const factor=shareConversions[date]?.[code];
    if(!factor&&positive(current[sameBasis])&&positive(prior[sameBasis])&&
      Math.abs(current[sameBasis]/prior[sameBasis]-1)>.25)continue;
    result.value=(result.value??0)+(current[0]-Math.round(prior[0]*(factor??1)))*price;
    result.coverage++;
    if(nav)result.navCoverage++;
  }
  return result;
}

async function closingPrices(request,code,dates){
  if(!dates.length)return new Map();
  const query=new URLSearchParams({
    secid:(isSh(code)?'1.':'0.')+code,fields1:'f1,f2,f3,f4,f5,f6',fields2:'f51,f52,f53',
    klt:'101',fqt:'0',beg:dates[0].replaceAll('-',''),end:dates.at(-1).replaceAll('-',''),lmt:'40'
  });
  const prices=new Map();
  try{
    const {data}=JSON.parse(await request('https://push2his.eastmoney.com/api/qt/stock/kline/get?'+query,'utf-8',6000));
    if(data?.code===code){
      for(const row of data.klines??[]){
        const [date,,close]=row.split(',');
        if(dates.includes(date)&&positive(Number(close)))prices.set(date,Number(close));
      }
    }
  }catch{/* Try the second raw closing-price source. */}
  if(dates.every(date=>prices.has(date)))return prices;

  const symbol=(isSh(code)?'sh':'sz')+code;
  const fallback=new URLSearchParams({symbol,scale:'240',ma:'no',datalen:'40'});
  try{
    const raw=await request('https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_kline=/CN_MarketDataService.getKLineData?'+fallback,'utf-8',6000);
    for(const {day,close} of JSON.parse(raw.slice(raw.indexOf('['),raw.lastIndexOf(']')+1))){
      if(dates.includes(day)&&!prices.has(day)&&positive(Number(close)))prices.set(day,Number(close));
    }
  }catch{/* Wait for the missing close on a later check. */}
  return prices;
}

async function shShares(request,date){
  const query=new URLSearchParams({
    sqlId:'COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L',STAT_DATE:date,isPagination:'true',
    'pageHelp.pageSize':'2000','pageHelp.pageNo':'1','pageHelp.beginPage':'1','pageHelp.endPage':'1'
  });
  const data=JSON.parse(await request('https://query.sse.com.cn/commonQuery.do?'+query,'utf-8',7000));
  return new Map((data.pageHelp?.data??[]).filter(row=>row.STAT_DATE===date)
    .map(row=>[row.SEC_CODE,amount(row.TOT_VOL)]));
}

async function szShares(request,code,dates){
  const shares=new Map();
  if(!dates.length)return shares;
  // A date range can return an older session while the newest session is already
  // available on its own. Only accept rows explicitly stamped with the requested date.
  async function read(host,catalog,date){
    const query=new URLSearchParams({SHOWTYPE:'JSON',CATALOGID:catalog,TABKEY:'tab1',
      txtDm:code,txtStart:date,txtEnd:date,jjlb:'ETF',tab1PAGENO:'1',PAGENO:'1',random:String(Math.random())});
    try{
      const [result]=JSON.parse(await request(host+'/api/report/ShowReport/data?'+query,'utf-8',5500));
      for(const row of result?.data??[]){
        const value=amount(row.current_size);
        if(String(row.fund_code).trim()===code&&row.size_date===date&&positive(value))return value;
      }
    }catch{/* The other exchange host can still have the requested row. */}
    return null;
  }
  await Promise.all(dates.map(async date=>{
    const value=await read('https://fund.szse.cn','fund_jjgm',date)
      ??await read('https://www.szse.cn','scsj_fund_jjgm',date);
    if(value!==null)shares.set(date,value);
  }));
  return shares;
}

async function szFallbackShares(request,code,dates){
  if(!dates.length)return new Map();
  try{
    const html=await request(`https://www.etf.run/etf/SZSE/${code}`,'utf-8',6000,1000000);
    const text=html.replace(/\\"/g,'"');
    const fund=text.indexOf(`"etf":{"innerCode":"${code}.SZSE","exchange":"SZSE","code":"${code}"`);
    if(fund<0)return new Map();
    const match=text.slice(fund).match(/"recentDaily":(\[\{[\s\S]*?\}\])/);
    if(!match)return new Map();
    const result=new Map();
    for(const {tradeAt,shares} of JSON.parse(match[1])){
      if(!Number.isFinite(tradeAt)||!Number.isSafeInteger(shares)||shares<=0)continue;
      const local=new Date(tradeAt+8*3600000);
      if(Number.isNaN(local.getTime()))continue;
      const date=local.toISOString().slice(0,10);
      if(dates.includes(date))result.set(date,shares);
    }
    return result;
  }catch{return new Map();}
}

async function waitForCollection(checking){
  let timer;
  try{
    await Promise.race([checking,new Promise(resolve=>{timer=setTimeout(resolve,refreshWait);})]);
  }finally{
    clearTimeout(timer);
  }
}

function createStateTeamFlow({request,loadFund,now,dataDir}){
  if (!history.rows.length || !history.periods.length) return async()=>{throw new Error('尚未配置持仓历史快照')};
  const filename=dataDir&&path.join(dataDir,'state-team-huijin-eight-tail.json');
  const snapshotFile=dataDir&&path.join(dataDir,'state-team-szse-shares.json');
  const lastSeed=history.rows.at(-1)[0];
  const codes=Object.keys(history.periods.at(-1)[1]);
  const patches=new Map();
  const archiveRows=[...earlierQuotes,...history.rows];
  let collectedRows=archiveRows;
  let rows=archiveRows,result,lastCheck=-Infinity,lastCheckedAt=null,lastCollectionDay,checking,initialization=null;
  let marketDates=[];
  const dividends={...dividendSeed};
  let dividendCheck=-Infinity,refreshingDividends;
  let profitInput=null,profit=null;
  let snapshotVersion=0;

  async function officialSnapshots(through){
    if(!snapshotFile)return new Map();
    try{
      const raw=JSON.parse(await fs.readFile(snapshotFile,'utf8'));
      const snapshots=Object.entries(raw).filter(([date])=>/^\d{4}-\d{2}-\d{2}$/.test(date)&&date>=lastSeed&&date<=through);
      return new Map(snapshots.map(([date,row])=>[date,Object.fromEntries(codes.filter(code=>!isSh(code)&&
        Number.isSafeInteger(row?.[code])&&row[code]>0).map(code=>[code,row[code]]))]));
    }catch{return new Map();}
  }

  async function updateDividends(through){
    await Promise.allSettled(codes.filter(code=>dividends[code].through<through).map(async code=>{
      const html=await request(`https://fundf10.eastmoney.com/fhsp_${code}.html`,'utf-8',8000);
      dividends[code]={through,events:parseEtfDividends(html,code)};
      profitInput=null;
    }));
  }

  function rebuild(){
    collectedRows=[...new Map([...archiveRows,...patches]).entries()].sort(([a],[b])=>a.localeCompare(b));
    rows=collectedRows.map(([date,quotes])=>{
      const fallback=delayedSettlementQuotes.get(date);
      if(!fallback)return [date,quotes];
      const filled={...quotes};
      for(const [code,values] of Object.entries(fallback)){
        filled[code]=values.map((value,index)=>positive(quotes[code]?.[index])?quotes[code][index]:value);
      }
      return [date,filled];
    });
    const {series,ledger}=modelHuijinHoldings({
      rows,funds:disclosures.funds,periods:history.periods,interimDate:disclosures.interimAsOf,annualDate,
      shareBackfill:exchangeShareBackfill,navBackfill:huijinNavBackfill,conversions:shareConversions,holdingTotals
    });
    result=summarizeHoldings(series,ledger,start,annualDate,codes.length);
    result.valueComparison=compareValues(rows,result.ledger);
    result.holdingRatio=compareStartingHoldings(result.series,result.latest,result.trackedFunds);
    result.annualHoldingRatio=compareAnnualHoldings(rows,result.ledger,result.valueComparison,result.trackedFunds);
  }
  async function initialize(){
    if(!filename)return;
    try{
      const saved=JSON.parse(await fs.readFile(filename,'utf8'));
      for(const [date,quotes] of saved){
        if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<lastSeed||!quotes)continue;
        const valid=Object.entries(quotes).filter(([code,quote])=>codes.includes(code)&&hasShares(quote));
        if(valid.length)patches.set(date,Object.fromEntries(valid));
      }
    }catch{/* The bundled history is available on first start or after a cache failure. */}
  }
  async function update(settledDay){
    if(isQuiescing())return;
    const anchor='510300';
    const [market,snapshots]=await Promise.all([loadFund(anchor).then(fund=>fund.history).catch(()=>[]),officialSnapshots(settledDay)]);
    if(market.length)marketDates=market.filter(({date,nav})=>date>lastSeed&&nav>0).map(({date})=>date);
    const stored=new Map(collectedRows);
    const stale=collectedRows.slice(-6).filter(([date,quotes])=>date>=lastSeed&&
      codes.some(code=>!complete(quotes[code])||quotes[code][3]==='etf.run'));
    const candidates=market.filter(({date,nav})=>date>lastSeed&&date<=settledDay&&nav>0&&!stored.has(date)&&isWeekday(date))
      .map(({date})=>date);
    if(settledDay>lastSeed&&!stored.has(settledDay))candidates.push(settledDay);
    for(const [date,shares] of snapshots){
      if(Object.entries(shares).some(([code,value])=>value!==stored.get(date)?.[code]?.[0]||stored.get(date)[code][3]==='etf.run'))candidates.push(date);
    }
    const pendingDates=[...new Set([...stale.map(([date])=>date),...candidates])].sort();
    const dates=pendingDates.length>10?[...pendingDates.slice(0,9),pendingDates.at(-1)]:pendingDates;
    if(!dates.length)return;
    const [navs,sz,closes]=await Promise.all([
      Promise.all(codes.map(async code=>{
        const data=code===anchor?market:await loadFund(code).then(fund=>fund.history).catch(()=>[]);
        return new Map(data.map(p=>[p.date,p.nav]));
      })),
      Promise.all(codes.map(async code=>{
        if(isSh(code))return null;
        const missing=dates.filter(date=>!snapshots.get(date)?.[code]&&
          (!hasShares(stored.get(date)?.[code])||stored.get(date)[code][3]==='etf.run'));
        const direct=await szShares(request,code,missing);
        const backup=dataDir?await szFallbackShares(request,code,missing.filter(date=>!direct.has(date))):new Map();
        return {direct,backup};
      })),
      Promise.all(codes.map(code=>closingPrices(request,code,dates.filter(date=>!hasClose(stored.get(date)?.[code])))
        .catch(()=>new Map())))
    ]);
    let changed=false;
    for(const date of dates){
      if(isQuiescing())return;
      const original=stored.get(date)??{};
      const needed=codes.some(code=>isSh(code)&&!hasShares(original[code]));
      const sh=needed?await shShares(request,date).catch(()=>new Map()):null;
      const quotes={...original};
      let dateChanged=false;
      for(const [i,code] of codes.entries()){
        const previous=original[code];
        const official=isSh(code)?sh?.get(code):snapshots.get(date)?.[code]??sz[i].direct.get(date);
        const backup=sz[i]?.backup.get(date);
        const listed=official??(hasShares(previous)?previous[0]:backup);
        if(!positive(listed))continue;
        const mirrored=!official&&(previous?.[3]==='etf.run'||!hasShares(previous)&&positive(backup));
        if(complete(previous)&&listed===previous[0]&&mirrored===(previous[3]==='etf.run'))continue;
        const nav=hasQuote(previous)?previous[1]:navs[i].get(date)??null;
        const close=hasClose(previous)?previous[2]:closes[i].get(date)??null;
        if(listed!==previous?.[0]||nav!==(previous[1]??null)||close!==(previous[2]??null)||mirrored!==(previous[3]==='etf.run')){
          quotes[code]=mirrored?[listed,nav,close,'etf.run']:[listed,nav,close];
          dateChanged=true;
        }
      }
      if(dateChanged){
        patches.set(date,quotes);
        changed=true;
      }
    }
    if(!changed)return;
    rebuild();
    if(filename){
      const temp=filename+'.tmp';
      await fs.writeFile(temp,JSON.stringify([...patches]),{mode:0o600});
      await fs.rename(temp,filename);
    }
  }
  let derivedCache=null;
  function currentMarketDays(){
    const local=new Date(now()+8*3600000);
    const today=local.toISOString().slice(0,10);
    const settled=new Date(local);
    if(local.getUTCHours()<15)settled.setUTCDate(settled.getUTCDate()-1);
    while([0,6].includes(settled.getUTCDay()))settled.setUTCDate(settled.getUTCDate()-1);
    return {today,settledDay:settled.toISOString().slice(0,10)};
  }
  async function syncIfNeeded({refresh=false}={}){
    await (initialization??=initialize());
    const {today,settledDay}=currentMarketDays();
    if(!result)rebuild();
    const version=snapshotFile?await fs.stat(snapshotFile).then(info=>info.mtimeMs).catch(()=>0):0;
    const interval=refresh?manualCheckInterval:collectionInterval;
    if(!checking&&(version!==snapshotVersion||settledDay!==lastCollectionDay||now()-lastCheck>=interval)&&rows.at(-1)[0]<=today){
      snapshotVersion=version;
      lastCheck=now();
      lastCollectionDay=settledDay;
      checking=track(()=>update(settledDay)).catch(()=>{}).finally(()=>{
        lastCheckedAt=now();
        checking=null;
      });
    }
    if(refresh&&checking)await waitForCollection(checking);
    if(dataDir&&!refreshingDividends&&now()-dividendCheck>=collectionInterval&&codes.some(code=>dividends[code].through<settledDay)){
      dividendCheck=now();
      refreshingDividends=track(()=>updateDividends(settledDay)).finally(()=>{refreshingDividends=null;});
    }
    return {today,settledDay};
  }
  async function read(date,{refresh=false}={}){
    const {today,settledDay}=await syncIfNeeded({refresh});
    const {ledger,...summary}=result;
    if(date)return {date,funds:date>=result.series[0]?.date?(ledger.get(date)??[]):[]};
    if(profitInput?.result!==result||profitInput.marketDates!==marketDates){
      profit=summarizeProfit(result.series,ledger,dividends,marketDates);
      profitInput={result,marketDates};
      derivedCache=null;
    }
    if(!derivedCache||derivedCache.result!==result||derivedCache.marketDates!==marketDates||
        derivedCache.today!==today||derivedCache.settledDay!==settledDay){
      const exchangeShares=buildExchangeShareSeries(rows,marketDates,start,settledDay);
      const newest=exchangeShares.series.at(-1);
      const missingShares=newest?exchangeShares.funds.filter((fund,i)=>newest.perFund[i]===null)
        .map(({code})=>code):[];
      const latestQuotes=rows.findLast(([day])=>day===newest?.date)?.[1];
      const fallbackShares=codes.filter(code=>latestQuotes?.[code]?.[3]==='etf.run');
      const indexCosts=summarizeIndexCosts(ledger,shareConversions,profit?.ranges[0]);
      const chinextCost=indexCosts.find(group=>group.symbol==='sz399006')?.funds[0]??null;
      const todayFlow=estimateDailyFlow(rows,codes,today,marketDates);
      derivedCache={result,marketDates,today,settledDay,exchangeShares,missingShares,fallbackShares,indexCosts,chinextCost,todayFlow};
    }
    const {exchangeShares,missingShares,fallbackShares,indexCosts,chinextCost,todayFlow}=derivedCache;
    return {...summary,todayFlow,exchangeShares,profit,chinextCost,indexCosts,
      sync:{checking:Boolean(checking),lastCheckedAt,missingShares,...(fallbackShares.length?{fallbackShares}:{})}};
  }

  if(dataDir){
    schedule(()=>syncIfNeeded().catch(()=>{}),snapshotCheckInterval);
  }
  return read;
}

module.exports={estimate,createStateTeamFlow,stateTeamStart:start};
