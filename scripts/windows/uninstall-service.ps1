#Requires -RunAsAdministrator
<#
  Stops and removes the RemoteRelay rebuild daemon Windows service (installed through WinSW),
  then removes the WinSW configuration copy that install-service.ps1 placed next to the executable.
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
$copiedXml = [System.IO.Path]::ChangeExtension($winSWFull, '.xml')

if ($PSCmdlet.ShouldProcess('remoterelay-rebuild', 'Stop Windows service')) {
  # A stop on a service that is not running can return a non-zero code; that is not fatal here.
  & $winSWFull stop
}

if ($PSCmdlet.ShouldProcess('remoterelay-rebuild', 'Uninstall Windows service through WinSW')) {
  & $winSWFull uninstall
  if ($LASTEXITCODE -ne 0) {
    throw "WinSW uninstall failed with exit code $LASTEXITCODE"
  }
}

if ((Test-Path -LiteralPath $copiedXml -PathType Leaf) -and $PSCmdlet.ShouldProcess($copiedXml, 'Remove copied service configuration')) {
  Remove-Item -LiteralPath $copiedXml -Force
}
