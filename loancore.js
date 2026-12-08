// 借入金・未払費用の計算（画面に依存しない部分）。利息は扱わない（返済額の合計＝借りた額）
import { mIdx, mKey } from "./monthorder.js?v=0.2I34";

const rateOf = (l) => Number(l.rate) || 0; // 年利（%）。0なら利息なし
// 借入額（残高）。入っていなければ、年利0は「毎月×回数」、年利ありは毎月の額と回数から現在価値で出す
export function loanPrincipal(l) {
  if (Number(l.principal) > 0) return Number(l.principal);
  const mo = Number(l.monthly) || 0, n = Number(l.count) || 0, r = rateOf(l) / 1200;
  if (r > 0 && mo > 0 && n > 0) return Math.round((mo * (1 - Math.pow(1 + r, -n))) / r);
  return mo * n;
}
// 返済の予定表。利息＝月初の残高×年利÷12（四捨五入）。返済額（元本＋利息）は、月ごとの上書き＞最初の月だけの額＞毎月の額。
// 残り（残高＋利息）を超えては払わないので、最後の月は残りだけになる
export function loanSchedule(l) {
  let rem = loanPrincipal(l);
  const out = [];
  const mo = Number(l.monthly) || 0, r = rateOf(l) / 1200, fp = Number(l.firstPay) > 0 ? Number(l.firstPay) : 0;
  if (!l.startMonth || rem <= 0 || mo <= 0) return out;
  let i = mIdx(l.startMonth);
  for (let k = 0; k < 600 && rem > 0; k++, i++) {
    const m = mKey(i), ov = l.overrides && l.overrides[m];
    const interest = r > 0 ? Math.round(rem * r) : 0, owe = rem + interest;
    let pay = ov !== undefined && ov !== "" && ov !== null ? Number(ov) : k === 0 && fp ? fp : mo;
    pay = Math.min(Math.max(pay, 0), owe);
    rem = owe - pay;
    out.push({ month: m, pay, interest, principal: pay - interest, balance: rem });
  }
  return out;
}
export const payIn = (l, month) => { const r = loanSchedule(l).find((x) => x.month === month); return r ? r.pay : 0; };
export const interestIn = (l, month) => { const r = loanSchedule(l).find((x) => x.month === month); return r ? r.interest : 0; };
// 完済の月。最後まで払っても残る（返済額が利息以下など）ときは ""
export const endMonth = (l) => { const s = loanSchedule(l); return s.length && s[s.length - 1].balance === 0 ? s[s.length - 1].month : ""; };
// month の月末の残高（予定表どおりに払った場合）
export function balanceAfter(l, month) {
  let b = loanPrincipal(l);
  loanSchedule(l).forEach((r) => { if (mIdx(r.month) <= mIdx(month)) b = r.balance; });
  return b;
}
// いま返済中の借入（完済の月が当月かそれ以降。完済しない設定のものも含める）
export const activeLoans = (loans, nowMonth) => loans.filter((l) => { const s = loanSchedule(l); if (!s.length) return false; const last = s[s.length - 1]; return last.balance > 0 || mIdx(last.month) >= mIdx(nowMonth); });
// 月ごとの返済表：[{month, pays:{id:額}, total, interest, balance}]
export function loanRows(loans, from, n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const m = mKey(mIdx(from) + i), pays = {};
    let total = 0, balance = 0, interest = 0;
    loans.forEach((l) => { pays[l.id] = payIn(l, m); total += pays[l.id]; interest += interestIn(l, m); balance += balanceAfter(l, m); });
    rows.push({ month: m, pays, total, interest, balance });
  }
  return rows;
}
// 給与から引く借入の合計（deduct が true の借入の、その月の返済額）
export const deductForMonth = (loans, month) => loans.filter((l) => l.deduct).reduce((s, l) => s + payIn(l, month), 0);
// 返済シミュレーション：借入額と、毎月の額か回数から（年利は任意）
export function simulate({ principal, monthly, count, start, rate, firstPay }) {
  const p = Number(principal) || 0, r = (Number(rate) || 0) / 1200, n = Number(count) || 0;
  let mo = Number(monthly) || 0;
  if (!mo && n > 0) mo = r > 0 ? Math.ceil((p * r) / (1 - Math.pow(1 + r, -n))) : Math.ceil(p / n);
  if (p <= 0 || mo <= 0 || !start) return { schedule: [], monthly: mo, end: "", months: 0, totalPaid: 0, totalInterest: 0 };
  const s = loanSchedule({ principal: p, monthly: mo, startMonth: start, rate, firstPay });
  const end = s.length && s[s.length - 1].balance === 0 ? s[s.length - 1].month : "";
  return { schedule: s, monthly: mo, end, months: s.length, totalPaid: s.reduce((t, x) => t + x.pay, 0), totalInterest: s.reduce((t, x) => t + x.interest, 0) };
}

// 未払費用・買掛金：発生（貸方）と支払い（借方）を結び付ける。
// 1) まず「払う先」（後払い会社があればそれ、なければ取引先）ごとに、古い発生から順に消し込む
// 2) 払う先が合わずに余った支払いは、残っている発生を古い順に消し込む（合計は帳簿の残高と一致する）
// opts.keyOf(v)：払う先のキー、opts.dueOf(v)：支払う予定の日
export function accruedRows(vouchers, accId, opts = {}) {
  const keyOf = opts.keyOf || ((v) => v.partyId || ""), dueOf = opts.dueOf || ((v) => v.dueDate || "");
  const ev = [];
  vouchers.filter((v) => !v.deleted).forEach((v) => v.lines.forEach((l) => { if (l.accId === accId) ev.push({ side: l.side, amount: l.amount || 0, date: v.date, month: v.month, key: keyOf(v), partyId: v.partyId || "", payVia: v.payVia || "", memo: l.memo || "", vid: v.id, seq: v.seq, due: dueOf(v), settle: l.settle || "" }); }));
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const keys = [...new Set(ev.map((e) => e.key))];
  const occ = ev.filter((e) => e.side === "credit").map((e) => ({ ...e, paid: 0, paidDates: [], viaOther: false }));
  const spare = [], rest = [];
  const apply = (list, p, left) => {
    for (const o of list) { if (left <= 0) break; const room = o.amount - o.paid; if (room <= 0) continue; const t = Math.min(room, left); o.paid += t; left -= t; if (!o.paidDates.includes(p.date)) o.paidDates.push(p.date); }
    return left;
  };
  // 0) 支払いの行が「この発生を消す」と指定しているもの（まとめて支払うで作った仕訳）を先に消し込む
  ev.filter((e) => e.side === "debit").forEach((p) => {
    let left = p.amount;
    if (p.settle) left = apply(occ.filter((o) => o.vid === p.settle), p, left);
    if (left > 0) rest.push({ ...p, amount: left });
  });
  // 1) 払う先ごとに、古い発生から順に消し込む
  keys.forEach((k) => {
    const mine = occ.filter((o) => o.key === k).sort(byDate);
    rest.filter((p) => p.key === k).sort(byDate).forEach((p) => { const left = apply(mine, p, p.amount); if (left > 0) spare.push({ date: p.date, amount: left }); });
  });
  // 2) 払う先が合わずに余った支払いは、残っている発生を古い順に消し込む
  spare.sort(byDate).forEach((p) => {
    let left = p.amount;
    for (const o of occ.slice().sort(byDate)) { if (left <= 0) break; const room = o.amount - o.paid; if (room <= 0) continue; const t = Math.min(room, left); o.paid += t; left -= t; o.viaOther = true; if (!o.paidDates.includes(p.date)) o.paidDates.push(p.date); }
  });
  return occ.map((o) => ({ ...o, status: o.paid >= o.amount ? "paid" : o.paid > 0 ? "partial" : "unpaid" })).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
// 帳簿の残高（貸方−借方）。負債の科目用
export const liabilityBalance = (vouchers, accId) => vouchers.filter((v) => !v.deleted).reduce((s, v) => s + v.lines.filter((l) => l.accId === accId).reduce((t, l) => t + (l.side === "credit" ? 1 : -1) * (l.amount || 0), 0), 0);
