'use strict';

const fred='https://fred.stlouisfed.org';
const groups={
  prices:['CPIAUCNS','CPILFENS','CPIAUCSL','CPILFESL','PCEPILFE'],
  employment:['PAYEMS','UNRATE'],
  policy:['DFEDTARL','DFEDTARU'],
  treasury:['DGS2','DGS10'],
  gdp:['A191RL1Q225SBEA'],
};
const releases={cpi:10,employment:50,pce:54,gdp:53};
const newYork=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const dateString=date=>date.toISOString().slice(0,10);

function shiftMonth(date, offset) {
  const [year,month]=date.split('-').map(Number);
  return dateString(new Date(Date.UTC(year,month-1+offset,1)));
}

function parseFredCsv(text, codes, today) {
  const [header,...rows]=text.trim().split(/\r?\n/);
  const columns=header.replace(/^\uFEFF/,'').split(',');
  if(!['observation_date','DATE'].includes(columns[0])||!codes.every(code=>columns.includes(code))) {
    throw new Error('FRED 序列格式不符');
  }
  const tables=Object.fromEntries(codes.map(code=>[code,new Map()]));
  const indices=codes.map(code=>[code,columns.indexOf(code)]);
  for(const row of rows){
    const fields=row.split(','),date=fields[0];
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>today)continue;
    for(const [code,column] of indices){
      const raw=fields[column],value=Number(raw);
      if(raw?.trim()&&Number.isFinite(value))tables[code].set(date,value);
    }
  }
  return tables;
}

function parseReleaseCalendar(html, today) {
  const rows=Array.from(html.matchAll(/<span\b[^>]*>\s*((?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day [A-Za-z]+ \d{1,2}, \d{4})\s*<\/span>([\s\S]*?)<\/td>/gi),match=>{
    const timestamp=Date.parse(match[1]+' 00:00 UTC');
    return Number.isFinite(timestamp)?{date:dateString(new Date(timestamp)),updated:/>\s*Updated\s*</i.test(match[2])}:null;
  }).filter(Boolean).sort((a,b)=>a.date.localeCompare(b.date));
  return {last:rows.filter(row=>row.updated&&row.date<=today).at(-1)?.date??null,
    next:rows.find(row=>!row.updated&&row.date>=today)?.date??null};
}

const latest=series=>[...series.keys()].sort().at(-1);
const growth=(end,start)=>start>0&&end>0?(end/start-1)*100:null;

function inflation(index, monthly) {
  const date=latest(index);
  if(!date)return null;
  const previous=shiftMonth(date,-1);
  const yearOverYear=growth(index.get(date),index.get(shiftMonth(date,-12)));
  const monthOverMonth=growth(monthly.get(date),monthly.get(previous));
  if(yearOverYear===null&&monthOverMonth===null)return null;
  return {date,value:yearOverYear,previous:growth(index.get(previous),index.get(shiftMonth(previous,-12))),
    monthOverMonth};
}

function policyRange(lower,upper) {
  const dates=[...upper.keys()].filter(date=>lower.has(date)).sort();
  const date=dates.at(-1);
  if(!date)return null;
  const low=lower.get(date),high=upper.get(date);
  if(low>high)return null;
  const previous=dates.findLastIndex(day=>lower.get(day)!==low||upper.get(day)!==high);
  return {date,low,high,changedOn:previous>=0?dates[previous+1]:null};
}

function latestValue(series, priorMonths) {
  const date=latest(series);
  if(!date)return null;
  return {date,value:series.get(date),previous:series.get(shiftMonth(date,-priorMonths))??null};
}

function payrolls(series) {
  const date=latest(series);
  if(!date)return null;
  const prior=series.get(shiftMonth(date,-1)),prior2=series.get(shiftMonth(date,-2));
  if(prior===undefined)return null;
  return {date,value:(series.get(date)-prior)*1000,previous:prior2===undefined?null:(prior-prior2)*1000};
}

function treasuryYields(two,ten) {
  const date=latest(ten);
  if(!date)return null;
  return {date,value:ten.get(date),twoYear:two.get(date)??null};
}

async function loadUsMacro(request, now) {
  const today=newYork.format(now),start=shiftMonth(today,-27);
  const results=await Promise.all(Object.values(groups).map(async codes=>{
    const url=`${fred}/graph/fredgraph.csv?id=${codes.join(',')}&cosd=${start}&coed=${today}`;
    try{return parseFredCsv(await request(url,'utf-8',6500),codes,today);}
    catch(_){return Object.fromEntries(codes.map(code=>[code,new Map()]));}
  }));
  const series=Object.assign({},...results);
  return {updatedAt:now,metrics:{
    cpi:inflation(series.CPIAUCNS,series.CPIAUCSL),
    coreCpi:inflation(series.CPILFENS,series.CPILFESL),
    corePce:inflation(series.PCEPILFE,series.PCEPILFE),
    policy:policyRange(series.DFEDTARL,series.DFEDTARU),
    treasury:treasuryYields(series.DGS2,series.DGS10),
    payrolls:payrolls(series.PAYEMS),
    unemployment:latestValue(series.UNRATE,1),
    gdp:latestValue(series.A191RL1Q225SBEA,3),
  }};
}

async function loadUsReleaseCalendar(request, now) {
  const today=newYork.format(now),start=shiftMonth(today,-3),end=shiftMonth(today,4);
  const schedules=await Promise.all(Object.entries(releases).map(async ([id,rid])=>{
    const url=`${fred}/releases/calendar?rid=${rid}&vs=${start}&ve=${end}`;
    const timing=await request(url,'utf-8',4000).then(html=>parseReleaseCalendar(html,today)).catch(()=>null);
    return [id,timing];
  }));
  return Object.fromEntries(schedules);
}

module.exports={loadUsMacro,loadUsReleaseCalendar,parseFredCsv,parseReleaseCalendar};
