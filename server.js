'use strict';

const express  = require('express');
const path     = require('path');
const fs       = require('fs');
const crypto   = require('crypto');
const multer   = require('multer');
const { spawn } = require('child_process');
const { fetch: undiciFetch, ProxyAgent } = require('undici');

const app  = express();
const PORT = process.env.PORT || 3000;

// In production use the persistent disk; locally use ./data
const DATA_DIR = process.env.NODE_ENV === 'production'
  ? '/data'
  : path.join(__dirname, 'data');
const PDF_DIR    = path.join(DATA_DIR, 'pdfs');
const BADGES_DIR = path.join(DATA_DIR, 'badges');
const PHOTOS_DIR = path.join(DATA_DIR, 'photos');
const ADMIN_PW   = process.env.ADMIN_PASSWORD;

fs.mkdirSync(PDF_DIR,    { recursive: true });
fs.mkdirSync(BADGES_DIR, { recursive: true });
fs.mkdirSync(PHOTOS_DIR, { recursive: true });

// ── Middleware ──────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── Multer (PDF uploads) ────────────────────────────────────────────────────
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, PDF_DIR),
    filename:    (req, file, cb) => cb(null, req.params.id + '.pdf'),
  }),
  fileFilter: (req, file, cb) => cb(null, file.mimetype === 'application/pdf'),
  limits: { fileSize: 20 * 1024 * 1024 },
});

// ── Multer (player photo uploads) ───────────────────────────────────────────
const photoUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, PHOTOS_DIR),
    filename:    (req, file, cb) => cb(null, req.params.id + '.jpg'),
  }),
  fileFilter: (req, file, cb) => cb(null, file.mimetype.startsWith('image/')),
  limits: { fileSize: 5 * 1024 * 1024 },
});

// ── Multer (badge image uploads) ────────────────────────────────────────────
const badgeUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, BADGES_DIR),
    filename:    (req, file, cb) => cb(null, req.params.id + '.png'),
  }),
  fileFilter: (req, file, cb) => cb(null, file.mimetype.startsWith('image/')),
  limits: { fileSize: 5 * 1024 * 1024 },
});

// ── Data helpers ────────────────────────────────────────────────────────────
const dataFile = name => path.join(DATA_DIR, name + '.json');

function readData(name) {
  try { return JSON.parse(fs.readFileSync(dataFile(name), 'utf8')); }
  catch { return []; }
}

function writeData(name, data) {
  fs.writeFileSync(dataFile(name), JSON.stringify(data, null, 2));
}

function today() {
  const d = new Date();
  return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`;
}

function blankDestino(player) {
  return {
    id: 'dest-' + player.id,
    playerId: player.id,
    playerName: player.name,
    club: '', league: '', country: '',
    agency: '',
    level: '', fee: '', date: '', notes: '', lastTmCheck: '',
  };
}

// ── Seed & init ─────────────────────────────────────────────────────────────
const SEED_PLAYERS = [
  {
    id: 'seed-1', name: 'Ibrahima Dieng', position: 'Centroavante Aéreo',
    year: 2005, nationality: 'Senegal', contract: '30/06/2026', vigencia: '',
    agent: 'Livre', rights: 'Livre', salary: '', league: 'França',
    status: 'Disponível',
    highlights: 'https://youtu.be/We33KPrrkMI?si=IVCDUzIqOshsV9Zp',
    transfermarkt: 'https://www.transfermarkt.com.br/ibrahima-dieng/profil/spieler/1401866',
    characteristics: ['Cabeceador', 'Alto', 'Boa finalização', 'Centroavante aéreo'],
    notes: '', dateAdded: '10/06/2026',
  },
  {
    id: 'seed-2', name: 'Assane Bèye', position: 'Zagueiro Central de Combate à Bola',
    year: 2000, nationality: 'Senegal', contract: '30/06/2026', vigencia: '',
    agent: 'Livre', rights: 'Livre', salary: '€ 15.000/mês net', league: 'Aberto',
    status: 'Disponível',
    highlights: 'https://www.youtube.com/watch?v=K996aBvbJG8&t=168s',
    transfermarkt: 'https://www.transfermarkt.com.br/assane-beye/profil/spieler/1184401',
    characteristics: ['Rápido', 'Explosivo', 'Forte', 'Físico privilegiado', 'Zagueiro construtor', 'Pressing', 'Marcação individual'],
    notes: 'Velocidade máxima 33,32 km/h · 12 sprints · 68 acelerações em 101 min. Apto para sistemas de linha alta.',
    dateAdded: '10/06/2026',
  },
  {
    id: 'seed-3', name: 'Gustavo Félix', position: 'Goleiro',
    year: 2007, nationality: 'Brasil', contract: '30/06/2026', vigencia: '31/12/2028',
    agent: 'Sebben', rights: 'Fluminense', salary: 'R$ 15.000/mês', league: 'Aberto',
    status: 'Disponível',
    highlights: 'https://youtu.be/rPiXUHVQjOc?si=DK7R4GbLa4fivfwI',
    transfermarkt: 'https://www.transfermarkt.com.br/gustavo-felix/profil/spieler/1355368',
    characteristics: ['Saída de bola', 'Sweeper-keeper', 'Resistente', 'Calmo'],
    notes: 'Treinos semanais com Juninho/Pascal. Maior carga física no GPS do Fluminense.',
    dateAdded: '10/06/2026',
  },
];

if (!fs.existsSync(dataFile('players'))) {
  writeData('players',      SEED_PLAYERS);
  writeData('assinados',    []);
  writeData('destinos',     SEED_PLAYERS.map(blankDestino));
  writeData('contacts',     []);
  writeData('parceiros',    []);
  writeData('birthday_pins', []);
  console.log('Data initialised with seed players.');
}
if (!fs.existsSync(dataFile('parceiros')))     writeData('parceiros',     []);
if (!fs.existsSync(dataFile('birthday_pins'))) writeData('birthday_pins', []);
if (!fs.existsSync(dataFile('pedidos')))       writeData('pedidos',       []);
if (!fs.existsSync(dataFile('player_db')))       writeData('player_db',       []);
if (!fs.existsSync(dataFile('jogadores')))       writeData('jogadores',       []);
if (!fs.existsSync(dataFile('brazil_clubs')))    writeData('brazil_clubs',    []);
if (!fs.existsSync(dataFile('player-registry'))) writeData('player-registry', {});
// ── Migrate club-db-leagues to seasons-based model (one-time) ─────────────────
{
  const leagues = readData('club-db-leagues');
  let migrated = false;
  for (const l of leagues) {
    if (!l.seasons) {
      l.seasons = {};
      const yr = String(l.year || '');
      // Preserve existing year+clubs as a season entry
      if (yr && l.clubs && l.clubs.length) {
        l.seasons[yr] = { tmUrl: l.tmUrl || '', clubs: l.clubs };
      }
      // Don't delete l.clubs or l.year — backward compat for fill-perf-auto
      migrated = true;
    }
  }
  if (migrated) { writeData('club-db-leagues', leagues); console.log('[startup] Migrated club-db-leagues to seasons model.'); }
}

if (!fs.existsSync(dataFile('conversations')))  writeData('conversations',  []);
if (!fs.existsSync(dataFile('pdp_events')))     writeData('pdp_events',     []);
if (!fs.existsSync(dataFile('pdp_monitor')))    writeData('pdp_monitor',    []);
if (!fs.existsSync(dataFile('pdp_requests')))   writeData('pdp_requests',   []);
if (!fs.existsSync(dataFile('outreaches')))     writeData('outreaches',     []);
{
  const agenciesPath  = path.join(DATA_DIR, 'agencies.json');
  const bundledPath   = path.join(__dirname, 'data', 'agencies.json');
  let copiedFromBundle = false;

  let existing = [];
  if (fs.existsSync(agenciesPath)) {
    try { existing = JSON.parse(fs.readFileSync(agenciesPath, 'utf8')); } catch { existing = []; }
  }

  if (!Array.isArray(existing) || existing.length === 0) {
    if (fs.existsSync(bundledPath)) {
      fs.copyFileSync(bundledPath, agenciesPath);
      copiedFromBundle = true;
    } else if (!fs.existsSync(agenciesPath)) {
      writeData('agencies', []);
    }
  }

  const loaded = readData('agencies');
  console.log(`[startup] DATA_DIR       = ${DATA_DIR}`);
  console.log(`[startup] agencies path  = ${agenciesPath}`);
  console.log(`[startup] bundled path   = ${bundledPath} (exists: ${fs.existsSync(bundledPath)})`);
  console.log(`[startup] agencies loaded: ${loaded.length}${copiedFromBundle ? ' — copied from bundled file' : ''}`);
}

// ── Ligue clubs seed ──────────────────────────────────────────────────────────
// 2026-27 season: 18 Ligue 1 + 18 Ligue 2 = 36 clubs
const SEED_LIGUE_CLUBS = [
  // LIGUE 1 (18)
  { id:'club-psg',         name:'Paris Saint-Germain',       shortName:'PSG',     league:'Ligue 1', city:'Paris',            lat:48.8414, lon:2.2530,  svgX:244, svgY:152, color:'#004170', staff:[], players:[], notes:'' },
  { id:'club-marseille',   name:'Olympique de Marseille',    shortName:'OM',      league:'Ligue 1', city:'Marseille',        lat:43.2697, lon:5.3963,  svgX:340, svgY:466, color:'#0070B8', staff:[], players:[], notes:'' },
  { id:'club-monaco',      name:'AS Monaco',                 shortName:'Monaco',  league:'Ligue 1', city:'Monaco',           lat:43.7273, lon:7.4159,  svgX:410, svgY:448, color:'#E4002B', staff:[], players:[], notes:'' },
  { id:'club-lyon',        name:'Olympique Lyonnais',        shortName:'OL',      league:'Ligue 1', city:'Lyon',             lat:45.7656, lon:5.0838,  svgX:327, svgY:327, color:'#0040A0', staff:[], players:[], notes:'' },
  { id:'club-lille',       name:'LOSC Lille',                shortName:'LOSC',    league:'Ligue 1', city:'Lille',            lat:50.6118, lon:3.1301,  svgX:268, svgY:51,  color:'#E41B17', staff:[], players:[], notes:'' },
  { id:'club-nice',        name:'OGC Nice',                  shortName:'Nice',    league:'Ligue 1', city:'Nice',             lat:43.7051, lon:7.1889,  svgX:402, svgY:440, color:'#000000', staff:[], players:[], notes:'' },
  { id:'club-lens',        name:'RC Lens',                   shortName:'Lens',    league:'Ligue 1', city:'Lens',             lat:50.4325, lon:2.8142,  svgX:258, svgY:62,  color:'#E4002B', staff:[], players:[], notes:'' },
  { id:'club-rennes',      name:'Stade Rennais FC',          shortName:'Rennes',  league:'Ligue 1', city:'Rennes',           lat:48.1076, lon:-1.7120, svgX:107, svgY:193, color:'#E41B17', staff:[], players:[], notes:'' },
  { id:'club-brest',       name:'Stade Brestois 29',         shortName:'Brest',   league:'Ligue 1', city:'Brest',            lat:48.3905, lon:-4.4860, svgX:16,  svgY:176, color:'#E41B17', staff:[], players:[], notes:'' },
  { id:'club-strasbourg',  name:'RC Strasbourg Alsace',      shortName:'RCSA',    league:'Ligue 1', city:'Strasbourg',       lat:48.5597, lon:7.7456,  svgX:421, svgY:164, color:'#1A78C2', staff:[], players:[], notes:'' },
  { id:'club-toulouse',    name:'Toulouse FC',               shortName:'TFC',     league:'Ligue 1', city:'Toulouse',         lat:43.5836, lon:1.4343,  svgX:213, svgY:449, color:'#5C2D91', staff:[], players:[], notes:'' },
  { id:'club-lehavre',     name:'Le Havre AC',               shortName:'HAC',     league:'Ligue 1', city:'Le Havre',         lat:49.4992, lon:0.1069,  svgX:167, svgY:113, color:'#1B75BC', staff:[], players:[], notes:'' },
  { id:'club-auxerre',     name:'AJ Auxerre',                shortName:'AJA',     league:'Ligue 1', city:'Auxerre',          lat:47.7997, lon:3.5674,  svgX:284, svgY:210, color:'#004C97', staff:[], players:[], notes:'' },
  { id:'club-angers',      name:'Angers SCO',                shortName:'SCO',     league:'Ligue 1', city:'Angers',           lat:47.4678, lon:-0.5543, svgX:148, svgY:227, color:'#1B3E7B', staff:[], players:[], notes:'' },
  { id:'club-parisfc',     name:'Paris FC',                  shortName:'PFC',     league:'Ligue 1', city:'Paris',            lat:48.8193, lon:2.3454,  svgX:248, svgY:157, color:'#C8102E', staff:[], players:[], notes:'' },
  { id:'club-lorient',     name:'FC Lorient',                shortName:'Lorient', league:'Ligue 1', city:'Lorient',          lat:47.7460, lon:-3.3688, svgX:51,  svgY:216, color:'#F5A623', staff:[], players:[], notes:'' },
  { id:'club-lemans',      name:'Le Mans FC',                shortName:'Le Mans', league:'Ligue 1', city:'Le Mans',          lat:47.9953, lon:0.1987,  svgX:145, svgY:207, color:'#C41E3A', staff:[], players:[], notes:'' },
  { id:'club-troyes',      name:'ESTAC Troyes',              shortName:'ESTAC',   league:'Ligue 1', city:'Troyes',           lat:48.2928, lon:4.0783,  svgX:295, svgY:175, color:'#004B9E', staff:[], players:[], notes:'' },
  // LIGUE 2 (18)
  { id:'club-grenoble',    name:'Grenoble Foot 38',          shortName:'GF38',    league:'Ligue 2', city:'Grenoble',         lat:45.1885, lon:5.7245,  svgX:355, svgY:358, color:'#1B75BC', staff:[], players:[], notes:'' },
  { id:'club-rodez',       name:'Rodez AF',                  shortName:'RAF',     league:'Ligue 2', city:'Rodez',            lat:44.3502, lon:2.5754,  svgX:247, svgY:404, color:'#E41B17', staff:[], players:[], notes:'' },
  { id:'club-dunkerque',   name:'USL Dunkerque',             shortName:'Dunkerque',league:'Ligue 2',city:'Dunkerque',        lat:51.0356, lon:2.3775,  svgX:245, svgY:28,  color:'#1A5276', staff:[], players:[], notes:'' },
  { id:'club-laval',       name:'Stade Lavallois',           shortName:'Laval',   league:'Ligue 2', city:'Laval',            lat:48.0716, lon:-0.7770, svgX:138, svgY:200, color:'#F5A623', staff:[], players:[], notes:'' },
  { id:'club-pau',         name:'Pau FC',                    shortName:'Pau',     league:'Ligue 2', city:'Pau',              lat:43.2951, lon:-0.3708, svgX:151, svgY:466, color:'#1B75BC', staff:[], players:[], notes:'' },
  { id:'club-sochaux',     name:'FC Sochaux-Montbéliard',   shortName:'Sochaux', league:'Ligue 2', city:'Sochaux',          lat:47.5044, lon:6.7962,  svgX:390, svgY:222, color:'#FFD700', staff:[], players:[], notes:'' },
  { id:'club-dijon',       name:'Dijon FCO',                 shortName:'DFCO',    league:'Ligue 2', city:'Dijon',            lat:47.3167, lon:5.0367,  svgX:331, svgY:238, color:'#E41B17', staff:[], players:[], notes:'' },
  { id:'club-clermont',    name:'Clermont Foot 63',          shortName:'CF63',    league:'Ligue 2', city:'Clermont-Ferrand', lat:45.7397, lon:3.0836,  svgX:268, svgY:324, color:'#E41B17', staff:[], players:[], notes:'' },
  { id:'club-metz',        name:'FC Metz',                   shortName:'Metz',    league:'Ligue 2', city:'Metz',             lat:49.1090, lon:6.1869,  svgX:371, svgY:136, color:'#8B0000', staff:[], players:[], notes:'' },
  { id:'club-montpellier', name:'Montpellier HSC',           shortName:'MHSC',    league:'Ligue 2', city:'Montpellier',      lat:43.6224, lon:3.8189,  svgX:294, svgY:449, color:'#005BAA', staff:[], players:[], notes:'' },
  { id:'club-saintetienne',name:'AS Saint-Étienne',          shortName:'ASSE',    league:'Ligue 2', city:'Saint-Étienne',    lat:45.4601, lon:4.3897,  svgX:310, svgY:348, color:'#007F3F', staff:[], players:[], notes:'' },
  { id:'club-reims',       name:'Stade de Reims',            shortName:'Reims',   league:'Ligue 2', city:'Reims',            lat:49.2574, lon:4.0160,  svgX:298, svgY:125, color:'#E41B17', staff:[], players:[], notes:'' },
  { id:'club-nantes',      name:'FC Nantes',                 shortName:'FCN',     league:'Ligue 2', city:'Nantes',           lat:47.2560, lon:-1.5261, svgX:115, svgY:244, color:'#F5A623', staff:[], players:[], notes:'' },
  { id:'club-annecy',      name:'FC Annecy',                 shortName:'Annecy',  league:'Ligue 2', city:'Annecy',           lat:45.8892, lon:6.1261,  svgX:360, svgY:335, color:'#E41B17', staff:[], players:[], notes:'' },
  { id:'club-boulogne',    name:'US Boulogne-sur-Mer',       shortName:'USBCO',   league:'Ligue 2', city:'Boulogne-sur-Mer', lat:50.7225, lon:1.6148,  svgX:205, svgY:55,  color:'#CC0000', staff:[], players:[], notes:'' },
  { id:'club-guingamp',    name:'En Avant Guingamp',         shortName:'EAG',     league:'Ligue 2', city:'Guingamp',         lat:48.5637, lon:-3.1498, svgX:60,  svgY:183, color:'#E41B17', staff:[], players:[], notes:'' },
  { id:'club-nancy',       name:'AS Nancy-Lorraine',         shortName:'ASNL',    league:'Ligue 2', city:'Nancy',            lat:48.6921, lon:6.1849,  svgX:358, svgY:138, color:'#E41B17', staff:[], players:[], notes:'' },
  { id:'club-redstar',     name:'Red Star FC',               shortName:'Red Star',league:'Ligue 2', city:'Saint-Ouen',       lat:48.9124, lon:2.3389,  svgX:248, svgY:150, color:'#E41B17', staff:[], players:[], notes:'' },
];
if (!fs.existsSync(dataFile('ligue_clubs'))) writeData('ligue_clubs', SEED_LIGUE_CLUBS);
// Migration: sync ligue_clubs.json to 2026-27 season roster
(function syncClubs2627() {
  const validIds = new Set(SEED_LIGUE_CLUBS.map(c => c.id));
  let clubs = readData('ligue_clubs');
  let changed = false;

  // Remove clubs no longer in any division
  const filtered = clubs.filter(c => {
    if (!validIds.has(c.id)) { changed = true; return false; }
    return true;
  });

  // Add new clubs not yet in file
  const existing = new Set(filtered.map(c => c.id));
  SEED_LIGUE_CLUBS.forEach(s => {
    if (!existing.has(s.id)) { filtered.push(s); changed = true; }
  });

  // Patch league, lat, lon from seed
  const patched = filtered.map(c => {
    const s = SEED_LIGUE_CLUBS.find(x => x.id === c.id);
    if (!s) return c;
    const updates = {};
    if (c.league !== s.league) updates.league = s.league;
    if (c.lat == null) updates.lat = s.lat;
    if (c.lon == null) updates.lon = s.lon;
    if (Object.keys(updates).length) { changed = true; return { ...c, ...updates }; }
    return c;
  });

  if (changed) writeData('ligue_clubs', patched);
})();

// Migration: normalize player status values to English
(function migrateStatusToEnglish() {
  const map = { 'Disponível':'Available','Em Negociação':'Negotiating','Colocado':'Unavailable','Placed':'Unavailable','Assinado':'Signed' };
  ['players','assinados','parceiros'].forEach(section => {
    const list = readData(section);
    let changed = false;
    const patched = list.map(p => {
      if (map[p.status]) { changed = true; return { ...p, status: map[p.status] }; }
      return p;
    });
    if (changed) writeData(section, patched);
  });
})();

// Migration: normalize player league values to English
(function migrateLeaguesToEnglish() {
  const map = {
    'França':'France','Bélgica':'Belgium','Países Baixos':'Netherlands',
    'Holanda':'Netherlands','Alemanha':'Germany','Espanha':'Spain',
    'Inglaterra':'England','Itália':'Italy','Aberto':'Open',
    'Aberto (qualquer liga)':'Open',
  };
  ['players','assinados','parceiros'].forEach(section => {
    const list = readData(section);
    let changed = false;
    const patched = list.map(p => {
      if (p.league && map[p.league]) { changed = true; return { ...p, league: map[p.league] }; }
      return p;
    });
    if (changed) writeData(section, patched);
  });
})();

// ── Parceiros seed migration ──────────────────────────────────────────────────
const SEED_PARCEIROS = [
  {
    id: 'parc-1', name: 'Arthur Alves de Souza',
    position: 'Zagueiro, 1º Volante', birthday: '2011-03-01',
    nationality: 'Brasil', club: 'Athletico Paranaense',
    status: 'Disponível', league: 'Aberto',
    agent: '', rights: '', salary: '', contract: '', vigencia: '',
    highlights: '', transfermarkt: '', characteristics: [],
    notes: 'Pé dominante: Direito | RG: 13856907-1 | CPF: 108.511.469-45',
    dateAdded: today(),
  },
  {
    id: 'parc-3', name: 'Ricardo Lopes Antunes de Brito',
    position: 'Meia', birthday: '2019-01-08',
    nationality: 'Brasil', club: 'Santos FC',
    status: 'Disponível', league: 'Aberto',
    agent: '', rights: '', salary: '', contract: '', vigencia: '',
    highlights: '', transfermarkt: '', characteristics: [],
    notes: 'Pé dominante: Direito | Calçado: 32 | CPF: 098.112.941-27',
    dateAdded: today(),
  },
  {
    id: 'parc-4', name: 'Pedro Maia Cavalcante',
    position: 'Segundo Volante / Meia', birthday: '2021-07-15',
    nationality: 'Brasil', club: 'Vila Nova FC',
    status: 'Disponível', league: 'Aberto',
    agent: '', rights: '', salary: '', contract: '', vigencia: '',
    highlights: '', transfermarkt: '', characteristics: [],
    notes: 'Pé dominante: Direito | Calçado: 40 | RG: 3563083 | CPF: 10070668140',
    dateAdded: today(),
  },
  {
    id: 'parc-5', name: 'Lucas Miranda',
    position: 'Volante', birthday: '2010-02-11',
    nationality: 'Brasil', club: 'Atlético Goianiense',
    status: 'Disponível', league: 'Aberto',
    agent: '', rights: '', salary: '', contract: '', vigencia: '',
    highlights: '', transfermarkt: '', characteristics: [],
    notes: 'Pé dominante: Direito | Calçado: 42 | RG: 3943787 | CPF: 04987645165',
    dateAdded: today(),
  },
  {
    id: 'parc-6', name: 'Samuel Frota',
    position: 'Volante', birthday: null,
    nationality: 'Brasil', club: 'Vila Nova',
    status: 'Disponível', league: 'Aberto',
    agent: '', rights: '', salary: '', contract: '', vigencia: '',
    highlights: '', transfermarkt: '', characteristics: [],
    notes: 'Pé dominante: Destro | Calçado: 42 | RG: 3.980.537 | CPF: 051.093.741-12',
    dateAdded: today(),
  },
  {
    id: 'parc-7', name: 'Davi Frota',
    position: 'Meia', birthday: null,
    nationality: 'Brasil', club: 'Vila Nova',
    status: 'Disponível', league: 'Aberto',
    agent: '', rights: '', salary: '', contract: '', vigencia: '',
    highlights: '', transfermarkt: '', characteristics: [],
    notes: 'Pé dominante: Destro | Calçado: 41 | RG: 3.980.500 | CPF: 05109372179',
    dateAdded: today(),
  },
  {
    id: 'parc-8', name: 'Marcelo Alves de Souza Filho',
    position: 'Volante / Meio Campo', birthday: '2007-01-06',
    nationality: 'Brasil', club: 'Pafos FC',
    status: 'Disponível', league: 'Aberto',
    agent: '', rights: '', salary: '', contract: '', vigencia: '',
    highlights: '', transfermarkt: '', characteristics: [],
    notes: 'Pé dominante: Direito | Calçado: 43 | CPF: 108.511.599-23',
    dateAdded: today(),
  },
  {
    id: 'parc-10', name: 'Guilherme Henrique de Sousa Róbias',
    position: 'Centroavante', birthday: '2010-12-12',
    nationality: 'Brasil', club: 'Legião-DF',
    status: 'Disponível', league: 'Aberto',
    agent: '', rights: '', salary: '', contract: '', vigencia: '',
    highlights: '', transfermarkt: '', characteristics: [],
    notes: 'Pé dominante: Direito | Altura: 1,85 | Calçado: 44 | RG: 4.023.196 | CPF: 08722992103',
    dateAdded: today(),
  },
  {
    id: 'parc-9', name: 'João Vasconcelos Árabe',
    position: 'Meia', birthday: '2010-12-05',
    nationality: 'Brasil', club: 'Ferroviária',
    status: 'Disponível', league: 'Aberto',
    agent: '', rights: '', salary: '', contract: '', vigencia: '',
    highlights: '', transfermarkt: '', characteristics: [],
    notes: 'Pé dominante: Destro | Calçado: 43 | RG: 3776188 | CPF: 09214912122',
    dateAdded: today(),
  },
  {
    id: 'parc-2', name: 'Miqueias da Silva Paes Landim',
    position: 'Centroavante, Meia-Atacante', birthday: '2013-02-08',
    nationality: 'Brasil', club: 'São Paulo Futebol Clube',
    status: 'Disponível', league: 'Aberto',
    agent: '', rights: '', salary: '', contract: '', vigencia: '',
    highlights: '', transfermarkt: '', characteristics: [],
    notes: 'Pé dominante: Direito | Calçado: 37 | RG: 4.425.001 DF | CPF: 099.065.051-09',
    dateAdded: today(),
  },
];

{
  const parc = readData('parceiros');
  let changed = false;
  SEED_PARCEIROS.forEach(sp => {
    if (!parc.find(p => p.id === sp.id || p.name === sp.name)) {
      parc.push(sp); changed = true;
    }
  });
  if (changed) writeData('parceiros', parc);
}

// ── API: bulk load (single round-trip on page open) ─────────────────────────
app.get('/api/data', (req, res) => {
  res.json({
    players:      readData('players'),
    assinados:    readData('assinados'),
    destinos:     readData('destinos'),
    contacts:     readData('contacts'),
    parceiros:    readData('parceiros'),
    birthdayPins: readData('birthday_pins'),
    agencies:     readData('agencies'),
    ligueClubs:   readData('ligue_clubs'),
    brazilClubs:  readData('brazil_clubs'),
    pedidos:       readData('pedidos'),
    playerDb:      readData('player_db'),
    conversations: readData('conversations'),
    pdpEvents:     readData('pdp_events'),
    pdpMonitor:    readData('pdp_monitor'),
    pdpRequests:   readData('pdp_requests'),
    outreaches:    readData('outreaches'),
    jogadores:     readData('jogadores'),
  });
});

// ── Player Database ──────────────────────────────────────────────────────────
app.get('/api/player-db', (req, res) => res.json(readData('player_db')));

app.post('/api/player-db', express.json(), (req, res) => {
  const list  = readData('player_db');
  const entry = { id: 'pdb-' + Date.now(), dateAdded: today(), ...req.body };
  list.push(entry);
  writeData('player_db', list);
  res.status(201).json(entry);
});

app.put('/api/player-db/:id', express.json(), (req, res) => {
  const list = readData('player_db');
  const idx  = list.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('player_db', list);
  res.json(list[idx]);
});

app.delete('/api/player-db/:id', (req, res) => {
  writeData('player_db', readData('player_db').filter(e => e.id !== req.params.id));
  res.json({ ok: true });
});

// ── Players (Jogadores) — the agency's own working list of players ──────────
app.get('/api/jogadores', (req, res) => res.json(readData('jogadores')));

app.post('/api/jogadores', express.json(), (req, res) => {
  const list  = readData('jogadores');
  const entry = { id: 'jog-' + Date.now(), dateAdded: today(), ...req.body };
  list.push(entry);
  writeData('jogadores', list);
  res.status(201).json(entry);
});

app.put('/api/jogadores/:id', express.json(), (req, res) => {
  const list = readData('jogadores');
  const idx  = list.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body, id: list[idx].id };
  writeData('jogadores', list);
  res.json(list[idx]);
});

app.delete('/api/jogadores/:id', (req, res) => {
  writeData('jogadores', readData('jogadores').filter(e => e.id !== req.params.id));
  res.json({ ok: true });
});

// ── Players ─────────────────────────────────────────────────────────────────
app.get('/api/players', (req, res) => res.json(readData('players')));

app.post('/api/players', (req, res) => {
  const list   = readData('players');
  const player = { id: 'p-' + Date.now(), dateAdded: today(), ...req.body };
  list.push(player);
  writeData('players', list);

  const destinos = readData('destinos');
  destinos.push(blankDestino(player));
  writeData('destinos', destinos);

  res.status(201).json(player);
});

app.put('/api/players/:id', (req, res) => {
  const list = readData('players');
  const idx  = list.findIndex(p => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('players', list);
  res.json(list[idx]);
});

app.delete('/api/players/:id', (req, res) => {
  writeData('players', readData('players').filter(p => p.id !== req.params.id));
  writeData('destinos', readData('destinos').filter(d => d.playerId !== req.params.id));
  const pdf = path.join(PDF_DIR, req.params.id + '.pdf');
  if (fs.existsSync(pdf)) fs.unlinkSync(pdf);
  res.json({ ok: true });
});

// ── Assinados ────────────────────────────────────────────────────────────────
app.get('/api/assinados', (req, res) => res.json(readData('assinados')));

app.post('/api/assinados', (req, res) => {
  const list   = readData('assinados');
  const player = { id: 'a-' + Date.now(), dateAdded: today(), ...req.body };
  list.push(player);
  writeData('assinados', list);
  res.status(201).json(player);
});

app.put('/api/assinados/:id', (req, res) => {
  const list = readData('assinados');
  const idx  = list.findIndex(p => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('assinados', list);
  res.json(list[idx]);
});

app.delete('/api/assinados/:id', (req, res) => {
  writeData('assinados', readData('assinados').filter(p => p.id !== req.params.id));
  const pdf = path.join(PDF_DIR, req.params.id + '.pdf');
  if (fs.existsSync(pdf)) fs.unlinkSync(pdf);
  res.json({ ok: true });
});

// ── Destinos ─────────────────────────────────────────────────────────────────
app.get('/api/destinos', (req, res) => res.json(readData('destinos')));

app.post('/api/destinos', (req, res) => {
  const list    = readData('destinos');
  const destino = { id: 'dest-' + Date.now(), lastTmCheck: '', ...req.body };
  list.push(destino);
  writeData('destinos', list);
  res.status(201).json(destino);
});

app.put('/api/destinos/:id', (req, res) => {
  const list = readData('destinos');
  const idx  = list.findIndex(d => d.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('destinos', list);
  res.json(list[idx]);
});

// ── Contacts ─────────────────────────────────────────────────────────────────
app.get('/api/contacts', (req, res) => res.json(readData('contacts')));

app.post('/api/contacts', (req, res) => {
  const list    = readData('contacts');
  const contact = { id: 'c-' + Date.now(), ...req.body };
  list.push(contact);
  writeData('contacts', list);
  res.status(201).json(contact);
});

app.put('/api/contacts/:id', (req, res) => {
  const list = readData('contacts');
  const idx  = list.findIndex(c => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('contacts', list);
  res.json(list[idx]);
});

app.delete('/api/contacts/:id', (req, res) => {
  writeData('contacts', readData('contacts').filter(c => c.id !== req.params.id));
  res.json({ ok: true });
});

// Excel import: add new contacts and update existing ones in one write
// body: { add: [ {...contact} ], update: [ { id, ...changedFields } ] }
const newContactId = () => 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
app.post('/api/contacts/bulk', (req, res) => {
  const { add = [], update = [] } = req.body || {};
  const list = readData('contacts');
  const byId = new Map(list.map(c => [c.id, c]));
  const now  = new Date().toISOString();
  let updated = 0;
  for (const u of update) {
    const c = byId.get(u.id);
    if (!c) continue;
    Object.assign(c, u, { id: c.id, updatedAt: now });
    updated++;
  }
  const added = add.map(c => ({ ...c, id: newContactId(), createdAt: now, updatedAt: now }));
  list.push(...added);
  writeData('contacts', list);
  res.json({ added: added.length, updated, total: list.length });
});

app.post('/api/contacts/bulk-delete', (req, res) => {
  const ids = new Set((req.body && req.body.ids) || []);
  const list = readData('contacts');
  const kept = list.filter(c => !ids.has(c.id));
  writeData('contacts', kept);
  res.json({ deleted: list.length - kept.length, total: kept.length });
});

// Merge two contacts: keep one (with the merged fields), delete the other and
// re-point anything that referenced the removed one (conversations, requests, campaigns)
app.post('/api/contacts/merge', (req, res) => {
  const { keepId, removeId, fields = {} } = req.body || {};
  if (!keepId || !removeId || keepId === removeId) return res.status(400).json({ error: 'keepId and removeId required' });
  const list = readData('contacts');
  const keep = list.find(c => c.id === keepId);
  if (!keep) return res.status(404).json({ error: 'Contact not found' });
  Object.assign(keep, fields, { id: keepId, updatedAt: new Date().toISOString() });
  writeData('contacts', list.filter(c => c.id !== removeId));
  const repoint = (file, fix) => { const l = readData(file); let ch = false; l.forEach(x => { if (fix(x)) ch = true; }); if (ch) writeData(file, l); };
  repoint('conversations', x => x.contactId === removeId ? (x.contactId = keepId, true) : false);
  repoint('pdp_requests',  x => x.contactId === removeId ? (x.contactId = keepId, true) : false);
  repoint('outreaches',    o => { let ch = false; (o.contacts || []).forEach(c => { if (c.contactId === removeId) { c.contactId = keepId; ch = true; } }); return ch; });
  res.json(keep);
});

// ── Parceiros ─────────────────────────────────────────────────────────────────
app.get('/api/parceiros', (req, res) => res.json(readData('parceiros')));

app.post('/api/parceiros', (req, res) => {
  const list   = readData('parceiros');
  const player = { id: 'par-' + Date.now(), dateAdded: today(), ...req.body };
  list.push(player);
  writeData('parceiros', list);
  res.status(201).json(player);
});

app.put('/api/parceiros/:id', (req, res) => {
  const list = readData('parceiros');
  const idx  = list.findIndex(p => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('parceiros', list);
  res.json(list[idx]);
});

app.delete('/api/parceiros/:id', (req, res) => {
  writeData('parceiros', readData('parceiros').filter(p => p.id !== req.params.id));
  const pdf = path.join(PDF_DIR, req.params.id + '.pdf');
  if (fs.existsSync(pdf)) fs.unlinkSync(pdf);
  res.json({ ok: true });
});

// ── Agencies ──────────────────────────────────────────────────────────────────
app.get('/api/agencies', (req, res) => res.json(readData('agencies')));

app.post('/api/agencies', (req, res) => {
  const list   = readData('agencies');
  const agency = { id: 'ag-' + Date.now(), dateAdded: today(), agents: [], scouts: [], players: [], pdpDeals: [], otherDeals: [], ...req.body };
  list.push(agency);
  writeData('agencies', list);
  res.status(201).json(agency);
});

app.put('/api/agencies/:id', (req, res) => {
  const list = readData('agencies');
  const idx  = list.findIndex(a => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('agencies', list);
  res.json(list[idx]);
});

app.delete('/api/agencies/:id', (req, res) => {
  writeData('agencies', readData('agencies').filter(a => a.id !== req.params.id));
  res.json({ ok: true });
});

// ── Ligue Clubs ────────────────────────────────────────────────────────────────
app.get('/api/ligue-clubs', (req, res) => res.json(readData('ligue_clubs')));

app.post('/api/ligue-clubs', (req, res) => {
  const list = readData('ligue_clubs');
  const club = { id: 'club-' + Date.now(), staff: [], players: [], notes: '', ...req.body };
  list.push(club);
  writeData('ligue_clubs', list);
  res.status(201).json(club);
});

app.put('/api/ligue-clubs/:id', (req, res) => {
  const list = readData('ligue_clubs');
  const idx  = list.findIndex(c => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('ligue_clubs', list);
  res.json(list[idx]);
});

app.delete('/api/ligue-clubs/:id', (req, res) => {
  writeData('ligue_clubs', readData('ligue_clubs').filter(c => c.id !== req.params.id));
  res.json({ ok: true });
});

// ── Player photos ─────────────────────────────────────────────────────────
app.post('/api/:section(players|assinados|parceiros)/:id/photo', photoUpload.single('photo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Invalid image' });
  res.json({ ok: true, url: '/api/player-photos/' + req.params.id });
});

app.get('/api/player-photos/:id', (req, res) => {
  const p = path.join(PHOTOS_DIR, req.params.id + '.jpg');
  if (!fs.existsSync(p)) return res.status(404).send('Not found');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(p);
});

// ── Pedidos ────────────────────────────────────────────────────────────────
app.get('/api/pedidos', (req, res) => res.json(readData('pedidos')));

app.post('/api/pedidos', (req, res) => {
  const list = readData('pedidos');
  const pedido = { id: 'pedido-' + Date.now(), playerIds: [], characteristics: [], status: 'open', dateCreated: today(), ...req.body };
  list.push(pedido);
  writeData('pedidos', list);
  res.status(201).json(pedido);
});

app.put('/api/pedidos/:id', (req, res) => {
  const list = readData('pedidos');
  const idx  = list.findIndex(p => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('pedidos', list);
  res.json(list[idx]);
});

app.delete('/api/pedidos/:id', (req, res) => {
  writeData('pedidos', readData('pedidos').filter(p => p.id !== req.params.id));
  res.json({ ok: true });
});

// ── PDP Events / To-Do ────────────────────────────────────────────────────
app.get('/api/pdp-events', (req, res) => res.json(readData('pdp_events')));
app.post('/api/pdp-events', express.json(), (req, res) => {
  const list = readData('pdp_events');
  const item = { id: 'evt-' + Date.now(), done: false, dateCreated: today(), ...req.body };
  list.push(item);
  writeData('pdp_events', list);
  res.status(201).json(item);
});
app.put('/api/pdp-events/:id', express.json(), (req, res) => {
  const list = readData('pdp_events');
  const idx  = list.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('pdp_events', list);
  res.json(list[idx]);
});
app.delete('/api/pdp-events/:id', (req, res) => {
  writeData('pdp_events', readData('pdp_events').filter(e => e.id !== req.params.id));
  res.json({ ok: true });
});

// ── PDP Monitor (prospecting) ─────────────────────────────────────────────
app.get('/api/pdp-monitor', (req, res) => res.json(readData('pdp_monitor')));
app.post('/api/pdp-monitor', express.json(), (req, res) => {
  const list = readData('pdp_monitor');
  const item = { id: 'mon-' + Date.now(), dateAdded: today(), status: 'watching', ...req.body };
  list.push(item);
  writeData('pdp_monitor', list);
  res.status(201).json(item);
});
app.put('/api/pdp-monitor/:id', express.json(), (req, res) => {
  const list = readData('pdp_monitor');
  const idx  = list.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('pdp_monitor', list);
  res.json(list[idx]);
});
app.delete('/api/pdp-monitor/:id', (req, res) => {
  writeData('pdp_monitor', readData('pdp_monitor').filter(e => e.id !== req.params.id));
  res.json({ ok: true });
});

// ── PDP Requests (club requests) ─────────────────────────────────────────
app.get('/api/pdp-requests', (req, res) => res.json(readData('pdp_requests')));
app.post('/api/pdp-requests', express.json(), (req, res) => {
  const list = readData('pdp_requests');
  const item = { id: 'req-' + Date.now(), dateReceived: today(), status: 'open', ...req.body };
  list.push(item);
  writeData('pdp_requests', list);
  res.status(201).json(item);
});
app.put('/api/pdp-requests/:id', express.json(), (req, res) => {
  const list = readData('pdp_requests');
  const idx  = list.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('pdp_requests', list);
  res.json(list[idx]);
});
app.delete('/api/pdp-requests/:id', (req, res) => {
  writeData('pdp_requests', readData('pdp_requests').filter(e => e.id !== req.params.id));
  res.json({ ok: true });
});

// ── Outreach campaigns ────────────────────────────────────────────────────────
app.get('/api/outreaches', (req, res) => res.json(readData('outreaches')));
app.post('/api/outreaches', express.json(), (req, res) => {
  const list = readData('outreaches');
  const item = { id: 'outreach-' + Date.now(), createdAt: today(), contacts: [], ...req.body };
  list.push(item);
  writeData('outreaches', list);
  res.json(item);
});
app.put('/api/outreaches/:id', express.json(), (req, res) => {
  const list = readData('outreaches');
  const idx  = list.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('outreaches', list);
  res.json(list[idx]);
});
app.delete('/api/outreaches/:id', (req, res) => {
  writeData('outreaches', readData('outreaches').filter(e => e.id !== req.params.id));
  res.json({ ok: true });
});
// Mark a single contact done within an outreach (and optionally create a conversation)
app.put('/api/outreaches/:id/contact/:cid', express.json(), (req, res) => {
  const list = readData('outreaches');
  const idx  = list.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const cidx = list[idx].contacts.findIndex(c => c.id === req.params.cid);
  if (cidx === -1) return res.status(404).json({ error: 'Contact not found' });
  list[idx].contacts[cidx] = { ...list[idx].contacts[cidx], ...req.body };
  writeData('outreaches', list);
  // Auto-create conversation if done and autoSync requested
  if (req.body.done && req.body.autoSync !== false) {
    const contact = list[idx].contacts[cidx];
    const convs = readData('conversations');
    convs.push({
      id:       'conv-' + Date.now(),
      date:     contact.doneDate || today(),
      entity:   contact.name,
      contact:  contact.name,
      notes:    contact.notes || '',
      source:   'outreach',
      outreachId: req.params.id,
    });
    writeData('conversations', convs);
  }
  res.json(list[idx]);
});

app.post('/api/ligue-clubs/:id/badge', badgeUpload.single('badge'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Invalid or missing image' });
  res.json({ ok: true, url: '/api/badges/' + req.params.id });
});

// Generic badge upload — used by Requests (pedidos) and any entity with a free-text name
app.post('/api/badges/:id', badgeUpload.single('badge'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Invalid or missing image' });
  res.json({ ok: true, url: '/api/badges/' + req.params.id });
});

app.get('/api/badges/:id', (req, res) => {
  const badgePath = path.join(BADGES_DIR, req.params.id + '.png');
  if (!fs.existsSync(badgePath)) return res.status(404).send('Not found');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(badgePath);
});

// ── Brazil clubs ───────────────────────────────────────────────────────────────
app.get('/api/brazil-clubs', (req, res) => res.json(readData('brazil_clubs')));

app.post('/api/brazil-clubs', express.json(), (req, res) => {
  const list = readData('brazil_clubs');
  const club = { id: 'bz-club-' + Date.now(), staff: [], players: [], notes: '', ...req.body };
  list.push(club);
  writeData('brazil_clubs', list);
  res.status(201).json(club);
});

app.put('/api/brazil-clubs/:id', express.json(), (req, res) => {
  const list = readData('brazil_clubs');
  const idx  = list.findIndex(c => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body };
  writeData('brazil_clubs', list);
  res.json(list[idx]);
});

app.delete('/api/brazil-clubs/:id', (req, res) => {
  writeData('brazil_clubs', readData('brazil_clubs').filter(c => c.id !== req.params.id));
  res.json({ ok: true });
});

app.post('/api/brazil-clubs/:id/badge', badgeUpload.single('badge'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Invalid or missing image' });
  res.json({ ok: true, url: '/api/badges/' + req.params.id });
});

// ── Conversations ─────────────────────────────────────────────────────────────
app.get('/api/conversations', (req, res) => res.json(readData('conversations')));

app.post('/api/conversations', express.json(), (req, res) => {
  const list = readData('conversations');
  const conv = {
    id: 'conv-' + Date.now(),
    entityType: req.body.entityType || 'club',
    entityId:   req.body.entityId   || '',
    entityName: req.body.entityName || '',
    contactName: req.body.contactName || '',
    contactId:  req.body.contactId  || '',
    date:       req.body.date       || new Date().toISOString().slice(0,10),
    notes:      req.body.notes      || '',
    createdAt:  Date.now(),
  };
  list.push(conv);
  writeData('conversations', list);
  res.status(201).json(conv);
});

app.delete('/api/conversations/:id', (req, res) => {
  const list = readData('conversations').filter(c => c.id !== req.params.id);
  writeData('conversations', list);
  res.json({ ok: true });
});

// ── Birthday pins ─────────────────────────────────────────────────────────────
app.post('/api/birthday-pins/:id', (req, res) => {
  const pins = readData('birthday_pins');
  if (!pins.includes(req.params.id)) { pins.push(req.params.id); writeData('birthday_pins', pins); }
  res.json({ ok: true });
});

app.delete('/api/birthday-pins/:id', (req, res) => {
  writeData('birthday_pins', readData('birthday_pins').filter(id => id !== req.params.id));
  res.json({ ok: true });
});

// ── PDFs ─────────────────────────────────────────────────────────────────────
// Legacy single-profile PDF (kept for backward compat – old uploads still served)
app.post('/api/:section(players|assinados|parceiros)/:id/pdf', upload.single('pdf'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'PDF inválido ou ausente' });
  const list = readData(req.params.section);
  const idx  = list.findIndex(p => p.id === req.params.id);
  if (idx !== -1) { list[idx].pdfName = req.file.originalname; writeData(req.params.section, list); }
  res.json({ url: '/api/pdfs/' + req.params.id, name: req.file.originalname });
});
app.get('/api/pdfs/:id', (req, res) => {
  const pdfPath = path.join(PDF_DIR, req.params.id + '.pdf');
  if (!fs.existsSync(pdfPath)) return res.status(404).send('Not found');
  const all = [...readData('players'), ...readData('assinados'), ...readData('parceiros')];
  const player = all.find(p => p.id === req.params.id);
  res.download(pdfPath, player?.pdfName || req.params.id + '.pdf');
});

// Per-language profile PDFs: /api/:section/:id/profile/en|pt|fr
const profileLangUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, PDF_DIR),
    filename:    (req, file, cb) => cb(null, `${req.params.id}-profile-${req.params.lang}.pdf`),
  }),
  fileFilter: (req, file, cb) => cb(null, file.mimetype === 'application/pdf'),
});
app.post('/api/:section(players|assinados|parceiros)/:id/profile/:lang(en|pt|fr)', profileLangUpload.single('pdf'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Invalid PDF' });
  const { section, id, lang } = req.params;
  const list = readData(section);
  const idx  = list.findIndex(p => p.id === id);
  if (idx !== -1) {
    list[idx][`profileName_${lang}`] = req.file.originalname;
    writeData(section, list);
  }
  res.json({ url: `/api/profile-pdfs/${id}/${lang}`, name: req.file.originalname });
});
app.get('/api/profile-pdfs/:id/:lang(en|pt|fr)', (req, res) => {
  const { id, lang } = req.params;
  const pdfPath = path.join(PDF_DIR, `${id}-profile-${lang}.pdf`);
  if (!fs.existsSync(pdfPath)) return res.status(404).send('Not found');
  const all = [...readData('players'), ...readData('assinados'), ...readData('parceiros')];
  const player = all.find(p => p.id === id);
  res.download(pdfPath, player?.[`profileName_${lang}`] || `${id}-profile-${lang}.pdf`);
});

// Club Contract PDF
const clubContractUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, PDF_DIR),
    filename:    (req, file, cb) => cb(null, req.params.id + '-club-contract.pdf'),
  }),
  fileFilter: (req, file, cb) => cb(null, file.mimetype === 'application/pdf'),
});
app.post('/api/:section(players|assinados|parceiros)/:id/club-contract', clubContractUpload.single('pdf'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Invalid PDF' });
  const list = readData(req.params.section);
  const idx  = list.findIndex(p => p.id === req.params.id);
  if (idx !== -1) { list[idx].clubContractName = req.file.originalname; writeData(req.params.section, list); }
  res.json({ url: '/api/club-contracts/' + req.params.id, name: req.file.originalname });
});
app.get('/api/club-contracts/:id', (req, res) => {
  const p = path.join(PDF_DIR, req.params.id + '-club-contract.pdf');
  if (!fs.existsSync(p)) return res.status(404).send('Not found');
  const all = [...readData('players'), ...readData('assinados'), ...readData('parceiros')];
  const player = all.find(x => x.id === req.params.id);
  res.download(p, player?.clubContractName || req.params.id + '-club-contract.pdf');
});

// Agency Contract (Representation Agreement) PDF
const agencyContractUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, PDF_DIR),
    filename:    (req, file, cb) => cb(null, req.params.id + '-agency-contract.pdf'),
  }),
  fileFilter: (req, file, cb) => cb(null, file.mimetype === 'application/pdf'),
});
app.post('/api/:section(players|assinados|parceiros)/:id/agency-contract', agencyContractUpload.single('pdf'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Invalid PDF' });
  const list = readData(req.params.section);
  const idx  = list.findIndex(p => p.id === req.params.id);
  if (idx !== -1) { list[idx].agencyContractName = req.file.originalname; writeData(req.params.section, list); }
  res.json({ url: '/api/agency-contracts/' + req.params.id, name: req.file.originalname });
});
app.get('/api/agency-contracts/:id', (req, res) => {
  const p = path.join(PDF_DIR, req.params.id + '-agency-contract.pdf');
  if (!fs.existsSync(p)) return res.status(404).send('Not found');
  const all = [...readData('players'), ...readData('assinados'), ...readData('parceiros')];
  const player = all.find(x => x.id === req.params.id);
  res.download(p, player?.agencyContractName || req.params.id + '-agency-contract.pdf');
});

// ── Admin import ─────────────────────────────────────────────────────────────
// POST /api/admin/import
// Headers: x-admin-password: <ADMIN_PASSWORD>
// Body: { "section": "players"|"assinados", "items": [ { player fields } ] }
app.post('/api/admin/import', (req, res) => {
  if (!ADMIN_PW) return res.status(503).json({ error: 'ADMIN_PASSWORD env var not set' });
  if (req.headers['x-admin-password'] !== ADMIN_PW) {
    return res.status(401).json({ error: 'Invalid password' });
  }

  const { section = 'players', items } = req.body;
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: '"items" must be a non-empty array' });
  }
  if (!['players', 'assinados'].includes(section)) {
    return res.status(400).json({ error: '"section" must be "players" or "assinados"' });
  }

  const list     = readData(section);
  const destinos = section === 'players' ? readData('destinos') : null;
  const added    = [];
  const skipped  = [];

  for (const item of items) {
    if (!item.name) { skipped.push('(no name)'); continue; }
    if (list.find(p => p.name === item.name)) { skipped.push(item.name + ' (duplicate)'); continue; }

    const player = {
      id: (section === 'assinados' ? 'a-' : 'p-') + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      dateAdded: today(),
      status: section === 'assinados' ? 'Assinado' : 'Disponível',
      ...item,
    };
    list.push(player);
    if (destinos) destinos.push(blankDestino(player));
    added.push(player.name);
  }

  writeData(section, list);
  if (destinos) writeData('destinos', destinos);

  res.json({ added, skipped, total: added.length });
});

// ── Agency scraper (streams Python output back to browser) ────────────────────
app.post('/api/scrape/agencies', (req, res) => {
  const scraperPath = path.join(__dirname, 'scraper.py');
  if (!fs.existsSync(scraperPath)) {
    return res.status(404).json({ error: 'scraper.py não encontrado' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Transfer-Encoding': 'chunked',
    'X-Accel-Buffering': 'no',
  });

  const python = process.env.PYTHON_BIN || 'python3';
  const proc   = spawn(python, [scraperPath, '--data-dir', DATA_DIR], {
    env: { ...process.env, DATA_DIR },
  });

  proc.stdout.on('data', d => res.write(d.toString()));
  proc.stderr.on('data', d => res.write('[ERR] ' + d.toString()));
  proc.on('error', err => { res.write(`\nErro ao iniciar scraper: ${err.message}`); res.end(); });
  proc.on('close', code => { res.write(`\n--- Fim (código ${code}) ---`); res.end(); });
});

// ── Transfermarkt profile scraper ─────────────────────────────────────────────
app.post('/api/fetch-tm-profile', express.json(), async (req, res) => {
  const { url } = req.body || {};
  if (!url || !/transfermarkt\.(com|co\.uk|de|fr|es|pt|it|com\.br)/.test(url)) {
    return res.status(400).json({ error: 'Please provide a valid Transfermarkt URL.' });
  }
  try {
    const html = await fetchTmPagePython(url);
    if (_TM_BLOCK_SIGNALS.some(s => html.includes(s)))
      return res.status(503).json({ error: 'Transfermarkt is blocking the request. Try again in a few minutes.' });
    const profile = parseTmProfile(html);
    res.json(profile);
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch profile: ' + err.message });
  }
});

async function fetchTmPage(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  // TM's /plus/ paths are AJAX-only endpoints; they require the XHR header or return 405
  const isAjax = url.includes('/plus/');
  try {
    const r = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': isAjax ? '*/*' : 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
        'Referer': 'https://www.transfermarkt.com/',
        ...(isAjax ? { 'X-Requested-With': 'XMLHttpRequest' } : {
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'same-origin',
        }),
      },
      redirect: 'follow',
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally {
    clearTimeout(timeout);
  }
}

const _TM_BLOCK_SIGNALS = ['cf-browser-verification', 'Checking your browser', 'cf_clearance', 'Just a moment'];
const _sleep = ms => new Promise(r => setTimeout(r, ms));

// Browser-grade TM fetch via curl_cffi (Python) — avoids Cloudflare blocks.
// Retries once after 10 s if blocked; falls back to Node fetch if Python unavailable.
// ── Proxy-based fetch (Node/undici — no Python required) ─────────────────────
async function fetchTmWithProxy(url) {
  const proxyUrl = process.env.PROXY_URL;
  if (!proxyUrl) throw new Error('PROXY_URL not set');
  const dispatcher = new ProxyAgent(proxyUrl);
  const res = await undiciFetch(url, {
    dispatcher,
    headers: {
      'User-Agent':      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept':          'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      'Accept-Encoding': 'gzip, deflate, br',
      'Referer':         'https://www.transfermarkt.com/',
      'Cache-Control':   'no-cache',
      'DNT':             '1',
    }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchTmPagePython(url) {
  // If proxy is configured, use Node/undici (no Python dependency needed)
  if (process.env.PROXY_URL) {
    try {
      const html = await fetchTmWithProxy(url);
      if (!_TM_BLOCK_SIGNALS.some(s => html.includes(s))) return html;
      console.warn('[fetchTmWithProxy] Cloudflare block detected via proxy');
    } catch (e) {
      console.warn('[fetchTmWithProxy] Proxy fetch failed:', e.message);
    }
  }

  // Fall back to Python curl_cffi fetcher
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const html = await _fetchViaPython(url);
      // Got HTML — check if Cloudflare is intercepting it
      if (_TM_BLOCK_SIGNALS.some(s => html.includes(s))) {
        if (attempt < 2) {
          console.warn(`[fetchTmPagePython] Blocked by Cloudflare (attempt ${attempt}), retrying in 10 s…`);
          await _sleep(10000);
          continue;
        }
        return html;
      }
      return html;
    } catch (pyErr) {
      if (attempt < 2) {
        console.warn(`[fetchTmPagePython] Python error (attempt ${attempt}): ${pyErr.message}, retrying in 5 s…`);
        await _sleep(5000);
        continue;
      }
      console.warn('[fetchTmPagePython] Python fetch failed after retries, falling back to Node fetch:', pyErr.message);
      return fetchTmPage(url);
    }
  }
}

function _fetchViaPython(url, timeoutMs = 40000) {
  return new Promise((resolve, reject) => {
    const python = process.env.PYTHON_BIN || 'python3';
    const scraperPath = path.join(__dirname, 'scraper.py');
    const proc = spawn(python, [scraperPath, '--fetch-url', url]);
    const chunks = [];
    const errChunks = [];

    // Kill the subprocess if it doesn't finish in time
    const timer = setTimeout(() => {
      try { proc.kill(); } catch (_) {}
      reject(new Error(`Python fetcher timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);

    proc.stdout.on('data', d => chunks.push(d));
    proc.stderr.on('data', d => errChunks.push(d));
    proc.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) {
        const errMsg = Buffer.concat(errChunks).toString('utf8').trim();
        return reject(new Error(`Python fetcher exited ${code}: ${errMsg || '(no stderr)'}`));
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    proc.on('error', err => { clearTimeout(timer); reject(new Error('Could not start Python fetcher: ' + err.message)); });
  });
}

// ── Debug: test proxy + Python fetcher ───────────────────────────────────────
app.get('/api/debug/proxy', async (req, res) => {
  const proxyUrl = process.env.PROXY_URL || '';
  const masked   = proxyUrl ? proxyUrl.replace(/:([^:@]+)@/, ':***@') : '(not set)';
  const testUrl  = 'https://www.transfermarkt.com/guarani-fc-sp-/kader/verein/1755/saison_id/2025';
  let proxyResult, pythonResult;
  try {
    const html = await fetchTmWithProxy(testUrl);
    proxyResult = { ok: true, htmlLength: html.length, snippet: html.slice(0, 200) };
  } catch (e) {
    proxyResult = { ok: false, error: e.message };
  }
  try {
    const html = await _fetchViaPython(testUrl);
    pythonResult = { ok: true, htmlLength: html.length };
  } catch (e) {
    pythonResult = { ok: false, error: e.message };
  }
  res.json({ proxyConfigured: !!proxyUrl, proxyUrl: masked, proxyFetch: proxyResult, pythonFetch: pythonResult });
});

// ── Competition code → human-readable league name ─────────────────────────────
const TM_COMPETITION_NAMES = {
  // Brazil
  BRA1:'Série A', BRA2:'Série B', BRA3:'Série C', BRA4:'Série D',
  // France
  FR1:'Ligue 1', FR2:'Ligue 2', FR3:'National',
  // England
  GB1:'Premier League', GB2:'Championship', GB3:'League One', GB4:'League Two',
  // Spain
  ES1:'LaLiga', ES2:'LaLiga 2',
  // Germany
  L1:'Bundesliga', L2:'2. Bundesliga',
  // Italy
  IT1:'Serie A', IT2:'Serie B',
  // Netherlands
  NL1:'Eredivisie',
  // Portugal
  PO1:'Primeira Liga', PO2:'Liga 2',
  // Belgium
  BE1:'First Division A',
  // Greece
  GR1:'Super League',
  // Turkey
  TR1:'Süper Lig',
  // Russia
  RU1:'Russian Premier League',
  // Ukraine
  UKR1:'Ukrainian Premier League',
  // Cyprus
  CY1:'First Division',
  // United States
  MLS1:'MLS',
  // Mexico
  MEX1:'Liga MX',
  // Argentina
  AR1N:'Primera División',
  // Colombia
  COL1:'Primera A',
  // Chile
  CHI1:'Primera División',
  // Saudi Arabia
  SA1:'Saudi Pro League',
  // Japan
  JAP1:'J1 League',
  // China
  CSL:'Chinese Super League',
  // United Arab Emirates
  UAE1:'Arabian Gulf League',
  // Morocco
  MAR1:'Botola Pro',
  // Ivory Coast
  IC1:'MTN Football League',
  // Senegal
  SEN1:'Ligue 1 Sénégal',
};

// Extract a human-readable league name from a TM transfers page URL.
// URL format: /campeonato-brasileiro-serie-a/transfers/wettbewerb/BRA1/...
function tmLeagueNameFromUrl(url) {
  const codeM = url.match(/\/wettbewerb\/([A-Z0-9_]+)\//i);
  const code  = codeM ? codeM[1].toUpperCase() : null;
  if (code && TM_COMPETITION_NAMES[code]) return TM_COMPETITION_NAMES[code];
  // Fallback: convert URL slug to title-case
  const slugM = url.match(/transfermarkt\.[^/]+\/([^/]+)\/transfers\/wettbewerb/);
  if (slugM) {
    return slugM[1]
      .split('-')
      .map(w => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }
  return code || '';
}

function parseTmProfile(html) {
  const esc = s => (s||'').replace(/&amp;/g,'&').replace(/&#039;/g,"'").replace(/&quot;/g,'"').replace(/&nbsp;/g,' ').trim();

  const get = (patterns) => {
    for (const rx of patterns) {
      const m = html.match(rx);
      if (m) return esc(m[1]);
    }
    return null;
  };

  // ── og:title: "Joao Cruz - Central Midfield - Athletico-PR | Transfermarkt"
  const rawOgTitle = get([/<meta property="og:title"\s+content="([^"]+)"/]);
  // TM's newer titles look like "Name - Player profile 25/26 | Transfermarkt" — drop those generic parts
  // so they are never mistaken for a position or a club.
  const ogParts    = rawOgTitle ? rawOgTitle.split(/\s*[-–|]\s*/).filter(x => x && !/^(player profile|spielerprofil|perfil|profil|transfermarkt)/i.test(x)) : [];

  // Name
  const name = ogParts[0]?.trim() || get([
    /<h1[^>]*class="[^"]*data-header__headline[^"]*"[^>]*>([\s\S]*?)<\/h1>/,
    /<title>([^<|]+)/,
  ]);

  // Position — og:title segment [1] is most reliable
  const position = ogParts[1]?.trim() || get([
    /class="[^"]*detail-position[^"]*"[^>]*>\s*([^<\n]+)/,
    /\bPosition:\s*<\/[^>]+>\s*<[^>]+>\s*([^<\n,]+)/i,
  ]);

  // Current club — og:title segment [2], then data-header
  const club = (ogParts[2] ? ogParts[2].split('|')[0].trim() : null) || get([
    /<span[^>]*class="[^"]*data-header__club[^"]*"[^>]*>[\s\S]*?<a[^>]*>([^<]+)<\/a>/,
    /class="hauptpanel"[\s\S]{0,500}?class="hauptlink"[^>]*>([^<]+)<\/a>/,
  ]);

  // DOB
  const rawDob = get([
    /itemprop="birthDate"\s+content="([^"]+)"/,
    /<span itemprop="birthDate">([^<]+)<\/span>/,
    /"dateOfBirth":\s*"([^"]+)"/,
    /Date of birth[^:]*:?[\s\S]{0,100}?<span[^>]*>([A-Za-z]+ \d{1,2}, \d{4}|\d{2}\/\d{2}\/\d{4})<\/span>/i,
    /class="[^"]*data-header__label[^"]*"[^>]*>[^<]*Date of birth[\s\S]{0,200}?<span[^>]*>([^<]+)<\/span>/i,
  ]);
  // Strip trailing age annotation e.g. "15/03/1997 (27)" → "15/03/1997"
  let dob = rawDob ? rawDob.replace(/\s*\(\d+\)\s*$/, '').trim() : null;
  // Normalize: "May 12, 2006" → "DD/MM/YYYY"; "12/05/2006" stays as-is
  if (dob) {
    const months = {Jan:1,Feb:2,Mar:3,Apr:4,May:5,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12};
    const mLong = dob.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
    if (mLong) {
      const mo = months[mLong[1].slice(0,3)];
      if (mo) dob = `${String(mLong[2]).padStart(2,'0')}/${String(mo).padStart(2,'0')}/${mLong[3]}`;
    }
  }

  // Height
  const height = get([
    /<span itemprop="height">([^<]+)<\/span>/,
    /itemprop="height"\s+content="([^"]+)"/,
    /Height[\s\S]{0,150}?<span[^>]*>([\d,\.]+ m)<\/span>/i,
    /"height":\s*"([^"]+)"/,
  ]);

  // Nationality
  const nationality = get([
    /<span itemprop="nationality">([^<]+)<\/span>/,
    /itemprop="nationality"\s+content="([^"]+)"/,
    /"nationality":\s*"([^"]+)"/,
    /Citizenship[\s\S]{0,300}?title="([^"]+)"/i,
    /class="flaggenrahmen"[^>]+title="([^"]+)"/,
  ]);

  // Market value
  const marketValue = get([
    /class="[^"]*tm-player-market-value-development__current[^"]*"[^>]*>([\s€£$£km\.0-9,]+)/i,
    /class="[^"]*data-header__market-value[^"]*"[\s\S]{0,300}?>([\s€£$£km\.0-9,]+)</i,
    /itemprop="price"\s+content="([^"]+)"/,
    /"marketValue":\s*"([^"]+)"/,
    /Market value:[\s\S]{0,200}?<[^>]+>([\s€£$£\d,\.km]+)<\//i,
  ])?.trim().replace(/\s+/g, '') || null;

  // Contract end
  const contract = get([
    /(?:Contract expires?|Contrato até|Vertrag bis):?[\s\S]{0,300}?<span[^>]*>\s*([A-Za-z]{3,9} \d{1,2}, \d{4}|\d{2}[\/.]\d{2}[\/.]\d{4})\s*<\/span>/i,
    /Contract expires?:[\s\S]{0,300}?<span[^>]*>([A-Za-z]+ \d{4}|\d{2}\/\d{2}\/\d{4})<\/span>/i,
    /"contractExpiry":\s*"([^"]+)"/,
    /Contract until.*?([A-Za-z]+ \d{4})/i,
  ]);

  // Agent
  const agent = get([
    /Player(?:'s)? agent:?[\s\S]{0,400}?<a[^>]*>([^<]+)<\/a>/i,
    /"agent":\s*"([^"]+)"/,
  ]);

  // Full name (legal / name in home country) — shown in the player info table
  // TM HTML: <span class="info-table__content--regular">Full name:</span>
  //          <span class="info-table__content--bold">Luis Eduardo Marques dos Santos</span>
  const fullName = get([
    // Primary: exact info-table pattern (en: "Full name:", "Name in home country:", pt: "Nome completo:", de: "Vollständiger Name:")
    /info-table__content--regular">\s*(?:Full name|Name in home country|Nome completo|Vollst[^<]{0,30}Name):?\s*<\/span>[\s\S]*?<span[^>]*info-table__content--bold[^>]*>\s*([^<]{3,100})\s*<\/span>/i,
    // Fallback: looser label → next bold span
    /(?:Full name|Name in home country|Nome completo)[\s\S]{0,200}?info-table__content--bold[^>]*>\s*([^<]{3,100})\s*<\/span>/i,
    // JSON embed fallback
    /"fullName"\s*:\s*"([^"]+)"/,
  ]);

  // League — data-header league link: <a class="data-header__league-link" ...><img ...> Série A </a>
  const league = get([
    /data-header__league-link[^>]*>(?:\s*<img[^>]*>)?\s*([^<]+?)\s*<\/a>/,
    /class="[^"]*data-header__league[^"]*"[\s\S]{0,400}?<a[^>]*>(?:\s*<img[^>]*>)?\s*([^<]+?)\s*<\/a>/,
  ]);

  // Preferred foot — info table "Foot:" → right / left / both
  const rawFoot = get([
    /(?:Foot|Pé|Fuß|Pied):?\s*<\/span>\s*<span[^>]*>\s*([^<]+?)\s*<\/span>/i,
  ]);
  const footMap = { right:'Right', left:'Left', both:'Both', direito:'Right', esquerdo:'Left', ambos:'Both', rechts:'Right', links:'Left', 'beidfüßig':'Both' };
  const foot = rawFoot ? (footMap[rawFoot.toLowerCase()] || rawFoot) : null;

  // Normalise contract to DD/MM/YYYY when TM shows "Jun 30, 2027" or "30.06.2027"
  let contractOut = contract;
  if (contractOut) {
    const months = {Jan:1,Feb:2,Mar:3,Apr:4,May:5,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12};
    const mLong = contractOut.match(/^([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})$/);
    if (mLong && months[mLong[1].slice(0,3)]) {
      contractOut = `${mLong[2].padStart(2,'0')}/${String(months[mLong[1].slice(0,3)]).padStart(2,'0')}/${mLong[3]}`;
    } else {
      contractOut = contractOut.replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, '$1/$2/$3');
    }
  }

  return { name, fullName, position, club, league, foot, dob, height, nationality, marketValue, contract: contractOut, agent };
}

// ── Transfer Center: TM Transfers page scraper ────────────────────────────────
app.post('/api/tm/transfers', express.json(), async (req, res) => {
  const { url } = req.body || {};
  if (!url || !/transfermarkt\.(com|co\.uk|de|fr|es|pt|it|com\.br)/.test(url)) {
    return res.status(400).json({ error: 'Please provide a valid Transfermarkt URL.' });
  }
  if (!url.includes('/transfers/')) {
    return res.status(400).json({ error: 'URL must be a Transfermarkt transfers page (/transfers/).' });
  }
  try {
    const html = await fetchTmPage(url);
    if (html.includes('cf-browser-verification') || html.includes('Checking your browser') || html.includes('cf_clearance') || html.includes('Just a moment')) {
      return res.status(503).json({ error: 'Transfermarkt is blocking automated requests. Try again in a few minutes or try a different network.' });
    }
    const result = parseTmTransfers(html);
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch transfers page: ' + err.message });
  }
});

// ── Agency Network: TM agency player scraper ─────────────────────────────────
// Accepts any TM agency URL (e.g. /fair-sport-mng/beraterfirma/berater/10000)
// Paginates through all pages and returns the full player list.
app.post('/api/tm/agency-players', express.json(), async (req, res) => {
  const { url } = req.body || {};
  if (!url || !/transfermarkt\.(com|co\.uk|de|fr|es|pt|it|com\.br)/.test(url)) {
    return res.status(400).json({ error: 'Please provide a valid Transfermarkt URL.' });
  }
  // Strip any trailing /page/N so we always start from page 1
  const baseUrl = url.replace(/\/page\/\d+\/?$/, '').replace(/\/$/, '');
  const allPlayers = [];
  try {
    const html1 = await fetchTmPage(baseUrl);
    if (html1.includes('cf-browser-verification') || html1.includes('Checking your browser') || html1.includes('Just a moment')) {
      return res.status(503).json({ error: 'Transfermarkt is blocking the request. Try again in a few minutes.' });
    }
    allPlayers.push(...parseTmAgencyPlayers(html1));
    const maxPage = detectTmMaxPage(html1);
    for (let p = 2; p <= maxPage; p++) {
      await new Promise(r => setTimeout(r, 1500 + Math.random() * 1000));
      const html = await fetchTmPage(`${baseUrl}/page/${p}`);
      allPlayers.push(...parseTmAgencyPlayers(html));
    }
    res.json({ players: allPlayers, total: allPlayers.length });
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch agency players: ' + err.message });
  }
});

function detectTmMaxPage(html) {
  // TM pagination links: href="...something/page/N"
  let max = 1;
  const re = /href="[^"]+\/page\/(\d+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const n = parseInt(m[1], 10);
    if (n > max) max = n;
  }
  return max;
}

function parseTmAgencyPlayers(html) {
  // Reuse the two-pass link scanner; agency pages use the same /profil/spieler/ links
  return scanPlayersFromLinks(html).map(({ name, ctx, preCtx }) => ({
    name,
    age:         tmExtractAge(ctx),
    marketValue: tmExtractMarketValue(ctx),
    contract:    tmExtractContract(ctx),
  }));
}

// ── Club Map: TM Staff page scraper ───────────────────────────────────────────
// Accepts a TM mitarbeiter URL, returns staff filtered to relevant roles only.
const STAFF_ROLES = new Set([
  'Manager','Sporting Director','President','Chief Scout','Youth Chief Scout',
  'Chairman','Sports Coordinator','Technical Director','CEO',
  'Director of Football','Director of Professional Football','General Manager',
]);

app.post('/api/tm/staff', express.json(), async (req, res) => {
  const { url } = req.body || {};
  if (!url || !/transfermarkt\.(com|co\.uk|de|fr|es|pt|it|com\.br)/.test(url)) {
    return res.status(400).json({ error: 'Please provide a valid Transfermarkt URL.' });
  }
  try {
    const html = await fetchTmPage(url);
    if (html.includes('cf-browser-verification') || html.includes('Just a moment')) {
      return res.status(503).json({ error: 'Transfermarkt is blocking the request. Try again in a few minutes.' });
    }
    const staff = parseTmStaff(html);
    res.json({ staff });
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch staff page: ' + err.message });
  }
});

function parseTmStaff(html) {
  const esc = s => (s||'').replace(/&amp;/g,'&').replace(/&#039;/g,"'").replace(/&quot;/g,'"').replace(/&nbsp;/g,' ').trim();
  const strip = s => s.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
  const staff = [];
  const seen  = new Set();

  // Isolate the items table body
  const tStart = html.indexOf('<table class="items"');
  if (tStart === -1) return staff;
  const tbStart = html.indexOf('<tbody', tStart);
  const tbEnd   = html.indexOf('</tbody>', tbStart !== -1 ? tbStart : tStart);
  const tbody   = html.slice(tbStart !== -1 ? tbStart : tStart, tbEnd !== -1 ? tbEnd + 8 : undefined);

  // Split on <tr — each chunk is one row
  const rowChunks = tbody.split(/<tr[\s>]/i).slice(1);

  for (const chunk of rowChunks) {
    const endIdx = chunk.indexOf('</tr>');
    const row    = endIdx !== -1 ? chunk.slice(0, endIdx) : chunk;

    // Plain text of the row for role matching
    const plain = strip(row);

    // Find a matching relevant role
    let matchedRole = null;
    for (const role of STAFF_ROLES) {
      if (plain.includes(role)) { matchedRole = role; break; }
    }
    if (!matchedRole) continue;

    // Find name from hauptlink anchor or trainer/person href
    const nameM = row.match(/<a[^>]*class="[^"]*hauptlink[^"]*"[^>]*>([^<]+)<\/a>/i)
      || row.match(/href="\/[^"]*\/(?:profil\/trainer|profil\/person|mitarbeiter)\/[^"]*"[^>]*>([^<]+)<\/a>/i)
      || row.match(/href="\/[^"]*\/\d+"[^>]*>([A-ZÁÉÍÓÚ][a-záéíóú]+(?:\s+[A-ZÁÉÍÓÚ][a-záéíóú]+)+)<\/a>/);
    if (!nameM) continue;

    const name = esc(nameM[1]);
    if (!name || name.length < 3 || seen.has(name)) continue;

    seen.add(name);
    staff.push({ name, role: matchedRole });
  }

  return staff;
}

// ── Transfer Center: TM Squad page scraper ────────────────────────────────────
app.post('/api/tm/squad', express.json(), async (req, res) => {
  const { url } = req.body || {};
  if (!url || !/transfermarkt\.(com|co\.uk|de|fr|es|pt|it|com\.br)/.test(url)) {
    return res.status(400).json({ error: 'Please provide a valid Transfermarkt URL.' });
  }
  if (!url.includes('/kader/') && !url.includes('/squad/')) {
    return res.status(400).json({ error: 'URL must be a Transfermarkt squad page (/kader/).' });
  }
  try {
    const html = await fetchTmPagePython(url);
    if (html.includes('cf-browser-verification') || html.includes('Checking your browser') || html.includes('cf_clearance') || html.includes('Just a moment')) {
      return res.status(503).json({ error: 'Transfermarkt is blocking automated requests. Try again in a few minutes or try a different network.' });
    }
    const players = parseTmSquad(html);
    res.json({ players, clubName: extractTmClubName(html) });
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch squad page: ' + err.message });
  }
});

// ── TM leistungsdaten (performance / appearances) scraper ────────────────────
app.post('/api/tm/perf', express.json(), async (req, res) => {
  const { url } = req.body || {};
  if (!url || !/transfermarkt\.(com|co\.uk|de|fr|es|pt|it|com\.br)/.test(url))
    return res.status(400).json({ error: 'Please provide a valid Transfermarkt URL.' });
  if (!url.includes('/leistungsdaten/'))
    return res.status(400).json({ error: 'URL must be a Transfermarkt leistungsdaten page.' });
  try {
    const html = await fetchTmPagePython(tmSimpleView(url));
    if (html.includes('cf-browser-verification') || html.includes('Checking your browser') || html.includes('Just a moment'))
      return res.status(503).json({ error: 'Transfermarkt is blocking the request. Try again in a few minutes.' });
    const players = parseTmPerf(html);
    res.json({ players, clubName: extractTmClubName(html) });
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch performance page: ' + err.message });
  }
});

// TM leistungsdaten pages have a simple (/plus/0) and a detailed (/plus/1) view with different
// columns. parseTmPerf reads the simple view, so always request that one.
function tmSimpleView(url) { return String(url || '').replace(/\/plus\/1(?=[\/?#]|$)/, '/plus/0'); }

function parseTmPerf(html) {
  // Page structure (leistungsdaten):
  //   # | Player (name+position, nested inline-table) | Age | Nat. | In Squad | Apps | Goals | Minutes
  //
  // Two bugs in the window-based approach:
  //   1. Fixed 2000-char window overflows into the next player's cells on long rows
  //      (dual nationality flags, extra markup) → wrong stats e.g. 42' instead of 2700'
  //   2. TM pages with per-competition sub-sections list the same player in multiple rows;
  //      seen-on-first-match dedup picks the wrong (smaller) competition row
  //
  // Fix: depth-tracking outer-<tr> extraction scopes every stat cell to exactly its own
  // row; for players who appear in multiple competition rows, keep the one with most apps.

  // ── depth-tracking outer-<tr> extractor ─────────────────────────────────────────
  function findOuterRows(text) {
    const rows = [];
    let i = 0;
    while (i < text.length) {
      const start = text.indexOf('<tr', i);
      if (start === -1) break;
      let depth = 1, j = start + 3;
      while (j < text.length && depth > 0) {
        const nextOpen  = text.indexOf('<tr',  j);
        const nextClose = text.indexOf('</tr>', j);
        if (nextClose === -1) { j = text.length; break; }
        if (nextOpen !== -1 && nextOpen < nextClose) { depth++; j = nextOpen + 3; }
        else { depth--; j = nextClose + 5; }
      }
      rows.push(text.slice(start, j));
      i = j;
    }
    return rows;
  }

  // byId accumulates all occurrences; at the end we pick the entry with most apps.
  const byId  = new Map(); // tmId → { name, position, age, apps, goals, mins }
  const hlRe  = /class="[^"]*hauptlink[^"]*"[^>]*>[\s\S]*?<a\b([^>]*)>([^<]+)<\/a>/;
  const apostropheRe = /\d\s*[''′'ʼ]/;

  for (const row of findOuterRows(html)) {
    // Must contain a hauptlink player anchor
    const hlMatch = row.match(hlRe);
    if (!hlMatch) continue;

    const attrs = hlMatch[1];
    const name  = cleanTm(hlMatch[2]).trim();
    if (!name || name.length < 2) continue;

    // Extract TM player id and full href from href attribute
    const hrefM = attrs.match(/href="([^"]*\/spieler\/(\d+)[^"]*)"/);
    if (!hrefM) continue;
    const tmId  = hrefM[2];
    const tmUrl = 'https://www.transfermarkt.com' + hrefM[1].split('?')[0];

    // Position: second inner <tr> of the inline-table (right after the name row)
    let position = '';
    const posM = row.match(/<\/tr>\s*<tr[^>]*>\s*<td[^>]*>([\s\S]*?)<\/td>/);
    if (posM) {
      const raw = posM[1].replace(/<[^>]+>/g, '').trim();
      if (raw.length >= 2 && raw.length <= 40) position = raw;
    }

    // Stats live AFTER the inline-table closes — bounded by the outer row (no window limit)
    const tblClose = row.indexOf('</table>');
    if (tblClose === -1) continue;
    const statsArea = row.slice(tblClose); // rest of outer <tr> only

    const statCells = [];
    const cellRe = /<td[^>]*>([\s\S]*?)<\/td>/g;
    let cm;
    while ((cm = cellRe.exec(statsArea)) !== null) {
      statCells.push(cleanTm(cm[1]).replace(/\s+/g, ' ').trim());
    }
    // statCells order: [age, nat(img→empty), inSquad, apps, goals, mins]

    // Age: first purely numeric cell
    let ageIdx = -1;
    for (let j = 0; j < statCells.length; j++) {
      if (/^\d+$/.test(statCells[j])) { ageIdx = j; break; }
    }
    const age = ageIdx >= 0 ? statCells[ageIdx] : '—';

    // "Not used during this season" → zero-stat row, record and move on
    const notUsed = statCells.some(c => /not used during/i.test(c));
    if (notUsed) {
      if (!byId.has(tmId)) byId.set(tmId, { tmId, name, position, age, apps: '—', goals: '—', mins: '—', tmUrl });
      continue;
    }

    let mins = '—', goals = '—', apps = '—';

    // Minutes: rightmost cell with digit + apostrophe variant
    let minsIdx = -1;
    for (let j = statCells.length - 1; j >= 0; j--) {
      if (apostropheRe.test(statCells[j])) { minsIdx = j; break; }
    }
    // Fallback: rightmost digit-containing non-age cell
    if (minsIdx === -1) {
      for (let j = statCells.length - 1; j >= 0; j--) {
        if (j !== ageIdx && /\d/.test(statCells[j])) { minsIdx = j; break; }
      }
    }

    if (minsIdx >= 0) {
      const minsNum = statCells[minsIdx].replace(/\s*[''′'ʼ\s]+$/, '').trim();
      mins = minsNum + "'";

      // Goals: scan left from mins
      let gi = minsIdx - 1;
      while (gi >= 0 && (gi === ageIdx || !/^[\d\-–—]+$/.test(statCells[gi]))) gi--;
      if (gi >= 0 && gi !== ageIdx) {
        goals = /^\d+$/.test(statCells[gi]) ? statCells[gi] : '0';

        // Apps: scan left from goals
        let ai = gi - 1;
        while (ai >= 0 && (ai === ageIdx || !/^\d+$/.test(statCells[ai]))) ai--;
        if (ai >= 0 && ai !== ageIdx && parseInt(statCells[ai]) <= 100) apps = statCells[ai];
      }
    }

    // For players who appear in multiple competition rows, keep the row with the most apps
    const existing = byId.get(tmId);
    const newApps  = parseInt(apps) || 0;
    const oldApps  = existing ? (parseInt(existing.apps) || 0) : -1;
    if (!existing || newApps > oldApps) {
      byId.set(tmId, { tmId, name, position, age, apps, goals, mins, tmUrl });
    }
  }

  return [...byId.values()];
}

function cleanTm(s) {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

// Parse all clubs from a TM league startseite page (e.g. /startseite/wettbewerb/BRA1/plus/?saison_id=2025)
function parseTmLeagueClubs(html) {
  const clubs = [];
  const seen  = new Set();
  const esc   = s => (s||'').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#039;/g,"'").replace(/&nbsp;/g,' ').trim();
  const strip = s => s.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();

  const hrefRe = /href="(\/([a-z0-9][a-z0-9\-]+)\/startseite\/verein\/(\d+)[^"]*)"/gi;
  let m;
  while ((m = hrefRe.exec(html)) !== null) {
    const tmLinkName = m[2];
    const tmId       = m[3];
    if (tmLinkName.length < 3) continue;
    if (seen.has(tmId)) continue;
    seen.add(tmId);

    // Look at surrounding context for the club name
    const tagStart  = html.lastIndexOf('<a', m.index);
    const ctxBefore = tagStart !== -1 ? html.slice(tagStart, m.index + 10) : '';
    let name = '';

    // title= on the <a> tag
    const titleM = ctxBefore.match(/title="([^"]+)"/);
    if (titleM) { name = esc(titleM[1]); }

    // Inner text of the <a>
    if (!name) {
      const closeTag = html.indexOf('>', m.index);
      const closeA   = html.indexOf('</a>', m.index);
      if (closeTag !== -1 && closeA !== -1 && closeA - closeTag < 300) {
        const inner = strip(html.slice(closeTag + 1, closeA));
        if (inner.length >= 2 && inner.length <= 80) name = esc(inner);
      }
    }

    // Fallback: humanise the link name
    if (!name) name = tmLinkName.replace(/-/g, ' ');

    clubs.push({ tmId, tmLinkName, name });
  }
  return clubs;
}

function extractTmClubName(html) {
  const m = html.match(/<title>([^<|]+)/);
  if (!m) return '';
  return m[1].split(/[-–|]/)[0].trim();
}

// ── TM parsing helpers (forward-scan approach) ────────────────────────────────
// Instead of bounding by </tr> (which breaks on TM's nested tables), we find
// each player profile link and scan the next 2000 chars for field data.

function scanPlayersFromLinks(sectionHtml) {
  const players = [];
  const seen    = new Set();

  // Two-pass approach:
  // Pass 1 — find every occurrence of a player profile href (no inner-content size limit)
  const hrefRe = /href="([^"]*\/profil\/spieler\/(\d+)[^"]*)"/gi;
  let m;
  while ((m = hrefRe.exec(sectionHtml)) !== null) {
    const id   = m[2];
    const href = m[1]; // full href path e.g. /player-slug/profil/spieler/12345
    if (seen.has(id)) continue;

    // Find the end of this opening <a> tag (skip past all attributes to '>')
    const hrefEnd   = m.index + m[0].length;
    const openEnd   = sectionHtml.indexOf('>', hrefEnd);
    if (openEnd === -1) continue;

    // Find the matching </a>
    const closeA = sectionHtml.indexOf('</a>', openEnd);
    if (closeA === -1) continue;

    // Extract and clean the text content (strips <img>, <span>, etc.)
    const name = cleanTm(sectionHtml.slice(openEnd + 1, closeA));
    if (!name || name.length < 2) continue; // image-only or icon-only link — keep looking

    // Extract full legal name from title= attribute on the <a> tag
    const openTagHtml = sectionHtml.slice(sectionHtml.lastIndexOf('<a', m.index), openEnd + 1);
    const titleM  = openTagHtml.match(/\btitle="([^"]+)"/);
    const fullName = titleM ? cleanTm(titleM[1]) : '';

    seen.add(id);

    // Forward context (for age, club, fee, market value, DOB)
    const ctxStart   = closeA + 4;
    const nextPlayer = sectionHtml.indexOf('/profil/spieler/', ctxStart + 1);
    const ctxEnd     = nextPlayer !== -1 ? Math.min(ctxStart + 2000, nextPlayer) : ctxStart + 2000;

    // Backward context (for position — appears in posrela column BEFORE the player link)
    const aTagStart = sectionHtml.lastIndexOf('<a ', m.index);
    const preStart  = Math.max(0, (aTagStart !== -1 ? aTagStart : m.index) - 800);
    const preEnd    = aTagStart !== -1 ? aTagStart : m.index;

    players.push({
      name,
      fullName,
      href,
      tmId: id,
      ctx:    sectionHtml.slice(ctxStart, ctxEnd),
      preCtx: sectionHtml.slice(preStart, preEnd),
    });
  }
  return players;
}

function tmExtractPosition(preCtx, ctx) {
  ctx = ctx || '';
  const positions = [
    'Goalkeeper',
    'Centre-Back','Left-Back','Right-Back','Sweeper','Left-Wing-Back','Right-Wing-Back',
    'Defensive Midfield','Central Midfield','Attacking Midfield','Left Midfield','Right Midfield',
    'Centre-Forward','Left Winger','Right Winger','Second Striker',
  ];
  // Strategy 1 — title="Centre-Back" attribute in preCtx (standard kader view)
  let lastTitleFound = null, lastTitleIdx = -1;
  for (const pos of positions) {
    const idx = preCtx.lastIndexOf(`title="${pos}"`);
    if (idx > lastTitleIdx) { lastTitleIdx = idx; lastTitleFound = pos; }
  }
  if (lastTitleFound) return lastTitleFound;

  // Strategy 2 — /plus/1 detailed view: position appears in ctx (after player link)
  // Search the first 600 chars of ctx where position text or title attr appears
  const ctxSnippet = ctx.slice(0, 600);
  // title attr in ctx
  for (const pos of positions) {
    if (ctxSnippet.includes(`title="${pos}"`)) return pos;
  }
  // visible text in ctx
  for (const pos of positions) {
    if (ctxSnippet.includes(pos)) return pos;
  }

  // Strategy 3 — fallback: visible text in preCtx
  let lastTextFound = '—', lastTextIdx = -1;
  for (const pos of positions) {
    const idx = preCtx.lastIndexOf(pos);
    if (idx > lastTextIdx) { lastTextIdx = idx; lastTextFound = pos; }
  }
  return lastTextFound;
}

function tmExtractAge(ctx) {
  // Age in parentheses e.g. "Jan 1, 1990 (34)" used on squad pages
  const paren = ctx.match(/\((\d{2})\)/);
  if (paren) { const n = +paren[1]; if (n >= 15 && n <= 45) return paren[1]; }
  // Bare 2-digit number as the only text inside a <td> or <span>
  const bare = ctx.match(/<(?:td|span)[^>]*>\s*(\d{2})\s*<\/(?:td|span)>/i);
  if (bare) { const n = +bare[1]; if (n >= 15 && n <= 45) return bare[1]; }
  return '—';
}

function tmExtractClub(ctx) {
  // Club link with explicit title
  const byTitle = ctx.match(/href="[^"]*\/verein\/\d+[^"]*"[^>]+title="([^"]+)"/);
  if (byTitle) return byTitle[1].replace(/&amp;/g, '&');
  // Anchor wrapping an image with a title
  const imgAnchor = ctx.match(/<a[^>]+title="([^"]+)"[^>]*>\s*<img/);
  if (imgAnchor) return imgAnchor[1].replace(/&amp;/g, '&');
  return '—';
}

function tmExtractFee(ctx) {
  // Last "rechts hauptlink" cell in the context window
  const cells = [...ctx.matchAll(/class="[^"]*(?:rechts[^"]*hauptlink|hauptlink[^"]*rechts)[^"]*"[^>]*>([\s\S]*?)<\/td>/gi)];
  if (cells.length) {
    const text = cleanTm(cells[cells.length - 1][1]);
    if (text && text !== '-') return text;
  }
  // Known keyword patterns for free/loan transfers
  const kw = ctx.match(/>\s*(free transfer|loan|end of loan)\s*</i);
  if (kw) return kw[1];
  return '—';
}

function tmExtractMarketValue(ctx) {
  const mv = ctx.match(/(€\s*[\d,.]+\s*(?:Mrd\.?|[mMkK])?)/);
  return mv ? mv[1].replace(/\s+/g, '') : '—';
}

function tmExtractContract(ctx) {
  // TM squad page (kader/plus/1) pattern per player:
  //   [joined date] → [former club] → [contract date] → €MV   (2 dates → take last = contract)
  //   [joined date] → [former club] → [-]             → €MV   (1 date  → no contract info → blank)
  //
  // IMPORTANT: strip HTML tags first so we only match dates in visible text content,
  // not dates embedded in HTML attributes (e.g. data-original-title="Contract until: 31/12/2026")
  // which TM sometimes includes even when the cell visually shows "-".

  // Limit search to content before the market value cell
  const mvPos = ctx.search(/€\s*[\d,.]+\s*(?:Mrd\.?|[mMkK])?/);
  const area = mvPos > 0 ? ctx.slice(0, mvPos) : ctx;

  // Strip all HTML tags (including their attributes) — only search visible text
  const text = area.replace(/<[^>]+>/g, ' ');

  // Collect all DD/MM/YYYY and DD.MM.YYYY dates, skipping birth-year range (1960–2010)
  const dates = [];
  const re = /\b(\d{1,2})[\/.](\d{2})[\/.](\d{4})\b/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const yr = parseInt(m[3]);
    if (yr >= 1960 && yr <= 2010) continue; // DOB range — skip
    dates.push(`${String(m[1]).padStart(2,'0')}/${m[2]}/${m[3]}`);
  }

  // Only 1 date = join date only, TM shows "-" for contract → leave blank
  if (dates.length < 2) return '—';
  return dates[dates.length - 1];
}

function parseTmTransfers(html) {
  function parseSection(sectionHtml) {
    return scanPlayersFromLinks(sectionHtml).map(({ name, ctx }) => ({
      name,
      age:  tmExtractAge(ctx),
      club: tmExtractClub(ctx),
      fee:  tmExtractFee(ctx),
    }));
  }

  const arrivalsIdx   = html.search(/>\s*(?:Arrivals?|Zugänge?|Entradas?|Arrivées?|Arrivi)\s*<\//i);
  const departuresIdx = html.search(/>\s*(?:Departures?|Abgänge?|Saídas?|Salidas?|Départs?|Partenze)\s*<\//i);

  let arrivals = [], departures = [];
  if (arrivalsIdx !== -1) {
    const end = departuresIdx > arrivalsIdx ? departuresIdx : html.length;
    arrivals = parseSection(html.slice(arrivalsIdx, end));
  }
  if (departuresIdx !== -1) {
    departures = parseSection(html.slice(departuresIdx));
  }
  if (!arrivals.length && !departures.length) {
    arrivals = parseSection(html);
  }

  return { arrivals, departures, clubName: extractTmClubName(html) };
}

function tmExtractHeight(ctx) {
  // "1,83 m" or "1.83 m" — scan all matches and pick the first in valid range 1.20–2.30 m
  const mRe = /(\d)[,\.](\d{2})\s*m\b/g;
  let m;
  while ((m = mRe.exec(ctx)) !== null) {
    // Reject if preceded by "€" (market value, not height)
    const charBefore = m.index > 0 ? ctx[m.index - 1] : '';
    if (charBefore === '€') continue;
    const val = parseFloat(`${m[1]}.${m[2]}`);
    if (val >= 1.20 && val <= 2.30) return `${m[1]},${m[2]} m`;
  }
  // Fallback: "183 cm"
  const cmRe = /(\d{3})\s*cm\b/gi;
  while ((m = cmRe.exec(ctx)) !== null) {
    const cm = parseInt(m[1]);
    if (cm >= 120 && cm <= 230) return (cm / 100).toFixed(2).replace('.', ',') + ' m';
  }
  return '—';
}

// Fetch transfer date from tmapi.transfermarkt.technology JSON endpoint.
// Matches by sourceClubId + destClubId in data.history.terminated (and pending).
// Returns a date string in DD/MM/YYYY format, or '' if not found.
async function tmFetchTransferDate(tmId, sourceClubId, destClubId) {
  if (!tmId || !sourceClubId || !destClubId) return '';
  try {
    const url = `https://tmapi.transfermarkt.technology/transfer/history/player/${tmId}`;
    const raw = await new Promise((resolve, reject) => {
      const https = require('https');
      const req = https.get(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          'Accept': 'application/json',
          'Referer': 'https://www.transfermarkt.com/',
        }
      }, res => {
        const chunks = [];
        res.on('data', d => chunks.push(d));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
      req.on('error', reject);
      req.setTimeout(10000, () => { req.destroy(); reject(new Error('timeout')); });
    });

    const json = JSON.parse(raw);
    if (!json.success || !json.data?.history) return '';

    const allTransfers = [
      ...(json.data.history.terminated || []),
      ...(json.data.history.pending    || []),
    ];

    for (const t of allTransfers) {
      const fromId = String(t.transferSource?.clubId || '');
      const toId   = String(t.transferDestination?.clubId || '');
      if (fromId !== sourceClubId || toId !== destClubId) continue;
      // Date is ISO: "2025-07-14T00:00:00+02:00" → DD/MM/YYYY
      const iso = t.details?.date || '';
      const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (m) return `${m[3]}/${m[2]}/${m[1]}`; // DD/MM/YYYY
    }
    return '';
  } catch (e) {
    console.warn('[tmFetchTransferDate] Error:', e.message);
    return '';
  }
}

// Legacy HTML-based transfer date extractor (kept as fallback, but no longer used
// since TM profile pages use a web component that doesn't render server-side).
function tmExtractTransferDate(html, sourceClubId, destClubId, fee, mv) {
  if (!sourceClubId || !destClubId) return '';
  const historyStart = html.search(/transfer.?hist|transferhistorie|Transferhistorie/i);
  const section = historyStart >= 0 ? html.slice(historyStart) : html;
  const trRe = /<tr[\s\S]*?<\/tr>/gi;
  const candidates = [];
  let trM;
  while ((trM = trRe.exec(section)) !== null) {
    const row = trM[0];
    const clubIds = [];
    const cRe = /\/verein\/(\d+)\//g;
    let cM;
    while ((cM = cRe.exec(row)) !== null) clubIds.push(cM[1]);
    if (!clubIds.includes(sourceClubId) || !clubIds.includes(destClubId)) continue;
    const dateM = row.match(/\b(\d{1,2})\.\s*(\d{2})\.\s*(\d{4})\b/)
      || row.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i);
    if (!dateM) continue;
    candidates.push({ dateM });
  }
  if (candidates.length === 0) return '';
  if (candidates.length === 1) {
    const { dateM } = candidates[0];
    return _formatTmDate(dateM);
  }

  // Tiebreak: prefer row where fee text matches the known fee
  const feeNorm = (fee || '').replace(/\s/g,'').toLowerCase();
  if (feeNorm) {
    const byFee = candidates.filter(c =>
      (c.rowFee || '').replace(/\s/g,'').toLowerCase().includes(feeNorm) ||
      feeNorm.includes((c.rowFee || '').replace(/\s/g,'').toLowerCase())
    );
    if (byFee.length === 1) return _formatTmDate(byFee[0].dateM);
  }

  // If still ambiguous, return the most recent date (last candidate)
  return _formatTmDate(candidates[candidates.length - 1].dateM);
}

function _formatTmDate(dateM) {
  if (!dateM) return '';
  // Numeric: 30.06.2024
  if (/^\d/.test(dateM[0])) return `${dateM[1].padStart(2,'0')}/${dateM[2]}/${dateM[3]}`;
  // Month-name: Jun 30, 2024
  return `${dateM[1]} ${dateM[2]}, ${dateM[3]}`;
}

function tmExtractFoot(ctx) {
  // TM detailed view foot column: right / left / both / rechts / links / beide
  const m = ctx.match(/>\s*(right|left|both|rechts|links|beide)\s*</i);
  if (!m) return '—';
  const map = { rechts:'Right', links:'Left', beide:'Both' };
  const v = m[1].trim();
  return map[v.toLowerCase()] || (v[0].toUpperCase() + v.slice(1).toLowerCase());
}

// Extract date of birth from the forward context after a player link.
// TM squad pages (plus/1) show DOB as "Mar 15, 1997  (28)" or "15/03/1997".
function tmExtractDob(ctx) {
  // Strip HTML tags first — only match dates in visible text, not in data attributes
  const snippet = ctx.replace(/<[^>]+>/g, ' ').slice(0, 600);
  const months = {jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};
  // Pattern 1: "Mar 15, 1997  (28)" — English month abbreviation (strip age in parens)
  const m1 = snippet.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2}),?\s+(\d{4})/i);
  if (m1 && parseInt(m1[3]) >= 1960 && parseInt(m1[3]) <= 2012) {
    const mo = months[m1[1].toLowerCase().slice(0,3)];
    if (mo) return `${String(m1[2]).padStart(2,'0')}/${String(mo).padStart(2,'0')}/${m1[3]}`;
  }
  // Pattern 2: DD/MM/YYYY or DD.MM.YYYY (word boundary matches before trailing space/(age))
  const m2 = snippet.match(/\b(\d{1,2})[\/.](\d{2})[\/.](\d{4})\b/);
  if (m2 && parseInt(m2[3]) >= 1960 && parseInt(m2[3]) <= 2012) {
    return `${String(m2[1]).padStart(2,'0')}/${m2[2]}/${m2[3]}`;
  }
  return '';
}

function parseTmSquad(html) {
  return scanPlayersFromLinks(html).map(({ name, tmId, fullName, href, ctx, preCtx }) => ({
    name,
    tmId,
    fullName:    fullName || '',
    tmUrl:       href ? 'https://www.transfermarkt.com' + href.split('?')[0] : '',
    dob:         tmExtractDob(ctx),
    age:         tmExtractAge(ctx),
    position:    tmExtractPosition(preCtx || '', ctx),
    height:      tmExtractHeight(ctx),
    foot:        tmExtractFoot(ctx),
    marketValue: tmExtractMarketValue(ctx),
    contract:    tmExtractContract(ctx),
  }));
}

// ── Transfer Analysis ─────────────────────────────────────────────────────────

function isTmLeaguePage(url) {
  return /\/transfers\/wettbewerb\//.test(url);
}

// Parse all clubs' arrivals OR departures from a TM league-level transfers page.
// Each transfer gets a `homeClub` field = the league club (the club within the league
// that the player transferred to (arrivals) or from (departures)).
function parseTmLeagueTransfers(html, direction) {
  const esc   = s => (s||'').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#039;/g,"'").replace(/&nbsp;/g,' ').trim();
  const strip = s => s.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();

  // ── Precompute all <tbody> ranges (one pass, handles pages of any size) ────
  // The old 8,000-char lookback fails when player rows are large (~1,500 chars
  // each), because after 5+ rows the <tbody> open is >8,000 chars away.
  // Precomputing ranges is O(n) and handles that correctly.
  const tbodyRanges = [];
  {
    const tbRe = /<tbody[\s>]|<\/tbody>/gi;
    let depth = 0, tbStart = -1, tbm;
    while ((tbm = tbRe.exec(html)) !== null) {
      if (tbm[0].startsWith('<tbody')) {
        if (depth === 0) tbStart = tbm.index;
        depth++;
      } else {
        depth = Math.max(0, depth - 1);
        if (depth === 0 && tbStart !== -1) {
          tbodyRanges.push([tbStart, tbm.index + tbm[0].length]);
          tbStart = -1;
        }
      }
    }
  }
  // Binary-search helper: is position pos inside any <tbody>?
  function insideTbody(pos) {
    let lo = 0, hi = tbodyRanges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [s, e] = tbodyRanges[mid];
      if (pos < s) hi = mid - 1;
      else if (pos >= e) lo = mid + 1;
      else return true;
    }
    return false;
  }

  // ── Section detection ──────────────────────────────────────────────────────
  // Club SECTION HEADER links (/transfers/verein/CLUBID/) appear outside <tbody>.
  // Destination-club links in player rows are always inside <tbody> — skip them.
  const sectionStarts = [];
  const seenClubIds   = new Set();
  const LINK_RE = /href="([^"]*\/transfers\/verein\/(\d+)[^"]*)"/gi;
  let m;
  while ((m = LINK_RE.exec(html)) !== null) {
    const clubId = m[2];
    if (seenClubIds.has(clubId)) continue;
    if (insideTbody(m.index)) continue; // inside <tbody> → player row, skip

    seenClubIds.add(clubId);

    // Extract club name from the surrounding <a>…</a>
    const aStart = html.lastIndexOf('<a', m.index);
    const aEnd   = html.indexOf('</a>', m.index);
    let clubName = '?';
    if (aStart !== -1 && aEnd !== -1) {
      const aHtml = html.slice(aStart, aEnd + 4);
      const titleM = aHtml.match(/(?:title|alt)="([^"]+)"/);
      clubName = titleM ? esc(titleM[1]) : esc(strip(aHtml));
    }
    if (!clubName || clubName.length < 2) clubName = `Club ${clubId}`;

    // Derive the club's TM profile URL
    const clubUrlM = m[1].match(/\/([^/]+)\/transfers\/verein\/(\d+)/);
    const homeClubTmUrl = clubUrlM
      ? `https://www.transfermarkt.com/${clubUrlM[1]}/startseite/verein/${clubUrlM[2]}`
      : '';

    sectionStarts.push({ pos: m.index, clubName, homeClubTmUrl, clubId });
  }

  if (!sectionStarts.length) {
    return parseTmClubTransfers(html, direction);
  }

  const allTransfers = [];
  const globalSeen   = new Set();

  for (let i = 0; i < sectionStarts.length; i++) {
    const { pos, clubName, homeClubTmUrl, clubId } = sectionStarts[i];
    const nextPos   = i < sectionStarts.length - 1 ? sectionStarts[i + 1].pos : html.length;
    const clubBlock = html.slice(pos, nextPos);

    // ── Split arrivals / departures ───────────────────────────────────────────
    // TM league pages: arrivals first, then departures for each club.
    // Strategy 1: find a <td> whose stripped text is exactly "Out" or "Joined"
    //   (handles any HTML wrapping inside the td — <span>, <b>, etc.)
    // Strategy 2-3: summary text that ends the arrivals section
    // Strategy 4: second occurrence of this club's own link (departures header)
    let splitIdx = -1;
    for (const tdm of clubBlock.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)) {
      const cellText = strip(tdm[1]);
      if (cellText === 'Out' || cellText === 'Joined') {
        splitIdx = tdm.index;
        break;
      }
    }
    if (splitIdx === -1) splitIdx = clubBlock.search(/\bexpenditure\b/i);
    if (splitIdx === -1) splitIdx = clubBlock.search(/average.{0,30}age.{0,30}arrivals/i);
    if (splitIdx === -1) {
      const marker = `/transfers/verein/${clubId}`;
      const first  = clubBlock.indexOf(marker);
      const second = first !== -1 ? clubBlock.indexOf(marker, first + marker.length) : -1;
      if (second !== -1) splitIdx = second;
    }

    let subSection;
    if (direction === 'arrivals') {
      subSection = splitIdx !== -1 ? clubBlock.slice(0, splitIdx) : clubBlock;
    } else {
      subSection = splitIdx !== -1 ? clubBlock.slice(splitIdx) : clubBlock;
    }

    const rows = parseTmClubTransfers(subSection, direction);

    for (const t of rows) {
      if (globalSeen.has(t.tmId)) continue;
      globalSeen.add(t.tmId);
      t.homeClub      = clubName;
      t.homeClubTmUrl = homeClubTmUrl;
      allTransfers.push(t);
    }
  }

  return allTransfers;
}

// Parse arrivals OR departures from a TM club transfers page (row-level approach)
function parseTmClubTransfers(html, direction) {
  const esc = s => (s||'').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#039;/g,"'").replace(/&nbsp;/g,' ').trim();
  const strip = s => s.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
  const POSITIONS = [
    'Goalkeeper',
    'Centre-Back','Left-Back','Right-Back','Sweeper','Full-back','Defender',
    'Defensive Midfield','Central Midfield','Attacking Midfield','Left Midfield','Right Midfield','Midfielder',
    'Centre-Forward','Left Winger','Right Winger','Second Striker','Striker','Winger',
  ];

  // Isolate the right section of the page
  const arrIdx = html.search(/>\s*(?:Arrivals?|Zugänge?|Entradas?|Arrivées?|Arrivi)\s*</i);
  const depIdx = html.search(/>\s*(?:Departures?|Abgänge?|Saídas?|Salidas?|Départs?|Partenze)\s*</i);
  let section;
  if (direction === 'arrivals') {
    const end = (depIdx !== -1 && depIdx > arrIdx) ? depIdx : html.length;
    section = arrIdx !== -1 ? html.slice(arrIdx, end) : html;
  } else {
    section = depIdx !== -1 ? html.slice(depIdx) : html;
  }

  // Find outer <tr>…</tr> blocks, accounting for nested tables
  function findOuterRows(text) {
    const rows = [];
    let i = 0;
    while (i < text.length) {
      const start = text.indexOf('<tr', i);
      if (start === -1) break;
      let depth = 1, j = start + 3;
      while (j < text.length && depth > 0) {
        const nextOpen  = text.indexOf('<tr',  j);
        const nextClose = text.indexOf('</tr>', j);
        if (nextClose === -1) { j = text.length; break; }
        if (nextOpen !== -1 && nextOpen < nextClose) { depth++; j = nextOpen + 3; }
        else { depth--; j = nextClose + 5; }
      }
      rows.push(text.slice(start, j));
      i = j;
    }
    return rows;
  }

  const results = [], seen = new Set();

  for (const row of findOuterRows(section)) {
    // ── Player link ──────────────────────────────────────────────────────────
    let tmId = null, name = null, tmUrl = '';
    for (const pm of row.matchAll(/href="([^"]*\/profil\/spieler\/(\d+)[^"]*)"/g)) {
      const fullPath = pm[1], id = pm[2];
      const closeAngle = row.indexOf('>', pm.index);
      if (closeAngle === -1) continue;
      const closeA = row.indexOf('</a>', closeAngle);
      if (closeA === -1) continue;
      const inner = strip(row.slice(closeAngle + 1, closeA));
      if (inner.length >= 2) {
        tmId = id;
        name = esc(inner);
        tmUrl = 'https://www.transfermarkt.com' + fullPath.split('?')[0];
        break;
      }
    }
    if (!tmId || !name) continue;
    if (seen.has(tmId)) continue;
    seen.add(tmId);

    // ── Position ─────────────────────────────────────────────────────────────
    // Strategy 1 — club transfer page: position text appears inline right after
    // the player name </a> tag. Use a 400-char window (avoids nested </td> issue).
    let position = '—';
    let afterPositionIdx = 0; // used below to scope club/league search on league pages
    const playerLinkIdx = row.indexOf(`/profil/spieler/${tmId}`);
    if (playerLinkIdx !== -1) {
      const closeAIdx = row.indexOf('</a>', playerLinkIdx);
      if (closeAIdx !== -1) {
        const snippet = strip(row.slice(closeAIdx + 4, closeAIdx + 400));
        for (const p of POSITIONS) {
          if (snippet.includes(p)) { position = p; break; }
        }
      }
    }
    // Strategy 2 — league transfer page: position has its own dedicated <td>.
    // If Strategy 1 found nothing, scan each cell for an EXACT position match.
    // Record where that td ends so we search for club/league links only AFTER it.
    if (position === '—') {
      for (const tdm of row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)) {
        const cellText = strip(tdm[1]);
        for (const p of POSITIONS) {
          if (cellText === p) {
            position = p;
            // afterPositionIdx points to the character right after this td closes
            afterPositionIdx = (tdm.index || 0) + tdm[0].length;
            break;
          }
        }
        if (position !== '—') break;
      }
    }

    // ── Age ──────────────────────────────────────────────────────────────────
    // Strip each <td>…</td> to plain text; if it's a 2-digit number, that's the age
    let age = '—';
    for (const m of row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)) {
      const inner = strip(m[1]);
      if (/^\d{2}$/.test(inner)) {
        const n = +inner; if (n >= 15 && n <= 45) { age = String(n); break; }
      }
    }

    // ── Club (/verein/ link) & League (/wettbewerb/ link) ────────────────────
    // On LEAGUE pages position is in its own td (afterPositionIdx > 0).
    // Restrict the search to the portion of the row AFTER the position td so we
    // skip any club badge that may appear in the player-name cell before it.
    // On CLUB pages afterPositionIdx stays 0 so we search the whole row.
    let club = '—', clubTmUrl = '';
    let league = '—';
    const clubSearchArea = row.slice(afterPositionIdx);

    for (const cm of clubSearchArea.matchAll(/<a[^>]*href="([^"]*\/verein\/\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const href    = cm[1];
      // title="" on the <a> or alt="" / title="" on a nested <img>
      const titleM  = cm[0].match(/(?:title|alt)="([^"]+)"/);
      const candidate = titleM ? esc(titleM[1]) : esc(strip(cm[2]));
      if (candidate && candidate.length >= 2 && !candidate.startsWith('http')) {
        club      = candidate;
        clubTmUrl = 'https://www.transfermarkt.com' + href.split('?')[0];
        break;
      }
    }

    for (const lm of clubSearchArea.matchAll(/<a[^>]*href="[^"]*\/wettbewerb\/[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const titleM    = lm[0].match(/(?:title|alt)="([^"]+)"/);
      const candidate = titleM ? esc(titleM[1]) : esc(strip(lm[2]));
      if (candidate && candidate.length >= 2 && !/</.test(candidate)) {
        league = candidate; break;
      }
    }

    // ── Fee & Market Value ────────────────────────────────────────────────────
    // League pages have a Market Value column (also class "rechts") BEFORE the fee.
    // Scan rechts tds in reverse; collect the last two valid values:
    //   validRechts[0] = fee (rightmost), validRechts[1] = market value (before fee)
    let fee = '—';
    let marketValue = '—';
    const rechtsMatches = [...row.matchAll(/<td[^>]*class="[^"]*rechts[^"]*"[^>]*>([\s\S]*?)<\/td>/gi)];
    const validRechts = [];
    for (let ri = rechtsMatches.length - 1; ri >= 0; ri--) {
      const t = esc(strip(rechtsMatches[ri][1]));
      if (t && t !== '-' && t !== '–' && t !== '?' && t.length >= 1) {
        validRechts.push(t);
        if (validRechts.length >= 2) break;
      }
    }
    if (validRechts.length >= 1) fee = validRechts[0];
    if (validRechts.length >= 2) marketValue = validRechts[1];
    // Fallback: last <td> containing a currency symbol or known fee text
    if (fee === '—') {
      const allTds = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)];
      for (let i = allTds.length - 1; i >= 0; i--) {
        const t = esc(strip(allTds[i][1]));
        if (/[€£$][\d,.]+|free transfer|loan fee|end of loan|ablösefrei/i.test(t)) { fee = t; break; }
      }
    }

    results.push({ tmId, name, tmUrl, position, foot: '—', height: '—', age, club, clubTmUrl, league, fee, marketValue });
  }
  return results;
}

// Debug: inspect TM league page structure to diagnose section detection and split issues
app.post('/api/ta-debug-scrape', express.json(), async (req, res) => {
  const { url } = req.body || {};
  if (!url) return res.status(400).json({ error: 'url required' });
  try {
    const html = await fetchTmPage(url);
    if (!html) return res.status(503).json({ error: 'Blocked by TM' });
    const strip = s => s.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();

    // 1. Precompute <tbody> ranges (same logic as parseTmLeagueTransfers)
    const tbodyRanges = [];
    {
      const tbRe = /<tbody[\s>]|<\/tbody>/gi;
      let depth = 0, tbStart = -1, tbm;
      while ((tbm = tbRe.exec(html)) !== null) {
        if (tbm[0].startsWith('<tbody')) {
          if (depth === 0) tbStart = tbm.index;
          depth++;
        } else {
          depth = Math.max(0, depth - 1);
          if (depth === 0 && tbStart !== -1) {
            tbodyRanges.push([tbStart, tbm.index + tbm[0].length]);
            tbStart = -1;
          }
        }
      }
    }
    function insideTbody(pos) {
      let lo = 0, hi = tbodyRanges.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const [s, e] = tbodyRanges[mid];
        if (pos < s) hi = mid - 1;
        else if (pos >= e) lo = mid + 1;
        else return true;
      }
      return false;
    }

    // 2. Find section headers (same as parseTmLeagueTransfers)
    const sections = [];
    const seenIds = new Set();
    const LR = /href="([^"]*\/transfers\/verein\/(\d+)[^"]*)"/gi;
    let lm;
    while ((lm = LR.exec(html)) !== null) {
      const id = lm[2];
      if (seenIds.has(id)) continue;
      if (insideTbody(lm.index)) continue;
      seenIds.add(id);
      const aStart = html.lastIndexOf('<a', lm.index);
      const aEnd   = html.indexOf('</a>', lm.index);
      let name = '?';
      if (aStart !== -1 && aEnd !== -1) {
        const aHtml = html.slice(aStart, aEnd + 4);
        const titleM = aHtml.match(/(?:title|alt)="([^"]+)"/);
        name = titleM ? titleM[1] : strip(aHtml);
      }
      sections.push({ id, pos: lm.index, name: name.slice(0, 40) });
    }

    if (sections.length < 2) {
      return res.json({ htmlLen: html.length, tbodyCount: tbodyRanges.length,
        tbodyFirst5: tbodyRanges.slice(0, 5), sectionCount: sections.length, sections,
        error: 'Need at least 2 sections to build a club block' });
    }

    // 3. First club block
    const clubBlock = html.slice(sections[0].pos, sections[1].pos);

    // 4. Split marker detection using strip()-based cell comparison
    let splitIdx = -1, splitMarker = null;
    for (const tdm of clubBlock.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)) {
      const cellText = strip(tdm[1]);
      if (cellText === 'Out' || cellText === 'Joined') {
        splitIdx = tdm.index; splitMarker = cellText; break;
      }
    }
    if (splitIdx === -1) {
      const ei = clubBlock.search(/\bexpenditure\b/i);
      if (ei !== -1) { splitIdx = ei; splitMarker = 'expenditure'; }
    }
    if (splitIdx === -1) {
      const ai = clubBlock.search(/average.{0,30}age.{0,30}arrivals/i);
      if (ai !== -1) { splitIdx = ai; splitMarker = 'average age of arrivals'; }
    }

    // 5. Raw player rows from the club block (first 8, 600 chars each)
    function findOuterRows(text) {
      const rows = [];
      let i = 0;
      while (i < text.length) {
        const start = text.indexOf('<tr', i);
        if (start === -1) break;
        let depth = 1, j = start + 3;
        while (j < text.length && depth > 0) {
          const nextOpen  = text.indexOf('<tr',  j);
          const nextClose = text.indexOf('</tr>', j);
          if (nextClose === -1) { j = text.length; break; }
          if (nextOpen !== -1 && nextOpen < nextClose) { depth++; j = nextOpen + 3; }
          else { depth--; j = nextClose + 5; }
        }
        rows.push(text.slice(start, j));
        i = j;
      }
      return rows;
    }

    const playerRows = findOuterRows(clubBlock)
      .filter(r => r.includes('/profil/spieler/'))
      .slice(0, 8)
      .map((r, idx) => {
        const pm = r.match(/\/profil\/spieler\/(\d+)/);
        const nameM = r.match(/profil\/spieler\/\d+[^>]*>([\s\S]*?)<\/a>/);
        const clubs = [...r.matchAll(/\/verein\/(\d+)/g)].map(x => x[1]);
        return {
          rowIdx: idx,
          tmId: pm ? pm[1] : null,
          name: nameM ? strip(nameM[1]).slice(0, 30) : '?',
          len: r.length,
          clubIdsFound: clubs.slice(0, 5),
          rawStart: r.slice(0, 400),
        };
      });

    res.json({
      htmlLen: html.length,
      tbodyCount: tbodyRanges.length,
      tbodyFirst5: tbodyRanges.slice(0, 5),
      sectionCount: sections.length,
      sections: sections.slice(0, 5),
      clubBlockLen: clubBlock.length,
      splitIdx,
      splitMarker,
      splitContext: splitIdx !== -1 ? clubBlock.slice(Math.max(0, splitIdx - 80), splitIdx + 200) : null,
      playerRows,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Debug: raw tmapi transfer history (use to inspect JSON structure) ─────────
app.get('/api/debug/tm-transfer-history/:playerId', async (req, res) => {
  try {
    const https = require('https');
    const url = `https://tmapi.transfermarkt.technology/transfer/history/player/${req.params.playerId}`;
    const raw = await new Promise((resolve, reject) => {
      const r = https.get(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', 'Referer': 'https://www.transfermarkt.com/' }
      }, resp => {
        const chunks = [];
        resp.on('data', d => chunks.push(d));
        resp.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
      r.on('error', reject);
      r.setTimeout(10000, () => { r.destroy(); reject(new Error('timeout')); });
    });
    try { res.json(JSON.parse(raw)); } catch { res.type('text').send(raw); }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/transfer-analyses', (req, res) => {
  const analyses = readData('transfer-analyses');
  res.json(analyses.map(a => ({
    ...a,
    name: a.name || a.clubName || 'Untitled',   // backward compat
    seasonCount: (a.seasons||[]).length,
    seasons: (a.seasons||[]).map(s => ({
      id: s.id, label: s.label, clubName: s.clubName || '', url: s.url, scrapedAt: s.scrapedAt,
      transferCount: (s.transfers||[]).length,
    })),
  })));
});

app.get('/api/transfer-analyses/:id', (req, res) => {
  const a = readData('transfer-analyses').find(x => x.id === req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  res.json(a);
});

app.post('/api/transfer-analyses', express.json(), (req, res) => {
  const { name, clubName, direction } = req.body || {};
  const label = name || clubName;
  if (!label || !direction) return res.status(400).json({ error: 'name and direction required' });
  const analyses = readData('transfer-analyses');
  const rec = { id: 'ta-' + Date.now(), name: label, direction, createdAt: today(), seasons: [] };
  analyses.push(rec);
  writeData('transfer-analyses', analyses);
  res.json(rec);
});

app.delete('/api/transfer-analyses/:id', (req, res) => {
  let analyses = readData('transfer-analyses');
  const before = analyses.length;
  analyses = analyses.filter(a => a.id !== req.params.id);
  writeData('transfer-analyses', analyses);
  res.json({ deleted: before - analyses.length });
});

// ── Update analysis-level fields (e.g. competitions array) ───────────────────
app.put('/api/transfer-analyses/:id', express.json(), (req, res) => {
  const analyses = readData('transfer-analyses');
  const idx = analyses.findIndex(a => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const { competitions } = req.body || {};
  if (Array.isArray(competitions)) analyses[idx].competitions = competitions;
  writeData('transfer-analyses', analyses);
  res.json(analyses[idx]);
});

// Normalize a TM transfers URL.
// For club pages (/verein/): use the /plus/1?saison_id=... format so Market Value is included.
// For league pages (/wettbewerb/): keep as-is.
function normalizeTmTransfersUrl(url) {
  const isClubPage = /\/verein\/\d+/.test(url) && !/\/wettbewerb\//.test(url);
  if (!isClubPage) return url; // league pages unchanged

  // Extract saison_id from either query param or path segment
  const qYear = url.match(/[?&]saison_id=(\d+)/);
  const pYear = url.match(/\/saison_id\/(\d+)/);
  const year  = qYear ? qYear[1] : (pYear ? pYear[1] : '');

  // Build a clean base by stripping /plus/..., /saison_id/..., and query strings
  let base = url.split('?')[0]
    .replace(/\/plus\/[^/]*/g, '')
    .replace(/\/saison_id\/\d+/g, '');

  return year ? `${base}/plus/1?saison_id=${year}` : `${base}/plus/1`;
}

app.post('/api/transfer-analyses/:id/seasons', express.json(), async (req, res) => {
  const { label, url: rawUrl, teamName, teamCountry, teamColor } = req.body || {};
  if (!label || !rawUrl) return res.status(400).json({ error: 'label and url required' });
  if (!/transfermarkt\.(com|co\.uk|de|fr|es|pt|it|com\.br)/.test(rawUrl))
    return res.status(400).json({ error: 'Invalid Transfermarkt URL.' });
  if (!rawUrl.includes('/transfers/'))
    return res.status(400).json({ error: 'URL must be a club transfers page.' });
  const url = normalizeTmTransfersUrl(rawUrl);
  try {
    // Small delay to avoid triggering TM rate-limiting on back-to-back requests
    await _sleep(1500 + Math.random() * 1000);
    const html = await fetchTmPagePython(url);
    if (html.includes('cf-browser-verification') || html.includes('Checking your browser') || html.includes('Just a moment'))
      return res.status(503).json({ error: 'Transfermarkt is blocking the request. Try again in a few minutes.' });
    const analyses = readData('transfer-analyses');
    const idx = analyses.findIndex(a => a.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Analysis not found' });
    const leaguePage = isTmLeaguePage(url);
    const transfers  = leaguePage
      ? parseTmLeagueTransfers(html, analyses[idx].direction)
      : parseTmClubTransfers(html, analyses[idx].direction);
    const detected = extractTmClubName(html);   // works for both (grabs page <title>)
    // For individual team pages, stamp every transfer with the scraped club name and
    // profile URL so the "Club" column appears just like it does for league pages.
    if (!leaguePage && detected) {
      const clubUrlM = url.match(/\/([^/]+)\/transfers\/verein\/(\d+)/);
      const homeClubTmUrl = clubUrlM
        ? `https://www.transfermarkt.com/${clubUrlM[1]}/startseite/verein/${clubUrlM[2]}`
        : '';
      transfers.forEach(t => { t.homeClub = detected; t.homeClubTmUrl = homeClubTmUrl; });
    }
    // Store club name on the season (not on the analysis — analysis name is user-defined)
    // homeLeague: the league from the transfer page URL (e.g. BRA1 → "Série A").
    // For arrivals this is the destination league; for departures it is the source league.
    const homeLeague = leaguePage ? tmLeagueNameFromUrl(url) : '';
    const season = { id: 's-' + Date.now(), label, clubName: detected || '', teamName: teamName || '', teamCountry: teamCountry || '', teamColor: teamColor || '', url, homeLeague, isLeaguePage: leaguePage, scrapedAt: new Date().toISOString(), transfers };
    analyses[idx].seasons.push(season);
    writeData('transfer-analyses', analyses);

    // ── Auto-sync transfers → Player Database (not PDP Agency Players) ───────────
    try {
      const pdb   = readData('player_db');
      const byTmId = {};
      pdb.forEach(e => {
        const m = (e.tmLink || '').match(/\/spieler\/(\d+)/);
        if (m) byTmId[m[1]] = e;
      });
      let changed = false;
      for (const t of transfers) {
        if (!t.tmId) continue;
        if (byTmId[t.tmId]) {
          // Update missing foot/height on existing DB entry
          const e  = byTmId[t.tmId];
          const ei = pdb.findIndex(x => x.id === e.id);
          let dirty = false;
          if (!e.foot   && t.foot   && t.foot   !== '—') { pdb[ei].foot   = t.foot;   dirty = true; }
          if (!e.height && t.height && t.height !== '—') { pdb[ei].height = t.height; dirty = true; }
          if (dirty) changed = true;
        } else {
          // New player — add to Player Database only
          const entry = {
            id:        'pdb-ta-' + t.tmId,
            name:      t.name || '',
            position:  t.position !== '—' ? t.position : '',
            foot:      t.foot     !== '—' ? t.foot     : '',
            height:    t.height   !== '—' ? t.height   : '',
            dob:       null,
            club:      t.club     !== '—' ? t.club     : '',
            tmLink:    t.tmUrl    || '',
            notes:     '',
            source:    'transfer-analysis',
            dateAdded: today(),
          };
          pdb.push(entry);
          byTmId[t.tmId] = entry;
          changed = true;
        }
      }
      if (changed) writeData('player_db', pdb);
    } catch (syncErr) { console.warn('Player DB sync error:', syncErr.message); }

    res.json({ season: { id: season.id, label, scrapedAt: season.scrapedAt, transferCount: transfers.length } });
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch page: ' + err.message });
  }
});

// ── Update a single transfer's fields (for inline cell editing) ───────────────
app.put('/api/transfer-analyses/:id/seasons/:sid/transfers/:tmId', express.json(), (req, res) => {
  const { updates } = req.body || {};
  if (!updates || typeof updates !== 'object') return res.status(400).json({ error: 'updates object required' });
  const EDITABLE = ['name','fullName','position','foot','height','age','club','homeClub','league','fee','dealType','loanEndDate','transferDate','marketValue'];
  const analyses = readData('transfer-analyses');
  const aIdx = analyses.findIndex(a => a.id === req.params.id);
  if (aIdx === -1) return res.status(404).json({ error: 'Analysis not found' });
  const sIdx = analyses[aIdx].seasons.findIndex(s => s.id === req.params.sid);
  if (sIdx === -1) return res.status(404).json({ error: 'Season not found' });
  const tIdx = analyses[aIdx].seasons[sIdx].transfers.findIndex(t => t.tmId === req.params.tmId);
  if (tIdx === -1) return res.status(404).json({ error: 'Transfer not found' });
  const transfer = analyses[aIdx].seasons[sIdx].transfers[tIdx];
  for (const [k, v] of Object.entries(updates)) {
    if (EDITABLE.includes(k)) {
      transfer[k] = v;
    } else if (k === 'compStats' && v && typeof v === 'object') {
      if (!transfer.compStats) transfer.compStats = {};
      for (const [comp, stats] of Object.entries(v)) {
        if (!transfer.compStats[comp]) transfer.compStats[comp] = {};
        Object.assign(transfer.compStats[comp], stats);
      }
    } else if (k === 'ssRatings' && v && typeof v === 'object') {
      if (!transfer.ssRatings) transfer.ssRatings = {};
      Object.assign(transfer.ssRatings, v);
    }
  }
  writeData('transfer-analyses', analyses);

  // Sync editable fields back to main player record
  if (updates.foot !== undefined || updates.height !== undefined || updates.name !== undefined || updates.position !== undefined) {
    try {
      const players = readData('players');
      const pIdx = players.findIndex(p => {
        const m = (p.transfermarkt || '').match(/\/spieler\/(\d+)/);
        return m && m[1] === req.params.tmId;
      });
      if (pIdx !== -1) {
        if (updates.name      !== undefined) players[pIdx].name      = updates.name;
        if (updates.foot      !== undefined) players[pIdx].foot      = updates.foot;
        if (updates.height    !== undefined) players[pIdx].height    = updates.height;
        if (updates.position  !== undefined) players[pIdx].position  = updates.position;
        writeData('players', players);
      }
    } catch (e) { console.warn('Sync error:', e.message); }
  }
  res.json(transfer);
});

// ── Bulk-apply source league for all transfers in a season ───────────────────
// For arrivals: sets t.league on all transfers.
// For departures: sets s.homeLeague on the season (all rows read from it).
app.put('/api/transfer-analyses/:id/seasons/:sid/bulk-league', express.json(), (req, res) => {
  const { value } = req.body || {};
  if (value === undefined) return res.status(400).json({ error: 'value required' });
  const analyses = readData('transfer-analyses');
  const aIdx = analyses.findIndex(a => a.id === req.params.id);
  if (aIdx === -1) return res.status(404).json({ error: 'Analysis not found' });
  const sIdx = analyses[aIdx].seasons.findIndex(s => s.id === req.params.sid);
  if (sIdx === -1) return res.status(404).json({ error: 'Season not found' });
  const season = analyses[aIdx].seasons[sIdx];
  // Update season-level homeLeague (used for departures _sourceLeague)
  season.homeLeague = value;
  // Also set t.league on every transfer (covers arrivals _sourceLeague, and gives a fallback for departures)
  for (const t of season.transfers) { t.league = value; }
  writeData('transfer-analyses', analyses);
  res.json({ ok: true, count: season.transfers.length, homeLeague: value });
});

app.delete('/api/transfer-analyses/:id/seasons/:sid', (req, res) => {
  const analyses = readData('transfer-analyses');
  const idx = analyses.findIndex(a => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const before = analyses[idx].seasons.length;
  analyses[idx].seasons = analyses[idx].seasons.filter(s => s.id !== req.params.sid);
  writeData('transfer-analyses', analyses);
  res.json({ deleted: before - analyses[idx].seasons.length });
});

// ── Delete a single transfer entry ────────────────────────────────────────────
app.delete('/api/transfer-analyses/:id/seasons/:sid/transfers/:tmId', (req, res) => {
  const analyses = readData('transfer-analyses');
  const aIdx = analyses.findIndex(a => a.id === req.params.id);
  if (aIdx === -1) return res.status(404).json({ error: 'Not found' });
  const sIdx = analyses[aIdx].seasons.findIndex(s => s.id === req.params.sid);
  if (sIdx === -1) return res.status(404).json({ error: 'Season not found' });
  const before = analyses[aIdx].seasons[sIdx].transfers.length;
  analyses[aIdx].seasons[sIdx].transfers = analyses[aIdx].seasons[sIdx].transfers.filter(t => t.tmId !== req.params.tmId);
  writeData('transfer-analyses', analyses);
  res.json({ deleted: before - analyses[aIdx].seasons[sIdx].transfers.length });
});

// ── Fetch height + foot from individual TM profile pages ──────────────────────
app.post('/api/transfer-analyses/:id/seasons/:sid/fetch-details', async (req, res) => {
  const analyses = readData('transfer-analyses');
  const aIdx = analyses.findIndex(a => a.id === req.params.id);
  if (aIdx === -1) return res.status(404).json({ error: 'Analysis not found' });
  const sIdx = analyses[aIdx].seasons.findIndex(s => s.id === req.params.sid);
  if (sIdx === -1) return res.status(404).json({ error: 'Season not found' });

  const season = analyses[aIdx].seasons[sIdx];
  const players = readData('players');
  let updated = 0, skipped = 0, failed = 0;
  const results = []; // per-player outcome for the client

  for (const transfer of season.transfers) {
    if (!transfer.tmUrl) { skipped++; results.push({ tmId: transfer.tmId, status: 'no-url' }); continue; }
    // Skip only if foot, height, fullName AND transferDate are all already populated
    const alreadyComplete =
      transfer.foot         && transfer.foot         !== '—' &&
      transfer.height       && transfer.height       !== '—' &&
      transfer.fullName     && transfer.fullName     !== '—' &&
      transfer.transferDate && transfer.transferDate !== '—';
    if (alreadyComplete) { skipped++; results.push({ tmId: transfer.tmId, status: 'skip' }); continue; }

    // 1.5 s between requests to avoid TM rate-limiting
    await new Promise(r => setTimeout(r, 1500));
    try {
      // Strip any extra path after /spieler/ID so we hit the clean profile page
      const baseUrl = transfer.tmUrl.replace(/(\/spieler\/\d+).*$/, '$1');
      const html = await fetchTmPagePython(baseUrl);
      if (!html || html.length < 2000 || html.includes('cf-browser-verification') || html.includes('Just a moment')) {
        failed++; results.push({ tmId: transfer.tmId, status: 'blocked' }); continue;
      }

      // Height — TM profile uses microdata <span itemprop="height">1,83 m</span>
      let height = transfer.height && transfer.height !== '—' ? transfer.height : '—';
      if (height === '—') {
        const hm = html.match(/<span[^>]*itemprop="height"[^>]*>([^<]+)<\/span>/i)
          || html.match(/itemprop="height"[^>]*content="([^"]+)"/i)
          || html.match(/"height"\s*:\s*"([^"]+)"/);
        if (hm) height = hm[1].trim().replace(',', '.');
      }

      // Foot — find the foot value near a "Foot:" label on the profile page
      let foot = transfer.foot && transfer.foot !== '—' ? transfer.foot : '—';
      if (foot === '—') {
        // Profile page pattern: label cell says "Foot", value cell follows
        const footSection = html.match(/[Ff]oo?t[\s\S]{0,400}?>\s*(right|left|both|rechts|links|beide)\s*</i)
          || html.match(/"foot"\s*:\s*"([^"]+)"/i);
        if (footSection) {
          const raw = (footSection[1] || footSection[2] || '').toLowerCase().trim();
          const map = { rechts:'Right', links:'Left', beide:'Both', right:'Right', left:'Left', both:'Both' };
          foot = map[raw] || raw;
        }
      }

      if (height !== '—') transfer.height = height;
      if (foot   !== '—') transfer.foot   = foot;

      // Full name — only fill if currently blank/missing
      // NOTE: we do NOT use currentLeague from the profile — it reflects the player's
      // current club now, not which league the destination club was in at transfer time.
      const profileFull = parseTmProfile(html);
      const fullName = profileFull.fullName || null;
      if (fullName && (!transfer.fullName || transfer.fullName === '—')) {
        transfer.fullName = fullName;
      }

      // Transfer date — call tmapi.transfermarkt.technology JSON endpoint
      let transferDate = transfer.transferDate && transfer.transferDate !== '—' ? transfer.transferDate : '';
      if (!transferDate) {
        const direction = analyses[aIdx].direction; // 'arrivals' or 'departures'
        // Home club ID from the season's own TM URL (e.g. /verein/1023/)
        const seasonUrlM   = (season.url || '').match(/\/verein\/(\d+)/);
        const homeClubId   = seasonUrlM ? seasonUrlM[1] : '';
        // Other club comes from the transfer's scraped clubTmUrl
        const otherClubUrl = transfer.clubTmUrl || '';
        const otherClubM   = otherClubUrl.match(/\/verein\/(\d+)/);
        const otherClubId  = otherClubM ? otherClubM[1] : '';
        const sourceClubId = direction === 'arrivals' ? otherClubId : homeClubId;
        const destClubId   = direction === 'arrivals' ? homeClubId  : otherClubId;
        transferDate = await tmFetchTransferDate(transfer.tmId, sourceClubId, destClubId);
      }
      if (transferDate) transfer.transferDate = transferDate;

      // Sync back to main player record
      const pIdx = players.findIndex(p => {
        const m = (p.transfermarkt || '').match(/\/spieler\/(\d+)/);
        return m && m[1] === transfer.tmId;
      });
      if (pIdx !== -1) {
        if (height !== '—') players[pIdx].height = height;
        if (foot   !== '—') players[pIdx].foot   = foot;
        if (fullName) players[pIdx].fullName = fullName;
      }

      updated++;
      results.push({ tmId: transfer.tmId, name: transfer.name, foot, height, fullName, transferDate, status: 'ok' });
    } catch (e) {
      failed++;
      results.push({ tmId: transfer.tmId, status: 'error', error: e.message });
    }
  }

  writeData('transfer-analyses', analyses);
  writeData('players', players);
  res.json({ updated, skipped, failed, total: season.transfers.length, results });
});

// ── Enrich Liga Destino/Origem from Base Clubes local database ────────────────
// Looks up each transfer's club name + transfer year against the club-db-leagues
// seasons data. Only fills blank league fields; never overwrites existing values.
app.post('/api/transfer-analyses/:id/seasons/:sid/enrich-leagues', (req, res) => {
  const analyses = readData('transfer-analyses');
  const aIdx = analyses.findIndex(a => a.id === req.params.id);
  if (aIdx === -1) return res.status(404).json({ error: 'Analysis not found' });
  const sIdx = analyses[aIdx].seasons.findIndex(s => s.id === req.params.sid);
  if (sIdx === -1) return res.status(404).json({ error: 'Season not found' });

  const season  = analyses[aIdx].seasons[sIdx];
  const leagues = readData('club-db-leagues');

  // Extract 4-digit year from season label (e.g. "Flamengo 2024", "2024/25")
  const yearMatch = (season.label || '').match(/\b(20\d{2})\b/);
  const baseYear  = yearMatch ? yearMatch[1] : '';

  // Build a fast lookup: normalised club name → { league, country }
  // We check baseYear and baseYear-1 to cover cross-year season formats
  function findLeague(clubName) {
    if (!clubName || clubName === '—') return null;
    const cn = clubName.toLowerCase().trim();
    const yearsToCheck = baseYear
      ? [baseYear, String(parseInt(baseYear, 10) - 1)]
      : [];
    for (const yr of yearsToCheck) {
      for (const l of leagues) {
        const s = l.seasons?.[yr];
        if (!s) continue;
        for (const c of (s.clubs || [])) {
          const cName = (c.name || '').toLowerCase().trim();
          const cLink = (c.tmLinkName || '').toLowerCase().replace(/-/g, ' ').trim();
          // Exact match or tmLinkName-humanised match
          if (cName === cn || cLink === cn) return { league: l.name, country: l.country };
          // Partial containment fallback (handles "Flamengo" vs "CR Flamengo" etc.)
          if (cn.length >= 5 && (cName.includes(cn) || cn.includes(cName))) {
            return { league: l.name, country: l.country };
          }
        }
      }
    }
    return null;
  }

  let filled = 0, already = 0, notFound = 0;
  for (const t of season.transfers) {
    // Never overwrite an existing league value
    if (t.league && t.league !== '—') { already++; continue; }
    const result = findLeague(t.club);
    if (result) {
      t.league = result.league;
      filled++;
    } else {
      notFound++;
    }
  }

  if (filled > 0) writeData('transfer-analyses', analyses);
  res.json({ filled, already, notFound, total: season.transfers.length, year: baseYear });
});

// ── Transfer date → TM season start year ─────────────────────────────────────
// TM seasons are identified by their start year (e.g. "2025" = 2025/26).
// Convention: if transferred in Jul–Dec, current season = year of transfer.
//             if transferred in Jan–Jun, current season = year of transfer − 1.
// Returns an integer year or null if the date can't be parsed.
function tmSeasonYearFromDate(dateStr) {
  if (!dateStr || dateStr === '—') return null;
  const months = {jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};
  // DD/MM/YYYY
  let m = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) { const [,d,mo,y] = m; return parseInt(mo) >= 7 ? parseInt(y) : parseInt(y) - 1; }
  // "Jun 30, 2026" or "30 Jun 2026"
  m = dateStr.match(/(\d{4})/);
  const yrM = m ? parseInt(m[1]) : null;
  const moName = dateStr.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i);
  if (yrM && moName) {
    const mo = months[moName[1].toLowerCase().slice(0,3)] || 0;
    return mo >= 7 ? yrM : yrM - 1;
  }
  return null;
}

// ── Fill player stats (apps + mins) from a leistungsdaten URL ─────────────────
app.post('/api/transfer-analyses/:id/fill-perf', express.json(), async (req, res) => {
  const { url, seasonId, compName } = req.body || {};
  if (!url) return res.status(400).json({ error: 'url required' });
  if (!/transfermarkt\./.test(url) || !url.includes('/leistungsdaten/'))
    return res.status(400).json({ error: 'URL must be a Transfermarkt leistungsdaten page.' });

  const analyses = readData('transfer-analyses');
  const aIdx = analyses.findIndex(a => a.id === req.params.id);
  if (aIdx === -1) return res.status(404).json({ error: 'Analysis not found' });

  // If a seasonId is provided, restrict to that season only; otherwise scan all seasons
  const seasonsToScan = seasonId
    ? analyses[aIdx].seasons.filter(s => s.id === seasonId)
    : analyses[aIdx].seasons;
  if (seasonId && seasonsToScan.length === 0)
    return res.status(404).json({ error: 'Season not found' });

  try {
    const html = await fetchTmPagePython(url);
    if (!html || html.includes('cf-browser-verification') || html.includes('Checking your browser') || html.includes('Just a moment'))
      return res.status(503).json({ error: 'Transfermarkt is blocking the request. Try again in a few minutes.' });

    const perfPlayers = parseTmPerf(html);
    const clubName = extractTmClubName(html) || '';
    if (!perfPlayers || perfPlayers.length === 0)
      return res.status(422).json({ error: 'No player data found on page.', clubName });

    // Extract TM season year from the URL (for period-aware allocation)
    const yearMatch = url.match(/[?&]reldata=[^&]*?(\d{4})|saison_id=(\d{4})|\/saison_id\/(\d{4})|reldata=%26(\d{4})/);
    const fillTmYear = yearMatch
      ? parseInt(yearMatch[1] || yearMatch[2] || yearMatch[3] || yearMatch[4])
      : null;

    const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const clubNorm = norm(clubName);

    // Build lookup: normalized name → perf player
    const perfByName = {};
    for (const p of perfPlayers) {
      const key = norm(p.name);
      if (key.length >= 2) perfByName[key] = p;
    }

    let matched = 0;
    for (const season of seasonsToScan) {
      // Does this season belong to the scraped club?
      const seasonClubNorm = norm(season.clubName || season.teamName || '');
      const seasonClubMatch = clubNorm.length >= 3 && seasonClubNorm.length >= 3 && (
        clubNorm.includes(seasonClubNorm.substring(0, 5)) ||
        seasonClubNorm.includes(clubNorm.substring(0, 5))
      );

      for (const t of season.transfers) {
        const tNameNorm = norm(t.name);
        if (tNameNorm.length < 2) continue;
        const perf = perfByName[tNameNorm];
        if (!perf) continue;

        // Secondary check: at least one of position or club must match
        const perfPosNorm = norm(perf.position || '');
        const tPosNorm    = norm(t.position || '');
        const posMatch = perfPosNorm.length >= 3 && tPosNorm.length >= 3 && (
          perfPosNorm.includes(tPosNorm.substring(0, 5)) ||
          tPosNorm.includes(perfPosNorm.substring(0, 5))
        );

        const tHomeNorm = norm(t.homeClub || '');
        const tClubNorm = norm(t.club || '');
        const clubMatch = seasonClubMatch || (clubNorm.length >= 3 && (
          (tHomeNorm.length >= 3 && (tHomeNorm.includes(clubNorm.substring(0, 5)) || clubNorm.includes(tHomeNorm.substring(0, 5)))) ||
          (tClubNorm.length >= 3 && (tClubNorm.includes(clubNorm.substring(0, 5)) || clubNorm.includes(tClubNorm.substring(0, 5))))
        ));

        if (!posMatch && !clubMatch) continue;

        if (compName) {
          // Period-aware: allocate to current vs previous season based on transfer date
          if (!t.compStats) t.compStats = {};
          if (!t.compStats[compName]) t.compStats[compName] = {};
          const playerSeasonYear = tmSeasonYearFromDate(t.transferDate);
          let slot = 'current'; // default: fill current slot
          if (playerSeasonYear !== null && fillTmYear !== null) {
            if (fillTmYear === playerSeasonYear) slot = 'current';
            else if (fillTmYear === playerSeasonYear - 1) slot = 'previous';
            else { continue; } // year doesn't match either period — skip
          }
          if (slot === 'current') {
            if (perf.apps && perf.apps !== '—') t.compStats[compName].apps    = perf.apps;
            if (perf.mins && perf.mins !== '—') t.compStats[compName].mins    = perf.mins;
          } else {
            if (perf.apps && perf.apps !== '—') t.compStats[compName].prevApps = perf.apps;
            if (perf.mins && perf.mins !== '—') t.compStats[compName].prevMins = perf.mins;
          }
        } else {
          // Legacy: store flat
          if (perf.apps && perf.apps !== '—') t.apps = perf.apps;
          if (perf.mins && perf.mins !== '—') t.mins = perf.mins;
        }
        matched++;
      }
    }

    writeData('transfer-analyses', analyses);
    res.json({ matched, clubName, playerCount: perfPlayers.length });
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch page: ' + err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// CLUB DATABASE — clubs and leagues with TM metadata
// ══════════════════════════════════════════════════════════════════════════════

// ── Clubs ─────────────────────────────────────────────────────────────────────
app.get('/api/club-db/clubs', (req, res) => {
  res.json(readData('club-db-clubs'));
});

app.post('/api/club-db/clubs', express.json(), (req, res) => {
  const { name, country, division, tmId, tmLinkName, tmUrl, year } = req.body || {};
  if (!tmId || !tmLinkName) return res.status(400).json({ error: 'tmId and tmLinkName required' });
  const clubs = readData('club-db-clubs');
  if (clubs.find(c => c.tmId === String(tmId))) return res.status(409).json({ error: 'Club with this TM ID already exists' });
  const club = {
    id: 'club-' + Date.now(), name: name || tmLinkName, country: country || '',
    division: division || '', tmId: String(tmId), tmLinkName, tmUrl: tmUrl || '',
    year: year || '', addedAt: today(),
  };
  clubs.push(club);
  writeData('club-db-clubs', clubs);
  res.json(club);
});

app.put('/api/club-db/clubs/:id', express.json(), (req, res) => {
  const clubs = readData('club-db-clubs');
  const idx = clubs.findIndex(c => c.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  for (const k of ['name','country','division','year']) if (req.body[k] !== undefined) clubs[idx][k] = req.body[k];
  writeData('club-db-clubs', clubs);
  res.json(clubs[idx]);
});

app.delete('/api/club-db/clubs/:id', (req, res) => {
  let clubs = readData('club-db-clubs');
  const before = clubs.length;
  clubs = clubs.filter(c => c.id !== req.params.id);
  writeData('club-db-clubs', clubs);
  res.json({ deleted: before - clubs.length });
});

// ── Leagues ───────────────────────────────────────────────────────────────────
app.get('/api/club-db/leagues', (req, res) => {
  res.json(readData('club-db-leagues'));
});

app.post('/api/club-db/leagues', express.json(), (req, res) => {
  const { name, country, division, tmId, tmLinkName, tmUrl, year } = req.body || {};
  if (!tmId || !tmLinkName) return res.status(400).json({ error: 'tmId and tmLinkName required' });
  const leagues = readData('club-db-leagues');
  const league = {
    id: 'league-' + Date.now(), name: name || tmLinkName, country: country || '',
    division: division || '', tmId, tmLinkName, tmUrl: tmUrl || '',
    year: year || '', clubs: [], addedAt: today(),
  };
  leagues.push(league);
  writeData('club-db-leagues', leagues);
  res.json(league);
});

app.put('/api/club-db/leagues/:id', express.json(), (req, res) => {
  const leagues = readData('club-db-leagues');
  const idx = leagues.findIndex(l => l.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  for (const k of ['name','country','division','year']) if (req.body[k] !== undefined) leagues[idx][k] = req.body[k];
  writeData('club-db-leagues', leagues);
  res.json(leagues[idx]);
});

app.delete('/api/club-db/leagues/:id', (req, res) => {
  let leagues = readData('club-db-leagues');
  const before = leagues.length;
  leagues = leagues.filter(l => l.id !== req.params.id);
  writeData('club-db-leagues', leagues);
  res.json({ deleted: before - leagues.length });
});

// Add a single club to a league's clubs array (does NOT touch global club DB)
app.post('/api/club-db/leagues/:id/clubs', express.json(), (req, res) => {
  const { tmId, tmLinkName, name } = req.body || {};
  if (!tmId || !tmLinkName) return res.status(400).json({ error: 'tmId and tmLinkName required' });
  const leagues = readData('club-db-leagues');
  const idx = leagues.findIndex(l => l.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'League not found' });
  if (!leagues[idx].clubs) leagues[idx].clubs = [];
  // Upsert: replace if tmId already exists
  const existing = leagues[idx].clubs.findIndex(c => c.tmId === tmId);
  const entry = { tmId, tmLinkName, name: name || tmLinkName.replace(/-/g, ' ') };
  if (existing !== -1) leagues[idx].clubs[existing] = entry;
  else leagues[idx].clubs.push(entry);
  writeData('club-db-leagues', leagues);
  res.json(leagues[idx]);
});

// Remove a single club from a league's clubs array
app.delete('/api/club-db/leagues/:id/clubs/:tmId', (req, res) => {
  const leagues = readData('club-db-leagues');
  const idx = leagues.findIndex(l => l.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'League not found' });
  const before = (leagues[idx].clubs || []).length;
  leagues[idx].clubs = (leagues[idx].clubs || []).filter(c => c.tmId !== req.params.tmId);
  writeData('club-db-leagues', leagues);
  res.json({ removed: before - leagues[idx].clubs.length });
});

// Scrape clubs from a TM league page and store them on the league record
app.post('/api/club-db/leagues/:id/scrape-clubs', async (req, res) => {
  const leagues = readData('club-db-leagues');
  const idx = leagues.findIndex(l => l.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'League not found' });
  const league = leagues[idx];
  const saison = league.year || new Date().getFullYear();
  const url = `https://www.transfermarkt.com/${league.tmLinkName}/startseite/wettbewerb/${league.tmId}/plus/?saison_id=${saison}`;
  try {
    const html = await fetchTmPagePython(url);
    if (!html || html.includes('cf-browser-verification') || html.includes('Just a moment'))
      return res.status(503).json({ error: 'Transfermarkt is blocking the request.' });
    const clubs = parseTmLeagueClubs(html);
    league.clubs = clubs;
    writeData('club-db-leagues', leagues);
    // Also upsert each club into the global club DB
    const clubDb = readData('club-db-clubs');
    const existingIds = new Set(clubDb.map(c => c.tmId));
    let added = 0;
    for (const c of clubs) {
      if (!existingIds.has(c.tmId)) {
        clubDb.push({
          id: 'club-' + Date.now() + '-' + c.tmId, name: c.name,
          country: league.country, division: league.division,
          tmId: c.tmId, tmLinkName: c.tmLinkName,
          tmUrl: `https://www.transfermarkt.com/${c.tmLinkName}/startseite/verein/${c.tmId}`,
          year: String(saison), addedAt: today(),
        });
        existingIds.add(c.tmId);
        added++;
        await _sleep(5); // tiny delay to avoid duplicate timestamps
      }
    }
    if (added) writeData('club-db-clubs', clubDb);
    res.json({ clubs, added });
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch league page: ' + err.message });
  }
});

// ── Season-based endpoints ─────────────────────────────────────────────────────

// Add or update a season on a league (POST body: { year, tmUrl })
app.post('/api/club-db/leagues/:id/seasons', express.json(), (req, res) => {
  const { year, tmUrl } = req.body || {};
  if (!year) return res.status(400).json({ error: 'year required' });
  const leagues = readData('club-db-leagues');
  const idx = leagues.findIndex(l => l.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'League not found' });
  if (!leagues[idx].seasons) leagues[idx].seasons = {};
  if (!leagues[idx].seasons[year]) leagues[idx].seasons[year] = { tmUrl: tmUrl || '', clubs: [] };
  else if (tmUrl) leagues[idx].seasons[year].tmUrl = tmUrl;
  writeData('club-db-leagues', leagues);
  res.json(leagues[idx]);
});

// Delete a season from a league
app.delete('/api/club-db/leagues/:id/seasons/:year', (req, res) => {
  const leagues = readData('club-db-leagues');
  const idx = leagues.findIndex(l => l.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'League not found' });
  if (leagues[idx].seasons) delete leagues[idx].seasons[req.params.year];
  writeData('club-db-leagues', leagues);
  res.json({ deleted: true });
});

// Add a club to a specific season
app.post('/api/club-db/leagues/:id/seasons/:year/clubs', express.json(), (req, res) => {
  const { tmId, tmLinkName, name } = req.body || {};
  if (!tmId || !tmLinkName) return res.status(400).json({ error: 'tmId and tmLinkName required' });
  const leagues = readData('club-db-leagues');
  const idx = leagues.findIndex(l => l.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'League not found' });
  if (!leagues[idx].seasons) leagues[idx].seasons = {};
  if (!leagues[idx].seasons[req.params.year]) leagues[idx].seasons[req.params.year] = { tmUrl: '', clubs: [] };
  const season = leagues[idx].seasons[req.params.year];
  const entry = { tmId, tmLinkName, name: name || tmLinkName.replace(/-/g, ' ') };
  const ci = (season.clubs || []).findIndex(c => c.tmId === tmId);
  if (ci !== -1) season.clubs[ci] = entry; else season.clubs.push(entry);
  writeData('club-db-leagues', leagues);
  res.json(leagues[idx]);
});

// Remove a club from a specific season
app.delete('/api/club-db/leagues/:id/seasons/:year/clubs/:tmId', (req, res) => {
  const leagues = readData('club-db-leagues');
  const idx = leagues.findIndex(l => l.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'League not found' });
  const season = leagues[idx].seasons?.[req.params.year];
  if (season) season.clubs = (season.clubs || []).filter(c => c.tmId !== req.params.tmId);
  writeData('club-db-leagues', leagues);
  res.json({ removed: true });
});

// Scrape clubs for a specific season year (uses stored tmUrl or builds from league info)
app.post('/api/club-db/leagues/:id/seasons/:year/scrape', async (req, res) => {
  const leagues = readData('club-db-leagues');
  const idx = leagues.findIndex(l => l.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'League not found' });
  const league = leagues[idx];
  const year   = req.params.year;
  if (!league.seasons) league.seasons = {};
  if (!league.seasons[year]) league.seasons[year] = { tmUrl: '', clubs: [] };
  const season = league.seasons[year];
  // TM saison_id must be a 4-digit year (e.g. 2024), not "2024/25" or "2023-24"
  const saison_id = (year.match(/(\d{4})/) || [])[1] || year;
  const url = season.tmUrl || `https://www.transfermarkt.com/${league.tmLinkName}/startseite/wettbewerb/${league.tmId}/plus/?saison_id=${saison_id}`;
  try {
    const html = await fetchTmPagePython(url);
    if (!html || html.includes('cf-browser-verification') || html.includes('Just a moment'))
      return res.status(503).json({ error: 'Transfermarkt is blocking the request.' });
    const clubs = parseTmLeagueClubs(html);
    season.clubs = clubs;
    // Keep top-level clubs + year in sync for backward compat (fill-perf-auto)
    league.clubs = clubs;
    league.year  = year;
    writeData('club-db-leagues', leagues);
    // Upsert into global club DB
    const clubDb  = readData('club-db-clubs');
    const existing = new Set(clubDb.map(c => c.tmId));
    let added = 0;
    for (const c of clubs) {
      if (!existing.has(c.tmId)) {
        clubDb.push({ id: 'club-'+Date.now()+'-'+c.tmId, name: c.name, country: league.country,
          division: league.division, tmId: c.tmId, tmLinkName: c.tmLinkName,
          tmUrl: `https://www.transfermarkt.com/${c.tmLinkName}/startseite/verein/${c.tmId}`,
          year, addedAt: today() });
        existing.add(c.tmId); added++;
        await _sleep(5);
      }
    }
    if (added) writeData('club-db-clubs', clubDb);
    res.json({ clubs, added, year });
  } catch (err) { res.status(502).json({ error: 'Could not fetch: ' + err.message }); }
});

// Lookup which league a club was in for a given year (for Transfer Center Liga Destino)
// Query: ?club=Flamengo&year=2024  (also tries year-1 for cross-year seasons)
app.get('/api/club-db/lookup', (req, res) => {
  const clubName = (req.query.club || '').toLowerCase().trim();
  const year     = String(req.query.year || '').trim();
  if (!clubName || !year) return res.status(400).json({ error: 'club and year required' });
  const leagues = readData('club-db-leagues');
  // Try exact year, then year-1 (for seasons that span e.g. 2023/24 stored as "2023")
  const yearsToCheck = [year, String(parseInt(year,10) - 1)];
  for (const yr of yearsToCheck) {
    for (const l of leagues) {
      const season = l.seasons?.[yr];
      if (!season) continue;
      const found = (season.clubs || []).some(c =>
        c.name?.toLowerCase() === clubName ||
        c.tmLinkName?.toLowerCase().replace(/-/g,' ') === clubName
      );
      if (found) return res.json({ league: l.name, country: l.country, year: yr, leagueId: l.id });
    }
  }
  res.json({ league: null });
});

// ── Shadow Squad (Player Assessment tab) ─────────────────────────────────────
const SHADOW_SQUAD_DEFAULT = { name: 'Shadow Squad', players: [], formation: '4-3-3', positions: {} };
const SHADOW_SQUADS_LIMIT  = 10;

app.get('/api/shadow-squad', (req, res) => {
  res.json(readData('shadow-squad') || SHADOW_SQUAD_DEFAULT);
});
app.put('/api/shadow-squad', express.json(), (req, res) => {
  const d = req.body || {};
  writeData('shadow-squad', {
    name:      d.name      || '',
    players:   d.players   || [],
    formation: d.formation || '4-3-3',
    positions: d.positions || {},
  });
  res.json({ ok: true });
});

// ── Shadow Squad Library (up to 10 saved squads) ──────────────────────────────
app.get('/api/shadow-squads', (req, res) => {
  res.json(readData('shadow-squads') || []);
});

app.post('/api/shadow-squads', express.json(), (req, res) => {
  const squads = readData('shadow-squads') || [];
  if (squads.length >= SHADOW_SQUADS_LIMIT) {
    return res.status(400).json({ error: `Limit of ${SHADOW_SQUADS_LIMIT} saved squads reached. Delete one first.` });
  }
  const d = req.body || {};
  const squad = {
    id:        'sq-' + Date.now(),
    name:      d.name      || 'Unnamed Squad',
    savedAt:   new Date().toISOString(),
    players:   d.players   || [],
    formation: d.formation || '4-3-3',
    positions: d.positions || {},
  };
  squads.push(squad);
  writeData('shadow-squads', squads);
  res.json({ ok: true, squad });
});

app.delete('/api/shadow-squads/:id', (req, res) => {
  let squads = readData('shadow-squads') || [];
  const before = squads.length;
  squads = squads.filter(s => s.id !== req.params.id);
  if (squads.length === before) return res.status(404).json({ error: 'Squad not found' });
  writeData('shadow-squads', squads);
  res.json({ ok: true });
});

// ── Player Registry — persistent store of static player identity data ──────────
// Keyed by tmId: { tmId, name, fullName, dob, tmUrl, updatedAt }
// Only non-empty fields overwrite existing data on upsert.

app.get('/api/player-registry', (req, res) => {
  const reg = readData('player-registry') || {};
  res.json({ players: Object.values(reg) });
});

app.post('/api/player-registry/upsert-batch', express.json(), (req, res) => {
  const { players } = req.body || {};
  if (!Array.isArray(players) || !players.length) return res.status(400).json({ error: 'players array required' });
  const reg = readData('player-registry') || {};
  let upserted = 0;
  for (const p of players) {
    if (!p.tmId) continue;
    const existing = reg[p.tmId] || { tmId: p.tmId };
    // Only overwrite a field if the incoming value is non-empty
    if (p.name)     existing.name     = p.name;
    if (p.fullName) existing.fullName = p.fullName;
    if (p.dob)      existing.dob      = p.dob;
    if (p.tmUrl)    existing.tmUrl    = p.tmUrl;
    if (p.foot)     existing.foot     = p.foot;
    if (p.height)   existing.height   = p.height;
    existing.updatedAt = new Date().toISOString();
    reg[p.tmId] = existing;
    upserted++;
  }
  writeData('player-registry', reg);
  res.json({ ok: true, upserted });
});

// Individual TM profile fetch — extracts fullName + DOB for a single player
app.post('/api/tm/player-profile', express.json(), async (req, res) => {
  const { tmUrl } = req.body || {};
  if (!tmUrl || !/transfermarkt\.(com|co\.uk|de|fr|es|pt|it|com\.br)/.test(tmUrl))
    return res.status(400).json({ error: 'Valid Transfermarkt profile URL required.' });
  try {
    const html = await fetchTmPagePython(tmUrl);
    if (html.includes('cf-browser-verification') || html.includes('Just a moment'))
      return res.status(503).json({ error: 'Blocked by Transfermarkt. Try again in a few minutes.' });

    // Full name: use the same info-table extraction as parseTmProfile
    // ("Full name:" / "Nome completo:" row holds the legal full name)
    const profileData = parseTmProfile(html);
    let fullName = profileData.fullName || '';

    // Fallback to og:title only if info-table gave nothing
    if (!fullName) {
      const ogM = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)
                 || html.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:title"/i);
      if (ogM) {
        fullName = cleanTm(ogM[1].split(/\s*[-–|]\s*/)[0].trim());
      } else {
        const titleM = html.match(/<title[^>]*>([^<]+)<\/title>/i);
        if (titleM) fullName = cleanTm(titleM[1].split(/\s*[-–|]\s*/)[0].trim());
      }
    }

    // Use profileData where it has better extractions; snippet helpers for foot + height
    const snippet = html.slice(0, 80000);
    const dob    = profileData.dob || tmExtractDob(snippet) || '';
    const foot   = tmExtractFoot(snippet);                     // parseTmProfile doesn't extract foot
    const height = tmExtractHeight(snippet);                   // use range-validated helper

    res.json({ fullName, dob, foot, height, tmUrl });
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch profile: ' + err.message });
  }
});

// ── Auto Fill Stats — generate leistungsdaten URLs from club DB ───────────────
// Body: { leagueId?, clubTmIds?: string[], tmYear: number, seasonId?: string }
app.post('/api/transfer-analyses/:id/fill-perf-auto', express.json(), async (req, res) => {
  const { leagueId, clubTmIds, tmYear, seasonId, compName } = req.body || {};
  if (!tmYear) return res.status(400).json({ error: 'tmYear required' });
  if (!leagueId && (!clubTmIds || !clubTmIds.length)) return res.status(400).json({ error: 'leagueId or clubTmIds required' });

  const analyses = readData('transfer-analyses');
  const aIdx = analyses.findIndex(a => a.id === req.params.id);
  if (aIdx === -1) return res.status(404).json({ error: 'Analysis not found' });

  // Determine clubs to process
  let clubsToProcess = [];
  if (leagueId) {
    const leagues = readData('club-db-leagues');
    const league  = leagues.find(l => l.id === leagueId);
    if (!league) return res.status(404).json({ error: 'League not found' });
    clubsToProcess = league.clubs || [];
  } else {
    const allClubs = readData('club-db-clubs');
    clubsToProcess = allClubs.filter(c => clubTmIds.includes(c.tmId));
  }
  if (!clubsToProcess.length) return res.status(400).json({ error: 'No clubs found to process' });

  // Which TA seasons to scan
  const seasonsToScan = seasonId
    ? analyses[aIdx].seasons.filter(s => s.id === seasonId)
    : analyses[aIdx].seasons;

  const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  let totalMatched = 0;
  const results = [];

  for (const club of clubsToProcess) {
    const url = `https://www.transfermarkt.com/${club.tmLinkName}/leistungsdaten/verein/${club.tmId}/plus/0?reldata=%26${tmYear}`;
    try {
      await _sleep(1500 + Math.random() * 500);
      const html = await fetchTmPagePython(url);
      if (!html || html.includes('cf-browser-verification') || html.includes('Just a moment')) {
        results.push({ club: club.name || club.tmId, status: 'blocked', matched: 0 });
        continue;
      }
      const perfPlayers = parseTmPerf(html);
      if (!perfPlayers || perfPlayers.length === 0) {
        results.push({ club: club.name || club.tmId, status: 'no-data', matched: 0 });
        continue;
      }
      const clubNorm   = norm(club.name || '');
      const perfByName = {};
      for (const p of perfPlayers) {
        const key = norm(p.name);
        if (key.length >= 2) perfByName[key] = p;
      }
      let matched = 0;
      for (const season of seasonsToScan) {
        const seasonClubNorm  = norm(season.clubName || season.teamName || '');
        const seasonClubMatch = clubNorm.length >= 3 && seasonClubNorm.length >= 3 && (
          clubNorm.includes(seasonClubNorm.substring(0, 5)) ||
          seasonClubNorm.includes(clubNorm.substring(0, 5))
        );
        for (const t of season.transfers) {
          const tNameNorm = norm(t.name);
          if (tNameNorm.length < 2) continue;
          const perf = perfByName[tNameNorm];
          if (!perf) continue;
          const perfPosNorm = norm(perf.position || '');
          const tPosNorm    = norm(t.position || '');
          const posMatch    = perfPosNorm.length >= 3 && tPosNorm.length >= 3 && (
            perfPosNorm.includes(tPosNorm.substring(0, 5)) ||
            tPosNorm.includes(perfPosNorm.substring(0, 5))
          );
          const tHomeNorm = norm(t.homeClub || '');
          const tClubNorm = norm(t.club || '');
          const clubMatch = seasonClubMatch || (clubNorm.length >= 3 && (
            (tHomeNorm.length >= 3 && (tHomeNorm.includes(clubNorm.substring(0,5)) || clubNorm.includes(tHomeNorm.substring(0,5)))) ||
            (tClubNorm.length >= 3 && (tClubNorm.includes(clubNorm.substring(0,5)) || clubNorm.includes(tClubNorm.substring(0,5))))
          ));
          if (!posMatch && !clubMatch) continue;
          if (compName) {
            if (!t.compStats) t.compStats = {};
            if (!t.compStats[compName]) t.compStats[compName] = {};
            const playerSeasonYear = tmSeasonYearFromDate(t.transferDate);
            let slot = 'current';
            if (playerSeasonYear !== null) {
              if (tmYear === playerSeasonYear) slot = 'current';
              else if (tmYear === playerSeasonYear - 1) slot = 'previous';
              else { continue; } // year doesn't match either period — skip
            }
            if (slot === 'current') {
              if (perf.apps && perf.apps !== '—') t.compStats[compName].apps    = perf.apps;
              if (perf.mins && perf.mins !== '—') t.compStats[compName].mins    = perf.mins;
            } else {
              if (perf.apps && perf.apps !== '—') t.compStats[compName].prevApps = perf.apps;
              if (perf.mins && perf.mins !== '—') t.compStats[compName].prevMins = perf.mins;
            }
          } else {
            if (perf.apps && perf.apps !== '—') t.apps = perf.apps;
            if (perf.mins && perf.mins !== '—') t.mins = perf.mins;
          }
          matched++;
        }
      }
      totalMatched += matched;
      results.push({ club: club.name || club.tmId, status: 'ok', matched, playerCount: perfPlayers.length });
    } catch (err) {
      results.push({ club: club.name || club.tmId, status: 'error', error: err.message, matched: 0 });
    }
  }

  writeData('transfer-analyses', analyses);
  res.json({ totalMatched, clubsProcessed: clubsToProcess.length, results });
});

// ── ESPN unofficial API proxy ─────────────────────────────────────────────────
async function fetchEspn(path, qs = '') {
  const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${path}${qs ? '?' + qs : ''}`;
  const res = await fetch(url, {
    headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' }
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`ESPN ${res.status}: ${body.slice(0, 120)}`);
  }
  return res.json();
}

// ── SofaScore unofficial API proxy ──────────────────────────────────────────
async function fetchSofaScore(path) {
  const url = `https://api.sofascore.com/api/v1/${path}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9,pt;q=0.8',
      'Accept-Encoding': 'gzip, deflate, br',
      'Origin': 'https://www.sofascore.com',
      'Referer': 'https://www.sofascore.com/',
      'sec-ch-ua': '"Not)A;Brand";v="99", "Google Chrome";v="127", "Chromium";v="127"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"macOS"',
      'sec-fetch-dest': 'empty',
      'sec-fetch-mode': 'cors',
      'sec-fetch-site': 'same-site',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
    }
  });
  if (!res.ok) throw new Error(`SofaScore ${res.status}: ${path}`);
  return res.json();
}

app.get('/api/sofascore/tournament/:tournamentId/season/:seasonId/teams', async (req, res) => {
  try { res.json(await fetchSofaScore(`unique-tournament/${req.params.tournamentId}/season/${req.params.seasonId}/teams`)); }
  catch(e) { res.status(502).json({ error: e.message }); }
});

app.get('/api/sofascore/team/:teamId/events/last/:page', async (req, res) => {
  try { res.json(await fetchSofaScore(`team/${req.params.teamId}/events/last/${req.params.page}`)); }
  catch(e) { res.status(502).json({ error: e.message }); }
});

app.get('/api/sofascore/team/:teamId/events/next/:page', async (req, res) => {
  try { res.json(await fetchSofaScore(`team/${req.params.teamId}/events/next/${req.params.page}`)); }
  catch(e) { res.status(502).json({ error: e.message }); }
});

app.get('/api/sofascore/tournament/:tournamentId/season/:seasonId/rounds', async (req, res) => {
  try { res.json(await fetchSofaScore(`unique-tournament/${req.params.tournamentId}/season/${req.params.seasonId}/rounds`)); }
  catch(e) { res.status(502).json({ error: e.message }); }
});

app.get('/api/sofascore/tournament/:tournamentId/season/:seasonId/events/round/:round', async (req, res) => {
  try { res.json(await fetchSofaScore(`unique-tournament/${req.params.tournamentId}/season/${req.params.seasonId}/events/round/${req.params.round}`)); }
  catch(e) { res.status(502).json({ error: e.message }); }
});

// Generic catch-all SofaScore proxy — passes the full path straight through
// Must be declared AFTER all specific /api/sofascore/* routes so they take precedence
app.get('/api/sofascore/*', async (req, res) => {
  const ssPath = req.params[0];
  const qs = Object.keys(req.query).length
    ? '?' + new URLSearchParams(req.query).toString()
    : '';
  try { res.json(await fetchSofaScore(ssPath + qs)); }
  catch(e) { res.status(502).json({ error: e.message }); }
});

// Scoreboard — ?from=YYYYMMDD&to=YYYYMMDD  (both optional)
// ESPN's date-range format (from-to) is broken (returns 400). We work around it by
// querying each day in the range individually and merging unique events by ID.
app.get('/api/espn/:slug/scoreboard', async (req, res) => {
  try {
    const { from, to, limit = 200 } = req.query;

    if (from && to) {
      // Build array of YYYYMMDD strings for every day in [from, to]
      const dates = [];
      const start = new Date(`${from.slice(0,4)}-${from.slice(4,6)}-${from.slice(6,8)}`);
      const end   = new Date(`${to.slice(0,4)}-${to.slice(4,6)}-${to.slice(6,8)}`);
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        const ymd = d.toISOString().slice(0,10).replace(/-/g,'');
        dates.push(ymd);
      }

      // Fetch each date (cap at 30 days to avoid runaway calls)
      const seen = new Map();
      for (const day of dates.slice(0, 30)) {
        try {
          const data = await fetchEspn(`${req.params.slug}/scoreboard`, `limit=${limit}&dates=${day}`);
          for (const ev of (data.events || [])) {
            if (!seen.has(ev.id)) seen.set(ev.id, ev);
          }
        } catch(_) { /* skip days with no data */ }
      }

      // Return in the same shape ESPN normally would
      res.json({ events: [...seen.values()] });
    } else {
      const qs = from ? `limit=${limit}&dates=${from}` : `limit=${limit}`;
      res.json(await fetchEspn(`${req.params.slug}/scoreboard`, qs));
    }
  } catch(e) { res.status(502).json({ error: e.message }); }
});

// Teams list for a league.
// ESPN's /teams endpoint returns empty for lower-division leagues (e.g. bra.3, bra.4).
// Fallback: sweep the current-season scoreboard and extract unique teams from match events.
app.get('/api/espn/:slug/teams', async (req, res) => {
  try {
    const data = await fetchEspn(`${req.params.slug}/teams`, 'limit=200');
    const direct = data.sports?.[0]?.leagues?.[0]?.teams || [];
    if (direct.length > 0) return res.json(data);

    // No teams from the /teams endpoint — scrape from scoreboard
    const year = new Date().getFullYear();
    const sb   = await fetchEspn(`${req.params.slug}/scoreboard`,
                                 `limit=500&dates=${year}0101-${year}1231`);
    const seen = new Map();
    for (const ev of (sb.events || [])) {
      for (const c of (ev.competitions?.[0]?.competitors || [])) {
        if (c.team?.id && !seen.has(c.team.id)) {
          seen.set(c.team.id, {
            team: {
              id:               c.team.id,
              displayName:      c.team.displayName,
              shortDisplayName: c.team.shortDisplayName || c.team.abbreviation || c.team.displayName,
              abbreviation:     c.team.abbreviation || '',
            },
          });
        }
      }
    }

    // Return same shape as the normal /teams response
    const out = JSON.parse(JSON.stringify(data)); // deep-clone skeleton
    if (out.sports?.[0]?.leagues?.[0]) {
      out.sports[0].leagues[0].teams = [...seen.values()];
    }
    res.json(out);
  } catch(e) { res.status(502).json({ error: e.message }); }
});

// Standings
app.get('/api/espn/:slug/standings', async (req, res) => {
  try { res.json(await fetchEspn(`${req.params.slug}/standings`)); }
  catch(e) { res.status(502).json({ error: e.message }); }
});

// ── Report Presets (saved groups of tracked teams) ────────────────────────────
app.get('/api/report-presets', (req, res) => {
  res.json(readData('report-presets') || []);
});

app.post('/api/report-presets', express.json(), (req, res) => {
  const { name, teams } = req.body || {};
  if (!name || !Array.isArray(teams)) return res.status(400).json({ error: 'name and teams required' });
  const presets = readData('report-presets') || [];
  const preset  = { id: 'rp-' + Date.now(), name, teams };
  presets.push(preset);
  writeData('report-presets', presets);
  res.json(preset);
});

app.put('/api/report-presets/:id', express.json(), (req, res) => {
  const presets = readData('report-presets') || [];
  const idx = presets.findIndex(p => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const { name, teams } = req.body || {};
  if (name)              presets[idx].name  = name;
  if (Array.isArray(teams)) presets[idx].teams = teams;
  writeData('report-presets', presets);
  res.json(presets[idx]);
});

app.delete('/api/report-presets/:id', (req, res) => {
  let presets = readData('report-presets') || [];
  const before = presets.length;
  presets = presets.filter(p => p.id !== req.params.id);
  writeData('report-presets', presets);
  res.json({ deleted: before - presets.length });
});

// ── Tracked Teams ─────────────────────────────────────────────────────────────
// ── Globo Esporte unofficial API proxy ──────────────────────────────────────
async function fetchGlobo(path) {
  const url = `https://api.globoesporte.globo.com/${path}`;
  const res = await fetch(url, {
    headers: {
      'Accept': 'application/json',
      'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36',
      'Referer': 'https://ge.globo.com/',
      'Origin': 'https://ge.globo.com',
    }
  });
  if (!res.ok) throw new Error(`Globo ${res.status}: ${path}`);
  return res.json();
}

// Round matches
app.get('/api/globo/comp/:uuid/fase/:fase/rodada/:round/jogos', async (req, res) => {
  try {
    res.json(await fetchGlobo(`tabela/${req.params.uuid}/fase/${req.params.fase}/rodada/${req.params.round}/jogos/`));
  } catch(e) { res.status(502).json({ error: e.message }); }
});

// Standings (gives us team list)
app.get('/api/globo/comp/:uuid/classificacao', async (req, res) => {
  try {
    res.json(await fetchGlobo(`tabela/${req.params.uuid}/classificacao/`));
  } catch(e) { res.status(502).json({ error: e.message }); }
});

// All matches in a fase — scan rounds 1..maxRounds until empty
app.get('/api/globo/comp/:uuid/fase/:fase/jogos', async (req, res) => {
  try {
    const { uuid, fase } = req.params;
    const maxRounds = Math.min(parseInt(req.query.maxRounds) || 40, 60);
    const allGames = [];
    for (let round = 1; round <= maxRounds; round++) {
      try {
        const games = await fetchGlobo(`tabela/${uuid}/fase/${fase}/rodada/${round}/jogos/`);
        if (!Array.isArray(games) || games.length === 0) break;
        allGames.push(...games.map(g => ({ ...g, _round: round })));
      } catch { break; }
    }
    res.json(allGames);
  } catch(e) { res.status(502).json({ error: e.message }); }
});

app.get('/api/tracked-teams', (req, res) => {
  res.json(readData('tracked-teams') || []);
});

app.post('/api/tracked-teams', express.json(), (req, res) => {
  const { espnId, leagueSlug, name, shortName, ssId, provider, globoName } = req.body || {};
  const isSS    = provider === 'sofascore';
  const isGlobo = provider === 'globo';
  if (!name) return res.status(400).json({ error: 'name required' });
  if (isSS && !ssId)           return res.status(400).json({ error: 'ssId required for sofascore teams' });
  if (!isSS && !isGlobo && !espnId) return res.status(400).json({ error: 'espnId required' });
  const teams = readData('tracked-teams') || [];
  if (isSS    && teams.find(t => String(t.ssId)     === String(ssId)  && t.leagueSlug === leagueSlug))
    return res.status(409).json({ error: 'Team already tracked' });
  if (isGlobo && teams.find(t => t.globoName === (globoName||name)    && t.leagueSlug === leagueSlug))
    return res.status(409).json({ error: 'Team already tracked' });
  if (!isSS && !isGlobo && teams.find(t => String(t.espnId) === String(espnId) && t.leagueSlug === leagueSlug))
    return res.status(409).json({ error: 'Team already tracked' });
  const team = {
    id: 't-' + Date.now(),
    espnId: espnId ? String(espnId) : null,
    leagueSlug: leagueSlug || '',
    name,
    shortName: shortName || name,
    ...(isSS    ? { ssId: Number(ssId), provider: 'sofascore' } : {}),
    ...(isGlobo ? { globoName: globoName || name, provider: 'globo' } : {}),
  };
  teams.push(team);
  writeData('tracked-teams', teams);
  res.json(team);
});

app.patch('/api/tracked-teams/:id', express.json(), (req, res) => {
  const teams = readData('tracked-teams') || [];
  const idx   = teams.findIndex(t => t.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const { name, shortName } = req.body || {};
  if (name)      teams[idx].name      = name;
  if (shortName) teams[idx].shortName = shortName;
  writeData('tracked-teams', teams);
  res.json(teams[idx]);
});

app.delete('/api/tracked-teams/:id', (req, res) => {
  const teams = readData('tracked-teams') || [];
  const updated = teams.filter(t => t.id !== req.params.id);
  writeData('tracked-teams', updated);
  res.json({ deleted: teams.length - updated.length });
});

// ── Tracked Competitions ───────────────────────────────────────────────────────
app.get('/api/tracked-competitions', (req, res) => {
  res.json(readData('tracked-competitions') || []);
});

app.post('/api/tracked-competitions', express.json(), async (req, res) => {
  const { url } = req.body || {};
  if (!url) return res.status(400).json({ error: 'url required' });
  let tournamentId;
  try {
    const u = new URL(url.startsWith('http') ? url : 'https://' + url);
    const segs = u.pathname.split('/').filter(Boolean);
    const nums = segs.filter(s => /^\d+$/.test(s));
    tournamentId = nums.length ? Number(nums[nums.length - 1]) : null;
  } catch {
    const m = url.match(/(\d{2,})/g);
    if (m) tournamentId = Number(m[m.length - 1]);
  }
  if (!tournamentId) return res.status(400).json({ error: 'Could not parse tournament ID from URL' });
  const comps = readData('tracked-competitions') || [];
  if (comps.find(c => c.tournamentId === tournamentId))
    return res.status(409).json({ error: 'Competition already tracked' });
  try {
    const tData = await fetchSofaScore(`unique-tournament/${tournamentId}`);
    const name  = tData.uniqueTournament?.name || `Tournament ${tournamentId}`;
    const sData = await fetchSofaScore(`unique-tournament/${tournamentId}/seasons`);
    const season = (sData.seasons || [])[0];
    if (!season) return res.status(502).json({ error: 'No seasons found for this tournament' });
    const comp = {
      id: 'c-' + Date.now(),
      tournamentId,
      seasonId: season.id,
      name,
      seasonName: season.year || season.name || String(season.id),
    };
    comps.push(comp);
    writeData('tracked-competitions', comps);
    res.json(comp);
  } catch(e) {
    res.status(502).json({ error: e.message });
  }
});

app.delete('/api/tracked-competitions/:id', (req, res) => {
  const comps   = readData('tracked-competitions') || [];
  const updated = comps.filter(c => c.id !== req.params.id);
  writeData('tracked-competitions', updated);
  res.json({ deleted: comps.length - updated.length });
});

// ── Players-to-Watch saved lists ───────────────────────────────────────────────
// readData returns [] on missing file (truthy!), so we must explicitly coerce to {}
function readPtwLists() {
  const raw = readData('ptw-lists');
  return (raw && !Array.isArray(raw) && typeof raw === 'object') ? raw : {};
}

app.get('/api/ptw-lists', (req, res) => {
  res.json(readPtwLists());
});

app.post('/api/ptw-lists', express.json(), (req, res) => {
  const { name, ids } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name required' });
  const lists = readPtwLists();
  lists[name] = Array.isArray(ids) ? ids : [];
  writeData('ptw-lists', lists);
  res.json({ name, count: lists[name].length });
});

app.delete('/api/ptw-lists/:name', (req, res) => {
  const lists = readPtwLists();
  const name  = decodeURIComponent(req.params.name);
  delete lists[name];
  writeData('ptw-lists', lists);
  res.json({ deleted: name });
});

// ── Sofascore API proxy (avoids CORS 403 on browser-side fetches) ─────────────
// Routes GET /api/sofascore/<path> → https://api.sofascore.com/api/v1/<path>
// Uses the residential proxy (PROXY_URL) when set, to bypass datacenter IP blocks.
app.get('/api/sofascore/*', async (req, res) => {
  const sfPath = req.params[0];
  const qs     = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  const target = `https://api.sofascore.com/api/v1/${sfPath}${qs}`;
  const hdrs   = {
    'User-Agent':      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept':          'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer':         'https://www.sofascore.com/',
    'Origin':          'https://www.sofascore.com',
  };
  try {
    let r;
    const proxyUrl = process.env.PROXY_URL;
    if (proxyUrl) {
      const dispatcher = new ProxyAgent(proxyUrl);
      r = await undiciFetch(target, { dispatcher, headers: hdrs });
    } else {
      r = await fetch(target, { headers: hdrs });
    }
    const body = await r.text();
    res.status(r.status).set('Content-Type', 'application/json').send(body);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Assessment Folders ────────────────────────────────────────────────────────
app.get('/api/assessment-folders', (req, res) => {
  res.json(readData('assessment-folders'));
});

app.post('/api/assessment-folders', express.json(), (req, res) => {
  const { name } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name required' });
  const list = readData('assessment-folders');
  const rec = { id: 'af-' + Date.now(), name, createdAt: today() };
  list.push(rec);
  writeData('assessment-folders', list);
  res.json(rec);
});

app.put('/api/assessment-folders/:id', express.json(), (req, res) => {
  const list = readData('assessment-folders');
  const idx = list.findIndex(x => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body, id: req.params.id };
  writeData('assessment-folders', list);
  res.json(list[idx]);
});

app.delete('/api/assessment-folders/:id', (req, res) => {
  let folders = readData('assessment-folders');
  folders = folders.filter(x => x.id !== req.params.id);
  writeData('assessment-folders', folders);
  // Unlink assessments from deleted folder
  const asses = readData('assessments').map(a =>
    a.folderId === req.params.id ? { ...a, folderId: null } : a
  );
  writeData('assessments', asses);
  res.json({ ok: true });
});

// ── Player Assessments ────────────────────────────────────────────────────────
app.get('/api/assessments', (req, res) => {
  res.json(readData('assessments'));
});

app.get('/api/assessments/:id', (req, res) => {
  const a = readData('assessments').find(x => x.id === req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  res.json(a);
});

app.post('/api/assessments', express.json(), (req, res) => {
  const { playerName, playerDbId, position, positionType, attributes, notes,
          dob, agent, height, mv, folderId } = req.body || {};
  if (!playerName || !position) return res.status(400).json({ error: 'playerName and position required' });
  const list = readData('assessments');
  const rec = {
    id: 'pa-' + Date.now(),
    playerName,
    playerDbId: playerDbId || null,
    playerClub: req.body.playerClub || '',
    dob: dob || '', agent: agent || '', height: height || '', mv: mv || '',
    position,
    positionType: positionType || '',
    folderId: folderId || null,
    attributes: attributes || [],
    notes: notes || '',
    createdAt: today(),
    updatedAt: today(),
  };
  list.push(rec);
  writeData('assessments', list);
  res.json(rec);
});

app.put('/api/assessments/:id', express.json(), (req, res) => {
  const list = readData('assessments');
  const idx = list.findIndex(x => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body, id: req.params.id, updatedAt: today() };
  writeData('assessments', list);
  res.json(list[idx]);
});

app.delete('/api/assessments/:id', (req, res) => {
  const list = readData('assessments');
  const idx = list.findIndex(x => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list.splice(idx, 1);
  writeData('assessments', list);
  res.json({ ok: true });
});

// ── Squad Analyses ─────────────────────────────────────────────────────────────

app.get('/api/squad-analyses', (req, res) => {
  res.json(readData('squad-analyses'));
});

app.post('/api/squad-analyses', express.json(), (req, res) => {
  const { name } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name required' });
  const list = readData('squad-analyses');
  const rec = { id: 'sqan-' + Date.now(), name, clubs: [], createdAt: today(), updatedAt: today() };
  list.push(rec);
  writeData('squad-analyses', list);
  res.json(rec);
});

app.get('/api/squad-analyses/:id', (req, res) => {
  const a = readData('squad-analyses').find(x => x.id === req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  res.json(a);
});

app.put('/api/squad-analyses/:id', express.json(), (req, res) => {
  const list = readData('squad-analyses');
  const idx = list.findIndex(x => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  list[idx] = { ...list[idx], ...req.body, id: req.params.id, clubs: list[idx].clubs, updatedAt: today() };
  writeData('squad-analyses', list);
  res.json(list[idx]);
});

app.delete('/api/squad-analyses/:id', (req, res) => {
  let list = readData('squad-analyses');
  const before = list.length;
  list = list.filter(x => x.id !== req.params.id);
  writeData('squad-analyses', list);
  res.json({ deleted: before - list.length });
});

// Add a club to an analysis (with its merged player list)
app.post('/api/squad-analyses/:id/clubs', express.json(), (req, res) => {
  const list = readData('squad-analyses');
  const idx = list.findIndex(x => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Analysis not found' });
  const { clubName, tmPerfUrl, tmSquadUrl, ssTeamId, ssTournaments, competitions, players } = req.body || {};
  const club = {
    clubId: 'sqclub-' + Date.now(),
    clubName: clubName || 'Unknown',
    tmPerfUrl: tmPerfUrl || '',
    tmSquadUrl: tmSquadUrl || '',
    ssTeamId: ssTeamId || '',
    ssTournaments: ssTournaments || [],   // [{tournamentId, seasonId, label}]
    competitions: competitions || [],    // [{name, url}]
    players: players || [],
    lastRefreshedPerf: '',
    lastRefreshedSS: '',
    addedAt: today(),
  };
  list[idx].clubs.push(club);
  list[idx].updatedAt = today();
  writeData('squad-analyses', list);
  res.json({ ok: true, clubId: club.clubId, club });
});

app.put('/api/squad-analyses/:id/clubs/:clubId', express.json(), (req, res) => {
  const list = readData('squad-analyses');
  const idx = list.findIndex(x => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Analysis not found' });
  const cIdx = list[idx].clubs.findIndex(c => c.clubId === req.params.clubId);
  if (cIdx === -1) return res.status(404).json({ error: 'Club not found' });
  list[idx].clubs[cIdx] = { ...list[idx].clubs[cIdx], ...req.body, clubId: req.params.clubId };
  list[idx].updatedAt = today();
  writeData('squad-analyses', list);
  res.json(list[idx].clubs[cIdx]);
});

app.delete('/api/squad-analyses/:id/clubs/:clubId', (req, res) => {
  const list = readData('squad-analyses');
  const idx = list.findIndex(x => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Analysis not found' });
  const before = list[idx].clubs.length;
  list[idx].clubs = list[idx].clubs.filter(c => c.clubId !== req.params.clubId);
  list[idx].updatedAt = today();
  writeData('squad-analyses', list);
  res.json({ deleted: before - list[idx].clubs.length });
});

// Refresh TM perf stats for a club (re-scrape leistungsdaten)
app.post('/api/squad-analyses/:id/clubs/:clubId/refresh-perf', (req, res) => sqanRefreshPerfHandler(req, res));
// Also called by the weekly refresh engine with a cached/paced fetcher
async function sqanRefreshPerfHandler(req, res, fetchHtml = fetchTmPagePython) {
  const list = readData('squad-analyses');
  const idx = list.findIndex(x => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Analysis not found' });
  const cIdx = list[idx].clubs.findIndex(c => c.clubId === req.params.clubId);
  if (cIdx === -1) return res.status(404).json({ error: 'Club not found' });
  const club = list[idx].clubs[cIdx];

  // Support new multi-competition model or fall back to legacy single tmPerfUrl
  const comps = (club.competitions && club.competitions.length)
    ? club.competitions
    : club.tmPerfUrl ? [{ name: '', url: club.tmPerfUrl }] : [];
  if (!comps.length) return res.status(400).json({ error: 'No performance URL configured for this club.' });

  const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  let totalUpdated = 0;

  try {
    // Fetch all competitions sequentially
    const allCompData = [];
    for (const comp of comps) {
      const html = await fetchHtml(tmSimpleView(comp.url));
      if (html.includes('cf-browser-verification') || html.includes('Just a moment'))
        return res.status(503).json({ error: 'Transfermarkt blocked the request. Try again in a few minutes.' });
      const perfPlayers = parseTmPerf(html);
      if (!perfPlayers.length) continue;
      const perfByTmId = {}, perfByName = {};
      for (const p of perfPlayers) {
        if (p.tmId) perfByTmId[p.tmId] = p;
        const key = norm(p.name);
        if (key.length >= 2) perfByName[key] = p;
      }
      allCompData.push({ name: comp.name, perfByTmId, perfByName, count: perfPlayers.length });
    }
    if (!allCompData.length) return res.status(502).json({ error: 'No players found in any perf page.' });

    // Update each squad player from each competition
    for (const p of club.players) {
      let playerUpdated = false;
      if (!p.compStats) p.compStats = {};
      for (const { name: compName, perfByTmId, perfByName } of allCompData) {
        let perf = null;
        if (p.tmId && perfByTmId[p.tmId]) perf = perfByTmId[p.tmId];
        if (!perf) perf = perfByName[norm(p.name)] || null;
        if (!perf) continue;
        if (compName) {
          // Multi-comp: store per-competition
          p.compStats[compName] = {
            apps:  perf.apps  || '—',
            mins:  perf.mins  || '—',
            goals: (perf.goals !== undefined && perf.goals !== '—') ? perf.goals : '—',
          };
        } else {
          // Legacy single-comp: store flat
          if (perf.apps  && perf.apps  !== '—') p.apps  = perf.apps;
          if (perf.mins  && perf.mins  !== '—') p.mins  = perf.mins;
          if (perf.goals !== undefined && perf.goals !== '—') p.goals = perf.goals;
        }
        playerUpdated = true;
      }
      if (playerUpdated) totalUpdated++;
    }

    club.lastRefreshedPerf = today();
    list[idx].updatedAt = today();
    writeData('squad-analyses', list);
    const totalCount = allCompData.reduce((s, c) => s + c.count, 0);
    res.json({ ok: true, updated: totalUpdated, playerCount: totalCount, competitions: allCompData.length });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}

// Refresh SofaScore ratings per competition
app.post('/api/squad-analyses/:id/clubs/:clubId/refresh-ss', (req, res) => sqanRefreshSsHandler(req, res));
async function sqanRefreshSsHandler(req, res, fetchSs = fetchSofaScore) {
  const list = readData('squad-analyses');
  const idx = list.findIndex(x => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Analysis not found' });
  const cIdx = list[idx].clubs.findIndex(c => c.clubId === req.params.clubId);
  if (cIdx === -1) return res.status(404).json({ error: 'Club not found' });
  const club = list[idx].clubs[cIdx];
  if (!club.ssTeamId || !club.ssTournaments || !club.ssTournaments.length)
    return res.status(400).json({ error: 'ssTeamId and at least one tournament required. Configure SS settings first.' });

  const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const errors = [];
  const ratingsByTournament = {};   // label → { normName → rating }

  for (const t of club.ssTournaments) {
    try {
      await _sleep(600 + Math.random() * 400);
      const data = await fetchSs(
        `team/${club.ssTeamId}/unique-tournament/${t.tournamentId}/season/${t.seasonId}/players/statistics/rating`
      );
      const entries = data.players || data.topPlayers || [];
      const map = {};
      for (const entry of entries) {
        const pName = entry.player?.name || entry.player?.shortName || '';
        const rating = entry.statistics?.rating ?? entry.rating ?? null;
        if (pName && rating != null) map[norm(pName)] = parseFloat(Number(rating).toFixed(2));
      }
      ratingsByTournament[t.label] = map;
    } catch (err) {
      errors.push(`${t.label}: ${err.message}`);
      ratingsByTournament[t.label] = {};
    }
  }

  // Map ratings back to players
  let updated = 0;
  for (const p of club.players) {
    const pNorm  = norm(p.name     || '');
    const pNormF = norm(p.fullName || '');
    if (!p.ssRatings) p.ssRatings = {};
    let total = 0, count = 0;
    for (const t of club.ssTournaments) {
      const map  = ratingsByTournament[t.label] || {};
      const rating = map[pNorm] ?? map[pNormF] ?? null;
      if (rating != null) {
        p.ssRatings[t.label] = rating;
        total += rating;
        count++;
      }
    }
    if (count > 0) {
      p.ssRatingAvg = parseFloat((total / count).toFixed(2));
      updated++;
    }
  }

  club.lastRefreshedSS = today();
  list[idx].updatedAt = today();
  writeData('squad-analyses', list);
  res.json({ ok: true, updated, errors });
}

// ── Squad Analyses ↔ Player Database sync ──────────────────────────────────────
// Bidirectional: SA2 players → Player DB (create/fill blanks) and
//                Player DB fields → SA2 players (fill blanks)
app.post('/api/squad-analyses/:id/sync-player-db', express.json(), (req, res) => {
  const list = readData('squad-analyses');
  const idx  = list.findIndex(a => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const analysis = list[idx];

  const pdb = readData('player_db');

  // Index player_db by tmId (extracted from tmLink or tmUrl field)
  const byTmId = {};
  pdb.forEach((e, i) => {
    const link = e.tmLink || e.tmUrl || '';
    const m = link.match(/\/spieler\/(\d+)/);
    if (m) byTmId[m[1]] = { entry: e, pdbIdx: i };
  });

  // Fields to sync — [sa2Field, pdbField]
  const FIELD_MAP = [
    ['fullName',    'fullName'],
    ['position',    'position'],
    ['foot',        'foot'],
    ['height',      'height'],
    ['dob',         'dob'],
    ['marketValue', 'marketValue'],
    ['club',        'club'],
    ['tmUrl',       'tmLink'],
  ];
  const blank = v => !v || v === '—';

  let created = 0, updatedPdb = 0, updatedSa2 = 0;
  let pdbChanged = false, sa2Changed = false;

  for (const club of analysis.clubs) {
    for (const p of (club.players || [])) {
      if (!p.tmId) continue;

      if (byTmId[p.tmId]) {
        // Player exists in Player DB — bidirectional fill
        const { entry, pdbIdx } = byTmId[p.tmId];
        let pdbDirty = false, sa2Dirty = false;

        for (const [sa2Field, pdbField] of FIELD_MAP) {
          const sa2Val = p[sa2Field];
          const pdbVal = entry[pdbField];
          if (!blank(sa2Val) && blank(pdbVal)) {
            // SA2 has it, PDB doesn't → push to PDB
            pdb[pdbIdx][pdbField] = sa2Val; pdbDirty = true;
          } else if (blank(sa2Val) && !blank(pdbVal)) {
            // PDB has it, SA2 doesn't → pull into SA2
            p[sa2Field] = pdbVal; sa2Dirty = true;
          }
        }
        if (pdbDirty) { updatedPdb++; pdbChanged = true; }
        if (sa2Dirty) { updatedSa2++; sa2Changed = true; }

      } else {
        // Player not in Player DB → create entry from SA2 data
        const newEntry = {
          id:          'pdb-sqan-' + p.tmId,
          name:        p.name        || '',
          fullName:    p.fullName    || '',
          position:    p.position    || '',
          foot:        p.foot        || '',
          height:      p.height      || '',
          dob:         p.dob         || '',
          club:        p.club        || '',
          tmLink:      p.tmUrl       || '',
          marketValue: p.marketValue || '',
          notes:       '',
          source:      'squad-analysis',
          dateAdded:   today(),
        };
        pdb.push(newEntry);
        byTmId[p.tmId] = { entry: newEntry, pdbIdx: pdb.length - 1 };
        created++; pdbChanged = true;
      }
    }
  }

  if (pdbChanged) writeData('player_db', pdb);
  if (sa2Changed) {
    list[idx].updatedAt = today();
    writeData('squad-analyses', list);
  }

  res.json({ created, updatedPdb, updatedSa2, analysisClubs: list[idx].clubs });
});

// ── Start ─────────────────────────────────────────────────────────────────────
// ── Weekly refresh engine (see refresh.js) ──────────────────────────────────
require('./refresh')(app, {
  readData, writeData, fetchTmPagePython, parseTmProfile, parseTmPerf, tmSimpleView,
  fetchSofaScore, sqanRefreshPerfHandler, sqanRefreshSsHandler, TM_BLOCK_SIGNALS: _TM_BLOCK_SIGNALS,
});

app.listen(PORT, () => console.log(`PDP Agency DB running on http://localhost:${PORT}`));
