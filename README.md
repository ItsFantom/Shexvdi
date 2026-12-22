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

## Features
- Country flag of the stranger (offline GeoIP via `fast-geoip`), "Meet: Anyone / Georgia only / <your country> only" filter.
- "Stranger has no camera" cover when the remote video is black for 5s.
- Sounds (synthesized, `public/sounds.js`) with a mute toggle.
- Front/back camera switch (phones) and mirror toggle.
- In-browser nudity check (NSFWJS MobileNetV2, self-hosted in `public/models/nsfw`): blurs, skips and auto-reports when Porn+Hentai > 0.8 on two checks in a row. Nothing leaves the browser except the report.

`DEV_COUNTRY=GE` sets the country for local/private IPs when testing.
- Text-only mode (separate queue from video).
- Gender filter: users say "I am" in the pop-up; "Meet: Everyone / Women / Men" — both sides' filters must match.
- Camera effects: soft skin and background blur (MediaPipe selfie segmentation, self-hosted in `public/vendor/selfie`).
- Share preview (`og.png`, Open Graph/Twitter tags) and installable app (`manifest.webmanifest`, `sw.js`, `icons/`).
- Bans & reports saved in Render Key Value when `REDIS_URL` is set (`store.js`), memory fallback otherwise.
- Chat spam filter (`spam.js`): links, phone numbers, social handles / "add me on…", copy-pasted ads; 5 blocked messages in 15 min = 10 min chat mute.
- 🎲 Icebreaker questions (`icebreakers.js`) and floating emoji reactions.
- Georgian landing page `/ka` (+ `sitemap.xml`, `robots.txt`). Links can preselect mode: `/?mode=text`.

## Admin panel
`/admin` — log in with `ADMIN_KEY`. Overview (live counts, 7-day visitors/chats, countries, today's safety numbers),
Live (everyone online, kick/ban), Activity (reports, nudity flags, blocked spam with the text, bans), Bans (list, unban,
manual ban), Announcement (banner on the site). Daily stats are saved in Key Value; the activity feed is in memory.

## Database (PostgreSQL)
Set `DATABASE_URL` to any PostgreSQL connection string. Everything goes into its own `shexvdi` schema
(tables: bans, reports, events, daily_stats, daily_visitors, settings), so it can share a database with
another app. Uses at most `DB_POOL_MAX` connections (default 2); stats/activity are batched every 15s;
activity kept `EVENTS_KEEP_DAYS` (default 90), reports 7 days, visitor hashes 45 days. `DB_SSL=true|false`
forces SSL on/off (default: try SSL, then plain). Old Key Value bans are copied in on first start.
Without `DATABASE_URL` it falls back to Key Value (`REDIS_URL`), then memory.
