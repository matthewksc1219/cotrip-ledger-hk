// Itinerary poster generator: renders the planned itinerary as shareable
// PNG pages entirely on-device (canvas). Original layout inspired by travel
// guide posters: big title header, one card per day, warm footer note.
// Privacy: booking references and payment details are never read here;
// estimated costs and participant names only appear when opted in.
import { fmt, estCents, type Activity, type ItineraryItem, type Lang } from "./lib";

export type PosterTemplate = "warm" | "sky" | "contrast";
export type PosterSize = "portrait" | "square" | "a4";

export interface PosterLabels {
  day: (n: number) => string;
  continued: string;
  planB: string;
  place: string;
  transport: string;
  estCost: string;
  people: string;
  noItems: string;
  brand: string;
  category: (c: string) => string;
}

export interface PosterOptions {
  title: string;
  subtitle: string;
  footerNote: string;
  template: PosterTemplate;
  size: PosterSize;
  showTime: boolean;
  showTransport: boolean;
  showCost: boolean;
  showPeople: boolean;
  showPlanB: boolean;
  lang: Lang;
  labels: PosterLabels;
  onProgress?: (page: number, total: number) => void;
}

export const POSTER_SIZES: Record<PosterSize, { w: number; h: number }> = {
  portrait: { w: 1080, h: 1350 },
  square: { w: 1080, h: 1080 },
  a4: { w: 1240, h: 1754 },
};

const FONT = "'Noto Sans TC','PingFang HK','PingFang TC','Microsoft JhengHei',sans-serif";
const WEEKDAYS: Record<Lang, string[]> = {
  "zh-Hant": ["日", "一", "二", "三", "四", "五", "六"],
  "zh-Hans": ["日", "一", "二", "三", "四", "五", "六"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
};

/** Weekday from the real calendar date (local, no timezone shifting). */
export function weekdayLabel(date: string, lang: Lang): string {
  const [y = 1970, m = 1, d = 1] = date.split("-").map(Number);
  const day = new Date(y, m - 1, d).getDay();
  return WEEKDAYS[lang][day] ?? "";
}
export function shortDate(date: string, lang: Lang): string {
  const [, m = "", d = ""] = date.split("-");
  const md = `${Number(m)}/${Number(d)}`;
  return lang === "en" ? `${md} (${weekdayLabel(date, lang)})` : `${md}（${weekdayLabel(date, lang)}）`;
}

interface Palette {
  bgTop: string; bgBottom: string;
  headerTop: string; headerBottom: string; headerText: string; headerSub: string;
  card: string; cardBorder: string; text: string; dim: string;
  dayColors: string[]; footerText: string; divider: string;
  contrast: boolean; fontScale: number;
}
function palette(template: PosterTemplate, accent: string): Palette {
  if (template === "sky") return {
    bgTop: "#e8f4fd", bgBottom: "#cfe9fb", headerTop: "#1d7fc4", headerBottom: "#38a3e0",
    headerText: "#ffffff", headerSub: "#e3f2fd", card: "#ffffff", cardBorder: "#b9dcf5",
    text: "#12303f", dim: "#4a6b7c", dayColors: [accent, "#1d7fc4", "#0e9f8a", "#7c5cd6"],
    footerText: "#2c5a75", divider: "#dceef9", contrast: false, fontScale: 1,
  };
  if (template === "contrast") return {
    bgTop: "#ffffff", bgBottom: "#ffffff", headerTop: "#ffd400", headerBottom: "#ffd400",
    headerText: "#000000", headerSub: "#1a1a1a", card: "#ffffff", cardBorder: "#000000",
    text: "#000000", dim: "#262626", dayColors: ["#000000", "#000000", "#000000", "#000000"],
    footerText: "#000000", divider: "#8a8a8a", contrast: true, fontScale: 1.14,
  };
  return {
    bgTop: "#fff6e0", bgBottom: "#ffe7bd", headerTop: "#0b4a52", headerBottom: "#0e5a63",
    headerText: "#fff8ec", headerSub: "#f6ddae", card: "#fffdf7", cardBorder: "#f0d9ae",
    text: "#2b2118", dim: "#75604a", dayColors: [accent, "#d94f70", "#e08a00", "#7c5cd6"],
    footerText: "#6f5b45", divider: "#f3e3c2", contrast: false, fontScale: 1,
  };
}
const validHex = (c: string | undefined) => (c && /^#[0-9a-f]{6}$/i.test(c) ? c : "");
function textOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 165 ? "#2b2118" : "#ffffff";
}

/** Wrap text to a pixel width; CJK breaks per character, latin words stay whole. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    const tokens = para.match(/[A-Za-z0-9][A-Za-z0-9.,:;@/_%+-]*|\s+|./gsu) ?? [];
    let line = "";
    for (const tok of tokens) {
      // Closing punctuation never starts a line.
      if (line.trim() && /^[，。、；：！？）」』】%·]$/.test(tok)) { line += tok; continue; }
      if (line && ctx.measureText(line + tok).width > maxW) {
        out.push(line.trimEnd());
        line = tok.trimStart();
        // A single token wider than the column: break it by character.
        while (line && ctx.measureText(line).width > maxW) {
          let cut = 1;
          while (cut < line.length && ctx.measureText(line.slice(0, cut + 1)).width <= maxW) cut++;
          out.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      } else {
        line += tok;
      }
    }
    if (line.trim() || para === "") out.push(line.trimEnd());
  }
  return out.length ? out : [""];
}

interface PLine {
  text: string; size: number; bold: boolean; color: string; indent: number; gapBefore: number;
}
interface PItem { lines: PLine[]; height: number; badge: string; badgeColor: string; done: boolean }
interface PDay {
  date: string; index: number; color: string; theme: string; items: PItem[];
}

const lineH = (size: number) => Math.round(size * 1.35);

function buildItem(
  ctx: CanvasRenderingContext2D, activity: Activity, it: ItineraryItem, n: number,
  opts: PosterOptions, pal: Palette, innerW: number, fs: number, badgeColor: string,
): PItem {
  const lines: PLine[] = [];
  const indent = Math.round(50 * fs);
  const textW = innerW - indent;
  const add = (text: string, size: number, bold: boolean, color: string, gapBefore = 0) => {
    ctx.font = `${bold ? "bold " : ""}${size}px ${FONT}`;
    wrap(ctx, text, textW).forEach((t, i) =>
      lines.push({ text: t, size, bold, color, indent, gapBefore: i === 0 ? gapBefore : 0 }));
  };
  const titleSize = Math.round(33 * fs * pal.fontScale);
  const detailSize = Math.round(27 * fs * pal.fontScale);
  const metaSize = Math.round(25 * fs * pal.fontScale);
  if (opts.showTime && (it.startTime || it.endTime)) {
    const time = [it.startTime, it.endTime].filter(Boolean).join("–");
    add(`${time} · ${opts.labels.category(it.category)}`, metaSize, true, pal.contrast ? pal.text : badgeColor);
  }
  add(it.title, titleSize, true, pal.text, opts.showTime ? Math.round(2 * fs) : 0);
  const place = it.place.trim();
  if (place && place !== it.title.trim()) add(`${opts.labels.place}：${place}`, detailSize, false, pal.dim, Math.round(2 * fs));
  if (opts.showTransport && it.transport.trim())
    add(`${opts.labels.transport}：${it.transport.trim()}${it.duration.trim() ? ` · ${it.duration.trim()}` : ""}`, detailSize, false, pal.dim);
  else if (opts.showTransport && it.duration.trim())
    add(it.duration.trim(), detailSize, false, pal.dim);
  if (it.note.trim()) add(it.note.trim(), detailSize, false, pal.dim);
  if (opts.showCost && estCents(it) > 0)
    add(`${opts.labels.estCost}：${fmt(estCents(it), activity.currency)}`, detailSize, true, pal.text);
  if (opts.showPeople && it.participantIds.length > 0) {
    const names = it.participantIds
      .map((id) => activity.participants.find((p) => p.id === id)?.name ?? "")
      .filter(Boolean);
    if (names.length) add(`${opts.labels.people}：${names.join("、")}`, detailSize, false, pal.dim);
  }
  if (opts.showPlanB && it.planBTitle.trim()) {
    const planB = [it.planBTitle.trim(), it.planBPlace.trim(), it.planBNote.trim()].filter(Boolean).join(" · ");
    add(`${opts.labels.planB}：${planB}`, detailSize, false, pal.contrast ? pal.text : badgeColor, Math.round(2 * fs));
  }
  const height = lines.reduce((s, l) => s + lineH(l.size) + l.gapBefore, 0);
  return { lines, height, badge: it.status === "done" ? "✓" : String(n), badgeColor, done: it.status === "done" };
}

function buildDays(
  ctx: CanvasRenderingContext2D, activity: Activity, items: ItineraryItem[], dates: string[],
  opts: PosterOptions, pal: Palette, innerW: number, fs: number, indexOffset = 0,
): PDay[] {
  return dates.map((date, i) => {
    const index = indexOffset + i;
    const color = pal.dayColors[index % pal.dayColors.length] ?? "#0e5a63";
    const dayItems = items
      .filter((i) => i.date === date && i.status !== "cancelled" && i.status !== "skipped")
      .sort((a, b) => a.sort - b.sort || a.startTime.localeCompare(b.startTime));
    const cats = [...new Set(dayItems.map((i) => opts.labels.category(i.category)))];
    return {
      date, index, color,
      theme: cats.join(" · "),
      items: dayItems.map((it, k) => buildItem(ctx, activity, it, k + 1, opts, pal, innerW, fs, color)),
    };
  });
}

/** A drawable chunk of one day card on one page. */
interface Segment { day: PDay; items: PItem[]; continued: boolean; height: number }

function segmentHeight(items: PItem[], headerH: number, pad: number, gap: number, emptyH: number): number {
  const body = items.length
    ? items.reduce((s, i) => s + i.height, 0) + gap * (items.length - 1)
    : emptyH;
  return pad * 2 + headerH + body;
}

/** Split one day into segments that each fit `maxH` (item lines may split). */
function splitDay(day: PDay, maxH: number, headerH: number, pad: number, gap: number, emptyH: number): Segment[] {
  const segs: Segment[] = [];
  let current: PItem[] = [];
  let continued = false;
  const flush = () => {
    segs.push({ day, items: current, continued, height: segmentHeight(current, headerH, pad, gap, emptyH) });
    current = [];
    continued = true;
  };
  const fits = (extra: PItem) =>
    segmentHeight([...current, extra], headerH, pad, gap, emptyH) <= maxH;
  for (const item of day.items) {
    if (fits(item)) { current.push(item); continue; }
    if (current.length) flush();
    if (fits(item)) { current.push(item); continue; }
    // One item taller than a whole card: split its lines across segments.
    let rest = item;
    for (;;) {
      const avail = maxH - segmentHeight([], headerH, pad, gap, 0);
      const taken: PLine[] = [];
      let used = 0;
      for (const l of rest.lines) {
        const lh = lineH(l.size) + l.gapBefore;
        if (taken.length && used + lh > avail) break;
        taken.push(l); used += lh;
      }
      const head: PItem = { ...rest, lines: taken, height: used };
      current.push(head);
      const remaining = rest.lines.slice(taken.length);
      if (!remaining.length) break;
      flush();
      rest = {
        ...item, badge: "…", lines: remaining,
        height: remaining.reduce((s, l) => s + lineH(l.size) + l.gapBefore, 0),
      };
    }
  }
  if (current.length || segs.length === 0) flush();
  return segs;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Original decorations: sun, clouds, dashed route with pins, hills. */
function drawHeaderDecor(ctx: CanvasRenderingContext2D, W: number, headerH: number, pal: Palette, s: number) {
  if (pal.contrast) return;
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, W, headerH); ctx.clip();
  // Sun with rays, top right.
  const sunX = W - 105 * s, sunY = 92 * s, sunR = 46 * s;
  ctx.strokeStyle = "rgba(255,214,120,0.85)"; ctx.lineWidth = 7 * s; ctx.lineCap = "round";
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.4;
    ctx.beginPath();
    ctx.moveTo(sunX + Math.cos(a) * (sunR + 12 * s), sunY + Math.sin(a) * (sunR + 12 * s));
    ctx.lineTo(sunX + Math.cos(a) * (sunR + 30 * s), sunY + Math.sin(a) * (sunR + 30 * s));
    ctx.stroke();
  }
  ctx.fillStyle = "#ffd678";
  ctx.beginPath(); ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2); ctx.fill();
  // Clouds.
  ctx.fillStyle = "rgba(255,255,255,0.20)";
  const cloud = (x: number, y: number, r: number) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.arc(x + r * 0.9, y + r * 0.15, r * 0.75, 0, Math.PI * 2);
    ctx.arc(x - r * 0.9, y + r * 0.2, r * 0.65, 0, Math.PI * 2);
    ctx.fill();
  };
  cloud(W * 0.62, 58 * s, 30 * s);
  cloud(W * 0.30, 40 * s, 22 * s);
  // Dashed route sweeping across the lower header, with two pins.
  ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.lineWidth = 5 * s;
  ctx.setLineDash([16 * s, 14 * s]);
  ctx.beginPath();
  ctx.moveTo(-20 * s, headerH - 34 * s);
  ctx.bezierCurveTo(W * 0.3, headerH - 120 * s, W * 0.62, headerH - 6 * s, W + 20 * s, headerH - 92 * s);
  ctx.stroke();
  ctx.setLineDash([]);
  const pin = (x: number, y: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 17 * s, Math.PI * 0.75, Math.PI * 2.25);
    ctx.lineTo(x, y + 34 * s);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath(); ctx.arc(x, y, 7.5 * s, 0, Math.PI * 2); ctx.fill();
  };
  pin(W * 0.16, headerH - 78 * s, "#ff8fa3");
  pin(W * 0.86, headerH - 66 * s, "#ffd678");
  // Hills silhouette along the bottom edge.
  ctx.fillStyle = "rgba(0,0,0,0.14)";
  ctx.beginPath();
  ctx.moveTo(0, headerH);
  ctx.quadraticCurveTo(W * 0.22, headerH - 52 * s, W * 0.45, headerH);
  ctx.quadraticCurveTo(W * 0.68, headerH - 66 * s, W * 0.88, headerH);
  ctx.quadraticCurveTo(W * 0.96, headerH - 30 * s, W, headerH);
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

export async function renderPoster(
  activity: Activity, items: ItineraryItem[], dates: string[], opts: PosterOptions,
): Promise<Blob[]> {
  const { w: W, h: H } = POSTER_SIZES[opts.size];
  const s = W / 1080;
  const accent = validHex(activity.color) || "#0e5a63";
  const pal = palette(opts.template, accent);
  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) throw new Error("canvas unavailable");

  const pad = Math.round(54 * s);
  // ---- Header measurement (title auto-shrinks, never truncates) ----
  const emoji = (activity.emoji ?? "").trim();
  const titleX = pad + Math.round(112 * s);
  const titleW = W - titleX - pad - Math.round(120 * s); // keep clear of the sun
  let titleSize = Math.round(64 * s);
  let titleLines: string[] = [];
  for (const cand of [64, 58, 52, 46, 41, 37, 33]) {
    titleSize = Math.round(cand * s * (pal.contrast ? 1.05 : 1));
    measure.font = `bold ${titleSize}px ${FONT}`;
    titleLines = wrap(measure, opts.title.trim() || activity.name, titleW);
    if (titleLines.length <= 2) break;
  }
  const subSize = Math.round(33 * s * pal.fontScale);
  measure.font = `${subSize}px ${FONT}`;
  const subLines = opts.subtitle.trim() ? wrap(measure, opts.subtitle.trim(), W - titleX - pad) : [];
  const firstDate = dates[0] ?? "";
  const lastDate = dates[dates.length - 1] ?? "";
  const dateText = !dates.length ? ""
    : firstDate === lastDate ? shortDate(firstDate, opts.lang)
    : `${shortDate(firstDate, opts.lang)} – ${shortDate(lastDate, opts.lang)}`;
  const pillSize = Math.round(30 * s * pal.fontScale);
  measure.font = `bold ${pillSize}px ${FONT}`;
  const pillW = Math.min(W - titleX - pad, measure.measureText(dateText).width + Math.round(52 * s));
  const headerTop = Math.round(36 * s);
  const headerH = Math.round(
    headerTop + titleLines.length * lineH(titleSize)
    + (subLines.length ? 8 * s + subLines.length * lineH(subSize) : 0)
    + 14 * s + Math.round(58 * s * pal.fontScale) + 34 * s,
  );
  // ---- Footer measurement ----
  const footSize = Math.round(30 * s * pal.fontScale);
  measure.font = `bold ${footSize}px ${FONT}`;
  const footLines = opts.footerNote.trim() ? wrap(measure, opts.footerNote.trim(), W - pad * 2) : [];
  const footerH = Math.round(14 * s + footLines.length * lineH(footSize) + 10 * s + 34 * s + 26 * s);
  const bodyTop = headerH + Math.round(26 * s);
  const bodyH = H - bodyTop - footerH - Math.round(20 * s);

  // ---- Layout: 1 day big card · 2–3 columns · 4 as 2×2 · 5+ day pairs ----
  const gap = Math.round(22 * s);
  interface Placed { seg: Segment; x: number; y: number; w: number; h: number }
  const pages: Placed[][] = [];
  const cardPad = Math.round(24 * s);
  const dayHeaderH = Math.round((62 + 40) * s * pal.fontScale);
  const itemGap = Math.round(16 * s);
  const emptyH = Math.round(44 * s * pal.fontScale);
  const minSegmentH = cardPad * 2 + dayHeaderH + emptyH;

  /** Lay out one group of days as a grid; continuation segments page over. */
  const layoutGrid = (groupDates: string[], indexOffset: number, cols: number, rows: number): number => {
    const colW = (W - pad * 2 - gap * (cols - 1)) / cols;
    const cellH = (bodyH - gap * (rows - 1)) / rows;
    if (cellH < minSegmentH) return -1;
    const baseFs = cols >= 3 ? 0.82 * s : cols === 2 ? 0.9 * s : 0.94 * s;
    // Auto-fit: largest type that still fits one page fills the poster;
    // if nothing fits, keep base size and paginate with continuations.
    let perDay: Segment[][] | null = null;
    for (const scale of [1.16, 1.1, 1.05, 1, 0.95, 0.9]) {
      const days = buildDays(measure, activity, items, groupDates, opts, pal,
        colW - cardPad * 2, baseFs * scale, indexOffset);
      const split = days.map((d) => splitDay(d, cellH, dayHeaderH, cardPad, itemGap, emptyH));
      if (split.every((segs) => segs.length === 1)) { perDay = split; break; }
      if (scale === 1) perDay = split;
    }
    if (!perDay) return -1;
    const pageCount = Math.max(1, ...perDay.map((x) => x.length));
    for (let p = 0; p < pageCount; p++) {
      const placed: Placed[] = [];
      perDay.forEach((segs, di) => {
        const seg = segs[p];
        if (!seg) return;
        const col = di % cols, row = Math.floor(di / cols);
        placed.push({
          seg, x: pad + col * (colW + gap), y: bodyTop + row * (cellH + gap),
          w: colW, h: seg.height,
        });
      });
      // Cards in a row share one height so the poster looks composed;
      // a single-page poster stretches cards to fill the body.
      const rowYs = [...new Set(placed.map((pl) => pl.y))];
      rowYs.forEach((ry) => {
        const inRow = placed.filter((pl) => pl.y === ry);
        const h = pageCount === 1 ? cellH : Math.max(...inRow.map((pl) => pl.seg.height));
        inRow.forEach((pl) => { pl.h = h; });
      });
      pages.push(placed);
    }
    return pageCount;
  };

  const layoutPairs = (): boolean => {
    for (let i = 0; i < dates.length; i += 2) {
      if (layoutGrid(dates.slice(i, i + 2), i, Math.min(2, dates.length - i), 1) < 0) {
        pages.length = 0;
        return false;
      }
    }
    return true;
  };
  let laidOut = false;
  if (dates.length >= 1 && dates.length <= 3) {
    laidOut = layoutGrid(dates, 0, dates.length, 1) >= 0;
  } else if (dates.length === 4) {
    // 2×2 when it fits one page; otherwise fuller two-column pairs.
    const gridPages = layoutGrid(dates, 0, 2, 2);
    if (gridPages === 1) laidOut = true;
    else { pages.length = 0; laidOut = layoutPairs(); }
  } else if (dates.length >= 5) {
    laidOut = layoutPairs();
  }
  if (!laidOut) {
    // Fallback (very short body): stacked full-width cards, paginated.
    const colW = W - pad * 2;
    const days = buildDays(measure, activity, items, dates, opts, pal, colW - cardPad * 2, 0.94 * s);
    let page: Placed[] = [];
    let y = bodyTop;
    for (const day of days) {
      for (const seg of splitDay(day, bodyH, dayHeaderH, cardPad, itemGap, emptyH)) {
        if (page.length && y + seg.height > bodyTop + bodyH) {
          pages.push(page); page = []; y = bodyTop;
        }
        page.push({ seg, x: pad, y, w: colW, h: seg.height });
        y += seg.height + gap;
      }
    }
    if (page.length || pages.length === 0) pages.push(page);
  }

  // ---- Draw ----
  const drawCard = (ctx: CanvasRenderingContext2D, placed: Placed) => {
    const { seg, x, y, w, h } = placed;
    ctx.save();
    if (!pal.contrast) {
      ctx.shadowColor = "rgba(90,60,10,0.18)"; ctx.shadowBlur = 18 * s; ctx.shadowOffsetY = 6 * s;
    }
    roundRect(ctx, x, y, w, h, 30 * s);
    ctx.fillStyle = pal.card; ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.lineWidth = pal.contrast ? 5 * s : 2.5 * s;
    ctx.strokeStyle = pal.cardBorder; ctx.stroke();
    ctx.restore();
    // Day pill, centred at the top of the card.
    const pillH = Math.round(58 * s * pal.fontScale);
    const pillFont = Math.round(31 * s * pal.fontScale);
    ctx.font = `bold ${pillFont}px ${FONT}`;
    const pillText = `${opts.labels.day(seg.day.index + 1)} · ${shortDate(seg.day.date, opts.lang)}${seg.continued ? ` ${opts.labels.continued}` : ""}`;
    const pw = Math.min(w - cardPad, ctx.measureText(pillText).width + Math.round(56 * s));
    const px = x + (w - pw) / 2, py = y + cardPad - Math.round(6 * s);
    roundRect(ctx, px, py, pw, pillH, pillH / 2);
    ctx.fillStyle = seg.day.color; ctx.fill();
    ctx.fillStyle = pal.contrast ? "#ffffff" : textOn(seg.day.color);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(pillText, x + w / 2, py + pillH / 2 + 1, pw - Math.round(24 * s));
    ctx.textAlign = "left";
    let cy = py + pillH + Math.round(6 * s);
    if (seg.day.theme) {
      const themeSize = Math.round(25 * s * pal.fontScale);
      ctx.font = `${themeSize}px ${FONT}`;
      ctx.fillStyle = pal.dim; ctx.textAlign = "center";
      ctx.fillText(seg.day.theme, x + w / 2, cy + lineH(themeSize) / 2, w - cardPad * 2);
      ctx.textAlign = "left";
      cy += lineH(themeSize);
    } else {
      cy += Math.round(34 * s * pal.fontScale);
    }
    cy = y + cardPad + dayHeaderH;
    if (seg.items.length === 0) {
      const size = Math.round(28 * s * pal.fontScale);
      ctx.font = `${size}px ${FONT}`; ctx.fillStyle = pal.dim; ctx.textAlign = "center";
      ctx.fillText(opts.labels.noItems, x + w / 2, cy + emptyH / 2, w - cardPad * 2);
      ctx.textAlign = "left";
      return;
    }
    seg.items.forEach((item, ii) => {
      if (ii > 0) {
        ctx.strokeStyle = pal.divider; ctx.lineWidth = 2 * s;
        ctx.setLineDash(pal.contrast ? [] : [8 * s, 8 * s]);
        ctx.beginPath();
        ctx.moveTo(x + cardPad, cy - itemGap / 2);
        ctx.lineTo(x + w - cardPad, cy - itemGap / 2);
        ctx.stroke(); ctx.setLineDash([]);
      }
      // Number / check badge.
      const r = Math.round(19 * s);
      const bx = x + cardPad + r, by = cy + Math.round(24 * s);
      ctx.fillStyle = item.done ? "#177245" : item.badgeColor;
      ctx.beginPath(); ctx.arc(bx, by, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = pal.contrast && !item.done ? "#ffffff" : textOn(item.done ? "#177245" : item.badgeColor);
      ctx.font = `bold ${Math.round(24 * s)}px ${FONT}`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(item.badge, bx, by + 1);
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      let ly = cy;
      for (const l of item.lines) {
        ly += l.gapBefore;
        ctx.font = `${l.bold ? "bold " : ""}${l.size}px ${FONT}`;
        ctx.fillStyle = l.color;
        ctx.fillText(l.text, x + cardPad + l.indent, ly + l.size * 1.02);
        ly += lineH(l.size);
      }
      cy += item.height + (ii < seg.items.length - 1 ? itemGap : 0);
    });
  };

  const blobs: Blob[] = [];
  for (let p = 0; p < pages.length; p++) {
    opts.onProgress?.(p + 1, pages.length);
    // Yield so the UI progress note can paint between pages.
    await new Promise((r) => setTimeout(r, 0));
    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas unavailable");
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, pal.bgTop); bg.addColorStop(1, pal.bgBottom);
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    // Header band.
    const hg = ctx.createLinearGradient(0, 0, 0, headerH);
    hg.addColorStop(0, pal.headerTop); hg.addColorStop(1, pal.headerBottom);
    ctx.fillStyle = hg; ctx.fillRect(0, 0, W, headerH);
    drawHeaderDecor(ctx, W, headerH, pal, s);
    if (pal.contrast) {
      ctx.fillStyle = "#000000"; ctx.fillRect(0, headerH - 8 * s, W, 8 * s);
    }
    // Emoji / pin medallion in the activity colour.
    const medR = Math.round(46 * s);
    const medX = pad + medR, medY = headerTop + medR;
    ctx.fillStyle = pal.contrast ? "#000000" : accent;
    ctx.beginPath(); ctx.arc(medX, medY, medR, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 4 * s; ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.stroke();
    if (emoji) {
      ctx.font = `${Math.round(52 * s)}px ${FONT}`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(emoji, medX, medY + 3 * s);
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    } else {
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(medX, medY - 8 * s, 20 * s, Math.PI * 0.75, Math.PI * 2.25);
      ctx.lineTo(medX, medY + 30 * s);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = pal.contrast ? "#000000" : accent;
      ctx.beginPath(); ctx.arc(medX, medY - 8 * s, 9 * s, 0, Math.PI * 2); ctx.fill();
    }
    // Title / subtitle / date pill.
    let ty = headerTop;
    ctx.fillStyle = pal.headerText;
    for (const line of titleLines) {
      ctx.font = `bold ${titleSize}px ${FONT}`;
      ctx.fillText(line, titleX, ty + titleSize * 1.02);
      ty += lineH(titleSize);
    }
    if (subLines.length) {
      ty += Math.round(8 * s);
      ctx.fillStyle = pal.headerSub;
      for (const line of subLines) {
        ctx.font = `${subSize}px ${FONT}`;
        ctx.fillText(line, titleX, ty + subSize * 1.02);
        ty += lineH(subSize);
      }
    }
    ty += Math.round(14 * s);
    const datePillH = Math.round(58 * s * pal.fontScale);
    roundRect(ctx, titleX, ty, pillW, datePillH, datePillH / 2);
    ctx.fillStyle = pal.contrast ? "#000000" : "#fff3d6"; ctx.fill();
    ctx.fillStyle = pal.contrast ? "#ffd400" : "#7a4a00";
    ctx.font = `bold ${pillSize}px ${FONT}`;
    ctx.textBaseline = "middle";
    ctx.fillText(dateText, titleX + Math.round(26 * s), ty + datePillH / 2 + 1, pillW - Math.round(40 * s));
    ctx.textBaseline = "alphabetic";
    // Day cards.
    (pages[p] ?? []).forEach((placed) => drawCard(ctx, placed));
    // Footer note + brand + page number.
    let fy = H - footerH + Math.round(14 * s);
    ctx.fillStyle = pal.footerText; ctx.textAlign = "center";
    for (const line of footLines) {
      ctx.font = `bold ${footSize}px ${FONT}`;
      ctx.fillText(line, W / 2, fy + footSize * 1.02, W - pad * 2);
      fy += lineH(footSize);
    }
    fy += Math.round(10 * s);
    const brandSize = Math.round(24 * s);
    ctx.font = `${brandSize}px ${FONT}`;
    ctx.fillText(opts.labels.brand, W / 2, fy + brandSize, W - pad * 2);
    ctx.textAlign = "left";
    if (pages.length > 1) {
      ctx.font = `bold ${Math.round(26 * s)}px ${FONT}`;
      ctx.textAlign = "right";
      ctx.fillText(`${p + 1} / ${pages.length}`, W - pad, fy + brandSize);
      ctx.textAlign = "left";
    }
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("png failed"))), "image/png"));
    blobs.push(blob);
  }
  return blobs;
}
