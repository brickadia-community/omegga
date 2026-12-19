<#
.SYNOPSIS
  Installs omegga and whatever it needs on Windows, as the user running it.

.DESCRIPTION
    irm https://omegga.brickadia.dev/install.ps1 | iex

  With options:

    & ([scriptblock]::Create((irm https://omegga.brickadia.dev/install.ps1))) -Yes

  The docs build publishes this file at that URL. Nothing happens without being
  asked about first, and running it twice is fine. Works in Windows PowerShell
  5.1 and PowerShell 7.

.PARAMETER Yes
  Take the recommended answer to every question, so it needs no terminal.

.PARAMETER DryRun
  Report what is missing and stop.

.PARAMETER NodeVersion
  Install this node major through winget instead of the default.
#>
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'an interactive installer writes colored text for a person, not objects for a pipeline')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', '', Justification = 'the parameters are read inside functions through script scope')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingPositionalParameters', '', Justification = 'only the script''s own Write-Status table helper is called positionally')]
[CmdletBinding()]
param(
  [switch]$Yes,
  [switch]$DryRun,
  [string]$NodeVersion = '24'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Omegga needs node 23 or newer (package.json "engines"). 24 is what the docs
# install and what omegga is tested against.
$MinNodeMajor = 23

function Write-Say([string]$Message) {
  Write-Host '>> ' -ForegroundColor Green -NoNewline
  Write-Host $Message
}
function Write-Warn([string]$Message) {
  Write-Host '>! ' -ForegroundColor Red -NoNewline
  Write-Host $Message
}
# throw, not exit: under `irm | iex` an exit would close the whole PowerShell window
function Exit-Install([string]$Message) { Write-Warn $Message; throw "omegga install stopped" }

function Confirm-Step([string]$Prompt) {
  if ($Yes) {
    Write-Say "$Prompt [Y/n] y"
    return $true
  }
  if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) {
    Write-Warn 'no terminal to ask on and no -Yes, so assuming no'
    return $false
  }
  Write-Host '>> ' -ForegroundColor Green -NoNewline
  $reply = Read-Host "$Prompt [Y/n]"
  return ($reply -eq '' -or $reply -match '^[yY]')
}

function Write-Status([string]$Name, [string]$Detail, [string]$State) {
  $color = switch ($State) {
    'ok' { 'Green' }
    { $_ -in 'install', 'replace', 'manual' } { 'Yellow' }
    default { 'Gray' }
  }
  Write-Host ('   {0,-11} {1,-38} ' -f $Name, $Detail) -NoNewline
  Write-Host "[$State]" -ForegroundColor $color
}

# winget and the node installer update PATH in the registry; this session
# only sees that after reading it back
function Import-SessionPath {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}

function Get-NodeMajor {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { return 0 }
  # single quotes inside: Windows PowerShell drops embedded double quotes
  # when it passes an argument to a native program
  try { return [int](& $node.Source -p "process.versions.node.split('.')[0]") } catch { return 0 }
}

# "v24.22.3 at C:\Program Files\nodejs\node.exe", as install.sh shows it
function Get-NodeDetail {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { return 'not installed' }
  try { return "$(& $node.Source -v) at $($node.Source)" } catch { return $node.Source }
}

# npm's omegga.ps1 shim is a script, which the default policy refuses to run
function Test-ScriptsAllowed {
  return (Get-ExecutionPolicy) -notin 'Restricted', 'AllSigned', 'Undefined'
}

function Get-OmeggaVersion {
  # omegga.cmd runs whatever the execution policy says about omegga.ps1
  $cmd = Get-Command omegga.cmd -ErrorAction SilentlyContinue
  if (-not $cmd) { return $null }
  try {
    $version = & $cmd.Source --version 2>$null | Select-Object -First 1
  } catch {
    # installed but broken counts as not installed, so it is offered again
    return $null
  }
  if ($version) { return "$version at $($cmd.Source)" }
  return $null
}

function Install-WingetPackage([string]$Id) {
  & winget install --id $Id --exact --source winget --accept-source-agreements --accept-package-agreements
  # winget exits non-zero when the package is already current
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) {
    Exit-Install "winget could not install $Id (exit code $LASTEXITCODE)"
  }
}

# Without winget (Server and LTSC editions, fresh images), install the official
# MSI, checked against the SHA-256 nodejs.org publishes for it
function Install-NodeMsi([string]$Major) {
  $dist = "https://nodejs.org/dist/latest-v$Major.x"
  $sums = (Invoke-WebRequest -UseBasicParsing "$dist/SHASUMS256.txt").Content
  $line = $sums -split "`n" | Where-Object { $_ -match '\snode-v[\d.]+-x64\.msi$' } | Select-Object -First 1
  if (-not $line) { Exit-Install "no x64 MSI listed at $dist" }
  $hash, $name = $line.Trim() -split '\s+'
  $msi = Join-Path ([IO.Path]::GetTempPath()) $name
  Write-Say "downloading $dist/$name"
  Invoke-WebRequest -UseBasicParsing "$dist/$name" -OutFile $msi
  if ((Get-FileHash -Algorithm SHA256 $msi).Hash -ne $hash.ToUpper()) {
    Remove-Item $msi -Force
    Exit-Install "$name does not match the checksum nodejs.org lists for it"
  }
  # -Verb RunAs shows the UAC prompt when this session is not elevated already
  $msiArgs = @('/i', "`"$msi`"", '/qn', '/norestart')
  $run = if ($elevated) {
    Start-Process msiexec.exe -ArgumentList $msiArgs -Wait -PassThru
  } else {
    Start-Process msiexec.exe -ArgumentList $msiArgs -Wait -PassThru -Verb RunAs
  }
  Remove-Item $msi -Force
  # 3010: installed, a reboot would finish it
  if ($run.ExitCode -ne 0 -and $run.ExitCode -ne 3010) {
    Exit-Install "the node installer failed (exit code $($run.ExitCode))"
  }
}

function Install-Omegga {
# -- checks ------------------------------------------------------------------

$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
# Unlike root on Linux, an elevated install does not break anything (npm still
# installs into this user's profile), and an ssh session of an admin account
# is always elevated. Running the server itself elevated is what to avoid.
$elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

$os = [Environment]::OSVersion.Version
if (-not [Environment]::Is64BitOperatingSystem) { Exit-Install 'omegga needs 64-bit Windows.' }
if ($os.Build -lt 17763) {
  Exit-Install "omegga needs Windows 10 1809 (build 17763) or newer, this is build $($os.Build)."
}

$haveWinget = [bool](Get-Command winget -ErrorAction SilentlyContinue)
$haveTar = Test-Path (Join-Path $env:SystemRoot 'System32\tar.exe')
$haveGit = [bool](Get-Command git -ErrorAction SilentlyContinue)
$nodeMajor = Get-NodeMajor
$scriptsAllowed = Test-ScriptsAllowed
$omeggaVersion = Get-OmeggaVersion

Write-Say 'system'
Write-Status os "Windows build $($os.Build), 64-bit" ok
if ($elevated) {
  Write-Status user "$env:USERNAME, elevated" note
} else {
  Write-Status user "$env:USERNAME, not elevated" ok
}
if ($haveWinget) {
  Write-Status winget 'installs node' ok
} else {
  Write-Status winget 'missing, node comes from nodejs.org' '-'
}

Write-Say 'dependencies'
if ($haveTar) {
  Write-Status tar 'extracting steamcmd' ok
} else {
  Write-Status tar 'extracting steamcmd (Windows 1803+)' manual
}
if ($haveGit) {
  Write-Status git 'plugins (a JS git can stand in)' ok
} else {
  Write-Status git 'plugins (a JS git can stand in)' '-'
}
$policy = Get-ExecutionPolicy
if ($scriptsAllowed) {
  Write-Status scripts "execution policy $policy" ok
} else {
  Write-Status scripts "$policy blocks omegga.ps1" replace
}

Write-Say 'node'
if ($nodeMajor -ge $MinNodeMajor) {
  Write-Status node (Get-NodeDetail) ok
} elseif ($nodeMajor -gt 0) {
  Write-Status node "$(Get-NodeDetail), older than v$MinNodeMajor" install
} else {
  Write-Status node 'not installed' install
}

Write-Say 'omegga'
if ($omeggaVersion) {
  Write-Status omegga $omeggaVersion ok
} else {
  Write-Status omegga 'not installed' install
}
if ($elevated) {
  Write-Warn 'this PowerShell is elevated. That is fine for installing; run omegga itself unelevated.'
}

if ($DryRun) {
  Write-Say 'dry run, nothing installed'
  return
}

# -- installs ----------------------------------------------------------------

if (-not $haveTar) {
  Exit-Install 'tar.exe is missing from System32. Update Windows (1803 or newer) and run this again.'
}

if ($nodeMajor -lt $MinNodeMajor) {
  $via = if ($haveWinget) { 'winget' } else { 'the installer from nodejs.org' }
  if (-not (Confirm-Step "install node $NodeVersion through $($via)? (recommended)")) {
    Exit-Install "omegga needs node $MinNodeMajor or newer. Install one and run this again."
  }
  if ($haveWinget) {
    Install-WingetPackage "OpenJS.NodeJS.$NodeVersion"
  } else {
    Install-NodeMsi $NodeVersion
  }
  Import-SessionPath
  $nodeMajor = Get-NodeMajor
  if ($nodeMajor -lt $MinNodeMajor) {
    Exit-Install 'node is still not on PATH after installing it. Open a new PowerShell and run this again.'
  }
  Write-Say "node v$nodeMajor"
}

if (-not $scriptsAllowed) {
  $prompt = 'let this user run local scripts (Set-ExecutionPolicy RemoteSigned -Scope CurrentUser),' +
    ' so the omegga command works in PowerShell?'
  if (Confirm-Step $prompt) {
    Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force
  } else {
    Write-Warn 'then run omegga as omegga.cmd in PowerShell (plain omegga works in cmd).'
  }
}

if ($omeggaVersion) {
  Write-Say "omegga $omeggaVersion is installed. update it with: npm i -g omegga"
} elseif (Confirm-Step 'install omegga with npm i -g omegga?') {
  $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
  & $npm install -g omegga
  if ($LASTEXITCODE -ne 0) { Exit-Install "npm install -g omegga failed (exit code $LASTEXITCODE)" }
  Import-SessionPath
  $omeggaVersion = Get-OmeggaVersion
  if (-not $omeggaVersion) {
    Exit-Install 'omegga installed but does not run. Open a new PowerShell and try: omegga.cmd --version'
  }
  Write-Say "omegga $omeggaVersion"
}

Write-Say 'done. next:'
Write-Host '     mkdir ~\omegga-server; cd ~\omegga-server'
Write-Host '     omegga init'
Write-Host '     omegga'
Write-Host ''
Write-Host '   Players reach the server on UDP 7777. If Windows Firewall asks, allow it;'
Write-Host '   otherwise, from an Administrator PowerShell:'
Write-Host '     New-NetFirewallRule -DisplayName Brickadia -Direction Inbound -Protocol UDP -LocalPort 7777 -Action Allow'
}

Install-Omegga
