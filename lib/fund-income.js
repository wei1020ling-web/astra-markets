'use strict';

const {parseOverseasQuotes}=require('./fund-estimate');

const easternClock=new Intl.DateTimeFormat('en-CA',{
  timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23',weekday:'short',
});

function easternTime(seconds){
  const parts=Object.fromEntries(easternClock.formatToParts(seconds*1000).map(({type,value})=>[type,value]));
  return {date:parts.year+'-'+parts.month+'-'+parts.day,
    minute:Number(parts.hour)*60+Number(parts.minute),weekday:parts.weekday};
}

function parseNightQuote(html,symbol,now){
  if(!html.includes('"resolved_symbol":"BOATS:'+symbol+'"'))return null;
  const fragment=html.match(/"daily_bar"\s*:\s*(\{[^{}]+\})/)?.[1];
  if(!fragment)return null;
  try{
    const bar=JSON.parse(fragment);
    const price=Number(bar.close),timestamp=Number(bar.update_time),dayStart=Number(bar.time);
    if(!Number.isFinite(price)||!(price>0&&timestamp>0&&dayStart>0&&timestamp*1000<=now))return null;
    const local=easternTime(timestamp);
    const evening=local.minute>=1200&&local.weekday!=='Fri'&&local.weekday!=='Sat';
    const morning=local.minute<240&&local.weekday!=='Sat'&&local.weekday!=='Sun';
    if(!evening&&!morning)return null;
    const expectedDay=Date.parse(local.date+'T00:00:00Z')+(evening?86400000:0);
    if(dayStart*1000!==expectedDay)return null;
    return {price,date:new Date(expectedDay).toISOString().slice(0,10)};
  }catch(_){return null}
}

function parsePremarketQuotes(raw,symbols,now){
  const allowed=new Set(symbols);
  const quotes=new Map();
  for(const row of raw?.data??[]){
    const symbol=/^(?:NASDAQ|NYSE|AMEX|CBOE):(.+)$/.exec(row.s)?.[1];
    const [price,timestamp]=row.d??[];
    if(!allowed.has(symbol)||!Number.isFinite(price)||price<=0||!Number.isFinite(timestamp)||
      timestamp<=0||timestamp*1000>now)continue;
    const local=easternTime(timestamp);
    if(local.minute<240||local.minute>=570||local.weekday==='Sat'||local.weekday==='Sun')continue;
    quotes.set(symbol,{price,date:local.date});
  }
  return quotes;
}

function summarizeFundIncome(report,regular,night,pre,now){
  const dates=[...night.values(),...pre.values()].map(quote=>quote.date);
  const date=dates.sort().at(-1)??null;
  const regularDate=[...regular.values()].map(quote=>quote.time.slice(0,10)).filter(value=>value<date).sort().at(-1);
  const round=value=>Math.round(value*10000)/10000;
  function sessionEstimate(fund,session){
    let contribution=0,covered=0;
    if(date){
      for(const holding of fund.holdings){
        if(holding.market!=='US')continue;
        const regularQuote=regular.get('us'+holding.symbol),quote=session.get(holding.symbol);
        if(!regularQuote||quote?.date!==date)continue;
        const tradeDate=regularQuote.time.slice(0,10);
        const base=tradeDate===date?regularQuote.previous:tradeDate===regularDate?regularQuote.price:null;
        if(!(base>0))continue;
        contribution+=holding.weight*(quote.price/base-1);
        covered+=holding.weight;
      }
    }
    return {percent:covered?round(contribution):null,covered:round(covered)};
  }
  return {date,reportDate:report.date,fetchedAt:now,funds:report.funds.map(fund=>({
    code:fund.code,night:sessionEstimate(fund,night),pre:sessionEstimate(fund,pre),
  }))};
}

function createFundIncome({report,request,fetcher,cached,now}){
  const weights=new Map();
  for(const fund of report.funds){
    for(const holding of fund.holdings){
      if(holding.market==='US')weights.set(holding.symbol,(weights.get(holding.symbol)??0)+holding.weight);
    }
  }
  const symbols=[...weights].sort((a,b)=>b[1]-a[1]).slice(0,16).map(([symbol])=>symbol);
  const tickers=symbols.flatMap(symbol=>['NASDAQ:','NYSE:','AMEX:','CBOE:'].map(exchange=>exchange+symbol));
  async function loadPremarket(time){
    const response=await fetcher('https://scanner.tradingview.com/america/scan',{
      method:'POST',headers:{'Content-Type':'application/json','User-Agent':'Mozilla/5.0'},
      body:JSON.stringify({symbols:{tickers},columns:['premarket_close','premarket_time']}),
      signal:AbortSignal.timeout(4000),
    });
    if(!response.ok)throw Error('盘前行情暂不可用');
    return parsePremarketQuotes(await response.json(),symbols,time);
  }
  async function loadNight(time){
    const night=new Map();
    let index=0;
    await Promise.all(Array.from({length:6},async()=>{
      while(index<symbols.length){
        const symbol=symbols[index++];
        try{
          const html=await request('https://www.tradingview.com/symbols/BOATS-'+encodeURIComponent(symbol)+'/',null,3500);
          const quote=parseNightQuote(html,symbol,time);
          if(quote)night.set(symbol,quote);
        }catch(_){}
      }
    }));
    return night;
  }
  return ()=>cached('fund-income',120000,async()=>{
    const time=now();
    const [regular,night,pre]=await Promise.all([
      request('https://qt.gtimg.cn/q='+symbols.map(symbol=>'us'+symbol).join(','),'gb18030',4000)
        .then(parseOverseasQuotes).catch(()=>new Map()),
      loadNight(time),
      loadPremarket(time).catch(()=>new Map()),
    ]);
    return summarizeFundIncome(report,regular,night,pre,now());
  });
}

module.exports={createFundIncome,parseNightQuote,parsePremarketQuotes,summarizeFundIncome};
