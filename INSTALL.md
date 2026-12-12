# Installing Kiro Desk

Download a platform installer from the [latest release](https://github.com/leongyuyung/kiro-desk/releases/latest).

- **Windows x64:** run `kiro-desk-<version>-win-x64-setup.exe` and follow the installer.
- **macOS Apple Silicon:** use the `-mac-arm64.pkg` installer or `.dmg`.
- **macOS Intel:** use the `-mac-x64.pkg` installer or `.dmg`.
- **Linux x86_64:** make the `.AppImage` executable and run it.

Release assets are published after the corresponding builds complete. Use the source build instructions in [README.md](README.md) if an installer is unavailable for your platform.

## Updating

Kiro Desk checks its own GitHub releases at startup and every six hours. Available updates download in the background. A small dot beside **About** marks a newer version; open **About** to see its status. Choose **Install and restart** when your active work is finished. Local gateway connections briefly stop during restart.

Downloads resume after a network interruption and verify SHA-256 before becoming ready. A canceled download stays canceled for that version until you retry it explicitly. If GitHub is unreachable, keep using the app and try **Check for updates** later.

## Existing accounts

Kiro Desk preserves the upstream `kiro-account-lite` data directory and encrypted-store format. Export a backup from **Settings** before moving accounts between different profiles or machines. The development preview has its own profile and preserves records added there; it does not automatically merge its accounts with an installed app.

## Kiro model retry

After first enabling same-model retry, or after a Kiro update causes the router to be repaired, finish your current task and restart Kiro IDE to load the change. The compatibility layer handles recognized routing layouts; if Kiro changes its internal control flow, automatic repair pauses and reports the reason under **Tools**.
