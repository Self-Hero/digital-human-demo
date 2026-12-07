param([string]$Persona = '')
$ErrorActionPreference = 'Stop'
$personas = @('yandapeng', 'maxinqiang', 'fengyucai', 'zhaozisen', 'yangdaichang', 'lideren', 'panyuan')
if (-not $Persona) {
    for ($i = 0; $i -lt $personas.Count; $i++) { Write-Host "$($i + 1). $($personas[$i])" }
    $choice = Read-Host 'Select avatar (1-7)'
    if ($choice -notmatch '^[1-7]$') { throw 'Invalid selection.' }
    $Persona = $personas[[int]$choice - 1]
}
if ($Persona -notin $personas) { throw 'Unknown avatar.' }
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
if (-not (Test-Path -LiteralPath $edge)) { $edge = Join-Path $env:ProgramFiles 'Microsoft/Edge/Application/msedge.exe' }
if (-not (Test-Path -LiteralPath $edge)) { throw 'Microsoft Edge is not installed.' }
$profile = Join-Path $env:LOCALAPPDATA "DigitalHumanExhibition/Edge-$Persona"
$running = Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($profile) }
if ($running) { throw 'This exhibition window is already running. Close it before restarting this launcher.' }

# Resolve on every launch, then check TLS with normal certificate validation.
$addresses = @(Resolve-DnsName speech.platform.bing.com -Type A | Where-Object IPAddress | Select-Object -ExpandProperty IPAddress -Unique)
$speechAddress = $null
foreach ($address in $addresses) {
    $client = New-Object System.Net.Sockets.TcpClient
    $tls = $null
    try {
        if (-not $client.ConnectAsync($address, 443).Wait(4000)) { continue }
        $tls = New-Object System.Net.Security.SslStream($client.GetStream(), $false)
        if ($tls.AuthenticateAsClientAsync('speech.platform.bing.com').Wait(5000) -and $tls.IsAuthenticated) {
            $speechAddress = $address
            break
        }
    } catch { } finally {
        if ($tls) { $tls.Dispose() }
        $client.Dispose()
    }
}
if (-not $speechAddress) { throw 'Microsoft speech IPv4 TLS check failed. Check the network and retry; no system settings were changed.' }
$arguments = @(
    "--user-data-dir=`"$profile`"",
    "--host-resolver-rules=`"MAP speech.platform.bing.com $speechAddress`"",
    '--no-first-run', '--start-maximized', '--new-window',
    '--autoplay-policy=no-user-gesture-required',
    "https://digitalman.markyin.com:8443/$Persona/"
)
Start-Process -FilePath $edge -ArgumentList $arguments
Write-Host "Opened $Persona with speech IPv4 $speechAddress. Allow the microphone in this window."
Write-Host 'This does not modify system DNS, IPv6, or your regular Edge profile.'
