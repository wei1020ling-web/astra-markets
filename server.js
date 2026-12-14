#!/usr/bin/env node
'use strict';
const {track,schedule,installDrainSignals,isQuiescing,deferImmediateSchedules,flushDeferredSchedules,isDrained,waitForDrain,beginShutdown}=require('./lib/release-lifecycle');
deferImmediateSchedules();
const http=require('node:http'),path=require('node:path'),os=require('node:os');
const {json,setCookie,parseCookies,readBody}=require('./lib/http');
const {createFinanceRoutes}=require('./lib/finance');
const {createEplRankings}=require('./lib/epl-rankings');
const {createFootballSchedule,createFootballStandings,createManUnitedFixtures,createFootballTeamFixtures}=require('./lib/football');
const {createNba}=require('./lib/nba');
const {createFinanceAuth}=require('./lib/finance-auth');
const {SAMPLE_INTERVAL}=require('./lib/finance-presence-history');
const {createServerLoad}=require('./lib/server-load');
const {boardsForEndpoint}=require('./lib/finance-board-access');
const {createFinancePredictions}=require('./lib/finance-predictions');
const {createPredictionWallet}=require('./lib/prediction-wallet');
const {createSimTrading}=require('./lib/sim-trading');
const {createStaticServer}=require('./lib/static');
const {readReleaseNotes}=require('./lib/finance-release-notes');
const {createSecurity,setSecurityHeaders,getClientAddress}=require('./lib/security');
const root=__dirname,dataDir=require('./lib/market-data').dataDir;
const port=process.env.PORT||8000,host=process.env.HOST||'127.0.0.1';
const trustedProxies=(process.env.TRUSTED_PROXY_IPS||'').split(',').map(x=>x.trim()).filter(Boolean);
const security=createSecurity({trustedProxies});
const finance=createFinanceRoutes({json,dataDir});
const footballSchedule=createFootballSchedule({json});
const footballStandings=createFootballStandings({json});
const eplRankings=createEplRankings({json});
const manUnitedFixtures=createManUnitedFixtures({json});
const footballTeamFixtures=createFootballTeamFixtures({json,getStandings:footballStandings.load});
const nba=createNba({json});
const predictions=createFinancePredictions({dataDir,userFor:req=>{
  const user=financeAuth.userFor(req);
  return financeAuth.canUseBoard(user,'predictions')?user:null;
},loadCalendar:finance.loadPredictionCalendar,
  loadHistory:finance.loadPredictionHistory,loadQuote:finance.loadPredictionQuote,balanceFor:id=>predictionWallet.forUser(id).balance});
const predictionWallet=createPredictionWallet({dataDir,userFor:req=>financeAuth.userFor(req),earnedCents:predictions.earnedCents,
  rankingUsers:()=>financeAuth.rankingUsers(),
  canUseSport:(user,sport)=>financeAuth.canUseBoard(user,sport),
  sendRankingAvatar:(res,version)=>financeAuth.sendRankingAvatar(res,version),
  fixtures:footballSchedule.load,nbaFixtures:nba.schedule,
  f1Contest:finance.loadF1Contest,f1Result:finance.loadF1Result,
  matchResult:(league,id)=>league==='nba'?nba.match(id):footballSchedule.match(league,id)});
const canEnterCompetition=user=>financeAuth.canEnterCompetition(user);
const simOptions={dataDir,userFor:req=>financeAuth.userFor(req),readQuotes:finance.readSimQuotes,readExtended:finance.readSimExtended,
  readBook:finance.readSimBook,readClose:finance.readSimClose,loadEtfCategory:finance.readSimEtfCategory,
  loadCalendar:finance.loadPredictionCalendar,recentPrimaryBooks:new Map()};
const simTrading=createSimTrading({...simOptions,canAccess:canEnterCompetition,readTape:finance.readSimTape});
const simPaper=createSimTrading({...simOptions,canAccess:user=>financeAuth.canUseBoard(user,'sim-paper'),pathPrefix:'/api/finance/sim-paper',storeName:'ashare-sim-paper.json',name:'模拟盘',
  competitionLeaderboard:simTrading.readLeaderboard,competitionPortfolio:simTrading.readRankedPortfolio,
  competitionSeasons:simTrading.readSeasons});
const financeAuth=createFinanceAuth({dataDir,clientAddress:req=>getClientAddress(req,trustedProxies),
  presenceFlushIntervalMs:60000,
  enrollCompetitionMember:simTrading.enroll,
  readServerLoad:createServerLoad(dataDir),
  readReleaseNotes:()=>readReleaseNotes(root),
  readAdminStats:()=>({paperTraded:simPaper.tradedThisWeek(),competitionTraded:simTrading.tradedThisWeek(),wagers:predictionWallet.wagerCounts()}),
  readAccountWagers:id=>({sports:predictionWallet.userWagers(id),predictions:predictions.userPredictions(id)}),
  purgePredictions:id=>{
  predictions.purgeUser(id);
  predictionWallet.purgeUser(id);
  simTrading.purgeUser(id);
  simPaper.purgeUser(id);
}});
const serveStatic=createStaticServer(root,json,financeAuth.userFor,canEnterCompetition,financeAuth.canUseBoard);
function maintainFinanceAccounts(){
  try { financeAuth.retryPendingDeletions(); }
  catch (error) { console.error('[金融账号清理]',error.code || error.name); }
}
schedule(maintainFinanceAccounts,180000);
schedule(financeAuth.samplePresence,SAMPLE_INTERVAL,{immediate:false});
function awardWeeklySimulation(){
  return simPaper.settleWeeklyRewards(predictionWallet).catch(error=>console.error('[模拟盘周榜奖励]',error.code||error.name));
}
schedule(awardWeeklySimulation,180000);
schedule(()=>predictions.settle().catch(error=>console.error('[竞猜结算]',error.message)),180000);
schedule(()=>Promise.resolve().then(()=>predictionWallet.settle())
  .catch(error=>console.error('[体育竞猜结算]',error.message)),60000,{immediate:false});
for(const [name,sim] of [['模拟大赛',simTrading],['模拟盘',simPaper]]){
  schedule(()=>sim.tick().catch(error=>console.error('['+name+'委托]',error.message)),15000,{immediate:false});
}
function recordCompetitionEquity(){
  return simTrading.recordEquity()?.catch(error=>console.error('[模拟大赛资产]',error.message));
}
schedule(recordCompetitionEquity,15000);
async function api(req,res,pathname) {
  const nbaCrest=pathname.match(/^\/api\/finance\/nba-crests\/([1-9]|[12]\d|30)$/);
  if(nbaCrest&&(req.method==='GET'||req.method==='HEAD')){
    return serveStatic(req,res,'/icons/nba/'+nbaCrest[1]+'.png');
  }
  const crest=pathname.match(/^\/api\/finance\/football-crests\/([1-9]\d{0,7})$/);
  if(crest&&(req.method==='GET'||req.method==='HEAD')){
    return serveStatic(req,res,'/icons/football/'+crest[1]+'.png');
  }
  if(pathname==='/api/finance/football-manchester-united/crest'&&(req.method==='GET'||req.method==='HEAD')){
    return serveStatic(req,res,'/icons/manchester-united.png');
  }
  if(pathname.startsWith('/api/finance/')) {
    const predictionRequest=pathname==='/api/finance/auth/predictions';
    if(!predictionRequest&&pathname.startsWith('/api/finance/auth/'))return financeAuth.route(req,res,pathname);
    const financeUser=financeAuth.userFor(req);
    if(!financeUser)return json(res,401,{error:'请先登录金融账号'});
    const required=boardsForEndpoint(pathname,new URL(req.url,'http://localhost').searchParams);
    if(required.length&&!required.some(board=>financeAuth.canUseBoard(financeUser,board))){
      return json(res,404,{error:'接口不存在'});
    }
    if(['/api/finance/prediction-wallet','/api/finance/football-wagers','/api/finance/nba-wagers','/api/finance/f1-wagers'].includes(pathname))return predictionWallet.route(req,res,pathname);
    if(pathname==='/api/finance/nba-client'&&(req.method==='GET'||req.method==='HEAD'))return serveStatic(req,res,'/nba.js');
    if(pathname.startsWith('/api/finance/nba/'))return nba.route(req,res,pathname);
    if(pathname==='/api/finance/football-picks-client'&&(req.method==='GET'||req.method==='HEAD')){
      return serveStatic(req,res,'/football-picks.js');
    }
    if(pathname==='/api/finance/football-schedule')return footballSchedule(req,res);
    if(pathname==='/api/finance/football-standings')return footballStandings(req,res);
    if(pathname==='/api/finance/epl-rankings')return eplRankings(req,res);
    if(pathname==='/api/finance/football-team-fixtures')return footballTeamFixtures(req,res);
    if(pathname==='/api/finance/football-manchester-united')return manUnitedFixtures(req,res);
    if(predictionRequest)return predictions.route(req,res);
    if(/^\/api\/finance\/sim-trading(?:\/|$)/.test(pathname))return simTrading(req,res);
    if(/^\/api\/finance\/sim-paper(?:\/|$)/.test(pathname))return simPaper(req,res);
    return finance(req,res,pathname);
  }
  return json(res,404,{error:'接口不存在'});
}
async function dispatch(req,res) {
  const pathname=new URL(req.url,'http://localhost').pathname;
  if(pathname.startsWith('/api/')) {
    const denied=security.check(req,pathname);
    if(denied)return json(res,denied.status,{error:denied.error});
    return api(req,res,pathname);
  }
  return serveStatic(req,res,pathname);
}
const server=http.createServer({headersTimeout:15000,requestTimeout:120000},(req,res)=>{
  setSecurityHeaders(res);
  if(isQuiescing()){
    res.setHeader('Retry-After','1');
    return json(res,503,{error:'正在切换服务，请稍后重试'});
  }
  void track(()=>dispatch(req,res)).catch(error=>{
    if(error?.status===413) {if(!res.headersSent)json(res,413,{error:error.message});else res.end();return;}
    console.error('[请求错误]',error);
    if(!res.headersSent)json(res,500,{error:'服务器内部错误'});else res.end();
  });
});
installDrainSignals({onDrain:()=>financeAuth.flushPresence()});
let shuttingDown=false;
function gracefulShutdown(){
  if(shuttingDown)return;
  shuttingDown=true;
  const alreadyDrained=isDrained();
  beginShutdown();
  let exited=false;
  const finish=()=>{if(exited)return;exited=true;process.exit(0);};
  const forceTimer=setTimeout(finish,alreadyDrained?500:2500);
  forceTimer.unref();
  const closeAndExit=()=>{
    try{financeAuth.flushPresence();}catch(error){console.error('[退出保存]',error.code||error.name);}
    server.close(finish);
    server.closeAllConnections?.();
  };
  if(alreadyDrained){
    closeAndExit();
    return;
  }
  server.close(finish);
  server.closeIdleConnections?.();
  void waitForDrain(2000).finally(closeAndExit);
}
if(process.platform!=='win32'){
  process.on('SIGTERM',gracefulShutdown);
  process.on('SIGINT',gracefulShutdown);
}
server.listen(port,host,()=>{
  console.log(`Astra Markets 已启动：http://127.0.0.1:${server.address().port}`);
  if(!host) for(const interfaces of Object.values(os.networkInterfaces())) for(const address of interfaces||[]) {
    if(address.family==='IPv4'&&!address.internal)console.log(`局域网：http://${address.address}:${port}`);
  }
  flushDeferredSchedules({delayMs:2000,staggerMs:120});
});
