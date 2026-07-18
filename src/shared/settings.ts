// Settings load/save: chrome.storage.local (trusted context; content scripts cannot read directly).
// Explicit v1 → v2 migration with one-release rollback backup.

import { STORAGE_KEYS, STORAGE_ACCESS_LEVEL } from './constants';
import { defaultSettings, isProviderId } from './defaults';
import type { AppSettings, ProviderId } from './types';

export async function loadSettings(): Promise<AppSettings> {
  const obj = await chrome.storage.local.get(STORAGE_KEYS.settings);
  const stored = obj[STORAGE_KEYS.settings] as unknown;
  return mergeSettings(stored);
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
}

/** Restrict storage.local to extension trusted contexts so content scripts cannot read API keys. */
export async function lockStorageAccess(): Promise<void> {
  try {
    await (
      chrome.storage.local as unknown as {
        setAccessLevel(level: string): Promise<void>;
      }
    ).setAccessLevel(STORAGE_ACCESS_LEVEL);
  } catch {
    // Some platforms/versions may not support this; ignore
  }
}

export function mergeSettings(stored?: unknown): AppSettings {
  const def = defaultSettings();
  if (!stored || typeof stored !== 'object') return def;

  const raw = stored as Record<string, unknown>;

  // Already v2
  if (raw.schemaVersion === 2) {
    const storedProviderId = pickProviderId(raw.providerId, def.providerId);
    // flowtranslate-free pointed at an unprovisioned hostname. Normalize the
    // legacy default in memory so existing installations recover immediately.
    const providerId =
      storedProviderId === 'flowtranslate-free' ? 'chrome-translator' : storedProviderId;
    const deeplKey = extractDeeplKey(raw);
    return {
      schemaVersion: 2,
      providerId,
      providers: { deepl: { apiKey: deeplKey } },
    };
  }

  // v1 or unknown → migrate
  return migrateV1ToV2(raw);
}

/**
 * v1 → v2 migration (plan §7.3):
 * 1. Backup handled by ensureMigratedSettings
 * 2. Manual DeepL with non-empty key → keep DeepL
 * 3. Everyone else → chrome-translator
 * 4. Drop glossary, styles, site rules, reading mode, free cloud, cache UI
 */
export function migrateV1ToV2(stored: Record<string, unknown>): AppSettings {
  const deeplKey = extractDeeplKey(stored);
  const mode = stored.providerMode;
  const active = typeof stored.activeProvider === 'string' ? stored.activeProvider : '';

  // Plan: "如果旧用户处于 manual DeepL 且 Key 非空，迁移后继续选择 DeepL"
  if (mode === 'manual' && deeplKey && (active === 'deepl' || active === '')) {
    return {
      schemaVersion: 2,
      providerId: 'deepl',
      providers: { deepl: { apiKey: deeplKey } },
    };
  }

  // Explicit chrome-translator in manual mode
  if (mode === 'manual' && active === 'chrome-translator') {
    return {
      schemaVersion: 2,
      providerId: 'chrome-translator',
      providers: { deepl: { apiKey: deeplKey } },
    };
  }

  return {
    schemaVersion: 2,
    providerId: 'chrome-translator',
    providers: { deepl: { apiKey: deeplKey } },
  };
}

/** Alias used by tests and load path. */
export function migrateSettings(stored: unknown): AppSettings {
  if (!stored || typeof stored !== 'object') return defaultSettings();
  const raw = stored as Record<string, unknown>;
  if (raw.schemaVersion === 2) return mergeSettings(raw);
  return migrateV1ToV2(raw);
}

/**
 * Persist v1 backup once, then write migrated v2.
 * Call from background init so migration is durable.
 */
export async function ensureMigratedSettings(): Promise<AppSettings> {
  const obj = await chrome.storage.local.get([
    STORAGE_KEYS.settings,
    STORAGE_KEYS.settingsV1Backup,
  ]);
  const stored = obj[STORAGE_KEYS.settings] as unknown;
  if (!stored || typeof stored !== 'object') {
    const def = defaultSettings();
    await chrome.storage.local.set({ [STORAGE_KEYS.settings]: def });
    return def;
  }
  const raw = stored as Record<string, unknown>;
  if (raw.schemaVersion === 2) {
    return mergeSettings(raw);
  }

  // Backup original v1 once
  if (!obj[STORAGE_KEYS.settingsV1Backup]) {
    await chrome.storage.local.set({ [STORAGE_KEYS.settingsV1Backup]: stored });
  }

  const migrated = migrateV1ToV2(raw);
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: migrated });
  return migrated;
}

function extractDeeplKey(stored: Record<string, unknown>): string {
  const providers = stored.providers as Record<string, { apiKey?: string }> | undefined;
  const key = providers?.deepl?.apiKey;
  return typeof key === 'string' ? key.trim() : '';
}

function pickProviderId(v: unknown, fallback: ProviderId): ProviderId {
  if (typeof v === 'string' && isProviderId(v)) return v;
  return fallback;
}

/** Listen for settings changes (options save; background syncs). */
export function onSettingsChange(cb: (settings: AppSettings) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const change = changes[STORAGE_KEYS.settings];
    if (change?.newValue) cb(mergeSettings(change.newValue));
  });
}
