'use strict';
const {parseTencentIndex} = require('./macro');

const EASTMONEY = 'https://datacenter-web.eastmoney.com/api/data/v1/get?';
const TENCENT = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=';
const PAGE_SIZE = 800;
const OLDER_PERIODS = [
  ['2010-01-01','2015-12-31'],
  ['2016-01-01','2021-12-31']
];

function parseMarginPage(body) {
  const {success, result} = JSON.parse(body);
  if (!success || !Array.isArray(result?.data) || !result.data.length ||
      !Number.isInteger(result.pages) || result.pages < 1 || result.pages > 20) {
    throw Error('沪深京融资余额暂不可用');
  }
  const rows = result.data.flatMap(row => {
    const date = String(row.DIM_DATE ?? '').slice(0, 10);
    const balance = Number(row.RZYE);
    // Eastmoney reports the ratio in percentage points, e.g. 2.49 means 2.49%.
    const ratio = Number(row.RZYEZB);
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(balance) && balance > 0
      ? [{date, balance, ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : null}] : [];
  });
  if (!rows.length) throw Error('缺少有效融资余额');
  return {rows, pages: result.pages};
}

function createMarginBalanceLoader({request, cached, now}) {
  const loadPage = (page, before) => cached(`margin-page:${before ?? 'latest'}:${page}`,before?21600000:300000,async()=>{
    const query = new URLSearchParams({
      reportName:'RPTA_RZRQ_LSHJ',columns:'DIM_DATE,RZYE,RZYEZB',sortColumns:'DIM_DATE',
      sortTypes:'-1',pageSize:String(PAGE_SIZE),pageNumber:String(page),source:'WEB',client:'WEB'
    });
    if (before) query.set('filter',`(DIM_DATE<'${before}')`);
    return parseMarginPage(await request(EASTMONEY+query,null,8000));
  });
  const loadCloses = (start,end,ttl) => cached('margin-sse:'+start+':'+end,ttl,async()=>{
    const param = ['sh000001','day',start,end,'2000','qfq'].join(',');
    return parseTencentIndex(await request(TENCENT+param,null,8000),'sh000001');
  });

  let lastGood;
  return () => cached('margin-balance',300000,async()=>{
    try {
      const date = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short'}).format(now());
      // The newest block advances by year, keeping each requested block under 2,000 trades.
      const blocks = [...OLDER_PERIODS];
      const year = Number(date.slice(0,4));
      for(let start=2022;start<=year;start+=5){
        blocks.push([`${start}-01-01`,start+4>=year?date:`${start+4}-12-31`]);
      }
      const [first, closeBlocks] = await Promise.all([
        loadPage(1),
        Promise.all(blocks.map(([start,end])=>loadCloses(start,end,end===date?300000:86400000)))
      ]);
      let olderPages = [];
      if (first.pages > 1) {
        // Date-bound historical pages stay consistent when a new session shifts the latest page.
        const before = first.rows.at(-1).date;
        const older = await loadPage(1,before);
        olderPages = [older,...await Promise.all(Array.from({length:older.pages-1},(_,i)=>loadPage(i+2,before)))];
      }
      const closeByDate = new Map(closeBlocks.flat().filter(row=>row.date<=date).map(row=>[row.date,row.value]));
      const byDate = new Map([...olderPages,first].flatMap(page=>page.rows).map(row=>[row.date,row]));
      const history = [...byDate.values()].filter(row=>row.date<=date && closeByDate.has(row.date))
        .sort((a,b)=>a.date.localeCompare(b.date)).map(row=>({...row,close:closeByDate.get(row.date)}));
      if(history.length < 2 || (lastGood && history.at(-1).date < lastGood.history.at(-1).date)) {
        throw Error('融资余额与上证指数的共同交易日数据不完整');
      }
      lastGood = {history,fetchedAt:now()};
      return lastGood;
    } catch(error) {
      if(lastGood) return {...lastGood,stale:true};
      throw error;
    }
  });
}

module.exports = {createMarginBalanceLoader,parseMarginPage};
