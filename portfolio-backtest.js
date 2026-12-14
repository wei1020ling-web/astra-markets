'use strict';
const PortfolioBacktest=(()=>{
 // Optional licensed index history can be supplied by the caller.
 const southernIndex=[];
 const DAY=86400000,frequencies=Object.freeze({monthly:'按月平衡',quarterly:'按季度平衡',semiannual:'按半年平衡',annual:'按一年平衡',none:'不平衡'});
 function extendSouthern(fund,index=southernIndex){
  const history=(fund.history||[]).slice().sort((a,b)=>a.date.localeCompare(b.date));
  const first=history.find(p=>Number.isFinite(p.nav)&&p.nav>0&&Number.isFinite(p.cumulativeNav));
  if(!first||Math.abs(first.nav-first.cumulativeNav)>1e-6)return fund;
  const anchor=index.find(p=>p[0]===first.date);
  if(!anchor||!Number.isFinite(anchor[1])||anchor[1]<=0)return fund;
  const previous=index.filter(p=>p[0]<first.date&&Number.isFinite(p[1])&&p[1]>0).map(([date,value])=>{const days=(Date.parse(first.date+'T00:00:00Z')-Date.parse(date+'T00:00:00Z'))/DAY;const adjusted=value/anchor[1]*first.nav*Math.exp(.005*days/365);return {date,nav:adjusted,cumulativeNav:adjusted,source:'index'};});
  return {...fund,history:[...previous,...history]};
 }
 function totalReturn(history){
  const sorted=(history||[]).filter(p=>/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&Number.isFinite(Date.parse(p.date+'T00:00:00Z'))&&Number.isFinite(p.nav)&&p.nav>0).sort((a,b)=>a.date.localeCompare(b.date));
  const unique=[...new Map(sorted.map(p=>[p.date,p])).values()];
  // 跳过累计净值缺失的日期仅在前后累计分红一致时可安全计算跨期收益。
  const rows=unique.filter((p,i)=>{if(Number.isFinite(p.cumulativeNav)&&p.cumulativeNav>0)return true;const previous=unique[i-1],next=unique[i+1];if(previous&&next&&Number.isFinite(previous.cumulativeNav)&&Number.isFinite(next.cumulativeNav)&&Math.abs((previous.cumulativeNav-previous.nav)-(next.cumulativeNav-next.nav))<1e-6)return false;throw new Error('分红数据不完整，暂时无法准确回测');});
  if(!rows.length)throw new Error('缺少单位净值，暂时无法回测');
  if(rows.some(p=>!Number.isFinite(p.cumulativeNav)||p.cumulativeNav<=0))throw new Error('分红数据不完整，暂时无法准确回测');
  let wealth=100;const points=[{date:rows[0].date,index:wealth}];
  for(let i=1;i<rows.length;i++){
   const previous=rows[i-1],current=rows[i];
   const dividend=(current.cumulativeNav-current.nav)-(previous.cumulativeNav-previous.nav);
   if(dividend < -0.000001)throw new Error('净值存在折算或修正，暂时无法准确回测');
   wealth*= (current.nav+Math.max(0,dividend))/previous.nav;
   if(!Number.isFinite(wealth)||wealth<=0)throw new Error('收益数据异常，暂时无法回测');
   points.push({date:current.date,index:wealth});
  }
  return points;
 }
 function period(date,frequency){const year=date.slice(0,4),month=Number(date.slice(5,7));if(frequency==='monthly')return date.slice(0,7);if(frequency==='quarterly')return year+'Q'+Math.ceil(month/3);if(frequency==='semiannual')return year+'H'+Math.ceil(month/6);return year;}
 function cutoffFor(end,range){if(range==='all')return '';const months=({'1m':1,'2m':2,'3m':3,'4m':4,'6m':6,'9m':9,'1y':12,'3y':36,'5y':60})[range];if(!months)throw new Error('回测区间无效');const d=new Date(end+'T00:00:00Z'),day=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-months);const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();d.setUTCDate(Math.min(day,last));return d.toISOString().slice(0,10);}
 function simulate(funds,{range='all',rebalance='monthly',weight=0.5,allowedDates=null,preparedHistories=null}={}){
  if(!Number.isFinite(weight)||weight<0||weight>1)throw new Error('持仓比例须在 0% 至 100% 之间');
  if(!Array.isArray(funds)||funds.length!==2)throw new Error('需要两只基金的数据');
  if(!Object.hasOwn(frequencies,rebalance))throw new Error('再平衡频率无效');
  const histories=preparedHistories||funds.map(f=>totalReturn(f.history)),maps=histories.map(rows=>new Map(rows.map(p=>[p.date,p.index])));
  const common=histories[0].filter(p=>maps[1].has(p.date)&&(!allowedDates||allowedDates.has(p.date))).map(p=>p.date);if(common.length<2)throw new Error('共同净值日不足，暂时无法回测');
  const cutoff=cutoffFor(common.at(-1),range),dates=common.filter(date=>date>=cutoff);if(dates.length<2)throw new Error('所选区间共同净值日不足');
  const simulatedDates=new Set((funds[0].history||[]).filter(p=>p.source==='index').map(p=>p.date));
  const start=dates[0],end=dates.at(-1),base=maps.map(m=>m.get(start));let shares=base.map((x,i)=>100*(i===0?weight:1-weight)/x),count=0,peak=100,drawdown=0;
  const points=[],benchmarks=[[],[]],trades=[];
  for(let i=0;i<dates.length;i++){
   const date=dates[i],prices=maps.map(m=>m.get(date));let values=shares.map((s,j)=>s*prices[j]),value=values[0]+values[1];
   peak=Math.max(peak,value);drawdown=Math.min(drawdown,value/peak-1);
   for(let j=0;j<2;j++)benchmarks[j].push({date,t:Date.parse(date+'T00:00:00Z'),value:prices[j]/base[j]*100,source:j===0&&simulatedDates.has(date)?'index':undefined});
   if(rebalance!=='none'&&i>0&&i<dates.length-1&&period(date,rebalance)!==period(dates[i+1],rebalance)){
    values=[value*weight,value*(1-weight)];shares=prices.map((x,j)=>values[j]/x);count++;trades.push(date);
   }
   points.push({date,t:Date.parse(date+'T00:00:00Z'),value,source:simulatedDates.has(date)?'index':undefined,weights:values.map(v=>v/value)});
  }
  const final=points.at(-1),years=(Date.parse(end+'T00:00:00Z')-Date.parse(start+'T00:00:00Z'))/DAY/365.2425;
  const returns=points.slice(1).map((p,i)=>p.value/points[i].value-1);
  const mean=returns.reduce((a,b)=>a+b,0)/returns.length;
  const variance=returns.length>1?returns.reduce((sum,r)=>sum+(r-mean)**2,0)/(returns.length-1):0;
  const sharpe=variance>1e-20?mean/Math.sqrt(variance)*Math.sqrt(252):null;
  return {sharpe,range,rebalance,label:frequencies[rebalance],start,end,points,benchmarks,trades,rebalanceCount:count,totalReturn:final.value/100-1,annualized:years>0?Math.pow(final.value/100,1/years)-1:null,maxDrawdown:drawdown,finalWeights:final.weights,finalValue:final.value};
 }
 function model(result,funds){
  const series=funds.map((f,i)=>({code:f.code,name:i===0?'南方红利低波联接 A':'长信标普 100',color:i===0?'#1d8065':'#c77c39',points:result.benchmarks[i]}));
  series.push({code:'portfolio',name:'50/50 组合 · '+result.label,color:'#486fc0',points:result.points});
  const values=series.flatMap(s=>s.points.map(p=>p.value)),low=Math.min(...values),high=Math.max(...values),pad=Math.max((high-low)*.12,1);
  return {series,start:result.points[0].t,end:Math.max(result.points.at(-1).t,result.points[0].t+DAY),low:low-pad,high:high+pad,comparison:'period100',label:'资产指数',title:'两只基金各 50% 的组合历史回测'};
 }
 // 从前高计算每段回撤，未恢复的回撤以样本末日为止并标记。
 function drawdownDuration(points){
  if(!points.length)return {days:0,ongoing:false};
  let peak=100,peakDate=points[0].date,underwater=false,best={days:0,ongoing:false};
  for(const p of points){
   if(p.value>=peak){if(underwater){const days=(Date.parse(p.date+'T00:00:00Z')-Date.parse(peakDate+'T00:00:00Z'))/DAY;if(days>best.days)best={days,ongoing:false,start:peakDate,end:p.date};}peak=p.value;peakDate=p.date;underwater=false;}
   else underwater=true;
  }
  if(underwater){const end=points.at(-1).date,days=(Date.parse(end+'T00:00:00Z')-Date.parse(peakDate+'T00:00:00Z'))/DAY;if(days>=best.days)best={days,ongoing:true,start:peakDate,end};}
  return best;
 }
 const STRATEGY_WARMUP=252;
 const STRATEGY_BENCHMARKS={
  hold50:{id:'hold50',name:'50/50 买入持有',weight:.5,buyAndHold:true},
  southern:{id:'southern',name:'100% 南方红利低波',weight:1,buyAndHold:true},
  overseas:{id:'overseas',name:'100% 所选海外基金',weight:0,buyAndHold:true}
 };
 const EXPERIMENT_FAMILIES=[
  ['trend','趋势过滤'],['momentum','相对动量'],['reversal','反向轮动'],
  ['dual','趋势与动量双确认'],['two-signals','趋势与动量双投票'],
 ];
 const EXPERIMENT_WINDOWS=[['1m',1],['3m',3],['6m',6],['1y',12]];
 const EXPERIMENT_OVERWEIGHTS=[55,65,75,85,95];
 const EXPERIMENT_VARIANTS=EXPERIMENT_FAMILIES.flatMap(([type,label])=>
  EXPERIMENT_WINDOWS.flatMap(([window,months])=>EXPERIMENT_OVERWEIGHTS.map(percent=>({
   id:`variant-${type}-${window}-${percent}`,
   name:`${months} 个月${label}（${percent}/${100-percent}）`,
   windows:[window],type,overweight:percent/100,
  }))));
 const compareSignal=(a,b)=>a===b ? .5 : Number(a>b);
 const averageSignal=(a,b)=>(a+b)/2;
 const relative=window=>compareSignal(window.overseas,window.southern);
 const trend=window=>compareSignal(window.overseas,0);
 const riskAdjusted=window=>compareSignal(window.overseas/window.overseasVol,window.southern/window.southernVol);
 const EXPANDED_RULES=[
  ['momentum-pair','双窗口动量',(short,long)=>averageSignal(relative(short),relative(long))],
  ['reversal-pair','双窗口反转',(short,long)=>1-averageSignal(relative(short),relative(long))],
  ['reversal-momentum','短反转长动量',(short,long)=>averageSignal(1-relative(short),relative(long))],
  ['momentum-reversal','短动量长反转',(short,long)=>averageSignal(relative(short),1-relative(long))],
  ['acceleration','相对动量加速',(short,long)=>compareSignal(short.spread/short.months,long.spread/long.months)],
  ['trend-pair','双窗口海外趋势',(short,long)=>averageSignal(trend(short),trend(long))],
  ['confirmation','双窗口同向确认',(short,long)=>{
   const signals=[relative(short),relative(long),trend(short),trend(long)];
   if(signals.every(v=>v===1))return 1;
   if(signals.every(v=>v===0))return 0;
   return .5;
  }],
  ['regime','趋势状态切换',(short,long)=>long.overseas>0?1-relative(short):relative(long)],
  ['risk-adjusted','波动调整动量',(short,long)=>averageSignal(riskAdjusted(short),riskAdjusted(long))],
  ['drawdown-filter','回撤过滤动量',(short,long)=>Math.min(long.overseasDip,long.southernDip)<-.08?
   compareSignal(short.overseasDip,short.southernDip):relative(long)],
 ];
 const EXPANDED_SIGNALS=new Map(EXPANDED_RULES.map(([id,,signal])=>[id,signal]));
 const WINDOW_PAIRS=[['1m','3m',1,3],['2m','6m',2,6],['3m','9m',3,9],['4m','1y',4,12],['6m','1y',6,12]];
 const STRATEGY_SCHEDULES=[['5d','5日'],['10d','10日'],['month','月度'],['quarter','季度']];
 const STRATEGY_TIMING={
  month:['每月再平衡','每月首个共同净值日检查并调整仓位。'],
  quarter:['每季再平衡','每个自然季度的首个共同净值日检查并调整仓位。'],
  '5d':['每 5 个净值日再平衡','从初始买入日起，每隔 5 个共同净值日检查并调整仓位。'],
  '10d':['每 10 个净值日再平衡','从初始买入日起，每隔 10 个共同净值日检查并调整仓位。'],
 };
 const STRATEGY_RULE_TEXT={
  trend:'海外基金在回看期间上涨时加配海外，否则加配南方。',
  momentum:'加配回看期间涨幅较大的一只基金。收益相同则加配南方。',
  reversal:'加配回看期间涨幅较小的一只基金。收益相同则加配南方。',
  dual:'海外基金在回看期间上涨且跑赢南方时加配海外，否则加配南方。',
  'two-signals':'海外基金上涨、海外基金跑赢南方分别投一票。两票同向时加配获选基金，票数相同则各配 50%。',
  'momentum-pair':'短、长窗口各投一票给涨幅较大的基金。',
  'reversal-pair':'短、长窗口各投一票给涨幅较小的基金。',
  'reversal-momentum':'短窗口投给涨幅较小的一只，长窗口投给涨幅较大的一只。',
  'momentum-reversal':'短窗口投给涨幅较大的一只，长窗口投给涨幅较小的一只。',
  acceleration:'分别计算短、长窗口的月均相对动量。若海外相对南方的动量在短窗口更强，加配海外；若减弱，加配南方；相等时各配 50%。',
  'trend-pair':'短、长窗口各判断海外基金是否上涨。上涨投海外，下跌投南方，持平为中性。',
  confirmation:'两个窗口中，海外都上涨且都跑赢南方时加配海外。两个窗口中，海外都下跌且都跑输南方时加配南方。其他情况各配 50%。',
  regime:'海外基金在长窗口上涨时，加配短窗口涨幅较小的一只；否则加配长窗口涨幅较大的一只。用于决策的窗口收益持平时各配 50%。',
  'risk-adjusted':'短、长窗口各比较两只基金的窗口收益除以日收益波动率，分别投给比值更高的一只。',
  'drawdown-filter':'若任一基金距长窗口内高点下跌超过 8%，加配短窗口内距高点跌幅较小的一只；否则加配长窗口涨幅较大的一只。两只比较值相同则各配 50%。',
 };

 function describeStrategy(config){
  if(config.buyAndHold)return {frequency:'买入持有',timing:'只在区间起点买入。',rule:'初始买入后保持份额。'};
  const [frequency,timing]=STRATEGY_TIMING[config.schedule||'month'];
  if(config.weight!==undefined){
   const weight=Math.round(config.weight*100);
   return {frequency,timing,rule:`初始配置南方 ${weight}%、所选海外基金 ${100-weight}%。每次再平衡恢复该比例，期间仓位随净值变化。`};
  }
  const windows=config.rule?[config.short,config.long]:config.windows;
  const periods=windows.map(window=>window==='1y'?12:Number.parseInt(window,10)).join('／');
  const weight=Math.round((config.overweight??.8)*100);
  const rule=STRATEGY_RULE_TEXT[config.rule||config.type];
  const consensus=(config.windows?.length>1||['momentum-pair','reversal-pair','reversal-momentum','momentum-reversal','trend-pair','risk-adjusted'].includes(config.rule))
   ? '每个窗口先给出目标仓位，再取平均。' : '';
  return {frequency,timing,rule:`回看 ${periods} 个月。${rule} 加配时的目标比例为 ${weight}%／${100-weight}%。${consensus} 信号使用调仓前第 5 个共同净值日的数据。`};
 }
 const EXPANDED_VARIANTS=EXPANDED_RULES.flatMap(([rule,label])=>
  WINDOW_PAIRS.flatMap(([short,long,shortMonths,longMonths])=>
   EXPERIMENT_OVERWEIGHTS.flatMap(percent=>STRATEGY_SCHEDULES.map(([schedule,frequency])=>({
    id:`expanded-${rule}-${short}-${long}-${percent}-${schedule}`,
    name:`${label} ${shortMonths}/${longMonths}月 · ${percent}/${100-percent} · ${frequency}`,
    short,long,rule,overweight:percent/100,schedule,
   })))));
 function strategyRows(funds,endDate=''){
  if(!Array.isArray(funds)||funds.length!==3)throw Error('需要三只基金数据');
  const histories=funds.map(f=>totalReturn(endDate?f.history.filter(row=>row.date<=endDate):f.history));
  const maps=histories.map(history=>new Map(history.map(p=>[p.date,p.index])));
  const simulatedDates=new Set(funds[0].history.filter(row=>row.source==='index').map(row=>row.date));
  return histories[0].filter(p=>maps.slice(1).every(m=>m.has(p.date)))
   .map(p=>({date:p.date,prices:maps.map(m=>m.get(p.date)),simulated:simulatedDates.has(p.date)}));
 }
 function strategyBounds(funds){
  const rows=strategyRows(funds);
  if(rows.length<3)throw Error('至少需要 3 个共同净值日才能回测');
  return {start:rows[0].date,end:rows.at(-1).date};
 }
 function netAfterCosts(value,south,overseas,weight,costRate){
  let low=0,high=value;
  for(let i=0;i<35;i++){
   const net=(low+high)/2;
   const cost=(Math.abs(net*weight-south)+Math.abs(net*(1-weight)-overseas))*costRate;
   if(net+cost>value)high=net;else low=net;
  }
  return (low+high)/2;
 }
 function validStrategyDate(date){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const parsed=new Date(date+'T00:00:00Z');
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===date;
 }
 // 每种策略计算整个所选区间，信号可引用开始日前的历史净值。
 function strategyStudy(funds,{pair=1,costRate=.002,startDate='',endDate='',benchmark='fixed50'}={}){
  if(!Array.isArray(funds)||funds.length!==3||![1,2].includes(pair))throw Error('需要三只基金数据');
  if(!Number.isFinite(costRate)||costRate<0||costRate>.05)throw Error('交易费率须在 0% 至 5% 之间');
  if(benchmark!=='fixed50'&&!Object.hasOwn(STRATEGY_BENCHMARKS,benchmark))throw Error('请选择有效的基准');
  if((startDate&&!validStrategyDate(startDate))||(endDate&&!validStrategyDate(endDate))||
   (startDate&&endDate&&startDate>endDate))throw Error('请选择有效的起止日期，开始日不能晚于结束日');
  const rows=strategyRows(funds,endDate);
  const start=rows.findIndex(row=>row.date>=startDate);
  if(start<0||rows.length-start<3)throw Error('所选区间至少需要 3 个共同净值日');
  const configs=[
   {id:'fixed50',name:'固定南方 50%',weight:.5},
   {id:'fixed20',name:'固定南方 20%',weight:.2},
   {id:'fixed80',name:'固定南方 80%',weight:.8},
   {id:'trend6',name:'6 个月趋势过滤',windows:['6m'],type:'trend'},
   {id:'trend12',name:'12 个月趋势过滤',windows:['1y'],type:'trend'},
   {id:'momentum6',name:'6 个月相对动量',windows:['6m'],type:'momentum'},
   {id:'momentum12',name:'12 个月相对动量',windows:['1y'],type:'momentum'},
   {id:'momentum3',name:'3 个月相对动量（80/20）',windows:['3m'],type:'momentum'},
   {id:'momentum6-full',name:'6 个月强势基金轮动（100/0）',windows:['6m'],type:'momentum',overweight:1},
   {id:'momentum12-full',name:'12 个月强势基金轮动（100/0）',windows:['1y'],type:'momentum',overweight:1},
   {id:'momentum-vote',name:'3／6／12 个月动量投票',windows:['3m','6m','1y'],type:'momentum'},
   {id:'dual6',name:'6 个月趋势与动量双确认（90/10）',windows:['6m'],type:'dual',overweight:.9},
   {id:'trend3',name:'3 个月趋势过滤（80/20）',windows:['3m'],type:'trend'},
   {id:'trend12-full',name:'12 个月趋势切换（100/0）',windows:['1y'],type:'trend',overweight:1},
   {id:'trend-vote',name:'3／6／12 个月趋势投票',windows:['3m','6m','1y'],type:'trend'},
   {id:'reversal1',name:'1 个月反向轮动（80/20）',windows:['1m'],type:'reversal'},
   {id:'reversal3',name:'3 个月反向轮动（80/20）',windows:['3m'],type:'reversal'},
   ...EXPERIMENT_VARIANTS,
   ...EXPANDED_VARIANTS,
  ];
  const windowCache=new Map();
  function windowStats(window,signal,second){
   const key=`${window}:${signal}:${second}`;
   if(windowCache.has(key))return windowCache.get(key);
   const cutoff=cutoffFor(rows[signal].date,window);let lo=0,hi=signal;
   while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(rows[mid].date<=cutoff)lo=mid;else hi=mid-1;}
   if(rows[lo].date>cutoff)return null;
   function describe(asset){
    const base=rows[lo].prices[asset],last=rows[signal].prices[asset];
    let peak=base,previous=base,mean=0,squares=0;
    for(let j=lo+1;j<=signal;j++){
     const price=rows[j].prices[asset],change=price/previous-1,delta=change-mean;
     mean+=delta/(j-lo);
     squares+=delta*(change-mean);
     peak=Math.max(peak,price);
     previous=price;
    }
    return {base,last,dip:last/peak-1,vol:Math.max(1e-6,Math.sqrt(squares/Math.max(1,signal-lo-1)))};
   }
   const a=describe(second),b=describe(0);
   const stats={months:window==='1y'?12:Number.parseInt(window,10),overseas:a.last/a.base-1,southern:b.last/b.base-1,
    spread:Math.log(a.last/a.base)-Math.log(b.last/b.base),
    overseasDip:a.dip,southernDip:b.dip,overseasVol:a.vol,southernVol:b.vol};
   windowCache.set(key,stats);
   return stats;
  }
  function overseasVote(window,signal,second,type){
   const stats=windowStats(window,signal,second);
   if(!stats)return .5;
   const {overseas,southern}=stats;
   if(type==='trend')return Number(overseas>0);
   if(type==='dual')return Number(overseas>0&&overseas>southern);
   if(type==='reversal')return Number(overseas<southern);
   if(type==='two-signals')return (Number(overseas>0)+Number(overseas>southern))/2;
   return Number(overseas>southern);
  }
  function target(config,i,second){
   if(config.weight!==undefined)return config.weight;
   const signal=i-5;
   if(signal<0)return .5;
   let mix;
   if(config.rule){
    const short=windowStats(config.short,signal,second),long=windowStats(config.long,signal,second);
    const vote=EXPANDED_SIGNALS.get(config.rule);
    mix=short&&long?vote(short,long):.5;
   }else{
    mix=config.windows.reduce((sum,window)=>sum+overseasVote(window,signal,second,config.type),0)/config.windows.length;
   }
   const overweight=config.overweight??.8;
   return mix*(1-overweight)+(1-mix)*overweight;
  }
  const dates=rows.map(row=>Date.parse(row.date+'T00:00:00Z'));
  const months=rows.map(row=>row.date.slice(0,7));
  const quarters=rows.map(row=>Number(row.date.slice(0,4))*4+Math.floor((Number(row.date.slice(5,7))-1)/3));
  function run(config,start,end,second,detail=true,recordTrades=false){
   let southernShares=0,overseasShares=0,changes=0,costs=0,peak=100,dd=0;
   let value=100,peakIndex=start,underwater=false,duration={days:0,ongoing:false},mean=0,squares=0;
   const points=detail?[]:null;
   const trades=recordTrades?[]:null;
   const interval=config.schedule==='5d'?5:config.schedule==='10d'?10:0;
   const schedule=config.schedule==='quarter'?quarters:months;
   for(let i=start;i<=end;i++){
    const row=rows[i],previous=value,southernPrice=row.prices[0],overseasPrice=row.prices[second];
    let a=southernShares*southernPrice,b=overseasShares*overseasPrice;
    value=i===start?100:a+b;
    if(i===start||(!config.buyAndHold&&(interval?(i-start)%interval===0:schedule[i]!==schedule[i-1]))){
     const w=target(config,i,second),other=1-w;
     const net=netAfterCosts(value,a,b,w,costRate);
     const southernOrder=net*w-a,overseasOrder=net*other-b;
     if(i===start||Math.abs(southernOrder)+Math.abs(overseasOrder)>1e-7){
      changes++;
      if(trades)trades.push({date:row.date,signalDate:config.weight===undefined?rows[i-5]?.date??null:null,
       initial:i===start,southernBefore:i===start?null:a/value,southernTarget:w,
       southernOrder:southernOrder/value,overseasOrder:overseasOrder/value,fee:(value-net)/value});
     }
     costs+=value-net;
     value=net;
     a=value*w;b=value*other;
     southernShares=a/southernPrice;overseasShares=b/overseasPrice;
    }
    if(value>=peak){
     const days=(dates[i]-dates[peakIndex])/DAY;
     if(underwater&&days>duration.days)duration={days,ongoing:false,start:rows[peakIndex].date,end:row.date};
     peak=value;peakIndex=i;underwater=false;
    }else{
     dd=Math.min(dd,value/peak-1);underwater=true;
    }
    if(i>start){
     const change=value/previous-1,delta=change-mean;
     mean+=delta/(i-start);
     squares+=delta*(change-mean);
    }
    if(points)points.push({date:row.date,t:dates[i],value,weights:[a/value,b/value],
     source:row.simulated&&southernShares>0?'index':undefined});
   }
   const days=(dates[end]-dates[peakIndex])/DAY;
   if(underwater&&days>=duration.days)duration={days,ongoing:true,start:rows[peakIndex].date,end:rows[end].date};
   const totalReturn=value/100-1,years=(dates[end]-dates[start])/DAY/365.2425,variance=squares/(end-start-1);
   return {points,...(trades?{trades}:{}),totalReturn,annualized:(1+totalReturn)**(1/years)-1,maxDrawdown:dd,duration,
    sharpe:variance>1e-20?mean/Math.sqrt(variance)*Math.sqrt(252):null,changes,costs};
  }
  const evaluate=(config,detail=true)=>({config,performance:run(config,start,rows.length-1,pair,detail)});
  const results=configs.map(config=>evaluate(config,!config.rule));
  let selected=results.reduce((a,b)=>b.performance.annualized>a.performance.annualized?b:a);
  let shortest=results.reduce((a,b)=>b.performance.duration.days<a.performance.duration.days?b:a);
  const fixedResults=new Map(results.filter(result=>result.config.weight!==undefined)
   .map(result=>[result.config.weight,result]));
  let bestSharpeAllocation=null,bestDrawdownAllocation=null,bestAnnualizedAllocation=null;
  for(let percent=0;percent<=100;percent++){
   const weight=percent/100;
   const candidate=fixedResults.get(weight)??evaluate({id:'fixed'+percent,name:'固定南方 '+percent+'%',weight});
   const {sharpe,maxDrawdown,annualized}=candidate.performance;
   if(annualized>selected.performance.annualized)selected=candidate;
   if(candidate.performance.duration.days<shortest.performance.duration.days)shortest=candidate;
   if(!bestAnnualizedAllocation||annualized>bestAnnualizedAllocation.performance.annualized)bestAnnualizedAllocation=candidate;
   if(Number.isFinite(sharpe)&&(!bestSharpeAllocation||sharpe>bestSharpeAllocation.performance.sharpe))bestSharpeAllocation=candidate;
   const bestDrawdown=bestDrawdownAllocation?.performance;
   // Drawdown is signed, so the value closest to zero is the smallest loss.
   if(!bestDrawdown||maxDrawdown>bestDrawdown.maxDrawdown||
    (maxDrawdown===bestDrawdown.maxDrawdown&&annualized>bestDrawdown.annualized)){
    bestDrawdownAllocation=candidate;
   }
  }
  for(const result of new Set([bestSharpeAllocation,bestDrawdownAllocation,bestAnnualizedAllocation,selected,shortest])){
   if(result)result.performance=run(result.config,start,rows.length-1,pair,true,true);
  }
  function correlation(a,b){const x=a.slice(1).map((p,i)=>p.value/a[i].value-1),y=b.slice(1).map((p,i)=>p.value/b[i].value-1),mx=x.reduce((s,r)=>s+r,0)/x.length,my=y.reduce((s,r)=>s+r,0)/y.length;let xy=0,xx=0,yy=0;for(let i=0;i<x.length;i++){xy+=(x[i]-mx)*(y[i]-my);xx+=(x[i]-mx)**2;yy+=(y[i]-my)**2;}return xx*yy>1e-25?xy/Math.sqrt(xx*yy):null;}
  const baseline=results[0],other=run(configs[0],start,rows.length-1,pair===1?2:1);
  const singleAssets=[
   {code:'519981',performance:run(STRATEGY_BENCHMARKS.overseas,start,rows.length-1,1)},
   {code:'160213',performance:run(STRATEGY_BENCHMARKS.overseas,start,rows.length-1,2)},
   {code:'008163',performance:run(STRATEGY_BENCHMARKS.southern,start,rows.length-1,pair)},
  ];
  let reference=baseline;
  if(benchmark==='hold50')reference=evaluate(STRATEGY_BENCHMARKS.hold50);
  if(benchmark==='southern'||benchmark==='overseas'){
   reference={config:STRATEGY_BENCHMARKS[benchmark],performance:singleAssets[benchmark==='southern'?2:pair-1].performance};
  }
  const simulated=rows.slice(start).filter(row=>row.simulated);
  const simulation={
   start:simulated[0]?.date??null,end:simulated.at(-1)?.date??null,
   warmup:rows.slice(Math.max(0,start-STRATEGY_WARMUP),start).some(row=>row.simulated)
  };
  return {results,selected,shortest,bestSharpeAllocation,bestDrawdownAllocation,bestAnnualizedAllocation,singleAssets,baseline,benchmark:reference,correlation:correlation(baseline.performance.points,other.points),
   start:rows[start].date,end:rows.at(-1).date,costRate,simulation};
 }


  const spreadPeriods=Object.freeze([21,63,126]);
  const spreadBacktestStart='2017-01-01';
  const spreadFixedLevelsStart='2024-01-01';
  const spreadEntryDelay=2;
  const spreadHoldingDays=21;

  function alignSpreadHistory(funds,overseasCode,includeIndex=false){
    function cumulativeNav(code){
      const rows=funds.find(fund=>fund.code===code)?.history||[];
      return new Map(rows.filter(row=>((includeIndex&&code==='008163')||row.source!=='index')&&
        /^\d{4}-\d{2}-\d{2}$/.test(row.date)&&
        Number.isFinite(Date.parse(row.date))&&
        Number.isFinite(row.cumulativeNav)&&row.cumulativeNav>0)
        .map(row=>[row.date,row]));
    }
    const south=cumulativeNav('008163');
    const long=cumulativeNav(overseasCode);
    return [...south.keys()].filter(date=>long.has(date)).sort()
      .map(date=>({date,south:south.get(date).cumulativeNav,long:long.get(date).cumulativeNav,
        simulated:south.get(date).source==='index'}));
  }

  function spreadDifference(start,end){
    return 100*(end.south/start.south-end.long/start.long);
  }

  function spreadQuantile(sorted,fraction){
    const position=(sorted.length-1)*fraction;
    const index=Math.floor(position);
    return sorted[index]+(sorted[Math.ceil(position)]-sorted[index])*(position-index);
  }

  function spreadLevels(sorted){
    return {lower:Math.min(0,spreadQuantile(sorted,.15)),upper:Math.max(0,spreadQuantile(sorted,.85))};
  }

  function spreadSide(value,{lower,upper}){
    return value>upper?'long':value<lower?'south':'inside';
  }

  function spreadPoints(rows,period){
    return rows.slice(period).map((row,index)=>{
      const base=rows[index];
      return {date:row.date,baseDate:base.date,south:100*(row.south/base.south-1),
        long:100*(row.long/base.long-1),value:spreadDifference(base,row),
        source:row.simulated||base.simulated?'index':undefined};
    });
  }

  function calculateSpread(actual,rows,period){
    const calibration=spreadPoints(actual,period).filter(point=>point.date<spreadFixedLevelsStart)
      .map(point=>point.value).sort((a,b)=>a-b);
    if(calibration.length<252)return null;
    const levels=spreadLevels(calibration);
    const timeline=spreadTimeline(rows,period,levels);
    const points=timeline.filter(point=>point.date>=spreadBacktestStart);
    if(!points.length)return null;
    let previousEnd=-1;
    let lastCrossing=null;
    const stats={south:{count:0,wins:0,positive:0},long:{count:0,wins:0,positive:0}};
    for(const [index,point] of timeline.entries()){
      if(point.date<spreadBacktestStart||!point.crossing)continue;
      const direction=point.crossing;
      lastCrossing={date:point.date,direction};
      const signalIndex=index+period;
      const entry=rows[signalIndex+spreadEntryDelay];
      const endIndex=signalIndex+spreadEntryDelay+spreadHoldingDays;
      const exit=rows[endIndex];
      if(!exit||signalIndex<previousEnd)continue;
      previousEnd=endIndex;
      const result=stats[direction];
      const relative=spreadDifference(entry,exit);
      result.count++;
      if((direction==='south'?relative:-relative)>0)result.wins++;
      if(exit[direction]>entry[direction])result.positive++;
    }
    const latest=points.at(-1);
    const start=rows.find(row=>row.date>=spreadBacktestStart).date;
    const activeLevels={lower:latest.lower,upper:latest.upper};
    return {period,points,start,...activeLevels,fixedLevels:levels,latest,side:latest.side,lastCrossing,stats};
  }

  function analyzeFundSpread(funds,overseasCode='519981'){
    const southern=funds.find(fund=>fund.code==='008163');
    if(!southern)return [];
    const actual=alignSpreadHistory(funds,overseasCode);
    const rows=alignSpreadHistory(funds.map(fund=>fund===southern?extendSouthern(fund):fund),overseasCode,true);
    return spreadPeriods.map(period=>calculateSpread(actual,rows,period)).filter(Boolean);
  }

  const spreadCost=.003;
  const spreadWeights={south:.7,long:.3};

  function spreadTimeline(rows,period,fixedLevels){
    const history=[];
    let previous='inside';
    return spreadPoints(rows,period).map(point=>{
      const levels=point.date>=spreadFixedLevelsStart?fixedLevels:
        history.length>=60?spreadLevels(history):null;
      const direction=levels?spreadSide(point.value,levels):'inside';
      const crossing=direction!=='inside'&&direction!==previous?direction:null;
      previous=direction;
      if(point.date<spreadFixedLevelsStart){
        let left=0,right=history.length;
        while(left<right){
          const middle=(left+right)>>1;
          if(history[middle]<point.value)left=middle+1;else right=middle;
        }
        history.splice(left,0,point.value);
      }
      return {...point,lower:levels?.lower??null,upper:levels?.upper??null,side:direction,crossing};
    });
  }

  function spreadCrossings(rows,window){
    const crossings=new Map();
    for(const [index,point] of spreadTimeline(rows,window.period,window.fixedLevels).entries()){
      if(point.crossing)crossings.set(index+window.period,point.crossing);
    }
    return crossings;
  }

  function spreadPerformance(points){
    const returns=points.slice(1).map((point,index)=>point.value/points[index].value-1);
    const mean=returns.reduce((sum,value)=>sum+value,0)/returns.length;
    const variance=returns.reduce((sum,value)=>sum+(value-mean)**2,0)/Math.max(1,returns.length-1);
    let high=100,maxDrawdown=0;
    for(const point of points){
      high=Math.max(high,point.value);
      maxDrawdown=Math.min(maxDrawdown,point.value/high-1);
    }
    const years=(points.at(-1).t-points[0].t)/DAY/365.2425;
    const totalReturn=points.at(-1).value/100-1;
    return {totalReturn,annualized:(1+totalReturn)**(1/years)-1,maxDrawdown,
      sharpe:variance>1e-20?mean/Math.sqrt(variance)*Math.sqrt(252):null,
      duration:drawdownDuration(points)};
  }

  function runSpreadPortfolio(rows,start,crossings,switchAll=false){
    let shares=[0,0],target=.5,entry=null,exitAt=-1,signalCount=0;
    const points=[],adjustments=[];
    for(let i=start;i<rows.length;i++){
      const {date,prices,simulated}=rows[i];
      const monthStart=i===start||date.slice(0,7)!==rows[i-1].date.slice(0,7);
      const entering=i===entry?.executeAt;
      const exiting=i===exitAt;
      if(entering){
        target=entry.target;
        if(!switchAll)exitAt=i+spreadHoldingDays;
        signalCount++;
      }else if(exiting){
        target=.5;
      }
      let [south,long]=prices.map((price,index)=>price*shares[index]);
      let value=i===start?100:south+long;
      if(entering||exiting||monthStart&&(i===start||target===.5)){
        value=netAfterCosts(value,south,long,target,spreadCost);
        south=value*target;
        long=value*(1-target);
        shares=[south/prices[0],long/prices[1]];
        if(entering||exiting){
          adjustments.push({date,target,signalDate:entering?entry.signalDate:null,simulated});
        }
      }
      if(entering)entry=null;
      const direction=crossings.get(i);
      if(direction&&!entry&&i>=exitAt){
        const nextTarget=switchAll?Number(direction==='south'):spreadWeights[direction];
        if(!switchAll||nextTarget!==target){
          entry={target:nextTarget,signalDate:date,executeAt:i+spreadEntryDelay};
        }
      }
      points.push({date,t:Date.parse(date),value,source:simulated?'index':undefined});
    }
    return {points,target,pending:entry,signalCount,adjustments,...spreadPerformance(points)};
  }

  function backtestFundSpread(funds,windows,overseasCode='519981'){
    windows??=analyzeFundSpread(funds,overseasCode);
    const southern=funds.find(fund=>fund.code==='008163'),long=funds.find(fund=>fund.code===overseasCode);
    if(!southern||!long||!windows.length)throw Error('缺少两只基金的共同历史净值');
    const pair=[extendSouthern(southern),long];
    const prices=pair.map(fund=>new Map(totalReturn(fund.history).map(point=>[point.date,point.index])));
    const rows=alignSpreadHistory(pair,overseasCode,true).filter(row=>prices.every(series=>series.has(row.date)))
      .map(row=>({...row,prices:prices.map(series=>series.get(row.date))}));
    const start=rows.findIndex(row=>row.date>=spreadBacktestStart);
    if(start<0||rows.length-start<3)throw Error('共同净值日不足');
    const baseline=runSpreadPortfolio(rows,start,new Map());
    const signals=windows.map(window=>({period:window.period,crossings:spreadCrossings(rows,window)}));
    const strategies=signals.map(({period,crossings})=>({period,...runSpreadPortfolio(rows,start,crossings)}));
    const switchStrategies=signals.map(({period,crossings})=>({period,...runSpreadPortfolio(rows,start,crossings,true)}));
    return {baseline,strategies,switchStrategies,start:rows[start].date,end:rows.at(-1).date,
      simulationEnd:rows.findLast(row=>row.simulated)?.date??null};
  }

 return Object.freeze({frequencies,analyzeFundSpread,backtestFundSpread,totalReturn,simulate,model,extendSouthern,strategyStudy,strategyBounds,describeStrategy,drawdownDuration});
})();
if(typeof module!=='undefined')module.exports=PortfolioBacktest;
