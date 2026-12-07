// 記帳欄の「履歴」と「よく使う」（摘要は分野ごと、金額は全体）。meta/inputHist
// { memoHist:{[分野id]:[{x,d}]}, memoFav:{[分野id]:[x]}, amtHist:[{x,d}], amtFav:[x], last:{直前に登録した入力の控え} }
export const CAP = 50;
export const emptyHist = () => ({ memoHist: {}, memoFav: {}, amtHist: [], amtFav: [], last: null });
export function normHist(d) {
  const b = emptyHist();
  if (!d) return b;
  const cl = (a) => (Array.isArray(a) ? a.filter((i) => i && i.x !== undefined && i.x !== "").slice(0, CAP).map((i) => ({ x: i.x, d: i.d || "" })) : []);
  const cf = (a) => (Array.isArray(a) ? a.filter((x) => x !== undefined && x !== "").slice(0, CAP) : []);
  Object.keys(d.memoHist || {}).forEach((k) => { b.memoHist[k] = cl(d.memoHist[k]); });
  Object.keys(d.memoFav || {}).forEach((k) => { b.memoFav[k] = cf(d.memoFav[k]); });
  b.amtHist = cl(d.amtHist); b.amtFav = cf(d.amtFav); b.last = d.last || null;
  return b;
}
const bump = (list, x, d) => { const i = list.findIndex((e) => e.x === x); if (i >= 0) list.splice(i, 1); list.unshift({ x, d }); if (list.length > CAP) list.length = CAP; };

// 登録したときに呼ぶ：摘要（分野ごと）と金額を、履歴の先頭に入れる。同じものは1つにまとめる
export function addHistory(h, { fieldId, memos, amount, date }) {
  const fid = fieldId || "_";
  const seen = new Set();
  (memos || []).map((m) => String(m || "").trim()).filter((m) => m && !seen.has(m) && seen.add(m)).reverse().forEach((m) => { h.memoHist[fid] = h.memoHist[fid] || []; bump(h.memoHist[fid], m, date); });
  if (amount > 0) bump(h.amtHist, amount, date);
  return h;
}
const fidsOf = (h, kind) => Object.keys(kind === "hist" ? h.memoHist : h.memoFav);
// 摘要の一覧：分野を選んでいればその分野だけ、選んでいなければ全分野をまとめて（新しい順）
export function memoItems(h, fid, which) {
  const favOf = (f, x) => (h.memoFav[f] || []).includes(x);
  if (which === "fav") {
    const fs = fid ? [fid] : fidsOf(h, "fav"), seen = new Set(), out = [];
    fs.forEach((f) => (h.memoFav[f] || []).forEach((x) => { if (!seen.has(x)) { seen.add(x); out.push({ x, fid: f, fav: true }); } }));
    return out;
  }
  const fs = fid ? [fid] : fidsOf(h, "hist"), all = [];
  fs.forEach((f) => (h.memoHist[f] || []).forEach((e) => all.push({ x: e.x, d: e.d, fid: f, fav: favOf(f, e.x) })));
  if (!fid) all.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
  const seen = new Set();
  return all.filter((e) => (seen.has(e.x) ? false : seen.add(e.x))).slice(0, CAP);
}
export function amtItems(h, which) {
  if (which === "fav") return h.amtFav.map((x) => ({ x, fav: true }));
  return h.amtHist.map((e) => ({ x: e.x, d: e.d, fav: h.amtFav.includes(e.x) }));
}
const favList = (h, kind, fid) => (kind === "amt" ? h.amtFav : (h.memoFav[fid || "_"] = h.memoFav[fid || "_"] || []));
export function toggleFav(h, kind, fid, x) {
  const l = favList(h, kind, fid), i = l.indexOf(x);
  if (i >= 0) l.splice(i, 1); else { l.unshift(x); if (l.length > CAP) l.length = CAP; }
  return i < 0;
}
export function addFav(h, kind, fid, x) { const l = favList(h, kind, fid); if (!l.includes(x)) { l.unshift(x); if (l.length > CAP) l.length = CAP; } }
export function removeHist(h, kind, fid, x) {
  if (kind === "amt") h.amtHist = h.amtHist.filter((e) => e.x !== x);
  else { const f = fid || "_"; h.memoHist[f] = (h.memoHist[f] || []).filter((e) => e.x !== x); }
}
export function moveFav(h, kind, fid, x, dir) {
  const l = favList(h, kind, fid), i = l.indexOf(x), j = i + dir;
  if (i < 0 || j < 0 || j >= l.length) return;
  [l[i], l[j]] = [l[j], l[i]];
}

// 「前回と同じ仕訳」：入力の控えを、同じかどうかくらべるための形にそろえる
export function keyOf(s) {
  if (!s) return "";
  const r = (s.detail ? s.rows || [] : []).map((x) => [x.side, x.accId, String(x.amount || "").replace(/[,\s]/g, ""), x.biz, (x.memo || "").trim()]);
  return JSON.stringify([s.date, s.debitId, s.creditId, s.fieldId, s.partyId || s.partyNew || "", (s.memo || "").trim(), String(s.amount || "").replace(/[,\s]/g, ""), s.tax || "0", s.biz, s.bizAmt || "", s.mark || "", !!s.detail, r]);
}
export const sameAsLast = (h, snap) => !!(h && h.last && keyOf(h.last) === keyOf(snap));
