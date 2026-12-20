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
| Q (hold) | خر زدن (hold) | lower the Anti-Revolutionary Meter |
| F | 🔦 | flashlight |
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

- **Enemy roster:** `src/content/enemies.ts`. Add an entry, a GLB in `public/models/` and a portrait in `public/ui/<id>.jpg` to add a new selectable enemy.
- **Voice clips:** `public/audio/`. Barks play a random clip and a random 2.5–4.5 s slice of it.
- **3D models:** made in Blender (`public/models/jamshid.glb`, `public/models/props.glb`).
