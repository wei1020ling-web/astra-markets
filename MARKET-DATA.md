# Market data configuration

Astra Markets can request live quotes, fund NAVs, exchange disclosures and other data from external providers. The data source code shows the fields expected for each feed. Historical reports, model packs and strategy results use optional JSON files in `ASTRA_MARKET_DATA_DIR`. When a feed or snapshot is absent, the relevant panel uses available live data, shows empty history, or reports that data is unavailable.

Use filenames below for historical files that you are permitted to use and store. Restart after adding files that are loaded at startup. `lib/market-data.js` lists the keys read during startup, and the modules below define the series and record formats.

| Panel | Local JSON filenames | Reader |
| --- | --- | --- |
| Fund composition and historical weights | `fund-holdings-2026.json`, `fund-us-weight-history.json` | `lib/finance.js`, `lib/fund-estimate.js` |
| Equity and index historical valuations | `chinext-valuation-snapshot.json`, `us-valuation-range-snapshot.json` | `lib/finance.js` |
| ETF holdings and fund flow archives | `state-team-etfs.json`, `state-team-huijin-history.json`, `state-team-etf-2020-history.json`, `state-team-dividends.json`, `state-team-exchange-share-backfill.json`, `state-team-huijin-nav-backfill.json` | `lib/state-team-flow.js` |
| Strategy research | `dividend-turnover-study.json`, `dividend-turnover-backtest.json`, `forecast-adaptive-data.json` | `lib/finance.js`, `lib/forecast-adaptive-frozen.js` |
| Historical events and financial reports | `a-share-calendar-history.json`, `competition-financials.json`, `nasdaq-drawdown-study.json`, `nasdaq-rate-cycles.json`, `us-full-rate-cycles.json`, `presidential-cycle.json` | `lib/finance.js`, `lib/a-share-calendar.js` |
| Nasdaq fund quotas and premiums | `nasdaq-quota-notices.json`, `overseas-quota-notices.json`, `nasdaq-etf-premium-history.json` | `lib/nasdaq-quota-year.js`, `lib/nasdaq-etf-premium.js` |
| Aiko historical quotes and flows | `aiko-history.json`, `aiko-factors.json`, `aiko-flow-snapshot.json` | `lib/aiko.js` |

Example `fund-us-weight-history.json` for an instance without weight history:

```json
{"funds":[]}
```

Provide separate access to local account files and provider data. The application's file allowlist exposes frontend assets only.
