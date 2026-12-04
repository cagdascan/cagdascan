#!/usr/bin/env node
// Paints the view over Helsinki as it is right now: real sun and moon
// positions, real weather, aurora when the Kp index allows it, and a skyline
// whose lit windows are the last year of GitHub contributions.
//
// Zero dependencies. Usage:
//   node scripts/render.mjs --out helsinki.svg
// Preview overrides:
//   --at 2026-06-21T21:30:00Z  --weather 73  --cloud 40  --temp -6  --wind 5
//   --kp 6  --contrib file.json
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const LAT = 60.1699;
const LNG = 24.9384;
const TZ = 'Europe/Helsinki';
const W = 900;
const H = 420;
const GROUND = 340; // y of the street the buildings stand on
const WATER = 362; // y where the quay ends and the sea begins

// ---------- args ----------
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[++i];
}
const now = args.at ? new Date(args.at) : new Date();
const login = args.login || process.env.LOGIN || 'cagdascan';

// ---------- small utils ----------
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const f = (n, d = 1) => Number(n.toFixed(d));
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const css = (c) => `rgb(${c.map((v) => Math.round(v)).join(',')})`;
const mix = (a, b, t) => {
  const A = typeof a === 'string' ? hex(a) : a;
  const B = typeof b === 'string' ? hex(b) : b;
  return A.map((v, i) => lerp(v, B[i], clamp(t)));
};
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- astronomy (after SunCalc, BSD-2, Vladimir Agafonkin) ----------
const rad = Math.PI / 180;
const OBL = rad * 23.4397;
const toDays = (date) => date.valueOf() / 864e5 - 0.5 + 2440588 - 2451545;
const rightAscension = (l, b) =>
  Math.atan2(Math.sin(l) * Math.cos(OBL) - Math.tan(b) * Math.sin(OBL), Math.cos(l));
const declination = (l, b) =>
  Math.asin(Math.sin(b) * Math.cos(OBL) + Math.cos(b) * Math.sin(OBL) * Math.sin(l));
const azimuthOf = (h, phi, dec) =>
  Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
const altitudeOf = (h, phi, dec) =>
  Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h));
const siderealTime = (d, lw) => rad * (280.16 + 360.9856235 * d) - lw;

function sunCoords(d) {
  const m = rad * (357.5291 + 0.98560028 * d);
  const c = rad * (1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m));
  const l = m + c + rad * 102.9372 + Math.PI;
  return { dec: declination(l, 0), ra: rightAscension(l, 0) };
}
function moonCoords(d) {
  const l = rad * (218.316 + 13.176396 * d);
  const m = rad * (134.963 + 13.064993 * d);
  const fl = rad * (93.272 + 13.22935 * d);
  const lng = l + rad * 6.289 * Math.sin(m);
  const lat = rad * 5.128 * Math.sin(fl);
  return {
    ra: rightAscension(lng, lat),
    dec: declination(lng, lat),
    dist: 385001 - 20905 * Math.cos(m),
  };
}
// Azimuth is measured from south, positive towards west; both in degrees.
function position(date, coords) {
  const d = toDays(date);
  const c = coords(d);
  const h = siderealTime(d, rad * -LNG) - c.ra;
  return {
    az: azimuthOf(h, rad * LAT, c.dec) / rad,
    alt: altitudeOf(h, rad * LAT, c.dec) / rad,
  };
}
function moonPhase(date) {
  const d = toDays(date);
  const s = sunCoords(d);
  const m = moonCoords(d);
  const sdist = 149598000;
  const phi = Math.acos(
    Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra),
  );
  const inc = Math.atan2(sdist * Math.sin(phi), m.dist - sdist * Math.cos(phi));
  const angle = Math.atan2(
    Math.cos(s.dec) * Math.sin(s.ra - m.ra),
    Math.sin(s.dec) * Math.cos(m.dec) - Math.cos(s.dec) * Math.sin(m.dec) * Math.cos(s.ra - m.ra),
  );
  return 0.5 + (0.5 * inc * (angle < 0 ? -1 : 1)) / Math.PI; // 0 new, 0.5 full
}

// ---------- local time ----------
function local(date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const iso = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  return { ...parts, hm: `${parts.hour}:${parts.minute}`, iso };
}
const here = local(now);

// Sunrise and sunset for the local day, found by walking the day minute by minute.
function sunTimes() {
  const midnight = new Date(
    now.valueOf() - (Number(here.hour) * 60 + Number(here.minute)) * 6e4 - (now.valueOf() % 6e4),
  );
  let rise = null;
  let set = null;
  let prev = position(midnight, sunCoords).alt;
  for (let m = 1; m <= 1440; m++) {
    const t = new Date(midnight.valueOf() + m * 6e4);
    const alt = position(t, sunCoords).alt;
    if (prev < -0.833 && alt >= -0.833 && !rise) rise = t;
    if (prev >= -0.833 && alt < -0.833) set = t;
    prev = alt;
  }
  return { rise, set };
}

// ---------- live data ----------
async function getJson(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}
async function getWeather() {
  const w = { code: null, cloud: 0, temp: null, wind: 3 };
  if (!args.at) {
    try {
      const j = await getJson(
        `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LNG}` +
          '&current=temperature_2m,weather_code,cloud_cover,wind_speed_10m&wind_speed_unit=ms',
      );
      w.code = j.current.weather_code;
      w.cloud = j.current.cloud_cover;
      w.temp = j.current.temperature_2m;
      w.wind = j.current.wind_speed_10m;
    } catch (err) {
      console.warn('weather unavailable:', err.message);
    }
  }
  if (args.weather != null) w.code = Number(args.weather);
  if (args.cloud != null) w.cloud = Number(args.cloud);
  if (args.temp != null) w.temp = Number(args.temp);
  if (args.wind != null) w.wind = Number(args.wind);
  return w;
}
async function getKp() {
  if (args.kp != null) return Number(args.kp);
  if (args.at) return 1;
  try {
    const rows = await getJson('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json');
    const last = rows.at(-1);
    const kp = Number(Array.isArray(last) ? last[1] : (last.Kp ?? last.kp_index));
    return Number.isFinite(kp) ? kp : 0;
  } catch (err) {
    console.warn('kp unavailable:', err.message);
    return 0;
  }
}
async function getContributions() {
  let j;
  if (args.contrib) {
    j = JSON.parse(readFileSync(args.contrib, 'utf8'));
  } else {
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (!token) throw new Error('GITHUB_TOKEN is required (or pass --contrib file.json)');
    j = await getJson('https://api.github.com/graphql', {
      method: 'POST',
      headers: { authorization: `bearer ${token}`, 'user-agent': 'profile-sky' },
      body: JSON.stringify({
        query: `query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{
          totalContributions weeks{contributionDays{date weekday contributionCount contributionLevel}}}}}}`,
        variables: { login },
      }),
    });
    if (j.errors) throw new Error(JSON.stringify(j.errors));
  }
  return j.data.user.contributionsCollection.contributionCalendar;
}

const [weather, kp, calendar] = await Promise.all([getWeather(), getKp(), getContributions()]);

// ---------- the sky ----------
const sun = position(now, sunCoords);
const moon = position(now, moonCoords);
const phase = moonPhase(now);
const { rise, set } = sunTimes();
const cloud = clamp(weather.cloud / 100);
const day = clamp((sun.alt + 6) / 12); // 0 deep dusk .. 1 full daylight
const dark = clamp((-sun.alt - 3) / 8); // 0 day .. 1 properly dark

const SKY = [
  // sun altitude, zenith, middle, horizon
  [-18, '#04060e', '#080d20', '#101733'],
  [-12, '#060a19', '#0e1838', '#1c2a57'],
  [-6, '#0d1535', '#2a2f6d', '#7c4b7c'],
  [-2, '#1a2a5e', '#5b4c8c', '#e98459'],
  [0.5, '#2b4a8c', '#8b70a9', '#ffa45e'],
  [4, '#4877b9', '#a8b4d6', '#ffd29c'],
  [9, '#5a96d6', '#9bc3ea', '#e4edf5'],
  [22, '#3e8ee0', '#84bef0', '#d6ebfb'],
];
function skyAt(alt) {
  if (alt <= SKY[0][0]) return SKY[0].slice(1).map(hex);
  for (let i = 1; i < SKY.length; i++) {
    if (alt <= SKY[i][0]) {
      const t = (alt - SKY[i - 1][0]) / (SKY[i][0] - SKY[i - 1][0]);
      return [1, 2, 3].map((k) => mix(SKY[i - 1][k], SKY[i][k], t));
    }
  }
  return SKY.at(-1).slice(1).map(hex);
}
// Cloud cover drains the colour out of the sky.
const overcast = (c) => {
  const grey = 0.3 * c[0] + 0.5 * c[1] + 0.2 * c[2];
  return mix(c, [grey * 0.92, grey * 0.95, grey * 1.02], cloud * 0.75);
};
const [zenith, middle, horizon] = skyAt(sun.alt).map(overcast);

const skyX = (az) => W / 2 + (az / 100) * (W / 2); // looking south: east left, west right
const skyY = (alt) => 222 - alt * 3.3;

const SNOW = [71, 73, 75, 77, 85, 86];
const RAIN = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99];
const FOG = [45, 48];
const WMO = {
  0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
  80: 'showers', 81: 'showers', 82: 'heavy showers', 85: 'snow showers', 86: 'heavy snow showers',
  95: 'thunderstorm', 96: 'thunderstorm', 99: 'thunderstorm',
};
const snowing = SNOW.includes(weather.code);
const raining = RAIN.includes(weather.code);
const foggy = FOG.includes(weather.code);
const frozen = weather.temp != null && weather.temp <= 0;
const aurora = kp >= 4 && dark > 0.6 && cloud < 0.75;

const R = rng(20110323); // the day this account was created
const out = [];
const defs = [];

// --- sky, stars, aurora, sun, moon
defs.push(`<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
  <stop offset="0" stop-color="${css(zenith)}"/><stop offset=".55" stop-color="${css(middle)}"/>
  <stop offset="1" stop-color="${css(horizon)}"/></linearGradient>`);
out.push(`<rect width="${W}" height="${GROUND}" fill="url(#sky)"/>`);

const starOpacity = dark * (1 - cloud * 0.9);
if (starOpacity > 0.05) {
  const stars = [];
  for (let i = 0; i < 130; i++) {
    const x = f(R() * W);
    const y = f(R() * 225);
    const r = f(0.35 + R() * R() * 1.1, 2);
    const o = f(0.35 + R() * 0.6, 2);
    const twinkle =
      i % 4 === 0
        ? `<animate attributeName="opacity" values="${o};${f(o * 0.25, 2)};${o}" dur="${f(2.5 + R() * 4)}s" begin="-${f(R() * 5)}s" repeatCount="indefinite"/>`
        : '';
    stars.push(`<circle cx="${x}" cy="${y}" r="${r}" opacity="${o}">${twinkle}</circle>`);
  }
  out.push(`<g fill="#fff" opacity="${f(starOpacity, 2)}">${stars.join('')}</g>`);
}

if (aurora) {
  const strength = clamp((kp - 3) / 4, 0.35, 1) * (1 - cloud * 0.6);
  defs.push(`<linearGradient id="aur" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#8a5cff" stop-opacity="0"/><stop offset=".3" stop-color="#6d7dff" stop-opacity=".45"/>
    <stop offset=".62" stop-color="#3dffb0" stop-opacity=".95"/><stop offset="1" stop-color="#3dffb0" stop-opacity="0"/></linearGradient>
  <filter id="soft" x="-10%" y="-40%" width="120%" height="180%"><feGaussianBlur stdDeviation="9"/></filter>`);
  const ribbon = (a, b, dur, o) =>
    `<path fill="url(#aur)" opacity="${o}" d="${a}"><animate attributeName="d" dur="${dur}s" repeatCount="indefinite" calcMode="spline" keyTimes="0;.5;1" keySplines=".4 0 .6 1;.4 0 .6 1" values="${a};${b};${a}"/></path>`;
  const rays = [];
  for (let i = 0; i < 16; i++) {
    const x = f(40 + R() * (W - 80));
    const top = f(20 + R() * 50);
    const o = f(0.15 + R() * 0.35, 2);
    rays.push(
      `<rect x="${x}" y="${top}" width="${f(5 + R() * 9)}" height="${f(90 + R() * 70)}" fill="url(#aur)" opacity="${o}"><animate attributeName="opacity" values="${o};${f(o * 0.15, 2)};${o}" dur="${f(3 + R() * 6)}s" begin="-${f(R() * 6)}s" repeatCount="indefinite"/></rect>`,
    );
  }
  out.push(`<g filter="url(#soft)" opacity="${f(strength, 2)}" style="mix-blend-mode:screen">
    ${ribbon(
      'M-30,150 C120,60 290,170 470,95 S780,60 930,120 L930,190 C770,130 610,215 450,170 S150,215 -30,200 Z',
      'M-30,120 C140,110 300,80 470,140 S760,120 930,80 L930,160 C780,190 600,150 450,205 S160,150 -30,185 Z',
      17,
      0.9,
    )}
    ${ribbon(
      'M-30,90 C200,40 380,120 560,60 S820,90 930,50 L930,95 C800,130 640,90 520,125 S220,100 -30,130 Z',
      'M-30,70 C180,100 400,50 560,100 S800,40 930,85 L930,125 C820,85 650,140 520,95 S200,140 -30,110 Z',
      23,
      0.55,
    )}
    ${rays.join('')}
  </g>`);
}

if (sun.alt > -9 && sun.alt < 5 && Math.abs(sun.az) < 115) {
  // the glow on the horizon around sunrise and sunset
  const o = (1 - Math.abs(sun.alt + 1) / 8) * (1 - cloud * 0.7);
  defs.push(`<radialGradient id="glow"><stop offset="0" stop-color="#ffb066" stop-opacity=".9"/>
    <stop offset=".4" stop-color="#ff7a59" stop-opacity=".35"/><stop offset="1" stop-color="#ff7a59" stop-opacity="0"/></radialGradient>`);
  out.push(
    `<ellipse cx="${f(skyX(sun.az))}" cy="${skyY(0)}" rx="330" ry="120" fill="url(#glow)" opacity="${f(clamp(o), 2)}"/>`,
  );
}
if (sun.alt > -1.2 && Math.abs(sun.az) < 104) {
  const warm = clamp(1 - sun.alt / 14);
  const core = css(mix('#fff8dc', '#ffb45e', warm));
  defs.push(`<radialGradient id="sun"><stop offset="0" stop-color="${core}"/><stop offset=".22" stop-color="${core}"/>
    <stop offset=".3" stop-color="${core}" stop-opacity=".45"/><stop offset="1" stop-color="${core}" stop-opacity="0"/></radialGradient>`);
  out.push(
    `<circle cx="${f(skyX(sun.az))}" cy="${f(skyY(sun.alt))}" r="62" fill="url(#sun)" opacity="${f(1 - cloud * 0.55, 2)}"/>`,
  );
}
if (moon.alt > 1 && Math.abs(moon.az) < 104) {
  const r = 13;
  const waxing = phase < 0.5;
  const p = waxing ? phase : 1 - phase;
  const rx = f(r * Math.abs(Math.cos(2 * Math.PI * p)), 2);
  const lit = `M0,${-r} A${r},${r} 0 0 1 0,${r} A${rx},${r} 0 0 ${p < 0.25 ? 0 : 1} 0,${-r} Z`;
  const o = f(lerp(0.95, 0.55, day) * (1 - cloud * 0.6), 2);
  defs.push(`<radialGradient id="halo"><stop offset="0" stop-color="#dfe8ff" stop-opacity=".35"/><stop offset="1" stop-color="#dfe8ff" stop-opacity="0"/></radialGradient>`);
  out.push(`<g transform="translate(${f(skyX(moon.az))} ${f(skyY(moon.alt))})" opacity="${o}">
    <circle r="${r * 3.2}" fill="url(#halo)" opacity="${f(dark * 0.9, 2)}"/>
    <circle r="${r}" fill="#dfe8ff" opacity=".1"/>
    <path d="${lit}" fill="#f3f1e4"${waxing ? '' : ' transform="scale(-1 1)"'}/></g>`);
}

// --- clouds
const cloudColour = css(mix(mix('#262d47', '#f4f7fb', day), horizon, 0.25));
if (cloud > 0.08) {
  const n = Math.round(cloud * 9) + 1;
  const speed = clamp(weather.wind / 6, 0.4, 2.2);
  const puffs = [];
  for (let i = 0; i < n; i++) {
    const s = f(0.7 + R() * 0.9, 2);
    const y = f(34 + R() * 150);
    const dur = f((150 + R() * 110) / speed);
    puffs.push(`<g opacity="${f(0.45 + R() * 0.4, 2)}"><g transform="translate(0 ${y}) scale(${s})">
      <ellipse cx="0" cy="0" rx="62" ry="15"/><ellipse cx="-26" cy="-9" rx="27" ry="15"/><ellipse cx="12" cy="-15" rx="33" ry="20"/><ellipse cx="42" cy="-5" rx="22" ry="12"/></g>
      <animateTransform attributeName="transform" type="translate" from="-160 0" to="${W + 160} 0" dur="${dur}s" begin="-${f(R() * dur)}s" repeatCount="indefinite"/></g>`);
  }
  if (cloud > 0.8) {
    out.push(`<rect width="${W}" height="${GROUND}" fill="${cloudColour}" opacity="${f((cloud - 0.8) * 2.2, 2)}"/>`);
  }
  out.push(`<g fill="${cloudColour}">${puffs.join('')}</g>`);
}

// ---------- the city ----------
const wall = mix('#090d1b', '#3c4a60', day);
const wallCss = css(wall);
const far = css(mix(horizon, wall, lerp(0.72, 0.5, day)));
const glass = css(mix('#131a2f', mix('#6d84a2', middle, 0.35), day));
const lamp = '#ffcf70';
const red = (x, y, dur = 2.4) =>
  `<circle cx="${x}" cy="${y}" r="1.8" fill="#ff4d4d" opacity="${f(lerp(0.5, 1, dark), 2)}"><animate attributeName="opacity" values="1;1;.1;1" keyTimes="0;.5;.6;1" dur="${dur}s" repeatCount="indefinite"/></circle>`;

// Landmarks on the far shore, left to right: Olympic Stadium tower, Kallio
// church, Helsinki Cathedral, Uspenski Cathedral, the SkyWheel.
const B = 320;
const spokes = Array.from({ length: 12 }, (_, i) => {
  const a = (i * Math.PI) / 6;
  const x = f(Math.cos(a) * 38);
  const y = f(Math.sin(a) * 38);
  return `<line x2="${x}" y2="${y}"/><circle cx="${x}" cy="${y}" r="2.3" fill="${dark > 0.4 ? lamp : far}" stroke="none"/>`;
}).join('');
const farBlocks = [];
for (let x = -10; x < W; ) {
  const w = 26 + R() * 44;
  const edge = Math.max(0, 96 - (x + w / 2), x + w / 2 - (W - 96)); // open water at both ends
  const y = 206 + R() * 30 + edge * 1.5;
  if (y < GROUND - 8) farBlocks.push(`<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(GROUND - y)}"/>`);
  x += w + R() * 6;
}
out.push(`<path d="M0,${GROUND} V${GROUND - 5} Q30,${GROUND - 12} 62,${GROUND - 7} T120,${GROUND - 4} V${GROUND} Z M${W},${GROUND} V${GROUND - 6} Q${W - 26},${GROUND - 11} ${W - 58},${GROUND - 6} T${W - 110},${GROUND - 3} V${GROUND} Z" fill="${far}" opacity=".7"/>
<g fill="${far}">
  ${farBlocks.join('')}
  <rect x="158" y="140" width="7" height="${B - 140}"/><rect x="155" y="158" width="13" height="3"/>
  <rect x="289" y="182" width="24" height="${B - 182}"/><rect x="293" y="172" width="16" height="12"/>
  <path d="M293,173 Q293,160 301,158 Q309,160 309,173 Z"/><rect x="300.3" y="148" width="1.4" height="11"/>
  <rect x="480" y="216" width="68" height="${B - 216}"/><path d="M476,217 L514,203 L552,217 Z"/>
  <rect x="500" y="178" width="28" height="30"/><path d="M498,180 Q498,151 514,149 Q530,151 530,180 Z"/>
  <rect x="512.3" y="138" width="3.4" height="12"/><rect x="513.4" y="130" width="1.2" height="9"/><rect x="511.5" y="133" width="5" height="1.2"/>
  <rect x="470" y="206" width="10" height="20"/><circle cx="475" cy="206" r="6"/><rect x="548" y="206" width="10" height="20"/><circle cx="553" cy="206" r="6"/>
  <g transform="translate(-22 0)"><rect x="610" y="204" width="46" height="${B - 204}"/><path d="M623,205 L633,164 L643,205 Z"/><circle cx="633" cy="165" r="3.4"/>
  <rect x="632.4" y="152" width="1.2" height="12"/><path d="M609,205 L614,184 L619,205 Z"/><circle cx="614" cy="185" r="2.2"/>
  <path d="M647,205 L652,184 L657,205 Z"/><circle cx="652" cy="185" r="2.2"/></g>
  <path d="M700,196 L686,${B} L692,${B} L700,214 L708,${B} L714,${B} Z"/>
  <g transform="translate(700 196)" fill="none" stroke="${far}" stroke-width="1.6"><g>
    <circle r="38"/><circle r="31" stroke-width=".8"/>${spokes}
    <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="150s" repeatCount="indefinite"/></g></g>
  <circle cx="700" cy="196" r="4"/>
</g>${red(161.5, 138, 3.1)}`);

// The near row: one building per month, one column per week, one floor per
// weekday, one window per day.
const CW = 12;
const FLOOR = 13;
const PAD = 5;
const GAP = 5;
const GRID_TOP = GROUND - 12 - 7 * FLOOR;
const TOP = GRID_TOP - 6;
const LEVEL = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const months = [];
for (const week of calendar.weeks) {
  const key = week.contributionDays.at(-1).date.slice(0, 7);
  if (months.at(-1)?.key !== key) months.push({ key, weeks: [] });
  months.at(-1).weeks.push(week);
}
const total = months.reduce((s, m) => s + m.weeks.length * CW - 4 + PAD * 2, 0) + GAP * (months.length - 1);
const ROOFS = [14, 30, 9, 22, 36, 12, 26, 8, 18, 32, 11, 24, 16, 28];
const body = [];
const dim = [];
const lit = [];
let today = '';
let bx = (W - total) / 2;
months.forEach((month, i) => {
  const w = month.weeks.length * CW - 4 + PAD * 2;
  const roof = ROOFS[i % ROOFS.length];
  const x = f(bx);
  const mid = f(bx + w / 2);
  const current = i === months.length - 1;
  body.push(`<rect x="${x}" y="${TOP}" width="${w}" height="${GROUND - TOP}"/>`);
  if (current) {
    // this month is still being built
    const top = TOP - 44;
    body.push(`<rect x="${f(mid - 1)}" y="${top}" width="2" height="44"/><rect x="${f(mid - 44)}" y="${top + 5}" width="60" height="1.6"/>
      <path d="M${mid},${top} L${f(mid - 44)},${top + 5} M${mid},${top} L${f(mid + 16)},${top + 5}" fill="none" stroke="${wallCss}" stroke-width=".8"/>
      <rect x="${f(mid + 9)}" y="${top + 5}" width="7" height="5"/><rect x="${f(mid - 31)}" y="${top + 6}" width=".8" height="19"/><rect x="${f(mid - 33)}" y="${top + 25}" width="5" height="4"/>`);
    today += red(mid, top - 2);
  } else if (w < 30) {
    body.push(`<path d="M${x},${TOP} L${mid},${TOP - roof - 10} L${f(bx + w)},${TOP} Z"/><rect x="${f(mid - 0.6)}" y="${TOP - roof - 22}" width="1.2" height="14"/>`);
  } else {
    switch (i % 5) {
      case 0:
        body.push(`<rect x="${f(bx + 6)}" y="${TOP - roof}" width="${w - 12}" height="${roof}"/><rect x="${f(mid - 0.6)}" y="${TOP - roof - 16}" width="1.2" height="16"/>`);
        break;
      case 1:
        body.push(`<path d="M${x},${TOP} L${mid},${TOP - roof} L${f(bx + w)},${TOP} Z"/><rect x="${f(bx + w - 14)}" y="${TOP - roof + 4}" width="5" height="${roof - 4}"/>`);
        break;
      case 2:
        body.push(`<rect x="${x}" y="${TOP - 4}" width="${w}" height="4"/><rect x="${f(bx + 8)}" y="${TOP - roof - 2}" width="16" height="${roof}" rx="2"/><rect x="${f(bx + w - 12)}" y="${TOP - 20}" width="1.2" height="18"/>`);
        break;
      case 3:
        body.push(`<rect x="${f(bx + 4)}" y="${TOP - roof * 0.55}" width="${w - 8}" height="${roof}"/><rect x="${f(bx + 12)}" y="${TOP - roof}" width="${w - 24}" height="${roof}"/>`);
        break;
      default:
        body.push(`<path d="M${x},${TOP} L${x},${TOP - roof * 0.5} L${f(bx + w * 0.62)},${TOP - roof} L${f(bx + w)},${TOP - roof * 0.3} L${f(bx + w)},${TOP} Z"/>`);
    }
  }
  month.weeks.forEach((week, col) => {
    for (const d of week.contributionDays) {
      const wx = f(bx + PAD + col * CW);
      const wy = GRID_TOP + d.weekday * FLOOR;
      const level = LEVEL[d.contributionLevel] ?? 0;
      const rect = `<rect x="${wx}" y="${wy}" width="8" height="9" rx="1"`;
      if (d.date === here.iso) {
        today += `${rect} fill="${level ? lamp : 'none'}" stroke="${lamp}" stroke-width="${level ? 0 : 1}"><animate attributeName="opacity" values="1;.35;1" dur="2.2s" repeatCount="indefinite"/></rect>`;
      } else if (level) {
        lit.push(`${rect} opacity="${[0, 0.36, 0.58, 0.8, 1][level]}"/>`);
      } else {
        dim.push(`${rect}/>`);
      }
    }
  });
  const label = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')[Number(month.key.slice(5)) - 1];
  if (w >= 30) lit.push(`<text x="${mid}" y="${GROUND - 3}" font-size="6.5" text-anchor="middle" letter-spacing="1.2" opacity=".75">${label}</text>`);
  bx += w + GAP;
});

const lampCss = css(mix(lamp, '#ffb347', day * 0.7));
defs.push(`<filter id="bloom" x="-5%" y="-30%" width="110%" height="160%"><feGaussianBlur stdDeviation="3.2"/></filter>
  <filter id="ripple" x="-5%" y="-20%" width="110%" height="140%"><feGaussianBlur stdDeviation="2.2 5"/></filter>
  <g id="lit" fill="${lampCss}" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-weight="700">${lit.join('')}</g>`);
out.push(`<g fill="${wallCss}">${body.join('')}</g>
  <g fill="${glass}">${dim.join('')}</g>
  <use href="#lit" filter="url(#bloom)" opacity="${f(lerp(0.75, 0.15, day), 2)}"/>
  <use href="#lit"/>${today}`);

// --- the quay, a tram, the sea
const quay = css(frozen ? mix(mix('#141a2c', '#c9d3df', day), '#dfe7f1', 0.25) : mix('#0c1120', '#4a5566', day));
const sea = [mix(horizon, '#0a1226', lerp(0.72, 0.35, day)), mix(zenith, '#050914', lerp(0.6, 0.25, day))];
defs.push(`<linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${css(sea[0])}"/><stop offset="1" stop-color="${css(sea[1])}"/></linearGradient>`);
const shimmer = [];
for (let i = 0; i < 26; i++) {
  const y = f(WATER + 6 + R() * (H - WATER - 10));
  const x = f(R() * W);
  const w = f(14 + R() * 46);
  shimmer.push(`<rect x="${x}" y="${y}" width="${w}" height=".8" opacity="${f(0.08 + R() * 0.2, 2)}"><animate attributeName="x" values="${x};${f(x + 10)};${x}" dur="${f(4 + R() * 5)}s" repeatCount="indefinite"/></rect>`);
}
out.push(`<rect y="${GROUND}" width="${W}" height="${WATER - GROUND}" fill="${quay}"/>
  <rect y="${GROUND + 17.5}" width="${W}" height=".7" fill="${wallCss}" opacity=".5"/>
  <g><g transform="translate(0 ${GROUND + 3})">
    <rect x="18" y="-4" width="14" height=".8" fill="${wallCss}"/><path d="M22,-3.5 L26,0 M30,-3.5 L26,0" stroke="${wallCss}" stroke-width=".8"/>
    <rect width="66" height="14" rx="3.5" fill="#f1c232"/><path d="M0,8 H66 V10.5 A3.5,3.5 0 0 1 62.5,14 H3.5 A3.5,3.5 0 0 1 0,10.5 Z" fill="#1d7a4c"/>
    <g fill="${dark > 0.3 ? '#fff3c4' : '#27324a'}"><rect x="4" y="2.2" width="9" height="5" rx="1"/><rect x="15" y="2.2" width="9" height="5" rx="1"/><rect x="26" y="2.2" width="9" height="5" rx="1"/><rect x="37" y="2.2" width="9" height="5" rx="1"/><rect x="48" y="2.2" width="13" height="5" rx="1"/></g>
    <circle cx="64.5" cy="10" r="1.1" fill="#fff7d6"/></g>
    <animateTransform attributeName="transform" type="translate" values="-90 0;${W + 30} 0;${W + 30} 0" keyTimes="0;.62;1" dur="58s" begin="-9s" repeatCount="indefinite"/></g>
  <rect y="${WATER}" width="${W}" height="${H - WATER}" fill="url(#sea)"/>
  <use href="#lit" transform="translate(0 ${f(WATER * 1.62)}) scale(1 -.62)" filter="url(#ripple)" opacity="${f(lerp(0.5, 0.12, day), 2)}"/>
  <g fill="#fff">${shimmer.join('')}</g>`);

// --- weather in front of everything
if (foggy) {
  defs.push(`<linearGradient id="fog" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c9d2dd" stop-opacity="0"/><stop offset=".6" stop-color="#c9d2dd" stop-opacity=".55"/><stop offset="1" stop-color="#c9d2dd" stop-opacity=".3"/></linearGradient>`);
  out.push(`<rect y="120" width="${W}" height="${H - 120}" fill="url(#fog)" opacity="${f(lerp(0.45, 1, day), 2)}"/>`);
}
if (snowing) {
  const n = { 71: 70, 73: 120, 75: 190, 77: 60, 85: 110, 86: 180 }[weather.code];
  const flakes = [];
  for (let i = 0; i < n; i++) {
    const depth = R();
    const dur = f(lerp(15, 6.5, depth) + R() * 2);
    const drift = f((R() - 0.3) * 90 * clamp(weather.wind / 5, 0.3, 2));
    flakes.push(`<circle cx="${f(R() * (W + 80) - 40)}" cy="-6" r="${f(lerp(0.7, 2.3, depth), 2)}" opacity="${f(lerp(0.35, 0.95, depth), 2)}"><animateTransform attributeName="transform" type="translate" from="0 0" to="${drift} ${H + 12}" dur="${dur}s" begin="-${f(R() * dur)}s" repeatCount="indefinite"/></circle>`);
  }
  out.push(`<g fill="#fff">${flakes.join('')}</g>`);
}
if (raining) {
  const n = [65, 67, 82, 95, 96, 99].includes(weather.code) ? 150 : [51, 56, 61, 80].includes(weather.code) ? 55 : 95;
  const drops = [];
  for (let i = 0; i < n; i++) {
    const x = f(R() * (W + 160));
    const dur = f(0.55 + R() * 0.5, 2);
    drops.push(`<line x1="${x}" y1="-24" x2="${f(x - 4)}" y2="-8" opacity="${f(0.2 + R() * 0.35, 2)}"><animateTransform attributeName="transform" type="translate" from="0 0" to="-110 ${H + 30}" dur="${dur}s" begin="-${f(R() * dur, 2)}s" repeatCount="indefinite"/></line>`);
  }
  out.push(`<g stroke="#cfe0ff" stroke-width="1">${drops.join('')}</g>`);
}

// ---------- words ----------
const fmt = (t) => local(t).hm;
const temp = weather.temp == null ? null : `${weather.temp < -0.5 ? '−' : ''}${Math.abs(Math.round(weather.temp))}°`;
const conditions = [temp, WMO[weather.code], weather.code == null ? null : `wind ${Math.round(weather.wind)} m/s`].filter(Boolean).join('  ·  ');
let light;
if (rise && set) {
  const mins = Math.round((set - rise) / 6e4);
  light = `sunrise ${fmt(rise)}  ·  sunset ${fmt(set)}  ·  ${Math.floor(mins / 60)} h ${mins % 60} min of light`;
} else {
  light = sun.alt > 0 ? 'the sun does not set today' : 'the sun does not rise today';
}
const count = calendar.totalContributions.toLocaleString('en-US');
const days = calendar.weeks.flatMap((w) => w.contributionDays).filter((d) => d.contributionCount > 0).length;
const mono = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
const halo = 'paint-order="stroke" stroke="#04060e" stroke-opacity=".28" stroke-width="3" stroke-linejoin="round"';
out.push(`<g font-family="${mono}" fill="#fff" ${halo}>
  <text x="28" y="38" font-size="10" letter-spacing="2.6" opacity=".72">HELSINKI  ·  60.17°N 24.94°E</text>
  <text x="27" y="74" font-size="31" font-weight="700" letter-spacing=".5">${here.hm}<tspan dx="12" font-size="12" font-weight="400" opacity=".8">${here.weekday} ${here.day} ${here.month}</tspan></text>
  ${conditions ? `<text x="28" y="94" font-size="11" opacity=".88">${conditions}</text>` : ''}
  <text x="28" y="${conditions ? 111 : 94}" font-size="10" opacity=".62">${light}</text>
  ${aurora ? `<text x="${W - 28}" y="38" font-size="10" letter-spacing="1.6" text-anchor="end" fill="#8dffcf">KP ${f(kp)}  ·  AURORA OVERHEAD</text>` : ''}
  <text x="28" y="${H - 16}" font-size="10" opacity=".8">every lit window is a day I shipped  ·  ${days} days, ${count} contributions this past year</text>
  <text x="${W - 28}" y="${H - 16}" font-size="10" text-anchor="end" opacity=".5">painted ${here.hm} ${here.timeZoneName}</text>
</g>`);

const alt = `Helsinki right now, ${here.hm}: ${[temp, WMO[weather.code]].filter(Boolean).join(', ') || 'the sky as it is'}. A skyline where each lit window is a day with GitHub contributions: ${days} days and ${count} contributions in the past year.`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${alt}">
<title>${alt}</title>
<defs><clipPath id="frame"><rect width="${W}" height="${H}" rx="14"/></clipPath>${defs.join('\n')}</defs>
<g clip-path="url(#frame)">
${out.join('\n')}
</g></svg>
`;

const file = args.out || 'helsinki.svg';
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, svg);
console.log(
  `${file}  ${(svg.length / 1024).toFixed(1)} kB  ${here.hm}  sun ${f(sun.alt)}°  moon ${f(moon.alt)}° phase ${f(phase, 2)}  cloud ${weather.cloud}%  code ${weather.code}  kp ${kp}  aurora ${aurora}`,
);
