// 週間タブ：今週のP/L・B/S・C/Fと、13週のグラフ、週ごとの反省メモ（meta/weekMemo、設定は meta/weekCfg）
import { state, col, loadAllVouchers } from "./state.js?v=0.2I49";
import { $, esc, yen, showError } from "./util.js?v=0.2I49";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { getNoSal, setNoSal, noSalBox } from "./nosal.js?v=0.2I49";
import { weekStart, weekEnd, addDays, monthStartOf, yearStartOf, makeCtx, plView, weeklyProfits, bsWeek, cfWeek, DEFAULT_FIXED_NOS } from "./weekcore.js?v=0.2I49";

const MODES = [["0", "実際"], ["1", "変動分だけ"], ["2", "固定費・給与を日割りで均す"]];
const MODE_NOTE = [
  "実際に記帳された仕訳を、そのまま集計します。",
  "固定費・給与・月次決算の仕訳を除いた、その週の稼ぎと変動費の差です。固定費を引いていないので、利益は実態より良く見えます。",
  "固定費と給与を、直前3か月の平均から日割りにして、毎週同じ額で入れます。月次決算の仕訳は除きます。週どうしの比較に向きます。"
];
const WD = ["日", "月", "火", "水", "木", "金", "土"];
const md = (s) => { const [y, m, d] = s.split("-").map((x) => parseInt(x, 10)); return `${m}/${d}（${WD[new Date(y, m - 1, d).getDay()]}）`; };
const sgn = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + yen(Math.abs(n));
const val = (n) => (n < 0 ? `<span class="wkneg">−${yen(-n)}</span>` : yen(n));
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

const wk = () => (state.wk = state.wk || { start: weekStart(todayStr()), mode: "2", scope: "all", open: {}, big: false, bigYen: 50000 });

// ---------- 保存（反省メモ・設定） ----------
async function loadWeekData() {
  if (state.weekData) return state.weekData;
  const d = { memos: {}, cfg: { fixedAccIds: null } };
  try { const a = await getDoc(doc(col("meta"), "weekMemo")); if (a.exists()) d.memos = a.data().memos || {}; } catch (e) { console.error("[反省メモ]", e); }
  try { const b = await getDoc(doc(col("meta"), "weekCfg")); if (b.exists()) { d.cfg = { fixedAccIds: Array.isArray(b.data().fixedAccIds) ? b.data().fixedAccIds : null }; } } catch (e) { console.error("[週間の設定]", e); }
  state.weekData = d;
  return d;
}
const saveMemos = (d) => setDoc(doc(col("meta"), "weekMemo"), { memos: d.memos, updatedAt: serverTimestamp() });
const saveCfg = (d) => setDoc(doc(col("meta"), "weekCfg"), { fixedAccIds: d.cfg.fixedAccIds, updatedAt: serverTimestamp() });

// ---------- 画面 ----------
function plTable(cols, mode) {
  // cols: [今週, 前週, 4週平均] の plView 結果。科目は3列の和集合
  const keys = ["inc", "sal", "var", "fix", "mend"];
  let h = `<table class="tbl wktbl"><thead><tr><th>科目</th><th class="amt">今週</th><th class="amt">前週</th><th class="amt">直近4週の平均<br><span class="note">今週を含む</span></th></tr></thead><tbody>`;
  const w = wk();
  keys.forEach((k) => {
    const secs = cols.map((c) => c.sections.find((s) => s.key === k));
    const ids = new Map();
    secs.forEach((s) => s.rows.forEach((r) => ids.set(r.id, r)));
    if (!ids.size && secs.every((s) => s.total === 0)) return;
    const open = !!w.open["pl." + k];
    h += `<tr class="wkg" data-tg="pl.${k}"><td>${open ? "▼" : "▶"} ${esc(secs[0].label)}</td>${secs.map((s) => `<td class="amt">${val(s.total)}</td>`).join("")}</tr>`;
    if (open) [...ids.values()].sort((x, y) => x.no - y.no).forEach((r) => {
      h += `<tr class="wkr"><td>${esc(r.name)}</td>${secs.map((s) => { const f = s.rows.find((x) => x.id === r.id); return `<td class="amt">${f ? val(f.amt) : '<span class="muted">0</span>'}</td>`; }).join("")}</tr>`;
    });
  });
  h += `<tr class="wkt"><td>損益（収入 − 経費）</td>${cols.map((c) => `<td class="amt">${val(c.profit)}</td>`).join("")}</tr></tbody></table>`;
  return h;
}

function bsTable(bs) {
  const w = wk();
  const dif = (a, b) => { const d = b - a; return d === 0 ? '<span class="muted">0</span>' : `<span class="${d < 0 ? "wkneg" : ""}">${sgn(d)}</span>`; };
  let h = `<table class="tbl wktbl"><thead><tr><th>区分</th><th class="amt">週の初め</th><th class="amt">週の終わり</th><th class="amt">増減</th></tr></thead><tbody>`;
  const grp = (g) => {
    if (!g.rows.length) return "";
    const open = !!w.open["bs." + g.label];
    let s = `<tr class="wkg" data-tg="bs.${esc(g.label)}"><td>${open ? "▼" : "▶"} ${esc(g.label)}</td><td class="amt">${val(g.start)}</td><td class="amt">${val(g.end)}</td><td class="amt">${dif(g.start, g.end)}</td></tr>`;
    if (open) g.rows.forEach((r) => { s += `<tr class="wkr"><td>${esc(r.name)}</td><td class="amt">${val(r.start)}</td><td class="amt">${val(r.end)}</td><td class="amt">${dif(r.start, r.end)}</td></tr>`; });
    return s;
  };
  bs.groups.filter((g) => g.kind === "asset").forEach((g) => { h += grp(g); });
  h += `<tr class="wkt"><td>資産 計</td><td class="amt">${val(bs.A.start)}</td><td class="amt">${val(bs.A.end)}</td><td class="amt">${dif(bs.A.start, bs.A.end)}</td></tr>`;
  bs.groups.filter((g) => g.kind === "liability").forEach((g) => { h += grp(g); });
  h += `<tr class="wkt"><td>負債 計</td><td class="amt">${val(bs.L.start)}</td><td class="amt">${val(bs.L.end)}</td><td class="amt">${dif(bs.L.start, bs.L.end)}</td></tr>`;
  h += `<tr class="wkt"><td>純資産（資産 − 負債）</td><td class="amt">${val(bs.Q.start)}</td><td class="amt">${val(bs.Q.end)}</td><td class="amt">${dif(bs.Q.start, bs.Q.end)}</td></tr></tbody></table>`;
  return h;
}

function cfTable(cf) {
  const w = wk();
  let h = `<table class="tbl wktbl"><thead><tr><th>区分</th><th class="amt">今週</th></tr></thead><tbody>
    ${cf.cashEnd === null ? "" : `<tr class="wkr"><td>週の初めの現金・預金</td><td class="amt">${val(cf.cashStart)}</td></tr>`}`;
  cf.groups.forEach((g) => {
    if (!g.rows.length) return;
    const open = !!w.open["cf." + g.key];
    h += `<tr class="wkg" data-tg="cf.${g.key}"><td>${open ? "▼" : "▶"} ${esc(g.label)}</td><td class="amt">${val(g.total)}</td></tr>`;
    if (open) g.rows.forEach((r) => {
      h += `<tr class="wkr"><td>${esc(r.label)}</td><td class="amt">${val(r.total)}</td></tr>`;
      r.accs.forEach((a) => { h += `<tr class="wkr2"><td>${esc(a.name)}</td><td class="amt">${val(a.amt)}</td></tr>`; });
    });
  });
  h += `<tr class="wkt"><td>現金・預金の増減${cf.cashEnd === null ? "（給与面を除く）" : ""}</td><td class="amt">${val(cf.net)}</td></tr>`;
  if (cf.bigN) h += `<tr class="wkr"><td>（除いた大きな支払い ${cf.bigN}件）</td><td class="amt">${val(cf.bigSum)}</td></tr>`;
  if (cf.cashEnd !== null) h += `<tr class="wkt"><td>週の終わりの現金・預金</td><td class="amt">${val(cf.cashEnd)}</td></tr>`;
  h += `</tbody></table>`;
  return h;
}

function barsSvg(series) {
  const W = 680, H = 170, L = 8, B = 22, T = 10, n = series.length;
  const hi = Math.max(...series.map((s) => s.profit), 0), lo = Math.min(...series.map((s) => s.profit), 0), span = hi - lo || 1;
  const y = (v) => T + (H - T - B) * ((hi - v) / span);
  const bw = Math.min(26, (W - L * 2) / n - 8), step = (W - L * 2) / n;
  let g = `<line x1="${L}" x2="${W - L}" y1="${y(0)}" y2="${y(0)}" stroke="#c2c2c2"/>`;
  series.forEach((s, i) => {
    const x = L + step * i + (step - bw) / 2, last = i === n - 1;
    const y0 = y(0), y1 = y(s.profit), top = Math.min(y0, y1), h = Math.max(1, Math.abs(y1 - y0));
    const color = s.profit < 0 ? (last ? "#ec4647" : "#f09595") : (last ? "#257de0" : "#85b7eb");
    g += `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${color}"><title>${md(s.start)}〜${md(s.end)}　${s.profit < 0 ? "−" : ""}${yen(Math.abs(s.profit))}円</title></rect>`;
    const m = s.start.split("-");
    g += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="11" fill="#666">${parseInt(m[1], 10)}/${parseInt(m[2], 10)}</text>`;
  });
  g += `<text x="${L}" y="${T + 2}" font-size="11" fill="#666">${hi > 0 ? yen(hi) : ""}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="直近13週の週ごとの損益の棒グラフ">${g}</svg>`;
}

export async function renderWeek() {
  const view = $("view");
  const w = wk();
  view.innerHTML = `<p class="note">読み込み中…</p>`;
  let list = [];
  try { list = await loadAllVouchers(); } catch (e) { showError("仕訳を読み込めませんでした：" + (e.code || e.message)); return; }
  const data = await loadWeekData();
  const ctx = makeCtx(state.accountsById, state.recurring || [], data.cfg);
  const ns = getNoSal(); ctx.noSal = ns;
  const s = w.start, e = weekEnd(s), ps = addDays(s, -7), pe = weekEnd(ps), m = parseInt(w.mode, 10);
  const cur = plView(list, ctx, s, e, m, w.scope), prev = plView(list, ctx, ps, pe, m, w.scope);
  const four = plView(list, ctx, addDays(s, -21), e, m, w.scope);
  const avg = { ...four, sections: four.sections.map((x) => ({ ...x, total: x.total / 4, rows: x.rows.map((r) => ({ ...r, amt: r.amt / 4 })) })), inc: four.inc / 4, exp: four.exp / 4, profit: four.profit / 4 };
  const roundAvg = (v) => ({ ...v, sections: v.sections.map((x) => ({ ...x, total: Math.round(x.total), rows: x.rows.map((r) => ({ ...r, amt: Math.round(r.amt) })) })), profit: Math.round(v.profit) });
  const mtd = plView(list, ctx, monthStartOf(e), e, m, w.scope).profit, ytd = plView(list, ctx, yearStartOf(e), e, m, w.scope).profit;
  const series = weeklyProfits(list, ctx, s, 13, m, w.scope);
  const bs = bsWeek(list, state.accountsById, s, e);
  const cf = cfWeek(list, state.accountsById, s, e, w.big ? w.bigYen : 0, ns);
  const isNow = s === weekStart(todayStr());
  const memoKeys = Object.keys(data.memos).filter((k) => data.memos[k]).sort().reverse();
  const expAccs = Object.values(state.accountsById).filter((a) => a.kind === "expense" && !a.hidden).sort((x, y) => x.no - y.no);
  const fixedIds = new Set(data.cfg.fixedAccIds || expAccs.filter((a) => DEFAULT_FIXED_NOS.includes(a.no)).map((a) => a.id));

  view.innerHTML = `
    <div class="monthbar">
      <button type="button" class="navbtn" id="wk-prev" aria-label="前の週">◀</button>
      <h2 style="min-width:250px">${esc(md(s))} 〜 ${esc(md(e))}</h2>
      <button type="button" class="navbtn" id="wk-next" aria-label="次の週">▶</button>
      <button type="button" class="sub" id="wk-now"${isNow ? " disabled" : ""}>今週</button>
      <span class="spacer"></span>
      <span class="note">損益の対象：</span>
      <div class="seg" id="wk-scope">${[["all", "全体"], ["biz", "事業"], ["life", "生活"]].map(([k, n]) => `<button type="button" data-v="${k}" class="${w.scope === k ? "on" : ""}">${n}</button>`).join("")}</div>
      ${noSalBox(ns)}
    </div>
    <div class="monthbar" style="margin-top:-4px"><span class="note">損益の見方：</span>
      <div class="seg" id="wk-mode">${MODES.map(([k, n]) => `<button type="button" data-v="${k}" class="${w.mode === k ? "on" : ""}">${n}</button>`).join("")}</div></div>
    <div class="wkcards">
      <div><span>今週の損益</span><b>${val(cur.profit)}</b></div>
      <div><span>前の週との差</span><b>${cur.profit - prev.profit < 0 ? `<span class="wkneg">${sgn(cur.profit - prev.profit)}</span>` : sgn(cur.profit - prev.profit)}</b></div>
      <div><span>月初からの累計</span><b>${val(mtd)}</b></div>
      <div><span>年初からの累計</span><b>${val(ytd)}</b></div>
    </div>
    <p class="note">${esc(MODE_NOTE[m])}${w.scope !== "all" ? "（B/S・C/F は、事業・生活に分けず全体です）" : ""}</p>
    <section class="panel"><h3>直近13週の損益</h3>${barsSvg(series)}</section>
    <section class="panel"><h3>P/L（損益）</h3>${plTable([cur, prev, roundAvg(avg)], m)}<p class="note">行を押すと、科目ごとの内訳が開きます。もう一度押すと閉じます。</p></section>
    <section class="panel"><h3>B/S（貸借）の変化</h3>${bsTable(bs)}</section>
    <section class="panel"><h3>C/F（現金・預金の動き）</h3>
      <div class="note"><label><input type="checkbox" id="wk-big"${w.big ? " checked" : ""}> 大きな支払いを除く</label>　<input type="text" inputmode="numeric" id="wk-bigyen" value="${yen(w.bigYen)}" style="width:90px;text-align:right"> 円以上の支払いの仕訳（ローン返済・カード引落・年払いなど）を除きます</div>
      ${cfTable(cf)}</section>
    <section class="panel"><h3>今週の反省メモ</h3>
      <textarea id="wk-memo" rows="4" style="width:100%;box-sizing:border-box" placeholder="良かったこと・気づき・来週やること">${esc(data.memos[s] || "")}</textarea>
      <div style="margin:6px 0"><button type="button" id="wk-save">保存</button> <span class="note" id="wk-saved"></span></div>
      ${memoKeys.length ? `<h4 style="margin:14px 0 4px">これまでのメモ</h4>${memoKeys.map((k) => `<div class="wkmemo"><button type="button" class="sub small" data-go="${esc(k)}">${esc(md(k))}〜</button> <span>${esc(data.memos[k]).replace(/\n/g, "<br>")}</span></div>`).join("")}` : ""}
    </section>
    <details class="panel"><summary>固定費にする科目（定期支払に登録した仕訳は、自動で固定費に入ります）</summary>
      <div class="wkfix">${expAccs.map((a) => `<label><input type="checkbox" data-fx="${esc(a.id)}"${fixedIds.has(a.id) ? " checked" : ""}> ${a.no} ${esc(a.name)}</label>`).join("")}</div>
      <p class="note" id="wk-fxmsg"></p></details>`;

  const go = (start) => { w.start = start; renderWeek(); };
  $("wk-prev").onclick = () => go(addDays(s, -7));
  $("wk-next").onclick = () => go(addDays(s, 7));
  $("wk-now").onclick = () => go(weekStart(todayStr()));
  const nb = view.querySelector("input[data-nosal]");
  if (nb) nb.onchange = () => { setNoSal(nb.checked); renderWeek(); };
  $("wk-scope").onclick = (ev) => { const b = ev.target.closest("button[data-v]"); if (b) { w.scope = b.dataset.v; renderWeek(); } };
  $("wk-mode").onclick = (ev) => { const b = ev.target.closest("button[data-v]"); if (b) { w.mode = b.dataset.v; renderWeek(); } };
  view.querySelectorAll("[data-tg]").forEach((tr) => { tr.style.cursor = "pointer"; tr.onclick = () => { w.open[tr.dataset.tg] = !w.open[tr.dataset.tg]; renderWeek(); }; });
  $("wk-big").onchange = (ev) => { w.big = ev.target.checked; renderWeek(); };
  $("wk-bigyen").onchange = (ev) => { const n = parseInt(String(ev.target.value).normalize("NFKC").replace(/[^\d]/g, ""), 10); if (n > 0) w.bigYen = n; renderWeek(); };
  $("wk-save").onclick = async () => {
    const t = $("wk-memo").value.trim();
    if (t) data.memos[s] = t; else delete data.memos[s];
    try { await saveMemos(data); $("wk-saved").textContent = "保存しました"; renderWeek(); } catch (err) { showError("メモを保存できませんでした：" + (err.code || err.message)); }
  };
  view.querySelectorAll("[data-go]").forEach((b) => { b.onclick = () => go(b.dataset.go); });
  view.querySelectorAll("[data-fx]").forEach((c) => {
    c.onchange = async () => {
      const ids = [...view.querySelectorAll("[data-fx]")].filter((x) => x.checked).map((x) => x.dataset.fx);
      data.cfg.fixedAccIds = ids;
      try { await saveCfg(data); $("wk-fxmsg").textContent = "保存しました。損益に反映するには、他の表示に切り替えるか、週を移動してください。"; } catch (err) { showError("設定を保存できませんでした：" + (err.code || err.message)); }
    };
  });
}
