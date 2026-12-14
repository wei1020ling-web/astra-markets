'use strict';
(() => {
  const movingAverages=(()=>{
    const key='astra-market-ma-periods-v1';
    const valid=period=>Number.isSafeInteger(period)&&period>0;
    const listeners=new Set();
    let periods=[...AikoAnalysis.periods];
    try{
      const saved=JSON.parse(localStorage.getItem(key));
      if(Array.isArray(saved)&&saved.every(valid))periods=[...new Set(saved)].sort((a,b)=>a-b);
    }catch(_){}

    function series(){
      return periods.map((period,i)=>({
        period, key:'MA'+period, color:AikoAnalysis.colors[i]??`hsl(${Math.round(i*137.508)%360} 55% 39%)`,
      }));
    }

    function set(next){
      periods=next.sort((a,b)=>a-b);
      try{localStorage.setItem(key,JSON.stringify(periods));}catch(_){}
      for(const update of listeners)update();
    }

    function mount(container,redraw){
      container.append(document.getElementById('movingAverageTemplate').content.cloneNode(true));
      const form=container.querySelector('form'),input=form.querySelector('input');
      const list=container.querySelector('.moving-average-series'),message=container.querySelector('.moving-average-message');
      function render(){
        const buttons=series().map(({period,key,color})=>{
          const button=document.createElement('button');
          button.type='button';
          button.dataset.period=period;
          button.style.setProperty('--series-color',color);
          button.textContent=key+' ×';
          button.setAttribute('aria-label','删除 '+key);
          return button;
        });
        list.replaceChildren(...buttons);
        list.hidden=!buttons.length;
      }
      form.addEventListener('submit',event=>{
        event.preventDefault();
        const value=input.value.trim();
        const period=Number(value);
        if(!/^\d+$/.test(value)||!valid(period)){
          message.textContent='请输入大于 0 的整数。';
          return;
        }
        if(periods.includes(period)){
          message.textContent='MA'+period+' 已添加。';
          return;
        }
        input.value='';
        message.textContent='';
        set([...periods,period]);
      });
      list.addEventListener('click',event=>{
        const button=event.target.closest('[data-period]');
        if(!button)return;
        const period=Number(button.dataset.period);
        message.textContent='';
        set(periods.filter(item=>item!==period));
        input.focus();
      });
      listeners.add(()=>{render();redraw();});
      render();
    }

    return {mount,series};
  })();

  function createFinanceSim(board,idPrefix,getWatch,updateWatch){
    const $=id=>board.querySelector('#'+idPrefix+id);
    const prefix='/api/finance/'+board.id;
    const money=new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'});
    const fundMoney=new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY',minimumFractionDigits:3,maximumFractionDigits:3});
    const integer=new Intl.NumberFormat('zh-CN');
    const yuan=cents=>money.format(cents/100);
    const isHK=code=>/^hk\d{5}$/.test(code);
    const isUS=code=>/^us[A-Z]{1,5}(?:\.[A-Z])?$/.test(code);
    const foreign=code=>isHK(code)||isUS(code);
    const hkPrice=ticks=>'HK$'+(ticks/1000).toFixed(3);
    const tradePrice=(ticks,precision=2,code)=>isUS(code)?'US$'+(ticks/100).toFixed(2):isHK(code)?hkPrice(ticks):precision===3?fundMoney.format(ticks/1000):yuan(ticks);
    const isEtf=code=>/^(?:sh5[1268]\d{4}|sz159\d{3})$/.test(code);
    const unitOf=code=>isEtf(code)?'份':'股';
    const averagePrice=(cents,quantity,code)=>tradePrice(cents/quantity*(isEtf(code)?10:1),isEtf(code)?3:2);
    const fillAverage=order=>foreign(order.code)
      ?tradePrice(order.fills.reduce((total,row)=>total+row.price*row.quantity,0)/order.filled,2,order.code)
      :averagePrice(order.amount,order.filled,order.code);
    const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const tone=value=>value>0?'up':value<0?'down':'neutral';
    const percent=value=>(value>0?'+':'')+value.toFixed(2)+'%';
    const openPnl=({pnl,pnlPercent})=>Number.isFinite(pnl)
      ?(pnl>0?'+':'')+yuan(pnl)+(Number.isFinite(pnlPercent)?'（'+percent(pnlPercent)+'）':'')
      :'—';
    const resultNames={filled:'全部成交',partial:'部分成交，余量撤销',unfilled:'未成交，已撤销',cancelled:'已撤单',expired:'已到期'};
    const resultName=order=>order.status==='working'?(order.filled?'部分成交，余量挂单':'挂单中'):resultNames[order.status];
    const isStock=/^hk\d{5}$|^(?:(?:sh)?(?:60[0135]|688|5[1268]\d)|(?:sz)?(?:00[0-3]|30[01]|159)|(?:bj)?920)\d{3}$/i;
    let snapshot,quote,searchSequence=0,loadSequence=0,submitting=false,retryOrder,archiveSequence=0,portfolioSequence=0,portfolioSeason;
    let searchController,selectedCode,tradeRefreshTimer;
    const quoteCache=new Map(),markupByElement=new WeakMap();
    const holdingRows=$('simHoldingsRows'),searchInput=$('simStockSearch'),orderForm=$('simOrderForm');
    const limitInput=$('simOrderLimit'),quantityInput=$('simOrderQuantity'),sideInput=$('simOrderSide');
    const orderAmount=$('simOrderAmount'),orderAmountLabel=$('simOrderAmountLabel');
    const durationInput=$('simOrderDuration'),pendingRows=$('simPendingRows');
    const orderDrafts=new Map(),summary=$('simTradingSummary');
    const summaryCash=$('simSummaryCash'),summaryRank=$('simSummaryRank'),pendingCount=$('simPendingCount');
    const cancelling=new Set();
    let cancelQueue=Promise.resolve();
    let pendingMarkup;
    const archive=$('simArchive'),archiveSelect=$('simArchiveSelect');
    const favoriteList=$('simWatchList'),favoriteToggle=$('simWatchToggle'),favoriteStatus=$('simWatchStatus');
    const chartBox=$('simChartPlot'),chartReadout=$('simChartReadout'),chartModes=$('simChartModes');
    const chartCursor=aikoCursor(chartBox,chartReadout),averageControls=$('simMovingAverages');
    const kline=klineNavigator(chartBox,chartCursor,$('simKlineNavigation'));
    const adjustment=$('simChartAdjustment'),adjustmentControl=$('simChartAdjustmentControl');
    let chartFactors=null;
    const isKline=()=>['day','week','month'].includes(chartMode);
    const usesAdjustment=()=>!foreign(quote?.code)&&isKline()&&adjustment.value!=='raw';
    const adjustmentNames={qfq:'前复权',hfq:'后复权',raw:'不复权'};
    movingAverages.mount(averageControls,()=>{if(isKline())drawPriceChart();});
    let chartMode='tape',chartData={},chartSequence=0,chartFills=[],fillsSequence=0,fillReadFailed=false;
    const chartCache=new Map(),chartRequests=new Map();
    let chartHistory={code:'',bars:[],ended:false};
    let klineCache;
    const usPhases={night:'夜盘',pre:'盘前',regular:'常规盘',post:'盘后'};
    const usMinutes=Array.from({length:961},(_,i)=>240+i)
      .map(m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'));
    const usPhaseLabel=phase=>usPhases[phase]??'美股';
    const usNightMinutes=Array.from({length:420},(_,i)=>(1260+i)%1440)
      .map(m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'));
    const hkMinutes=[...Array.from({length:151},(_,i)=>570+i),...Array.from({length:181},(_,i)=>780+i)]
      .map(m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'));
    const chartRequestKind=(code,kind)=>isHK(code)&&kind==='bars'&&chartMode!=='chips'&&adjustment.value!=='raw'?adjustment.value:kind;
    const chartKind=()=>['tape','five'].includes(chartMode)?'tape':'bars';
    function stockCode(value){
      if(isUS(value))return value;
      const code=String(value??'').toLowerCase();
      const american='us'+code.toUpperCase().replace(/\.US$/,'').replace('-','.');
      if(isUS(american))return american;
      const hk=/^(?:hk(\d{1,5})|(\d{1,5})\.hk|(\d{4,5}))$/.exec(code);
      if(hk)return 'hk'+(hk[1]||hk[2]||hk[3]).padStart(5,'0');
      if(!isStock.test(code))return '';
      if(!/^\d/.test(code))return code;
      const exchange=/^[56]/.test(code)?'sh':code.startsWith('920')?'bj':'sz';
      return exchange+code;
    }
    const shareTypes=new Map();
    let watchVersion=0;
    const favoriteFor=(item,code)=>item.kind==='stock'&&stockCode(item.code)===code;

    function updateFavoriteSelection(){
      for(const button of favoriteList.querySelectorAll('button')){
        if(button.dataset.simFavorite===selectedCode)button.setAttribute('aria-current','true');
        else button.removeAttribute('aria-current');
        button.disabled=submitting;
      }
      favoriteToggle.textContent=quote&&getWatch().some(item=>favoriteFor(item,quote.code))?'移出自选':'加入自选';
      favoriteToggle.hidden=!!quote?.reduceOnly;
      favoriteToggle.disabled=submitting||!!quote?.reduceOnly;
    }

    async function renderWatch(){
      const version=++watchVersion;
      const unknown=getWatch().filter(item=>item.kind==='stock'&&foreign(item.code)&&!shareTypes.has(item.code));
      if(unknown.length){
        try{
          const result=await request('/api/finance/quotes?codes='+unknown.map(item=>item.code).join(','));
          if(version!==watchVersion)return;
          for(const row of result.quotes)if(typeof row.ordinary==='boolean')shareTypes.set(row.code,row.ordinary);
        }catch(_){if(version!==watchVersion)return;}
      }
      const stocks=new Map();
      for(const item of getWatch()){
        if(item.kind!=='stock')continue;
        const code=stockCode(item.code);
        if(foreign(code)&&!shareTypes.get(code))continue;
        if(code&&!stocks.has(code))stocks.set(code,item.name||code.slice(2));
      }
      favoriteList.innerHTML=[...stocks].map(([code,name])=>
        `<li><button type="button" data-sim-favorite="${esc(code)}"><strong>${esc(name)}</strong><small>${esc(code.slice(2))}</small></button></li>`).join('');
      favoriteList.hidden=!stocks.size;
      $('simWatchEmpty').hidden=!!stocks.size;
      updateFavoriteSelection();
    }

    async function request(endpoint='',body,priority='auto',signal){
      const hasBody=body!==undefined;
      const timeout=AbortSignal.timeout(20000);
      const response=await fetch(endpoint.startsWith('/api/')?endpoint:prefix+endpoint,{
        cache:'no-store',credentials:'same-origin',signal:signal?(AbortSignal.any?.([signal,timeout])??signal):timeout,priority,
        ...(hasBody?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),
      });
      const data=await response.json();
      if(!response.ok)throw Object.assign(Error(data.error||'请求未成功，请重试'),{status:response.status});
      return data;
    }

    const metric=(label,value,valueTone='neutral')=>`<div class="portfolio-metric"><span>${label}</span><strong class="${valueTone}">${value}</strong></div>`;
    const emptyRow=(columns,text)=>`<tr><td class="subtle" colspan="${columns}">${text}</td></tr>`;
    const ownHolding=()=>snapshot?.account?.positions.find(item=>item.code===quote?.code);
    function setMarkup(element,markup){
      if(markupByElement.get(element)===markup)return;
      element.innerHTML=markup;
      markupByElement.set(element,markup);
    }

    function tradePoints(rows,minuteChart,formatPrice,digits){
      if(!rows.length||!chartFills.length)return [];
      const groups=new Map();
      const minutes=minuteChart?new Map(rows.map((row,index)=>[row.date+' '+row.time,index])):null;
      function barIndex(date){
        let left=0,right=rows.length;
        while(left<right){
          const middle=Math.floor((left+right)/2);
          if(rows[middle].date<date)left=middle+1;
          else right=middle;
        }
        const row=rows[left];
        return row&&date>=(row.from??row.date)?left:-1;
      }
      for(const fill of chartFills){
        const date=fill.usDate??fill.time.slice(0,10);
        const index=minutes?minutes.get(date+' '+fill.time.slice(11,16)):barIndex(date);
        if(index===undefined||index<0)continue;
        if(!groups.has(index))groups.set(index,new Map());
        const sides=groups.get(index);
        if(!sides.has(fill.side))sides.set(fill.side,{quantity:0,amount:0,start:fill.time,end:fill.time});
        const side=sides.get(fill.side);
        side.quantity+=fill.quantity;
        side.amount+=fill.price*fill.quantity;
        side.end=fill.time;
      }
      return [...groups].sort(([a],[b])=>a-b).map(([index,sides])=>{
        const buy=sides.get('buy'),sell=sides.get('sell');
        const [label,color]=buy&&sell?['T','#99620a']:buy?['B','#be3548']:['S','#245fa7'];
        const tip=[['买入',buy],['卖出',sell]].filter(([,side])=>side).map(([name,{quantity,amount,start,end}])=>{
          const when=start===end?start:start+' 至 '+end;
          return `${name} ${integer.format(quantity)} ${unitOf(quote.code)} · 均价 ${tradePrice(amount/quantity,digits,quote.code)} · ${when}`;
        }).join(' ｜ ');
        const first=buy??sell;
        return {index,label,color,tip,value:rows[index].high??rows[index].close??first.amount/first.quantity/10**digits};
      });
    }

    const markerLegend=marks=>fillReadFailed?' · 模拟成交点更新未完成':
      marks.length?' · 红 B 买入 / 蓝 S 卖出 / 金 T 同周期有买有卖':'';

    async function loadChartFills(code){
      const sequence=++fillsSequence;
      try{
        const data=await request('/fills?'+new URLSearchParams({code}));
        if(sequence!==fillsSequence||quote?.code!==code||data.code!==code)return;
        if(!fillReadFailed&&chartFills.length===data.fills.length&&data.fills.every((fill,i)=>{
          const previous=chartFills[i];
          return fill.time===previous.time&&fill.side===previous.side&&fill.price===previous.price&&fill.quantity===previous.quantity;
        }))return;
        chartFills=data.fills;
        fillReadFailed=false;
      }catch(_){
        if(sequence!==fillsSequence||quote?.code!==code||fillReadFailed)return;
        fillReadFailed=true;
      }
      if(chartMode!=='chips')drawPriceChart();
    }

    function klineSeries(bars,factors,mode,lines){
      const history=chartHistory.bars;
      if(!klineCache||klineCache.bars!==bars||klineCache.history!==history||klineCache.factors!==factors||klineCache.mode!==mode){
        const combined=history.length?history.filter(row=>row[0]<bars[0]?.[0]).concat(bars):bars;
        const daily=AikoAnalysis.bars(combined,factors??[],foreign(quote.code)?'raw':mode);
        klineCache={bars,history,factors,mode,daily,modes:new Map()};
      }
      const periods=lines.map(line=>line.period);
      const key=periods.join(',');
      let entry=klineCache.modes.get(chartMode);
      if(entry?.periods!==key){
        const {daily}=klineCache;
        const rows=AikoAnalysis.indicators(AikoAnalysis.aggregate(daily,chartMode),periods,daily);
        entry={periods:key,rows,coverage:averageCoverageNote(lines,rows)};
        klineCache.modes.set(chartMode,entry);
      }
      return entry;
    }

    function drawSimChips(data,formatPrice){
      const daily=AikoAnalysis.bars(data.bars,[],'none');
      const info=daily.length>1?AikoAnalysis.chips(daily,quote.floatShares):null;
      const metrics=$('simChipMetrics'),plot=$('simChipPlot');
      metrics.hidden=plot.hidden=!info;
      $('simChartLegend').textContent=info?'估算筹码 · 红色为获利筹码 · 绿色为套牢筹码':'';
      if(!info){
        $('simChipStatus').textContent='暂无法估算筹码，需要日线成交量和流通股数或份额。';
        return;
      }
      metrics.innerHTML=[
        metric('获利筹码',info.profit.toFixed(2)+'%'),
        metric('估算平均成本',formatPrice(info.meanCost)+(isUS(quote.code)?' 美元':isHK(quote.code)?' 港元':' 元')),
        metric('70% 成本区间',info.band70.map(formatPrice).join('–')),
        metric('90% 成本区间',info.band90.map(formatPrice).join('–')),
      ].join('');
      plot.innerHTML=chipDistributionSvg(info,formatPrice,'估算持仓成本分布',data.partial?'最新':'收盘');
      $('simChipStatus').textContent=`${info.count} 个交易日 · 按不复权日线、成交量和当前流通股数或份额估算`;
    }

    function drawPriceChart(){
      const kind=chartKind(),data=chartData[kind];
      if(!quote||!data)return;
      $('simPriceChartStatus').textContent=data.date+(isUS(quote.code)?' · 美东时间 · 美元':'')+(data.partial?' · 盘中':'');
      const digits=quote.precision??2;
      const formatPrice=value=>Number.isFinite(value)?value.toFixed(digits):'—';
      if(chartMode==='chips'){
        drawSimChips(data,formatPrice);
        return;
      }
      if(!chartBox.clientWidth)return;
      const volume=value=>Number.isFinite(value)?integer.format(value)+unitOf(quote.code):'—';
      const volumePanel={height:58,series:[{key:'volume',bar:true}],zero:true,
        format:value=>value>=10000?(value/10000).toFixed(1)+'万':integer.format(value)};
      const height=chartBox.clientWidth>600?220:165;
      if(kind==='tape'){
        const hk=isHK(quote.code),us=isUS(quote.code);
        const shortDay=us&&chartMode==='tape'&&data.days.at(-1)?.lastMinute===1020;
        const sessions=data.days.slice(chartMode==='five'?-5:-1),knownCloses=new Map();
        const night=us&&sessions.some(day=>day.points.some(([t])=>t>='21:00'||t<'04:00'));
        const nightOnly=night&&chartMode==='tape'&&sessions[0].points.every(([t])=>t>='21:00'||t<'04:00');
        if(us&&chartMode==='tape'&&snapshot?.usPhase==='night'&&!night){
          $('simPriceChartStatus').textContent=data.date+' · 上次分时 · 等待夜盘行情';
        }
        const offset=night?usNightMinutes.length:0;
        const minutes=nightOnly?usNightMinutes:us?[...(night?usNightMinutes:[]),...(shortDay?usMinutes.slice(0,781):usMinutes)]:hk?hkMinutes:aikoMinutes;
        for(const [i,day] of data.days.entries()){
          const priorDay=data.days[i-1];
          const prior=us?priorDay?.points.findLast(([time])=>time>='09:30'&&time<(priorDay.closeMinute===780?'13:00':'16:00'))?.[1]:
            priorDay?.points.at(-1)?.[1];
          const reference=(quote.usDate??(quote.easternTime??quote.time)?.slice(0,10))===day.date?
            (quote.chartPrevious??quote.previous)/10**digits:prior;
          if(reference>0)knownCloses.set(day.date,reference);
        }
        const rows=sessions.flatMap(({date,points,closeMinute=960})=>{
          const ticks=new Map(points.map(point=>[point[0],point]));
          let reference=knownCloses.get(date)??points[0][1];
          return minutes.map((time,i)=>{
            const tick=ticks.get(time);
            const row={date,time,close:tick?.[1]??null,average:tick?.[2]??null,volume:tick?.[3]??null,
              phase:us?(i<offset?'夜盘':i<offset+330?'盘前':i<offset+closeMinute-240?'常规盘':'盘后'):'',
              reference,breakBefore:i===0||(us?i===offset||i===offset+330||i===offset+closeMinute-240:i===(hk?151:121))};
            if(tick)reference=tick[1];
            return row;
          });
        });
        const early=sessions[0]?.closeMinute===780;
        const labels=nightOnly?[[0,'21:00'],[180,'00:00'],[300,'02:00'],[419,'04:00']]:chartMode==='tape'?us?[...(night?[[0,'21:00']]:[]),[offset,'04:00'],[offset+330,'09:30'],
          early?[offset+540,'13:00']:[offset+720,'16:00'],shortDay?[offset+780,'17:00']:[offset+960,'20:00']]:hk?[[0,'09:30'],[150,'12:00 / 13:00'],[331,'16:00']]:[[0,'09:30'],[120,'11:30 / 13:00'],[241,'15:00']]:
          sessions.map(({date},i)=>[i*minutes.length,date.slice(5)]);
        const lastClose=chartMode==='tape'?knownCloses.get(sessions[0]?.date):null;
        const latest=rows.findLastIndex(row=>row.close!==null);
        if(latest<0){
          chartBox.innerHTML='<div class="empty">暂无可绘制的分时数据</div>';
          chartReadout.textContent='';
          $('simChartLegend').textContent='';
          return;
        }
        const hasVolume=rows.some(row=>Number.isFinite(row.volume));
        const annotations=tradePoints(rows,true,formatPrice,digits);
        const details=new Map(annotations.map(mark=>[mark.index,mark.tip]));
        $('simChartLegend').textContent=(chartMode==='five'&&sessions.length<5?'可用 '+sessions.length+' 个交易日 · ':'')+
          (us?(nightOnly?'夜盘':(night?'夜盘 / ':'')+'盘前 / 常规盘 / 盘后')+' · 美东时间':'蓝线：成交价 · 橙线：均价')+
          (lastClose?' · 虚线：昨收':'')+(hasVolume?' · 下方：成交量':'')+markerLegend(annotations);
        chartCursor.draw(rows,[{height,annotations,format:formatPrice,levels:lastClose?[{value:lastClose}]:[],series:[
          {key:'close',color:'#2563ad',cumulative:true,lastDot:nightOnly},{key:'average',color:'#b57413',cumulative:true},
        ]},...(hasVolume?[volumePanel]:[])],(row,index)=>{
          const detail=details.has(index)?' ｜ 模拟成交 '+details.get(index):'';
          if(row.close===null)return row.date+' '+row.time+' · 无分时数据'+detail;
          const reference=knownCloses.get(row.date);
          return `${row.date} ${row.time} ${row.phase} · 价格 ${formatPrice(row.close)}${reference?' · '+percent((row.close/reference-1)*100):''}${us?'':' · 均价 '+formatPrice(row.average)}${Number.isFinite(row.volume)?' · 量 '+volume(row.volume):''}${detail}`;
        },labels,latest);
        return;
      }
      const adjusted=usesAdjustment();
      const mode=isUS(quote.code)?'raw':adjustment.value;
      if(adjusted&&chartFactors?.code!==quote.code)return;
      const lines=movingAverages.series();
      const {rows,coverage}=klineSeries(data.bars,adjusted?chartFactors.factors:null,mode,lines);
      const macdPanel={height:88,zero:true,levels:[{value:0}],format:formatPrice,series:[
        {key:'MACD',bar:true},{key:'DIF',color:'#2563ad'},{key:'DEA',color:'#b57413'},
      ]};
      let details;
      const initialCount=chartMode==='day'?90:chartMode==='week'?65:36;
      const older=chartHistory.ended?null:loadOlderChart;
      kline.draw(rows,{key:quote.code+':'+chartMode,initialCount,older},visibleRows=>{
        const annotations=tradePoints(visibleRows,false,formatPrice,digits);
        details=new Map(annotations.map(mark=>[visibleRows[mark.index].date,mark.tip]));
        $('simChartLegend').textContent=adjustmentNames[mode]+' · 成交量 · MACD（12, 26, 9）DIF 蓝 / DEA 橙 / 红绿柱'+
          coverage+markerLegend(annotations);
        return [{height,annotations,format:formatPrice,candle:true,series:lines},volumePanel,macdPanel];
      },(row,i)=>{
        const previous=rows[i-1]?.close;
        const day=row.from&&row.from!==row.date?row.from+' 至 '+row.date:row.date;
        const detail=details.has(row.date)?' ｜ 模拟成交 '+details.get(row.date):'';
        const averages=lines.map(({key})=>' · '+key+' '+formatPrice(row[key])).join('');
        return `${day} · 开 ${formatPrice(row.open)} · 高 ${formatPrice(row.high)} · 低 ${formatPrice(row.low)} · 收 ${formatPrice(row.close)}${previous?' · '+percent((row.close/previous-1)*100):''} · 量 ${volume(row.volume)} · DIF ${formatPrice(row.DIF)} · DEA ${formatPrice(row.DEA)} · MACD ${formatPrice(row.MACD)}${averages}${detail}`;
      });
    }

    async function loadOlderChart(){
      const history=chartHistory,code=quote?.code;
      const before=history.bars[0]?.[0]??chartData.bars?.bars[0]?.[0];
      if(!code||history.code!==code||!before||history.ended)return false;
      const query=new URLSearchParams({code,kind:chartRequestKind(code,'bars'),before});
      const next=await request('/api/finance/sim-chart?'+query,undefined,'low');
      if(quote?.code!==code||chartHistory!==history)return false;
      const older=next.code===code&&Array.isArray(next.bars)?next.bars.filter(row=>row[0]<before):null;
      if(!older)throw new Error('历史行情不一致');
      history.ended=!older.length;
      if(older.length)history.bars=older.concat(history.bars);
      if(isKline())drawPriceChart();
      return !!older.length;
    }

    function requestChart(code,kind,{refresh=false,priority='auto'}={}){
      kind=chartRequestKind(code,kind);
      const key=code+':'+kind;
      const pending=chartRequests.get(key);
      if(pending)return pending;
      const cached=chartCache.get(key);
      if(!refresh&&cached?.until>Date.now())return Promise.resolve(cached.data);
      const query=new URLSearchParams({code,kind});
      const task=request('/api/finance/sim-chart?'+query,undefined,priority).then(data=>{
        if(data.code!==code)throw new Error('行情代码不一致，请重新查询');
        chartCache.delete(key);
        if(kind==='factors'&&(!Array.isArray(data.factors)||!data.factors.length))throw new Error('复权因子暂不可用');
        chartCache.set(key,{data,until:Date.now()+(kind==='tape'?20000:kind==='factors'?300000:60000)});
        if(chartCache.size>24)chartCache.delete(chartCache.keys().next().value);
        return data;
      }).finally(()=>chartRequests.delete(key));
      chartRequests.set(key,task);
      return task;
    }

    async function loadPriceChart(refresh=false){
      if(!quote)return;
      const code=quote.code,kind=chartKind(),sequence=++chartSequence;
      const showChips=chartMode==='chips',adjusted=usesAdjustment();
      const requested=chartRequestKind(code,kind);
      if(isHK(code)&&kind==='bars'&&chartHistory.adjustment!==requested){
        chartHistory={code,bars:[],ended:false,adjustment:requested};
        chartData.bars=null;
        klineCache=null;
      }
      const now=Date.now(),cached=chartCache.get(code+':'+requested),cachedFactors=chartCache.get(code+':factors');
      if(!chartData[kind]&&cached?.until>now)chartData[kind]=cached.data;
      if(adjusted&&chartFactors?.code!==code&&cachedFactors?.until>now)chartFactors=cachedFactors.data;
      const ready=chartData[kind]&&(!adjusted||chartFactors?.code===code);
      $('simChipPanel').hidden=!showChips;
      averageControls.hidden=!isKline();
      adjustmentControl.hidden=!isKline()||isUS(code);
      if(!isKline()||!ready)kline.show(false);
      chartBox.hidden=chartReadout.hidden=showChips;
      if(ready){
        if(!refresh){drawPriceChart();return;}
      }else{
        $('simPriceChartStatus').textContent='正在读取行情…';
        $('simChartLegend').textContent='';
        chartReadout.textContent='';
        chartBox.textContent='';
        $('simChipMetrics').hidden=$('simChipPlot').hidden=true;
        $('simChipStatus').textContent='';
      }
      try{
        const [data,factors]=await Promise.all([
          requestChart(code,kind,{refresh}),
          adjusted?requestChart(code,'factors'):null,
        ]);
        if(sequence!==chartSequence||quote?.code!==code)return;
        const revision=factors&&chartFactors!==factors;
        if(factors)chartFactors=factors;
        if(chartData[kind]===data&&!revision)return;
        if(kind==='bars'&&data.bars.length&&chartData.bars?.bars){
          const earlier=chartData.bars.bars.filter(row=>row[0]<data.bars[0][0]);
          if(earlier.length)chartHistory.bars=chartHistory.bars.concat(earlier);
        }
        chartData[kind]=data;
        drawPriceChart();
      }catch(error){
        if(sequence!==chartSequence||quote?.code!==code)return;
        $('simPriceChartStatus').textContent=ready?'更新未完成 · 显示上次行情':
          error.name==='TimeoutError'?'行情加载超时，可切换周期后重试':error.message;
      }
    }

    chartModes.addEventListener('click',event=>{
      const button=event.target.closest('[data-sim-chart]');
      if(!button||!quote||button.dataset.simChart===chartMode&&chartData[chartKind()])return;
      chartMode=button.dataset.simChart;
      for(const item of chartModes.querySelectorAll('button'))item.setAttribute('aria-pressed',String(item===button));
      void loadPriceChart();
    });
    adjustment.addEventListener('change',()=>void loadPriceChart());
    if(typeof ResizeObserver!=='undefined')new ResizeObserver(drawPriceChart).observe(chartBox);

    const priceButtons=orderForm.querySelectorAll('[data-price]');
    const portionButtons=orderForm.querySelectorAll('[data-portion]');

    function hkEstimate(hkd,fx){
      // Same per-component rounding as sim-hk.charges, in HK cents before conversion.
      const fee=Math.max(500,Math.round(hkd*3/10000))+Math.ceil(hkd/100000)*100+
        Math.round(hkd*565/10000000)+Math.round(hkd*27/1000000)+Math.round(hkd*15/10000000)+Math.round(hkd*42/1000000);
      return {amount:Math.round(hkd*fx),fees:Math.round(fee*fx)};
    }
    function foreignEstimate(cents){
      if(isHK(quote.code))return hkEstimate(cents,quote.fx);
      const amount=Math.round(cents*quote.fx);
      return {amount,fees:Math.max(1,Math.round(amount*3/10000))};
    }
    const tradingSession=(data=snapshot)=>isUS(quote?.code)?data?.usSession:isHK(quote?.code)?data?.hkSession:data?.session;
    function sizeForPortion(percent){
      const {minimum,step,maximum}=quote.board;
      if(sideInput.value==='sell'){
        const available=ownHolding()?.available??0;
        if(percent===100&&available<=maximum)return available;
        const quantity=Math.floor(Math.min(maximum,available*percent/100)/step)*step;
        return quantity>=minimum?quantity:0;
      }
      if(!limitInput.validity.valid||!limitInput.value)return 0;
      const scale=10**(quote.precision??2);
      const ticks=Math.round(limitInput.valueAsNumber*scale);
      const budget=Math.floor((snapshot?.account?.availableCash??snapshot?.account?.cash??0)*percent/100);
      // Match the server's rounded principal, minimum commission and transfer fee.
      let lower=0,upper=Math.floor(maximum/step);
      while(lower<upper){
        const lots=Math.ceil((lower+upper)/2);
        const amount=Math.round(lots*step*ticks/(scale/100));
        const commission=Math.max(500,Math.round(amount*3/10000));
        const transfer=isEtf(quote.code)?0:Math.round(amount/100000);
        const converted=foreign(quote.code)?foreignEstimate(amount):null;
        if((converted?converted.amount+converted.fees:amount+commission+transfer)<=budget)lower=lots;
        else upper=lots-1;
      }
      return lower*step>=minimum?lower*step:0;
    }

    function priceShortcut(key){
      if(!foreign(quote?.code))return quote?.[key];
      if(key==='price')return quote.price;
      if(isUS(quote.code)){
        const price=(Math.round(limitInput.valueAsNumber*100)||quote.price)+(key==='bestBid'?-1:1);
        return price>0&&price<1e8?price:null;
      }
      const ticks=Math.round(limitInput.valueAsNumber*1000)||quote.price;
      const down=key==='bestBid';
      const tick=quote.spreads.find(([ceiling])=>(down?ticks:ticks+1)<=ceiling)?.[1]??5000;
      const next=down?(Math.ceil(ticks/tick)-1)*tick:(Math.floor(ticks/tick)+1)*tick;
      const [low,high]=sideInput.value==='buy'?quote.buyRange:quote.sellRange;
      return next>=low&&next<=high?next:null;
    }
    function renderOrderAmount(){
      const hk=isHK(quote?.code);
      for(const button of priceButtons){
        const key=button.dataset.price;
        const text=key==='price'?'现价':isUS(quote?.code)?(key==='bestBid'?'−0.01':'+0.01'):
          key==='bestBid'?(hk?'减一档':'买一'):(hk?'加一档':'卖一');
        if(button.textContent!==text){button.textContent=text;button.setAttribute('aria-label',text);}
        button.disabled=submitting||!priceShortcut(key);
      }
      const ticks=Math.round(limitInput.valueAsNumber*1000);
      const step=hk?quote.spreads.find(([ceiling])=>ticks<=ceiling)?.[1]:null;
      limitInput.setCustomValidity(step&&ticks%step?'请按 '+(step/1000).toFixed(3)+' 港元的档位填写，或使用加减一档':'');
      for(const button of portionButtons){
        const quantity=quote?sizeForPortion(Number(button.dataset.portion)):0;
        button.disabled=submitting||!quantity;
        button.title=quantity?integer.format(quantity)+' '+unitOf(quote.code):'该比例下可委托数量不足';
      }
      const label=foreign(quote?.code)?(sideInput.value==='buy'?'预计支出（含费）':'预计到账（扣费后）'):sideInput.value==='buy'?'预计买入金额（不含费用）':'预计卖出金额（不含费用）';
      if(orderAmountLabel.textContent!==label)orderAmountLabel.textContent=label;
      const scale=10**(quote?.precision??2);
      const grossTicks=Math.round(limitInput.valueAsNumber*scale)*quantityInput.valueAsNumber;
      let amount=quote&&limitInput.validity.valid&&quantityInput.validity.valid&&Number.isSafeInteger(grossTicks)&&grossTicks>0
        ?yuan(Math.round(grossTicks/(scale/100))):'—';
      const detail=$('simOrderConversion');
      detail.hidden=!foreign(quote?.code)||amount==='—';
      if(!detail.hidden){
        const cents=Math.round(grossTicks/(scale/100));
        const estimate=foreignEstimate(cents);
        detail.textContent=(hk?'HK$':'US$')+(cents/100).toFixed(2)+' · 费用约 '+yuan(estimate.fees);
        amount=yuan(estimate.amount+(sideInput.value==='buy'?estimate.fees:-estimate.fees));
      }
      if(orderAmount.value!==amount)orderAmount.value=amount;
    }

    function canQueueNight(){
      return isUS(quote?.code)&&snapshot?.usPhase==='night'&&quote.canQueue&&durationInput.value==='day';
    }

    function renderTrade(){
      const holding=ownHolding();
      $('simQuotePanel').hidden=!quote;
      $('simPriceChart').hidden=!quote;
      orderForm.hidden=!quote;
      updateFavoriteSelection();
      if(!quote)return;
      const digits=quote.precision??2,scale=10**digits,unit=unitOf(quote.code);
      const hk=isHK(quote.code),us=isUS(quote.code);
      const waiting=us&&snapshot?.usPhase!==quote.phase;
      sideInput.options[0].disabled=!!quote.reduceOnly;
      if(quote.reduceOnly)sideInput.value='sell';
      durationInput.options[0].textContent=us&&snapshot?.usPhase?
        usPhaseLabel(snapshot.usPhase)+'挂单':us?'本时段挂单':'当日挂单';
      const quotePrice=value=>value?tradePrice(value,digits,quote.code):'—';
      const cycle=quote.dayTrade===null?'回转属性待确认 · 暂按 T+1':quote.dayTrade?'T+0':'T+1';
      const daily=(quote.price/quote.previous-1)*100;
      setMarkup($('simStockQuote'),`<div><strong>${esc(quote.name)}</strong> <span class="subtle">${esc(quote.code.slice(2))} · ${esc(quote.board.name)} · ${cycle}${quote.reduceOnly?' · 已有持仓仅可卖出':''}</span></div>
        <div><strong>${quotePrice(quote.price)}</strong> <span class="${tone(daily)}">${percent(daily)}</span></div>
        ${us?`<p>1 美元 ≈ ${quote.fx.toFixed(4)} 元 · 可卖 ${integer.format(holding?.available??0)} 股</p>
        <p>${waiting?'最近报价 · ':''}${usPhaseLabel(quote.phase)} · 美东 ${esc(quote.easternTime)} · ${quote.phase==='post'?'较收盘':'较昨收'}</p>
        <p>${tradingSession()!=='open'?'休市，仅展示行情':canQueueNight()?'等待最新夜盘报价 · 可先挂限价单，04:00 美东到期':waiting?'等待本时段报价，暂停撮合':esc(quote.unavailable??('按最新价模拟撮合 · 美东 '+snapshot.usPhaseEnd+' 到期'))}</p>`:hk?`<p>每手 ${quote.lot} 股 · 可卖 ${integer.format(holding?.available??0)} 股 · 1 港元 ≈ ${quote.fx.toFixed(4)} 元</p>
        <p>${esc(quote.time)} · ${quote.active?'按最新成交价模拟撮合':'暂无有效成交'}</p>`:`<p>买一 ${quotePrice(quote.bestBid)} · 卖一 ${quotePrice(quote.bestAsk)} · 可卖 ${integer.format(holding?.available??0)} ${unit}</p>
        <p>涨停 ${quotePrice(quote.limitHigh)} · 跌停 ${quotePrice(quote.limitLow)} · ${esc(quote.time)}</p>`}`);
      $('simOrderUnit').textContent='数量（'+unit+'）';
      $('simOrderCurrency').textContent=us?'限价（美元）':hk?'限价（港元）':'限价（元）';
      quantityInput.step=hk?quote.lot:1;
      quantityInput.min=hk?quote.lot:1;
      limitInput.step=(1/scale).toFixed(digits);
      limitInput.min=quote.limitLow?(quote.limitLow/scale).toFixed(digits):limitInput.step;
      limitInput.max=us?'999999.99':quote.limitHigh?(quote.limitHigh/scale).toFixed(digits):'';
      quantityInput.max=sideInput.value==='sell'
        ?Math.max(1,Math.min(quote.board.maximum,holding?.available??0)):quote.board.maximum;
      const selling=sideInput.value==='sell';
      const {minimum,step,cage}=quote.board;
      let low=quote.limitLow,high=quote.limitHigh;
      if(hk){
        [low,high]=selling?quote.sellRange:quote.buyRange;
        limitInput.min=(low/scale).toFixed(digits);
        limitInput.max=(high/scale).toFixed(digits);
      }
      if(low&&high&&cage){
        const reference=(selling?quote.bestBid??quote.bestAsk:quote.bestAsk??quote.bestBid)??quote.price;
        if(selling)low=Math.max(low,Math.min(reference-10,Math.ceil(reference*(100-cage)/100)));
        else high=Math.min(high,Math.max(reference+10,Math.floor(reference*(100+cage)/100)));
      }
      $('simOrderLimitHelp').textContent=us?'每档 0.01 美元 · 汇率时间 '+quote.fxTime+'（北京）':low&&high&&low<=high
        ?`参考限价 ${quotePrice(low)}–${quotePrice(high)}${hk?' · 现价每档 '+(quote.spread/1000).toFixed(3)+' 港元':''}`:'当前没有有效限价范围';
      $('simOrderQuantityHelp').textContent=(us?'1 股起，按整股填写':step===minimum?`每手 ${minimum} ${unit}，按整手填写`:`${minimum} ${unit}起，每次增 ${step} ${unit}`)+
        (selling?` · 可卖 ${integer.format(holding?.available??0)} ${unit}${hk||us?'':'，零头按余额'}`:'');
      renderOrderAmount();
      if(!submitting)$('simOrderSubmit').textContent=canQueueNight()?'提交夜盘限价挂单':'提交模拟委托';
      $('simOrderSubmit').disabled=submitting||cancelling.size>0||tradingSession()!=='open'||(us?(waiting||!!quote.unavailable)&&!canQueueNight():hk?!quote.active:!quote.limitLow||!quote.limitHigh)||
        (sideInput.value==='sell'&&!holding?.available);
    }

    const rankRows=(leaderboard,showPortfolio=false,empty='还没有人参赛')=>leaderboard.map(row=>{
      const name=esc(row.name);
      const sourceAttr=row.source==='competition'?' data-sim-source="competition"':'';
      const label=showPortfolio&&!row.own
        ?`<button type="button" data-sim-player="${name}"${sourceAttr}>${name}</button>`
        :name+(row.own?'（我）':'');
      return `<tr${row.own?' class="selected"':''}><td>${row.rank}</td>
        <td>${label}</td>
        <td>${yuan(row.assets)}${row.estimated?'（估）':''}</td>
        <td class="${tone(row.returnPercent)}">${percent(row.returnPercent)}</td></tr>`;
    }).join('')||emptyRow(4,empty);
    const orderRows=orders=>orders.map(order=>`<tr><td>${esc(order.time)}</td><td>${esc(order.name)} · ${esc(order.code.slice(2))}${order.usPhase?' · '+usPhaseLabel(order.usPhase):''}</td>
        <td>${order.side==='buy'?'买入':'卖出'}</td><td>${integer.format(order.filled)} / ${integer.format(order.quantity)} ${unitOf(order.code)}</td>
        <td>${order.filled?fillAverage(order):'—'}</td><td>${order.filled?yuan(order.amount):'—'}</td>
        <td>${order.fees?yuan(order.fees.total):'—'}</td><td>${resultName(order)}</td></tr>`).join('')||emptyRow(8,'还没有委托');

    function renderPending(account){
      const frozen=$('simFrozenCash');
      frozen.hidden=!account.frozenCash;
      frozen.textContent=account.frozenCash?'冻结资金 '+yuan(account.frozenCash):'';
      const pending=account.pendingOrders??[];
      if(pendingCount){
        pendingCount.hidden=!pending.length;
        pendingCount.textContent=pending.length;
      }
      const markup=pending.map(order=>`<tr class="sim-pending-order" role="row">
        <td role="cell"><strong>${esc(order.name)}</strong> <span class="subtle">${esc(order.code.slice(2))}${order.usPhase?' · '+usPhaseLabel(order.usPhase):''}</span></td>
        <td role="cell">${order.side==='buy'?'买入':'卖出'}</td>
        <td role="cell"><small aria-hidden="true">限价</small>${tradePrice(order.limit,isEtf(order.code)?3:2,order.code)}</td>
        <td role="cell"><small aria-hidden="true">已成交</small>${integer.format(order.filled)} ${unitOf(order.code)}</td>
        <td role="cell"><small aria-hidden="true">剩余</small>${integer.format(order.quantity-order.filled)} ${unitOf(order.code)}</td>
        <td role="cell"><time>${esc(order.time)}</time></td>
        <td role="cell"><button type="button" data-sim-cancel="${esc(order.id)}" aria-label="撤单 ${order.side==='buy'?'买入':'卖出'} ${esc(order.name)} ${esc(order.time)}"${cancelling.has(order.id)?' disabled':''}>撤单</button></td></tr>`).join('')||
        emptyRow(7,'暂无挂单');
      if(markup!==pendingMarkup){
        pendingRows.innerHTML=markup;
        pendingMarkup=markup;
      }
    }

    async function loadArchive(){
      const key=archiveSelect.value,sequence=++archiveSequence;
      if(!key)return;
      $('simArchiveStatus').textContent='正在读取历史赛季…';
      $('simArchiveBoard').hidden=true;
      $('simArchivePersonal').hidden=true;
      try{
        const data=await request('/history?'+new URLSearchParams({season:key}));
        if(sequence!==archiveSequence)return;
        $('simArchiveStatus').textContent=data.settled?'已结算':'收盘数据待齐，暂未出榜';
        $('simArchiveBoard').hidden=!data.settled;
        $('simArchiveRankRows').innerHTML=rankRows(data.leaderboard);
        $('simArchivePersonal').hidden=!data.orders.length;
        $('simArchiveOrderRows').innerHTML=orderRows(data.orders);
      }catch(error){
        if(sequence===archiveSequence)$('simArchiveStatus').textContent=error.message;
      }
    }

    archive.addEventListener('toggle',()=>{if(archive.open)void loadArchive();});
    archiveSelect.addEventListener('change',()=>void loadArchive());

    function closePortfolio(){
      ++portfolioSequence;
      $('simOtherPortfolio').hidden=true;
    }
    $('simOtherClose').addEventListener('click',closePortfolio);
    $('simRankRows').addEventListener('click',async event=>{
      const button=event.target.closest('[data-sim-player]');
      if(!button)return;
      const sequence=++portfolioSequence,name=button.dataset.simPlayer;
      portfolioSeason=snapshot?.season.start;
      $('simOtherPortfolio').hidden=false;
      const params=new URLSearchParams({name});
      if(button.dataset.simSource==='competition')params.set('source','competition');
      $('simOtherTitle').textContent=name+'的持仓';
      $('simOtherStatus').textContent='正在读取当前持仓…';
      $('simOtherTable').hidden=true;
      $('simOtherPnl').hidden=true;
      $('simOtherTitle').focus();
      try{
        const data=await request('/portfolio?'+params);
        if(sequence!==portfolioSequence)return;
        $('simOtherStatus').textContent=data.positions.length?
          data.season.start+' 至 '+data.season.end+(data.positions.some(row=>row.estimated)?' · 部分市值为估算':''):
          '该参赛者当前空仓';
        const summary=$('simOtherPnlValue');
        summary.textContent=openPnl(data.summary??{});
        summary.className=tone(data.summary?.pnl);
        $('simOtherPnl').hidden=!data.positions.length||!data.summary;
        $('simOtherRows').innerHTML=data.positions.map(row=>`<tr><td>${esc(row.name)} · ${esc(row.code.slice(2))}</td>
          <td>${integer.format(row.quantity)} ${unitOf(row.code)}</td><td>${tradePrice(row.price,row.precision,row.code)}</td>
          <td>${yuan(row.marketValue)}${row.estimated?'（估）':''}</td><td class="${tone(row.pnl)}">${openPnl(row)}</td>
          <td>${row.weight.toFixed(2)}%</td></tr>`).join('');
        $('simOtherTable').hidden=!data.positions.length;
      }catch(error){
        if(sequence===portfolioSequence)$('simOtherStatus').textContent=error.message;
      }
    });

    function render(data){
      const {account,leaderboard,season,seasons}=data;
      const status={open:'可交易',closed:'休市',break:'午休',calendar:'日历待确认'};
      $('simTradingStatus').textContent=`${season.start} 至 ${season.end} · A 股 ${status[data.session]} · 港股 ${status[data.hkSession]??'待确认'} · 美股 ${usPhases[data.usPhase]??status[data.usSession]??'待确认'}`+
        (data.refreshPending?' · 正在更新估值':'');
      $('simTradingJoin').hidden=!!account;
      $('simTradingAccount').hidden=!account;
      if(summary)summary.hidden=!account;
      $('simTradingJoinButton').disabled=submitting;
      const combined=board.id==='sim-paper';
      const myRank=leaderboard.find(row=>row.own)?.rank;
      $('simRankSummary').textContent=combined
        ?(data.leaderboardComplete===false?'成绩暂未就绪':`${leaderboard.length} 人上榜 · 按本季收益率排名`)
        :`${leaderboard.length} 人参赛 · 按本季收益率排名`;
      const empty=combined?(data.leaderboardComplete===false?'正在等待成绩':'暂无上榜成绩'):undefined;
      setMarkup($('simRankRows'),rankRows(leaderboard,!!account,empty));
      if(!account||portfolioSeason&&portfolioSeason!==season.start)closePortfolio();
      const previous=archiveSelect.value;
      archive.hidden=!seasons.length;
      setMarkup(archiveSelect,seasons.map(row=>`<option value="${esc(row.start)}">${esc(row.start)} 至 ${esc(row.end)}</option>`).join(''));
      if(seasons.some(row=>row.start===previous))archiveSelect.value=previous;
      if(archive.open&&seasons.length&&(archiveSelect.value!==previous||$('simArchiveBoard').hidden))void loadArchive();
      if(!account){
        if(combined&&myRank)$('simRankSummary').textContent+=` · 大赛成绩综合第 ${myRank} 名`;
        return;
      }
      if(summaryRank)summaryRank.textContent=myRank?`第 ${myRank} 名`:'待上榜';
      else if(data.competitionMember){
        $('simOwnRank').textContent=myRank?`大赛成绩 · 综合第 ${myRank} 名`:'大赛成交后上榜';
      }else $('simOwnRank').textContent=myRank?`综合第 ${myRank} 名`:'';
      renderAccount(account);
    }

    function renderAccount(account,deferHistory=false){
      const availableCash=yuan(account.availableCash??account.cash);
      if(summaryCash)summaryCash.textContent=availableCash;
      setMarkup($('simTradingMetrics'),[
        metric('总资产'+(account.estimated?'（估算）':''),yuan(account.assets)),
        ...(!summaryCash?[metric('可用资金',availableCash)]:[]),metric('持仓市值',yuan(account.marketValue)),
        metric('本季收益率',percent(account.returnPercent),tone(account.returnPercent)),
      ].join(''));
      setMarkup(holdingRows,account.positions.map(row=>`<tr><td>${esc(row.name)} · ${esc(row.code.slice(2))}</td>
        <td>${integer.format(row.quantity)} ${unitOf(row.code)}</td><td>${integer.format(row.available)}</td>
        <td>${averagePrice(row.cost,row.quantity,row.code)}</td><td>${tradePrice(row.price,row.precision,row.code)}${row.estimated?'（估）':''}</td>
        <td class="${tone(row.value-row.cost)}">${yuan(row.value-row.cost)}</td>
        <td><button type="button" data-sim-stock="${esc(row.code)}">${row.available?'卖出 / 查看':'查看'}</button></td></tr>`).join('')||
        emptyRow(7,'暂无持仓'));
      renderPending(account);
      renderTrade();
      if(deferHistory){
        requestAnimationFrame(()=>requestAnimationFrame(()=>{
          if(snapshot?.account===account)setMarkup($('simHistoryRows'),orderRows(account.orders));
        }));
      }else setMarkup($('simHistoryRows'),orderRows(account.orders));
    }

    function applyOrderAccount({account,season}){
      if(!account||snapshot?.season.start!==season)return false;
      ++loadSequence;
      snapshot={...snapshot,account};
      renderAccount(account,true);
      return true;
    }

    async function refresh(){
      const sequence=++loadSequence;
      try{
        const data=await request(snapshot?'':'?quick=1');
        if(sequence===loadSequence){
          const inSession=tradingSession()==='open'||tradingSession(data)==='open';
          snapshot=data;
          render(data);
          if(data.refreshPending){void refresh();return true;}
          if(inSession&&quote){
            if(foreign(quote.code)){
              const current=quote;
              void request('/quote?code='+current.code+(current.reduceOnly?'&closing=1':'')).then(next=>{
                if(quote===current&&!submitting&&next.time>=current.time){quote=next;renderTrade();}
              }).catch(()=>{});
            }
            void loadChartFills(quote.code);
            if(chartData[chartKind()])void loadPriceChart(true);
          }
        }
        return true;
      }catch(error){
        if(sequence===loadSequence){
          if(error.status===401)snapshot=null;
          $('simTradingStatus').textContent=error.status===401?'金融登录已过期，请重新登录':error.message;
          $('simOrderSubmit').disabled=true;
        }
        return false;
      }
    }
    function refreshAfterTrade(){
      clearTimeout(tradeRefreshTimer);
      tradeRefreshTimer=setTimeout(()=>{if(!board.hidden&&!document.hidden&&!submitting&&!cancelling.size)void refresh();},1200);
    }

    pendingRows.addEventListener('click',event=>{
      const button=event.target.closest('[data-sim-cancel]');
      const id=button?.dataset.simCancel;
      if(!id||!snapshot?.account||submitting||cancelling.has(id))return;
      const {start:season}=snapshot.season;
      cancelling.add(id);
      button.disabled=true;
      renderTrade();
      const status=$('simCancelStatus');
      status.hidden=false;
      status.textContent=cancelling.size>1?`正在撤单 · ${cancelling.size} 笔待确认…`:'正在撤单…';
      cancelQueue=cancelQueue.then(async()=>{
        try{
          const result=await request('/orders/cancel',{id,season},'high');
          applyOrderAccount(result);
          status.textContent=result.order.filled?'余量已撤单，保留已成交数量。':'已撤单。';
        }catch(error){
          status.textContent=error.status?error.message:'暂未确认撤单结果，请查看挂单列表。';
        }finally{
          cancelling.delete(id);
          button.disabled=false;
          if(snapshot?.account)renderPending(snapshot.account);
          renderTrade();
          if(!cancelling.size)refreshAfterTrade();
        }
      });
    });
    setInterval(()=>{
      if(!document.hidden&&!board.hidden&&!submitting&&!cancelling.size&&
        (snapshot?.account?.pendingOrders?.length||foreign(quote?.code)))void refresh();
    },15000);

    function selectSide(side){
      sideInput.value=side;
      const holding=ownHolding();
      const price=side==='buy'?quote.bestAsk:quote.bestBid;
      const digits=quote.precision??2;
      const minimum=side==='sell'?Math.min(quote.board.minimum,holding?.available??0):quote.board.minimum;
      const draft=orderDrafts.get(quote.code)?.[side];
      limitInput.value=draft?.limit??((price??quote.price)/10**digits).toFixed(digits);
      quantityInput.value=draft?.quantity??(minimum||'');
      durationInput.value=draft?.duration??'day';
      renderTrade();
    }

    function saveOrderDraft(){
      if(!quote)return;
      const drafts=orderDrafts.get(quote.code)??{};
      drafts[sideInput.value]={limit:limitInput.value,quantity:quantityInput.value,duration:durationInput.value};
      orderDrafts.set(quote.code,drafts);
      renderOrderAmount();
    }

    function showQuote(data,side){
      // A closing-only position can leave the Buy choice disabled.
      sideInput.options[0].disabled=!!data.reduceOnly;
      quote=data;
      $('simSearchResults').hidden=true;
      $('simOrderState').textContent='';
      searchInput.value=quote.code.slice(2);
      selectSide(data.reduceOnly?'sell':side);
      chartData={};
      if(chartFactors?.code!==quote.code)chartFactors=null;
      if(chartHistory.code!==quote.code){
        chartHistory={code:quote.code,bars:[],ended:false};
        klineCache=null;
      }
      chartFills=[];
      fillReadFailed=false;
      void loadPriceChart();
      void loadChartFills(quote.code);
      if(!navigator.connection?.saveData)setTimeout(()=>{
        if(quote?.code===data.code&&!board.hidden&&!document.hidden){
          void requestChart(data.code,chartKind()==='tape'?'bars':'tape',{priority:'low'}).catch(()=>{});
          if(!foreign(data.code)&&chartKind()==='tape'&&adjustment.value!=='raw')void requestChart(data.code,'factors',{priority:'low'}).catch(()=>{});
        }
      },250);
    }

    async function loadQuote(code,sequence,side,signal,closing=false){
      code=stockCode(code);
      selectedCode=code;
      updateFavoriteSelection();
      const cached=quoteCache.get(code);
      const showCached=cached&&!cached.data.reduceOnly&&Date.now()-cached.at<12000;
      if(showCached){
        showQuote(cached.data,side);
        $('simSearchStatus').textContent='正在更新报价…';
      }
      if(!foreign(code))void requestChart(code,chartKind(),{priority:'low'}).catch(()=>{});
      if(!foreign(code)&&usesAdjustment())void requestChart(code,'factors',{priority:'low'}).catch(()=>{});
      const data=await request('/quote?'+new URLSearchParams({code,...(closing?{closing:'1'}:{})}),undefined,'high',signal);
      if(sequence!==searchSequence)return;
      if(foreign(code))shareTypes.set(code,!data.reduceOnly);
      quoteCache.delete(code);
      quoteCache.set(code,{data,at:Date.now()});
      if(quoteCache.size>20)quoteCache.delete(quoteCache.keys().next().value);
      $('simSearchStatus').textContent='';
      if(showCached){
        quote=data;
        renderTrade();
      }else{
        showQuote(data,side);
      }
      return true;
    }

    const search=async (term,pick='buy',closing=false)=>{
      if(submitting)return;
      const sequence=++searchSequence;
      searchController?.abort();
      searchController=new AbortController();
      const {signal}=searchController;
      favoriteStatus.textContent='';
      selectedCode=stockCode(term);
      quote=null;
      renderTrade();
      $('simSearchResults').hidden=true;
      $('simSearchStatus').textContent='正在查行情…';
      try{
        if(selectedCode){
          try{return await loadQuote(selectedCode,sequence,pick,signal,closing);}
          catch(error){
            if(sequence!==searchSequence||error.status!==404||!isUS(selectedCode)||isUS(term))throw error;
            // Short pinyin names may look like a US ticker.
          }
        }
        const {matches}=await request('/api/finance/watch-search?'+new URLSearchParams({kind:'sim',q:term}),undefined,'high',signal);
        if(sequence!==searchSequence)return;
        const stocks=matches.filter(match=>isStock.test(match.code)||isUS(match.code));
        if(stocks.length===1)return await loadQuote(stocks[0].code,sequence,pick,signal);
        const choices=$('simSearchResults');
        choices.innerHTML=stocks.map(stock=>`<li><button type="button" data-sim-stock="${esc(stock.code)}">${esc(stock.name)} · ${isUS(stock.code)?'美股 ':isHK(stock.code)?'港股 ':''}${esc(stock.code.slice(2))}</button></li>`).join('');
        choices.hidden=!stocks.length;
        $('simSearchStatus').textContent=stocks.length?'请选择证券':'未找到正股或境内场内 ETF';
      }catch(error){
        if(sequence===searchSequence)$('simSearchStatus').textContent=error.message;
      }
    };

    $('simSearchForm').addEventListener('submit',event=>{event.preventDefault();void search(searchInput.value.trim());});
    searchInput.addEventListener('input',()=>{
      ++searchSequence;
      searchController?.abort();
      selectedCode='';
      quote=null;
      $('simSearchResults').hidden=true;
      $('simSearchStatus').textContent='';
      renderTrade();
    });
    $('simSearchResults').addEventListener('click',event=>{
      const button=event.target.closest('[data-sim-stock]');
      if(button)void search(button.dataset.simStock);
    });
    favoriteList.addEventListener('click',event=>{
      const button=event.target.closest('[data-sim-favorite]');
      if(!button||submitting)return;
      void search(button.dataset.simFavorite);
      (orderForm.hidden?$('simOrderTitle'):orderForm).scrollIntoView({block:'nearest'});
    });
    favoriteToggle.addEventListener('click',()=>{
      if(!quote||quote.reduceOnly||submitting)return;
      const {code,name}=quote;
      const watch=getWatch();
      const removing=watch.some(item=>favoriteFor(item,code));
      if(!removing&&watch.length>=20){
        favoriteStatus.textContent='自选已满 20 个，请先移出不需要的品种。';
        return;
      }
      const next=removing?watch.filter(item=>!favoriteFor(item,code)):[...watch,{kind:'stock',code,name}];
      favoriteStatus.textContent=updateWatch(next)
        ?(removing?'已移出自选 · ':'已加入自选 · ')+name
        :'当前浏览器无法保存自选，关闭后可能丢失。';
    });
    holdingRows.addEventListener('click',event=>{
      const button=event.target.closest('[data-sim-stock]');
      if(!button)return;
      const code=button.dataset.simStock;
      void search(code,snapshot?.account?.positions.find(row=>row.code===code)?.available?'sell':'buy',true);
      $('simOrderTitle').scrollIntoView({block:'nearest'});
    });
    sideInput.addEventListener('change',()=>{if(quote)selectSide(sideInput.value);});
    orderForm.addEventListener('click',event=>{
      const button=event.target.closest('[data-price], [data-portion]');
      if(!quote||!button||button.disabled||submitting)return;
      if(button.dataset.price){
        const digits=quote.precision??2;
        const value=priceShortcut(button.dataset.price);
        if(value)limitInput.value=(value/10**digits).toFixed(digits);
      }else{
        quantityInput.value=sizeForPortion(Number(button.dataset.portion));
      }
      saveOrderDraft();
    });
    limitInput.addEventListener('input',saveOrderDraft);
    quantityInput.addEventListener('input',saveOrderDraft);
    durationInput.addEventListener('change',()=>{
      saveOrderDraft();
      renderTrade();
    });
    summary?.addEventListener('click',event=>{
      const button=event.target.closest('[data-sim-jump]');
      if(!button)return;
      const heading=$(button.dataset.simJump);
      heading.focus({preventScroll:true});
      heading.scrollIntoView({block:'start'});
    });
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
      if(submitting||cancelling.size||!quote||tradingSession()!=='open'||quote.unavailable&&!canQueueNight())return;
      const details={season:snapshot.season.start,code:quote.code,side:sideInput.value,quantity:quantityInput.valueAsNumber,
        limit:limitInput.value,timeInForce:durationInput.value,...(isUS(quote.code)?{usPhase:snapshot.usPhase}:{})};
      const serialized=JSON.stringify(details);
      const id=retryOrder?.serialized===serialized?retryOrder.id:crypto.randomUUID();
      const submitButton=$('simOrderSubmit');
      const originalLabel=submitButton.textContent;
      submitting=true;
      submitButton.textContent='提交中…';
      renderTrade();
      $('simOrderState').textContent='正在提交模拟委托…';
      try{
        const result=await request('/orders',{...details,id},'high');
        const {order}=result;
        retryOrder=null;
        applyOrderAccount(result);
        $('simOrderState').textContent=resultName(order)+(order.filled?` · 成交 ${integer.format(order.filled)} ${unitOf(order.code)}，均价 ${fillAverage(order)}，金额 ${yuan(order.amount)}`:'');
        refreshAfterTrade();
      }catch(error){
        if(error.status>=400&&error.status<500){
          retryOrder=null;
          $('simOrderState').textContent=error.message;
        }else{
          retryOrder={serialized,id};
          $('simOrderState').textContent='委托结果待确认。可查看委托记录，或保留原参数重试。';
          void refresh();
        }
      }finally{submitting=false;submitButton.textContent=originalLabel;renderTrade();}
    });
    return {refresh,renderWatch};
  }

  function mountSimBoard(mountId,route,idPrefix,title,getWatch,updateWatch){
    const mount=document.getElementById(mountId);
    if(!mount)return null;
    const board=document.getElementById('simBoardTemplate').content.firstElementChild.cloneNode(true);
    board.id=route;
    board.dataset.boardPane=route;
    board.querySelector('h2').textContent=title;
    if(idPrefix){
      board.querySelector('#simTradingSummary').remove();
      for(const element of board.querySelectorAll('[id]'))element.id=idPrefix+element.id;
      for(const attr of ['for','aria-labelledby','aria-describedby']){
        for(const element of [board,...board.querySelectorAll('['+attr+']')]){
          if(element.hasAttribute(attr))element.setAttribute(attr,element.getAttribute(attr).split(' ').map(id=>idPrefix+id).join(' '));
        }
      }
      board.querySelector('#'+idPrefix+'simRankTitle').textContent='本赛季综合排行榜';
      board.querySelector('#'+idPrefix+'simArchivePersonal h3').textContent='我在模拟盘的最近 50 笔委托';
      const rule=document.createElement('li');
      rule.textContent='同一账号每季只计一次。报名当季模拟大赛后，综合榜采用大赛账户的资产和收益率，大赛首次成交后上榜。';
      board.querySelector('.sim-rules').prepend(rule);
    }else{
      board.querySelector('#simOwnRank').remove();
      board.querySelector('#simPriceChart').before(board.querySelector('#simOrderForm'),board.querySelector('#simOrderState'));
    }
    mount.replaceWith(board);
    return createFinanceSim(board,idPrefix,getWatch,updateWatch);
  }

  const FedRateMarket=(()=>{
    const endpoint='https://gamma-api.polymarket.com/events?tag_id=100478&closed=false&order=endDate&ascending=true&limit=30';
    const easternDate=new Intl.DateTimeFormat('en-CA',{
      timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'
    });
    const easternTime=new Intl.DateTimeFormat('en-GB',{
      timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
    });
    const brackets=[
      ['50+ bps increase','加息 50 基点或更多'],
      ['25 bps increase','加息 25 基点'],
      ['no change','维持利率'],
      ['25 bps decrease','降息 25 基点'],
      ['50+ bps decrease','降息 50 基点或更多']
    ];
    // Closing-date convention: a meeting's single decision is labeled in New York time.
    function isUpcoming(date,now){
      const today=easternDate.format(now);
      return today<date||(today===date&&easternTime.format(now)<'14:00');
    }
    function parseArray(value){
      if(Array.isArray(value))return value;
      try{return JSON.parse(value);}catch(_){return null;}
    }
    function readMarket(market,label){
      const outcomes=parseArray(market.outcomes),prices=parseArray(market.outcomePrices);
      if(!Array.isArray(outcomes)||!Array.isArray(prices)||outcomes.length!==2||prices.length!==2)return null;
      const normalized=outcomes.map(value=>String(value).toLowerCase());
      if(!normalized.includes('yes')||!normalized.includes('no'))return null;
      const price=prices[normalized.indexOf('yes')];
      if(typeof price!=='number'&&(typeof price!=='string'||!price.trim()))return null;
      const probability=Number(price);
      return Number.isFinite(probability)&&probability>=0&&probability<=1?{label,probability}:null;
    }
    function parseEvents(events,now){
      if(!Array.isArray(events))return null;
      const upcoming=events.flatMap(event=>{
        if(event?.seriesSlug!=='fomc'||event.active!==true||event.closed!==false||!/^fed-decision-in-[a-z][a-z0-9-]+$/.test(event.slug))return [];
        const end=Date.parse(event.endDate);
        if(!Number.isFinite(end))return [];
        const meetingDate=easternDate.format(end);
        return isUpcoming(meetingDate,now)?[{event,meetingDate}]:[];
      }).sort((a,b)=>a.meetingDate.localeCompare(b.meetingDate));
      const next=upcoming[0];
      if(!next||!Array.isArray(next.event.markets))return null;
      const markets=new Map(next.event.markets.filter(market=>market?.active===true&&market.closed===false)
        .map(market=>[String(market.groupItemTitle).toLowerCase().trim(),market]));
      const outcomes=brackets.map(([key,label])=>markets.has(key)?readMarket(markets.get(key),label):null);
      if(outcomes.some(outcome=>outcome===null))return null;
      return {slug:next.event.slug,meetingDate:next.meetingDate,observedAt:now,outcomes};
    }

    const snapshot={
      slug:'fed-decision-in-december-20260729232808632',
      meetingDate:'2026-12-09',
      observedAt:Date.parse('2026-11-24T02:29:26Z'),
      outcomes:[.0355,.935,.032,.0025,.0015].map((probability,index)=>({label:brackets[index][1],probability}))
    };
    return {endpoint,isUpcoming,parseEvents,snapshot};
  })();

  const $=id=>document.getElementById(id),key='yaoban_finance_watch_v1',paperKey='astra_sim_paper_watch_v1';
  const visible=id=>{const node=$(id);return Boolean(node&&!node.closest('[hidden]'));};
  const hasResearch=Boolean($('research')),hasNasdaqQuota=Boolean($('nasdaq-quota')),hasCompetitionStudy=Boolean($('competition'));
  let kind='stock',watch=[],quotes=new Map();
  let rawComparisonData=null,historyScope='extended',comparisonData=null,chartRange='3m',chartComparison='period100',chartNavType='cumulative',chartSeries='all',chartView=null;
  let overseasComparison=null,overseasComparisonError='';
  let portfolioRange='all',portfolioRebalance='monthly',portfolioSeries=new Set(['008163','519981','portfolio']),portfolioResults=null,portfolioView=null;
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=(n,d=2)=>n===null||n===undefined?'—':Number(n).toFixed(d);
  const sign=n=>n>0?'+':'';
  const tone=n=>n>0?'up':n<0?'down':'neutral';
  const panelEndpoints=new Map([
    ['overview','/api/finance/index-futures'],
    ['a-share','/api/finance/indices'],
    ['us-market','/api/finance/us-dashboard?part=market'],
    ['funds','/api/finance/daily-nav?view=quick'],
    ['fund-nav','/api/finance/daily-nav?view=quick'],
  ]);
  const publicPanelRequests=new Map(),lastPublicRead=new Map();
  const publicPanelUrls=new Set(panelEndpoints.values());
  let intentRequest=null;

  function get(url,timeoutMs=30000){
    if(intentRequest?.url===url&&intentRequest.until>Date.now()){
      const task=intentRequest.task;
      intentRequest=null;
      return task;
    }
    if(!publicPanelUrls.has(url))return readJson(url,timeoutMs);
    const pending=publicPanelRequests.get(url);
    if(pending)return pending;
    const task=readJson(url,timeoutMs).then(data=>{
      lastPublicRead.set(url,Date.now());
      return data;
    }).finally(()=>publicPanelRequests.delete(url));
    publicPanelRequests.set(url,task);
    return task;
  }

  async function readJson(url, timeoutMs = 30000){
    const prefetched=url==='/api/finance/index-futures'?window.overviewQuoteRequest:null;
    if(prefetched)delete window.overviewQuoteRequest;
    try{
      const r=await (prefetched??fetch(url,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(timeoutMs)}));
      if(r.error)throw r.error;
      const data=await r.json();
      if(!r.ok)throw new Error(data.error||'查询失败');
      return data;
    }catch(error){
      throw new Error(error.name==='TimeoutError'?'查询超时，请稍后刷新':error.message||'暂时无法连接，请稍后重试');
    }
  }
  const snapshotDateTime=new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
  });
  const marketSnapshots=new Map(),paintedMarketUrls=new WeakMap();
  // Only shared market data is stored here. Account and trading loaders use their own routes.
  async function showMarketSnapshot(url,status,coverage,render,isCurrent=()=>true){
    const key='astra-market-snapshot-v1:'+url;
    let previous=marketSnapshots.get(url);
    const statusNodes=[status].flat();
    const ready=previous&&paintedMarketUrls.get(statusNodes[0])===url;
    if(!previous){
      try{
        const saved=JSON.parse(localStorage.getItem(key));
        if(Number.isFinite(saved?.savedAt)&&coverage(saved.data)>0)previous=saved;
      }catch(_){ /* A missing or unreadable snapshot never blocks the request. */ }
    }
    function showPrevious(){
      const message='上次数据 · 保存于 '+snapshotDateTime.format(previous.savedAt)+'（北京时间）';
      for(const node of statusNodes)node.textContent=message;
    }
    if(previous&&!ready&&isCurrent()){
      try{
        render(previous.data);
        marketSnapshots.set(url,previous);
        paintedMarketUrls.set(statusNodes[0],url);
        showPrevious();
      }
      catch(_){previous=null;}
    }
    try{
      const data=await get(url);
      if(!isCurrent())return false;
      const available=coverage(data);
      if(previous&&available<coverage(previous.data)){
        showPrevious();
        return false;
      }
      const complete=render(data);
      paintedMarketUrls.set(statusNodes[0],url);
      if(available>0){
        const saved={savedAt:Date.now(),data};
        marketSnapshots.set(url,saved);
        const persist=()=>{
          if(marketSnapshots.get(url)!==saved)return;
          try{
            const entry=JSON.stringify(saved);
            if(entry.length<=250_000)localStorage.setItem(key,entry);
          }catch(_){ /* The latest data can still be rendered when storage is unavailable. */ }
        };
        if(typeof requestIdleCallback==='function')requestIdleCallback(persist,{timeout:1500});
        else setTimeout(persist,100);
      }
      return complete;
    }catch(error){
      if(!isCurrent())return false;
      if(!previous)throw error;
      showPrevious();
      return false;
    }
  }
  function availableQuotes(data){
    return Array.isArray(data?.quotes)?data.quotes.filter(quote=>!quote?.error&&Number.isFinite(quote?.price)).length:0;
  }
  function readWatch(storageKey=key){
    try{
      const saved=JSON.parse(localStorage.getItem(storageKey)||'[]');
      if(Array.isArray(saved))return saved.filter(v=>v&&['stock','fund'].includes(v.kind)&&/^(?:(?:sh|sz|bj)\d{6}|hk\d{5}|us[A-Z]{1,5}(?:\.[A-Z])?|\d{6})$/.test(v.code)).slice(0,20);
    }catch(_){}
    return [];
  }
  watch=readWatch();
  let paperWatch=readWatch(paperKey);
  const hasCompetition=Boolean($('simCompetitionMount'));
  let paperSim,competitionSim;
  function updateWatchList(items){
    watch=items;
    draw();
    competitionSim?.renderWatch();
    try{localStorage.setItem(key,JSON.stringify(watch));return true}catch(_){return false}
  }
  function updatePaperWatch(items){
    paperWatch=items;
    paperSim?.renderWatch();
    try{localStorage.setItem(paperKey,JSON.stringify(paperWatch));return true}catch(_){return false}
  }
  function draw(){const rows=watch.filter(v=>v.kind===kind);$('watchCount').textContent=watch.length+' / 20';if(!rows.length){$('watchlist').innerHTML='<div class="empty">还没有自选。搜索名称或代码，加入你关注的'+(kind==='fund'?'基金':'股票或场内基金')+'。</div>';return}
    $('watchlist').innerHTML='<table class="quotes-table"><thead><tr><th>名称 / 代码</th><th>'+(kind==='fund'?'单位净值':'最新价')+'</th><th>'+(kind==='fund'?'日净值涨跌':'涨跌幅')+'</th><th>数据时间</th><th></th></tr></thead><tbody>'+rows.map(item=>{
      const data=quotes.get(item.kind+':'+item.code),error=data?.error;
      return `<tr><td>${data?.sourceUrl?`<a class="quote-name" href="${esc(data.sourceUrl)}" target="_blank" rel="noopener">${esc(data.name||item.name||item.code)}</a>`:`<span class="quote-name">${esc(item.name||item.code)}</span>`}<span class="code">${esc(item.code)}</span></td>${error?`<td colspan="3" class="quote-error">${esc(error)}</td>`:`<td data-label="${kind==='fund'?'单位净值':'最新价'}"><strong class="${tone(data?.percent)}">${data?fmt(kind==='fund'?data.nav:data.price,kind==='fund'?4:2):'…'}</strong></td><td data-label="${kind==='fund'?'日净值涨跌':'涨跌幅'}" class="${tone(data?.percent)}">${data&&data.percent!==null?sign(data.percent)+fmt(data.percent)+'%':'—'}</td><td data-label="数据时间" class="time">${esc(data?.date||data?.time||'正在查询…')}</td>`}<td><button type="button" class="remove" data-remove="${esc(item.code)}" data-type="${item.kind}">移除</button></td></tr>`}).join('')+'</tbody></table>';
  }
  async function loadWatch(){
    const list=watch.slice(), stocks=list.filter(item=>item.kind==='stock');
    const groups=[];
    if(stocks.length)groups.push({items:stocks,fetchQuotes:async()=>{
      const data=await get('/api/finance/quotes?codes='+stocks.map(item=>encodeURIComponent(item.code)).join(','));
      return data.quotes;
    }});
    const funds=list.filter(item=>item.kind==='fund');
    if(funds.length)groups.push({items:funds,fetchQuotes:async()=>{
      const data=await get('/api/finance/watch-funds?'+new URLSearchParams({codes:funds.map(item=>item.code).join(',')}));
      return data.funds;
    }});
    const outcomes=await Promise.all(groups.map(async ({items,fetchQuotes})=>{
      const returned=await fetchQuotes().catch(()=>null);
      let ok=true;
      for(const item of items){
        const quote=returned?.find(value=>value?.code===item.code),id=item.kind+':'+item.code;
        if(quote&&!quote.error)quotes.set(id,quote);
        else {
          ok=false;
          if(!quotes.has(id))quotes.set(id,{error:'行情暂不可用'});
        }
      }
      return ok;
    }));
    if(visible('watch'))draw();
    return outcomes.every(Boolean);
  }
  function shownModel(model,code){
    if(code==='all')return model;
    const series=model.series.filter(s=>code instanceof Set?code.has(s.code):s.code===code);
    if(!series.length)throw new Error('请选择有效的曲线');
    const values=series.flatMap(s=>s.points.map(p=>p.value)),low=Math.min(...values),high=Math.max(...values),pad=Math.max((high-low)*.12,Math.abs(high)*.008,.001);
    const start=Math.min(...series.map(s=>s.points[0].t)),end=Math.max(...series.map(s=>s.points.at(-1).t),start+86400000);
    return {...model,series,start,end,low:low-pad,high:high+pad,title:series.length===1?series[0].name+' · '+model.label+'走势图':model.title};
  }
  const overseasChart=()=>$('fundChartPair').value==='overseas';
  const chartNames={
    '008163':'南方红利低波联接 A','519981':'长信标普 100',
    '001668':'汇添富全球移动互联 A','016701':'银华海外数字经济量化选股 A'
  };
  function readout(points){$('chartReadout').innerHTML=(chartView?.model.series||[]).map((s,i)=>{const p=points[i];return `<div><span class="chart-dot" style="background:${s.color}"></span><b>${esc(chartNames[s.code]||s.name)}</b>${p?`<span>${esc(p.date)} · ${p.source==='index'?'指数回溯（折算）':chartNavType==='unit'?'单位净值':'累计净值'} ${fmt(p.rawValue,4)}${chartComparison==='period100'?' · 指数 '+fmt(p.value,2):''}</span>`:'<span>该日期尚无净值</span>'}</div>`}).join('');}

  function drawComparison(){
    if(!visible('fundChart'))return;
    const overseas=overseasChart(),funds=overseas?overseasComparison:comparisonData,box=$('fundChart');
    const error=overseas?overseasComparisonError:comparisonCurrent===false?'基金历史净值暂不可用':'';
    if(!funds){
      chartView=null;
      $('compareStatus').textContent=error||'正在读取净值…';
      for(const id of ['compareCards','chartReadout','chartNote'])$(id).textContent='';
      box.innerHTML='<div class="empty">'+esc(error||'正在加载两只基金的历史净值…')+'</div>';
      return;
    }
    try{
      const prepared=FundChart.prepare(funds,{range:chartRange,comparison:chartComparison,navType:chartNavType,commonDates:overseas});
      const model=shownModel(prepared,chartSeries);
      drawCompareCards(funds,overseas?prepared:null);
      const last=prepared.series[0].points.at(-1).date;
      $('compareStatus').textContent=overseas?'共同净值截至 '+last+(error?' · '+error:''):model.label+' · 已公布净值';
      chartView=FundChart.svg(model,box.clientWidth,box.clientWidth<600?300:350);chartView.model=model;box.innerHTML=chartView.html;
      readout(chartView.coords.map(s=>s.points.at(-1)));
      const basisNote=chartNavType==='cumulative'?'累计净值包含历次现金分红，不按分红再投资计算。':'单位净值未调整分红和拆分。';
      const start=new Date(prepared.start).toISOString().slice(0,10);
      const display=chartComparison==='period100'?`所选周期从共同净值日 ${model.baseDate} 起，按${model.label}相对变化换算为 100。`:
        overseas?`显示 ${start} 起的共同净值日，纵轴为原始${model.label}。`:
        `完整历史从 ${start} 开始，各基金从自身首个可用净值日出现，纵轴为原始${model.label}。`;
      const scope=!overseas&&historyScope==='extended'?' 紫色线段：南方基金成立前的指数模拟段，按年管理费 0.5% 估算并在成立日衔接。':'';
      $('chartNote').textContent=display+basisNote+scope;
    }catch(error){
      chartView=null;
      drawCompareCards(funds,null);
      $('compareStatus').textContent=error.message;
      box.innerHTML='<div class="empty">'+esc(error.message)+'</div>';
      $('chartReadout').textContent='';$('chartNote').textContent='';
    }
  }
  function drawCompareCards(funds,prepared){
    const unit=chartNavType==='unit',label=unit?'单位净值':'累计净值';
    $('compareCards').innerHTML=funds.map((f,i)=>{
      const value=unit?f.nav:f.cumulativeNav,percent=unit?f.percent:f.cumulativePercent,date=unit?f.date:f.cumulativeDate;
      const points=prepared?.series[i].points;
      const change=points?points.at(-1).rawValue/points[0].rawValue-1:null;
      const period=points?`<p>共同区间变化 <b class="${tone(change)}">${pct(change)}</b></p>`:'';
      return `<article class="compare-card"><div class="compare-name"><span class="chart-dot" style="background:${i===0?'#1d8065':'#c77c39'}"></span><a href="${esc(f.sourceUrl)}" target="_blank" rel="noopener">${esc(f.name)}</a></div><div class="compare-code">${esc(f.code)}${f.code==='008163'?'':' · 人民币份额'}</div><div class="compare-value-label">${label}</div><div class="compare-numbers"><strong>${fmt(value,4)}</strong><span class="${tone(percent)}">${Number.isFinite(percent)?sign(percent)+fmt(percent)+'%':'—'} <small>${label}日变化</small></span></div><p>净值日 ${esc(date||'暂无')}</p>${period}</article>`;
    }).join('');
  }
  function syncChartControls(){
    for(const button of document.querySelectorAll('[data-range]')){button.disabled=chartComparison==='history';button.setAttribute('aria-pressed',String(button.dataset.range===(chartComparison==='history'?'all':chartRange)));}
  }
  const pct=value=>Number.isFinite(value)?sign(value)+fmt(value*100)+'%':'—';
  function portfolioReadout(points){
    const series=portfolioView?.model.series||[];
    $('portfolioReadout').innerHTML=series.map((s,i)=>`<div><span class="chart-dot" style="background:${s.color}"></span><b>${esc(s.name)}</b><span>${points[i]?esc(points[i].date)+' · 指数 '+fmt(points[i].value):'暂无数据'}</span></div>`).join('');
  }
  function drawPortfolio(){
    if(!comparisonData||!visible('portfolioChart'))return;
    try{
      if(!portfolioResults)portfolioResults=Object.fromEntries(Object.keys(PortfolioBacktest.frequencies).map(rebalance=>[rebalance,PortfolioBacktest.simulate(comparisonData,{range:portfolioRange,rebalance})]));
      const result=portfolioResults[portfolioRebalance],box=$('portfolioChart');
      $('portfolioStatus').textContent=result.start+' — '+result.end;
      const comparisons=[{name:'南方红利低波联接 A',color:'#1d8065',points:result.benchmarks[0]},{name:'长信标普 100',color:'#c77c39',points:result.benchmarks[1]},{name:'50/50 组合 · '+result.label,color:'#486fc0',points:result.points}];
      $('drawdownCompare').innerHTML=comparisons.map(series=>{
        let peak=0, drawdown=0;
        for(const point of series.points){
          peak=Math.max(peak,point.value);
          drawdown=Math.min(drawdown,point.value/peak-1);
        }
        const duration=PortfolioBacktest.drawdownDuration(series.points);
        return `<article class="drawdown-card">
          <span><i class="chart-dot" style="background:${series.color}"></i>${esc(series.name)}</span>
          <strong class="down">${pct(drawdown)}</strong>
          <small>最长回撤 ${durationText(duration)}</small>
        </article>`;
      }).join('');
      $('portfolioMetrics').innerHTML=[['组合区间收益',pct(result.totalReturn),tone(result.totalReturn)],['组合历史年化',pct(result.annualized),tone(result.annualized)],['组合最大回撤',pct(result.maxDrawdown),'down'],['夏普比率',fmt(result.sharpe),'neutral'],['再平衡次数',result.rebalanceCount+' 次','neutral']].map(([label,value,color])=>`<div class="portfolio-metric"><span>${label}</span><strong class="${color}">${value}</strong></div>`).join('');
      const model=shownModel(PortfolioBacktest.model(result,comparisonData),portfolioSeries);
      portfolioView=FundChart.svg(model,box.clientWidth,box.clientWidth<600?300:350,{prefix:'portfolio'});portfolioView.model=model;box.innerHTML=portfolioView.html;
      portfolioReadout(portfolioView.coords.map(s=>s.points.at(-1)));
      $('portfolioWeights').innerHTML=`<span>期末仓位</span><b><i class="chart-dot" style="background:#1d8065"></i>南方红利低波 ${fmt(result.finalWeights[0]*100)}%</b><b><i class="chart-dot" style="background:#c77c39"></i>长信标普 100 ${fmt(result.finalWeights[1]*100)}%</b>`;
      $('portfolioTable').innerHTML='<table class="portfolio-table"><thead><tr><th>再平衡方式</th><th>区间收益</th><th>历史年化</th><th>最大回撤</th><th>最长回撤时间</th><th>夏普比率</th><th>次数</th></tr></thead><tbody>'+Object.values(portfolioResults).map(r=>`<tr class="${r.rebalance===portfolioRebalance?'selected':''}"><td><button type="button" data-rebalance="${r.rebalance}" aria-pressed="${r.rebalance===portfolioRebalance}">${r.label}</button></td><td class="${tone(r.totalReturn)}">${pct(r.totalReturn)}</td><td class="${tone(r.annualized)}">${pct(r.annualized)}</td><td class="down">${pct(r.maxDrawdown)}</td><td>${durationText(PortfolioBacktest.drawdownDuration(r.points))}</td><td>${fmt(r.sharpe)}</td><td>${r.rebalanceCount}</td></tr>`).join('')+'</tbody></table>';
    }catch(error){portfolioView=null;$('portfolioStatus').textContent=error.message;$('portfolioChart').innerHTML='<div class="empty">'+esc(error.message)+'</div>';for(const id of ['portfolioMetrics','portfolioReadout','portfolioWeights','portfolioTable','drawdownCompare'])$(id).textContent='';}
  }
  $('portfolioRebalance')?.addEventListener('change',()=>{portfolioRebalance=$('portfolioRebalance').value;drawPortfolio()});
  document.querySelectorAll('[name=portfolioSeries]').forEach(input=>input.addEventListener('change',()=>{const selected=[...document.querySelectorAll('[name=portfolioSeries]:checked')];if(!selected.length){input.checked=true;return}portfolioSeries=new Set(selected.map(item=>item.value));drawPortfolio()}));
  $('portfolioRange')?.addEventListener('change',()=>{portfolioRange=$('portfolioRange').value;portfolioResults=null;drawPortfolio()});
  $('portfolioTable')?.addEventListener('click',event=>{const button=event.target.closest('[data-rebalance]');if(!button)return;portfolioRebalance=button.dataset.rebalance;$('portfolioRebalance').value=portfolioRebalance;drawPortfolio()});
  $('portfolioChart')?.addEventListener('pointermove',event=>{
    if(!portfolioView)return;const {coords,model,L,R,T,w,h,B}=portfolioView,rect=$('portfolioChart').getBoundingClientRect();
    const px=Math.max(L,Math.min(w-R,(event.clientX-rect.left)/rect.width*w)),t=model.start+(px-L)/(w-L-R)*(model.end-model.start),date=new Date(t).toISOString().slice(0,10);
    const points=coords.map(s=>FundChart.pointAt(s,date));portfolioReadout(points);
    $('portfolioCursor').setAttribute('visibility','visible');for(const [key,value] of Object.entries({x1:px,x2:px,y1:T,y2:h-B}))$('portfolioLine').setAttribute(key,String(value));
    for(let i=0;i<points.length;i++){const dot=$('portfolioDot'+i),p=points[i];dot.setAttribute('visibility',p?'visible':'hidden');if(p){dot.setAttribute('cx',String(p.x));dot.setAttribute('cy',String(p.y));dot.setAttribute('fill',p.source==='index'?(coords[i].code==='portfolio'?'#8296cc':'#9468b7'):coords[i].color);}}
  });
  if(hasResearch&&typeof ResizeObserver!=='undefined')new ResizeObserver(()=>{if(comparisonData)drawPortfolio()}).observe($('portfolioChart'));
  function applyHistoryScope(){
    $('historyScope').value=overseasChart()?'actual':historyScope;
    if(hasResearch){
      $('portfolioScope').value=historyScope;
      $('scopeNote').textContent=historyScope==='actual'?'当前仅使用两只基金的实际净值，组合从共同可用日期开始。':'当前包含南方指数回溯，组合从两者共同可用日期开始。';
    }
    if(!rawComparisonData)return;
    comparisonData=rawComparisonData.slice();if(historyScope==='extended')comparisonData[0]=PortfolioBacktest.extendSouthern(comparisonData[0]);
    portfolioResults=null;drawComparison();drawPortfolio();drawPair();scheduleOptimization();
  }
  for(const id of ['historyScope','portfolioScope'])$(id)?.addEventListener('change',()=>{historyScope=$(id).value;applyHistoryScope()});
  let nasdaqFund=null;
  const navNames={'008163':'南方红利低波','519981':'长信标普 100','160213':'国泰纳斯达克 100'};
  const spreadPeriods={21:'近 1 个月',63:'近 3 个月',126:'近 6 个月'};
  const spreadPeers={
    '519981':{label:'长信标普 100 等权人民币',short:'长信'},
    '160213':{label:'国泰纳斯达克 100 指数',short:'国泰'}
  };
  const spreadColors={spread:'#245d84',simulation:'#9487ae',upper:'#a15b27',lower:'#267562'};
  let spreadPeriod=21,spreadView=null,spreadIndex=0,spreadStrategyMode='switch';
  const spreadAnalyses=new Map();
  const spreadValue=value=>sign(value)+fmt(value)+' 个百分点';

  function selectedSpread(){
    const code=$('fundSpreadPeer').value;
    const south=rawComparisonData?.[0],peer=code==='519981'?rawComparisonData?.[1]:nasdaqFund;
    if(!south||!peer)return null;
    const previous=spreadAnalyses.get(code);
    if(previous)return previous;
    const funds=[south,peer];
    const analysis={code,funds,results:PortfolioBacktest.analyzeFundSpread(funds,code),backtest:null};
    spreadAnalyses.set(code,analysis);
    return analysis;
  }

  function showSpreadPoint(index,showCursor){
    spreadIndex=index;
    const {coords,T,B,h}=spreadView;
    const point=coords[0].points[index];
    const levels=point.lower===null?'观察线待积累样本':
      '下线 '+fmt(point.lower)+' · 上线 '+fmt(point.upper)+' 个百分点';
    $('fundSpreadReadout').textContent=point.date+' · 差值 '+spreadValue(point.value)+
      ' · 南方 '+pct(point.south/100)+' · '+spreadPeers[$('fundSpreadPeer').value].short+' '+pct(point.long/100)+' · '+levels+
      (point.source==='index'?' · 含指数回溯':'')+' · 周期起点 '+point.baseDate;
    $('fundSpreadCursor').setAttribute('visibility',showCursor?'visible':'hidden');
    for(const [name,value] of Object.entries({x1:point.x,x2:point.x,y1:T,y2:h-B})){
      $('fundSpreadLine').setAttribute(name,value);
    }
    for(const [seriesIndex,series] of coords.entries()){
      const position=series.points[index],dot=$('fundSpreadDot'+seriesIndex);
      dot.setAttribute('visibility',showCursor&&position.y!==null?'visible':'hidden');
      if(position.y!==null){
        dot.setAttribute('cx',position.x);
        dot.setAttribute('cy',position.y);
        dot.setAttribute('fill',position.source==='index'?series.simulatedColor:series.color);
      }
    }
  }

  function drawSpreadStrategy(analysis=selectedSpread()){
    if(!analysis?.results.length)return;
    const chart=$('fundSpreadStrategyChart');
    const peer=spreadPeers[analysis.code];
    try{
      const spreadBacktest=analysis.backtest??=PortfolioBacktest.backtestFundSpread(analysis.funds,analysis.results,analysis.code);
      const {baseline,start,end,simulationEnd}=spreadBacktest;
      const switchAll=spreadStrategyMode==='switch';
      const strategies=switchAll?spreadBacktest.switchStrategies:spreadBacktest.strategies;
      const modeLabel=switchAll?'全仓切换':'越线加配';
      const selected=strategies.find(row=>row.period===spreadPeriod);
      const excess=100*(selected.annualized-baseline.annualized);
      const holdings='南方 '+fmt(100*selected.target,0)+'% · '+peer.short+' '+fmt(100*(1-selected.target),0)+'%';
      const pending=selected.pending?' · '+selected.pending.signalDate+' 越线，等待调仓':'';
      const lastTrade=selected.adjustments.at(-1);
      $('fundSpreadStrategyRule').textContent=switchAll?
        '上破上轨，换成'+peer.short+'；下破下轨，换成南方。等待 2 个共同净值日再执行，并持有到下次反向越线。首个信号前每月恢复各 50%。':
        '平时每月恢复各 50%。首次越线后等 2 个共同净值日，给落后方 70%、领先方 30%，持有 21 个共同净值日后恢复均配。';
      $('fundSpreadStrategyRange').textContent=start+' 至 '+end;
      $('fundSpreadStrategyNow').textContent=spreadPeriods[selected.period]+'信号 · 模拟目标 '+holdings+
        ' · 年化超额 '+spreadValue(excess)+(lastTrade?' · 最近调仓 '+lastTrade.date:'')+pending;
      $('fundSpreadSimulationNote').textContent=simulationEnd?
        '浅色线段截至 '+simulationEnd+'。南方成立前用标普红利低波 50 人民币全收益指数回溯，模拟扣除每年 0.50% 管理费。指数于 2019-04-01 发布，之前为指数公司回溯。'+peer.short+'沿用其实际净值。':
        '本区间两只基金均使用实际净值。';
      $('fundSpreadStrategyResults').innerHTML=[baseline,...strategies].map(row=>{
        const name=row.period?spreadPeriods[row.period]+modeLabel:'50/50 月度再平衡';
        return `<tr class="${row===selected?'selected':''}"><th scope="row">${name}</th><td>${pct(row.totalReturn)}</td><td>${pct(row.annualized)}</td><td>${pct(row.maxDrawdown)}</td><td>${durationText(row.duration)}</td><td>${fmt(row.sharpe)}</td><td>${row.signalCount}</td></tr>`;
      }).join('');
      const series=[
        {code:'spread-strategy',color:spreadColors.spread,simulatedColor:'#9487ae',points:selected.points},
        {code:'spread-baseline',color:'#9e6139',simulatedColor:'#b8a38c',points:baseline.points},
      ];
      const values=series.flatMap(item=>item.points.map(point=>point.value));
      const low=Math.min(...values),high=Math.max(...values),pad=Math.max(1,(high-low)*.08);
      const {html}=FundChart.svg({start:Date.parse(start),end:Date.parse(end),low:low-pad,high:high+pad,series,
        title:spreadPeriods[selected.period]+modeLabel+'与 50/50 月度再平衡'},chart.clientWidth,chart.clientWidth<600?240:300,
      {prefix:'fundSpreadStrategy',referenceValue:100,formatY:value=>fmt(value,0)});
      chart.innerHTML=`<div class="chart-readout fund-spread-strategy-legend"><span><i style="background:${spreadColors.spread}"></i>${spreadPeriods[selected.period]}${modeLabel}</span><span><i style="background:#9e6139"></i>50/50 月度再平衡</span><span>期初基准 100</span></div>`+html;
    }catch(error){
      $('fundSpreadStrategyRange').textContent='回测暂不可用';
      $('fundSpreadStrategyNow').textContent='';
      $('fundSpreadSimulationNote').textContent='';
      $('fundSpreadStrategyResults').innerHTML='<tr><td colspan="7">共同净值不足</td></tr>';
      chart.textContent=error.message;
    }
  }

  function drawFundSpread(){
    if(!visible('fundSpreadChart'))return;
    const chart=$('fundSpreadChart');
    const code=$('fundSpreadPeer').value,peer=spreadPeers[code];
    const current=code==='519981'?comparisonCurrent:nasdaqCurrent;
    $('fundSpreadDescription').textContent='南方红利低波联接 A（008163）的区间收益，减去'+peer.label+'（'+code+'）的区间收益。';
    const analysis=selectedSpread();
    const result=analysis?.results.find(row=>row.period===spreadPeriod);
    if(!result||!result.points.length){
      spreadView=null;
      const waiting=!analysis&&southernCurrent!==false&&current!==false&&(southernCurrent===null||current===null);
      $('fundSpreadStatus').textContent=waiting?'正在读取两只基金的净值…':'共同净值历史暂不可用';
      chart.innerHTML='<div class="empty">'+(waiting?'正在计算收益差…':'暂时无法计算，请刷新本栏。')+'</div>';
      for(const id of ['fundSpreadSummary','fundSpreadHistoryRange','fundSpreadReadout','fundSpreadStrategyRule','fundSpreadStrategyNow','fundSpreadStrategyChart','fundSpreadSimulationNote']){
        $(id).textContent='';
      }
      $('fundSpreadStrategyRange').textContent=waiting?'正在回测…':'回测暂不可用';
      $('fundSpreadResults').innerHTML='<tr><td colspan="4">暂无数据</td></tr>';
      $('fundSpreadStrategyResults').innerHTML='<tr><td colspan="7">暂无数据</td></tr>';
      return;
    }
    const {latest,upper,lower,side,lastCrossing}=result;
    const threshold=side==='long'?upper:lower;
    const signal=side==='inside'?'两条观察线之间':
      '关注 '+(side==='long'?peer.label:navNames['008163'])+' · 超出观察线 '+fmt(Math.abs(latest.value-threshold))+' 个百分点';
    const crossing=side!=='inside'&&lastCrossing?.direction===side?' · '+lastCrossing.date+' 越线':'';
    $('fundSpreadStatus').textContent='共同净值日 '+latest.date+(southernCurrent&&current?'':' · 部分净值未更新');
    $('fundSpreadHistoryRange').textContent='历史区间 '+result.start+' 至 '+latest.date+
      (result.points.some(point=>point.source==='index')?' · 浅紫色收益差包含南方指数回溯':'');
    $('fundSpreadSummary').innerHTML=`
      <div class="fund-spread-current"><span>当前收益差</span><strong>${spreadValue(latest.value)}</strong><span>${signal}${crossing}</span></div>
      <div><span><i style="background:${spreadColors.upper}"></i>上观察线 · 关注${peer.short}</span><strong>${spreadValue(upper)}</strong></div>
      <div><span><i style="background:${spreadColors.lower}"></i>下观察线 · 关注南方</span><strong>${spreadValue(lower)}</strong></div>`;
    $('fundSpreadResults').innerHTML=analysis.results.map(row=>{
      const {south,long}=row.stats;
      const count=south.count+long.count;
      const rate=wins=>count?`${wins}/${count}（${fmt(wins/count*100,1)}%）`:'—';
      return `<tr class="${row.period===spreadPeriod?'selected':''}"><th scope="row">${spreadPeriods[row.period]}</th><td>${count}</td><td>${rate(south.wins+long.wins)}</td><td>${rate(south.positive+long.positive)}</td></tr>`;
    }).join('');
    const points=result.points.map(point=>({...point,t:Date.parse(point.date)}));
    const series=[{code:'spread',color:spreadColors.spread,simulatedColor:spreadColors.simulation,points},
      ...['upper','lower'].map(code=>({code,color:spreadColors[code],
        points:points.map(point=>({date:point.date,t:point.t,value:point[code]}))}))];
    const values=[0,...series.flatMap(line=>line.points.map(point=>point.value)).filter(Number.isFinite)];
    const low=Math.min(...values),high=Math.max(...values),pad=Math.max(.5,(high-low)*.08);
    spreadView=FundChart.svg({start:Date.parse(result.start),end:Math.max(points.at(-1).t,points[0].t+86400000),
      low:low-pad,high:high+pad,title:'两只基金的历史收益差（百分点）',series},chart.clientWidth,chart.clientWidth<600?250:310,
    {prefix:'fundSpread',formatY:value=>fmt(value,1),referenceValue:0});
    chart.innerHTML=spreadView.html;
    showSpreadPoint(points.length-1,false);
    drawSpreadStrategy(analysis);
  }

  const spreadPeer=$('fundSpreadPeer');
  spreadPeer.addEventListener('change',()=>{
    drawFundSpread();
    void refresh();
  });
  $('fundSpreadPeriods').addEventListener('click',event=>{
    const button=event.target.closest('[data-spread-days]');
    if(!button)return;
    spreadPeriod=Number(button.dataset.spreadDays);
    for(const item of $('fundSpreadPeriods').querySelectorAll('button')){
      item.setAttribute('aria-pressed',String(item===button));
    }
    drawFundSpread();
  });
  $('fundSpreadStrategyModes').addEventListener('click',event=>{
    const button=event.target.closest('[data-spread-mode]');
    if(!button)return;
    spreadStrategyMode=button.dataset.spreadMode;
    for(const item of $('fundSpreadStrategyModes').querySelectorAll('button')){
      item.setAttribute('aria-pressed',String(item===button));
    }
    drawSpreadStrategy();
  });
  const spreadChart=$('fundSpreadChart');
  spreadChart.addEventListener('pointermove',event=>{
    if(!spreadView)return;
    const rect=spreadChart.querySelector('svg').getBoundingClientRect();
    const x=(event.clientX-rect.left)*spreadView.w/rect.width;
    const points=spreadView.coords[0].points;
    const next=points.findIndex(point=>point.x>=x);
    const nearest=next===-1?points.length-1:next>0&&x-points[next-1].x<points[next].x-x?next-1:next;
    if(nearest!==spreadIndex||$('fundSpreadCursor').getAttribute('visibility')==='hidden')showSpreadPoint(nearest,true);
  });
  spreadChart.addEventListener('pointerleave',()=>{
    if(spreadView)showSpreadPoint(spreadView.coords[0].points.length-1,false);
  });
  spreadChart.addEventListener('keydown',event=>{
    if(!spreadView||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const last=spreadView.coords[0].points.length-1;
    const next={ArrowLeft:spreadIndex-1,ArrowRight:spreadIndex+1,Home:0,End:last}[event.key];
    showSpreadPoint(Math.min(last,Math.max(0,next)),true);
  });
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(drawFundSpread).observe(spreadChart);

  const durationText=duration=>duration.days+' 天'+(duration.ongoing?'（尚未恢复）':'');
  let comparisonCurrent=null,southernCurrent=null,nasdaqCurrent=null,strategyNeedsUpdate=false;
  function latestHistoryMatches(current,next){
    return current && current.completeThrough===next.completeThrough && current.date===next.date &&
      JSON.stringify(current.history)===JSON.stringify(next.history);
  }
  const navDate=fund=>fund?.completeThrough||fund?.date||'';
  const keepLatest=(old,next)=>navDate(old)>navDate(next)?old:next;
  function updatePortfolioDates(){
    if(!hasResearch)return;
    $('portfolioNavDates').textContent=(rawComparisonData||[]).map(fund=>navNames[fund.code]+' '+(navDate(fund)||'暂无')).join(' · ')||'暂无';
    $('pairNavDates').textContent=[...(rawComparisonData||[]),nasdaqFund].filter(Boolean)
      .map(fund=>navNames[fund.code]+' '+(navDate(fund)||'暂无')).join(' · ')||'暂无';
    if(!rawComparisonData||!nasdaqFund){
      if(comparisonCurrent===false||nasdaqCurrent===false){
        $('pairStatus').textContent='基金历史净值暂不可用';
        $('strategyStatus').textContent='基金历史净值暂不可用';
      }
      return;
    }
    updateStrategyDates();
    if(strategyResult)strategyNeedsUpdate=true;
    if(strategyNeedsUpdate&&visible('strategyChart'))runStrategy();
  }
  async function loadComparisonData(){
    try{
      const [data]=await Promise.all([get('/api/finance/fund-comparison'),loadPortfolioScript()]);
      const funds=['008163','519981'].map(code=>data.funds?.find(fund=>fund.code===code));
      if(funds.some(fund=>!fund?.history?.length))throw Error('基金历史净值不完整');
      const current=funds.map((fund,i)=>!fund.usingCachedHistory&&navDate(rawComparisonData?.[i])<=navDate(fund));
      southernCurrent=current[0];
      comparisonCurrent=current.every(Boolean);
      const next=funds.map((fund,i)=>keepLatest(rawComparisonData?.[i],fund));
      const [southChanged,longChanged]=next.map((fund,i)=>!latestHistoryMatches(rawComparisonData?.[i],fund));
      rawComparisonData=next;
      if(southChanged)spreadAnalyses.clear();
      else if(longChanged)spreadAnalyses.delete('519981');
      if(southChanged||longChanged){applyHistoryScope();updatePortfolioDates();}
    }catch(error){
      comparisonCurrent=false;
      southernCurrent=false;
      if(!rawComparisonData){
        if(!overseasChart())$('compareStatus').textContent=error.message;
        if(hasResearch)$('portfolioStatus').textContent='基金净值暂不可用';
      }
    }
    if(hasResearch)$('portfolioFreshness').textContent=comparisonCurrent?'':'部分净值未更新。';
    if(!rawComparisonData)updatePortfolioDates();
    drawFundSpread();
    return comparisonCurrent;
  }
  async function loadOverseasComparison(){
    try{
      const data=await get('/api/finance/fund-comparison?pair=overseas');
      const funds=['001668','016701'].map(code=>data.funds?.find(fund=>fund.code===code));
      if(funds.some(fund=>!fund?.history?.length))throw Error('基金历史净值不完整');
      const stale=funds.some((fund,i)=>fund.usingCachedHistory||navDate(overseasComparison?.[i])>navDate(fund));
      overseasComparison=funds.map((fund,i)=>keepLatest(overseasComparison?.[i],fund));
      overseasComparisonError=stale?'部分净值未更新':'';
    }catch(error){
      overseasComparisonError=overseasComparison?'更新失败，显示上次数据':error.message;
    }
    if(overseasChart())drawComparison();
    return !overseasComparisonError;
  }
  async function loadNasdaqData(){
    try{
      const [{fund}]=await Promise.all([get('/api/finance/nasdaq-history'),loadPortfolioScript()]);
      if(fund?.code!=='160213'||!fund.history?.length)throw Error('国泰历史净值不完整');
      nasdaqCurrent=!fund.usingCachedHistory&&navDate(nasdaqFund)<=navDate(fund);
      const next=keepLatest(nasdaqFund,fund);
      if(!latestHistoryMatches(nasdaqFund,next)){
        nasdaqFund=next;
        spreadAnalyses.delete('160213');
        drawPair();scheduleOptimization();updatePortfolioDates();
      }
    }catch(error){
      nasdaqCurrent=false;
      if(!nasdaqFund)updatePortfolioDates();
    }
    drawFundSpread();
    return nasdaqCurrent;
  }
  function drawPair(){
    if(!visible('pairChart'))return;
    const inputs=[$('pairWeight'),$('pairWeightNasdaq')],weights=inputs.map(input=>Number(input.value));
    const valid=inputs.map((input,i)=>input.value.trim()!==''&&Number.isFinite(weights[i])&&weights[i]>=0&&weights[i]<=100);
    ['pairComplement','pairComplementNasdaq'].forEach((id,i)=>{$(id).textContent=valid[i]?Number((100-weights[i]).toFixed(2))+'%':'—'});
    if(valid.some(ok=>!ok)){$('pairStatus').textContent='请输入 0 至 100 的比例';$('pairTable').textContent='';$('pairChart').textContent='';$('pairReadout').textContent='';return}
    if(!rawComparisonData||!nasdaqFund)return;
    try{
      const southern=$('pairScope').value==='extended'?PortfolioBacktest.extendSouthern(rawComparisonData[0]):rawComparisonData[0];
      const funds=[southern,rawComparisonData[1],nasdaqFund];
      const histories=funds.map(f=>PortfolioBacktest.totalReturn(f.history));
      const sets=histories.slice(1).map(rows=>new Set(rows.map(p=>p.date)));
      const allowedDates=new Set(histories[0].filter(p=>sets.every(set=>set.has(p.date))).map(p=>p.date));
      const options={range:$('pairRange').value,rebalance:$('pairRebalance').value,allowedDates};
      const results=[PortfolioBacktest.simulate([funds[0],funds[1]],{...options,weight:weights[0]/100}),PortfolioBacktest.simulate([funds[0],funds[2]],{...options,weight:weights[1]/100})];
      const names=['南方 + 长信标普 100','南方 + 国泰纳斯达克 100'],colors=['#486fc0','#c77c39'];
      $('pairStatus').textContent=results[0].start+' — '+results[0].end+' · '+results[0].points.length+' 个共同净值日';
      $('pairTable').innerHTML='<table class="portfolio-table"><thead><tr><th>组合</th><th>区间收益</th><th>历史年化</th><th>最大回撤</th><th>最长回撤时间</th><th>夏普比率</th><th>期末南方占比</th><th>平衡次数</th></tr></thead><tbody>'+results.map((r,i)=>`<tr><td><i class="chart-dot" style="background:${colors[i]}"></i>${names[i]}</td><td class="${tone(r.totalReturn)}">${pct(r.totalReturn)}</td><td class="${tone(r.annualized)}">${pct(r.annualized)}</td><td class="down">${pct(r.maxDrawdown)}</td><td>${durationText(PortfolioBacktest.drawdownDuration(r.points))}</td><td>${fmt(r.sharpe)}</td><td>${fmt(r.finalWeights[0]*100)}%</td><td>${r.rebalanceCount}</td></tr>`).join('')+'</tbody></table>';
      const selected=new Set([...document.querySelectorAll('[name=pairSeries]:checked')].map(input=>input.value));
      const simulatedColors=['#8296cc','#ad7956'];
      const series=results.map((r,i)=>({code:'pair'+i,name:names[i],color:colors[i],simulatedColor:simulatedColors[i],points:r.points})).filter(s=>selected.has(s.code)),values=series.flatMap(x=>x.points.map(p=>p.value)),low=Math.min(...values),high=Math.max(...values),pad=Math.max((high-low)*.12,1),box=$('pairChart');
      const model={series,start:results[0].points[0].t,end:Math.max(results[0].points.at(-1).t,results[0].points[0].t+86400000),low:low-pad,high:high+pad,comparison:'period100',label:'资产指数',title:'两种组合历史回测'};
      box.innerHTML=FundChart.svg(model,box.clientWidth,box.clientWidth<600?300:350,{prefix:'pair'}).html;
      $('pairReadout').innerHTML=series.map(x=>`<div><i class="chart-dot" style="background:${x.color}"></i><b>${x.name}</b><span>期末指数 ${fmt(x.points.at(-1).value)}</span>${x.points.some(point=>point.source==='index')?`<span><i class="chart-dot" style="background:${x.simulatedColor}"></i>指数模拟段</span>`:''}</div>`).join('');
    }catch(error){$('pairStatus').textContent=error.message;$('pairTable').textContent='';$('pairChart').innerHTML='<div class="empty">'+esc(error.message)+'</div>';$('pairReadout').textContent=''}
  }
  let strategyResult=null;
  function strategyFunds(){
    const southern=rawComparisonData[0];
    const selected=$('strategyScope').value==='extended'?PortfolioBacktest.extendSouthern(southern):southern;
    return [selected,rawComparisonData[1],nasdaqFund];
  }
  function updateStrategyDates(){
    if(!rawComparisonData||!nasdaqFund)return;
    try{
      const funds=strategyFunds(),bounds=PortfolioBacktest.strategyBounds(funds);
      for(const [id,date] of [['strategyStart',bounds.start],['strategyEnd',bounds.end]]){
        const input=$(id);
        input.min=bounds.start;
        input.max=bounds.end;
        if(!input.value||(!input.dataset.pinned&&input.value===input.dataset.defaultDate)||input.value<bounds.start||input.value>bounds.end)input.value=date;
        input.dataset.defaultDate=date;
        input.disabled=false;
      }
      const extended=$('strategyScope').value==='extended';
      const basis=extended&&funds[0]!==rawComparisonData[0]?'含南方成立前的指数模拟。':
        extended?'指数回溯暂未与基金净值衔接，当前使用实际净值。':'仅使用实际基金净值。';
      $('strategyDateHint').textContent=`可选 ${bounds.start} 至 ${bounds.end}。${basis}休市日按区间内共同日期计算。`;
      if($('strategyRun').disabled)$('strategyStatus').textContent='选择日期后开始检验';
      $('strategyRun').disabled=false;
    }catch(error){$('strategyStatus').textContent=error.message;}
  }
  function drawStrategyChart(){if(!strategyResult||!visible('strategyChart')||!$('strategyOtherResults').open)return;const {selected,shortest,benchmark}=strategyResult,box=$('strategyChart');const series=[{code:'strategyBenchmark',name:'基准：'+benchmark.config.name,color:'#87978e',simulatedColor:'#9468b7',points:benchmark.performance.points}];if(selected.config.id!==benchmark.config.id)series.push({code:'strategySelected',name:'区间年化最高：'+selected.config.name,color:'#486fc0',simulatedColor:'#8296cc',points:selected.performance.points});
    if(shortest.config.id!==benchmark.config.id&&shortest.config.id!==selected.config.id)series.push({code:'strategyShortest',name:'区间回撤时间最短：'+shortest.config.name,color:'#c77c39',simulatedColor:'#b68a66',points:shortest.performance.points});
    const values=series.flatMap(s=>s.points.map(p=>p.value)),low=Math.min(...values),high=Math.max(...values),pad=Math.max((high-low)*.12,1),points=series[0].points;
    box.innerHTML=FundChart.svg({series,start:points[0].t,end:points.at(-1).t,low:low-pad,high:high+pad,comparison:'period100',label:'资产指数',title:'所选区间策略与基准对比'},box.clientWidth,box.clientWidth<600?300:350,{prefix:'strategy'}).html;
  }
  const strategyPageSize=50;
  let strategyTableRows=[],strategyPage=0;
  const strategyLeaderLabels=['固定配比夏普最高','固定配比最大回撤最小','固定配比年化最高','年化最高','回撤修复最快'];
  const strategyExtraIndex=strategyLeaderLabels.length-1;
  const strategyLeaderCriteria=[
    '按 1 个百分点扫描南方 0%–100% 的月度固定配比，取夏普比率最高的一组。',
    '按 1 个百分点扫描南方 0%–100% 的月度固定配比，取最大回撤最小的一组。回撤相同则取年化较高者。',
    '按 1 个百分点扫描南方 0%–100% 的月度固定配比，取所选区间年化收益最高的一组。',
    '在候选策略和整数固定配比中，取所选区间年化收益最高的一组。',
    '在候选策略和整数固定配比中，选最长回撤期用时最短的一组。按高点至恢复原高点的自然日计算，尚未恢复的回撤计至样本末日。',
  ];
  const strategyLeaderResults=r=>[r.bestSharpeAllocation,r.bestDrawdownAllocation,r.bestAnnualizedAllocation,r.selected,r.shortest];
  let activeStrategyTrade=null,strategyTradeChart=null;

  function closeStrategyTrade(){
    const trigger=$('strategyHighlightCards').querySelector('[aria-expanded="true"]');
    trigger?.setAttribute('aria-expanded','false');
    $('strategyTradeDetail').hidden=true;
    $('strategyTradeRows').textContent='';
    $('strategyTradeChart').textContent='';
    activeStrategyTrade=null;
    strategyTradeChart=null;
    return trigger;
  }

  function selectStrategyTradeDay(day){
    if(!strategyTradeChart)return;
    const {coords,T,h,B}=strategyTradeChart;
    const [benchmark,strategy]=coords.map(s=>s.points[day]);
    const slider=$('strategyTradeDay');
    slider.value=day;
    slider.setAttribute('aria-valuetext',strategy.date);
    const equal=Math.abs(strategy.value-benchmark.value)<1e-8;
    $('strategyTradeReadout').textContent=`${strategy.date} · 策略 ${fmt(strategy.value)} · 基准 ${fmt(benchmark.value)} · ${equal?'当日重合':`累计收益差 ${sign(strategy.value-benchmark.value)}${fmt(strategy.value-benchmark.value)} 个百分点`}`;
    $('strategyTradeCursor').setAttribute('visibility','visible');
    const line=$('strategyTradeLine');
    line.setAttribute('x1',strategy.x);line.setAttribute('x2',strategy.x);
    line.setAttribute('y1',T);line.setAttribute('y2',h-B);
    coords.forEach((series,i)=>{
      const dot=$('strategyTradeDot'+i),point=series.points[day];
      dot.setAttribute('cx',point.x);dot.setAttribute('cy',point.y);
      dot.setAttribute('fill',point.source==='index'?series.simulatedColor:series.color);
    });
  }

  function drawStrategyTradeChart(){
    const box=$('strategyTradeChart');
    if(activeStrategyTrade===null||!visible('strategyTradeChart')||!box.clientWidth)return;
    const result=strategyLeaderResults(strategyResult)[activeStrategyTrade];
    const benchmark=strategyResult.benchmark;
    const name=benchmark.config.id==='overseas'?`100% ${navNames[$('strategyPair').value==='2'?'160213':'519981']}`:$('strategyBenchmark').selectedOptions[0].textContent.trim();
    const series=[
      {code:'tradeBenchmark',name:`基准 · ${name}`,color:'#596a7e',simulatedColor:'#9a809f',points:benchmark.performance.points},
      {code:'tradeStrategy',name:strategyLeaderLabels[activeStrategyTrade],color:'#14796e',simulatedColor:'#6586c0',points:result.performance.points},
    ];
    const values=[100,...series.flatMap(s=>s.points.map(p=>p.value))];
    const low=Math.min(...values),high=Math.max(...values),pad=Math.max((high-low)*.08,1);
    const points=series[0].points;
    strategyTradeChart=FundChart.svg({
      series,start:points[0].t,end:points.at(-1).t,low:low-pad,high:high+pad,
      comparison:'period100',title:`${strategyLeaderLabels[activeStrategyTrade]}与${name}净值对比`,
    },box.clientWidth,box.clientWidth<600?228:285,{prefix:'strategyTrade',referenceValue:100,formatY:value=>fmt(value,0)});
    box.innerHTML=strategyTradeChart.html;
    $('strategyTradeChartLegend').innerHTML=series.slice().reverse().map(s=>`<span><i class="chart-dot" style="background:${s.color}"></i>${esc(s.name)}</span>`).join('');
    const slider=$('strategyTradeDay');
    slider.max=points.length-1;
    selectStrategyTradeDay(Number(slider.value));
  }

  function drawStrategyTrade(index){
    if(!strategyResult)return;
    const result=strategyLeaderResults(strategyResult)[index];
    if(!result)return;
    const wasOpen=activeStrategyTrade===index;
    closeStrategyTrade();
    if(wasOpen)return;
    activeStrategyTrade=index;
    $('strategyHighlightCards').querySelector(`[data-strategy-detail="${index}"]`).setAttribute('aria-expanded','true');
    const {timing,rule}=PortfolioBacktest.describeStrategy(result.config);
    const trades=result.performance.trades;
    const overseas=navNames[$('strategyPair').value==='2'?'160213':'519981'];
    const weights=w=>w===null?'现金':`${fmt(w*100)}% / ${fmt((1-w)*100)}%`;
    const order=n=>Math.abs(n)<1e-9?'—':`${n>0?'买入':'卖出'} ${Math.abs(n)<.00001?'<0.001':fmt(Math.abs(n)*100,3)}%`;
    $('strategyTradeTitle').textContent=strategyLeaderLabels[index]+' · 调仓明细';
    const duration=result.performance.duration;
    const recovery=index===strategyExtraIndex&&duration.start
      ?` 最长一段为 ${duration.start} 至 ${duration.end}（${durationText(duration)}）。`:'';
    $('strategyTradeRule').textContent=`${timing}${rule} ${strategyLeaderCriteria[index]}${recovery}`;
    $('strategyTradeCount').textContent=`${strategyResult.start} 至 ${strategyResult.end} · ${trades.length} 次交易（含初始买入） · 单边费率 ${fmt(strategyResult.costRate*100)}%`;
    $('strategyTradeSouthern').textContent=navNames['008163'];
    $('strategyTradeOverseas').textContent=overseas;
    $('strategyTradeRows').innerHTML=trades.slice().reverse().map(t=>`<tr><td>${esc(t.date)}${t.initial?'<small>初始买入</small>':''}</td>
      <td>${esc(t.signalDate||'—')}</td><td>${weights(t.southernBefore)}</td><td>${weights(t.southernTarget)}</td>
      <td>${esc(order(t.southernOrder))}</td><td>${esc(order(t.overseasOrder))}</td><td>${fmt(t.fee*100,3)}%</td></tr>`).join('');
    $('strategyTradeDetail').hidden=false;
    const slider=$('strategyTradeDay'),last=result.performance.points.length-1;
    slider.max=last;slider.value=last;
    drawStrategyTradeChart();
    $('strategyTradeTitle').focus({preventScroll:true});
    $('strategyTradeTitle').scrollIntoView({block:'nearest'});
  }

  function drawStrategyTable(){
    if(!strategyResult||!$('strategyOtherResults').open)return;
    const pageCount=Math.ceil(strategyTableRows.length/strategyPageSize);
    const offset=strategyPage*strategyPageSize;
    const rows=strategyTableRows.slice(offset,offset+strategyPageSize);
    const {benchmark,shortest}=strategyResult;
    $('strategyTable').innerHTML='<table class="portfolio-table"><thead><tr><th>策略／基准</th><th>累计收益</th><th>年化收益</th><th>最大回撤</th><th>最长回撤时间</th><th>夏普</th><th>调仓次数（含初始）</th></tr></thead><tbody>'+rows.map(x=>{
      const v=x.performance;
      return `<tr><td>${esc(x.config.name)}${x===benchmark?' · 基准':''}${x===shortest?' · 回撤时间最短':''}</td><td>${pct(v.totalReturn)}</td><td>${pct(v.annualized)}</td><td class="down">${pct(v.maxDrawdown)}</td><td>${durationText(v.duration)}</td><td>${fmt(v.sharpe)}</td><td>${v.changes}</td></tr>`;
    }).join('')+'</tbody></table>';
    $('strategyPrevPage').disabled=strategyPage===0;
    $('strategyNextPage').disabled=strategyPage>=pageCount-1;
    $('strategyPageStatus').textContent=`第 ${strategyPage+1} / ${pageCount} 页`;
  }

  function runStrategy(){
    if(!rawComparisonData||!nasdaqFund){$('strategyStatus').textContent='请等待三只基金的历史数据加载完成';return}
    const fee=$('strategyFee').value;if(fee.trim()===''||!Number.isFinite(Number(fee))||!Number.isFinite(Number(fee))||Number(fee)<0||Number(fee)>5){$('strategyStatus').textContent='费用请输入 0 至 5';return}
    const start=$('strategyStart'),end=$('strategyEnd');
    if(!start.value||!end.value||!start.checkValidity()||!end.checkValidity()||start.value>end.value){
      $('strategyStatus').textContent='请选择数据范围内的有效起止日期';return;
    }
    strategyNeedsUpdate=false;
    try{const r=PortfolioBacktest.strategyStudy(strategyFunds(),{
      pair:Number($('strategyPair').value),costRate:Number(fee)/100,startDate:start.value,endDate:end.value,benchmark:$('strategyBenchmark').value
    });strategyResult=r;
      const gap=r.selected.performance.annualized-r.benchmark.performance.annualized;
      const sourceNote=$('strategySourceNote'),sim=r.simulation;
      const rangeNote=sim.start?`指数模拟区间 ${sim.start} 至 ${sim.end}。`:'所选区间使用实际基金净值。';
      const chartNote=sim.end?'图中的模拟段用不同颜色的实线标示。':'';
      sourceNote.textContent=rangeNote+chartNote+(sim.warmup?'信号预热包含指数模拟数据。':'');
      sourceNote.hidden=false;
      $('strategyStatus').textContent=`${r.results.length.toLocaleString('zh-CN')} 项策略 · ${r.start} 至 ${r.end}`;
      $('strategySummary').textContent=`本区间年化最高：${r.selected.config.name}，累计收益 ${pct(r.selected.performance.totalReturn)}。基准「${r.benchmark.config.name}」累计收益 ${pct(r.benchmark.performance.totalReturn)}，年化差 ${sign(gap)}${fmt(gap*100)} 个百分点。最长回撤时间最短：${r.shortest.config.name}，${durationText(r.shortest.performance.duration)}。两组每月再平衡的 50/50 组合在本区间的收益相关系数为 ${fmt(r.correlation,3)}。`;
      const leaders=strategyLeaderResults(r);
      const overseas=$('strategyPair').value==='2'?navNames['160213']:navNames['519981'];
      closeStrategyTrade();
      const card=(result,index)=>{
        const title=strategyLeaderLabels[index];
        if(!result)return `<article class="portfolio-metric"><h4>${title}</h4><p class="subtle">所选区间波动不足，无法计算夏普。</p></article>`;
        const {config,performance}=result,weight=Math.round(config.weight*100);
        const name=config.weight===undefined?config.name:`${navNames['008163']} ${weight}% · ${overseas} ${100-weight}%`;
        const {frequency}=PortfolioBacktest.describeStrategy(config);
        const metrics=[['年化收益',pct(performance.annualized)],['最大回撤',pct(performance.maxDrawdown)],
          ['夏普比率',fmt(performance.sharpe,3)],['最长回撤',durationText(performance.duration)]];
        return `<article class="portfolio-metric"><h4>${title}</h4><strong>${esc(name)}</strong><p class="subtle strategy-frequency">${esc(frequency)}</p><dl>${metrics.map(([label,value])=>`<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
          <button type="button" data-strategy-detail="${index}" aria-expanded="false" aria-controls="strategyTradeDetail">查看规则和调仓</button></article>`;
      };
      const pinned=leaders.slice(0,strategyExtraIndex);
      $('strategyLeaders').innerHTML=pinned.map(card).join('');
      $('strategyLeaders').hidden=false;
      $('strategyExtraLeader').innerHTML=card(leaders[strategyExtraIndex],strategyExtraIndex);
      $('strategyExtraCards').open=false;
      $('strategyExtraCards').hidden=false;
      $('strategySingleRows').innerHTML=r.singleAssets.map(({code,performance})=>{
        const delta=(r.selected.performance.annualized-performance.annualized)*100;
        return `<tr><th scope="row">${esc(navNames[code])}</th><td>${pct(performance.annualized)}</td><td class="down">${pct(performance.maxDrawdown)}</td><td class="${tone(delta)}">${sign(delta)}${fmt(delta)}</td></tr>`;
      }).join('');
      $('strategySingleAssets').hidden=false;
      const top=new Set(pinned);
      const others=r.results.filter(result=>result!==r.benchmark&&!top.has(result))
        .sort((a,b)=>b.performance.annualized-a.performance.annualized);
      strategyPage=0;
      strategyTableRows=[r.benchmark,...others];
      $('strategyOtherSummary').textContent=`展开其余策略（${others.length.toLocaleString('zh-CN')} 项）和基准`;
      $('strategyOtherResults').hidden=false;
      drawStrategyTable();
      drawStrategyChart();
    }catch(e){clearStrategy(e.message);}
  }
  $('strategyRun')?.addEventListener('click',runStrategy);
  $('strategyHighlightCards')?.addEventListener('click',event=>{
    const button=event.target.closest('[data-strategy-detail]');
    if(button)drawStrategyTrade(Number(button.dataset.strategyDetail));
  });
  $('strategyExtraCards')?.addEventListener('toggle',()=>{
    if(!$('strategyExtraCards').open&&activeStrategyTrade===strategyExtraIndex)closeStrategyTrade();
  });
  $('strategyTradeClose')?.addEventListener('click',()=>closeStrategyTrade()?.focus());
  $('strategyTradeDay')?.addEventListener('input',event=>selectStrategyTradeDay(Number(event.target.value)));
  $('strategyTradeChart')?.addEventListener('pointermove',event=>{
    if(!strategyTradeChart||event.pointerType==='touch')return;
    const {coords,w}=strategyTradeChart,rect=event.currentTarget.querySelector('svg').getBoundingClientRect();
    const x=(event.clientX-rect.left)*w/rect.width;
    const points=coords[0].points;
    const nearest=points.reduce((best,point,i)=>Math.abs(x-point.x)<Math.abs(x-points[best].x)?i:best,0);
    selectStrategyTradeDay(nearest);
  });
  if(hasResearch&&typeof ResizeObserver!=='undefined')new ResizeObserver(drawStrategyTradeChart).observe($('strategyTradeChart'));
  for(const id of ['strategyStart','strategyEnd'])$(id)?.addEventListener('change',event=>{event.target.dataset.pinned='true';});
  function clearStrategy(message){
    strategyResult=null;
    strategyNeedsUpdate=false;
    strategyTableRows=[];
    closeStrategyTrade();
    $('strategyStatus').textContent=message;
    $('strategySourceNote').hidden=true;
    $('strategyLeaders').hidden=true;
    $('strategyExtraCards').open=false;
    $('strategyExtraCards').hidden=true;
    $('strategySingleAssets').hidden=true;
    $('strategyOtherResults').hidden=true;
    $('strategyOtherResults').open=false;
    for(const id of ['strategyLeaders','strategyExtraLeader','strategySingleRows','strategySummary','strategyTable','strategyChart'])$(id).textContent='';
  }
  for(const id of ['strategyPair','strategyFee','strategyStart','strategyEnd','strategyBenchmark'])$(id)?.addEventListener('change',()=>clearStrategy('设置已改变，请重新计算'));
  $('strategyScope')?.addEventListener('change',()=>{
    clearStrategy('数据起点已改变，请重新计算');
    updateStrategyDates();
  });
  $('strategyOtherResults')?.addEventListener('toggle',()=>{
    if(!$('strategyOtherResults').open)return;
    drawStrategyTable();
    drawStrategyChart();
  });
  $('strategyPrevPage')?.addEventListener('click',()=>{strategyPage--;drawStrategyTable()});
  $('strategyNextPage')?.addEventListener('click',()=>{strategyPage++;drawStrategyTable()});
  if(hasResearch&&typeof ResizeObserver!=='undefined')new ResizeObserver(drawStrategyChart).observe($('strategyChart'));

  let optimizeVersion=0,optimalWeights=[],lowestDrawdownWeights=[],optimizeTimer=null;
  function scheduleOptimization(){
    if(!hasResearch)return;
    optimizeVersion++;optimalWeights=[];lowestDrawdownWeights=[];clearTimeout(optimizeTimer);
    for(const id of ['optimizeResults','optimizeSummary','drawdownOptResults','drawdownOptSummary'])$(id).textContent='';
    $('optimizeStatus').textContent=rawComparisonData&&nasdaqFund?'正在自动计算最优组合…':'等待三只基金的历史净值…';
    if(rawComparisonData&&nasdaqFund&&visible('pairChart')&&$('pairOptimization').open){
      optimizeTimer=setTimeout(optimizePair,150);
    }
  }
  async function optimizePair(){
    if(!rawComparisonData||!nasdaqFund){$('optimizeStatus').textContent='历史净值尚未加载，请稍后重试';return}
    const version=++optimizeVersion;$('optimizeResults').textContent='';$('optimizeStatus').textContent='正在寻找最佳比例…';
    try{
      const southern=$('pairScope').value==='extended'?PortfolioBacktest.extendSouthern(rawComparisonData[0]):rawComparisonData[0];
      const funds=[southern,rawComparisonData[1],nasdaqFund],histories=funds.map(f=>PortfolioBacktest.totalReturn(f.history));
      const sets=histories.slice(1).map(rows=>new Set(rows.map(p=>p.date))),allowedDates=new Set(histories[0].filter(p=>sets.every(set=>set.has(p.date))).map(p=>p.date));
      const options={range:$('pairRange').value,rebalance:$('pairRebalance').value,allowedDates},best=[null,null],leastDrawdown=[null,null];
      let yieldAt=performance.now()+8;
      for(let weight=0;weight<=100;weight++){
        if(version!==optimizeVersion)return;
        for(let i=0;i<2;i++){
          const r=PortfolioBacktest.simulate([funds[0],funds[i+1]],{...options,weight:weight/100,preparedHistories:[histories[0],histories[i+1]]});
          if(Number.isFinite(r.sharpe)&&(!best[i]||r.sharpe>best[i].result.sharpe))best[i]={weight,result:r};
          if(Number.isFinite(r.maxDrawdown)&&(!leastDrawdown[i]||r.maxDrawdown>leastDrawdown[i].result.maxDrawdown))leastDrawdown[i]={weight,result:r};
        }
        if(weight<100&&performance.now()>=yieldAt){
          await new Promise(resolve=>setTimeout(resolve,0));
          yieldAt=performance.now()+8;
        }
      }
      if(version!==optimizeVersion)return;
      optimalWeights=best.map(x=>x?.weight);const names=['南方 + 长信标普 100','南方 + 国泰纳斯达克 100'];
      const valid=best.filter(Boolean),winner=valid.length?Math.max(...valid.map(x=>x.result.sharpe)):null;
      $('optimizeResults').innerHTML='<table class="portfolio-table"><thead><tr><th>组合</th><th>南方 / 另一基金</th><th>夏普比率</th><th>区间收益</th><th>历史年化</th><th>最大回撤</th><th></th></tr></thead><tbody>'+best.map((x,i)=>x?`<tr><td>${names[i]}${x.result.sharpe===winner?' · 最高':''}</td><td>${x.weight}% / ${100-x.weight}%</td><td>${fmt(x.result.sharpe,3)}</td><td>${pct(x.result.totalReturn)}</td><td>${pct(x.result.annualized)}</td><td>${pct(x.result.maxDrawdown)}</td><td><button type="button" data-apply-optimum="${i}">应用比例</button></td></tr>`:`<tr><td>${names[i]}</td><td colspan="6">样本不足或波动率为零，无法计算夏普</td></tr>`).join('')+'</tbody></table>';
      const leaders=best.map((x,i)=>({x,i})).filter(({x})=>x&&x.result.sharpe===winner);
      $('optimizeSummary').textContent=leaders.length?leaders.map(({x,i})=>`历史夏普最高：南方 ${x.weight}% + ${i?'国泰纳斯达克 100':'长信标普 100'} ${100-x.weight}% · 夏普 ${fmt(x.result.sharpe,3)}`).join('；并列：'):'没有可计算夏普的比例';
      lowestDrawdownWeights=leastDrawdown.map(x=>x?.weight);
      const drawdownValid=leastDrawdown.filter(Boolean),minDrop=drawdownValid.length?Math.max(...drawdownValid.map(x=>x.result.maxDrawdown)):null;
      $('drawdownOptResults').innerHTML='<table class="portfolio-table"><thead><tr><th>组合</th><th>南方 / 另一基金</th><th>最大回撤</th><th>夏普比率</th><th>区间收益</th><th>历史年化</th><th></th></tr></thead><tbody>'+leastDrawdown.map((x,i)=>x?`<tr><td>${names[i]}${x.result.maxDrawdown===minDrop?' · 回撤最小':''}</td><td>${x.weight}% / ${100-x.weight}%</td><td>${pct(x.result.maxDrawdown)}</td><td>${fmt(x.result.sharpe,3)}</td><td>${pct(x.result.totalReturn)}</td><td>${pct(x.result.annualized)}</td><td><button type="button" data-apply-drawdown="${i}">应用比例</button></td></tr>`:`<tr><td>${names[i]}</td><td colspan="6">没有可计算回撤的比例</td></tr>`).join('')+'</tbody></table>';
      const drawdownLeaders=leastDrawdown.map((x,i)=>({x,i})).filter(({x})=>x&&x.result.maxDrawdown===minDrop);
      $('drawdownOptSummary').textContent=drawdownLeaders.length?drawdownLeaders.map(({x,i})=>`历史最大回撤最小：南方 ${x.weight}% + ${i?'国泰纳斯达克 100':'长信标普 100'} ${100-x.weight}% · 最大回撤 ${pct(x.result.maxDrawdown)}`).join('；并列：'):'没有可计算回撤的比例';
      $('optimizeStatus').textContent=(valid.length||drawdownValid.length)?`自动计算完成 · ${(valid[0]||leastDrawdown.find(Boolean)).result.start} 至 ${(valid[0]||leastDrawdown.find(Boolean)).result.end} · ${PortfolioBacktest.frequencies[options.rebalance]}`:'没有可计算的比例';
    }catch(error){if(version===optimizeVersion)$('optimizeStatus').textContent=error.message}
  }
  $('pairOptimization')?.addEventListener('toggle',()=>scheduleOptimization());
  $('optimizeResults')?.addEventListener('click',event=>{const button=event.target.closest('[data-apply-optimum]');if(!button)return;const i=Number(button.dataset.applyOptimum);if(!Number.isFinite(optimalWeights[i]))return;$(i?'pairWeightNasdaq':'pairWeight').value=optimalWeights[i];drawPair()});
  $('drawdownOptResults')?.addEventListener('click',event=>{const button=event.target.closest('[data-apply-drawdown]');if(!button)return;const i=Number(button.dataset.applyDrawdown);if(!Number.isFinite(lowestDrawdownWeights[i]))return;$(i?'pairWeightNasdaq':'pairWeight').value=lowestDrawdownWeights[i];drawPair()});
  $('pairWeight')?.addEventListener('input',drawPair);
  $('pairWeightNasdaq')?.addEventListener('input',drawPair);
  document.querySelectorAll('[name=pairSeries]').forEach(input=>input.addEventListener('change',()=>{if(!document.querySelector('[name=pairSeries]:checked'))input.checked=true;drawPair()}));
  for(const id of ['pairRange','pairRebalance','pairScope'])$(id)?.addEventListener('change',()=>{drawPair();scheduleOptimization()});
  if(hasResearch&&typeof ResizeObserver!=='undefined')new ResizeObserver(drawPair).observe($('pairChart'));
  for(const button of document.querySelectorAll('[data-range]'))button.addEventListener('click',()=>{chartRange=button.dataset.range;for(const b of document.querySelectorAll('[data-range]'))b.setAttribute('aria-pressed',String(b===button));drawComparison()});
  $('chartCompare').addEventListener('change',()=>{chartComparison=$('chartCompare').value;syncChartControls();drawComparison()});
  $('chartSeries').addEventListener('change',()=>{chartSeries=$('chartSeries').value;drawComparison()});
  $('chartNavType').addEventListener('change',()=>{chartNavType=$('chartNavType').value;drawComparison()});
  function syncFundChartPair(){
    const overseas=overseasChart(),scope=$('historyScope');
    const codes=overseas?['001668','016701']:['008163','519981'];
    chartSeries='all';
    $('chartSeries').replaceChildren(new Option('两只基金','all'),...codes.map(code=>new Option('仅'+chartNames[code],code)));
    $('chartCompare').options[1].textContent=overseas?'共同历史（原始净值）':'各自历史起点（原始净值）';
    scope.disabled=overseas;
    scope.value=overseas?'actual':historyScope;
  }
  const fundChartPair=$('fundChartPair');
  if(new URLSearchParams(location.search).get('pair')==='overseas')fundChartPair.value='overseas';
  syncFundChartPair();
  fundChartPair.addEventListener('change',()=>{
    if(location.protocol!=='file:'){
      const url=new URL(location.href);
      if(overseasChart())url.searchParams.set('pair','overseas');else url.searchParams.delete('pair');
      history.replaceState(null,'',url);
    }
    syncFundChartPair();
    drawComparison();
    void refresh();
  });
  $('fundChart').addEventListener('pointermove',event=>{
    if(!chartView)return;const {coords,model,L,R,T,w,h,B}=chartView,rect=$('fundChart').getBoundingClientRect();
    const px=Math.max(L,Math.min(w-R,(event.clientX-rect.left)/rect.width*w)),t=model.start+(px-L)/(w-L-R)*(model.end-model.start),date=new Date(t).toISOString().slice(0,10);
    const points=coords.map(s=>FundChart.pointAt(s,date));readout(points);
    const group=$('fundChartCursor');group.setAttribute('visibility','visible');const line=$('chartCursorLine');for(const [key,value] of Object.entries({x1:px,x2:px,y1:T,y2:h-B}))line.setAttribute(key,String(value));
    for(let i=0;i<points.length;i++){const dot=$('chartCursor'+i),p=points[i];dot.setAttribute('visibility',p?'visible':'hidden');if(p){dot.setAttribute('cx',String(p.x));dot.setAttribute('cy',String(p.y));dot.setAttribute('fill',p.source==='index'?(coords[i].code==='portfolio'?'#8296cc':'#9468b7'):coords[i].color);}}
  });
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(drawComparison).observe($('fundChart'));
  const marketPrice=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
  const dailyPct=value=>Number.isFinite(value)?sign(value)+fmt(value)+'%':'—';
  const chinaQuoteTime=new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
  });
  const indexList=$('indexFuturesCards'),indexExpand=$('indexFuturesExpand');
  const asianMarketIds=new Set(['hangSengTech','chinaA50','nikkei225','kospi200']);
  let indexView='global';
  function renderIndexList(quotes){
    const groups=new Map([['亚洲',[]],['美洲',[]],['其他市场',[]]]);
    for(const quote of quotes){
      const region=asianMarketIds.has(quote.id)?'亚洲':quote.id==='nasdaq100'?'美洲':'其他市场';
      groups.get(region).push(quote);
    }
    const heading='<div class="market-list-columns market-list-row" aria-hidden="true"><span>名称</span><span>价格</span><span>涨跌幅</span><span>报价时间</span></div>';
    indexList.innerHTML=heading+[...groups].filter(([,rows])=>rows.length).map(([region,rows])=>
      `<section class="market-group" aria-label="${region}"><h4>${region}</h4><ul>${
        rows.map(quote=>{
          const type=quote.type==='index'?'指数':'期货';
          return `<li class="market-list-row">
            <div class="market-list-name"><strong>${esc(quote.name)}</strong><small>${type} · ${esc(quote.instrument)}</small></div>
            ${quote.error?`<span class="market-list-error">${esc(quote.error)}</span>`:`
              <strong class="market-list-price">${marketPrice.format(quote.price)}</strong>
              <span class="market-list-change ${tone(quote.percent)}">${dailyPct(quote.percent)}</span>
              <div class="market-list-time"><time datetime="${new Date(quote.at).toISOString()}">${chinaQuoteTime.format(quote.at)}</time></div>`}
          </li>`;
        }).join('')
      }</ul></section>`).join('');
    indexExpand.hidden=![...groups.values()].some(rows=>rows.length>2);
  }

  async function loadIndexFutures(view='global'){
    const status=$('indexFuturesStatus');
    const cashOnly=view==='asia-cash';
    try{
      return await showMarketSnapshot('/api/finance/index-futures'+(cashOnly?'?view=asia-cash':''),
        status,availableQuotes,data=>{
        if(!Array.isArray(data.quotes)||!data.quotes.length)throw new Error('行情数据不完整');
        renderIndexList(data.quotes);
        const failed=data.quotes.filter(quote=>quote.error).length;
        status.textContent=failed?`${failed} 项暂无报价`:'报价时间 · 北京';
        return failed===0;
      },()=>indexView===view);
    }catch(error){
      if(indexView!==view)return false;
      status.textContent='行情更新失败';
      if(!indexList.querySelector('.market-group'))indexList.innerHTML='<div class="empty">暂时无法获取行情，请稍后刷新。</div>';
      return false;
    }
  }
  const loadAsiaCash=()=>loadIndexFutures('asia-cash');
  const dailyNames={'001668':'汇添富全球移动互联人民币 A','016701':'银华海外数字经济量化选股 A','008163':'南方红利低波联接 A','519981':'长信标普 100 等权人民币'};
  function dailyCoverage(data){
    return Array.isArray(data?.funds)&&data.funds.length===4
      ?data.funds.filter(fund=>!fund?.error&&Number.isFinite(fund?.cumulativeNav)).length:0;
  }
  function renderDailyNav(data,preview=false){
    if(!Array.isArray(data.funds)||data.funds.length!==4)throw new Error('数据不完整');
    const funds=['001668','016701','008163','519981'].map(code=>data.funds.find(f=>f.code===code)||{code,error:'暂无数据'});
    $('dailyCards').innerHTML=funds.map(f=>`<article class="daily-card"><a href="https://fund.eastmoney.com/${esc(f.code)}.html" target="_blank" rel="noopener">${esc(dailyNames[f.code])}</a><span class="code">${esc(f.code)}</span>${f.error?`<p class="quote-error">${esc(f.error)}</p>`:`<span class="daily-label">累计净值</span><strong>${fmt(f.cumulativeNav,4)}</strong><span class="daily-cumulative ${tone(f.dailyReturn)}">日涨跌幅 ${dailyPct(f.dailyReturn)}</span><span class="daily-date">净值日 ${esc(f.date||'暂无')}</span>`}</article>`).join('');
    const rows=Array.isArray(data.alignedRows)?data.alignedRows:[];
    $('dailyHistory').innerHTML=rows.length?'<table class="daily-table"><thead><tr><th>对齐参考日</th>'+funds.map(f=>`<th>${esc(dailyNames[f.code])}<small>${esc(f.code)}</small></th>`).join('')+'</tr></thead><tbody>'+rows.map(row=>`<tr><td>${esc(row.date)}${row.kind==='pending'?'<small>等待下个南方净值日</small>':row.kind==='extra'?'<small>其他净值日</small>':''}</td>${funds.map(f=>{const p=row.records[f.code];return `<td>${p?fmt(p.cumulativeNav,4):'—'}${p?`<small class="${tone(p.dailyReturn)}">${dailyPct(p.dailyReturn)}</small><small class="daily-original-date">净值日 ${esc(p.date)}</small>`:''}</td>`}).join('')}</tr>`).join('')+'</tbody></table>':'<div class="empty">暂时没有可用的历史净值，请稍后刷新。</div>';
    if(preview){
      $('dailyStatus').textContent='已公布净值 · 正在核对其他来源';
      return true;
    }
    const failed=funds.filter(f=>f.error).length;
    const checked=Number.isFinite(data.fetchedAt)?` ${checkTime.format(data.fetchedAt)}`:'';
    $('dailyStatus').textContent=failed?`${failed} 只基金暂时获取失败`:
      `最近核对${checked}（北京时间）${data.unavailable?.length?' · 部分数据暂不可用':''}`;
    return failed===0;
  }
  async function loadDaily(){
    const status=$('dailyStatus'),cards=$('dailyCards');
    let finished=false;
    if(!cards.querySelector('.daily-card')){
      void get('/api/finance/daily-nav?view=quick').then(data=>{
        if(!finished&&!cards.querySelector('.daily-card')&&dailyCoverage(data)>0)renderDailyNav(data,true);
      }).catch(()=>{});
    }
    try{
      return await showMarketSnapshot('/api/finance/daily-nav',status,dailyCoverage,renderDailyNav);
    }catch(error){
      if(cards.querySelector('.daily-card'))status.textContent='完整数据暂未更新 · 显示已公布净值';
      else{
        status.textContent=error.message;
        cards.innerHTML='<div class="empty">暂时无法获取每日净值，请稍后刷新。</div>';
      }
      return false;
    }finally{finished=true;}
  }
  const contributionVisible=new Set();
  const contribution=value=>Number.isFinite(value)?sign(value)+fmt(value,3)+'%':'—';
  function estimateHours(){
    const zone=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'shortOffset'}).formatToParts(new Date()).find(p=>p.type==='timeZoneName')?.value;
    const summer=zone==='GMT-4';
    $('estimateHours').textContent=summer?'美股交易时间（北京时间，夏令时）：盘前 16:00–21:30 · 常规 21:30–次日 04:00 · 盘后 04:00–09:00':'美股交易时间（北京时间，冬令时）：盘前 17:00–22:30 · 常规 22:30–次日 05:00 · 盘后 05:00–09:00';
    $('estimateHours').textContent+='。周末、节假日和提前收市以交易所安排为准。';
  }
  async function loadEstimate(){
    try{const data=await get('/api/finance/holdings-estimate');if(!Array.isArray(data.funds)||!data.funds.length)throw new Error('持仓数据不完整');
      estimateHours();const state={pre:'盘前时段',regular:'常规时段',post:'盘后时段',closed:'非上述交易时段'}[data.session]||'时段未知';
      $('estimateStatus').textContent=state+' · 更新 '+new Date(data.fetchedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'});
      const session=data.session==='pre'?'盘前':'盘后',last=data.session!=='pre'&&data.session!=='post';
      const openFunds=new Set([...$('estimateCards').querySelectorAll('details[open][data-estimate-code]')].map(d=>d.dataset.estimateCode));
      $('estimateCards').innerHTML=data.funds.map(f=>{const extTimes=f.holdings.filter(h=>h.extendedTime).map(h=>h.extendedTime).sort(),time=extTimes.length?new Date(extTimes.at(-1)).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):null;
        const total=session==='盘后'&&Number.isFinite(f.extended)&&Number.isFinite(f.regular)?f.regular+f.extended:null;
        return `<article class="estimate-card"><h3>${esc(f.name)}</h3><span class="code">${esc(f.code)} · 中报 ${esc(data.reportDate)}</span><div class="estimate-numbers"><div><span>常规行情加权贡献</span><strong class="${tone(f.regular)}">${dailyPct(f.regular)}</strong><small>报价覆盖净资产 ${fmt(f.covered)}% / 股票 ${fmt(f.reportedStockWeight)}%</small></div><div><span>${last?'最近':''}美股${session}额外贡献</span><strong class="${tone(f.extended)}">${dailyPct(f.extended)}</strong><small>${time?'北京时间 '+esc(time):'暂无可匹配的盘外报价'} · 覆盖 ${fmt(f.extendedCovered)}%</small></div></div>${total!==null?`<p class="estimate-total">常规 + 已覆盖盘后模拟贡献 <strong class="${tone(total)}">${dailyPct(total)}</strong></p>`:''}<p class="time">美股常规 ${esc(f.times.US||'暂无')}（美东时间）<br>港股 ${esc(f.times.HK||'暂无')}（香港时间）</p><details data-estimate-code="${esc(f.code)}" ${openFunds.has(f.code)?'open':''}><summary>查看持仓股票（${f.holdings.length}）</summary><label class="estimate-toggle"><input type="checkbox" data-contribution-code="${esc(f.code)}" ${contributionVisible.has(f.code)?'checked':''}> 显示每只股票的涨跌贡献</label><p class="subtle">按中报权重排列；手机可左右滑动表格。</p><div class="estimate-table"><table><thead><tr><th>股票</th><th>中报权重</th><th>常规涨跌</th><th class="contribution-col" ${contributionVisible.has(f.code)?'':'hidden'}>常规贡献</th><th>盘外较收盘</th><th class="contribution-col" ${contributionVisible.has(f.code)?'':'hidden'}>盘外额外贡献</th></tr></thead><tbody>${f.holdings.map(h=>`<tr><td>${esc(h.name||h.symbol)} <small>${esc(h.symbol)} ${esc(h.market)}</small></td><td>${fmt(h.weight)}%</td><td class="${tone(h.change)}">${dailyPct(h.change)}</td><td class="contribution-col ${tone(h.regularContribution)}" ${contributionVisible.has(f.code)?'':'hidden'}>${contribution(h.regularContribution)}</td><td class="${tone(h.extendedChange)}" title="${esc(h.extendedTime||'暂无盘外报价')}">${dailyPct(h.extendedChange)}</td><td class="contribution-col ${tone(h.extendedContribution)}" ${contributionVisible.has(f.code)?'':'hidden'}>${contribution(h.extendedContribution)}</td></tr>`).join('')}</tbody></table></div></details></article>`}).join('');
      return data.funds.every(fund=>Number.isFinite(fund.regular));
    }catch(error){
      $('estimateStatus').textContent=error.message;
      if(!$('estimateCards').querySelector('.estimate-card'))$('estimateCards').innerHTML='<div class="empty">持仓行情暂不可用，请稍后刷新。</div>';
      return false;
    }
  }
  $('estimateCards').addEventListener('change',event=>{
    const input=event.target.closest('[data-contribution-code]');if(!input)return;
    const code=input.dataset.contributionCode;if(input.checked)contributionVisible.add(code);else contributionVisible.delete(code);
    input.closest('details').querySelectorAll('.contribution-col').forEach(cell=>{cell.hidden=!input.checked});
  });

  const incomeCards=[...$('fundIncomeCards').querySelectorAll('[data-income-code]')];
  const incomeCurrency=new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'});
  const incomeValue=value=>Number.isFinite(value)?sign(value)+incomeCurrency.format(value):'—';
  let incomeData=null;
  function renderFundIncome(){
    const totals={night:{sum:0,count:0},pre:{sum:0,count:0}};
    let capital=0,funded=0;
    for(const card of incomeCards){
      const input=card.querySelector('input');
      const cents=Math.round(input.valueAsNumber*100);
      const valid=input.validity.valid&&(input.value===''||Number.isSafeInteger(cents));
      input.setAttribute('aria-invalid',String(!valid));
      const amount=valid&&Number.isSafeInteger(cents)?cents:0;
      if(amount>0){capital+=amount;funded++;}
      const fund=incomeData?.funds.find(entry=>entry.code===card.dataset.incomeCode);
      for(const session of ['night','pre']){
        const estimate=fund?.[session];
        const hasQuote=Number.isFinite(estimate?.percent);
        const pnl=hasQuote&&amount>0?Math.round(amount*(estimate.percent/100)):null;
        const value=card.querySelector('[data-income-value="'+session+'"]');
        value.textContent=incomeValue(pnl===null?null:pnl/100);
        value.className=tone(pnl);
        card.querySelector('[data-income-rate="'+session+'"]').textContent=hasQuote?
          contribution(estimate.percent)+' · 覆盖 '+fmt(estimate.covered,1)+'%':'暂无同日有效报价';
        if(pnl!==null){totals[session].sum+=pnl;totals[session].count++;}
      }
    }
    $('fundIncomeCapital').textContent=funded?incomeCurrency.format(capital/100):'—';
    for(const [session,sessionLabel] of [['night','Night'],['pre','Pre']]){
      const {sum,count}=totals[session];
      const total=$('fundIncome'+sessionLabel+'Total');
      total.textContent=incomeValue(count?sum/100:null);
      total.className=tone(count?sum:null);
      $('fundIncome'+sessionLabel+'Count').textContent=funded?
        count+' / '+funded+' 只基金有报价':'输入金额后计算';
    }
  }

  async function loadFundIncome(){
    const status=$('fundIncomeStatus');
    try{
      const data=await get('/api/finance/fund-income');
      if(!Array.isArray(data.funds))throw Error('收益预估数据不完整');
      incomeData=data;
      status.textContent=data.date?data.date+'（美东交易日） · 核对 '+checkTime.format(data.fetchedAt)+'（北京时间）':'暂未取得有效盘外报价';
      renderFundIncome();
      return data.funds.some(fund=>Number.isFinite(fund.night?.percent)||Number.isFinite(fund.pre?.percent));
    }catch(error){
      status.textContent=incomeData?'更新失败 · 保留 '+(incomeData.date??'上次')+' 的数据':error.message;
      return false;
    }
  }
  $('fundIncomeCards').addEventListener('input',renderFundIncome);
  renderFundIncome();

  let fundUsWeightFunds=null,fundUsWeightData=null,fundUsWeightView=null,fundUsWeightDate=null;
  const fundUsWeightChart=$('fundUsWeightChart');
  const fundUsWeightColors={'001668':'#3e63bb','016701':'#a95a1c'};
  const fundUsWeightText=value=>Number.isFinite(value)?fmt(value)+'%':'—';

  function showFundUsWeightDay(index){
    const view=fundUsWeightView;
    const point=view?.coords[0].points[index];
    if(!point)return;
    fundUsWeightDate=point.date;
    const labels=view.coords.map(series=>series.name+' '+fundUsWeightText(series.points[index].value));
    $('fundUsWeightDay').textContent=[point.date,...labels].join(' · ');
    moveStateTeamCursor('fundUsWeight',view,point);
    const second=view.coords[1];
    if(second){
      const other=second.points[index],dot=$('fundUsWeightDot1');
      dot.setAttribute('visibility',other.y===null?'hidden':'visible');
      if(other.y!==null){
        dot.setAttribute('cx',other.x);
        dot.setAttribute('cy',other.y);
        dot.setAttribute('fill',second.color);
      }
    }
  }

  function drawFundUsWeight(){
    const width=fundUsWeightChart.clientWidth;
    if(!width||!fundUsWeightData)return;
    const {funds,dates,byFund}=fundUsWeightData;
    const series=funds.map((fund,i)=>({code:fund.code,name:fund.name,color:fundUsWeightColors[fund.code],
      points:dates.map(date=>({date,t:Date.parse(date),value:byFund[i].get(date)?.[1]??null})),
    }));
    fundUsWeightView=FundChart.svg({series,start:Date.parse(funds.map(fund=>fund.inception).sort()[0]),
      end:Date.parse(dates.at(-1)),low:0,high:100,title:'基金自成立以来的美国企业仓位'},
    width,width<650?220:290,{prefix:'fundUsWeight',formatY:value=>value+'%'});
    fundUsWeightChart.innerHTML=fundUsWeightView.html;
    const index=dates.indexOf(fundUsWeightDate);
    showFundUsWeightDay(index<0?dates.length-1:index);
  }

  function renderFundUsWeight(){
    if(!fundUsWeightFunds)return;
    const status=$('fundUsWeightStatus');
    const checked=new Set([...$('fundUsWeightOptions').querySelectorAll('input:checked')].map(input=>input.value));
    const funds=fundUsWeightFunds.filter(fund=>checked.has(fund.code));
    const details=$('fundUsWeightRows').closest('details');
    details.hidden=!funds.length;
    if(!funds.length){
      fundUsWeightData=fundUsWeightView=null;
      status.textContent='';
      $('fundUsWeightMetrics').textContent='';
      $('fundUsWeightDay').textContent='';
      fundUsWeightChart.innerHTML='<div class="empty">勾选要查看的基金。</div>';
      return;
    }
    const dates=[...new Set(funds.flatMap(fund=>fund.reports.map(record=>record[0])))].sort();
    const byFund=funds.map(fund=>new Map(fund.reports.map(record=>[record[0],record])));
    fundUsWeightData={funds,dates,byFund};
    status.textContent='报告期末 '+dates.at(-1);
    $('fundUsWeightMetrics').innerHTML=funds.map(fund=>{
      const [date,weight]=fund.reports.at(-1),change=weight-fund.reports.at(-2)[1];
      return `<div class="portfolio-metric"><span>${esc(fund.name)} · ${esc(fund.code)}</span>
        <strong>${fundUsWeightText(weight)}</strong><small>${date} · 较上期 ${sign(change)}${fmt(change)} 个百分点</small>
        <small>${esc(fund.inception)} 成立</small></div>`;
    }).join('');
    $('fundUsWeightColumns').innerHTML='<th scope="col">报告期末</th>'+funds.map(fund=>
      `<th scope="col">${esc(fund.name.slice(0,fund.code==='001668'?3:2))} ${esc(fund.code)}</th>`).join('');
    $('fundUsWeightRows').innerHTML=dates.slice().reverse().map(date=>`<tr><th scope="row">${date}</th>${
      byFund.map(reports=>{
        const record=reports.get(date);
        return record?`<td>${fundUsWeightText(record[1])} <a href="https://pdf.dfcfw.com/pdf/H2_${esc(record[2])}_1.pdf" target="_blank" rel="noopener noreferrer">报告</a></td>`:'<td>—</td>';
      }).join('')
    }</tr>`).join('');
    drawFundUsWeight();
  }

  async function loadFundUsWeight(){
    const status=$('fundUsWeightStatus');
    try{
      ({funds:fundUsWeightFunds}=await get('/api/finance/fund-us-weight'));
      renderFundUsWeight();
      return true;
    }catch(_){
      status.textContent=fundUsWeightFunds?'更新失败 · 显示上次报告':'暂时无法读取基金报告';
      return false;
    }
  }

  $('fundUsWeightOptions').addEventListener('change',renderFundUsWeight);
  for(const type of ['pointermove','pointerdown']){
    fundUsWeightChart.addEventListener(type,event=>selectStateTeamChartPoint(event,fundUsWeightView,showFundUsWeightDay));
  }
  fundUsWeightChart.addEventListener('keydown',event=>{
    if(!fundUsWeightView||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const {dates}=fundUsWeightData,index=dates.indexOf(fundUsWeightDate);
    const next=event.key==='Home'?0:event.key==='End'?dates.length-1:index+(event.key==='ArrowLeft'?-1:1);
    showFundUsWeightDay(Math.max(0,Math.min(next,dates.length-1)));
  });
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(drawFundUsWeight).observe(fundUsWeightChart);
  const omittedRatioTurns=new Set(['2010-12-17','2015-09-15','2015-11-25']);
  const juneRatioPeak='2026-06-25';
  let ratioData=null,ratioTurns=[],ratioRange='all',ratioView=null;
  function ratioTurnName(kind){return kind==='high'?'大顶':'大底'}
  function drawRatioTurns(view,turns){
    const markers=[];
    const points=new Map(view.coords[0].points.map(point=>[point.date,point]));
    for(const kind of ['high','low']){
      const lanes=[];
      for(const turn of turns.filter(turn=>turn.kind===kind)){
        const point=points.get(turn.date);
        const x=Math.max(view.L+30,Math.min(view.w-view.R-30,point.x));
        let lane=lanes.findIndex(previous=>x-previous>=72);
        if(lane===-1)lane=lanes.length;
        lanes[lane]=x;
        const y=kind==='high'?14+lane*16:view.h-29-lane*16;
        const label=ratioTurnName(kind);
        const value=fmt(point.value,4);
        const title=`${point.date} · 创业板指${label} · 比值 ${value}`;
        markers.push(`<g class="ratio-turn ratio-turn--${kind}" data-date="${esc(point.date)}"><title>${esc(title)}</title><line x1="${point.x}" y1="${point.y}" x2="${x}" y2="${y}"/><circle cx="${point.x}" cy="${point.y}" r="4"/><text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central">${label} ${value}</text></g>`);
      }
    }
    const last=view.coords[0].points.at(-1);
    const value=fmt(last.value,4);
    const latest=`<g class="ratio-latest" data-date="${esc(last.date)}"><title>${esc(last.date)} · 最新比值 ${value}</title><circle cx="${last.x}" cy="${last.y}" r="4.5"/><text x="${last.x-8}" y="${last.y-9}" text-anchor="end">当前 ${value}</text></g>`;
    return view.html.replace('</svg>',markers.join('')+latest+'</svg>');
  }
  function drawRatio(){if(!ratioData||!visible('ratioChart'))return;const lookup=new Map(ratioData[1].history.map(p=>[p.date,p.close])),rows=ratioData[0].history.filter(p=>lookup.get(p.date)>0).map(p=>({date:p.date,t:Date.parse(p.date+'T00:00:00Z'),value:p.close/lookup.get(p.date),numerator:p.close,denominator:lookup.get(p.date)}));
   if(rows.length<2){$('ratioStatus').textContent='共同日期数据不足';return}const last=rows.at(-1),d=new Date(last.t);if(ratioRange!=='all')d.setUTCFullYear(d.getUTCFullYear()-Number(ratioRange.slice(0,-1)));const start=ratioRange==='all'?'':d.toISOString().slice(0,10),points=rows.filter(p=>p.date>=start);if(points.length<2)return;
   const all=rows.map(p=>p.value),min=Math.min(...all),max=Math.max(...all),rank=all.filter(x=>x<=last.value).length/all.length*100;
   $('ratioStatus').textContent='数据日 '+last.date;$('ratioMetrics').innerHTML=`<div><span>当前比值</span><strong>${fmt(last.value,4)}</strong><small>${esc(last.date)} 收盘</small></div><div><span>历史分位</span><strong>${fmt(rank)}%</strong></div><div><span>历史最低</span><strong>${fmt(min,4)}</strong></div><div><span>历史最高</span><strong>${fmt(max,4)}</strong></div>`;
   const values=points.map(p=>p.value),low=Math.min(...values),high=Math.max(...values),pad=Math.max((high-low)*.12,.001);
   const model={
    series:[{code:'ratio',name:'创业板指 / 中证红利',color:'#247657',points}],
    background:{color:'#6885a1',points:points.map(({t,numerator})=>({t,value:numerator}))},
    start:points[0].t,end:Math.max(points.at(-1).t,points[0].t+86400000),
    low:low-pad,high:high+pad,comparison:'history',label:'比值',
    title:'创业板指与中证红利比值（左轴）及创业板指收盘点位（右轴）'
   };
   const box=$('ratioChart');
   const pointsByDate=new Map(points.map(point=>[point.date,point]));
   const turns=ratioTurns.filter(turn=>pointsByDate.has(turn.date));
   ratioView=FundChart.svg(model,box.clientWidth,300,{prefix:'ratio'});
   ratioView.model=model;
   box.innerHTML=drawRatioTurns(ratioView,turns);
   $('ratioReadout').textContent=`${last.date} · 创业板指 ${fmt(last.numerator)} ÷ 中证红利 ${fmt(last.denominator)} = ${fmt(last.value,4)} · 统计起点 ${rows[0].date}`;
   $('ratioTurnSummary').textContent=`顶底明细（${turns.length} 个）`;
   $('ratioTurnRows').innerHTML=turns.slice().reverse().map(turn=>{
    const point=pointsByDate.get(turn.date);
    return `<tr><td>${esc(turn.date)}</td><td class="ratio-turn--${turn.kind}">${ratioTurnName(turn.kind)}</td><td>${fmt(point.numerator)}</td><td><strong>${fmt(point.value,4)}</strong></td></tr>`;
   }).join('')||'<tr><td colspan="4">本区间暂无已确认的顶底。</td></tr>';
  }
  async function loadRatio(){
    try{
      const data=await get('/api/finance/growth-dividend-ratio');
      if(!Array.isArray(data.indices)||data.indices.length!==2)throw Error('数据不完整');
      const history=data.indices[0].history;
      const selected=FundChart.majorPriceTurns(history).filter(turn=>!omittedRatioTurns.has(turn.date)&&turn.date!==juneRatioPeak);
      const junePeak=history.find(point=>point.date===juneRatioPeak&&point.close>0);
      if(junePeak)selected.push({...junePeak,kind:'high'});
      ratioTurns=selected.sort((a,b)=>a.date.localeCompare(b.date));
      ratioData=data.indices;
      drawRatio();
      return true;
    }catch{
      $('ratioStatus').textContent='比值数据暂不可用';
      if(!ratioData)$('ratioChart').innerHTML='<div class="empty">暂时无法获取指数数据，请稍后刷新。</div>';
      return false;
    }
  }
  document.querySelectorAll('[data-ratio-range]').forEach(b=>b.addEventListener('click',()=>{ratioRange=b.dataset.ratioRange;document.querySelectorAll('[data-ratio-range]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));drawRatio()}));
  $('ratioChart').addEventListener('pointermove',event=>{if(!ratioView)return;const {coords,model,L,R,w}=ratioView,rect=$('ratioChart').getBoundingClientRect(),px=Math.max(L,Math.min(w-R,(event.clientX-rect.left)/rect.width*w)),date=new Date(model.start+(px-L)/(w-L-R)*(model.end-model.start)).toISOString().slice(0,10),p=FundChart.pointAt(coords[0],date);if(p)$('ratioReadout').textContent=`${p.date} · 创业板指 ${fmt(p.numerator)} ÷ 中证红利 ${fmt(p.denominator)} = ${fmt(p.value,4)}`});
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(()=>{if(ratioData)drawRatio()}).observe($('ratioChart'));
  let marginHistory=[],marginMonths=12,marginMetric='balance',marginView=null,marginSelectedDate=null;
  const marginButtons=[...$('marginBalanceRanges').querySelectorAll('button')];
  const marginMetricButtons=[...$('marginBalanceMetrics').querySelectorAll('button')];
  const marginRatioText=ratio=>Number.isFinite(ratio)?fmt(ratio)+'%':'—';
  function showMarginPoint(index){
    const point=marginView?.coords[0].points[index];
    if(!point)return;
    marginSelectedDate=point.date;
    $('marginBalanceDay').value=index;
    $('marginBalanceReadout').textContent=`${point.date} · 融资余额 ${fmt(point.balance/1e8)} 亿元 · 占流通市值 ${marginRatioText(point.ratio)} · 上证 ${fmt(point.close)} 点`;
    moveStateTeamCursor('marginBalance',marginView,point);
  }
  function drawMarginBalance(){
    const chart=$('marginBalanceChart'),last=marginHistory.at(-1);
    if(!last||!chart.clientWidth)return;
    const isRatio=marginMetric==='ratio';
    const metricLabel=isRatio?'沪深京融资余额占流通市值':'沪深京融资余额';
    $('marginBalanceLegend').textContent=metricLabel+(isRatio?'（左轴，%）':'（左轴，亿元）');
    const end=new Date(last.date+'T00:00:00Z');
    const cutoff=marginMonths?new Date(Date.UTC(end.getUTCFullYear(),end.getUTCMonth()-marginMonths,1)):'';
    if(cutoff){
      const maxDay=new Date(Date.UTC(cutoff.getUTCFullYear(),cutoff.getUTCMonth()+1,0)).getUTCDate();
      cutoff.setUTCDate(Math.min(end.getUTCDate(),maxDay));
    }
    const since=cutoff?cutoff.toISOString().slice(0,10):'';
    const firstDate=isRatio?(marginHistory.find(row=>Number.isFinite(row.ratio))?.date??since):since;
    const points=marginHistory.filter(row=>row.date>=since&&row.date>=firstDate).map(row=>({
      ...row,t:Date.parse(row.date),value:isRatio?row.ratio:row.balance/1e8
    }));
    const values=points.map(row=>row.value).filter(Number.isFinite);
    if(!values.length){
      marginView=null;
      chart.textContent='该区间暂无融资余额占流通市值数据';
      $('marginBalanceControls').hidden=true;
      return;
    }
    const low=Math.min(...values),high=Math.max(...values);
    const pad=Math.max((high-low)*.12,isRatio?0.02:10);
    marginView=FundChart.svg({
      series:[{code:'marginBalance',name:metricLabel,color:'#247657',points}],
      background:{color:'#6885a1',points:points.map(p=>({t:p.t,value:p.close}))},
      start:points[0].t,end:Math.max(points.at(-1).t,points[0].t+86400000),
      low:Math.max(0,low-pad),high:high+pad,title:metricLabel+'与上证指数'
    },chart.clientWidth,chart.clientWidth<600?260:330,{
      prefix:'marginBalance',formatY:isRatio?marginRatioText:v=>Math.round(v).toLocaleString('zh-CN')
    });
    chart.innerHTML=marginView.html;
    const slider=$('marginBalanceDay');
    slider.max=points.length-1;
    slider.disabled=points.length<2;
    $('marginBalanceControls').hidden=false;
    const selected=points.findIndex(row=>row.date===marginSelectedDate);
    showMarginPoint(selected<0?points.length-1:selected);
  }
  async function loadMarginBalance(){
    const status=$('marginBalanceStatus');
    try{
      const {history,stale}=await get('/api/finance/margin-balance');
      if(!Array.isArray(history)||history.length<2)throw Error('融资余额缺少共同交易日');
      const followingLatest=marginSelectedDate===marginHistory.at(-1)?.date;
      marginHistory=history;
      const last=history.at(-1),previous=history.at(-2),change=(last.balance-previous.balance)/1e8;
      if(followingLatest)marginSelectedDate=last.date;
      $('marginBalanceCards').innerHTML=`<div><span>沪深京融资余额</span><strong>${fmt(last.balance/1e8)} 亿</strong></div>
        <div><span>占流通市值比例</span><strong>${marginRatioText(last.ratio)}</strong></div>
        <div><span>较前一交易日</span><strong class="${tone(change)}">${sign(change)}${fmt(change)} 亿</strong></div>
        <div><span>同日上证收盘</span><strong>${fmt(last.close)} 点</strong></div>`;
      status.textContent=(stale?'上次数据 · ':'数据日 ')+last.date;
      drawMarginBalance();
      return !stale;
    }catch(_){
      status.textContent=marginHistory.length?'刷新失败，保留上次数据':'融资余额暂不可用';
      return false;
    }
  }
  for(const button of marginMetricButtons)button.addEventListener('click',()=>{
    marginMetric=button.dataset.marginMetric;
    for(const candidate of marginMetricButtons)candidate.setAttribute('aria-pressed',String(candidate===button));
    drawMarginBalance();
  });
  for(const button of marginButtons)button.addEventListener('click',()=>{
    marginMonths=Number(button.dataset.marginMonths);
    marginSelectedDate=null;
    for(const candidate of marginButtons)candidate.setAttribute('aria-pressed',String(candidate===button));
    drawMarginBalance();
  });
  $('marginBalanceDay').addEventListener('input',event=>showMarginPoint(Number(event.target.value)));
  $('marginBalanceChart').addEventListener('pointermove',event=>{
    if(!marginView||event.pointerType==='touch')return;
    const box=$('marginBalanceChart').getBoundingClientRect();
    const x=(event.clientX-box.left)/box.width*marginView.w;
    const points=marginView.coords[0].points;
    const i=points.findIndex(point=>point.x>=x);
    showMarginPoint(i<0?points.length-1:i>0&&x-points[i-1].x<points[i].x-x?i-1:i);
  });
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(drawMarginBalance).observe($('marginBalanceChart'));
  async function loadAshare(){
    const cards=$('indices'), status=$('indexStatus');
    try{
      return await showMarketSnapshot('/api/finance/indices',status,availableQuotes,data=>{
        const codes=['sh000001','sz399001','sz399006'],names=['上证指数','深证成指','创业板指'];
        const indexQuotes=codes.map(code=>data.quotes.find(quote=>quote.code===code));
        cards.innerHTML=indexQuotes.map((quote,i)=>{
          const metrics=!quote||quote.error?'<p class="quote-error">报价暂不可用</p>':
            `<div class="index-price">${marketPrice.format(quote.price)}</div>
             <div class="index-change ${tone(quote.percent)}">${sign(quote.change)}${fmt(quote.change)} · ${dailyPct(quote.percent)}</div>
             <div class="time">${esc(quote.time||'时间暂无')}</div>`;
          return `<article class="index-card"><div class="index-name">${names[i]} <span class="code">${codes[i].slice(2)}</span></div>${metrics}</article>`;
        }).join('');
        const unavailable=indexQuotes.filter(quote=>!quote||quote.error).length;
        status.textContent=unavailable?`${unavailable} 项暂无报价`:'北京时间';
        return unavailable===0;
      });
    }catch(error){
      status.textContent='指数更新失败';
      if(!cards.querySelector('.index-card'))cards.innerHTML='<div class="empty">暂时无法获取指数。</div>';
      return false;
    }
  }

  const ashareMarketCount=new Intl.NumberFormat('zh-CN');
  const ashareMarketButtons=[...document.querySelectorAll('[data-ashare-market]')];
  const ashareAmount=(value,signed=false)=>{
    if(!Number.isFinite(value))return '—';
    const large=Math.abs(value)>=1e12;
    return (signed?sign(value):'')+fmt(value/(large?1e12:1e8),large?2:1)+(large?' 万亿元':' 亿元');
  };
  let ashareMarketView='main',ashareMarketRequest=0;
  function renderAshareMarket({distribution,turnover,turnoverSameTime,turnoverForecast}){
    const isIntraday=Boolean(
      (turnoverForecast&&turnoverForecast.status==='intraday')||
      (turnoverSameTime&&turnoverSameTime.phase&&turnoverSameTime.phase!=='closed')
    );
    const turnoverCard=$('ashareTurnoverCard'),changeCard=$('ashareTurnoverChangeCard');
    const sameCard=$('ashareTurnoverSameTimeCard'),fcCard=$('ashareTurnoverForecastCard');
    if(turnoverCard)turnoverCard.hidden=isIntraday;
    if(changeCard)changeCard.hidden=isIntraday;
    if(sameCard)sameCard.hidden=!isIntraday;
    if(fcCard)fcCard.hidden=!isIntraday;

    $('ashareTurnover').textContent=ashareAmount(turnover?.amount);
    $('ashareTurnoverDate').textContent=turnover?.date||'成交额暂不可用';

    const sameEl=$('ashareTurnoverSameTime'),sameNoteEl=$('ashareTurnoverSameTimeNote');
    if(sameEl&&sameNoteEl){
      if(turnoverSameTime&&Number.isFinite(turnoverSameTime.change)){
        sameEl.className=tone(turnoverSameTime.change);
        const pctText=Number.isFinite(turnoverSameTime.changePct)?' ('+sign(turnoverSameTime.changePct)+fmt(turnoverSameTime.changePct,1)+'%)':'';
        sameEl.textContent=ashareAmount(turnoverSameTime.change,true)+pctText;
        const nowText=Number.isFinite(turnover?.amount)?'当前 '+ashareAmount(turnover.amount)+'（截至 '+turnoverSameTime.timeLabel+'）':'截至 '+turnoverSameTime.timeLabel;
        const ratioText=Number.isFinite(turnoverSameTime.ratio)?' · 量比 '+fmt(turnoverSameTime.ratio,2):'';
        sameNoteEl.textContent=nowText+' · 上日('+turnoverSameTime.previousDate+')同期 '+ashareAmount(turnoverSameTime.previousAmount)+ratioText;
      }else{
        sameEl.className='';
        sameEl.textContent='—';
        sameNoteEl.textContent='分时同期数据暂未加载';
      }
    }

    const fcEl=$('ashareTurnoverForecast'),fcRangeEl=$('ashareTurnoverForecastRange');
    if(fcEl&&fcRangeEl){
      if(turnoverForecast&&Number.isFinite(turnoverForecast.predictedAmount)){
        fcEl.className=turnoverForecast.status==='closed'?'':tone(turnoverForecast.vsPreviousFullDayChange);
        fcEl.textContent=ashareAmount(turnoverForecast.predictedAmount);
        if(turnoverForecast.status==='closed'){
          const vsPct=Number.isFinite(turnoverForecast.vsPreviousFullDayPct)?' ('+sign(turnoverForecast.vsPreviousFullDayPct)+fmt(turnoverForecast.vsPreviousFullDayPct,1)+'%)':'';
          fcRangeEl.textContent='已收盘（实际全天） · 较上日 '+ashareAmount(turnoverForecast.vsPreviousFullDayChange,true)+vsPct;
        }else{
          const vsPct=Number.isFinite(turnoverForecast.vsPreviousFullDayPct)?' ('+sign(turnoverForecast.vsPreviousFullDayPct)+fmt(turnoverForecast.vsPreviousFullDayPct,1)+'%)':'';
          const rangeText='区间 '+ashareAmount(turnoverForecast.low)+'～'+ashareAmount(turnoverForecast.high);
          const progressText=Number.isFinite(turnoverForecast.progressPct)?' · 历史进度约 '+fmt(turnoverForecast.progressPct,1)+'%':'';
          const paceText=turnoverForecast.paceLabel?' · '+turnoverForecast.paceLabel:'';
          const earlyText=turnoverForecast.earlyWarning?' · 开盘初期波动较大':'';
          fcRangeEl.textContent=rangeText+' · 预计较上日 '+ashareAmount(turnoverForecast.vsPreviousFullDayChange,true)+vsPct+progressText+paceText+earlyText;
        }
      }else{
        fcEl.className='';
        fcEl.textContent='—';
        fcRangeEl.textContent='全天预测暂未加载';
      }
    }

    $('ashareTurnoverChange').className=tone(turnover?.change);
    $('ashareTurnoverChange').textContent=ashareAmount(turnover?.change,true);
    $('ashareTurnoverPrevious').textContent=turnover?.previousDate?'对比 '+turnover.previousDate+' 全天':'';
    $('ashareBreadthFigure').hidden=!distribution;
    $('ashareBreadthReadout').hidden=!distribution;
    if(!distribution)return;
    const {date,up,down,flat,limitUp,limitDown,bands}=distribution;
    const largest=bands.reduce((a,b)=>a.count>=b.count?a:b);
    $('ashareBreadthDate').textContent=date;
    const direction=up===down?'上涨和下跌家数相同。':(up>down?'上涨':'下跌')+'家数多于'+(up>down?'下跌':'上涨')+'。';
    $('ashareBreadthReadout').textContent=direction+' 个股最多的档位为 '+largest.label+
      (largest.direction&&!largest.label.endsWith('停')?'（%）':'')+'，共 '+ashareMarketCount.format(largest.count)+' 家。';
    $('ashareBreadthBars').innerHTML=bands.map(({label,count,direction})=>
      '<li><span class="ashare-market-bar-track '+tone(direction)+'"><strong>'+ashareMarketCount.format(count)+
        '</strong><i aria-hidden="true" style="--bar-height:'+(count?Math.max(2,count/largest.count*68):0)+
        '%"></i></span><span>'+esc(label)+'</span></li>').join('');
    $('ashareBreadthTotals').innerHTML=[['上涨',up,1],['下跌',down,-1],['平盘',flat,0],['涨停',limitUp,1],['跌停',limitDown,-1]]
      .map(([label,count,direction])=>'<div><dt>'+label+'</dt><dd class="'+tone(direction)+'">'+
        (Number.isInteger(count)?ashareMarketCount.format(count):'—')+'</dd></div>').join('');
  }

  function renderAshareRank(rows,view){
    const sectors=view==='sectors';
    $('ashareRankName').textContent=sectors?'行业板块':'股票';
    $('ashareRankExtra').textContent=sectors?'涨 / 跌家数':'最新价';
    $('ashareRankRows').innerHTML=rows.map(row=>{
      const detail=sectors?(Number.isFinite(row.up)&&Number.isFinite(row.down)?row.up+' / '+row.down:'—'):fmt(row.price);
      return '<tr><td><strong>'+esc(row.name)+'</strong>'+(sectors?'':' <small>'+esc(row.code)+'</small>')+
        '</td><td class="'+tone(row.percent)+'">'+dailyPct(row.percent)+'</td><td>'+ashareAmount(row.turnover)+'</td><td>'+detail+'</td></tr>';
    }).join('')||'<tr><td colspan="4">这个栏目暂无榜单。</td></tr>';
  }

  async function loadAshareMarket(){
    const status=$('ashareMarketStatus'),view=ashareMarketView,sequence=++ashareMarketRequest;
    const main=view==='main',isCurrent=()=>sequence===ashareMarketRequest;
    status.textContent='正在读取市场数据…';
    const coverage=data=>main?Number(Boolean(data?.distribution||data?.turnover)):(data?.rows?.length||0);
    try{
      return await showMarketSnapshot('/api/finance/a-share-market?view='+view,status,coverage,data=>{
        if(main)renderAshareMarket(data);
        else renderAshareRank(data.rows,view);
        const complete=!main||Boolean(data.distribution&&data.turnover);
        status.textContent=main?(complete?'':'部分数据暂未更新'):
          '按涨跌幅排序 · '+data.source+' · 查询于 '+snapshotDateTime.format(data.fetchedAt)+'（北京时间）';
        return complete;
      },isCurrent);
    }catch{
      if(isCurrent()){
        status.textContent='市场数据暂未加载，请刷新本栏。';
        if(!main)$('ashareRankRows').innerHTML='<tr><td colspan="4">榜单暂不可用。</td></tr>';
      }
      return false;
    }
  }

  for(const button of ashareMarketButtons)button.addEventListener('click',()=>{
    if(button.dataset.ashareMarket===ashareMarketView)return;
    ashareMarketView=button.dataset.ashareMarket;
    for(const item of ashareMarketButtons)item.setAttribute('aria-pressed',String(item===button));
    const main=ashareMarketView==='main';
    $('ashareMarketMain').hidden=!main;
    $('ashareMarketList').hidden=main;
    if(!main)$('ashareRankRows').innerHTML='<tr><td colspan="4">正在读取榜单…</td></tr>';
    void loadAshareMarket();
  });

  const ashareFearChart=$('ashareFearChart');
  const ashareFearShanghai=$('ashareFearShanghai');
  let ashareFearData=null,ashareFearView=null,ashareFearMonths=60,ashareFearDay=null;
  const fearLabel=score=>score<20?'极度恐惧':score<40?'恐惧':score<60?'中性':score<80?'贪婪':'极度贪婪';
  function selectAshareFearDay(index){
    const point=ashareFearView?.coords[0].points[index];
    if(!point)return;
    ashareFearDay=point.date;
    const shanghai=ashareFearShanghai.checked&&Number.isFinite(point.shanghaiClose)?` · 上证指数 ${marketPrice.format(point.shanghaiClose)} 点`:'';
    $('ashareFearDay').textContent=`${point.date} 收盘 · 恐贪指数 ${fmt(point.value,1)} 分 · ${fearLabel(point.value)}${shanghai}`;
    moveStateTeamCursor('ashareFear',ashareFearView,point);
  }
  function drawAshareFear(){
    const width=ashareFearChart.clientWidth;
    if(!ashareFearData||!width)return;
    const end=Date.parse(ashareFearData.latest.date),start=calendarMonthsBefore(end,ashareFearMonths);
    const points=ashareFearData.history.map(({date,score,shanghaiClose})=>({date,t:Date.parse(date),value:score,shanghaiClose}))
      .filter(point=>point.t>=start);
    const benchmark=ashareFearShanghai.checked?points.filter(point=>point.shanghaiClose>0)
      .map(point=>({t:point.t,value:point.shanghaiClose})):[];
    const background=benchmark.length>1?{color:'#6885a1',fill:false,points:benchmark}:undefined;
    ashareFearView=FundChart.svg({series:[{code:'fear-greed',color:'#247657',points}],start,end,
      low:0,high:100,background,title:`A 股恐惧与贪婪指数（左轴，0–100）${background?'与上证指数收盘（右轴，点）':''}`},width,width<650?220:250,{
      prefix:'ashareFear',referenceValue:50,formatY:value=>String(Math.round(value))
    });
    ashareFearChart.innerHTML=ashareFearView.html;
    const selected=points.findIndex(point=>point.date===ashareFearDay);
    selectAshareFearDay(selected<0?points.length-1:selected);
  }
  async function loadAshareFearGreed(){
    const status=$('ashareFearStatus');
    try{
      const data=await get('/api/finance/a-share-fear-greed');
      if(!Number.isFinite(data.latest?.score)||!data.history?.length)throw Error('恐贪指数暂不可用');
      if(!ashareFearData||ashareFearDay===ashareFearData.latest.date)ashareFearDay=data.latest.date;
      ashareFearData=data;
      const {latest,change,indexCount,stale}=data;
      status.textContent=`${latest.date} 收盘${stale?' · 部分行情待齐':''}`;
      const {momentum,breadth,drawdown,downside}=latest.components;
      const metrics=[['恐贪总分',fmt(latest.score,1),fearLabel(latest.score)+' · 较上一交易日 '+sign(change)+fmt(change,1)+' 分'],
        ['20 日动量',fmt(momentum,1)],['趋势广度',fmt(breadth,1),`${latest.aboveAverage}/${indexCount} 个指数站上 50 日均线`],
        ['60 日回撤',fmt(drawdown,1)],['20 日下行波动',fmt(downside,1)]];
      $('ashareFearMetrics').innerHTML=metrics.map(([label,value,detail])=>
        `<div class="portfolio-metric"><span>${label}</span><strong>${value}</strong>${detail?`<span>${detail}</span>`:''}</div>`).join('');
      drawAshareFear();
      return !stale;
    }catch(_){
      status.textContent=ashareFearData?'更新失败 · 显示上次收盘':'恐贪指数暂不可用';
      return false;
    }
  }
  $('ashareFearRanges').addEventListener('click',event=>{
    const button=event.target.closest('[data-fear-months]');
    if(!button)return;
    ashareFearMonths=Number(button.dataset.fearMonths);
    for(const option of $('ashareFearRanges').querySelectorAll('button'))option.setAttribute('aria-pressed',String(option===button));
    drawAshareFear();
  });
  ashareFearShanghai.addEventListener('change',drawAshareFear);
  for(const type of ['pointermove','pointerdown'])ashareFearChart.addEventListener(type,event=>{
    selectStateTeamChartPoint(event,ashareFearView,selectAshareFearDay);
  });
  ashareFearChart.addEventListener('keydown',event=>{
    if(!ashareFearView||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const points=ashareFearView.coords[0].points,current=points.findIndex(point=>point.date===ashareFearDay);
    const next=event.key==='Home'?0:event.key==='End'?points.length-1:current+(event.key==='ArrowLeft'?-1:1);
    selectAshareFearDay(Math.max(0,Math.min(next,points.length-1)));
  });
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(drawAshareFear).observe(ashareFearChart);

  let vixData=null;
  const vixTime=new Intl.DateTimeFormat('sv-SE',{
    timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'
  });
  function drawVix(){
    const chart=$('vixChart'),width=chart.clientWidth;
    if(!vixData||!width)return;
    const points=vixData.history.map(({date,close})=>({date,t:Date.parse(date),value:close}));
    if(points.length<2){
      chart.innerHTML='<div class="empty">历史收盘暂不可用</div>';
      return;
    }
    const values=points.map(point=>point.value);
    const low=Math.min(...values),high=Math.max(...values),padding=Math.max(.5,(high-low)*.1);
    chart.innerHTML=FundChart.svg({
      series:[{code:'vix',color:'#af6038',points}],start:points[0].t,end:points.at(-1).t,
      low:Math.max(0,low-padding),high:high+padding,title:'VIX 最近 60 个交易日收盘走势'
    },width,210,{prefix:'vix',formatY:value=>fmt(value,1)}).html;
  }
  async function loadVix(){
    const status=$('vixStatus');
    try{
      vixData=await get('/api/finance/vix');
      const {date,time,price,change,percent,historyStale}=vixData;
      $('vixPriceLabel').textContent=time?'最新点位（延迟）':'最近收盘点位';
      $('vixPrice').textContent=fmt(price)+' 点';
      const changeLabel=$('vixChange');
      changeLabel.textContent=Number.isFinite(change)?sign(change)+fmt(change)+' 点 · '+dailyPct(percent):'—';
      changeLabel.className=tone(change);
      status.textContent='美东 '+(time?vixTime.format(new Date(time)):date)+(historyStale?' · 历史暂未更新':'');
      drawVix();
      return true;
    }catch(_){
      status.textContent=vixData?'更新失败 · 显示上次行情':'VIX 行情暂不可用';
      return false;
    }
  }
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(drawVix).observe($('vixChart'));

  let usDashboard;
  const usBreadthDay=$('usBreadthDay');
  const usDashboardDateTime=new Intl.DateTimeFormat('sv-SE',{
    timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  });
  const usDashboardMetric=(label,value,change=0)=>`<div class="portfolio-metric"><span>${esc(label)}</span><strong class="${tone(change)}">${esc(value)}</strong></div>`;
  const contributionPoints=value=>Number.isFinite(value)?sign(value)+fmt(value)+' 个百分点':'—';

  function drawUsBreadth(){
    const comparison=usDashboard?.comparison,chart=$('usBreadthChart');
    if(!comparison||!chart.clientWidth)return;
    const {history}=comparison;
    const series=[['cap','#ac672c'],['equal','#176c67']].map(([field,color],i)=>({
      code:field,color,points:history.map(row=>({date:row.date,t:Date.parse(row.date),value:row[field]/history[0][field]*100})),
      label:comparison.labels[i],
    }));
    const values=series.flatMap(item=>item.points.map(row=>row.value));
    const low=Math.min(...values),high=Math.max(...values),padding=Math.max(.3,(high-low)*.10);
    chart.innerHTML=FundChart.svg({series,start:series[0].points[0].t,end:series[0].points.at(-1).t,
      low:low-padding,high:high+padding,title:'标普 500 与等权版近 60 个交易日走势'
    },chart.clientWidth,230,{prefix:'us-breadth',formatY:value=>fmt(value,1)}).html;
  }

  function readUsBreadthDay(){
    const comparison=usDashboard?.comparison;
    if(!comparison)return;
    const {history,labels}=comparison,row=history[Number(usBreadthDay.value)];
    const base=history[0];
    $('usBreadthReadout').textContent=row.date+' · '+labels[0]+' '+dailyPct((row.cap/base.cap-1)*100)+
      ' · '+labels[1]+' '+dailyPct((row.equal/base.equal-1)*100);
  }

  function renderUsDashboard({comparison,breadth,contributions},selectedDate){
    const dates=[];
    if(comparison)dates.push('对照收盘 '+comparison.history.at(-1).date);
    if(breadth)dates.push('广度行情 '+breadth.time.slice(0,16)+' 美东');
    $('usBreadthStatus').textContent=dates.join(' · ')||'市场数据暂不可用';
    const hasCompleteCounts=breadth&&breadth.quoted===breadth.total;
    const counts=breadth?[['上涨',breadth.up,breadth.up],['下跌',breadth.down,-breadth.down],['平盘',breadth.flat,0]].map(
      ([label,value,change])=>usDashboardMetric(label+(hasCompleteCounts?'':'（已覆盖）'),value+' 只',change)).join(''):'';
    $('usBreadthMetrics').innerHTML=counts+(comparison?comparison.labels.map((label,i)=>
      usDashboardMetric(label+' 日涨跌',dailyPct(comparison.daily[i]),comparison.daily[i])).join(''):'');
    $('usBreadthNote').textContent=(breadth?
      `按 SPY ${breadth.holdingsDate} 的成分逐只统计，同交易日报价覆盖 ${breadth.quoted}/${breadth.total} 只。`:'个股涨跌家数暂不可用。')+
      (comparison?' 两条收盘曲线以首日为 100。':' 收盘对照曲线暂不可用。');
    $('usBreadthScrub').hidden=!comparison;
    if(comparison){
      $('usBreadthCapLabel').textContent=comparison.labels[0];
      $('usBreadthEqualLabel').textContent=comparison.labels[1];
      usBreadthDay.max=comparison.history.length-1;
      const selected=comparison.history.findIndex(row=>row.date===selectedDate);
      usBreadthDay.value=selected>=0?selected:usBreadthDay.max;
      readUsBreadthDay();
      drawUsBreadth();
    }else $('usBreadthChart').textContent='';

    $('nasdaqContributionsStatus').textContent=contributions?
      '行情 '+contributions.time.slice(0,16)+' 美东 · 权重 '+contributions.holdingsDate:'纳指贡献数据暂不可用';
    $('nasdaqContributionsMetrics').innerHTML=contributions?
      usDashboardMetric('覆盖成分贡献合计',contributionPoints(contributions.sum),contributions.sum)+
      usDashboardMetric(contributions.partial?'头部成分行情':'成分行情覆盖',`${contributions.quoted}/${contributions.total} 只`)+
      usDashboardMetric('权重覆盖',fmt(contributions.coveredWeight,1)+'%'):'';
    const contributionRows=contributions?[[contributions.gainers,'拉升'],[contributions.losers,'拖累']].flatMap(([rows,kind])=>
      rows.map(row=>`<tr><td>${kind}</td><td>${esc(row.symbol)} · ${esc(row.name)}</td><td>${fmt(row.weight,2)}%</td>
        <td class="${tone(row.change)}">${dailyPct(row.change)}</td><td class="${tone(row.contribution)}">${contributionPoints(row.contribution)}</td></tr>`)):[];
    $('nasdaqContributionsTable').hidden=!contributionRows.length;
    $('nasdaqContributionsRows').innerHTML=contributionRows.join('');
    $('nasdaqContributionsNote').textContent=contributions?
      `以成分股权重乘当日涨跌幅估算。${contributions.partial?'当前仅覆盖可获取权重的头部成分。':''}合计可与指数实际涨跌不同。`:'按成分股权重乘以当日涨跌幅估算。';

  }

  function renderUsEvents({events}){
    const eventRows=events?.rows??[];
    $('usWeekAheadStatus').textContent=eventRows.length?'北京时间 · '+events.from+' 至 '+events.to:
      events?.complete?'未来 7 天暂无所跟踪的事件':'未来 7 天日历暂未齐全';
    $('usWeekAheadTable').hidden=!eventRows.length;
    $('usWeekAheadRows').innerHTML=eventRows.map(row=>{
      const stamp=row.time?usDashboardDateTime.format(row.time):'';
      const when=stamp?stamp.slice(11)+(row.session?' · '+row.session:''):row.session||'时间待公布';
      return `<tr><td>${esc(stamp.slice(0,10)||row.date)}</td><td>${esc(when)}</td><td>${esc(row.title)}</td></tr>`;
    }).join('');
    const earnings=events?.earnings;
    const earningsNote=earnings?.complete&&earnings.count===0?` 已核对 ${earnings.tracked} 只主要权重股，这 7 天暂无已公布的财报。`:'';
    $('usWeekAheadNote').textContent=(events?.coverage?.length?'待更新 · '+events.coverage.join('、')+'。 ':'')+earningsNote+
      '财报时点以公司公告为准。只公布盘前或盘后时，表中保留美东报告日并标明时段。';
    return !!events?.complete;
  }

  async function loadUsDashboard(){
    try{
      const selectedDate=usBreadthDay.value!==usBreadthDay.max
        ?usDashboard?.comparison?.history[Number(usBreadthDay.value)]?.date:null;
      const statuses=['usBreadthStatus','nasdaqContributionsStatus'].map($);
      return await showMarketSnapshot('/api/finance/us-dashboard?part=market',statuses,data=>
        [data?.comparison,data?.breadth,data?.contributions].filter(Boolean).length,data=>{
          usDashboard=data;
          renderUsDashboard(data,selectedDate);
          return !!(data.comparison||data.breadth||data.contributions);
        });
    }catch(_){
      for(const id of ['usBreadthStatus','nasdaqContributionsStatus']){
        $(id).textContent=usDashboard?'更新失败 · 显示上次数据':'数据暂不可用，请刷新重试';
      }
      return false;
    }
  }
  async function loadUsCalendar(){
    const status=$('usWeekAheadStatus');
    try{
      return await showMarketSnapshot('/api/finance/us-dashboard?part=events',status,
        data=>data?.events?.complete?2:data?.events?.rows?.length?1:0,renderUsEvents);
    }catch(error){
      status.textContent=error.message;
      return false;
    }
  }
  usBreadthDay.addEventListener('input',readUsBreadthDay);
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(drawUsBreadth).observe($('usBreadthChart'));

  const usEtfs=[
    ['SOXX','半导体'],['XLF','金融'],['XLE','能源'],['XLY','可选消费'],['XBI','生物科技'],['XAR','航空航天与军工'],
  ];
  async function loadUsPreview(){
    const cards=$('usPreview'),status=$('usPreviewStatus');
    try{
      const {themes}=await get('/api/finance/us-themes');
      const quotes=new Map(themes.flatMap(theme=>theme.quotes).map(quote=>[quote.symbol,quote]));
      let unavailable=0;
      cards.innerHTML=usEtfs.map(([symbol,name])=>{
        const quote=quotes.get(symbol);
        if(!quote)unavailable++;
        return `<article class="board-etf"><b>${name}</b><small>${symbol}</small>
          <strong class="${tone(quote?.change)}">${dailyPct(quote?.change)}</strong>
          <small>${esc(quote?.time||'报价暂不可用')}</small></article>`;
      }).join('');
      status.textContent=unavailable?`${unavailable} 项暂无报价`:'常规交易 · 美东时间';
      return unavailable===0;
    }catch(error){
      status.textContent='ETF 更新失败';
      if(!cards.querySelector('.board-etf'))cards.innerHTML='<div class="empty">暂时无法获取 ETF 行情。</div>';
      return false;
    }
  }

  const aikoChart=$('aikoChart'),aikoTape=$('aikoTape'),hasAiko=Boolean($('aiko'));
  const aikoRanges=[...($('aikoRanges')?.querySelectorAll('button')??[])];
  const aikoTapeModes=[...($('aikoTapeModes')?.querySelectorAll('button')??[])];
  const aikoColors=AikoAnalysis.colors;
  const aikoAmount=value=>Number.isFinite(value)?fmt(value/1e8)+' 亿':'—';
  const aikoVolume=value=>Number.isFinite(value)?fmt(value/1e4,1)+' 万股':'—';
  const aikoChangeFromClose=(price,previous)=>previous>0&&Number.isFinite(price)?(price/previous-1)*100:null;
  const aikoSeries=keys=>keys.map((key,i)=>({key,color:aikoColors[i]}));
  const aikoOverlays={EMA:['EMA12','EMA26'],BOLL:['UPPER','BOLL','LOWER'],none:[]};
  const aikoIndicators={
    MACD:['DIF','DEA','MACD'],KDJ:['K','D','J'],RSI:['RSI6','RSI12','RSI24'],OBV:['OBV'],
    WR:['WR'],ATR:['ATR'],DMI:['PDI','MDI','ADX'],CCI:['CCI'],none:[]
  };
  const aikoGuides={MACD:[0],KDJ:[20,80],RSI:[30,70],WR:[-80,-20],CCI:[-100,100]};
  let aikoArchive,aikoDaily=[],aikoFactors=[],aikoQuote=null,aikoTapeData=null,aikoSessions=1,aikoMonths=3;

  function klineNavigator(box,cursor,toolbar){
    toolbar.append(document.getElementById('klineNavigationTemplate').content.cloneNode(true));
    const controls=[...toolbar.querySelectorAll('[data-kline-action]')];
    const stage=toolbar.closest('.kline-stage'),fullscreen=toolbar.querySelector('[data-kline-fullscreen]');
    const range=toolbar.querySelector('output'),message=toolbar.querySelector('[data-kline-message]');
    const pointers=new Map();
    let data=null,windowCache=null,first=0,count=0,visible=false,frame=0,gesture=null,olderRequest=null,dialog=null;
    const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
    const minCount=()=>Math.min(Math.max(1,data.initialCount),6,data.rows.length);
    const fraction=x=>{
      const rect=box.getBoundingClientRect();
      return clamp((x-rect.left)/Math.max(1,rect.width),0,1);
    };

    function paint(){
      frame=0;
      if(!visible||!data||!box.clientWidth)return;
      const start=Math.floor(first),end=Math.ceil(first+count);
      if(windowCache?.data!==data||windowCache.start!==start||windowCache.end!==end){
        const rows=data.rows.slice(start,end);
        windowCache={data,start,end,rows,panels:data.panels(rows)};
      }
      const {rows,panels}=windowCache;
      const height=dialog?.open?box.clientHeight:clamp(box.clientWidth*.43+240,385,640);
      const viewport={count,shift:first-start,clipId:box.id+'-limit'};
      const lastVisible=Math.floor(count+viewport.shift-.5);
      cursor.draw(rows,AikoAnalysis.fitPanels(panels,height),(row,i)=>data.describe(row,start+i),undefined,lastVisible,viewport);
      const rangeText=rows.length?`${rows[0].from??rows[0].date} 至 ${rows.at(-1).date} · ${count} 根`:'';
      if(range.textContent!==rangeText)range.textContent=rangeText;
      controls[0].disabled=count<=minCount();
      controls[1].disabled=count>=data.rows.length&&!data.older;
      controls[2].disabled=fullscreen.disabled=!rows.length;
    }

    function toggleFullscreen(){
      if(dialog?.open){dialog.close();return;}
      dialog=document.createElement('dialog');
      dialog.className='kline-fullscreen';
      dialog.setAttribute('aria-label','全屏 K 线');
      stage.after(dialog);
      dialog.append(stage);
      dialog.addEventListener('close',()=>{
        dialog.before(stage);
        dialog.remove();
        dialog=null;
        fullscreen.textContent='全屏';
        fullscreen.setAttribute('aria-pressed','false');
        if(visible)fullscreen.focus({preventScroll:true});
        if(!frame)frame=requestAnimationFrame(paint);
      },{once:true});
      dialog.showModal();
      fullscreen.textContent='退出全屏';
      fullscreen.setAttribute('aria-pressed','true');
      fullscreen.focus({preventScroll:true});
      if(!frame)frame=requestAnimationFrame(paint);
    }
    fullscreen.addEventListener('click',toggleFullscreen);
    window.addEventListener('hashchange',()=>dialog?.close());

    function requestOlder(){
      if(!data?.older||olderRequest)return;
      const key=data.key;
      message.textContent='正在加载更早的 K 线…';
      const request=Promise.resolve().then(data.older);
      olderRequest=request;
      request.then(added=>{
        if(data?.key===key)message.textContent=added?'':'已到可用历史起点';
      },()=>{
        if(data?.key===key)message.textContent='更早行情暂未加载，可继续向前拖动重试';
      }).finally(()=>{if(olderRequest===request)olderRequest=null;});
    }

    function setWindow(start,size,loadEarlier=false){
      if(!data?.rows.length)return;
      const nextCount=clamp(Math.round(size),minCount(),data.rows.length);
      const nextFirst=clamp(start,0,data.rows.length-nextCount);
      if(nextFirst!==first||nextCount!==count){
        first=nextFirst;
        count=nextCount;
        if(!frame)frame=requestAnimationFrame(paint);
      }
      if(loadEarlier&&start<=0)requestOlder();
    }

    function zoom(factor,anchor){
      const size=clamp(Math.round(count*factor),minCount(),data.rows.length);
      setWindow(first+(count-size)*anchor,size,factor>1);
    }
    function reset(){
      if(!data)return;
      const size=Math.max(1,Math.min(data.initialCount,data.rows.length));
      setWindow(data.rows.length-size,size);
    }
    function viewportAction(action){
      if(!data?.rows.length)return;
      if(action==='reset'){reset();return;}
      zoom(action==='in'? .75 : 1.33,first+count>=data.rows.length?1:.5);
    }

    for(const control of controls)control.addEventListener('click',()=>viewportAction(control.dataset.klineAction));
    box.addEventListener('wheel',event=>{
      if(!visible||!data?.rows.length)return;
      event.preventDefault();
      if(Math.abs(event.deltaX)>Math.abs(event.deltaY)){
        const shift=event.deltaX*count/Math.max(1,box.clientWidth);
        setWindow(first+(Math.sign(shift)*Math.max(1,Math.abs(shift))),count,shift<0);
        return;
      }
      const unit=event.deltaMode===1?16:event.deltaMode===2?180:1;
      const factor=Math.exp(clamp(event.deltaY*unit,-300,300)/420);
      zoom(factor,fraction(event.clientX));
    },{passive:false});
    box.addEventListener('dblclick',()=>{if(visible)reset();});
    box.addEventListener('keydown',event=>{
      if(!visible||!data?.rows.length)return;
      if(['+','=','-'].includes(event.key)){
        event.preventDefault();
        viewportAction(event.key==='-'?'out':'in');
      }else if(event.shiftKey&&['ArrowLeft','ArrowRight'].includes(event.key)){
        event.preventDefault();
        const older=event.key==='ArrowLeft';
        setWindow(first+(older?-1:1)*Math.ceil(count/4),count,older);
      }
    });

    function startGesture(){
      const [a,b]=pointers.values();
      if(a===undefined){gesture=null;return;}
      const pinching=b!==undefined;
      gesture={x:a.x,first,count,distance:pinching?Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)):null,
        anchor:pinching?first+fraction((a.x+b.x)/2)*count:null};
    }
    box.addEventListener('pointerdown',event=>{
      if(!visible||!data?.rows.length||event.button!==0||pointers.size>=2)return;
      pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
      box.setPointerCapture?.(event.pointerId);
      startGesture();
      if(pointers.size===2)box.classList.add('is-kline-dragging');
    });
    box.addEventListener('pointermove',event=>{
      if(!pointers.has(event.pointerId)||!gesture)return;
      pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
      const [a,b]=pointers.values();
      if(b!==undefined){
        const distance=Math.max(1,Math.hypot(a.x-b.x,a.y-b.y));
        const size=clamp(Math.round(gesture.count*gesture.distance/distance),minCount(),data.rows.length);
        setWindow(gesture.anchor-size*fraction((a.x+b.x)/2),size,size>gesture.count);
      }else{
        const moved=a.x-gesture.x;
        if(Math.abs(moved)<4&&!box.classList.contains('is-kline-dragging'))return;
        box.classList.add('is-kline-dragging');
        setWindow(gesture.first-moved*gesture.count/Math.max(1,box.clientWidth),gesture.count,moved>0);
      }
    });
    function release(event){
      if(!pointers.delete(event.pointerId))return;
      if(!pointers.size)box.classList.remove('is-kline-dragging');
      startGesture();
    }
    for(const type of ['pointerup','pointercancel','lostpointercapture'])box.addEventListener(type,release);

    return {
      show(value){
        visible=value;
        toolbar.hidden=!value;
        box.classList.toggle('kline-interactive',value);
        if(!value){
          dialog?.close();
          pointers.clear();
          gesture=null;
          box.classList.remove('is-kline-dragging');
        }
      },
      draw(rows,options,panels,describe){
        const keep=data?.key===options.key&&count>0, follow=keep&&first+count>=data.rows.length;
        const offset=first-Math.floor(first);
        const anchor=keep?data.rows[Math.floor(first)]?.date:null;
        if(data?.key!==options.key){
          message.textContent='';
          olderRequest=null;
          pointers.clear();
          gesture=null;
          box.classList.remove('is-kline-dragging');
        }
        count=Math.min(rows.length,keep?count:Math.max(1,options.initialCount));
        const index=anchor?rows.findIndex(row=>row.date>=anchor):0;
        first=keep&&!follow?clamp(index+offset,0,rows.length-count):rows.length-count;
        data={...options,rows,panels,describe};
        if(gesture)startGesture();
        this.show(true);
        if(frame)cancelAnimationFrame(frame);
        paint();
      }
    };
  }

  function aikoCursor(box,readout){
    let view=null,rows=[],index=-1,describe,line=null,svg=null,pointerFrame=0,latestPointer;
    function choose(next){
      if(!view||!line)return;
      const chosen=Math.min(rows.length-1,Math.max(0,next));
      if(chosen===index)return;
      index=chosen;
      const cx=Math.max(view.left,Math.min(view.rightEdge,view.x(index)));
      line.setAttribute('x1',cx);
      line.setAttribute('x2',cx);
      line.setAttribute('visibility','visible');
      const description=describe(rows[index],index);
      if(readout.textContent!==description)readout.textContent=description;
    }
    const pointer=event=>{
      if(!view||!svg)return;
      const marker=event.target.closest('[data-chart-marker]');
      if(marker)return choose(Number(marker.getAttribute('data-chart-marker')));
      const rect=svg.getBoundingClientRect();
      if(rect.width)choose(Math.floor(((event.clientX-rect.left)*view.width/rect.width-view.left)/view.step+view.shift));
    };
    box.addEventListener('pointermove',event=>{
      if(box.classList.contains('is-kline-dragging'))return;
      latestPointer=event;
      if(!pointerFrame)pointerFrame=requestAnimationFrame(()=>{
        pointerFrame=0;
        if(!box.classList.contains('is-kline-dragging'))pointer(latestPointer);
      });
    });
    box.addEventListener('pointerdown',pointer);
    box.addEventListener('keydown',event=>{
      if(!view||event.shiftKey||!['Home','End','ArrowLeft','ArrowRight'].includes(event.key))return;
      event.preventDefault();
      choose({Home:0,End:rows.length-1,ArrowLeft:index-1,ArrowRight:index+1}[event.key]);
    });
    return {
      draw(next,panels,formatter,labels,initial=next.length-1,viewport){
        if(!box.clientWidth)return;
        rows=next;
        describe=formatter;
        view=rows.length?AikoAnalysis.layout(rows,box.clientWidth,panels,labels,viewport):null;
        if(!view){
          box.innerHTML='<div class="empty">此区间暂无交易数据</div>';
          readout.textContent='';
          return;
        }
        box.innerHTML=view.html;
        svg=box.firstElementChild;
        line=svg.querySelector('[data-cursor]');
        index=-1;
        choose(initial);
      }
    };
  }

  const aikoDailyCursor=hasAiko?aikoCursor(aikoChart,$('aikoReadout')):null;
  const aikoKline=hasAiko?klineNavigator(aikoChart,aikoDailyCursor,$('aikoKlineNavigation')):null;
  const aikoTapeCursor=hasAiko?aikoCursor(aikoTape,$('aikoTapeReadout')):null;
  const aikoMinutes=[
    ...Array.from({length:121},(_,i)=>570+i),
    ...Array.from({length:121},(_,i)=>780+i)
  ].map(min=>String(Math.floor(min/60)).padStart(2,'0')+':'+String(min%60).padStart(2,'0'));

  function drawAikoTape(){
    if(!aikoTapeData)return;
    const sessions=aikoTapeData.days.slice(-aikoSessions);
    const rows=sessions.flatMap(({date,points,closeMinute=960})=>{
      const ticks=new Map(points.map(point=>[point[0],point]));
      let reference=points[0][1];
      return aikoMinutes.map((time,i)=>{
        const tick=ticks.get(time);
        const point={date,time,close:tick?.[1]??null,average:tick?.[2]??null,
          volume:tick?.[3]??null,reference,breakBefore:i===0||i===121};
        if(tick)reference=tick[1];
        return point;
      });
    });
    const labels=aikoSessions===1?[[0,'09:30'],[120,'11:30 / 13:00'],[241,'15:00']]
      :sessions.map(({date},i)=>[i*aikoMinutes.length,date.slice(5)]);
    const latest=rows.findLastIndex(row=>row.close!==null);
    const wide=aikoTape.clientWidth>600;
    aikoTapeCursor.draw(rows,[
      {height:wide?210:160,series:[{key:'close',color:'#176c67',cumulative:true},{key:'average',color:'#b57413',cumulative:true}]},
      {height:64,series:[{key:'volume',bar:true}],zero:true,format:value=>fmt(value/1e4,1)+'万'}
    ],point=>{
      const time=`${point.date} ${point.time}`;
      if(point.close===null)return `${time} · 暂无成交数据`;
      const change=aikoQuote?.time.slice(0,10)===point.date?aikoChangeFromClose(point.close,aikoQuote.previous):null;
      const changeText=change===null?'':` · 涨跌幅 ${dailyPct(change)}`;
      return `${time} · 价格 ${fmt(point.close)}${changeText} · 均价 ${fmt(point.average)} · 成交 ${aikoVolume(point.volume)}`;
    },labels,latest);
  }

  function setAikoDates(){
    if(!aikoDaily.length)return;
    const first=aikoDaily[0][0],last=aikoDaily.at(-1)[0];
    for(const id of ['aikoDateStart','aikoDateEnd']){
      $(id).min=first;
      $(id).max=last;
    }
    if(aikoMonths===null)return;
    $('aikoDateStart').value=aikoMonths==='all'?first:new Date(calendarMonthsBefore(Date.parse(last),aikoMonths)).toISOString().slice(0,10);
    $('aikoDateEnd').value=last;
  }

  function averageCoverageNote(series,rows){
    const missing=series.filter(({key})=>!rows.some(row=>Number.isFinite(row[key]))).map(({key})=>key);
    return missing.length?' · 历史不足 '+missing.join('、'):'';
  }

  const aikoAverageControls=$('aikoMovingAverages');
  if(hasAiko)movingAverages.mount(aikoAverageControls,drawAiko);
  function drawAiko(){
    const overlayMode=$('aikoOverlay').value;
    aikoAverageControls.hidden=overlayMode!=='MA';
    if(!aikoDaily.length||!aikoChart.clientWidth)return;
    const mode=$('aikoAdjustment').value,period=$('aikoPeriod').value;
    let start=$('aikoDateStart').value,end=$('aikoDateEnd').value;
    if(start>end)[start,end]=[end,start];
    const daily=AikoAnalysis.bars(aikoDaily,aikoFactors,mode).filter(row=>row.date<=end);
    // Weeks and months use only sessions through the selected end date.
    const averages=overlayMode==='MA'?movingAverages.series():[];
    const rows=AikoAnalysis.indicators(AikoAnalysis.aggregate(daily,period),averages.map(line=>line.period),daily);
    const initialCount=rows.filter(row=>row.date>=start).length;
    const overlay=overlayMode==='MA'?averages:aikoSeries(aikoOverlays[overlayMode]);
    const indicator=$('aikoIndicator').value;
    const selected=aikoSeries(aikoIndicators[indicator]).map(item=>({...item,bar:item.key==='MACD'}));
    const legend=[...overlay,{key:'成交量',color:'#768b97'},...selected];
    $('aikoKlineLegend').innerHTML=legend.map(({key,color})=>`<span style="--series-color:${color}">${key}</span>`).join('')+averageCoverageNote(averages,rows);
    const panels=[
      {height:aikoChart.clientWidth>600?266:210,candle:true,series:overlay},
      {height:72,series:[{key:'volume',bar:true}],zero:true,format:value=>fmt(value/1e4,0)+'万'}
    ];
    if(selected.length)panels.push({height:110,series:selected,zero:indicator==='MACD',
      levels:(aikoGuides[indicator]??[]).map(value=>({value})),
      format:indicator==='OBV'?value=>fmt(value/1e8,1)+'亿':undefined});
    const key=period+':'+(aikoMonths??start+':'+end);
    aikoKline.draw(rows,{key,initialCount},()=>panels,(row,i)=>{
      const previous=rows[i-1]?.close;
      const change=previous>0?' · 涨跌 '+dailyPct((row.close/previous-1)*100):'';
      const label=row.from&&row.from!==row.date?`${row.from} 至 ${row.date}`:row.date;
      const signals=[...overlay,...selected].map(({key})=>`${key} ${key==='OBV'?aikoVolume(row[key]):fmt(row[key])}`).join(' · ');
      return `${label} · 开 ${fmt(row.open)} · 高 ${fmt(row.high)} · 低 ${fmt(row.low)} · 收 ${fmt(row.close)}${change} · 量 ${aikoVolume(row.volume)}${signals?' · '+signals:''}`;
    });
  }

  function chipDistributionSvg(info,formatPrice,title,markerLabel){
    const w=520,h=286,left=52,top=15,usable=255;
    const max=Math.max(...info.dist.map(row=>row.weight),.0001);
    const bins=info.dist.slice().reverse();
    const hs=usable/bins.length;
    const bars=bins.map(({price,weight},i)=>{
      const y=top+i*hs,width=weight/max*(w-left-14),color=price<=info.close?'#c43843':'#087b63';
      const axis=i%9===0||i===bins.length-1
        ?`<text x="${left-6}" y="${y+5}" text-anchor="end" fill="#607483">${formatPrice(price)}</text>`:'';
      return axis+`<rect x="${left}" y="${y}" width="${width}" height="${hs-1}" fill="${color}" opacity=".8"><title>${formatPrice(price)} 元 · ${(weight*100).toFixed(2)}%</title></rect>`;
    }).join('');
    const marker=top+bins.reduce((best,bin,i)=>Math.abs(bin.price-info.close)<Math.abs(bins[best].price-info.close)?i:best,0)*hs+hs/2;
    return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}" font-size="12">${bars}<line x1="${left}" y1="${marker}" x2="${w-12}" y2="${marker}" stroke="#253c4b" stroke-dasharray="5 4"/><text x="${w-14}" y="${Math.max(marker-5,12)}" text-anchor="end" fill="#253c4b">${markerLabel} ${formatPrice(info.close)} 元</text></svg>`;
  }

  function drawAikoChips(){
    if(!aikoDaily.length||!aikoQuote?.floatShares)return;
    const {fmt:label}=AikoAnalysis;
    const rows=AikoAnalysis.bars(aikoDaily.slice(-240),aikoFactors,'qfq');
    const info=AikoAnalysis.chips(rows,aikoQuote.floatShares);
    if(!info)return;
    $('aikoChipStatus').textContent=`${rows.at(-1).date} · 前复权成本（元） · ${info.count} 个交易日`;
    $('aikoChipMetrics').innerHTML=[
      ['获利筹码',label(info.profit)+'%'],['估算平均成本',label(info.meanCost)+' 元'],
      ['70% 成本区间',info.band70.map(value=>label(value)).join('–')],['90% 成本区间',info.band90.map(value=>label(value)).join('–')]
    ].map(([key,value])=>`<div class="portfolio-metric"><span>${key}</span><strong>${value}</strong></div>`).join('');
    $('aikoChips').innerHTML=chipDistributionSvg(info,label,'爱旭股份估算持仓成本分布','收盘');
  }

  async function loadAikoHistory(){
    const status=$('aikoHistoryStatus');
    try{
      const [archive,update]=await Promise.all([
        aikoArchive??get('/api/finance/aiko/archive'),
        get('/api/finance/aiko/history?detail=1')
      ]);
      if(archive.history.length<2||update.bars.at(-1)?.[0]<(aikoDaily.at(-1)?.[0]??''))throw new Error('日线未更新');
      aikoArchive=archive;
      aikoFactors=update.factors;
      const rows=new Map([...archive.history,...update.bars].map(row=>[row[0],row]));
      // On current-day historical-only previews, leave the last session off until it closes.
      const through=update.bars.at(-1)?.[0];
      aikoDaily=[...rows.values()].filter(row=>!through||row[0]<=through).sort(([a],[b])=>a.localeCompare(b));
      status.textContent=`${aikoDaily[0][0]} 至 ${aikoDaily.at(-1)[0]}${update.stale?' · 日线暂未更新':''}`;
      setAikoDates();
      drawAiko();
      drawAikoChips();
      return !update.stale;
    }catch(_){
      status.textContent=aikoDaily.length?`日线暂未更新 · 显示至 ${aikoDaily.at(-1)[0][0]}`:'日线暂不可用';
      if(!aikoDaily.length)aikoChart.textContent='稍后可点击「刷新本栏」重试。';
      return false;
    }
  }

  async function loadAikoQuote(){
    const status=$('aikoQuoteStatus');
    try{
      const quote=await get('/api/finance/aiko/quote');
      if(!Number.isFinite(quote.price)||!quote.time||quote.time<(aikoQuote?.time??''))throw new Error('报价未更新');
      const change=quote.percent??aikoChangeFromClose(quote.price,quote.previous);
      const fields={
        aikoPrice:fmt(quote.price),aikoOpen:fmt(quote.open),aikoPrevious:'昨收 '+fmt(quote.previous),
        aikoHigh:fmt(quote.high),aikoLow:'最低 '+fmt(quote.low),aikoChange:dailyPct(change),
        aikoTapeChange:dailyPct(change),aikoTapeQuoteTime:quote.time+' · 北京时间',
        aikoAmount:Number.isFinite(quote.amount)?aikoAmount(quote.amount)+'元':'—',aikoVolume:aikoVolume(quote.volume),
        aikoCap:Number.isFinite(quote.marketCap)?fmt(quote.marketCap)+' 亿元':'—',
        aikoTurnover:Number.isFinite(quote.turnover)?'换手 '+fmt(quote.turnover)+'%':'—',
        aikoPe:quote.pe>0?fmt(quote.pe):quote.pe<0?'亏损':'—',aikoPb:'市净率 '+fmt(quote.pb)
      };
      for(const [id,value] of Object.entries(fields))$(id).textContent=value;
      $('aikoChange').className=$('aikoTapeChange').className=tone(change);
      aikoQuote=quote;
      status.textContent=`行情时间 ${quote.time}`;
      drawAikoChips();
      return true;
    }catch(_){
      status.textContent=aikoQuote?.time?`报价暂未更新 · 显示 ${aikoQuote.time}`:'报价暂不可用';
      $('aikoTapeQuoteTime').textContent=aikoQuote?`上次报价 ${aikoQuote.time} · 北京时间`:'报价暂不可用';
      return false;
    }
  }

  async function loadAikoTape(){
    const status=$('aikoTapeStatus');
    try{
      const data=await get('/api/finance/aiko/intraday');
      const latest=data.days.at(-1);
      if(!latest)throw new Error('暂无分时');
      aikoTapeData=data;
      status.textContent=`${latest.date} ${latest.points.at(-1)[0]}${data.stale?' · 暂未更新':''}`;
      drawAikoTape();
      return !data.stale;
    }catch(_){
      status.textContent=aikoTapeData?'分时暂未更新':'分时暂不可用';
      return false;
    }
  }

  async function loadAikoFlows(){
    const status=$('aikoFlowsStatus');
    try{
      const {rows,stale}=await get('/api/finance/aiko/flows');
      status.textContent=`截至 ${rows.at(-1)[0]}${stale?' · 最近可用数据':''}`;
      $('aikoFlowsRows').innerHTML=rows.slice(-10).reverse().map(([date,main,small,medium,big,extra])=>
        `<tr><th scope="row">${esc(date)}</th>${[main,extra,big,medium,small].map(value=>`<td class="${tone(value)}">${sign(value)}${fmt(value/1e8)}</td>`).join('')}</tr>`).join('');
      return !stale;
    }catch(_){status.textContent='资金流向暂未更新';return false;}
  }

  const aikoNewsLabels={company:'官网动态',media:'媒体报道',notice:'公司公告'};
  let aikoNewsItems=[],aikoNewsKind='all',aikoNewsLimit=10,aikoImportantNewsLimit=6;
  function aikoNewsRow({title,url,publishedAt,kind,importantTopic},showTopic=false){
    const topic=showTopic?`<span class="aiko-news-topic">${esc(importantTopic)}</span> · `:'';
    return `<li><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(title)} <span aria-hidden="true">↗</span></a>
      <small>${topic}<time datetime="${esc(publishedAt.includes(' ')?publishedAt.replace(' ','T')+'+08:00':publishedAt)}">${esc(publishedAt)}</time> · ${esc(aikoNewsLabels[kind])}</small></li>`;
  }
  function renderAikoNews(){
    const filtered=aikoNewsItems.filter(({kind})=>aikoNewsKind==='all'||kind===aikoNewsKind);
    $('aikoNewsRows').innerHTML=filtered.slice(0,aikoNewsLimit).map(item=>aikoNewsRow(item))
      .join('')||'<li class="subtle">该类别暂无可用资讯。</li>';
    $('aikoNewsMore').hidden=filtered.length<=aikoNewsLimit;
  }
  function renderAikoImportantNews(){
    const seen=new Set();
    const important=aikoNewsItems.filter(({title,importantTopic})=>{
      if(!importantTopic)return false;
      const key=title.replace(/[\p{P}\s]/gu,'');
      if(seen.has(key))return false;
      seen.add(key);
      return true;
    });
    $('aikoImportantNewsRows').innerHTML=important.slice(0,aikoImportantNewsLimit).map(item=>aikoNewsRow(item,true))
      .join('')||'<li class="subtle">已获取的资讯中暂无符合条件的重要新闻。</li>';
    $('aikoImportantNewsMore').hidden=important.length<=aikoImportantNewsLimit;
  }
  async function loadAikoNews(){
    const status=$('aikoNewsStatus');
    const importantStatus=$('aikoImportantNewsStatus');
    try{
      const {items,missing}=await get('/api/finance/aiko/news');
      aikoNewsItems=items.filter(item=>/^https:\/\//.test(item.url));
      renderAikoNews();
      renderAikoImportantNews();
      status.textContent=missing.length?`${missing.map(kind=>aikoNewsLabels[kind]).join('、')}暂未同步`:'按发布时间排序';
      importantStatus.textContent=missing.length?'部分资讯暂未同步':'按发布时间排序';
      return !missing.length;
    }catch(_){
      status.textContent=aikoNewsItems.length?'资讯暂未同步 · 显示上次内容':'资讯暂不可用，可刷新本栏重试';
      importantStatus.textContent=status.textContent;
      return false;
    }
  }
  $('aikoNewsFilters')?.addEventListener('click',event=>{
    const selected=event.target.closest('button[data-news-kind]');
    if(!selected)return;
    aikoNewsKind=selected.dataset.newsKind;
    aikoNewsLimit=10;
    for(const button of selected.parentElement.querySelectorAll('button')){
      button.setAttribute('aria-pressed',String(button===selected));
    }
    renderAikoNews();
  });
  $('aikoNewsMore')?.addEventListener('click',()=>{
    aikoNewsLimit+=10;
    renderAikoNews();
  });
  $('aikoImportantNewsMore')?.addEventListener('click',()=>{
    aikoImportantNewsLimit+=6;
    renderAikoImportantNews();
  });

  function drawAikoPanel(){drawAiko();drawAikoTape();}
  $('aikoRanges')?.addEventListener('click',event=>{
    const selected=event.target.closest('[data-months]');
    if(!selected||!aikoDaily.length)return;
    aikoMonths=selected.dataset.months==='all'?'all':Number(selected.dataset.months);
    if(aikoMonths==='all')$('aikoPeriod').value='month';
    else if(aikoMonths>=36&&$('aikoPeriod').value==='day')$('aikoPeriod').value='week';
    else if(aikoMonths<=12)$('aikoPeriod').value='day';
    for(const button of aikoRanges)button.setAttribute('aria-pressed',String(button===selected));
    setAikoDates();
    drawAiko();
  });
  for(const id of ['aikoPeriod','aikoAdjustment','aikoOverlay','aikoIndicator'])$(id)?.addEventListener('change',drawAiko);
  for(const id of ['aikoDateStart','aikoDateEnd'])$(id)?.addEventListener('change',()=>{
    if(!aikoDaily.length)return;
    aikoMonths=null;
    for(const button of aikoRanges)button.setAttribute('aria-pressed','false');
    drawAiko();
  });
  $('aikoTapeModes')?.addEventListener('click',event=>{
    const selected=event.target.closest('[data-sessions]');
    if(!selected)return;
    aikoSessions=Number(selected.dataset.sessions);
    for(const button of aikoTapeModes)button.setAttribute('aria-pressed',String(button===selected));
    drawAikoTape();
  });
  if(hasAiko&&typeof ResizeObserver!=='undefined'){
    new ResizeObserver(drawAiko).observe(aikoChart);
    new ResizeObserver(drawAikoTape).observe(aikoTape);
  }

  let competitionData=null, competitionChart=null;
  const stockColors=['#08796e','#375fc6','#b36b1e'];
  function drawCompetition(){
    if(!competitionData||!visible('competitionChart'))return;
    const {stocks,start,end}=competitionData, box=$('competitionChart');
    const toTime=date=>Date.parse(date+'T00:00:00Z');
    const series=stocks.map((stock,index)=>({ ...stock,color:stockColors[index],
      points:stock.points.map(point=>({...point,t:toTime(point.date)})),
    }));
    const values=series.flatMap(stock=>stock.points.map(point=>point.value));
    const low=Math.min(...values),high=Math.max(...values),pad=Math.max((high-low)*.25,2);
    const chartStart=toTime([start,...stocks.map(stock=>stock.earnings.date)].sort()[0]), chartEnd=toTime(end);
    const chart=FundChart.svg({series,start:chartStart,end:chartEnd,low:low-pad,high:high+pad,
      comparison:'period100',label:'归一化价格',title:'英伟达、微软和谷歌股票走势与财报发布日'},
      box.clientWidth,box.clientWidth<550?270:340,{prefix:'competition'});
    box.innerHTML=chart.html;
    const svg=box.querySelector('svg');
    for(const [index,stock] of chart.coords.entries()){
      const date=stock.earnings.date;
      if(date>end)continue;
      const actual=stock.points.find(point=>point.date===date);
      const x=chart.L+(toTime(date)-chartStart)/(chartEnd-chartStart)*(chart.w-chart.L-chart.R);
      const y=actual?.y??stock.points[0].y+(index===1?-16:16);
      const marker=document.createElementNS(svg.namespaceURI,'circle');
      const title=document.createElementNS(svg.namespaceURI,'title');
      title.textContent=`${stock.name} · ${date} 财报发布（美东）`;
      for(const [key,value] of Object.entries({cx:x,cy:y,r:6,fill:stock.color,stroke:'#fff','stroke-width':2,class:'competition-marker','aria-label':title.textContent}))marker.setAttribute(key,value);
      marker.append(title);
      const label=document.createElementNS(svg.namespaceURI,'text');
      const right=x>chart.w-100;
      for(const [key,value] of Object.entries({x:x+(right?-10:10),y:y+4,'text-anchor':right?'end':'start',fill:stock.color,class:'competition-marker-label'}))label.setAttribute(key,value);
      label.textContent=`${date.slice(5)} ${stock.code}`;
      svg.append(marker,label);
    }
    competitionChart=chart;
    describeCompetitionPrices(end);
  }
  function describeCompetitionPrices(date){
    $('competitionReadout').textContent=`${date} 常规收盘（美元） · `+competitionData.stocks.map(stock=>{
      const point=stock.points.find(item=>item.date===date);
      return `${stock.name} ${fmt(point?.close)}`;
    }).join(' · ');
  }
  async function loadCompetition(){
    const status=$('competitionStatus');
    try{
      const data=await get('/api/finance/competition');
      if(data.stocks?.length!==3||data.correlations?.length!==3||data.count<2)throw new Error('三只股票的历史行情不完整');
      competitionData=data;
      status.textContent=`截至 ${data.end} · 美东收盘`;
      $('competitionLegend').innerHTML=data.stocks.map((stock,index)=>{
        const change=stock.points.at(-1).value-100;
        return `<div><b><i class="chart-dot" style="background:${stockColors[index]}"></i>${esc(stock.name)} <small>${esc(stock.code)}</small></b><strong class="${tone(change)}">${dailyPct(change)}</strong></div>`;
      }).join('');
      $('competitionEarnings').innerHTML=data.stocks.map((stock,index)=>`<a href="${esc(stock.earnings.url)}" target="_blank" rel="noopener"><i class="chart-dot" style="background:${stockColors[index]}"></i><span><b>${esc(stock.name)} · ${esc(stock.earnings.title)}</b><small>${esc(stock.earnings.date)} · 官方财报 ↗</small></span></a>`).join('');
      const labels=new Map(data.stocks.map(stock=>[stock.code,stock.name]));
      $('competitionSamples').textContent=`${data.correlations[0].count} 组日收益样本`;
      $('competitionCorrelations').innerHTML=data.correlations.map(pair=>`<div><b>${esc(labels.get(pair.left))} × ${esc(labels.get(pair.right))}</b><strong>${fmt(pair.value,3)}</strong><small>${pair.value===null?'样本或波动不足':pair.value<0?'负相关':pair.value>0?'正相关':'零线性相关'}</small></div>`).join('');
      drawCompetition();
      return true;
    }catch(error){
      status.textContent=competitionData?`暂未更新 · 仍显示 ${competitionData.end} 收盘`:'暂时无法获取收盘数据';
      if(!competitionData)$('competitionChart').textContent=error.message;
      return false;
    }
  }
  $('competitionChart')?.addEventListener('pointermove',event=>{
    if(!competitionChart)return;
    const rect=event.currentTarget.querySelector('svg').getBoundingClientRect();
    const x=(event.clientX-rect.left)*competitionChart.w/rect.width;
    const points=competitionChart.coords[0].points;
    const nearest=points.reduce((best,point)=>Math.abs(point.x-x)<Math.abs(best.x-x)?point:best);
    describeCompetitionPrices(nearest.date);
  });
  if(hasCompetitionStudy&&typeof ResizeObserver!=='undefined')new ResizeObserver(drawCompetition).observe($('competitionChart'));

  const financialButtons=[...($('competitionFinancialButtons')?.querySelectorAll('button')??[])];
  const financialAmount=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
  const inHundredMillions=value=>financialAmount.format(value/100000000);
  let financials=null, financialStock='NVDA';

  function drawCompetitionFinancials(){
    for(const button of financialButtons){
      const code=button.dataset.financialStock, latest=financials.companies[code][0];
      button.setAttribute('aria-pressed',String(code===financialStock));
      button.querySelector('small').textContent=`${code} · ${latest.quarter}`;
      button.querySelector('strong').textContent=`${inHundredMillions(latest.revenue)} 亿`;
      const change=button.querySelector('span');
      change.className=tone(latest.revenueYoy);
      change.textContent=`营收同比 ${dailyPct(latest.revenueYoy)}`;
    }
    const rows=financials.companies[financialStock];
    const name=financialButtons.find(button=>button.dataset.financialStock===financialStock).querySelector('b').textContent;
    $('competitionFinancialCaption').textContent=`${name} · 最近 ${rows.length} 季度`;
    $('competitionFinancialRows').innerHTML=rows.map(row=>`<tr>
      <th scope="row">${esc(row.quarter)}<time datetime="${esc(row.periodEnd)}">${esc(row.periodEnd)}</time></th>
      <td><strong>${inHundredMillions(row.revenue)}</strong></td>
      <td class="${tone(row.revenueYoy)}">${dailyPct(row.revenueYoy)}</td>
      <td>${fmt(row.grossProfit/row.revenue*100)}%</td>
      <td>${inHundredMillions(row.operatingIncome)}</td>
      <td>${fmt(row.operatingIncome/row.revenue*100)}%</td>
      <td>${inHundredMillions(row.netIncome)}</td>
      <td>${fmt(row.eps)}</td>
      <td>${inHundredMillions(row.operatingCashFlow)}</td>
    </tr>`).join('');
  }

  async function loadCompetitionFinancials(){
    const status=$('competitionFinancialStatus');
    try{
      const data=await get('/api/finance/competition/financials');
      if(!data.asOf||!financialButtons.every(button=>data.companies?.[button.dataset.financialStock]?.length===12)){
        throw new Error('季度财报不完整');
      }
      financials=data;
      drawCompetitionFinancials();
      status.textContent=`收录截至 ${data.asOf}`;
      $('competitionFinancialButtons').hidden=false;
      $('competitionFinancialDetail').hidden=false;
      return true;
    }catch(_){
      status.textContent=financials?`暂未更新 · 仍显示 ${financials.asOf} 版`:'财报暂时无法读取，请刷新本栏';
      return false;
    }
  }

  for(const button of financialButtons)button.addEventListener('click',()=>{
    financialStock=button.dataset.financialStock;
    drawCompetitionFinancials();
  });

  const ndxColor='#117578';
  let ndxStudy=null,ndxRange='all',ndxMode='average',ndxDay=null,ndxChart=null;
  const peMultiple=value=>`${value.toLocaleString('zh-CN',{maximumFractionDigits:2})} 倍`;

  function studyPercentAxis(values){
    const min=Math.min(...values),max=Math.max(...values),pad=Math.max((max-min)*.12,1);
    const low=min-pad,high=max+pad;
    const interval=[1,2,5,10,20,50,100,200].find(step=>step>=(high-low)/6)||250;
    const yTicks=[];
    for(let tick=Math.ceil(low/interval)*interval;tick<=high;tick+=interval)yTicks.push(tick);
    return {low,high,yTicks};
  }

  function historicalPeCell(valuation){
    if(!valuation)return '<span class="subtle">暂无资料</span>';
    const {kind,period,pe,low,high}=valuation;
    const info=kind==='week'?`${period} 当周 TTM`:kind==='chart'?`${period} 历史图估读`:`${period} 参考`;
    const value=kind==='chart'?`约 ${low}–${high} 倍`:kind==='week'?peMultiple(pe):'触发日未核实';
    const note=kind==='other-date'?` · ${peMultiple(pe)}`:'';
    return `<strong>${value}</strong><small>${esc(info)}${note}</small>`;
  }

  function drawNasdaqIntervals(intervals){
    const overview=$('ndxIntervalOverview'),table=$('ndxIntervalTable');
    if(!intervals?.completed?.length||!Number.isFinite(intervals.meanDays)||!intervals.pending){
      overview.textContent='回撤间隔暂不可用';
      table.hidden=true;
      return;
    }
    const {completed,meanDays,pending}=intervals;
    const formatDays=value=>value.toLocaleString('zh-CN',{maximumFractionDigits:2});
    const years=value=>fmt(value/365.2425);
    overview.innerHTML=`<span>${completed.length} 段完整间隔的平均</span><strong>${formatDays(meanDays)} 天</strong><small>约 ${years(meanDays)} 年</small>`;
    table.innerHTML='<table class="ndx-interval-table"><thead><tr><th scope="col">本轮触发日</th><th scope="col">下轮触发日</th><th scope="col">自然日</th><th scope="col">约合年数</th></tr></thead><tbody>'+
      completed.map(row=>`<tr><th scope="row">${esc(row.from)}</th><td>${esc(row.to)}</td><td>${formatDays(row.days)}</td><td>${years(row.days)} 年</td></tr>`).join('')+
      `<tr class="ndx-interval-pending"><th scope="row">${esc(pending.from)}</th><td>尚无下一轮<small>截至 <time>${esc(pending.through)}</time></small></td><td>已过 ${formatDays(pending.days)}</td><td>${years(pending.days)} 年</td></tr></tbody></table>`;
    table.hidden=false;
  }

  const valuationQuoteTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  function valuationRangeCard(index,range,session,unit){
    const {name,pe,asOf,stale,estimated,publishedAsOf,intraday}=index;
    const {min,max,lowThreshold,median,highThreshold,percentile,start,end,samples}=range;
    const position=value=>fmt(max===min?50:100*Math.max(0,Math.min(1,(value-min)/(max-min))));
    const level=pe<lowThreshold?'偏低':pe>highThreshold?'偏高':'中间区间';
    const comparison=pe<min?'低于区间全部历史样本':pe>max?'高于区间全部历史样本':pe===min?'处于区间历史最低值':
      `${level} · 高于约 ${percentile}% 的历史样本`;
    const label=intraday?'盘中估算 · '+valuationQuoteTime.format(intraday.quoteAt):
      asOf+' '+session+(estimated?'估算':'')+(stale?' · 上次读数':'');
    return `<article class="us-valuation-card">
      <header><h4>${esc(name)}</h4><span>${esc(label)}</span></header>
      <p class="us-valuation-current"><strong>${peMultiple(pe)}</strong><span>${comparison}</span></p>
      ${estimated?`<p class="chart-note">周度 PE 基准 ${esc(publishedAsOf)}${intraday?` · 北京时间${intraday.delaySeconds>0?`，延迟约 ${fmt(intraday.delaySeconds/60,0)} 分钟`:''}`:''}</p>`:''}
      <div class="us-valuation-scale" role="img" aria-label="历史最低 ${peMultiple(min)}，当前 ${peMultiple(pe)}，历史最高 ${peMultiple(max)}"
        style="--low-end:${position(lowThreshold)}%;--high-start:${position(highThreshold)}%;--current:${position(pe)}%">
        <span aria-hidden="true"></span>
      </div>
      <div class="us-valuation-endpoints"><span>最低 ${peMultiple(min)}</span><span>最高 ${peMultiple(max)}</span></div>
      <dl class="us-valuation-levels">
        <div><dt>偏低界线</dt><dd>${peMultiple(lowThreshold)}</dd></div>
        <div><dt>历史中位数</dt><dd>${peMultiple(median)}</dd></div>
        <div><dt>偏高界线</dt><dd>${peMultiple(highThreshold)}</dd></div>
      </dl>
      <p class="chart-note">样本 ${esc(start)} 至 ${esc(end)} · ${samples} ${unit}</p>
    </article>`;
  }
  function valuationReturnCard(title,summary){
    if(!summary.count)return `<article class="us-valuation-card"><h5>${title}</h5><p class="subtle">所选区间暂无匹配样本</p></article>`;
    const entries=[['样本',summary.count+' 个'],['平均收益',pct(summary.average)],
      ['中位收益',pct(summary.median)],['上涨占比',fmt(summary.positive*100,1)+'%']];
    return `<article class="us-valuation-card"><h5>${title}</h5><dl class="us-pe-return-metrics">${entries.map(([name,value])=>
      `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl></article>`;
  }

  function attachValuationResearch(prefix,{nativeDaily=false}={}){
    const panel=$(prefix+'ValuationResearch');
    const part=id=>$(prefix+'Pe'+id);
    const trend=part('Trend'),scatter=part('Scatter'),slider=part('TrendDay');
    const frequencyAttribute='data-'+prefix+'-pe-frequency';
    const frequencies=[...part('Frequencies').querySelectorAll('button')];
    let index,period,frequency='day',trendView,trendWidth=0,points=[],selection=-1,pointsIndex=null;

    function selectTrend(i){
      const {coords,T,B,h}=trendView;
      const point=coords[0].points[i];
      if(!point)return;
      part('TrendCursor').setAttribute('visibility','visible');
      const line=part('TrendLine'),dot=part('TrendDot0');
      for(const [key,value] of Object.entries({x1:point.x,x2:point.x,y1:T,y2:h-B}))line.setAttribute(key,String(value));
      dot.setAttribute('cx',point.x);
      dot.setAttribute('cy',point.y);
      dot.setAttribute('fill',coords[0].color);
      slider.value=String(i);
      const pe=point.anchor?`估算 PE ${peMultiple(point.pe)}（参考 ${point.anchor}）`:`PE ${peMultiple(point.pe)}`;
      part('TrendReadout').textContent=`${point.date} · ${pe} · 指数 ${point.price===null?'暂无收盘价':fmt(point.price)}`;
    }
    function selectReturn(i){
      const point=points[i];
      if(!point)return;
      scatter.querySelector('.is-selected')?.classList.remove('is-selected');
      scatter.querySelector(`[data-return-point="${i}"]`)?.classList.add('is-selected');
      selection=i;
      part('ReturnReadout').textContent=`${point.date} · PE ${peMultiple(point.pe)} · 至 ${point.end} 收益 ${pct(point.change)}`;
    }
    function drawTrend(){
      trendWidth=trend.clientWidth;
      if(!trendWidth)return;
      for(const button of frequencies)button.setAttribute('aria-pressed',String(button.getAttribute(frequencyAttribute)===frequency));
      const captions={day:nativeDaily?'交易日收盘估值':'日度 PE 按指数收盘价换算',
        week:nativeDaily?'每周最后一个可用交易日':'公布的周度 PE',
        month:'每月最后一个可用交易日',quarter:'每季最后一个可用交易日',year:'每年最后一个可用交易日'};
      part('FrequencyNote').textContent=captions[frequency];
      const range=index.ranges[period],rows=UsValuationCharts.trendRows(index.charts,range,frequency);
      trendView=UsValuationCharts.history(rows,range,index.asOf,trendWidth,prefix+'PeTrend');
      trend.innerHTML=trendView.html;
      slider.max=String(rows.length-1);
      slider.disabled=rows.length<2;
      selectTrend(rows.length-1);
    }
    function render(nextIndex=index,nextPeriod=period,quoteOnly=false){
      const keepTrend=quoteOnly&&trendView&&nextIndex?.code===index?.code&&nextIndex?.charts?.daily===index?.charts?.daily&&nextPeriod===period;
      index=nextIndex;
      period=nextPeriod;
      panel.hidden=!index?.charts;
      if(panel.hidden||!visible(panel.id))return;
      if(!keepTrend)drawTrend();
      if(!trendWidth)return;
      const fullHistory=nativeDaily&&period==='all';
      const {start,through,all,nearby}=index.charts.returnWindows[fullHistory?'all':'10y'];
      const {returnNearbyFraction}=index.charts;
      const nextPoints=fullHistory?index.charts.scatterAll:index.charts.scatter;
      const selectedDate=pointsIndex===index.code?points[selection]?.date:null;
      pointsIndex=index.code;
      points=nextPoints;
      scatter.innerHTML=UsValuationCharts.scatter(points,index.pe,scatter.clientWidth,returnNearbyFraction);
      part('CurrentLegend').textContent=(index.intraday?'盘中估算 PE ':index.estimated?'当前估算 PE ':'当前 PE ')+peMultiple(index.pe);
      part('ReturnPeriod').textContent=`${fullHistory?'全部历史样本':'固定十年样本'} · ${points[0]?.date??start} 至 ${through} · 横轴 PE · 纵轴一年后价格收益`;
      const bounds=nativeDaily?`（${peMultiple(index.pe*(1-returnNearbyFraction))}–${peMultiple(index.pe*(1+returnNearbyFraction))}）`:'';
      part('ReturnStats').innerHTML=valuationReturnCard('全部样本',all)+valuationReturnCard(
        `当前估值上下 ${fmt(returnNearbyFraction*100,0)}%${bounds}`,nearby);
      selection=-1;
      part('ReturnReadout').textContent='';
      const selected=points.findIndex(row=>row.date===selectedDate);
      selectReturn(selected>=0?selected:points.length-1);
    }
    for(const button of frequencies)button.addEventListener('click',()=>{
      frequency=button.getAttribute(frequencyAttribute);
      if(index?.charts)drawTrend();
    });
    slider.addEventListener('input',event=>{if(trendView)selectTrend(Number(event.target.value));});
    trend.addEventListener('pointermove',event=>{
      if(!trendView||event.pointerType==='touch')return;
      const bounds=trend.getBoundingClientRect(),x=(event.clientX-bounds.left)/bounds.width*trendView.w;
      const points=trendView.coords[0].points;
      const i=points.findIndex(point=>point.x>=x);
      selectTrend(i<0?points.length-1:i>0&&x-points[i-1].x<points[i].x-x?i-1:i);
    });
    for(const type of ['pointerover','click'])scatter.addEventListener(type,event=>{
      const point=event.target.closest('[data-return-point]');
      if(point)selectReturn(Number(point.dataset.returnPoint));
    });
    scatter.addEventListener('keydown',event=>{
      if(!['ArrowLeft','ArrowRight'].includes(event.key)||!points.length)return;
      event.preventDefault();
      const i=selection+(event.key==='ArrowLeft'?-1:1);
      selectReturn(Math.max(0,Math.min(i,points.length-1)));
    });
    if(typeof ResizeObserver!=='undefined')new ResizeObserver(()=>{
      const width=trend.clientWidth;
      if(width&&width!==trendWidth)render();
    }).observe(trend);
    return render;
  }

  let usValuationPeriod='5y',usValuations=[],usValuationIndex='ndx';
  let usIntraday=new Map(),usValuationSession=null,usQuoteTask=null;
  const usValuationButtons=[...$('usValuationPeriods').querySelectorAll('button')];
  const usValuationIndexButtons=[...$('usValuationResearch').querySelectorAll('button[data-us-valuation-index]')];
  const renderUsPeResearch=attachValuationResearch('us');
  function displayedUsValuations(){
    return usValuations.map(index=>{
      const reading=usIntraday.get(index.code);
      if(!reading||reading.publishedAsOf!==index.publishedAsOf||reading.publishedPe!==index.publishedPe)return index;
      const {charts}=index;
      return {...index,pe:reading.pe,estimated:true,publishedAsOf:reading.publishedAsOf,ranges:reading.ranges,intraday:reading,
        charts:{...charts,returnWindows:{...charts.returnWindows,'10y':{...charts.returnWindows['10y'],nearby:reading.nearby}}}};
    });
  }
  function renderUsValuationResearch(quoteOnly=false){
    for(const button of usValuationIndexButtons)button.setAttribute('aria-pressed',String(button.dataset.usValuationIndex===usValuationIndex));
    renderUsPeResearch(displayedUsValuations().find(item=>item.code===usValuationIndex),usValuationPeriod,quoteOnly);
  }
  function renderUsValuationRanges(quoteOnly=false){
    for(const button of usValuationButtons)button.setAttribute('aria-pressed',String(button.dataset.usValuationPeriod===usValuationPeriod));
    $('usValuationCards').innerHTML=displayedUsValuations().map(index=>valuationRangeCard(index,index.ranges[usValuationPeriod],'美东收盘','周')).join('');
    renderUsValuationResearch(quoteOnly);
  }
  function loadUsValuationQuote(){
    if(usQuoteTask)return usQuoteTask;
    usQuoteTask=(async()=>{
      let session,indices;
      try{({session,indices}=await get('/api/finance/us-valuation-ranges?view=intraday'));}
      catch(_){session='waiting';indices=[];}
      const previous=usIntraday;
      usIntraday=new Map((indices||[]).map(row=>[row.code,row]));
      usValuationSession=session;
      if(!usValuations.length)return;
      const live=displayedUsValuations().filter(index=>index.intraday).length;
      $('usValuationStatus').textContent=live===usValuations.length?'盘中每 15 秒检查报价':
        live?'部分指数仍显示收盘估值':
        session==='closed'?(usValuations.some(index=>index.stale)?'显示上次收盘估值':'显示最近收盘估值'):
          '等待盘中报价 · 显示收盘估值';
      if(previous.size||usIntraday.size)renderUsValuationRanges(true);
    })().finally(()=>{usQuoteTask=null;});
    return usQuoteTask;
  }
  for(const button of usValuationIndexButtons)button.addEventListener('click',()=>{
    usValuationIndex=button.dataset.usValuationIndex;
    renderUsValuationResearch();
  });
  for(const button of usValuationButtons)button.addEventListener('click',()=>{
    usValuationPeriod=button.dataset.usValuationPeriod;
    renderUsValuationRanges();
  });
  async function loadUsValuationRanges(){
    const status=$('usValuationStatus');
    try{
      const {indices}=await get('/api/finance/us-valuation-ranges');
      if(!indices?.length||indices.some(index=>usValuationButtons.some(button=>!index.ranges?.[button.dataset.usValuationPeriod]))){
        throw Error('估值区间不完整');
      }
      usValuations=indices;
      renderUsValuationRanges();
      if(!usValuationSession)status.textContent='正在检查盘中报价…';
      if(activePanel==='us-market')void loadUsValuationQuote();
      return true;
    }catch(_){
      status.textContent=usValuations.length?'更新失败，显示上次读数':'估值区间暂不可用';
      return false;
    }
  }

  let chinextValuation,chinextValuationPeriod='5y';
  const chinextValuationButtons=[...$('chinextValuationPeriods').querySelectorAll('button')];
  const renderChinextPeResearch=attachValuationResearch('chinext',{nativeDaily:true});
  function renderChinextValuation(){
    if(!chinextValuation)return;
    const range=chinextValuation.ranges[chinextValuationPeriod];
    for(const button of chinextValuationButtons)button.setAttribute('aria-pressed',String(button.dataset.chinextValuationPeriod===chinextValuationPeriod));
    $('chinextValuationCards').innerHTML=valuationRangeCard(chinextValuation,range,'收盘','个交易日');
    renderChinextPeResearch(chinextValuation,chinextValuationPeriod);
  }
  for(const button of chinextValuationButtons)button.addEventListener('click',()=>{
    chinextValuationPeriod=button.dataset.chinextValuationPeriod;
    renderChinextValuation();
  });
  async function loadChinextValuation(){
    const status=$('chinextValuationStatus');
    const overviewStatus=$('chinextPeStatus');
    try{
      const index=await get('/api/finance/chinext-valuation-ranges');
      if(!index?.charts||chinextValuationButtons.some(button=>!index.ranges?.[button.dataset.chinextValuationPeriod])){
        throw Error('估值区间不完整');
      }
      chinextValuation=index;
      $('chinextPe').textContent=fmt(index.pe)+' 倍';
      $('chinextPePercentile').textContent=index.ranges['10y'].percentile+'%';
      overviewStatus.textContent=(index.stale?'上次数据 · ':'估值日 ')+index.asOf;
      renderChinextValuation();
      status.textContent=index.stale?'显示上次读数':'';
      return !index.stale;
    }catch(_){
      status.textContent=chinextValuation?'更新失败，显示上次读数':'估值区间暂不可用';
      overviewStatus.textContent=chinextValuation?'上次数据 · '+chinextValuation.asOf:'暂时无法读取估值';
      return false;
    }
  }

  async function loadNasdaqValuation(){
    const status=$('ndxPeStatus'),note=$('ndxPeBase');
    try{
      const data=await get('/api/finance/nasdaq-valuation');
      if(!Number.isFinite(data.pe)||data.pe<=0||!data.asOf)throw Error('估值数据不完整');
      $('ndxPeValue').textContent=peMultiple(data.pe);
      if(data.kind==='published'){
        status.textContent=`收盘公布值 · ${data.asOf}（美东）`;
        note.hidden=true;
      }else{
        const label=data.kind==='intraday-estimate'?'盘中估算':'最近点位估算';
        status.textContent=`${label} · ${chinaQuoteTime.format(data.quoteAt)}（北京）`;
        note.textContent=`基准 ${data.anchorDate} 收盘 ${peMultiple(data.anchorPe)}`;
        note.hidden=false;
      }
      return true;
    }catch(_){
      if($('ndxPeValue').textContent==='—')status.textContent='当前估值暂不可用';
      return false;
    }
  }

  const presidentialColors=['#14776c','#b25a26','#3e54ae','#854b83'];
  const presidentialEnabled=new Set([1,2,3,4]);
  const presidentialDays=365;
  let presidential=null, presidentialChart=null;

  function presidentialDate(day,compact=false){
    if(day===0)return '年初';
    const date=new Date(Date.UTC(2001,0,day));
    const month=date.getUTCMonth()+1, dayOfMonth=date.getUTCDate();
    return compact?`${month}/${dayOfMonth}`:`${month} 月 ${dayOfMonth} 日`;
  }

  function selectPresidentialDay(day){
    if(!presidentialChart)return;
    const slider=$('presidentialDay');
    slider.value=day;
    const caption=presidentialDate(day);
    slider.setAttribute('aria-valuetext',caption);
    const readout=presidentialChart.coords.map(s=>`第 ${s.code} 年 ${dailyPct(s.points[day].value-100)}`);
    $('presidentialValues').textContent=`${caption} · ${readout.join('　')}`;
    const line=$('presidentialLine'), x=presidentialChart.coords[0].points[day].x;
    $('presidentialCursor').setAttribute('visibility','visible');
    line.setAttribute('x1',x);
    line.setAttribute('x2',x);
    line.setAttribute('y1',presidentialChart.T);
    line.setAttribute('y2',presidentialChart.h-presidentialChart.B);
    presidentialChart.coords.forEach((s,i)=>{
      const dot=$('presidentialDot'+i);
      dot.setAttribute('cx',s.points[day].x);
      dot.setAttribute('cy',s.points[day].y);
      dot.setAttribute('fill',s.color);
    });
  }

  function drawPresidentialCycle(){
    const box=$('presidentialChart');
    if(!presidential||!visible('presidentialChart')||!box.clientWidth)return;
    const values=presidential.series.flatMap(s=>s.values);
    const low=Math.floor((Math.min(...values)-1)/10)*10, high=Math.ceil((Math.max(...values)+1)/10)*10;
    const series=presidential.series.filter(s=>presidentialEnabled.has(s.year)).map(s=>({
      code:s.year,color:presidentialColors[s.year-1],points:s.values.map((value,t)=>({value,t})),
    }));
    const yTicks=Array.from({length:(high-low)/10+1},(_,i)=>low+10*i);
    presidentialChart=FundChart.svg({start:0,end:presidentialDays,low,high,series,title:'纳斯达克 100 总统任期四个年份的逐日平均走势'},
      box.clientWidth,box.clientWidth<600?235:300,{
        prefix:'presidential',referenceValue:100,yTicks,formatY:String,formatX:day=>presidentialDate(Math.round(day),true),
      });
    box.innerHTML=presidentialChart.html;
    selectPresidentialDay(Number($('presidentialDay').value));
  }

  async function loadPresidentialCycle(){
    const status=$('presidentialStatus');
    try{
      const data=await get('/api/finance/presidential-cycle');
      if(data.symbol!=='NDX'||data.series?.length!==4||
         data.series.some((s,i)=>s.year!==i+1||s.values?.length!==presidentialDays+1||s.values.some(v=>!Number.isFinite(v)))){
        throw Error('走势图数据不完整');
      }
      presidential=data;
      status.textContent=`${data.firstYear}–${data.lastYear} 年`;
      const controls=$('presidentialSeries');
      controls.innerHTML=data.series.map(s=>`<label><input type="checkbox" data-presidential-year="${s.year}" ${presidentialEnabled.has(s.year)?'checked':''}>
        <span><b><i class="chart-dot" style="background:${presidentialColors[s.year-1]}"></i>第 ${s.year} 年</b>
        <strong class="${tone(s.values.at(-1)-100)}">${dailyPct(s.values.at(-1)-100)}</strong>
        <small>${s.positive}/${s.count} 年上涨</small></span></label>`).join('');
      controls.hidden=false;
      $('presidentialControls').hidden=false;
      drawPresidentialCycle();
      return true;
    }catch(_){
      status.textContent=presidential?'未能刷新 · 显示上次数据':'暂时无法读取历史统计';
      return false;
    }
  }

  $('presidentialSeries').addEventListener('change',event=>{
    const input=event.target.closest('[data-presidential-year]');
    if(!input)return;
    const year=Number(input.dataset.presidentialYear);
    if(input.checked)presidentialEnabled.add(year);
    else if(presidentialEnabled.size>1)presidentialEnabled.delete(year);
    else input.checked=true;
    drawPresidentialCycle();
  });
  $('presidentialDay').addEventListener('input',event=>selectPresidentialDay(Number(event.target.value)));
  $('presidentialChart').addEventListener('pointermove',event=>{
    if(!presidentialChart||event.pointerType==='touch')return;
    const {L,R,w}=presidentialChart, rect=event.currentTarget.querySelector('svg').getBoundingClientRect();
    const x=(event.clientX-rect.left)*w/rect.width;
    selectPresidentialDay(Math.max(0,Math.min(presidentialDays,Math.round(presidentialDays*(x-L)/(w-L-R)))));
  });
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(drawPresidentialCycle).observe($('presidentialChart'));

  function selectNdxDay(day){
    if(!ndxChart)return;
    const averageIndex=ndxChart.coords.length-1;
    const point=ndxChart.coords[averageIndex].points[day];
    if(!point)return;
    ndxDay=day;
    const slider=$('ndxStudyDay');
    slider.value=String(day);
    slider.setAttribute('aria-valuetext',`第 ${day} 个交易日，平均累计 ${dailyPct(point.value)}`);
    $('ndxStudyDayValue').textContent=`第 ${day} 日 · 平均 ${dailyPct(point.value)}`;
    $('ndxStudyCursor').setAttribute('visibility','visible');
    const line=$('ndxStudyLine'),dot=$('ndxStudyDot'+averageIndex);
    line.setAttribute('x1',point.x);
    line.setAttribute('x2',point.x);
    line.setAttribute('y1',ndxChart.T);
    line.setAttribute('y2',ndxChart.h-ndxChart.B);
    dot.setAttribute('cx',point.x);
    dot.setAttribute('cy',point.y);
    dot.setAttribute('fill',ndxColor);
  }

  function drawNasdaqDrawdown(){
    const box=$('ndxStudyChart');
    if(!ndxStudy||!visible('ndxStudyChart')||box.clientWidth===0)return;
    const last=ndxRange==='all'?ndxStudy.average.length-1:Number(ndxRange);
    const points=returns=>returns.slice(0,last+1).map((value,day)=>({t:day,value}));
    const showPaths=ndxMode==='all';
    const series=showPaths?ndxStudy.events.map(event=>({code:event.triggerDate,color:'#879d9b',points:points(event.returns)})):[];
    // Render the average last so it stays above all the individual paths.
    series.push({code:'NDX',color:ndxColor,points:points(ndxStudy.average)});
    const values=series.flatMap(item=>item.points.map(point=>point.value));
    const {low,high,yTicks}=studyPercentAxis(values);
    ndxChart=FundChart.svg({
      start:0,end:last,low,high,series,
      title:showPaths?'纳斯达克 100 九轮熊市走势及逐日平均':'纳斯达克 100 触发回撤后逐日平均累计涨跌幅',
    },box.clientWidth,box.clientWidth<600?244:310,{
      prefix:'ndxStudy',formatX:day=>String(Math.round(day)),formatY:value=>`${sign(value)}${value}%`,referenceValue:0,yTicks,
    });
    box.innerHTML=ndxChart.html;
    box.dataset.ndxMode=ndxMode;
    $('ndxStudyPathsKey').hidden=!showPaths;
    if(showPaths){
      const paths=box.querySelectorAll('polyline');
      ndxStudy.events.forEach((event,i)=>{
        const title=document.createElementNS('http://www.w3.org/2000/svg','title');
        title.textContent=event.triggerDate+' 触发';
        paths[i].append(title);
      });
    }
    $('ndxStudyDay').max=String(last);
    selectNdxDay(Math.min(ndxDay??last,last));
  }

  async function loadNasdaqDrawdown(){
    const status=$('ndxStudyStatus');
    try{
      const data=await get('/api/finance/nasdaq-drawdown-study');
      if(data.method!=='representative-bear-markets'||!Array.isArray(data.average)||data.average.length<2||!data.average.every(Number.isFinite)||
        !Array.isArray(data.events)||!data.events.length||!Array.isArray(data.checkpoints))throw Error('回测数据不完整');
      if(data.events.some(event=>!Array.isArray(event.returns)||event.returns.length!==data.average.length||!event.returns.every(Number.isFinite))){
        throw Error('单次走势数据不完整');
      }
      ndxStudy=data;
      drawNasdaqIntervals(data.intervals);
      const days=data.average.length-1,count=data.events.length;
      status.textContent=`${count} 轮熊市 · 截至 ${data.endDate}`;
      const labels=new Map([[21,'约 1 个月'],[63,'约 3 个月'],[126,'约半年'],[252,'约 1 年']]);
      $('ndxStudyMetrics').innerHTML=data.checkpoints.map(({day,up})=>{
        const value=data.average[day];
        return `<div><span>${labels.get(day)||`第 ${day} 日`}</span><strong class="${tone(value)}">${dailyPct(value)}</strong><small>${up} / ${count} 次上涨</small></div>`;
      }).join('');
      const ranges=$('ndxStudyRanges');
      const options=[...labels].filter(([day])=>day>=63&&day<days).map(([day,label])=>[String(day),label]);
      options.push(['all',`全部 ${days} 日`]);
      if(!options.some(([key])=>key===ndxRange))ndxRange='all';
      if(!ranges.childElementCount||ranges.lastElementChild.textContent!==options.at(-1)[1]){
        ranges.innerHTML=options.map(([key,label])=>`<button type="button" data-ndx-range="${key}" aria-pressed="${key===ndxRange}">${label}</button>`).join('');
      }
      for(const id of ['ndxStudyRanges','ndxStudyMode','ndxStudyLegend','ndxStudyScrub','ndxStudyAxis'])$(id).hidden=false;
      $('ndxStudyPeriod').textContent=`日线区间 ${data.startDate} 至 ${data.endDate}。最近一次触发为 ${data.events.at(-1).triggerDate}，全体 ${count} 次都有后续数据的共同区间为 ${days} 个交易日。`;
      const valuations=new Map((data.valuations||[]).map(entry=>[entry.triggerDate,entry]));
      $('ndxStudyEvents').innerHTML='<table class="portfolio-table ndx-study-table"><thead><tr><th scope="col">首次触发</th><th scope="col">本轮最低收盘</th><th scope="col">触发后至低点</th><th scope="col">市盈率及口径</th><th scope="col">本轮前高日</th><th scope="col">触发时回撤</th><th scope="col">252 日后涨跌幅</th></tr></thead><tbody>'+
        [...data.events].reverse().map(event=>{
          const low=event.low;
          const lowCell=low?`<strong>${marketPrice.format(low.close)}</strong><small>${esc(low.date)}${low.provisional?' · 截至样本末':''}</small>`:'—';
          return `<tr><th scope="row">${esc(event.triggerDate)}</th><td>${lowCell}</td><td class="${tone(low?.afterTriggerPct)}">${dailyPct(low?.afterTriggerPct)}</td><td>${historicalPeCell(valuations.get(event.triggerDate))}</td><td>${esc(event.peakDate)}</td><td>${dailyPct(event.drawdown)}</td><td class="${tone(event.yearReturn)}">${dailyPct(event.yearReturn)}</td></tr>`;
        }).join('')+'</tbody></table>';
      drawNasdaqDrawdown();
      return true;
    }catch(_){
      status.textContent=ndxStudy?'更新失败 · 保留上次结果':'回测数据暂不可用，请刷新本栏';
      if(!ndxStudy){
        $('ndxStudyChart').innerHTML='<div class="empty">暂时无法加载回测。</div>';
        drawNasdaqIntervals(null);
      }
      return false;
    }
  }

  $('ndxStudyRanges').addEventListener('click',event=>{
    const button=event.target.closest('button[data-ndx-range]');
    if(!button)return;
    ndxRange=button.dataset.ndxRange;
    ndxDay=null;
    for(const item of $('ndxStudyRanges').children)item.setAttribute('aria-pressed',String(item===button));
    drawNasdaqDrawdown();
  });
  $('ndxStudyMode').addEventListener('click',event=>{
    const button=event.target.closest('button[data-ndx-mode]');
    if(!button||button.dataset.ndxMode===ndxMode)return;
    ndxMode=button.dataset.ndxMode;
    for(const item of $('ndxStudyMode').children)item.setAttribute('aria-pressed',String(item===button));
    drawNasdaqDrawdown();
  });
  $('ndxStudyDay').addEventListener('input',event=>selectNdxDay(Number(event.target.value)));
  $('ndxPeHistoryLink').addEventListener('click',event=>{
    event.preventDefault();
    const records=$('ndxStudyRecords');
    records.open=true;
    records.querySelector('summary').focus({preventScroll:true});
    records.scrollIntoView({block:'start'});
  });
  $('ndxStudyChart').addEventListener('pointermove',event=>{
    if(!ndxChart||event.pointerType==='touch')return;
    const rect=event.currentTarget.querySelector('svg').getBoundingClientRect();
    if(!rect.width)return;
    const {w,L,R}=ndxChart;
    const fraction=((event.clientX-rect.left)*w/rect.width-L)/(w-L-R);
    const day=Math.round(Math.max(0,Math.min(1,fraction))*Number($('ndxStudyDay').max));
    if(day!==ndxDay)selectNdxDay(day);
  });
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(drawNasdaqDrawdown).observe($('ndxStudyChart'));

  const rateTypes=[
    {key:'hike',name:'加息',prefix:'rateHike',color:'#a16032'},
    {key:'cut',name:'降息',prefix:'rateCut',color:'#117578'},
  ];
  const fullRateMarkets=[{code:'sp500',name:'标普 500',color:'#177773'},{code:'ndx',name:'纳斯达克 100',color:'#7763a9'}];
  let fullRateStudy=null;

  function drawFullRateCycles(){
    if(!fullRateStudy||!visible('usFullRateResults'))return;
    const groups=rateTypes.map(type=>({type,series:fullRateMarkets.map(market=>({
      ...market,points:fullRateStudy.groups[type.key].performance[market.code].curve.map((value,t)=>({t,value})),
    }))}));
    const {low,high,yTicks}=studyPercentAxis(groups.flatMap(({series})=>series.flatMap(line=>line.points.map(point=>point.value))));
    for(const {type,series} of groups){
      const box=$('fullRate'+(type.key==='hike'?'Hike':'Cut')+'Chart');
      if(!box.clientWidth)continue;
      box.innerHTML=FundChart.svg({start:0,end:100,low,high,series,title:`完整${type.name}周期的两指数平均涨跌幅`},
        box.clientWidth,238,{prefix:'full'+type.key,referenceValue:0,yTicks,
          formatX:value=>`${Math.round(value)}%`,formatY:value=>`${sign(value)}${value}%`}).html;
    }
  }

  async function loadFullRateCycles(){
    const status=$('usFullRateStatus');
    try{
      const data=await get('/api/finance/us-full-rate-cycles');
      if(!Array.isArray(data.cycles)||!rateTypes.every(({key})=>{
        const group=data.groups?.[key];
        return group?.sampleCount>0&&fullRateMarkets.every(({code})=>group.performance?.[code]?.curve?.length===101);
      }))throw Error('完整周期数据不足');
      fullRateStudy=data;
      status.textContent=`${data.startDate.slice(0,4)} 年起 · 行情截至 ${data.asOf}`;
      for(const {key} of rateTypes){
        const prefix=key==='hike'?'fullRateHike':'fullRateCut';
        const {sampleCount,performance}=data.groups[key];
        $(prefix+'Count').textContent=`${sampleCount} 轮完整周期`;
        $(prefix+'Summary').innerHTML=fullRateMarkets.map(({code,name})=>{
          const {average,median,up}=performance[code];
          return `<div><span>${name}</span><strong class="${tone(average)}">${dailyPct(average)}</strong><small>中位 ${dailyPct(median)} · ${up}/${sampleCount} 轮上涨</small></div>`;
        }).join('');
      }
      $('usFullRateTable').innerHTML='<table class="portfolio-table"><thead><tr><th scope="col">周期</th><th scope="col">首调至末调</th><th scope="col">调整次数</th><th scope="col">累计调整</th><th scope="col">标普 500</th><th scope="col">纳斯达克 100</th></tr></thead><tbody>'+
        data.cycles.slice().reverse().map(row=>`<tr><th scope="row">${row.kind==='hike'?'加息':'降息'}</th><td>${esc(row.start)} 至 ${esc(row.end)}</td><td>${row.steps}</td><td>${sign(row.basisPoints)}${row.basisPoints} 基点</td><td class="${tone(row.performance.sp500)}">${dailyPct(row.performance.sp500)}</td><td class="${tone(row.performance.ndx)}">${dailyPct(row.performance.ndx)}</td></tr>`).join('')+'</tbody></table>';
      const pending=$('usFullRatePending');
      pending.hidden=!data.pending;
      if(data.pending)pending.textContent=`${data.pending.start} 开始的${data.pending.kind==='hike'?'加息':'降息'}轮仍在进行。平均值基于已完成的周期。`;
      $('usFullRateResults').hidden=false;
      drawFullRateCycles();
      return true;
    }catch(_){
      status.textContent=fullRateStudy?'更新失败 · 显示上次结果':'完整周期数据暂不可用';
      return false;
    }
  }
  if(typeof ResizeObserver!=='undefined'){
    const fullRateObserver=new ResizeObserver(drawFullRateCycles);
    fullRateObserver.observe($('fullRateHikeChart'));
    fullRateObserver.observe($('fullRateCutChart'));
  }

  const rateLabels={21:'约 1 个月',63:'约 3 个月',126:'约半年',252:'约 1 年'};
  let rateStudy=null,rateDays=252,showRateCycles=false;

  function drawRateCycles(){
    if(!rateStudy||!visible('rateHikeChart'))return;
    const points=returns=>returns.slice(0,rateDays+1).map((value,day)=>({t:day,value}));
    const groups=rateTypes.map(type=>{
      const {cycles,average}=rateStudy.groups[type.key];
      const series=showRateCycles?cycles.filter(cycle=>cycle.returns.length>rateStudy.horizon).map(cycle=>({
        code:cycle.policyDate,color:'#879d9b',points:points(cycle.returns),
      })):[];
      series.push({code:'average',color:type.color,points:points(average)});
      return {type,series};
    });
    const {low,high,yTicks}=studyPercentAxis(groups.flatMap(group=>group.series.flatMap(line=>line.points.map(point=>point.value))));
    for(const {type,series} of groups){
      const box=$(type.prefix+'Chart');
      if(!box.clientWidth)continue;
      box.dataset.rateShow=showRateCycles?'all':'average';
      box.innerHTML=FundChart.svg({start:0,end:rateDays,low,high,series,title:`纳斯达克 100 ${type.name}后累计涨跌幅`},
        box.clientWidth,238,{prefix:type.prefix,formatX:day=>String(Math.round(day)),
          formatY:value=>`${sign(value)}${value}%`,referenceValue:0,yTicks}).html;
      if(showRateCycles){
        const lines=box.querySelectorAll('polyline');
        series.slice(0,-1).forEach((line,i)=>{
          const title=document.createElementNS('http://www.w3.org/2000/svg','title');
          title.textContent=`${line.code} 首次${type.name}`;
          lines[i].append(title);
        });
      }
    }
  }

  async function loadRateCycles(){
    const status=$('rateCycleStatus');
    try{
      const data=await get('/api/finance/nasdaq-rate-cycles');
      if(data.horizon!==252||!rateTypes.every(({key})=>{
        const group=data.groups?.[key];
        return group?.average?.length===253&&group.sampleCount>0&&Array.isArray(group.cycles)&&Array.isArray(group.checkpoints);
      }))throw Error('政策周期数据不完整');
      rateStudy=data;
      status.textContent=`样本截至 ${data.asOf}`;
      $('rateCycleControls').hidden=false;
      const rows=[];
      for(const type of rateTypes){
        const {cycles,average,checkpoints,sampleCount}=data.groups[type.key];
        const pending=cycles.length-sampleCount;
        $(type.prefix+'Samples').textContent=`${sampleCount} 轮完整${pending?` · ${pending} 轮观察未满`:''}`;
        $(type.prefix+'Metrics').innerHTML=checkpoints.map(({day,up})=>
          `<div><span>${rateLabels[day]}</span><strong class="${tone(average[day])}">${dailyPct(average[day])}</strong><small>${up}/${sampleCount} 上涨</small></div>`).join('');
        rows.push(...cycles.map(cycle=>({...cycle,kind:type.name})));
      }
      $('rateCycleTable').innerHTML='<table class="portfolio-table rate-cycle-table"><thead><tr><th scope="col">首次调整日</th><th scope="col">方向</th><th scope="col">调整幅度</th><th scope="col">252 日涨跌幅</th></tr></thead><tbody>'+
        rows.sort((a,b)=>b.policyDate.localeCompare(a.policyDate)).map(cycle=>{
          const observed=cycle.returns.length-1;
          const performance=observed===data.horizon?dailyPct(cycle.returns.at(-1)):
            `已观察 ${observed} 日 · ${dailyPct(cycle.returns.at(-1))}`;
          return `<tr><th scope="row">${esc(cycle.policyDate)}${cycle.baseDate!==cycle.policyDate?`<small>基准 ${esc(cycle.baseDate)}</small>`:''}</th><td>${cycle.kind}</td><td>${sign(cycle.basisPoints)}${cycle.basisPoints} bp</td><td>${performance}</td></tr>`;
        }).join('')+'</tbody></table>';
      drawRateCycles();
      return true;
    }catch(_){
      status.textContent=rateStudy?'更新失败 · 显示上次结果':'周期数据暂不可用';
      if(!rateStudy)for(const {prefix} of rateTypes)$(prefix+'Chart').textContent='暂时无法读取本组走势';
      return false;
    }
  }

  $('rateCycleControls').addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button)return;
    if(button.dataset.rateDays)rateDays=Number(button.dataset.rateDays);
    else showRateCycles=button.dataset.rateShow==='all';
    for(const item of button.parentElement.querySelectorAll('button'))item.setAttribute('aria-pressed',String(item===button));
    drawRateCycles();
  });
  if(typeof ResizeObserver!=='undefined'){
    const observer=new ResizeObserver(drawRateCycles);
    for(const {prefix} of rateTypes)observer.observe($(prefix+'Chart'));
  }

  let stateTeamFlowSeries=[],stateTeamFlowView=null,stateTeamSelectedDate=null,stateTeamDailySeries=null;
  let stateTeamBreakdownTimer=null,stateTeamDisplayedDate=null;
  let stateTeamSharesView=null,stateTeamSharesSelectedDate=null,stateTeamSharesField='shares';
  let stateTeamExchangeShares={funds:[],series:[]};
  const exchangeShareButtons=[...document.querySelectorAll('[data-exchange-share-view]')];
  let stateTeamBenchmark=new Map();
  const shareChangeFormat=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
  const stateTeamBreakdownCache=new Map();
  const flowAmount=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
  const flowAmountText=(value,signed=false)=>Number.isFinite(value)?(signed?sign(value):'')+flowAmount.format(value/1e8):'—';
  function stateTeamBenchmarkReadout(prefix,date){
    if(!$(prefix+'Benchmark').checked)return '';
    const value=stateTeamBenchmark.get(date);
    return value===undefined?' · 沪深 300 当日收盘暂缺':` · 沪深 300 ${flowAmount.format(value)} 点`;
  }
  async function loadStateTeamBenchmark(){
    try{
      const {history,stale}=await get('/api/finance/state-team-benchmark');
      stateTeamBenchmark=new Map(history.map(({date,value})=>[date,value]));
      drawStateTeamFlow();
      drawStateTeamShares();
      return !stale;
    }catch(_){return false;}
  }
  function renderStateTeamBreakdown(){
    const panel=$('stateTeamFlowBreakdown'),date=$('stateTeamFlowDate').value;
    if(!panel.open||!date)return;
    const container=$('stateTeamFlowRows');
    const show=funds=>{
      const ranked=funds.slice().sort((a,b)=>(b.value??-1)-(a.value??-1)||a.code.localeCompare(b.code));
      container.innerHTML=ranked.map(fund=>{
        const owners=fund.owners.map(([name,shares])=>`<div>${esc(name)} · ${flowAmountText(shares)} 亿份</div>`).join('');
        return `<tr><td><strong>${esc(fund.name)}</strong> <small>${esc(fund.code)}</small><details><summary>${esc(fund.report)} 披露${fund.adjustmentPending?' · 待核对折算':''}</summary>${owners}</details></td><td>${flowAmountText(fund.shares)}</td><td>${flowAmountText(fund.value)}</td><td class="${tone(fund.flow)}">${flowAmountText(fund.flow,true)}</td><td class="${tone(fund.modelTrade)}">${flowAmountText(fund.modelTrade,true)}</td></tr>`;
      }).join('')||'<tr><td colspan="5">该日缺少可确认的汇金持仓名单。</td></tr>';
    };
    clearTimeout(stateTeamBreakdownTimer);
    if(stateTeamBreakdownCache.has(date)){
      show(stateTeamBreakdownCache.get(date));
      return;
    }
    container.innerHTML='<tr><td colspan="5">正在读取所选交易日…</td></tr>';
    stateTeamBreakdownTimer=setTimeout(async()=>{
      try{
        const {funds}=await get('/api/finance/state-team-flow?date='+encodeURIComponent(date));
        stateTeamBreakdownCache.set(date,funds);
        if($('stateTeamFlowDate').value===date)show(funds);
      }catch(error){
        if($('stateTeamFlowDate').value===date)container.innerHTML=`<tr><td colspan="5">${esc(error.message)}</td></tr>`;
      }
    },220);
  }
  function showStateTeamDate(index,remember=false){
    const point=stateTeamFlowSeries[index],screen=stateTeamFlowView?.coords[0].points[index];
    if(!point||!screen)return;
    if(remember)stateTeamSelectedDate=point.date;
    const changed=stateTeamDisplayedDate!==point.date;
    stateTeamDisplayedDate=point.date;
    $('stateTeamFlowDate').value=point.date;
    const readout=point.value===null
      ?`模拟总持仓待齐（${point.coverage}/${point.eligible} 只已估值）`
      :`模拟总持仓 ${flowAmountText(point.value)} 亿元（${point.coverage}/${point.eligible} 只）`;
    const flow=point.entry?'纳入新增具名持仓':point.flow===null&&point.flowCoverage<point.eligible
      ?`当日净申赎待齐（${point.flowCoverage}/${point.eligible} 只）`
      :`当日净申赎 ${flowAmountText(point.flow,true)} 亿元`;
    $('stateTeamFlowReadout').textContent=(point.eligible
      ?`${point.date} · ${readout} · ${flow}`
        +(point.disclosed?` · ${point.report} 具名披露`:point.constraint?' · 中报机构份额上限校验':point.retrospective?' · 按后续报告校准':' · 按每日份额变化估算')
      :`${point.date} · 缺少该期具名持仓，金额暂缺`)+stateTeamBenchmarkReadout('stateTeamFlow',point.date);
    $('stateTeamFlowBreakdownSummary').textContent=`查看 ${point.date} 的 ETF 持仓与买卖`;
    moveStateTeamCursor('stateTeamFlow',stateTeamFlowView,screen);
    if(changed)renderStateTeamBreakdown();
  }
  function moveStateTeamCursor(prefix,view,point){
    const line=$(prefix+'Line'),dot=$(prefix+'Dot0');
    line.setAttribute('x1',point.x);line.setAttribute('x2',point.x);
    line.setAttribute('y1',view.T);line.setAttribute('y2',view.h-view.B);
    dot.setAttribute('visibility',point.y===null?'hidden':'visible');
    if(point.y!==null){
      dot.setAttribute('cx',point.x);dot.setAttribute('cy',point.y);
      dot.setAttribute('fill',view.coords[0].color);
    }
    $(prefix+'Cursor').setAttribute('visibility','visible');
  }
  function stateTeamChart(prefix,series,{field,title,color,includeZero=false,connectEntries=false,referenceLevels=[]}){
    const chart=$(prefix+'Chart'),width=chart.clientWidth;
    if(!series.length||!width)return null;
    const points=series.map(point=>({...point,t:Date.parse(point.date),
      value:Number.isFinite(point[field])?point[field]/1e8:null,breakBefore:point.reanchor||(!connectEntries&&point.entry)}));
    const values=points.map(point=>point.value).filter(Number.isFinite);
    const low=Math.min(...values),high=Math.max(...values),padding=Math.max((high-low)*.08,1);
    const start=points[0].t,end=Math.max(points.at(-1).t,start+86400000);
    const model={series:[{code:prefix,color,points}],start,end,
      low:values.length?(includeZero?Math.min(0,low-padding):Math.max(0,low-padding)):0,
      high:values.length?(includeZero?Math.max(0,high+padding):high+padding):1,title};
    if($(prefix+'Benchmark')?.checked){
      const benchmark=points.flatMap(({date,t})=>stateTeamBenchmark.has(date)?[{t,value:stateTeamBenchmark.get(date)}]:[]);
      if(benchmark.length>1){
        model.background={color:'#9cb1c3',axisColor:'#526b80',fill:false,points:benchmark};
        model.title+='与沪深 300 日收盘（右轴）';
      }
    }
    const view=FundChart.svg(model,width,width<650?300:350,{
      prefix,referenceValue:includeZero?0:undefined,referenceLevels,formatY:value=>String(Math.round(value))
    });
    chart.innerHTML=view.html;
    return view;
  }
  function stateTeamStartReference(series,field,unit){
    const date='2024-09-23';
    const value=series.find(point=>point.date===date)?.[field];
    return Number.isFinite(value)?[{
      value:value/1e8,color:'#945d35',label:`${date} · ${flowAmountText(value)} ${unit}`
    }]:[];
  }
  function drawStateTeamFlow(){
    stateTeamFlowView=stateTeamChart('stateTeamFlow',stateTeamFlowSeries,{
      field:'value',title:'汇金系 ETF 模拟持仓金额',color:'#247657',connectEntries:true,
      referenceLevels:stateTeamStartReference(stateTeamFlowSeries,'value','亿元')
    });
    if(!stateTeamFlowView)return;
    const points=stateTeamFlowView.coords[0].points;
    const selected=points.findIndex(point=>point.date===stateTeamSelectedDate);
    const lastValue=points.findLastIndex(point=>point.value!==null);
    showStateTeamDate(selected<0?Math.max(0,lastValue):selected);
  }
  let stateTeamProfit=null,stateTeamProfitView=null;
  let profitDividendsThrough=null;
  function showStateTeamProfitPoint(index){
    const point=stateTeamProfitView?.coords[0].points[index];
    if(!point)return;
    const daily=Number.isFinite(point.dayProfit)?` · 当日盈亏 ${flowAmountText(point.dayProfit,true)} 亿元`:'';
    $('stateTeamProfitReadout').textContent=`${point.date} · 累计盈亏 ${flowAmountText(point.profit,true)} 亿元${daily}`;
    moveStateTeamCursor('stateTeamProfit',stateTeamProfitView,point);
  }
  function drawStateTeamProfit(){
    const range=stateTeamProfit;
    if(!range)return;
    stateTeamProfitView=stateTeamChart('stateTeamProfit',range.points,{
      field:'profit',title:'汇金系 ETF 累计模拟盈亏（亿元）',color:'#247657',includeZero:true
    });
    showStateTeamProfitPoint(range.points.length-1);
  }
  function renderStateTeamProfit(){
    const range=stateTeamProfit;
    if(!range){
      stateTeamProfitView=null;
      $('stateTeamProfitStatus').textContent='模拟盈亏数据暂不可用';
      $('stateTeamProfitMetrics').replaceChildren();
      $('stateTeamProfitReadout').textContent='';
      $('stateTeamProfitChart').replaceChildren();
      $('stateTeamProfitRows').innerHTML='<tr><td colspan="6">暂无模拟盈亏数据</td></tr>';
      return;
    }
    const {latest}=range;
    const pending=range.pausedDate?` · ${range.pausedDate} 持仓或买卖数据待齐`
      :range.pendingDividendDate?` · 分红已核对至 ${profitDividendsThrough}`:'';
    $('stateTeamProfitStatus').textContent=`${range.start} 至 ${latest.date}${pending}`;
    const rate=Number.isFinite(latest.returnPercent)?sign(latest.returnPercent)+flowAmount.format(latest.returnPercent)+'%':'—';
    const metrics=[['累计模拟盈亏（亿元）',flowAmountText(latest.profit,true),tone(latest.profit)],
      ['剔除买卖资金后的收益率',rate,tone(latest.returnPercent)],
      ['模拟净买入（亿元）',flowAmountText(latest.netBuy,true),tone(latest.netBuy)],
      ['累计现金分红（亿元）',flowAmountText(latest.dividend),'neutral'],
      ['期末模拟持仓（亿元）',flowAmountText(latest.value),'neutral']];
    $('stateTeamProfitMetrics').innerHTML=metrics.map(([label,value,color])=>
      `<div class="portfolio-metric"><span>${label}</span><strong class="${color}">${value}</strong></div>`).join('');
    $('stateTeamProfitRows').innerHTML=range.funds.map(fund=>
      `<tr><td>${esc(fund.name)} <small>${esc(fund.code)}</small></td><td>${flowAmountText(fund.initialValue)}</td><td>${flowAmountText(fund.value)}</td><td class="${tone(fund.netBuy)}">${flowAmountText(fund.netBuy,true)}</td><td>${flowAmountText(fund.dividend)}</td><td class="${tone(fund.profit)}"><strong>${flowAmountText(fund.profit,true)}</strong></td></tr>`).join('');
    drawStateTeamProfit();
  }
  function setStateTeamProfit(profit){
    stateTeamProfit=profit?.ranges[0]??null;
    profitDividendsThrough=profit?.dividendsThrough??null;
    renderStateTeamProfit();
  }
  let stateTeamCostRequest=0;
  function renderStateTeamIndexCosts(groups,loading=false){
    const status=$('stateTeamIndexCostStatus'),rows=$('stateTeamIndexCostRows'),funds=$('stateTeamIndexCostFunds');
    const period=groups[0];
    const display=(value,digits)=>Number.isFinite(value)?value.toLocaleString('zh-CN',{minimumFractionDigits:digits,maximumFractionDigits:digits}):'—';
    const pending=groups.some(group=>!group.partial&&!Number.isFinite(group.indexClose));
    status.textContent=period?`${period.start} 至 ${period.date}${loading?' · 正在核对收盘点位':pending?' · 部分收盘点位待补':''}`:'成本数据暂不可用';
    rows.innerHTML=groups.map(group=>{
      const label=`<th scope="row">${esc(group.name)}<br><small>${group.codes.map(esc).join(' + ')}</small></th>`;
      if(group.partial)return `<tr>${label}<td colspan="6">等待同组 ETF 数据齐全</td></tr>`;
      const breakEven=group.netCapital<=0?'净投入已收回':display(group.breakEvenIndex,0);
      const gap=group.indexClose>0&&group.breakEvenIndex>0?(group.breakEvenIndex/group.indexClose-1)*100:null;
      const gapText=gap===null?'—':Math.abs(gap)<0.005?'已在回本点':`${gap<0?'跌':'涨'} ${display(Math.abs(gap),2)}%`;
      return `<tr>${label}<td>${display(group.indexClose,2)}</td><td>${flowAmountText(group.cost)}</td>
        <td class="${tone(group.cumulative)}">${flowAmountText(group.cumulative,true)}</td><td>${display(group.indexCost,0)}</td><td><strong>${breakEven}</strong></td><td>${gapText}</td></tr>`;
    }).join('')||'<tr><td colspan="7">暂无成本数据</td></tr>';
    funds.innerHTML=groups.flatMap(group=>group.funds).map(fund=>
      `<tr><th scope="row">${esc(fund.name)} <small>${esc(fund.code)}</small></th><td>${display(fund.unitCost,4)}</td><td>${flowAmountText(fund.cost)}</td>
        <td class="${tone(fund.realized)}">${flowAmountText(fund.realized,true)}</td><td class="${tone(fund.unrealized)}">${flowAmountText(fund.unrealized,true)}</td>
        <td>${flowAmountText(fund.dividend)}</td><td class="${tone(fund.cumulative)}">${flowAmountText(fund.cumulative,true)}</td></tr>`
    ).join('')||'<tr><td colspan="7">暂无成本数据</td></tr>';
  }
  async function loadStateTeamIndexCosts(base=[]){
    const request=++stateTeamCostRequest;
    renderStateTeamIndexCosts(base,base.length>0);
    if(!base.length)return;
    try{
      const {groups}=await get('/api/finance/state-team-index-costs');
      if(request===stateTeamCostRequest)renderStateTeamIndexCosts(groups?.[0]?.date===base[0].date?groups:base);
    }catch(_){
      if(request===stateTeamCostRequest)renderStateTeamIndexCosts(base);
    }
  }
  for(const eventName of ['pointermove','pointerdown'])$('stateTeamProfitChart').addEventListener(eventName,event=>
    selectStateTeamChartPoint(event,stateTeamProfitView,showStateTeamProfitPoint));
  function showStateTeamShares(index,remember=false){
    const {series,funds}=stateTeamExchangeShares;
    const point=series[index],screen=stateTeamSharesView?.coords[0].points[index];
    if(!point||!screen)return;
    if(remember)stateTeamSharesSelectedDate=point.date;
    $('stateTeamSharesDay').value=String(index);
    const holdings=Number.isFinite(point.shares)?`合计 ${flowAmountText(point.shares)} 亿份（${point.listed} 只）`
      :`份额待齐（${point.coverage}/${point.listed} 只）`;
    const change=Number.isFinite(point.change)?`较上日 ${flowAmountText(point.change,true)} 亿份`:'较上日 —';
    const event=point.entry?' · 科创 50 ETF 易方达上市':point.converted?.length?' · 当日有份额折算':'';
    $('stateTeamSharesReadout').textContent=`${point.date} · ${holdings} · ${change}${event}`+stateTeamBenchmarkReadout('stateTeamShares',point.date);
    $('stateTeamExchangeShareRows').innerHTML=funds.map(({code,name,listedSince},i)=>{
      const delta=point.changes[i];
      const formatted=Number.isFinite(delta)?sign(delta)+shareChangeFormat.format(delta/1e4):'—';
      const note=point.converted?.includes(code)?' · 份额折算':'';
      const total=listedSince&&point.date<listedSince?'未上市':flowAmountText(point.perFund[i]);
      return `<tr data-code="${esc(code)}"><th scope="row"><strong>${esc(name)}</strong> <small>${esc(code)}${note}</small></th>
        <td>${total}</td><td class="${tone(delta)}">${formatted}</td></tr>`;
    }).join('');
    moveStateTeamCursor('stateTeamShares',stateTeamSharesView,screen);
  }
  function drawStateTeamShares(){
    const {series,funds}=stateTeamExchangeShares;
    const changes=stateTeamSharesField==='change';
    const title=changes?'8 只 ETF 每日场内份额增减（亿份）':'8 只 ETF 场内总份额走势（亿份）';
    stateTeamSharesView=stateTeamChart('stateTeamShares',series,{
      field:stateTeamSharesField,title,color:'#376e9b',includeZero:changes,
      referenceLevels:changes?[]:stateTeamStartReference(series,'shares','亿份')
    });
    if(!stateTeamSharesView)return;
    const latest=series.findLastIndex(point=>Number.isFinite(point.shares));
    const slider=$('stateTeamSharesDay'),status=$('stateTeamSharesStatus'),newest=series.at(-1);
    const pending=newest.coverage<funds.length?` · ${newest.date} ${newest.coverage}/${funds.length} 只已到`:'';
    status.textContent=latest<0?'份额数据待齐':`最新完整份额 ${series[latest].date}${pending}`;
    slider.max=String(series.length-1);
    slider.disabled=series.length<2;
    const selected=series.findIndex(point=>point.date===stateTeamSharesSelectedDate);
    showStateTeamShares(selected<0?Math.max(0,latest):selected);
  }
  for(const button of exchangeShareButtons)button.addEventListener('click',()=>{
    stateTeamSharesField=button.dataset.exchangeShareView;
    for(const item of exchangeShareButtons)item.setAttribute('aria-pressed',String(item===button));
    drawStateTeamShares();
  });
  $('stateTeamFlowBenchmark').addEventListener('change',drawStateTeamFlow);
  $('stateTeamSharesBenchmark').addEventListener('change',drawStateTeamShares);
  function renderStateTeamDaily(){
    if(!$('stateTeamFlowDaily').open||stateTeamDailySeries===stateTeamFlowSeries)return;
    stateTeamDailySeries=stateTeamFlowSeries;
    $('stateTeamFlowDailyRows').innerHTML=stateTeamFlowSeries.slice().reverse().map(point=>
      `<tr><td>${esc(point.date)}${point.disclosed?' · 具名披露':point.constraint?' · 机构上限校验':''}</td><td>${flowAmountText(point.value)}</td><td class="${tone(point.flow)}">${flowAmountText(point.flow,true)}</td><td>${point.eligible?`${point.coverage}/${point.eligible}`:'缺少具名持仓'}</td></tr>`).join('');
  }
  function renderStateTeamValueComparison(comparison){
    const status=$('stateTeamShareComparisonStatus');
    const table=$('stateTeamShareComparisonRows');
    if(!comparison){
      status.textContent='市值数据暂不可用';
      return;
    }
    const price=value=>Number.isFinite(value)?value.toFixed(3)+' 元/份':'—';
    const percent=value=>Number.isFinite(value)?sign(value)+flowAmount.format(value)+'%':'—';
    const latestCount=comparison.funds.filter(fund=>fund.date===comparison.latestDate).length;
    status.textContent=comparison.latestDate?`${comparison.latestDate} · ${latestCount}/${comparison.funds.length} 只已更新`:'等待份额与收盘价';
    table.innerHTML=comparison.funds.map(fund=>
      `<tr data-code="${esc(fund.code)}"><th scope="row"><strong>${esc(fund.name)}</strong><small>${esc(fund.code)}</small></th>
        <td>${flowAmountText(fund.referenceValue)}<small>${price(fund.referenceClose)}</small></td>
        <td>${flowAmountText(fund.annualValue)}<small>${price(fund.annualClose)}</small></td>
        <td><strong>${flowAmountText(fund.currentValue)}</strong><small>${price(fund.currentClose)} · ${esc(fund.date??'—')}</small></td>
        <td class="${tone(fund.gap)}"><strong>${flowAmountText(fund.gap,true)}</strong><small>${percent(fund.gapPercent)}</small></td>
        <td>${flowAmountText(fund.annualHuijinValue)}</td><td>${flowAmountText(fund.estimatedHuijinValue)}</td></tr>`
    ).join('');
  }
  function stateTeamRatioCard(id,label,ratio,dateLabel){
    const available=Number.isFinite(ratio?.percent);
    const percent=available?flowAmount.format(ratio.percent)+'%':'—';
    const details=available?`<span>${dateLabel} ${esc(ratio.date)}</span><span>${flowAmountText(ratio.value)} ÷ ${flowAmountText(ratio.referenceValue)} 亿元</span>`:'<span>等待同口径的完整估值</span>';
    return `<div id="${id}" class="portfolio-metric"><span>${label}</span><strong class="neutral">${percent}</strong>${details}</div>`;
  }
  async function loadStateTeamAmount(refresh=false){
    const status=$('stateTeamFlowStatus');
    try{
      const {latest,series,funds,trackedFunds,lastReport,valueComparison,holdingRatio,annualHoldingRatio,exchangeShares,profit,indexCosts,sync}=await get('/api/finance/state-team-flow'+(refresh?'?refresh=1':''));
      setStateTeamProfit(profit);
      void loadStateTeamIndexCosts(indexCosts);
      renderStateTeamValueComparison(valueComparison);
      const newest=exchangeShares?.series.at(-1);
      const missingShares=sync?.missingShares??[];
      const incomplete=newest&&(!latest||newest.date>latest.date);
      const pending=incomplete
        ?` · ${newest.date} ${missingShares.length?`份额待齐（${newest.coverage}/${newest.listed} 只，缺 ${missingShares.join('、')}）`:'等待同日净值'}`:'';
      const checking=sync?.checking?' · 正在同步':incomplete?' · 自动补查':'';
      const fallback=sync?.fallbackShares?.length?` · ${sync.fallbackShares.join('、')} 份额由 ETF.run 补齐，待深交所校核`:'';
      status.textContent=`跟踪 ${trackedFunds} 只 ETF · 最近具名披露期 ${lastReport} · 最新完整估值 ${latest?.date??'暂缺'}${pending}${checking}${fallback}`;
      const holdingMetrics=[['模拟总持仓',latest?.value],['最近估值日净申赎',latest?.flow],['模拟净买卖',latest?.modelTrade]].map(([label,value],index)=>
        `<div class="portfolio-metric"><span>${label}（亿元）</span><strong class="${index?tone(value):'neutral'}">${flowAmountText(value,index>0)}</strong></div>`);
      holdingMetrics.splice(1,0,
        stateTeamRatioCard('stateTeamHoldingRatio','占 2024 年 9 月 23 日启动持仓',holdingRatio,'最新完整估值'),
        stateTeamRatioCard('stateTeamAnnualHoldingRatio','占 2025 年末公示持仓',annualHoldingRatio,'最新完整收盘'));
      $('stateTeamFlowMetrics').innerHTML=holdingMetrics.join('');
      for(const point of series.slice(-6))stateTeamBreakdownCache.delete(point.date);
      if(latest)stateTeamBreakdownCache.set(latest.date,funds);
      stateTeamFlowSeries=series;
      if(exchangeShares?.series?.length)stateTeamExchangeShares=exchangeShares;
      const date=$('stateTeamFlowDate');
      date.min=series[0].date;date.max=series.at(-1).date;date.disabled=false;
      $('stateTeamFlowDailySummary').textContent=`逐日明细（${series.length.toLocaleString('zh-CN')} 个交易日）`;
      drawStateTeamFlow();
      drawStateTeamShares();
      renderStateTeamDaily();
      renderStateTeamBreakdown();
      return true;
    }catch(error){
      status.textContent=stateTeamFlowSeries.length?'更新失败，图中为最近一次估值':error.message;
      if(!stateTeamFlowSeries.length)renderStateTeamIndexCosts([]);
      $('stateTeamProfitStatus').textContent=stateTeamProfit?'更新失败，保留上次盈亏':'模拟盈亏数据暂不可用';
      $('stateTeamSharesStatus').textContent=stateTeamFlowSeries.length?'更新失败，显示上次份额':'份额数据暂不可用';
      $('stateTeamShareComparisonStatus').textContent=stateTeamFlowSeries.length?'更新失败，显示上次数据':'市值数据暂不可用';
      return false;
    }
  }
  function selectStateTeamChartPoint(event,view,select){
    const svg=event.currentTarget.querySelector('svg');
    if(!view||!svg)return;
    const pos=svg.createSVGPoint();
    pos.x=event.clientX;pos.y=event.clientY;
    const x=pos.matrixTransform(svg.getScreenCTM().inverse()).x;
    const points=view.coords[0].points;
    const nearest=points.reduce((best,point,index)=>Math.abs(point.x-x)<Math.abs(points[best].x-x)?index:best,0);
    select(nearest,true);
  }
  for(const type of ['pointermove','pointerdown']){
    $('stateTeamFlowChart').addEventListener(type,event=>selectStateTeamChartPoint(event,stateTeamFlowView,showStateTeamDate));
    $('stateTeamSharesChart').addEventListener(type,event=>selectStateTeamChartPoint(event,stateTeamSharesView,showStateTeamShares));
  }
  $('stateTeamSharesDay').addEventListener('input',event=>showStateTeamShares(Number(event.target.value),true));
  $('stateTeamFlowChart').addEventListener('keydown',event=>{
    if(!stateTeamFlowView||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const current=stateTeamFlowSeries.findIndex(point=>point.date===$('stateTeamFlowDate').value);
    const last=stateTeamFlowSeries.length-1;
    const next=event.key==='Home'?0:event.key==='End'?last:current+(event.key==='ArrowLeft'?-1:1);
    showStateTeamDate(Math.max(0,Math.min(last,next)),true);
  });
  $('stateTeamFlowDate').addEventListener('change',event=>{
    const date=event.target.value;
    if(!date)return;
    const index=stateTeamFlowSeries.findLastIndex(point=>point.date<=date);
    showStateTeamDate(Math.max(0,index),true);
  });
  $('stateTeamFlowDaily').addEventListener('toggle',renderStateTeamDaily);
  $('stateTeamFlowBreakdown').addEventListener('toggle',renderStateTeamBreakdown);
  if(typeof ResizeObserver!=='undefined'){
    new ResizeObserver(drawStateTeamFlow).observe($('stateTeamFlowChart'));
    new ResizeObserver(drawStateTeamShares).observe($('stateTeamSharesChart'));
    new ResizeObserver(drawStateTeamProfit).observe($('stateTeamProfitChart'));
  }

  let stateTeamRequest=0;
  async function loadStateTeam(){
    const sequence=++stateTeamRequest;
    const reportInput=$('stateTeamReport');
    const params=new URLSearchParams({sort:$('stateTeamSort').value});
    if(reportInput.value)params.set('report',reportInput.value);
    const status=$('stateTeamStatus');
    status.textContent='正在读取公开披露…';
    const displayNumber=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
    const display=(value,unit=1)=>Number.isFinite(value)?displayNumber.format(value/unit):'—';
    try{
      const {reports,report,holdings,institutions}=await get('/api/finance/state-team?'+params);
      if(sequence!==stateTeamRequest)return false;
      reportInput.replaceChildren(new Option('最新完整报告期',''),...reports.map(row=>
        new Option(row.date+(row.complete?'':'（披露中）'),row.date)));
      reportInput.value=params.get('report')??'';
      status.textContent='报告期 '+report.date+(report.complete?'':' · 披露中');
      $('stateTeamStocks').innerHTML=holdings.rows.map(row=>
        `<tr><td><strong>${esc(row.name)}</strong> <small>${esc(row.code)}</small></td><td>${display(row.institutions)}</td><td>${display(row.value,1e8)}</td><td>${display(row.shares,1e4)}</td><td class="${tone(row.shareChange)}">${sign(row.shareChange)}${display(row.shareChange,1e4)}</td><td>${Number.isFinite(row.ratio)?display(row.ratio)+'%':'—'}</td></tr>`).join('')
        ||'<tr><td colspan="6">该报告期暂无符合排序条件的持仓。</td></tr>';
      $('stateTeamStockCount').textContent=`显示 ${holdings.rows.length} 只 · 符合条件 ${holdings.total} 只`;
      $('stateTeamInstitutions').innerHTML=institutions.rows.map(row=>{
        const share=Number.isFinite(row.valueShare)?(row.valueShare>0&&row.valueShare<.01?'&lt;0.01%':display(row.valueShare)+'%'):'—';
        return `<tr><td><strong>${esc(row.name)}</strong></td><td><strong>${share}</strong></td><td>${display(row.value,1e8)}</td><td>${display(row.count)}</td><td>${esc(row.topStocks.join('、')||'—')}</td></tr>`;
      }).join('')||'<tr><td colspan="5">该报告期暂无机构汇总。</td></tr>';
      const totalValue=Number.isFinite(institutions.totalValue)?` · 合计 ${display(institutions.totalValue,1e8)} 亿元`:' · 占比暂不可用';
      $('stateTeamInstitutionCount').textContent=`显示 ${institutions.rows.length} 家 · 共纳入 ${institutions.total} 家${totalValue}`;
      return true;
    }catch(error){
      if(sequence!==stateTeamRequest)return false;
      status.textContent=error.message;
      $('stateTeamStocks').innerHTML='<tr><td colspan="6">持仓暂未加载，请刷新本栏。</td></tr>';
      $('stateTeamInstitutions').innerHTML='<tr><td colspan="5">机构持仓暂未加载。</td></tr>';
      $('stateTeamStockCount').textContent='';
      $('stateTeamInstitutionCount').textContent='';
      return false;
    }
  }
  for(const id of ['stateTeamReport','stateTeamSort'])$(id).addEventListener('change',()=>void refresh(true));

  const futuresProduct=$('stateTeamFuturesProduct'),futuresContract=$('stateTeamFuturesContract');
  const positionsByProduct=new Map();
  const positionNumber=new Intl.NumberFormat('zh-CN');
  let positionsRequest=0;
  function signedPositionCell(value){
    return '<td class="'+tone(value)+'">'+(value===null?'—':sign(value)+positionNumber.format(value))+'</td>';
  }
  function renderFuturesPositions(){
    const data=positionsByProduct.get(futuresProduct.value);
    const selected=data?.contracts.find(item=>item.contract===futuresContract.value);
    $('stateTeamFuturesRankings').hidden=!selected;
    if(!selected)return;
    for(const [side,id] of [['long','stateTeamFuturesLong'],['short','stateTeamFuturesShort']]){
      $(id).innerHTML=selected[side].map(({rank,name,volume,change})=>
        '<tr><td>'+rank+'</td><td>'+esc(name)+'</td><td>'+positionNumber.format(volume)+'</td>'+
        signedPositionCell(change)+'</tr>').join('');
    }
    const {longTotal,shortTotal,volume,members}=selected.net;
    const netValue=$('stateTeamFuturesNetValue');
    const direction=volume>0?'净多 ':volume<0?'净空 ':'';
    netValue.className=tone(volume);
    netValue.textContent=direction+positionNumber.format(Math.abs(volume))+' 手';
    $('stateTeamFuturesNetTotals').textContent='多单 '+positionNumber.format(longTotal)+' 手 · 空单 '+positionNumber.format(shortTotal)+' 手';
    $('stateTeamFuturesNetRows').innerHTML=members.map(row=>
      '<tr><td>'+esc(row.name)+'</td><td>'+positionNumber.format(row.long)+'</td><td>'+positionNumber.format(row.short)+'</td>'+
      signedPositionCell(row.volume)+signedPositionCell(row.change)+'</tr>').join('')||
      '<tr><td colspan="5">该合约暂无同时上多空榜的席位。</td></tr>';
  }
  function selectFuturesContracts(data, prior){
    const options=data?.contracts??[];
    futuresContract.replaceChildren(...(options.length?options.map(item=>new Option(item.contract,item.contract)):
      [new Option('暂无数据','')]));
    if(options.some(item=>item.contract===prior))futuresContract.value=prior;
    futuresContract.disabled=!options.length;
    renderFuturesPositions();
  }
  async function loadStateTeamFutures(){
    if(!futuresProduct||!futuresContract)return false;
    const sequence=++positionsRequest,product=futuresProduct.value;
    const status=$('stateTeamFuturesStatus'),previous=positionsByProduct.get(product);
    const selection=futuresContract.value;
    selectFuturesContracts(previous,selection);
    status.textContent=previous?'交易日 '+previous.tradingDay+' · 检查更新…':'正在读取机构多空持仓…';
    try{
      const data=await get('/api/finance/state-team-futures?'+new URLSearchParams({product}));
      if(sequence!==positionsRequest)return false;
      positionsByProduct.set(product,data);
      selectFuturesContracts(data,futuresContract.value);
      status.textContent='交易日 '+data.tradingDay+(data.stale?' · 显示上次数据':'');
      return !data.stale;
    }catch(error){
      if(sequence!==positionsRequest)return false;
      status.textContent=previous?'交易日 '+previous.tradingDay+' · 更新失败，显示上次数据':error.message;
      return false;
    }
  }
  futuresProduct?.addEventListener('change',()=>void loadStateTeamFutures());
  futuresContract?.addEventListener('change',renderFuturesPositions);

  const usMacroMetrics=[
    {id:'cpi',name:'美国 CPI',label:'同比',kind:'inflation'},
    {id:'coreCpi',name:'核心 CPI',label:'同比',kind:'inflation'},
    {id:'corePce',name:'核心 PCE',label:'同比',kind:'inflation'},
    {id:'policy',name:'美联储政策利率',label:'联邦基金目标区间',kind:'policy'},
    {id:'treasury',name:'美国国债收益率',label:'10 年期',kind:'treasury'},
    {id:'payrolls',name:'非农新增就业',label:'季调月度变化',kind:'payrolls'},
    {id:'unemployment',name:'美国失业率',label:'季调',kind:'monthly'},
    {id:'gdp',name:'美国实际 GDP',label:'环比折年率',kind:'quarter'},
  ];
  const usMacroReleases=[['cpi','CPI'],['employment','非农与失业率'],['pce','PCE'],['gdp','实际 GDP']];
  const macroPercent=(value,digits=1)=>Number.isFinite(value)?fmt(value,digits)+'%':'—';
  const macroJobs=value=>Number.isFinite(value)?`${sign(value)}${fmt(value/10000,1)} 万人`:'—';

  function renderUsMacroCard({name,label,kind},point){
    let caption=label,value='—',details='数据暂未更新',date='';
    if(point){
      date=point.date.slice(0,7);
      value=macroPercent(point.value);
      details=`前值 ${macroPercent(point.previous)}`;
      switch(kind){
        case 'inflation':
          if(point.value===null){
            caption='环比';
            value=macroPercent(point.monthOverMonth);
            details=`当月同比暂无 · 前月同比 ${macroPercent(point.previous)}`;
          }else details=`环比 ${macroPercent(point.monthOverMonth)} · 前月同比 ${macroPercent(point.previous)}`;
          break;
        case 'policy':
          value=`${fmt(point.low)}–${macroPercent(point.high,2)}`;
          details=point.changedOn?`上次调整 ${point.changedOn} 生效`:'美联储目标区间';
          date=point.date;
          break;
        case 'treasury': value=macroPercent(point.value,2);details=`2 年期 ${macroPercent(point.twoYear,2)}`;date=point.date;break;
        case 'payrolls': value=macroJobs(point.value);details=`前值 ${macroJobs(point.previous)}`;break;
        case 'quarter': date=`${point.date.slice(0,4)} 年第 ${Math.ceil(Number(point.date.slice(5,7))/3)} 季`;break;
      }
    }
    return `<article class="daily-card board-market-card us-macro-card"><b class="board-quote-name">${name}</b>
      <span class="daily-label">${caption}</span><strong class="board-quote-value">${value}</strong>
      <span class="daily-date">${details}</span>${date?`<span class="daily-date">${date}</span>`:''}</article>`;
  }

  async function loadUsMacroData(){
    const cards=$('usMacroCards'),status=$('usMacroStatus');
    try{
      const data=await get('/api/finance/us-macro');
      cards.innerHTML=usMacroMetrics.map(metric=>renderUsMacroCard(metric,data.metrics[metric.id])).join('');
      $('usMacroReleases').innerHTML=usMacroReleases.map(([id,name])=>{
        const dates=data.releases[id];
        return `<div><b>${name}</b>
          <span>最近公布 ${esc(dates?.last||'—')}</span><span>下次 ${esc(dates?.next||'待公布')}</span></div>`;
      }).join('');
      const complete=usMacroMetrics.every(metric=>data.metrics[metric.id]);
      status.textContent=complete?'自动更新':'部分数据暂未更新';
      return complete;
    }catch(_){
      const hasData=Boolean(cards.querySelector('article'));
      status.textContent=hasData?'更新失败 · 显示上次数据':'数据暂不可用';
      if(!hasData)cards.innerHTML='<div class="empty">暂时无法读取美国宏观数据，请刷新本栏。</div>';
      return false;
    }
  }

  let latestFedRateMarket=FedRateMarket.snapshot;
  const fedRatePercent=new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:2});
  const fedRateTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function renderFedRateMarket(data,live){
    const status=$('fedRateMarketStatus'),cards=$('fedRateMarketCards');
    if(!data){
      status.textContent='下一场会议报价暂未获取';
      cards.innerHTML='<div class="empty">暂时无法获取报价，请稍后刷新本栏。</div>';
      return;
    }
    status.textContent=`${data.meetingDate} 决议 · ${live?'读取于':'最近一次快照'} ${fedRateTime.format(data.observedAt)}（北京时间）`;
    cards.innerHTML=data.outcomes.map(({label,probability})=>
      `<article class="daily-card board-market-card us-macro-card"><b class="board-quote-name">${esc(label)}</b><strong class="board-quote-value">${fedRatePercent.format(probability)}</strong></article>`
    ).join('');
  }
  async function loadFedRateMarket(){
    const upcoming=()=>FedRateMarket.isUpcoming(latestFedRateMarket.meetingDate,Date.now())?latestFedRateMarket:null;
    if(!$('fedRateMarketCards').children.length)renderFedRateMarket(upcoming(),false);
    try{
      const response=await fetch(FedRateMarket.endpoint,{
        credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(7000)
      });
      if(!response.ok)throw Error('报价暂不可用');
      const data=FedRateMarket.parseEvents(await response.json(),Date.now());
      if(!data)throw Error('未找到完整的会议报价');
      latestFedRateMarket=data;
      renderFedRateMarket(data,true);
      return true;
    }catch(_){
      renderFedRateMarket(upcoming(),false);
      return false;
    }
  }

  let dividendTurnoverMonths=[],dividendBacktestSeries=[],dividendBacktestView=null,dividendBacktestDay=0;
  const dividendBacktestColors=['#1d8065','#486fc0','#b16429'];
  function selectDividendBacktestDay(index){
    const view=dividendBacktestView;
    if(!view)return;
    const {coords,T,h,B}=view;
    dividendBacktestDay=Math.max(1,Math.min(coords[0].points.length-1,index));
    const points=coords.map(series=>series.points[dividendBacktestDay]);
    const {date,x}=points[0];
    $('dividendBacktestReadout').innerHTML=points.map((point,i)=>`<div><i class="chart-dot" style="background:${coords[i].color}"></i><b>${esc(coords[i].name)}</b><span>${date} · 净值 ${fmt(point.value)}</span></div>`).join('');
    $('dividendStudyCursor').setAttribute('visibility','visible');
    for(const [key,value] of Object.entries({x1:x,x2:x,y1:T,y2:h-B}))$('dividendStudyLine').setAttribute(key,String(value));
    points.forEach((point,i)=>{
      const dot=$('dividendStudyDot'+i);
      dot.setAttribute('cx',String(point.x));
      dot.setAttribute('cy',String(point.y));
      dot.setAttribute('fill',coords[i].color);
    });
  }
  function drawDividendBacktestChart(){
    const box=$('dividendBacktestChart');
    if(!dividendBacktestSeries.length||!visible('dividendBacktestChart')||!box.clientWidth)return;
    const series=dividendBacktestSeries,points=series[0].points;
    const values=series.flatMap(item=>item.points.map(point=>point.value));
    const low=Math.min(...values),high=Math.max(...values),pad=Math.max(1,(high-low)*.1);
    const model={series,start:points[0].t,end:points.at(-1).t,low:low-pad,high:high+pad,
      comparison:'period100',label:'组合净值',title:'低换手率与高股息率策略每日净值'};
    dividendBacktestView=FundChart.svg(model,box.clientWidth,box.clientWidth<600?275:340,{prefix:'dividendStudy',referenceValue:100});
    box.innerHTML=dividendBacktestView.html;
    selectDividendBacktestDay(dividendBacktestDay||points.length-1);
  }
  function drawDividendBacktest(result){
    const {start,end,metrics,points,monthly,benchmarks}=result;
    const count=result.rebalanceCount??monthly.length;
    $('dividendBacktestStatus').textContent=`${start} 至 ${end} · ${points.length} 个交易日 · ${count} 次月初调仓`;
    const cards=[['区间收益',pct(metrics.totalReturn),tone(metrics.totalReturn)],
      ['年化收益',pct(metrics.annualized),tone(metrics.annualized)],['最大回撤',pct(metrics.maxDrawdown),'down'],
      ['夏普比率',fmt(metrics.sharpe),'neutral'],['月均单边换手率',fmt(metrics.meanTurnover*100)+'%','neutral']];
    $('dividendBacktestMetrics').innerHTML=cards.map(([name,value,color])=>`<div class="portfolio-metric"><span>${name}</span><strong class="${color}">${value}</strong></div>`).join('');
    const lines=[{code:'dividend-strategy',name:'低换手率 × 高股息率',points,metrics},...benchmarks];
    $('dividendBacktestComparisons').innerHTML=lines.map(({name,metrics:m},index)=>
      `<tr><th scope="row"><i class="chart-dot" style="background:${dividendBacktestColors[index]}"></i>${esc(name)}</th>
      <td class="${tone(m.totalReturn)}">${pct(m.totalReturn)}</td><td class="${tone(m.annualized)}">${pct(m.annualized)}</td>
      <td class="down">${pct(m.maxDrawdown)}</td><td>${durationText(m.longestDrawdown)}</td><td>${fmt(m.sharpe)}</td></tr>`).join('');
    $('dividendBacktestMonths').innerHTML=monthly.slice().reverse().map(month=>{
      if(month.rebalance===false){
        return `<tr><th scope="row">期初持仓 · ${esc(month.date)}</th><td>${esc(month.end)}</td>
        <td class="${tone(month.return)}">${pct(month.return)}</td><td>—</td><td>—</td><td>—</td></tr>`;
      }
      const trades=month.blocked.map(order=>`${esc(order.code)} ${esc(order.side)}（${esc(order.reason)}）`).join('、');
      return `<tr><th scope="row">${month.date}</th><td>${month.end}</td><td class="${tone(month.return)}">${pct(month.return)}</td>
      <td>${month.date===(result.initialRebalance??start)?'首次建仓':fmt(month.turnover*100)+'%'}</td><td>${fmt(month.cashWeight*100)}%</td><td>${trades||'—'}</td></tr>`;
    }).join('');
    $('dividendBacktestInitial').textContent=result.initialRebalance&&result.initialRebalance<start?
      `期初沿用 ${result.initialRebalance} 的调仓结果，${start} 开盘时将组合资产归一为 100。`:
      '期初从现金开始，首次建仓费用计入策略收益。';
    dividendBacktestSeries=lines.map((line,index)=>({code:line.code,name:line.name,color:dividendBacktestColors[index],
      points:[{date:start,t:Date.parse(start)-1,value:100},...line.points.map(point=>({...point,t:Date.parse(point.date)}))]}));
    $('dividendBacktestResults').hidden=false;
    drawDividendBacktestChart();
  }
  function drawDividendTurnover(){
    const date=$('dividendTurnoverMonth').value;
    const month=dividendTurnoverMonths.find(item=>item.date===date);
    if(!month)return;
    $('dividendTurnoverStatus').textContent=`${month.date} 调仓 · ${month.signalDate} 信号 · ${month.universe.toLocaleString('zh-CN')} 只参与排名`;
    $('dividendTurnoverRows').innerHTML=month.holdings.map(stock=>
      `<tr><td>${stock.rank}</td><th scope="row">${esc(stock.name)} <small>${esc(stock.code)}</small></th>
        <td>${fmt(stock.turnover)}%</td><td>${fmt(stock.dividendYield)}%</td><td>${fmt(stock.turnoverScore)}</td>
        <td>${fmt(stock.dividendScore)}</td><td><strong>${fmt(stock.score)}</strong></td>
        <td>${fmt(stock.weight*100,0)}%</td><td>${esc(stock.marketStatus)}</td></tr>`).join('');
  }
  async function loadDividendTurnover(){
    try{
      const {months,backtest}=await get('/api/finance/dividend-turnover-strategy');
      if(!months.length)throw Error('暂无月度选股记录');
      const select=$('dividendTurnoverMonth'),selected=select.value;
      dividendTurnoverMonths=months.slice().reverse();
      select.replaceChildren(...dividendTurnoverMonths.map(month=>new Option(month.date.slice(0,7),month.date)));
      if(months.some(month=>month.date===selected))select.value=selected;
      select.disabled=false;
      drawDividendTurnover();
      if(backtest?.points?.length)drawDividendBacktest(backtest);
      else $('dividendBacktestStatus').textContent='回测暂不可用';
      return true;
    }catch{
      $('dividendTurnoverStatus').textContent=dividendTurnoverMonths.length?'刷新失败，显示上次名单':'月度名单暂不可用';
      $('dividendBacktestStatus').textContent=dividendBacktestSeries.length?'刷新失败，显示上次回测':'回测暂不可用';
      return false;
    }
  }
  $('dividendTurnoverMonth')?.addEventListener('change',drawDividendTurnover);
  $('dividendBacktestChart')?.addEventListener('pointermove',event=>{
    if(!dividendBacktestView)return;
    const {coords,w}=dividendBacktestView,rect=event.currentTarget.getBoundingClientRect();
    const x=(event.clientX-rect.left)/rect.width*w;
    const points=coords[0].points;
    const next=points.findIndex((point,index)=>index>0&&point.x>=x);
    if(next<0)selectDividendBacktestDay(points.length-1);
    else selectDividendBacktestDay(next>1&&x-points[next-1].x<points[next].x-x?next-1:next);
  });
  $('dividendBacktestChart')?.addEventListener('keydown',event=>{
    const step=event.key==='ArrowLeft'?-1:event.key==='ArrowRight'?1:0;
    if(step){event.preventDefault();selectDividendBacktestDay(dividendBacktestDay+step);}
  });
  if(hasResearch&&typeof ResizeObserver!=='undefined')new ResizeObserver(drawDividendBacktestChart).observe($('dividendBacktestChart'));

  const quotaStates={open:'开放申购',limited:'限额申购',paused:'暂停申购',closed:'封闭期',offering:'认购期',unknown:'待核实'};
  let nasdaqQuota=null;
  let nasdaqQuotaYear=null,nasdaqQuotaView=null,nasdaqQuotaDate=null,nasdaqQuotaMonths=0;
  let quotaDetailRequest=0;
  let overseasQuotaView=null,overseasQuotaDate=null;
  const overseasQuotaColors={'001668':'#3e63bb','016701':'#a95a1c',nasdaq:'#0c7566'};
  const formatQuotaAxis=value=>value>=10000?`${+(value/10000).toFixed(1)}万`:String(Math.round(value));

  function calendarMonthsBefore(timestamp,months){
    const date=new Date(timestamp);
    const day=date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth()-months,1);
    const lastDay=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
    date.setUTCDate(Math.min(day,lastDay));
    return date.getTime();
  }

  function quotaTotalText(point){
    if(point.total===null)return '暂无可加总额度';
    const amount=point.total.toLocaleString('zh-CN',{maximumFractionDigits:2})+' 元';
    return point.unknown||point.unlimited?'已知 '+amount:amount;
  }

  function quotaCoverageText(point){
    return [point.unknown?`${point.unknown} 个份额额度待核`:null,
      point.unlimited?`${point.unlimited} 个份额开放申购未标上限`:null].filter(Boolean).join(' · ');
  }

  function showNasdaqQuotaPoint(index){
    const point=nasdaqQuotaView?.coords[0].points[index];
    if(!point)return;
    nasdaqQuotaDate=point.date;
    const source={announcement:'公告回推',snapshot:'当日快照',live:'当日更新',missing:'无记录'}[point.source];
    $('nasdaqQuotaDay').textContent=[point.date,quotaTotalText(point),quotaCoverageText(point),source].filter(Boolean).join(' · ');
    moveStateTeamCursor('nasdaqQuota',nasdaqQuotaView,point);
  }

  function drawNasdaqQuotaHistory(){
    const chart=$('nasdaqQuotaChart');
    const width=chart.clientWidth;
    if(!nasdaqQuotaYear||!width)return;
    const {start,end,series}=nasdaqQuotaYear;
    const last=Date.parse(end);
    const first=nasdaqQuotaMonths?Math.max(Date.parse(start),calendarMonthsBefore(last,nasdaqQuotaMonths)):Date.parse(start);
    $('nasdaqQuotaYearStatus').textContent=new Date(first).toISOString().slice(0,10)+' 至 '+end;
    const points=series.filter(point=>Date.parse(point.date)>=first).map(point=>({...point,t:Date.parse(point.date),value:point.total}));
    const values=points.map(point=>point.value).filter(Number.isFinite);
    if(!values.length){
      nasdaqQuotaView=null;
      chart.innerHTML='<div class="empty">该区间暂无可绘制的额度记录</div>';
      $('nasdaqQuotaDay').textContent='';
      return;
    }
    const high=Math.max(1,...values)*1.07;
    nasdaqQuotaView=FundChart.svg({series:[{code:'nasdaqQuota',color:'#0c7566',points}],
      start:first,end:last,low:0,high,title:'纳指基金场外申购总额度（元）'},
    width,width<650?240:300,{prefix:'nasdaqQuota',formatY:formatQuotaAxis});
    chart.innerHTML=nasdaqQuotaView.html;
    const selected=points.findIndex(point=>point.date===nasdaqQuotaDate);
    showNasdaqQuotaPoint(selected<0?points.findLastIndex(point=>point.value!==null):selected);
  }

  async function loadNasdaqQuotaDetails(){
    const date=nasdaqQuotaDate;
    if(!date||!$('nasdaqQuotaDetails').open)return;
    const id=++quotaDetailRequest;
    const table=$('nasdaqQuotaDetailTable');
    $('nasdaqQuotaDetailDate').textContent=date+' · 点击图表切换明细日期';
    table.textContent='正在读取…';
    try{
      const {funds}=await get('/api/finance/nasdaq-quota-history?date='+encodeURIComponent(date));
      if(id!==quotaDetailRequest)return;
      table.innerHTML=funds.length?`<table class="portfolio-table nasdaq-quota-table" aria-label="逐份额申购上限">
        <thead><tr><th scope="col">份额 / 代码</th><th scope="col">申购上限</th><th scope="col">生效日</th></tr></thead>
        <tbody>${funds.map(fund=>{
          const amount=Number.isFinite(fund.limit)?fund.limit.toLocaleString('zh-CN')+' 元':fund.limit==='open'?'未标上限':'待核';
          return `<tr><td>${esc(fund.name)}<span class="code">${esc(fund.code)}</span></td>
            <td>${esc(amount)}</td><td>${esc(fund.effective||'—')}</td></tr>`;
      }).join('')}</tbody></table>`:'<div class="empty">该日暂无可核对的份额明细</div>';
    }catch(_){
      if(id===quotaDetailRequest)table.textContent='暂时无法读取，请稍后重试';
    }
  }

  function showOverseasQuotaPoint(index){
    const view=overseasQuotaView;
    const point=view?.coords[0].points[index];
    if(!point)return;
    overseasQuotaDate=point.date;
    $('overseasQuotaDay').textContent=point.date+' · 公开申购上限';
    $('overseasQuotaReadout').innerHTML=view.coords.map((series,i)=>{
      const day=series.points[index],dot=$('overseasQuotaDot'+i);
      dot.setAttribute('visibility',day.y===null?'hidden':'visible');
      if(day.y!==null){
        dot.setAttribute('cx',day.x);
        dot.setAttribute('cy',day.y);
        dot.setAttribute('fill',series.color);
      }
      const text=day.limit==='open'?'开放，未标上限':day.limit===null?'暂无记录':
        quotaTotalText({total:day.limit,unknown:day.unknown,unlimited:day.unlimited});
      return `<li><span style="color:${series.color}">${esc(series.name)}</span> <strong>${esc(text)}</strong></li>`;
    }).join('');
    const cursor=$('overseasQuotaLine');
    cursor.setAttribute('x1',point.x);
    cursor.setAttribute('x2',point.x);
    cursor.setAttribute('y1',view.T);
    cursor.setAttribute('y2',view.h-view.B);
    $('overseasQuotaCursor').setAttribute('visibility','visible');
  }

  function drawOverseasQuota(){
    const chart=$('overseasQuotaChart'),width=chart.clientWidth;
    if(!nasdaqQuotaYear||!width)return;
    const {start,end,series,comparison=[],comparisonStart=start}=nasdaqQuotaYear;
    const visibleCodes=new Set([...$('overseasQuotaOptions').querySelectorAll('input:checked')].map(input=>input.value));
    const logarithmic=$('overseasQuotaLog').checked;
    const transform=value=>logarithmic?Math.log10(1+value):value;
    const nasdaq={code:'nasdaq',name:'纳指 100 总额度',points:series.filter(point=>point.date>=comparisonStart)
      .map(point=>({...point,limit:point.total}))};
    $('overseasQuotaStatus').textContent=comparisonStart+' 至 '+end;
    const selected=[...comparison,nasdaq].filter(item=>visibleCodes.has(item.code)).map(item=>({
      ...item,color:overseasQuotaColors[item.code],points:item.points.map(point=>({...point,t:Date.parse(point.date),
        value:Number.isFinite(point.limit)?transform(point.limit):null})),
    }));
    const values=selected.flatMap(item=>item.points.map(point=>point.value)).filter(Number.isFinite);
    if(!values.length){
      overseasQuotaView=null;
      chart.textContent=visibleCodes.size?'所选曲线暂无额度记录':'勾选要显示的曲线';
      $('overseasQuotaDay').textContent='';
      $('overseasQuotaReadout').textContent='';
      return;
    }
    const high=Math.max(1,...values)*1.06;
    const ticks=logarithmic?[0,...Array.from({length:Math.ceil(high)},(_,i)=>10**(i+1))].map(transform).filter(value=>value<=high):undefined;
    overseasQuotaView=FundChart.svg({series:selected,start:Date.parse(comparisonStart),end:Date.parse(end),low:0,high,
      title:'汇添富、银华和纳指 100 的历史申购额度'},width,width<650?250:320,{
      prefix:'overseasQuota',yTicks:ticks,formatY:value=>formatQuotaAxis(logarithmic?10**value-1:value),
    });
    chart.innerHTML=overseasQuotaView.html;
    const points=overseasQuotaView.coords[0].points;
    const index=points.findIndex(point=>point.date===overseasQuotaDate);
    showOverseasQuotaPoint(index<0?points.length-1:index);
  }

  $('overseasQuotaOptions')?.addEventListener('change',drawOverseasQuota);
  $('overseasQuotaLog')?.addEventListener('change',drawOverseasQuota);
  for(const type of ['pointermove','pointerdown']){
    $('overseasQuotaChart')?.addEventListener(type,event=>selectStateTeamChartPoint(event,overseasQuotaView,showOverseasQuotaPoint));
  }
  $('overseasQuotaChart')?.addEventListener('keydown',event=>{
    if(!overseasQuotaView||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const points=overseasQuotaView.coords[0].points;
    const index=points.findIndex(point=>point.date===overseasQuotaDate);
    const next=event.key==='Home'?0:event.key==='End'?points.length-1:index+(event.key==='ArrowLeft'?-1:1);
    showOverseasQuotaPoint(Math.max(0,Math.min(points.length-1,next)));
  });
  if(hasNasdaqQuota&&typeof ResizeObserver!=='undefined')new ResizeObserver(drawOverseasQuota).observe($('overseasQuotaChart'));

  async function loadNasdaqQuotaHistory(){
    const status=$('nasdaqQuotaYearStatus');
    try{
      nasdaqQuotaYear=await get('/api/finance/nasdaq-quota-history');
      const {current,start,end}=nasdaqQuotaYear;
      status.textContent=start+' 至 '+end;
      $('nasdaqQuotaTotalLabel').textContent=current?.date===end?'今日跟踪份额上限合计':'最近跟踪份额上限合计';
      $('nasdaqQuotaTotal').textContent=current?(current.dealing?quotaTotalText(current):'休市'):'暂无数据';
      $('nasdaqQuotaTotalNote').textContent=current?[current.date,quotaCoverageText(current)].filter(Boolean).join(' · '):'';
      drawNasdaqQuotaHistory();
      loadNasdaqQuotaDetails();
      drawOverseasQuota();
      return true;
    }catch(_){
      status.textContent=nasdaqQuotaYear?'历史未能更新，保留上次数据':'暂时无法读取历史，请稍后刷新';
      $('overseasQuotaStatus').textContent=status.textContent;
      return false;
    }
  }

  $('nasdaqQuotaChart')?.addEventListener('pointermove',event=>selectStateTeamChartPoint(event,nasdaqQuotaView,showNasdaqQuotaPoint));
  $('nasdaqQuotaChart')?.addEventListener('pointerdown',event=>selectStateTeamChartPoint(event,nasdaqQuotaView,index=>{
    showNasdaqQuotaPoint(index);
    loadNasdaqQuotaDetails();
  }));
  $('nasdaqQuotaChart')?.addEventListener('keydown',event=>{
    if(!nasdaqQuotaView||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const points=nasdaqQuotaView.coords[0].points;
    const index=points.findIndex(point=>point.date===nasdaqQuotaDate);
    const next=event.key==='Home'?0:event.key==='End'?points.length-1:index+(event.key==='ArrowLeft'?-1:1);
    showNasdaqQuotaPoint(Math.max(0,Math.min(points.length-1,next)));
    loadNasdaqQuotaDetails();
  });
  $('nasdaqQuotaDetails')?.addEventListener('toggle',loadNasdaqQuotaDetails);
  $('nasdaqQuotaRanges')?.addEventListener('click',event=>{
    const button=event.target.closest('[data-quota-range]');
    if(!button)return;
    nasdaqQuotaMonths=Number(button.dataset.quotaRange);
    for(const option of $('nasdaqQuotaRanges').querySelectorAll('button'))option.setAttribute('aria-pressed',String(option===button));
    drawNasdaqQuotaHistory();
    loadNasdaqQuotaDetails();
  });
  if(hasNasdaqQuota&&typeof ResizeObserver!=='undefined')new ResizeObserver(drawNasdaqQuotaHistory).observe($('nasdaqQuotaChart'));

  function drawNasdaqQuota(){
    if(!nasdaqQuota)return;
    const funds=nasdaqQuota.funds;
    const available=funds.filter(fund=>fund.status==='open'||fund.status==='limited');
    const visibleFunds=$('nasdaqQuotaAvailable').checked?available:funds;
    $('nasdaqQuotaCount').textContent=`可申购 ${available.length} / ${funds.length} 个份额`;
    $('nasdaqQuotaTable').innerHTML=visibleFunds.length?`<table class="portfolio-table nasdaq-quota-table" aria-labelledby="nasdaqQuotaHeading">
      <thead><tr><th scope="col">基金名称 / 代码</th><th scope="col">申购状态</th><th scope="col">每日上限</th></tr></thead>
      <tbody>${visibleFunds.map(fund=>{
        const limit=fund.dailyLimit!==null?`${fund.dailyLimit.toLocaleString('zh-CN')} 元`:
          fund.status==='limited'?'待核实':fund.status==='open'?'未标限额':'—';
        return `<tr><td><span class="quote-name">${esc(fund.name)}</span><span class="code">${esc(fund.code)}</span></td>
          <td><span data-quota-status="${esc(fund.status)}">${esc(quotaStates[fund.status])}</span></td><td><strong>${esc(limit)}</strong></td></tr>`;
      }).join('')}</tbody></table>`:'<div class="empty">目前没有可申购的份额</div>';
  }

  async function loadNasdaqQuota(){
    const status=$('nasdaqQuotaStatus');
    try{
      nasdaqQuota=await get('/api/finance/nasdaq-quota');
      const time=new Date(nasdaqQuota.fetchedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
      status.textContent=(nasdaqQuota.stale?'显示已保存数据 · 最近更新 ':'最近更新 ')+time+'（北京时间）';
      drawNasdaqQuota();
      return true;
    }catch(_){
      status.textContent=nasdaqQuota?'更新失败，保留上次读取的数据':'暂时无法获取，请稍后刷新';
      return false;
    }
  }
  $('nasdaqQuotaAvailable')?.addEventListener('change',drawNasdaqQuota);

  let nasdaqPremiumData=null;
  let nasdaqPremiumDescending=false;
  let nasdaqPremiumView=null,nasdaqPremiumDay=null;
  let nasdaqPremiumMonths=1;

  function selectNasdaqPremiumDay(index){
    const point=nasdaqPremiumView?.coords[0].points[index];
    if(!point)return;
    nasdaqPremiumDay=point.date;
    const total=nasdaqPremiumData.funds.length;
    $('nasdaqPremiumDay').textContent=`${point.date} 收盘 · IOPV 平均 ${pct(point.value/100)}（${point.count}/${total} 只）`;
    moveStateTeamCursor('nasdaqPremium',nasdaqPremiumView,point);
  }

  function drawNasdaqPremiumHistory(){
    const chart=$('nasdaqPremiumChart'),width=chart.clientWidth;
    if(!width||!nasdaqPremiumData)return;
    const history=(nasdaqPremiumData.history??[]).filter(day=>Number.isFinite(day.average));
    const coverage=$('nasdaqPremiumCoverage');
    if(!history.length){
      nasdaqPremiumView=null;
      chart.innerHTML='<div class="empty">暂时没有 IOPV 收盘记录</div>';
      $('nasdaqPremiumDay').textContent='';
      coverage.textContent='';
      return;
    }
    const last=Date.parse(history.at(-1).date);
    const first=calendarMonthsBefore(last,nasdaqPremiumMonths);
    const points=history.map(({date,average,count})=>({date,t:Date.parse(date),value:average,count})).filter(point=>point.t>=first);
    const series=[{code:'iopv',color:'#0c7566',points}];
    const values=points.map(point=>point.value);
    const low=Math.min(...values),high=Math.max(...values);
    const pad=Math.max(.5,(high-low)*.12);
    const start=Math.min(points[0].t,last-86400000);
    nasdaqPremiumView=FundChart.svg({series,start,end:last,low:low-pad,high:high+pad,title:'纳指 100 ETF 每日平均折溢价率（IOPV）'},
    width,width<650?220:265,{prefix:'nasdaqPremium',referenceValue:0,formatY:value=>fmt(value,1)+'%'});
    chart.innerHTML=nasdaqPremiumView.html;
    coverage.textContent=`区间内的 IOPV 收盘记录 ${points[0].date} 至 ${points.at(-1).date} · ${points.length} 个交易日`;
    const selected=points.findIndex(point=>point.date===nasdaqPremiumDay);
    selectNasdaqPremiumDay(selected<0?points.length-1:selected);
  }

  const nasdaqPremiumChart=$('nasdaqPremiumChart');
  $('nasdaqPremiumRanges')?.addEventListener('click',event=>{
    const button=event.target.closest('[data-premium-months]');
    if(!button)return;
    nasdaqPremiumMonths=Number(button.dataset.premiumMonths);
    for(const option of $('nasdaqPremiumRanges').querySelectorAll('button'))option.setAttribute('aria-pressed',String(option===button));
    drawNasdaqPremiumHistory();
  });
  for(const type of ['pointermove','pointerdown']){
    nasdaqPremiumChart?.addEventListener(type,event=>selectStateTeamChartPoint(event,nasdaqPremiumView,selectNasdaqPremiumDay));
  }
  nasdaqPremiumChart?.addEventListener('keydown',event=>{
    if(!nasdaqPremiumView||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const points=nasdaqPremiumView.coords[0].points;
    const current=points.findIndex(point=>point.date===nasdaqPremiumDay);
    const next=event.key==='Home'?0:event.key==='End'?points.length-1:current+(event.key==='ArrowLeft'?-1:1);
    selectNasdaqPremiumDay(Math.max(0,Math.min(next,points.length-1)));
  });
  if(hasNasdaqQuota&&typeof ResizeObserver!=='undefined')new ResizeObserver(drawNasdaqPremiumHistory).observe(nasdaqPremiumChart);

  function drawNasdaqPremium(){
    if(!nasdaqPremiumData)return;
    const {funds,asOf,coverage}=nasdaqPremiumData;
    const latestDate=asOf?.slice(0,10);
    const older=fund=>fund.retained||fund.time?.slice(0,10)!==latestDate;
    const rank=fund=>!Number.isFinite(fund.premium)?2:older(fund)?1:0;
    const direction=nasdaqPremiumDescending?-1:1;
    const sorted=[...funds].sort((a,b)=>rank(a)-rank(b)||
      direction*((a.premium??0)-(b.premium??0))||a.code.localeCompare(b.code));
    $('nasdaqPremiumSortColumn').setAttribute('aria-sort',nasdaqPremiumDescending?'descending':'ascending');
    $('nasdaqPremiumSort').textContent=nasdaqPremiumDescending?'折溢价率 ↓':'折溢价率 ↑';
    $('nasdaqPremiumStatus').textContent=asOf
      ? asOf+' · '+(coverage?`${coverage} / ${funds.length} 只已更新`:'折溢价暂未更新')
      : '行情暂不可用';
    $('nasdaqPremiumRows').innerHTML=sorted.map(fund=>{
      const {symbol,manager,code,time,price,reference,premium}=fund;
      const quoteTime=time?(older(fund)?time.slice(5,16):time.slice(11)):null;
      const timeLabel=quoteTime?`<time datetime="${esc(time.replace(' ','T'))}+08:00">${esc(quoteTime)}${fund.retained?' · 上次':''}</time>`:'';
      return `<tr>
        <td><a class="quote-name" href="https://gu.qq.com/${esc(symbol)}" target="_blank" rel="noopener noreferrer">${esc(manager)}</a><span class="code">${esc(code)}</span>${timeLabel}</td>
        <td>${fmt(price,3)}</td><td>${fmt(reference,4)}</td>
        <td><strong class="index-change ${tone(premium)}">${pct(premium===null?null:premium/100)}</strong></td>
      </tr>`;
    }).join('');
  }

  async function loadNasdaqPremium(){
    try{
      const data=await get('/api/finance/nasdaq-etf-premium');
      if(nasdaqPremiumDay===nasdaqPremiumData?.history?.at(-1)?.date)nasdaqPremiumDay=null;
      nasdaqPremiumData=data;
      drawNasdaqPremium();
      drawNasdaqPremiumHistory();
      return nasdaqPremiumData.coverage===nasdaqPremiumData.funds.length;
    }catch(_){
      $('nasdaqPremiumStatus').textContent=nasdaqPremiumData?'更新失败，显示上次行情':'暂时无法获取行情';
      if(!nasdaqPremiumData){
        $('nasdaqPremiumRows').innerHTML='<tr><td colspan="4">请点刷新本栏重试。</td></tr>';
        $('nasdaqPremiumDay').textContent='暂时无法读取收盘记录。';
      }
      return false;
    }
  }

  $('nasdaqPremiumSort')?.addEventListener('click',()=>{
    nasdaqPremiumDescending=!nasdaqPremiumDescending;
    drawNasdaqPremium();
  });

  const predictionsPath='/api/finance/auth/predictions';
  const predictionLabels={up:'看涨',down:'看跌'};
  const resultLabels={up:'上涨',down:'下跌',flat:'平盘'};
  const predictionCoinFormat=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
  const predictionCoins=cents=>predictionCoinFormat.format(cents/100);
  $('coinLeaderboardRows').addEventListener('error',event=>{
    if(event.target.matches('.coin-leaderboard-avatar img'))event.target.remove();
  },true);

  const sportsFeedDate=new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',timeZone:'Asia/Shanghai'});
  const sportsFeedWindow=$('sportsFeedWindow'),sportsFeedTrack=$('sportsFeedTrack');
  const sportsFeedList=$('sportsFeedList'),sportsFeedToggle=$('sportsFeedToggle');
  const sportsFollowList=$('sportsFollowList'),sportsFollowStatus=$('sportsFollowStatus');
  const sportsSides={home:'主胜',draw:'平局',away:'客胜'};
  const sportsLabels={football:'足球',nba:'篮球',f1:'F1'};
  let sportsFeedPaused=matchMedia('(prefers-reduced-motion: reduce)').matches;
  let sportsFeedContent='',sportsSummaryLoaded=false;
  let sportsFollowLeaders=[],sportsFollowContent='',sportsFollow,sportsFollowRequest=0;

  function syncSportsScroll(){
    sportsFeedWindow.classList.toggle('is-paused',sportsFeedPaused);
    sportsFeedToggle.textContent=sportsFeedPaused?'继续滚动':'暂停滚动';
    const height=sportsFeedList.getBoundingClientRect().height;
    if(height>0){
      sportsFeedWindow.style.setProperty('--ticker-content-height',height+'px');
      sportsFeedTrack.style.setProperty('--ticker-duration',Math.max(6,height/26)+'s');
    }
  }
  sportsFeedToggle.addEventListener('click',()=>{
    sportsFeedPaused=!sportsFeedPaused;
    syncSportsScroll();
  });
  if(typeof ResizeObserver==='function')new ResizeObserver(syncSportsScroll).observe(sportsFeedList);

  function sportsNetCoins(cents){
    const net=BigInt(cents),magnitude=net<0n?-net:net;
    const decimals=String(magnitude%100n).padStart(2,'0').replace(/0+$/,'');
    const prefix=net>0n?'+':net<0n?'−':'';
    return prefix+predictionCoinFormat.format(magnitude/100n)+(decimals?'.'+decimals:'')+' 币';
  }

  function renderSportsFollow(leaders){
    sportsFollowLeaders=leaders;
    const content=leaders.map(({rank,name,netCents,settled,own,order},index)=>{
      const sport=order?.sport==='nba'?'篮球':'足球';
      const type=order?.legs.length>1?order.legs.length+' 场串关':'单场';
      const picks=order?.legs.map(({match,side})=>match+' '+sportsSides[side]).join(' / ');
      return `<li><div><p class="sports-follow-person"><span class="sports-follow-rank" aria-label="第 ${rank} 名">${rank}</span><strong>${esc(name)}${own?'（我）':''}</strong>
        <strong class="${tone(BigInt(netCents))}">${sportsNetCoins(netCents)}</strong>
        <small class="subtle">已结算 ${predictionCoinFormat.format(settled)} 笔</small></p>
        ${order?`<p class="sports-follow-picks">${sport} · ${type} · ${esc(picks)}</p>`:''}</div>
        ${order?`<button type="button" class="board-refresh" data-follow-wager="${index}" aria-controls="sportsFollowForm" aria-label="跟单 ${esc(name)}">跟单</button>`:''}</li>`;
    }).join('');
    if(content!==sportsFollowContent){sportsFollowList.innerHTML=content;sportsFollowContent=content;}
    sportsFollowList.hidden=!content;
    sportsFollowStatus.hidden=Boolean(content);
    sportsFollowStatus.textContent='还没有用户参与体育投注';
  }

  sportsFollowList.addEventListener('click',event=>{
    const button=event.target.closest('[data-follow-wager]');
    const leader=button&&sportsFollowLeaders[button.dataset.followWager];
    if(leader?.order)void openSportsFollow(leader,button);
  });

  async function loadSportsOverview(){
    const status=$('sportsSummaryStatus'),empty=$('sportsFeedEmpty');
    try{
      const {netCents,settled,activity,leaders=[]}=await get('/api/finance/prediction-wallet?view=sports');
      $('sportsNetPnl').textContent=sportsNetCoins(netCents);
      $('sportsNetPnl').className=tone(BigInt(netCents));
      status.textContent='已结算 '+predictionCoinFormat.format(settled)+' 笔';
      const list=activity.map(({name,sport,placedAt,stake,selections})=>{
        const picks=selections.map(({match,side})=>[match,sport==='f1'?side:sportsSides[side]].filter(Boolean).join(' ')).join(' / ');
        const label=sportsLabels[sport]??'体育';
        const order=selections.length>1?selections.length+' 场串关 · ':'';
        return `<li>
          <div class="sports-feed-meta"><time datetime="${new Date(placedAt).toISOString()}">${sportsFeedDate.format(placedAt)}</time>
            <b>${esc(name)}</b><span class="sports-feed-sport">${label}</span></div>
          <span class="sports-feed-picks">${order}${esc(picks)}</span>
          <span class="sports-feed-stake">投入 <strong>${predictionCoins(stake)} 币</strong></span>
        </li>`;
      }).join('');
      if(list!==sportsFeedContent){
        sportsFeedList.innerHTML=list;
        $('sportsFeedCopy').innerHTML=list;
        sportsFeedContent=list;
      }
      sportsFeedToggle.hidden=!list;
      sportsFeedWindow.hidden=!list;
      empty.hidden=Boolean(list);
      empty.textContent='暂无投注记录';
      syncSportsScroll();
      renderSportsFollow(leaders);
      sportsSummaryLoaded=true;
      return true;
    }catch{
      status.textContent=sportsSummaryLoaded?'更新暂缓 · 显示上次统计':'投注总盈亏暂不可用';
      if(!sportsSummaryLoaded){
        empty.textContent='暂时无法读取投注动态';
        sportsFollowStatus.textContent='暂时无法读取跟单列表';
      }
      return false;
    }
  }

  async function loadCoinLeaderboard(){
    const status=$('coinLeaderboardStatus'),table=$('coinLeaderboardTable');
    try{
      const {rows}=await get('/api/finance/prediction-wallet?view=leaderboard');
      const own=rows.find(row=>row.own);
      $('coinLeaderboardRows').innerHTML=rows.map(row=>{
        const avatar=row.avatarUrl?`<img src="${esc(row.avatarUrl)}" alt="" loading="lazy" decoding="async">`:'';
        return `<tr${row.own?' class="selected"':''}>
          <td>${row.rank}</td>
          <td class="coin-leaderboard-user"><div class="coin-leaderboard-profile">
            <span class="coin-leaderboard-avatar" aria-hidden="true">${avatar}</span>
            <span>${esc(row.name)}${row.own?'（我）':''}</span>
          </div></td>
          <td>${predictionCoins(row.balance)}</td>
        </tr>`;
      }).join('');
      table.hidden=!rows.length;
      status.textContent=own?`我的排名 第 ${own.rank} 名 · ${predictionCoins(own.balance)} 币`:
        rows.length?`${rows.length} 个账号`:'暂无排名';
      return true;
    }catch{
      status.textContent=table.hidden?'排行榜暂不可用，请刷新重试':'更新暂缓，显示上次排名';
      return false;
    }
  }
  const predictionForm=$('predictionForm');
  let predictionData, predictionBusy=false, predictionRequest=0;

  const communityRoundSelect=$('predictionCommunityRound');
  const communityNav=$('predictionCommunityNav');
  const communityPrevBtn=$('predictionCommunityPrev');
  const communityNextBtn=$('predictionCommunityNext');

  function formatCommunityOption(round) {
    const total=(round.up||0)+(round.down||0);
    const countText=total ? `（${total}人）` : '';
    if(round.open) return `${round.date} · 竞猜中${countText}`;
    if(round.outcome){
      const dir=round.outcome.direction==='up'?'收涨':round.outcome.direction==='down'?'收跌':'平盘';
      const pct=Number.isFinite(round.outcome.change)?` ${round.outcome.change>0?'+':''}${round.outcome.change.toFixed(2)}%`:'';
      return `${round.date} · ${dir}${pct}${countText}`;
    }
    return `${round.date} · 已截止${countText}`;
  }

  function renderPredictionCommunity(data) {
    const rounds=data.community||[];
    const selection=communityRoundSelect.value;
    const options=rounds.map(round=>{
      const option=document.createElement('option');
      option.value=round.date;
      option.textContent=formatCommunityOption(round);
      return option;
    });
    communityRoundSelect.replaceChildren(...options);
    if(options.some(option=>option.value===selection))communityRoundSelect.value=selection;
    if(communityNav) communityNav.hidden=!options.length;
    else communityRoundSelect.hidden=!options.length;
    const idx=communityRoundSelect.selectedIndex;
    const round=rounds[idx];
    if(communityPrevBtn) communityPrevBtn.disabled=idx<0||idx>=rounds.length-1;
    if(communityNextBtn) communityNextBtn.disabled=idx<=0;
    $('predictionCommunityCounts').hidden=!round;
    const empty=$('predictionCommunityEmpty');
    const total=round ? round.up+round.down : 0;
    empty.hidden=total>0;
    empty.textContent=round?'这一轮还没有人提交':'暂无竞猜轮次';
    $('predictionCommunityLogin').hidden=data.signedIn||total===0;
    if(!round)return;
    const upTenths=total>0 ? Math.round(round.up / total * 1000) : 0;
    const winDir=round.outcome?.direction||null;
    for(const [direction,label] of [['up','Up'],['down','Down']]){
      const share=$('predictionCommunity'+label+'Share');
      const tenths=direction==='up' ? upTenths : 1000-upTenths;
      const hitTag=winDir===direction ? ' · 命中' : '';
      share.hidden=total===0&&!hitTag;
      share.textContent=(total ? ' · '+tenths/10+'%' : '')+hitTag;
      const list=$('predictionCommunity'+label+'List');
      $('predictionCommunity'+label).textContent=round[direction];
      const users=(round.votes||[]).filter(vote=>vote.direction===direction);
      list.hidden=!users.length;
      const names=document.createDocumentFragment();
      for(const vote of users){
        const name=document.createElement('li');
        name.textContent=vote.username;
        names.append(name);
      }
      list.replaceChildren(names);
    }
  }

  function renderPredictions(data) {
    const {date,today,status,signedIn,own,todayOwn,latest,dailyPoolCents}=data;
    const wallet=$('predictionWalletBalance');
    wallet.hidden=!Number.isSafeInteger(data.walletBalanceCents);
    wallet.textContent=wallet.hidden?'':'共享竞猜币余额 '+predictionCoins(data.walletBalanceCents)+' 币';
    $('predictionTodayTitle').textContent=!date?'涨跌竞猜':date===today?'今日竞猜':'下一交易日竞猜';
    $('predictionDate').dateTime=date||'';
    $('predictionDate').textContent=date||'';
    $('predictionPool').hidden=!date;
    $('predictionPoolCoins').textContent=predictionCoins(dailyPoolCents);
    const cutoff=date?'北京时间 '+date+' 09:15 截止':'等待交易日历确认';
    $('predictionWindow').textContent=cutoff+(own?' · 你选了'+predictionLabels[own]:'');
    predictionForm.hidden=!(signedIn&&status==='open');
    $('predictionLogin').hidden=signedIn||status!=='open';
    for(const button of predictionForm.querySelectorAll('button')){
      button.disabled=predictionBusy;
      button.setAttribute('aria-pressed',String(button.value===own));
    }
    const result=$('predictionResult');
    const todaySettled=latest?.date===today;
    result.hidden=!todaySettled;
    result.className='prediction-result '+(latest?.direction==='up'?'up':latest?.direction==='down'?'down':'neutral');
    result.textContent=todaySettled?'今日收盘 · 上证综指'+resultLabels[latest.direction]+' '+predictionPercent(latest.change):'';
    const last=$('predictionLatest');
    const todayPending=date!==today&&todayOwn&&!todaySettled;
    last.hidden=!(todayPending||latest&&!todaySettled);
    last.textContent=todayPending?'今天你选了'+predictionLabels[todayOwn]+'，等待收盘结算':
      last.hidden?'':'最近结算 '+latest.date+' · '+resultLabels[latest.direction]+' '+predictionPercent(latest.change);
    const payout=$('predictionPayout'),award=latest?.award;
    payout.hidden=!award;
    if(award){
      const split=award.minCents===award.maxCents?predictionCoins(award.minCents):
        predictionCoins(award.minCents)+'–'+predictionCoins(award.maxCents);
      const distribution=award.winners?`${award.winners} 人获发 · 每人 ${split} 竞猜币`:
        award.recordsRemoved?'暂无现存发放记录':latest.direction==='flat'?'平盘，奖池作废':'无人猜中，奖池作废';
      payout.textContent=latest.date+' 奖池 · '+distribution+
        (award.ownCents>0?' · 你获得 '+predictionCoins(award.ownCents)+' 币':'');
    }

    renderPredictionRanking(data);
    renderPredictionCommunity(data);
  }

  function renderPredictionRanking({ranking,mine,signedIn}) {
    const rows=ranking.map(row=>{
      const tr=document.createElement('tr');
      if(row.own)tr.dataset.own='';
      for(const content of [row.rank ?? '—',row.username,predictionCoins(row.coinsCents),
        row.hits+' / '+row.total,row.total?(100*row.hits/row.total).toFixed(1)+'%':'—']){
        const td=document.createElement('td');
        td.textContent=content;
        tr.append(td);
      }
      return tr;
    });
    $('predictionRankRows').replaceChildren(...rows);
    $('predictionRankTable').hidden=!rows.length;
    $('predictionRankEmpty').hidden=!!rows.length;
    $('predictionRankEmpty').textContent=signedIn?'还没有人参与竞猜':'登录可查看首轮结算前的榜单';
    $('predictionMyRank').hidden=!signedIn;
    $('predictionMyRank').textContent=mine?.rank?`你的排名 ${mine.rank} · 累计 ${predictionCoins(mine.coinsCents)} 币`:
      mine?'你的累计竞猜币 0 · 待首次有效结算':'参与竞猜后即可上榜';
  }

  function predictionPercent(value) {
    return (value>0?'+':'')+value.toFixed(2)+'%';
  }

  async function loadPredictions() {
    const id=++predictionRequest;
    try{
      const data=await get(predictionsPath);
      if(id===predictionRequest){
        if(predictionData&&predictionData.date!==data.date)$('predictionMessage').textContent='';
        predictionData=data;
        renderPredictions(data);
      }
      return true;
    }catch(_){
      if(id!==predictionRequest)return false;
      $('predictionWindow').textContent='竞猜状态暂不可用，请刷新重试';
      predictionForm.hidden=true;
      if(!predictionData){
        $('predictionRankEmpty').textContent='排行榜暂不可用';
        $('predictionCommunityEmpty').textContent='暂时无法读取全站选择';
      }
      return false;
    }
  }

  for(const button of [$('predictionLogin'),$('predictionCommunityLogin')]){
    button.addEventListener('click',()=>$('financeAccount').click());
  }
  communityRoundSelect.addEventListener('change',()=>renderPredictionCommunity(predictionData));
  communityPrevBtn?.addEventListener('click',()=>{
    const rounds=predictionData?.community||[];
    const nextIdx=Math.min(rounds.length-1,communityRoundSelect.selectedIndex+1);
    if(nextIdx>=0&&rounds[nextIdx]){
      communityRoundSelect.value=rounds[nextIdx].date;
      renderPredictionCommunity(predictionData);
    }
  });
  communityNextBtn?.addEventListener('click',()=>{
    const rounds=predictionData?.community||[];
    const prevIdx=Math.max(0,communityRoundSelect.selectedIndex-1);
    if(prevIdx>=0&&rounds[prevIdx]){
      communityRoundSelect.value=rounds[prevIdx].date;
      renderPredictionCommunity(predictionData);
    }
  });
  window.addEventListener('finance-account-change',()=>{
    if($('predictions').hidden)return;
    $('predictionMessage').textContent='';
    if(predictionData){
      const community=(predictionData.community||[]).map(({date,open,up,down,outcome})=>({date,open,up,down,...(outcome?{outcome}:{})}));
      const latest=predictionData.latest;
      predictionData={...predictionData,signedIn:false,community,mine:null,own:null,todayOwn:null,
        ranking:predictionData.ranking.filter(row=>row.total).map(row=>({...row,own:false})),
        latest:latest?{...latest,award:{...latest.award,ownCents:null}}:null};
      renderPredictions(predictionData);
    }
    void loadPredictions();
  });
  predictionForm.addEventListener('submit',async event=>{
    event.preventDefault();
    const direction=event.submitter?.value;
    if(!direction||!predictionData||predictionBusy)return;
    predictionBusy=true;
    for(const button of predictionForm.querySelectorAll('button'))button.disabled=true;
    const message=$('predictionMessage');
    message.textContent='正在提交…';
    try{
      const response=await fetch(predictionsPath,{
        method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(15000),
        body:JSON.stringify({date:predictionData.date,direction}),
      });
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||'无法提交');
      message.textContent='已保存'+predictionLabels[data.direction];
    }catch(error){
      message.textContent=error.name==='TimeoutError'?'提交超时，正在重新检查结果':error.message;
    }finally{
      predictionBusy=false;
      if(!await loadPredictions())for(const button of predictionForm.querySelectorAll('button'))button.disabled=false;
    }
  });

  const calendarNow = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone:'Asia/Shanghai', year:'numeric', month:'numeric', day:'numeric',
  }).formatToParts(Date.now()).map(part => [part.type,part.value]));
  const calendarYear = Number(calendarNow.year);
  let ashareCalendar, calendarMonth = Number(calendarNow.month), calendarDay = Number(calendarNow.day);
  const calendarDateKey = (month,day) => [month,day].map(number => String(number).padStart(2,'0')).join('-');

  function getCalendarRankings(cal) {
    if (cal?.rankings?.monthsByUpRate?.length && cal?.rankings?.daysByUpRate?.length) return cal.rankings;
    const buckets = Array.from({length:12},(_,i) => ({month:i + 1,upDays:0,totalDays:0,sumReturn:0}));
    const daysByUpRate = [];
    for (const [key,item] of Object.entries(cal?.days ?? {})) {
      if (!item?.count) continue;
      const month = Number(key.slice(0,2)), day = Number(key.slice(3,5));
      const bucket = buckets[month - 1];
      if (bucket) {
        bucket.upDays += item.up;
        bucket.totalDays += item.count;
        bucket.sumReturn += (item.average ?? 0) * item.count;
      }
      daysByUpRate.push({key,month,day,up:item.up,count:item.count,upRate:item.up / item.count,average:item.average});
    }
    daysByUpRate.sort((a,b) => (b.upRate - a.upRate) || (b.count - a.count) || ((b.average ?? -Infinity) - (a.average ?? -Infinity)) || a.key.localeCompare(b.key));
    const monthsByUpRate = buckets
      .filter(item => item.totalDays > 0)
      .map(item => ({
        month:item.month,
        upDays:item.upDays,
        totalDays:item.totalDays,
        upDayRate:item.upDays / item.totalDays,
        dailyAverage:item.sumReturn / item.totalDays,
        monthAverage:cal?.months?.[item.month - 1]?.average ?? null,
        monthCount:cal?.months?.[item.month - 1]?.count ?? 0,
      }))
      .sort((a,b) => (b.upDayRate - a.upDayRate) || (b.totalDays - a.totalDays) || ((b.dailyAverage ?? -Infinity) - (a.dailyAverage ?? -Infinity)) || (a.month - b.month));
    return {monthsByUpRate,daysByUpRate};
  }

  function drawCalendarRankings() {
    if (!ashareCalendar) return;
    const {monthsByUpRate,daysByUpRate} = getCalendarRankings(ashareCalendar);
    const currentKey = calendarDateKey(calendarMonth,calendarDay);
    const monthDaysRanked = daysByUpRate.filter(item => item.month === calendarMonth);
    const bestMonth = monthsByUpRate[0];
    const bestMonthDay = monthDaysRanked[0];
    const bestYearDay = daysByUpRate[0];

    const highlightsEl = $('ashareCalendarHighlights');
    if (highlightsEl) {
      const cards = [];
      if (bestMonth) {
        cards.push(
          '<button type="button" class="ashare-calendar-highlight" data-rank-month="'+bestMonth.month+'">'+
          '<span class="ashare-calendar-highlight-label">上涨天数比例最高月份</span>'+
          '<strong class="ashare-calendar-highlight-main">'+bestMonth.month+' 月 · <span class="up">'+fmt(bestMonth.upDayRate * 100,2)+'%</span></strong>'+
          '<span class="subtle">上涨 '+bestMonth.upDays+' / 共 '+bestMonth.totalDays+' 交易日 · 月均 '+pct(bestMonth.monthAverage)+'</span></button>'
        );
      }
      if (bestMonthDay) {
        cards.push(
          '<button type="button" class="ashare-calendar-highlight" data-rank-date="'+bestMonthDay.key+'">'+
          '<span class="ashare-calendar-highlight-label">'+calendarMonth+' 月上涨概率最高日期</span>'+
          '<strong class="ashare-calendar-highlight-main">'+bestMonthDay.month+' 月 '+bestMonthDay.day+' 日 · <span class="up">'+fmt(bestMonthDay.upRate * 100,1)+'%</span></strong>'+
          '<span class="subtle">'+bestMonthDay.up+' / '+bestMonthDay.count+' 年上涨 · 历年日均 '+pct(bestMonthDay.average)+'</span></button>'
        );
      }
      if (bestYearDay) {
        cards.push(
          '<button type="button" class="ashare-calendar-highlight" data-rank-date="'+bestYearDay.key+'">'+
          '<span class="ashare-calendar-highlight-label">全年上涨比例最高日期</span>'+
          '<strong class="ashare-calendar-highlight-main">'+bestYearDay.month+' 月 '+bestYearDay.day+' 日 · <span class="up">'+fmt(bestYearDay.upRate * 100,1)+'%</span></strong>'+
          '<span class="subtle">'+bestYearDay.up+' / '+bestYearDay.count+' 年上涨 · 历年日均 '+pct(bestYearDay.average)+'</span></button>'
        );
      }
      highlightsEl.innerHTML = cards.join('');
    }

    const monthRankEl = $('ashareCalendarMonthRank');
    if (monthRankEl) {
      monthRankEl.innerHTML = monthsByUpRate.map((item,index) => {
        const rate = item.upDayRate * 100;
        const barWidth = Math.max(8,Math.min(100,Math.round((rate - 45) * 5.5)));
        const active = item.month === calendarMonth;
        return '<li><button type="button" class="ashare-calendar-rank-item'+(active?' is-active':'')+
          '" data-rank-month="'+item.month+'"'+(active?' aria-current="true"':'')+'>'+
          '<span class="ashare-calendar-rank-no'+(index < 3?' is-top':'')+'">'+(index + 1)+'</span>'+
          '<span class="ashare-calendar-rank-name">'+item.month+' 月<small>'+item.upDays+'/'+item.totalDays+' 日 · 月均 '+pct(item.monthAverage)+'</small></span>'+
          '<span class="ashare-calendar-rank-metric"><strong class="'+(rate >= 50?'up':'down')+'">'+fmt(rate,2)+'%</strong>'+
          '<span class="ashare-calendar-rank-bar" aria-hidden="true"><i style="width:'+barWidth+'%"></i></span></span>'+
          '</button></li>';
      }).join('');
    }

    const monthDayHeading = $('ashareCalendarMonthDayRankHeading');
    if (monthDayHeading) monthDayHeading.textContent = calendarMonth+' 月每日上涨概率排名';
    const monthDaySub = $('ashareCalendarMonthDayRankSub');
    if (monthDaySub) monthDaySub.textContent = monthDaysRanked.length+' 个日期 · 高→低';
    const monthDayRankEl = $('ashareCalendarMonthDayRank');
    if (monthDayRankEl) {
      monthDayRankEl.innerHTML = monthDaysRanked.map((item,index) => {
        const rate = item.upRate * 100;
        const active = item.key === currentKey;
        return '<li><button type="button" class="ashare-calendar-rank-item'+(active?' is-active':'')+
          '" data-rank-date="'+item.key+'"'+(active?' aria-current="true"':'')+'>'+
          '<span class="ashare-calendar-rank-no'+(index < 3?' is-top':'')+'">'+(index + 1)+'</span>'+
          '<span class="ashare-calendar-rank-name">'+item.month+' 月 '+item.day+' 日<small>'+item.up+'/'+item.count+' 年上涨 · 均 '+pct(item.average)+'</small></span>'+
          '<span class="ashare-calendar-rank-metric"><strong class="'+(rate >= 50?'up':'down')+'">'+fmt(rate,1)+'%</strong>'+
          '<span class="ashare-calendar-rank-bar" aria-hidden="true"><i style="width:'+Math.round(rate)+'%"></i></span></span>'+
          '</button></li>';
      }).join('');
    }

    const yearDaySub = $('ashareCalendarYearDayRankSub');
    if (yearDaySub) yearDaySub.textContent = '共 '+daysByUpRate.length+' 个日期 · 高→低';
    const yearDayRankEl = $('ashareCalendarYearDayRank');
    if (yearDayRankEl) {
      yearDayRankEl.innerHTML = daysByUpRate.map((item,index) => {
        const rate = item.upRate * 100;
        const active = item.key === currentKey;
        return '<li><button type="button" class="ashare-calendar-rank-item'+(active?' is-active':'')+
          '" data-rank-date="'+item.key+'"'+(active?' aria-current="true"':'')+'>'+
          '<span class="ashare-calendar-rank-no'+(index < 3?' is-top':'')+'">'+(index + 1)+'</span>'+
          '<span class="ashare-calendar-rank-name">'+item.month+' 月 '+item.day+' 日<small>'+item.up+'/'+item.count+' 年上涨 · 均 '+pct(item.average)+'</small></span>'+
          '<span class="ashare-calendar-rank-metric"><strong class="'+(rate >= 50?'up':'down')+'">'+fmt(rate,1)+'%</strong>'+
          '<span class="ashare-calendar-rank-bar" aria-hidden="true"><i style="width:'+Math.round(rate)+'%"></i></span></span>'+
          '</button></li>';
      }).join('');
    }
  }

  function drawCalendarDetail() {
    const key = calendarDateKey(calendarMonth,calendarDay);
    const data = ashareCalendar.days[key];
    for (const button of $('ashareCalendarDays').querySelectorAll('[data-calendar-day]')) {
      button.setAttribute('aria-pressed',String(Number(button.dataset.calendarDay) === calendarDay));
    }
    $('ashareCalendarDay').textContent = calendarMonth+' 月 '+calendarDay+' 日';
    $('ashareCalendarAverage').textContent = pct(data?.average);
    $('ashareCalendarAverage').className = tone(data?.average);
    $('ashareCalendarDayStats').textContent = data
      ? data.count+' 年开市 · '+data.up+' 年上涨 · 上涨占 '+fmt(100 * data.up / data.count,1)+'%'
      : '历年这一天没有可用的交易样本';
    $('ashareCalendarSamples').hidden = !data;
    $('ashareCalendarSamples').scrollTop = 0;
    $('ashareCalendarRows').innerHTML = (data?.samples ?? []).map(([year,change]) =>
      '<tr><td>'+year+'-'+key+'</td><td class="'+tone(change)+'">'+pct(change)+'</td></tr>').join('');
    drawCalendarRankings();
  }

  function drawCalendarMonth() {
    for (const button of $('ashareCalendarMonths').querySelectorAll('[data-calendar-month]')) {
      button.setAttribute('aria-pressed',String(Number(button.dataset.calendarMonth) === calendarMonth));
    }
    const summary = ashareCalendar.months[calendarMonth - 1];
    $('ashareCalendarMonth').textContent = calendarMonth+' 月';
    const upDayInfo = summary.totalDays ? '上涨日占比 '+fmt(100 * summary.upDays / summary.totalDays,2)+'%（'+summary.upDays+'/'+summary.totalDays+' 日） · ' : '';
    $('ashareCalendarMonthStats').textContent = upDayInfo+'月均 '+pct(summary.average)+' · '+summary.count+' 年样本';
    const firstDay = (new Date(Date.UTC(calendarYear,calendarMonth - 1,1)).getUTCDay()+6)%7;
    const lastDay = new Date(Date.UTC(calendarYear,calendarMonth,0)).getUTCDate();
    const dayButton = (day,leapDay = false) => {
      const sample = ashareCalendar.days[calendarDateKey(calendarMonth,day)];
      const average = pct(sample?.average);
      const mood = tone(sample?.average);
      const label = calendarMonth+' 月 '+day+' 日'+(sample ? '，历史平均 '+average : '，无交易样本');
      return '<button type="button" class="ashare-calendar-day '+mood+(leapDay?' ashare-calendar-leap':'')+
        '" data-calendar-day="'+day+'" aria-pressed="false" aria-label="'+label+'"><span>'+
        (leapDay?'29 日 · 闰日':day)+'</span><strong>'+average+'</strong></button>';
    };
    const padding = '<span aria-hidden="true"></span>'.repeat(firstDay);
    const dates = Array.from({length:lastDay},(_,index) => dayButton(index + 1)).join('');
    const leapDay = calendarMonth === 2 && lastDay === 28 ? dayButton(29,true) : '';
    $('ashareCalendarDays').innerHTML = padding+dates+leapDay;
    drawCalendarDetail();
  }

  async function loadAshareCalendar() {
    try {
      const next = await get('/api/finance/a-share-calendar');
      if (next.months?.length !== 12 || !next.days || !next.end) throw new Error('日历数据不完整');
      ashareCalendar = next;
      $('ashareCalendarStatus').textContent = next.start+' 至 '+next.end;
      $('ashareCalendarMonths').innerHTML = next.months.map(({average},index) =>
        '<button type="button" data-calendar-month="'+(index+1)+'" aria-pressed="false"><span>'+
        (index+1)+' 月</span><strong class="'+tone(average)+'">'+pct(average)+'</strong></button>').join('');
      $('ashareCalendarBody').hidden = false;
      drawCalendarMonth();
      return true;
    } catch (_) {
      $('ashareCalendarStatus').textContent = ashareCalendar ? '更新失败，仍显示截至 '+ashareCalendar.end+' 的数据' : '历史数据暂不可用，可点击刷新本栏';
      return false;
    }
  }

  $('ashareCalendarMonths').addEventListener('click',event => {
    const button = event.target.closest('[data-calendar-month]');
    if (!button) return;
    calendarMonth = Number(button.dataset.calendarMonth);
    calendarDay = 1;
    drawCalendarMonth();
  });
  $('ashareCalendarDays').addEventListener('click',event => {
    const button = event.target.closest('[data-calendar-day]');
    if (!button) return;
    calendarDay = Number(button.dataset.calendarDay);
    drawCalendarDetail();
    if (matchMedia('(max-width: 760px)').matches) $('ashareCalendarDetail').scrollIntoView({block:'nearest'});
  });
  $('a-share-calendar').addEventListener('click',event => {
    const monthBtn = event.target.closest('[data-rank-month]');
    if (monthBtn && ashareCalendar) {
      const targetMonth = Number(monthBtn.dataset.rankMonth);
      const {daysByUpRate} = getCalendarRankings(ashareCalendar);
      const topInMonth = daysByUpRate.find(item => item.month === targetMonth);
      calendarMonth = targetMonth;
      calendarDay = topInMonth ? topInMonth.day : 1;
      drawCalendarMonth();
      return;
    }
    const dateBtn = event.target.closest('[data-rank-date]');
    if (dateBtn && ashareCalendar) {
      const [m,d] = dateBtn.dataset.rankDate.split('-').map(Number);
      calendarMonth = m;
      calendarDay = d;
      drawCalendarMonth();
      $('ashareCalendarDetail').scrollIntoView({behavior:'smooth',block:'nearest'});
    }
  });

  const signalNames = {
    daily: '基础方向', premarket: '盘前精选', dual: '盘前双模型', dualStrong: '双模型强信号',
    opening: '开盘确认', strong: '开盘强确认', adaptive: '动态开盘确认',
  };
  const signalRate = value => Number.isFinite(value) ? fmt(value * 100, 2) + '%' : '—';
  let selectedPriorityDate;

  function priorityList(ranking) {
    return '<ol class="priority-list">' + ranking.map(({key, hits, count, hitRate}, index) =>
      `<li><span>${index === 0 ? '首选' : index + 1}</span>
        <b>${esc(signalNames[key])}</b><strong>${signalRate(hitRate)}</strong><small>${hits}/${count}</small></li>`
    ).join('') + '</ol>';
  }

  let comparisonIndex = 0;
  let comparisonPage = 0;
  function renderComparison(study) {
    const view = study?.comparison;
    $('forecastComparison').hidden = !view?.sessions;
    if (!view?.sessions) return;
    const models = [
      ['pre', '08:40', '原模型', study.live.pre?.direction],
      ['ridge', '08:40', '方向岭回归', study.live.pre?.ridgeDirection],
      ['weighted', '08:40', '动态加权', study.live.pre?.weightedDirection],
      ['gap', '09:26', '开盘基准', study.live.open?.gapDirection],
      ['blend', '09:26', '开盘融合', study.live.open?.blendDirection],
      ['corrected', '09:26', '开盘修正', study.live.open?.correctedDirection],
    ];
    const periods = [view, ...view.periods.filter(part => part.sessions !== view.sessions)];
    const select = $('comparisonPeriod');
    select.innerHTML = periods.map((part, index) =>
      `<option value="${index}">${!index ? '近 ' + part.sessions + ' 个交易日' :
        (index === 1 ? '最近 ' + part.sessions + ' 日' : part.start + ' 至 ' + part.end)}</option>`
    ).join('');
    if (!periods[comparisonIndex]) comparisonIndex = 0;
    const pageSize = 20;
    const ledger = $('comparisonLedger');
    let days;
    function showPage() {
      const first = comparisonPage * pageSize;
      const visible = days.slice(first, first + pageSize);
      $('comparisonOlder').disabled = first + pageSize >= days.length;
      $('comparisonNewer').disabled = first === 0;
      $('comparisonPage').textContent = `${first + 1}–${first + visible.length} / ${days.length} 日`;
      $('comparisonRows').innerHTML = visible.map(day => {
        const actual = day.change > 0 ? '偏涨' : day.change < 0 ? '偏跌' : null;
        const cells = models.map(([key]) => {
          const value = day[key];
          return `<td>${value ? (value === actual ? '✓ ' : '× ') + esc(value.slice(1)) : '–'}</td>`;
        }).join('');
        return `<tr><th scope="row">${esc(day.date)}${day.imputed ? '*' : ''}</th>${cells}<td>${pct(day.change / 100)}</td></tr>`;
      }).join('');
    }
    function showPeriod() {
      select.value = String(comparisonIndex);
      const part = periods[comparisonIndex];
      days = view.history.filter(d => d.date >= part.start && d.date <= part.end).reverse();
      comparisonPage = Math.min(comparisonPage, Math.floor((days.length - 1) / pageSize));
      $('comparisonRange').textContent = `${part.start} 至 ${part.end} · ${part.sessions} 个交易日 · 收盘对昨收`;
      function stage(time, label) {
        const group = models.filter(([, at]) => time === at);
        const baseline = group[0][0];
        const rows = group.map(([key,,name,live]) => {
          const item = part.scores[key];
          const delta = item.improved - item.lost;
          const diff = key === baseline ? '对照' : `${delta > 0 ? '+' : ''}${delta} 次`;
          const today = live ? `<b class="${live === '偏涨' ? 'up' : 'down'}">${esc(live)}</b>` : '<span class="subtle">—</span>';
          const trial = ['weighted','corrected'].includes(key) ? '<small>试验</small>' : '';
          return `<div class="comparison-row"><span>${name}${trial}</span>${today}
            <span><strong>${signalRate(item.hitRate)}</strong><small>${item.hits} / ${item.count}</small></span>
            <span>${diff}</span></div>`;
        });
        return `<section><h5>${time} · ${label}</h5>
          <div class="comparison-row subtle"><span>模型</span><span>今日</span><span>命中率</span><span>净增</span></div>
          ${rows.join('')}</section>`;
      }
      $('comparisonScores').innerHTML = stage('08:40', '盘前预测') + stage('09:26', '开盘后更新');
      const notes = days.filter(day => day.imputed).map(day => `* ${day.date} ${day.imputed} 数据过旧，该因子按 0 处理，不加入后续训练。`);
      if (study.live.pre?.imputed) notes.unshift(`今日 ${study.live.pre.imputed} 因子按 0 处理。`);
      $('comparisonNote').textContent = ['净增按同一时段、双方都有预测的日期计算。09:26 已计入开盘涨跌。试验模型经过历史筛选，实际表现单独记录。', ...notes].join(' ');
      if (ledger.open) showPage();
    }
    select.onchange = () => { comparisonIndex = Number(select.value); comparisonPage = 0; showPeriod(); };
    $('comparisonOlder').onclick = () => { comparisonPage++; showPage(); };
    $('comparisonNewer').onclick = () => { comparisonPage--; showPage(); };
    ledger.ontoggle = () => { if (ledger.open) showPage(); };
    $('comparisonLiveResults').textContent = '实际锁定记录（不补录） · ' + models.map(([key,,label]) => {
      const score = study.settled?.comparison?.scores[key];
      return label + (score?.count ? ` ${score.hits}/${score.count}` : ' 待验证');
    }).join(' · ');
    showPeriod();
  }

  function renderPriority(study) {
    const view = study.priority;
    $('priorityPanel').hidden = !view?.history?.length;
    if (!view?.history?.length) return;
    const {pre, open, ranking} = study.live;
    const dirClass = direction => direction === '偏涨' ? 'up' : 'down';
    const fallbackNote = '<p class="subtle">市场日期未对齐，按盘前已知的最近收盘数据计算，仅使用基础方向。</p>';
    $('priorityToday').innerHTML = ranking?.length
      ? `<div class="ashare-calendar-title"><h4>今日首选 · ${esc(signalNames[ranking[0].key])}
          <span class="${dirClass(pre.direction)}">${esc(pre.direction)}</span></h4>
          <span class="subtle">${open ? '含开盘确认' : '盘前排名'} · 此前命中率与样本</span></div>${priorityList(ranking)}${pre.baseOnly ? fallbackNote : ''}`
      : '';
    $('priorityTitle').textContent = `近 ${view.history.length} 个交易日 · 每日首选回测`;
    $('priorityPeriod').textContent = view.start + ' 至 ' + view.end;
    const total = (label, group) => `<div><span>${label}</span><strong>${signalRate(group.hitRate)}</strong>
      <small>${group.hits} / ${group.count} 次命中</small></div>`;
    $('priorityTotals').innerHTML = total('总体命中率', view.all) + total('精选信号首选', view.selected)
      + total('基础方向首选', view.base)
      + `<div><span>预测覆盖率</span><strong>${signalRate(view.coverage)}</strong><small>${view.all.count} / ${view.history.length} 个交易日</small></div>`;
    $('priorityFallback').textContent = [
      view.fallback?.count ? `其中 ${view.fallback.count} 天市场日期未对齐，仅用基础方向，命中 ${view.fallback.hits} 天。` : '',
      view.skipped ? `${view.skipped} 天缺少计算所需数据，未计入命中率。` : '',
    ].join('');

    const grid = $('priorityDays');
    const result = day => day.correct == null ? '数据不足' : day.correct ? '命中' : '未命中';
    const activeDay = view.history.find(day => day.date === selectedPriorityDate) || view.history[0];
    const focused = grid.contains(document.activeElement) ? document.activeElement.dataset.date : null;
    grid.innerHTML = [...view.history].reverse().map(day => {
      const label = esc(day.date + ' · ' + result(day) + (day.baseOnly ? ' · 基础方向兜底' : ''));
      const state = day.correct == null ? 'empty' : day.correct ? 'hit' : 'miss';
      return `<button type="button" data-date="${esc(day.date)}" class="${state}" aria-label="${label}"
        title="${label}" aria-pressed="false">${day.correct == null ? '–' : day.correct ? '✓' : '×'}</button>`;
    }).join('');
    function showDay(day) {
      for (const button of grid.children) button.setAttribute('aria-pressed', String(button.dataset.date === day.date));
      const direction = day.direction ? `<b class="${dirClass(day.direction)}">${esc(day.direction)}</b>` : '';
      $('priorityDetail').innerHTML = `<div class="priority-key"><b>${esc(day.date)} ${direction}</b>
        <span>收盘 ${pct(day.change / 100)} · ${result(day)}</span></div>`
        + (day.ranking.length ? priorityList(day.ranking) : '<p>当天缺少计算所需的历史行情。</p>')
        + (day.baseOnly ? fallbackNote : '');
    }
    grid.onclick = event => {
      const day = view.history.find(row => row.date === event.target.dataset.date);
      if (!day) return;
      selectedPriorityDate = day.date;
      showDay(day);
    };
    showDay(activeDay);
    if (focused) Array.from(grid.children).find(el => el.dataset.date === focused)?.focus({preventScroll: true});
  }

  function renderSelection(data) {
    const panel = $('forecastSelection');
    const study = data.selection;
    renderComparison(study);
    panel.hidden = !study;
    if (!study) return;
    renderPriority(study);
    const {pre, open} = study.live;
    const {gap, strongGap, probability, openingMultiplier} = study.rules;
    const check = pre?.check;
    const rate = signalRate;
    const directionClass = value => value === '偏涨' ? 'up' : value === '偏跌' ? 'down' : '';
    const card = (label, value, detail) => `<div class="ashare-forecast-kpi">
      <span>${esc(label)}</span><strong class="${directionClass(value)}">${esc(value)}</strong>
      <small>${esc(detail)}</small></div>`;
    const closed = data.status === 'closed';
    const preWait = study.preClosed ? '未锁定' : '等待盘前数据';
    const openWait = study.openingClosed ? '未锁定' : study.openingDue ? '等待当日开盘价' : '等待开盘';
    const preText = pre ? (pre.selected ? pre.direction : '观望') : preWait;
    const openText = open ? (open.selected ? pre.direction : '观望') : openWait;
    let dualText = preWait;
    let dualDetail = '等待两个模型给出盘前方向';
    if (pre) {
      dualText = check?.selected == null ? '缺少数据' : check.selected ? pre.direction : '观望';
      if (check?.estimate != null) {
        const opposite = (check.estimate > 0) !== (pre.direction === '偏涨');
        const reason = check.strong ? '强信号' : check.selected ? '方向一致' : opposite ? '方向分歧' : '未达门槛';
        dualDetail = `${reason} · 预估 ${pct(check.estimate / 100)} · 门槛 ±${fmt(check.threshold)}% · 强信号 ±${fmt(check.strongThreshold)}%`;
      } else {
        dualDetail = '本次缺少完整的盘前模型输入';
      }
    } else if (study.preClosed) {
      dualDetail = '未取得有效盘前信号';
    }
    const dynamicText = open?.adaptive == null ? (open ? '缺少数据' : openWait) : open.adaptive ? pre.direction : '观望';
    const dynamicDetail = check?.gapThreshold != null
      ? `今日门槛 ±${fmt(check.gapThreshold)}%${open ? ' · 开盘 ' + pct(open.gap / 100) : ''}`
      : '等待盘前波动数据';
    $('selectionDate').textContent = study.date + (closed ? ' · 休市' : '');
    $('selectionLive').innerHTML = closed || pre?.baseOnly ? '' : [
      card('08:40 起 · 盘前精选', preText, pre
        ? `原始方向 ${pre.direction} · ${rate(Math.max(pre.probUp, 1 - pre.probUp))} · ${pre.reason}`
        : study.preClosed ? '未取得有效盘前信号' : '等待海外收盘数据核对'),
      card('08:40 起 · 双模型盘前验证', dualText, dualDetail),
      card('09:26 起 · 开盘确认', !pre && study.preClosed ? '无盘前记录' : openText, open
        ? `开盘 ${pct(open.gap / 100)} · ${open.reason}${open.strong ? ' · 强确认' : ''}`
        : !pre && study.preClosed ? '今日跳过确认' : study.openingClosed ? '未获取有效开盘价' : '仅使用当日开盘价与昨收'),
      card('09:26 起 · 动态开盘确认', !pre && study.preClosed ? '无盘前记录' : dynamicText,
        !pre && study.preClosed ? '今日跳过确认' : dynamicDetail),
    ].join('');
    $('selectionRange').textContent = study.start
      ? `${study.start} 至 ${study.end} · 覆盖率按可计算基础方向的 ${study.stats.daily.eligible} 个交易日统计`
      : '历史样本不足';
    const groups = [
      ['daily', '基础方向'], ['premarket', '盘前精选'],
      ['dual', '盘前双模型'], ['dualStrong', '其中双模型强信号'],
      ['opening', `开盘确认 ≥ ${gap}%`], ['strong', `其中强确认 ≥ ${strongGap}%`],
      ['adaptive', '动态开盘确认'],
    ];
    $('selectionStats').innerHTML = groups.filter(([key]) => study.stats[key]).map(([key, label]) => {
      const stats = study.stats[key];
      const live = study.settled?.[key];
      const later = study.since2025?.[key];
      return `<tr><th scope="row">${esc(label)}</th><td><strong>${rate(stats.hitRate)}</strong></td>
        <td>${stats.hits} / ${stats.count}</td><td>${rate(stats.coverage)}</td>
        <td>${later?.count ? rate(later.hitRate) + ' (' + later.hits + '/' + later.count + ')' : '—'}</td>
        <td>${stats.count ? stats.maxMisses : '—'}</td><td>${rate(stats.intradayRate)}</td>
        <td>${live?.count ? live.hits + ' / ' + live.count : '待验证'}</td></tr>`;
    }).join('');
    $('selectionCriteria').textContent = `盘前精选要求方向概率至少 ${fmt(probability * 100, 0)}%，且 ASHR、FXI 盘中涨跌及 ASHR 相对上证的涨跌差均同向。双模型要求预测方向一致、预估涨跌幅达到波动门槛。动态开盘确认要求缺口与基础方向一致，幅度达到近 20 日平均绝对涨跌幅的 ${fmt(openingMultiplier * 100, 0)}%。`;
    $('selectionRecent').innerHTML = study.recent.map(row => {
      const labels = [];
      if (row.premarket) labels.push('盘前精选');
      if (row.dual) labels.push(row.dualStrong ? '双模型强信号' : '盘前双模型');
      if (row.opening) labels.push(row.strong ? '强确认' : '开盘确认');
      if (row.adaptive) labels.push('动态确认');
      return `<tr><td>${esc(row.date)}</td><td>${labels.join(' · ')}</td>
        <td class="${directionClass(row.direction)}">${esc(row.direction)}</td>
        <td>${row.gap == null ? '—' : pct(row.gap / 100)}</td><td>${pct(row.change / 100)}</td>
        <td>${row.correct ? '命中' : '未命中'}</td></tr>`;
    }).join('');
  }

  let ashareForecastData = null;
  function renderAshareForecast(data) {
    const body = $('ashareForecastBody');
    const v2 = data?.premarketV2;
    const leader = data?.leader;
    if (!v2?.available) {
      body.hidden = true;
      $('ashareForecastStatus').textContent = v2?.reason || '盘前预测数据暂不可用，请稍后刷新';
      return;
    }
    renderSelection(data);
    ashareForecastData = data;
    body.hidden = false;
    const active = v2.signal || v2.preview || leader?.signal || null;
    const statusText = data.status === 'live'
      ? `盘前模型 · ${v2.name}`
      : data.status === 'scheduled'
        ? '北京时间 08:40 锁定当日盘前方向'
        : data.status === 'closed'
          ? `休市（最新收盘 ${data.latestSse || v2.trainingEnd}）`
          : `当日已收盘（${data.latestSse || v2.trainingEnd}）`;
    $('ashareForecastStatus').textContent = statusText;

    const dirEl = $('ashareForecastDirection');
    const badgeEl = $('ashareForecastBadge');
    const targetEl = $('ashareForecastTargetLabel');
    const probEl = $('ashareForecastProbText');

    if (data.status === 'scheduled') {
      targetEl.textContent = '今日盘前方向等待发布';
      dirEl.textContent = '08:40 发布';
      dirEl.className = 'ashare-forecast-direction neutral';
      badgeEl.hidden = true;
      probEl.textContent = '严格遵守 08:40 盘前定稿规则，确保欧美与中概 ETF 收盘完整后再输出方向。';
    } else if (active && (active.direction === '偏涨' || active.direction === '偏跌')) {
      const isPreview = Boolean(active.isPreview || !v2.signal);
      targetEl.textContent = isPreview
        ? `下一交易日 ${active.date} 盘前参考（交易日 08:40 正式锁定）`
        : `目标交易日 ${active.date} 盘前预测方向`;
      dirEl.textContent = active.direction;
      dirEl.className = 'ashare-forecast-direction ' + (active.direction === '偏涨' ? 'up' : 'down');
      if (active.baseOnly) {
        badgeEl.textContent = '基础方向兜底';
        badgeEl.hidden = false;
      } else if (active.highConfidence) {
        badgeEl.textContent = isPreview ? '高置信参考' : '高置信信号';
        badgeEl.hidden = false;
      } else {
        badgeEl.textContent = isPreview ? '盘前预演' : '常规信号';
        badgeEl.hidden = false;
      }
      const probUp = Number.isFinite(active.probUp) ? active.probUp * 100 : null;
      const probDown = probUp === null ? null : 100 - probUp;
      probEl.textContent = probUp === null
        ? '基于盘前跨市场因子综合估算'
        : `模型估算上涨概率 ${fmt(probUp, 1)}% · 下跌概率 ${fmt(probDown, 1)}%（训练样本截至 ${active.trainingEnd || v2.trainingEnd}）`;
    } else {
      targetEl.textContent = '盘前数据核对中';
      dirEl.textContent = '等待数据';
      dirEl.className = 'ashare-forecast-direction neutral';
      badgeEl.hidden = true;
      probEl.textContent = '所需海外隔夜收盘尚未完全更新，请稍后刷新。';
    }

    const r250 = (v2.rolling || []).find(item => item.window === 250);
    const kpis = [
      {
        label: `近 ${v2.count} 日样本外胜率`,
        value: v2.hitRate == null ? '—' : fmt(v2.hitRate * 100, 2) + '%',
        sub: `${v2.hits}/${v2.count} 命中 · 基准期 ${v2.start} 至 ${v2.end}`,
      },
      {
        label: '全历史样本外滚动胜率',
        value: v2.all?.hitRate == null ? '—' : fmt(v2.all.hitRate * 100, 2) + '%',
        sub: v2.all ? `${v2.all.hits}/${v2.all.count} 命中 · 显著性 z=${fmt(v2.all.zScore, 2)}` : '',
      },
      {
        label: '近 1 年（250 日）胜率',
        value: r250?.hitRate == null ? '—' : fmt(r250.hitRate * 100, 2) + '%',
        sub: r250 ? `${r250.hits}/${r250.count} 命中（${r250.start} 至 ${r250.end}）` : '',
      },
      {
        label: '高置信信号胜率（|P-50%|≥8%）',
        value: v2.highConfidence?.hitRate == null ? '—' : fmt(v2.highConfidence.hitRate * 100, 2) + '%',
        sub: v2.highConfidence ? `${v2.highConfidence.hits}/${v2.highConfidence.count} 命中 · 覆盖 ${fmt((v2.highConfidence.coverage || 0) * 100, 0)}% 交易日` : '',
      },
    ];
    $('ashareForecastKpis').innerHTML = kpis.map(item =>
      `<div class="ashare-forecast-kpi"><span>${esc(item.label)}</span><strong>${esc(item.value)}</strong><small>${esc(item.sub)}</small></div>`
    ).join('');

    const factors = v2.topContributors || [];
    $('ashareForecastFactorCount').textContent = `${factors.length} 项纯盘前因子 · 按贡献度排序`;
    $('ashareForecastFactorsBody').innerHTML = factors.length
      ? factors.map(item => {
          const valText = item.unit === 'flag'
            ? (item.value ? '是' : '否')
            : item.unit === 'pos'
              ? fmt(item.value, 2)
              : pct(item.value / 100);
          const c = item.contribution;
          const cText = (c >= 0 ? '+' : '') + fmt(c, 3);
          const cCls = c > 0.002 ? 'up' : c < -0.002 ? 'down' : 'neutral';
          return `<tr><td>${esc(item.name)}</td><td>${esc(item.date || '—')}</td><td>${esc(valText)}</td><td class="${cCls}">${esc(cText)}</td></tr>`;
        }).join('')
      : '<tr><td colspan="4" class="empty">08:40 盘前窗口开放后展示当日因子贡献明细</td></tr>';

    const recent = data.recentVerification || [];
    const recentHits = recent.filter(r => r.correct).length;
    $('ashareForecastRecentSummary').textContent = recent.length
      ? `近 ${recent.length} 日命中 ${recentHits}/${recent.length}（${fmt(recentHits / recent.length * 100, 1)}%）`
      : '';
    $('ashareForecastRecentBody').innerHTML = recent.map(row => {
      const pCls = row.predicted === '偏涨' ? 'up' : 'down';
      const aCls = row.actualChange > 0 ? 'up' : row.actualChange < 0 ? 'down' : 'neutral';
      const rCls = row.correct ? 'up' : 'down';
      const tag = row.source === 'published' ? '实盘' : '回算';
      return `<tr><td>${esc(row.date)}</td><td class="${pCls}">${esc(row.predicted)}${row.highConf ? ' ★' : ''}</td><td>${Number.isFinite(row.probUp) ? fmt(row.probUp * 100, 1) + '%' : '—'}</td><td class="${aCls}">${pct(row.actualChange / 100)}</td><td class="${rCls}">${row.correct ? '对' : '错'} <small>${tag}</small></td></tr>`;
    }).join('');

    $('ashareForecastYearlyBody').innerHTML = (v2.byYear || []).slice().reverse().map(row => {
      const cls = row.hitRate >= 0.55 ? 'up' : row.hitRate < 0.5 ? 'down' : 'neutral';
      return `<tr><td>${esc(row.year)} 年</td><td>${row.hits} / ${row.count}</td><td class="${cls}"><strong>${fmt(row.hitRate * 100, 2)}%</strong></td></tr>`;
    }).join('');

    $('ashareForecastCompareBody').innerHTML = (data.comparison || []).map(item => {
      const isWinner = item.id === (data.leader?.id || v2.id);
      return `<tr class="${isWinner ? 'selected' : ''}"><td>${esc(item.name)}${isWinner ? '（当前发布）' : ''}</td><td class="${isWinner ? 'up' : ''}"><strong>${item.hitRate == null ? '—' : fmt(item.hitRate * 100, 2) + '%'}</strong> <small>(${item.count}日)</small></td><td>${esc(item.note || '')}</td></tr>`;
    }).join('');

    $('ashareForecastRules').innerHTML = (v2.antiLeakageRules || []).map(rule => `<li>${esc(rule)}</li>`).join('');
  }

  async function loadAshareForecast() {
    if (!$('a-share-forecast')) return true;
    try {
      const data = await get('/api/finance/a-share-forecast?view=full', 45000);
      renderAshareForecast(data);
      return true;
    } catch (_) {
      $('ashareForecastStatus').textContent = ashareForecastData
        ? '刷新失败，仍显示上一次已加载的预测模型结果'
        : '海外盘前行情读取较慢或暂不可用，请点击右上角刷新重试';
      return false;
    }
  }

  const footballDate=$('footballDate'), footballStatus=$('footballStatus'), footballMatches=$('footballMatches');
  const footballDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
  const footballTime=new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  });
  const footballStates={
    scheduled:'未开球',live:'进行中',final:'已结束',postponed:'延期',
    canceled:'取消',abandoned:'腰斩',suspended:'中断',delayed:'延迟',unknown:'状态待更新'
  };
  let footballLeague='all', footballData=null, footballError='', footballRequest=0;
  function offsetFootballDay(date,days){
    return new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
  }
  function updateFootballDateControls(){
    const today=footballDay.format(new Date());
    footballDate.min=offsetFootballDay(today,-30);
    footballDate.max=offsetFootballDay(today,90);
    if(!footballDate.value)footballDate.value=today;
    $('footballPrevious').disabled=footballDate.value<=footballDate.min;
    $('footballNext').disabled=footballDate.value>=footballDate.max;
    $('footballToday').disabled=footballDate.value===today;
  }
  function footballCrest(id){
    return Number.isSafeInteger(id)&&id>0
      ?`<img class="football-crest" src="/api/finance/football-crests/${id}" width="20" height="20" alt="" loading="lazy" decoding="async" fetchpriority="low">`
      :'';
  }
  function footballMatchRow(match,caption,crest=footballCrest){
    const start=match.timeConfirmed
      ?`<time datetime="${esc(match.kickoff)}">${footballTime.format(new Date(match.kickoff))}</time>`
      :'<span>时间待定</span>';
    return `<li class="football-match">
      <div class="football-kickoff">${start}<small>${esc(caption)}</small></div>
      <div class="football-teams">
        <span class="football-team-line"><small>主</small>${crest(match.homeCrestId)}<span>${esc(match.home)}</span></span>
        <span class="football-team-line"><small>客</small>${crest(match.awayCrestId)}<span>${esc(match.away)}</span></span>
      </div>
      <div class="football-result"><strong>${match.score?esc(match.score.join(' : ')):'—'}</strong><small data-state="${esc(match.state)}">${esc(footballStates[match.state]||footballStates.unknown)}</small></div>
    </li>`;
  }
  function renderFootball(){
    const data=footballData;
    footballMatches.hidden=true;
    if(!data){
      footballMatches.replaceChildren();
      footballStatus.textContent=footballError||'正在读取赛程…';
      return;
    }
    const leagueNames=new Map(data.leagues.map(({id,name})=>[id,name]));
    const matches=data.matches.filter(match=>footballLeague==='all'||match.league===footballLeague);
    const notice=footballError||(data.partial?'部分赛程未能更新':'');
    const count=matches.length?`${matches.length} 场比赛`:
      notice?'暂无可显示的赛程':'这一天没有'+(leagueNames.get(footballLeague)||'')+'比赛';
    footballStatus.textContent=`${count}${notice?' · '+notice:''} · 数据时间 ${footballTime.format(new Date(data.updatedAt))}`;
    footballMatches.innerHTML=matches.map(match=>footballMatchRow(match,leagueNames.get(match.league))).join('');
    footballMatches.hidden=!matches.length;
  }
  async function loadFootball(){
    updateFootballDateControls();
    const date=footballDate.value, requestId=++footballRequest;
    try{
      const data=await get('/api/finance/football-schedule?date='+encodeURIComponent(date));
      if(requestId!==footballRequest)return false;
      footballData=data;
      footballError='';
      renderFootball();
      return !data.partial;
    }catch{
      if(requestId!==footballRequest)return false;
      footballError=footballData?'更新失败，保留上次赛程':'赛程暂时无法获取，可点击刷新本栏重试';
      renderFootball();
      return false;
    }
  }
  function selectFootballDay(date){
    if(!date||date<footballDate.min||date>footballDate.max){
      footballDate.value=footballData?.date||footballDay.format(new Date());
      return;
    }
    footballDate.value=date;
    updateFootballDateControls();
    if(footballData?.date===date)return;
    footballRequest++;
    footballData=null;
    footballError='';
    renderFootball();
    checks.delete(loadFootball);
    void refresh(true);
  }
  $('footballPrevious').addEventListener('click',()=>selectFootballDay(offsetFootballDay(footballDate.value,-1)));
  $('footballNext').addEventListener('click',()=>selectFootballDay(offsetFootballDay(footballDate.value,1)));
  $('footballToday').addEventListener('click',()=>selectFootballDay(footballDay.format(new Date())));
  footballDate.addEventListener('change',()=>selectFootballDay(footballDate.value));
  $('footballLeagues').addEventListener('click',event=>{
    const button=event.target.closest('[data-football-league]');
    if(!button||button.dataset.footballLeague===footballLeague)return;
    footballLeague=button.dataset.footballLeague;
    for(const tab of $('footballLeagues').querySelectorAll('button'))tab.setAttribute('aria-pressed',String(tab===button));
    renderFootball();
  });
  updateFootballDateControls();
  renderFootball();

  const standingsLeagues=$('footballStandingsLeagues');
  const standingsTitle=$('footballStandingsTitle'), standingsStatus=$('footballStandingsStatus');
  const standingsTable=$('footballStandingsTable'), standingsRows=$('footballStandingsRows');
  const standingsNote=$('footballStandingsNote'), domesticStandingsNote=standingsNote.textContent;
  const standingsCache=new Map();
  const standingsZoneLabels=new Map([
    ['champions','欧冠直通区'],['champions-qualifying','欧冠资格赛'],
    ['relegation-playoff','保级附加赛'],['relegation','降级区'],
    ['round-of-16','直通 16 强区'],['knockout-playoff','淘汰赛附加赛区'],['elimination','淘汰区']
  ]);
  let standingsLeague='700', standingsRequest=0;
  const teamFixturesDialog=$('footballTeamFixtures');
  const teamFixturesSteps=$('footballTeamFixturesSteps');
  const teamFixturesStatus=$('footballTeamFixturesStatus');
  const teamFixturesMatches=$('footballTeamFixturesMatches');
  const teamFixturesRetry=$('footballTeamFixturesRetry');
  const teamFixtureDate=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',weekday:'short'});
  const teamFixturesCache=new Map();
  let activeTeam=null, teamFixturePhase='upcoming', teamFixtureRequest=0, teamFixtureError=false;

  function renderTeamFixtures(){
    const data=activeTeam&&teamFixturesCache.get(activeTeam.key);
    const block=data?.[teamFixturePhase];
    const matches=block?.matches??[];
    const loading=!data&&!teamFixtureError;
    const unavailable=teamFixtureError||Boolean(data&&(!block||block.stale));
    const notice=matches.length?
      `${matches.length} 场 · 北京时间${unavailable?' · 显示上次数据':''}`:
      loading?'正在读取球队赛程…':unavailable?'这组赛程暂时无法获取。':
      teamFixturePhase==='recent'?'暂无已完赛记录。':'暂无已公布的联赛赛程。';
    for(const button of teamFixturesSteps.querySelectorAll('button')){
      button.setAttribute('aria-pressed',String(button.dataset.fixturePhase===teamFixturePhase));
    }
    teamFixturesStatus.textContent=notice;
    teamFixturesRetry.hidden=!unavailable;
    teamFixturesMatches.hidden=matches.length===0;
    teamFixturesMatches.innerHTML=matches.map(match=>footballMatchRow(match,teamFixtureDate.format(new Date(match.kickoff)))).join('');
  }

  async function loadTeamFixtures(){
    const team=activeTeam;
    if(!team)return;
    const requestId=++teamFixtureRequest;
    teamFixtureError=false;
    teamFixturesRetry.hidden=true;
    try{
      const params=new URLSearchParams({league:team.league,team:team.id});
      const response=await get('/api/finance/football-team-fixtures?'+params);
      if(requestId!==teamFixtureRequest||!teamFixturesDialog.open)return;
      teamFixturesCache.set(team.key,response);
      renderTeamFixtures();
    }catch{
      if(requestId===teamFixtureRequest&&teamFixturesDialog.open){
        teamFixtureError=true;
        renderTeamFixtures();
      }
    }
  }

  function renderFootballStandings(error=''){
    const data=standingsCache.get(standingsLeague);
    const selected=standingsLeagues.querySelector('[aria-pressed="true"]');
    standingsTitle.textContent=selected.textContent+'积分榜';
    standingsNote.textContent=standingsLeague==='775'
      ?'欧冠联赛阶段结束后，前 8 名直通 16 强，第 9–24 名参加淘汰赛附加赛，第 25 名及以后出局。'
      :domesticStandingsNote;
    standingsTable.hidden=!data;
    if(!data){
      standingsRows.replaceChildren();
      standingsStatus.textContent=error||'正在读取积分榜…';
      return;
    }
    const updated=new Date(data.updatedAt);
    const season=`${data.season}–${data.season+1} 赛季`;
    const notice=error||(data.stale?'更新暂不可用 · ':'');
    standingsStatus.textContent=`${season} · ${notice}最近获取 ${footballDay.format(updated).slice(5)} ${footballTime.format(updated)}（北京时间）`;
    standingsRows.innerHTML=data.teams.map(team=>{
      const zoneLabel=standingsZoneLabels.get(team.zone);
      return `<tr${zoneLabel?` data-zone="${esc(team.zone)}"`:''}>
        <td>${esc(team.rank)}</td>
        <th scope="row"><div class="football-team-line">
          <button type="button" class="football-fixture-link football-team-line" data-fixture-team="${esc(team.id)}" aria-label="查看 ${esc(team.name)} 赛程" aria-haspopup="dialog">
            ${footballCrest(team.crestId)}<span>${esc(team.name)}</span>
          </button>
          ${zoneLabel?`<span class="football-standing-zone">${esc(zoneLabel)}</span>`:''}
        </div></th>
        <td><strong>${esc(team.points)}</strong></td>
        <td>${esc(team.played)}</td><td>${esc(team.wins)}</td><td>${esc(team.draws)}</td><td>${esc(team.losses)}</td>
        <td>${esc(team.goalsFor)}</td><td>${esc(team.goalsAgainst)}</td><td>${esc(sign(team.goalDifference)+team.goalDifference)}</td>
      </tr>`;
    }).join('');
  }

  async function loadFootballStandings(){
    const league=standingsLeague, requestId=++standingsRequest;
    try{
      const data=await get('/api/finance/football-standings?league='+encodeURIComponent(league));
      if(requestId!==standingsRequest)return false;
      standingsCache.set(league,data);
      renderFootballStandings();
      return !data.stale;
    }catch{
      if(requestId!==standingsRequest)return false;
      renderFootballStandings(standingsCache.has(league)?'更新失败 · ':'积分榜暂时无法获取，可点击刷新本栏重试');
      return false;
    }
  }

  standingsLeagues.addEventListener('click',event=>{
    const button=event.target.closest('[data-standing-league]');
    if(!button||button.dataset.standingLeague===standingsLeague)return;
    standingsLeague=button.dataset.standingLeague;
    standingsRequest++;
    for(const tab of standingsLeagues.querySelectorAll('button'))tab.setAttribute('aria-pressed',String(tab===button));
    standingsTable.scrollLeft=0;
    renderFootballStandings();
    checks.delete(loadFootballStandings);
    void refresh(true);
  });

  const eplScopes=$('eplRankingScopes'), eplMetricSelect=$('eplRankingMetric');
  const eplTable=$('eplRankingTable'), eplRows=$('eplRankingRows'), eplMore=$('eplRankingMore');
  const eplStatus=$('eplRankingStatus');
  const eplCache=new Map(), eplCatalogues=new Map();
  let eplScope='person', eplMetric='goals', eplRequest=0, eplExpanded=false;

  function renderEplRanking(failed=false){
    const data=eplCache.get(eplScope+':'+eplMetric), players=eplScope==='person';
    const metrics=eplCatalogues.get(eplScope)??[{key:'goals',label:players?'射手榜':'进球'}];
    const options=eplMetricSelect.options;
    if(options.length!==metrics.length||metrics.some(({key,label},i)=>options[i].value!==key||options[i].text!==label)){
      eplMetricSelect.replaceChildren(...metrics.map(({key,label})=>new Option(label,key)));
    }
    eplMetricSelect.value=eplMetric;
    eplMetricSelect.disabled=!eplCatalogues.has(eplScope);
    const rows=data?.rows??[];
    const displayed=eplExpanded?rows:rows.slice(0,20);
    $('eplRankingName').textContent=players?'球员':'球队';
    $('eplRankingTeam').hidden=!players;
    $('eplRankingValue').textContent=data?.label==='射手榜'?'进球':data?.label??'数据';
    eplTable.querySelector('table').classList.toggle('epl-player-ranking',players);
    eplTable.hidden=!rows.length;
    eplRows.innerHTML=displayed.map(({rank,name,team,value})=>`<tr>
      <td>${esc(rank)}</td><td>${esc(name)}</td>${players?`<td>${esc(team)}</td>`:''}<td><strong>${esc(value)}</strong></td>
    </tr>`).join('');
    eplMore.hidden=rows.length<=20;
    eplMore.textContent=eplExpanded?'收起至前 20 条':`展开全部 ${rows.length} 条`;
    eplMore.setAttribute('aria-expanded',String(eplExpanded));
    if(data){
      const updated=new Date(data.updatedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
      const count=rows.length?`${rows.length} 条 · `:'目前暂无排名 · ';
      eplStatus.textContent=`${count}北京时间 ${updated} 核对${failed||data.stale?' · 显示上次数据':''}`;
    }else{
      eplStatus.textContent=failed?'该榜单暂时无法获取，可刷新本栏重试':'正在读取英超榜单…';
    }
  }

  async function loadEplRanking(){
    const scope=eplScope, metric=eplMetric, request=++eplRequest;
    try{
      const query=new URLSearchParams({scope,metric});
      const data=await get('/api/finance/epl-rankings?'+query);
      if(request!==eplRequest)return false;
      eplCatalogues.set(scope,data.metrics);
      eplCache.set(scope+':'+metric,data);
      renderEplRanking();
      return !data.stale;
    }catch{
      if(request===eplRequest)renderEplRanking(true);
      return false;
    }
  }

  function chooseEplRanking(scope,metric){
    eplScope=scope;
    eplMetric=metric;
    eplExpanded=false;
    for(const button of eplScopes.querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.eplScope===scope));
    renderEplRanking();
    checks.delete(loadEplRanking);
    void refresh(true);
  }

  eplScopes.addEventListener('click',event=>{
    const scope=event.target.closest('[data-epl-scope]')?.dataset.eplScope;
    if(scope&&scope!==eplScope)chooseEplRanking(scope,'goals');
  });
  eplMetricSelect.addEventListener('change',()=>chooseEplRanking(eplScope,eplMetricSelect.value));
  eplMore.addEventListener('click',()=>{
    eplExpanded=!eplExpanded;
    renderEplRanking();
  });

  standingsRows.addEventListener('click',event=>{
    const button=event.target.closest('[data-fixture-team]');
    if(!button)return;
    const data=standingsCache.get(standingsLeague);
    const team=data?.teams.find(row=>row.id===button.dataset.fixtureTeam);
    if(!team)return;
    activeTeam={league:standingsLeague,id:team.id,key:standingsLeague+':'+team.id};
    teamFixturePhase='upcoming';
    teamFixtureError=false;
    $('footballTeamFixturesTitle').innerHTML=footballCrest(team.crestId)+'<span>'+esc(team.name)+'赛程</span>';
    $('footballTeamFixturesLeague').textContent=data.name+' · 本赛季';
    renderTeamFixtures();
    teamFixturesDialog.showModal();
    teamFixturesDialog.scrollTop=0;
    void loadTeamFixtures();
  });
  teamFixturesSteps.addEventListener('click',event=>{
    const button=event.target.closest('[data-fixture-phase]');
    if(!button)return;
    teamFixturePhase=button.dataset.fixturePhase;
    renderTeamFixtures();
  });
  teamFixturesRetry.addEventListener('click',loadTeamFixtures);
  teamFixturesDialog.addEventListener('close',()=>{
    if(teamFixturesDialog.open)return;
    const team=activeTeam;
    activeTeam=null;
    teamFixtureRequest++;
    if(team?.league===standingsLeague)standingsRows.querySelector('[data-fixture-team="'+team.id+'"]')?.focus({preventScroll:true});
  });

  $('football').addEventListener('error',event=>{
    if(event.target.classList?.contains('football-crest'))event.target.classList.add('is-unavailable');
  },true);

  const unitedStats=$('unitedStats'), unitedLeagueStatus=$('unitedLeagueStatus');
  const unitedBoards=[
    ['upcoming',$('unitedUpcoming'),$('unitedUpcomingStatus'),'暂无已公布的英超赛程'],
    ['recent',$('unitedRecent'),$('unitedRecentStatus'),'暂无已完赛记录']
  ];
  const unitedMatchDate=new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'
  });
  let unitedFixtures=null;

  async function loadUnitedRank(){
    try{
      const data=await get('/api/finance/football-standings?league=700');
      const united=data.teams.find(team=>team.name==='曼联');
      if(!united)throw new Error('积分榜暂无曼联');
      $('unitedRank').textContent='第 '+united.rank+' 名';
      $('unitedPoints').textContent=united.points;
      $('unitedGoalDiff').textContent=sign(united.goalDifference)+united.goalDifference;
      unitedLeagueStatus.textContent=`${data.season}–${data.season+1} 赛季${data.stale?' · 显示上次数据':''}`;
      unitedStats.hidden=false;
      return !data.stale;
    }catch{
      unitedLeagueStatus.textContent=unitedStats.hidden?'暂时无法读取英超排名':'更新失败 · 显示上次排名';
      return false;
    }
  }

  function renderUnitedFixtures(failed=false){
    for(const [phase,list,status,empty] of unitedBoards){
      const block=unitedFixtures?.[phase];
      const notice=block?(block.stale||failed?'更新失败 · 显示上次记录':''):'暂时无法读取';
      const matches=block?.matches||[];
      status.textContent=notice||(!matches.length?empty:'');
      status.hidden=matches.length>0&&!notice;
      list.innerHTML=matches.map(match=>footballMatchRow(match,unitedMatchDate.format(new Date(match.kickoff)))).join('');
      list.hidden=!matches.length;
    }
  }

  async function loadUnitedFixtures(){
    try{
      unitedFixtures=await get('/api/finance/football-manchester-united');
      renderUnitedFixtures();
      return unitedBoards.every(([phase])=>unitedFixtures[phase]&&!unitedFixtures[phase].stale);
    }catch{
      renderUnitedFixtures(true);
      return false;
    }
  }

  const footballPicksPanel=$('football-picks');
  const sportsPicks=new Map();
  let sportsPicksScript,nbaBoard,portfolioScript;
  function loadPanelScript(url){
    return new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src=url;
      script.onload=resolve;
      script.onerror=()=>{script.remove();reject(Error('模块暂未加载'));};
      document.head.append(script);
    });
  }
  function loadPortfolioScript(){
    portfolioScript??=loadPanelScript(document.body.dataset.portfolioScript).then(()=>{
      if(typeof PortfolioBacktest==='undefined')throw Error('组合计算暂未加载，请刷新本栏重试。');
    }).catch(error=>{
      portfolioScript=null;
      throw error;
    });
    return portfolioScript;
  }
  function loadSportsPicksScript(){
    sportsPicksScript??=loadPanelScript(footballPicksPanel.dataset.clientScript).catch(error=>{
      sportsPicksScript=null;
      throw error;
    });
    return sportsPicksScript;
  }
  async function openSportsFollow(leader,button){
    const request=++sportsFollowRequest;
    try{
      await loadSportsPicksScript();
      if(request!==sportsFollowRequest||activePanel!=='sports')return;
      sportsFollow??=FootballPicks.mountFollow($('sportsFollowForm'),()=>{
        checks.delete(loadFootballPicks);
        checks.delete(loadNbaPicks);
        if(activePanel==='sports')void queryLoader(loadSportsOverview,true);
      });
      void sportsFollow.open(leader,button);
    }catch{
      if(request===sportsFollowRequest){
        sportsFollowStatus.hidden=false;
        sportsFollowStatus.textContent='暂时无法打开跟单，请重试。';
      }
    }
  }
  async function refreshSportsPicks(panel,sport){
    try{
      await loadSportsPicksScript();
      if(!sportsPicks.has(sport))sportsPicks.set(sport,FootballPicks.mount(panel,sport));
      return await sportsPicks.get(sport).refresh();
    }
    catch{
      $(sport==='nba'?'nbaPickStatus':'footballPickStatus').textContent='暂时无法加载竞猜，请点击刷新本栏重试。';
      return false;
    }
  }
  const loadFootballPicks=()=>refreshSportsPicks(footballPicksPanel,'football');
  const loadNbaPicks=()=>refreshSportsPicks($('nba-picks'),'nba');
  async function refreshNba(method,status){
    const view=$('nba');
    nbaBoard??=loadPanelScript(view.dataset.clientScript).then(()=>NbaBoard.mount(view,{get,matchRow:footballMatchRow,esc}))
      .catch(error=>{nbaBoard=null;throw error;});
    try{return await (await nbaBoard)[method]();}
    catch{$(status).textContent='NBA 模块暂未加载，请点击刷新本栏重试。';return false;}
  }
  const loadNbaSchedule=()=>refreshNba('refreshSchedule','nbaScheduleStatus');
  const loadNbaStandings=()=>refreshNba('refreshStandings','nbaStandingsStatus');

  function f1Time({date,startsAt}){
    return startsAt===null?esc(date)+' · 时间待定':snapshotDateTime.format(startsAt);
  }
  function f1RaceHeading(race){
    const place=[race.circuit,race.location].filter(Boolean).join(' · ');
    return `<strong class="f1-race-name">${esc(race.name)}</strong>
      <p class="f1-race-meta">${race.season} 赛季 · 第 ${race.round} 站${place?' · '+esc(place):''}</p>`;
  }
  function renderF1Standings(standings,rowsId,roundId){
    $(roundId).textContent=standings?.round?'截至第 '+standings.round+' 站':'';
    const number=value=>Number.isFinite(value)?value:'—';
    $(rowsId).innerHTML=standings?.rows.map(row=>
      `<tr><td>${row.rank}</td><td><strong>${esc(row.name)}</strong>${row.team?'<small>'+esc(row.team)+'</small>':''}</td>
      <td>${number(row.points)}</td><td>${number(row.wins)}</td></tr>`).join('')||
      `<tr><td colspan="4">${standings?'本赛季积分榜尚未更新。':'积分榜暂不可用。'}</td></tr>`;
  }
  function f1OfficialLink(race){
    return race.source?'<p class="chart-note"><a href="'+esc(race.source)+'">F1 官方赛程</a></p>':'';
  }
  async function loadF1(){
    const status=$('f1Status');
    try{
      const {season,races,next,latest,drivers,teams,stale}=await get('/api/finance/f1');
      status.textContent=season+' 赛季 · 已公布时刻为北京时间'+(stale?' · 部分数据暂未更新':'');
      $('f1Next').innerHTML=next?f1RaceHeading(next)+
        '<dl class="f1-sessions">'+next.sessions.map(session=>
          `<div><dt>${esc(session.label)}</dt><dd>${f1Time(session)}</dd></div>`).join('')+'</dl>':
        `<p class="subtle">${races?'暂无已同步的后续赛程。':'赛程暂不可用。'}</p>`;
      if(next?.source)$('f1Next').insertAdjacentHTML('beforeend',f1OfficialLink(next));
      $('f1Latest').innerHTML=latest?f1RaceHeading(latest)+
        '<ol class="f1-podium">'+latest.podium.map(row=>
          `<li value="${row.rank}"><strong>${esc(row.name)}</strong><small>${esc(row.team)}</small></li>`).join('')+'</ol>':
        '<p class="subtle">暂无已同步的本赛季赛果。</p>';
      const stateLabel={completed:'已完赛',scheduled:'待举行',pending:'待赛果'};
      $('f1CalendarTitle').textContent=season+' 赛历';
      $('f1Calendar').innerHTML=races?.map(row=>{
        const isNext=row.season===next?.season&&row.round===next.round;
        return `<tr${isNext?' data-next':''}><td>${row.round}</td>
          <td><strong>${esc(row.name)}</strong><small>${esc(row.circuit)}</small></td>
          <td>${f1Time(row)}</td><td>${isNext?'下一站':stateLabel[row.status]}</td></tr>`;
      }).join('')||`<tr><td colspan="4">${races?'本赛季赛历尚未更新。':'赛历暂不可用。'}</td></tr>`;
      renderF1Standings(drivers,'f1Drivers','f1DriverRound');
      renderF1Standings(teams,'f1Teams','f1TeamRound');
      return true;
    }catch(error){
      status.textContent=error.message;
      for(const id of ['f1Calendar','f1Drivers','f1Teams']){
        const rows=$(id);
        if(rows.rows.length===1&&rows.rows[0].textContent.startsWith('正在读取')){
          rows.innerHTML='<tr><td colspan="4">暂未加载，请刷新本栏。</td></tr>';
        }
      }
      return false;
    }
  }
  const boardAccess=new Set(document.body.dataset.boardAccess.split(' '));
  const boardViews=new Map([...document.querySelectorAll('[data-board-view]')].map(view=>[view.id,view]));
  const boardPanes=new Map([...document.querySelectorAll('[data-board-pane]')].map(pane=>[pane.dataset.boardPane,pane]));
  const links=[...document.querySelectorAll('[data-board-link], [data-board-sublink]')];
  const moduleDialog=$('boardModules'),moduleMenu=$('boardModulesLinks'),moduleButton=$('boardModulesOpen');
  const mobileNav=matchMedia('(max-width: 650px)');
  const mainNav=$('boardNav');
  const directLinks=[...mainNav.querySelectorAll('a')];
  const favorites=new Set(['overview','a-share','simulation','us-market']);
  const mobileLinks=directLinks.filter(link=>favorites.has(link.dataset.boardLink)).slice(0,4);
  for(const link of directLinks){
    if(mobileLinks.length>=4)break;
    if(link.hasAttribute('data-board-link')&&!mobileLinks.includes(link))mobileLinks.push(link);
  }
  for(const link of mobileLinks)link.classList.add('board-nav-primary');
  mainNav.style.setProperty('--mobile-nav-count',mobileLinks.length+1);
  for(const link of directLinks){
    const copy=link.cloneNode(true);
    copy.removeAttribute('aria-current');
    moduleMenu.append(copy);
    if(copy.dataset.boardLink)links.push(copy);
  }
  moduleButton.addEventListener('click',()=>moduleDialog.showModal());
  mobileNav.addEventListener('change',event=>{if(!event.matches&&moduleDialog.open)moduleDialog.close();});

  const usSectionLoads=new Map([
    [$('us-week-ahead'),[loadUsCalendar]],
    [$('us-valuation-range'),[loadUsValuationRanges]],
    [$('us-macro'),[loadUsMacroData]],
    [$('fed-rate-market'),[loadFedRateMarket]],
    [$('usPreviewHeading').closest('section'),[loadUsPreview]],
    [$('presidential-cycle'),[loadPresidentialCycle]],
    [$('nasdaq-drawdown'),[loadNasdaqValuation,loadNasdaqDrawdown]],
    [$('nasdaq-drawdown-intervals'),[loadNasdaqDrawdown]],
    [$('us-full-rate-cycles'),[loadFullRateCycles]],
    [$('nasdaq-rate-cycles'),[loadRateCycles]],
    [$('vix'),[loadVix]],
  ]);
  const progressivePanels=new Map([
    ['a-share',{primary:loadAshare,sections:new Map([
      [$('ashareMarket'),[loadAshareMarket]],
      [$('a-share-fear-greed'),[loadAshareFearGreed]],
      [$('chinextPeHeading').closest('section'),[loadChinextValuation]],
      [$('chinextValuationRanges'),[loadChinextValuation]],
      [$('margin-balance'),[loadMarginBalance]],
      [$('ratioHeading').closest('section'),[loadRatio]],
    ])}],
    ...(hasAiko?[['aiko',{primary:loadAikoQuote,sections:new Map([
      [$('aiko-news'),[loadAikoNews]],
      [$('aikoTapeTitle').closest('section'),[loadAikoTape]],
      [$('aikoKlineTitle').closest('section'),[loadAikoHistory]],
      [$('aikoChipTitle').closest('section'),[loadAikoHistory]],
      [$('aikoFlowsTitle').closest('section'),[loadAikoFlows]],
    ])}]]:[]),
    ['us-market',{primary:loadUsDashboard,sections:usSectionLoads}],
  ]);
  const f1WagersEndpoint='/api/finance/f1-wagers';
  const f1WagerForm=$('f1WagerForm');
  const f1DriverInput=$('f1WagerDriver');
  const f1StakeInput=$('f1WagerStake');
  const f1WagerStatus=$('f1WagerStatus');
  const f1WagerNotice=$('f1WagerNotice');
  let f1WagerData,f1Draft,f1Saving=false;

  function renderF1Wagers(data){
    const {race,status,drivers,picks,balance,pool}=data;
    const active=status==='open'&&race?.startsAt>Date.now();
    const placed=Object.values(picks).find(pick=>pick.raceId===race?.id);
    const previousChoice=f1DriverInput.value;
    if(f1WagerData?.race?.id!==race?.id){
      f1Draft=undefined;
      f1StakeInput.value='';
    }
    f1WagerData=data;
    $('f1WagerRace').innerHTML=race?f1RaceHeading(race)+'<p class="subtle">正赛 '+f1Time(race)+
      (race.startsAt===null?'':'（北京时间）')+'</p>'+f1OfficialLink(race):'';
    $('f1WagerBalance').textContent='可用 '+predictionCoins(balance)+' 币';
    $('f1WagerPool').hidden=!active;
    $('f1WagerPoolAmount').textContent=predictionCoins(pool.cents)+' 币';
    $('f1WagerEntrants').textContent=pool.participants+' 人参与';
    f1WagerForm.hidden=!active||Boolean(placed);
    const messages={
      schedule:race?'正赛时刻待确认，排位结果同步后开放。':'暂无已同步的下一站赛程。',
      qualifying:'等待本站排位赛结果同步，竞猜尚未开放。',
      unavailable:'赛程或排位数据暂未更新，请稍后刷新。',
      closed:'这一站已封盘，等待正赛赛果。',
    };
    f1WagerStatus.textContent=placed?'已选择 '+placed.driverName+'，投入 '+predictionCoins(placed.stake)+' 币。':
      active?'选一位车手猜正赛冠军。':messages[status]??messages.closed;
    f1DriverInput.replaceChildren(new Option('请选择车手',''),...drivers.map(driver=>
      new Option(driver.name+(driver.team?' · '+driver.team:''),driver.id)));
    if(drivers.some(driver=>driver.id===previousChoice))f1DriverInput.value=previousChoice;
    const history=Object.values(picks).sort((a,b)=>b.placedAt-a.placedAt);
    $('f1WagerCount').textContent=history.length?' · '+history.length+' 笔':'';
    $('f1WagerEmpty').hidden=history.length>0;
    $('f1WagerHistory').hidden=!history.length;
    $('f1WagerHistory').innerHTML=history.map(pick=>{
      const outcome=pick.payout===null?'等待赛果':pick.refunded?'已退款':pick.payout>0?'已命中':'未命中';
      const returns=pick.payout===null?'':' · 返还 '+predictionCoins(pick.payout)+' 币';
      return '<li><strong>'+esc(pick.match)+'</strong> · '+esc(pick.driverName)+' · 投入 '+
        predictionCoins(pick.stake)+' 币 · '+outcome+returns+'</li>';
    }).join('');
  }

  async function loadF1Wagers(){
    try{
      const data=await get(f1WagersEndpoint);
      if(!f1Saving)renderF1Wagers(data);
      return data.status!=='unavailable';
    }catch(error){
      f1WagerForm.hidden=true;
      f1WagerStatus.textContent=error.message;
      return false;
    }
  }

  f1WagerForm?.addEventListener('submit',async event=>{
    event.preventDefault();
    if(f1Saving||f1WagerForm.hidden||!f1WagerData?.race)return;
    const {race}=f1WagerData,driverId=f1DriverInput.value;
    const stake=Math.round(Number(f1StakeInput.value)*100);
    if(!driverId||!Number.isSafeInteger(stake)||stake<100){
      f1WagerNotice.textContent='请选择车手并填写有效金额。';
      return;
    }
    if(f1Draft?.raceId!==race.id||f1Draft.driverId!==driverId||f1Draft.stake!==stake){
      f1Draft={raceId:race.id,driverId,stake,orderId:crypto.randomUUID()};
    }
    f1Saving=true;
    $('f1WagerSubmit').disabled=true;
    f1WagerNotice.textContent='正在提交…';
    try{
      const response=await fetch(f1WagersEndpoint,{method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(f1Draft),signal:AbortSignal.timeout(15000)});
      const payload=await response.json();
      if(!response.ok){f1WagerNotice.textContent=payload.error||'提交未成功，请刷新后重试。';return;}
      renderF1Wagers({...f1WagerData,...payload});
      $('f1MyWagers').open=true;
      f1Draft=undefined;
      f1WagerNotice.textContent='竞猜已提交。';
      f1Saving=false;
      await loadF1Wagers();
    }catch{
      f1WagerNotice.textContent='提交结果未确认，可以用原选项重试。';
    }finally{
      f1Saving=false;
      $('f1WagerSubmit').disabled=false;
    }
  });

  const loaders=new Map([
    ['overview',[loadIndexFutures]],
    ...[...progressivePanels].map(([panel,{primary,sections}])=>[panel,[...new Set([primary,...[...sections.values()].flat()])]]),
    ['a-share-calendar',[loadAshareCalendar]],
    ['a-share-forecast',[loadAshareForecast]],
    ['sim-paper',[()=>paperSim.refresh()]],
    ...(hasCompetition?[['sim-trading',[()=>competitionSim.refresh()]]]:[]),
    ['state-team',[loadStateTeam,loadStateTeamAmount,loadStateTeamBenchmark,loadStateTeamFutures]],
    ...(hasNasdaqQuota?[['nasdaq-quota',[loadNasdaqQuota,loadNasdaqQuotaHistory]],['nasdaq-premium',[loadNasdaqPremium]]]:[]),
    ['fund-nav',[loadDaily]],
    ['fund-trends',[loadComparisonData]],
    ['fund-spread',[loadComparisonData]],
    ['fund-estimate',[loadEstimate]],
    ['fund-income',[loadFundIncome]],
    ['fund-us-weight',[loadFundUsWeight]],
    ...(hasResearch?[
      ['research-pair',[loadComparisonData,loadNasdaqData]],
      ['research-fixed',[loadComparisonData]],
      ['research-strategy',[loadComparisonData,loadNasdaqData]],
      ['research-dividend-turnover',[loadDividendTurnover]],
    ]:[]),
    ...(hasCompetitionStudy?[['competition',[loadCompetition,loadCompetitionFinancials]]]:[]),
    ['watch',[loadWatch]],
    ['sports',[loadSportsOverview]],
    ['f1',[loadF1]],
    ['f1-wagers',[loadF1Wagers]],
    ['football',[loadFootball]],
    ['football-standings',[loadFootballStandings]],
    ['epl-rankings',[loadEplRanking]],
    ['football-picks',[loadFootballPicks]],
    ['nba',[loadNbaSchedule]],
    ['nba-standings',[loadNbaStandings]],
    ['nba-picks',[loadNbaPicks]],
    ['manchester-united',[loadUnitedRank,loadUnitedFixtures]],
    ...(boardViews.has('usage')?[['usage',[refreshCodexUsage]]]:[]),
    ...(boardViews.has('ai-reset')?[['ai-reset',[refreshAiReset]]]:[]),
    ['predictions',[loadPredictions]],
    ['coin-leaderboard',[loadCoinLeaderboard]],
  ]);
  const checks=new Map();
  const checkTime=new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
  });
  let activePanel=null, activeViewNode=null, activePaneNode=null, refreshSequence=0, viewSequence=0;
  const nearbySections=new Set();
  const sectionObserver=typeof IntersectionObserver==='function'&&new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting){nearbySections.delete(target);continue;}
      nearbySections.add(target);
      if(!document.hidden){
        for(const load of progressivePanels.get(activePanel)?.sections.get(target)??[])void queryLoader(load,false);
      }
    }
  },{rootMargin:'250px 0px'});
  if(sectionObserver)for(const {sections} of progressivePanels.values()){
    for(const section of sections.keys())sectionObserver.observe(section);
  }

  function usValuationVisible(){
    return activePanel==='us-market'&&!document.hidden&&(!sectionObserver||nearbySections.has($('us-valuation-range')));
  }

  function queryLoader(load, force){
    const previous=checks.get(load);
    if(previous?.pending&&!(force&&load===loadStateTeam))return previous.pending;
    const interval=previous?.ok===false?8000:load===loadCoinLeaderboard?0:(load===refreshCodexUsage||load===loadSportsOverview)?15000:
      [loadRatio,loadNasdaqDrawdown,loadFullRateCycles,loadRateCycles,loadAikoNews,loadUsCalendar].includes(load)?300000:60000;
    if(!force&&previous&&Date.now()-previous.at<interval)return Promise.resolve(previous);
    const entry={lastSuccess:previous?.lastSuccess};
    entry.pending=Promise.resolve().then(()=>load===loadStateTeamAmount?load(force):load()).then(Boolean,()=>false).then(ok=>{
      entry.ok=ok;
      entry.at=Date.now();
      if(ok)entry.lastSuccess=entry.at;
      entry.pending=null;
      return entry;
    });
    checks.set(load,entry);
    return entry.pending;
  }

  function setBoardStatus(state,message){
    const status=$('boardStatus');
    if(status.dataset.state!==state)status.dataset.state=state;
    if(status.textContent!==message)status.textContent=message;
  }

  async function refresh(force=false,target=null){
    if(!activePanel)return;
    const id=++refreshSequence,button=$('refresh');
    let tasks=activePanel==='overview'&&indexView==='asia-cash'?[loadAsiaCash]:
      activePanel==='fund-trends'&&overseasChart()?[loadOverseasComparison]:loaders.get(activePanel);
    if(!tasks?.length)return;
    if(activePanel==='fund-spread'&&spreadPeer.value==='160213')tasks=[...tasks,loadNasdaqData];
    const progressive=progressivePanels.get(activePanel);
    if(progressive&&sectionObserver){
      const needed=new Set([progressive.primary]);
      for(const [node,loads] of progressive.sections){
        if(nearbySections.has(node)||node.contains(target))for(const load of loads)needed.add(load);
      }
      tasks=[...needed];
    }
    const hasData=tasks.some(load=>checks.get(load)?.lastSuccess);
    const pending=tasks.map(load=>queryLoader(load,force));
    const timer=tasks.some(load=>checks.get(load).pending)?setTimeout(()=>{
      if(id!==refreshSequence)return;
      setBoardStatus('loading',hasData?'正在更新 · 显示上次数据':'正在加载本栏数据…');
      button.disabled=true;
      button.textContent='更新中…';
    },180):null;
    const primary=await pending[0];
    if(id===refreshSequence&&tasks.length>1&&primary.ok){
      clearTimeout(timer);
      setBoardStatus('ready','已检查 '+checkTime.format(primary.at)+' · 其余数据正在更新');
      button.disabled=false;
      button.textContent='刷新本栏';
    }
    const outcomes=await Promise.all(pending);
    clearTimeout(timer);
    if(id!==refreshSequence)return;
    const last=checkTime.format(Math.max(...outcomes.map(result=>result.at)));
    const healthy=outcomes.filter(result=>result.ok).length;
    if(healthy===outcomes.length)setBoardStatus('ready','已检查 '+last+'（北京时间）');
    else if(healthy)setBoardStatus('partial','部分数据暂未更新 · '+last+'（北京时间）');
    else if(hasData)setBoardStatus('partial','更新暂缓 · 显示上次数据');
    else setBoardStatus('error',navigator.onLine?'暂时无法获取本栏数据 · 可重试':'网络已断开 · 连接后可重试');
    button.disabled=false;
    button.textContent=healthy?'刷新本栏':'重试';
  }

  function panelBookmark(bookmark){
    if(bookmark==='simulation'||bookmark==='sim-paper'||bookmark==='sim-trading'){
      if((bookmark==='simulation'||bookmark==='sim-trading')&&hasCompetition)return 'sim-trading';
      if(boardAccess.has('sim-paper'))return 'sim-paper';
      return hasCompetition?'sim-trading':'boardNoAccess';
    }
    if(bookmark==='sports'&&!boardAccess.has('sports')){
      return ['football','nba','f1'].find(board=>boardAccess.has(board))??'boardNoAccess';
    }
    return bookmark;
  }

  function viewAllowed(view){
    return view&&(boardAccess.has(view.id)||view.id==='boardNoAccess'||
      view.id==='simulation'&&(boardAccess.has('sim-paper')||hasCompetition));
  }

  function showcase({scroll=false}={}){
    const hash=location.hash.slice(1);
    const requested=hash==='analysis'?'a-share-turnover':hash==='cross-market'?'overview':hash;
    let bookmark=panelBookmark(requested);
    const simulation=bookmark==='sim-paper'||bookmark==='sim-trading';
    const targetView=simulation?$('simulation'):$(bookmark)?.closest('[data-board-view]');
    if(!viewAllowed(targetView)||bookmark==='boardNoAccess'){
      const firstLink=document.querySelector('[data-board-link]');
      bookmark=panelBookmark(firstLink?.dataset.boardLink??'boardNoAccess');
    }
    if(bookmark==='sim-paper'&&!paperSim){
      paperSim=mountSimBoard('simPaperMount','sim-paper','paper-','模拟盘 · A 股 / 港股 / 美股',()=>paperWatch,updatePaperWatch);
      boardPanes.set(bookmark,$(bookmark));
    }else if(bookmark==='sim-trading'&&!competitionSim){
      competitionSim=mountSimBoard('simCompetitionMount','sim-trading','','模拟大赛 · A 股 / 港股 / 美股',()=>watch,updateWatchList);
      boardPanes.set(bookmark,$(bookmark));
    }
    const target=$(bookmark);
    let pane=boardPanes.get(bookmark)||target?.closest('[data-board-pane]');
    const view=pane?.closest('[data-board-view]')||target?.closest('[data-board-view]')||$('boardNoAccess');
    pane=pane||view.querySelector('[data-board-pane]');
    const first=!activeViewNode;
    const previous=activePanel;
    const sequence=++viewSequence;
    activePanel=pane?.dataset.boardPane||view.id;
    $('refresh').hidden=!loaders.has(activePanel);
    if(activePanel!==previous){
      $('refresh').disabled=false;
      $('refresh').textContent='刷新本栏';
      setBoardStatus('','');
    }

    if(first){
      for(const candidate of boardViews.values())candidate.hidden=candidate!==view;
      for(const candidate of boardPanes.values())candidate.hidden=candidate!==pane;
    }else{
      if(activeViewNode!==view){activeViewNode.hidden=true;view.hidden=false;}
      if(activePaneNode!==pane){
        if(activePaneNode)activePaneNode.hidden=true;
        if(pane)pane.hidden=false;
      }
    }
    activeViewNode=view;
    activePaneNode=pane;
    const navView=view.dataset.boardParent||view.id;
    for(const link of links){
      const current=link.dataset.boardLink===navView||link.dataset.boardSublink===activePanel;
      if(current&&!link.hasAttribute('aria-current'))link.setAttribute('aria-current','location');
      else if(!current&&link.hasAttribute('aria-current'))link.removeAttribute('aria-current');
    }
    if(previous==='research-pair'||activePanel==='research-pair')scheduleOptimization();
    moduleButton.classList.toggle('is-current',!mobileLinks.some(link=>link.hasAttribute('aria-current')));
    const currentTitle=view.querySelector('.board-section-title h2');
    document.title=currentTitle?currentTitle.textContent.trim()+' · Astra Markets':'Astra Markets';
    // Let the new section paint before rendering warm data and launching other work.
    requestAnimationFrame(()=>{
      setTimeout(()=>{
        if(sequence===viewSequence)void refresh(simulation&&activePanel!==previous,target);
      },0);
    });
    if(scroll||first&&bookmark&&bookmark!=='board-content'){
      requestAnimationFrame(()=>{
        if(sequence!==viewSequence)return;
        if(['aiko-news','aiko-important-news','a-share-fear-greed','a-share-turnover','margin-balance','vix','us-valuation-range','us-macro','fed-rate-market','presidential-cycle','nasdaq-drawdown','nasdaq-drawdown-intervals','us-full-rate-cycles','nasdaq-rate-cycles','state-team-holdings-value','state-team-profit','state-team-shares','state-team-share-comparison','state-team-futures'].includes(bookmark))target?.scrollIntoView({block:'start'});
        else window.scrollTo(0,0);
      });
    }
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(sequence===viewSequence)drawActivePanel();
    }));
  }

  function drawActivePanel(){
    switch(activePanel){
      case 'a-share': drawAshareFear();renderChinextValuation();drawRatio();drawMarginBalance();break;
      case 'aiko': drawAikoPanel();break;
      case 'state-team': drawStateTeamFlow();drawStateTeamShares();drawStateTeamProfit();break;
      case 'us-market': drawUsBreadth();drawVix();renderUsValuationResearch();drawPresidentialCycle();drawNasdaqDrawdown();drawFullRateCycles();drawRateCycles();break;
      case 'fund-trends': drawComparison();break;
      case 'fund-spread': drawFundSpread();break;
      case 'fund-us-weight': drawFundUsWeight();break;
      case 'research-fixed': drawPortfolio();break;
      case 'research-pair': drawPair();break;
      case 'research-strategy': if(strategyNeedsUpdate)runStrategy();else drawStrategyChart();break;
      case 'research-dividend-turnover': drawDividendBacktestChart();break;
      case 'competition': drawCompetition();break;
      case 'sim-paper': paperSim.renderWatch();break;
      case 'sim-trading': competitionSim?.renderWatch();break;
      case 'watch': draw();break;
    }
  }
  const watchCode = () => $('code').value.normalize('NFKC').trim();
  const isWatchCode = (value,type) => (type==='fund' ? /^\d{6}$/ : /^(?:(?:sh|sz|bj))?\d{6}$/i).test(value);
  const watchSearchResults = $('watchSearchResults');
  let watchRequest = 0;

  function clearWatchResults() {
    watchSearchResults.hidden = true;
    watchSearchResults.replaceChildren();
  }

  function resetWatchSearch() {
    watchRequest++;
    clearWatchResults();
    $('message').textContent = '';
    $('addButton').disabled = false;
    $('addButton').textContent = isWatchCode(watchCode(),kind) ? '查询并加入' : '搜索';
  }

  async function queryWatch(value,add) {
    const button = $('addButton');
    if (button.disabled) return;
    if (!value) {
      $('message').textContent = '请输入中文名称或代码';
      return;
    }
    if (add && watch.length >= 20) {
      $('message').textContent = '最多关注 20 个品种，请先移除不需要的自选';
      return;
    }
    const request = ++watchRequest, targetKind = kind;
    $('message').textContent = '';
    button.disabled = true;
    button.textContent = add ? '正在加入…' : '正在搜索…';
    const choices = [...watchSearchResults.querySelectorAll('button')];
    for (const choice of choices) choice.disabled = true;
    try {
      if (add) {
        const code = encodeURIComponent(value.toLowerCase());
        const data = targetKind==='fund' ? (await get('/api/finance/fund?code='+code)).fund
          : (await get('/api/finance/quotes?codes='+code)).quotes[0];
        if (request !== watchRequest) return;
        if (!data || data.error) throw new Error(data?.error || '暂未找到可用行情');
        if (watch.some(item => item.kind===targetKind && item.code===data.code)) throw new Error('已经在自选列表里了');
        if (watch.length >= 20) throw new Error('最多关注 20 个品种，请先移除不需要的自选');
        quotes.set(targetKind+':'+data.code,data);
        $('code').value = '';
        clearWatchResults();
        const saved=updateWatchList([...watch,{kind:targetKind,code:data.code,name:data.name}]);
        $('message').textContent=saved?'已加入自选 · '+data.name:'当前浏览器无法保存自选，关闭页面后可能丢失';
      } else {
        const params = new URLSearchParams({kind:targetKind,q:value});
        const {matches} = await get('/api/finance/watch-search?'+params);
        if (request !== watchRequest) return;
        watchSearchResults.innerHTML = matches.map(({name,code,category}) =>
          '<li><button type="button" data-watch-code="'+esc(code)+'"><span><strong>'+esc(name)+
          '</strong><small>'+esc(code.replace(/^[a-z]{2}/,''))+' · '+esc(category)+
          '</small></span><span class="watch-search-add">加入自选</span></button></li>').join('');
        watchSearchResults.hidden = !matches.length;
        $('message').textContent = matches.length ? '请选择要加入的品种' : '未找到匹配的品种，试试其他关键词';
      }
    } catch (error) {
      if (request === watchRequest) $('message').textContent = error.message;
    } finally {
      if (request === watchRequest) {
        button.disabled = false;
        button.textContent = isWatchCode(watchCode(),kind) ? '查询并加入' : '搜索';
        for (const choice of choices) choice.disabled = false;
      }
    }
  }

  for (const button of document.querySelectorAll('[data-kind]')) button.addEventListener('click',() => {
    kind = button.dataset.kind;
    for (const tab of document.querySelectorAll('[data-kind]')) tab.setAttribute('aria-pressed',String(tab === button));
    $('codeLabel').textContent = kind==='fund' ? '公募基金的名称或代码' : '股票或场内基金的名称或代码';
    $('code').placeholder = kind==='fund' ? '例如 南方红利低波 或 008163' : '例如 贵州茅台 或 600519';
    $('code').value = '';
    resetWatchSearch();
    draw();
  });
  $('code').addEventListener('input',resetWatchSearch);
  $('addForm').addEventListener('submit',event => {
    event.preventDefault();
    const value = watchCode();
    void queryWatch(value,isWatchCode(value,kind));
  });
  watchSearchResults.addEventListener('click',event => {
    const choice = event.target.closest('[data-watch-code]');
    if (choice) void queryWatch(choice.dataset.watchCode,true);
  });
  $('watchlist').addEventListener('click',event=>{
    const button=event.target.closest('[data-remove]');
    if(!button)return;
    if(!updateWatchList(watch.filter(item=>!(item.kind===button.dataset.type&&item.code===button.dataset.remove)))){
      $('message').textContent='当前浏览器无法保存自选，关闭页面后可能丢失';
    }
  });
  window.addEventListener('storage',event=>{
    if(event.key===key||event.key===null){
      watch=readWatch();
      draw();
      competitionSim?.renderWatch();
    }
    if(event.key===paperKey||event.key===null){
      paperWatch=readWatch(paperKey);
      paperSim?.renderWatch();
    }
  });
  $('indexFuturesViews').addEventListener('click',event=>{
    const button=event.target.closest('[data-index-view]');
    if(!button||button.dataset.indexView===indexView)return;
    indexView=button.dataset.indexView;
    for(const item of $('indexFuturesViews').querySelectorAll('button'))item.setAttribute('aria-pressed',String(item===button));
    paintedMarketUrls.delete($('indexFuturesStatus'));
    $('indexFuturesStatus').textContent='正在获取行情…';
    indexList.innerHTML='<div class="empty">正在获取行情…</div>';
    indexExpand.hidden=true;
    void refresh(true);
  });
  indexExpand.addEventListener('click',()=>{
    const expanded=indexList.classList.toggle('market-list-expanded');
    indexExpand.setAttribute('aria-expanded',String(expanded));
    indexExpand.textContent=expanded?'收起报价':'查看全部';
  });
  let intentTimer;
  document.addEventListener('pointerover',event=>{
    const link=event.target.closest('a[data-board-link],a[data-board-sublink]');
    if(event.pointerType!=='mouse'||!link||link.contains(event.relatedTarget))return;
    clearTimeout(intentTimer);
    const url=panelEndpoints.get(link.dataset.boardLink??link.dataset.boardSublink);
    const connection=navigator.connection;
    if(!url||link.hasAttribute('aria-current')||document.hidden||!navigator.onLine||
      connection?.saveData||/2g/.test(connection?.effectiveType??''))return;
    intentTimer=setTimeout(()=>{
      if(!link.matches(':hover')||intentRequest?.until>Date.now()||
        Date.now()-(lastPublicRead.get(url)??0)<30000)return;
      const task=get(url);
      const entry={url,task,until:Date.now()+8000};
      intentRequest=entry;
      void task.catch(()=>{if(intentRequest===entry)intentRequest=null;});
    },110);
  });
  document.addEventListener('click',event=>{
    const link=event.target.closest('a[data-board-link],a[data-board-sublink]');
    if(!link||event.defaultPrevented||event.button!==0||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||
      !link.getAttribute('href')?.startsWith('#'))return;
    clearTimeout(intentTimer);
    event.preventDefault();
    if(moduleDialog.open)moduleDialog.close();
    if(link.hash!==location.hash)history.pushState(null,'',link.hash);
    showcase({scroll:true});
  });
  window.addEventListener('online',()=>{if(!document.hidden)void refresh(true);});
  window.addEventListener('offline',()=>{
    if(loaders.has(activePanel))setBoardStatus('partial','网络已断开 · 已加载的数据仍可查看');
  });

  $('refresh').addEventListener('click',()=>void refresh(true));
  window.addEventListener('hashchange',()=>{if(location.hash!=='#board-content')showcase({scroll:true});});
  const usagePanel=$('codexUsagePanel');
  const tokenCount=new Intl.NumberFormat('zh-CN');
  const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
  const yuan=new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'});
  const fxNumber=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:4,maximumFractionDigits:4});
  const usageTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const usageDate=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'});
  const usageAccountLabels={chenhongwei:'Codex · 维护者',weishihao:'Codex · 协作者',antigravity:'反重力 · Antigravity'};
  async function refreshCodexUsage(){
    const access=$('codexUsageAccess');
    try{
      const response=await fetch('/api/finance/development-usage',{cache:'no-store',signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw Error('用量读取失败');
      const {usage}=await response.json();
      usagePanel.hidden=false;
      access.hidden=true;
      if(!usage){$('codexUsageStatus').textContent='等待开发设备同步';return true;}
      const {totals}=usage;
      const stale=Date.now()-Date.parse(usage.syncedAt)>1800000;
      const accounts=usage.accounts??[];
      const coverage=accounts.length?'已计入 '+accounts.filter(account=>account.state==='ready').length+'/'+accounts.length+' 个来源 · ':'';
      $('codexUsageStatus').textContent=coverage+(stale?'同步延迟 · ':'')+'最近同步 '+usageTime.format(new Date(usage.syncedAt))+' · 用量截至 '+usageTime.format(new Date(usage.measuredAt));
      const estimate=usage.groups.some(group=>group.estimatedCost!==null)?dollars.format(totals.estimatedCost):'暂无定价';
      const uncachedInput=Math.max(0,totals.input-totals.cached-(totals.cacheWrite||0));
      const hitRate=totals.input?(totals.cached/totals.input*100).toFixed(2)+'%':'—';
      const totalTokens=totals.tokens??(totals.input+totals.output);
      const compactTokens=n=>n>=1e8?(n/1e8).toFixed(2)+' 亿':n>=1e4?(n/1e4).toFixed(1)+' 万':tokenCount.format(n);
      const platforms=usage.platforms??[];
      const platformBreakdown=platforms.map(p=>`${p.label} ${tokenCount.format(p.tokens)}`).join(' + ');
      const codexPlatform=platforms.find(p=>p.platform==='codex');
      const metrics=[
        {
          full:true,
          label:'全平台累计 Token（所有平台合计）',
          value:tokenCount.format(totalTokens)+' Token',
          note:'约 '+compactTokens(totalTokens)+(platformBreakdown?' · '+platformBreakdown:'')+' · 共 '+tokenCount.format(usage.sessionCount)+' 条开发会话'
        },
        {
          label:totals.unpricedTokens?'已定价部分（人民币）':'API 费用估算（人民币）',
          value:totals.estimatedCostCny===null?'—':yuan.format(totals.estimatedCostCny),
          note:usage.fx?'按汇率 '+fxNumber.format(usage.fx.rate)+' 折算':'汇率暂不可用'
        },
        {
          label:totals.unpricedTokens?'已定价部分（美元）':'API 费用估算（美元）',
          value:estimate,
          note:totals.unpricedTokens?'含未定价 '+tokenCount.format(totals.unpricedTokens)+' Token':'全平台合计（Codex + 反重力）'
        },
        {
          label:'美元兑人民币（在岸）',
          value:usage.fx?fxNumber.format(usage.fx.rate):'汇率暂不可用',
          note:usage.fx?'汇率时间 '+usage.fx.time+' · 与「贵金属、原油与汇率」同源':'暂无法折算人民币，稍后自动重试'
        },
        {
          label:'Codex 平台累计',
          value:codexPlatform?tokenCount.format(codexPlatform.tokens)+' Token':'待同步',
          note:codexPlatform?[
            codexPlatform.estimatedCost!==null?dollars.format(codexPlatform.estimatedCost)+(codexPlatform.estimatedCostCny===null?'':' / '+yuan.format(codexPlatform.estimatedCostCny)):'',
            codexPlatform.sessionCount?tokenCount.format(codexPlatform.sessionCount)+' 条会话':''
          ].filter(Boolean).join(' · '):''
        },
        ...accounts.map(({account,state,tokens,sessionCount,syncedAt,estimatedCost,estimatedCostCny})=>{
          const label=usageAccountLabels[account]||account;
          if(state!=='ready')return {label,value:state==='missing'?'待同步':'暂无法读取',note:''};
          const costParts=[];
          if(estimatedCost!==null&&estimatedCost!==undefined){
            costParts.push(dollars.format(estimatedCost)+(estimatedCostCny===null||estimatedCostCny===undefined?'':' / '+yuan.format(estimatedCostCny)));
          }
          if(sessionCount)costParts.push(tokenCount.format(sessionCount)+' 条会话');
          if(syncedAt&&Date.now()-Date.parse(syncedAt)>86400000){
            costParts.push(usageDate.format(new Date(syncedAt))+' 快照');
          }
          return {label,value:tokenCount.format(tokens)+' Token',note:costParts.join(' · ')};
        }),
        {
          label:'全平台缓存命中率',
          value:hitRate,
          note:'输入 '+tokenCount.format(totals.input)+' · 命中 '+tokenCount.format(totals.cached)+' · 输出 '+tokenCount.format(totals.output)
        }
      ];
      if(usage.fx)$('codexUsageStatus').textContent+=' · 汇率 '+usage.fx.time.slice(5);
      $('codexUsageMetrics').innerHTML=metrics.map(({label,value,note,full})=>`<div${full?' style="grid-column:1 / -1"':''}><span>${esc(label)}</span><strong>${esc(value)}</strong>${note?`<small>${esc(note)}</small>`:''}</div>`).join('');
      $('codexUsageRows').innerHTML=usage.groups.map(group=>{
        const tier=group.flatContext?'统一上下文（≤1M）':({short:'标准上下文',long:'长上下文',unknown:'计价档位未知'}[group.tier]||group.tier);
        const rates=group.rates?`$${group.rates.input} / $${group.rates.cached} / $${group.rates.output}`:'—';
        const rowUncached=Math.max(0,group.input-group.cached-(group.cacheWrite||0));
        const rowTotal=group.input+group.output;
        const usdText=group.estimatedCost===null?'—':dollars.format(group.estimatedCost);
        const cnyText=group.estimatedCost!==null&&usage.fx?` <small class="subtle">(${yuan.format(group.estimatedCost*usage.fx.rate)})</small>`:'';
        return `<tr><td>${esc(group.model)} · ${esc(tier)}</td><td>${tokenCount.format(rowUncached)}</td><td>${tokenCount.format(group.cached)}</td><td>${tokenCount.format(group.output)}</td><td>${tokenCount.format(rowTotal)}</td><td>${rates}</td><td>${usdText}${cnyText}</td></tr>`;
      }).join('');
      const foot=$('codexUsageFoot');
      if(foot){
        const totalCnyText=totals.estimatedCostCny!==null?` <small class="subtle">(${yuan.format(totals.estimatedCostCny)})</small>`:'';
        foot.innerHTML=`<tr><td><strong>全平台累计合计</strong></td><td><strong>${tokenCount.format(uncachedInput)}</strong></td><td><strong>${tokenCount.format(totals.cached)}</strong></td><td><strong>${tokenCount.format(totals.output)}</strong></td><td><strong>${tokenCount.format(totalTokens)}</strong></td><td>—</td><td><strong>${esc(estimate)}</strong>${totalCnyText}</td></tr>`;
      }
      $('codexUsageTable').hidden=false;
      return true;
    }catch(_){
      if(usagePanel.hidden)access.textContent='暂时无法读取用量，可点击刷新本栏重试';
      else $('codexUsageStatus').textContent='刷新暂时失败，保留上次用量';
      return false;
    }
  }
  if(usagePanel)setInterval(()=>{if(activePanel==='usage'&&!document.hidden)void refresh();},15000);

  const aiResetPanel=$('aiResetPanel');
  const aiResetTimeFmt=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const aiResetDateFmt=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const aiResetClockBj=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const aiResetClockPt=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'short'});
  const aiResetDateTimeLocal=ms=>{
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(ms)).map(p=>[p.type,p.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  };
  let aiResetData=null;
  let aiResetServerOffset=0;
  let aiResetEditingKey=null;
  let aiResetArchiveFormProvider=null;
  let aiResetSignalFilter='all';
  let aiResetBusy=false;

  function formatCountdownMs(ms){
    if(ms===null||!Number.isFinite(ms))return '未设置';
    if(ms<=0)return '已到点重置';
    const totalSec=Math.ceil(ms/1000);
    const days=Math.floor(totalSec/86400);
    const hours=Math.floor((totalSec%86400)/3600);
    const mins=Math.floor((totalSec%3600)/60);
    const secs=totalSec%60;
    const pad=n=>String(n).padStart(2,'0');
    const hms=`${pad(hours)}:${pad(mins)}:${pad(secs)}`;
    return days>0?`${days} 天 ${hms}`:hms;
  }

  function formatRelativeAgo(ms,nowMs){
    const diff=Math.max(0,nowMs-ms);
    const mins=Math.floor(diff/60000);
    if(mins<1)return '刚刚';
    if(mins<60)return `${mins} 分钟前`;
    const hours=Math.floor(mins/60);
    if(hours<24)return `${hours} 小时前`;
    const days=Math.floor(hours/24);
    const remH=hours%24;
    return remH>0?`${days} 天 ${remH} 小时前`:`${days} 天前`;
  }

  function aiResetStateLabel(status,phase){
    if(phase==='ready')return {cls:'is-ready',text:'已到点重置'};
    if(status==='limited')return {cls:'is-limited',text:'限额冷却中'};
    if(status==='warning')return {cls:'is-warning',text:'接近上限'};
    if(phase==='counting')return {cls:'is-counting',text:'计时监控中'};
    return {cls:'is-ok',text:'正常可用'};
  }

  function aiResetRadarBadge(radarState,radarLabel){
    if(radarState==='alert')return `<span class="ai-reset-pill is-alert">${esc(radarLabel||'发现全局重置信号')}</span>`;
    if(radarState==='watch')return `<span class="ai-reset-pill is-warning">${esc(radarLabel||'近期有配额动态')}</span>`;
    return `<span class="ai-reset-pill is-counting">${esc(radarLabel||'暂未检测到新全局重置')}</span>`;
  }

  function aiResetSignalPill(level,label){
    const cls=level==='reset'?'is-alert':level==='quota'?'is-warning':'is-muted';
    return `<span class="ai-reset-pill ${cls}">${esc(label||'官方动态')}</span>`;
  }

  function aiResetOfficialTag(official){
    const s=official?.state||'unknown';
    const cls=s==='operational'?'is-ok':s==='degraded'?'is-warning':s==='outage'?'is-limited':'is-muted';
    return `<span class="ai-reset-pill ${cls}">${esc(official?.label||'未检测')}</span>`;
  }

  function safeExternalHref(url){
    return typeof url==='string'&&/^https?:\/\//i.test(url)?url:'';
  }

  function aiResetNow(){return Date.now()+aiResetServerOffset;}

  function renderAiResetSignalsList(data,nowMs){
    const allSignals=data.radar?.signals||[];
    const providerNames=Object.fromEntries((data.providers||[]).map(p=>[p.id,p.name]));
    const filtered=allSignals.filter(item=>{
      if(aiResetSignalFilter==='important')return item.level==='reset'||item.level==='quota';
      if(aiResetSignalFilter==='google'||aiResetSignalFilter==='openai'||aiResetSignalFilter==='claude')return item.providerId===aiResetSignalFilter;
      return true;
    });
    const filterWrap=$('aiResetSignalFilters');
    if(filterWrap){
      for(const btn of filterWrap.querySelectorAll('[data-ai-signal-filter]')){
        btn.setAttribute('aria-pressed',btn.dataset.aiSignalFilter===aiResetSignalFilter?'true':'false');
      }
    }
    $('aiResetSignals').innerHTML=filtered.length
      ?`<ul class="ai-reset-signal-list">${filtered.slice(0,14).map(item=>{
          const href=safeExternalHref(item.url);
          const pName=providerNames[item.providerId]||item.providerId;
          const titleHtml=href
            ?`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" class="ai-reset-signal-link">${esc(item.title)} ↗</a>`
            :`<span class="ai-reset-signal-title">${esc(item.title)}</span>`;
          return `<li class="ai-reset-signal-item ${item.level==='reset'?'is-alert':item.level==='quota'?'is-watch':''}">
            <div class="ai-reset-signal-top">
              <div class="ai-reset-signal-tags">
                <span class="ai-reset-provider-tag is-${esc(item.providerId)}">${esc(pName)}</span>
                ${aiResetSignalPill(item.level,item.levelLabel)}
                <span class="subtle">${esc(item.sourceLabel||'官方源')}</span>
              </div>
              <time class="subtle">${esc(aiResetTimeFmt.format(new Date(item.publishedAt)))} · ${esc(formatRelativeAgo(item.publishedAt,nowMs))}</time>
            </div>
            <div class="ai-reset-signal-body">${titleHtml}</div>
            ${item.summary?`<p class="ai-reset-signal-desc subtle">${esc(item.summary)}</p>`:''}
          </li>`;
        }).join('')}</ul>`
      :'<p class="subtle">当前筛选条件下暂无信号记录。</p>';
  }

  function renderAiReset(data){
    aiResetData=data;
    const nowMs=aiResetNow();
    const providers=data.providers||[];
    const radar=data.radar||{};
    const ptDaily=data.globalSchedules?.pacificDaily||null;
    const utcDaily=data.globalSchedules?.utcDaily||null;
    const degradedProviders=providers.filter(p=>p.officialStatus?.state==='degraded'||p.officialStatus?.state==='outage');
    const reset72=radar.recent72hResetCount||0;
    const quota72=radar.recent72hQuotaCount||0;

    $('aiResetSummary').innerHTML=`
      <div class="ai-reset-stat ${reset72>0?'is-alert':''}">
        <span>近 72 小时全局重置雷达</span>
        <strong>${reset72>0?`发现 ${reset72} 条重置信号`:quota72>0?`${quota72} 条配额/发版动态`:'暂未发现新全局重置'}</strong>
        <small>已联通 ${Number(radar.sourcesOnline||0)}/${Number(radar.sourcesTotal||11)} 个官方与社区监控源</small>
      </div>
      <div class="ai-reset-stat">
        <span>Google 全球每日重置（00:00 PT）</span>
        <strong class="ai-reset-countdown-inline" data-reset-at="${ptDaily?ptDaily.resetAt:''}">${ptDaily?esc(formatCountdownMs(ptDaily.resetAt-nowMs)):'计算中'}</strong>
        <small>${ptDaily?`下次：北京时间 ${esc(ptDaily.beijingLabel)}（${esc(ptDaily.tzName)}）`:'America/Los_Angeles'}</small>
      </div>
      <div class="ai-reset-stat">
        <span>三家官方状态与 UTC 日切</span>
        <strong>${degradedProviders.length?`${degradedProviders.map(p=>p.name).join(' / ')} 有事件`:'三家官方服务均正常'}</strong>
        <small>距离 UTC 00:00 日切还有 <span data-reset-at="${utcDaily?utcDaily.resetAt:''}">${utcDaily?esc(formatCountdownMs(utcDaily.resetAt-nowMs)):'--'}</span></small>
      </div>
      <div class="ai-reset-stat">
        <span>双时区官方发布基准时钟</span>
        <strong id="aiResetClockBj">${esc(aiResetClockBj.format(new Date(nowMs)))}</strong>
        <small>美西 <span id="aiResetClockPt">${esc(aiResetClockPt.format(new Date(nowMs)))}</span>（官方高频重置时区）</small>
      </div>
    `;

    $('aiResetProviders').innerHTML=providers.map(provider=>{
      const sched=provider.globalSchedule||{};
      const lastReset=provider.lastConfirmedReset||null;
      const isArchiving=aiResetArchiveFormProvider===provider.id;
      const mechsHtml=(provider.officialMechanisms||[]).map(m=>`
        <div class="ai-reset-mech">
          <div class="ai-reset-mech-head">
            <strong>${esc(m.title)}</strong>
            <span class="ai-reset-mech-tag">${esc(m.tag)}</span>
          </div>
          <p class="subtle">${esc(m.detail)}</p>
        </div>
      `).join('');

      const linksHtml=(provider.officialLinks||[]).map(l=>{
        const href=safeExternalHref(l.url);
        return href?`<a class="ai-reset-ext-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`:'';
      }).join('');

      const signalsHtml=(provider.recentSignals||[]).length
        ?`<ul class="ai-reset-mini-feed">${provider.recentSignals.slice(0,4).map(sig=>{
            const href=safeExternalHref(sig.url);
            const titleEl=href
              ?`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" class="ai-reset-signal-link">${esc(sig.title)} ↗</a>`
              :`<span>${esc(sig.title)}</span>`;
            return `<li class="${sig.level==='reset'?'is-alert':''}">
              <div class="ai-reset-mini-meta">
                ${aiResetSignalPill(sig.level,sig.levelLabel)}
                <time class="subtle">${esc(aiResetTimeFmt.format(new Date(sig.publishedAt)).slice(0,11))} · ${esc(formatRelativeAgo(sig.publishedAt,nowMs))}</time>
              </div>
              <div class="ai-reset-mini-title">${titleEl}</div>
            </li>`;
          }).join('')}</ul>`
        :'<p class="subtle ai-reset-empty-tip">暂未抓取到该平台近期动态，可点击上方「立即扫描官方源」。</p>';

      const archiveFormHtml=isArchiving?`
        <form class="ai-reset-form" data-ai-global-archive-form="${esc(provider.id)}">
          <label>重置类型
            <select name="resetType">
              ${(provider.resetTypes||['官方全局重置']).map(t=>`<option value="${esc(t)}">${esc(t)}</option>`).join('')}
            </select>
          </label>
          <div class="ai-reset-form-row">
            <label>发生时间（北京时间）
              <input type="datetime-local" name="occurredLocal" value="${esc(aiResetDateTimeLocal(nowMs))}">
            </label>
            <label>备注说明（可选）
              <input type="text" name="note" maxlength="140" placeholder="如 GPT-6.3 上线全员清零 / Usage 出现免费重置">
            </label>
          </div>
          <div class="ai-reset-form-actions">
            <button type="submit" class="board-refresh ai-reset-btn-primary">保存官方重置档案</button>
            <button type="button" class="board-refresh" data-ai-archive-cancel>取消</button>
          </div>
        </form>
      `:'';

      return `
        <article class="daily-panel ai-reset-card is-${esc(provider.id)} ${provider.radarState==='alert'?'has-alert':''}">
          <header class="ai-reset-card-head">
            <div class="ai-reset-brand">
              <span class="ai-reset-monogram is-${esc(provider.id)}" aria-hidden="true">${esc(provider.badge)}</span>
              <div>
                <h3>${esc(provider.name)}</h3>
                <p class="subtle">${esc(provider.subtitle)}</p>
              </div>
            </div>
            <div class="ai-reset-card-pills">
              ${aiResetRadarBadge(provider.radarState,provider.radarLabel)}
              ${aiResetOfficialTag(provider.officialStatus)}
            </div>
          </header>

          <div class="ai-reset-global-box">
            <div class="ai-reset-window-head">
              <strong>${esc(sched.label||'全球固定重置基准')}</strong>
              <span class="ai-reset-cycle">${esc(sched.tzName||'UTC')} 基准</span>
            </div>
            <div class="ai-reset-countdown-row">
              <span class="ai-reset-countdown" data-reset-at="${sched.resetAt||''}">${esc(formatCountdownMs((sched.resetAt||nowMs)-nowMs))}</span>
              <span class="ai-reset-time subtle">北京时间 ${esc(sched.beijingLabel||'--')}</span>
            </div>
            <div class="ai-reset-last-confirmed">
              <span class="subtle">${lastReset
                ?`上次归档官方重置：${esc(aiResetDateFmt.format(new Date(lastReset.occurredAt)))}（${esc(formatRelativeAgo(lastReset.occurredAt,nowMs))}）· ${esc(lastReset.resetType)}`
                :'上次归档官方重置：暂未登记历史记录'}</span>
              <button type="button" class="board-refresh ai-reset-mini-btn" data-ai-archive-open="${esc(provider.id)}">${isArchiving?'收起登记':'+ 登记官方全局重置'}</button>
            </div>
            ${archiveFormHtml}
          </div>

          <div class="ai-reset-mechs">
            ${mechsHtml}
          </div>

          <div class="ai-reset-guide">
            <strong>核验与领取路径：</strong><span>${esc(provider.claimGuide||'')}</span>
            <div class="ai-reset-links">${linksHtml}</div>
          </div>

          <div class="ai-reset-card-feed">
            <div class="ai-reset-feed-head">
              <strong>最新官方动态与重置线索</strong>
              <span class="subtle">自动聚合</span>
            </div>
            ${signalsHtml}
          </div>
        </article>
      `;
    }).join('');

    renderAiResetSignalsList(data,nowMs);

    const archives=data.globalResets||[];
    const archiveCountEl=$('aiResetArchiveCount');
    if(archiveCountEl)archiveCountEl.textContent=archives.length?`已归档 ${archives.length} 次官方全局重置`:'记录历次官方放水与重置间隔';
    $('aiResetGlobalArchive').innerHTML=archives.length
      ?`<ul class="ai-reset-list">${archives.slice(0,20).map((item,idx)=>{
          // Compute days since previous archived reset of the SAME provider
          const prevSame=archives.slice(idx+1).find(prev=>prev.providerId===item.providerId);
          const gapDays=prevSame?Math.max(0,Math.round(((item.occurredAt-prevSame.occurredAt)/86400000)*10)/10):null;
          return `<li>
            <div>
              <strong><span class="ai-reset-provider-tag is-${esc(item.providerId)}">${esc(item.providerName)}</span> ${esc(item.resetType)}</strong>
              <small class="subtle">发生于 ${esc(aiResetDateFmt.format(new Date(item.occurredAt)))}（${esc(formatRelativeAgo(item.occurredAt,nowMs))}）${gapDays!==null?` · 距上次同平台重置间隔 ${gapDays} 天`:''}${item.note?` · ${esc(item.note)}`:''}</small>
            </div>
            <button type="button" class="board-refresh ai-reset-mini-btn" data-ai-archive-delete="${esc(item.id)}" aria-label="删除该条重置记录">删除</button>
          </li>`;
        }).join('')}</ul>`
      :'<p class="subtle">暂未登记历史官方全局重置。当遇到 Antigravity 全员强制刷新、Codex 服务端额度清零或 Claude 推送 Reset for free 时，可点击上方对应平台卡片「+ 登记官方全局重置」留存档案，系统将自动统计相邻两次官方全局重置的间隔天数。</p>';

    // Render optional personal 5h/7d cooldown windows inside collapsible disclosure
    const personalEl=$('aiResetPersonalWindows');
    if(personalEl){
      personalEl.innerHTML=providers.map(provider=>{
        const windowsHtml=(provider.windows||[]).map(win=>{
          const key=`${provider.id}:${win.id}`;
          const liveRemaining=win.resetAt!==null?Math.max(0,win.resetAt-nowMs):null;
          const livePhase=win.resetAt!==null?(liveRemaining>0?'counting':'ready'):'idle';
          const badge=aiResetStateLabel(win.status,livePhase);
          const isEditing=aiResetEditingKey===key;
          const startLabel=win.kind==='auto-daily-pt'?'标为今日已满':(win.durationMs>=86400000?'开始 7d 计时':'开始 5h 计时');
          const editFormHtml=isEditing?`
            <form class="ai-reset-form" data-ai-reset-form="${esc(key)}">
              ${win.kind!=='auto-daily-pt'?`
              <div class="ai-reset-form-row">
                <label>剩余小时<input type="number" name="remHours" min="0" max="744" step="1" placeholder="如 3"></label>
                <label>剩余分钟<input type="number" name="remMins" min="0" max="59" step="1" placeholder="如 20"></label>
              </div>
              <label>或指定精确重置时间（北京时间）
                <input type="datetime-local" name="resetLocal" value="${win.resetAt?esc(aiResetDateTimeLocal(win.resetAt)):''}">
              </label>`:''}
              <div class="ai-reset-form-row">
                <label>状态
                  <select name="status">
                    <option value="ok"${win.status==='ok'?' selected':''}>正常可用</option>
                    <option value="warning"${win.status==='warning'?' selected':''}>接近上限</option>
                    <option value="limited"${win.status==='limited'?' selected':''}>已限额冷却</option>
                  </select>
                </label>
                <label>账号/备注<input type="text" name="note" maxlength="120" value="${esc(win.note||'')}" placeholder="例如：开发账号"></label>
              </div>
              <div class="ai-reset-form-actions">
                <button type="submit" class="board-refresh ai-reset-btn-primary">保存校准</button>
                <button type="button" class="board-refresh" data-ai-reset-cancel>取消</button>
                ${win.kind!=='auto-daily-pt'?`<button type="button" class="board-refresh" data-ai-reset-action="clear-window" data-provider="${esc(provider.id)}" data-window="${esc(win.id)}">清空</button>`:''}
              </div>
            </form>`:'';
          return `
            <div class="ai-reset-window ${livePhase==='ready'?'is-ready':win.status==='limited'&&livePhase==='counting'?'is-limited':''}">
              <div class="ai-reset-window-head">
                <strong>${esc(provider.name)} · ${esc(win.label)}</strong>
                <span class="ai-reset-pill ${badge.cls}">${esc(badge.text)}</span>
              </div>
              <div class="ai-reset-countdown-row">
                <span class="ai-reset-countdown" data-reset-at="${win.resetAt!==null?win.resetAt:''}">${esc(formatCountdownMs(liveRemaining))}</span>
                <span class="ai-reset-time subtle">${win.resetAt!==null?esc(aiResetTimeFmt.format(new Date(win.resetAt))):'未开启'}</span>
              </div>
              ${win.note?`<p class="ai-reset-meta subtle">${esc(win.note)}</p>`:''}
              <div class="ai-reset-actions">
                <button type="button" class="board-refresh" data-ai-reset-action="start-window" data-provider="${esc(provider.id)}" data-window="${esc(win.id)}" data-status="limited">${esc(startLabel)}</button>
                <button type="button" class="board-refresh" data-ai-reset-edit="${esc(key)}">${isEditing?'收起':'校准'}</button>
                <button type="button" class="board-refresh" data-ai-reset-action="mark-reset" data-provider="${esc(provider.id)}" data-window="${esc(win.id)}">已重置</button>
              </div>
              ${editFormHtml}
            </div>`;
        }).join('');
        return `<div class="ai-reset-personal-col">${windowsHtml}</div>`;
      }).join('');
    }

    const activeUpcoming=(data.timeline||[]).filter(item=>item.resetAt>nowMs).sort((a,b)=>a.resetAt-b.resetAt);
    const timelineEl=$('aiResetTimeline');
    if(timelineEl){
      timelineEl.innerHTML=activeUpcoming.length
        ?`<ul class="ai-reset-list">${activeUpcoming.map(item=>`
            <li>
              <div>
                <strong>${esc(item.providerName)} · ${esc(item.windowLabel)}</strong>
                <small class="subtle">预计北京时间 ${esc(aiResetTimeFmt.format(new Date(item.resetAt)))}</small>
              </div>
              <span class="ai-reset-timeline-cd" data-reset-at="${item.resetAt}">${esc(formatCountdownMs(item.resetAt-nowMs))}</span>
            </li>`).join('')}</ul>`
        :'';
    }

    const scannedTs=radar.scannedAt||nowMs;
    $('aiResetStatus').textContent=`官方源扫描于 ${aiResetTimeFmt.format(new Date(scannedTs))}`;
    const rescanBtn=$('aiResetRescanBtn');
    if(rescanBtn)rescanBtn.disabled=false;
    aiResetPanel.hidden=false;
    $('aiResetAccess').hidden=true;
    if(window.AstraTiboJournal&&!renderAiReset._fromTibo){
      window.AstraTiboJournal.renderSnapshot(data);
    }
  }
  window.addEventListener('astra:tibo-snapshot',event=>{
    if(!event.detail||!aiResetPanel)return;
    renderAiReset._fromTibo=true;
    try{renderAiReset(event.detail);}finally{renderAiReset._fromTibo=false;}
  });

  function tickAiResetClocks(){
    if(!aiResetData||activePanel!=='ai-reset'||document.hidden)return;
    const nowMs=aiResetNow();
    const bj=$('aiResetClockBj');
    if(bj)bj.textContent=aiResetClockBj.format(new Date(nowMs));
    const pt=$('aiResetClockPt');
    if(pt)pt.textContent=aiResetClockPt.format(new Date(nowMs));
    let anyExpired=false;
    for(const el of aiResetPanel.querySelectorAll('[data-reset-at]')){
      const target=Number(el.dataset.resetAt);
      if(!Number.isFinite(target)||!target)continue;
      const rem=target-nowMs;
      el.textContent=formatCountdownMs(rem);
      if(rem<=0&&(el.classList.contains('ai-reset-countdown')||el.classList.contains('ai-reset-countdown-inline')))anyExpired=true;
    }
    if(anyExpired&&!aiResetBusy)void refreshAiReset();
  }

  async function postAiReset(payload,statusHint='正在保存…'){
    if(aiResetBusy)return;
    aiResetBusy=true;
    $('aiResetStatus').textContent=statusHint;
    const rescanBtn=$('aiResetRescanBtn');
    if(rescanBtn&&payload?.action==='refresh-scan')rescanBtn.disabled=true;
    try{
      const response=await fetch('/api/finance/ai-reset',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(payload),
        signal:AbortSignal.timeout(12000),
      });
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw Error(data.error||'操作失败');
      aiResetServerOffset=Number.isFinite(data.now)?data.now-Date.now():0;
      aiResetEditingKey=null;
      aiResetArchiveFormProvider=null;
      renderAiReset(data);
    }catch(error){
      $('aiResetStatus').textContent=error.message||'操作失败，请重试';
      if(rescanBtn)rescanBtn.disabled=false;
    }finally{
      aiResetBusy=false;
    }
  }

  async function refreshAiReset(){
    const access=$('aiResetAccess');
    try{
      const response=await fetch('/api/finance/ai-reset',{cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error('重置监控数据读取失败');
      const data=await response.json();
      aiResetServerOffset=Number.isFinite(data.now)?data.now-Date.now():0;
      renderAiReset(data);
      return true;
    }catch(_){
      if(aiResetPanel.hidden)access.textContent='暂时无法读取 AI 官方全局重置监控，可点击刷新本栏重试';
      else $('aiResetStatus').textContent='刷新暂时失败，保留上次雷达状态';
      return false;
    }
  }

  if(aiResetPanel){
    aiResetPanel.addEventListener('click',event=>{
      if(event.target.closest('[data-ai-reset-rescan]')){
        void postAiReset({action:'refresh-scan'},'正在实时扫描三家官方源…');
        return;
      }
      const filterBtn=event.target.closest('[data-ai-signal-filter]');
      if(filterBtn){
        aiResetSignalFilter=filterBtn.dataset.aiSignalFilter||'all';
        if(aiResetData)renderAiResetSignalsList(aiResetData,aiResetNow());
        return;
      }
      const archiveOpenBtn=event.target.closest('[data-ai-archive-open]');
      if(archiveOpenBtn){
        const pid=archiveOpenBtn.dataset.aiArchiveOpen;
        aiResetArchiveFormProvider=aiResetArchiveFormProvider===pid?null:pid;
        if(aiResetData)renderAiReset(aiResetData);
        return;
      }
      if(event.target.closest('[data-ai-archive-cancel]')){
        aiResetArchiveFormProvider=null;
        if(aiResetData)renderAiReset(aiResetData);
        return;
      }
      const archiveDelBtn=event.target.closest('[data-ai-archive-delete]');
      if(archiveDelBtn){
        void postAiReset({action:'delete-global-reset',id:archiveDelBtn.dataset.aiArchiveDelete},'正在移除记录…');
        return;
      }
      const editBtn=event.target.closest('[data-ai-reset-edit]');
      if(editBtn){
        const key=editBtn.dataset.aiResetEdit;
        aiResetEditingKey=aiResetEditingKey===key?null:key;
        if(aiResetData)renderAiReset(aiResetData);
        return;
      }
      if(event.target.closest('[data-ai-reset-cancel]')){
        aiResetEditingKey=null;
        if(aiResetData)renderAiReset(aiResetData);
        return;
      }
      const actionBtn=event.target.closest('[data-ai-reset-action]');
      if(actionBtn){
        void postAiReset({
          action:actionBtn.dataset.aiResetAction,
          providerId:actionBtn.dataset.provider,
          windowId:actionBtn.dataset.window,
          ...(actionBtn.dataset.status?{status:actionBtn.dataset.status}:{}),
        });
      }
    });
    aiResetPanel.addEventListener('submit',event=>{
      const archiveForm=event.target.closest('[data-ai-global-archive-form]');
      if(archiveForm){
        event.preventDefault();
        const providerId=archiveForm.dataset.aiGlobalArchiveForm;
        const payload={
          action:'record-global-reset',
          providerId,
          resetType:archiveForm.elements.resetType?.value||'',
          note:archiveForm.elements.note?.value||'',
        };
        if(archiveForm.elements.occurredLocal?.value){
          payload.occurredAt=archiveForm.elements.occurredLocal.value+':00+08:00';
        }
        void postAiReset(payload,'正在归档官方全局重置…');
        return;
      }
      const form=event.target.closest('[data-ai-reset-form]');
      if(!form)return;
      event.preventDefault();
      const [providerId,windowId]=form.dataset.aiResetForm.split(':');
      const payload={
        action:'update-window',
        providerId,
        windowId,
        status:form.elements.status?.value||'ok',
        note:form.elements.note?.value??'',
      };
      const hRaw=form.elements.remHours?.value?.trim();
      const mRaw=form.elements.remMins?.value?.trim();
      if(hRaw||mRaw){
        payload.remainingMinutes=(Number(hRaw||0)*60)+Number(mRaw||0);
      }else if(form.elements.resetLocal?.value){
        payload.resetAt=form.elements.resetLocal.value+':00+08:00';
      }
      void postAiReset(payload);
    });
    setInterval(tickAiResetClocks,1000);
    setInterval(()=>{if(activePanel==='ai-reset'&&!document.hidden&&!aiResetEditingKey&&!aiResetArchiveFormProvider)void refreshAiReset();},60000);
  }
  showcase();
  setInterval(()=>{if(usValuationVisible()&&usValuationSession!=='closed'&&usValuations.length)void loadUsValuationQuote();},15000);
  setInterval(()=>{if(activePanel==='aiko'&&!document.hidden)void queryLoader(loadAikoQuote,true);},30000);
  setInterval(()=>{if(activePanel==='sports'&&!document.hidden)void queryLoader(loadSportsOverview,true);},15000);
  setInterval(()=>{if(!document.hidden)void refresh()},60000);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)return;
    if(usValuationVisible()&&usValuations.length)void loadUsValuationQuote();
    void refresh();
  });
})();
