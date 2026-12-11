# API Monitoring System - Combined Edition

This is the **third, independent version**. It does not replace or modify the other two:

| Version | What it is | Folder / zip |
|---|---|---|
| 1. API Monitoring System | Backend (MySQL, scheduler, alerts) + dashboard + reports. You register endpoints yourself. | `api-monitoring-system` |
| 2. Local API Monitor | Finds the APIs running on your computer by itself and shows live health. Nothing stored. | `local-api-monitor` |
| **3. Combined (this one)** | **Both in one product.** The dashboard has a new **Discovered** tab: it finds your local APIs automatically, and one click on **Monitor permanently** hands an endpoint to the stored monitoring (history, uptime %, SLA, alerts, PDF/CSV reports). | `api-monitoring-combined` |

Keep each version in its own folder and you can always go back to either of the others.

```
 your browser ---> http://127.0.0.1:3000   (backend + built dashboard, one address)
                     |-- /api/*        stored monitoring   -> MySQL
                     |-- /reports/*    -> report service  (PDF / CSV)       127.0.0.1:5000
                     '-- /discovery/*  -> local discovery (auto-finds APIs)  127.0.0.1:4100
```

---

## 1. Install the tools (once)

1. **Node.js 24 LTS** from https://nodejs.org (the normal Windows installer; 22.12 or newer also works). Check: open **Command Prompt** and run `node -v`.
2. **MySQL 8** - pick ONE:
   - **Docker Desktop** (easiest, nothing else to configure), or
   - the **MySQL Community Server** installer (see step 4B).
3. **VS Code** (optional, for reading/debugging code).

> **Use Command Prompt, not PowerShell**, for the commands below. PowerShell may block `npm` ("running scripts is disabled"); Command Prompt has no such rule and you do not have to weaken any security setting.
> **Extract this folder outside OneDrive** (for example `C:\Projects\api-monitoring-combined`). OneDrive syncing thousands of `node_modules` files makes installs slow and flaky.

## 2. Install the project

```
cd C:\Projects\api-monitoring-combined
npm run install:all
```
(The first `npm install` it runs is for the small launcher; then each part installs its own libraries. It takes a few minutes.)

## 3. Create your settings file

```
copy backend\.env.example backend\.env
```
Open `backend\.env` and check these lines (the rest can stay as they are):

```
DB_HOST=127.0.0.1
DB_USER=monitor_user
DB_PASSWORD=change_me          <- choose your own; keep it identical in step 4
DB_NAME=monitoring
DB_ROOT_PASSWORD=change_me_root   <- used by the Docker database only
```
`backend\.env` is the **only** settings file. It is never committed or zipped (`.gitignore`). The `SMTP_*` lines are only needed if you want alert e-mails. They are sent through Gmail only: fill in `SMTP_USER` (your Gmail address) and `SMTP_PASSWORD` (a Google App password); see the comments in `.env`.

## 4. Start the database

**4A - Docker (recommended).** Start Docker Desktop, then:
```
npm run db:up
```
It creates the database and tables for you, listening on this computer only (127.0.0.1:3306). Stop it later with `npm run db:down` (your data is kept in a Docker volume).

**4B - MySQL installed on Windows.** In "MySQL 8.0 Command Line Client" (as root):
```sql
CREATE DATABASE monitoring;
CREATE USER 'monitor_user'@'localhost'  IDENTIFIED BY 'change_me';
CREATE USER 'monitor_user'@'127.0.0.1'  IDENTIFIED BY 'change_me';
GRANT ALL ON monitoring.* TO 'monitor_user'@'localhost';
GRANT ALL ON monitoring.* TO 'monitor_user'@'127.0.0.1';
```
then, in Command Prompt, create the tables:
```
mysql -u root -p monitoring < backend\db\init.sql
```
Use the same password you put in `backend\.env`.

> `init.sql` adds one sample endpoint (`https://api.example.com/status`). It is only a smoke-test row; delete it from the dashboard's data (or leave it - it will just show as failing/no data) if you do not want it.

## 5. Check, then run

```
npm run doctor      <- checks Node, installs, .env, database, free ports. Changes nothing.
npm start           <- builds everything, starts all three services
```
Open **http://127.0.0.1:3000**. Stop everything with **Ctrl+C** in that window.

To see discovery working right away, open a **second** Command Prompt in the same folder:
```
npm run demo
```
It starts seven small fake APIs on ports 3101-3107 (healthy, slow, login-protected, failing, a web page, one that flaps, one that is not HTTP). Within ~30 seconds they appear under **Discovered**. Stop them with Ctrl+C when finished.

## 6. Using it

| Tab | What it does |
|---|---|
| **Status Board** | Stored endpoints: UP / DOWN / PAUSED, uptime %, average response, last check. |
| **Latency & SLA** | Response-time chart per endpoint, your SLA limits, breaches highlighted. |
| **Reports** | Pick endpoints, dates and metrics; download PDF or CSV. |
| **Discovered** | Everything answering on this computer *right now*, found automatically; refreshed on the monitor's own 30-second cycle. **Check now** rescans immediately. **Monitor permanently** (choose 30 s / 1 / 5 / 15 min) stores the endpoint, and from then on it appears on the other three tabs with full history. |

Difference to remember: **Discovered** is live and forgets (a service that stays gone for 60 min disappears from that list); **stored** endpoints are kept in MySQL until you delete them. The Discovered tab is hidden automatically if discovery is not running/enabled.

Real, non-local APIs still work exactly as in version 1 (register them through `POST /api/endpoints` or `npm run seed`). Only monitor APIs you own or that explicitly allow light automated requests, keep the interval at 60 s or more for third-party sites, and stop when you finish.

## 7. Debugging guide

Run `npm run doctor` first; it names most problems in plain English. Each service prints with a coloured tag (`[backend]`, `[reports]`, `[discovery]`, `[dashboard]`) so you can see who said what.

| Symptom | Cause / fix |
|---|---|
| `Cannot start yet: MySQL is not answering` | Database is not running (step 4), or `DB_HOST` is wrong. Use `127.0.0.1`. |
| `npm run db:up` fails with `ports are not available ... forbidden by its access permissions` (port 3306) | Windows (Hyper-V / WSL / Docker) has reserved a block of ports that includes 3306, so nothing may bind it. Pick another port: set `DB_PORT=3307` in `backend\.env`, then run `npm run db:down` and `npm run db:up` again. The same value is used by the database and by the backend, so nothing else changes. (If the error says "address already in use" instead, a MySQL already runs on 3306: stop it or use the same `DB_PORT=3307` fix.) |
| `Access denied for user 'monitor_user'` | `DB_PASSWORD` in `backend\.env` differs from the one the database was created with. With Docker: `npm run db:down`, then **delete the volume** (`docker volume rm api-monitoring-combined_dev_db_data`) and `npm run db:up` again. |
| `Port 3000 is already in use` | Another program (or the previous run) holds it. Close it, or set `PORT=3001` in `backend\.env`. |
| Page opens but **no Discovered tab** | Discovery is off or not reachable. Start with `npm start` (not `npm run start --prefix backend`). Test: open http://127.0.0.1:3000/discovery/status - JSON means it works; `{"message":"... not enabled ..."}` means `DISCOVERY_URL` is blank; `502` means the discovery service crashed (look for `[discovery]` lines). |
| Discovered tab shows "No web services found" | Nothing HTTP is listening on 80/81/443/1337/3000-9999 on this computer. Run `npm run demo`, or add your port with `SCAN_PORTS=...` in `backend\.env`. |
| **Monitor permanently** says "private/reserved range" | The backend was not started by the launcher, so `ALLOW_LOOPBACK_TARGETS` is not set. Use `npm start` / `npm run dev`. |
| A discovered API says "Monitored" but the board shows NO DATA | Normal for up to one interval - the first stored check runs within the chosen interval (30 s minimum). |
| Blank white page | Press Ctrl+F5. If still blank, open the browser console (F12) - and make sure you opened the address `http://127.0.0.1:3000`, not a LAN address of another machine. |
| Change code and nothing happens | `npm start` serves a **built** copy. For live editing use `npm run dev` and open **http://localhost:5173** (hot reload). |
| An install fails with `EPERM`/`EBUSY` | The folder is inside OneDrive or an antivirus holds the files. Move it to `C:\Projects` and retry. |

Debugging tips in VS Code: open the folder, use **Terminal > New Terminal** (choose Command Prompt), and run `npm run dev`. Backend logic is in `backend\src\modules\...`, the discovery logic in `discovery\src\scanner.ts`, `probe.ts`, `discovery.ts`, `monitor.ts`, the dashboard in `dashboard\client\src` (new part: `discovery\` subfolder). To attach the VS Code debugger to the backend, run `node --inspect src/server.js` inside `backend` after setting the settings described in `backend\.env`, and use **Run > Attach to Node Process**.

## 8. Commands

| Command | Purpose |
|---|---|
| `npm run doctor` | Check the setup, change nothing |
| `npm start` | Build and run everything on http://127.0.0.1:3000 (the "final product" way) |
| `npm run dev` | Development: hot-reloading dashboard on http://localhost:5173 |
| `npm run demo` | Seven fake local APIs for demonstrations |
| `npm run db:up` / `db:down` | Start / stop the Docker database |
| `npm run seed`, `seed:local` | Register sample endpoints through the real API |
| `npm test` | All tests (backend, discovery, dashboard, report service, launcher) |
| `npm run build` | Build the three TypeScript parts only |

Ports: 3000 backend + dashboard, 5000 report service, 4100 discovery, 3306 MySQL, 5173 dev dashboard. Change 5000 / 4100 with `REPORT_PORT` / `DISCOVERY_PORT` in the shell if they clash (`set DISCOVERY_PORT=4200` then `npm start`).

## 9. What was changed to combine the two (and what was not)

New or changed, all small and tested:
- **Backend**: `/discovery/*` pass-through (fixed two-route allow-list: `GET /discovery/status`, `POST /discovery/scan`; a browser `POST` from another website is refused); optional `HOST` binding; **`ALLOW_LOOPBACK_TARGETS`** - lets the backend monitor `127.0.0.0/8` and `::1` **only**. LAN ranges (10.x, 172.16-31.x, 192.168.x) and the cloud-metadata address stay blocked by the SSRF guard. It is off unless the launcher (or you) switches it on.
- **Dashboard**: the Discovered tab and its Monitor-permanently button (folder `dashboard\client\src\discovery`).
- **Launcher** `scripts\run.mjs`: one place that sets the settings the parts need to work together, with plain-English start-up checks.
- Unchanged: the monitoring engine, scheduler, alerting, database schema, report service, and the discovery scanner/prober.

Security model: everything listens on 127.0.0.1 only; discovery scans only 127.0.0.1 / ::1 (not configurable, so it cannot be turned into a network scanner); the discovery service refuses requests whose `Host` header is not its own (DNS-rebinding guard); no CORS is enabled; the optional `API_KEY` in `backend\.env` still protects `/api/*`.

Docker note: the original `docker-compose.yml` deployment is **not** part of this edition on purpose. A container cannot see the services on your computer's localhost, so discovery would find nothing. This edition runs directly on your computer; the database alone may use Docker (`db:up`).

## 10. Why this combination is stronger than either part alone

- Plain monitoring tools (Uptime Kuma, Pingdom-style services) need every endpoint registered by hand; discovery tools only show "now". Here you get **zero-setup discovery plus durable history, SLA tracking, alerts and reports** in one place.
- It is local-first: nothing leaves your computer, no account, no agent to install.
- Cheap-to-adopt, low-risk: the promote step is explicit (you choose what gets stored and how often), and the safety checks (loopback-only scan, SSRF guard, origin/host guards) are covered by automated tests.
