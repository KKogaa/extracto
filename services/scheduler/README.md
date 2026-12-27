# Extracto Scheduler

Cron-based scheduler for automated web scraping with pagination support.

## ✅ Features

- **Cron Scheduling** - Run scrapes on schedule (daily, weekly, hourly)
- **JSON Configuration** - Define scraping plans in JSON files
- **Pagination Support** - Automatically scrapes multiple pages
- **Several searches per plan** - One plan can cover a list of searches, such as districts
- **Batch Processing** - Submit pages in parallel batches with rate limiting
- **Template Variables** - Dynamic URL replacement with `{{url}}`

## Default schedules

**On the Pi the scheduler is on:** its deployment ships with 1 replica, so enabled plans run
there for sites that have a permission record. See
[Turning the scheduler on](../../docs/DEPLOY.md#turning-the-scheduler-on) to turn it off.
Times are America/Lima.

| Schedule | What it collects | Starts | Searches × pages | Longest run | Default |
|---|---|---|---|---|---|
| `urbania-lima-24h` | Apartment, house and room rentals, by district | 0:00 | 43 × 10 | 3 h 57 min | on |
| `adondevivir-lima-24h` | Apartment rentals, by district | 5:00 | 43 × 10 | 3 h 57 min | on |
| `properati-lima-24h` | Apartment, house and room rentals, by district | 10:00 | 43 × 10 | 3 h 57 min | on |
| `roomver-lima-24h` | Room rentals, by district | 15:00 | 27 × 10 | 2 h 29 min | on |
| `roommatesperu-lima-12h` | Room rentals in Lima and Callao: the `/buscar` page, which lists them all | 9:00, 22:00 | 1 × 1 | 1 min | on |
| `nexoinmobiliario-lima-weekly` | New building projects **for sale**, by district: the site has no rentals | 18:00 Sun | 30 × 1 | 17 min | on |
| `urbania-lima-sales` | Apartments and houses **for sale**, by district (addresses unverified) | 18:00 Mon, Thu | 43 × 5 | 1 h 58 min | off |
| `adondevivir-lima-sales` | Apartments **for sale**, by district (addresses unverified) | 18:00 Tue, Fri | 43 × 5 | 1 h 58 min | off |
| `properati-lima-sales` | Apartments and houses **for sale**, by district (addresses unverified) | 18:00 Wed, Sat | 43 × 10 | 3 h 57 min | off |
| `falabella-celulares-12h` | Falabella (products) | 0:00, 12:00 | 1 × 10 | 6 min | off |

**No plan opens more than 10 pages of a search**, and a test over every shipped plan enforces it.
A district with more listings than fit on 10 pages is only partly collected, in the site's
default order. No plan asks for the newest first: Urbania's `robots.txt` allows only its
lowest-price order, and no newest-first address was found for the other sites.

The longest run assumes one worker and 33 seconds per page (a 30-second load limit and a
3-second wait). The evening sale plans run twice a week each at 18:00 (Urbania Mon/Thu, Adondevivir
Tue/Fri, Properati Wed/Sat), and Nexo Inmobiliario's once a week, on Sunday at 18:00. Properati's
sale run can end at 21:57, so RoommatesPeru's evening run sits at 22:00. Each run ends before the
next one starts on every day of the week, also with every property plan on.

**Retries make a run longer.** A page that times out while loading is tried again after a minute,
at most twice more, so it can take the worker about 100 seconds instead of 33. Other pages are
fetched during the pause. A plan of 43 × 10 pages still ends before the next one starts while
fewer than about 60 of its pages need both retries. If every page timed out it would take about
11 hours, and the next plan's pages would wait behind it in the queue.

The scheduler also submits a page again, 10 seconds apart and at most twice more, when the Fetch
API doesn't answer, refuses the connection or answers 5xx. A page lost after that is logged with
its address and the last error. A 4xx answer is not submitted again.

The sale plans are off. Nexo Inmobiliario's, which only has projects for sale, is on. To turn a
plan on, set `"enabled": true` in its file and update `test/schedules.test.ts`, which lists the
enabled plans.

43 is every district of Lima province. Roomver and Nexo Inmobiliario have only the districts
whose page was found. The addresses come from a web search. Urbania and Properati leave out
offices, shops and land: their combined searches were each opened once, for Miraflores, on
2026-12-26. On 2026-12-25 one live page each of
the Urbania (29 of 30 cards saved), Adondevivir (29 of 30), Properati (30 of 32) and RoommatesPeru
(11 of 11) plans was run on the Pi, and on 2026-12-26 one Roomver district page (9 of 9). No page
past the first has been checked card by card (for all but Roomver, pages 2 to 10 are untested), and
the other plans are **unproven**.

A schedule with `"enabled": false` is not registered; `--execute-now <id>` still runs it.
The scheduler does not check whether a site allows collection.

### Permission each plan needs

No [permission record](../../README.md#permission-records) ships, so the Fetch API answers `403`
to every page of these plans until you add one for its site.

| Schedule | `source` | `collect`, one entry per district |
|---|---|---|
| `urbania-lima-24h` | `urbania.pe` | `/buscar/alquiler-de-casas-o-departamentos-o-habitaciones-en-<district>--lima--lima` |
| `adondevivir-lima-24h` | `www.adondevivir.com` | `/departamentos-en-alquiler-en-<district>.html`, and `/departamentos-en-alquiler-en-<district>-pagina-<N>.html` for pages 2 to 10 |
| `properati-lima-24h` | `www.properati.com.pe` | `/s/<district>/alquiler` |
| `roomver-lima-24h` | `www.roomver.com` | `/distrito/<district>` |
| `roommatesperu-lima-12h` | `roommatesperu.com` | `/buscar` |
| `nexoinmobiliario-lima-weekly` | `nexoinmobiliario.pe` | `/departamentos/<district>` |
| `urbania-lima-sales` | `urbania.pe` | `/buscar/venta-de-casas-o-departamentos-en-<district>--lima--lima` |
| `adondevivir-lima-sales` | `www.adondevivir.com` | `/departamentos-en-venta-en-<district>.html`, and `/departamentos-en-venta-en-<district>-pagina-<N>.html` for pages 2 to 5 |
| `properati-lima-sales` | `www.properati.com.pe` | `/s/<district>/venta` |

This prints the `collect` list of a plan by district, except Adondevivir's:

```bash
jq '.scrapeConfig | [.searches[] as $search | .baseUrl | sub("https://[^/]+"; "") | sub("[{]{2}search[}]{2}"; $search) | sub("[?].*"; "") | sub("/$"; "")]' \
  src/schedules/urbania-lima-24h.json
```

Adondevivir puts the page number inside a file name, which no prefix covers, so its list has
the path of every page, 430 in all:

```bash
jq '.scrapeConfig | .pagination as $p | [.searches[] as $search
  | (.baseUrl | sub("https://[^/]+"; "")), ($p.pageParam | sub("[{]{2}page[}]{2}"; range(2; $p.endPage + 1) | tostring))
  | sub("[{]{2}search[}]{2}"; $search)]' src/schedules/adondevivir-lima-24h.json
```

## 🚀 Quick Start

```bash
# Install dependencies
npm install

# Configure
cp .env.example .env
# Edit .env with your settings

# Run in development mode
npm run dev

# Execute a schedule immediately (for testing)
npm run dev -- --execute-now falabella-celulares-12h

# Build for production
npm run build
npm start
```

## 📋 Schedule Configuration

Create JSON files in `src/schedules/` directory:

```json
{
  "id": "falabella-celulares-12h",
  "name": "Falabella Celulares - Every 12 Hours",
  "enabled": false,
  "schedule": "0 */12 * * *",
  "scrapeConfig": {
    "baseUrl": "https://www.falabella.com.pe/.../Celulares",
    "pagination": {
      "enabled": true,
      "startPage": 1,
      "endPage": 10,
      "pageParam": "page"
    },
    "actions": [
      {
        "type": "navigate",
        "url": "{{url}}",
        "waitUntil": "networkidle"
      },
      {
        "type": "getText",
        "selector": "#__NEXT_DATA__",
        "saveTo": "productData"
      }
    ],
    "rateLimit": {
      "delayBetweenPages": 2000,
      "batchSize": 5
    }
  }
}
```

## 🕐 Cron Expressions

- `0 2 * * *` - Every day at 2 AM
- `0 */6 * * *` - Every 6 hours
- `0 3 * * 0` - Every Sunday at 3 AM
- `*/30 * * * *` - Every 30 minutes
- `0 0 1 * *` - First day of every month

Use https://crontab.guru to build expressions.

## 📊 How It Works

1. **Load Schedules** - Reads JSON files from `src/schedules/`
2. **Register Cron Jobs** - Creates cron tasks for enabled schedules
3. **Execute on Schedule** - Runs scraping plans at specified times
4. **Submit to Queue** - Sends each search's first page to fetch-api, carrying the rest in `nextPages`
5. **Log the outcome** - Prints searches submitted and failed

## 🔄 Execution Flow

```
Scheduler → Fetch API → Spider Worker → Storage → Turso
  (Cron)      (Queue)     (Scraping)    (Extract)   (Turso)
                                           └─ POST next page → Fetch API
```

## 🔁 Restarts

A run is named by its scheduled time, not by the moment it is submitted. When the scheduler starts,
it submits again every enabled plan whose last start time was at most **2 hours** ago, under that same
time. The [Fetch API](../fetch-api/README.md#submit-scraping-job) ignores the pages it already
accepted, so only the missing searches are queued, and a run that was already complete adds nothing.
After 2 hours the plan waits for its next start time.

This also means that a plan you turn on, or a scheduler you start on your computer, runs at once if
the plan's start time was in the last 2 hours. `--execute-now` and `--run-on-startup` don't resume
anything: they start a new run.

## 📦 Pagination

When `pagination.enabled = true`:

1. Builds requests for pages `startPage` to `endPage` (each with `{{url}}` replaced in its actions)
2. Submits only the first page per search, carrying the remaining pages as `nextPages` (omitted when empty)
3. Submits searches in batches of `batchSize`
4. Waits `delayBetweenBatches` ms (or `delayBetweenPages` if unset) between batches of searches
5. Logs each job ID

The [storage service](../storage-service/README.md#when-a-link-is-delisted) requests each next
page from `fetch-api` only while the search has not reached its end.

`pageParam` says where the site puts the page number:

- **In the query:** the parameter's name. `"page"` gives `<baseUrl>?page=2`.
- **In the path:** the path of a page, with `{{page}}` for the number. `"/rooms/{{page}}"` gives
  `/rooms/2` on the site of `baseUrl`. A query the site needs on every page goes in it too.

The first page of a run that starts at page 1 or 0 is always `baseUrl` itself.

Every page of a search carries the same `collection`: the search's URL, the scheduled start time
of the run and the number of pages. A property listing is delisted only by
[complete collections](../storage-service/README.md#when-a-link-is-delisted), so start at
page 1. A search can be complete when `endPage` is above its last page (including a one-page
district whose second page is empty, or page 1 again on Urbania). One that `endPage` cuts short
never is, so its listings are never delisted.

**Example:**
- `startPage: 1, endPage: 20, batchSize: 5`
- Submits 1 job for page 1 with pages 2–20 in `nextPages`

### Several searches in one plan

`searches` lists names to put in the place of `{{search}}` in `baseUrl` and `pageParam`:

```json
"baseUrl": "https://example.com/{{search}}/rooms",
"searches": ["north", "south"],
"pagination": { "enabled": true, "startPage": 1, "endPage": 10, "pageParam": "/{{search}}/rooms/{{page}}" }
```

Each name is a search of its own, with its own pages and collection. They are submitted in
order, in the same batches and with the same delays as one long search.

## ⚙️ Environment Variables

```env
FETCH_API_URL=http://localhost:3000
SCHEDULES_DIR=./src/schedules
TIMEZONE=America/Lima
```

## 📝 Adding New Schedules

1. Create JSON file in `src/schedules/`:
```bash
cat > src/schedules/my-schedule.json << EOF
{
  "id": "my-schedule",
  "name": "My Schedule",
  "enabled": true,
  "schedule": "0 3 * * *",
  "scrapeConfig": { ... }
}
EOF
```

2. Restart scheduler service
3. Verify it loaded in logs

## 🧪 Testing

Execute a schedule immediately:

```bash
npm run dev -- --execute-now falabella-celulares-12h
```

Expected output:
```
🚀 Executing: Falabella Celulares - Every 12 Hours
   Batch 1 of 2
     ✅ https://www.falabella.com.pe/.../Celulares: job-abc123
     ✅ https://www.falabella.com.pe/.../Celulares?page=2: job-abc124
...
✅ Completed in 8.21s
   Pages submitted: 10
   Pages failed: 0
```

## 📈 Monitoring

### Check Scheduler Logs
```
📂 Loading 7 schedule(s)...
   ✅ Urbania Lima Rentals - Every 24 Hours
   ...
   
📅 Registering cron jobs...
   ✅ Urbania Lima Rentals - Every 24 Hours - 0 0 * * *
   ...

✅ Scheduler running
```

## 🚨 Troubleshooting

### Schedule not executing
- Check `enabled: true` in JSON
- Verify cron expression
- Check timezone setting

### Jobs not submitting
- Verify Fetch API is running
- Check `FETCH_API_URL` in `.env`
- Review logs for errors

## 📦 Project Structure

```
extracto-scheduler/
├── src/
│   ├── config/
│   │   └── index.ts           # Configuration
│   ├── services/
│   │   ├── scheduler.service.ts      # Cron manager
│   │   ├── executor.service.ts       # Executes plans
│   │   ├── due-time.ts               # A plan's last start time
│   │   └── api-client.service.ts     # HTTP client
│   ├── types/
│   │   └── schedule.types.ts  # TypeScript types
│   ├── schedules/
│   │   └── *.json            # Schedule configs
│   └── index.ts              # Entry point
├── package.json
├── tsconfig.json
└── .env
```

## 🐳 Docker Deployment

Build from the service folder with its [`Dockerfile`](./Dockerfile):

```bash
docker build -t extracto-scheduler .
```

## 🔗 Integration

Works with existing Extracto services:

- **extracto-fetch-api** - Receives scrape requests
- **extracto-spider-worker** - Executes scraping
- **extracto-storage-service** - Stores & extracts products

## 📄 License

[MIT](../../LICENSE)

## 👥 Contributing

1. Add new schedule JSON
2. Test with `--execute-now`
3. Enable in production

---

**Made with ❤️ for Extracto Platform**
