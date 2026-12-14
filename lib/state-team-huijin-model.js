'use strict';

const positive=value=>Number.isFinite(value)&&value>0;
const bound=(shares,listed)=>Math.max(0,Math.min(listed,shares));
const sumOwners=owners=>owners.reduce((total,[,shares])=>total+shares,0);
const reportSession=(samples,date)=>samples.findLastIndex(sample=>sample.date<=date);

function buildSamples(rows,funds,shareBackfill,navBackfill,conversions){
  const units=funds.map(()=>1);
  const lastQuotes=funds.map(()=>null);
  return rows.map(([date,quotes],index)=>{
    const listedFallback=shareBackfill.get(date),navFallback=navBackfill.get(date);
    const observations=funds.map(({code},i)=>{
      const factor=conversions[date]?.[code]??1;
      units[i]*=factor;
      const listed=quotes[code]?.[0]??listedFallback?.[code];
      const nav=quotes[code]?.[1]??navFallback?.[code];
      const previous=lastQuotes[i];
      const adjustmentPending=Boolean(previous&&(previous.adjustmentPending||
        (positive(nav)&&previous.units===units[i]&&Math.abs(nav/previous.nav-1)>.25)));
      const valid=positive(listed)&&positive(nav)&&!adjustmentPending;
      const normalizedListed=listed/units[i];
      const move=positive(listed)&&previous?normalizedListed-previous.normalizedListed:0;
      if(positive(listed)&&positive(nav))lastQuotes[i]={normalizedListed,nav,units:units[i],adjustmentPending};
      return {listed,nav,factor,units:units[i],normalizedListed,move,
        previousListed:previous?.normalizedListed,valid,adjustmentPending,
        shares:null,report:null,owners:null};
    });
    return {date,index,observations,disclosed:false,entry:false,constraint:false};
  });
}

function attribution(observation,shares,activity){
  const {move,previousListed}=observation;
  if(!positive(previousListed)||!move)return 0;
  const aligned=activity.filter(peer=>Math.sign(peer.move)===Math.sign(move)).length;
  // Broad and material moves carry a larger weight than ordinary subscriptions.
  const broad=aligned/activity.length>=.75&&Math.abs(move)/previousListed>=.004;
  const weight=broad?.85:Math.max(.15,bound(shares/previousListed,1))*.5;
  return move*weight;
}

function advance(samples,fundIndex,first,last,initial,entry,endpoint){
  const path=[];
  let shares=initial;
  for(let i=first+1;i<=last;i++){
    const {observations}=samples[i];
    const observation=observations[fundIndex];
    if(observation.valid){
      const activity=observations.filter((peer,j)=>entry[j]<i&&peer.valid&&positive(peer.previousListed));
      shares=bound(shares+attribution(observation,shares,activity),observation.normalizedListed);
    }
    path.push(shares);
  }
  const end=samples[last].observations[fundIndex];
  const target=endpoint?.shares!==undefined?endpoint.shares/end.units
    :endpoint?.ceiling!==undefined?Math.min(shares,endpoint.ceiling/end.units):shares;
  // Make historical paths meet the report without assigning the whole gap to one day.
  const correction=target-shares;
  for(const [offset,forecast] of path.entries()){
    const observation=samples[first+offset+1].observations[fundIndex];
    if(!observation.valid)continue;
    const interpolated=forecast+correction*(offset+1)/path.length;
    observation.shares=Math.round(bound(interpolated,observation.normalizedListed)*observation.units);
  }
  if(endpoint?.shares!==undefined&&end.valid)end.shares=endpoint.shares;
  return target;
}

function modelHuijinHoldings({rows,funds,periods,interimDate,annualDate,shareBackfill,navBackfill,conversions,holdingTotals}){
  const samples=buildSamples(rows,funds,shareBackfill,navBackfill,conversions);
  const reports=periods.map(([date,ownership])=>({date,ownership,index:reportSession(samples,date)}))
    .filter(report=>report.index>=0);
  const fundReports=funds.map(({code})=>reports.filter(report=>report.ownership[code]));
  const entries=fundReports.map(reports=>reports[0]?.index??Infinity);
  const interimIndex=reportSession(samples,interimDate);
  const hasInterim=samples.at(-1).date>=interimDate&&interimIndex>reports.at(-1).index;
  if(hasInterim)samples[interimIndex].constraint=true;

  for(const [i,fund] of funds.entries()){
    const named=fundReports[i];
    if(!named.length)continue;
    let last=null,shares;
    for(const report of named){
      const sample=samples[report.index];
      const observation=sample.observations[i];
      const owners=report.ownership[fund.code];
      const count=sumOwners(owners);
      if(last)advance(samples,i,last.index,report.index,shares,entries,{shares:count});
      else if(observation.valid)observation.shares=count;
      if(!last&&report.index>0)sample.entry=true;
      sample.disclosed=true;
      shares=count/observation.units;
      last=report;
    }
    let from=last.index;
    if(hasInterim&&positive(fund.interim?.institutionShares)){
      shares=advance(samples,i,from,interimIndex,shares,entries,{ceiling:fund.interim.institutionShares});
      from=interimIndex;
    }
    advance(samples,i,from,samples.length-1,shares,entries);

    let reportIndex=0;
    for(let index=entries[i];index<samples.length;index++){
      if(named[reportIndex+1]?.index===index)reportIndex++;
      const {date,ownership}=named[reportIndex];
      const observation=samples[index].observations[i];
      observation.report=date;
      observation.owners=ownership[fund.code];
    }
  }

  const ledger=new Map();
  const series=samples.map(({date,index,observations,entry,disclosed,constraint})=>{
    const detail=observations.flatMap((observation,i)=>{
      const {report,owners,shares,nav,listed,factor,adjustmentPending}=observation;
      if(!report)return [];
      const prior=samples[index-1]?.observations[i];
      const comparable=Number.isFinite(shares)&&Number.isFinite(prior?.shares);
      return [{
        code:funds[i].code,name:funds[i].name,owners,report,shares,adjustmentPending,
        value:shares===null?null:shares*nav,
        flow:comparable?(listed-Math.round(prior.listed*factor))*nav:null,
        modelTrade:comparable?(shares-Math.round(prior.shares*factor))*nav:null
      }];
    });
    const report=detail.map(position=>position.report).sort().at(-1)??null;
    ledger.set(date,detail);
    return {date,report,entry,disclosed,constraint,reanchor:false,annualAnchor:date===annualDate,
      retrospective:date<annualDate||(hasInterim&&index<interimIndex),
      ...holdingTotals(detail)};
  });
  return {series,ledger};
}

module.exports={modelHuijinHoldings};
