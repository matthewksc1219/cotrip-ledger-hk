// BYOK AI: user supplies their own OpenAI-compatible endpoint + key.
// Keys live only in this device's localStorage, never in backups/exports.
import type { AiSlot } from "./lib";

const KEY = "tripsplit-hk-ai-slots-v1";
export const PRESETS: AiSlot[] = [
  { name: "Ollama（本機，免費）", baseUrl: "http://localhost:11434/v1", model: "llama3.1", key: "" },
  { name: "LM Studio（本機，免費）", baseUrl: "http://localhost:1234/v1", model: "local-model", key: "" },
  { name: "OpenAI（雲端，可能收費）", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", key: "" },
  { name: "", baseUrl: "", model: "", key: "" },
  { name: "", baseUrl: "", model: "", key: "" },
];
export function loadSlots(): AiSlot[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const arr = JSON.parse(raw) as AiSlot[];
      if (Array.isArray(arr) && arr.length) {
        const out = PRESETS.map((p, i) => ({ ...p, ...(arr[i] ?? {}) }));
        return out;
      }
    }
  } catch { /* ignore */ }
  return PRESETS.map((p) => ({ ...p }));
}
export function saveSlots(slots: AiSlot[]) {
  try { localStorage.setItem(KEY, JSON.stringify(slots.slice(0, 5))); } catch { /* ignore */ }
}
export const slotReady = (s: AiSlot) => Boolean(s.baseUrl.trim() && s.model.trim() && (s.key.trim() || /localhost|127\.0\.0\.1/.test(s.baseUrl)));

export type AiErrorKind = "auth" | "quota" | "conn" | "format" | "aborted";
export class AiError extends Error { kind: AiErrorKind; constructor(kind: AiErrorKind, msg: string) { super(msg); this.kind = kind; } }

function headers(slot: AiSlot): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (slot.key.trim()) h.Authorization = `Bearer ${slot.key.trim()}`;
  return h;
}
const base = (slot: AiSlot) => slot.baseUrl.trim().replace(/\/+$/, "");

export async function testConnection(slot: AiSlot, signal: AbortSignal): Promise<void> {
  let res: Response;
  try { res = await fetch(`${base(slot)}/models`, { headers: headers(slot), signal }); }
  catch (e) { throw mapErr(e); }
  if (!res.ok) throw statusErr(res.status);
}
function statusErr(status: number): AiError {
  if (status === 401 || status === 403) return new AiError("auth", `HTTP ${status}`);
  if (status === 429) return new AiError("quota", `HTTP ${status}`);
  return new AiError("conn", `HTTP ${status}`);
}
function mapErr(e: unknown): AiError {
  if (e instanceof DOMException && e.name === "AbortError") return new AiError("aborted", "aborted");
  return new AiError("conn", e instanceof Error ? e.message : String(e));
}

export interface DraftItem {
  date: string; startTime: string; endTime: string; title: string; category: string;
  place: string; transport: string; duration: string; estAmount: number; estCurrency: string;
  note: string; verifyNote: string; shareSuggestion: string;
}
const CATS = ["transport", "stay", "food", "sight", "shopping", "rest", "other"];
const isTime = (s: unknown): s is string => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Validate AI JSON strictly; anything malformed throws format error, nothing is written. */
export function parseDraft(text: string, startDate: string, endDate: string): DraftItem[] {
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new AiError("format", "no json");
  let obj: unknown;
  try { obj = JSON.parse(text.slice(start, end + 1)); } catch { throw new AiError("format", "bad json"); }
  const items = (obj as { items?: unknown }).items;
  if (!Array.isArray(items) || items.length === 0 || items.length > 200) throw new AiError("format", "items");
  const out: DraftItem[] = [];
  for (const raw of items) {
    const it = raw as Record<string, unknown>;
    if (!isDate(it.date) || it.date < startDate || it.date > endDate) throw new AiError("format", "date out of range");
    if (!isTime(it.startTime) || !isTime(it.endTime) || it.endTime <= it.startTime) throw new AiError("format", "time");
    if (typeof it.title !== "string" || !it.title.trim()) throw new AiError("format", "title");
    const amt = typeof it.estAmount === "number" && Number.isFinite(it.estAmount) && it.estAmount >= 0 ? it.estAmount : 0;
    out.push({
      date: it.date, startTime: it.startTime, endTime: it.endTime,
      title: it.title.trim().slice(0, 120),
      category: CATS.includes(String(it.category)) ? String(it.category) : "other",
      place: String(it.place ?? "").slice(0, 160),
      transport: String(it.transport ?? "").slice(0, 80),
      duration: String(it.duration ?? "").slice(0, 40),
      estAmount: amt,
      estCurrency: String(it.estCurrency ?? "").slice(0, 8),
      note: String(it.note ?? "").slice(0, 300),
      verifyNote: String(it.verifyNote ?? "").slice(0, 300),
      shareSuggestion: String(it.shareSuggestion ?? "").slice(0, 120),
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
}

export function findOverlaps(items: { date: string; startTime: string; endTime: string; title: string }[]): string[] {
  const out: string[] = [];
  const sorted = [...items].sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1], cur = sorted[i];
    if (prev && cur && prev.date === cur.date && cur.startTime < prev.endTime) out.push(`${cur.date} ${prev.title} / ${cur.title}`);
  }
  return out;
}

export async function generateDraft(slot: AiSlot, prompt: string, startDate: string, endDate: string, signal: AbortSignal): Promise<DraftItem[]> {
  let res: Response;
  try {
    res = await fetch(`${base(slot)}/chat/completions`, {
      method: "POST", headers: headers(slot), signal,
      body: JSON.stringify({
        model: slot.model.trim(), temperature: 0.4,
        messages: [
          { role: "system", content: "You are a travel itinerary planner. Reply with ONLY a JSON object, no markdown, in this shape: {\"items\":[{\"date\":\"YYYY-MM-DD\",\"startTime\":\"HH:MM\",\"endTime\":\"HH:MM\",\"title\":\"...\",\"category\":\"transport|stay|food|sight|shopping|rest|other\",\"place\":\"...\",\"transport\":\"...\",\"duration\":\"...\",\"estAmount\":0,\"estCurrency\":\"HKD\",\"note\":\"...\",\"verifyNote\":\"opening hours/prices/transport to verify\",\"shareSuggestion\":\"...\"}]}. Dates must be within the trip range. Never claim opening hours, prices or transport times are verified; put them in verifyNote." },
          { role: "user", content: prompt },
        ],
      }),
    });
  } catch (e) { throw mapErr(e); }
  if (!res.ok) throw statusErr(res.status);
  let data: unknown;
  try { data = await res.json(); } catch { throw new AiError("format", "bad response json"); }
  const content = (data as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new AiError("format", "empty content");
  return parseDraft(content, startDate, endDate);
}

export interface EntryDraft {
  date: string; title: string; category: string; amount: number; currency: string;
  payerName: string; sharesByName: Record<string, number>; note: string;
}
export function parseEntryDraft(text: string): EntryDraft {
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new AiError("format", "no json");
  let obj: Record<string, unknown>;
  try { obj = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>; } catch { throw new AiError("format", "bad json"); }
  const amount = typeof obj.amount === "number" && obj.amount > 0 ? obj.amount : 0;
  if (!amount || typeof obj.title !== "string" || !obj.title.trim()) throw new AiError("format", "entry fields");
  const shares: Record<string, number> = {};
  if (obj.sharesByName && typeof obj.sharesByName === "object") {
    Object.entries(obj.sharesByName as Record<string, unknown>).forEach(([k, v]) => {
      if (typeof v === "number" && v >= 0) shares[k] = v;
    });
  }
  return {
    date: isDate(obj.date) ? obj.date : "",
    title: obj.title.trim().slice(0, 120),
    category: ["food", "transport", "stay", "ticket", "shopping", "other"].includes(String(obj.category)) ? String(obj.category) : "other",
    amount, currency: String(obj.currency ?? "").slice(0, 8),
    payerName: String(obj.payerName ?? "").slice(0, 60),
    sharesByName: shares, note: String(obj.note ?? "").slice(0, 300),
  };
}
const ENTRY_SYSTEM = "You extract one expense entry. Reply with ONLY JSON: {\"date\":\"YYYY-MM-DD or empty\",\"title\":\"merchant/item\",\"category\":\"food|transport|stay|ticket|shopping|other\",\"amount\":0,\"currency\":\"HKD\",\"payerName\":\"\",\"sharesByName\":{},\"note\":\"\"}. Amount is the total paid. Do not invent missing values; leave empty/0.";
async function chat(slot: AiSlot, messages: unknown[], signal: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${base(slot)}/chat/completions`, {
      method: "POST", headers: headers(slot), signal,
      body: JSON.stringify({ model: slot.model.trim(), temperature: 0.2, messages }),
    });
  } catch (e) { throw mapErr(e); }
  if (!res.ok) throw statusErr(res.status);
  let data: unknown;
  try { data = await res.json(); } catch { throw new AiError("format", "bad response"); }
  const content = (data as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new AiError("format", "empty");
  return content;
}
export async function receiptDraft(slot: AiSlot, dataUrl: string, signal: AbortSignal): Promise<EntryDraft> {
  const text = await chat(slot, [
    { role: "system", content: ENTRY_SYSTEM },
    { role: "user", content: [
      { type: "text", text: "Read this receipt photo: date, merchant, total amount, currency, category." },
      { type: "image_url", image_url: { url: dataUrl } },
    ] },
  ], signal);
  return parseEntryDraft(text);
}
export async function textEntryDraft(slot: AiSlot, userText: string, participantNames: string[], today: string, signal: AbortSignal): Promise<EntryDraft> {
  const text = await chat(slot, [
    { role: "system", content: ENTRY_SYSTEM },
    { role: "user", content: `Today is ${today}. Participants: ${participantNames.join(", ")}. Entry description (may be Cantonese): ${userText}` },
  ], signal);
  return parseEntryDraft(text);
}
