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

function newMonster(id) {
  return { id, x: 100 + rand(W - 200), y: 100 + rand(H - 200), hp: 30, dead: 0, cd: 0 };
}
const monsters = Array.from({ length: 15 }, (_, i) => newMonster(i));

function broadcast(obj) {
  const data = JSON.stringify(obj);
  for (const c of wss.clients) if (c.readyState === 1) c.send(data);
}

function attack(p) {
  const now = Date.now();
  if (now < p.nextAttack) return;
  p.nextAttack = now + 500;
  p.swing = now;
  for (const m of monsters) {
    if (m.dead || Math.hypot(m.x - p.x, m.y - p.y) > 70) continue;
    m.hp -= 8 + p.level * 2;
    if (m.hp > 0) continue;
    m.dead = now + 5000;
    p.xp += 10;
    if (p.xp >= p.level * 30) {
      p.xp = 0;
      p.level++;
      p.hp = 100;
      broadcast({ t: 'chat', text: `⭐ ${p.name} เลเวลอัปเป็น ${p.level}` });
    }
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
        hp: 100, level: 1, xp: 0, keys: {}, nextAttack: 0, swing: 0, nextChat: 0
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
    for (const p of players.values()) {
      const d = Math.hypot(p.x - m.x, p.y - m.y);
      if (d < best) { best = d; target = p; }
    }
    if (!target) return;
    if (best > 30) {
      m.x += (target.x - m.x) / best * 3;
      m.y += (target.y - m.y) / best * 3;
    } else if (now > m.cd) {
      m.cd = now + 1000;
      target.hp -= 8;
      if (target.hp <= 0) {
        broadcast({ t: 'chat', text: `💀 ${target.name} ถูกสไลม์จัดการ` });
        Object.assign(target, { hp: 100, xp: 0, x: W / 2, y: H / 2 });
      }
    }
  });
  broadcast({
    t: 'state',
    players: [...players.values()].map(p => ({
      id: p.id, name: p.name, x: Math.round(p.x), y: Math.round(p.y), hp: p.hp, level: p.level, xp: p.xp,
      swing: now - p.swing < 200
    })),
    monsters: monsters.filter(m => !m.dead).map(m => ({ id: m.id, x: Math.round(m.x), y: Math.round(m.y), hp: m.hp }))
  });
}, 50);

const port = process.env.PORT || 8080;
server.listen(port, () => console.log('เปิดเกมที่ http://localhost:' + port));
