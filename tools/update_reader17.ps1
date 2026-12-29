#requires -Version 7.0
# Template only. Generate with prepare_local_update.py. TeXline 2.3.3 local UI transition. Exchange the application executable and matching dist tree.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('rehearse','verify','install','rollback')][string]$Mode,
    [string]$Candidate, [string]$Lab
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$live = 'D:\TeXworks-Research'
$root = $live
$store = 'D:\TeXline-Backup-Reader17'
$pin = '0000000000000000000000000000000000000000000000000000000000000000'

function Assert-Plain([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    while ($null -ne $item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Redirected: $Path" }
        if ($item -is [IO.DirectoryInfo]) { $item = $item.Parent } else { $item = $item.Directory }
    }
}
function Assert-Digest([string]$Path,[string]$Sha) {
    Assert-Plain $Path
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Sha) {
        throw "SHA-256 mismatch: $Path"
    }
}
function Assert-Offline {
    $busy = Get-Process | Where-Object { $_.ProcessName -in 'TeXline','TeXline-v2','TeXlineReader' }
    if ($busy) { throw "TeXline still running ($($busy.Id))" }
}
function Assert-Payload([string]$Dir,$Map,[switch]$PayloadOnly) {
    $count = 0
    foreach ($entry in $Map.GetEnumerator()) {
        if (!$PayloadOnly -or $entry.Key -eq 'TeXline.exe' -or $entry.Key -like 'dist/*') {
            Assert-Digest (Join-Path $Dir $entry.Key) $entry.Value
            $count++
        }
    }
    $contents = @(Get-ChildItem -LiteralPath (Join-Path $Dir 'dist') -Force -Recurse)
    if ($contents | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) {
        throw 'Redirected dist'
    }
    $n = @($contents | Where-Object { !$_.PSIsContainer }).Count
    if ($n -ne @($Map.Keys | Where-Object { $_ -like 'dist/*' }).Count) { throw "Extra assets in $Dir" }
    Write-Output "verified $count SHA-256 entries, $n frontend files in $Dir"
}
function Copy-Payload([string]$From,[string]$To,$Map,[switch]$PayloadOnly) {
    foreach ($key in $Map.Keys) {
        if ($PayloadOnly -and $key -ne 'TeXline.exe' -and $key -notlike 'dist/*') { continue }
        $src = Join-Path $From $key
        Assert-Digest $src $Map[$key]
        $dst = Join-Path $To $key
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dst))
        Assert-Plain ([IO.Path]::GetDirectoryName($dst))
        [IO.File]::Copy($src,$dst,$false)
    }
}
function Exchange-Reader([string]$Source,[string]$Dest,$Before,$After) {
    Assert-Payload $Source $After -PayloadOnly
    Assert-Payload $root $Before
    if ((Test-Path -LiteralPath "$Dest/dist") -or (Test-Path -LiteralPath "$Dest/TeXline.exe")) { throw 'Occupied destination' }
    [void][IO.Directory]::CreateDirectory($Dest)
    foreach ($dir in $Source,$Dest,$root) { Assert-Plain $dir }
    if ($Mode -ne 'rehearse') { Assert-Offline }
    $retired = $false
    $active = $false
    $replaced = $false
    try {
        [IO.Directory]::Move("$root/dist","$Dest/dist")
        $retired = $true
        [IO.Directory]::Move("$Source/dist","$root/dist")
        $active = $true
        [IO.File]::Replace("$Source/TeXline.exe","$root/TeXline.exe","$Dest/TeXline.exe")
        $replaced = $true
        Assert-Payload $root $After
        Assert-Payload $Dest $Before -PayloadOnly
    } catch {
        if ($replaced) { [IO.File]::Replace("$Dest/TeXline.exe","$root/TeXline.exe","$Source/TeXline.exe") }
        if ($active) { [IO.Directory]::Move("$root/dist","$Source/dist") }
        if ($retired) { [IO.Directory]::Move("$Dest/dist","$root/dist") }
        Assert-Payload $root $Before
        throw
    }
}

if ($Mode -in 'rehearse','install') {
    if (!$Candidate) { throw 'Candidate required' }
    $Candidate = (Get-Item -LiteralPath $Candidate).FullName
    $manifest = Join-Path $Candidate 'transition.json'
} else {
    $manifest = Join-Path $store 'transition.json'
}
Assert-Digest $manifest $pin
$plan = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json -AsHashtable
if ($Mode -eq 'verify') {
    Assert-Payload $root $plan.after
    Assert-Payload "$store/previous" $plan.before -PayloadOnly
    return
}
if ($Mode -eq 'rollback') {
    Exchange-Reader "$store/previous" "$store/next" $plan.after $plan.before
    return
}
if ($Mode -eq 'rehearse') {
    if (!$Lab -or (Test-Path -LiteralPath $Lab)) { throw 'Fresh lab required' }
    $Lab = [IO.Path]::GetFullPath($Lab)
    if ($Lab.StartsWith('D:\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Use a private lab on C:' }
    Assert-Plain ([IO.Path]::GetDirectoryName($Lab))
    $root = Join-Path $Lab 'app'
    $store = Join-Path $Lab 'backup'
    Copy-Payload $live $root $plan.before
} else {
    Assert-Offline
}
if (Test-Path -LiteralPath $store) { throw 'Backup already exists' }
Assert-Payload $root $plan.before
Assert-Payload $Candidate $plan.after -PayloadOnly
[void][IO.Directory]::CreateDirectory($store)
Assert-Plain $store
[IO.File]::Copy($manifest,"$store/transition.json",$false)
Assert-Digest "$store/transition.json" $pin
[IO.File]::Copy($PSCommandPath,"$store/update_reader17.ps1",$false)
Assert-Digest "$store/update_reader17.ps1" (Get-FileHash -LiteralPath $PSCommandPath).Hash
Copy-Payload $Candidate "$store/next" $plan.after -PayloadOnly
Exchange-Reader "$store/next" "$store/previous" $plan.before $plan.after
if ($Mode -eq 'rehearse') {
    Exchange-Reader "$store/previous" "$store/next" $plan.after $plan.before
    Write-Output 'Rehearsal and rollback passed'
} else { Write-Output "Backup: $store" }
