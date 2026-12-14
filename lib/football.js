'use strict';
const {footballTeamName, footballTeamCrestId} = require('./football-team-names');
const {requestSignal} = require('./release-lifecycle');

const championsLeague = '775';
const LEAGUES = [
  ['700', '英超', 'eng.1'], ['740', '西甲', 'esp.1'], ['730', '意甲', 'ita.1'],
  ['720', '德甲', 'ger.1'], ['710', '法甲', 'fra.1'], [championsLeague, '欧冠', 'uefa.champions']
];
const leagueNames = new Map(LEAGUES);
const leagueSlugs = new Map(LEAGUES.map(([id, , slug]) => [id, slug]));
const specialStates = new Map([
  ['STATUS_POSTPONED', 'postponed'], ['STATUS_CANCELED', 'canceled'], ['STATUS_CANCELLED', 'canceled'],
  ['STATUS_ABANDONED', 'abandoned'], ['STATUS_SUSPENDED', 'suspended'], ['STATUS_DELAYED', 'delayed']
]);
const beijingDay = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai'});
const dayMs = 86_400_000;
const eventLimit = 500;

function dayOffset(date, offset) {
  return new Date(Date.parse(date) + offset * dayMs).toISOString().slice(0, 10);
}

function goals(value) {
  const score = value?.value ?? value?.displayValue ?? value;
  return /^\d{1,2}$/.test(String(score)) ? Number(score) : null;
}

function regulationGoals(team, status) {
  const total = goals(team.score);
  if (status === 'STATUS_FULL_TIME') return total;
  if (status !== 'STATUS_FINAL_AET' && status !== 'STATUS_FINAL_PEN') return null;
  const firstHalf = goals(team.linescores?.[0]), secondHalf = goals(team.linescores?.[1]);
  if (firstHalf === null || secondHalf === null || total === null || firstHalf + secondHalf > total) return null;
  return firstHalf + secondHalf;
}

function prematchPrices(competition) {
  const quotes = competition?.odds;
  for (const quote of Array.isArray(quotes) ? quotes : []) {
    const prices = ['home', 'draw', 'away'].map(side => {
      const raw = String(quote?.moneyline?.[side]?.close?.odds ?? '');
      if (!/^[+-]\d{3,5}$/.test(raw)) return null;
      const odds = Number(raw);
      if (Math.abs(odds) < 100) return null;
      return odds > 0 ? 100 / (odds + 100) : -odds / (100 - odds);
    });
    if (prices.every(Number.isFinite)) return prices;
  }
  return null;
}

function matchFrom(event) {
  const identity = /^s:600~l:(\d+)~e:(\d+)$/.exec(event?.uid);
  if (!identity || !leagueNames.has(identity[1])) return null;
  return readFixture(event, identity[2], identity[1]);
}

function readFixture(event, id, league, regulationOnly = false) {
  const competition = event.competitions?.[0];
  if (!Array.isArray(competition?.competitors)) return null;
  const timestamp = Date.parse(competition?.date || event.date);
  const homeTeam = competition.competitors.find(team => team?.homeAway === 'home');
  const awayTeam = competition.competitors.find(team => team?.homeAway === 'away');
  const home = footballTeamName(homeTeam?.team, league === championsLeague);
  const away = footballTeamName(awayTeam?.team, league === championsLeague);
  if (!Number.isFinite(timestamp) || !home || !away) return null;

  const status = competition.status?.type || event.status?.type;
  const state = specialStates.get(status?.name) ||
    (status?.completed ? 'final' : status?.state === 'in' ? 'live' : status?.state === 'pre' ? 'scheduled' : 'unknown');
  const homeScore = regulationOnly ? regulationGoals(homeTeam, status?.name) : goals(homeTeam.score);
  const awayScore = regulationOnly ? regulationGoals(awayTeam, status?.name) : goals(awayTeam.score);
  const score = ['live', 'final'].includes(state) && homeScore !== null && awayScore !== null
    ? [homeScore, awayScore] : null;
  return {
    id, league, kickoff: new Date(timestamp).toISOString(),
    date: beijingDay.format(timestamp), timeConfirmed: competition.timeValid !== false && competition.dateValid !== false
      && event.timeValid !== false && event.dateValid !== false && status?.name !== 'STATUS_TBD',
    home, away, homeCrestId: footballTeamCrestId(homeTeam.team), awayCrestId: footballTeamCrestId(awayTeam.team), state, score
  };
}

function leagueTeamSchedule({league, team, fetcher, now, upcomingLimit, includeCurrent = false}) {
  const slug = leagueSlugs.get(league);
  const endpoint = `https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/teams/${team}/schedule`;
  const phases = [['recent', ''], ['upcoming', '?fixture=true']];
  let cache = {}, pending, retryAt = 0;

  async function readPhase(phase, suffix) {
    const response = await fetcher(endpoint + suffix, {signal: requestSignal(7500)});
    if (!response.ok) throw new Error('球队赛程来源请求失败');
    const {events, team: sourceTeam} = await response.json();
    if (!Array.isArray(events) || (sourceTeam && String(sourceTeam.id) !== team)) throw new Error('球队赛程来源格式有误');
    const matches = new Map();
    const current = new Map();
    const today = includeCurrent ? beijingDay.format(now()) : null;
    let valid = 0;
    for (const event of events) {
      if (event?.league?.slug !== slug || !/^\d+$/.test(String(event.id))) continue;
      const teams = event.competitions?.[0]?.competitors;
      if (!Array.isArray(teams) || !teams.some(competitor => String(competitor?.team?.id) === team)) continue;
      const match = readFixture(event, String(event.id), league);
      if (!match) continue;
      valid++;
      const keep = phase === 'recent' ? match.state === 'final' :
        !['final', 'canceled', 'abandoned'].includes(match.state);
      if (keep) matches.set(match.id, match);
      if (includeCurrent && phase === 'recent' && (match.state === 'live' ||
        (match.state === 'scheduled' && match.date >= today))) current.set(match.id, match);
    }
    if (events.length && !valid) throw new Error('球队比赛格式有误');
    const ordered = [...matches.values()].sort((a,b) => a.kickoff.localeCompare(b.kickoff));
    if (phase === 'recent') ordered.reverse();
    return {matches: ordered.slice(0,phase === 'recent' ? 5 : upcomingLimit), current: [...current.values()], updatedAt: now(), stale: false};
  }

  async function update() {
    const results = await Promise.allSettled(phases.map(([phase,suffix]) => readPhase(phase,suffix)));
    const checkedAt = now();
    cache = Object.fromEntries(results.map((result,index) => {
      const [phase] = phases[index];
      const previous = cache[phase];
      const value = result.status === 'fulfilled' ? result.value :
        previous && checkedAt - previous.updatedAt < dayMs ? {...previous, stale: true} : null;
      return [phase,value];
    }));
    retryAt = checkedAt + (results.every(result => result.status === 'fulfilled') ? 60_000 : 20_000);
  }

  return async function load() {
    if (pending || retryAt <= now()) {
      pending ??= update().finally(() => {pending = null;});
      await pending;
    }
    if (!cache.recent && !cache.upcoming) return null;
    function block(entry) {
      if (!entry) return null;
      const {current, ...result} = entry;
      return result;
    }
    const recent = block(cache.recent), upcoming = block(cache.upcoming);
    if (includeCurrent && upcoming && cache.recent && !cache.recent.stale) {
      const completed = new Set(recent.matches.map(match => match.id));
      const matches = new Map(upcoming.matches.filter(match => !completed.has(match.id)).map(match => [match.id, match]));
      for (const match of cache.recent.current) matches.set(match.id, match);
      upcoming.matches = [...matches.values()].sort((a,b) => a.kickoff.localeCompare(b.kickoff)).slice(0,upcomingLimit);
    }
    return {recent, upcoming};
  };
}

function createManUnitedFixtures({json, fetcher = fetch, now = Date.now}) {
  const load = leagueTeamSchedule({league:'700', team:'360', fetcher, now, upcomingLimit:5});
  return async function manUnitedFixtures(req,res) {
    if (req.method !== 'GET') {
      res.setHeader('Allow','GET');
      return json(res,405,{error:'只支持读取曼联赛程'});
    }
    const fixtures = await load();
    return fixtures ? json(res,200,fixtures) : json(res,502,{error:'曼联赛程暂时无法获取'});
  };
}

function createFootballTeamFixtures({json, getStandings, fetcher = fetch, now = Date.now}) {
  const loaders = new Map();
  return async function footballTeamFixtures(req,res) {
    if (req.method !== 'GET') {
      res.setHeader('Allow','GET');
      return json(res,405,{error:'只支持读取球队赛程'});
    }
    const {searchParams} = new URL(req.url,'http://localhost');
    const league = searchParams.get('league'), id = searchParams.get('team');
    if (!leagueSlugs.has(league) || !/^[1-9]\d{0,7}$/.test(id ?? '')) return json(res,400,{error:'请选择支持的联赛和球队'});
    const standings = await getStandings(league);
    if (!standings) return json(res,502,{error:'暂时无法核对积分榜，可稍后重试'});
    const team = standings.teams.find(row => row.id === id);
    if (!team) return json(res,404,{error:'该球队不在这份积分榜上'});
    const key = league + ':' + id;
    if (!loaders.has(key)) {
      if (loaders.size >= 100) loaders.delete(loaders.keys().next().value);
      loaders.set(key, leagueTeamSchedule({league, team:id, fetcher, now, upcomingLimit:38, includeCurrent:true}));
    }
    const fixtures = await loaders.get(key)();
    if (!fixtures) return json(res,502,{error:'球队赛程暂时无法获取'});
    return json(res,200,{...fixtures,team:{id,name:team.name,crestId:team.crestId},league,name:leagueNames.get(league),
      source:`https://www.espn.com/soccer/team/fixtures/_/id/${id}`});
  };
}

function createFootballSchedule({json, fetcher = fetch, now = Date.now}) {
  const cache = new Map();
  const pending = new Map();

  async function fetchDay(date, today, previous) {
    const url = new URL('https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard');
    url.searchParams.set('dates', date.replaceAll('-', ''));
    url.searchParams.set('limit', String(eventLimit));
    let result;
    try {
      const response = await fetcher(url, {signal: requestSignal(7500)});
      if (!response.ok) throw new Error('赛程来源请求失败');
      const {events} = await response.json();
      if (!Array.isArray(events)) throw new Error('赛程来源返回格式有误');
      const checkedAt = now();
      const matches = events.flatMap(event => {
        const match = matchFrom(event);
        if (!match) return [];
        const prices = match.state === 'scheduled' && match.timeConfirmed
          ? prematchPrices(event.competitions?.[0]) : null;
        return [{...match, ...(prices ? {prices, oddsObservedAt: checkedAt} : {})}];
      });
      result = {
        matches, updatedAt: checkedAt, partial: events.length >= eventLimit,
        retryAt: checkedAt + (date < dayOffset(today, -1) ? 900_000 : 55_000)
      };
    } catch {
      result = {
        ...(previous?.updatedAt != null && now() - previous.updatedAt < dayMs ? previous : {matches: [], updatedAt: null}),
        partial: true, retryAt: now() + 20_000
      };
    }
    cache.set(date, result);
    return result;
  }

  function readDay(date, today) {
    const previous = cache.get(date);
    if (previous?.retryAt > now()) return previous;
    if (pending.has(date)) return pending.get(date);
    if (pending.size >= 8) return {...previous, partial: true};
    const task = fetchDay(date, today, previous).finally(() => pending.delete(date));
    pending.set(date, task);
    return task;
  }

  async function loadMatch(league, id) {
    const slug = leagueSlugs.get(league);
    if (!slug || !/^[1-9]\d{0,12}$/.test(id)) return null;
    const response = await fetcher(`https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/summary?event=${id}`,
      {signal: requestSignal(6000)});
    if (!response.ok) throw new Error('比赛结果来源请求失败');
    const {header} = await response.json();
    if (String(header?.id) !== id || String(header.league?.id) !== league ||
        String(header.competitions?.[0]?.id) !== id) return null;
    return readFixture(header, id, league, league === championsLeague);
  }

  async function loadSchedule(requestedDate) {
    const today = beijingDay.format(now());
    const minDate = dayOffset(today, -30), maxDate = dayOffset(today, 90);
    const date = requestedDate ?? today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        dayOffset(date, 0) !== date || date < minDate || date > maxDate) {
      return null;
    }
    const firstSourceDay = dayOffset(minDate, -1);
    for (const key of cache.keys()) {
      if (key < firstSourceDay || key > maxDate) cache.delete(key);
    }
    // Late evening matches from the provider's previous date can start after midnight in Beijing.
    const days = await Promise.all([readDay(dayOffset(date, -1), today), readDay(date, today)]);
    if (days.every(day => day.updatedAt == null)) throw new Error('赛程暂时无法获取');
    const matches = new Map();
    for (const day of days) {
      for (const match of day.matches || []) {
        if (match.date === date) matches.set(match.id, match);
      }
    }
    return {
      date, today, minDate, maxDate, partial: days.some(day => day.partial),
      updatedAt: new Date(Math.min(...days.map(day => day.updatedAt).filter(time => time != null))).toISOString(),
      leagues: LEAGUES.map(([id, name]) => ({id, name})),
      matches: [...matches.values()].sort((a, b) => a.kickoff.localeCompare(b.kickoff))
    };
  }
  async function footballSchedule(req,res) {
    if(req.method!=='GET'){
      res.setHeader('Allow','GET');
      return json(res,405,{error:'只支持读取赛程'});
    }
    try{
      const schedule=await loadSchedule(new URL(req.url,'http://localhost').searchParams.get('date'));
      return schedule?json(res,200,schedule):json(res,400,{error:'请选择过去 30 天或未来 90 天内的日期'});
    }catch{
      return json(res,502,{error:'赛程暂时无法获取'});
    }
  }
  footballSchedule.load=loadSchedule;
  footballSchedule.match=loadMatch;
  return footballSchedule;
}

const standingFields = [
  ['rank', 'rank'], ['points', 'points'], ['played', 'gamesPlayed'],
  ['wins', 'wins'], ['draws', 'ties'], ['losses', 'losses'],
  ['goalsFor', 'pointsFor'], ['goalsAgainst', 'pointsAgainst'], ['goalDifference', 'pointDifferential']
];

// 常规名额。欧战表现奖励、杯赛冠军等可能影响赛季结束后的实际晋级名单。
const standingsZones = {
  '700': {championsThrough: 4, relegationFrom: 18},
  '740': {championsThrough: 4, relegationFrom: 18},
  '730': {championsThrough: 4, relegationFrom: 18},
  '720': {championsThrough: 4, relegationFrom: 17, relegationPlayoff: 16},
  '710': {championsThrough: 3, championsQualifying: 4, relegationFrom: 17, relegationPlayoff: 16}
};

function standingZone(league, rank) {
  if (league === championsLeague) {
    if (rank <= 8) return 'round-of-16';
    return rank <= 24 ? 'knockout-playoff' : 'elimination';
  }
  const zones = standingsZones[league];
  if (rank <= zones.championsThrough) return 'champions';
  if (rank === zones.championsQualifying) return 'champions-qualifying';
  if (rank === zones.relegationPlayoff) return 'relegation-playoff';
  if (rank >= zones.relegationFrom) return 'relegation';
  return null;
}

function readStandings(data, league) {
  const season = data?.season?.year;
  const groups = data?.children;
  const group = league === championsLeague ? groups?.find(item => item.name === 'League Phase') : groups?.[0];
  const entries = group?.standings?.entries;
  if (!Number.isInteger(season) || !Array.isArray(entries) || !entries.length) {
    throw new Error('积分榜格式有误');
  }
  const teamIds = new Set();
  const teams = entries.map(({team, stats}) => {
    const id = String(team?.id);
    if (!/^\d+$/.test(id) || teamIds.has(id) || !Array.isArray(stats)) {
      throw new Error('积分榜球队资料有误');
    }
    teamIds.add(id);
    const values = new Map(stats.map(stat => [stat.name, stat.value]));
    const numbers = Object.fromEntries(standingFields.map(([label, source]) => [label, values.get(source)]));
    if (!Object.values(numbers).every(Number.isInteger) || numbers.rank < 1) {
      throw new Error('积分榜统计资料不完整');
    }
    return {id, name: footballTeamName(team, league === championsLeague), crestId: footballTeamCrestId(team),
      ...numbers, zone: standingZone(league, numbers.rank)};
  });
  return {season, teams: teams.sort((a,b) => a.rank - b.rank)};
}

function createFootballStandings({json, fetcher = fetch, now = Date.now}) {
  const cache = new Map(), pending = new Map();

  async function update(league, previous) {
    let entry;
    try {
      const response = await fetcher(`https://site.api.espn.com/apis/v2/sports/soccer/${leagueSlugs.get(league)}/standings`, {
        signal: requestSignal(7500)
      });
      if (!response.ok) throw new Error('无法连接积分榜来源');
      const standings = readStandings(await response.json(), league);
      const checkedAt = now();
      entry = {
        retryAt: checkedAt + 120_000,
        data: {...standings, updatedAt: new Date(checkedAt).toISOString(), stale: false}
      };
    } catch {
      const data = previous?.data;
      entry = {
        retryAt: now() + 20_000,
        data: data && now() - Date.parse(data.updatedAt) < dayMs ? {...data, stale: true} : null
      };
    }
    cache.set(league, entry);
    return entry;
  }

  async function load(league) {
    let entry = cache.get(league);
    if (!(entry?.retryAt > now())) {
      if (!pending.has(league)) {
        pending.set(league, update(league, entry).finally(() => pending.delete(league)));
      }
      entry = await pending.get(league);
    }
    return entry.data;
  }
  async function footballStandings(req, res) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return json(res, 405, {error: '只支持读取积分榜'});
    }
    const league = new URL(req.url, 'http://localhost').searchParams.get('league') ?? '700';
    if (!leagueSlugs.has(league)) return json(res, 400, {error: '请选择支持的联赛'});
    const data = await load(league);
    if (!data) return json(res, 502, {error: '积分榜暂时无法获取'});
    const source = 'https://www.espn.com/soccer/standings/_/league/' + leagueSlugs.get(league);
    return json(res, 200, {league, name: leagueNames.get(league), source, ...data});
  }
  footballStandings.load = load;
  return footballStandings;
}

module.exports = {createFootballSchedule, createFootballStandings, createManUnitedFixtures, createFootballTeamFixtures};
