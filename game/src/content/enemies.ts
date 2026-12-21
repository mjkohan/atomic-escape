import { TEXT } from './text';

const J = TEXT.enemies.jamshid;

/**
 * Enemy roster. Add a new entry here (plus its GLB and voice clips) to make
 * another enemy selectable. The game spawns one Enemy per enabled entry.
 */
export interface VoiceLine {
  id: string;
  /** Subtitle text, from text.json. */
  text: string;
  /** Audio file under /audio, or null for subtitle + synthesized grunt. */
  clip: string | null;
  /** Optional slice of the clip in seconds. */
  start?: number;
  end?: number;
  /** Which AI moments may use this line. */
  moments: Array<'patrol' | 'spot' | 'search' | 'lost' | 'catch'>;
}

export interface EnemyDefinition {
  id: string;
  name: string;
  title: string;
  description: string;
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
  catchClip: string;
  voiceLines: VoiceLine[];
  /** Fallback body colour used by the procedural stand-in if the GLB fails. */
  tint: number;
}

export const ENEMIES: EnemyDefinition[] = [
  {
    id: 'jamshid',
    name: J.name,
    title: J.title,
    description: J.description,
    model: 'models/jamshid.glb',
    scale: 1,
    walkSpeed: 1.4,
    // Below the player's sprint (4.3) even at a full meter, so he can be looped.
    runSpeed: 3.0,
    sightRange: 15,
    sightHalfAngle: 55,
    hearingMultiplier: 1,
    catchClip: 'audio/holla.ogg',
    tint: 0x2f3236,
    voiceLines: [
      { id: 'baghaei', text: J.voiceLines.baghaei, clip: 'audio/clip-a.ogg', start: 0, end: 4.2, moments: ['patrol', 'search'] },
      { id: 'ridi', text: J.voiceLines.ridi, clip: 'audio/bara-man.ogg', start: 0.6, end: 3.9, moments: ['spot'] },
      { id: 'jagh', text: J.voiceLines.jagh, clip: 'audio/clip-b.ogg', start: 0, end: 4.5, moments: ['lost', 'patrol'] },
      { id: 'oom', text: J.voiceLines.oom, clip: 'audio/holla.ogg', start: 5, end: 9.7, moments: ['search', 'patrol'] },
    ],
  },
];

export function enemyById(id: string): EnemyDefinition | undefined {
  return ENEMIES.find((enemy) => enemy.id === id);
}
