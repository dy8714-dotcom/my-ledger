// 補助科目（手順J56）：標準の一覧、利用者の追加、行の補助科目の名前、ポイントの内訳の自動計算
// 仕訳の行には line.sub = { id, name } を付ける。一覧の変更は meta/subaccounts に科目の番号ごとに保存する
import { state } from "./state.js?v=0.2I71";

const FOOD = [["食材", 8], ["惣菜・弁当・パン", 8], ["お菓子・デザート", 8], ["飲み物", 8], ["お酒", 10], ["その他", 0]];
const plain = (...n) => n.map((x) => [x, 0]);
const SEC = ["株", "投資信託", "現金", "NISA", "iDeCo", "その他"].map((x) => [x, 0]);
export const DEFAULTS = {
  18: plain("住信SBIネット銀行", "auじぶん銀行", "三十三銀行", "あいち銀行", "楽天銀行", "ゆうちょ銀行", "その他"),
  20: plain("Uber", "Rocket Now", "その他"),
  26: plain("ビットコイン", "イーサリアム", "リップル"),
  27: SEC, 28: SEC, 29: SEC, 30: SEC,
  40: plain("その他"),
  23: plain("その他"),
  38: plain("保険金・保証金", "立替分", "その他"),
  39: plain("Uber", "Rocket Now", "その他"),
  41: plain("Paydy", "メルカリ", "その他"),
  42: plain("敷金・保証金", "その他"),
  44: plain("その他"), 45: plain("その他"), 46: plain("その他"), 47: plain("その他"),
  22: plain("駐車場", "交通・旅行", "人の分の立替", "修理・預け金", "その他"),
  24: plain("Vポイント", "ビックカメラポイント", "スタバギフト券（ポイント管理）", "その他"),
  25: plain("通勤", "その他"),
  49: plain("利息", "還元・ポイント", "通勤手当", "その他"),
  50: FOOD, 51: FOOD, 52: FOOD,
  53: [["食事", 10], ["カフェ・喫茶", 10], ["お酒", 10], ["テイクアウト", 8], ["イートイン", 10], ["その他", 0]],
  54: plain("文具", "収納・日用品", "衛生用品", "配達用品", "その他"),
  56: plain("駐輪・駐車", "ガソリン", "修理・部品", "高速代", "その他"),
  57: plain("本", "雑誌・四季報", "電子教材", "趣味", "その他"),
  59: plain("飲み会", "レジャー・入浴", "観光施設", "その他"),
  60: plain("入浴・温泉", "観光・施設", "その他"),
  62: plain("電車・地下鉄", "バス", "その他"),
  65: plain("自転車", "その他"),
  66: plain("投資の会費", "ファン会費", "講座", "クラウド", "その他"),
  68: plain("AI", "投資ツール", "その他"),
  70: plain("家族", "友人・職場", "その他"),
  71: plain("携帯電話", "クラウド・サブスク", "その他"),
  94: plain("所得税", "住民税", "固定資産税", "その他"),
  95: plain("健康保険", "介護保険", "厚生年金", "雇用保険", "その他")
};
export const FOOD_NOS = [50, 51, 52, 53];

// 飲食料品の軽減税率：2027/4/1〜2029/3/31 は 1%（それ以外は 8%）。飲食の科目（50〜53）の 8%と1% を日付に合わせる
export const reducedRate = (date) => (date >= "2027-04-01" && date <= "2029-03-31" ? 1 : 8);
export function taxFor(tax, date, no) {
  return FOOD_NOS.includes(no) && date && (tax === 8 || tax === 1) ? reducedRate(date) : tax;
}

// 科目の番号の補助科目（使わないものも含む）
export function listFor(no) {
  const saved = (state.subLists || {})[no];
  if (saved) return saved;
  return (DEFAULTS[no] || []).map(([name, tax], i) => ({ id: "d" + i, name, tax }));
}
export const activeFor = (no) => listFor(no).filter((s) => !s.hidden);

const idxOf = (m) => { const [y, mm] = String(m).split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
// 給与などで自動で作る 94・95 の行は、摘要の言葉から補助科目を決める（2027年1月分から）
const GUESS = {
  94: [["固定資産税", /固定資産/], ["住民税", /住民税|地方税/], ["所得税", /所得税|国税/]],
  95: [["介護保険", /介護/], ["厚生年金", /厚生年金/], ["雇用保険", /雇用保険/], ["健康保険", /健康保険|特定保険/]]
};

// 行の補助科目の名前。なければ ""
export function subName(line, acc, month) {
  if (!line || !acc) return "";
  if (line.sub) { const s = listFor(acc.no).find((x) => x.id === line.sub.id); return s ? s.name : line.sub.name || ""; }
  if (GUESS[acc.no] && month && idxOf(month) >= idxOf("27.1")) { const g = GUESS[acc.no].find(([, re]) => re.test(line.memo || "")); if (g) return g[0]; }
  return "";
}

// ポイント（24）：保存した月末の内訳＋その後の記帳（補助科目つき）。戻り値 { rows, unspec, basis, seenNow(month) }
const keyOfName = (name) => { const s = listFor(24).find((x) => x.name === name || (x.old || []).includes(name)); return s ? "S:" + s.id : "L:" + name; };
export function pointDeltas(list, a24, fromIdx, toIdx) {
  const out = {}, unspec = [];
  list.forEach((v) => {
    if (v.deleted) return;
    const mi = idxOf(v.month);
    if (mi <= fromIdx || mi > toIdx) return;
    (v.lines || []).forEach((l) => {
      if (l.accId !== a24) return;
      if (!l.sub) return void unspec.push({ v, l });
      const k = "S:" + l.sub.id;
      out[k] = (out[k] || 0) + (l.side === "debit" ? 1 : -1) * (l.amount || 0);
    });
  });
  return { out, unspec };
}
export function prefillPoints(list, month, snaps = state.snapshots || []) {
  const a24 = ((state.accounts || []).find((a) => a.no === 24) || {}).id;
  const ms = [...new Set(snaps.filter((o) => o.key === "s24" && o.amount).map((o) => o.month))].filter((m) => idxOf(m) <= idxOf(month)).sort((a, b) => idxOf(b) - idxOf(a));
  const basis = ms[0] || null;
  if (!basis || !a24) return { rows: [], unspec: [], basis: null };
  const base = snaps.filter((o) => o.key === "s24" && o.month === basis);
  const map = new Map();
  base.forEach((o) => { const k = keyOfName(o.label), c = map.get(k) || { label: o.label, amount: 0, qty: 0 }; c.amount += o.amount || 0; map.set(k, c); });
  const { out, unspec } = pointDeltas(list, a24, idxOf(basis), idxOf(month));
  const seen = (base.find((o) => o.seen) || {}).seen;
  if (seen) {
    const now = pointDeltas(list, a24, idxOf(basis) - 1, idxOf(basis)).out;
    new Set([...Object.keys(now), ...Object.keys(seen)]).forEach((k) => { const d = (now[k] || 0) - (seen[k] || 0); if (d) out[k] = (out[k] || 0) + d; });
  }
  Object.keys(out).forEach((k) => {
    const s = listFor(24).find((x) => "S:" + x.id === k);
    const c = map.get(k) || { label: s ? s.name : "（不明な種類）", amount: 0, qty: 0 };
    c.amount += out[k]; map.set(k, c);
  });
  return { rows: [...map.values()].filter((r) => r.amount !== 0), unspec, basis };
}
