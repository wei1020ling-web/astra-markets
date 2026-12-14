'use strict';
const ITEMS=[
 {code:'hf_XAU',name:'现货黄金',unit:'美元 / 金衡盎司',kind:'spot'},
 {code:'hf_XAG',name:'现货白银',unit:'美元 / 金衡盎司',kind:'spot'},
 {code:'hf_OIL',name:'布伦特原油',unit:'美元 / 桶',kind:'futures'},
 {code:'fx_susdcny',name:'美元兑人民币',unit:'人民币元 / 美元',kind:'fx'}
];
function numeric(value){if(value===undefined||value===null||String(value).trim()==='')return null;const n=Number(value);return Number.isFinite(n)?n:null}
function validTime(date,time){return /^\d{4}-\d{2}-\d{2}$/.test(date||'')&&/^\d{2}:\d{2}:\d{2}$/.test(time||'')?`${date} ${time}`:null;}
function parseCommodity(text,source){
 const out=new Map(),re=source==='腾讯财经'?/v_(hf_(?:XAU|XAG|OIL))="([^"\r\n]*)"/g:/hq_str_(hf_(?:XAU|XAG|OIL))="([^"\r\n]*)"/g;
 for(const m of String(text).matchAll(re)){
  const f=m[2].split(','),price=numeric(f[0]),previous=numeric(f[7]),time=validTime(f[12],f[6]);
  if(!(price>0&&previous>0&&time))continue;
  const percent=source==='腾讯财经'?numeric(f[1]):null;
  out.set(m[1],{price,previous,percent:percent??(price/previous-1)*100,high:numeric(f[4]),low:numeric(f[5]),time,source});
 }
 return out;
}
function parseCny(text){
 const m=String(text).match(/hq_str_fx_susdcny="([^"\r\n]*)"/);if(!m)return null;
 const f=m[1].split(','),price=numeric(f[1]),previous=numeric(f[8]),time=validTime(f[17],f[0]);
 if(!(price>0&&previous>0&&time))return null;
 return {price,previous,percent:(price/previous-1)*100,high:numeric(f[6]),low:numeric(f[7]),time,source:'新浪财经'};
}
// 腾讯外汇行情 whUSDCNY：f[3] 现价，f[5] 行情时间 yyyyMMddHHmmss，f[6] 昨收，f[7..11] 当日开盘与高低价。
// 新浪对境外服务器常返回 403，此时用腾讯行情补齐美元兑人民币。
function parseTencentCny(text){
 const m=String(text).match(/v_whUSDCNY="([^"\r\n]*)"/);if(!m)return null;
 const f=m[1].split('~'),price=numeric(f[3]),previous=numeric(f[6]),t=/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(f[5]||'');
 if(!(price>0&&previous>0&&t))return null;
 const time=`${t[1]}-${t[2]}-${t[3]} ${t[4]}:${t[5]}:${t[6]}`;
 if(!validTime(time.slice(0,10),time.slice(11)))return null;
 const range=[7,8,9,10,11].map(i=>numeric(f[i])).filter(v=>v>0&&Math.abs(v/price-1)<.05).concat(price);
 return {price,previous,percent:(price/previous-1)*100,high:Math.max(...range),low:Math.min(...range),time,source:'腾讯财经'};
}
function assembleMacro(tencent,sina){
 const first=parseCommodity(tencent,'腾讯财经'),second=parseCommodity(sina,'新浪财经'),cny=parseCny(sina)||parseTencentCny(tencent);
 return ITEMS.map(item=>{const quote=item.kind==='fx'?cny:first.get(item.code)||second.get(item.code);return quote?{...item,...quote}:{...item,error:'行情暂不可用'};});
}
module.exports={ITEMS,parseCommodity,parseCny,parseTencentCny,assembleMacro};
function parseIndexHistory(text,code,timeZone){
 let result;try{result=JSON.parse(text)?.chart?.result?.[0]}catch(_){throw new Error('指数数据格式异常')}
 if(result?.meta?.symbol!==code||!Array.isArray(result.timestamp)||!Array.isArray(result.indicators?.quote?.[0]?.close))throw new Error('指数历史数据不可用');
 const formatter=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}),closes=result.indicators.quote[0].close,dates=new Map();
 result.timestamp.forEach((t,i)=>{const v=closes[i];if(!Number.isFinite(t)||!Number.isFinite(v)||v<=0)return;const d=new Date(t*1000);if(!Number.isFinite(d.getTime()))return;const parts=Object.fromEntries(formatter.formatToParts(d).map(p=>[p.type,p.value]));dates.set(`${parts.year}-${parts.month}-${parts.day}`,v)});
 const history=[...dates.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([date,value])=>({date,value}));if(history.length<2)throw new Error('指数历史数据不足');return history;
}
module.exports.parseIndexHistory=parseIndexHistory;

function parseTencentIndex(text,code='sh000001'){
 const label=code==='sh000001'?'上证指数':'指数';
 let rows;
 try{const result=JSON.parse(text);if(result.code===0)rows=result.data?.[code]?.day;}catch(_){}
 if(!Array.isArray(rows))throw new Error(label+'历史数据不可用');const values=new Map();
 for(const row of rows){if(!Array.isArray(row))continue;const value=Number(row[2]);if(/^\d{4}-\d{2}-\d{2}$/.test(row[0])&&Number.isFinite(value)&&value>0)values.set(row[0],value)}
 const history=[...values.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([date,value])=>({date,value}));if(history.length<2)throw new Error(label+'历史数据不足');return history;
}
module.exports.parseTencentIndex=parseTencentIndex;

function parseIndexOhlcHistory(text,code,timeZone){
 let result;try{result=JSON.parse(text)?.chart?.result?.[0]}catch(_){throw new Error('指数数据格式异常')}
 const quote=result?.indicators?.quote?.[0];
 if(result?.meta?.symbol!==code||!Array.isArray(result.timestamp)||!Array.isArray(quote?.close))throw new Error('指数历史数据不可用');
 const formatter=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
 const dates=new Map();
 result.timestamp.forEach((t,i)=>{
  const close=quote.close[i];
  if(!Number.isFinite(t)||!Number.isFinite(close)||close<=0)return;
  const d=new Date(t*1000);if(!Number.isFinite(d.getTime()))return;
  const parts=Object.fromEntries(formatter.formatToParts(d).map(p=>[p.type,p.value]));
  const date=`${parts.year}-${parts.month}-${parts.day}`;
  const open=quote.open?.[i],high=quote.high?.[i],low=quote.low?.[i];
  dates.set(date,{
   date,value:close,
   ...(Number.isFinite(open)&&open>0?{open}:{}),
   ...(Number.isFinite(high)&&high>0?{high}:{}),
   ...(Number.isFinite(low)&&low>0?{low}:{}),
  });
 });
 const history=[...dates.values()].sort((a,b)=>a.date.localeCompare(b.date));
 if(history.length<2)throw new Error('指数历史数据不足');
 return history;
}
module.exports.parseIndexOhlcHistory=parseIndexOhlcHistory;

function parseTencentOhlcIndex(text,code='sh000001'){
 const label=code==='sh000001'?'上证指数':'指数';
 let rows;
 try{const result=JSON.parse(text);if(result.code===0)rows=result.data?.[code]?.day;}catch(_){}
 if(!Array.isArray(rows))throw new Error(label+'历史数据不可用');
 const values=new Map();
 for(const row of rows){
  if(!Array.isArray(row))continue;
  const open=Number(row[1]),value=Number(row[2]),high=Number(row[3]),low=Number(row[4]);
  if(/^\d{4}-\d{2}-\d{2}$/.test(row[0])&&Number.isFinite(value)&&value>0){
   values.set(row[0],{
    date:row[0],value,
    ...(Number.isFinite(open)&&open>0?{open}:{}),
    ...(Number.isFinite(high)&&high>0?{high}:{}),
    ...(Number.isFinite(low)&&low>0?{low}:{}),
   });
  }
 }
 const history=[...values.values()].sort((a,b)=>a.date.localeCompare(b.date));
 if(history.length<2)throw new Error(label+'历史数据不足');
 return history;
}
module.exports.parseTencentOhlcIndex=parseTencentOhlcIndex;
