# Extracto Storage Service

Queue consumer that takes finished scraping jobs, saves their raw pages in MongoDB, then cleans
what they hold and stores only the final records in [Turso](https://turso.tech) (libSQL):
products, homes with all their links, price changes, and new building projects.

```
Redis Queue (BullMQ)
      │  completed jobs
      ▼
Storage Service (this) ──► MongoDB raw_pages, then the job leaves Redis
      │  oldest waiting page, one at a time
      ├─► extract → clean → products, product_prices
      ├─► extract → clean → homes, home_sources, home_prices
      ├─► extract → clean → projects, project_searches, project_photos
      └─► one job_outcome log line per job
```

## Features

- Moves completed jobs from the `fetch-queue` to MongoDB, on each BullMQ `completed` event and
  once a minute, so jobs that finished while the service was down are saved too
- Processes the waiting pages apart from that, so an extraction or Turso problem never keeps a
  job in Redis
- **Product extraction** — `FalabellaStrategy` (Next.js `__NEXT_DATA__`) and
  `GenericStrategy` (common e-commerce JSON, as a fallback)
- **Property extraction** — one parser per portal, under
  `src/services/real-estate-strategies/`
- **Price history** — a new row only when a price really changes
- **Safe delisting** — a link is delisted only after it is missing from three complete
  collections of a search it was found in
- **Photo copies** — a second program, [the photo copier](#photo-copies), keeps small copies of the photos
  whose owner permits it
- Graceful shutdown

## Routing: products vs real estate

The queue listener inspects the scraped `url`:

- If the domain matches a known real-estate site → real-estate extractor
- Otherwise → product extractor

`urbania.pe`, `adondevivir.com` and `properati.com.pe` are read from the cards of a search
page. `roomver.com` is read from the cards of a district page (`/distrito/…`) or from the
labels on a listing's page, and `roommatesperu.com` from the cards of its list pages (`/` and
`/buscar`) or from the labels on a listing's page.
`nexoinmobiliario.pe` lists new building projects, not single homes. It is read from the
list of projects in the page's inline script (`var search_data`) and from schema.org structured data,
as [projects](#the-projects-view-encaja-reads): a page with neither ends as `needs_review`. The list's
contact fields are never stored in Turso or logged.

**Building projects are left out of the homes.** On the other sites, a card for a building with many units (Urbania and
Adondevivir: `data-posting-type="DEVELOPMENT"`; Properati: "PROYECTO", a title "Lima, …" or a price "Desde …")
shows a starting price and ranges, not the facts of one home. It is counted in the log as
`no price, area or bedrooms` and does not fail the page.

**A Roomver listing's id is its number**, on both page types: `compare-<id>` on a card, "ID: <id>" on
the listing's page. It is never taken from the link. A card whose title says "busco" or "buscando" is
a person looking for a room, so it is left out like a building project.

## Rooms and whole homes

Each listing says what is rented: `whole_home`, `private_room`, `shared_room` (a bed or a
shared bedroom) or `unknown`. It comes from the words of the advert, then from its
category. The category is the search's. When the search covers every property type
(`propiedades`) or several (`casas-o-departamentos-o-habitaciones`), it is the link's, but only if the link states a home in the site's own form
(`…-alquiler-de-departamento-en-…`, `…-alquiler-de-casa-en-…`). `roommate_option` says the home is offered for sharing, and
`rental_evidence` says why.

- Words that offer a room, a bed or a shared home win over the category.
- `whole_home` needs a home category and no doubtful wording. Otherwise it is `unknown`.
- A listing is treated as a room when it is a private or shared room, or `unknown` and
  offered for sharing. A room never carries the bedrooms, bathrooms or area of the whole
  home (an area labelled as the room's own is kept), and is never merged with another
  record.

## Rent and sale offers

An offer is a site, an advert id and an operation (`rent`, `sale`, `vacation_rental` or `other`).
The same advert found for rent and for sale is two offers: two `homes` rows with their own price,
price history, photos and active state. Collecting, delisting or [reprocessing](#raw-pages) one never
changes the other, and a rental and a sale are never merged.

An advert whose operation is unclear is an `other` offer of its own. It never changes the rental or
the sale, and encaja's views don't show it. A card that can't be read and states no operation only
counts as a sighting of the offers its own search has already shown.

## Merging homes

The same home on several sites is one `homes` row with one `home_sources` row per link,
only when this proves it. In doubt, both are kept.

- Both are `whole_home`, and both state the same address fingerprint, area, bedrooms,
  operation and property type. Bathrooms, balcony and parking must not differ when both
  state them.
- The fingerprint needs the district, street type and name, street number and the unit
  (with the tower, if the page names one). Without a unit there is no fingerprint.
- Exactly one stored home must match, and it must have no other active link from the same
  site.
- A link leaves its home when other links are still active and it starts to contradict the
  home, or one of them is from the same site. A split is permanent: it does not rejoin by
  itself.

A home is delisted only when all its links are gone.

### Counting homes that look repeated

Most sites give no unit, so the same home often stays as one `homes` row per site. `match-homes-cli`
counts how many of those a photo would prove to be one home. `report` and `sample` only read.

On the Pi, once the release with it is there:

```bash
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/match-homes-cli.js report
sudo kubectl -n extracto exec deployment/extracto-storage-service -- \
  node dist/match-homes-cli.js sample --rule same-file --count 100 --offer rent
```

Locally, `npm run build` first and then `node dist/match-homes-cli.js report`; it reads the database of
`TURSO_DATABASE_URL`.

`report` and `sample` compare every active whole home for rent or for sale, also those encaja doesn't show. Rooms and homes
whose kind is unclear are never compared; only their photos count, as used by another home. The rule `same-file` joins two homes of different sites when all of this holds:

- They share a photo with the same file name on the same photo host. A photo that two homes of one site
  use, such as the front of a building, proves nothing.
- District, bedrooms, area, rent or price, and currency are stated by both and equal.
- Property type, bathrooms, parking, balcony and address fingerprint don't differ when both state them.
- Neither home has a second possible partner on the other's site: another home there that shares a photo and
  contradicts nothing, even if its area or price differs or is missing.
- Every home of the group agrees.

Three more rules compare how [the stored copies](#photo-copies) look, for sites that keep the same photo on different
hosts. They need no code per site. **They are only counted**: `report` and `sample` know them, `apply` and
`HOME_MATCHING_RULES` refuse them.

| Rule | Photos in common | Facts |
|---|---|---|
| `same-picture` | 2 that look the same | District, bedrooms, area, rent or price, and currency stated and equal |
| `near-miss` | 3, by file or by look | The same, except one: rent or price up to 5% apart, or the area missing on one side |
| `same-site` | 3, by file or by look, on one site | Equal, and stated the same by every home that uses those photos |

The other conditions of `same-file` hold too, except that `same-site` allows several partners. Two pictures look
the same when each of their two hashes differs by at most 6 of 64 bits. A plain picture, such as a grey "no image"
one, never counts. Nor does a picture used in several districts, such as the logo of an agency.

`report` prints counts and site names, for rent and for sale, never a link, a code or an address:

- `with the same photo file name` against `with the same file name and photo host`: how much proof is
  lost by asking for the same host.
- `contradict each other`: pairs with the same photo whose facts differ, and which facts. Many of them
  means that a photo is weaker proof than it seems, or that sites state that fact differently.
- `have equal facts but contradict another`: the same, only for pairs the rule would otherwise join.
- `several possible partners` and `used by several homes of one site`: usually units of one building.
- `repeated homes it would hide`: how many fewer homes a list would show.

After them come the numbers of the rules by look:

- `stored copies still without a hash`: the numbers below are final only when this is 0.
- `homes with equal facts on another site`: how many could be joined, and how many have at least 1, 2 and 3 hashed
  pictures on both sides. Few of them means that the photos are not copied yet.
- `pairs it would join`: only the ones `same-file` doesn't join already.
- `How close pictures look`: for each limit from 0 to 12 bits, how many pictures of homes joined by `same-file` are
  that close, and how many pairs of homes in different districts have a picture that close. The limit should
  keep the first number high and the second near 0. The known pictures are the same file on both sites, so they
  only show what copying changes. How well the rules work across photo hosts is seen in `sample`.

Turn on a rule by look only after a person checked 100 random pairs of `sample` with none wrong, and fewer than 2%
of the pairs that `same-file` does not prove contradict each other.

`sample` prints random pairs the rule would join, with the codes and links of both homes, so that a person
can open them and check. It prints to the terminal only. `--offer rent` or `--offer sale` limits it.

### Showing repeated homes as one

Joined homes keep their own rows, adverts and prices. Only `homes.shown_as` changes: it holds the
`home_id` of the home of the group that was seen first, and encaja's views then show the group once, under
that code. Undoing a join empties it again, so nothing is lost.

`HOME_MATCHING` decides what the service does, when it starts and every 6 hours:

- `off`: nothing. The default.
- `report`: logs what it would do and stores nothing.
- `apply`: joins the pairs that the rules of `HOME_MATCHING_RULES` prove, and separates a joined pair whose
  homes now contradict each other. What the deployment sets, with the rule `same-file`.

In `off` and `report` stored joins stay as they are: a home that changes is not separated until the next
`apply`, by the service or by hand.

Each pass logs one line, where `hidden` is how many fewer homes a list shows:

```json
{"event":"home_matching","mode":"report","runId":"2026-01-01T00:00:00.000Z","join":12,"separate":0,"hidden":12}
```

A joined pair stays joined when its price changes or a photo is gone, but not when a fact contradicts the
other home. A home that becomes a room, or changes between rent and sale, leaves its group at the next `apply`.

By hand, with the same `node dist/match-homes-cli.js`:

| Command | What it does |
|---|---|
| `apply --rule same-file` | One pass now, whatever `HOME_MATCHING` says. It prints the run to undo |
| `undo --run <run>` | Removes the joins of one run, `runId` in the log |
| `undo --all` | Removes every join: encaja shows every home on its own again |
| `apart <code> <code>` | Separates two homes for good: they are never shown as one again |

While `HOME_MATCHING` is `apply`, the next pass joins again what `undo` removed. Set it to `off` and deploy
first, then run `undo`. Only `apart` is permanent. It needs the codes of the two homes themselves, as
`sample` prints them, not only the code encaja shows.

## When a link is delisted

A collection is one run of a schedule: every page of one search, tagged with the search
and the time the run started. A link is marked inactive when it is missing from the three
latest **complete** collections of a search it was found in, unless another search it was
found in had a run in that time that is not complete: the link may be on a page that run did
not read. It becomes active again, with its history, as soon as it is stored again.

A collection is judged once, when its run reaches its end (or when all pages of a legacy job
without `nextPages` have arrived). For sequential runs, storage-service records each page and
asks fetch-api for the next page in `nextPages` only while the run should continue. It stops at
once when:

- a page returns an empty result or only repeats listings already seen in the run;
- a page after the first ended at page 1;
- a site answers with a 4xx status (except 404 after page 1, which counts as empty);
- two pages in a row fail with a problem and no listings (a single failed page is skipped and the
  run asks for the next page);
- the next page is refused by fetch-api (`page N was not accepted: ...`);
- the run reaches its last queued page (`pages`).

It is complete only when:

- no page failed, was unreadable, was redirected away from the search, or held a listing
  without an id or link, or a structured data block that is not valid JSON;
- no page after the first ended at page 1;
- it starts at page 1 or 0, reaches a page with no link to a next one, and also read the page
  after that one, which shows nothing new;
- every page up to that one shows some new listing, and no later page does.

**One-page districts:** when page 1 (or 0) has listings, no problem and no next link, and page 2
has no next link:

- if page 2 is empty with no problem, the collection is `complete` on any site;
- if page 2 only repeats page 1 (with no problem other than `page 2 ended at page 1`), it is
  `complete` on Urbania (`urbania.pe` and its subdomains) only, and `incomplete` on other sites
  with `page 2 is page 1 again, and the next links of this site are not confirmed`.

Anything else is `incomplete`, with the reason. A run whose pages don't all arrive stays
`open` until 24 hours after it started; an hourly sweep then closes it as `incomplete` with
`the run did not finish within 24 hours; last page recorded: N` (`none` without rows), deletes
closed runs' page rows and never delists. Neither `incomplete` nor `open` delists anything, counts
as a miss or resets the count. A page submitted without a collection still saves its listings, but
never counts.

When a collection is closed, `collections` also records `pages_expected`, `pages_failed` and
`pages_missing` (all `NULL` while open and for runs judged before migration
`005-collection-page-counts`):

- `pages_expected`: pages the run had to ask for, including the one read past the end (pages 5–10
  of a run that stopped at page 4 are not included; `pages` is only the limit).
- `pages_failed`: pages with a problem, and empty or repeated pages where new listings were due
  (a first page, or one a next link promised). A last page that is page 1 again after a page with
  no next link does not count.
- `pages_missing`: `1` when the next page was not accepted or never arrived, otherwise `0`.

```sql
SELECT started_at, state, reason, pages_expected, pages_failed, pages_missing
FROM collections WHERE search = '<baseUrl>' ORDER BY started_at DESC;
```

| `reason` | Usual cause |
|---|---|
| `page N: …` | The page failed; the text says why |
| `page N: page N ended at page 1` | The site does not serve page N at the address asked for, or sends a page past the end to page 1 |
| `page N is page 1 again, and the next links of this site are not confirmed` | One-page district whose page 2 repeated page 1 on a site other than Urbania |
| `page N was not accepted: …` | fetch-api refused the next page with a 4xx answer |
| `the run did not finish within 24 hours; last page recorded: N` | A failure event or next page never arrived within 24 hours |
| `starts at page N` | `startPage` is above 1 |
| `page N links to a next page` | The search has more pages than `endPage`, or a one-page run has a filter link with a number |
| `page N: 1 listings with no stable id` | A listing without an id, or a structured data block that is not valid JSON |
| `the run stops at page N, so the search may have more` | The search ends on the last page the run may read, or the run has one page |
| `page 1 shows no next page` | The site's next links are not recognised, or the search now fits on one page |
| `page N shows no new listings` | A block page, an empty page while the previous page linked to a next one, or the site ignores `pageParam` |
| `page N shows new listings after the last page, M` | Page M was cut short, or its next link was missed |

For a run of one page, any link of the same search with a higher whole number in its query
counts as a next page. A page number in the link's **path** is recognised only when `pageParam`
holds [the path of a page](../scheduler/README.md#-pagination). A run of one page is never
complete either way, so without pagination nothing the search found is delisted.

A page after the first that ends at the search's own address, or at its page 1, was not read.
Its listings are saved, but its record says `needs_review`, and so does the same page when it is
reprocessed. On a site that sends pages past the end to page 1, a search that fits on one page
is incomplete unless the site's next links are confirmed (Urbania).

A page that times out is tried again by the queue, and only its last failure is recorded.

A page after the first that answers `404` counts as empty, not as failed, so `endPage` can be
above the last page of the search.

**The shipped plans read at most 10 pages of a search**, so a search with 10 pages or more is
never complete. Neither is any search of a one-page plan (RoommatesPeru and Nexo Inmobiliario).
A district that fits on a single page can be complete when page 2 is empty (or, on Urbania, when
page 2 is page 1 again). Links found only by incomplete searches stay active, also after the
advert is gone; `last_seen_at` says when each was last seen.

Urbania's pager links have no page number, so they are recognised by `data-qa` (`PAGING_2`,
`PAGING_NEXT`). A page past the end redirects to the last page: it repeats its cards, so it counts as
read and shows nothing new.

The next-page check was compared by hand with one Urbania search and has never run on a real
site. If every run of a search is incomplete, its links are never delisted.

## A bad run

A run is everything a site's searches were asked for at one time. Every minute the service looks
for runs that are over: every district judged and at least 30 minutes old, or started 6 hours ago.
It keeps one row per run in `run_summaries` and logs it as a `run_summary` line: pages expected,
read, failed (also a page with a problem) and missing, listings saved (projects are not counted), and new homes (homes this
site was the first to show).

The most common reason is approximate: a district counts all its failed pages under the one reason
it was closed with.

A run is flagged when:

- half or more of its expected pages failed or are missing, with the most common reason, or
- the site has at least 3 earlier runs with a median of 10 or more new homes, and this run found
  less than a fifth of that median.

Empty and repeated pages after a district's last one don't count as failed. An empty first page, or
one that a next link promised, does.

Right after it, a `run_photos` line adds up what the run's new pages gave: `listings`,
`listingsWithPhotos`, `photosKept` and the photos `dropped` by reason, never an address. `allowed` is
true when any page allowed photos, false when none did, and null when no page was counted. The counts
are kept in `collections.photo_counts`. Reprocessed pages don't change them, and the last page is
missing when its photos could not be saved before the run was summarised. `photosKept` counts the photos
that passed the rules on the page, also those taken down, which are never stored.

A flagged run is sent once to the alert channel. It is always written to the log: one
`run_alert` line with the site, the run's start, the counts and a short reason from a fixed list.

With both `RUN_ALERT_TELEGRAM_BOT_TOKEN` and `RUN_ALERT_TELEGRAM_CHAT_ID` set, the same fields are
also sent to that Telegram chat by a private bot. With either unset, the log is the only channel.
[docs/DEPLOY.md](../../docs/DEPLOY.md#run-alerts-on-telegram) says how to create the bot and the
Secret.

An alert that can't be sent is tried again every minute, and writes its `run_alert` line each time.
The error is logged by name: `TelegramUnreachable` (no answer within 9 seconds, or no connection)
or `TelegramHttp` and the status Telegram answered with (401: wrong token; 400: usually a wrong
chat id). A message that Telegram accepted but did not answer for in time can arrive twice.

Another channel implements `AlertChannel` in `src/services/alert-channel.ts`; its errors are logged
by name only, and it must end a request that hangs.

```bash
sudo kubectl logs -n extracto deployment/extracto-storage-service | grep run_alert
```

Not noticed: a district whose first page was never recorded has no row, so it is not counted, and a
run in which nothing was submitted is unknown to this service. Runs that started more than 48 hours
ago are not summarised. Listings saved are the site's links last seen within the first 6 hours of
the run, so two runs of one site inside 6 hours count each other's.

## RoommatesPeru list pages

The plan opens one page, `/buscar`, so a permission record needs only that path. No record ships.
Its WhatsApp button needs a login and has a bot check: never log in or pass it.

- A card states the link, the monthly price, the district, the bathroom (own or shared) and, in
  its title, what is rented. A title whose words are not recognised leaves that `unknown`. A card
  has no area, address or date.
- "Incluye agua y luz" and "Incluye wifi" are saved as utilities that the rent covers. A card without
  them states nothing about utilities.
- A card without a price is still saved.
- Saving a card never erases what the listing's own page saved: it updates the price and what
  the card states, and keeps what is already known about what is rented. The exception is a card
  that says a listing of `unknown` kind is a room: the bedrooms, bathrooms and area of the whole
  home are removed.
- When the page counts more or fewer listings than were read ("11 anuncios"), the listings
  read are saved, and the job's `reason` and the collection say so.

## How maintenance and utilities are read

| Site | Maintenance | Utilities |
|---|---|---|
| Urbania, Adondevivir | The card's own field; without it, the description ("Mantenimiento: S/ 999", "incluye mantenimiento") | The description |
| RoommatesPeru | The listing's own page | The card; the listing's own page says only all, some or none |
| Properati | Not on its cards | Not on its cards |

The description is never saved or logged. It is read against a short list of accepted sentences in
`stated-costs.ts`, such as "el precio incluye agua y luz", "agua y luz incluidas", "servicios no
incluidos" or "mantenimiento S/ 250 mensual":

- A sentence counts only when all of it matches. One extra word ("agua y luz incluidas hasta S/ 100")
  makes it unknown.
- One unknown sentence anywhere gives null for every fact of that description. Only one sentence
  about one home ("departamento en Lince, 90 m2, 2 dormitorios") and the deposit are known to
  change nothing. A rent amount is unknown, as it may not be the card's price.
- Statements that contradict each other, two maintenance amounts or two homes also
  give null. So does "incluye agua" with no subject beside another sentence about the maintenance.
- Of the maintenance only water and gas are read: its "luz" is usually that of the common areas.
- `all`: the advert says every utility is covered, or names water and electricity as covered and none
  as separate. `some`: any other covered utility. `none`: the services, or both water and electricity, are
  separate and none is covered.
- Most adverts give null, on purpose: a wrong value is worse than an empty one. If an accepted form turns
  out to be read wrongly, remove the form instead of adding an exception.
- The three utilities facts always come from the same advert. A source that says nothing about them
  keeps what another source of the same home said.

## How furnished, fridge and washing machine are read

Only for homes for rent. A home for sale is furnished only when the structured data or a feature of its
card says so, and never on Properati; `fridge` and `washing_machine` stay null for sales.

| Site | Labels | Title | Description |
|---|---|---|---|
| Urbania, Adondevivir | The card's features and the amenities of the structured data | The structured data's | The card's; the structured data's when the page has no cards |
| Properati | The card's amenities | The card's | Not on its cards |

`RoommatesPeru` and `Roomver` read `furnished` only from a structured label (`labelled-facts.ts`) and
do not read `fridge` or `washing_machine`.

The title and the description are never saved or logged. `stated-equipment.ts` reads the three texts
together, sentence by sentence:

- "Amoblado", "totalmente amoblado" and "amueblado" give 1. "Sin muebles", "sin amoblar" and "no
  amoblado" give 0.
- A fridge (`refrigeradora`, `refrigerador`, `refri`, `nevera`) or washing machine (`lavadora`,
  `lavaseca`, `lava seca`, `lavasecadora`, optionally followed by `secadora` with a space, `-` or `/`)
  gives 1 when affirmed ("con", "incluye", "tiene", "equipado", "amoblado", `:`, "incluida" after, or
  opening the sentence or label), and 0 when denied directly or joined by "ni", "y" or "o" without a
  comma between. "Sin línea blanca" and "no incluye línea blanca" give 0 for both; "con línea blanca"
  alone states neither.
- A space, connection or outlet ("espacio para lavadora", "conexión para lavadora", "punto de
  lavadora"), laundry terms ("lavandería", "área de lavado", "centro de lavado"), shared appliances
  ("de uso común", "en la azotea", "el edificio cuenta con…"), and other appliances ("frigobar",
  "mini refrigeradora", "lavavajillas", "secadora") state nothing. "Amoblado" alone states neither.
- Furnished words count only when every word before them is known ("alquilo departamento en Lince de 2
  dormitorios, amoblado") and what follows is a known continuation. With any other word there, the
  mention states nothing. If it also has a "no" or a "sin", it makes the whole advert null.
- A partial, optional or unclear offer makes the advert null too: "semi amoblado", "con o sin muebles",
  "amoblado opcional", "refrigeradora opcional", "consultar".
- Words about one room or a shared space say nothing about the home: "cocina amoblada", "muebles de
  cocina", "lobby amoblado". Neither does "cocina equipada".
- Texts that contradict each other, or that offer more than one home, give null.
- The last sentence of a text that ends in "…" was cut by the site and is not read.
- Most unusual wordings give null, on purpose: a wrong value is worse than an empty one. If a form turns
  out to be read wrongly, remove it instead of adding an exception. Add the text to
  `stated-equipment.test.ts`, rewritten so that it isn't a real advert.

## Roomver needs written permission

The terms of `roomver.com` forbid copying its content without
permission. A record may be added only after its owner agrees in writing and that is recorded.

## What the card readers have not proven

On 2026-12-25 four plans were each run on one live page on the Pi:

| Plan | Saved |
|---|---|
| Urbania | 29 of 30 cards |
| Adondevivir | 29 of 30 cards |
| Properati | 30 of 32 cards |
| RoommatesPeru | 11 of 11 cards |

This proves the first page only: **pages 2 to 10 are untested**. Properati's district reading was
changed after that run and has not run on a live page. On 2026-12-26 one Roomver district page was
run on the Pi: 9 cards, 9 read and saved, price and district on 9 of 9. Pages 2 to 10 were not
checked card by card. Every other plan is **unproven**. The test
pages are invented; they follow what was seen by hand in a browser on 2026-12-25, with the text
masked.

| Site | Confirmed | On |
|---|---|---|
| Urbania | Cards, building projects, the pager, `PAGING_NEXT` gone on the last page, a page past the end redirects to the last one | one search page, all 30 cards checked matched; one 3-page search for the end |
| Adondevivir | Cards, building projects, links to the next page | one search page |
| Properati | Id, link, title, price, location, bedrooms, bathrooms, area and amenities | one page, 32 cards |
| Roomver | Cards: id, link, price, address | one page, 9 cards |
| Roomver | The number of the card is the "ID" of the listing's page | one listing |

Still unproven:

- **Furnished, fridge and washing machine:** the words were tried on invented texts only, never on real
  adverts. A description that a site cuts without "…" can't be told from a whole one, so its last words
  are read as they are.
- **Photos, all sites:** the photo hosts and the places read on a card come from one [survey](#raw-pages)
  of stored pages of urbania.pe, adondevivir.com, properati.com.pe, roommatesperu.com and roomver.com.
  Nothing was tried on a real page afterwards: which of the three properati.com.pe hosts serves the
  gallery, and how urbania.pe and adondevivir.com lazy-load their second carousel, are not known.
  A wrong place shows as `listingsWithPhotos: 0` with nothing dropped.
- **Photos, nexoinmobiliario.pe:** only the projects of the inline list have photos. Their fields were checked on
  372 projects of stored pages: `image` is one relative path and the galleries are paths separated by commas. An
  image in the schema.org data is not read.
- **Nexoinmobiliario, projects:** a district page seems to show at most 24 projects (12 of 30
  districts showed exactly 24 on 2026-12-27) and the next pages are not read. A project past that
  limit is not collected: it never reaches the view, or leaves it 15 days after it was last read.
- **Photos, how many:** a search card can hold only one or a few of a listing's photos. The listing's own
  page is not opened for them.
- **Roomver, the price of a card:** read in the order seen on one district page, "S/999/Mes".
- **Roomver, a listing's own page:** its reader needs the country label, and on the one page seen
  only "ID" and "Tipo" were found as "label: value" text. Without the country it stores nothing. No
  plan opens these pages.
- **Roomver, what is rented:** all 9 cards said "En departamento", which is where the room is. Only
  the title decides; without words for a room it stays `unknown`.
- **Roomver, people looking for a room:** none of the 9 cards was one, so the words "busco" and
  "buscando" are a precaution.
- **Properati:** a location is read only with exactly four parts, "<district>, <zone>, <province>,
  <department>" or "<area>, <district>, <province>, <department>". The district is the second part,
  or else the first, when it is a known district of Lima, Callao, Cañete, Huaral or Huarochirí.
  Otherwise, or when the province is unknown, there is none.

## Where to see failures

Failures are not stored in Turso. There are three places.

**The log.** Each job ends in one `job_outcome` JSON line with its `state` (`completed`,
`failed` or `needs_review`), `reason`, `statusCode`, `saved` and `rejections`.
`needs_review` is a page that should have listings and yielded none, or a later page that ended at
page 1. The log lasts as long as
the pod's logs.

```bash
sudo kubectl logs -n extracto deployment/extracto-storage-service | grep job_outcome
```

Each search page of a rental site also writes a `listing_photos` line: `allowed`, how many listings had
photos, how many photos were kept, and those `dropped` by reason. `the page gave no photos` means that
the photos already stored were left as they were. When photos can't be saved, the homes of the page are
already stored, and the page stays `waiting` and is tried again.

**MongoDB.** Each fetched page has a record with its `state`: `waiting`, or the outcome with its
`reason` and the version of the parser that read it. It lasts until the page expires. On the Pi,
this counts them and shows no page:

```bash
sudo kubectl -n extracto exec mongodb-0 -- sh -c 'mongosh --quiet \
  -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" extracto \
  --authenticationDatabase admin \
  --eval "db.raw_pages.aggregate([{\$group: {_id: \"\$state\", pages: {\$sum: 1}}}]).toArray()"'
```

**Redis.** Jobs that failed in the worker stay in the queue's failed set, the newest 1,000.

```bash
redis-cli ZREVRANGE bull:fetch-queue:failed 0 9      # newest failed job ids
redis-cli HGET bull:fetch-queue:<id> failedReason
```

### What waits where

| Problem | What happens |
|---|---|
| MongoDB can't be reached or is full | Jobs stay in Redis and are tried again every minute. The worker pauses when 20 are waiting |
| MongoDB can't be reached when the service starts | The service stops, and Kubernetes starts it again until it can |
| Turso can't be written | Pages stay `waiting` in MongoDB and are tried again every minute. Collecting goes on |
| One page can't be stored in Turso | It stays `waiting`, is tried again every minute, and the next ones are processed |
| A page can't be read or has no listings | Its record says `failed` or `needs_review` and why, and the next page is processed |

A completed job leaves Redis as soon as its page is in MongoDB's journal. A page leaves
`waiting` only after its clean records are in Turso, or when its record says why it has none. If
the service stops in between, the page is processed again and nothing is repeated. A page that
waits 14 days expires like any other.

## Configuration

Copy `.env.example` to `.env` and set:

| Variable | Default | Meaning |
|---|---|---|
| `TURSO_DATABASE_URL` | none, required | `libsql://…` for Turso, or `file:local.db` for a local database |
| `TURSO_AUTH_TOKEN` | empty | Required for a remote database |
| `REDIS_HOST`, `REDIS_PORT` | `localhost`, `6379` | The queue |
| `PERMISSION_RECORDS_PATH` | empty | The [permission records](../../README.md#permission-records) file. Without it no search is permitted in Turso; pages are stored anyway |
| `MONGODB_URL` | none, required | `mongodb://host:port` of the raw page store, without user or password |
| `MONGODB_USER`, `MONGODB_PASSWORD` | none, required | The raw page store's login, a user of its `admin` database |
| `RAW_PAGES_RETENTION_DAYS` | `14` | Days after it was stored that a raw page is deleted, processed or not |
| `RAW_PAGES_MAX_GB` | `10` | Compressed size of all raw pages (1 GB = 1,000,000,000 bytes) above which the oldest processed ones are deleted |
| `RUN_ALERT_FAILED_SHARE` | `0.5` | Share of a run's expected pages that failed or are missing from which the [run is flagged](#a-bad-run) |
| `RUN_ALERT_NEW_HOMES_SHARE` | `0.2` | A run with fewer new homes than this share of the site's median is flagged |
| `RUN_ALERT_DEADLINE_HOURS` | `6` | Hours after its start when a run is summarised, finished or not |
| `HOME_MATCHING` | `off` | `off`, `report` or `apply`: whether [homes repeated across sites](#showing-repeated-homes-as-one) are looked for and shown as one. Anything else counts as `off`, with a warning |
| `HOME_MATCHING_RULES` | `same-file` | The rules that may join homes, separated by commas. Unknown names are ignored, with a warning |
| `PHOTO_COPIES_R2_ENDPOINT` | empty | `https://` address of the R2 account. [The photo copier](#photo-copies) is off without all four |
| `PHOTO_COPIES_R2_BUCKET` | empty | The private bucket |
| `PHOTO_COPIES_R2_ACCESS_KEY_ID`, `PHOTO_COPIES_R2_SECRET_ACCESS_KEY` | empty | A token that reads and writes objects of that bucket only |
| `PHOTO_COPIES_CHECKED_UNTIL` | empty | UTC time (`YYYY-MM-DDTHH:MM:SSZ`). A site whose batch passed before this time copies the rest; empty or invalid holds every site after its batch |

The service doesn't start without the `MONGODB_*` variables, and names the one that is missing. It
also refuses a retention or a limit that is not a positive number. On the Pi the login comes from
`mongodb-secret`. Pages that wait to be processed are never deleted for their size: when only
those are left above the limit, the store is full and jobs stay in Redis.

## Migrations

The service never changes the tables. At startup it checks that the database has every
migration, and otherwise stops and asks you to run them.

```bash
npm run migrate                 # local database (file: URL)
npm run migrate -- --remote     # required for a remote database
```

It prints the database's host and the versions applied. Running it again changes nothing.

## Connecting the real database

This is a step for a human ([#54](https://github.com/KKogaa/extracto/issues/54)). Keep the
address and token out of the repo, issues and logs.

1. **Create the tables.** In this folder, after `npm ci`: `npm run migrate -- --remote`. Run
   it again whenever a release adds a migration, **before** deploying it.
2. **Create the secret** `turso-secret` on the Pi, with
   [step 5 of the deployment guide](../../docs/DEPLOY.md#5-create-turso-secret).
3. **Renew the token before it expires** (about 2027-03-25), as in
   [Renewing the tokens](../../docs/DEPLOY.md#renewing-the-tokens). If it expires, nothing is
   written and pages wait in MongoDB, for 14 days at most.

## Development

```bash
npm install
npm run dev      # tsx watch (hot reload)
npm test         # in-memory database
```

## Production

```bash
npm run build
npm start
node dist/photo-copier.js   # the photo copier
```

## Docker

```bash
docker build -t extracto-storage-service .

docker run -d \
  -e REDIS_HOST=redis \
  -e TURSO_DATABASE_URL -e TURSO_AUTH_TOKEN \
  -e MONGODB_URL -e MONGODB_USER -e MONGODB_PASSWORD \
  --name extracto-storage \
  extracto-storage-service
```

## Turso tables

The schema is in `src/turso/migrations/`. Each product, and each offer of a site, has
exactly one row, so collecting it again updates that row.

| Table | One row per | Holds |
|---|---|---|
| `products` | `(domain, product_id)` | name, brand, link, current price, other details as JSON, first and last seen |
| `product_prices` | price change of a product | amount and currency, the newest 100 |
| `homes` | home | operation, type, price, maintenance, area (total and nullable built), age and new/resale (nullable, not populated yet), rooms, district, address (when published on search pages and free of contacts), address fingerprint, features, rental and room facts, active or delisted, first and last seen; `shown_as`, the home that stands for its [group](#showing-repeated-homes-as-one), and `code`, that home or itself |
| `home_joins` | pair of homes shown as one | the rule and number of photos that prove it, the run that joined them, and when |
| `homes_kept_apart` | pair of homes never to be joined | when it was decided |
| `home_sources` | offer: `(domain, listing_id)` | the home it belongs to, `advert_id`, link, price, active or delisted, first and last seen |
| `home_source_searches` | link and search | that the search has shown the link |
| `listing_photos` | photo of a listing | its position, address and a key that is the same for every size of the photo; at most 50 per listing |
| `photo_takedowns` | photo taken down, or whole listing | the key that must not come back (empty for every photo), and when |
| `project_photos` | photo of a project | the same as `listing_photos`, for `projects` |
| `project_photo_takedowns` | photo taken down, or whole project | the same as `photo_takedowns`, for `projects` |
| `collections` | search and run | pages expected, `open`, `complete` or `incomplete`, and why; [photo counts](#a-bad-run) of each page |
| `run_summaries` | site and run | page, listing and new home counts, why it was [flagged](#a-bad-run), when the alert was sent |
| `collection_pages` | page of a run not judged yet | listing ids, problem, whether there is a next page; deleted once judged |
| `projects` | new building project: `(domain, project_id)` | link, "from" price and currency, smallest and largest area and number of bedrooms, district, stage, first and last seen; the newest reading replaces the earlier one |
| `project_searches` | project and search | that the search has shown the project |
| `home_prices` | price change of a home | amount, currency and dollar amount of the lead link |
| `search_permissions` | search and permitted dates | first and last permitted day, UTC; kept from the [permission records](#permitted-dates) |
| `photo_permissions` | search and dates its photos are permitted | first and last permitted day, UTC; kept from the same records |
| `photo_copy_permissions` | search and dates its photos may be copied | first and last permitted day, UTC; kept from the same records |
| `photo_copies` | [copy of a photo](#photo-copies) | `copy_id`, site, key of the photo, `uploading`, `copied` or `deleting`, size of the four files, two hashes of how it looks and `made`, `plain` or `unreadable` |
| `photo_copy_failures` | photo that was refused | how often, the last reason, when it is tried again |
| `photo_copy_sites` | copying state of a site | daily download count, `running`, `waiting` or `stopped`, next try time, when its batch ended and `passed` or `failed` |
| `encaja_cache_state` | single row (`id = 1`) | whether `encaja_*_cache` must fall back to the live views (`dirty`) and whether storage-service is updating them (`writing`) |
| `encaja_homes_cache`, `encaja_rooms_cache`, `encaja_sales_cache` | shown home, room or sale | precomputed columns of the three views plus `permitted_from`/`permitted_until`, refreshed inside the same write transactions by storage-service (migration `015-fast-home-views`) |
| `schema_migrations` | migration | version, name, when it was applied |

`listing_id` is the advert's id. If another offer of the advert already has that row, it is
`<operation>:<advert id>`, such as `sale:123`. `advert_id` is always the advert's own id, and the
operation is the home's.

The lead link is the active one seen first. Price changes on another link are not kept,
only its current price.

**Not stored in Turso:** raw pages, job outcomes, failures and rejected records; listing titles,
descriptions and contacts. Of a photo only its address and the name of its copy are stored, never the picture. Readable addresses are kept in `homes.address` and
shown in `encaja_homes_v1`, never in logs or alerts, and dropped when they contain a link, email or
phone number (six digits or more with no letter or comma between them).

## Raw pages

The page's HTML and raw extracted data are kept in MongoDB (`extracto.raw_pages`), compressed, for
14 days, processed or not. They can hold phones and photos, so they never leave the Pi, and never
reach Turso or a log. Only the photo addresses that an owner [permits](#the-photos-encaja-reads) are
read from them into Turso. Screenshots, headers and action results are not saved. A page above 15 MiB
compressed is recorded as `failed` without its content.

After a parser fix, mark stored pages of one site for reprocessing in MongoDB. The running service
processes them as corrections without making any request to the site:

```bash
npm run reprocess -- <site> [--all] [--dry-run]
# in the container:
node dist/reprocess-cli.js <site> [--all] [--dry-run]
```

- Without `--all`, only processed pages with an older `parserVersion` (and stored content) are
  marked. With `--all`, current-version and unversioned processed pages are included too.
- `--dry-run` prints counts by state and parser version and changes nothing.
- The CLI only updates MongoDB (`state: 'reprocess'`); the running service performs all Turso
  writes, processing new `waiting` pages before `reprocess` pages, oldest first.
- A correction applies only when a listing's `last_seen_at` equals the page's `fetchedAt` (facts
  and newest price updated in place, with no extra price row). Listings with a newer sighting are
  untouched, missed listings are added with the page's date as first and last seen, and
  `active`, `delisted_at`, `last_seen_at`, `home_id`, `address_key` and `collections` are never
  changed.
- It corrects only the offer of the operation the page states now. If the fix changes the operation,
  that is another offer: it is added, and the earlier one stays until it is delisted.
- Photos follow the same rule, and only where they are permitted both on the day the page was fetched
  and today.
- Reprocessing a project page also saves projects that were never stored and links them to the page's
  search, and saves their photos. A page older than the stored reading changes nothing else.
- Pages marked `reprocess` stay marked while Turso is down and are not evicted by the size check.

To inspect where photo addresses live on stored raw pages without changing any data or requesting a
site:

```bash
node dist/photo-survey-cli.js <domain> [--pages N]
```

- Reads up to `N` stored raw pages (default 20, newest first) for one real-estate site.
- Prints pages and cards read, image counts per place (with minimum, median and maximum per card,
  or per page for `JSON-LD image` and `script data`), image host names with counts, and size
  patterns with digits replaced (`/NxN/`, `-NxN.ext`, `?w=N`).
- Writes nothing and sends no request to a site.
- Never prints a path, full address, alt text, listing id or page text. Any class or attribute value
  with `@`, 6 or more digits, or URL/path characters is printed as `(hidden)`.

## Permitted dates

When the service starts, and every minute after, it reads the
[permission records](../../README.md#permission-records) and makes `search_permissions` hold the first
and last permitted day of each search in `collections`, and `photo_permissions` the same for its photos.
Nothing else of a record reaches Turso or the
log.

- A record covers a search by the same host and path rule that decides what may be collected. Its last
  day is `endDate`, or the day before `withdrawnDate` when that is earlier.
- Each record that covers a search counts on its own: withdrawing one leaves the others.
- A record's `photos` or `photoCopies` changes none of these dates. Photos of a search are allowed
  only on the days of a record that covers it and has `"photos": true`; stored copies are allowed
  only on the days of a record that covers it and has both `"photos": true` and
  `"photoCopies": true` (off by default). With a missing or invalid file neither is allowed. The dates
  of the copies are in `photo_copy_permissions`, and [the photo copier](#photo-copies) also reads the file
  itself before each photo.
- When the searches that allow photos today change, and once at each start, the photo addresses that no
  search allows any more are deleted. A deletion that fails is tried again at the next check.
- If the owner agreed to photos later than the record's `startDate`, add a second record with its own
  `startDate`. Adding `photos` to the old one would allow photos from pages fetched before they agreed.
- When the file is missing, unreadable or invalid, the three tables are emptied, so encaja's views have no
  rows. The log says why once, not every minute. Pages are still stored, and stored photo addresses are
  not deleted, so repairing the file brings the photos back.
- The three tables are replaced in one transaction, and only when a date changed.
- When Turso can't be reached, the tables stay as they were and the next check tries again.

## The view encaja reads

encaja reads its homes from the view `encaja_homes_v1`, their photos from
[`encaja_home_photos_v1`](#the-photos-encaja-reads), their adverts from
[`encaja_home_adverts_v1`](#the-adverts-and-codes-encaja-reads), and nothing else, so the tables above can change. Its columns are never renamed or removed and never change meaning. A breaking change is a
new view, and the old one stays until encaja has moved.

| Column | Meaning |
|---|---|
| `code` | `home_id`, stable for the life of the home. Of [homes shown as one](#showing-repeated-homes-as-one), that of the home seen first |
| `url` | Link of the source that saw it first, or null |
| `rent_amount`, `rent_currency` | Monthly rent |
| `maintenance_included` | 1 when the rent includes it |
| `maintenance_amount`, `maintenance_currency` | Monthly maintenance |
| `bills_included` | Utilities (water, electricity, gas, internet): `all` or `some` are covered, `none` when they are paid separately, null when the advert doesn't say |
| `bills_covered` | The covered ones in alphabetical order, separated by commas without spaces, such as `electricity,water`; null when not stated |
| `bills_covered_by` | The payment that covers them: `rent` or `maintenance`; null when not stated |
| `area_m2`, `bedrooms`, `district` | District as the site writes it |
| `balcony`, `parking`, `pets_allowed`, `furnished` | 1, 0 or null (not stated) |
| `last_seen_at` | UTC time, ISO 8601 |
| `address` | Readable address as the site wrote it, or null |
| `fridge`, `washing_machine` | 1, 0 or null (not stated); added in migration `010-home-equipment` after `address` |

A home is in the view only when all of this is true at the moment it is read:

- It is active, a `whole_home` and for monthly rent. Rooms, and offices, shops and anything else of
  `unknown` rental unit, are left out.
- Each of its active links was found by a search that `search_permissions` permits today (UTC). One
  link without permission hides the home. The last day counts.
- It was seen in the last **7 days**. Most runs of the shipped plans are never complete, so delisting
  alone would keep homes that are gone. A home still for rent also leaves when no run sees it for 7
  days. To use another number, add a migration that creates the view again.
- It states at least one fact: rent, maintenance, area, bedrooms, district or a feature (`balcony`,
  `parking`, `pets_allowed`, `furnished`). Utilities, `address`, `fridge` and `washing_machine` alone
  don't count.

Homes shown as one have one row, with every fact from the same home of the group: of those that are in the
view on their own, the one that states most of area, bedrooms, address and price, then the one seen first. A
group is in the view while one of its homes is. `encaja_sales_v1` does the same.

The 7 days count for the home, not for each link: `url` and the rent can come from the first site while
only another site still shows the home.

To see how often adverts say if a home is furnished, or has a fridge or washing machine, a person with
access to the database runs:

```sql
SELECT count(*) AS homes,
  count(*) FILTER (WHERE furnished = 1) AS furnished_yes,
  count(*) FILTER (WHERE furnished = 0) AS furnished_no,
  count(*) FILTER (WHERE furnished IS NULL) AS furnished_not_stated,
  count(*) FILTER (WHERE fridge = 1) AS fridge_yes,
  count(*) FILTER (WHERE fridge = 0) AS fridge_no,
  count(*) FILTER (WHERE fridge IS NULL) AS fridge_not_stated,
  count(*) FILTER (WHERE washing_machine = 1) AS washing_machine_yes,
  count(*) FILTER (WHERE washing_machine = 0) AS washing_machine_no,
  count(*) FILTER (WHERE washing_machine IS NULL) AS washing_machine_not_stated
FROM encaja_homes_v1;
```

A null in the utilities columns never means that they are paid separately. [How they are
read](#how-maintenance-and-utilities-are-read) says which sites state them.

`url` is null when the link is longer than 2,048 characters, holds an `@`, has a query field that
starts with `phone`, `tel`, `cel` or `whatsapp`, or leads to WhatsApp, Telegram or `goo.gl`.
`district` is null when it is longer than 60 characters, holds a digit or an `@`, or is misencoded.

```sql
SELECT count(*) FROM encaja_homes_v1;
```

Since migration `015-fast-home-views`, `encaja_homes_v1`, `encaja_rooms_v1` and `encaja_sales_v1`
read precomputed rows from `encaja_homes_cache`, `encaja_rooms_cache` and `encaja_sales_cache`
with live checks for the age window (7 or 10 days) and `permitted_from`/`permitted_until`.
storage-service updates those tables in the same write transactions as its home, collection and
permission writes; any write outside it sets `encaja_cache_state.dirty = 1` via triggers so the
views fall back to `encaja_homes_live`, `encaja_rooms_live` and `encaja_sales_live` with no lag
until the next check rebuilds them. A migration that changes which homes a view shows must update
the matching live view, cache table and `src/turso/encaja-cache.ts` (and `encaja_home_photos_v1` and
`encaja_home_adverts_v1`). The caches keep one row per home under its own `home_id`; since migration
`019-home-groups` the views group them when they are read, so a join does not touch a cache.

### The adverts and codes encaja reads

Both views were added in migration `019-home-groups`. Their columns follow the same promise: never renamed,
removed or changed in meaning.

`encaja_home_adverts_v1` has one row per advert of a home, rooms and homes for sale included, so encaja can
list every site where it can be found:

| Column | Meaning |
|---|---|
| `code` | The same as in the view that shows the home |
| `site` | Domain of the site |
| `url` | Link of the advert, never null |
| `price_amount`, `price_currency` | Rent or sale price that this advert states, or null |
| `last_seen_at` | When this advert was last seen, UTC |

It has only active adverts seen within the window of their view (7 days, 10 for sales), of homes that are in a
view, whose link passes the `url` rules above. A home can be in its view and have no row here.

`encaja_home_codes_v1` has one row per home that is now shown under the code of another: `code`, its own, and
`current_code`, the one to read instead. With it a saved link to the old code still finds the home. A code that
has no row is its own current code.

```sql
SELECT site, url, price_amount, price_currency, last_seen_at FROM encaja_home_adverts_v1 WHERE code = ?;
SELECT current_code FROM encaja_home_codes_v1 WHERE code = ?;
```

## The rooms view encaja reads

encaja reads rooms and shared homes from the separate view `encaja_rooms_v1` so a running encaja that
only knows `encaja_homes_v1` never receives a room as a whole home. Its columns are never renamed or
removed and never change meaning. A breaking change is a new view.

| Column | Meaning |
|---|---|
| `code`, `url`, `district`, `address`, `last_seen_at` | As in `encaja_homes_v1` |
| `rental_unit` | `private_room`, `shared_room`, or `unknown` (offered to share, kind not stated) |
| `rent_amount`, `rent_currency`, `maintenance_included`, `maintenance_amount`, `maintenance_currency` | As in `encaja_homes_v1` |
| `bills_included`, `bills_covered`, `bills_covered_by` | As in `encaja_homes_v1` |
| `area_m2` | Area of the room, or null |
| `balcony`, `parking`, `pets_allowed`, `furnished` | 1, 0 or null (not stated) |
| `bathroom_type` | `private`, `shared`, or null |
| `max_occupants`, `current_housemates`, `minimum_stay_months` | Number or null |
| `tenant_preference` | One of `mujeres`, `solo mujeres`, `hombres`, `solo hombres`, `estudiantes`, `solo estudiantes`, `indistinto`; any other text is null |
| `fridge`, `washing_machine` | 1, 0 or null (not stated); added in migration `010-home-equipment` after `address` (room sites don't read them yet, so they are null) |

It uses the same `url`, `district`, `address`, amount, 7-day and `search_permissions` rules as
`encaja_homes_v1`, with these differences:

- It keeps active listings for monthly rent where `rental_unit` is `private_room` or `shared_room`, or
  `unknown` with `roommate_option = 1`. Every other `unknown` (offices, shops, land) and every
  `whole_home` stays out.
- There is no `bedrooms` column.
- It must state at least one fact from the `encaja_homes_v1` list without `bedrooms`.

No advertiser or housemate name or contact is in the view.

```sql
SELECT rental_unit, count(*) FROM encaja_rooms_v1 GROUP BY rental_unit;
```

## The sales view encaja reads

encaja reads homes for sale from the separate view `encaja_sales_v1` so a rental reader never receives
a sale price as rent and a sale price is never mixed with a rent. Its columns are never renamed or
removed and never change meaning. A breaking change is a new view.

| Column | Meaning |
|---|---|
| `code` | As in `encaja_homes_v1` |
| `url` | Link of the source that saw it first, or null |
| `property_type` | `apartment` or `house` |
| `sale_price_amount` | Total sale price, rounded to 2 decimal places, or null (never `rent_amount`) |
| `sale_price_currency` | Currency of `sale_price_amount` (`PEN` or `USD`), or null when the price is null or unstated |
| `maintenance_included` | 1 when included, or null/0 as stored |
| `maintenance_amount`, `maintenance_currency` | Monthly maintenance, rounded to 2 decimal places, or null |
| `area_m2` | Total area in square metres, rounded to 2 decimal places, or null |
| `built_area_m2` | Built area in square metres, rounded to 2 decimal places, or null (added nullable in migration `012-encaja-sales`) |
| `age_years` | Age of the property in whole years (`0` for brand new), or null (added nullable in migration `012-encaja-sales`) |
| `sale_condition` | `new` or `resale`, or null (added nullable in migration `012-encaja-sales`) |
| `bedrooms` | Number of bedrooms (`0` for studio), or null |
| `district` | District as the site writes it, or null |
| `balcony`, `parking`, `pets_allowed`, `furnished` | 1, 0 or null (not stated) |
| `last_seen_at` | UTC time, ISO 8601 |
| `address` | Readable address as the site wrote it, or null |

Null always means that the advert does not state the value (or it was cleared by the rules below).
It uses the same `url`, `district`, `address`, amount and `search_permissions` rules as
`encaja_homes_v1`, with these differences:

- It keeps only active whole homes (`rental_unit = 'whole_home'`) with `operation = 'sale'` and
  `property_type` in `('apartment', 'house')`. Rentals, rooms, offices, shops, land, condos and
  delisted homes stay out.
- It uses a **10-day** freshness window instead of 7. Each site is searched twice a week for sales, so
  one missed run leaves a 7-day gap.
- Each active link must belong to a search that `search_permissions` permits today (UTC). Because
  sale and rental plans use separate search URLs, a permission for a rental search URL does not
  expose a sale home.
- There are no `rent_amount`, `rent_currency`, `bills_*`, `fridge` or `washing_machine` columns.
- It must state at least one fact: `sale_price_amount`, `maintenance_included = 1`,
  `maintenance_amount`, `area_m2`, `built_area_m2`, `age_years`, `sale_condition`, `bedrooms`,
  `district`, or a feature (`balcony`, `parking`, `pets_allowed`, `furnished`). `address` alone does
  not count.

```sql
SELECT property_type, count(*) FROM encaja_sales_v1 GROUP BY property_type;
```

## The projects view encaja reads

encaja reads new building projects from the separate view `encaja_projects_v1`. A project has a "from"
price and ranges, not the facts of one home, so it is never in `encaja_homes_v1`, `encaja_rooms_v1` or
`encaja_sales_v1`. Its columns are never renamed or removed and never change meaning. A breaking change
is a new view.

| Column | Meaning |
|---|---|
| `code` | `<domain>:<project id of the site>`, stable while the site keeps the id |
| `url` | Link of the project, or null |
| `price_from_amount` | Lowest sale price the site states for the project, rounded to 2 decimal places, or null. Never the price of one home, and never a rent |
| `price_from_currency` | Currency of `price_from_amount` (`PEN` or `USD`), or null when the price is null or its currency is unstated |
| `area_min_m2`, `area_max_m2` | Smallest and largest area in square metres, rounded to 2 decimal places. Equal when the site states one area; either can be null |
| `bedrooms_min`, `bedrooms_max` | Fewest and most bedrooms (`0` for a studio). Equal when the site states one number; either can be null |
| `district` | District as the site writes it, or null |
| `stage` | `planning` ("en planos"), `construction` ("en construcción"), `ready` ("entrega inmediata"), or null |
| `last_seen_at` | UTC time, ISO 8601 |

Null always means that the site does not state the value (or it was cleared by the rules below). It
uses the same `url`, `district` and amount rules as `encaja_sales_v1`, with these differences:

- A project needs one search that [`search_permissions`](#permitted-dates) permits today (UTC). Each
  project has only one source, so a second search without permission does not hide it.
- It uses a **15-day** freshness window. The site is searched once a week, so one missed run leaves a
  14-day gap. Projects are never delisted: one that leaves the site leaves the view after 15 days.
- It must state at least one fact: `price_from_amount`, an area, a number of bedrooms, `district` or
  `stage`.
- Its photos are in [their own view](#the-photos-of-projects).

What is read, so that nothing is guessed:

- The price is the `lowPrice` of an `AggregateOffer` or the `price` of a single offer. With several
  offers, or below S/ 37,000 or US$ 10,000 (too low for a sale, as for a home), it is null.
- A range whose smallest value is above its largest is null, and so is an area not in square metres.
- The stage comes only from a property named "etapa", "fase" or "estado".
- An entry whose link or name says it is for rent is left out and counted as `not for sale`.
- A project with no price, area or bedrooms is not saved. If it was saved before, it keeps the facts of its
  last complete reading, dated by `last_seen_at`, until the 15 days pass.

```sql
SELECT stage, count(*) FROM encaja_projects_v1 GROUP BY stage;
```

## The photos encaja reads

encaja reads the photos of a home from `encaja_home_photos_v1`, with one row per photo. It is a separate
view so encaja can ask only for the homes it shows, and a problem with photos never hides a home.
Columns are never renamed or removed and never change meaning. A breaking change is a new view.

| Column | Meaning |
|---|---|
| `code` | The same as `encaja_homes_v1.code`, `encaja_rooms_v1.code` or `encaja_sales_v1.code` |
| `position` | Order of the photo, from 1 without gaps, at most 50 |
| `url` | The site's own address of the photo |
| `source` | Domain of the site the photo comes from |
| `copy_id` | Folder of [our own copy](#photo-copies) of the photo, or null when there is no complete one; added in migration `016-photo-copies` |

Which homes have rows:

- Only homes that are in `encaja_homes_v1`, `encaja_rooms_v1` or `encaja_sales_v1` at that moment. A home that is delisted, not seen within its view's window (7 days for rentals, 10 for sales), or
  hidden because a link lost its permission has none. A home without photos has none either.
- All photos of a home, or of [homes shown as one](#showing-repeated-homes-as-one), come from one link: an active one among
  those whose photos are [permitted](#permitted-dates) today (UTC). A link with at least one photo that has a `copy_id`
  comes first; then the one with the most photos. On a tie it is the link seen first, then the domain in alphabetical
  order. Photos of two sites are never mixed. The copy rule is from migration `021-copied-home-photos`.

Which photos are kept:

- Those of the listing's own gallery, in the order of the site. Logos, the advertiser's picture, maps and
  icons are not.
- The first 50 of a listing.
- One of each: the same photo again, also at another size, is kept once, in its first place and at the
  largest size on the page.
- Only an `https` address of at most 2,048 characters, on a host in `CONFIG.photos.hosts` for that site,
  without a login or contact, that is not an `.svg` or `.gif`. The rest are dropped and
  [counted by reason](#where-to-see-failures). A site without hosts keeps none.

How they change:

- The stored photos follow the newest page that shows the listing. When a page fails, or none of its
  listings has a photo, the stored ones stay.
- When a photo permission ends or is withdrawn, the photos leave the view as soon as the
  [dates](#permitted-dates) say so and the addresses are deleted at the next check. The homes stay.
- `url` is always the site's own address, also when there is a copy.
- `copy_id` is null until all four files are stored, and again from the first day no search of the home's
  link permits [copies](#permitted-dates). The photo itself stays in the view.

```sql
SELECT position, url, source, copy_id FROM encaja_home_photos_v1 WHERE code = ? ORDER BY position;
```

Read it by `code`, one or several with `IN`: such a read touches only the rows of those homes, however many
homes and photos are stored. For that, since migration `014-fast-home-photos` the view repeats the rules of
the three home views instead of reading them. A migration that changes which homes they show must change
this view too, and add a home with the new rule to `test/fast-home-photos.test.ts`, which compares them only
on the homes it invents.

### The photos of projects

encaja reads the photos of a project from `encaja_project_photos_v1`, added in migration `018-project-photos`. It
has the columns of `encaja_home_photos_v1` with the same meaning, but `code` is `encaja_projects_v1.code`.

- Only projects that are in `encaja_projects_v1` at that moment have rows, and only while a search of the project
  permits [photos](#permitted-dates) today (UTC).
- Which photos are kept and how they change is the same as for homes.
- `nexoinmobiliario.pe`: the project's main photo (`image`) is first, then `gallery_big`. `gallery`, and then
  `gallery_xm`, is read only when the bigger one is empty. A file name ends in its size (`_m`, `_b`), so two sizes of
  a photo are kept once, at the gallery's size. The company's logo (`logo_empresa`) is never read.

```sql
SELECT position, url, source, copy_id FROM encaja_project_photos_v1 WHERE code = ? ORDER BY position;
```

Read it by `code`, like the photos of homes.

### Photo copies

`dist/photo-copier.js` runs apart from storage-service, as `extracto-photo-copier`, so a large picture
can't stop collection. Every 30 minutes it copies the photos of active homes and [projects](#the-photos-of-projects) that a current record permits
to copy, to a private Cloudflare R2 bucket. It starts after its [four settings](#configuration) are set; until
then it stays up, copies nothing and logs `Photo copies are off, not set: …`.

A copy is four files, named with 32 random characters that say nothing about the photo:

| File | Holds |
|---|---|
| `<copy_id>/320.webp`, `<copy_id>/640.webp` | At most that width, 60 kB at most |
| `<copy_id>/960.webp` | At most 960 wide, 150 kB at most |
| `<copy_id>/full` | The photo's own width and height: WebP, or the file as it came when that is smaller and holds no hidden data |

No file is enlarged or cropped. All are upright and without camera data, location or comments. The
bucket is private, so Turso keeps the `copy_id` and no address.

Each copy also gets two short hashes of how its `320.webp` looks, to
[find repeated homes](#counting-homes-that-look-repeated). Copies made before that get theirs from R2, up to 500 per
pass next to the downloads, and no site is asked again. A plain picture gets none. Each pass that hashed older
copies logs `{"event":"picture_hashes","hashed":500}`. When R2 can't be read, the downloads go on and the next pass
tries the hashes again.

**A copy is permanent for later runs.** It belongs to the site and the photo, not to a run or a listing's rows:
another pass, a restart, a release or a new collection finds it and never downloads or uploads that photo
again, and its `copy_id` stays the same. A collection that fails changes no copy.

What it never does:

- It asks a site for a photo at most once every 5 seconds per image host, and works on one picture at a
  time.
- It copies photos added in the last 48 hours first, then by position (each home's first photo first), then
  newest, so new photos don't wait behind the backfill.
- It refuses a photo on a host outside `CONFIG.photos.hosts`, a redirect, a file that isn't JPEG, PNG, WebP or
  AVIF, one above 5 MB, one above 8,192 px on a side or 40 million pixels. Encaja keeps showing the site's
  own address. A refused photo is tried again after 24 hours, after the photos that haven't been refused
  (fewest tries and oldest retry first), and is left out after 3 failures.
- After a 403 or 429 it leaves that site alone for 24 hours, then tries one request. If refused again it marks
  the site `stopped` and tells the operator on Telegram until started again. After 5 timeouts or server errors
  in a row it leaves the site until the next pass. The other sites go on.
- A new site starts with a batch of up to 40 photos, whole homes at a time, most recently seen first. When the
  batch ends, the copier reads its files back from R2 and marks it `passed` only with no 403/429, at least 90%
  copied, four files per photo, WebP small sizes within width and weight, and matching proportions (1%). It
  logs a `photo_copy_batch` line and sends a Telegram notice, then waits until `PHOTO_COPIES_CHECKED_UNTIL`
  moves past that time. A `failed` batch stays held until `start <site>` resets it.
- Above 9 GB stored it stops, logs it and tells the operator on [Telegram](#a-bad-run), once a day.
- When R2 or Turso fails, the pass ends, the photo has no copy, and the next pass tries again.
- Nothing is written to the Pi's disk.

Each pass ends with one line per site, never with an address, file name or key:

```json
{"event":"photo_copies","site":"example.test","copied":12,"waiting":3,"refused":{"size":1,"status 404":2}}
```

Once a day it also logs a `photo_copy_daily` line per site with its state, batch result, copied, waiting, left
out, deleting and stored bytes.

Check progress or start a stopped site / failed batch with:

```bash
node dist/photo-copies-cli.js status
node dist/photo-copies-cli.js start <site>
```

`status` prints per site its state, batch result, copied, waiting, left out, deleting and space, never an
address. `start <site>` resumes a `stopped` or `waiting` site whose batch passed, or clears a `failed` batch
so it runs again (keeping today's download count). When a site has no permission and no copies left, its
`photo_copy_sites` row is deleted so allowing it again starts with a new batch.

`waiting` is every permitted photo that still has no copy, the refused ones included. `stopped` appears
with the reason when the site was left early.

**Deletion comes first in every pass**, so the files go within an hour. Only withdrawing a very large site can
take longer. A copy stays while an active listing of an active home has its photo, not taken down, and a
current record permits copies of it. Otherwise it leaves the view, its four files are deleted, and then its row:

- A delisted home, a permission that ended or was withdrawn, a takedown, and a photo replaced or removed on
  the site all delete copies. A photo that several homes of a site share stays until the last one leaves.
- A home counts as gone when it is delisted, not when it leaves the view after 7 or 10 days unseen. Its copies
  wait for it until then.
- Projects follow the same rules, but they are never delisted. A project counts as gone when it was last seen
  more than 15 days before the newest project of its site, so a site that is not read deletes nothing.
- A failed or partial collection delists nothing, so it deletes nothing. When Turso can't be read, the pass ends
  without deleting.
- When the permission file is missing or broken, nothing is copied and no permission counts as ended. Only
  copies whose photo left its listings are deleted.
- When R2 fails or the Pi restarts, the next pass goes on where this one ended.
- A photo that comes back is copied again, except one taken down.

Once a day the copier lists the bucket and deletes the files older than 24 hours that belong to no row of
`photo_copies`. Above 1,000 of them it deletes none and tells the operator on Telegram: it probably reads the
wrong database.

Each deletion logs how many files are gone and how many still wait for the next pass:

```json
{"event":"photo_copy_deletions","deletedFiles":48,"waitingFiles":0}
{"event":"photo_orphan_deletions","deletedFiles":0,"waitingFiles":0}
```

### Taking photos down

```bash
node dist/photo-takedown-cli.js <home or project code> [position] [--dry-run]
```

A code with a colon, like `nexoinmobiliario.pe:123`, is a project. The rules are the same, but a project has one link
only.

- With a position, it takes down the photo the view shows there **now**. The next photo moves up, so
  running it twice takes down two photos. Use `--dry-run` first: it prints the site and address and
  changes nothing.
- Without a position, it takes down every photo of the home.
- A photo taken down leaves every link of the home that can be shown, at any size, and does not come back
  when it is collected again. The same goes for the [other offers](#rent-and-sale-offers) of its adverts.
- Any code of [homes shown as one](#showing-repeated-homes-as-one) takes down the photos of the whole group.
  The view also hides the photos of a home that joins the group later, but their copies stay stored until the
  command is run again.
- After any takedown the home shows photos only from links that have a takedown of their own, so a
  link that joins the home later does not bring the photo back.
- The photo leaves the view when the command ends. The [photo copier](#photo-copies) deletes its copy within an
  hour and never copies it again. If another home shows the same photo, the copy stays for that home: take it
  down there too.
- An unknown code or position, or a photo whose address changed since the command read it, exits with 1
  and changes nothing.

## Adding a New Site Strategy

1. Implement `ExtractionStrategy` (products) or the real-estate equivalent under
   `src/services/extraction-strategies/` or `src/services/real-estate-strategies/`.
2. Implement `canHandle(data, url)` to match the site's URL/structure.
3. Register it with the corresponding extractor service.
4. Give it a `version` of 1. A raw page records the version that read it, so whoever changes
   what a parser reads raises it, also when the change is in a shared reader or normalizer.
   For a property site, read [furnished, fridge and washing machine](#how-furnished-fridge-and-washing-machine-are-read)
   of rentals with `readStatedEquipment`, and add its row to that table.
5. For a property site, give the photos of each card with `readGallery` or `readStructuredImages`
   (`src/services/photo-candidates.ts`), from the listing's own gallery only, and add the site's image
   hosts to `CONFIG.photos.hosts`. Without hosts no photo is kept.

See [`PRODUCT_EXTRACTION.md`](../../docs/storage-service/PRODUCT_EXTRACTION.md) for a full walkthrough.

## Monitoring

Besides `job_outcome`, the log shows queue counts every 30s, and every hour the product and home
counts and how many raw pages have waited for more than a day. It also has one line for each
collection that was judged, and two for each [run](#a-bad-run): `run_summary` and `run_photos`. The photo
copier has its own log, with one [`photo_copies`](#photo-copies) line per site and pass, and one line for
each deletion.

## Project Structure

```
extracto-storage-service/
├── src/
│   ├── config/
│   │   └── index.ts
│   ├── services/
│   │   ├── queue-listener.service.ts          # queue events
│   │   ├── queue-drainer.ts                   # moves completed jobs to MongoDB
│   │   ├── match-homes.ts                     # which homes of several sites are one
│   │   ├── match-by-look.ts                   # the same by how their pictures look, only counted
│   │   ├── look-measures.ts                   # how close known and different pictures are
│   │   ├── match-pass.ts                      # looks for them every 6 hours
│   │   ├── page-processor.ts                  # processes the waiting pages
│   │   ├── pass-loop.ts                       # one pass at a time, each minute or on request
│   │   ├── job-outcome.service.ts             # extract, clean, save, log
│   │   ├── listing-photos.service.ts          # which photos are permitted and kept
│   │   ├── product-extractor.service.ts       # strategy orchestrator (products)
│   │   ├── real-estate-extractor.service.ts   # strategy orchestrator (listings, projects)
│   │   ├── extraction-strategies/             # falabella / generic / base
│   │   └── real-estate-strategies/            # one per property portal
│   ├── copies/                                # makes, stores and deletes photo copies
│   ├── permissions/                           # permission records, and their dates in Turso
│   ├── raw-pages/                             # MongoDB store of fetched pages
│   ├── turso/                                 # client, migrations, stores
│   ├── types/
│   ├── index.ts                               # entry point
│   ├── photo-copier.ts                        # entry point of the photo copier
│   ├── photo-takedown-cli.ts                  # takes down the photos of a home
│   ├── match-homes-cli.ts                     # counts, joins and separates homes repeated across sites
│   └── test-extraction.ts                     # manual extraction check
└── k8s/
```

More docs: [`docs/storage-service/`](../../docs/storage-service/) (product extraction).

## Related Projects

- [extracto-spider-worker](../spider-worker) — produces the results this service consumes
- [extracto-fetch-api](../fetch-api) — produces the jobs
- [extracto-scheduler](../scheduler) — schedules recurring scrapes

## License

[MIT](../../LICENSE)
