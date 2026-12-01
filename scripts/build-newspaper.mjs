// Builds the profile as the front page of a nineteenth-century newspaper:
// one SVG for wide screens (three columns) and one for narrow screens (one
// column), both in assets/newspaper/.
//
// SVG has no line wrapping, so this script sets the type itself: it measures
// every word with HarfBuzz, breaks the lines, justifies them and balances the
// columns. The fonts are embedded, cut down to the characters used, so the
// page looks the same on every device.
//
// The pictures are the profile's own: the isometric contribution city and
// the portraits in assets/anime/, and GitHub's achievement badges. The stories are written below. The figures (issue number, date, weather,
// markets, ledger, city) come from data/stats.json, so the nightly refresh
// keeps them current.
//
// Fonts: Old Standard TT and UnifrakturMaguntia, SIL Open Font License
// (fonts/OFL-*.txt).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import subsetFont from "subset-font";
import fontverter from "fontverter";
import harfbuzz from "harfbuzzjs";

const DATA = JSON.parse(readFileSync("data/stats.json", "utf8"));
const INK = "#1C1B18";
const PAPER = "#F4ECD8";

// ---------------------------------------------------------------- fonts

// r: roman, i: italic, b: bold, k: blackletter (masthead only).
const FACES = {
  r: { file: "fonts/old-standard-tt-latin-400-normal.woff2", css: "font-family:Paper;font-weight:400;font-style:normal" },
  i: { file: "fonts/old-standard-tt-latin-400-italic.woff2", css: "font-family:Paper;font-weight:400;font-style:italic" },
  b: { file: "fonts/old-standard-tt-latin-700-normal.woff2", css: "font-family:Paper;font-weight:700;font-style:normal" },
  k: { file: "fonts/unifrakturmaguntia-latin-400-normal.woff2", css: "font-family:PaperBlack;font-weight:400;font-style:normal" },
};

const hb = await harfbuzz;
for (const f of Object.values(FACES)) {
  f.woff2 = readFileSync(f.file);
  const face = hb.createFace(hb.createBlob(await fontverter.convert(f.woff2, "truetype")), 0);
  f.font = hb.createFont(face);
  f.upem = face.upem;
  f.widths = new Map();
  f.used = new Set();
}

// Width of a run of text in px. Also records the characters for subsetting,
// and refuses characters the font lacks rather than let a device substitute.
function width(text, face, size, spacing = 0) {
  const f = FACES[face];
  let em = f.widths.get(text);
  if (em === undefined) {
    const buffer = hb.createBuffer();
    buffer.addText(text);
    buffer.guessSegmentProperties();
    hb.shape(f.font, buffer);
    const glyphs = buffer.json();
    buffer.destroy();
    if (glyphs.some((g) => g.g === 0)) throw new Error(`${f.file} has no glyph for part of "${text}"`);
    em = glyphs.reduce((sum, g) => sum + g.ax, 0) / f.upem;
    f.widths.set(text, em);
    for (const ch of text) f.used.add(ch);
  }
  return em * size + spacing * [...text].length;
}

// ---------------------------------------------------------------- helpers

const esc = (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const n = (v) => +v.toFixed(1);
const fmt = (v) => v.toLocaleString("en-GB");
const cls = (face) => (face === "r" ? "" : ` class="${face}"`);
const date = (iso, options) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...options });
const list = (items) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const roman = (v) => ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"][v - 1] ?? String(v);

// One line of text in a single face. anchor: start, middle or end.
function label(text, x, y, { size, face = "r", anchor = "start", spacing = 0 }) {
  const w = width(text, face, size, spacing) - spacing;
  const x0 = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x;
  const ls = spacing ? ` letter-spacing="${spacing}"` : "";
  return `<text x="${n(x0)}" y="${n(y)}" font-size="${size}"${ls}${cls(face)}>${esc(text)}</text>`;
}

const bar = (x, y, w, h) => `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${INK}"/>`;

// "Plain **bold** *italic*" -> words, each a list of runs in one face. A word
// ending in a dash is tight: the next follows with no space, and a line may
// break between them.
function parse(text, base = "r") {
  const words = [];
  let face = base;
  let word = [];
  let run = "";
  const endRun = () => {
    if (run) word.push({ t: run, face });
    run = "";
  };
  const endWord = (tight = false) => {
    endRun();
    if (word.length) words.push({ runs: word, tight });
    word = [];
  };
  for (let i = 0; i < text.length; i++) {
    if (text.startsWith("**", i)) {
      endRun();
      face = face === "b" ? base : "b";
      i++;
    } else if (text[i] === "*") {
      endRun();
      face = face === "i" ? base : "i";
    } else if (text[i] === " ") endWord();
    else if (text[i] === "—") {
      run += "—";
      endWord(true);
    } else run += text[i];
  }
  endWord();
  return words;
}

// Greedy line breaking. widthAt(i) is the measure of line i.
function wrap(words, size, spacing, widthAt) {
  const space = width(" ", "r", size, spacing);
  const lines = [];
  let line = [];
  let used = 0;
  for (const { runs, tight } of words) {
    const w = runs.reduce((sum, r) => sum + width(r.t, r.face, size, spacing), 0);
    const before = line.length && !line.at(-1).tight ? space : 0;
    if (line.length && used + before + w > widthAt(lines.length)) {
      lines.push({ words: line, w: used });
      line = [];
      used = 0;
    }
    used += (line.length ? before : 0) + w;
    line.push({ runs, w, tight });
  }
  if (line.length) lines.push({ words: line, w: used, last: true });
  return lines;
}

// Every word is placed by its own x, so justification never depends on how a
// browser spaces words.
function drawLine(line, x, y, measure, { size, spacing = 0, mode }) {
  const space = width(" ", "r", size, spacing);
  const gaps = line.words.slice(0, -1).filter((word) => !word.tight).length;
  let gap = space;
  let cx = x;
  if (mode === "justify") {
    const extra = gaps ? (measure - line.w) / gaps : 0;
    if (!line.last && extra < space * 3) gap = space + extra;
  } else if (mode === "center") cx = x + (measure - line.w) / 2;
  else if (mode === "end") cx = x + measure - line.w;
  const ls = spacing ? ` letter-spacing="${spacing}"` : "";
  let out = `<text y="${n(y)}" font-size="${size}"${ls}>`;
  for (const word of line.words) {
    word.runs.forEach((r, i) => {
      out += `<tspan${i ? "" : ` x="${n(cx)}"`}${cls(r.face)}>${esc(r.t)}</tspan>`;
    });
    cx += word.w + (word.tight ? 0 : gap);
  }
  return `${out}</text>`;
}

// ---------------------------------------------------------------- blocks
//
// A block is a list of items. An item has a height, draws itself at (x, y)
// and may ask to stay in the same column as the item after it (keep).
// T holds the type sizes of the edition being built.

let T;

function para(text, w, o = {}) {
  const { size = T.body, lead = T.lead, mode = "justify", face = "r", spacing = 0 } = o;
  const { indent = 0, drop = false, after = 0, keep = false } = o;
  const words = parse(text, face);
  const base = lead / 2 + size * 0.34;
  let cap = null;
  if (drop) {
    // A three-line initial: its top meets the first line, its foot the third.
    const first = words[0].runs[0];
    const capSize = (2 * lead + size * 0.7) / 0.7;
    cap = { t: first.t[0], size: capSize, w: width(first.t[0], "b", capSize) + 5 };
    first.t = first.t.slice(1);
  }
  const inset = (i) => (cap ? (i < 3 ? cap.w : 0) : i === 0 ? indent : 0);
  const lines = wrap(words, size, spacing, (i) => w - inset(i));
  return lines.map((line, i) => ({
    h: lead + (line.last ? after : 0),
    keep: keep || (cap && i < 2) || (lines.length > 1 && (i === 0 || i === lines.length - 2)),
    draw: (x, y) =>
      (cap && i === 0 ? label(cap.t, x, y + 2 * lead + base, { size: cap.size, face: "b" }) : "") +
      drawLine(line, x + inset(i), y + base, w - inset(i), { size, spacing, mode }),
  }));
}

const head = (text, w, o = {}) =>
  para(text, w, { size: T.head, lead: T.head * 1.2, mode: "center", face: "b", keep: true, after: 4, ...o });
const byline = (text, w) =>
  para(text, w, { size: T.tiny, lead: T.tiny * 1.5, mode: "center", spacing: 1.2, keep: true, after: 5 });
const deck = (text, w) =>
  para(text, w, { size: T.body, lead: T.lead, mode: "center", face: "i", keep: true, after: 3 });
const small = (text, w, o = {}) => para(text, w, { size: T.small, lead: T.smallLead, ...o });

const gap = (h) => [{ h, gap: true, draw: () => "" }];

function rule(w, { part = 0.3, weight = 1, before = 4, after = 6, keep = false } = {}) {
  return [
    { h: before + weight + after, keep, gap: !keep, draw: (x, y) => bar(x + (w * (1 - part)) / 2, y + before, w * part, weight) },
  ];
}

// "Monday . . . . . 135"
function leader(left, right, w, { face = "r" } = {}) {
  const size = T.body;
  const lw = width(left, face, size);
  const rw = width(right, "b", size);
  return [
    {
      h: T.lead,
      draw: (x, y) => {
        const base = y + T.lead / 2 + size * 0.34;
        return (
          label(left, x, base, { size, face }) +
          label(right, x + w, base, { size, face: "b", anchor: "end" }) +
          `<line x1="${n(x + lw + 5)}" x2="${n(x + w - rw - 4)}" y1="${n(base - 1)}" y2="${n(base - 1)}" stroke="${INK}" stroke-width="1.1" stroke-dasharray="1 3.5"/>`
        );
      },
    },
  ];
}

// A table row. parts are fractions of the measure; the first cell is set
// left, the rest right.
function cells(row, parts, w, { face = "r", keep = false } = {}) {
  const size = T.small;
  return [
    {
      h: T.smallLead + 1,
      keep,
      draw: (x, y) => {
        const base = y + T.smallLead / 2 + size * 0.34;
        let left = x;
        return row
          .map((text, i) => {
            const right = left + parts[i] * w;
            const out = i
              ? label(text, right, base, { size, face, anchor: "end" })
              : label(text, left, base, { size, face: face === "r" ? "b" : face });
            left = right;
            return out;
          })
          .join("");
      },
    },
  ];
}

// A boxed notice, kept whole.
function box(w, inner) {
  const pad = 12;
  const items = inner(w - 2 * pad).flat();
  const h = items.reduce((sum, it) => sum + it.h, 0) + 2 * pad;
  return [
    {
      h: h + 6,
      draw: (x, y) => {
        let out = `<rect x="${n(x + 1)}" y="${n(y + 1)}" width="${n(w - 2)}" height="${n(h - 2)}" fill="none" stroke="${INK}" stroke-width="2"/><rect x="${n(x + 5)}" y="${n(y + 5)}" width="${n(w - 10)}" height="${n(h - 10)}" fill="none" stroke="${INK}" stroke-width="0.7"/>`;
        let cy = y + pad;
        for (const it of items) {
          out += it.draw(x + pad, cy);
          cy += it.h;
        }
        return out;
      },
    },
  ];
}

// The year as an isometric city, one block for each day, its height by that
// day's contributions: the profile's 3D skyline, redrawn as an ink engraving
// with a paper top, a hatched left face and a solid right face.
function city(w) {
  const days = DATA.days;
  const max = Math.max(1, ...days.map((d) => d.count));
  const startDow = new Date(`${days[0].date}T00:00:00Z`).getUTCDay();
  const cw = 10;
  const ch = 5;
  const tall = 84;
  const blocks = days.map((d, i) => {
    const week = Math.floor((i + startDow) / 7);
    const dow = (i + startDow) % 7;
    const height = d.count ? 3 + Math.sqrt(d.count / max) * tall : 0;
    return { ...d, week, dow, height, cx: (week - dow) * cw, cy: (week + dow) * ch };
  });
  const minX = Math.min(...blocks.map((b) => b.cx)) - cw - 34;
  const maxX = Math.max(...blocks.map((b) => b.cx)) + cw;
  const minY = Math.min(...blocks.map((b) => b.cy - ch - b.height)) - 48;
  const maxY = Math.max(...blocks.map((b) => b.cy)) + ch + 20;
  const scale = Math.min(w / (maxX - minX), 1.2);
  const h = (maxY - minY) * scale;
  const g = 0.84; // gap between blocks
  return [
    {
      h: h + 4,
      draw: (x0, y0) => {
        const ox = x0 + (w - (maxX - minX) * scale) / 2 - minX * scale;
        const oy = y0 - minY * scale;
        const pt = (x, y) => `${n(ox + x * scale)},${n(oy + y * scale)}`;
        const a = cw * g;
        const c = ch * g;
        let out = `<g stroke="${INK}" stroke-width="0.5" stroke-linejoin="round">`;
        const order = [...blocks].sort((p, q) => p.week + p.dow - (q.week + q.dow) || p.week - q.week);
        for (const b of order) {
          const { cx: x, cy: y, height: H } = b;
          const roof = `${pt(x, y - c - H)} ${pt(x + a, y - H)} ${pt(x, y + c - H)} ${pt(x - a, y - H)}`;
          if (!b.count) {
            out += `<polygon points="${roof}" fill="none" stroke-opacity="0.3"/>`;
            continue;
          }
          out += `<polygon points="${pt(x - a, y - H)} ${pt(x, y + c - H)} ${pt(x, y + c)} ${pt(x - a, y)}" fill="url(#hatch2)"/>`;
          out += `<polygon points="${pt(x, y + c - H)} ${pt(x + a, y - H)} ${pt(x + a, y)} ${pt(x, y + c)}" fill="${INK}"/>`;
          out += `<polygon points="${roof}" fill="${PAPER}"/>`;
        }
        out += "</g>";
        // Months along the front-left edge, and the best day called out.
        let last = "";
        const starts = blocks.filter((b) => b.dow === 0 && b.date.slice(0, 7) !== last && (last = b.date.slice(0, 7)));
        for (const [i, b] of starts.entries()) {
          const m = b.date.slice(0, 7);
          if (starts[i + 1]?.week - b.week < 3) continue; // a sliver of a month: its name would collide with the next
          out += label(date(`${m}-01`, { month: "short" }).toUpperCase().slice(0, 3), ox + ((b.week - 6) * cw - cw - 4) * scale, oy + ((b.week + 6) * ch + ch + 12) * scale, { size: T.tiny, anchor: "end", spacing: 0.5 });
        }
        const best = blocks.find((b) => b.date === DATA.bestDay.date);
        if (best) {
          const bx = ox + best.cx * scale;
          const by = oy + (best.cy - ch - best.height) * scale;
          const text = `${best.count} ON ${date(best.date, { day: "numeric", month: "short" }).toUpperCase()}`;
          const tw = width(text, "b", T.tiny, 0.5) + 12;
          const th = T.tiny + 9;
          out += `<line x1="${n(bx)}" x2="${n(bx)}" y1="${n(by - 2)}" y2="${n(by - 24)}" stroke="${INK}" stroke-width="1"/>`;
          out += `<rect x="${n(bx - tw / 2)}" y="${n(by - 24 - th)}" width="${n(tw)}" height="${n(th)}" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`;
          out += label(text, bx, by - 24 - th / 2 + T.tiny * 0.36, { size: T.tiny, face: "b", anchor: "middle", spacing: 0.5 });
        }
        return out;
      },
    },
  ];
}

// The Editor's favourite characters, from assets/anime/, printed as
// portraits: drained of colour and laid on the paper like halftone plates.
const PORTRAITS = [
  ["mikasa.png", "Mikasa Ackerman", "Attack on Titan"],
  ["asuka.png", "Asuka Langley", "Evangelion"],
  ["erza.jpg", "Erza Scarlet", "Fairy Tail"],
  ["yamato.png", "Yamato", "One Piece"],
  ["toga.png", "Himiko Toga", "My Hero Academia"],
  ["yuno.png", "Yuno Gasai", "Future Diary"],
  ["shiro.jpg", "Shiro", "Deadman Wonderland"],
  ["inori.png", "Inori Yuzuriha", "Guilty Crown"],
  ["saeko.png", "Saeko Busujima", "Highschool of the Dead"],
  ["may.png", "May", "Pokémon"],
].map(([file, name, series]) => ({
  name,
  series,
  href: `data:image/${file.endsWith(".png") ? "png" : "jpeg"};base64,${readFileSync(`assets/anime/${file}`).toString("base64")}`,
}));

function gallery(w) {
  const perRow = w > 600 ? 10 : 5;
  const cell = w / perRow;
  const pw = Math.min(cell - 14, 96);
  const ph = pw * 1.45;
  const captions = PORTRAITS.map((p) => [
    ...para(p.name, cell - 6, { size: T.tiny + 1.5, lead: (T.tiny + 1.5) * 1.25, mode: "center", face: "b" }),
    ...para(p.series, cell - 6, { size: T.tiny + 0.5, lead: (T.tiny + 0.5) * 1.3, mode: "center", face: "i" }),
  ]);
  const rowH = ph + 10 + Math.max(...captions.map((c) => c.reduce((sum, it) => sum + it.h, 0))) + 12;
  return [
    {
      h: rowH * Math.ceil(PORTRAITS.length / perRow),
      draw: (x0, y0) =>
        PORTRAITS.map((p, i) => {
          const cx = x0 + (i % perRow) * cell + cell / 2;
          const y = y0 + Math.floor(i / perRow) * rowH;
          const x = cx - pw / 2;
          let out = `<image href="${p.href}" x="${n(x)}" y="${n(y)}" width="${n(pw)}" height="${n(ph)}" preserveAspectRatio="xMidYMid slice" filter="url(#plate)" style="mix-blend-mode:multiply"/>`;
          out += `<rect x="${n(x)}" y="${n(y)}" width="${n(pw)}" height="${n(ph)}" fill="none" stroke="${INK}" stroke-width="1.4"/><rect x="${n(x - 3)}" y="${n(y - 3)}" width="${n(pw + 6)}" height="${n(ph + 6)}" fill="none" stroke="${INK}" stroke-width="0.5"/>`;
          let cy = y + ph + 10;
          for (const it of captions[i]) {
            out += it.draw(cx - cell / 2 + 3, cy);
            cy += it.h;
          }
          return out;
        }).join(""),
    },
  ];
}

// GitHub's own achievement badges, from assets/achievements/, in their real
// colours: the one hand-tinted plate on the page. A badge earned more than
// once carries its tier on a tag. An achievement with no image on file is
// named in words instead.
const MEDALS = DATA.achievements.map((a) => {
  const file = `assets/achievements/${a.name.toLowerCase().replaceAll(" ", "-")}.png`;
  return { ...a, href: existsSync(file) ? `data:image/png;base64,${readFileSync(file).toString("base64")}` : null };
});

function medals(w) {
  const shown = MEDALS.filter((m) => m.href);
  if (!shown.length) return [];
  const perRow = Math.min(shown.length, 4);
  const cell = w / perRow;
  const size = Math.min(cell - 8, 76);
  const names = shown.map((m) =>
    para(m.name, cell - 4, { size: T.tiny + 1, lead: (T.tiny + 1) * 1.25, mode: "center", face: "b" }),
  );
  const rowH = size + 5 + Math.max(...names.map((c) => c.reduce((sum, it) => sum + it.h, 0))) + 8;
  return [
    {
      h: rowH * Math.ceil(shown.length / perRow),
      draw: (x0, y0) =>
        shown
          .map((m, i) => {
            const cx = x0 + (i % perRow) * cell + cell / 2;
            const y = y0 + Math.floor(i / perRow) * rowH;
            let out = `<image href="${m.href}" x="${n(cx - size / 2)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" style="mix-blend-mode:multiply"/>`;
            if (m.tier > 1) {
              const tag = `×${m.tier}`;
              const tw = width(tag, "b", T.tiny + 1) + 9;
              const tx = cx + size / 2 - tw + 2;
              const ty = y + size - 15;
              out += `<rect x="${n(tx)}" y="${n(ty)}" width="${n(tw)}" height="14" rx="7" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`;
              out += label(tag, tx + tw / 2, ty + 10.4, { size: T.tiny + 1, face: "b", anchor: "middle" });
            }
            let cy = y + size + 5;
            for (const it of names[i]) {
              out += it.draw(cx - cell / 2 + 2, cy);
              cy += it.h;
            }
            return out;
          })
          .join(""),
    },
  ];
}

// ---------------------------------------------------------------- the edition

const updated = DATA.updated;
const longDate = date(updated, { day: "numeric", month: "long", year: "numeric" });
const volume = roman(Math.floor((Date.parse(updated) - Date.parse(DATA.firstActive)) / (365.25 * 864e5)) + 1);
const issue = DATA.activeDays;
const dateline = new Date(`${updated}T00:00:00Z`)
  .toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" })
  .toUpperCase();

const DAYS = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };
const byCount = [...DATA.weekdays].sort((a, b) => b[1] - a[1]);

const recent = new Map(DATA.recentLanguages.map((l) => [l.name, l.pct]));
const market = DATA.languages.map((l) => {
  const now = recent.get(l.name);
  const move = now === undefined ? null : now - l.pct;
  return { name: l.name, year: l.pct, now, move, word: move === null ? "—" : move >= 0.5 ? "firmer" : move <= -0.5 ? "easier" : "steady" };
});
const firm = market.filter((l) => l.move >= 1).map((l) => l.name);
const easy = market.filter((l) => l.move <= -1).map((l) => l.name);
const remarks = [firm.length && `${list(firm)} firmer`, easy.length && `${list(easy)} easier`].filter(Boolean).join("; ") || "The market steady";
const unpictured = MEDALS.filter((m) => !m.href).map((a) => (a.tier > 1 ? `${a.name} ×${a.tier}` : a.name));

const BANNER = "CREDIT CHECKS NOW ANSWERED INSIDE THE LOAN FORM";
const DECKS = [
  "**CRB LOOKUP SHIPPED AT WAKANDI IN OCTOBER.**",
  "*Results That Expire.—A Full Audit Log Kept.—A Keyed API Provided.*",
];

const story = (w, title, by, paras, o = {}) => [
  ...head(title, w),
  ...(o.deck ? deck(o.deck, w) : []),
  ...(by ? byline(by, w) : []),
  ...rule(w, { part: 0.2, before: 1, after: 7, keep: true }),
  ...paras.flatMap((p, i) => para(p, w, i === 0 ? { drop: o.drop } : { indent: 14 })),
];
const notes = (w, items, o = {}) =>
  items.flatMap((text, i) => [...(i ? gap(5) : []), ...(o.small ? small(text, w) : para(text, w))]);

const SECTIONS = [
  {
    flow: (w) => [
      ...story(w, "THE BUREAU CONSULTED WITHOUT LEAVING THE DESK", "FROM OUR CORRESPONDENT AT WAKANDI KENYA", [
        "THE credit check that comes before a loan may now be had inside the loan application itself. **CRB Lookup**, shipped at Wakandi this October, furnishes SACCOs, microfinance institutions and chamas with credit-bureau checks.",
        "Each result is made to expire in due season; every enquiry is entered in a full audit log; and a keyed API stands open to those who hold a key.",
      ], { drop: true }),
      ...gap(14),
      ...story(w, "LOST PAYMENTS RECOVERED", "BY M-PESA TELEGRAPH", [
        "JAMII CONNECT.—Subscribers buying SMS bundles are now served by **M-Pesa top-ups**, an STK Push being raised for each bundle at the checkout.",
        "Where a payment was made but its callback never arrived, the sum is no longer given up for lost: a recovery procedure finds it and sets the account right. The service is reported live.",
      ], { deck: "Callbacks That Never Came Now Accounted For" }),
      ...gap(14),
      ...story(w, "A LEAGUE FOR FRIENDS OF THE VIRTUAL PITCH", "SPORTING INTELLIGENCE", [
        "**SOKA**, a league application for friends who play EA SPORTS FC, completed its first sprint in November.",
        "It promises fair fixtures, results which both players must confirm before they stand, and live tables. Its public pages are kept in the repository *soka-web*.",
      ]),
      ...gap(14),
      ...head("LATER INTELLIGENCE", w, { size: T.head - 2 }),
      ...rule(w, { part: 0.2, before: 1, after: 7, keep: true }),
      ...notes(w, [
        "**A MACHINE TO PICK THE CAPTAIN.**—An FPL autopilot has been put to work: a Telegram bot which plans the Editor’s Fantasy Premier League transfers, captain and chips from betting odds and match data.",
        "**RECEIPTS THAT CAN BE PROVED.**—Kyeteni Pay takes M-Pesa payments by QR code and issues receipts that may be verified. Built with Laravel, MySQL and the Daraja API. Live.",
        "**NEWCOMERS GREETED BY CHAT.**—A chatbot and knowledge base now conducts onboarding by Brevo chat. Reported live.",
      ]),
    ],
  },
  {
    title: "THE EDITOR’S DESK",
    flow: (w) => [
      ...story(w, "ON THE MOVEMENT OF MONEY", null, [
        "THE EDITOR of this paper, **Sylvester Mutinda Mwanzia**, is a full-stack engineer at Wakandi Kenya, in Nairobi. The business of this desk is software for the way money moves in this country: for SACCOs, chamas and churches; for M-Pesa and SMS; and for the credit checks that come before a loan.",
        "The work runs across the whole stack, from the database schema and its row-level security to the screens people use on a telephone, and nothing is shipped without tests.",
        "The instruments in chief are Next.js, Supabase, Laravel, Kotlin, PostgreSQL and the M-Pesa Daraja API. Distributed systems and AI agents are the present course of study.",
      ], { drop: true }),
      ...gap(14),
      ...head("STANDING ORDERS OF THIS HOUSE", w),
      ...rule(w, { part: 0.2, before: 1, after: 7, keep: true }),
      ...notes(w, [
        "**I. Understand the domain first.** How a SACCO lends, how a church collects giving, how a chama tracks contributions.",
        "**II. Read before writing.** The existing code, data and patterns come before anything new.",
        "**III. Small, tested steps.** Small pull requests, each with tests, and row-level security checked in the database itself.",
        "**IV. Ship and watch.** Deploy, then see that it works for real users.",
      ]),
    ],
  },
  {
    title: "TECHNOLOGY & TELEGRAPH DISPATCHES",
    flow: (w) =>
      notes(w, [
        "**FROM THE FRONT END.**—TypeScript, React, Next.js and Tailwind CSS are in daily service.",
        "**FROM THE BACK OFFICE.**—Node.js, PHP with Laravel, and Python carry the heavier freight.",
        "**MOBILE AND DATA.**—Kotlin for Android; PostgreSQL, Supabase and MySQL for the ledgers; OpenCV for the eye.",
        "**PAYMENTS AND MESSAGES.**—M-Pesa Daraja, Brevo, SMS, and bots upon the Telegram.",
        "**DELIVERY.**—Docker, Coolify, Vercel, GitHub Actions, Cloudflare Workers and Linux.",
        "**ABOUT THE WORKSHOP.**—Figma, VS Code and Claude Code.",
      ]),
  },
  {
    title: "CLASSIFIED ADVERTISEMENTS",
    flow: (w) => [
      ...small("**OPEN TO PUBLIC INSPECTION**", w, { mode: "center", keep: true, after: 4, spacing: 1 }),
      ...notes(w, [
        "**SACCO HEALTH CHECK.**—A 46-point automated diagnostic of a society’s finances. Demonstration. TypeScript.",
        "**ILLEGAL DUMPING REPORTED.**—Nairobi Garbage Detection: report a dumping site with a photograph. Open source. Python.",
        "**MUTHURWA SMART STALLS.**—Digital revenue collection for the traders of Muthurwa Market. Open source. Laravel.",
        "**KYETENI PAY.**—QR-code M-Pesa payments with verifiable receipts. Live. PHP.",
        "**SKILL CONNECT.**—Joins students, institutions, training organizations and employers: training, virtual classrooms, enrolments, payments, attendance, certificates and recruitment. Laravel.",
        "**THE BALL FOLLOWED.**—A system that detects and tracks a football in video. Python.",
      ], { small: true }),
      ...rule(w, { part: 0.5, before: 9, after: 9 }),
      ...small("**IN PREPARATION**", w, { mode: "center", keep: true, after: 4, spacing: 1 }),
      ...notes(w, [
        "**MANDAI.**—Transparent car imports for Kenya. In progress.",
        "**BEIJING FC.**—A football club operations application. Active.",
        "**KENYAN FUNDI MARKETPLACE.**—Verified tradespeople near you. In progress.",
      ], { small: true }),
    ],
  },
  {
    title: "WEATHER & MARKET REPORTS",
    note: `*Figures at the close of ${longDate}, for the twelve months preceding. Private repositories are counted, most of the Editor’s work being done in them.*`,
    columns: [
      (w) => [
        ...head("THE WEATHER", w),
        ...para(`**FORECAST.**—Commits brisk on ${DAYS[byCount[0][0]]}s, falling calm on ${DAYS[byCount.at(-1)[0]]}s.`, w, { after: 4 }),
        ...DATA.weekdays.flatMap(([d, count]) => leader(DAYS[d], fmt(count), w)),
        ...gap(5),
        ...para(`**HIGH-WATER MARK.**—${DATA.bestDay.count} contributions on ${date(DATA.bestDay.date, { day: "numeric", month: "long" })}. Longest unbroken spell, ${DATA.streak.longest} days.`, w),
      ],
      (w) => [
        ...head("THE LANGUAGE EXCHANGE", w),
        ...para("Share of the Editor’s commits by language, with the movement over the last sixty days.", w, { after: 4 }),
        ...cells(["Stock", "Year", "60 days", "Tone"], [0.34, 0.2, 0.22, 0.24], w, { face: "i", keep: true }),
        ...market.flatMap((l) => cells([l.name, `${l.year}%`, l.now === undefined ? "—" : `${l.now}%`, l.word], [0.34, 0.2, 0.22, 0.24], w)),
        ...gap(5),
        ...para(`**REMARKS.**—${remarks}.`, w),
      ],
      (w) => [
        ...head("THE LEDGER", w),
        ...leader("Contributions", fmt(DATA.contributions), w),
        ...leader("Active days", fmt(DATA.activeDays), w),
        ...leader("Pull requests opened", fmt(DATA.pullRequests), w),
        ...leader("Pull requests merged", fmt(DATA.pullRequestsMerged), w),
        ...leader("Lines added", fmt(DATA.lines.added), w),
        ...leader("Lines removed", fmt(DATA.lines.removed), w),
        ...leader("Repositories kept", fmt(DATA.repositories), w),
        ...gap(5),
        ...(MEDALS.length ? para("**HONOURS CONFERRED** by GitHub.", w, { mode: "center", keep: true, after: 6 }) : []),
        ...medals(w),
        ...(unpictured.length ? para(`Also: ${unpictured.join(", ")}.`, w, { mode: "center" }) : []),
      ],
    ],
    wide: (w) => [
      ...gap(14),
      ...head("A BIRD’S-EYE VIEW OF THE YEAR’S COMMITS", w, { size: T.head - 2 }),
      ...city(w),
      ...small("*One block for each day of the twelve months, raised according to its contributions. Engraved for this paper.*", w, { mode: "center" }),
    ],
  },
  {
    title: "THE YEAR IN BRIEF",
    flow: (w) =>
      notes(w, [
        "**MARCH.**—Smart stall booking, first version.",
        "**JUNE.**—Muthurwa Market smart stalls; Skill Connect.",
        "**JULY.**—Football ball tracking by computer vision.",
        "**AUGUST.**—The Editor joins Wakandi Kenya. Kyeteni Pay issues QR M-Pesa receipts.",
        "**SEPTEMBER.**—SACCO Health Check; Nairobi garbage detection; Jamii M-Pesa top-ups and chatbot.",
        "**OCTOBER.**—CRB Lookup shipped; Beijing FC Android application; Mandai; SOKA planned.",
        "**NOVEMBER.**—SOKA, Sprint 1; the FPL autopilot.",
      ]),
  },
  {
    title: "THE PORTRAIT GALLERY",
    note: "*Favourite characters of anime and manga, as kept at the Editor’s desk. Miss Ackerman holds first place.*",
    wide: (w) => gallery(w),
  },
  {
    title: "SOCIETY NOTES, CONTACT & CORRESPONDENCE",
    columns: [
      (w) => [
        ...head("SPORTING & SOCIETY NOTES", w),
        ...notes(w, [
          "**FOOTBALL.**—The Editor plays, follows the tactics, and builds tools for the club.",
          "**FASHIONS.**—Streetwear and Jordans are much favoured at this office.",
          "**ARTS.**—Anime and manga are read and watched with attention. Miss Mikasa Ackerman, of *Attack on Titan,* holds first place in the Editor’s esteem.",
        ]),
      ],
      (w) => [
        ...head("CONTACT & CORRESPONDENCE", w),
        ...para("Letters to the Editor, and all proposals of work in full-stack engineering, fintech and payments, or applied AI, should be addressed as follows:", w, { after: 5 }),
        ...para("**By electric mail:** smutinda301@gmail.com", w, { mode: "start" }),
        ...para("**By GitHub:** github.com/MWANZIAMUTINDA", w, { mode: "start" }),
        ...para("**Dateline:** Nairobi, Kenya.", w, { mode: "start" }),
      ],
      (w) =>
        box(w, (iw) => [
          byline("NOTICE", iw),
          head("LET US BUILD SOMETHING", iw),
          rule(iw, { part: 0.3, before: 2, after: 7, keep: true }),
          para("Engineer, full-stack, open to engagements in fintech and payments, and in applied AI.", iw, { mode: "center", after: 6 }),
          para("*Apply to the Editor.*", iw, { mode: "center" }),
        ]),
    ],
  },
];

// ---------------------------------------------------------------- layout

// Fill the columns to the smallest common height that holds everything.
function balance(items, count) {
  const total = items.reduce((sum, it) => sum + it.h, 0);
  const fit = (limit) => {
    const cols = [[]];
    let h = 0;
    for (let i = 0; i < items.length; i++) {
      if (items[i].gap && h === 0) continue; // no space or rule at the head of a column
      let j = i;
      let chunk = items[i].h;
      while (items[j].keep && j < items.length - 1) chunk += items[++j].h;
      if (h > 0 && h + chunk > limit) {
        if (cols.length === count) return null;
        cols.push([]);
        h = 0;
        if (items[i].gap) continue;
      }
      for (let k = i; k <= j; k++) cols.at(-1).push(items[k]);
      h += chunk;
      i = j;
    }
    return cols;
  };
  for (let limit = total / count; ; limit += 2) {
    const cols = fit(limit);
    if (cols) return cols;
  }
}

function build({ W, M, cols, type }) {
  T = type;
  const CW = W - 2 * M;
  const G = 26;
  const colW = (CW - (cols - 1) * G) / cols;
  const out = [];
  let y = 34;

  const stack = (items, x, top) => {
    let cy = top;
    for (const it of items) {
      out.push(it.draw(x, cy));
      cy += it.h;
    }
    return cy - top;
  };
  const columns = (lists) => {
    while (lists.at(-1)?.length === 0) lists.pop();
    const heights = lists.map((items) => {
      while (items.at(-1)?.gap) items.pop();
      return items.reduce((sum, it) => sum + it.h, 0);
    });
    const h = Math.max(...heights);
    lists.forEach((items, i) => {
      const x = M + i * (colW + G);
      stack(items, x, y);
      if (i) out.push(bar(x - G / 2 - 0.4, y, 0.8, h));
    });
    y += h;
  };

  // Masthead
  const wide = cols > 1;
  out.push(label(`VOL. ${volume}.`, M, y + 12, { size: 13, face: "b", spacing: 1.5 }));
  out.push(label(`No. ${issue}.`, W - M, y + 12, { size: 13, face: "b", anchor: "end", spacing: 1.5 }));
  if (wide)
    out.push(label(`ESTABLISHED ${date(DATA.firstActive, { day: "numeric", month: "long", year: "numeric" }).toUpperCase()}`, W / 2, y + 12, { size: 11.5, anchor: "middle", spacing: 3 }));
  y += 22;
  out.push(bar(M, y, CW, 1));
  y += 16;

  const earW = wide ? 142 : 0;
  const earH = 104;
  if (wide) {
    for (const x of [M, W - M - earW]) {
      out.push(`<rect x="${x}" y="${y}" width="${earW}" height="${earH}" fill="none" stroke="${INK}" stroke-width="1.5"/><rect x="${x + 5}" y="${y + 5}" width="${earW - 10}" height="${earH - 10}" fill="none" stroke="${INK}" stroke-width="0.6"/>`);
    }
    const lx = M + earW / 2;
    out.push(label("LATE CITY", lx, y + 30, { size: 14, face: "b", anchor: "middle", spacing: 2 }));
    out.push(label("EDITION", lx, y + 48, { size: 14, face: "b", anchor: "middle", spacing: 2 }));
    out.push(bar(lx - 34, y + 57, 68, 1));
    out.push(label("Nairobi, Kenya", lx, y + 75, { size: 13, face: "i", anchor: "middle" }));
    out.push(label("FULL-STACK & FINTECH", lx, y + 91, { size: 9.5, anchor: "middle", spacing: 0.8 }));
    const rx = W - M - earW / 2;
    out.push(label("PRICE:", rx, y + 26, { size: 12, face: "b", anchor: "middle", spacing: 4 }));
    out.push(label("1", rx, y + 68, { size: 44, face: "b", anchor: "middle" }));
    out.push(label("PULL REQUEST", rx, y + 88, { size: 11.5, face: "b", anchor: "middle", spacing: 1.2 }));
  }
  const room = CW - 2 * earW - (wide ? 36 : 0);
  const nameSize = Math.min(92, (100 * room) / width("The Daily Commit", "k", 100));
  const nameBase = wide ? y + 74 : y + nameSize * 0.78;
  out.push(`<g filter="url(#ink)">${label("The Daily Commit", W / 2, nameBase, { size: n(nameSize), face: "k", anchor: "middle" })}</g>`);
  out.push(label("BEING THE CHRONICLE OF MWANZIAMUTINDA", W / 2, nameBase + 26, { size: wide ? 12 : 10.5, anchor: "middle", spacing: wide ? 4 : 2 }));
  y = wide ? y + earH + 14 : nameBase + 44;

  out.push(bar(W / 2 - 170, y, 150, 1), bar(W / 2 + 20, y, 150, 1));
  out.push(`<path d="M${W / 2} ${y - 7} l7 7.5 l-7 7.5 l-7 -7.5 z" fill="${INK}"/>`);
  y += 28;
  out.push(label("“All the Code That’s Fit to Ship.”", W / 2, y, { size: 17, face: "i", anchor: "middle" }));
  y += 18;

  out.push(bar(M, y, CW, 3), bar(M, y + 5, CW, 1));
  y += 26;
  if (wide) {
    out.push(label(`VOL. ${volume}.—No. ${issue}.`, M, y, { size: 13, face: "b", spacing: 1.2 }));
    out.push(label(`NAIROBI, ${dateline}.`, W / 2, y, { size: 13, face: "b", anchor: "middle", spacing: 1.6 }));
    out.push(label("PRICE: 1 PULL REQUEST.", W - M, y, { size: 13, face: "b", anchor: "end", spacing: 1.2 }));
  } else {
    out.push(label(`NAIROBI, ${dateline}.`, W / 2, y, { size: 12, face: "b", anchor: "middle", spacing: 1 }));
    y += 19;
    out.push(label("PRICE: 1 PULL REQUEST.", W / 2, y, { size: 12, face: "b", anchor: "middle", spacing: 1.2 }));
  }
  y += 11;
  out.push(bar(M, y, CW, 1), bar(M, y + 3, CW, 3));
  y += 26;

  // Banner headline: one line across the page when wide, wrapped when narrow.
  const bannerSize = wide ? Math.min(46, (46 * CW) / width(BANNER, "b", 46, 0.5)) - 0.5 : 28;
  out.push("<g filter=\"url(#ink)\">");
  y += stack(para(BANNER, CW, { size: n(bannerSize), lead: bannerSize * 1.16, mode: "center", face: "b", spacing: 0.5, after: 8 }), M, y);
  out.push("</g>");
  for (const d of DECKS) y += stack(para(d, CW, { size: T.body + 2, lead: T.lead + 4, mode: "center" }), M, y);
  y += 10;
  out.push(bar(M, y, CW, 1));
  y += 16;

  // Departments
  for (const s of SECTIONS) {
    if (s.title) {
      y += 18;
      out.push(bar(M, y, CW, 3), bar(M, y + 5, CW, 1));
      y += 14;
      y += stack(para(s.title, CW, { size: wide ? 17 : 15, lead: wide ? 26 : 21, mode: "center", face: "b", spacing: wide ? 3 : 1.5 }), M, y);
      y += 6;
      out.push(bar(M, y, CW, 1));
      y += 14;
    }
    if (s.note) y += stack(small(s.note, CW, { mode: "center", after: 12 }), M, y);
    if (s.flow) columns(balance(s.flow(colW).flat(), cols));
    else if (s.columns && wide) columns(s.columns.map((make) => make(colW).flat()));
    else if (s.columns) columns([s.columns.flatMap((make, i) => [...(i ? rule(colW, { part: 0.4, before: 14, after: 14 }) : []), ...make(colW).flat()])]);
    if (s.wide) y += stack(s.wide(CW).flat(), M, y);
  }

  // Colophon
  y += 20;
  out.push(bar(M, y, CW, 1), bar(M, y + 3, CW, 3));
  y += 16;
  y += stack(
    para(`PRINTED AND PUBLISHED AT NAIROBI BY MWANZIAMUTINDA. VOLUME ${volume} MARKS THE FIRST YEAR OF THIS ACCOUNT; No. ${issue} COUNTS ITS ACTIVE DAYS. ALL FIGURES AS AT ${longDate.toUpperCase()}.`, CW, { size: T.tiny, lead: T.tiny * 1.6, mode: "center", spacing: 1 }),
    M,
    y,
  );
  const H = Math.ceil(y + 30);

  const title = `The Daily Commit, No. ${issue}: the GitHub profile of MWANZIAMUTINDA as a newspaper front page`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<defs>
<style>/*FONTS*/text{font-family:Paper,Georgia,'Times New Roman',serif;fill:${INK}}.b{font-weight:700}.i{font-style:italic}.k{font-family:PaperBlack,'Old English Text MT',Georgia,serif}</style>
<filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="11"/><feColorMatrix type="matrix" values="0 0 0 0 0.26  0 0 0 0 0.20  0 0 0 0 0.12  0 0 0 0.8 -0.30"/></filter>
<filter id="stain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.005 0.008" numOctaves="3" seed="4"/><feColorMatrix type="matrix" values="0 0 0 0 0.55  0 0 0 0 0.41  0 0 0 0 0.20  0 0 0 0.75 -0.27"/></filter>
<filter id="ink" x="-2%" y="-10%" width="104%" height="120%"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="1" seed="3" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="1.3" xChannelSelector="R" yChannelSelector="G"/></filter>
<linearGradient id="edge" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#6B4F26" stop-opacity="0.28"/><stop offset="0.06" stop-color="#6B4F26" stop-opacity="0"/><stop offset="0.94" stop-color="#6B4F26" stop-opacity="0"/><stop offset="1" stop-color="#6B4F26" stop-opacity="0.28"/></linearGradient>
<filter id="plate" color-interpolation-filters="sRGB"><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="1.2" intercept="-0.06"/><feFuncG type="linear" slope="1.17" intercept="-0.08"/><feFuncB type="linear" slope="1.08" intercept="-0.12"/></feComponentTransfer></filter>
<pattern id="hatch2" width="2.6" height="2.6" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)"><rect width="0.7" height="2.6" fill="${INK}"/></pattern>
</defs>
<rect width="${W}" height="${H}" fill="${PAPER}"/>
<rect width="${W}" height="${H}" filter="url(#stain)"/>
<rect width="${W}" height="${H}" filter="url(#grain)"/>
<rect width="${W}" height="${H}" fill="url(#edge)"/>
<rect x="10" y="10" width="${W - 20}" height="${H - 20}" fill="none" stroke="${INK}" stroke-width="2.5"/>
<rect x="16" y="16" width="${W - 32}" height="${H - 32}" fill="none" stroke="${INK}" stroke-width="0.8"/>
${out.join("\n")}
</svg>
`;
}

const EDITIONS = [
  { name: "front-page", W: 900, M: 36, cols: 3, type: { body: 14, lead: 18.5, small: 12.5, smallLead: 16.5, head: 17, tiny: 9.5 } },
  { name: "front-page-mobile", W: 460, M: 26, cols: 1, type: { body: 15.5, lead: 21, small: 14, smallLead: 19, head: 19, tiny: 10.5 } },
];
const pages = EDITIONS.map((e) => ({ name: e.name, svg: build(e) }));

// Embed each font, cut down to the characters both editions use.
const faces = [];
for (const f of Object.values(FACES)) {
  const subset = await subsetFont(f.woff2, [...f.used].join(""), { targetFormat: "woff2" });
  faces.push(`@font-face{${f.css};src:url(data:font/woff2;base64,${subset.toString("base64")}) format("woff2")}`);
}

mkdirSync("assets/newspaper", { recursive: true });
for (const { name, svg } of pages) {
  const out = svg.replace("/*FONTS*/", faces.join(""));
  writeFileSync(`assets/newspaper/${name}.svg`, out);
  console.log(`assets/newspaper/${name}.svg  ${Math.round(out.length / 1024)} KB  ${svg.match(/viewBox="0 0 (\d+ \d+)"/)[1].replace(" ", "×")}`);
}
