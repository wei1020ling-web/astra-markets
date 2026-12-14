'use strict';

const source = 'https://api.jolpi.ca/ergast/f1/';
// Formula 1 published the race date before the exact session times.
const announcedOpener = {
  season: 2027, round: 1, raceName: 'Bahrain Grand Prix', date: '2027-03-14',
  Circuit: { circuitId: 'bahrain', circuitName: 'Bahrain International Circuit', Location: { locality: 'Sakhir', country: 'Bahrain' } },
  FirstPractice: { date: '2027-03-12' }, SprintQualifying: { date: '2027-03-12' },
  Sprint: { date: '2027-03-13' }, Qualifying: { date: '2027-03-13' },
};
const openerSource = 'https://www.formula1.com/en/racing/2027/bahrain';
const sessionNames = [
  ['FirstPractice', '一练'], ['SecondPractice', '二练'], ['ThirdPractice', '三练'],
  ['SprintQualifying', '冲刺排位'], ['Sprint', '冲刺赛'], ['Qualifying', '排位赛'],
];

function timestamp(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || !/^\d{2}:\d{2}:\d{2}Z$/.test(time ?? '')) return null;
  const value = Date.parse(date + 'T' + time);
  return Number.isFinite(value) ? value : null;
}

function race(row) {
  const season = Number(row.season), round = Number(row.round);
  const name = row.raceName;
  if (!Number.isInteger(season) || !Number.isInteger(round) || round < 1 ||
      typeof name !== 'string' || !name || !/^\d{4}-\d{2}-\d{2}$/.test(row.date ?? '')) return null;
  const startsAt = timestamp(row.date, row.time);
  const sessions = sessionNames.flatMap(([key, label]) => {
    const session = row[key] ?? (key === 'SprintQualifying' ? row.SprintShootout : null);
    if (!session || !/^\d{4}-\d{2}-\d{2}$/.test(session.date ?? '')) return [];
    return [{ label, date: session.date, startsAt: timestamp(session.date, session.time) }];
  });
  sessions.push({ label: '正赛', date: row.date, startsAt });
  sessions.sort((a, b) => a.date.localeCompare(b.date) || (a.startsAt ?? Infinity) - (b.startsAt ?? Infinity));
  const circuitId = row.Circuit?.circuitId;
  return {
    season, round, name, date: row.date, startsAt, sessions,
    id: typeof circuitId === 'string' && /^[a-z0-9_]+$/.test(circuitId)
      ? season + ':' + circuitId + ':' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-') : null,
    circuit: row.Circuit?.circuitName ?? '',
    location: [row.Circuit?.Location?.locality, row.Circuit?.Location?.country].filter(Boolean).join(', '),
  };
}

function list(data, key) {
  if (!Array.isArray(data?.[key])) throw new Error('F1 数据格式暂不可用');
  return data[key];
}

const driverName = driver => [driver?.givenName, driver?.familyName].filter(Boolean).join(' ');
const driverEntry = row => ({
  id: row.Driver?.driverId ?? null, name: driverName(row.Driver), team: row.Constructor?.name ?? '',
});

function ranked(rows, details) {
  return rows.flatMap(row => {
    const rank = Number(row.position);
    const item = details(row);
    if (!Number.isInteger(rank) || rank < 1 || !item.name) return [];
    return [{ rank, ...item }];
  }).sort((a, b) => a.rank - b.rank);
}

function standings(data, type) {
  const published = list(data.StandingsTable, 'StandingsLists')[0];
  if (!published) return { round: 0, rows: [] };
  const drivers = type === 'driver';
  const rows = ranked(list(published, drivers ? 'DriverStandings' : 'ConstructorStandings'), row => ({
    name: drivers ? driverName(row.Driver) : row.Constructor?.name,
    team: drivers ? row.Constructors?.at(-1)?.name ?? '' : '',
    points: Number(row.points),
    wins: Number(row.wins),
  }));
  return { round: Number(published.round) || 0, rows };
}

function latestRace(data) {
  const row = list(data.RaceTable, 'Races')[0];
  const event = row && race(row);
  if (!event) return null;
  const podium = ranked(list(row, 'Results').filter(result =>
    result.positionText === undefined || result.positionText === result.position), driverEntry).filter(result => result.rank <= 3);
  return podium.length ? { ...event, podium } : null;
}

function qualifying(data) {
  const row = list(data.RaceTable, 'Races')[0];
  const event = row && race(row);
  if (!event?.id) return null;
  const drivers = ranked(list(row, 'QualifyingResults'), driverEntry).filter(driver => driver.id);
  return { raceId: event.id, drivers };
}

function calendar(data) {
  return list(data.RaceTable, 'Races').map(race).filter(Boolean).sort((a, b) => a.round - b.round);
}

function createF1({ request, cached, now, shanghaiNow }) {
  const previous = new Map();
  const read = (path, parse) => cached('f1:' + path, 5 * 60_000, async () => {
    try {
      const text = await request(source + path + '/?limit=60', 'utf-8', 5000, 300000);
      const data = parse(JSON.parse(text).MRData);
      previous.set(path, { data, at: now() });
      return { data };
    } catch {
      const cached = previous.get(path);
      return { data: cached && now() - cached.at < 86400_000 ? cached.data : null, stale: true };
    }
  });
  function clock() {
    const current = now(), today = shanghaiNow(current).date;
    return {
      current, today, season: Number(today.slice(0, 4)),
      upcoming: row => row.startsAt === null ? row.date >= today : row.startsAt > current,
    };
  }
  const getCalendar = season => read(season + '/races', calendar);

  async function nextRace(races, { today, season, upcoming }, completedRound = 0) {
    const active = races.data?.find(row => row.round > completedRound && upcoming(row));
    if (active) return { race: active, stale: Boolean(races.stale) };
    if (season === announcedOpener.season && !races.data?.length && announcedOpener.date >= today) {
      return { race: { ...race(announcedOpener), source: openerSource }, stale: Boolean(races.stale) };
    }
    if (races.data?.length) {
      const following = await getCalendar(season + 1);
      const next = following.data?.find(upcoming);
      if (next) return { race: next, stale: Boolean(races.stale || following.stale) };
      if (season + 1 === announcedOpener.season && announcedOpener.date >= today) {
        return { race: { ...race(announcedOpener), source: openerSource }, stale: Boolean(races.stale || following.stale) };
      }
      return { race: null, stale: Boolean(races.stale || following.stale) };
    }
    return { race: null, stale: Boolean(races.stale) };
  }

  async function loadF1() {
    const timing = clock(), { current, today, season, upcoming } = timing;
    const [races, result, drivers, teams] = await Promise.all([
      getCalendar(season),
      read(season + '/last/results', latestRace),
      read(season + '/driverstandings', data => standings(data, 'driver')),
      read(season + '/constructorstandings', data => standings(data, 'constructor')),
    ]);
    const official = result.data;
    const latest = official && (official.startsAt === null ? official.date <= today : official.startsAt <= current)
      ? official : null;
    const completedRound = Math.max(latest?.round ?? 0, drivers.data?.round ?? 0, teams.data?.round ?? 0);
    const next = await nextRace(races, timing, completedRound);
    const calendarRows = races.data?.map(row => ({
      ...row, status: row.round <= completedRound ? 'completed' : upcoming(row) ? 'scheduled' : 'pending',
    })) ?? null;
    return {
      season, races: calendarRows, next: next.race, latest,
      drivers: drivers.data, teams: teams.data,
      stale: next.stale || [races, result, drivers, teams].some(part => part.stale),
    };
  }

  async function contest() {
    const timing = clock();
    const next = await nextRace(await getCalendar(timing.season), timing);
    const event = next.race;
    if (next.stale) return { race: event, status: 'unavailable', drivers: [] };
    if (!event?.id || event.startsAt === null) return { race: event, status: 'schedule', drivers: [] };
    if (event.sessions.find(session => session.label === '排位赛')?.startsAt > timing.current) {
      return { race: event, status: 'qualifying', drivers: [] };
    }
    const grid = await read(event.season + '/' + event.round + '/qualifying', qualifying);
    if (grid.stale) return { race: event, status: 'unavailable', drivers: [] };
    const drivers = grid.data?.raceId === event.id ? grid.data.drivers : [];
    return { race: event, status: drivers.length ? 'open' : 'qualifying', drivers };
  }

  async function result(pick) {
    const schedule = await getCalendar(pick.season);
    const listed = schedule.data?.find(row => row.id === pick.raceId);
    const startsAt = listed ? listed.startsAt ?? Date.parse(listed.date + 'T23:59:59Z') : pick.startsAt;
    if (now() < startsAt + 75 * 60_000) return null;
    const official = await read(pick.season + '/' + (listed?.round ?? pick.round) + '/results', latestRace);
    if (official.stale) return null;
    const winner = official.data?.id === pick.raceId && official.data.podium.find(driver => driver.rank === 1);
    if (winner?.id) return { winnerId: winner.id, winnerName: winner.name };
    // Wait for a confirmed read of both feeds before refunding a race without a result.
    if (!schedule.stale && schedule.data?.length && now() >= startsAt + 7 * 86400_000) return { void: true };
    return null;
  }

  return { board: loadF1, contest, result };
}

module.exports = { createF1 };
