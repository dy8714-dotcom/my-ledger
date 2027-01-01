// 月末（手順I3）：金融資産の評価替え
import { presetSalesPre } from "./salesbook.js?v=0.2I72";
import { computeBreakdown } from "./breakdown.js?v=0.2I72";
import { askPost, sameEntry } from "./confirm.js?v=0.2I72";
import { closeMeta, blankClosing, fillBlankClosing } from "./closemeta.js?v=0.2I72";
import { state, col, db, loadAllVouchers, loadVouchers, fetchMonthVouchers, loadClosings, isClosed, loadAssets } from "./state.js?v=0.2I72";
import { pendingDrafts } from "./assets.js?v=0.2I72";
import { monthStatus, carriedIn } from "./recurring.js?v=0.2I72";
import { downloadFullBackup, makeCopy, saveBackupToDrive } from "./backup.js?v=0.2I72";
import { $, esc, yen, ymd, hk, shiftMonth, monthOf, WD, showError } from "./util.js?v=0.2I72";
import { doc, getDocs, writeBatch, setDoc, deleteField, serverTimestamp, arrayUnion } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { presetSalary } from "./salary.js?v=0.2I72";
import { isPre, warnOn, setWarn, evalFound, preBannerHtml } from "./preimport.js?v=0.2I72";
import { schedule, listBnpl, reloadBnpl } from "./bnpl.js?v=0.2I72";
import { prepaidList } from "./settle.js?v=0.2I72";
import { loadDraft, saveDraft, clearDraft } from "./draft.js?v=0.2I72";
import { allocOf } from "./subbal.js?v=0.2I72";
import { renderAdjust, adjustStatus, loadAdjustCfg } from "./balance.js?v=0.2I72";
import { loadLoans, openPayments } from "./payments.js?v=0.2I72";
import { pendingForMonth } from "./paycore.js?v=0.2I72";
import { accrualOpts, payeeName, mdOf } from "./accrual.js?v=0.2I72";
import { renderCheck } from "./check.js?v=0.2I72";
import { renderAlloc, allocStatus } from "./alloc.js?v=0.2I72";
import { mIdx, mKey, closeBlockers, reopenBlockers, reopenPlan, closePlan } from "./monthorder.js?v=0.2I72";

const EVAL_NOS = [26, 27, 28, 29, 30]; // 評価替えの対象（金融資産）
// 評価益・評価損の科目：仮想通貨＝80/81、そのほか（株）＝82/83
const pairOf = (no) => (no === 26 ? [80, 81] : [82, 83]);
const accByNo = (no) => state.accounts.find((a) => a.no === no);

const lastDayOf = (m) => {
  const [y, mm] = m.split(".").map((x) => parseInt(x, 10));
  return `${2000 + y}-${String(mm).padStart(2, "0")}-${String(new Date(2000 + y, mm, 0).getDate()).padStart(2, "0")}`;
};
export const evalId = (accId, month) => `eval_${accId}_${month.replace(".", "_")}`;

// 指定した日までの、その科目の帳簿残高（資産なので借方−貸方）。除く仕訳（その月の評価替え）は含めない
export function balanceAt(vouchers, accId, date, excludeId) {
  let b = 0;
  vouchers.forEach((v) => {
    if (v.id === excludeId || v.date > date) return;
    v.lines.forEach((l) => { if (l.accId === accId) b += l.side === "debit" ? l.amount : -l.amount; });
  });
  return b;
}

// 時価を入れた科目ごとに、作る仕訳の中身を決める
export function planEval(row, month, date) {
  const [gainNo, lossNo] = pairOf(row.acc.no);
  const diff = row.value - row.book;
  if (diff === 0) return { diff, voucher: null };
  const gain = diff > 0;
  const other = accByNo(gain ? gainNo : lossNo);
  const memo = `評価替え ${row.acc.no}${row.acc.name} 時価¥${yen(row.value)}`;
  const mk = (side, accId) => ({ side, accId, amount: Math.abs(diff), tax: 0, memo, tags: [], biz: "life" });
  return {
    diff,
    voucher: { month, date, lines: gain ? [mk("debit", row.acc.id), mk("credit", other.id)] : [mk("debit", other.id), mk("credit", row.acc.id)] }
  };
}

async function loadValuations() {
  const snap = await getDocs(col("valuations"));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// 「月末」タブ：月次締め／評価替えの2つ
export async function renderMonthEnd() {
  const me = (state.me = state.me || { month: state.month, date: "" });
  me.sub = me.sub || "close";
  $("view").innerHTML = `<div class="subtabs">
    <button type="button" data-sub="close" class="${me.sub === "close" ? "active" : ""}">月次締め</button>
    <button type="button" data-sub="check" class="${me.sub === "check" ? "active" : ""}">仕訳チェック</button>
    <button type="button" data-sub="eval" class="${me.sub === "eval" ? "active" : ""}">評価替え</button>
    <button type="button" data-sub="adjust" class="${me.sub === "adjust" ? "active" : ""}">残高合わせ</button>
    <button type="button" data-sub="alloc" class="${me.sub === "alloc" ? "active" : ""}">按分</button></div><div id="me-blank-host"></div><div id="me-pre-host"></div><div id="me-body"></div>`;
  document.querySelector("#view .subtabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-sub]");
    if (!b) return;
    me.sub = b.dataset.sub; renderMonthEnd();
  });
  if ((me.sub === "eval" || me.sub === "adjust") && isPre(me.month)) {
    loadAllVouchers().then((all) => {
      const h = $("me-pre-host"); if (!h) return;
      h.innerHTML = preBannerHtml(me.month, evalFound(all, me.month, accByNo), me.sub);
      $("pre-warn").addEventListener("change", (e) => { setWarn(e.target.checked); });
    }).catch(() => {});
  }
  renderBlank();
  if (me.sub === "close") return renderClose($("me-body"));
  if (me.sub === "check") return renderCheck($("me-body"));
  if (me.sub === "adjust") return renderAdjust($("me-body"));
  if (me.sub === "alloc") return renderAlloc($("me-body"));
  return renderEval($("me-body"));
}

// 分野・取引先が空の決算仕訳があれば、まとめて入れるボタンを出す
async function renderBlank() {
  let all; try { all = await loadAllVouchers(); } catch (e) { return; }
  const n = blankClosing(all).length, host = $("me-blank-host");
  if (!host || !n) return;
  host.innerHTML = `<div class="askbox"><p>分野・取引先が空欄の決算の仕訳が <strong>${n}件</strong> あります。分野は「68 決算・調整」、取引先は内容に合わせて入れます（金額・科目は変わりません）。 <button type="button" class="primary" id="me-fill">空欄に入れる</button></p></div>`;
  $("me-fill").addEventListener("click", async () => {
    $("me-fill").disabled = true;
    try { const c = await fillBlankClosing(); host.innerHTML = `<p class="note">${c}件に、分野と取引先を入れました。</p>`; }
    catch (err) { console.error("[決算仕訳の分野・取引先]", err); $("me-fill").disabled = false; showError("保存に失敗しました：" + (err.code || err.message)); }
  });
}

async function renderEval(view) {
  const me = state.me;
  const month = me.month;
  const monthEnd = lastDayOf(month);
  if (!me.date || monthOf(me.date) !== month) me.date = monthEnd;
  view.innerHTML = `<p class="note">読み込み中…</p>`;
  let all, vals;
  try { all = await loadAllVouchers(); vals = await loadValuations(); }
  catch (err) { view.innerHTML = ""; showError("読み込みに失敗しました：" + (err.code || err.message)); return; }
  const live = new Map(all.map((v) => [v.id, v]));
  const accs = EVAL_NOS.map(accByNo).filter((a) => a && !a.hidden && !allocOf(a.no).length); // 内訳を分けた科目は、貸借内訳で行う
  const rows = accs.map((acc) => {
    const ex = evalId(acc.id, month);
    const rec = vals.find((x) => x.id === `${acc.id}_${me.date}`);
    return { acc, book: balanceAt(all, acc.id, me.date, ex), exId: ex, existing: live.get(ex), rec };
  });
  const draft = loadDraft("eval", month);
  const wd = new Date(me.date + "T00:00:00").getDay();
  const isEnd = me.date === monthEnd;
  view.innerHTML = `
    <div class="monthbar">
      <button type="button" class="navbtn" id="me-prev" aria-label="前の月度">◀</button>
      <h2>${esc(month)}月度の評価替え</h2>
      <button type="button" class="navbtn" id="me-next" aria-label="次の月度">▶</button>
    </div>
    <section class="panel">
      <h3><span class="bar"></span>金融資産の評価替え</h3>
      ${EVAL_NOS.some((n) => allocOf(n).length) ? `<p class="note">補助科目に分けた科目は、「貸借内訳」の「月末の実際の残高を入れる」で行います。</p>` : ""}
      <p class="note">証券会社・取引所のアプリで見た評価額（時価）を入れます。帳簿の残高との差額を、評価益・評価損の仕訳にします。</p>
      <div class="toolbar">
        <label class="note" for="me-date">評価の日付</label>
        <input type="date" id="me-date" value="${esc(me.date)}" min="${esc(monthEnd.slice(0, 8) + "01")}" max="${esc(monthEnd)}">
        <span class="note">（${WD[wd]}）${isEnd ? "月末です：差額を仕訳にします" : "月の途中です：時価を記録するだけで、仕訳は作りません"}</span>
        <button type="button" class="sub" id="me-end">月末にする</button>
      </div>
      <div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>科目</th><th class="amt">帳簿の残高</th><th class="amt">時価（入力）</th><th class="amt">差額</th><th>作られる仕訳</th><th>いまの状態</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr data-i="${i}"><td>${esc(r.acc.no)} ${esc(hk(r.acc.name))}</td><td class="amt">${yen(r.book)}</td>
        <td class="amt"><input class="me-val" data-i="${i}" inputmode="numeric" style="width:120px;text-align:right" value="${draft[r.acc.id] !== undefined ? esc(draft[r.acc.id]) : r.rec ? esc(r.rec.value) : ""}" placeholder="${isPre(month) && !r.rec ? esc(yen(r.book)) : "評価額"}"></td>
        <td class="amt me-diff"></td><td class="me-plan"></td>
        <td class="note">${r.existing ? `評価替え済み（${esc(r.existing.month)}-${esc(r.existing.seq)}）` : r.rec ? `記録済み ¥${yen(r.rec.value)}` : isPre(month) ? "取り込み前（シートで済み）" : "未入力"}</td></tr>`).join("")}
      </tbody></table></div>
      <p id="me-msg" class="note"></p>
      <div class="actions" style="justify-content:flex-start"><button type="button" class="primary" id="me-go">${isEnd ? "プレビュー" : "記録だけ保存"}</button></div>
    </section>`;
  $("me-prev").addEventListener("click", () => { me.month = shiftMonth(month, -1); me.date = ""; renderMonthEnd(); });
  $("me-next").addEventListener("click", () => { me.month = shiftMonth(month, 1); me.date = ""; renderMonthEnd(); });
  $("me-end").addEventListener("click", () => { me.date = monthEnd; renderMonthEnd(); });
  $("me-date").addEventListener("change", (e) => { if (e.target.value && monthOf(e.target.value) === month) { me.date = e.target.value; renderMonthEnd(); } });
  const val = (i) => { const t = document.querySelectorAll(".me-val")[i].value.replace(/[，,\s]/g, "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248)); return t === "" ? null : (/^\d+$/.test(t) ? Number(t) : NaN); };
  const redraw = () => {
    rows.forEach((r, i) => {
      const tr = document.querySelector(`tr[data-i="${i}"]`);
      const v = val(i);
      const diffEl = tr.querySelector(".me-diff"), planEl = tr.querySelector(".me-plan");
      if (v === null) { diffEl.textContent = ""; planEl.textContent = ""; return; }
      if (Number.isNaN(v)) { diffEl.textContent = "?"; planEl.textContent = "数字で入れてください"; return; }
      const p = planEval({ ...r, value: v }, month, me.date);
      diffEl.textContent = (p.diff > 0 ? "+" : p.diff < 0 ? "−" : "") + yen(Math.abs(p.diff));
      diffEl.className = "amt me-diff " + (p.diff > 0 ? "inc" : "");
      planEl.textContent = !isEnd ? "（記録のみ）" : p.voucher ? `${state.accountsById[p.voucher.lines[0].accId].no} ${hk(state.accountsById[p.voucher.lines[0].accId].name)} ／ ${state.accountsById[p.voucher.lines[1].accId].no} ${hk(state.accountsById[p.voucher.lines[1].accId].name)}　¥${yen(Math.abs(p.diff))}` : "差額なし（仕訳なし）";
    });
  };
  document.querySelector(".tablewrap").addEventListener("input", (e) => { const i = e.target.dataset && e.target.dataset.i; if (i !== undefined && rows[+i]) saveDraft("eval", month, rows[+i].acc.id, e.target.value); redraw(); });
  redraw();
  $("me-go").addEventListener("click", async () => {
    const todo = [];
    for (let i = 0; i < rows.length; i++) {
      const v = val(i);
      if (v === null) continue;
      if (Number.isNaN(v)) return ($("me-msg").textContent = "時価は数字で入れてください。");
      todo.push({ ...rows[i], value: v });
    }
    if (!todo.length) return ($("me-msg").textContent = "時価を入れた科目がありません。");
    if (isClosed(month) && !window.confirm(`${month}月度は締め済みです。評価替えを登録すると、締めたときの残高とずれます。続けますか？`)) return;
    $("me-go").disabled = true;
    try {
      const made = await postEval(todo, month, me.date, isEnd, live);
      if (made === null) { $("me-go").disabled = false; return; }
      clearDraft("eval", month, todo.map((r) => r.acc.id));
      state.me.note = made;
      await renderMonthEnd();
      $("me-msg").textContent = made;
    } catch (err) {
      console.error("[評価替え]", err);
      $("me-go").disabled = false;
      $("me-msg").textContent = "失敗しました：" + (err.code || err.message);
    }
  });
}

// 評価替えの登録。仕訳のidは「科目×月」で固定なので、同じ月にやり直しても二重にならない
export async function postEval(todo, month, date, isEnd, live) {
  const batch = writeBatch(db);
  const msgs = [], queue = [], cancels = [];
  let seqBase = null;
  const today = ymd(new Date());
  for (const r of todo) {
    let voucherId = null;
    if (isEnd) {
      const p = r.lines !== undefined ? { diff: r.value - r.book, voucher: r.lines ? { lines: r.lines } : null } : planEval(r, month, date);
      const ref = doc(col("vouchers"), r.exId);
      if (p.voucher && sameEntry(r.existing, p.voucher.lines, date)) {
        voucherId = r.exId;
        msgs.push(`${r.acc.no}${r.acc.name}：登録済みと同じ（そのまま）`);
      } else if (p.voucher) {
        let seq;
        if (r.existing) seq = r.existing.seq;
        else {
          if (seqBase === null) { const list = await fetchMonthVouchers(month); seqBase = Math.max(list.maxSeqAll || 0, ...list.map((v) => v.seq || 0)); }
          seq = ++seqBase;
        }
        const meta = await closeMeta({ id: r.exId, kind: "valuation", accId: r.acc.id, lines: p.voucher.lines }, r.existing);
        queue.push([ref, {
          month, seq, date, entryDate: today, late: today > date, ...meta, mark: "", auto: "valuation", kind: "valuation", batchId: `val-${month}`, accId: r.acc.id,
          lines: p.voucher.lines, deleted: deleteField(), deletedAt: deleteField(), updatedAt: serverTimestamp(), ...(r.existing ? {} : { createdAt: serverTimestamp() })
        }]);
        voucherId = r.exId;
        msgs.push(`${r.acc.no}${r.acc.name}：${p.diff > 0 ? "評価益" : "評価損"} ¥${yen(Math.abs(p.diff))}（${month}-${seq}）`);
      } else if (r.existing) {
        batch.set(ref, { deleted: true, deletedAt: Date.now(), updatedAt: serverTimestamp() }, { merge: true }); // 差額がなくなったら前回の評価替えは取り消す（30日は戻せる）
        cancels.push(`${r.acc.no} ${r.acc.name}の前回の評価替え（${r.existing.month}-${r.existing.seq}）`);
        msgs.push(`${r.acc.no}${r.acc.name}：差額なし（前回の評価替えを取り消し）`);
      } else msgs.push(`${r.acc.no}${r.acc.name}：差額なし`);
    } else msgs.push(`${r.acc.no}${r.acc.name}：時価 ¥${yen(r.value)} を記録`);
    batch.set(doc(col("valuations"), `${r.acc.id}_${date}`), { accId: r.acc.id, date, month, value: r.value, voucherId, updatedAt: serverTimestamp() }, { merge: true });
  }
  if (!(await askPost(queue.map((q) => q[1]), { cancels }))) return null;
  queue.forEach(([ref, data]) => batch.set(ref, data, { merge: true }));
  await batch.commit();
  state.allVouchers = null;
  await loadVouchers();
  return (isEnd ? "登録しました。" : "記録しました。") + msgs.join("　");
}

// ---------- 月次締め（I4） ----------
// 指定した日までの、全科目の残高（借方−貸方）
export function balancesAt(vouchers, date) {
  const b = {};
  vouchers.forEach((v) => {
    if (v.date > date) return;
    v.lines.forEach((l) => { b[l.accId] = (b[l.accId] || 0) + (l.side === "debit" ? l.amount : -l.amount); });
  });
  Object.keys(b).forEach((k) => { if (b[k] === 0) delete b[k]; });
  return b;
}
// 締めた時の控えと、いまの計算結果の違い
export function diffBalances(saved, now) {
  const out = [];
  new Set([...Object.keys(saved || {}), ...Object.keys(now)]).forEach((id) => {
    const a = (saved || {})[id] || 0, b = now[id] || 0;
    if (a !== b) out.push({ accId: id, saved: a, now: b });
  });
  return out.sort((p, q) => ((state.accountsById[p.accId] || {}).no || 999) - ((state.accountsById[q.accId] || {}).no || 999));
}
// 締め済みの月に記帳・修正・削除するときの確認（保存の前に出す）。返り値：true＝続ける
export function askClosedConfirm(months, anchorEl) {
  const closed = [...new Set(months)].filter(isClosed);
  if (!closed.length) return Promise.resolve(true);
  return new Promise((resolve) => {
    const box = document.createElement("div");
    box.className = "askbox";
    box.innerHTML = `<p><strong>${closed.map(esc).join("・")}月度は「締め済み」です。</strong>この月に記帳・修正・削除すると、締めたときの残高とずれます。</p>
      <p class="note">続けた場合は、「月末」タブの月次締めに「締めた後に変わった」と表示されます。</p>
      <div class="actions"><button type="button" class="sub" data-c="no">やめる</button><button type="button" class="primary" data-c="yes">それでも続ける</button></div>`;
    anchorEl.insertAdjacentElement("afterend", box);
    box.addEventListener("click", (e) => { const b = e.target.closest("button[data-c]"); if (!b) return; box.remove(); resolve(b.dataset.c === "yes"); });
  });
}

// 貸借内訳ができていない科目（残高と合わない／内訳なし／指定なしが残っている）
function bdMissing(all, month) {
  const [y, m] = month.split(".").map((x) => parseInt(x, 10));
  return computeBreakdown(all, state.accountsById, state.assets, y * 12 + m - 1, state.parties).groups
    .filter((g) => !g.ok || (g.skip && g.bal) || g.rows.some((r) => r.none && r.amt))
    .map((g) => `${g.title}（${g.skip && g.bal ? "内訳なし" : !g.ok ? "残高と合わない" : "指定なしあり"}）`);
}

async function renderClose(view) {
  const me = state.me, month = me.month, end = lastDayOf(month);
  view.innerHTML = `<p class="note">読み込み中…</p>`;
  let all, vals;
  let adjCfg;
  try { all = await loadAllVouchers(); vals = await loadValuations(); await loadClosings(); await loadAssets(); adjCfg = await loadAdjustCfg(); await loadLoans(); }
  catch (err) { view.innerHTML = ""; showError("読み込みに失敗しました：" + (err.code || err.message)); return; }
  const pre = isPre(month);
  const adj = pre ? { ok: true, todo: [] } : adjustStatus(all, month, adjCfg);
  const alc = allocStatus(all, month), hasAlloc = (state.allocAccs || []).length > 0;
  const closing = (state.closings || []).find((c) => c.month === month);
  const closed = !!closing && closing.status === "closed";
  const upto = all.filter((v) => v.date <= end);
  let dr = 0, cr = 0, bad = 0;
  upto.forEach((v) => {
    const d = v.lines.filter((l) => l.side === "debit").reduce((s, l) => s + l.amount, 0), c = v.lines.filter((l) => l.side === "credit").reduce((s, l) => s + l.amount, 0);
    dr += d; cr += c; if (d !== c) bad++;
  });
  const now = balancesAt(all, end);
  const drafts = pendingDrafts(end);
  const preNoEval = pre && warnOn() && !evalFound(all, month, accByNo);
  const evalMiss = pre ? [] : EVAL_NOS.map(accByNo).filter((a) => a && !a.hidden && (now[a.id] || 0) !== 0)
    .filter((a) => !vals.some((x) => x.id === `${a.id}_${end}`) && !all.some((v) => v.id === evalId(a.id, month)));
  const manual = (me.manual = me.manual && me.manual.month === month ? me.manual : { month, recurring: false, points: false });
  const okBal = dr === cr && bad === 0;
  // 現金・預金（電子マネーなど）が月末にマイナスのまま残っていないか
  const negCash = state.accounts.filter((a) => a.kind === "asset" && a.category === "現金・預金" && (now[a.id] || 0) < 0);
  const okNeg = negCash.length === 0;
  // 定期支払：その月度に記帳すべきものが、すべて記帳済みか（自動で調べる）
  // 支払日が次の月になる分は、この月度の締めでは数えない。前の月度からずれてきた分は、ここで数える
  const recSt = [...carriedIn(state.recurring || [], month, all, "9999-12-31"), ...monthStatus(state.recurring || [], month, all, "9999-12-31")];
  const recTodo = recSt.filter((s) => !s.done && (s.carried || !s.next));
  const recNext = recSt.filter((s) => !s.done && !s.carried && s.next);
  const okRec = recTodo.length === 0;
  // 給与：その月度に、給与の入力画面で作った仕訳（種別：給与）があるか（賞与は数えない）
  const salV = all.find((v) => v.month === month && v.kind === "salary" && !v.deleted && !/^bonus_/.test(v.id || ""));
  const okSal = !!salV;
  // 後払い：その月度に引き落とし日がくる予定のうち、まだ記帳していないもの
  const bnTodo = schedule(all, listBnpl(), "9999-12-31").filter((r) => monthOf(r.due) === month && !r.paid && r.planned !== 0);
  const okBn = bnTodo.length === 0;
  // 前受金：月末に残っている取引先（精算か、次の売上での相殺を忘れないための確認。締めは止めない）
  const preList = prepaidList(all, end);
  const okPre = preList.length === 0;
  const pp = payPending(all, month), okPay = pp.count === 0;
  const ppTxt = [...pp.loans.map((x) => `${x.name} 返済${x.month} ¥${yen(x.amount)}（${mdOf(x.due)}）`), ...pp.accrued.map((x) => `${x.name} ¥${yen(x.amount)}（${x.due ? mdOf(x.due) : "期限未設定"}）`), ...pp.payable.map((x) => `買掛金 ${x.name} ¥${yen(x.amount)}（${mdOf(x.due)}）`)];
  const bdNg = bdMissing(all, month), okBd = bdNg.length === 0;
  const ob = ownerBlank(all, month), okOwn = ob.ownOk, okBlank = ob.blankOk;
  const okDep = drafts.length === 0, okEval = evalMiss.length === 0 && !preNoEval;
  const firstMonth = (() => { const ds = all.filter((v) => !v.deleted && v.date).map((v) => v.date).sort(); return ds.length ? monthOf(ds[0]) : month; })();
  const lastMonth = (() => { const ds = all.filter((v) => !v.deleted && v.date).map((v) => v.date).sort(); return ds.length ? monthOf(ds[ds.length - 1]) : month; })();
  const cset = closedSet();
  const blockers = closed ? [] : closeBlockers(month, cset, firstMonth);
  const newer = closed ? reopenBlockers(month, cset) : [];
  const reRec = getReclose().filter((m) => !cset.has(m));
  const orderHtml = `<section class="panel"><h3><span class="bar"></span>まとめて操作</h3>
    ${blockers.length ? `<p class="ng">⚠ ${esc(month)}月度の前に、${blockers.map(esc).join("・")}月度が締まっていません。古い月から順に締めてください。</p>` : ""}
    ${newer.length ? `<p class="ng">⚠ ${newer.map(esc).join("・")}月度が締まっています。締めを解除するときは、新しい月から順に解除します。</p>` : ""}
    <div class="actions" style="justify-content:flex-start;flex-wrap:wrap">
      ${closed && newer.length ? `<button type="button" class="sub" id="ord-reopen">${esc(newer[0])}から${esc(month)}まで順に解除する</button>` : ""}
      ${closed && !newer.length ? `<button type="button" class="sub" id="ord-reopen">${esc(month)}月度の締めを解除する</button>` : ""}
      <button type="button" class="primary" id="ord-closeall">締められる月を、古い順にまとめて締める</button>
      ${reRec.length ? `<button type="button" class="sub" id="ord-reclose">解除した月（${reRec.map(esc).join("・")}）を、古い順に締め直す</button>` : ""}
    </div>
    <p id="ord-msg" class="note">まとめて締めるときは、各月のチェックリストを調べ、そろっていない月で止まります。実行の前に確認画面が出ます。</p></section>`;
  const acks = (closing && closing.acks) || {};
  // 自動で問題なしなら ✓。問題が残っていても、自分で確認して「確認済み」を押した項目は ✓（確認済み）にする
  const mark = (ok, key) => (ok ? `<span class="ok">✓</span>` : key && acks[key] ? `<span class="ok" title="確認済みにしました">✓</span>` : `<span class="ng">⚠</span>`);
  const ackTd = (ok, key) => (ok || closed ? `<td></td>` : acks[key] ? `<td class="clack"><span class="ok">確認済み</span> <button type="button" class="sub small" data-ack="${key}" data-to="0">取り消す</button></td>` : `<td class="clack"><button type="button" class="sub small" data-ack="${key}" data-to="1" title="別のタイミングで済ませているなど、自分で確認して問題がないとき">確認済み</button></td>`);
  const go = (id, ok, to) => (ok ? `<a href="#" class="clink" data-go="${id}">見る ▶ ${to}</a>` : `<button type="button" class="primary small" id="cl-${id}-go" data-go="${id}">確認する ▶ ${to}</button>`);
  const g = (key, ok, to) => go(key, ok || !!acks[key], to);
  const rtd = (ok, key, gh) => ackTd(ok, key).replace(/^<td( class="clack")?>/, (m) => m + `<div class="clgo">${gh}</div>`);
  const ACK_NAMES = { rec: "定期支払の記帳", sal: "給与の記帳", bn: "後払いの引き落とし", pay: "未払い関係の支払い", dep: "月割り償却", eval: "評価替え", adj: "残高合わせ", alc: "按分", neg: "現金・預金のマイナス", own: "事業主貸・事業主借の確認", blank: "取引先なし・分野なしの仕訳", bd: "貸借内訳" };
  const pend = [[okRec, "rec"], [okSal, "sal"], [okBn, "bn"], [okPay, "pay"], [okDep, "dep"], [okEval, "eval"], [adj.ok, "adj"], [!hasAlloc || alc.ok, "alc"], [okNeg, "neg"], [okOwn, "own"], [okBlank, "blank"], [okBd, "bd"]].filter(([ok, k]) => !ok && !acks[k]).map(([, k]) => ACK_NAMES[k]);
  const changed = closed ? diffBalances(closing.balances, now) : [];
  const ts = (x) => (x && x.toDate ? x.toDate() : x ? new Date(x) : null);
  view.innerHTML = `
    <div class="monthbar">
      <button type="button" class="navbtn" id="cl-prev" aria-label="前の月度">◀</button>
      <h2>${esc(month)}月度の月次締め ${closed ? `<span class="chip biz">締め済み</span>` : ""}</h2>
      <button type="button" class="navbtn" id="cl-next" aria-label="次の月度">▶</button>
      <select id="cl-pick" aria-label="月度を選ぶ">${pickOpts(firstMonth, lastMonth, month, cset)}</select>
    </div>
    <section class="panel">
      <h3><span class="bar"></span>締めのチェックリスト（${esc(month)}月度：${esc(end)}まで）</h3>
      <div class="tablewrap"><table class="tbl cltbl" style="min-width:0;width:100%"><tbody>
        <tr><td style="width:40px">${mark(okRec,"rec")}</td><td>定期支払（☆★◇◆）がすべて記帳されている<div class="note cl-det">${!recSt.length ? "この月度の定期支払はありません" : okRec ? `${recSt.length - recNext.length}件すべて記帳済み` : `未記帳が${recTodo.length}件：${recTodo.map((x) => esc((x.rec.mark || "") + x.rec.name)).join("、")}`}${recNext.length ? `。翌月払い${recNext.length}件（${recNext.map((x) => esc(x.rec.name) + " " + esc(mdOf(x.date))).join("、")}）は、翌月の一覧の先頭に出ます` : ""}</div></td>${rtd(okRec,"rec",g("rec",okRec,"記帳"))}</tr>
        <tr><td>${mark(okSal,"sal")}</td><td>給与を入力して、仕訳を作った<div class="note cl-det">${okSal ? `記帳済み（${esc(salV.date)}）` : `まだありません。`}</div></td>${rtd(okSal,"sal",g("sal",okSal,"給与"))}</tr>
        ${listBnpl().length ? `<tr><td>${mark(okBn,"bn")}</td><td>後払いの引き落としを記帳した<div class="note cl-det">${okBn ? "この月度の引き落としは記帳済み（または予定なし）" : `未記帳：${bnTodo.map((r) => esc(r.B.name) + " ¥" + yen(r.planned) + "（" + esc(r.due.slice(5).replace("-", "/")) + "）").join("、")}。設定の「後払い」から記帳します`}</div></td>${rtd(okBn,"bn",g("bn",okBn,"設定の後払い"))}</tr>` : ""}
        <tr><td>${mark(okPay,"pay")}</td><td>未払い関係（借入金・未払費用・買掛金）の支払いが済んでいる<div class="note cl-det">${okPay ? "今月までに払うものはすべて済み" : `未払い${pp.count}件：${ppTxt.map(esc).join("、")}`}</div></td>${rtd(okPay,"pay",g("pay",okPay,"支払い"))}</tr>
        <tr><td>${mark(okPre,"pre")}</td><td>前受金を確認した<div class="note cl-det">${okPre ? "月末に残っている前受金はありません" : `残っています：${preList.map((r) => esc(hk(r.name)) + " ¥" + yen(r.amt)).join("、")}。次の売上で相殺されるか、売上帳簿の「前受金の精算」で精算します。翌月でよければ「確認済み」を押してください（締めは止めません）`}</div></td>${rtd(okPre,"pre",g("pre",okPre,"前受金の精算"))}</tr>
        <tr><td>${mark(okDep,"dep")}</td><td>月割り償却の仕訳を登録した<div class="note cl-det">${okDep ? "未計上なし" : `未計上が${drafts.length}件あります（記帳画面の上の「確認する」から登録）`}</div></td>${rtd(okDep,"dep",g("dep",okDep,"記帳（上の確認する）"))}</tr>
        <tr><td>${mark(okEval,"eval")}</td><td>金融資産の評価替えをした<div class="note cl-det">${okEval ? (pre ? "取り込み前の月度（シートで済み）" : "残高のある科目はすべて入力済み") : `未入力：${evalMiss.map((a) => esc(a.no + a.name)).join("、")}（「評価替え」タブ）`}${preNoEval ? "取り込み前の月度：評価益・評価損の仕訳が見つかりません" : pre ? "取り込み前の月度（シートで済み）" : ""}</div></td>${rtd(okEval,"eval",g("eval",okEval,"評価替え"))}</tr>
        <tr><td>${mark(adj.ok,"adj")}</td><td>残高合わせが済んでいる<div class="note cl-det">${adj.ok ? "対象の科目はすべて済み" : `未済：${adj.todo.map(esc).join("、")}`}</div></td>${rtd(adj.ok,"adj",g("adj",adj.ok,"残高合わせ"))}</tr>
        ${hasAlloc ? `<tr><td>${mark(alc.ok,"alc")}</td><td>按分が済んでいる<div class="note cl-det">${alc.ok ? "対象の科目はすべて済み" : `未済：${alc.todo.map(esc).join("、")}`}</div></td>${rtd(alc.ok,"alc",g("alc",alc.ok,"按分"))}</tr>` : ""}
        <tr><td>${mark(okNeg,"neg")}</td><td>現金・預金・電子マネーがマイナスになっていない<div class="note cl-det">${okNeg ? "マイナスの科目なし" : `月末にマイナス：${negCash.map((a) => esc(a.no + a.name) + " ¥" + yen(now[a.id])).join("、")}（チャージなどの記帳漏れがないか確認）`}</div></td>${rtd(okNeg,"neg",g("neg",okNeg,"残高合わせ"))}</tr>
        <tr><td>${mark(okOwn,"own")}</td><td>事業主貸・事業主借の動きを確認した（生活と事業のお金のやり取り）<div class="note cl-det">${okOwn ? "この月度は、事業主貸・事業主借の動きはありません" : `事業主貸 ${ob.own.kari.n}件 ${ob.own.kari.sum < 0 ? "−" : ""}¥${yen(Math.abs(ob.own.kari.sum))}／事業主借 ${ob.own.kasi.n}件 ${ob.own.kasi.sum < 0 ? "−" : ""}¥${yen(Math.abs(ob.own.kasi.sum))}（月の動き）。記帳もれ・取り違えがないか見てください`}</div></td>${rtd(okOwn,"own",g("own",okOwn,"本帳簿"))}</tr>
        <tr><td>${mark(okBlank,"blank")}</td><td>取引先なし・分野なしの仕訳を確認した<div class="note cl-det">${okBlank ? `この月度の${ob.total}件は、すべて取引先と分野が入っています` : `取引先なし ${ob.noParty}件／分野なし ${ob.noField}件（この月度の仕訳 ${ob.total}件中）。右の「確認する」から、その仕訳だけに絞り込んで探せます`}</div></td>${rtd(okBlank,"blank",okBlank ? g("see",true,"記帳") : (ob.noParty ? g("np",false,"記帳（取引先なしだけ）") : "") + (ob.noField ? " " + g("nf",false,"記帳（分野なしだけ）") : ""))}</tr>
        <tr><td>${mark(okBal)}</td><td>貸借が一致している<div class="note cl-det">借方計 ¥${yen(dr)}／貸方計 ¥${yen(cr)}${bad ? `（借方と貸方が合わない仕訳が${bad}件）` : ""}</div></td><td><div class="clgo">${go("bal", !bad, "仕訳チェック")}</div></td></tr>
        <tr><td>${mark(okBd,"bd")}</td><td>貸借内訳が正しく設定されている<div class="note cl-det">${okBd ? "すべての科目の内訳が、残高と合っています" : `内訳ができていない科目：${bdNg.map(esc).join("、")}。「貸借内訳」で設定してください。このままでよければ「確認済み」を押してください`}</div></td>${rtd(okBd,"bd",g("bd",okBd,"貸借内訳"))}</tr>
      </tbody></table></div>
      ${closed && me.justClosed === month ? `<div class="askbox" id="cl-bk"><p><strong>${esc(month)}月度を締めました。</strong>${esc(me.copyNote || "")}いまの全データをバックアップしますか？（おすすめ：Googleドライブ）</p>
        <div class="actions"><button type="button" class="sub" id="cl-bk-no">あとで</button><button type="button" class="primary" id="cl-bk-drive">Googleドライブに保存</button><button type="button" class="sub" id="cl-bk-yes">PCに保存</button></div><p class="note" id="cl-bk-msg"></p></div>` : ""}
      ${closed ? `
        <p class="note">${esc(month)}月度は ${ts(closing.closedAt) ? esc(ts(closing.closedAt).toLocaleString("ja-JP")) : ""} に締めました（締めた時の残高の控えを保存済み）。</p>
        ${changed.length ? `<div class="askbox"><p><strong>⚠ 締めた後に変わりました。</strong>締めた時の控えと、いまの計算結果がずれている科目があります。</p>
          <table class="tbl" style="min-width:0"><thead><tr><th>科目</th><th class="amt">締めた時</th><th class="amt">いま</th><th class="amt">差</th></tr></thead><tbody>
          ${changed.map((c) => { const a = state.accountsById[c.accId] || {}; return `<tr><td>${esc(a.no)} ${esc(hk(a.name || c.accId))}</td><td class="amt">${yen(c.saved)}</td><td class="amt">${yen(c.now)}</td><td class="amt">${c.now - c.saved > 0 ? "+" : "−"}${yen(Math.abs(c.now - c.saved))}</td></tr>`; }).join("")}</tbody></table></div>` : `<p class="ok">✓ 締めた時の残高と、いまの計算結果は一致しています。</p>`}
        <div class="actions" style="justify-content:flex-start"><button type="button" class="danger" id="cl-reopen">締めを解除する</button></div>`
      : `<p id="cl-msg" class="note">${!pend.length && okBal ? "すべてそろっています（または確認済みです）。" : "⚠が残っている項目があります。内容を確認して、問題がなければ右の「確認済み」を押してください。すべて✓になると締められます。"}</p>
        <div class="actions" style="justify-content:flex-start"><button type="button" class="primary" id="cl-close">${esc(month)}月度を締める</button></div>
        <p class="note">締めると、その月の全科目の残高を「控え」として保存します。締めたあとにその月へ記帳すると確認画面が出て、控えとずれると「締めた後に変わった」と表示します。</p>`}
    </section>
    ${orderHtml}
    ${closedListHtml(all)}`;
  $("cl-pick").addEventListener("change", (e) => { me.month = e.target.value; me.date = ""; renderMonthEnd(); });
  $("cl-prev").addEventListener("click", () => { me.month = shiftMonth(month, -1); me.date = ""; renderMonthEnd(); });
  $("cl-next").addEventListener("click", () => { me.month = shiftMonth(month, 1); me.date = ""; renderMonthEnd(); });
  if ($("cl-bk")) {
    $("cl-bk-no").addEventListener("click", () => { me.justClosed = null; $("cl-bk").remove(); });
    $("cl-bk-drive").addEventListener("click", async () => {
      $("cl-bk-drive").disabled = true; $("cl-bk-yes").disabled = true; $("cl-bk-msg").textContent = "Googleの許可の画面を確認してください…";
      try {
        const r = await saveBackupToDrive(`my-ledger-backup-月次締め-${month}`);
        me.justClosed = null;
        $("cl-bk-msg").innerHTML = `ドライブに保存しました（${esc(r.name)}）。<a href="${esc(r.folderUrl)}" target="_blank" rel="noopener">ドライブのフォルダを開く</a>`;
        $("cl-bk-drive").hidden = true; $("cl-bk-yes").hidden = true; $("cl-bk-no").textContent = "閉じる";
      } catch (err) { console.error(err); $("cl-bk-drive").disabled = false; $("cl-bk-yes").disabled = false; $("cl-bk-msg").textContent = "失敗しました：" + err.message; }
    });
    $("cl-bk-yes").addEventListener("click", async () => {
      $("cl-bk-yes").disabled = true; $("cl-bk-msg").textContent = "保存しています…";
      try {
        await downloadFullBackup(`my-ledger-backup-月次締め-${month}`);
        me.justClosed = null;
        $("cl-bk-msg").textContent = "バックアップを保存しました（ダウンロードしたファイルを確認してください）。";
        $("cl-bk-yes").hidden = true; $("cl-bk-no").textContent = "閉じる";
      } catch (err) { console.error(err); $("cl-bk-yes").disabled = false; $("cl-bk-msg").textContent = "失敗しました：" + (err.code || err.message); }
    });
  }
  const tabGo = (t) => document.querySelector(`#nav [data-tab="${t}"]`).click();
  const toEntry = async (preset) => { state.month = month; state.advPreset = preset || null; try { await loadVouchers(); } catch (err) { console.error(err); } tabGo("entry"); };
  const GO = {
    rec: () => toEntry(), dep: () => toEntry(), np: () => toEntry("party"), nf: () => toEntry("field"),
    sal: () => { presetSalary(month); tabGo("salary"); },
    pay: () => openPayments(pp.loans.length ? "loan" : pp.accrued.length ? "accrued" : "payable"),
    bn: () => { state.sub = "bnpl"; tabGo("settings"); },
    eval: () => { me.sub = "eval"; renderMonthEnd(); }, adj: () => { me.sub = "adjust"; renderMonthEnd(); }, alc: () => { me.sub = "alloc"; renderMonthEnd(); },
    bal: () => { me.sub = "check"; renderMonthEnd(); },
    neg: () => { me.sub = "adjust"; renderMonthEnd(); }, see: () => toEntry(),
    pre: () => { presetSalesPre(); tabGo("sales"); },
    bd: () => { state.st = Object.assign(state.st || { cmp: "prev", cmpMonth: null, scope: "all" }, { month }); tabGo("breakdown"); },
    own: () => { const [yy, mm] = month.split("."); state.hc = Object.assign(state.hc || {}, { year: 2000 + (+yy), sub: "journal", month: String(+mm) }); tabGo("honcho"); }
  };
  view.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", (e) => { e.preventDefault(); const f = GO[b.dataset.go]; if (f) f(); }));
  view.querySelectorAll("[data-ack]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await setDoc(doc(col("closings"), month.replace(".", "_")), { month, acks: { [b.dataset.ack]: b.dataset.to === "1" }, updatedAt: serverTimestamp() }, { merge: true });
      await loadClosings(); renderMonthEnd();
    } catch (err) { b.disabled = false; showError("保存に失敗しました：" + (err.code || err.message)); }
  }));
  if ($("cl-close")) $("cl-close").addEventListener("click", async () => {
    if (blockers.length) { $("cl-msg").textContent = `先に ${blockers.join("・")}月度を締めてください（古い月から順に締めます）。下の「まとめて操作」から、まとめて締められます。`; return; }
    const left = [...pend, ...(okBal ? [] : ["貸借の一致（直さないと締められません）"])];
    if (left.length) { $("cl-msg").innerHTML = `<span class="ng">締められません。</span>確認が終わっていない項目：${left.map(esc).join("、")}。内容を確認して、問題がなければ「確認済み」を押してください。`; return; }
    $("cl-close").disabled = true;
    try {
      await closeMonth(month, now, upto.length, { recurring: okRec, points: adj.ok });
      me.justClosed = month; // 締めた直後は、バックアップの案内を出す
      try { await makeCopy(`月次締め ${month}`); me.copyNote = "Firestore内に控えを自動で作りました。"; }
      catch (err) { console.error("[控え]", err); me.copyNote = "Firestore内の控えは作れませんでした（設定→バックアップから手で作れます）。"; }
      renderMonthEnd();
    } catch (err) {
      console.error("[月次締め]", err);
      $("cl-close").disabled = false;
      $("cl-msg").textContent = "失敗しました：" + (err.code || err.message);
    }
  });
  if ($("cl-reopen")) $("cl-reopen").addEventListener("click", async () => {
    if (newer.length) { showError(`先に ${newer.join("・")}月度の締めを解除してください（新しい月から順に解除します）。下の「まとめて操作」から、まとめて解除できます。`); return; }
    if (!window.confirm(`${month}月度の締めを解除します。解除の記録は残ります。よろしいですか？`)) return;
    try { await reopenMonth(month); renderMonthEnd(); } catch (err) { console.error(err); showError("解除に失敗しました：" + (err.code || err.message)); }
  });
  const runClose = async (months, label) => {
    const msg = $("ord-msg");
    if (!months.length) { msg.textContent = "締められる月がありません。"; return; }
    if (!window.confirm(`${months.join("、")}月度を、古い月から順に締めます。\n${label}\nよろしいですか？`)) return;
    try {
      for (const m of months) { const r = missFor(all, vals, adjCfg, m); await closeMonth(m, r.now, r.count, r.manual); }
      setReclose(getReclose().filter((m) => !months.includes(m)));
      try { await makeCopy(`月次締め まとめて ${months[0]}〜${months[months.length - 1]}`); } catch (err) { console.error("[控え]", err); }
      renderMonthEnd();
    } catch (err) { console.error(err); msg.textContent = "失敗しました：" + (err.code || err.message); }
  };
  if ($("ord-closeall")) $("ord-closeall").addEventListener("click", () => {
    const cs = closedSet();
    const pl = closePlan(cs, firstMonth, lastMonth, (m) => missFor(all, vals, adjCfg, m).miss);
    const stop = pl.stopAt ? `${pl.stopAt}月度は、${pl.reason.join("、")}がそろっていないため、ここで止まります。` : "最後の月まで締まります。";
    if (!pl.toClose.length) { $("ord-msg").textContent = pl.stopAt ? stop : "締められる月がありません。"; return; }
    runClose(pl.toClose, stop);
  });
  if ($("ord-reclose")) $("ord-reclose").addEventListener("click", () => {
    const cs = closedSet(), todo = getReclose().filter((m) => !cs.has(m)).sort((p, q) => mIdx(p) - mIdx(q));
    const pl = closePlan(cs, todo[0], todo[todo.length - 1], (m) => (todo.includes(m) ? missFor(all, vals, adjCfg, m).miss : []));
    const list = pl.toClose.filter((m) => todo.includes(m));
    runClose(list, pl.stopAt ? `${pl.stopAt}月度は、${pl.reason.join("、")}がそろっていないため、ここで止まります。` : "解除した月を、すべて締め直します。");
  });
  if ($("ord-reopen")) $("ord-reopen").addEventListener("click", async () => {
    const plan = reopenPlan(month, closedSet());
    if (!plan.length) return;
    if (!window.confirm(`${plan.join("、")}月度の締めを、新しい月から順に解除します。\n解除の記録は残ります。あとで「締め直す」ボタンで元に戻せます。\nよろしいですか？`)) return;
    try {
      for (const m of plan) await reopenMonth(m);
      setReclose([...new Set([...getReclose(), ...plan])]);
      renderMonthEnd();
    } catch (err) { console.error(err); showError("解除に失敗しました：" + (err.code || err.message)); }
  });
  view.querySelectorAll("button[data-goto]").forEach((b) => b.addEventListener("click", () => { me.month = b.dataset.goto; me.date = ""; renderMonthEnd(); }));
}

// 締めた月の一覧（締めた後に変わった月に⚠）
function closedListHtml(all) {
  const list = (state.closings || []).filter((c) => c.status === "closed").sort((p, q) => (p.month < q.month ? 1 : -1));
  if (!list.length) return "";
  return `<section class="panel"><h3><span class="bar"></span>締めた月の一覧</h3><div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>月度</th><th>状態</th><th></th></tr></thead><tbody>
    ${list.map((c) => { const n = diffBalances(c.balances, balancesAt(all, lastDayOf(c.month))).length;
      return `<tr><td>${esc(c.month)}</td><td>${n ? `<span class="ng">⚠ 締めた後に変わった（${n}科目）</span>` : `<span class="ok">✓ 控えと一致</span>`}</td><td><button type="button" class="sub" data-goto="${esc(c.month)}">開く</button></td></tr>`; }).join("")}
    </tbody></table></div></section>`;
}


// 月度の選択肢：いちばん古い記帳の月度から、今月度（または最後の記帳の月度）まで。新しい月を上に並べる
function pickOpts(first, last, cur, cset) {
  const nowM = monthOf(ymd(new Date()));
  let to = mIdx(last) > mIdx(nowM) ? last : nowM;
  if (mIdx(cur) > mIdx(to)) to = cur;
  const from = mIdx(first) < mIdx(cur) ? first : cur;
  const out = [];
  for (let i = mIdx(to); i >= mIdx(from); i--) { const k = mKey(i); const [y, mm] = k.split("."); out.push(`<option value="${k}"${k === cur ? " selected" : ""}>20${y}年${mm}月度${cset.has(k) ? "（締め済）" : ""}</option>`); }
  return out.join("");
}
// 未払い関係（借入金の返済・未払費用・買掛金）で、その月度までに払うはずなのに払っていないもの
function payPending(all, month) {
  const a41 = accByNo(41), a40 = accByNo(40);
  if (!a41 || !a40) return { loans: [], accrued: [], payable: [], count: 0 };
  return pendingForMonth(all, state.loans || [], { accrued: a41.id, payable: a40.id }, month, accrualOpts(), payeeName);
}
// 事業主貸・事業主借の動き／取引先なし・分野なしの仕訳の件数（確認用の項目）
export function ownerBlank(all, month) {
  const vs = all.filter((v) => v.month === month && !v.deleted);
  const a91 = accByNo(91), a92 = accByNo(92);
  const mv = (acc, side) => { let n = 0, sum = 0; vs.forEach((v) => { const ls = (v.lines || []).filter((l) => acc && l.accId === acc.id); if (ls.length) { n++; ls.forEach((l) => { sum += (l.side === side ? 1 : -1) * l.amount; }); } }); return { n, sum }; };
  const own = { kari: mv(a91, "debit"), kasi: mv(a92, "credit") };
  const noParty = vs.filter((v) => !v.partyId).length, noField = vs.filter((v) => !v.fieldId).length;
  return { own, ownOk: own.kari.n === 0 && own.kasi.n === 0, noParty, noField, blankOk: noParty === 0 && noField === 0, total: vs.length };
}

// 月ごとの「締める前のチェック」（締めの画面と同じ中身。まとめて締めるときに使う）
function missFor(all, vals, adjCfg, month) {
  const end = lastDayOf(month), miss = [];
  const acks = ((state.closings || []).find((c) => c.month === month) || {}).acks || {};
  const upto = all.filter((v) => v.date <= end);
  let dr = 0, cr = 0, bad = 0;
  upto.forEach((v) => {
    const d = v.lines.filter((l) => l.side === "debit").reduce((s, l) => s + l.amount, 0), c = v.lines.filter((l) => l.side === "credit").reduce((s, l) => s + l.amount, 0);
    dr += d; cr += c; if (d !== c) bad++;
  });
  const now = balancesAt(all, end);
  const recTodo = [...carriedIn(state.recurring || [], month, all, "9999-12-31"), ...monthStatus(state.recurring || [], month, all, "9999-12-31")].filter((s) => !s.done && (s.carried || !s.next));
  const okSal = !!all.find((v) => v.month === month && v.kind === "salary" && !v.deleted && !/^bonus_/.test(v.id || ""));
  const bnTodo = schedule(all, listBnpl(), "9999-12-31").filter((r) => monthOf(r.due) === month && !r.paid && r.planned !== 0);
  const pre = isPre(month);
  const evalMiss = pre ? (warnOn() && !evalFound(all, month, accByNo) ? [1] : []) : EVAL_NOS.map(accByNo).filter((a) => a && !a.hidden && (now[a.id] || 0) !== 0)
    .filter((a) => !vals.some((x) => x.id === `${a.id}_${end}`) && !all.some((v) => v.id === evalId(a.id, month)));
  const negCash = state.accounts.filter((a) => a.kind === "asset" && a.category === "現金・預金" && (now[a.id] || 0) < 0);
  const adj = pre ? { ok: true, todo: [] } : adjustStatus(all, month, adjCfg), alc = allocStatus(all, month), hasAlloc = (state.allocAccs || []).length > 0;
  if (bdMissing(all, month).length && !acks.bd) miss.push("貸借内訳");
  if (recTodo.length && !acks.rec) miss.push("定期支払の記帳");
  if (!okSal && !acks.sal) miss.push("給与の記帳");
  if (bnTodo.length && !acks.bn) miss.push("後払いの引き落とし");
  if (pendingDrafts(end).length && !acks.dep) miss.push("月割り償却");
  if (evalMiss.length && !acks.eval) miss.push("評価替え");
  if (negCash.length && !acks.neg) miss.push("現金・預金のマイナス");
  if (payPending(all, month).count && !acks.pay) miss.push("未払い関係の支払い");
  { const ob = ownerBlank(all, month); if (!ob.ownOk && !acks.own) miss.push("事業主貸・事業主借の確認"); if (!ob.blankOk && !acks.blank) miss.push("取引先なし・分野なしの仕訳"); }
  if (!adj.ok && !acks.adj) miss.push("残高合わせ");
  if (hasAlloc && !alc.ok && !acks.alc) miss.push("按分");
  if (!(dr === cr && bad === 0)) miss.push("貸借の一致");
  return { miss, now, count: upto.length, manual: { recurring: recTodo.length === 0, points: adj.ok } };
}
const RECLOSE_KEY = "my-ledger-reclose";
const getReclose = () => { try { return JSON.parse(localStorage.getItem(RECLOSE_KEY) || "[]"); } catch (e) { return []; } };
const setReclose = (a) => { try { localStorage.setItem(RECLOSE_KEY, JSON.stringify(a)); } catch (e) { /* 保存できなくても続ける */ } };
const closedSet = () => new Set((state.closings || []).filter((c) => c.status === "closed").map((c) => c.month));

export async function closeMonth(month, balances, count, manual) {
  await setDoc(doc(col("closings"), month.replace(".", "_")), {
    month, status: "closed", closedAt: serverTimestamp(), balances, voucherCount: count, manual,
    history: arrayUnion({ at: Date.now(), act: "締める" })
  }, { merge: true });
  await loadClosings();
}
export async function reopenMonth(month) {
  await setDoc(doc(col("closings"), month.replace(".", "_")), { month, status: "open", reopenedAt: serverTimestamp(), history: arrayUnion({ at: Date.now(), act: "解除" }) }, { merge: true });
  await loadClosings();
}
