'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const {genId, hashPassword, USERNAME} = require('../lib/auth');
const {dataDir} = require('../lib/market-data');

const username = process.argv[2] ?? 'admin';
if (!USERNAME.test(username) || process.argv.length > 3) {
  console.error('用法：npm run bootstrap -- <2–30 位管理员用户名>');
  process.exitCode = 1;
} else {
  const id = genId('fa');
  const password = randomBytes(24).toString('base64url');
  const account = {id, username, passwordHash: hashPassword(password), createdAt: Date.now()};
  try {
    fs.mkdirSync(dataDir, {recursive: true, mode: 0o700});
    fs.writeFileSync(path.join(dataDir, 'finance-accounts.json'),
      JSON.stringify({version: 1, adminId: id, users: [account], sessions: []}),
      {flag: 'wx', mode: 0o600});
    console.log('管理员账号：' + username);
    console.log('首次登录密码（仅显示一次）：' + password);
  } catch (error) {
    if (error.code === 'EEXIST') console.error('账号库已存在，请使用原来的管理员账号。');
    else console.error('创建管理员失败：' + error.code);
    process.exitCode = 1;
  }
}
