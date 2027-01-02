# Deploying to the Raspberry Pi

Every merge to `master` is a deploy once the [one-time setup](#one-time-setup) is done. That
includes merges made by unattended agents. The scheduler ships with 1 replica, and no
permission record ships, so only sites with a permission record on the Pi are collected.

This repo is public: keep passwords, tokens and addresses out of it, its issues and its logs.

## How a release reaches the Pi

1. A merge to `master` runs the tests. If one fails, nothing is published or released.
   A merge that changes no manifest and no file in a service's folder makes no release.
2. `publish` pushes the missing images to `ghcr.io/kkogaa/extracto/<service>`.
3. `release` commits the rendered manifests to branch `deploy`, in `release/manifests.yaml`.
   Only workflows write to that branch, one commit per release.
4. Flux on the Pi reads `deploy` every 2 minutes over public HTTPS and applies a new commit.
   Nothing connects to the Pi from the internet, and reading needs no credential.
5. Flux waits up to 5 minutes for everything to be healthy, then reports success or failure as
   a commit status on that `deploy` commit. After a failure it tries again every 2 minutes.

[`deploy/pi`](../deploy/pi) describes what runs. [`deploy/bootstrap`](../deploy/bootstrap) is
what a human applies once: the namespace, the storage class, Flux's settings and its account
`flux-deployer`. That account manages only Deployments, StatefulSets, Services, ConfigMaps and
volume claims in `extracto`. It can't read Secrets or change Flux.

Redis and MongoDB each have a stored volume. MongoDB is for raw pages
([#79](https://github.com/KKogaa/extracto/issues/79)). Only pods in the cluster can reach it, and
it needs the password in `mongodb-secret`. Raw pages have no backup: they are meant to be kept
for 14 days at most, because of the phones and photos they can hold, and they can be collected
again. The clean records are in Turso, outside the Pi, so storage-service needs outbound HTTPS.

## One-time setup

A human does this, on the Pi and in this order
([#22](https://github.com/KKogaa/extracto/issues/22)). It expects k3s 1.34 and nothing else: no
Flux, no `extracto` namespace and no storage class `local-path-retain`. The Turso tables must
exist already ([Connecting the real database](../services/storage-service/README.md#connecting-the-real-database)).

### 1. Check the cluster

```bash
sudo kubectl get nodes
```

The node must be called `raspberrypi` and be `Ready`, on version 1.34. A second node may be
`NotReady`: extracto runs only on `raspberrypi`. Flux itself may run on any node, so if the
second one comes and goes, keep new pods off it with `sudo kubectl cordon <node>`.

Then check the kernel, on the Pi
([#81](https://github.com/KKogaa/extracto/issues/81)):

```bash
uname -r
```

Below 6.19, or 7.0.14 and later: continue. **From 6.19 to 7.0.13: stop.** MongoDB 8 crashes there
and can damage its data. Update the Pi's system and check again. If it can't be updated, say so
in #81, and don't go on until the manifest uses MongoDB 7.0.

Optional: check that Chromium starts on the Pi
([#21](https://github.com/KKogaa/extracto/issues/21)). The log must say
`Playwright browser initialized`. Errors about Redis are expected, because there is none yet.

```bash
IMAGE=$(curl -fsS https://raw.githubusercontent.com/KKogaa/extracto/deploy/release/manifests.yaml |
  grep -o 'ghcr.io/kkogaa/extracto/spider-worker:[0-9a-f]*')
sudo kubectl run worker-check --image="$IMAGE" --restart=Never \
  --overrides='{"apiVersion":"v1","spec":{"nodeSelector":{"kubernetes.io/hostname":"raspberrypi"}}}'
sudo kubectl wait --for=condition=Ready pod/worker-check --timeout=10m
sleep 15
sudo kubectl logs worker-check | grep 'Playwright browser initialized'
sudo kubectl delete pod worker-check
```

### 2. Install Flux 2.9.6

Stop if the checksum line doesn't say `OK`.

```bash
cd "$(mktemp -d)"
base=https://github.com/fluxcd/flux2/releases/download/v2.9.6
curl -fsSLO "$base/flux_2.9.6_linux_arm64.tar.gz"
curl -fsSLO "$base/flux_2.9.6_checksums.txt"
sha256sum -c --ignore-missing flux_2.9.6_checksums.txt
```

```bash
tar xzf flux_2.9.6_linux_arm64.tar.gz flux
sudo install flux /usr/local/bin/flux
sudo flux check --pre --kubeconfig /etc/rancher/k3s/k3s.yaml
sudo flux install --version=v2.9.6 \
  --components=source-controller,kustomize-controller,notification-controller \
  --kubeconfig /etc/rancher/k3s/k3s.yaml
```

### 3. Get the repo

If `git` is missing, install it first with `sudo apt-get install -y git`.

```bash
cd ~ && git clone https://github.com/KKogaa/extracto
```

### 4. Create the namespace

```bash
cd ~/extracto
sudo kubectl apply -f deploy/bootstrap/namespace.yaml
```

### 5. Create `turso-secret`

This is step 2 of [#54](https://github.com/KKogaa/extracto/issues/54). Run the first two
commands one at a time: each waits for a value, pasted without quotes. First the database address
(`libsql://…`):

```bash
read -r TURSO_DATABASE_URL
```

Then its token, which isn't shown:

```bash
read -rs TURSO_AUTH_TOKEN
```

Then store both:

```bash
printf 'TURSO_DATABASE_URL=%s\nTURSO_AUTH_TOKEN=%s\n' "$TURSO_DATABASE_URL" "$TURSO_AUTH_TOKEN" |
  sudo kubectl -n extracto create secret generic turso-secret \
    --from-env-file=/dev/stdin --dry-run=client -o yaml |
  sudo kubectl apply -f -
unset TURSO_DATABASE_URL TURSO_AUTH_TOKEN
```

### 6. Create `mongodb-secret`

This is step 2 of [#81](https://github.com/KKogaa/extracto/issues/81). The password is made on
the Pi and never shown:

```bash
printf 'MONGO_INITDB_ROOT_USERNAME=extracto\nMONGO_INITDB_ROOT_PASSWORD=%s\n' "$(openssl rand -hex 32)" |
  sudo kubectl -n extracto create secret generic mongodb-secret --from-env-file=/dev/stdin
```

If it says the secret already exists, leave it. MongoDB reads it only when it starts on an empty
volume, so replacing it later locks out whatever connects with the new one.

Without the secret, `mongodb-0` doesn't start and Flux reports the release as failed. If extracto
is already running, do the kernel check in [step 1](#1-check-the-cluster) and this step before the
release that adds MongoDB is merged.

### 7. Create `github-status`

Flux reports the result of a release with this token. Releases deploy without it, so it can be
added later: only the commit status is missing until then.

1. Open <https://github.com/settings/personal-access-tokens/new>.
2. Repository access: **Only select repositories**, `extracto`.
3. Repository permissions: **Commit statuses: Read and write**. Nothing else.
4. Choose an expiry and put it in your calendar.
5. On the Pi, run this alone. It waits for you to paste the token and shows nothing:

```bash
read -rs TOKEN
```

Then store it:

```bash
printf 'token=%s\n' "$TOKEN" |
  sudo kubectl -n extracto create secret generic github-status \
    --from-env-file=/dev/stdin --dry-run=client -o yaml |
  sudo kubectl apply -f -
unset TOKEN
```

### 8. Start extracto

From here on, every merge to `master` reaches the Pi.

```bash
cd ~/extracto
sudo kubectl apply -k deploy/bootstrap
sudo flux get kustomizations -n extracto --watch --kubeconfig /etc/rancher/k3s/k3s.yaml
```

Press Ctrl-C when `READY` is `True`. The first start downloads every image. If that takes more
than 5 minutes, Flux reports a failure first and success on a later try.

### 9. Check the result

```bash
sudo kubectl -n extracto get pods
```

fetch-api, spider-worker, storage-service, the photo copier, `redis-0`, `mongodb-0` and the scheduler
must be `Running`.

Nobody has tested MongoDB on this Pi's system, so watch its first start (step 3 of
[#81](https://github.com/KKogaa/extracto/issues/81)). After 10 minutes the `RESTARTS` column must
still say 0:

```bash
sudo kubectl -n extracto get pod mongodb-0
```

This address has no permission record, so this must answer `403`:

```bash
sudo kubectl -n extracto port-forward svc/extracto-fetch-api 3000:3000 &
sleep 3
curl -i -X POST localhost:3000/fetch -H 'content-type: application/json' -d '{"url":"https://example.invalid/"}'
kill %1
```

On a computer with `gh`, the status of the latest release must be `success`:

```bash
gh api repos/KKogaa/extracto/commits/deploy/status --jq .state
```

## Run alerts on Telegram

Optional, and can be done at any time. Without it, a
[flagged run](../services/storage-service/README.md#a-bad-run) is only written to the log.

1. In Telegram, open a chat with `@BotFather`, send `/newbot` and follow its questions. It answers
   with the bot's token. Keep the token out of the repo, commands and chats.
2. Open a chat with the new bot and send it any message. A bot can't write to you first.
3. On the Pi, run this alone. It waits for you to paste the token and shows nothing:

```bash
read -rs TOKEN
```

4. Find your chat id. The token reaches `curl` on its input, so it isn't in the command line:

```bash
printf 'url = "https://api.telegram.org/bot%s/getUpdates"\n' "$TOKEN" | curl -sS -K -
```

   The id is the number after `"chat":{"id":`. If `result` is empty, send the bot another message and
   run it again. Then run this alone and type the number:

```bash
read -r CHAT_ID
```

5. Store both and restart the service, which reads them only when it starts:

```bash
printf 'RUN_ALERT_TELEGRAM_BOT_TOKEN=%s\nRUN_ALERT_TELEGRAM_CHAT_ID=%s\n' "$TOKEN" "$CHAT_ID" |
  sudo kubectl -n extracto create secret generic telegram-alert-secret \
    --from-env-file=/dev/stdin --dry-run=client -o yaml |
  sudo kubectl apply -f -
unset TOKEN CHAT_ID
sudo kubectl -n extracto rollout restart deployment/extracto-storage-service
```

No message is sent until a run is flagged.

## Photo copies in Cloudflare R2

Optional, and can be done at any time. Without it, the
[photo copier](../services/storage-service/README.md#photo-copies) runs but copies nothing, and encaja gets
the sites' own photo addresses.

1. In Cloudflare, create an R2 bucket. Leave its public access off.
2. Create an R2 API token with **Object Read & Write** on that bucket only. It gives an access key id, a
   secret access key and the account's address (`https://….r2.cloudflarestorage.com`). Keep all three out of
   the repo, commands and chats.
3. On the Pi, run these one at a time. Each waits for a value: the address, the bucket's name, the access
   key id and the secret access key. The last two aren't shown:

```bash
read -r R2_ENDPOINT
```

```bash
read -r R2_BUCKET
```

```bash
read -rs R2_KEY_ID
```

```bash
read -rs R2_SECRET
```

4. Store them and restart the copier, which reads them only when it starts:

```bash
printf 'PHOTO_COPIES_R2_ENDPOINT=%s\nPHOTO_COPIES_R2_BUCKET=%s\nPHOTO_COPIES_R2_ACCESS_KEY_ID=%s\nPHOTO_COPIES_R2_SECRET_ACCESS_KEY=%s\n' \
  "$R2_ENDPOINT" "$R2_BUCKET" "$R2_KEY_ID" "$R2_SECRET" |
  sudo kubectl -n extracto create secret generic photo-copies-secret \
    --from-env-file=/dev/stdin --dry-run=client -o yaml |
  sudo kubectl apply -f -
unset R2_ENDPOINT R2_BUCKET R2_KEY_ID R2_SECRET
sudo kubectl -n extracto rollout restart deployment/extracto-photo-copier \
  --field-manager=flux-client-side-apply
```

5. Only photos with `"photos": true` and `"photoCopies": true` in a current
   [permission record](#adding-permission-records) are copied. Each new site starts with a batch of 40 photos
   and then waits until `PHOTO_COPIES_CHECKED_UNTIL` in `services/storage-service/k8s/copier-deployment.yaml`
   moves past its `batch_done_at` time. See what each pass did, check status, or start a stopped site / failed
   batch:

```bash
sudo kubectl -n extracto logs deployment/extracto-photo-copier | grep photo_
sudo kubectl -n extracto exec deployment/extracto-photo-copier -- node dist/photo-copies-cli.js status
sudo kubectl -n extracto exec deployment/extracto-photo-copier -- node dist/photo-copies-cli.js start <site>
```

To release sites whose batch passed and has been checked visually, open a PR that sets
`PHOTO_COPIES_CHECKED_UNTIL` to a UTC time (for example `2026-12-28T18:00:00Z`) after those batches ended. Do
not name which sites it releases.

To stop copying and delete the copies, [withdraw `photoCopies`](#withdrawing-photo-copies). Deleting the secret
and restarting the copier stops the deletions too: the copies stay in the bucket. Use the same bucket and Turso
database together, because the copier deletes files in the bucket that the database doesn't know.

## Seeing a bad release

The command above says `failure` when Flux gave up on the latest release. `pending` means there
is no report: Flux is still working, the Pi is offline, or `github-status` is missing or
expired. The `master` run itself stays green until
[#29](https://github.com/KKogaa/extracto/issues/29) makes it wait for this status.

On the Pi, find out what is wrong:

```bash
sudo flux get kustomizations -n extracto --kubeconfig /etc/rancher/k3s/k3s.yaml
sudo kubectl -n extracto get pods
sudo kubectl -n extracto logs deployment/extracto-storage-service
```

In a bad release, the old fetch-api and spider-worker pods keep running. storage-service, Redis and
MongoDB have no such cover, because their old pod stops before the new one starts. Without
storage-service, or without MongoDB, finished jobs wait in Redis and the worker pauses at 20.
storage-service doesn't start without MongoDB: it restarts until `mongodb-0` answers. Without Redis,
nothing can be queued.

## Rolling back

From a computer with `gh`, or with **Run workflow** on the **Roll back** workflow in GitHub:

```bash
gh workflow run rollback.yml -R KKogaa/extracto
```

By default this restores the release before the latest. **A second run with the default input
restores the release you just left**, because the first rollback is itself a commit on `deploy`.
To go further back, pick a commit and put it in place of `COMMIT`:

```bash
gh api 'repos/KKogaa/extracto/commits?sha=deploy' --jq '.[] | "\(.sha[:12]) \(.commit.message)"'
gh workflow run rollback.yml -R KKogaa/extracto -f release=COMMIT
```

- It can take up to 5 minutes to start on the Pi, because Flux first finishes waiting for the
  bad release.
- It lasts until the next merge to `master`, so also revert or fix the bad commit there.
- It doesn't undo changes to data. Releases from before
  [#83](https://github.com/KKogaa/extracto/issues/83) don't read MongoDB: pages still `waiting` there
  are processed when a newer release runs again, if that is within 14 days.
- If the bad release broke Redis, the rollback alone doesn't repair it, because Kubernetes keeps
  the broken pod. Once the rollback has reached the Pi, run
  `sudo kubectl -n extracto delete pod redis-0`. The stored jobs stay on the volume. The same goes
  for MongoDB and `mongodb-0`.

## Adding permission records

Without a record every request is refused, and that is how extracto ships. A human adds one only
for a source that allows collection. The [fields](../README.md#permission-records) are in the
README. Add `photos` only once the release with
[#114](https://github.com/KKogaa/extracto/issues/114) runs on the Pi, and `photoCopies` only once
the release with [#148](https://github.com/KKogaa/extracto/issues/148) runs on the Pi. Take out any
field an older release doesn't know before rolling back to it: those refuse the whole file. Keep
the file, named `permissions.json`, out of the repo, then on the Pi:

```bash
sudo kubectl -n extracto create configmap extracto-permissions \
  --from-file=permissions.json --dry-run=client -o yaml |
  sudo kubectl apply -f -
```

fetch-api and spider-worker read it within a few minutes, without a restart. storage-service
reads it every minute, and keeps the
[permitted dates of each search](../services/storage-service/README.md#permitted-dates) in Turso, where
encaja's view uses them. Releases don't touch it. To withdraw a source, set `withdrawnDate` on all its
records and run the command again. While the Pi is off, or can't reach Turso, a withdrawal doesn't
reach encaja: withdraw the source there too.

If an owner agreed to photos after the record's `startDate`, add a second record with `"photos": true` and
its own `startDate`. Adding `photos` to the old record would allow photos from pages fetched before they
agreed. To withdraw only the photos, take `photos` out of every record of the source: they leave encaja's
view, and their addresses are deleted from Turso, within a minute of the file reaching the pod.

### Withdrawing photo copies

Take `photoCopies` out of every record of the source and apply the file as above. Encaja's view stops giving the
copies within a minute of the file reaching the pod and gives the sites' own addresses again, if the photos are
still permitted. Withdrawing `photos` or the whole source deletes the copies too.

The copier deletes the files within an hour of the file reaching its pod, or later for a very large site. It is
done when a line newer than the withdrawal has `waitingFiles` at 0. Older lines are from other deletions:

```bash
sudo kubectl -n extracto logs --timestamps deployment/extracto-photo-copier | grep photo_copy_deletions
```

- To withdraw, change the records or leave `[]` in the file. Don't delete the ConfigMap or the file: a missing or
  broken file deletes no copy.
- Pictures already served can stay in Vercel's cache and in browsers for up to 13 hours.
- While the Pi is off, or can't reach Turso, encaja's view changes only on the day a record ends, and no file is
  deleted. Withdraw the source in encaja too. The files are deleted in the first pass after the Pi is back.

## Turning the scheduler on

The scheduler is on (`replicas: 1` in `services/scheduler/k8s/deployment.yaml`), so it starts each
enabled plan at its next start time for any site that has a permission record. A run that was due in the
last 2 hours is [resumed at start](../services/scheduler/README.md#-restarts).

To turn it back off, set `replicas: 0` in `services/scheduler/k8s/deployment.yaml`, make
`deploy/check.sh` and `deploy/check.test.sh` require 0 instead of 1, update this page, the main
README and the scheduler README, and merge. Flux undoes a manual `kubectl scale`.

## Renewing the tokens

| Secret | Ends | If it expires | Renew |
|---|---|---|---|
| `turso-secret` | about 2027-03-25 | Nothing is written. Pages wait in MongoDB, for 14 days at most | Step 5, then the restart below |
| `github-status` | the date you chose | Releases still deploy, but no result is reported | Step 7 |

```bash
sudo kubectl -n extracto rollout restart deployment/extracto-storage-service \
  --field-manager=flux-client-side-apply
```

Without the last option, Flux undoes the restart's mark and the pod restarts a second time.

## Adding a Turso migration

When a release adds a migration, run it **before** merging: storage-service refuses to start on
a database without it, and so does the photo copier. See
[Connecting the real database](../services/storage-service/README.md#connecting-the-real-database).

## Deleting data on purpose

Deleting a pod, a workload or the namespace doesn't delete the Redis or MongoDB volume. Their
files stay on the SD card until you remove them by hand. Neither deletion below touches Turso,
and neither can be undone. Volumes left over from an earlier deletion are listed as `Released` by
`sudo kubectl get pv`.

### Redis: every waiting job

```bash
sudo flux suspend kustomization extracto -n extracto --kubeconfig /etc/rancher/k3s/k3s.yaml
sudo kubectl -n extracto scale statefulset redis --replicas=0
volume=$(sudo kubectl -n extracto get pvc data-redis-0 -o jsonpath='{.spec.volumeName}')
folder=$(sudo kubectl get pv "$volume" -o jsonpath='{.spec.hostPath.path}{.spec.local.path}')
echo "$volume: $folder"
```

Continue only if the last line shows a volume and a folder ending in `extracto_data-redis-0`:

```bash
sudo kubectl -n extracto delete pvc data-redis-0
sudo kubectl delete pv "$volume"
sudo rm -r "$folder"
sudo flux resume kustomization extracto -n extracto --kubeconfig /etc/rancher/k3s/k3s.yaml
```

Flux starts Redis again with an empty volume.

### MongoDB: every raw page

This also deletes the pages that haven't been processed yet. There is no backup: to get them
again, they have to be collected again.

```bash
sudo flux suspend kustomization extracto -n extracto --kubeconfig /etc/rancher/k3s/k3s.yaml
sudo kubectl -n extracto scale statefulset mongodb --replicas=0
volume=$(sudo kubectl -n extracto get pvc data-mongodb-0 -o jsonpath='{.spec.volumeName}')
folder=$(sudo kubectl get pv "$volume" -o jsonpath='{.spec.hostPath.path}{.spec.local.path}')
echo "$volume: $folder"
```

Continue only if the last line shows a volume and a folder ending in `extracto_data-mongodb-0`:

```bash
sudo kubectl -n extracto delete pvc data-mongodb-0
sudo kubectl delete pv "$volume"
sudo rm -r "$folder"
sudo flux resume kustomization extracto -n extracto --kubeconfig /etc/rancher/k3s/k3s.yaml
```

Flux starts MongoDB again with an empty volume, and it takes its user from `mongodb-secret`.

## Updating the Pi or MongoDB

MongoDB 8 crashes on kernels 6.19 to 7.0.13, and older 8.0 images refuse newer kernels. Check the
kernel as in [step 1](#1-check-the-cluster) before you update the Pi's system, and before you
change the MongoDB image, even to another 8.0 version.

## Upgrading k3s and Flux

Upgrade them together, while no `master` run is in progress. Flux 2.9.6 runs on k3s 1.34, and
Flux 2.10 needs at least 1.35. k3s goes one minor version at a time
([#33](https://github.com/KKogaa/extracto/issues/33)).

1. See how k3s was installed. The installer keeps the options in `/etc/rancher/k3s/config.yaml`,
   but forgets those after `k3s server`, so add them after `sh -s -` in step 3:

   ```bash
   systemctl cat k3s | grep -A20 ExecStart
   sudo ls /etc/rancher/k3s/
   ```

2. Make a backup. It contains the cluster's secrets, so delete it after a few good days:

   ```bash
   sudo systemctl stop k3s
   sudo cp -a /var/lib/rancher/k3s/server "/var/lib/rancher/k3s-server-backup-$(date +%F)"
   sudo systemctl start k3s
   ```

3. Upgrade to 1.35. Repeat with `v1.36` only when the node is `Ready` and the pods run:

   ```bash
   curl -sfL https://get.k3s.io | INSTALL_K3S_CHANNEL=v1.35 sh -s -
   sudo kubectl get nodes
   sudo kubectl get pods -A
   ```

4. Check Flux. To upgrade it, repeat [step 2](#2-install-flux-296) with the new version:

   ```bash
   sudo flux check --kubeconfig /etc/rancher/k3s/k3s.yaml
   ```

## Surveying photos on stored pages

To inspect photo gallery places, image hosts and size patterns on raw pages already stored in
MongoDB (read-only; sends no request to any site):

```bash
for site in urbania.pe adondevivir.com properati.com.pe roommatesperu.com; do
  sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/photo-survey-cli.js $site
done
```

Pass `--pages N` to change the default limit of 20 newest pages per site. The output holds only
counts, sanitized class/attribute names, image host names and abstract size patterns — never paths,
full addresses, alt text, listing ids or page text.

## Surveying addresses on stored pages

Says whether the Properati and RoommatesPeru search pages already stored in MongoDB hold a street
address. It reads the database only and sends no request to any site. Run it once the release with it
is on the Pi:

```bash
for site in properati.com.pe roommatesperu.com; do
  sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/address-survey-cli.js $site
done
```

It reads the 20 newest pages of the site; `--pages N` changes that. It prints counts and the names of
tags, classes, attributes and JSON-LD keys, never an address or page text.

- `Cards with street-like text`: cards with `Av.`, `Calle`, `Jr.`, `Mz` or similar.
- `Card places`: where in the card that text is. An element of its own (for example a location line)
  can be read by the parser. A title, a description or an `@alt` or `@title` attribute is not taken as
  an address.
- `JSON-LD keys`: the same for the page's structured data. The last line counts every filled
  `streetAddress`, also one without those words, which may be only a district.
- `Unreadable JSON-LD blocks` above 0 means some structured data wasn't read.
- `0 search pages` or `0 cards` means the survey saw nothing, not that there is no address.

## Surveying coordinates on stored pages

Counts the adverts of the search pages already stored in MongoDB that state GPS coordinates, for the
five sites. It reads the database only and sends no request to any site. Run it once the release with
it is on the Pi:

```bash
for site in urbania.pe adondevivir.com properati.com.pe roomver.com roommatesperu.com; do
  sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/coordinate-survey-cli.js $site
done
```

It reads the 20 newest pages of the site; `--pages N` changes that. It prints counts and the names of
tags, classes, attributes and data keys. In those names only common words are shown (the list is in
`known-words.ts`): any other word prints as `?` and a number as `N`. It never prints coordinates, an
address, a link or page text.

- `Adverts that state coordinates`: adverts with a latitude and a longitude inside Peru. An advert
  stored on several pages counts once.
- `Adverts that name coordinates without a usable pair`: the fields are there but empty, half filled,
  zero or outside Peru. The next line counts the same for values that no listed advert claims.
- `Places in adverts`: where the pair is (structured data, a script or the card). `sharing a pair` is
  how many of those adverts have the same pair as another one; `largest group` is the most adverts on
  one pair. Large groups suggest the centre of a district, not the home.
- `Places not tied to a listed advert`: coordinates that no advert of the page claims, such as the
  centre of a map. Here pairs are compared within one page only. If the site has many of these and few
  adverts with coordinates, the data may belong to adverts the check could not match.
- `Marks that say exact or approximate`: every field whose name is about precision or visibility, also
  when it is apart from the coordinates. A value that isn't a known word prints as `(other)`.
- `Pages with unread numbers that look like coordinates` or `Unreadable JSON-LD blocks` above 0 means
  some data wasn't read, so a low count is not proof that the site has no coordinates.
- `0 search pages` or `0 adverts` means the survey saw nothing, not that there are no coordinates.

## Advert pages

For sites that have an advert plan (currently `roomver.com`), `storage-service` opens each new or
changed advert page once, slowly and only when a permission record has `"photos": true` and covers
its advert path (for Roomver, `/aquilerhabitaciones`). A new site starts in `proving`, opens at most
`firstBatch` (5) pages, and writes no photos until a human runs `start`.

```bash
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/advert-pages-cli.js survey roomver.com
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/advert-pages-cli.js status roomver.com
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/advert-pages-cli.js start roomver.com
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/advert-pages-cli.js stop roomver.com
```

- `survey`: prints only safe tag/class names, image hosts, size forms, compressed page sizes, and
  login/captcha/challenge marks — never text, links, or tokens.
- `status`: prints site state/reason, opened today, read/waiting/failed counts, and photos per
  advert. While `proving`, it runs the current reader on the stored pages.
- `start`: sets the site to `running` and marks its stored advert pages for reprocessing so the
  first batch is not opened again.
- `stop`: pauses advert requests for the site until `start` is run. Run `stop` before rolling back
  past this release.

To reprocess stored advert pages separately from search pages:

```bash
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/reprocess-cli.js roomver.com --advert --dry-run
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/reprocess-cli.js roomver.com --advert
```

## Taking photos down

By home code, for example when an owner asks. Do the dry run first: it prints the photos on your terminal
and changes nothing.

```bash
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/photo-takedown-cli.js CODE 2 --dry-run
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/photo-takedown-cli.js CODE 2
```

The number is the photo's position in the view now. The next photo moves up, so running the command twice
takes down two photos. Without a number it takes down every photo of the home. The photos
[don't come back](../services/storage-service/README.md#taking-photos-down) when they are collected again.

When the command ends, encaja's view no longer has the photos. The photo copier deletes their files from R2 within
an hour, and logs a `photo_copy_deletions` line with `waitingFiles` at 0. Pictures already served can stay in
Vercel's cache and in browsers for up to 13 hours. If the same photo is in another home, take it down there too.
If the Pi is off the command can't run: turn the photos off in encaja until it is back.

## Filling in photos from stored pages

Usually not needed: the next run gives the photos of every listing that is still online. This adds only
homes seen in the last 7 days that the next run misses. It sends no request to a site. Run it for one site
at a time, once the site has image hosts in the code and a permission record with photos:

```bash
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/reprocess-cli.js urbania.pe --all --dry-run
sudo kubectl -n extracto exec deployment/extracto-storage-service -- node dist/reprocess-cli.js urbania.pe --all
```

The other sites are `adondevivir.com`, `properati.com.pe` and `roommatesperu.com`. It fills in only pages
fetched while photos were permitted, and only listings whose newest sighting is that page.

## Practising

[#23](https://github.com/KKogaa/extracto/issues/23) is a drill: a human releases a broken
storage-service on purpose, sees it fail and rolls back.
