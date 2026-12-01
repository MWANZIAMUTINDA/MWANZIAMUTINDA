// Builds the profile as the front page of a nineteenth-century newspaper:
// one SVG for wide screens (three columns) and one for narrow screens (one
// column), both in assets/newspaper/.
//
// SVG has no line wrapping, so this script sets the type itself: it measures
// every word with HarfBuzz, breaks the lines, justifies them and balances the
// columns. The fonts are embedded, cut down to the characters used, so the
// page looks the same on every device.
//
// The pictures are the profile's own: the isometric contribution city, the
// portraits in assets/anime/, a photograph in assets/photos/ and GitHub's
// achievement badges. The stories are
// written below. The figures (issue number, date, weather, markets, ledger,
// city) come from data/stats.json, so the nightly refresh keeps them current.
//
// The sheet is aged the way a folded newspaper ages: split and chipped at
// its folds, torn along every edge, browned from the edges inward, foxed,
// water-stained, its ink rubbed pale in patches, and lying on a soft shadow.
// The damage is drawn from a fixed seed, so it is the same on every build,
// and it stays inside the margins, so no text is lost.
//
// Design: paper and ink throughout, with one spot colour kept for the city,
// the one bright thing on the page. Every space is a multiple of 4, there
// are four text sizes, and figures are set on dotted ledger lines.
//
// Fonts: Old Standard TT and UnifrakturMaguntia, SIL Open Font License
// (fonts/OFL-*.txt).
// Polished with unslop by Damir Sokolovsky (@heydamir), CC BY 4.0.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { feature, mesh } from "topojson-client";
import subsetFont from "subset-font";
import fontverter from "fontverter";
import harfbuzz from "harfbuzzjs";

const DATA = JSON.parse(readFileSync("data/stats.json", "utf8"));
const INK = "#1C1B18";
const PAPER = "#ECDFC0";
const SPOT = "#9B2D1F"; // printer's red: the city, the red cards, the map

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
const grid = (v) => Math.ceil(v / 4) * 4;
const cls = (face, spot) => (face === "r" && !spot ? "" : ` class="${[face === "r" ? "" : face, spot ? "s" : ""].join(" ").trim()}"`);
const date = (iso, options) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...options });
const list = (items) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const roman = (v) => ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"][v - 1] ?? String(v);
const days = (v) => `${v} ${v === 1 ? "day" : "days"}`;
const total = (items) => items.reduce((sum, it) => sum + it.h, 0);

// One line of text in a single face. anchor: start, middle or end.
function label(text, x, y, { size, face = "r", anchor = "start", spacing = 0, spot = false }) {
  const w = width(text, face, size, spacing) - spacing;
  const x0 = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x;
  const ls = spacing ? ` letter-spacing="${spacing}"` : "";
  return `<text x="${n(x0)}" y="${n(y)}" font-size="${size}"${ls}${cls(face, spot)}>${esc(text)}</text>`;
}

const bar = (x, y, w, h) => `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${INK}"/>`;

// A thick rule over a thin one (or the reverse), 8 high in all.
const doubleRule = (x, y, w, thickFirst = true) =>
  thickFirst ? bar(x, y, w, 3) + bar(x, y + 6, w, 1) : bar(x, y + 1, w, 1) + bar(x, y + 5, w, 3);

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

// Line breaking. widthAt(i) is the measure of line i. Justified text is
// broken as a whole paragraph, choosing the breaks that leave the most even
// word spaces; everything else is broken greedily.
function wrap(words, size, spacing, widthAt, justified) {
  const space = width(" ", "r", size, spacing);
  const items = words.map(({ runs, tight }) => ({
    runs,
    tight,
    w: runs.reduce((sum, r) => sum + width(r.t, r.face, size, spacing), 0),
  }));
  const N = items.length;
  const lines = [];

  if (!justified) {
    let line = [];
    let used = 0;
    for (const item of items) {
      const before = line.length && !line.at(-1).tight ? space : 0;
      if (line.length && used + before + item.w > widthAt(lines.length)) {
        lines.push({ words: line, w: used });
        line = [];
        used = 0;
      }
      used += (line.length ? before : 0) + item.w;
      line.push(item);
    }
    if (line.length) lines.push({ words: line, w: used, last: true });
    return lines;
  }

  // best[j].get(L): the cheapest way to set the first j words in L lines.
  const best = Array.from({ length: N + 1 }, () => new Map());
  best[0].set(0, { cost: 0 });
  const widest = Math.max(widthAt(0), widthAt(9));
  for (let j = 1; j <= N; j++) {
    let w = 0;
    let gaps = 0;
    for (let i = j - 1; i >= 0; i--) {
      w += items[i].w;
      if (i < j - 1 && !items[i].tight) {
        w += space;
        gaps++;
      }
      if (w > widest * 1.1 && j - i > 1) break;
      for (const [L, state] of best[i]) {
        const slack = widthAt(L) - w;
        if (slack < -gaps * space * 0.12 && j - i > 1) continue;
        let cost = 2;
        if (j === N) cost += j - i === 1 && N > 3 ? 40 : 0; // a lone last word
        else {
          // A line with nothing to stretch is the worst kind: it cannot be
          // justified at all, so it is priced as one very wide space.
          const stretch = slack / (Math.max(gaps, 1) * space);
          cost += 100 * stretch * stretch * (stretch < 0 ? 4 : 1) + (gaps ? 0 : 500);
        }
        const now = best[j].get(L + 1);
        if (!now || now.cost > state.cost + cost) best[j].set(L + 1, { cost: state.cost + cost, from: i, w });
      }
    }
  }
  let [count, state] = [...best[N]].reduce((a, b) => (b[1].cost < a[1].cost ? b : a));
  for (let j = N; j > 0; j = state.from, state = best[j].get(--count)) {
    lines.unshift({ words: items.slice(state.from, j), w: state.w, last: j === N });
  }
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
    if (line.last ? extra < 0 : extra < space * 3) gap = space + extra;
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
// T holds the type sizes of the edition being built, and its column width.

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
    cap = { t: first.t[0], size: capSize, w: grid(width(first.t[0], "b", capSize) + 4) };
    first.t = first.t.slice(1);
  }
  const inset = (i) => (cap ? (i < 3 ? cap.w : 0) : i === 0 ? indent : 0);
  const lines = wrap(words, size, spacing, (i) => w - inset(i), mode === "justify");
  return lines.map((line, i) => ({
    h: lead + (line.last ? after : 0),
    keep: keep || (cap && i < 2) || (lines.length > 1 && (i === 0 || i === lines.length - 2)),
    draw: (x, y) =>
      (cap && i === 0 ? label(cap.t, x, y + 2 * lead + base, { size: cap.size, face: "b" }) : "") +
      drawLine(line, x + inset(i), y + base, w - inset(i), { size, spacing, mode }),
  }));
}

const head = (text, w, o = {}) =>
  para(text, w, { size: T.head, lead: T.headLead, mode: "center", face: "b", keep: true, after: 4, ...o });
const byline = (text, w) =>
  para(text, w, { size: T.tiny, lead: 16, mode: "center", spacing: 1, keep: true, after: 4 });
const deck = (text, w) =>
  para(text, w, { size: T.body, lead: T.lead, mode: "center", face: "i", keep: true, after: 4 });
const small = (text, w, o = {}) => para(text, w, { size: T.small, lead: T.smallLead, ...o });

const gap = (h) => [{ h, gap: true, draw: () => "" }];

// A short centred rule. Its height is only the space around it.
function rule(w, { part = 0.2, before = 0, after = 8, keep = false } = {}) {
  return [{ h: before + after, keep, gap: !keep, draw: (x, y) => bar(x + (w * (1 - part)) / 2, y + before - 0.5, w * part, 1) }];
}

// "Monday . . . . . 135": the ledger line every figure on the page is set on.
function leader(left, right, w) {
  const size = T.body;
  const lw = width(left, "r", size);
  const rw = width(right, "b", size);
  return [
    {
      h: T.lead,
      draw: (x, y) => {
        const base = y + T.lead / 2 + size * 0.34;
        return (
          label(left, x, base, { size }) +
          label(right, x + w, base, { size, face: "b", anchor: "end" }) +
          `<line x1="${n(x + lw + 4)}" x2="${n(x + w - rw - 4)}" y1="${n(base - 1)}" y2="${n(base - 1)}" stroke="${INK}" stroke-width="1.1" stroke-dasharray="1 3"/>`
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
      h: T.smallLead,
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
  const pad = 16;
  const items = inner(w - 2 * pad).flat();
  const h = total(items) + 2 * pad;
  return [
    {
      h,
      draw: (x, y) => {
        let out = `<rect x="${n(x + 1)}" y="${n(y + 1)}" width="${n(w - 2)}" height="${n(h - 2)}" fill="none" stroke="${INK}" stroke-width="2"/><rect x="${n(x + 4.5)}" y="${n(y + 4.5)}" width="${n(w - 9)}" height="${n(h - 9)}" fill="none" stroke="${INK}" stroke-width="0.7"/>`;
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
// day's contributions: the profile's 3D skyline, redrawn as an engraving with
// a paper top, a hatched left face and a right face in the spot colour. On a
// wide page the two corners the city leaves empty hold its record figures
// and its caption; on a narrow page they follow it.
function city(w) {
  const max = Math.max(1, ...DATA.days.map((d) => d.count));
  const startDow = new Date(`${DATA.days[0].date}T00:00:00Z`).getUTCDay();
  const cw = 10;
  const ch = 5;
  const tall = 84;
  const blocks = DATA.days.map((d, i) => {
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
  const h = grid((maxY - minY) * scale);
  const g = 0.84; // gap between blocks

  const side = Math.min(w, T.col);
  const busiest = DATA.months.reduce((a, b) => (b.count > a.count ? b : a));
  const records = [
    ...small("**HIGH-WATER MARKS**", side, { mode: "center", spacing: 1, keep: true, after: 4 }),
    ...leader("Busiest month", `${date(`${busiest.month}-01`, { month: "long" })}, ${fmt(busiest.count)}`, side),
    ...leader("Best day", `${DATA.bestDay.count} on ${date(DATA.bestDay.date, { day: "numeric", month: "long" })}`, side),
    ...leader("Longest unbroken spell", days(DATA.streak.longest), side),
    ...leader("Present spell", days(DATA.streak.current), side),
  ];
  const caption = small("*One block for each day of the twelve months, raised according to its contributions. Engraved for this paper.*", side);
  const corners = w > 600;

  const drawing = {
    h,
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
        out += `<polygon points="${pt(x - a, y - H)} ${pt(x, y + c - H)} ${pt(x, y + c)} ${pt(x - a, y)}" fill="url(#hatch)"/>`;
        out += `<polygon points="${pt(x, y + c - H)} ${pt(x + a, y - H)} ${pt(x + a, y)} ${pt(x, y + c)}" fill="${SPOT}"/>`;
        out += `<polygon points="${roof}" fill="${PAPER}"/>`;
      }
      out += "</g>";
      // Months along the front-left edge, and the best day called out.
      let last = "";
      const starts = blocks.filter((b) => b.dow === 0 && b.date.slice(0, 7) !== last && (last = b.date.slice(0, 7)));
      for (const [i, b] of starts.entries()) {
        if (starts[i + 1]?.week - b.week < 3) continue; // a sliver of a month: its name would collide with the next
        out += label(date(`${b.date.slice(0, 7)}-01`, { month: "short" }).toUpperCase().slice(0, 3), ox + ((b.week - 6) * cw - cw - 4) * scale, oy + ((b.week + 6) * ch + ch + 12) * scale, { size: T.tiny, anchor: "end" });
      }
      const best = blocks.find((b) => b.date === DATA.bestDay.date);
      if (best) {
        const bx = ox + best.cx * scale;
        const by = oy + (best.cy - ch - best.height) * scale;
        const text = `${best.count} ON ${date(best.date, { day: "numeric", month: "short" }).toUpperCase()}`;
        const tw = width(text, "b", T.tiny) + 16;
        out += `<line x1="${n(bx)}" x2="${n(bx)}" y1="${n(by - 2)}" y2="${n(by - 24)}" stroke="${SPOT}" stroke-width="1"/>`;
        out += `<rect x="${n(bx - tw / 2)}" y="${n(by - 44)}" width="${n(tw)}" height="20" fill="${PAPER}" stroke="${SPOT}" stroke-width="1"/>`;
        out += label(text, bx, by - 34 + T.tiny * 0.34, { size: T.tiny, face: "b", anchor: "middle", spot: true });
      }
      if (corners) {
        let cy = y0 + 8;
        for (const it of records) {
          out += it.draw(x0 + w - side, cy);
          cy += it.h;
        }
        cy = y0 + h - total(caption) - 8;
        for (const it of caption) {
          out += it.draw(x0, cy);
          cy += it.h;
        }
      }
      return out;
    },
  };
  return corners ? [drawing] : [drawing, ...caption, ...gap(16), ...records];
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

// GitHub's own achievement badges, from assets/achievements/. An achievement
// with no image on file is named in words instead.
const MEDALS = DATA.achievements.map((a) => {
  const file = `assets/achievements/${a.name.toLowerCase().replaceAll(" ", "-")}.png`;
  return { ...a, href: existsSync(file) ? `data:image/png;base64,${readFileSync(file).toString("base64")}` : null };
});

// A row of plates, each with its captions beneath. Plates are printed in the
// page's own ink, so the city stays the only colour.
function plates(w, list, { perRow, width: pw, height: ph, framed, tag, filter = "plate" }) {
  const cell = w / perRow;
  const captions = list.map((p) => p.captions(cell - 8));
  const rowH = grid(ph + 8 + Math.max(...captions.map(total)) + 12);
  return [
    {
      h: rowH * Math.ceil(list.length / perRow),
      draw: (x0, y0) =>
        list
          .map((p, i) => {
            const cx = x0 + (i % perRow) * cell + cell / 2;
            const y = y0 + Math.floor(i / perRow) * rowH;
            const x = cx - pw / 2;
            let out = `<image href="${p.href}" x="${n(x)}" y="${n(y)}" width="${n(pw)}" height="${n(ph)}" preserveAspectRatio="xMidYMid slice" filter="url(#${filter})" style="mix-blend-mode:multiply"/>`;
            if (framed)
              out += `<rect x="${n(x)}" y="${n(y)}" width="${n(pw)}" height="${n(ph)}" fill="none" stroke="${INK}" stroke-width="1.4"/><rect x="${n(x - 3)}" y="${n(y - 3)}" width="${n(pw + 6)}" height="${n(ph + 6)}" fill="none" stroke="${INK}" stroke-width="0.5"/>`;
            const mark = tag?.(p);
            if (mark) {
              const tw = width(mark, "b", T.tiny) + 12;
              const tx = cx + pw / 2 - tw + 4;
              out += `<rect x="${n(tx)}" y="${n(y + ph - 16)}" width="${n(tw)}" height="16" rx="8" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`;
              out += label(mark, tx + tw / 2, y + ph - 8 + T.tiny * 0.34, { size: T.tiny, face: "b", anchor: "middle" });
            }
            let cy = y + ph + 8;
            for (const it of captions[i]) {
              out += it.draw(cx - cell / 2 + 4, cy);
              cy += it.h;
            }
            return out;
          })
          .join(""),
    },
  ];
}

function gallery(w) {
  const perRow = w > 600 ? 10 : 5;
  const pw = Math.min(grid(w / perRow) - 20, 96);
  return plates(
    w,
    PORTRAITS.map((p) => ({
      href: p.href,
      captions: (cw) => [
        ...para(p.name, cw, { size: T.small, lead: 16, mode: "center", face: "b" }),
        ...para(p.series, cw, { size: T.tiny, lead: 16, mode: "center", face: "i" }),
      ],
    })),
    { perRow, width: pw, height: grid(pw * 1.45), framed: true },
  );
}

function medals(w) {
  const shown = MEDALS.filter((m) => m.href);
  if (!shown.length) return [];
  return plates(
    w,
    shown.map((m) => ({
      href: m.href,
      tier: m.tier,
      captions: (cw) => para(m.name, cw, { size: T.tiny, lead: 16, mode: "center", face: "b" }),
    })),
    { perRow: Math.min(shown.length, 4), width: 56, height: 56, filter: "medal", tag: (m) => (m.tier > 1 ? `×${m.tier}` : null) },
  );
}

// A photograph the width of a column, printed as a plate in a double frame
// with its caption beneath, and kept whole.
// The year's contributions dealt as a hand of playing cards, one card for each
// digit: an ace for 1, a card face down for 0. Suits take turns.
const SUITS = [
  ["spades", "M12 1.8C6.9 7.2 3.6 10.3 3.6 13.6a4.35 4.35 0 0 0 7.1 3.36c-.3 1.9-1 3.26-2.35 4.54h7.3c-1.35-1.28-2.05-2.64-2.35-4.54a4.35 4.35 0 0 0 7.1-3.36c0-3.3-3.3-6.4-8.4-11.8Z"],
  ["hearts", "M12 21.4C6.1 15.9 2.6 12.4 2.6 8.6a4.85 4.85 0 0 1 4.85-4.85c1.8 0 3.5.87 4.55 2.33a5.63 5.63 0 0 1 4.55-2.33A4.85 4.85 0 0 1 21.4 8.6c0 3.8-3.5 7.3-9.4 12.8Z"],
  ["clubs", "M12 2a4.1 4.1 0 0 0-4.1 4.1c0 .93.31 1.79.83 2.48a4.1 4.1 0 1 0 2.9 7.33c-.28 2.2-1.02 3.72-2.43 5.09h5.6c-1.41-1.37-2.15-2.89-2.43-5.09a4.1 4.1 0 1 0 2.9-7.33c.52-.69.83-1.55.83-2.48A4.1 4.1 0 0 0 12 2Z"],
  ["diamonds", "M12 1.5 19.3 12 12 22.5 4.7 12Z"],
];
const L = 0, C = 50, R = 100;
const PIPS = {
  2: [[C, 0], [C, 100, 1]],
  3: [[C, 0], [C, 50], [C, 100, 1]],
  4: [[L, 0], [R, 0], [L, 100, 1], [R, 100, 1]],
  5: [[L, 0], [R, 0], [C, 50], [L, 100, 1], [R, 100, 1]],
  6: [[L, 0], [R, 0], [L, 50], [R, 50], [L, 100, 1], [R, 100, 1]],
  7: [[L, 0], [R, 0], [C, 25], [L, 50], [R, 50], [L, 100, 1], [R, 100, 1]],
  8: [[L, 0], [R, 0], [C, 25], [L, 50], [R, 50], [C, 75, 1], [L, 100, 1], [R, 100, 1]],
  9: [[L, 0], [R, 0], [L, 33.3], [R, 33.3], [C, 50], [L, 66.7, 1], [R, 66.7, 1], [L, 100, 1], [R, 100, 1]],
};
const CARD_WORDS = ["a card face down for nought", "ace", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

function playingCard(x, y, cw, digit, suitIndex) {
  const ch = cw * 1.4;
  const em = cw / 14;
  const [suit, path] = SUITS[suitIndex % 4];
  const colour = suit === "hearts" || suit === "diamonds" ? SPOT : INK;
  const pip = (cx, cy, size, flip) =>
    `<path d="${path}" fill="${colour}" transform="translate(${n(cx - size / 2)} ${n(cy - size / 2)}) scale(${n(size / 24 * 100) / 100})${flip ? " rotate(180 12 12)" : ""}"/>`;
  let out = `<rect x="${n(x + 1.5)}" y="${n(y + 2)}" width="${n(cw)}" height="${n(ch)}" rx="${n(em * 0.9)}" fill="${INK}" opacity="0.22"/>`;
  out += `<rect x="${n(x)}" y="${n(y)}" width="${n(cw)}" height="${n(ch)}" rx="${n(em * 0.9)}" fill="#F5EDD6" stroke="${INK}" stroke-width="0.8"/>`;
  if (digit === 0) {
    const m = em * 0.9;
    return out + `<rect x="${n(x + m)}" y="${n(y + m)}" width="${n(cw - 2 * m)}" height="${n(ch - 2 * m)}" rx="${n(em * 0.5)}" fill="url(#cardback)" stroke="${INK}" stroke-width="0.6"/>`;
  }
  const rank = digit === 1 ? "A" : String(digit);
  const index =
    label(rank, x + em * 1.5, y + em * 2.3, { size: n(em * 2), face: "b", anchor: "middle", spot: colour === SPOT }) +
    pip(x + em * 1.5, y + em * 3.3, em * 1.3);
  out += index + `<g transform="rotate(180 ${n(x + cw / 2)} ${n(y + ch / 2)})">${index}</g>`;
  if (digit === 1) return out + pip(x + cw / 2, y + ch / 2, em * 4.6);
  const [px, py, pw, ph] = [x + cw * 0.27, y + ch * 0.17, cw * 0.46, ch * 0.66];
  for (const [u, v, flip] of PIPS[digit]) out += pip(px + (pw * u) / 100, py + (ph * v) / 100, em * 2.3, flip);
  return out;
}

function hand(w, value) {
  const digits = [...String(value)].map(Number);
  const step = 0.7;
  const cw = Math.min(64, Math.floor((w - 24) / (1 + step * (digits.length - 1)) / 4) * 4);
  const ch = cw * 1.4;
  const caption = small(`*The year’s hand: ${list(digits.map((d) => CARD_WORDS[d]))}; being the ${fmt(value)} contributions of the twelve months.*`, w, { mode: "center" });
  return [
    {
      h: grid(ch + 28) + total(caption),
      draw: (x, y) => {
        const mid = (digits.length - 1) / 2;
        let out = `<defs><pattern id="cardback" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" fill="${SPOT}"/><path d="M0 0H4M0 0V4" stroke="#F5EDD6" stroke-width="0.9"/></pattern></defs>`;
        digits.forEach((d, i) => {
          const cx = x + w / 2 + (i - mid) * cw * step;
          const top = y + 12;
          out += `<g transform="rotate(${n((i - mid) * 8)} ${n(cx)} ${n(top + ch * 2.4)})">${playingCard(cx - cw / 2, top, cw, d, i)}</g>`;
        });
        let cy = y + grid(ch + 28);
        for (const it of caption) {
          out += it.draw(x, cy);
          cy += it.h;
        }
        return out;
      },
    },
  ];
}

// A chess set drawn in perspective, as if photographed on the table: a wooden
// board seen from White's side, turned pieces shaded from the left, and the
// checked King's square marked in red. Position: the end of Morphy's "Opera
// Game" (Paris, 1858), White's rook mating on d8.
const OPERA = { white: "Kc1 Rd8 Bg5 a2 b2 c2 e4 f2 g2 h2", black: "Ke8 Qe6 Nb8 Bf8 Rh8 a7 e5 f7 g7 h7" };
const OPERA_MOVES = "e4 e5,Nf3 d6,d4 Bg4,dxe5 Bxf3,Qxf3 dxe5,Bc4 Nf6,Qb3 Qe7,Nc3 c6,Bg5 b5,Nxb5 cxb5,Bxb5+ Nbd7,O-O-O Rd8,Rxd7 Rxd7,Rd1 Qe6,Bxd7+ Nxd7,Qb8+ Nxb8,Rd8#".split(",").map((m) => m.split(" "));

// Profiles of the turned pieces: [height, radius] from the foot up, in units
// of one hundredth of a square.
const foot = (r) => [[0, r], [7, r + 1], [11, r - 2], [15, r - 8], [19, r - 6], [23, r - 12]];
const TURNED = {
  p: { r: 29, body: [...foot(29), [45, 10], [60, 9], [64, 17], [68, 17], [70, 9], [74, 11], [78, 14], [86, 16.5], [94, 15], [101, 10], [105, 0]], rings: [[11, 27], [66, 17]] },
  r: { r: 33, body: [...foot(33), [45, 17], [80, 15], [86, 22], [90, 22], [94, 19], [98, 26], [108, 26], [120, 26]], rings: [[11, 31], [88, 22]], flat: 26 },
  b: { r: 33, body: [...foot(33), [55, 12], [85, 10], [89, 19], [93, 19], [96, 11], [100, 13], [112, 17], [122, 17], [136, 11], [146, 4], [148, 5], [152, 6], [156, 4], [158, 0]], rings: [[11, 31], [91, 19]] },
  q: { r: 35, body: [...foot(35), [60, 13], [100, 10], [104, 20], [108, 20], [111, 12], [116, 13], [140, 19], [150, 23], [152, 22]], rings: [[11, 33], [106, 20]], flat: 22 },
  k: { r: 36, body: [...foot(36), [65, 14], [110, 11], [114, 22], [118, 22], [121, 13], [126, 14], [150, 22], [158, 24], [162, 19], [167, 11], [170, 6]], rings: [[11, 34], [116, 22]], flat: 6 },
  n: { r: 33, body: [...foot(33), [26, 20]], rings: [[11, 31]], flat: 20 },
};

function turned(kind, white, e) {
  const { r, body, rings, flat } = TURNED[kind];
  const paint = white ? "url(#ivory)" : "url(#ebony)";
  const [top, pit, line] = white ? ["#F8EED0", "#A8915F", "#3B2A14"] : ["#5A4636", "#0B0705", "#000000"];
  const side = (sign) => {
    const pts = body.map(([h, rad]) => [sign * rad, -h]);
    let d = "";
    for (let i = 1; i < pts.length - 1; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[i + 1];
      d += `Q${n(x1)} ${n(y1)} ${n((x1 + x2) / 2)} ${n((y1 + y2) / 2)}`;
    }
    return { d, end: pts.at(-1) };
  };
  const right = side(1);
  const left = side(-1);
  // Up the right side, across the top, then the left side reversed by mirroring.
  const outline = `M${r} 0${right.d}L${n(right.end[0])} ${n(right.end[1])}L${n(left.end[0])} ${n(left.end[1])}`;
  const mirror = body.map(([h, rad]) => [-rad, -h]).reverse();
  let back = "";
  for (let i = 1; i < mirror.length - 1; i++) {
    const [x1, y1] = mirror[i];
    const [x2, y2] = mirror[i + 1];
    back += `Q${n(x1)} ${n(y1)} ${n((x1 + x2) / 2)} ${n((y1 + y2) / 2)}`;
  }
  let out = `<ellipse cx="0" cy="1.5" rx="${n(r * 1.07)}" ry="${n(r * e * 1.12)}" fill="#0E0804" opacity="0.5"/>`;
  out += `<path d="${outline}${back}L${-r} 0A${r} ${n(r * e)} 0 0 0 ${r} 0Z" fill="${paint}" stroke="${line}" stroke-opacity="0.55" stroke-width="1.6" stroke-linejoin="round"/>`;
  for (const [h, rad] of rings) out += `<path d="M${-rad} ${-h}A${rad} ${n(rad * e)} 0 0 0 ${rad} ${-h}" fill="none" stroke="${line}" stroke-opacity="0.4" stroke-width="1.6"/>`;
  const cap = (h, rad, fill) => `<ellipse cx="0" cy="${-h}" rx="${rad}" ry="${n(rad * e)}" fill="${fill}" stroke="${line}" stroke-opacity="0.45" stroke-width="1.2"/>`;
  if (kind === "r") {
    out += cap(120, 26, top) + cap(119, 17, pit);
    for (const x of [-15, 0, 15]) out += `<rect x="${x - 3.5}" y="${n(-120 + Math.sqrt(1 - (x / 26) ** 2) * 26 * e - 1)}" width="7" height="10" fill="${pit}" opacity="0.7"/>`;
  }
  if (kind === "b") out += `<path d="M3 -143L13 -121" stroke="${pit}" stroke-width="3.2" stroke-linecap="round"/>`;
  if (kind === "q") {
    out += cap(152, 22, top);
    const beads = [...Array(8)].map((_, i) => [22 * Math.cos((i * Math.PI) / 4), -153 + 22 * e * Math.sin((i * Math.PI) / 4)]).sort((p, q) => p[1] - q[1]);
    const dome = `<ellipse cx="0" cy="-159" rx="10" ry="8" fill="${paint}" stroke="${line}" stroke-opacity="0.5" stroke-width="1.2"/><circle cx="0" cy="-169" r="5" fill="${paint}" stroke="${line}" stroke-opacity="0.5" stroke-width="1.2"/>`;
    const bead = ([x, y]) => `<circle cx="${n(x)}" cy="${n(y)}" r="4.6" fill="${paint}" stroke="${line}" stroke-opacity="0.5" stroke-width="1"/>`;
    out += beads.slice(0, 4).map(bead).join("") + dome + beads.slice(4).map(bead).join("");
  }
  if (kind === "k") out += cap(170, 6, top) + `<path d="M-3.5 -168V-181H-11V-188H-3.5V-198H3.5V-188H11V-181H3.5V-168Z" fill="${paint}" stroke="${line}" stroke-opacity="0.6" stroke-width="1.4" stroke-linejoin="round"/>`;
  if (kind === "n") {
    const turn = white ? "" : ' transform="scale(-1 1)"';
    out += `<g${turn}><path d="M-20 -24C-22 -50 -8 -62 -2 -78C-10 -74 -22 -66 -30 -66L-37 -77C-31 -93 -19 -109 -3 -119L0 -134L10 -123C29 -112 35 -80 22 -24Z" fill="${paint}" stroke="${line}" stroke-opacity="0.6" stroke-width="1.6" stroke-linejoin="round"/><circle cx="-11" cy="-99" r="2.6" fill="${pit}"/><path d="M-33 -73L-28 -75M12 -118C22 -104 26 -84 22 -60" fill="none" stroke="${line}" stroke-opacity="0.5" stroke-width="1.6" stroke-linecap="round"/></g>`;
  }
  // The glint where the light catches the head.
  const head = body.at(-1)[0] - (kind === "p" ? 18 : kind === "b" ? 34 : 14);
  if (kind !== "n") out += `<ellipse cx="${kind === "p" ? -6 : -7}" cy="${-head}" rx="3.2" ry="6" fill="#FFFFFF" opacity="${white ? 0.55 : 0.28}"/>`;
  return out;
}

function chess(w) {
  const near = Math.min(grid(w) - 24, 520);
  const sq = near / 8;
  const reach = 26; // how far off the camera sits, in squares
  const tilt = 0.62; // depth of the nearest square against its width
  const K = tilt * sq * reach;
  const caption = small("*The board at the close of the game. White’s Rook gives mate; the square of the Black King is marked in red.*", w, { mode: "center" });
  const tall = grid(sq * 6.2);
  return [
    {
      h: tall + 8 + total(caption),
      draw: (x, y) => {
        const cx = x + w / 2;
        const yN = y + tall - sq * 1.05;
        const s = (v) => reach / (v + reach);
        const at = (u, v) => [n(cx + u * sq * s(v)), n(yN - K * (1 - s(v)))];
        const poly = (pts, attrs) => `<polygon points="${pts.map((p) => p.join(",")).join(" ")}" ${attrs}/>`;
        const rim = 0.5;
        const thick = sq * 0.34;
        const [fl, fr, bl, br] = [at(-4 - rim, -rim), at(4 + rim, -rim), at(-4 - rim, 8 + rim), at(4 + rim, 8 + rim)];
        let out = `<defs>
<linearGradient id="ivory" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#8A744A"/><stop offset="0.3" stop-color="#FFF7DE"/><stop offset="0.6" stop-color="#E2CE9E"/><stop offset="1" stop-color="#6A5532"/></linearGradient>
<linearGradient id="ebony" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#0C0705"/><stop offset="0.3" stop-color="#7A6250"/><stop offset="0.55" stop-color="#2B1D14"/><stop offset="1" stop-color="#040201"/></linearGradient>
<linearGradient id="boardshade" x1="0" x2="1" y1="1" y2="0"><stop offset="0" stop-color="#FFFFFF" stop-opacity="0.14"/><stop offset="0.5" stop-color="#000000" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity="0.3"/></linearGradient>
<linearGradient id="boardedge" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#4A2F1A"/><stop offset="1" stop-color="#1E120A"/></linearGradient>
<filter id="wood" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.011 0.38" numOctaves="3" seed="9" result="t"/><feColorMatrix in="t" values="0 0 0 0 0.16  0 0 0 0 0.08  0 0 0 0 0.02  1.5 0 0 0 -0.5" result="g"/><feComposite in="g" in2="SourceAlpha" operator="in" result="gi"/><feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="gi"/></feMerge></filter>
<filter id="cast" x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation="${n(sq * 0.03)}"/></filter>
<filter id="tablecast" x="-10%" y="-30%" width="120%" height="160%"><feGaussianBlur stdDeviation="${n(sq * 0.16)}"/></filter>
</defs>`;
        // The board's shadow on the table.
        out += poly([[fl[0] + sq * 0.2, fl[1] + thick], [fr[0] + sq * 0.5, fr[1] + thick + sq * 0.2], [fr[0] + sq * 0.6, fr[1] - sq], [fl[0], fl[1] + thick + sq * 0.35]], `fill="#1C1208" opacity="0.5" filter="url(#tablecast)"`);
        // Front edge, frame, then the squares.
        out += poly([fl, fr, [fr[0], fr[1] + thick], [fl[0], fl[1] + thick]], `fill="url(#boardedge)" stroke="#120A05" stroke-width="0.8"`);
        let top = poly([fl, fr, br, bl], `fill="#573620" stroke="#1E120A" stroke-width="0.8"`);
        top += poly([at(-4.08, -0.08), at(4.08, -0.08), at(4.08, 8.08), at(-4.08, 8.08)], `fill="#24160C"`);
        for (let rank = 8; rank >= 1; rank--)
          for (let file = 0; file < 8; file++) {
            const dark = (file + rank) % 2 === 1;
            top += poly([at(file - 4, rank - 1), at(file - 3, rank - 1), at(file - 3, rank), at(file - 4, rank)], `fill="${dark ? "#7B4E2B" : "#E4CD9B"}"`);
          }
        top += poly([at(0, 7), at(1, 7), at(1, 8), at(0, 8)], `fill="${SPOT}" opacity="0.85"`);
        out += `<g filter="url(#wood)">${top}</g>`;
        out += poly([fl, fr, br, bl], `fill="url(#boardshade)"`);
        out += `<path d="M${fl.join(" ")}L${fr.join(" ")}" stroke="#C39A66" stroke-opacity="0.6" stroke-width="1"/>`;
        const men = Object.entries(OPERA)
          .flatMap(([colour, list]) =>
            list.split(" ").map((man) => ({
              white: colour === "white",
              kind: man.length === 3 ? man[0].toLowerCase() : "p",
              file: man.at(-2).charCodeAt(0) - 97,
              rank: +man.at(-1),
            })),
          )
          .sort((p, q) => q.rank - p.rank || p.file - q.file);
        const place = (m) => {
          const v = m.rank - 0.5;
          const [px, py] = at(m.file - 3.5, v);
          return { px, py, scale: n(((sq * s(v)) / 100) * 1000) / 1000, e: (tilt * reach) / (v + reach) };
        };
        out += `<g filter="url(#cast)" fill="#140C06" opacity="0.62">${men
          .map((m) => {
            const { px, py, scale, e } = place(m);
            const r = TURNED[m.kind].r;
            return `<ellipse cx="${n(px + r * 0.9 * scale)}" cy="${n(py - r * 0.22 * scale)}" rx="${n(r * 1.8 * scale)}" ry="${n(r * e * 1.05 * scale)}" transform="rotate(-8 ${px} ${py})"/>`;
          })
          .join("")}</g>`;
        for (const m of men) {
          const { px, py, scale, e } = place(m);
          out += `<g transform="translate(${px} ${py}) scale(${scale})">${turned(m.kind, m.white, e)}</g>`;
        }
        let cy = y + tall + 8;
        for (const it of caption) {
          out += it.draw(x, cy);
          cy += it.h;
        }
        return out;
      },
    },
  ];
}

// A wide plate with a quotation set under it: the two hands of Michelangelo's
// "Creation of Adam" (public domain) reaching for the GitHub mark.
function banner(w, file, ratio, quote, by) {
  const href = `data:image/jpeg;base64,${readFileSync(file).toString("base64")}`;
  const pw = Math.min(grid(w) - 8, 640);
  const ph = Math.round(pw * ratio);
  const words = [
    ...para(quote, w, { size: T.head + 6, lead: T.headLead + 8, mode: "center", face: "i", keep: true }),
    ...para(by, w, { size: T.tiny, lead: 16, mode: "center", spacing: 1, keep: true }),
  ];
  return [
    {
      h: ph + 24 + total(words),
      draw: (x, y) => {
        const px = x + (w - pw) / 2;
        let out = `<rect x="${n(px)}" y="${n(y + 4)}" width="${pw}" height="${ph}" fill="${INK}"/>`;
        out += `<image href="${href}" x="${n(px)}" y="${n(y + 4)}" width="${pw}" height="${ph}" preserveAspectRatio="xMidYMid slice" filter="url(#night)"/>`;
        out += `<rect x="${n(px)}" y="${n(y + 4)}" width="${pw}" height="${ph}" fill="none" stroke="${INK}" stroke-width="1.4"/><rect x="${n(px - 3)}" y="${n(y + 1)}" width="${pw + 6}" height="${ph + 6}" fill="none" stroke="${INK}" stroke-width="0.5"/>`;
        let cy = y + ph + 20;
        for (const it of words) {
          out += it.draw(x, cy);
          cy += it.h;
        }
        return out;
      },
    },
  ];
}

// A map of the world (Natural Earth coastlines, public domain) on a plain
// grid of latitude and longitude, with the Editor's city marked in red.
const HOME = { name: "NAIROBI", lat: -1.29, lon: 36.82, where: "1°17′ S., 36°49′ E." };
const WORLD = (() => {
  const atlas = createRequire(import.meta.url)("world-atlas/land-110m.json");
  return feature(atlas, atlas.objects.land).features.flatMap((g) => (g.geometry.type === "Polygon" ? [g.geometry.coordinates] : g.geometry.coordinates));
})();

// Frontiers between countries (not coastlines), and Kenya itself.
const NATIONS = createRequire(import.meta.url)("world-atlas/countries-110m.json");
const BORDERS = mesh(NATIONS, NATIONS.objects.countries, (a, b) => a !== b).coordinates;
const KENYA = feature(NATIONS, NATIONS.objects.countries).features.find((c) => c.properties.name === "Kenya");

function worldMap(w) {
  const mw = Math.min(grid(w) - 8, 720);
  const [north, south] = [84, -58];
  const k = mw / 360;
  const mh = Math.round((north - south) * k);
  const caption = small(`*The world and its countries, showing the situation of this office: Nairobi, Kenya (in red), ${HOME.where}*`, w, { mode: "center" });
  return [
    {
      h: mh + 20 + total(caption),
      draw: (x, y) => {
        const mx = x + (w - mw) / 2, my = y + 4;
        const at = (lon, lat) => [n(mx + (lon + 180) * k), n(my + (north - lat) * k)];
// A ring that crosses the 180th meridian is unrolled, then cut at the
        // edges of the map and each piece drawn where it belongs.
        const cut = (ring, edge, keepLess) => {
          const out = [];
          ring.forEach((p, i) => {
            const q = ring[(i + 1) % ring.length];
            const pin = keepLess ? p[0] <= edge : p[0] >= edge;
            const qin = keepLess ? q[0] <= edge : q[0] >= edge;
            if (pin) out.push(p);
            if (pin !== qin) out.push([edge, p[1] + ((q[1] - p[1]) * (edge - p[0])) / (q[0] - p[0])]);
          });
          return out;
        };
        const draw = (ring, shift) => (ring.length < 3 ? "" : "M" + ring.map((p) => at(p[0] + shift, p[1]).join(" ")).join("L") + "Z");
        const land = WORLD.flat()
          .map((ring) => {
            let turn = 0;
            const rolled = ring.map((p, i) => {
              if (i) turn += p[0] - ring[i - 1][0] > 180 ? -360 : p[0] - ring[i - 1][0] < -180 ? 360 : 0;
              return [p[0] + turn, p[1]];
            });
            return [-1, 0, 1].map((t) => draw(cut(cut(rolled, -180 + 360 * t, false), 180 + 360 * t, true), -360 * t)).join("");
          })
          .join("");
        let out = `<defs><clipPath id="mapclip"><rect x="${n(mx)}" y="${n(my)}" width="${mw}" height="${mh}"/></clipPath></defs>`;
        out += `<g clip-path="url(#mapclip)">`;
        for (let lon = -150; lon <= 150; lon += 30) out += `<path d="M${at(lon, north).join(" ")}V${n(my + mh)}" stroke="${INK}" stroke-opacity="0.22" stroke-width="0.5"/>`;
        for (let lat = -30; lat <= 60; lat += 30) out += `<path d="M${n(mx)} ${at(0, lat)[1]}H${n(mx + mw)}" stroke="${INK}" stroke-opacity="${lat === 0 ? 0.5 : 0.22}" stroke-width="0.5"${lat === 0 ? ' stroke-dasharray="4 3"' : ""}/>`;
        out += `<path d="${land}" fill="#CDBB91" stroke="${INK}" stroke-width="${mw > 500 ? 0.7 : 0.5}" stroke-linejoin="round"/></g>`;
        // Frontiers, broken wherever a line would jump across the 180th meridian.
        const frontiers = BORDERS.map((line) => line.map((p, i) => (i && Math.abs(p[0] - line[i - 1][0]) < 180 ? "L" : "M") + at(p[0], p[1]).join(" ")).join("")).join("");
        const kenya = (KENYA.geometry.type === "Polygon" ? [KENYA.geometry.coordinates] : KENYA.geometry.coordinates).flat().map((ring) => draw(ring, 0)).join("");
        out = out.slice(0, -4) + `<path d="${kenya}" fill="${SPOT}" fill-opacity="0.38"/><path d="${frontiers}" fill="none" stroke="${INK}" stroke-opacity="0.6" stroke-width="${mw > 500 ? 0.45 : 0.3}" stroke-linejoin="round"/></g>`;
        out += `<rect x="${n(mx)}" y="${n(my)}" width="${mw}" height="${mh}" fill="none" stroke="${INK}" stroke-width="1.4"/><rect x="${n(mx - 3)}" y="${n(my - 3)}" width="${mw + 6}" height="${mh + 6}" fill="none" stroke="${INK}" stroke-width="0.5"/>`;
        // The office: a red point in a ring, named on a tag out in the ocean.
        const [hx, hy] = at(HOME.lon, HOME.lat);
        const size = mw > 500 ? 11 : 9;
        const tw = width(HOME.name, "b", size, 1) + 10;
        const tx = hx + (mw > 500 ? 34 : 22), ty = hy + (mw > 500 ? 22 : 16);
        out += `<path d="M${hx} ${hy}L${n(tx)} ${n(ty)}" stroke="${SPOT}" stroke-width="0.9"/>`;
        out += `<circle cx="${hx}" cy="${hy}" r="${mw > 500 ? 8 : 6}" fill="none" stroke="${SPOT}" stroke-width="1.2"/><circle cx="${hx}" cy="${hy}" r="${mw > 500 ? 3.2 : 2.6}" fill="${SPOT}"/>`;
        out += `<rect x="${n(tx)}" y="${n(ty - size * 0.8)}" width="${n(tw)}" height="${n(size * 1.6)}" fill="${PAPER}" stroke="${SPOT}" stroke-width="0.8"/>`;
        out += label(HOME.name, tx + 5, ty + size * 0.35, { size, face: "b", spacing: 1, spot: true });
        let cy = y + mh + 16;
        for (const it of caption) {
          out += it.draw(x, cy);
          cy += it.h;
        }
        return out;
      },
    },
  ];
}

function photo(w, file, text) {
  const href = `data:image/jpeg;base64,${readFileSync(file).toString("base64")}`;
  const side = grid(w) - 8;
  const caption = small(text, w, { mode: "center" });
  return [
    {
      h: side + 16 + total(caption),
      draw: (x, y) => {
        const px = x + (w - side) / 2;
        let out = `<image href="${href}" x="${n(px)}" y="${n(y + 4)}" width="${side}" height="${side}" preserveAspectRatio="xMidYMid slice" filter="url(#plate)" style="mix-blend-mode:multiply"/>`;
        out += `<rect x="${n(px)}" y="${n(y + 4)}" width="${side}" height="${side}" fill="none" stroke="${INK}" stroke-width="1.4"/><rect x="${n(px - 3)}" y="${n(y + 1)}" width="${side + 6}" height="${side + 6}" fill="none" stroke="${INK}" stroke-width="0.5"/>`;
        let cy = y + side + 16;
        for (const it of caption) {
          out += it.draw(x, cy);
          cy += it.h;
        }
        return out;
      },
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

const pct = (v) => `${v.toFixed(1)}%`;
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
  ...rule(w, { keep: true }),
  ...paras.flatMap((p, i) => para(p, w, i === 0 ? { drop: o.drop } : { indent: 16 })),
];
const notes = (w, items, o = {}) =>
  items.flatMap((text, i) => [...(i ? gap(4) : []), ...(o.small ? small(text, w) : para(text, w))]);

const SECTIONS = [
  {
    flow: (w) => [
      ...story(w, "THE BUREAU CONSULTED WITHOUT LEAVING THE DESK", "FROM OUR CORRESPONDENT AT WAKANDI KENYA", [
        "THE credit check that comes before a loan may now be had inside the loan application itself. **CRB Lookup**, shipped at Wakandi this October, furnishes SACCOs, microfinance institutions and chamas with credit-bureau checks.",
        "Each result is made to expire in due season; every enquiry is entered in a full audit log; and a keyed API stands open to those who hold a key.",
      ], { drop: true }),
      ...gap(16),
      ...story(w, "LOST PAYMENTS RECOVERED", "BY M-PESA TELEGRAPH", [
        "JAMII CONNECT.—Subscribers buying SMS bundles are now served by **M-Pesa top-ups**, an STK Push being raised for each bundle at the checkout.",
        "Where a payment was made but its callback never arrived, the sum is no longer given up for lost: a recovery procedure finds it and sets the account right. The service is reported live.",
      ], { deck: "Callbacks That Never Came Now Accounted For" }),
      ...gap(16),
      ...story(w, "A LEAGUE FOR FRIENDS OF THE VIRTUAL PITCH", "SPORTING INTELLIGENCE", [
        "**SOKA**, a league application for friends who play EA SPORTS FC, completed its first sprint in November.",
        "It promises fair fixtures, results which both players must confirm before they stand, and live tables. Its public pages are kept in the repository *soka-web*.",
      ]),
      ...gap(16),
      ...head("LATER INTELLIGENCE", w),
      ...rule(w, { keep: true }),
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
      ...photo(w, "assets/photos/city-view.jpg", "*A view over the city.—From a photograph.*"),
      ...gap(16),
      ...story(w, "ON THE MOVEMENT OF MONEY", null, [
        "THE EDITOR of this paper, **Sylvester Mutinda Mwanzia**, is a full-stack engineer at Wakandi Kenya, in Nairobi. The business of this desk is software for the way money moves in this country: for SACCOs, chamas and churches; for M-Pesa and SMS; and for the credit checks that come before a loan.",
        "The work runs across the whole stack, from the database schema and its row-level security to the screens people use on a telephone, and nothing is shipped without tests.",
        "The instruments in chief are Next.js, Supabase, Laravel, Kotlin, PostgreSQL and the M-Pesa Daraja API. Distributed systems and AI agents are the present course of study.",
      ], { drop: true }),
      ...gap(16),
      ...head("STANDING ORDERS OF THIS HOUSE", w),
      ...rule(w, { keep: true }),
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
      ...rule(w, { part: 0.5, before: 12, after: 12 }),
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
        ...para(`**FORECAST.**—Contributions brisk on ${DAYS[byCount[0][0]]}s, falling calm on ${DAYS[byCount.at(-1)[0]]}s.`, w, { after: 4 }),
        ...DATA.weekdays.flatMap(([d, count]) => leader(DAYS[d], fmt(count), w)),
        ...gap(12),
        ...para("**AT THE CARD TABLE.**", w, { mode: "center", keep: true }),
        ...hand(w, DATA.contributions),
      ],
      (w) => [
        ...head("THE LANGUAGE EXCHANGE", w),
        ...para("Share of the Editor’s commits by language, with the movement over the last sixty days.", w, { after: 4 }),
        ...cells(["Stock", "Year", "60 days", "Tone"], [0.34, 0.2, 0.22, 0.24], w, { face: "i", keep: true }),
        ...market.flatMap((l) => cells([l.name, pct(l.year), l.now === undefined ? "—" : pct(l.now), l.word], [0.34, 0.2, 0.22, 0.24], w)),
        ...gap(4),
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
        ...gap(8),
        ...(MEDALS.length ? para("**HONOURS CONFERRED** by GitHub.", w, { mode: "center", keep: true, after: 8 }) : []),
        ...medals(w),
        ...(unpictured.length ? para(`Also: ${unpictured.join(", ")}.`, w, { mode: "center" }) : []),
      ],
    ],
    wide: (w) => [
      ...gap(24),
      ...head("A BIRD’S-EYE VIEW OF THE YEAR’S CONTRIBUTIONS", w),
      ...city(w),
    ],
  },
  {
    title: "THE CHESS COLUMN",
    top: (w) => [...chess(w), ...gap(16)],
    columns: [
      (w) => [
        ...head("CHECKMATE", w),
        ...para("**THE GAME AT THE OPERA.**—Played at Paris in 1858 by Mr. Morphy, with White, against the Duke of Brunswick and Count Isouard in consultation. White brought out every piece while half of Black’s stood at home. At the sixteenth move the Queen was given up on the Knight’s square; at the seventeenth the Rook mated on the eighth rank, the Bishop guarding it.", w, { drop: true }),
      ],
      (w) => [
        ...head("THE MOVES", w),
        ...cells(["", "White", "Black"], [0.2, 0.4, 0.4], w, { face: "i", keep: true }),
        ...OPERA_MOVES.slice(0, 9).flatMap(([white, black], i) => cells([`${i + 1}.`, white, black], [0.2, 0.4, 0.4], w)),
      ],
      (w) => [
        ...cells(["", "White", "Black"], [0.2, 0.4, 0.4], w, { face: "i", keep: true }),
        ...OPERA_MOVES.slice(9).flatMap(([white, black], i) => cells([`${i + 10}.`, white, black ?? ""], [0.2, 0.4, 0.4], w)),
        ...gap(8),
        ...para("**A CHALLENGE.**—The Editor claims mastery of this game, and will meet any reader over the board.", w),
      ],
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
    top: (w) => [...banner(w, "assets/photos/hands.jpg", 320 / 1080, "“I am here to help.”", "—THE EDITOR"), ...gap(16)],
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
        ...para("Letters to the Editor, and all proposals of work in full-stack engineering, fintech and payments, or applied AI, should be addressed as follows:", w, { after: 4 }),
        ...para("**By electric mail:** smutinda301@gmail.com", w, { mode: "start" }),
        ...para("**By GitHub:** github.com/MWANZIAMUTINDA", w, { mode: "start" }),
        ...para("**Dateline:** Nairobi, Kenya.", w, { mode: "start" }),
      ],
      (w) =>
        box(w, (iw) => [
          byline("NOTICE", iw),
          head("LET US BUILD SOMETHING", iw),
          rule(iw, { part: 0.3, keep: true }),
          para("Engineer, full-stack, open to engagements in fintech and payments, and in applied AI.", iw, { mode: "center", after: 8 }),
          para("*Apply to the Editor.*", iw, { mode: "center" }),
        ]),
    ],
    wide: (w) => [...gap(24), ...head("WHERE THIS PAPER IS PRINTED", w), ...worldMap(w)],
  },
];

// ---------------------------------------------------------------- age

const BLEED = 12; // clear space round the sheet, for its shadow

// The wear of a century on a W by H sheet with margin M. The sheet was
// folded down the middle and then across, and everything follows from that:
// it has split a little along the folds, chipped where they meet the edges,
// browned from the edges inward and rubbed pale along the creases.
// Returns the pieces of the page that carry it.
function age(W, H, M) {
  let seed = W * 7919;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (a, b) => a + rnd() * (b - a);

  const across = Math.max(1, Math.round(H / 950) - 1);
  const foldsY = Array.from({ length: across }, (_, i) => (H * (i + 1)) / (across + 1) + between(-30, 30));

  // The outline. Each edge wanders a few pixels and loses pieces: chips at
  // the fold ends, splits along the centre fold, the odd long shallow loss,
  // and random chips between. Nothing reaches the print.
  const deep = M - 8;
  const corners = [between(4, 10), between(4, 10), between(M * 0.5, M - 6), between(4, 12)];
  const chip = (at, len, depth) => ({ at: at - len / 2, len, depth, peak: between(0.3, 0.7), power: between(0.6, 1.5) });
  const sides = [
    { from: [0, 0], dir: [1, 0], inward: [0, 1], len: W, forced: [chip(W / 2, between(5, 8), deep)] },
    { from: [W, 0], dir: [0, 1], inward: [-1, 0], len: H, forced: foldsY.map((y) => chip(y, between(14, 30), deep * between(0.5, 1))) },
    { from: [W, H], dir: [-1, 0], inward: [0, -1], len: W, forced: [chip(W / 2, between(6, 10), deep)] },
    { from: [0, H], dir: [0, -1], inward: [1, 0], len: H, forced: foldsY.map((y) => chip(H - y, between(14, 30), deep * between(0.5, 1))) },
  ];
  const pts = [];
  sides.forEach((side, k) => {
    const chips = [...side.forced];
    for (let d = 60; d < side.len - 60; d += between(140, 420)) {
      chips.push(rnd() < 0.3 ? chip(d, between(70, 160), deep * between(0.2, 0.4)) : chip(d, between(8, 36), deep * between(0.3, 0.9)));
    }
    let drift = 1;
    for (let d = corners[k]; d < side.len - corners[(k + 1) % 4]; d += between(2, 6)) {
      drift = Math.max(0, Math.min(3.5, drift + between(-0.9, 0.9)));
      let depth = 0.5 + drift + rnd() * 1.4;
      for (const c of chips) {
        const t = (d - c.at) / c.len;
        if (t <= 0 || t >= 1) continue;
        const rise = t < c.peak ? t / c.peak : (1 - t) / (1 - c.peak);
        depth = Math.max(depth, c.depth * rise ** c.power * between(0.82, 1));
      }
      pts.push([side.from[0] + side.dir[0] * d + side.inward[0] * depth, side.from[1] + side.dir[1] * d + side.inward[1] * depth]);
    }
  });
  const outline = "M" + pts.map(([x, y]) => n(x) + " " + n(y)).join("L") + "Z";

  // Foxing: rust spots, thickest toward the edges, and a few blotches.
  let spots = "";
  for (let i = 0, count = Math.round((W * H) / 11000); i < count; i++) {
    const x = rnd() < 0.55 ? (rnd() < 0.5 ? between(0, M * 2) : W - between(0, M * 2)) : between(0, W);
    const r = rnd() < 0.85 ? between(0.5, 1.8) : between(1.8, 3.6);
    spots += '<circle cx="' + n(x) + '" cy="' + n(between(0, H)) + '" r="' + n(r) + '" fill-opacity="' + n(between(0.1, 0.34)) + '"/>';
  }
  let blotches = "";
  for (let i = 0, count = Math.round(H / 380); i < count; i++) {
    blotches += '<ellipse cx="' + n(between(0, W)) + '" cy="' + n(between(0, H)) + '" rx="' + n(between(18, 70)) + '" ry="' + n(between(14, 48)) + '" fill-opacity="' + n(between(0.04, 0.1)) + '"/>';
  }
  // Water stains: a pale pool with a darker tide line, in from one edge.
  let rings = "";
  for (let i = 0, count = Math.max(2, Math.round(H / 1500)); i < count; i++) {
    const rx = between(W * 0.1, W * 0.2);
    const cx = i % 2 ? W - between(-rx * 0.3, rx * 0.6) : between(-rx * 0.3, rx * 0.6);
    const cy = (H * (i + between(0.3, 0.7))) / count;
    rings += '<ellipse cx="' + n(cx) + '" cy="' + n(cy) + '" rx="' + n(rx) + '" ry="' + n(rx * between(0.6, 1.1)) + '" transform="rotate(' + n(between(-30, 30)) + " " + n(cx) + " " + n(cy) + ')" fill="#7A5522" fill-opacity="0.06" stroke="#5E3F17" stroke-opacity="0.26" stroke-width="1.6"/>';
  }

  // Each panel between folds bows a little, so it catches the light at one
  // side and falls into shade at the other.
  let panels = "";
  const edges = [0, ...foldsY, H];
  for (let i = 0; i < edges.length - 1; i++) {
    for (const x of [0, W / 2]) {
      panels += '<rect x="' + n(x) + '" y="' + n(edges[i]) + '" width="' + n(W / 2) + '" height="' + n(edges[i + 1] - edges[i]) + '" fill="url(#' + ((i + (x ? 1 : 0)) % 2 ? "bowA" : "bowB") + ')"/>';
    }
  }

  // A crease: a soft shadow, a rubbed pale line and a hairline of dirt. The
  // ink along it is worn, so the pale line goes over the print.
  const crease = (x, y, w, h) => {
    const flat = w > h;
    return (
      '<rect x="' + n(x) + '" y="' + n(y) + '" width="' + n(w) + '" height="' + n(h) + '" fill="url(#' + (flat ? "foldH" : "foldV") + ')"/>' +
      '<rect x="' + n(flat ? x : x + w / 2 - 1) + '" y="' + n(flat ? y + h / 2 - 1 : y) + '" width="' + n(flat ? w : 2) + '" height="' + n(flat ? 2 : h) + '" fill="#FFF6E0" fill-opacity="0.34" filter="url(#speck)"/>' +
      '<rect x="' + n(flat ? x : x + w / 2 + 1) + '" y="' + n(flat ? y + h / 2 + 1 : y) + '" width="' + n(flat ? w : 0.5) + '" height="' + n(flat ? 0.5 : h) + '" fill="#3A2810" fill-opacity="0.28"/>'
    );
  };
  let folds = crease(W / 2 - 12, 0, 24, H);
  for (const y of foldsY) {
    folds += crease(0, y - 12, W, 24);
    folds += '<ellipse cx="' + W / 2 + '" cy="' + n(y) + '" rx="14" ry="11" fill="#FFF6E0" fill-opacity="0.5" filter="url(#soft)"/>';
  }

  const whole = 'width="' + W + '" height="' + H + '"';
  return {
    defs:
      '<mask id="torn" maskUnits="userSpaceOnUse" x="0" y="0" ' + whole + '><path d="' + outline + '" fill="#fff" filter="url(#fray)"/></mask>\n' +
      '<filter id="fray" x="-2%" y="-2%" width="104%" height="104%"><feTurbulence type="fractalNoise" baseFrequency="0.35" numOctaves="2" seed="9" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="5" xChannelSelector="R" yChannelSelector="G"/></filter>\n' +
      '<filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3"/></filter>\n' +
      '<filter id="softer" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="10"/></filter>\n' +
      '<filter id="softest" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="26"/></filter>\n' +
      '<filter id="speck" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="0.5"/></filter>\n' +
      '<filter id="lift" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="5"/></filter>\n' +
      // Long fibres in the sheet, running down the page.
      '<filter id="fibre" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.55 0.012" numOctaves="2" seed="21"/><feColorMatrix type="matrix" values="0 0 0 0 0.36  0 0 0 0 0.26  0 0 0 0 0.12  0 0 0 0.55 -0.22"/></filter>\n' +
      // Patches where the ink has rubbed away, and pinholes in it.
      '<filter id="rub" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.028" numOctaves="3" seed="15"/><feColorMatrix type="matrix" values="0 0 0 0 0.925  0 0 0 0 0.875  0 0 0 0 0.753  0 0 0 1.1 -0.57"/></filter>\n' +
      '<filter id="pits" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="1" seed="5"/><feColorMatrix type="matrix" values="0 0 0 0 0.925  0 0 0 0 0.875  0 0 0 0 0.753  0 0 0 8 -6.1"/></filter>\n' +
      '<linearGradient id="foldH" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#3A2810" stop-opacity="0"/><stop offset="0.5" stop-color="#3A2810" stop-opacity="0.2"/><stop offset="0.54" stop-color="#3A2810" stop-opacity="0.03"/><stop offset="1" stop-color="#3A2810" stop-opacity="0"/></linearGradient>\n' +
      '<linearGradient id="foldV" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#3A2810" stop-opacity="0"/><stop offset="0.5" stop-color="#3A2810" stop-opacity="0.2"/><stop offset="0.54" stop-color="#3A2810" stop-opacity="0.03"/><stop offset="1" stop-color="#3A2810" stop-opacity="0"/></linearGradient>\n' +
      '<linearGradient id="bowA" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#FFF8E8" stop-opacity="0.1"/><stop offset="0.5" stop-color="#FFF8E8" stop-opacity="0"/><stop offset="1" stop-color="#2A1A06" stop-opacity="0.09"/></linearGradient>\n' +
      '<linearGradient id="bowB" x1="1" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#FFF8E8" stop-opacity="0.08"/><stop offset="0.5" stop-color="#FFF8E8" stop-opacity="0"/><stop offset="1" stop-color="#2A1A06" stop-opacity="0.07"/></linearGradient>',
    shadow: '<path d="' + outline + '" transform="translate(1.5 3.5)" fill="#000" fill-opacity="0.38" filter="url(#lift)"/>',
    under:
      "<rect " + whole + ' filter="url(#fibre)"/>\n' +
      // Browning from the edges inward: broad and faint, then closer and deeper.
      '<path d="' + outline + '" fill="none" stroke="#6B4A1C" stroke-opacity="0.3" stroke-width="' + M * 4 + '" filter="url(#softest)"/>\n' +
      '<path d="' + outline + '" fill="none" stroke="#5A3A12" stroke-opacity="0.34" stroke-width="' + M + '" filter="url(#softer)"/>\n' +
      panels + "\n" +
      '<g fill="#7A4A18" filter="url(#softer)">' + blotches + "</g>\n" +
      '<g filter="url(#soft)">' + rings + "</g>\n" +
      '<g fill="#6E3F12" filter="url(#speck)">' + spots + "</g>",
    over:
      "<rect " + whole + ' filter="url(#rub)"/>\n' +
      "<rect " + whole + ' filter="url(#pits)"/>\n' +
      folds + "\n" +
      // The torn edge itself: a thin dark line of dirt, then pale raw fibre.
      '<path d="' + outline + '" fill="none" stroke="#4A3012" stroke-opacity="0.4" stroke-width="7" filter="url(#soft)"/>\n' +
      '<path d="' + outline + '" fill="none" stroke="#FBF2DC" stroke-opacity="0.75" stroke-width="2.6" filter="url(#speck)"/>',
  };
}

// ---------------------------------------------------------------- layout

// Fill the columns to the smallest common height that holds everything.
function balance(items, count) {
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
  for (let limit = grid(total(items) / count); ; limit += 4) {
    const cols = fit(limit);
    if (cols) return cols;
  }
}

function build({ W, M, cols, type }) {
  const CW = W - 2 * M;
  const G = 24;
  const colW = (CW - (cols - 1) * G) / cols;
  T = { ...type, col: colW };
  const wide = cols > 1;
  const out = [];
  let y = 32;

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
      return total(items);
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
  out.push(label(`VOL. ${volume}.`, M, y + 12, { size: 12, face: "b", spacing: 1.5 }));
  out.push(label(`No. ${issue}.`, W - M, y + 12, { size: 12, face: "b", anchor: "end", spacing: 1.5 }));
  if (wide)
    out.push(label(`ESTABLISHED ${date(DATA.firstActive, { day: "numeric", month: "long", year: "numeric" }).toUpperCase()}`, W / 2, y + 12, { size: 12, anchor: "middle", spacing: 3 }));
  y += 20;
  out.push(bar(M, y, CW, 1));
  y += 16;

  const earW = wide ? 144 : 0;
  const earH = 104;
  if (wide) {
    for (const x of [M, W - M - earW]) {
      out.push(`<rect x="${x}" y="${y}" width="${earW}" height="${earH}" fill="none" stroke="${INK}" stroke-width="1.5"/><rect x="${x + 4}" y="${y + 4}" width="${earW - 8}" height="${earH - 8}" fill="none" stroke="${INK}" stroke-width="0.6"/>`);
    }
    const lx = M + earW / 2;
    out.push(label("NAIROBI,", lx, y + 32, { size: 14, face: "b", anchor: "middle", spacing: 2 }));
    out.push(label("KENYA", lx, y + 52, { size: 14, face: "b", anchor: "middle", spacing: 2 }));
    out.push(bar(lx - 32, y + 63.5, 64, 1));
    out.push(label("Full-stack engineer", lx, y + 84, { size: 14, face: "i", anchor: "middle" }));
    const rx = W - M - earW / 2;
    out.push(label("PRICE:", rx, y + 28, { size: 12, face: "b", anchor: "middle", spacing: 4 }));
    out.push(label("1", rx, y + 68, { size: 44, face: "b", anchor: "middle" }));
    out.push(label("PULL REQUEST", rx, y + 88, { size: 12, face: "b", anchor: "middle", spacing: 1 }));
  }
  const room = CW - 2 * earW - (wide ? 32 : 0);
  const nameSize = Math.min(92, (100 * room) / width("The Daily Commit", "k", 100));
  const nameBase = wide ? y + 72 : y + grid(nameSize * 0.78);
  out.push(`<g filter="url(#ink)">${label("The Daily Commit", W / 2, nameBase, { size: n(nameSize), face: "k", anchor: "middle" })}</g>`);
  out.push(label("BEING THE CHRONICLE OF MWANZIAMUTINDA", W / 2, nameBase + 24, { size: 12, anchor: "middle", spacing: wide ? 4 : 1 }));
  y = wide ? y + earH + 16 : nameBase + 40;

  out.push(bar(W / 2 - 168, y - 0.5, 148, 1), bar(W / 2 + 20, y - 0.5, 148, 1));
  out.push(`<path d="M${W / 2} ${y - 8} l8 8 l-8 8 l-8 -8 z" fill="${INK}"/>`);
  y += 28;
  out.push(label("“All the Code That’s Fit to Ship.”", W / 2, y, { size: 16, face: "i", anchor: "middle" }));
  y += 20;

  out.push(doubleRule(M, y, CW));
  y += 8;
  if (wide) {
    out.push(label(`VOL. ${volume}.—No. ${issue}.`, M, y + 16, { size: 12, face: "b", spacing: 1.2 }));
    out.push(label(`NAIROBI, ${dateline}.`, W / 2, y + 16, { size: 12, face: "b", anchor: "middle", spacing: 1.6 }));
    out.push(label("PRICE: 1 PULL REQUEST.", W - M, y + 16, { size: 12, face: "b", anchor: "end", spacing: 1.2 }));
    y += 24;
  } else {
    out.push(label(`NAIROBI, ${dateline}.`, W / 2, y + 16, { size: 12, face: "b", anchor: "middle", spacing: 0.8 }));
    out.push(label("PRICE: 1 PULL REQUEST.", W / 2, y + 32, { size: 12, face: "b", anchor: "middle", spacing: 1.2 }));
    y += 40;
  }
  out.push(doubleRule(M, y, CW, false));
  y += 32;

  // Banner headline: one line across the page when wide, wrapped when narrow.
  const bannerSize = wide ? Math.floor(Math.min(44, (44 * CW) / width(BANNER, "b", 44, 0.5))) : 26;
  out.push("<g filter=\"url(#ink)\">");
  y += stack(para(BANNER, CW, { size: bannerSize, lead: grid(bannerSize * 1.12), mode: "center", face: "b", spacing: 0.5, after: 8 }), M, y);
  out.push("</g>");
  for (const d of DECKS) y += stack(para(d, CW, { size: T.head, lead: 24, mode: "center" }), M, y);
  y += 8;
  out.push(bar(M, y - 0.5, CW, 1));
  y += 16;

  // Departments
  for (const s of SECTIONS) {
    if (s.title) {
      y += 32;
      out.push(doubleRule(M, y, CW));
      y += 16;
      y += stack(para(s.title, CW, { size: T.head, lead: 24, mode: "center", face: "b", spacing: wide ? 3 : 1 }), M, y);
      y += 8;
      out.push(bar(M, y - 0.5, CW, 1));
      y += 16;
    }
    if (s.note) y += stack(small(s.note, CW, { mode: "center", after: 12 }), M, y);
    if (s.top) y += stack(s.top(CW).flat(), M, y);
    if (s.flow) columns(balance(s.flow(colW).flat(), cols));
    else if (s.columns && wide) columns(s.columns.map((make) => make(colW).flat()));
    else if (s.columns) columns([s.columns.flatMap((make, i) => [...(i ? rule(colW, { part: 0.4, before: 16, after: 16 }) : []), ...make(colW).flat()])]);
    if (s.wide) y += stack(s.wide(CW).flat(), M, y);
  }

  // Colophon
  y += 32;
  out.push(doubleRule(M, y, CW, false));
  y += 24;
  y += stack(
    para(`PRINTED AND PUBLISHED AT NAIROBI BY MWANZIAMUTINDA. VOLUME ${volume} MARKS THE FIRST YEAR OF THIS ACCOUNT; No. ${issue} COUNTS ITS ACTIVE DAYS. ALL FIGURES AS AT ${longDate.toUpperCase()}.`, CW, { size: T.tiny, lead: 16, mode: "center", spacing: 1 }),
    M,
    y,
  );
  const H = grid(y + 32);
  const wear = age(W, H, M);

  const title = `The Daily Commit, No. ${issue}: the GitHub profile of MWANZIAMUTINDA as a newspaper front page`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W + 2 * BLEED} ${H + 2 * BLEED}" width="${W + 2 * BLEED}" height="${H + 2 * BLEED}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<defs>
<style>/*FONTS*/text{font-family:Paper,Georgia,'Times New Roman',serif;fill:${INK}}.b{font-weight:700}.i{font-style:italic}.k{font-family:PaperBlack,'Old English Text MT',Georgia,serif}.s{fill:${SPOT}}</style>
<filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="11"/><feColorMatrix type="matrix" values="0 0 0 0 0.26  0 0 0 0 0.20  0 0 0 0 0.12  0 0 0 0.8 -0.30"/></filter>
<filter id="stain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.005 0.008" numOctaves="3" seed="4"/><feColorMatrix type="matrix" values="0 0 0 0 0.55  0 0 0 0 0.41  0 0 0 0 0.20  0 0 0 0.8 -0.3"/></filter>
<filter id="ink" x="-2%" y="-10%" width="104%" height="120%"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="1" seed="3" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="1.3" xChannelSelector="R" yChannelSelector="G"/></filter>
<filter id="night" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="0.25 0.5 0.1 0 0  0.25 0.5 0.1 0 0  0.25 0.5 0.1 0 0  0 0 0 1 0"/><feComponentTransfer><feFuncR type="linear" slope="0.82" intercept="0.11"/><feFuncG type="linear" slope="0.77" intercept="0.105"/><feFuncB type="linear" slope="0.66" intercept="0.095"/></feComponentTransfer></filter>
<filter id="plate" color-interpolation-filters="sRGB"><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="1.2" intercept="-0.06"/><feFuncG type="linear" slope="1.17" intercept="-0.08"/><feFuncB type="linear" slope="1.08" intercept="-0.12"/></feComponentTransfer></filter>
<filter id="medal" color-interpolation-filters="sRGB"><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="0.8" intercept="0.22"/><feFuncG type="linear" slope="0.8" intercept="0.2"/><feFuncB type="linear" slope="0.8" intercept="0.15"/></feComponentTransfer></filter>
${wear.defs}
<pattern id="hatch" width="2.6" height="2.6" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)"><rect width="0.7" height="2.6" fill="${INK}"/></pattern>
</defs>
<g transform="translate(${BLEED} ${BLEED})">
${wear.shadow}
<g mask="url(#torn)">
<rect width="${W}" height="${H}" fill="${PAPER}"/>
<rect width="${W}" height="${H}" filter="url(#stain)"/>
<rect width="${W}" height="${H}" filter="url(#grain)"/>
${wear.under}
${out.join("\n")}
${wear.over}
</g>
</g>
</svg>
`;
}

// Four text sizes an edition: meta, small, body and heads. The banner, the
// masthead and the price numeral are display type and sized to their space.
const EDITIONS = [
  { name: "front-page", W: 900, M: 36, cols: 3, type: { tiny: 12, small: 12, smallLead: 16, body: 14, lead: 20, head: 16, headLead: 20 } },
  { name: "front-page-mobile", W: 400, M: 24, cols: 1, type: { tiny: 12, small: 13, smallLead: 16, body: 15, lead: 20, head: 18, headLead: 24 } },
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
