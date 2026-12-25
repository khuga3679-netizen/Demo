const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const W = 1600, H = 1200;
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
});
const wss = new WebSocketServer({ server, maxPayload: 1024 });

const players = new Map();
let nextId = 1;
const rand = n => Math.floor(Math.random() * n);
const clamp = (v, max) => Math.max(20, Math.min(max - 20, v));

// มอนสเตอร์ของเกมเราเอง: ไฟชนะหญ้า หญ้าชนะน้ำ น้ำชนะไฟ
const SPECIES = {
  ember: { name: 'ถ่านน้อย', type: 'fire', hp: 40, atk: 9 },
  drop:  { name: 'หยดใส',   type: 'water', hp: 46, atk: 8 },
  sprout:{ name: 'ใบอ่อน',  type: 'grass', hp: 52, atk: 7 },
  zap:   { name: 'เมฆแปลบ', type: 'spark', hp: 36, atk: 11 },
  pebble:{ name: 'กรวดกลิ้ง', type: 'rock', hp: 62, atk: 6 }
};
const BEATS = { fire: 'grass', grass: 'water', water: 'fire' };
const HEAL = { x: W / 2, y: H / 2, r: 90 };

const maxHp = (sp, level) => SPECIES[sp].hp + (level - 1) * 6;
const newMon = (sp, level) => ({ sp, level, xp: 0, hp: maxHp(sp, level) });

function newMonster(id) {
  const keys = Object.keys(SPECIES);
  const sp = keys[rand(keys.length)], level = 1 + rand(4);
  let x, y;
  do { x = 100 + rand(W - 200); y = 100 + rand(H - 200); } while (Math.hypot(x - HEAL.x, y - HEAL.y) < 300);
  return { id, ...newMon(sp, level), x, y, hx: x, hy: y, dx: 0, dy: 0, turn: 0, cd: 0, dead: 0, angry: 0 };
}
const monsters = Array.from({ length: 18 }, (_, i) => newMonster(i));

function broadcast(obj) {
  const data = JSON.stringify(obj);
  for (const c of wss.clients) if (c.readyState === 1) c.send(data);
}

const say = (p, text) => p.ws.readyState === 1 && p.ws.send(JSON.stringify({ t: 'chat', text }));

function nearest(p, range) {
  let found = null, best = range;
  for (const m of monsters) {
    const d = Math.hypot(m.x - p.x, m.y - p.y);
    if (!m.dead && d < best) { best = d; found = m; }
  }
  return found;
}

function attack(p) {
  const now = Date.now(), me = p.team[p.active];
  if (now < p.nextAttack || me.hp <= 0) return;
  p.nextAttack = now + 600;
  p.swing = now;
  const m = nearest(p, 90);
  if (!m) return;
  const strong = BEATS[SPECIES[me.sp].type] === SPECIES[m.sp].type;
  m.hp -= Math.round((SPECIES[me.sp].atk + me.level * 2) * (strong ? 1.6 : 1));
  m.angry = now + 4000;
  if (m.hp > 0) return;
  m.dead = now + 6000;
  me.xp += 8 + m.level * 3;
  if (me.xp >= me.level * 30) {
    me.xp = 0; me.level++; me.hp = maxHp(me.sp, me.level);
    broadcast({ t: 'chat', text: `⭐ ${SPECIES[me.sp].name} ของ ${p.name} เลเวล ${me.level}` });
  }
}

function capture(p) {
  const now = Date.now();
  if (now < p.nextThrow) return;
  p.nextThrow = now + 1200;
  const m = nearest(p, 130);
  if (!m) return say(p, 'ไม่มีมอนสเตอร์อยู่ใกล้');
  if (p.team.length >= 6) return say(p, 'ทีมเต็มแล้ว (6 ตัว)');
  if (p.crystals <= 0) return say(p, 'ผลึกหมด กลับไปที่วงฟื้นพลังกลางแมพ');
  p.crystals--;
  // ยิ่งเลือดน้อย ยิ่งจับง่าย
  if (Math.random() < 0.9 - 0.75 * (m.hp / maxHp(m.sp, m.level))) {
    p.team.push(newMon(m.sp, m.level));
    m.dead = now + 6000;
    broadcast({ t: 'chat', text: `🔮 ${p.name} จับ ${SPECIES[m.sp].name} ได้!` });
  } else {
    m.angry = now + 4000;
    say(p, `${SPECIES[m.sp].name} หลุดออกมา!`);
  }
}

wss.on('connection', ws => {
  let p = null;
  ws.on('error', () => {});
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg) return;

    if (msg.t === 'join' && !p) {
      const id = nextId++;
      p = {
        id, name: String(msg.name || '').trim().slice(0, 12) || 'ผู้เล่น' + id,
        x: W / 2 + rand(100) - 50, y: H / 2 + rand(100) - 50,
        ws, keys: {}, nextAttack: 0, nextThrow: 0, swing: 0, nextChat: 0, crystals: 10, active: 0,
        team: [newMon(['ember', 'drop', 'sprout'].includes(msg.starter) ? msg.starter : 'ember', 3)]
      };
      players.set(id, p);
      ws.send(JSON.stringify({ t: 'welcome', id, W, H }));
      broadcast({ t: 'chat', text: `➡️ ${p.name} เข้าเกม` });
    }
    if (!p) return;
    if (msg.t === 'ping') return ws.send(JSON.stringify({ t: 'pong', at: Number(msg.at) }));

    // รับแค่ปุ่มที่กด server เป็นคนคำนวณตำแหน่งและดาเมจเอง
    if (msg.t === 'keys') p.keys = { up: !!msg.up, down: !!msg.down, left: !!msg.left, right: !!msg.right };
    if (msg.t === 'attack') attack(p);
    if (msg.t === 'capture') capture(p);
    if (msg.t === 'switch' && Number.isInteger(msg.i) && p.team[msg.i]?.hp > 0) p.active = msg.i;
    if (msg.t === 'chat' && Date.now() > p.nextChat) {
      const text = String(msg.text || '').trim().slice(0, 80);
      if (!text) return;
      p.nextChat = Date.now() + 800;
      broadcast({ t: 'chat', text: `${p.name}: ${text}` });
    }
  });
  ws.on('close', () => {
    if (!p) return;
    players.delete(p.id);
    broadcast({ t: 'chat', text: `⬅️ ${p.name} ออกจากเกม` });
  });
});

// game loop 20 ครั้งต่อวินาที
setInterval(() => {
  const now = Date.now();
  for (const p of players.values()) {
    let dx = !!p.keys.right - !!p.keys.left;
    let dy = !!p.keys.down - !!p.keys.up;
    const len = Math.hypot(dx, dy) || 1;
    p.x = clamp(p.x + dx / len * 9, W);
    p.y = clamp(p.y + dy / len * 9, H);
  }
  monsters.forEach((m, i) => {
    if (m.dead) {
      if (now > m.dead) monsters[i] = newMonster(m.id);
      return;
    }
    let target = null, best = 220;
    if (now < m.angry) for (const p of players.values()) {
      const d = Math.hypot(p.x - m.x, p.y - m.y);
      if (d < best) { best = d; target = p; }
    }
    if (!target) {
      // เดินเล่นรอบจุดเกิด
      if (now > m.turn) {
        m.turn = now + 1000 + rand(2000);
        const far = Math.hypot(m.hx - m.x, m.hy - m.y) > 120;
        m.dx = far ? Math.sign(m.hx - m.x) : rand(3) - 1;
        m.dy = far ? Math.sign(m.hy - m.y) : rand(3) - 1;
      }
      m.x = clamp(m.x + m.dx * 1.5, W);
      m.y = clamp(m.y + m.dy * 1.5, H);
    } else if (best > 40) {
      m.x += (target.x - m.x) / best * 4;
      m.y += (target.y - m.y) / best * 4;
    } else if (now > m.cd) {
      m.cd = now + 1200;
      const me = target.team[target.active];
      const strong = BEATS[SPECIES[m.sp].type] === SPECIES[me.sp].type;
      me.hp = Math.max(0, me.hp - Math.round((SPECIES[m.sp].atk / 2 + m.level) * (strong ? 1.6 : 1)));
      if (me.hp > 0) return;
      say(target, `💫 ${SPECIES[me.sp].name} หมดแรง`);
      const next = target.team.findIndex(t => t.hp > 0);
      if (next >= 0) target.active = next;
      else {
        target.team.forEach(t => t.hp = maxHp(t.sp, t.level));
        Object.assign(target, { x: HEAL.x, y: HEAL.y });
        say(target, 'ทั้งทีมหมดแรง กลับมาที่วงฟื้นพลัง');
      }
    }
  });
  for (const p of players.values()) {
    if (Math.hypot(p.x - HEAL.x, p.y - HEAL.y) < HEAL.r) {
      p.team.forEach(t => t.hp = maxHp(t.sp, t.level));
      p.crystals = 10;
    }
    // ส่งข้อมูลทีมให้เจ้าของคนเดียว
    if (p.ws.readyState === 1) p.ws.send(JSON.stringify({
      t: 'me', active: p.active, crystals: p.crystals,
      team: p.team.map(t => ({ ...t, max: maxHp(t.sp, t.level), name: SPECIES[t.sp].name }))
    }));
  }
  broadcast({
    t: 'state',
    players: [...players.values()].map(p => ({
      id: p.id, name: p.name, x: Math.round(p.x), y: Math.round(p.y),
      mon: p.team[p.active].sp, level: p.team[p.active].level, swing: now - p.swing < 200
    })),
    monsters: monsters.filter(m => !m.dead).map(m => ({
      id: m.id, sp: m.sp, name: SPECIES[m.sp].name, level: m.level,
      x: Math.round(m.x), y: Math.round(m.y), ratio: m.hp / maxHp(m.sp, m.level)
    }))
  });
}, 50);

const port = process.env.PORT || 8080;
server.listen(port, () => console.log('เปิดเกมที่ http://localhost:' + port));
