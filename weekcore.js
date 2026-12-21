// 週間タブの計算（画面に依存しない部分）：週の範囲、P/L（3通りの見方）、B/S の週の初めと終わり、C/F（営業・投資・財務）
import { matchesRec } from "./recurring.js?v=0.2I48";
import { voucherCash, classify, CF_ROWS, isCash } from "./cashflow.js?v=0.2I48";
import { isSalAcc } from "./nosal.js?v=0.2I48";

// ---------- 日付 ----------
const P = (s) => { const [y, m, d] = s.split("-").map((x) => parseInt(x, 10)); return new Date(y, m - 1, d); };
export const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const addDays = (s, n) => { const d = P(s); d.setDate(d.getDate() + n); return fmt(d); };
export const daysBetween = (a, b) => Math.round((P(b) - P(a)) / 86400000) + 1; // a〜b の日数（両端を含む）
// その日を含む週の月曜日
export const weekStart = (s) => { const d = P(s); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return fmt(d); };
export const weekEnd = (start) => addDays(start, 6);
export const monthStartOf = (s) => s.slice(0, 8) + "01";
export const yearStartOf = (s) => s.slice(0, 5) + "01-01";
const ymOf = (s) => s.slice(0, 7);
const dim = (ym) => { const [y, m] = ym.split("-").map((x) => parseInt(x, 10)); return new Date(y, m, 0).getDate(); };
const prevYm = (ym, n) => { const [y, m] = ym.split("-").map((x) => parseInt(x, 10)); const d = new Date(y, m - 1 - n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

// ---------- 仕訳の分類 ----------
// 月次決算の仕訳（償却・評価替え・按分・月末の調整）
export const isMonthEndVoucher = (v) => ["valuation", "alloc", "depr"].includes(v.kind) || ["valuation", "depreciation"].includes(v.auto);
// 初期の固定費科目：減価償却費・支払利息（ほかは、定期支払に登録した仕訳、または設定で選んだ科目）
export const DEFAULT_FIXED_NOS = [74, 79];

// 設定：{ fixedAccIds:[...] | null }。null なら初期の科目
export function fixedSet(accounts, cfg) {
  const ids = cfg && Array.isArray(cfg.fixedAccIds) ? cfg.fixedAccIds : accounts.filter((a) => DEFAULT_FIXED_NOS.includes(a.no)).map((a) => a.id);
  return new Set(ids);
}

// 仕訳の明細（損益の科目）を、行き先ごとに仕分ける。
// kind: inc（収入）, sal（給与）, var（変動費）, fix（固定費）, mend（月次決算・特別）
function bucketOf(v, l, a, ctx) {
  if (isMonthEndVoucher(v) || a.category === "評価・特別損益") return "mend";
  if (a.kind === "revenue") return a.no === 90 ? "sal" : "inc";
  if (ctx.fixed.has(a.id)) return "fix";
  if (ctx.recMatched(v)) return "fix";
  return "var";
}

export function makeCtx(accountsById, recs, cfg) {
  const accounts = Object.values(accountsById);
  const live = (recs || []).filter((r) => r.active !== false);
  const cache = new Map();
  return {
    accountsById, fixed: fixedSet(accounts, cfg),
    recMatched: (v) => { if (!cache.has(v)) cache.set(v, live.some((r) => matchesRec(r, v))); return cache.get(v); }
  };
}

// from〜to（日付）の損益を、行き先ごと・科目ごとに集計。scope: all / biz / life
// 戻り値 { b:{inc,sal,var,fix,mend}: {accId: 金額}（収益は貸方−借方、費用は借方−貸方） }
export function plRaw(list, ctx, from, to, scope) {
  const b = { inc: {}, sal: {}, var: {}, fix: {}, mend: {} };
  list.forEach((v) => {
    if (v.deleted || !v.date || v.date < from || v.date > to) return;
    (v.lines || []).forEach((l) => {
      const a = ctx.accountsById[l.accId];
      if (!a || (a.kind !== "revenue" && a.kind !== "expense")) return;
      if (ctx.noSal && isSalAcc(a)) return;
      const isBiz = a.no === 48 || l.biz === "biz";
      if (scope === "biz" && !isBiz) return;
      if (scope === "life" && isBiz) return;
      const k = bucketOf(v, l, a, ctx);
      const dr = l.side === "debit" ? l.amount : -l.amount;
      b[k][a.id] = (b[k][a.id] || 0) + (a.kind === "revenue" ? -dr : dr);
    });
  });
  return b;
}

// 日割りの基準：その日が属する月の「直前3か月」の合計÷日数（固定費・給与）。直前の月に実績がなければ、その月自身を使う
const rateCache = new WeakMap();
function dailyRates(list, ctx, ym, scope) {
  let m = rateCache.get(list); if (!m) { m = new Map(); rateCache.set(list, m); }
  const key = ym + "|" + scope + "|" + (ctx.noSal ? "ns" : "") + "|" + [...ctx.fixed].sort().join(",");
  if (m.has(key)) return m.get(key);
  const mk = (from, to) => { const r = plRaw(list, ctx, from, to, scope); return { sal: r.sal, fix: r.fix }; };
  const sum = (o, x) => { Object.keys(x).forEach((k) => { o[k] = (o[k] || 0) + x[k]; }); };
  const tot = { sal: {}, fix: {} };
  let days = 0;
  for (let i = 1; i <= 3; i++) {
    const p = prevYm(ym, i), r = mk(p + "-01", p + "-" + String(dim(p)).padStart(2, "0"));
    if (Object.keys(r.sal).length || Object.keys(r.fix).length) { sum(tot.sal, r.sal); sum(tot.fix, r.fix); days += dim(p); }
  }
  if (!days) { const r = mk(ym + "-01", ym + "-" + String(dim(ym)).padStart(2, "0")); sum(tot.sal, r.sal); sum(tot.fix, r.fix); days = dim(ym); }
  const out = { sal: {}, fix: {} };
  ["sal", "fix"].forEach((k) => Object.keys(tot[k]).forEach((id) => { out[k][id] = tot[k][id] / days; }));
  m.set(key, out);
  return out;
}

// 画面に出す損益。mode: 0 実際 / 1 変動分だけ / 2 固定費と給与を日割りで均す
// 戻り値 { sections:[{key,label,total,rows:[{id,name,amt}]}], inc, exp, profit }
export function plView(list, ctx, from, to, mode, scope) {
  const raw = plRaw(list, ctx, from, to, scope);
  let use = { inc: raw.inc, sal: raw.sal, var: raw.var, fix: raw.fix, mend: raw.mend };
  if (mode === 1) use = { inc: raw.inc, sal: {}, var: raw.var, fix: {}, mend: {} };
  if (mode === 2) {
    const sal = {}, fix = {};
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const r = dailyRates(list, ctx, ymOf(d), scope);
      Object.keys(r.sal).forEach((id) => { sal[id] = (sal[id] || 0) + r.sal[id]; });
      Object.keys(r.fix).forEach((id) => { fix[id] = (fix[id] || 0) + r.fix[id]; });
    }
    Object.keys(sal).forEach((id) => { sal[id] = Math.round(sal[id]); }); Object.keys(fix).forEach((id) => { fix[id] = Math.round(fix[id]); });
    use = { inc: raw.inc, sal, var: raw.var, fix, mend: {} };
  }
  const label = { inc: "収入（売上・その他）", sal: mode === 2 ? "給与（日割り）" : "給与", var: "変動費", fix: mode === 2 ? "固定費（日割り）" : "固定費", mend: "月次決算・特別損益" };
  const sections = ["inc", "sal", "var", "fix", "mend"].map((k) => {
    const rows = Object.keys(use[k]).filter((id) => use[k][id] !== 0).map((id) => ({ id, name: ctx.accountsById[id] ? `${ctx.accountsById[id].no} ${ctx.accountsById[id].name}` : id, no: ctx.accountsById[id] ? ctx.accountsById[id].no : 0, amt: use[k][id] })).sort((x, y) => x.no - y.no);
    return { key: k, label: label[k], total: rows.reduce((s, r) => s + r.amt, 0), rows, income: k === "inc" || k === "sal" };
  });
  const inc = sections.filter((s) => s.income).reduce((s, x) => s + x.total, 0);
  const exp = sections.filter((s) => !s.income).reduce((s, x) => s + x.total, 0);
  return { sections, inc, exp, profit: inc - exp };
}

// 週ごとの損益の並び（棒グラフ用）。endStart＝いちばん新しい週の月曜日、n週ぶん（古い順）
export function weeklyProfits(list, ctx, endStart, n, mode, scope) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const s = addDays(endStart, -7 * i), e = weekEnd(s);
    out.push({ start: s, end: e, profit: plView(list, ctx, s, e, mode, scope).profit });
  }
  return out;
}

// ---------- B/S ----------
// date 時点（その日の終わり）の科目ごとの残高。資産は借方−貸方、負債は貸方−借方
export function balancesAt(list, accountsById, date) {
  const bal = {};
  list.forEach((v) => {
    if (v.deleted || !v.date || v.date > date) return;
    (v.lines || []).forEach((l) => {
      const a = accountsById[l.accId];
      if (!a || (a.kind !== "asset" && a.kind !== "liability")) return;
      const dr = l.side === "debit" ? l.amount : -l.amount;
      bal[a.id] = (bal[a.id] || 0) + (a.kind === "asset" ? dr : -dr);
    });
  });
  return bal;
}
export const ASSET_GROUPS = ["現金・預金", "その他流動資産", "金融資産", "固定資産"];
export const LIAB_GROUPS = ["流動負債", "固定負債"];

// 週の初め（前週の日曜日の終わり）と、週の終わり。戻り値 { groups:[{label,kind,start,end,rows:[{id,name,start,end}]}], A:{start,end}, L:{...}, Q:{...} }
export function bsWeek(list, accountsById, from, to) {
  const b0 = balancesAt(list, accountsById, addDays(from, -1)), b1 = balancesAt(list, accountsById, to);
  const accs = Object.values(accountsById).filter((a) => a.kind === "asset" || a.kind === "liability");
  const mk = (label, kind) => {
    const rows = accs.filter((a) => a.kind === kind && a.category === label).map((a) => ({ id: a.id, no: a.no, name: `${a.no} ${a.name}`, start: b0[a.id] || 0, end: b1[a.id] || 0 }))
      .filter((r) => r.start !== 0 || r.end !== 0).sort((x, y) => x.no - y.no);
    return { label, kind, rows, start: rows.reduce((s, r) => s + r.start, 0), end: rows.reduce((s, r) => s + r.end, 0) };
  };
  const groups = [...ASSET_GROUPS.map((l) => mk(l, "asset")), ...LIAB_GROUPS.map((l) => mk(l, "liability"))];
  const sum = (kind, k) => groups.filter((g) => g.kind === kind).reduce((s, g) => s + g[k], 0);
  const A = { start: sum("asset", "start"), end: sum("asset", "end") }, L = { start: sum("liability", "start"), end: sum("liability", "end") };
  return { groups, A, L, Q: { start: A.start - L.start, end: A.end - L.end } };
}

// ---------- C/F ----------
export const CF_GROUP_LABEL = { op: "営業CF（日々のお金の出入り）", inv: "投資CF（証券・仮想通貨・固定資産）", fin: "財務CF（借入・返済・事業主貸借）" };
// from〜to の C/F。excludeBig が数値（円）なら、現金が減る額がその額以上の仕訳を除く
export function cfWeek(list, accountsById, from, to, excludeBig, noSal = false) {
  const rows = {};
  CF_ROWS.forEach((r) => { rows[r.key] = { total: 0, accs: {} }; });
  let bigN = 0, bigSum = 0;
  list.forEach((v) => {
    if (v.deleted || !v.date) return;
    const vc = voucherCash(v, accountsById);
    if (!vc.hasCash) return;
    if (v.date < from) return;
    if (v.date > to) return;
    if (vc.opening) return;
    if (noSal && vc.parts.every((p) => isSalAcc(p.a))) return;
    if (excludeBig && vc.cash <= -excludeBig) { bigN++; bigSum += vc.cash; return; }
    vc.parts.forEach((p) => {
      if (noSal && isSalAcc(p.a)) return;
      const key = classify(p.a, p.l), r = rows[key];
      r.total += p.eff;
      r.accs[p.a.id] = (r.accs[p.a.id] || 0) + p.eff;
    });
  });
  const groups = ["op", "inv", "fin"].map((g) => {
    const rs = CF_ROWS.filter((r) => r.group === g).map((r) => ({
      key: r.key, label: r.label, total: rows[r.key].total,
      accs: Object.keys(rows[r.key].accs).filter((id) => rows[r.key].accs[id] !== 0).map((id) => ({ id, name: `${accountsById[id].no} ${accountsById[id].name}`, no: accountsById[id].no, amt: rows[r.key].accs[id] })).sort((x, y) => x.no - y.no)
    })).filter((r) => r.total !== 0 || r.accs.length);
    return { key: g, label: CF_GROUP_LABEL[g], total: rs.reduce((s, r) => s + r.total, 0), rows: rs };
  });
  const net = groups.reduce((s, g) => s + g.total, 0);
  // 週の初めの現金・預金（期首の仕訳を含む全期間の合計）
  let cashStart = 0;
  list.forEach((v) => { if (v.deleted || !v.date || v.date >= from) return; const vc = voucherCash(v, accountsById); if (vc.hasCash) cashStart += vc.cash; });
  return { groups, net, cashStart, cashEnd: noSal ? null : cashStart + net + (excludeBig ? bigSum : 0), bigN, bigSum };
}
export { isCash };
