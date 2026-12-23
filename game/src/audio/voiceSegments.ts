/** Length of every random voice segment, in seconds. */
export const SEGMENT_SECONDS = 5;

export interface VoiceSource {
  url: string;
  /** Duration in seconds (0 when the file failed to load). */
  duration: number;
}

export interface VoiceSegment {
  url: string;
  start: number;
  end: number;
}

/** Two segments of the same recording closer than this sound like a repeat. */
const MIN_SHIFT = 1.5;

/**
 * Cut a random 5-second segment from a character's recordings.
 * Recordings shorter than 5 seconds are never used. Longer recordings are
 * picked more often because they hold more distinct segments. `last` is the
 * character's previous segment, avoided when there is an alternative.
 */
export function pickSegment(sources: VoiceSource[], rnd: () => number, last?: VoiceSegment | null): VoiceSegment | null {
  const usable = sources.filter((s) => s.duration >= SEGMENT_SECONDS);
  if (!usable.length) return null;
  const total = usable.reduce((sum, s) => sum + s.duration, 0);
  const roll = (): VoiceSegment => {
    let r = rnd() * total;
    const source = usable.find((s) => (r -= s.duration) < 0) ?? usable[usable.length - 1];
    const start = rnd() * (source.duration - SEGMENT_SECONDS);
    return { url: source.url, start, end: start + SEGMENT_SECONDS };
  };
  let pick = roll();
  for (let i = 0; i < 8 && last && pick.url === last.url && Math.abs(pick.start - last.start) < MIN_SHIFT; i++) pick = roll();
  return pick;
}
