# Shexvdi

Random 1-on-1 video chat (WebRTC + Socket.IO), Node.js.

## Run locally
```
npm install
npm start   # http://localhost:3000
```

## Environment variables
| Var | Default | Purpose |
|---|---|---|
| `TURN_URLS` | – | Comma-separated TURN URLs, e.g. `turn:a.relay.metered.ca:80,turns:a.relay.metered.ca:443?transport=tcp` |
| `TURN_USERNAME` / `TURN_CREDENTIAL` | – | TURN credentials |
| `REPORTS_TO_BAN` | 3 | Unique reporters within 24h before an IP is banned |
| `BAN_HOURS` | 24 | Ban length |
| `MAX_SOCKETS_PER_IP` | 3 | Open tabs allowed per IP |

Bans and the matching queue live in memory, so run a single instance (a restart clears bans).
