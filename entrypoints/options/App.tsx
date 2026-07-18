import './style.css';
import { useEffect, useState, useCallback } from 'react';
import { loadSettingsViaBg, saveSettingsViaBg, testProviderViaBg } from '@/ui/messaging';
import { PROVIDER_DESCRIPTORS, isChromeTranslatorAvailable } from '@/providers/registry';
import type { AppSettings, ProductionProviderId, ProviderError } from '@/shared/types';

export default function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [chromeAvailable, setChromeAvailable] = useState(false);

  useEffect(() => {
    void loadSettingsViaBg().then(setSettings);
    void isChromeTranslatorAvailable().then(setChromeAvailable);
  }, []);

  if (!settings) {
    return <div className="ft-options">加载中…</div>;
  }

  return (
    <div className="ft-options">
      <div className="ft-options-header">
        <span className="ft-mark">FT</span>
        <h1>FlowTranslate 设置</h1>
      </div>

      <ProviderSection
        settings={settings}
        chromeAvailable={chromeAvailable}
        onSaved={setSettings}
      />

      <PrivacySection providerId={settings.providerId} />
    </div>
  );
}

function ProviderSection({
  settings,
  chromeAvailable,
  onSaved,
}: {
  settings: AppSettings;
  chromeAvailable: boolean;
  onSaved: (s: AppSettings) => void;
}) {
  const productionId: ProductionProviderId =
    settings.providerId === 'offline' || settings.providerId === 'flowtranslate-free'
      ? 'chrome-translator'
      : settings.providerId;

  const [providerId, setProviderId] = useState<ProductionProviderId>(productionId);
  const [apiKey, setApiKey] = useState(settings.providers.deepl?.apiKey ?? '');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{
    ok: boolean;
    message?: string;
    latencyMs?: number;
    error?: ProviderError;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const options = PROVIDER_DESCRIPTORS.filter((p) => {
    if (p.id === 'chrome-translator' && !chromeAvailable) {
      // Still show but mark unavailable
      return true;
    }
    return true;
  });

  const privacyHost =
    providerId === 'deepl' ? 'api-free.deepl.com / api.deepl.com' : '（本地，不发送正文）';

  const testAndSave = useCallback(async () => {
    setTesting(true);
    setResult(null);
    setSaving(true);
    try {
      const test =
        providerId === 'chrome-translator'
          ? {
              ok: chromeAvailable,
              message: chromeAvailable
                ? '本地翻译可用'
                : '当前环境不可用（需 Chrome 138+ 及支持的语言包）',
            }
          : await testProviderViaBg(providerId, providerId === 'deepl' ? apiKey : undefined);
      setResult(test);

      // Save even if test fails (user may fix network later), except missing DeepL key
      if (providerId === 'deepl' && !apiKey.trim()) {
        setResult({ ok: false, message: '请填写 DeepL API Key' });
        return;
      }

      const next: AppSettings = {
        schemaVersion: 2,
        providerId,
        providers: {
          deepl: { apiKey: providerId === 'deepl' ? apiKey.trim() : apiKey.trim() },
        },
      };
      const ok = await saveSettingsViaBg(next);
      if (ok) onSaved(next);
      if (test.ok) {
        setResult({
          ok: true,
          message: test.message ?? '测试通过并已保存',
          latencyMs: test.latencyMs,
        });
      } else {
        setResult({
          ok: false,
          message: `${test.message ?? '测试失败'}（设置已保存）`,
          latencyMs: test.latencyMs,
          error: test.error,
        });
      }
    } finally {
      setTesting(false);
      setSaving(false);
    }
  }, [providerId, apiKey, chromeAvailable, onSaved]);

  return (
    <section className="ft-section">
      <h2>翻译供应商</h2>

      <div className="ft-field">
        <label className="ft-label">供应商</label>
        <select
          className="ft-select"
          value={providerId}
          onChange={(e) => {
            setProviderId(e.target.value as ProductionProviderId);
            setResult(null);
          }}
        >
          {options.map((p) => (
            <option
              key={p.id}
              value={p.id}
              disabled={p.id === 'chrome-translator' && !chromeAvailable}
            >
              {p.label}
              {p.id === 'chrome-translator' ? '（默认）' : ''}
              {p.id === 'chrome-translator'
                ? chromeAvailable
                  ? '（可用）'
                  : '（当前不可用）'
                : ''}
            </option>
          ))}
        </select>
      </div>

      <p className="ft-note">{options.find((p) => p.id === providerId)?.description}</p>

      {providerId === 'deepl' && (
        <div className="ft-field">
          <label className="ft-label">DeepL API Key</label>
          <input
            className="ft-input"
            type="password"
            value={apiKey}
            placeholder="免费 Key 以 :fx 结尾"
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
          />
        </div>
      )}

      <div className="ft-actions">
        <button
          className="ft-btn ft-btn--primary"
          disabled={testing || saving}
          onClick={() => void testAndSave()}
        >
          {testing || saving ? '测试中…' : '测试并保存'}
        </button>
      </div>

      {result?.ok && (
        <div className="ft-ok">
          {result.message}
          {result.latencyMs != null ? ` · ${result.latencyMs}ms` : ''}
        </div>
      )}
      {result && !result.ok && (
        <div className="ft-error">
          {result.message ?? result.error?.message ?? '失败'}
          {result.error?.kind ? ` (${result.error.kind})` : ''}
        </div>
      )}

      <p className="ft-note">
        当前选择会把可翻译段落的<strong>纯文本</strong>发送到：<code>{privacyHost}</code>
        。不发送页面 URL、Cookie、HTML 或你的其他输入。
      </p>
    </section>
  );
}

function PrivacySection({ providerId }: { providerId: string }) {
  return (
    <section className="ft-section">
      <h2>隐私说明</h2>
      <p className="ft-note">
        FlowTranslate 默认使用 Chrome 内置 Translator API，翻译在本机完成，正文不会发送到云端。
        首次使用时 Chrome 可能下载英文和中文语言包。
      </p>
      <p className="ft-note">
        选择 DeepL 时，正文发送到 DeepL 官方 API，Key 仅保存在本机扩展信任上下文中。
      </p>
      <p className="ft-note">
        当前供应商：<strong>{providerId}</strong>。本扩展不收集遥测、不上传浏览历史。
      </p>
    </section>
  );
}
