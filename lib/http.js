'use strict';
const zlib=require('node:zlib');
const {promisify}=require('node:util');
const brotli=promisify(zlib.brotliCompress),gzip=promisify(zlib.gzip);
const MAX_BODY_BYTES = 16e6;
const encodedJsonCache = new WeakMap();
function preferredEncoding(header='',available=['br','gzip','identity']) {
  const weights=new Map();
  for(const part of header.toLowerCase().split(',')){
    const match=part.trim().match(/^(br|gzip|identity|\*)(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/);
    if(match)weights.set(match[1],match[2]===undefined?1:Number(match[2]));
  }
  const wildcard=weights.get('*')??0;
  let best=null,highest=0;
  for(const name of available){
    const quality=weights.get(name)??(name==='identity'?0:wildcard);
    if(quality>highest){best=name;highest=quality;}
  }
  if(best)return best;
  return !available.includes('identity')||weights.get('identity')===0||
    (!weights.has('identity')&&weights.get('*')===0)?null:'identity';
}
function encodeHttpBody(body,encoding,{dynamic=false}={}){
  if(encoding==='br')return brotli(body,{params:{[zlib.constants.BROTLI_PARAM_QUALITY]:dynamic?3:4}});
  if(encoding==='gzip')return gzip(body,{level:dynamic?4:5});
  return body;
}
function serializedMarketPayload(payload){
  if(!payload||typeof payload!=='object'){
    const body=JSON.stringify(payload);
    return {body,length:Buffer.byteLength(body),encoded:null};
  }
  let entry=encodedJsonCache.get(payload);
  if(!entry){
    const body=JSON.stringify(payload);
    entry={body,length:Buffer.byteLength(body),encoded:new Map()};
    encodedJsonCache.set(payload,entry);
  }
  return entry;
}
function json(response,status,payload,marketData){
  const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'};
  if(!marketData||status!==200){
    const body=JSON.stringify(payload);
    const length=Buffer.byteLength(body);
    response.writeHead(status,{...headers,'Content-Length':length});
    return response.end(body);
  }
  const entry=serializedMarketPayload(payload);
  const {body,length}=entry;
  const vary=response.getHeader?.('Vary');
  headers.Vary=vary?`${vary}, Accept-Encoding`:'Accept-Encoding';
  const canSendIdentity=preferredEncoding(marketData.acceptEncoding,['identity']);
  const encoding=length<4096&&canSendIdentity?'identity':preferredEncoding(marketData.acceptEncoding);
  if(!encoding){
    response.writeHead(406,headers);
    return response.end();
  }
  function send(data,compressed){
    if(response.destroyed)return;
    if(compressed)headers['Content-Encoding']=encoding;
    response.writeHead(status,{...headers,'Content-Length':compressed?data.length:length});
    return response.end(data);
  }
  if(encoding==='identity')return send(body,false);
  let task=entry.encoded?.get(encoding);
  if(!task){
    task=encodeHttpBody(body,encoding,{dynamic:true});
    if(entry.encoded){
      const stored=task.catch(error=>{if(entry.encoded.get(encoding)===stored)entry.encoded.delete(encoding);throw error;});
      entry.encoded.set(encoding,stored);
      task=stored;
    }
  }
  return task.then(data=>send(data,true),()=>{
    if(canSendIdentity)return send(body,false);
    if(!response.destroyed){response.writeHead(503,headers);response.end();}
  });
}
function setCookie(response,name,value,maxAge,cookiePath='/') {
  const expiration=maxAge==null?'':`; Max-Age=${maxAge}`;
  const secure=process.env.COOKIE_SECURE==='1'?'; Secure':'';
  response.setHeader('Set-Cookie',`${name}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Lax${secure}${expiration}`);
}
function parseCookies(header) {
  const cookies={};
  for(const part of (header||'').split(';')) {
    const index=part.indexOf('=');
    if(index>0) cookies[part.slice(0,index).trim()]=part.slice(index+1).trim();
  }
  return cookies;
}
function readBody(request, maxBytes=MAX_BODY_BYTES, sizeError='图片总大小超过限制，请减少图片数量或压缩后重试') {
  return new Promise((resolve,reject)=>{
    let length=0, finished=false,tooLarge=false;
    const chunks=[];
    const finish=value=>{if(!finished){finished=true;resolve(value);}};
    request.on('data',chunk=>{
      length+=chunk.length;
      if(length>maxBytes){tooLarge=true;chunks.length=0;return;}
      chunks.push(chunk);
    });
    request.on('end',()=>{
      if(tooLarge){finished=true;return reject(Object.assign(new Error(sizeError),{status:413}));}
      if(!chunks.length)return finish({});
      try{finish(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch(_){finish({});}
    });
    request.on('error',()=>finish({}));
  });
}
module.exports={json,setCookie,parseCookies,readBody,preferredEncoding,encodeHttpBody};
