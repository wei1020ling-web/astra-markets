'use strict';
const crypto = require('node:crypto');
const {promisify} = require('node:util');
const USERNAME = /^[A-Za-z0-9_\u4e00-\u9fa5]{2,30}$/;
const derivePassword = promisify(crypto.scrypt);
const LOGIN_WINDOW = 10 * 60 * 1000;
const LOGIN_IP_FAILURES = 100;
const LOGIN_ACCOUNT_FAILURES = 10;
const LOGIN_PENDING_LIMIT = 64;

function genId(prefix) { return prefix+'_'+crypto.randomBytes(8).toString('hex'); }
function hashPassword(password) {
  const salt=crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(password,salt,64).toString('hex')}`;
}
async function hashPasswordAsync(password) {
  const salt=crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${(await derivePassword(password,salt,64)).toString('hex')}`;
}
function verifyPassword(password,stored) {
  const parts=String(stored).split('$');
  if (parts.length!==3) return false;
  try {
    const expected=Buffer.from(parts[2],'hex');
    const actual=crypto.scryptSync(password,parts[1],64);
    return expected.length===actual.length && crypto.timingSafeEqual(expected,actual);
  } catch (_) { return false; }
}
async function verifyLoginPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 3) return false;
  try {
    const expected = Buffer.from(parts[2], 'hex');
    if (expected.length !== 64) return false;
    const actual = await derivePassword(password, parts[1], 64);
    return crypto.timingSafeEqual(expected, actual);
  } catch (_) { return false; }
}
function createPasswordAuthenticator({getUsers,clientAddress,now=Date.now}) {
  const loginAttempts = new Map();
  let pendingLogins = 0;
  let nextLoginCleanup = 0;
  return async function authenticate(req, username, password) {
    const time = now();
    if (time >= nextLoginCleanup) {
      for (const [key, entry] of loginAttempts) {
        if (!entry.pending && entry.until <= time) loginAttempts.delete(key);
      }
      nextLoginCleanup = time + 60 * 1000;
    }
    const ip = clientAddress(req);
    const keys = [ip, ip + '\0' + username.slice(0, 64)];
    const entries = keys.map(key => {
      const entry = loginAttempts.get(key);
      if (entry && (entry.pending || entry.until > time)) return entry;
      return {failures:0, pending:0, until:time + LOGIN_WINDOW};
    });
    const limits = [LOGIN_IP_FAILURES, LOGIN_ACCOUNT_FAILURES];
    if (pendingLogins >= LOGIN_PENDING_LIMIT || loginAttempts.size >= 10000 ||
        entries.some((entry, index) => entry.failures + entry.pending >= limits[index])) {
      return {status:429,error:'登录尝试过于频繁，请稍后再试'};
    }
    for (const [i, entry] of entries.entries()) {
      entry.pending++;
      loginAttempts.set(keys[i], entry);
    }
    pendingLogins++;
    const user=getUsers().find(item=>item.username===username);
    const storedHash = user?.passwordHash;
    let verified = false;
    try {
      verified = Boolean(user && await verifyLoginPassword(password, storedHash) &&
        user.passwordHash === storedHash && getUsers().includes(user));
    } finally {
      pendingLogins--;
      for (const [i, entry] of entries.entries()) {
        entry.pending--;
        if (!verified) entry.failures++;
        if (verified && i === 1) entry.failures = 0;
        if (!entry.failures && !entry.pending) loginAttempts.delete(keys[i]);
      }
    }
    if (!verified) return {status:401,error:'账号或密码错误'};
    return {user};
  };
}
module.exports={createPasswordAuthenticator,genId,hashPassword,hashPasswordAsync,USERNAME};
