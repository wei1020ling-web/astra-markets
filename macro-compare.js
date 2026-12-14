'use strict';
const MacroCompare=(()=>{
 const months={'1m':1,'3m':3,'6m':6,'1y':12,'3y':36,'5y':60,'10y':120};
 function prepare(indices,range='3m'){
  if(!Array.isArray(indices)||indices.length!==2||!months[range])throw new Error('指数对比数据不可用');
  const maps=indices.map(index=>new Map((index.history||[]).filter(p=>/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&Number.isFinite(p.value)&&p.value>0).map(p=>[p.date,p.value])));
  const common=[...maps[0].keys()].filter(d=>maps[1].has(d)).sort();if(common.length<2)throw new Error('暂无足够的共同交易日期');
  const endDate=common.at(-1),end=new Date(endDate+'T00:00:00Z'),day=end.getUTCDate();end.setUTCDate(1);end.setUTCMonth(end.getUTCMonth()-months[range]);end.setUTCDate(Math.min(day,new Date(Date.UTC(end.getUTCFullYear(),end.getUTCMonth()+1,0)).getUTCDate()));
  const cutoff=end.toISOString().slice(0,10),dates=common.filter(d=>d>=cutoff);if(dates.length<2)throw new Error('所选时间范围内共同交易数据不足');
  const colors=['#bc743c','#237a61'];
  const series=indices.map((index,i)=>{const base=maps[i].get(dates[0]);return {code:index.code,name:index.name,color:colors[i],points:dates.map(date=>({date,t:Date.parse(date+'T00:00:00Z'),rawValue:maps[i].get(date),value:maps[i].get(date)/base*100}))}});
  const values=series.flatMap(s=>s.points.map(p=>p.value)),low=Math.min(...values),high=Math.max(...values),pad=Math.max((high-low)*.12,1);
  return {series,baseDate:dates[0],endDate:dates.at(-1),start:Date.parse(dates[0]+'T00:00:00Z'),end:Date.parse(dates.at(-1)+'T00:00:00Z'),low:low-pad,high:high+pad,comparison:'period100',label:'归一化指数',title:'美元指数与上证指数走势对比'};
 }
 return Object.freeze({prepare});
})();
if(typeof module!=='undefined')module.exports=MacroCompare;
