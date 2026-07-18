// FlowTranslate message protocol.
// Direction: content <-> background <-> ui(options).
// All messages use the "FT:" prefix for security allowlist filtering.
// Content scripts never see API keys and cannot specify arbitrary request URLs.

import type {
  AppSettings,
  JobStatus,
  ProviderError,
  Segment,
  SegmentError,
  SegmentResult,
} from './types';

export const MSG = {
  // content -> background
  START: 'FT:START',
  ENQUEUE: 'FT:ENQUEUE',
  RESTORE: 'FT:RESTORE',
  CONTENT_READY: 'FT:CONTENT_READY',
  BUMP_PRIORITY: 'FT:BUMP_PRIORITY',
  // background -> content (and local translator bridge)
  APPLY_RESULTS: 'FT:APPLY_RESULTS',
  SHOW_ERROR: 'FT:SHOW_ERROR',
  STOP: 'FT:STOP',
  PING: 'FT:PING',
  LOCAL_TRANSLATOR_PROBE: 'FT:LOCAL_TRANSLATOR_PROBE',
  LOCAL_TRANSLATE: 'FT:LOCAL_TRANSLATE',
  LOCAL_TRANSLATE_CANCEL: 'FT:LOCAL_TRANSLATE_CANCEL',
  // ui <-> background
  GET_STATUS: 'FT:GET_STATUS',
  STATUS: 'FT:STATUS',
  GET_SETTINGS: 'FT:GET_SETTINGS',
  SAVE_SETTINGS: 'FT:SAVE_SETTINGS',
  SETTINGS_SAVED: 'FT:SETTINGS_SAVED',
  START_FROM_UI: 'FT:START_FROM_UI',
  TEST_PROVIDER: 'FT:TEST_PROVIDER',
  TEST_PROVIDER_RESULT: 'FT:TEST_PROVIDER_RESULT',
} as const;

export type MessageType = (typeof MSG)[keyof typeof MSG];

export interface BaseMessage {
  type: MessageType;
  tabId?: number;
  requestId?: string;
}

// content -> background
export interface StartMsg extends BaseMessage {
  type: typeof MSG.START;
  url: string;
  providerId: string;
}
export interface EnqueueMsg extends BaseMessage {
  type: typeof MSG.ENQUEUE;
  url: string;
  segments: Segment[];
}
export interface RestoreMsg extends BaseMessage {
  type: typeof MSG.RESTORE;
}
export interface ContentReadyMsg extends BaseMessage {
  type: typeof MSG.CONTENT_READY;
  url: string;
}
export interface BumpPriorityMsg extends BaseMessage {
  type: typeof MSG.BUMP_PRIORITY;
  ids: string[];
  priority: 0 | 1;
}

// background -> content
export interface ApplyResultsMsg extends BaseMessage {
  type: typeof MSG.APPLY_RESULTS;
  results: SegmentResult[];
  errors: SegmentError[];
}
export interface ShowErrorMsg extends BaseMessage {
  type: typeof MSG.SHOW_ERROR;
  message: string;
}
export interface StopMsg extends BaseMessage {
  type: typeof MSG.STOP;
}
export interface PingMsg extends BaseMessage {
  type: typeof MSG.PING;
}

// ui <-> background
export interface GetStatusMsg extends BaseMessage {
  type: typeof MSG.GET_STATUS;
}
export interface StatusMsg extends BaseMessage {
  type: typeof MSG.STATUS;
  status: JobStatus;
}
export interface GetSettingsMsg extends BaseMessage {
  type: typeof MSG.GET_SETTINGS;
}
export interface SaveSettingsMsg extends BaseMessage {
  type: typeof MSG.SAVE_SETTINGS;
  settings: AppSettings;
}
export interface SettingsSavedMsg extends BaseMessage {
  type: typeof MSG.SETTINGS_SAVED;
  ok: boolean;
}
export interface StartFromUiMsg extends BaseMessage {
  type: typeof MSG.START_FROM_UI;
  tabId: number;
}
export interface TestProviderMsg extends BaseMessage {
  type: typeof MSG.TEST_PROVIDER;
  providerId: string;
  apiKey?: string;
}
export interface TestProviderResultMsg extends BaseMessage {
  type: typeof MSG.TEST_PROVIDER_RESULT;
  ok: boolean;
  latencyMs?: number;
  message?: string;
  error?: ProviderError;
}

/** Background → content: probe Translator API in document context. */
export interface LocalTranslatorProbeMsg extends BaseMessage {
  type: typeof MSG.LOCAL_TRANSLATOR_PROBE;
}

/** Background → content: run local translation. */
export interface LocalTranslateMsg extends BaseMessage {
  type: typeof MSG.LOCAL_TRANSLATE;
  requestId: string;
  segments: Array<{ id: string; text: string }>;
}

export interface LocalTranslateCancelMsg extends BaseMessage {
  type: typeof MSG.LOCAL_TRANSLATE_CANCEL;
  requestId: string;
}

export type RuntimeMessage =
  | StartMsg
  | EnqueueMsg
  | RestoreMsg
  | ContentReadyMsg
  | BumpPriorityMsg
  | ApplyResultsMsg
  | ShowErrorMsg
  | StopMsg
  | PingMsg
  | LocalTranslatorProbeMsg
  | LocalTranslateMsg
  | LocalTranslateCancelMsg
  | GetStatusMsg
  | StatusMsg
  | GetSettingsMsg
  | SaveSettingsMsg
  | SettingsSavedMsg
  | StartFromUiMsg
  | TestProviderMsg
  | TestProviderResultMsg;

/** Type guard: accept only valid messages with the FT: prefix. */
export function isRuntimeMessage(v: unknown): v is RuntimeMessage {
  if (!v || typeof v !== 'object') return false;
  const t = (v as { type?: unknown }).type;
  return typeof t === 'string' && t.startsWith('FT:');
}

/** Messages that must be persisted in the background (others are forwarded only). */
export const PERSISTENT_MESSAGES = new Set<MessageType>([MSG.START, MSG.ENQUEUE, MSG.RESTORE]);
