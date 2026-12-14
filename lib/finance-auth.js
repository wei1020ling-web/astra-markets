'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {createHash, randomBytes} = require('node:crypto');
const {createPasswordAuthenticator, genId, hashPasswordAsync, USERNAME} = require('./auth');
const {json, parseCookies, readBody, setCookie} = require('./http');
const jpeg = require('./vendor/jpeg-js');
const {boards, boardIds, canUseBoardByDefault} = require('./finance-board-access');
const {createPresenceHistory} = require('./finance-presence-history');

const PREFIX = '/api/finance/auth';
const COOKIE = 'astra_web_session';
const LEGACY_COOKIE = 'astra_session';
const SESSION_SECONDS = 30 * 86400;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const AVATAR_VERSION = /^[a-f0-9]{24}$/;
const ACCOUNT_ID = /^fa_[a-f0-9]{16}$/;
const MAX_AVATAR_BYTES = 64 * 1024;
const MAX_PROFILE_BYTES = 96 * 1024;
const ONLINE_WINDOW_MS = 120_000;
const COMPETITION_CAPACITY = 4;
const MAX_LOGIN_HISTORY = 200;
const beijingDate = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai'});

function summarizeDevice(userAgent = '') {
  const ua = String(userAgent || '');
  if (!ua) return '未知设备';
  if (/AstraMarketsDesktop\/macOS/i.test(ua)) return 'Mac 桌面 App';
  if (/AstraMarketsDesktop\/Windows/i.test(ua)) return 'Windows 桌面 App';
  const os = /iPhone/i.test(ua) ? 'iPhone'
    : /iPad/i.test(ua) ? 'iPad'
    : /Android/i.test(ua) ? 'Android'
    : /Macintosh|Mac OS X/i.test(ua) ? 'macOS'
    : /Windows/i.test(ua) ? 'Windows'
    : /Linux/i.test(ua) ? 'Linux'
    : '其他设备';
  const browser = /Edg\//i.test(ua) ? 'Edge'
    : /Chrome\//i.test(ua) && !/Edg\//i.test(ua) ? 'Chrome'
    : /Firefox\//i.test(ua) ? 'Firefox'
    : /Safari\//i.test(ua) && !/Chrome\//i.test(ua) ? 'Safari'
    : /AppleWebKit\//i.test(ua) && /Macintosh|iPhone|iPad/i.test(ua) ? 'App 内置视图'
    : '';
  return browser ? `${os} / ${browser}` : os;
}

function sessionKey(token) {
  return typeof token === 'string' && TOKEN_PATTERN.test(token) ? createHash('sha256').update(token).digest('hex') : null;
}

function normalizeAvatar(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_AVATAR_BYTES / 3) * 4 + 23) {
    throw new Error('头像图片过大，请重新选择');
  }
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new Error('请上传有效的头像图片');
  const buffer = Buffer.from(match[1], 'base64');
  if (buffer.length > MAX_AVATAR_BYTES || buffer.toString('base64') !== match[1]) throw new Error('请上传有效的头像图片');
  try {
    const image = jpeg.decode(buffer, {
      useTArray: true, tolerantDecoding: false, maxResolutionInMP: 0.066, maxMemoryUsageInMB: 8,
    });
    if (image.width !== image.height || image.width > 256 || image.width < 1) throw new Error('尺寸不符');
    return jpeg.encode(image, 82).data;
  } catch (_) {
    throw new Error('头像图片无法读取，请重新选择');
  }
}

function createFinanceAuth({dataDir, clientAddress, purgePredictions, adminId = process.env.ASTRA_ADMIN_USER_ID,
  presenceNow = () => performance.now(), presenceFlushIntervalMs = 0, readAdminStats = () => ({}), readAccountWagers = () => ({sports: [], predictions: []}),
  enrollCompetitionMember, readServerLoad = async () => null,
  readReleaseNotes = () => [],
  initialCompetitionMembers = (process.env.ASTRA_COMPETITION_MEMBER_IDS ?? '').split(',').map(id => id.trim()).filter(id => ACCOUNT_ID.test(id))}) {
  const filename = path.join(dataDir, 'finance-accounts.json');
  const avatarDir = path.join(dataDir, 'finance-avatars');
  const activeAccounts = new Map();
  const activeAccountIps = new Map();
  const presenceHistory = createPresenceHistory(dataDir, {flushIntervalMs: presenceFlushIntervalMs});
  let store;
  let usersById = new Map();
  let sessionsByKey = new Map();

  function indexStore(next) {
    store = next;
    usersById = new Map(next.users.map(item => [item.id, item]));
    sessionsByKey = new Map(next.sessions.map(item => [item.key, item]));
    return next;
  }

  function ensureStore() {
    return store ?? indexStore(load());
  }

  function load() {
    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(filename, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return {version: 1, users: [], sessions: []};
    }
    if (saved?.version !== 1 || !Array.isArray(saved.users) || !Array.isArray(saved.sessions)) {
      throw new Error('金融账号数据版本不受支持');
    }
    if (saved.competitionMembers !== undefined && (!Array.isArray(saved.competitionMembers) ||
        saved.competitionMembers.some(id => typeof id !== 'string' || !ACCOUNT_ID.test(id)))) {
      throw new Error('模拟大赛名单格式不符');
    }
    return saved;
  }

  function competitionMemberIds() {
    return ensureStore().competitionMembers ?? initialCompetitionMembers;
  }

  function canEnterCompetition(user) {
    return !!user && competitionMemberIds().includes(user.id);
  }

  const authenticate = createPasswordAuthenticator({getUsers: () => ensureStore().users, clientAddress});
  const isAdmin = account => !!account && account.id === (adminId || store?.adminId);
  const publicUser = ({id, username, displayName, avatarVersion}) => ({id, username,
    ...(displayName ? {displayName} : {}),
    ...(avatarVersion ? {avatarUrl: `${PREFIX}/avatar/${avatarVersion}`} : {}),
    ...(isAdmin({id,username}) ? {isAdmin: true} : {}),
  });

  function canUseBoard(user, board) {
    if (!user || !boardIds.has(board)) return false;
    if (board === 'sim-trading') return canEnterCompetition(user);
    ensureStore();
    const account = usersById.get(user.id);
    if (!account) return false;
    const override = account.boardAccess?.[board];
    return typeof override === 'boolean' ? override : canUseBoardByDefault(user, board, canEnterCompetition);
  }

  function accessFor(user) {
    return boards.filter(({id}) => canUseBoard(user, id)).map(({id}) => id);
  }

  function boardAccessRow(account) {
    const user = publicUser(account);
    const {id, username, displayName} = user;
    return {id, username, displayName, access: accessFor(user)};
  }

  function save(next) {
    const temporary = path.join(dataDir, '.finance-accounts-' + randomBytes(8).toString('hex') + '.tmp');
    fs.mkdirSync(dataDir, {recursive: true});
    try {
      fs.writeFileSync(temporary, JSON.stringify(next), {mode: 0o600, flag: 'wx'});
      fs.renameSync(temporary, filename);
    } catch (error) {
      fs.rmSync(temporary, {force: true});
      throw error;
    }
    indexStore(next);
  }

  function normalizeClientIp(req) {
    const raw = String(clientAddress?.(req) || '').trim().replace(/^::ffff:/i, '').slice(0, 64);
    return net.isIP(raw) ? raw : '';
  }

  function accountLastIp(account) {
    if (Array.isArray(account.loginHistory)) {
      for (let i = account.loginHistory.length - 1; i >= 0; i--) {
        const ip = String(account.loginHistory[i]?.ip || '').trim().replace(/^::ffff:/i, '');
        if (ip && ip !== 'unknown') return ip;
      }
    }
    if (typeof account.lastSeenIp === 'string' && account.lastSeenIp) return account.lastSeenIp;
    return activeAccountIps.get(account.id) || '';
  }

  function startSession(req, res, account, previousKeys, status) {
    const now = Date.now();
    const token = randomBytes(32).toString('hex');
    const rawIp = String(clientAddress?.(req) || '').trim().replace(/^::ffff:/i, '').slice(0, 64);
    const ip = rawIp && rawIp !== 'unknown' ? rawIp : '';
    const loginEntry = {
      at: now,
      type: status === 201 ? 'register' : 'login',
      ip,
      device: summarizeDevice(req?.headers?.['user-agent']),
    };
    const priorHistory = Array.isArray(account.loginHistory) ? account.loginHistory : [];
    const loginHistory = [...priorHistory, loginEntry].slice(-MAX_LOGIN_HISTORY);
    const updatedAccount = {...account, loginHistory, ...(ip ? {lastSeenIp: ip} : {})};
    if (ip) activeAccountIps.set(account.id, ip);
    const users = status === 201
      ? [...store.users, updatedAccount]
      : store.users.map(item => item.id === account.id ? updatedAccount : item);
    const sessions = store.sessions.filter(session => session.expiresAt > now && !previousKeys.includes(session.key));
    sessions.push({key: sessionKey(token), userId: account.id, createdAt: now, expiresAt: now + SESSION_SECONDS * 1000});
    save({...store, users, sessions});
    setCookie(res, COOKIE, token, SESSION_SECONDS);
    return json(res, status, {user: publicUser(updatedAccount)});
  }

  function sessionFor(token) {
    const key = sessionKey(token);
    if (!key) return null;
    ensureStore();
    const session = sessionsByKey.get(key);
    return session && session.expiresAt > Date.now() ? session : null;
  }

  function accountFor(req) {
    const session = sessionFor(parseCookies(req.headers.cookie)[COOKIE]);
    return session && usersById.get(session.userId);
  }

  function userFor(req) {
    const user = accountFor(req);
    return user ? publicUser(user) : null;
  }

  function prunePresence(now) {
    for (const [id, lastSeen] of activeAccounts) {
      if (now - lastSeen < ONLINE_WINDOW_MS) break;
      activeAccounts.delete(id);
    }
  }

  function samplePresence(at = Date.now()) {
    prunePresence(presenceNow());
    presenceHistory.record(at, activeAccounts.size);
  }

  function reportPresence(req, res) {
    if (req.method !== 'POST') return json(res, 405, {error: '方法不支持'});
    const account = accountFor(req);
    if (!account) return json(res, 401, {error: '未登录金融账号'});

    const now = presenceNow();
    // Moving a refreshed entry to the end keeps the oldest activity first.
    activeAccounts.delete(account.id);
    activeAccounts.set(account.id, now);
    const liveIp = normalizeClientIp(req);
    if (liveIp) {
      activeAccountIps.set(account.id, liveIp);
      if (account.lastSeenIp !== liveIp) {
        const updatedAccount = {...account, lastSeenIp: liveIp};
        try {
          save({...store, users: store.users.map(item => item.id === account.id ? updatedAccount : item)});
        } catch (error) {
          console.error('[金融IP记录]', error.code || error.name);
        }
      }
    }
    prunePresence(now);
    const includeAccess = new URL(req.url, 'http://localhost').searchParams.get('board-access') === '1';
    return json(res, 200, {online: activeAccounts.size,
      ...(includeAccess ? {boardAccess: accessFor(publicUser(account)).join(' ')} : {}),});
  }

  function avatarPath(account) {
    return path.join(avatarDir, account.id + '-' + account.avatarVersion + '.jpg');
  }

  function removeAvatar(account) {
    if (!account.avatarVersion) return;
    try { fs.rmSync(avatarPath(account), {force: true}); }
    catch (error) { console.error('[金融头像清理]', error.code); }
  }

  function finishDeletion(id) {
    activeAccounts.delete(id);
    activeAccountIps.delete(id);
    purgePredictions(id);
    let files;
    try { files = fs.readdirSync(avatarDir); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      files = [];
    }
    for (const file of files) {
      if (file.startsWith(id + '-') && AVATAR_VERSION.test(file.slice(id.length + 1, -4)) && file.endsWith('.jpg')) {
        fs.rmSync(path.join(avatarDir, file), {force:true});
      }
    }
    save({...store, pendingDeletions:store.pendingDeletions.filter(item=>item!==id)});
  }

  function retryPendingDeletions() {
    const current = ensureStore();
    for (const id of current.pendingDeletions ?? []) {
      if (typeof id !== 'string' || !/^fa_[a-f0-9]{16}$/.test(id) || usersById.has(id)) continue;
      try { finishDeletion(id); }
      catch (error) { console.error('[金融账号清理]', error.code || error.name); }
    }
    const now = Date.now();
    const activeSessions = store.sessions.filter(session => session.expiresAt > now);
    if (activeSessions.length !== store.sessions.length) {
      save({...store, sessions: activeSessions});
    }
  }

  async function updateProfile(req, res) {
    if (!accountFor(req)) return json(res, 401, {error: '未登录金融账号'});
    const body = await readBody(req, MAX_PROFILE_BYTES, '头像图片过大，请重新选择');
    const account = accountFor(req);
    if (!account) return json(res, 401, {error: '未登录金融账号'});
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('displayName' in body || 'avatar' in body)) {
      return json(res, 400, {error: '请输入显示名字或选择头像'});
    }
    const updated = {...account};
    if ('displayName' in body) {
      const name = typeof body.displayName === 'string' ? body.displayName.trim() : null;
      if (name === null || [...name].length > 30 || /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name)) {
        return json(res, 400, {error: '显示名字最多 30 个字，且须为单行文字'});
      }
      if (name) updated.displayName = name;
      else delete updated.displayName;
    }
    let newAvatar;
    if ('avatar' in body) {
      try { newAvatar = normalizeAvatar(body.avatar); }
      catch (error) { return json(res, 400, {error: error.message}); }
      if (newAvatar) updated.avatarVersion = randomBytes(12).toString('hex');
      else delete updated.avatarVersion;
    }
    try {
      if (newAvatar) {
        fs.mkdirSync(avatarDir, {recursive: true, mode: 0o700});
        fs.writeFileSync(avatarPath(updated), newAvatar, {mode: 0o600, flag: 'wx'});
      }
      save({...store, users: store.users.map(item => item.id === account.id ? updated : item)});
    } catch (error) {
      if (newAvatar && error.code !== 'EEXIST') removeAvatar(updated);
      throw error;
    }
    if (updated.avatarVersion !== account.avatarVersion) removeAvatar(account);
    return json(res, 200, {user: publicUser(updated)});
  }

  function sendAvatar(req, res, version) {
    const account = accountFor(req);
    if (!account) return json(res, 401, {error: '未登录金融账号'});
    if (!AVATAR_VERSION.test(version) || version !== account.avatarVersion) return json(res, 404, {error: '头像不存在'});
    return writeAvatar(res, account);
  }

  async function writeAvatar(res, account) {
    let image;
    try { image = await fs.promises.readFile(avatarPath(account)); }
    catch (error) {
      if (error.code === 'ENOENT') return json(res, 404, {error: '头像不存在'});
      throw error;
    }
    res.writeHead(200, {'Content-Type': 'image/jpeg', 'Content-Length': image.length,
      'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin', Vary: 'Cookie'});
    res.end(image);
  }

  function sendRankingAvatar(res, version) {
    const account = AVATAR_VERSION.test(version) && ensureStore().users.find(user => user.avatarVersion === version);
    if (!account) return json(res, 404, {error: '头像不存在'});
    return writeAvatar(res, account);
  }

  function managedAccounts(adminId) {
    return store.users.filter(user => user.id !== adminId)
      .map(user => {
        const lastLoginIp = accountLastIp(user);
        return {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          ...(lastLoginIp ? {lastLoginIp} : {}),
        };
      });
  }

  function competitionRoster() {
    return store.users.filter(canEnterCompetition).map(user => user.username);
  }

  async function manageCompetition(req, res, action) {
    const body = await readBody(req, 1024, '大赛管理请求过大');
    const admin = accountFor(req);
    if (!admin) return json(res, 401, {error: '未登录金融账号'});
    if (!isAdmin(admin)) return json(res, 403, {error: '仅金融管理员可以管理大赛报名'});
    if (action === 'competition-enrollment') {
      const user = store.users.find(account => account.username === body?.username);
      if (!user) return json(res, 404, {error: '未找到该登录账号'});
      const entry = enrollCompetitionMember?.(user);
      if (!entry) return json(res, 409, {error: '请先把该账号加入大赛名单'});
      return json(res, 200, {username: user.username, ...entry});
    }
    const removed = store.users.find(user => user.username === body?.removeUsername);
    const added = store.users.find(user => user.username === body?.addUsername);
    if (!removed || !added) return json(res, 400, {error: '请输入两个已注册的登录账号'});
    if (!canEnterCompetition(removed) || canEnterCompetition(added)) {
      return json(res, 409, {error: '请从当前名单移出一人，并选择一名未在名单中的账号'});
    }
    const competitionMembers = competitionMemberIds().map(id => id === removed.id ? added.id : id);
    save({...store, competitionMembers});
    return json(res, 200, {competitionMembers: competitionRoster()});
  }

  async function manageBoardAccess(req, res) {
    const body = await readBody(req, 4096, '看板权限请求过大');
    const admin = accountFor(req);
    if (!admin) return json(res, 401, {error: '未登录金融账号'});
    if (!isAdmin(admin)) return json(res, 403, {error: '仅金融管理员可以修改看板权限'});
    const {id, before, changes} = body ?? {};
    if (typeof id !== 'string' || !ACCOUNT_ID.test(id) ||
        !Array.isArray(before) || before.length > boards.length || before.some(key => !boardIds.has(key)) ||
        !changes || typeof changes !== 'object' || Array.isArray(changes)) {
      return json(res, 400, {error: '看板权限请求无效'});
    }
    const edits = Object.entries(changes);
    if (!edits.length || edits.some(([key, value]) => !boardIds.has(key) || typeof value !== 'boolean')) {
      return json(res, 400, {error: '请选择有效的看板权限'});
    }
    const account = store.users.find(user => user.id === id);
    if (!account) return json(res, 404, {error: '金融账号不存在'});
    const current = boardAccessRow(account).access;
    const same = current.length === before.length && current.every(board => before.includes(board));
    const unchanged = edits.every(([board, allow]) => current.includes(board) === allow);
    if (unchanged) return json(res, 200, {access: current, competitionMembers: competitionRoster()});
    if (!same) return json(res, 409, {error: '看板权限已更新，请核对最新勾选后重试', access: current});
    const overrides = {...account.boardAccess};
    const user = publicUser(account);
    const members = new Set(competitionMemberIds());
    for (const [board, allow] of edits) {
      if (board === 'sim-trading') {
        if (!allow) members.delete(id);
        else {
          if (!members.has(id) && competitionRoster().length >= COMPETITION_CAPACITY) {
            return json(res, 409, {error: '模拟大赛限 4 人，请先取消一位参赛者的权限'});
          }
          members.add(id);
        }
      } else if (canUseBoardByDefault(user, board, canEnterCompetition) === allow) {
        delete overrides[board];
      } else {
        overrides[board] = allow;
      }
    }
    const next = {...account, boardAccess: overrides};
    save({...store, users: store.users.map(item => item.id === id ? next : item),
      ...(Object.hasOwn(changes, 'sim-trading') ? {competitionMembers: [...members]} : {})});
    return json(res, 200, {access: boardAccessRow(next).access, competitionMembers: competitionRoster()});
  }

  async function adminOverview(req, res) {
    const serverLoad = await readServerLoad();
    const admin = accountFor(req);
    if (!admin) return json(res, 401, {error: '未登录金融账号'});
    if (!isAdmin(admin)) return json(res, 403, {error: '仅金融管理员可以查看后台'});
    const now = presenceNow();
    const updatedAt = Date.now();
    prunePresence(now);
    const online = store.users.filter(user => activeAccounts.has(user.id)).map(user => {
      const lastLoginIp = accountLastIp(user);
      return {
        username: user.username,
        displayName: user.displayName,
        lastSeenAt: updatedAt - Math.round(now - activeAccounts.get(user.id)),
        ...(lastLoginIp ? {lastLoginIp} : {}),
      };
    }).sort((a,b) => b.lastSeenAt - a.lastSeenAt);
    const today = Date.parse(beijingDate.format(updatedAt) + 'T00:00:00+08:00');
    let onlineHistory = null;
    try { onlineHistory = presenceHistory.read(updatedAt); }
    catch (error) { console.error('[金融在线历史]', error.code || error.name); }
    return json(res, 200, {
      updatedAt, online, onlineHistory, accounts: managedAccounts(admin.id), competitionMembers: competitionRoster(), serverLoad,
      boardPermissions: {boards, accounts: store.users.map(boardAccessRow)},
      totals: {accounts: store.users.length, registeredToday: store.users.filter(user => user.createdAt >= today && user.createdAt <= updatedAt).length,
        ...readAdminStats()},
    });
  }

  function accountLoginRecords(account) {
    const recorded = Array.isArray(account.loginHistory)
      ? account.loginHistory
        .filter(item => item && Number.isFinite(item.at))
        .map(({at, type, ip, device}) => ({
          at,
          type: type === 'register' ? 'register' : 'login',
          ip: typeof ip === 'string' ? ip : '',
          device: typeof device === 'string' && device ? device : '未知设备',
        }))
      : [];
    if (recorded.length) {
      return recorded.sort((a, b) => b.at - a.at);
    }
    // 兼容升级前的历史账号：根据仍有效的会话与注册时间补齐基线记录
    const fallback = [];
    const now = Date.now();
    for (const session of store.sessions) {
      if (session.userId !== account.id || session.expiresAt <= now) continue;
      const at = Number.isFinite(session.createdAt) ? session.createdAt : session.expiresAt - SESSION_SECONDS * 1000;
      if (Number.isFinite(at) && at > 0) {
        fallback.push({at, type: 'session', ip: accountLastIp(account), device: '历史活跃会话（升级前）'});
      }
    }
    if (Number.isFinite(account.createdAt) && account.createdAt > 0) {
      fallback.push({at: account.createdAt, type: 'register', ip: '', device: '账号注册（升级前）'});
    }
    return fallback.sort((a, b) => b.at - a.at);
  }

  function accountActivity(target) {
    const nowPerf = presenceNow();
    const updatedAt = Date.now();
    prunePresence(nowPerf);
    const online = activeAccounts.has(target.id);
    const lastSeenAt = online ? updatedAt - Math.round(nowPerf - activeAccounts.get(target.id)) : null;
    const logins = accountLoginRecords(target);
    const rawWagers = readAccountWagers(target.id) ?? {};
    const sports = Array.isArray(rawWagers.sports) ? rawWagers.sports : [];
    const predictions = Array.isArray(rawWagers.predictions) ? rawWagers.predictions : [];
    const items = [...sports, ...predictions].sort((a, b) => (b.sortAt ?? 0) - (a.sortAt ?? 0));
    let pending = 0, settled = 0, totalStakeCents = 0, totalPayoutCents = 0;
    for (const item of items) {
      if (item.status === 'pending') pending++;
      else settled++;
      if (Number.isFinite(item.stakeCents)) totalStakeCents += item.stakeCents;
      if (Number.isFinite(item.payoutCents)) totalPayoutCents += item.payoutCents;
    }
    return {
      account: {
        id: target.id,
        username: target.username,
        ...(target.displayName ? {displayName: target.displayName} : {}),

        ...(accountLastIp(target) ? {lastLoginIp: accountLastIp(target)} : {}),
        createdAt: target.createdAt ?? null,
        online,
        lastSeenAt,
      },
      logins,
      wagers: {
        summary: {
          total: items.length,
          pending,
          settled,
          sportsCount: sports.length,
          predictionCount: predictions.length,
          totalStakeCents,
          totalPayoutCents,
        },
        items,
      },
    };
  }

  function manageAccounts(req, res, action) {
    const admin = accountFor(req);
    if (!admin) return json(res, 401, {error: '未登录金融账号'});
    if (!isAdmin(admin)) return json(res, 403, {error: '仅金融管理员可以管理账号'});
    if (action === 'admin-overview' && req.method === 'GET') return adminOverview(req, res);
    if (action === 'release-notes' && req.method === 'GET') return json(res, 200, {releases: readReleaseNotes()});
    if (action === 'board-access' && req.method === 'POST') return manageBoardAccess(req, res);
    if ((action === 'competition-roster' || action === 'competition-enrollment') && req.method === 'POST') {
      return manageCompetition(req, res, action);
    }
    if (action === 'accounts' && req.method === 'GET') return json(res, 200, {accounts: managedAccounts(admin.id)});
    const activityId = action.match(/^accounts\/(fa_[a-f0-9]{16})\/activity$/)?.[1];
    if (activityId) {
      if (req.method !== 'GET') return json(res, 405, {error: '方法不支持'});
      const target = store.users.find(user => user.id === activityId);
      if (!target) return json(res, 404, {error: '金融账号不存在'});
      return json(res, 200, accountActivity(target));
    }
    const targetId = action.match(/^accounts\/(fa_[a-f0-9]{16})$/)?.[1];
    if (!targetId || req.method !== 'DELETE') return json(res, 405, {error: '方法不支持'});
    if (targetId === admin.id) return json(res, 403, {error: '管理员不能删除自己的账号'});
    const target = store.users.find(user => user.id === targetId);
    const pendingDeletions=store.pendingDeletions ?? [];
    if (!target && !pendingDeletions.includes(targetId)) return json(res, 404, {error: '金融账号不存在'});
    if (target) {
      save({...store, users:store.users.filter(user=>user.id!==targetId),
        sessions:store.sessions.filter(session=>session.userId!==targetId),
        pendingDeletions:[...pendingDeletions,targetId]});
    }
    try { finishDeletion(targetId); }
    catch (error) {
      console.error('[金融账号清理]', error.code || error.name);
      return json(res, 503, {error:'账号已停用，关联记录等待清理，请稍后重试'});
    }
    return json(res, 200, {ok: true});
  }

  async function route(req, res, pathname) {
    const action = pathname.slice(PREFIX.length + 1);
    if (action === 'presence') return reportPresence(req, res);
    if (['admin-overview', 'release-notes', 'board-access', 'competition-roster', 'competition-enrollment', 'accounts'].includes(action) || action.startsWith('accounts/')) {
      return manageAccounts(req, res, action);
    }
    if (action === 'profile' && req.method === 'POST') return updateProfile(req, res);
    if (action.startsWith('avatar/') && req.method === 'GET') return sendAvatar(req, res, action.slice(7));
    const cookies = parseCookies(req.headers.cookie);
    if (action === 'me' && req.method === 'GET') {
      const user = userFor(req);
      if (user) return json(res, 200, {user});
      if (!cookies[COOKIE]) {
        const legacy = sessionFor(cookies[LEGACY_COOKIE]);
        const account = legacy && store.users.find(item => item.id === legacy.userId);
        if (account) {
          const remaining = Math.max(1, Math.ceil((legacy.expiresAt - Date.now()) / 1000));
          setCookie(res, COOKIE, cookies[LEGACY_COOKIE], remaining);
          return json(res, 200, {user: publicUser(account)});
        }
      }
      return json(res, 401, {error: '未登录金融账号'});
    }
    ensureStore();
    const previousKeys = [sessionKey(cookies[COOKIE]), sessionKey(cookies[LEGACY_COOKIE])];
    if (req.method !== 'POST') return json(res, 405, {error: '方法不支持'});
    if (action === 'logout') {
      const sessions = store.sessions.filter(item => !previousKeys.includes(item.key));
      if (sessions.length !== store.sessions.length) save({...store, sessions});
      setCookie(res, COOKIE, '', 0);
      return json(res, 200, {ok: true});
    }
    if (action !== 'register' && action !== 'login') return json(res, 404, {error: '接口不存在'});
    const body = await readBody(req, 65536, '账号操作请求过大');
    const username = typeof body?.username === 'string' ? body.username.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    if (action === 'login') {
      const {user, status, error} = await authenticate(req, username, password.length <= 128 ? password : '');
      if (!user) return json(res, status, {error});
      const current = store.users.find(item => item.id === user.id);
      if (!current) return json(res, 401, {error: '账号或密码错误'});
      return startSession(req, res, current, previousKeys, 200);
    }
    if (!USERNAME.test(username)) return json(res, 400, {error: '账号需为 2–30 位字母、数字、下划线或中文'});
    if (password.length < 6 || password.length > 128) return json(res, 400, {error: '密码须为 6–128 位'});
    const passwordHash = await hashPasswordAsync(password);
    if (store.users.some(item => item.username === username)) return json(res, 409, {error: '该账号已被注册'});
    const user = {id: genId('fa'), username, passwordHash, createdAt: Date.now()};
    return startSession(req, res, user, previousKeys, 201);
  }
  function rankingUsers() {
    return ensureStore().users.map(({id, username, displayName, avatarVersion}) => ({
      id, name: displayName || username,
      ...(avatarVersion ? {avatarUrl: `/api/finance/prediction-wallet?view=leaderboard-avatar&version=${avatarVersion}`} : {}),
    }));
  }

  return {route, userFor, retryPendingDeletions, rankingUsers, sendRankingAvatar, canEnterCompetition, canUseBoard, accessFor,
    samplePresence, flushPresence: () => presenceHistory.flush()};
}

module.exports = {createFinanceAuth};
