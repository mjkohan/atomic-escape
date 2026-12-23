import { ENEMIES } from '../content/enemies';
import { Storage, faDigits, formatTime, type Settings } from '../core/Storage';
import { TEXT, fill } from '../content/text';

export type ScreenId = 'loading' | 'menu' | 'select' | 'help' | 'settings' | 'records' | 'pause' | 'caught' | 'victory' | 'none';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

export interface UiActions {
  start(enemies: string[]): void;
  resume(): void;
  restart(): void;
  quit(): void;
  settingsChanged(s: Settings): void;
  click(): void;
}

/** DOM-based RTL Persian UI: screens, HUD, prompts, subtitles. */
export class UI {
  current: ScreenId = 'loading';
  private readonly history: ScreenId[] = [];
  private selected = new Set<string>();
  private subtitleTimer = 0;
  private toastTimer = 0;
  private lastMeterShown = -1;

  constructor(
    private settings: Settings,
    private readonly actions: UiActions,
  ) {
    // one enemy per run: older saves may hold several
    this.selected = new Set([settings.enemies.find((id) => ENEMIES.some((e) => e.id === id)) ?? ENEMIES[0].id]);
    document.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
      if (!btn) return;
      this.actions.click();
      this.handle(btn.dataset.action!);
    });
    this.applyText();
    this.bindSettings();
    this.bindRunOptions();
    this.renderEnemies();
  }

  private handle(action: string): void {
    switch (action) {
      case 'to-select':
        this.go('select');
        break;
      case 'to-help':
        this.go('help');
        break;
      case 'to-settings':
        this.go('settings');
        break;
      case 'to-records':
        this.renderRecords();
        this.go('records');
        break;
      case 'to-menu':
        this.history.length = 0;
        this.show('menu');
        break;
      case 'back':
        this.show(this.history.pop() ?? 'menu');
        break;
      case 'start':
        if (this.selected.size) {
          this.settings.enemies = [...this.selected];
          Storage.saveSettings(this.settings);
          this.actions.start([...this.selected]);
        }
        break;
      case 'resume':
        this.actions.resume();
        break;
      case 'restart':
        this.actions.restart();
        break;
      case 'quit':
        this.actions.quit();
        break;
      case 'clear-records':
        Storage.clearRecords();
        this.renderRecords();
        break;
    }
  }

  go(id: ScreenId): void {
    this.history.push(this.current);
    this.show(id);
  }

  show(id: ScreenId): void {
    this.current = id;
    document.querySelectorAll<HTMLElement>('.screen').forEach((el) => el.classList.add('hidden'));
    if (id !== 'none') document.getElementById(`screen-${id}`)?.classList.remove('hidden');
    if (id === 'select') this.renderEnemies();
    if (id === 'settings') this.syncSettings();
    const focus = document.querySelector<HTMLElement>(`#screen-${id} .btn.primary`);
    focus?.focus({ preventScroll: true });
  }

  setLoading(p: number): void {
    $('#load-bar').style.width = `${Math.round(p * 100)}%`;
  }

  // ------------------------------------------------------------- enemies
  private renderEnemies(): void {
    const grid = $('#enemy-grid');
    grid.innerHTML = '';
    for (const e of ENEMIES) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `enemy-card${this.selected.has(e.id) ? ' selected' : ''}`;
      card.setAttribute('aria-pressed', String(this.selected.has(e.id)));
      card.innerHTML = `
        <img src="${import.meta.env.BASE_URL}ui/${e.id}.jpg" alt="" onerror="this.style.visibility='hidden'" />
        <div>
          <div class="name"></div>
          <div class="role"></div>
          <div class="desc"></div>
        </div>
        <span class="tick">${this.selected.has(e.id) ? '✓' : ''}</span>`;
      card.querySelector('.name')!.textContent = e.name;
      card.querySelector('.role')!.textContent = e.title;
      card.querySelector('.desc')!.textContent = e.description;
      card.addEventListener('click', () => {
        this.actions.click();
        this.selected = new Set([e.id]);
        this.renderEnemies();
      });
      grid.appendChild(card);
    }
    // placeholder slot for future enemies
    {
      const lock = document.createElement('div');
      lock.className = 'enemy-card locked';
      lock.innerHTML = `<div class="portrait" style="display:grid;place-items:center;font-size:1.6rem">?</div><div><div class="name">به‌زودی…</div><div class="desc">دشمن جدید در به‌روزرسانی بعدی</div></div>`;
      grid.appendChild(lock);
    }
    ($('#btn-start') as HTMLButtonElement).disabled = this.selected.size === 0;
  }

  // --------------------------------------------------------- run options
  private bindRunOptions(): void {
    const inf = $<HTMLInputElement>('#opt-infinite-stamina');
    inf.checked = this.settings.infiniteStamina;
    inf.addEventListener('change', () => {
      this.settings.infiniteStamina = inf.checked;
      Storage.saveSettings(this.settings);
    });
  }

  // ------------------------------------------------------------ settings
  private bindSettings(): void {
    const sens = $<HTMLInputElement>('#set-sens');
    const vol = $<HTMLInputElement>('#set-vol');
    const q = $<HTMLSelectElement>('#set-quality');
    const inv = $<HTMLInputElement>('#set-invert');
    const commit = () => {
      this.settings.sensitivity = Number(sens.value);
      this.settings.volume = Number(vol.value);
      this.settings.quality = q.value as Settings['quality'];
      this.settings.invertY = inv.checked;
      Storage.saveSettings(this.settings);
      this.syncSettings();
      this.actions.settingsChanged(this.settings);
    };
    for (const el of [sens, vol, q, inv]) el.addEventListener('input', commit);
    this.syncSettings();
  }

  private syncSettings(): void {
    $<HTMLInputElement>('#set-sens').value = String(this.settings.sensitivity);
    $<HTMLInputElement>('#set-vol').value = String(this.settings.volume);
    $<HTMLSelectElement>('#set-quality').value = this.settings.quality;
    $<HTMLInputElement>('#set-invert').checked = this.settings.invertY;
    $('#set-sens-out').textContent = faDigits(this.settings.sensitivity.toFixed(2));
    $('#set-vol-out').textContent = faDigits(Math.round(this.settings.volume * 100));
  }

  // ------------------------------------------------------------- records
  private recordRows(table: HTMLElement, highlight?: number): void {
    const list = Storage.records();
    if (!list.length) {
      table.innerHTML = '<tr><td class="muted">هنوز کسی فرار نکرده…</td></tr>';
      return;
    }
    table.innerHTML = `<tr><th>رتبه</th><th>زمان</th><th>تاریخ</th><th>${TEXT.records.modeHeader}</th></tr>`;
    list.slice(0, 5).forEach((r, i) => {
      const tr = document.createElement('tr');
      if (i === highlight) tr.className = 'me';
      const date = new Date(r.date);
      tr.innerHTML = `<td>${faDigits(i + 1)}</td><td>${formatTime(r.time)}</td><td>${date.toLocaleDateString('fa-IR')}</td><td class="mode"></td>`;
      if (r.infiniteStamina) tr.querySelector('.mode')!.textContent = TEXT.records.infiniteStamina;
      table.appendChild(tr);
    });
  }

  private renderRecords(): void {
    this.recordRows($('#records-table'));
    const s = Storage.stats();
    $('#records-stats').innerHTML = `<span>فرارها: <b>${faDigits(s.escapes)}</b></span><span>دولتی‌ها: <b>${faDigits(s.captures)}</b></span>`;
  }

  /** Put text.json strings into the static HUD and end screens. */
  private applyText(): void {
    $('#app-version').textContent = `v${__APP_VERSION__}`;
    $('#opt-infinite-stamina-label').textContent = TEXT.options.infiniteStamina;
    $('#meter .meter-label span').textContent = TEXT.hud.meterLabel;
    $('#study-hint').textContent = TEXT.hud.studyHint;
    $('#help-zeyno-title').textContent = TEXT.help.zeynoTitle;
    for (const step of TEXT.help.zeynoSteps) {
      const li = document.createElement('li');
      li.textContent = step;
      $('#help-zeyno-steps').appendChild(li);
    }
    $('#transfer-label').textContent = TEXT.phoneMode.transferLabel;
    $('#screen-victory h2').textContent = TEXT.victory.title;
    $('#screen-victory h2 + p').textContent = TEXT.victory.text;
  }

  showVictory(time: number, rank: number): void {
    $('#victory-time').textContent = formatTime(time);
    const best = Storage.records()[0];
    $('#victory-best').textContent = rank === 0 ? TEXT.victory.newRecord : best ? fill(TEXT.victory.bestRecord, { time: formatTime(best.time) }) : '';
    this.recordRows($('#victory-table'), rank);
    this.show('victory');
  }

  showCaught(title: string, sub: string): void {
    $('#caught-text').textContent = title;
    $('#caught-sub').textContent = sub;
    // restart the slam animation
    const t = $('#caught-text');
    t.style.animation = 'none';
    void t.offsetWidth;
    t.style.animation = '';
    this.show('caught');
  }

  // ----------------------------------------------------------------- HUD
  hud(visible: boolean): void {
    $('#hud').classList.toggle('hidden', !visible);
  }

  touch(visible: boolean): void {
    $('#touch-layer').classList.toggle('hidden', !visible);
  }

  /** Per-run HUD: meter label, and which touch buttons make sense. */
  setMode(meterLabel: string, phoneMode: boolean, hasLight: boolean): void {
    $('#meter .meter-label span').textContent = meterLabel;
    document.body.classList.toggle('phone-mode', phoneMode);
    document.body.classList.toggle('no-light', !hasLight);
  }

  /** Music transfer progress 0..1, or null to hide the bar. */
  setTransfer(p: number | null): void {
    $('#transfer').classList.toggle('hidden', p === null);
    $('#transfer-fill').style.width = `${(p ?? 0) * 100}%`;
  }

  setTimer(t: number): void {
    $('#timer-value').textContent = formatTime(t);
  }

  setMeter(v: number, falling: boolean): void {
    const shown = Math.round(v);
    $('#meter-fill').style.width = `${v.toFixed(1)}%`;
    if (shown !== this.lastMeterShown) {
      $('#meter-value').textContent = `${faDigits(shown)}٪`;
      this.lastMeterShown = shown;
    }
    const m = $('#meter');
    m.classList.toggle('warn', v >= 70 && v < 99.5);
    m.classList.toggle('max', v >= 99.5);
    m.classList.toggle('down', falling);
  }

  setObjective(text: string, flash = true): void {
    const el = $('#objective');
    if (el.textContent === text) return;
    el.textContent = text;
    if (flash) {
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }
  }

  setKeys(labels: string[]): void {
    const el = $('#keys');
    el.innerHTML = '';
    for (const l of labels) {
      const c = document.createElement('span');
      c.className = 'key-chip';
      c.textContent = `🔑 ${l}`;
      el.appendChild(c);
    }
  }

  setPrompt(text: string | null, locked = false, key = 'E'): void {
    const p = $('#prompt');
    $('#crosshair').classList.toggle('active', !!text);
    if (!text) {
      p.classList.add('hidden');
      return;
    }
    p.classList.remove('hidden');
    p.classList.toggle('locked', locked);
    $('#prompt-key').textContent = key;
    $('#prompt-text').textContent = text;
  }

  subtitle(speaker: string, text: string, seconds: number, loud = false): void {
    $('#subtitle-speaker').textContent = speaker ? `${speaker}:` : '';
    $('#subtitle-text').textContent = text;
    const el = $('#subtitle');
    el.classList.remove('hidden');
    el.classList.toggle('loud', loud);
    this.subtitleTimer = seconds;
  }

  toast(text: string, seconds = 2.6): void {
    const el = $('#toast');
    el.textContent = text;
    el.classList.remove('hidden');
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
    el.style.animationDuration = `${seconds}s`;
    this.toastTimer = seconds;
  }

  setStamina(v: number, show: boolean): void {
    $('#stamina-fill').style.width = `${v * 100}%`;
    document.querySelector('.hud-stamina')!.classList.toggle('show', show);
  }

  setStudying(on: boolean): void {
    $('#study-hint').classList.toggle('hidden', !on);
  }

  setHidden(on: boolean): void {
    $('#locker-vents').classList.toggle('hidden', !on);
    $('#crosshair').classList.toggle('hidden', on);
  }

  clickToPlay(on: boolean): void {
    $('#click-to-play').classList.toggle('hidden', !on);
  }

  tick(dt: number): void {
    if (this.subtitleTimer > 0) {
      this.subtitleTimer -= dt;
      if (this.subtitleTimer <= 0) $('#subtitle').classList.add('hidden');
    }
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) $('#toast').classList.add('hidden');
    }
  }

  clearTransient(): void {
    this.subtitleTimer = 0;
    $('#subtitle').classList.add('hidden');
    $('#toast').classList.add('hidden');
    this.setPrompt(null);
    this.setStudying(false);
    this.setHidden(false);
  }
}
