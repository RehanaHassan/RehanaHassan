// Draws the GitHub contribution grid as an animated SVG in which a butterfly
// flies from box to box and eats the activity boxes.
//
// Usage: node generate.mjs <github-user> <out-dir>
// With GITHUB_TOKEN set it reads the calendar from the GraphQL API;
// without one it reads the public contributions page (handy for local previews).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const user = process.argv[2] || process.env.GITHUB_REPOSITORY_OWNER;
const outDir = process.argv[3] || "dist";
if (!user) throw new Error("usage: node generate.mjs <github-user> <out-dir>");

// ---------- layout ----------
const CELL = 11;
const GAP = 3;
const STEP = CELL + GAP;
const PAD = 30; // room for the butterfly around the grid

const THEMES = {
  light: {
    card: "#ffffff",
    cardEdge: "#ead7ff",
    empty: "#f3eaff",
    levels: ["#f3eaff", "#dcc3ff", "#b77dff", "#9d33d6", "#ff4fcb"],
    wingA: "#ff4fcb",
    wingB: "#ffb86b",
    wingEdge: "#3b0764",
    spot: "#ffffff",
    body: "#2a0845",
    glow: "#ff4fcb",
    sparkle: "#f59e0b",
  },
  dark: {
    card: "#0d0221",
    cardEdge: "#2a1050",
    empty: "#1d0d38",
    levels: ["#1d0d38", "#4a1d7a", "#7b2cbf", "#b5179e", "#ff4fcb"],
    wingA: "#ff4fcb",
    wingB: "#ffd166",
    wingEdge: "#fde7ff",
    spot: "#ffffff",
    body: "#fde7ff",
    glow: "#ff4fcb",
    sparkle: "#ffd166",
  },
};

const LEVELS = {
  NONE: 0,
  FIRST_QUARTILE: 1,
  SECOND_QUARTILE: 2,
  THIRD_QUARTILE: 3,
  FOURTH_QUARTILE: 4,
};

// ---------- data ----------
async function fetchCalendar() {
  const token = process.env.GITHUB_TOKEN;
  if (token) {
    const query = `query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{weeks{contributionDays{date weekday contributionLevel}}}}}}`;
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: { login: user } }),
    });
    const json = await res.json();
    if (json.errors) throw new Error(JSON.stringify(json.errors));
    const weeks = json.data.user.contributionsCollection.contributionCalendar.weeks;
    return weeks.flatMap((w, x) =>
      w.contributionDays.map((d) => ({ x, y: d.weekday, level: LEVELS[d.contributionLevel] ?? 0 }))
    );
  }

  // Public page fallback: <td ... data-date="2025-01-05" ... data-level="2" ...>
  const res = await fetch(`https://github.com/users/${user}/contributions`);
  const html = await res.text();
  const days = [...html.matchAll(/<td[^>]*data-date="([\d-]+)"[^>]*>/g)].map((m) => ({
    date: m[1],
    level: Number(/data-level="(\d)"/.exec(m[0])?.[1] ?? 0),
  }));
  if (!days.length) throw new Error("could not read the contribution calendar");
  days.sort((a, b) => a.date.localeCompare(b.date));
  const first = new Date(days[0].date + "T00:00:00Z");
  const offset = first.getUTCDay();
  return days.map((d, i) => {
    const n = i + offset;
    return { x: Math.floor(n / 7), y: n % 7, level: d.level };
  });
}

// ---------- flight plan ----------
const center = (c) => ({ x: PAD + c.x * STEP + CELL / 2, y: PAD + c.y * STEP + CELL / 2 });

// Greedy nearest-box tour that prefers moving right, so the butterfly
// drifts across the year instead of zig-zagging back and forth.
function planTour(cells, start) {
  const left = cells.slice();
  const tour = [];
  let at = start;
  while (left.length) {
    let best = 0;
    let bestCost = Infinity;
    for (let i = 0; i < left.length; i++) {
      const p = center(left[i]);
      const dx = p.x - at.x;
      const cost = Math.hypot(dx, p.y - at.y) + (dx < 0 ? -dx * 2.5 : 0);
      if (cost < bestCost) [best, bestCost] = [i, cost];
    }
    const [next] = left.splice(best, 1);
    tour.push(next);
    at = center(next);
  }
  return tour;
}

const fmt = (n) => +n.toFixed(2);
const pct = (t, total) => `${((t / total) * 100).toFixed(3)}%`;

function build(calendar, theme) {
  const weeks = Math.max(...calendar.map((c) => c.x)) + 1;
  const width = PAD * 2 + weeks * STEP - GAP;
  const height = PAD * 2 + 7 * STEP - GAP;
  const food = calendar.filter((c) => c.level > 0);

  const start = { x: -20, y: height / 2 };
  const exit = { x: width + 20, y: height / 2 };
  // Eat the lightest boxes first, then each darker level in turn.
  // Within a level it sweeps the year left to right.
  const tour = [];
  for (let level = 1; level <= 4; level++) {
    const from = tour.length ? center(tour[tour.length - 1]) : start;
    tour.push(...planTour(food.filter((c) => c.level === level), from));
  }

  // Timeline in seconds: each hop takes a gentle, unhurried time that grows
  // slowly with distance, then the butterfly lingers on the box to eat it.
  const HOVER = 0.4;
  const hopTime = (dist) => 0.45 + Math.sqrt(dist) / 11;
  const points = []; // {t, x, y, angle}
  const eatenAt = new Map();
  let t = 0;
  let pos = start;
  let angle = 90;
  let side = 1;
  points.push({ t, ...pos, angle });

  const flyTo = (target) => {
    const dx = target.x - pos.x;
    const dy = target.y - pos.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.01) return;
    let heading = (Math.atan2(dy, dx) * 180) / Math.PI + 90; // butterfly art faces up
    while (heading - angle > 180) heading -= 360;
    while (heading - angle < -180) heading += 360;
    const dur = hopTime(dist);
    // swoop: bend each hop sideways a little, alternating sides
    const bend = Math.min(dist * 0.3, 14) * side;
    side = -side;
    const mid = {
      x: (pos.x + target.x) / 2 + (-dy / dist) * bend,
      y: (pos.y + target.y) / 2 + (dx / dist) * bend,
    };
    points.push({ t: t + dur * 0.15, ...pos, angle: heading });
    points.push({ t: t + dur * 0.55, ...mid, angle: heading });
    t += dur;
    points.push({ t, ...target, angle: heading });
    pos = target;
    angle = heading;
  };

  for (const c of tour) {
    flyTo(center(c));
    eatenAt.set(c, t);
    t += HOVER;
    points.push({ t, ...pos, angle });
  }
  flyTo(exit);
  const regrowAt = t + 0.6;
  const total = regrowAt + 1.6;
  points.push({ t: total, ...exit, angle });

  // Very busy years would make a huge loop, so cap it at 3 minutes.
  const duration = Math.min(total, 180);

  // ---------- svg ----------
  const css = [];
  const bfFrames = points
    .map((p) => `${pct(p.t, total)}{transform:translate(${fmt(p.x)}px,${fmt(p.y)}px) rotate(${fmt(p.angle)}deg)}`)
    .join("");
  css.push(`@keyframes fly{${bfFrames}}`);
  const D = `${fmt(duration)}s`;
  const at = (sec) => pct(Math.min(Math.max(sec, 0), total), total);
  css.push(`.bf{animation:fly ${D} linear infinite}`);
  css.push(`@keyframes flapL{0%,100%{transform:scaleX(1)}50%{transform:scaleX(.2)}}`);
  css.push(`@keyframes flapR{0%,100%{transform:scaleX(-1)}50%{transform:scaleX(-.2)}}`);
  css.push(`.wl{animation:flapL .4s ease-in-out infinite}`);
  css.push(`.wr{animation:flapR .4s ease-in-out infinite}`);
  css.push(`@keyframes bob{0%,100%{transform:translateY(-1px)}50%{transform:translateY(1.5px)}}`);
  css.push(`.bob{animation:bob .6s ease-in-out infinite}`);
  css.push(`@keyframes twinkle{0%,100%{transform:scale(.4) rotate(0deg)}50%{transform:scale(1) rotate(45deg)}}`);
  css.push(`.tw{transform-box:fill-box;transform-origin:center;animation:twinkle .5s ease-in-out infinite}`);
  css.push(`.c,.ring{transform-box:fill-box;transform-origin:center}`);

  const cardW = width - 8;
  const cardH = height - 8;
  const out = [];
  out.push(`<rect x="4" y="4" width="${cardW}" height="${cardH}" rx="12" fill="${theme.card}" stroke="${theme.cardEdge}"/>`);
  for (const c of calendar) {
    const x = PAD + c.x * STEP;
    const y = PAD + c.y * STEP;
    out.push(`<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2.5" fill="${theme.empty}"/>`);
  }
  food.forEach((c, i) => {
    const x = PAD + c.x * STEP;
    const y = PAD + c.y * STEP;
    const eat = eatenAt.get(c);
    const grow = regrowAt + (c.x / weeks) * 0.8; // boxes bloom back left to right
    // box: a little pop as the butterfly lands, then it is gone until the regrow
    css.push(
      `@keyframes e${i}{0%,${at(eat - 0.03)}{transform:scale(1);opacity:1}${at(eat + 0.04)}{transform:scale(1.35);opacity:1}${at(eat + HOVER)},${at(grow)}{transform:scale(0);opacity:0}${at(grow + 0.35)}{transform:scale(1.15);opacity:1}${at(grow + 0.5)},100%{transform:scale(1);opacity:1}}`
    );
    out.push(
      `<rect class="c" style="animation:e${i} ${D} linear infinite" x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2.5" fill="${theme.levels[c.level]}"/>`
    );
    // sparkle ring burst
    css.push(
      `@keyframes r${i}{0%,${at(eat)}{transform:scale(.2);opacity:0}${at(eat + 0.05)}{transform:scale(.4);opacity:1}${at(eat + 0.5)},100%{transform:scale(1.6);opacity:0}}`
    );
    const cx = x + CELL / 2;
    const cy = y + CELL / 2;
    out.push(
      `<circle class="ring" style="animation:r${i} ${D} linear infinite" cx="${cx}" cy="${cy}" r="8" fill="none" stroke="${theme.sparkle}" stroke-width="1.4" stroke-dasharray="2 3" opacity="0"/>`
    );
  });

  // sparkle trail: copies of the flight path running a little behind the butterfly
  const star = (r) => `M0 ${-r} Q ${r * 0.2} ${-r * 0.2} ${r} 0 Q ${r * 0.2} ${r * 0.2} 0 ${r} Q ${-r * 0.2} ${r * 0.2} ${-r} 0 Q ${-r * 0.2} ${-r * 0.2} 0 ${-r} Z`;
  const trail = [0.09, 0.18, 0.27, 0.36, 0.45]
    .map((lag, k) => {
      const delay = -(duration - lag * (duration / total));
      const r = 3.2 - k * 0.45;
      const op = (0.95 - k * 0.15).toFixed(2);
      const dx = k % 2 ? 2.5 : -2.5;
      return `<g style="animation:fly ${D} linear infinite;animation-delay:${fmt(delay)}s"><path class="tw" style="animation-delay:-${(k * 0.1).toFixed(1)}s" transform="translate(${dx} 4)" d="${star(r)}" fill="${theme.sparkle}" opacity="${op}"/></g>`;
    })
    .join("\n  ");

  const wing = `
        <path d="M0 -1 C 3 -13, 15 -13, 13.5 -4 C 12.5 1.5, 4 1.5, 0 1 Z" fill="url(#wt)" stroke="${theme.wingEdge}" stroke-width=".8"/>
        <path d="M0 .5 C 5 1, 11 3.5, 9 9 C 7 12.5, 1.5 8, 0 2.5 Z" fill="url(#wb)" stroke="${theme.wingEdge}" stroke-width=".8"/>
        <path d="M1.5 -1 C 4 -6, 8 -8.5, 11 -7" stroke="${theme.wingEdge}" stroke-width=".4" fill="none" opacity=".6"/>
        <circle cx="9" cy="-6" r="1.5" fill="${theme.spot}" opacity=".9"/>
        <circle cx="11.3" cy="-3.2" r=".8" fill="${theme.spot}" opacity=".8"/>
        <circle cx="6" cy="5.5" r="1" fill="${theme.spot}" opacity=".8"/>`;

  const butterfly = `
  <g class="bf">
    <g class="bob">
      <g transform="scale(1.15)" filter="url(#glow)">
        <g class="wl">${wing}</g>
        <g class="wr">${wing}</g>
        <ellipse cx="0" cy="1.5" rx="1.4" ry="6.5" fill="${theme.body}"/>
        <circle cx="0" cy="-5.8" r="1.8" fill="${theme.body}"/>
        <path d="M-.6 -7 Q -2 -10.5 -4.2 -11.8 M.6 -7 Q 2 -10.5 4.2 -11.8" stroke="${theme.body}" stroke-width=".7" fill="none" stroke-linecap="round"/>
        <circle cx="-4.2" cy="-11.8" r=".9" fill="${theme.sparkle}"/>
        <circle cx="4.2" cy="-11.8" r=".9" fill="${theme.sparkle}"/>
      </g>
    </g>
  </g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
  <defs>
    <linearGradient id="wt" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="${theme.wingA}"/><stop offset="1" stop-color="${theme.wingB}"/></linearGradient>
    <linearGradient id="wb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${theme.wingB}"/><stop offset="1" stop-color="${theme.wingA}"/></linearGradient>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="2.2" result="blur"/>
      <feFlood flood-color="${theme.glow}" flood-opacity=".65" result="tint"/>
      <feComposite in="tint" in2="blur" operator="in" result="halo"/>
      <feMerge><feMergeNode in="halo"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>
  <style>${css.join("")}</style>
  ${out.join("\n  ")}
  ${trail}
  ${butterfly}
</svg>
`;
}

const calendar = await fetchCalendar();
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "github-butterfly.svg"), build(calendar, THEMES.light));
writeFileSync(join(outDir, "github-butterfly-dark.svg"), build(calendar, THEMES.dark));
console.log(`${calendar.filter((c) => c.level > 0).length} activity boxes for ${user} -> ${outDir}`);
