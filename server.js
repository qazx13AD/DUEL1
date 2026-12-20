const http = require('http'), fs = require('fs'), { WebSocketServer } = require('ws');
const W = 800, H = 480, R = 14;
const srv = http.createServer((q, r) => {
  r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  r.end(fs.readFileSync(__dirname + '/index.html'));
});
const wss = new WebSocketServer({ server: srv });
const MAPS = {
  '1v1': { n: 2,
    w: [[360,190,80,100],[230,80,50,40],[230,360,50,40],[520,80,50,40],[520,360,50,40]],
    c: [], s: [[[60,240]], [[740,240]]] },
  '2v2': { n: 4,
    w: [[200,40,24,160],[200,280,24,160],[576,40,24,160],[576,280,24,160]],
    c: [[330,150,50,50],[420,150,50,50],[375,280,50,50]],
    s: [[[60,160],[60,320]], [[740,160],[740,320]]] }
};
const rooms = {};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = v => (typeof v === 'number' && isFinite(v)) ? v : 0;

function push(p, o) {
  const cx = clamp(p.x, o[0], o[0] + o[2]), cy = clamp(p.y, o[1], o[1] + o[3]);
  const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy);
  if (d < R) {
    if (d === 0) { p.x += R; return; }
    p.x += dx / d * (R - d); p.y += dy / d * (R - d);
  }
}
function reset(r) {
  r.bs = [];
  r.cr = r.m.c.map(c => [...c, 3]);
  const k = [0, 0];
  r.ps.forEach(p => {
    const s = r.m.s[p.team][k[p.team]++];
    p.x = s[0]; p.y = s[1]; p.hp = 100; p.cd = 0;
  });
  r.ph = 'play'; r.msg = '';
}
function send(r, o) {
  const s = JSON.stringify(o);
  r.ps.forEach(p => p.ws.readyState === 1 && p.ws.send(s));
}

wss.on('connection', ws => {
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'join' && !ws.p) {
      const code = String(m.code || '').slice(0, 12).toUpperCase();
      if (!code) return;
      let r = rooms[code];
      if (!r) {
        if (!MAPS[m.mode]) return;
        r = rooms[code] = { m: MAPS[m.mode], ps: [], bs: [], cr: [], sc: [0, 0], ph: 'wait', t: 0, msg: '' };
      }
      if (r.ps.length >= r.m.n || r.ph !== 'wait') { ws.send(JSON.stringify({ t: 'full' })); return; }
      const p = { ws, team: r.ps.length % 2, x: 0, y: 0, hp: 100, cd: 0, in: { dx: 0, dy: 0, a: 0, f: 0 } };
      r.ps.push(p); ws.p = p; ws.r = r; ws.code = code;
      ws.send(JSON.stringify({ t: 'you', i: r.ps.length - 1, team: p.team, w: r.m.w }));
      if (r.ps.length === r.m.n) reset(r);
    } else if (m.t === 'in' && ws.p) {
      ws.p.in = { dx: clamp(num(m.dx), -1, 1), dy: clamp(num(m.dy), -1, 1), a: num(m.a), f: m.f ? 1 : 0 };
    }
  });
  ws.on('close', () => {
    if (!ws.r) return;
    send(ws.r, { t: 'end' });
    delete rooms[ws.code];
  });
});

setInterval(() => {
  const dt = 1 / 30;
  for (const code in rooms) {
    const r = rooms[code];
    if (r.ph === 'pause') {
      r.t -= dt;
      if (r.t <= 0) { if (Math.max(...r.sc) >= 3) r.sc = [0, 0]; reset(r); }
    } else if (r.ph === 'play') {
      const crates = r.cr.filter(c => c[4] > 0);
      const obs = r.m.w.concat(crates);
      r.ps.forEach(p => {
        if (p.hp <= 0) return;
        let { dx, dy } = p.in; const l = Math.hypot(dx, dy);
        if (l > 1) { dx /= l; dy /= l; }
        p.x = clamp(p.x + dx * 200 * dt, R, W - R);
        p.y = clamp(p.y + dy * 200 * dt, R, H - R);
        obs.forEach(o => push(p, o));
        p.cd -= dt;
        if (p.in.f && p.cd <= 0) {
          p.cd = 0.3;
          r.bs.push({ x: p.x, y: p.y, vx: Math.cos(p.in.a) * 600, vy: Math.sin(p.in.a) * 600, t: 1, tm: p.team });
        }
      });
      r.bs = r.bs.filter(b => {
        b.x += b.vx * dt; b.y += b.vy * dt; b.t -= dt;
        if (b.t <= 0 || b.x < 0 || b.x > W || b.y < 0 || b.y > H) return false;
        if (r.m.w.some(o => b.x > o[0] && b.x < o[0] + o[2] && b.y > o[1] && b.y < o[1] + o[3])) return false;
        const c = crates.find(o => o[4] > 0 && b.x > o[0] && b.x < o[0] + o[2] && b.y > o[1] && b.y < o[1] + o[3]);
        if (c) { c[4]--; return false; }
        const v = r.ps.find(p => p.hp > 0 && p.team !== b.tm && Math.hypot(p.x - b.x, p.y - b.y) < R + 3);
        if (v) { v.hp -= 20; return false; }
        return true;
      });
      const alive = [0, 1].map(t => r.ps.some(p => p.team === t && p.hp > 0));
      if (!alive[0] || !alive[1]) {
        const win = alive[0] ? 0 : 1;
        r.sc[win]++;
        r.ph = 'pause'; r.t = 2.5;
        r.msg = r.sc[win] >= 3 ? 'Победа команды ' + (win + 1) + '!' : 'Раунд за командой ' + (win + 1);
      }
    }
    send(r, {
      t: 's', ph: r.ph, msg: r.msg, sc: r.sc, n: r.m.n, k: r.ps.length,
      p: r.ps.map(p => [p.x | 0, p.y | 0, p.hp, p.team, +p.in.a.toFixed(2)]),
      b: r.bs.map(b => [b.x | 0, b.y | 0, b.tm]),
      c: r.cr.map(c => [c[0], c[1], c[2], c[3], c[4]])
    });
  }
}, 33);

srv.listen(process.env.PORT || 3000, () => console.log('Duel server on port ' + (process.env.PORT || 3000)));
