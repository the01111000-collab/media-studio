import { useSettings } from '../../settings';
import { Icon } from '../../components/Icon';
import { AUDIO_FORMATS, IMAGE_FORMATS, VIDEO_FORMATS, type Custom, type MediaInfo, type Preset, type QualityChoice } from '../../media/types';
import type { DictKey } from '../../i18n';
import { EMAIL_LIMIT_MB } from '../../media/plan';

const PRESETS: { id: Preset; icon: string; title: DictKey; desc: DictKey }[] = [
  { id: 'line', icon: 'chat', title: 'preset.line', desc: 'preset.line.desc' },
  { id: 'social', icon: 'globe', title: 'preset.social', desc: 'preset.social.desc' },
  { id: 'storage', icon: 'drive', title: 'preset.storage', desc: 'preset.storage.desc' },
  { id: 'email', icon: 'mail', title: 'preset.email', desc: 'preset.email.desc' },
  { id: 'convert', icon: 'convert', title: 'preset.convert', desc: 'preset.convert.desc' },
];

type Props = {
  files: MediaInfo[];
  preset: Preset;
  custom: Custom;
  onPreset: (p: Preset) => void;
  onCustom: (patch: Partial<Custom>) => void;
};

export function OptionsPanel({ files, preset, custom, onPreset, onCustom }: Props) {
  const { t, mode } = useSettings();
  const hasVideo = files.some((f) => f.kind === 'video' && f.hasVideo);
  const hasAudio = files.some((f) => f.kind === 'audio' || (f.kind === 'video' && !f.hasVideo));
  const hasImage = files.some((f) => f.kind === 'image');
  const pro = mode === 'pro';

  return (
    <>
      <div className="presets" role="group" aria-label={t('compress.step2')}>
        {PRESETS.map((p) => (
          <button key={p.id} className="preset" aria-pressed={preset === p.id} onClick={() => onPreset(p.id)}>
            <span className="p-ico">
              <Icon name={p.icon} />
            </span>
            <span>
              <b>{t(p.title)}</b>
              <span>{t(p.desc, { mb: EMAIL_LIMIT_MB })}</span>
            </span>
          </button>
        ))}
      </div>

      {(preset === 'convert' || pro) && (
        <div className="card panel" style={{ marginTop: 14 }}>
          <div className="section-title">
            <Icon name="convert" size={18} /> {t('convert.title')}
          </div>
          {hasVideo && (
            <FormatPicker
              label={t('convert.video')}
              value={custom.videoTarget}
              main={['mp4', 'mov', 'webm', 'gif', 'mp3']}
              all={[...VIDEO_FORMATS, 'gif', ...AUDIO_FORMATS]}
              labels={{ gif: t('fmt.gif'), mp3: t('fmt.mp3FromVideo'), m4a: 'M4A (' + t('fmt.audioOnly') + ')', wav: 'WAV (' + t('fmt.audioOnly') + ')', aac: 'AAC (' + t('fmt.audioOnly') + ')', ogg: 'OGG (' + t('fmt.audioOnly') + ')', opus: 'OPUS (' + t('fmt.audioOnly') + ')', flac: 'FLAC (' + t('fmt.audioOnly') + ')' }}
              onChange={(v) => onCustom({ videoTarget: v as Custom['videoTarget'] })}
            />
          )}
          {hasAudio && (
            <FormatPicker
              label={t('convert.audio')}
              value={custom.audioTarget}
              main={['mp3', 'm4a', 'wav']}
              all={[...AUDIO_FORMATS]}
              onChange={(v) => onCustom({ audioTarget: v as Custom['audioTarget'] })}
            />
          )}
          {hasImage && (
            <FormatPicker
              label={t('convert.image')}
              value={custom.imageTarget}
              main={['keep', 'jpg', 'png', 'webp']}
              all={['keep', ...IMAGE_FORMATS]}
              labels={{ keep: t('fmt.keep') }}
              onChange={(v) => onCustom({ imageTarget: v as Custom['imageTarget'] })}
            />
          )}
          {!pro && (
            <p className="small muted" style={{ margin: '12px 0 0' }}>
              {t('convert.hint')}
            </p>
          )}
        </div>
      )}

      {pro && <ProPanel files={files} custom={custom} onCustom={onCustom} hasVideo={hasVideo} hasAudio={hasAudio || hasVideo} hasImage={hasImage} />}
    </>
  );
}

function FormatPicker({
  label,
  value,
  main,
  all,
  labels = {},
  onChange,
}: {
  label: string;
  value: string;
  main: string[];
  all: string[];
  labels?: Record<string, string>;
  onChange: (v: string) => void;
}) {
  const { t } = useSettings();
  const lbl = (v: string) => labels[v] ?? v.toUpperCase();
  const others = all.filter((v) => !main.includes(v));
  return (
    <div className="field">
      <div className="label">{label}</div>
      <div className="chips">
        {main.map((v) => (
          <button key={v} className="chip" aria-pressed={value === v} onClick={() => onChange(v)}>
            {lbl(v)}
          </button>
        ))}
        {others.length > 0 && (
          <select
            aria-label={t('fmt.more')}
            value={others.includes(value) ? value : ''}
            onChange={(e) => e.target.value && onChange(e.target.value)}
            style={{ width: 'auto', minWidth: 140, borderWidth: 2, borderColor: others.includes(value) ? 'var(--accent)' : undefined }}
          >
            <option value="">{t('fmt.more')}</option>
            {others.map((v) => (
              <option key={v} value={v}>
                {lbl(v)}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}

const QUALITIES: (QualityChoice | 'copy')[] = ['copy', 'very-high', 'high', 'medium', 'low', 'very-low'];

function ProPanel({
  files,
  custom: c,
  onCustom,
  hasVideo,
  hasAudio,
  hasImage,
}: {
  files: MediaInfo[];
  custom: Custom;
  onCustom: (p: Partial<Custom>) => void;
  hasVideo: boolean;
  hasAudio: boolean;
  hasImage: boolean;
}) {
  const { t } = useSettings();
  const maxDur = Math.max(0, ...files.map((f) => f.duration ?? 0));
  const isGif = c.videoTarget === 'gif';
  const num = (v: string) => (v.trim() === '' ? null : Math.max(0, Number(v)));

  return (
    <div className="card panel" style={{ marginTop: 14 }}>
      <div className="section-title">
        <Icon name="sliders" size={18} /> {t('pro.title')}
      </div>

      {hasVideo && !isGif && (
        <>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="res">{t('pro.resolution')}</label>
              <select id="res" value={c.resolution} onChange={(e) => onCustom({ resolution: +e.target.value })}>
                <option value={0}>{t('pro.original')}</option>
                {[2160, 1440, 1080, 720, 540, 480, 360].map((r) => (
                  <option key={r} value={r}>
                    {r === 2160 ? '4K (2160p)' : `${r}p`}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="codec">{t('pro.codec')}</label>
              <select id="codec" value={c.videoCodec} onChange={(e) => onCustom({ videoCodec: e.target.value as Custom['videoCodec'] })}>
                <option value="auto">{t('pro.auto')}</option>
                <option value="avc">H.264 ({t('pro.codec.avc')})</option>
                <option value="hevc">H.265/HEVC ({t('pro.codec.hevc')})</option>
                <option value="vp9">VP9</option>
                <option value="av1">AV1</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="q">{t('pro.quality')}</label>
              <select
                id="q"
                value={c.videoQuality}
                onChange={(e) => onCustom({ videoQuality: e.target.value as Custom['videoQuality'], videoBitrateMbps: null })}
              >
                {QUALITIES.map((q) => (
                  <option key={q} value={q}>
                    {t(`q.${q}` as DictKey)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="br">{t('pro.bitrate')}</label>
              <input
                id="br"
                type="number"
                inputMode="decimal"
                min={0.1}
                step={0.5}
                placeholder={t('pro.auto')}
                value={c.videoBitrateMbps ?? ''}
                onChange={(e) => onCustom({ videoBitrateMbps: num(e.target.value) || null })}
              />
            </div>
            <div className="field">
              <label htmlFor="fps">{t('pro.fps')}</label>
              <select id="fps" value={c.fps} onChange={(e) => onCustom({ fps: +e.target.value })}>
                <option value={0}>{t('pro.original')}</option>
                {[60, 30, 25, 24, 15].map((f) => (
                  <option key={f} value={f}>
                    {f} fps
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="size">{t('pro.targetSize')}</label>
              <input
                id="size"
                type="number"
                inputMode="decimal"
                min={1}
                placeholder={t('pro.noLimit')}
                value={c.targetSizeMB ?? ''}
                onChange={(e) => onCustom({ targetSizeMB: num(e.target.value) || null })}
              />
            </div>
          </div>
          <label className="switch">
            <input type="checkbox" checked={c.removeAudio} onChange={(e) => onCustom({ removeAudio: e.target.checked })} />
            {t('pro.removeAudio')}
          </label>
        </>
      )}

      {hasVideo && isGif && (
        <div className="grid-2">
          <div className="field">
            <label htmlFor="gw">{t('pro.gifWidth')}</label>
            <select id="gw" value={c.gifWidth} onChange={(e) => onCustom({ gifWidth: +e.target.value })}>
              {[240, 320, 480, 640, 800].map((w) => (
                <option key={w} value={w}>
                  {w}px
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="gf">{t('pro.fps')}</label>
            <select id="gf" value={c.gifFps} onChange={(e) => onCustom({ gifFps: +e.target.value })}>
              {[6, 8, 10, 12, 15, 20, 25].map((f) => (
                <option key={f} value={f}>
                  {f} fps
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {(hasVideo || hasAudio) && (
        <>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="ab">{t('pro.audioBitrate')}</label>
              <select id="ab" value={c.audioBitrate} onChange={(e) => onCustom({ audioBitrate: +e.target.value })}>
                <option value={0}>{t('pro.auto')}</option>
                {[64, 96, 128, 160, 192, 256, 320].map((b) => (
                  <option key={b} value={b}>
                    {b} kbps
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <span className="label">&nbsp;</span>
              <label className="switch">
                <input type="checkbox" checked={c.mono} onChange={(e) => onCustom({ mono: e.target.checked })} />
                {t('pro.mono')}
              </label>
            </div>
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="ts">{t('pro.trimStart')}</label>
              <input
                id="ts"
                type="number"
                inputMode="decimal"
                min={0}
                step={0.1}
                placeholder="0"
                value={c.trimStart ?? ''}
                onChange={(e) => onCustom({ trimStart: num(e.target.value) })}
              />
            </div>
            <div className="field">
              <label htmlFor="te">{t('pro.trimEnd')}</label>
              <input
                id="te"
                type="number"
                inputMode="decimal"
                min={0}
                step={0.1}
                placeholder={maxDur ? maxDur.toFixed(1) : t('pro.toEnd')}
                value={c.trimEnd ?? ''}
                onChange={(e) => onCustom({ trimEnd: num(e.target.value) })}
              />
            </div>
          </div>
          <div className="hint small muted">{t('pro.trimHint')}</div>
        </>
      )}

      {hasImage && (
        <div className="grid-2">
          <div className="field">
            <label htmlFor="iq">
              {t('pro.imageQuality')}: {Math.round(c.imageQuality * 100)}%
            </label>
            <input id="iq" type="range" min={0.3} max={1} step={0.01} value={c.imageQuality} onChange={(e) => onCustom({ imageQuality: +e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="im">{t('pro.imageMax')}</label>
            <select id="im" value={c.imageMaxSide} onChange={(e) => onCustom({ imageMaxSide: +e.target.value })}>
              <option value={0}>{t('pro.original')}</option>
              {[4096, 3000, 2048, 1600, 1280, 1080, 720].map((s) => (
                <option key={s} value={s}>
                  {s}px
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </div>
  );
}
