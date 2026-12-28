// เก็บห้องถาวร: ปกติเป็นไฟล์ในโฟลเดอร์ data/  ถ้าตั้งค่า Upstash จะเก็บบนคลาวด์แทน
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const URL_ = process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const cloud = !!(URL_ && TOKEN);
const DELAY = cloud ? 15000 : 1000;   // รวมการเปลี่ยนแปลงก่อนเขียน (คลาวด์ฟรีจำกัดจำนวนคำสั่ง)

async function redis(...cmd) {
  const res = await fetch(URL_, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(20000) });
  const out = await res.json();
  if (!res.ok || out.error) throw new Error(out.error || `Upstash ${res.status}`);
  return out.result;
}
let broken = false;   // คำสั่งล่าสุดกับ server 002 ล้มเหลวหรือไม่
const status = () => !cloud ? 'off' : broken ? 'error' : 'ok';
const pack = o => zlib.gzipSync(JSON.stringify(o)).toString('base64');
const unpack = s => JSON.parse(zlib.gunzipSync(Buffer.from(s, 'base64')));

async function loadAll() {
  if (cloud) {
    const out = [];
    for (const code of await redis('SMEMBERS', 'sq:rooms')) {
      const v = await redis('GET', 'sq:room:' + code);
      if (v) out.push(unpack(v));
    }
    return out;
  }
  fs.mkdirSync(DIR, { recursive: true });
  return fs.readdirSync(DIR).filter(f => f.endsWith('.json')).flatMap(f => {
    try { return [JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))]; }
    catch (e) { console.error(`อ่านไฟล์ ${f} ไม่ได้:`, e.message); return []; }
  });
}

async function write(code, data) {
  if (cloud) {
    await redis('SET', 'sq:room:' + code, pack(data));
    await redis('SADD', 'sq:rooms', code);
  } else {
    const file = path.join(DIR, code + '.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(data));
    fs.renameSync(file + '.tmp', file);   // ไฟล์เดิมไม่พังถ้าไฟดับกลางคัน
  }
}

const pending = new Map();   // code → ฟังก์ชันสร้างข้อมูลล่าสุด
let timer = null, chain = Promise.resolve();
function flush() {
  clearTimeout(timer);
  timer = null;
  const jobs = [...pending];
  pending.clear();
  chain = chain.then(async () => {
    for (const [code, get] of jobs) {
      try { await write(code, get()); broken = false; }
      catch (e) { broken = true; console.error('บันทึกห้องไม่สำเร็จ:', e.message); dirty(code, get); }
    }
  });
  return chain;
}
function dirty(code, get) {
  pending.set(code, get);
  timer ||= setTimeout(flush, DELAY);
}
function remove(code) {
  pending.delete(code);
  chain = chain.then(async () => {
    if (cloud) { await redis('DEL', 'sq:room:' + code); await redis('SREM', 'sq:rooms', code); }
    else fs.rmSync(path.join(DIR, code + '.json'), { force: true });
  }).catch(e => console.error('ลบห้องไม่สำเร็จ:', e.message));
}

module.exports = { loadAll, dirty, flush, remove, status, kind: () => cloud ? 'cloud' : 'file' };
