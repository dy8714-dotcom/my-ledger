// 仕訳チェック（画面に依存しない部分）。「怪しいもの」を拾うだけで、正しいかどうかは決めない
import { AUTO_KINDS } from "./bulkcore.js?v=0.2I31";
const sum = (v, side) => v.lines.filter((l) => l.side === side).reduce((s, l) => s + (l.amount || 0), 0);
const monthOfDate = (d) => d.slice(2, 4) + "." + parseInt(d.slice(5, 7), 10);
const prevKey = (m) => { const [y, mm] = m.split(".").map(Number); const i = y * 12 + mm - 2; return `${Math.floor(i / 12)}.${(i % 12) + 1}`; };
export const PERSONAL_FOOD_NOS = [50, 52, 53]; // 食品・娯楽飲食・外食費
export const SEV = { high: "高", mid: "中", low: "低" };

export function checkMonth(all, month, accountsById) {
  const live = all.filter((v) => !v.deleted);
  const mine = live.filter((v) => v.month === month && !AUTO_KINDS.includes(v.kind));
  const out = [];
  const add = (sev, code, v, text, why) => out.push({ sev, code, vid: v ? v.id : "", seq: v ? v.seq : "", key: (v ? v.id : "acc") + ":" + code, text, why });
  const label = (v) => `${v.date.slice(5).replace("-", "/")}　${((v.lines[0] || {}).memo || "").slice(0, 16)}　${sum(v, "debit").toLocaleString("ja-JP")}円`;
  const seen = new Map();
  mine.forEach((v) => {
    const dr = sum(v, "debit"), cr = sum(v, "credit");
    if (dr !== cr) add("high", "unbalanced", v, label(v), `借方 ${dr.toLocaleString("ja-JP")}円 と貸方 ${cr.toLocaleString("ja-JP")}円 が合っていません`);
    if (dr === 0 && cr === 0) add("high", "zero", v, label(v), "金額が0円です");
    if (monthOfDate(v.date) !== v.month) add("high", "datemonth", v, label(v), `日付は${monthOfDate(v.date)}月度なのに、${v.month}月度に入っています`);
    const k = [v.date, dr, v.partyId || "", (v.lines.find((l) => l.side === "debit") || {}).accId].join("|");
    if (dr && seen.has(k)) { const o = seen.get(k); add("high", "dup", v, label(v), `同じ日・同じ金額・同じ科目の仕訳が他にもあります（伝番 #${o.seq}）`); }
    else seen.set(k, v);
    v.lines.forEach((l) => {
      const a = accountsById[l.accId] || {};
      if (l.side === "debit" && a.kind === "expense" && l.amount >= 100000 && !["depr", "salary"].includes(v.kind))
        add("mid", "big:" + l.accId, v, label(v), "10万円以上の経費です。固定資産（償却）に回すか、一括償却・特例の対象か確認してください");
      if (l.biz === "biz" && PERSONAL_FOOD_NOS.includes(a.no)) add("mid", "food:" + l.accId, v, label(v), `${a.name}に「事業」の印が付いています`);
    });
    if (!v.lines.some((l) => l.memo) && !v.partyId) add("low", "nomemo", v, label(v), "摘要も取引先も空です");
  });
  // 科目ごとの前月比（費用のみ。1万円以上の差で、5倍以上）
  const byMonth = (m) => { const b = {}; live.filter((v) => v.month === m && !AUTO_KINDS.includes(v.kind)).forEach((v) => v.lines.forEach((l) => { const a = accountsById[l.accId] || {}; if (a.kind === "expense") b[l.accId] = (b[l.accId] || 0) + (l.side === "debit" ? l.amount : -l.amount); })); return b; };
  const cur = byMonth(month), prev = byMonth(prevKey(month));
  Object.keys(cur).forEach((id) => {
    const c = cur[id], p = prev[id] || 0, a = accountsById[id] || {};
    if (p > 0 && c >= p * 5 && c - p >= 10000) out.push({ sev: "low", code: "jump", vid: "", seq: "", key: "acc:jump:" + id, text: `${a.no || ""}${a.name || id}：今月 ${c.toLocaleString("ja-JP")}円（前月の${Math.round((c / p) * 10) / 10}倍）`, why: "前月より極端に大きい科目です" });
  });
  const order = { high: 0, mid: 1, low: 2 };
  return out.sort((a, b) => order[a.sev] - order[b.sev] || String(a.seq).localeCompare(String(b.seq), "ja", { numeric: true }));
}
