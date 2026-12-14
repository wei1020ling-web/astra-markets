'use strict';

const {verifiedShares}=require('./sim-equities');
const exchanges = new Map([['沪A','sh'],['沪B','sh'],['深A','sz'],['深B','sz'],['京A','bj'],['北A','bj']]);
const fundDirectoryUrl = 'https://fund.eastmoney.com/js/fundcode_search.js';
const limit = 10;

function parseStockSearch(body) {
  const table = JSON.parse(body).QuotationCodeTable;
  if (!table || (table.Data !== null && !Array.isArray(table.Data))) {
    throw new Error('证券名称搜索暂不可用');
  }
  const results = new Map();
  for (const item of table.Data ?? []) {
    const quote = /^([01])\.(\d{6})$/.exec(item?.QuoteID);
    const name = typeof item?.Name === 'string' ? item.Name.trim() : '';
    if (!quote || quote[2] !== item.Code || !name) continue;
    const [,market,number] = quote;
    const isFund = item.SecurityTypeName === '基金' && String(item.SecurityType) === '8';
    const exchange = isFund ? (market === '1' ? 'sh' : 'sz') : exchanges.get(item.SecurityTypeName);
    if (!exchange) continue;
    const code = exchange + number;
    results.set(code,{code,name,category:isFund ? '场内基金' : item.SecurityTypeName});
  }
  return [...results.values()].slice(0,limit);
}

function parseTencentSearch(body,market='cn') {
  const assignment = /^v_hint=("(?:\\.|[^"\\])*");?$/.exec(body.trim());
  if (!assignment) throw new Error('证券名称搜索暂不可用');
  const results = new Map();
  for (const entry of JSON.parse(assignment[1]).split('^')) {
    const [exchange,number,name,,type] = entry.split('~');
    if(market==='us'){
      const symbol=/^([A-Z]{1,5}(?:\.[A-Z])?)\.(?:OQ|N|AM)$/.exec(number?.toUpperCase())?.[1];
      if(exchange==='us'&&symbol&&type==='GP'&&name)
        results.set('us'+symbol,{code:'us'+symbol,name,category:'美股'});
      continue;
    }
    if(market==='hk'||market===true){
      if(exchange==='hk'&&/^[0-7]\d{4}$/.test(number)&&type==='GP'&&name)
        results.set(exchange+number,{code:exchange+number,name,category:'港股'});
      continue;
    }
    const category = type==='ETF'||type==='LOF' ? '场内基金' : type==='GP-A'||type==='GP-B' ? '股票' : null;
    if (!category || !/^(sh|sz|bj)$/.test(exchange) || !/^\d{6}$/.test(number) || !name) continue;
    const code = exchange+number;
    results.set(code,{code,name,category});
  }
  return [...results.values()].slice(0,limit);
}

function nameKey(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
}

function parseFundDirectory(body) {
  const archive = /^var\s+r\s*=\s*(\[[\s\S]*\]);?$/.exec(body.trim());
  if (!archive) throw new Error('基金名称目录暂不可用');
  const entries = JSON.parse(archive[1]);
  if (!Array.isArray(entries) || !entries.length) throw new Error('基金名称目录为空');
  return entries.flatMap(row => {
    if (!Array.isArray(row)) return [];
    const [code,,name,category] = row;
    if (!/^\d{6}$/.test(code) || typeof name !== 'string' || !name.trim()) return [];
    return [{code,name,category:typeof category === 'string' ? category : '公募基金',key:nameKey(name)}];
  });
}

function fundMatchRank(term, name) {
  if (name === term) return 0;
  if (name.startsWith(term)) return 1;
  if (name.includes(term)) return 2;
  // Common short names omit words between the manager and the fund theme.
  if (term.length < 4 || !name.startsWith(term.slice(0,2))) return -1;
  let last = 1;
  for (const letter of term.slice(2)) {
    last = name.indexOf(letter,last + 1);
    if (last < 0) return -1;
  }
  return 3;
}

function searchFundDirectory(entries, query) {
  const term = nameKey(query);
  if (!term) return [];
  const matches = entries.flatMap(entry => {
    const rank = term === entry.code ? 0 : fundMatchRank(term,entry.key);
    return rank<0 ? [] : [{entry,rank}];
  });
  return matches.sort((a,b) => a.rank-b.rank || a.entry.name.length-b.entry.name.length)
    .slice(0,limit).map(({entry:{code,name,category}}) => ({code,name,category}));
}

function createWatchSearch(request,cached) {
  let lastDirectory = null;

  async function loadDirectory() {
    try {
      lastDirectory = await cached('watch-fund-directory',6*60*60*1000,async () =>
        parseFundDirectory(await request(fundDirectoryUrl,null,10000,6000000)));
    } catch (error) {
      if (!lastDirectory) throw error;
    }
    return lastDirectory;
  }

  return async function search(kind,query) {
    try {
      if(kind==='sim'){
        const hk=cached('sim-hk-search:'+query.toLowerCase(),300000,async()=>{
          const url='https://smartbox.gtimg.cn/s3/?'+new URLSearchParams({q:query,t:'hk'});
          return parseTencentSearch(await request(url,'gb18030',3500,250000),'hk');
        });
        const us=cached('sim-us-search:'+query.toLowerCase(),300000,async()=>{
          const url='https://smartbox.gtimg.cn/s3/?'+new URLSearchParams({q:query,t:'us'});
          return parseTencentSearch(await request(url,'gb18030',3500,250000),'us');
        });
        const results=await Promise.allSettled([search('stock',query),hk,us]);
        const domestic=results[0].value??[];
        const overseas=results.slice(1).flatMap(result=>result.value??[]);
        if(!overseas.length){
          if(results.every(result=>result.status==='rejected'))throw results[0].reason;
          return domestic;
        }
        const symbols=overseas.map(({code})=>code.startsWith('hk')?'r_'+code:code).join(',');
        const approved=await cached('sim-shares:'+symbols,300000,async()=>{
          const raw=await request('https://qt.gtimg.cn/q='+symbols,'gb18030',3500,250000);
          const shares=verifiedShares(raw);
          if(!shares.size&&!raw.includes('~'))throw Error('无法确认证券类型');
          return shares;
        }).catch(error=>{if(domestic.length)return new Map();throw error;});
        const stocks=overseas.filter(row=>approved.has(row.code)).map(row=>({...row,name:approved.get(row.code)}));
        const term=nameKey(query),exact=stocks.filter(row=>
          nameKey(row.name)===term||nameKey(row.name.replace(/-(?:W|S|SW|B|SB|WB|WVR)$/i,''))===term||nameKey(row.code.slice(2))===term);
        // Prefer an exact issuer or symbol while keeping distinct listings and share classes.
        return exact.length?[...domestic.filter(row=>nameKey(row.name)===term),...exact]:[...domestic,...stocks];
      }
      if (kind === 'fund') return searchFundDirectory(await loadDirectory(),query);
      return await cached('watch-stock-search:'+query.toLowerCase(),300000,async () => {
        const eastParams = new URLSearchParams({input:query,type:'14',count:'25'});
        const tencentParams = new URLSearchParams({q:query,t:'all'});
        const sources = [
          ['https://searchapi.eastmoney.com/api/suggest/get?'+eastParams, null, parseStockSearch],
          ['https://smartbox.gtimg.cn/s3/?'+tencentParams, 'gb18030', parseTencentSearch],
        ];
        let matches;
        for (const [url,encoding,parse] of sources) {
          try {
            matches = parse(await request(url,encoding,5000,250000));
            if (matches.length) return matches;
          } catch (_) { /* Try the other market-data provider. */ }
        }
        if (matches) return matches;
        throw new Error('证券名称搜索暂不可用');
      });
    } catch (_) {
      throw new Error('名称搜索暂不可用，请稍后重试');
    }
  };
}

module.exports = {createWatchSearch,parseStockSearch,parseTencentSearch,parseFundDirectory,searchFundDirectory};
