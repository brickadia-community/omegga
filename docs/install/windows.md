# Installing on Windows

Since omegga 1.24.0, omegga runs natively on 64-bit Windows 10 (1809 or newer)
and Windows 11. It talks to the game through Brickadia's remote console, so it
needs a game build that has one (the `br-main` branch has it; other branches
get it as Brickadia ships it). To run omegga inside Linux on Windows instead, see [WSL](wsl.md).

## Quick Setup

In PowerShell:

```powershell
irm https://omegga.brickadia.dev/install.ps1 | iex
```

It checks what is installed, offers to install node 24 (through winget, or
nodejs.org's installer without it), and installs omegga with npm. If
PowerShell's script policy would block the `omegga` command, it offers to allow
scripts for your user (`Set-ExecutionPolicy RemoteSigned -Scope CurrentUser`).
Nothing is installed without asking first, and running it twice is safe. The
node installer asks for admin rights itself. Do not run omegga or the game
server as Administrator. Read the source:
[tools/install.ps1](https://github.com/brickadia-community/omegga/blob/master/tools/install.ps1).

Options need the script as a script block:

```powershell
# report what is missing and stop
& ([scriptblock]::Create((irm https://omegga.brickadia.dev/install.ps1))) -DryRun

# take the recommended answer to everything
& ([scriptblock]::Create((irm https://omegga.brickadia.dev/install.ps1))) -Yes

# a different node major
& ([scriptblock]::Create((irm https://omegga.brickadia.dev/install.ps1))) -NodeVersion 26
```

## Manual Setup

1. Install node 23 or newer (24 is what omegga is tested against):
   `winget install OpenJS.NodeJS.24`
2. Open a new PowerShell, so it sees node, and install omegga:
   `npm i -g omegga`
3. Let PowerShell run the `omegga` command, which npm installs as a script:
   `Set-ExecutionPolicy RemoteSigned -Scope CurrentUser`

Without step 3, PowerShell refuses with "omegga.ps1 cannot be loaded because
running scripts is disabled on this system". You can also skip it and run
`omegga.cmd` in PowerShell; plain `omegga` always works in `cmd`.

## Running a Server

```powershell
mkdir ~\omegga-server
cd ~\omegga-server
omegga init
omegga
```

On first start omegga downloads steamcmd and then the game server. Both go under
`%LOCALAPPDATA%\omegga`. To download with a Steam account (a beta branch that
needs one, for example), put `STEAM_USERNAME` in the server directory's `.env`
and log in once, which asks for the password and Steam Guard code:

```powershell
omegga steamlogin
```

steamcmd remembers the login afterwards. The beta branch and its password go in
the config as `server.steambeta` and `server.steambetaPassword`, the same as on
Linux.

## Where Things Go

| What | Where |
| --- | --- |
| omegga's own data (auth token, steamcmd, downloaded game installs) | `%LOCALAPPDATA%\omegga` |
| a server's config, worlds, plugins and logs | the directory you ran `omegga init` in |
| the game's settings for that server | `data\Saved\Config\WindowsServer` in that directory |

## Firewall

Players reach the server on UDP 7777 (or `server.port`). If Windows Firewall
asks when the server first starts, allow it. Otherwise add a rule from an
Administrator PowerShell:

```powershell
New-NetFirewallRule -DisplayName Brickadia -Direction Inbound -Protocol UDP -LocalPort 7777 -Action Allow
```

## Stopping

Ctrl+C in omegga's window, or closing that window, stops the game cleanly. The
game runs as omegga's child: if omegga's process is killed outright (Task
Manager, `taskkill /F`), Windows ends the game with it, without saving.

## Plugins

Plugins can say which systems they support in `plugin.json`
(`"os": ["linux", "windows"]`). Omegga skips a plugin that excludes Windows, and
warns about one that does not say. A plugin's `setup.sh` runs in a built-in bash
sandbox, since Windows has no bash. Its own commands (`cp`, `rm`, `mkdir`,
`sed` and the like) work inside the plugin's directory, and any other program on
`PATH` (`cargo`, `pnpm`, `python`, ...) runs as itself from there. This is not a
security boundary, since those programs run natively with full access. Paths
outside the plugin's directory, such as `../../data`, don't reach the disk.
JavaScript and TypeScript plugins generally work. RPC plugins need an
`omegga_plugin.exe` or `omegga_plugin.cmd` next to their bash `omegga_plugin`
launcher (the rust template has one), and a Windows build of their binary.

## Not Available on Windows

- The Brickadia launcher (`server.branch`). Steam is the only way to get the
  game on Windows.
- CPU, memory and network metrics for the game process, which omegga reads from
  `/proc` on Linux.
