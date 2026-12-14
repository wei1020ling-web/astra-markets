'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),chart=require('../fund-chart');
const funds=[{code:'008163',name:'南方',history:[{date:'2020-01-02',nav:1,cumulativeNav:1},{date:'2026-01-05',nav:1.1,cumulativeNav:2},{date:'2026-01-06',nav:1,cumulativeNav:2.1}]},{code:'519981',name:'长信',history:[{date:'2011-03-30',nav:1,cumulativeNav:1},{date:'2026-01-05',nav:2,cumulativeNav:3},{date:'2026-01-07',nav:2.2,cumulativeNav:3.3}]}];
test('对比方式与净值类型彼此独立，四种组合都使用正确数据',()=>{
 for(const navType of ['cumulative','unit']){
  const raw=chart.prepare(funds,{comparison:'history',navType,range:'1m'});
  assert.equal(new Date(raw.start).toISOString().slice(0,10),'2011-03-30');assert.equal(raw.series[0].points[0].date,'2020-01-02');assert.equal(raw.series[0].points.at(-1).value,navType==='unit'?1:2.1);
  const normalized=chart.prepare(funds,{comparison:'period100',navType,range:'1m'});assert.equal(normalized.baseDate,'2026-01-05');assert.equal(normalized.series[0].points[0].value,100);assert.equal(normalized.series[1].points[0].value,100);
  assert.ok(Math.abs(normalized.series[0].points.at(-1).value-(navType==='unit'?1/1.1*100:105))<1e-10);
  assert.equal(chart.pointAt(normalized.series[1],'2026-01-06').date,'2026-01-05');assert.equal(chart.pointAt(normalized.series[1],'2026-01-04'),null);
  const svg=chart.svg(normalized,390,300);assert.match(svg.html,/polyline/);assert.ok(!svg.html.includes('NaN'));assert.equal(svg.coords.length,2);
 }
});
test('没有共同日期时统一周期不假造数据，原始历史仍能展示',()=>{
 const data=[{history:[{date:'2026-01-01',cumulativeNav:1}]},{history:[{date:'2026-01-02',cumulativeNav:2}]}];assert.throws(()=>chart.prepare(data,{range:'all',comparison:'period100'}),/共同净值日/);assert.equal(chart.prepare(data,{comparison:'history'}).series.length,2);
});
test('共同净值对比会同步两端日期并保留各自的实际净值',()=>{
 const pair=[
  {code:'001668',name:'汇添富',history:[{date:'2026-01-02',cumulativeNav:2},{date:'2026-01-05',cumulativeNav:4},{date:'2026-01-06',cumulativeNav:8}]},
  {code:'016701',name:'银华',history:[{date:'2026-01-02',cumulativeNav:1},{date:'2026-01-05',cumulativeNav:1.5},{date:'2026-01-07',cumulativeNav:9}]}
 ];
 const normalized=chart.prepare(pair,{range:'all',commonDates:true});
 assert.deepEqual(normalized.series.map(s=>s.points.map(p=>p.value)),[[100,200],[100,150]]);
 assert.equal(new Date(normalized.end).toISOString().slice(0,10),'2026-01-05');
 const raw=chart.prepare(pair,{comparison:'history',commonDates:true});
 assert.deepEqual(raw.series.map(s=>s.points.map(p=>p.value)),[[2,4],[1,1.5]]);
 assert.match(chart.svg(raw).html,/汇添富与银华/);
});
test('月末向前一个月按月底截止，不因日期溢出漏掉数据',()=>{
 const list=[{date:'2026-02-28',cumulativeNav:1},{date:'2026-03-31',cumulativeNav:2}];assert.equal(chart.prepare([{history:list},{history:list}],{range:'1m'}).series[0].points[0].date,'2026-02-28');
});
test('两年、三年和五年使用各自的起点，保留闰年月底对齐',()=>{
 const list=['2019-02-27','2019-02-28','2021-02-28','2022-02-28','2024-02-29']
  .map((date,i)=>({date,cumulativeNav:i+1,nav:(i+1)/2}));
 for(const navType of ['cumulative','unit']){
  for(const [range,baseDate] of [['2y','2022-02-28'],['3y','2021-02-28'],['5y','2019-02-28']]){
   const model=chart.prepare([{history:list},{history:list}],{range,navType});
   assert.equal(model.baseDate,baseDate);
   assert.ok(model.series.every(series=>series.points[0].date===baseDate&&series.points[0].value===100));
  }
 }
});
test('缺少所选净值类型时不回退到另一种净值',()=>{
 assert.throws(()=>chart.prepare([{history:[{date:'2026-01-01',nav:1}]},funds[1]],{comparison:'history'}),/累计净值/);
 assert.throws(()=>chart.prepare([{history:[{date:'2026-01-01',cumulativeNav:1}]},funds[1]],{comparison:'history',navType:'unit'}),/单位净值/);
});
test('周期顶底取实际极值日，反转达到阈值后确认，尾端候选点不标记',()=>{
 const prices=[105,120,110,null,96,80,95,96,110,100].map((close,date)=>({date,close}));
 const swings=chart.priceSwings(prices,.2);
 assert.deepEqual(swings,[{date:1,close:120,kind:'high'},{date:5,close:80,kind:'low'}]);
 assert.deepEqual(chart.priceSwings([], .2),[]);
});
test('由下跌开始的历史可以先确认低点',()=>{
 const prices=[100,82,85,100,110,88].map((close,date)=>({date,close}));
 assert.deepEqual(chart.priceSwings(prices,.2),[{date:1,close:82,kind:'low'},{date:4,close:110,kind:'high'}]);
});
test('背景指数共用日期轴，单独缩放点位且不改变比值的纵坐标',()=>{
 const points=[{t:0,value:.3},{t:1,value:.6}];
 const model={start:0,end:1,low:.2,high:.7,series:[{code:'ratio',color:'#247657',points}]};
 const plain=chart.svg(model,390,300);
 const overlay=chart.svg({...model,background:{color:'#6885a1',points:[{t:0,value:1000},{t:1,value:3400}]}},390,300);
 assert.deepEqual(overlay.coords[0].points.map(p=>p.y),plain.coords[0].points.map(p=>p.y));
 const backgroundLine=overlay.html.match(/data-chart-background.*?<polyline points="([^"]+)"/)[1];
 assert.deepEqual(backgroundLine.split(' ').map(point=>Number(point.split(',')[0])),overlay.coords[0].points.map(p=>p.x));
 assert.match(overlay.html,/data-chart-right-axis.*?3,640/g);
 const lineOnly=chart.svg({...model,background:{color:'#9cb1c3',axisColor:'#526b80',fill:false,points:[{t:0,value:1000},{t:1,value:3400}]}},390,300);
 assert.match(lineOnly.html,/data-chart-background><polyline[^>]+stroke="#9cb1c3"/);
 assert.match(lineOnly.html,/data-chart-right-axis fill="#526b80"/);
 assert.deepEqual(lineOnly.coords,overlay.coords);
 assert.doesNotMatch(plain.html,/data-chart-background/);
});
test('主要顶底只取最近四轮已确认的配对，保留真实日期',()=>{
 const prices=[30,100,40,100,40,100,40,100,40,100,40,100,40,100,40]
  .map((close,date)=>({date,close}));
 const turns=chart.majorPriceTurns(prices);
 assert.deepEqual(turns.map(p=>p.date),[5,6,7,8,9,10,11,12]);
 assert.deepEqual(turns.map(p=>p.kind),['high','low','high','low','high','low','high','low']);
});

test('K 线可选择日均线周期，删除 MA20 后不影响布林带',()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const analysis=vm.runInNewContext(fs.readFileSync(require.resolve('../fund-chart'),'utf8')+'\nAikoAnalysis');
 assert.deepEqual(Array.from(analysis.periods),[20,60,200]);
 const start=Date.UTC(2025,0,1);
 const daily=Array.from({length:260},(_,i)=>{
  const close=i+1;
  return {date:new Date(start+86400000*i).toISOString().slice(0,10),open:close,high:close,low:close,close,volume:100};
 });
 const defaults=analysis.indicators(daily);
 assert.equal(defaults[198].MA200,null);
 assert.equal(defaults[199].MA200,100.5);
 const custom=analysis.indicators(daily,[250]);
 assert.equal(custom[248].MA250,null);
 assert.equal(custom[249].MA250,125.5);
 assert.equal(custom[249].BOLL,240.5);
 assert.equal(custom[249].MA20,undefined);
 const weekly=analysis.indicators(analysis.aggregate(daily,'week'),[250],daily);
 assert.equal(weekly.at(-1).MA250,135.5);
 const noLines=analysis.indicators(daily,[]);
 assert.ok(!Object.hasOwn(noLines.at(-1),'MA200'));
 assert.equal(noLines.at(-1).BOLL,250.5);
});

test('K 线按容器高度分配主图和副图，长宽比与容器一致',()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const analysis=vm.runInNewContext(fs.readFileSync(require.resolve('../fund-chart'),'utf8')+'\nAikoAnalysis');
 const row={date:'2026-11-30',open:10,high:11,low:9,close:10.5,volume:100,DIF:.1};
 const panels=[{candle:true,series:[]},{series:[{key:'volume',bar:true}]},{series:[{key:'DIF'}]}];
 const fit=analysis.fitPanels(panels,530);
 assert.ok(fit[0].height>fit[1].height+fit[2].height);
 const plot=analysis.layout([row],340,fit);
 assert.equal(plot.width,340);
 assert.equal(plot.h,530);
 assert.match(plot.html,/viewBox="0 0 340 530"/);
 assert.equal(analysis.layout([row],300,analysis.fitPanels(panels.slice(0,2),430)).h,430);
});

test('长 K 线图合并同色图形，横向拖动可平移不足一根的距离',()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const analysis=vm.runInNewContext(fs.readFileSync(require.resolve('../fund-chart'),'utf8')+'\nAikoAnalysis');
 const rows=Array.from({length:301},(_,i)=>{
  const close=i%2?11:9;
  return {date:'2026-11-30',open:10,high:12,low:8,close,volume:500};
 });
 const panels=[{height:300,candle:true,series:[]},{height:70,series:[{key:'volume',bar:true}]}];
 const base=analysis.layout(rows.slice(0,300),700,panels);
 const stepped=analysis.layout(rows,700,panels,[],{count:300,shift:.25,clipId:'test-clip'});
 assert.ok(Math.abs(stepped.x(8)-base.x(8)+base.step*.25)<1e-8);
 assert.ok((stepped.html.match(/<path /g)||[]).length<10);
 assert.match(stepped.html,/clip-path="url\(#test-clip\)"/);
});
