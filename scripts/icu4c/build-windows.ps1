param(
  [string]$WorkDir = ".icu4c-build-windows",
  [string]$Prefix = ".icu4c-build-windows/install"
)
$ErrorActionPreference = "Stop"
$icuVersion = "78.3"
$sourceSha256 = "3a2e7a47604ba702f345878308e6fefeca612ee895cf4a5f222e7955fabfe0c0"
$dataSha256 = "9d8b3899096aeb83e4e21ef8a40fec9e03b28db18c48452efac882ce25a91e27"
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
if (-not [IO.Path]::IsPathRooted($WorkDir)) { $WorkDir = Join-Path (Get-Location) $WorkDir }
if (-not [IO.Path]::IsPathRooted($Prefix)) { $Prefix = Join-Path (Get-Location) $Prefix }
$WorkDir = [IO.Path]::GetFullPath($WorkDir)
$Prefix = [IO.Path]::GetFullPath($Prefix)
New-Item -ItemType Directory -Force "$WorkDir/downloads", $Prefix | Out-Null
if (Test-Path "$Prefix/.complete") { Write-Output $Prefix; exit 0 }

function Fetch-Pinned($Url, $Output, $Expected) {
  if (-not (Test-Path $Output)) { Invoke-WebRequest -Uri $Url -OutFile $Output }
  $actual = (Get-FileHash -Algorithm SHA256 $Output).Hash.ToLowerInvariant()
  if ($actual -ne $Expected) { throw "SHA256 mismatch for ${Output}: expected $Expected got $actual" }
}

$srcTgz = "$WorkDir/downloads/icu4c-$icuVersion-sources.tgz"
$dataZip = "$WorkDir/downloads/icu4c-$icuVersion-data.zip"
Fetch-Pinned "https://github.com/unicode-org/icu/releases/download/release-$icuVersion/icu4c-$icuVersion-sources.tgz" $srcTgz $sourceSha256
Fetch-Pinned "https://github.com/unicode-org/icu/releases/download/release-$icuVersion/icu4c-$icuVersion-data.zip" $dataZip $dataSha256

if (-not (Test-Path "$WorkDir/icu/source")) { tar -xzf $srcTgz -C $WorkDir }
if (-not (Test-Path "$WorkDir/.data-replaced")) {
  Remove-Item -Recurse -Force "$WorkDir/icu/source/data" -ErrorAction SilentlyContinue
  $extract = "$WorkDir/data-extract"
  Remove-Item -Recurse -Force $extract -ErrorAction SilentlyContinue
  Expand-Archive $dataZip $extract
  Copy-Item -Recurse "$extract/data" "$WorkDir/icu/source/data"
  New-Item -ItemType File -Force "$WorkDir/.data-replaced" | Out-Null
}

$env:ICU_DATA_FILTER_FILE = "$repoRoot/scripts/icu4c/filter-collation.json"
$msbuild = "msbuild"
$vswhere = "${env:ProgramFiles(x86)}/Microsoft Visual Studio/Installer/vswhere.exe"
if (Test-Path $vswhere) {
  $path = & $vswhere -latest -requires Microsoft.Component.MSBuild -find MSBuild\**\Bin\MSBuild.exe | Select-Object -First 1
  if ($path) { $msbuild = $path }
}

$sdkInclude = "${env:ProgramFiles(x86)}/Windows Kits/10/Include"
$sdkVersion = $null
if (Test-Path $sdkInclude) {
  $sdkVersion = Get-ChildItem $sdkInclude -Directory |
    Where-Object { $_.Name -match '^10\.0\.\d+\.0$' } |
    Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty Name
}
if (-not $sdkVersion) { throw "could not detect an installed Windows 10/11 SDK under $sdkInclude" }
$sdkProperty = "/p:WindowsTargetPlatformVersion=$sdkVersion"
$solutionProperty = "/p:SolutionDir=$WorkDir/icu/source/allinone/"
Write-Output "using WindowsTargetPlatformVersion=$sdkVersion"

# First build the normal solution. This builds the data-generation tools and the
# filtered ICU data with ICU's supported MSVC build graph.
if (-not (Test-Path "$WorkDir/.msbuild-dynamic-complete")) {
  & $msbuild "$WorkDir/icu/source/allinone/allinone.sln" /p:Configuration=Release /p:Platform=x64 /m /v:m $sdkProperty $solutionProperty
  if ($LASTEXITCODE -ne 0) { throw "MSBuild dynamic/tool build failed" }
  New-Item -ItemType File -Force "$WorkDir/.msbuild-dynamic-complete" | Out-Null
}

function Patch-StaticProject($Path, $ImplementationDefine) {
  $text = Get-Content -Raw $Path
  if ($text -notmatch "U_STATIC_IMPLEMENTATION") {
    $text = $text -replace "<ConfigurationType>DynamicLibrary</ConfigurationType>", "<ConfigurationType>StaticLibrary</ConfigurationType>"
    $text = $text -replace [regex]::Escape("$ImplementationDefine;"), "$ImplementationDefine;U_STATIC_IMPLEMENTATION;"
    Set-Content -NoNewline -Path $Path -Value $text
  }
}

Patch-StaticProject "$WorkDir/icu/source/common/common.vcxproj" "U_COMMON_IMPLEMENTATION"
Patch-StaticProject "$Workdir/icu/source/i18n/i18n.vcxproj" "U_I18N_IMPLEMENTATION"
& $msbuild "$WorkDir/icu/source/common/common.vcxproj" /p:Configuration=Release /p:Platform=x64 /m /v:m $sdkProperty $solutionProperty
if ($LASTEXITCODE -ne 0) { throw "MSBuild static common build failed" }
& $msbuild "$WorkDir/icu/source/i18n/i18n.vcxproj" /p:Configuration=Release /p:Platform=x64 /m /v:m $sdkProperty $solutionProperty
if ($LASTEXITCODE -ne 0) { throw "MSBuild static i18n build failed" }

# Package the already-generated filtered data as a real static library. Running
# the makedata target again is not sufficient: its target is the dynamic DLL and
# it still contains DLL copy commands even when ICU_PACKAGE_MODE is static. This
# invokes pkgdata directly in static mode, mirroring the command makedata uses.
# nmake/link/lib require the complete MSVC environment; MSBuild alone does not
# export it to the surrounding PowerShell process.
$vsInstall = & $vswhere -latest -property installationPath
if (-not $vsInstall) { throw "could not detect Visual Studio installation path" }
$devShell = Join-Path $vsInstall "Common7/Tools/Microsoft.VisualStudio.DevShell.dll"
if (-not (Test-Path $devShell)) { throw "Visual Studio DevShell module missing: $devShell" }
Import-Module $devShell
Enter-VsDevShell -VsInstallPath $vsInstall -DevCmdArguments "-arch=x64 -host_arch=x64"

$pkgdata = "$WorkDir/icu/bin64/pkgdata.exe"
$dataTmp = "$WorkDir/icu/source/data/out/tmp"
$dataBuild = "$WorkDir/icu/source/data/out/build/icudt78l"
$dataList = "$dataTmp/icudata.lst"
if (-not (Test-Path $pkgdata)) { throw "pkgdata missing: $pkgdata" }
if (-not (Test-Path $dataList)) { throw "filtered ICU data list missing: $dataList" }
Push-Location $dataBuild
try {
  & $pkgdata -f -e icudt78 -v -m static -c -p icudt78l -T $dataTmp -L icudt78 -d $dataBuild -s . -a X64 $dataList
  if ($LASTEXITCODE -ne 0) { throw "pkgdata static data build failed" }
} finally { Pop-Location }
$staticData = "$dataBuild/sicudt78.lib"
if (-not (Test-Path $staticData)) { throw "pkgdata did not produce static data library: $staticData" }
if ((Get-Item $staticData).Length -lt 1000000) { throw "static data library is unexpectedly small/import-like: $staticData" }

$includeOut = "$Prefix/include/unicode"
$libOut = "$Prefix/lib"
New-Item -ItemType Directory -Force $includeOut, $libOut, "$Prefix/licenses" | Out-Null
Copy-Item -Force "$WorkDir/icu/source/common/unicode/*" $includeOut
Copy-Item -Force "$WorkDir/icu/source/i18n/unicode/*" $includeOut

function Copy-LargeStaticLib($Pattern, $Destination, $MinimumBytes) {
  $candidate = Get-ChildItem -Recurse "$WorkDir/icu/source" -Filter $Pattern |
    Where-Object { $_.Length -gt $MinimumBytes } |
    Sort-Object Length -Descending | Select-Object -First 1
  if (-not $candidate) { throw "could not locate static library $Pattern larger than $MinimumBytes bytes" }
  Copy-Item -Force $candidate.FullName $Destination
}
Copy-LargeStaticLib "common.lib" "$libOut/icuuc.lib" 1000000
Copy-LargeStaticLib "i18n.lib" "$libOut/icuin.lib" 1000000
Copy-Item -Force $staticData "$libOut/icudt.lib"
Copy-Item -Force "$WorkDir/icu/LICENSE*" "$Prefix/licenses/" -ErrorAction SilentlyContinue
New-Item -ItemType File -Force "$Prefix/.complete" | Out-Null
Write-Output $Prefix
