# Astra Markets

A self-hosted, Chinese-language market dashboard for tracking markets, comparing funds, and testing investment rules with simulated money. It runs on Node.js and plain browser JavaScript.

## Features

- A-share and US market dashboards, margin balances, index valuations, commodity and currency charts, and watchlists.
- Fund net asset value comparisons, dividend-adjusted portfolio returns, configurable rebalancing, Sharpe ratio, and drawdown duration.
- Historical strategy research, market-direction experiments, and simulated portfolios for mainland and Hong Kong equities.
- Per-account dashboard permissions, an account-management panel, and separate simulation competitions. The sports and index prediction features use virtual points.

## Run locally

Install Node.js 22 or later. No npm dependencies are needed.

```sh
npm run bootstrap
npm start
```

The bootstrap command creates the administrator and displays a generated password once. Use it to log in at [127.0.0.1:8000/finance](http://127.0.0.1:8000/finance). You can choose a different administrator name with `npm run bootstrap -- yourname`. Run bootstrap before first use on a fresh installation.

The application binds to localhost by default. Network deployments should set `HOST`, use a TLS reverse proxy, and set `COOKIE_SECURE=1`. Keep a single server process for each data directory. The Dockerfile starts Astra Markets as an unprivileged user and uses `/app/data` for runtime data.

## Market data

Live modules contact market and disclosure providers from the server. Provider access and response coverage vary. Supply history you have permission to use in `data/market/` to enable archive-dependent panels. See the [data configuration](MARKET-DATA.md) for details. Simulations use reference quotes and virtual balances.

| Setting | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Listening address |
| `PORT` | `8000` | HTTP port |
| `ASTRA_DATA_DIR` | `./data` | Local accounts, settings and runtime snapshots |
| `ASTRA_MARKET_DATA_DIR` | `data/market` | Local source data and historical snapshots |
| `COOKIE_SECURE` | unset | Set to `1` for an HTTPS deployment |
| `TRUSTED_PROXY_IPS` | unset | Comma-separated addresses of your trusted reverse proxies |

## Tests

```sh
npm test
```

The tests cover account boundaries, fund comparisons, simulated portfolio statistics, and margin-balance refreshes. The HTTP test starts an isolated instance and uses local fixtures.

## License

Project code is distributed under the [MIT License](LICENSE). The bundled JPEG codec retains [its own license](lib/vendor/jpeg-js/LICENSE). Market data providers retain their own terms.
