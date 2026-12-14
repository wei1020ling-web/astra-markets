'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {preferredEncoding,encodeHttpBody}=require('./http');
const {htmlPolicy}=require('./security');
const {boards, canUseBoardByDefault}=require('./finance-board-access');
const PRIVATE_BOARD=/<!-- private-board:([a-z][a-z0-9-]*):start -->([\s\S]*?)<!-- private-board:\1:end -->/g;
const BOARD_LINK=/<a\b[^>]*data-board-(link|requires)="([a-z][a-z0-9-]*)"[^>]*>[\s\S]*?<\/a>/g;
const PUBLIC=new Set(["aiko-analysis.js", "finance-admin.html", "finance-auth.css", "finance-auth.js", "finance-sim.css", "finance-sim.js", "finance-theme.css", "finance-theme.js", "finance.css", "finance.html", "finance.js", "finance.webmanifest", "football-picks.js", "forecast.css", "forecast.html", "forecast.js", "fund-chart.js", "fund-spread.js", "macro-compare.js", "macro.css", "macro.html", "macro.js", "nba.js", "portfolio-backtest.js", "us-themes.css", "us-themes.html", "us-themes.js", "icons/astra-192.png", "icons/astra-512.png"]);
const TYPES={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon'};
const FINANCE_ADMIN_ASSETS=new Set();
const APP_ARCHIVES=new Set();
const PUBLIC_PAGES=new Map();
const FINANCE_INSTALL_PAGES=new Set();
const FINANCE_DOWNLOAD_MENU='';
const FINANCE_DOWNLOADS=new Map([['manifest','finance.webmanifest'],['icon-192','icons/astra-192.png'],['icon-512','icons/astra-512.png']]);
const FINANCE_PAGES=new Set(['finance','finance-admin','macro','forecast','us-themes']);
const FINANCE_APPEARANCE_ASSETS=new Set(['finance-theme.js','finance-theme.css']);
for(const asset of FINANCE_APPEARANCE_ASSETS)PUBLIC.add(asset);
const FINANCE_SCRIPTS=new Set(['finance.js','macro.js','macro-compare.js','forecast.js','us-themes.js','portfolio-backtest.js','fund-chart.js']);
FINANCE_SCRIPTS.add('football-picks.js');
FINANCE_SCRIPTS.add('nba.js');
const DASHBOARD_SCRIPTS=new Set(['finance.js','fund-chart.js']);
const STATIC_BOARD=new Map([
  ['macro','macro'],['macro.js','macro'],['macro-compare.js','macro'],
  ['us-themes','us-market'],['us-themes.js','us-market'],['nba.js','nba'],
]);
const VOCABULARY_FILES=new Map();
const VOCABULARY_LINK='';
const DOC_CONVERTER_LINK='';
const resolveDocConverterQuery=()=>({requested:false,file:null});
const resolveDocConverterVendor=()=>null;
const DOC_CONVERTER_FILES=new Map();
const resolveTiboResetQuery=()=>({requested:false,file:null});
const TIBO_RESET_FILES=new Map();
const SIMULATION_TABS=`<nav class="board-subnav" aria-label="切换模拟交易" id="simulationTabs">
  <a href="#sim-trading" data-board-sublink="sim-trading">模拟大赛</a>
  <a href="#sim-paper" data-board-sublink="sim-paper">模拟盘</a>
</nav>`;
const FINANCE_WEB_ONLY=/[ \t]*<!-- finance-web-only:start -->[\s\S]*?<!-- finance-web-only:end -->\n?/g;
function renderBoardAccess(html, allowed) {
  const paper=allowed.has('sim-paper'), competition=allowed.has('sim-trading');
  const open=board=>allowed.has(board)||
    board==='simulation'&&(paper||competition)||
    board==='sports'&&(allowed.has('football')||allowed.has('nba')||allowed.has('f1'));
  return html.replace('data-board-access=""','data-board-access="'+[...allowed].join(' ')+'"')
    .replace(PRIVATE_BOARD,(_,board,section)=>allowed.has(board)?section:'')
    .replace(BOARD_LINK,(link,kind,board)=>(kind==='link'?open(board):allowed.has(board))?link:'')
    .replace('<!-- macro-navigation -->',allowed.has('macro')&&!allowed.has('overview')?
      '<a href="/macro">贵金属、原油与汇率</a>':'')
    .replace('<!-- private-study-navigation -->',
      (allowed.has('vocabulary')?VOCABULARY_LINK:'')+(allowed.has('doc-converter')?DOC_CONVERTER_LINK:''))
    .replace('<!-- private-competition-navigation -->',competition&&paper?SIMULATION_TABS:'')
    .replace('<!-- private-competition-view -->',competition?'<div id="simCompetitionMount"></div>':'');
}
function isAppleWebView(userAgent='') {
  // The current Mac client and iPad app use a WebKit view without Safari's browser token.
  return /\b(?:Macintosh|iPad|iPhone|iPod)\b/.test(userAgent)&&
    /\bAppleWebKit\//.test(userAgent)&&!/\b(?:Safari|Chrome|Firefox|CriOS|FxiOS|EdgiOS|OPiOS)\//.test(userAgent);
}
function cacheablePublicAsset(name) {
  return /\.(?:js|css)$/.test(name)&&PUBLIC.has(name)&&!FINANCE_SCRIPTS.has(name)&&!FINANCE_ADMIN_ASSETS.has(name)&&name!=='sw.js';
}
const assetDigest=body=>createHash('sha256').update(body).digest('hex');
function cachedEncoding(asset,encoding) {
  if(encoding==='identity')return asset.body;
  if(!asset.encoded.has(encoding)){
    const task=encodeHttpBody(asset.body,encoding);
    asset.encoded.set(encoding,task.catch(error=>{asset.encoded.delete(encoding);throw error;}));
  }
  return asset.encoded.get(encoding);
}
function createStaticServer(root,json,financeUserFor,canEnterCompetition=()=>false,
  canUseBoard=(user,board)=>canUseBoardByDefault(user,board,canEnterCompetition)) {
  const assets=new Map();
  return function serveStatic(req,res,pathname) {
    if(/^\/pe-backtest(?:\.(?:html|js|css))?$/.test(pathname))return json(res,404,{error:'文件不存在'});
    if(pathname==='/forecast'||pathname==='/forecast.html') {
      res.writeHead(302,{Location:'/finance','Cache-Control':'no-store'});
      return res.end();
    }
    const legacy=pathname.match(/^\/(finance|finance-admin|macro|forecast|us-themes)\.html$/);
    if(legacy&&(req.method==='GET'||req.method==='HEAD')){const query=new URL(req.url,'http://localhost').search;res.writeHead(308,{Location:'/'+legacy[1]+query,'Cache-Control':'no-cache'});return res.end();}
    const name=pathname.slice(1);
    // The site's HTTPS proxy already forwards /finance with its query string.
    const financeParams=pathname==='/finance'?new URL(req.url,'http://localhost').searchParams:null;
    const financeDownload=FINANCE_DOWNLOADS.get(financeParams?.get('download'));
    const requestedAsset=financeParams?.get('asset');
    const financeAsset=FINANCE_APPEARANCE_ASSETS.has(requestedAsset)?requestedAsset:null;
    const adminAssetParam=name==='finance-admin'?new URL(req.url,'http://localhost').searchParams.get('asset'):null;
    const adminAssetFile=FINANCE_ADMIN_ASSETS.has(adminAssetParam)?adminAssetParam:(FINANCE_ADMIN_ASSETS.has(name)?name:null);
    const docConverterQuery=resolveDocConverterQuery(financeParams);
    const docConverterDirect=DOC_CONVERTER_FILES.get(name)||resolveDocConverterVendor(name);
    const docConverterRequested=docConverterQuery.requested||Boolean(docConverterDirect);
    const docConverterFile=docConverterQuery.file||docConverterDirect;
    const tiboResetQuery=resolveTiboResetQuery(financeParams);
    const tiboResetDirect=TIBO_RESET_FILES.get(name)||null;
    const tiboResetRequested=tiboResetQuery.requested||Boolean(tiboResetDirect);
    const tiboResetFile=tiboResetQuery.file||tiboResetDirect;
    const financePage=!financeDownload&&!financeAsset&&!adminAssetFile&&!docConverterRequested&&!tiboResetRequested&&(pathname==='/'||FINANCE_PAGES.has(name)||legacy);
    const financeScript=FINANCE_SCRIPTS.has(name);
    const vocabularyFile=VOCABULARY_FILES.get(name);
    const gated=financePage||financeScript||vocabularyFile||docConverterRequested||tiboResetRequested||Boolean(adminAssetFile);
    const signedIn=gated&&financeUserFor(req);
    if(adminAssetFile){
      if(!signedIn)return json(res,401,{error:'请先登录金融账号'});
      if(!signedIn.isAdmin)return json(res,404,{error:'文件不存在'});
    }
    if(!adminAssetFile&&(name==='finance-admin'||name==='finance-admin.html')){
      if(!signedIn){
        res.writeHead(302,{Location:'/finance','Cache-Control':'private, no-store',Vary:'Cookie'});
        return res.end();
      }
      if(!signedIn.isAdmin)return json(res,404,{error:'文件不存在'});
    }
    if(vocabularyFile&&!canUseBoard(signedIn,'vocabulary'))return json(res,404,{error:'文件不存在'});
    if(docConverterRequested&&!canUseBoard(signedIn,'doc-converter'))return json(res,404,{error:'文件不存在'});
    if(docConverterRequested&&!docConverterFile)return json(res,403,{error:'forbidden'});
    if(tiboResetRequested&&!canUseBoard(signedIn,'ai-reset'))return json(res,404,{error:'文件不存在'});
    if(tiboResetRequested&&!tiboResetFile)return json(res,403,{error:'forbidden'});
    if(financeScript&&!signedIn)return json(res,401,{error:'请先登录金融账号'});
    const pageBoard=STATIC_BOARD.get(name);
    if(pageBoard&&signedIn&&!canUseBoard(signedIn,pageBoard))return json(res,404,{error:'文件不存在'});
    if(name==='football-picks.js'&&!['football','nba'].some(board=>canUseBoard(signedIn,board))){
      return json(res,404,{error:'文件不存在'});
    }
    if(name==='portfolio-backtest.js'&&!['funds','research'].some(board=>canUseBoard(signedIn,board))){
      return json(res,404,{error:'文件不存在'});
    }
    const loginPage=financePage&&!signedIn;
    const relative=adminAssetFile||financeDownload||financeAsset||vocabularyFile||docConverterFile||tiboResetFile||PUBLIC_PAGES.get(pathname)||
      (loginPage?'finance-login.html':pathname==='/'?'finance.html':FINANCE_PAGES.has(name)?name+'.html':name);
    const userAgent=req.headers?.['user-agent']||'';
    const inApp=/(?:^|\s)AstraMarketsDesktop\/(?:macOS|Windows)(?:\s|$)/.test(userAgent)||isAppleWebView(userAgent);
    if(inApp&&FINANCE_INSTALL_PAGES.has(relative)){
      res.writeHead(302,{Location:'/finance','Cache-Control':'private, no-store',Vary:'User-Agent'});
      return res.end();
    }
    const download=APP_ARCHIVES.has(relative);
    if(download&&req.method!=='GET'&&req.method!=='HEAD'){
      res.setHeader('Allow','GET, HEAD');
      return json(res,405,{error:'方法不支持'});
    }
    const optionalAsset=false;
    const teamCrest=/^icons\/(?:football\/[1-9]\d{0,7}|nba\/(?:[1-9]|[12]\d|30))\.png$/.test(relative);
    if(!loginPage&&!vocabularyFile&&!docConverterFile&&!tiboResetFile&&!PUBLIC.has(relative)&&!optionalAsset&&!teamCrest) return json(res,403,{error:'forbidden'});
    const file=path.resolve(root,relative);
    if(!file.startsWith(path.resolve(root)+path.sep)) return json(res,403,{error:'forbidden'});
    const headers={'Content-Type':TYPES[path.extname(file).toLowerCase()]||'application/octet-stream',
      'Cache-Control':gated?'private, no-store':teamCrest?'public, max-age=86400':'no-cache',...(gated?{Vary:'Cookie'}:{})};
    if(download){
      headers['Content-Type']='application/zip';
      headers['Content-Disposition']='attachment; filename="'+path.basename(file)+'"';
    }
    if(path.extname(file)==='.html')headers['Content-Security-Policy']=htmlPolicy(relative);
    if(FINANCE_INSTALL_PAGES.has(relative))headers.Vary='User-Agent';
    const revalidate=DASHBOARD_SCRIPTS.has(relative);
    if(revalidate)headers['Cache-Control']='private, no-cache';
    const versioned=cacheablePublicAsset(relative);
    if(!gated&&!versioned&&relative!=='index.html'&&relative!=='sw.js'){
      if(download){
        return fs.promises.stat(file).then(stat=>{
          headers['Content-Length']=stat.size;
          res.writeHead(200,headers);
          if(req.method==='HEAD')return res.end();
          const stream=fs.createReadStream(file);
          stream.on('error',()=>{if(!res.destroyed)res.destroy();});
          res.on('close',()=>{if(!stream.destroyed)stream.destroy();});
          stream.pipe(res);
        }).catch(()=>json(res,404,{error:'文件不存在'}));
      }
      return fs.readFile(file,(error,body)=>{
        if(error)return json(res,404,{error:'文件不存在'});
        res.writeHead(200,headers);
        res.end(req.method==='HEAD'?undefined:body);
      });
    }
    const allowed=relative==='finance.html'?
      new Set(boards.filter(({id})=>canUseBoard(signedIn,id)).map(({id})=>id)):null;
    const hasDownloadMenu=Boolean(allowed)||relative==='finance-login.html';
    const key=relative+':'+(allowed?[...allowed].join(','):'')+':'+Number(hasDownloadMenu&&inApp);
    return fs.promises.stat(file,{bigint:true}).then(async stat=>{
      const revision=[stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
      let entry=assets.get(key);
      if(entry?.revision===revision){
        assets.delete(key);
        assets.set(key,entry);
      }else{
        const loaded=fs.promises.readFile(file).then(source=>{
          let body=source;
          if(hasDownloadMenu){
            let html=source.toString('utf8')
              .replace('<!-- finance-download-menu -->',inApp?'':FINANCE_DOWNLOAD_MENU);
            if(inApp)html=html.replace(FINANCE_WEB_ONLY,'');
            if(allowed)html=renderBoardAccess(html,allowed);
            body=Buffer.from(html);
          }
          const digest=!gated||revalidate?assetDigest(body):null;
          return {body,digest,encoded:new Map()};
        });
        entry={revision,loaded};
        if(assets.has(key))assets.delete(key);
        else if(assets.size>=48)assets.delete(assets.keys().next().value);
        assets.set(key,entry);
        loaded.catch(()=>{if(assets.get(key)===entry)assets.delete(key);});
      }
      const asset=await entry.loaded;
      headers.Vary=hasDownloadMenu?'Cookie, User-Agent, Accept-Encoding':
        gated?'Cookie, Accept-Encoding':'Accept-Encoding';
      const encoding=preferredEncoding(req.headers?.['accept-encoding']);
      if(!encoding){res.writeHead(406,headers);return res.end();}
      if(asset.digest){
        headers.ETag='W/"'+asset.digest+'"';
        if(versioned&&new URL(req.url,'http://localhost').searchParams.get('v')===asset.digest){
          headers['Cache-Control']='public, max-age=31536000, immutable';
        }
        const validators=(req.headers?.['if-none-match']||'').split(',').map(value=>value.trim().replace(/^W\//,''));
        if((req.method==='GET'||req.method==='HEAD')&&(validators.includes('*')||validators.includes(headers.ETag.slice(2)))){
          res.writeHead(304,headers);
          return res.end();
        }
      }
      const body=await cachedEncoding(asset,encoding);
      if(encoding!=='identity')headers['Content-Encoding']=encoding;
      headers['Content-Length']=body.length;
      res.writeHead(200,headers);
      res.end(req.method==='HEAD'?undefined:body);
    }).catch(error=>json(res,error.code==='ENOENT'||error.code==='ENOTDIR'?404:500,{error:'无法读取文件'}));
  };
}
module.exports={createStaticServer,cacheablePublicAsset,assetDigest};
