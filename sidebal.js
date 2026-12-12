// 記帳画面の横に出す、科目ごとの残高表（手順I12c）。PCの広い画面だけ。残高だけ。左右の移動と、隠す／表示ができる
import { state, loadAllVouchers } from "./state.js?v=0.2I36";
import { esc, yen, hk, shiftMonth } from "./util.js?v=0.2I36";

const KEY = "ledger.sideBal";
export const loadPref = () => { try { return { pos: "right", hidden: false, ...(JSON.parse(localStorage.getItem(KEY)) || {}) }; } catch (e) { return { pos: "right", hidden: false }; } };
export const savePref = (p) => { try { localStorage.setItem(KEY, JSON.stringify(p)); } catch (e) { /* 保存できなくても動く */ } };
const GROUPS = ["現金・預金", "その他流動資産", "金融資産", "固定資産", "流動負債", "固定負債"];
const lastDay = (m) => { const [y, mm] = m.split(".").map((x) => parseInt(x, 10)); return `${2000 + y}-${String(mm).padStart(2, "0")}-${String(new Date(2000 + y, mm, 0).getDate()).padStart(2, "0")}`; };

// 月度末の、資産と負債の残高。[{ cat, rows:[{acc, amt, prev}], total, prevTotal }]（prev＝前月度末の残高）
function balAt(all, end) {
  const b = {};
  all.forEach((v) => { if (v.deleted || v.date > end) return; (v.lines || []).forEach((l) => { b[l.accId] = (b[l.accId] || 0) + (l.side === "debit" ? l.amount : -l.amount); }); });
  return b;
}
export function sideRows(all, month) {
  const b = balAt(all, lastDay(month)), pb = balAt(all, lastDay(shiftMonth(month, -1)));
  const nat = (a, x) => (a.kind === "liability" ? -(x || 0) : x || 0);
  return GROUPS.map((cat) => {
    const rows = state.accounts.filter((a) => a.category === cat && (a.kind === "asset" || a.kind === "liability") && ((b[a.id] || 0) !== 0 || (pb[a.id] || 0) !== 0))
      .map((a) => ({ acc: a, amt: nat(a, b[a.id]), prev: nat(a, pb[a.id]) }));
    return { cat, rows, total: rows.reduce((t, r) => t + r.amt, 0), prevTotal: rows.reduce((t, r) => t + r.prev, 0) };
  }).filter((g) => g.rows.length);
}
export const diffHtml = (d) => (d === 0 ? `<span class="muted">0</span>` : `<span class="${d < 0 ? "neg" : "pos"}">${d > 0 ? "+" : "-"}${yen(Math.abs(d))}</span>`);

export async function renderSideBal() {
  const view = document.getElementById("view");
  if (!view) return;
  let el = document.getElementById("sidebal");
  if (!el) { el = document.createElement("div"); el.id = "sidebal"; el.className = "no-print"; view.appendChild(el); }
  const pref = loadPref(), month = state.month;
  el.dataset.pos = pref.pos;
  if (pref.hidden) {
    el.innerHTML = `<button type="button" class="sub" data-sb="show">残高を表示</button>`;
  } else {
    let all = [];
    try { all = await loadAllVouchers(); } catch (err) { console.error("[残高表]", err); }
    const gs = sideRows(all, month);
    el.innerHTML = `<div class="sbhead"><strong>${esc(month)}月度末の残高</strong>
      <span><button type="button" class="sub" data-sb="move" title="左右を切り替える">${pref.pos === "right" ? "◀ 左へ" : "右へ ▶"}</button> <button type="button" class="sub" data-sb="hide">隠す</button></span></div>
      <div class="sbr sbcol"><span>科目</span><span class="num">残高</span><span class="num">増減</span></div>
      ${gs.map((g) => `<div class="sbr sbg"><span>${esc(g.cat)} 計</span><span class="num${g.total < 0 ? " negbal" : ""}"${g.total < 0 ? ' title="残高がマイナスです（通常はマイナスにならない科目です）"' : ""}>${yen(g.total)}</span><span class="num">${diffHtml(g.total - g.prevTotal)}</span></div>${g.rows.map((r) => `<div class="sbr" data-acc="${esc(r.acc.id)}"><span class="nm">${esc(r.acc.no)} ${esc(hk(r.acc.name))}</span><span class="num${r.amt < 0 ? " negbal" : ""}"${r.amt < 0 ? ' title="残高がマイナスです（通常はマイナスにならない科目です）"' : ""}>${yen(r.amt)}</span><span class="num">${diffHtml(r.amt - r.prev)}</span></div>`).join("")}`).join("") || `<p class="note">残高のある科目はありません。</p>`}`;
  }
  el.onclick = (e) => {
    const b = e.target.closest("button[data-sb]"); if (!b) return;
    const p = loadPref();
    if (b.dataset.sb === "move") p.pos = p.pos === "right" ? "left" : "right";
    else p.hidden = b.dataset.sb === "hide";
    savePref(p); renderSideBal();
    if (b.dataset.sb === "move") document.dispatchEvent(new Event("ledger-sidepos")); // 予算のミニ表示と入れ替える
  };
}
if (typeof document !== "undefined") document.addEventListener("ledger-sidepos", () => { if (document.getElementById("sidebal")) renderSideBal(); });
