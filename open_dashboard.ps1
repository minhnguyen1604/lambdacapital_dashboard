# Mo Lambda Capital Dashboard: bat server (chay an, khong hien cua so) neu chua chay, roi mo Microsoft Edge.
# Dung cho shortcut tren Desktop. Log cua server ghi vao server.log / server.err.log trong thu muc du an.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = 3000
$url = "http://localhost:$port"

function Test-Port {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $task = $client.ConnectAsync('127.0.0.1', $port)
        return ($task.Wait(300) -and $client.Connected)
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

if (-not (Test-Port)) {
    $python = (Get-Command python.exe -ErrorAction SilentlyContinue | Where-Object { $_.Source -notlike '*WindowsApps*' } | Select-Object -First 1).Source
    if (-not $python) { $python = 'python.exe' }
    Start-Process -FilePath $python -ArgumentList 'server.py' -WorkingDirectory $root -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $root 'server.log') -RedirectStandardError (Join-Path $root 'server.err.log')
    $ready = $false
    for ($i = 0; $i -lt 50; $i++) {
        Start-Sleep -Milliseconds 200
        if (Test-Port) { $ready = $true; break }
    }
    if (-not $ready) {
        Add-Type -AssemblyName PresentationFramework
        [System.Windows.MessageBox]::Show("Khong khoi dong duoc server dashboard.`nXem loi trong file:`n$root\server.err.log", 'Lambda Capital Dashboard') | Out-Null
        exit 1
    }
}

Start-Process 'msedge' $url
