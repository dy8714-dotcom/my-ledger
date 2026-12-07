// 予算の計算（画面に依存しない部分）。月のキーは "26.12"
// 設定 cfg = { items:[{accId, amount, mode, perDay, daily, overrides:{"26.12":25000}, inTotal}],
//              total:{amount, mode, overrides:{}}, excluded:{[voucherId]:true}, topN }
// mode = "life"（生活の分だけ）／"biz"（事業の分だけ）／"all"（全額）

export const MODES = [["life", "生活"], ["biz", "事業"], ["all", "全額"]];

export function daysIn(month) {
  const [y, m] = String(month).split(".").map((x) => parseInt(x, 10));
  return new Date(2000 + y, m, 0).getDate();
}
const monthNow = (today) => `${today.slice(2, 4)}.${parseInt(today.slice(5, 7), 10)}`;
const idx = (m) => { const [y, mm] = String(m).split(".").map((x) => parseInt(x, 10)); return y * 12 + mm - 1; };

// その月の、今日までの経過日数（過去の月＝その月の日数、先の月＝0）
export function elapsedDays(month, today) {
  const n = idx(monthNow(today)), t = idx(month);
  if (t < n) return daysIn(month);
  if (t > n) return 0;
  return parseInt(today.slice(8, 10), 10);
}

export const emptyCfg = () => ({ items: [], total: { amount: 0, mode: "life", overrides: {} }, excluded: {}, topN: 10 });
export function normCfg(c) {
  const b = emptyCfg();
  if (!c) return b;
  return {
    items: (c.items || []).map((it) => ({ accId: it.accId, amount: Number(it.amount) || 0, mode: it.mode || "life", perDay: !!it.perDay, daily: Number(it.daily) || 0, overrides: { ...(it.overrides || {}) }, inTotal: it.inTotal !== false })),
    total: { amount: Number((c.total || {}).amount) || 0, mode: (c.total || {}).mode || "life", overrides: { ...((c.total || {}).overrides || {}) } },
    excluded: { ...(c.excluded || {}) },
    topN: c.topN || 10
  };
}

// その月の予算額（月ごとの変更があればそれ、1日あたりで決める科目は 1日×日数）
export function budgetOf(it, month) {
  const o = (it.overrides || {})[month];
  if (o !== undefined && o !== null && o !== "") return Number(o) || 0;
  if (it.perDay) return (Number(it.daily) || 0) * daysIn(month);
  return Number(it.amount) || 0;
}
export function totalBudget(cfg, month) {
  const o = (cfg.total.overrides || {})[month];
  return o !== undefined && o !== null && o !== "" ? Number(o) || 0 : Number(cfg.total.amount) || 0;
}

const lineCounts = (l, mode) => (mode === "all" ? true : mode === "biz" ? l.biz === "biz" : l.biz !== "biz");

// 科目ごとの使った額（費用の借方−貸方）。mode は科目ごとに指定する関数 modeOf(accId)
export function spentByAcc(vouchers, accountsById, cfg, modeOf) {
  const out = {};
  (vouchers || []).forEach((vo) => {
    if (vo.deleted || (cfg.excluded || {})[vo.id]) return;
    (vo.lines || []).forEach((l) => {
      const a = accountsById[l.accId];
      if (!a || a.kind !== "expense") return;
      if (!lineCounts(l, modeOf(l.accId))) return;
      out[l.accId] = (out[l.accId] || 0) + (l.side === "debit" ? l.amount : -l.amount);
    });
  });
  return out;
}

// 生活費全体の使った額：費用の科目のうち、「全体に含めない」にした科目を除いたもの
export function totalSpent(vouchers, accountsById, cfg) {
  const skip = new Set(cfg.items.filter((it) => it.inTotal === false).map((it) => it.accId));
  const m = cfg.total.mode || "life";
  const by = spentByAcc(vouchers, accountsById, cfg, () => m);
  return Object.keys(by).reduce((t, k) => (skip.has(k) ? t : t + by[k]), 0);
}

// 1行ぶんの状況。budget=0 のときは予算なし（使った額だけ）
export function rowStatus(budget, spent, month, today) {
  const days = daysIn(month), el = elapsedDays(month, today);
  const rest = budget - spent;
  const left = days - el; // 今日より後の日数
  const past = el >= days;
  const target = Math.round((budget * el) / days);
  const proj = el > 0 ? Math.round((spent / el) * days) : null;
  const perDayLeft = !past && left > 0 ? Math.floor(rest / left) : null;
  const avg = el > 0 ? Math.round(spent / el) : null; // ここまでの1日平均
  let st = "ok", label = "余裕あり";
  if (!(budget > 0)) { st = "none"; label = ""; }
  else if (spent > budget) { st = "ng"; label = "超過"; }
  else if (past) { st = "ok"; label = "予算内"; }
  else if (proj !== null && proj > budget * 1.1) { st = "ng"; label = "超過しそう"; }
  else if (proj !== null && proj > budget) { st = "wn"; label = "ほぼ予算どおり"; }
  const pct = budget > 0 ? Math.round((spent / budget) * 100) : null;
  return { budget, spent, rest, target, proj, perDayLeft, avg, pct, st, label, days, el, past, paceAt: days ? el / days : 0 };
}

// 画面に出す全体：{ total, items:[…], top:[…] }。top は予算のない科目の、使った額の多い順
export function buildBudget(cfg, vouchers, accountsById, month, today) {
  const modeOf = (id) => { const it = cfg.items.find((x) => x.accId === id); return it ? it.mode : "life"; };
  const by = spentByAcc(vouchers, accountsById, cfg, modeOf);
  const items = cfg.items.map((it) => ({ it, acc: accountsById[it.accId], ...rowStatus(budgetOf(it, month), by[it.accId] || 0, month, today) })).filter((r) => r.acc);
  const tb = totalBudget(cfg, month);
  const total = rowStatus(tb, totalSpent(vouchers, accountsById, cfg), month, today);
  const used = new Set(cfg.items.map((x) => x.accId));
  const topBy = spentByAcc(vouchers, accountsById, cfg, () => cfg.total.mode || "life");
  const top = Object.keys(topBy).filter((k) => !used.has(k) && topBy[k] > 0).map((k) => ({ acc: accountsById[k], spent: topBy[k] })).sort((x, y) => y.spent - x.spent).slice(0, cfg.topN || 10);
  return { total: { ...total, hasBudget: tb > 0 }, items, top };
}

// 臨時の支出を外すための一覧：その月の、費用の行をもつ仕訳（金額の大きい順）
export function expenseVouchers(vouchers, accountsById, cfg) {
  const m = cfg.total.mode || "life";
  return (vouchers || []).filter((v) => !v.deleted).map((v) => {
    const amt = (v.lines || []).reduce((t, l) => { const a = accountsById[l.accId]; return a && a.kind === "expense" && lineCounts(l, m) ? t + (l.side === "debit" ? l.amount : -l.amount) : t; }, 0);
    return { v, amt, excluded: !!(cfg.excluded || {})[v.id] };
  }).filter((x) => x.amt !== 0).sort((a, b) => Math.abs(b.amt) - Math.abs(a.amt));
}

// 過去の使用額：直前の3か月と、直前12か月の平均（記帳のあった月だけで割る）
export function pastUsage(cfg, all, accountsById, month, shift) {
  const keys = Array.from({ length: 12 }, (_, i) => shift(month, -(i + 1)));
  const modeOf = (id) => { const it = cfg.items.find((x) => x.accId === id); return it ? it.mode : "life"; };
  const per = keys.map((k) => { const vs = (all || []).filter((v) => v.month === k && !v.deleted); return { k, has: vs.length > 0, by: spentByAcc(vs, accountsById, cfg, modeOf), tot: totalSpent(vs, accountsById, cfg) }; });
  const n = Math.max(1, per.filter((p) => p.has).length);
  const pack = (get) => ({ m: per.slice(0, 3).map((p) => get(p)), avg: Math.round(per.reduce((t, p) => t + get(p), 0) / n) });
  return { keys: keys.slice(0, 3), range: [keys[11], keys[0]], n, total: pack((p) => p.tot), of: (accId) => pack((p) => p.by[accId] || 0) };
}
