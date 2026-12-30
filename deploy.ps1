# One-command go-live for a client on Fly.io (Windows PowerShell).
# Run from this folder:   .\deploy.ps1
# If Windows blocks it:   powershell -ExecutionPolicy Bypass -File .\deploy.ps1
$ErrorActionPreference = 'Continue'

$fly = (Get-Command fly -ErrorAction SilentlyContinue).Source
if (-not $fly) { $fly = (Get-Command flyctl -ErrorAction SilentlyContinue).Source }
if (-not $fly) { Write-Host "Install the Fly CLI first:  iwr https://fly.io/install.ps1 -useb | iex   (then close and reopen PowerShell)"; exit 1 }
& $fly auth whoami *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "Run 'fly auth login' first, then run this again."; exit 1 }

function Ask($q, $d) { $a = Read-Host "$q [$d]"; if ([string]::IsNullOrWhiteSpace($a)) { $d } else { $a.Trim() } }

Write-Host "== Client setup =="
$app = Ask 'App name (letters, numbers, dashes; becomes the web address)' 'my-inventory'
$business = Ask 'Business name shown in the app' 'My Store'
$prefix = Ask 'Code prefix on labels (2-4 letters)' 'INV'
$ownerEmail = Ask 'Owner login email' 'owner@example.com'
$rate = Ask 'Price per item sold ($)' '1'
$importRate = Ask 'Price per already-sold item brought in by file import ($, 0 = free)' '0'
$cap = Ask 'Cap per 2-week billing period ($, 0 = none)' '0'
$min = Ask 'Minimum per 2-week billing period ($, 0 = none)' '0'
$lw = Ask 'Label width in inches' '2.25'
$lh = Ask 'Label height in inches' '1.25'
$tax = Ask 'Sales tax rate in percent (0 = none; the owner can change it later)' '0'
Write-Host ""
Write-Host "Card payments are optional. Press Enter to skip any of these and add them later."
$stripeKey = Ask 'Stripe secret key (starts with sk_live_ or sk_test_, blank = skip)' ''
$stripeHook = ''
if ($stripeKey) { $stripeHook = Ask 'Stripe webhook signing secret (starts with whsec_, blank = skip)' '' }
$sqToken = Ask 'Square access token (blank = skip)' ''
$sqLoc = ''; $sqHook = ''; $sqEnv = ''
if ($sqToken) { $sqLoc = Ask 'Square location ID' ''; $sqHook = Ask 'Square webhook signature key (blank = skip)' ''; $sqEnv = Ask 'Square environment: production or sandbox' 'production' }
$region = Ask 'Fly region (lax = Los Angeles)' 'lax'
$tz = Ask 'Time zone' 'America/Los_Angeles'
$pass = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 18 | ForEach-Object { [char]$_ })

$toml = @"
app = '$app'
primary_region = '$region'

[build]

[env]
  PORT = '3000'
  TZ = '$tz'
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
"@
[System.IO.File]::WriteAllText((Join-Path (Get-Location) 'fly.toml'), $toml, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "== Creating app and disk =="
& $fly apps create $app
if ($LASTEXITCODE -ne 0) { Write-Host "(app may already exist, continuing)" }
$vols = & $fly volumes list --app $app 2>$null | Out-String
if ($vols -notmatch '\sdata\s') { & $fly volumes create data --size 1 --region $region --app $app --yes }

Write-Host "== Saving settings =="
& $fly secrets set --stage --app $app "BUSINESS_NAME=$business" "SKU_PREFIX=$prefix" "ADMIN_EMAIL=$ownerEmail" "ADMIN_PASSWORD=$pass" "RATE_PER_LOG=$rate" "IMPORT_RATE_PER_LOG=$importRate" "MONTHLY_CAP=$cap" "MONTHLY_MINIMUM=$min" "LABEL_WIDTH_IN=$lw" "LABEL_HEIGHT_IN=$lh" "COOKIE_SECURE=true" "TAX_RATE=$tax" "PUBLIC_URL=https://$app.fly.dev"
if ($stripeKey) { & $fly secrets set --stage --app $app "STRIPE_SECRET_KEY=$stripeKey" }
if ($stripeHook) { & $fly secrets set --stage --app $app "STRIPE_WEBHOOK_SECRET=$stripeHook" }
if ($sqToken) { & $fly secrets set --stage --app $app "SQUARE_ACCESS_TOKEN=$sqToken" "SQUARE_LOCATION_ID=$sqLoc" "SQUARE_ENV=$sqEnv" }
if ($sqHook) { & $fly secrets set --stage --app $app "SQUARE_WEBHOOK_SIGNATURE_KEY=$sqHook" }

Write-Host "== Deploying (one machine only: the database is a single file) =="
& $fly deploy --app $app --ha=false --yes --no-cache
& $fly scale count 1 --app $app --yes

$url = "https://$app.fly.dev"
Write-Host ""
Write-Host "Live:      $url"
Write-Host "Login:     $ownerEmail"
Write-Host "Password:  $pass     (send it privately; the owner should change it after first sign in)"
