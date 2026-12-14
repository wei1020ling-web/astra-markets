'use strict';

const fs=require('node:fs'),path=require('node:path');
const {json,readBody}=require('./http');
const {matchSlugs,matchMarket,yesMarket,readMarkets,readQuotes,settleWallet,parlayPrice,MAX_PARLAY_LEGS}=require('../football-picks');

const BASE_CENTS=1_000_000;
const SIM_WEEKLY_PRIZE_CENTS=1_000_000;
const MIN_STAKE_CENTS=100;
const sides=['home','draw','away'];
const nbaSides=['home','away'];
const sportsTypes=['football','nba','f1'];
const validMatchId=id=>typeof id==='string'&&/^[1-9]\d{0,12}$/.test(id);
const validPrice=price=>typeof price==='number'&&price>0&&price<1;
const clientOrderId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const supportedLeagues=new Set(['all','700','740','730','720','710','775']);
const quoteLifetime=25_000;
const beijingDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
const rankNameOrder=new Intl.Collator('zh-CN-u-co-pinyin',{numeric:true,sensitivity:'base'});

function createPredictionWallet({dataDir,userFor,earnedCents,fixtures,nbaFixtures,f1Contest,f1Result,rankingUsers=()=>[],sendRankingAvatar,canUseSport=()=>true,now=Date.now,
  marketData=readMarkets,quoteData=readQuotes,matchResult=async()=>null}){
  const file=path.join(dataDir,'prediction-wallet.json');
  const feedFile=path.join(dataDir,'football-quote-feed.json');
  let saved,settling,settlingF1,providerRetryAt=0,feedCache=null;
  const sportsCache=new Map();
  const boards=new Map(),boardRequests=new Map();

  function beforeKickoff(offer){
    return offer.match.state==='scheduled'&&offer.match.timeConfirmed&&Date.parse(offer.match.kickoff)>now();
  }

  function offerOpen(offer,quotedAt){
    return now()-(offer.quotedAt??quotedAt)<quoteLifetime&&
      (offer.source!=='scoreboard'||now()<Date.parse(offer.match.kickoff));
  }

  function readFeed(){
    try{
      const stat=fs.statSync(feedFile);
      const signature=`${stat.mtimeMs}:${stat.size}`;
      let data;
      if(feedCache?.signature===signature){
        data=feedCache.data;
      }else{
        data=JSON.parse(fs.readFileSync(feedFile,'utf8'));
        feedCache={signature,data};
      }
      if(data?.version===1&&data.days&&Array.isArray(data.results)&&
          Number.isFinite(data.quotedAt)&&data.quotedAt<=now()+5000)return data;
    }catch{
      feedCache=null;
    }
    return null;
  }

  function load(){
    if(saved)return saved;
    try{saved=JSON.parse(fs.readFileSync(file,'utf8'));}
    catch(error){if(error.code!=='ENOENT')throw error;saved={version:1,users:{}};}
    if(saved?.version!==1||!saved.users||Array.isArray(saved.users))throw new Error('竞猜币账本格式不符');
    return saved;
  }

  function save(users,simulationAwards=load().simulationAwards??{}){
    const next={version:1,users,simulationAwards},temporary=file+'.tmp';
    fs.mkdirSync(dataDir,{recursive:true});
    try{
      fs.writeFileSync(temporary,JSON.stringify(next),{mode:0o600});
      fs.renameSync(temporary,file);
    }catch(error){fs.rmSync(temporary,{force:true});throw error;}
    saved=next;
    sportsCache.clear();
  }

  function forUser(id){
    const {users,simulationAwards={}}=load();
    const picks=users[id]?.picks??{};
    const sports=Object.values(picks).reduce((sum,pick)=>sum-pick.stake+(pick.payout??0),0);
    const weekly=Object.values(simulationAwards).reduce((sum,award)=>
      sum+(award.winnerIds.includes(id)?award.centsPerWinner:0),0);
    return {balance:BASE_CENTS+earnedCents(id)+sports+weekly,picks};
  }

  function hasSimulationAward(season){
    return Object.hasOwn(load().simulationAwards??{},season);
  }

  function awardSimulationWeek(season,winnerIds){
    if(hasSimulationAward(season))return;
    const ids=[...new Set(winnerIds)];
    if(ids.length){
      const registered=new Set(rankingUsers().map(user=>user.id));
      if(ids.some(id=>!registered.has(id)))return;
    }
    const {users,simulationAwards={}}=load();
    const award={winnerIds:ids,centsPerWinner:SIM_WEEKLY_PRIZE_CENTS,awardedAt:now()};
    save(users,{...simulationAwards,[season]:award});
  }
  function leaderboard(userId){
    const sorted=rankingUsers().map(({id,name,avatarUrl})=>{
      const {balance,picks}=forUser(id);
      const pendingStake=Object.values(picks).reduce((sum,pick)=>sum+(pick.payout===null?pick.stake:0),0);
      return {id,name,avatarUrl,balance:balance+pendingStake};
    }).sort((a,b)=>b.balance-a.balance||rankNameOrder.compare(a.name,b.name)||a.id.localeCompare(b.id));
    let rank=0;
    return sorted.map(({id,name,balance,avatarUrl},index)=>{
      if(index===0||balance!==sorted[index-1].balance)rank=index+1;
      return {rank,name,balance,own:id===userId,...(avatarUrl?{avatarUrl}:{})};
    });
  }
  function followOrder(pick,key,sport,today,at){
    if(sport==='f1')return null;
    const choices=sport==='nba'?nbaSides:sides;
    const legs=(pick.legs??[pick]).map(leg=>{
      const {date,side,match}=leg;
      const id=leg.matchId??(pick.legs?null:key);
      const kickoff=Date.parse(leg.kickoff);
      if(!validMatchId(id)||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<today||
          !choices.includes(side)||typeof match!=='string'||!match||leg.result||
          Number.isFinite(kickoff)&&kickoff<=at)return null;
      const league=sport==='nba'?'all':supportedLeagues.has(leg.league)?leg.league:'all';
      return {id,date,league,side,match};
    });
    if(!legs.length||legs.length>MAX_PARLAY_LEGS||legs.some(leg=>!leg))return null;
    return {sport,legs};
  }

  function sportsOverview(user){
    const sports=sportsTypes.filter(sport=>canUseSport(user,sport));
    const key=sports.join(',');
    const at=now(),cached=sportsCache.get(key);
    if(cached&&at<cached.expires)return cached.data;

    let netCents=0n,settled=0;
    const recent=[],leaders=[];
    const today=beijingDay.format(at);
    const {users}=load();
    for(const {id,name} of rankingUsers()){
      let profit=0n,count=0,hasWagers=false,latestOrder=null,latestAt=0;
      for(const [key,pick] of Object.entries(users[id]?.picks??{})){
        const sport=pick.sport??'football';
        if(!sports.includes(sport))continue;
        hasWagers=true;
        if(Number.isSafeInteger(pick.payout)&&Number.isSafeInteger(pick.stake)){
          const pnl=BigInt(pick.payout)-BigInt(pick.stake);
          netCents+=pnl;
          profit+=pnl;
          count++;
          settled++;
        }
        if(Number.isSafeInteger(pick.placedAt)&&pick.placedAt>0&&pick.placedAt<=at){
          recent.push({name,sport,pick});
          if(pick.payout===null&&pick.placedAt>=latestAt){
            const order=followOrder(pick,key,sport,today,at);
            if(order){latestOrder=order;latestAt=pick.placedAt;}
          }
        }
      }
      if(hasWagers)leaders.push({id,name,profit,count,order:latestOrder});
    }
    leaders.sort((a,b)=>a.profit===b.profit?b.count-a.count||rankNameOrder.compare(a.name,b.name):
      a.profit>b.profit?-1:1);
    recent.sort((a,b)=>b.pick.placedAt-a.pick.placedAt);
    const activity=recent.slice(0,24).map(({name,sport,pick})=>({
      name,sport,placedAt:pick.placedAt,stake:pick.stake,
      selections:(pick.legs??[pick]).map(({match,side,driverName})=>({match,side:driverName??side})),
    }));
    const data={netCents:netCents.toString(),settled,activity,leaders};
    if(sportsCache.size>=32){
      for(const [id,item] of sportsCache)if(item.expires<=at)sportsCache.delete(id);
      if(sportsCache.size>=32)sportsCache.delete(sportsCache.keys().next().value);
    }
    sportsCache.set(key,{expires:at+5000,data});
    return data;
  }

  function forSport(wallet,sport){
    return {...wallet,picks:Object.fromEntries(Object.entries(wallet.picks).filter(([,pick])=>(pick.sport??'football')===sport))};
  }

  async function nbaBoard(date){
    if(!nbaFixtures)return null;
    try{
      const schedule=await nbaFixtures(date);
      if(!schedule)return null;
      const quotedAt=now();
      const offers=Object.fromEntries(schedule.matches.filter(match=>
        match.state==='scheduled'&&match.timeConfirmed&&match.league==='nba'&&match.date===date&&
        Date.parse(match.kickoff)>quotedAt&&match.oddsObservedAt<=quotedAt&&
        match.prices?.length===2&&match.prices.every(price=>Number.isFinite(price)&&price>0&&price<1)
      ).map(match=>[match.id,{match,slug:'nba-'+match.id,source:'scoreboard',quotedAt:match.oddsObservedAt,
        options:match.prices.map(price=>({price,open:true}))}]));
      return {offers,quotedAt,available:true};
    }catch{return {offers:{},quotedAt:null,available:false};}
  }

  function purgeUser(id){
    const {users,simulationAwards={}}=load();
    const remainingAwards={...simulationAwards};
    let changed=Object.hasOwn(users,id);
    for(const [season,award] of Object.entries(simulationAwards)){
      if(!award.winnerIds.includes(id))continue;
      remainingAwards[season]={...award,winnerIds:award.winnerIds.filter(winner=>winner!==id)};
      changed=true;
    }
    if(!changed)return;
    const {[id]:removed,...remaining}=users;
    save(remaining,remainingAwards);
  }

  async function loadBoard(date,league,feed){
    const schedule=await fixtures(date).catch(()=>null);
    if(!schedule&&!feed)throw new Error('赛程暂不可用');
    const matchesLeague=match=>supportedLeagues.has(match.league)&&(league==='all'||match.league===league);
    const feedOffers=Object.fromEntries(Object.entries(feed?.days[date]??{})
      .filter(([,offer])=>matchesLeague(offer.match))
      .map(([id,offer])=>[id,{...offer,quotedAt:feed.quotedAt}]));
    if(!schedule)return {offers:feedOffers,quotedAt:feed.quotedAt,available:true};
    const matches=schedule.matches.filter(match=>matchesLeague(match)&&
      ['scheduled','live'].includes(match.state));
    const offers={};
    const quotedAt=now();
    for(const match of matches){
      const {id,kickoff,oddsObservedAt,prices}=match;
      if(match.state==='scheduled'&&match.timeConfirmed&&Date.parse(kickoff)>quotedAt&&
          quotedAt-oddsObservedAt>=0&&quotedAt-oddsObservedAt<90000&&
          prices?.length===3&&prices.every(price=>Number.isFinite(price)&&price>0&&price<1)){
        offers[id]={match,slug:'scoreboard-'+id,source:'scoreboard',
          options:prices.map(price=>({price,open:true}))};
      }else if(feedOffers[id]){
        offers[id]=feedOffers[id];
      }
    }
    if(!matches.length||Object.values(offers).some(offer=>offer.options.some(item=>item.open&&item.price))||
        feed?.days[date])return {offers,quotedAt,available:true};
    if(now()<providerRetryAt)return {offers,quotedAt:null,available:false};
    const slugs=[...new Set(matches.flatMap(match=>matchSlugs(match).map(item=>item.slug)))];
    const events=await marketData(slugs);
    const contracts=matches.flatMap(match=>{
      const market=matchMarket(match,events);
      return market?[{match,market}]:[];
    });
    const tokens=[...new Set(contracts.flatMap(({market})=>market.markets.filter(item=>item.open).map(item=>item.token)))];
    const quotes=await quoteData(tokens);
    const marketOffers=Object.fromEntries(contracts.map(({match,market})=>[match.id,{
      match,slug:market.slug,options:market.markets.map(item=>({...item,price:item.open?quotes.get(item.token)??null:null}))
    }]));
    return {offers:marketOffers,quotedAt:now(),available:true};
  }

  async function board(date,league){
    const today=beijingDay.format(now());
    const time=Date.parse(date);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(time)||
        new Date(time).toISOString().slice(0,10)!==date||Math.abs(time-Date.parse(today))>90*86400000||
        !supportedLeagues.has(league))return null;
    const key=date+'|'+league;
    const previous=boards.get(key);
    if(previous&&now()-previous.quotedAt<quoteLifetime)return previous;
    if(boardRequests.size>=5&&!boardRequests.has(key))return {offers:{},quotedAt:null,available:false};
    if(!boardRequests.has(key)){
      const currentFeed=readFeed();
      const feed=currentFeed?.days?.[date]&&now()-currentFeed.quotedAt<quoteLifetime?currentFeed:null;
      const pending=loadBoard(date,league,feed).then(result=>{
        if(result.available){
          for(const [id,value] of boards)if(now()-value.quotedAt>=quoteLifetime)boards.delete(id);
          boards.set(key,result);
        }
        return result;
      }).catch(()=>{
        providerRetryAt=now()+30_000;
        return {offers:{},quotedAt:null,available:false};
      }).finally(()=>boardRequests.delete(key));
      boardRequests.set(key,pending);
    }
    return boardRequests.get(key);
  }

  function parlayResult(leg,events,finished){
    if(leg.source==='scoreboard'){
      const result=finished.get(leg.league+':'+leg.matchId);
      if(!result||result.league!==leg.league)return null;
      if(['canceled','abandoned'].includes(result.state))return 'void';
      if(result.state!=='final'||result.score?.length!==2)return null;
      const [home,away]=result.score;
      if(leg.league==='nba'&&home===away)return null;
      const side=home===away?'draw':home>away?'home':'away';
      return side===leg.side?'won':'lost';
    }
    const event=events.get(leg.slug);
    const market=yesMarket(event?.markets?.find(row=>String(row.id)===leg.market));
    if(!market||market.token!==leg.token||market.payout===null)return null;
    return market.payout===1?'won':market.payout===0?'lost':'void';
  }

  function settleParlay(pick,events,finished,lossesOnly){
    const legs=pick.legs.map(leg=>{
      if(leg.result)return leg;
      const result=parlayResult(leg,events,finished);
      return result?{...leg,result}:leg;
    });
    if(legs.some(leg=>leg.result==='lost')){
      pick.legs=legs;
      pick.payout=0;
      return true;
    }
    if(lossesOnly||legs.every((leg,index)=>leg===pick.legs[index]))return false;
    pick.legs=legs;
    if(legs.every(leg=>leg.result)){
      const winners=legs.filter(leg=>leg.result==='won');
      pick.payout=Math.round(pick.stake/parlayPrice(winners));
      if(!winners.length)pick.refunded=true;
    }
    return true;
  }

  function applySettlements(events,finished,lossesOnly=false){
    const settledAt=now();
    let changed=false;
    const {users}=load(),next={...users};
    for(const [id,account] of Object.entries(users)){
      const pending=Object.entries(account.picks).filter(([,pick])=>
        pick.payout===null&&pick.sport!=='f1'&&(!lossesOnly||pick.legs));
      if(!pending.length)continue;
      const wallet={balance:0,picks:Object.fromEntries(pending.map(([order,pick])=>[order,{...pick}]))};
      let updated=!lossesOnly&&settleWallet(wallet,events);
      for(const [order,pick] of Object.entries(wallet.picks)){
        if(pick.payout!==null)continue;
        if(pick.legs){
          if(settleParlay(pick,events,finished,lossesOnly))updated=true;
          continue;
        }
        if(pick.source!=='scoreboard')continue;
        const result=finished.get(pick.league+':'+(pick.matchId??order));
        if(!result||result.league!==pick.league)continue;
        if(['canceled','abandoned'].includes(result.state)){
          pick.payout=pick.stake;
          pick.refunded=true;
        }else if(result.state==='final'&&result.score?.length===2){
          const [home,away]=result.score;
          if(pick.sport==='nba'&&home===away)continue;
          const side=home===away?'draw':home>away?'home':'away';
          pick.payout=side===pick.side?Math.round(pick.stake/pick.price):0;
        }else continue;
        updated=true;
      }
      if(updated){
        for(const pick of Object.values(wallet.picks)){
          if(pick.payout!==null)pick.settledAt=settledAt;
        }
        changed=true;
        next[id]={picks:{...account.picks,...wallet.picks}};
      }
    }
    if(changed)save(next);
  }

  function settleScoreWagers(){
    if(settling)return settling;
    const slugs=new Set(),matches=new Map();
    let hasParlays=false,hasRecordedLoss=false;
    for(const account of Object.values(load().users)){
      for(const [id,pick] of Object.entries(account.picks)){
        if(pick.payout!==null||pick.sport==='f1')continue;
        if(pick.legs){
          hasParlays=true;
          if(pick.legs.some(leg=>leg.result==='lost')){
            hasRecordedLoss=true;
            continue;
          }
        }
        for(const leg of pick.legs??[pick]){
          if(leg.result)continue;
          if(leg.source==='scoreboard'){
            const matchId=leg.matchId??id;
            if(now()>=Date.parse(leg.kickoff)+75*60000)matches.set(leg.league+':'+matchId,[leg.league,matchId]);
          }else{
            slugs.add(leg.slug);
          }
        }
      }
    }
    if(!slugs.size&&!matches.size&&!hasRecordedLoss)return;
    const feed=readFeed(),finished=new Map();
    let events=new Map((feed?.results??[]).map(event=>[event.slug,event]));
    const fetchMarkets=slugs.size&&!events.size&&
      (!feed||now()-feed.quotedAt>=quoteLifetime)&&now()>=providerRetryAt;
    settling=Promise.resolve().then(async ()=>{
      if(hasRecordedLoss||(hasParlays&&events.size))applySettlements(events,finished,true);
      const queries=[...matches].map(async ([key,[league,id]])=>{
        const result=await matchResult(league,id).catch(()=>null);
        if(!result)return;
        finished.set(key,result);
        // A final losing leg is enough to settle its ticket while other requests are still in flight.
        if(hasParlays&&result.state==='final')applySettlements(events,finished,true);
      });
      if(fetchMarkets){
        queries.push(marketData([...slugs]).then(result=>{
          events=result;
          if(hasParlays&&events.size)applySettlements(events,finished,true);
        }).catch(()=>{providerRetryAt=now()+30_000;}));
      }
      await Promise.allSettled(queries);
      applySettlements(events,finished);
    }).catch(()=>{
      providerRetryAt=now()+30_000;
    }).finally(()=>{settling=null;});
    return settling;
  }

  function pendingRacePicks(raceId){
    return Object.entries(load().users).flatMap(([id,account])=>Object.entries(account.picks).flatMap(([orderId,pick])=>
      pick.sport==='f1'&&pick.payout===null&&(!raceId||pick.raceId===raceId)?[{id,orderId,pick}]:[]));
  }

  function settleRace(raceId,result){
    const pending=pendingRacePicks(raceId);
    if(!pending.length)return;
    const winners=pending.filter(({pick})=>!result.void&&pick.driverId===result.winnerId);
    const refunded=!winners.length;
    const payouts=new Map();
    if(!refunded){
      const pool=pending.reduce((sum,{pick})=>sum+BigInt(pick.stake),0n);
      const total=winners.reduce((sum,{pick})=>sum+BigInt(pick.stake),0n);
      const shares=winners.map(entry=>{
        const amount=pool*BigInt(entry.pick.stake);
        return {entry,payout:amount/total,remainder:amount%total};
      }).sort((a,b)=>a.remainder===b.remainder?a.entry.pick.placedAt-b.entry.pick.placedAt||
        a.entry.id.localeCompare(b.entry.id):a.remainder>b.remainder?-1:1);
      const remaining=pool-shares.reduce((sum,share)=>sum+share.payout,0n);
      shares.forEach(({entry,payout},index)=>payouts.set(entry,Number(payout+(index<Number(remaining)?1n:0n))));
    }
    const users={...load().users},settledAt=now();
    for(const entry of pending){
      const {id,orderId,pick}=entry;
      users[id]={...users[id],picks:{...users[id].picks,[orderId]:{...pick,settledAt,refunded,
        payout:refunded?pick.stake:payouts.get(entry)??0, winnerName:result.winnerName??null}}};
    }
    save(users);
  }

  function settleRaceWagers(){
    if(settlingF1)return settlingF1;
    if(!f1Result)return;
    const due=new Map(pendingRacePicks().filter(({pick})=>now()>=pick.startsAt+75*60_000)
      .map(({pick})=>[pick.raceId,pick]));
    if(!due.size)return;
    settlingF1=Promise.allSettled([...due].map(async ([raceId,pick])=>{
      const result=await f1Result(pick);
      if(result?.void||result?.winnerId)settleRace(raceId,result);
    })).finally(()=>{settlingF1=null;});
    return settlingF1;
  }

  function settle(){
    const scores=settleScoreWagers(),races=settleRaceWagers();
    return scores&&races?Promise.all([scores,races]):scores??races;
  }

  function racePool(raceId){
    const total=pendingRacePicks(raceId);
    return { participants:total.length, cents:total.reduce((sum,{pick})=>sum+pick.stake,0) };
  }

  function fitsPayout(wallet,maxReturn,skipRace){
    const pendingReturns=Object.values(wallet.picks).reduce((sum,previous)=>
      previous.payout!==null||skipRace&&previous.sport==='f1'&&previous.raceId===skipRace?sum:
        sum+(previous.sport==='f1'?racePool(previous.raceId).cents:Math.round(previous.stake/previous.price)),0);
    return Number.isSafeInteger(maxReturn+wallet.balance+pendingReturns);
  }

  function savePick(res,user,wallet,key,pick,maxReturn=Math.round(pick.stake/pick.price)){
    if(wallet.balance<pick.stake)return json(res,409,{error:'竞猜币不足'});
    if(!fitsPayout(wallet,maxReturn)){
      return json(res,400,{error:'此金额超出可计算范围'});
    }
    const picks={...wallet.picks,[key]:pick};
    save({...load().users,[user.id]:{picks}});
    return json(res,200,forSport({balance:wallet.balance-pick.stake,picks},pick.sport));
  }

  function orderLeg(leg,offer,option){
    const source=offer.source==='scoreboard'
      ?{source:offer.source}
      :{market:option.id,token:option.token};
    return {matchId:leg.id,date:leg.date,side:leg.side,price:option.price,slug:offer.slug,
      match:offer.match.home+' 对 '+offer.match.away,league:offer.match.league,kickoff:offer.match.kickoff,...source};
  }

  async function placeParlay(req,res,user,sport,{legs,stake,orderId}){
    const nba=sport==='nba';
    const options=nba?nbaSides:sides;
    if(!Array.isArray(legs)||legs.length<2||legs.length>MAX_PARLAY_LEGS||
      !Number.isSafeInteger(stake)||stake<MIN_STAKE_CENTS||
      typeof orderId!=='string'||!clientOrderId.test(orderId)||
      legs.some(leg=>!leg||!validMatchId(leg.id)||typeof leg.date!=='string'||
        (!nba&&!supportedLeagues.has(leg.league))||!options.includes(leg.side)||!validPrice(leg.price))||
      new Set(legs.map(leg=>leg.id)).size!==legs.length){
      return json(res,400,{error:'请选择 2 至 '+MAX_PARLAY_LEGS+' 场不同比赛'});
    }
    function replay(wallet){
      const previous=wallet.picks[orderId];
      if((previous.sport??'football')===sport&&previous.stake===stake&&previous.legs?.length===legs.length&&legs.every((leg,index)=>{
        const saved=previous.legs[index];
        return leg.id===saved.matchId&&leg.date===saved.date&&leg.side===saved.side&&leg.price===saved.price;
      }))return json(res,200,forSport(wallet,sport));
      return json(res,409,{error:'该订单号已用于另一笔投注'});
    }
    let wallet=forUser(user.id);
    if(wallet.picks[orderId])return replay(wallet);
    const boards=await Promise.all(legs.map(leg=>nba?nbaBoard(leg.date):board(leg.date,leg.league)));
    user=userFor(req);
    if(!user)return json(res,401,{error:'登录已过期，请重新登录'});
    if(!canUseSport(user,sport))return json(res,404,{error:'接口不存在'});
    wallet=forUser(user.id);
    if(wallet.picks[orderId])return replay(wallet);
    if(boards.some(current=>!current?.available))return json(res,503,{error:'部分场次暂时无法核对赔率'});
    const ticket=[];
    for(const [index,leg] of legs.entries()){
      const current=boards[index],offer=current.offers[leg.id],option=offer?.options[options.indexOf(leg.side)];
      if(!option?.open||option.price!==leg.price||!offerOpen(offer,current.quotedAt)||
        !beforeKickoff(offer)){
        return json(res,409,{error:'部分赔率已变化或比赛已开场，请重新确认'});
      }
      ticket.push(orderLeg(leg,offer,option));
    }
    const pick={sport,legs:ticket,price:parlayPrice(ticket),stake,placedAt:now(),
      date:ticket.map(leg=>leg.date).sort()[0],match:ticket.length+' 串 1',payout:null};
    return savePick(res,user,wallet,orderId,pick);
  }

  async function raceWagers(req,res,user){
    if(!canUseSport(user,'f1'))return json(res,404,{error:'接口不存在'});
    if(!['GET','POST'].includes(req.method))return json(res,405,{error:'方法不支持'});
    const posting=req.method==='POST';
    const body=posting?await readBody(req,4096,'竞猜请求过大')??{}:{};
    const {raceId,driverId,stake,orderId}=body;
    if(posting&&(typeof raceId!=='string'||raceId.length>160||typeof driverId!=='string'||driverId.length>60||
        !Number.isSafeInteger(stake)||stake<MIN_STAKE_CENTS||typeof orderId!=='string'||!clientOrderId.test(orderId))){
      return json(res,400,{error:'请选择车手并填写有效的竞猜币金额'});
    }
    const replay=wallet=>{
      const pick=wallet.picks[orderId];
      if(pick.sport==='f1'&&pick.raceId===raceId&&pick.driverId===driverId&&pick.stake===stake){
        return json(res,200,forSport(wallet,'f1'));
      }
      return json(res,409,{error:'该订单号已用于另一笔投注'});
    };
    let wallet=forUser(user.id);
    if(posting&&wallet.picks[orderId])return replay(wallet);
    const contest=await f1Contest?.().catch(()=>null);
    const authenticated=userFor(req);
    if(authenticated?.id!==user.id)return json(res,401,{error:'登录已过期，请重新登录'});
    if(!canUseSport(authenticated,'f1'))return json(res,404,{error:'接口不存在'});
    wallet=forUser(user.id);
    const race=contest?.race;
    if(!posting){
      const open=contest?.status==='open'&&race?.startsAt>now();
      return json(res,200,{race:race??null,status:open?'open':contest?.status==='open'?'closed':contest?.status??'unavailable',
        drivers:open?contest.drivers:[],pool:race?.id?racePool(race.id):{participants:0,cents:0},...forSport(wallet,'f1')});
    }
    if(wallet.picks[orderId])return replay(wallet);
    if(contest?.status==='unavailable'||!contest)return json(res,503,{error:'暂时无法核对 F1 赛车赛程，竞猜币未扣除'});
    if(contest.status!=='open'||race?.id!==raceId||!(race.startsAt>now())){
      return json(res,409,{error:'该站竞猜未开放或已封盘，请刷新'});
    }
    if(Object.values(wallet.picks).some(pick=>pick.sport==='f1'&&pick.raceId===raceId)){
      return json(res,409,{error:'你已参加这一站的冠军竞猜'});
    }
    const driver=contest.drivers.find(item=>item.id===driverId);
    if(!driver)return json(res,409,{error:'参赛车手名单已变更，请重新选择'});
    const existing=pendingRacePicks(raceId);
    const pool=existing.reduce((sum,{pick})=>sum+pick.stake,stake);
    if(!existing.every(({id})=>fitsPayout(forUser(id),pool,raceId))){
      return json(res,400,{error:'奖池金额超出可计算范围'});
    }
    // Keep pending stake arithmetic and provider routing compatible with an older wallet after rollback.
    const pick={sport:'f1',source:'scoreboard',league:'f1',price:1,kickoff:new Date(race.startsAt).toISOString(),
      raceId,season:race.season,round:race.round,startsAt:race.startsAt,
      match:race.name,driverId,driverName:driver.name,stake,placedAt:now(),payout:null};
    return savePick(res,user,wallet,orderId,pick,pool);
  }

  async function route(req,res,pathname){
    let user=userFor(req);
    if(!user)return json(res,401,{error:'请先登录金融账号'});
    if(pathname==='/api/finance/f1-wagers')return raceWagers(req,res,user);
    if(pathname==='/api/finance/prediction-wallet'&&req.method==='GET'){
      const params=new URL(req.url,'http://localhost').searchParams;
      if(params.get('view')==='leaderboard')return json(res,200,{rows:leaderboard(user.id)});
      if(params.get('view')==='sports'){
        const {leaders,...overview}=sportsOverview(user);
        let rank=0;
        const ranked=leaders.map(({id,name,profit,count,order},index)=>{
          if(index===0||leaders[index-1].profit!==profit)rank=index+1;
          const own=id===user.id;
          return {rank,name,netCents:profit.toString(),settled:count,own,order:own?null:order};
        });
        return json(res,200,{...overview,leaders:ranked});
      }
      if(params.get('view')==='leaderboard-avatar'&&sendRankingAvatar){
        return sendRankingAvatar(res,params.get('version'));
      }
      const sport=params.get('sport')??'football';
      if(!sportsTypes.includes(sport))return json(res,400,{error:'请选择竞猜项目'});
      if(!canUseSport(user,sport))return json(res,404,{error:'接口不存在'});
      return json(res,200,forSport(forUser(user.id),sport));
    }
    const nba=pathname==='/api/finance/nba-wagers';
    const sport=nba?'nba':'football';
    const wagers=nba||pathname==='/api/finance/football-wagers';
    if(wagers&&!canUseSport(user,sport))return json(res,404,{error:'接口不存在'});
    if(wagers&&req.method==='GET'){
      const url=new URL(req.url,'http://localhost');
      const date=url.searchParams.get('date')??'';
      const result=nba?await nbaBoard(date):await board(date,url.searchParams.get('league')??'all');
      if(!result)return json(res,400,{error:'请选择有效日期和联赛'});
      return json(res,200,{available:result.available,quotedAt:result.quotedAt,
        offers:Object.fromEntries(Object.entries(result.offers).filter(([,offer])=>offerOpen(offer,result.quotedAt))
          .map(([id,{slug,options}])=>[id,{slug,prices:options.map(item=>item.price)}]))});
    }
    if(wagers&&req.method==='POST'){
      const body=await readBody(req,4096,'竞猜请求过大')??{};
      if(Object.hasOwn(body,'legs'))return placeParlay(req,res,user,sport,body);
      const {id,date,league,side,price,stake,orderId,prematch}=body;
      const index=(nba?nbaSides:sides).indexOf(side);
      if(index<0||!validMatchId(id)||typeof date!=='string'||
          !validPrice(price)||!Number.isSafeInteger(stake)||stake<MIN_STAKE_CENTS||
          ((nba||orderId!==undefined)&&(typeof orderId!=='string'||!clientOrderId.test(orderId)))){
        return json(res,400,{error:'竞猜选项无效'});
      }
      const key=orderId??id;
      function replay(wallet){
        const previous=wallet.picks[key];
        if(!previous.legs&&(previous.sport??'football')===sport&&(previous.matchId??key)===id&&previous.date===date&&
          previous.side===side&&previous.price===price&&previous.stake===stake){
          return json(res,200,forSport(wallet,sport));
        }
        return json(res,409,{error:orderId?'该订单号已用于另一笔投注':'请刷新页面后追加投注'});
      }
      let wallet=forUser(user.id);
      if(wallet.picks[key])return replay(wallet);
      const current=nba?await nbaBoard(date):await board(date,league);
      user=userFor(req);
      if(!user)return json(res,401,{error:'登录已过期，请重新登录'});
      if(!canUseSport(user,sport))return json(res,404,{error:'接口不存在'});
      wallet=forUser(user.id);
      if(wallet.picks[key])return replay(wallet);
      if(!current?.available)return json(res,503,{error:'服务器暂时无法核对赔率，竞猜币未扣除'});
      const offer=current.offers[id],option=offer?.options[index];
      if(!option?.open||option.price!==price||!offerOpen(offer,current.quotedAt)){
        return json(res,409,{error:'赔率已变化或盘口已关闭，请重新选择'});
      }
      if(prematch===true&&!beforeKickoff(offer))return json(res,409,{error:'该场比赛已开赛或不可用，跟单未提交'});
      const pick={sport,...orderLeg({id,date,side},offer,option),placedAt:now(),stake,payout:null};
      return savePick(res,user,wallet,key,pick);
    }
    return json(res,405,{error:'方法不支持'});
  }

  function userWagers(userId){
    const picks=load().users[userId]?.picks??{};
    const sideLabel=(sport,side,driverName)=>{
      if(sport==='f1')return driverName||side||'冠军';
      if(side==='home')return '主胜';
      if(side==='away')return '客胜';
      if(side==='draw')return '平局';
      return side||'';
    };
    const resultLabel=res=>res==='won'?'命中':res==='lost'?'未中':res==='void'?'取消/退款':'待结算';
    return Object.entries(picks).map(([key,pick])=>{
      const sport=pick.sport??'football';
      const isParlay=Array.isArray(pick.legs)&&pick.legs.length>0;
      const rawLegs=isParlay?pick.legs:[pick];
      const selections=rawLegs.map(leg=>({
        match:leg.match||leg.raceName||leg.grandPrix||key,
        date:leg.date||'',
        choice:sideLabel(sport,leg.side,leg.driverName),
        result:leg.result?resultLabel(leg.result):null,
      }));
      const stakeCents=Number.isFinite(pick.stake)?pick.stake:0;
      const payoutCents=Number.isFinite(pick.payout)?pick.payout:null;
      let status='pending';
      if(payoutCents!==null){
        if(pick.result==='void'||(payoutCents===stakeCents&&pick.result!=='won'))status='refund';
        else if(payoutCents>0)status='won';
        else status='lost';
      }
      const sortAt=Number.isFinite(pick.placedAt)&&pick.placedAt>0
        ?pick.placedAt
        :(selections[0]?.date?Date.parse(selections[0].date+'T12:00:00+08:00'):0);
      return {
        id:key,
        category:sport,
        isParlay,
        date:pick.date||selections[0]?.date||'',
        placedAt:Number.isFinite(pick.placedAt)?pick.placedAt:null,
        sortAt,
        stakeCents,
        payoutCents,
        price:Number.isFinite(pick.price)?pick.price:null,
        status,
        selections,
      };
    }).sort((a,b)=>(b.sortAt??0)-(a.sortAt??0));
  }

  function wagerCounts(){
    let pending=0,settled=0;
    for(const account of Object.values(load().users))for(const {payout} of Object.values(account.picks)){
      if(payout===null)pending++;
      else settled++;
    }
    return {pending,settled};
  }

  return {forUser,hasSimulationAward,awardSimulationWeek,purgeUser,settle,route,wagerCounts,userWagers};
}

module.exports={createPredictionWallet};
