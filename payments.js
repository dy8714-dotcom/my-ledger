// 支払い関係タブ：借入金（返済表・シミュレーション）／未払費用／買掛金
// 借入は meta/loans = { items:[{id,name,accId,monthly,count,principal,startMonth,deduct,overrides,note}] }。利息は扱わない
import { askPost } from "./confirm.js?v=0.2I73";
import { isBizExpense, newShoNo } from "./shoken.js?v=0.2I73";
import { state, col, db, loadAllVouchers, loadVouchers, fetchMonthVouchers } from "./state.js?v=0.2I73";
import { $, esc, yen, ymd, hk, monthOf, openModal, closeModal, showError } from "./util.js?v=0.2I73";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { mIdx, mKey } from "./monthorder.js?v=0.2I73";
import { loanPrincipal, loanSchedule, balanceAfter, endMonth, activeLoans, loanRows, simulate, accruedRows, liabilityBalance } from "./loancore.js?v=0.2I73";
import { reloadBnpl } from "./bnpl.js?v=0.2I73";
import { accrualOpts, payeeName, mdOf } from "./accrual.js?v=0.2I73";
import { loanItems, accruedItems, dueState, buildPayLines, addDays } from "./paycore.js?v=0.2I73";
import { isClosed } from "./state.js?v=0.2I73";
import { updateDoc, deleteField } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { writeBatch } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

let PT = "loan", ALL = false, PAID = false;
const LOAN_NOS = [44, 45, 46, 47];
const accByNo = (no) => state.accounts.find((a) => a.no === no);
const rid = () => "ln_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

export async function loadLoans(force) {
  if (state.loans && !force) return state.loans;
  const s = await getDoc(doc(col("meta"), "loans"));
  state.loans = s.exists() ? (s.data().items || []) : [];
  return state.loans;
}
async function saveLoans(items) { await setDoc(doc(col("meta"), "loans"), { items, updatedAt: serverTimestamp() }); state.loans = items; }

const tabs = () => `<div class="actions" style="justify-content:flex-start"><button type="button" class="primary" id="pay-bulk">まとめて支払う</button></div><div id="pay-warn"></div><div class="subtabs"><button type="button" data-pt="loan" class="${PT === "loan" ? "active" : ""}">借入金</button><button type="button" data-pt="accrued" class="${PT === "accrued" ? "active" : ""}">未払費用</button><button type="button" data-pt="payable" class="${PT === "payable" ? "active" : ""}">買掛金</button></div>`;

export function openPayments(tab) { PT = tab || PT; const b = document.querySelector('#nav [data-tab="payments"]'); if (b) b.click(); }

// 3日以内に払うもの、期限を過ぎたもの、期限が入っていないものの注意（支払いページの上に出す）
async function warnHtml() {
  const today = ymd(new Date()), now = monthOf(today);
  const all = await loadAllVouchers(), opts = accrualOpts();
  const ls = loanItems(state.loans || [], all, now, today).filter((x) => !x.paid && dueState(x.due, today) !== "ok");
  const ac = accruedItems(all, accByNo(41).id, "accrued", opts, payeeName).filter((x) => !x.payVia);
  const pa = accruedItems(all, accByNo(40).id, "payable", opts, payeeName).filter((x) => !x.payVia && x.due);
  const hit = [...ls, ...ac, ...pa].map((x) => ({ x, st: dueState(x.due, today) })).filter((o) => o.st !== "ok");
  if (!hit.length) return "";
  const lab = { over: "期限を過ぎています", soon: "もうすぐ（3日以内）", none: "期限が入っていません" };
  return `<div class="askbox"><p><strong>⚠ 支払いの注意</strong></p><ul>${hit.map((o) => `<li>${esc(lab[o.st])}：${esc(o.x.label)} ${yen(o.x.amount)}円${o.x.due ? "（" + esc(mdOf(o.x.due)) + "）" : ""}</li>`).join("")}</ul></div>`;
}

export async function renderPayments() {
  const host = $("view");
  host.innerHTML = `${tabs()}<div id="pay-body"><p class="note">読み込み中…</p></div>`;
  host.querySelectorAll("button[data-pt]").forEach((b) => b.addEventListener("click", () => { PT = b.dataset.pt; renderPayments(); }));
  try { await loadLoans(); await reloadBnpl(); } catch (err) { $("pay-body").innerHTML = ""; showError("読み込めませんでした：" + (err.code || err.message)); return; }
  $("pay-bulk").addEventListener("click", () => bulkPay(null, () => renderPayments()));
  warnHtml().then((h) => { const w = $("pay-warn"); if (w) w.innerHTML = h; }).catch((e) => console.error(e));
  if (PT === "loan") return renderLoans($("pay-body"));
  return renderAccrued($("pay-body"), PT === "accrued" ? 41 : 40);
}

function renderLoans(body) {
  const now = monthOf(ymd(new Date())), prev = mKey(mIdx(now) - 1);
  const loans = state.loans || [], act = activeLoans(loans, now);
  const bal = act.reduce((s, l) => s + balanceAfter(l, prev), 0);
  const thisPay = act.reduce((s, l) => s + (loanSchedule(l).find((r) => r.month === now) || { pay: 0 }).pay, 0);
  const ends = act.map(endMonth).filter(Boolean).sort((a, b) => mIdx(a) - mIdx(b)), last = ends[ends.length - 1];
  const yr = now.split(".")[0];
  const yearPay = act.reduce((s, l) => s + loanSchedule(l).filter((r) => r.month.split(".")[0] === yr).reduce((t, r) => t + r.pay, 0), 0);
  const nm = (n) => { const a = accByNo(n); return a ? `${n} ${hk(a.name)}` : String(n); };
  const rows = loanRows(act, now, ALL && last ? mIdx(last) - mIdx(now) + 1 : 12);
  body.innerHTML = `<section class="panel"><div class="gcards">
      <div class="gcard"><span class="note">現在の残高</span><strong>${yen(bal)}円</strong></div>
      <div class="gcard"><span class="note">今月（${esc(now)}）の返済額</span><strong>${yen(thisPay)}円</strong></div>
      <div class="gcard"><span class="note">完済の見込み</span><strong>${last ? esc(last) : "—"}</strong></div>
      <div class="gcard"><span class="note">今年の返済額（予定）</span><strong>${yen(yearPay)}円</strong></div></div>
    <h3><span class="bar"></span>今月の返済（払ったら「払済」になります）</h3>
    <div id="ln-due"><p class="note">読み込み中…</p></div>
    <h3><span class="bar"></span>借入先ごと</h3>
    <div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>借入先</th><th>科目</th><th class="amt">残高</th><th class="amt">毎月</th><th class="amt">年利</th><th class="amt">残回数</th><th>完済</th><th>給与から引く</th><th></th></tr></thead><tbody>
    ${act.map((l) => { const sc = loanSchedule(l), left = sc.filter((r) => mIdx(r.month) >= mIdx(now)).length;
      return `<tr><td>${esc(l.name)}</td><td>${esc(nm((state.accountsById[l.accId] || {}).no || ""))}</td><td class="amt">${yen(balanceAfter(l, prev))}</td><td class="amt">${yen(l.monthly)}</td><td class="amt">${Number(l.rate) ? esc(l.rate) + "%" : "なし"}</td><td class="amt">${left}</td><td>${endMonth(l) ? esc(endMonth(l)) : "完済しません"}</td><td><input type="checkbox" data-dd="${esc(l.id)}"${l.deduct ? " checked" : ""} aria-label="給与から引く"></td><td><button type="button" class="sub" data-ed="${esc(l.id)}">編集</button></td></tr>`; }).join("") || `<tr><td colspan="9" class="note">返済中の借入はありません。「借入を追加」から登録できます。</td></tr>`}
    <tr><td><strong>合計</strong></td><td></td><td class="amt"><strong>${yen(bal)}</strong></td><td class="amt"><strong>${yen(act.reduce((s, l) => s + (Number(l.monthly) || 0), 0))}</strong></td><td></td><td></td><td></td><td></td><td></td></tr></tbody></table></div>
    <div class="actions" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="primary" id="ln-add">借入を追加</button><button type="button" class="sub" id="ln-sim">返済シミュレーション</button></div>
    <p class="note">残高は予定表（利息があれば、月初の残高×年利÷12を足して、返済額を引く）から計算します。返済額は元本と利息の合計です。完済した借入は自動で一覧から外れます。「給与から引く」にチェックした借入の今月分の合計が、給与シミュレーションの「給与から引く額」に入ります。</p></section>
    <section class="panel"><h3><span class="bar"></span>返済表（月別）</h3>
    <div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>月</th>${act.map((l) => `<th class="amt">${esc(l.name)}</th>`).join("")}<th class="amt">月合計</th><th class="amt">うち利息</th><th class="amt">残高</th></tr></thead><tbody>
    ${rows.map((r) => `<tr${r.month === now ? ' class="touched"' : ""}><td>${esc(r.month)}</td>${act.map((l) => `<td class="amt">${r.pays[l.id] ? yen(r.pays[l.id]) : `<span class="muted">0</span>`}</td>`).join("")}<td class="amt">${yen(r.total)}</td><td class="amt">${r.interest ? yen(r.interest) : `<span class="muted">0</span>`}</td><td class="amt">${yen(r.balance)}</td></tr>`).join("")}</tbody></table></div>
    <div class="actions" style="justify-content:flex-start"><button type="button" class="sub" id="ln-all">${ALL ? "12か月だけ表示" : "完済まで全部表示"}</button></div></section>`;
  loadAllVouchers().then((all) => {
    const today = ymd(new Date()), items = loanItems(loans, all, now, today), host = $("ln-due");
    if (!host) return;
    const st = { over: `<span class="chip late">期限を過ぎています</span>`, soon: `<span class="chip">もうすぐ</span>`, ok: "", none: "" };
    host.innerHTML = `<div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>借入先</th><th>月</th><th class="amt">返済額</th><th class="amt">うち利息</th><th>払う日</th><th>状態</th><th></th></tr></thead><tbody>
      ${items.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.month)}</td><td class="amt">${yen(x.amount)}</td><td class="amt">${x.interest ? yen(x.interest) : `<span class="muted">0</span>`}</td><td>${esc(mdOf(x.due))}</td><td>${x.paid ? `<span class="chip biz">払済 ${esc(mdOf(x.paidDate))}</span>` : st[dueState(x.due, today)] || `<span class="chip late">未払い</span>`}</td><td>${x.paid ? "" : `<button type="button" class="sub" data-pay1="${esc(x.key)}">支払う</button>`}</td></tr>`).join("") || `<tr><td colspan="7" class="note">今月の返済はありません。</td></tr>`}</tbody></table></div>
      <div class="actions" style="justify-content:flex-start"><button type="button" class="primary" id="ln-bulk">まとめて支払う</button></div>`;
    $("ln-bulk").addEventListener("click", () => bulkPay("loan", () => renderPayments()));
    host.querySelectorAll("button[data-pay1]").forEach((b) => b.addEventListener("click", () => bulkPay(null, () => renderPayments(), (it) => it.key === b.dataset.pay1)));
  }).catch((e) => console.error(e));
  $("ln-all").addEventListener("click", () => { ALL = !ALL; renderLoans(body); });
  $("ln-add").addEventListener("click", () => loanForm(null, body));
  $("ln-sim").addEventListener("click", () => simForm(body));
  body.querySelectorAll("button[data-ed]").forEach((b) => b.addEventListener("click", () => loanForm(loans.find((l) => l.id === b.dataset.ed), body)));
  body.querySelectorAll("input[data-dd]").forEach((c) => c.addEventListener("change", async () => {
    const next = loans.map((l) => (l.id === c.dataset.dd ? { ...l, deduct: c.checked } : l));
    try { await saveLoans(next); renderLoans(body); } catch (err) { c.checked = !c.checked; showError("保存できませんでした：" + (err.code || err.message)); }
  }));
}

const ovText = (o) => Object.keys(o || {}).sort((a, b) => mIdx(a) - mIdx(b)).map((k) => `${k}=${o[k]}`).join("、");
function parseOv(t) {
  const o = {};
  for (const part of String(t || "").split(/[、,\n]/).map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^(\d{2})\.(\d{1,2})\s*[=＝:：]\s*(\d+)$/);
    if (!m || +m[2] < 1 || +m[2] > 12) return { error: `「${part}」は「27.1=5000」の形で入れてください。` };
    o[`${+m[1]}.${+m[2]}`] = Number(m[3]);
  }
  return { o };
}
function loanForm(l, body, isNew) {
  const edit = !!l && !isNew;
  const e = l || { id: rid(), name: "", accId: (accByNo(45) || {}).id, monthly: "", count: "", principal: "", rate: "", firstPay: "", startMonth: mKey(mIdx(monthOf(ymd(new Date())))), deduct: true, overrides: {}, note: "" };
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>${edit ? "借入を直す" : "借入を追加"}</h2>
    <div class="fgrid">
      <label>借入先<input type="text" id="lf-name" value="${esc(e.name)}" placeholder="例：住信SBI"></label>
      <label>科目<select id="lf-acc">${LOAN_NOS.map(accByNo).filter(Boolean).map((a) => `<option value="${esc(a.id)}"${a.id === e.accId ? " selected" : ""}>${a.no} ${esc(hk(a.name))}</option>`).join("")}</select></label>
      <label>毎月の返済額（円）<input type="text" inputmode="numeric" id="lf-mo" value="${esc(e.monthly)}"></label>
      <label>残りの回数<input type="text" inputmode="numeric" id="lf-cnt" value="${esc(e.count)}"></label>
      <label>残高（円）<input type="text" inputmode="numeric" id="lf-pr" value="${esc(e.principal || "")}" placeholder="空なら 毎月×回数"></label>
      <label>最初の返済の月（例：26.12）<input type="text" id="lf-st" value="${esc(e.startMonth)}"></label>
      <label>年利（％。利息なしは空）<input type="text" inputmode="decimal" id="lf-rate" value="${esc(e.rate || "")}" placeholder="例：3.5"></label>
      <label>最初の月だけの額（任意）<input type="text" inputmode="numeric" id="lf-fp" value="${esc(e.firstPay || "")}" placeholder="例：50000"></label>
      <label>毎月の支払日（日。空なら月末）<input type="text" inputmode="numeric" id="lf-pd" value="${esc(e.payDay || "")}" placeholder="例：25"></label>
    </div>
    <p class="note">返済額は元本と利息の合計です。最後の月は、残りだけを払う形になります。「最初だけ多く」「最後に残りをまとめて」などは、最初の月だけの額・月ごとに変える額で表せます。</p>
    <label><input type="checkbox" id="lf-dd"${e.deduct ? " checked" : ""}> 給与から引く（給与シミュレーションに入れる）</label>
    <label style="display:block;margin-top:8px">月ごとに変える額（任意。例：27.1=5000、27.2=0）<input type="text" id="lf-ov" value="${esc(ovText(e.overrides))}" style="width:100%"></label>
    <label style="display:block;margin-top:8px">メモ<input type="text" id="lf-note" value="${esc(e.note || "")}" style="width:100%"></label>
    <p id="lf-msg" class="note"></p>
    <div class="actions">${edit ? `<button type="button" class="danger" id="lf-del">削除</button>` : ""}<span style="flex:1"></span><button type="button" class="sub" id="lf-x">閉じる</button><button type="button" class="primary" id="lf-ok">保存</button></div></div>`);
  $("lf-x").addEventListener("click", closeModal);
  const num = (id) => { const v = $(id).value.replace(/[^0-9]/g, ""); return v === "" ? "" : Number(v); };
  $("lf-ok").addEventListener("click", async () => {
    const name = $("lf-name").value.trim(), mo = num("lf-mo"), cnt = num("lf-cnt"), pr = num("lf-pr"), st = $("lf-st").value.trim();
    const ov = parseOv($("lf-ov").value);
    const msg = (t) => { $("lf-msg").textContent = t; };
    if (!name) return msg("借入先の名前を入れてください。");
    if (!mo) return msg("毎月の返済額を入れてください。");
    if (!pr && !cnt) return msg("残りの回数か、残高のどちらかを入れてください。");
    if (!/^\d{2}\.\d{1,2}$/.test(st) || +st.split(".")[1] < 1 || +st.split(".")[1] > 12) return msg("最初の返済の月は「26.12」の形で入れてください。");
    if (ov.error) return msg(ov.error);
    const rate = Number($("lf-rate").value.replace(/[^0-9.]/g, "")) || 0, fp = num("lf-fp");
    const item = { id: e.id, name, accId: $("lf-acc").value, monthly: mo, count: cnt || "", principal: pr || "", rate: rate || "", firstPay: fp || "", payDay: Math.min(31, num("lf-pd")) || "", trackFrom: e.trackFrom || (mIdx(st) > mIdx(monthOf(ymd(new Date()))) ? st : monthOf(ymd(new Date()))), startMonth: st, deduct: $("lf-dd").checked, overrides: ov.o, note: $("lf-note").value.trim() };
    const items = edit ? (state.loans || []).map((x) => (x.id === e.id ? item : x)) : [...(state.loans || []), item];
    try { await saveLoans(items); closeModal(); renderLoans(body); } catch (err) { msg("保存できませんでした：" + (err.code || err.message)); }
  });
  const del = $("lf-del");
  if (del) del.addEventListener("click", async () => {
    if (!window.confirm(`「${e.name}」を削除します。帳簿の仕訳は消えません。よろしいですか？`)) return;
    try { await saveLoans((state.loans || []).filter((x) => x.id !== e.id)); closeModal(); renderLoans(body); } catch (err) { $("lf-msg").textContent = "削除できませんでした：" + (err.code || err.message); }
  });
}

function simForm(body) {
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>返済シミュレーション</h2>
    <p class="note">借りた額と、毎月の返済額（または回数）、年利から、いつ完済するか、利息がいくらになるかを出します。</p>
    <div class="fgrid">
      <label>借りる額（円）<input type="text" inputmode="numeric" id="sf-pr" value="1000000"></label>
      <label>毎月の返済額（円）<input type="text" inputmode="numeric" id="sf-mo" value=""></label>
      <label>または 回数<input type="text" inputmode="numeric" id="sf-cnt" value="24"></label>
      <label>最初の返済の月<input type="text" id="sf-st" value="${esc(mKey(mIdx(monthOf(ymd(new Date()))) + 1))}"></label>
      <label>年利（％。利息なしは空）<input type="text" inputmode="decimal" id="sf-rate" value=""></label>
      <label>最初の月だけの額（任意）<input type="text" inputmode="numeric" id="sf-fp" value=""></label>
    </div><div id="sf-out"></div>
    <div class="actions"><button type="button" class="sub" id="sf-x">閉じる</button><button type="button" class="primary" id="sf-reg">この条件で借入に登録</button></div></div>`);
  const val = (id) => Number($(id).value.replace(/[^0-9]/g, "")) || 0;
  const run = () => {
    const r = simulate({ principal: val("sf-pr"), monthly: val("sf-mo"), count: val("sf-cnt"), start: $("sf-st").value.trim(), rate: Number($("sf-rate").value.replace(/[^0-9.]/g, "")) || 0, firstPay: val("sf-fp") });
    $("sf-out").innerHTML = r.months ? `<p>毎月 <strong>${yen(r.monthly)}円</strong>、<strong>${r.months}回</strong>で、<strong>${r.end ? esc(r.end) : "（完済しません。返済額が利息以下です）"}</strong>${r.end ? " に完済します" : ""}。総返済額 <strong>${yen(r.totalPaid)}円</strong>（うち利息 ${yen(r.totalInterest)}円）</p>
      <div class="tablewrap" style="max-height:30vh;overflow:auto"><table class="tbl" style="min-width:0"><thead><tr><th>月</th><th class="amt">返済</th><th class="amt">うち利息</th><th class="amt">残高</th></tr></thead><tbody>${r.schedule.map((x) => `<tr><td>${esc(x.month)}</td><td class="amt">${yen(x.pay)}</td><td class="amt">${yen(x.interest)}</td><td class="amt">${yen(x.balance)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="note">借りる額、返済額（または回数）、最初の月（26.12 の形）を入れてください。</p>`;
    return r;
  };
  ["sf-pr", "sf-mo", "sf-cnt", "sf-st", "sf-rate", "sf-fp"].forEach((id) => $(id).addEventListener("input", run));
  run();
  $("sf-x").addEventListener("click", closeModal);
  $("sf-reg").addEventListener("click", () => {
    const r = run(); if (!r.months) return;
    const pr = val("sf-pr"), st = $("sf-st").value.trim(), mo = r.monthly, sRate = Number($("sf-rate").value.replace(/[^0-9.]/g, "")) || 0, sFp = val("sf-fp");
    closeModal();
    loanForm({ id: rid(), name: "", accId: (accByNo(45) || {}).id, monthly: mo, count: "", principal: pr, rate: sRate || "", firstPay: sFp || "", startMonth: st, deduct: true, overrides: {}, note: "" }, body, true);
  });
}

async function renderAccrued(body, no) {
  const acc = accByNo(no);
  let all;
  try { await reloadBnpl(); all = await loadAllVouchers(); } catch (err) { body.innerHTML = ""; showError("読み込めませんでした：" + (err.code || err.message)); return; }
  const rows = accruedRows(all, acc.id, accrualOpts()), shown = PAID ? rows : rows.filter((r) => r.status !== "paid");
  const rest = rows.reduce((s, r) => s + r.amount - r.paid, 0), book = liabilityBalance(all, acc.id);
  const md = (d) => (d ? d.slice(2).replace(/-/g, "/") : "");
  const label = { unpaid: `<span class="chip late">未払い</span>`, partial: `<span class="chip">一部払い</span>`, paid: `<span class="chip biz">支払済み</span>` };
  const today = ymd(new Date()), dueLab = { over: `<span class="chip late">期限を過ぎています</span>`, soon: `<span class="chip">もうすぐ</span>`, none: `<span class="note">期限未設定</span>` };
  const partyOf = (r) => (r.partyId ? ((state.partiesById || {})[r.partyId] || {}).name || "" : "");
  body.innerHTML = `<section class="panel"><div class="gcards"><div class="gcard"><span class="note">${esc(hk(acc.name))}の残り</span><strong>${yen(rest)}円</strong></div><div class="gcard"><span class="note">未払いの件数</span><strong>${rows.filter((r) => r.status !== "paid").length}件</strong></div></div>
    ${rest === book ? `<p class="ok">✓ 帳簿の${esc(hk(acc.name))}の残高（${yen(book)}円）と、この表の残りが一致しています。貸借内訳タブにも同じ内容が出ます。</p>` : `<p class="ng">⚠ 帳簿の残高は ${yen(book)}円ですが、この表の残りは ${yen(rest)}円です（差 ${yen(book - rest)}円）。支払いの記録が不足している可能性があります。</p>`}
    <div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>払う先</th><th>どこからの分</th><th>内容</th><th class="amt">金額</th><th>発生した日</th><th>払う予定の日</th><th>支払った日</th><th class="amt">残り</th><th>状態</th><th></th></tr></thead><tbody>
    ${shown.map((r) => `<tr><td>${esc(payeeName(r))}</td><td>${esc(r.payVia ? partyOf(r) : "")}</td><td>${esc(r.memo)}</td><td class="amt">${yen(r.amount)}</td><td>${esc(md(r.date))}</td><td>${esc(md(r.due))}</td><td>${r.paidDates.length ? esc(r.paidDates.map(md).join("、")) : ""}</td><td class="amt">${yen(r.amount - r.paid)}</td><td>${label[r.status]}${r.status !== "paid" ? " " + (dueLab[dueState(r.due, today)] || "") : ""}</td><td>${r.status !== "paid" ? `<button type="button" class="sub" data-pay1="${esc(r.vid)}|${esc(r.amount)}|${esc(r.memo)}">支払う</button> <button type="button" class="sub" data-due="${esc(r.vid)}">期限</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="10" class="note">${PAID ? "記録がありません。" : "未払いはありません。"}</td></tr>`}</tbody></table></div>
    <div class="actions" style="justify-content:flex-start;flex-wrap:wrap"><button type="button" class="primary" id="ac-bulk">まとめて支払う</button><button type="button" class="sub" id="ac-all">${PAID ? "未払いだけ表示" : "支払済みも表示"}</button>${rest > 0 ? `<button type="button" class="sub" id="ac-clear">残り（${yen(rest)}円）を、まとめて消す</button>` : ""}</div>
    <p class="note">帳簿の仕訳から、発生（貸方）と支払い（借方）を結び付けています。まず払う先（後払い会社、なければ取引先）ごとに古い順で消し込み、払う先が合わなかった支払いは、残っている古い発生から消し込みます。記帳のとき、${no === 40 ? "買掛金" : "未払費用"}を使うと、払う予定の日をたずねます。</p></section>`;
  $("ac-all").addEventListener("click", () => { PAID = !PAID; renderAccrued(body, no); });
  $("ac-bulk").addEventListener("click", () => bulkPay(no === 40 ? "payable" : "accrued", () => renderPayments()));
  body.querySelectorAll("button[data-pay1]").forEach((b) => b.addEventListener("click", () => { const [vid, amt, memo] = b.dataset.pay1.split("|"); bulkPay(null, () => renderPayments(), (it) => it.vid === vid && it.memo === memo && it.kind === (no === 40 ? "payable" : "accrued")); }));
  body.querySelectorAll("button[data-due]").forEach((b) => b.addEventListener("click", () => dueForm(b.dataset.due, rows, body, no)));
  const clr = $("ac-clear");
  if (clr) clr.addEventListener("click", () => clearForm(acc, rest, body, no));
}

// 残りを帳簿から消す（誤って残っている残高の整理）。仕訳を1件作る：借方＝この科目／貸方＝選んだ相手の科目
function clearForm(acc, amount, body, no) {
  const counters = state.accounts.filter((a) => !a.hidden && !a.name.startsWith("（") && a.no !== acc.no && [20, 49, 99].includes(a.no));
  openModal(`<div class="dialog" role="dialog" aria-modal="true"><h2>${esc(hk(acc.name))}の残りを消す</h2>
    <p>${esc(hk(acc.name))}の残り <strong>${yen(amount)}円</strong> を、帳簿から消します。誤って残っている残高の整理に使います。</p>
    <p class="note">仕訳を1件作ります（借方：${esc(acc.no + " " + hk(acc.name))}／貸方：下で選んだ科目）。相手の科目によって、損益や元入金への影響が変わります。迷うときは、税理士さんや申告の方針と相談してから実行してください。</p>
    <label>貸方の科目<select id="cl-acc"><option value="">選んでください</option>${counters.map((a) => `<option value="${esc(a.id)}">${a.no} ${esc(hk(a.name))}</option>`).join("")}</select></label>
    <label>日付<input type="date" id="cl-date" value="${esc(ymd(new Date()))}"></label>
    <p id="cl-msg" class="note"></p>
    <div class="actions"><button type="button" class="sub" id="cl-x">やめる</button><button type="button" class="primary" id="cl-ok">プレビュー</button></div></div>`);
  $("cl-x").addEventListener("click", closeModal);
  $("cl-ok").addEventListener("click", async () => {
    const cid = $("cl-acc").value, date = $("cl-date").value;
    if (!cid) { $("cl-msg").textContent = "貸方の科目を選んでください。"; return; }
    if (!date) { $("cl-msg").textContent = "日付を入れてください。"; return; }
    const month = monthOf(date);
    try {
      const list = await fetchMonthVouchers(month);
      const seq = list.reduce((m, v) => Math.max(m, v.seq || 0), 0) + 1;
      const id = "v_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const mk = (side, accId) => ({ side, accId, amount, tax: 0, memo: `${hk(acc.name)}の残りの整理`, tags: [], biz: "life" });
      const data = { month, seq, date, entryDate: ymd(new Date()), late: false, fieldId: "", partyId: "", mark: "", lines: [mk("debit", acc.id), mk("credit", cid)] };
      if (!(await askPost([data]))) return;
      const b = writeBatch(db);
      b.set(doc(col("vouchers"), id), { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      await b.commit();
      state.allVouchers = null;
      closeModal(); renderAccrued(body, no);
    } catch (err) { $("cl-msg").textContent = "作れませんでした：" + (err.code || err.message); }
  });
}

// 期限（払う予定の日）を、仕訳に入れる
function dueForm(vid, rows, body, no) {
  const r = rows.find((x) => x.vid === vid) || {};
  openModal(`<div class="dialog" role="dialog" aria-modal="true"><h2>払う予定の日を入れる</h2>
    <p>${esc(payeeName(r))}｜${esc(r.memo || "")}（${yen(r.amount)}円）</p>
    <label>払う予定の日<input type="date" id="du-d" value="${esc(r.due || "")}"></label>
    <p class="note">空にすると「期限未設定」に戻ります。</p><p id="du-msg" class="note"></p>
    <div class="actions"><button type="button" class="sub" id="du-x">やめる</button><button type="button" class="primary" id="du-ok">保存</button></div></div>`);
  $("du-x").addEventListener("click", closeModal);
  $("du-ok").addEventListener("click", async () => {
    const d = $("du-d").value;
    try { await updateDoc(doc(col("vouchers"), vid), { dueDate: d || deleteField(), updatedAt: serverTimestamp() });
      const lv = (state.allVouchers || []).find((v) => v.id === vid); if (lv) { if (d) lv.dueDate = d; else delete lv.dueDate; }
      closeModal(); renderAccrued(body, no); }
    catch (err) { $("du-msg").textContent = "保存できませんでした：" + (err.code || err.message); }
  });
}

// まとめて支払う：選んだ借入の返済・未払費用・買掛金を、1枚の複合仕訳にする（貸方＝払う口座の合計）
// 流れ：①選ぶ → ②仕訳のプレビュー（まだ保存しない）→ ③保存。払う口座は、前回払った口座をそのまま初期値にする（meta/payPrefs）
async function loadPayPrefs() {
  if (state.payPrefs) return state.payPrefs;
  try { const sn = await getDoc(doc(col("meta"), "payPrefs")); state.payPrefs = sn.exists() ? sn.data() : {}; } catch (e) { state.payPrefs = {}; }
  return state.payPrefs;
}
const accLab = (id) => { const a = state.accountsById[id]; return a ? `${a.no} ${hk(a.name)}` : "（不明）"; };
export async function bulkPay(kind, onDone, pre) {
  let all, prefs;
  try { all = await loadAllVouchers(); await loadLoans(); await reloadBnpl(); prefs = await loadPayPrefs(); } catch (err) { showError("読み込めませんでした：" + (err.code || err.message)); return; }
  const today = ymd(new Date()), now = monthOf(today), end = ymd(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0));
  const opts = accrualOpts();
  const items = [
    ...loanItems(state.loans || [], all, now, today).filter((x) => !x.paid),
    ...accruedItems(all, accByNo(41).id, "accrued", opts, payeeName).filter((x) => !x.payVia),
    ...accruedItems(all, accByNo(40).id, "payable", opts, payeeName).filter((x) => !x.payVia)
  ];
  const isOn = (it) => (pre ? pre(it) : (!kind || it.kind === kind) && (it.due ? it.due <= end : it.kind === "accrued" && kind === "accrued"));
  const picked = new Set(items.filter(isOn).map((x) => x.key));
  // 払う口座の初期値：選んだものの種類ごとに前回の口座、なければ最後に使った口座
  const firstKind = (items.find((x) => picked.has(x.key)) || {}).kind;
  const form = { date: today, acc: (firstKind && prefs[firstKind]) || prefs.last || "" };
  const groups = {};
  state.accounts.filter((a) => a.kind === "asset" && !a.hidden).forEach((a) => { (groups[a.category || "その他"] = groups[a.category || "その他"] || []).push(a); });
  const names = { loan: "借入金の返済", accrued: "未払費用", payable: "買掛金" };
  const sumOf = () => items.filter((x) => picked.has(x.key)).reduce((t, x) => t + x.amount, 0);

  const step1 = () => {
    const group = (k) => { const g = items.filter((x) => x.kind === k); return g.length ? `<h4>${names[k]}</h4>${g.map((x) => `<label style="display:flex;gap:8px;align-items:baseline"><input type="checkbox" data-k="${esc(x.key)}"${picked.has(x.key) ? " checked" : ""}><span style="flex:1">${esc(x.label)}${x.interest ? `（うち利息 ${yen(x.interest)}円）` : ""}</span><span class="note">${x.due ? esc(mdOf(x.due)) : "期限未設定"}</span><strong>${yen(x.amount)}円</strong></label>`).join("")}` : ""; };
    openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>まとめて支払う（1/2：選ぶ）</h2>
      ${items.length ? group("loan") + group("accrued") + group("payable") : `<p class="note">支払うものはありません。</p>`}
      <div class="fgrid"><label>支払う日<input type="date" id="bp-date" value="${esc(form.date)}"></label>
        <label>払う口座<select id="bp-acc"><option value="">選んでください</option>${Object.keys(groups).map((c) => `<optgroup label="${esc(c)}">${groups[c].map((a) => `<option value="${esc(a.id)}"${a.id === form.acc ? " selected" : ""}>${a.no} ${esc(hk(a.name))}</option>`).join("")}</optgroup>`).join("")}</select></label></div>
      <p>合計 <strong id="bp-total">0</strong>円（貸方に1行で入ります）</p>
      <p id="bp-msg" class="note"></p>
      <div class="actions"><button type="button" class="sub" id="bp-x">やめる</button><button type="button" class="primary" id="bp-next">仕訳を確認する</button></div></div>`);
    const upd = () => { $("bp-total").textContent = yen(sumOf()); };
    document.querySelectorAll("input[data-k]").forEach((c) => c.addEventListener("change", () => { if (c.checked) picked.add(c.dataset.k); else picked.delete(c.dataset.k); upd(); }));
    upd();
    $("bp-x").addEventListener("click", closeModal);
    $("bp-next").addEventListener("click", () => {
      const msg = (t) => { $("bp-msg").textContent = t; };
      form.date = $("bp-date").value; form.acc = $("bp-acc").value;
      if (!picked.size) return msg("支払うものを選んでください。");
      if (!form.date) return msg("支払う日を入れてください。");
      if (!form.acc) return msg("払う口座を選んでください。");
      if (isClosed(monthOf(form.date))) return msg(`${monthOf(form.date)}月度は締め済みです。日付を変えるか、月次締めを解除してください。`);
      const ia = accByNo(79);
      if (items.some((x) => picked.has(x.key) && x.interest > 0) && !ia) return msg("支払利息の科目が見つかりません。");
      step2();
    });
  };

  const step2 = () => {
    const sel = items.filter((x) => picked.has(x.key)), ia = accByNo(79);
    const { lines, payLinks, total } = buildPayLines(sel, form.acc, ia && ia.id);
    const dr = lines.filter((l) => l.side === "debit"), cr = lines.filter((l) => l.side === "credit");
    const month = monthOf(form.date);
    const eff = sel.map((x) => x.kind === "loan" ? `${x.name}：${x.month}分を払済に（返済後の残高 ${yen(balanceAfter(x.loan, x.month))}円）` : `${x.label}：払済に（${yen(x.amount)}円）`);
    openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>まとめて支払う（2/2：仕訳の確認）</h2>
      <p>この内容で仕訳を1枚作ります。<strong>まだ保存していません。</strong>（${esc(form.date)}・${esc(month)}月度）</p>
      <div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>借方</th><th class="amt">金額</th><th>貸方</th><th class="amt">金額</th></tr></thead><tbody>
      ${Array.from({ length: Math.max(dr.length, cr.length) }, (_, i) => { const d = dr[i], c = cr[i]; const cell = (l) => (l ? `${esc(accLab(l.accId))}${l.memo ? ` <span class="note">（${esc(l.memo)}）</span>` : ""}` : ""); return `<tr><td>${cell(d)}</td><td class="amt">${d ? yen(d.amount) : ""}</td><td>${cell(c)}</td><td class="amt">${c ? yen(c.amount) : ""}</td></tr>`; }).join("")}
      <tr><td><strong>借方合計</strong></td><td class="amt"><strong>${yen(total)}</strong></td><td><strong>貸方合計</strong></td><td class="amt"><strong>${yen(total)}</strong></td></tr></tbody></table></div>
      <p class="ok">✓ 借方と貸方が合っています</p>
      <p class="note">保存すると：</p><ul>${eff.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
      <p id="bp-msg" class="note"></p>
      <div class="actions"><button type="button" class="sub" id="bp-back">戻って直す</button><button type="button" class="primary" id="bp-ok">プレビュー（分野・取引先）</button></div></div>`);
    $("bp-back").addEventListener("click", step1);
    $("bp-ok").addEventListener("click", async () => {
      const msg = (t) => { $("bp-msg").textContent = t; };
      $("bp-ok").disabled = true;
      try {
        const list = await fetchMonthVouchers(month);
        const seq = list.reduce((m, v) => Math.max(m, v.seq || 0), 0) + 1;
        const id = "v_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        const data = { month, seq, date: form.date, entryDate: ymd(new Date()), late: false, fieldId: "", partyId: "", mark: "", lines };
        if (payLinks.length) data.payLinks = payLinks;
        if (!(await askPost([data]))) { $("bp-ok").disabled = false; return; }
        if (isBizExpense(data)) data.shoNo = await newShoNo(month);
        const b = writeBatch(db); b.set(doc(col("vouchers"), id), { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }); await b.commit();
        // 払う口座を覚える（種類ごと＋最後に使った口座）
        const np = { ...prefs, last: form.acc }; sel.forEach((x) => { np[x.kind] = form.acc; });
        state.payPrefs = np; setDoc(doc(col("meta"), "payPrefs"), { ...np, updatedAt: serverTimestamp() }).catch((e) => console.error("[支払い口座の記憶]", e));
        // すぐ画面に出す：読み直して、まだ入っていなければ手元の仕訳を足す
        state.allVouchers = null;
        const fresh = await loadAllVouchers();
        if (!fresh.some((v) => v.id === id)) fresh.push({ id, ...data });
        try { await loadVouchers(); } catch (e) { console.error(e); }
        closeModal(); if (onDone) await onDone();
      } catch (err) { $("bp-ok").disabled = false; msg("保存できませんでした：" + (err.code || err.message)); }
    });
  };
  step1();
}
