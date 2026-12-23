/**
 * Unified desktop + touch input. Gameplay reads intents only:
 * move vector, look delta, sprint/study held, interact/flashlight/pause edges.
 */
export class Input {
  readonly move = { x: 0, y: 0 };
  readonly look = { x: 0, y: 0 };
  sprint = false;
  study = false;
  private interactEdge = false;
  private flashEdge = false;
  private pauseEdge = false;
  private readonly keys = new Set<string>();
  private touchMove = { x: 0, y: 0, active: false };
  private touchSprint = false;
  private touchStudy = false;
  sensitivity = 1;
  invertY = false;
  enabled = false;
  /** «خر زدن» exists only in the keys mode. */
  studyEnabled = true;
  touchMode = false;
  private readonly cleanup: Array<() => void> = [];

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.touchMode = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    this.on(window, 'keydown', (e) => this.onKey(e as KeyboardEvent, true));
    this.on(window, 'keyup', (e) => this.onKey(e as KeyboardEvent, false));
    this.on(window, 'blur', () => this.keys.clear());
    this.on(document, 'mousemove', (e) => {
      if (!this.enabled || document.pointerLockElement !== this.canvas) return;
      const me = e as MouseEvent;
      this.look.x += me.movementX * 0.0022 * this.sensitivity;
      this.look.y += me.movementY * 0.0022 * this.sensitivity * (this.invertY ? -1 : 1);
    });
    this.on(canvas, 'mousedown', (e) => {
      if (this.enabled && !this.touchMode && (e as MouseEvent).button === 0) this.requestLock();
    });
    this.bindTouch();
  }

  private on(target: EventTarget, type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions): void {
    target.addEventListener(type, fn, opts);
    this.cleanup.push(() => target.removeEventListener(type, fn, opts));
  }

  requestLock(): void {
    if (this.touchMode) return;
    if (document.pointerLockElement === this.canvas) return;
    try {
      const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      p?.catch?.(() => undefined);
    } catch {
      /* pointer lock unavailable (tests, iframes) */
    }
  }

  releaseLock(): void {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    if (down && (e.code === 'Escape' || e.code === 'KeyP')) {
      this.pauseEdge = true;
      return;
    }
    if (!this.enabled) return;
    if (down) {
      if (e.code === 'KeyE' && !e.repeat) this.interactEdge = true;
      if (e.code === 'KeyF' && !e.repeat) this.flashEdge = true;
      this.keys.add(e.code);
    } else this.keys.delete(e.code);
    if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
  }

  /** Called once per frame before gameplay reads intents. */
  poll(): void {
    let x = 0;
    let y = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) y += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) y -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) x += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) x -= 1;
    if (this.touchMove.active) {
      x = this.touchMove.x;
      y = this.touchMove.y;
    }
    const len = Math.hypot(x, y);
    if (len > 1) {
      x /= len;
      y /= len;
    }
    this.move.x = x;
    this.move.y = y;
    this.sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchSprint;
    this.study = this.studyEnabled && (this.keys.has('KeyQ') || this.keys.has('KeyR') || this.touchStudy);
  }

  consumeLook(): { x: number; y: number } {
    const out = { x: this.look.x, y: this.look.y };
    this.look.x = 0;
    this.look.y = 0;
    return out;
  }

  consumeInteract(): boolean {
    const v = this.interactEdge;
    this.interactEdge = false;
    return v;
  }

  consumeFlashlight(): boolean {
    const v = this.flashEdge;
    this.flashEdge = false;
    return v;
  }

  consumePause(): boolean {
    const v = this.pauseEdge;
    this.pauseEdge = false;
    return v;
  }

  reset(): void {
    this.keys.clear();
    this.touchMove = { x: 0, y: 0, active: false };
    this.touchSprint = false;
    this.touchStudy = false;
    this.interactEdge = false;
    this.flashEdge = false;
    this.look.x = 0;
    this.look.y = 0;
  }

  // ------------------------------------------------------------------ touch
  private bindTouch(): void {
    const zone = document.querySelector<HTMLElement>('#touch-layer');
    const stick = document.querySelector<HTMLElement>('#touch-stick');
    const knob = document.querySelector<HTMLElement>('#touch-knob');
    if (!zone || !stick || !knob) return;
    let moveId: number | null = null;
    let lookId: number | null = null;
    let origin = { x: 0, y: 0 };
    let lastLook = { x: 0, y: 0 };
    const radius = 56;

    const setKnob = (dx: number, dy: number) => {
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
    };

    this.on(zone, 'pointerdown', (ev) => {
      const e = ev as PointerEvent;
      if (!this.enabled) return;
      e.preventDefault();
      const leftHalf = e.clientX < window.innerWidth * 0.42;
      if (leftHalf && moveId === null) {
        moveId = e.pointerId;
        origin = { x: e.clientX, y: e.clientY };
        stick.style.left = `${e.clientX}px`;
        stick.style.top = `${e.clientY}px`;
        stick.classList.add('active');
        this.touchMove.active = true;
        setKnob(0, 0);
      } else if (!leftHalf && lookId === null) {
        lookId = e.pointerId;
        lastLook = { x: e.clientX, y: e.clientY };
      }
      try {
        zone.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic pointers */
      }
    }, { passive: false });

    this.on(zone, 'pointermove', (ev) => {
      const e = ev as PointerEvent;
      if (e.pointerId === moveId) {
        let dx = e.clientX - origin.x;
        let dy = e.clientY - origin.y;
        const l = Math.hypot(dx, dy);
        if (l > radius) {
          dx = (dx / l) * radius;
          dy = (dy / l) * radius;
        }
        setKnob(dx, dy);
        this.touchMove.x = dx / radius;
        this.touchMove.y = -dy / radius;
        // pushing the stick to the rim sprints
        this.touchSprint = this.touchSprint || false;
      } else if (e.pointerId === lookId) {
        const dx = e.clientX - lastLook.x;
        const dy = e.clientY - lastLook.y;
        lastLook = { x: e.clientX, y: e.clientY };
        this.look.x += dx * 0.0052 * this.sensitivity;
        this.look.y += dy * 0.0052 * this.sensitivity * (this.invertY ? -1 : 1);
      }
    });

    const end = (ev: Event) => {
      const e = ev as PointerEvent;
      if (e.pointerId === moveId) {
        moveId = null;
        this.touchMove = { x: 0, y: 0, active: false };
        stick.classList.remove('active');
        setKnob(0, 0);
      }
      if (e.pointerId === lookId) lookId = null;
    };
    this.on(zone, 'pointerup', end);
    this.on(zone, 'pointercancel', end);

    const hold = (id: string, set: (v: boolean) => void) => {
      const el = document.getElementById(id);
      if (!el) return;
      this.on(el, 'pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        set(true);
        el.classList.add('pressed');
      }, { passive: false });
      const up = () => {
        set(false);
        el.classList.remove('pressed');
      };
      this.on(el, 'pointerup', up);
      this.on(el, 'pointercancel', up);
      this.on(el, 'pointerleave', up);
    };
    hold('btn-sprint', (v) => (this.touchSprint = v));
    hold('btn-study', (v) => (this.touchStudy = v));
    const tap = (id: string, fn: () => void) => {
      const el = document.getElementById(id);
      if (!el) return;
      this.on(el, 'pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        fn();
      }, { passive: false });
    };
    tap('btn-interact', () => (this.interactEdge = true));
    tap('btn-flash', () => (this.flashEdge = true));
    tap('btn-pause', () => (this.pauseEdge = true));

    // block page gestures during play
    for (const type of ['touchmove', 'gesturestart', 'dblclick']) {
      this.on(document, type, (e) => {
        if (this.enabled) e.preventDefault();
      }, { passive: false });
    }
  }

  dispose(): void {
    this.cleanup.forEach((fn) => fn());
  }
}
