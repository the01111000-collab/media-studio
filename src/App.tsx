import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useSettings } from './settings';
import { Icon } from './components/Icon';
import { SettingsSheet } from './components/SettingsSheet';
import { Home } from './Home';
import { CompressPage } from './tools/compress/CompressPage';
import { VideoTool } from './tools/video/VideoEditor';
import { PhotoEditor } from './tools/photo/PhotoEditor';
import { FramesTool } from './tools/frames/FramesTool';
import { WatermarkTool } from './tools/watermark/WatermarkTool';
import type { DictKey } from './i18n';

export type Route = 'home' | 'compress' | 'video' | 'photo' | 'frames' | 'watermark';

export type ToolbarActions = {
  canUndo: boolean;
  onUndo: () => void;
  undoHint?: string;
  exportLabel?: string;
  exportHint?: string;
  onExport?: () => void;
  exportDisabled?: boolean;
};

const ToolbarCtx = createContext<(a: ToolbarActions | null) => void>(() => {});
export const useToolbar = () => useContext(ToolbarCtx);

const ToastCtx = createContext<(msg: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

const TITLES: Record<Route, DictKey> = {
  home: 'app.name',
  compress: 'tool.compress.title',
  video: 'tool.video.title',
  photo: 'tool.photo.title',
  frames: 'tool.frames.title',
  watermark: 'tool.watermark.title',
};

function readRoute(): { route: Route; param?: string } {
  const [r, param] = location.hash.replace(/^#\/?/, '').split('/') as [Route, string | undefined];
  return r in TITLES ? { route: r, param } : { route: 'home' };
}

export function App() {
  const { t, mode } = useSettings();
  const [{ route, param }, setRoute] = useState(readRoute);
  const [actions, setActions] = useState<ToolbarActions | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    const on = () => setRoute(readRoute());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  useEffect(() => {
    document.title = route === 'home' ? t('app.name') : `${t(TITLES[route])} · ${t('app.name')}`;
    window.scrollTo(0, 0);
  }, [route, param, t]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(id);
  }, [toast]);

  const go = useCallback((r: Route) => {
    location.hash = r === 'home' ? '' : `/${r}`;
  }, []);

  const beginner = mode === 'beginner';

  return (
    <ToastCtx.Provider value={setToast}>
      <ToolbarCtx.Provider value={setActions}>
        <div className={`app ${mode}`}>
          <header className="topbar">
            {route !== 'home' && (
              <button
                className="btn ghost"
                onClick={() => (route === 'video' && param ? (location.hash = '/video') : go('home'))}
                aria-label={route === 'video' && param ? t('ve.list.title') : t('nav.home')}
              >
                <Icon name="back" />
                <span className="hide-narrow">{route === 'video' && param ? t('ve.list.short') : t('nav.home')}</span>
              </button>
            )}
            <h1>{t(TITLES[route])}</h1>
            {route !== 'home' && actions && (
              <>
                <button
                  className="btn"
                  onClick={actions.onUndo}
                  disabled={!actions.canUndo}
                  title={actions.undoHint ?? t('nav.undo.hint')}
                  aria-label={t('nav.undo')}
                >
                  <Icon name="undo" />
                  {beginner && <span className="hide-narrow">{t('nav.undo')}</span>}
                </button>
                {actions.onExport && (
                  <button
                    className="btn primary"
                    onClick={actions.onExport}
                    disabled={actions.exportDisabled}
                    title={actions.exportHint}
                  >
                    <Icon name="share" />
                    <span>{actions.exportLabel ?? t('nav.export')}</span>
                  </button>
                )}
              </>
            )}
            <button className="btn ghost icon-only" onClick={() => setShowSettings(true)} aria-label={t('settings.title')} title={t('settings.title')}>
              <Icon name="settings" />
            </button>
          </header>

          <main className={`main ${(route === 'video' && param) || route === 'photo' || route === 'watermark' ? 'full' : ''}`}>
            {route === 'home' && <Home go={go} />}
            {route === 'compress' && <CompressPage />}
            {route === 'video' && <VideoTool projectId={param} />}
            {route === 'photo' && <PhotoEditor />}
            {route === 'frames' && <FramesTool />}
            {route === 'watermark' && <WatermarkTool />}
          </main>

          {showSettings && <SettingsSheet onClose={() => setShowSettings(false)} />}
          {toast && (
            <div className="toast" role="status">
              {toast}
            </div>
          )}
        </div>
      </ToolbarCtx.Provider>
    </ToastCtx.Provider>
  );
}
