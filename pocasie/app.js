// Forecast = the median of five weather models, so one model that is off does not spoil it
const MODELS = {ecmwf_ifs025: 'ECMWF (Európa)', icon_seamless: 'ICON (Nemecko)', meteofrance_seamless: 'Météo-France', ukmo_seamless: 'UK Met Office', gfs_seamless: 'GFS (USA)'};
const $ = id => document.getElementById(id), KEYS = Object.keys(MODELS);
const esc = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt()};`);
const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage['pocasie-' + k] ?? 'null'); localStorage['pocasie-' + k] = JSON.stringify(v) } catch { return null } };
const median = a => { a = a.filter(x => x != null).sort((x, y) => x - y); const m = a.length >> 1; return a.length ? a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2 : null };
// A code is a category, so take a real one rather than an average
const middle = a => { a = a.filter(x => x != null).sort((x, y) => x - y); return a.length ? a[(a.length - 1) >> 1] : null };
const vals = (o, k, i) => KEYS.map(m => o[k + '_' + m]?.[i] ?? null);
const deg = x => x == null ? '–' : (Math.round(x) || 0) + '°';
const num = (x, d = 0) => x == null ? '–' : x.toLocaleString('sk', {maximumFractionDigits: d});

const kind = c => c == null ? 'cloud' : c <= 1 ? 'clear' : c <= 48 ? 'cloud' : (c >= 71 && c <= 77) || c === 85 || c === 86 ? 'snow' : 'rain';
const text = (c, day = 1) => c == null ? '' : c === 0 ? (day ? 'Slnečno' : 'Jasno') : c === 1 ? 'Prevažne jasno' : c === 2 ? 'Polooblačno' : c === 3 ? 'Zamračené' : c <= 48 ? 'Hmla' : c <= 55 ? 'Mrholenie' : c <= 57 ? 'Mrznúce mrholenie' : c <= 65 ? 'Dážď' : c <= 67 ? 'Mrznúci dážď' : c <= 77 ? 'Sneženie' : c <= 82 ? 'Prehánky' : c <= 86 ? 'Snehové prehánky' : 'Búrka';
function icon(c, day = 1) {
  const sun = day ? '<circle cx="12" cy="12" r="5.5" fill="#ffd166"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M5 5l1.7 1.7M17.3 17.3L19 19M5 19l1.7-1.7M17.3 6.7L19 5" stroke="#ffd166" stroke-width="1.8" stroke-linecap="round"/>' : '<path d="M19 14.5A8 8 0 0 1 9.5 5a8 8 0 1 0 9.5 9.5z" fill="#e6ebff"/>';
  const cloud = y => `<path transform="translate(0 ${y})" d="M7 18a4 4 0 0 1-.3-8A5.5 5.5 0 0 1 17.300 9.500 4.300 4.300 0 0 1 17 18z" fill="#eef3f8"/>`;
  const lines = (col, d) => `<path d="${d}" stroke="${col}" stroke-width="1.9" stroke-linecap="round" fill="none"/>`;
  const k = kind(c);
  const body = k === 'clear' ? sun : c === 2 ? `<g transform="translate(6 -2) scale(.75)">${sun}</g>${cloud(2)}` : c >= 45 && c <= 48 ? cloud(-4) + lines('#eef3f8', 'M5 17.500h14M7 21h10') : k === 'cloud' ? cloud(0)
    : cloud(-4) + (k === 'snow' ? lines('#fff', 'M8 18v.01M12 18v.01M16 18v.01M10 21.500v.01M14 21.500v.01') : c >= 95 ? lines('#ffd166', 'M12.500 15.500l-2 3.500h3l-2 3.500') : lines('#8fd0ff', 'M8.500 17l-1 4M12.500 17l-1 4M16.500 17l-1 4'));
  return `<svg viewBox="0 0 24 24" width="28" height="28" role="img" aria-label="${text(c, day)}">${body}</svg>`;
}
function agree(a, few = 3) {
  a = a.filter(x => x != null);
  if (a.length < few) return ['', 'Málo modelov na porovnanie'];
  const s = Math.max(...a) - Math.min(...a);
  return s <= 2.5 ? ['good', 'Modely sa zhodujú'] : s <= 5 ? ['mid', 'Modely sa trochu líšia'] : ['bad', 'Modely sa výrazne líšia'];
}

let place = store('place') ?? {name: 'Bratislava', lat: 48.1486, lon: 17.1077}, places = store('places') ?? [], run = 0, loaded = 0;
const same = (a, b) => a.lat === b.lat && a.lon === b.lon;

async function get(url) {
  const r = await fetch(url, {signal: AbortSignal.timeout(15000)});
  if (!r.ok) throw Error('HTTP ' + r.status);
  return r.json();
}
async function load() {
  const my = ++run, p = place, base = `https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}&timezone=auto&forecast_days=10&wind_speed_unit=kmh`;
  const old = store('data');
  if (old && same(old.place, p)) draw(old); else $('main').hidden = true;
  $('msg').hidden = false; $('msg').textContent = 'Načítavam počasie…';
  drawPlaces();
  try {
    const [multi, best] = await Promise.all([
      get(base + `&models=${KEYS}&hourly=temperature_2m,weather_code,precipitation&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_sum`),
      get(base + '&current=apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,wind_direction_10m,pressure_msl&hourly=precipitation_probability,is_day&daily=sunrise,sunset,uv_index_max,precipitation_probability_max')]);
    if (my !== run) return;
    const d = {place: p, at: Date.now(), multi, best};
    draw(d); store('data', d); loaded = Date.now(); $('msg').hidden = true;
  } catch (e) {
    if (my !== run) return;
    $('msg').textContent = $('main').hidden ? 'Počasie sa nepodarilo načítať. Skontroluj internet a skús to znova.' : 'Nové dáta sa nepodarilo načítať, vidíš posledné uložené.';
  }
}

function draw({place: p, at, multi: {hourly: H, daily: D, utc_offset_seconds: off}, best: {current: C, hourly: BH, daily: BD}}) {
  // Times from the server are local to the place, so build "now" the same way
  const local = new Date(Date.now() + off * 1000), now = local.toISOString();
  const i = H.time.indexOf(now.slice(0, 13) + ':00'), t = D.time.indexOf(now.slice(0, 10));
  if (i < 0 || t < 0) return;
  const f = local.getUTCMinutes() / 60, temps = vals(H, 'temperature_2m', i).map((x, k) => { const y = vals(H, 'temperature_2m', i + 1)[k]; return x == null ? null : y == null ? x : x + (y - x) * f });
  const code = middle(vals(H, 'weather_code', i)), day = BH.is_day[i], temp = median(temps);
  document.body.className = day ? kind(code) : 'night';
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--a').trim();
  $('name').textContent = p.name; $('temp').textContent = deg(temp); $('cond').textContent = text(code, day);
  const hi = j => median(vals(D, 'temperature_2m_max', j)), lo = j => median(vals(D, 'temperature_2m_min', j));
  $('range').textContent = `Najviac ${deg(hi(t))}, najmenej ${deg(lo(t))}`;
  const known = temps.filter(x => x != null);
  $('trust').textContent = known.length ? `${agree(temps)[1]}: ${deg(Math.min(...known))} až ${deg(Math.max(...known))}` : '';

  const chance = x => x >= 10 ? Math.round(x) + ' %' : '';
  $('hours').innerHTML = H.time.slice(i, i + 24).map((h, k) => `<div class="h">${k ? +h.slice(11, 13) + ':00' : 'Teraz'}${icon(middle(vals(H, 'weather_code', i + k)), BH.is_day[i + k])}<span class="p">${chance(BH.precipitation_probability[i + k])}</span>${deg(k ? median(vals(H, 'temperature_2m', i + k)) : temp)}</div>`).join('');

  const js = D.time.map((_, j) => j).filter(j => j >= t && hi(j) != null && lo(j) != null), min = Math.min(...js.map(lo)), span = Math.max(...js.map(hi)) - min || 1;
  $('days').innerHTML = js.map(j => {
    const [cls, label] = agree(vals(D, 'temperature_2m_max', j)), n = new Date(D.time[j] + 'T12:00Z').toLocaleDateString('sk', {weekday: 'short', day: 'numeric', timeZone: 'UTC'});
    return `<div class="d"><span>${j === t ? 'Dnes' : n}</span>${icon(middle(vals(D, 'weather_code', j)))}<span class="p">${chance(BD.precipitation_probability_max[j])}</span><span class="r">${deg(lo(j))}</span><span class="bar"><i style="left:${(lo(j) - min) / span * 100}%;right:${100 - (hi(j) - min) / span * 100}%"></i></span><span class="r">${deg(hi(j))}</span><span class="dot ${cls}" role="img" aria-label="${label}"></span></div>`;
  }).join('');

  $('models').innerHTML = KEYS.map(m => { const v = k => D[k + '_' + m]?.[t]; const r = v('precipitation_sum'); return `<tr><td>${MODELS[m]}</td><td>${deg(v('temperature_2m_min'))}</td><td>${deg(v('temperature_2m_max'))}</td><td>${num(r, 1)}${r == null ? '' : ' mm'}</td></tr>` }).join('');

  const dir = ['severný', 'severovýchodný', 'východný', 'juhovýchodný', 'južný', 'juhozápadný', 'západný', 'severozápadný'][Math.round(C.wind_direction_10m / 45) % 8], uv = BD.uv_index_max[t];
  $('tiles').innerHTML = [
    ['Pocitová teplota', deg(C.apparent_temperature), ''],
    ['Vietor', num(C.wind_speed_10m) + ' km/h', `${dir}, nárazy ${num(C.wind_gusts_10m)} km/h`],
    ['Zrážky dnes', num(median(vals(D, 'precipitation_sum', t)), 1) + ' mm', 'stredná hodnota modelov'],
    ['Vlhkosť', num(C.relative_humidity_2m) + ' %', ''],
    ['UV index', num(uv), uv == null ? '' : uv < 3 ? 'nízky' : uv < 6 ? 'stredný, zíde sa krém' : 'vysoký, chráň sa'],
    ['Tlak', num(C.pressure_msl) + ' hPa', ''],
    ['Východ slnka', BD.sunrise[t].slice(11), ''], ['Západ slnka', BD.sunset[t].slice(11), '']
  ].map(([a, b, c]) => `<section class="tile"><h2>${a}</h2><b>${b}</b><p>${c}</p></section>`).join('');
  $('when').textContent = 'Načítané ' + new Date(at).toLocaleString('sk', {day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit'});
  $('main').hidden = false;
}

function drawPlaces() {
  $('places').innerHTML = places.map((p, i) => `<span class="${same(p, place) ? 'on' : ''}"><button data-i="${i}">${esc(p.name)}</button><button class="del" data-del="${i}" aria-label="Odstrániť ${esc(p.name)}">×</button></span>`).join('');
}
function choose(p, keep = true) {
  place = p; store('place', p);
  if (keep && !places.some(x => same(x, p))) { places.push(p); store('places', places) }
  $('results').innerHTML = ''; $('q').value = ''; load();
}
$('places').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.del) { places.splice(b.dataset.del, 1); store('places', places); drawPlaces() } else choose(places[b.dataset.i]);
};
let found = [], timer, asked = 0;
async function search() {
  const q = $('q').value.trim(), my = ++asked;
  if (q.length < 2) return $('results').innerHTML = '';
  try {
    const r = await get(`https://geocoding-api.open-meteo.com/v1/search?count=6&language=sk&name=${encodeURIComponent(q)}`);
    if (my !== asked) return;
    found = r.results ?? [];
    $('results').innerHTML = found.map((x, i) => `<button data-i="${i}">${esc([x.name, x.admin1, x.country].filter(Boolean).join(', '))}</button>`).join('') || '<p>Nič sa nenašlo.</p>';
  } catch { if (my === asked) $('results').innerHTML = '<p>Hľadanie nefunguje, skús to znova.</p>' }
}
$('q').oninput = () => { asked++; clearTimeout(timer); timer = setTimeout(search, 300) };
$('search').onsubmit = e => { e.preventDefault(); clearTimeout(timer); search() };
$('results').onclick = e => { const x = found[e.target.dataset.i]; if (x) choose({name: x.name, lat: x.latitude, lon: x.longitude}) };
$('gps').onclick = () => {
  $('msg').hidden = false; $('msg').textContent = 'Zisťujem polohu…';
  // Two decimals are about a kilometre: enough for weather, and the exact spot stays on the phone
  navigator.geolocation.getCurrentPosition(g => choose({name: 'Moja poloha', lat: +g.coords.latitude.toFixed(2), lon: +g.coords.longitude.toFixed(2)}, false),
    () => $('msg').textContent = 'Poloha nie je dostupná. Povoľ ju v nastaveniach alebo vyhľadaj obec.', {timeout: 10000, maximumAge: 300000});
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - loaded > 600000) load() });
load();
