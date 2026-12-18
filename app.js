// マイ帳簿サイト（ログインと、メニューの切り替え）
import { GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { auth, state, loadAll, loadVouchers } from "./state.js?v=0.2I38";
import { $, esc, showError } from "./util.js?v=0.2I38";
import { renderSettings } from "./settings.js?v=0.2I38";
import { renderEntry, holdEntryForm } from "./entry.js?v=0.2I38";
import { renderSales } from "./salesbook.js?v=0.2I38";
import { renderTrial } from "./trial.js?v=0.2I38";
import { renderLedger } from "./ledger.js?v=0.2I38";
import { renderBS, renderPL } from "./statements.js?v=0.2I38";
import { renderCF } from "./cashflow.js?v=0.2I38";
import { renderAnnual } from "./annual.js?v=0.2I38";
import { renderBreakdown, refreshHeaderCheck } from "./breakdown.js?v=0.2I38";
import { renderMonthEnd } from "./monthend.js?v=0.2I38";
import { renderSalary } from "./salary.js?v=0.2I38";
import { renderHoncho } from "./honcho.js?v=0.2I38";
import { renderYearly } from "./yearly.js?v=0.2I38";
import { openLinks } from "./links.js?v=0.2I38";
import { renderGraph } from "./graph.js?v=0.2I38";
import { renderPayments } from "./payments.js?v=0.2I38";
import { renderWeek } from "./week.js?v=0.2I38";
import { renderBudget } from "./budget.js?v=0.2I38";
import { renderBackupBanner } from "./backup.js?v=0.2I38";
import "./print.js?v=0.2I38";

$("btn-login").addEventListener("click", async () => {
  showError("");
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (err) {
    showError("ログインに失敗しました：" + err.code);
  }
});
$("btn-logout").addEventListener("click", () => signOut(auth));
$("btn-links").addEventListener("click", () => openLinks(false));
// スマホで PC の画面（横幅1100px）に切り替える。端末に覚えさせて、読み込み直す
const viewIsPc = () => { try { return localStorage.getItem("ledger.viewMode") === "pc"; } catch (e) { return false; } };
$("btn-view").textContent = viewIsPc() ? "スマホ表示に戻す" : "PC表示にする";
$("btn-view").addEventListener("click", () => {
  try { localStorage.setItem("ledger.viewMode", viewIsPc() ? "phone" : "pc"); } catch (e) { /* 保存できなければ切り替わらない */ }
  location.reload();
});

onAuthStateChanged(auth, async (user) => {
  state.user = user;
  $("logged-out").hidden = !!user;
  $("nav").hidden = !user;
  $("view").hidden = !user;
  $("btn-logout").hidden = !user;
  $("btn-links").hidden = !user;
  $("user-email").textContent = user ? user.email : "";
  if (!user) { renderBackupBanner(); return; }
  try {
    await loadAll();
    await loadVouchers();
    render();
    renderBackupBanner();
  } catch (err) {
    showError("データの読み込みに失敗しました：" + err.code);
  }
});

$("hdr-check").addEventListener("click", () => { if (state.user) document.querySelector('#nav [data-tab="breakdown"]').click(); });

$("nav").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (!b) return;
  showError("");
  if (state.tab === "entry") holdEntryForm(); // 記帳の入力途中の内容を、戻ってきたときのために覚える
  if (b.dataset.tab !== "ledger" && state.lg) state.lg.backTo = null; // 残高合わせへの戻るボタンは、元帳を離れたら消す
  state.tab = b.dataset.tab;
  render();
});

function render() {
  document.querySelectorAll("#nav button").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === state.tab));
  const fn = { entry: renderEntry, sales: renderSales, trial: renderTrial, bs: renderBS, pl: renderPL, cf: renderCF, annual: renderAnnual, week: renderWeek, breakdown: renderBreakdown, ledger: renderLedger, monthend: renderMonthEnd, salary: renderSalary, honcho: renderHoncho, yearly: renderYearly, graph: renderGraph, payments: renderPayments, budget: renderBudget, settings: renderSettings }[state.tab];
  if (fn) {
    refreshHeaderCheck();
    return Promise.resolve(fn()).then(() => refreshHeaderCheck(), () => {});
  }
  const names = { trial: "試算表", ledger: "元帳・検索" };
  $("view").innerHTML =
    `<div class="placeholder">「${esc(names[state.tab])}」は、このあとの手順で作ります。</div>`;
}
