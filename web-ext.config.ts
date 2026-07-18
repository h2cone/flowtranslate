import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineWebExtConfig } from 'wxt';

// Keep Chrome's downloaded Translator language packs and other development
// state between `pnpm dev` runs. `.wxt` is already ignored by git.
const chromiumProfile = resolve('.wxt/chrome-data');
mkdirSync(chromiumProfile, { recursive: true });

export default defineWebExtConfig({
  chromiumProfile,
  keepProfileChanges: true,
});
