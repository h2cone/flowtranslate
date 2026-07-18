# FlowTranslate

> 一键将当前英文网页翻译为简体中文，保留版式与交互。默认免费，无需账号。
>
> One-click translate English web pages into Simplified Chinese while preserving layout and interactivity. Free by default, no account required.

FlowTranslate is a Manifest V3 browser extension (Chrome / Firefox) built with [WXT](https://wxt.dev), React 19, and TypeScript. It translates the visible text of a page in place — the original layout, styling, and interactions are kept intact, and translated segments stream in progressively.

By default it uses the browser's built-in **Translator API** (Chrome 138+), so translation happens locally and page content never leaves your machine. You can optionally switch to the official **DeepL API** by providing your own key.

## Features

- **One-click toggle** — click the toolbar icon or press `Alt+T` to translate, and again to restore the original.
- **In-place translation** — replaces text nodes without rebuilding the DOM, so layout and interactivity are preserved.
- **Privacy-first default** — the Chrome Translator API runs locally; no page body is sent to a cloud service. (First use may download language packs.)
- **Progressive streaming** — segments are extracted, prioritized, and translated in the background, with viewport content prioritized first.
- **Status badge** — `idle` / `…` (translating) / `中` (translated) / `!` (error).
- **SPA-aware** — navigation aborts stale jobs; re-translation only happens on an explicit user action.
- **Optional DeepL** — bring your own API key (free keys end in `:fx`).

## Providers

| Provider | Account | Where text is sent |
| --- | --- | --- |
| Chrome Translator (default) | None | Nowhere — runs locally |
| DeepL | API key required | `api-free.deepl.com` / `api.deepl.com` |

Only the plain text of translatable segments is ever sent to a provider — never the page URL, cookies, HTML, or other inputs. FlowTranslate collects no telemetry and does not upload browsing history.

## Getting started

### Prerequisites

- Node.js 18+
- [pnpm](https://pnpm.io)
- Chrome 138+ (for the local Translator API)

### Install & develop

```bash
pnpm install
pnpm dev            # Chrome — launches a dev browser with the extension loaded
pnpm dev:firefox    # Firefox
```

### Build

```bash
pnpm build          # production build for Chrome (outputs to .output)
pnpm build:firefox  # production build for Firefox
pnpm zip            # package the build for store upload
```

### Configuration (optional)

Copy `.env.example` to `.env` (or `.env.local`, both gitignored) to configure a DeepL API key or development options:

```bash
cp .env.example .env
```

| Variable | Purpose |
| --- | --- |
| `DEEPL_API_KEY` | DeepL API key for the smoke test and live integration tests. |
| `WXT_DEV_AUTO_FREE_CLOUD` | When `true`, `pnpm dev` routes through the real cloud line by default. |

## Testing

```bash
pnpm test                  # Vitest unit tests
pnpm test:live             # Vitest integration tests with real credentials (skips without a key)
pnpm test:e2e:install      # install Playwright Chromium (required for extension e2e)
pnpm test:e2e:ext          # build + load the real extension and run the full loop
pnpm deepl:smoke           # one-shot DeepL API smoke test
```

Other scripts:

```bash
pnpm compile    # tsc --noEmit type check
pnpm lint       # ESLint
pnpm format     # Prettier
pnpm icons      # regenerate extension icons
```

## Architecture

```
entrypoints/        WXT entry points: background SW, content script, options UI
src/
  extraction/       DOM block extraction, exclusion rules, priority, DOM map
  segmentation/     text segmentation for translation
  providers/        translation providers (Chrome Translator, DeepL, offline)
  jobs/             job manager, scheduler, state machine, ledger
  rendering/        writes translated segments back into the DOM
  cache/            translation cache
  security/         message validation, host/domain allow-lists
  ui/               options page messaging
  shared/           types, settings, constants, messages, idb, utils
tests/              unit (Vitest), integration, e2e (Playwright)
```

### Permissions

Manifest V3, least privilege: `storage`, `scripting`, `activeTab`, `tabs`. Host permissions are restricted to the DeepL API hosts only — no broad `<all_urls>` network access.

## License

[MIT](./LICENSE) © h2cone
