'use strict';
const {track}=require('./release-lifecycle');

const fs=require('node:fs');
const path=require('node:path');
const {json,readBody}=require('./http');
const {shanghaiNow}=require('./market-forecast');
const {exchangeCalendar,SSE_2026,tradingDay}=require('./finance-predictions');

const hk=require('./sim-hk');
const {isHK}=hk;
const us=require('./sim-us');
const {isUS}=us;
const foreign=code=>isHK(code)||isUS(code);
const foreignBook=(code,mark)=>isUS(code)?us.book(mark):hk.book(mark);
const localEpoch=({date,minutes})=>Date.parse(date+'T00:00:00+08:00')+minutes*60000;
const INITIAL_CASH=100000000; // cents
const CONTINUOUS_END=897; // 14:57 Beijing time
const PRIMARY_BOOK_GRACE_MS=220;
const WARMED_PRIMARY_BOOK_GRACE_MS=120;
const ETF_CATEGORY_TTL_MS=12*3600*1000;
const FIRST_REWARD_SEASON='2026-11-30';
const EQUITY_LEGACY_TIMES=['09:30','10:00','10:30','11:00','11:30','13:00','13:30','14:00','14:30','15:00'];
const EQUITY_MINUTES=[...Array.from({length:121},(_,i)=>570+i),...Array.from({length:121},(_,i)=>780+i)];
const hkMinutes=[...Array.from({length:151},(_,i)=>570+i),...Array.from({length:181},(_,i)=>780+i)];
const hhmm=minute=>String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');
const EQUITY_TIMES=EQUITY_MINUTES.map(hhmm);
const includesMarket=(accounts,check)=>accounts.some(account=>account.orders.some(order=>order.filled&&check(order.code)));
const nameOrder=new Intl.Collator('zh-CN-u-co-pinyin',{numeric:true,sensitivity:'base'});

function rankLeaderboard(rows){
  const ordered=rows.sort((a,b)=>b.assets-a.assets||nameOrder.compare(a.name,b.name));
  let rank=0;
  return ordered.map((row,index)=>{
    if(row.assets!==ordered[index-1]?.assets)rank=index+1;
    return {...row,rank};
  });
}

function hasTraded(account){
  return account.orders.some(order=>order.filled>0)||
    Object.values(account.positions).some(position=>position.lots.some(lot=>lot.quantity>0));
}

const isEtf=code=>/^(?:sh(?:51|52|56|58)\d{4}|sz159\d{3})$/.test(code);
const precision=code=>isEtf(code)||isHK(code)?3:2;
const toCents=(ticks,code,fx)=>isUS(code)?Math.round(ticks*fx):isHK(code)?Math.round(Math.round(ticks/10)*fx):Math.round(ticks/(isEtf(code)?10:1));
function tradeTotals(ticks,code,side,fx){
  const amount=toCents(ticks,code,fx);
  if(isUS(code)){
    const commission=Math.max(1,Math.round(amount*3/10000));
    return {amount,fees:{commission,total:commission}};
  }
  return {amount,fees:isHK(code)?hk.charges(Math.round(ticks/10),fx):fees(amount,side,code)};
}
const priceTicks=(value,code)=>{
  const input=String(value??'');
  if(!/^\d{1,6}(?:\.\d{1,3})?$/.test(input))return null;
  const amount=Math.round(Number(input)*10**precision(code));
  return amount>0?amount:null;
};

function boardFor(code) {
  if(isUS(code))return us.board;
  if(isEtf(code))return {name:'场内 ETF',minimum:100,step:100,maximum:1000000,cage:null};
  if(/^sh688\d{3}$/.test(code))return {name:'科创板',minimum:200,step:1,maximum:100000,cage:2};
  if(/^sz30[01]\d{3}$/.test(code))return {name:'创业板',minimum:100,step:100,maximum:300000,cage:2};
  if(/^bj920\d{3}$/.test(code))return {name:'北交所',minimum:100,step:1,maximum:1000000,cage:5};
  if(/^(?:sh60[0135]|sz00[0-3])\d{3}$/.test(code))return {name:'主板',minimum:100,step:100,maximum:1000000,cage:2};
  return null;
}

function stockCode(input) {
  const text=typeof input==='string'?input.trim().toLowerCase():'';
  const american=us.normalize(typeof input==='string'?input.trim():'');
  if(american)return american;
  const hongKong=hk.normalize(text);
  if(hongKong)return hongKong;
  const code=/^\d{6}$/.test(text)?(/^(?:60|688|51|52|56|58)/.test(text)?'sh':text.startsWith('920')?'bj':'sz')+text:text;
  return boardFor(code)?code:null;
}

function parseMarks(raw,books) {
  const result=new Map();
  hk.parse(raw,result);
  us.parse(raw,result);
  for(const match of raw.matchAll(/v_((?:sh|sz|bj)\d{6})="([^"\r\n]*)"/g)){
    const [,code,body]=match, fields=body.split('~'), type=fields[61], stamp=fields[30]??'';
    const listed=isEtf(code)?type==='ETF':/^GP-A(?:-|$)/.test(type??'')||(code.startsWith('bj')&&type==='GP');
    if(!boardFor(code)||fields[2]!==code.slice(2)||!fields[1]||!/^\d{14}$/.test(stamp)||!listed)continue;
    const ticks=value=>priceTicks(value,code);
    const price=ticks(fields[3]),previous=ticks(fields[4]),floatShares=Number(fields[72]);
    if(!price||!previous)continue;
    const time=`${stamp.slice(0,4)}-${stamp.slice(4,6)}-${stamp.slice(6,8)} ${stamp.slice(8,10)}:${stamp.slice(10,12)}:${stamp.slice(12)}`;
    const mark={code,name:fields[1],price,previous,time,limitHigh:ticks(fields[47]),limitLow:ticks(fields[48]),
      bestBid:ticks(fields[9]),bestAsk:ticks(fields[19]),
      floatShares:Number.isSafeInteger(floatShares)&&floatShares>0?floatShares:null};
    result.set(code,mark);
    // Tencent uses an empty status for normal trading and gives depth in lots of 100.
    if(books&&fields[40]===''&&ticks(fields[5])){
      const levels=start=>Array.from({length:5},(_,i)=>{
        const index=start+i*2;
        return {price:ticks(fields[index]),quantity:Number(fields[index+1])*100};
      }).filter(level=>level.price&&level.price>=mark.limitLow&&level.price<=mark.limitHigh&&
        Number.isSafeInteger(level.quantity)&&level.quantity>0);
      const bids=levels(9).sort((a,b)=>b.price-a.price),asks=levels(19).sort((a,b)=>a.price-b.price);
      if(bids.length||asks.length)books.set(code,{previous,price,time,status:'00',bids,asks});
    }
  }
  return result;
}

function parseOrderBook(raw, code) {
  const row=[...raw.matchAll(/var\s+hq_str_((?:sh|sz|bj)\d{6})="([^"\r\n]*)"/g)].find(match=>match[1]===code);
  if(!row)return null;
  const data=row[2].split(',');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(data[30]??'')||!/^\d{2}:\d{2}:\d{2}$/.test(data[31]??''))return null;
  const ticks=value=>priceTicks(value,code);
  const levels=start=>Array.from({length:5},(_,i)=>({
    quantity:Number(data[start+i*2]),price:ticks(data[start+i*2+1]),
  })).filter(level=>level.price&&Number.isSafeInteger(level.quantity)&&level.quantity>0);
  return {previous:ticks(data[2]),price:ticks(data[3]),time:data[30]+' '+data[31],status:data[32],
    bids:levels(10).sort((a,b)=>b.price-a.price),asks:levels(20).sort((a,b)=>a.price-b.price)};
}

const marketSession=(code,local,calendar)=>isUS(code)?us.clock(localEpoch(local)).session:isHK(code)?hk.session(local):sessionAt(local,calendar);
function sessionAt(local,calendar) {
  const open=tradingDay(local.date,calendar);
  if(open===null)return 'calendar';
  if(!open)return 'closed';
  if((local.minutes>=570&&local.minutes<690)||(local.minutes>=780&&local.minutes<CONTINUOUS_END))return 'open';
  return local.minutes>=690&&local.minutes<780?'break':'closed';
}

function fees(amount,side,code) {
  const commission=Math.max(500,Math.round(amount*3/10000));
  const transfer=isEtf(code)?0:Math.round(amount/100000);
  const stamp=side==='sell'&&!isEtf(code)?Math.round(amount/2000):0;
  return {commission,transfer,stamp,total:commission+transfer+stamp};
}

function lotsSummary(lots,date,dayTrade=false) {
  return lots.reduce((r,lot)=>({
    quantity:r.quantity+lot.quantity,available:r.available+(lot.day<date||(dayTrade&&lot.day===date)?lot.quantity:0),cost:r.cost+lot.cost,
  }),{quantity:0,available:0,cost:0});
}

function etfDayTrade(category,name) {
  if(!category)return null;
  if(/^(?:QDII|指数型-海外股票|指数型-固收|债券型|货币型)/.test(category))return true;
  return category==='指数型-其他'&&/^(?:上海金|黄金|金ETF|有色ETF大成|能源化工|豆粕|商品期货)/.test(name);
}

function reservations(account) {
  let cash=0;
  const shares=new Map();
  for(const order of account.orders){
    if(order.status!=='working')continue;
    const remaining=order.quantity-order.filled;
    if(order.side==='sell'){
      shares.set(order.code,(shares.get(order.code)??0)+remaining);
    }else{
      const maximum=tradeTotals(grossTicks(order.fills)+remaining*order.limit,order.code,'buy',order.fx);
      cash+=maximum.amount+maximum.fees.total-order.amount-(order.fees?.total??0);
    }
  }
  return {cash,shares};
}

const grossTicks=fills=>fills.reduce((sum,fill)=>sum+fill.price*fill.quantity,0);
const fillTime=(order,fill)=>fill.time??[fill.bookTime??order.bookTime,order.time].sort().at(-1);
const beijingTime=now=>new Date(now+8*3600000).toISOString().slice(0,19).replace('T',' ');

const marketTime=quote=>Date.parse(quote?.time?.replace(' ','T')+'+08:00');

function freshMarketData(quote,now,date) {
  const stamp=marketTime(quote);
  return quote?.time?.startsWith(date)&&stamp<=now+2000&&now-stamp<=40000;
}

function validBackupBook(backup,now,date,calendar) {
  return freshMarketData(backup,now,date)&&sessionAt(shanghaiNow(marketTime(backup)),calendar)==='open';
}

function validateMarket(limit,mark,book,now) {
  const {date}=shanghaiNow(now);
  if(isUS(mark?.code))return us.unavailable(mark,now);
  if(isHK(mark?.code)){
    const age=now-marketTime({time:mark.fxTime});
    if(!Number.isFinite(age)||age< -5000||age>1800000)return '港币汇率暂未更新，请稍后再试';
    if(!book||!freshMarketData(mark,now,date)||hk.session(shanghaiNow(marketTime(mark)))!=='open')
      return '港股暂无有效成交报价，请稍后再试';
    if(!hk.onTick(limit))return '请按港股价位表填写限价，当前档位为 '+(hk.spread(limit)/1000).toFixed(3)+' 港元';
    return null;
  }
  if(!freshMarketData(mark,now,date)||!freshMarketData(book,now,date)||book.previous!==mark.previous||!book.price||
    book.status!=='00'||(book.bids[0]&&book.asks[0]&&book.bids[0].price>=book.asks[0].price))
    return '盘口或交易状态未确认，请稍后再试';
  if(!mark.limitLow||!mark.limitHigh||mark.limitLow>=mark.limitHigh||mark.previous<=mark.limitLow||mark.previous>=mark.limitHigh)
    return '当前未取得有效涨跌停价，暂不能模拟交易';
  if(limit<mark.limitLow||limit>mark.limitHigh)return '限价必须在当日涨跌停价范围内';
  return null;
}

function validateTrade(account,order,mark,book,now,queueOnly) {
  const {code,side,quantity,limit}=order,board=isHK(code)?hk.board(mark?.lot):boardFor(code),local=shanghaiNow(now);
  if(mark?.reduceOnly&&side!=='sell')return '美股仅支持买入正股，其他产品已有持仓仅可卖出';
  const marketError=queueOnly?null:validateMarket(limit,mark,book,now);
  if(marketError)return marketError;
  if(isHK(code)){
    const [low,high]=side==='buy'?mark.buyRange:mark.sellRange;
    if(limit<low||limit>high)return '港股增强限价应在 '+(low/1000).toFixed(3)+' 至 '+(high/1000).toFixed(3)+' 港元之间';
    if(quantity%board.step||quantity>board.maximum)return '港股每手 '+board.step+' 股，限整手且单笔最多 3,000 手';
  }
  const frozen=reservations(account);
  const position=account.positions[code],dayTrade=mark.dayTrade??position?.dayTrade;
  const holding=lotsSummary(position?.lots??[],local.date,dayTrade);
  const available=holding.available-(frozen.shares.get(code)??0);
  const unit=isEtf(code)?'份':'股';
  if(side==='sell'&&quantity>available){
    if(quantity<=holding.available)return '可卖数量不足，部分持仓已被挂单冻结';
    return dayTrade?'可卖份额不足':`可卖数量不足，当天买入的${isEtf(code)?'该 ETF':'股票'}下个交易日才能卖出`;
  }
  const oddSale=side==='sell'&&(quantity===available||
    (board.step>1&&quantity%board.step>0&&quantity%board.step===available%board.step));
  if(quantity>board.maximum||((quantity<board.minimum||quantity%board.step!==0)&&!oddSale))
    return `${board.name}单笔须符合 ${board.minimum} ${unit}起、${board.step} ${unit}递增的规则，不足整手的卖出按余额处理`;
  if(side==='buy'){
    const maximum=tradeTotals(quantity*limit,code,side,mark.fx);
    if(maximum.amount+maximum.fees.total>account.cash-frozen.cash)return '可用资金不足，请调整数量或限价';
    if(!foreign(code)&&!isEtf(code)&&/^(?:\*)?ST/i.test(mark.name)){
      const bought=account.orders.filter(row=>row.day===local.date&&row.code===code&&row.side==='buy')
        .reduce((sum,row)=>sum+(row.status==='working'?row.quantity:row.filled),0);
      const maximum=code.startsWith('bj')?200000:500000;
      if(bought+quantity>maximum)return '超过风险警示股票的当日买入上限';
    }
  }
  if(!board.cage)return null;
  const ref=side==='buy'?book.asks[0]?.price??book.bids[0]?.price??book.price:
    book.bids[0]?.price??book.asks[0]?.price??book.price;
  if(side==='buy'&&limit>Math.max(ref+10,Math.floor(ref*(100+board.cage)/100)))
    return '买入限价超出连续竞价的有效申报范围，请靠近卖一价';
  if(side==='sell'&&limit<Math.min(ref-10,Math.ceil(ref*(100-board.cage)/100)))
    return '卖出限价超出连续竞价的有效申报范围，请靠近买一价';
  return null;
}

function applyTrade(account,order,mark,book,now) {
  const {code,side,limit,quantity,id}=order, buy=side==='buy', day=shanghaiNow(now).date;
  const existing=order.status==='working';
  const time=order.time??beijingTime(now);
  const oldFills=order.fills??[];
  const oldFilled=order.filled??0;
  let remaining=quantity-oldFilled;
  const fills=[...oldFills], consumed=new Map();
  if(book)for(const prior of account.orders){
    if(prior.code!==code||prior.side!==side||(!isUS(code)&&prior.day!==day))continue;
    if(prior.filled&&prior.bookTime>book.time){
      if(existing)return null;
      throw Object.assign(Error('盘口已更新，请稍后重新提交'),{status:409});
    }
    for(const fill of prior.fills){
      if((fill.bookTime??prior.bookTime)!==book.time)continue;
      consumed.set(fill.price,(consumed.get(fill.price)??0)+fill.quantity);
    }
  }
  for(const level of (buy?book?.asks:book?.bids)??[]){
    if(!remaining||(buy?level.price>limit:level.price<limit))break;
    if(!foreign(code)&&(level.price<mark.limitLow||level.price>mark.limitHigh))continue;
    const take=Math.min(remaining,Math.max(0,level.quantity-(consumed.get(level.price)??0)));
    if(!take)continue;
    fills.push({price:level.price,quantity:take,bookTime:book.time,time:beijingTime(now)});
    remaining-=take;
  }
  const filled=quantity-remaining,added=filled-oldFilled;
  if(existing&&!added)return null;
  // Lock FX for a day order so later partial fills cannot overdraw reserved RMB.
  const fx=order.fx??mark.fx;
  const {amount,fees:charges}=filled?tradeTotals(grossTicks(fills),code,side,fx):{amount:0,fees:null};
  const currency=isUS(code)?{fx,usDate:us.clock(now).date,usPhase:mark.phase}:isHK(code)?{fx,lot:mark.lot}:{};
  const cashDelta=amount-(order.amount??0),chargeDelta=(charges?.total??0)-(order.fees?.total??0);
  const positions={...account.positions};
  const dayTrade=order.dayTrade??mark.dayTrade??positions[code]?.dayTrade??false;
  let cash=account.cash,realized=order.realized??null;
  if(added&&buy){
    const cost=cashDelta+chargeDelta;
    cash-=cost;
    const lots=positions[code]?.lots??[];
    positions[code]={name:mark.name,lastPrice:mark.price,...currency,dayTrade,lots:[...lots,{day,quantity:added,cost,...(isUS(code)?{usDate:currency.usDate}:{})}]};
  }else if(added){
    if(cashDelta<chargeDelta&&cash+cashDelta-chargeDelta<reservations(account).cash)
      throw Object.assign(Error('可用资金不足以支付本笔交易费用'),{status:409});
    let toSell=added, cost=0;
    const lots=[];
    for(const lot of positions[code]?.lots??[]){
      const sold=lot.day<day||(dayTrade&&lot.day===day)?Math.min(toSell,lot.quantity):0;
      const share=sold===lot.quantity?lot.cost:Math.round(lot.cost*sold/lot.quantity);
      if(sold<lot.quantity)lots.push({...lot,quantity:lot.quantity-sold,cost:lot.cost-share});
      toSell-=sold;
      cost+=share;
    }
    if(toSell)throw Object.assign(Error('可卖数量不足'),{status:409});
    if(lots.length)positions[code]={name:mark.name,lastPrice:mark.price,...currency,dayTrade,lots};
    else delete positions[code];
    cash+=cashDelta-chargeDelta;
    realized=(realized??0)+cashDelta-chargeDelta-cost;
  }
  const {timeInForce}=order;
  const status=!remaining?'filled':timeInForce==='day'?'working':filled?'partial':'unfilled';
  const record={id,code,side,limit,quantity,name:mark.name,day:order.day??day,time,bookTime:book?.time??null,timeInForce,dayTrade,
    ...currency,filled,amount,fees:charges,fills,realized,status};
  const orders=existing?account.orders.map(prior=>prior.id===id?record:prior):[...account.orders,record];
  return {record,updated:{...account,cash,positions,orders}};
}

function weekFor(date) {
  const day=new Date(date+'T00:00:00Z');
  day.setUTCDate(day.getUTCDate()-(day.getUTCDay()+6)%7);
  const start=day.toISOString().slice(0,10);
  day.setUTCDate(day.getUTCDate()+6);
  return {start,end:day.toISOString().slice(0,10)};
}

function equityAtTimes(account,times){
  const events=account.orders.flatMap(order=>{
    if(!order.filled)return [];
    const buy=order.side==='buy',direction=buy?1:-1;
    let ticks=0, net=0;
    return order.fills.map(fill=>{
      ticks+=fill.price*fill.quantity;
      const {amount,fees:cost}=tradeTotals(ticks,order.code,order.side,order.fx);
      const nextNet=-direction*amount-cost.total;
      const event={time:fillTime(order,fill),fx:order.fx,cash:nextNet-net,code:order.code,quantity:direction*fill.quantity};
      net=nextNet;
      return event;
    });
  }).sort((a,b)=>a.time.localeCompare(b.time));
  const positions=new Map();
  let index=0,cash=INITIAL_CASH,fx,usd;
  return times.map(time=>{
    while(index<events.length&&events[index].time<=time+':00'){
      const event=events[index++];
      cash+=event.cash;
      if(isUS(event.code))usd=event.fx;
      else fx=event.fx??fx;
      const quantity=(positions.get(event.code)??0)+event.quantity;
      if(quantity)positions.set(event.code,quantity);
      else positions.delete(event.code);
    }
    return {time,cash,fx,usd,positions:[...positions]};
  });
}

function firstEquityBuy(accounts){
  let firstBuy=null;
  for(const account of accounts)for(const order of account.orders){
    if(order.side!=='buy'||!order.filled)continue;
    for(const fill of order.fills){
      const time=fillTime(order,fill);
      if(firstBuy===null||time<firstBuy)firstBuy=time;
    }
  }
  return firstBuy;
}

function createSimTrading({dataDir,userFor,readQuotes,readExtended,readBook,readClose,readTape,loadEtfCategory=async()=>null,loadCalendar,now=Date.now,
  pathPrefix='/api/finance/sim-trading',storeName='ashare-sim-trading.json',canAccess=()=>true,name='模拟大赛',
  competitionLeaderboard,competitionPortfolio,competitionSeasons,recentPrimaryBooks=new Map()}) {
  const filename=path.join(dataDir,storeName);
  let store, matching, recording, rewarding, lastEquityCheck=-Infinity;
  const calendars=new Map([['2026',SSE_2026]]),marks=new Map(),markRequests=new Map(),settlements=new Map();
  const etfCategories=new Map(),etfCategoryRequests=new Map();
  const newAccount=({id,username},joinedAt)=>({id,username,cash:INITIAL_CASH,positions:{},orders:[],joinedAt});
  function getStore(){
    if(store)return store;
    const today=shanghaiNow(now()).date;
    try{
      const saved=JSON.parse(fs.readFileSync(filename,'utf8'));
      if(!Array.isArray(saved.accounts))throw Error(name+'账户数据格式不符');
      const accounts=new Map(saved.accounts.map(account=>[account.id,account]));
      if(saved.version===1){
        const last=saved.accounts.flatMap(account=>account.orders.map(order=>order.day)).sort().at(-1);
        const updated=shanghaiNow(fs.statSync(filename).mtimeMs).date;
        return store={season:weekFor(last??updated),accounts,archives:{}};
      }
      if(saved.version!==2||!saved.season?.start||!saved.archives)throw Error('周赛数据格式不符');
      store={season:saved.season,accounts,archives:saved.archives,...(saved.equity?{equity:saved.equity}:{})};
    }catch(error){
      if(error.code!=='ENOENT')throw error;
      store={season:weekFor(today),accounts:new Map(),archives:{}};
    }
    return store;
  }
  function saveStore(next){
    const temporary=filename+'.tmp';
    fs.mkdirSync(dataDir,{recursive:true});
    try{
      fs.writeFileSync(temporary,JSON.stringify({version:2,...next,accounts:[...next.accounts.values()]}),{mode:0o600});
      fs.renameSync(temporary,filename);
    }catch(error){
      fs.rmSync(temporary,{force:true});
      throw error;
    }
    store=next;
  }
  function setMark(code,entry){
    if(marks.has(code))marks.delete(code);
    else if(marks.size>=500)marks.delete(marks.keys().next().value);
    if(isUS(code))entry.phase=us.clock(entry.fetchedAt).phase;
    marks.set(code,entry);
  }
  const eligibleAccounts=store=>[...store.accounts.values()].filter(canAccess);
  function activeStore(){
    const current=getStore(), local=shanghaiNow(now()), season=weekFor(local.date);
    const ny=us.clock(localEpoch(local));
    const hasExpired=order=>order.status==='working'&&(isUS(order.code)?
      (order.usDate<ny.date||order.usDate===ny.date&&ny.minutes>=us.phaseEnd(ny.date,order.usPhase)):
      order.day<local.date||
      (order.day===local.date&&local.minutes>=(isHK(order.code)?hk.end(local.date):CONTINUOUS_END)));
    let accounts=null;
    for(const account of current.accounts.values()){
      if(!account.orders.some(hasExpired))continue;
      accounts??=new Map(current.accounts);
      const orders=account.orders.map(order=>hasExpired(order)?{...order,status:'expired'}:order);
      accounts.set(account.id,{...account,orders});
    }
    const changed=accounts!==null;
    if(season.start<=current.season.start){
      if(changed)saveStore({...current,accounts});
      return store;
    }
    const archives={...current.archives},previous=[...(accounts??current.accounts).values()];
    if(previous.length)archives[current.season.start]={season:current.season,accounts:previous,closes:null,
      ...(current.equity?{equity:current.equity}:{})};
    saveStore({season,accounts:new Map(previous.filter(canAccess).map(account=>[account.id,newAccount(account)])),archives});
    if(previous.length)void track(()=>closeSeason(current.season.start)).catch(()=>{});
    return store;
  }
  function enroll(user){
    if(!canAccess(user))return null;
    const current=activeStore(), alreadyEnrolled=current.accounts.has(user.id);
    if(!alreadyEnrolled)save(newAccount(user,beijingTime(now())));
    return {season:current.season,alreadyEnrolled};
  }
  function save(account){
    const current=getStore();
    saveStore({...current,accounts:new Map(current.accounts).set(account.id,account)});
  }
  async function calendarFor(day){
    const year=day.slice(0,4);
    if(!calendars.has(year)){
      const result=await loadCalendar().then(html=>exchangeCalendar(html,year)).catch(()=>null);
      if(result)calendars.set(year,result);
    }
    return calendars.get(year);
  }
  async function marketMarks(codes,execution=false,backups){
    const usCodes=codes.filter(isUS);
    const phase=usCodes.length?us.clock(now()).phase:null;
    const extension=readExtended&&phase!=='regular'?usCodes:[];
    const [raw,points]=await Promise.all([
      readQuotes(codes,execution).catch(()=>''),
      Promise.all(extension.map(code=>readExtended(code,phase).catch(()=>null)))
    ]);
    const parsed=parseMarks(raw,backups);
    extension.forEach((code,i)=>{
      if(points[i]&&parsed.has(code))parsed.set(code,us.extendedMark(parsed.get(code),points[i],now()));
    });
    return parsed;
  }
  const needsMark=code=>!marks.has(code)||now()-marks.get(code).fetchedAt>15000||
    (isUS(code)&&marks.get(code).phase!==us.clock(now()).phase);
  async function updateMarks(codes){
    const needed=codes.filter(code=>needsMark(code)&&!markRequests.has(code));
    for(let i=0;i<needed.length;i+=60){
      const group=needed.slice(i,i+60);
      const task=marketMarks(group).catch(()=>new Map()).then(loaded=>{
        for(const code of group){
          const mark=loaded.get(code);
          if(mark&&mark.time>=(marks.get(code)?.mark.time??''))setMark(code,{mark,fetchedAt:now()});
        }
      }).finally(()=>{for(const code of group)markRequests.delete(code);});
      for(const code of group)markRequests.set(code,task);
    }
    await Promise.all(new Set(codes.map(code=>markRequests.get(code)).filter(Boolean)));
    return new Map(codes.map(code=>[code,marks.get(code)?.mark]));
  }
  function evaluate(account,date,archivedCloses){
    const frozen=reservations(account);
    const positions=Object.entries(account.positions).map(([code,{name,lots,lastPrice,dayTrade,fx}])=>{
      const archived=archivedCloses?.[code];
      const mark=archivedCloses?(archived&&{price:archived.price,time:archived.date,fx:archived.fx}):marks.get(code)?.mark;
      const preferred=mark&&mark.time.slice(0,10)<=date?mark:null;
      const price=preferred?.price??lastPrice;
      const summary=lotsSummary(lots,date,dayTrade);
      const reserved=frozen.shares.get(code)??0;
      return {code,name:preferred?.name??name,...summary,available:Math.max(0,summary.available-reserved),frozen:reserved,
        price,value:toCents(price*summary.quantity,code,preferred?.fx??fx),precision:precision(code),
        time:preferred?.time??null,estimated:!preferred||(!archivedCloses&&(now()-marks.get(code).fetchedAt>90000||
          isUS(code)&&us.clock(now()).session==='open'&&!!us.unavailable(mark,now())))};
    });
    const marketValue=positions.reduce((sum,position)=>sum+position.value,0);
    return {positions,marketValue,assets:account.cash+marketValue,frozenCash:frozen.cash,
      availableCash:account.cash-frozen.cash,estimated:positions.some(position=>position.estimated)};
  }
  function accountDetails(account,valuation){
    return {cash:account.cash,...valuation,returnPercent:100*(valuation.assets-INITIAL_CASH)/INITIAL_CASH,
      pendingOrders:account.orders.filter(order=>order.status==='working').reverse(),
      orders:account.orders.slice(-50).reverse()};
  }
  function orderReply(reqUser,order,season,res){
    const current=activeStore();
    const account=current.season.start===season?current.accounts.get(reqUser.id):null;
    return json(res,200,{order,season,account:account?accountDetails(account,evaluate(account,shanghaiNow(now()).date)):null});
  }
  function standings(accounts,user,date,{closes,onlyTraded=false,excludedMembers}={}){
    const valued=accounts.map(account=>({account,valuation:evaluate(account,date,closes)}));
    const entries=onlyTraded?valued.filter(({account})=>!excludedMembers?.has(account.id)&&hasTraded(account)):valued;
    const leaderboard=rankLeaderboard(entries.map(({account,valuation})=>({
      name:account.username,assets:valuation.assets,estimated:valuation.estimated,own:account.id===user.id,
      returnPercent:100*(valuation.assets-INITIAL_CASH)/INITIAL_CASH
    })));
    const own=valued.find(item=>item.account.id===user.id);
    return {leaderboard,account:own?accountDetails(own.account,own.valuation):null};
  }

  async function readPortfolio(username,season,rankedOnly=false){
    const current=activeStore();
    const changed=()=>({status:409,body:{error:'赛季或参赛状态已更新，请刷新榜单'}});
    if(current.season.start!==season)return changed();
    const account=eligibleAccounts(current).find(row=>row.username===username);
    if(!account||rankedOnly&&!hasTraded(account))return {status:404,body:{error:'没有找到该参赛者'}};
    await updateMarks(Object.keys(account.positions));
    const latest=activeStore(),positionOwner=latest.accounts.get(account.id);
    if(!positionOwner||!canAccess(positionOwner)||latest.season.start!==season)return changed();
    const value=evaluate(positionOwner,shanghaiNow(now()).date);
    const pnl=(marketValue,cost)=>{
      const gain=marketValue-cost;
      return {pnl:gain,pnlPercent:cost>0?100*gain/cost:null};
    };
    const positions=value.positions.map(({code,name,quantity,price,precision,value:marketValue,cost,time,estimated})=>({
      code,name,quantity,price,precision,marketValue,time,estimated,...pnl(marketValue,cost),
      weight:value.assets>0?100*marketValue/value.assets:0,
    })).sort((a,b)=>b.marketValue-a.marketValue);
    const cost=value.positions.reduce((sum,position)=>sum+position.cost,0);
    return {status:200,body:{name:positionOwner.username,season:latest.season,positions,summary:pnl(value.marketValue,cost)}};
  }

  async function readPrimaryBook(code,execution=false){
    const raw=await readBook(code,execution).catch(()=>'');
    const book=parseOrderBook(raw,code);
    const time=now();
    if(book?.status&&freshMarketData(book,time,shanghaiNow(time).date)&&book.time>=(recentPrimaryBooks.get(code)?.time??'')){
      recentPrimaryBooks.delete(code);
      if(recentPrimaryBooks.size>=256)recentPrimaryBooks.delete(recentPrimaryBooks.keys().next().value);
      recentPrimaryBooks.set(code,book);
    }
    return book;
  }

  function executionBook(code,primary,backup,time,date,calendar){
    const observed=recentPrimaryBooks.get(code);
    // A recent explicit restriction remains authoritative if the current read is unavailable or older.
    if(observed&&observed.status!=='00'&&freshMarketData(observed,time,date)&&(!primary?.status||observed.time>=primary.time))
      return observed;
    if(primary?.status&&freshMarketData(primary,time,date))return primary;
    return validBackupBook(backup,time,date,calendar)?backup:primary;
  }

  async function readOrderMarket(code,limit,date,calendar){
    if(foreign(code)){
      const loaded=await marketMarks([code],true);
      return {mark:loaded.get(code)};
    }
    const primaryRequest=readPrimaryBook(code,true);
    const warmed=recentPrimaryBooks.get(code);
    const hasWarmNormalPrimary=Boolean(warmed&&warmed.status==='00'&&freshMarketData(warmed,now(),date));
    const graceMs=hasWarmNormalPrimary?WARMED_PRIMARY_BOOK_GRACE_MS:PRIMARY_BOOK_GRACE_MS;
    let timer;
    const grace=new Promise(resolve=>{timer=setTimeout(resolve,graceMs);});
    try{
      const [raw,category]=await Promise.all([readQuotes([code],true).catch(()=>''),categoryFor(code)]);
      const backups=new Map(),mark=parseMarks(raw,backups).get(code),backup=backups.get(code);
      const time=now();
      const canUseBackup=validBackupBook(backup,time,date,calendar)&&!validateMarket(limit,mark,backup,time);
      // Keep the normal wait when the alternate book cannot support this order.
      const primary=await (canUseBackup?Promise.race([primaryRequest,grace]):primaryRequest);
      return {mark,backup,primary,category};
    }finally{
      clearTimeout(timer);
    }
  }

  async function matchWorkingOrders(){
    const current=activeStore(), local=shanghaiNow(now());
    const working=eligibleAccounts(current).flatMap(account=>account.orders.filter(order=>order.status==='working'));
    if(!working.length)return;
    const calendar=working.some(order=>!foreign(order.code))?await calendarFor(local.date):null;
    const codes=[...new Set(working.map(order=>order.code))].filter(code=>marketSession(code,local,calendar)==='open');
    for(let i=0;i<codes.length;i+=4){
      const group=codes.slice(i,i+4);
      const backups=new Map();
      const [loaded,books]=await Promise.all([
        marketMarks(group,false,backups),Promise.all(group.map(code=>foreign(code)?null:readPrimaryBook(code))),
      ]);
      const time=now(), end=shanghaiNow(time);
      if(end.date!==local.date&&!group.some(isUS))return;
      const latest=activeStore();
      if(latest.season.start!==current.season.start)return;
      const accounts=new Map(latest.accounts);
      let changed=false;
      for(const [index,code] of group.entries()){
        if((end.date!==local.date&&!isUS(code))||marketSession(code,end,calendar)!=='open')continue;
        const mark=loaded.get(code),book=foreign(code)?foreignBook(code,mark):executionBook(code,books[index],backups.get(code),time,end.date,calendar);
        if(!mark||!book)continue;
        for(const [id,initial] of accounts){
          if(!canAccess(initial))continue;
          let account=initial;
          const orders=account.orders.filter(order=>order.status==='working'&&order.code===code&&(isUS(code)?order.usDate===us.clock(time).date&&(order.usPhase??'regular')===mark.phase:order.day===end.date))
            .sort((a,b)=>a.side.localeCompare(b.side)||(a.side==='buy'?b.limit-a.limit:a.limit-b.limit));
          for(const order of orders){
            if(mark.reduceOnly&&order.side!=='sell')continue;
            if((isHK(code)&&order.lot!==mark.lot)||book.time<order.time||validateMarket(order.limit,mark,book,time))continue;
            try{
              const outcome=applyTrade(account,order,mark,book,time);
              if(outcome)account=outcome.updated;
            }catch(error){
              if(error.status!==409)throw error;
            }
          }
          if(account!==initial){
            accounts.set(id,account);
            changed=true;
          }
        }
        if(mark.time>=(marks.get(code)?.mark.time??''))setMark(code,{mark,fetchedAt:time});
      }
      if(changed)saveStore({...latest,accounts});
    }
  }
  async function boardSnapshot(quick=false){
    const local=shanghaiNow(now()),current=activeStore();
    const codes=[...new Set(eligibleAccounts(current).flatMap(account=>Object.keys(account.positions)))].sort();
    const calendar=quick?calendars.get(local.date.slice(0,4)):
      (await Promise.all([calendarFor(local.date),updateMarks(codes)]))[0];
    const latest=activeStore();
    const seasons=Object.values(latest.archives).map(record=>record.season).sort((a,b)=>b.start.localeCompare(a.start));
    const ny=us.clock(localEpoch(local));
    return {initialCash:INITIAL_CASH,date:local.date,session:sessionAt(local,calendar),hkSession:hk.session(local),
      usSession:ny.session,usPhase:ny.phase,usPhaseEnd:ny.phase?hhmm(us.phaseEnd(ny.date,ny.phase)):null,season:latest.season,seasons,
      ...(quick?{refreshPending:!calendar||codes.some(needsMark)}:{}),
      accounts:eligibleAccounts(latest)};
  }
  function combineStandings(paperRows,competitionRows){
    return rankLeaderboard([
      ...paperRows.map(row=>({...row,source:'paper'})),
      ...competitionRows.map(row=>({...row,source:'competition'})),
    ]);
  }

  async function snapshot(user,quick=false){
    const [{accounts,...board},competition]=await Promise.all([
      boardSnapshot(quick),competitionLeaderboard?.(user,quick).catch(error=>{
        console.error('[模拟盘综合榜]',error?.code||error?.name);
        return null;
      })
    ]);
    if(!competitionLeaderboard)return {...board,...standings(accounts,user,board.date)};
    const leaderboardComplete=competition?.season.start===board.season.start;
    const members=leaderboardComplete?competition.memberIds:undefined;
    const {account,leaderboard}=standings(accounts,user,board.date,{onlyTraded:true,excludedMembers:members});
    const seasons=new Map(board.seasons.map(season=>[season.start,season]));
    for(const season of competition?.seasons??[]){
      if(season.start<board.season.start)seasons.set(season.start,season);
    }
    return {...board,account,leaderboardComplete,competitionMember:members?.has(user.id)??false,
      seasons:[...seasons.values()].sort((a,b)=>b.start.localeCompare(a.start)),
      leaderboard:leaderboardComplete?combineStandings(leaderboard,competition.leaderboard):[],
      ...(quick?{refreshPending:board.refreshPending||!leaderboardComplete||competition.refreshPending}:{})};
  }
  async function recordEquity(local){
    const current=activeStore();
    const participants=eligibleAccounts(current);
    const firstBuy=firstEquityBuy(participants);
    if(!firstBuy)return;
    const calendar=await calendarFor(local.date);
    const times=[],hasHK=includesMarket(participants,isHK),hasUS=includesMarket(participants,isUS);
    for(let day=Date.parse(firstBuy.slice(0,10));day<=Date.parse(local.date);day+=86400000){
      const date=new Date(day).toISOString().slice(0,10);
      const mainland=tradingDay(date,calendar)===true;
      const minutes=new Set(mainland?EQUITY_MINUTES:[]);
      if(hasHK&&hk.session({date,minutes:600})==='open')
        for(const minute of hkMinutes)if(minute<=hk.end(date))minutes.add(minute);
      if(hasUS){
        // Include both the morning tail of yesterday's NY session and tonight's open.
        for(const hour of [0,22]){
          const ny=us.clock(localEpoch({date,minutes:hour*60}));
          const start=hour*60-ny.minutes+us.sessionStart(ny.date);
          if(us.clock(localEpoch({date,minutes:start})).session!=='open')continue;
          for(let m=Math.max(0,start);m<=Math.min(1439,hour*60-ny.minutes+us.lateEnd(ny.date));m++)minutes.add(m);
        }
      }
      for(const minute of [...minutes].sort((a,b)=>a-b)){
        const time=date+' '+hhmm(minute);
        if(time+':00'>=firstBuy&&(date<local.date||minute<local.minutes))times.push(time);
      }
    }
    const equity=current.equity??{};
    const pending=participants.map(account=>({
      id:account.id,rows:equityAtTimes(account,times.filter(time=>
        (!account.joinedAt||account.joinedAt<=time+':00')&&!Object.hasOwn(equity[time]??{},account.id))),
    })).filter(account=>account.rows.length);
    if(!pending.length)return;
    const codes=[...new Set(pending.flatMap(({rows})=>rows.flatMap(row=>row.positions.map(([code])=>code))))];
    const prices=new Map();
    for(let i=0;i<codes.length;i+=6){
      await Promise.all(codes.slice(i,i+6).map(async code=>{
        const result=await readTape(code).catch(()=>null);
        if(!result?.days)return;
        const tape=new Map(result.days.flatMap(({date,points})=>
          points.map(([time,price])=>[isUS(code)?us.toBeijing(us.tapeDate(date,time)+' '+time+':00').slice(0,16):date+' '+time,priceTicks(price,code)])));
        if(hasHK||hasUS){
          // Freeze only a closed market. Do not fill missing live minutes with future prices.
          const sorted=[...tape.keys()].sort();
          let cursor=0,prior;
          for(const time of times){
            while(cursor<sorted.length&&sorted[cursor]<=time)prior=tape.get(sorted[cursor++]);
            const date=time.slice(0,10),minutes=Number(time.slice(11,13))*60+Number(time.slice(14));
            if(prior&&!tape.has(time)&&marketSession(code,{date,minutes},calendar)!=='open')tape.set(time,prior);
          }
        }
        prices.set(code,tape);
      }));
    }
    const latest=activeStore();
    if(latest.season.start!==current.season.start)return;
    const next={...(latest.equity??{})};
    let changed=false;
    for(const {id,rows} of pending){
      const account=latest.accounts.get(id);
      if(!account||!canAccess(account))continue;
      for(const {time,cash,fx,usd,positions} of rows){
        let assets=cash,priced=true;
        for(const [code,quantity] of positions){
          const quote=prices.get(code)?.get(time);
          if(quantity<0||!quote){priced=false;break;}
          assets+=toCents(quote*quantity,code,isUS(code)?usd:fx);
        }
        if(!priced)continue;
        next[time]={...next[time],[id]:assets};
        changed=true;
      }
    }
    if(changed)saveStore({...latest,equity:next});
  }
  function scheduleEquity(){
    if(!readTape||recording)return recording;
    const currentTime=now(),local=shanghaiNow(currentTime);
    const recordingWindow=local.minutes>=570&&local.minutes<=725||local.minutes>=780&&local.minutes<=965;
    if(currentTime-lastEquityCheck<(recordingWindow?25000:180000))return;
    lastEquityCheck=currentTime;
    recording=recordEquity(local).finally(()=>{recording=null;});
    return recording;
  }
  async function closingPrices(accounts,end){
    const needed=new Map();
    for(const account of accounts)for(const [code,{lots}] of Object.entries(account.positions)){
      const latest=lots.at(-1)?.usDate??lots.at(-1)?.day;
      if(latest>(needed.get(code)??''))needed.set(code,latest);
    }
    const targets=[...needed],quotes=[];
    for(let i=0;i<targets.length;i+=4){
      const batch=await Promise.all(targets.slice(i,i+4).map(async ([code,day])=>{
        const close=await readClose(code,end,precision(code)).catch(()=>null);
        return [code,close&&(!foreign(code)||Number.isFinite(close.fx)&&close.fx>0)&&close.date>=day&&close.date<=end&&Number.isSafeInteger(close.price)&&close.price>0?close:null];
      }));
      quotes.push(...batch);
    }
    return quotes.some(([,value])=>!value)?null:Object.fromEntries(quotes);
  }

  async function closeSeason(key){
    const current=getStore().archives[key];
    if(!current||current.closes)return current;
    if(settlements.has(key))return settlements.get(key);
    const task=(async()=>{
      const closes=await closingPrices(current.accounts,current.season.end);
      const store=getStore(),latest=store.archives[key];
      if(!latest||!closes)return latest;
      const closed={...latest,closes};
      saveStore({...store,archives:{...store.archives,[key]:closed}});
      return closed;
    })().finally(()=>settlements.delete(key));
    settlements.set(key,task);
    return task;
  }

  function readSeasons(){
    const current=activeStore(), {season,archives}=current;
    return {...archives,[season.start]:{season,accounts:eligibleAccounts(current)}};
  }

  async function settleWeeklyRewards(wallet){
    const paper=readSeasons(),competition=competitionSeasons();
    for(const start of Object.keys({...paper,...competition}).sort()){
      const fridayClose=Date.parse(start+'T15:20:00+08:00')+4*86400000;
      // A participant can still enter the US market after Friday's mainland close.
      const awardAfter=start>='2026-12-14'?fridayClose+18*3600000:fridayClose;
      if(start<FIRST_REWARD_SEASON||now()<awardAfter||wallet.hasSimulationAward(start))continue;
      const contestAccounts=competition[start]?.accounts??[];
      const members=new Set(contestAccounts.map(account=>account.id));
      const entries=[...contestAccounts,...(paper[start]?.accounts??[]).filter(account=>!members.has(account.id))]
        .filter(hasTraded);
      const {end}=(paper[start]??competition[start]).season;
      const closes=await closingPrices(entries,end);
      if(!closes)continue;
      const standings=rankLeaderboard(entries.map(account=>({id:account.id,name:account.username,
        assets:evaluate(account,end,closes).assets})));
      wallet.awardSimulationWeek(start,standings.filter(row=>row.rank===1).map(row=>row.id));
    }
  }

  async function route(req,res){
    const user=userFor(req);
    if(!user)return json(res,401,{error:'请先登录金融账号'});
    if(!canAccess(user))return json(res,404,{error:'接口不存在'});
    const url=new URL(req.url,'http://localhost');
    if(url.pathname!==pathPrefix&&!url.pathname.startsWith(pathPrefix+'/'))return json(res,404,{error:'接口不存在'});
    const suffix=url.pathname.slice(pathPrefix.length);
    if(!suffix&&req.method==='GET')return json(res,200,await snapshot(user,url.searchParams.get('quick')==='1'));
    if(suffix==='/equity'&&readTape&&req.method==='GET'){
      const current=activeStore(),key=url.searchParams.get('season')??current.season.start;
      const record=key===current.season.start?current:current.archives[key];
      if(!record?.season)return json(res,404,{error:'没有找到该赛季'});
      const accounts=(record===current?eligibleAccounts(current):[...record.accounts])
        .sort((a,b)=>nameOrder.compare(a.username,b.username));
      const firstBuy=firstEquityBuy(accounts);
      const equity=record.equity??{};
      const timestamps=Object.keys(equity).sort();
      const dates=[...new Set(timestamps.map(time=>time.slice(0,10)))];
      const denseDates=new Set(timestamps.filter(time=>!EQUITY_LEGACY_TIMES.includes(time.slice(11))).map(time=>time.slice(0,10)));
      const timeline=includesMarket(accounts,foreign)?timestamps:dates.flatMap(date=>(denseDates.has(date)?EQUITY_TIMES:EQUITY_LEGACY_TIMES)
        .map(hhmm=>date+' '+hhmm)
        .filter(time=>time+':00'>=firstBuy&&time<=timestamps.at(-1)));
      const points=firstBuy===null?[]:timeline
        .map(time=>[time,...accounts.map(account=>equity[time]?.[account.id]??null)]);
      return json(res,200,{season:record.season,initialCash:INITIAL_CASH,players:accounts.map(account=>account.username),
        hasBuys:firstBuy!==null,points});
    }
    if(suffix==='/fills'&&req.method==='GET'){
      const code=stockCode(url.searchParams.get('code'));
      if(!code)return json(res,400,{error:'请输入 A 股、场内 ETF、港股或美股代码'});
      const {accounts,archives}=activeStore();
      const entries=[accounts.get(user.id),...Object.values(archives).map(season=>season.accounts.find(row=>row.id===user.id))];
      const fills=entries.flatMap(account=>(account?.orders??[]).flatMap(order=>{
        if(order.code!==code||!order.filled)return [];
        return order.fills.map(fill=>({
          side:order.side,quantity:fill.quantity,price:fill.price,
          ...(order.usPhase==='night'?{usDate:order.usDate}:{}),
          // Older orders recorded the book's timestamp for each fill and the local submission time.
          time:isUS(code)?us.eastern(us.epoch(fillTime(order,fill))):fillTime(order,fill)
        }));
      })).sort((a,b)=>a.time.localeCompare(b.time));
      return json(res,200,{code,priceDecimals:precision(code),fills});
    }
    if(suffix==='/history'&&req.method==='GET'){
      const key=url.searchParams.get('season');
      if(!key||!/^\d{4}-\d{2}-\d{2}$/.test(key))return json(res,404,{error:'没有找到该赛季'});
      activeStore();
      const [archived,contest]=await Promise.all([closeSeason(key),competitionLeaderboard?.(user,false,key)]);
      if(!archived&&!contest)return json(res,404,{error:'没有找到该赛季'});
      const season=archived?.season??contest.season;
      const own=archived?.accounts.find(account=>account.id===user.id);
      const settled=(!archived||!!archived.closes)&&(!contest||contest.settled);
      let leaderboard=[];
      if(settled){
        const rows=standings(archived?.accounts??[],user,season.end,{
          closes:archived?.closes,onlyTraded:!!competitionLeaderboard,excludedMembers:contest?.memberIds,
        }).leaderboard;
        leaderboard=competitionLeaderboard?combineStandings(rows,contest?.leaderboard??[]):rows;
      }
      return json(res,200,{season,settled,leaderboard,orders:own?.orders.slice(-50).reverse()??[]});
    }
    if(suffix==='/join'&&req.method==='POST'){
      enroll(user);
      return json(res,200,await snapshot(user));
    }
    if(suffix==='/portfolio'&&req.method==='GET'){
      const current=activeStore();
      if(!current.accounts.has(user.id))return json(res,403,{error:'报名后可以查看参赛者持仓'});
      const username=url.searchParams.get('name'),source=url.searchParams.get('source');
      const contestMember=source===null&&competitionPortfolio&&competitionSeasons?.()[current.season.start]?.accounts
        .some(account=>account.username===username);
      const lookup=source==='competition'||contestMember?competitionPortfolio:source===null?readPortfolio:null;
      if(!lookup)return json(res,404,{error:'没有找到该参赛者'});
      const result=await lookup(username,current.season.start);
      const latest=activeStore();
      if(userFor(req)?.id!==user.id||!canAccess(user)||!latest.accounts.has(user.id))return json(res,403,{error:'请重新登录或报名'});
      if(latest.season.start!==current.season.start)return json(res,409,{error:'赛季已更新，请刷新榜单'});
      return json(res,result.status,result.body);
    }
    if(suffix==='/quote'&&req.method==='GET'){
      const code=stockCode(url.searchParams.get('code'));
      if(!code)return json(res,400,{error:'请输入 A 股、场内 ETF、港股或美股代码'});
      // 查行情时异步预热主盘口，提交委托时无需再干等慢盘口首次返回
      if(!foreign(code))void readPrimaryBook(code).catch(()=>{});
      const [marks,category]=await Promise.all([updateMarks([code]),categoryFor(code)]);
      const quote=marks.get(code);
      if(isUS(code)){
        if(!quote)return json(res,404,{error:'未查到美股正股或美元汇率，请检查股票代码'});
        if(quote.reduceOnly&&!(url.searchParams.get('closing')==='1'&&
          activeStore().accounts.get(user.id)?.positions[code]))
          return json(res,422,{error:'美股仅支持正股，不支持 ETF 等其他产品'});
        const time=now(),unavailable=us.unavailable(quote,time);
        return json(res,200,{...quote,board:us.board,precision:2,unavailable,
          canQueue:!!unavailable&&us.canQueueNight(quote,time)});
      }
      if(!quote)return json(res,404,{error:isHK(code)?'仅支持港元正股，请检查股票代码、手数或汇率':'暂未查到该证券的有效行情'});
      if(isHK(code))return json(res,200,{...quote,board:hk.board(quote.lot),spreads:hk.spreads,precision:3});
      const confirmed=etfDayTrade(category,quote.name);
      const held=activeStore().accounts.get(user.id)?.positions[code];
      return json(res,200,{...quote,board:boardFor(code),precision:precision(code),
        dayTrade:isEtf(code)?confirmed??held?.dayTrade??null:false});
    }
    if(suffix==='/orders/cancel'&&req.method==='POST'){
      const body=await readBody(req,4096,'撤单数据过大');
      if(userFor(req)?.id!==user.id)return json(res,401,{error:'登录已失效'});
      if(!canAccess(user))return json(res,404,{error:'接口不存在'});
      const active=activeStore();
      if(body?.season!==active.season.start)return json(res,409,{error:'赛季已更换，请刷新委托列表'});
      const account=active.accounts.get(user.id);
      const order=account?.orders.find(row=>row.id===body?.id);
      if(!order)return json(res,404,{error:'找不到这笔委托'});
      if(order.status==='cancelled')return orderReply(user,order,active.season.start,res);
      if(order.status!=='working')return json(res,409,{error:'这笔委托已结束，请刷新列表'});
      const cancelled={...order,status:'cancelled'};
      save({...account,orders:account.orders.map(row=>row===order?cancelled:row)});
      return orderReply(user,cancelled,active.season.start,res);
    }
    if(suffix!=='/orders'||req.method!=='POST')return json(res,404,{error:'接口不存在'});
    const body=await readBody(req,4096,'委托数据过大');
    const code=stockCode(body?.code),side=body?.side,quantity=body?.quantity,id=body?.id;
    const timeInForce=body?.timeInForce??'immediate';
    const decimals=precision(code);
    const limit=RegExp('^\\d{1,6}(?:\\.\\d{1,'+decimals+'})?$').test(String(body?.limit??''))?priceTicks(body.limit,code):null;
    if(!code||!['buy','sell'].includes(side)||!['immediate','day'].includes(timeInForce)||!Number.isSafeInteger(quantity)||quantity<=0||
       quantity>(isHK(code)?300000000:boardFor(code).maximum)||!limit||typeof id!=='string'||!/^[a-z0-9-]{20,64}$/i.test(id))
      return json(res,400,{error:`请检查证券代码、数量和限价（最多 ${decimals} 位小数）`});
    if(!canAccess(user))return json(res,404,{error:'接口不存在'});
    const active=activeStore(),season=body?.season;
    if(season!==active.season.start){
      const archived=typeof season==='string'&&Object.hasOwn(active.archives,season)?active.archives[season]:null;
      const previous=archived?.accounts.find(account=>account.id===user.id)?.orders.find(order=>order.id===id);
      return previous?replyReplay(previous):json(res,409,{error:'赛季已更换，请刷新后再下单'});
    }
    const account=active.accounts.get(user.id);
    if(!account)return json(res,409,{error:'请先报名参赛'});
    const previous=account.orders.find(order=>order.id===id);
    if(previous)return replyReplay(previous);
    const local=shanghaiNow(now()),calendar=foreign(code)?null:await calendarFor(local.date);
    const ny=isUS(code)?us.clock(localEpoch(local)):null;
    if(ny&&!ny.phase)return json(res,409,{error:'当前不在美股交易时段'});
    if(ny&&body.usPhase!==undefined&&body.usPhase!==ny.phase)return json(res,409,{error:'美股交易时段已切换，请刷新报价'});
    if(isHK(code)&&hk.session(local)!=='open')return json(res,409,{error:'当前不在港股连续交易时段'});
    if(marketSession(code,shanghaiNow(now()),calendar)!=='open')return json(res,409,{error:`当前不是${name}交易时段`});
    const {mark,backup,primary,category}=await readOrderMarket(code,limit,local.date,calendar);
    if(userFor(req)?.id!==user.id)return json(res,401,{error:'登录已失效'});
    if(!canAccess(user))return json(res,404,{error:'接口不存在'});
    // Read the balance again after the network requests. Validation and the atomic write are synchronous.
    const time=now(),end=shanghaiNow(time);
    if((ny?us.clock(time).date!==ny.date||us.clock(time).phase!==ny.phase:end.date!==local.date)||marketSession(code,end,calendar)!=='open')return json(res,409,{error:'本交易时段已结束'});
    const latest=activeStore();
    if(latest.season.start!==season)return json(res,409,{error:'赛季已更换，请刷新后再下单'});
    const current=latest.accounts.get(user.id);
    if(!current)return json(res,409,{error:'请先报名参赛'});
    const replay=current.orders.find(order=>order.id===id);
    if(replay)return replyReplay(replay);
    const book=foreign(code)?foreignBook(code,mark):executionBook(code,primary,backup,time,end.date,calendar);
    if(isUS(code)&&!mark)return json(res,409,{error:'美股行情或美元汇率暂不可用'});
    if(isHK(code)&&!mark)return json(res,409,{error:'港股行情、手数或汇率暂不可用'});
    if(mark&&isEtf(code))mark.dayTrade=etfDayTrade(category,mark.name);
    const order={id,code,side,quantity,limit,timeInForce};
    const queueOnly=isUS(code)&&timeInForce==='day'&&us.canQueueNight(mark,time)&&!!us.unavailable(mark,time);
    const error=validateTrade(current,order,mark,book,time,queueOnly);
    if(error)return json(res,409,{error});
    let outcome;
    try{outcome=applyTrade(current,order,mark,queueOnly?null:book,time);}catch(error){
      if(error.status===409)return json(res,409,{error:error.message});
      throw error;
    }
    save(outcome.updated);
    if(mark.time>=(marks.get(code)?.mark.time??''))setMark(code,{mark,fetchedAt:time});
    return orderReply(user,outcome.record,season,res);

    function replyReplay(saved){
      if(saved.code!==code||saved.side!==side||saved.quantity!==quantity||saved.limit!==limit||
        (saved.timeInForce??'immediate')!==timeInForce)
        return json(res,409,{error:'委托编号已使用，请重新提交'});
      return orderReply(user,saved,season,res);
    }
  }
  function categoryFor(code){
    if(!isEtf(code))return null;
    const cached=etfCategories.get(code);
    if(cached&&cached.until>now())return cached.value;
    if(etfCategoryRequests.has(code))return etfCategoryRequests.get(code);
    const task=Promise.resolve(loadEtfCategory(code))
      .then(value=>{
        if(value){
          if(etfCategories.size>=256)etfCategories.delete(etfCategories.keys().next().value);
          etfCategories.set(code,{value,until:now()+ETF_CATEGORY_TTL_MS});
        }
        return value;
      })
      .catch(()=>null)
      .finally(()=>{etfCategoryRequests.delete(code);});
    etfCategoryRequests.set(code,task);
    return task;
  }
  route.tick=()=>{
    matching??=matchWorkingOrders().finally(()=>{matching=null;});
    return matching;
  };
  route.recordEquity=scheduleEquity;
  route.readSeasons=readSeasons;
  route.enroll=enroll;
  route.tradedThisWeek=()=>{
    const current=getStore();
    if(current.season.start!==weekFor(shanghaiNow(now()).date).start)return 0;
    return eligibleAccounts(current).filter(hasTraded).length;
  };
  if(competitionSeasons)route.settleWeeklyRewards=wallet=>{
    rewarding??=settleWeeklyRewards(wallet).finally(()=>{rewarding=null;});
    return rewarding;
  };
  route.readLeaderboard=async(user,quick,archiveKey)=>{
    if(archiveKey){
      activeStore();
      const archive=await closeSeason(archiveKey);
      if(!archive)return null;
      const {season,accounts,closes}=archive;
      const leaderboard=closes?standings(accounts,user,season.end,{closes,onlyTraded:true}).leaderboard:[];
      return {season,settled:!!closes,leaderboard,memberIds:new Set(accounts.map(account=>account.id))};
    }
    const {season,date,accounts,seasons,refreshPending}=await boardSnapshot(quick);
    const {leaderboard}=standings(accounts,user,date,{onlyTraded:true});
    return {season,seasons,leaderboard,refreshPending,memberIds:new Set(accounts.map(account=>account.id))};
  };
  route.readRankedPortfolio=(username,season)=>readPortfolio(username,season,true);
  route.purgeUser=id=>{
    const current=getStore();
    const accounts=new Map(current.accounts),removed=accounts.delete(id),archives={...current.archives};
    function withoutPlayer(equity){
      if(!equity)return equity;
      return Object.fromEntries(Object.entries(equity).flatMap(([time,{[id]:discarded,...values}])=>
        Object.keys(values).length?[[time,values]]:[]));
    }
    let changed=removed;
    for(const [key,archive] of Object.entries(archives)){
      const remaining=archive.accounts.filter(account=>account.id!==id);
      if(remaining.length===archive.accounts.length)continue;
      changed=true;
      if(remaining.length)archives[key]={...archive,accounts:remaining,equity:withoutPlayer(archive.equity)};
      else delete archives[key];
    }
    if(changed)saveStore({...current,accounts,archives,equity:withoutPlayer(current.equity)});
  };
  return route;
}

module.exports={createSimTrading,stockCode,boardFor,parseMarks,parseOrderBook,sessionAt,fees,weekFor};
