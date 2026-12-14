'use strict';

const {loadUsReleaseCalendar}=require('./us-macro');
const fedCalendar='https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
const beaCalendar='https://www.bea.gov/news/schedule/full';
const blsCalendar='https://www.bls.gov/schedule/news_release/bls.ics';
const beijing=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const easternOffset=new Intl.DateTimeFormat('en-US',{
  timeZone:'America/New_York',timeZoneName:'longOffset',hour:'2-digit',
});
const backupStocks=['NVDA','AAPL','MSFT','AMZN','AVGO','TSLA','META','GOOGL','GOOG','AMD','MU','WMT','COST','NFLX','ASML'];
const utcDate=(y,m,d)=>new Date(Date.UTC(y,m,d)).toISOString().slice(0,10);
const shiftDay=(date,offset)=>new Date(Date.parse(date+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10);
const text=input=>String(input).replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').trim();

function eventTime(date, clock) {
  const offset=easternOffset.formatToParts(new Date(date+'T12:00:00Z')).find(part=>part.type==='timeZoneName').value.slice(3);
  return Date.parse(date+'T'+clock+':00'+offset);
}

function parseFedDates(html) {
  const years=[...html.matchAll(/(\d{4}) FOMC Meetings<\/a>/g)];
  const results=[];
  for(const [i, current] of years.entries()){
    const body=html.slice(current.index+current[0].length,years[i+1]?.index??html.length);
    for(const match of body.matchAll(/class="fomc-meeting__month[^"]*"[^>]*>\s*<strong>([\s\S]*?)<\/strong>[\s\S]*?class="fomc-meeting__date[^"]*"[^>]*>([\s\S]*?)<\/div>/g)){
      const month=text(match[1]).split('/').at(-1).trim(), end=text(match[2]).match(/^(?:\d{1,2}\s*[-–]\s*)?(\d{1,2})(?:\*|\s|$)/);
      const stamp=end&&Date.parse(`${month} ${end[1]}, ${current[1]} 12:00 UTC`);
      if(Number.isFinite(stamp)){
        const day=new Date(stamp).toISOString().slice(0,10);
        results.push({title:'美联储利率决议',time:eventTime(day,'14:00')});
      }
    }
  }
  if(!results.length)throw Error('美联储日历格式不符');
  return results;
}

function parseBeaDates(html) {
  const years=[...html.matchAll(/id="view-field-scheduled-release-date-1-table-column"[^>]*>\s*Year (\d{4})<\/th>/g)];
  const results=[];
  for(const [i, current] of years.entries()){
    const body=html.slice(current.index,years[i+1]?.index??html.length);
    for(const match of body.matchAll(/<div class="release-date">([A-Za-z]+ \d{1,2})<\/div>\s*<small[^>]*>(\d{1,2}):(\d{2})\s*(AM|PM)<\/small>[\s\S]*?<td class="release-title[^"]*"[^>]*>([\s\S]*?)<\/td>/gi)){
      const title=text(match[5]);
      const label=/^Personal Income and Outlays\b/i.test(title)?'PCE 物价指数':/^GDP\b|^Gross Domestic Product\b/i.test(title)?'美国 GDP':null;
      const stamp=Date.parse(`${match[1]}, ${current[1]} 12:00 UTC`);
      if(!label||!Number.isFinite(stamp))continue;
      const hour=String(Number(match[2])%12+(match[4].toUpperCase()==='PM'?12:0)).padStart(2,'0');
      results.push({title:label,time:eventTime(new Date(stamp).toISOString().slice(0,10),hour+':'+match[3])});
    }
  }
  if(!results.length)throw Error('BEA 日历格式不符');
  return results;
}

function parseBlsDates(raw) {
  const unfolded=raw.replace(/\r?\n[ \t]/g,'');
  const results=[];
  if(!unfolded.includes('BEGIN:VCALENDAR'))throw Error('BLS 日历格式不符');
  for(const match of unfolded.matchAll(/BEGIN:VEVENT([\s\S]*?)END:VEVENT/g)){
    const summary=match[1].match(/(?:^|\n)SUMMARY(?:;[^\r\n:]*)?:([^\r\n]+)/i)?.[1]??'';
    const label=/^Consumer Price Index$/i.test(summary.trim())?'美国 CPI':/^(?:The )?Employment Situation$/i.test(summary.trim())?'美国非农就业':null;
    const start=match[1].match(/(?:^|\n)DTSTART(?:;([^\r\n:]*))?:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})\d{2}(Z)?/);
    if(!label||!start)continue;
    const [,zone,y,m,d,h,min,isUtc]=start;
    const day=utcDate(Number(y),Number(m)-1,Number(d));
    if(!isUtc&&zone&&!/^TZID=(America\/New_York|US-Eastern|US\/Eastern)$/i.test(zone))continue;
    const time=isUtc?Date.parse(day+'T'+h+':'+min+':00Z'):eventTime(day,h+':'+min);
    if(Number.isFinite(time))results.push({title:label,time});
  }
  if(!results.length)throw Error('BLS 日历中没有可用发布日期');
  return results;
}

function parseEarnings(raw, date, symbols) {
  const reply=JSON.parse(raw),data=reply.data;
  if(reply.status?.rCode!==200||!data)throw Error('财报日历暂缺');
  const feedDate=Date.parse(data.asOf+' 12:00 UTC');
  if(!Number.isFinite(feedDate)||new Date(feedDate).toISOString().slice(0,10)!==date)throw Error('财报日期不一致');
  const rows=Array.isArray(data.rows)?data.rows:[];
  return rows.filter(row=>symbols.has(row.symbol)&&row.name).map(row=>{
    const after=row.time==='time-after-hours';
    return {date:after?shiftDay(date,1):date,kind:'earnings',title:row.symbol+' · '+row.name+' 财报',
      session:after?'盘后（美东 '+date+'）':row.time==='time-pre-market'?'盘前':'时段待公布（美东日期）'};
  });
}

async function loadUsEvents({request,cached,now,loadNasdaq}) {
  const from=beijing.format(now),to=shiftDay(from,6);
  const history=await Promise.all([
    cached('us-events-fed',3600000,async()=>parseFedDates(await request(fedCalendar,null,4500))).catch(()=>null),
    cached('us-events-bea',3600000,async()=>parseBeaDates(await request(beaCalendar,null,4500))).catch(()=>null),
    cached('us-events-bls',3600000,async()=>{
      for(const host of ['www.bls.gov','blsmon1.bls.gov']){
        try{return parseBlsDates(await request(blsCalendar.replace('www.bls.gov',host),null,3000));}catch(_){}
      }
      throw Error('BLS 日历暂时不可用');
    }).catch(()=>null),
    loadNasdaq().catch(()=>null),
  ]);
  const [fed,bea,bls,holdings]=history;
  const symbols=new Set(holdings?.rows.filter(row=>row.weight>=1).map(row=>row.symbol)??backupStocks);
  const earningsDays=Array.from({length:8},(_,i)=>shiftDay(from,i-1)).filter(date=>{
    const day=new Date(date+'T00:00:00Z').getUTCDay();
    return day!==0&&day!==6;
  });
  const fallback=bea&&bls?null:cached('us-release-calendar',3600000,()=>loadUsReleaseCalendar(request,now)).catch(()=>null);
  const [earnings,releases]=await Promise.all([Promise.allSettled(earningsDays.map(date=>
    cached('us-earnings:'+date,1800000,()=>request('https://api.nasdaq.com/api/calendar/earnings?date='+date,null,5000))
      .then(raw=>parseEarnings(raw,date,symbols)))),fallback]);
  const rows=[...fed??[],...bea??[],...bls??[]];
  const coverage=[];
  for(const [category, label] of [['cpi','美国 CPI'],['employment','美国非农就业'],['pce','PCE 物价指数'],['gdp','美国 GDP']]){
    if((category==='cpi'||category==='employment')?bls:bea)continue;
    const date=releases?.[category]?.next;
    if(date)rows.push({title:label,time:eventTime(date,'08:30')});
    else coverage.push(label+' 日历');
  }
  if(!fed)coverage.push('美联储日程');
  const earningsComplete=earnings.every(result=>result.status==='fulfilled');
  if(!earningsComplete)coverage.push('部分财报日期');
  for(const result of earnings)if(result.status==='fulfilled')rows.push(...result.value);
  const byEvent=new Map(rows.map(row=>{
    const date=row.time?beijing.format(row.time):row.date;
    return [date+'|'+row.title,{...row,date}];
  }));
  const upcoming=[...byEvent.values()].filter(row=>row.date>=from&&row.date<=to&&(!row.time||row.time>=now))
    .sort((a,b)=>a.date.localeCompare(b.date)||(a.time??0)-(b.time??0)||a.title.localeCompare(b.title));
  return {from,to,complete:coverage.length===0,coverage,rows:upcoming,
    earnings:{complete:earningsComplete,tracked:symbols.size,count:upcoming.filter(row=>row.kind==='earnings').length}};
}

module.exports={loadUsEvents,eventTime,parseBeaDates,parseBlsDates,parseFedDates,parseEarnings};
