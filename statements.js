// B/S（貸借対照表）と P/L（損益計算書）。月ごとに、前月・昨年の同じ月・好きな月と比べられる
import { subName, listFor, FOOD_NOS } from "./subcore.js?v=0.2I73";
import { computeBreakdown } from "./breakdown.js?v=0.2I73";
import { loadLoans } from "./payments.js?v=0.2I73";
import { loanSchedule } from "./loancore.js?v=0.2I73";
import { loanPaidMap } from "./paycore.js?v=0.2I73";
import { state, loadAllVouchers } from "./state.js?v=0.2I73";
import { $, esc, yen, ymd, monthOf, accChip, shiftMonth, showError } from "./util.js?v=0.2I73";
import { computeTrial, equityParts } from "./trial.js?v=0.2I73";
import { isSalAcc, getNoSal, setNoSal, noSalBox } from "./nosal.js?v=0.2I73";

const idxOf = (m) => { const [y, mm] = m.split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
export const keyOf = (idx) => String(Math.floor(idx / 12)).padStart(2, "0") + "." + ((idx % 12) + 1);
const labelOf = (idx) => `${2000 + Math.floor(idx / 12)}年${(idx % 12) + 1}月`;
const ym = (idx) => `${2000 + Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
const fromYm = (v) => keyOf((parseInt(v.slice(0, 4), 10) - 2000) * 12 + parseInt(v.slice(5, 7), 10) - 1);

const num = (n) => (n === 0 ? `<span class="muted">0</span>` : yen(n));
const dif = (n) => (n === 0 ? `<span class="muted">0</span>` : (n > 0 ? "+" : "-") + yen(Math.abs(n)));
const link = (accId, fromM, toM, html) => `<a href="#" class="lk" data-acc="${esc(accId)}" data-from="${fromM}" data-to="${toM}">${html}</a>`;

// 比べる月を決める（"26.11" → 前月 "26.10"、昨年の同じ月 "25.11"、好きな月）
export function compareMonth(month, st) {
  if (st.cmp === "lastyear") return shiftMonth(month, -12);
  if (st.cmp === "custom" && st.cmpMonth) return st.cmpMonth;
  return shiftMonth(month, -1);
}

// ---------- B/S ----------
export const ASSET_CATS = ["現金・預金", "その他流動資産", "金融資産", "固定資産"];
export const LIAB_CATS = ["流動負債", "固定負債"];

// X月末の残高（資産・負債・純資産）
export function bsAt(list, accountsById, X) {
  const { rows, pl } = computeTrial(list, accountsById, X, X);
  const bal = {};
  Object.values(rows).forEach((r) => { bal[r.a.id] = r.bal; });
  const eqp = equityParts(pl, X);
  let A = 0, L = 0, Q = 0;
  Object.values(rows).forEach((r) => {
    if (r.a.kind === "asset") A += r.bal;
    else if (r.a.kind === "liability") L += r.bal;
    else if (r.a.kind === "equity") Q += r.a.no === 91 ? -r.bal : r.bal; // 事業主貸は純資産を減らす
  });
  const eq = Q + eqp.prev + eqp.cur;
  return { bal, prev: eqp.prev, cur: eqp.cur, A, L, Q, eq, gap: A - L - eq };
}

// ---------- B/S の指標 ----------
const DEBT = [44, 45, 46, 47];
const catTotal = (b, accountsById, cat, kind) => Object.values(accountsById).filter((a) => a.category === cat && a.kind === kind).reduce((s, a) => s + (b.bal[a.id] || 0), 0);
// 毎月の返済額：X月までの12か月で、返済のあった月の直近3か月の中央値
export function monthlyRepay(list, accountsById, X) {
  const by = {};
  list.forEach((v) => {
    const mi = idxOf(v.month);
    if (mi > X || mi <= X - 12) return;
    (v.lines || []).forEach((l) => { const a = accountsById[l.accId]; if (a && a.kind === "liability" && DEBT.includes(a.no) && l.side === "debit") by[mi] = (by[mi] || 0) + l.amount; });
  });
  const last = Object.keys(by).map(Number).sort((a, b) => b - a).slice(0, 3).map((m) => by[m]).sort((a, b) => a - b);
  return last.length ? last[Math.floor((last.length - 1) / 2)] : 0;
}
export function bsIndicators(list, accountsById, X) {
  const b = bsAt(list, accountsById, X);
  const cash = catTotal(b, accountsById, "現金・預金", "asset");
  const ca = cash + catTotal(b, accountsById, "その他流動資産", "asset");
  const ar = Object.values(accountsById).filter((a) => a.no === 20 && a.kind === "asset").reduce((s, a) => s + (b.bal[a.id] || 0), 0);
  const cl = catTotal(b, accountsById, "流動負債", "liability"), fl = catTotal(b, accountsById, "固定負債", "liability");
  const debt = Object.values(accountsById).filter((a) => a.kind === "liability" && DEBT.includes(a.no)).reduce((s, a) => s + (b.bal[a.id] || 0), 0);
  const monthly = monthlyRepay(list, accountsById, X);
  const year1 = Math.max(0, Math.min(monthly * 12, fl));
  // 今年の月平均の生活費（仕訳のある最初の月から数える）
  const y0 = X - (X % 12);
  let first = X;
  list.forEach((v) => { const mi = idxOf(v.month); if (mi >= y0 && mi < first) first = mi; });
  const lt = plCalc(list, accountsById, y0, X, "all", false).t;
  const life = (lt.life + lt.fam) / (X - first + 1); // 家族へ渡す分（76）も、出ていくお金なので含める
  const rate = (n, d) => (d > 0 ? n / d : null);
  return {
    monthly, debt,
    cur: rate(ca, cl), cur1: rate(ca, cl + year1),
    quick: rate(cash + ar, cl), quick1: rate(cash + ar, cl + year1),
    months: rate(cash, life), equity: rate(b.eq, b.A),
    payoff: debt <= 0 ? 0 : monthly > 0 ? Math.ceil(debt / monthly) : null
  };
}

// ---------- P/L ----------
// 仕訳の明細ごとに、どの段階に入れるかを決める
export function stageOf(a, line) {
  if (a.category === "評価・特別損益") return 5;
  if (a.category === "税金・社会保険") return 3;
  if (a.kind === "revenue") return a.no === 48 || line.biz === "biz" ? 1 : 2;
  if (a.kind === "expense") return line.biz === "biz" ? 1 : 4;
  return 0;
}

// S〜E月の損益。scope: all / biz / life。戻り値 items[段階][accId]= {a, rev, exp}（rev・exp は自然な向きの金額）
export function plCalc(list, accountsById, S, E, scope, noSal = false) {
  const items = { 1: {}, 2: {}, 3: {}, 4: {}, 5: {} };
  // EBITDA で足し戻す分：事業の「物」の減価償却費（相手が 32建物・33工具器具備品・34車両運搬具）と、事業の支払利息
  let dep = 0, int = 0;
  list.forEach((v) => {
    const mi = idxOf(v.month);
    if (mi < S || mi > E) return;
    const goods = (v.lines || []).some((l) => { const n = (accountsById[l.accId] || {}).no; return l.side === "credit" && n >= 32 && n <= 34; });
    (v.lines || []).forEach((l) => {
      const a = accountsById[l.accId];
      if (!a || (a.kind !== "revenue" && a.kind !== "expense")) return;
      if (noSal && isSalAcc(a)) return;
      const isBiz = a.no === 48 || l.biz === "biz";
      if (scope === "biz" && !isBiz) return;
      if (scope === "life" && isBiz) return;
      const st = stageOf(a, l);
      if (!st) return;
      if (st === 1 && a.kind === "expense") {
        const x = l.side === "debit" ? l.amount : -l.amount;
        if (a.no === 74 && goods) dep += x;
        if (a.no === 79) int += x;
      }
      const it = items[st][a.id] || (items[st][a.id] = { a, amt: 0, subs: {} });
      const dr = l.side === "debit" ? l.amount : -l.amount;
      // 収益は 貸方−借方、費用は 借方−貸方 を「金額」とする
      it.amt += a.kind === "revenue" ? -dr : dr;
      const sn = subName(l, a, v.month);
      if (sn) it.subs[sn] = (it.subs[sn] || 0) + (a.kind === "revenue" ? -dr : dr);
    });
  });
  const sum = (st, kind) => Object.values(items[st]).filter((x) => !kind || x.a.kind === kind).reduce((s, x) => s + x.amt, 0);
  const t = {};
  t.rev1 = sum(1, "revenue"); t.exp1 = sum(1, "expense"); t.p1 = t.rev1 - t.exp1;
  t.in2 = sum(2); t.pre = t.p1 + t.in2;
  t.tax = sum(3); t.take = t.pre - t.tax;
  // 76 家計費（生活費支給）は、手取りの前に引く（Ⅳ）。生活費（Ⅴ）には入れない
  t.fam = Object.values(items[4]).filter((x) => x.a.no === 76).reduce((s, x) => s + x.amt, 0);
  t.take -= t.fam; t.life = sum(4) - t.fam; t.save = t.take - t.life;
  t.g5 = sum(5, "revenue"); t.l5 = sum(5, "expense");
  t.in2 = sum(2); t.v5 = t.g5 - t.l5;
  t.net = t.save + t.v5;
  t.dep = dep; t.int = int; t.ebitda = t.p1 + dep + int;
  return { items, t };
}

// 借入返済（44〜47の借方）。今月とこの先の、まだ払っていない分は返済表の予定額を足す。戻り値 { amt, plan }（plan は予定の分）
export function repayIn(list, accountsById, loans, S, E, nowIdx) {
  const paid = loanPaidMap(list);
  let amt = 0, plan = 0;
  for (let mi = S; mi <= E; mi++) {
    const m = keyOf(mi), loose = {}, sched = {};
    list.forEach((v) => {
      if (v.deleted || idxOf(v.month) !== mi) return;
      const linked = (v.payLinks || []).some((p) => p && p.loanId);
      (v.lines || []).forEach((l) => {
        const a = accountsById[l.accId];
        if (!a || !DEBT.includes(a.no) || l.side !== "debit") return;
        amt += l.amount || 0;
        if (!linked) loose[a.id] = (loose[a.id] || 0) + (l.amount || 0);
      });
    });
    if (mi < nowIdx) continue;
    (loans || []).forEach((l) => {
      if (paid.has(l.id + "|" + m)) return;
      const r = loanSchedule(l).find((x) => x.month === m);
      if (r && r.pay > 0) sched[l.accId] = (sched[l.accId] || 0) + r.pay;
    });
    // 返済表を通さずに記帳した返済は、同じ科目の予定から差し引く（二重に引かないように）
    Object.keys(sched).forEach((k) => { const x = Math.max(0, sched[k] - (loose[k] || 0)); plan += x; });
  }
  return { amt: amt + plan, plan };
}
let plReal = false;

// 科目の補助科目の行。3つの列のどれかに金額があるものだけ。指定のない分は「未分類」。補助科目が1つもなければ []
export function subRows(cols, stg, a) {
  const its = cols.map((cl) => cl.items[stg][a.id] || { amt: 0, subs: {} });
  const names = [...new Set(its.flatMap((it) => Object.keys(it.subs)))];
  if (!names.length) return [];
  const order = listFor(a.no).map((x) => x.name);
  names.sort((p, q) => (order.indexOf(p) + 1 || 999) - (order.indexOf(q) + 1 || 999));
  const rows = names.map((n) => ({ name: n, v: its.map((it) => it.subs[n] || 0) }));
  rows.push({ name: "未分類", v: its.map((it) => it.amt - Object.values(it.subs).reduce((s, x) => s + x, 0)) });
  return rows.filter((r) => r.v.some((x) => x));
}
const plOpen = new Set();

// 飲食（50〜53）を、補助科目の名前で横に足す（当月）。金額のある行・列だけ
function crossHtml(col) {
  const its = Object.values(col.items[4]).filter((x) => FOOD_NOS.includes(x.a.no) && x.amt).sort((p, q) => p.a.no - q.a.no);
  const names = [...new Set(its.flatMap((x) => Object.keys(x.subs).filter((n) => x.subs[n])))];
  if (!names.length) return "";
  const order = FOOD_NOS.flatMap((no) => listFor(no).map((x) => x.name));
  names.sort((p, q) => (order.indexOf(p) + 1 || 999) - (order.indexOf(q) + 1 || 999));
  const rows = names.map((n) => [n, its.map((x) => x.subs[n] || 0)]);
  const rest = its.map((x) => x.amt - Object.values(x.subs).reduce((s, v) => s + v, 0));
  if (rest.some((v) => v)) rows.push(["未分類", rest]);
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const cell = (v) => `<td class="r num">${v ? yen(v) : ""}</td>`;
  return `<section class="panel nopad plcross"><h3 style="padding:10px 12px 0">飲食の横断まとめ（当月）</h3><div class="tablewrap"><table class="tbl tb st"><thead><tr><th>補助科目</th>${its.map((x) => `<th class="r">${esc(x.a.name)}</th>`).join("")}<th class="r">合計</th></tr></thead><tbody>
    ${rows.map(([n, v]) => `<tr><td>${esc(n)}</td>${v.map(cell).join("")}<td class="r num" style="font-weight:700">${yen(sum(v))}</td></tr>`).join("")}
    <tr class="tot"><td>合計</td>${its.map((x) => cell(x.amt)).join("")}${cell(sum(its.map((x) => x.amt)))}</tr></tbody></table></div></section>`;
}

// ---------- 画面 ----------
function stOf() {
  if (!state.st) state.st = { month: null, cmp: "prev", cmpMonth: null, scope: "all" };
  if (!state.st.month) state.st.month = state.month;
  return state.st;
}

function bar(kind, st, X, Y, extra) {
  const cmpOpts = [["prev", "前月"], ["lastyear", "昨年の同じ月"], ["custom", "好きな月"]];
  return `<div class="monthbar">
      <button type="button" class="navbtn" id="st-prev" aria-label="前の月">◀</button>
      <h2 id="st-title" style="min-width:190px">${esc(labelOf(X))}${kind === "bs" ? "末" : ""}</h2>
      <button type="button" class="navbtn" id="st-next" aria-label="次の月">▶</button>
      <span class="note">${kind === "bs" ? "貸借対照表（B/S）" : "損益計算書（P/L）"}</span>
      <span class="spacer"></span>
      <span class="note">比べる月：</span>
      <div class="seg" id="st-cmp">${cmpOpts.map(([k, n]) => `<button type="button" data-cmp="${k}" class="${st.cmp === k ? "on" : ""}">${n}</button>`).join("")}</div>
      ${st.cmp === "custom" ? `<input type="month" id="st-cmpm" value="${ym(idxOf(Y))}">` : `<span class="note">（${esc(labelOf(idxOf(Y)))}）</span>`}
      ${extra || ""}
      <button type="button" class="sub" id="st-csv">CSV</button>
      <button type="button" class="sub" id="st-print">印刷</button>
    </div>`;
}

function wire(kind, list, redraw, csvLines, fileBase) {
  const st = stOf();
  $("st-prev").addEventListener("click", () => { st.month = shiftMonth(st.month, -1); redraw(); });
  $("st-next").addEventListener("click", () => { st.month = shiftMonth(st.month, 1); redraw(); });
  $("st-cmp").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-cmp]");
    if (!b) return;
    st.cmp = b.dataset.cmp;
    if (st.cmp === "custom" && !st.cmpMonth) st.cmpMonth = shiftMonth(st.month, -1);
    redraw();
  });
  const cm = $("st-cmpm");
  if (cm) cm.addEventListener("change", (e) => { if (e.target.value) { st.cmpMonth = fromYm(e.target.value); redraw(); } });
  $("st-print").addEventListener("click", () => window.print());
  $("st-csv").addEventListener("click", () => {
    const blob = new Blob(["﻿" + csvLines().join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${fileBase}_${ym(idxOf(st.month))}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
  });
  $("view").onclick = (e) => {
    const a = e.target.closest("a.lk");
    if (!a) return;
    e.preventDefault();
    state.lg = state.lg || { cond: null, mode: "none" };
    state.lg.preset = { accountId: a.dataset.acc, side: "both", fromM: a.dataset.from, toM: a.dataset.to };
    state.tab = "ledger";
    document.querySelector('#nav [data-tab="ledger"]').click();
  };
}

const q = (x) => `"${String(x).replace(/"/g, '""')}"`;
const flag = (key, def) => { try { const v = localStorage.getItem(key); return v === null ? def : v === "1"; } catch (e) { return def; } };
const putFlag = (key, on) => { try { localStorage.setItem(key, on ? "1" : "0"); } catch (e) { /* 保存できなくても続ける */ } };

async function load(tab) {
  $("view").innerHTML = `<div class="placeholder">計算しています…</div>`;
  let list;
  try { list = await loadAllVouchers(); }
  catch (err) { showError("仕訳の読み込みに失敗しました：" + (err.code || err.message)); return null; }
  if (state.tab !== tab) return null;
  return list;
}

// ===== B/S =====
export async function renderBS() {
  const list = await load("bs");
  if (!list) return;
  try { await loadLoans(); } catch (err) { console.error("[B/S] 借入の読み込み", err); }
  if (state.tab === "bs") drawBS(list);
}

const bsOpen = new Set();
// 科目ごとの内訳（貸借内訳と同じ計算）：{ 科目ID: { 名前: 金額 } }
function bsItems(list, X, bal) {
  const out = {};
  computeBreakdown(list, state.accountsById, state.assets, X, state.parties).groups.forEach((g) => {
    if (g.accIds.length > 1 && !g.fixed) return;
    g.rows.forEach((r) => {
      const id = g.fixed ? r.accId : g.accIds[0];
      if (!id || !r.amt) return;
      const m = out[id] || (out[id] = {});
      m[r.label] = (m[r.label] || 0) + r.amt;
    });
  });
  Object.keys(out).forEach((id) => {
    const rest = (bal[id] || 0) - Object.values(out[id]).reduce((s, x) => s + x, 0);
    if (rest) out[id]["（指定なし）"] = (out[id]["（指定なし）"] || 0) + rest;
  });
  return out;
}

function drawBS(list) {
  const st = stOf();
  const X = idxOf(st.month), Yk = compareMonth(st.month, st), Y = idxOf(Yk);
  const c = bsAt(list, state.accountsById, X), p = bsAt(list, state.accountsById, Y);
  const accs = state.accounts.filter((a) => !a.hidden);
  const inCat = (cat, kind) => accs.filter((a) => a.category === cat && a.kind === kind).sort((x, y) => x.no - y.no)
    .filter((a) => (c.bal[a.id] || 0) !== 0 || (p.bal[a.id] || 0) !== 0);

  const ratio = flag("bs-ratio", true), span = ratio ? 5 : 4;
  const pct = (n) => (c.A > 0 ? (n / c.A * 100).toFixed(1) + "%" : "—");
  const rc = (n) => (ratio ? `<td class="r num rt">${pct(n)}</td>` : "");
  const cg = ratio
    ? `<colgroup><col style="width:32%"><col style="width:19%"><col style="width:13%"><col style="width:19%"><col style="width:17%"></colgroup>`
    : `<colgroup><col style="width:34%"><col style="width:22%"><col style="width:22%"><col style="width:22%"></colgroup>`;
  const head = cg + `<thead><tr><th>科目</th><th class="r">${esc(labelOf(X))}末</th>${ratio ? '<th class="r" title="総資産に対する割合">割合</th>' : ""}<th class="r">${esc(labelOf(Y))}末</th><th class="r">増減</th></tr></thead>`;
  const ci = bsItems(list, X, c.bal), pi = bsItems(list, Y, p.bal);
  const names = (a) => [...new Set([...Object.keys(ci[a.id] || {}), ...Object.keys(pi[a.id] || {})])].filter((n) => (ci[a.id] || {})[n] || (pi[a.id] || {})[n]);
  const row = (a, sign) => {
    const cv = (c.bal[a.id] || 0) * sign, pv = (p.bal[a.id] || 0) * sign;
    const ns = names(a), open = bsOpen.has(a.id);
    const tg = ns.length ? `<button type="button" class="pltg" data-tg="${esc(a.id)}" aria-expanded="${open}" aria-label="内訳を${open ? "閉じる" : "開く"}">${open ? "▼" : "▶"}</button>` : "";
    const detail = open ? ns.map((n) => { const x = (ci[a.id] || {})[n] || 0, y = (pi[a.id] || {})[n] || 0; return `<tr class="plsub"><td>${esc(n)}</td><td class="r num">${num(x)}</td>${ratio ? '<td class="r num rt"></td>' : ""}<td class="r num muted2">${num(y)}</td><td class="r num">${dif(x - y)}</td></tr>`; }).join("") : "";
    return `<tr><td>${tg}${link(a.id, "20.1", keyOf(X), accChip(a))}</td><td class="r num">${num(cv)}</td>${rc(cv)}<td class="r num muted2">${num(pv)}</td><td class="r num">${dif(cv - pv)}</td></tr>` + detail;
  };
  const subRow = (name, cv, pv, cls) => `<tr class="${cls || "sub"}"><td>${esc(name)}</td><td class="r num">${yen(cv)}</td>${rc(cv)}<td class="r num">${yen(pv)}</td><td class="r num">${dif(cv - pv)}</td></tr>`;
  const catSum = (cat, kind, sign, by) => inCat(cat, kind).reduce((s, a) => s + (by.bal[a.id] || 0) * sign, 0);

  let left = "";
  ASSET_CATS.forEach((cat) => {
    const rs = inCat(cat, "asset");
    if (!rs.length) return;
    left += ` <tr class="grp"><td colspan="${span}">${esc(cat)}</td></tr>` + rs.map((a) => row(a, 1)).join("") + subRow(cat + " 計", catSum(cat, "asset", 1, c), catSum(cat, "asset", 1, p));
  });
  left += subRow("資産 合計", c.A, p.A, "tot");

  let right = "";
  LIAB_CATS.forEach((cat) => {
    const rs = inCat(cat, "liability");
    if (!rs.length) return;
    right += ` <tr class="grp"><td colspan="${span}">${esc(cat)}</td></tr>` + rs.map((a) => row(a, 1)).join("") + subRow(cat + " 計", catSum(cat, "liability", 1, c), catSum(cat, "liability", 1, p));
  });
  right += subRow("負債 合計", c.L, p.L, "tot");
  let eqPart = "";
  const eqAccs = accs.filter((a) => a.kind === "equity").sort((x, y) => x.no - y.no).filter((a) => (c.bal[a.id] || 0) !== 0 || (p.bal[a.id] || 0) !== 0);
  eqPart += `<tr class="grp"><td colspan="${span}">純資産</td></tr>` + eqAccs.map((a) => row(a, a.no === 91 ? -1 : 1)).join("") +
    subRow("前期までの損益（繰越）", c.prev, p.prev, "") + subRow("当期純損益（その年の1月〜）", c.cur, p.cur, "") +
    subRow("純資産 合計", c.eq, p.eq, "tot");
  eqPart += subRow("負債 ＋ 純資産 合計", c.L + c.eq, p.L + p.eq, "tot");

  const okC = c.gap === 0, okP = p.gap === 0;
  const check = `<div class="${okC && okP ? "okbadge" : "warnbadge"}" id="bs-check">資産 − 負債 − 純資産：${esc(labelOf(X))}末 ${yen(c.gap)} ${okC ? "✓" : "✗"}　${esc(labelOf(Y))}末 ${yen(p.gap)} ${okP ? "✓" : "✗"}</div>`;

  // 経営の指標
  const ic = bsIndicators(list, state.accountsById, X), ip = bsIndicators(list, state.accountsById, Y);
  const pc = (r) => (r === null ? "—" : (r * 100).toLocaleString("ja-JP", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%");
  const mo = (r) => (r === null ? "—" : r.toFixed(1) + "か月");
  const po = (r) => (r === null ? "—" : r === 0 ? "完済" : `あと${r}か月`);
  const ir = (name, k, f, how, sub2) => `<tr><td${sub2 ? ' style="padding-left:22px"' : ""}>${name}</td><td class="r num"><b>${f(ic[k])}</b></td><td class="r num muted2">${f(ip[k])}</td><td class="how">${how}</td></tr>`;
  const year1 = `流動負債に返済1年分を足す`;
  const indic = `<section class="panel nopad bsind"><div class="panel-head"><h3><span class="bar"></span>経営の指標</h3></div><div class="tablewrap"><table class="tbl tb st"><colgroup><col style="width:34%"><col style="width:17%"><col style="width:17%"><col style="width:32%"></colgroup>
    <thead><tr><th>指標</th><th class="r">${esc(labelOf(X))}末</th><th class="r">${esc(labelOf(Y))}末</th><th>計算</th></tr></thead><tbody>
    <tr class="grp"><td colspan="4">支払う力</td></tr>
    ${ir("流動比率", "cur", pc, "流動資産 ÷ 流動負債")}${ir("借入の1年分を含む", "cur1", pc, year1, true)}
    ${ir("当座比率", "quick", pc, "（現金・預金＋売掛金）÷ 流動負債")}${ir("借入の1年分を含む", "quick1", pc, year1, true)}
    ${ir("手元の現金は生活費の何か月分", "months", mo, "現金・預金 ÷ 今年の月平均の生活費")}
    <tr class="grp"><td colspan="4">借入と体力</td></tr>
    ${ir("自己資本比率", "equity", pc, "純資産 ÷ 総資産")}
    ${ir("借入の完済まで", "payoff", po, ic.monthly ? `借入残高 ÷ 月${yen(ic.monthly)}円（直近の返済額。利息は考えない）` : "直近の返済がありません")}
    </tbody></table></div></section>`;

  const ratioBox = `<label class="note"><input type="checkbox" id="bs-ratio" ${ratio ? "checked" : ""}> 割合も表示</label>`;

  $("view").innerHTML = bar("bs", st, X, Yk, ratioBox) + `<div class="note" style="margin:-4px 0 10px">${check}</div>
    <div class="stgrid">
      <section class="panel nopad"><div class="panel-head"><h3><span class="bar"></span>資産</h3></div><div class="tablewrap"><table class="tbl tb st">${head}<tbody>${left}</tbody></table></div></section>
      <section class="panel nopad"><div class="panel-head"><h3><span class="bar"></span>負債と純資産</h3></div><div class="tablewrap"><table class="tbl tb st">${head}<tbody>${right}</tbody></table><table class="tbl tb st eq">${cg}<tbody>${eqPart}</tbody></table></div></section>
      <div class="bscol2"></div>
    </div>`;
  // 右側は「負債と純資産」の下に指標を置く
  { const col = document.querySelector("#view .bscol2"), right2 = document.querySelectorAll("#view .stgrid > section")[1];
    col.appendChild(right2); col.insertAdjacentHTML("beforeend", indic); }
  $("bs-ratio").addEventListener("change", (e) => { putFlag("bs-ratio", e.target.checked); drawBS(list); });
  const bsIds = accs.filter((a) => names(a).length).map((a) => a.id);
  if (bsIds.length) {
    $("view").querySelector(".stgrid").insertAdjacentHTML("beforebegin", `<div class="plops"><span class="note">▶ を押すと内訳が開きます。</span> <button type="button" class="sub" id="bs-openall">すべて開く</button> <button type="button" class="sub" id="bs-closeall">すべて閉じる</button></div>`);
    $("bs-openall").addEventListener("click", () => { bsIds.forEach((id) => bsOpen.add(id)); drawBS(list); });
    $("bs-closeall").addEventListener("click", () => { bsOpen.clear(); drawBS(list); });
  }
  $("view").querySelectorAll(".pltg").forEach((b) => b.addEventListener("click", () => { const id = b.dataset.tg; if (bsOpen.has(id)) bsOpen.delete(id); else bsOpen.add(id); drawBS(list); }));

  wire("bs", list, () => drawBS(list), () => {
    const L = [["区分", "番号", "科目", `${labelOf(X)}末`, `${labelOf(Y)}末`, "増減"].map(q).join(",")];
    accs.filter((a) => ["asset", "liability", "equity"].includes(a.kind)).sort((x, y) => x.no - y.no).forEach((a) => {
      const sg = a.no === 91 ? -1 : 1, cv = (c.bal[a.id] || 0) * sg, pv = (p.bal[a.id] || 0) * sg;
      if (cv || pv) L.push([q(a.category), a.no, q(a.name), cv, pv, cv - pv].join(","));
    });
    L.push([q("純資産"), "", q("前期までの損益（繰越）"), c.prev, p.prev, c.prev - p.prev].join(","));
    L.push([q("純資産"), "", q("当期純損益"), c.cur, p.cur, c.cur - p.cur].join(","));
    L.push([q("合計"), "", q("資産"), c.A, p.A, c.A - p.A].join(","), [q("合計"), "", q("負債"), c.L, p.L, c.L - p.L].join(","), [q("合計"), "", q("純資産"), c.eq, p.eq, c.eq - p.eq].join(","));
    return L;
  }, "B-S");
}

// ===== P/L =====
export async function renderPL() {
  const list = await load("pl");
  if (!list) return;
  try { await loadLoans(); } catch (err) { showError("返済表を読み込めませんでした：" + (err.code || err.message)); }
  if (state.tab === "pl") drawPL(list);
}

const STAGES = [
  [1, "Ⅰ 事業", "売上 − 事業の経費"],
  [2, "Ⅱ 給与・その他の収入", ""],
  [3, "Ⅲ 税金・社会保険", ""],
  [4, "Ⅴ 生活費", "事業以外の経費（76は除く）"],
  [5, "Ⅵ 評価・特別損益", "評価益はプラス、評価損はマイナス"]
];

export function plColumns(list, accountsById, st) {
  const X = idxOf(st.month), Y = idxOf(compareMonth(st.month, st));
  const y0 = X - (X % 12);
  const ns = st.noSal === undefined ? false : st.noSal;
  return [plCalc(list, accountsById, X, X, st.scope, ns), plCalc(list, accountsById, Y, Y, st.scope, ns), plCalc(list, accountsById, y0, X, st.scope, ns)];
}

const isFam = (a) => a.no === 76;

function drawPL(list) {
  const st = stOf();
  st.noSal = getNoSal();
  const X = idxOf(st.month), Yk = compareMonth(st.month, st), Y = idxOf(Yk), y0 = X - (X % 12);
  const cols = plColumns(list, state.accountsById, st); // [当月, 比較月, 今年の累計]
  const scopes = [["all", "全体"], ["biz", "事業だけ"], ["life", "生活だけ"]];

  const cell = (n, bold) => `<td class="r num"${bold ? ' style="font-weight:700"' : ""}>${num(n)}</td>`;
  const mk = (label, f, cls, withDiff = true) => {
    const [c, p, t] = cols.map(f);
    return `<tr class="${cls}"><td>${esc(label)}</td>${cell(c, 1)}<td class="r num muted2">${num(p)}</td><td class="r num">${withDiff ? dif(c - p) : ""}</td>${cell(t)}</tr>`;
  };
  const hide0 = flag("pl-hide0", false);
  // 科目の行。kind を指定すると、収益だけ・費用だけに分ける。「0の項目を隠す」は、当月が0の行を省く（合計はそのまま）
  const rowsOf = (stg, kind, only) => {
    const ids = new Set();
    cols.forEach((cl) => Object.keys(cl.items[stg]).forEach((k) => ids.add(k)));
    return [...ids].map((id) => state.accountsById[id]).filter((a) => (!kind || a.kind === kind) && (!only || only(a))).sort((a, b) => a.no - b.no).map((a) => {
      const v = cols.map((cl) => ((cl.items[stg][a.id] || {}).amt || 0));
      if ((!v[0] && !v[1] && !v[2]) || (hide0 && !v[0])) return "";
      const lk = (html) => link(a.id, keyOf(X), keyOf(X), html);
      const subs = subRows(cols, stg, a), open = plOpen.has(a.id);
      const tg = subs.length ? `<button type="button" class="pltg" data-tg="${esc(a.id)}" aria-expanded="${open}" aria-label="補助科目を${open ? "閉じる" : "開く"}">${open ? "▼" : "▶"}</button>` : "";
      return `<tr><td>${tg}${lk(accChip(a))}</td><td class="r num">${num(v[0])}</td><td class="r num muted2">${num(v[1])}</td><td class="r num">${dif(v[0] - v[1])}</td><td class="r num">${link(a.id, keyOf(y0), keyOf(X), num(v[2]))}</td></tr>` +
        (open ? subs.filter((r) => !hide0 || r.v[0]).map((r) => `<tr class="plsub"><td>${esc(r.name)}</td><td class="r num">${num(r.v[0])}</td><td class="r num muted2">${num(r.v[1])}</td><td class="r num">${dif(r.v[0] - r.v[1])}</td><td class="r num">${num(r.v[2])}</td></tr>`).join("") : "");
    }).join("");
  };
  const grp = (stg, name, note) => `<tr class="grp"><td colspan="5">${esc(name)}${note ? ` <span class="note">${esc(note)}</span>` : ""}</td></tr>`;

  // 左（Ⅰ〜Ⅲ）と右（Ⅳ・Ⅴ）に分けて作る。画面ではつなげ、印刷では左右に並べる
  const left = grp(...STAGES[0])
    + rowsOf(1, "revenue") + mk("事業の収益 計", (c) => c.t.rev1, "sub")
    + rowsOf(1, "expense") + mk("事業の経費 計", (c) => c.t.exp1, "sub")
    + mk("事業利益（収益−経費）", (c) => c.t.p1, "sub")
    + (st.scope === "life" ? "" : mk("　＋ 物の減価償却費を足し戻す", (c) => c.t.dep, "ebadd")
      + (cols.some((c) => c.t.int) ? mk("　＋ 支払利息を足し戻す", (c) => c.t.int, "ebadd") : "")
      + mk("減価償却前の利益（EBITDA）", (c) => c.t.ebitda, "sub ebitda"))
    + grp(...STAGES[1]) + rowsOf(2) + mk("給与・その他の収入 計", (c) => c.t.in2, "sub") + mk("税引前の収入 計（Ⅰ＋Ⅱ）", (c) => c.t.pre, "sub")
    + grp(...STAGES[2]) + rowsOf(3) + mk("税金・社会保険 計", (c) => c.t.tax, "sub")
    + grp(4, "Ⅳ 家計費（生活費支給）") + rowsOf(4, null, isFam) + mk("手取り（Ⅰ＋Ⅱ−Ⅲ−Ⅳ）", (c) => c.t.take, "sub");
  // 実質の貯蓄：貯蓄に回せる額から借入返済を引いた参考の額（損益には入れない）。全体で、給与面を除かないときだけ
  const canReal = st.scope === "all" && !st.noSal;
  let real = "";
  if (canReal) {
    const now = idxOf(monthOf(ymd(new Date())));
    const rp = [[X, X], [Y, Y], [y0, X]].map(([s, e]) => repayIn(list, state.accountsById, state.loans, s, e, now));
    const v = rp.map((r, i) => cols[i].t.save - r.amt);
    const yoy = (i) => (rp[i].plan ? `<span class="plplan">予定</span>` : "");
    const pb = `<button type="button" class="pltg plrealbtn" aria-expanded="${plReal}" aria-label="借入返済を考慮した額を${plReal ? "閉じる" : "開く"}">${plReal ? "−" : "＋"}</button>`;
    real = `<tr class="sub"><td>${pb}貯蓄に回せる額（手取り−生活費）</td><td class="r num" style="font-weight:700">${num(cols[0].t.save)}</td><td class="r num muted2">${num(cols[1].t.save)}</td><td class="r num">${dif(cols[0].t.save - cols[1].t.save)}</td><td class="r num">${num(cols[2].t.save)}</td></tr>` +
      (plReal ? `<tr class="plsub plreal"><td>実質貯蓄に回せる額（借入金考慮）<div class="note">借入返済 ${rp.map((r) => yen(r.amt)).join("／")} を引いた参考の額</div></td><td class="r num">${num(v[0])}${yoy(0)}</td><td class="r num muted2">${num(v[1])}${yoy(1)}</td><td class="r num">${dif(v[0] - v[1])}</td><td class="r num">${num(v[2])}${yoy(2)}</td></tr>` : "");
  }
  const right = grp(...STAGES[3]) + rowsOf(4, null, (a) => !isFam(a)) + mk("生活費 計", (c) => c.t.life, "sub") + (real || mk("貯蓄に回せる額（手取り−生活費）", (c) => c.t.save, "sub"))
    + grp(5, "Ⅵ 評価・特別損益", "益 − 損")
    + rowsOf(5, "revenue") + mk("評価・特別益 計", (c) => c.t.g5, "sub")
    + rowsOf(5, "expense") + mk("評価・特別損失 計", (c) => c.t.l5, "sub")
    + mk("評価・特別損益 計（益−損）", (c) => c.t.v5, "sub")
    + mk("当期純損益（B/Sの純資産へ）", (c) => c.t.net, "tot");

  // 試算表と同じ数字になるか確かめる（全体のときだけ）
  let chk = "";
  if (st.noSal) chk = `<span class="note">給与面を除いた数字です（試算表との一致確認は、チェックを外すと出ます）</span>`;
  else if (st.scope === "all") {
    const { pl } = computeTrial(list, state.accountsById, X, X);
    const tbNet = pl[X] || 0;
    const ytd = Object.keys(pl).reduce((s, k) => (+k >= y0 && +k <= X ? s + pl[k] : s), 0);
    const ok = tbNet === cols[0].t.net && ytd === cols[2].t.net;
    chk = `<span class="${ok ? "okbadge" : "warnbadge"}" id="pl-check">試算表の損益と ${ok ? "一致 ✓" : "合いません ✗"}</span>`;
  }
  const scopeSeg = `<div class="seg" id="st-scope">${scopes.map(([k, n]) => `<button type="button" data-scope="${k}" class="${st.scope === k ? "on" : ""}">${n}</button>`).join("")}</div>`;

  const hideBox = `<label class="note"><input type="checkbox" id="pl-hide0" ${hide0 ? "checked" : ""}> 当月0の項目を隠す</label>`;
  const thead = (short) => `<thead><tr><th>項目</th><th class="r">${esc(short ? (X % 12) + 1 + "月" : labelOf(X))}</th><th class="r">${esc(short ? (Math.floor(Y / 12) === Math.floor(X / 12) ? (Y % 12) + 1 + "月" : labelOf(Y)) : labelOf(Y))}</th><th class="r">増減</th><th class="r">${short ? "累計" : `${2000 + Math.floor(X / 12)}年の累計（1月〜${(X % 12) + 1}月）`}</th></tr></thead>`;
  const half = (rows) => `<table class="tbl tb st">${thead(true)}<tbody>${rows}</tbody></table>`;

  $("view").innerHTML = bar("pl", st, X, Yk, scopeSeg + noSalBox(st.noSal) + hideBox + chk) + `
    <section class="panel nopad plscreen"><div class="tablewrap"><table class="tbl tb st plt">
      ${thead(false)}<tbody>${left + right}</tbody></table></div></section>
    <div class="plprint">${half(left)}${half(right)}</div>
    ${crossHtml(cols[0])}
    <div class="note" style="margin-top:8px">事業の経費＝仕訳の「事業」印が付いた経費。家計費＝76（家族へ渡す分）。生活費＝それ以外の経費。金額をクリックすると元帳に移ります。</div>`;

  const nb = document.querySelector("#view input[data-nosal]");
  if (nb) nb.addEventListener("change", () => { setNoSal(nb.checked); drawPL(list); });
  const subIds = [1, 2, 3, 4, 5].flatMap((stg) => [...new Set(cols.flatMap((cl) => Object.keys(cl.items[stg])))].filter((id) => subRows(cols, stg, state.accountsById[id]).length));
  if (subIds.length) {
    $("view").querySelector(".plscreen").insertAdjacentHTML("beforebegin", `<div class="plops"><span class="note">▶ を押すと補助科目が開きます。</span> <button type="button" class="sub" id="pl-openall">すべて開く</button> <button type="button" class="sub" id="pl-closeall">すべて閉じる</button></div>`);
    $("pl-openall").addEventListener("click", () => { subIds.forEach((id) => plOpen.add(id)); drawPL(list); });
    $("pl-closeall").addEventListener("click", () => { plOpen.clear(); drawPL(list); });
  }
  $("view").querySelectorAll(".pltg[data-tg]").forEach((b) => b.addEventListener("click", () => { const id = b.dataset.tg; if (plOpen.has(id)) plOpen.delete(id); else plOpen.add(id); drawPL(list); }));
  $("view").querySelectorAll(".plrealbtn").forEach((b) => b.addEventListener("click", () => { plReal = !plReal; drawPL(list); }));
  $("pl-hide0").addEventListener("change", (e) => { putFlag("pl-hide0", e.target.checked); drawPL(list); });
  $("st-scope").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-scope]");
    if (!b) return;
    st.scope = b.dataset.scope;
    drawPL(list);
  });
  wire("pl", list, () => drawPL(list), () => {
    const L = [["段階", "科目", labelOf(X), labelOf(Y), "増減", "今年の累計"].map(q).join(",")];
    STAGES.forEach(([stg, name]) => {
      const ids = new Set();
      cols.forEach((cl) => Object.keys(cl.items[stg]).forEach((k) => ids.add(k)));
      [...ids].map((id) => state.accountsById[id]).sort((a, b) => a.no - b.no).forEach((a) => {
        const v = cols.map((cl) => ((cl.items[stg][a.id] || {}).amt || 0));
        const sn = isFam(a) ? "Ⅳ 家計費（生活費支給）" : name;
        if (v[0] || v[1] || v[2]) L.push([q(sn), q(a.no + " " + a.name), v[0], v[1], v[0] - v[1], v[2]].join(","));
        subRows(cols, stg, a).forEach((r) => L.push([q(sn), q(a.no + " " + a.name + "／" + r.name), r.v[0], r.v[1], r.v[0] - r.v[1], r.v[2]].join(",")));
      });
    });
    [["事業の収益", "rev1"], ["事業の経費", "exp1"], ["事業利益", "p1"], ["物の減価償却費", "dep"], ["事業の支払利息", "int"], ["EBITDA", "ebitda"], ["給与・その他の収入", "in2"], ["税引前の収入", "pre"], ["税金・社会保険", "tax"], ["家計費（生活費支給）", "fam"], ["手取り", "take"], ["生活費", "life"], ["貯蓄に回せる額", "save"], ["評価・特別益", "g5"], ["評価・特別損失", "l5"], ["評価・特別損益", "v5"], ["当期純損益", "net"]]
      .forEach(([n, k]) => L.push([q("小計"), q(n), cols[0].t[k], cols[1].t[k], cols[0].t[k] - cols[1].t[k], cols[2].t[k]].join(",")));
    return L;
  }, "P-L");
}
