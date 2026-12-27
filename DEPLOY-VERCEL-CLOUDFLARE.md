# Medixo deploy: Vercel (backend + 3 apps) + Cloudflare (live updates + daily job)

## কেন এভাবে

Vercel serverless: একটা request আসে, function চলে, তারপর বন্ধ হয়ে যায়। তাই Vercel-এ:
- socket/WebSocket খোলা রাখা যায় না
- `setInterval` টাইমার চলে না (প্রতিদিনের reorder reminder)
- memory-তে কিছু মনে রাখা যায় না

তাই কাজ ভাগ করা হয়েছে। Cloudflare worker-এর কোড আছে `backend/realtime/` folder-এ (আলাদা ছোট প্রজেক্ট; Vercel এটা upload করে না, `.vercelignore` দেখুন)।

```
            ┌──────────── Vercel ─────────────┐
 Browser ──▶│ admin / customer / delivery app │──▶ backend (NestJS, src/main.ts) ──▶ Neon DB
    ▲       └─────────────────────────────────┘        │  কিছু বদলালে: POST /publish
    │                                                  ▼
    │  WebSocket (wss)              ┌──────── Cloudflare Worker "medixo-realtime" ────────┐
    └───────────────────────────────│ Durable Object: চ্যানেল প্রতি একটা room            │
                                    │   admin      → live map, Buying page               │
                                    │   suppliers  → /supplier page                      │
                                    │   user:<id>  → দোকানের bell                         │
                                    │ Cron 04:30 UTC (সকাল 10:30) → GET /api/cron/daily  │
                                    └────────────────────────────────────────────────────┘
```

- **সব হিসাব আর লেখা শুধু backend-এ।** Cloudflare কোনো হিসাব করে না, শুধু খবর দেয় "বদলেছে"। এরপর পেজ backend থেকে নতুন ডেটা আনে।
- **Cloudflare বন্ধ থাকলে বা সেট না করলেও কিছু ভাঙবে না।** পেজগুলো আগের মতো কয়েক সেকেন্ড পরপর নিজে চেক করে। শুধু "live" না হয়ে একটু দেরিতে আপডেট হয়।

---

## ধাপ 0: দুইটা secret বানান

Git Bash-এ দুইবার চালান:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

- প্রথমটা: `REALTIME_SECRET`
- দ্বিতীয়টা: `CRON_SECRET`

কোথাও লিখে রাখুন। দুইটা জায়গায় একই value বসবে: Vercel backend আর Cloudflare।

---

## ধাপ 1: PC-তে install ও লোকাল চেক

```bash
cd "/d/Web-Development-Projects/Medixo/Medixo-Platform/Medixo/backend"
npm install            # socket.io সরানো হয়েছে, lock file ঠিক হবে
npm run build          # dist/ তৈরি হলে ঠিক আছে

cd ../customer
npm install            # socket.io-client সরানো হয়েছে

cd ../backend/realtime
npm install            # wrangler (Cloudflare CLI)
```

---

## ধাপ 2: Backend → Vercel

1. প্রজেক্ট তৈরি:
   - Vercel → **Add New → Project** → backend-এর GitHub repo import করুন।
   - **Framework Preset:** Vercel নিজেই **NestJS** চিনে নেয় আর `src/main.ts` চালায়। `vercel.json` বা `api/` folder লাগে না, রাখবেনও না। থাকলে build-এ error আসে: "No entrypoint found in output directory".
   - Vercel-এ চললে `src/main.ts` background-এর কাজ (reorder reminder, payment label) চালায় না। ওগুলো প্রতিদিন Cloudflare cron চালায়।
2. **Environment Variables** (Settings → Environment Variables), Production আর Preview দুটোতেই:

| নাম | মান |
|---|---|
| `DATABASE_URL` | Neon-এর **pooled** URL (host-এ `-pooler` থাকে), শেষে যোগ করুন `&pgbouncer=true&connection_limit=3` |
| `NODEJS_HELPERS` | `0` (ঐচ্ছিক; থাকলে ক্ষতি নেই) |
| `REALTIME_SECRET` | ধাপ 0-এর প্রথম secret |
| `CRON_SECRET` | ধাপ 0-এর দ্বিতীয় secret |
| `REALTIME_URL` | এখন ফাঁকা রাখুন, ধাপ 3-এর পরে বসাবেন |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | টেলিগ্রাম অ্যালার্ট (নিচে দেখুন)। ফাঁকা থাকলে শুধু অ্যালার্ট বন্ধ থাকে |
| বাকি সব | আপনার `backend/.env`-এ যা আছে সব (Gmail, Cloudinary, GROQ, SUPPLIER_OTP_SECRET, ADMIN_… ইত্যাদি) |

3. **Settings → Functions → Region:** Neon DB যে region-এ আছে তার সবচেয়ে কাছেরটা বাছুন। যেমন Neon Singapore হলে `sin1`। দূরে হলে প্রতিটা query ধীর হবে।
4. **Deploy করুন।** তারপর browser-এ খুলুন `https://<আপনার-backend>.vercel.app/api/health`। দেখা উচিত `{"ok":true}`।

**Migration:** নিজে থেকেই চলে। `main`-এ মার্জ হলে Vercel-এর **production** build নতুন code লাইভ করার আগে `prisma migrate deploy` চালায় (`scripts/migrate-production.mjs`)।

- Migration ব্যর্থ হলে build-ও ব্যর্থ হয়, আগের version চালু থাকে। কারণ দেখুন Vercel → Deployments → Build Logs-এ।
- Preview build কখনো migration চালায় না।
- `DATABASE_URL` থেকেই direct (non-pooler) address বানানো হয়। আলাদা address দিতে চাইলে Vercel-এ `MIGRATE_DATABASE_URL` দিন (শুধু Production)।
- নতুন migration যেন পুরনো code-ও ভাঙে না: নতুন column nullable বা default সহ যোগ করুন, পুরনো column একই মার্জে মুছবেন না।

---

## ধাপ 3: Realtime worker → Cloudflare

1. `backend/realtime/wrangler.jsonc` খুলে ঠিক করুন:
   ```jsonc
   "BACKEND_URL": "https://<আপনার-backend>.vercel.app",
   "ALLOWED_ORIGINS": ""   // ধাপ 5-এ ভরবেন
   ```
2. Login, secret সেট, deploy:
   ```bash
   cd "/d/Web-Development-Projects/Medixo/Medixo-Platform/Medixo/backend/realtime"
   npx wrangler login                        # browser খুলবে, Cloudflare account দিয়ে allow করুন
   npx wrangler secret put REALTIME_SECRET   # প্রশ্ন করলে প্রথম secret paste করুন
   npx wrangler secret put CRON_SECRET       # দ্বিতীয় secret paste করুন
   npx wrangler deploy
   ```
   - প্রথমবার `workers.dev` subdomain চাইতে পারে, একটা নাম দিন।
   - Deploy শেষে একটা ঠিকানা দেখাবে, যেমন `https://medixo-realtime.<নাম>.workers.dev`।
3. চেক করুন: `https://medixo-realtime.<নাম>.workers.dev/health` খুললে লেখা আসবে `ok`।

---

## ধাপ 4: Backend-কে worker-এর ঠিকানা দিন

1. Vercel → backend project → Environment Variables → `REALTIME_URL` = `https://medixo-realtime.<নাম>.workers.dev` (শেষে `/` নেই)।
2. **Deployments → Redeploy।** env বদলালে redeploy লাগে।

---

## ধাপ 5: Admin, Customer, Delivery → Vercel

প্রতিটার জন্য আলাদা Vercel project:

- **Root Directory:** `admin` / `customer` / `delivery man`
- **Framework:** Next.js (নিজেই ধরবে)

| App | Environment Variables |
|---|---|
| admin | `BACKEND_URL=https://<backend>.vercel.app` |
| customer | `BACKEND_URL=…` আর `NEXT_PUBLIC_WHATSAPP_NUMBER=…` (`SOCKET_URL` থাকলে মুছে দিন, আর লাগবে না) |
| delivery man | `BACKEND_URL=…` |

Deploy হওয়ার পর তিনটা app-এর ঠিকানা worker-এ বসান। এতে অন্য কোনো সাইট আপনার worker-এ connect করতে পারবে না:

```jsonc
"ALLOWED_ORIGINS": "https://medixo-admin.vercel.app,https://medixo.vercel.app,https://medixo-delivery.vercel.app"
```

তারপর আবার deploy:

```bash
npx wrangler deploy
```

---

## টেলিগ্রাম অ্যালার্ট (নতুন অর্ডার আর অস্বাভাবিক বেশি অর্ডার)

1. Telegram-এ **@BotFather** খুলে `/newbot` পাঠান, নাম দিন। সে একটা **token** দেবে। Token কাউকে দেবেন না, GitHub-এও রাখবেন না।
2. নতুন bot-টা খুলে **Start** চাপুন, একটা মেসেজ পাঠান।
3. Browser-এ খুলুন `https://api.telegram.org/bot<TOKEN>/getUpdates`। `"chat":{"id":123456789` এর সংখ্যাটা আপনার **chat id**। গ্রুপে চাইলে bot-কে গ্রুপে নিয়ে `/start` লিখুন; গ্রুপের id মাইনাস (`-`) দিয়ে শুরু হয়।
4. Vercel → backend project → Environment Variables → `TELEGRAM_BOT_TOKEN` আর `TELEGRAM_CHAT_ID` বসান (একাধিক chat হলে কমা দিয়ে), তারপর **Redeploy**।

কখন অর্ডার "অস্বাভাবিক", সেই হিসাব আছে `src/lib/order-surge.ts`-এ। মেসেজ না এলে Vercel log-এ `[telegram]` খুঁজুন।

---

## ধাপ 6: সব ঠিক আছে কিনা চেক

| কী দেখবেন | কীভাবে |
|---|---|
| Backend চলছে | `/api/health` → `{"ok":true}` |
| Live update চলছে | Admin → Buying: শিরোনামের পাশে সবুজ **● live**। ধূসর "auto-refresh" দেখালে live বন্ধ (ধাপ 3/4 দেখুন) |
| Supplier live | সাপ্লায়ার অফার দিলে admin Buying পেজে 1–2 সেকেন্ডে দেখায় |
| Live map | Rider app খোলা থাকলে marker সাথে সাথে সরে |
| Bell | Order Delivered করলে দোকানের bell-এ সাথে সাথে আসে |
| Daily job | নিচের কমান্ড চালালে `{"ok":true,...}` আসবে। Cloudflare → Workers → medixo-realtime → Settings → Triggers-এ cron `30 4 * * *` দেখা যাবে |

Daily job হাতে চালাতে:

```bash
curl -H "Authorization: Bearer <CRON_SECRET>" https://<backend>.vercel.app/api/cron/daily
```

---

## লোকালি চালানো (আগের মতোই)

```bash
cd backend && npm run start:dev    # http://127.0.0.1:4000
```

লোকালে live দেখতে চাইলে:

1. Worker লোকালে চালান:
   ```bash
   cd backend/realtime
   cp .dev.vars.example .dev.vars   # দুইটা secret বসান
   npm run dev                      # http://127.0.0.1:8787
   ```
2. `backend/.env`-এ যোগ করুন:
   ```
   REALTIME_URL=http://127.0.0.1:8787
   REALTIME_SECRET=...
   CRON_SECRET=...
   ```

`REALTIME_URL` না দিলে সব আগের মতো timer দিয়ে চলবে। লোকাল server-এ reorder reminder আগের মতো নিজের timer-এ চলে। Vercel-এ এটা চালায় Cloudflare cron।

---

## সীমা ও খরচ (জানা দরকার)

- **Vercel Hobby (free)** শুধু ব্যক্তিগত, non-commercial কাজের জন্য। LargePharma ব্যবসা, তাই Vercel-এর নিয়ম মানতে হলে **Pro plan** লাগবে।
- **Vercel function:**
  - একটা request-এর সময়সীমা Vercel-এর plan অনুযায়ী (Settings → Functions-এ দেখা যায়)।
  - Request body সর্বোচ্চ 4.5 MB। Media upload-এ বড় ছবি একসাথে দিলে আটকে যাবে, কয়েকটা করে দিন।
- **Cloudflare Workers Free:**
  - দিনে 100,000 request।
  - Durable Objects (SQLite) free plan-এ আছে।
  - Connection খোলা কিন্তু চুপ থাকলে খরচ হয় না (Hibernation)।
  - আপনার এখনকার লোডে free-তেই যথেষ্ট।

---

## সমস্যা হলে

| লক্ষণ | কারণ / সমাধান |
|---|---|
| `/api/health` 500, log-এ "Can't reach database" | `DATABASE_URL` ভুল, বা Neon ঘুমিয়ে আছে (প্রথম request ধীর) |
| POST request-এ body খালি / validation error | `NODEJS_HELPERS=0` সেট হয়নি → সেট করে redeploy |
| "prepared statement already exists" | pooled URL-এ `pgbouncer=true` নেই |
| Buying পেজে "auto-refresh", live হয় না | `REALTIME_URL`/`REALTIME_SECRET` backend-এ নেই, বা worker-এর secret আলাদা → দুই জায়গায় একই value, তারপর backend redeploy |
| Browser console-এ WebSocket 403 | `ALLOWED_ORIGINS`-এ app-এর ঠিকানা নেই বা বানান ভুল (`https://`, শেষে `/` নেই) |
| WebSocket 401 | Ticket মেয়াদ শেষ (60 সেকেন্ড) বা secret মেলেনি। পেজ নিজে নতুন ticket নিয়ে আবার চেষ্টা করে |
| Daily job 401 | Cloudflare আর Vercel-এ `CRON_SECRET` আলাদা |
| Worker log দেখতে | `npx wrangler tail` (`backend/realtime` folder থেকে) |
