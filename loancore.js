// 借入金・未払費用の計算（画面に依存しない部分）。利息は扱わない（返済額の合計＝借りた額）
import { mIdx, mKey } from "./monthorder.js?v=0.2I22";

export const loanPrincipal = (l) => (Number(l.principal) > 0 ? Number(l.principal) : (Number(l.monthly) || 0) * (Number(l.count) || 0));
// 返済の予定表。overrides（月ごとの上書き）があればそれを使い、なければ毎月の額。残りを超えて払わない
export function loanSchedule(l) {
  let rem = loanPrincipal(l);
  const out = [];
  const mo = Number(l.monthly) || 0;
  if (!l.startMonth || rem <= 0 || mo <= 0) return out;
  let i = mIdx(l.startMonth);
  for (let n = 0; n < 600 && rem > 0; n++, i++) {
    const m = mKey(i), ov = l.overrides && l.overrides[m];
    let pay = ov !== undefined && ov !== "" && ov !== null ? Number(ov) : mo;
    pay = Math.min(Math.max(pay, 0), rem);
    rem -= pay;
    out.push({ month: m, pay, balance: rem });
  }
  return out;
}
export const payIn = (l, month) => { const r = loanSchedule(l).find((x) => x.month === month); return r ? r.pay : 0; };
export const endMonth = (l) => { const s = loanSchedule(l); return s.length ? s[s.length - 1].month : ""; };
// month の月末の残高（予定表どおりに払った場合）
export function balanceAfter(l, month) {
  let b = loanPrincipal(l);
  loanSchedule(l).forEach((r) => { if (mIdx(r.month) <= mIdx(month)) b = r.balance; });
  return b;
}
// いま返済中の借入（完済の月が、当月かそれ以降）
export const activeLoans = (loans, nowMonth) => loans.filter((l) => { const e = endMonth(l); return e && mIdx(e) >= mIdx(nowMonth); });
// 月ごとの返済表：[{month, pays:{id:額}, total, balance}]
export function loanRows(loans, from, n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const m = mKey(mIdx(from) + i), pays = {};
    let total = 0, balance = 0;
    loans.forEach((l) => { pays[l.id] = payIn(l, m); total += pays[l.id]; balance += balanceAfter(l, m); });
    rows.push({ month: m, pays, total, balance });
  }
  return rows;
}
// 給与から引く借入の合計（deduct が true の借入の、その月の返済額）
export const deductForMonth = (loans, month) => loans.filter((l) => l.deduct).reduce((s, l) => s + payIn(l, month), 0);
// 返済シミュレーション：借入額と、毎月の額か回数から
export function simulate({ principal, monthly, count, start }) {
  const p = Number(principal) || 0;
  let mo = Number(monthly) || 0;
  if (!mo && Number(count) > 0) mo = Math.ceil(p / Number(count));
  if (p <= 0 || mo <= 0 || !start) return { schedule: [], monthly: mo, end: "", months: 0 };
  const s = loanSchedule({ principal: p, monthly: mo, startMonth: start });
  return { schedule: s, monthly: mo, end: s.length ? s[s.length - 1].month : "", months: s.length };
}

// 未払費用・買掛金：発生（貸方）と支払い（借方）を、取引先ごとに古い順で結び付ける
export function accruedRows(vouchers, accId) {
  const ev = [];
  vouchers.filter((v) => !v.deleted).forEach((v) => v.lines.forEach((l) => { if (l.accId === accId) ev.push({ side: l.side, amount: l.amount || 0, date: v.date, month: v.month, partyId: v.partyId || "", memo: l.memo || "", vid: v.id, seq: v.seq }); }));
  const parties = [...new Set(ev.map((e) => e.partyId))];
  const rows = [];
  parties.forEach((pid) => {
    const mine = ev.filter((e) => e.partyId === pid).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const occ = mine.filter((e) => e.side === "credit").map((e) => ({ ...e, paid: 0, paidDates: [] }));
    mine.filter((e) => e.side === "debit").forEach((p) => {
      let left = p.amount;
      for (const o of occ) { if (left <= 0) break; const room = o.amount - o.paid; if (room <= 0) continue; const t = Math.min(room, left); o.paid += t; left -= t; if (!o.paidDates.includes(p.date)) o.paidDates.push(p.date); }
    });
    occ.forEach((o) => rows.push({ ...o, status: o.paid >= o.amount ? "paid" : o.paid > 0 ? "partial" : "unpaid" }));
  });
  return rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
