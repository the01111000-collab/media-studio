import type { ReactNode } from 'react';
import { useSettings } from '../../settings';
import { Icon } from '../../components/Icon';
import { TEXT_PRESETS, type Aspect, type Project, type TextItem, type TextStyle } from './model';
import type { LoadedAsset } from './assets';
import type { DictKey } from '../../i18n';

export type Action = { icon: string; label: DictKey; hint?: DictKey; onClick: () => void; disabled?: boolean; danger?: boolean; active?: boolean };

export function ActionBar({ actions, help }: { actions: Action[]; help?: string }) {
  const { t, mode } = useSettings();
  const beginner = mode === 'beginner';
  return (
    <div className="ve-actions-wrap">
      {beginner && help && <p className="ve-help">{help}</p>}
      <div className="ve-actions" role="toolbar">
        {actions.map((a) => (
          <button
            key={a.label}
            className={`ve-act ${a.danger ? 'danger' : ''}`}
            onClick={a.onClick}
            disabled={a.disabled}
            aria-pressed={a.active}
            title={a.hint ? t(a.hint) : undefined}
          >
            <Icon name={a.icon} size={beginner ? 26 : 22} />
            <span>{t(a.label)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

const COLORS = ['#ffffff', '#ffd400', '#ff5a3c', '#34c759', '#3aa0ff', '#000000'];

export function TextEditor({
  item,
  onChange,
  children,
}: {
  item: TextItem;
  onChange: (patch: Partial<TextItem>, record?: boolean) => void;
  children?: ReactNode;
}) {
  const { t } = useSettings();
  const styles: TextStyle[] = ['title', 'subtitle', 'label'];
  return (
    <div className="ve-text-editor">
      <textarea
        value={item.text}
        rows={2}
        placeholder={t('ve.text.placeholder')}
        onFocus={() => onChange({}, true)}
        onChange={(e) => onChange({ text: e.target.value }, false)}
        aria-label={t('ve.text.label')}
      />
      <div className="ve-row">
        <span className="ve-row-label">{t('ve.text.style')}</span>
        <div className="chips">
          {styles.map((s) => (
            <button
              key={s}
              className="chip"
              aria-pressed={item.style === s}
              onClick={() => {
                const pr = TEXT_PRESETS[s];
                onChange({ style: s, size: pr.size, y: pr.y, x: pr.x, box: pr.box, color: s === 'label' ? pr.color : item.color === TEXT_PRESETS.label.color ? '#ffffff' : item.color });
              }}
            >
              {t(`ve.style.${s}` as DictKey)}
            </button>
          ))}
        </div>
      </div>
      <div className="ve-row">
        <span className="ve-row-label">{t('ve.text.color')}</span>
        <div className="chips">
          {COLORS.map((c) => (
            <button
              key={c}
              className="swatch"
              style={{ background: c }}
              aria-pressed={item.color.toLowerCase() === c}
              aria-label={c}
              onClick={() => onChange({ color: c })}
            />
          ))}
          <label className="switch" style={{ minHeight: 40, marginLeft: 6 }}>
            <input type="checkbox" checked={item.box} onChange={(e) => onChange({ box: e.target.checked })} />
            {t('ve.text.box')}
          </label>
        </div>
      </div>
      <div className="ve-row">
        <span className="ve-row-label">{t('ve.text.size')}</span>
        <input
          type="range"
          min={0.025}
          max={0.2}
          step={0.005}
          value={item.size}
          onPointerDown={() => onChange({}, true)}
          onChange={(e) => onChange({ size: +e.target.value }, false)}
          aria-label={t('ve.text.size')}
        />
      </div>
      <div className="ve-row">
        <span className="ve-row-label">{t('ve.text.pos')}</span>
        <div className="chips">
          {(
            [
              ['ve.pos.top', 0.12],
              ['ve.pos.middle', 0.5],
              ['ve.pos.bottom', 0.88],
            ] as [DictKey, number][]
          ).map(([k, y]) => (
            <button key={k} className="chip" aria-pressed={Math.abs(item.y - y) < 0.02 && Math.abs(item.x - 0.5) < 0.02} onClick={() => onChange({ y, x: 0.5 })}>
              {t(k)}
            </button>
          ))}
        </div>
      </div>
      <p className="ve-help small">{t('ve.text.dragHint')}</p>
      {children}
    </div>
  );
}

export function AspectPicker({ value, onChange }: { value: Aspect; onChange: (a: Aspect) => void }) {
  const { t } = useSettings();
  const list: [Aspect, DictKey][] = [
    ['16:9', 've.aspect.16:9'],
    ['9:16', 've.aspect.9:16'],
    ['1:1', 've.aspect.1:1'],
    ['4:5', 've.aspect.4:5'],
    ['4:3', 've.aspect.4:3'],
  ];
  return (
    <div className="ve-text-editor">
      <div className="ve-row">
        <span className="ve-row-label">{t('ve.aspect')}</span>
        <div className="chips">
          {list.map(([a, k]) => (
            <button key={a} className="chip" aria-pressed={value === a} onClick={() => onChange(a)}>
              {a} <small>{t(k)}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function VolumeRow({ value, onStart, onChange }: { value: number; onStart: () => void; onChange: (v: number) => void }) {
  const { t } = useSettings();
  return (
    <div className="ve-text-editor">
      <div className="ve-row">
        <span className="ve-row-label">
          {t('ve.volume')} {Math.round(value * 100)}%
        </span>
        <input type="range" min={0} max={2} step={0.05} value={value} onPointerDown={onStart} onChange={(e) => onChange(+e.target.value)} aria-label={t('ve.volume')} />
      </div>
    </div>
  );
}

export function describeSelection(p: Project, id: string | null, assets: Map<string, LoadedAsset>): 'none' | 'video' | 'image' | 'text' | 'audio' {
  if (!id) return 'none';
  const c = p.clips.find((x) => x.id === id);
  if (c) return assets.get(c.assetId)?.meta.kind === 'image' ? 'image' : 'video';
  if (p.texts.some((x) => x.id === id)) return 'text';
  if (p.audio.some((x) => x.id === id)) return 'audio';
  return 'none';
}
