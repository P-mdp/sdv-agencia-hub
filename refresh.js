// ══════════════════════════════════════════════════════════════════════════════
// WEEKLY REFRESH ENGINE
//
// One background job that brings the whole hub up to date from Transfermarkt
// (and SofaScore for Squad Analyses). Runs on the server, so closing the browser
// doesn't stop it. Started by the "Run now" button or automatically every
// Monday 03:00 (America/Sao_Paulo).
//
//  • Pacing:   one Transfermarkt request every ~8–10 s (fetch + 3–5 s pause)
//  • Budget:   hard stop at 4h50; anything not reached goes first next run
//  • Dedup:    every URL fetched at most once per run (shared cache), and players
//              / clubs refreshed in the last 3 days are skipped
//  • Resume:   if the server restarts mid-run, a new run starts 2 min after boot
//              and simply continues with what is still stale
//
// Data files (in DATA_DIR):
//  • tm_store       { players: {tmId: {...}}, clubs: {tmClubId: {...}} }  – latest data
//  • tm_history     { tmId: [ {d, club, mv, mvNum, apps, mins, goals, assists} ] } – weekly snapshots
//  • refresh_state  current / last run status
//  • refresh_runs   summaries of the last 20 runs
// ══════════════════════════════════════════════════════════════════════════════

const TZ              = 'America/Sao_Paulo';
const MAX_RUN_MS      = (4 * 60 + 50) * 60 * 1000;   // 4h50
const SKIP_IF_NEWER_MS = 3 * 24 * 3600 * 1000;       // skip items refreshed in the last 3 days
const CONTACT_SKIP_MS  = 14 * 24 * 3600 * 1000;      // contacts: re-check every 2 weeks (they rotate through the weekly runs)
const PAUSE_MIN_MS    = 3000, PAUSE_MAX_MS = 5000;   // pause between TM requests
const AUTO_WEEKDAY    = 1;                           // Monday
const AUTO_HOUR       = 3;                           // 03:00 local
const HISTORY_MAX     = 104;                         // ~2 years of weekly snapshots per player
const TM              = 'https://www.transfermarkt.com';

module.exports = function setupRefresh(app, deps) {
  const {
    readData, writeData, fetchTmPagePython, parseTmProfile, parseTmPerf, tmSimpleView,
    fetchSofaScore, sqanRefreshPerfHandler, sqanRefreshSsHandler, TM_BLOCK_SIGNALS,
  } = deps;

  // ── small helpers ──────────────────────────────────────────────────────────
  const readObj  = (name, def) => { const d = readData(name); return (d && !Array.isArray(d) && typeof d === 'object') ? d : def; };
  const sleep    = ms => new Promise(r => setTimeout(r, ms));
  const nowIso   = () => new Date().toISOString();
  const localParts = (d = new Date()) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false, weekday: 'short',
    }).formatToParts(d).map(x => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, hour: parseInt(p.hour, 10) % 24, weekday: ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(p.weekday) };
  };
  const isBlocked = html => TM_BLOCK_SIGNALS.some(s => html.includes(s));

  // "https://www.transfermarkt.com/vitinho/profil/spieler/180436" → { slug, id }
  function tmPlayerRef(link, tmId) {
    const m = String(link || '').match(/transfermarkt\.[a-z.]+\/([^/]+)\/[^/]+\/spieler\/(\d+)/i);
    if (m) return { slug: m[1], id: m[2] };
    const id = tmId || (String(link || '').match(/\/spieler\/(\d+)/) || [])[1];
    return id ? { slug: 'player', id: String(id) } : null;
  }
  function tmClubRef(link) {
    const m = String(link || '').match(/transfermarkt\.[a-z.]+\/([^/]+)\/[^/]+\/verein\/(\d+)/i);
    return m ? { slug: m[1], id: m[2] } : null;
  }
  function mvToNumber(mv) {
    const m = String(mv || '').replace(/\s/g, '').match(/([\d.,]+)(bn|m|k|th\.|mio\.?|tsd\.?)?/i);
    if (!m) return null;
    const n = parseFloat(m[1].replace(',', '.'));
    if (isNaN(n)) return null;
    const u = (m[2] || '').toLowerCase();
    return u === 'bn' ? n * 1e9 : (u === 'm' || u.startsWith('mio')) ? n * 1e6 : (u === 'k' || u.startsWith('th') || u.startsWith('tsd')) ? n * 1e3 : n;
  }

  // Contact profile links: /profil/trainer/ID, /profil/mitarbeiter/ID (staff), /profil/spieler/ID, /profil/berater/ID
  function tmPersonRef(link) {
    const m = String(link || '').match(/transfermarkt\.[a-z.]+\/([^/]+)\/[^/]+\/(trainer|mitarbeiter|spieler|berater)\/(\d+)/i);
    return m ? { slug: m[1], type: m[2].toLowerCase(), id: m[3], key: m[2].toLowerCase() + ':' + m[3] } : null;
  }

  // ── Contact (staff) profile parser ──────────────────────────────────────────
  // Rules (from SDV): staff profiles are /profil/trainer/ID whatever the job. In the page
  // header the order is always:  Current Club  →  Current Role  →  Current League
  //   e.g. [Antequera CF]  Sporting Director  [Primera Federación - Gr. II]
  // "Without Club": [Without Club]  Last position: Sporting Director  [Manchester City]
  //   → role = text after "Last position:", club / league / country left EMPTY
  //   (the club link after it is the former club — ignored).
  // Country: intentionally left empty for now (to be handled by a separate function later).
  function parseTmPerson(html, type) {
    const clean = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
      .replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
    const empty = { role: '', club: '', league: '', country: '', withoutClub: false, found: {} };

    // Header block only (the rest of the page lists past clubs/stations, which must be ignored)
    const hs = html.search(/<header[^>]*data-header|class="data-header/);
    if (hs < 0) return empty;
    const he = html.indexOf('</header>', hs);
    const header = html.slice(hs, he > hs ? he : hs + 12000);

    // Anchors in order, with their position, href and visible text
    const anchors = [];
    const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = re.exec(header))) {
      const href = (m[1].match(/href="([^"]*)"/) || [])[1] || '';
      const title = (m[1].match(/title="([^"]*)"/) || [])[1] || '';
      anchors.push({ start: m.index, end: m.index + m[0].length, href, text: clean(m[2]) || clean(title), title: clean(title) });
    }
    const isClubLink    = a => /\/startseite\/verein\/\d+|\/verein\/\d+/.test(a.href);
    const isNoClubLink  = a => /verfuegbaretrainer|vereinslos|without-club|ohne-verein/i.test(a.href) ||
                               /^(without club|vereinslos|sem clube|sin club|sans club)$/i.test(a.text);
    const isLeagueLink  = a => /\/wettbewerb\//.test(a.href);

    // Current club = the first club (or "Without Club") link in the header's club area.
    // Prefer the link inside the data-header__club element when TM marks it.
    const clubSpan = header.search(/class="[^"]*data-header__club[^"]*"/);
    let ci = anchors.findIndex(a => (clubSpan < 0 || a.start > clubSpan) && (isClubLink(a) || isNoClubLink(a)));
    if (ci < 0) ci = anchors.findIndex(a => isClubLink(a) || isNoClubLink(a));
    if (ci < 0) return empty;
    const clubA = anchors[ci];
    const withoutClub = isNoClubLink(clubA);

    // Role = plain text between the club link and the next link
    const next = anchors[ci + 1];
    const between = header.slice(clubA.end, next ? next.start : clubA.end + 1500);
    let role = clean(between)
      .replace(/^(last position|current position|position|letzte position|aktuelle position|função|cargo|último cargo)\s*:\s*/i, '')
      .replace(/\s*(since|seit|desde|appointed|contract|in charge)\b.*$/i, '')
      .replace(/^[\s:·|\-–]+|[\s:·|\-–]+$/g, '');
    if (role.length > 80) role = role.slice(0, 80).trim();

    // League = the next link, only if it is a competition (on "Without Club" pages it is the former club)
    const league = (!withoutClub && next && isLeagueLink(next)) ? (next.text || next.title) : '';
    const club = withoutClub ? '' : (clubA.text || clubA.title);

    if (type === 'spieler') role = role ? role : 'Player';   // players are not the focus of this list
    return { role, club, league, country: '', withoutClub,
             found: { role: !!role, club: !!club || withoutClub, league: !!league } };
  }

  // ── Per-player performance page parser (leistungsdaten/spieler/ID) ─────────
  // Reads the "stats by competition" table by its header labels, so it works for
  // both outfield players and goalkeepers and for either TM column layout.
  function parseTmPlayerPerf(html) {
    const clean = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&#0?39;/g, "'")
      .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const num = s => {
      const t = clean(s);
      if (!t || /^[-–—]$/.test(t)) return 0;
      const n = parseInt(t.replace(/[.'’′,\s]/g, ''), 10);
      return isNaN(n) ? null : n;
    };
    const keyFor = label => {
      const l = label.toLowerCase();
      if (/conceded|sofrid|gegentor/.test(l))            return 'conceded';
      if (/clean sheet|zu null|sem sofrer/.test(l))       return 'cleanSheets';
      if (/own goal|eigentor|gols contra/.test(l))        return null;
      if (/minute|minuto|einsatzminuten/.test(l))         return 'mins';
      if (/assist|vorlage/.test(l))                       return 'assists';
      if (/appearance|einsätze|einsaetze|jogos|spiele|matches/.test(l)) return 'apps';
      if (/goal|tore\b|gols/.test(l))                     return 'goals';
      if (/competition|wettbewerb|competi/.test(l))       return 'comp';
      return null;
    };
    const cellsOf = (rowHtml, tag) => {
      const out = [];
      const re = new RegExp(`<${tag}([^>]*)>([\\s\\S]*?)<\\/${tag}>`, 'g');
      let m;
      while ((m = re.exec(rowHtml))) {
        const span = parseInt((m[1].match(/colspan="(\d+)"/) || [])[1] || '1', 10);
        const title = (m[1].match(/title="([^"]*)"/) || m[2].match(/title="([^"]*)"/) || [])[1] || '';
        out.push({ html: m[2], title, attrs: m[1] });
        for (let i = 1; i < span; i++) out.push({ html: '', title: '', attrs: '' });
      }
      return out;
    };

    // Pick the first "items" table whose body links to competitions
    const tables = [...html.matchAll(/<table[^>]*class="[^"]*\bitems\b[^"]*"[^>]*>([\s\S]*?)<\/table>/g)].map(m => m[1]);
    const table = tables.find(t => /\/wettbewerb\/|\/pokalwettbewerb\//.test(t)) || tables[0];
    if (!table) return { season: null, comps: [], total: null, parsed: false };

    const thead = (table.match(/<thead[^>]*>([\s\S]*?)<\/thead>/) || [])[1] || '';
    const tbody = (table.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/) || [])[1] || '';
    const tfoot = (table.match(/<tfoot[^>]*>([\s\S]*?)<\/tfoot>/) || [])[1] || '';

    const heads = cellsOf(thead, 'th').map(c => keyFor(c.title || clean(c.html)));
    const col = {};
    heads.forEach((k, i) => { if (k && col[k] === undefined) col[k] = i; });
    const haveHeader = col.apps !== undefined && col.mins !== undefined;

    const readRow = cells => {
      const pick = k => (col[k] !== undefined && cells[col[k]]) ? num(cells[col[k]].html) : null;
      if (haveHeader) {
        return { apps: pick('apps'), goals: pick('goals'), assists: pick('assists'), mins: pick('mins'),
                 conceded: pick('conceded'), cleanSheets: pick('cleanSheets') };
      }
      // Fallback without header: minutes = last cell with an apostrophe, apps = first plain integer
      const texts = cells.map(c => clean(c.html));
      const mIdx = texts.map(t => /\d['’′]/.test(t)).lastIndexOf(true);
      const aIdx = texts.findIndex(t => /^\d+$/.test(t));
      return { apps: aIdx >= 0 ? num(cells[aIdx].html) : null, mins: mIdx >= 0 ? num(cells[mIdx].html) : null,
               goals: aIdx >= 0 && cells[aIdx + 1] ? num(cells[aIdx + 1].html) : null, assists: null, conceded: null, cleanSheets: null };
    };

    const comps = [];
    for (const rm of tbody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
      const rowHtml = rm[1];
      const cells = cellsOf(rowHtml, 'td');
      if (!cells.length) continue;
      const compM = rowHtml.match(/<a[^>]*title="([^"]+)"[^>]*href="[^"]*\/(?:pokal)?wettbewerb\//) ||
                    rowHtml.match(/<a[^>]*href="[^"]*\/(?:pokal)?wettbewerb\/[^"]*"[^>]*title="([^"]+)"/) ||
                    rowHtml.match(/<a[^>]*href="[^"]*\/(?:pokal)?wettbewerb\/[^"]*"[^>]*>([^<]+)</);
      const comp = compM ? clean(compM[1]) : (col.comp !== undefined && cells[col.comp] ? clean(cells[col.comp].html) : '');
      if (!comp) continue;
      comps.push({ comp, ...readRow(cells) });
    }

    let total = null, season = null;
    if (tfoot) {
      const fcells = cellsOf(tfoot, 'td');
      const ftext = clean(tfoot);
      const sm = ftext.match(/(\d{2}\/\d{2}|\b\d{4}\b)/);
      if (sm) season = sm[1];
      // Footer's first cell ("Total 26/27:") often spans the competition columns; align from the right
      if (fcells.length) {
        const shift = heads.length - fcells.length;
        const pick = k => { const i = col[k] !== undefined ? col[k] - shift : -1; return i >= 0 && fcells[i] ? num(fcells[i].html) : null; };
        if (haveHeader) total = { apps: pick('apps'), goals: pick('goals'), assists: pick('assists'), mins: pick('mins'),
                                  conceded: pick('conceded'), cleanSheets: pick('cleanSheets') };
      }
    }
    // If the footer couldn't be read, sum the competitions
    const sum = k => comps.reduce((s, c) => (c[k] == null ? s : (s ?? 0) + c[k]), null);
    if (!total || total.apps == null || total.mins == null) {
      total = { apps: sum('apps'), goals: sum('goals'), assists: sum('assists'), mins: sum('mins'),
                conceded: sum('conceded'), cleanSheets: sum('cleanSheets') };
    }
    if (!season) {
      const sm = html.match(/<option[^>]*selected[^>]*>\s*(\d{2}\/\d{2}|\d{4})\s*</);
      if (sm) season = sm[1];
    }
    return { season, comps, total, parsed: comps.length > 0 };
  }

  // ── State ──────────────────────────────────────────────────────────────────
  let stopRequested = false;
  const defaultState = () => ({ status: 'idle', runId: null, trigger: null, startedAt: null, finishedAt: null,
    phase: '', current: '', done: 0, total: 0, counts: {}, errors: [], lastAutoRunDate: null, message: '' });
  let state = { ...defaultState(), ...readObj('refresh_state', {}) };
  const saveState = () => writeData('refresh_state', state);

  function logError(where, err) {
    const msg = `${where}: ${err && err.message ? err.message : err}`;
    state.errors.push({ at: nowIso(), msg });
    if (state.errors.length > 60) state.errors = state.errors.slice(-60);
    state.counts.errors = (state.counts.errors || 0) + 1;
    console.warn('[refresh]', msg);
  }

  // ── Build the work list (deduplicated) ─────────────────────────────────────
  function buildQueue(force, scope = 'all') {
    const store   = readObj('tm_store', { players: {}, clubs: {} });
    const fresh   = iso => !force && iso && (Date.now() - new Date(iso).getTime()) < SKIP_IF_NEWER_MS;
    const queue   = [];
    const seenPlayer = new Set(), seenClub = new Set();
    let skipped = 0;

    const addPlayers = (list, group) => {
      const items = [];
      for (const e of list) {
        const ref = tmPlayerRef(e.tmLink || e.tmUrl, e.tmId);
        if (!ref || seenPlayer.has(ref.id)) continue;
        seenPlayer.add(ref.id);
        const last = store.players[ref.id]?.updatedAt;
        if (fresh(last)) { skipped++; continue; }
        items.push({ type: 'player', group, ref, name: e.name || '', last: last || '' });
      }
      items.sort((a, b) => a.last.localeCompare(b.last));   // stalest first
      queue.push(...items);
    };

    // Contacts with a TM link — last in the weekly run (lots of them, so they rotate:
    // each contact is re-checked every ~2 weeks, stalest first)
    const addContacts = () => {
      const seen = new Set(), items = [];
      for (const c of readData('contacts')) {
        const ref = tmPersonRef(c.tm);
        if (!ref || seen.has(ref.key)) continue;
        seen.add(ref.key);
        const last = (store.people || {})[ref.key]?.updatedAt;
        if (!force && last && (Date.now() - new Date(last).getTime()) < CONTACT_SKIP_MS) { skipped++; continue; }
        items.push({ type: 'contact', ref, name: c.name, last: last || '' });
      }
      items.sort((a, b) => a.last.localeCompare(b.last));
      queue.push(...items);
    };
    if (scope === 'contacts') { addContacts(); return { queue, skipped }; }

    // 1. Players (Jogadores) — most important
    addPlayers(readData('jogadores'), 'jogadores');

    // 2. Squad Analyses clubs (each analysis/club pair; the URL cache dedups shared pages)
    const sqItems = [];
    for (const a of readData('squad-analyses')) {
      for (const c of (a.clubs || [])) {
        const key = 'sq:' + a.id + ':' + c.clubId;
        const hasPerf = (c.competitions && c.competitions.length) || c.tmPerfUrl;
        const hasSs   = c.ssTeamId && c.ssTournaments && c.ssTournaments.length;
        if (!hasPerf && !hasSs) continue;
        const last = store.clubs[key]?.updatedAt;
        if (fresh(last)) { skipped++; continue; }
        sqItems.push({ type: 'sqan-club', key, analysisId: a.id, clubId: c.clubId, name: `${c.clubName} (${a.name || 'analysis'})`, last: last || '' });
      }
    }
    sqItems.sort((a, b) => a.last.localeCompare(b.last));
    queue.push(...sqItems);

    // 3. Brazil Map clubs with a TM link
    const bzItems = [];
    for (const c of readData('brazil_clubs')) {
      const ref = tmClubRef(c.tmLink);
      if (!ref || seenClub.has(ref.id)) continue;
      seenClub.add(ref.id);
      const last = store.clubs[ref.id]?.updatedAt;
      if (fresh(last)) { skipped++; continue; }
      bzItems.push({ type: 'club', ref, name: c.name, bzClubId: c.id, last: last || '' });
    }
    bzItems.sort((a, b) => a.last.localeCompare(b.last));
    queue.push(...bzItems);

    // 4. Player Database (players already done above are skipped by seenPlayer)
    addPlayers(readData('player_db'), 'player_db');

    // 5. Contacts (whatever time is left)
    addContacts();

    return { queue, skipped };
  }

  // ── One run ────────────────────────────────────────────────────────────────
  async function runRefresh(trigger, { force = false, scope = 'all' } = {}) {
    if (state.status === 'running') return false;
    stopRequested = false;
    const started = Date.now();
    const deadline = started + MAX_RUN_MS;
    const { queue, skipped } = buildQueue(force, scope);
    state = { ...defaultState(), lastAutoRunDate: state.lastAutoRunDate,
      status: 'running', runId: 'run-' + started, trigger, scope, startedAt: nowIso(), total: queue.length,
      counts: { players: 0, clubs: 0, contacts: 0, contactChanges: 0, errors: 0, skipped, requests: 0, cached: 0 }, deadlineAt: new Date(deadline).toISOString() };
    if (trigger === 'auto') state.lastAutoRunDate = localParts().date;
    saveState();

    // Shared, paced, cached fetchers — one request per URL per run
    const htmlCache = new Map(), ssCache = new Map();
    let lastReq = 0, blockedStreak = 0;
    const outOfTime = () => Date.now() > deadline;
    class StopRun extends Error {}

    async function tmFetch(url) {
      const key = url.replace(/^https?:\/\/(www\.)?transfermarkt\.[a-z.]+/i, TM).replace(/\/$/, '');
      if (htmlCache.has(key)) { state.counts.cached++; return htmlCache.get(key); }
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (stopRequested || outOfTime()) throw new StopRun();
        const wait = lastReq + PAUSE_MIN_MS + Math.random() * (PAUSE_MAX_MS - PAUSE_MIN_MS) - Date.now();
        if (wait > 0) await sleep(wait);
        lastReq = Date.now();
        state.counts.requests++;
        const html = await fetchTmPagePython(key);
        lastReq = Date.now();
        if (!isBlocked(html)) { blockedStreak = 0; htmlCache.set(key, html); return html; }
        blockedStreak++;
        if (blockedStreak >= 4) throw new Error('Transfermarkt keeps blocking requests — stopping this run early');
        await sleep(90 * 1000);   // cool down, then retry once
      }
      throw new Error('Blocked by Transfermarkt');
    }
    async function ssFetch(path) {
      if (ssCache.has(path)) return ssCache.get(path);
      if (stopRequested || outOfTime()) throw new StopRun();
      await sleep(800 + Math.random() * 600);
      const data = await fetchSofaScore(path);
      ssCache.set(path, data);
      return data;
    }

    let stoppedEarly = false;
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (stopRequested || outOfTime()) { stoppedEarly = true; break; }
      state.phase   = { jogadores: 'Players', player_db: 'Player Database' }[item.group] || { 'sqan-club': 'Squad Analyses', club: 'Brazil Map clubs', contact: 'Contacts' }[item.type];
      state.current = item.name;
      saveState();
      try {
        if (item.type === 'player')    { await refreshPlayer(item, tmFetch); state.counts.players++; }
        else if (item.type === 'club') { await refreshBrazilClub(item, tmFetch); state.counts.clubs++; }
        else if (item.type === 'contact') { await refreshContact(item, tmFetch); state.counts.contacts++; }
        else                           { await refreshSqanClub(item, tmFetch, ssFetch); state.counts.clubs++; }
      } catch (err) {
        if (err instanceof StopRun) { stoppedEarly = true; break; }
        logError(item.name || item.type, err);
        if (/keeps blocking/.test(err.message)) { stoppedEarly = true; state.message = err.message; break; }
      }
      state.done = i + 1;
      saveState();
    }

    state.status     = 'idle';
    state.finishedAt = nowIso();
    state.current    = '';
    state.phase      = '';
    const left = state.total - state.done;
    if (!state.message) {
      state.message = stopRequested ? `Stopped by user — ${left} item(s) left for next run`
        : stoppedEarly && left ? `Reached the time limit — ${left} item(s) carried over to the next run`
        : 'Completed';
    }
    saveState();
    const runs = readData('refresh_runs');
    runs.unshift({ runId: state.runId, trigger, scope, startedAt: state.startedAt, finishedAt: state.finishedAt,
      done: state.done, total: state.total, counts: state.counts, message: state.message, errors: state.errors.slice(-10) });
    writeData('refresh_runs', runs.slice(0, 20));
    return true;
  }

  // ── Refresh one player (profile + performance) ─────────────────────────────
  async function refreshPlayer(item, tmFetch) {
    const { slug, id } = item.ref;
    const profileHtml = await tmFetch(`${TM}/${slug}/profil/spieler/${id}`);
    const profile = parseTmProfile(profileHtml);
    const perfHtml = await tmFetch(`${TM}/${slug}/leistungsdaten/spieler/${id}`);
    const perf = parseTmPlayerPerf(perfHtml);

    const store = readObj('tm_store', { players: {}, clubs: {} });
    const prev  = store.players[id] || {};
    const tmUrl = `${TM}/${slug}/profil/spieler/${id}`;
    store.players[id] = {
      tmId: id, tmUrl, name: profile.name || prev.name || item.name,
      profile: { ...prev.profile, ...Object.fromEntries(Object.entries(profile).filter(([, v]) => v)) },
      perf: perf.parsed ? perf : (prev.perf || perf),
      updatedAt: nowIso(),
    };
    writeData('tm_store', store);

    // Weekly snapshot (one per local date — a second run on the same day replaces it)
    const p = store.players[id];
    const snap = { d: localParts().date, club: p.profile.club || '', mv: p.profile.marketValue || '',
      mvNum: mvToNumber(p.profile.marketValue), apps: p.perf?.total?.apps ?? null, mins: p.perf?.total?.mins ?? null,
      goals: p.perf?.total?.goals ?? null, assists: p.perf?.total?.assists ?? null, season: p.perf?.season || null };
    const hist = readObj('tm_history', {});
    const arr = hist[id] || [];
    if (arr.length && arr[arr.length - 1].d === snap.d) arr[arr.length - 1] = snap; else arr.push(snap);
    hist[id] = arr.slice(-HISTORY_MAX);
    writeData('tm_history', hist);

    // Push profile changes into every section that has this player
    const apply = e => {
      const pr = p.profile;
      const always = { club: pr.club, league: pr.league, contract: pr.contract, marketValue: pr.marketValue };
      for (const [k, v] of Object.entries(always)) if (v) e[k] = v;
      const fillBlank = { fullName: pr.fullName, height: pr.height, foot: pr.foot, position: pr.position };
      for (const [k, v] of Object.entries(fillBlank)) if (v && !e[k]) e[k] = v;
      if (!e.dob && pr.dob) { const m = pr.dob.match(/^(\d{2})\/(\d{2})\/(\d{4})$/); e.dob = m ? `${m[3]}-${m[2]}-${m[1]}` : e.dob; }
      if (!e.tmId) e.tmId = id;
      e.tmUpdatedAt = p.updatedAt;
    };
    for (const file of ['jogadores', 'player_db']) {
      const list = readData(file);
      let changed = false;
      for (const e of list) {
        const r = tmPlayerRef(e.tmLink || e.tmUrl, e.tmId);
        if (r && r.id === id) { apply(e); changed = true; }
      }
      if (changed) writeData(file, list);
    }
  }

  // ── Refresh one contact from their TM profile ───────────────────────────────
  // Updates role / club / league / country (never name, phone or email) and keeps a
  // small log of what changed, so you can see who moved.
  async function refreshContact(item, tmFetch) {
    const { slug, type, id, key } = item.ref;
    const html = await tmFetch(`${TM}/${slug}/profil/${type}/${id}`);
    const p = parseTmPerson(html, type);
    const store = readObj('tm_store', { players: {}, clubs: {} });
    store.people = store.people || {};
    store.people[key] = { key, name: item.name, ...p, updatedAt: nowIso() };
    writeData('tm_store', store);

    const list = readData('contacts');
    const today = localParts().date;
    let changed = false;
    for (const c of list) {
      const r = tmPersonRef(c.tm);
      if (!r || r.key !== key) continue;
      // Without Club → club / league / country are cleared. Otherwise only fields found on the page are written.
      // Country is not written for now (handled later by a separate function).
      const fields = p.withoutClub ? ['role', 'club', 'league', 'country'] : ['role', 'club', 'league'];
      for (const f of fields) {
        const v = p[f] || '';
        if (!p.withoutClub && !v) continue;               // not found → keep what we have
        if (p.withoutClub && f === 'role' && !v) continue;
        if (String(c[f] || '').trim() === v) continue;
        c.tmChanges = [...(c.tmChanges || []), { d: today, field: f, from: c[f] || '', to: v }].slice(-20);
        c[f] = v;
        state.counts.contactChanges = (state.counts.contactChanges || 0) + 1;
      }
      c.tmCheckedAt = nowIso();
      changed = true;
    }
    if (changed) writeData('contacts', list);
  }

  // ── Refresh one Brazil Map club (team performance page = squad + stats) ────
  async function refreshBrazilClub(item, tmFetch) {
    const { slug, id } = item.ref;
    const html = await tmFetch(`${TM}/${slug}/leistungsdaten/verein/${id}/plus/0`);
    const squad = parseTmPerf(html);
    const store = readObj('tm_store', { players: {}, clubs: {} });
    store.clubs[id] = { tmClubId: id, name: item.name, tmUrl: `${TM}/${slug}/startseite/verein/${id}`,
      squad: squad.map(s => ({ tmId: s.tmId, name: s.name, position: s.position, age: s.age, apps: s.apps, goals: s.goals, mins: s.mins })),
      updatedAt: nowIso() };
    writeData('tm_store', store);
  }

  // ── Refresh one Squad Analyses club (reuses the existing refresh buttons) ──
  async function refreshSqanClub(item, tmFetch, ssFetch) {
    const fakeRes = () => { const r = { code: 200, body: null }; r.status = c => { r.code = c; return r; }; r.json = b => { r.body = b; return r; }; return r; };
    const req = { params: { id: item.analysisId, clubId: item.clubId } };
    const errs = [];
    const a = readData('squad-analyses').find(x => x.id === item.analysisId);
    const c = a && (a.clubs || []).find(x => x.clubId === item.clubId);
    if (!c) return;
    if ((c.competitions && c.competitions.length) || c.tmPerfUrl) {
      const r = fakeRes();
      await sqanRefreshPerfHandler(req, r, tmFetch);
      if (r.code >= 400) errs.push('performance: ' + (r.body && r.body.error));
    }
    if (c.ssTeamId && c.ssTournaments && c.ssTournaments.length) {
      const r = fakeRes();
      await sqanRefreshSsHandler(req, r, ssFetch);
      if (r.code >= 400) errs.push('SofaScore: ' + (r.body && r.body.error));
    }
    const store = readObj('tm_store', { players: {}, clubs: {} });
    store.clubs[item.key] = { name: item.name, updatedAt: nowIso(), errors: errs };
    writeData('tm_store', store);
    if (errs.length) throw new Error(errs.join('; '));
  }

  // ── Scheduler + resume after restart ───────────────────────────────────────
  if (state.status === 'running') {
    state.status = 'idle';
    state.message = 'Interrupted by a server restart — continuing automatically';
    saveState();
    setTimeout(() => runRefresh('resume').catch(e => logError('resume', e)), 2 * 60 * 1000);
  }
  setInterval(() => {
    const lp = localParts();
    if (lp.weekday === AUTO_WEEKDAY && lp.hour >= AUTO_HOUR && state.lastAutoRunDate !== lp.date && state.status !== 'running') {
      runRefresh('auto').catch(e => logError('auto', e));
    }
  }, 10 * 60 * 1000);

  function nextAutoRun() {
    // Next Monday 03:00 local, as a readable local string
    const lp = localParts();
    const base = new Date(lp.date + 'T12:00:00Z');
    let add = (AUTO_WEEKDAY - lp.weekday + 7) % 7;
    if (add === 0 && state.lastAutoRunDate === lp.date) add = 7;   // already ran this Monday
    const d = new Date(base.getTime() + add * 86400000);
    return d.toISOString().slice(0, 10) + ` 0${AUTO_HOUR}:00 (Brasília)`;
  }

  // ── API ────────────────────────────────────────────────────────────────────
  app.get('/api/refresh/status', (req, res) => {
    const store = readObj('tm_store', { players: {}, clubs: {} });
    res.json({ ...state, nextAutoRun: nextAutoRun(), runs: readData('refresh_runs').slice(0, 5),
      storeCounts: { players: Object.keys(store.players).length, clubs: Object.keys(store.clubs).length },
      plan: (() => { const { queue, skipped } = buildQueue(false); return { toDo: queue.length, skipped, estMinutes: Math.round(queue.reduce((s, q) => s + (q.type === 'club' || q.type === 'contact' ? 1 : 2), 0) * 9 / 60) }; })(),
      contactPlan: (() => { const { queue, skipped } = buildQueue(false, 'contacts'); return { toDo: queue.length, skipped, withLink: queue.length + skipped, estMinutes: Math.round(queue.length * 9 / 60) }; })() });
  });

  app.post('/api/refresh/start', (req, res) => {
    if (state.status === 'running') return res.status(409).json({ error: 'A refresh is already running.' });
    const force = !!(req.body && req.body.force);
    const scope = req.body && req.body.scope === 'contacts' ? 'contacts' : 'all';
    runRefresh('manual', { force, scope }).catch(e => { logError('run', e); state.status = 'idle'; saveState(); });
    res.json({ ok: true });
  });

  app.post('/api/refresh/stop', (req, res) => {
    if (state.status !== 'running') return res.json({ ok: true, message: 'Nothing running.' });
    stopRequested = true;
    res.json({ ok: true, message: 'Stopping after the current item…' });
  });

  // Tracked players (Players + Player Database) with latest data, deltas and history
  app.get('/api/performance', (req, res) => {
    const store = readObj('tm_store', { players: {}, clubs: {} });
    const hist  = readObj('tm_history', {});
    const groups = {};
    const mark = (list, g) => list.forEach(e => {
      const r = tmPlayerRef(e.tmLink || e.tmUrl, e.tmId);
      const key = r ? r.id : 'local:' + e.id;
      (groups[key] = groups[key] || { groups: new Set(), name: e.name, local: e }).groups.add(g);
    });
    mark(readData('jogadores'), 'jogadores');
    mark(readData('player_db'), 'player_db');
    const rows = Object.entries(groups).map(([key, g]) => {
      const sp = store.players[key];
      const h  = hist[key] || [];
      const last = h[h.length - 1], prev = h[h.length - 2];
      const delta = k => (last && prev && last[k] != null && prev[k] != null && last.season === prev.season) ? last[k] - prev[k] : null;
      return {
        tmId: sp ? key : null, groups: [...g.groups], name: g.name || sp?.name,
        club: sp?.profile?.club || g.local.club || '', league: sp?.profile?.league || g.local.league || '',
        position: sp?.profile?.position || g.local.position || '', marketValue: sp?.profile?.marketValue || g.local.marketValue || '',
        season: sp?.perf?.season || null, total: sp?.perf?.total || null, comps: sp?.perf?.comps || [],
        dMins: delta('mins'), dApps: delta('apps'), dGoals: delta('goals'),
        dMv: (last && prev && last.mvNum != null && prev.mvNum != null) ? last.mvNum - prev.mvNum : null,
        history: h.slice(-26), updatedAt: sp?.updatedAt || null, tmUrl: sp?.tmUrl || g.local.tmLink || '',
      };
    });
    res.json({ players: rows });
  });

  // Latest refreshed squad for a Brazil Map club
  app.get('/api/refresh/club/:tmClubId', (req, res) => {
    const store = readObj('tm_store', { players: {}, clubs: {} });
    res.json(store.clubs[req.params.tmClubId] || null);
  });

  // Diagnostic: fetch + parse one player exactly as the weekly run does (2 TM requests)
  app.get('/api/refresh/test-player', async (req, res) => {
    const ref = tmPlayerRef(req.query.url, req.query.tmId);
    if (!ref) return res.status(400).json({ error: 'Pass ?url=<TM player link>' });
    try {
      const profile = parseTmProfile(await fetchTmPagePython(`${TM}/${ref.slug}/profil/spieler/${ref.id}`));
      const perf    = parseTmPlayerPerf(await fetchTmPagePython(`${TM}/${ref.slug}/leistungsdaten/spieler/${ref.id}`));
      res.json({ ref, profile, perf });
    } catch (err) { res.status(502).json({ error: err.message }); }
  });

  // Diagnostic: fetch + parse one contact profile (1 TM request). Also returns the page's header
  // section so the parser can be checked against the real layout.
  app.get('/api/refresh/test-contact', async (req, res) => {
    const ref = tmPersonRef(req.query.url);
    if (!ref) return res.status(400).json({ error: 'Pass ?url=<TM trainer/staff/player profile link>' });
    try {
      const html = await fetchTmPagePython(`${TM}/${ref.slug}/profil/${ref.type}/${ref.id}`);
      const start = html.indexOf('data-header');
      res.json({ ref, parsed: parseTmPerson(html, ref.type), blocked: isBlocked(html), length: html.length,
                 header: start >= 0 ? html.slice(Math.max(0, start - 200), start + 7000) : html.slice(0, 3000) });
    } catch (err) { res.status(502).json({ error: err.message }); }
  });

  return { runRefresh, parseTmPlayerPerf, parseTmPerson, buildQueue };
};
