import type { Quality } from '../world/Level';

export interface Settings {
  sensitivity: number;
  volume: number;
  quality: Quality;
  invertY: boolean;
  enemies: string[];
  /** Cheat: sprint never runs out. Runs played with it are marked in the records. */
  infiniteStamina: boolean;
}

export interface RunRecord {
  time: number;
  date: string;
  enemies: string[];
  /** True when the run used infinite stamina. */
  infiniteStamina?: boolean;
}

export interface Stats {
  escapes: number;
  captures: number;
}

const KEY_SETTINGS = 'atomic-escape:settings';
const KEY_RECORDS = 'atomic-escape:records';
const KEY_STATS = 'atomic-escape:stats';

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

function readArray<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode / quota */
  }
}

function defaultQuality(): Quality {
  const coarse = matchMedia('(pointer: coarse)').matches;
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 8;
  if (coarse) return mem >= 6 ? 'medium' : 'low';
  return 'high';
}

export const Storage = {
  loadSettings(): Settings {
    return read<Settings>(KEY_SETTINGS, { sensitivity: 1, volume: 0.9, quality: defaultQuality(), invertY: false, enemies: ['jamshid'], infiniteStamina: false });
  },
  saveSettings(s: Settings): void {
    write(KEY_SETTINGS, s);
  },
  records(): RunRecord[] {
    return readArray<RunRecord>(KEY_RECORDS).sort((a, b) => a.time - b.time);
  },
  /** Add a finished run; returns its rank (0 = new best). */
  addRecord(r: RunRecord): number {
    const list = [...this.records(), r].sort((a, b) => a.time - b.time).slice(0, 10);
    write(KEY_RECORDS, list);
    return list.indexOf(r);
  },
  stats(): Stats {
    return read<Stats>(KEY_STATS, { escapes: 0, captures: 0 });
  },
  bumpStat(k: keyof Stats): void {
    const s = this.stats();
    s[k] += 1;
    write(KEY_STATS, s);
  },
  clearRecords(): void {
    write(KEY_RECORDS, []);
    write(KEY_STATS, { escapes: 0, captures: 0 });
  },
};

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
export function faDigits(s: string | number): string {
  return String(s).replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]);
}

export function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const cs = Math.floor((seconds * 10) % 10);
  return faDigits(`${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${cs}`);
}
