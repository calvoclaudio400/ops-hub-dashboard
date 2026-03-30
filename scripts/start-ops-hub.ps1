$ErrorActionPreference = 'SilentlyContinue'
$opsHubDir = 'C:\openclaw-backup\workspace\ops-hub'
$caddyConfig = 'C:\Users\Administrator\.openclaw\workspace\Caddyfile.ops-hub'

# Start Ops Hub if not already listening
$listening = netstat -ano | Select-String ':4312' | Select-String 'LISTENING'
if (-not $listening) {
  Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' -ArgumentList 'server.js' -WorkingDirectory $opsHubDir -WindowStyle Hidden
}

# Ensure Caddy is running and config is loaded
$hasCaddy = Get-Process -Name caddy -ErrorAction SilentlyContinue
if (-not $hasCaddy) {
  Start-Process -FilePath 'C:\Users\Administrator\AppData\Local\Microsoft\WinGet\Links\caddy.exe' -ArgumentList "start --config `"$caddyConfig`"" -WindowStyle Hidden
} else {
  & 'C:\Users\Administrator\AppData\Local\Microsoft\WinGet\Links\caddy.exe' reload --config "$caddyConfig" | Out-Null
}
