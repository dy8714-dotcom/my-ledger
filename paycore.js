// 支払い関係（借入金・未払費用・買掛金）の「払う予定」と「まとめて支払う」仕訳の組み立て（画面に依存しない部分）
import { mIdx, mKey } from "./monthorder.js?v=0.2I35";
import { loanSchedule, accruedRows, activeLoans } from "./loancore.js?v=0.2I35";

const pad = (n) => String(n).padStart(2, "0");
export const lastDayOf = (month) => { const [y, m] = month.split(".").map(Number); return `${2000 + y}-${pad(m)}-${pad(new Date(2000 + y, m, 0).getDate())}`; };
export function addDays(d, n) { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
// 借入の支払日（payDay が空なら月末）
export function loanDue(l, month) {
  const [y, m] = month.split(".").map(Number), last = new Date(2000 + y, m, 0).getDate();
  return `${2000 + y}-${pad(m)}-${pad(Math.min(Number(l.payDay) || last, last))}`;
}
// 「over」期限を過ぎた／「soon」3日以内／「none」期限未設定／「ok」まだ先
export function dueState(due, today, days = 3) {
  if (!due) return "none";
  if (due < today) return "over";
  return due <= addDays(today, days) ? "soon" : "ok";
}
// 借入の返済を記録した仕訳（payLinks）から、払済の月を調べる。キー：借入ID|月
export function loanPaidMap(vouchers) {
  const m = new Map();
  vouchers.filter((v) => !v.deleted).forEach((v) => (v.payLinks || []).forEach((p) => { if (p && p.loanId) m.set(p.loanId + "|" + p.month, { date: v.date, vid: v.id }); }));
  return m;
}
// 借入の支払い行：その月まで（払済でない分）と、今月分、3日以内に払う来月分
export function loanItems(loans, vouchers, nowMonth, today, days = 3) {
  const paid = loanPaidMap(vouchers), out = [];
  activeLoans(loans, nowMonth).forEach((l) => loanSchedule(l).forEach((r) => {
    if (!(r.pay > 0)) return;
    if (mIdx(r.month) < mIdx(l.trackFrom || l.startMonth)) return;
    const due = loanDue(l, r.month), p = paid.get(l.id + "|" + r.month);
    const inRange = mIdx(r.month) < mIdx(nowMonth) ? !p : mIdx(r.month) === mIdx(nowMonth) ? true : due <= addDays(today, days) && !p;
    if (!inRange) return;
    out.push({ kind: "loan", key: "loan:" + l.id + ":" + r.month, loan: l, month: r.month, name: l.name, label: `${l.name} の返済（${r.month}）`, amount: r.pay, interest: r.interest, principal: r.principal, due, paid: !!p, paidDate: p ? p.date : "", accId: l.accId });
  }));
  return out.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
}
// 未払費用・買掛金の支払い行（残りがあるもの。払済は含めない）
export function accruedItems(vouchers, accId, kind, opts, nameOf) {
  return accruedRows(vouchers, accId, opts).filter((r) => r.status !== "paid").map((r) => ({
    kind, key: kind + ":" + r.vid + ":" + r.seq + ":" + r.amount + ":" + r.memo, vid: r.vid, name: nameOf(r), memo: r.memo, label: `${nameOf(r)}｜${r.memo || ""}`, amount: r.amount - r.paid, due: r.due || "", payVia: r.payVia, accId, date: r.date
  }));
}
// 月次締めの確認用：その月度までに払うはずなのに、まだ払っていないもの
// 未払費用は期限未設定も数える（期限を入れてもらう）。買掛金は、期限がその月末までにきたものだけ。後払い会社の分は、後払いの項目で見る
export function pendingForMonth(vouchers, loans, accIds, month, opts, nameOf) {
  const end = lastDayOf(month);
  const loansP = loanItems(loans, vouchers, month, end, 0).filter((x) => !x.paid && mIdx(x.month) <= mIdx(month));
  const accrued = accruedItems(vouchers, accIds.accrued, "accrued", opts, nameOf).filter((x) => !x.payVia && (!x.due || x.due <= end));
  const payable = accruedItems(vouchers, accIds.payable, "payable", opts, nameOf).filter((x) => !x.payVia && x.due && x.due <= end);
  return { loans: loansP, accrued, payable, count: loansP.length + accrued.length + payable.length };
}
// まとめて支払う仕訳：借方＝それぞれの負債（借入は元本と利息）／貸方＝払う口座（合計1行）
export function buildPayLines(items, creditAccId, interestAccId) {
  const lines = [], payLinks = [];
  const mk = (side, accId, amount, memo, extra) => ({ side, accId, amount, tax: 0, memo, tags: [], biz: "life", ...(extra || {}) });
  items.forEach((it) => {
    if (it.kind === "loan") {
      const pr = it.amount - (it.interest || 0);
      if (pr > 0) lines.push(mk("debit", it.accId, pr, it.label));
      if (it.interest > 0) lines.push(mk("debit", interestAccId, it.interest, `${it.name} の利息（${it.month}）`));
      payLinks.push({ loanId: it.loan.id, month: it.month });
    } else lines.push(mk("debit", it.accId, it.amount, it.label, { settle: it.vid }));
  });
  const total = items.reduce((s, it) => s + it.amount, 0);
  lines.push(mk("credit", creditAccId, total, "まとめて支払い"));
  return { lines, payLinks, total };
}
