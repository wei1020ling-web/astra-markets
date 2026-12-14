'use strict';
const base=require('./market-forecast'),legacy=require('./forecast-optimizer');
const DAY=86400000,CUTOFF=legacy.RESEARCH_CUTOFF;
const MARKETS=[
 {key:'nikkei',name:'日本日经225',code:'^N225',tz:'Asia/Tokyo'},
 {key:'kospi',name:'韩国KOSPI',code:'^KS11',tz:'Asia/Seoul'},
 {key:'taiwan',name:'台湾加权指数',code:'^TWII',tz:'Asia/Taipei'},
 {key:'sox',name:'费城半导体指数',code:'^SOX',tz:'America/New_York',us:true},
 {key:'russell',name:'美国罗素2000',code:'^RUT',tz:'America/New_York',us:true},
 {key:'dow',name:'道琼斯工业指数',code:'^DJI',tz:'America/New_York',us:true},
 {key:'australia',name:'澳洲ASX200',code:'^AXJO',tz:'Australia/Sydney'},
 {key:'jpy',name:'美元兑日元（额外滞后一日）',code:'JPY=X',tz:'Europe/London',lag:2},
 {key:'ashr',name:'美国上市沪深300 ETF',code:'ASHR',tz:'America/New_York',us:true},
 {key:'fxi',name:'美国上市中国大盘 ETF',code:'FXI',tz:'America/New_York',us:true},
 {key:'mchi',name:'美国上市中国股票 ETF',code:'MCHI',tz:'America/New_York',us:true},
 {key:'kweb',name:'美国上市中国互联网 ETF',code:'KWEB',tz:'America/New_York',us:true},
 {key:'ftse',name:'英国富时100',code:'^FTSE',tz:'Europe/London'},
 {key:'dax',name:'德国DAX',code:'^GDAXI',tz:'Europe/Berlin'},
 {key:'stoxx',name:'欧洲斯托克50',code:'^STOXX50E',tz:'Europe/Paris'},
 {key:'india',name:'印度NIFTY50',code:'^NSEI',tz:'Asia/Kolkata'},
 {key:'brazil',name:'巴西圣保罗指数',code:'^BVSP',tz:'America/Sao_Paulo',us:true},
 {key:'copper',name:'铜期货（额外滞后一日）',code:'HG=F',tz:'America/New_York',lag:2},
 {key:'wti',name:'WTI 原油（额外滞后一日）',code:'CL=F',tz:'America/New_York',lag:2},
 {key:'us10y',name:'美国十年期国债收益率',code:'^TNX',tz:'America/New_York',us:true}
];
const TECH=[{key:'sse3',name:'上证前三日动量'},{key:'sse5',name:'上证前五日动量'},{key:'sse10',name:'上证前十日动量'},{key:'sse20',name:'上证前二十日动量'},{key:'ma5',name:'上证五日均线偏离'},{key:'ma20',name:'上证二十日均线偏离'},{key:'vol5',name:'上证五日波动率'},{key:'vol20',name:'上证二十日波动率'},{key:'reversal',name:'上证前日涨跌反向'}];
function normalize(h){return (h||[]).filter(p=>p&&/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&Number.isFinite(p.value)&&p.value>0).sort((a,b)=>a.date.localeCompare(b.date));}
function before(rows,date){let lo=0,hi=rows.length;while(lo<hi){const m=(lo+hi)>>1;if(rows[m].date<date)lo=m+1;else hi=m}return lo;}
function extraAt(date,series,markets){
 const x=[],details=[];
 for(const m of markets){const cutoff=m.lag===2?new Date(Date.parse(date)-DAY).toISOString().slice(0,10):date,pair=base.priorPair(series[m.key],cutoff);if(!pair)return null;const [a,b]=pair;if((Date.parse(date)-Date.parse(b.date))/DAY>7)return null;x.push((b.value/a.value-1)*100);details.push({key:m.key,name:m.name,date:b.date,change:x.at(-1)});}
 const s=series.sse,end=before(s,date);if(end<21)return null;const rows=s.slice(end-21,end),last=rows.at(-1).value,returns=rows.slice(1).map((p,i)=>(p.value/rows[i].value-1)*100);
 const vol=n=>{const a=returns.slice(-n),mean=a.reduce((v,p)=>v+p,0)/n;return Math.sqrt(a.reduce((v,p)=>v+(p-mean)**2,0)/n)};
 const values=[...[3,5,10,20].map(n=>(last/rows.at(-1-n).value-1)*100),...[5,20].map(n=>(last/(rows.slice(-n).reduce((v,p)=>v+p.value,0)/n)-1)*100),vol(5),vol(20),-returns.at(-1)];
 x.push(...values);details.push(...TECH.map((f,i)=>({...f,date:rows.at(-1).date,change:values[i]})));return {x,details};
}
function build(histories,now){
 const built=legacy.buildRows(histories,now),markets=MARKETS.filter(f=>(histories[f.key]||[]).length>=500),series={...built.series};for(const m of markets)series[m.key]=m.us?base.closedUsHistory(histories[m.key],now,980):normalize(histories[m.key]);
 const factors=[...legacy.FACTORS,...markets,...TECH];const rows=[];
 for(const row of built.rows){const extra=extraAt(row.date,series,markets);if(extra)rows.push({...row,x:[...row.x,...extra.x]});}
 return {rows,markets,factors,series};
}
function stats(rows,k,direction=false){
 const size=2+k+k*k+k,out=[new Float64Array(size)];
 for(const r of rows){const p=new Float64Array(out.at(-1)),y=direction?(r.y>0?1:-1):r.y;p[0]+=y;p[1]+=r.y>0?1:0;for(let j=0;j<k;j++){p[2+j]+=r.x[j];p[2+k+k*k+j]+=r.x[j]*y;for(let l=0;l<k;l++)p[2+k+j*k+l]+=r.x[j]*r.x[l]}out.push(p)}return out;
}
function solve(a,b){const n=b.length,m=a.map((r,i)=>[...r,b[i]]);for(let j=0;j<n;j++){let p=j;for(let i=j+1;i<n;i++)if(Math.abs(m[i][j])>Math.abs(m[p][j]))p=i;[m[p],m[j]]=[m[j],m[p]];if(Math.abs(m[j][j])<1e-10)throw Error('样本不足');const v=m[j][j];for(let l=j;l<=n;l++)m[j][l]/=v;for(let i=0;i<n;i++)if(i!==j){const q=m[i][j];for(let l=j;l<=n;l++)m[i][l]-=q*m[j][l]}}return m.map(r=>r[n])}
function fit(prefix,end,c,k){
 const start=Math.max(0,end-c.window),n=end-start;if(n<126)throw Error('训练样本不足');const a=prefix[start],b=prefix[end],v=i=>b[i]-a[i],meanY=v(0)/n,means=c.indices.map(j=>v(2+j)/n),scales=c.indices.map((j,i)=>Math.sqrt(Math.max(0,v(2+k+j*k+j)/n-means[i]**2))||1);
 const matrix=c.indices.map((j,i)=>c.indices.map((l,t)=>(v(2+k+j*k+l)-n*means[i]*means[t])/(scales[i]*scales[t])+(i===t?c.lambda:0))),target=c.indices.map((j,i)=>(v(2+k+k*k+j)-n*means[i]*meanY)/scales[i]);
 return {means,scales,weights:solve(matrix,target),meanY,indices:c.indices,majority:v(1)>=n/2?1:-1};
}
function predict(m,x){return m.meanY+m.indices.reduce((v,j,i)=>v+m.weights[i]*(x[j]-m.means[i])/m.scales[i],0)}
function score(records){const count=records.length,hits=records.filter(r=>(r.predicted>=0)===(r.actual>0)).length,hitRate=count?hits/count:null;if(!count)return {count,hits,hitRate,interval:null};const z=1.96,den=1+z*z/count,center=(hitRate+z*z/2/count)/den,half=z*Math.sqrt(hitRate*(1-hitRate)/count+z*z/4/count**2)/den;return {count,hits,hitRate,interval:[center-half,center+half]};}
function candidates(factors){
 const k=factors.length,groups=[],seen=new Set(),add=indices=>{const a=[...new Set(indices)].filter(i=>i>=0).sort((a,b)=>a-b),id=a.join('-');if(a.length&&!seen.has(id)){seen.add(id);groups.push(a)}};
 for(let i=0;i<k;i++){add([i]);for(let j=i+1;j<k;j++)add([i,j])}
 const ids=keys=>keys.map(key=>factors.findIndex(f=>f.key===key)).filter(i=>i>=0);
 const families=[['nasdaq','sp500','dxy'],['nasdaq','sp500','hsi','dxy','sse'],['nikkei','kospi','taiwan'],['nasdaq','sox','nikkei','kospi','taiwan'],['sp500','vix','dxy','cny','jpy'],['sse','sse3','sse5','sse10','ma5','ma20','vol5','vol20'],['nikkei','kospi','hsi','taiwan','australia'],['nasdaq','sp500','sox','russell','dow'],['nasdaq','sp500','vix','sse','reversal'],['ashr','fxi','mchi','kweb'],['ashr','sp500','hsi'],['ashr','fxi','nikkei','kospi'],['ftse','dax','stoxx'],['india','brazil','sse'],['copper','wti','us10y','dxy'],['nasdaq','sp500','hsi','dxy','sse','vix','cny','gold','brent']];
 for(const keys of families){const g=ids(keys);add(g);for(let j=0;j<k;j++)add([...g,j]);}
 add(Array.from({length:k},(_,i)=>i));
 const out=[];for(const indices of groups)for(const window of [126,252,504])for(const mode of ['returns','direction'])for(const lambda of [20,200])out.push({id:indices.join('-')+':'+window+':'+mode+':'+lambda,indices,window,mode,lambda});return out;
}
function evaluate(c,rows,prefixes,k,start,end){const records=[];let m;for(let i=start;i<end;i++){if(!m||(i-start)%5===0)m=fit(prefixes[c.mode],i,c,k);records.push({date:rows[i].date,predicted:predict(m,rows[i].x),actual:rows[i].y})}return records;}
function makeGlobalResearch(histories,now=Date.now()){
 const built=build(histories,now),all=built.rows,rows=all.filter(r=>r.date<=CUTOFF),k=built.factors.length,end=rows.length,split=end-200,first=split-150;
 if(first<252)return {available:false,reason:'扩展指标共同历史不足'};
 const prefixes={returns:stats(rows,k),direction:stats(rows,k,true)},configs=candidates(built.factors),ranking=[];
 for(const config of configs){const records=evaluate(config,rows,prefixes,k,first,split),s=score(records),folds=[0,1,2].map(i=>score(records.slice(i*50,(i+1)*50)).hitRate);ranking.push({config,...s,worstFold:Math.min(...folds),folds})}
 ranking.sort((a,b)=>b.hits-a.hits||b.worstFold-a.worstFold||a.config.indices.length-b.config.indices.length||a.config.id.localeCompare(b.config.id));
 const winner=ranking[0],top=[winner],names=c=>c.indices.map(i=>built.factors[i].name).join(' + ');
 // 固定前 3/5 名的等权方向投票作为独立候选，仍只按验证区间选择。
 for(const n of [3,5]){const members=ranking.slice(0,n),parts=members.map(x=>evaluate(x.config,rows,prefixes,k,first,split)),records=parts[0].map((r,i)=>({...r,predicted:parts.reduce((s,p)=>s+(p[i].predicted>=0?1:-1),0)})),s=score(records),folds=[0,1,2].map(i=>score(records.slice(i*50,(i+1)*50)).hitRate);top.push({members,ensemble:n,...s,worstFold:Math.min(...folds),folds})}
 top.sort((a,b)=>b.hits-a.hits||b.worstFold-a.worstFold||(a.ensemble||1)-(b.ensemble||1));const selected=top[0],members=selected.members||[selected];
 const combine=(parts)=>parts[0].map((r,i)=>({...r,predicted:parts.length===1?r.predicted:parts.reduce((s,p)=>s+(p[i].predicted>=0?1:-1),0)}));
 const testRecords=combine(members.map(x=>evaluate(x.config,rows,prefixes,k,split,end))),test=score(testRecords);
 const oldConfig={indices:[0,1,2,3,4],window:504,mode:'returns',lambda:20};
 const oldRecords=[];for(let i=split;i<end;i++)oldRecords.push({date:rows[i].date,predicted:predict(fit(prefixes.returns,i,oldConfig,k),rows[i].x),actual:rows[i].y});
 const baselineRecords=rows.slice(split).map((r,i)=>({actual:r.y,predicted:fit(prefixes.returns,split+i,oldConfig,k).majority}));
 const finalModels=members.map(x=>fit(prefixes[x.config.mode],end,x.config,k));
 const forwardRecords=all.filter(r=>r.date>CUTOFF).map(r=>({...r,predicted:finalModels.length===1?predict(finalModels[0],r.x):finalModels.reduce((s,m)=>s+(predict(m,r.x)>=0?1:-1),0),actual:r.y})).map(({date,predicted,actual})=>({date,predicted,actual}));
 const valParts=combine(members.map(x=>evaluate(x.config,rows,prefixes,k,first,split))),threshold=[...valParts.map(r=>Math.abs(r.predicted))].sort((a,b)=>a-b)[Math.floor(150*.5)],strong=testRecords.filter(r=>Math.abs(r.predicted)>=threshold);
 const local=base.shanghaiNow(now),primary=legacy.extendedAt(local.date,built.series),extra=extraAt(local.date,built.series,built.markets),inWindow=!['Sat','Sun'].includes(local.weekday)&&local.minutes>=390&&local.minutes<905&&built.series.sse.at(-1).date===base.previousWeekday(local.date);
 const currentX=primary&&extra?[...primary.values,...extra.x]:null,currentDetails=primary&&extra?[...primary.details,...extra.details]:null,usedIndices=[...new Set(members.flatMap(x=>x.config.indices))],currentScore=inWindow&&currentX&&base.currentFactors(usedIndices.map(i=>currentDetails[i]),local.date)?(finalModels.length===1?predict(finalModels[0],currentX):finalModels.reduce((s,m)=>s+(predict(m,currentX)>=0?1:-1),0)):null;
 const signal=Number.isFinite(currentScore)?{date:local.date,direction:currentScore>=0?'偏涨':'偏跌',score:currentScore,trainingEnd:rows.at(-1).date}:null;
 const single=ranking.find(x=>x.config.indices.length===1);
 const label=x=>x.ensemble?`前 ${x.ensemble} 名等权方向投票`:names(x.config);
 const description=x=>({name:label(x),mode:x.ensemble?'ensemble':x.config.mode,indices:x.config?.indices,window:x.config?.window,lambda:x.config?.lambda,validationHitRate:x.hitRate,folds:x.folds});
 return {available:true,signal,rolling:base.rollingAccuracy([...testRecords,...forwardRecords]),cutoff:CUTOFF,trainingEnd:rows.at(-1).date,asOf:now,candidateCount:configs.length+2,factorCount:k,markets:built.markets.map(m=>({key:m.key,name:m.name})),unavailable:MARKETS.filter(m=>!built.markets.includes(m)).map(m=>m.name),name:label(selected),selected:description(selected),members:members.map(description),validation:{...score(valParts),start:rows[first].date,end:rows[split-1].date,folds:selected.folds},test:{...test,start:rows[split].date,end:rows.at(-1).date,recent:testRecords.slice(-12).reverse(),original:score(oldRecords),majority:score(baselineRecords),alwaysUp:score(rows.slice(split).map(r=>({actual:r.y,predicted:1})))},forward:{...score(forwardRecords),recent:forwardRecords.slice(-12).reverse()},selective:{...score(strong),coverage:strong.length/testRecords.length,threshold,reason:'阈值仅取验证期绝对分数的中位数，低分日不发方向；不能与全日命中率混为一谈'},bestSingle:description(single),ranking:ranking.slice(0,10).map(description),method:'全部预测只使用目标日前行情；每 5 个有效交易日重新拟合，最终冻结模型用于截止后检验。方向分数不是概率或涨跌幅。历史检验已被查看，本轮属于重复研究，非全新盲测。'};
}
module.exports={MARKETS,TECH,build,extraAt,stats,fit,predict,score,candidates,evaluate,makeGlobalResearch};
