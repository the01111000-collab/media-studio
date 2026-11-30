import { useSettings } from './settings';
import { Icon } from './components/Icon';
import type { Route } from './App';
import type { DictKey } from './i18n';

type ToolDef = { route: Route; icon: string; title: DictKey; desc: DictKey; ready: boolean; round?: number };

const TOOLS: ToolDef[] = [
  { route: 'compress', icon: 'compress', title: 'tool.compress.title', desc: 'tool.compress.desc', ready: true },
  { route: 'video', icon: 'scissors', title: 'tool.video.title', desc: 'tool.video.desc', ready: true },
  { route: 'photo', icon: 'image', title: 'tool.photo.title', desc: 'tool.photo.desc', ready: true },
  { route: 'frames', icon: 'frames', title: 'tool.frames.title', desc: 'tool.frames.desc', ready: true },
  { route: 'watermark', icon: 'eraser', title: 'tool.watermark.title', desc: 'tool.watermark.desc', ready: false, round: 4 },
];

export function isIosBrowserTab() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone || matchMedia('(display-mode: standalone)').matches;
  return ios && !standalone;
}

export function Home({ go }: { go: (r: Route) => void }) {
  const { t } = useSettings();
  return (
    <>
      <div className="hello">
        <h2>{t('home.hello')}</h2>
        <p>{t('home.sub')}</p>
      </div>
      <div className="tools">
        {TOOLS.map((tool) => (
          <button key={tool.route} className={`tool ${tool.ready ? 'featured' : ''}`} onClick={() => go(tool.route)}>
            <span className="tool-ico">
              <Icon name={tool.icon} size={28} />
            </span>
            <span>
              <h3>{t(tool.title)}</h3>
              <p>{t(tool.desc)}</p>
              {tool.ready ? (
                <span className="badge ok">
                  <Icon name="check" size={14} stroke={3} /> {t('home.ready')}
                </span>
              ) : (
                <span className="badge">{t('home.round', { n: tool.round ?? 2 })}</span>
              )}
            </span>
          </button>
        ))}
      </div>

      {isIosBrowserTab() && (
        <div className="tip">
          <Icon name="share" />
          <div>
            <b>{t('install.title')}</b>
            <br />
            {t('install.body')}
          </div>
        </div>
      )}
      <div className="tip">
        <Icon name="info" />
        <div>{t('home.privacy')}</div>
      </div>
    </>
  );
}
