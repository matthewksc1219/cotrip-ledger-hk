import { fmt, type Activity, type Entry, type ItineraryItem, type Repayment, allocation, totals, settlement, dateRange, estCents } from "./lib";
import type { T } from "./i18n";

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
export async function shareOrDownload(blob: Blob, filename: string): Promise<"shared" | "downloaded"> {
  const file = new File([blob], filename, { type: blob.type || "application/octet-stream" });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [file] }) && navigator.share) {
    try { await navigator.share({ files: [file], title: filename }); return "shared"; } catch { /* fall through */ }
  }
  downloadBlob(blob, filename);
  return "downloaded";
}
const csvCell = (v: string | number) => `"${String(v).replaceAll('"', '""')}"`;
export const csvBlob = (rows: (string | number)[][]) =>
  new Blob(["\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });

/**
 * Render a titled table to a PNG blob via canvas (real downloadable image).
 * Wide tables paginate by columns (first column repeated on every page) and
 * long tables paginate by rows, stacked in one image — columns are never
 * cut off, however many participants there are.
 */
export function tablePng(title: string, subtitle: string, headers: string[], rows: string[][], footerRows: string[][] = []): Promise<Blob> {
  const scale = 2, pad = 28, rowH = 40, titleH = 92, pageGap = 28;
  const colW = headers.map((h, i) => {
    let max = h.length;
    [...rows, ...footerRows].forEach((r) => { max = Math.max(max, (r[i] ?? "").length); });
    return Math.min(380, Math.max(i === 0 ? 150 : 120, max * 15 + 28));
  });
  // Column pages: keep the first (date/label) column on every page.
  const colPages: number[][] = [];
  if (headers.length <= 1) colPages.push(headers.map((_, i) => i));
  else {
    let current = [0];
    let width = colW[0] ?? 150;
    for (let i = 1; i < headers.length; i++) {
      const w = colW[i] ?? 120;
      if (current.length > 1 && width + w > 1500) {
        colPages.push(current);
        current = [0, i];
        width = (colW[0] ?? 150) + w;
      } else {
        current.push(i);
        width += w;
      }
    }
    colPages.push(current);
  }
  // Row pages: at most 45 body/footer rows per page, header repeated.
  const body: { cells: string[]; bold: boolean; alt: boolean }[] = [
    ...rows.map((cells, i) => ({ cells, bold: false, alt: i % 2 === 1 })),
    ...footerRows.map((cells) => ({ cells, bold: true, alt: false })),
  ];
  const rowPages: typeof body[] = [];
  for (let i = 0; i < Math.max(1, body.length); i += 45) rowPages.push(body.slice(i, i + 45));
  const pages: { cols: number[]; bodyRows: typeof body }[] = [];
  colPages.forEach((cols) => rowPages.forEach((bodyRows) => pages.push({ cols, bodyRows })));

  const pageWidth = (cols: number[]) => pad * 2 + cols.reduce((sum, i) => sum + (colW[i] ?? 120), 0);
  const pageHeight = (bodyRows: typeof body) => titleH + rowH * (1 + bodyRows.length) + pad + 8;
  const w = Math.max(...pages.map((page) => pageWidth(page.cols)));
  const h = pages.reduce((sum, page) => sum + pageHeight(page.bodyRows), 0) + pageGap * Math.max(0, pages.length - 1);
  const canvas = document.createElement("canvas");
  canvas.width = w * scale; canvas.height = h * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.reject(new Error("canvas unavailable"));
  ctx.scale(scale, scale);
  ctx.fillStyle = "#e8dcc4"; ctx.fillRect(0, 0, w, h);

  let offsetY = 0;
  pages.forEach((page, pageIndex) => {
    const pw = pageWidth(page.cols);
    const ph = pageHeight(page.bodyRows);
    ctx.fillStyle = "#fffaf2"; ctx.fillRect(0, offsetY, pw, ph);
    ctx.fillStyle = "#8f5d12"; ctx.fillRect(0, offsetY, pw, 8);
    ctx.fillStyle = "#2b2118"; ctx.textBaseline = "middle"; ctx.textAlign = "left";
    ctx.font = "bold 26px 'Noto Sans TC','PingFang HK',sans-serif";
    ctx.fillText(pages.length > 1 ? `${title} (${pageIndex + 1}/${pages.length})` : title, pad, offsetY + 38, pw - pad * 2);
    ctx.font = "17px 'Noto Sans TC','PingFang HK',sans-serif"; ctx.fillStyle = "#6f5b45";
    ctx.fillText(subtitle, pad, offsetY + 68, pw - pad * 2);
    const drawRow = (cells: string[], y: number, bold: boolean, bg: string) => {
      ctx.fillStyle = bg; ctx.fillRect(pad, y, pw - pad * 2, rowH);
      ctx.strokeStyle = "#ead9c2"; ctx.strokeRect(pad, y, pw - pad * 2, rowH);
      let x = pad;
      ctx.font = `${bold ? "bold " : ""}17px 'Noto Sans TC','PingFang HK',sans-serif`;
      ctx.fillStyle = "#2b2118";
      page.cols.forEach((colIndex, position) => {
        const cw = colW[colIndex] ?? 120;
        const cell = cells[colIndex] ?? "";
        ctx.strokeRect(x, y, cw, rowH);
        const alignRight = position > 0;
        ctx.textAlign = alignRight ? "right" : "left";
        ctx.fillText(cell, alignRight ? x + cw - 10 : x + 10, y + rowH / 2, cw - 18);
        x += cw;
      });
      ctx.textAlign = "left";
    };
    let y = offsetY + titleH;
    drawRow(headers, y, true, "#f3dfba"); y += rowH;
    page.bodyRows.forEach((row) => {
      drawRow(row.cells, y, row.bold, row.bold ? "#f3dfba" : row.alt ? "#fdf1dc" : "#ffffff");
      y += rowH;
    });
    offsetY += ph + pageGap;
  });
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("png failed"))), "image/png"));
}

export function gridData(activity: Activity, entries: Entry[], t: T, repayments: Repayment[] = []) {
  const days = dateRange(activity.startDate, activity.endDate);
  const extra = [...new Set(entries.map((e) => e.date))].filter((d) => !days.includes(d)).sort();
  const allDays = [...days, ...extra].sort();
  const order = activity.participants.map((p) => p.id);
  const cell = (day: string, pid: string) => entries
    .filter((e) => e.date === day && e.kind !== "pool")
    .reduce((s, e) => s + (e.kind === "expense" ? 1 : -1) * (allocation(e, order)[pid] ?? 0), 0);
  const tot = totals(activity, entries, repayments);
  const headers = [t("date"), ...activity.participants.map((p) => p.status === "withdrawn" ? `${p.name} (${t("statusWithdrawn")})` : p.name)];
  const rows = allDays.map((d) => [d, ...order.map((pid) => fmt(cell(d, pid)))]);
  const footer: [string, (id: string) => number][] = [
    [t("burden"), (id) => tot[id]?.burden ?? 0],
    [t("paid"), (id) => tot[id]?.paid ?? 0],
    [t("poolIn"), (id) => tot[id]?.poolIn ?? 0],
    [t("refundAlloc"), (id) => tot[id]?.refundAlloc ?? 0],
    [t("balance"), (id) => tot[id]?.balance ?? 0],
  ];
  const footerRows = footer.map(([label, f]) => [label, ...order.map((pid) => fmt(f(pid)))]);
  return { headers, rows, footerRows, allDays, cell };
}

export function entriesCsv(activity: Activity, entries: Entry[], t: T): Blob {
  const order = activity.participants.map((p) => p.id);
  const name = (id: string) => activity.participants.find((p) => p.id === id)?.name ?? id;
  const rows: (string | number)[][] = [[t("date"), t("title"), t("category"), "kind", t("amount"), activity.currency, t("origCurrency"), "rate",
    ...activity.participants.map((p) => `${p.name} ${t("burden")}`), ...activity.participants.map((p) => `${p.name} ${t("paid")}`), t("note")]];
  [...entries].sort((a, b) => a.date.localeCompare(b.date)).forEach((e) => {
    const alloc = allocation(e, order);
    rows.push([e.date, e.title, e.category, e.kind, (e.amountCents / 100).toFixed(2), activity.currency, e.origCurrency, e.rate,
      ...order.map((id) => ((alloc[id] ?? 0) / 100).toFixed(2)),
      ...order.map((id) => ((e.payers[id] ?? 0) / 100).toFixed(2)), e.note]);
  });
  void name;
  return csvBlob(rows);
}

export function itineraryCsv(activity: Activity, items: ItineraryItem[], t: T): Blob {
  const rows: (string | number)[][] = [[t("date"), t("startTime"), t("endTime"), t("title"), t("category"), t("place"), t("transport"), t("duration"), t("estCost"), activity.currency, t("bookingRef"), t("done"), t("note")]];
  [...items].sort((a, b) => a.date.localeCompare(b.date) || a.sort - b.sort).forEach((it) => {
    rows.push([it.date, it.startTime, it.endTime, it.title, it.category, it.place, it.transport, it.duration, (estCents(it) / 100).toFixed(2), activity.currency, it.bookingRef, it.done ? "✓" : "", it.note]);
  });
  return csvBlob(rows);
}

export function itineraryIcs(activity: Activity, items: ItineraryItem[]): Blob {
  const esc = (s: string) => s.replaceAll("\\", "\\\\").replaceAll(";", "\\;").replaceAll(",", "\\,").replaceAll("\n", "\\n");
  const dt = (date: string, time: string) => `${date.replaceAll("-", "")}T${(time || "09:00").replace(":", "")}00`;
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//CoTrip Ledger HK//ZH"];
  items.forEach((it) => {
    lines.push("BEGIN:VEVENT", `UID:${it.id}@tripsplit-hk`, `DTSTAMP:${dt(it.date, it.startTime)}`,
      `DTSTART:${dt(it.date, it.startTime)}`, `DTEND:${dt(it.date, it.endTime || it.startTime)}`,
      `SUMMARY:${esc(`${activity.name} · ${it.title}`)}`,
      ...(it.place ? [`LOCATION:${esc(it.place)}`] : []),
      ...(it.note || it.bookingRef ? [`DESCRIPTION:${esc([it.bookingRef, it.note].filter(Boolean).join(" "))}`] : []),
      "END:VEVENT");
  });
  lines.push("END:VCALENDAR");
  return new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
}

export function settlementLines(activity: Activity, entries: Entry[], t: T, repayments: Repayment[] = []): string[] {
  const name = (id: string) => activity.participants.find((p) => p.id === id)?.name ?? id;
  return settlement(activity, entries, repayments).map((tr) => `${name(tr.fromId)} ${t("paysTo")} ${name(tr.toId)} ${fmt(tr.cents, activity.currency)}`);
}
