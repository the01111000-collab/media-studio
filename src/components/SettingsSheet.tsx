import { useEffect } from 'react';
import { useSettings, type Mode, type Theme } from '../settings';
import type { Lang } from '../i18n';
import { Icon } from './Icon';

export function SettingsSheet({ onClose }: { onClose: () => void }) {
  const { t, lang, setLang, theme, setTheme, mode, setMode } = useSettings();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const seg = <T extends string>(value: T, set: (v: T) => void, opts: { v: T; label: string; sub?: string }[]) => (
    <div className="seg" role="group">
      {opts.map((o) => (
        <button key={o.v} aria-pressed={value === o.v} onClick={() => set(o.v)}>
          {o.label}
          {o.sub && <small>{o.sub}</small>}
        </button>
      ))}
    </div>
  );

  return (
    <div className="overlay" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={t('settings.title')} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2>{t('settings.title')}</h2>
          <button className="btn ghost icon-only" onClick={onClose} aria-label={t('common.close')}>
            <Icon name="x" />
          </button>
        </div>
        <div className="settings-list">
          <div>
            <div className="section-title">{t('settings.mode')}</div>
            {seg<Mode>(mode, setMode, [
              { v: 'beginner', label: t('settings.mode.beginner'), sub: t('settings.mode.beginner.sub') },
              { v: 'pro', label: t('settings.mode.pro'), sub: t('settings.mode.pro.sub') },
            ])}
          </div>
          <div>
            <div className="section-title">{t('settings.lang')}</div>
            {seg<Lang>(lang, setLang, [
              { v: 'th', label: 'ไทย' },
              { v: 'en', label: 'English' },
            ])}
          </div>
          <div>
            <div className="section-title">{t('settings.theme')}</div>
            {seg<Theme>(theme, setTheme, [
              { v: 'auto', label: t('settings.theme.auto') },
              { v: 'light', label: t('settings.theme.light') },
              { v: 'dark', label: t('settings.theme.dark') },
            ])}
          </div>
          <div className="tip" style={{ marginTop: 0 }}>
            <Icon name="info" />
            <div>{t('settings.about')}</div>
          </div>
        </div>
        <button className="btn primary big block" style={{ marginTop: 18 }} onClick={onClose}>
          {t('common.done')}
        </button>
      </div>
    </div>
  );
}
