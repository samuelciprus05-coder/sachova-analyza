import {Chess} from './chess.js';
import {sprite} from './pieces.js';
import {win, grade, sacrifice} from './grade.js';
document.body.insertAdjacentHTML('afterbegin', sprite);
const VERSION = 33;                         // raise with every release: open apps compare it with the one online
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const hosted = !!window.claude;            // hosted pages may not call chess.com
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }
};
// Every text is written as tx(Slovak, English); index.html keeps its English in data-en, data-en-label and data-en-ph
const EN = store.get('sa-lang', 'sk') === 'en', tx = (sk, en) => EN ? en : sk, LOCALE = tx('sk', 'en-GB');
if (EN) {
  document.documentElement.lang = 'en';
  for (const e of document.querySelectorAll('[data-en]')) e.textContent = e.dataset.en;
  for (const e of document.querySelectorAll('[data-en-label]')) e.setAttribute('aria-label', e.dataset.enLabel);
  for (const e of document.querySelectorAll('[data-en-ph]')) e.placeholder = e.dataset.enPh;
  for (const e of document.querySelectorAll('[data-only]')) e.hidden = e.dataset.only !== 'en';
}
// Until version 16 the player's name was built in; keep it for the app that already used it
if (store.get('sa-ver', 99) < 17 && !store.get('sa-user', '')) store.set('sa-user', 'nevieshrat');
const SAMPLE = `[White "Paul Morphy"]
[Black "${tx('Vojvoda a gróf Isouard', 'Duke Karl and Count Isouard')}"]
[Date "1858.??.??"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

// name, mark, colour
const G = {
  brill: [tx('Brilantný', 'Brilliant'), '!!', '#26c2a3'], great: [tx('Skvelý', 'Great'), '!', '#749bbf'], book: [tx('Knižný', 'Book'), '≡', '#d5a47d'],
  forced: [tx('Vynútený', 'Forced'), '→', '#97af8b'], best: [tx('Najlepší', 'Best'), '★', '#81b64c'], exc: [tx('Výborný', 'Excellent'), '✓', '#81b64c'], good: [tx('Dobrý', 'Good'), '✓', '#95b776'],
  inacc: [tx('Nepresnosť', 'Inaccuracy'), '?!', '#f7c631'], miss: [tx('Premárnená šanca', 'Miss'), '×', '#ff7769'], mist: [tx('Chyba', 'Mistake'), '?', '#ffa459'], blun: [tx('Hrubá chyba', 'Blunder'), '??', '#fa412d']};
const BAD = ['miss', 'mist', 'blun'];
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
  search(fen, ms, pvs, live, alive = () => true, depth = 0) {
    const run = () => alive() ? new Promise(ok => {
      this.job = {ok, live, out: [], black: fen.split(' ')[1] === 'b'};
      this.w.postMessage('setoption name MultiPV value ' + pvs);
      this.w.postMessage('position fen ' + fen);
      this.w.postMessage('go ' + (depth ? `depth ${depth} ` : '') + 'movetime ' + ms);
    }) : [];
    return this.chain = this.chain.then(run);
  }
  stop() { if (this.job) this.w.postMessage('stop') }
}
const fail = () => { $('stext').textContent = tx('Engine sa nepodarilo spustiť. Obnov stránku a skús znova.', 'The engine could not start. Reload the page and try again.') };
const eng = new Engine(); let ready;
// Extra engines grade several positions of a game at once: at most four
const CREW = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 4)), DEPTH = 18;   // deeper adds time, not better grades
const pool = [{e: eng, get up() { return ready }}];
function crew() { while (pool.length < CREW) { const e = new Engine(); pool.push({e, up: e.init()}); pool.at(-1).up.catch(() => {}) } return pool }

/* ---------- scores ---------- */
const show = e => e.end === 'mat' ? tx('mat', 'mate') : e.end ?? (e.mate !== undefined ? (e.mate < 0 ? '−' : '') + 'M' + Math.abs(e.mate)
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
  const m = c.history({verbose: true}).map(x => ({san: x.san, from: x.from, to: x.to, lan: x.lan, color: x.color, before: x.before, after: x.after, retake: !!x.captured}));
  m.forEach((x, i) => { const p = new Chess(x.before); x.only = p.moves().length === 1; x.check = p.isCheck(); x.retake = !!(x.retake && m[i - 1]?.took && m[i - 1].to === x.to); x.took = !!p.get(x.to) });
  if (!m.length) throw new Error('empty');
  const h = c.getHeaders();
  return {pgn, m, start: m[0].before, w: h.White || tx('Biely', 'White'), b: h.Black || tx('Čierny', 'Black'), we: h.WhiteElo, be: h.BlackElo, res: h.Result || '*', ev: []};
}
function findBook() {               // how many moves follow known opening theory
  g.book = 0; g.open = '';
  if (g.start.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w'))
    for (const m of g.m) { const n = book[key(m.after)]; if (n === undefined) break; g.book++; if (n) g.open = n }
}
function openGame(pgn, o = {}) {
  g = parse(pgn); g.sample = o.sample; findBook(); ply = o.ply ?? 0; line = []; sel = null; live = [];
  if (o.flip !== undefined) flip = o.flip;
  const old = store.get('sa-games', []).find(x => gid(x.pgn) === gid(pgn));
  if (old?.ev?.length === g.m.length + 1 && !o.fresh) g.ev = old.ev;
  const el = n => n && n !== '?' ? ` (${n})` : '';
  $('players').textContent = `${g.w}${el(g.we)} – ${g.b}${el(g.be)}, ${g.res}${g.sample ? tx(' · ukážková partia', ' · sample game') : ''}`;
  render(); analyse(o.ms ?? +$('speed').value);
}
const two = ([a, b]) => a && {...a, alt: b && {cp: b.cp, mate: b.mate}};
function keep(x) {                  // the 100 newest analyses; fewer when the browser's storage is full
  let l = [x, ...store.get('sa-games', []).filter(y => gid(y.pgn) !== gid(x.pgn))].slice(0, 100);
  while (l.length) try { return localStorage.setItem('sa-games', JSON.stringify(l)) } catch { l = l.slice(0, l.length >> 1) }
}
function doubtful(game) {            // positions around moves whose quick grade is not clear-cut
  const s = new Set();
  game.m.forEach((m, i) => {
    const j = judged(i), a = game.ev[i], me = e => m.color === 'w' ? win(e) : 100 - win(e);
    const clear = j.k === 'book' || j.k === 'forced' || j.loss > 35 || (j.loss < 1 && !m.sac && !(a.alt && a.pv[0] === m.lan && Math.abs(me(a) - me(a.alt) - 8) < 4));
    if (!clear) for (const p of [i, i + 1]) if (!(game.ev[p].d >= DEPTH) && !game.ev[p].end) s.add(p);
  });
  return [...s].sort((x, y) => x - y);
}
async function analyse(ms) {
  const id = ++run, game = g, n = g.m.length + 1; look++; pool.forEach(p => p.e.stop());
  if (game.ev.filter(Boolean).length < n) {
    $('prog').hidden = false; $('stext').textContent = tx('Spúšťam engine…', 'Starting the engine…');
    try { await ready } catch { return fail() }
    // A fast look at every position first, then full time only where a grade could still change
    const pass = async (list, time, label) => {
      let next = 0, done = 0, drawn = 0;
      await Promise.all(crew().map(async ({e: engine, up}) => {
        try { await up } catch { return }                     // an extra engine that will not start is simply not used
        while (id === run && next < list.length) {
          const i = list[next++], fen = i ? game.m[i - 1].after : game.start;
          const e = terminal(fen) ?? two(await engine.search(fen, time, 2, null, () => id === run, DEPTH));
          if (id !== run) return;
          if (e || !game.ev[i]) game.ev[i] = e ?? {cp: 0, pv: []};
          done++; $('stext').textContent = `${label} ${done} ${tx('z', 'of')} ${list.length}`; $('prog').value = done / list.length;
          if (performance.now() - drawn > 250) { drawn = performance.now(); renderPanel() }
          if (i === ply || i === ply - 1) renderBoard();
        }
      }));
    };
    await pass([...Array(n).keys()].filter(i => !game.ev[i]), ms / 5, tx('Rýchly rozbor', 'Quick look')); if (id !== run) return;
    renderPanel(); await pass(doubtful(game), ms * .6, tx('Spresňujem', 'Refining')); if (id !== run) return;
    if (!game.sample) keep({pgn: game.pgn, ev: game.ev.map(e => ({...e, pv: e.pv.slice(0, 8)})), acc: ['w', 'b'].map(c => accuracy(c, game.m.map((_, i) => judged(i))))});
  }
  $('prog').hidden = true; $('stext').textContent = tx('Rozbor hotový', 'Analysis complete'); g.done = true; render(); lookup();
}
async function lookup() {          // deeper look at the position on the board
  if (!g?.done) return;
  const id = ++look, r = run, fen = cur(); eng.stop(); live = [];
  if (terminal(fen)) return renderNote();
  try { await ready } catch { return fail() }
  const ok = () => id === look && r === run, known = line.length ? 0 : Math.min(g.ev[ply]?.d ?? 0, 16);
  await new Promise(t => setTimeout(t, 200)); if (!ok()) return;             // skip positions that are only passed through
  // Shallow guesses would make the arrow jump, so show nothing until the search is as deep as what is already known
  let last = 0; const put = v => { live = v; last = performance.now(); renderNote(); renderBar(); arrow() };
  const v = await eng.search(fen, 3000, 3, v => {
    if (!ok() || v[0].d < Math.max(12, known) || performance.now() - last < 400) return; put(v);
  }, ok, 20);
  if (ok() && v.length && (v[0].d >= known || !now())) put(v);
}
// Grade of move i (0-based), or null before it is analysed
function judged(i) {
  const a = g.ev[i], b = g.ev[i + 1], m = g.m[i]; if (!a || !b) return null;
  if (a.j?.b === b && a.j.sure) return a.j;
  m.sac ??= sacrifice(Chess, m);
  const prev = i ? judged(i - 1) : {loss: 0};
  const j = grade({white: m.color === 'w', before: a, after: b, alt: a.alt, top: a.pv[0] === m.lan, only: m.only, book: g.book > i,
    prevLoss: prev?.loss ?? 0, retake: m.retake, sac: m.sac, check: m.check});
  j.b = b; j.sure = !!(prev && (prev.sure ?? true)); j.acc = 100 * Math.exp(-0.05 * j.loss);
  Object.defineProperty(a, 'j', {value: j, configurable: true, writable: true}); return j;
}
// Game accuracy: 40% plain mean, 60% harmonic mean (which single disasters pull down). Fitted to two real chess.com reviews.
function accuracy(color, js) {
  const v = js.filter((j, i) => j && g.m[i].color === color).map(j => j.acc), n = v.length;
  return n ? (.4 * v.reduce((s, x) => s + x, 0) / n + .6 * n / v.reduce((s, x) => s + 1 / Math.max(5, x), 0)).toFixed(1) : '–';
}
// Rough game rating: strength typical for this accuracy, averaged with the player's own rating, plus or minus the result
const LEVEL = [[40, 100], [65, 200], [71, 350], [80, 1200], [90, 2100], [97, 2800], [100, 3100]];
function rating(color, js, elo) {
  if (js.filter((j, i) => j && j.k !== 'book' && g.m[i].color === color).length < 5) return '–';
  const x = Math.max(40, +accuracy(color, js)), k = Math.max(1, LEVEL.findIndex(l => l[0] >= x)), [p, q] = [LEVEL[k - 1], LEVEL[k]];
  let v = p[1] + (x - p[0]) / (q[0] - p[0]) * (q[1] - p[1]); if (+elo) v = (v + +elo) / 2;
  if (g.res === '1-0' || g.res === '0-1') v += (g.res === '1-0') === (color === 'w') ? 300 : -300;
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
  return [tx('Otvorenie', 'Opening'), tx('Stredná hra', 'Middlegame'), tx('Koncovka', 'Endgame')].map((n, k) => [n, mark(acc.w[k]), mark(acc.b[k])]);
}
const icon = k => k ? `<i class="ic" title="${G[k][0]}" style="background:${G[k][2]}">${G[k][1]}</i>` : '–';

/* ---------- drawing ---------- */
const NAMES = {p: tx('pešiak', 'pawn'), n: tx('jazdec', 'knight'), b: tx('strelec', 'bishop'), r: tx('veža', 'rook'), q: tx('dáma', 'queen'), k: tx('kráľ', 'king')};
const xy = s => { const x = s.charCodeAt(0) - 97, y = 8 - s[1]; return flip ? [7 - x, 7 - y] : [x, y] };
function renderBoard() {
  const c = new Chess(cur()), mv = line.at(-1) ?? g.m[ply - 1], j = !line.length && ply ? judged(ply - 1) : null;
  const to = sel ? c.moves({square: sel, verbose: true}).map(x => x.to) : [];
  let h = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const f = flip ? 7 - x : x, r = flip ? y + 1 : 8 - y, s = 'abcdefgh'[f] + r, p = c.get(s);
    h += `<button data-s="${s}" aria-label="${s}${p ? ' ' + (p.color === 'w' ? tx('biely ', 'white ') : tx('čierny ', 'black ')) + NAMES[p.type] : ''}" class="${(f + r) % 2 ? 'd' : ''} ${mv && (s === mv.from || s === mv.to) ? 'last' : ''} ${s === sel ? 'sel' : ''} ${to.includes(s) ? 'to' : ''}"${j && mv && (s === mv.from || s === mv.to) ? ` style="--hl:${G[j.k][2]}"` : ''}>`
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
  $('bar').setAttribute('aria-label', tx('Hodnotenie ', 'Evaluation ') + (e ? show(e) : tx('zatiaľ nie je', 'not available yet')));
}
const sans = (fen, pv) => { const c = new Chess(fen), o = []; try { for (const u of pv.slice(0, 8)) o.push(c.move({from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4]}).san) } catch {} return o };
function why(j, i, best) {
  const m = g.m[i], a = g.ev[i], b = g.ev[i + 1], s = m.color === 'w' ? 1 : -1, o = [];
  if (b.end === 'mat') return tx('Šach mat.', 'Checkmate.');
  if (j.k === 'book') return g.open + '.';
  if (j.k === 'brill') return tx('Obetuje materiál a obeť vychádza.', 'Sacrifices material, and the sacrifice works.');
  if (j.k === 'great') return tx('Jediný naozaj dobrý ťah v tejto pozícii.', 'The only really good move in this position.');
  if (j.k === 'forced') return tx('Iný možný ťah nebol.', 'There was no other legal move.');
  if (['best', 'exc', 'good'].includes(j.k)) return j.loss && best !== m.san ? tx(`Engine by hral ${best}.`, `The engine would play ${best}.`) : '';
  if (a.mate * s > 0 && !(b.mate * s > 0)) o.push(tx(`Prehliadnutý mat ${Math.abs(a.mate)}. ťahom.`, `Missed mate in ${Math.abs(a.mate)}.`));
  if (best && best !== m.san) o.push(tx(`Lepšie bolo ${best}.`, `${best} was better.`));
  const reply = sans(m.after, b.pv)[0];
  if (reply) o.push(b.mate * s < 0 ? tx(`Súper má vynútený mat, začína ${reply}.`, `The opponent has a forced mate, starting with ${reply}.`) : tx(`Súper má silnú odpoveď ${reply}.`, `The opponent has the strong reply ${reply}.`));
  return o.join(' ');
}
function renderNote() {
  let t;
  if (line.length) t = tx('Skúšaš vlastný variant: ', 'Your own line: ') + line.map(x => x.san).join(' ');
  else if (!ply) t = tx('Začiatok partie. Ťukni na ťah, na graf alebo na figúrku.', 'Start of the game. Tap a move, the graph or a piece.');
  else {
    const i = ply - 1, j = judged(i), m = g.m[i], best = g.ev[i] && sans(m.before, g.ev[i].pv)[0];
    t = `${Math.ceil(ply / 2)}${m.color === 'w' ? '.' : '…'} ${m.san}` + (j ? `: ${j.k === 'blun' || j.k === 'mist' || j.k === 'inacc' || j.k === 'miss' ? G[j.k][0].toLowerCase() : G[j.k][0].toLowerCase() + tx(' ťah', ' move')}. ` + why(j, i, best) : tx(': čaká na rozbor', ': waiting for analysis'));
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
    <tr class="acc"><th>${tx('Presnosť', 'Accuracy')}</th><td><b class="wb">${acc('w')}</b></td><td></td><td><b class="bb">${acc('b')}</b></td></tr></tbody><tbody>`
    + Object.entries(G).map(([k, q]) => `<tr style="--c:${q[2]}"><th>${q[0]}</th><td>${n('w', k)}</td><td>${icon(k)}</td><td>${n('b', k)}</td></tr>`).join('')
    + `</tbody><tbody><tr class="acc"><th>${tx('Rating partie (odhad)', 'Game rating (estimate)')}</th><td><b class="wb">${rating('w', js, g.we)}</b></td><td></td><td><b class="bb">${rating('b', js, g.be)}</b></td></tr>`
    + phases(js).map(([t, w, b]) => `<tr><th>${t}</th><td>${icon(w)}</td><td></td><td>${icon(b)}</td></tr>`).join('') + '</tbody></table>';
  const top = js.map((j, i) => ({j, i})).filter(x => BAD.includes(x.j?.k)).sort((a, b) => b.j.loss - a.j.loss).slice(0, 6).sort((a, b) => a.i - b.i);
  $('key').innerHTML = top.length ? `<h2>${tx('Kľúčové momenty', 'Key moments')}</h2><div>` + top.map(({j, i}) => `<button data-p="${i + 1}" style="color:${G[j.k][2]}">${(i >> 1) + 1}${g.m[i].color === 'w' ? '.' : '…'} ${g.m[i].san} ${G[j.k][1]}</button>`).join('') + '</div>' : '';
  let h = '', off = g.m[0].color === 'b' ? 1 : 0;
  g.m.forEach((m, i) => {
    if (!((i + off) % 2) || !i) h += `<span>${((i + off) >> 1) + 1}.</span>` + (off && !i ? '<span>…</span>' : '');
    const j = js[i]; h += `<button data-p="${i + 1}" >${m.san}${j && G[j.k][1] ? `<em style="--c:${G[j.k][2]}">${G[j.k][1]}</em>` : ''}</button>`;
  });
  $('moves').innerHTML = h; $('opening').textContent = g.open; graph(js); cursor(); renderNote();
}
function cursor() {                  // the part of the panel that follows the board
  $('moves').querySelector('.on')?.classList.remove('on'); $('moves').querySelector(`[data-p="${ply}"]`)?.classList.add('on');
  const c = $('cursor'), x = ply / g.m.length * ($('graph').clientWidth || 400); c?.setAttribute('x1', x); c?.setAttribute('x2', x);
}
function graph(js) {
  const s = $('graph'), W = s.clientWidth || 400, H = 110, n = g.m.length, x = i => i / n * W, y = e => H - win(e) / 100 * H;
  const p = g.ev.map((e, i) => [x(i), y(e)]);
  s.setAttribute('viewBox', `0 0 ${W} ${H}`);
  s.innerHTML = (p.length ? `<path fill="#fff" d="M0,${H} ${p.map(q => 'L' + q).join(' ')} L${p.at(-1)[0]},${H}Z"/>` : '')
    + `<line x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#8b8987"/>`
    + js.map((j, i) => ['brill', ...BAD].includes(j?.k) ? `<circle cx="${x(i + 1)}" cy="${y(g.ev[i + 1])}" r="5" fill="${G[j.k][2]}" stroke="#262522"/>` : '').join('')
    + `<line id="cursor" x1="${x(ply)}" x2="${x(ply)}" y2="${H}" stroke="#81b64c" stroke-width="3"/>`;
}
const render = () => { renderBoard(); renderPanel() }, move = () => { renderBoard(); cursor(); renderNote() };
function go(p) { ply = Math.max(0, Math.min(g.m.length, p)); line = []; sel = null; live = []; move(); lookup() }
const step = d => line.length && d < 0 ? (line.pop(), sel = null, live = [], move(), lookup()) : line.length ? 0 : go(ply + d);

/* ---------- input ---------- */
$('board').onclick = e => {
  const s = e.target.closest('[data-s]')?.dataset.s; if (!s) return;
  const c = new Chess(cur());
  if (sel && sel !== s) {
    try {
      const m = c.move({from: sel, to: s, promotion: 'q'}); sel = null;
      if (!line.length && g.m[ply]?.lan === m.lan) return go(ply + 1);
      line.push({san: m.san, from: m.from, to: m.to, after: m.after}); live = []; move(); return lookup();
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
  const e = v => v ? show(v) : '-', say = t => { $('copy').textContent = t; setTimeout(() => { $('copy').textContent = tx('Kopírovať rozbor', 'Copy analysis') }, 2500) };
  if (!g.done) return say(tx('Počkaj, kým sa rozbor dokončí', 'Wait until the analysis is complete'));
  const rows = g.m.map((m, i) => `${i + 1} ${m.san} ${judged(i).k} ${e(g.ev[i + 1])} best=${g.ev[i].pv[0] ?? '-'} ${e(g.ev[i])} alt=${e(g.ev[i].alt)} d=${g.ev[i].d ?? '-'}`);
  try { await navigator.clipboard.writeText([g.pgn, '', $('summary').innerText.replace(/\s*\n\s*/g, '\n'), '', ...rows].join('\n')); say(tx('Skopírované', 'Copied')) }
  catch { say(tx('Kopírovanie sa nepodarilo', 'Copying failed')) }
};
$('back').onclick = () => go(ply);
document.addEventListener('keydown', e => {
  if (busyDialog()) return;
  const f = {ArrowLeft: 'prev', ArrowRight: 'next', Home: 'first', End: 'last'}[e.key]; if (f) { e.preventDefault(); NAV[f]() }
});
$('open').onclick = () => {
  $('err').textContent = '';
  $('saved').innerHTML = store.get('sa-games', []).length ? `<h2>${tx('Naposledy', 'Recent')}</h2>` : '';
  for (const x of store.get('sa-games', []).slice(0, 10)) {
    let q; try { q = parse(x.pgn) } catch { continue }
    const b = document.createElement('button'); b.type = 'button'; b.textContent = `${q.w} – ${q.b}, ${q.res} (${Math.ceil(q.m.length / 2)} ${tx('ťahov', 'moves')})`;
    b.onclick = () => { openGame(x.pgn); $('dlg').close() }; $('saved').append(b);
  }
  $('dlg').showModal();
};
// One tap: read the clipboard (iPadOS asks to confirm with its own "Paste" bubble) and analyse it
$('paste').hidden = hosted || !navigator.clipboard?.readText;
$('paste').onclick = async () => {
  let t = '', bad = ''; try { t = (await navigator.clipboard.readText()).trim(); if (!t) bad = tx('V schránke nie je žiadny text. Skopíruj najprv odkaz z chess.com.', 'The clipboard has no text. Copy a link from chess.com first.') }
  catch { bad = tx('Schránku sa nepodarilo prečítať. Ťukni znova a potvrď Vložiť, alebo text vlož ručne.', 'The clipboard could not be read. Tap again and confirm Paste, or paste the text by hand.') }
  $('open').click();
  if (bad) return $('err').textContent = bad;
  $('pgn').value = t; $('form').requestSubmit();
};
$('close').onclick = () => $('dlg').close();
$('speed').value = store.get('sa-speed', '2000');
const reset = () => { $('name').value = store.get('sa-user', ''); $('speed').value = store.get('sa-speed', '2000'); $('lang').value = tx('sk', 'en') };
const save = () => {                 // returns whether the player changed
  store.set('sa-speed', $('speed').value); const n = $('name').value.trim(), old = store.get('sa-user', '');
  if (!n || hosted || n.toLowerCase() === old.toLowerCase()) return false;
  store.set('sa-user', n); store.set('sa-last', ''); store.set('sa-x', null); $('user').value = n; return true;
};
$('nameset').hidden = hosted; $('gear').onclick = () => { reset(); $('set').showModal() };
$('sclose').onclick = () => $('set').close(); $('set').onclose = reset;
$('sform').onsubmit = e => { e.preventDefault(); const other = save(), lang = $('lang').value; $('set').close();
  if (lang !== tx('sk', 'en')) { store.set('sa-lang', lang); return location.reload() }
  other ? latest(false) : toast(tx('Uložené.', 'Saved.')) };
$('redo').onclick = () => { save(); $('set').close(); openGame(g.pgn, {fresh: true, sample: g.sample, flip}) };
const HOW = tx('Otvor odkaz v Safari, na stránke partie ťukni na Zdieľať, prepni na PGN, skopíruj ho a vlož sem.', 'Open the link in your browser, tap Share on the game page, switch to PGN, copy it and paste it here.');
$('form').onsubmit = async e => {
  e.preventDefault(); const t = $('pgn').value.trim(), err = m => { $('err').textContent = m };
  const id = t.match(/chess\.com\/(?:[\w-]+\/)*(\d{6,})/)?.[1];
  if (id && !/^\s*\[|\b1\./.test(t)) {          // a shared link such as "Check out this #chess game: a vs b - https://…"
    if (hosted) return err(tx('Táto verzia nemá prístup na chess.com, preto odkaz nenačíta. ', 'This version cannot reach chess.com, so it cannot load links. ') + HOW);
    const names = t.match(/([\w-]+) vs\.? ([\w-]+)/i), who = names ? names.slice(1, 3) : [$('user').value.trim()].filter(Boolean);
    if (!who.length) return err(tx('Vlož celý zdieľaný text aj s menami hráčov, aby som partiu našiel.', 'Paste the whole shared text including the player names, so the game can be found.'));
    err(tx('Hľadám partiu…', 'Looking for the game…'));
    try {
      const x = await findGame(id, who[0]); if (!x) return err(tx('Partiu som nenašiel. Musí byť dohraná a najviac rok stará. ', 'Game not found. It must be finished and at most a year old. ') + HOW);
      const me = store.get('sa-user', '').toLowerCase();
      openGame(x.pgn, {flip: !!me && x.black.username.toLowerCase() === me}); $('pgn').value = ''; $('dlg').close();
    } catch { err(tx('chess.com neodpovedá alebo sa partia nedá prečítať. ', 'chess.com is not responding, or the game cannot be read. ') + HOW) }
    return;
  }
  try { openGame(t, {fresh: true}); $('pgn').value = ''; $('dlg').close() }
  catch { err(t ? tx('Toto PGN sa nedá prečítať. Skopíruj ho z chess.com celé. Varianty ako Chess960 nefungujú.', 'This PGN cannot be read. Copy all of it from chess.com. Variants such as Chess960 do not work.') : tx('Najprv vlož PGN alebo odkaz.', 'Paste a PGN or a link first.')) }
};

/* ---------- chess.com import (only when self-hosted) ---------- */
const get = async url => { const r = await fetch(url, {cache: 'no-cache'}); if (!r.ok) throw r; return r.json() };
const months = async u => (await get(`https://api.chess.com/pub/player/${encodeURIComponent(u.toLowerCase())}/games/archives`)).archives.reverse();
// The same game can come from two places with different links, so tell games apart by players and start
const tag = (pgn, k) => pgn?.match(new RegExp(`^\\[${k} "(.*)"\\]`, 'm'))?.[1] ?? '';
const gid = pgn => tag(pgn, 'UTCTime') ? ['White', 'Black', 'UTCDate', 'UTCTime'].map(k => tag(pgn, k)).join('|') : pgn;
function fromFile(text) {            // the month's PGN file in the shape of the month's list
  return text.split(/\n\s*\n(?=\[Event )/).filter(p => tag(p, 'EndDate')).map(p => {
    const [s, inc] = tag(p, 'TimeControl').split('+'), t = +s + 40 * (inc ?? 0), res = tag(p, 'Result'), left = /abandoned/.test(tag(p, 'Termination'));
    const who = (c, won) => ({username: tag(p, c), rating: +tag(p, c + 'Elo'), result: res === won ? 'win' : left ? 'abandoned' : 'lost'});
    return {url: tag(p, 'Link'), pgn: p.trim() + '\n', rules: tag(p, 'Variant') ? 'other' : 'chess', end_time: Date.parse(`${tag(p, 'EndDate').replaceAll('.', '-')}T${tag(p, 'EndTime').slice(0, 8)}Z`) / 1000,
      time_class: s.includes('/') ? 'daily' : t < 180 ? 'bullet' : t < 600 ? 'blitz' : 'rapid', white: who('White', '1-0'), black: who('Black', '0-1')};
  });
}
// chess.com answers a question with the same copy for up to half an hour after it was first asked. So asking early
// spoils the answer for the game being played. The month's list is asked first; the month's file and the list of games
// at one time control are separate copies, kept in reserve. 'sa-asked' remembers when each was last used
const using = k => store.set('sa-asked', {...store.get('sa-asked', {}), [k]: Date.now()});
async function fileOf(a) {
  using('file'); const r = await fetch(a + '/pgn', {cache: 'no-cache'}); if (!r.ok) throw r; return fromFile(await r.text());
}
async function kindOf(u, pgn) {      // games at the time control of the last known one
  const t = tag(pgn, 'TimeControl').match(/^(\d+)(?:\+(\d+))?$/); if (!t) return [];
  using('kind'); return (await get(`https://api.chess.com/pub/player/${encodeURIComponent(u)}/games/live/${t[1]}/${t[2] ?? 0}`)).games;
}
async function month(a, both) {
  let list = [], bad; try { list = (await get(a)).games } catch (e) { bad = e }
  if (both || bad) try {
    const have = new Set(list.map(x => gid(x.pgn))); list = list.concat((await fileOf(a)).filter(x => !have.has(gid(x.pgn))));
  } catch { if (bad) throw bad }
  return list;
}
async function findGame(id, user) {
  for (const a of (await months(user)).slice(0, 12)) { const x = (await get(a)).games.find(q => q.url.endsWith('/' + id)); if (x) return x }
}
if (hosted) $('hint').textContent = tx('Odkaz nestačí, treba PGN. ', 'A link is not enough, the PGN is needed. ') + HOW; $('user').value = store.get('sa-user', '');
// A game abandoned at once can come without moves; it is listed but cannot be analysed
const played = x => /(^|\s)1\.\s*[a-hNO]/.test((x.pgn ?? '').replace(/^\[.*$/gm, ''));
// History: every standard game of the player, newest first, 30 at a time
let H = null;
const TYPE = {bullet: 'Bullet', blitz: 'Blitz', rapid: 'Rapid', daily: tx('Denná', 'Daily')}, RES = [[tx('Výhra', 'Win'), '#81b64c'], [tx('Prehra', 'Loss'), '#fa412d'], [tx('Remíza', 'Draw'), '#8b8987']];
async function more() {
  const h = H; $('more').disabled = true; $('more').textContent = tx('Načítavam…', 'Loading…'); $('more').hidden = false; $('herr').textContent = '';
  try {
    h.arch ??= await months(h.u); const had = h.u === store.get('sa-user', '').toLowerCase() && !h.top && store.get('sa-x', null);
    while (h.q.length < 30 && h.arch.length) {
      h.q.push(...(await month(h.arch[0], h.both)).filter(x => x.rules === 'chess').sort((x, y) => y.end_time - x.end_time)); h.arch.shift();
      if (h.both && h.q[0]) try {
        const have = new Set(h.q.map(x => gid(x.pgn))), top = h.q[0].end_time;
        h.q.unshift(...(await kindOf(h.u, h.q[0].pgn)).filter(x => x.rules === 'chess' && x.end_time > top && !have.has(gid(x.pgn))).sort((x, y) => y.end_time - x.end_time));
      } catch {}
      h.both = false;
    }
    if (had && h.q[0]?.end_time < had.end_time) h.q.unshift(had);
    h.top ??= h.q[0]?.end_time; if (h !== H) return; if (!store.get('sa-user', '')) store.set('sa-user', h.u); const saved = store.get('sa-games', []);
    for (const x of h.q.splice(0, 30)) {
      const black = x.black.username.toLowerCase() === h.u, [me, op] = black ? [x.black, x.white] : [x.white, x.black];
      const k = me.result === 'win' ? 0 : op.result === 'win' ? 1 : 2, s = saved.find(y => gid(y.pgn) === gid(x.pgn)), acc = s?.acc?.[+black]; h.n[k]++;
      const b = document.createElement('button'), c = (t, n) => { const e = document.createElement('span'); e.className = n; e.textContent = t; b.append(e); return e };
      c(RES[k][0], 'res').style.background = RES[k][1]; c(`${op.username} (${op.rating})`, 'op');
      c([black ? tx('čierne', 'black') : tx('biele', 'white'), TYPE[x.time_class] ?? x.time_class, ...([me.result, op.result].includes('abandoned') ? [tx('opustená', 'abandoned')] : []), new Date(x.end_time * 1000).toLocaleString(LOCALE, {day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'})].join(' · '), 'inf');
      b.disabled = !played(x);
      c(b.disabled ? tx('bez ťahov', 'no moves') : s ? acc && acc !== '–' ? acc + ' %' : tx('rozobraté', 'analysed') : '', 'ac');
      b.onclick = () => { try { openGame(x.pgn, {flip: black}); $('hist').close(); scrollTo(0, 0) } catch { $('herr').textContent = tx('Túto partiu sa nedá otvoriť.', 'This game cannot be opened.') } };
      $('games').append(b);
    }
    const all = h.n[0] + h.n[1] + h.n[2];
    $('tally').textContent = all ? tx(`Zobrazených ${all}: výhry ${h.n[0]}, prehry ${h.n[1]}, remízy ${h.n[2]}`, `Showing ${all}: ${h.n[0]} won, ${h.n[1]} lost, ${h.n[2]} drawn`) : tx('Žiadne partie sa nenašli.', 'No games found.');
    $('more').hidden = !h.q.length && !h.arch.length;
    if (!h.asked) { h.asked = true; const t = await missing(h.u, h.top ?? 0); if (t && h === H) $('late').textContent = tx(`chess.com eviduje novšiu partiu z ${clock(t)}, ale jej ťahy ešte nezverejnil. Skús Načítať partie neskôr.`, `chess.com has a newer game from ${clock(t)}, but has not published its moves yet. Try Load games later.`) }
  } catch (e) {
    if (h !== H) return;
    $('herr').textContent = e.status === 404 ? tx('Taký hráč na chess.com nie je. Oprav meno.', 'There is no such player on chess.com. Correct the name.') : tx('chess.com neodpovedá. Skús to o chvíľu znova. Už rozobraté partie nájdeš v okne Nová partia.', 'chess.com is not responding. Try again in a moment. Games you already analysed are under New game.'); $('more').hidden = e.status === 404;
  } finally { if (h === H) { $('more').disabled = false; $('more').textContent = tx('Staršie partie', 'Older games') } }
}
function historyOf(u, both) { H = {both, u: u.trim().toLowerCase(), arch: null, q: [], n: [0, 0, 0]}; $('games').textContent = $('tally').textContent = $('late').textContent = ''; if (H.u) return more() }
$('mine').hidden = hosted;
$('fresh').onclick = async () => { $('fresh').classList.add('spin'); await historyOf($('user').value, true); $('fresh').classList.remove('spin') }; $('mine').onclick = () => { $('user').value = store.get('sa-user', ''); $('hist').showModal(); $('hist').focus(); historyOf($('user').value) };
function welcome() { $('hist').showModal(); $('tally').textContent = tx('Vitaj! Napíš svoje meno na chess.com a uvidíš svoje partie. Stačí raz, zmeniť ho môžeš v nastaveniach (ozubené koliesko).', 'Welcome! Enter your chess.com username to see your games. Once is enough; you can change it in the settings (the gear).') }
$('who').onsubmit = e => { e.preventDefault(); $('user').blur(); historyOf($('user').value, true) };
$('more').onclick = more; $('hclose').onclick = () => $('hist').close();

// The newest finished game of the saved player. auto 'start' always shows it, 'return' only one not opened yet; false is the button
const busyDialog = () => $('dlg').open || $('hist').open || $('set').open;
let busy = false;
// chess.com updates a player's statistics at once but the list of games sometimes later.
// Returns the time of a game that is already counted there and still missing from the list.
const clock = t => new Date(t * 1000).toLocaleString(LOCALE, {day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit'});
async function missing(u, newest) {
  try {
    const s = await get(`https://api.chess.com/pub/player/${encodeURIComponent(u)}/stats`);
    const t = Math.max(0, ...['chess_daily', 'chess_rapid', 'chess_blitz', 'chess_bullet'].map(k => s[k]?.last?.date ?? 0));
    return t > newest + 60 ? t : 0;
  } catch { return 0 }
}
// Looks when the app opens, comes back or the button is tapped; after the last two also once a minute for half an hour while it is on screen
let again = 0, tries = 0, told = '';
function retry() { clearTimeout(again); if (tries++ < 30) again = setTimeout(() => document.hidden ? 0 : latest('retry'), 60000) }
const LAST = tx('Posledná partia', 'Last game');
async function latest(auto) {
  const u = store.get('sa-user', '').toLowerCase(), ask = m => { if (!auto) toast(m) };
  if (!u) { if (!auto) welcome(); return }
  if (busy) return; busy = true; clearTimeout(again); if (auto !== 'retry') tries = 0; $('last').textContent = tx('Hľadám…', 'Looking…'); let said = LAST;
  try {
    const list = (await months(u)).slice(0, 3), seen = store.get('sa-last', '');
    const top = l => l.filter(q => q.rules === 'chess' && played(q)).sort((p, q) => q.end_time - p.end_time)[0];
    const had = store.get('sa-x', null), later = x => had && had.end_time > (x?.end_time ?? 0) ? had : x;   // an old copy must not hide a newer game
    let x; for (const a of list) if (x = top(await month(a))) break;
    x = later(x);
    const known = () => !x || gid(x.pgn) === seen || gid(x.pgn) === gid(g?.pgn), asked = store.get('sa-asked', {});
    const spare = auto === 'retry' ? [] : [['file', () => fileOf(list[0])], ['kind', () => kindOf(u, x?.pgn)]].sort((p, q) => (asked[p[0]] ?? 0) - (asked[q[0]] ?? 0));
    for (const [k, load] of auto ? spare.filter(([k]) => Date.now() - (asked[k] ?? 0) > 1.8e6).slice(0, 1) : spare) {   // by itself only one, and only when its copy has run out
      if (!known()) break;
      try { const y = top(await load()); if (y && y.end_time > (x?.end_time ?? 0)) x = y } catch {}
    }
    if (!x) return ask(tx('Za posledné mesiace som nenašiel žiadnu dohranú partiu.', 'No finished game found in the last months.'));
    store.set('sa-x', x);
    const me = x.black.username.toLowerCase() === u, when = clock(x.end_time);
    const what = `${(me ? x.white : x.black).username}, ${tx('dohraná', 'finished')} ${when}`;
    if (auto && (busyDialog() || (auto !== 'start' && gid(x.pgn) === seen))) return;
    if (auto === 'retry' && (ply || line.length)) { if (told !== gid(x.pgn)) toast(tx(`Nová partia je tu: ${what}. Ťukni na Posledná partia.`, `A new game is here: ${what}. Tap Last game.`)); told = gid(x.pgn); return }
    if (g && gid(g.pgn) === gid(x.pgn)) { store.set('sa-last', gid(x.pgn)); if (!auto) said = tx('Nič nové', 'Nothing new'); return }
    openGame(x.pgn, {flip: me}); store.set('sa-last', gid(x.pgn));
  } catch (e) { ask(e.status === 404 ? tx('Taký hráč na chess.com nie je. Oprav ho v nastaveniach (ozubené koliesko).', 'There is no such player on chess.com. Correct the name in the settings (the gear).') : tx('chess.com neodpovedá. Skús to o chvíľu znova.', 'chess.com is not responding. Try again in a moment.')) }
  finally { busy = false; if (auto !== 'start') retry(); $('last').textContent = said; if (said !== LAST) setTimeout(() => { if (!busy) $('last').textContent = LAST }, 2000) }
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
// A Home Screen app can stay open for days, so whenever it comes back it looks for a newer version and offers it
const online = async () => +(await (await fetch('app.js?check', {cache: 'no-store'})).text()).match(/VERSION = (\d+)/)[1];
let hide; const toast = t => { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(hide); hide = setTimeout(() => { $('toast').hidden = true }, 6000) };
$('ver').textContent = tx('verzia ', 'version ') + VERSION; $('ver').hidden = hosted;
const offer = v => { $('newver').textContent = tx(`Je tu nová verzia ${v}.`, `Version ${v} is available.`); $('update').hidden = false };
$('upnow').onclick = () => { $('upnow').textContent = tx('Aktualizujem…', 'Updating…'); location.reload() }; $('uplater').onclick = () => { $('update').hidden = true };
$('ver').onclick = async () => {
  try { const v = await online(); if (v > VERSION) { toast(tx(`Sťahujem verziu ${v}…`, `Downloading version ${v}…`)); location.reload() } else toast(tx(`Máš najnovšiu verziu (${VERSION}).`, `You have the latest version (${VERSION}).`)) }
  catch { toast(tx('Teraz sa to nedá overiť. Skontroluj internet.', 'This cannot be checked right now. Check your connection.')) }
};
if (!hosted) {
  if (store.get('sa-ver', VERSION) < VERSION) toast(tx(`Aplikácia sa aktualizovala na verziu ${VERSION}.`, `The app was updated to version ${VERSION}.`));
  store.set('sa-ver', VERSION);
  let asking = false, asked = 0;
  const check = async (left = 4) => {  // right after waking up the network may not be ready, so try again shortly
    if (document.hidden || asking) return; asking = true; asked = Date.now(); let failed = false;
    try { const v = await online(); if (v > VERSION) offer(v) } catch { failed = true }
    asking = false; if (failed && left) setTimeout(check, 4000, left - 1);
  };
  const back = () => { if (Date.now() - asked > 3000) check() };
  document.addEventListener('visibilitychange', back); addEventListener('pageshow', back); addEventListener('focus', back); addEventListener('online', back);
  setInterval(check, 300000); check();
}
// Pulling the page down at its top, or up at its very end, looks for a new game as well
let pull = null;
const edge = () => scrollY <= 0 ? 1 : scrollY + innerHeight >= document.documentElement.scrollHeight - 2 ? -1 : 0;
const dragged = e => pull && edge() === pull.way && !busyDialog() ? pull.way * (e.touches[0].clientY - pull.y) - 2 * Math.abs(e.touches[0].clientX - pull.x) : 0;
const far = d => { $('pull').hidden = d < 24; $('pull').style.setProperty('--d', Math.min(d, 110) / 2 + 'px'); $('pull').classList.toggle('go', d >= 110) };
addEventListener('touchstart', e => {
  const way = edge(); pull = !hosted && e.touches.length === 1 && way ? {way, x: e.touches[0].clientX, y: e.touches[0].clientY} : null; $('pull').classList.toggle('up', way < 0);
}, {passive: true});
addEventListener('touchmove', e => { if (pull) far(dragged(e)) }, {passive: true});
addEventListener('touchend', () => { const go = pull && !$('pull').hidden && $('pull').classList.contains('go'); pull = null; far(0); if (go) latest(false) });
addEventListener('touchcancel', () => { pull = null; far(0) });
if (!hosted) store.get('sa-user', '') ? latest('start') : welcome();
if (!hosted) document.addEventListener('visibilitychange', () => { if (!document.hidden && store.get('sa-user', '')) latest('return') });
if (!hosted && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
document.addEventListener('dblclick', e => e.preventDefault());
