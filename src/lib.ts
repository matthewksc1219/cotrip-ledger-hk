// Core model + deterministic money maths. All amounts are integer cents in
// the activity's main currency; foreign amounts convert once with a locked
// user-entered rate. No AI, no server: everything here runs on-device.

export type Lang = "zh-Hant" | "zh-Hans" | "en";
export type Mode = "simple" | "advanced";
export type FontSize = "standard" | "large" | "xlarge";
export type EntryKind = "expense" | "pool" | "refund";
export type SplitMethod = "shares" | "percent" | "fixed" | "adjust";

export type ParticipantStatus = "confirmed" | "pending" | "withdrawn" | "joined_late" | "left_early" | "absent";
/** Optional receiving details. On-device only; masked by default in the UI
 *  and excluded from exports unless the user explicitly opts in. */
export interface PaymentInfo {
  fps: string; payme: string; alipayhk: string; wechat: string; bank: string;
}
export const emptyPayment = (): PaymentInfo => ({ fps: "", payme: "", alipayhk: "", wechat: "", bank: "" });
export interface Participant {
  id: string; name: string; defaultShare: number;
  status: ParticipantStatus; joinDate: string; leaveDate: string; exitReason: string;
  group: string; guardianId: string;
  avatarEmoji?: string;
  payment?: PaymentInfo;
}
export const participantActiveOn = (p: Participant, date: string) =>
  (!p.joinDate || date >= p.joinDate) && (!p.leaveDate || date < p.leaveDate) && p.status !== "withdrawn";
export interface Activity {
  id: string; name: string; destination: string;
  startDate: string; endDate: string; currency: string;
  budgetCents: number; perPersonBudgetCents: number;
  pace: string; interests: string; mobility: string; diet: string;
  participants: Participant[]; archived: boolean;
  timezone: string; template: string; foreignCash: string;
  emoji?: string; color?: string;
  isDemo?: boolean; hidden?: boolean; lastBackupAt?: number;
  createdAt: number; updatedAt: number;
}
export interface Entry {
  id: string; activityId: string; date: string; kind: EntryKind;
  title: string; category: string;
  amountCents: number;            // main-currency cents (after FX)
  origAmount: number; origCurrency: string; rate: number; // locked rate: 1 orig = rate main
  splitMethod: SplitMethod;
  shares: Record<string, number>;
  percents: Record<string, number>;
  fixedCents: Record<string, number>;
  adjustCents: Record<string, number>;
  payers: Record<string, number>; // expense: who paid; pool: contributors; refund: receivers (cents)
  holderId: string;               // pool only: who holds the pooled cash
  note: string; itineraryId: string;
  paymentMethod: string; // cash | card | epay | bank
  feeAmount: number;     // overseas card fee in original currency, included in amountCents
  fxDiffCents: number;   // refund FX difference vs original payment (main currency cents)
  receiptDataUrl: string; // compressed receipt photo, on-device only
  refundable: string;    // refundable | nonrefundable | partial | pending_refund | ""
  visibility: "shared" | "private"; ownerId: string;
  lines: EntryLine[]; extraCents: number; // receipt lines; tax/service/tip/discount distributed proportionally
  taxRefundCents: number; taxRefundStatus: string; // expected | applied | received | ""
  fxSource?: string; // where the locked rate came from ("manual" or a public source name)
  fxAt?: string;     // ISO time the rate was obtained / locked
  createdAt: number; updatedAt: number;
}
export interface EntryLine { label: string; amountCents: number; shares: Record<string, number> }
export interface LockedReport {
  id: string; activityId: string; at: number; version: number;
  totalCents: number; balances: Record<string, number>; note: string;
}
export interface Repayment {
  id: string; activityId: string; fromId: string; toId: string; amountCents: number;
  date: string; method: string; note: string; confirmed: boolean; voided: boolean;
  /** Which settlement item this repayment was recorded against (view + pair),
   *  so switching settlement views never loses or unlinks repayments. */
  settlementKey?: string; settlementView?: "fewest" | "pairwise" | "manual"; settlementLabel?: string;
  createdAt: number; updatedAt: number;
}
export interface ItineraryItem {
  id: string; activityId: string; date: string;
  startTime: string; endTime: string; title: string; category: string;
  place: string; transport: string; duration: string;
  participantIds: string[];
  estAmount: number; estCurrency: string; estRate: number;
  estPayerId: string; shares: Record<string, number>;
  bookingRef: string; link: string; note: string;
  done: boolean; sort: number; linkedEntryId: string;
  status: "planned" | "done" | "cancelled" | "skipped";
  planBTitle: string; planBPlace: string; planBNote: string; usingPlanB: boolean;
  verifyNote: string; // AI drafts: opening hours / prices / transport to verify
  createdAt: number; updatedAt: number;
}
export interface HistoryEntry {
  id: string; activityId: string; at: number; summary: string;
  snapshot: ItineraryItem[]; // itinerary of that activity before the change
  participantsSnapshot?: Participant[];
}
export interface AiSlot { name: string; baseUrl: string; model: string; key: string }
export interface Settings { lang: Lang; mode: Mode; font: FontSize; reducedMotion: boolean; hideAmounts: boolean }
export interface Store {
  activities: Activity[]; entries: Entry[]; itinerary: ItineraryItem[];
  history: HistoryEntry[]; repayments: Repayment[]; locked: LockedReport[];
  activeId: string; settings: Settings;
  lastBackupAt?: number;
}

export const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export function dateRange(start: string, end: string): string[] {
  const out: string[] = [];
  if (!start || !end || end < start) return start ? [start] : [];
  const d = new Date(`${start}T00:00:00`);
  const last = new Date(`${end}T00:00:00`);
  while (d <= last && out.length < 366) {
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    d.setDate(d.getDate() + 1);
  }
  return out;
}
export const toCents = (v: number) => Math.round(v * 100);
export function fmt(cents: number, currency = ""): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const s = `${sign}${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
  return currency ? `${currency} ${s}` : s;
}

/** Split `amount` cents by weights with largest-remainder rounding; sums exactly. */
export function allocate(amount: number, weights: Record<string, number>, order: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  const totalW = order.reduce((s, id) => s + Math.max(0, weights[id] ?? 0), 0);
  if (totalW <= 0 || amount === 0) { order.forEach((id) => (out[id] = 0)); return out; }
  const parts = order.map((id) => {
    const exact = (amount * Math.max(0, weights[id] ?? 0)) / totalW;
    return { id, floor: Math.floor(exact), frac: exact - Math.floor(exact) };
  });
  let used = 0;
  parts.forEach((p) => { out[p.id] = p.floor; used += p.floor; });
  let rem = amount - used;
  const sorted = [...parts].sort((a, b) => b.frac - a.frac || order.indexOf(a.id) - order.indexOf(b.id));
  for (const p of sorted) { if (rem <= 0) break; out[p.id] = (out[p.id] ?? 0) + 1; rem -= 1; }
  return out;
}

/** Each participant's share of an entry (burden for expense, entitlement for refund). */
export function allocation(e: Entry, order: string[]): Record<string, number> {
  if (e.kind === "pool") { const o: Record<string, number> = {}; order.forEach((id) => (o[id] = 0)); return o; }
  if (e.lines && e.lines.length > 0) {
    const out: Record<string, number> = {}; order.forEach((id) => (out[id] = 0));
    for (const line of e.lines) {
      const a = allocate(line.amountCents, line.shares, order);
      order.forEach((id) => (out[id] = (out[id] ?? 0) + (a[id] ?? 0)));
    }
    const extra = e.extraCents ?? 0;
    if (extra !== 0) {
      const weights = Object.fromEntries(order.map((id) => [id, Math.max(0, out[id] ?? 0)]));
      const ea = allocate(extra, weights, order);
      order.forEach((id) => (out[id] = (out[id] ?? 0) + (ea[id] ?? 0)));
    }
    return out;
  }
  if (e.splitMethod === "percent") return allocate(e.amountCents, e.percents, order);
  if (e.splitMethod === "fixed") { const o: Record<string, number> = {}; order.forEach((id) => (o[id] = e.fixedCents[id] ?? 0)); return o; }
  if (e.splitMethod === "adjust") {
    const sumAdj = order.reduce((s, id) => s + (e.adjustCents[id] ?? 0), 0);
    const base = allocate(e.amountCents - sumAdj, e.shares, order);
    const o: Record<string, number> = {};
    order.forEach((id) => (o[id] = (base[id] ?? 0) + (e.adjustCents[id] ?? 0)));
    return o;
  }
  return allocate(e.amountCents, e.shares, order);
}

export interface PersonTotals {
  paid: number;        // expense paid out of pocket / from pool cash they hold
  burden: number;      // share of expenses
  poolIn: number;      // contributed to pool
  poolHeld: number;    // pool cash they hold for the group
  refundAlloc: number; // share of refunds
  refundGot: number;   // refund cash received
  balance: number;     // >0 should receive back, <0 should pay
}
export function totals(activity: Activity, entries: Entry[], repayments: Repayment[] = []): Record<string, PersonTotals> {
  const order = activity.participants.map((p) => p.id);
  const out: Record<string, PersonTotals> = {};
  order.forEach((id) => (out[id] = { paid: 0, burden: 0, poolIn: 0, poolHeld: 0, refundAlloc: 0, refundGot: 0, balance: 0 }));
  for (const e of entries) {
    const alloc = allocation(e, order);
    for (const id of order) {
      const t = out[id]; if (!t) continue;
      const payerAmt = e.payers[id] ?? 0;
      if (e.kind === "expense") { t.paid += payerAmt; t.burden += alloc[id] ?? 0; }
      else if (e.kind === "pool") { t.poolIn += payerAmt; if (e.holderId === id) t.poolHeld += e.amountCents; }
      else { t.refundGot += payerAmt; t.refundAlloc += alloc[id] ?? 0; }
    }
  }
  order.forEach((id) => {
    const t = out[id]; if (!t) return;
    t.balance = t.paid + t.poolIn - t.poolHeld - t.burden - t.refundGot + t.refundAlloc;
  });
  // Repayments settle balances; they are never counted as expenses.
  for (const r of repayments) {
    if (r.voided) continue;
    const from = out[r.fromId]; if (from) from.balance += r.amountCents;
    const to = out[r.toId]; if (to) to.balance -= r.amountCents;
  }
  return out;
}

export interface Transfer { fromId: string; toId: string; cents: number }
/** Greedy fewest-transfer settlement from balances (zero-sum). */
export function settlement(activity: Activity, entries: Entry[], repayments: Repayment[] = []): Transfer[] {
  const t = totals(activity, entries, repayments);
  const debtors = activity.participants.map((p) => ({ id: p.id, amt: -(t[p.id]?.balance ?? 0) })).filter((x) => x.amt > 0).sort((a, b) => b.amt - a.amt);
  const creditors = activity.participants.map((p) => ({ id: p.id, amt: t[p.id]?.balance ?? 0 })).filter((x) => x.amt > 0).sort((a, b) => b.amt - a.amt);
  const out: Transfer[] = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const d = debtors[i], c = creditors[j];
    if (!d || !c) break;
    const pay = Math.min(d.amt, c.amt);
    if (pay > 0) out.push({ fromId: d.id, toId: c.id, cents: pay });
    d.amt -= pay; c.amt -= pay;
    if (d.amt === 0) i++;
    if (c.amt === 0) j++;
  }
  return out;
}

export interface PairwiseSource { entryId: string; title: string; date: string; cents: number; isRepayment?: boolean }
export interface PairwiseTransfer extends Transfer { sources: PairwiseSource[] }

/**
 * Point-to-point settlement: who owes whom, traceable to the original entries.
 *
 * Each entry creates obligations (expense: each beneficiary owes the payers
 * their share; refund: receivers owe the beneficiaries; pool: the holder owes
 * contributors). Repayments create reverse obligations. Opposite obligations
 * between the same pair are netted, then cycles and pass-through chains are
 * shortcut (A→B→C becomes A→C) while preserving every person's net balance.
 * The result therefore totals exactly the same as the fewest-transfer view
 * (sum of positive balances), just split into traceable pairs.
 */
export function pairwiseSettlement(activity: Activity, entries: Entry[], repayments: Repayment[] = []): PairwiseTransfer[] {
  const order = activity.participants.map((p) => p.id);
  interface Edge { fromId: string; toId: string; cents: number; sources: Map<string, PairwiseSource> }
  const edges = new Map<string, Edge>();
  const key = (a: string, b: string) => `${a} ${b}`;
  const addEdge = (fromId: string, toId: string, cents: number, source?: PairwiseSource) => {
    if (fromId === toId || cents <= 0 || !order.includes(fromId) || !order.includes(toId)) return;
    const k = key(fromId, toId);
    let e = edges.get(k);
    if (!e) { e = { fromId, toId, cents: 0, sources: new Map() }; edges.set(k, e); }
    e.cents += cents;
    if (source) {
      const cur = e.sources.get(source.entryId);
      if (cur) cur.cents += source.cents;
      else e.sources.set(source.entryId, { ...source });
    }
  };
  for (const e of entries) {
    const alloc = allocation(e, order);
    const src = (cents: number): PairwiseSource => ({ entryId: e.id, title: e.title, date: e.date, cents });
    if (e.kind === "pool") {
      order.forEach((id) => addEdge(e.holderId, id, e.payers[id] ?? 0, src(e.payers[id] ?? 0)));
    } else if (e.kind === "expense") {
      order.forEach((beneficiary) => {
        const owed = alloc[beneficiary] ?? 0;
        if (owed <= 0) return;
        const split = allocate(owed, e.payers, order);
        order.forEach((payer) => addEdge(beneficiary, payer, split[payer] ?? 0, src(split[payer] ?? 0)));
      });
    } else {
      order.forEach((beneficiary) => {
        const due = alloc[beneficiary] ?? 0;
        if (due <= 0) return;
        const split = allocate(due, e.payers, order);
        order.forEach((receiver) => addEdge(receiver, beneficiary, split[receiver] ?? 0, src(split[receiver] ?? 0)));
      });
    }
  }
  for (const r of repayments) {
    if (r.voided) continue;
    addEdge(r.toId, r.fromId, r.amountCents, { entryId: r.id, title: r.note, date: r.date, cents: r.amountCents, isRepayment: true });
  }
  // Net opposite obligations between the same pair.
  const net = new Map<string, Edge>();
  for (const e of edges.values()) {
    const rev = edges.get(key(e.toId, e.fromId));
    if (rev && order.indexOf(e.fromId) > order.indexOf(e.toId)) continue; // handled from the other side
    const diff = e.cents - (rev?.cents ?? 0);
    if (diff > 0) net.set(key(e.fromId, e.toId), { ...e, cents: diff });
    else if (diff < 0 && rev) net.set(key(rev.fromId, rev.toId), { ...rev, cents: -diff });
  }
  // Shortcut pass-through chains and cancel cycles until only net debtors
  // owe net creditors. Each shortcut preserves every balance.
  let guard = 0;
  for (;;) {
    if (++guard > 10000) break;
    const list = [...net.values()].filter((e) => e.cents > 0);
    const incoming = new Map<string, Edge[]>();
    const outgoing = new Map<string, Edge[]>();
    list.forEach((e) => {
      incoming.set(e.toId, [...(incoming.get(e.toId) ?? []), e]);
      outgoing.set(e.fromId, [...(outgoing.get(e.fromId) ?? []), e]);
    });
    const mid = order.find((id) => (incoming.get(id)?.length ?? 0) > 0 && (outgoing.get(id)?.length ?? 0) > 0);
    if (!mid) break;
    const inEdge = incoming.get(mid)?.[0];
    const outEdge = outgoing.get(mid)?.[0];
    if (!inEdge || !outEdge) break;
    const amt = Math.min(inEdge.cents, outEdge.cents);
    inEdge.cents -= amt;
    outEdge.cents -= amt;
    if (inEdge.fromId !== outEdge.toId && amt > 0) {
      const k = key(inEdge.fromId, outEdge.toId);
      let target = net.get(k);
      if (!target) { target = { fromId: inEdge.fromId, toId: outEdge.toId, cents: 0, sources: new Map() }; net.set(k, target); }
      target.cents += amt;
      // Carry the trace: sources from both legs, capped at the shortcut amount.
      [...inEdge.sources.values(), ...outEdge.sources.values()].forEach((s) => {
        const cur = target.sources.get(s.entryId);
        if (cur) cur.cents += Math.min(s.cents, amt);
        else target.sources.set(s.entryId, { ...s, cents: Math.min(s.cents, amt) });
      });
      // A shortcut may create an opposite pair; net it immediately.
      const rev = net.get(key(outEdge.toId, inEdge.fromId));
      if (rev && rev.cents > 0) {
        const cancel = Math.min(rev.cents, target.cents);
        rev.cents -= cancel;
        target.cents -= cancel;
      }
    }
  }
  return [...net.values()]
    .filter((e) => e.cents > 0)
    .map((e) => ({
      fromId: e.fromId, toId: e.toId, cents: e.cents,
      sources: [...e.sources.values()].filter((s) => s.cents > 0).sort((a, b) => a.date.localeCompare(b.date)),
    }))
    .sort((a, b) => order.indexOf(a.fromId) - order.indexOf(b.fromId) || b.cents - a.cents);
}

export const estCents = (it: ItineraryItem) => Math.round(it.estAmount * (it.estRate || 1) * 100);

export const CURRENCIES = ["HKD", "TWD", "JPY", "KRW", "CNY", "USD", "EUR", "GBP", "THB", "SGD", "AUD", "MYR", "VND"];
export const EXPENSE_CATS = ["food", "transport", "stay", "ticket", "shopping", "other"];
export const ITIN_CATS = ["transport", "stay", "food", "sight", "shopping", "rest", "other"];
