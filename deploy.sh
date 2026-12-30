#!/usr/bin/env bash
# One-command go-live for a client on Fly.io.
# Usage:  ./deploy.sh            (asks a few questions, then deploys)
# Needs:  the Fly CLI (https://fly.io/docs/flyctl/install/) and `fly auth login` done once.
set -euo pipefail

FLY="$(command -v fly || command -v flyctl || true)"
[ -n "$FLY" ] || { echo "Install the Fly CLI first: https://fly.io/docs/flyctl/install/"; exit 1; }
"$FLY" auth whoami >/dev/null 2>&1 || { echo "Run '$FLY auth login' first, then run this again."; exit 1; }

ask() { # ask "Question" "default" -> echoes answer
  local a; read -r -p "$1 [$2]: " a; echo "${a:-$2}"
}

echo "== Client setup =="
APP="$(ask 'App name (letters, numbers, dashes; becomes the web address)' 'my-inventory')"
BUSINESS="$(ask 'Business name shown in the app' 'My Store')"
PREFIX="$(ask 'Code prefix on labels (2-4 letters)' 'INV')"
OWNER_EMAIL="$(ask 'Owner login email' 'owner@example.com')"
RATE="$(ask 'Price per item sold ($)' '1')"
IMPORT_RATE="$(ask 'Price per already-sold item brought in by file import ($, 0 = free)' "0")"
CAP="$(ask 'Cap per 2-week billing period ($, 0 = none)' '0')"
MIN="$(ask 'Minimum per 2-week billing period ($, 0 = none)' '0')"
LW="$(ask 'Label width in inches' '2.25')"
LH="$(ask 'Label height in inches' '1.25')"
TAX="$(ask 'Sales tax rate in percent (0 = none; the owner can change it later)' '0')"
echo "Card payments are optional. Press Enter to skip any of these and add them later."
STRIPE_KEY="$(ask 'Stripe secret key (sk_live_ or sk_test_, blank = skip)' '')"
STRIPE_HOOK=""; [ -n "$STRIPE_KEY" ] && STRIPE_HOOK="$(ask 'Stripe webhook signing secret (whsec_, blank = skip)' '')"
SQ_TOKEN="$(ask 'Square access token (blank = skip)' '')"
SQ_LOC=""; SQ_HOOK=""; SQ_ENV=""
if [ -n "$SQ_TOKEN" ]; then SQ_LOC="$(ask 'Square location ID' '')"; SQ_HOOK="$(ask 'Square webhook signature key (blank = skip)' '')"; SQ_ENV="$(ask 'Square environment: production or sandbox' 'production')"; fi
REGION="$(ask 'Fly region (lax = Los Angeles)' 'lax')"
TZONE="$(ask 'Time zone' 'America/Los_Angeles')"
PASS="$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | cut -c1-18)"

cat > fly.toml <<TOML
app = '$APP'
primary_region = '$REGION'

[build]

[env]
  PORT = '3000'
  TZ = '$TZONE'
  DB_PATH = '/data/inventory.db'

[[mounts]]
  source = 'data'
  destination = '/data'

[http_service]
  internal_port = 3000
  force_https = true
  auto_stop_machines = 'off'
  auto_start_machines = false
  min_machines_running = 1

  [[http_service.checks]]
    grace_period = '10s'
    interval = '30s'
    method = 'GET'
    path = '/healthz'
    timeout = '5s'

[[vm]]
  memory = '512mb'
  cpu_kind = 'shared'
  cpus = 1
TOML

echo "== Creating app and disk =="
"$FLY" apps create "$APP" || echo "(app already exists, continuing)"
"$FLY" volumes list --app "$APP" 2>/dev/null | grep -q ' data ' || "$FLY" volumes create data --size 1 --region "$REGION" --app "$APP" --yes

echo "== Saving settings =="
"$FLY" secrets set --stage --app "$APP" \
  BUSINESS_NAME="$BUSINESS" SKU_PREFIX="$PREFIX" ADMIN_EMAIL="$OWNER_EMAIL" ADMIN_PASSWORD="$PASS" \
  RATE_PER_LOG="$RATE" IMPORT_RATE_PER_LOG="$IMPORT_RATE" MONTHLY_CAP="$CAP" MONTHLY_MINIMUM="$MIN" \
  LABEL_WIDTH_IN="$LW" LABEL_HEIGHT_IN="$LH" COOKIE_SECURE=true TAX_RATE="$TAX" PUBLIC_URL="https://$APP.fly.dev"
[ -n "$STRIPE_KEY" ] && "$FLY" secrets set --stage --app "$APP" STRIPE_SECRET_KEY="$STRIPE_KEY"
[ -n "$STRIPE_HOOK" ] && "$FLY" secrets set --stage --app "$APP" STRIPE_WEBHOOK_SECRET="$STRIPE_HOOK"
[ -n "$SQ_TOKEN" ] && "$FLY" secrets set --stage --app "$APP" SQUARE_ACCESS_TOKEN="$SQ_TOKEN" SQUARE_LOCATION_ID="$SQ_LOC" SQUARE_ENV="$SQ_ENV"
[ -n "$SQ_HOOK" ] && "$FLY" secrets set --stage --app "$APP" SQUARE_WEBHOOK_SIGNATURE_KEY="$SQ_HOOK"
true

echo "== Deploying (one machine only: the database is a single file) =="
"$FLY" deploy --app "$APP" --ha=false --yes --no-cache
"$FLY" scale count 1 --app "$APP" --yes

URL="https://$APP.fly.dev"
echo
echo "Live:      $URL"
echo "Login:     $OWNER_EMAIL"
echo "Password:  $PASS     (send it privately; the owner should change it after first sign in)"
echo "Health:    $(curl -fsS "$URL/healthz" 2>/dev/null || echo 'not responding yet, wait a minute and open the link')"
