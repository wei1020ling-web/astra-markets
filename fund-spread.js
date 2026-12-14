'use strict';

const FundSpread=(()=>{
  const periods=Object.freeze([21,63,126]);
  const validationStart='2024-01-01';
  const entryDelay=2;
  const holdingDays=21;

  function alignedHistory(funds){
    function actualNav(code){
      const rows=funds.find(fund=>fund.code===code)?.history||[];
      return new Map(rows.filter(row=>row.source!=='index'&&
        /^\d{4}-\d{2}-\d{2}$/.test(row.date)&&
        Number.isFinite(Date.parse(row.date))&&
        Number.isFinite(row.cumulativeNav)&&row.cumulativeNav>0)
        .map(row=>[row.date,row.cumulativeNav]));
    }
    const south=actualNav('008163');
    const long=actualNav('519981');
    return [...south.keys()].filter(date=>long.has(date)).sort()
      .map(date=>({date,south:south.get(date),long:long.get(date)}));
  }

  function difference(start,end){
    return 100*(end.south/start.south-end.long/start.long);
  }

  function quantile(sorted,fraction){
    const position=(sorted.length-1)*fraction;
    const index=Math.floor(position);
    return sorted[index]+(sorted[Math.ceil(position)]-sorted[index])*(position-index);
  }

  function calculate(rows,period){
    const points=rows.slice(period).map((row,index)=>{
      const base=rows[index];
      return {date:row.date,baseDate:base.date,south:100*(row.south/base.south-1),
        long:100*(row.long/base.long-1),value:difference(base,row)};
    });
    const calibration=points.filter(point=>point.date<validationStart).map(point=>point.value).sort((a,b)=>a-b);
    if(calibration.length<252)return null;
    const lower=Math.min(0,quantile(calibration,.15));
    const upper=Math.max(0,quantile(calibration,.85));
    const side=value=>value>upper?'long':value<lower?'south':'inside';
    let previousSide='inside';
    let previousEnd=-1;
    let lastCrossing=null;
    const stats={south:{count:0,wins:0,positive:0},long:{count:0,wins:0,positive:0}};
    for(const [index,point] of points.entries()){
      const direction=side(point.value);
      const crosses=direction!=='inside'&&direction!==previousSide;
      previousSide=direction;
      if(point.date<validationStart||!crosses)continue;
      lastCrossing={date:point.date,direction};
      const signalIndex=index+period;
      const entry=rows[signalIndex+entryDelay];
      const endIndex=signalIndex+entryDelay+holdingDays;
      const exit=rows[endIndex];
      if(!exit||signalIndex<=previousEnd)continue;
      previousEnd=endIndex;
      const result=stats[direction];
      const relative=difference(entry,exit);
      result.count++;
      if((direction==='south'?relative:-relative)>0)result.wins++;
      if(exit[direction]>entry[direction])result.positive++;
    }
    const latest=points.at(-1);
    return {period,points:points.filter(point=>point.date>=validationStart),lower,upper,
      latest,side:side(latest.value),lastCrossing,stats};
  }

  function analyze(funds){
    const rows=alignedHistory(funds);
    return periods.map(period=>calculate(rows,period)).filter(Boolean);
  }

  return Object.freeze({analyze,validationStart,entryDelay,holdingDays});
})();

if(typeof module!=='undefined')module.exports=FundSpread;
