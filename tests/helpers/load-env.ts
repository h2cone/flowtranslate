// Load KEY=VALUE from .env / .env.local (does not overwrite existing process.env).
// Avoids pulling in a dotenv dependency just for tests.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const FILES = ['.env.local', '.env'];

export function loadEnvFiles(cwd = process.cwd()): Record<string, string> {
  const loaded: Record<string, string> = {};
  for (const name of FILES) {
    const file = resolve(cwd, name);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const raw of text.split(/\r?\n/)) {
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
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
      loaded[key] = process.env[key] ?? value;
    }
  }
  return loaded;
}

export function deeplApiKey(): string | undefined {
  loadEnvFiles();
  const key = process.env.DEEPL_API_KEY?.trim();
  return key || undefined;
}
