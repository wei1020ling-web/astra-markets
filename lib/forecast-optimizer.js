'use strict';
const base=require('./market-forecast');
const DAY=86400000;
const EXTRA=[{key:'vix',name:'美股波动率 VIX',lag:1},{key:'cny',name:'美元兑人民币（延后一日）',lag:2},{key:'gold',name:'黄金期货（延后一日）',lag:2},{key:'brent',name:'布伦特原油（延后一日）',lag:2}];
const FACTORS=[...base.FACTORS,...EXTRA];
const FAMILIES=[
 ['原版五指标',[0,1,2,3,4]],['美股与上证',[0,1,4]],['纳指与上证',[0,4]],['纳指与港股',[0,2]],
 ['美股与波动率',[0,1,5]],['美股与汇率',[0,1,3,6]],['美股与商品',[0,1,7,8]],
 ['美股、港股与波动率',[0,1,2,5]],['跨市场六指标',[0,1,2,4,5,6]],
 ['汇率与商品',[3,6,7,8]],['纳指、波动率与商品',[0,5,7,8]],['全部九指标',[0,1,2,3,4,5,6,7,8]],
 ['全球风险与上证',[0,1,4,5,6,7,8]],['纳指、港股与汇率',[0,2,3,6]]
];
const RESEARCH_CUTOFF='2026-11-15';
// 枚举九个指标全部非空子集：包含所有单指标，不用测试期结果挑选。
const CANDIDATES=Array.from({length:(1<<FACTORS.length)-1},(_,i)=>{
 const indices=FACTORS.map((_,j)=>j).filter(j=>(i+1)&(1<<j));
 const known=FAMILIES.find(([,items])=>items.join('-')===indices.join('-'));
 const name=known?known[0]:indices.map(j=>FACTORS[j].name).join(' + ');
 return [20,200].map(lambda=>({name,indices,lambda,id:indices.join('-')+':'+lambda}));
}).flat();
function normalize(series){return (series||[]).filter(p=>p&&/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&Number.isFinite(p.value)&&p.value>0).sort((a,b)=>a.date.localeCompare(b.date));}
function extendedAt(date,series){
 const first=base.featuresAt(date,series);if(!first)return null;const values=[...first.values],details=[...first.details];
 for(const f of EXTRA){const cutoff=f.lag===2?new Date(Date.parse(date+'T00:00:00Z')-DAY).toISOString().slice(0,10):date,pair=base.priorPair(series[f.key],cutoff);if(!pair)return null;
  const [previous,last]=pair,age=(Date.parse(date+'T00:00:00Z')-Date.parse(last.date+'T00:00:00Z'))/DAY;if(age>5)return null;
  const change=(last.value/previous.value-1)*100;if(!Number.isFinite(change))return null;values.push(change);details.push({key:f.key,name:f.name,date:last.date,previousDate:previous.date,value:last.value,change});
 }
 return {values,details};
}
function safeSeries(histories,now){
 const local=base.shanghaiNow(now),series={};
 for(const f of FACTORS)series[f.key]=normalize(histories[f.key]);
 series.sse=series.sse.filter(p=>p.date<local.date||(p.date===local.date&&local.minutes>=905));
 series.nasdaq=base.closedUsHistory(series.nasdaq,now,970);series.sp500=base.closedUsHistory(series.sp500,now,970);series.dxy=base.closedUsHistory(series.dxy,now,1440);series.vix=base.closedUsHistory(series.vix,now,990);
 return {local,series};
}
function buildRows(histories,now){
 const {local,series}=safeSeries(histories,now),target=series.sse,rows=[];
 for(let i=2;i<target.length;i++){const t=target[i],features=extendedAt(t.date,series);if(!features)continue;const actual=(t.value/target[i-1].value-1)*100;if(!Number.isFinite(actual)||actual===0)continue;rows.push({date:t.date,x:features.values,y:actual,details:features.details});}
 return {rows,series,local};
}
function cumulative(rows){
 const k=FACTORS.length,prefix=[new Float64Array(2+k+k*k+k)];
 for(const r of rows){const a=new Float64Array(prefix.at(-1));a[0]+=r.y;a[1]+=r.y>0?1:0;for(let j=0;j<k;j++){a[2+j]+=r.x[j];a[2+k+k*k+j]+=r.x[j]*r.y;for(let l=0;l<k;l++)a[2+k+j*k+l]+=r.x[j]*r.x[l]}prefix.push(a)}
 return prefix;
}
function solve(a,b){const n=b.length,m=a.map((r,i)=>[...r,b[i]]);for(let k=0;k<n;k++){let pivot=k;for(let i=k+1;i<n;i++)if(Math.abs(m[i][k])>Math.abs(m[pivot][k]))pivot=i;[m[k],m[pivot]]=[m[pivot],m[k]];if(Math.abs(m[k][k])<1e-10)throw new Error('模型数据不足');const v=m[k][k];for(let j=k;j<=n;j++)m[k][j]/=v;for(let i=0;i<n;i++){if(i===k)continue;const d=m[i][k];for(let j=k;j<=n;j++)m[i][j]-=d*m[k][j]}}return m.map(r=>r[n]);}
function fitWindow(prefix,end,config){
 const start=Math.max(0,end-504),n=end-start,k=FACTORS.length,old=prefix[start],last=prefix[end],get=i=>last[i]-old[i];if(n<252)throw new Error('训练数据不足');
 const meanY=get(0)/n,means=[],scales=[];for(const j of config.indices){const mean=get(2+j)/n,variance=Math.max(0,get(2+k+j*k+j)/n-mean*mean);means.push(mean);scales.push(Math.sqrt(variance)||1)}
 const a=config.indices.map((j,ix)=>config.indices.map((l,iy)=>(get(2+k+j*k+l)-n*means[ix]*means[iy])/(scales[ix]*scales[iy])+(ix===iy?config.lambda:0)));
 const b=config.indices.map((j,ix)=>(get(2+k+k*k+j)-n*means[ix]*meanY)/scales[ix]);
 return {indices:config.indices,means,scales,weights:solve(a,b),meanY,majority:get(1)>=n/2?1:-1};
}
function predict(model,x){return model.meanY+model.indices.reduce((v,j,i)=>v+model.weights[i]*(x[j]-model.means[i])/model.scales[i],0);}
function metrics(records){const n=records.length,hits=records.filter(r=>(r.predicted>=0)===(r.actual>0)).length;return {count:n,hitRate:hits/n,mae:records.reduce((s,r)=>s+Math.abs(r.predicted-r.actual),0)/n};}
function corr(rows,index){const x=rows.map(r=>r.x[index]),y=rows.map(r=>r.y),n=x.length,mx=x.reduce((a,b)=>a+b,0)/n,my=y.reduce((a,b)=>a+b,0)/n;let cross=0,xx=0,yy=0;for(let i=0;i<n;i++){const a=x[i]-mx,b=y[i]-my;cross+=a*b;xx+=a*a;yy+=b*b}return xx>0&&yy>0?cross/Math.sqrt(xx*yy):null;}
function makeOptimizedForecast(histories,now=Date.now()){
 if(EXTRA.some(f=>!histories[f.key]||histories[f.key].length<252)){const result=base.makeForecast(histories,now);return {...result,optimization:{available:false,reason:'部分新增指标历史不可用，暂时回退原模型'}};}
 const built=buildRows(histories,now),{series,local}=built,rows=built.rows.filter(r=>r.date<=RESEARCH_CUTOFF),holdout=200,validation=150,split=rows.length-holdout,first=split-validation;
 if(first<252){const result=base.makeForecast(histories,now);return {...result,optimization:{available:false,reason:'完整指标共同历史不足，暂时回退原模型'}};}
 const prefix=cumulative(rows),valResults=[];
 for(const config of CANDIDATES){const records=[];for(let i=first;i<split;i++)records.push({predicted:predict(fitWindow(prefix,i,config),rows[i].x),actual:rows[i].y});valResults.push({config,...metrics(records)});}
 valResults.sort((a,b)=>b.hitRate-a.hitRate||a.mae-b.mae||a.config.indices.length-b.config.indices.length||a.config.id.localeCompare(b.config.id));
 const winner=valResults[0],original=CANDIDATES.find(c=>c.name==='原版五指标'&&c.lambda===20),out=[],classic=[],baseline=[];
 for(let i=split;i<rows.length;i++){const model=fitWindow(prefix,i,winner.config),prior=fitWindow(prefix,i,original),row=rows[i];out.push({date:row.date,predicted:predict(model,row.x),actual:row.y});classic.push({date:row.date,predicted:predict(prior,row.x),actual:row.y});baseline.push({predicted:model.majority,actual:row.y});}
 const scored=metrics(out),originalScore=metrics(classic),benchmark=metrics(baseline),chosen=fitWindow(prefix,rows.length,winner.config),last=series.sse.at(-1)?.date,features=extendedAt(local.date,series);
 const validWindow=!['Sat','Sun'].includes(local.weekday)&&local.minutes>=390&&local.minutes<905&&last===base.previousWeekday(local.date);
 const signal=validWindow&&features&&base.currentFactors(chosen.indices.map(i=>features.details[i]),local.date)?{date:local.date,estimate:predict(chosen,features.values),factors:features.details,trainingEnd:rows.at(-1).date}:null;
 const forwardRecords=built.rows.filter(r=>r.date>RESEARCH_CUTOFF).map(row=>({date:row.date,predicted:predict(chosen,row.x),actual:row.y}));
 const forward=forwardRecords.length?{...metrics(forwardRecords),start:forwardRecords[0].date,end:forwardRecords.at(-1).date,recent:forwardRecords.slice(-12).reverse()}:null;
 const folds=Array.from({length:3},(_,j)=>{const start=first+j*50,end=start+50,records=[];for(let i=start;i<end;i++)records.push({predicted:predict(fitWindow(prefix,i,winner.config),rows[i].x),actual:rows[i].y});return {start:rows[start].date,end:rows[end-1].date,...metrics(records)}});
 const absWeight=chosen.weights.reduce((s,w)=>s+Math.abs(w),0),weights=chosen.indices.map((j,i)=>({key:FACTORS[j].key,name:FACTORS[j].name,coefficient:chosen.weights[i],relative:absWeight?Math.abs(chosen.weights[i])/absWeight:null})).sort((a,b)=>(b.relative||0)-(a.relative||0));
 return {...base.makeForecast(histories,now),optimization:{available:true,requestedCutoff:RESEARCH_CUTOFF,trainingEnd:rows.at(-1).date,forward,rolling:base.rollingAccuracy([...out,...forwardRecords]),folds,selectedIndices:winner.config.indices,searchScope:'九指标全部 511 个非空子集 × 两种正则强度',candidateCount:CANDIDATES.length,name:winner.config.name,lambda:winner.config.lambda,validation:{start:rows[first].date,end:rows[split-1].date,count:validation,hitRate:winner.hitRate,mae:winner.mae},test:{start:out[0].date,end:out.at(-1).date,count:scored.count,hitRate:scored.hitRate,hits:out.filter(r=>(r.predicted>=0)===(r.actual>0)).length,recent:out.slice(-12).reverse(),mae:scored.mae,originalHitRate:originalScore.hitRate,baselineHitRate:benchmark.hitRate},signal,weights,features:features?.details||[],correlations:FACTORS.map((f,i)=>({name:f.name,value:corr(rows.slice(split),i)})),singleRanking:valResults.filter(x=>x.config.indices.length===1).slice(0,3).map(x=>({name:x.config.name,lambda:x.config.lambda,hitRate:x.hitRate})),ranking:valResults.slice(0,5).map(x=>({name:x.config.name,lambda:x.config.lambda,hitRate:x.hitRate}))}};
}
module.exports={EXTRA,FACTORS,FAMILIES,CANDIDATES,RESEARCH_CUTOFF,extendedAt,buildRows,cumulative,fitWindow,predict,makeOptimizedForecast};
