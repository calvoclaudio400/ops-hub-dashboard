$ErrorActionPreference = 'Stop'

$opsHubDir = 'C:\Users\Administrator\.openclaw\workspace\ops-hub'
$nodeExe = 'C:\Program Files\nodejs\node.exe'
$serverScript = Join-Path $opsHubDir 'server.js'

$cloudflaredCandidates = @(
  'C:\Users\Administrator\.openclaw\workspace\tools\cloudflared-windows-amd64.exe',
  'C:\Users\Administrator\.openclaw\workspace\tools\cloudflared.exe'
)
$cloudflaredExe = $cloudflaredCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

$logDir = Join-Path $opsHubDir 'logs'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null

$serverOut = Join-Path $logDir 'ops-hub.out.log'
$serverErr = Join-Path $logDir 'ops-hub.err.log'
$tunnelOut = Join-Path $logDir 'cloudflared.out.log'
$tunnelErr = Join-Path $logDir 'cloudflared.err.log'

$serverListening = Get-NetTCPConnection -LocalPort 4312 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $serverListening) {
  Start-Process -FilePath $nodeExe `
    -ArgumentList ('"{0}"' -f $serverScript) `
    -WorkingDirectory $opsHubDir `
    -WindowStyle Hidden `
    -RedirectStandardOutput $serverOut `
    -RedirectStandardError $serverErr
}

if ($cloudflaredExe) {
  $existingTunnel = Get-CimInstance Win32_Process -Filter "name = '$([System.IO.Path]::GetFileName($cloudflaredExe))'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*tunnel --url http://127.0.0.1:4312*' } |
    Select-Object -First 1

  if (-not $existingTunnel) {
    Start-Process -FilePath $cloudflaredExe `
      -ArgumentList 'tunnel --url http://127.0.0.1:4312 --no-autoupdate' `
      -WorkingDirectory $opsHubDir `
      -WindowStyle Hidden `
      -RedirectStandardOutput $tunnelOut `
      -RedirectStandardError $tunnelErr
  }
}
