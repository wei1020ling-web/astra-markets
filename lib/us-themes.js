'use strict';
const themes=[
 ['AI 与科技','AIQ'],['CPO / 光通信',''],['半导体','SOXX'],['存储',''],['数据中心与数字基建','DTCR'],['云计算','CLOU'],['航天与太空产业','UFO'],['卫星通信',''],['机器人与人工智能','BOTZ'],['自动驾驶与电动车','DRIV'],['铀矿与核产业','URA'],['电网基础设施','GRID'],['航空航天与军工','XAR'],['太阳能','TAN'],['锂电池产业','LIT'],['美国能源','XLE'],['铜矿企业','COPX'],['黄金矿业','GDX'],['美国金融','XLF'],['美国生物科技','XBI'],['美国可选消费','XLY'],['稀土与战略金属','REMX'],['美国电信','XTL'],['量子与机器学习','QTUM']
].map(([name,code])=>({name,symbols:code?[code]:[]}));
function parseUs(text){const m=new Map();for(const x of String(text).matchAll(/v_us([A-Z]+)="([^"\r\n]*)"/g)){const f=x[2].split('~'),p=Number(f[3]),prev=Number(f[4]);if(p>0&&prev>0&&f[30])m.set(x[1],{symbol:x[1],price:p,previous:prev,change:(p/prev-1)*100,time:f[30]})}return m}
function calculate(q){return themes.map(t=>{const list=t.symbols.map(s=>q.get(s)).filter(Boolean),date=list.map(x=>x.time.slice(0,10)).sort().at(-1),fresh=list.filter(x=>x.time.slice(0,10)===date);return {...t,quotes:fresh,coverage:fresh.length,percent:t.symbols.length>0&&fresh.length===t.symbols.length?fresh.reduce((s,x)=>s+x.change,0)/fresh.length:null,time:fresh.map(x=>x.time).sort().at(-1)||null}})}
module.exports={themes,parseUs,calculate};
