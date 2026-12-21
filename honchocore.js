// 本帳簿（青色申告の帳簿）の計算。マイ帳簿の仕訳から、事業印の明細だけを拾って組み立てる（画面に依存しない部分）
// 方針：本帳簿は別に入力するものではなく、いつでもマイ帳簿から作り直せる。マイ帳簿の仕訳は書き換えない

export const EXP_ROWS = ["租税公課", "荷造運賃", "水道光熱費", "旅費交通費", "通信費", "広告宣伝費", "接待交際費", "損害保険料", "修繕費", "消耗品費", "減価償却費", "福利厚生費", "給料賃金", "外注工賃", "利子割引料", "地代家賃", "貸倒金"];
export const DEFAULT_CUSTOM = ["会議費", "新聞図書費", "ソフトウェア利用料"]; // 決算書の空欄行（最大6行）
export const MAX_CUSTOM = 6;
export const MISC = "雑費";
export const REV_ROWS = ["売上", "雑収入"];
export const NONE = "none"; // 本帳簿に入れない（事業主貸・事業主借で処理）
export const FIRST_YEAR = 2026;

// マイ帳簿の科目番号 → 決算書の行
export const DEFAULT_MAP = {
  48: "売上", 49: "雑収入",
  51: "会議費", 54: "消耗品費", 56: "修繕費", 57: "新聞図書費", 62: "旅費交通費", 64: MISC, 65: "修繕費", 66: MISC,
  68: "ソフトウェア利用料", 69: "接待交際費", 71: "通信費", 73: "消耗品費", 75: MISC, 77: "租税公課", 79: "利子割引料", 94: "租税公課",
  95: NONE, 63: NONE
};

// 2025年分の決算書（令和7年分）の期末の数字 → 2026年の期首
export const DEFAULT_BANKS = [11]; // マイ帳簿の「(普)名古屋」。旧シートでも事業の資産として持っていた
export const DEFAULT_OPEN = { 売掛金: 10262, その他の預金: 19538, 未払費用: 8256, 元入金: 21544 };

export const TREAT = { expense: "取得年に全額経費", depreciate: "税法で償却（定額法）", lump3: "3年均等（一括償却資産）", exclude: "対象外" };

export function customRows(cfg) { return (cfg && cfg.custom) || DEFAULT_CUSTOM; }
export function expenseRows(cfg) { return [...EXP_ROWS, ...customRows(cfg), MISC]; }

// 本帳簿の科目の性質。debit=借方に残高が出る（資産・事業主貸・費用）、credit=貸方に残高が出る
const ASSET_NAMES = ["売掛金", "その他の預金", "工具器具備品", "車両運搬具", "ソフトウェア", "一括償却資産", "事業主貸"];
const CREDIT_BS = ["未払費用", "事業主借", "元入金"];
export function kindOf(name, cfg) {
  if (REV_ROWS.includes(name)) return "revenue";
  if (ASSET_NAMES.includes(name)) return "asset";
  if (CREDIT_BS.includes(name)) return "equity";
  return "expense";
}
export const isBS = (name, cfg) => { const k = kindOf(name, cfg); return k === "asset" || k === "equity"; };
export const sideOfName = (name, cfg) => { const k = kindOf(name, cfg); return k === "asset" || k === "expense" ? "debit" : "credit"; };
export const BS_ORDER = ["売掛金", "その他の預金", "工具器具備品", "車両運搬具", "ソフトウェア", "一括償却資産", "事業主貸", "未払費用", "事業主借", "元入金"];

const SKIP_KINDS = ["depr", "valuation", "adjust", "closing"];

export function rowFor(cfg, a, v, i) {
  const ov = (cfg.overrides || {})[`${v.id}#${i}`];
  if (ov) return { row: ov, how: "line" };
  const rule = v.partyId ? (cfg.rules || []).find((r) => r.accNo === a.no && r.partyId === v.partyId) : null;
  if (rule) return { row: rule.row, how: "rule" };
  const m = (cfg.map || {})[a.no];
  if (m) return { row: m, how: "map" };
  if (DEFAULT_MAP[a.no]) return { row: DEFAULT_MAP[a.no], how: "default" };
  return { row: a.kind === "revenue" ? "雑収入" : MISC, how: "fallback" };
}

// 資産の税務上の扱い（初期値）
export function treatOf(a) {
  if (a.taxTreatment) return a.taxTreatment;
  return defaultTreat(a);
}
export function defaultTreat(a) {
  if ((a.acquiredDate || "") < `${FIRST_YEAR}-01-01`) return "exclude";
  return a.amount < 300000 ? "expense" : "depreciate";
}
export function assetName(a, accountsById, treat) {
  if (treat === "lump3") return "一括償却資産";
  const acc = accountsById[a.assetAccId];
  const no = acc ? acc.no : 33;
  return no === 34 ? "車両運搬具" : no === 35 ? "ソフトウェア" : "工具器具備品";
}
export const isBizAsset = (a, accountsById) => (a.biz || (accountsById[a.expenseAccId] || {}).biz || "life") === "biz";

// year年の償却額（税法）
export function deprOfYear(a, treat, year) {
  const acqY = +(a.acquiredDate || "0000").slice(0, 4), acqM = +(a.acquiredDate || "0000-01").slice(5, 7);
  const cost = Math.round(a.amount || 0);
  if (year < acqY) return 0;
  if (treat === "lump3") {
    const k = year - acqY;
    if (k > 2) return 0;
    const u = Math.floor(cost / 3);
    return k < 2 ? u : cost - u * 2;
  }
  if (treat !== "depreciate") return 0;
  const life = Math.max(1, Math.round(a.usefulLife || 5));
  const annual = Math.floor(cost / life);
  let cum = 0, amt = 0;
  for (let y = acqY; y <= year; y++) {
    let x = y === acqY ? Math.floor(annual * (13 - acqM) / 12) : annual;
    x = Math.min(x, Math.max(0, cost - 1 - cum)); // 備忘価額1円を残す
    cum += x; amt = x;
  }
  return amt;
}

function assetEntries(year, assets, accountsById, cfg) {
  const out = [];
  (assets || []).forEach((a) => {
    if (!isBizAsset(a, accountsById) || !a.acquiredDate) return;
    const treat = treatOf(a);
    if (treat === "exclude") return;
    const acqY = +a.acquiredDate.slice(0, 4);
    if (acqY > year || acqY < FIRST_YEAR) return;
    const nm = assetName(a, accountsById, treat);
    const cost = Math.round(a.amount || 0);
    if (acqY === year) {
      const dr = treat === "expense" ? ((cfg.assetExpRow) || "消耗品費") : nm;
      out.push({ date: a.acquiredDate, vid: "asset-" + a.id, seq: 0, party: "", kind: "asset", title: `${a.name} 取得（${TREAT[treat]}）`,
        lines: [{ side: "debit", name: dr, amount: cost, memo: a.name }, { side: "credit", name: "事業主借", amount: cost, memo: a.name }] });
    }
    const d = deprOfYear(a, treat, year);
    if (d > 0) out.push({ date: `${year}-12-31`, vid: "asset-depr-" + a.id, seq: 1, party: "", kind: "asset", title: `${a.name} 償却（${TREAT[treat]}）`,
      lines: [{ side: "debit", name: "減価償却費", amount: d, memo: a.name }, { side: "credit", name: nm, amount: d, memo: a.name }] });
  });
  return out;
}

// year年の本帳簿の仕訳を作る（期首は含まない）
export function buildEntries(year, vouchers, accountsById, partiesById, assets, cfg) {
  const entries = [];
  entries.excluded = []; // 「本帳簿に入れない」にした明細（戻せるように控える）
  const ys = String(year);
  (vouchers || []).forEach((v) => {
    if (!v.date || v.date.slice(0, 4) !== ys || v.deleted || SKIP_KINDS.includes(v.kind)) return;
    const lines = [];
    (v.lines || []).forEach((l, i) => {
      const a = accountsById[l.accId];
      if (!a || !(l.amount > 0)) return;
      if (a.kind === "revenue" || a.kind === "expense") {
        if (l.biz !== "biz") return;
        const r = rowFor(cfg, a, v, i);
        if (r.row === NONE) {
          if (r.how === "line") entries.excluded.push({ src: `${v.id}#${i}`, date: v.date, name: a.name, amount: l.amount, side: l.side, memo: l.memo || "", party: v.partyId && partiesById[v.partyId] ? partiesById[v.partyId].name : "" });
          return;
        }
        lines.push({ side: l.side, name: r.row, amount: l.amount, memo: l.memo || "", src: `${v.id}#${i}`, accNo: a.no, how: r.how });
      } else if (a.no === 20) {
        lines.push({ side: l.side, name: "売掛金", amount: l.amount, memo: l.memo || "" });
      } else if ((cfg.bizBankNos || DEFAULT_BANKS).includes(a.no)) {
        // 事業の預金（名古屋）。入出金はすべて本帳簿に入れる（相手が生活側なら事業主貸・事業主借で受ける）
        lines.push({ side: l.side, name: "その他の預金", amount: l.amount, memo: l.memo || "" });
      } else if (a.no === 41 && l.biz === "biz") {
        lines.push({ side: l.side, name: "未払費用", amount: l.amount, memo: l.memo || "" });
      }
    });
    if (!lines.length) return;
    const dr = lines.filter((l) => l.side === "debit").reduce((s, l) => s + l.amount, 0);
    const cr = lines.filter((l) => l.side === "credit").reduce((s, l) => s + l.amount, 0);
    if (dr > cr) lines.push({ side: "credit", name: "事業主借", amount: dr - cr, memo: "", auto: true });
    else if (cr > dr) lines.push({ side: "debit", name: "事業主貸", amount: cr - dr, memo: "", auto: true });
    const party = v.partyId && partiesById[v.partyId] ? partiesById[v.partyId].name : "";
    entries.push({ date: v.date, vid: v.id, seq: v.seq || 0, party, partyId: v.partyId || "", kind: "voucher", lines });
  });
  entries.push(...assetEntries(year, assets, accountsById, cfg));
  entries.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.seq - y.seq));
  return entries;
}

// 期首の残高（科目名 → 通常の側の残高）
export function openingFor(year, ctx, memo = {}) {
  const cfg = ctx.cfg;
  const set = (cfg.openings || {})[year];
  if (set) {
    const o = { ...set };
    // 以前の版で「事業主貸」に入れていた名古屋の預け金は、決算書どおり「その他の預金」に直す
    if (year === FIRST_YEAR && o.事業主貸 && !o.その他の預金) { o.その他の預金 = o.事業主貸; delete o.事業主貸; }
    return o;
  }
  if (year <= FIRST_YEAR) return { ...DEFAULT_OPEN };
  if (memo[year]) return memo[year];
  const prev = computeYear(year - 1, ctx, memo);
  const o = {};
  let jin = 0, kari = 0, kashi = 0;
  prev.rows.forEach((r) => {
    if (!isBS(r.name, cfg)) return;
    if (r.name === "元入金") jin = r.bal;
    else if (r.name === "事業主借") kari = r.bal;
    else if (r.name === "事業主貸") kashi = r.bal;
    else if (r.bal) o[r.name] = r.bal;
  });
  o.元入金 = jin + prev.net + kari - kashi;
  memo[year] = o;
  return o;
}

// 試算表・元帳の計算
export function computeYear(year, ctx, memo = {}) {
  const { cfg, vouchers, accountsById, partiesById, assets } = ctx;
  const entries = buildEntries(year, vouchers, accountsById, partiesById, assets, cfg);
  const open = openingFor(year, ctx, memo);
  // 既定では、期首の預金は事業の資産として持ち続ける。事業から外す場合だけ、設定 xferDeposit で1月1日に事業主貸へ振り替える
  if ((open.その他の預金 || 0) > 0 && cfg.xferDeposit) {
    const x = open.その他の預金;
    entries.unshift({ date: `${year}-01-01`, vid: `open-xfer-${year}`, seq: -1, party: "", kind: "transfer", title: "期首の預金を事業から外す（事業主貸へ振替）",
      lines: [{ side: "debit", name: "事業主貸", amount: x, memo: "その他の預金" }, { side: "credit", name: "その他の預金", amount: x, memo: "その他の預金" }] });
  }
  const map = {};
  const get = (name) => map[name] || (map[name] = { name, kind: kindOf(name, cfg), side: sideOfName(name, cfg), open: 0, dr: 0, cr: 0, bal: 0 });
  Object.entries(open).forEach(([n, v]) => { get(n).open = v; });
  entries.forEach((e) => e.lines.forEach((l) => { const r = get(l.name); if (l.side === "debit") r.dr += l.amount; else r.cr += l.amount; }));
  const rows = Object.values(map);
  rows.forEach((r) => { r.bal = r.open + (r.side === "debit" ? r.dr - r.cr : r.cr - r.dr); });
  const sum = (k) => rows.filter((r) => r.kind === k).reduce((s, r) => s + r.bal, 0);
  const rev = sum("revenue"), exp = sum("expense");
  const net = rev - exp;
  const assetSum = sum("asset");
  const liabEq = rows.filter((r) => r.kind === "equity" && r.name !== "事業主貸").reduce((s, r) => s + r.bal, 0);
  // 事業主貸は資産側に入れているので、貸借の確認は 資産 ＝ 未払費用＋事業主借＋元入金＋所得
  const gap = assetSum - liabEq - net;
  const totalDr = rows.reduce((s, r) => s + r.dr, 0), totalCr = rows.reduce((s, r) => s + r.cr, 0);
  return { year, entries, excluded: entries.excluded, open, rows, rev, exp, net, assetSum, liabEq, gap, totalDr, totalCr };
}

// 元帳：科目ごとの動き（期首からの残高つき）
export function ledgerOf(name, res, cfg) {
  const side = sideOfName(name, cfg);
  let bal = (res.open || {})[name] || 0;
  const open = bal;
  const items = [];
  res.entries.forEach((e) => e.lines.forEach((l) => {
    if (l.name !== name) return;
    bal += (l.side === side ? 1 : -1) * l.amount;
    const other = e.lines.filter((x) => x.side !== l.side).map((x) => x.name);
    items.push({ src: l.src, accNo: l.accNo, partyId: e.partyId, row: l.name, date: e.date, side: l.side, amount: l.amount, other: [...new Set(other)].join("・"), memo: l.memo || e.title || "", party: e.party, bal });
  }));
  return { open, items, side };
}

// 損益計算書（決算書1ページ目の形）
export function plOf(res, cfg) {
  const get = (n) => (res.rows.find((r) => r.name === n) || { bal: 0 }).bal;
  const sales = get("売上"), misc = get("雑収入");
  const income = sales + misc; // ① 売上（収入）金額（雑収入を含む）
  const exp = (n) => get(n);
  const fixed = EXP_ROWS.map((n) => ({ name: n, amt: exp(n) }));
  const custom = customRows(cfg).map((n) => ({ name: n, amt: exp(n) }));
  const zappi = exp(MISC);
  const expTotal = [...fixed, ...custom].reduce((t, r) => t + r.amt, 0) + zappi;
  const net = income - expTotal; // ㉝ 差引金額（青色申告特別控除前の所得）
  const deduction = Math.min(650000, Math.max(0, net));
  // 月別の売上（収入）
  const monthly = Array(12).fill(0);
  res.entries.forEach((e) => e.lines.forEach((l) => {
    if (!REV_ROWS.includes(l.name)) return;
    monthly[+e.date.slice(5, 7) - 1] += l.side === "credit" ? l.amount : -l.amount;
  }));
  return { sales, misc, income, fixed, custom, zappi, expTotal, net, deduction, taxable: net - deduction, monthly };
}

// ---- 決算書の入力用（4ページ分の数字） ----
export const RATES = { 2: 0.5, 3: 0.334, 4: 0.25, 5: 0.2, 6: 0.167, 7: 0.143, 8: 0.125, 9: 0.112, 10: 0.1 }; // 定額法の償却率
const CIRC = { 租税公課: 8, 荷造運賃: 9, 水道光熱費: 10, 旅費交通費: 11, 通信費: 12, 広告宣伝費: 13, 接待交際費: 14, 損害保険料: 15, 修繕費: 16, 消耗品費: 17, 減価償却費: 18, 福利厚生費: 19, 給料賃金: 20, 外注工賃: 21, 利子割引料: 22, 地代家賃: 23, 貸倒金: 24 };

// 3ページ目：売上（収入）金額の明細（売上先ごと。上位4件＋それ以外）
export function salesDetail(res) {
  const m = {}; let other = 0;
  res.entries.forEach((e) => e.lines.forEach((l) => {
    if (!REV_ROWS.includes(l.name)) return;
    const v = l.side === "credit" ? l.amount : -l.amount;
    if (l.name === "売上" && e.party) m[e.party] = (m[e.party] || 0) + v; else other += v;
  }));
  const list = Object.entries(m).sort((a, b) => b[1] - a[1]);
  const top = list.slice(0, 4);
  const rest = list.slice(4).reduce((t, x) => t + x[1], 0);
  return { top, other: other + rest, total: list.reduce((t, x) => t + x[1], 0) + other };
}

// 3ページ目：減価償却費の計算（税法で償却する資産）
export function deprTable(year, assets, accountsById) {
  const rows = [];
  (assets || []).forEach((a) => {
    if (!isBizAsset(a, accountsById) || !a.acquiredDate) return;
    const treat = treatOf(a);
    if (treat !== "depreciate") return;
    const y0 = +a.acquiredDate.slice(0, 4), m0 = +a.acquiredDate.slice(5, 7);
    if (y0 > year || y0 < FIRST_YEAR) return;
    const life = Math.max(1, Math.round(a.usefulLife || 5));
    let cum = 0;
    for (let y = y0; y <= year; y++) cum += deprOfYear(a, treat, y);
    const dep = deprOfYear(a, treat, year);
    rows.push({ name: a.name, ym: `${y0}年${m0}月`, cost: Math.round(a.amount), base: Math.round(a.amount), method: "定額法", life, rate: RATES[life] || Math.round(1000 / life) / 1000,
      months: y0 === year ? 13 - m0 : 12, dep, ratio: 100, expense: dep, remain: Math.round(a.amount) - cum });
  });
  return rows;
}

// 4ページ目：貸借対照表（期首・期末）
export function bsOf(res, cfg) {
  const get = (n) => res.rows.find((r) => r.name === n) || { open: 0, bal: 0 };
  const A = ["現金", "その他の預金", "売掛金", "工具器具備品", "車両運搬具", "ソフトウェア", "一括償却資産"].map((n) => ({ name: n, open: n === "現金" ? 0 : get(n).open, end: n === "現金" ? 0 : (n === "その他の預金" ? get(n).bal : get(n).bal) }));
  const kashi = get("事業主貸").bal, kari = get("事業主借").bal;
  const L = [{ name: "未払費用", open: get("未払費用").open, end: get("未払費用").bal }];
  const jin = { name: "元入金", open: get("元入金").open, end: get("元入金").open };
  const aOpen = A.reduce((t, r) => t + r.open, 0), aEnd = A.reduce((t, r) => t + r.end, 0) + kashi;
  const lOpen = L.reduce((t, r) => t + r.open, 0) + jin.open, lEnd = L.reduce((t, r) => t + r.end, 0) + kari + jin.end + res.net;
  return { A, kashi, L, kari, jin, net: res.net, aOpen, aEnd, lOpen, lEnd };
}
export const circOf = (name) => CIRC[name];
