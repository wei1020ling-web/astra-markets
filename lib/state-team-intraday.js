'use strict';

const {funds}=(require('./market-data').loadMarketData('state-team-etfs.json'));
const trackedFunds=funds.filter(({code})=>code.startsWith('15')).map(({code,name})=>({code,name}));
const fields=['ts_code','trade_time','buy_vol','sell_vol','iopv'];
// 从用户提供的同花顺截图录入，交易日用同日收盘涨幅与成交额交叉核对。
const closingSnapshots={'2026-11-23':{'159915':1702000000,'159919':197000000}};

async function loadStateTeamIntraday({fetcher,token,market,now}){
  const {date,weekday,minutes}=market;
  const empty={date,status:'waiting',coverage:0,value:null,funds:trackedFunds,source:'Tushare'};
  const snapshot=minutes>=15*60?closingSnapshots[date]:null;
  const missing=status=>snapshot?{
    date,status:'snapshot',source:'同花顺收盘截图',coverage:Object.keys(snapshot).length,
    value:Object.values(snapshot).reduce((sum,value)=>sum+value,0),
    funds:trackedFunds.map(fund=>({...fund,value:snapshot[fund.code]??null}))
  }:{...empty,status};
  if(!token)return missing('unconfigured');
  if(weekday==='Sat'||weekday==='Sun'||minutes<9*60+15)return {...empty,status:'closed'};

  try{
    const response=await fetcher('https://api.tushare.pro',{
      method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',
      body:JSON.stringify({api_name:'rt_etf_sz_iopv',token,params:{ts_code:trackedFunds.map(fund=>fund.code+'.SZ').join(',')},fields:fields.join(',')}),
      signal:AbortSignal.timeout(6000)
    });
    if(!response.ok)return missing('unavailable');
    const body=await response.arrayBuffer();
    if(body.byteLength>262144)return missing('unavailable');
    const {code,data}=JSON.parse(new TextDecoder().decode(body));
    if(code===2002)return missing('unauthorized');
    if(code!==0||!Array.isArray(data?.fields)||!Array.isArray(data.items))return missing('unavailable');

    const indices=fields.map(field=>data.fields.indexOf(field));
    if(indices.includes(-1))return missing('unavailable');
    const estimates=new Map();
    for(const row of data.items){
      if(!Array.isArray(row))continue;
      const [symbol,tradeTime,buy,sell,iopv]=indices.map(index=>row[index]);
      if(!trackedFunds.some(fund=>symbol===fund.code+'.SZ'))continue;
      const time=typeof tradeTime==='string'&&tradeTime.match(/^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?(?:\+08:00)?$/);
      if(!time||time[1]!==date)continue;
      const asOf=`${date} ${time[2]}:${time[3]}:${time[4]}`;
      if(Date.parse(asOf.replace(' ','T')+'+08:00')>now+5000||asOf<=(estimates.get(symbol)?.asOf??''))continue;
      if(!Number.isFinite(buy)||buy<0||!Number.isFinite(sell)||sell<0||!Number.isFinite(iopv)||iopv<=0)continue;
      const netShares=buy-sell,value=netShares*iopv;
      if(Number.isFinite(value))estimates.set(symbol,{asOf,netShares,iopv,value});
    }
    if(!estimates.size)return missing('waiting');
    return {...empty,status:'ready',coverage:estimates.size,
      value:[...estimates.values()].reduce((sum,row)=>sum+row.value,0),
      funds:trackedFunds.map(fund=>({...fund,...estimates.get(fund.code+'.SZ')}))};
  }catch{
    return missing('unavailable');
  }
}

module.exports={loadStateTeamIntraday};
