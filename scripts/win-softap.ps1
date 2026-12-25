param(
    [Parameter(Mandatory = $true)]
    [string]$Ssid,
    [Parameter(Mandatory = $true)]
    [string]$Passphrase
)

$ErrorActionPreference = "Stop"

function Emit-Json($type, $data) {
    $payload = @{ type = $type; data = $data } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($payload)
    [Console]::Out.Flush()
}

try {
    # Charge l'API WinRT native Windows 10/11 (fonctionne 100% hors-ligne, sans routeur ni Internet)
    $null = [Windows.Devices.WiFiDirect.WiFiDirectAdvertisementPublisher, Windows.Devices.WiFiDirect, ContentType = WindowsRuntime]
    $null = [Windows.Devices.WiFiDirect.WiFiDirectAdvertisementListenStateDiscoverability, Windows.Devices.WiFiDirect, ContentType = WindowsRuntime]
    $null = [Windows.Security.Credentials.PasswordCredential, Windows.Security.Credentials, ContentType = WindowsRuntime]

    $publisher = New-Object Windows.Devices.WiFiDirect.WiFiDirectAdvertisementPublisher
    $publisher.Advertisement.IsAutonomousGroupOwnerEnabled = $true
    $publisher.Advertisement.ListenStateDiscoverability = [Windows.Devices.WiFiDirect.WiFiDirectAdvertisementListenStateDiscoverability]::Normal

    $legacy = $publisher.Advertisement.LegacySettings
    $legacy.IsEnabled = $true
    $legacy.Ssid = $Ssid

    $cred = New-Object Windows.Security.Credentials.PasswordCredential
    $cred.Password = $Passphrase
    $legacy.Passphrase = $cred

    $publisher.Start()

    # Attend jusqu'à 6s que le SoftAP démarre
    $deadline = (Get-Date).AddSeconds(6)
    while ($publisher.Status -ne "Started" -and (Get-Date) -lt $deadline) {
        if ($publisher.Status -eq "Aborted") {
            throw "Le pilote Wi-Fi a refusé le démarrage du point d'accès Wi-Fi Direct (carte Wi-Fi absente, désactivée ou non compatible AP)."
        }
        Start-Sleep -Milliseconds 150
    }

    if ($publisher.Status -ne "Started") {
        throw "Délai dépassé lors du démarrage du point d'accès Wi-Fi (état: $($publisher.Status))."
    }

    # Laisse 1.5s à Windows pour attribuer l'IP locale (souvent 192.168.137.1)
    Start-Sleep -Milliseconds 1500
    $apIp = $null
    try {
        $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -like "192.168.137.*" -or $_.InterfaceAlias -match "Local Area Connection\*|Wi-Fi Direct" } |
            Select-Object -ExpandProperty IPAddress
        if ($ips) { $apIp = @($ips)[0] }
    } catch {}

    Emit-Json "READY" @{
        ssid = $Ssid
        passphrase = $Passphrase
        ip = $apIp
        strategy = "windows-wifidirect-softap"
    }

    # Maintient le SoftAP actif jusqu'à réception de "STOP" sur stdin ou fin du processus
    while ($true) {
        $line = [Console]::In.ReadLine()
        if ($null -eq $line -or $line.Trim().ToUpper() -eq "STOP") {
            break
        }
    }
}
catch {
    Emit-Json "ERROR" @{
        message = $_.Exception.Message
    }
    exit 1
}
finally {
    if ($publisher) {
        try { $publisher.Stop() } catch {}
    }
    Emit-Json "STOPPED" @{}
}
