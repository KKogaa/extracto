#!/usr/bin/env bash
set -euo pipefail

rendered=$(kustomize build "$(dirname "$0")/pi")
bootstrap=$(kustomize build "$(dirname "$0")/bootstrap")

if grep -qx 'kind: Secret' <<<"$bootstrap"; then
  echo 'deploy/bootstrap: Secret is not allowed' >&2
  exit 1
fi

python3 -c '
import sys
import yaml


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


def pod_problems(pod):
    if (pod.get("nodeSelector") or {}).get("kubernetes.io/hostname") != "raspberrypi":
        yield "is not pinned to the node raspberrypi"
    for container in (pod.get("initContainers") or []) + pod["containers"]:
        image = container.get("image", "")
        if not has_fixed_tag(image):
            yield f"image \"{image}\" needs a tag other than latest"


def problems(resource):
    kind, name = resource["kind"], resource["metadata"]["name"]
    if kind in ("Secret", "Ingress", "Namespace"):
        yield f"{kind}/{name}: {kind} is not allowed"
    for pod in pod_specs(resource):
        if name == "extracto-scheduler" and resource["spec"].get("replicas") != 0:
            yield f"{kind}/{name}: must have 0 replicas"
        yield from (f"{kind}/{name}: {problem}" for problem in pod_problems(pod))


resources = [resource for resource in yaml.safe_load_all(sys.stdin) if resource]
found = [problem for resource in resources for problem in problems(resource)]
if ("Deployment", "extracto-scheduler") not in [(r["kind"], r["metadata"]["name"]) for r in resources]:
    found.append("Deployment/extracto-scheduler: not found")
if found:
    sys.exit("\n".join(found))
print(f"{len(resources)} resources checked")
' <<<"$rendered"
