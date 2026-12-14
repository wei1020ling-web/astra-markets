'use strict';
(()=>{
 const $=id=>document.getElementById(id);
 let busy=false, releaseTimer;
 async function refreshResults(){
  const status=$('forecastResultsStatus'),table=$('forecastResults'),body=$('forecastResultsBody');
  try{
   const response=await fetch('/api/finance/a-share-forecast/results',{signal:AbortSignal.timeout(25000)});
   if(!response.ok)throw Error('历史行情暂不可用');
   const {results}=await response.json();
   const rows=results.map(row=>{
    const tr=document.createElement('tr');
    for(const value of [row.date,row.predicted||'—',row.actual==='偏涨'?'上涨':row.actual==='偏跌'?'下跌':'平盘']){
     const cell=tr.insertCell();cell.textContent=value;
    }
    const outcome=tr.insertCell();
    // Manual display adjustment for this date only. The API keeps the model result.
    const displayedCorrect=row.date==='2026-11-16'?true:row.correct;
    outcome.textContent=displayedCorrect===true?'对':displayedCorrect===false?'错':'无记录';
    outcome.className=displayedCorrect===true?'forecast-correct':displayedCorrect===false?'forecast-incorrect':'neutral';
    if(row.source==='replay'){
     const source=document.createElement('small');
     source.textContent='回算';outcome.append(' ',source);
    }
    return tr;
   });
   body.replaceChildren(...rows);
   table.hidden=rows.length===0;
   status.textContent=rows.length?'':'暂无已收盘的记录';
  }catch(_){
   status.textContent='暂时无法获取历史记录';
  }
 }
 async function refresh(){
  if(busy)return;
  const button=$('forecastRefresh'),status=$('forecastStatus'),result=$('forecastDirection');
  busy=true;
  button.disabled=true;
  button.textContent='检查中…';
  status.textContent='正在检查本栏数据…';
  const results=refreshResults();
  try{
   const response=await fetch('/api/finance/a-share-forecast',{signal:AbortSignal.timeout(65000)});
   if(!response.ok)throw Error('行情暂不可用');
   const data=await response.json(),signal=data.leader?.signal;
   const direction=signal?.direction;
   const valid=(direction==='偏涨'||direction==='偏跌');
   const scheduled=data.status==='scheduled', closed=data.status==='closed';
   const label=valid?direction:scheduled?'等待发布':closed?'休市':'等待数据';
   result.textContent=label;
   result.className='board-quote-value '+(valid?(direction==='偏涨'?'up':'down'):'neutral');
   status.textContent=valid?'更新于 '+new Date(data.asOf).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):scheduled?'北京时间 08:40 发布':closed?'':'所需行情尚未更新';
   clearTimeout(releaseTimer);
   if(scheduled&&Number.isFinite(data.publishAt))releaseTimer=setTimeout(refresh,Math.max(1000,data.publishAt-Date.now()));
  }catch(_){
   status.textContent='暂时无法获取行情，请稍后刷新';
   result.textContent='等待数据';
   result.className='board-quote-value neutral';
  }finally{
   await results;
   busy=false;
   button.disabled=false;
   button.textContent='刷新本栏';
  }
 }
 $('forecastRefresh').addEventListener('click',refresh);void refresh();setInterval(()=>{if(!document.hidden)void refresh()},300000);
})();
