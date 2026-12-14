'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');

const FORWARD_CODE='399006';
const FORWARD_SOURCE='https://guchacha.com/index-valuation/'+FORWARD_CODE;
const SERIES={
  forward:{field:'fpe',name:'前瞻 PE',file:'forward-pe-399006.json'},
  aggregate:{field:'pe_ttm',name:'整体法 PE-TTM',file:'aggregate-pe-399006.json'}
};

function validSnapshot(date,pe){
  return typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(pe)&&pe>0;
}

function parsePeSnapshots(html,metric,closes){
  const {field,name}=SERIES[metric];
  const match=String(html).match(/<script\b(?=[^>]*\bid=["']__NUXT_DATA__["'])[^>]*>([\s\S]*?)<\/script>/);
  if(!match)throw new Error(name+' 来源暂不可用');
  const payload=JSON.parse(match[1]);
  if(!Array.isArray(payload))throw new Error(name+' 数据格式异常');
  const read=ref=>Number.isInteger(ref)&&ref>=0?payload[ref]:undefined;
  const index=payload.find(item=>item&&read(read(item.index)?.code)===FORWARD_CODE&&
    Array.isArray(read(read(item.series)?.[field])));
  // The separate fpe_syn series contains historical reconstructions.
  const series=read(read(index?.series)?.[field]);
  if(!series?.length)throw new Error(name+' 缺少估值数据');
  const rows=new Map();
  for(const ref of series){
    const item=read(ref),date=read(item?.d),pe=read(item?.v);
    if(validSnapshot(date,pe))rows.set(date,pe);
  }
  if(metric==='aggregate'){
    const meta=read(index.index);
    const reportedDate=read(meta.date),level=read(meta.level),pe=read(meta.peTtm);
    const lastPe=rows.get(reportedDate);
    // The provider sometimes dates the final chart marker one session earlier
    // than its closing quote. Verify only that marker using the index close.
    if(Number.isFinite(lastPe)&&Math.abs(lastPe-pe)<0.005&&Number.isFinite(level)){
      const eligible=closes.filter(row=>Math.abs(Date.parse(row.date)-Date.parse(reportedDate))<=4*86400000);
      const matched=eligible.filter(row=>Math.abs(row.close-level)<0.02);
      if(!matched.some(row=>row.date===reportedDate)){
        const next=eligible.find(row=>row.date>reportedDate);
        rows.delete(reportedDate);
        if(matched.length===1&&matched[0]===next&&!rows.has(next.date))rows.set(next.date,lastPe);
      }
    }
  }
  if(!rows.size)throw new Error(name+' 暂无有效估值');
  return rows;
}

async function loadPeSnapshots({dataDir,request,rows,through,metric}){
  const {name,file:filename}=SERIES[metric];
  const file=dataDir?path.join(dataDir,filename):null;
  const eligible=new Set(rows.filter(row=>row.date<=through).map(row=>row.date));
  let saved=[];
  if(file)try{
    const contents=JSON.parse(await fs.readFile(file,'utf8'));
    if(Array.isArray(contents))saved=contents;
  }catch(error){
    if(error.code!=='ENOENT')console.error(`[${name} 历史读取]`,error.message);
  }

  const merged=new Map();
  for(const entry of saved){
    if(!Array.isArray(entry))continue;
    const [date,pe]=entry;
    if(validSnapshot(date,pe))merged.set(date,pe);
  }
  const previousSize=merged.size;
  try{
    const incoming=parsePeSnapshots(await request(FORWARD_SOURCE),metric,rows);
    for(const [date,pe] of incoming){
      if(eligible.has(date)&&!merged.has(date))merged.set(date,pe);
    }
  }catch(error){
    if(!merged.size)throw error;
  }
  if(file&&merged.size>previousSize){
    const temp=file+'.'+process.pid+'.tmp';
    try{
      await fs.writeFile(temp,JSON.stringify([...merged]),{mode:0o600});
      await fs.rename(temp,file);
    }catch(error){
      await fs.rm(temp,{force:true}).catch(()=>{});
      console.error(`[${name} 历史保存]`,error.message);
    }
  }
  const aligned=new Map([...merged].filter(([date])=>eligible.has(date)));
  if(!aligned.size)throw new Error(name+' 暂无可对齐的交易日记录');
  return aligned;
}

module.exports={FORWARD_CODE,FORWARD_SOURCE,loadPeSnapshots};
