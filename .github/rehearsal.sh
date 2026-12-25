#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
ks=kustomization.kustomize.toolkit.fluxcd.io/extracto

block() {
  python3 -c '
import re, sys
text = open(sys.argv[1]).read()
section = re.split(r"^#{2,3} ", text, flags=re.M)
body = next(s for s in section if s.startswith(sys.argv[2]))
print(re.findall(r"```bash\n(.*?)```", body, flags=re.S)[int(sys.argv[3])])
' "$root/docs/DEPLOY.md" "$1" "$2" >"$RUNNER_TEMP/block.sh"
  echo "::group::GUIDE $1 [$2]"; cat "$RUNNER_TEMP/block.sh"; echo "--- output"
  bash -euo pipefail "$RUNNER_TEMP/block.sh"
  echo "::endgroup::"
}
say() { echo; echo "=== $(date -u +%T) $*"; }
dump() { sudo kubectl get pods -A -o wide; sudo kubectl -n extracto describe "$ks" | tail -40; sudo kubectl -n extracto get events --sort-by=.lastTimestamp | tail -40; cat "$RUNNER_TEMP/github.log" || true; }
trap dump ERR

say "k3s 1.34.5"
curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION=v1.34.5+k3s1 sh -s - --node-name raspberrypi --disable traefik
sleep 20
sudo kubectl wait --for=condition=Ready node/raspberrypi --timeout=3m
sudo kubectl get node raspberrypi --show-labels
block '1. Check the cluster' 0
block '1. Check the cluster' 1

say "stand-in database (libsql server, invented, in the cluster)"
sudo kubectl run sqld --image=ghcr.io/tursodatabase/libsql-server:latest --port=8080
sudo kubectl expose pod sqld --port=8080
sudo kubectl wait --for=condition=Ready pod/sqld --timeout=5m
sudo kubectl port-forward svc/sqld 8080:8080 >/dev/null &
sleep 3
(cd services/storage-service && npm ci --silent && TURSO_DATABASE_URL=http://127.0.0.1:8080 TURSO_AUTH_TOKEN=unused npm run migrate -- --remote)

(cat "$root/.github/fake-github.py") >"$RUNNER_TEMP/fake.py"
python3 "$RUNNER_TEMP/fake.py" "$RUNNER_TEMP/github.log" &
touch "$RUNNER_TEMP/github.log"

say "guide steps 2-7, without github-status"
block '2. Install Flux' 0
flux_dir=$(ls -dt /tmp/tmp.*/ | head -1); ls "$flux_dir"
cd "$flux_dir"; block '2. Install Flux' 1; cd "$root"
ln -sfn "$root" ~/extracto
block '4. Create the namespace' 0
printf 'http://sqld.default.svc.cluster.local:8080\nunused\n' >"$RUNNER_TEMP/in"
block '5. Create' 0 <"$RUNNER_TEMP/in"
start=$(date +%s)
sudo kubectl apply -k deploy/bootstrap
say "apply it a second time: nothing may change"
sudo kubectl apply -k deploy/bootstrap
sudo kubectl -n extracto wait "$ks" --for=condition=Ready --timeout=15m
say "PROOF: healthy after $(($(date +%s) - start))s, github-status missing:"
sudo kubectl -n extracto get secrets
sudo kubectl -n extracto get events | grep -i NotificationDispatchFailed || echo 'no dispatch-failed event'
timeout 5 sudo flux get kustomizations -n extracto --watch --kubeconfig $KUBECONFIG || true
block '8. Check the result' 0
block '8. Check the result' 1 | tee "$RUNNER_TEMP/403"
grep -q '^HTTP/1.1 403' "$RUNNER_TEMP/403"
test -z "$(sudo kubectl -n extracto get pods -l app=extracto-scheduler -o name)"
sudo kubectl -n extracto get statefulset,pvc; sudo kubectl get pv
sudo kubectl -n extracto logs deployment/extracto-storage-service | tail -5
sudo kubectl -n extracto logs deployment/extracto-spider-worker | tail -5

say "PROOF: flux-deployer rights"
as=(--as=system:serviceaccount:extracto:flux-deployer)
sudo kubectl auth can-i --list -n extracto "${as[@]}"
for denied in 'get secrets -n extracto' 'create secrets -n extracto' 'create pods -n extracto' \
  'patch kustomizations.kustomize.toolkit.fluxcd.io -n extracto' 'patch gitrepositories.source.toolkit.fluxcd.io -n extracto' \
  'create roles.rbac.authorization.k8s.io -n extracto' 'create ingresses.networking.k8s.io -n extracto' \
  'create deployments.apps -n default' 'get nodes' 'create namespaces' 'create storageclasses.storage.k8s.io'; do
  answer=$(sudo kubectl auth can-i $denied "${as[@]}" 2>/dev/null || true)
  echo "$denied: $answer"; test "$answer" = no
done

say "github-status added later, status goes to a stand-in GitHub"
printf 'invented\n' >"$RUNNER_TEMP/in"
block '6. Create' 0 <"$RUNNER_TEMP/in"
ip=$(sudo kubectl get node raspberrypi -o jsonpath='{.status.addresses[?(@.type=="InternalIP")].address}')
sudo kubectl -n extracto patch provider github --type=merge -p "{\"spec\":{\"address\":\"http://$ip:9999/KKogaa/extracto\"}}"
sha=$(git ls-remote https://github.com/KKogaa/extracto refs/heads/deploy | cut -f1)
echo "deploy is $sha; waiting for the next regular check, no manual reconcile"
for _ in $(seq 80); do grep -q "$sha success" "$RUNNER_TEMP/github.log" && break; sleep 10; done
cat "$RUNNER_TEMP/github.log"; grep -q "$sha success" "$RUNNER_TEMP/github.log"

say "bad release: fetch-api and storage-service exit at start"
old=$(sudo kubectl -n extracto get pods -l app=extracto-fetch-api -o name)
sudo kubectl -n extracto patch "$ks" --type=merge -p '{"spec":{"patches":[{"target":{"kind":"Deployment","name":"extracto-(fetch-api|storage-service)"},"patch":"- op: add\n  path: /spec/template/spec/containers/0/command\n  value: [\"false\"]"}]}}'
for _ in $(seq 60); do grep -q "$sha failure" "$RUNNER_TEMP/github.log" && break; sleep 10; done
cat "$RUNNER_TEMP/github.log"; grep -q "$sha failure" "$RUNNER_TEMP/github.log"
sudo kubectl -n extracto get pods
echo "old fetch-api pod: $old"; sudo kubectl -n extracto wait "$old" --for=condition=Ready --timeout=5s
block 'Seeing a bad release' 0 || true

say "good release again"
sudo kubectl -n extracto patch "$ks" --type=merge -p '{"spec":{"patches":null}}'
sleep 5
for _ in $(seq 90); do tail -1 "$RUNNER_TEMP/github.log" | grep -q "$sha success" && break; sleep 10; done
cat "$RUNNER_TEMP/github.log"; tail -1 "$RUNNER_TEMP/github.log" | grep -q success

say "permission records"
echo '[]' >"$RUNNER_TEMP/permissions.json"
cd "$RUNNER_TEMP"; block 'Adding permission records' 0; cd "$root"

say "delete the Redis data"
{ python3 - "$root/docs/DEPLOY.md" <<'PY'
import re, sys
body = open(sys.argv[1]).read().split("## Deleting data on purpose")[1].split("\n## ")[0]
print("\n".join(re.findall(r"```bash\n(.*?)```", body, flags=re.S)))
PY
} >"$RUNNER_TEMP/delete.sh"
sudo ls /var/lib/rancher/k3s/storage
bash -euxo pipefail "$RUNNER_TEMP/delete.sh"
sleep 60
sudo kubectl -n extracto wait pod/redis-0 --for=condition=Ready --timeout=5m
sudo kubectl get pv; sudo ls /var/lib/rancher/k3s/storage

say "deleting the namespace keeps the volume"
sudo kubectl delete namespace extracto --timeout=5m
sudo kubectl get pv; sudo ls /var/lib/rancher/k3s/storage
test -n "$(sudo ls /var/lib/rancher/k3s/storage)"
say "ALL DONE"
