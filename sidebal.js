// 記帳画面の横に出す、科目ごとの残高表（手順I12c）。PCの広い画面だけ。残高だけ。左右の移動と、隠す／表示ができる
import { state, loadAllVouchers } from "./state.js?v=0.2I13e";
import { esc, yen, hk } from "./util.js?v=0.2I13e";

const KEY = "ledger.sideBal";
export const loadPref = () => { try { return { pos: "right", hidden: false, ...(JSON.parse(localStorage.getItem(KEY)) || {}) }; } catch (e) { return { pos: "right", hidden: false }; } };
const savePref = (p) => { try { localStorage.setItem(KEY, JSON.stringify(p)); } catch (e) { /* 保存できなくても動く */ } };
const GROUPS = ["現金・預金", "その他流動資産", "金融資産", "固定資産", "流動負債", "固定負債"];
const lastDay = (m) => { const [y, mm] = m.split(".").map((x) => parseInt(x, 10)); return `${2000 + y}-${String(mm).padStart(2, "0")}-${String(new Date(2000 + y, mm, 0).getDate()).padStart(2, "0")}`; };

// 月度末の、資産と負債の残高。[{ cat, rows:[{acc, amt}] }]
export function sideRows(all, month) {
  const end = lastDay(month), b = {};
  all.forEach((v) => { if (v.deleted || v.date > end) return; (v.lines || []).forEach((l) => { b[l.accId] = (b[l.accId] || 0) + (l.side === "debit" ? l.amount : -l.amount); }); });
  return GROUPS.map((cat) => ({
    cat,
    rows: state.accounts.filter((a) => a.category === cat && (a.kind === "asset" || a.kind === "liability") && (b[a.id] || 0) !== 0)
      .map((a) => ({ acc: a, amt: a.kind === "liability" ? -(b[a.id] || 0) : b[a.id] || 0 }))
  })).filter((g) => g.rows.length);
}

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
      ${gs.map((g) => `<div class="sbg">${esc(g.cat)}</div>${g.rows.map((r) => `<div class="sbr" data-acc="${esc(r.acc.id)}"><span>${esc(r.acc.no)} ${esc(hk(r.acc.name))}</span><span class="num">${yen(r.amt)}</span></div>`).join("")}`).join("") || `<p class="note">残高のある科目はありません。</p>`}`;
  }
  el.onclick = (e) => {
    const b = e.target.closest("button[data-sb]"); if (!b) return;
    const p = loadPref();
    if (b.dataset.sb === "move") p.pos = p.pos === "right" ? "left" : "right";
    else p.hidden = b.dataset.sb === "hide";
    savePref(p); renderSideBal();
  };
}
