'use strict';

const AikoAnalysis=(()=>{
  const periods=[5,10,20,30,60,120,250];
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
    const base=factors.at(-1)?.[1]??1;
    return rows.map(([date,open,high,low,close,volume])=>{
      while(i+1<factors.length&&factors[i+1][0]<=date)i++;
      const factor=factors[i]?.[1]??1;
      const scale=mode==='qfq'?factor/base:mode==='hfq'?factor:1;
      return {date,open:open*scale,high:high*scale,low:low*scale,close:close*scale,volume,rawClose:close};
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

  function indicators(rows){
    const state={ema12:null,ema26:null,dea:null,k:50,d:50,obv:0,atr:null,up:null,down:null,adx:null};
    const rsiPeriods=[6,12,24];
    const gain=rsiPeriods.map(()=>null),loss=rsiPeriods.map(()=>null);
    const changes=rows.map((row,i)=>i?row.close-rows[i-1].close:0);
    return rows.map((row,i)=>{
      const previous=rows[i-1],move=previous?row.close-previous.close:0;
      const window=n=>rows.slice(Math.max(0,i+1-n),i+1);
      const closes=n=>window(n).map(p=>p.close);
      const ma=Object.fromEntries(periods.map(n=>['MA'+n,i+1>=n?mean(closes(n)):null]));
      const typ=({high,low,close})=>(high+low+close)/3;
      const win20=window(20),center=ma.MA20;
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

  function layout(rows,width,panels,labels=[]){
    const w=Math.max(315,Math.round(width)),left=51,right=12,top=2;
    const inner=w-left-right,step=inner/rows.length,x=i=>left+(i+.5)*step;
    let offset=top;
    const coords=panels.map(panel=>{
      const values=rows.flatMap(row=>[
        ...(panel.candle?[row.high,row.low]:[]),
        ...panel.series.map(({key})=>row[key])
      ]).filter(Number.isFinite);
      let lo=values.length?Math.min(...values):0,hi=values.length?Math.max(...values):1;
      for(const {value} of panel.levels??[]){lo=Math.min(lo,value);hi=Math.max(hi,value);}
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
      const candle=panel.candle?rows.map((row,i)=>{
        const cx=x(i),color=row.close>=row.open?red:green;
        return `<path d="M${cx.toFixed(1)},${y(row.high).toFixed(1)}V${y(row.low).toFixed(1)}" stroke="${color}"/><rect x="${(cx-bw/2).toFixed(1)}" y="${Math.min(y(row.open),y(row.close)).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1,Math.abs(y(row.open)-y(row.close))).toFixed(1)}" fill="${color}"/>`;
      }).join(''):'';
      const series=panel.series.map(({key,color,bar,cumulative})=>{
        if(bar)return rows.map((row,i)=>{
          const value=row[key];
          if(!Number.isFinite(value))return '';
          const origin=key==='volume'?(row.open??row.reference??row.close):0;
          const rising=key==='volume'?row.close>=origin:value>=0;
          const base=y(0),cy=y(value);
          return `<rect x="${(x(i)-bw/2).toFixed(1)}" y="${Math.min(base,cy).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.abs(base-cy).toFixed(1)}" fill="${rising?red:green}" opacity=".72"/>`;
        }).join('');
        let previous=false;
        const path=rows.map((row,i)=>{
          if(!Number.isFinite(row[key])){previous=false;return '';}
          const cmd=previous&&(!cumulative||!row.breakBefore)?'L':'M';
          previous=true;
          return cmd+x(i).toFixed(1)+','+y(row[key]).toFixed(1);
        }).join('');
        return `<path d="${path}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`;
      }).join('');
      offset+=panel.height+19;
      return lines+levels+candle+series;
    });
    const h=offset+6;
    const ticks=labels.length?labels:[...new Set(Array.from({length:w<550?3:5},(_,i)=>Math.round(i*(rows.length-1)/(w<550?2:4))))].map(i=>[i,rows[i].date.slice(rows.length>110?0:5)]);
    const axis=ticks.map(([i,label],j)=>`<text x="${x(i)}" y="${h-7}" text-anchor="${j===0?'start':j===ticks.length-1?'end':'middle'}">${escape(label)}</text>`).join('');
    return {width:w,x,left,step,h,html:`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="价格图及指标" fill="#607483" font-size="10">${coords.join('')}${axis}<line data-cursor x1="0" x2="0" y1="0" y2="${h-18}" stroke="#61798a" stroke-dasharray="3 3" visibility="hidden" pointer-events="none"/></svg>`};
  }

  return {periods,colors,fmt,bars,aggregate,indicators,chips,layout};
})();
if(typeof module!=='undefined')module.exports=AikoAnalysis;
