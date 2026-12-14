'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createMarginBalanceLoader} = require('../lib/margin-balance');

test('daily refresh keeps history continuous and falls back to the last release on failure', async () => {
  const dates = ['2026-11-24','2026-11-25','2026-11-26','2026-11-27','2026-11-30'];
  let clock = Date.parse('2026-11-30T08:00:00+08:00');
  let latest = 3;
  let upstreamAvailable = true;
  const entries = new Map();
  const cached = async (key,ttl,load) => {
    const entry = entries.get(key);
    if (entry?.expires > clock) return entry.value;
    const value = await load();
    entries.set(key,{expires:clock+ttl,value});
    return value;
  };
  const request = async url => {
    const query = new URL(url).searchParams;
    if (query.has('param')) {
      const day = dates.slice(0,latest+1).map((date,index)=>[date,0,3000+index]);
      return JSON.stringify({code:0,data:{sh000001:{day}}});
    }
    if (!upstreamAvailable) throw Error('offline');
    const before = query.get('filter')?.match(/'([^']+)'/)[1];
    const page = Number(query.get('pageNumber'));
    const rows = dates.slice(0,latest+1).reverse().filter(date=>!before||date<before);
    const data = rows.slice((page-1)*2,page*2).map(date=>({DIM_DATE:date,RZYE:2e12,RZYEZB:2.5}));
    return JSON.stringify({success:true,result:{pages:Math.ceil(rows.length/2),data}});
  };
  const load = createMarginBalanceLoader({request,cached,now:()=>clock});

  assert.deepEqual((await load()).history.map(row=>row.date),dates.slice(0,-1));
  clock += 15*60*1000;
  latest++;
  const refreshed = await load();
  assert.deepEqual(refreshed.history.map(row=>row.date),dates);
  assert.equal(refreshed.history.at(-1).close,3004);

  clock += 15*60*1000;
  upstreamAvailable = false;
  assert.deepEqual(await load(),{...refreshed,stale:true});
});
