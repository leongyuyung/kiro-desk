# Kiro Desk

A desktop workspace for Kiro accounts, API keys, credits, and local gateways.

[Download the latest release](https://github.com/leongyuyung/kiro-desk/releases/latest) · [Installation](INSTALL.md) · [Changelog](CHANGELOG.md)

## Features

- Manage accounts and API keys with bulk import/export, groups, filters, and privacy masking.
- Inspect request history, success rates, requests per minute, and credit usage.
- Run a local gateway with OpenAI and Anthropic compatible interfaces and account or API-key pools.
- Keep Opus 5.5 selected during bounded refusal retries. Compatible Kiro updates are detected and repaired while Kiro Desk is running; unknown routing changes pause repair and show the reason.
- Use light or dark appearance, a compact sidebar, and a restrained lavender visual theme.
- Check for updates automatically. Verified installers download in the background; installation begins only when you choose **Install and restart**.

## Build

Node.js 22.19 or later is required.

```sh
npm ci
npm run build
npm run test:regression
npm run test:integration
```

Platform installers can be built with `npm run build:win`, `npm run build:mac`, or `npm run build:linux`. Tags named `v*` trigger the release workflow. A release must include the correctly named platform installer and its GitHub SHA-256 digest before the app offers automatic downloads.

## Updates and existing data

Updates come only from [leongyuyung/kiro-desk](https://github.com/leongyuyung/kiro-desk/releases). Kiro Desk retains the existing `kiro-account-lite` account-data directory and encrypted-store format when upgrading from its upstream foundation. Accounts and API keys are stored locally and are never included in this repository or its release artifacts.

Automatic update checks run at startup, every six hours, and when returning to an app with an overdue check. A small dot beside **About** indicates a newer release. Downloads verify both size and SHA-256; installation verifies the file again and waits for a user action before restarting Kiro Desk.

## Credits and license

Maintained by [leongyuyung](https://github.com/leongyuyung).

Kiro Desk is a modified distribution of **[Kiro Manager Lite](https://github.com/lucks-cloud/kiro-manager-lite)** by **lucks-cloud**, based on version **1.0.52**. Original copyright notices and the **AGPL-3.0** license are preserved. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).

Third-party notices and font licenses are included in [`resources/licenses`](resources/licenses). Kiro Desk is an independent project; Kiro is developed by its respective owners.
