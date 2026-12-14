'use strict';

const {requestSignal}=require('./release-lifecycle');
const dayMs=86_400_000;
const beijingDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
const league='nba';
const site='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/';
const standingsUrl='https://site.api.espn.com/apis/v2/sports/basketball/nba/standings';
const names=['老鹰','凯尔特人','鹈鹕','公牛','骑士','独行侠','掘金','活塞','勇士','火箭',
  '步行者','快船','湖人','热火','雄鹿','森林狼','篮网','尼克斯','魔术','76人',
  '太阳','开拓者','国王','马刺','雷霆','爵士','奇才','猛龙','灰熊','黄蜂'];
const ids=new Set(names.map((_,i)=>String(i+1)));
const specialStates=new Map([
  ['STATUS_POSTPONED','postponed'],['STATUS_CANCELED','canceled'],['STATUS_CANCELLED','canceled'],
  ['STATUS_ABANDONED','abandoned'],['STATUS_SUSPENDED','suspended'],['STATUS_DELAYED','delayed'],
]);
const offset=(day,n)=>new Date(Date.parse(day)+n*dayMs).toISOString().slice(0,10);
const validDate=day=>typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&offset(day,0)===day;

function moneyline(odds){
  for(const offer of Array.isArray(odds)?odds:[]){
    const prices=['home','away'].map(side=>{
      const raw=String(offer.moneyline?.[side]?.close?.odds??offer[side+'TeamOdds']?.moneyLine??'');
      if(!/^[+-]?\d{3,6}$/.test(raw)||Math.abs(Number(raw))<100)return null;
      const value=Number(raw);
      return value>0?100/(100+value):-value/(100-value);
    });
    if(prices.every(Number.isFinite))return prices;
  }
  return null;
}

function readGame(event,seenAt){
  const competition=event?.competitions?.[0], id=String(event?.id??'');
  const start=Date.parse(competition?.date??event?.date);
  if(!/^\d{1,13}$/.test(id)||!Number.isFinite(start)||!Array.isArray(competition.competitors))return null;
  const home=competition.competitors.find(row=>row.homeAway==='home');
  const away=competition.competitors.find(row=>row.homeAway==='away');
  const homeId=String(home?.team?.id??home?.id),awayId=String(away?.team?.id??away?.id);
  if(!ids.has(homeId)||!ids.has(awayId)||homeId===awayId)return null;
  const status=competition.status?.type??event.status?.type;
  const state=specialStates.get(status?.name)??(status?.completed?'final':
    status?.state==='in'?'live':status?.state==='pre'?'scheduled':'unknown');
  const timeConfirmed=competition.timeValid!==false&&competition.dateValid!==false&&
    event.timeValid!==false&&event.dateValid!==false&&status?.name!=='STATUS_TBD';
  const points=[home,away].map(team=>{
    const value=team.score?.value??team.score?.displayValue??team.score;
    return /^\d{1,3}$/.test(String(value))?Number(value):null;
  });
  const score=(state==='final'||state==='live')&&points.every(Number.isInteger)?points:null;
  const prices=state==='scheduled'&&timeConfirmed&&start>seenAt?moneyline(competition.odds):null;
  return {id,league,date:beijingDay.format(start),kickoff:new Date(start).toISOString(),state,timeConfirmed,score,
    home:names[Number(homeId)-1],away:names[Number(awayId)-1],homeCrestId:Number(homeId),awayCrestId:Number(awayId),
    ...(prices?{prices,oddsObservedAt:seenAt}:{})};
}
const byStart=(a,b)=>a.kickoff.localeCompare(b.kickoff);

function readStandings(data){
  const groups=[];
  for(const group of Array.isArray(data?.children)?data.children:[]){
    const conference=group.name==='Eastern Conference'?'east':group.name==='Western Conference'?'west':null;
    if(!conference)continue;
    const rows=(group.standings?.entries??[]).flatMap(entry=>{
      const id=String(entry.team?.id);
      if(!ids.has(id)||!Array.isArray(entry.stats))return [];
      const stat=new Map(entry.stats.map(({name,value})=>[name,value]));
      const rank=stat.get('playoffSeed'),wins=stat.get('wins'),losses=stat.get('losses');
      const winRate=stat.get('winPercent'),behind=stat.get('gamesBehind');
      if(![rank,wins,losses].every(Number.isInteger)||rank<1||rank>15||!Number.isFinite(winRate))return [];
      return [{id,name:names[Number(id)-1],rank,wins,losses,winRate,behind:Number.isFinite(behind)?behind:null}];
    }).sort((a,b)=>a.rank-b.rank);
    if(rows.length!==15||new Set(rows.map(row=>row.id)).size!==15||new Set(rows.map(row=>row.rank)).size!==15)
      throw Error('NBA 分区战绩不完整');
    groups.push({conference,teams:rows});
  }
  if(groups.length!==2||new Set(groups.map(group=>group.conference)).size!==2||
    new Set(groups.flatMap(group=>group.teams.map(team=>team.id))).size!==30)throw Error('NBA 排行榜不完整');
  return {season:data.season?.displayName??data.season?.year??null,groups};
}

function createNba({json,fetcher=fetch,now=Date.now}){
  const cache=new Map(),pending=new Map();
  async function upstream(url){
    const response=await fetcher(url,{signal:requestSignal(6500)});
    if(!response.ok)throw Error('NBA 数据来源暂不可用');
    return response.json();
  }
  async function cached(key,ttl,load){
    const previous=cache.get(key);
    if(previous&&now()<previous.retryAt)return previous;
    if(!pending.has(key)){
      if(pending.size>=12)throw Error('请求较多，请稍后重试');
      const request=Promise.resolve().then(load).then(data=>{
        if(cache.size>=180&&!cache.has(key))cache.delete(cache.keys().next().value);
        const entry={data,updatedAt:now(),retryAt:now()+ttl,stale:false};
        cache.set(key,entry);
        return entry;
      }).catch(error=>{
        if(!previous||now()-previous.updatedAt>dayMs)throw error;
        const entry={...previous,stale:true,retryAt:now()+15000};
        cache.set(key,entry);
        return entry;
      }).finally(()=>pending.delete(key));
      pending.set(key,request);
    }
    return pending.get(key);
  }
  async function readDay(date){
    const today=beijingDay.format(now());
    return cached('date:'+date,date<offset(today,-1)?600000:25000,async()=>{
      const {events}=await upstream(site+'scoreboard?dates='+date.replaceAll('-',''));
      if(!Array.isArray(events))throw Error('NBA 赛程格式有误');
      const observedAt=now();
      return events.map(event=>readGame(event,observedAt)).filter(Boolean);
    });
  }
  async function schedule(date){
    const today=beijingDay.format(now()),minDate=offset(today,-30),maxDate=offset(today,90);
    if(!validDate(date)||date<minDate||date>maxDate)return null;
    const results=await Promise.allSettled([readDay(offset(date,-1)),readDay(date)]);
    const days=results.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
    if(!days.length)throw Error('NBA 赛程暂不可用');
    const games=new Map();
    for(const {data,stale} of days){
      for(const item of data){
        if(item.date!==date)continue;
        const old=games.get(item.id);
        if(old&&['final','live'].includes(old.state)&&item.state==='scheduled')continue;
        const {prices,oddsObservedAt,...match}=item;
        games.set(item.id,stale?match:item);
      }
    }
    return {date,today,minDate,maxDate,leagues:[{id:league,name:'NBA'}],matches:[...games.values()].sort(byStart),
      partial:days.length<2||days.some(day=>day.stale),updatedAt:Math.min(...days.map(day=>day.updatedAt))};
  }
  async function standings(){
    const entry=await cached('standings',120000,async()=>readStandings(await upstream(standingsUrl)));
    return {...entry.data,updatedAt:entry.updatedAt,stale:entry.stale};
  }
  async function teamSchedule(id){
    const entry=await cached('team:'+id,90000,async()=>{
      const data=await upstream(site+'teams/'+id+'/schedule');
      if(String(data.team?.id)!==id||!Array.isArray(data.events))throw Error('NBA 球队赛程格式有误');
      const games=new Map();
      for(const event of data.events){
        const match=readGame(event,now());
        if(match&&[match.homeCrestId,match.awayCrestId].includes(Number(id)))games.set(match.id,match);
      }
      if(data.events.length&&!games.size)throw Error('NBA 球队赛程无法核对');
      const matches=[...games.values()].sort(byStart);
      return {team:{id,name:names[Number(id)-1]},season:data.season?.displayName??null,
        upcoming:matches.filter(match=>['scheduled','postponed','live','delayed','suspended'].includes(match.state)),
        recent:matches.filter(match=>match.state==='final').reverse().slice(0,5)};
    });
    return {...entry.data,updatedAt:entry.updatedAt,stale:entry.stale};
  }
  async function match(id){
    if(!/^\d{1,13}$/.test(id))return null;
    const entry=await cached('game:'+id,90000,async()=>{
      const {header}=await upstream(site+'summary?event='+id);
      if(String(header?.id)!==id&&String(header?.competitions?.[0]?.id)!==id)throw Error('NBA 比赛身份不符');
      return readGame({...header,id},now());
    });
    return entry.data;
  }
  async function route(req,res,pathname){
    if(req.method!=='GET')return json(res,405,{error:'只支持读取 NBA 数据'});
    const params=new URL(req.url,'http://localhost').searchParams;
    try{
      if(pathname==='/api/finance/nba/schedule'){
        const data=await schedule(params.get('date')??beijingDay.format(now()));
        return data?json(res,200,data):json(res,400,{error:'请选择过去 30 天或未来 90 天内的日期'});
      }
      if(pathname==='/api/finance/nba/standings')return json(res,200,await standings());
      if(pathname==='/api/finance/nba/team'){
        const id=params.get('team');
        if(!ids.has(id))return json(res,400,{error:'请选择 NBA 球队'});
        return json(res,200,await teamSchedule(id));
      }
      return json(res,404,{error:'NBA 接口不存在'});
    }catch{return json(res,502,{error:'暂时无法读取 NBA 数据，请刷新重试'});}
  }
  return {route,schedule,match};
}

module.exports={createNba,readGame,readStandings};
