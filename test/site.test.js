'use strict';

const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('empty install serves the finance site and protects accounts and data', {timeout: 12000}, async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'astra-oss-test-'));
  const root = path.resolve(__dirname, '..');
  const env = {
    ...process.env, ASTRA_DATA_DIR: dataDir, ASTRA_MARKET_DATA_DIR: path.join(dataDir, 'market'),
    ASTRA_ADMIN_USER_ID: '', HOST: '127.0.0.1', PORT: '0', COOKIE_SECURE: '0',
  };
  let server;
  try {
    const output = execFileSync(process.execPath, ['scripts/create-admin.js'], {cwd: root, env, encoding: 'utf8'});
    const password = output.match(/首次登录密码（仅显示一次）：(.+)/)?.[1];
    assert.ok(password);
    const network = path.join(dataDir, 'no-market-network.js');
    writeFileSync(network, "global.fetch = async () => new Response('', {status: 503});\n");
    server = spawn(process.execPath, ['--require', network, 'server.js'], {cwd: root, env, stdio: ['ignore', 'pipe', 'pipe']});
    const origin = await new Promise((resolve, reject) => {
      let log = '';
      let errors = '';
      server.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
      server.stdout.setEncoding('utf8').on('data', chunk => {
        log += chunk;
        const url = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        if (url) resolve(url);
      });
      server.once('error', reject);
      server.once('exit', code => reject(new Error('Server exited ' + code + ': ' + errors)));
    });
    const request = (url, {cookie, body, method = body ? 'POST' : 'GET'} = {}) => fetch(origin + url, {
      method,
      headers: {...(cookie ? {Cookie: cookie} : {}), ...(body ? {'Content-Type': 'application/json'} : {})},
      body: body ? JSON.stringify(body) : undefined,
    });
    const locked = await request('/finance');
    assert.equal(locked.status, 200);
    assert.match(await locked.text(), /id="financeAuthForm"/);
    assert.match(locked.headers.get('cache-control'), /private, no-store/);
    assert.equal((await request('/api/finance/margin-balance')).status, 401);
    assert.equal((await request('/api/finance/sim-paper')).status, 401);
    assert.equal((await request('/data/finance-accounts.json')).status, 403);

    const login = await request('/api/finance/auth/login', {body: {username: 'admin', password}});
    assert.equal(login.status, 200);
    assert.equal((await login.json()).user.isAdmin, true);
    const admin = login.headers.get('set-cookie').split(';')[0];
    const board = await request('/finance', {cookie: admin});
    assert.match(await board.text(), /id="margin-balance"/);
    assert.equal((await request('/finance-admin', {cookie: admin})).status, 200);
    assert.equal((await request('/macro', {cookie: admin})).status, 200);
    assert.equal((await request('/portfolio-backtest.js', {cookie: admin})).status, 200);

    const member = await request('/api/finance/auth/register', {body: {username: 'member', password: 'only-test-password'}});
    assert.equal(member.status, 201);
    const memberCookie = member.headers.get('set-cookie').split(';')[0];
    const memberId = (await member.json()).user.id;
    assert.equal((await request('/api/finance/auth/accounts', {cookie: memberCookie})).status, 403);
    const accountFile = readFileSync(path.join(dataDir, 'finance-accounts.json'), 'utf8');
    assert.doesNotMatch(accountFile, /only-test-password|passwordPlain/);
    assert.ok(!accountFile.includes(password));
    assert.equal((await request('/api/finance/auth/accounts/' + memberId, {cookie: admin, method: 'DELETE'})).status, 200);
    assert.equal((await request('/api/finance/auth/me', {cookie: memberCookie})).status, 401);

    const noDataset = await request('/api/finance/fund-us-weight', {cookie: admin});
    assert.equal(noDataset.status, 200);
    assert.deepEqual((await noDataset.json()).funds, []);
  } finally {
    if (server && server.exitCode === null) {
      await new Promise(resolve => { server.once('exit', resolve); server.kill(); });
    }
    rmSync(dataDir, {recursive: true, force: true});
  }
});
