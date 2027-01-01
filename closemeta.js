// 月末タブで作る仕訳の、分野（68 決算・調整）と取引先（手順J61）
import { state, col, db, loadAllVouchers, loadVouchers, loadParties } from "./state.js?v=0.2I72";
import { doc, setDoc, writeBatch, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const CLOSE_KINDS = ["depr", "valuation", "adjust", "alloc"];
const BACKFILL_FROM = 26 * 12 + 10; // 26.11月度から（それより前の取り込み分は触らない）
const idx = (m) => { const [y, mm] = String(m).split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
export const closeFieldId = () => (state.fields.find((f) => f.no === 68) || {}).id || "";
const noOf = (id) => (state.accountsById[id] || {}).no;
const byName = (name) => (state.parties || []).find((p) => p.name === name);

// 仕訳の内容から、取引先の名前を決める（これまでの決算仕訳の付け方に合わせる）
export function closePartyName(v, history = state.allVouchers || []) {
  const lines = v.lines || [];
  if (v.kind === "alloc") return "事業按分修正";
  if (v.kind === "depr") return v.lump ? "一括償却" : "少額減価償却";
  if (v.kind === "valuation" || lines.some((l) => [80, 81, 82, 83].includes(noOf(l.accId)))) {
    if (lines.some((l) => l.side === "credit" && [80, 82].includes(noOf(l.accId)))) return "評価益計上";
    if (lines.some((l) => l.side === "debit" && [81, 83].includes(noOf(l.accId)))) return "評価損計上";
    return "金額調整";
  }
  // 残高合わせ：同じ科目で、いちばん最近に使った取引先。なければ科目に合う名前
  const accId = v.accId || (lines[0] || {}).accId;
  const no = noOf(accId);
  if (no >= 10 && no <= 18) return "各銀行"; // 預金の口座は、すべて「各銀行」
  const past = history.filter((x) => !x.deleted && x.id !== v.id && x.partyId && x.fieldId === closeFieldId() && (x.lines || []).some((l) => l.accId === accId))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const p = past.length && (state.parties || []).find((x) => x.id === past[0].partyId);
  if (p) return p.name;
  const a = state.accountsById[accId] || {};
  const same = byName(a.name);
  return same ? same.name : "金額調整";
}
export const closePartyId = (v, history) => (byName(closePartyName(v, history)) || {}).id || "";

// 分野と取引先を返す。取引先がなければ作る。前の仕訳を自分で直していたら、それを残す
export async function closeMeta(v, existing) {
  const name = closePartyName(v);
  let p = byName(name);
  if (!p) {
    const id = "pty_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    await setDoc(doc(col("parties"), id), { name, kana: "", fieldIds: [closeFieldId()].filter(Boolean), spot: false, hidden: false, count: 0, createdAt: serverTimestamp() });
    await loadParties();
    p = byName(name) || { id };
  }
  let partyId = p.id;
  if (existing && existing.partyId) {
    const old = (state.parties || []).find((x) => x.id === existing.partyId);
    if (!old || !["評価益計上", "評価損計上", "金額調整"].includes(old.name)) partyId = existing.partyId; // 益と損は入れ替わるので、そこは付け直す
  }
  return { fieldId: (existing && existing.fieldId) || closeFieldId(), partyId };
}

// すでにある決算の仕訳で、分野か取引先が空のもの
export const blankClosing = (list) => list.filter((v) => !v.deleted && CLOSE_KINDS.includes(v.kind) && idx(v.month) >= BACKFILL_FROM && (!v.fieldId || !v.partyId));

export async function fillBlankClosing() {
  const list = await loadAllVouchers();
  const targets = blankClosing(list);
  const ups = [];
  for (const v of targets) ups.push([v.id, await closeMeta(v, v)]);
  for (let i = 0; i < ups.length; i += 400) {
    const batch = writeBatch(db);
    ups.slice(i, i + 400).forEach(([id, m]) => batch.update(doc(col("vouchers"), id), { ...m, updatedAt: serverTimestamp() }));
    await batch.commit();
  }
  state.allVouchers = null;
  await loadVouchers();
  return ups.length;
}
