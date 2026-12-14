'use strict';

const boards = [
  ['overview', '市场总览'], ['a-share', 'A 股'], ['sim-paper', '模拟盘'],
  ['sim-trading', '模拟大赛'], ['us-market', '美股'], ['macro', '贵金属、原油与汇率'],
  ['sports', '体育总览'], ['football', '足球'], ['nba', '篮球'], ['f1', 'F1 赛车'],
  ['state-team', '国家队持仓'], ['nasdaq-quota', '纳指额度'], ['funds', '基金'],
  ['research', '组合研究'], ['competition', '竞赛研究'], ['aiko', '爱旭股份'],
  ['watch', '自选'], ['predictions', 'A 股涨跌竞猜'], ['coin-leaderboard', '竞猜币榜'],
].map(([id, label]) => ({id, label}));

const boardIds = new Set(boards.map(({id}) => id));
const adminBoards = new Set(['nasdaq-quota', 'research', 'competition', 'aiko']);

function canUseBoardByDefault(user, id, canEnterCompetition) {
  if (!user || !boardIds.has(id)) return false;
  if (id === 'sim-trading') return Boolean(canEnterCompetition(user));
  if (adminBoards.has(id)) return user.isAdmin === true;
  return true;
}

const endpointBoards = new Map();
for (const [ids, suffixes] of [
  [['overview'], ['index-futures']],
  [['a-share'], ['indices', 'a-share-market', 'a-share-fear-greed', 'a-share-calendar', 'margin-balance',
    'chinext-valuation-ranges', 'chinext-pe', 'index-valuations', 'growth-dividend-ratio',
    'a-share-forecast', 'a-share-forecast/results']],
  [['us-market'], ['us-dashboard', 'us-macro', 'us-full-rate-cycles', 'us-valuation-ranges',
    'us-themes', 'presidential-cycle', 'nasdaq-drawdown-study', 'nasdaq-rate-cycles', 'nasdaq-valuation', 'vix']],
  [['macro'], ['macro-quotes', 'dollar-shanghai-history']],
  [['state-team'], ['state-team', 'state-team-etfs', 'state-team-intraday', 'state-team-flow',
    'state-team-index-costs', 'state-team-benchmark', 'state-team-futures']],
  [['nasdaq-quota'], ['nasdaq-quota', 'nasdaq-quota-history', 'nasdaq-etf-premium']],
  [['research'], ['dividend-turnover-strategy']],
  [['funds'], ['daily-nav', 'holdings-estimate', 'fund-income', 'fund-us-weight']],
  [['funds', 'research'], ['fund-comparison', 'nasdaq-history']],
  [['watch'], ['quotes', 'watch-funds', 'fund']],
  [['watch', 'sim-paper', 'sim-trading'], ['watch-search']],
  [['sim-paper', 'sim-trading'], ['sim-chart']],
  [['football'], ['football-schedule', 'football-standings', 'football-team-fixtures',
    'football-manchester-united', 'football-wagers', 'epl-rankings']],
  [['football', 'nba'], ['football-picks-client']],
  [['nba'], ['nba-client', 'nba-wagers']],
  [['f1'], ['f1', 'f1-wagers']],
  [['predictions'], ['auth/predictions']],
]) {
  for (const suffix of suffixes) endpointBoards.set(suffix, ids);
}

function boardsForEndpoint(pathname, searchParams) {
  const suffix = pathname.slice('/api/finance/'.length);
  if (suffix === 'prediction-wallet') {
    const view = searchParams.get('view');
    if (view === 'sports') return ['sports'];
    if (view === 'leaderboard' || view === 'leaderboard-avatar') return ['coin-leaderboard'];
    const sport = searchParams.get('sport') ?? 'football';
    return sport === 'football' || sport === 'nba' || sport === 'f1' ? [sport] : [];
  }
  const group = suffix.split('/')[0];
  if (['aiko', 'competition', 'nba', 'sim-paper', 'sim-trading'].includes(group)) return [group];
  return endpointBoards.get(suffix) ?? [];
}

module.exports = {boards, boardIds, canUseBoardByDefault, boardsForEndpoint};
