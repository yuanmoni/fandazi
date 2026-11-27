<#
  饭搭子 E2E 一键运行脚本（Windows）
  ------------------------------------------------------------
  作用：
    1. 如 4173 端口没有本地静态服务器，则启动 scripts/serve.mjs
    2. 启动无头 Edge 并开启 CDP
    3. 依次运行 tests/e2e/auth-smoke.mjs 与 tests/e2e/full.mjs
  用法：
    pwsh -File scripts/test-e2e.ps1
    pwsh -File scripts/test-e2e.ps1 -Port 9232 -HttpPort 4173
  依赖：已执行 pnpm install；本机安装 Microsoft Edge。
#>
param(
  [int]$Port = 9232,
  [int]$HttpPort = 4173,
  [string]$EdgePath = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = if ($env:NODE_BIN) { $env:NODE_BIN } else { (Get-Command node -ErrorAction Stop).Source }
$profile = Join-Path $env:TEMP ("fandazi-e2e-" + [guid]::NewGuid().ToString('N'))
$edgeLog = Join-Path $env:TEMP 'fandazi-edge.log'
$serverProc = $null
$edgeProc = $null
$startedServer = $false

function Wait-Url([string]$Url, [int]$Seconds = 15) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
      if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500) { return $true }
    } catch { }
    Start-Sleep -Milliseconds 300
  }
  return $false
}

try {
  if (-not (Wait-Url "http://127.0.0.1:$HttpPort/" 2)) {
    $serverProc = Start-Process -FilePath $node -ArgumentList @("$root\scripts\serve.mjs", "$HttpPort") -WorkingDirectory $root -PassThru -WindowStyle Hidden
    $startedServer = $true
    if (-not (Wait-Url "http://127.0.0.1:$HttpPort/" 20)) { throw '本地静态服务器启动失败' }
  }

  if (-not (Test-Path -LiteralPath $EdgePath)) { throw "找不到 Edge：$EdgePath" }
  New-Item -ItemType Directory -Force -Path $profile | Out-Null
  $edgeProc = Start-Process -FilePath $EdgePath -ArgumentList @(
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    "--remote-debugging-port=$Port",
    "--user-data-dir=$profile",
    'about:blank'
  ) -PassThru -WindowStyle Hidden -RedirectStandardError $edgeLog

  if (-not (Wait-Url "http://127.0.0.1:$Port/json/version" 20)) { throw 'Edge CDP 启动失败，日志：' + $edgeLog }

  $env:CDP_URL = "http://127.0.0.1:$Port"
  $env:BASE_URL = "http://127.0.0.1:$HttpPort"
  $env:NODE_PATH = "$root\node_modules"

  Push-Location $root
  try {
    & $node "tests\e2e\run.mjs"
    $code = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  exit $code
} finally {
  if ($edgeProc) {
    & taskkill /PID $edgeProc.Id /T /F 2>$null | Out-Null
  }
  if ($startedServer -and $serverProc) {
    Stop-Process -Id $serverProc.Id -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 300
  Remove-Item -LiteralPath $profile -Recurse -Force -ErrorAction SilentlyContinue
}
