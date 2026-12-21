// 給与シミュレーションの計算（画面に依存しない部分）
const n = (x) => Math.round(Number(String(x ?? "").replace(/[^0-9-]/g, "")) || 0);
// items: {key, group:"pay"|"ded"}、vals: {key:額}、recover: 仮払交通費の回収額（支給から引く）
// extras: 給与から引くその他の項目 [{id,name,amount}]、exVals: {id:その月の額}、loanDeduct: 借入の返済の合計
export function simulateSalary({ items, vals, recover, extras, exVals, loanDeduct, taxes, irr }) {
  let pay = 0, ded = 0, commute = 0;
  items.forEach((it) => { const v = n((vals || {})[it.key]); if (it.group === "pay") { pay += v; if (it.commute) commute += v; } else ded += v; });
  const net = pay - ded; // 振込額
  const rec = Math.min(Math.max(0, n(recover)), Math.max(0, commute)); // 仮払交通費の回収（25）
  const zatsu = Math.max(0, commute) - rec; // 通勤手当の差額（49 雑収入）
  const base = net - Math.max(0, commute); // 家族に渡す元の額（通勤手当の全体を除く）
  const exLines = (extras || []).map((e) => ({ id: e.id, name: e.name, amount: (exVals || {})[e.id] !== undefined && (exVals || {})[e.id] !== "" ? n(exVals[e.id]) : n(e.amount) })).filter((e) => e.amount);
  const loan = Math.max(0, n(loanDeduct));
  const tax = (taxes || []).reduce((s, t) => s + n(t.amount), 0);
  const irrSum = (irr || []).reduce((s, t) => s + n(t.amount), 0);
  const deduct = exLines.reduce((s, e) => s + e.amount, 0) + loan + tax + irrSum;
  return { pay, ded, net, commute: Math.max(0, commute), rec, zatsu, base, exLines, loan, tax, irr: irrSum, deduct, family: base - deduct };
}
// 前月以前で、いちばん新しく保存した月の数字（なければ null）
export function lastSaved(months, ym) {
  const keys = Object.keys(months || {}).filter((k) => k < ym).sort();
  return keys.length ? months[keys[keys.length - 1]] : null;
}
