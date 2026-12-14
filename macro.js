'use strict';
(()=>{
 const $=id=>document.getElementById(id),esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const format=(n,d=2)=>Number.isFinite(n)?n.toLocaleString('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
 const badges={spot:'国际现货',futures:'期货连续',fx:'在岸汇率'},tone=n=>n>0?'up':n<0?'down':'neutral';
 let indexData=null,indexRange='3m',indexView=null,indexBusy=false;
 function indexReadout(points){$('macroReadout').innerHTML=(indexView?.model.series||[]).map((s,i)=>{const p=points[i];return `<span><i class="macro-key" style="background:${s.color}"></i><b>${esc(s.name)}</b> ${p?esc(p.date)+' · 点位 '+format(p.rawValue)+' · 相对起点 '+format(p.value):'暂无数据'}</span>`}).join('');}
 function drawIndices(){
  if(!indexData)return;
  try{
   const model=MacroCompare.prepare(indexData,indexRange),box=$('macroChart');indexView=FundChart.svg(model,box.clientWidth,box.clientWidth<600?280:340,{prefix:'macro'});indexView.model=model;box.innerHTML=indexView.html;
   $('macroCompareStatus').textContent=model.baseDate+' 至 '+model.endDate;
   $('macroIndexCards').innerHTML=model.series.map(s=>{const p=s.points.at(-1),pct=p.value-100;return `<div class="macro-index-card"><div class="label"><i class="macro-key" style="background:${s.color}"></i>${esc(s.name)}</div><strong>${format(p.rawValue)}</strong><small>${esc(p.date)} · 区间 <span class="${tone(pct)}">${pct>0?'+':''}${format(pct)}%</span></small></div>`}).join('');
   indexReadout(indexView.coords.map(s=>s.points.at(-1)));
  }catch(error){indexView=null;$('macroCompareStatus').textContent=error.message;$('macroChart').innerHTML='<div class="empty">'+esc(error.message)+'</div>';$('macroIndexCards').textContent='';$('macroReadout').textContent='';}
 }
 async function loadIndices(){
  if(indexBusy)return;indexBusy=true;
  try{const response=await fetch('/api/finance/dollar-shanghai-history',{signal:AbortSignal.timeout(16000)}),data=await response.json();if(!response.ok||!Array.isArray(data.indices)||data.indices.length!==2||data.indices.some(x=>x.error))throw new Error('指数历史暂不可用，请稍后刷新');indexData=data.indices;drawIndices()}
  catch(error){$('macroCompareStatus').textContent=error.message||'指数历史暂不可用';if(!indexData)$('macroChart').innerHTML='<div class="empty">指数历史暂不可用，请稍后刷新。</div>'}finally{indexBusy=false}
 }
 document.querySelectorAll('[data-macro-range]').forEach(button=>button.addEventListener('click',()=>{indexRange=button.dataset.macroRange;document.querySelectorAll('[data-macro-range]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));drawIndices()}));
 $('macroChart').addEventListener('pointermove',event=>{
  if(!indexView)return;const {coords,model,L,R,T,w,h,B}=indexView,rect=$('macroChart').getBoundingClientRect(),px=Math.max(L,Math.min(w-R,(event.clientX-rect.left)/rect.width*w)),date=new Date(model.start+(px-L)/(w-L-R)*(model.end-model.start)).toISOString().slice(0,10),points=coords.map(s=>FundChart.pointAt(s,date));indexReadout(points);
  $('macroCursor').setAttribute('visibility','visible');for(const [k,v] of Object.entries({x1:px,x2:px,y1:T,y2:h-B}))$('macroLine').setAttribute(k,String(v));for(let i=0;i<points.length;i++){const dot=$('macroDot'+i),p=points[i];dot.setAttribute('visibility',p?'visible':'hidden');if(p){dot.setAttribute('cx',String(p.x));dot.setAttribute('cy',String(p.y));dot.setAttribute('fill',coords[i].color);}}
 });
 if(typeof ResizeObserver!=='undefined')new ResizeObserver(()=>{if(indexData)drawIndices()}).observe($('macroChart'));
 let busy=false,lastQuotes=null;
 function drawQuotes(quotes){const fx=quotes.find(q=>q.code==='fx_susdcny'&&!q.error&&Number.isFinite(q.price)&&q.price>0),gram=$('gramToggle').checked;
 $('macroCards').innerHTML=quotes.map(q=>{
 const converted=gram&&q.kind==='spot',digits=q.kind==='fx'?4:2;
 if(q.error)return `<article class="macro-card"><h2 class="macro-name">${esc(q.name)}</h2><p class="macro-error">${esc(q.error)}</p></article>`;
 const sign=q.percent>0?'+':'',pct=Number.isFinite(q.percent)?sign+format(q.percent)+'%':'—';
 const value=converted?(fx?q.price*fx.price/31.1034768:null):q.price;
 const unit=converted?'人民币元 / 克（折算）':q.unit;
 const detail=converted?`<div class="macro-meta"><span>国际现货涨跌 <b class="${tone(q.percent)}">${pct}</b></span></div><div class="macro-source">${fx?'汇率 '+format(fx.price,4)+' · 汇率时间 '+esc(fx.time):'汇率不可用，无法折算'}</div>`:`<div class="macro-meta"><span>参考前收 <b>${format(q.previous,digits)}</b></span><span>最高 <b>${format(q.high,digits)}</b></span><span>最低 <b>${format(q.low,digits)}</b></span></div>`;
 return `<article class="macro-card"><div class="macro-topline"><div><h2 class="macro-name">${esc(q.name)}</h2><div class="macro-unit">${esc(unit)}</div></div><span class="macro-badge">${esc(badges[q.kind])}</span></div><div class="macro-value"><strong>${format(value,digits)}</strong>${converted?'':`<span class="${tone(q.percent)}">${pct}</span>`}</div>${detail}<div class="macro-source">行情时间 ${esc(q.time)}</div></article>`;
 }).join('');}
 $('gramToggle').addEventListener('change',()=>{if(lastQuotes)drawQuotes(lastQuotes)});
 async function refresh(){
  if(busy)return;void loadIndices();busy=true;$('macroRefresh').disabled=true;$('macroStatus').textContent='正在更新…';
  try{
   const r=await fetch('/api/finance/macro-quotes',{signal:AbortSignal.timeout(16000)}),data=await r.json();if(!r.ok||!Array.isArray(data.quotes))throw new Error(data.error||'行情数据不完整');
   lastQuotes=data.quotes;drawQuotes(lastQuotes);
   const failures=data.quotes.filter(q=>q.error).length;$('macroStatus').textContent=(failures?`${failures} 项行情暂不可用 · `:'')+'更新于 '+new Date(data.fetchedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'});
  }catch(error){$('macroStatus').textContent='获取失败，请刷新重试';if(!$('macroCards').querySelector('.macro-card'))$('macroCards').innerHTML='<div class="empty">行情暂时无法获取，请稍后刷新。</div>';}
  finally{busy=false;$('macroRefresh').disabled=false;}
 }
 $('macroRefresh').addEventListener('click',refresh);void refresh();setInterval(()=>{if(!document.hidden)void refresh()},60000);
})();
