import { useSettings } from './settings';
import { Icon } from './components/Icon';
import type { DictKey } from './i18n';

const INFO: Record<string, { icon: string; title: DictKey; items: DictKey; round: number }> = {
  video: { icon: 'scissors', title: 'tool.video.title', items: 'soon.video', round: 2 },
  photo: { icon: 'image', title: 'tool.photo.title', items: 'soon.photo', round: 3 },
  frames: { icon: 'frames', title: 'tool.frames.title', items: 'soon.frames', round: 3 },
  watermark: { icon: 'eraser', title: 'tool.watermark.title', items: 'soon.watermark', round: 4 },
};

export function ComingSoon({ tool }: { tool: string }) {
  const { t } = useSettings();
  const info = INFO[tool];
  return (
    <div className="card coming">
      <div className="tool-ico">
        <Icon name={info.icon} size={34} />
      </div>
      <h2 style={{ margin: '0 0 6px' }}>{t(info.title)}</h2>
      <p className="muted" style={{ margin: 0 }}>{t('soon.body', { n: info.round })}</p>
      <ul>
        {t(info.items)
          .split('|')
          .map((s) => (
            <li key={s}>{s}</li>
          ))}
      </ul>
      <div>
        <a className="btn primary big" href="#/compress" style={{ textDecoration: 'none' }}>
          <Icon name="compress" /> {t('soon.tryCompress')}
        </a>
      </div>
    </div>
  );
}
