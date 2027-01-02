// グラフ用の数字づくり（画面に触らない）
import { bsAt, plCalc } from "./statements.js?v=0.2I73";
import { computeCF, cashBalance } from "./cashflow.js?v=0.2I73";
import { computeYear } from "./honchocore.js?v=0.2I73";
import { bsOf, plOf } from "./honchocore.js?v=0.2I73";

export const idxOf = (m) => { const [y, mm] = m.split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
export const keyOf = (i) => String(Math.floor(i / 12)).padStart(2, "0") + "." + ((i % 12) + 1);
export const labelOf = (i) => `${2000 + Math.floor(i / 12)}年${(i % 12) + 1}月`;

// 期間を決める。mode: "year" | "month"。cmp: "none" | "lastyear" | "prevmonth"
// year 年（今年なら、いまの月度まで）／ month "26.11"
export function periodsOf(mode, year, month, cmp, nowKey) {
  let S, E;
  if (mode === "month") { S = E = idxOf(month); }
  else {
    S = (year - 2000) * 12;
    E = S + 11;
    if (nowKey && year === 2000 + Math.floor(idxOf(nowKey) / 12)) E = Math.min(E, idxOf(nowKey));
  }
  let sh = 0;
  if (cmp === "lastyear") sh = -12; else if (cmp === "prevmonth" && mode === "month") sh = -1;
  return { cur: { S, E }, cmp: sh ? { S: S + sh, E: E + sh } : null };
}

// マイ帳簿（生活を含む）の数字
export function myLedgerData(list, acc, S, E) {
  const hasPeriod = list.some((v) => { const i = idxOf(v.month); return i >= S && i <= E; });
  const hasBefore = list.some((v) => idxOf(v.month) <= E);
  const bs = bsAt(list, acc, E);
  const t = plCalc(list, acc, S, E, "all").t;
  const cf = computeCF(list, acc, S, E);
  const open = cashBalance(list, acc, S - 1), end = cashBalance(list, acc, E);
  return {
    ok: hasBefore, hasPeriod,
    bs: { A: bs.A, L: bs.L, Q: bs.eq },
    pl: { rev: t.rev1, exp: t.exp1, p1: t.p1, in2: t.in2, tax: t.tax, fam: t.fam, life: t.life, net: t.net },
    cf: { open, op: cf.g.op, inv: cf.g.inv, fin: cf.g.fin, end }
  };
}

// 本帳簿（事業だけ・年単位）の数字
export function honchoData(year, ctx) {
  const res = computeYear(year, ctx);
  const bs = bsOf(res, ctx.cfg), pl = plOf(res, ctx.cfg);
  const dep = res.rows.find((r) => r.name === "その他の預金") || { open: 0, bal: 0 };
  const L = bs.L.reduce((t, r) => t + r.end, 0) + bs.kari;
  return {
    ok: ctx.vouchers.some((v) => !v.deleted && String(v.date || "").slice(0, 4) === String(year)) || year >= 2026,
    bs: { A: bs.aEnd, L, Q: bs.jin.end + bs.net },
    pl: { rev: pl.income, exp: pl.expTotal, p1: pl.net, net: pl.net },
    cf: { open: dep.open, end: dep.bal, only: true }
  };
}
