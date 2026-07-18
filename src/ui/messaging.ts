// UI <-> background message helpers.
// UI does not access chrome.storage.local directly for secrets path; all go through background.

import { MSG } from '@/shared/messages';
import { defaultSettings } from '@/shared/defaults';
import type { AppSettings, JobStatus, ProviderError } from '@/shared/types';

export async function loadSettingsViaBg(): Promise<AppSettings> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: MSG.GET_SETTINGS })) as {
      settings?: AppSettings;
    };
    return res?.settings ?? defaultSettings();
  } catch {
    return defaultSettings();
  }
}

export async function saveSettingsViaBg(settings: AppSettings): Promise<boolean> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: MSG.SAVE_SETTINGS, settings })) as {
      ok?: boolean;
    };
    return res?.ok ?? false;
  } catch {
    return false;
  }
}

export async function testProviderViaBg(
  providerId: string,
  apiKey?: string,
): Promise<{ ok: boolean; latencyMs?: number; message?: string; error?: ProviderError }> {
  try {
    const res = (await chrome.runtime.sendMessage({
      type: MSG.TEST_PROVIDER,
      providerId,
      apiKey,
    })) as {
      ok?: boolean;
      latencyMs?: number;
      message?: string;
      error?: ProviderError;
    };
    return {
      ok: res?.ok ?? false,
      latencyMs: res?.latencyMs,
      message: res?.message,
      error: res?.error,
    };
  } catch {
    return { ok: false, message: '通信失败' };
  }
}

export async function getStatusViaBg(tabId: number): Promise<JobStatus | null> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: MSG.GET_STATUS, tabId })) as {
      status?: JobStatus;
    };
    return res?.status ?? null;
  } catch {
    return null;
  }
}
