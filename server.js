'use strict';
/* Crust server — Render Web Service: игра (index.html) + WebSocket-комнаты + /rooms */
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || 3000;
const CAP = +process.env.ROOM_CAP || 150;          // игроков на сервер
const NEAR = 350;                                   // радиус, в котором состояние шлётся каждому пакету
const DEFAULT_ROOMS = ['1', '2', '3', '4', 'pvp1', 'pvp2', 'pvp3', 'pvp4'];
const ROOMS = new Map();                            // room -> Map(id -> player)
let NEXT = 1;

const num = (v, lo, hi) => { v = +v; return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0; };
const send = (ws, o) => { if (ws.readyState === 1) { try { ws.send(JSON.stringify(o)); } catch (e) {} } };
function cast(R, o, except, soft) {
  const s = JSON.stringify(o);
  for (const q of R.values()) {
    if (q === except || !q.joined || q.ws.readyState !== 1) continue;
    if (soft && q.ws.bufferedAmount > 1e6) continue;
    try { q.ws.send(s); } catch (e) {}
  }
}

/* ---------- HTTP: игра, /rooms, /healthz ---------- */
let GAME = null;
function gameFile() {
  if (GAME) return GAME;
  const f = path.join(__dirname, 'index.html');
  if (!fs.existsSync(f)) return null;
  const raw = fs.readFileSync(f);
  GAME = { raw, gz: zlib.gzipSync(raw, { level: 6 }) };
  return GAME;
}
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
  if (url === '/rooms') {
    const o = {};
    for (const k of DEFAULT_ROOMS) o[k] = 0;
    for (const [k, R] of ROOMS) o[k] = R.size;
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(o));
  }
  if (url === '/healthz') { res.writeHead(200, cors); return res.end('ok'); }
  if (url === '/' || url === '/index.html') {
    const g = gameFile();
    if (!g) { res.writeHead(200, { ...cors, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Crust server работает'); }
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' };
    if (gz) h['Content-Encoding'] = 'gzip';
    res.writeHead(200, h);
    return res.end(gz ? g.gz : g.raw);
  }
  res.writeHead(404, cors); res.end('not found');
});

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ server, maxPayload: 4096, perMessageDeflate: false });

wss.on('connection', (ws, req) => {
  let room = '1';
  try { room = (new URL(req.url, 'http://x').searchParams.get('room') || '1').replace(/[^\w-]/g, '').slice(0, 32) || '1'; } catch (e) {}
  const pvp = /^pvp/i.test(room);
  let R = ROOMS.get(room);
  if (!R) { R = new Map(); ROOMS.set(room, R); }
  if (R.size >= CAP + 10) { send(ws, { t: 'full' }); ws.close(1013, 'full'); return; }

  const p = { id: 0, name: '', ws, s: null, joined: false, dead: false, deadAt: 0, tick: 0, win: 0, cnt: 0 };
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', raw => {
    const now = Date.now();
    if (now - p.win > 1000) { p.win = now; p.cnt = 0; }
    if (++p.cnt > 80) return;                        // не больше 80 сообщений в секунду
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;

    if (m.t === 'join') {
      if (p.joined) return;
      p.name = String(m.name || '').replace(/[<>]/g, '').trim().slice(0, 24);
      p.id = NEXT++;
      if (!p.name) p.name = 'Игрок ' + p.id;
      let others = 0;
      for (const q of R.values()) if (q.joined) { if (q.name === p.name) { try { q.ws.close(4000, 'dup'); } catch (e) {} } else others++; }
      if (others >= CAP) { send(ws, { t: 'full' }); ws.close(1013, 'full'); return; }   // сервер полон
      p.joined = true; R.set(p.id, p);
      const players = [];
      for (const q of R.values()) if (q !== p && q.joined) players.push({ id: q.id, name: q.name, s: q.s ? Object.assign({ id: q.id }, q.s) : null });
      send(ws, { t: 'welcome', id: p.id, players });
      cast(R, { t: 'join', id: p.id, name: p.name }, p);
      return;
    }
    if (!p.joined) return;

    if (m.t === 's') {
      const w = typeof m.w === 'string' ? m.w.replace(/[^\w]/g, '').slice(0, 16) : 'rock';
      const s = { x: num(m.x, -3000, 3000), y: num(m.y, -200, 500), z: num(m.z, -3000, 3000), yaw: num(m.yaw, -50, 50), p: num(m.p, -3, 3),
        w, a: num(m.a, 0, 1), r: m.r ? 1 : 0, c: num(m.c, 0, 1), f: Math.floor(num(m.f, 0, 1e9)), rl: m.rl ? 1 : 0, d: m.d ? 1 : 0 };
      p.s = s;
      if (!s.d && p.dead && now - p.deadAt > 800) p.dead = false;   // возродился
      const out = JSON.stringify(Object.assign({ t: 's', id: p.id }, s));
      const all = (p.tick++ % 8) === 0;
      for (const q of R.values()) {
        if (q === p || !q.joined || q.ws.readyState !== 1 || q.ws.bufferedAmount > 1e6) continue;
        if (!all && q.s) { const dx = q.s.x - s.x, dz = q.s.z - s.z; if (dx * dx + dz * dz > NEAR * NEAR) continue; }
        try { q.ws.send(out); } catch (e) {}
      }
      return;
    }
    if (m.t === 'hit') {
      const q = R.get(m.id | 0);
      if (!q || q === p || !q.joined || (q.s && q.s.d)) return;
      const d = Math.round(num(m.d, 0, 500));
      if (!d) return;
      if (p.s && q.s) { const dx = q.s.x - p.s.x, dz = q.s.z - p.s.z; if (dx * dx + dz * dz > 450 * 450) return; }
      send(q.ws, { t: 'dmg', d, from: p.id });
      return;
    }
    if (m.t === 'died') {
      if (p.dead && now - p.deadAt < 3000) return;
      p.dead = true; p.deadAt = now;
      const k = (m.by | 0) !== p.id ? R.get(m.by | 0) : null;
      cast(R, { t: 'feed', k: k ? k.name : undefined, v: p.name, kid: k ? k.id : 0, vid: p.id });
      return;
    }
    if (m.t === 'fx') {
      if (m.k !== 'ex') return;
      cast(R, { t: 'fx', k: 'ex', e: String(m.e || '').replace(/[^\w]/g, '').slice(0, 16),
        x: num(m.x, -3000, 3000), y: num(m.y, -200, 500), z: num(m.z, -3000, 3000),
        vx: num(m.vx, -80, 80), vy: num(m.vy, -80, 80), vz: num(m.vz, -80, 80), id: p.id }, p);
      return;
    }
    /* 'sleep' — клиент закрывается; тело оставляет сам клиент по событию leave */
  });

  ws.on('close', () => {
    if (p.joined && R.get(p.id) === p) {
      R.delete(p.id);
      cast(R, { t: 'leave', id: p.id, pvp });
    }
    if (!R.size && ROOMS.get(room) === R) ROOMS.delete(room);
  });
  ws.on('error', () => {});
});

setInterval(() => {                                  // убираем «мёртвые» соединения, держим связь живой
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  }
}, 30000);

server.listen(PORT, () => console.log('Crust server на порту ' + PORT));
process.on('SIGTERM', () => { wss.close(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000); });
