'use strict';
const FundChart=(()=>{
 const DAY=86400000,colors=['#1d8065','#c77c39'];
 const stamp=date=>Date.parse(date+'T00:00:00Z');
 function prepare(funds,{range='3m',comparison='period100',navType='cumulative',commonDates=false}={}) {
  if(!Array.isArray(funds)||funds.length!==2)throw new Error('需要两只基金的数据');
  if(!['period100','history'].includes(comparison)||!['cumulative','unit'].includes(navType))throw new Error('不支持的对比选项');
  const field=navType==='unit'?'nav':'cumulativeNav',label=navType==='unit'?'单位净值':'累计净值';
  let lists=funds.map(f=>(f.history||[]).filter(p=>/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&Number.isFinite(stamp(p.date))&&Number.isFinite(p[field])&&p[field]>0).sort((a,b)=>a.date.localeCompare(b.date)));
  if(lists.some(a=>!a.length))throw new Error('暂时缺少历史'+label);
  if(commonDates){
   const alternate=new Set(lists[1].map(point=>point.date));
   const shared=new Set(lists[0].filter(point=>alternate.has(point.date)).map(point=>point.date));
   if(!shared.size)throw new Error('两只基金暂无共同净值日');
   lists=lists.map(list=>list.filter(point=>shared.has(point.date)));
  }
  const end=Math.max(...lists.map(a=>stamp(a.at(-1).date)));let cutoff=-Infinity;
  if(comparison==='period100'&&range!=='all'){
   const d=new Date(end),months=({'1m':1,'3m':3,'6m':6,'1y':12,'2y':24,'3y':36,'5y':60})[range]||3;
   const day=d.getUTCDate();
   d.setUTCDate(1);
   d.setUTCMonth(d.getUTCMonth()-months);
   const lastDay=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
   d.setUTCDate(Math.min(day,lastDay));
   cutoff=d.getTime();
  }
  let filtered=lists.map(a=>a.filter(p=>stamp(p.date)>=cutoff));let baseDate=null;
  if(comparison==='period100'){
   const other=new Set(filtered[1].map(p=>p.date));baseDate=filtered[0].find(p=>other.has(p.date))?.date;
   if(!baseDate)throw new Error('当前范围没有共同净值日，请选择更长时间');
   filtered=filtered.map(a=>a.filter(p=>p.date>=baseDate));
  }
  if(filtered.some(a=>!a.length))throw new Error('当前时间范围暂无净值，请选择更长时间');
  const series=funds.map((f,i)=>({code:f.code,name:f.name,color:colors[i],points:filtered[i].map(p=>({...p,t:stamp(p.date),rawValue:p[field],value:comparison==='period100'?p[field]/filtered[i][0][field]*100:p[field]}))}));
  const values=series.flatMap(s=>s.points.map(p=>p.value)),low=Math.min(...values),high=Math.max(...values),pad=Math.max((high-low)*.12,Math.abs(high)*.008,.001);
  const start=Math.min(...series.map(s=>s.points[0].t));
  return {series,start,end:Math.max(end,start+DAY),low:low-pad,high:high+pad,comparison,navType,label,baseDate,
   title:funds.map(fund=>fund.name).join('与')+'的'+label+'走势'};
 }
 function svg(model,width=1000,height=350,{prefix='',formatX,formatY,referenceValue,referenceLevels=[],yTicks,showPoints=false,smooth=false}={}){
  const background=model.background;
  const w=Math.max(320,Math.round(width)),h=height,L=58,R=background?56:18,T=20,B=38,pw=w-L-R,ph=h-T-B;
  const x=t=>L+(t-model.start)/(model.end-model.start)*pw,y=value=>T+(model.high-value)/(model.high-model.low)*ph;
  const coords=model.series.map(s=>({...s,points:s.points.map(p=>({...p,x:x(p.t),y:Number.isFinite(p.value)?y(p.value):null}))}));
  const title=model.title||`南方红利低波联接A与长信标普100人民币份额的${model.label}走势图`;
  const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let out=`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${escape(title)}"><title>${escape(title)}</title>`;
  if(background){
   const values=background.points.map(p=>p.value);
   const min=Math.min(...values),max=Math.max(...values),pad=Math.max((max-min)*.1,1);
   const lower=Math.max(0,min-pad),upper=max+pad;
   const yBackground=value=>T+(upper-value)/(upper-lower)*ph;
   const line=background.points.map(p=>`${x(p.t).toFixed(2)},${yBackground(p.value).toFixed(2)}`).join(' ');
   const first=x(background.points[0].t),last=x(background.points.at(-1).t);
   const color=escape(background.color);
   out+='<g data-chart-background>';
   if(background.fill!==false)out+=`<polygon points="${first},${h-B} ${line} ${last},${h-B}" fill="${color}" fill-opacity=".12"/>`;
   out+=`<polyline points="${line}" fill="none" stroke="${color}" stroke-width="1.35" stroke-linejoin="round"/></g>`;
   if(background.markLast)out+=`<circle cx="${last}" cy="${yBackground(background.points.at(-1).value)}" r="3" fill="${color}"/>`;
   out+=`<g data-chart-right-axis fill="${escape(background.axisColor??background.color)}" font-size="11">`;
   for(let i=0;i<5;i++){
    const value=lower+(upper-lower)*i/4;
    const label=value.toLocaleString('zh-CN',{maximumFractionDigits:0});
    out+=`<text x="${w-R+8}" y="${yBackground(value)+4}">${label}</text>`;
   }
   out+='</g>';
  }
  const tickValues=yTicks||Array.from({length:5},(_,i)=>model.low+(model.high-model.low)*i/4);
  for(const value of tickValues){const yy=y(value),label=formatY?formatY(value):value.toFixed(model.comparison==='period100'?1:3);out+=`<line x1="${L}" y1="${yy}" x2="${w-R}" y2="${yy}" stroke="#e9efea" stroke-dasharray="4 5"/><text x="${L-10}" y="${yy+4}" text-anchor="end" fill="#6b7c74" font-size="11">${escape(label)}</text>`;}
  const n=w<600?3:5;for(let i=0;i<n;i++){const t=model.start+(model.end-model.start)*i/(n-1);const label=formatX?formatX(t):new Date(t).toISOString().slice(model.end-model.start>360*DAY?0:5,10);out+=`<text x="${x(t)}" y="${h-10}" text-anchor="${i===0?'start':i===n-1?'end':'middle'}" fill="#6b7c74" font-size="11">${escape(label)}</text>`;}
  if(Number.isFinite(referenceValue)&&referenceValue>=model.low&&referenceValue<=model.high){
   const yy=y(referenceValue);
   out+=`<line x1="${L}" y1="${yy}" x2="${w-R}" y2="${yy}" stroke="#a6bab1" stroke-width="1.25"/>`;
  }
  const referenceLabels=[];
  for(const {value,color,label} of referenceLevels){
   if(!Number.isFinite(value)||value<model.low||value>model.high)continue;
   const yy=y(value);
   out+=`<line data-chart-reference x1="${L}" y1="${yy}" x2="${w-R}" y2="${yy}" stroke="${escape(color)}" stroke-dasharray="5 4" stroke-width="1.35"/>`;
   if(label)referenceLabels.push(`<text x="${w-R-5}" y="${yy<T+18?yy+16:yy-7}" text-anchor="end" fill="${escape(color)}" font-size="11" font-weight="600" stroke="white" stroke-width="3" stroke-linejoin="round" paint-order="stroke" pointer-events="none">${escape(label)}</text>`);
  }
  for(const s of coords){
   const simulatedColor=s.simulatedColor||(s.code==='portfolio'?'#8296cc':'#9468b7');
   const groups=[];let group=[];
   for(const p of s.points){
    if(p.y===null||p.breakBefore){
     if(group.length)groups.push(group);
     group=[];
    }
    if(p.y===null)continue;
    if(group.length&&Boolean(group.at(-1).source==='index')!==Boolean(p.source==='index')){
     if(group.at(-1).source==='index')group.push(p);
     groups.push(group);group=[];
    }
    group.push(p);
   }
   if(group.length)groups.push(group);
   for(const g of groups){
    const color=g[0].source==='index'?simulatedColor:s.color;
    const stroke=`fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"`;
    if(!smooth){
     const points=g.map(p=>`${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
     out+=`<polyline points="${points}" ${stroke}/>`;
     continue;
    }
    const [first]=g;
    if(g.length===1){
     if(!showPoints)out+=`<circle cx="${first.x}" cy="${first.y}" r="2.5" fill="${color}"/>`;
     continue;
    }
    // Keep both control points between the measured values to avoid overshoot.
    const path=g.slice(1).map((point,i)=>{
     const previous=g[i],mid=((previous.x+point.x)/2).toFixed(2);
     return `C${mid},${previous.y.toFixed(2)} ${mid},${point.y.toFixed(2)} ${point.x.toFixed(2)},${point.y.toFixed(2)}`;
    }).join('');
    out+=`<path d="M${first.x.toFixed(2)},${first.y.toFixed(2)}${path}" ${stroke}/>`;
   }
   if(showPoints)for(const p of s.points)if(p.y!==null)out+=`<circle cx="${p.x}" cy="${p.y}" r="2.5" fill="${s.color}"/>`;
   const last=s.points.findLast(p=>p.y!==null);if(last)out+=`<circle cx="${last.x}" cy="${last.y}" r="3.5" fill="${last.source==='index'?simulatedColor:s.color}"/>`;
  }
  out+=referenceLabels.join('');
  const groupId=prefix?prefix+'Cursor':'fundChartCursor',lineId=prefix?prefix+'Line':'chartCursorLine';
  out+=`<g id="${groupId}" visibility="hidden"><line id="${lineId}" stroke="#718a7d" stroke-dasharray="4 4"/>${coords.map((_,i)=>`<circle id="${prefix?prefix+'Dot'+i:'chartCursor'+i}" r="4.5" stroke="white" stroke-width="2"/>`).join('')}</g></svg>`;
  return {html:out,coords,L,R,T,B,w,h};
 }
 function pointAt(series,date){let found=null;for(const p of series.points){if(p.date>date)break;found=p;}return found;}
 function priceSwings(prices,threshold){
  const points=prices.filter(p=>Number.isFinite(p.close)&&p.close>0);
  const swings=[];
  let high=points[0],low=points[0],direction=null;
  for(const point of points.slice(1)){
   if(direction!=='down'&&point.close>high.close)high=point;
   if(direction!=='up'&&point.close<low.close)low=point;
   if(direction!=='down'&&point.close<=high.close*(1-threshold)){
    swings.push({...high,kind:'high'});
    direction='down';
    low=point;
   }else if(direction!=='up'&&point.close>=low.close*(1+threshold)){
    swings.push({...low,kind:'low'});
    direction='up';
    high=point;
   }
  }
  return swings;
 }
 function majorPriceTurns(prices){
  const swings=priceSwings(prices,.5);
  const cycles=swings.flatMap((top,index)=>{
   const bottom=swings[index+1];
   return top.kind==='high'&&bottom?.kind==='low'?[[top,bottom]]:[];
  });
  return cycles.slice(-4).flat();
 }
 return Object.freeze({prepare,svg,pointAt,priceSwings,majorPriceTurns});
})();
if(typeof module!=='undefined')module.exports=FundChart;

const UsValuationCharts=(()=>{
  const peColor='#176c67';
  const priceColor='#ac672c';

  function trendRows(charts,range,frequency){
    if(frequency==='week'&&charts.trend.length)return charts.trend.filter(row=>row.date>=range.cutoff);
    const daily=charts.daily.filter(([date])=>date>=range.cutoff).map(([date,price,pe,anchor])=>({date,price,pe,anchor}));
    if(frequency==='day')return daily;
    const periods=new Map();
    for(const row of daily){
      const year=row.date.slice(0,4),month=Number(row.date.slice(5,7));
      let key=row.date.slice(0,7);
      if(frequency==='year')key=year;
      if(frequency==='quarter')key=year+'-'+Math.ceil(month/3);
      if(frequency==='week'){
        const date=new Date(row.date);
        date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
        key=date.toISOString().slice(0,10);
      }
      periods.set(key,row);
    }
    return [...periods.values()];
  }

  function history(rows,range,asOf,width,prefix='usPeTrend'){
    const dateOf=row=>Date.parse(row.date);
    const values=rows.map(row=>row.pe);
    const low=Math.min(...values),high=Math.max(...values),pad=Math.max(.6,(high-low)*.1);
    const start=Date.parse(range.cutoff),end=Date.parse(asOf);
    const series=[{code:'pe',name:'市盈率',color:peColor,
      points:rows.map(row=>({...row,t:dateOf(row),value:row.pe}))}];
    const background={color:priceColor,markLast:true,points:rows.filter(row=>row.price!==null).map(row=>({t:dateOf(row),value:row.price}))};
    return FundChart.svg({start,end,low:low-pad,high:high+pad,series,background,
      title:'滚动市盈率与指数收盘点位历史走势'},width,width<600?268:325,{
      prefix,formatY:value=>value.toFixed(1),
      referenceLevels:[{value:range.lowThreshold,color:'#629387'},{value:range.highThreshold,color:'#c08a64'}],
    });
  }

  function axis(values,minimumStep){
    const min=Math.min(...values),max=Math.max(...values);
    const proposed=Math.max(minimumStep,(max-min)/4);
    const scale=10**Math.floor(Math.log10(proposed));
    const step=([1,2,2.5,5,10].find(candidate=>candidate>=proposed/scale)??10)*scale;
    const start=Math.floor(min/step)*step,end=Math.max(start+step,Math.ceil(max/step)*step);
    return {start,end,ticks:Array.from({length:Math.round((end-start)/step)+1},(_,i)=>start+i*step)};
  }

  function scatter(rows,current,width,nearbyFraction){
    const w=Math.max(320,width),h=width<600?245:300,L=52,R=19,T=16,B=38;
    const horizontal=axis([current,...rows.map(row=>row.pe)],1);
    const vertical=axis([0,...rows.map(row=>row.change*100)],5);
    const x=value=>L+(value-horizontal.start)/(horizontal.end-horizontal.start)*(w-L-R);
    const y=value=>T+(vertical.end-value)/(vertical.end-vertical.start)*(h-T-B);
    const parts=[`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="历史市盈率与随后一年指数价格收益散点图">`];
    for(const tick of vertical.ticks){
      parts.push(`<line x1="${L}" x2="${w-R}" y1="${y(tick)}" y2="${y(tick)}" stroke="${tick===0?'#9cb1ae':'#e3ebed'}"/>`,
        `<text x="${L-8}" y="${y(tick)+4}" text-anchor="end" fill="#576c73" font-size="11">${tick}%</text>`);
    }
    for(const tick of horizontal.ticks){
      parts.push(`<line x1="${x(tick)}" x2="${x(tick)}" y1="${T}" y2="${h-B}" stroke="#e3ebed"/>`,
        `<text x="${x(tick)}" y="${h-13}" text-anchor="middle" fill="#576c73" font-size="11">${tick}倍</text>`);
    }
    parts.push(`<line x1="${x(current)}" x2="${x(current)}" y1="${T}" y2="${h-B}" stroke="${priceColor}" stroke-width="1.6" stroke-dasharray="5 4"/>`);
    rows.forEach((row,i)=>{
      const near=Math.abs(row.pe/current-1)<=nearbyFraction+1e-12;
      parts.push(`<circle cx="${x(row.pe)}" cy="${y(row.change*100)}" r="4" data-return-point="${i}" class="us-return-point${near?' is-near':''}"></circle>`);
    });
    return parts.join('')+'</svg>';
  }

  return {trendRows,history,scatter};
})();

const AikoAnalysis=(()=>{
  const periods=Object.freeze([20,60,200]);
  const colors=['#2563ad','#95672a','#7052a8','#168176','#ae3f82','#6c7180','#b24742'];
  const red='#c43843',green='#087b63';
  const sum=values=>values.reduce((total,value)=>total+value,0);
  const mean=values=>sum(values)/values.length;
  const ema=(previous,value,period)=>previous===null?value:previous+2*(value-previous)/(period+1);
  const smooth=(previous,value,period)=>previous===null?value:previous+(value-previous)/period;
  const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
  const fmt=(value,digits=2)=>Number.isFinite(value)?value.toFixed(digits):'—';
  const escape=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const seriesKey=date=>{
    const time=new Date(date+'T00:00:00Z');
    time.setUTCDate(time.getUTCDate()-((time.getUTCDay()+6)%7));
    return time.toISOString().slice(0,10);
  };

  function bars(rows,factors,mode){
    let i=0;
    const [,base=1,baseCash=0]=factors.at(-1)??[];
    return rows.map(([date,open,high,low,close,volume])=>{
      while(i+1<factors.length&&factors[i+1][0]<=date)i++;
      const [,factor=1,cash=0]=factors[i]??[];
      const scale=mode==='qfq'?factor/base:mode==='hfq'?factor:1;
      const offset=mode==='qfq'?(cash-baseCash)/base:mode==='hfq'?cash:0;
      return {date,open:open*scale+offset,high:high*scale+offset,low:low*scale+offset,close:close*scale+offset,volume,rawClose:close};
    });
  }

  function aggregate(rows,period){
    if(period==='day')return rows;
    const packed=[];
    let lastKey;
    for(const row of rows){
      const key=period==='week'?seriesKey(row.date):row.date.slice(0,7);
      if(key!==lastKey){
        packed.push({...row,from:row.date});
        lastKey=key;
        continue;
      }
      const last=packed.at(-1);
      last.date=row.date;
      last.high=Math.max(last.high,row.high);
      last.low=Math.min(last.low,row.low);
      last.close=row.close;
      last.rawClose=row.rawClose;
      last.volume+=row.volume;
    }
    return packed;
  }

  function indicators(rows,averagePeriods=periods,daily=rows){
    const prefix=[0];
    for(const {close} of daily)prefix.push(prefix.at(-1)+close);
    let dayCount=0;
    const state={ema12:null,ema26:null,dea:null,k:50,d:50,obv:0,atr:null,up:null,down:null,adx:null};
    const rsiPeriods=[6,12,24];
    const gain=rsiPeriods.map(()=>null),loss=rsiPeriods.map(()=>null);
    const changes=rows.map((row,i)=>i?row.close-rows[i-1].close:0);
    return rows.map((row,i)=>{
      const previous=rows[i-1],move=previous?row.close-previous.close:0;
      const window=n=>rows.slice(Math.max(0,i+1-n),i+1);
      while(dayCount<daily.length&&daily[dayCount].date<=row.date)dayCount++;
      const ma=Object.fromEntries(averagePeriods.map(n=>['MA'+n,dayCount>=n?(prefix[dayCount]-prefix[dayCount-n])/n:null]));
      const typ=({high,low,close})=>(high+low+close)/3;
      const win20=window(20),center=win20.length===20?mean(win20.map(point=>point.close)):null;
      const sigma=center===null?null:Math.sqrt(mean(win20.map(p=>(p.close-center)**2)));
      const cciCenter=mean(win20.map(typ)),deviation=mean(win20.map(p=>Math.abs(typ(p)-cciCenter)));
      const h9=Math.max(...window(9).map(p=>p.high)),l9=Math.min(...window(9).map(p=>p.low));
      const h14=Math.max(...window(14).map(p=>p.high)),l14=Math.min(...window(14).map(p=>p.low));
      const rsv=h9>l9?(row.close-l9)/(h9-l9)*100:50;
      state.ema12=ema(state.ema12,row.close,12);
      state.ema26=ema(state.ema26,row.close,26);
      const dif=state.ema12-state.ema26;
      state.dea=ema(state.dea,dif,9);
      state.k=smooth(state.k,rsv,3);
      state.d=smooth(state.d,state.k,3);
      state.obv+=Math.sign(move)*row.volume;
      const tr=previous?Math.max(row.high-row.low,Math.abs(row.high-previous.close),Math.abs(row.low-previous.close)):row.high-row.low;
      const up=previous?row.high-previous.high:0,down=previous?previous.low-row.low:0;
      state.atr=smooth(state.atr,tr,14);
      state.up=smooth(state.up,up>Math.max(0,down)?up:0,14);
      state.down=smooth(state.down,down>Math.max(0,up)?down:0,14);
      const pdi=state.atr>0?state.up/state.atr*100:0,mdi=state.atr>0?state.down/state.atr*100:0;
      state.adx=smooth(state.adx,pdi+mdi>0?Math.abs(pdi-mdi)/(pdi+mdi)*100:0,14);
      const rsi=Object.fromEntries(rsiPeriods.map((n,j)=>{
        if(i===n){
          const sample=changes.slice(1,n+1);
          gain[j]=mean(sample.map(value=>Math.max(0,value)));
          loss[j]=mean(sample.map(value=>Math.max(0,-value)));
        }else if(i>n){
          gain[j]=smooth(gain[j],Math.max(move,0),n);
          loss[j]=smooth(loss[j],Math.max(-move,0),n);
        }
        const total=(gain[j]??0)+(loss[j]??0);
        return ['RSI'+n,i<n?null:total?gain[j]/total*100:50];
      }));
      return {...row,...ma,...rsi,EMA12:state.ema12,EMA26:state.ema26,
        DIF:dif,DEA:state.dea,MACD:2*(dif-state.dea),K:i<8?null:state.k,D:i<8?null:state.d,J:i<8?null:3*state.k-2*state.d,
        BOLL:center,UPPER:center===null?null:center+2*sigma,LOWER:center===null?null:center-2*sigma,
        OBV:state.obv,WR:h14>l14?(row.close-h14)/(h14-l14)*100:0,ATR:state.atr,
        PDI:pdi,MDI:mdi,ADX:state.adx,CCI:deviation?(typ(row)-cciCenter)/(.015*deviation):0};
    });
  }

  function chips(rows,floatShares){
    const recent=rows.slice(-240);
    if(!Number.isFinite(floatShares)||floatShares<=0||!recent.length)return null;
    const low=Math.min(...recent.map(row=>row.low)),high=Math.max(...recent.map(row=>row.high));
    const close=recent.at(-1).close,bins=52,step=Math.max((high-low)/bins,.0001);
    // Replace a fraction of prior inventory by each day's traded price estimate.
    const dist=Array.from({length:bins},(_,i)=>({price:low+(i+.5)*step,weight:0}));
    recent.forEach((row,i)=>{
      const weight=i===0?1:clamp(row.volume/floatShares,0,1);
      if(!weight)return;
      const center=(row.high+row.low+row.close)/3;
      const from=clamp(Math.floor((row.low-low)/step),0,bins-1);
      const to=clamp(Math.floor((row.high-low)/step),from,bins-1);
      const daily=dist.slice(from,to+1).map(bin=>{
        const distance=Math.abs(bin.price-center);
        return Math.max(.01,1-distance/Math.max(step,bin.price<center?center-row.low:row.high-center));
      });
      const norm=sum(daily);
      dist.forEach((bin,j)=>{bin.weight=bin.weight*(1-weight)+weight*(daily[j-from]??0)/norm;});
    });
    let accumulate=0;
    const cumulative=dist.map(bin=>accumulate+=bin.weight);
    const percentile=p=>dist[cumulative.findIndex(value=>value>=p)]?.price??dist.at(-1).price;
    const meanCost=sum(dist.map(bin=>bin.price*bin.weight));
    return {dist,close,count:recent.length,meanCost,profit:sum(dist.filter(bin=>bin.price<=close).map(bin=>bin.weight))*100,
      band70:[percentile(.15),percentile(.85)],band90:[percentile(.05),percentile(.95)]};
  }

  const panelGap=19, topPadding=10, bottomPadding=6;

  function fitPanels(panels,height){
    const space=Math.max(panels.length*28,Math.round(height)-topPadding-bottomPadding-panels.length*panelGap);
    if(panels.length===1)return [{...panels[0],height:space}];
    const volume=Math.round(space*(panels.length===2?.20:.14));
    const indicator=panels.length===3?Math.round(space*.20):0;
    const sizes=[space-volume-indicator,volume,indicator];
    return panels.map((panel,i)=>({...panel,height:sizes[i]}));
  }

  const coord=value=>Math.round(value*10)/10;
  function rectangle(x,y,width,height){
    const w=coord(width);
    return `M${coord(x)} ${coord(y)}h${w}v${coord(height)}h-${w}Z`;
  }
  const priceColors=[red,green];

  function layout(rows,width,panels,labels=[],viewport=null){
    const w=Math.max(220,Math.round(width)),left=51,right=12;
    const inner=w-left-right,step=inner/(viewport?.count??rows.length),shift=viewport?.shift??0;
    const rightEdge=w-right,x=i=>left+(i+.5-shift)*step;
    const clip=viewport?` clip-path="url(#${viewport.clipId})"`:'';
    let offset=topPadding;
    const coords=panels.map(panel=>{
      const annotations=panel.annotations??[];
      let lo=Infinity,hi=-Infinity;
      function include(value){
        if(!Number.isFinite(value))return;
        if(value<lo)lo=value;
        if(value>hi)hi=value;
      }
      for(const row of rows){
        if(panel.candle){include(row.low);include(row.high);}
        for(const {key} of panel.series)include(row[key]);
      }
      for(const mark of annotations)include(mark.value);
      if(lo===Infinity){lo=0;hi=1;}
      for(const {value} of panel.levels??[])include(value);
      if(panel.zero){lo=Math.min(lo,0);hi=Math.max(hi,0);}
      const pad=Math.max((hi-lo)*.07,.0001);
      if(lo!==0||!panel.zero)lo-=pad;
      hi+=pad;
      const y=value=>offset+(hi-value)/(hi-lo)*panel.height;
      const lines=Array.from({length:panel.height>150?5:3},(_,i)=>{
        const fraction=i/(panel.height>150?4:2),value=hi-(hi-lo)*fraction,at=y(value);
        return `<line x1="${left}" y1="${at}" x2="${w-right}" y2="${at}" stroke="#e1e8ed"/><text x="${left-6}" y="${at+4}" text-anchor="end">${escape((panel.format??fmt)(value))}</text>`;
      }).join('');
      const levels=(panel.levels??[]).map(({value,color})=>`<line x1="${left}" y1="${y(value)}" x2="${w-right}" y2="${y(value)}" stroke="${color??'#80909d'}" stroke-dasharray="4 4"/>`).join('');
      const bw=clamp(step*.68,.6,10);
      let candle='';
      if(panel.candle){
        const wicks=['',''],bodies=['',''];
        for(const [i,row] of rows.entries()){
          const cx=x(i),side=row.close>=row.open?0:1;
          const open=y(row.open),close=y(row.close);
          wicks[side]+=`M${coord(cx)} ${coord(y(row.high))}V${coord(y(row.low))}`;
          bodies[side]+=rectangle(cx-bw/2,Math.min(open,close),bw,Math.max(1,Math.abs(open-close)));
        }
        candle=priceColors.map((color,i)=>wicks[i]
          ?`<path d="${wicks[i]}" stroke="${color}" fill="none"/><path d="${bodies[i]}" fill="${color}"/>`:'').join('');
      }
      const series=panel.series.map(({key,color,bar,cumulative,lastDot})=>{
        if(bar){
          const shapes=['',''],base=y(0);
          for(const [i,row] of rows.entries()){
            const value=row[key];
            if(!Number.isFinite(value)||value===0)continue;
            const origin=key==='volume'?(row.open??row.reference??row.close):0;
            const rising=key==='volume'?row.close>=origin:value>=0;
            const at=y(value);
            shapes[rising?0:1]+=rectangle(x(i)-bw/2,Math.min(base,at),bw,Math.abs(base-at));
          }
          return priceColors.map((color,i)=>shapes[i]?`<path d="${shapes[i]}" fill="${color}" opacity=".72"/>`:'').join('');
        }
        let previous=false;
        const path=rows.map((row,i)=>{
          if(!Number.isFinite(row[key])){previous=false;return '';}
          const cmd=previous&&(!cumulative||!row.breakBefore)?'L':'M';
          previous=true;
          return cmd+coord(x(i))+','+coord(y(row[key]));
        }).join('');
        const last=lastDot?rows.findLastIndex(row=>Number.isFinite(row[key])):-1;
        const dot=last>=0?`<circle cx="${coord(x(last))}" cy="${coord(y(rows[last][key]))}" r="2.5" fill="${color}"/>`:'';
        return `<path d="${path}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`+dot;
      }).join('');
      const placed=[];
      const badges=annotations.map(({index,value,label,tip,color})=>{
        const cx=x(index),anchor=y(value);
        const base=clamp(anchor-15,offset+9,offset+panel.height-9);
        const positions=[0,-18,18,-36,36].map(n=>clamp(base+n,offset+9,offset+panel.height-9));
        const cy=positions.find(at=>!placed.some(point=>Math.abs(point.x-cx)<19&&Math.abs(point.y-at)<17))??base;
        placed.push({x:cx,y:cy});
        return `<g data-chart-marker="${index}"><title>${escape(tip)}</title><line x1="${cx}" y1="${anchor}" x2="${cx}" y2="${cy}" stroke="${color}"/><rect x="${cx-8}" y="${cy-8}" width="16" height="16" rx="4" fill="${color}" stroke="white"/><text x="${cx}" y="${cy+4}" text-anchor="middle" fill="white" font-size="11" font-weight="700">${escape(label)}</text></g>`;
      }).join('');
      offset+=panel.height+panelGap;
      return lines+levels+`<g${clip}>`+candle+series+badges+'</g>';
    });
    const h=offset+bottomPadding;
    const ticks=labels.length?labels:[...new Set(Array.from({length:w<550?3:5},(_,i)=>Math.round(i*(rows.length-1)/(w<550?2:4))))].map(i=>[i,rows[i].date.slice(rows.length>110?0:5)]);
    const visibleTicks=ticks.filter(([i])=>x(i)>=left&&x(i)<=rightEdge);
    const axis=visibleTicks.map(([i,label],j)=>`<text x="${x(i)}" y="${h-7}" text-anchor="${j===0?'start':j===visibleTicks.length-1?'end':'middle'}">${escape(label)}</text>`).join('');
    const defs=viewport?`<defs><clipPath id="${viewport.clipId}"><rect x="${left}" y="0" width="${inner}" height="${h}"/></clipPath></defs>`:'';
    return {width:w,x,left,rightEdge,shift,step,h,html:`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="价格图及指标" fill="#607483" font-size="10">${defs}${coords.join('')}${axis}<line data-cursor x1="0" x2="0" y1="0" y2="${h-18}" stroke="#61798a" stroke-dasharray="3 3" visibility="hidden" pointer-events="none"/></svg>`};
  }

  return {periods,colors,fmt,bars,aggregate,indicators,chips,fitPanels,layout};
})();
