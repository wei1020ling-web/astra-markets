'use strict';
const base=require('./market-forecast'),artifact=(require('./market-data').loadMarketData('forecast-adaptive-data.json'));
const DAY=86400000;
const EXTRA={dax:{name:'德国DAX'},india:{name:'印度NIFTY50'},brazil:{name:'巴西圣保罗指数',us:true},sox:{name:'费城半导体指数',us:true},cny:{name:'美元兑人民币',lag:2},sse:{name:'上证指数'},sse5:{name:'上证前五日动量'}};
function normalize(h){return (h||[]).filter(p=>p&&/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&Number.isFinite(p.value)&&p.value>0).sort((a,b)=>a.date.localeCompare(b.date))}
function frozenScore(models,values){return models.reduce((total,m)=>{const sum=m.keys.reduce((v,key,i)=>v+m.weights[i]*(values[key]-m.means[i])/m.scales[i],m.meanY);return total+(sum>=0?1:-1)},0)}
function makeAdaptiveForecast(histories,now=Date.now(),data=artifact){
 if (!data) return {available:false,reason:'尚未配置该模型的训练快照'};
 const local=base.shanghaiNow(now),keys=[...new Set(data.frozenModels.flatMap(m=>m.keys))],series={};
 const priorReplay=data.nested.records.slice(-30);
 for(const key of keys.filter(k=>k!=='sse5')){const def=EXTRA[key];if(!def||!histories[key])return {available:false,reason:'所需指数数据尚未齐全',recentReplay:priorReplay};series[key]=def.us?base.closedUsHistory(histories[key],now,980):normalize(histories[key]);}
 const sse=normalize(histories.sse).filter(p=>p.date<local.date||(p.date===local.date&&local.minutes>=905));series.sse=sse;
 function features(date){const values={},details=[];
  for(const key of keys){const def=EXTRA[key];if(!def)return null;
   if(key==='sse5'){const prior=sse.filter(p=>p.date<date);if(prior.length<6)return null;const last=prior.at(-1),prev=prior.at(-6);values[key]=(last.value/prev.value-1)*100;details.push({key,name:def.name,date:last.date});continue}
   const seriesForKey=series[key]||[],cutoff=def.lag===2?new Date(Date.parse(date+'T00:00:00Z')-DAY).toISOString().slice(0,10):date,pair=base.priorPair(seriesForKey,cutoff);if(!pair)return null;
   values[key]=(pair[1].value/pair[0].value-1)*100;details.push({key,name:def.name,date:pair[1].date});
  }
  return Object.values(values).every(Number.isFinite)?{values,details}:null;
 }
 const nowFeatures=features(local.date),inWindow=!['Sat','Sun'].includes(local.weekday)&&local.minutes>=390&&local.minutes<905&&sse.at(-1)?.date===base.previousWeekday(local.date);
 const eligible=inWindow&&nowFeatures&&base.currentFactors(nowFeatures.details,local.date),v=eligible?frozenScore(data.frozenModels,nowFeatures.values):null;
 const signal=v===null?null:{date:local.date,direction:v>=0?'偏涨':'偏跌'};
 const after=[];for(let i=1;i<sse.length;i++){const day=sse[i];if(day.date<=data.cutoff)continue;const f=features(day.date),actual=(day.value/sse[i-1].value-1)*100;if(f&&base.currentFactors(f.details,day.date)&&Number.isFinite(actual)&&actual!==0)after.push({date:day.date,predicted:frozenScore(data.frozenModels,f.values),actual});}
 const latest=base.rollingAccuracy([...data.nested.records,...after]);
 return {available:true,id:'adaptive',name:'全球指标滚动选模策略',requested:1000,count:data.nested.count,hits:data.nested.hits,hitRate:data.nested.hitRate,start:data.nested.start,end:data.nested.end,signal,rolling:latest,cutoff:data.cutoff,selectionNote:'每 50 个有效交易日用过去 150 日选模，在后续 50 日检验；截止后固定最近选出的五模型投票。历史已被研究，非实时预测记录。',forward:{count:after.length,hits:after.filter(r=>(r.predicted>=0)===(r.actual>0)).length},factorDates:nowFeatures?.details||[],recentReplay:[...priorReplay,...after.slice(-30)]};
}
module.exports={makeAdaptiveForecast,frozenScore,EXTRA};
