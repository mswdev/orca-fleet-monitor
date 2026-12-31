<div align="center">

<img src="media/icon.png" alt="Fleet Monitor icon" width="112" height="112">

<h1>Fleet Monitor</h1>

<p>
<b>A system monitor for every machine your Orca reaches.</b><br>
Live CPU, memory, disk and GPU readings for this computer and every paired Orca server, in one sidebar panel.
</p>

<p>
<a href="https://github.com/mswdev/orca-fleet-monitor/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/mswdev/orca-fleet-monitor?style=flat-square&label=release&color=3b82f6"></a>
<a href="https://github.com/mswdev/orca-fleet-monitor/actions/workflows/ci.yml?query=branch%3Amain"><img alt="Tests on main" src="https://img.shields.io/github/actions/workflow/status/mswdev/orca-fleet-monitor/ci.yml?branch=main&style=flat-square&label=tests"></a>
<a href="https://github.com/mswdev/orca-fleet-monitor/actions/workflows/ci.yml?query=branch%3Amain"><img alt="Line coverage of src and panel" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fmswdev%2Forca-fleet-monitor%2Fbadges%2Fcoverage-summary.json&query=%24.total.lines.pct&suffix=%25&label=coverage&color=2ea043&style=flat-square"></a>
<img alt="Requires Orca 1.4.248 or later" src="https://img.shields.io/badge/Orca-1.4.248%2B-3b82f6?style=flat-square">
<img alt="Runs on macOS, Linux and Windows" src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-2ea043?style=flat-square">
<a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-6e7781?style=flat-square"></a>
</p>

<p>
<a href="#install">Install</a> ·
<a href="#what-it-shows">What it shows</a> ·
<a href="#ssh">SSH</a> ·
<a href="#alerts">Alerts</a> ·
<a href="#settings">Settings</a> ·
<a href="#background-use-and-privacy">Privacy</a> ·
<a href="#limits">Limits</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/readme/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="media/readme/hero-light.png">
  <img src="media/readme/hero-dark.png" width="830" alt="Five sample machines with health, CPU, memory and disk space, beside the page of one that is critical because a disk is nearly full.">
</picture>

<p><sub>Every image on this page is the real panel with invented sample data.</sub></p>

</div>

Fleet Monitor is a plugin for [Orca](https://github.com/stablyai/orca). It shows how busy each of your machines is, side by side, with 30 minutes of history, so you do not have to open a task manager on each one.

## Install

[Open it in Orca](https://orca.dev/plugins/mswdev.fleet-monitor?catalog=community), or run:

```sh
orca plugin install mswdev.fleet-monitor
```

Orca lists what the plugin may do and prints a second command. Run that one to install it. On a Linux desktop, type `orca-ide` instead of `orca`.

Paired machines show up by themselves with basic readings. For full readings, either install Fleet Monitor there too:

```sh
orca plugin install mswdev.fleet-monitor --environment "<server name>"
```

or, if the machine cannot run plugins, connect to it over [SSH](#ssh). A machine's page has both, with its name already filled in.

To add a machine, pair it in Orca under **Settings → Remote Orca servers → Add server**.

## What it shows

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/readme/demo-dark.gif">
  <source media="(prefers-color-scheme: light)" srcset="media/readme/demo-light.gif">
  <img src="media/readme/demo-dark.gif" align="right" width="300" alt="A click opens a machine, Memory is folded, Disks is dragged to the top, Activity shows network, disks and processes, and Back returns to the overview.">
</picture>

The panel opens on one card per machine, with its health, CPU, memory and the disk that most needs attention. Click a card for that machine's page.

**Overview** has CPU and memory charts, the load on each core, disks, system facts, every GPU, and the busiest workspaces. Point at a chart, or use the arrow keys on it, to read any minute.

**Activity** has network, disk traffic, battery and the list of processes, which you can search and sort.

- Drag cards and sections into the order you want. With the keyboard, use Alt (Option on a Mac) and an arrow key.
- Click a section's title to fold it. Its main figure stays visible.
- Health is OK, Busy, Strained or Critical. It is the worst of CPU, memory and disk, and the page says why.
- The status bar names the machine that most needs attention.
- An offline machine keeps its last readings and says when it was last seen.
- A machine with an older Fleet Monitor or Orca than your others is marked in red.

Your order and folded sections are remembered on that computer.

<br clear="right">

### Basic and full readings

| | Basic | Full |
| --- | --- | --- |
| Needs | Nothing | Fleet Monitor on the machine, or SSH |
| CPU | Estimated from the load average, not counted in health | Measured, with the load on each core |
| Memory | What Orca reports | RAM in use, as Activity Monitor or Task Manager shows it |
| Disks, GPUs, network, battery, temperatures | No | Where the machine reports them |
| Processes | No | All on this computer, about 60 on a paired one |
| Busiest workspaces | Yes | Yes |

This computer always has full readings.

### Disks

A disk counts towards health only when it is both full and short of space, so a large disk at 95% with plenty of room left stays OK.

| Level | Used | Free |
| --- | --- | --- |
| Busy | 80% or more | 50 GB or less |
| Strained | 90% or more | 20 GB or less |
| Critical | 95% or more | 10 GB or less |

Up to eight local disks are shown for each machine. Network shares are left out, and a Time Machine disk is shown but never flagged, because it fills up by design.

### GPUs

Each GPU has its own section with its load over the last 30 minutes and whichever of these it reports.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="media/readme/gpus-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="media/readme/gpus-light.png">
    <img src="media/readme/gpus-dark.png" width="700" alt="Two of a machine's four GPUs, each with its load over 30 minutes, memory, temperature and power.">
  </picture>
</p>

| | Memory | Temperature | Power | Clock |
| --- | --- | --- | --- | --- |
| Apple silicon | Yes | Yes | Yes | Yes |
| NVIDIA on Linux | Yes | Yes | Yes | No |
| AMD on Linux | Yes | Yes | Yes | No |
| NVIDIA on Windows | Yes | Desktops only | Desktops only | No |
| Other GPUs on Windows | Yes | No | No | No |

Two identical NVIDIA cards in one Windows computer show no temperature or power, because Windows gives no way to tell which is which. Intel graphics on Linux do not report their load. Turn on **Show GPU on machine cards** to see the busiest GPU beside CPU and memory.

## SSH

Orca's headless server does not load plugins yet, so Fleet Monitor cannot be installed on it. SSH gives those machines the same full readings.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="media/readme/ssh-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="media/readme/ssh-light.png">
    <img src="media/readme/ssh-dark.png" width="830" alt="An SSH address with Connect, beside the check for an unknown key: a command, the key, and Trust and connect.">
  </picture>
</p>

1. Pair the machine in Orca as usual.
2. Open its page, then **Get full readings from this machine**.
3. Check the address and press **Connect**.

It uses this computer's `ssh` with your own settings and keys. Fleet Monitor never asks for a password. If your key has a passphrase, add it to your ssh agent first with `ssh-add`.

The first time you connect to a machine this computer does not know, the page shows its key and the command to check it with. The key is saved only when you press **Trust and connect**. If a known key changes, Fleet Monitor refuses to connect.

The other machine needs Node.js 22.15 or later. Orca's headless server brings its own, which is found when you sign in as the user that runs it. Nothing is installed or saved there, and the reader stops when the connection closes.

## Alerts

A desktop notification tells you when:

- a machine's memory or a disk reaches Critical, or stays Strained for two readings;
- a machine stops answering while its memory is short.

While memory stays Critical, a reminder comes every 10 minutes. You get at most six notifications an hour about each machine.

Memory is judged on the system's own memory pressure as well as the thresholds in Settings, so an alert can come before RAM is full. With no panel open, machines are read once a minute, or every 15 seconds while their memory is short. A machine that locks up within that minute shows as offline without an alert.

Run **Fleet Monitor: Send a test alert** from Orca's command palette to check that notifications reach you.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Language | Follow Orca | The language of the panel, status bar and alerts. |
| Show GPU on machine cards | Off | Adds the busiest GPU to each card. |
| Show temperatures in Fahrenheit | Off | Uses °F instead of °C. |
| Show Star on GitHub | On | Shows the link at the foot of the panel. |
| Watch disk space | On | Shows disks on cards and Overview, counts them in health and sends disk alerts. Off, only Activity shows them. |
| Alert when memory runs short | On | Sends memory alerts. |
| CPU busy, strained, critical at | 70, 85, 95% | The CPU levels. |
| Memory busy, strained, critical at | 75, 88, 95% | The memory levels: the share of memory the system no longer has available. |
| RAM used busy at | 90% | RAM in use at which a Mac counts as Busy. |
| OK, Busy, Strained, Critical colour | Empty | Your own colour for a level, such as `#0072b2` or `blue`. |
| Fast interval | 5 s | How often machines are read while a panel is open. |
| Slow interval | 60 s | How often they are read while no panel is open. |
| Monitor in the background | On | Keeps the status bar and alerts going for paired machines while no panel is open. |
| Machines read over SSH | Empty | Filled in by **Connect** and **Disconnect** on a machine's page. |
| Publish this machine's readings | On | Lets paired computers show this machine with full readings. |
| Orca CLI path | Empty | Leave empty to use the one that comes with Orca. |

On a server that only publishes its readings, turn **Monitor in the background** off.

### Languages

Fleet Monitor comes in every language Orca does: English, 简体中文, 繁體中文, 한국어, 日本語, Español, Français, Português, Русский, Türkçe and Deutsch. Setting and command names stay in English, because Orca shows them as the plugin's manifest has them.

The translations were written by an AI agent and not all have been checked by native speakers. Corrections are welcome in `panel/locales/`.

## Background use and privacy

Nothing leaves your machines except through Orca's own pairing and the SSH connections you turn on. The panel makes no network requests.

With **Publish this machine's readings** on, Fleet Monitor writes to its own plugin log. Anyone who can read that log can see it, including any Orca paired with the machine. It holds:

- every 5 seconds, the readings on this page, with the machine's hostname, its hardware and system version, and the names of its disks, GPUs and network interface;
- every 30 seconds, about 60 of its processes, with each one's name, IDs, owner, CPU, memory and start time. Command lines and paths are never included;
- each alert it shows.

An SSH connection carries the first two and writes no log on the other machine.

On an Apple silicon Mac, the background worker uses about 1.5% of one core, and about 6% while this computer's Activity tab is open.

<details>
<summary>What the plugin may do and which commands it runs</summary>

Fleet Monitor is a full-access (`trusted-worker`) plugin, so its worker runs as a Node process. It asks for `settings:own` and `notifications:show`.

| Where | Commands |
| --- | --- |
| Orca CLI | `environment list`, `host list`, `diagnostics memory`, `plugin list`, `plugin logs`, `status`, and `plugin open` when you click the status bar |
| macOS | `vm_stat`, `sysctl`, `ps`, `top`, `netstat`, `route`, `ioreg`, `mount`, `pmset`, `osascript` |
| Linux | `nvidia-smi` and `zfs list` where they apply. Everything else is read from `/proc`, `/sys` and `/etc/passwd` |
| Windows | One PowerShell process that stays running, `qprocess`, `nvidia-smi`, and `taskkill` to end a call that timed out |
| SSH | One `ssh` for each connected machine. There it runs `sh` or PowerShell to find Node.js, then the commands above for that system |

Everything another machine sends is treated as untrusted: it is cut to a fixed length, checked against sensible limits and shown as text, never as markup.

</details>

## Limits

- Fleet Monitor needs the Orca desktop app, version 1.4.248 or later. It is not made for Orca in a web browser.
- It is built and tested on macOS. Linux and Windows are tested automatically with every change and have been checked on fewer real machines. SSH has been tested with Linux containers, and not yet with a real server, Mac or Windows machine at the other end.
- Some readings are a Mac's only: swap, the system's pressure level, P-cores and E-cores apart, and energy impact.
- Windows gives a CPU's temperature only to administrators, so it shows the hottest thermal zone instead, which may be the motherboard's.
- On a Mac and on Linux, a process's CPU is a share of one core. On Windows it is a share of the whole computer, as in Task Manager.
- History is kept in memory and starts again when Orca or the plugin restarts.
- Update Fleet Monitor on both machines to get the newest readings. Disks need 1.4, temperatures 1.5 and separate GPUs 1.7.

## Development

```sh
npm install              # type-checking only; there are no runtime dependencies
npm run typecheck
orca plugin test .
orca plugin validate .
npm run preview          # the panel with sample data, at http://127.0.0.1:4173/tools/preview/
```

There is no build step: Orca runs the TypeScript as it is. Use `npm run typecheck` and not `npx tsc`, because Orca refuses the symlinks that npm would make for it.

- `src/` is the worker, with one set of readers for each system. `src/ssh.ts` sends those same readers to a machine read over SSH.
- `panel/` is plain HTML, CSS and JavaScript.
- `test/` has the tests, with synthetic data only.
- `tools/smoke-system.ts` runs the real readers on this computer and prints what they find. CI runs it on macOS, Linux and Windows.
- `tools/preview/shoot-readme.mjs` and `tools/shoot-preview.mjs` retake the images here and in the listing. They need Chrome, and `ffmpeg` for the animation.

To add a language, copy `panel/locales/en.mjs`, translate it, and add it to `panel/locales/index.mjs` and to the `language` setting in `orca-plugin.json`. Check it with `node tools/check-locale.mjs panel/locales/<id>.mjs`. In Claude Code, the `fleet-translator` agent can write it for you.

## Licence

[MIT](LICENSE)
