#!/usr/bin/env bash
# Download the manual TLE upgrade and per-user function limits, then rebuild SatPass.
# Builds both images before either live container is stopped.
set -euo pipefail

dir="${SATPASS_SRC:-$HOME/satpass-src/EarthVision_Enterprise-baaef454a5a3f64b5a91911202142103b1ca50c0}"
repo="techadv50-boop/EarthVision_Enterprise"
ref="cursor/satpass-manual-tle-restrict-ef9e"
sha=$(curl -fsSL "https://api.github.com/repos/${repo}/commits/${ref}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["sha"])')
if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Could not resolve the SatPass source revision." >&2
  exit 1
fi
echo "Using source revision $sha"
base="https://raw.githubusercontent.com/techadv50-boop/EarthVision_Enterprise/${sha}"

if [[ ! -d "$dir/frontend" || ! -d "$dir/backend" || ! -d "$dir/docker" ]]; then
  echo "SatPass source folder is missing: $dir" >&2
  exit 1
fi

fetch() {
  local rel="$1"
  local dest="$dir/$rel"
  mkdir -p "$(dirname "$dest")"
  curl -fsSL "$base/$rel" -o "$dest"
  if [[ ! -s "$dest" ]]; then
    echo "Download was empty: $rel" >&2
    exit 1
  fi
  echo "updated $rel"
}

fetch backend/app/models/user.py
fetch backend/app/database/session.py
fetch backend/app/schemas/auth.py
fetch backend/app/schemas/admin.py
fetch backend/app/routers/auth.py
fetch backend/app/routers/admin.py
fetch frontend/src/store/authStore.ts
fetch frontend/src/satpass/features.ts
fetch frontend/src/satpass/SatPassPage.tsx
fetch frontend/src/satpass/SatPassUsersModal.tsx
fetch frontend/src/satpass/PredictView.tsx
fetch frontend/src/satpass/WatchView.tsx
fetch frontend/src/satpass/HistoryView.tsx
fetch frontend/src/satpass/HistoryMap.tsx
fetch frontend/src/satpass/ImageryView.tsx
fetch frontend/src/satpass/imagery/footprints.ts
fetch frontend/src/satpass/imagery/schedule.ts
fetch frontend/src/satpass/predict/tleAge.ts
fetch frontend/src/satpass/watch/catalog.ts

grep -q "blocked_features" "$dir/backend/app/models/user.py"
grep -q "Press Upgrade TLEs to download the active catalog" "$dir/frontend/src/satpass/watch/catalog.ts"
grep -q "Save function limits" "$dir/frontend/src/satpass/SatPassUsersModal.tsx"
grep -q "estimationEnabled" "$dir/frontend/src/satpass/PredictView.tsx"
grep -q "viewer.isDestroyed()" "$dir/frontend/src/satpass/HistoryMap.tsx"
grep -q "imaging?: boolean" "$dir/frontend/src/satpass/imagery/footprints.ts"
grep -q "stillImaging" "$dir/frontend/src/satpass/ImageryView.tsx"

echo "Building backend image"
sudo docker build -t prod-satpass-backend:new -f "$dir/docker/Dockerfile.backend" "$dir"

echo "Building frontend image"
sudo docker build -t prod-satpass-frontend:new -f "$dir/docker/Dockerfile.frontend" "$dir"

if [[ ! -f "$HOME/satpass-backend.env" ]]; then
  sudo docker inspect prod-satpass-backend-1 > "$HOME/satpass-backend-inspect.json"
  python3 -c 'import json,os; info=json.load(open(os.path.expanduser("~/satpass-backend-inspect.json")))[0]; open(os.path.expanduser("~/satpass-backend.env"),"w").write("\n".join(info["Config"]["Env"])+"\n")'
fi

restore_backend() {
  if sudo docker ps -a --format '{{.Names}}' | grep -qx prod-satpass-backend-1-prev; then
    sudo docker rm -f prod-satpass-backend-1 >/dev/null 2>&1 || true
    sudo docker rename prod-satpass-backend-1-prev prod-satpass-backend-1
    sudo docker start prod-satpass-backend-1
  fi
}

restore_frontend() {
  if sudo docker ps -a --format '{{.Names}}' | grep -qx prod-satpass-frontend-1-prev; then
    sudo docker rm -f prod-satpass-frontend-1 >/dev/null 2>&1 || true
    sudo docker rename prod-satpass-frontend-1-prev prod-satpass-frontend-1
    sudo docker start prod-satpass-frontend-1
  fi
}

echo "Replacing backend"
sudo docker rm -f prod-satpass-backend-1-prev >/dev/null 2>&1 || true
sudo docker stop prod-satpass-backend-1
sudo docker rename prod-satpass-backend-1 prod-satpass-backend-1-prev
if ! sudo docker run -d --name prod-satpass-backend-1 --network prod-satpass-net --network-alias backend --restart unless-stopped --env-file "$HOME/satpass-backend.env" -v prod_satpass_logs:/app/logs -v prod_satpass_cache:/app/cache -v prod_satpass_uploads:/app/uploads prod-satpass-backend:new; then
  restore_backend
  exit 1
fi

backend_ok=0
for _ in $(seq 1 30); do
  if sudo docker logs prod-satpass-backend-1 2>&1 | grep -q "Application startup complete"; then
    backend_ok=1
    break
  fi
  sleep 1
done
if [[ "$backend_ok" -ne 1 ]]; then
  echo "Backend did not start. Restoring the previous backend." >&2
  sudo docker logs --tail 40 prod-satpass-backend-1 >&2 || true
  restore_backend
  exit 1
fi

echo "Replacing frontend"
net=$(sudo docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' prod-satpass-frontend-1)
sudo docker rm -f prod-satpass-frontend-1-prev >/dev/null 2>&1 || true
sudo docker stop prod-satpass-frontend-1
sudo docker rename prod-satpass-frontend-1 prod-satpass-frontend-1-prev
if ! sudo docker run -d --name prod-satpass-frontend-1 --network "$net" -p 127.0.0.1:19305:80 prod-satpass-frontend:new; then
  restore_frontend
  exit 1
fi

health=""
for _ in $(seq 1 20); do
  health=$(curl -s -m 8 -o /dev/null -w '%{http_code}' http://127.0.0.1:19305/api/health || true)
  if [[ "$health" == "200" ]]; then
    break
  fi
  sleep 1
done
if [[ "$health" != "200" ]]; then
  echo "Health check failed with HTTP ${health:-none}. Restoring the previous frontend." >&2
  restore_frontend
  exit 1
fi

echo "Deploy finished. Health check returned 200."
sudo docker ps --filter name=prod-satpass --format '{{.Names}} {{.Image}} {{.Status}}'
