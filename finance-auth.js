'use strict';

(() => {
  const byId = id => document.getElementById(id);
  const loginForm = byId('financeAuthForm');
  if (loginForm) {
    initLogin(loginForm);
    return;
  }
  if (byId('financeAdmin')) {
    initAdmin();
    initReleaseNotes();
    return;
  }
  const account = byId('financeAccount');
  if (!account) {
    if (document.body.hasAttribute('data-finance-presence')) initPagePresence();
    return;
  }
  const onlineBadge = byId('financeOnline');
  const onlineCount = byId('financeOnlineCount');
  const accountLabel = byId('financeAccountLabel');
  const accountAvatar = byId('financeAccountAvatar');
  const dialog = byId('financeAuth');
  const title = byId('financeAuthTitle');
  const error = byId('financeAuthError');
  const profile = byId('financeProfileForm');
  const profileName = byId('financeProfileName');
  const profileFile = byId('financeProfileFile');
  const profileAvatar = byId('financeProfileAvatar');
  const profileRemove = byId('financeProfileRemove');
  const profileSave = byId('financeProfileSave');
  const profileStatus = byId('financeProfileStatus');
  const logout = byId('financeAuthLogout');
  const continueButton = byId('financeAuthContinue');
  const adminEntry = byId('financeAdminEntry');
  const adminFromAccount = byId('financeAdminFromAccount');
  let user = null;
  let busy = false;
  let avatarChange;
  let imageTask = 0;
  let preparingImage = false;
  let presencePending = false;

  async function accountRequest(action, fields, method = fields ? 'POST' : 'GET') {
    const options = {method, signal: AbortSignal.timeout(12000), ...(fields ? {
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(fields),
    } : {})};
    try {
      const response = await fetch('/api/finance/auth/' + action, options);
      return {ok: response.ok, status: response.status, data: await response.json()};
    } catch {
      return {ok: false, status: 0, data: {error: '网络异常，请重试'}};
    }
  }

  function initPagePresence() {
    const report = () => {
      if (!document.hidden) void accountRequest('presence', {});
    };
    document.addEventListener('visibilitychange', report);
    setInterval(report, 15_000);
    report();
  }

  function displayAvatar(container, imageUrl, name) {
    const image = container.querySelector('img');
    const initials = container.querySelector('span');
    initials.textContent = Array.from(name || 'A')[0].toLocaleUpperCase();
    if ((imageUrl || null) === image.getAttribute('src')) return;
    image.hidden = !imageUrl;
    initials.hidden = !!imageUrl;
    if (imageUrl) image.setAttribute('src', imageUrl);
    else image.removeAttribute('src');
  }

  for (const container of [accountAvatar, profileAvatar]) {
    container.querySelector('img').addEventListener('error', event => {
      event.currentTarget.hidden = true;
      container.querySelector('span').hidden = false;
    });
  }

  function previewProfile() {
    const image = avatarChange === undefined ? user?.avatarUrl : avatarChange;
    displayAvatar(profileAvatar, image, profileName.value.trim() || user?.username);
    profileRemove.hidden = !image;
  }

  function resetProfile() {
    imageTask++;
    preparingImage = false;
    avatarChange = undefined;
    profileName.value = user?.displayName || '';
    profileName.placeholder = user?.username || '';
    profileFile.value = '';
    profileSave.disabled = busy;
    profileStatus.textContent = '';
    previewProfile();
  }

  function renderAccount() {
    const label = user.displayName || user.username;
    accountLabel.textContent = label;
    account.setAttribute('aria-label', '我的账号，' + label);
    accountAvatar.hidden = false;
    displayAvatar(accountAvatar, user.avatarUrl, label);
    byId('financeAuthUsername').textContent = user.username;
    adminEntry.hidden = !user.isAdmin;
    adminFromAccount.hidden = !user.isAdmin;
    error.textContent = '';
    resetProfile();
  }

  function openAccount() {
    renderAccount();
    if (!dialog.open) dialog.showModal();
    title.focus();
  }

  function closeAccount() {
    if (busy) return;
    resetProfile();
    dialog.close();
    account.focus();
  }

  function setBusy(value) {
    busy = value;
    for (const control of profile.elements) control.disabled = value;
    profileSave.disabled = value || preparingImage;
    logout.disabled = value;
    continueButton.disabled = value;
    adminFromAccount.setAttribute('aria-disabled', String(value));
  }

  account.addEventListener('click', openAccount);
  continueButton.addEventListener('click', closeAccount);
  adminFromAccount.addEventListener('click', event => {
    if (busy) event.preventDefault();
    else closeAccount();
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    closeAccount();
  });

  async function prepareAvatar(file) {
    if (file.size > 20 * 1024 * 1024) throw new Error('请选择 20 MB 以内的图片');
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const size = Math.min(image.naturalWidth, image.naturalHeight);
      if (!size) throw new Error('图片尺寸无效');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 192;
      const context = canvas.getContext('2d', {alpha: false});
      context.fillStyle = '#fff';
      context.fillRect(0, 0, 192, 192);
      context.drawImage(image, (image.naturalWidth - size) / 2, (image.naturalHeight - size) / 2, size, size, 0, 0, 192, 192);
      return canvas.toDataURL('image/jpeg', 0.82);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  profileName.addEventListener('input', () => {
    profileStatus.textContent = '';
    previewProfile();
  });
  profileFile.addEventListener('change', async () => {
    const file = profileFile.files[0];
    if (!file) return;
    const task = ++imageTask;
    preparingImage = true;
    profileSave.disabled = true;
    error.textContent = '';
    profileStatus.textContent = '正在生成头像预览…';
    try {
      const image = await prepareAvatar(file);
      if (task !== imageTask) return;
      avatarChange = image;
      previewProfile();
      profileStatus.textContent = '头像已选好，保存后生效。';
    } catch (failure) {
      if (task !== imageTask) return;
      profileStatus.textContent = '';
      error.textContent = file.size > 20 * 1024 * 1024 ? failure.message : '无法读取图片，请换一张重试';
    } finally {
      if (task === imageTask) {
        preparingImage = false;
        profileSave.disabled = busy;
        profileFile.value = '';
      }
    }
  });
  profileRemove.addEventListener('click', () => {
    resetProfileImage();
    previewProfile();
    profileStatus.textContent = '保存后会使用默认头像。';
    error.textContent = '';
    profileFile.focus();
  });

  function resetProfileImage() {
    imageTask++;
    preparingImage = false;
    avatarChange = null;
    profileFile.value = '';
    profileSave.disabled = busy;
  }

  profile.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || preparingImage || !user) return;
    const displayName = profileName.value.trim();
    error.textContent = '';
    profileStatus.textContent = '';
    if (Array.from(displayName).length > 30) {
      error.textContent = '显示名字最多 30 个字';
      profileName.focus();
      return;
    }
    setBusy(true);
    profileSave.textContent = '正在保存…';
    const result = await accountRequest('profile', {displayName, avatar: avatarChange});
    setBusy(false);
    profileSave.textContent = '保存资料';
    if (result.ok && result.data?.user) {
      user = result.data.user;
      renderAccount();
      profileStatus.textContent = '资料已保存。';
      return;
    }
    if (result.status === 401) {
      location.reload();
      return;
    }
    error.textContent = result.data?.error || '资料保存失败，请重试';
  });

  logout.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    error.textContent = '';
    const result = await accountRequest('logout', {});
    setBusy(false);
    if (!result.ok) {
      error.textContent = result.data?.error || '退出失败，请重试';
      return;
    }
    location.reload();
  });

  async function reportPresence() {
    if (!user || document.hidden || presencePending) return;
    presencePending = true;
    try {
      const {ok, data} = await accountRequest('presence?board-access=1', {});
      const renderedAccess = document.body.dataset.boardAccess;
      if (ok && renderedAccess !== undefined && typeof data.boardAccess === 'string' && data.boardAccess !== renderedAccess) {
        location.reload();
        return;
      }
      const online = data?.online;
      onlineBadge.hidden = !ok || !Number.isSafeInteger(online) || online < 1;
      if (!onlineBadge.hidden) onlineCount.textContent = online.toLocaleString('zh-CN');
    } finally {
      presencePending = false;
    }
  }

  async function loadSession() {
    const result = await accountRequest('me');
    if (result.ok && result.data?.user) {
      user = result.data.user;
      if (!dialog.open) renderAccount();
      account.hidden = false;
      if (onlineBadge) void reportPresence();
    } else if (result.status === 401) {
      location.reload();
    }
  }
  void loadSession();
  if (onlineBadge) setInterval(reportPresence, 15_000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    void loadSession();
  });

  function initReleaseNotes() {
    const panel = byId('financeReleaseNotes');
    const status = byId('financeReleaseStatus');
    const entries = byId('financeReleaseEntries');
    const more = byId('financeReleaseMore');
    let dayGroups = null;
    let reading = false;
    let shownDays = 0;

    function groupByDay(releases) {
      const byDate = new Map();
      for (const release of releases) {
        if (!byDate.has(release.date)) byDate.set(release.date, []);
        byDate.get(release.date).push(release);
      }
      return [...byDate.entries()].map(([date, items]) => ({date, items}));
    }

    function showNext() {
      const previous = shownDays;
      for (const {date, items} of dayGroups.slice(shownDays, shownDays + 5)) {
        const dayBox = document.createElement('details');
        dayBox.className = 'finance-release-day';
        dayBox.open = shownDays === 0;

        const daySummary = document.createElement('summary');
        const time = document.createElement('time');
        time.dateTime = date;
        time.textContent = date;
        const count = document.createElement('span');
        count.className = 'finance-release-day-count';
        count.textContent = `${items.length} 个版本`;
        daySummary.append(time, ' · ', count);
        dayBox.append(daySummary);

        const dayList = document.createElement('div');
        dayList.className = 'finance-release-day-list';
        for (const {version, summary, changes} of items) {
          const item = document.createElement('details');
          item.className = 'finance-release-entry';
          const heading = document.createElement('summary');
          const revision = document.createElement('code');
          revision.textContent = version;
          heading.append(revision);
          if (summary) {
            const brief = document.createElement('span');
            brief.className = 'finance-release-summary';
            brief.textContent = summary;
            heading.append(' · ', brief);
          }
          const list = document.createElement('ul');
          for (const change of changes) {
            const line = document.createElement('li');
            line.textContent = change;
            list.append(line);
          }
          item.append(heading, list);
          dayList.append(item);
        }
        dayBox.append(dayList);
        entries.append(dayBox);
        shownDays++;
      }
      if (previous) entries.children[previous]?.querySelector('summary')?.focus();
      more.textContent = '查看更早日期';
      more.hidden = shownDays >= dayGroups.length;
    }

    async function load() {
      if (reading || dayGroups) return;
      reading = true;
      more.hidden = true;
      status.hidden = false;
      status.textContent = '正在读取版本记录…';
      const result = await accountRequest('release-notes');
      reading = false;
      if (result.status === 401) return location.replace('/finance');
      if (!result.ok || !Array.isArray(result.data?.releases)) {
        status.textContent = result.status === 403 ? '仅金融管理员可以查看版本记录。' : '暂时无法读取版本记录。';
        more.textContent = '重试';
        more.hidden = result.status === 403;
        return;
      }
      dayGroups = groupByDay(result.data.releases);
      status.textContent = '暂无发布记录。';
      status.hidden = dayGroups.length > 0;
      showNext();
    }

    panel.addEventListener('toggle', () => { if (panel.open) void load(); });
    more.addEventListener('click', () => { if (dayGroups) showNext(); else void load(); });
  }

  function initAdmin() {
    const adminRefresh = byId('financeAdminRefresh');
    const adminData = byId('financeAdminData');
    const adminOverviewStatus = byId('financeAdminOverviewStatus');
    const adminOnlineUsers = byId('financeAdminOnlineUsers');
    const renderOnlineHistory = initAdminOnlineHistory();
    const adminAccounts = byId('financeAdminAccounts');
    const adminStatus = byId('financeAdminStatus');
    const rosterForm = byId('financeAdminCompetitionForm');
    const rosterStatus = byId('financeAdminCompetitionStatus');
    const rosterMembers = byId('financeAdminCompetitionMembers');
    const enrollForm = byId('financeAdminEnrollForm');
    const enrollStatus = byId('financeAdminEnrollStatus');
    const accessForm = byId('financeAdminAccessForm');
    const accessAccount = byId('financeAdminAccessAccount');
    const accessOptions = byId('financeAdminAccessBoards');
    const accessFields = byId('financeAdminAccessFields');
    const accessSave = byId('financeAdminAccessSave');
    const accessStatus = byId('financeAdminAccessStatus');
    const accessDrafts = new Map();
    let accessData, accessOptionsKey = '', accessFieldsKey = '', savingAccess = false, accessRevision = 0;
    const adminTime = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai', hour:'2-digit', minute:'2-digit', second:'2-digit'});
    const adminDateTime = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    const coinFmt = new Intl.NumberFormat('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
    const formatCoins = cents => Number.isFinite(cents) ? coinFmt.format(cents / 100) + ' 币' : '—';
    const categoryNames = {football: '足球', nba: 'NBA', f1: 'F1', ashare: 'A 股涨跌'};
    const statusLabels = {pending: '待结算', won: '已中奖', lost: '未命中', refund: '退款/作废'};
    const loginTypeLabels = {login: '登录', register: '注册', session: '历史会话'};
    let managingAccounts = false;
    let readingAdmin = false;
    let changingRoster = false;
    let adminAccountList = '';
    let expandedAccountId = null;
    const accountActivityCache = new Map();
    const accountFilterMap = new Map();

    function renderAccountDetail(panel, targetId) {
      const entry = accountActivityCache.get(targetId);
      panel.replaceChildren();
      if (!entry || entry.loading) {
        const loading = document.createElement('p');
        loading.className = 'finance-auth-hint';
        loading.textContent = '正在读取该账号的登录记录与全部投注项目…';
        panel.append(loading);
        return;
      }
      if (entry.error) {
        const err = document.createElement('p');
        err.className = 'finance-auth-error';
        err.textContent = entry.error;
        panel.append(err);
        return;
      }

      const {account, logins, wagers} = entry.data;
      const top = document.createElement('div');
      top.className = 'finance-admin-detail-top';
      const meta = document.createElement('span');
      const createdText = account.createdAt ? `注册于 ${adminDateTime.format(account.createdAt)}` : '注册时间未知';
      const onlineText = account.online ? ` · 当前在线（${adminTime.format(account.lastSeenAt)}）` : ' · 当前离线';
      meta.textContent = createdText + onlineText;
      const refreshBtn = document.createElement('button');
      refreshBtn.type = 'button';
      refreshBtn.className = 'finance-admin-detail-refresh';
      refreshBtn.textContent = '刷新详情';
      refreshBtn.addEventListener('click', () => void loadAccountActivity(targetId, panel, true));
      top.append(meta, refreshBtn);

      const grid = document.createElement('div');
      grid.className = 'finance-admin-detail-grid';

      // 分区一：每次登录记录
      const loginPane = document.createElement('div');
      loginPane.className = 'finance-admin-detail-pane';
      const loginHead = document.createElement('div');
      loginHead.className = 'finance-admin-detail-pane-head';
      const loginTitle = document.createElement('h3');
      loginTitle.textContent = '每次登录记录';
      const loginCount = document.createElement('span');
      loginCount.className = 'finance-admin-detail-count';
      loginCount.textContent = `共 ${logins.length} 条`;
      loginHead.append(loginTitle, loginCount);
      loginPane.append(loginHead);

      if (!logins.length) {
        const empty = document.createElement('p');
        empty.className = 'finance-auth-hint';
        empty.textContent = '暂无登录记录。';
        loginPane.append(empty);
      } else {
        const list = document.createElement('ul');
        list.className = 'finance-admin-detail-list';
        for (const record of logins) {
          const li = document.createElement('li');
          li.className = 'finance-admin-detail-card';
          const row = document.createElement('div');
          row.className = 'finance-admin-detail-row';
          const tag = document.createElement('span');
          tag.className = 'finance-admin-tag';
          tag.textContent = loginTypeLabels[record.type] || '登录';
          const time = document.createElement('time');
          time.dateTime = new Date(record.at).toISOString();
          time.textContent = adminDateTime.format(record.at);
          row.append(tag, time);
          const sub = document.createElement('div');
          sub.className = 'finance-admin-detail-meta';
          sub.textContent = [record.device || '未知设备', record.ip ? `IP ${record.ip}` : ''].filter(Boolean).join(' · ');
          li.append(row, sub);
          list.append(li);
        }
        loginPane.append(list);
      }

      // 分区二：全部投注项目
      const wagerPane = document.createElement('div');
      wagerPane.className = 'finance-admin-detail-pane';
      const wagerHead = document.createElement('div');
      wagerHead.className = 'finance-admin-detail-pane-head';
      const wagerTitle = document.createElement('h3');
      wagerTitle.textContent = '全部投注项目';
      const wagerCount = document.createElement('span');
      wagerCount.className = 'finance-admin-detail-count';
      const sum = wagers.summary || {total: 0, pending: 0, settled: 0};
      wagerCount.textContent = `共 ${sum.total} 笔（待结算 ${sum.pending} · 已结算 ${sum.settled}）`;
      wagerHead.append(wagerTitle, wagerCount);
      wagerPane.append(wagerHead);

      const activeFilter = accountFilterMap.get(targetId) || 'all';
      const filterBar = document.createElement('div');
      filterBar.className = 'finance-admin-detail-filters';
      const filters = [
        ['all', `全部 (${wagers.items.length})`],
        ['football', `足球 (${wagers.items.filter(i => i.category === 'football').length})`],
        ['nba', `NBA (${wagers.items.filter(i => i.category === 'nba').length})`],
        ['f1', `F1 (${wagers.items.filter(i => i.category === 'f1').length})`],
        ['ashare', `A 股涨跌 (${wagers.items.filter(i => i.category === 'ashare').length})`],
      ];
      for (const [key, label] of filters) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'finance-admin-detail-filter';
        btn.setAttribute('aria-pressed', String(activeFilter === key));
        btn.textContent = label;
        btn.addEventListener('click', () => {
          accountFilterMap.set(targetId, key);
          renderAccountDetail(panel, targetId);
        });
        filterBar.append(btn);
      }
      wagerPane.append(filterBar);

      const visibleItems = activeFilter === 'all'
        ? wagers.items
        : wagers.items.filter(item => item.category === activeFilter);

      if (!visibleItems.length) {
        const empty = document.createElement('p');
        empty.className = 'finance-auth-hint';
        empty.textContent = activeFilter === 'all' ? '该账号暂无投注或竞猜记录。' : '该分类下暂无投注记录。';
        wagerPane.append(empty);
      } else {
        const list = document.createElement('ul');
        list.className = 'finance-admin-detail-list';
        for (const item of visibleItems) {
          const li = document.createElement('li');
          li.className = 'finance-admin-detail-card';

          const row = document.createElement('div');
          row.className = 'finance-admin-detail-row';
          const leftTags = document.createElement('div');
          leftTags.style.display = 'flex';
          leftTags.style.gap = '6px';
          leftTags.style.flexWrap = 'wrap';
          const catTag = document.createElement('span');
          catTag.className = 'finance-admin-tag';
          catTag.textContent = (categoryNames[item.category] || item.category) + (item.isParlay ? ` ${item.selections.length} 串 1` : '');
          const stTag = document.createElement('span');
          stTag.className = `finance-admin-tag is-${item.status || 'pending'}`;
          stTag.textContent = statusLabels[item.status] || item.status;
          leftTags.append(catTag, stTag);

          const when = document.createElement('time');
          if (item.placedAt) {
            when.dateTime = new Date(item.placedAt).toISOString();
            when.textContent = adminDateTime.format(item.placedAt);
          } else {
            when.textContent = item.date || '';
          }
          row.append(leftTags, when);
          li.append(row);

          const legs = document.createElement('ul');
          legs.className = 'finance-admin-wager-legs';
          for (const sel of item.selections || []) {
            const legLi = document.createElement('li');
            const parts = [sel.match, `选：${sel.choice}`];
            if (sel.result) parts.push(`结果：${sel.result}`);
            legLi.textContent = parts.join(' · ');
            legs.append(legLi);
          }
          li.append(legs);

          const money = document.createElement('div');
          money.className = 'finance-admin-detail-meta';
          if (item.category === 'ashare') {
            money.textContent = item.payoutCents === null
              ? `免费参与 · 当期奖池 ${formatCoins(item.poolCents)}`
              : `免费参与 · 获分 ${formatCoins(item.payoutCents)}（当期奖池 ${formatCoins(item.poolCents)}）`;
          } else {
            const odds = item.price ? ` · 赔率 ${(1 / item.price).toFixed(2)}x` : '';
            const payoutText = item.payoutCents === null
              ? '待结算'
              : `返还 ${formatCoins(item.payoutCents)}（净盈亏 ${item.payoutCents - item.stakeCents >= 0 ? '+' : ''}${formatCoins(item.payoutCents - item.stakeCents)}）`;
            money.textContent = `投入 ${formatCoins(item.stakeCents)}${odds} · ${payoutText}`;
          }
          li.append(money);
          list.append(li);
        }
        wagerPane.append(list);
      }

      grid.append(loginPane, wagerPane);
      panel.append(top, grid);
    }

    async function loadAccountActivity(targetId, panel, force = false) {
      const existing = accountActivityCache.get(targetId);
      if (!force && existing && existing.data && Date.now() - existing.loadedAt < 10_000) {
        renderAccountDetail(panel, targetId);
        return;
      }
      accountActivityCache.set(targetId, {loading: true});
      renderAccountDetail(panel, targetId);
      const result = await accountRequest(`accounts/${targetId}/activity`);
      if (result.status === 401) return location.replace('/finance');
      if (!result.ok) {
        accountActivityCache.set(targetId, {error: result.data?.error || '读取账号详情失败，请重试'});
      } else {
        accountActivityCache.set(targetId, {data: result.data, loadedAt: Date.now()});
      }
      if (expandedAccountId === targetId && panel.isConnected) {
        renderAccountDetail(panel, targetId);
      }
    }

    function renderAdminAccounts(accounts) {
      const serialized = JSON.stringify(accounts.map(({id, username, displayName, lastLoginIp}) => [id, username, displayName, lastLoginIp || '']));
      if (serialized === adminAccountList) return;
      adminAccountList = serialized;
      if (expandedAccountId && !accounts.some(a => a.id === expandedAccountId)) {
        expandedAccountId = null;
      }
      adminAccounts.replaceChildren(...accounts.map(target => {
        const li = document.createElement('li');
        li.className = 'finance-admin-account-item';

        const headerRow = document.createElement('div');
        headerRow.className = 'finance-admin-account-row';

        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'finance-admin-account-toggle';
        const isOpen = expandedAccountId === target.id;
        toggle.setAttribute('aria-expanded', String(isOpen));
        const caret = document.createElement('span');
        caret.className = 'finance-admin-account-caret';
        caret.setAttribute('aria-hidden', 'true');
        caret.textContent = '▸';
        const name = document.createElement('span');
        name.className = 'finance-admin-account-name';
        name.textContent = target.displayName ? `${target.username}（${target.displayName}）` : target.username;
        const ipBadge = document.createElement('span');
        ipBadge.className = target.lastLoginIp ? 'finance-admin-account-ip' : 'finance-admin-account-ip is-empty';
        ipBadge.textContent = target.lastLoginIp ? `IP ${target.lastLoginIp}` : '暂无登录 IP';
        toggle.append(caret, name, ipBadge);

        const detailPanel = document.createElement('div');
        detailPanel.className = 'finance-admin-account-detail';
        detailPanel.hidden = !isOpen;

        toggle.addEventListener('click', () => {
          const nextOpen = expandedAccountId !== target.id;
          // 收起其他已展开人员，保持页面清晰聚焦
          for (const otherBtn of adminAccounts.querySelectorAll('.finance-admin-account-toggle[aria-expanded="true"]')) {
            if (otherBtn !== toggle) otherBtn.setAttribute('aria-expanded', 'false');
          }
          for (const otherPanel of adminAccounts.querySelectorAll('.finance-admin-account-detail:not([hidden])')) {
            if (otherPanel !== detailPanel) otherPanel.hidden = true;
          }
          expandedAccountId = nextOpen ? target.id : null;
          toggle.setAttribute('aria-expanded', String(nextOpen));
          detailPanel.hidden = !nextOpen;
          if (nextOpen) void loadAccountActivity(target.id, detailPanel);
        });

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'finance-admin-account-delete';
        remove.textContent = '删除';
        remove.setAttribute('aria-label', '删除账号 ' + target.username);
        remove.addEventListener('click', async () => {
          if (managingAccounts || !window.confirm(`永久删除金融账号「${target.username}」？个人资料、头像、登录会话和竞猜记录会一并清除，无法恢复。`)) return;
          managingAccounts = true;
          remove.disabled = true;
          const deleted = await accountRequest('accounts/' + target.id, undefined, 'DELETE');
          managingAccounts = false;
          remove.disabled = false;
          if (deleted.status === 401) return location.replace('/finance');
          if (deleted.ok || deleted.status === 404) {
            if (expandedAccountId === target.id) expandedAccountId = null;
            accountActivityCache.delete(target.id);
            li.remove();
            adminAccountList = '';
            byId('financeAdminAccountsEmpty').hidden = Boolean(adminAccounts.childElementCount);
            adminStatus.textContent = '账号及关联记录已清除';
            void loadAdmin();
          } else {
            adminStatus.textContent = deleted.data?.error || '删除失败，请重试';
          }
        });

        headerRow.append(toggle, remove);
        li.append(headerRow, detailPanel);
        if (isOpen) void loadAccountActivity(target.id, detailPanel);
        return li;
      }));
      byId('financeAdminAccountsEmpty').hidden = Boolean(accounts.length);
    }

    function renderRoster(members) {
      rosterMembers.textContent = members.length ? members.join('、') : '当前没有参赛账号';
    }

    rosterForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (changingRoster) return;
      const {removeUsername, addUsername} = rosterForm.elements;
      const fields = {removeUsername: removeUsername.value.trim(), addUsername: addUsername.value.trim()};
      changingRoster = true;
      rosterStatus.textContent = '正在更新名单…';
      for (const control of rosterForm.elements) control.disabled = true;
      const result = await accountRequest('competition-roster', fields);
      changingRoster = false;
      for (const control of rosterForm.elements) control.disabled = false;
      if (result.status === 401) return location.replace('/finance');
      if (result.ok) {
        renderRoster(result.data.competitionMembers);
        rosterForm.reset();
        rosterStatus.textContent = '参赛名单已更新，历史记录已保留。';
      } else {
        rosterStatus.textContent = result.data?.error || '名单更新失败';
      }
      void loadAdmin();
    });

    enrollForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (changingRoster) return;
      const username = enrollForm.elements.username.value.trim();
      changingRoster = true;
      enrollStatus.textContent = '正在提交报名…';
      for (const control of enrollForm.elements) control.disabled = true;
      const result = await accountRequest('competition-enrollment', {username});
      changingRoster = false;
      for (const control of enrollForm.elements) control.disabled = false;
      if (result.status === 401) return location.replace('/finance');
      if (result.ok) {
        const {username, season, alreadyEnrolled} = result.data;
        enrollForm.reset();
        enrollStatus.textContent = `${username}${alreadyEnrolled ? '已在本季参赛' : '报名成功'}（${season.start} 至 ${season.end}）`;
      } else {
        enrollStatus.textContent = result.data?.error || '报名失败，请重试';
      }
    });

    function accessTarget() {
      return accessData?.accounts.find(target => target.id === accessAccount.value);
    }

    function renderAccessFields(force = false) {
      const target = accessTarget();
      const draft = accessDrafts.get(target?.id);
      const selected = draft?.before ?? target?.access ?? [];
      const key = JSON.stringify([target?.id, selected, accessData?.boards]);
      accessSave.disabled = savingAccess || !draft;
      if (!force && key === accessFieldsKey) return;
      accessFieldsKey = key;
      accessOptions.replaceChildren(...(accessData?.boards ?? []).map(({id, label}) => {
        const option = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.name = id;
        checkbox.checked = draft?.changes[id] ?? selected.includes(id);
        option.append(checkbox, label);
        return option;
      }));
    }

    function renderBoardPermissions(data) {
      accessData = data;
      const key = JSON.stringify(data.accounts.map(({id, username, displayName}) => [id, username, displayName]));
      if (key !== accessOptionsKey) {
        accessOptionsKey = key;
        const selected = accessAccount.value;
        accessAccount.replaceChildren(...data.accounts.map(({id, username, displayName}) =>
          new Option(displayName ? `${username}（${displayName}）` : username, id)));
        if (data.accounts.some(target => target.id === selected)) accessAccount.value = selected;
        for (const id of accessDrafts.keys()) {
          if (!data.accounts.some(target => target.id === id)) accessDrafts.delete(id);
        }
      }
      renderAccessFields();
    }

    accessAccount.addEventListener('change', () => {
      accessStatus.textContent = '';
      renderAccessFields();
    });

    accessOptions.addEventListener('change', event => {
      const target = accessTarget();
      if (!target || savingAccess || event.target.type !== 'checkbox') return;
      const draft = accessDrafts.get(target.id) ?? {before: target.access, changes: {}};
      const {name, checked} = event.target;
      if (checked === draft.before.includes(name)) delete draft.changes[name];
      else draft.changes[name] = checked;
      if (Object.keys(draft.changes).length) accessDrafts.set(target.id, draft);
      else accessDrafts.delete(target.id);
      accessStatus.textContent = accessDrafts.has(target.id) ? '有未保存的修改' : '';
      accessSave.disabled = !accessDrafts.has(target.id);
    });

    accessForm.addEventListener('submit', async event => {
      event.preventDefault();
      const target = accessTarget();
      const draft = accessDrafts.get(target?.id);
      if (savingAccess || !draft) return;
      accessRevision++;
      savingAccess = true;
      accessAccount.disabled = accessFields.disabled = accessSave.disabled = true;
      accessStatus.textContent = '正在保存权限…';
      const result = await accountRequest('board-access', {id: target.id, ...draft});
      savingAccess = false;
      accessAccount.disabled = accessFields.disabled = false;
      if (result.status === 401) return location.replace('/finance');
      if (Array.isArray(result.data?.access)) {
        target.access = result.data.access;
        accessDrafts.delete(target.id);
      }
      if (result.ok) renderRoster(result.data.competitionMembers);
      accessStatus.textContent = result.ok ? '权限已保存。' : result.data?.error || '权限保存失败，请重试';
      renderAccessFields(true);
    });

    function renderServerLoad(load) {
      const percent = value => Number.isFinite(value) ? value.toFixed(1) + '%' : '—';
      const gib = bytes => (bytes / 1024 ** 3).toFixed(1) + ' GiB';
      const cpu = load?.cpu;
      byId('financeAdminCpu').textContent = percent(cpu?.usagePercent);
      byId('financeAdminCpuLoad').textContent = cpu?.loadAverages?.length
        ? '1／5／15 分钟负载 ' + cpu.loadAverages.map(value => value.toFixed(2)).join('／')
        : '';

      for (const [id, value] of [['Memory', load?.memory], ['Disk', load?.disk]]) {
        byId('financeAdmin' + id).textContent = percent(value && 100 * value.used / value.total);
        byId('financeAdmin' + id + 'Size').textContent = value ? gib(value.used) + ' / ' + gib(value.total) : '';
      }

      const service = load?.service;
      const minutes = Math.floor((service?.uptimeSeconds ?? 0) / 60);
      const days = Math.floor(minutes / (24 * 60));
      const hours = Math.floor(minutes / 60) % 24;
      byId('financeAdminUptime').textContent = !service ? '—' : minutes === 0 ? '不到 1 分钟' :
        [days && days + ' 天', hours && hours + ' 小时', minutes % 60 && minutes % 60 + ' 分钟'].filter(Boolean).join(' ');
      byId('financeAdminServiceRss').textContent = service ? '进程内存 ' + Math.round(service.rssBytes / 1024 ** 2) + ' MiB' : '';
    }

    function renderAdminOverview({online, onlineHistory, accounts, totals, updatedAt, competitionMembers, boardPermissions, serverLoad}) {
      renderServerLoad(serverLoad);
      renderBoardPermissions(boardPermissions);
      renderRoster(competitionMembers);
      for (const [id, value] of Object.entries({
        financeAdminOnlineCount: online.length, financeAdminTotalAccounts: totals.accounts,
        financeAdminRegisteredToday: totals.registeredToday, financeAdminPaperTraded: totals.paperTraded,
        financeAdminCompetitionTraded: totals.competitionTraded, financeAdminPendingWagers: totals.wagers?.pending,
        financeAdminSettledWagers: totals.wagers?.settled,
      })) byId(id).textContent = Number.isSafeInteger(value) ? value.toLocaleString('zh-CN') : '—';
      adminOnlineUsers.replaceChildren(...online.map(({username, displayName, lastSeenAt, lastLoginIp}) => {
        const row = document.createElement('li');
        const info = document.createElement('span');
        info.className = 'finance-admin-online-info';
        const name = document.createElement('span');
        name.textContent = displayName ? `${username}（${displayName}）` : username;
        info.append(name);
        if (lastLoginIp) {
          const ipBadge = document.createElement('span');
          ipBadge.className = 'finance-admin-account-ip';
          ipBadge.textContent = `IP ${lastLoginIp}`;
          info.append(ipBadge);
        }
        const time = document.createElement('time');
        time.dateTime = new Date(lastSeenAt).toISOString();
        time.textContent = adminTime.format(lastSeenAt);
        row.append(info, time);
        return row;
      }));
      byId('financeAdminOnlineEmpty').hidden = Boolean(online.length);
      renderAdminAccounts(accounts);
      adminData.hidden = false;
      renderOnlineHistory(onlineHistory, updatedAt);
      adminOverviewStatus.textContent = '更新于 ' + adminTime.format(updatedAt);
    }

    async function loadAdmin() {
      if (readingAdmin || managingAccounts || changingRoster || savingAccess) return;
      const revision = accessRevision;
      readingAdmin = true;
      adminRefresh.disabled = true;
      if (adminData.hidden) adminOverviewStatus.textContent = '正在读取后台数据…';
      await accountRequest('presence', {});
      const result = await accountRequest('admin-overview');
      readingAdmin = false;
      adminRefresh.disabled = false;
      if (managingAccounts || changingRoster || savingAccess || revision !== accessRevision) return;
      if (result.status === 401) return location.replace('/finance');
      if (result.status === 403) adminData.hidden = true;
      if (!result.ok) {
        adminOverviewStatus.textContent = result.data?.error || '后台数据暂不可用';
        return;
      }
      renderAdminOverview(result.data);
    }

    function refreshVisibleAdmin() {
      if (!document.hidden) void loadAdmin();
    }

    adminRefresh.addEventListener('click', loadAdmin);
    document.addEventListener('visibilitychange', refreshVisibleAdmin);
    setInterval(refreshVisibleAdmin, 15_000);
    void loadAdmin();
  }

  function initAdminOnlineHistory() {
    const chart = byId('financeAdminPresenceChart');
    const summary = byId('financeAdminPresenceSummary');
    const buttons = [...document.querySelectorAll('[data-presence-hours]')];
    const timeOptions = {timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit'};
    const clock = new Intl.DateTimeFormat('zh-CN', timeOptions);
    const clockSec = new Intl.DateTimeFormat('zh-CN', {...timeOptions, second: '2-digit'});
    const calendar = new Intl.DateTimeFormat('zh-CN', {...timeOptions, month: 'numeric', day: 'numeric'});
    const dayOnly = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric'});
    const formatCount = new Intl.NumberFormat('zh-CN');
    let hours = 24;
    let history, end;

    function draw() {
      const start = end - hours * 3_600_000;
      const points = history?.points.filter(([time]) => time > start) ?? [];
      chart.hidden = points.length === 0;
      if (chart.hidden) {
        summary.textContent = history ? (history.points.length ? '这段时间暂无采样记录。' : '正在积累在线人数记录，首次采样后显示。') : '在线人数记录暂不可用。';
        return;
      }
      const peak = Math.max(...points.map(([, count]) => count));
      const [lastTime, lastCount] = points.at(-1);
      const recentFmt = hours > 24 ? calendar : clockSec;
      summary.textContent = `区间最高 ${formatCount.format(peak)} 人 · 最近采样 ${recentFmt.format(lastTime)}，${formatCount.format(lastCount)} 人 · 共 ${formatCount.format(points.length)} 个采样点`;

      const {width, height} = chart.getBoundingClientRect();
      if (!width || !height) return;
      const scale = devicePixelRatio || 1;
      chart.width = Math.round(width * scale);
      chart.height = Math.round(height * scale);
      const ctx = chart.getContext('2d');
      if (!ctx) return;
      ctx.scale(chart.width / width, chart.height / height);
      const colors = getComputedStyle(chart);
      const accent = colors.getPropertyValue('--presence-line').trim();
      const step = Math.max(1, Math.ceil(peak / 4));
      const topCount = Math.max(1, Math.ceil(peak / step)) * step;
      ctx.font = '12px system-ui';
      const left = Math.ceil(ctx.measureText(formatCount.format(topCount)).width) + 12;
      const right = width - 8;
      const top = 10;
      const bottom = height - 25;
      const x = time => left + (time - start) / (end - start) * (right - left);
      const y = count => bottom - count / topCount * (bottom - top);
      ctx.fillStyle = colors.getPropertyValue('--board-muted').trim();
      ctx.strokeStyle = colors.getPropertyValue('--board-line').trim();
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let count = 0; count <= topCount; count += step) {
        const yy = y(count);
        ctx.fillText(formatCount.format(count), left - 8, yy);
        ctx.beginPath();
        ctx.moveTo(left, yy);
        ctx.lineTo(right, yy);
        ctx.stroke();
      }
      const axisTicks = hours > 24 && width >= 460
        ? [[0, 'left'], [0.25, 'center'], [0.5, 'center'], [0.75, 'center'], [1, 'right']]
        : [[0, 'left'], [0.5, 'center'], [1, 'right']];
      const axisFmt = hours > 24 ? dayOnly : hours === 24 ? calendar : clock;
      for (const [fraction, align] of axisTicks) {
        const time = start + (end - start) * fraction;
        ctx.textAlign = align;
        ctx.fillText(axisFmt.format(time), x(time), height - 8);
      }

      const fineCutoff = end - (history.fineWindowMs ?? 86_400_000);
      const fineGap = Math.max(history.intervalMs ?? 15_000, 60_000) * 1.5;
      const coarseGap = Math.max(history.coarseIntervalMs ?? 300_000, 300_000) * 1.5;
      const isGap = (prevTime, currTime) => {
        const limit = prevTime <= fineCutoff ? coarseGap : fineGap;
        return currTime - prevTime > limit;
      };

      ctx.strokeStyle = ctx.fillStyle = accent;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const [index, [time, count]] of points.entries()) {
        const gapBefore = !index || isGap(points[index - 1][0], time);
        if (gapBefore) ctx.moveTo(x(time), y(count));
        else ctx.lineTo(x(time), y(count));
      }
      ctx.stroke();
      for (const [index, [time, count]] of points.entries()) {
        if (index && !isGap(points[index - 1][0], time) && time !== lastTime) continue;
        ctx.beginPath();
        ctx.arc(x(time), y(count), 2.5, 0, 2 * Math.PI);
        ctx.fill();
      }
    }

    for (const button of buttons) {
      button.addEventListener('click', () => {
        hours = Number(button.dataset.presenceHours);
        for (const option of buttons) option.setAttribute('aria-pressed', String(option === button));
        draw();
      });
    }
    new ResizeObserver(draw).observe(chart);
    new MutationObserver(draw).observe(document.documentElement, {attributeFilter: ['data-finance-theme']});
    return (nextHistory, updatedAt) => {
      history = nextHistory;
      end = updatedAt;
      draw();
    };
  }

  function initLogin(form) {
    const loginTitle = byId('financeAuthTitle');
    const loginError = byId('financeAuthError');
    const submit = byId('financeAuthSubmit');
    const hint = byId('financeAuthHint');
    const modes = form.querySelectorAll('[data-auth-mode]');
    const {username,password} = form.elements;
    let mode = 'login';
    let pending = false;

    function setPending(value) {
      pending = value;
      for (const control of form.elements) control.disabled = value;
    }

    function showMode(next) {
      mode = next;
      const registering = mode === 'register';
      for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.authMode === mode));
      loginTitle.textContent = registering ? '注册 Astra Markets 账号' : '登录 Astra Markets';
      password.autocomplete = registering ? 'new-password' : 'current-password';
      hint.hidden = !registering;
      submit.textContent = registering ? '注册并登录' : '登录';
      loginError.textContent = '';
    }

    for (const button of modes) button.addEventListener('click', () => showMode(button.dataset.authMode));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (pending) return;
      const name = username.value.trim();
      if (!name || password.value.length < 6) {
        loginError.textContent = name ? '密码至少 6 位' : '请输入账号';
        (name ? password : username).focus();
        return;
      }
      setPending(true);
      submit.textContent = '请稍候…';
      loginError.textContent = '';
      const result = await accountRequest(mode, {username: name, password: password.value});
      if (result.ok && result.data?.user) return location.reload();
      setPending(false);
      showMode(mode);
      loginError.textContent = result.data?.error || '账号验证失败，请重试';
    });

    submit.disabled = false;
    // The server already checked this session when serving the login page.
    window.addEventListener('pageshow', async event => {
      if (!event.persisted || pending) return;
      const result = await accountRequest('me');
      if (!pending && result.ok && result.data?.user) location.reload();
    });
  }
})();
