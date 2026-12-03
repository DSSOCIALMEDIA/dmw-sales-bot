# DMW Sales Bot: waits for the ngrok address, saves it for the API and shows it.
param([string]$Root)
$out = Join-Path $Root '.tunnel-url'
$url = $null
for ($i = 0; $i -lt 60 -and -not $url; $i++) {
  Start-Sleep -Seconds 2
  try {
    $data = Invoke-RestMethod -UseBasicParsing -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 3
    $https = $data.tunnels | Where-Object { $_.public_url -like 'https://*' } | Select-Object -First 1
    if ($https) { $url = $https.public_url.TrimEnd('/') }
  } catch { }
}
if (-not $url) {
  Write-Host ''
  Write-Host 'The ngrok address did not appear. Check the "DMW Tunnel" window for an error and send a screenshot.' -ForegroundColor Red
  Write-Host 'If it says the authtoken is wrong, delete tools\ngrok-ready.txt and run start-live again.'
  exit 1
}
Set-Content -Path $out -Value $url -NoNewline -Encoding ascii
Write-Host 'Tunnel ready. Waiting for the API to start...'
$ok = $false
for ($i = 0; $i -lt 120; $i++) {
  try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://localhost:3000/api/health' -TimeoutSec 3; if ($r.StatusCode -eq 200) { $ok = $true; break } } catch { }
  Start-Sleep -Seconds 2
}
if (-not $ok) {
  Write-Host 'The API did not start. Check the "DMW API" window for an error and send a screenshot.' -ForegroundColor Red
}
try { Set-Clipboard -Value $url } catch { }
Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host ' Your bot is online at:' -ForegroundColor Green
Write-Host " $url" -ForegroundColor Yellow
Write-Host ' (copied, press Ctrl + V to paste it anywhere)' -ForegroundColor Green
Write-Host '============================================================' -ForegroundColor Green
Write-Host ''
Write-Host 'Webhook addresses for Meta and Shopify:'
Write-Host " WhatsApp:  $url/api/webhooks/whatsapp"
Write-Host " Instagram: $url/api/webhooks/instagram"
Write-Host " Messenger: $url/api/webhooks/messenger"
Write-Host " Shopify:   $url/api/webhooks/shopify"
Write-Host ''
Write-Host 'This ngrok address stays the same every time. Set the webhooks once.'
Start-Process $url
