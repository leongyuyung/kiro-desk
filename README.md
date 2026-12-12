<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/kiro-desk-logo-dark.svg" />
    <img src="docs/readme/kiro-desk-logo-light.svg" alt="Kiro Desk" width="360" />
  </picture>
</p>

<p align="center">
  Manage your Kiro accounts and API keys from one desktop workspace.
</p>

<p align="center">
  <a href="https://github.com/leongyuyung/kiro-desk/releases/latest"><strong>Download Kiro Desk</strong></a>
  &nbsp;&nbsp;&nbsp;
  <a href="INSTALL.md">Installation</a>
  &nbsp;&nbsp;&nbsp;
  <a href="CHANGELOG.md">What’s new</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/overview-dark.jpg" />
  <img src="docs/readme/overview-light.jpg" alt="Kiro Desk Overview with a credit balance, usage, connections, and a searchable credential list" />
</picture>

<p align="center"><sub>Actual Kiro Desk screens, using sample accounts, keys, and activity.</sub></p>

## Your workspace at a glance

See your remaining credits, usage, and connection status together. Switch between account and API-key balances, then find a credential directly from Overview. Dark mode adds a soft, illuminated dot-matrix display; light mode keeps the same lavender accent with crisp typography.

## Accounts, together

Import accounts, organize them into groups, and manage a selection in one action. Search, filter, refresh credentials and usage, or export the records you need. Privacy masking keeps sensitive fields out of view.

![Account management with four sample accounts, groups, usage, and two accounts selected for bulk actions](docs/readme/accounts.jpg)

## More than a list of keys

Keep subscription details, regions, remaining credits, and request statistics alongside each API key. Choose the key for your gateway, inspect its details, or switch between card, compact, and list views.

![API-key management with sample subscriptions, credit balances, request counts, success rates, RPM, and credit consumption](docs/readme/api-keys.jpg)

## See what the gateway is doing

Open a key’s request count, success rate, RPM, or credit total to explore its history. Switch the chart between requests, success rate, and credits; inspect the minute-by-minute table without leaving the app.

![Gateway history showing request volume, success rate, credits, a time-series chart, and minute-level results](docs/readme/gateway-history.jpg)

## Connect your tools

Use OpenAI and Anthropic compatible local endpoints with an account pool or an API-key pool. Configure selection strategy, model defaults, client access, and limits from the same workspace.

![Local proxy with compatible client URLs, account-source selection, round-robin strategy, and model configuration](docs/readme/local-proxy.jpg)

## A few other useful things

- **Stay on your chosen Opus model.** Bounded Opus 5.5 refusal retries keep model selection in your hands. Compatible Kiro updates are detected and repaired while Kiro Desk is running; unknown routing changes pause repair and show the reason.
- **Keep working during updates.** New releases download in the background and are verified before installation. A small dot beside About marks an update; installation starts when you choose **Install and restart**.
- **Bring your existing setup.** The existing `kiro-account-lite` account-data directory and encrypted-store format are preserved when upgrading from the upstream application.

## Download

Get the latest installers from [Releases](https://github.com/leongyuyung/kiro-desk/releases/latest).

| Platform | Available builds |
| --- | --- |
| Windows | x64 setup executable |
| macOS | Apple Silicon and Intel; PKG, DMG, and ZIP |
| Linux | x86_64 AppImage |

See [Installation](INSTALL.md) for setup and update instructions.

<details>
<summary><strong>Build from source</strong></summary>

Node.js 22.19 or later is required.

```sh
npm ci
npm run build
npm run test:regression
npm run test:integration
```

Build an installer with `npm run build:win`, `npm run build:mac`, or `npm run build:linux`. Tags named `v*` trigger the release workflow. Automatic downloads require the matching platform installer and its GitHub SHA-256 digest.

</details>

## Credits and license

Maintained by [leongyuyung](https://github.com/leongyuyung).

Kiro Desk builds on **[Kiro Manager Lite](https://github.com/lucks-cloud/kiro-manager-lite)** by **lucks-cloud**, starting from version **1.0.52**. Original copyright notices and **AGPL-3.0** are preserved. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).

Third-party notices and font licenses are included in [`resources/licenses`](resources/licenses). Kiro Desk is an independent project; Kiro is developed by its respective owners.
