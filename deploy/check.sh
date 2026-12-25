#!/usr/bin/env bash
set -euo pipefail

rendered=$(kustomize build "$(dirname "$0")/pi")
bootstrap=$(kustomize build "$(dirname "$0")/bootstrap")

if grep -qx 'kind: Secret' <<<"$bootstrap"; then
  echo 'deploy/bootstrap: Secret is not allowed' >&2
  exit 1
fi

python3 -c '
import re
import sys
import yaml

URI_WITH_PASSWORD = re.compile(r"mongodb(\+srv)?://[^/@\s]*:(?!\$\()[^/@\s]+@")
MONGODB_CREDENTIALS = ("MONGO_INITDB_ROOT_USERNAME", "MONGO_INITDB_ROOT_PASSWORD")


def pod_specs(node):
    if isinstance(node, dict) and "containers" in node:
        yield node
        return
    if isinstance(node, dict):
        node = list(node.values())
    for child in node if isinstance(node, list) else []:
        yield from pod_specs(child)


def has_fixed_tag(image):
    tag = image.rpartition("/")[2].partition("@")[0].partition(":")[2]
    return tag not in ("", "latest")


def strings(node):
    if isinstance(node, str):
        yield node
        return
    if isinstance(node, dict):
        node = list(node.values())
    for child in node if isinstance(node, list) else []:
        yield from strings(child)


def password_problems(resource):
    if any(URI_WITH_PASSWORD.search(text) for text in strings(resource)):
        yield "a MongoDB address must not hold a password"
    if resource["kind"] == "ConfigMap" and any("PASSWORD" in key.upper() for key in resource.get("data") or {}):
        yield "must not hold a password"
    for pod in pod_specs(resource):
        for container in (pod.get("initContainers") or []) + pod["containers"]:
            for env in container.get("env") or []:
                if "PASSWORD" in env["name"].upper() and "value" in env:
                    yield env["name"] + " must come from a secret"


def exposure_problems(resource):
    if resource["kind"] == "Service":
        spec = resource["spec"]
        if spec.get("type", "ClusterIP") != "ClusterIP" or spec.get("externalIPs"):
            yield "must be reachable only inside the cluster"
    for pod in pod_specs(resource):
        ports = [port for container in pod["containers"] for port in container.get("ports") or []]
        if pod.get("hostNetwork") or any("hostPort" in port for port in ports):
            yield "must not open a port on the node"


def mongodb_problems(pod):
    for container in pod["containers"]:
        env = {entry["name"]: entry for entry in container.get("env") or []}
        for name in MONGODB_CREDENTIALS:
            ref = ((env.get(name) or {}).get("valueFrom") or {}).get("secretKeyRef") or {}
            if ref.get("name") != "mongodb-secret" or ref.get("optional"):
                yield f"{name} must come from mongodb-secret and be required"


def pod_problems(pod):
    if (pod.get("nodeSelector") or {}).get("kubernetes.io/hostname") != "raspberrypi":
        yield "is not pinned to the node raspberrypi"
    for container in (pod.get("initContainers") or []) + pod["containers"]:
        image = container.get("image", "")
        if not has_fixed_tag(image):
            yield f"image \"{image}\" needs a tag other than latest"


def secret_and_exposure_problems(resource):
    yield from password_problems(resource)
    yield from exposure_problems(resource)


def problems(resource):
    kind, name = resource["kind"], resource["metadata"]["name"]
    if kind in ("Secret", "Ingress", "Namespace"):
        yield f"{kind}/{name}: {kind} is not allowed"
    yield from (f"{kind}/{name}: {problem}" for problem in secret_and_exposure_problems(resource))
    for pod in pod_specs(resource):
        if (kind, name) == ("StatefulSet", "mongodb"):
            yield from (f"{kind}/{name}: {problem}" for problem in mongodb_problems(pod))
        if name == "extracto-scheduler" and resource["spec"].get("replicas") != 0:
            yield f"{kind}/{name}: must have 0 replicas"
        yield from (f"{kind}/{name}: {problem}" for problem in pod_problems(pod))


resources = [resource for resource in yaml.safe_load_all(sys.stdin) if resource]
found = [problem for resource in resources for problem in problems(resource)]
names = [(r["kind"], r["metadata"]["name"]) for r in resources]
for kind, name in (("Deployment", "extracto-scheduler"), ("StatefulSet", "mongodb")):
    if (kind, name) not in names:
        found.append(f"{kind}/{name}: not found")
for resource in yaml.safe_load_all(sys.argv[1]):
    if resource:
        kind, name = resource["kind"], resource["metadata"]["name"]
        found.extend(f"deploy/bootstrap {kind}/{name}: {problem}" for problem in secret_and_exposure_problems(resource))
if found:
    sys.exit("\n".join(found))
print(f"{len(resources)} resources checked")
' "$bootstrap" <<<"$rendered"
