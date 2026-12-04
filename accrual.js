// 未払費用・買掛金の共通部品（支払いタブと貸借内訳タブで、同じ内容を出すため）
import { state } from "./state.js?v=0.2I25";
import { listBnpl, cycleOf, dueOf as bnplDue } from "./bnpl.js?v=0.2I25";

// 払う先のキー（後払い会社があればそれ、なければ取引先）と、支払う予定の日
export function accrualOpts() {
  const bn = listBnpl();
  return {
    keyOf: (v) => (v.payVia ? "via:" + v.payVia : v.partyId || ""),
    dueOf: (v) => { if (v.dueDate) return v.dueDate; const B = v.payVia && bn.find((b) => b.id === v.payVia); return B ? bnplDue(B, cycleOf(B, v.date)).due : ""; },
  };
}
export const payeeName = (r) => (r.payVia ? (((state.bnpl || []).find((b) => b.id === r.payVia) || {}).name || "（後払い）") : r.partyId ? ((state.partiesById || {})[r.partyId] || (state.parties || []).find((p) => p.id === r.partyId) || {}).name || "（削除された取引先）" : "（取引先なし）");
export const mdOf = (d) => (d ? d.slice(2).replace(/-/g, "/") : "");
