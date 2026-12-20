// Measure frame time + draw calls in key states: node scripts/perf.mjs [quality]
import { chromium } from '@playwright/test';

const quality = process.argv[2] ?? 'high';
const browser = await chromium.launch({ channel: 'chromium', args: ['--use-angle=d3d11', '--enable-gpu', '--disable-frame-rate-limit', '--disable-gpu-vsync'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.addInitScript((q) => {
  localStorage.setItem('atomic-escape:settings', JSON.stringify({ sensitivity: 1, volume: 0, quality: q, invertY: false, enemies: ['jamshid'] }));
}, quality);
await page.goto('http://127.0.0.1:5188/');
await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__?.phase === 'menu', null, { timeout: 60000 });
await page.click('[data-action="to-select"]');
await page.click('#btn-start');
await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__?.phase === 'playing');
await page.evaluate(() => window.__ATOMIC__.freezeEnemies());
const out = {};
for (const s of ['classroom', 'corridor', 'lobby', 'yard', 'enemy-close']) {
  if (s !== 'classroom') await page.evaluate((n) => window.__THREE_GAME_TEST_HOOKS__.setState(n), s);
  await page.waitForTimeout(600);
  out[s] = await page.evaluate(
    () =>
      new Promise((res) => {
        const times = [];
        let last = performance.now();
        const tick = (t) => {
          times.push(t - last);
          last = t;
          if (times.length < 90) requestAnimationFrame(tick);
          else {
            times.sort((a, b) => a - b);
            const d = window.__THREE_GAME_DIAGNOSTICS__;
            res({ medianMs: +times[45].toFixed(1), p90Ms: +times[81].toFixed(1), calls: d.renderer.calls, tris: d.renderer.triangles, dpr: d.canvas.dpr });
          }
        };
        requestAnimationFrame(tick);
      }),
  );
}
console.log(quality, JSON.stringify(out));
await browser.close();
