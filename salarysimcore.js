// 給与シミュレーションの計算（画面に依存しない部分）
const n = (x) => Math.round(Number(String(x ?? "").replace(/[^0-9-]/g, "")) || 0);
// items: {key, group:"pay"|"ded"}、vals: {key:額}、recover: 仮払交通費の回収額（支給から引く）
// extras: 給与から引くその他の項目 [{id,name,amount}]、exVals: {id:その月の額}、loanDeduct: 借入の返済の合計
export function simulateSalary({ items, vals, recover, extras, exVals, loanDeduct }) {
  let pay = 0, ded = 0;
  items.forEach((it) => { const v = n((vals || {})[it.key]); if (it.group === "pay") pay += v; else ded += v; });
  pay -= Math.max(0, n(recover));
  const net = pay - ded;
  const exLines = (extras || []).map((e) => ({ id: e.id, name: e.name, amount: (exVals || {})[e.id] !== undefined && (exVals || {})[e.id] !== "" ? n(exVals[e.id]) : n(e.amount) })).filter((e) => e.amount !== 0);
  const loan = Math.max(0, n(loanDeduct));
  const deduct = exLines.reduce((s, e) => s + e.amount, 0) + loan;
  return { pay, ded, net, exLines, loan, deduct, family: net - deduct };
}
// 前月以前で、いちばん新しく保存した月の数字（なければ null）
export function lastSaved(months, ym) {
  const keys = Object.keys(months || {}).filter((k) => k < ym).sort();
  return keys.length ? months[keys[keys.length - 1]] : null;
}
