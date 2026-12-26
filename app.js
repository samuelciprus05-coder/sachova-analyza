import {Chess} from './chess.js';
import {sprite} from './pieces.js';
document.body.insertAdjacentHTML('afterbegin', sprite);
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const hosted = !!window.claude;            // hosted pages may not call chess.com
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }
};
const ME = 'nevieshrat';                 // chess.com player used until another name is entered
const SAMPLE = `[White "Paul Morphy"]
[Black "Vojvoda a gróf Isouard"]
[Date "1858.??.??"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

// name, mark, colour
const G = {
  brill: ['Brilantný', '!!', '#26c2a3'], great: ['Skvelý', '!', '#749bbf'], book: ['Knižný', '≡', '#d5a47d'],
  best: ['Najlepší', '★', '#81b64c'], exc: ['Výborný', '✓', '#81b64c'], good: ['Dobrý', '✓', '#95b776'],
  inacc: ['Nepresnosť', '?!', '#f7c631'], miss: ['Premárnená šanca', '×', '#ff7769'], mist: ['Chyba', '?', '#ffa459'], blun: ['Hrubá chyba', '??', '#fa412d']};
const BAD = ['miss', 'mist', 'blun'], VAL = {p: 1, n: 3, b: 3, r: 5, q: 9, k: 99};
let book = {}; const key = fen => fen.split(' ').slice(0, 2).join(' ');

/* ---------- engine ---------- */
class Engine {
  constructor() { this.job = null; this.chain = Promise.resolve(); }
  start(file) {
    return new Promise((ok, no) => {
      const w = new Worker(file), t = setTimeout(() => { w.terminate(); no(new Error('timeout')) }, 15000);
      w.onerror = e => { clearTimeout(t); w.terminate(); no(e) };
      w.onmessage = e => {
        if (String(e.data).startsWith('uciok')) {
          clearTimeout(t); this.w = w; w.onmessage = m => this.line(String(m.data));
          w.onerror = () => fail(); ok();
        }
      };
      w.postMessage('uci');
    });
  }
  async init() {
    try { await this.start('stockfish-19-lite-single.js') } catch { await this.start('stockfish-19-asm.js') }
    this.w.postMessage('setoption name Hash value 32');
  }
  line(l) {
    const j = this.job; if (!j) return;
    if (l.startsWith('bestmove')) { this.job = null; j.ok(j.out.filter(Boolean)); return }
    const m = l.match(/ depth (\d+).* score (cp|mate) (-?\d+)(.*?) pv (.+)/);
    if (!m || /bound/.test(m[4])) return;
    const n = +(l.match(/ multipv (\d+)/)?.[1] ?? 1) - 1, s = j.black ? -m[3] : +m[3];
    j.out[n] = {d: +m[1], [m[2]]: s, pv: m[5].trim().split(' ')};
    j.live?.(j.out.filter(Boolean));
  }
  // Runs one search at a time; stop() ends the current one early
  search(fen, ms, pvs, live, alive = () => true) {
    const run = () => alive() ? new Promise(ok => {
      this.job = {ok, live, out: [], black: fen.split(' ')[1] === 'b'};
      this.w.postMessage('setoption name MultiPV value ' + pvs);
      this.w.postMessage('position fen ' + fen);
      this.w.postMessage('go movetime ' + ms);
    }) : [];
    return this.chain = this.chain.then(run);
  }
  stop() { if (this.job) this.w.postMessage('stop') }
}
const fail = () => { $('stext').textContent = 'Engine sa nepodarilo spustiť. Obnov stránku a skús znova.' };
const eng = new Engine(); let ready;

/* ---------- scores ---------- */
const win = e => e.mate !== undefined ? (e.mate > 0 ? 100 : 0) : 100 / (1 + Math.exp(-0.00368208 * e.cp));
const show = e => e.end ?? (e.mate !== undefined ? (e.mate < 0 ? '−' : '') + 'M' + Math.abs(e.mate)
  : (e.cp < 0 ? '−' : '+') + (Math.abs(e.cp) / 100).toFixed(1));
function terminal(fen) {
  const c = new Chess(fen);
  if (c.isCheckmate()) return {mate: c.turn() === 'b' ? 1 : -1, end: 'mat', pv: []};
  if (c.isStalemate() || c.isInsufficientMaterial()) return {cp: 0, end: '½', pv: []};
}

/* ---------- state ---------- */
let g = null, ply = 0, flip = false, line = [], sel = null, live = [], run = 0, look = 0;
const fenAt = p => p ? g.m[p - 1].after : g.start;
const cur = () => line.length ? line.at(-1).after : fenAt(ply);

function parse(pgn) {
  const c = new Chess(); c.loadPgn(pgn.trim());
  const m = c.history({verbose: true}).map(x => ({san: x.san, from: x.from, to: x.to, lan: x.lan, color: x.color, before: x.before, after: x.after}));
  if (!m.length) throw new Error('empty');
  const h = c.getHeaders();
  return {pgn, m, start: m[0].before, w: h.White || 'Biely', b: h.Black || 'Čierny', we: h.WhiteElo, be: h.BlackElo, res: h.Result || '*', ev: []};
}
function findBook() {               // how many moves follow known opening theory
  g.book = 0; g.open = '';
  if (g.start.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w'))
    for (const m of g.m) { const n = book[key(m.after)]; if (n === undefined) break; g.book++; if (n) g.open = n }
}
function openGame(pgn, o = {}) {
  g = parse(pgn); g.sample = o.sample; findBook(); ply = o.ply ?? 0; line = []; sel = null; live = [];
  if (o.flip !== undefined) flip = o.flip;
  const old = store.get('sa-games', []).find(x => x.pgn === pgn);
  if (old?.ev?.length === g.m.length + 1 && !o.fresh) g.ev = old.ev;
  const el = n => n && n !== '?' ? ` (${n})` : '';
  $('players').textContent = `${g.w}${el(g.we)} – ${g.b}${el(g.be)}, ${g.res}${g.sample ? ' · ukážková partia' : ''}`;
  render(); analyse(o.ms ?? +$('speed').value);
}
const two = ([a, b]) => a && {...a, alt: b && {cp: b.cp, mate: b.mate}};
async function analyse(ms) {
  const id = ++run, game = g, n = g.m.length + 1; look++; eng.stop();
  if (game.ev.filter(Boolean).length < n) {
    $('prog').hidden = false; $('stext').textContent = 'Spúšťam engine…';
    try { await ready } catch { return fail() }
    for (let i = 0; i < n; i++) {
      if (id !== run) return;
      $('stext').textContent = `Rozoberám ťah ${Math.min(i + 1, n - 1)} z ${n - 1}`; $('prog').value = i / n;
      const fen = i ? game.m[i - 1].after : game.start;
      const e = terminal(fen) ?? two(await eng.search(fen, ms, 2, null, () => id === run));
      if (id !== run) return;
      game.ev[i] = e ?? {cp: 0, pv: []}; renderPanel(); if (i <= ply) renderBoard();
    }
    if (!game.sample) store.set('sa-games', [{pgn: game.pgn, ev: game.ev.map(e => ({...e, pv: e.pv.slice(0, 8)}))},
      ...store.get('sa-games', []).filter(x => x.pgn !== game.pgn)].slice(0, 20));
  }
  $('prog').hidden = true; $('stext').textContent = 'Rozbor hotový'; g.done = true; render(); lookup();
}
async function lookup() {          // deeper look at the position on the board
  if (!g?.done) return;
  const id = ++look, r = run, fen = cur(); eng.stop(); live = [];
  if (terminal(fen)) return renderNote();
  try { await ready } catch { return fail() }
  const ok = () => id === look && r === run;
  await eng.search(fen, 3000, 3, v => { if (ok()) { live = v; renderNote(); renderBar(); arrow() } }, ok);
}
// Would the opponent win material by capturing after this move? That makes it a sacrifice.
function sacrifice(m) {
  if (m.sac !== undefined) return m.sac;
  const c = new Chess(m.after), b = new Chess(m.before), got = b.get(m.to) ? VAL[b.get(m.to).type] : 0; let most = 0;
  for (const x of c.moves({verbose: true})) {
    if (!x.captured || x.captured === 'p') continue;
    c.move(x); const back = c.moves({verbose: true}).some(y => y.to === x.to); c.undo();
    most = Math.max(most, VAL[x.captured] - (back ? VAL[x.piece] : 0));
  }
  return m.sac = most - got >= 2;
}
// Grade of move i (0-based), or null before it is analysed. Loss is in points of winning chance.
function judged(i) {
  const a = g.ev[i], b = g.ev[i + 1], m = g.m[i]; if (!a || !b) return null;
  if (a.j?.b === b) return a.j;
  const w = m.color === 'w', me = e => w ? win(e) : 100 - win(e), top = a.pv[0] === m.lan || b.end === 'mat';
  const loss = top ? 0 : Math.max(0, me(a) - me(b)), alt = a.alt && me(a.alt);
  const p = g.m[i - 1], pa = g.ev[i - 1], pLoss = p && pa ? (w ? win(a) - win(pa) : win(pa) - win(a)) : 0;
  const retake = p && p.to === m.to && new Chess(p.before).get(p.to);
  let k = top ? 'best' : loss < 2 ? 'exc' : loss < 5 ? 'good' : loss < 10 ? 'inacc' : loss < 20 ? 'mist' : 'blun';
  if (loss < 10 && g.book > i) k = 'book';
  else if (loss < 2 && a.alt && me(b) >= 50 && (alt < 97 || (b.mate !== undefined && a.alt.mate === undefined)) && sacrifice(m)) k = 'brill';
  else if (top && b.end !== 'mat' && a.alt && me(a) - alt >= 10 && !retake) k = 'great';
  else if (loss >= 10 && pLoss >= 10 && me(a) >= 60 && me(b) >= 40) k = 'miss';
  const j = {b, loss, k, acc: Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 2.1669))};
  Object.defineProperty(a, 'j', {value: j, configurable: true, writable: true}); return j;
}
// Game accuracy: tense moments weigh more, and single disasters pull it down
function accuracy(color, js) {
  const W = g.ev.map(win), n = Math.max(2, Math.min(8, Math.round(g.m.length / 10))); let s = 0, t = 0, h = 0, c = 0;
  js.forEach((j, i) => {
    if (!j || g.m[i].color !== color) return;
    const v = W.slice(Math.max(0, i + 1 - n), i + 2), mid = v.reduce((x, y) => x + y, 0) / v.length;
    const wt = Math.max(.5, Math.min(12, Math.sqrt(v.reduce((x, y) => x + (y - mid) ** 2, 0) / v.length)));
    s += j.acc * wt; t += wt; h += 1 / Math.max(1, j.acc); c++;
  });
  return c ? ((s / t + c / h) / 2).toFixed(1) : '–';
}

// Rough playing strength in this game: average centipawn loss mapped to Elo by a rule of thumb,
// pulled towards the player's own rating because one game is a small sample
function rating(color, js, elo) {
  const cp = e => e.mate !== undefined ? (e.mate > 0 ? 1000 : -1000) : Math.max(-1000, Math.min(1000, e.cp)); let sum = 0, n = 0;
  js.forEach((j, i) => {
    if (!j || j.k === 'book' || g.m[i].color !== color) return;
    n++; if (j.loss) sum += Math.max(0, (cp(g.ev[i]) - cp(g.ev[i + 1])) * (color === 'w' ? 1 : -1));
  });
  if (n < 5) return '–';
  let v = 3100 * Math.exp(-0.01 * sum / n); if (+elo) v += (elo - v) * 20 / (n + 20);
  return Math.round(Math.max(100, Math.min(3200, v)) / 50) * 50;
}

// Opening, middlegame, endgame: which third a move belongs to, and how well each side played it
function phases(js) {
  let ph = 0; const acc = {w: [[], [], []], b: [[], [], []]};
  g.m.forEach((m, i) => {
    const pieces = m.before.split(' ')[0].replace(/[^nbrqNBRQ]/g, '').length;
    ph = Math.max(ph, pieces <= 6 ? 2 : i >= Math.max(16, g.book) || pieces <= 10 ? 1 : 0);
    if (js[i]) acc[m.color][ph].push(js[i].acc);
  });
  const mark = v => { if (!v.length) return null; const x = v.reduce((p, q) => p + q, 0) / v.length;
    return x >= 95 ? 'best' : x >= 88 ? 'exc' : x >= 78 ? 'good' : x >= 65 ? 'inacc' : x >= 50 ? 'mist' : 'blun' };
  return ['Otvorenie', 'Stredná hra', 'Koncovka'].map((n, k) => [n, mark(acc.w[k]), mark(acc.b[k])]);
}
const icon = k => k ? `<i class="ic" title="${G[k][0]}" style="background:${G[k][2]}">${G[k][1]}</i>` : '–';

/* ---------- drawing ---------- */
const NAMES = {p: 'pešiak', n: 'jazdec', b: 'strelec', r: 'veža', q: 'dáma', k: 'kráľ'};
const xy = s => { const x = s.charCodeAt(0) - 97, y = 8 - s[1]; return flip ? [7 - x, 7 - y] : [x, y] };
function renderBoard() {
  const c = new Chess(cur()), mv = line.at(-1) ?? g.m[ply - 1], j = !line.length && ply ? judged(ply - 1) : null;
  const to = sel ? c.moves({square: sel, verbose: true}).map(x => x.to) : [];
  let h = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const f = flip ? 7 - x : x, r = flip ? y + 1 : 8 - y, s = 'abcdefgh'[f] + r, p = c.get(s);
    h += `<button data-s="${s}" aria-label="${s}${p ? ' ' + (p.color === 'w' ? 'biely ' : 'čierny ') + NAMES[p.type] : ''}" class="${(f + r) % 2 ? 'd' : ''} ${mv && (s === mv.from || s === mv.to) ? 'last' : ''} ${s === sel ? 'sel' : ''} ${to.includes(s) ? 'to' : ''}"${j && mv && (s === mv.from || s === mv.to) ? ` style="--hl:${G[j.k][2]}"` : ''}>`
      + (x ? '' : `<small>${r}</small>`) + (y < 7 ? '' : `<small class="f">${'abcdefgh'[f]}</small>`)
      + (p ? `<svg viewBox="0 0 40 40"><use href="#${p.color + p.type}"/></svg>` : '')
      + (j && s === mv.to && G[j.k][1] ? `<span class="badge" style="background:${G[j.k][2]}">${G[j.k][1]}</span>` : '') + '</button>';
  }
  const strip = c => `<i class="${c}"></i><b>${esc(c === 'w' ? g.w : g.b)}</b> ${esc(((c === 'w' ? g.we : g.be) || '').replace('?', ''))}`;
  $('top').innerHTML = strip(flip ? 'w' : 'b'); $('bottom').innerHTML = strip(flip ? 'b' : 'w');
  $('board').innerHTML = h + '<svg id="arrow" viewBox="0 0 8 8"></svg>'; arrow(); renderBar();
}
const now = () => live[0] ?? (line.length ? terminal(cur()) : g.ev[ply]);
function arrow() {
  const u = now()?.pv?.[0], el = $('arrow'); if (!el) return; if (!u) { el.innerHTML = ''; return }
  const [a, b] = xy(u.slice(0, 2)), [c, d] = xy(u.slice(2, 4)), L = Math.hypot(c - a, d - b), ux = (c - a) / L, uy = (d - b) / L;
  const X = c + .5, Y = d + .5, p = (k, w) => `${X - ux * k - uy * w},${Y - uy * k + ux * w}`;
  el.innerHTML = `<g fill="#81b64c" stroke="#81b64c" opacity=".85"><line x1="${a + .5 + ux * .25}" y1="${b + .5 + uy * .25}" x2="${X - ux * .4}" y2="${Y - uy * .4}" stroke-width=".15"/><polygon stroke="none" points="${X},${Y} ${p(.42, .24)} ${p(.42, -.24)}"/></g>`;
}
function renderBar() {
  const e = now(); $('bar').className = flip ? 'flip' : '';
  $('bar').firstChild.style.height = (e ? win(e) : 50) + '%'; $('bar').lastChild.textContent = e ? show(e).replace(/[+−]/, '') : '';
  $('bar').setAttribute('aria-label', 'Hodnotenie ' + (e ? show(e) : 'zatiaľ nie je'));
}
const sans = (fen, pv) => { const c = new Chess(fen), o = []; try { for (const u of pv.slice(0, 8)) o.push(c.move({from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4]}).san) } catch {} return o };
function why(j, i, best) {
  const m = g.m[i], a = g.ev[i], b = g.ev[i + 1], s = m.color === 'w' ? 1 : -1, o = [];
  if (b.end === 'mat') return 'Šach mat.';
  if (j.k === 'book') return g.open + '.';
  if (j.k === 'brill') return 'Obetuje materiál a obeť vychádza.';
  if (j.k === 'great') return 'Jediný ťah, ktorý drží výhodu alebo pozíciu.';
  if (['best', 'exc', 'good'].includes(j.k)) return j.loss && best !== m.san ? `Engine by hral ${best}.` : '';
  if (a.mate * s > 0 && !(b.mate * s > 0)) o.push(`Prehliadnutý mat ${Math.abs(a.mate)}. ťahom.`);
  if (best && best !== m.san) o.push(`Lepšie bolo ${best}.`);
  const reply = sans(m.after, b.pv)[0];
  if (reply) o.push(b.mate * s < 0 ? `Súper má vynútený mat, začína ${reply}.` : `Súper má silnú odpoveď ${reply}.`);
  return o.join(' ');
}
function renderNote() {
  let t;
  if (line.length) t = 'Skúšaš vlastný variant: ' + line.map(x => x.san).join(' ');
  else if (!ply) t = 'Začiatok partie. Ťukni na ťah, na graf alebo na figúrku.';
  else {
    const i = ply - 1, j = judged(i), m = g.m[i], best = g.ev[i] && sans(m.before, g.ev[i].pv)[0];
    t = `${Math.ceil(ply / 2)}${m.color === 'w' ? '.' : '…'} ${m.san}` + (j ? `: ${j.k === 'blun' || j.k === 'mist' || j.k === 'inacc' || j.k === 'miss' ? G[j.k][0].toLowerCase() : G[j.k][0].toLowerCase() + ' ťah'}. ` + why(j, i, best) : ': čaká na rozbor');
  }
  const jj = !line.length && ply ? judged(ply - 1) : null;
  $('verdict').textContent = t; if (jj) $('verdict').insertAdjacentHTML('afterbegin', icon(jj.k) + ' '); $('back').hidden = !line.length;
  const v = live.length ? live : now() ? [now()] : [], fen = cur();
  $('lines').innerHTML = v.map(e => `<li><b>${show(e)}</b> ${sans(fen, e.pv).join(' ')}</li>`).join('');
}
function renderPanel() {
  const js = g.m.map((_, i) => judged(i)), side = c => js.filter((j, i) => j && g.m[i].color === c);
  const acc = c => accuracy(c, js);
  const n = (c, k) => side(c).filter(j => j.k === k).length;
  $('summary').innerHTML = `<table><thead><tr><td></td><th>${esc(g.w)}</th><td></td><th>${esc(g.b)}</th></tr></thead><tbody>
    <tr class="acc"><th>Presnosť</th><td><b class="wb">${acc('w')}</b></td><td></td><td><b class="bb">${acc('b')}</b></td></tr></tbody><tbody>`
    + Object.entries(G).map(([k, q]) => `<tr style="--c:${q[2]}"><th>${q[0]}</th><td>${n('w', k)}</td><td>${icon(k)}</td><td>${n('b', k)}</td></tr>`).join('')
    + `</tbody><tbody><tr class="acc"><th>Rating partie (odhad)</th><td><b class="wb">${rating('w', js, g.we)}</b></td><td></td><td><b class="bb">${rating('b', js, g.be)}</b></td></tr>`
    + phases(js).map(([t, w, b]) => `<tr><th>${t}</th><td>${icon(w)}</td><td></td><td>${icon(b)}</td></tr>`).join('') + '</tbody></table>';
  const top = js.map((j, i) => ({j, i})).filter(x => BAD.includes(x.j?.k)).sort((a, b) => b.j.loss - a.j.loss).slice(0, 6).sort((a, b) => a.i - b.i);
  $('key').innerHTML = top.length ? '<h2>Kľúčové momenty</h2><div>' + top.map(({j, i}) => `<button data-p="${i + 1}" style="color:${G[j.k][2]}">${(i >> 1) + 1}${g.m[i].color === 'w' ? '.' : '…'} ${g.m[i].san} ${G[j.k][1]}</button>`).join('') + '</div>' : '';
  let h = '', off = g.m[0].color === 'b' ? 1 : 0;
  g.m.forEach((m, i) => {
    if (!((i + off) % 2) || !i) h += `<span>${((i + off) >> 1) + 1}.</span>` + (off && !i ? '<span>…</span>' : '');
    const j = js[i]; h += `<button data-p="${i + 1}" class="${i + 1 === ply ? 'on' : ''}">${m.san}${j && G[j.k][1] ? `<em style="--c:${G[j.k][2]}">${G[j.k][1]}</em>` : ''}</button>`;
  });
  $('moves').innerHTML = h; $('opening').textContent = g.open; graph(js); renderNote();
}
function graph(js) {
  const s = $('graph'), W = s.clientWidth || 400, H = 110, n = g.m.length, x = i => i / n * W, y = e => H - win(e) / 100 * H;
  const p = g.ev.map((e, i) => [x(i), y(e)]);
  s.setAttribute('viewBox', `0 0 ${W} ${H}`);
  s.innerHTML = (p.length ? `<path fill="#fff" d="M0,${H} ${p.map(q => 'L' + q).join(' ')} L${p.at(-1)[0]},${H}Z"/>` : '')
    + `<line x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#8b8987"/>`
    + js.map((j, i) => ['brill', ...BAD].includes(j?.k) ? `<circle cx="${x(i + 1)}" cy="${y(g.ev[i + 1])}" r="5" fill="${G[j.k][2]}" stroke="#262522"/>` : '').join('')
    + `<line x1="${x(ply)}" x2="${x(ply)}" y2="${H}" stroke="#81b64c" stroke-width="3"/>`;
}
const render = () => { renderBoard(); renderPanel() };
function go(p) { ply = Math.max(0, Math.min(g.m.length, p)); line = []; sel = null; live = []; render(); lookup() }
const step = d => line.length && d < 0 ? (line.pop(), sel = null, live = [], render(), lookup()) : line.length ? 0 : go(ply + d);

/* ---------- input ---------- */
$('board').onclick = e => {
  const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
  const c = new Chess(cur());
  if (sel && sel !== s) {
    try {
      const m = c.move({from: sel, to: s, promotion: 'q'}); sel = null;
      if (!line.length && g.m[ply]?.lan === m.lan) return go(ply + 1);
      line.push({san: m.san, from: m.from, to: m.to, after: m.after}); live = []; render(); return lookup();
    } catch {}
  }
  const p = c.get(s); sel = p && p.color === c.turn() && s !== sel ? s : null; renderBoard();
};
document.addEventListener('click', e => { const p = e.target.closest('[data-p]'); if (!p) return; go(+p.dataset.p);
  if ($('stage').getBoundingClientRect().top < 0) $('stage').scrollIntoView() });
$('graph').onclick = e => { const r = $('graph').getBoundingClientRect(); go(Math.round((e.clientX - r.left) / r.width * g.m.length)) };
const NAV = {first: () => go(0), prev: () => step(-1), next: () => step(1), last: () => go(g.m.length)};
document.querySelector('nav').onclick = e => NAV[e.target.dataset.go]?.();
$('flip').onclick = () => { flip = !flip; renderBoard() };
// Copies the PGN and every evaluation as text, for comparing with another analysis
$('copy').onclick = async () => {
  const e = v => v ? show(v) : '-', say = t => { $('copy').textContent = t; setTimeout(() => { $('copy').textContent = 'Kopírovať rozbor' }, 2500) };
  if (!g.done) return say('Počkaj, kým sa rozbor dokončí');
  const rows = g.m.map((m, i) => `${i + 1} ${m.san} ${judged(i).k} ${e(g.ev[i + 1])} best=${g.ev[i].pv[0] ?? '-'} ${e(g.ev[i])} alt=${e(g.ev[i].alt)} d=${g.ev[i].d ?? '-'}`);
  try { await navigator.clipboard.writeText([g.pgn, '', $('summary').innerText.replace(/\s*\n\s*/g, '\n'), '', ...rows].join('\n')); say('Skopírované') }
  catch { say('Kopírovanie sa nepodarilo') }
};
$('back').onclick = () => go(ply);
document.addEventListener('keydown', e => {
  if ($('dlg').open) return;
  const f = {ArrowLeft: 'prev', ArrowRight: 'next', Home: 'first', End: 'last'}[e.key]; if (f) { e.preventDefault(); NAV[f]() }
});
$('open').onclick = () => {
  $('err').textContent = '';
  $('saved').innerHTML = store.get('sa-games', []).length ? '<h2>Naposledy</h2>' : '';
  for (const x of store.get('sa-games', [])) {
    let q; try { q = parse(x.pgn) } catch { continue }
    const b = document.createElement('button'); b.type = 'button'; b.textContent = `${q.w} – ${q.b}, ${q.res} (${Math.ceil(q.m.length / 2)} ťahov)`;
    b.onclick = () => { openGame(x.pgn); $('dlg').close() }; $('saved').append(b);
  }
  $('dlg').showModal();
};
// One tap: read the clipboard (iPadOS asks to confirm with its own "Paste" bubble) and analyse it
$('paste').hidden = hosted || !navigator.clipboard?.readText;
$('paste').onclick = async () => {
  let t = '', bad = ''; try { t = (await navigator.clipboard.readText()).trim(); if (!t) bad = 'V schránke nie je žiadny text. Skopíruj najprv odkaz z chess.com.' }
  catch { bad = 'Schránku sa nepodarilo prečítať. Ťukni znova a potvrď Vložiť, alebo text vlož ručne.' }
  $('open').click();
  if (bad) return $('err').textContent = bad;
  $('pgn').value = t; $('form').requestSubmit();
};
$('close').onclick = () => $('dlg').close();
$('speed').value = store.get('sa-speed', '2000'); $('speed').onchange = () => store.set('sa-speed', $('speed').value);
const HOW = 'Otvor odkaz v Safari, na stránke partie ťukni na Zdieľať, prepni na PGN, skopíruj ho a vlož sem.';
$('form').onsubmit = async e => {
  e.preventDefault(); const t = $('pgn').value.trim(), err = m => { $('err').textContent = m };
  const id = t.match(/chess\.com\/(?:[\w-]+\/)*(\d{6,})/)?.[1];
  if (id && !/^\s*\[|\b1\./.test(t)) {          // a shared link such as "Check out this #chess game: a vs b - https://…"
    if (hosted) return err('Táto verzia nemá prístup na chess.com, preto odkaz nenačíta. ' + HOW);
    const names = t.match(/([\w-]+) vs\.? ([\w-]+)/i), who = names ? names.slice(1, 3) : [$('user').value.trim()].filter(Boolean);
    if (!who.length) return err('Doplň hore svoje meno na chess.com, aby som partiu našiel.');
    err('Hľadám partiu…');
    try {
      const x = await findGame(id, who[0]); if (!x) return err('Partiu som nenašiel. Musí byť dohraná a najviac rok stará. ' + HOW);
      const me = $('user').value.trim().toLowerCase();
      openGame(x.pgn, {flip: !!me && x.black.username.toLowerCase() === me}); $('pgn').value = ''; $('dlg').close();
    } catch { err('chess.com neodpovedá alebo sa partia nedá prečítať. ' + HOW) }
    return;
  }
  try { openGame(t, {fresh: true}); $('pgn').value = ''; $('dlg').close() }
  catch { err(t ? 'Toto PGN sa nedá prečítať. Skopíruj ho z chess.com celé. Varianty ako Chess960 nefungujú.' : 'Najprv vlož PGN alebo odkaz.') }
};

/* ---------- chess.com import (only when self-hosted) ---------- */
const get = async url => { const r = await fetch(url, {cache: 'no-cache'}); if (!r.ok) throw r; return r.json() };
const months = async u => (await get(`https://api.chess.com/pub/player/${encodeURIComponent(u.toLowerCase())}/games/archives`)).archives.reverse();
async function findGame(id, user) {
  for (const a of (await months(user)).slice(0, 12)) { const x = (await get(a)).games.find(q => q.url.endsWith('/' + id)); if (x) return x }
}
$('import').hidden = hosted; if (hosted) $('hint').textContent = 'Odkaz nestačí, treba PGN. ' + HOW; $('user').value = store.get('sa-user', ME);
$('load').onclick = async () => {
  const u = $('user').value.trim().toLowerCase(), box = $('games'); if (!u) return;
  $('err').textContent = ''; box.textContent = 'Načítavam…';
  try {
    let list = [];
    for (const a of (await months(u)).slice(0, 3)) { list.push(...(await get(a)).games.reverse()); if (list.length >= 30) break }
    list = list.filter(x => x.rules === 'chess' && x.pgn).slice(0, 30); store.set('sa-user', u);
    box.textContent = list.length ? '' : 'Žiadne partie sa nenašli.';
    for (const x of list) {
      const b = document.createElement('button'); b.type = 'button';
      b.textContent = `${new Date(x.end_time * 1000).toLocaleDateString('sk')} · ${x.white.username} (${x.white.rating}) – ${x.black.username} (${x.black.rating}) · ${x.white.result === 'win' ? '1-0' : x.black.result === 'win' ? '0-1' : '½-½'}`;
      b.onclick = () => { try { openGame(x.pgn, {flip: x.black.username.toLowerCase() === u}); $('dlg').close() } catch { $('err').textContent = 'Túto partiu sa nedá otvoriť.' } };
      box.append(b);
    }
  } catch (e) { box.textContent = ''; $('err').textContent = e.status === 404 ? 'Taký hráč na chess.com nie je.' : 'chess.com neodpovedá. Skús to znova alebo vlož PGN.' }
};

// The newest finished game of the saved player. auto: runs by itself, so it stays quiet and skips a game it already opened
let busy = false;
async function latest(auto) {
  const u = store.get('sa-user', ME).toLowerCase(), ask = m => { if (!auto) { $('open').click(); $('err').textContent = m } };
  if (!u) { ask('Napíš hore svoje meno na chess.com a ťukni na Načítať partie. Nabudúce sa posledná partia otvorí sama.'); return $('user').focus() }
  if (busy) return; busy = true; $('last').textContent = 'Hľadám…';
  try {
    let x; for (const a of (await months(u)).slice(0, 3)) {
      x = (await get(a)).games.filter(q => q.rules === 'chess' && q.pgn).sort((p, q) => q.end_time - p.end_time)[0]; if (x) break;
    }
    if (!x) return ask('Za posledné mesiace som nenašiel žiadnu dohranú partiu.');
    if (auto && (x.url === store.get('sa-last', '') || $('dlg').open)) return;
    openGame(x.pgn, {flip: x.black.username.toLowerCase() === u}); store.set('sa-last', x.url);
  } catch (e) { ask(e.status === 404 ? 'Taký hráč na chess.com nie je. Oprav meno hore.' : 'chess.com neodpovedá. Skús to o chvíľu znova.') }
  finally { busy = false; $('last').textContent = 'Posledná partia' }
}
$('last').hidden = hosted; $('last').onclick = () => latest(false);

/* ---------- start ---------- */
const ro = new ResizeObserver(() => g && graph(g.m.map((_, i) => judged(i)))); ro.observe($('graph'));
ready = eng.init();
try { book = await (await fetch('openings.json')).json() } catch {}   // without it, no move counts as book
 ready.catch(() => {});
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({pgn: g?.pgn, sample: g?.sample, ply, flip, draft: $('pgn').value}));
const boot = (d = {}) => {
  $('pgn').value = d.draft ?? '';
  const last = store.get('sa-games', [])[0]?.pgn, pgn = d.pgn ?? last;
  try { openGame(pgn ?? SAMPLE, {sample: pgn ? d.sample : true, ply: d.ply, flip: d.flip, ms: pgn ? undefined : 250}) }
  catch { openGame(SAMPLE, {sample: true, ms: 250}) }
};
hot?.ready ? hot.ready(boot) : boot(hot?.data);
// A Home Screen app can stay open for days, so reload when it is reopened and a newer version is online
const version = async () => { try { return (await fetch('app.js', {method: 'HEAD', cache: 'no-store'})).headers.get('last-modified') } catch {} };
const loaded = hosted ? null : version();
if (!hosted) document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return; const a = await loaded, b = await version();
  if (a && b && a !== b && g?.done && !$('dlg').open) location.reload();
});
if (!hosted && store.get('sa-user', ME)) latest(true);
if (!hosted) document.addEventListener('visibilitychange', () => { if (!document.hidden && store.get('sa-user', ME)) latest(true) });
if (!hosted && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
