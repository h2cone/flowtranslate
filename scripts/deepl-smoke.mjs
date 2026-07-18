#!/usr/bin/env node
/**
 * DeepL credential smoke test: hit /v2/translate directly without starting a browser.
 *
 *   set DEEPL_API_KEY=xxxx:fx   # PowerShell: $env:DEEPL_API_KEY="..."
 *   node scripts/deepl-smoke.mjs
 *
 * Or put the key in .env / .env.local and run (Node 20+):
 *   node --env-file=.env scripts/deepl-smoke.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

function loadEnvFiles() {
  for (const name of ['.env.local', '.env']) {
    const file = resolve(process.cwd(), name);
    if (!existsSync(file)) continue;
    for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}

loadEnvFiles();
const apiKey = process.env.DEEPL_API_KEY?.trim();
if (!apiKey) {
  console.error('Missing DEEPL_API_KEY. Put it in .env or the environment.');
  process.exit(1);
}

const base = apiKey.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
const url = `${base}/v2/translate`;

const body = {
  text: ['Hello, world. This is a FlowTranslate credential smoke test.'],
  source_lang: 'EN',
  target_lang: 'ZH-HANS',
  preserve_formatting: true,
};

const resp = await fetch(url, {
  method: 'POST',
  headers: {
    Authorization: `DeepL-Auth-Key ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
  body: JSON.stringify(body),
});

const text = await resp.text();
if (!resp.ok) {
  console.error(`DeepL HTTP ${resp.status}`);
  console.error(text.slice(0, 500));
  process.exit(1);
}

let json;
try {
  json = JSON.parse(text);
} catch {
  console.error('Response is not JSON:', text.slice(0, 300));
  process.exit(1);
}

const translated = json?.translations?.[0]?.text;
if (!translated) {
  console.error('No translation in response:', json);
  process.exit(1);
}

console.log('OK');
console.log('endpoint:', url);
console.log('translation:', translated);
