'use strict';

const CHINEXT_PE_URL='https://baifenwei.com/index/cyb/';

function parseChinextPe(html,through){
  if(!/代码\s*[：:]\s*<strong>\s*399006\s*<\/strong>/.test(html))throw Error('指数代码不匹配');
  const date=html.match(/估值数据日\s*[：:]\s*<strong>\s*(\d{4}-\d{2}-\d{2})\s*<\/strong>/)?.[1];
  const stamp=new Date(date);
  if(!Number.isFinite(stamp.getTime())||stamp.toISOString().slice(0,10)!==date||date>through)throw Error('估值日期暂不可用');
  const card=html.match(/<article\b[^>]*>[\s\S]*?<\/article>/g)?.find(item=>/PE\s*·\s*市盈率/.test(item));
  const pe=Number(card?.match(/class="metric-value"[^>]*>\s*(\d+(?:\.\d+)?)\s*</)?.[1]);
  const percentile=Number(card?.match(/近\s*10\s*年百分位\s*<\/span>\s*<strong>\s*(\d+(?:\.\d+)?)%\s*</)?.[1]);
  if(!(pe>0)||!(percentile>=0&&percentile<=100))throw Error('缺少 PE 或近 10 年百分位');
  return {code:'399006',date,pe,percentile,years:10,sourceUrl:CHINEXT_PE_URL};
}

module.exports={CHINEXT_PE_URL,parseChinextPe};
