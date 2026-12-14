'use strict';
const fs = require('node:fs');
const path = require('node:path');
const dataDir = path.resolve(process.env.ASTRA_DATA_DIR || path.join(__dirname, '..', 'data'));
const marketDataDir = path.resolve(process.env.ASTRA_MARKET_DATA_DIR || path.join(dataDir, 'market'));
const empty = {
  "a-share-calendar-history.json": [],
  "aiko-factors.json": [],
  "aiko-flow-snapshot.json": [],
  "aiko-history.json": {
    "code": "600732",
    "listing": "1996-08-16",
    "source": "未配置历史快照",
    "history": []
  },
  "chinext-valuation-snapshot.json": [],
  "competition-financials.json": {
    "asOf": null,
    "companies": {}
  },
  "dividend-turnover-backtest.json": null,
  "dividend-turnover-study.json": null,
  "forecast-adaptive-data.json": null,
  "fund-holdings-2026.json": {
    "date": null,
    "funds": []
  },
  "fund-us-weight-history.json": {
    "funds": []
  },
  "nasdaq-drawdown-study.json": {
    "method": null,
    "startDate": null,
    "endDate": null,
    "average": [],
    "checkpoints": [],
    "intervals": {},
    "events": []
  },
  "nasdaq-etf-premium-history.json": [],
  "nasdaq-quota-notices.json": {
    "start": null,
    "through": null,
    "products": []
  },
  "nasdaq-rate-cycles.json": {
    "startDate": null,
    "asOf": null,
    "horizon": null,
    "groups": {}
  },
  "overseas-quota-notices.json": {
    "through": null,
    "funds": []
  },
  "presidential-cycle.json": {
    "symbol": null,
    "firstYear": null,
    "lastYear": null,
    "series": []
  },
  "state-team-dividends.json": {},
  "state-team-etf-2020-history.json": [],
  "state-team-etfs.json": {
    "annualAsOf": null,
    "interimAsOf": null,
    "funds": []
  },
  "state-team-exchange-share-backfill.json": [],
  "state-team-huijin-history.json": {
    "funds": {},
    "conversions": {},
    "periods": [],
    "rows": []
  },
  "state-team-huijin-nav-backfill.json": [],
  "us-full-rate-cycles.json": {
    "startDate": null,
    "asOf": null,
    "groups": {},
    "cycles": [],
    "pending": {}
  },
  "us-valuation-range-snapshot.json": []
};

function loadMarketData(name) {
  if (!Object.hasOwn(empty, name)) throw new Error('Unknown market dataset: ' + name);
  try {
    return JSON.parse(fs.readFileSync(path.join(marketDataDir, name), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return empty[name];
  }
}

module.exports = {dataDir, marketDataDir, loadMarketData};
