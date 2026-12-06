$port = if ($env:GROK_GATEWAY_PORT) { [int]$env:GROK_GATEWAY_PORT } else { 8788 }
$running = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($running) { exit 0 }

$node = if ($env:GROK_GATEWAY_NODE) { $env:GROK_GATEWAY_NODE } else { 'node' }
$root = Split-Path -Parent $PSScriptRoot
$script = Join-Path $root 'server.mjs'
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Start-Process -FilePath $node -ArgumentList "`"$script`"" -WorkingDirectory $root -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $logDir 'gateway.log') `
  -RedirectStandardError (Join-Path $logDir 'gateway.err.log')
