// 月末の残高合わせ（手順I11m）：実際の残高を入れると、差額の仕訳（種別：残高合わせ）を作る
import { allocOf } from "./subbal.js?v=0.2I69";
import { prefillPoints } from "./subcore.js?v=0.2I69";
import { state, col, db, loadAllVouchers, loadVouchers, fetchMonthVouchers, isClosed } from "./state.js?v=0.2I69";
import { $, esc, yen, hk, ymd, parseAmount, shiftMonth, monthOf, WD, openModal, closeModal, showError } from "./util.js?v=0.2I69";
import { doc, getDoc, setDoc, writeBatch, deleteField, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { prefillRows } from "./tickets.js?v=0.2I69";
import { SNAP_DEFS, normSnap, openSnapshotFor } from "./breakdown.js?v=0.2I69";
import { previewTableHtml } from "./entry.js?v=0.2I69";

const accByNo = (no) => state.accounts.find((a) => a.no === no);
export const DEFAULT_NOS = [1, 2, 21, 24];
const SNAP_KEY = { 21: "s21", 24: "s24" }; // 月末の内訳（貸借内訳）の合計と比べる科目
const lastDayOf = (m) => {
  const [y, mm] = m.split(".").map((x) => parseInt(x, 10));
  return `${2000 + y}-${String(mm).padStart(2, "0")}-${String(new Date(2000 + y, mm, 0).getDate()).padStart(2, "0")}`;
};
// 月末の残高合わせは「科目×月」で1件。月の途中の確認は「科目×日付」で1件（その日の普通の仕訳）
export const adjId = (accId, month, date) => (!date || date === lastDayOf(month) ? `adj_${accId}_${month.replace(".", "_")}` : `adj_${accId}_${date.replace(/-/g, "")}`);
const firstDayOf = (m) => lastDayOf(m).slice(0, 8) + "01";
// 確認する日付の初期値：今日。ただし、その月度の範囲に収める（12/31より後なら12/31）
export const clampDate = (today, month) => { const a = firstDayOf(month), b = lastDayOf(month); return today < a ? a : today > b ? b : today; };

let CFG = null; // { nos:[], log:{ "26.11": { accId: 実際の残高 } } }
export async function loadAdjustCfg(force) {
  if (CFG && !force) return CFG;
  const [s, l] = await Promise.all([getDoc(doc(col("meta"), "adjustSettings")), getDoc(doc(col("meta"), "adjustLog"))]);
  CFG = { nos: s.exists() && Array.isArray(s.data().nos) ? s.data().nos : null, log: l.exists() ? l.data().items || {} : {} };
  return CFG;
}
export const resetAdjustCfg = () => { CFG = null; };

// 対象の科目：設定で選んだもの。選んでいなければ、残高のある現金・預金・電子マネー（0〜19）と、商品券・ポイント
export function targetNos(all, month, cfg) {
  if (Array.isArray(cfg.nos)) return cfg.nos;
  const end = lastDayOf(month);
  const cash = state.accounts.filter((a) => !a.hidden && a.kind === "asset" && a.no >= 0 && a.no <= 19 && bookBalance(all, a.id, end) !== 0).map((a) => a.no);
  return [...cash, ...[21, 24].filter((no) => accByNo(no) && !accByNo(no).hidden)].sort((p, q) => p - q);
}

// 指定した日までの、その科目の帳簿残高（借方−貸方）。excludeId の仕訳（その月の今ある残高合わせ）は含めない
export function bookBalance(list, accId, date, excludeId) {
  let b = 0;
  list.forEach((v) => {
    if (v.deleted || v.id === excludeId || v.date > date) return;
    (v.lines || []).forEach((l) => { if (l.accId === accId) b += l.side === "debit" ? l.amount : -l.amount; });
  });
  return b;
}

// 月末の内訳（商品券・ポイント）の合計。入力がなければ null
export function snapTotal(no, month, list = state.allVouchers) {
  const key = SNAP_KEY[no]; if (!key) return null;
  const d = SNAP_DEFS.find((x) => x.key === key);
  if ((key === "s21" || key === "s24") && list) { const pr = (key === "s21" ? prefillRows : prefillPoints)(list, month); if (pr.basis) return pr.rows.map((o) => normSnap(o, d)).reduce((s, o) => s + (o.amount || 0), 0); }
  const its = (state.snapshots || []).filter((o) => o.key === key && o.month === month);
  if (!its.length) return null;
  return its.map((o) => normSnap(o, d)).reduce((s, o) => s + (o.amount || 0), 0);
}

// 差額の仕訳の中身。actual（実際）が帳簿と同じなら null
export function planAdjust(acc, book, actual) {
  const diff = actual - book;
  if (diff === 0) return null;
  const abs = Math.abs(diff), mk = (side, a, memo) => ({ side, accId: a.id, amount: abs, tax: 0, memo, tags: [], biz: "life" });
  const snap = acc.no === 21 || acc.no === 24;
  const memo = snap ? `残高合わせ（月末の内訳 ¥${yen(actual)}）` : `残高合わせ（実際 ¥${yen(actual)}）`;
  const other = accByNo(snap ? (diff > 0 ? 84 : 85) : diff > 0 ? 49 : 75);
  if (!other) return null;
  return diff > 0 ? [mk("debit", acc, memo), mk("credit", other, memo)] : [mk("debit", other, memo), mk("credit", acc, memo)];
}

// その月度の残高合わせが済んでいるか（月次締めのチェック用）。戻り値 { ok, todo:[科目名] }
export function adjustStatus(all, month, cfg) {
  const end = lastDayOf(month), todo = [];
  targetNos(all, month, cfg).forEach((no) => {
    const a = accByNo(no); if (!a || a.hidden) return;
    const book = bookBalance(all, a.id, end);
    if (SNAP_KEY[no]) {
      const st = snapTotal(no, month, all);
      if (st === null) { if (book !== 0) todo.push(`${a.no} ${hk(a.name)}（月末の内訳が未入力）`); }
      else if (st !== book) todo.push(`${a.no} ${hk(a.name)}`);
      return;
    }
    const rec = (cfg.log[month] || {})[a.id];
    if (rec === undefined) { if (book !== 0) todo.push(`${a.no} ${hk(a.name)}`); }
    else if (rec !== book) todo.push(`${a.no} ${hk(a.name)}`);
  });
  return { ok: todo.length === 0, todo };
}

const maxSeq = (list) => list.reduce((m, v) => Math.max(m, Number(v.seq) || 0), 0);
const sumSide = (L, side) => L.filter((l) => l.side === side).reduce((s, l) => s + (l.amount || 0), 0);

// 登録：差額のある科目は仕訳を作り（あれば直し）、差額なしの科目は前回の残高合わせを取り消す。入力した実際の残高は記録に残す
export async function postAdjust(rows, month, date) {
  const list = month === state.month ? state.vouchers : await fetchMonthVouchers(month);
  let seqBase = Math.max(list.maxSeqAll || 0, maxSeq(list));
  const fd = state.fields.find((f) => f.no === 68);
  const today = ymd(new Date());
  const batch = writeBatch(db);
  const msgs = [], logItems = {};
  for (const r of rows) {
    const ref = doc(col("vouchers"), adjId(r.acc.id, month, date));
    const lines = r.lines;
    if (lines) {
      const seq = r.existing ? r.existing.seq : ++seqBase;
      batch.set(ref, {
        month, seq, date, entryDate: today, late: today > date, fieldId: fd ? fd.id : "", partyId: "", mark: "", kind: "adjust", batchId: date === lastDayOf(month) ? `adj-${month}` : `adj-${date}`, accId: r.acc.id,
        lines, deleted: deleteField(), deletedAt: deleteField(), updatedAt: serverTimestamp(), ...(r.existing ? {} : { createdAt: serverTimestamp() })
      }, { merge: true });
      msgs.push(`${r.acc.no}${hk(r.acc.name)}：差額 ¥${yen(Math.abs(r.diff))}（${month}-${seq}）`);
    } else if (r.existing) {
      batch.set(ref, { deleted: true, deletedAt: Date.now(), updatedAt: serverTimestamp() }, { merge: true });
      msgs.push(`${r.acc.no}${hk(r.acc.name)}：差額なし（前回の残高合わせを取り消し）`);
    } else msgs.push(`${r.acc.no}${hk(r.acc.name)}：差額なし`);
    if (r.actual !== null && r.actual !== undefined && !SNAP_KEY[r.acc.no]) logItems[r.acc.id] = r.actual;
  }
  await batch.commit();
  if (Object.keys(logItems).length && date === lastDayOf(month)) { // 月の途中の確認は、月次締めの「済み」には数えない
    await setDoc(doc(col("meta"), "adjustLog"), { items: { [month]: logItems }, updatedAt: Date.now() }, { merge: true });
    if (CFG) CFG.log[month] = { ...(CFG.log[month] || {}), ...logItems };
  }
  state.allVouchers = null;
  await loadVouchers();
  return "登録しました。" + msgs.join("　");
}

function previewOn() { try { return localStorage.getItem("ledger.previewFirst") === "1"; } catch (e) { return false; } }

function showPreview(items, date) {
  return new Promise((resolve) => {
    const month = monthOf(date), fd = state.fields.find((f) => f.no === 68), today = ymd(new Date());
    const tables = items.map((it, i) => previewTableHtml({
      id: "preview" + i, month, seq: "自動", date, entryDate: today, late: today > date, fieldId: fd ? fd.id : "", partyId: "", mark: "", lines: it.lines
    })).join("");
    openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>プレビュー（この内容で登録します）</h2>
      <p class="note">${esc(date)}（${WD[new Date(date).getDay()]}）　${items.length}件</p>${tables}
      <div class="actions"><button type="button" class="sub" id="adv-back">戻って直す</button><button type="button" class="primary" id="adv-ok">この内容で登録</button></div></div>`);
    $("adv-back").addEventListener("click", () => { closeModal(); resolve(false); });
    $("adv-ok").addEventListener("click", () => { closeModal(); resolve(true); });
  });
}

// 画面
export async function renderAdjust(view) {
  const me = state.me, month = me.month, monthEnd = lastDayOf(month);
  if (!me.adjDate || me.adjDate < firstDayOf(month) || me.adjDate > monthEnd) me.adjDate = clampDate(ymd(new Date()), month);
  const end = me.adjDate, isME = end === monthEnd;
  view.innerHTML = `<p class="note">読み込み中…</p>`;
  let all, cfg;
  try { all = await loadAllVouchers(); cfg = await loadAdjustCfg(); }
  catch (err) { view.innerHTML = ""; showError("読み込みに失敗しました：" + (err.code || err.message)); return; }
  const nosNow = targetNos(all, month, cfg);
  const accs = nosNow.map(accByNo).filter((a) => a && !a.hidden);
  const rows = accs.map((a) => {
    const exId = adjId(a.id, month, end), existing = all.find((v) => v.id === exId && !v.deleted) || null;
    const book = bookBalance(all, a.id, end, exId);
    const snap = SNAP_KEY[a.no] ? (isME ? snapTotal(a.no, month, all) : "off") : undefined;
    const logged = isME ? (cfg.log[month] || {})[a.id] : undefined;
    return { acc: a, exId, existing, book, snap, init: snap !== undefined ? snap : logged };
  });
  const candidates = state.accounts.filter((a) => !a.hidden && ((a.kind === "asset" && a.no >= 0 && a.no <= 19) || a.no === 21 || a.no === 24)).sort((p, q) => p.no - q.no);
  view.innerHTML = `
    <div class="monthbar">
      <button type="button" class="navbtn" id="ad-prev" aria-label="前の月度">◀</button>
      <h2>${esc(month)}月度の残高合わせ</h2>
      <button type="button" class="navbtn" id="ad-next" aria-label="次の月度">▶</button>
    </div>
    <section class="panel">
      <h3><span class="bar"></span>実際の残高を入れて、差額を仕訳にする</h3>
      <div class="lgrow" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:4px 0 8px"><label>確認する日付 <input type="date" id="ad-date" value="${esc(end)}" min="${esc(firstDayOf(month))}" max="${esc(monthEnd)}"></label>
        ${isME ? `<span class="chip biz">月末：月次決算の仕訳になります</span>` : `<span class="chip">月の途中：${esc(end)}の普通の仕訳になります</span> <button type="button" class="sub" id="ad-toend">月末にする</button>`}</div>
      <div class="askbox"><p><strong>まず記帳漏れを探してください。</strong>差額の出た科目は、「元帳」で今月の仕訳を見て、漏れがないか確かめてから登録します。</p></div>
      <div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>科目</th><th class="amt">帳簿の残高</th><th class="amt">実際の残高</th><th class="amt">差額</th><th>仕訳案</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr data-i="${i}"><td>${esc(r.acc.no)} ${esc(hk(r.acc.name))} <button type="button" class="sub" data-led="${esc(r.acc.id)}">元帳</button></td>
        <td class="amt">${yen(r.book)}</td>
        <td class="amt">${allocOf(r.acc.no).length ? `<span class="note">貸借内訳の「月末の実際の残高を入れる」で行います</span>` : r.snap === "off" ? `<span class="note">月末だけ（月末の内訳と比べます）</span>` : r.snap !== undefined ? (r.snap === null ? `<span class="note">内訳が未入力</span>` : `内訳 ${yen(r.snap)}`) + ` <button type="button" class="sub" data-snap="${r.acc.no}">月末の内訳</button>` : `<input type="text" inputmode="numeric" class="amt" style="width:110px;text-align:right" data-act="${i}" value="${r.init !== undefined ? r.init : ""}" aria-label="実際の残高"> <button type="button" class="sub" data-same="${i}" title="実際の残高が、帳簿の残高と同じとき">一致</button>`}</td>
        <td class="amt" data-diff="${i}"></td><td class="note" data-plan="${i}"></td></tr>`).join("")}
      </tbody></table></div>
      <p class="note" id="ad-msg"></p>
      <div class="actions" style="justify-content:flex-start"><button type="button" class="sub" id="ad-pv">プレビュー</button><button type="button" class="primary" id="ad-save">登録</button>
        <label class="note"><input type="checkbox" id="ad-pvreq" ${previewOn() ? "checked" : ""}> 登録の前に、必ずプレビューを見る</label></div>
      <p class="note">差額の仕訳は、分野「68」・種別「残高合わせ」で、${esc(end)}の日付に入ります。${isME ? "月末の日付なので、記帳一覧の「月次決算」の帯の下に並びます。" : "月末より前の日付なので、その日の普通の仕訳として入ります（月次決算には数えません）。"}現金・預金・電子マネーは、実際が多ければ貸方「49 雑収入」、少なければ借方「75 雑費」。商品券・ポイントは、貸借内訳の月末の内訳の合計との差で、増えたら「84 商品評価益」、減ったら「85 商品評価損」です。</p>
      <details open style="margin-top:8px"><summary class="note">対象の科目を選ぶ（残高のある現金・預金・電子マネーは、初めから入ります。月次締めのチェック対象にもなります）</summary>
        <div style="padding:6px 0 0"><button type="button" class="sub" id="ad-allsel">${candidates.every((a) => nosNow.includes(a.no)) ? "すべて外す" : "すべて選ぶ"}</button></div>
        <div id="ad-cfg" style="display:flex;flex-wrap:wrap;gap:6px 14px;padding:8px 0">${candidates.map((a) => `<label><input type="checkbox" data-no="${a.no}" ${nosNow.includes(a.no) ? "checked" : ""}> ${esc(a.no)} ${esc(hk(a.name))}</label>`).join("")}</div></details>
    </section>`;
  $("ad-prev").addEventListener("click", () => { me.month = shiftMonth(month, -1); me.date = ""; me.adjDate = ""; renderAdjust(view); });
  $("ad-next").addEventListener("click", () => { me.month = shiftMonth(month, 1); me.date = ""; me.adjDate = ""; renderAdjust(view); });
  $("ad-date").addEventListener("change", (e) => { me.adjDate = e.target.value || ""; renderAdjust(view); });
  if ($("ad-toend")) $("ad-toend").addEventListener("click", () => { me.adjDate = monthEnd; renderAdjust(view); });
  $("ad-allsel").addEventListener("click", async () => {
    const all0 = candidates.every((a) => nosNow.includes(a.no)), nos = all0 ? [] : candidates.map((a) => a.no);
    try { await setDoc(doc(col("meta"), "adjustSettings"), { nos, updatedAt: Date.now() }, { merge: true }); CFG = null; renderAdjust(view); }
    catch (err) { showError("保存に失敗しました：" + (err.code || err.message)); }
  });
  view.querySelectorAll("button[data-same]").forEach((b) => b.addEventListener("click", () => {
    const i = Number(b.dataset.same), el = view.querySelector(`input[data-act="${i}"]`);
    if (!el) return;
    el.value = String(rows[i].book); el.dispatchEvent(new Event("input", { bubbles: true }));
  }));
  $("ad-pvreq").addEventListener("change", (e) => { try { localStorage.setItem("ledger.previewFirst", e.target.checked ? "1" : "0"); } catch (err) { /* 保存できなくても動く */ } });
  view.querySelectorAll("button[data-led]").forEach((b) => b.addEventListener("click", () => {
    state.lg = state.lg || { cond: null, mode: "none" };
    state.lg.preset = { accountId: b.dataset.led, side: "both", fromM: month, toM: month, back: { month } };
    state.tab = "ledger";
    document.querySelector('#nav [data-tab="ledger"]').click();
  }));
  view.querySelectorAll("button[data-snap]").forEach((b) => b.addEventListener("click", () => {
    const no = Number(b.dataset.snap), r = rows.find((x) => x.acc.no === no);
    openSnapshotFor(no, month, r ? r.book : 0, () => renderAdjust(view));
  }));
  view.querySelectorAll("#ad-cfg input[data-no]").forEach((c) => c.addEventListener("change", async () => {
    const nos = [...view.querySelectorAll("#ad-cfg input[data-no]")].filter((x) => x.checked).map((x) => Number(x.dataset.no));
    try { await setDoc(doc(col("meta"), "adjustSettings"), { nos, updatedAt: Date.now() }, { merge: true }); CFG = null; renderAdjust(view); }
    catch (err) { showError("保存に失敗しました：" + (err.code || err.message)); }
  }));
  // 差額と仕訳案
  const calc = () => rows.map((r, i) => {
    let actual = null;
    if (r.snap === "off") actual = null;
    else if (r.snap !== undefined) actual = r.snap;
    else { const el = view.querySelector(`input[data-act="${i}"]`); const t = el ? el.value.trim() : ""; actual = t === "" ? null : parseAmount(t); if (t !== "" && (actual === null || isNaN(actual))) actual = null; }
    const lines = actual === null ? null : planAdjust(r.acc, r.book, actual);
    const diff = actual === null ? null : actual - r.book;
    return { ...r, actual, lines, diff };
  });
  const show = () => calc().forEach((r, i) => {
    const d = view.querySelector(`[data-diff="${i}"]`), p = view.querySelector(`[data-plan="${i}"]`);
    if (r.actual === null) { d.textContent = ""; p.textContent = r.snap === "off" ? "" : r.snap === null ? "貸借内訳で月末の内訳を入れてください" : ""; return; }
    d.innerHTML = r.diff === 0 ? `<span class="ok">0 ✓</span>` : `<span class="ng">${r.diff > 0 ? "+" : "−"}${yen(Math.abs(r.diff))}</span>`;
    p.textContent = r.lines ? r.lines.map((l) => `${l.side === "debit" ? "借方" : "貸方"} ${(state.accountsById[l.accId] || {}).no} ${hk((state.accountsById[l.accId] || {}).name || "")}`).join(" ／ ") + ` ¥${yen(Math.abs(r.diff))}` : (r.existing ? "差額なし（前回の残高合わせを取り消し）" : "仕訳なし");
  });
  view.addEventListener("input", (e) => { if (e.target.dataset && e.target.dataset.act !== undefined) show(); });
  show();
  const targets = () => calc().filter((r) => r.actual !== null && (r.lines || r.existing));
  const msg = (t) => { $("ad-msg").textContent = t; };
  const doSave = async () => {
    const cs = calc().filter((r) => r.actual !== null);
    if (!cs.length) { msg("実際の残高を入れてください。"); return; }
    if (isClosed(month) && !window.confirm(`${month}月度は「締め済み」です。ここに仕訳を作ると、締めた時の残高とずれます。続けますか？`)) return;
    $("ad-save").disabled = true; msg("登録しています…");
    try { const t = await postAdjust(cs, month, end); me.adjNote = t; await renderAdjust(view); const m = $("ad-msg"); if (m) m.textContent = t; }
    catch (err) { console.error("[残高合わせ]", err); $("ad-save").disabled = false; msg("失敗しました：" + (err.code || err.message)); }
  };
  $("ad-pv").addEventListener("click", async () => {
    const t = targets().filter((r) => r.lines);
    if (!t.length) { msg("プレビューする差額の仕訳がありません。"); return; }
    if (await showPreview(t, end)) doSave();
  });
  $("ad-save").addEventListener("click", async () => {
    if ($("ad-pvreq").checked) { const t = targets().filter((r) => r.lines); if (t.length && !(await showPreview(t, end))) return; }
    doSave();
  });
}
