const http = require('http'), fs = require('fs'), { WebSocketServer } = require('ws');
const R = 14;
const srv = http.createServer((q, r) => {
  r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  r.end(fs.readFileSync(__dirname + '/index.html'));
});
const wss = new WebSocketServer({ server: srv });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = v => (typeof v === 'number' && isFinite(v)) ? v : 0;

function bigWalls() {
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, w = [];
  for (let i = 0; i < 30; i++) {
    const L = 60 + rnd() * 100, T = 24 + rnd() * 24;
    w.push((rnd() < .5 ? [rnd() * (1600 - L), rnd() * (1000 - T), L, T] : [rnd() * (1600 - T), rnd() * (1000 - L), T, L]).map(Math.round));
  }
  return w;
}
const MODES = {
  '1v1': { duel: 1, n: 2, W: 800, H: 480,
    w: [[360,190,80,100],[230,80,50,40],[230,360,50,40],[520,80,50,40],[520,360,50,40]],
    c: [], s: [[[60,240]], [[740,240]]] },
  '2v2': { duel: 1, n: 4, W: 800, H: 480,
    w: [[200,40,24,160],[200,280,24,160],[576,40,24,160],[576,280,24,160]],
    c: [[330,150,50,50],[420,150,50,50],[375,280,50,50]],
    s: [[[60,160],[60,320]], [[740,160],[740,320]]] },
  solo: { ts: 1, tot: 16 }, duo: { ts: 2, tot: 16 }, trio: { ts: 3, tot: 15 },
  squad: { ts: 4, tot: 16 }, br: { ts: 0, tot: 16 }
};
const BW = bigWalls();
['solo', 'duo', 'trio', 'squad', 'br'].forEach(k => Object.assign(MODES[k], { W: 1600, H: 1000, w: BW, c: [], n: 4 }));
const rooms = {};

function push(p, o) {
  const cx = clamp(p.x, o[0], o[0] + o[2]), cy = clamp(p.y, o[1], o[1] + o[3]);
  const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy);
  if (d < R) {
    if (d === 0) { p.x += R; return; }
    p.x += dx / d * (R - d); p.y += dy / d * (R - d);
  }
}
function reset(r) {
  const m = r.m;
  r.bs = []; r.cr = m.c.map(c => [...c, 3]); r.zr = 800; r.win = -1; r.msg = '';
  if (m.duel) {
    const k = [0, 0];
    r.ps.forEach(p => { const s = m.s[p.team][k[p.team]++]; p.x = s[0]; p.y = s[1]; });
  } else {
    const ts = [...new Set(r.ps.map(p => p.team))], k = {};
    r.ps.forEach(p => {
      const a = ts.indexOf(p.team) / ts.length * 6.283, j = k[p.team] = (k[p.team] || 0) + 1;
      p.x = clamp(800 + Math.cos(a) * 650 - Math.sin(a) * 36 * j, 30, 1570);
      p.y = clamp(500 + Math.sin(a) * 380 + Math.cos(a) * 36 * j, 30, 970);
    });
  }
  r.ps.forEach(p => { p.hp = p.gone ? 0 : 100; p.cd = 0; });
  r.ph = 'play';
}
function start(r) {
  const m = r.m, h = r.ps.filter(p => !p.bot && !p.gone);
  h.forEach((p, i) => p.team = r.mode === 'br' ? 0 : Math.floor(i / m.ts));
  for (let i = h.length; i < m.tot; i++) {
    r.ps.push({ bot: 1, team: r.mode === 'br' ? 1 + i - h.length : Math.floor(i / m.ts),
      x: 0, y: 0, hp: 100, cd: 0, rt: 0, sd: 1, jit: 0, in: { dx: 0, dy: 0, a: 0, f: 0 } });
  }
  reset(r);
}
function ai(r, p, dt) {
  let t = null, d = 1e9;
  r.ps.forEach(q => {
    if (q.hp > 0 && q.team !== p.team) { const e = Math.hypot(q.x - p.x, q.y - p.y); if (e < d) { d = e; t = q; } }
  });
  if ((p.rt -= dt) <= 0) { p.rt = .6 + Math.random(); p.sd = Math.random() < .5 ? 1 : -1; p.jit = Math.random() - .5; }
  let dx = 0, dy = 0, a = p.in.a, f = 0;
  if (t) {
    a = Math.atan2(t.y - p.y, t.x - p.x) + p.jit * .3;
    if (d > 260) { dx = Math.cos(a); dy = Math.sin(a); } else { dx = -Math.sin(a) * p.sd; dy = Math.cos(a) * p.sd; }
    f = d < 520 ? 1 : 0;
  }
  if (r.mode === 'br' && Math.hypot(p.x - 800, p.y - 500) > r.zr - 70) {
    const z = Math.atan2(500 - p.y, 800 - p.x); dx = Math.cos(z); dy = Math.sin(z);
  }
  p.in = { dx, dy, a, f };
}
function send(r, o) {
  const s = JSON.stringify(o);
  r.ps.forEach(p => p.ws && p.ws.readyState === 1 && p.ws.send(s));
}
const owner = r => r.ps.findIndex(p => !p.bot && !p.gone);

wss.on('connection', ws => {
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'join' && !ws.p) {
      const code = String(m.code || '').slice(0, 12).toUpperCase();
      if (!code) return;
      let r = rooms[code];
      if (!r) {
        if (!MODES[m.mode]) return;
        r = rooms[code] = { m: MODES[m.mode], mode: m.mode, ps: [], bs: [], cr: [], sc: [0, 0], ph: 'wait', t: 0, msg: '', win: -1, zr: 800 };
      }
      const hum = r.ps.filter(p => !p.bot && !p.gone).length;
      if (hum >= r.m.n || r.ph !== 'wait' || (!r.m.duel && r.ps.length >= 4)) { ws.send(JSON.stringify({ t: 'full' })); return; }
      const p = { ws, team: r.m.duel ? r.ps.length % 2 : 0, x: 0, y: 0, hp: 100, cd: 0, in: { dx: 0, dy: 0, a: 0, f: 0 } };
      r.ps.push(p); ws.p = p; ws.r = r; ws.code = code;
      ws.send(JSON.stringify({ t: 'you', i: r.ps.length - 1, w: r.m.w, W: r.m.W, H: r.m.H, mode: r.mode, big: r.m.duel ? 0 : 1 }));
      if (r.m.duel && r.ps.length === r.m.n) reset(r);
    } else if (m.t === 'in' && ws.p) {
      ws.p.in = { dx: clamp(num(m.dx), -1, 1), dy: clamp(num(m.dy), -1, 1), a: num(m.a), f: m.f ? 1 : 0 };
    } else if (m.t === 'start' && ws.r && !ws.r.m.duel && ws.r.ph === 'wait' && ws.r.ps[owner(ws.r)] === ws.p) {
      start(ws.r);
    }
  });
  ws.on('close', () => {
    const r = ws.r; if (!r) return;
    if (r.m.duel) { send(r, { t: 'end' }); delete rooms[ws.code]; return; }
    ws.p.gone = 1; ws.p.hp = 0; ws.p.ws = null;
    if (!r.ps.some(p => !p.bot && !p.gone)) delete rooms[ws.code];
  });
});

setInterval(() => {
  const dt = 1 / 30;
  for (const code in rooms) {
    const r = rooms[code], m = r.m;
    if (r.ph === 'pause') {
      r.t -= dt;
      if (r.t <= 0) {
        if (m.duel) { if (Math.max(...r.sc) >= 3) r.sc = [0, 0]; reset(r); }
        else { r.ps = r.ps.filter(p => !p.bot); r.ph = 'wait'; r.win = -1; }
      }
    } else if (r.ph === 'play') {
      r.ps.forEach(p => { if (p.bot && p.hp > 0) ai(r, p, dt); });
      const crates = r.cr.filter(c => c[4] > 0), obs = m.w.concat(crates);
      if (r.mode === 'br') r.zr = Math.max(120, r.zr - 8 * dt);
      r.ps.forEach(p => {
        if (p.hp <= 0) return;
        let { dx, dy } = p.in; const l = Math.hypot(dx, dy);
        if (l > 1) { dx /= l; dy /= l; }
        const sp = p.bot ? 170 : 200;
        p.x = clamp(p.x + dx * sp * dt, R, m.W - R);
        p.y = clamp(p.y + dy * sp * dt, R, m.H - R);
        obs.forEach(o => push(p, o));
        if (r.mode === 'br' && Math.hypot(p.x - 800, p.y - 500) > r.zr) p.hp -= 8 * dt;
        p.cd -= dt;
        if (p.in.f && p.cd <= 0) {
          p.cd = p.bot ? .6 : .3;
          r.bs.push({ x: p.x, y: p.y, vx: Math.cos(p.in.a) * 600, vy: Math.sin(p.in.a) * 600, t: 1, tm: p.team });
        }
      });
      r.bs = r.bs.filter(b => {
        b.x += b.vx * dt; b.y += b.vy * dt; b.t -= dt;
        if (b.t <= 0 || b.x < 0 || b.x > m.W || b.y < 0 || b.y > m.H) return false;
        if (m.w.some(o => b.x > o[0] && b.x < o[0] + o[2] && b.y > o[1] && b.y < o[1] + o[3])) return false;
        const c = crates.find(o => o[4] > 0 && b.x > o[0] && b.x < o[0] + o[2] && b.y > o[1] && b.y < o[1] + o[3]);
        if (c) { c[4]--; return false; }
        const v = r.ps.find(p => p.hp > 0 && p.team !== b.tm && Math.hypot(p.x - b.x, p.y - b.y) < R + 3);
        if (v) { v.hp -= 20; return false; }
        return true;
      });
      const al = new Set(r.ps.filter(p => p.hp > 0).map(p => p.team));
      if (m.duel) {
        if (!al.has(0) || !al.has(1)) {
          const win = al.has(0) ? 0 : 1;
          r.sc[win]++; r.ph = 'pause'; r.t = 2.5;
          r.msg = r.sc[win] >= 3 ? 'Победа команды ' + (win + 1) + '!' : 'Раунд за командой ' + (win + 1);
        }
      } else if (al.size <= 1 || !r.ps.some(p => !p.bot && p.hp > 0)) {
        r.ph = 'pause'; r.t = 6;
        r.win = r.ps.some(p => !p.bot && p.hp > 0) && al.size ? [...al][0] : -2;
      }
    }
    send(r, {
      t: 's', ph: r.ph, msg: r.msg, win: r.win, sc: r.sc, o: owner(r),
      k: r.ps.filter(p => !p.bot && !p.gone).length, n: m.duel ? m.n : 4,
      p: r.ps.map(p => [p.x | 0, p.y | 0, Math.max(0, Math.ceil(p.hp)), p.team, +p.in.a.toFixed(2)]),
      b: r.bs.map(b => [b.x | 0, b.y | 0, b.tm]),
      c: r.cr.map(c => [c[0], c[1], c[2], c[3], c[4]]),
      z: r.mode === 'br' ? Math.round(r.zr) : 0
    });
  }
}, 33);

srv.listen(process.env.PORT || 3000, () => console.log('Duel server on port ' + (process.env.PORT || 3000)));
