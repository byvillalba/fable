#!/usr/bin/env bash
# Deploys the current main branch of Fable to the hosting server.
#
# The server keeps its own clone of this repository. The script updates that
# clone, installs the production dependencies and restarts the service. Runtime
# data in bot/data and the local bot/.env stay untouched.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
config="$root/.deploy.env"

if [[ ! -f "$config" ]]; then
  echo "Missing $config. Copy .deploy.env.example to .deploy.env and fill it in." >&2
  exit 1
fi

# shellcheck disable=SC1090
set -a
. "$config"
set +a

: "${DEPLOY_HOST:?Set DEPLOY_HOST in .deploy.env}"
: "${DEPLOY_USER:?Set DEPLOY_USER in .deploy.env}"
: "${DEPLOY_PATH:?Set DEPLOY_PATH in .deploy.env}"
DEPLOY_PORT="${DEPLOY_PORT:-22}"
DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
DEPLOY_HEALTH_URL="${DEPLOY_HEALTH_URL:-http://127.0.0.1:3000/api/health}"
DEPLOY_SSH_KEY="${DEPLOY_SSH_KEY:-}"

# Every remote call uses the same options, including the key when one is set.
ssh_base=(-o BatchMode=yes -o StrictHostKeyChecking=accept-new)
if [[ -n "$DEPLOY_SSH_KEY" ]]; then
  key="${DEPLOY_SSH_KEY/#\~/$HOME}"
  ssh_base+=(-i "$key" -o IdentitiesOnly=yes)
fi

remote() {
  ssh -p "$DEPLOY_PORT" "${ssh_base[@]}" "$DEPLOY_USER@$DEPLOY_HOST" "$@"
}

cd "$root"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "The working tree is not clean. Commit or stash the changes first." >&2
  exit 1
fi

git fetch origin --prune
if [[ "$(git rev-parse HEAD)" != "$(git rev-parse "origin/$DEPLOY_BRANCH")" ]]; then
  echo "The local $DEPLOY_BRANCH is not the same as origin/$DEPLOY_BRANCH." >&2
  exit 1
fi

version="$(tr -d '[:space:]' < version.txt)"
echo "Deploying Fable $version ($(git rev-parse --short HEAD)) to $DEPLOY_USER@$DEPLOY_HOST."

remote bash -s -- "$DEPLOY_PATH" "$DEPLOY_BRANCH" <<'REMOTE'
set -euo pipefail
path="$1"
branch="$2"
cd "$path"
git fetch origin --prune
git checkout "$branch"
git reset --hard "origin/$branch"
cd bot
npm ci --omit=dev --no-audit --no-fund
REMOTE

if [[ -n "${DEPLOY_RESTART_COMMAND:-}" ]]; then
  remote "$DEPLOY_RESTART_COMMAND"
elif [[ -n "${DEPLOY_SERVICE:-}" ]]; then
  remote "sudo systemctl restart '$DEPLOY_SERVICE'"
else
  echo "Set DEPLOY_SERVICE (systemd) or DEPLOY_RESTART_COMMAND in .deploy.env." >&2
  exit 1
fi

echo "Waiting for $DEPLOY_HEALTH_URL ..."
for _ in $(seq 1 30); do
  if health="$(remote "curl -fsS '$DEPLOY_HEALTH_URL'")"; then
    echo "$health"
    if [[ "$health" == *"\"ready\":true"* && "$health" == *"\"version\":\"$version\""* ]]; then
      echo "Fable $version is live."
      exit 0
    fi
  fi
  sleep 2
done

echo "The server did not report Fable $version with ready:true." >&2
exit 1
