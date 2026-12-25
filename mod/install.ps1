# Installs or removes the mod. People double-click Install.bat or Uninstall.bat in the folder above; an AI may run this directly.
#   install.ps1 [-Game FOLDER] [-Zip FILE] [-Yes]      -Zip = a BepInEx zip you already have, -Yes = do not ask
#   install.ps1 -Uninstall [-Game FOLDER] [-Yes]
param([string]$Game, [string]$Zip, [switch]$Uninstall, [switch]$Yes)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'

$Exe = 'Carthage Bellum Punicum.exe'
$Url = 'https://builds.bepinex.dev/projects/bepinex_be/794/BepInEx-Unity.IL2CPP-win-x64-6.0.0-be.794%2B54792c7.zip'
# Fingerprint of every program file in that zip, so that nothing else is ever installed.
$Fingerprint = 'A871000F104FA6390BE5D83D22C12FDE8262AE2B00FE2CDC786414D3DBAB602B'
$Loader = 'BepInEx', 'dotnet', '.doorstop_version', 'changelog.txt', 'doorstop_config.ini', 'winhttp.dll'

function Say([string]$text, [string]$color = 'Gray') { Write-Host $text -ForegroundColor $color }
function Confirm-Step([string]$question) {
    if ($Yes) { return $true }
    return (Read-Host "$question [Y/n]") -notmatch '^\s*n'
}

function Find-Game {
    if ($Game) { $all = @($Game) }
    else {
        $steam = @()
        foreach ($k in @('HKCU:\Software\Valve\Steam', 'SteamPath'), @('HKLM:\SOFTWARE\WOW6432Node\Valve\Steam', 'InstallPath')) {
            $p = (Get-ItemProperty $k[0] -ErrorAction SilentlyContinue).($k[1]); if ($p) { $steam += $p }
        }
        $libs = $steam
        foreach ($s in $steam) {
            $list = Join-Path $s 'steamapps\libraryfolders.vdf'
            if (Test-Path -LiteralPath $list) { $libs += [regex]::Matches([IO.File]::ReadAllText($list), '"path"\s+"([^"]+)"') | ForEach-Object { $_.Groups[1].Value.Replace('\\', '\') } }
        }
        $all = foreach ($l in $libs) {
            $common = Join-Path $l 'steamapps\common'
            if (Test-Path -LiteralPath $common) { Get-ChildItem -LiteralPath $common -Directory -Filter 'Carthage*' | ForEach-Object FullName }
        }
    }
    $found = @($all | Where-Object { Test-Path -LiteralPath (Join-Path $_ $Exe) } | ForEach-Object { (Get-Item -LiteralPath $_).FullName.TrimEnd('\') } | Sort-Object -Unique)
    if ($found.Count -eq 1) { return $found[0] }
    if ($found.Count -gt 1) { throw "The game is installed more than once: $($found -join ' | '). Run mod\install.ps1 -Game `"FOLDER`" with the one you play." }
    if ($Game -or $Yes) { throw "'$Exe' was not found$(if ($Game) { " in $Game" }). Give its folder with -Game." }
    Say 'I could not find the game. In Steam: right-click it > Manage > Browse local files, then copy the folder address.' Yellow
    $p = (Read-Host 'Game folder').Trim().Trim('"')
    if (-not $p -or -not (Test-Path -LiteralPath (Join-Path $p $Exe))) { throw "'$Exe' is not in that folder." }
    return (Get-Item -LiteralPath $p).FullName.TrimEnd('\')
}

function Get-Fingerprint([string]$root) {
    $lines = @(Get-Item -LiteralPath (Join-Path $root 'winhttp.dll')) + @(Get-ChildItem -LiteralPath (Join-Path $root 'BepInEx\core'), (Join-Path $root 'dotnet') -Recurse -File -Filter *.dll) |
        ForEach-Object { $_.FullName.Substring($root.Length + 1).ToLowerInvariant() + ' ' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
    $lines = [string[]]$lines; [Array]::Sort($lines, [StringComparer]::Ordinal)
    $sha = [Security.Cryptography.SHA256]::Create()
    return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($lines -join "`n"))).Replace('-', '')
}

# The site can be slow. The curl that comes with Windows shows progress and carries on after a lost connection.
function Get-Loader([string]$file) {
    Say 'Downloading. The site is sometimes slow: this can take up to an hour. Keep this window open while the bar moves.'
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    if (Test-Path -LiteralPath $curl) {
        foreach ($try in 1..5) {
            & $curl --fail --location --progress-bar --connect-timeout 20 --speed-limit 1000 --speed-time 30 --continue-at - --output $file $Url
            if ($LASTEXITCODE -eq 0) { return }
            if ($LASTEXITCODE -eq 22) { throw 'The site answered with an error, so nothing was installed. Try again later.' }
            if ($try -lt 5) { Say 'The connection was lost. Trying again from where it stopped...' Yellow; Start-Sleep 2 }
        }
        throw 'The download failed. Check your internet connection and run this again.'
    }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    try { Invoke-WebRequest -UseBasicParsing $Url -OutFile $file } catch { throw "The download failed: $($_.Exception.Message)" }
}

function Install-Loader([string]$game) {
    if (Test-Path -LiteralPath (Join-Path $game 'BepInEx\core\BepInEx.Unity.IL2CPP.dll')) { Say 'Mod loader (BepInEx): already there.'; return }
    if (Test-Path -LiteralPath (Join-Path $game 'BepInEx\core')) { throw 'Another kind of BepInEx is already in the game folder. Remove it first, then run this again.' }
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('carthage-setup-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory $tmp | Out-Null
    try {
        if (-not $Zip) {
            Say 'The game needs BepInEx, the usual open source mod loader for Unity games. It is not part of this folder.'
            Say "Source: $Url (39 MB)"
            if (-not (Confirm-Step 'Download and install it?')) { throw 'Nothing was installed.' }
            $Zip = Join-Path $tmp 'bepinex.zip'
            Get-Loader $Zip
        }
        $new = Join-Path $tmp 'files'
        Expand-Archive -LiteralPath $Zip -DestinationPath $new
        $new = (Get-Item -LiteralPath $new).FullName
        if (-not (Test-Path -LiteralPath (Join-Path $new 'winhttp.dll')) -or (Get-Fingerprint $new) -ne $Fingerprint) { throw 'That file is not the expected BepInEx build 794, so nothing was installed.' }
        foreach ($n in $Loader) { Copy-Item -LiteralPath (Join-Path $new $n) -Destination $game -Recurse -Force }
        # Hides the loader's black console window. BepInEx adds the rest of its settings itself.
        $cfg = Join-Path $game 'BepInEx\config\BepInEx.cfg'
        if (-not (Test-Path -LiteralPath $cfg)) {
            New-Item -ItemType Directory -Force (Split-Path $cfg) | Out-Null
            [IO.File]::WriteAllText($cfg, "[Logging.Console]`r`n`r`nEnabled = false`r`n")
        }
        Say 'Mod loader (BepInEx): installed.'
    }
    finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}

function Test-Node {
    $v = $null; try { $v = & node --version } catch { }
    if ($v -match '^v(\d+)' -and [int]$Matches[1] -ge 18) { Say "Node.js: $v."; return }
    Say 'Node.js 18 or newer is missing. The AI needs it to talk to the game.' Yellow
    if ((Get-Command winget -ErrorAction SilentlyContinue) -and (Confirm-Step 'Install Node.js now with winget, the installer built into Windows?')) {
        & winget install --id OpenJS.NodeJS.LTS -e --source winget
        if ($LASTEXITCODE -eq 0) { Say 'Node.js: installed. Close your AI app completely and open it again, so that it finds Node.' Yellow; return }
    }
    Say 'Get it from https://nodejs.org (the LTS version), then restart your AI app.' Yellow
}

try {
    $dir = Find-Game
    Say "Game: $dir"
    if (Get-Process | Where-Object { $_.ProcessName -eq [IO.Path]::GetFileNameWithoutExtension($Exe) }) { throw 'The game is running. Close it, then run this again.' }
    $dll = Join-Path $dir 'BepInEx\plugins\CarthageBridge.dll'
    if ($Uninstall) {
        if (Test-Path -LiteralPath $dll) { Remove-Item -LiteralPath $dll -Force; Say 'The mod is removed.' Green } else { Say 'The mod was not installed.' }
        $others = @(Get-ChildItem -LiteralPath (Join-Path $dir 'BepInEx\plugins') -ErrorAction SilentlyContinue)
        if (-not (Test-Path -LiteralPath (Join-Path $dir 'BepInEx'))) { }
        elseif ($others) { Say "BepInEx stays, because other mods use it: $($others.Name -join ', ')" }
        elseif (Confirm-Step 'No other mod uses BepInEx. Remove it too, with its settings and logs?') {
            foreach ($n in $Loader) { $p = Join-Path $dir $n; if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force } }
            Say 'BepInEx is removed. The game is back to how Steam installed it.' Green
        }
        exit 0
    }
    Install-Loader $dir
    New-Item -ItemType Directory -Force (Split-Path $dll) | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'CarthageBridge.dll') -Destination $dll -Force
    Unblock-File -LiteralPath $dll
    Say 'Carthage Bridge: installed.'
    Test-Node
    Say ''
    Say 'Done. What to do now:' Green
    Say '  1. Start the game once from Steam. The first start takes a few minutes and needs the internet.'
    Say '  2. Open this folder in Claude Code or Codex.'
    Say '  3. Type: up for a fight?'
}
catch [UnauthorizedAccessException] { Say "Windows did not allow a change: $($_.Exception.Message)" Red; Say 'Right-click Install.bat and choose Run as administrator.' Yellow; exit 1 }
catch { Say $_.Exception.Message Red; exit 1 }
