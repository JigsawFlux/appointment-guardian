#!/usr/bin/env bash
set -euo pipefail

# When running ON the NUC: localhost:32000 (default)
# When running FROM a Mac: REGISTRY=192.168.1.80:32000 ./deploy.sh
REGISTRY="${REGISTRY:-localhost:32000}"
NAMESPACE="appointment-guardian"
NUC_IP="192.168.1.80"

log() { echo "[deploy] $*"; }

# Support both plain kubectl (Mac/configured context) and microk8s kubectl (NUC)
if command -v kubectl &>/dev/null; then
  K="kubectl"
elif command -v microk8s &>/dev/null; then
  K="microk8s kubectl"
else
  echo "[deploy] ERROR: neither kubectl nor microk8s found" >&2; exit 1
fi

# ── 1. Build images ───────────────────────────────────────────────────────────
log "Building backend..."
docker build -f Dockerfile.backend -t "${REGISTRY}/appointment-guardian-backend:latest" .

log "Building frontend..."
docker build -f Dockerfile.frontend -t "${REGISTRY}/appointment-guardian-frontend:latest" .

# ── 2. Push to NUC registry ───────────────────────────────────────────────────
log "Pushing to registry at ${REGISTRY}..."
docker push "${REGISTRY}/appointment-guardian-backend:latest"
docker push "${REGISTRY}/appointment-guardian-frontend:latest"

# ── 3. Ensure namespace ───────────────────────────────────────────────────────
if ! $K get namespace "${NAMESPACE}" &>/dev/null; then
  log "Creating namespace ${NAMESPACE}..."
  $K create namespace "${NAMESPACE}"
fi

# ── 4. Deploy HAPI FHIR (if not already running) ─────────────────────────────
if ! $K get deployment hapi-fhir -n "${NAMESPACE}" &>/dev/null; then
  log "Deploying HAPI FHIR..."
  $K apply -f k8s/hapi-fhir-deployment.yaml
  log "Waiting for HAPI FHIR to be ready (up to 3 min)..."
  $K rollout status deployment/hapi-fhir -n "${NAMESPACE}" --timeout=180s
fi

# ── 5. Apply all manifests ────────────────────────────────────────────────────
log "Applying manifests..."
$K apply -f k8s/appointment-guardian-deployment.yaml
$K apply -f k8s/appointment-guardian-frontend.yaml
$K apply -f k8s/appointment-guardian-ingress.yaml
$K apply -f k8s/n8n-stack.yaml

# ── 6. Rolling restart to pick up new images ─────────────────────────────────
log "Rolling restart..."
$K rollout restart deployment/appointment-guardian-api -n "${NAMESPACE}"
$K rollout restart deployment/appointment-guardian-frontend -n "${NAMESPACE}"

log "Waiting for rollout..."
$K rollout status deployment/appointment-guardian-api -n "${NAMESPACE}" --timeout=120s
$K rollout status deployment/appointment-guardian-frontend -n "${NAMESPACE}" --timeout=60s

log ""
log "✓ Deployed. Add to /etc/hosts on this machine:"
log "  ${NUC_IP}  guardian.local n8n.local"
log ""
log "Dashboard: http://guardian.local"
log "n8n:       http://n8n.local"
