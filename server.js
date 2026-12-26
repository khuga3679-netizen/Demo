// School Quest ออนไลน์ — RPG เทิร์นเบสสำหรับห้องเรียน (ครูสร้างโลก / นักเรียนเข้าเล่น)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

/* ---------- ข้อมูลเกม ---------- */
// อาชีพ = 8 กลุ่มสาระการเรียนรู้ (หลักสูตรแกนกลาง พ.ศ. 2551)
// ชนิดทักษะ: hit=ตีเดี่ยว all=ตีทุกตัว heal=ฟื้นเพื่อน healall=ฟื้นทั้งทีม shield=กันทั้งทีม
//            buff=เพิ่มพลังโจมตีทีม weak=ลดพลังศัตรู break=ตีและลดป้องกัน revive=ชุบชีวิต
const sk = (name, kind, mp, power, lv = 1) => ({ name, kind, mp, power, lv });
const CLASSES = {
  thai:    { subject: 'ภาษาไทย', job: 'กวี', color: '#d9534f', hp: 90, mp: 40, atk: 12, def: 6, spd: 9,
             skills: [sk('บทกลอนปลอบใจ', 'heal', 6, 35), sk('คำคมกึกก้อง', 'all', 12, 1.0, 3)] },
  math:    { subject: 'คณิตศาสตร์', job: 'จอมคำนวณ', color: '#3b7dd8', hp: 80, mp: 45, atk: 15, def: 5, spd: 10,
             skills: [sk('สูตรทะลวง', 'hit', 6, 1.9), sk('อนุกรมถล่ม', 'all', 14, 1.3, 3)] },
  science: { subject: 'วิทยาศาสตร์และเทคโนโลยี', job: 'นักประดิษฐ์', color: '#2aa876', hp: 85, mp: 45, atk: 13, def: 6, spd: 10,
             skills: [sk('ปฏิกิริยาระเบิด', 'all', 9, 1.0), sk('เลเซอร์ทดลอง', 'hit', 12, 2.3, 3)] },
  social:  { subject: 'สังคมศึกษา ศาสนา และวัฒนธรรม', job: 'ผู้พิทักษ์', color: '#c9962b', hp: 115, mp: 30, atk: 12, def: 10, spd: 7,
             skills: [sk('ปราการสามัคคี', 'shield', 7, 0.5), sk('สมาธิฟื้นใจ', 'healall', 14, 28, 3)] },
  pe:      { subject: 'สุขศึกษาและพลศึกษา', job: 'นักกีฬา', color: '#e8702a', hp: 125, mp: 24, atk: 16, def: 7, spd: 12,
             skills: [sk('หมัดต่อเนื่อง', 'hit', 5, 1.7), sk('ปฐมพยาบาล', 'revive', 12, 0.4, 3)] },
  art:     { subject: 'ศิลปะ', job: 'ศิลปิน', color: '#a0569c', hp: 85, mp: 45, atk: 12, def: 6, spd: 11,
             skills: [sk('จังหวะปลุกใจ', 'buff', 7, 1.35), sk('สีสันลวงตา', 'weak', 10, 0.6, 3)] },
  work:    { subject: 'การงานอาชีพ', job: 'ช่างฝีมือ', color: '#8a6d4b', hp: 105, mp: 30, atk: 14, def: 8, spd: 8,
             skills: [sk('ค้อนเจาะเกราะ', 'break', 6, 1.4), sk('ครัวสนาม', 'healall', 13, 30, 3)] },
  lang:    { subject: 'ภาษาต่างประเทศ', job: 'นักการทูต', color: '#35a7b5', hp: 90, mp: 38, atk: 13, def: 6, spd: 13,
             skills: [sk('เจรจาต่อรอง', 'weak', 7, 0.6), sk('พจนาพายุ', 'all', 13, 1.2, 3)] }
};
const SHAPES = ['slime', 'bat', 'ghost', 'golem', 'flame', 'sprout'];
const ITEM_KINDS = ['heal', 'mana', 'revive', 'weapon', 'armor'];
const BLOCK = new Set(['T', '~', '#']);
const MAP_W = 24, MAP_H = 18, MAX_PARTY = 4, TURN_MS = 45000;

/* ---------- ตรวจข้อมูลจากผู้ใช้ (server ไม่เชื่อ client) ---------- */
const str = (v, n, d = '') => (String(v ?? '').trim().slice(0, n) || d);
const int = (v, min, max, d) => Number.isFinite(+v) ? Math.max(min, Math.min(max, Math.round(+v))) : d;
const list = (v, n) => Array.isArray(v) ? v.slice(0, n).filter(o => o && typeof o === 'object') : [];
const uid = () => crypto.randomBytes(5).toString('hex');
const safeId = v => /^[\w-]{1,20}$/.test(v) ? v : uid();
const rand = n => Math.floor(Math.random() * n);

const IMG = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/, MAX_IMG = 60000;
const SKINS = ['.', ',', 'T', '~', '#', '+', 'chest'];
function cleanWorld(raw) {
  raw = raw && typeof raw === 'object' ? raw : {};
  const assets = list(raw.assets, 40)
    .filter(a => typeof a.data === 'string' && a.data.length <= MAX_IMG && IMG.test(a.data))
    .map(a => ({ id: safeId(a.id), name: str(a.name, 24, 'รูป'), block: !!a.block, data: a.data }));
  const assetIds = new Set(assets.map(a => a.id));
  const skins = {};
  for (const k of SKINS) if (assetIds.has(raw.skins?.[k])) skins[k] = raw.skins[k];
  const games = list(raw.games, 10).map(g => ({
    id: safeId(g.id), name: str(g.name, 24, 'เกม'), code: String(g.code ?? '').slice(0, 8000)
  }));
  const gameIds = new Set(games.map(g => g.id));
  const rows = Array.isArray(raw.tiles) ? raw.tiles : [];
  const tiles = Array.from({ length: MAP_H }, (_, y) => Array.from({ length: MAP_W }, (_, x) => {
    const c = String(rows[y] || '')[x];
    return '.,T~#+'.includes(c) && c ? c : '.';
  }).join(''));
  const pos = o => ({ x: int(o?.x, 0, MAP_W - 1, 1), y: int(o?.y, 0, MAP_H - 1, 1) });
  const items = list(raw.items, 40).map(i => ({
    id: safeId(i.id), name: str(i.name, 24, 'ไอเท็ม'),
    kind: ITEM_KINDS.includes(i.kind) ? i.kind : 'heal', power: int(i.power, 1, 999, 30)
  }));
  const itemIds = new Set(items.map(i => i.id));
  const monsterTypes = list(raw.monsterTypes, 40).map(m => ({
    id: safeId(m.id), name: str(m.name, 24, 'มอนสเตอร์'),
    shape: SHAPES.includes(m.shape) ? m.shape : 'slime',
    color: /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : '#66cc66',
    img: assetIds.has(m.img) ? m.img : '',
    subject: CLASSES.hasOwnProperty(m.subject) ? m.subject : 'thai',
    hp: int(m.hp, 1, 9999, 40), atk: int(m.atk, 1, 999, 10), def: int(m.def, 0, 999, 3),
    spd: int(m.spd, 1, 99, 8), exp: int(m.exp, 0, 9999, 20),
    drop: itemIds.has(m.drop) ? m.drop : '', dropRate: int(m.dropRate, 0, 100, 30),
    questions: list(m.questions, 30).map(q => {
      const raw = (Array.isArray(q.choices) ? q.choices : []).slice(0, 4).map(c => str(c, 80));
      const right = raw[int(q.a, 0, 3, 0)];   // ช่องว่างถูกตัดออก โดยเฉลยยังชี้ข้อเดิม
      const choices = raw.filter(Boolean);
      return { q: str(q.q, 200), choices, a: right ? choices.indexOf(right) : -1 };
    }).filter(q => q.q && q.choices.length >= 2 && q.a >= 0)
  }));
  const typeIds = new Set(monsterTypes.map(m => m.id));
  return {
    tiles, spawn: pos(raw.spawn), items, monsterTypes, assets, skins, games,
    decor: list(raw.decor, 150).filter(d => assetIds.has(d.asset)).map(d => ({ id: safeId(d.id), asset: d.asset, ...pos(d) })),
    stations: list(raw.stations, 20).filter(t => gameIds.has(t.game)).map(t => ({ id: safeId(t.id), game: t.game, ...pos(t) })),
    monsters: list(raw.monsters, 80).filter(m => typeIds.has(m.type))
      .map(m => ({ id: safeId(m.id), type: m.type, count: int(m.count, 1, 4, 1), ...pos(m) })),
    chests: list(raw.chests, 60).filter(c => itemIds.has(c.item))
      .map(c => ({ id: safeId(c.id), item: c.item, ...pos(c) }))
  };
}

const SAMPLE_GAME = `# เกมรับดาว: กด ◀ ▶ (หรือลูกศร) ขยับตะกร้า
import random

x, star_x, star_y = 240, 100, 0
score, time_left = 0, 30

def update(dt, keys):
    global x, star_x, star_y, score, time_left
    if 'left' in keys: x -= 300 * dt
    if 'right' in keys: x += 300 * dt
    x = max(30, min(WIDTH - 30, x))
    star_y += 160 * dt
    if star_y > 320:
        if abs(star_x - x) < 45: score += 1
        star_x, star_y = random.randint(20, WIDTH - 20), 0
    time_left -= dt
    if time_left <= 0:
        finish(score)

def draw(screen):
    screen.clear('#102040')
    screen.circle(star_x, star_y, 12, 'gold')
    screen.rect(x - 35, 320, 70, 20, 'orange')
    screen.text(f'คะแนน {score}   เวลา {int(time_left)}', 240, 30)
`;

function sampleWorld() {
  const g = Array.from({ length: MAP_H }, (_, y) => Array.from({ length: MAP_W }, (_, x) =>
    x === 0 || y === 0 || x === MAP_W - 1 || y === MAP_H - 1 ? 'T' : '.'));
  for (let x = 1; x < MAP_W - 1; x++) g[9][x] = ',';
  for (let y = 2; y < 16; y++) g[y][11] = ',';
  for (let y = 3; y < 7; y++) for (let x = 15; x < 20; x++) g[y][x] = '~';
  for (const [x, y] of [[5, 4], [6, 4], [5, 5], [7, 13], [8, 13], [18, 13], [19, 13], [19, 14]]) g[y][x] = 'T';
  g[11][13] = '+';
  const q = (question, choices, a) => ({ q: question, choices, a });
  return cleanWorld({
    games: [{ id: 'stars', name: 'รับดาว', code: SAMPLE_GAME }],
    stations: [{ id: 'st1', game: 'stars', x: 13, y: 8 }],
    tiles: g.map(r => r.join('')), spawn: { x: 11, y: 9 },
    items: [
      { id: 'potion', name: 'ยาฟื้นพลัง', kind: 'heal', power: 40 },
      { id: 'ether', name: 'น้ำค้างปัญญา', kind: 'mana', power: 20 },
      { id: 'feather', name: 'ขนนกคืนชีพ', kind: 'revive', power: 50 },
      { id: 'ruler', name: 'ไม้บรรทัดเหล็ก', kind: 'weapon', power: 5 }
    ],
    monsterTypes: [
      { id: 'slime', name: 'สไลม์ตัวเลข', shape: 'slime', color: '#5ac8fa', subject: 'math', hp: 45, atk: 11, def: 2, spd: 6, exp: 20, drop: 'potion', dropRate: 50,
        questions: [q('7 × 8 เท่ากับเท่าไร', ['54', '56', '58', '64'], 1), q('ครึ่งหนึ่งของ 90 คือ', ['40', '45', '50', '55'], 1), q('รูปสามเหลี่ยมมีมุมภายในรวมกี่องศา', ['90', '180', '270', '360'], 1)] },
      { id: 'bat', name: 'ค้างคาวคำผิด', shape: 'bat', color: '#b070e0', subject: 'thai', hp: 38, atk: 12, def: 2, spd: 13, exp: 22, drop: 'ether', dropRate: 40,
        questions: [q('คำใดสะกดถูก', ['อนุญาต', 'อนุญาติ', 'อณุญาต', 'อนุยาต'], 0), q('คำใดเป็นคำนาม', ['วิ่ง', 'สวย', 'โรงเรียน', 'อย่างเร็ว'], 2)] },
      { id: 'golem', name: 'โกเลมหินผา', shape: 'golem', color: '#a89a8a', subject: 'science', hp: 110, atk: 16, def: 6, spd: 4, exp: 70, drop: 'feather', dropRate: 80,
        questions: [q('พืชใช้ก๊าซใดในการสังเคราะห์ด้วยแสง', ['ออกซิเจน', 'คาร์บอนไดออกไซด์', 'ไนโตรเจน', 'ฮีเลียม'], 1), q('น้ำเดือดที่กี่องศาเซลเซียส (ระดับน้ำทะเล)', ['50', '75', '100', '150'], 2)] }
    ],
    monsters: [
      { type: 'slime', x: 5, y: 9, count: 1 }, { type: 'slime', x: 8, y: 6, count: 2 },
      { type: 'bat', x: 16, y: 9, count: 2 }, { type: 'bat', x: 11, y: 14, count: 1 },
      { type: 'golem', x: 21, y: 3, count: 1 }
    ],
    chests: [{ item: 'ruler', x: 3, y: 3 }, { item: 'potion', x: 20, y: 15 }]
  });
}

/* ---------- ห้องเรียน ---------- */
const rooms = new Map();
const send = (ws, o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
const online = r => [...r.students.values()].filter(s => s.ws);
function sendAssets(ws, world) {
  ws.sent ||= new Set();
  const list = world.assets.filter(a => !ws.sent.has(a.id));
  if (!list.length) return;
  list.forEach(a => ws.sent.add(a.id));
  send(ws, { t: 'assets', list: list.map(a => ({ id: a.id, data: a.data })) });
}
const toRoom = (r, o) => { for (const s of online(r)) send(s.ws, o); send(r.teacher, o); };
const log = (r, text) => toRoom(r, { t: 'chat', text });

function newCode() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let c; do { c = Array.from({ length: 5 }, () => A[rand(A.length)]).join(''); } while (rooms.has(c));
  return c;
}
const walkable = (w, x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H && !BLOCK.has(w.tiles[y][x])
  && !w.decor.some(d => d.x === x && d.y === y && w.assets.find(a => a.id === d.asset)?.block);

function setWorld(r, world) {
  r.world = world;
  const old = new Map((r.monsters || []).map(m => [m.id, m]));
  r.monsters = world.monsters.map(m => {
    const o = old.get(m.id);
    return { ...m, respawn: o ? o.respawn : 0, battle: o ? o.battle : null };
  });
  for (const s of r.students.values()) if (!walkable(world, s.x, s.y)) { Object.assign(s, world.spawn); correct(s); }
  r.last = '';
}
// นักเรียนไม่ได้รับคำถาม/เฉลย
const publicWorld = w => ({
  tiles: w.tiles, spawn: w.spawn, items: w.items, chests: w.chests,
  skins: w.skins, decor: w.decor, games: w.games, stations: w.stations,
  assets: w.assets.map(({ data, ...a }) => a),
  monsterTypes: w.monsterTypes.map(({ questions, ...m }) => m)
});

/* ---------- นักเรียน ---------- */
function stats(s) {
  const c = CLASSES[s.cls], n = s.level - 1;
  return {
    maxHp: c.hp + n * 12, maxMp: c.mp + n * 5,
    atk: c.atk + n * 3 + (s.weapon?.power || 0),
    def: c.def + n * 2 + (s.armor?.power || 0), spd: c.spd + n
  };
}
const fullHeal = s => { const st = stats(s); s.hp = st.maxHp; s.mp = st.maxMp; };
function sendMe(s) {
  send(s.ws, { t: 'me', id: s.id, name: s.name, cls: s.cls, level: s.level, xp: s.xp, need: s.level * 50,
    hp: s.hp, mp: s.mp, ...stats(s), inv: s.inv, weapon: s.weapon, armor: s.armor,
    opened: [...s.opened], correct: s.correct, asked: s.asked,
    skills: CLASSES[s.cls].skills.filter(k => s.level >= k.lv) });
}
function give(s, item) {
  const have = s.inv.find(i => i.id === item.id && i.kind === item.kind && i.power === item.power);
  if (have) have.n++; else s.inv.push({ ...item, n: 1 });
}
const consume = (s, it) => { if (--it.n <= 0) s.inv.splice(s.inv.indexOf(it), 1); };
function applyItem(s, it) {   // คืนข้อความถ้าใช้สำเร็จ
  const st = stats(s);
  if (it.kind === 'heal' && s.hp > 0) { s.hp = Math.min(st.maxHp, s.hp + it.power); return `ฟื้น HP ${it.power}`; }
  if (it.kind === 'mana' && s.hp > 0) { s.mp = Math.min(st.maxMp, s.mp + it.power); return `ฟื้น MP ${it.power}`; }
  if (it.kind === 'revive' && s.hp <= 0) { s.hp = Math.min(st.maxHp, it.power); return 'ฟื้นคืนชีพ'; }
  return null;
}

/* ---------- ต่อสู้แบบเทิร์น (สไตล์ JRPG ยุคแรก) ---------- */
function startBattle(r, mon, s) {
  const type = r.world.monsterTypes.find(t => t.id === mon.type);
  if (!type) return;
  const b = {
    id: uid(), r, mon, type: structuredClone(type), heroes: [], turn: 0, phase: 'choose', timer: null, deadline: 0,
    enemies: Array.from({ length: mon.count }, (_, i) => ({
      name: type.name + (mon.count > 1 ? ' ' + 'ABCD'[i] : ''), hp: type.hp, max: type.hp, atk: type.atk, def: type.def, weak: 0
    }))
  };
  mon.battle = b;
  joinBattle(b, s);
  nextTurn(b);
}
function joinBattle(b, s) {
  s.battle = b; s.cmd = null; s.pending = null; s.shield = 0; s.buff = 0; s.buffMul = 1; s.shieldMul = 1;
  b.heroes.push(s);
}
function battleView(b) {
  return {
    t: 'battle', phase: b.phase, turn: b.turn, seconds: Math.max(0, Math.round((b.deadline - Date.now()) / 1000)),
    shape: b.type.shape, color: b.type.color, img: b.type.img, subject: b.type.subject,
    enemies: b.enemies.map(e => ({ name: e.name, hp: e.hp, max: e.max })),
    heroes: b.heroes.map(h => ({ id: h.id, name: h.name, cls: h.cls, hp: h.hp, max: stats(h).maxHp, mp: h.mp, ready: !!h.cmd }))
  };
}
const showBattle = (b, extra) => { for (const h of b.heroes) { send(h.ws, { ...battleView(b), ...extra }); sendMe(h); } };

function nextTurn(b) {
  clearTimeout(b.timer);
  b.turn++; b.phase = 'choose'; b.deadline = Date.now() + TURN_MS;
  for (const h of b.heroes) { h.cmd = null; h.pending = null; }
  b.timer = setTimeout(() => resolve(b), TURN_MS);
  showBattle(b);
}
function checkReady(b) {
  if (b.phase !== 'choose') return;
  if (b.heroes.every(h => h.hp <= 0 || h.cmd || !h.ws)) resolve(b); else showBattle(b);
}

function command(s, m) {
  const b = s.battle;
  if (!b || b.phase !== 'choose' || s.cmd || s.pending || s.hp <= 0) return;
  const cmd = { c: m.c, target: int(m.target, 0, 7, 0) };
  if (m.c === 'skill') {
    const k = CLASSES[s.cls].skills[m.skill];
    if (!k || s.level < k.lv || s.mp < k.mp) return send(s.ws, { t: 'chat', text: 'MP ไม่พอหรือยังใช้ทักษะนี้ไม่ได้' });
    cmd.skill = k;
  } else if (m.c === 'item') {
    cmd.item = s.inv[m.item];
    if (!cmd.item || !['heal', 'mana', 'revive'].includes(cmd.item.kind)) return;
  } else if (!['attack', 'defend', 'run'].includes(m.c)) return;

  // โจมตีหรือใช้ทักษะต้องตอบคำถามก่อน (ถ้าครูใส่คำถามไว้)
  const qs = b.type.questions;
  if ((cmd.c === 'attack' || cmd.c === 'skill') && qs.length) {
    const q = qs[rand(qs.length)];
    let order = q.choices.map((_, i) => i).sort(() => Math.random() - 0.5);
    // อาชีพตรงกับวิชาของมอนสเตอร์ ตัดตัวเลือกผิดออกหนึ่งข้อ
    if (s.cls === b.type.subject && order.length > 2) order.splice(order.findIndex(i => i !== q.a), 1);
    s.pending = { cmd, q, order };
    return send(s.ws, { t: 'question', q: q.q, choices: order.map(i => q.choices[i]) });
  }
  s.cmd = cmd;
  checkReady(b);
}
function answer(s, i) {
  const b = s.battle, p = s.pending;
  if (!b || !p || b.phase !== 'choose') return;
  const ok = p.order[i] === p.q.a;
  s.pending = null; s.asked++; if (ok) s.correct++;
  s.cmd = { ...p.cmd, mult: ok ? 1.5 : 0.5 };
  send(s.ws, { t: 'result', ok, answer: p.q.choices[p.q.a] });
  report(b.r);
  checkReady(b);
}

function resolve(b) {
  if (b.phase !== 'choose') return;
  clearTimeout(b.timer);
  b.phase = 'anim';
  const ev = [], aliveE = () => b.enemies.filter(e => e.hp > 0), aliveH = () => b.heroes.filter(h => h.hp > 0);
  for (const h of b.heroes) if (!h.cmd) h.cmd = { c: 'defend' };
  const actors = [
    ...b.heroes.map(h => ({ h, spd: stats(h).spd + Math.random() * 4 })),
    ...b.enemies.map(e => ({ e, spd: b.type.spd + Math.random() * 4 }))
  ].sort((x, y) => y.spd - x.spd);
  // ป้องกันและเกราะมีผลตั้งแต่ต้นเทิร์น
  for (const h of b.heroes) h.guard = h.cmd.c === 'defend';

  const hit = (h, e, i, power, mult) => {
    const subject = h.cls === b.type.subject ? 1.25 : 1;
    const atk = stats(h).atk * (h.buff >= b.turn ? h.buffMul : 1);
    const dmg = Math.max(1, Math.round((atk * power - e.def) * mult * subject * (0.9 + Math.random() * 0.2)));
    e.hp = Math.max(0, e.hp - dmg);
    ev.push({ side: 'e', i, n: -dmg });
    if (!e.hp) ev.push({ text: `${e.name} พ่ายแพ้` });
  };
  const target = want => { const i = b.enemies[want]?.hp > 0 ? want : b.enemies.findIndex(e => e.hp > 0); return [b.enemies[i], i]; };
  const heal = (t, n) => { t.hp = Math.min(stats(t).maxHp, t.hp + n); ev.push({ side: 'h', id: t.id, n }); };

  for (const a of actors) {
    if (!aliveE().length || !aliveH().length) break;
    if (a.e) {
      if (a.e.hp <= 0) continue;
      const pool = aliveH(), t = pool[rand(pool.length)];
      const weak = a.e.weak >= b.turn ? a.e.weakMul : 1;
      let dmg = Math.max(1, Math.round((a.e.atk * weak - stats(t).def / 2) * (0.9 + Math.random() * 0.2)));
      if (t.guard) dmg = Math.ceil(dmg / 2);
      if (t.shield >= b.turn) dmg = Math.ceil(dmg * t.shieldMul);
      t.hp = Math.max(0, t.hp - dmg);
      ev.push({ text: `${a.e.name} โจมตี ${t.name}` }, { side: 'h', id: t.id, n: -dmg });
      if (!t.hp) ev.push({ text: `${t.name} หมดแรง` });
      continue;
    }
    const h = a.h, c = h.cmd, mult = c.mult ?? 1;
    if (h.hp <= 0 || !b.heroes.includes(h)) continue;
    if (c.c === 'defend') ev.push({ text: `${h.name} ตั้งท่าป้องกัน` });
    else if (c.c === 'run') {
      if (Math.random() < 0.65) {
        ev.push({ text: `${h.name} หนีสำเร็จ` });
        leaveBattle(h);
      } else ev.push({ text: `${h.name} หนีไม่พ้น` });
    } else if (c.c === 'attack') {
      const [e, i] = target(c.target);
      ev.push({ text: `${h.name} โจมตี${c.mult > 1 ? ' (ตอบถูก!)' : c.mult < 1 ? ' (ตอบผิด)' : ''}`, actor: h.id });
      hit(h, e, i, 1, mult);
    } else if (c.c === 'item') {
      if (!h.inv.includes(c.item)) continue;
      const t = c.item.kind === 'revive' ? b.heroes.find(x => x.hp <= 0) : h;
      const done = t && applyItem(t, c.item);
      if (done) { consume(h, c.item); ev.push({ text: `${h.name} ใช้ ${c.item.name} → ${t.name} ${done}`, actor: h.id }); }
      else ev.push({ text: `${c.item.name} ยังไม่มีผล` });
    } else {
      const k = c.skill;
      if (h.mp < k.mp) continue;
      h.mp -= k.mp;
      ev.push({ text: `${h.name} ใช้ ${k.name}${c.mult > 1 ? ' (ตอบถูก!)' : c.mult < 1 ? ' (ตอบผิด)' : ''}`, actor: h.id });
      const amount = Math.round((k.power + h.level * 4) * mult);
      if (k.kind === 'hit' || k.kind === 'break') {
        const [e, i] = target(c.target);
        if (k.kind === 'break') e.def = Math.floor(e.def / 2);
        hit(h, e, i, k.power, mult);
      } else if (k.kind === 'all') b.enemies.forEach((e, i) => e.hp > 0 && hit(h, e, i, k.power, mult));
      else if (k.kind === 'heal') heal(aliveH().sort((x, y) => x.hp / stats(x).maxHp - y.hp / stats(y).maxHp)[0], amount);
      else if (k.kind === 'healall') aliveH().forEach(t => heal(t, amount));
      // ตอบผิด ผลของทักษะสนับสนุนจะสั้นและอ่อนลง
      else if (k.kind === 'shield') aliveH().forEach(t => { t.shield = b.turn + (mult < 1 ? 0 : 2); t.shieldMul = k.power; });
      else if (k.kind === 'buff') aliveH().forEach(t => { t.buff = b.turn + (mult < 1 ? 1 : 3); t.buffMul = k.power; });
      else if (k.kind === 'weak') aliveE().forEach(e => { e.weak = b.turn + (mult < 1 ? 0 : 2); e.weakMul = k.power; });
      else if (k.kind === 'revive') {
        const t = b.heroes.find(x => x.hp <= 0);
        if (t) heal(t, Math.round(stats(t).maxHp * Math.min(1, k.power * mult)));
        else heal(h, amount);
      }
    }
  }

  const won = !aliveE().length, lost = b.heroes.length && !aliveH().length;
  if (won) rewards(b, ev);
  if (lost) ev.push({ text: 'ทั้งทีมหมดแรง... กลับไปจุดเริ่มต้น' });
  showBattle(b, { events: ev });
  const wait = Math.min(12000, 900 + ev.length * 650);
  b.timer = setTimeout(() => {
    if (won || lost || !b.heroes.length) return endBattle(b, won, lost);
    nextTurn(b);
  }, wait);
}

function rewards(b, ev) {
  const total = b.type.exp * b.enemies.length;
  const drop = b.r.world.items.find(i => i.id === b.type.drop);
  for (const h of b.heroes) {
    const gain = h.hp > 0 ? total : Math.floor(total / 2);
    h.xp += gain;
    ev.push({ text: `${h.name} ได้ ${gain} EXP` });
    while (h.xp >= h.level * 50 && h.level < 99) {
      h.xp -= h.level * 50; h.level++; fullHeal(h);
      ev.push({ text: `⭐ ${h.name} เลเวล ${h.level}!` });
    }
    if (drop && Math.random() * 100 < b.type.dropRate) { give(h, drop); ev.push({ text: `🎁 ${h.name} ได้ ${drop.name}` }); }
  }
}
function leaveBattle(s) {
  const b = s.battle;
  if (!b) return;
  b.heroes.splice(b.heroes.indexOf(s), 1);
  s.battle = null; s.cmd = null; s.pending = null; s.safeUntil = Date.now() + 4000;
  send(s.ws, { t: 'battleEnd' });
  sendMe(s);
}
function endBattle(b, won, lost) {
  clearTimeout(b.timer);
  b.phase = 'done';
  const mon = b.r.monsters.find(m => m.id === b.mon.id);
  if (mon) { mon.battle = null; if (won) mon.respawn = Date.now() + 30000; }
  for (const h of [...b.heroes]) {
    if (lost) { fullHeal(h); Object.assign(h, b.r.world.spawn); correct(h); }
    else if (h.hp <= 0) h.hp = 1;
    leaveBattle(h);
  }
  report(b.r);
}

/* ---------- การเดินบนแผนที่ (8 ทิศ) ---------- */
// client ขยับล่วงหน้าบนจอแล้วส่งช่องปลายทางมา server ตรวจว่าเดินได้จริง ถ้าไม่ได้ก็ดึงกลับ
const STEP_MS = 130;
const correct = s => send(s.ws, { t: 'pos', x: s.x, y: s.y, e: ++s.epoch });
function move(r, s, m) {
  if (m.e !== s.epoch) return;   // คำสั่งเก่าก่อนถูกดึงกลับ
  const now = Date.now(), x = m.x, y = m.y, dx = x - s.x, dy = y - s.y;
  const ok = !s.battle && Number.isInteger(x) && Number.isInteger(y)
    && Math.max(Math.abs(dx), Math.abs(dy)) === 1 && walkable(r.world, x, y)
    && (!dx || !dy || (walkable(r.world, s.x + dx, s.y) && walkable(r.world, s.x, s.y + dy)))   // ห้ามลอดมุมกำแพง
    && s.nextMove - now < 450;   // เผื่อแพ็กเก็ตมาเป็นกระจุก แต่เร่งความเร็วไม่ได้
  if (!ok) return correct(s);
  s.nextMove = Math.max(s.nextMove, now) + STEP_MS * Math.hypot(dx, dy) * 0.95;
  s.x = x; s.y = y;
  if (r.world.tiles[y][x] === '+') { fullHeal(s); sendMe(s); }
  const chest = r.world.chests.find(c => c.x === x && c.y === y && !s.opened.has(c.id));
  if (chest) {
    const item = r.world.items.find(i => i.id === chest.item);
    s.opened.add(chest.id); give(s, item); sendMe(s);
    send(s.ws, { t: 'chat', text: `🎁 เปิดหีบ ได้ ${item.name}` });
  }
  if (now < s.safeUntil) return;
  const mon = r.monsters.find(m => m.x === x && m.y === y && now >= m.respawn);
  if (!mon) return;
  if (!mon.battle) startBattle(r, mon, s);
  else if (mon.battle.heroes.length < MAX_PARTY && mon.battle.phase !== 'done'
    && mon.battle.enemies.some(e => e.hp > 0) && mon.battle.heroes.some(h => h.hp > 0)) {
    joinBattle(mon.battle, s);
    log(r, `⚔️ ${s.name} เข้าช่วยต่อสู้`);
    // ระหว่างที่คนอื่นกำลังดูผลเทิร์น ส่งให้คนที่เพิ่งเข้าคนเดียว
    if (mon.battle.phase === 'anim') { send(s.ws, { ...battleView(mon.battle), waiting: true }); sendMe(s); }
    else showBattle(mon.battle);
  }
}

function report(r) {
  send(r.teacher, { t: 'report', students: [...r.students.values()].map(s => ({
    id: s.id, name: s.name, cls: s.cls, level: s.level, correct: s.correct, asked: s.asked,
    online: !!s.ws, battle: !!s.battle,
    games: r.world.games.filter(g => g.id in s.scores).map(g => `${g.name}: ${s.scores[g.id]}`).join(', ')
  })) });
}

/* ---------- เครือข่าย ---------- */
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
});
const wss = new WebSocketServer({ server, maxPayload: 4 * 1024 * 1024, perMessageDeflate: false });
const DATA = { classes: CLASSES, shapes: SHAPES };

wss.on('connection', ws => {
  let room = null, me = null, isTeacher = false, count = 0;
  const limiter = setInterval(() => count = 0, 1000);
  ws.on('error', () => {});
  send(ws, { t: 'hello', ...DATA });

  const becomeTeacher = r => {
    room = r; isTeacher = true;
    if (r.teacher && r.teacher !== ws) r.teacher.close();
    r.teacher = ws; r.used = Date.now(); r.last = '';
    send(ws, { t: 'teacher', code: r.code, key: r.key, world: r.world });
    report(r);
  };

  function handle(msg) {
    if (msg.t === 'ping') return send(ws, { t: 'pong', at: Number(msg.at) });
    if (!room) {
      if (msg.t === 'create') {
        if (rooms.size >= 100) return send(ws, { t: 'error', text: 'ห้องเต็ม ลองใหม่ภายหลัง' });
        const r = { code: newCode(), key: crypto.randomBytes(16).toString('hex'), students: new Map(), teacher: null, nextId: 1, monsters: [] };
        setWorld(r, msg.world ? cleanWorld(msg.world) : sampleWorld());
        rooms.set(r.code, r);
        return becomeTeacher(r);
      }
      const r = rooms.get(str(msg.code, 8).toUpperCase());
      if (msg.t === 'resume') {
        if (!r || r.key !== msg.key) return send(ws, { t: 'error', gone: true, text: 'ไม่พบห้องเดิม (server อาจรีสตาร์ต) กดสร้างห้องใหม่ โลกที่บันทึกไว้จะถูกนำกลับมา' });
        return becomeTeacher(r);
      }
      if (msg.t !== 'join') return;
      if (!r) return send(ws, { t: 'error', text: 'ไม่พบรหัสห้องนี้' });
      const name = str(msg.name, 12);
      if (!name) return send(ws, { t: 'error', text: 'ใส่ชื่อก่อน' });
      let s = r.students.get(name);
      if (s && s.token !== msg.token) return send(ws, { t: 'error', text: 'ชื่อนี้มีคนใช้แล้วในห้อง' });
      if (!s) {
        if (r.students.size >= 60) return send(ws, { t: 'error', text: 'ห้องเต็ม (60 คน)' });
        s = { id: r.nextId++, name, token: uid() + uid(), cls: CLASSES.hasOwnProperty(msg.cls) ? msg.cls : 'thai',
          level: 1, xp: 0, inv: [], weapon: null, armor: null, opened: new Set(), correct: 0, asked: 0,
          battle: null, scores: {}, epoch: 0, nextMove: 0, nextChat: 0, safeUntil: 0, ...r.world.spawn };
        fullHeal(s);
        const potion = r.world.items.find(i => i.kind === 'heal');
        if (potion) { give(s, potion); give(s, potion); }
        r.students.set(name, s);
      }
      if (s.ws) s.ws.close();
      room = r; me = s; s.ws = ws; r.used = Date.now(); r.last = '';
      sendAssets(ws, r.world);
      send(ws, { t: 'joined', id: s.id, token: s.token, code: r.code, world: publicWorld(r.world), x: s.x, y: s.y, e: s.epoch });
      sendMe(s);
      if (s.battle) send(ws, battleView(s.battle));
      log(r, `➡️ ${s.name} (${CLASSES[s.cls].job}) เข้าห้อง`);
      return report(r);
    }

    if (msg.t === 'chat') {
      const who = isTeacher ? '👩‍🏫 ครู' : me.name, text = str(msg.text, 100);
      if (!text || (me && Date.now() < me.nextChat)) return;
      if (me) me.nextChat = Date.now() + 800;
      return log(room, `${who}: ${text}`);
    }
    if (isTeacher) {
      if (msg.t === 'save') {
        // ครูส่งข้อมูลรูปเฉพาะรูปใหม่ รูปเดิมเติมจากที่ server มีอยู่
        const known = new Map(room.world.assets.map(a => [a.id, a.data]));
        for (const a of list(msg.world?.assets, 40)) a.data ||= known.get(a.id);
        setWorld(room, cleanWorld(msg.world));
        for (const s of online(room)) { sendAssets(s.ws, room.world); send(s.ws, { t: 'world', world: publicWorld(room.world) }); sendMe(s); }
        return send(ws, { t: 'saved', quiet: !!msg.quiet });
      }
      return;
    }
    if (me.ws !== ws) return;
    if (msg.t === 'move') move(room, me, msg);
    if (msg.t === 'score') {
      // รับคะแนนเฉพาะตอนยืนอยู่ที่ตู้ของเกมนั้น
      if (!room.world.stations.some(t => t.game === msg.game && t.x === me.x && t.y === me.y)) return;
      const n = int(msg.score, 0, 1e6, 0);
      me.scores[msg.game] = Math.max(n, me.scores[msg.game] || 0);
      return report(room);
    }
    if (msg.t === 'cmd') command(me, msg);
    if (msg.t === 'answer') answer(me, msg.i);
    if (msg.t === 'use' && !me.battle) {
      const it = me.inv[msg.item];
      if (!it) return;
      if (it.kind === 'weapon' || it.kind === 'armor') {
        const old = me[it.kind];
        me[it.kind] = { id: it.id, name: it.name, kind: it.kind, power: it.power };
        consume(me, it); if (old) give(me, old);
      } else if (applyItem(me, it)) consume(me, it);
      sendMe(me);
    }
  }

  ws.on('message', raw => {
    if (++count > 40) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    try { handle(msg); } catch (e) { console.error(e); }
  });

  ws.on('close', () => {
    clearInterval(limiter);
    if (!room) return;
    room.used = Date.now();
    if (isTeacher) { if (room.teacher === ws) room.teacher = null; return; }
    if (me.ws !== ws) return;
    me.ws = null;
    const b = me.battle;
    if (b) {
      leaveBattle(me);
      if (!b.heroes.length) endBattle(b, false, false); else checkReady(b);
    }
    log(room, `⬅️ ${me.name} ออกจากห้อง`);
    report(room);
  });
});

// ตรวจทุก 33 ms แต่ส่งเฉพาะตอนมีอะไรเปลี่ยน
setInterval(() => {
  const now = Date.now();
  for (const r of rooms.values()) {
    const data = JSON.stringify({
      t: 'state',
      players: online(r).map(s => ({ id: s.id, name: s.name, cls: s.cls, x: s.x, y: s.y, busy: !!s.battle })),
      monsters: r.monsters.filter(m => now >= m.respawn).map(m => ({ id: m.id, type: m.type, x: m.x, y: m.y, count: m.count, busy: !!m.battle }))
    });
    if (data === r.last) continue;
    r.last = data;
    // ถ้าเน็ตของใครช้าจนคิวค้าง ข้ามเฟรมนี้ ดีกว่าส่งตำแหน่งเก่าไปต่อคิว
    for (const ws of [r.teacher, ...online(r).map(s => s.ws)]) {
      if (!ws || ws.readyState !== 1) continue;
      if (ws.bufferedAmount < 16384) ws.send(data); else r.last = '';
    }
  }
}, 33);

// ลบห้องที่ไม่มีคนเกิน 12 ชั่วโมง
setInterval(() => {
  for (const r of rooms.values())
    if (!r.teacher && !online(r).length && Date.now() - r.used > 12 * 3600e3) rooms.delete(r.code);
}, 600e3);

const port = process.env.PORT || 8080;
server.listen(port, () => console.log('เปิดเกมที่ http://localhost:' + port));
