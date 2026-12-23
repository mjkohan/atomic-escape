import { TEXT } from './text';

const J = TEXT.enemies.jamshid;
const Z = TEXT.enemies.zeyno;

export interface VoiceLine {
  id: string;
  /** Subtitle text, from text.json. The audio is a random segment of voiceClips. */
  text: string;
  /** Which AI moments may use this line. */
  moments: Array<'patrol' | 'spot' | 'search' | 'lost' | 'catch'>;
}

/**
 * Rules of a run:
 * - keys: torch from the start, find the office key, then the exit key.
 * - phone: bright map and no light; taking the phone causes a blackout, and
 *   its light raises the exposure counter. Yazdan holds the exit key.
 */
export type GameMode = 'keys' | 'phone';

/**
 * Enemy roster. Add a new entry here (plus its GLB, portrait and voice clips)
 * to make another enemy selectable. One enemy is active per run.
 */
export interface EnemyDefinition {
  id: string;
  name: string;
  title: string;
  description: string;
  mode: GameMode;
  model: string;
  /** Uniform scale applied to the model. */
  scale: number;
  walkSpeed: number;
  runSpeed: number;
  /** Vision range in metres in the dark. */
  sightRange: number;
  /** Vision half-angle in degrees. */
  sightHalfAngle: number;
  hearingMultiplier: number;
  /** Sees the player only while their light is on; touching them still catches. */
  sensesLightOnly?: boolean;
  /** Recordings to cut random 5-second segments from. Files under 5 s are ignored. */
  voiceClips: string[];
  voiceLines: VoiceLine[];
  catchText: { subtitle: string; screenTitle: string; screenLines: string[] };
  /** Fallback body colour used by the procedural stand-in if the GLB fails. */
  tint: number;
}

export const ENEMIES: EnemyDefinition[] = [
  {
    id: 'jamshid',
    name: J.name,
    title: J.title,
    description: J.description,
    mode: 'keys',
    model: 'models/jamshid.glb',
    scale: 1,
    walkSpeed: 1.4,
    // Below the player's sprint (4.3) even at a full meter, so he can be looped.
    runSpeed: 2.5,
    sightRange: 15,
    sightHalfAngle: 55,
    hearingMultiplier: 1,
    tint: 0x2f3236,
    voiceClips: ['audio/clip-a.ogg', 'audio/clip-b.ogg', 'audio/holla.ogg'],
    voiceLines: [
      { id: 'baghaei', text: J.voiceLines.baghaei, moments: ['patrol', 'search'] },
      { id: 'ridi', text: J.voiceLines.ridi, moments: ['spot'] },
      { id: 'jagh', text: J.voiceLines.jagh, moments: ['lost', 'patrol'] },
      { id: 'oom', text: J.voiceLines.oom, moments: ['search', 'patrol'] },
    ],
    catchText: TEXT.catch,
  },
  {
    id: 'zeyno',
    name: Z.name,
    title: Z.title,
    description: Z.description,
    mode: 'phone',
    model: 'models/zeyno.glb',
    scale: 1,
    walkSpeed: 1.5,
    runSpeed: 2.8,
    sightRange: 11,
    sightHalfAngle: 60,
    hearingMultiplier: 0.5,
    sensesLightOnly: true,
    tint: 0x3fc4a4,
    voiceClips: ['audio/zeyno-a.ogg', 'audio/zeyno-b.ogg'],
    voiceLines: [
      { id: 'waves', text: Z.voiceLines.waves, moments: ['patrol', 'search'] },
      { id: 'headache', text: Z.voiceLines.headache, moments: ['patrol', 'lost'] },
      { id: 'light', text: Z.voiceLines.light, moments: ['spot'] },
      { id: 'where', text: Z.voiceLines.where, moments: ['search', 'lost'] },
    ],
    catchText: Z.catch,
  },
];

/** Yazdan: holds the exit key in phone mode and trades it for music. */
export const YAZDAN = {
  id: 'yazdan',
  name: TEXT.yazdan.name,
  model: 'models/yazdan.glb',
  tint: 0x3a2c26,
  /** Cut into random 5-second segments while the player is near. */
  nearClips: ['audio/yazdan-near-a.ogg'],
  /** Too short to cut: played whole, mixed with the segments above. */
  nearWhole: ['audio/yazdan-near-b.ogg'],
  transferClip: 'audio/yazdan-transfer.ogg',
  doneClip: 'audio/yazdan-done.ogg',
};

export function enemyById(id: string): EnemyDefinition | undefined {
  return ENEMIES.find((enemy) => enemy.id === id);
}
