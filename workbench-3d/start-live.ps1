param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$url = 'http://127.0.0.1:3488/live/'
function Test-HackflowsLive {
    try {
        $page = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2
        $probe = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3488/probes/probe-controller.js' -TimeoutSec 2
        return ($probe.Content.Contains('createProbeController') -and $page.StatusCode -eq 200 -and $page.Content.Contains('/workbench-3d/live.js'))
    } catch { return $false }
}
if (!(Test-HackflowsLive)) {
    if (Get-NetTCPConnection -LocalPort 3488 -State Listen -ErrorAction SilentlyContinue) {
        throw "Port 3488 is serving an outdated or incompatible instance. Close that server and relaunch."
    }
    $node = (Get-Command node.exe).Source
    $env:PORT = '3488'
    $log = Join-Path $env:TEMP "hackflows-3488-$PID"
    $server = Start-Process -FilePath $node -WorkingDirectory $PSScriptRoot -ArgumentList 'demo/server.mjs' -WindowStyle Hidden -PassThru -RedirectStandardOutput "$log.out.log" -RedirectStandardError "$log.err.log"
    for ($i=0; $i -lt 15; $i++) {
        Start-Sleep -Milliseconds 400
        if ((Test-HackflowsLive) -or $server.HasExited) { break }
    }
    if (!(Test-HackflowsLive)) { throw "Cannot start Hackflows. See $log.err.log" }
}
Write-Output "Hackflows ready: $url"
if (!$NoBrowser) { Start-Process $url }
