# public/ — the built dashboard (generated, do not edit)

The backend serves the monitoring dashboard from this folder at `http://localhost:<PORT>/`
(port 3000 by default). Everything here except this README is **build output**:

```
public/
  README.md          <- this file (the only thing kept in git)
  index.html         <- generated
  assets/            <- generated (file names contain a content hash, e.g. index-CmsoSi4r.js)
```

## Where it comes from

The dashboard's source code is in `dashboard/client/` (React + Vite). It is built and copied
here **automatically every time you run `npm start`** (see `scripts/run.mjs`):

1. `npm run build --prefix dashboard/client` builds it into `dashboard/client/dist/`
2. `node scripts/copy-dist.mjs` empties this folder (keeping this README) and copies the build in

So:

- **Don't edit files here.** Change `dashboard/client/src/` instead; the next `npm start`
  replaces this folder's contents.
- **Don't commit them.** `.gitignore` ignores everything here except this README.
- To refresh it by hand without restarting everything (e.g. after editing the dashboard while
  the backend keeps running), from the project root:

  ```
  npm run build --prefix dashboard/client && node scripts/copy-dist.mjs
  ```

  then reload the page with Ctrl+F5. (`npm run dev` doesn't use this folder: it serves the
  dashboard from Vite on port 5173 with live reload.)

## What the backend serves

- Files in this folder: `index.html`, `assets/...`
- `/api/*`: the REST API (endpoints, checks, alerts, email settings), never this folder
- `/reports/*`, `/discovery/*`: passed through to the report and local-discovery services
- `/health`: `{"status":"ok"}`
- Any other path falls back to `index.html`, so a page reload on a client-side route still works.

If this folder has no `index.html` (for example a fresh checkout before the first `npm start`),
the backend still runs the API normally and `/` just returns a short JSON message saying no
frontend is attached yet.
