import { expect, test, type Page } from '@playwright/test';
import { SEGMENT_SECONDS, pickSegment, type VoiceSegment } from '../src/audio/voiceSegments';
import { createSeededRandom } from '../src/utils/random';

type Diag = {
  phase: string;
  meter: number;
  keys: string[];
  hidden: boolean;
  enemy: { state: string; anim: string; sees: boolean; position: { x: number; z: number } } | null;
  player: { position: { x: number; z: number } };
  enemyModelLoaded: boolean;
  lighting: string;
  hasPhone: boolean;
  light: { device: string; active: boolean };
  deal: string;
  npc: { x: number; z: number } | null;
  voiceLog: Array<{ speaker: string; url: string; start: number; length: number }>;
};

const diag = (page: Page) => page.evaluate(() => (window as unknown as { __THREE_GAME_DIAGNOSTICS__: Diag }).__THREE_GAME_DIAGNOSTICS__);
const atomic = (page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(([f, a]) => (window as unknown as { __ATOMIC__: Record<string, (...x: unknown[]) => unknown> }).__ATOMIC__[f as string](...(a as unknown[])), [fn, args] as const);

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
}

async function startGame(page: Page, enemy: 'جمشید' | 'زینو' = 'جمشید'): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as unknown as { __THREE_GAME_DIAGNOSTICS__?: Diag }).__THREE_GAME_DIAGNOSTICS__?.phase === 'menu', null, { timeout: 60_000 });
  await expect(page.locator('.game-title')).toBeVisible();
  await expect(page.locator('.creator')).toHaveAttribute('href', 'https://t.me/lilatomic');
  await page.click('[data-action="to-select"]');
  await page.click(`.enemy-card:has-text("${enemy}")`);
  await expect(page.locator('.enemy-card.selected .name')).toHaveText(enemy);
  await page.click('#btn-start');
  await page.waitForFunction(() => (window as unknown as { __THREE_GAME_DIAGNOSTICS__: Diag }).__THREE_GAME_DIAGNOSTICS__.phase === 'playing');
}

test.describe('Atomic Escape', () => {
  test.setTimeout(90_000);

  test('menu, enemy select and RTL HUD', async ({ page }) => {
    const errors = watchErrors(page);
    await startGame(page);
    expect(await page.getAttribute('html', 'dir')).toBe('rtl');
    await expect(page.locator('#hud')).toBeVisible();
    await expect(page.locator('#objective')).toContainText('صدیق');
    const d = await diag(page);
    expect(d.enemyModelLoaded).toBe(true);
    expect(d.enemy).not.toBeNull();
    expect(errors).toEqual([]);
  });

  test('player moves with real input', async ({ page }, info) => {
    await startGame(page);
    await atomic(page, 'freezeEnemies');
    const before = (await diag(page)).player.position;
    if (info.project.name.includes('mobile')) {
      await expect(page.locator('#touch-layer')).toBeVisible();
      const vp = page.viewportSize()!;
      const x = vp.width * 0.18;
      const y = vp.height * 0.7;
      const id = 7;
      await page.dispatchEvent('#touch-layer', 'pointerdown', { pointerId: id, clientX: x, clientY: y, isPrimary: true, pointerType: 'touch' });
      for (let i = 1; i <= 6; i++) await page.dispatchEvent('#touch-layer', 'pointermove', { pointerId: id, clientX: x, clientY: y - i * 10, pointerType: 'touch' });
      await page.waitForTimeout(700);
      await page.dispatchEvent('#touch-layer', 'pointerup', { pointerId: id, clientX: x, clientY: y - 60, pointerType: 'touch' });
    } else {
      await page.keyboard.down('KeyW');
      await page.waitForTimeout(700);
      await page.keyboard.up('KeyW');
    }
    const after = (await diag(page)).player.position;
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(0.4);
  });

  test('«خر زدن» lowers the meter', async ({ page }, info) => {
    test.skip(info.project.name.includes('mobile'), 'keyboard path');
    await startGame(page);
    await atomic(page, 'freezeEnemies');
    await atomic(page, 'enemyTo', 3, 17);
    await atomic(page, 'setMeter', 60);
    await page.keyboard.down('KeyQ');
    await page.waitForTimeout(1500);
    await page.keyboard.up('KeyQ');
    await expect.poll(async () => (await diag(page)).meter).toBeLessThan(55);
  });

  test('hide in a locker and come out', async ({ page }) => {
    await startGame(page);
    await atomic(page, 'freezeEnemies');
    await atomic(page, 'use', 'locker_0');
    await expect.poll(async () => (await diag(page)).hidden).toBe(true);
    await expect(page.locator('#locker-vents')).toBeVisible();
    await atomic(page, 'use', 'locker_0');
    await expect.poll(async () => (await diag(page)).hidden).toBe(false);
  });

  test('full escape: office key, exit key, exit door, yard', async ({ page }) => {
    const errors = watchErrors(page);
    await startGame(page);
    await atomic(page, 'freezeEnemies');
    await atomic(page, 'enemyTo', 2, 2);
    // locked office door first
    await atomic(page, 'use', 'd_office');
    await expect(page.locator('#toast')).toContainText('قفل');
    await atomic(page, 'use', 'officeKey');
    await atomic(page, 'use', 'd_office');
    await atomic(page, 'use', 'exitKey');
    await expect.poll(async () => (await diag(page)).keys.sort()).toEqual(['exitKey', 'officeKey']);
    await atomic(page, 'use', 'exit');
    await atomic(page, 'teleport', 22, 25, Math.PI);
    await page.keyboard.down('KeyW');
    await page.waitForFunction(() => (window as unknown as { __THREE_GAME_DIAGNOSTICS__: Diag }).__THREE_GAME_DIAGNOSTICS__.phase === 'won', null, { timeout: 15_000 });
    await page.keyboard.up('KeyW');
    await expect(page.locator('#screen-victory')).toBeVisible();
    await expect(page.locator('#victory-time')).not.toBeEmpty();
    const stored = await page.evaluate(() => localStorage.getItem('atomic-escape:records'));
    expect(JSON.parse(stored!).length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test('Jamshid chases and catches: «دولتی میخورم»', async ({ page }) => {
    await startGame(page);
    await atomic(page, 'teleport', 12, 9.5, -Math.PI / 2);
    await atomic(page, 'giveKey', 'officeKey');
    await atomic(page, 'enemyTo', 16, 9.5, 'chase');
    await page.waitForFunction(() => {
      const p = (window as unknown as { __THREE_GAME_DIAGNOSTICS__: Diag }).__THREE_GAME_DIAGNOSTICS__.phase;
      return p === 'catching' || p === 'caught';
    }, null, { timeout: 15_000 });
    await page.waitForFunction(() => (window as unknown as { __THREE_GAME_DIAGNOSTICS__: Diag }).__THREE_GAME_DIAGNOSTICS__.phase === 'caught', null, { timeout: 8_000 });
    await expect(page.locator('#caught-text')).toHaveText('دولتی میخورم');
    await page.click('#screen-caught [data-action="restart"]');
    await page.waitForFunction(() => (window as unknown as { __THREE_GAME_DIAGNOSTICS__: Diag }).__THREE_GAME_DIAGNOSTICS__.phase === 'playing');
  });

  test('without a key Jamshid only wanders and never catches', async ({ page }) => {
    await startGame(page);
    await atomic(page, 'teleport', 12, 9.5, -Math.PI / 2);
    await atomic(page, 'enemyTo', 13, 9.5, 'chase');
    await page.waitForTimeout(3000);
    const d = await diag(page);
    expect(d.phase).toBe('playing');
    expect(d.enemy?.state).toBe('wander');
  });

  test('pause menu', async ({ page }, info) => {
    test.skip(info.project.name.includes('mobile'), 'keyboard path');
    await startGame(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('#screen-pause')).toBeVisible();
    await page.click('#screen-pause [data-action="resume"]');
    await expect(page.locator('#screen-pause')).toBeHidden();
  });
});

test.describe('voice segments', () => {
  const sources = [
    { url: 'short', duration: 4.99 },
    { url: 'a', duration: 12 },
    { url: 'b', duration: 9 },
  ];

  test('always 5 s, in bounds, never from a short recording, varied', () => {
    const rnd = createSeededRandom(5);
    let last: VoiceSegment | null = null;
    const starts = new Set<string>();
    const used = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const seg: VoiceSegment = pickSegment(sources, rnd, last)!;
      const src = sources.find((s) => s.url === seg.url)!;
      expect(seg.end - seg.start).toBeCloseTo(SEGMENT_SECONDS, 6);
      expect(seg.start).toBeGreaterThanOrEqual(0);
      expect(seg.end).toBeLessThanOrEqual(src.duration + 1e-9);
      starts.add(`${seg.url}:${seg.start.toFixed(1)}`);
      used.add(seg.url);
      last = seg;
    }
    expect([...used].sort()).toEqual(['a', 'b']);
    expect(starts.size).toBeGreaterThan(50);
    expect(pickSegment([sources[0]], rnd)).toBeNull();
  });

  test('Jamshid speaks and catches with varied segments', async ({ page }) => {
    await startGame(page);
    for (let i = 0; i < 12; i++) await atomic(page, 'bark');
    let log = (await diag(page)).voiceLog.filter((v) => v.speaker === 'jamshid');
    expect(log.length).toBeGreaterThanOrEqual(12);
    for (const v of log) expect(v.length).toBeCloseTo(5, 3);
    expect(new Set(log.map((v) => v.url)).size).toBeGreaterThan(1);
    expect(new Set(log.map((v) => `${v.url}:${v.start.toFixed(1)}`)).size).toBeGreaterThan(8);
    expect(log.some((v) => v.url.includes('bara-man'))).toBe(false);
    // the catch line is random too, not the start of one file
    await page.evaluate(() => (window as unknown as { __THREE_GAME_TEST_HOOKS__: { setState(s: string): Promise<unknown> } }).__THREE_GAME_TEST_HOOKS__.setState('caught'));
    log = (await diag(page)).voiceLog.filter((v) => v.speaker === 'jamshid');
    expect(log[log.length - 1].length).toBeCloseTo(5, 3);
    expect(log[log.length - 1].start).toBeGreaterThan(0);
  });
});

test.describe('Zeyno mode', () => {
  test.setTimeout(90_000);

  /** Start a run, park the enemy far away and take the phone. */
  async function withPhone(page: Page): Promise<void> {
    await startGame(page, 'زینو');
    await atomic(page, 'freezeEnemies');
    await atomic(page, 'enemyTo', 33.5, 5.5);
    await atomic(page, 'teleport', 4.5, 9.5, 0);
    await atomic(page, 'use', 'phone');
    await expect.poll(async () => (await diag(page)).hasPhone).toBe(true);
  }

  test('one enemy at a time', async ({ page }) => {
    await startGame(page, 'زینو');
    await expect(page.locator('#meter .meter-label span')).toHaveText('کنتورِ امواج');
    await expect(page.locator('.enemy-card.selected')).toHaveCount(1);
  });

  test('full escape: phone, blackout, music for Yazdan, exit', async ({ page }) => {
    const errors = watchErrors(page);
    await startGame(page, 'زینو');
    await atomic(page, 'freezeEnemies');
    await atomic(page, 'enemyTo', 33.5, 5.5);
    let d = await diag(page);
    expect(d.lighting).toBe('bright');
    expect(d.light).toEqual({ device: 'none', active: false });
    expect(d.meter).toBe(0);
    await atomic(page, 'toggleLight');
    await atomic(page, 'use', 'd_office');
    await expect(page.locator('#toast')).toBeHidden();
    expect((await diag(page)).light.active).toBe(false);

    await atomic(page, 'use', 'phone');
    await expect.poll(async () => (await diag(page)).lighting).toBe('blackout');
    d = await diag(page);
    expect(d.light).toEqual({ device: 'phone', active: true });
    await expect(page.locator('#objective')).toContainText('یزدان');

    const npc = d.npc!;
    await atomic(page, 'teleport', npc.x + 1.5, npc.z, Math.PI / 2);
    await atomic(page, 'use', 'yazdan');
    await expect(page.locator('#subtitle')).toContainText('آهنگ داری؟');
    // walking away cancels the transfer
    await atomic(page, 'use', 'yazdan');
    await expect(page.locator('#transfer')).toBeVisible();
    await atomic(page, 'teleport', 21, 9.5, 0);
    await expect.poll(async () => (await diag(page)).deal).toBe('asked');
    await expect(page.locator('#transfer')).toBeHidden();
    expect((await diag(page)).keys).toEqual([]);
    // staying completes it
    await atomic(page, 'teleport', npc.x + 1.5, npc.z, Math.PI / 2);
    await atomic(page, 'use', 'yazdan');
    await expect.poll(async () => (await diag(page)).deal, { timeout: 15_000 }).toBe('done');
    d = await diag(page);
    expect(d.keys).toEqual(['exitKey']);
    const yazdan = d.voiceLog.filter((v) => v.speaker === 'yazdan').map((v) => v.url);
    expect(yazdan.slice(-2)).toEqual(['audio/yazdan-transfer.ogg', 'audio/yazdan-done.ogg']);

    await atomic(page, 'use', 'exit');
    await atomic(page, 'teleport', 22, 25, Math.PI);
    await page.keyboard.down('KeyW');
    await page.waitForFunction(() => (window as unknown as { __THREE_GAME_DIAGNOSTICS__: Diag }).__THREE_GAME_DIAGNOSTICS__.phase === 'won', null, { timeout: 15_000 });
    await page.keyboard.up('KeyW');
    expect(errors).toEqual([]);
  });

  test('light raises exposure and gives you away; darkness hides you', async ({ page }) => {
    await withPhone(page);
    const m0 = (await diag(page)).meter;
    await expect.poll(async () => (await diag(page)).meter).toBeGreaterThan(m0 + 4);
    await atomic(page, 'toggleLight');
    const m1 = (await diag(page)).meter;
    await expect.poll(async () => (await diag(page)).meter).toBeLessThan(m1 - 3);
    // dark: standing 3 m in front of Zeyno (facing +z on reset) stays unseen
    const e = (await diag(page)).enemy!;
    await atomic(page, 'enemyTo', 12, 9.5, 'investigate');
    await atomic(page, 'teleport', 15, 9.5, 0);
    for (let i = 0; i < 5; i++) {
      await page.waitForTimeout(200);
      const d = await diag(page);
      expect(d.enemy!.sees).toBe(false);
      expect(d.phase).toBe('playing');
    }
    expect(e).not.toBeNull();
    // full counter with the light on: Zeyno comes for the player
    await atomic(page, 'enemyTo', 33.5, 5.5, 'patrol');
    await atomic(page, 'teleport', 4.5, 9.5, 0);
    await atomic(page, 'toggleLight');
    await atomic(page, 'setMeter', 100);
    await expect.poll(async () => (await diag(page)).enemy!.state).toBe('hunt');
    await atomic(page, 'toggleLight');
    await expect.poll(async () => (await diag(page)).enemy!.state).not.toBe('hunt');
  });

  test('touching Zeyno in the dark still catches', async ({ page }) => {
    await withPhone(page);
    await atomic(page, 'toggleLight');
    await page.waitForTimeout(3300);
    await atomic(page, 'teleport', 12, 9.5, 0);
    await atomic(page, 'enemyTo', 12.6, 9.5);
    await expect.poll(async () => (await diag(page)).phase).toMatch(/catching|caught/);
    await expect(page.locator('#caught-text')).toHaveText('گوشی‌ات ضبط شد', { timeout: 8_000 });
  });

  test('before the phone Zeyno is harmless', async ({ page }) => {
    await startGame(page, 'زینو');
    await atomic(page, 'teleport', 12, 9.5, 0);
    await atomic(page, 'enemyTo', 12.6, 9.5);
    await page.waitForTimeout(1500);
    const d = await diag(page);
    expect(d.phase).toBe('playing');
    expect(d.enemy!.state).toBe('wander');
  });
});
