'use strict';

const SOURCE = 'https://pc.dongqiudi.com/data';
const SCOPES = new Set(['person', 'team']);
const METRIC = /^[a-z][a-z0-9_]{0,39}$/;
const FRESH_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;

function sourceUrl(scope, metric) {
  const query = new URLSearchParams({cid:'4', sport:'soccer', tab:scope, type:metric});
  return SOURCE + '?' + query;
}

function cellText(markup) {
  const entities = {amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' '};
  return markup.replace(/<[^>]*>/g, '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
    if (code[0] !== '#') return entities[code] ?? entity;
    const point = code[1].toLowerCase() === 'x' ? Number.parseInt(code.slice(2),16) : Number(code.slice(1));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  }).replace(/\s+/g, ' ').trim();
}

function parseEplRanking(html, scope, metric) {
  const league = html.match(/<div class="dp-league-item dp-league-item--active"[^>]*>[\s\S]*?<span class="dp-league-item__name"[^>]*>([^<]+)<\/span>/)?.[1];
  if (league !== '英超') throw Error('来源页面不是英超');
  const metrics = new Map();
  let active = null;
  for (const [, href, css, label] of html.matchAll(/<a href="([^"]+)" class="(dp-type-tab(?: [^"]+)?)"[^>]*>([^<]+)<\/a>/g)) {
    if (!href.startsWith('/data?')) continue;
    const query = new URLSearchParams(cellText(href).split('?')[1]);
    const key = query.get('type');
    if (query.get('cid') !== '4' || query.get('tab') !== scope || !METRIC.test(key ?? '')) continue;
    metrics.set(key, {key, label:cellText(label)});
    if (css.split(' ').includes('dp-type-tab--active')) active = key;
  }
  const selected = metrics.get(metric);
  if (!selected || active !== metric) throw Error('来源返回了其它榜单');

  const table = html.match(/<table class="dp-table"[^>]*>([\s\S]*?)<\/table>/)?.[1];
  if (!table && !/<div class="dp-empty"[^>]*>\s*暂无[^<]*<\/div>/.test(html)) throw Error('来源缺少榜单');
  const body = table?.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/)?.[1] ?? '';
  const rows = [];
  for (const [, row] of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) => cellText(cell));
    if (cells.length !== (scope === 'person' ? 4 : 3) || !/^[1-9]\d*$/.test(cells[0]) || cells.slice(1).some(cell => !cell)) {
      throw Error('来源榜单的列格式已变化');
    }
    const [rank, name] = cells;
    rows.push({rank:Number(rank), name, team:scope === 'person' ? cells[2] : name, value:cells.at(-1)});
  }
  if (table && !rows.length) throw Error('来源榜单没有可识别的行');
  return {label:selected.label, metrics:[...metrics.values()], rows};
}

function createEplRankings({json, fetcher = fetch, now = Date.now}) {
  const cache = new Map();
  const pending = new Map();

  async function update(scope, metric, previous) {
    const source = sourceUrl(scope, metric);
    let entry;
    try {
      const response = await fetcher(source, {signal:AbortSignal.timeout(8000)});
      if (!response.ok) throw Error('英超榜单暂不可用');
      const data = parseEplRanking(await response.text(), scope, metric);
      entry = {expires:now()+FRESH_MS, data:{scope, metric, source, ...data, updatedAt:new Date(now()).toISOString(), stale:false}};
    } catch {
      entry = {expires:now()+RETRY_MS, data:previous ? {...previous, stale:true} : null};
    }
    const key = scope+':'+metric;
    if (cache.has(key)) cache.delete(key);
    else if (cache.size >= 64) {
      const current = now();
      for (const [id, item] of cache) if (item.expires <= current) cache.delete(id);
      if (cache.size >= 64) cache.delete(cache.keys().next().value);
    }
    cache.set(key, entry);
    return entry.data;
  }

  function load(scope, metric) {
    const key = scope+':'+metric;
    const previous = cache.get(key);
    if (previous?.expires > now()) {
      cache.delete(key);
      cache.set(key, previous);
      return Promise.resolve(previous.data);
    }
    if (!pending.has(key)) pending.set(key, update(scope,metric,previous?.data).finally(() => pending.delete(key)));
    return pending.get(key);
  }

  return async function eplRankings(req, res) {
    if (req.method !== 'GET') return json(res,405,{error:'请求方法不支持'});
    const {searchParams} = new URL(req.url,'http://localhost');
    const scope = searchParams.get('scope') ?? 'person';
    const metric = searchParams.get('metric') ?? 'goals';
    if (!SCOPES.has(scope) || !METRIC.test(metric)) return json(res,400,{error:'请选择支持的英超榜单'});
    if (metric !== 'goals') {
      const catalogue = await load(scope,'goals');
      if (!catalogue) return json(res,502,{error:'暂时无法读取英超榜单，请稍后刷新'});
      if (!catalogue.metrics.some(item => item.key === metric)) return json(res,400,{error:'请选择支持的英超榜单'});
    }
    const data = await load(scope,metric);
    if (!data) return json(res,502,{error:'暂时无法读取此榜单，请稍后刷新'});
    return json(res,200,data);
  };
}

module.exports = {createEplRankings, parseEplRanking};
