import { expect, test, type Page } from '@playwright/test';

type Diag = {
  phase: string;
  meter: number;
  keys: string[];
  hidden: boolean;
  enemy: { state: string; anim: string } | null;
  player: { position: { x: number; z: number } };
  enemyModelLoaded: boolean;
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

async function startGame(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as unknown as { __THREE_GAME_DIAGNOSTICS__?: Diag }).__THREE_GAME_DIAGNOSTICS__?.phase === 'menu', null, { timeout: 60_000 });
  await expect(page.locator('.game-title')).toBeVisible();
  await expect(page.locator('.creator')).toHaveAttribute('href', 'https://t.me/lilatomic');
  await page.click('[data-action="to-select"]');
  await expect(page.locator('.enemy-card.selected .name')).toHaveText('جمشید');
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
