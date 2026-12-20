// Capture QA screenshots of key game states: node scripts/shots.mjs [outDir] [mobile]
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const out = process.argv[2] ?? 'artifacts/shots';
const mobile = process.argv[3] === 'mobile';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chromium', args: ['--use-angle=d3d11', '--enable-gpu', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage(
  mobile
    ? { viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 720 } },
);
const logs = [];
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && logs.push(`${m.type()}: ${m.text()}`));
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
await page.goto('http://127.0.0.1:5188/');
await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__?.phase === 'menu', null, { timeout: 60000 });
await page.waitForTimeout(800);
await page.screenshot({ path: `${out}/01-menu.png` });
await page.click('[data-action="to-select"]');
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/02-select.png` });
await page.click('#btn-start');
await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__?.phase === 'playing', null, { timeout: 20000 });
await page.evaluate(() => window.__ATOMIC__.freezeEnemies());
await page.waitForTimeout(1200);
await page.screenshot({ path: `${out}/03-classroom.png` });
const states = ['corridor', 'office', 'lobby', 'yard', 'enemy-close'];
for (const [i, s] of states.entries()) {
  await page.evaluate((n) => window.__THREE_GAME_TEST_HOOKS__.setState(n), s);
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${out}/${String(i + 4).padStart(2, '0')}-${s}.png` });
}
await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__.setState('caught'));
await page.waitForTimeout(900);
await page.screenshot({ path: `${out}/09-catching.png` });
await page.waitForTimeout(2400);
await page.screenshot({ path: `${out}/10-caught.png` });
const diag = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__);
fs.writeFileSync(`${out}/diag.json`, JSON.stringify({ diag, logs }, null, 2));
console.log(JSON.stringify({ renderer: diag.renderer, canvas: diag.canvas, enemy: diag.enemy, loaded: diag.enemyModelLoaded, logs: logs.slice(0, 15) }, null, 1));
await browser.close();
