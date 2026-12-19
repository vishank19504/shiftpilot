#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

if [[ ! -f .env.deploy ]]; then
  public_url="$(tailscale status --json | python3 -c '
import json
import sys

status = json.load(sys.stdin)
host = (status.get("Self") or {}).get("DNSName", "").rstrip(".")
if status.get("BackendState") != "Running" or not host.endswith(".ts.net"):
    sys.exit("Sign in with tailscale up and enable MagicDNS before starting ShiftPilot.")
print("https://" + host)
')"
  jwt_secret="$(openssl rand -hex 32)"
  ai_token="$(openssl rand -hex 32)"
  admin_password="$(openssl rand -hex 24)"
  manager_password="$(openssl rand -hex 18)"
  worker_password="$(openssl rand -hex 18)"

  umask 077
  config="$(mktemp .env.deploy.XXXXXX)"
  trap 'rm -f -- "$config"' EXIT
  cat > "$config" <<EOF
SHIFT_PUBLIC_URL=$public_url
JWT_SECRET=$jwt_secret
AI_INTERNAL_TOKEN=$ai_token
SHIFT_ADMIN_PASSWORD=$admin_password
SHIFT_MANAGER_PASSWORD=$manager_password
SHIFT_WORKER_PASSWORD=$worker_password
EOF
  if ! ln -- "$config" .env.deploy && [[ ! -f .env.deploy ]]; then
    exit 1
  fi
  rm -f -- "$config"
  trap - EXIT
fi

sudo docker compose --env-file .env.deploy -p shiftpilot-cloud \
  -f docker-compose.yml -f deploy/compose.yml up -d --build

printf '\nManager email: manager@shiftpilot.dev\n'
sed -n 's/^SHIFT_MANAGER_PASSWORD=/Manager password: /p' .env.deploy
printf 'Worker email: vishank@shiftpilot.dev\n'
sed -n 's/^SHIFT_WORKER_PASSWORD=/Worker password: /p' .env.deploy
