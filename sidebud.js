// 記帳画面の横に出す、予算のミニ表示。残高表（sidebal.js）と左右が連動して入れ替わる。隠す／表示ができる
import { state } from "./state.js?v=0.2I60";
import { esc, yen, hk, ymd } from "./util.js?v=0.2I60";
import { loadPref as loadBalPref, savePref as saveBalPref } from "./sidebal.js?v=0.2I60";
import { loadBudget, barHtml } from "./budget.js?v=0.2I60";
import { ensureCalYm, miniCalHtml, miniCalHidden, setMiniCalHidden, shiftYm, ymToMonth } from "./calendar.js?v=0.2I60";
import { buildBudget, expenseVouchers } from "./budgetcore.js?v=0.2I60";

const KEY = "ledger.sideBud";
let calYm = "", calFor = ""; // 小さなカレンダーで見ている月（記帳の月度が変わったら、その月度に戻る）
const loadHide = () => { try { return !!(JSON.parse(localStorage.getItem(KEY)) || {}).hidden; } catch (e) { return false; } };
const saveHide = (h) => { try { localStorage.setItem(KEY, JSON.stringify({ hidden: h })); } catch (e) { /* 保存できなくても動く */ } };
export const budPos = () => (loadBalPref().pos === "right" ? "left" : "right"); // 残高表の反対側

function line(name, r, showBudget = true) {
  const sub = r.past ? (r.rest < 0 ? `超過 ${yen(-r.rest)}` : `残 ${yen(r.rest)}`) : `残 ${yen(r.rest)}${r.perDayLeft !== null ? ` ・ 1日 ${yen(r.perDayLeft)}` : ""}${r.el > 0 ? ` ・ 目安 ${yen(r.target)}` : ""}`;
  return `<div class="sbb ${r.st}"><div class="l"><span class="nm">${esc(name)}</span><span class="num">${yen(r.spent)}${showBudget ? ` / ${yen(r.budget)}` : ""}</span></div>${barHtml(r)}<div class="s">${sub}</div></div>`;
}

export async function renderSideBud(today = ymd(new Date())) {
  const view = document.getElementById("view");
  if (!view) return;
  let el = document.getElementById("sidebud");
  if (!el) { el = document.createElement("div"); el.id = "sidebud"; el.className = "no-print"; view.appendChild(el); }
  const pos = budPos(), hidden = loadHide();
  el.dataset.pos = pos;
  if (calFor !== state.month || !calYm) { calFor = state.month; const [yy, mm] = String(state.month).split("."); calYm = `${2000 + (+yy)}-${String(+mm).padStart(2, "0")}`; }
  let calHtml = "";
  if (!hidden) {
    if (miniCalHidden()) calHtml = `<button type="button" class="sub" data-sd="cal-show">カレンダーを表示</button>`;
    else { await ensureCalYm(calYm); calHtml = miniCalHtml(calYm, today); }
  }
  if (hidden) { el.innerHTML = `<button type="button" class="sub" data-sd="show">予算を表示</button>`; }
  else {
    const cfg = await loadBudget();
    const res = buildBudget(cfg, state.vouchers, state.accountsById, state.month, today);
    const top = res.top.map((x) => `<div class="sbr2"><span class="nm">${esc(x.acc.no)} ${esc(hk(x.acc.name))}</span><span class="num">${yen(x.spent)}</span></div>`).join("");
    const vl = (v) => { const p = state.partiesById[v.partyId]; const m = (v.lines.find((l) => l.memo) || {}).memo || ""; return hk([p ? p.name : "", m].filter(Boolean).join(" ")) || "（摘要なし）"; };
    const md = (d) => `${parseInt(d.slice(5, 7), 10)}/${parseInt(d.slice(8, 10), 10)}`;
    const topV = expenseVouchers(state.vouchers, state.accountsById, cfg).filter((x) => !x.excluded && x.amt > 0).slice(0, 10)
      .map((x) => `<div class="sbr2"><span class="nm">${md(x.v.date)} ${esc(vl(x.v))}</span><span class="num">${yen(x.amt)}</span></div>`).join("");
    el.innerHTML = `${calHtml}<div class="sbhead"><strong>${esc(state.month)}月度の予算</strong>
      <span><button type="button" class="sub" data-sd="move" title="左右を切り替える（残高表と入れ替わります）">${pos === "right" ? "◀ 左へ" : "右へ ▶"}</button> <button type="button" class="sub" data-sd="hide">隠す</button> <button type="button" class="sub" data-sd="open" title="予算のタブを開く">予算へ</button></span></div>
      ${res.total.hasBudget ? line("生活費全体", res.total) : ""}
      ${res.items.map((r) => line(`${r.acc.no} ${hk(r.acc.name)}`, r)).join("")}
      ${!res.total.hasBudget && !res.items.length ? `<p class="note">「予算」タブで予算を決めると、ここに出ます。</p>` : ""}
      <div class="sbg2">使った額の多い科目（上位${cfg.topN}）</div>${top || `<p class="note">まだありません。</p>`}
      <div class="sbg2">今月の使った額の多い経費（1件ずつ・上位10）</div>${topV || `<p class="note">まだありません。</p>`}`;
  }
  el.onclick = (e) => {
    const b = e.target.closest("[data-sd]"); if (!b) return;
    if (b.dataset.sd === "move") { const p = loadBalPref(); p.pos = p.pos === "right" ? "left" : "right"; saveBalPref(p); document.dispatchEvent(new Event("ledger-sidepos")); return; }
    if (b.dataset.sd === "open") { const n = document.querySelector('#nav [data-tab="budget"]'); if (n) n.click(); return; }
    if (b.dataset.sd === "cal-prev" || b.dataset.sd === "cal-next") { calYm = shiftYm(calYm, b.dataset.sd === "cal-prev" ? -1 : 1); renderSideBud(today); return; }
    if (b.dataset.sd === "cal-hide" || b.dataset.sd === "cal-show") { setMiniCalHidden(b.dataset.sd === "cal-hide"); renderSideBud(today); return; }
    if (b.dataset.sd === "cal-day") { document.dispatchEvent(new CustomEvent("ledger-gotodate", { detail: { date: b.dataset.date } })); return; }
    saveHide(b.dataset.sd === "hide"); renderSideBud(today);
  };
}
if (typeof document !== "undefined") {
  const again = () => { if (document.getElementById("sidebud")) renderSideBud(); };
  document.addEventListener("ledger-budget", again);
  document.addEventListener("ledger-sidepos", again);
}
