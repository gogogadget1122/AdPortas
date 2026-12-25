# Rebuilds CarthageBridge.dll. Only needed if a game update broke the mod. The game must have been started once with BepInEx.
#   build.ps1 -Csc PATH\csc.exe [-Game FOLDER] [-Out FILE]
# csc.exe is in the NuGet package Microsoft.Net.Compilers.Toolset 4.14.0, under tasks\net472.
param(
    [Parameter(Mandatory)][string]$Csc,
    [string]$Game = 'C:\Program Files (x86)\Steam\steamapps\common\Carthage Bellum Punicum Playtest',
    [string]$Out = (Join-Path $PSScriptRoot 'CarthageBridge.dll')
)
$refs = @()
$refs += Get-ChildItem "$Game\BepInEx\core" -Filter *.dll | Where-Object Name -match '^(0Harmony|BepInEx\.|Il2CppInterop\.(Runtime|Common))'
$refs += Get-ChildItem "$Game\BepInEx\interop" -Filter *.dll
# Managed runtime assemblies only: native ones have no assembly name.
$refs += Get-ChildItem "$Game\dotnet" -Filter *.dll | Where-Object { try { [Reflection.AssemblyName]::GetAssemblyName($_.FullName) | Out-Null; $true } catch { $false } }
$options = '/nologo', '/nostdlib+', '/target:library', '/optimize+', '/langversion:latest', '/nowarn:1701,1702', "/out:`"$Out`""
$rsp = Join-Path ([IO.Path]::GetTempPath()) 'carthage-bridge.rsp'
$options + ($refs | ForEach-Object { "/r:`"$($_.FullName)`"" }) + "`"$PSScriptRoot\CarthageBridge.cs`"" | Set-Content $rsp -Encoding utf8
& $Csc /noconfig "@$rsp"
if ($LASTEXITCODE -eq 0) { "built $Out" } else { exit 1 }
