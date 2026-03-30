$ErrorActionPreference = 'SilentlyContinue'

$opsTask = 'OpenClaw-OpsHub'
$caddyTask = 'OpenClaw-Caddy-Lewch'
$domain = 'https://lewch.duckdns.org/'
$logFile = 'C:\Users\Administrator\.openclaw\workspace\ops-hub\watchdog.log'
$logMaxBytes = 1MB
$logKeepFiles = 5

function RotateLogIfNeeded() {
  if (-not (Test-Path $logFile)) { return }
  try {
    $item = Get-Item $logFile
    if ($item.Length -lt $logMaxBytes) { return }

    for ($i = $logKeepFiles - 1; $i -ge 1; $i--) {
      $older = "$logFile.$i"
      $newer = "$logFile." + ($i + 1)
      if (Test-Path $older) {
        Move-Item -Force $older $newer
      }
    }

    Move-Item -Force $logFile "$logFile.1"
  } catch {}
}

function LogMsg($msg) {
  RotateLogIfNeeded
  $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  Add-Content -Path $logFile -Value "[$ts] $msg"
}

function IsPortListening([int]$port) {
  $conn = Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -eq $port } | Select-Object -First 1
  return $null -ne $conn
}

$healed = $false

if (-not (IsPortListening 4312)) {
  schtasks /Run /TN $opsTask | Out-Null
  LogMsg "4312 down -> started task: $opsTask"
  $healed = $true
}

if (-not (IsPortListening 443)) {
  schtasks /Run /TN $caddyTask | Out-Null
  LogMsg "443 down -> started task: $caddyTask"
  $healed = $true
}

if (-not $healed) {
  try {
    $resp = Invoke-WebRequest -Uri $domain -Method Head -TimeoutSec 8
    if ($resp.StatusCode -lt 200 -or $resp.StatusCode -ge 400) {
      schtasks /Run /TN $caddyTask | Out-Null
      LogMsg "domain HEAD returned $($resp.StatusCode) -> restarted caddy task"
    }
  } catch {
    schtasks /Run /TN $caddyTask | Out-Null
    LogMsg "domain check failed -> restarted caddy task"
  }
}
