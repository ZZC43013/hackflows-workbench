param([switch]$NoBrowser, [switch]$NoMeter, [switch]$NoVision)
$ErrorActionPreference = 'Stop'
$url = 'http://127.0.0.1:3488/live/'
$meterHealthUrl = 'http://127.0.0.1:8766/health'
$visionHealthUrl = 'http://127.0.0.1:8770/api/vision/health'
$repoRoot = Split-Path -Parent $PSScriptRoot
function Test-HackflowsLive {
    try {
        $page = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2
        $probe = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3488/probes/probe-controller.js' -TimeoutSec 2
        return ($probe.Content.Contains('createProbeController') -and $page.StatusCode -eq 200 -and $page.Content.Contains('/workbench-3d/live.js'))
    } catch { return $false }
}
function Test-MeterStream {
    try {
        $res = Invoke-WebRequest -UseBasicParsing -Uri $meterHealthUrl -TimeoutSec 1
        return ($res.StatusCode -eq 200 -and $res.Content.Contains('dm40a-meter-stream'))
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
if (!$NoMeter) {
    if (Test-MeterStream) {
        Write-Output "DM40A stream ready: http://127.0.0.1:8766/stream"
    } elseif (Get-NetTCPConnection -LocalPort 8766 -State Listen -ErrorAction SilentlyContinue) {
        Write-Warning "Port 8766 is already in use (possibly an older meter_stream instance). Skipping DM40A auto-start."
    } else {
        $pythonCmd = Get-Command python.exe -ErrorAction SilentlyContinue
        if (!$pythonCmd) { $pythonCmd = Get-Command python -ErrorAction SilentlyContinue }
        if (!$pythonCmd) {
            Write-Warning "Python not found. DM40A stream not started (run 'python -m assistant.meter_stream' manually)."
        } else {
            $meterLog = Join-Path $env:TEMP "hackflows-8766-$PID"
            $meterProc = Start-Process -FilePath $pythonCmd.Source -WorkingDirectory $repoRoot -ArgumentList '-m','assistant.meter_stream' -WindowStyle Hidden -PassThru -RedirectStandardOutput "$meterLog.out.log" -RedirectStandardError "$meterLog.err.log"
            for ($i=0; $i -lt 15; $i++) {
                Start-Sleep -Milliseconds 400
                if ((Test-MeterStream) -or $meterProc.HasExited) { break }
            }
            if (Test-MeterStream) {
                Write-Output "DM40A stream ready: http://127.0.0.1:8766/stream"
            } else {
                Write-Warning "Cannot start DM40A stream. See $meterLog.err.log"
            }
        }
    }
}
function Test-VisionBackend {
    try {
        $res = Invoke-WebRequest -UseBasicParsing -Uri $visionHealthUrl -TimeoutSec 1
        return ($res.StatusCode -eq 200)
    } catch { return $false }
}
if (!$NoVision) {
    if (Test-VisionBackend) {
        Write-Output "Cloud Vision ready: http://127.0.0.1:8770/api/vision/health"
    } elseif (Get-NetTCPConnection -LocalPort 8770 -State Listen -ErrorAction SilentlyContinue) {
        Write-Warning "Port 8770 is already in use. Skipping Cloud Vision auto-start."
    } else {
        $pythonCmd = Get-Command python.exe -ErrorAction SilentlyContinue
        if (!$pythonCmd) { $pythonCmd = Get-Command python -ErrorAction SilentlyContinue }
        $visionRoot = Join-Path $repoRoot 'hardware_agent'
        if (!$pythonCmd -or !(Test-Path (Join-Path $visionRoot 'vision\server.py'))) {
            Write-Warning "Python or hardware_agent/vision/server.py not found. Cloud Vision not started."
        } else {
            $env:DM40_URL = 'http://127.0.0.1:8766/status'
            $visionLog = Join-Path $env:TEMP "hackflows-8770-$PID"
            $visionProc = Start-Process -FilePath $pythonCmd.Source -WorkingDirectory $visionRoot -ArgumentList '-m','vision.server' -WindowStyle Hidden -PassThru -RedirectStandardOutput "$visionLog.out.log" -RedirectStandardError "$visionLog.err.log"
            for ($i=0; $i -lt 15; $i++) {
                Start-Sleep -Milliseconds 400
                if ((Test-VisionBackend) -or $visionProc.HasExited) { break }
            }
            if (Test-VisionBackend) {
                Write-Output "Cloud Vision ready: http://127.0.0.1:8770/api/vision/health"
            } else {
                Write-Warning "Cannot start Cloud Vision backend. See $visionLog.err.log"
            }
        }
    }
}
Write-Output "Hackflows ready: $url"
if (!$NoBrowser) { Start-Process $url }
