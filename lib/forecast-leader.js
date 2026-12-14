'use strict';
const base=require('./market-forecast'),legacy=require('./forecast-optimizer'),global=require('./forecast-global-research');
function makeForecastLeader(histories,now,forecast){
 const opt=forecast.optimization,expanded=forecast.globalResearch;
 if(!opt?.available||!expanded?.available||!Array.isArray(expanded.members)||!expanded.members.length)return {available:false,reason:'候选模型的数据不完整，暂时无法公平比较'};
 const globalData=global.build(histories,now),raw=base.constructRows(globalData.series).rows,old=legacy.buildRows(histories,now).rows,cutoff=legacy.RESEARCH_CUTOFF;
 const idx=rows=>new Map(rows.map((r,i)=>[r.date,i]));const a=idx(raw),b=idx(old),c=idx(globalData.rows);
 const dates=globalData.rows.filter(r=>r.date<=cutoff&&a.get(r.date)>=252&&b.get(r.date)>=252&&c.get(r.date)>=252).map(r=>r.date).slice(-1000);
 if(dates.length<2)return {available:false,reason:'共同历史不足，暂时无法比较'};
 const wanted=new Set(dates),basePred=[],legacyPred=[];
 const prefix=legacy.cumulative(old),config={indices:opt.selectedIndices,lambda:opt.lambda};
 for(const date of dates){const i=a.get(date),j=b.get(date),x=raw[i],y=old[j];basePred.push({date,predicted:base.predict(base.fit(raw.slice(Math.max(0,i-504),i)),x.x),actual:x.y});legacyPred.push({date,predicted:legacy.predict(legacy.fitWindow(prefix,j,config),y.x),actual:y.y})}
 const rows=globalData.rows.filter(r=>r.date<=cutoff),k=globalData.factors.length,prefixes={returns:global.stats(rows,k),direction:global.stats(rows,k,true)},start=c.get(dates[0]),end=rows.length;
 const members=expanded.members.map(x=>({indices:x.indices,window:x.window,mode:x.mode,lambda:x.lambda}));
 if(members.some(x=>!Array.isArray(x.indices)||!x.indices.length))return {available:false,reason:'扩展模型配置不完整'};
 const parts=members.map(x=>global.evaluate(x,rows,prefixes,k,start,end)),globalPred=parts[0].map((r,i)=>({...r,predicted:parts.length===1?r.predicted:parts.reduce((sum,p)=>sum+(p[i].predicted>=0?1:-1),0)})).filter(r=>wanted.has(r.date));
 const assess=(id,name,records,rolling,signal)=>{const v=base.rollingAccuracy(records,[1000])[0];return {id,name,...v,rolling,signal}};
 const options=[assess('base','原版五指标',basePred,forecast.evaluation.rolling,forecast.signal),assess('legacy',opt.name,legacyPred,opt.rolling,opt.signal),assess('global',expanded.name,globalPred,expanded.rolling,expanded.signal)];
 if(options.some(x=>x.count!==dates.length))return {available:false,reason:'候选模型共同日期不完整'};
 options.sort((x,y)=>y.hits-x.hits||x.name.localeCompare(y.name));
 const winner=options[0],signal=winner.signal?{date:winner.signal.date,direction:winner.signal.direction||(winner.signal.estimate>=0?'偏涨':'偏跌')}:null;
 return {available:true,name:winner.name,id:winner.id,requested:1000,count:winner.count,hits:winner.hits,hitRate:winner.hitRate,start:winner.start,end:winner.end,signal,rolling:winner.rolling,cutoff,comparisonCount:options.length,selectionNote:'根据同一历史区间回看比较三个既有候选，部分日期也用于选模；存在事后选择偏差，并非真实事前择优或未来准确率。'};
}
module.exports={makeForecastLeader};
