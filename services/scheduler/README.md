# Extracto Scheduler

Cron-based scheduler for automated web scraping with pagination support.

## ✅ Features

- **Cron Scheduling** - Run scrapes on schedule (daily, weekly, hourly)
- **JSON Configuration** - Define scraping plans in JSON files
- **Pagination Support** - Automatically scrapes multiple pages
- **Batch Processing** - Submit pages in parallel batches with rate limiting
- **Template Variables** - Dynamic URL replacement with `{{url}}`

## Default schedules

Times are America/Lima.

| Schedule | What it collects | Starts | Pages | Default |
|---|---|---|---|---|
| `urbania-lima-12h` | Rentals of every type in Lima | 0:00, 12:00 | 300 | on |
| `adondevivir-lima-12h` | Apartment rentals in Lima | 3:00, 15:00 | 140 | on |
| `properati-lima-12h` | Rentals of every type in Lima | 5:00, 17:00 | 140 | on |
| `roomver-lima-12h` | Room rentals in Peru, nearly all in Lima | 7:00, 19:00 | 140 | on |
| `roommatesperu-lima-12h` | Room rentals in Lima and Callao: the home page | 9:00, 21:00 | 1 | on |
| `nexoinmobiliario-lima-12h` | New apartments **for sale** in Peru: the site has no rentals | 10:00, 22:00 | 1 | on |
| `falabella-celulares-12h` | Falabella (products) | 0:00, 12:00 | 157 | off |

The searches were found with a web search and never opened by extracto, so every plan is
**unproven**. Roomver and RoommatesPeru
[store nothing yet](../storage-service/README.md#sources-that-store-nothing-yet).

With one worker, a page takes at most about 33 seconds (a 30-second load limit and a 3-second
wait). The Urbania plan then ends within 2 h 45 min and a plan of 140 pages within 1 h 20 min,
each before the next one starts.

A schedule with `"enabled": false` is not registered; `--execute-now <id>` still runs it.
The scheduler does not check whether a site allows collection.

### Permission each plan needs

No [permission record](../../README.md#permission-records) ships, so the Fetch API answers `403`
to every page of these plans until you add one for its site.

| Schedule | `source` | `collect` |
|---|---|---|
| `urbania-lima-12h` | `urbania.pe` | `/buscar/alquiler-de-propiedades-en-lima` |
| `adondevivir-lima-12h` | `www.adondevivir.com` | `/` |
| `properati-lima-12h` | `www.properati.com.pe` | `/s/lima/alquiler` |
| `roomver-lima-12h` | `www.roomver.com` | `/pais/peru` |
| `roommatesperu-lima-12h` | `roommatesperu.com` | `/` |
| `nexoinmobiliario-lima-12h` | `nexoinmobiliario.pe` | `/departamentos` |

Adondevivir puts the page number inside a file name at the root of the site, which no shorter
prefix covers. To permit less than `/`, list the path of every page.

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
      "endPage": 157,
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
4. **Submit to Queue** - Sends jobs to fetch-api service
5. **Log the outcome** - Prints pages submitted and failed

## 🔄 Execution Flow

```
Scheduler → Fetch API → Spider Worker → Storage → Turso
  (Cron)      (Queue)     (Scraping)    (Extract)   (Turso)
```

## 📦 Pagination

When `pagination.enabled = true`:

1. Generates URLs for pages `startPage` to `endPage`
2. Replaces `{{url}}` placeholder in actions
3. Submits jobs in batches of `batchSize`
4. Waits `delayBetweenBatches` ms (or `delayBetweenPages` if unset) between batches
5. Logs each job ID

`pageParam` says where the site puts the page number:

- **In the query:** the parameter's name. `"page"` gives `<baseUrl>?page=2`.
- **In the path:** the path of a page, with `{{page}}` for the number. `"/rooms/{{page}}"` gives
  `/rooms/2` on the site of `baseUrl`. Page 1 is `baseUrl` itself.

Every page of a run carries the same `collection`: the search (`baseUrl`), the start time and
the number of pages. A property listing is delisted only by
[complete collections](../storage-service/README.md#when-a-link-is-delisted), so start at
page 1 and set `endPage` at or above the last page of the search.

**Example:**
- `startPage: 1, endPage: 20, batchSize: 5`
- Submits 4 batches of 5 pages = 20 total jobs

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
   Processing batch: pages 1-5
     ✅ Page 1: job-abc123
     ✅ Page 2: job-abc124
...
✅ Completed: 157 pages, 0 failed
```

## 📈 Monitoring

### Check Scheduler Logs
```
📂 Loading 7 schedule(s)...
   ✅ Urbania Lima Rentals - Every 12 Hours
   ...
   
📅 Registering cron jobs...
   ✅ Urbania Lima Rentals - Every 12 Hours - 0 0,12 * * *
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
