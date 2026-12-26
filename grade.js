// Move grading, kept apart from the page so it can be checked against real reviews.
// Scores are {cp} or {mate} from White's side.
export const win = e => e.mate !== undefined ? (e.mate > 0 ? 100 : 0) : 100 / (1 + Math.exp(-0.00368208 * e.cp));
export const BOUNDS = {exc: 2, good: 4, inacc: 8, mist: 25};   // lost winning chance, in points

// m: white, before, after, alt (second best score), top (engine's first choice), only (one legal move), book,
//    prevLoss (what the opponent's last move gave away), retake, sac, check (was in check)
export function grade(m) {
  const me = e => m.white ? win(e) : 100 - win(e), mate = e => e?.mate === undefined ? 0 : m.white ? e.mate : -e.mate;
  const a = me(m.before), b = me(m.after), had = mate(m.before), has = mate(m.after);
  const loss = m.top || m.only ? 0 : Math.max(0, a - b), r = k => ({k, loss});
  if (m.after.end === 'mat') return r('best');
  if (m.book && loss < 10) return r('book');
  if (m.only) return r('forced');
  // a sacrifice that keeps the advantage; being forced out of check is no sacrifice
  // 'left': a piece already under attack was left there on purpose; counted only while clearly winning
  const sound = m.sac === 'left' ? a >= 95 && b >= 85 && loss < BOUNDS.inacc : m.sac && b >= 50 && loss < BOUNDS.inacc;
  if (sound && !m.check && !(had > 0 && (!has || mate(m.alt) > 0))) return r('brill');
  if (m.top) return r(m.alt && b >= 45 && a - me(m.alt) >= BOUNDS.inacc && !m.retake ? 'great' : 'best');
  if (had > 0 && had <= 2 && !(has > 0 && has <= had - 1)) return r('miss');          // let a mate in one or two go
  if (has < 0 && has >= -3 && !(had < 0 && had >= -4)) return r(loss >= BOUNDS.mist ? 'blun' : 'mist');   // walked into a quick mate
  if (loss >= BOUNDS.inacc && m.prevLoss >= BOUNDS.inacc && a >= 60) return r('miss');   // the opponent slipped and it was not used
  return r(loss < BOUNDS.exc ? 'exc' : loss < BOUNDS.good ? 'good' : loss < BOUNDS.inacc ? 'inacc' : loss < BOUNDS.mist ? 'mist' : 'blun');
}

// Would the opponent win material by capturing after this move? 'new': the move itself puts the piece at risk,
// 'left': it was attacked already and the move ignores that, false: nothing worth two pawns is on offer
const VAL = {p: 1, n: 3, b: 3, r: 5, q: 9, k: 99};
function gain(c, sq) {                  // best material the side to move wins by a capture, as {square: value}
  const out = {};
  for (const x of c.moves({verbose: true})) {
    if (!x.captured || x.captured === 'p' || x.captured === 'k' || (sq && x.to !== sq)) continue;
    c.move(x); const back = c.moves({verbose: true}).some(y => y.to === x.to); c.undo();
    out[x.to] = Math.max(out[x.to] ?? 0, VAL[x.captured] - (back ? VAL[x.piece] : 0));
  }
  return out;
}
export function sacrifice(Chess, m) {
  const before = new Chess(m.before), hit = before.get(m.to), got = hit ? VAL[hit.type] : 0;
  const now = gain(new Chess(m.after)); let old = {};
  try { const f = m.before.split(' '); f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-'; old = gain(new Chess(f.join(' '))) } catch {}
  const hits = Object.entries(now).filter(([, v]) => v - got >= 2);
  return hits.some(([sq]) => sq === m.to || (old[sq] ?? 0) < 2) ? 'new' : hits.length ? 'left' : false;
}
