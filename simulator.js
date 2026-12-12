// 年間シミュレーター（手順J16）：実績（記帳済み）と予定（まだ記帳していないが分かっているもの）で、先の月の現預金を見通す
// 仕訳は作らない。数字を出すだけ。
// 前提：給与の手取りから「引く額（借入・住民税など）」を除いた残りは全額を家族に渡す（生活費）。生活費は、給与シミュレーションの数字そのまま。
import { simulateSalary, lastSaved } from "./salarysimcore.js?v=0.2I36";
import { payIn, loanSchedule } from "./loancore.js?v=0.2I36";
import { isDue, dueDate, monthStatus } from "./recurring.js?v=0.2I36";
import { cashBalance, isCash } from "./cashflow.js?v=0.2I36";
import { defaultPayDate, loadCfg } from "./salary.js?v=0.2I36";
import { loadSim } from "./salarysim.js?v=0.2I36";
import { loadLoans } from "./payments.js?v=0.2I36";
import { loadRecurring, state } from "./state.js?v=0.2I36";
import { reloadBnpl, listBnpl, schedule } from "./bnpl.js?v=0.2I36";
import { loadSalesSettings, dueList } from "./salesbook.js?v=0.2I36";
import { accruedItems, loanPaidMap, loanDue, addDays } from "./paycore.js?v=0.2I36";
import { accrualOpts, payeeName } from "./accrual.js?v=0.2I36";
import { ymd } from "./util.js?v=0.2I36";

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
      const fc = forecastItems(ctx, idx, mode, avg);
      fc.items.forEach((it) => add(it.lineName, it.amount, it.kind));
      row.items = fc.items; row.note = fc.note;
      const startCash = cur ? cashBalance(list, accountsById, idx) : prevEnd;
      row.start = startCash;
      row.delta = row.income - row.expense - row.loan;
      row.end = startCash + row.delta;
    }
    prevEnd = row.end;
    if (idx >= y * 12) out.push(row);
  }
  return { months: out, avg };
}


// これからの月の「日付つきの予定」を作る。年間の表も、月別の予定も、これを使う（日付が決まらない平均は月末に置く）
// 返り値：{ items:[{date, name, type, kind:"in"|"ex"|"ln", amount, lineName}], note }
function forecastItems(ctx, idx, mode, avg) {
  const { list, accountsById, today } = ctx;
  const todayIdx = idxOfDate(today);
  const key = keyOf(idx), ym = ymOf(idx), cur = idx === todayIdx;
  const after = (d) => !cur || d > today; // 今月は、今日より後のものだけ
  const clampDate = (d) => (d < today ? today : d); // 期限を過ぎたものは、今日に払う扱い
  const items = []; let note = "";
  const push = (date, name, type, kind, amount, lineName) => { if (amount) items.push({ date, name, type, kind, amount, lineName }); };
  // 給与（手取り）と、家族へ渡す額
  const saved = ctx.sim.months[ym], base = saved || lastSaved(ctx.sim.months, ym);
  const payDate = defaultPayDate(ym, ctx.cfg.payDay);
  const hasSalary = list.some((v) => !v.deleted && v.kind === "salary" && v.month === key);
  if (base && !hasSalary && after(payDate)) {
    const r = simulateSalary({ items: ctx.cfg.items, vals: base.vals, recover: saved && saved.recover !== undefined ? saved.recover : 0, extras: ctx.sim.extras, exVals: base.exVals, loanDeduct: ctx.sim.useLoans ? ctx.loans.filter((l) => l.deduct).reduce((s, l) => s + payIn(l, key), 0) : 0 });
    push(payDate, "給与の手取り", "給与", "in", r.net, "給与の手取り");
    push(payDate, "家族へ渡す生活費", "給与", "ex", r.family, "家族へ渡す生活費");
    push(payDate, "給与から引く額（住民税など）", "給与", "ex", r.exLines.reduce((s, e) => s + e.amount, 0), "給与から引く額（住民税など）");
  } else if (!base && !hasSalary) note = "給与の数字が未保存";
  // 借入の返済（払済のものは除く）
  ctx.loans.forEach((l) => loanSchedule(l).forEach((r) => {
    if (r.month !== key || !(r.pay > 0)) return;
    if (ctx.paidLoans && ctx.paidLoans.has(l.id + "|" + r.month)) return;
    push(clampDate(loanDue(l, key)), `${l.name || "借入"}の返済`, "借入返済", "ln", r.pay, "借入金の返済");
  }));
  // 未払費用・買掛金（期限の月に払う。期限がなければ今月）
  [["accrued", "未払費用"], ["payable", "買掛金"]].forEach(([k, lab]) => ctx.open[k].forEach((x) => {
    const d = x.due || today, di = Math.max(idxOfDate(d), todayIdx);
    if (di === idx && after(d < today ? today + "x" : d)) push(clampDate(d), `${x.name || ""}${x.memo ? "｜" + x.memo : ""}の支払い`, lab, "ex", x.amount, "未払費用・買掛金の支払い");
  }));
  // 後払いの引き落とし
  (ctx.bnplRows || []).forEach((b) => { if (!b.paid && b.planned > 0 && Math.max(idxOfDate(b.due), todayIdx) === idx) push(clampDate(b.due), `${(b.B && b.B.name) || "後払い"}の引き落とし`, "後払い", "ex", b.planned, "後払いの引き落とし"); });
  if (mode === "confirmed") {
    // 定期支払い（事業のものだけ。生活のものは、家族へ渡す生活費でまかなう）
    monthStatus((ctx.recs || []).filter((r) => r.biz === "biz"), key, list.filter((v) => v.month === key), "9999-12-31").filter((s) => !s.done && after(s.date)).forEach((s) => push(s.date, s.rec.name || "事業の定期支払い", "定期支払い", "ex", Number(s.rec.amount) || 0, "事業の定期支払い"));
    // 売掛金の入金予定
    (ctx.salesDue || []).forEach((d) => { if (!d.done && !d.skipped && d.expected > 0 && Math.max(idxOfDate(d.pay), todayIdx) === idx) push(clampDate(d.pay), `${d.name || ""} 売掛金の入金`, "売掛金", "in", d.expected, "事業の入金予定（売掛金）"); });
  } else if (avg) {
    // 平均で見る：今月は、すでに記帳した分を引く
    const soFar = cur ? actualOf(list, accountsById, idx) : { bizInc: 0, bizExp: 0 };
    push(lastDay(idx), "事業収入（平均）", "平均", "in", Math.max(0, avg.inc - soFar.bizInc), "事業収入（平均）");
    push(lastDay(idx), "事業の経費（平均）", "平均", "ex", Math.max(0, avg.exp - soFar.bizExp), "事業の経費（平均）");
  }
  return { items, note };
}

// 今日までの現預金（その日までの現金・預金の動きの合計）
const cashDelta = (v, accountsById) => (v.lines || []).reduce((t, l) => (isCash(accountsById[l.accId]) ? t + (l.side === "debit" ? 1 : -1) * (l.amount || 0) : t), 0);
export function cashAsOf(list, accountsById, date) {
  return list.reduce((t, v) => (v.deleted || v.date > date ? t : t + cashDelta(v, accountsById)), 0);
}

// 月別の予定：その月の入金・支払いを日付順に並べて、残高の移り変わりを出す（同じ日は入金が先）
// 実績の月（過去）は {actual:true}。safeLine は、注意したい残高（空なら使わない）
export function simulateMonth(ctx, idx, safeLine) {
  const todayIdx = idxOfDate(ctx.today);
  const row = simulateYear(ctx, Math.floor(idx / 12)).months.find((r) => r.idx === idx);
  if (!row || row.actual) return { actual: true, key: keyOf(idx) };
  const cur = idx === todayIdx, items = [...(row.items || [])];
  let start = row.start;
  if (cur) {
    start = cashAsOf(ctx.list, ctx.accountsById, ctx.today);
    // 記帳ずみで、日付が今日より後の現預金の動き
    ctx.list.forEach((v) => {
      if (v.deleted || v.month !== row.key || v.date <= ctx.today) return;
      const d = cashDelta(v, ctx.accountsById); if (!d) return;
      const pty = state.partiesById && state.partiesById[v.partyId], memo = ((v.lines || []).find((l) => l.memo) || {}).memo || "";
      items.push({ date: v.date, name: [pty ? pty.name : "", memo].filter(Boolean).join(" ") || "記帳ずみの仕訳", type: "記帳ずみ", kind: d > 0 ? "in" : "ex", amount: Math.abs(d), lineName: "" });
    });
  }
  const rank = (x) => (x.kind === "in" ? 0 : 1);
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : rank(a) - rank(b)));
  let bal = start, min = { date: ctx.today, bal: start };
  const out = items.map((it) => { bal += it.kind === "in" ? it.amount : -it.amount; if (bal < min.bal) min = { date: it.date, bal }; return { ...it, bal, neg: bal < 0, low: safeLine > 0 && bal >= 0 && bal < safeLine }; });
  // 残高がマイナスになる期間
  const short = []; let open = null;
  out.forEach((it) => {
    if (it.bal < 0 && !open) open = { from: it.date, min: it.bal, minDate: it.date };
    else if (it.bal < 0 && open && it.bal < open.min) { open.min = it.bal; open.minDate = it.date; }
    else if (it.bal >= 0 && open) { open.to = addDays(it.date, -1) < open.from ? open.from : addDays(it.date, -1); short.push(open); open = null; }
  });
  if (open) { open.to = lastDay(idx); short.push(open); }
  return { actual: false, key: row.key, start, items: out, end: bal, min, short, note: row.note, cur };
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
