import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  type Activity, type Entry, type ItineraryItem, type Store, type EntryKind, type SplitMethod,
  type Lang, type Mode, type Repayment, type ParticipantStatus, type Participant, participantActiveOn,
  type PaymentInfo, type PairwiseSource, emptyPayment, pairwiseSettlement,
  uid, todayStr, dateRange, fmt, allocation, totals, settlement,
  estCents, CURRENCIES, EXPENSE_CATS, ITIN_CATS, allocate,
} from "./lib";
import { Home, CalendarDays, Wallet, BarChart3, Settings as SettingsIcon } from "lucide-react";
import { encryptBackup, decryptBackup, isEncryptedBackup } from "./crypto";
import { Logo, BRAND } from "./Logo";
import { makeT, type T, type MsgKey } from "./i18n";
import { downloadBlob, shareOrDownload, tablePng, gridData, entriesCsv, itineraryCsv, itineraryIcs, csvBlob, settlementLines } from "./export";
import { renderPoster, shortDate, type PosterTemplate, type PosterSize } from "./poster";
import { loadSlots, saveSlots, slotReady, testConnection, generateDraft, findOverlaps, AiError, receiptDraft, textEntryDraft, type DraftItem } from "./ai";
import type { AiSlot } from "./lib";

const LS_KEY = "tripsplit-hk-v1"; // kept from v1 so renaming never loses on-device data
let MASK_AMOUNTS = false;
const F = (cents: number, currency = "") => MASK_AMOUNTS ? "•••" : fmt(cents, currency);
const emptyStore = (): Store => ({
  activities: [], entries: [], itinerary: [], history: [], repayments: [], locked: [], activeId: "",
  settings: { lang: "zh-Hant", mode: "simple", font: "standard", reducedMotion: false, hideAmounts: false },
});
function normItem(it: ItineraryItem): ItineraryItem {
  return {
    ...it, status: it.status ?? (it.done ? "done" : "planned"),
    planBTitle: it.planBTitle ?? "", planBPlace: it.planBPlace ?? "", planBNote: it.planBNote ?? "",
    usingPlanB: it.usingPlanB ?? false, verifyNote: it.verifyNote ?? "",
    participantIds: it.participantIds ?? [], shares: it.shares ?? {},
  };
}

function normActivity(a: Activity): Activity {
  const raw = a as Partial<Activity>;
  return {
    ...a, timezone: raw.timezone ?? "Asia/Hong_Kong", template: raw.template ?? "", foreignCash: raw.foreignCash ?? "",
    emoji: raw.emoji ?? "", color: raw.color ?? "", isDemo: raw.isDemo ?? false, hidden: raw.hidden ?? false,
    lastBackupAt: raw.lastBackupAt ?? 0,
    participants: a.participants.map((pp) => {
      const r = pp as Partial<typeof pp>;
      return {
        ...pp, status: r.status ?? "confirmed", joinDate: r.joinDate ?? "", leaveDate: r.leaveDate ?? "",
        exitReason: r.exitReason ?? "", group: r.group ?? "", guardianId: r.guardianId ?? "",
        avatarEmoji: r.avatarEmoji ?? "", payment: { ...emptyPayment(), ...(r.payment ?? {}) },
      };
    }),
  };
}
function normEntry(e: Entry): Entry {
  const r = e as Partial<Entry>;
  return {
    ...e, paymentMethod: r.paymentMethod ?? "cash", feeAmount: r.feeAmount ?? 0, fxDiffCents: r.fxDiffCents ?? 0,
    receiptDataUrl: r.receiptDataUrl ?? "", refundable: r.refundable ?? "", visibility: r.visibility ?? "shared",
    ownerId: r.ownerId ?? "", lines: r.lines ?? [], extraCents: r.extraCents ?? 0,
    taxRefundCents: r.taxRefundCents ?? 0, taxRefundStatus: r.taxRefundStatus ?? "",
    fxSource: r.fxSource ?? "", fxAt: r.fxAt ?? "",
  };
}
function loadStore(): Store {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return emptyStore();
    const s = JSON.parse(raw) as Store;
    return {
      ...emptyStore(), ...s, settings: { ...emptyStore().settings, ...(s.settings ?? {}) }, itinerary: (s.itinerary ?? []).map(normItem), history: s.history ?? [],
      repayments: s.repayments ?? [], locked: s.locked ?? [],
      activities: (s.activities ?? []).map(normActivity),
      entries: (s.entries ?? []).map(normEntry),
    };
  } catch { return emptyStore(); }
}

const inputCls = "min-h-12 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-3 text-base text-[var(--text)]";
const btnCls = "min-h-12 rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)] disabled:opacity-40";
const ghostCls = "min-h-12 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-[var(--text)] disabled:opacity-40";
const cardCls = "rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm sm:p-5";
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block text-sm font-medium text-[var(--dim)]">{label}<span className="mt-1 block">{children}</span></label>;
}
function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className={cardCls}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="min-w-0 text-lg font-bold sm:text-xl">{title}</h2>{action}
      </div>
      {children}
    </section>
  );
}
const num = (s: string) => { const v = parseFloat(s); return Number.isFinite(v) ? v : 0; };
const catLabel = (t: T, c: string) => t((`cat_${c}`) as MsgKey);
const parseNames = (text: string) => text.split(/[\n,，、;；]+/).map((x) => x.trim()).filter(Boolean);
const shareRatio = (values: number[]) => values.filter((v) => v > 0).map((v) => String(v)).join(" : ") || "—";

/** Mask receiving details: only the last 4 characters stay visible. */
const maskPayment = (v: string) => {
  const s = v.trim();
  if (!s) return "";
  return s.length <= 4 ? "••••" : `••••${s.slice(-4)}`;
};
const PAYMENT_FIELDS: { key: keyof PaymentInfo; label: MsgKey }[] = [
  { key: "fps", label: "fps" }, { key: "payme", label: "payme" },
  { key: "alipayhk", label: "alipayhk" }, { key: "wechat", label: "wechatPay" },
  { key: "bank", label: "bankNote" },
];
const paymentEntries = (person: Participant) =>
  PAYMENT_FIELDS.map((f) => ({ ...f, value: (person.payment?.[f.key] ?? "").trim() })).filter((x) => x.value);
const ACTIVITY_EMOJIS = ["🧳", "🏖️", "🏙️", "🍜", "🎡", "🏕️", "✈️", "🚆", "🎂", "⛪", "🏫", "🌸"];
const ACTIVITY_COLORS = ["#0e5a63", "#e3a93c", "#c2410c", "#177245", "#7c3aed", "#be185d", "#0369a1", "#57534e"];
const AVATAR_EMOJIS = ["😀", "😎", "🌸", "🐼", "🦊", "🐰", "⭐", "🍀", "🎈", "🧢", "👵", "👴", "🧒", "👧", "👦", "🦉"];

/** Avatar: chosen emoji, else first character. Name is always shown beside
 *  it, so identity never depends on colour or emoji alone. */
function Avatar({ person, size = 30 }: { person: Participant; size?: number }) {
  const label = person.avatarEmoji?.trim() || [...person.name.trim()][0] || "?";
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center rounded-full bg-[var(--surface2)] font-bold"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.52) }}>{label}</span>
  );
}
async function copyToClipboard(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
interface FxSuggestion { rate: number; source: string; at: string }
/** User-triggered public rate suggestion. Throws on any failure so the UI
 *  can say so honestly instead of inventing a rate. */
async function fetchFxSuggestion(from: string, to: string): Promise<FxSuggestion> {
  const res = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(from)}`);
  if (!res.ok) throw new Error(`fx ${res.status}`);
  const data = await res.json() as { result?: string; provider?: string; time_last_update_utc?: string; rates?: Record<string, number> };
  const rate = data.rates?.[to];
  if (data.result !== "success" || !rate || !(rate > 0)) throw new Error("fx bad payload");
  return { rate, source: "ExchangeRate-API (open.er-api.com)", at: data.time_last_update_utc ?? new Date().toISOString() };
}
export interface RecentCombo { label: string; shares: Record<string, number>; payerId: string; category: string; currency: string }

export interface KnownPerson { name: string; defaultShare: number; group: string; source: string }

function GroupDetails({ title, count, children, defaultOpen = true, selectLabel, onSelect }: {
  title: string; count: number; children: ReactNode; defaultOpen?: boolean;
  selectLabel?: string; onSelect?: () => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => { if (defaultOpen) setOpen(true); }, [defaultOpen]);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="rounded-xl border border-[var(--border)] p-3">
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 font-semibold">
        <span>{title} ({count})</span>
        {onSelect && selectLabel && (
          <button type="button" className={`${ghostCls} ml-auto`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); onSelect(); }}>{selectLabel}</button>
        )}
      </summary>
      <div className="space-y-2 pt-3">{children}</div>
    </details>
  );
}

/** Searchable, group-collapsible participant list shared by entry and itinerary forms. */
function ParticipantPicker({ t, participants, search, setSearch, summary, actions, onSelectGroup, renderRow }: {
  t: T; participants: Participant[]; search: string; setSearch: (v: string) => void;
  summary?: ReactNode; actions?: ReactNode;
  onSelectGroup?: (ids: string[]) => void;
  renderRow: (p: Participant) => ReactNode;
}) {
  const q = search.trim().toLowerCase();
  const filtered = participants.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.group || "").toLowerCase().includes(q));
  const groups = new Map<string, Participant[]>();
  filtered.forEach((p) => {
    const key = p.group?.trim() || t("ungrouped");
    groups.set(key, [...(groups.get(key) ?? []), p]);
  });
  return (
    <div className="space-y-2">
      {participants.length > 4 && (
        <input aria-label={t("participantSearch")} className={inputCls} placeholder={t("participantSearch")}
          value={search} onChange={(e) => setSearch(e.target.value)} />
      )}
      {actions}
      {summary}
      {filtered.length === 0 ? <p className="text-[var(--dim)]">{t("noData")}</p> : [...groups.entries()].map(([group, people]) => (
        <GroupDetails key={group} title={group} count={people.length}
          defaultOpen={Boolean(q) || participants.length <= 8}
          selectLabel={onSelectGroup ? t("selectGroup") : undefined}
          onSelect={onSelectGroup ? () => onSelectGroup(people.map((p) => p.id)) : undefined}>
          {people.map((p) => <div key={p.id}>{renderRow(p)}</div>)}
        </GroupDetails>
      ))}
    </div>
  );
}

// ---------------- Activity form ----------------
function ActivityForm({ t, initial, knownPeople = [], onSave, onCancel }: {
  t: T; initial: Activity | null; knownPeople?: KnownPerson[];
  onSave: (a: Activity) => void; onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [destination, setDestination] = useState(initial?.destination ?? "");
  const [startDate, setStartDate] = useState(initial?.startDate ?? todayStr());
  const [endDate, setEndDate] = useState(initial?.endDate ?? todayStr());
  const [currency, setCurrency] = useState(initial?.currency ?? "HKD");
  const [budget, setBudget] = useState(initial ? String(initial.budgetCents / 100 || "") : "");
  const [perPerson, setPerPerson] = useState(initial ? String(initial.perPersonBudgetCents / 100 || "") : "");
  const [pace, setPace] = useState(initial?.pace ?? "");
  const [interests, setInterests] = useState(initial?.interests ?? "");
  const [mobility, setMobility] = useState(initial?.mobility ?? "");
  const [diet, setDiet] = useState(initial?.diet ?? "");
  const [timezone, setTimezone] = useState(initial?.timezone ?? "Asia/Hong_Kong");
  const [template, setTemplate] = useState(initial?.template ?? "");
  const [emoji, setEmoji] = useState(initial?.emoji ?? "");
  const [color, setColor] = useState(initial?.color ?? ACTIVITY_COLORS[0] ?? "#0e5a63");
  type PersonDraft = { id: string; name: string; share: string; status: ParticipantStatus; joinDate: string; leaveDate: string; group: string; guardianId: string; avatarEmoji: string; payment: PaymentInfo };
  const blankPerson = (name = "", share = "1", group = ""): PersonDraft => ({
    id: uid(), name, share, status: "confirmed", joinDate: "", leaveDate: "", group, guardianId: "",
    avatarEmoji: "", payment: emptyPayment(),
  });
  const [people, setPeople] = useState<PersonDraft[]>(
    initial?.participants.length
      ? initial.participants.map((p) => ({ id: p.id, name: p.name, share: String(p.defaultShare), status: p.status ?? "confirmed", joinDate: p.joinDate ?? "", leaveDate: p.leaveDate ?? "", group: p.group ?? "", guardianId: p.guardianId ?? "", avatarEmoji: p.avatarEmoji ?? "", payment: { ...emptyPayment(), ...(p.payment ?? {}) } }))
      : [blankPerson(), blankPerson()],
  );
  const [peopleSearch, setPeopleSearch] = useState("");
  const [knownSearch, setKnownSearch] = useState("");
  const [bulkNames, setBulkNames] = useState("");
  const [bulkGroup, setBulkGroup] = useState("");
  const [err, setErr] = useState("");
  const save = () => {
    const named = people.filter((p) => p.name.trim());
    if (!name.trim()) { setErr(t("needTitle")); return; }
    if (named.length === 0) { setErr(t("participants")); return; }
    if (endDate < startDate) { setErr(`${t("endDate")} < ${t("startDate")}`); return; }
    const now = Date.now();
    onSave({
      id: initial?.id ?? uid(), name: name.trim(), destination: destination.trim(),
      startDate, endDate, currency,
      budgetCents: Math.round(num(budget) * 100), perPersonBudgetCents: Math.round(num(perPerson) * 100),
      pace, interests, mobility, diet, timezone, template, foreignCash: initial?.foreignCash ?? "",
      participants: named.map((p) => ({
        id: p.id, name: p.name.trim(),
        // Blank means the usual 1-share starting point; an explicit 0 stays 0.
        defaultShare: p.share.trim() === "" ? 1 : Math.max(0, num(p.share)),
        status: p.status, joinDate: p.joinDate, leaveDate: p.leaveDate,
        exitReason: initial?.participants.find((x) => x.id === p.id)?.exitReason ?? "",
        group: p.group.trim(),
        guardianId: named.some((x) => x.id === p.guardianId) ? p.guardianId : "",
        avatarEmoji: p.avatarEmoji.trim(),
        payment: {
          fps: p.payment.fps.trim(), payme: p.payment.payme.trim(), alipayhk: p.payment.alipayhk.trim(),
          wechat: p.payment.wechat.trim(), bank: p.payment.bank.trim(),
        },
      })),
      emoji: emoji.trim(), color, isDemo: initial?.isDemo ?? false, hidden: initial?.hidden ?? false,
      lastBackupAt: initial?.lastBackupAt ?? 0,
      archived: initial?.archived ?? false,
      createdAt: initial?.createdAt ?? now, updatedAt: now,
    });
  };
  return (
    <div className="space-y-3">
      <Field label={t("activityName")}><input aria-label={t("activityName")} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={`${t("destination")} (${t("optional")})`}><input aria-label={t("destination")} className={inputCls} value={destination} onChange={(e) => setDestination(e.target.value)} /></Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <p className="mb-1 text-sm font-medium text-[var(--dim)]">{t("activityEmoji")}</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("activityEmoji")}>
            {ACTIVITY_EMOJIS.map((e) => (
              <button key={e} type="button" aria-label={`${t("activityEmoji")} ${e}`} aria-pressed={emoji === e}
                className={emoji === e ? "rounded-xl bg-[var(--accent)] px-2.5 py-2 text-lg" : ghostCls}
                onClick={() => setEmoji(emoji === e ? "" : e)}>{e}</button>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1 text-sm font-medium text-[var(--dim)]">{t("activityColor")}</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("activityColor")}>
            {ACTIVITY_COLORS.map((c) => (
              <button key={c} type="button" aria-label={`${t("activityColor")} ${c}`} aria-pressed={color === c}
                className="h-10 w-10 rounded-full border-2"
                style={{ backgroundColor: c, borderColor: color === c ? "var(--text)" : "transparent" }}
                onClick={() => setColor(c)} />
            ))}
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("startDate")}><input aria-label={t("startDate")} type="date" className={inputCls} value={startDate} onChange={(e) => setStartDate(e.target.value)} /></Field>
        <Field label={t("endDate")}><input aria-label={t("endDate")} type="date" className={inputCls} value={endDate} onChange={(e) => setEndDate(e.target.value)} /></Field>
        <Field label={t("currency")}>
          <select aria-label={t("currency")} className={inputCls} value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
        <Field label={`${t("peopleCount")}`}><input aria-label={t("peopleCount")} className={inputCls} value={people.filter((p) => p.name.trim()).length} readOnly /></Field>
        <Field label={`${t("budget")} (${currency})`}><input aria-label={t("budget")} type="number" min="0" step="any" className={inputCls} value={budget} onChange={(e) => setBudget(e.target.value)} /></Field>
        <Field label={`${t("perPersonBudget")} (${currency})`}><input aria-label={t("perPersonBudget")} type="number" min="0" step="any" className={inputCls} value={perPerson} onChange={(e) => setPerPerson(e.target.value)} /></Field>
      </div>
      <div>
        <p className="mb-1 text-sm font-medium text-[var(--dim)]">{t("participants")} ({people.filter((p) => p.name.trim()).length}) · {t("defaultShare")}</p>
        <p className="mb-2 text-sm text-[var(--dim)]">{t("defaultShareHint")}</p>
        {knownPeople.length > 0 && (
          <details className="mb-2 rounded-xl border border-[var(--border)] p-3">
            <summary className="cursor-pointer font-semibold">{t("knownPeople")} ({knownPeople.length})</summary>
            <p className="mt-1 text-sm text-[var(--dim)]">{t("knownPeopleHint")}</p>
            <input aria-label={`${t("knownPeople")} ${t("participantSearch")}`} className={`${inputCls} mt-2`}
              placeholder={t("participantSearch")} value={knownSearch} onChange={(e) => setKnownSearch(e.target.value)} />
            <div className="mt-2 max-h-64 space-y-2 overflow-y-auto">
              {knownPeople
                .filter((k) => !knownSearch.trim() || `${k.name} ${k.group} ${k.source}`.toLowerCase().includes(knownSearch.trim().toLowerCase()))
                .map((k) => {
                  const already = people.some((p) => p.name.trim().toLowerCase() === k.name.trim().toLowerCase());
                  return (
                    <div key={`${k.name}|${k.group}|${k.source}`} className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1"><span className="font-medium">{k.name}</span>
                        <span className="block text-sm text-[var(--dim)]">{[k.group, k.source, `${t("defaultShare")} ${k.defaultShare}`].filter(Boolean).join(" · ")}</span></span>
                      <button type="button" className={ghostCls} disabled={already}
                        aria-label={`${t("addPerson")} ${k.name}`}
                        onClick={() => setPeople((prev) => [...prev.filter((p) => p.name.trim()), blankPerson(k.name, String(k.defaultShare), k.group)])}>
                        ＋ {t("addPerson")}
                      </button>
                    </div>
                  );
                })}
            </div>
          </details>
        )}
        <details className="mb-2 rounded-xl border border-[var(--border)] p-3">
          <summary className="cursor-pointer font-semibold">{t("bulkAddNames")}</summary>
          <p className="mt-1 text-sm text-[var(--dim)]">{t("bulkAddNamesHint")}</p>
          <textarea aria-label={t("bulkAddNames")} className={`${inputCls} mt-2 min-h-28`} value={bulkNames}
            onChange={(e) => setBulkNames(e.target.value)} placeholder={"阿明\n阿珍\n阿強"} />
          <div className="mt-2 flex flex-wrap gap-2">
            <input aria-label={`${t("bulkAddNames")} ${t("group")}`} className="min-w-40 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
              placeholder={`${t("group")} (${t("optional")})`} value={bulkGroup} onChange={(e) => setBulkGroup(e.target.value)} />
            <button type="button" className={btnCls} disabled={parseNames(bulkNames).length === 0} onClick={() => {
              const names = parseNames(bulkNames);
              setPeople((prev) => [...prev.filter((p) => p.name.trim()), ...names.map((n) => blankPerson(n, "1", bulkGroup.trim()))]);
              setBulkNames("");
            }}>{t("addNames")} ({parseNames(bulkNames).length})</button>
          </div>
        </details>
        {people.length > 4 && (
          <input aria-label={t("participantSearch")} className={`${inputCls} mb-2`} placeholder={t("participantSearch")}
            value={peopleSearch} onChange={(e) => setPeopleSearch(e.target.value)} />
        )}
        <div className="space-y-2">
          {people
            .map((p, i) => ({ p, i }))
            .filter(({ p }) => !peopleSearch.trim() || `${p.name} ${p.group}`.toLowerCase().includes(peopleSearch.trim().toLowerCase()))
            .map(({ p, i }) => (
              <div key={p.id} className="rounded-xl border border-[var(--border)] p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input aria-label={`${t("participantName")} ${i + 1}`} className="min-w-36 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                    placeholder={t("participantName")} value={p.name}
                    onChange={(e) => setPeople(people.map((x) => x.id === p.id ? { ...x, name: e.target.value } : x))} />
                  <label className="flex items-center gap-1 text-sm">{t("defaultShare")}
                    <input aria-label={`${p.name || i + 1} ${t("defaultShare")}`} type="number" min="0" step="any"
                      className="w-20 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2" value={p.share}
                      onChange={(e) => setPeople(people.map((x) => x.id === p.id ? { ...x, share: e.target.value } : x))} />
                  </label>
                  <input aria-label={`${p.name || i + 1} ${t("group")}`} className="w-32 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2"
                    placeholder={t("group")} value={p.group}
                    onChange={(e) => setPeople(people.map((x) => x.id === p.id ? { ...x, group: e.target.value } : x))} />
                  <button type="button" className={ghostCls} aria-label={`${t("remove")} ${p.name || i + 1}`} disabled={people.length <= 1}
                    onClick={() => setPeople(people.filter((x) => x.id !== p.id))}>✕</button>
                </div>
                {p.name.trim() && (
                  <details className="mt-1">
                    <summary className="cursor-pointer py-1 text-sm font-medium">{p.name} · {t("participantStatus")} / {t("activePeriod")}</summary>
                    <div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-2">
                      <Field label={t("participantStatus")}>
                        <select aria-label={`${p.name} ${t("participantStatus")}`} className={inputCls} value={p.status}
                          onChange={(e) => setPeople(people.map((x) => x.id === p.id ? { ...x, status: e.target.value as ParticipantStatus } : x))}>
                          {([["confirmed", "statusConfirmed"], ["pending", "statusPending"], ["withdrawn", "statusWithdrawn"], ["joined_late", "statusJoinedLate"], ["left_early", "statusLeftEarly"], ["absent", "statusAbsent"]] as [ParticipantStatus, MsgKey][]).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
                        </select>
                      </Field>
                      <Field label={t("guardian")}>
                        <select aria-label={`${p.name} ${t("guardian")}`} className={inputCls} value={p.guardianId}
                          onChange={(e) => setPeople(people.map((x) => x.id === p.id ? { ...x, guardianId: e.target.value } : x))}>
                          <option value="">—</option>
                          {people.filter((x) => x.id !== p.id && x.name.trim()).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                      </Field>
                      <Field label={t("joinDate")}><input aria-label={`${p.name} ${t("joinDate")}`} type="date" className={inputCls} value={p.joinDate}
                        onChange={(e) => setPeople(people.map((x) => x.id === p.id ? { ...x, joinDate: e.target.value } : x))} /></Field>
                      <Field label={t("leaveDate")}><input aria-label={`${p.name} ${t("leaveDate")}`} type="date" className={inputCls} value={p.leaveDate}
                        onChange={(e) => setPeople(people.map((x) => x.id === p.id ? { ...x, leaveDate: e.target.value } : x))} /></Field>
                    </div>
                    <div className="mt-3">
                      <p className="mb-1 text-sm font-medium text-[var(--dim)]">{p.name} · {t("avatarEmoji")}</p>
                      <div className="flex flex-wrap gap-1.5" role="group" aria-label={`${p.name} ${t("avatarEmoji")}`}>
                        {AVATAR_EMOJIS.map((e) => (
                          <button key={e} type="button" aria-label={`${p.name} ${t("avatarEmoji")} ${e}`} aria-pressed={p.avatarEmoji === e}
                            className={p.avatarEmoji === e ? "rounded-xl bg-[var(--accent)] px-2.5 py-2 text-lg" : ghostCls}
                            onClick={() => setPeople(people.map((x) => x.id === p.id ? { ...x, avatarEmoji: x.avatarEmoji === e ? "" : e } : x))}>{e}</button>
                        ))}
                      </div>
                    </div>
                    <div className="mt-3 rounded-xl border border-[var(--border)] p-3">
                      <p className="font-semibold">{p.name} · {t("paymentInfo")}</p>
                      <p className="mb-2 text-sm text-[var(--dim)]">{t("paymentHint")}</p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {PAYMENT_FIELDS.map((f) => (
                          <Field key={f.key} label={t(f.label)}>
                            <input aria-label={`${p.name} ${t(f.label)}`} className={inputCls} autoComplete="off"
                              value={p.payment[f.key]}
                              onChange={(e) => setPeople(people.map((x) => x.id === p.id ? { ...x, payment: { ...x.payment, [f.key]: e.target.value } } : x))} />
                          </Field>
                        ))}
                      </div>
                    </div>
                  </details>
                )}
              </div>
            ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={ghostCls} onClick={() => setPeople([...people, blankPerson()])}>＋ {t("addPerson")}</button>
          <button type="button" className={ghostCls} onClick={() => setPeople([...people, blankPerson(), blankPerson(), blankPerson(), blankPerson()])}>＋ {t("addFourPeople")}</button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("activityTemplate")}>
          <select aria-label={t("activityTemplate")} className={inputCls} value={template} onChange={(e) => {
            setTemplate(e.target.value);
            const presets: Record<string, string> = { family: "家庭", friends: "朋友", senior: "慢遊・少步行", kids: "親子・早休息", group: "團體", retreat: "退修" };
            if (presets[e.target.value]) setPace(presets[e.target.value] ?? pace);
          }}>
            <option value="">—</option>
            {([["family", "tplFamily"], ["friends", "tplFriends"], ["senior", "tplSenior"], ["kids", "tplKids"], ["group", "tplGroup"], ["retreat", "tplRetreat"]] as [string, MsgKey][]).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
          </select>
        </Field>
        <Field label={t("timezone")}>
          <select aria-label={t("timezone")} className={inputCls} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {["Asia/Hong_Kong", "Asia/Taipei", "Asia/Tokyo", "Asia/Seoul", "Asia/Shanghai", "Asia/Bangkok", "Asia/Singapore", "Europe/London", "Europe/Paris", "America/New_York", "America/Los_Angeles", "Australia/Sydney", "UTC"].map((z) => <option key={z} value={z}>{z}</option>)}
          </select>
        </Field>
      </div>
      <details>
        <summary className="cursor-pointer py-2 font-medium">{t("pace")} / {t("interests")} / {t("mobility")} / {t("diet")} ({t("optional")})</summary>
        <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
          <Field label={t("pace")}><input aria-label={t("pace")} className={inputCls} value={pace} onChange={(e) => setPace(e.target.value)} /></Field>
          <Field label={t("interests")}><input aria-label={t("interests")} className={inputCls} value={interests} onChange={(e) => setInterests(e.target.value)} /></Field>
          <Field label={t("mobility")}><input aria-label={t("mobility")} className={inputCls} value={mobility} onChange={(e) => setMobility(e.target.value)} /></Field>
          <Field label={t("diet")}><input aria-label={t("diet")} className={inputCls} value={diet} onChange={(e) => setDiet(e.target.value)} /></Field>
        </div>
      </details>
      {err && <p role="alert" className="font-medium text-[var(--bad)]">{err}</p>}
      <div className="flex gap-2">
        <button type="button" className={btnCls} onClick={save}>{t("save")}</button>
        <button type="button" className={ghostCls} onClick={onCancel}>{t("cancel")}</button>
      </div>
    </div>
  );
}


export interface CopyActivityOptions {
  name: string; destination: string; startDate: string; endDate: string; currency: string;
  budgetCents: number; perPersonBudgetCents: number;
  selectedSourceIds: string[]; known: KnownPerson[]; newNames: string[];
  copyItinerary: boolean; copyEntries: boolean;
}
function CopyActivityForm({ t, source, knownPeople, onCreate, onCancel }: {
  t: T; source: Activity; knownPeople: KnownPerson[];
  onCreate: (opts: CopyActivityOptions) => void; onCancel: () => void;
}) {
  const [name, setName] = useState(`${source.name} (${t("copy")})`);
  const [destination, setDestination] = useState(source.destination);
  const [startDate, setStartDate] = useState(source.startDate);
  const [endDate, setEndDate] = useState(source.endDate);
  const [currency, setCurrency] = useState(source.currency);
  const [budget, setBudget] = useState(source.budgetCents ? String(source.budgetCents / 100) : "");
  const [perPerson, setPerPerson] = useState(source.perPersonBudgetCents ? String(source.perPersonBudgetCents / 100) : "");
  const [selected, setSelected] = useState<string[]>(source.participants.map((p) => p.id));
  const [selectedKnown, setSelectedKnown] = useState<string[]>([]);
  const [newNames, setNewNames] = useState("");
  const [copyItinerary, setCopyItinerary] = useState(true);
  const [copyEntries, setCopyEntries] = useState(false);
  const [search, setSearch] = useState("");
  const [err, setErr] = useState("");
  const knownKey = (k: KnownPerson) => `${k.name}|${k.group}|${k.source}`;
  const chosenKnown = knownPeople.filter((k) => selectedKnown.includes(knownKey(k)));
  const parsedNew = parseNames(newNames);
  const totalPeople = selected.length + chosenKnown.length + parsedNew.length;
  const q = search.trim().toLowerCase();
  const groups = new Map<string, Participant[]>();
  source.participants
    .filter((p) => !q || `${p.name} ${p.group}`.toLowerCase().includes(q))
    .forEach((p) => {
      const key = p.group?.trim() || t("ungrouped");
      groups.set(key, [...(groups.get(key) ?? []), p]);
    });
  const create = () => {
    if (!name.trim()) { setErr(t("needTitle")); return; }
    if (endDate < startDate) { setErr(`${t("endDate")} < ${t("startDate")}`); return; }
    if (totalPeople === 0) { setErr(t("needParticipant")); return; }
    onCreate({
      name: name.trim(), destination: destination.trim(), startDate, endDate, currency,
      budgetCents: Math.round(num(budget) * 100),
      perPersonBudgetCents: Math.round(num(perPerson) * 100),
      selectedSourceIds: selected, known: chosenKnown, newNames: parsedNew,
      copyItinerary, copyEntries,
    });
  };
  return (
    <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-3">
      <h3 className="font-bold">{t("copyActivity")}: {source.name}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t("activityName")}><input aria-label={t("activityName")} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t("destination")}><input aria-label={t("destination")} className={inputCls} value={destination} onChange={(e) => setDestination(e.target.value)} /></Field>
        <Field label={t("startDate")}><input aria-label={t("startDate")} type="date" className={inputCls} value={startDate} onChange={(e) => setStartDate(e.target.value)} /></Field>
        <Field label={t("endDate")}><input aria-label={t("endDate")} type="date" className={inputCls} value={endDate} onChange={(e) => setEndDate(e.target.value)} /></Field>
        <Field label={t("currency")}>
          <select aria-label={t("currency")} className={inputCls} value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
        <Field label={`${t("budget")} (${currency})`}><input aria-label={t("budget")} type="number" min="0" step="any" className={inputCls} value={budget} onChange={(e) => setBudget(e.target.value)} /></Field>
        <Field label={`${t("perPersonBudget")} (${currency})`}><input aria-label={t("perPersonBudget")} type="number" min="0" step="any" className={inputCls} value={perPerson} onChange={(e) => setPerPerson(e.target.value)} /></Field>
      </div>
      <div>
        <p className="mb-1 font-semibold">{t("copyParticipants")} ({selected.length}/{source.participants.length})</p>
        <div className="mb-2 flex flex-wrap gap-2">
          <button type="button" className={ghostCls} onClick={() => setSelected(source.participants.map((p) => p.id))}>{t("selectAll")}</button>
          <button type="button" className={ghostCls} onClick={() => setSelected([])}>{t("clearSelection")}</button>
        </div>
        {source.participants.length > 4 && (
          <input aria-label={t("participantSearch")} className={`${inputCls} mb-2`} placeholder={t("participantSearch")}
            value={search} onChange={(e) => setSearch(e.target.value)} />
        )}
        <div className="space-y-2">
          {[...groups.entries()].map(([group, people]) => (
            <GroupDetails key={group} title={group} count={people.length}
              defaultOpen={Boolean(q) || source.participants.length <= 8}
              selectLabel={t("selectGroup")}
              onSelect={() => setSelected((prev) => [...new Set([...prev, ...people.map((p) => p.id)])])}>
              {people.map((p) => (
                <label key={p.id} className="flex flex-wrap items-center gap-2">
                  <input type="checkbox" className="h-6 w-6" checked={selected.includes(p.id)}
                    aria-label={`${t("copyParticipants")} ${p.name}`}
                    onChange={(e) => setSelected(e.target.checked ? [...selected, p.id] : selected.filter((x) => x !== p.id))} />
                  <span className="font-medium">{p.name}</span>
                  <span className="text-sm text-[var(--dim)]">{t("defaultShare")} {p.defaultShare}{p.group ? ` · ${p.group}` : ""}</span>
                </label>
              ))}
            </GroupDetails>
          ))}
        </div>
      </div>
      {knownPeople.length > 0 && (
        <details className="rounded-xl border border-[var(--border)] p-3">
          <summary className="cursor-pointer font-semibold">{t("knownPeople")} ({chosenKnown.length})</summary>
          <div className="mt-2 max-h-56 space-y-2 overflow-y-auto">
            {knownPeople.map((k) => (
              <label key={knownKey(k)} className="flex flex-wrap items-center gap-2">
                <input type="checkbox" className="h-6 w-6" checked={selectedKnown.includes(knownKey(k))}
                  aria-label={`${t("knownPeople")} ${k.name}`}
                  onChange={(e) => setSelectedKnown(e.target.checked ? [...selectedKnown, knownKey(k)] : selectedKnown.filter((x) => x !== knownKey(k)))} />
                <span className="font-medium">{k.name}</span>
                <span className="text-sm text-[var(--dim)]">{[k.group, k.source, `${t("defaultShare")} ${k.defaultShare}`].filter(Boolean).join(" · ")}</span>
              </label>
            ))}
          </div>
        </details>
      )}
      <Field label={t("newParticipantNames")}>
        <textarea aria-label={t("newParticipantNames")} className={`${inputCls} min-h-24`} value={newNames}
          onChange={(e) => setNewNames(e.target.value)} placeholder={"阿明\n阿珍"} />
      </Field>
      <p className="num font-semibold">{t("participants")}: {totalPeople}</p>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1 h-6 w-6" checked={copyItinerary} aria-label={t("copyItineraryTemplate")}
          onChange={(e) => setCopyItinerary(e.target.checked)} />
        <span className="font-medium">{t("copyItineraryTemplate")}</span>
      </label>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1 h-6 w-6" checked={copyEntries} aria-label={t("copyEntries")}
          onChange={(e) => setCopyEntries(e.target.checked)} />
        <span><span className="font-medium">{t("copyEntries")}</span>
          <span className="block text-sm text-[var(--dim)]">{t("copyEntriesHint")}</span></span>
      </label>
      {err && <p role="alert" className="font-medium text-[var(--bad)]">{err}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnCls} onClick={create}>{t("createCopy")}</button>
        <button type="button" className={ghostCls} onClick={onCancel}>{t("cancel")}</button>
      </div>
    </div>
  );
}

async function compressImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url;
    });
    const scale = Math.min(1, 1000 / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.72);
  } finally { URL.revokeObjectURL(url); }
}
// ---------------- Entry form ----------------
export interface EntryPreset { kind?: EntryKind; date?: string; title?: string; category?: string; amount?: number; currency?: string; rate?: number; shares?: Record<string, number>; itineraryId?: string; payerId?: string; receiptDataUrl?: string; note?: string }
function EntryForm({ t, activity, mode, initial, preset, recentCombos = [], onSave, onCancel }: {
  t: T; activity: Activity; mode: Mode; initial: Entry | null; preset?: EntryPreset;
  recentCombos?: RecentCombo[];
  onSave: (e: Entry) => void; onCancel: () => void;
}) {
  const order = activity.participants.map((p) => p.id);
  const presetDate = preset?.date ?? activity.startDate;
  const defShares = Object.fromEntries(activity.participants.map((p) => [p.id, String(preset?.shares?.[p.id] ?? (participantActiveOn(p, presetDate) ? p.defaultShare : 0))]));
  const [kind, setKind] = useState<EntryKind>(initial?.kind ?? preset?.kind ?? "expense");
  const [date, setDate] = useState(initial?.date ?? preset?.date ?? (todayStr() >= activity.startDate && todayStr() <= activity.endDate ? todayStr() : activity.startDate));
  const [title, setTitle] = useState(initial?.title ?? preset?.title ?? "");
  const [category, setCategory] = useState(initial?.category ?? preset?.category ?? "food");
  const [amount, setAmount] = useState(initial ? String(initial.origAmount) : preset?.amount ? String(preset.amount) : "");
  const [origCurrency, setOrigCurrency] = useState(initial?.origCurrency ?? preset?.currency ?? activity.currency);
  const [rate, setRate] = useState(String(initial?.rate ?? preset?.rate ?? 1));
  const [method, setMethod] = useState<SplitMethod>(initial?.splitMethod ?? "shares");
  const [shares, setShares] = useState<Record<string, string>>(initial ? Object.fromEntries(order.map((id) => [id, String(initial.shares[id] ?? 0)])) : defShares);
  const [percents, setPercents] = useState<Record<string, string>>(Object.fromEntries(order.map((id) => [id, String(initial?.percents[id] ?? "")])));
  const [fixed, setFixed] = useState<Record<string, string>>(Object.fromEntries(order.map((id) => [id, initial?.fixedCents[id] ? String((initial.fixedCents[id] ?? 0) / 100) : ""])));
  const [adjust, setAdjust] = useState<Record<string, string>>(Object.fromEntries(order.map((id) => [id, initial?.adjustCents[id] ? String((initial.adjustCents[id] ?? 0) / 100) : ""])));
  const firstPayer = initial ? (Object.entries(initial.payers).find(([, v]) => v > 0)?.[0] ?? order[0] ?? "") : (preset?.payerId ?? order[0] ?? "");
  const [payerId, setPayerId] = useState(firstPayer);
  const [holderId, setHolderId] = useState(initial?.holderId || (order[0] ?? ""));
  const [multiPayers, setMultiPayers] = useState<Record<string, string>>(Object.fromEntries(order.map((id) => [id, initial?.payers[id] ? String((initial.payers[id] ?? 0) / 100) : ""])));
  const [note, setNote] = useState(initial?.note ?? preset?.note ?? "");
  const [paymentMethod, setPaymentMethod] = useState(initial?.paymentMethod ?? "cash");
  const [fee, setFee] = useState(initial?.feeAmount ? String(initial.feeAmount) : "");
  const [fxDiff, setFxDiff] = useState(initial?.fxDiffCents ? String(initial.fxDiffCents / 100) : "");
  const [refundable, setRefundable] = useState(initial?.refundable ?? "");
  const [receipt, setReceipt] = useState(initial?.receiptDataUrl ?? preset?.receiptDataUrl ?? "");
  const [visibility, setVisibility] = useState<"shared" | "private">(initial?.visibility ?? "shared");
  const [taxRefundAmt, setTaxRefundAmt] = useState(initial?.taxRefundCents ? String(initial.taxRefundCents / 100) : "");
  const [taxRefundStatus, setTaxRefundStatus] = useState(initial?.taxRefundStatus ?? "");
  const [lines, setLines] = useState<{ label: string; amount: string; who: string[] }[]>(
    (initial?.lines ?? []).map((l) => ({ label: l.label, amount: String(l.amountCents / 100), who: order.filter((id) => (l.shares[id] ?? 0) > 0) })));
  const [extraAmt, setExtraAmt] = useState(initial?.extraCents ? String(initial.extraCents / 100) : "");
  const [included, setIncluded] = useState<string[]>(() => {
    if (initial) {
      const ids = order.filter((id) =>
        (initial.shares[id] ?? 0) > 0 || (initial.percents[id] ?? 0) > 0 ||
        (initial.fixedCents[id] ?? 0) !== 0 || (initial.adjustCents[id] ?? 0) !== 0);
      return ids.length ? ids : order;
    }
    return order.filter((id) => num(defShares[id] ?? "0") > 0);
  });
  const [peopleSearch, setPeopleSearch] = useState("");
  const [bulkShare, setBulkShare] = useState("1");
  const [err, setErr] = useState("");
  const [fxBusy, setFxBusy] = useState(false);
  const [fxMsg, setFxMsg] = useState("");
  const [fxSuggestion, setFxSuggestion] = useState<FxSuggestion | null>(
    initial?.fxSource && initial.fxSource !== "manual"
      ? { rate: initial.rate, source: initial.fxSource, at: initial.fxAt ?? "" } : null);
  const [fxChangeConfirmed, setFxChangeConfirmed] = useState(false);

  const effRate = origCurrency === activity.currency ? 1 : num(rate);
  const amountCents = Math.round((num(amount) + num(fee)) * effRate * 100);
  const temp: Entry = {
    id: initial?.id ?? "tmp", activityId: activity.id, date, kind, title, category,
    amountCents, origAmount: num(amount), origCurrency, rate: effRate,
    splitMethod: method,
    shares: Object.fromEntries(order.map((id) => [id, included.includes(id) ? Math.max(0, num(shares[id] ?? "0")) : 0])),
    percents: Object.fromEntries(order.map((id) => [id, included.includes(id) ? Math.max(0, num(percents[id] ?? "0")) : 0])),
    fixedCents: Object.fromEntries(order.map((id) => [id, included.includes(id) ? Math.round(num(fixed[id] ?? "0") * 100) : 0])),
    adjustCents: Object.fromEntries(order.map((id) => [id, included.includes(id) ? Math.round(num(adjust[id] ?? "0") * 100) : 0])),
    payers: {}, holderId, note, itineraryId: initial?.itineraryId ?? preset?.itineraryId ?? "",
    paymentMethod, feeAmount: num(fee), fxDiffCents: Math.round(num(fxDiff) * 100),
    receiptDataUrl: receipt, refundable, visibility, ownerId: visibility === "private" ? payerId : "",
    lines: lines.filter((l) => l.label.trim() || num(l.amount) !== 0).map((l) => ({
      label: l.label, amountCents: Math.round(num(l.amount) * effRate * 100),
      shares: Object.fromEntries(order.map((id) => [id, l.who.includes(id) ? 1 : 0])),
    })),
    extraCents: Math.round(num(extraAmt) * effRate * 100),
    taxRefundCents: Math.round(num(taxRefundAmt) * 100), taxRefundStatus,
    fxSource: origCurrency === activity.currency ? ""
      : fxSuggestion && Math.abs(num(rate) - fxSuggestion.rate) < 1e-12 ? fxSuggestion.source : "manual",
    fxAt: origCurrency === activity.currency ? ""
      : fxSuggestion && Math.abs(num(rate) - fxSuggestion.rate) < 1e-12 ? fxSuggestion.at : new Date().toISOString(),
    createdAt: initial?.createdAt ?? Date.now(), updatedAt: Date.now(),
  };
  const alloc = allocation(temp, order);
  const allocSum = order.reduce((s, id) => s + (alloc[id] ?? 0), 0);
  const payerCents: Record<string, number> = mode === "advanced"
    ? Object.fromEntries(order.map((id) => [id, Math.round(num(multiPayers[id] ?? "0") * 100)]))
    : { [payerId]: amountCents };
  const payerSum = Object.values(payerCents).reduce((a, b) => a + b, 0);

  const problems: string[] = [];
  if (!title.trim()) problems.push(t("needTitle"));
  if (!(num(amount) > 0) || amountCents <= 0) problems.push(t("needAmount"));
  if (origCurrency !== activity.currency && !(effRate > 0)) problems.push(t("fxRate"));
  if (kind !== "pool") {
    if (included.length === 0) problems.push(t("needParticipant"));
    if (temp.splitMethod === "shares" || temp.splitMethod === "adjust") {
      if (!order.some((id) => (temp.shares[id] ?? 0) > 0)) problems.push(t("needShares"));
    }
    if (temp.splitMethod === "percent") {
      const pct = order.reduce((s, id) => s + (temp.percents[id] ?? 0), 0);
      if (Math.abs(pct - 100) > 0.01) problems.push(`${t("percent")} ${pct} / 100`);
    }
    if (allocSum !== amountCents) problems.push(`${t("sumMismatch")} ${F(amountCents - allocSum, activity.currency)}`);
    if (order.some((id) => (alloc[id] ?? 0) < 0)) problems.push(t("sumMismatch"));
  }
  if (temp.lines.length > 0) {
    const linesSum = temp.lines.reduce((sum, l) => sum + l.amountCents, 0) + temp.extraCents;
    if (linesSum !== amountCents) problems.push(`${t("linesMismatch")} ${F(amountCents - linesSum, activity.currency)}`);
    if (temp.lines.some((l) => !order.some((id) => (l.shares[id] ?? 0) > 0))) problems.push(t("needShares"));
  }
  if (mode === "advanced" && payerSum !== amountCents) problems.push(`${t("needPayerSum")} ${F(amountCents - payerSum, activity.currency)}`);
  const fxRateChanged = Boolean(initial && initial.origCurrency !== activity.currency
    && origCurrency !== activity.currency
    && (origCurrency !== initial.origCurrency || Math.abs(effRate - initial.rate) > 1e-12));
  if (fxRateChanged && !fxChangeConfirmed) problems.push(t("fxChangeConfirm"));

  const save = () => {
    if (problems.length) { setErr(`${problems.join(" ")} ${t("cannotSave")}`); return; }
    onSave({ ...temp, id: initial?.id ?? uid(), title: title.trim(), payers: payerCents, updatedAt: Date.now() });
  };
  const payerLabel = kind === "pool" ? t("contributor") : kind === "refund" ? t("receiver") : t("payer");
  const setRec = (setter: typeof setShares) => (id: string, v: string) => setter((prev) => ({ ...prev, [id]: v }));
  const activeIds = activity.participants.filter((p) => participantActiveOn(p, date)).map((p) => p.id);
  const ensureShares = (ids: string[]) => setShares((prev) => {
    const next = { ...prev };
    ids.forEach((id) => {
      if (num(next[id] ?? "0") <= 0) {
        const p = activity.participants.find((x) => x.id === id);
        next[id] = String(p && p.defaultShare > 0 ? p.defaultShare : 1);
      }
    });
    return next;
  });
  const setSelection = (ids: string[]) => { setIncluded(ids); ensureShares(ids); };
  const addSelection = (ids: string[]) => { setIncluded((prev) => [...new Set([...prev, ...ids])]); ensureShares(ids); };
  const totalShares = order.reduce((s, id) => s + (temp.shares[id] ?? 0), 0);
  const currentRatio = shareRatio(order.map((id) => temp.shares[id] ?? 0));

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2" role="group" aria-label={t("entries")}>
        {(["expense", "pool", "refund"] as EntryKind[]).map((k) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
            className={kind === k ? btnCls : ghostCls}>{t(k === "expense" ? "expense" : k === "pool" ? "pool" : "refund")}</button>
        ))}
      </div>
      {recentCombos.length > 0 && !initial && (
        <div>
          <p className="mb-1 text-sm font-medium text-[var(--dim)]">{t("quickCombos")}</p>
          <div className="flex flex-wrap gap-2">
            {recentCombos.map((combo, i) => (
              <button key={i} type="button" className={ghostCls} onClick={() => {
                setCategory(combo.category);
                setOrigCurrency(combo.currency);
                if (combo.currency === activity.currency) setRate("1");
                setPayerId(combo.payerId);
                setMethod("shares");
                const ids = order.filter((id) => (combo.shares[id] ?? 0) > 0);
                setIncluded(ids);
                setShares(Object.fromEntries(order.map((id) => [id, String(combo.shares[id] ?? 0)])));
              }}>{combo.label}</button>
            ))}
          </div>
        </div>
      )}
      <div>
        <p className="mb-1 text-sm font-medium text-[var(--dim)]">{t("category")}</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("category")}>
          {EXPENSE_CATS.map((c) => (
            <button key={c} type="button" aria-pressed={category === c}
              className={category === c ? btnCls : ghostCls}
              onClick={() => { setCategory(c); if (!title.trim() || EXPENSE_CATS.some((x) => catLabel(t, x) === title.trim())) setTitle(catLabel(t, c)); }}>
              {catLabel(t, c)}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("date")}><input aria-label={t("date")} type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label={t("origCurrency")}>
          <select aria-label={t("origCurrency")} className={inputCls} value={origCurrency}
            onChange={(e) => { setOrigCurrency(e.target.value); setFxSuggestion(null); setFxMsg(""); if (e.target.value === activity.currency) setRate("1"); }}>
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
      </div>
      <div>
        <p className="mb-1 text-sm font-medium text-[var(--dim)]">{t("commonCurrency")}</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("commonCurrency")}>
          {[...new Set([activity.currency, "HKD", "CNY", "JPY", "TWD", "USD"])].map((c) => (
            <button key={c} type="button" aria-pressed={origCurrency === c}
              className={origCurrency === c ? btnCls : ghostCls}
              onClick={() => { setOrigCurrency(c); setFxSuggestion(null); setFxMsg(""); if (c === activity.currency) setRate("1"); }}>{c}</button>
          ))}
        </div>
      </div>
      <Field label={t("title")}><input aria-label={t("title")} className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field label={`${t("amount")} (${origCurrency})`}><input aria-label={t("amount")} type="number" inputMode="decimal" min="0" step="any" autoFocus={!initial} className={`${inputCls} num py-4 text-3xl font-bold`} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      {origCurrency !== activity.currency && (
        <div className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-3">
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
            <Field label={`${t("fxRate")} (1 ${origCurrency} = ? ${activity.currency})`}>
              <input aria-label={t("fxRate")} type="number" min="0" step="any" className={inputCls} value={rate}
                onChange={(e) => { setRate(e.target.value); setFxChangeConfirmed(false); }} />
            </Field>
            <p className="num pb-2 font-semibold">{t("converted")}: {F(amountCents, activity.currency)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={ghostCls} disabled={fxBusy} onClick={() => {
              setFxBusy(true); setFxMsg("");
              void fetchFxSuggestion(origCurrency, activity.currency)
                .then((sug) => { setFxSuggestion(sug); setRate(String(sug.rate)); setFxChangeConfirmed(false); })
                .catch(() => setFxMsg(t("fxFail")))
                .finally(() => setFxBusy(false));
            }}>{fxBusy ? t("fxFetching") : t("fxSuggest")}</button>
            <span className="text-sm text-[var(--dim)]">{t("fxManual")}: {t("fxRate")}</span>
          </div>
          {fxSuggestion && (
            <p className="num text-sm">
              {t("fxSource")}: {fxSuggestion.source} · {t("fxUpdatedAt")}: {fxSuggestion.at}
              {" · "}1 {origCurrency} = {fxSuggestion.rate} {activity.currency}
            </p>
          )}
          {fxMsg && <p role="alert" className="font-medium text-[var(--bad)]">{fxMsg}</p>}
          <p className="text-sm text-[var(--dim)]">{t("fxLocked")}</p>
          {initial && initial.origCurrency !== activity.currency && (
            <p className="num text-sm">
              {t("fxOldNew")}: {initial.rate} → {effRate} · {F(initial.amountCents, activity.currency)} → {F(amountCents, activity.currency)}
              {" "}({amountCents - initial.amountCents >= 0 ? "+" : ""}{F(amountCents - initial.amountCents, activity.currency)})
            </p>
          )}
          {fxRateChanged && (
            <label className="flex items-start gap-2 font-medium">
              <input type="checkbox" className="mt-1 h-6 w-6" checked={fxChangeConfirmed}
                aria-label={t("fxChangeConfirm")} onChange={(e) => setFxChangeConfirmed(e.target.checked)} />
              {t("fxChangeConfirm")}
            </label>
          )}
        </div>
      )}
      {mode === "advanced" ? (
        <div>
          <p className="mb-1 text-sm font-medium text-[var(--dim)]">{payerLabel} · {t("multiPayer")}</p>
          {activity.participants.length > 4 && (
            <input aria-label={`${payerLabel} ${t("participantSearch")}`} className={`${inputCls} mb-2`}
              placeholder={t("participantSearch")} value={peopleSearch} onChange={(e) => setPeopleSearch(e.target.value)} />
          )}
          <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
            {activity.participants
              .filter((p) => !peopleSearch.trim() || `${p.name} ${p.group}`.toLowerCase().includes(peopleSearch.trim().toLowerCase()))
              .map((p) => (
              <div key={p.id} className="flex items-center gap-2">
                <span className="w-24 shrink-0 truncate">{p.name}</span>
                <input aria-label={`${p.name} ${payerLabel}`} type="number" step="any" className={inputCls} value={multiPayers[p.id] ?? ""}
                  onChange={(e) => setRec(setMultiPayers)(p.id, e.target.value)} />
              </div>
            ))}
          </div>
          <p className="num mt-1 text-sm">{F(payerSum, activity.currency)} / {F(amountCents, activity.currency)}</p>
        </div>
      ) : (
        <div>
          <p className="mb-1 text-sm font-medium text-[var(--dim)]">{payerLabel} · {t("quickPayer")}</p>
          <div className="flex max-h-36 flex-wrap gap-2 overflow-y-auto" role="group" aria-label={payerLabel}>
            {activity.participants.map((p) => (
              <button key={p.id} type="button" aria-pressed={payerId === p.id}
                className={`${payerId === p.id ? btnCls : ghostCls} inline-flex items-center gap-2`}
                onClick={() => setPayerId(p.id)}>
                <Avatar person={p} size={24} />{p.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {kind === "pool" && (
        <div>
          <Field label={t("holder")}>
            <select aria-label={t("holder")} className={inputCls} value={holderId} onChange={(e) => setHolderId(e.target.value)}>
              {activity.participants.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <p className="mt-1 text-sm text-[var(--dim)]">{t("holderHint")}</p>
        </div>
      )}
      {kind !== "pool" && (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-3">
          <h3 className="font-bold">{t("thisEntryShares")}</h3>
          <p className="mb-2 text-sm text-[var(--dim)]">{t("thisEntrySharesHint")}</p>
          <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label={t("splitShares")}>
            {([["shares", "splitShares"], ["percent", "splitPercent"], ["fixed", "splitFixed"], ["adjust", "splitAdjust"]] as [SplitMethod, MsgKey][]).map(([m, k]) => (
              <button key={m} type="button" aria-pressed={method === m} onClick={() => setMethod(m)} className={method === m ? btnCls : ghostCls}>{t(k)}</button>
            ))}
          </div>
          <ParticipantPicker
            t={t} participants={activity.participants} search={peopleSearch} setSearch={setPeopleSearch}
            onSelectGroup={addSelection}
            summary={(
              <p className="num rounded-xl bg-[var(--surface)] px-3 py-2 text-sm font-semibold">
                {t("selectedPeople")}: {included.length}/{activity.participants.length}
                {(method === "shares" || method === "adjust") && <> · {t("currentRatio")}: {currentRatio} · {t("totalShares")}: {totalShares}</>}
                {" · "}{kind === "refund" ? t("previewRefund") : t("preview")}: {F(allocSum, activity.currency)} / {F(amountCents, activity.currency)}
              </p>
            )}
            actions={(
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={ghostCls} onClick={() => setSelection(order)}>{t("selectAll")}</button>
                <button type="button" className={ghostCls} onClick={() => setIncluded([])}>{t("clearSelection")}</button>
                <button type="button" className={ghostCls} onClick={() => setSelection(activeIds)}>{t("selectActive")}</button>
                <button type="button" className={ghostCls} onClick={() => {
                  const ids = included.length ? included : activeIds;
                  setIncluded(ids); setMethod("shares");
                  setShares((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, "1"])) }));
                }}>{t("equalShares")}</button>
                <button type="button" className={ghostCls} onClick={() => {
                  setMethod("shares");
                  setShares(Object.fromEntries(activity.participants.map((p) => [p.id, String(activeIds.includes(p.id) ? p.defaultShare : 0)])));
                  setIncluded(activeIds.filter((id) => (activity.participants.find((p) => p.id === id)?.defaultShare ?? 0) > 0));
                }}>{t("useDefaults")}</button>
                <label className="flex items-center gap-1 text-sm">{t("bulkShare")}
                  <input aria-label={t("bulkShare")} type="number" min="0" step="any"
                    className="w-20 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2"
                    value={bulkShare} onChange={(e) => setBulkShare(e.target.value)} />
                </label>
                <button type="button" className={ghostCls} disabled={included.length === 0} onClick={() => {
                  setMethod("shares");
                  setShares((prev) => ({ ...prev, ...Object.fromEntries(included.map((id) => [id, bulkShare])) }));
                }}>{t("applyBulk")}</button>
              </div>
            )}
            renderRow={(p) => {
              const isIn = included.includes(p.id);
              return (
                <div className={`flex flex-wrap items-center gap-2 ${isIn ? "" : "opacity-55"}`}>
                  <label className="flex min-w-32 flex-1 items-center gap-2">
                    <input type="checkbox" className="h-6 w-6" checked={isIn} aria-label={`${p.name} ${t("selectedPeople")}`}
                      onChange={(e) => e.target.checked ? addSelection([p.id]) : setIncluded(included.filter((x) => x !== p.id))} />
                    <span className="font-medium">{p.name}{p.group ? <span className="block text-xs font-normal text-[var(--dim)]">{p.group}</span> : null}</span>
                  </label>
                  {(method === "shares" || method === "adjust") && (
                    <>
                      <button type="button" aria-label={`${p.name} − ${t("share")}`} className={`${ghostCls} min-w-12 text-xl font-bold`}
                        onClick={() => { const v = Math.max(0, num(shares[p.id] ?? "0") - 0.5); if (v > 0) addSelection([p.id]); setRec(setShares)(p.id, String(v)); }}>−</button>
                      <button type="button" aria-label={`${p.name} ＋ ${t("share")}`} className={`${ghostCls} min-w-12 text-xl font-bold`}
                        onClick={() => { addSelection([p.id]); setRec(setShares)(p.id, String(num(shares[p.id] ?? "0") + 0.5)); }}>＋</button>
                      {[0, 0.5, 1, 1.5, 2, 3].map((v) => (
                        <button key={v} type="button" aria-label={`${p.name} ${v} ${t("share")}`}
                          aria-pressed={isIn && num(shares[p.id] ?? "0") === v}
                          className={isIn && num(shares[p.id] ?? "0") === v ? "rounded-lg bg-[var(--accent)] px-3 py-2 font-semibold text-[var(--on-accent)]" : ghostCls}
                          onClick={() => {
                            if (v > 0) addSelection([p.id]);
                            setRec(setShares)(p.id, String(v));
                          }}>{v}</button>
                      ))}
                      <input aria-label={`${p.name} ${t("share")}`} type="number" min="0" step="any"
                        className="w-20 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2"
                        value={shares[p.id] ?? ""} onChange={(e) => {
                          if (num(e.target.value) > 0) addSelection([p.id]);
                          setRec(setShares)(p.id, e.target.value);
                        }} />
                    </>
                  )}
                  {method === "percent" && (
                    <label className="flex items-center gap-1 text-sm">{t("percent")}
                      <input aria-label={`${p.name} ${t("percent")}`} type="number" min="0" step="any"
                        className="w-24 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2"
                        value={percents[p.id] ?? ""} onChange={(e) => {
                          if (num(e.target.value) > 0) addSelection([p.id]);
                          setRec(setPercents)(p.id, e.target.value);
                        }} />
                    </label>
                  )}
                  {method === "fixed" && (
                    <label className="flex items-center gap-1 text-sm">{t("fixedAmt")}
                      <input aria-label={`${p.name} ${t("fixedAmt")}`} type="number" step="any"
                        className="w-28 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2"
                        value={fixed[p.id] ?? ""} onChange={(e) => {
                          if (num(e.target.value) !== 0) addSelection([p.id]);
                          setRec(setFixed)(p.id, e.target.value);
                        }} />
                    </label>
                  )}
                  {method === "adjust" && (
                    <label className="flex items-center gap-1 text-sm">{t("adjustAmt")}
                      <input aria-label={`${p.name} ${t("adjustAmt")}`} type="number" step="any"
                        className="w-28 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2"
                        value={adjust[p.id] ?? ""} onChange={(e) => {
                          if (num(e.target.value) !== 0) addSelection([p.id]);
                          setRec(setAdjust)(p.id, e.target.value);
                        }} />
                    </label>
                  )}
                  <span className="num ml-auto font-bold">{F(alloc[p.id] ?? 0, activity.currency)}</span>
                </div>
              );
            }}
          />
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("payMethod")}>
          <select aria-label={t("payMethod")} className={inputCls} value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
            {([["cash", "methodCash"], ["card", "methodCard"], ["epay", "methodEpay"], ["bank", "methodBank"]] as [string, MsgKey][]).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
          </select>
        </Field>
        <Field label={t("refundPolicy")}>
          <select aria-label={t("refundPolicy")} className={inputCls} value={refundable} onChange={(e) => setRefundable(e.target.value)}>
            <option value="">—</option>
            {([["refundable", "refundable"], ["nonrefundable", "nonrefundable"], ["partial", "partialRefund"], ["pending_refund", "pendingRefund"]] as [string, MsgKey][]).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
          </select>
        </Field>
      </div>
      {mode === "advanced" && (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("fee")}><input aria-label={t("fee")} type="number" min="0" step="any" className={inputCls} value={fee} onChange={(e) => setFee(e.target.value)} /></Field>
          {kind === "refund" && <Field label={t("fxDiff")}><input aria-label={t("fxDiff")} type="number" step="any" className={inputCls} value={fxDiff} onChange={(e) => setFxDiff(e.target.value)} /></Field>}
        </div>
      )}
      <Field label={t("visibility")}>
        <select aria-label={t("visibility")} className={inputCls} value={visibility} onChange={(e) => setVisibility(e.target.value as "shared" | "private")}>
          <option value="shared">{t("sharedExpense")}</option>
          <option value="private">{t("privateExpense")}</option>
        </select>
      </Field>
      {mode === "advanced" && kind === "expense" && (
        <details>
          <summary className="cursor-pointer py-2 font-medium">{t("receiptLines")}</summary>
          <div className="space-y-3 pt-2">
            {lines.map((l, i) => (
              <div key={i} className="rounded-xl border border-[var(--border)] p-3">
                <div className="flex gap-2">
                  <input aria-label={`${t("lineLabel")} ${i + 1}`} className={inputCls} placeholder={t("lineLabel")} value={l.label}
                    onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, label: e.target.value } : x))} />
                  <input aria-label={`${t("lineAmount")} ${i + 1}`} type="number" step="any" className="w-28 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2" value={l.amount}
                    onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} />
                  <button type="button" className={ghostCls} aria-label={`${t("remove")} ${l.label || i + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>
                </div>
                <div className="mt-2 flex max-h-44 flex-wrap gap-2 overflow-y-auto">
                  {activity.participants
                    .filter((pp) => !peopleSearch.trim() || `${pp.name} ${pp.group}`.toLowerCase().includes(peopleSearch.trim().toLowerCase()))
                    .map((pp) => (
                    <label key={pp.id} className="flex items-center gap-1 text-sm">
                      <input type="checkbox" className="h-5 w-5" checked={l.who.includes(pp.id)} aria-label={`${l.label || i + 1} ${pp.name}`}
                        onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, who: e.target.checked ? [...x.who, pp.id] : x.who.filter((y) => y !== pp.id) } : x))} />
                      {pp.name}
                    </label>
                  ))}
                </div>
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={ghostCls} onClick={() => setLines([...lines, { label: "", amount: "", who: included.length ? included : order }])}>＋ {t("addLine")}</button>
              <button type="button" className={ghostCls} onClick={() => setLines(dateRange(activity.startDate, activity.endDate).map((d) => ({ label: d, amount: "", who: activity.participants.filter((pp) => participantActiveOn(pp, d)).map((pp) => pp.id) })))}>{t("lodgingNights")}</button>
            </div>
            <Field label={t("extraAmount")}><input aria-label={t("extraAmount")} type="number" step="any" className={inputCls} value={extraAmt} onChange={(e) => setExtraAmt(e.target.value)} /></Field>
          </div>
        </details>
      )}
      {mode === "advanced" && (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("taxAmount")}><input aria-label={t("taxAmount")} type="number" min="0" step="any" className={inputCls} value={taxRefundAmt} onChange={(e) => setTaxRefundAmt(e.target.value)} /></Field>
          <Field label={t("taxRefund")}>
            <select aria-label={t("taxRefund")} className={inputCls} value={taxRefundStatus} onChange={(e) => setTaxRefundStatus(e.target.value)}>
              <option value="">—</option>
              {([["expected", "taxExpected"], ["applied", "taxApplied"], ["received", "taxReceived"]] as [string, MsgKey][]).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
            </select>
          </Field>
        </div>
      )}
      <div>
        <p className="mb-1 text-sm font-medium text-[var(--dim)]">{t("receipt")}</p>
        {receipt ? (
          <div className="space-y-2">
            <img src={receipt} alt={t("receipt")} className="max-h-64 rounded-xl border border-[var(--border)]" />
            <button type="button" className={ghostCls} onClick={() => setReceipt("")}>{t("removeReceipt")}</button>
          </div>
        ) : (
          <input aria-label={t("attachReceipt")} type="file" accept="image/*" className={inputCls} onChange={(e) => {
            const f = e.target.files?.[0]; if (!f) return;
            void compressImage(f).then(setReceipt);
          }} />
        )}
      </div>
      <Field label={`${t("note")} (${t("optional")})`}><input aria-label={t("note")} className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {problems.length > 0 && <p role="alert" className="font-medium text-[var(--bad)]">{problems.join(" ")}</p>}
      {err && <p role="alert" className="font-medium text-[var(--bad)]">{err}</p>}
      <div className="sticky bottom-2 z-10 flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2 shadow-lg">
        <span className="num min-w-0 flex-1 px-2 font-bold">{F(amountCents, activity.currency)}
          {kind !== "pool" && <span className="block text-sm font-semibold text-[var(--dim)]">{t("preview")}: {F(allocSum, activity.currency)} · {included.length}/{activity.participants.length} {t("participants")}</span>}
        </span>
        <button type="button" className={`${btnCls} min-h-14 px-6 text-lg`} disabled={problems.length > 0} onClick={save}>{t("save")}</button>
        <button type="button" className={ghostCls} onClick={onCancel}>{t("cancel")}</button>
      </div>
    </div>
  );
}

// ---------------- Itinerary form ----------------
function ItineraryForm({ t, activity, mode, initial, defaultDate, onSave, onCancel }: {
  t: T; activity: Activity; mode: Mode; initial: ItineraryItem | null; defaultDate: string;
  onSave: (it: ItineraryItem) => void; onCancel: () => void;
}) {
  const [date, setDate] = useState(initial?.date ?? defaultDate);
  const [startTime, setStartTime] = useState(initial?.startTime ?? "09:00");
  const [endTime, setEndTime] = useState(initial?.endTime ?? "10:00");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [category, setCategory] = useState(initial?.category ?? "sight");
  const [place, setPlace] = useState(initial?.place ?? "");
  const [transport, setTransport] = useState(initial?.transport ?? "");
  const [duration, setDuration] = useState(initial?.duration ?? "");
  const [who, setWho] = useState<string[]>(() => {
    if (initial?.participantIds.length) return initial.participantIds;
    if (initial) return activity.participants.filter((p) => (initial.shares[p.id] ?? 0) > 0).map((p) => p.id);
    return activity.participants.filter((p) => participantActiveOn(p, defaultDate) && p.defaultShare > 0).map((p) => p.id);
  });
  const [estAmount, setEstAmount] = useState(initial ? String(initial.estAmount || "") : "");
  const [estCurrency, setEstCurrency] = useState(initial?.estCurrency ?? activity.currency);
  const [estRate, setEstRate] = useState(String(initial?.estRate ?? 1));
  const [estPayerId, setEstPayerId] = useState(initial?.estPayerId || (activity.participants[0]?.id ?? ""));
  const [shares, setShares] = useState<Record<string, string>>(Object.fromEntries(activity.participants.map((p) => [
    p.id, String(initial?.shares[p.id] ?? (participantActiveOn(p, defaultDate) ? p.defaultShare : 0)),
  ])));
  const [peopleSearch, setPeopleSearch] = useState("");
  const [bulkShare, setBulkShare] = useState("1");
  const [bookingRef, setBookingRef] = useState(initial?.bookingRef ?? "");
  const [link, setLink] = useState(initial?.link ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [planBTitle, setPlanBTitle] = useState(initial?.planBTitle ?? "");
  const [planBPlace, setPlanBPlace] = useState(initial?.planBPlace ?? "");
  const [planBNote, setPlanBNote] = useState(initial?.planBNote ?? "");
  const [err, setErr] = useState("");
  const order = activity.participants.map((p) => p.id);
  const activeIds = activity.participants.filter((p) => participantActiveOn(p, date)).map((p) => p.id);
  const estCentsNow = Math.round(num(estAmount) * (estCurrency === activity.currency ? 1 : (num(estRate) || 1)) * 100);
  const estAlloc = allocate(estCentsNow, Object.fromEntries(order.map((id) => [id, who.includes(id) ? Math.max(0, num(shares[id] ?? "0")) : 0])), order);
  const totalShares = order.reduce((sum, id) => sum + (who.includes(id) ? Math.max(0, num(shares[id] ?? "0")) : 0), 0);
  const ensureShares = (ids: string[]) => setShares((prev) => {
    const next = { ...prev };
    ids.forEach((id) => {
      if (num(next[id] ?? "0") <= 0) {
        const person = activity.participants.find((x) => x.id === id);
        next[id] = String(person && person.defaultShare > 0 ? person.defaultShare : 1);
      }
    });
    return next;
  });
  const setSelection = (ids: string[]) => { setWho(ids); ensureShares(ids); };
  const addSelection = (ids: string[]) => { setWho((prev) => [...new Set([...prev, ...ids])]); ensureShares(ids); };
  const save = () => {
    if (!title.trim()) { setErr(t("needTitle")); return; }
    if (num(estAmount) > 0 && (who.length === 0 || totalShares <= 0)) { setErr(t("needShares")); return; }
    const now = Date.now();
    onSave({
      id: initial?.id ?? uid(), activityId: activity.id, date, startTime, endTime,
      title: title.trim(), category, place, transport, duration, participantIds: who,
      estAmount: num(estAmount), estCurrency, estRate: estCurrency === activity.currency ? 1 : (num(estRate) || 1),
      estPayerId, shares: Object.fromEntries(activity.participants.map((p) => [p.id, who.includes(p.id) ? Math.max(0, num(shares[p.id] ?? "0")) : 0])),
      bookingRef, link, note, done: initial?.done ?? false, sort: initial?.sort ?? now,
      linkedEntryId: initial?.linkedEntryId ?? "", status: initial?.status ?? "planned",
      planBTitle, planBPlace, planBNote, usingPlanB: initial?.usingPlanB ?? false,
      verifyNote: initial?.verifyNote ?? "",
      createdAt: initial?.createdAt ?? now, updatedAt: now,
    });
  };
  return (
    <div className="space-y-3">
      {initial?.linkedEntryId && <p role="alert" className="rounded-xl bg-[var(--surface2)] p-3 font-medium">{t("linkedWarn")}</p>}
      <Field label={t("title")}><input aria-label={t("title")} className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label={t("date")}><input aria-label={t("date")} type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label={t("startTime")}><input aria-label={t("startTime")} type="time" className={inputCls} value={startTime} onChange={(e) => setStartTime(e.target.value)} /></Field>
        <Field label={t("endTime")}><input aria-label={t("endTime")} type="time" className={inputCls} value={endTime} onChange={(e) => setEndTime(e.target.value)} /></Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("category")}>
          <select aria-label={t("category")} className={inputCls} value={category} onChange={(e) => setCategory(e.target.value)}>
            {ITIN_CATS.map((c) => <option key={c} value={c}>{catLabel(t, c)}</option>)}
          </select>
        </Field>
        <Field label={t("transport")}><input aria-label={t("transport")} className={inputCls} value={transport} onChange={(e) => setTransport(e.target.value)} /></Field>
      </div>
      <Field label={t("place")}><input aria-label={t("place")} className={inputCls} value={place} onChange={(e) => setPlace(e.target.value)} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("duration")}><input aria-label={t("duration")} className={inputCls} value={duration} onChange={(e) => setDuration(e.target.value)} /></Field>
        <Field label={`${t("estCost")} (${estCurrency})`}><input aria-label={t("estCost")} type="number" min="0" step="any" className={inputCls} value={estAmount} onChange={(e) => setEstAmount(e.target.value)} /></Field>
      </div>
      {mode === "advanced" && (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("origCurrency")}>
            <select aria-label={t("origCurrency")} className={inputCls} value={estCurrency} onChange={(e) => setEstCurrency(e.target.value)}>
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          {estCurrency !== activity.currency && <Field label={t("fxRate")}><input aria-label={t("fxRate")} type="number" min="0" step="any" className={inputCls} value={estRate} onChange={(e) => setEstRate(e.target.value)} /></Field>}
        </div>
      )}
      <Field label={t("estPayer")}>
        <select aria-label={t("estPayer")} className={inputCls} value={estPayerId} onChange={(e) => setEstPayerId(e.target.value)}>
          {activity.participants.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface2)] p-3">
        <h3 className="font-bold">{t("thisItemShares")}</h3>
        <p className="mb-2 text-sm text-[var(--dim)]">{t("thisItemSharesHint")}</p>
        <ParticipantPicker
          t={t} participants={activity.participants} search={peopleSearch} setSearch={setPeopleSearch}
          onSelectGroup={addSelection}
          summary={(
            <p className="num rounded-xl bg-[var(--surface)] px-3 py-2 text-sm font-semibold">
              {t("selectedPeople")}: {who.length}/{activity.participants.length} · {t("currentRatio")}: {shareRatio(order.map((id) => who.includes(id) ? Math.max(0, num(shares[id] ?? "0")) : 0))}
              {" · "}{t("totalShares")}: {totalShares} · {t("estCost")}: {F(estCentsNow, activity.currency)}
            </p>
          )}
          actions={(
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={ghostCls} onClick={() => setSelection(order)}>{t("selectAll")}</button>
              <button type="button" className={ghostCls} onClick={() => setWho([])}>{t("clearSelection")}</button>
              <button type="button" className={ghostCls} onClick={() => setSelection(activeIds)}>{t("selectActive")}</button>
              <button type="button" className={ghostCls} onClick={() => {
                const ids = who.length ? who : activeIds;
                setWho(ids);
                setShares((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, "1"])) }));
              }}>{t("equalShares")}</button>
              <button type="button" className={ghostCls} onClick={() => {
                setShares(Object.fromEntries(activity.participants.map((p) => [p.id, String(activeIds.includes(p.id) ? p.defaultShare : 0)])));
                setWho(activeIds.filter((id) => (activity.participants.find((p) => p.id === id)?.defaultShare ?? 0) > 0));
              }}>{t("useDefaults")}</button>
              <label className="flex items-center gap-1 text-sm">{t("bulkShare")}
                <input aria-label={t("bulkShare")} type="number" min="0" step="any"
                  className="w-20 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2"
                  value={bulkShare} onChange={(e) => setBulkShare(e.target.value)} />
              </label>
              <button type="button" className={ghostCls} disabled={who.length === 0} onClick={() =>
                setShares((prev) => ({ ...prev, ...Object.fromEntries(who.map((id) => [id, bulkShare])) }))}>{t("applyBulk")}</button>
            </div>
          )}
          renderRow={(p) => {
            const isIn = who.includes(p.id);
            return (
              <div className={`flex flex-wrap items-center gap-2 ${isIn ? "" : "opacity-55"}`}>
                <label className="flex min-w-32 flex-1 items-center gap-2">
                  <input type="checkbox" className="h-6 w-6" checked={isIn} aria-label={`${p.name} ${t("selectedPeople")}`}
                    onChange={(e) => e.target.checked ? addSelection([p.id]) : setWho(who.filter((x) => x !== p.id))} />
                  <span className="font-medium">{p.name}{p.group ? <span className="block text-xs font-normal text-[var(--dim)]">{p.group}</span> : null}</span>
                </label>
                {[0, 0.5, 1, 1.5, 2, 3].map((v) => (
                  <button key={v} type="button" aria-label={`${p.name} ${v} ${t("share")}`}
                    aria-pressed={isIn && num(shares[p.id] ?? "0") === v}
                    className={isIn && num(shares[p.id] ?? "0") === v ? "rounded-lg bg-[var(--accent)] px-3 py-2 font-semibold text-[var(--on-accent)]" : ghostCls}
                    onClick={() => {
                      if (v > 0) addSelection([p.id]);
                      setShares((prev) => ({ ...prev, [p.id]: String(v) }));
                    }}>{v}</button>
                ))}
                <input aria-label={`${p.name} ${t("share")}`} type="number" min="0" step="any"
                  className="w-20 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2"
                  value={shares[p.id] ?? ""} onChange={(e) => {
                    if (num(e.target.value) > 0) addSelection([p.id]);
                    setShares((prev) => ({ ...prev, [p.id]: e.target.value }));
                  }} />
                <span className="num ml-auto font-bold">{F(estAlloc[p.id] ?? 0, activity.currency)}</span>
              </div>
            );
          }}
        />
      </div>
      <Field label={t("bookingRef")}><input aria-label={t("bookingRef")} className={inputCls} value={bookingRef} onChange={(e) => setBookingRef(e.target.value)} /></Field>
      <Field label={`${t("bookingRef")} URL`}><input aria-label={`${t("bookingRef")} URL`} className={inputCls} value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" /></Field>
      <Field label={`${t("note")} (${t("optional")})`}><input aria-label={t("note")} className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <details>
        <summary className="cursor-pointer py-2 font-medium">{t("planB")}</summary>
        <div className="space-y-3 pt-2">
          <Field label={t("planBTitle")}><input aria-label={t("planBTitle")} className={inputCls} value={planBTitle} onChange={(e) => setPlanBTitle(e.target.value)} /></Field>
          <Field label={`${t("planB")} ${t("place")}`}><input aria-label={`${t("planB")} ${t("place")}`} className={inputCls} value={planBPlace} onChange={(e) => setPlanBPlace(e.target.value)} /></Field>
          <Field label={`${t("planB")} ${t("note")}`}><input aria-label={`${t("planB")} ${t("note")}`} className={inputCls} value={planBNote} onChange={(e) => setPlanBNote(e.target.value)} /></Field>
        </div>
      </details>
      {err && <p role="alert" className="font-medium text-[var(--bad)]">{err}</p>}
      <div className="flex gap-2">
        <button type="button" className={btnCls} onClick={save}>{t("save")}</button>
        <button type="button" className={ghostCls} onClick={onCancel}>{t("cancel")}</button>
      </div>
    </div>
  );
}

// ---------------- AI planner panel ----------------
function AiPanel({ t, activity, items, slots, onAccept }: {
  t: T; activity: Activity; items: ItineraryItem[]; slots: AiSlot[];
  onAccept: (drafts: DraftItem[]) => void;
}) {
  const [slotIdx, setSlotIdx] = useState(0);
  const [stayArea, setStayArea] = useState("");
  const [dailyHours, setDailyHours] = useState("09:00-21:00");
  const [ageGroups, setAgeGroups] = useState("");
  const [transportPref, setTransportPref] = useState("");
  const [mustGo, setMustGo] = useState("");
  const [avoid, setAvoid] = useState("");
  const [booked, setBooked] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [draft, setDraft] = useState<(DraftItem & { accept: boolean })[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const slot = slots[slotIdx] ?? slots[0];
  const ready = slot ? slotReady(slot) : false;

  const buildPrompt = () => {
    const lines = [
      `Destination: ${activity.destination || "(not set)"}`,
      `Dates: ${activity.startDate} to ${activity.endDate}`,
      `Daily available hours: ${dailyHours}`,
      `Stay area: ${stayArea || "-"}`,
      `Travellers: ${activity.participants.length} people; age groups: ${ageGroups || "-"}`,
      `Participant status (do not schedule withdrawn people after their leave date, or anyone outside their participation period): ${activity.participants.map((p) => `${p.status}${p.joinDate ? ` from ${p.joinDate}` : ""}${p.leaveDate ? ` until ${p.leaveDate}` : ""}`).join("; ")}`,
      `Budget total: ${activity.budgetCents ? F(activity.budgetCents, activity.currency) : "-"}; per person: ${activity.perPersonBudgetCents ? F(activity.perPersonBudgetCents, activity.currency) : "-"}`,
      `Interests: ${activity.interests || "-"}; pace: ${activity.pace || "-"}`,
      `Transport preference: ${transportPref || "-"}`,
      `Mobility needs: ${activity.mobility || "-"}; dietary needs: ${activity.diet || "-"}`,
      `Must visit: ${mustGo || "-"}; avoid: ${avoid || "-"}`,
      `Already booked: ${booked || "-"}`,
      `Currency for estimates: ${activity.currency}`,
    ];
    if (reason) {
      lines.push(`Situation change: ${reason}. Replan the remaining itinerary below accordingly, keeping booked items.`);
      lines.push("Current itinerary (titles/times only):");
      items.filter((i) => i.status !== "cancelled").forEach((i) => lines.push(`- ${i.date} ${i.startTime}-${i.endTime} ${i.title} @ ${i.place}`));
    }
    lines.push("Produce a day-by-day draft. Mark opening hours, ticket prices and transport times as to-verify in verifyNote; do not claim they are verified.");
    return lines.join("\n");
  };
  const errText = (e: unknown) => {
    if (e instanceof AiError) {
      if (e.kind === "auth") return t("aiAuthFail");
      if (e.kind === "quota") return t("aiQuota");
      if (e.kind === "format") return t("aiBadFormat");
      if (e.kind === "aborted") return t("cancelGen");
      return `${t("aiConnFail")} (${e.message})`;
    }
    return t("aiConnFail");
  };
  const run = async () => {
    if (!slot || !preview) return;
    setBusy(true); setMsg("");
    const ctl = new AbortController(); abortRef.current = ctl;
    try {
      const items2 = await generateDraft(slot, preview, activity.startDate, activity.endDate, ctl.signal);
      setDraft(items2.map((d) => ({ ...d, accept: true })));
      setPreview(null);
    } catch (e) { setMsg(errText(e)); }
    finally { setBusy(false); abortRef.current = null; }
  };
  const draftTotal = draft?.filter((d) => d.accept).reduce((s, d) => s + Math.round(d.estAmount * 100), 0) ?? 0;
  const overlaps = draft ? findOverlaps(draft.filter((d) => d.accept)) : [];

  return (
    <div className="space-y-3">
      <p className="text-sm text-[var(--dim)]">{t("aiItinHint")}</p>
      {!slots.some(slotReady) && <p className="rounded-xl bg-[var(--surface2)] p-3 font-medium">{t("noKeyHint")}</p>}
      <Field label={t("provider")}>
        <select aria-label={t("provider")} className={inputCls} value={slotIdx} onChange={(e) => setSlotIdx(Number(e.target.value))}>
          {slots.map((s, i) => <option key={i} value={i}>{s.name || `${t("aiKeySlot")} ${i + 1}`}{slotReady(s) ? "" : ` (${t("aiNotEnabled")})`}</option>)}
        </select>
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t("stayArea")}><input aria-label={t("stayArea")} className={inputCls} value={stayArea} onChange={(e) => setStayArea(e.target.value)} /></Field>
        <Field label={t("dailyHours")}><input aria-label={t("dailyHours")} className={inputCls} value={dailyHours} onChange={(e) => setDailyHours(e.target.value)} /></Field>
        <Field label={t("ageGroups")}><input aria-label={t("ageGroups")} className={inputCls} value={ageGroups} onChange={(e) => setAgeGroups(e.target.value)} /></Field>
        <Field label={t("transportPref")}><input aria-label={t("transportPref")} className={inputCls} value={transportPref} onChange={(e) => setTransportPref(e.target.value)} /></Field>
        <Field label={t("mustGo")}><input aria-label={t("mustGo")} className={inputCls} value={mustGo} onChange={(e) => setMustGo(e.target.value)} /></Field>
        <Field label={t("avoidPlaces")}><input aria-label={t("avoidPlaces")} className={inputCls} value={avoid} onChange={(e) => setAvoid(e.target.value)} /></Field>
        <Field label={t("bookedItems")}><input aria-label={t("bookedItems")} className={inputCls} value={booked} onChange={(e) => setBooked(e.target.value)} /></Field>
      </div>
      <div>
        <p className="mb-1 text-sm font-medium text-[var(--dim)]">{t("replan")}</p>
        <div className="flex flex-wrap gap-2">
          {([["", "aiGen"], ["rain", "replanRain"], ["delay", "replanDelay"], ["too tired", "replanTired"], ["cheaper", "replanCheaper"]] as [string, MsgKey][]).map(([r, k]) => (
            <button key={k} type="button" aria-pressed={reason === r} className={reason === r ? btnCls : ghostCls} onClick={() => setReason(r)}>{t(k)}</button>
          ))}
        </div>
      </div>
      {!preview && !draft && (
        <button type="button" className={btnCls} disabled={!ready} onClick={() => setPreview(buildPrompt())}>{t("aiGen")}</button>
      )}
      {preview && (
        <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3">
          <p className="font-semibold">{t("sendPreview")}</p>
          <p className="text-sm">{slot?.name} · {slot?.baseUrl} · {slot?.model}</p>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-sm">{preview}</pre>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnCls} disabled={busy} onClick={() => void run()}>{busy ? t("generating") : t("confirmSend")}</button>
            {busy && <button type="button" className={ghostCls} onClick={() => abortRef.current?.abort()}>{t("cancelGen")}</button>}
            <button type="button" className={ghostCls} disabled={busy} onClick={() => setPreview(null)}>{t("cancel")}</button>
          </div>
        </div>
      )}
      {msg && <p role="alert" className="font-medium text-[var(--bad)]">{msg}</p>}
      {draft && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-bold">{t("aiDraft")}</h3>
            <button type="button" className={ghostCls} onClick={() => setDraft(draft.map((d) => ({ ...d, accept: true })))}>{t("selectAll")}</button>
          </div>
          <p className="num text-sm">{t("budgetCheck")}: {F(draftTotal, activity.currency)}{activity.budgetCents ? ` / ${F(activity.budgetCents, activity.currency)}` : ""}</p>
          {overlaps.length > 0 && <p role="alert" className="font-medium text-[var(--bad)]">{t("overlapWarn")} {overlaps.join("; ")}</p>}
          {draft.map((d, i) => (
            <div key={i} className="rounded-xl border border-[var(--border)] p-3">
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1 h-6 w-6" checked={d.accept} aria-label={`${t("acceptSelected")} ${d.title}`}
                  onChange={(e) => setDraft(draft.map((x, j) => j === i ? { ...x, accept: e.target.checked } : x))} />
                <span className="min-w-0 flex-1">
                  <span className="num text-sm text-[var(--dim)]">{d.date} {d.startTime}–{d.endTime} · {catLabel(t, d.category)}</span>
                  <input aria-label={`${t("title")} ${i + 1}`} className={`${inputCls} mt-1`} value={d.title}
                    onChange={(e) => setDraft(draft.map((x, j) => j === i ? { ...x, title: e.target.value } : x))} />
                  <span className="mt-1 block text-sm">{d.place}{d.transport ? ` · ${d.transport}` : ""}{d.duration ? ` · ${d.duration}` : ""}</span>
                  {d.note && <span className="block text-sm text-[var(--dim)]">{d.note}</span>}
                  {d.shareSuggestion && <span className="block text-sm text-[var(--dim)]">{t("share")}: {d.shareSuggestion}</span>}
                  <span className="mt-1 block text-sm font-medium text-[var(--bad)]">{t("verifyNeeded")}: {d.verifyNote || "—"}</span>
                  {d.place && <a className="mt-1 inline-block py-1 font-medium text-[var(--accent-strong)] underline" target="_blank" rel="noreferrer"
                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(d.place)}`}>{t("mapSearch")}</a>}
                </span>
                <input aria-label={`${d.title} ${t("estCost")}`} type="number" min="0" step="any" className="w-24 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2"
                  value={d.estAmount || ""} onChange={(e) => setDraft(draft.map((x, j) => j === i ? { ...x, estAmount: num(e.target.value) } : x))} />
              </label>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnCls} disabled={!draft.some((d) => d.accept)}
              onClick={() => { onAccept(draft.filter((d) => d.accept)); setDraft(null); }}>{t("acceptSelected")}</button>
            <button type="button" className={ghostCls} onClick={() => setDraft(null)}>{t("discardDraft")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function speak(text: string) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-HK";
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch { /* TTS unavailable */ }
}
function hkTime(date: string, time: string, tz: string): string {
  if (!tz || tz === "Asia/Hong_Kong") return "";
  try {
    // Interpret date+time in destination tz, render in Hong Kong time.
    const asUtc = new Date(`${date}T${time}:00Z`);
    const inTz = new Date(asUtc.toLocaleString("en-US", { timeZone: tz }));
    const utc = new Date(asUtc.toLocaleString("en-US", { timeZone: "UTC" }));
    const instant = new Date(asUtc.getTime() + (utc.getTime() - inTz.getTime()));
    return instant.toLocaleString("zh-HK", { timeZone: "Asia/Hong_Kong", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  } catch { return ""; }
}
// ---------------- Repayment form ----------------
export interface RepayPreset {
  fromId: string; toId: string; amountCents: number;
  settlementKey: string; settlementView: "fewest" | "pairwise" | "manual"; settlementLabel: string;
}
function RepayForm({ t, activity, preset, onSave, onCancel }: {
  t: T; activity: Activity; preset?: RepayPreset | null;
  onSave: (r: Repayment) => void; onCancel: () => void;
}) {
  const [fromId, setFromId] = useState(preset?.fromId ?? activity.participants[0]?.id ?? "");
  const [toId, setToId] = useState(preset?.toId ?? activity.participants[1]?.id ?? activity.participants[0]?.id ?? "");
  const [amount, setAmount] = useState(preset ? String(preset.amountCents / 100) : "");
  const [date, setDate] = useState(todayStr());
  const [method, setMethod] = useState("epay");
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [err, setErr] = useState("");
  return (
    <div className="mb-3 space-y-3 rounded-xl bg-[var(--surface2)] p-3">
      {preset && (
        <p className="num font-semibold">
          {t("settlementLinked")}: {preset.settlementLabel} · {t("remainingAmount")} {F(preset.amountCents, activity.currency)}
          <span className="block text-sm font-normal text-[var(--dim)]">{t("partialNote")}</span>
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("fromPerson")}>
          <select aria-label={t("fromPerson")} className={inputCls} value={fromId} onChange={(e) => setFromId(e.target.value)}>
            {activity.participants.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Field label={t("toPerson")}>
          <select aria-label={t("toPerson")} className={inputCls} value={toId} onChange={(e) => setToId(e.target.value)}>
            {activity.participants.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Field label={`${t("amount")} (${activity.currency})`}><input aria-label={t("amount")} type="number" min="0" step="any" className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label={t("date")}><input aria-label={t("date")} type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label={t("payMethod")}>
          <select aria-label={t("payMethod")} className={inputCls} value={method} onChange={(e) => setMethod(e.target.value)}>
            {([["cash", "methodCash"], ["card", "methodCard"], ["epay", "methodEpay"], ["bank", "methodBank"]] as [string, MsgKey][]).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
          </select>
        </Field>
        <Field label={t("note")}><input aria-label={t("note")} className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" className="h-6 w-6" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> {t("confirmed")}
      </label>
      {err && <p role="alert" className="font-medium text-[var(--bad)]">{err}</p>}
      <div className="flex gap-2">
        <button type="button" className={btnCls} onClick={() => {
          if (!(num(amount) > 0) || fromId === toId) { setErr(t("needAmount")); return; }
          const now = Date.now();
          onSave({
            id: uid(), activityId: activity.id, fromId, toId, amountCents: Math.round(num(amount) * 100),
            date, method, note, confirmed, voided: false,
            settlementKey: preset?.settlementKey ?? `manual:${fromId}->${toId}`,
            settlementView: preset?.settlementView ?? "manual",
            settlementLabel: preset?.settlementLabel ?? "",
            createdAt: now, updatedAt: now,
          });
        }}>{t("save")}</button>
        <button type="button" className={ghostCls} onClick={onCancel}>{t("cancel")}</button>
      </div>
    </div>
  );
}

/** Batch FX change: preview every affected entry's difference and apply
 *  only to ticked entries after explicit confirmation. Locked report
 *  snapshots are never recalculated. */
function FxBatch({ t, activity, entries, onApply }: {
  t: T; activity: Activity; entries: Entry[];
  onApply: (updates: { entry: Entry; newRate: number; source: string }[]) => void;
}) {
  const foreign = entries.filter((e) => e.origCurrency !== activity.currency);
  const currencies = [...new Set(foreign.map((e) => e.origCurrency))];
  const [currency, setCurrency] = useState("");
  const activeCurrency = currency || currencies[0] || "";
  const [newRate, setNewRate] = useState("");
  const [selected, setSelected] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [source, setSource] = useState("manual");
  const affected = foreign.filter((e) => e.origCurrency === activeCurrency);
  const chosen = selected ?? affected.map((e) => e.id);
  const rate = num(newRate);
  const newCents = (e: Entry) => Math.round((e.origAmount + (e.feeAmount ?? 0)) * rate * 100);
  const totalDiff = affected.filter((e) => chosen.includes(e.id))
    .reduce((sum, e) => sum + (rate > 0 ? newCents(e) - e.amountCents : 0), 0);
  if (foreign.length === 0) return null;
  return (
    <details className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm">
      <summary className="cursor-pointer text-lg font-bold">{t("fxBatch")}</summary>
      <div className="mt-3 space-y-3">
        <p className="text-sm text-[var(--dim)]">{t("fxLocked")}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("origCurrency")}>
            <select aria-label={`${t("fxBatch")} ${t("origCurrency")}`} className={inputCls} value={activeCurrency}
              onChange={(e) => { setCurrency(e.target.value); setSelected(null); setNewRate(""); setSource("manual"); }}>
              {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <Field label={`${t("fxNewRate")} (1 ${activeCurrency} = ? ${activity.currency})`}>
            <input aria-label={t("fxNewRate")} type="number" min="0" step="any" className={inputCls} value={newRate}
              onChange={(e) => { setNewRate(e.target.value); setSource("manual"); }} />
          </Field>
        </div>
        <button type="button" className={ghostCls} disabled={busy || !activeCurrency} onClick={() => {
          setBusy(true); setMsg("");
          void fetchFxSuggestion(activeCurrency, activity.currency)
            .then((sug) => { setNewRate(String(sug.rate)); setSource(sug.source); setMsg(`${t("fxSource")}: ${sug.source} · ${t("fxUpdatedAt")}: ${sug.at}`); })
            .catch(() => setMsg(t("fxFail")))
            .finally(() => setBusy(false));
        }}>{busy ? t("fxFetching") : t("fxSuggest")}</button>
        {msg && <p role="status" className="num text-sm font-medium">{msg}</p>}
        <div>
          <p className="mb-1 font-semibold">{t("fxBatchPreview")} ({chosen.length}/{affected.length})</p>
          <ul className="num max-h-72 space-y-2 overflow-y-auto pr-1">
            {affected.map((e) => (
              <li key={e.id}>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1 h-6 w-6 shrink-0" checked={chosen.includes(e.id)}
                    aria-label={`${t("fxBatch")} ${e.title}`}
                    onChange={(ev) => setSelected(ev.target.checked ? [...chosen, e.id] : chosen.filter((x) => x !== e.id))} />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words">{e.date} {e.title} · {e.origCurrency} {e.origAmount} × {e.rate}{e.fxSource ? ` (${e.fxSource === "manual" ? t("fxManual") : e.fxSource})` : ""}</span>
                    <span className="block font-semibold">
                      {F(e.amountCents, activity.currency)}
                      {rate > 0 && <> → {F(newCents(e), activity.currency)} ({newCents(e) - e.amountCents >= 0 ? "+" : ""}{F(newCents(e) - e.amountCents)})</>}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {rate > 0 && <p className="num mt-2 font-bold">{t("fxDiffTotal")}: {totalDiff >= 0 ? "+" : ""}{F(totalDiff, activity.currency)}</p>}
        </div>
        <button type="button" className={btnCls} disabled={!(rate > 0) || chosen.length === 0}
          onClick={() => onApply(affected.filter((e) => chosen.includes(e.id)).map((entry) => ({ entry, newRate: rate, source })))}>
          {t("fxApplyBatch")} ({chosen.length})
        </button>
      </div>
    </details>
  );
}

function PassCompare({ t, currency }: { t: T; currency: string }) {
  const [rides, setRides] = useState("10");
  const [single, setSingle] = useState("");
  const [pass, setPass] = useState("");
  const singleTotal = num(rides) * num(single);
  const passTotal = num(pass);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-3">
        <Field label={t("rides")}><input aria-label={t("rides")} type="number" min="0" className={inputCls} value={rides} onChange={(e) => setRides(e.target.value)} /></Field>
        <Field label={t("singlePrice")}><input aria-label={t("singlePrice")} type="number" min="0" step="any" className={inputCls} value={single} onChange={(e) => setSingle(e.target.value)} /></Field>
        <Field label={t("passPrice")}><input aria-label={t("passPrice")} type="number" min="0" step="any" className={inputCls} value={pass} onChange={(e) => setPass(e.target.value)} /></Field>
      </div>
      {singleTotal > 0 && passTotal > 0 && (
        <p className="num font-semibold">
          {F(Math.round(singleTotal * 100), currency)} vs {F(Math.round(passTotal * 100), currency)} — {passTotal < singleTotal ? t("passCheaper") : t("singleCheaper")}
          {" "}({F(Math.round(Math.abs(singleTotal - passTotal) * 100), currency)})
        </p>
      )}
      <p className="text-sm text-[var(--dim)]">{t("priceSourceNote")}</p>
    </div>
  );
}
// ---------------- PIN + CSV import ----------------
const PIN_KEY = "cotrip-ledger-pin-hash";
async function pinHash(pin: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`cotrip:${pin}`));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function PinSettings({ t }: { t: T }) {
  const [pin, setPin] = useState("");
  const [msg, setMsg] = useState("");
  const has = Boolean(localStorage.getItem(PIN_KEY));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input aria-label={t("pinLock")} type="password" inputMode="numeric" className="w-36 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2" value={pin} onChange={(e) => setPin(e.target.value)} />
      <button type="button" className={ghostCls} disabled={pin.length < 4} onClick={() => { void pinHash(pin).then((h) => { localStorage.setItem(PIN_KEY, h); setPin(""); setMsg(t("setPin")); }); }}>{t("setPin")}</button>
      {has && <button type="button" className={ghostCls} onClick={() => { localStorage.removeItem(PIN_KEY); setMsg(t("clearPin")); }}>{t("clearPin")}</button>}
      {msg && <span role="status" className="text-sm font-medium">{msg}</span>}
    </div>
  );
}
function CsvImport({ t, activity, onImport }: {
  t: T; activity: Activity | undefined; onImport: (entries: Entry[]) => void;
}) {
  const [rows, setRows] = useState<{ line: number; entry?: Entry; error?: string; raw: string }[]>([]);
  if (!activity) return <p className="text-[var(--dim)]">{t("noData")}</p>;
  const parse = async (f: File) => {
    const text = await f.text();
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
    const splitCsv = (line: string) => line.split(",").map((c) => c.trim().replace(/^"|"$/g, "").replaceAll('""', '"'));
    const header = splitCsv(lines[0] ?? "").map((h) => h.toLowerCase());
    const idx = (names: string[]) => header.findIndex((h) => names.some((n) => h.includes(n)));
    const di = idx(["date", "日期"]), ti = idx(["title", "item", "項目", "項目"]), ai = idx(["amount", "金額", "金额"]), pi = idx(["payer", "付款"]), ci = idx(["category", "分類", "分类"]);
    const out: typeof rows = [];
    lines.slice(1).forEach((line, k) => {
      const cells = splitCsv(line);
      const date = di >= 0 ? cells[di] ?? "" : cells[0] ?? "";
      const title = ti >= 0 ? cells[ti] ?? "" : cells[1] ?? "";
      const amount = parseFloat(ai >= 0 ? cells[ai] ?? "" : cells[2] ?? "");
      const payerName = pi >= 0 ? cells[pi] ?? "" : "";
      const category = ci >= 0 && EXPENSE_CATS.includes(cells[ci] ?? "") ? cells[ci] ?? "other" : "other";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !title || !(amount > 0)) {
        out.push({ line: k + 2, raw: line, error: `${date} ${title} ${amount}` });
        return;
      }
      const payer = activity.participants.find((p) => p.name === payerName) ?? activity.participants[0];
      const amountCents = Math.round(amount * 100);
      const now = Date.now();
      out.push({
        line: k + 2, raw: line,
        entry: {
          id: uid(), activityId: activity.id, date, kind: "expense", title, category,
          amountCents, origAmount: amount, origCurrency: activity.currency, rate: 1,
          splitMethod: "shares",
          shares: Object.fromEntries(activity.participants.map((p) => [p.id, participantActiveOn(p, date) ? p.defaultShare : 0])),
          percents: {}, fixedCents: {}, adjustCents: {},
          payers: payer ? { [payer.id]: amountCents } : {}, holderId: "", note: "CSV",
          itineraryId: "", paymentMethod: "cash", feeAmount: 0, fxDiffCents: 0, receiptDataUrl: "",
          refundable: "", visibility: "shared", ownerId: "", lines: [], extraCents: 0,
          taxRefundCents: 0, taxRefundStatus: "", createdAt: now, updatedAt: now,
        },
      });
    });
    setRows(out);
  };
  const valid = rows.filter((r) => r.entry);
  const errors = rows.filter((r) => r.error);
  return (
    <div className="space-y-2">
      <p className="text-sm text-[var(--dim)]">CSV: date,title,amount,payer,category</p>
      <input aria-label={t("csvImport")} type="file" accept=".csv,text/csv" className={inputCls}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void parse(f); e.target.value = ""; }} />
      {rows.length > 0 && (
        <div className="rounded-xl bg-[var(--surface2)] p-3">
          <p className="font-semibold">{t("csvPreview")}: {valid.length} ✓ / {errors.length} ✕</p>
          <ul className="num max-h-40 overflow-auto text-sm">
            {valid.slice(0, 20).map((r) => <li key={r.line}>{r.entry?.date} {r.entry?.title} {F(r.entry?.amountCents ?? 0, activity.currency)}</li>)}
          </ul>
          {errors.length > 0 && <>
            <p className="mt-2 font-semibold text-[var(--bad)]">{t("csvErrors")}</p>
            <ul className="max-h-32 overflow-auto text-sm">{errors.map((r) => <li key={r.line}>#{r.line}: {r.raw}</li>)}</ul>
          </>}
          <button type="button" className={`${btnCls} mt-2`} disabled={valid.length === 0}
            onClick={() => { onImport(valid.map((r) => r.entry).filter((e): e is Entry => Boolean(e))); setRows([]); }}>{t("csvImportBtn")}</button>
        </div>
      )}
    </div>
  );
}
// ---------------- Main app ----------------
type Tab = "overview" | "itinerary" | "entries" | "report" | "settings";
const TEMPLATES: { key: MsgKey; category: string; start: string; end: string }[] = [
  { key: "tpl_flight", category: "transport", start: "08:00", end: "11:00" },
  { key: "tpl_hotel", category: "stay", start: "15:00", end: "15:30" },
  { key: "tpl_meal", category: "food", start: "12:30", end: "13:30" },
  { key: "tpl_sight", category: "sight", start: "10:00", end: "12:00" },
  { key: "tpl_shop", category: "shopping", start: "16:00", end: "18:00" },
  { key: "tpl_rest", category: "rest", start: "21:00", end: "22:00" },
];
const shiftTime = (time: string, mins: number) => {
  const [h = 0, m = 0] = time.split(":").map(Number);
  const total = h * 60 + m + mins;
  const hh = Math.floor(total / 60), mm = total % 60;
  return { text: `${String(((hh % 24) + 24) % 24).padStart(2, "0")}:${String(((mm % 60) + 60) % 60).padStart(2, "0")}`, overflow: total >= 1440 || total < 0 };
};

/** Itinerary poster: preview + options, generated on-device as PNG pages. */
function PosterPanel({ t, lang, activity, items, days, setNotice }: {
  t: T; lang: Lang; activity: Activity; items: ItineraryItem[]; days: string[];
  setNotice: (s: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(activity.name);
  const [subtitle, setSubtitle] = useState(activity.destination);
  const [footer, setFooter] = useState(() => t("posterDefaultFooter"));
  const [template, setTemplate] = useState<PosterTemplate>("warm");
  const [size, setSize] = useState<PosterSize>("portrait");
  const [showTime, setShowTime] = useState(true);
  const [showTransport, setShowTransport] = useState(true);
  const [showCost, setShowCost] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [showPlanB, setShowPlanB] = useState(false);
  const allDates = useMemo(
    () => [...new Set([...days, ...items.map((i) => i.date)])].sort(),
    [days, items],
  );
  const [selected, setSelected] = useState<string[]>(() => {
    const withItems = days.filter((d) =>
      items.some((i) => i.date === d && i.status !== "cancelled" && i.status !== "skipped"));
    return withItems.length ? withItems : days;
  });
  const [blobs, setBlobs] = useState<Blob[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");

  useEffect(() => {
    if (!open || selected.length === 0) { setBlobs([]); setBusy(false); return; }
    let cancelled = false;
    setBusy(true);
    const timer = setTimeout(() => {
      renderPoster(activity, items, [...selected].sort(), {
        title, subtitle, footerNote: footer, template, size,
        showTime, showTransport, showCost, showPeople, showPlanB, lang,
        labels: {
          day: (n) => (lang === "en" ? `Day ${n}` : `第${n}日`),
          continued: t("posterContinued"), planB: "Plan B",
          place: t("posterPlace"), transport: t("posterTransport"), estCost: t("estCost"),
          people: t("participants"), noItems: t("posterNoItems"), brand: BRAND,
          category: (c) => catLabel(t, c),
        },
        onProgress: (p, total) => { if (!cancelled) setProgress(`${p} / ${total}`); },
      }).then((b) => { if (!cancelled) { setBlobs(b); setBusy(false); } })
        .catch(() => { if (!cancelled) { setBusy(false); setNotice(t("posterNoItems")); } });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open, activity, items, selected, title, subtitle, footer, template, size,
    showTime, showTransport, showCost, showPeople, showPlanB, lang, t, setNotice]);

  const urls = useMemo(() => blobs.map((b) => URL.createObjectURL(b)), [blobs]);
  useEffect(() => () => { urls.forEach((u) => URL.revokeObjectURL(u)); }, [urls]);

  const fileName = (page: number) => {
    const safe = activity.name.replace(/[/\\:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "") || "trip";
    const suffix = blobs.length > 1 ? `-${page + 1}of${blobs.length}` : "";
    return `${safe}-${activity.startDate}-poster${suffix}.png`;
  };
  const shareAll = async () => {
    const files = blobs.map((b, i) => new File([b], fileName(i), { type: "image/png" }));
    const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
    if (nav.canShare?.({ files }) && navigator.share) {
      try { await navigator.share({ files, title: activity.name }); return; } catch { /* fall through */ }
    }
    blobs.forEach((b, i) => setTimeout(() => downloadBlob(b, fileName(i)), i * 400));
    setNotice(t("download"));
  };
  const toggleCls = "flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2";
  const toggle = (label: string, value: boolean, set: (v: boolean) => void) => (
    <label className={toggleCls}>
      <input type="checkbox" className="h-6 w-6 shrink-0" checked={value}
        onChange={(e) => set(e.target.checked)} aria-label={label} />
      <span>{label}</span>
    </label>
  );
  const templates: { key: PosterTemplate; label: MsgKey; swatch: string }[] = [
    { key: "warm", label: "posterTplWarm", swatch: "linear-gradient(135deg,#0e5a63 0 45%,#ffd678 45% 70%,#fff3d6 70%)" },
    { key: "sky", label: "posterTplSky", swatch: "linear-gradient(135deg,#1d7fc4 0 45%,#bfe3f7 45% 75%,#ffffff 75%)" },
    { key: "contrast", label: "posterTplContrast", swatch: "linear-gradient(135deg,#ffd400 0 45%,#000000 45% 55%,#ffffff 55%)" },
  ];
  const sizes: { key: PosterSize; label: MsgKey }[] = [
    { key: "portrait", label: "posterSizePortrait" },
    { key: "square", label: "posterSizeSquare" },
    { key: "a4", label: "posterSizeA4" },
  ];
  return (
    <Section title={t("poster")} action={
      <button type="button" className={open ? ghostCls : btnCls} aria-expanded={open}
        onClick={() => setOpen(!open)}>
        {open ? t("closePoster") : `🖼 ${t("exportPoster")}`}
      </button>
    }>
      <p className="text-sm text-[var(--dim)]">{t("posterHint")}</p>
      {open && (
        <div className="mt-3 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("posterTitle")}>
              <input aria-label={t("posterTitle")} className={inputCls} maxLength={60}
                value={title} onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field label={t("posterSubtitle")}>
              <input aria-label={t("posterSubtitle")} className={inputCls} maxLength={60}
                value={subtitle} onChange={(e) => setSubtitle(e.target.value)} />
            </Field>
          </div>
          <Field label={t("posterFooterNote")}>
            <input aria-label={t("posterFooterNote")} className={inputCls} maxLength={100}
              value={footer} onChange={(e) => setFooter(e.target.value)} />
          </Field>
          <div>
            <p className="mb-2 text-sm font-medium text-[var(--dim)]">{t("posterTemplate")}</p>
            <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label={t("posterTemplate")}>
              {templates.map((tpl) => (
                <button key={tpl.key} type="button" aria-pressed={template === tpl.key}
                  className={`flex min-h-12 items-center gap-2 rounded-xl border px-3 py-2 text-left ${template === tpl.key ? "border-[var(--accent)] font-bold ring-2 ring-[var(--accent)]" : "border-[var(--border)] bg-[var(--surface)]"}`}
                  onClick={() => setTemplate(tpl.key)}>
                  <span aria-hidden="true" className="h-8 w-8 shrink-0 rounded-lg border border-[var(--border)]" style={{ background: tpl.swatch }} />
                  {t(tpl.label)}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm font-medium text-[var(--dim)]">{t("posterSize")}</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t("posterSize")}>
              {sizes.map((sz) => (
                <button key={sz.key} type="button" aria-pressed={size === sz.key}
                  className={size === sz.key ? btnCls : ghostCls} onClick={() => setSize(sz.key)}>
                  {t(sz.label)}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm font-medium text-[var(--dim)]">{t("posterDays")}</p>
            <div className="flex flex-wrap gap-2">
              {allDates.map((d) => (
                <label key={d} className={toggleCls}>
                  <input type="checkbox" className="h-6 w-6 shrink-0" checked={selected.includes(d)}
                    aria-label={`${t("posterDays")} ${d}`}
                    onChange={(e) => setSelected(e.target.checked
                      ? [...selected, d].sort()
                      : selected.filter((x) => x !== d))} />
                  <span className="num">{shortDate(d, lang)}</span>
                </label>
              ))}
            </div>
            {selected.length === 0 && <p role="alert" className="mt-2 font-medium text-[var(--bad)]">{t("posterNoDays")}</p>}
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {toggle(t("showTime"), showTime, setShowTime)}
            {toggle(t("showTransport"), showTransport, setShowTransport)}
            {toggle(t("showCost"), showCost, setShowCost)}
            {toggle(t("showPeople"), showPeople, setShowPeople)}
            {toggle(t("showPlanB"), showPlanB, setShowPlanB)}
          </div>
          <p className="text-sm text-[var(--dim)]">{t("posterPrivacy")}</p>
          <div>
            <p className="mb-2 text-sm font-medium text-[var(--dim)]">{t("posterPreview")}</p>
            {busy && (
              <p aria-live="polite" className="mb-2 font-medium">
                {t("generatingPoster")}{progress ? ` ${progress}` : ""}
              </p>
            )}
            {blobs.length > 0 && (
              <>
                <div className={`grid gap-4 ${blobs.length > 1 ? "md:grid-cols-2" : ""}`}>
                  {urls.map((url, i) => (
                    <figure key={url} className="mx-auto w-full max-w-xl">
                      <img src={url} alt={`${t("posterPreview")} ${i + 1} / ${blobs.length}`}
                        className="h-auto w-full rounded-2xl border border-[var(--border)] shadow" />
                      <figcaption className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="num font-medium">
                          {lang === "en"
                            ? `${t("posterPage")} ${i + 1} ${t("posterPageOf")} ${blobs.length}`
                            : `${t("posterPage")}${i + 1}${t("posterPageOf")}${blobs.length}${t("posterPageSuffix")}`}
                        </span>
                        <button type="button" className={btnCls}
                          onClick={() => { const b = blobs[i]; if (b) downloadBlob(b, fileName(i)); }}>
                          {t("downloadPoster")}
                        </button>
                        <button type="button" className={ghostCls}
                          onClick={() => {
                            const b = blobs[i]; if (!b) return;
                            void shareOrDownload(b, fileName(i)).then((r) => {
                              if (r === "downloaded") setNotice(t("download"));
                            });
                          }}>
                          {t("sharePoster")}
                        </button>
                      </figcaption>
                    </figure>
                  ))}
                </div>
                {blobs.length > 1 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className={btnCls} onClick={() => void shareAll()}>
                      {t("shareAllPosters")} ({blobs.length})
                    </button>
                    <button type="button" className={ghostCls}
                      onClick={() => blobs.forEach((b, i) => setTimeout(() => downloadBlob(b, fileName(i)), i * 400))}>
                      {t("downloadAllPosters")} ({blobs.length})
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </Section>
  );
}

export function App() {
  const [store, setStore] = useState<Store>(loadStore);
  const [tab, setTab] = useState<Tab>("overview");
  const [slots, setSlots] = useState<AiSlot[]>(loadSlots);
  const [notice, setNotice] = useState("");
  const [activityForm, setActivityForm] = useState<"new" | "edit" | null>(null);
  const [entryForm, setEntryForm] = useState<{ initial: Entry | null; preset?: EntryPreset } | null>(null);
  const [itinForm, setItinForm] = useState<{ initial: ItineraryItem | null; date: string } | null>(null);
  const [dayFilter, setDayFilter] = useState<string>("all");
  const [personId, setPersonId] = useState("");
  const [printView, setPrintView] = useState(false);
  const [importData, setImportData] = useState<{ data: Store; exportedAt: string } | null>(null);
  const [shiftFor, setShiftFor] = useState<string>("");
  const [shiftMins, setShiftMins] = useState("30");
  const [testMsg, setTestMsg] = useState<Record<number, string>>({});
  const [confirmState, setConfirmState] = useState<{ msg: string; action: () => void; label?: string } | null>(null);
  const askConfirm = (msg: string, action: () => void, label?: string) => setConfirmState({ msg, action, label });
  const [backupPw, setBackupPw] = useState("");
  const [pendingEncrypted, setPendingEncrypted] = useState<string | null>(null);
  const [repayPreset, setRepayPreset] = useState<RepayPreset | null | undefined>(undefined);
  const [settlementView, setSettlementView] = useState<"fewest" | "pairwise">("fewest");
  const [includePaymentExport, setIncludePaymentExport] = useState(false);
  const [includePaymentCopy, setIncludePaymentCopy] = useState(false);
  const [revealedPayments, setRevealedPayments] = useState<string[]>([]);
  const [viewOnlyBackup, setViewOnlyBackup] = useState<Store | null>(null);
  const [aiEntryText, setAiEntryText] = useState("");
  const [aiEntryBusy, setAiEntryBusy] = useState(false);
  const [locked, setLocked] = useState(() => Boolean(localStorage.getItem(PIN_KEY)));
  const [pinInput, setPinInput] = useState("");
  const [pinErr, setPinErr] = useState("");
  const [exitSel, setExitSel] = useState<{ pid: string; date: string; reason: string; policy: string; substitute: string; customShare: string } | null>(null);
  const [copySourceId, setCopySourceId] = useState("");
  const [meByActivity, setMeByActivity] = useState<Record<string, string>>(() => { try { return JSON.parse(localStorage.getItem("cotrip-me") ?? "{}") as Record<string, string>; } catch { return {}; } });
  const [reportView, setReportView] = useState<"grid" | "cards">("grid");
  const [peopleSearch, setPeopleSearch] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // View-only import: never persist the imported store over local data.
    if (viewOnlyBackup) return;
    try { localStorage.setItem(LS_KEY, JSON.stringify(store)); } catch { /* full */ }
  }, [store, viewOnlyBackup]);
  useEffect(() => { saveSlots(slots); }, [slots]);

  const { settings } = store;
  const t = useMemo(() => makeT(settings.lang), [settings.lang]);
  const activity = store.activities.find((a) => a.id === store.activeId) ?? store.activities.find((a) => !a.archived) ?? store.activities[0];
  const entries = useMemo(() => activity ? store.entries.filter((e) => e.activityId === activity.id) : [], [store.entries, activity]);
  const items = useMemo(() => activity ? store.itinerary.filter((i) => i.activityId === activity.id) : [], [store.itinerary, activity]);
  const days = activity ? dateRange(activity.startDate, activity.endDate) : [];
  const repayments = useMemo(() => activity ? store.repayments.filter((r) => r.activityId === activity.id) : [], [store.repayments, activity]);
  const sharedEntries = useMemo(() => entries.filter((e) => e.visibility !== "private"), [entries]);
  const tot = activity ? totals(activity, sharedEntries, repayments) : {};
  MASK_AMOUNTS = settings.hideAmounts;
  const me = activity?.participants.find((pp) => pp.id === meByActivity[activity.id]) ?? activity?.participants[0];
  const setMe = (id: string) => { if (!activity) return; const next = { ...meByActivity, [activity.id]: id }; setMeByActivity(next); try { localStorage.setItem("cotrip-me", JSON.stringify(next)); } catch { /* ignore */ } };
  const nameOf = (id: string) => activity?.participants.find((p) => p.id === id)?.name ?? id;
  const setSettings = (patch: Partial<Store["settings"]>) => setStore((s) => ({ ...s, settings: { ...s.settings, ...patch } }));

  const pushHistory = (s: Store, actId: string, summary: string): Store => ({
    ...s,
    history: [{ id: uid(), activityId: actId, at: Date.now(), summary, snapshot: s.itinerary.filter((i) => i.activityId === actId) }, ...s.history].slice(0, 100),
  });
  const mutateItinerary = (summary: string, fn: (list: ItineraryItem[]) => ItineraryItem[]) => {
    if (!activity) return;
    setStore((s) => {
      const withHist = pushHistory(s, activity.id, summary);
      const others = withHist.itinerary.filter((i) => i.activityId !== activity.id);
      const mine = fn(withHist.itinerary.filter((i) => i.activityId === activity.id));
      return { ...withHist, itinerary: [...others, ...mine] };
    });
  };
  const saveActivity = (a: Activity) => {
    setStore((s) => ({
      ...s, activeId: a.id,
      activities: s.activities.some((x) => x.id === a.id) ? s.activities.map((x) => x.id === a.id ? a : x) : [...s.activities, a],
    }));
    setActivityForm(null);
  };
  const knownPeopleFor = (excludeActivityId?: string): KnownPerson[] => {
    const byName = new Map<string, KnownPerson & { at: number }>();
    store.activities
      .filter((a) => a.id !== excludeActivityId && !a.isDemo)
      .forEach((a) => a.participants.forEach((person) => {
        const key = person.name.trim().toLowerCase();
        const cur = byName.get(key);
        if (!cur || a.updatedAt > cur.at) {
          byName.set(key, {
            name: person.name, defaultShare: person.defaultShare,
            group: person.group ?? "", source: a.name, at: a.updatedAt,
          });
        }
      }));
    return [...byName.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ name, defaultShare, group, source }) => ({ name, defaultShare, group, source }));
  };
  const createCopiedActivity = (source: Activity, opts: CopyActivityOptions) => {
    const now = Date.now();
    const newActivityId = uid();
    const participantMap = new Map<string, string>();
    const participants: Participant[] = [];
    source.participants
      .filter((person) => opts.selectedSourceIds.includes(person.id))
      .forEach((person) => {
        const id = uid();
        participantMap.set(person.id, id);
        participants.push({
          ...person, id, status: "confirmed", joinDate: "", leaveDate: "", exitReason: "",
          guardianId: "", payment: emptyPayment(),
        });
      });
    // Restore guardian links only when the guardian was copied too.
    source.participants.forEach((person) => {
      const copied = participants.find((x) => x.id === participantMap.get(person.id));
      const guardian = person.guardianId ? participantMap.get(person.guardianId) : undefined;
      if (copied && guardian) copied.guardianId = guardian;
    });
    opts.known.forEach((k) => participants.push({
      id: uid(), name: k.name, defaultShare: k.defaultShare, status: "confirmed",
      joinDate: "", leaveDate: "", exitReason: "", group: k.group, guardianId: "",
    }));
    opts.newNames.forEach((name) => participants.push({
      id: uid(), name, defaultShare: 1, status: "confirmed",
      joinDate: "", leaveDate: "", exitReason: "", group: "", guardianId: "",
    }));
    const dayOffset = Math.round(
      (new Date(`${opts.startDate}T00:00:00`).getTime() - new Date(`${source.startDate}T00:00:00`).getTime()) / 86400000,
    );
    const shiftDate = (date: string) => {
      const d = new Date(`${date}T00:00:00`);
      d.setDate(d.getDate() + dayOffset);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    const remapRecord = <V,>(record: Record<string, V>): Record<string, V> =>
      Object.fromEntries(Object.entries(record)
        .filter(([id]) => participantMap.has(id))
        .map(([id, value]) => [participantMap.get(id) ?? id, value]));
    const itineraryMap = new Map<string, string>();
    const copiedItinerary: ItineraryItem[] = opts.copyItinerary
      ? store.itinerary.filter((i) => i.activityId === source.id).map((i) => {
          const id = uid();
          itineraryMap.set(i.id, id);
          return {
            ...i, id, activityId: newActivityId, date: shiftDate(i.date),
            participantIds: i.participantIds.map((id2) => participantMap.get(id2)).filter((id2): id2 is string => Boolean(id2)),
            shares: remapRecord(i.shares),
            estPayerId: participantMap.get(i.estPayerId) ?? participants[0]?.id ?? "",
            bookingRef: "", link: "", linkedEntryId: "", done: false, status: "planned" as const,
            createdAt: now, updatedAt: now,
          };
        })
      : [];
    const copiedEntries: Entry[] = opts.copyEntries
      ? store.entries.filter((e) => e.activityId === source.id).map((e) => ({
          ...e, id: uid(), activityId: newActivityId, date: shiftDate(e.date),
          shares: remapRecord(e.shares), percents: remapRecord(e.percents),
          fixedCents: remapRecord(e.fixedCents), adjustCents: remapRecord(e.adjustCents),
          payers: remapRecord(e.payers),
          holderId: participantMap.get(e.holderId) ?? "",
          ownerId: participantMap.get(e.ownerId) ?? "",
          itineraryId: itineraryMap.get(e.itineraryId) ?? "",
          lines: e.lines.map((line) => ({ ...line, shares: remapRecord(line.shares) })),
          createdAt: now, updatedAt: now,
        }))
      : [];
    const copied: Activity = {
      ...source, id: newActivityId, name: opts.name, destination: opts.destination,
      startDate: opts.startDate, endDate: opts.endDate, currency: opts.currency,
      budgetCents: opts.budgetCents, perPersonBudgetCents: opts.perPersonBudgetCents,
      participants, archived: false, foreignCash: "", isDemo: false, hidden: false,
      lastBackupAt: 0, createdAt: now, updatedAt: now,
    };
    setStore((s) => ({
      ...s, activeId: copied.id,
      activities: [...s.activities, copied],
      itinerary: [...s.itinerary, ...copiedItinerary],
      entries: [...s.entries, ...copiedEntries],
    }));
    setCopySourceId("");
    setTab("overview");
    setNotice(`${t("createCopy")}: ${copied.name} · ${participants.length} ${t("participants")}`);
  };
  const saveEntry = (e: Entry) => {
    setStore((s) => ({
      ...s,
      activities: s.activities.map((a) => a.id === e.activityId ? { ...a, updatedAt: Date.now() } : a),
      entries: s.entries.some((x) => x.id === e.id) ? s.entries.map((x) => x.id === e.id ? e : x) : [...s.entries, e],
      itinerary: e.itineraryId ? s.itinerary.map((i) => i.id === e.itineraryId ? { ...i, linkedEntryId: e.id, updatedAt: Date.now() } : i) : s.itinerary,
    }));
    setEntryForm(null);
  };
  const saveItin = (it: ItineraryItem) => {
    mutateItinerary(`${t("save")}: ${it.title}`, (list) =>
      list.some((x) => x.id === it.id) ? list.map((x) => x.id === it.id ? it : x) : [...list, it]);
    setItinForm(null);
  };

  // derived numbers
  const actualTotal = sharedEntries.filter((e) => e.kind === "expense").reduce((s, e) => s + e.amountCents, 0);
  const activeItems = items.filter((i) => i.status !== "cancelled" && i.status !== "skipped");
  const estTotal = activeItems.reduce((s, i) => s + estCents(i), 0);
  const estUnconverted = activeItems.filter((i) => !i.linkedEntryId).reduce((s, i) => s + estCents(i), 0);
  const today = todayStr();
  const todayItems = activeItems.filter((i) => i.date === today).sort((a, b) => a.startTime.localeCompare(b.startTime));
  const todayExpense = sharedEntries.filter((e) => e.date === today && e.kind === "expense").reduce((s, e) => s + e.amountCents, 0);
  // Estimated burden follows each itinerary item's own participants/shares,
  // never one activity-wide ratio applied to the total.
  const perPersonEst: Record<string, number> = {};
  if (activity) {
    const order = activity.participants.map((p) => p.id);
    order.forEach((id) => { perPersonEst[id] = 0; });
    activeItems.forEach((item) => {
      const alloc = allocate(estCents(item), item.shares, order);
      order.forEach((id) => { perPersonEst[id] = (perPersonEst[id] ?? 0) + (alloc[id] ?? 0); });
    });
  }

  const backupBlob = () => new Blob([JSON.stringify({
    schemaVersion: 1, exportedAt: new Date().toISOString(), app: "tripsplit-hk", brand: BRAND,
    store: {
      // Receiving details stay out of exports unless explicitly opted in.
      activities: store.activities.map((a) => includePaymentExport ? a : {
        ...a, participants: a.participants.map((pp) => ({ ...pp, payment: emptyPayment() })),
      }),
      entries: store.entries, itinerary: store.itinerary, history: store.history,
      repayments: store.repayments, locked: store.locked, activeId: store.activeId,
      settings: store.settings, lastBackupAt: store.lastBackupAt ?? 0,
    },
  }, null, 2)], { type: "application/json" });
  const markBackup = () => {
    const now = Date.now();
    localStorage.setItem("cotrip-last-backup", String(now));
    setStore((s) => ({
      ...s, lastBackupAt: now,
      activities: s.activities.map((a) => ({ ...a, lastBackupAt: now })),
    }));
  };
  const parseImport = (text: string) => {
    const parsed = JSON.parse(text) as { schemaVersion?: number; exportedAt?: string; store?: Store };
    if (parsed.schemaVersion !== 1 || !parsed.store || !Array.isArray(parsed.store.activities)) throw new Error("bad");
    const s = parsed.store;
    setImportData({
      exportedAt: parsed.exportedAt ?? "",
      data: {
        ...emptyStore(), ...s, itinerary: (s.itinerary ?? []).map(normItem), history: s.history ?? [],
        repayments: s.repayments ?? [], locked: s.locked ?? [], settings: store.settings,
        activities: (s.activities ?? []).map(normActivity),
        entries: (s.entries ?? []).map(normEntry),
      },
    });
  };
  const onImportFile = async (f: File) => {
    try {
      const text = await f.text();
      if (isEncryptedBackup(text)) { setPendingEncrypted(text); return; }
      parseImport(text);
    } catch { setNotice(t("importBad")); }
  };
  const mergeStores = (local: Store, imported: Store): Store => {
    const mergeById = <X extends { id: string; updatedAt: number }>(a: X[], b: X[]) => {
      const map = new Map(a.map((x) => [x.id, x]));
      b.forEach((x) => { const cur = map.get(x.id); if (!cur || x.updatedAt > cur.updatedAt) map.set(x.id, x); });
      return [...map.values()];
    };
    const histMap = new Map(local.history.map((h) => [h.id, h]));
    imported.history.forEach((h) => { if (!histMap.has(h.id)) histMap.set(h.id, h); });
    return {
      ...local,
      activities: mergeById(local.activities, imported.activities),
      entries: mergeById(local.entries, imported.entries),
      itinerary: mergeById(local.itinerary, imported.itinerary),
      repayments: mergeById(local.repayments, imported.repayments),
      locked: [...new Map([...local.locked, ...imported.locked].map((l) => [l.id, l])).values()],
      history: [...histMap.values()].sort((a, b) => b.at - a.at).slice(0, 100),
    };
  };

  // ---- Demo activity (clearly labelled, excluded from real stats) ----
  const createDemo = () => {
    const existing = store.activities.find((a) => a.isDemo);
    if (existing) {
      setStore((s) => ({ ...s, activeId: existing.id }));
      setTab("overview");
      return;
    }
    const now = Date.now();
    const day = (offset: number) => {
      const d = new Date(); d.setDate(d.getDate() + offset);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    const mkPerson = (name: string, share: number, avatarEmoji: string, group: string): Participant => ({
      id: uid(), name, defaultShare: share, status: "confirmed", joinDate: "", leaveDate: "",
      exitReason: "", group, guardianId: "", avatarEmoji, payment: emptyPayment(),
    });
    const ming = mkPerson("阿明", 2, "😎", "示範家庭");
    const zhen = mkPerson("阿珍", 1, "🌸", "示範家庭");
    const keung = mkPerson("阿強", 1, "🐼", "");
    const ling = mkPerson("阿玲", 0.5, "🦊", "");
    const people = [ming, zhen, keung, ling];
    const demo: Activity = {
      id: uid(), name: `【${t("demoActivity")}】香港＋深圳一日遊`, destination: "香港 · 深圳",
      startDate: day(0), endDate: day(1), currency: "HKD",
      budgetCents: 400000, perPersonBudgetCents: 100000,
      pace: "", interests: "", mobility: "", diet: "",
      participants: people, archived: false, timezone: "Asia/Hong_Kong", template: "",
      foreignCash: "", emoji: "🚆", color: "#0369a1", isDemo: true, hidden: false, lastBackupAt: 0,
      createdAt: now, updatedAt: now,
    };
    const shares = (rec: Partial<Record<string, number>>) =>
      Object.fromEntries(people.map((pp) => [pp.id, rec[pp.id] ?? 0]));
    const mkEntry = (partial: Partial<Entry> & Pick<Entry, "date" | "kind" | "title" | "category" | "amountCents" | "payers">): Entry => ({
      id: uid(), activityId: demo.id, origAmount: partial.amountCents / 100, origCurrency: "HKD", rate: 1,
      splitMethod: "shares", shares: {}, percents: {}, fixedCents: {}, adjustCents: {},
      holderId: "", note: t("demoNote"), itineraryId: "", paymentMethod: "epay", feeAmount: 0,
      fxDiffCents: 0, receiptDataUrl: "", refundable: "", visibility: "shared", ownerId: "",
      lines: [], extraCents: 0, taxRefundCents: 0, taxRefundStatus: "", fxSource: "", fxAt: "",
      createdAt: now, updatedAt: now, ...partial,
    });
    const demoEntries: Entry[] = [
      mkEntry({
        date: day(0), kind: "pool", title: "公數（每人先交）", category: "other", amountCents: 200000,
        payers: { [ming.id]: 100000, [zhen.id]: 50000, [keung.id]: 50000 }, holderId: ming.id,
      }),
      mkEntry({
        date: day(0), kind: "expense", title: "香港茶餐廳午餐（2:1:1）", category: "food", amountCents: 100000,
        payers: { [ming.id]: 100000 }, shares: shares({ [ming.id]: 2, [zhen.id]: 1, [keung.id]: 1 }),
      }),
      mkEntry({
        date: day(0), kind: "expense", title: "深圳晚餐（人民幣，匯率已鎖定）", category: "food",
        amountCents: Math.round(600 * 1.08 * 100), origAmount: 600, origCurrency: "CNY", rate: 1.08,
        fxSource: "manual", fxAt: new Date(now).toISOString(),
        payers: { [zhen.id]: Math.round(600 * 1.08 * 100) },
        shares: shares({ [ming.id]: 1, [zhen.id]: 1, [keung.id]: 1, [ling.id]: 0.5 }),
      }),
      mkEntry({
        date: day(1), kind: "expense", title: "高鐵票", category: "transport", amountCents: 34000,
        payers: { [keung.id]: 34000 }, shares: shares({ [ming.id]: 1, [zhen.id]: 1, [keung.id]: 1, [ling.id]: 1 }),
      }),
      mkEntry({
        date: day(1), kind: "refund", title: "門票退款", category: "ticket", amountCents: 12000,
        payers: { [ming.id]: 12000 }, shares: shares({ [ming.id]: 1, [zhen.id]: 1, [keung.id]: 1 }),
      }),
    ];
    const mkItem = (date: string, startTime: string, endTime: string, title: string, category: string, place: string, estAmount: number, estCurrency: string, estRate: number): ItineraryItem => ({
      id: uid(), activityId: demo.id, date, startTime, endTime, title, category, place,
      transport: "", duration: "", participantIds: people.map((pp) => pp.id),
      estAmount, estCurrency, estRate, estPayerId: ming.id,
      shares: shares({ [ming.id]: 1, [zhen.id]: 1, [keung.id]: 1, [ling.id]: 1 }),
      bookingRef: "", link: "", note: "", done: false, sort: now, linkedEntryId: "",
      status: "planned", planBTitle: "", planBPlace: "", planBNote: "", usingPlanB: false,
      verifyNote: "", createdAt: now, updatedAt: now,
    });
    const demoItems: ItineraryItem[] = [
      mkItem(day(0), "10:00", "11:30", "西九龍站集合", "transport", "香港西九龍站", 0, "HKD", 1),
      mkItem(day(0), "12:30", "14:00", "深圳午餐", "food", "深圳福田", 600, "CNY", 1.08),
      mkItem(day(1), "15:00", "17:00", "回程高鐵", "transport", "福田站", 340, "HKD", 1),
    ];
    setStore((s) => ({
      ...s, activeId: demo.id,
      activities: [...s.activities, demo],
      entries: [...s.entries, ...demoEntries],
      itinerary: [...s.itinerary, ...demoItems],
    }));
    setTab("overview");
    setNotice(`${t("demoActivity")}: ${demo.name}`);
  };
  const deleteActivityById = (id: string) => setStore((s) => ({
    ...s,
    activities: s.activities.filter((x) => x.id !== id),
    entries: s.entries.filter((e) => e.activityId !== id),
    itinerary: s.itinerary.filter((i) => i.activityId !== id),
    history: s.history.filter((h) => h.activityId !== id),
    repayments: s.repayments.filter((r) => r.activityId !== id),
    locked: s.locked.filter((l) => l.activityId !== id),
    activeId: s.activeId === id ? (s.activities.find((x) => x.id !== id && !x.archived && !x.hidden)?.id ?? "") : s.activeId,
  }));

  // ---- Recent split combos for quick entry ----
  const recentCombos: RecentCombo[] = (() => {
    if (!activity) return [];
    const seen = new Set<string>();
    const out: RecentCombo[] = [];
    sharedEntries.filter((e) => e.kind === "expense")
      .slice().sort((a, b) => b.createdAt - a.createdAt)
      .forEach((e) => {
        if (out.length >= 4) return;
        const payerId = Object.entries(e.payers).find(([, v]) => v > 0)?.[0] ?? activity.participants[0]?.id ?? "";
        const involved = activity.participants.filter((pp) => (e.shares[pp.id] ?? 0) > 0);
        const key = `${payerId}|${e.category}|${e.origCurrency}|${involved.map((pp) => `${pp.id}:${e.shares[pp.id]}`).join(",")}`;
        if (seen.has(key) || involved.length === 0) return;
        seen.add(key);
        out.push({
          label: `${catLabel(t, e.category)} · ${nameOf(payerId)} ${t("payer")} · ${involved.map((pp) => `${pp.name} ${e.shares[pp.id]}`).join(" / ")}`,
          shares: e.shares, payerId, category: e.category, currency: e.origCurrency,
        });
      });
    return out;
  })();

  // ---- Settlement text (WhatsApp-friendly, copy only, never auto-send) ----
  const paymentTextFor = (person: Participant) => {
    if (!includePaymentCopy) return "";
    const parts = paymentEntries(person).map((x) => `${t(x.label)}: ${x.value}`);
    return parts.length ? `
  ${t("paymentInfo")}: ${parts.join(" · ")}` : "";
  };
  const settlementText = (onlyPersonId?: string) => {
    if (!activity) return "";
    const fewest = settlement(activity, sharedEntries, repayments);
    const lines: string[] = [
      `${activity.emoji ? `${activity.emoji} ` : ""}${activity.name} · ${t("settlement")}`,
      `${activity.startDate} – ${activity.endDate} · ${activity.currency}`,
      "",
    ];
    if (onlyPersonId) {
      const person = activity.participants.find((pp) => pp.id === onlyPersonId);
      if (!person) return "";
      const tt = tot[person.id];
      lines.push(`${person.avatarEmoji ? `${person.avatarEmoji} ` : ""}${person.name}`);
      lines.push(`${t("paid")}: ${fmt(tt?.paid ?? 0, activity.currency)} · ${t("burden")}: ${fmt(tt?.burden ?? 0, activity.currency)} · ${t("balance")}: ${fmt(tt?.balance ?? 0, activity.currency)}`);
      const mine = fewest.filter((tr) => tr.fromId === person.id || tr.toId === person.id);
      if (mine.length === 0) lines.push(t("noTransfer"));
      mine.forEach((tr) => {
        lines.push(`• ${nameOf(tr.fromId)} ${t("paysTo")} ${nameOf(tr.toId)} ${fmt(tr.cents, activity.currency)}`);
        const recipient = activity.participants.find((pp) => pp.id === tr.toId);
        if (recipient) lines.push(paymentTextFor(recipient).trim() ? paymentTextFor(recipient).trim() : "");
      });
    } else {
      activity.participants.forEach((pp) => {
        const b = tot[pp.id]?.balance ?? 0;
        lines.push(`${pp.avatarEmoji ? `${pp.avatarEmoji} ` : ""}${pp.name}: ${fmt(b, activity.currency)} (${b > 0 ? t("shouldReceive") : b < 0 ? t("shouldPay") : t("settled")})`);
      });
      lines.push("");
      if (fewest.length === 0) lines.push(t("noTransfer"));
      fewest.forEach((tr) => {
        lines.push(`• ${nameOf(tr.fromId)} ${t("paysTo")} ${nameOf(tr.toId)} ${fmt(tr.cents, activity.currency)}`);
        const recipient = activity.participants.find((pp) => pp.id === tr.toId);
        if (recipient && paymentTextFor(recipient).trim()) lines.push(paymentTextFor(recipient).trim());
      });
    }
    lines.push("", t("politeReminder"));
    return lines.filter((l, i, arr) => l !== "" || arr[i - 1] !== "").join("\n");
  };
  const copySettlementText = (onlyPersonId?: string) => {
    void copyToClipboard(settlementText(onlyPersonId))
      .then((ok) => setNotice(ok ? t("copied") : t("copyFailed")));
  };

  // ---- Batch FX apply (only after preview + confirmation in FxBatch) ----
  const applyFxBatch = (updates: { entry: Entry; newRate: number; source: string }[]) => {
    if (!activity || updates.length === 0) return;
    const order = activity.participants.map((pp) => pp.id);
    const byId = new Map(updates.map((u) => [u.entry.id, u]));
    setStore((s) => ({
      ...s,
      activities: s.activities.map((a) => a.id === activity.id ? { ...a, updatedAt: Date.now() } : a),
      entries: s.entries.map((e) => {
        const u = byId.get(e.id);
        if (!u) return e;
        const newAmount = Math.round((e.origAmount + (e.feeAmount ?? 0)) * u.newRate * 100);
        const factor = e.amountCents > 0 ? newAmount / e.amountCents : 1;
        const extraCents = Math.round((e.extraCents ?? 0) * factor);
        const lineTotal = newAmount - extraCents;
        const lineAlloc = allocate(lineTotal, Object.fromEntries(e.lines.map((l, i) => [String(i), Math.max(0, l.amountCents)])), e.lines.map((_, i) => String(i)));
        return {
          ...e, amountCents: newAmount, rate: u.newRate,
          fxSource: u.source, fxAt: new Date().toISOString(),
          payers: allocate(newAmount, e.payers, order),
          fixedCents: e.splitMethod === "fixed" ? allocate(newAmount, e.fixedCents, order) : e.fixedCents,
          adjustCents: Object.fromEntries(order.map((id) => [id, Math.round((e.adjustCents[id] ?? 0) * factor)])),
          lines: e.lines.map((l, i) => ({ ...l, amountCents: lineAlloc[String(i)] ?? 0 })),
          extraCents, updatedAt: Date.now(),
        };
      }),
    }));
    setNotice(`${t("fxBatch")}: ${updates.length} ${t("entriesCount")}`);
  };

  const fontZoom = settings.font === "large" ? 1.15 : settings.font === "xlarge" ? 1.3 : 1;
  const grid = activity ? gridData(activity, sharedEntries, t, repayments) : null;
  const person = activity?.participants.find((p) => p.id === personId) ?? activity?.participants[0];

  const exportGridPng = async () => {
    if (!activity || !grid) return;
    const blob = await tablePng(`${activity.name} · ${t("gridTitle")}`, `${BRAND} · ${activity.startDate} – ${activity.endDate} · ${activity.currency} · ${t("trial")}`, grid.headers, grid.rows, grid.footerRows);
    downloadBlob(blob, `${activity.name}-summary.png`);
  };
  const exportPersonalPng = async () => {
    if (!activity || !person) return;
    const order = activity.participants.map((p) => p.id);
    const rows = entries.slice().sort((a, b) => a.date.localeCompare(b.date)).map((e) => [
      e.date, e.title, F(e.amountCents), F(allocation(e, order)[person.id] ?? 0), F(e.payers[person.id] ?? 0),
    ]);
    const tt = tot[person.id];
    const blob = await tablePng(`${activity.name} · ${person.name} · ${t("personal")}`, `${activity.startDate} – ${activity.endDate} · ${activity.currency}`,
      [t("date"), t("title"), t("amount"), t("burden"), t("paid")], rows,
      [[t("balance"), "", "", F(tt?.burden ?? 0), F(tt?.balance ?? 0)]]);
    downloadBlob(blob, `${activity.name}-${person.name}.png`);
  };
  const exportItinPng = async () => {
    if (!activity) return;
    const rows = activeItems.slice().sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))
      .map((i) => [i.date, `${i.startTime}–${i.endTime}`, i.title, i.place, F(estCents(i))]);
    const blob = await tablePng(`${activity.name} · ${t("updateSummary")}`, `${activity.startDate} – ${activity.endDate} · ${activity.currency}`,
      [t("date"), t("startTime"), t("title"), t("place"), t("estCost")], rows);
    downloadBlob(blob, `${activity.name}-itinerary.png`);
  };
  const itinText = () => activeItems.slice().sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))
    .map((i) => `${i.date} ${i.startTime}–${i.endTime} ${i.title}${i.place ? ` @ ${i.place}` : ""}`).join("\n");

  const balanceList = activity && (() => {
    const q = peopleSearch.trim().toLowerCase();
    const visible = activity.participants.filter((p) => !q || `${p.name} ${p.group}`.toLowerCase().includes(q));
    const groups = new Map<string, Participant[]>();
    visible.forEach((person) => {
      const key = person.group?.trim() || t("ungrouped");
      groups.set(key, [...(groups.get(key) ?? []), person]);
    });
    const row = (person: Participant) => {
      const b = tot[person.id]?.balance ?? 0;
      return (
        <li key={person.id} className="flex items-center justify-between gap-2 py-2">
          <span className="flex items-center gap-2 font-medium"><Avatar person={person} size={28} />{person.name}</span>
          <span className={`num font-bold ${b > 0 ? "text-[var(--good)]" : b < 0 ? "text-[var(--bad)]" : ""}`}>
            {b > 0 ? "+" : ""}{F(b, activity.currency)} <span className="text-sm font-normal">{b > 0 ? t("shouldReceive") : b < 0 ? t("shouldPay") : t("settled")}</span>
          </span>
        </li>
      );
    };
    return (
      <div className="space-y-2">
        {activity.participants.length > 4 && (
          <input aria-label={t("participantSearch")} className={inputCls} placeholder={t("participantSearch")}
            value={peopleSearch} onChange={(e) => setPeopleSearch(e.target.value)} />
        )}
        {visible.length === 0 ? <p className="text-[var(--dim)]">{t("noData")}</p>
          : groups.size <= 1
            ? <ul className="divide-y divide-[var(--border)]">{visible.map(row)}</ul>
            : [...groups.entries()].map(([group, people]) => (
              <GroupDetails key={group} title={group} count={people.length}
                defaultOpen={Boolean(q) || activity.participants.length <= 8}>
                <ul className="divide-y divide-[var(--border)]">{people.map(row)}</ul>
              </GroupDetails>
            ))}
      </div>
    );
  })();

  const renderReportBlock = (forPrint = false) => {
    if (!activity || !grid) return null;
    const q = peopleSearch.trim().toLowerCase();
    const visiblePeople = forPrint
      ? activity.participants
      : activity.participants.filter((p) => !q || `${p.name} ${p.group}`.toLowerCase().includes(q));
    const footerDefs: [MsgKey, (id: string) => number][] = [
      ["burden", (id) => tot[id]?.burden ?? 0],
      ["paid", (id) => tot[id]?.paid ?? 0],
      ["poolIn", (id) => tot[id]?.poolIn ?? 0],
      ["refundAlloc", (id) => tot[id]?.refundAlloc ?? 0],
      ["balance", (id) => tot[id]?.balance ?? 0],
    ];
    const gridTable = (people: Participant[]) => (
      <div className="overflow-x-auto">
        <table className="table-fixed border-collapse text-sm" style={{ minWidth: `${132 + people.length * 112}px`, width: "100%" }}>
          <colgroup>
            <col style={{ width: "132px" }} />
            {people.map((person) => <col key={person.id} style={{ width: "112px" }} />)}
          </colgroup>
          <thead>
            <tr>
              <th className="sticky left-0 z-10 border border-[var(--border)] bg-[var(--surface2)] px-2 py-2 text-left">{t("date")}</th>
              {people.map((person) => (
                <th key={person.id} title={person.name} className="overflow-hidden text-ellipsis whitespace-nowrap border border-[var(--border)] bg-[var(--surface2)] px-2 py-2 text-right">
                  {person.name}{person.status === "withdrawn" ? ` (${t("statusWithdrawn")})` : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.allDays.map((day) => (
              <tr key={day}>
                <td className="num sticky left-0 z-10 whitespace-nowrap border border-[var(--border)] bg-[var(--surface)] px-2 py-2 font-semibold">{day}</td>
                {people.map((person) => (
                  <td key={person.id} className="num whitespace-nowrap border border-[var(--border)] px-2 py-2 text-right">{F(grid.cell(day, person.id))}</td>
                ))}
              </tr>
            ))}
            {footerDefs.map(([label, value]) => (
              <tr key={label} className="bg-[var(--surface2)] font-bold">
                <td className="sticky left-0 z-10 whitespace-nowrap border border-[var(--border)] bg-[var(--surface2)] px-2 py-2">{t(label)}</td>
                {people.map((person) => (
                  <td key={person.id} className="num whitespace-nowrap border border-[var(--border)] px-2 py-2 text-right">{F(value(person.id))}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
    const personCards = (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {visiblePeople.map((person) => {
          const tt = tot[person.id];
          return (
            <article key={person.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <h3 className="flex items-center gap-2 font-bold"><Avatar person={person} />{person.name}</h3>
              <p className="mb-2 text-sm text-[var(--dim)]">
                {[person.group, person.status === "withdrawn" ? t("statusWithdrawn") : ""].filter(Boolean).join(" · ") || t("ungrouped")}
              </p>
              <dl className="num space-y-1 text-sm">
                {([["paid", tt?.paid], ["burden", tt?.burden], ["poolIn", tt?.poolIn], ["poolHeld", tt?.poolHeld],
                  ["refundAlloc", tt?.refundAlloc], ["refundGot", tt?.refundGot], ["balance", tt?.balance]] as [MsgKey, number | undefined][]).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-2"><dt>{t(k)}</dt><dd className="font-semibold">{F(v ?? 0, activity.currency)}</dd></div>
                ))}
              </dl>
              <details className="mt-2">
                <summary className="cursor-pointer py-1 font-medium">{t("dailyNet")}</summary>
                <ul className="num space-y-1 text-sm">
                  {grid.allDays.map((day) => (
                    <li key={day} className="flex justify-between gap-2"><span>{day}</span><span>{F(grid.cell(day, person.id), activity.currency)}</span></li>
                  ))}
                </ul>
              </details>
            </article>
          );
        })}
        {visiblePeople.length === 0 && <p className="text-[var(--dim)]">{t("noData")}</p>}
      </div>
    );
    const chunks: Participant[][] = [];
    for (let i = 0; i < activity.participants.length; i += 6) chunks.push(activity.participants.slice(i, i + 6));
    return (
      <div className="space-y-4">
        <Section title={`${activity.name} · ${reportView === "cards" ? t("personCards") : t("gridTitle")}`}>
          <p className="mb-2 text-sm text-[var(--dim)]">
            {activity.startDate} – {activity.endDate} · {activity.currency} · {activity.participants.length} {t("participants")} · {t("gridNote")} {t("printPaginationHint")}
          </p>
          {!forPrint && (
            <div className="no-print mb-3 flex flex-wrap gap-2">
              <div className="flex gap-2" role="group" aria-label={t("report")}>
                <button type="button" aria-pressed={reportView === "grid"} className={reportView === "grid" ? btnCls : ghostCls}
                  onClick={() => setReportView("grid")}>{t("gridView")}</button>
                <button type="button" aria-pressed={reportView === "cards"} className={reportView === "cards" ? btnCls : ghostCls}
                  onClick={() => setReportView("cards")}>{t("cardView")}</button>
              </div>
              {activity.participants.length > 4 && (
                <input aria-label={t("participantSearch")} className="min-w-52 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                  placeholder={t("participantSearch")} value={peopleSearch} onChange={(e) => setPeopleSearch(e.target.value)} />
              )}
            </div>
          )}
          {reportView === "cards"
            ? personCards
            : forPrint
              ? chunks.map((people, i) => (
                <div key={i} className="print-page mb-4">
                  {chunks.length > 1 && <p className="mb-1 font-semibold">{t("participants")} {i * 6 + 1}–{i * 6 + people.length} / {activity.participants.length}</p>}
                  {gridTable(people)}
                </div>
              ))
              : gridTable(activity.participants)}
        </Section>
        <Section title={t("settlement")}>
          {(() => {
            const fewest = settlement(activity, sharedEntries, repayments);
            const pairwise = pairwiseSettlement(activity, sharedEntries, repayments);
            const fewestTotal = fewest.reduce((sum, tr) => sum + tr.cents, 0);
            const pairwiseTotal = pairwise.reduce((sum, tr) => sum + tr.cents, 0);
            const transfers = settlementView === "pairwise" ? pairwise : fewest;
            const personOf = (id: string) => activity.participants.find((pp) => pp.id === id);
            return (
              <div className="space-y-3">
                {!forPrint && (
                  <>
                    <div className="flex flex-wrap gap-2" role="group" aria-label={t("settlementView")}>
                      <button type="button" aria-pressed={settlementView === "fewest"}
                        className={settlementView === "fewest" ? btnCls : ghostCls}
                        onClick={() => setSettlementView("fewest")}>{t("settlement")}</button>
                      <button type="button" aria-pressed={settlementView === "pairwise"}
                        className={settlementView === "pairwise" ? btnCls : ghostCls}
                        onClick={() => setSettlementView("pairwise")}>{t("pairwiseView")}</button>
                    </div>
                    <p className="num text-sm font-semibold">
                      {t("settlementTotal")}: {t("settlement")} {F(fewestTotal, activity.currency)}
                      {" · "}{t("pairwiseView")} {F(pairwiseTotal, activity.currency)}
                      {fewestTotal === pairwiseTotal ? ` · ✓ ${t("totalConsistent")}` : ""}
                    </p>
                    {settlementView === "pairwise" && <p className="text-sm text-[var(--dim)]">{t("pairwiseNote")}</p>}
                  </>
                )}
                {transfers.length === 0 ? <p>{t("noTransfer")}</p> : (
                  <ul className="space-y-3">
                    {transfers.map((tr) => {
                      const from = personOf(tr.fromId);
                      const to = personOf(tr.toId);
                      const sources: PairwiseSource[] = "sources" in tr ? (tr.sources as PairwiseSource[]) : [];
                      const label = `${nameOf(tr.fromId)} ${t("paysTo")} ${nameOf(tr.toId)} ${fmt(tr.cents, activity.currency)}`;
                      return (
                        <li key={`${settlementView}:${tr.fromId}->${tr.toId}`} className="rounded-xl border border-[var(--border)] p-3">
                          <p className="num flex flex-wrap items-center gap-2 font-semibold">
                            {from && <Avatar person={from} size={26} />}<span>{nameOf(tr.fromId)}</span>
                            <span aria-hidden="true">→</span>
                            {to && <Avatar person={to} size={26} />}<span>{nameOf(tr.toId)}</span>
                            <span className="ml-auto text-lg font-bold">{F(tr.cents, activity.currency)}</span>
                          </p>
                          {settlementView === "pairwise" && sources.length > 0 && (
                            <details className="mt-2">
                              <summary className="cursor-pointer py-1 text-sm font-medium">{t("sourceEntries")} ({sources.length})</summary>
                              <ul className="num mt-1 space-y-1 text-sm text-[var(--dim)]">
                                {sources.map((src) => (
                                  <li key={src.entryId} className="flex flex-wrap justify-between gap-2">
                                    <span>{src.date} {src.isRepayment ? `${t("repayment")}${src.title ? `: ${src.title}` : ""}` : src.title}</span>
                                    <span>{F(src.cents, activity.currency)}</span>
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                          {!forPrint && to && paymentEntries(to).length > 0 && (
                            <div className="mt-2 space-y-1">
                              {paymentEntries(to).map((pay) => {
                                const revealKey = `${to.id}:${pay.key}`;
                                const revealed = revealedPayments.includes(revealKey);
                                return (
                                  <p key={pay.key} className="num flex flex-wrap items-center gap-2 text-sm">
                                    <span className="font-medium">{to.name} · {t(pay.label)}:</span>
                                    <span>{revealed ? pay.value : maskPayment(pay.value)}</span>
                                    {!forPrint && (
                                      <>
                                        <button type="button" className={ghostCls}
                                          aria-label={`${revealed ? t("hidePayment") : t("revealPayment")} ${to.name} ${t(pay.label)}`}
                                          onClick={() => setRevealedPayments(revealed
                                            ? revealedPayments.filter((x) => x !== revealKey)
                                            : [...revealedPayments, revealKey])}>
                                          {revealed ? t("hidePayment") : t("revealPayment")}
                                        </button>
                                        <button type="button" className={ghostCls}
                                          aria-label={`${t("copyPayment")} ${to.name} ${t(pay.label)}`}
                                          onClick={() => void copyToClipboard(pay.value).then((ok) => setNotice(ok ? t("copied") : t("copyFailed")))}>
                                          {t("copyPayment")}
                                        </button>
                                      </>
                                    )}
                                  </p>
                                );
                              })}
                            </div>
                          )}
                          {!forPrint && (
                            <div className="mt-2 flex flex-wrap gap-2">
                              <button type="button" className={btnCls} onClick={() => {
                                setRepayPreset({
                                  fromId: tr.fromId, toId: tr.toId, amountCents: tr.cents,
                                  settlementKey: `${settlementView}:${tr.fromId}->${tr.toId}`,
                                  settlementView, settlementLabel: label,
                                });
                                setTab("report");
                              }}>{t("recordRepayment")}</button>
                              <button type="button" className={ghostCls}
                                aria-label={`${t("copyPersonalSettlement")} ${nameOf(tr.fromId)}`}
                                onClick={() => copySettlementText(tr.fromId)}>
                                {t("copyPersonalSettlement")}: {nameOf(tr.fromId)}
                              </button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {!forPrint && (
                  <div className="space-y-2">
                    <label className="flex items-start gap-2 text-sm font-medium">
                      <input type="checkbox" className="mt-0.5 h-6 w-6" checked={includePaymentCopy}
                        aria-label={t("includePaymentInCopy")}
                        onChange={(e) => setIncludePaymentCopy(e.target.checked)} />
                      {t("includePaymentInCopy")}
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={btnCls} onClick={() => copySettlementText()}>{t("copySettlement")}</button>
                      {person && (
                        <button type="button" className={ghostCls}
                          aria-label={`${t("copyPersonalSettlement")} ${person.name}`}
                          onClick={() => copySettlementText(person.id)}>
                          {t("copyPersonalSettlement")}: {person.name}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </Section>
      </div>
    );
  };

  if (locked) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--bg)] p-6 text-[var(--text)]">
        <Logo size={88} variant="light" />
        <p className="text-xl font-bold">{BRAND}</p>
        <input aria-label={t("pinLock")} type="password" inputMode="numeric" className="w-48 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-3 text-center text-xl"
          value={pinInput} onChange={(e) => setPinInput(e.target.value)} />
        {pinErr && <p role="alert" className="font-medium text-[var(--bad)]">{pinErr}</p>}
        <button type="button" className={btnCls} onClick={() => {
          void pinHash(pinInput).then((h) => {
            if (h === localStorage.getItem(PIN_KEY)) { setLocked(false); setPinInput(""); }
            else setPinErr(t("wrongPin"));
          });
        }}>{t("unlock")}</button>
        <p className="max-w-sm text-center text-sm text-[var(--dim)]">{t("pinNote")}</p>
      </div>
    );
  }
  if (printView && activity) {
    return (
      <div className="min-h-screen bg-white p-4 text-black" style={{ zoom: fontZoom }}>
        <button type="button" className={`${ghostCls} no-print mb-4`} onClick={() => setPrintView(false)}>← {t("closePrint")}</button>
        <div className="mb-2 flex items-center gap-3"><Logo size={44} /><span className="font-bold">{BRAND}</span></div>
        <h1 className="mb-1 text-2xl font-bold">{activity.name}</h1>
        <p className="mb-4">{activity.destination} · {activity.startDate} – {activity.endDate} · {t("trial")}</p>
        {renderReportBlock(true)}
        <h2 className="mb-2 mt-6 text-xl font-bold">{t("itinerary")}</h2>
        <pre className="whitespace-pre-wrap">{itinText()}</pre>
      </div>
    );
  }

  return (
    <div className={`min-h-screen bg-[var(--bg)] text-[var(--text)] ${settings.reducedMotion ? "reduced-motion" : ""}`} style={{ zoom: fontZoom }}>
      <header className="no-print sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/95 px-4 pb-2 pt-safe">
        <div className="mx-auto flex max-w-[76rem] flex-wrap items-center gap-2 pt-2">
          <span className="flex items-center gap-2">
          <Logo size={30} />
          <span className="hidden font-bold sm:inline">{BRAND}</span>
          <span className="hidden whitespace-nowrap rounded-full bg-[var(--surface2)] px-2 py-1 text-xs font-semibold sm:inline">{t("trial")}</span></span>
          {store.activities.length > 0 && (
            <select aria-label={t("selectActivity")} className="min-h-12 min-w-0 flex-1 truncate rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-semibold"
              value={activity?.id ?? ""} onChange={(e) => setStore((s) => ({ ...s, activeId: e.target.value }))}>
              {store.activities.filter((a) => !a.hidden || a.id === activity?.id).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.emoji ? `${a.emoji} ` : ""}{a.name}
                  {a.isDemo ? ` (${t("demoActivity")})` : ""}{a.archived ? ` (${t("archived")})` : ""}{a.hidden ? ` (${t("hidden")})` : ""}
                </option>
              ))}
            </select>
          )}
          <button type="button" className={ghostCls} aria-pressed={settings.hideAmounts}
            aria-label={settings.hideAmounts ? t("showAmounts") : t("hideAmounts")}
            onClick={() => setSettings({ hideAmounts: !settings.hideAmounts })}>
            <span aria-hidden="true">{settings.hideAmounts ? "🙈" : "👁"}</span>
            <span className="hidden sm:inline"> {settings.hideAmounts ? t("showAmounts") : t("hideAmounts")}</span>
          </button>
          <button type="button" className={`${ghostCls} hidden sm:block`} aria-pressed={settings.mode === "advanced"}
            onClick={() => setSettings({ mode: settings.mode === "simple" ? "advanced" : "simple" })}>
            {settings.mode === "simple" ? t("simpleMode") : t("advancedMode")}
          </button>
        </div>
        {activity && (
          <p className="num mx-auto max-w-[76rem] truncate pt-1 text-sm text-[var(--dim)]">
            {activity.emoji ? `${activity.emoji} ` : ""}{activity.name} · {activity.startDate} – {activity.endDate}
            {activity.destination ? ` · ${activity.destination}` : ""} · {activity.participants.length} {t("participants")}
            {" · "}{t("localOnly")}{store.lastBackupAt ? ` · ${t("lastBackup")} ${new Date(store.lastBackupAt).toLocaleDateString()}` : ""}
          </p>
        )}
      </header>

      <main className="mx-auto max-w-[76rem] space-y-3 px-3 pb-44 pt-3 sm:space-y-4 sm:px-5 lg:px-6 lg:pr-[21.5rem]">
        {notice && <p role="status" className="rounded-xl bg-[var(--surface2)] p-3 font-medium">{notice}</p>}
        {viewOnlyBackup && (
          <div role="alert" className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3">
            <p className="font-semibold">{t("viewOnlyBanner")}</p>
            <button type="button" className={btnCls} onClick={() => {
              setStore(viewOnlyBackup);
              setViewOnlyBackup(null);
              setTab("settings");
            }}>{t("exitViewOnly")}</button>
          </div>
        )}
        {activity?.isDemo && !activityForm && (
          <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface2)] p-3">
            <p className="font-semibold">{activity.emoji ? `${activity.emoji} ` : ""}{t("demoActivity")}: {activity.name}</p>
            <p className="text-sm">{t("demoNote")}</p>
            <button type="button" className={ghostCls}
              onClick={() => askConfirm(t("confirmDelete"), () => deleteActivityById(activity.id))}>
              {t("deleteDemo")}
            </button>
          </div>
        )}

        {!activity && !activityForm && (
          <Section title={t("welcome")}>
            <p className="mb-3">{t("welcomeHint")}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnCls} onClick={() => setActivityForm("new")}>＋ {t("newActivity")}</button>
              <button type="button" className={ghostCls} onClick={createDemo}>{t("createDemo")}</button>
            </div>
          </Section>
        )}
        {activityForm && (
          <Section title={activityForm === "new" ? t("newActivity") : t("editActivity")}>
            <ActivityForm t={t} initial={activityForm === "edit" ? activity ?? null : null}
              knownPeople={knownPeopleFor(activityForm === "edit" ? activity?.id : undefined)}
              onSave={saveActivity} onCancel={() => setActivityForm(null)} />
          </Section>
        )}

        {activity && tab === "overview" && !activityForm && (
          <>
            <section className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm sm:p-5" aria-label={t("overview")}>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <div className="col-span-2 rounded-2xl bg-[var(--surface2)] p-3 md:col-span-1">
                  <p className="text-sm font-semibold text-[var(--dim)]">{t("nextStop")}</p>
                  {(() => {
                    const now = new Date();
                    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
                    const next = activeItems.filter((i) => i.date > today || (i.date === today && i.endTime >= hhmm))
                      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))[0];
                    return next
                      ? <p className="mt-1 text-lg font-bold leading-snug"><span className="num">{next.date === today ? next.startTime : `${next.date.slice(5)} ${next.startTime}`}</span> {next.title}{next.place ? <span className="block text-sm font-medium text-[var(--dim)]">{next.place}</span> : null}</p>
                      : <p className="mt-1 text-lg font-bold">{t("noData")}</p>;
                  })()}
                </div>
                <div className="rounded-2xl bg-[var(--surface2)] p-3">
                  <p className="text-sm font-semibold text-[var(--dim)]">{t("todayExpense")}</p>
                  <p className="num mt-1 text-2xl font-bold">{F(todayExpense, activity.currency)}</p>
                </div>
                <div className="rounded-2xl bg-[var(--surface2)] p-3">
                  <p className="text-sm font-semibold text-[var(--dim)]">{activity.budgetCents > 0 ? t("remaining") : t("actualTotal")}</p>
                  <p className="num mt-1 text-2xl font-bold">{F(activity.budgetCents > 0 ? activity.budgetCents - actualTotal : actualTotal, activity.currency)}</p>
                </div>
                <div className="col-span-2 rounded-2xl bg-[var(--surface2)] p-3 md:col-span-1">
                  <label className="text-sm font-semibold text-[var(--dim)]">{t("meLabel")}
                    <select aria-label={t("meLabel")} className="ml-1 max-w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-1 py-1 font-semibold text-[var(--text)]"
                      value={me?.id ?? ""} onChange={(e) => setMe(e.target.value)}>
                      {activity.participants.map((pp) => <option key={pp.id} value={pp.id}>{pp.name}</option>)}
                    </select>
                  </label>
                  {(() => { const b = me ? (tot[me.id]?.balance ?? 0) : 0; return (
                    <p className={`num mt-1 text-2xl font-bold ${b > 0 ? "text-[var(--good)]" : b < 0 ? "text-[var(--bad)]" : ""}`}>
                      {b > 0 ? "+" : ""}{F(b, activity.currency)}
                      <span className="ml-1 text-base font-semibold">{b > 0 ? t("shouldReceive") : b < 0 ? t("shouldPay") : t("settled")}</span>
                    </p> ); })()}
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={`${btnCls} min-h-14 flex-1 px-6 text-lg sm:flex-none`}
                  onClick={() => { setTab("entries"); setEntryForm({ initial: null, preset: { kind: "expense", date: today >= activity.startDate && today <= activity.endDate ? today : activity.startDate } }); }}>
                  ＋ {t("expense")}
                </button>
                <button type="button" className={ghostCls}
                  onClick={() => { setTab("entries"); setEntryForm({ initial: null, preset: { kind: "pool" } }); }}>＋ {t("pool")}</button>
                <button type="button" className={ghostCls}
                  onClick={() => { setTab("entries"); setEntryForm({ initial: null, preset: { kind: "refund" } }); }}>＋ {t("refund")}</button>
                <button type="button" className={ghostCls}
                  onClick={() => { setTab("itinerary"); setItinForm({ initial: null, date: today >= activity.startDate && today <= activity.endDate ? today : activity.startDate }); }}>＋ {t("addItin")}</button>
                <button type="button" className={`${ghostCls} num`} onClick={() => setTab("report")}>
                  {t("settlement")}: {F(activity.participants.reduce((sum, pp) => sum + Math.max(0, tot[pp.id]?.balance ?? 0), 0), activity.currency)} ›
                </button>
              </div>
            </section>
            <Section title={t("todayItinerary")} action={<button type="button" className={ghostCls} onClick={() => setTab("itinerary")}>{t("itinerary")}</button>}>
              {todayItems.length === 0 ? <p className="text-[var(--dim)]">{t("noData")} ({today})</p> : (
                <ul className="space-y-2">{todayItems.map((i) => (
                  <li key={i.id} className="flex gap-3"><span className="num font-semibold">{i.startTime}</span><span>{i.title}{i.place ? ` · ${i.place}` : ""}</span></li>
                ))}</ul>
              )}
            </Section>
            <Section title={t("nextStop")}>
              {(() => {
                const now = new Date();
                const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
                const next = activeItems.filter((i) => i.date > today || (i.date === today && i.endTime >= hhmm))
                  .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))[0];
                return next
                  ? <p className="text-lg"><span className="num font-bold">{next.date} {next.startTime}</span> {next.title}{next.place ? ` · ${next.place}` : ""}</p>
                  : <p className="text-[var(--dim)]">{t("noData")}</p>;
              })()}
              <button type="button" className={`${ghostCls} mt-2`} onClick={() => speak(
                `${t("todayItinerary")}: ${todayItems.map((i) => `${i.startTime} ${i.title}`).join("。") || t("noData")}。${t("balances")}: ${activity.participants.map((pp) => `${pp.name} ${F(tot[pp.id]?.balance ?? 0, activity.currency)}`).join("，")}`)}>
                🔊 {t("readAloud")}
              </button>
            </Section>
            <Section title={t("quickAdd")}>
              <p className="mb-1 text-sm font-medium text-[var(--dim)]">{t("commonCurrency")} · {t("category")}</p>
              <div className="mb-3 flex flex-wrap gap-2">
                {[...new Set([activity.currency, "HKD", "CNY", "JPY", "TWD", "USD"])].map((c) => (
                  <button key={c} type="button" className={ghostCls}
                    aria-label={`${t("quickAdd")} ${c}`}
                    onClick={() => { setTab("entries"); setEntryForm({ initial: null, preset: { currency: c, date: today >= activity.startDate && today <= activity.endDate ? today : activity.startDate } }); }}>
                    ＋ {c}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                {EXPENSE_CATS.map((c) => (
                  <button key={c} type="button" className={ghostCls} onClick={() => { setTab("entries"); setEntryForm({ initial: null, preset: { category: c, title: catLabel(t, c), date: today >= activity.startDate && today <= activity.endDate ? today : activity.startDate } }); }}>
                    ＋ {catLabel(t, c)}
                  </button>
                ))}
                {(() => {
                  const recent = sharedEntries.filter((e) => e.kind === "expense").slice().sort((a, b) => b.createdAt - a.createdAt)[0];
                  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
                  const yday = sharedEntries.filter((e) => e.kind === "expense" && e.date === yesterday).slice().sort((a, b) => b.createdAt - a.createdAt)[0];
                  const copyPreset = (e: Entry): EntryPreset => ({ title: e.title, category: e.category, amount: e.origAmount, currency: e.origCurrency, rate: e.rate, shares: e.shares, date: today });
                  return <>
                    {recent && <button type="button" className={ghostCls} onClick={() => { setTab("entries"); setEntryForm({ initial: null, preset: copyPreset(recent) }); }}>{t("copyRecent")}: {recent.title}</button>}
                    {yday && <button type="button" className={ghostCls} onClick={() => { setTab("entries"); setEntryForm({ initial: null, preset: copyPreset(yday) }); }}>{t("copyYesterday")}: {yday.title}</button>}
                  </>;
                })()}
              </div>
              {recentCombos.length > 0 && (
                <>
                  <p className="mb-1 mt-3 text-sm font-medium text-[var(--dim)]">{t("quickCombos")} · {t("quickPayer")}</p>
                  <div className="flex flex-wrap gap-2">
                    {recentCombos.map((combo, i) => (
                      <button key={i} type="button" className={ghostCls}
                        onClick={() => {
                          setTab("entries");
                          setEntryForm({ initial: null, preset: {
                            category: combo.category, title: catLabel(t, combo.category),
                            currency: combo.currency, payerId: combo.payerId, shares: combo.shares,
                            date: today >= activity.startDate && today <= activity.endDate ? today : activity.startDate,
                          } });
                        }}>{combo.label}</button>
                    ))}
                  </div>
                </>
              )}
            </Section>
            <div className="grid grid-cols-2 gap-4">
              <Section title={t("todayExpense")}><p className="num text-2xl font-bold">{F(todayExpense, activity.currency)}</p></Section>
              <Section title={t("actualTotal")}><p className="num text-2xl font-bold">{F(actualTotal, activity.currency)}</p></Section>
            </div>
            <Section title={t("balances")}>{balanceList}</Section>
            <Section title={t("estVsActual")}>
              <dl className="num space-y-1">
                <div className="flex justify-between"><dt>{t("estTotal")}</dt><dd className="font-semibold">{F(estTotal, activity.currency)}</dd></div>
                <div className="flex justify-between"><dt>{t("actualTotal")}</dt><dd className="font-semibold">{F(actualTotal, activity.currency)}</dd></div>
                <div className="flex justify-between"><dt>{t("estTotal")} ({t("noData") === "" ? "" : ""}{t("toExpense")})</dt><dd className="font-semibold">{F(estUnconverted, activity.currency)}</dd></div>
                {activity.budgetCents > 0 && <div className="flex justify-between"><dt>{t("remaining")}</dt><dd className="font-bold">{F(activity.budgetCents - actualTotal, activity.currency)}</dd></div>}
                {days.length > 0 && activity.budgetCents > 0 && <div className="flex justify-between"><dt>{t("dailyBudget")}</dt><dd>{F(Math.round(activity.budgetCents / days.length), activity.currency)}</dd></div>}
                <div className="flex justify-between"><dt>{t("cumulative")}</dt><dd>{F(actualTotal, activity.currency)}</dd></div>
              </dl>
              <p className="mt-2 text-sm text-[var(--dim)]">{t("estNotSettled")}</p>
              <h3 className="mb-1 mt-3 font-semibold">{t("perPersonEst")}</h3>
              <ul className="num max-h-64 space-y-1 overflow-y-auto pr-1">
                {activity.participants
                  .filter((p) => !peopleSearch.trim() || `${p.name} ${p.group}`.toLowerCase().includes(peopleSearch.trim().toLowerCase()))
                  .map((p) => (
                    <li key={p.id} className="flex justify-between gap-2"><span>{p.name}</span><span>{F(perPersonEst[p.id] ?? 0, activity.currency)}</span></li>
                  ))}
              </ul>
            </Section>
            <Section title={`${t("participantStatus")} · ${t("exitWizard")} (${activity.participants.length})`}>
              {activity.participants.length > 4 && (
                <input aria-label={t("participantSearch")} className={`${inputCls} mb-2`} placeholder={t("participantSearch")}
                  value={peopleSearch} onChange={(e) => setPeopleSearch(e.target.value)} />
              )}
              <ul className="mb-3 max-h-80 space-y-1 overflow-y-auto pr-1">
                {activity.participants
                  .filter((pp) => !peopleSearch.trim() || `${pp.name} ${pp.group}`.toLowerCase().includes(peopleSearch.trim().toLowerCase()))
                  .map((pp) => (
                  <li key={pp.id} className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{pp.name}</span>
                    <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5 text-xs">
                      {t(pp.status === "withdrawn" ? "statusWithdrawn" : pp.status === "pending" ? "statusPending" : pp.status === "joined_late" ? "statusJoinedLate" : pp.status === "left_early" ? "statusLeftEarly" : pp.status === "absent" ? "statusAbsent" : "statusConfirmed")}
                      {pp.joinDate ? ` · ${pp.joinDate}` : ""}{pp.leaveDate ? ` → ${pp.leaveDate}` : ""}{pp.group ? ` · ${pp.group}` : ""}
                    </span>
                    {pp.status !== "withdrawn" && (
                      <button type="button" className={ghostCls} onClick={() => setExitSel({ pid: pp.id, date: today, reason: "", policy: "keep", substitute: "", customShare: "1" })}>
                        {t("exitWizard")}: {pp.name}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {exitSel && (() => {
                const person = activity.participants.find((x) => x.id === exitSel.pid);
                if (!person) return null;
                const futureItems = items.filter((i) => i.date >= exitSel.date && i.status !== "cancelled" && i.participantIds.includes(person.id));
                const prepaid = sharedEntries.filter((e) => e.kind === "expense" && e.date >= exitSel.date && (allocation(e, activity.participants.map((x) => x.id))[person.id] ?? 0) > 0);
                const prepaidSum = prepaid.reduce((sum, e) => sum + (allocation(e, activity.participants.map((x) => x.id))[person.id] ?? 0), 0);
                const poolIn = tot[person.id]?.poolIn ?? 0;
                const refunded = repayments.filter((r) => !r.voided && r.toId === person.id).reduce((sum, r) => sum + r.amountCents, 0);
                const activeAfter = activity.participants.filter((x) => x.id !== person.id && x.status !== "withdrawn").length;
                return (
                  <div className="space-y-3 rounded-xl bg-[var(--surface2)] p-3">
                    <p className="font-bold">{t("exitWizard")}: {person.name}</p>
                    <div className="grid grid-cols-2 gap-3">
                      <Field label={t("leaveDate")}><input aria-label={t("leaveDate")} type="date" className={inputCls} value={exitSel.date} onChange={(e) => setExitSel({ ...exitSel, date: e.target.value })} /></Field>
                      <Field label={t("exitReason")}><input aria-label={t("exitReason")} className={inputCls} value={exitSel.reason} onChange={(e) => setExitSel({ ...exitSel, reason: e.target.value })} /></Field>
                    </div>
                    <div className="flex flex-wrap gap-2" role="group" aria-label={t("refundPolicy")}>
                      {([["keep", "policyKeep"], ["group", "policyGroup"], ["custom", "policyCustom"], ["refunded", "policyRefunded"], ["transfer", "policyTransfer"]] as [string, MsgKey][]).map(([v, k]) => (
                        <button key={v} type="button" aria-pressed={exitSel.policy === v} className={exitSel.policy === v ? btnCls : ghostCls} onClick={() => setExitSel({ ...exitSel, policy: v })}>{t(k)}</button>
                      ))}
                    </div>
                    {exitSel.policy === "transfer" && (
                      <Field label={t("substitute")}><input aria-label={t("substitute")} className={inputCls} value={exitSel.substitute} onChange={(e) => setExitSel({ ...exitSel, substitute: e.target.value })} /></Field>
                    )}
                    {exitSel.policy === "custom" && (
                      <Field label={`${person.name} ${t("share")}`}><input aria-label={`${person.name} ${t("share")}`} type="number" min="0" step="any" className={inputCls} value={exitSel.customShare} onChange={(e) => setExitSel({ ...exitSel, customShare: e.target.value })} /></Field>
                    )}
                    <div className="num space-y-1 text-sm">
                      <p className="font-semibold">{t("exitPreview")}</p>
                      <p>{t("affectedItin")}: {futureItems.length} · {futureItems.map((i) => i.title).join(", ") || "-"}</p>
                      <p>{t("prepaidItems")}: {prepaid.length} · {F(prepaidSum, activity.currency)} ({prepaid.map((e) => `${e.title}${e.refundable ? `/${t(e.refundable === "nonrefundable" ? "nonrefundable" : e.refundable === "partial" ? "partialRefund" : e.refundable === "pending_refund" ? "pendingRefund" : "refundable")}` : ""}`).join(", ") || "-"})</p>
                      <p>{t("poolRefundInfo")}: {F(poolIn, activity.currency)} / {F(Math.max(0, poolIn - prepaidSum), activity.currency)} / {F(refunded, activity.currency)} / {F(Math.min(poolIn, prepaidSum), activity.currency)}</p>
                      <p>{t("balance")}: {F(tot[person.id]?.balance ?? 0, activity.currency)} · {t("balanceChange")}: {exitSel.policy === "group" || exitSel.policy === "refunded" ? `+${F(prepaidSum, activity.currency)}` : F(0, activity.currency)}</p>
                      {activity.budgetCents > 0 && activeAfter > 0 && <p>{t("newPerPersonBudget")}: {F(Math.round(activity.budgetCents / activeAfter), activity.currency)}</p>}
                      <p className="font-medium">{t("needAdjust")}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={btnCls} onClick={() => {
                        const now = Date.now();
                        const subId = exitSel.policy === "transfer" && exitSel.substitute.trim() ? uid() : "";
                        setStore((s) => {
                          const withHist = pushHistory(s, activity.id, `${t("exitWizard")}: ${person.name} ${exitSel.date} ${exitSel.policy}`);
                          const hist = withHist.history.map((h, i) => i === 0 ? { ...h, participantsSnapshot: activity.participants } : h);
                          return {
                            ...withHist, history: hist,
                            activities: withHist.activities.map((a) => a.id !== activity.id ? a : {
                              ...a, updatedAt: now,
                              participants: [
                                ...a.participants.map((x) => x.id === person.id ? { ...x, status: "withdrawn" as ParticipantStatus, leaveDate: exitSel.date, exitReason: exitSel.reason } : x),
                                ...(subId ? [{ id: subId, name: exitSel.substitute.trim(), defaultShare: person.defaultShare, status: "joined_late" as ParticipantStatus, joinDate: exitSel.date, leaveDate: "", exitReason: "", group: person.group, guardianId: "" }] : []),
                              ],
                            }),
                            itinerary: withHist.itinerary.map((i) => {
                              if (i.activityId !== activity.id || i.date < exitSel.date || !i.participantIds.includes(person.id)) return i;
                              const who = i.participantIds.filter((x) => x !== person.id);
                              const shares = { ...i.shares, [person.id]: 0 };
                              if (subId) { who.push(subId); shares[subId] = i.shares[person.id] ?? person.defaultShare; }
                              return { ...i, participantIds: who, shares, note: `${i.note} [${t("exitWizard")}: ${person.name}${subId ? ` → ${exitSel.substitute.trim()}` : ""}]`.trim(), updatedAt: now };
                            }),
                            entries: withHist.entries.map((e) => {
                              if (e.activityId !== activity.id || e.kind !== "expense" || e.date < exitSel.date) return e;
                              if (exitSel.policy === "keep") return e;
                              const shares = { ...e.shares };
                              if (exitSel.policy === "group" || exitSel.policy === "refunded") shares[person.id] = 0;
                              if (exitSel.policy === "custom") shares[person.id] = num(exitSel.customShare);
                              if (exitSel.policy === "transfer" && subId) { shares[subId] = shares[person.id] ?? person.defaultShare; shares[person.id] = 0; }
                              return { ...e, shares, splitMethod: "shares" as SplitMethod, lines: [], extraCents: 0, updatedAt: now };
                            }),
                          };
                        });
                        setExitSel(null);
                        setNotice(`${t("updateSheet")}: ${person.name} ${t("statusWithdrawn")} ${exitSel.date}`);
                      }}>{t("applyExit")}</button>
                      <button type="button" className={ghostCls} onClick={() => setExitSel(null)}>{t("cancel")}</button>
                    </div>
                  </div>
                );
              })()}
            </Section>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnCls} onClick={() => { setTab("entries"); setEntryForm({ initial: null }); }}>＋ {t("addEntry")}</button>
              <button type="button" className={ghostCls} onClick={() => setActivityForm("edit")}>{t("editActivity")}</button>
              <button type="button" className={ghostCls} onClick={() => setActivityForm("new")}>＋ {t("newActivity")}</button>
            </div>
          </>
        )}

        {activity && tab === "itinerary" && (
          <>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t("date")}>
              <button type="button" aria-pressed={dayFilter === "all"} className={dayFilter === "all" ? btnCls : ghostCls} onClick={() => setDayFilter("all")}>{t("allDays")}</button>
              {days.map((d) => (
                <button key={d} type="button" aria-pressed={dayFilter === d} className={dayFilter === d ? btnCls : ghostCls} onClick={() => setDayFilter(d)}>{d.slice(5)}</button>
              ))}
            </div>
            <PosterPanel key={activity.id} t={t} lang={settings.lang} activity={activity}
              items={items} days={days} setNotice={setNotice} />
            <Section title={t("template")}>
              <div className="flex flex-wrap gap-2">
                {TEMPLATES.map((tpl) => (
                  <button key={tpl.key} type="button" className={ghostCls} onClick={() => {
                    const date = dayFilter === "all" ? (days[0] ?? activity.startDate) : dayFilter;
                    const now = Date.now();
                    saveItin({
                      id: uid(), activityId: activity.id, date, startTime: tpl.start, endTime: tpl.end,
                      title: t(tpl.key), category: tpl.category, place: "", transport: "", duration: "",
                      participantIds: activity.participants.filter((p) => participantActiveOn(p, date) && p.defaultShare > 0).map((p) => p.id), estAmount: 0, estCurrency: activity.currency, estRate: 1,
                      estPayerId: activity.participants[0]?.id ?? "", shares: Object.fromEntries(activity.participants.map((p) => [p.id, participantActiveOn(p, date) ? p.defaultShare : 0])),
                      bookingRef: "", link: "", note: "", done: false, sort: now, linkedEntryId: "", status: "planned",
                      planBTitle: "", planBPlace: "", planBNote: "", usingPlanB: false, verifyNote: "", createdAt: now, updatedAt: now,
                    });
                  }}>＋ {t(tpl.key)}</button>
                ))}
                <button type="button" className={btnCls} onClick={() => setItinForm({ initial: null, date: dayFilter === "all" ? (days[0] ?? activity.startDate) : dayFilter })}>＋ {t("addItin")}</button>
              </div>
            </Section>
            {itinForm && (
              <Section title={itinForm.initial ? t("edit") : t("addItin")}>
                <ItineraryForm t={t} activity={activity} mode={settings.mode} initial={itinForm.initial} defaultDate={itinForm.date}
                  onSave={saveItin} onCancel={() => setItinForm(null)} />
              </Section>
            )}
            {days.filter((d) => dayFilter === "all" || d === dayFilter).map((day) => {
              const dayItems = items.filter((i) => i.date === day && i.status !== "cancelled").sort((a, b) => a.sort - b.sort || a.startTime.localeCompare(b.startTime));
              const dayEst = dayItems.filter((i) => i.status !== "skipped").reduce((s, i) => s + estCents(i), 0);
              const dayActual = entries.filter((e) => e.date === day && e.kind === "expense").reduce((s, e) => s + e.amountCents, 0);
              return (
                <Section key={day} title={day}>
                  <p className="num mb-2 text-sm text-[var(--dim)]">{t("estTotal")}: {F(dayEst, activity.currency)} · {t("actualTotal")}: {F(dayActual, activity.currency)}</p>
                  {dayItems.length === 0 ? <p className="text-[var(--dim)]">{t("noData")}</p> : (
                    <ul className="grid gap-3 md:grid-cols-2">
                      {dayItems.map((i, idx) => (
                        <li key={i.id} className={`rounded-xl border border-[var(--border)] p-3 ${i.status === "skipped" ? "opacity-50" : ""}`}>
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <span className="num font-bold">{i.startTime}–{i.endTime}{activity.timezone && activity.timezone !== "Asia/Hong_Kong" ? <span className="block text-xs font-normal text-[var(--dim)]">{t("hkTime")} {hkTime(i.date, i.startTime, activity.timezone)}</span> : null}</span>
                            <span className={`font-semibold ${i.status === "done" ? "line-through" : ""}`}>{i.title}</span>
                            <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5 text-xs">{catLabel(t, i.category)}</span>
                            <span className="text-xs text-[var(--dim)]">{t(i.status === "done" ? "statusDone" : i.status === "skipped" ? "statusSkipped" : "statusPlanned")}{i.usingPlanB ? " · Plan B" : ""}</span>
                            {estCents(i) > 0 && <span className="num ml-auto font-semibold">{F(estCents(i), activity.currency)}</span>}
                          </div>
                          {(i.place || i.transport || i.duration) && <p className="mt-1 text-sm text-[var(--dim)]">{[i.place, i.transport, i.duration].filter(Boolean).join(" · ")}</p>}
                          {i.participantIds.length > 0 && (
                            <p className="num text-sm text-[var(--dim)]">
                              {t("selectedPeople")}: {i.participantIds.map((id) => `${nameOf(id)} (${i.shares[id] ?? 0}${t("share")})`).join(" · ")}
                              {estCents(i) > 0 ? ` · ${shareRatio(activity.participants.map((pp) => i.shares[pp.id] ?? 0))}` : ""}
                            </p>
                          )}
                          {i.note && <p className="text-sm">{i.note}</p>}
                          {i.verifyNote && <p className="text-sm font-medium text-[var(--bad)]">{t("verifyNeeded")}: {i.verifyNote}</p>}
                          {i.bookingRef && <p className="text-sm">{i.bookingRef}</p>}
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button type="button" className={ghostCls} aria-label={`${t("moveUp")} ${i.title}`} disabled={idx === 0} onClick={() => {
                              const prev = dayItems[idx - 1]; if (!prev) return;
                              mutateItinerary(`${t("moveUp")}: ${i.title}`, (list) => list.map((x) => x.id === i.id ? { ...x, sort: prev.sort, updatedAt: Date.now() } : x.id === prev.id ? { ...x, sort: i.sort, updatedAt: Date.now() } : x));
                            }}>↑</button>
                            <button type="button" className={ghostCls} aria-label={`${t("moveDown")} ${i.title}`} disabled={idx === dayItems.length - 1} onClick={() => {
                              const next = dayItems[idx + 1]; if (!next) return;
                              mutateItinerary(`${t("moveDown")}: ${i.title}`, (list) => list.map((x) => x.id === i.id ? { ...x, sort: next.sort, updatedAt: Date.now() } : x.id === next.id ? { ...x, sort: i.sort, updatedAt: Date.now() } : x));
                            }}>↓</button>
                            <button type="button" className={ghostCls} onClick={() => setItinForm({ initial: i, date: i.date })}>{t("edit")}</button>
                            <button type="button" className={ghostCls} onClick={() => mutateItinerary(`${t("copyItem")}: ${i.title}`, (list) => [...list, { ...i, id: uid(), linkedEntryId: "", sort: Date.now(), createdAt: Date.now(), updatedAt: Date.now() }])}>{t("copyItem")}</button>
                            <button type="button" className={ghostCls} aria-pressed={i.status === "done"} onClick={() => mutateItinerary(`${t("done")}: ${i.title}`, (list) => list.map((x) => x.id === i.id ? { ...x, status: x.status === "done" ? "planned" : "done", done: x.status !== "done", updatedAt: Date.now() } : x))}>{t("done")}</button>
                            <button type="button" className={ghostCls} aria-pressed={i.status === "skipped"} onClick={() => mutateItinerary(`${t("skip")}: ${i.title}`, (list) => list.map((x) => x.id === i.id ? { ...x, status: x.status === "skipped" ? "planned" : "skipped", updatedAt: Date.now() } : x))}>{t("skip")}</button>
                            <button type="button" className={ghostCls} onClick={() => mutateItinerary(`${t("statusCancelled")}: ${i.title}`, (list) => list.map((x) => x.id === i.id ? { ...x, status: "cancelled", updatedAt: Date.now() } : x))}>{t("statusCancelled")}</button>
                            {i.planBTitle && (
                              <button type="button" className={ghostCls} onClick={() => mutateItinerary(`${t("switchPlanB")}: ${i.title}`, (list) => list.map((x) => x.id === i.id ? {
                                ...x, title: x.planBTitle, place: x.planBPlace, note: x.planBNote,
                                planBTitle: x.title, planBPlace: x.place, planBNote: x.note,
                                usingPlanB: !x.usingPlanB, updatedAt: Date.now(),
                              } : x))}>{i.usingPlanB ? t("backPlanA") : t("switchPlanB")}</button>
                            )}
                            <button type="button" className={ghostCls} onClick={() => setShiftFor(shiftFor === i.id ? "" : i.id)}>{t("delayShift")}</button>
                            <label className="flex items-center gap-1 text-sm">{t("moveToDay")}
                              <input aria-label={`${t("moveToDay")} ${i.title}`} type="date" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2" value={i.date}
                                onChange={(e) => { if (e.target.value) mutateItinerary(`${t("moveToDay")}: ${i.title} → ${e.target.value}`, (list) => list.map((x) => x.id === i.id ? { ...x, date: e.target.value, updatedAt: Date.now() } : x)); }} />
                            </label>
                            {i.place && <a className={`${ghostCls} inline-flex items-center`} target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(i.place)}`}>{t("mapSearch")}</a>}
                            {i.linkedEntryId
                              ? <span className="self-center text-sm font-medium text-[var(--good)]">✓ {t("linked")}</span>
                              : <button type="button" className={btnCls} onClick={() => {
                                  setTab("entries");
                                  setEntryForm({ initial: null, preset: { date: i.date, title: i.title, category: EXPENSE_CATS.includes(i.category) ? i.category : "other", amount: i.estAmount, currency: i.estCurrency, rate: i.estRate, shares: i.shares, itineraryId: i.id } });
                                }}>{t("toExpense")}</button>}
                          </div>
                          {shiftFor === i.id && (() => {
                            const affected = dayItems.slice(idx);
                            const mins = num(shiftMins);
                            const preview = affected.map((x) => ({ x, s: shiftTime(x.startTime, mins), e: shiftTime(x.endTime, mins) }));
                            const conflicts = preview.filter((p) => p.s.overflow || p.e.overflow).map((p) => p.x.title);
                            const overlaps2 = findOverlaps(preview.map((p) => ({ date: day, startTime: p.s.text, endTime: p.e.text, title: p.x.title })));
                            return (
                              <div className="mt-3 rounded-xl bg-[var(--surface2)] p-3">
                                <label className="flex items-center gap-2">{t("shiftMinutes")}
                                  <input aria-label={t("shiftMinutes")} type="number" step="5" className="w-24 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-2" value={shiftMins} onChange={(e) => setShiftMins(e.target.value)} />
                                </label>
                                <p className="mt-2 font-semibold">{t("affectedItems")} ({affected.length})</p>
                                <ul className="num text-sm">{preview.map((p) => <li key={p.x.id}>{p.x.title}: {p.x.startTime}–{p.x.endTime} → {p.s.text}–{p.e.text}</li>)}</ul>
                                {(conflicts.length > 0 || overlaps2.length > 0) && <p role="alert" className="font-medium text-[var(--bad)]">{t("timeConflict")}: {[...conflicts, ...overlaps2].join("; ")}</p>}
                                <div className="mt-2 flex gap-2">
                                  <button type="button" className={btnCls} onClick={() => {
                                    mutateItinerary(`${t("delayShift")} ${mins}m: ${i.title}`, (list) => list.map((x) => {
                                      const p = preview.find((y) => y.x.id === x.id);
                                      return p ? { ...x, startTime: p.s.text, endTime: p.e.text, updatedAt: Date.now() } : x;
                                    }));
                                    setShiftFor("");
                                  }}>{t("applyShift")}</button>
                                  <button type="button" className={ghostCls} onClick={() => setShiftFor("")}>{t("cancel")}</button>
                                </div>
                              </div>
                            );
                          })()}
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
              );
            })}
            {items.some((i) => i.status === "cancelled") && (
              <Section title={t("cancelledItems")}>
                <ul className="space-y-2">
                  {items.filter((i) => i.status === "cancelled").map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center gap-2">
                      <span className="num">{i.date} {i.startTime}</span><span className="line-through">{i.title}</span>
                      <button type="button" className={ghostCls} onClick={() => mutateItinerary(`${t("restoreItem")}: ${i.title}`, (list) => list.map((x) => x.id === i.id ? { ...x, status: "planned", updatedAt: Date.now() } : x))}>{t("restoreItem")}</button>
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            <Section title={t("passCompare")}>
              <PassCompare t={t} currency={activity.currency} />
            </Section>
            <Section title={t("aiGen")}>
              <AiPanel t={t} activity={activity} items={items} slots={slots} onAccept={(drafts) => {
                const now = Date.now();
                mutateItinerary(`${t("aiDraft")}: +${drafts.length}`, (list) => [...list, ...drafts.map((d, k) => ({
                  id: uid(), activityId: activity.id, date: d.date, startTime: d.startTime, endTime: d.endTime,
                  title: d.title, category: d.category, place: d.place, transport: d.transport, duration: d.duration,
                  participantIds: activity.participants.filter((p) => participantActiveOn(p, d.date) && p.defaultShare > 0).map((p) => p.id),
                  estAmount: d.estAmount, estCurrency: d.estCurrency || activity.currency, estRate: 1,
                  estPayerId: activity.participants[0]?.id ?? "",
                  shares: Object.fromEntries(activity.participants.map((p) => [p.id, participantActiveOn(p, d.date) ? p.defaultShare : 0])),
                  bookingRef: "", link: "", note: d.note, done: false, sort: now + k, linkedEntryId: "",
                  status: "planned" as const, planBTitle: "", planBPlace: "", planBNote: "", usingPlanB: false,
                  verifyNote: d.verifyNote, createdAt: now, updatedAt: now,
                }))]);
                setNotice(`${t("aiDraft")}: +${drafts.length}`);
              }} />
            </Section>
            <Section title={t("updateSummary")}>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btnCls} onClick={() => void exportItinPng()}>{t("downloadItinPng")}</button>
                <button type="button" className={ghostCls} onClick={() => downloadBlob(itineraryCsv(activity, activeItems, t), `${activity.name}-itinerary.csv`)}>{t("downloadItinCsv")}</button>
                <button type="button" className={ghostCls} onClick={() => downloadBlob(itineraryIcs(activity, activeItems), `${activity.name}.ics`)}>{t("downloadIcs")}</button>
                <button type="button" className={ghostCls} onClick={() => { void navigator.clipboard?.writeText(`${activity.name}\n${itinText()}`).then(() => setNotice(t("copied"))); }}>{t("copyText")}</button>
              </div>
            </Section>
            <Section title={t("historyTitle")}>
              {store.history.filter((h) => h.activityId === activity.id).length === 0 ? <p className="text-[var(--dim)]">{t("noData")}</p> : (
                <ul className="space-y-2">
                  {store.history.filter((h) => h.activityId === activity.id).slice(0, 20).map((h) => (
                    <li key={h.id} className="flex flex-wrap items-center gap-2">
                      <span className="num text-sm text-[var(--dim)]">{new Date(h.at).toLocaleString()}</span>
                      <span className="min-w-0 flex-1">{h.summary}</span>
                      <button type="button" className={ghostCls} onClick={() => {
                        askConfirm(t("confirmDelete"), () => setStore((s) => {
                          const withHist = pushHistory(s, activity.id, `${t("restoreVersion")}: ${h.summary}`);
                          return {
                            ...withHist,
                            itinerary: [...withHist.itinerary.filter((i) => i.activityId !== activity.id), ...h.snapshot.map((i) => ({ ...i, updatedAt: Date.now() }))],
                            activities: h.participantsSnapshot ? withHist.activities.map((a) => a.id === activity.id ? { ...a, participants: h.participantsSnapshot ?? a.participants } : a) : withHist.activities,
                          };
                        }));
                      }}>{t("restoreVersion")}</button>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </>
        )}

        {activity && tab === "entries" && (
          <>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t("date")}>
              <button type="button" aria-pressed={dayFilter === "all"} className={dayFilter === "all" ? btnCls : ghostCls} onClick={() => setDayFilter("all")}>{t("allDays")}</button>
              {days.map((d) => (
                <button key={d} type="button" aria-pressed={dayFilter === d} className={dayFilter === d ? btnCls : ghostCls} onClick={() => setDayFilter(d)}>{d.slice(5)}</button>
              ))}
              <button type="button" className={btnCls} onClick={() => setEntryForm({ initial: null, preset: dayFilter !== "all" ? { date: dayFilter } : undefined })}>＋ {t("addEntry")}</button>
            </div>
            <Section title={t("aiTextEntry")}>
              <p className="mb-2 text-sm text-[var(--dim)]">{t("aiHint")}</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input aria-label={t("aiTextEntry")} className={inputCls} placeholder={t("textEntryHint")} value={aiEntryText} onChange={(e) => setAiEntryText(e.target.value)} />
                <button type="button" className={ghostCls} onClick={() => {
                  const SR = (window as unknown as { webkitSpeechRecognition?: new () => { lang: string; onresult: ((e: { results: { [k: number]: { [k: number]: { transcript: string } } } }) => void) | null; start: () => void } }).webkitSpeechRecognition;
                  if (!SR) { setNotice(t("voiceInput")); return; }
                  const rec = new SR(); rec.lang = "yue-Hant-HK";
                  rec.onresult = (e) => setAiEntryText(e.results[0]?.[0]?.transcript ?? "");
                  rec.start();
                }}>{t("voiceInput")}</button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button type="button" className={btnCls} disabled={aiEntryBusy || !aiEntryText.trim() || !slots.some(slotReady)}
                  onClick={() => {
                    const slot = slots.find(slotReady); if (!slot) return;
                    askConfirm(`${t("sendPreview")} ${slot.name} · ${slot.model} — ${aiEntryText}`, () => {
                    setAiEntryBusy(true);
                    void textEntryDraft(slot, aiEntryText, activity.participants.map((pp) => pp.name), today, new AbortController().signal)
                      .then((d) => {
                        const payer = activity.participants.find((pp) => pp.name === d.payerName);
                        const hasAiShares = Object.keys(d.sharesByName).length > 0;
                        const shares = Object.fromEntries(activity.participants.map((pp) => [
                          pp.id,
                          hasAiShares ? (d.sharesByName[pp.name] ?? 0) : (participantActiveOn(pp, d.date || today) ? pp.defaultShare : 0),
                        ]));
                        setEntryForm({ initial: null, preset: { date: d.date || today, title: d.title, category: d.category, amount: d.amount, currency: d.currency || activity.currency, payerId: payer?.id, shares, note: d.note } });
                      })
                      .catch((e: unknown) => setNotice(e instanceof AiError && e.kind === "format" ? t("aiBadFormat") : t("aiConnFail")))
                      .finally(() => setAiEntryBusy(false));
                    }, t("confirmSend"));
                  }}>{aiEntryBusy ? t("generating") : t("aiTextEntry")}</button>
                <label className={`${ghostCls} inline-flex cursor-pointer items-center`}>
                  {t("aiReceipt")}
                  <input aria-label={t("aiReceipt")} type="file" accept="image/*" className="hidden" onChange={(e) => {
                    const f = e.target.files?.[0]; e.target.value = "";
                    const slot = slots.find(slotReady);
                    if (!f) return;
                    void compressImage(f).then((dataUrl) => {
                      if (!slot) { setEntryForm({ initial: null, preset: { receiptDataUrl: dataUrl } }); return; }
                      askConfirm(`${t("sendPreview")} ${slot.name} · ${slot.model} — ${t("receipt")}`, () => {
                      setAiEntryBusy(true);
                      void receiptDraft(slot, dataUrl, new AbortController().signal)
                        .then((d) => setEntryForm({ initial: null, preset: { date: d.date || today, title: d.title, category: d.category, amount: d.amount, currency: d.currency || activity.currency, receiptDataUrl: dataUrl, note: d.note } }))
                        .catch(() => { setNotice(t("aiBadFormat")); setEntryForm({ initial: null, preset: { receiptDataUrl: dataUrl } }); })
                        .finally(() => setAiEntryBusy(false));
                      }, t("confirmSend"));
                    });
                  }} />
                </label>
                {!slots.some(slotReady) && <span className="text-sm text-[var(--dim)]">{t("noKeyHint")}</span>}
              </div>
            </Section>
            {entryForm && (
              <div className="fixed inset-0 z-20 overflow-y-auto bg-[var(--bg)] p-3 pb-6 sm:p-5 lg:inset-y-4 lg:left-auto lg:right-4 lg:w-[30rem] lg:rounded-3xl lg:border lg:border-[var(--border)] lg:shadow-2xl" role="dialog" aria-modal="true" aria-label={t("addEntry")}>
              <Section title={entryForm.initial ? t("edit") : t("addEntry")}>
                <EntryForm t={t} activity={activity} mode={settings.mode} initial={entryForm.initial} preset={entryForm.preset}
                  recentCombos={recentCombos}
                  onSave={saveEntry} onCancel={() => setEntryForm(null)} />
              </Section>
              </div>
            )}
            <FxBatch t={t} activity={activity} entries={sharedEntries}
              onApply={(updates) => askConfirm(
                `${t("fxApplyBatch")}: ${updates.length} ${t("entriesCount")} · ${t("fxLocked")}`,
                () => applyFxBatch(updates), t("fxApplyBatch"))} />
            <Section title={t("balances")}>{balanceList}</Section>
            <Section title={`${t("entries")} (${entries.length} ${t("entriesCount")})`}>
              {entries.length === 0 ? <p className="text-[var(--dim)]">{t("noData")}</p> : (
                <ul className="grid gap-3 md:grid-cols-2">
                  {entries.filter((e) => dayFilter === "all" || e.date === dayFilter)
                    .slice().sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt).map((e, eIdx, eArr) => {
                      const order = activity.participants.map((p) => p.id);
                      const alloc = allocation(e, order);
                      return (
                        <>
                        {(eIdx === 0 || eArr[eIdx - 1]?.date !== e.date) && (
                          <li key={`d-${e.date}`} className="num pt-1 text-base font-bold md:col-span-2">{e.date}</li>
                        )}
                        <li key={e.id} className="rounded-2xl border border-[var(--border)] p-3">
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <span className="num text-sm text-[var(--dim)]">{e.date}</span>
                            <span className="font-semibold">{e.title}</span>
                            <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5 text-xs">{t(e.kind === "expense" ? "expense" : e.kind === "pool" ? "pool" : "refund")} · {catLabel(t, e.category)}{e.visibility === "private" ? ` · ${t("privateExpense")}` : ""}{e.paymentMethod ? ` · ${t(e.paymentMethod === "card" ? "methodCard" : e.paymentMethod === "epay" ? "methodEpay" : e.paymentMethod === "bank" ? "methodBank" : "methodCash")}` : ""}</span>
                            <span className={`num ml-auto font-bold ${e.kind === "expense" ? "text-[var(--bad)]" : "text-[var(--good)]"}`}>{F(e.amountCents, activity.currency)}</span>
                          </div>
                          {e.origCurrency !== activity.currency && (
                            <p className="num text-sm text-[var(--dim)]">
                              {e.origCurrency} {e.origAmount} × {e.rate}
                              {e.fxSource ? ` · ${t("fxSource")}: ${e.fxSource === "manual" ? t("fxManual") : e.fxSource}` : ""}
                              {e.fxAt ? ` · ${e.fxAt}` : ""} · {t("fxLocked")}
                            </p>
                          )}
                          <p className="num mt-1 text-sm">
                            {Object.entries(e.payers).filter(([, v]) => v !== 0).map(([id, v]) => `${nameOf(id)} ${F(v)}`).join(" · ")}
                            {e.kind === "pool" && e.holderId ? ` · ${t("holder")}: ${nameOf(e.holderId)}` : ""}
                          </p>
                          {e.kind !== "pool" && (
                            <p className="num text-sm text-[var(--dim)]">
                              <span className="font-semibold">
                                {t(e.splitMethod === "percent" ? "splitPercent" : e.splitMethod === "fixed" ? "splitFixed" : e.splitMethod === "adjust" ? "splitAdjust" : "splitShares")}
                                {(e.splitMethod === "shares" || e.splitMethod === "adjust") ? ` ${shareRatio(order.map((id) => e.shares[id] ?? 0))}` : ""}
                                {" · "}
                              </span>
                              {order.filter((id) => (alloc[id] ?? 0) !== 0 || (e.shares[id] ?? 0) > 0 || (e.percents[id] ?? 0) > 0).map((id) => {
                                const detail = e.splitMethod === "percent"
                                  ? ` (${e.percents[id] ?? 0}%)`
                                  : e.splitMethod === "fixed"
                                    ? ` (${t("fixedAmt")} ${F(e.fixedCents[id] ?? 0)})`
                                    : e.splitMethod === "adjust"
                                      ? ` (${e.shares[id] ?? 0}${t("share")}${(e.adjustCents[id] ?? 0) !== 0 ? ` ${F(e.adjustCents[id] ?? 0)}` : ""})`
                                      : ` (${e.shares[id] ?? 0}${t("share")})`;
                                return `${nameOf(id)} ${F(alloc[id] ?? 0)}${detail}`;
                              }).join(" · ")}
                            </p>
                          )}
                          {e.note && <p className="text-sm">{e.note}</p>}
                          {e.receiptDataUrl && <img src={e.receiptDataUrl} alt={t("receipt")} className="mt-2 max-h-48 rounded-xl border border-[var(--border)]" />}
                          <div className="mt-2 flex gap-2">
                            <button type="button" className={ghostCls} onClick={() => setEntryForm({ initial: e })}>{t("edit")}</button>
                            <button type="button" className={ghostCls} onClick={() => askConfirm(t("confirmDelete"), () =>
                              setStore((s) => ({ ...s, entries: s.entries.filter((x) => x.id !== e.id), itinerary: s.itinerary.map((i) => i.linkedEntryId === e.id ? { ...i, linkedEntryId: "" } : i) })))}>{t("delete")}</button>
                          </div>
                        </li>
                        </>
                      );
                    })}
                </ul>
              )}
            </Section>
          </>
        )}

        {activity && tab === "report" && (
          <>
            {renderReportBlock(false)}
            <Section title={t("repayment")} action={<button type="button" className={btnCls} onClick={() => setRepayPreset(repayPreset === undefined ? null : undefined)}>＋ {t("addRepayment")}</button>}>
              <p className="mb-2 text-sm text-[var(--dim)]">{t("partialNote")}</p>
              {repayPreset !== undefined && (
                <RepayForm key={repayPreset?.settlementKey ?? "manual"} t={t} activity={activity} preset={repayPreset}
                  onCancel={() => setRepayPreset(undefined)}
                  onSave={(r) => {
                    setStore((s) => ({
                      ...s,
                      activities: s.activities.map((a) => a.id === activity.id ? { ...a, updatedAt: Date.now() } : a),
                      repayments: [...s.repayments, r],
                    }));
                    setRepayPreset(undefined);
                  }} />
              )}
              {repayments.length === 0 ? <p className="text-[var(--dim)]">{t("noData")}</p> : (
                <ul className="space-y-2">
                  {repayments.slice().sort((a, b) => b.date.localeCompare(a.date)).map((r) => (
                    <li key={r.id} className={`flex flex-wrap items-center gap-2 ${r.voided ? "opacity-50 line-through" : ""}`}>
                      <span className="num text-sm">{r.date}</span>
                      <span className="font-medium">{nameOf(r.fromId)} {t("paysTo")} {nameOf(r.toId)}</span>
                      <span className="num font-bold">{F(r.amountCents, activity.currency)}</span>
                      <span className="text-sm text-[var(--dim)]">
                        {t(r.method === "card" ? "methodCard" : r.method === "epay" ? "methodEpay" : r.method === "bank" ? "methodBank" : "methodCash")}
                        {r.settlementLabel ? ` · ${t("settlementLinked")}: ${r.settlementLabel}` : ""}
                        {r.note ? ` · ${r.note}` : ""}{r.voided ? ` · ${t("voided")}` : ""}
                      </span>
                      <label className="flex items-center gap-1 text-sm">
                        <input type="checkbox" className="h-5 w-5" checked={r.confirmed} aria-label={`${t("confirmed")} ${nameOf(r.fromId)}`}
                          onChange={(e) => setStore((s) => ({ ...s, repayments: s.repayments.map((x) => x.id === r.id ? { ...x, confirmed: e.target.checked, updatedAt: Date.now() } : x) }))} />
                        {t("confirmed")}
                      </label>
                      <button type="button" className={ghostCls} onClick={() => setStore((s) => ({ ...s, repayments: s.repayments.map((x) => x.id === r.id ? { ...x, voided: !x.voided, updatedAt: Date.now() } : x) }))}>{r.voided ? t("unvoid") : t("voidIt")}</button>
                      <button type="button" className={ghostCls} onClick={() => askConfirm(t("confirmDelete"), () => setStore((s) => ({ ...s, repayments: s.repayments.filter((x) => x.id !== r.id) })))}>{t("delete")}</button>
                    </li>
                  ))}
                </ul>
              )}
              <button type="button" className={`${ghostCls} mt-3`} onClick={() => speak(`${t("settlement")}: ${settlementLines(activity, sharedEntries, t, repayments).join("。") || t("noTransfer")}`)}>🔊 {t("readAloud")}</button>
            </Section>
            <Section title={t("groupBalances")}>
              {(() => {
                const groups = new Map<string, number>();
                activity.participants.forEach((pp) => {
                  const key = pp.guardianId ? nameOf(pp.guardianId) : (pp.group || pp.name);
                  groups.set(key, (groups.get(key) ?? 0) + (tot[pp.id]?.balance ?? 0));
                });
                const debtors = [...groups.entries()].filter(([, v]) => v < 0).map(([k, v]) => ({ k, amt: -v })).sort((a, b) => b.amt - a.amt);
                const creditors = [...groups.entries()].filter(([, v]) => v > 0).map(([k, v]) => ({ k, amt: v })).sort((a, b) => b.amt - a.amt);
                const transfers: string[] = [];
                let i = 0, j = 0;
                while (i < debtors.length && j < creditors.length) {
                  const d = debtors[i], c = creditors[j]; if (!d || !c) break;
                  const pay = Math.min(d.amt, c.amt);
                  transfers.push(`${d.k} ${t("paysTo")} ${c.k} ${F(pay, activity.currency)}`);
                  d.amt -= pay; c.amt -= pay; if (d.amt === 0) i++; if (c.amt === 0) j++;
                }
                return <>
                  <ul className="num space-y-1">{[...groups.entries()].map(([k, v]) => <li key={k} className="flex justify-between"><span>{k}</span><span className="font-semibold">{F(v, activity.currency)}</span></li>)}</ul>
                  <h3 className="mb-1 mt-3 font-semibold">{t("settleByGroup")}</h3>
                  {transfers.length ? <ul className="num space-y-1">{transfers.map((x, k) => <li key={k} className="font-semibold">{x}</li>)}</ul> : <p>{t("noTransfer")}</p>}
                </>;
              })()}
            </Section>
            <Section title={t("poolWallet")}>
              <ul className="num space-y-1">
                {activity.participants.filter((pp) => (tot[pp.id]?.poolHeld ?? 0) > 0 || (tot[pp.id]?.poolIn ?? 0) > 0).map((pp) => (
                  <li key={pp.id} className="flex flex-wrap justify-between gap-2">
                    <span>{pp.name}</span>
                    <span>{t("poolIn")} {F(tot[pp.id]?.poolIn ?? 0)} · {t("poolHeld")} {F(tot[pp.id]?.poolHeld ?? 0, activity.currency)}</span>
                  </li>
                ))}
              </ul>
              <Field label={t("foreignCash")}>
                <input aria-label={t("foreignCash")} className={inputCls} defaultValue={activity.foreignCash ?? ""}
                  onBlur={(e) => setStore((s) => ({ ...s, activities: s.activities.map((a) => a.id === activity.id ? { ...a, foreignCash: e.target.value, updatedAt: Date.now() } : a) }))} />
              </Field>
              <button type="button" className={`${ghostCls} mt-2`} onClick={() => { setTab("entries"); setEntryForm({ initial: null, preset: { title: t("exchangeBack"), category: "other", date: today } }); }}>{t("exchangeBack")}</button>
            </Section>
            <Section title={t("taxRefund")}>
              {sharedEntries.filter((e) => e.taxRefundStatus).length === 0 ? <p className="text-[var(--dim)]">{t("noData")}</p> : (
                <ul className="num space-y-1">
                  {sharedEntries.filter((e) => e.taxRefundStatus).map((e) => (
                    <li key={e.id} className="flex flex-wrap justify-between gap-2">
                      <span>{e.date} {e.title}</span>
                      <span>{t(e.taxRefundStatus === "received" ? "taxReceived" : e.taxRefundStatus === "applied" ? "taxApplied" : "taxExpected")} {F(e.taxRefundCents, activity.currency)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-1 text-sm text-[var(--dim)]">{t("pendingRefundWarn")}</p>
            </Section>
            <Section title={`${t("preCheck")} · ${t("lockReport")}`}>
              {(() => {
                const dupKeys = new Map<string, number>();
                sharedEntries.forEach((e) => { const k = `${e.date}|${e.title}|${e.amountCents}`; dupKeys.set(k, (dupKeys.get(k) ?? 0) + 1); });
                const dups = [...dupKeys.values()].filter((v) => v > 1).length;
                const unconf = repayments.filter((r) => !r.voided && !r.confirmed).length;
                const pend = sharedEntries.filter((e) => e.refundable === "pending_refund" || (e.taxRefundStatus && e.taxRefundStatus !== "received")).length;
                const lockedHere = store.locked.filter((l) => l.activityId === activity.id).sort((a, b) => b.version - a.version);
                const last = lockedHere[0];
                return <>
                  <ul className="space-y-1">
                    <li>{dups ? `⚠ ${t("duplicateWarn")}: ${dups}` : `✓ ${t("duplicateWarn")}`}</li>
                    <li>{unconf ? `⚠ ${t("unconfirmedRepay")}: ${unconf}` : `✓ ${t("unconfirmedRepay")}`}</li>
                    <li>{pend ? `⚠ ${t("pendingRefundWarn")}: ${pend}` : `✓ ${t("pendingRefundWarn")}`}</li>
                  </ul>
                  <button type="button" className={`${btnCls} mt-3`} onClick={() => setStore((s) => ({
                    ...s, locked: [...s.locked, {
                      id: uid(), activityId: activity.id, at: Date.now(), version: (last?.version ?? 0) + 1,
                      totalCents: actualTotal,
                      balances: Object.fromEntries(activity.participants.map((pp) => [pp.id, tot[pp.id]?.balance ?? 0])),
                      note: BRAND,
                    }],
                  }))}>{t("lockReport")} v{(last?.version ?? 0) + 1}</button>
                  {lockedHere.length > 0 && (
                    <ul className="num mt-3 space-y-2">
                      {lockedHere.map((l) => (
                        <li key={l.id} className="rounded-xl border border-[var(--border)] p-3">
                          <span className="font-bold">v{l.version}</span> {new Date(l.at).toLocaleString()} · {F(l.totalCents, activity.currency)}
                          <span className="block text-sm">{activity.participants.map((pp) => `${pp.name} ${F(l.balances[pp.id] ?? 0)}`).join(" · ")}</span>
                          {l.version === last?.version && activity.participants.some((pp) => (tot[pp.id]?.balance ?? 0) !== (l.balances[pp.id] ?? 0)) && (
                            <span className="block text-sm font-medium text-[var(--bad)]">{t("balanceChange")}: {activity.participants.filter((pp) => (tot[pp.id]?.balance ?? 0) !== (l.balances[pp.id] ?? 0)).map((pp) => `${pp.name} ${F((tot[pp.id]?.balance ?? 0) - (l.balances[pp.id] ?? 0))}`).join(" · ")}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </>;
              })()}
            </Section>
            <Section title={t("recap")}>
              <p className="num">{activity.destination} · {activity.startDate} – {activity.endDate} · {t("actualTotal")} {F(actualTotal, activity.currency)}</p>
              <h3 className="mb-1 mt-2 font-semibold">{t("byCategory")}</h3>
              <ul className="num space-y-1">
                {EXPENSE_CATS.map((c) => {
                  const sum = sharedEntries.filter((e) => e.kind === "expense" && e.category === c).reduce((x, e) => x + e.amountCents, 0);
                  return sum ? <li key={c} className="flex justify-between"><span>{catLabel(t, c)}</span><span>{F(sum, activity.currency)}</span></li> : null;
                })}
              </ul>
              <div className="mt-2 flex flex-wrap gap-2">
                {entries.filter((e) => e.receiptDataUrl).slice(0, 6).map((e) => (
                  <img key={e.id} src={e.receiptDataUrl} alt={e.title} className="h-24 w-24 rounded-xl object-cover" />
                ))}
              </div>
              <button type="button" className={`${btnCls} mt-3`} onClick={() => {
                void tablePng(`${activity.name} · ${t("recap")}`, `${BRAND} · ${activity.destination} · ${activity.startDate} – ${activity.endDate}`,
                  [t("category"), t("amount")],
                  EXPENSE_CATS.map((c) => [catLabel(t, c), fmt(sharedEntries.filter((e) => e.kind === "expense" && e.category === c).reduce((x, e) => x + e.amountCents, 0))]),
                  [[t("total"), fmt(actualTotal, activity.currency)], ...activity.participants.map((pp) => [pp.name, fmt(tot[pp.id]?.balance ?? 0)])],
                ).then((b) => downloadBlob(b, `${activity.name}-recap.png`));
              }}>{t("downloadRecap")}</button>
            </Section>
            <Section title={t("personal")}>
              {activity.participants.length > 4 && (
                <input aria-label={`${t("personal")} ${t("participantSearch")}`} className={`${inputCls} mb-2`}
                  placeholder={t("participantSearch")} value={peopleSearch} onChange={(e) => setPeopleSearch(e.target.value)} />
              )}
              <div className="mb-3 flex max-h-44 flex-wrap gap-2 overflow-y-auto" role="group" aria-label={t("personal")}>
                {activity.participants
                  .filter((p) => !peopleSearch.trim() || `${p.name} ${p.group}`.toLowerCase().includes(peopleSearch.trim().toLowerCase()))
                  .map((p) => (
                    <button key={p.id} type="button" aria-pressed={person?.id === p.id} className={person?.id === p.id ? btnCls : ghostCls} onClick={() => setPersonId(p.id)}>{p.name}</button>
                  ))}
              </div>
              {person && (
                <>
                  <dl className="num space-y-1">
                    {([["paid", tot[person.id]?.paid], ["burden", tot[person.id]?.burden], ["poolIn", tot[person.id]?.poolIn], ["poolHeld", tot[person.id]?.poolHeld], ["refundAlloc", tot[person.id]?.refundAlloc], ["refundGot", tot[person.id]?.refundGot], ["balance", tot[person.id]?.balance]] as [MsgKey, number | undefined][]).map(([k, v]) => (
                      <div key={k} className="flex justify-between"><dt>{t(k)}</dt><dd className="font-semibold">{F(v ?? 0, activity.currency)}</dd></div>
                    ))}
                  </dl>
                  <ul className="num mt-3 space-y-1 text-sm">
                    {entries.slice().sort((a, b) => a.date.localeCompare(b.date)).map((e) => {
                      const alloc = allocation(e, activity.participants.map((p) => p.id));
                      return <li key={e.id} className="flex flex-wrap justify-between gap-2"><span>{e.date} {e.title}</span><span>{F(alloc[person.id] ?? 0)} / {F(e.payers[person.id] ?? 0)}</span></li>;
                    })}
                  </ul>
                </>
              )}
            </Section>
            <Section title={t("download")}>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btnCls} onClick={() => void exportGridPng()}>{t("downloadPng")}</button>
                <button type="button" className={ghostCls} onClick={() => void exportPersonalPng()}>{t("downloadPersonalPng")}</button>
                <button type="button" className={ghostCls} onClick={() => { if (grid) downloadBlob(csvBlob([grid.headers, ...grid.rows, ...grid.footerRows]), `${activity.name}-summary.csv`); }}>{t("downloadCsv")}</button>
                <button type="button" className={ghostCls} onClick={() => downloadBlob(entriesCsv(activity, entries, t), `${activity.name}-entries.csv`)}>{t("downloadEntriesCsv")}</button>
                <button type="button" className={ghostCls} onClick={() => setPrintView(true)}>{t("printView")}</button>
              </div>
            </Section>
          </>
        )}

        {tab === "settings" && (
          <>
            <Section title={t("language")}>
              <div className="flex flex-wrap gap-2" role="group" aria-label={t("language")}>
                {([["zh-Hant", "繁體中文"], ["zh-Hans", "简体中文"], ["en", "English"]] as [Lang, string][]).map(([l, label]) => (
                  <button key={l} type="button" aria-pressed={settings.lang === l} className={settings.lang === l ? btnCls : ghostCls} onClick={() => setSettings({ lang: l })}>{label}</button>
                ))}
              </div>
              <h3 className="mb-1 mt-4 font-semibold">{t("mode")}</h3>
              <div className="flex flex-wrap gap-2" role="group" aria-label={t("mode")}>
                {([["simple", "simpleMode"], ["advanced", "advancedMode"]] as [Mode, MsgKey][]).map(([m, k]) => (
                  <button key={m} type="button" aria-pressed={settings.mode === m} className={settings.mode === m ? btnCls : ghostCls} onClick={() => setSettings({ mode: m })}>{t(k)}</button>
                ))}
              </div>
              <p className="mt-1 text-sm text-[var(--dim)]">{settings.mode === "simple" ? t("simpleHint") : t("advancedHint")}</p>
              <h3 className="mb-1 mt-4 font-semibold">{t("fontSize")}</h3>
              <div className="flex flex-wrap gap-2" role="group" aria-label={t("fontSize")}>
                {([["standard", "fontStandard"], ["large", "fontLarge"], ["xlarge", "fontXLarge"]] as const).map(([f, k]) => (
                  <button key={f} type="button" aria-pressed={settings.font === f} className={settings.font === f ? btnCls : ghostCls} onClick={() => setSettings({ font: f })}>{t(k)}</button>
                ))}
              </div>
              <label className="mt-4 flex items-center gap-2">
                <input type="checkbox" aria-label={t("reducedMotion")} className="h-6 w-6" checked={settings.reducedMotion} onChange={(e) => setSettings({ reducedMotion: e.target.checked })} />
                {t("reducedMotion")}
              </label>
            </Section>

            <Section title={t("selectActivity")}>
              <p className="num mb-2 text-sm text-[var(--dim)]">
                {store.activities.filter((a) => !a.isDemo).length} {t("importActivities")}
                {store.activities.some((a) => a.isDemo) ? ` · 1 ${t("demoActivity")}` : ""}
              </p>
              <ul className="space-y-3">
                {store.activities.map((a) => {
                  const entryCount = store.entries.filter((e) => e.activityId === a.id).length;
                  const itinCount = store.itinerary.filter((i) => i.activityId === a.id).length;
                  const lastBackup = a.lastBackupAt || store.lastBackupAt || Number(localStorage.getItem("cotrip-last-backup") ?? 0);
                  return (
                    <li key={a.id} className="rounded-xl border border-[var(--border)] p-3"
                      style={{ borderTop: `4px solid ${a.color || "var(--accent)"}` }}>
                      <div className="flex flex-wrap items-center gap-2">
                        <button type="button" className={activity?.id === a.id ? btnCls : ghostCls}
                          onClick={() => setStore((s) => ({ ...s, activeId: a.id }))}>
                          {a.emoji ? `${a.emoji} ` : ""}{a.name}
                        </button>
                        {a.isDemo && <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5 text-xs font-semibold">{t("demoActivity")}</span>}
                        {a.archived && <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5 text-xs">{t("archived")}</span>}
                        {a.hidden && <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5 text-xs">{t("hidden")}</span>}
                      </div>
                      <p className="num mt-2 text-sm text-[var(--dim)]">
                        {a.startDate} – {a.endDate} · {a.currency} · {a.participants.length} {t("participants")}
                        {" · "}{entryCount} {t("importEntries")} · {itinCount} {t("importItin")}
                      </p>
                      <p className="num text-sm text-[var(--dim)]">
                        {t("syncStatus")}: {t("localOnly")}
                        {" · "}{t("lastUpdated")}: {new Date(a.updatedAt).toLocaleString()}
                        {" · "}{t("lastBackup")}: {lastBackup ? new Date(lastBackup).toLocaleString() : t("neverBackedUp")}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button type="button" className={ghostCls} aria-pressed={copySourceId === a.id}
                          aria-label={`${t("copy")} ${a.name}`}
                          onClick={() => setCopySourceId(copySourceId === a.id ? "" : a.id)}>{t("copy")}</button>
                        <button type="button" className={ghostCls}
                          aria-label={`${a.archived ? t("unarchive") : t("archive")} ${a.name}`}
                          onClick={() => setStore((s) => ({ ...s, activities: s.activities.map((x) => x.id === a.id ? { ...x, archived: !x.archived, updatedAt: Date.now() } : x) }))}>
                          {a.archived ? t("unarchive") : t("archive")}
                        </button>
                        <button type="button" className={ghostCls}
                          aria-label={`${a.hidden ? t("showActivity") : t("hideActivity")} ${a.name}`}
                          onClick={() => setStore((s) => ({ ...s, activities: s.activities.map((x) => x.id === a.id ? { ...x, hidden: !x.hidden, updatedAt: Date.now() } : x) }))}>
                          {a.hidden ? t("showActivity") : t("hideActivity")}
                        </button>
                        {a.isDemo && (
                          <button type="button" className={ghostCls}
                            onClick={() => askConfirm(t("confirmDelete"), () => deleteActivityById(a.id))}>
                            {t("deleteDemo")}
                          </button>
                        )}
                        <button type="button" className={ghostCls}
                          aria-label={`${t("deleteActivity")} ${a.name}`}
                          onClick={() => askConfirm(t("confirmDelete"), () => deleteActivityById(a.id))}>
                          {t("deleteActivity")}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {(() => {
                const source = store.activities.find((a) => a.id === copySourceId);
                if (!source) return null;
                const sourceNames = new Set(source.participants.map((p) => p.name.trim().toLowerCase()));
                return (
                  <div className="mt-3">
                    <CopyActivityForm key={source.id} t={t} source={source}
                      knownPeople={knownPeopleFor(source.id).filter((k) => !sourceNames.has(k.name.trim().toLowerCase()))}
                      onCreate={(opts) => createCopiedActivity(source, opts)}
                      onCancel={() => setCopySourceId("")} />
                  </div>
                );
              })()}
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={btnCls} onClick={() => setActivityForm("new")}>＋ {t("newActivity")}</button>
                <button type="button" className={ghostCls} onClick={createDemo}>{t("createDemo")}</button>
              </div>
            </Section>

            <Section title={t("shareBackup")}>
              <p className="mb-2 text-sm text-[var(--dim)]">{t("backupHint")}</p>
              <label className="mb-3 flex items-start gap-2 text-sm font-medium">
                <input type="checkbox" className="mt-0.5 h-6 w-6" checked={includePaymentExport}
                  aria-label={t("includePaymentInExport")}
                  onChange={(e) => setIncludePaymentExport(e.target.checked)} />
                {t("includePaymentInExport")}
              </label>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btnCls} onClick={() => { const blob = backupBlob(); markBackup(); void shareOrDownload(blob, "cotrip-ledger-backup.json").then((r) => { if (r === "downloaded") setNotice(t("download")); }); }}>{t("shareBackup")}</button>
                <button type="button" className={ghostCls} onClick={() => { const blob = backupBlob(); markBackup(); downloadBlob(blob, "cotrip-ledger-backup.json"); }}>{t("exportJson")}</button>
                <button type="button" className={ghostCls} onClick={() => fileRef.current?.click()}>{t("importJson")}</button>
                <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" aria-label={t("importJson")}
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImportFile(f); e.target.value = ""; }} />
              </div>
              {(() => {
                const last = Number(localStorage.getItem("cotrip-last-backup") ?? 0);
                const stale = store.activities.length > 0 && (!last || Date.now() - last > 7 * 86400000);
                const zeroSum = !activity || Math.abs(activity.participants.reduce((sum, pp) => sum + (tot[pp.id]?.balance ?? 0), 0)) <= 1;
                return <>
                  {stale && <p role="alert" className="mt-2 rounded-xl bg-[var(--surface2)] p-3 font-medium">{t("backupReminder")}</p>}
                  <p className="mt-2 text-sm font-medium">{zeroSum ? `✓ ${t("integrityOk")}` : `⚠ ${t("integrityFail")}`}</p>
                </>;
              })()}
              <div className="mt-3 space-y-2">
                <Field label={t("backupPassword")}>
                  <input aria-label={t("backupPassword")} type="password" autoComplete="new-password" className={inputCls} value={backupPw} onChange={(e) => setBackupPw(e.target.value)} />
                </Field>
                <p className="text-sm text-[var(--dim)]">{t("forgotPassword")}</p>
                <button type="button" className={ghostCls} disabled={backupPw.length < 4} onClick={() => {
                  void backupBlob().text().then((plain) => encryptBackup(plain, backupPw)).then((cipher) => {
                    markBackup();
                    downloadBlob(new Blob([cipher], { type: "application/json" }), "cotrip-ledger-backup-encrypted.json");
                    setBackupPw("");
                  });
                }}>{t("encryptBackup")}</button>
              </div>
              {pendingEncrypted && (
                <div className="mt-3 space-y-2 rounded-xl bg-[var(--surface2)] p-3">
                  <p className="font-bold">{t("decryptImport")}</p>
                  <input aria-label={t("backupPassword")} type="password" className={inputCls} value={backupPw} onChange={(e) => setBackupPw(e.target.value)} />
                  <div className="flex gap-2">
                    <button type="button" className={btnCls} disabled={!backupPw} onClick={() => {
                      void decryptBackup(pendingEncrypted, backupPw)
                        .then((plain) => { parseImport(plain); setPendingEncrypted(null); setBackupPw(""); })
                        .catch(() => setNotice(t("wrongPassword")));
                    }}>{t("unlock")}</button>
                    <button type="button" className={ghostCls} onClick={() => setPendingEncrypted(null)}>{t("cancel")}</button>
                  </div>
                </div>
              )}
              {importData && (
                <div className="mt-3 space-y-2 rounded-xl bg-[var(--surface2)] p-3">
                  <p className="font-bold">{t("importPreview")} · {t("importDetail")}</p>
                  <p className="num text-sm">
                    {t("exportedAt")}: {importData.exportedAt || "-"}
                    {" · "}{importData.data.activities.length} {t("importActivities")}
                    {" · "}{importData.data.entries.length} {t("importEntries")}
                    {" · "}{importData.data.itinerary.length} {t("importItin")}
                  </p>
                  <ul className="num max-h-64 space-y-2 overflow-y-auto text-sm">
                    {importData.data.activities.map((a) => (
                      <li key={a.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2">
                        <span className="font-semibold">{a.emoji ? `${a.emoji} ` : ""}{a.name}</span>
                        {a.isDemo ? ` (${t("demoActivity")})` : ""}
                        <span className="block text-[var(--dim)]">
                          {a.startDate} – {a.endDate} · {a.currency} · {a.participants.length} {t("participants")}
                          {" · "}{importData.data.entries.filter((e) => e.activityId === a.id).length} {t("importEntries")}
                          {" · "}{importData.data.itinerary.filter((i) => i.activityId === a.id).length} {t("importItin")}
                          {" · "}{t("lastUpdated")}: {new Date(a.updatedAt).toLocaleString()}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={btnCls} onClick={() => {
                      // View only: keep the real store aside, never persist imported data.
                      setViewOnlyBackup(store);
                      setStore(importData.data);
                      setImportData(null);
                      setTab("overview");
                    }}>{t("viewOnly")}</button>
                    <button type="button" className={ghostCls} onClick={() => setImportData(null)}>{t("keepLocal")}</button>
                    <button type="button" className={ghostCls} onClick={() => { setStore(importData.data); setImportData(null); }}>{t("useImported")}</button>
                    <button type="button" className={ghostCls} onClick={() => { setStore((s) => mergeStores(s, importData.data)); setImportData(null); }}>{t("mergeImport")}</button>
                  </div>
                </div>
              )}
              <h3 className="mb-1 mt-4 font-semibold">{t("directConnect")} <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5 text-xs">{t("nextPhase")}</span></h3>
              <p className="text-sm text-[var(--dim)]">{t("directHint")}</p>
            </Section>

            <Section title={t("aiTitle")}>
              <p className="mb-2 text-sm text-[var(--dim)]">{t("aiHint")}</p>
              <p className="mb-3 text-sm text-[var(--dim)]">{t("presetHint")}</p>
              <div className="space-y-4">
                {slots.map((s, i) => (
                  <div key={i} className="rounded-xl border border-[var(--border)] p-3">
                    <p className="mb-2 font-semibold">{t("aiKeySlot")} {i + 1}{slotReady(s) ? "" : ` · ${t("aiNotEnabled")}`}</p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <Field label={t("provider")}><input aria-label={`${t("provider")} ${i + 1}`} className={inputCls} value={s.name}
                        onChange={(e) => setSlots(slots.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} /></Field>
                      <Field label={t("baseUrl")}><input aria-label={`${t("baseUrl")} ${i + 1}`} className={inputCls} value={s.baseUrl} placeholder="https://…/v1"
                        onChange={(e) => setSlots(slots.map((x, j) => j === i ? { ...x, baseUrl: e.target.value } : x))} /></Field>
                      <Field label={t("modelName")}><input aria-label={`${t("modelName")} ${i + 1}`} className={inputCls} value={s.model}
                        onChange={(e) => setSlots(slots.map((x, j) => j === i ? { ...x, model: e.target.value } : x))} /></Field>
                      <Field label={t("apiKey")}><input aria-label={`${t("apiKey")} ${i + 1}`} type="password" autoComplete="off" className={inputCls} value={s.key} placeholder={t("aiKeyPlaceholder")}
                        onChange={(e) => setSlots(slots.map((x, j) => j === i ? { ...x, key: e.target.value } : x))} /></Field>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button type="button" className={ghostCls} disabled={!s.baseUrl.trim()} onClick={() => {
                        setTestMsg({ ...testMsg, [i]: "…" });
                        void testConnection(s, new AbortController().signal)
                          .then(() => setTestMsg((m) => ({ ...m, [i]: t("connOk") })))
                          .catch((e: unknown) => setTestMsg((m) => ({ ...m, [i]: e instanceof AiError && e.kind === "auth" ? t("aiAuthFail") : e instanceof AiError && e.kind === "quota" ? t("aiQuota") : `${t("aiConnFail")} (${e instanceof Error ? e.message : ""})` })));
                      }}>{t("testConn")}</button>
                      {testMsg[i] && <span role="status" className="text-sm font-medium">{testMsg[i]}</span>}
                    </div>
                  </div>
                ))}
              </div>
              <button type="button" className={`${ghostCls} mt-3`} onClick={() => setSlots(slots.map((s) => ({ ...s, key: "" })))}>{t("clearKeys")}</button>
            </Section>

            <Section title={t("about")}>
              <div className="flex flex-wrap items-center gap-4">
                <Logo size={72} variant="light" />
                <Logo size={72} />
                <Logo size={72} variant="mono" />
                <div>
                  <p className="text-lg font-bold">{BRAND}</p>
                  <p className="text-sm text-[var(--dim)]">{t("trial")} · {t("trademarkNote")}</p>
                  <p className="mt-1 text-sm text-[var(--dim)]">{t("offlineNote")}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {[192, 512].map((size) => (
                      <button key={size} type="button" className={ghostCls} onClick={() => {
                        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0%" stop-color="#f9c65c"/><stop offset="100%" stop-color="#ff6f52"/></linearGradient></defs><rect width="100" height="100" rx="22" fill="#0e4f4f"/><path d="M50 95 C50 95 15 63 15 40 a35 35 0 1 1 70 0 C85 63 50 95 50 95 Z" fill="url(#g)"/><path d="M50 40 L27.4 31.8 A24 24 0 0 1 72.6 48.2 Z" fill="#f6b93b"/><path d="M50 40 L72.6 48.2 A24 24 0 0 1 47.9 63.9 Z" fill="#ff7a5c"/><path d="M50 40 L47.9 63.9 A24 24 0 0 1 27.4 31.8 Z" fill="#0e5a63"/><path d="M14 90 Q34 68 50 88" fill="none" stroke="#fff7ea" stroke-width="4" stroke-linecap="round" stroke-dasharray="0.1 7"/></svg>`;
                        const img = new Image();
                        img.onload = () => {
                          const canvas = document.createElement("canvas");
                          canvas.width = size; canvas.height = size;
                          canvas.getContext("2d")?.drawImage(img, 0, 0, size, size);
                          canvas.toBlob((b) => { if (b) downloadBlob(b, `cotrip-ledger-icon-${size}.png`); }, "image/png");
                        };
                        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
                      }}>{t("downloadIcon")} {size}×{size}</button>
                    ))}
                  </div>
                </div>
              </div>
              <h3 className="mb-1 mt-4 font-semibold">{t("pinLock")}</h3>
              <p className="mb-2 text-sm text-[var(--dim)]">{t("pinNote")}</p>
              <PinSettings t={t} />
            </Section>
            <Section title={t("csvImport")}>
              <CsvImport t={t} activity={activity} onImport={(newEntries) => {
                downloadBlob(backupBlob(), "cotrip-ledger-before-csv-import.json");
                setStore((s) => ({ ...s, entries: [...s.entries, ...newEntries] }));
                setNotice(`${t("csvImportBtn")}: +${newEntries.length}`);
              }} />
            </Section>
            <Section title={t("privacyTitle")}>
              <p className="text-sm">{t("privacyHint")}</p>
            </Section>
          </>
        )}
      </main>
      {activity && !activityForm && (
        <aside className="no-print fixed bottom-24 right-4 top-32 z-[5] hidden w-80 overflow-y-auto rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm lg:block" aria-label={t("balances")}>
          <h2 className="mb-2 text-lg font-bold">{t("balances")}</h2>
          {balanceList}
          <dl className="num mt-3 space-y-1 border-t border-[var(--border)] pt-3">
            <div className="flex justify-between"><dt>{t("todayExpense")}</dt><dd className="font-bold">{F(todayExpense, activity.currency)}</dd></div>
            <div className="flex justify-between"><dt>{t("actualTotal")}</dt><dd className="font-bold">{F(actualTotal, activity.currency)}</dd></div>
            {activity.budgetCents > 0 && <div className="flex justify-between"><dt>{t("remaining")}</dt><dd className="font-bold">{F(activity.budgetCents - actualTotal, activity.currency)}</dd></div>}
            <div className="flex justify-between"><dt>{t("settlement")}</dt><dd className="font-bold">{F(activity.participants.reduce((sum, pp) => sum + Math.max(0, tot[pp.id]?.balance ?? 0), 0), activity.currency)}</dd></div>
          </dl>
          <button type="button" className={`${btnCls} mt-3 w-full`} onClick={() => setTab("report")}>{t("settlement")} ›</button>
        </aside>
      )}

      {confirmState && (
        <div className="fixed inset-0 z-20 flex items-end justify-center bg-black/50 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label={confirmState.msg}>
          <div className="w-full max-w-sm rounded-2xl bg-[var(--surface)] p-5">
            <p className="mb-4 font-semibold">{confirmState.msg}</p>
            <div className="flex gap-2">
              <button type="button" className={btnCls} onClick={() => { confirmState.action(); setConfirmState(null); }}>{confirmState.label ?? t("delete")}</button>
              <button type="button" className={ghostCls} onClick={() => setConfirmState(null)}>{t("cancel")}</button>
            </div>
          </div>
        </div>
      )}
      {activity && !entryForm && !activityForm && tab !== "settings" && (
        <button type="button" aria-label={`＋ ${t("expense")}`}
          className="no-print fixed bottom-24 right-4 z-10 min-h-14 rounded-full bg-[var(--accent)] px-6 text-lg font-bold text-[var(--on-accent)] shadow-xl lg:right-[22rem]"
          onClick={() => { setTab("entries"); setEntryForm({ initial: null, preset: { kind: "expense", date: today >= activity.startDate && today <= activity.endDate ? today : activity.startDate } }); }}>
          ＋ {t("expense")}
        </button>
      )}
      <nav className="no-print fixed inset-x-0 bottom-0 z-10 border-t border-[var(--border)] bg-[var(--surface)] pb-safe" aria-label="main">
        <div className="mx-auto grid max-w-[76rem] grid-cols-5">
          {([["overview", "overview", Home], ["itinerary", "itinerary", CalendarDays], ["entries", "entries", Wallet], ["report", "report", BarChart3], ["settings", "settings", SettingsIcon]] as [Tab, MsgKey, typeof Home][]).map(([tb, k, Icon]) => (
            <button key={tb} type="button" aria-pressed={tab === tb} onClick={() => setTab(tb)}
              className={`flex min-h-16 flex-col items-center justify-center gap-0.5 px-1 py-2 text-sm font-semibold ${tab === tb ? "text-[var(--accent-strong)]" : "text-[var(--dim)]"}`}>
              <span className={`rounded-full px-3 py-0.5 ${tab === tb ? "bg-[var(--surface2)]" : ""}`}><Icon size={24} aria-hidden="true" /></span>{t(k)}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}
