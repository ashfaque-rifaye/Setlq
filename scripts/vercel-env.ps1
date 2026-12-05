# Copies Setlq's settings from .env (and the Vercel webhook secret from .env.vercel) into the
# Vercel project's Production environment, then redeploys. Values are never printed.
# Run from the project folder:  powershell -ExecutionPolicy Bypass -File scripts\vercel-env.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

function Read-EnvFile($file) {
  $map = @{}
  if (Test-Path $file) {
    foreach ($line in Get-Content $file) {
      if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$') {
        $map[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
      }
    }
  }
  return $map
}

$local = Read-EnvFile '.env'
$vercel = Read-EnvFile '.env.vercel'

# What the live site needs. The webhook secret must be the one for the Vercel endpoint, not the tunnel's.
$values = [ordered]@{
  STRIPE_SECRET_KEY      = $local['STRIPE_SECRET_KEY']
  STRIPE_PUBLISHABLE_KEY = $local['STRIPE_PUBLISHABLE_KEY']
  STRIPE_WEBHOOK_SECRET  = $vercel['STRIPE_WEBHOOK_SECRET']
  TURSO_DATABASE_URL     = $local['TURSO_DATABASE_URL']
  TURSO_AUTH_TOKEN       = $local['TURSO_AUTH_TOKEN']
  GOOGLE_CLOUD_PROJECT   = $local['GOOGLE_CLOUD_PROJECT']
  GEMINI_MODEL           = $local['GEMINI_MODEL']
  APP_URL                = 'https://setlq.vercel.app'
}
# Optional: Gemini on Vercel needs a service-account JSON (one line) in .env as GOOGLE_SERVICE_ACCOUNT_JSON.
if ($local['GOOGLE_SERVICE_ACCOUNT_JSON']) { $values['GOOGLE_SERVICE_ACCOUNT_JSON'] = $local['GOOGLE_SERVICE_ACCOUNT_JSON'] }

if ($values['STRIPE_SECRET_KEY'] -notlike 'sk_test_*') { throw 'STRIPE_SECRET_KEY in .env must be a sandbox key (sk_test_...).' }

$tmp = New-TemporaryFile
try {
  foreach ($name in $values.Keys) {
    $value = $values[$name]
    if (-not $value) { Write-Host "skip  $name (not set locally)"; continue }
    # Write without a trailing newline, then feed it to the Vercel CLI on stdin.
    [System.IO.File]::WriteAllText($tmp.FullName, $value)
    cmd /c "vercel env rm $name production --yes >nul 2>nul"
    cmd /c "vercel env add $name production < `"$($tmp.FullName)`" >nul"
    if ($LASTEXITCODE -ne 0) { throw "Could not add $name" }
    Write-Host "set   $name"
  }
} finally {
  Remove-Item $tmp.FullName -Force -ErrorAction SilentlyContinue
}

Write-Host 'Deploying to production...'
vercel deploy --prod --yes
