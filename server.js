// School Quest ออนไลน์ — RPG ตอบคำถามสำหรับห้องเรียน (ครูสร้างโลก / นักเรียนเข้าเล่น)
const http = require('http');
const fs = require('fs');
const path = require('path');
// อ่านค่าจากไฟล์ .env (ถ้ามี) ค่าที่ตั้งไว้ในระบบอยู่แล้วจะใช้ก่อน
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && m[2]) process.env[m[1]] ||= m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch {}
const crypto = require('crypto');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');
const { generateQuestions, aiProvider } = require('./ai');
const store = require('./store');

/* ---------- ข้อมูลเกม ---------- */
// อาชีพ = 8 กลุ่มสาระ ถ้าตรงกับวิชาของมอนสเตอร์ จะตัดตัวเลือกผิดให้ 1 ข้อ
const cls = (subject, job, color) => ({ subject, job, color });
const CLASSES = {
  thai: cls('ภาษาไทย', 'กวี', '#d9534f'),
  math: cls('คณิตศาสตร์', 'จอมคำนวณ', '#3b7dd8'),
  science: cls('วิทยาศาสตร์และเทคโนโลยี', 'นักประดิษฐ์', '#2aa876'),
  social: cls('สังคมศึกษา ศาสนา และวัฒนธรรม', 'ผู้พิทักษ์', '#c9962b'),
  pe: cls('สุขศึกษาและพลศึกษา', 'นักกีฬา', '#e8702a'),
  art: cls('ศิลปะ', 'ศิลปิน', '#a0569c'),
  work: cls('การงานอาชีพ', 'ช่างฝีมือ', '#8a6d4b'),
  lang: cls('ภาษาต่างประเทศ', 'นักการทูต', '#35a7b5')
};
const SHAPES = ['slime', 'bat', 'ghost', 'golem', 'flame', 'sprout'];
// heal=เติมหัวใจ (ใช้แล้วหมด) power=ตีแรงขึ้น heart=หัวใจสูงสุดเพิ่ม time=เวลาตอบเพิ่ม
const ITEM_KINDS = ['heal', 'power', 'heart', 'time'];
const SLOT = { power: 'weapon', heart: 'armor', time: 'charm' };
const TILES = '.,T~#+';
const BLOCK = new Set(['T', '~', '#']);
const MIN_W = 10, MIN_H = 8, MAX_SIDE = 1000;
const MAX_PARTY = 4, MAX_STUDENTS = 80, MAX_QUESTIONS = 2000, MAX_ROOMS = 500;
const MAX_MONSTERS = 3000, MAX_CHESTS = 2000;
const DEFAULTS = { seconds: 10, correct: 10, wrong: 0, speedBonus: false, hearts: 5, showAnswer: true, respawn: 30, combo: false, goal: 0 };

/* ---------- ตรวจข้อมูลจากผู้ใช้ (server ไม่เชื่อ client) ---------- */
const obj = v => v && typeof v === 'object' ? v : {};
const str = (v, n, d = '') => (String(v ?? '').trim().slice(0, n) || d);
const int = (v, min, max, d) => v !== '' && v != null && Number.isFinite(+v) ? Math.max(min, Math.min(max, Math.round(+v))) : d;
const list = (v, n) => Array.isArray(v) ? v.slice(0, n).filter(o => o && typeof o === 'object') : [];
const uid = () => crypto.randomBytes(5).toString('hex');
const safeId = v => /^[\w-]{1,20}$/.test(v) ? v : uid();
const rand = n => Math.floor(Math.random() * n);
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

function cleanQuestion(q) {
  q = obj(q);
  const raw = (Array.isArray(q.choices) ? q.choices : []).slice(0, 4).map(c => str(c, 160));
  const right = raw[int(q.a, 0, 3, 0)];   // ช่องว่างถูกตัดออก โดยเฉลยยังชี้ข้อเดิม
  const choices = raw.filter(Boolean);
  const out = {
    id: safeId(q.id), q: str(q.q, 400), choices, a: right ? choices.indexOf(right) : -1,
    set: str(q.set, 40, 'ทั่วไป'), ok: q.ok === true, time: int(q.time, 0, 300, 0),
    asked: int(q.asked, 0, 1e9, 0), right: int(q.right, 0, 1e9, 0)
  };
  return out.q && choices.length >= 2 && out.a >= 0 ? out : null;
}
const cleanQuestions = v => {
  const seen = new Set();
  return list(v, MAX_QUESTIONS).map(cleanQuestion).filter(Boolean)
    .map(q => { while (seen.has(q.id)) q.id = uid(); seen.add(q.id); return q; });
};
function cleanSettings(s) {
  s = obj(s);
  return {
    seconds: int(s.seconds, 3, 300, DEFAULTS.seconds),
    correct: int(s.correct, 0, 1000, DEFAULTS.correct),
    wrong: int(s.wrong, -1000, 1000, DEFAULTS.wrong),
    speedBonus: s.speedBonus === true,
    hearts: int(s.hearts, 1, 20, DEFAULTS.hearts),
    showAnswer: s.showAnswer !== false,
    respawn: int(s.respawn, 5, 3600, DEFAULTS.respawn),
    combo: s.combo === true,
    goal: int(s.goal, 0, 100000, 0)
  };
}
const cleanItems = v => list(v, 100).map(i => ({
  id: safeId(i.id), name: str(i.name, 24, 'ไอเท็ม'),
  kind: ITEM_KINDS.includes(i.kind) ? i.kind : 'heal', power: int(i.power, 1, 99, 1)
}));
const cleanTypes = (v, itemIds) => list(v, 100).map(m => ({
  id: safeId(m.id), name: str(m.name, 24, 'มอนสเตอร์'),
  shape: SHAPES.includes(m.shape) ? m.shape : 'slime',
  color: /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : '#66cc66',
  subject: Object.hasOwn(CLASSES, m.subject) ? m.subject : 'thai',
  hits: int(m.hits, 1, 100, 3), damage: int(m.damage, 0, 20, 1), exp: int(m.exp, 0, 9999, 20),
  set: str(m.set, 40), drop: itemIds.has(m.drop) ? m.drop : '', dropRate: int(m.dropRate, 0, 100, 30)
}));

function cleanWorld(raw) {
  raw = obj(raw);
  const rows = Array.isArray(raw.tiles) ? raw.tiles : [];
  const w = int(raw.w ?? String(rows[0] || '').length, MIN_W, MAX_SIDE, 40);
  const h = int(raw.h ?? rows.length, MIN_H, MAX_SIDE, 30);
  const tiles = Array.from({ length: h }, (_, y) =>
    String(rows[y] || '').slice(0, w).replace(/[^.,T~#+]/g, '.').padEnd(w, '.'));
  const items = cleanItems(raw.items);
  const world = { w, h, tiles, items, monsterTypes: cleanTypes(raw.monsterTypes, new Set(items.map(i => i.id))) };
  cleanObjects(world, raw);
  return world;
}
// จุดเกิด มอนสเตอร์ หีบ ต้องอยู่ในแผนที่และอ้างอิงของที่มีจริง
function cleanObjects(world, raw) {
  const pos = o => ({ x: int(o?.x, 0, world.w - 1, 1), y: int(o?.y, 0, world.h - 1, 1) });
  const inside = o => Number.isInteger(o.x) && Number.isInteger(o.y) && o.x >= 0 && o.y >= 0 && o.x < world.w && o.y < world.h;
  if ('spawn' in raw) world.spawn = pos(raw.spawn);
  if ('monsters' in raw) {
    const types = new Set(world.monsterTypes.map(m => m.id));
    world.monsters = list(raw.monsters, MAX_MONSTERS).filter(m => types.has(m.type) && inside(m))
      .map(m => ({ id: safeId(m.id), type: m.type, count: int(m.count, 1, 4, 1), x: m.x, y: m.y }));
  }
  if ('chests' in raw) {
    const items = new Set(world.items.map(i => i.id));
    world.chests = list(raw.chests, MAX_CHESTS).filter(c => items.has(c.item) && inside(c))
      .map(c => ({ id: safeId(c.id), item: c.item, x: c.x, y: c.y }));
  }
  world.spawn ||= pos();
  world.monsters ||= [];
  world.chests ||= [];
}

// รับไฟล์โลกเวอร์ชันเก่า (24×18, ต่อสู้แบบ HP/MP, คำถามอยู่ในมอนสเตอร์)
function upgrade(data) {
  data = obj(data);
  if (data.world) return data;
  const old = data;
  if (!Array.isArray(old.tiles)) return {};
  const questions = [];
  const monsterTypes = list(old.monsterTypes, 100).map(m => {
    const set = str(m.name, 40, 'ทั่วไป');
    const qs = list(m.questions, 200);
    for (const q of qs) questions.push({ ...q, id: uid(), set, ok: true });
    return { ...m, hits: m.hits ?? int(m.hp / 20, 1, 10, 3), set: m.set ?? (qs.length ? set : '') };
  });
  const kinds = { mana: 'time', revive: 'heal', weapon: 'power', armor: 'heart' };
  const items = list(old.items, 100).map(i => ({ ...i, kind: kinds[i.kind] || i.kind, power: i.kind === 'mana' ? 3 : int(i.power / 20, 1, 5, 1) }));
  return { world: { ...old, monsterTypes, items }, questions };
}

function sampleData() {
  const W = 40, H = 30;
  const g = Array.from({ length: H }, () => Array(W).fill('.'));
  for (let x = 0; x < W; x++) g[15][x] = ',';
  for (let y = 0; y < H; y++) g[y][20] = ',';
  for (let y = 5; y < 11; y++) for (let x = 27; x < 34; x++) g[y][x] = '~';
  for (const [x, y] of [[5, 4], [6, 4], [5, 5], [7, 21], [8, 21], [33, 22], [34, 22], [34, 23], [13, 8], [14, 8]]) g[y][x] = 'T';
  g[17][22] = '+';
  const q = (set, question, choices, a) => ({ id: uid(), set, q: question, choices, a, ok: true });
  return {
    world: cleanWorld({
      w: W, h: H, tiles: g.map(r => r.join('')), spawn: { x: 20, y: 15 },
      items: [
        { id: 'potion', name: 'ยาเติมหัวใจ', kind: 'heal', power: 2 },
        { id: 'ruler', name: 'ไม้บรรทัดเหล็ก', kind: 'power', power: 1 },
        { id: 'watch', name: 'นาฬิกาวิเศษ', kind: 'time', power: 3 },
        { id: 'shield', name: 'โล่ไม้', kind: 'heart', power: 2 }
      ],
      monsterTypes: [
        { id: 'slime', name: 'สไลม์ตัวเลข', shape: 'slime', color: '#5ac8fa', subject: 'math', hits: 2, exp: 20, set: 'คณิตศาสตร์', drop: 'potion', dropRate: 50 },
        { id: 'bat', name: 'ค้างคาวคำผิด', shape: 'bat', color: '#b070e0', subject: 'thai', hits: 2, exp: 22, set: 'ภาษาไทย', drop: 'watch', dropRate: 30 },
        { id: 'golem', name: 'โกเลมหินผา', shape: 'golem', color: '#a89a8a', subject: 'science', hits: 4, exp: 70, set: 'วิทยาศาสตร์', drop: 'potion', dropRate: 80 }
      ],
      monsters: [
        { type: 'slime', x: 14, y: 15, count: 1 }, { type: 'slime', x: 17, y: 11, count: 2 },
        { type: 'bat', x: 26, y: 15, count: 2 }, { type: 'bat', x: 20, y: 21, count: 1 },
        { type: 'golem', x: 36, y: 4, count: 1 }
      ],
      chests: [{ item: 'ruler', x: 3, y: 3 }, { item: 'shield', x: 22, y: 15 }, { item: 'potion', x: 35, y: 26 }]
    }),
    questions: cleanQuestions([
      q('คณิตศาสตร์', '7 × 8 เท่ากับเท่าไร', ['54', '56', '58', '64'], 1),
      q('คณิตศาสตร์', 'ครึ่งหนึ่งของ 90 คือ', ['40', '45', '50', '55'], 1),
      q('คณิตศาสตร์', 'รูปสามเหลี่ยมมีมุมภายในรวมกี่องศา', ['90', '180', '270', '360'], 1),
      q('ภาษาไทย', 'คำใดสะกดถูก', ['อนุญาต', 'อนุญาติ', 'อณุญาต', 'อนุยาต'], 0),
      q('ภาษาไทย', 'คำใดเป็นคำนาม', ['วิ่ง', 'สวย', 'โรงเรียน', 'อย่างเร็ว'], 2),
      q('วิทยาศาสตร์', 'พืชใช้ก๊าซใดในการสังเคราะห์ด้วยแสง', ['ออกซิเจน', 'คาร์บอนไดออกไซด์', 'ไนโตรเจน', 'ฮีเลียม'], 1),
      q('วิทยาศาสตร์', 'น้ำเดือดที่กี่องศาเซลเซียส (ระดับน้ำทะเล)', ['50', '75', '100', '150'], 2)
    ]),
    settings: { ...DEFAULTS }
  };
}

// แผนที่สุ่ม: หญ้า ป่า บ่อน้ำ ถนนตาราง มอนสเตอร์ และหีบ ตามขนาดพื้นที่
function randomMap(world, w, h) {
  const g = Array.from({ length: h }, () => Array(w).fill('.'));
  const area = w * h;
  const blob = (t, r) => {
    const cx = rand(w), cy = rand(h);
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++)
      if (x >= 0 && y >= 0 && x < w && y < h && Math.hypot(x - cx, y - cy) <= r - Math.random()) g[y][x] = t;
  };
  for (let i = 0; i < area / 90; i++) blob('T', 1 + rand(3));
  for (let i = 0; i < area / 700; i++) blob('~', 2 + rand(4));
  const sx = w >> 1, sy = h >> 1;
  for (let x = 0; x < w; x++) g[sy][x] = ',';
  for (let y = 0; y < h; y++) g[y][sx] = ',';
  for (let y = sy % 30; y < h; y += 30) for (let x = 0; x < w; x++) g[y][x] = ',';
  for (let x = sx % 40; x < w; x += 40) for (let y = 0; y < h; y++) g[y][x] = ',';
  const used = new Set([`${sx},${sy}`]);
  const free = () => {
    for (let i = 0; i < 60; i++) {
      const x = rand(w), y = rand(h);
      if (!BLOCK.has(g[y][x]) && !used.has(`${x},${y}`) && Math.hypot(x - sx, y - sy) > 4) { used.add(`${x},${y}`); return { x, y }; }
    }
    return null;
  };
  for (let i = 0; i < area / 1500 + 1; i++) { const p = free(); if (p) g[p.y][p.x] = '+'; }
  const scatter = (n, max, make) => {
    const out = [];
    for (let i = 0; i < Math.min(n, max); i++) { const p = free(); if (p) out.push({ id: uid(), ...p, ...make() }); }
    return out;
  };
  const pick = a => a[rand(a.length)];
  return {
    ...world, w, h, tiles: g.map(r => r.join('')), spawn: { x: sx, y: sy },
    monsters: world.monsterTypes.length ? scatter(Math.ceil(area / 180), MAX_MONSTERS, () => ({ type: pick(world.monsterTypes).id, count: 1 + rand(2) })) : [],
    chests: world.items.length ? scatter(Math.ceil(area / 700), MAX_CHESTS, () => ({ item: pick(world.items).id })) : []
  };
}

/* ---------- ห้องเรียน ---------- */
const rooms = new Map();
const send = (ws, o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
const online = r => [...r.students.values()].filter(s => s.ws);
const toStudents = (r, o) => { for (const s of online(r)) send(s.ws, o); };
const toRoom = (r, o) => { toStudents(r, o); send(r.teacher, o); };
const log = (r, text) => toRoom(r, { t: 'chat', text });
const touch = r => store.dirty(r.code, () => serialize(r));

function newCode() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let c; do { c = Array.from({ length: 5 }, () => A[rand(A.length)]).join(''); } while (rooms.has(c));
  return c;
}

// ข้อมูลนักเรียนที่ต้องเก็บถาวร
const SAVED = ['id', 'name', 'token', 'cls', 'look', 'level', 'xp', 'inv', 'weapon', 'armor', 'charm', 'correct', 'asked', 'score', 'streak', 'hearts', 'x', 'y'];
const serialize = r => ({
  code: r.code, key: r.key, pin: r.pin, nextId: r.nextId, public: r.public, title: r.title, world: r.world, questions: r.questions, settings: r.settings,
  students: [...r.students.values()].map(s => ({ ...Object.fromEntries(SAVED.map(k => [k, s[k]])), opened: [...s.opened] }))
});
const runtime = () => ({ ws: null, battle: null, epoch: 0, nextMove: 0, nextChat: 0, safeUntil: 0, seen: new Map() });
function makeRoom(d) {
  const r = {
    code: d.code, key: d.key, pin: d.pin, nextId: d.nextId || 1, teacher: null, public: d.public === true, title: str(d.title, 40),
    world: cleanWorld(d.world), questions: cleanQuestions(d.questions), settings: cleanSettings(d.settings),
    students: new Map((d.students || []).map(s => [s.name, { ...s, opened: new Set(s.opened), ...runtime() }])),
    live: new Map(), monDirty: true, lastPlayers: '', pinFails: [], aiCalls: [], aiBusy: false
  };
  rooms.set(r.code, r);
  return r;
}
const walkable = (w, x, y) => x >= 0 && y >= 0 && x < w.w && y < w.h && !BLOCK.has(w.tiles[y][x]);
// สิ่งที่ส่งให้นักเรียนไม่มีคำถาม
const worldFor = r => ({ t: 'world', world: r.world });

function liveOf(r, id) {
  let l = r.live.get(id);
  if (!l) r.live.set(id, l = { respawn: 0, battle: null });
  return l;
}
const visibleMonsters = r => {
  const now = Date.now();
  return r.world.monsters.filter(m => now >= (r.live.get(m.id)?.respawn || 0))
    .map(m => ({ id: m.id, type: m.type, x: m.x, y: m.y, count: m.count, busy: !!r.live.get(m.id)?.battle }));
};

// หลังครูแก้โลก: ดึงนักเรียนออกจากจุดที่เดินไม่ได้ และปิดฉากสู้ของมอนสเตอร์ที่ถูกลบ
function worldChanged(r) {
  const ids = new Set(r.world.monsters.map(m => m.id));
  for (const [id, l] of r.live) if (!ids.has(id)) { if (l.battle) endBattle(l.battle, 'gone'); r.live.delete(id); }
  for (const s of r.students.values()) if (!walkable(r.world, s.x, s.y)) { Object.assign(s, r.world.spawn); correct(s); }
  r.monDirty = true;
}

/* ---------- นักเรียน ---------- */
const maxHearts = (r, s) => r.settings.hearts + (s.armor?.power || 0);
function sendMe(r, s) {
  r.boardDirty = true;
  if (!s.ws) return;
  send(s.ws, { t: 'me', id: s.id, name: s.name, cls: s.cls, level: s.level, xp: s.xp, need: s.level * 50,
    hearts: s.hearts, max: maxHearts(r, s), score: s.score, correct: s.correct, asked: s.asked,
    inv: s.inv, weapon: s.weapon, armor: s.armor, charm: s.charm, opened: [...s.opened] });
}
function give(s, item) {
  const have = s.inv.find(i => i.id === item.id && i.kind === item.kind && i.power === item.power);
  if (have) have.n++; else s.inv.push({ ...item, n: 1 });
}
const consume = (s, it) => { if (--it.n <= 0) s.inv.splice(s.inv.indexOf(it), 1); };
function useItem(r, s, index) {
  const it = s.inv[index];
  if (!it) return;
  if (it.kind === 'heal') {
    if (s.hearts >= maxHearts(r, s)) return send(s.ws, { t: 'toast', text: 'หัวใจเต็มอยู่แล้ว' });
    s.hearts = Math.min(maxHearts(r, s), s.hearts + it.power);
    consume(s, it);
  } else if (SLOT[it.kind] && !s.battle) {
    const slot = SLOT[it.kind], old = s[slot];
    s[slot] = { id: it.id, name: it.name, kind: it.kind, power: it.power };
    consume(s, it);
    if (old) give(s, old);
    s.hearts = Math.min(s.hearts, maxHearts(r, s));
  }
  sendMe(r, s);
  if (s.battle) showBattle(s.battle);
  touch(r);
}

// หน้าตาตัวละคร เก็บเป็นตัวเลขตัวเลือกเท่านั้น
const LOOK = { skin: 5, hair: 5, hairColor: 6, outfit: 8, hat: 5 };
const cleanLook = v => Object.fromEntries(Object.entries(LOOK).map(([k, n]) => [k, int(obj(v)[k], 0, n - 1, 0)]));

function unequip(r, s, slot) {
  if (!Object.values(SLOT).includes(slot) || !s[slot] || s.battle) return;
  give(s, s[slot]);
  s[slot] = null;
  s.hearts = Math.min(s.hearts, maxHearts(r, s));
  sendMe(r, s);
  touch(r);
}

/* ---------- ต่อสู้ = ตอบคำถามให้ทันเพื่อ "แพรี่" การโจมตี ----------
   นักเรียนแต่ละคนได้คำถามและจับเวลาของตัวเอง ไม่ต้องรอเพื่อน แต่ช่วยกันลดพลังมอนสเตอร์ตัวเดียวกัน */
const pool = (r, type) => {
  const ok = r.questions.filter(q => q.ok);
  const own = type.set ? ok.filter(q => q.set === type.set) : ok;
  return own.length ? own : ok;
};
const battleView = b => ({
  t: 'battle', name: b.type.name, shape: b.type.shape, color: b.type.color, count: b.mon.count, hp: b.hp, max: b.max,
  heroes: b.heroes.map(h => ({ id: h.id, name: h.name, cls: h.cls, look: h.look, hearts: h.hearts, max: maxHearts(b.r, h) }))
});
const showBattle = b => { const v = battleView(b); for (const h of b.heroes) send(h.ws, v); };

function startBattle(r, mon, s) {
  const type = r.world.monsterTypes.find(t => t.id === mon.type);
  if (!type) return;
  if (!pool(r, type).length) {
    s.safeUntil = Date.now() + 4000;
    return send(s.ws, { t: 'toast', text: 'ครูยังไม่ได้ใส่คำถาม จึงยังสู้ไม่ได้' });
  }
  const b = { r, mon, type, hp: type.hits * mon.count, max: type.hits * mon.count, heroes: [], done: false };
  liveOf(r, mon.id).battle = b;
  r.monDirty = true;
  joinBattle(b, s);
}
function joinBattle(b, s) {
  s.battle = b; s.turn = null; s.seq = s.seq || 0;
  b.heroes.push(s);
  showBattle(b);
  s.wait = setTimeout(() => ask(s), 1500);
  report(b.r);
}

function ask(s) {
  const b = s.battle;
  if (!b || b.done) return;
  const r = b.r, qs = pool(r, b.type);
  if (!qs.length) return leaveBattle(s);
  // ข้อที่ยังไม่เคยเจอหรือเจอน้อยที่สุดมาก่อน
  const least = Math.min(...qs.map(q => s.seen.get(q.id) || 0));
  const fresh = qs.filter(q => (s.seen.get(q.id) || 0) === least);
  const q = fresh[rand(fresh.length)];
  s.seen.set(q.id, least + 1);
  let order = shuffle(q.choices.map((_, i) => i));
  if (s.cls === b.type.subject && order.length > 2) order.splice(order.findIndex(i => i !== q.a), 1);
  const seconds = (q.time || r.settings.seconds) + (s.charm?.power || 0);
  const seq = ++s.seq;
  s.turn = {
    seq, q: structuredClone(q), order, seconds, ends: Date.now() + seconds * 1000,
    timer: setTimeout(() => judge(s, -1), seconds * 1000 + 1200)   // เผื่อเน็ตช้าเล็กน้อย
  };
  send(s.ws, { t: 'q', seq, q: q.q, choices: order.map(i => q.choices[i]), seconds });
}

const classCorrect = r => [...r.students.values()].reduce((a, s) => a + s.correct, 0);
const board = r => ({ t: 'board', goal: r.settings.goal, done: classCorrect(r),
  top: [...r.students.values()].sort((a, b) => b.score - a.score || b.correct - a.correct).slice(0, 10)
    .map(s => ({ id: s.id, name: s.name, score: s.score, streak: s.streak || 0 })) });

// บันทึกผลหนึ่งข้อ คืนค่าคะแนนที่ได้/เสีย
function record(r, s, turn, ok) {
  const set = r.settings;
  let points = ok ? set.correct : set.wrong;
  if (ok && set.speedBonus) points += Math.round(set.correct * 0.5 * Math.max(0, turn.ends - Date.now()) / (turn.seconds * 1000));
  // คอมโบ: ตอบถูกติดกันตั้งแต่ข้อที่ 3 ได้เพิ่มครึ่งหนึ่ง
  s.streak = ok ? (s.streak || 0) + 1 : 0;
  if (ok && set.combo && s.streak >= 3) points += Math.round(set.correct * 0.5);
  const before = s.score;
  s.score = Math.max(0, s.score + points);
  s.asked++; if (ok) s.correct++;
  const q = r.questions.find(x => x.id === turn.q.id);
  if (q) { q.asked++; if (ok) q.right++; }
  r.boardDirty = true;
  if (ok && set.goal && classCorrect(r) === set.goal) log(r, `🎉 ทั้งห้องตอบถูกครบ ${set.goal} ข้อแล้ว เก่งมาก!`);
  return s.score - before;
}

function judge(s, choice) {
  const b = s.battle, turn = s.turn;
  if (!b || b.done || !turn) return;
  clearTimeout(turn.timer);
  s.turn = null;
  const r = b.r, ok = turn.order[choice] === turn.q.a;
  const points = record(r, s, turn, ok);
  const damage = ok ? 1 + (s.weapon?.power || 0) : 0;
  if (ok) b.hp = Math.max(0, b.hp - damage);
  else s.hearts = Math.max(0, s.hearts - b.type.damage);
  send(s.ws, {
    t: 'feedback', ok, timeout: choice < 0, points, damage, lost: ok ? 0 : b.type.damage,
    picked: choice, streak: r.settings.combo ? s.streak : 0, right: r.settings.showAnswer ? turn.order.indexOf(turn.q.a) : -1
  });
  sendMe(r, s);
  showBattle(b);
  touch(r);
  if (b.hp <= 0) return win(b);
  if (s.hearts <= 0) {
    s.hearts = maxHearts(r, s);
    Object.assign(s, r.world.spawn); correct(s);
    send(s.ws, { t: 'chat', text: 'หัวใจหมด กลับไปจุดเริ่มต้น แล้วลองใหม่นะ' });
    return leaveBattle(s, 'lose');
  }
  s.wait = setTimeout(() => ask(s), ok ? 1400 : 2800);
  report(r);
}

function win(b) {
  const r = b.r, total = b.type.exp * b.mon.count;
  const drop = r.world.items.find(i => i.id === b.type.drop);
  for (const h of b.heroes) {
    h.xp += total;
    const lines = [`ได้ ${total} EXP`];
    while (h.xp >= h.level * 50 && h.level < 99) { h.xp -= h.level * 50; h.level++; h.hearts = maxHearts(r, h); lines.push(`⭐ เลเวล ${h.level}!`); }
    if (drop && Math.random() * 100 < b.type.dropRate) { give(h, drop); lines.push(`🎁 ได้ ${drop.name}`); }
    send(h.ws, { t: 'chat', text: `🏆 ชนะ ${b.type.name}! ${lines.join(' · ')}` });
  }
  liveOf(r, b.mon.id).respawn = Date.now() + r.settings.respawn * 1000;
  endBattle(b, 'win');
}
function leaveBattle(s, reason = 'left') {
  const b = s.battle;
  if (!b) return;
  clearTimeout(s.wait);
  clearTimeout(s.turn?.timer);
  s.turn = null; s.battle = null; s.safeUntil = Date.now() + 4000;
  b.heroes.splice(b.heroes.indexOf(s), 1);
  send(s.ws, { t: 'battleEnd', reason });
  sendMe(b.r, s);
  if (!b.heroes.length && !b.done) endBattle(b, 'empty');
  else showBattle(b);
  report(b.r);
}
function endBattle(b, reason) {
  if (b.done) return;
  b.done = true;
  const l = b.r.live.get(b.mon.id);
  if (l?.battle === b) l.battle = null;
  for (const h of [...b.heroes]) leaveBattle(h, reason);
  b.r.monDirty = true;
  report(b.r);
  touch(b.r);
}
function flee(s) {
  const b = s.battle;
  if (!b) return;
  // หนีตอนมีคำถามค้าง นับว่าตอบไม่ได้ กันการเลือกหนีเฉพาะข้อยาก
  if (s.turn) { record(b.r, s, s.turn, false); touch(b.r); }
  leaveBattle(s, 'flee');
}

/* ---------- การเดินบนแผนที่ (8 ทิศ) ---------- */
const STEP_MS = 130;
const correct = s => send(s.ws, { t: 'pos', x: s.x, y: s.y, e: ++s.epoch });
function move(r, s, m) {
  if (m.e !== s.epoch) return;   // คำสั่งเก่าก่อนถูกดึงกลับ
  const now = Date.now(), x = m.x, y = m.y, dx = x - s.x, dy = y - s.y, w = r.world;
  const ok = !s.battle && Number.isInteger(x) && Number.isInteger(y)
    && Math.max(Math.abs(dx), Math.abs(dy)) === 1 && walkable(w, x, y)
    && (!dx || !dy || (walkable(w, s.x + dx, s.y) && walkable(w, s.x, s.y + dy)))   // ห้ามลอดมุมกำแพง
    && s.nextMove - now < 450;   // เผื่อแพ็กเก็ตมาเป็นกระจุก แต่เร่งความเร็วไม่ได้
  if (!ok) return correct(s);
  s.nextMove = Math.max(s.nextMove, now) + STEP_MS * Math.hypot(dx, dy) * 0.95;
  s.x = x; s.y = y;
  if (w.tiles[y][x] === '+' && s.hearts < maxHearts(r, s)) { s.hearts = maxHearts(r, s); sendMe(r, s); touch(r); }
  const chest = w.chests.find(c => c.x === x && c.y === y && !s.opened.has(c.id));
  if (chest) {
    const item = w.items.find(i => i.id === chest.item);
    if (item) {
      s.opened.add(chest.id); give(s, item); sendMe(r, s); touch(r);
      send(s.ws, { t: 'chat', text: `🎁 เปิดหีบ ได้ ${item.name}` });
    }
  }
  if (now < s.safeUntil) return;
  const mon = w.monsters.find(m => m.x === x && m.y === y && now >= (r.live.get(m.id)?.respawn || 0));
  if (!mon) return;
  const b = r.live.get(mon.id)?.battle;
  if (!b) startBattle(r, mon, s);
  else if (b.heroes.length < MAX_PARTY) { joinBattle(b, s); log(r, `⚔️ ${s.name} เข้าช่วยต่อสู้`); }
}

function report(r) {
  r.boardDirty = true;
  if (!r.teacher) return;
  send(r.teacher, { t: 'report',
    students: [...r.students.values()].map(s => ({ id: s.id, name: s.name, cls: s.cls, level: s.level,
      score: s.score, correct: s.correct, asked: s.asked, online: !!s.ws, battle: !!s.battle })),
    qstats: r.questions.filter(q => q.asked).map(q => ({ id: q.id, asked: q.asked, right: q.right })) });
}

/* ---------- ชุมชน: ห้องสาธารณะทุกคนเห็น ห้องส่วนตัวเห็นเฉพาะคนที่เข้าได้ ---------- */
const card = r => ({ code: r.code, title: r.title || 'ห้อง ' + r.code, size: `${r.world.w}×${r.world.h}`,
  questions: r.questions.filter(q => q.ok).length, online: online(r).length });
function community(mine) {
  const pub = [...rooms.values()].filter(r => r.public).map(card).sort((a, b) => b.online - a.online).slice(0, 100);
  const own = new Map();
  for (const m of list(mine, 30)) {
    const r = rooms.get(str(m.code, 8).toUpperCase());
    if (!r || r.public) continue;
    const s = r.students.get(str(m.name, 12));
    if (m.key && same(m.key, r.key)) own.set(r.code, { ...card(r), teacher: true });
    else if (s?.token && same(m.token || '', s.token) && !own.has(r.code)) own.set(r.code, { ...card(r), name: s.name });
  }
  return { t: 'community', pub, own: [...own.values()] };
}

/* ---------- คำสั่งของครู ---------- */
const sendTeacher = (r, extra) => send(r.teacher, {
  t: 'teacher', code: r.code, key: r.key, pin: r.pin, world: r.world, questions: r.questions, settings: r.settings, public: r.public, title: r.title, ...extra
});
const sendQuestions = r => send(r.teacher, { t: 'questions', questions: r.questions });
function broadcastWorld(r, toSpawn) {
  send(r.teacher, worldFor(r));
  toStudents(r, worldFor(r));
  worldChanged(r);
  // แผนที่ใหม่ทั้งผืน: พาทุกคนไปจุดเริ่มต้น
  if (toSpawn) for (const s of r.students.values()) { leaveBattle(s); Object.assign(s, r.world.spawn); correct(s); }
  for (const s of online(r)) sendMe(r, s);
}

const teacherOps = {
  share(r, m) {
    r.public = m.public === true;
    r.title = str(m.title, 40);
    toStudents(r, { t: 'share', public: r.public });
  },
  // ทาพื้น: cells = [x, y, ช่อง, x, y, ช่อง, ...]
  paint(r, m) {
    const c = Array.isArray(m.cells) ? m.cells.slice(0, 30000) : [], w = r.world, done = [];
    for (let i = 0; i + 2 < c.length; i += 3) {
      const [x, y, t] = [c[i], c[i + 1], c[i + 2]];
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= w.w || y >= w.h) continue;
      if (typeof t !== 'string' || t.length !== 1 || !TILES.includes(t)) continue;
      if (w.tiles[y][x] === t) continue;
      w.tiles[y] = w.tiles[y].slice(0, x) + t + w.tiles[y].slice(x + 1);
      done.push(x, y, t);
    }
    if (!done.length) return;
    worldChanged(r);
    toStudents(r, { t: 'paint', cells: done });
  },
  objects(r, m) {
    const part = Object.fromEntries(['spawn', 'monsters', 'chests'].filter(k => k in m).map(k => [k, m[k]]));
    cleanObjects(r.world, part);
    worldChanged(r);
    toStudents(r, { t: 'objects', ...Object.fromEntries(Object.keys(part).map(k => [k, r.world[k]])) });
  },
  defs(r, m) {
    const w = r.world;
    if (m.items) w.items = cleanItems(m.items);
    w.monsterTypes = cleanTypes(m.monsterTypes || w.monsterTypes, new Set(w.items.map(i => i.id)));
    cleanObjects(w, { monsters: w.monsters, chests: w.chests });
    worldChanged(r);
    toStudents(r, worldFor(r));
  },
  resize(r, m) {
    const w = r.world;
    r.world = cleanWorld({ ...w, w: int(m.w, MIN_W, MAX_SIDE, w.w), h: int(m.h, MIN_H, MAX_SIDE, w.h) });
    broadcastWorld(r);
  },
  random(r, m) {
    r.world = cleanWorld(randomMap(r.world, int(m.w, MIN_W, MAX_SIDE, r.world.w), int(m.h, MIN_H, MAX_SIDE, r.world.h)));
    r.live.forEach(l => l.battle && endBattle(l.battle, 'gone'));
    r.live.clear();
    broadcastWorld(r, true);
  },
  settings(r, m) {
    r.settings = cleanSettings(m.settings);
    for (const s of r.students.values()) { s.hearts = Math.min(s.hearts, maxHearts(r, s)); sendMe(r, s); }
  },
  qsave(r, m) {
    for (const raw of list(m.questions, 200)) {
      const i = r.questions.findIndex(q => q.id === raw.id);
      const q = cleanQuestion(raw);
      if (!q) continue;
      if (i >= 0) r.questions[i] = { ...q, asked: r.questions[i].asked, right: r.questions[i].right };
      else if (r.questions.length < MAX_QUESTIONS) r.questions.push(q);
    }
    sendQuestions(r);
  },
  qok(r, m) {
    const ids = new Set(Array.isArray(m.ids) ? m.ids : []);
    for (const q of r.questions) if (ids.has(q.id)) q.ok = m.ok === true;
    sendQuestions(r);
  },
  qdel(r, m) {
    const ids = new Set(Array.isArray(m.ids) ? m.ids : []);
    r.questions = r.questions.filter(q => !ids.has(q.id));
    sendQuestions(r);
  },
  import(r, m) {
    const d = upgrade(m.data);
    if (!d.world) return send(r.teacher, { t: 'toast', text: 'ไฟล์นี้ไม่ใช่ไฟล์เกม School Quest' });
    r.world = cleanWorld(d.world);
    if (d.questions) r.questions = cleanQuestions(d.questions);
    if (d.settings) r.settings = cleanSettings(d.settings);
    broadcastWorld(r, true);
    sendTeacher(r, { reload: true });
  },
  // ให้นักเรียนที่เปลี่ยนเครื่องเข้าด้วยชื่อเดิมได้
  unlock(r, m) {
    const s = [...r.students.values()].find(s => s.id === m.id);
    if (!s) return;
    s.token = null;
    send(r.teacher, { t: 'toast', text: `ให้ ${s.name} พิมพ์ชื่อเดิมเข้าจากเครื่องใหม่ได้เลย` });
  },
  remove(r, m) {
    const s = [...r.students.values()].find(s => s.id === m.id);
    if (!s) return;
    leaveBattle(s);
    r.students.delete(s.name);
    s.ws?.close(4001);
    report(r);
  },
  resetScores(r) {
    for (const s of r.students.values()) { s.score = 0; s.correct = 0; s.asked = 0; sendMe(r, s); }
    for (const q of r.questions) { q.asked = 0; q.right = 0; }
    report(r);
  }
};

/* ---------- เครือข่าย ---------- */
const PASSCODE = process.env.TEACHER_PASSCODE || '';
const MAX_UPLOAD = 28 * 1024 * 1024;   // ไฟล์รวมประมาณ 20 MB หลังแปลงเป็น base64
const json = (res, status, o) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ครูอัปโหลดไฟล์ → AI สร้างคำถาม (ยังไม่ใช้ในเกมจนกว่าครูจะกด "ใช้ได้")
async function apiQuestions(req, res) {
  const r = rooms.get(str(req.headers['x-room'], 8).toUpperCase());
  if (!r || !same(req.headers['x-key'] || '', r.key)) return json(res, 403, { error: 'ไม่มีสิทธิ์ในห้องนี้ ลองเข้าห้องครูใหม่' });
  if (!aiProvider()) return json(res, 400, { error: 'server นี้ยังไม่ได้ตั้งค่า AI ให้ใช้วิธี "คัดลอกคำสั่งไปถาม AI" แทน' });
  r.aiCalls = r.aiCalls.filter(t => Date.now() - t < 86400e3);
  if (r.aiBusy) return json(res, 429, { error: 'AI กำลังสร้างคำถามอยู่ รอสักครู่' });
  if (r.aiCalls.length >= 40) return json(res, 429, { error: 'วันนี้ใช้ AI ครบ 40 ครั้งแล้ว ลองใหม่พรุ่งนี้' });
  r.aiBusy = true;
  try {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_UPLOAD) return json(res, 413, { error: 'ไฟล์ใหญ่เกินไป (รวมกันไม่เกิน 20 MB)' });
      chunks.push(c);
    }
    const body = obj(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    r.aiCalls.push(Date.now());
    const made = await generateQuestions({
      files: list(body.files, 5), text: str(body.text, 30000), count: int(body.count, 1, 50, 10), level: str(body.level, 40)
    });
    const set = str(body.set, 40, 'ทั่วไป');
    const added = cleanQuestions(made.map(q => ({ ...obj(q), id: uid(), set, ok: false }))).slice(0, MAX_QUESTIONS - r.questions.length);
    if (!added.length) return json(res, 502, { error: 'AI ไม่ได้ส่งคำถามที่ใช้ได้กลับมา ลองกดใหม่อีกครั้ง' });
    r.questions.push(...added);
    sendQuestions(r);
    touch(r);
    json(res, 200, { added: added.length });
  } catch (e) {
    console.error('AI:', e.message);
    json(res, 502, { error: e.userMessage || 'สร้างคำถามไม่สำเร็จ ลองใหม่อีกครั้ง' });
  } finally {
    r.aiBusy = false;
  }
}

const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/api/questions') return void apiQuestions(req, res).catch(e => { console.error(e); res.destroy(); });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
});
const wss = new WebSocketServer({ server, maxPayload: 6 * 1024 * 1024, perMessageDeflate: { threshold: 4096 } });

wss.on('connection', ws => {
  let room = null, me = null, isTeacher = false, count = 0;
  const limiter = setInterval(() => count = 0, 1000);
  ws.on('error', () => {});
  send(ws, { t: 'hello', classes: CLASSES, shapes: SHAPES, ai: aiProvider(), needPass: !!PASSCODE, db: store.status(),
    // Render ลบไฟล์ในเครื่องทุกครั้งที่อัปเดต ถ้าไม่มีดิสก์ถาวรหรือคลาวด์ ต้องเตือนครู
    risky: !!process.env.RENDER && !process.env.DATA_DIR && store.kind() === 'file' });

  const becomeTeacher = r => {
    room = r; isTeacher = true;
    if (r.teacher && r.teacher !== ws) r.teacher.close(4000);
    r.teacher = ws;
    sendTeacher(r, { reload: true });
    send(ws, { t: 'monsters', monsters: visibleMonsters(r) });
    report(r);
  };
  const fail = (text, extra) => send(ws, { t: 'error', text, ...extra });

  function handle(msg) {
    if (msg.t === 'ping') return send(ws, { t: 'pong', at: Number(msg.at), db: store.status() });
    if (!room) {
      if (msg.t === 'create') {
        if (PASSCODE && !same(msg.passcode || '', PASSCODE)) return fail('รหัสผ่านสำหรับสร้างห้องไม่ถูกต้อง');
        if (rooms.size >= MAX_ROOMS) return fail('server มีห้องเต็มแล้ว ให้ลบห้องเก่าก่อน');
        const sample = sampleData();
        const old = msg.world ? upgrade(msg.world) : {};
        const r = makeRoom({ code: newCode(), key: crypto.randomBytes(16).toString('hex'), pin: String(crypto.randomInt(1e6)).padStart(6, '0'),
          world: old.world || sample.world, questions: old.questions || sample.questions, settings: sample.settings });
        touch(r);
        return becomeTeacher(r);
      }
      if (msg.t === 'community') return send(ws, community(msg.mine));
      const r = rooms.get(str(msg.code, 8).toUpperCase());
      if (msg.t === 'resume') {
        if (!r || !same(msg.key || '', r.key)) return fail('ไม่พบห้องเดิม', { gone: true });
        return becomeTeacher(r);
      }
      if (msg.t === 'login') {
        if (!r) return fail('ไม่พบรหัสห้องนี้');
        r.pinFails = r.pinFails.filter(t => Date.now() - t < 600e3);
        if (r.pinFails.length >= 8) return fail('ใส่รหัสครูผิดหลายครั้ง รอ 10 นาที');
        if (!same(str(msg.pin, 10), r.pin)) { r.pinFails.push(Date.now()); return fail('รหัสครูไม่ถูกต้อง'); }
        return becomeTeacher(r);
      }
      if (msg.t !== 'join') return;
      if (!r) return fail('ไม่พบรหัสห้องนี้');
      const name = str(msg.name, 12);
      if (!name) return fail('ใส่ชื่อก่อน');
      let s = r.students.get(name);
      if (s && s.token && s.token !== msg.token) return fail('ชื่อนี้มีคนใช้แล้ว ถ้าเป็นชื่อของคุณ ให้ครูกด "เปลี่ยนเครื่อง"');
      if (!s) {
        if (r.students.size >= MAX_STUDENTS) return fail(`ห้องเต็ม (${MAX_STUDENTS} คน)`);
        s = { id: r.nextId++, name, cls: Object.hasOwn(CLASSES, msg.cls) ? msg.cls : 'thai', level: 1, xp: 0, inv: [],
          weapon: null, armor: null, charm: null, opened: new Set(), correct: 0, asked: 0, score: 0, streak: 0,
          hearts: r.settings.hearts, ...r.world.spawn, ...runtime() };
        const potion = r.world.items.find(i => i.kind === 'heal');
        if (potion) give(s, potion);
        r.students.set(name, s);
      }
      s.token ||= crypto.randomBytes(12).toString('hex');
      if (msg.look || !s.look) s.look = cleanLook(msg.look);
      if (s.ws) { leaveBattle(s); s.ws.close(4000); }
      room = r; me = s; s.ws = ws;
      if (!walkable(r.world, s.x, s.y)) Object.assign(s, r.world.spawn);
      send(ws, { t: 'joined', public: r.public, id: s.id, token: s.token, code: r.code, world: r.world, x: s.x, y: s.y, e: s.epoch });
      sendMe(r, s);
      send(ws, { t: 'monsters', monsters: visibleMonsters(r) });
      r.lastPlayers = '';
      log(r, `➡️ ${s.name} (${CLASSES[s.cls].job}) เข้าห้อง`);
      touch(r);
      return report(r);
    }

    if (msg.t === 'chat') {
      const who = isTeacher ? '👩‍🏫 ครู' : me.name, text = str(msg.text, 100);
      if (!text || (me && Date.now() < me.nextChat)) return;
      if (me) me.nextChat = Date.now() + 800;
      if (!isTeacher && room.public) return send(ws, { t: 'toast', text: 'ห้องสาธารณะปิดแชตผู้เล่น เพื่อความปลอดภัย' });
      return log(room, `${who}: ${text}`);
    }
    if (isTeacher) {
      if (room.teacher !== ws) return;
      if (msg.t === 'export') return send(ws, { t: 'export', data: { version: 2, world: room.world, questions: room.questions, settings: room.settings } });
      if (msg.t === 'deleteRoom') {
        const r = room;
        rooms.delete(r.code);
        store.remove(r.code);
        for (const s of online(r)) { clearTimeout(s.wait); clearTimeout(s.turn?.timer); s.ws.close(4001); }
        return send(ws, { t: 'deleted' });
      }
      if (Object.hasOwn(teacherOps, msg.t)) {
        teacherOps[msg.t](room, msg);
        touch(room);
        send(ws, { t: 'saved' });
      }
      return;
    }
    if (me.ws !== ws || room.students.get(me.name) !== me) return;
    if (msg.t === 'move') move(room, me, msg);
    if (msg.t === 'look') { me.look = cleanLook(msg.look); room.lastPlayers = ''; touch(room); }
    if (msg.t === 'answer' && me.turn && msg.seq === me.turn.seq) judge(me, msg.i);
    if (msg.t === 'flee') flee(me);
    if (msg.t === 'use') useItem(room, me, msg.item);
    if (msg.t === 'unequip') unequip(room, me, msg.slot);
  }

  ws.on('message', raw => {
    if (++count > 80) return;
    if (!isTeacher && raw.length > 4096 && !(room === null && raw.length < MAX_UPLOAD)) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    try { handle(msg); } catch (e) { console.error(e); }
  });

  ws.on('close', () => {
    clearInterval(limiter);
    if (!room || rooms.get(room.code) !== room) return;
    if (isTeacher) { if (room.teacher === ws) room.teacher = null; return; }   // ห้องยังอยู่ นักเรียนเล่นต่อได้
    if (me.ws !== ws) return;
    me.ws = null;
    flee(me);
    room.lastPlayers = '';
    log(room, `⬅️ ${me.name} ออกจากห้อง`);
    touch(room);
    report(room);
  });
});

// ส่งตำแหน่งเฉพาะตอนมีอะไรเปลี่ยน
const fast = (ws, data) => ws && ws.readyState === 1 && (ws.bufferedAmount < 65536 ? (ws.send(data), true) : false);
setInterval(() => {
  for (const r of rooms.values()) {
    const targets = [r.teacher, ...online(r).map(s => s.ws)].filter(Boolean);
    if (!targets.length) continue;
    const players = JSON.stringify({ t: 'players', players: online(r).map(s => ({ id: s.id, name: s.name, cls: s.cls, look: s.look, x: s.x, y: s.y, busy: !!s.battle })) });
    if (players !== r.lastPlayers) {
      r.lastPlayers = players;
      for (const ws of targets) if (!fast(ws, players)) r.lastPlayers = '';
    }
    if (r.boardDirty) {
      r.boardDirty = false;
      const data = JSON.stringify(board(r));
      for (const ws of targets) if (!fast(ws, data)) r.boardDirty = true;
    }
    if (r.monDirty) {
      r.monDirty = false;
      const data = JSON.stringify({ t: 'monsters', monsters: visibleMonsters(r) });
      for (const ws of targets) if (!fast(ws, data)) r.monDirty = true;
    }
  }
}, 40);
// มอนสเตอร์เกิดใหม่
setInterval(() => {
  const now = Date.now();
  for (const r of rooms.values())
    for (const l of r.live.values()) if (l.respawn && now >= l.respawn) { l.respawn = 0; r.monDirty = true; }
}, 500);

/* ---------- เริ่มทำงาน: โหลดห้องเดิมกลับมา (ไม่มีการลบห้องอัตโนมัติ) ---------- */
(async () => {
  for (const d of await store.loadAll()) if (d?.code && d.key && d.pin) makeRoom(d);
  const port = process.env.PORT || 8080;
  server.listen(port, () => console.log(`เปิดเกมที่ http://localhost:${port} · ห้องเดิม ${rooms.size} ห้อง · เก็บข้อมูลที่ ${store.kind()} · AI: ${aiProvider() || 'ยังไม่ตั้งค่า'}`));
})().catch(e => { console.error('โหลดข้อมูลห้องไม่สำเร็จ:', e.message); process.exit(1); });

for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, async () => { await store.flush(); process.exit(0); });
