'use strict';
const net=require('node:net');
// Limits are scoped to the direct client address. A trusted proxy must be configured
// separately before its forwarding headers can be used for attribution.
function normalizeAddress(address) {
  return String(address||'').replace(/^::ffff:/i,'');
}
function getClientAddress(request,trustedProxies=[]) {
  const peer=normalizeAddress(request.socket?.remoteAddress)||'unknown';
  if(!trustedProxies.map(normalizeAddress).includes(peer))return peer;
  const forwarded=String(request.headers?.['x-forwarded-for']||'').split(',').pop().trim();
  return net.isIP(forwarded)?normalizeAddress(forwarded):peer;
}
function createSecurity({now=()=>Date.now(),trustedProxies=[]}={}) {
  const counters=new Map();
  const rules=[
    {path:'/api/register',limit:15,window:60*60e3},
    {path:'/api/finance/auth/predictions',limit:120,window:10*60e3},
    {path:'/api/finance/auth/register',limit:15,window:60*60e3},
    {path:'/api/admin/account-password',limit:20,window:10*60e3},
    {path:'/api/admin/users/reset-password',limit:20,window:10*60e3},
    {path:'/api/account/password',limit:10,window:10*60e3},
    {path:'/api/admin/registration-key',limit:10,window:10*60e3},
    {path:'/api/bind',limit:20,window:10*60e3},
    {path:'/api/bind-elder',limit:20,window:60*60e3},
    {path:'/api/ai/analyze',limit:40,window:10*60e3},
    {path:'/api/ai/analysis-jobs',limit:40,window:10*60e3},
    {path:'/api/feedback',limit:20,window:60*60e3},
  ];
  function check(request,pathname) {
    const method=request.method||'GET',headers=request.headers||{};
    if(!['GET','HEAD','OPTIONS'].includes(method)) {
      if(headers['sec-fetch-site']==='cross-site')return {status:403,error:'不允许跨站请求'};
      if(headers.origin) {
        try {
          const origin=new URL(headers.origin);
          const trusted=trustedProxies.map(normalizeAddress).includes(normalizeAddress(request.socket?.remoteAddress));
          const https=request.socket?.encrypted||trusted&&headers['x-forwarded-proto']==='https';
          if(!['http:','https:'].includes(origin.protocol)||https&&origin.protocol!=='https:'||
            origin.host.toLowerCase()!==String(headers.host||'').toLowerCase())return {status:403,error:'不允许跨站请求'};
        } catch(_) {return {status:403,error:'不允许跨站请求'};}
      }
      if(['POST','PUT','PATCH'].includes(method) && !/^application\/json(?:\s*;|\s*$)/i.test(headers['content-type']||''))return {status:415,error:'请求格式不支持'};
    }
    const canonical=pathname.replace(/\/{2,}/g,'/').replace(/\/$/,'');
    const ratePath=/^\/api\/admin\/users\/[^/]+\/reset-password$/.test(canonical)
      ?'/api/admin/users/reset-password':canonical;
    const rule=method==='POST'&&rules.find(item=>item.path===ratePath||ratePath.startsWith(item.path+'/'));
    if(!rule)return null;
    const time=now(),client=getClientAddress(request,trustedProxies),key=client+'|'+rule.path;
    if(counters.size>5000) {
      for(const [entry,record] of counters) if(record.until<=time)counters.delete(entry);
      if(counters.size>10000)return {status:429,error:'请求过于频繁，请稍后再试'};
    }
    let record=counters.get(key);
    if(!record||record.until<=time){record={count:0,until:time+rule.window};counters.set(key,record);}
    if(++record.count>rule.limit)return {status:429,error:'请求过于频繁，请稍后再试'};
    return null;
  }
  return {check};
}
function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Permissions-Policy','geolocation=(), microphone=(), camera=(self)');
}

function htmlPolicy(file) {
  const medicine=file==='index.html';
  const financeAdmin=file==='finance-admin.html';
  const startup=file==='finance.html'?" 'sha256-EAlPTk6+4F9fjSlIV2TkknsssVYG1IFUnfbJsQjcTVc='":
    medicine?" 'sha256-qwCBDJcmYomY3jQ/FXZS37NTtOKELqAgRv7fTzJBxo8='":'';
  const ocrHosts=' https://cdn.jsdelivr.net https://unpkg.com https://registry.npmmirror.com https://tessdata.projectnaptha.com';
  const scripts=medicine?" 'wasm-unsafe-eval'"+ocrHosts:'';
  const adminLocal=financeAdmin?' http://127.0.0.1:* http://localhost:* https://127.0.0.1:* https://localhost:*':'';
  const connect=medicine?ocrHosts:' https://gamma-api.polymarket.com https://clob.polymarket.com'+adminLocal;
  const docConverter=file==='doc-converter.html';
  return [
    "default-src 'self'", "script-src 'self'"+startup+scripts, "style-src 'self' 'unsafe-inline'",
    ...(docConverter?["font-src 'self' data: blob:"]:[]),
    "connect-src 'self'"+connect, "img-src 'self' data: blob:", "media-src 'self' blob:",
    "worker-src 'self' blob:", "object-src 'none'", "frame-ancestors 'none'",
    "base-uri 'self'", "form-action 'self'",
  ].join('; ');
}

function validPushSubscription(subscription) {
  const {endpoint,keys}=subscription??{};
  if(typeof endpoint!=='string'||endpoint.length>4096||
     !/^[\w-]{87}=?$/.test(keys?.p256dh??'')||!/^[-\w]{22}(?:==)?$/.test(keys?.auth??''))return false;
  try{
    const {protocol,username,password,port,hostname,hash}=new URL(endpoint);
    return protocol==='https:'&&!username&&!password&&!port&&!hash&&
      (['fcm.googleapis.com','push.services.mozilla.com','updates.push.services.mozilla.com'].includes(hostname)||
        hostname.endsWith('.push.apple.com')||hostname.endsWith('.notify.windows.com'));
  }catch{return false;}
}
function photoAssignmentsAllowed(currentData,nextData,user,uploads) {
  const ids=data=>new Set((Array.isArray(data?.medicines)?data.medicines:[]).flatMap(medicine=>
    Array.isArray(medicine?.photos)?medicine.photos.filter(id=>typeof id==='string'):[]));
  const existing=ids(currentData);
  for(const id of ids(nextData)) {
    if(existing.has(id))continue;
    const photo=(uploads||[]).find(item=>item.id===id);
    if(!photo || (photo.userId ? photo.userId!==user.id : photo.username!==user.username))return false;
  }
  return true;
}
module.exports={createSecurity,setSecurityHeaders,htmlPolicy,validPushSubscription,photoAssignmentsAllowed,getClientAddress};
