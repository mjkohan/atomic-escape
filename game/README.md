# Atomic Escape

A first-person horror-comedy escape game set at midnight in Tehran's Atomic Energy High School.
Built with Three.js, TypeScript and Vite. Created by [@lilatomic](https://t.me/lilatomic).

## Run locally

Requires Node 20 or newer.

```bash
npm install
npm run dev        # http://127.0.0.1:5188
```

## Controls

| Desktop | Mobile | Action |
|---|---|---|
| WASD | left-side joystick | move |
| mouse | drag on the right side | look |
| Shift | دویدن | sprint |
| E | تعامل | interact: doors, lockers, keys |
| Q (hold) | خر زدن (hold) | lower the Anti-Revolutionary Meter (Jamshid only) |
| F | 🔦 | flashlight, or the phone light in Zeyno's mode |
| Esc | ❚❚ | pause |

## Production build

```bash
npm run build      # outputs a static site in dist/ (about 3.5 MB)
npm run preview    # serve dist/ at http://127.0.0.1:4188
```

`dist/` is plain static files, so any web server or static host can serve it: nginx, Caddy, GitHub Pages, Netlify, Cloudflare Pages.

## Deploy with Docker

```bash
docker build -t atomic-escape .
docker run -d --name atomic-escape -p 8080:80 --restart unless-stopped atomic-escape
# open http://SERVER_IP:8080
```

The image builds the game and serves it with nginx (gzip and cache headers are set in `deploy/nginx.conf`).
Put it behind HTTPS (Caddy, Traefik, or nginx with certbot), because mobile browsers need HTTPS for fullscreen and pointer lock.

## Deploy without Docker

```bash
npm ci && npm run build
scp -r dist/* user@server:/var/www/atomic-escape/
```

Point nginx at that folder; `deploy/nginx.conf` works as a starting point.

## Tests

```bash
npx playwright install chromium
npm test           # desktop and mobile gameplay flows
```

## Content

- **Enemy roster:** `src/content/enemies.ts`. Add an entry, a GLB in `public/models/` and a portrait in `public/ui/<id>.jpg` to add a new selectable enemy. One enemy is active per run, and its `mode` sets the rules:
  - `keys` (Jamshid): torch from the start, find the office key, then the exit key.
  - `phone` (Zeyno): bright map, no light. Taking the phone from Sediq's office causes a blackout. The phone light raises the exposure counter and makes the player visible; in the dark only touching Zeyno is fatal. Yazdan, in class B or C, trades the exit key for music.
- **Voice clips:** `public/audio/`, listed per character in `enemies.ts`. Every line plays a random 5-second segment (`src/audio/voiceSegments.ts`). Recordings shorter than 5 seconds are never cut or picked. Yazdan's `nearWhole`, `transferClip` and `doneClip` are played whole.
- **Lighting per mode:** the `LIGHTING` table in `src/world/Level.ts`. Exposure rates: `EXPOSURE` in `src/game/Game.ts`.
- **Characters:** Zeyno and Yazdan are built from Jamshid's rig by `art/build_characters.py`; the command is at the top of the file.
- **3D models:** made in Blender (`public/models/jamshid.glb`, `public/models/props.glb`).
