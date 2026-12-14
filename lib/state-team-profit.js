'use strict';

const cutoff='2020-01-01';
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
const positive=value=>Number.isFinite(value)&&value>0;

function parseEtfDividends(html,code){
  if(html.match(/var\s+strbzdm\s*=\s*'([0-9]{6})'/)?.[1]!==code)throw Error('分红档案基金代码不匹配');
  const table=html.match(/<table\b[^>]*>[\s\S]*?<\/table>/gi)?.find(s=>s.includes('权益登记日')&&s.includes('除息日')&&s.includes('分红发放日'));
  if(!table)throw Error('找不到分红记录');
  if(table.includes('暂无分红信息'))return [];
  const rows=table.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)?.slice(1)??[];
  if(!rows.length)throw Error('分红记录格式异常');
  return rows.flatMap(row=>{
    const cells=[...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(match=>match[1].replace(/<[^>]+>/g,'').trim());
    const date=cells[2];
    const distribution=cells[3]?.match(/^每(\d+)份派现金\s*([\d.]+)\s*元$/);
    if(!datePattern.test(date)||!distribution||!positive(Number(distribution[1]))||!positive(Number(distribution[2])))throw Error('分红记录格式异常');
    return date>=cutoff?[{date,amount:Number(distribution[2])/Number(distribution[1])}]:[];
  });
}

function summarizeProfit(series,ledger,dividends,marketDates=[]){
  const dividendsThrough=Object.values(dividends).map(record=>record.through).sort()[0]??null;
  const initial=series[0];
  if(!positive(initial?.value)||!dividendsThrough||initial.date>dividendsThrough)return {dividendsThrough,ranges:[]};
  const cashByDate=new Map();
  for(const [code,record] of Object.entries(dividends)){
    for(const event of record.events){
      if(!cashByDate.has(event.date))cashByDate.set(event.date,new Map());
      const day=cashByDate.get(event.date);
      day.set(code,(day.get(code)??0)+event.amount);
    }
  }
  const dates=new Set(series.map(point=>point.date));
  const unobserved=marketDates.filter(date=>!dates.has(date)).sort();
  const positions=new Map(ledger.get(initial.date).map(fund=>[fund.code,{
    code:fund.code,name:fund.name,initialValue:fund.value,value:fund.value,netBuy:0,dividend:0,profit:0
  }]));
  const points=[{date:initial.date,profit:0,dayProfit:null,netBuy:0,value:initial.value,dividend:0,returnPercent:0}];
  let index=1,netBuy=0,dividend=0,pausedDate=null,pendingDividendDate=null;
  for(let i=1;i<series.length;i++){
    const current=series[i],prior=series[i-1];
    if(current.date>dividendsThrough){pendingDividendDate=current.date;break;}
    const missing=unobserved.find(date=>date>prior.date&&date<current.date);
    if(missing||current.reanchor||!Number.isFinite(current.value)||!Number.isFinite(prior.value)){
      pausedDate=missing??current.date;break;
    }
    const oldFunds=new Map(ledger.get(prior.date).map(fund=>[fund.code,fund]));
    const today=ledger.get(current.date);
    if(!today||[...oldFunds.keys()].some(code=>!today.some(fund=>fund.code===code))){pausedDate=current.date;break;}
    const steps=today.map(fund=>{
      const old=oldFunds.get(fund.code);
      // A newly listed ETF contributes capital at its first observed NAV.
      const trade=old?fund.modelTrade:current.entry?fund.value:null;
      const perShare=cashByDate.get(current.date)?.get(fund.code)??0;
      return {fund,trade,cash:(old?.shares??0)*perShare,previous:old?.value??0};
    });
    if(steps.some(step=>!Number.isFinite(step.trade)||!Number.isFinite(step.fund.value)||!Number.isFinite(step.cash))){pausedDate=current.date;break;}
    let dayProfit=0;
    for(const {fund,trade,cash,previous} of steps){
      const state=positions.get(fund.code)??{code:fund.code,name:fund.name,initialValue:0,netBuy:0,dividend:0,profit:0};
      const gain=fund.value-previous-trade+cash;
      state.value=fund.value;state.netBuy+=trade;state.dividend+=cash;state.profit+=gain;
      positions.set(fund.code,state);
      netBuy+=trade;dividend+=cash;dayProfit+=gain;
    }
    if(positive(prior.value)&&index!==null)index*=1+dayProfit/prior.value;
    else index=null;
    points.push({date:current.date,profit:current.value-initial.value-netBuy+dividend,dayProfit,netBuy,
      dividend,value:current.value,returnPercent:Number.isFinite(index)?(index-1)*100:null});
  }
  const range={start:initial.date,initialValue:initial.value,latest:points.at(-1),pausedDate,pendingDividendDate,points,
    funds:[...positions.values()].sort((a,b)=>b.profit-a.profit)};
  return {dividendsThrough,ranges:[range]};
}

function summarizePositionCost(ledger,code,conversions,until,since=''){
  let start=null,latest=null,shares=0,cost=0;
  for(const [date,funds] of ledger){
    if(date<since)continue;
    if(date>until)break;
    const fund=funds.find(position=>position.code===code);
    if(!fund)continue;
    shares=Math.round(shares*(conversions[date]?.[code]??1));
    if(fund.adjustmentPending||!Number.isFinite(fund.shares)||!Number.isFinite(fund.value))continue;
    if(!start){
      if(fund.shares<=0)continue;
      start=date;
    }
    const nav=fund.shares>0?fund.value/fund.shares:null;
    if(fund.shares>shares)cost+=(fund.shares-shares)*nav;
    else if(fund.shares<shares)cost*=fund.shares/shares;
    shares=fund.shares;
    latest={code,start,date,report:fund.report,shares,nav,cost,unitCost:shares>0?cost/shares:null};
  }
  return latest;
}

function reconcilePositionCost(ledger,code,conversions,range){
  const fund=range?.funds.find(position=>position.code===code);
  if(!fund)return null;
  const position=summarizePositionCost(ledger,code,conversions,range.latest.date,range.start);
  if(position?.date!==range.latest.date)return null;
  const capital=fund.initialValue+fund.netBuy;
  const netCapital=capital-fund.dividend;
  return {...position,name:fund.name,value:fund.value,netCapital,realized:position.cost-capital,unrealized:fund.value-position.cost,
    dividend:fund.dividend,cumulative:fund.profit};
}

const indexGroups=[
  ['sh000300','沪深 300',['510300','159919']],
  ['sh000905','中证 500',['510500']],
  ['sh000016','上证 50',['510050']],
  ['sh000688','科创 50',['588080']],
  ['sh000018','上证 180 金融',['510230']],
  ['sz399006','创业板指',['159915']],
  ['sh000852','中证 1000',['512100']],
];

function summarizeIndexCosts(ledger,conversions,range){
  if(!range)return [];
  return indexGroups.map(([symbol,name,codes])=>{
    const funds=codes.map(code=>reconcilePositionCost(ledger,code,conversions,range));
    const group={symbol,name,codes,date:range.latest.date,start:range.start};
    if(funds.some(fund=>!fund))return {...group,funds:[],partial:true};
    const sums=Object.fromEntries(['value','cost','netCapital','realized','unrealized','dividend','cumulative']
      .map(key=>[key,funds.reduce((amount,fund)=>amount+fund[key],0)]));
    return {...group,...sums,funds};
  });
}

module.exports={parseEtfDividends,summarizeProfit,summarizePositionCost,reconcilePositionCost,summarizeIndexCosts};
