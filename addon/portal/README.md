# petkit-local web portal

The desktop portal from `docs/WEB_PORTAL_DESIGN.md` (React + TypeScript + Vite +
`@base-ui/react`). The spec is `docs/prototypes/linear-director-desk.html`; the
stylesheet here is ported from it, so change both together.

```sh
npm ci
npm run build      # type-checks, then writes ../petkit_local/web/portal_dist/
npm run dev        # Vite dev server; proxies /api, /portal/api and /live to
                   # PETKIT_DEV_TARGET (default http://127.0.0.1:8099)
npx prettier@3 --write "src/**/*.{ts,tsx,css}"   # CI checks this
```

The add-on serves the build at `/portal/`, or at `/` with `PETKIT_PORTAL_ROOT=1` (`web/portal.py`); the Dockerfile's
`portal` stage builds it for the image. The portal uses only `/api/v1/*`.
