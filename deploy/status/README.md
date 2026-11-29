# status.bezier-cad.xyz

Whether Bezier's services answer: the website, the browser app, the shared server, both update
checks, the downloads and Crosscheck. A Cloudflare Worker checks them every five minutes and draws
the page from what it found. It runs on Cloudflare's network rather than next to the services, so
the page still answers when the server behind them does not.

| | |
| --- | --- |
| `worker.js` | The checks, the sixty days of counts it keeps (one KV key) and the page |
| `wrangler.toml` | Name, address, KV binding, the five-minute schedule |

A service counts as not answering after two failed checks in a row, so one lost packet on the way
does not paint a day red. `/status.json` gives the last check for anything that wants to read it.

## Deploy

```bash
cd deploy/status
npx wrangler login
npx wrangler kv namespace create STATUS   # once; copy the id into wrangler.toml
npx wrangler deploy
```

To add a service, add an entry to `SERVICES` at the top of `worker.js`.
