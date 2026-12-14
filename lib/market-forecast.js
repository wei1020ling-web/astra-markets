'use strict';
const FACTORS=[{key:'nasdaq',name:'纳斯达克综合指数'},{key:'sp500',name:'标普 500 指数'},{key:'hsi',name:'恒生指数'},{key:'dxy',name:'美元指数（延后一日）'},{key:'sse',name:'上证指数上一交易日'}];
const DAY=86400000;
function validSeries(series){return (series||[]).filter(p=>p&&/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&Number.isFinite(p.value)&&p.value>0).sort((a,b)=>a.date.localeCompare(b.date));}
function priorPair(series,date){let lo=0,hi=series.length;while(lo<hi){const mid=(lo+hi)>>1;if(series[mid].date<date)lo=mid+1;else hi=mid}return lo>=2?[series[lo-2],series[lo-1]]:null;}
function featuresAt(date,series){
 const values=[],details=[];
 for(const f of FACTORS){
  // The provider's DXY daily bar can close near midnight New York time, after the next A-share open.
  // Lag one extra calendar day so historical features were available by 09:30 Beijing time.
  const cutoff=f.key==='dxy'?new Date(Date.parse(date+'T00:00:00Z')-DAY).toISOString().slice(0,10):date;
  const pair=priorPair(series[f.key],cutoff);if(!pair)return null;
  const [previous,last]=pair,age=(Date.parse(date+'T00:00:00Z')-Date.parse(last.date+'T00:00:00Z'))/DAY;
  if(f.key!=='sse'&&age>5)return null;
  const change=(last.value/previous.value-1)*100;if(!Number.isFinite(change))return null;
  values.push(change);details.push({key:f.key,name:f.name,date:last.date,previousDate:previous.date,value:last.value,change});
 }
 return {values,details};
}
function constructRows(histories){
 const series=Object.fromEntries(FACTORS.map(f=>[f.key,validSeries(histories[f.key])]));const target=series.sse,rows=[];
 for(let i=2;i<target.length;i++){const t=target[i],features=featuresAt(t.date,series);if(!features)continue;const actual=(t.value/target[i-1].value-1)*100;if(!Number.isFinite(actual)||actual===0)continue;rows.push({date:t.date,x:features.values,y:actual,details:features.details});}
 return {rows,series};
}
function solve(a,b){
 const n=b.length,m=a.map((r,i)=>[...r,b[i]]);
 for(let k=0;k<n;k++){let max=k;for(let i=k+1;i<n;i++)if(Math.abs(m[i][k])>Math.abs(m[max][k]))max=i;[m[k],m[max]]=[m[max],m[k]];if(Math.abs(m[k][k])<1e-12)throw new Error('模型数据不足');const pivot=m[k][k];for(let j=k;j<=n;j++)m[k][j]/=pivot;for(let i=0;i<n;i++){if(i===k)continue;const x=m[i][k];for(let j=k;j<=n;j++)m[i][j]-=x*m[k][j];}}
 return m.map(r=>r[n]);
}
function fit(rows){
 if(rows.length<252)throw new Error('可用历史样本不足');const n=rows.length,k=FACTORS.length,means=Array(k).fill(0),scales=Array(k).fill(0),yMean=rows.reduce((s,r)=>s+r.y,0)/n;
 for(const r of rows)for(let j=0;j<k;j++)means[j]+=r.x[j]/n;
 for(const r of rows)for(let j=0;j<k;j++)scales[j]+=(r.x[j]-means[j])**2/n;
 for(let j=0;j<k;j++)scales[j]=Math.sqrt(scales[j])||1;
 const a=Array.from({length:k},()=>Array(k).fill(0)),b=Array(k).fill(0);
 for(const r of rows){const z=r.x.map((v,j)=>(v-means[j])/scales[j]);for(let j=0;j<k;j++){b[j]+=z[j]*(r.y-yMean);for(let l=0;l<k;l++)a[j][l]+=z[j]*z[l];}}
 for(let j=0;j<k;j++)a[j][j]+=20;
 const weights=solve(a,b);return {means,scales,weights,yMean,majority:rows.filter(r=>r.y>0).length>=n/2?1:-1};
}
function predict(model,x){return model.yMean+x.reduce((s,v,i)=>s+model.weights[i]*(v-model.means[i])/model.scales[i],0);}
function correlation(xs,ys){const n=xs.length,mx=xs.reduce((a,b)=>a+b,0)/n,my=ys.reduce((a,b)=>a+b,0)/n;let num=0,dx=0,dy=0;for(let i=0;i<n;i++){const a=xs[i]-mx,b=ys[i]-my;num+=a*b;dx+=a*a;dy+=b*b}return dx>0&&dy>0?num/Math.sqrt(dx*dy):null;}
function shanghaiNow(now){const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',weekday:'short',hourCycle:'h23'}).formatToParts(now).map(x=>[x.type,x.value]));return {date:`${p.year}-${p.month}-${p.day}`,weekday:p.weekday,minutes:Number(p.hour)*60+Number(p.minute)};}
function closedUsHistory(series,now,closeMinute){
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(x=>[x.type,x.value]));
 const today=`${p.year}-${p.month}-${p.day}`,minutes=Number(p.hour)*60+Number(p.minute);
 return validSeries(series).filter(row=>{const weekday=new Date(row.date+'T12:00:00Z').getUTCDay();return weekday!==0&&weekday!==6&&(row.date<today||(row.date===today&&minutes>=closeMinute))});
}
function previousWeekday(date){const d=new Date(date+'T00:00:00Z');do{d.setUTCDate(d.getUTCDate()-1)}while(d.getUTCDay()===0||d.getUTCDay()===6);return d.toISOString().slice(0,10);}
function currentFactors(details,date){
 const lagged=new Set(['dxy','cny','gold','brent','jpy','copper','wti']),yesterday=new Date(Date.parse(date+'T00:00:00Z')-DAY).toISOString().slice(0,10);
 return Array.isArray(details)&&details.every(f=>typeof f.date==='string'&&f.date>=(lagged.has(f.key)?previousWeekday(yesterday):previousWeekday(date)));
}
function rollingAccuracy(records,windows=[10,20,200]){
 const valid=(records||[]).filter(r=>r&&/^\d{4}-\d{2}-\d{2}$/.test(r.date)&&Number.isFinite(r.predicted)&&Number.isFinite(r.actual)&&r.actual!==0).slice().sort((a,b)=>a.date.localeCompare(b.date));
 return windows.map(window=>{const sample=valid.slice(-window),count=sample.length,hits=sample.filter(r=>(r.predicted>=0)===(r.actual>0)).length;return {window,count,hits,hitRate:count?hits/count:null,start:sample[0]?.date||null,end:sample.at(-1)?.date||null};});
}
function makeForecast(histories,now=Date.now()){
 const local=shanghaiNow(now),input={...histories};
 // Today's A-share daily bar may still be changing. It is eligible only after 15:05 Beijing time.
 input.sse=validSeries(histories.sse).filter(p=>p.date<local.date||(p.date===local.date&&local.minutes>=905));
 // Discard weekend FX bars and any current US session that has not yet closed.
 input.nasdaq=closedUsHistory(histories.nasdaq,now,970);input.sp500=closedUsHistory(histories.sp500,now,970);input.dxy=closedUsHistory(histories.dxy,now,1440);
 const {rows,series}=constructRows(input);if(rows.length<320)throw new Error('模型可用历史不足，暂无法估算');
 const first=Math.max(252,rows.length-250),evaluated=[];
 for(let i=first;i<rows.length;i++){const training=rows.slice(Math.max(0,i-504),i),model=fit(training),pred=predict(model,rows[i].x);evaluated.push({date:rows[i].date,predicted:pred,actual:rows[i].y,baseline:model.majority});}
 const hit=evaluated.filter(r=>(r.predicted>=0)===(r.actual>0)).length,baseHit=evaluated.filter(r=>(r.baseline>0)===(r.actual>0)).length,n=evaluated.length,tail=rows.slice(first),ys=tail.map(r=>r.y);
 const correlations=FACTORS.map((f,i)=>({name:f.name,value:correlation(tail.map(r=>r.x[i]),ys)}));
 const model=fit(rows.slice(-504)),features=featuresAt(local.date,series),latestSse=series.sse.at(-1)?.date;
 const window=!['Sat','Sun'].includes(local.weekday)&&local.minutes>=390&&local.minutes<905&&latestSse===previousWeekday(local.date);
 const signal=window&&features&&currentFactors(features.details,local.date)?{date:local.date,estimate:predict(model,features.values),factors:features.details,trainingEnd:rows.at(-1).date}:null;
 const preview=features?features.details:[];
 return {signal,asOf:now,latestSse,features:signal?.factors||preview,evaluation:{start:evaluated[0].date,end:evaluated.at(-1).date,count:n,hitRate:hit/n,baselineHitRate:baseHit/n,mae:evaluated.reduce((s,r)=>s+Math.abs(r.predicted-r.actual),0)/n,trainingWindow:504,rolling:rollingAccuracy(evaluated),correlations,recent:evaluated.slice(-12).reverse()},method:'滚动窗口岭回归，按日重新训练；仅使用预测日前已收盘数据'};
}
module.exports={FACTORS,priorPair,featuresAt,constructRows,fit,predict,makeForecast,shanghaiNow,closedUsHistory,previousWeekday,currentFactors,rollingAccuracy};
