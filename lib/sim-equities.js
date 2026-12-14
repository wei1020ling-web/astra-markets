'use strict';

// Smartbox calls some US ETFs and HK leveraged products GP. Only the full
// quote has the market-specific product type and settlement currency.
function ordinaryShare(code,fields){
  if(!fields[1])return false;
  const us=code.startsWith('us');
  if(us){
    if(fields[56]!=='GP'||fields[35]!=='USD'||!/^([A-Z]{1,5}(?:\.[A-Z])?)\.(OQ|N|AM)$/.test(fields[2])||
      fields[2].replace(/\.[^.]+$/,'')!==code.slice(2))return false;
  }else if(fields[63]!=='GP'||fields[75]!=='HKD'||fields[2]!==code.slice(2))return false;
  // Some warrants, units and preferred securities still use the issuer's GP classification.
  const name=(fields[1]+' '+(us?fields[46]||'':'')).normalize('NFKC');
  return !/(?:(?<![a-z])(?:ETF|ETN|ETP)(?![a-z])|做多|做空|反向产品|杠杆产品|认股权证|优先股|窝轮|牛熊证|期权收益|房产基金|指数基金|\b(?:warrants?|preferred|rights to purchase|units? consisting|exchange.traded (?:funds?|notes?))\b)/i.test(name);
}

function verifiedShares(raw){
  const approved=new Map();
  for(const [,code,body] of raw.matchAll(/v_(?:r_)?(hk[0-7]\d{4}|us[A-Z]{1,5}(?:\.[A-Z])?)="([^"\r\n]+)"/g)){
    const fields=body.split('~');
    if(ordinaryShare(code,fields))approved.set(code,fields[1]);
  }
  return approved;
}

module.exports={ordinaryShare,verifiedShares};
