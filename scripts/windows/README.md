# Windows service scripts

These files are templates and helpers for running the daemon as a Windows service. The build and
the tests never run them. Installing a service needs an elevated (administrator) PowerShell.

## Why `sc.exe` cannot register Node directly

`sc.exe create` expects a program that speaks the Service Control Manager protocol. It must call
`StartServiceCtrlDispatcher` and report its status back to the SCM. `node.exe` does not do this.
Registering it directly starts the process, but the SCM never sees it reach the running state, so
Windows reports error 1053 ("the service did not respond in a timely fashion").

A plain Node process therefore needs a small wrapper that implements the SCM protocol and runs the
Node command as a child process.

## Approach: WinSW

The documented approach uses **WinSW**, a small open-source wrapper executable. WinSW reads an XML
file that has the same base name as the wrapper (for example `WinSW-x64.exe` reads
`WinSW-x64.xml`). Download WinSW yourself from its upstream release page, verify it, and keep it
outside this repository. Nothing in this repository downloads it.

## Files

| File | Purpose |
|---|---|
| `RemoteRelayRebuildService.xml` | WinSW configuration: service id `remoterelay-rebuild`, runs `node node_modules/tsx/dist/cli.mjs apps/daemon/src/main.ts`, sets `REMOTERELAY_POWER_DRY_RUN=1`, rolling logs, restarts on failure. |
| `install-service.ps1` | Copies the XML next to the WinSW executable, then installs and starts the service. |
| `uninstall-service.ps1` | Stops and removes the service, then removes the copied XML. |
| `run-daemon.cmd` | Runs the daemon in the foreground in a console window, for debugging without a service. |

Both PowerShell scripts require administrator rights, require `-WinSWPath`, and support `-WhatIf`.

## Before you install

1. Run `npm install` in the repository root so that `node_modules/tsx` exists.
2. Make sure `node` is on the system PATH for the account the service runs under (LocalSystem by
   default). If it is not, replace `executable` in the XML with the absolute path to `node.exe`.
3. Edit `<workingdirectory>` in the XML to the absolute repository root.
4. Keep `REMOTERELAY_POWER_DRY_RUN` set to `1`. Changing it to `0` lets the service run real
   shutdown, hibernate and suspend commands.

## Usage

From an elevated PowerShell in the repository root:

```powershell
# Preview what would happen (no changes made)
.\scripts\windows\install-service.ps1 -WinSWPath "C:\Tools\WinSW\WinSW-x64.exe" -WhatIf

# Install and start
.\scripts\windows\install-service.ps1 -WinSWPath "C:\Tools\WinSW\WinSW-x64.exe"

# Stop and uninstall
.\scripts\windows\uninstall-service.ps1 -WinSWPath "C:\Tools\WinSW\WinSW-x64.exe"
```

WinSW writes its logs to a `logs` folder next to the WinSW executable.

## Foreground debugging

```
scripts\windows\run-daemon.cmd
```

This runs the daemon with the same arguments as the service. It sets `REMOTERELAY_POWER_DRY_RUN=1`
unless that variable is already defined. Stop it with Ctrl+C.
