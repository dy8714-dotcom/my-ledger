// 年間シミュレーター（手順J16）：実績（記帳済み）と予定（まだ記帳していないが分かっているもの）で、先の月の現預金を見通す
// 仕訳は作らない。数字を出すだけ。
// 前提：給与の手取りから「引く額（借入・住民税など）」を除いた残りは全額を家族に渡す（生活費）。生活費は、給与シミュレーションの数字そのまま。
import { simulateSalary, lastSaved } from "./salarysimcore.js?v=0.2I29";
import { payIn, loanSchedule } from "./loancore.js?v=0.2I29";
import { isDue, dueDate, monthStatus } from "./recurring.js?v=0.2I29";
import { cashBalance } from "./cashflow.js?v=0.2I29";
import { defaultPayDate, loadCfg } from "./salary.js?v=0.2I29";
import { loadSim } from "./salarysim.js?v=0.2I29";
import { loadLoans } from "./payments.js?v=0.2I29";
import { loadRecurring, state } from "./state.js?v=0.2I29";
import { reloadBnpl, listBnpl, schedule } from "./bnpl.js?v=0.2I29";
import { loadSalesSettings, dueList } from "./salesbook.js?v=0.2I29";
import { accruedItems, loanPaidMap } from "./paycore.js?v=0.2I29";
import { accrualOpts, payeeName } from "./accrual.js?v=0.2I29";
import { ymd } from "./util.js?v=0.2I29";

export const MODES = [["confirmed", "確定分のみ"], ["avgAll", "事業は過去の月平均"], ["avg3", "事業は直近3か月の平均"]];
const pad = (n) => String(n).padStart(2, "0");
const keyOf = (idx) => `${Math.floor(idx / 12)}.${(idx % 12) + 1}`;
const ymOf = (idx) => `20${pad(Math.floor(idx / 12))}-${pad((idx % 12) + 1)}`;
const idxOfDate = (d) => (parseInt(d.slice(2, 4), 10)) * 12 + parseInt(d.slice(5, 7), 10) - 1;
const lastDay = (idx) => { const y = 2000 + Math.floor(idx / 12), m = (idx % 12) + 1; return `${y}-${pad(m)}-${pad(new Date(y, m, 0).getDate())}`; };

// 実績の月ごとの数字（記帳済みの仕訳から）
function actualOf(list, accountsById, idx) {
  const k = keyOf(idx);
  let income = 0, expense = 0, loan = 0, bizInc = 0, bizExp = 0;
  list.forEach((v) => {
    if (v.deleted || v.month !== k) return;
    (v.lines || []).forEach((l) => {
      const a = accountsById[l.accId]; if (!a) return;
      if (a.kind === "revenue" && l.side === "credit") { income += l.amount; if (l.biz === "biz") bizInc += l.amount; }
      if (a.kind === "expense" && l.side === "debit") { expense += l.amount; if (l.biz === "biz") bizExp += l.amount; }
      if (a.no >= 44 && a.no <= 47 && l.side === "debit") loan += l.amount;
    });
  });
  return { income, expense, loan, bizInc, bizExp };
}

// ctx: {list, accountsById, today, mode, cfg, sim, loans, recs, open:{accrued:[],payable:[]}, bnplRows, salesDue}
export function simulateYear(ctx, y) {
  const { list, accountsById, today, mode } = ctx;
  const todayIdx = idxOfDate(today);
  const firstData = Math.min(...list.filter((v) => !v.deleted && v.month).map((v) => { const [yy, mm] = v.month.split(".").map(Number); return yy * 12 + mm - 1; }), todayIdx);
  // 事業の月平均（記帳が済んだ月だけ）
  const done = []; for (let i = Math.max(firstData, todayIdx - 12); i < todayIdx; i++) done.push(i);
  const stat = (idxs) => { const a = idxs.map((i) => actualOf(list, accountsById, i)); const n = a.length || 1; return { inc: Math.round(a.reduce((s, x) => s + x.bizInc, 0) / n), exp: Math.round(a.reduce((s, x) => s + x.bizExp, 0) / n), n: a.length }; };
  const avg = mode === "avgAll" ? stat(done) : mode === "avg3" ? stat(done.slice(-3)) : null;
  const out = [];
  let prevEnd = null;
  // 先の年を見るときは、今月から順に積み上げる（月末の現預金は前の月から続く）
  for (let idx = Math.min(y * 12, todayIdx); idx <= y * 12 + 11; idx++) {
    const key = keyOf(idx), ym = ymOf(idx), end = lastDay(idx);
    const row = { idx, key, actual: idx < todayIdx, lines: {}, income: 0, expense: 0, loan: 0, note: "" };
    const add = (name, amt, kind) => { if (!amt) return; row.lines[name] = (row.lines[name] || 0) + amt; if (kind === "in") row.income += amt; else if (kind === "ex") row.expense += amt; else row.loan += amt; };
    if (row.actual) {
      const a = actualOf(list, accountsById, idx);
      row.income = a.income; row.expense = a.expense; row.loan = a.loan;
      row.end = cashBalance(list, accountsById, idx);
      row.delta = row.end - cashBalance(list, accountsById, idx - 1);
    } else {
      const cur = idx === todayIdx;
      const after = (d) => !cur || d > today; // 今月は、今日より後のものだけ
      // 給与（手取り）と、家族へ渡す額
      const saved = ctx.sim.months[ym], base = saved || lastSaved(ctx.sim.months, ym);
      const payDate = defaultPayDate(ym, ctx.cfg.payDay);
      const hasSalary = list.some((v) => !v.deleted && v.kind === "salary" && v.month === key);
      if (base && !hasSalary && after(payDate)) {
        const r = simulateSalary({ items: ctx.cfg.items, vals: base.vals, recover: saved && saved.recover !== undefined ? saved.recover : 0, extras: ctx.sim.extras, exVals: base.exVals, loanDeduct: ctx.sim.useLoans ? ctx.loans.filter((l) => l.deduct).reduce((s, l) => s + payIn(l, key), 0) : 0 });
        add("給与の手取り", r.net, "in");
        add("家族へ渡す生活費", r.family, "ex");
        add("給与から引く額（住民税など）", r.exLines.reduce((s, e) => s + e.amount, 0), "ex");
      } else if (!base && !hasSalary) row.note = "給与の数字が未保存";
      // 借入の返済（払済のものは除く）
      ctx.loans.forEach((l) => loanSchedule(l).forEach((r) => {
        if (r.month !== key || !(r.pay > 0)) return;
        if (ctx.paidLoans && ctx.paidLoans.has(l.id + "|" + r.month)) return;
        add("借入金の返済", r.pay, "ln");
      }));
      // 未払費用・買掛金（期限の月に払う。期限がなければ今月）
      ["accrued", "payable"].forEach((k) => ctx.open[k].forEach((x) => {
        const d = x.due || today, di = Math.max(idxOfDate(d), todayIdx);
        if (di === idx && after(d < today ? today + "x" : d)) add("未払費用・買掛金の支払い", x.amount, "ex");
      }));
      // 後払いの引き落とし
      (ctx.bnplRows || []).forEach((b) => { if (!b.paid && b.planned > 0 && Math.max(idxOfDate(b.due), todayIdx) === idx) add("後払いの引き落とし", b.planned, "ex"); });
      if (mode === "confirmed") {
        // 定期支払い（事業のものだけ。生活のものは、家族へ渡す生活費でまかなう）
        monthStatus((ctx.recs || []).filter((r) => r.biz === "biz"), key, list.filter((v) => v.month === key), "9999-12-31").filter((s) => !s.done && after(s.date)).forEach((s) => add("事業の定期支払い", Number(s.rec.amount) || 0, "ex"));
        // 売掛金の入金予定
        (ctx.salesDue || []).forEach((d) => { if (!d.done && !d.skipped && d.expected > 0 && Math.max(idxOfDate(d.pay), todayIdx) === idx) add("事業の入金予定（売掛金）", d.expected, "in"); });
      } else {
        // 平均で見る：今月は、すでに記帳した分を引く
        const soFar = cur ? actualOf(list, accountsById, idx) : { bizInc: 0, bizExp: 0 };
        add("事業収入（平均）", Math.max(0, avg.inc - soFar.bizInc), "in");
        add("事業の経費（平均）", Math.max(0, avg.exp - soFar.bizExp), "ex");
      }
      const startCash = cur ? cashBalance(list, accountsById, idx) : prevEnd;
      row.delta = row.income - row.expense - row.loan;
      row.end = startCash + row.delta;
    }
    prevEnd = row.end;
    if (idx >= y * 12) out.push(row);
  }
  return { months: out, avg };
}

// 予定の材料を読み込む（画面を開くたびに読み直す）
export async function loadSimCtx(list) {
  const [cfg, sim, loans, ss] = await Promise.all([loadCfg(), loadSim(), loadLoans(), loadSalesSettings()]);
  await loadRecurring(); await reloadBnpl();
  const today = ymd(new Date());
  const byNo = (no) => state.accounts.find((a) => a.no === no);
  const opts = accrualOpts();
  const open = {
    accrued: accruedItems(list, byNo(41).id, "accrued", opts, payeeName).filter((x) => !x.payVia),
    payable: accruedItems(list, byNo(40).id, "payable", opts, payeeName).filter((x) => !x.payVia)
  };
  return { today, cfg, sim, loans, recs: state.recurring || [], open, bnplRows: schedule(list, listBnpl(), today), salesDue: dueList(list, ss.items || [], today, ss.skipKeys || []), paidLoans: new Set(loanPaidMap(list).keys()) };
}
