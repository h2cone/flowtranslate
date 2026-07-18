import { defineConfig } from 'wxt';
import { fileURLToPath } from 'node:url';

// FlowTranslate — Manifest V3 config
// Least privilege: storage + scripting + activeTab + tabs; fixed host permissions only.
// No sidePanel. Content script remains matchable for CSS/inject reliability; work starts on START.

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  srcDir: 'src',
  entrypointsDir: '../entrypoints',
  alias: {
    '@tests': fileURLToPath(new URL('./tests', import.meta.url)),
  },
  manifest: {
    name: 'FlowTranslate',
    short_name: 'FlowTranslate',
    description: '一键将当前英文网页翻译为简体中文，保留版式与交互。默认免费，无需账号。',
    version: '0.2.0',
    default_locale: 'en',
    minimum_chrome_version: '138',
    action: {
      default_title: 'FlowTranslate: 翻译此页 (Alt+T)',
      default_icon: {
        '16': 'icons/icon-16.png',
        '32': 'icons/icon-32.png',
        '48': 'icons/icon-48.png',
        '128': 'icons/icon-128.png',
      },
    },
    icons: {
      '16': 'icons/icon-16.png',
      '32': 'icons/icon-32.png',
      '48': 'icons/icon-48.png',
      '128': 'icons/icon-128.png',
    },
    permissions: ['storage', 'scripting', 'activeTab', 'tabs'],
    host_permissions: ['https://api-free.deepl.com/*', 'https://api.deepl.com/*'],
    commands: {
      // Route the keyboard shortcut through action.onClicked so both toolbar
      // and keyboard activation retain Chrome's user-gesture context.
      _execute_action: {
        suggested_key: {
          default: 'Alt+T',
        },
      },
    },
    web_accessible_resources: [
      {
        resources: ['overlay.css', 'icons/*'],
        matches: ['<all_urls>'],
      },
    ],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'",
    },
  },
});
