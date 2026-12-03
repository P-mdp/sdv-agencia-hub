# SDV Agencia HUB — Claude Handoff Prompt

Paste the entire block below as your first message in a new Claude chat:

---

## Context for Claude

You are continuing work on a web platform called **SDV Agencia HUB** — a football management platform for a football agency group, similar to the PDP Agency platform from which it was forked. The user is Pedro.

**GitHub repo:** [you need to tell Claude the GitHub URL after you create it]
**Live URL on Render:** [you need to tell Claude the Render URL after deployment]

---

## Project folder

The code lives at: `/Users/pedromayer/Documents/Claude/Projects/PDP Agency - France/sdv-hub/`

Connect this folder in Cowork so Claude can read and edit files directly.

---

## Tech stack

- **Backend:** Node.js + Express (`server.js`, ~4400 lines)
- **Frontend:** Single HTML file (`public/index.html`, ~16,000 lines) — all CSS and JavaScript are inline in this one file
- **Data:** Flat JSON files stored in `/data/` (local) or `/data/` (Render persistent disk)
- **Uploads:** Player photos in `/data/photos/`, PDFs in `/data/pdfs/`, club badges in `/data/badges/`
- **No build step** — it's plain Node.js, no webpack/react/typescript

---

## File structure

```
sdv-hub/
├── server.js            ← Express backend (all API routes)
├── package.json
├── render.yaml          ← Render deployment config
├── public/
│   └── index.html       ← THE entire frontend (CSS + JS + HTML inline)
└── data/                ← JSON databases (created at first run)
    ├── players.json
    ├── agencies.json
    ├── club-db-clubs.json
    ├── club-db-leagues.json
    └── (others auto-created by server on first boot)
```

---

## Data layer pattern

All data is stored as flat JSON arrays. The pattern:

```javascript
// server.js
const dataFile = name => path.join(DATA_DIR, name + '.json');
const readData = name => { try { return JSON.parse(fs.readFileSync(dataFile(name),'utf8')); } catch { return []; } };
const writeData = (name, data) => fs.writeFileSync(dataFile(name), JSON.stringify(data, null, 2));
```

**All data files and what they store:**
- `players` — agency's signed players (name, contract dates, birthday, positions, etc.)
- `assinados` — additional signed player records
- `contacts` — club directors and contacts (name, club, phone, email, lastContact date)
- `parceiros` — partner agencies
- `birthday_pins` — pinned birthday markers on timeline
- `pedidos` — requests/inquiries received from clubs
- `player_db` — global player scouting database
- `brazil_clubs` — Brazil Map clubs
- `player-registry` — object registry for player-to-club links
- `conversations` — Communication Tracker log entries
- `pdp_events` — Events / To-Do items
- `pdp_monitor` — Players being monitored
- `pdp_requests` — Club requests (sent/received/status)
- `outreaches` — Outreach campaigns (mass contact tracking)
- `agencies` — Agency network (France Map agencies)
- `ligue_clubs` — Ligue 1/2 clubs with map coordinates
- `club-db-clubs` — Club Database entries
- `club-db-leagues` — Club Database leagues/configurations

---

## `/api/data` endpoint (critical)

The frontend calls `GET /api/data` once at boot to load all state into memory:

```javascript
// server.js returns:
{
  players, assinados, destinos, contacts, parceiros, birthdayPins,
  agencies, ligueClubs, brazilClubs, pedidos, playerDb, playerRegistry,
  conversations, pdpEvents, pdpMonitor, pdpRequests, outreaches,
  clubDbClubs, clubDbLeagues
}
```

After boot, the frontend keeps everything in memory via global arrays:
```javascript
let players = [], assinados = [], destinos = [], contacts = [], parceiros = [], birthdayPins = [];
let agencies = [], ligueClubs = [], brazilClubs = [], pedidos = [], playerDb = [], conversations = [];
let pdpEvents = [], pdpMonitor = [], pdpRequests = [], outreaches = [];
```

---

## Frontend architecture (index.html)

### View system

The site has a **left sidebar** (180px wide) + **main content area**. Navigation is handled by `switchMainView(view)`:

```javascript
// Available views (view string → HTML element ID)
'home'            → #home-view           (Central dashboard — DEFAULT)
'transfer-center' → #transfer-center-view
'player-db'       → #player-db-view
'assessment'      → #assessment-view
'match-tracker'   → #match-tracker-view
'brazil'          → #brazil-view
'club-db'         → #club-db-view
'squad-analyses'  → #squad-analyses-view
```

**NOTE:** PDP Agency and France Map sections have been REMOVED from SDV HUB. Do not try to add them back or reference `switchMainView('pdp')` or `switchMainView('france')`.

### CSS display pattern for views

Each view is hidden with `display:none` by default. `switchMainView` explicitly sets each one:
- Most views: `element.style.display = '' | 'none'` (uses CSS default block)
- `#home-view`: must use `'flex'` not `''` because it's a flex container

### Sidebar CSS

```css
.main-nav { position:fixed; left:0; top:0; width:180px; height:100vh; background:#0a1628; }
body { margin-left:180px; }
```

### Central dashboard (home-view)

The main landing screen. Contains:
- Horizontal scrollable timeline (120-day range, 44px per day)
- Stat cards (total players, active contracts, upcoming expirations, etc.)
- Events/To-Do panel
- Club Requests panel
- Recent Conversations panel
- Outreach Campaigns panel

**Timeline sources** (configurable via "Configure Timeline" button, stored in localStorage):
```javascript
const DASH_SOURCES = [
  { key:'events',    label:'PDP Events',           color:'#3b82f6', icon:'✅', def:true },
  { key:'requests',  label:'Club Requests',         color:'#8b5cf6', icon:'📋', def:true },
  { key:'clubCt',    label:'Club Contracts',        color:'#ef4444', icon:'📄', def:true },
  { key:'agencyCt',  label:'Agency Contracts',      color:'#f97316', icon:'📄', def:true },
  { key:'birthdays', label:'Birthdays',             color:'#10b981', icon:'🎂', def:true },
  { key:'convs',     label:'Communication Tracker', color:'#06b6d4', icon:'📞', def:false },
];
```

### Modals

Modals use `openModal(id)` / `closeModal(id)`:
```javascript
function openModal(id) { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }
```

Key modal IDs: `pdp-event-modal`, `pdp-request-modal`, `pdp-monitor-modal`, `add-player-modal`, `edit-player-modal`, `outreach-modal`, `conv-modal`, `add-contact-modal`.

### Language/i18n

Three languages: `en`, `pt`, `fr`. Selected at startup via lang picker modal. Stored in `localStorage.getItem('pdp-lang')`. Translation strings are in a `const TRANSLATIONS = { en:{...}, pt:{...}, fr:{...} }` object around line 3300.

---

## Making edits

**Always use the Edit tool** (not Write) since the file is 16,000+ lines. For large sections, use shell commands to find line numbers:

```bash
grep -n "function myFunction" /path/to/index.html
sed -n '100,150p' /path/to/index.html
```

**Common patterns:**
- Add a new sidebar nav button: find the `<div class="main-nav" id="main-nav">` block and add `<button class="main-nav-btn" id="btn-view-X" onclick="switchMainView('X')">🏷 Label</button>`
- Add a new view: add `<div id="X-view" style="display:none">...</div>` near the end of the body, add its display logic to `switchMainView()`, and add its init function call
- Add a new data type: add init in `server.js` (`if (!fs.existsSync(dataFile('X'))) writeData('X', []);`), add to `/api/data` response, add CRUD routes, and add to the frontend's global state init

---

## Deployment (Render.com)

The site is deployed on Render. Configuration is in `render.yaml`:
- **Service name:** `sdv-agencia-hub`
- **Build command:** `npm install`
- **Start command:** `node server.js`
- **Persistent disk:** mounted at `/data`, 1GB — this is where all JSON data files and uploads live
- **Environment variable:** `NODE_ENV=production`

**Git workflow (user must do from their terminal):**
```bash
cd /path/to/sdv-hub
git add -A
git commit -m "your message"
git push origin main
```
Render auto-deploys on push. Claude cannot push to GitHub — the user does it.

**To check if changes are live:** wait ~1 min after push, then check the Render dashboard or the live URL.

---

## Sections in SDV HUB (what exists)

1. **Central** — dashboard with timeline, stats, events, requests, conversations, outreach
2. **Transfer Center** — club request tracking + player transfer analysis
3. **Player Database** — scouting database for all players (not just signed ones)
4. **Assessment** — player assessment/evaluation forms
5. **Match Tracker** — match and fixture tracking
6. **Brazil Map** — interactive map of Brazilian clubs
7. **Club Database** — database of clubs with custom fields
8. **Squad Analyses** — squad composition analysis tools

---

## What was removed from the original PDP Agency platform

- **PDP Agency section** — was a password-protected section for managing signed players, contracts, timeline, events, requests, contacts, monitor, partner agencies. All these features now live only in the Central dashboard.
- **France Map section** — was an interactive Leaflet.js map of French Ligue 1/2 clubs and agencies.

The Event/Task, Request, and Monitor modals (`pdp-event-modal`, `pdp-request-modal`, `pdp-monitor-modal`) are KEPT and still work — they're used by the Central dashboard panels.

---

## Tips for Claude in this codebase

1. **Read before editing.** The file is huge; always grep for function names before modifying.
2. **Test locally first.** User can run `node server.js` locally (port 3000) before pushing.
3. **git push is the user's job.** Claude can't push — always tell the user to run the git commands.
4. **Data files are auto-created.** Don't worry about initializing data files manually; server.js does it.
5. **No build step.** Just edit the files and push — no npm build, no transpilation.
6. **CSS/JS is all inline in index.html.** There are no separate .css or .js files for the main app.
