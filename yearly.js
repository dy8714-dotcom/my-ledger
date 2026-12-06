// 年次決算：年ごとの控え（yearly/{YYYY}）・按分の確認・本帳簿の年の確定（taxYears/{YYYY）・読み込みの絞り込み
import { state, col, loadEverything, loadYearly, loadAssets, loadClosings, isClosed } from "./state.js?v=0.2I26";
import { $, esc, yen, showError } from "./util.js?v=0.2I26";
import { doc, setDoc, deleteDoc, getDocs, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { buildYearly, checkYearly, confirmRecord, diffRecord, yearOf } from "./yearlycore.js?v=0.2I26";
import { computeYear, openingFor } from "./honchocore.js?v=0.2I26";
import { loadHoncho } from "./honcho.js?v=0.2I26";
import { allocStatus } from "./alloc.js?v=0.2I26";
import { makeCopy } from "./backup.js?v=0.2I26";

const FIRST = 2026;
async function loadTaxYears() {
  const snap = await getDocs(col("taxYears"));
  state.taxYears = {};
  snap.docs.forEach((d) => { state.taxYears[d.id] = { id: d.id, ...d.data() }; });
  return state.taxYears;
}
const ctxOf = (list) => ({ cfg: state.honcho, vouchers: list, accountsById: state.accountsById, partiesById: state.partiesById, assets: state.assets });
const BADGE = { none: `<span class="warnbadge">控えなし</span>`, fresh: `<span class="okbadge">控えは最新 ✓</span>`, stale: `<span class="warnbadge">控えが古い（仕訳が変わりました）</span>` };

export async function renderYearly() {
  const y = (state.yr = state.yr || { year: Math.max(FIRST, new Date().getFullYear() - 1) });
  $("view").innerHTML = `<div class="placeholder">年次決算を読み込んでいます…（全期間の仕訳を読みます）</div>`;
  let list;
  try {
    await Promise.all([loadYearly(), loadTaxYears(), loadClosings(), state.honcho ? null : loadHoncho(), state.assets && state.assets.length ? null : loadAssets()]);
    list = await loadEverything();
  } catch (err) { showError("年次決算の読み込みに失敗しました：" + (err.code || err.message)); return; }
  if (state.tab !== "yearly") return;
  const now = new Date().getFullYear();
  const years = []; for (let k = FIRST; k <= now; k++) years.push(k);
  const Y = y.year, snap = (state.yearly || {})[Y], chk = checkYearly(snap, Y, list);
  const ctx = ctxOf(list), res = computeYear(Y, ctx), nextOpen = openingFor(Y + 1, ctx);
  const tx = (state.taxYears || {})[Y], diffs = tx ? diffRecord(tx, res, nextOpen) : [];
  // 按分：その年の12か月（締め切っていない将来の月は見ない）
  const todoMonths = [];
  for (let m = 1; m <= 12; m++) {
    if (Y === now && m > new Date().getMonth() + 1) break;
    const st = allocStatus(list, `${String(Y).slice(2)}.${m}`);
    if (!st.ok) todoMonths.push({ m, todo: st.todo });
  }
  // 最後の締め（控えの作成・年の確定）は、1〜12月の月次決算がすべて「締め済み」のときだけ
  const mKeys = Array.from({ length: 12 }, (_, i) => `${String(Y).slice(2)}.${i + 1}`);
  const openMonths = mKeys.filter((m) => !isClosed(m));
  const allClosed = openMonths.length === 0;
  const gapOk = res.gap === 0 && res.totalDr === res.totalCr;
  const cfg = state.yearlyCfg || {}, baseY = now - 2, baseSnap = (state.yearly || {})[baseY];
  const canNarrow = !!(baseSnap && baseSnap.status === "ok" && checkYearly(baseSnap, baseY, list).state === "fresh");
  const cnt = list.filter((v) => yearOf(v) === Y).length;
  $("view").innerHTML = `
    <div class="monthbar">
      <h2 style="min-width:120px">年次決算</h2>
      <select id="yr-year">${years.map((k) => `<option value="${k}"${k === Y ? " selected" : ""}>${k}年</option>`).join("")}</select>
      <span class="note">${Y}年の仕訳 ${cnt}件</span>
    </div>
    <div class="card" style="margin:10px 0;padding:12px">
      <h3>月次決算の締め（${Y}年）</h3>
      <p>${mKeys.map((m, i) => `<span class="${isClosed(m) ? "okbadge" : "warnbadge"}" style="margin-right:4px">${i + 1}月 ${isClosed(m) ? "締め済み" : "未締め"}</span>`).join("")}</p>
      ${allClosed ? `<p class="note">12か月すべて締め済みです。②の控えの作成と、③の年の確定ができます。</p>` : `<p class="note">未締めの月があるので、②と③の最後の操作はまだできません。途中の確認は、いつでも見られます。</p>`}
    </div>
    <div class="card" style="margin:10px 0;padding:12px">
      <h3>① 按分の確認（${Y}年の各月）</h3>
      ${todoMonths.length ? `<div class="warnbadge">未確認・要やり直しの月があります</div><ul>${todoMonths.map((t) => `<li>${t.m}月：${t.todo.map(esc).join(" ／ ")}</li>`).join("")}</ul><div class="note">「月末」→ 按分で作り直してから、ここへ戻ってください。</div>` : `<span class="okbadge">全月、按分は済んでいます ✓</span>`}
    </div>
    <div class="card" style="margin:10px 0;padding:12px">
      <h3>② 年次の控え（年末残高・月別と事業/生活別の合計）</h3>
      <p>${BADGE[chk.state]} ${snap ? `<span class="note">作成：${esc(snap.builtAtText || "")}　仕訳 ${snap.n}件</span>` : ""}</p>
      <p class="note">${Y}年末の全科目の残高と、月別・科目別の借方貸方の合計を、1つの記録にして残します。来年以降、古い年の仕訳を毎回読まなくても済むようにするためのものです。仕訳そのものは変わりません。</p>
      <button type="button" id="yr-build" class="primary"${allClosed ? "" : " disabled"}>${snap ? "作り直す（先に自動で控えを作ります）" : "控えを作る"}</button>
    </div>
    <div class="card" style="margin:10px 0;padding:12px">
      <h3>③ 本帳簿の年の確定</h3>
      <p>事業所得（暫定） <b>¥${yen(res.net)}</b>　${gapOk ? `<span class="okbadge">貸借一致 ✓</span>` : `<span class="warnbadge">貸借が合っていません</span>`}</p>
      <p class="note">翌年へ繰り越す額：${Object.entries(nextOpen).map(([k, v]) => `${esc(k)} ¥${yen(v)}`).join("　／　") || "なし"}</p>
      ${tx ? `<p><span class="okbadge">確定済み（${esc(tx.confirmedAtText || "")}）</span> 所得 ¥${yen(tx.net)}</p>${diffs.length ? `<div class="warnbadge">確定のあとに数字が動いています</div><ul>${diffs.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>` : `<p class="note">確定時と同じ数字です。</p>`}` : `<p class="note">まだ確定していません。申告書へ入力し終えたら確定します（確定しても仕訳は変わりません。あとで数字が動いたときに気づくための記録です）。</p>`}
      <button type="button" id="yr-confirm" class="primary"${allClosed ? "" : " disabled"}>${tx ? "確定し直す" : "この年を確定する"}</button>
      ${tx ? `<button type="button" id="yr-unconfirm">確定を解除</button>` : ""}
      ${todoMonths.length || !gapOk ? `<div class="note">※ 按分や貸借に問題があるときは、確定の前に確認します。</div>` : ""}
      ${allClosed ? "" : `<div class="note">未締めの月：${openMonths.map((m) => m.split(".")[1] + "月").join("、")}</div>`}
    </div>
    <div class="card" style="margin:10px 0;padding:12px">
      <h3>④ 読み込みの絞り込み</h3>
      <p>いま：${state.narrowInfo ? `<span class="okbadge">絞り込み中（${state.narrowInfo.from}年以降＋${state.narrowInfo.base}年末の繰越）</span>` : `<span class="note">全期間を読んでいます</span>`}</p>
      <p class="note">入にすると、アプリ起動時に「前年と今年」の仕訳だけを読み、それより前は ${baseY}年末の控えから繰越の1本で補います。仕訳が増えても読み込みが重くならないための仕組みです。繰越の仕訳は保存されません。以前の年の損益は「元入金（期首純資産）」にまとまって表示されます。</p>
      ${canNarrow ? "" : `<p class="warnbadge">${baseY}年末の控えが無いか古いので、まだ入にできません。${baseY}年を選んで②で控えを作ってください。</p>`}
      <label><input type="checkbox" id="yr-narrow"${cfg.narrow ? " checked" : ""}${canNarrow || cfg.narrow ? "" : " disabled"}> 前年と今年だけ読む</label>
      <button type="button" id="yr-all">いまだけ全期間を読む</button>
    </div>`;
  $("yr-year").addEventListener("change", (e) => { y.year = +e.target.value; renderYearly(); });
  $("yr-build").addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try {
      if (snap) await makeCopy(`年次の控えの作り直し ${Y}`);
      const d = buildYearly(Y, list);
      await setDoc(doc(col("yearly"), String(Y)), { ...d, status: "ok", builtAt: serverTimestamp(), builtAtText: new Date().toLocaleString("ja-JP") });
      state.allVouchers = null; await renderYearly();
    } catch (err) { b.disabled = false; showError("作れませんでした：" + (err.code || err.message)); }
  });
  $("yr-confirm").addEventListener("click", async (e) => {
    if ((todoMonths.length || !gapOk) && !confirm("按分や貸借に問題が残っています。それでも確定しますか？")) return;
    const b = e.currentTarget; b.disabled = true;
    try {
      const rec = confirmRecord(Y, res, nextOpen);
      await setDoc(doc(col("taxYears"), String(Y)), { ...rec, confirmedAt: serverTimestamp(), confirmedAtText: new Date().toLocaleString("ja-JP") });
      await renderYearly();
    } catch (err) { b.disabled = false; showError("確定できませんでした：" + (err.code || err.message)); }
  });
  const un = $("yr-unconfirm");
  if (un) un.addEventListener("click", async () => {
    if (!confirm(`${Y}年の確定を解除します。よろしいですか？`)) return;
    try { await deleteDoc(doc(col("taxYears"), String(Y))); await renderYearly(); } catch (err) { showError("解除できませんでした：" + (err.code || err.message)); }
  });
  $("yr-narrow").addEventListener("change", async (e) => {
    try {
      await setDoc(doc(col("meta"), "yearlyCfg"), { narrow: e.target.checked, updatedAt: Date.now() }, { merge: true });
      state.yearlyCfg = { ...(state.yearlyCfg || {}), narrow: e.target.checked }; state.allVouchers = null;
      await renderYearly();
    } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); }
  });
  $("yr-all").addEventListener("click", () => { state.loadAllOverride = true; state.allVouchers = null; renderYearly(); });
}
