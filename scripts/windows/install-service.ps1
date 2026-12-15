#Requires -RunAsAdministrator
<#
  Installs and starts the RemoteRelay rebuild daemon as a Windows service through WinSW.
  Copies RemoteRelayRebuildService.xml next to the WinSW executable (WinSW needs the same base name).
  Documentation template: this script is not executed by the build or the tests.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
  [Parameter(Mandatory)]
  [string]$WinSWPath
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $WinSWPath -PathType Leaf)) {
  throw "WinSW executable not found: $WinSWPath"
}

$winSWFull = (Resolve-Path -LiteralPath $WinSWPath).Path
$sourceXml = Join-Path -Path $PSScriptRoot -ChildPath 'RemoteRelayRebuildService.xml'
$targetXml = [System.IO.Path]::ChangeExtension($winSWFull, '.xml')

if (-not (Test-Path -LiteralPath $sourceXml -PathType Leaf)) {
  throw "Service configuration not found: $sourceXml"
}

if ($PSCmdlet.ShouldProcess($targetXml, 'Copy service configuration next to the WinSW executable')) {
  Copy-Item -LiteralPath $sourceXml -Destination $targetXml -Force
}

if ($PSCmdlet.ShouldProcess('remoterelay-rebuild', 'Install Windows service through WinSW')) {
  & $winSWFull install
  if ($LASTEXITCODE -ne 0) {
    throw "WinSW install failed with exit code $LASTEXITCODE"
  }
}

if ($PSCmdlet.ShouldProcess('remoterelay-rebuild', 'Start Windows service')) {
  & $winSWFull start
  if ($LASTEXITCODE -ne 0) {
    throw "WinSW start failed with exit code $LASTEXITCODE"
  }
}
