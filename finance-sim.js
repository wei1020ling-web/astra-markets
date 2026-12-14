'use strict';

const FinanceSim=(()=>{
  const $=id=>document.getElementById(id);
  const prefix='/api/finance/sim-trading';
  const money=new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'});
  const integer=new Intl.NumberFormat('zh-CN');
  const yuan=cents=>money.format(cents/100);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const tone=value=>value>0?'up':value<0?'down':'neutral';
  const percent=value=>(value>0?'+':'')+value.toFixed(2)+'%';
  const stateNames={open:'连续竞价 · 可下单',break:'午间休市 · 13:00 恢复',closed:'当前休市或不在模拟交易时段',calendar:'交易日历待确认'};
  const resultNames={filled:'全部成交',partial:'部分成交，余量撤销',unfilled:'未成交，已撤销'};
  const isStock=/^(?:(?:sh)?(?:60[0135]|688)|(?:sz)?(?:00[0-3]|30[01])|(?:bj)?920)\d{3}$/i;
  let snapshot,quote,searchSequence=0,loadSequence=0,submitting=false,retryOrder;
  const holdingRows=$('simHoldingsRows'),searchInput=$('simStockSearch'),orderForm=$('simOrderForm');
  const limitInput=$('simOrderLimit'),quantityInput=$('simOrderQuantity'),sideInput=$('simOrderSide');

  async function request(endpoint='',body){
    const hasBody=body!==undefined;
    const response=await fetch(endpoint.startsWith('/api/')?endpoint:prefix+endpoint,{
      cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(20000),
      ...(hasBody?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),
    });
    const data=await response.json();
    if(!response.ok)throw Object.assign(Error(data.error||'请求未成功，请重试'),{status:response.status});
    return data;
  }

  const metric=(label,value,valueTone='neutral')=>`<div class="portfolio-metric"><span>${label}</span><strong class="${valueTone}">${value}</strong></div>`;
  const emptyRow=(columns,text)=>`<tr><td class="subtle" colspan="${columns}">${text}</td></tr>`;
  const ownHolding=()=>snapshot?.account?.positions.find(item=>item.code===quote?.code);

  function renderTrade(){
    const holding=ownHolding();
    $('simStockQuote').hidden=!quote;
    orderForm.hidden=!quote;
    if(!quote)return;
    const daily=(quote.price/quote.previous-1)*100;
    $('simStockQuote').innerHTML=`<div><strong>${esc(quote.name)}</strong> <span class="subtle">${esc(quote.code.slice(2))} · ${esc(quote.board.name)}</span></div>
      <div><strong>${yuan(quote.price)}</strong> <span class="${tone(daily)}">${percent(daily)}</span></div>
      <p>买一 ${quote.bestBid?yuan(quote.bestBid):'—'} · 卖一 ${quote.bestAsk?yuan(quote.bestAsk):'—'} · 可卖 ${integer.format(holding?.available??0)} 股</p>
      <p>涨停 ${quote.limitHigh?yuan(quote.limitHigh):'—'} · 跌停 ${quote.limitLow?yuan(quote.limitLow):'—'} · ${esc(quote.time)}</p>`;
    limitInput.min=quote.limitLow?(quote.limitLow/100).toFixed(2):'0.01';
    limitInput.max=quote.limitHigh?(quote.limitHigh/100).toFixed(2):'';
    quantityInput.max=sideInput.value==='sell'
      ?Math.max(1,Math.min(quote.board.maximum,holding?.available??0)):quote.board.maximum;
    $('simOrderSubmit').disabled=submitting||snapshot?.session!=='open'||!quote.limitLow||!quote.limitHigh||
      (sideInput.value==='sell'&&!holding?.available);
  }

  function render(data){
    const {account,leaderboard}=data;
    $('simTradingStatus').textContent=data.date+' · '+stateNames[data.session];
    $('simTradingJoin').hidden=!!account;
    $('simTradingAccount').hidden=!account;
    $('simTradingJoinButton').disabled=submitting;
    $('simRankSummary').textContent=`${leaderboard.length} 人参赛 · 按累计收益率排名`;
    $('simRankRows').innerHTML=leaderboard.map(row=>`<tr${row.own?' class="selected"':''}><td>${row.rank}</td>
      <td>${esc(row.name)}${row.own?'（我）':''}</td><td>${yuan(row.assets)}${row.estimated?'（估）':''}</td>
      <td class="${tone(row.returnPercent)}">${percent(row.returnPercent)}</td></tr>`).join('')||
      emptyRow(4,'还没有人参赛');
    if(!account)return;
    const myRank=leaderboard.find(row=>row.own)?.rank;
    $('simOwnRank').textContent=myRank?`当前第 ${myRank} 名`:'';
    $('simTradingMetrics').innerHTML=[
      metric('总资产'+(account.estimated?'（估算）':''),yuan(account.assets)),
      metric('可用资金',yuan(account.cash)),metric('持仓市值',yuan(account.marketValue)),
      metric('累计收益率',percent(account.returnPercent),tone(account.returnPercent)),
    ].join('');
    holdingRows.innerHTML=account.positions.map(row=>`<tr><td>${esc(row.name)} · ${esc(row.code.slice(2))}</td>
      <td>${integer.format(row.quantity)}</td><td>${integer.format(row.available)}</td>
      <td>${yuan(row.cost/row.quantity)}</td><td>${yuan(row.price)}${row.estimated?'（估）':''}</td>
      <td class="${tone(row.value-row.cost)}">${yuan(row.value-row.cost)}</td>
      <td><button type="button" data-sim-stock="${esc(row.code)}">${row.available?'卖出 / 查看':'查看'}</button></td></tr>`).join('')||
      emptyRow(7,'暂无持仓');
    $('simHistoryRows').innerHTML=account.orders.map(order=>`<tr><td>${esc(order.time)}</td><td>${esc(order.name)} · ${esc(order.code.slice(2))}</td>
      <td>${order.side==='buy'?'买入':'卖出'}</td><td>${integer.format(order.filled)} / ${integer.format(order.quantity)}</td>
      <td>${order.filled?yuan(order.amount/order.filled):'—'}</td><td>${order.fees?yuan(order.fees.total):'—'}</td>
      <td>${resultNames[order.status]}</td></tr>`).join('')||emptyRow(7,'还没有委托');
    renderTrade();
  }

  async function refresh(){
    const sequence=++loadSequence;
    try{
      const data=await request();
      if(sequence===loadSequence){snapshot=data;render(data);}
      return true;
    }catch(error){
      if(sequence===loadSequence){
        $('simTradingStatus').textContent=error.status===401?'金融登录已过期，请重新登录':error.message;
        $('simOrderSubmit').disabled=true;
      }
      return false;
    }
  }

  function selectSide(side){
    sideInput.value=side;
    const holding=ownHolding();
    const price=side==='buy'?quote.bestAsk:quote.bestBid;
    limitInput.value=((price??quote.price)/100).toFixed(2);
    const minimum=side==='sell'?Math.min(quote.board.minimum,holding?.available??0):quote.board.minimum;
    quantityInput.value=minimum||'';
    renderTrade();
  }

  async function loadQuote(code,sequence,side){
    const data=await request('/quote?'+new URLSearchParams({code}));
    if(sequence!==searchSequence)return;
    quote=data;
    $('simSearchResults').hidden=true;
    $('simSearchStatus').textContent='';
    $('simOrderState').textContent='';
    searchInput.value=quote.code.slice(2);
    selectSide(side);
  }

  const search=async (term,pick='buy')=>{
    const sequence=++searchSequence;
    quote=null;
    renderTrade();
    $('simSearchResults').hidden=true;
    $('simSearchStatus').textContent='正在查行情…';
    try{
      if(isStock.test(term))return await loadQuote(term,sequence,pick);
      const {matches}=await request('/api/finance/watch-search?'+new URLSearchParams({kind:'stock',q:term}));
      if(sequence!==searchSequence)return;
      const stocks=matches.filter(match=>isStock.test(match.code));
      if(stocks.length===1)return await loadQuote(stocks[0].code,sequence,pick);
      const choices=$('simSearchResults');
      choices.innerHTML=stocks.map(stock=>`<li><button type="button" data-sim-stock="${esc(stock.code)}">${esc(stock.name)} · ${esc(stock.code.slice(2))}</button></li>`).join('');
      choices.hidden=!stocks.length;
      $('simSearchStatus').textContent=stocks.length?'请选择股票':'没有找到符合条件的 A 股';
    }catch(error){
      if(sequence===searchSequence)$('simSearchStatus').textContent=error.message;
    }
  };

  $('simSearchForm').addEventListener('submit',event=>{event.preventDefault();void search(searchInput.value.trim());});
  searchInput.addEventListener('input',()=>{
    ++searchSequence;
    quote=null;
    $('simSearchResults').hidden=true;
    $('simSearchStatus').textContent='';
    renderTrade();
  });
  $('simSearchResults').addEventListener('click',event=>{
    const button=event.target.closest('[data-sim-stock]');
    if(button)void search(button.dataset.simStock);
  });
  holdingRows.addEventListener('click',event=>{
    const button=event.target.closest('[data-sim-stock]');
    if(!button)return;
    const code=button.dataset.simStock;
    void search(code,snapshot?.account?.positions.find(row=>row.code===code)?.available?'sell':'buy');
    $('simOrderTitle').scrollIntoView({block:'nearest'});
  });
  sideInput.addEventListener('change',()=>{if(quote)selectSide(sideInput.value);});
  $('simTradingJoinButton').addEventListener('click',async()=>{
    if(submitting)return;
    submitting=true;
    $('simTradingJoinButton').disabled=true;
    try{
      ++loadSequence;
      snapshot=await request('/join',{});
      ++loadSequence;
      render(snapshot);
    }catch(error){$('simTradingStatus').textContent=error.message;}
    finally{submitting=false;$('simTradingJoinButton').disabled=false;}
  });
  orderForm.addEventListener('submit',async event=>{
    event.preventDefault();
    if(submitting||!quote||snapshot?.session!=='open')return;
    const details={code:quote.code,side:sideInput.value,quantity:quantityInput.valueAsNumber,limit:limitInput.value};
    const serialized=JSON.stringify(details);
    const id=retryOrder?.serialized===serialized?retryOrder.id:crypto.randomUUID();
    submitting=true;
    renderTrade();
    $('simOrderState').textContent='正在提交模拟委托…';
    try{
      const {order}=await request('/orders',{...details,id});
      retryOrder=null;
      $('simOrderState').textContent=resultNames[order.status]+(order.filled?` · 成交 ${integer.format(order.filled)} 股，均价 ${yuan(order.amount/order.filled)}`:'');
      await refresh();
    }catch(error){
      if(error.status>=400&&error.status<500){
        retryOrder=null;
        $('simOrderState').textContent=error.message;
      }else{
        retryOrder={serialized,id};
        $('simOrderState').textContent='委托结果待确认。可查看委托记录，或保留原参数重试。';
        await refresh();
      }
    }finally{submitting=false;renderTrade();}
  });
  return {refresh};
})();
