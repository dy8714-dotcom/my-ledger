// リンク集の中身の組み立て（画面に依存しない部分）
export const BAD = /^\s*(javascript|data|vbscript|file|blob):/i;
export function cleanUrl(u) { const s = String(u || "").trim(); return BAD.test(s) ? "" : s; }
export const okWeb = (u) => !u || /^https?:\/\//i.test(u);
export const okApp = (u) => !u || /^[a-z][a-z0-9+.-]*:/i.test(u);

// 保存データ → 編集用の行。shown が無い古いデータは、これまで通り口座を全部並べる
export function toRows(data, accs) {
  const items = (data && data.items) || {};
  const ids = data && Array.isArray(data.shown) ? data.shown.filter((id) => accs.some((a) => a.id === id)) : accs.map((a) => a.id);
  return {
    accRows: ids.map((id) => ({ accId: id, web: (items[id] || {}).web || "", app: (items[id] || {}).app || "" })),
    free: ((data && data.free) || []).map((f) => ({ name: f.name || "", web: f.web || "", group: f.group || "その他" })),
  };
}
// 編集用の行 → 保存データ。エラーがあれば文字で返す
export function fromRows(accRows, free, nameOf) {
  const seen = new Set(), items = {}, shown = [];
  for (const r of accRows) {
    if (!r.accId) continue;
    if (seen.has(r.accId)) return { error: `${nameOf(r.accId)} が2回入っています。` };
    seen.add(r.accId);
    const web = cleanUrl(r.web), app = cleanUrl(r.app);
    if (!okWeb(web)) return { error: `${nameOf(r.accId)} のネットバンキングは http:// か https:// で始めてください。` };
    if (!okApp(app)) return { error: `${nameOf(r.accId)} のアプリのリンクは「名前:」の形で始めてください。` };
    shown.push(r.accId);
    if (web || app) items[r.accId] = { web, app };
  }
  const out = [];
  for (const f of free) {
    const name = String(f.name || "").trim(), web = cleanUrl(f.web);
    if (!name && !web) continue;
    if (!name) return { error: "名前のないリンクがあります。" };
    if (!web || !/^https?:\/\//i.test(web)) return { error: `${name} のアドレスは http:// か https:// で始めてください。` };
    out.push({ name, web, group: String(f.group || "").trim() || "その他" });
  }
  return { items, shown, free: out };
}
// 自由リンクをグループごとに（登録順）
export function groupFree(free) {
  const g = new Map();
  free.forEach((f) => { if (!g.has(f.group)) g.set(f.group, []); g.get(f.group).push(f); });
  return [...g.entries()].map(([name, rows]) => ({ name, rows }));
}
