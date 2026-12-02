// 年次決算の計算（純粋な関数だけ。画面や Firestore には触らない）
// yearly/{YYYY} = { year, builtAt, n, sum, bal:{accId:Dr-Cr}, months:{"26.1":{accId:{dr,cr}}}, biz:{accId:{biz:{dr,cr},life:{dr,cr}}} }

export const yearOf = (v) => parseInt(String(v.date || "").slice(0, 4), 10);
const isBSKind = (k) => k === "asset" || k === "liability" || k === "equity";

// 「集計の対象」は、削除されていない仕訳
const live = (list) => list.filter((v) => !v.deleted);

// その年の年次集計を作る。list には、その年と、それ以前の仕訳（持っている分すべて）を渡す
export function buildYearly(year, list) {
  const bal = {}, months = {}, biz = {};
  let n = 0, sum = 0;
  live(list).forEach((v) => {
    const y = yearOf(v);
    if (!(y <= year)) return;
    (v.lines || []).forEach((l) => {
      const a = l.accId, amt = +l.amount || 0;
      bal[a] = (bal[a] || 0) + (l.side === "debit" ? amt : -amt);
      if (y !== year) return;
      const m = (months[v.month] = months[v.month] || {});
      const r = (m[a] = m[a] || { dr: 0, cr: 0 });
      const b = (biz[a] = biz[a] || { biz: { dr: 0, cr: 0 }, life: { dr: 0, cr: 0 } });
      const t = l.biz === "biz" ? b.biz : b.life;
      if (l.side === "debit") { r.dr += amt; t.dr += amt; } else { r.cr += amt; t.cr += amt; }
    });
    if (y === year) { n++; sum += (v.lines || []).filter((l) => l.side === "debit").reduce((s, l) => s + (+l.amount || 0), 0); }
  });
  Object.keys(bal).forEach((k) => { if (bal[k] === 0) delete bal[k]; });
  return { year, n, sum, bal, months, biz };
}

// 控えが、いまの仕訳と合っているか（件数と借方合計で見る）
export function checkYearly(snap, year, list) {
  if (!snap) return { state: "none" };
  const cur = buildYearly(year, list);
  const same = cur.n === snap.n && cur.sum === snap.sum && JSON.stringify(sortObj(cur.bal)) === JSON.stringify(sortObj(snap.bal || {}));
  return { state: same ? "fresh" : "stale", cur };
}
const sortObj = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

// 絞り込み用：控え（year 年末）から「繰越の仕訳」を1本作る。
// 貸借対照表の科目はそのまま持ち越し、それ以前の損益（収益・費用）の累計は「元入金（期首純資産）」に足す。
export function carryVoucher(snap, accountsById, equityId) {
  const lines = [];
  let pl = 0;
  Object.entries(snap.bal || {}).forEach(([id, b]) => {
    const a = accountsById[id]; if (!a || !b) return;
    if (isBSKind(a.kind)) lines.push({ side: b > 0 ? "debit" : "credit", accId: id, amount: Math.abs(b), memo: `${snap.year}年末の繰越`, tags: [], biz: "life", tax: 0 });
    else pl += b; // 収益は貸方残（マイナス）、費用は借方残（プラス）
  });
  if (pl !== 0) {
    const ex = lines.find((l) => l.accId === equityId);
    const eq = (ex ? (ex.side === "credit" ? ex.amount : -ex.amount) : 0) - pl; // 貸方を＋で持つ
    if (ex) lines.splice(lines.indexOf(ex), 1);
    if (eq !== 0) lines.push({ side: eq > 0 ? "credit" : "debit", accId: equityId, amount: Math.abs(eq), memo: `${snap.year}年末までの損益を含む`, tags: [], biz: "life", tax: 0 });
  }
  return { id: `carry-${snap.year}`, kind: "carry", date: `${snap.year}-12-31`, month: `${String(snap.year).slice(2)}.12`, seq: 0, partyId: "", lines, deleted: false, memo: `${snap.year}年末の繰越（読み込みの絞り込み用・保存はしません）` };
}

// 読み込む範囲：今年と前年の1月1日から。控えが使える最も新しい年（前々年以前）を返す
export function windowPlan(thisYear, yearlyMap, okYears) {
  const from = thisYear - 1; // 前年の1月から読む
  const base = from - 1;     // その前の年末までは控えで持つ
  const snap = yearlyMap[base];
  if (!snap || !okYears[base]) return { narrow: false, from: null, base };
  return { narrow: true, from, base };
}

// 本帳簿の年の確定：翌年へ持ち越す数字（決算書の貸借）と所得を記録する形にまとめる
export function confirmRecord(year, res, nextOpen) {
  return {
    year, net: res.net, rev: res.rev, exp: res.exp,
    carry: { ...nextOpen },
    totalDr: res.totalDr, totalCr: res.totalCr, gap: res.gap
  };
}

// 確定したあとに数字が動いていないか
export function diffRecord(rec, res, nextOpen) {
  const out = [];
  if (rec.net !== res.net) out.push(`所得 ${rec.net} → ${res.net}`);
  const keys = new Set([...Object.keys(rec.carry || {}), ...Object.keys(nextOpen || {})]);
  keys.forEach((k) => { const a = (rec.carry || {})[k] || 0, b = (nextOpen || {})[k] || 0; if (a !== b) out.push(`翌年へ繰り越す「${k}」 ${a} → ${b}`); });
  return out;
}
