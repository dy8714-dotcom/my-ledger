// グラフ：B/S・P/L・C/F を、本帳簿（事業だけ）／マイ帳簿（生活を含む）で、年・月、前年・前月と比べて見る
import { state, loadAllVouchers, loadAssets } from "./state.js?v=0.2I73";
import { $, esc, yen, showError } from "./util.js?v=0.2I73";
import { loadHoncho } from "./honcho.js?v=0.2I73";
import { periodsOf, myLedgerData, honchoData, keyOf, labelOf, idxOf } from "./graphcore.js?v=0.2I73";

const CUR = "#257de0", CMP = "#a9c4e8", POS = "#00b894", NEG = "#ec4647", LIAB = "#f47230", EQ = "#00b894", INK = "#444", GRID = "#e7e7e7";
const W = 300, H = 210, PL = 8, PR = 8, PT = 18, PB = 30;
const sgn = (n) => (n < 0 ? "-" : "") + yen(Math.abs(n));
const short = (n) => { const a = Math.abs(n), s = n < 0 ? "-" : ""; return a >= 1e8 ? s + (a / 1e8).toFixed(1) + "億" : a >= 1e4 ? s + Math.round(a / 1e4).toLocaleString("ja-JP") + "万" : s + a.toLocaleString("ja-JP"); };

// 縦軸の目盛りを、値の範囲から決める
function scaleOf(vals) {
  const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals), span = hi - lo || 1;
  const y = (v) => PT + (H - PT - PB) * (1 - (v - lo) / span);
  return { y, zero: y(0) };
}
const text = (x, yy, t, o = {}) => `<text x="${x}" y="${yy}" text-anchor="${o.a || "middle"}" font-size="${o.s || 11}" fill="${o.f || INK}">${esc(t)}</text>`;
const rect = (x, y0, w, v0, v1, fill, sc) => { const a = sc.y(v0), b = sc.y(v1), top = Math.min(a, b), h = Math.max(1, Math.abs(a - b)); return `<rect x="${x}" y="${top}" width="${w}" height="${h}" fill="${fill}" rx="2"/>`; };

// 組になった棒（今期・比較）
function grouped(items, hasCmp) {
  const vals = items.flatMap((i) => [i.cur, ...(hasCmp ? [i.cmp] : [])]);
  const sc = scaleOf(vals), n = items.length, gw = (W - PL - PR) / n, bw = Math.min(26, (gw - 8) / (hasCmp ? 2 : 1));
  let s = `<line x1="${PL}" x2="${W - PR}" y1="${sc.zero}" y2="${sc.zero}" stroke="${GRID}"/>`;
  items.forEach((it, k) => {
    const cx = PL + gw * k + gw / 2, x0 = hasCmp ? cx - bw : cx - bw / 2;
    const col = it.color || CUR;
    if (hasCmp) { s += rect(x0, 0, bw - 1, 0, it.cmp, CMP, sc) + text(x0 + bw / 2 - 0.5, sc.y(it.cmp) + (it.cmp < 0 ? 12 : -4), short(it.cmp), { s: 10 }); }
    const xc = hasCmp ? cx + 1 : x0;
    s += rect(xc, 0, bw - 1, 0, it.cur, col, sc) + text(xc + bw / 2 - 0.5, sc.y(it.cur) + (it.cur < 0 ? 12 : -4), short(it.cur), { s: 10 });
    s += text(cx, H - 12, it.label, { s: 11 });
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img">${s}</svg>`;
}

// B/S：資産と、負債＋純資産の積み上げ（今期・比較の2組）
function bsSvg(c, p) {
  const sets = (p ? [["比較", p, true], ["今期", c, false]] : [["今期", c, false]]);
  if (sets.some(([, d]) => d.L < 0 || d.Q < 0)) return grouped([{ label: "資産", cur: c.A, cmp: p ? p.A : 0, color: CUR }, { label: "負債", cur: c.L, cmp: p ? p.L : 0, color: LIAB }, { label: "純資産", cur: c.Q, cmp: p ? p.Q : 0, color: EQ }], !!p);
  const mx = Math.max(1, ...sets.flatMap(([, d]) => [d.A, d.L + d.Q]));
  const y = (v) => PT + (H - PT - PB) * (1 - v / mx);
  const gw = (W - PL - PR) / sets.length, bw = Math.min(40, gw / 2 - 6);
  let s = "";
  sets.forEach(([nm, d, isCmp], k) => {
    const cx = PL + gw * k + gw / 2, a = cx - bw - 2, b = cx + 2;
    const h = (v0, v1) => ({ y: y(v1), h: Math.max(1, y(v0) - y(v1)) });
    const A = h(0, d.A), L = h(0, d.L), Q = h(d.L, d.L + d.Q);
    s += `<rect x="${a}" y="${A.y}" width="${bw}" height="${A.h}" fill="${isCmp ? CMP : CUR}" rx="2"/>` + text(a + bw / 2, A.y - 4, short(d.A), { s: 10 });
    s += `<rect x="${b}" y="${L.y}" width="${bw}" height="${L.h}" fill="${LIAB}" opacity="${isCmp ? 0.5 : 1}" rx="2"/><rect x="${b}" y="${Q.y}" width="${bw}" height="${Q.h}" fill="${EQ}" opacity="${isCmp ? 0.5 : 1}" rx="2"/>`;
    s += text(b + bw / 2, Q.y - 4, short(d.L + d.Q), { s: 10 }) + text(a + bw / 2, H - 16, "資産", { s: 10 }) + text(b + bw / 2, H - 16, "負債・純資産", { s: 10 }) + text(cx, H - 3, nm, { s: 11, f: "#888" });
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img">${s}</svg>`;
}

// C/F：期首の現金・預金から、営業・投資・財務の増減を経て、期末まで
function cfSvg(c) {
  const steps = c.only ? [["期首", 0, c.open, CUR, true], ["増減", c.open, c.end, c.end - c.open >= 0 ? POS : NEG], ["期末", 0, c.end, CUR, true]]
    : (() => { let r = c.open; const a = [["期首", 0, r, CUR, true]]; [["営業", c.op], ["投資", c.inv], ["財務", c.fin]].forEach(([n, d]) => { a.push([n, r, r + d, d >= 0 ? POS : NEG]); r += d; }); a.push(["期末", 0, c.end, CUR, true]); return a; })();
  const sc = scaleOf(steps.flatMap((x) => [x[1], x[2]])), n = steps.length, gw = (W - PL - PR) / n, bw = Math.min(30, gw - 8);
  let s = `<line x1="${PL}" x2="${W - PR}" y1="${sc.zero}" y2="${sc.zero}" stroke="${GRID}"/>`;
  steps.forEach(([nm, a, b, col, total], k) => {
    const cx = PL + gw * k + gw / 2;
    s += rect(cx - bw / 2, 0, bw, a, b, col, sc) + text(cx, sc.y(Math.max(a, b)) - 4, total ? short(b) : (b - a >= 0 ? "+" : "") + short(b - a), { s: 10 }) + text(cx, H - 12, nm, { s: 11 });
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img">${s}</svg>`;
}

const diffCell = (c, p) => (p == null ? "" : `<td class="r num">${sgn(c - p)}</td>`);
function table(rows, hasCmp, cl, pl) {
  return `<table class="tbl" style="min-width:0;margin-top:6px"><thead><tr><th></th><th class="r">${esc(cl)}</th>${hasCmp ? `<th class="r">${esc(pl)}</th><th class="r">差</th>` : ""}</tr></thead><tbody>
    ${rows.map(([n, c, p]) => `<tr><td>${esc(n)}</td><td class="r num">${sgn(c)}</td>${hasCmp ? `<td class="r num">${sgn(p)}</td>${diffCell(c, p)}` : ""}</tr>`).join("")}</tbody></table>`;
}
const seg = (id, opts, cur) => `<span class="seg" id="${id}">${opts.map(([v, n]) => `<button type="button" data-v="${v}" class="${v === cur ? "on" : ""}">${n}</button>`).join("")}</span>`;

export async function renderGraph() {
  const g = (state.gr = state.gr || { scope: "honcho", mode: "year", year: Math.max(2026, new Date().getFullYear()), month: null, cmp: "none" });
  const now = new Date(), nowKey = String(now.getFullYear()).slice(2) + "." + (now.getMonth() + 1);
  if (!g.month) g.month = state.month || nowKey;
  if (g.scope === "honcho") g.mode = "year"; // 本帳簿は年の単位だけ
  if (g.mode === "year" && g.cmp === "prevmonth") g.cmp = "none";
  $("view").innerHTML = `<div class="placeholder">グラフを作っています…</div>`;
  let list;
  try { if (!state.honcho) await loadHoncho(); if (!state.assets || !state.assets.length) await loadAssets(); list = await loadAllVouchers(); }
  catch (err) { showError("グラフの読み込みに失敗しました：" + (err.code || err.message)); return; }
  if (state.tab !== "graph") return;
  const P = periodsOf(g.mode, g.year, g.month, g.cmp, nowKey);
  const acc = state.accountsById, ctx = { cfg: state.honcho, vouchers: list, accountsById: acc, partiesById: state.partiesById, assets: state.assets };
  let cur, cmp = null, cmpMsg = "";
  const periodLabel = (S, E) => (g.mode === "month" ? labelOf(S) + "度" : S === E ? labelOf(S) : `${labelOf(S)}〜${(E % 12) + 1}月`);
  if (g.scope === "honcho") {
    cur = honchoData(g.year, ctx);
    if (g.cmp === "lastyear") { if (g.year - 1 < 2026) cmpMsg = `${g.year - 1}年の本帳簿はまだありません（本帳簿は2026年から）。`; else cmp = honchoData(g.year - 1, ctx); }
  } else {
    cur = myLedgerData(list, acc, P.cur.S, P.cur.E);
    if (P.cmp) { const d = myLedgerData(list, acc, P.cmp.S, P.cmp.E); if (d.ok && (d.hasPeriod || d.bs.A || d.bs.L)) cmp = d; else cmpMsg = `${periodLabel(P.cmp.S, P.cmp.E)}の仕訳がないので、比べられません。`; }
  }
  const years = []; for (let y = 2026; y <= Math.max(2026, now.getFullYear()); y++) years.push(y);
  const months = []; for (let i = idxOf("26.1"); i <= idxOf(nowKey) + 1; i++) months.push(keyOf(i));
  const cl = g.scope === "honcho" ? `${g.year}年` : periodLabel(P.cur.S, P.cur.E), pl = g.scope === "honcho" ? `${g.year - 1}年` : P.cmp ? periodLabel(P.cmp.S, P.cmp.E) : "";
  const hasC = !!cmp;
  const bsItems = [["資産", cur.bs.A, cmp && cmp.bs.A], ["負債", cur.bs.L, cmp && cmp.bs.L], ["純資産", cur.bs.Q, cmp && cmp.bs.Q]];
  const plItems = g.scope === "honcho"
    ? [["売上（収入）", cur.pl.rev, cmp && cmp.pl.rev], ["経費", cur.pl.exp, cmp && cmp.pl.exp], ["事業所得", cur.pl.p1, cmp && cmp.pl.p1]]
    : [["事業の売上", cur.pl.rev, cmp && cmp.pl.rev], ["事業の経費", cur.pl.exp, cmp && cmp.pl.exp], ["事業の利益", cur.pl.p1, cmp && cmp.pl.p1], ["給与など", cur.pl.in2, cmp && cmp.pl.in2], ["税・保険", cur.pl.tax, cmp && cmp.pl.tax], ["家計費支給", cur.pl.fam, cmp && cmp.pl.fam], ["生活費", cur.pl.life, cmp && cmp.pl.life], ["当期純損益", cur.pl.net, cmp && cmp.pl.net]];
  const plSvg = grouped(plItems.map(([label, c, p], k) => ({ label, cur: c, cmp: p || 0, color: k === 1 || label === "税・保険" || label === "生活費" || label === "家計費支給" ? LIAB : label.includes("利益") || label.includes("所得") || label.includes("純損益") ? POS : CUR })), hasC);
  const cfRows = g.scope === "honcho" ? [["期首の預金", cur.cf.open, cmp && cmp.cf.open], ["期末の預金", cur.cf.end, cmp && cmp.cf.end]]
    : [["期首の現金・預金", cur.cf.open, cmp && cmp.cf.open], ["営業CF", cur.cf.op, cmp && cmp.cf.op], ["投資CF", cur.cf.inv, cmp && cmp.cf.inv], ["財務CF", cur.cf.fin, cmp && cmp.cf.fin], ["期末の現金・預金", cur.cf.end, cmp && cmp.cf.end]];
  const card = (title, sub, svg, tbl, note = "") => `<div class="card gcard"><h3>${title}</h3><p class="note">${sub}</p>${svg}${tbl}${note ? `<p class="note">${note}</p>` : ""}</div>`;
  $("view").innerHTML = `
    <div class="monthbar"><h2 style="min-width:90px">グラフ</h2>
      ${seg("gr-scope", [["honcho", "本帳簿（事業だけ）"], ["my", "マイ帳簿（生活を含む）"]], g.scope)}
      ${g.scope === "honcho" ? `<span class="note">本帳簿は年の単位です</span>` : seg("gr-mode", [["month", "月"], ["year", "年"]], g.mode)}
      ${g.mode === "year" ? `<select id="gr-year">${years.map((y) => `<option value="${y}"${y === g.year ? " selected" : ""}>${y}年</option>`).join("")}</select>` : `<select id="gr-month">${months.map((m) => `<option value="${m}"${m === g.month ? " selected" : ""}>${labelOf(idxOf(m))}度</option>`).join("")}</select>`}
      <span class="note">比較</span>${seg("gr-cmp", [["none", "なし"], ["lastyear", g.mode === "month" ? "前年同月" : "前年"], ...(g.mode === "month" ? [["prevmonth", "前月"]] : [])], g.cmp)}
    </div>
    ${cmpMsg ? `<p class="warnbadge">${esc(cmpMsg)}</p>` : ""}
    <div class="gcards">
      ${card("B/S（貸借対照表）", `${esc(cl)}末${hasC ? `と、${esc(pl)}末` : ""}`, bsSvg(cur.bs, cmp && cmp.bs), table(bsItems, hasC, cl, pl))}
      ${card("P/L（損益計算書）", g.scope === "honcho" ? "事業だけの収入と経費" : "事業と、生活まで含めた損益", plSvg, table(plItems, hasC, cl, pl))}
      ${card("C/F（資金の増減）", g.scope === "honcho" ? "事業の預金（その他の預金）の増減だけ" : "現金・預金の動き", cfSvg(cur.cf), table(cfRows, hasC, cl, pl), g.scope === "honcho" ? "本帳簿のC/Fは、営業・投資・財務の内訳を出していません。" : "")}
    </div>
    <p class="note">グラフの色：<span style="color:${CUR}">■</span> 今期　<span style="color:${CMP}">■</span> 比較　<span style="color:${POS}">■</span> 利益・増　<span style="color:${NEG}">■</span> 減　<span style="color:${LIAB}">■</span> 負債・経費</p>`;
  const wireSeg = (id, key, after) => $(id) && $(id).addEventListener("click", (e) => { const b = e.target.closest("button[data-v]"); if (!b) return; g[key] = b.dataset.v; if (after) after(); renderGraph(); });
  wireSeg("gr-scope", "scope"); wireSeg("gr-mode", "mode"); wireSeg("gr-cmp", "cmp");
  if ($("gr-year")) $("gr-year").addEventListener("change", (e) => { g.year = +e.target.value; renderGraph(); });
  if ($("gr-month")) $("gr-month").addEventListener("change", (e) => { g.month = e.target.value; renderGraph(); });
}
