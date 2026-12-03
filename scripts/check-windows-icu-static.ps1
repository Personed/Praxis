param([string]$Artifact = "target/release/icu_zero_diff.exe")
$ErrorActionPreference = "Stop"
if (-not (Test-Path $Artifact)) { throw "artifact does not exist: $Artifact" }
$vswhere = "${env:ProgramFiles(x86)}/Microsoft Visual Studio/Installer/vswhere.exe"
$dumpbin = $null
if (Test-Path $vswhere) {
  $dumpbin = & $vswhere -latest -find VC\Tools\MSVC\**\bin\Hostx64\x64\dumpbin.exe | Select-Object -First 1
}
if (-not $dumpbin) { $dumpbin = "dumpbin" }
$output = & $dumpbin /DEPENDENTS $Artifact 2>&1 | Out-String
Write-Output $output
if ($output -match '(?i)(icuin|icuuc|icudt|libicu)[a-z0-9_-]*\.dll') {
  throw "Windows harness links an external ICU DLL"
}
Write-Output "Windows harness has no external ICU DLL dependency"
