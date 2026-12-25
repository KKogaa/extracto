# Deploying to the Raspberry Pi

Every merge to `master` is a deploy once the [one-time setup](#one-time-setup) is done. That
includes merges made by unattended agents. The scheduler ships with 0 replicas and no
permission record ships, so nothing is collected until you
[turn the scheduler on](#turning-the-scheduler-on).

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

Redis has the only stored volume. The clean records are in Turso, outside the Pi, so
storage-service needs outbound HTTPS.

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

### 6. Create `github-status`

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

### 7. Start extracto

From here on, every merge to `master` reaches the Pi.

```bash
cd ~/extracto
sudo kubectl apply -k deploy/bootstrap
sudo flux get kustomizations -n extracto --watch --kubeconfig /etc/rancher/k3s/k3s.yaml
```

Press Ctrl-C when `READY` is `True`. The first start downloads every image. If that takes more
than 5 minutes, Flux reports a failure first and success on a later try.

### 8. Check the result

```bash
sudo kubectl -n extracto get pods
```

fetch-api, spider-worker, storage-service and `redis-0` must be `Running`, with no scheduler until
you [turn it on](#turning-the-scheduler-on).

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

In a bad release, the old fetch-api and spider-worker pods keep running. storage-service and Redis
have no such cover, because their old pod stops before the new one starts. Without
storage-service, finished jobs wait in Redis and the worker pauses at 20. Without Redis, nothing
can be queued.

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
- It doesn't undo changes to data.
- If the bad release broke Redis, the rollback alone doesn't repair it, because Kubernetes keeps
  the broken pod. Once the rollback has reached the Pi, run
  `sudo kubectl -n extracto delete pod redis-0`. The stored jobs stay on the volume.

## Adding permission records

Without a record every request is refused, and that is how extracto ships. A human adds one only
for a source that allows collection. The [fields](../README.md#permission-records) are in the
README. Keep the file, named `permissions.json`, out of the repo, then on the Pi:

```bash
sudo kubectl -n extracto create configmap extracto-permissions \
  --from-file=permissions.json --dry-run=client -o yaml |
  sudo kubectl apply -f -
```

fetch-api and spider-worker read it within a few minutes, without a restart. storage-service
reads it only when the [export](../README.md#export-for-encaja) runs. Releases don't
touch it. To withdraw a source, set `withdrawnDate` on all its records and run the command again.

## Turning the scheduler on

1. [Add a permission record](#adding-permission-records) for each site whose owner allows
   collection. The scheduler README lists
   [the host and paths each plan needs](../services/scheduler/README.md#permission-each-plan-needs).
2. Test one page per site: open the port as in [step 8](#8-check-the-result) and send one search
   address of the plan to `/fetch`. The storage-service
   [log](../services/storage-service/README.md#where-to-see-failures) says how many listings were
   saved in the database. RoommatesPeru's page saves none yet.
3. In one pull request, set `replicas: 1` in `services/scheduler/k8s/deployment.yaml` and make
   `deploy/check.sh` and `deploy/check.test.sh`, which require 0, require 1. Also update this page,
   the main README and the scheduler README, which say the scheduler is off. Merging it starts
   each enabled plan at its next start time.

To turn it off, change it back and merge. Flux undoes a manual `kubectl scale`.

## Renewing the tokens

| Secret | Ends | If it expires | Renew |
|---|---|---|---|
| `turso-secret` | about 2027-03-25 | Nothing is written. Jobs wait in Redis and the worker pauses at 20 | Step 5, then the restart below |
| `github-status` | the date you chose | Releases still deploy, but no result is reported | Step 6 |

```bash
sudo kubectl -n extracto rollout restart deployment/extracto-storage-service \
  --field-manager=flux-client-side-apply
```

Without the last option, Flux undoes the restart's mark and the pod restarts a second time.

## Adding a Turso migration

When a release adds a migration, run it **before** merging: storage-service refuses to start on
a database without it. See
[Connecting the real database](../services/storage-service/README.md#connecting-the-real-database).

## Deleting data on purpose

Deleting a pod, a workload or the namespace doesn't delete the Redis volume. Its files stay on
the SD card until you remove them by hand. This deletes every waiting job and nothing in Turso.
It can't be undone.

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

Flux starts Redis again with an empty volume. Volumes left over from an earlier deletion are
listed as `Released` by `sudo kubectl get pv`.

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

## Practising

[#23](https://github.com/KKogaa/extracto/issues/23) is a drill: a human releases a broken
storage-service on purpose, sees it fail and rolls back.
