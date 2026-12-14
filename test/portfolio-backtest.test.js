'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),backtest=require('../portfolio-backtest'),chart=require('../fund-chart');
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
const fund=rows=>({history:rows.map(([date,nav,cumulativeNav=nav])=>({date,nav,cumulativeNav}))});
test('分红再投入逐日还原收益，不能用累计净值比值代替',()=>{
 const rows=fund([['2024-01-01',1,1],['2024-01-02',.9,1],['2024-01-03',1,1.1],['2024-01-04',.9,1.1]]).history;
 const points=backtest.totalReturn(rows);close(points[1].index,100);close(points[2].index,100/0.9);close(points[3].index,100/0.9);
 assert.notEqual(points.at(-1).index,rows.at(-1).cumulativeNav*100);
});
test('初始各50%，不平衡自然漂移，月末再平衡改变后续收益',()=>{
 const a=fund([['2024-01-02',1],['2024-01-31',2],['2024-02-29',1],['2024-03-01',1]]),b=fund([['2024-01-02',1],['2024-01-31',1],['2024-02-29',2],['2024-03-01',2]]);
 const hold=backtest.simulate([a,b],{rebalance:'none'});close(hold.finalValue,150);close(hold.finalWeights[0],1/3);close(hold.finalWeights[1],2/3);assert.equal(hold.rebalanceCount,0);
 const monthly=backtest.simulate([a,b]);close(monthly.finalValue,187.5);assert.deepEqual(monthly.trades,['2024-01-31','2024-02-29']);close(monthly.finalWeights[0],.5);close(monthly.finalWeights[1],.5);
 assert.deepEqual(monthly.points[0].weights,[.5,.5]);assert.equal(monthly.points[0].value,100);
});
test('五种频率按日历边界执行，起始日和样本末日不做无效交易',()=>{
 const dates=['2023-01-15',...Array.from({length:12},(_,i)=>new Date(Date.UTC(2023,i+1,0)).toISOString().slice(0,10)),'2024-01-31','2024-02-15'];
 const f=fund(dates.map(d=>[d,1]));
 for(const [rebalance,count] of Object.entries({monthly:13,quarterly:4,semiannual:2,annual:1,none:0})){
  const r=backtest.simulate([f,f],{rebalance});assert.equal(r.rebalanceCount,count);close(r.totalReturn,0);assert.ok(!r.trades.includes(dates[0])&&!r.trades.includes(dates.at(-1)));
 }
 const lastDay=fund([['2023-01-01',1],['2023-01-31',1]]);assert.equal(backtest.simulate([lastDay,lastDay]).rebalanceCount,0);
});
test('仅在真实共同净值日估值，但保留基金独有日期发生的分红收益',()=>{
 const a=fund([['2024-01-01',1],['2024-01-02',.9,1],['2024-01-03',1,1.1],['2024-01-04',1,1.1]]),b=fund([['2024-01-01',1],['2024-01-03',1],['2024-01-04',1]]);
 const r=backtest.simulate([a,b],{rebalance:'none'});assert.deepEqual(r.points.map(p=>p.date),['2024-01-01','2024-01-03','2024-01-04']);close(r.finalValue,50+50/.9);
});
test('区间起点按月底截止，全部历史仅用共同区间且价格面额不影响收益',()=>{
 const a=fund([['2011-01-01',1],['2024-02-28',1],['2024-02-29',2],['2024-03-31',3]]),b=fund([['2024-02-28',10],['2024-02-29',20],['2024-03-31',30]]);
 const r=backtest.simulate([a,b],{range:'1m',rebalance:'none'});assert.equal(r.start,'2024-02-29');close(r.totalReturn,.5);close(r.finalWeights[0],.5);
 assert.equal(backtest.simulate([a,b]).start,'2024-02-28');
});
test('收益、按实际天数年化、最大回撤和三条曲线均正确',()=>{
 const f=fund([['2023-01-01',1],['2023-06-01',.8],['2024-01-01',1.21]]),r=backtest.simulate([f,f],{rebalance:'none'});
 close(r.totalReturn,.21);close(r.annualized,Math.pow(1.21,365.2425/365)-1);close(r.maxDrawdown,-.2);
 const model=backtest.model(r,[{code:'008163'},{code:'519981'}]),svg=chart.svg(model,390,300,{prefix:'portfolio'});
 assert.equal(model.series.length,3);assert.equal(svg.coords.length,3);assert.match(svg.html,/id="portfolioDot2"/);assert.match(svg.html,/id="portfolioCursor"/);assert.ok(!svg.html.includes('NaN'));assert.ok(!svg.html.includes('fundChartCursor'));
});
test('缺少分红数据、净值折算、无共同日期和无效选项明确报错',()=>{
 const good=fund([['2024-01-01',1],['2024-01-02',1]]);
 assert.throws(()=>backtest.simulate([good,{history:[{date:'2024-01-01',nav:1}]}]),/分红数据不完整/);
 assert.throws(()=>backtest.simulate([good,fund([['2024-01-01',1,2],['2024-01-02',1,1]])]),/折算或修正/);
 assert.throws(()=>backtest.simulate([good,fund([['2020-01-01',1]])]),/共同净值日不足/);
 assert.throws(()=>backtest.simulate([good,good],{rebalance:'daily'}),/再平衡频率/);
 assert.throws(()=>backtest.simulate([good,good],{range:'invalid'}),/回测区间/);
});
test('夏普比率按共同净值日收益的样本标准差年化，零波动不显示',()=>{
 const a=fund([['2024-01-01',1],['2024-01-02',1.1],['2024-01-03',1.155],['2024-01-04',1.2705]]);
 const r=backtest.simulate([a,a],{rebalance:'none'}),rates=[.1,.05,.1],mean=rates.reduce((x,y)=>x+y)/3;
 const sd=Math.sqrt(rates.reduce((x,y)=>x+(y-mean)**2,0)/2);close(r.sharpe,mean/sd*Math.sqrt(252));
 const flat=fund([['2024-01-01',1],['2024-01-02',1],['2024-01-03',1]]);assert.equal(backtest.simulate([flat,flat]).sharpe,null);
});
test('指数在基金成立日归一化衔接，原基金净值保持不变',()=>{
 const original=fund([['2020-01-21',1],['2020-02-01',1.1]]),indices=[['2019-01-01',200],['2020-01-20',300],['2020-01-21',400],['2020-01-22',500]];
 const result=backtest.extendSouthern(original,indices);assert.equal(result.history.length,4);close(result.history[0].nav,.5*Math.exp(.005*385/365));close(result.history[1].nav,.75*Math.exp(.005/365));assert.equal(result.history[0].source,'index');assert.deepEqual(result.history.slice(2),original.history);
 close(backtest.totalReturn(result.history).at(-1).index,220/Math.exp(.005*385/365));assert.equal(backtest.extendSouthern(original,indices.slice(0,2)),original);
});
test('自定义 45/55 权重与三基金共同日期用于公平比较',()=>{
 const a=fund([['2024-01-01',1],['2024-01-31',2],['2024-02-01',1]]),b=fund([['2024-01-01',1],['2024-01-31',1],['2024-02-01',2]]);
 const hold=backtest.simulate([a,b],{weight:.45,rebalance:'none'});close(hold.finalValue,155);close(hold.finalWeights[0],45/155);
 const monthly=backtest.simulate([a,b],{weight:.45});close(monthly.points[1].weights[0],.45);close(monthly.finalValue,192.125);
 const common=backtest.simulate([a,b],{weight:0,allowedDates:new Set(['2024-01-01','2024-02-01'])});close(common.finalValue,200);assert.equal(common.points.length,2);
 assert.throws(()=>backtest.simulate([a,b],{weight:1.01}),/持仓比例/);
});
test('累计净值缺项时仅在前后分红一致的情况下跳过该日期',()=>{
 const h=[{date:'2021-01-01',nav:5,cumulativeNav:5.5},{date:'2021-01-02',nav:5.1,cumulativeNav:null},{date:'2021-01-03',nav:5.2,cumulativeNav:5.7}];
 const result=backtest.totalReturn(h);assert.deepEqual(result.map(p=>p.date),['2021-01-01','2021-01-03']);close(result[1].index,104);
 h[2].cumulativeNav=5.8;assert.throws(()=>backtest.totalReturn(h),/分红数据不完整/);
});
test('预处理净值与普通回测的夏普寻优结果一致',()=>{
 const a=fund([['2024-01-01',1],['2024-01-02',1.1],['2024-01-03',1.078],['2024-01-04',1.1858]]),b=fund([['2024-01-01',1],['2024-01-02',.98],['2024-01-03',1.078],['2024-01-04',1.05644]]);
 const prepared=[a,b].map(f=>backtest.totalReturn(f.history));let best=null;
 for(let n=0;n<=100;n++){const options={weight:n/100,rebalance:'none'},normal=backtest.simulate([a,b],options),fast=backtest.simulate([a,b],{...options,preparedHistories:prepared});close(normal.sharpe,fast.sharpe);if(!best||fast.sharpe>best.sharpe)best={weight:n,sharpe:fast.sharpe};}
 assert.ok(best.weight>0&&best.weight<100);
});
