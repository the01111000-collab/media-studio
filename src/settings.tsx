import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { dict, type Lang, type DictKey } from './i18n';

export type Theme = 'auto' | 'light' | 'dark';
export type Mode = 'beginner' | 'pro';

type Settings = {
  lang: Lang;
  theme: Theme;
  mode: Mode;
  setLang: (l: Lang) => void;
  setTheme: (t: Theme) => void;
  setMode: (m: Mode) => void;
  t: (key: DictKey, vars?: Record<string, string | number>) => string;
};

const Ctx = createContext<Settings | null>(null);

function load<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    if (v && allowed.includes(v)) return v;
  } catch {
    /* โหมดส่วนตัวของ Safari อาจอ่านไม่ได้ */
  }
  return fallback;
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => load('ms.lang', 'th', ['th', 'en'] as const));
  const [theme, setThemeState] = useState<Theme>(() => load('ms.theme', 'auto', ['auto', 'light', 'dark'] as const));
  const [mode, setModeState] = useState<Mode>(() => load('ms.mode', 'beginner', ['beginner', 'pro'] as const));

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const value = useMemo<Settings>(() => {
    const table = dict[lang];
    return {
      lang,
      theme,
      mode,
      setLang: (l) => {
        setLangState(l);
        save('ms.lang', l);
      },
      setTheme: (t) => {
        setThemeState(t);
        save('ms.theme', t);
      },
      setMode: (m) => {
        setModeState(m);
        save('ms.mode', m);
      },
      t: (key, vars) => {
        let s: string = table[key] ?? dict.th[key] ?? key;
        if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
        return s;
      },
    };
  }, [lang, theme, mode]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSettings() {
  const v = useContext(Ctx);
  if (!v) throw new Error('SettingsProvider missing');
  return v;
}
