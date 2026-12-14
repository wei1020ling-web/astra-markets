'use strict';

const companyFeed='https://aikosolar.com/category/cn/cn-article/cn-news/feed/';
const sina='https://money.finance.sina.com.cn';
const companyHosts=new Set(['aikosolar.com','www.aikosolar.com']);
const mediaHosts=new Set(['finance.sina.com.cn','stock.finance.sina.com.cn','cj.sina.cn','t.cj.sina.cn','k.sina.cn']);
const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
const names=/爱旭|600732|\bAIKO\b/i;
const count=20;
const routineNews=/(?:业绩说明会|业绩交流会|业绩发布会|投资者关系活动记录|股东人数|股东户数|大宗交易|主力资金|融资融券|融资(?:买入|净买入|余额)|无逾期担保|为子公司提供担保的进展|证券事务代表|法律意见书|核查意见|保荐工作报告|解除限售条件成就|可行性分析报告|会议决议公告|会议通知|传闻|网传|何时|会不会)/;
const routineUnlock=/(?:解禁|解除限售|限售股|限制性股票).{0,20}(?:解禁|上市|流通)|解禁$/;
const importantTopics=[
  ['监管风险',/(?:立案调查|立案告知书|行政处罚|监管警示函|纪律处分|退市风险|债务违约|重大诉讼|重大仲裁|逾期债务|担保逾期)/],
  ['财报业绩',/(?:[一二三四1-4]季度报告|中期报告|半年度报告|年度报告|年报|半年报|[一二三四]季报|业绩(?:预告|快报|预增|预减)|扭亏(?:为盈)?|首亏|续亏|净利润.{0,16}(?:增长|下降|同比|亏损))/],
  ['资本与股权',/(?:重大资产重组|控制权(?:变更|拟变更)|实际控制人.{0,8}(?:变更|发生变化)|(?:控股股东|一致行动人|实际控制人|持股[5５]%以上股东|大股东).{0,16}(?:增持|减持|质押)|权益变动报告书|股份回购|回购(?!注销).{0,6}(?:股份|股票)|(?:定增|向特定对象发行|非公开发行|可转换公司债券)|(?:限售股.{0,18}(?:解禁|上市流通)|限制性股票.{0,22}(?:解禁|上市流通)|解除限售暨上市|[\d.]+万股.{0,12}上市流通)|(?:分红|利润分配)(?:方案|预案|实施))/],
  ['重大经营进展',/(?:中标|重大(?:合同|订单|项目|投资)|签署.{0,18}(?:设备采购合同|销售合同|供货合同|采购合同|投资协议|投资合同)|签订.{0,18}(?:设备采购合同|销售合同|供货合同|采购合同|投资协议|投资合同)|新签.{0,12}(?:订单|合同)|产能.{0,12}(?:投产|扩建|升级改造|建设)|(?:项目|基地).{0,12}(?:开工|投产|并网|达产|停产)|(?:投建|扩建).{0,12}(?:项目|产线|生产线|基地))/]
];

function importantTopic(title,kind){
  const normalized=title.normalize('NFKC').replace(/\s/g,'');
  if(routineNews.test(normalized))return null;
  if(kind==='media'&&routineUnlock.test(normalized)&&!/(?:首发|控股股东|大股东|定增|战略配售)/.test(normalized))return null;
  return importantTopics.find(([,pattern])=>pattern.test(normalized))?.[0]??null;
}

function plain(text){
  return String(text??'').replace(/^<!\[CDATA\[|\]\]>$/g,'').replace(/<[^>]+>/g,'')
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(_,value)=>{
      if(value.startsWith('#')){
        const code=value[1].toLowerCase()==='x'?parseInt(value.slice(2),16):Number(value.slice(1));
        return code>0&&code<=0x10ffff?String.fromCodePoint(code):'';
      }
      return entities[value.toLowerCase()];
    }).replace(/\s+/g,' ').trim();
}

function articleUrl(text,base,hosts){
  try{
    const url=new URL(plain(text),base);
    if(!['http:','https:'].includes(url.protocol)||!hosts.has(url.hostname)||url.username||url.password||url.port)return null;
    url.protocol='https:';
    url.hash='';
    return url;
  }catch{return null;}
}

function companyNews(xml){
  function read(item,field){
    return item.match(new RegExp('<'+field+'>([\\s\\S]*?)</'+field+'>','i'))?.[1]?.trim();
  }
  return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].flatMap(([,item])=>{
    const title=plain(read(item,'title'));
    const url=articleUrl(read(item,'link'),companyFeed,companyHosts);
    const stamp=Date.parse(read(item,'pubDate'));
    if(!title||!url||!url.pathname.startsWith('/cn/')||!Number.isFinite(stamp))return [];
    const date=new Date(stamp+8*3600000).toISOString().slice(0,10);
    return [{title,url:url.href,publishedAt:date,kind:'company',source:'爱旭股份官网'}];
  });
}

function sinaNews(html,kind){
  const pattern=/(\d{4}-\d{2}-\d{2})(?:\s|&nbsp;)*(?:(\d{2}:\d{2})(?:\s|&nbsp;)*)?<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const bulletin=kind==='notice';
  const allowed=bulletin?new Set([new URL(sina).hostname]):mediaHosts;
  return [...html.matchAll(pattern)].flatMap(([,date,time,attributes,label])=>{
    const target=attributes.match(/\bhref\s*=\s*(['"])(.*?)\1/i)?.[2];
    const url=articleUrl(target,sina,allowed);
    const title=plain(label);
    if(!url||!names.test(title))return [];
    if(bulletin){
      if(url.pathname!=='/corp/view/vCB_AllBulletinDetail.php'||url.searchParams.get('stockid')!=='600732'||
        !/^\d+$/.test(url.searchParams.get('id')))return [];
    }else if(url.pathname.includes('/aiassist/'))return [];
    return [{title,url:url.href,publishedAt:time?date+' '+time:date,kind,
      source:bulletin?'新浪财经转载':'新浪财经收录'}];
  });
}

function createAikoNews({request,cached,now,shanghaiNow}){
  const latest=new Map();
  const feeds=[
    ['company',companyFeed,'utf-8',companyNews],
    ['media',sina+'/corp/go.php/vCB_AllNewsStock/symbol/sh600732.phtml','gb18030',html=>sinaNews(html,'media')],
    ['notice',sina+'/corp/go.php/vCB_AllBulletin/stockid/600732.phtml','gb18030',html=>sinaNews(html,'notice')]
  ];
  return ()=>cached('aiko:company-news',10*60*1000,async()=>{
    const {date}=shanghaiNow(now());
    const missing=[];
    await Promise.all(feeds.map(async ([kind,url,encoding,parse])=>{
      try{
        const entries=parse(await request(url,encoding,5800,800000))
          .filter(item=>item.publishedAt.slice(0,10)<=date).slice(0,count);
        const newest=entries.map(item=>item.publishedAt).sort().at(-1);
        if(!newest||newest<(latest.get(kind)?.[0]?.publishedAt??''))throw Error('资讯未更新');
        latest.set(kind,entries.sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)));
      }catch{missing.push(kind);}
    }));
    if(!latest.size)throw Error('企业新闻暂不可用');
    const unique=new Map();
    const items=[...latest.values()].flat().sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt));
    for(const item of items){
      const key=item.kind+'|'+item.publishedAt.slice(0,10)+'|'+item.title.replace(/[\p{P}\s]/gu,'');
      if(!unique.has(key))unique.set(key,item);
    }
    return {items:[...unique.values()].map(item=>({...item,importantTopic:importantTopic(item.title,item.kind)})),missing};
  });
}

module.exports={createAikoNews,companyNews,sinaNews,importantTopic};
