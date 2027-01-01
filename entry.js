// 記帳画面（入力欄と仕訳の一覧）
import { subBalances, ASK_NOS } from "./subbal.js?v=0.2I69";
import { listFor, activeFor, subName, taxFor } from "./subcore.js?v=0.2I69";
import { addSub } from "./subaccounts.js?v=0.2I69";
import { loadAssets, state, col, db, loadParties, loadVouchers, fetchMonthVouchers, loadRecurring, loadAllVouchers } from "./state.js?v=0.2I69";
import { downloadFullBackup } from "./backup.js?v=0.2I69";
import { renderDeprBanner, askDeprChange, afterDeprEdit } from "./assets.js?v=0.2I69";
import { printSelectedOnly } from "./print.js?v=0.2I69";
import { openBulkEdit } from "./bulkedit.js?v=0.2I69";
import { renderSideBal } from "./sidebal.js?v=0.2I69";
import { renderSideBud } from "./sidebud.js?v=0.2I69";
import { attachHist, loadInputHist, recordInput } from "./histui.js?v=0.2I69";
import { savePatterns } from "./patsettings.js?v=0.2I69";
import { isSalAcc, getNoSal, setNoSal, noSalBox } from "./nosal.js?v=0.2I69";
import { sameAsLast } from "./inputhist.js?v=0.2I69";
import { kindChip, isMonthEndVoucher, isLastDayOfMonth } from "./kinds.js?v=0.2I69";
export const SAME_REASONS = [["alloc", "家事按分（生活で払った費用の事業分を、経費にする）"], ["allocback", "按分のやり直し・戻し"], ["bizlife", "事業と生活の付け替え"], ["asset", "固定資産の事業への用途変更"], ["taxoff", "税の充当（還付金・過誤納金を納付に充てる）"], ["taxrate", "税率の付け替え（8%・10%の訂正）"], ["cancel", "返品・値引き・取消"], ["party", "分野・取引先の付け替え"], ["yearend", "期末の調整（事業割合の改定など）"], ["other", "その他（自分で理由を書く。書かなくても登録できます）"]];
import { ensureCal, bandHtml, importCalendar, importedAt } from "./calendar.js?v=0.2I69";
import { isBizExpense, newShoNo, renderShoView, renderShoBanner } from "./shoken.js?v=0.2I69";
import { renderRecBanner } from "./recurring.js?v=0.2I69";
import { renderSalesBanner } from "./salesbook.js?v=0.2I69";
import { askClosedConfirm } from "./monthend.js?v=0.2I69";
import { isClosed } from "./state.js?v=0.2I69";
import { $, esc, norm, hk, yen, parseAmount, WD, ymd, monthOf, shiftMonth, firstDayOf, accChip, openModal, closeModal }
  from "./util.js?v=0.2I69";
import { candidates, relevantNos } from "./settle.js?v=0.2I69";
import { createCombo } from "./combo.js?v=0.2I69";
import { listTickets, ticketById } from "./tickets.js?v=0.2I69";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, increment, arrayUnion, deleteField }
  from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { patternsOf, sortPatterns, describePattern, addPattern, fromTemplate } from "./patterns.js?v=0.2I69";

// ---------- 候補の作り方 ----------
// 印（定期支払の目印）の意味。マウスを重ねると出る案内に使う
const MARK_TIP = { "☆": "☆ 定額：毎月同じ金額の支払い（家賃・保険料など）", "★": "★ 変動：毎月かかるが金額が変わる支払い（電気・ガスなど）", "◆": "◆ 外貨：ドルなど外貨建ての毎月の支払い", "◇": "◇ 年払い：年に1回まとめて払う支払い" };
const MARK_ALL = "印は定期支払の目印です。\n" + Object.values(MARK_TIP).join("\n") + "\n印を付けた仕訳は、定期支払の「記帳したか」のお知らせや見込みの計算に使われます。";

const isBlank = (a) => a.name.startsWith("（") || a.name === "ー";

function accountItems() {
  return state.accounts.filter((a) => !a.hidden && !isBlank(a)).map((a) => ({
    id: a.id, no: a.no, name: a.name, kana: a.kana || "", count: 0, boost: false, html: accChip(a)
  }));
}

// 学習用：損益の科目（費用・収益）があれば、それだけを数える
function statAccIds(ids) {
  const u = [...new Set((ids || []).filter(Boolean))];
  const pl = u.filter((id) => { const a = state.accountsById[id]; return a && (a.kind === "expense" || a.kind === "revenue"); });
  return pl.length ? pl : u;
}

// 分野：選んだ科目でよく使った順（絞り込みはしない）
function fieldItems(accIds) {
  const ids = statAccIds(accIds);
  const st = state.stats.accField;
  return state.fields.filter((f) => !f.hidden).map((f) => ({
    id: f.id, no: f.no, name: f.name, kana: "", boost: false,
    count: ids.reduce((sum, a) => sum + (st[a + "__" + f.id] || 0), 0),
    html: `<span class="fd"><b>${esc(f.no)}</b>${esc(hk(f.name))}</span>`
  }));
}

// 取引先：選んだ分野でよく使った順。分野が空なら、使用回数の順
function partyItems(fieldId) {
  const st = state.stats.fieldParty;
  return state.parties.filter((p) => !p.hidden).map((p) => {
    const pair = fieldId ? st[fieldId + "__" + p.id] || 0 : 0;
    return {
      id: p.id, no: null, name: p.name, kana: p.kana || "", count: pair * 1000 + (p.count || 0),
      boost: !!(fieldId && ((p.fieldIds || []).includes(fieldId) || pair > 0)),
      spot: !!p.spot,
      html: `<span class="pn">${esc(hk(p.name))}${p.spot ? ' <span class="spot">スポット</span>' : ""}</span><span class="cnt">${p.count || 0}回</span>`
    };
  });
}

// その取引先で、いちばんよく使った分野
function bestFieldOf(p) {
  let best = null, n = 0;
  Object.entries(state.stats.fieldParty).forEach(([k, v]) => {
    const [fid, pid] = k.split("__");
    if (pid === p.id && v > n && state.fieldsById[fid]) { best = fid; n = v; }
  });
  return best || (p.fieldIds || []).find((f) => state.fieldsById[f]) || (p.last && p.last.fieldId) || null;
}

const accLabel = (id) => {
  const a = state.accountsById[id];
  return a ? `${a.no} ${a.name}` : "";
};
const fieldLabel = (id) => {
  const f = state.fieldsById[id];
  return f ? `${f.no} ${hk(f.name)}` : "";
};
const partyLabel = (id) => {
  const p = state.partiesById[id];
  return p ? hk(p.name) : "";
};

function maxSeq(list) {
  // 削除済みの伝番も含める（戻したときにぶつからないように、番号は使い回さない）
  return Math.max(list.maxSeqAll || 0, list.reduce((m, v) => Math.max(m, v.seq || 0), 0));
}

function defaultDate() {
  if (state.lastDate && monthOf(state.lastDate) === state.month) return state.lastDate;
  const t = ymd(new Date());
  return monthOf(t) === state.month ? t : firstDayOf(state.month);
}

function isSimple(v) {
  const d = v.lines.filter((l) => l.side === "debit");
  const c = v.lines.filter((l) => l.side === "credit");
  return d.length === 1 && c.length === 1;
}

// ---------- 入力フォーム（上の入力欄と、修正の画面で共通） ----------
// ふだんは「1行入力」。「＋行を追加」（Ctrl+↓）を押すと、複合仕訳の「行ごとの入力」に切り替わる。
let entryApi = null; // 上の入力欄に、定期支払などの下書きを入れるための入口

function mountVoucherForm(root, { voucher = null, onSaved, onCancel, onDeleted, onCopy }) {
  const isEdit = !!voucher;
  let draftRecId = null;
  root.innerHTML = `
    ${isEdit ? "" : '<div class="draftbar" data-k="draftbar" hidden></div>'}
    <div class="vgrid">
      <div class="in c2"><label>日付</label><input type="date" data-k="date"></div>
      <div class="in c1"><label>伝番</label><div class="box seq" data-k="seq"></div></div>
      <div class="in c1 simple"><label>税率</label>
        <select data-k="tax"><option value="0">ー</option><option value="1">1%</option><option value="8">8%</option><option value="10">10%</option></select></div>
      <div class="in c2 simple"><label>借方</label><div data-k="debit"></div></div>
      <div class="in c2 simple"><label>貸方</label><div data-k="credit"></div></div>
      <div class="in c2"><label>分野</label><div data-k="field"></div></div>
      <div class="in c2"><label>取引先</label><div data-k="party"></div></div>
      <div class="in c2 simple" data-k="subwrap" hidden><label>補助科目</label><div class="subbox" data-k="subbox"></div></div>
      <div class="in c7 simple"><label>摘要</label><input type="text" data-k="memo" autocomplete="off"></div>
      <div class="in c2 simple"><label>金額</label><input type="text" inputmode="numeric" data-k="amount" class="amt" autocomplete="off"></div>
      <div class="in c2 simple"><label>事業／生活</label>
        <select data-k="biz"><option value="life">生活</option><option value="biz">事業</option><option value="split">按分</option></select></div>
      <div class="in c1"><label title="${MARK_ALL}">印 <span class="note" title="${MARK_ALL}">?</span></label>
        <select data-k="mark" title="${MARK_ALL}"><option value="" title="印なし（定期支払の目印を付けない）">ー</option>${["☆", "★", "◆", "◇"].map((m) => `<option title="${MARK_TIP[m]}">${m}</option>`).join("")}</select></div>
      <div class="in c3" data-k="viawrap" hidden><label>後払い（41 未払費用のとき）</label><select data-k="via"></select></div>
      <div class="in c3" data-k="bizamtwrap" hidden><label>事業にする側の金額（残りが生活）</label><input type="text" inputmode="numeric" data-k="bizamt" class="amt" autocomplete="off"></div>
      <div class="in c5" data-k="bizmemowrap" hidden><label>生活のほうの摘要（空なら上の摘要と同じ）</label><input type="text" data-k="bizmemo" autocomplete="off"></div>
    </div>
    <div class="patbar" data-k="patbar" hidden></div>
    <div class="patbar candbar" data-k="candbar" hidden></div>
    <div class="patbar ticketbar" data-k="ticketbar" hidden>
      <span class="note">商品券：</span>
      <select data-t="id" aria-label="券"></select>
      <input type="text" inputmode="numeric" data-t="qty" class="amt" placeholder="枚数" autocomplete="off" style="width:70px">
      <span data-t="paidwrap" hidden><span class="note">実際に払った額</span> <input type="text" inputmode="numeric" data-t="paid" class="amt" placeholder="額面と同じなら空" autocomplete="off" style="width:130px"></span>
      <span class="note" data-t="note"></span>
    </div>
    <div class="patbar assetbar" data-k="assetbar" hidden>
      <b data-a="title"></b>
      <input type="text" data-a="name" placeholder="品名（例：キーボード）" autocomplete="off" style="width:220px">
      <span class="note">償却の回数</span><input type="text" inputmode="numeric" data-a="count" class="amt" autocomplete="off" style="width:70px">
      <span class="note">開始月</span><input type="month" data-a="start">
      <span class="note" data-a="note"></span>
    </div>
    <div class="lines" data-k="lines" hidden>
      <div class="lcols">
        <div class="lcol" data-side="debit">
          <h4>借方<span class="note">（増えるもの・使ったもの）</span></h4>
          <div data-k="rows-debit"></div>
          <button type="button" class="sub" data-k="add-debit">＋ 借方を追加</button>
          <div class="ltot"><span>借方計</span><b class="num" data-k="dtot">¥0</b></div>
        </div>
        <div class="lcol" data-side="credit">
          <h4>貸方<span class="note">（減るもの・払い方）</span></h4>
          <div data-k="rows-credit"></div>
          <button type="button" class="sub" data-k="add-credit">＋ 貸方を追加</button>
          <div class="ltot"><span>貸方計</span><b class="num" data-k="ctot">¥0</b></div>
        </div>
      </div>
      <div class="lfoot" data-k="balance"></div>
    </div>
    <div class="vactions">
      <button type="button" class="primary" data-k="save">${isEdit ? "保存" : "登録"}</button>
      <label class="remember" data-k="mewrap" title="月末の日付の仕訳に、チェックを入れると、一覧の「月次決算」の帯の下に並びます"><input type="checkbox" data-k="me"> 月次決算の仕訳</label>
      <label class="remember" data-k="rememberwrap" hidden><input type="checkbox" data-k="remember"> <span data-k="rememberlabel"></span></label>
      ${isEdit ? "" : '<button type="button" class="sub" data-k="same" title="直前に登録した仕訳と同じ内容を入力欄に入れます（登録はまだしません）">前回と同じ仕訳</button>'}
      <button type="button" class="sub" data-k="addline">＋ 行を追加</button>
      ${isEdit ? "" : '<button type="button" class="sub" data-k="preview">プレビュー</button>'}
      ${isEdit ? "" : '<button type="button" class="sub" data-k="park" title="入力途中の内容を、あとで続きから入力できるように保存します">一時保存</button>'}
      ${isEdit ? "" : '<button type="button" class="sub" data-k="clear" title="入力した内容を全部消して、最初の状態に戻します">入力を全部消す</button>'}
      ${isEdit ? "" : '<label class="remember" title="チェックすると、Enterや「登録」を押しても、先にプレビューが開きます"><input type="checkbox" data-k="pvreq"> 登録の前に、必ずプレビューを見る</label>'}
      ${isEdit ? '<button type="button" class="sub" data-k="copy" title="この内容を、新しい仕訳の入力欄に写します（登録はまだしません）">複写</button>' : ""}
      ${isEdit ? '<button type="button" class="sub" data-k="cancel">キャンセル</button>' : ""}
      ${isEdit ? '<button type="button" class="danger" data-k="delete">削除</button>' : ""}
      <span class="vmsg" data-k="msg"></span>
      <span class="note hint">${isEdit ? "" : "Enter：次の欄へ（金額でEnter：登録）　Ctrl＋↓：行を追加（複合仕訳）"}</span>
    </div>`;
  const q = (k) => root.querySelector(`[data-k="${k}"]`);
  const dateEl = q("date"), seqEl = q("seq"), taxEl = q("tax"), memoEl = q("memo");
  const meEl = q("me"), meWrap = q("mewrap");
  const pickInto = (el) => (x) => { el.value = String(x); el.dispatchEvent(new Event("input", { bubbles: true })); el.focus(); };
  attachHist(memoEl.closest(".in"), "memo", { fid: () => (typeof field !== "undefined" && field.getValue().id) || "", pick: pickInto(memoEl) });
  attachHist(q("amount").closest(".in"), "amt", { pick: pickInto(q("amount")) });
  if (voucher && voucher.kind && voucher.kind !== "monthend") meWrap.hidden = true; // 自動で作った仕訳は、種別で決まる
  else if (voucher && voucher.kind === "monthend") meEl.checked = true;
  const amountEl = q("amount"), markEl = q("mark"), msgEl = q("msg"), saveBtn = q("save");
  const bizEl = q("biz"), bizAmtEl = q("bizamt"), bizAmtWrap = q("bizamtwrap");
  const bizMemoEl = q("bizmemo"), bizMemoWrap = q("bizmemowrap");
  const simpleEls = root.querySelectorAll(".simple");
  const candbar = q("candbar");
  let candSeq = 0;
  // 商品券（21）の記帳：券と枚数を選ぶと、金額が入り、仕訳の行に line.ticket が付く
  // ----- 固定資産：記帳と同時に「月割り償却」へ登録する（新しい仕訳だけ） -----
  const assetbar = q("assetbar");
  const aEl = (k) => assetbar.querySelector(`[data-a="${k}"]`);
  const isFixed = (id) => { const a = state.accountsById[id]; return !!a && a.category === "固定資産" && a.no !== 31; };
  function assetTarget() { // 借方の固定資産の行（最初の1行）
    if (isEdit) return null;
    const cands = detail ? rows.filter((r) => r.sideEl.value === "debit").map((r) => ({ accId: r.acc.getValue().id, amount: parseAmount(r.amountEl.value) })) : [{ accId: debit.getValue().id, amount: parseAmount(amountEl.value) }];
    return cands.find((x) => x.accId && isFixed(x.accId)) || null;
  }
  const assetStart = () => aEl("start").value || (dateEl.value || "").slice(0, 7);
  function updateAsset() {
    const t = assetTarget();
    assetbar.hidden = !t;
    if (!t) return;
    const a = state.accountsById[t.accId];
    aEl("title").textContent = `${a.no} ${a.name}：月割り償却に登録`;
    const n = parseInt(aEl("count").value, 10);
    aEl("note").textContent = aEl("name").value.trim() && n > 0 && t.amount > 0 ? `${n}回（毎月 約 ¥${yen(Math.floor(t.amount / n))}）。記帳すると自動で登録します。` : "品名と回数を入れると、記帳と同時に登録します。";
    if (!aEl("start").value && dateEl.value) aEl("start").value = dateEl.value.slice(0, 7);
  }
  assetbar.addEventListener("input", updateAsset);
  amountEl.addEventListener("input", () => { if (!assetbar.hidden) updateAsset(); });
  function clearAsset() { aEl("name").value = ""; aEl("count").value = ""; aEl("start").value = ""; assetbar.hidden = true; }
  // 保存の直前に呼ぶ。null＝やめる、{}＝登録しない、{asset}＝登録する
  function planAsset(lines) {
    const t = isEdit ? null : lines.find((l) => l.side === "debit" && isFixed(l.accId));
    if (!t) return {};
    const name = aEl("name").value.trim(), count = parseInt(aEl("count").value.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248)), 10);
    if (!name || !(count >= 1) || !assetStart()) {
      return window.confirm("固定資産の品名・償却の回数が入っていないので、月割り償却には登録されません。\n\nこのまま記帳しますか？（キャンセルで戻って入力できます）") ? {} : null;
    }
    const ym = assetStart(), id = "as_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const exp = state.accounts.find((x) => x.no === 74);
    if (!exp) return {};
    t.sub = { id, name };
    return { asset: { id, data: { name, memo: t.memo || "", acquiredDate: dateEl.value, amount: t.amount, assetAccId: t.accId, expenseAccId: exp.id,
      method: "count", count, monthly: 0, firstAmount: 0, perDay: 0, roundUnit: 1, roundMode: "floor", remainderTo: "last",
      startMonth: ym.slice(2, 4) + "." + parseInt(ym.slice(5, 7), 10), bookedThrough: "", status: "active", biz: t.biz === "biz" ? "biz" : "life", posted: [] } } };
  }
  const ticketbar = q("ticketbar");
  const tEl = (k) => ticketbar.querySelector(`[data-t="${k}"]`);
  let tk = { id: "", qty: 0, paid: 0 }, tkAuto = null;
  const a21id = () => (state.accounts.find((a) => a.no === 21) || {}).id || "";
  function side21() {
    const id = a21id(); if (!id) return null;
    if (detail) { const r = rows.find((x) => x.acc.getValue().id === id); return r ? { side: r.sideEl.value, row: r } : null; }
    if (debit.getValue().id === id) return { side: "debit" };
    if (credit.getValue().id === id) return { side: "credit" };
    return null;
  }
  function updateTicket() {
    const s = side21();
    ticketbar.hidden = !s;
    if (!s) return;
    const ts = listTickets().filter((t) => !t.partyIds || !t.partyIds.length || !party.getValue().id || t.partyIds.includes(party.getValue().id) || t.id === tk.id);
    const sel = tEl("id");
    sel.innerHTML = `<option value="">（券を指定しない）</option>` + ts.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}（${yen(t.faceValue)}）</option>`).join("");
    sel.value = tk.id;
    if (tEl("qty") !== document.activeElement) tEl("qty").value = tk.qty ? String(tk.qty) : "";
    const t = ticketById(tk.id), face = t ? t.faceValue * (tk.qty || 0) : 0;
    tEl("paidwrap").hidden = !(!detail && s.side === "debit" && t);
    if (tEl("paid") !== document.activeElement) tEl("paid").value = tk.paid ? String(tk.paid) : "";
    let note = "";
    if (!listTickets().length) note = "券の台帳が空です（設定の「商品券」で登録）。金額だけの記帳もできます。";
    else if (t && tk.qty > 0) {
      if (!detail && s.side === "debit") note = tk.paid > 0 && tk.paid < face ? `額面 ¥${yen(face)}。差額 ¥${yen(face - tk.paid)} は 84 商品評価益にします。` : `額面 ¥${yen(face)}。`;
      else if (!detail) { const a = parseAmount(amountEl.value); note = a > 0 && a < face ? `額面 ¥${yen(face)}。金額欄が少ないので、差額 ¥${yen(face - a)} は 85 商品評価損にします（お釣りの出ない券）。` : `額面 ¥${yen(face)}。`; }
      else note = `額面 ¥${yen(face)}。差額の行（84／85）は、行を追加して入れてください。`;
    }
    tEl("note").textContent = note;
  }
  function fillTicketAmount() {
    const t = ticketById(tk.id); if (!t || !(tk.qty > 0)) return;
    const face = String(t.faceValue * tk.qty), s = side21(); if (!s) return;
    const el = detail ? (s.row && s.row.amountEl) : amountEl;
    if (el && (el.value === "" || el.value === tkAuto)) { el.value = face; tkAuto = face; if (detail) updateBalance(); }
  }
  ticketbar.addEventListener("change", (e) => {
    const k = e.target.dataset.t;
    if (k === "id") { tk.id = e.target.value; if (!tk.qty && tk.id) tk.qty = 1; fillTicketAmount(); updateTicket(); }
  });
  ticketbar.addEventListener("input", (e) => {
    const k = e.target.dataset.t;
    if (k === "qty") { tk.qty = parseAmount(e.target.value) || 0; fillTicketAmount(); updateTicket(); }
    else if (k === "paid") { tk.paid = parseAmount(e.target.value) || 0; updateTicket(); }
  });
  amountEl.addEventListener("input", () => { if (!ticketbar.hidden) updateTicket(); });
  // 券の指定を、仕訳の行に反映する（買う：額面で借方21／安く買えば差額は84、使う：額面で貸方21／額面より安い買い物の差額は85）
  function applyTicket(lines) {
    const id = a21id(), idx = lines.findIndex((l) => l.accId === id);
    if (idx < 0 || !tk.id) return { lines };
    const t = ticketById(tk.id);
    if (!t) return { error: "選んだ券が台帳にありません。" };
    if (!(tk.qty > 0)) return { error: "券の枚数を入れてください。" };
    const L = lines[idx], face = t.faceValue * tk.qty;
    L.ticket = { id: t.id, qty: tk.qty, name: t.name };
    if (!detail) {
      const other = lines.find((l, i) => i !== idx);
      const mk = (side, no, amount, memo) => ({ side, accId: (state.accounts.find((a) => a.no === no) || {}).id, amount, tax: 0, memo, tags: [], biz: "life" });
      if (L.side === "debit") {
        const paid = tk.paid > 0 ? tk.paid : face;
        if (paid > face) return { error: "実際に払った額が額面より多いです。券の額面を確かめてください。" };
        L.amount = face; other.amount = paid;
        if (paid < face) lines.push(mk("credit", 84, face - paid, "商品券 安く買った差額"));
      } else {
        const a = other.amount;
        if (a > face) return { error: `額面 ¥${yen(face)} より金額が大きいです。足りない分は「行を追加」して、現金などを入れてください。` };
        L.amount = face;
        if (a < face) lines.push(mk("debit", 85, face - a, "商品券 額面との差（お釣りなし）"));
      }
    }
    return { lines };
  }
  // ----- 税率を日付に合わせる（飲食の 8%⇔1%） -----
  const noOfId = (id) => (state.accountsById[id] || {}).no;
  function retax() {
    const date = dateEl.value;
    if (detail) rows.forEach((r) => { const t = String(taxFor(parseInt(r.taxEl.value, 10) || 0, date, noOfId(r.acc.getValue().id))); if (r.taxEl.value !== t) r.taxEl.value = t; });
    else {
      const no = [debit.getValue().id, credit.getValue().id].map(noOfId).find((n) => n >= 50 && n <= 53);
      const t = String(taxFor(parseInt(taxEl.value, 10) || 0, date, no));
      if (taxEl.value !== t) taxEl.value = t;
    }
  }
  dateEl.addEventListener("change", retax);
  // ----- 補助科目 -----
  const subWrap = q("subwrap"), subBox = q("subbox");
  let sv = { debit: null, credit: null }; // { accId, id, name }
  const comboOf = (side) => (side === "debit" ? debit : credit);
  const simpleSubOf = (side) => { const x = sv[side]; return x && x.accId === comboOf(side).getValue().id ? { id: x.id, name: x.name } : null; };
  let subLoading = false;
  function subRemain(a) {
    if (!["asset", "liability"].includes(a.kind) || a.no === 21 || a.no === 24) return null;
    if (!state.allVouchers) { if (!subLoading) { subLoading = true; loadAllVouchers().then(() => updateSub()).catch(() => {}).finally(() => { subLoading = false; }); } return null; }
    const d = dateEl.value || "9999-12-31";
    return subBalances(state.allVouchers, a, (parseInt(d.slice(0, 4), 10) - 2000) * 12 + parseInt(d.slice(5, 7), 10) - 1, undefined, undefined, voucher && voucher.id);
  }
  function subOptions(a, cur) {
    const list = activeFor(a.no);
    if (cur && !list.some((s) => s.id === cur.id)) { const s = listFor(a.no).find((x) => x.id === cur.id); list.push(s || { id: cur.id, name: cur.name }); }
    const bal = subRemain(a); // 貸借の科目は、いまの残高も出す
    return `<option value="">（補助なし）</option>` + list.map((s) => `<option value="${esc(s.id)}"${cur && cur.id === s.id ? " selected" : ""}>${esc(s.name)}${bal && bal[s.name] ? `（残 ${yen(bal[s.name])}）` : ""}</option>`).join("") + `<option value="+">＋ 新しく追加…</option>`;
  }
  // 選んだ値を done(sub, 税率) で返す。「新しく追加」は名前を聞いて一覧に足す
  async function pickSub(accId, value, done) {
    const a = state.accountsById[accId]; if (!a) return;
    if (value !== "+") { const s = listFor(a.no).find((x) => x.id === value); return done(s ? { accId, id: s.id, name: s.name } : null, s ? s.tax : 0); }
    const n = (window.prompt(`${a.no} ${a.name} に追加する補助科目の名前`) || "").trim();
    if (!n) return done(null, 0);
    try { const s = await addSub(a.no, n); done({ accId, id: s.id, name: s.name }, s.tax); }
    catch (err) { msg("補助科目の追加に失敗しました：" + (err.code || err.message)); done(null, 0); }
  }
  function updateSub() {
    if (detail) { subWrap.hidden = true; return; }
    const sides = ["debit", "credit"].map((side) => ({ side, accId: comboOf(side).getValue().id })).filter((x) => { const a = state.accountsById[x.accId]; return a && (activeFor(a.no).length || (sv[x.side] && sv[x.side].accId === x.accId)); });
    subWrap.hidden = !sides.length;
    const memoIn = memoEl.closest(".in");
    memoIn.classList.remove("c7", "c5", "c3");
    memoIn.classList.add(sides.length === 0 ? "c7" : sides.length === 1 ? "c5" : "c3");
    subWrap.classList.toggle("c4", sides.length === 2); subWrap.classList.toggle("c2", sides.length !== 2);
    subBox.innerHTML = sides.map((x) => `<select data-side="${x.side}" aria-label="${x.side === "debit" ? "借方" : "貸方"}の補助科目" title="${x.side === "debit" ? "借方" : "貸方"}の補助科目">${subOptions(state.accountsById[x.accId], sv[x.side] && sv[x.side].accId === x.accId ? sv[x.side] : null)}</select>`).join("") +
      (sides.length === 1 ? `<button type="button" class="sub" data-split="${sides[0].side}" title="金額を補助科目ごとに分ける">内訳</button>` : "");
  }
  subBox.addEventListener("change", (e) => {
    const side = e.target.dataset.side; if (!side) return;
    pickSub(comboOf(side).getValue().id, e.target.value, (v, tax) => { sv[side] = v; if (tax) { taxEl.value = String(taxFor(tax, dateEl.value, noOfId(comboOf(side).getValue().id))); taxTouched = true; } updateSub(); });
  });
  subBox.addEventListener("click", (e) => { const b = e.target.closest("button[data-split]"); if (b) openSplit(b.dataset.split); });
  // 合計額を補助科目ごとに分ける。入れなかった残りは、選んでいる補助科目（なければ一番上）に入る
  function openSplit(side) {
    const total = parseAmount(amountEl.value);
    if (!(total > 0)) return msg("先に、合計の金額を入れてください。");
    const accId = comboOf(side).getValue().id, a = state.accountsById[accId], list = activeFor(a.no);
    const restSub = list.find((s) => sv[side] && sv[side].accId === accId && s.id === sv[side].id) || list[0];
    openModal(`<div class="dialog" role="dialog" aria-modal="true" style="max-width:620px">
      <h2>内訳を分ける　${esc(a.no + " " + a.name)}　¥${yen(total)}</h2>
      <p class="note">分けたいものだけ金額（税込）を入れます。残りは「${esc(restSub.name)}」に自動で入ります。</p>
      <table class="tbl mtbl"><thead><tr><th>補助科目</th><th>金額</th><th>摘要（なくてもよい）</th></tr></thead><tbody>
      ${list.map((s) => `<tr data-id="${esc(s.id)}"><td>${esc(s.name)}${s.tax ? ` <span class="note">${taxFor(s.tax, dateEl.value, a.no)}%</span>` : ""}</td><td><input type="text" inputmode="numeric" class="sp-amt" style="width:110px;text-align:right"${s.id === restSub.id ? ' disabled placeholder="残り"' : ""}></td><td><input type="text" class="sp-memo" style="width:100%"></td></tr>`).join("")}
      </tbody></table><p class="note" id="sp-msg"></p>
      <div class="actions"><button type="button" class="sub" id="sp-cancel">やめる</button><button type="button" class="primary" id="sp-ok">この内訳にする</button></div></div>`);
    const trs = () => [...document.querySelectorAll("#modal tr[data-id]")];
    const amt = (tr) => parseAmount(tr.querySelector(".sp-amt").value) || 0;
    const rest = () => total - trs().filter((tr) => tr.dataset.id !== restSub.id).reduce((s, tr) => s + amt(tr), 0);
    const show = () => { const n = rest(); $("sp-msg").textContent = n < 0 ? `合計より ¥${yen(-n)} 多いです。` : `残り（${restSub.name}）：¥${yen(n)}`; };
    show();
    $("modal").oninput = show;
    const close = () => { $("modal").oninput = null; closeModal(); };
    $("sp-cancel").onclick = close;
    $("sp-ok").onclick = () => {
      const n = rest(); if (n < 0) return show();
      const bz = bizEl.value === "biz" ? "biz" : "life", memo = memoEl.value.trim(), tax = parseInt(taxEl.value, 10) || 0;
      const parts = trs().map((tr) => { const s = list.find((x) => x.id === tr.dataset.id); return { side, accId, amount: s.id === restSub.id ? n : amt(tr), tax: taxFor(s.tax || tax, dateEl.value, a.no), memo: tr.querySelector(".sp-memo").value.trim() || memo, biz: bz, sub: { id: s.id, name: s.name } }; }).filter((l) => l.amount > 0);
      const os = side === "debit" ? "credit" : "debit";
      const other = { side: os, accId: comboOf(os).getValue().id, amount: total, tax: 0, memo: "", biz: bz, sub: simpleSubOf(os) };
      close();
      enterDetail([...parts, other]);
    };
  }

  // 精算になりそうな科目（貸方が売掛金・仮払金・仮払交通費／借方が仮受金・前受金・未払費用）のとき、残っている取引先と残高を出す
  async function updateCand() {
    updateTicket();
    updateSub();
    updateAsset();
    const my = ++candSeq;
    const noOf = (id) => { const a = state.accountsById[id]; return a ? a.no : -1; };
    const dn = [], cn = [];
    if (detail) rows.forEach((r) => { const n = noOf(r.acc.getValue().id); (r.sideEl.value === "credit" ? cn : dn).push(n); });
    else { dn.push(noOf(debit.getValue().id)); cn.push(noOf(credit.getValue().id)); }
    const nos = relevantNos(dn, cn);
    if (!nos.length) { candbar.hidden = true; candbar.innerHTML = ""; return; }
    let list; try { list = await loadAllVouchers(); } catch (err) { console.error("[精算の候補]", err); return; }
    if (my !== candSeq) return;
    const cs = candidates(list, nos);
    candbar.hidden = cs.length === 0;
    candbar.innerHTML = cs.map((c) => `<span class="note">${esc(c.no + " " + c.accName)}が残っている取引先（押すと取引先に入ります）：</span>` + c.rows.map((r) => `<button type="button" class="pat" data-pid="${esc(r.partyId)}">${esc(hk(r.name))}<span class="n">¥${yen(r.amt)}</span></button>`).join("")).join("<br>");
  }
  candbar.addEventListener("click", (ev) => {
    const b = ev.target.closest("button[data-pid]"); if (!b) return;
    party.setValue(b.dataset.pid); refreshParty(party.getValue(), true);
  });
  const viaEl = q("via"), viaWrap = q("viawrap");
  viaEl.innerHTML = `<option value="">なし</option>` + (state.bnpl || []).filter((b) => b.active !== false).map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join("");
  // 貸方に「41 未払費用」があるときだけ、後払いの選択を出す
  function updateVia() {
    const a41 = state.accounts.find((a) => a.no === 41);
    const has = !!a41 && (detail ? rows.some((r) => r.sideEl.value === "credit" && r.acc.getValue().id === a41.id) : credit.getValue().id === a41.id);
    viaWrap.hidden = !(has && viaEl.options.length > 1);
    if (!has) viaEl.value = "";
  }
  const patbar = q("patbar"), rememberEl = q("remember"), rememberWrap = q("rememberwrap"), rememberLabel = q("rememberlabel");
  const linesBox = q("lines"), balanceEl = q("balance");
  const hostOf = (side) => q(side === "credit" ? "rows-credit" : "rows-debit");
  const dtotEl = q("dtot"), ctotEl = q("ctot");
  let taxTouched = false;
  let bizTouched = false;
  let detail = false;
  const rows = [];

  const msg = (m) => { msgEl.textContent = m || ""; };

  function updateSeq() {
    const m = monthOf(dateEl.value || ymd(new Date()));
    if (isEdit) seqEl.textContent = `${voucher.month}-${voucher.seq}`;
    else if (m === state.month) seqEl.textContent = `${m}-${maxSeq(state.vouchers) + 1}`;
    else seqEl.textContent = `${m}-自動`;
  }

  function accTax(accId) {
    const a = state.accountsById[accId];
    return String((a && a.tax) || 0);
  }

  function defaultTax() {
    if (taxTouched) return;
    const d = state.accountsById[debit.getValue().id];
    const c = state.accountsById[credit.getValue().id];
    taxEl.value = String((d && d.tax) || (c && c.tax) || 0);
  }

  const isPLAcc = (a) => !!a && (a.kind === "expense" || a.kind === "revenue");
  // 損益の科目を選んだら、その科目の初期値（事業/生活）を入れる。自分で選び直したあとは変えない
  function defaultBiz() {
    if (bizTouched || detail) return;
    const a = [debit.getValue().id, credit.getValue().id].map((id) => state.accountsById[id]).find(isPLAcc);
    let pd = ""; try { const pid = party.getValue().id; pd = (pid && state.partiesById[pid] && state.partiesById[pid].bizDefault) || ""; } catch (e) { /* 取引先の欄がまだない */ }
    bizEl.value = a && pd ? pd : a && a.biz === "biz" ? "biz" : "life"; // 取引先に事業/生活の初期値があれば、そちらを使う
    updateBizUI();
  }
  function updateBizUI() {
    bizAmtWrap.hidden = bizMemoWrap.hidden = detail || bizEl.value !== "split";
  }
  const onAcc = () => { defaultTax(); defaultBiz(); updateVia(); updateCand(); };
  bizEl.addEventListener("change", () => { bizTouched = true; updateBizUI(); if (bizEl.value === "split") bizAmtEl.focus(); });
  bizAmtEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); bizMemoEl.focus(); } });
  bizMemoEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); requestSave(); } });

  const order = () => [dateEl, taxEl, debit.input, credit.input, field.input, party.input, memoEl, amountEl, markEl];
  function focusNext(el) {
    const list = order();
    const i = list.indexOf(el);
    if (i >= 0 && i < list.length - 1) list[i + 1].focus();
  }

  const debit = createCombo(q("debit"), {
    getItems: accountItems, labelOf: accLabel,
    onChange: onAcc, onEnter: () => focusNext(debit.input)
  });
  const credit = createCombo(q("credit"), {
    getItems: accountItems, labelOf: accLabel,
    onChange: onAcc, onEnter: () => focusNext(credit.input)
  });
  const field = createCombo(q("field"), {
    getItems: () => fieldItems(currentAccIds()), labelOf: fieldLabel, onEnter: () => focusNext(field.input)
  });
  const party = createCombo(q("party"), {
    getItems: () => partyItems(field.getValue().id), labelOf: partyLabel, allowNew: true,
    onChange(v) {
      refreshParty(v, true);
      defaultBiz();
      const p = v.id && state.partiesById[v.id];
      if (!p) return;
      // 取引先の履歴から、空いている欄だけ自動で入れる
      const fid = bestFieldOf(p);
      if (field.isEmpty() && fid) field.setValue(fid);
      const best = sortPatterns(patternsOf(p))[0];
      if (best) applyPattern(best, false);
    },
    onEnter: () => { if (detail && rows.length) lineFocus(rows[0], "amount"); else focusNext(party.input); }
  });

  function currentAccIds() {
    return detail ? rows.map((r) => r.acc.getValue().id) : [debit.getValue().id, credit.getValue().id];
  }

  // 取引先まわりの表示：パターンの候補ボタンと、「覚える」のチェック
  function refreshParty(v, resetCheck) {
    updateTicket();
    const val = v || party.getValue();
    const p = val.id && state.partiesById[val.id];
    const name = p ? hk(p.name) : val.newName || "";
    rememberWrap.hidden = !name;
    rememberLabel.textContent = name ? `この形を、取引先「${name}」の入力パターンとして覚える` : "";
    if (resetCheck) rememberEl.checked = false; // 初期はオフ。覚えたいときだけ自分でチェックする
    const list = p ? sortPatterns(patternsOf(p)) : [];
    patbar.hidden = list.length === 0;
    patbar.innerHTML = list.length
      ? `<span class="note">この取引先のパターン（押すと入れ替わります）：</span>` +
        list.map((pt, i) => `<button type="button" class="pat" data-i="${i}">${esc(describePattern(pt))}<span class="n">${pt.uses || 0}回</span></button><button type="button" class="patx" data-px="${i}" title="このパターンを消す">×</button>`).join("")
      : "";
    patbar._list = list;
  }
  patbar.addEventListener("click", async (e) => {
    const x = e.target.closest(".patx");
    if (x && patbar._list) {
      const val = party.getValue(), p = val.id && state.partiesById[val.id];
      if (!p) return;
      const left = patbar._list.filter((_, i) => i !== parseInt(x.dataset.px, 10));
      x.disabled = true;
      try { await savePatterns(p.id, left); } catch (err) { msg("パターンを消せませんでした：" + (err.code || err.message)); }
      refreshParty(party.getValue(), false);
      return;
    }
    const b = e.target.closest(".pat");
    if (!b || !patbar._list) return;
    applyPattern(patbar._list[parseInt(b.dataset.i, 10)], true);
    if (detail && rows.length) lineFocus(rows[0], "amount"); else amountEl.focus();
  });

  // パターンを入力欄に入れる。force=false のときは、まだ何も入れていない場合だけ
  function applyPattern(pat, force) {
    if (!pat || !pat.lines || pat.lines.length < 2) return;
    const empty = debit.isEmpty() && credit.isEmpty() && !detail;
    if (!force && !empty) return;
    if (force) { if (detail) leaveDetail(); debit.clear(); credit.clear(); taxTouched = false; sv = { debit: null, credit: null }; }
    const ds = pat.lines.filter((l) => l.side === "debit");
    const cs = pat.lines.filter((l) => l.side === "credit");
    const known = pat.lines.every((l) => state.accountsById[l.accId]);
    if (!known) return;
    if (ds.length === 1 && cs.length === 1) {
      debit.setValue(ds[0].accId);
      credit.setValue(cs[0].accId);
      if (!taxTouched) taxEl.value = String(ds[0].tax || 0);
      sv = { debit: ds[0].sub ? { accId: ds[0].accId, ...ds[0].sub } : null, credit: cs[0].sub ? { accId: cs[0].accId, ...cs[0].sub } : null };
      updateSub();
      const tpl = ds[0].memo || cs[0].memo || "";
      if (tpl && (force || !memoEl.value.trim())) { memoEl.value = fromTemplate(tpl, dateEl.value); autoMemo = { tpl, text: memoEl.value }; }
    } else {
      enterDetail(pat.lines.map((l) => ({ ...l, memo: fromTemplate(l.memo, dateEl.value) })));
      [...ds, ...cs].forEach((l, i) => { if (l.memo && rows[i]) rows[i].auto = { tpl: l.memo, text: rows[i].memoEl.value }; });
    }
    retax();
  }

  // 日付を変えたら、自動で入れた摘要の日付も合わせる（手で直した摘要はそのまま）
  let autoMemo = null;
  function refreshAutoMemos() {
    if (autoMemo && memoEl.value === autoMemo.text) {
      memoEl.value = fromTemplate(autoMemo.tpl, dateEl.value);
      autoMemo.text = memoEl.value;
    }
    rows.forEach((r) => {
      if (r.auto && r.memoEl.value === r.auto.text) {
        r.memoEl.value = fromTemplate(r.auto.tpl, dateEl.value);
        r.auto.text = r.memoEl.value;
      }
    });
  }

  // ----- 複合仕訳：行ごとの入力 -----
  const sumOf = (side) => rows.reduce((s, r) => {
    if (r.sideEl.value !== side) return s;
    const n = parseAmount(r.amountEl.value);
    return s + (n > 0 ? n : 0);
  }, 0);

  function updateBalance() {
    const d = sumOf("debit"), c = sumOf("credit"), diff = d - c;
    dtotEl.textContent = "¥" + yen(d); ctotEl.textContent = "¥" + yen(c);
    balanceEl.innerHTML = `<span class="${diff === 0 && d > 0 ? "ok" : "ng"}">${diff === 0 && d > 0 ? "差額 ¥0 ✓" : `差額 ¥${yen(Math.abs(diff))}（${diff > 0 ? "貸方が不足" : diff < 0 ? "借方が不足" : "金額を入れてください"}）`}</span>`;
  }

  function lineFocus(r, what) {
    ({ side: r.sideEl, acc: r.acc.input, amount: r.amountEl, tax: r.taxEl, memo: r.memoEl })[what].focus();
  }

  function addRow(init = {}) {
    const el = document.createElement("div");
    el.className = "lrow";
    el.innerHTML = `
      <select data-r="side" hidden><option value="debit">借方</option><option value="credit">貸方</option></select>
      <div data-r="acc"></div>
      <input type="text" inputmode="numeric" data-r="amount" class="amt" autocomplete="off" placeholder="金額">
      <button type="button" class="x" aria-label="この行を削除">×</button>
      <div class="l2">
        <select data-r="tax" aria-label="税率"><option value="0">ー</option><option value="1">1%</option><option value="8">8%</option><option value="10">10%</option></select>
        <select data-r="biz" aria-label="事業／生活"><option value="life">生活</option><option value="biz">事業</option></select>
        <select data-r="sub" aria-label="補助科目" hidden></select>
        <input type="text" data-r="memo" autocomplete="off" placeholder="摘要">
      </div>`;
    hostOf(init.side || "debit").appendChild(el);
    const g = (k) => el.querySelector(`[data-r="${k}"]`);
    const r = { el, sideEl: g("side"), amountEl: g("amount"), taxEl: g("tax"), bizEl: g("biz"), memoEl: g("memo"), taxTouched: !!init.taxSet, bizTouched: !!init.biz, subEl: g("sub"), sub: init.sub ? { accId: init.accId, id: init.sub.id, name: init.sub.name } : null };
    const syncSub = () => {
      const accId = r.acc.getValue().id, a = state.accountsById[accId];
      if (r.sub && r.sub.accId !== accId) r.sub = null;
      const has = !!a && (activeFor(a.no).length > 0 || !!r.sub);
      r.subEl.hidden = !has;
      el.querySelector(".l2").classList.toggle("hs", has);
      if (has) r.subEl.innerHTML = subOptions(a, r.sub);
    };
    r.subEl.addEventListener("change", () => pickSub(r.acc.getValue().id, r.subEl.value, (v, tax) => {
      r.sub = v; if (tax) { r.taxEl.value = String(taxFor(tax, dateEl.value, noOfId(r.acc.getValue().id))); r.taxTouched = true; } syncSub();
    }));
    const syncBiz = () => {
      const a = state.accountsById[r.acc.getValue().id];
      r.bizEl.style.visibility = isPLAcc(a) ? "visible" : "hidden";
      if (!r.bizTouched) r.bizEl.value = a && a.biz === "biz" ? "biz" : "life";
    };
    r.bizEl.addEventListener("change", () => { r.bizTouched = true; });
    r.acc = createCombo(g("acc"), {
      getItems: accountItems, labelOf: accLabel,
      onChange(v) { if (!r.taxTouched) r.taxEl.value = accTax(v.id); r.taxEl.value = String(taxFor(parseInt(r.taxEl.value, 10) || 0, dateEl.value, noOfId(v.id))); syncBiz(); syncSub(); updateVia(); updateCand(); },
      onEnter: () => lineFocus(r, "amount")
    });
    r.sideEl.value = init.side || "debit";
    r.sideEl.addEventListener("change", () => { hostOf(r.sideEl.value).appendChild(el); rows.splice(rows.indexOf(r), 1); rows.push(r); sortRows(); updateVia(); updateCand(); });
    if (init.accId) r.acc.setValue(init.accId);
    r.amountEl.value = init.amount || "";
    r.taxEl.value = String(init.tax != null ? init.tax : 0);
    r.memoEl.value = init.memo || "";
    if (init.biz) r.bizEl.value = init.biz;
    syncBiz();
    syncSub();
    r.taxEl.addEventListener("change", () => { r.taxTouched = true; });
    r.sideEl.addEventListener("change", updateBalance);
    r.amountEl.addEventListener("input", updateBalance);
    r.sideEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); lineFocus(r, "acc"); } });
    r.amountEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); lineFocus(r, "memo"); } });
    r.taxEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); lineFocus(r, "memo"); } });
    r.memoEl.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const i = rows.indexOf(r);
      if (i < rows.length - 1) lineFocus(rows[i + 1], "acc");
      else if (sumOf("debit") > 0 && sumOf("debit") === sumOf("credit")) requestSave();
      else addLine();
    });
    el.querySelector(".x").addEventListener("click", () => {
      if (rows.length <= 2) { msg("複合仕訳には、最低でも借方1行と貸方1行が必要です。"); return; }
      rows.splice(rows.indexOf(r), 1);
      el.remove();
      updateBalance();
    });
    rows.push(r);
    sortRows();
    updateBalance();
    return r;
  }
  // 行の並びは「借方→貸方」の順にそろえる（Enterで進む順番と、登録される順番）
  function sortRows() {
    const key = (r) => (r.sideEl.value === "credit" ? 1 : 0);
    const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => key(a.r) - key(b.r) || a.i - b.i).map((x) => x.r);
    rows.splice(0, rows.length, ...sorted);
  }

  function enterDetail(fromLines) {
    if (detail) return;
    detail = true;
    simpleEls.forEach((e) => { e.hidden = true; });
    bizAmtWrap.hidden = true;
    linesBox.hidden = false;
    if (fromLines) {
      const ds = fromLines.filter((l) => l.side === "debit");
      const cs = fromLines.filter((l) => l.side === "credit");
      [...ds, ...cs].forEach((l) => addRow({ side: l.side, accId: l.accId, amount: l.amount ? String(l.amount) : "", tax: l.tax, memo: l.memo, taxSet: true, biz: l.biz === "biz" ? "biz" : "life", sub: l.sub }));
    } else {
      const amt = amountEl.value;
      const bz = bizEl.value === "biz" ? "biz" : "life";
      addRow({ side: "debit", accId: debit.getValue().id, amount: amt, tax: taxEl.value, memo: memoEl.value.trim(), taxSet: true, biz: bz, sub: simpleSubOf("debit") });
      addRow({ side: "credit", accId: credit.getValue().id, amount: amt, tax: taxEl.value, taxSet: true, biz: bz, sub: simpleSubOf("credit") });
    }
    q("addline").textContent = "＋ 行を追加";
    updateVia(); updateCand();
  }

  function leaveDetail() {
    detail = false;
    rows.length = 0;
    hostOf("debit").innerHTML = ""; hostOf("credit").innerHTML = "";
    linesBox.hidden = true;
    simpleEls.forEach((e) => { e.hidden = false; });
    updateBizUI();
    updateVia(); updateCand();
  }

  function addLine() {
    if (!detail) {
      const filled = !debit.isEmpty() && !credit.isEmpty();
      enterDetail();
      const extra = filled ? addExtra() : null;
      const empty = rows.find((x) => !x.acc.getValue().id);
      lineFocus(empty || extra || rows[0], "acc");
      return;
    }
    const r = addExtra();
    lineFocus(r, "acc");
  }

  function addExtra() {
    const d = sumOf("debit"), c = sumOf("credit");
    const side = d <= c ? "debit" : "credit";
    const diff = Math.abs(d - c);
    return addRow({ side, amount: diff > 0 ? String(diff) : "" });
  }

  q("addline").addEventListener("click", addLine);
  ["debit", "credit"].forEach((side) => q("add-" + side).addEventListener("click", () => {
    const mine = sumOf(side), other = sumOf(side === "debit" ? "credit" : "debit");
    const r = addRow({ side, amount: other > mine ? String(other - mine) : "" });
    lineFocus(r, "acc");
  }));
  if (!isEdit) q("preview").addEventListener("click", preview);
  if (!isEdit) q("same").addEventListener("click", async () => {
    const h = await loadInputHist();
    if (!h.last) return msg("前回登録した仕訳が、まだありません。");
    restore({ ...h.last, date: dateEl.value || defaultDate(), recId: "" });
    msg("前回と同じ内容を入れました（日付は今の日付のままです）。直したいところを直して、「登録」を押してください。");
    amountEl.focus(); amountEl.select();
  });
  if (!isEdit) q("clear").addEventListener("click", () => { msgEl.textContent = ""; resetForNext(); });
  root.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key === "ArrowDown") { e.preventDefault(); addLine(); }
  });

  taxEl.addEventListener("change", () => { taxTouched = true; });
  dateEl.addEventListener("change", () => { updateSeq(); refreshAutoMemos(); });
  dateEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); focusNext(dateEl); } });
  taxEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); focusNext(taxEl); } });
  markEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); requestSave(); } });
  [memoEl, amountEl].forEach((el) => el.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (el === memoEl) focusNext(el); else requestSave();
    }
  }));

  function setInitial() {
    if (isEdit) {
      dateEl.value = voucher.date;
      field.setValue(voucher.fieldId);
      if (voucher.partyId && state.partiesById[voucher.partyId]) party.setValue(voucher.partyId);
      markEl.value = voucher.mark || "";
      const viaInit = voucher.payVia || "";
      if (isSimple(voucher)) {
        const dl = voucher.lines.find((l) => l.side === "debit");
        const cl = voucher.lines.find((l) => l.side === "credit");
        debit.setValue(dl.accId);
        credit.setValue(cl.accId);
        memoEl.value = voucher.lines.map((l) => l.memo).find((m) => m) || "";
        amountEl.value = String(dl.amount);
        taxEl.value = String(dl.tax || 0);
        taxTouched = true;
        sv = { debit: dl.sub ? { accId: dl.accId, ...dl.sub } : null, credit: cl.sub ? { accId: cl.accId, ...cl.sub } : null };
        const plLine = voucher.lines.find((l) => isPLAcc(state.accountsById[l.accId]));
        bizEl.value = plLine && plLine.biz === "biz" ? "biz" : "life";
        bizTouched = true;
      } else {
        enterDetail(voucher.lines);
      }
      const tl = voucher.lines.find((l) => l.ticket && l.ticket.id);
      if (tl) tk = { id: tl.ticket.id, qty: tl.ticket.qty || 0, paid: 0 };
      updateVia(); updateTicket(); updateSub();
      if (viaInit && !viaWrap.hidden) viaEl.value = viaInit;
    } else {
      dateEl.value = defaultDate();
      taxEl.value = "0";
    }
    updateSeq();
    refreshParty(party.getValue(), true);
    if (!isEdit) { const h = getHeld(); if (h) restore(h); } // 他のタブから戻ったとき、途中まで入力したものを元に戻す
  }

  function fillDraft(d) {
    leaveDetail();
    autoMemo = null;
    dateEl.value = d.date;
    debit.setValue(d.debitId); credit.setValue(d.creditId);
    if (d.fieldId && state.fieldsById[d.fieldId]) field.setValue(d.fieldId); else field.clear();
    if (d.partyId && state.partiesById[d.partyId]) party.setValue(d.partyId); else party.clear();
    memoEl.value = d.memo || ""; amountEl.value = d.amount ? String(d.amount) : ""; markEl.value = d.mark || "";
    taxEl.value = String(d.tax || 0); taxTouched = true;
    bizEl.value = d.biz === "biz" ? "biz" : "life"; bizAmtEl.value = ""; bizMemoEl.value = ""; bizTouched = true; updateBizUI();
    draftRecId = d.recId || null;
    retax();
    updateSeq();
    msg(d.recId ? "定期支払の下書きです。金額を確かめて「登録」を押してください。" : "");
    root.scrollIntoView({ block: "start", behavior: "smooth" });
    amountEl.focus(); amountEl.select();
  }
  if (!isEdit) entryApi = { fill: fillDraft };

  function resetForNext() {
    draftRecId = null;
    leaveDetail();
    autoMemo = null;
    debit.clear(); credit.clear(); field.clear(); party.clear();
    sv = { debit: null, credit: null };
    clearAsset();
    tk = { id: "", qty: 0, paid: 0 }; tkAuto = null; ticketbar.hidden = true; if (!meWrap.hidden) meEl.checked = false;
    memoEl.value = ""; amountEl.value = ""; markEl.value = ""; viaEl.value = ""; viaWrap.hidden = true; candbar.hidden = true; candbar.innerHTML = "";
    taxEl.value = "0"; taxTouched = false;
    bizEl.value = "life"; bizAmtEl.value = ""; bizMemoEl.value = ""; bizTouched = false; updateBizUI();
    updateSub();
    dateEl.value = defaultDate();
    updateSeq();
    refreshParty(party.getValue(), true);
    if (!isEdit) setHeld(null);
    party.focus();
  }

  const subField = (x) => (x ? { sub: { id: x.id, name: x.name } } : {});

  // 入力から、仕訳の行（lines）を作る。問題があれば error を返す
  function buildLines() {
    if (!detail) {
      const d = debit.getValue().id;
      const c = credit.getValue().id;
      if (!d) return { error: "借方の科目を選んでください。" };
      if (!c) return { error: "貸方の科目を選んでください。" };
      // 借方と貸方が同じ科目でも、保存のとき「登録理由」を選べば登録できる（askSameAccount）
      const amount = parseAmount(amountEl.value);
      if (!(amount > 0)) return { error: "金額は1円以上の数字で入れてください。" };
      const tax = parseInt(taxEl.value, 10);
      const memo = memoEl.value.trim();
      const mode = bizEl.value;
      const out = [];
      for (const [side, accId, m] of [["debit", d, memo], ["credit", c, ""]]) {
        if (mode === "split" && isPLAcc(state.accountsById[accId])) {
          const b = parseAmount(bizAmtEl.value);
          if (!(b > 0 && b < amount)) return { error: "按分のときは、事業分の金額を、1円以上で合計より小さい数字で入れてください。" };
          out.push({ side, accId, amount: b, tax, memo: m, tags: [], biz: "biz", ...subField(simpleSubOf(side)) },
            { side, accId, amount: amount - b, tax, memo: bizMemoEl.value.trim() || m, tags: [], biz: "life", ...subField(simpleSubOf(side)) });
        } else {
          out.push({ side, accId, amount, tax, memo: m, tags: [], biz: mode === "biz" ? "biz" : "life", ...subField(simpleSubOf(side)) });
        }
      }
      return applyTicket(out);
    }
    const lines = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const accId = r.acc.getValue().id;
      const amount = parseAmount(r.amountEl.value);
      if (!accId) return { error: `${i + 1}行目の科目を選んでください。` };
      if (!(amount > 0)) return { error: `${i + 1}行目の金額は、1円以上の数字で入れてください。` };
      lines.push({ side: r.sideEl.value, accId, amount, tax: parseInt(r.taxEl.value, 10), memo: r.memoEl.value.trim(), tags: [], biz: r.bizEl.value === "biz" ? "biz" : "life", ...subField(r.sub && r.sub.accId === accId ? r.sub : null) });
    }
    const dsum = lines.filter((l) => l.side === "debit").reduce((s, l) => s + l.amount, 0);
    const csum = lines.filter((l) => l.side === "credit").reduce((s, l) => s + l.amount, 0);
    if (!lines.some((l) => l.side === "debit") || !lines.some((l) => l.side === "credit")) {
      return { error: "借方と貸方を、それぞれ1行以上入れてください。" };
    }
    if (dsum !== csum) return { error: `借方計と貸方計が一致しません（差額 ¥${yen(Math.abs(dsum - csum))}）。` };
    return applyTicket(lines);
  }

  function applyBiz(lines) {
    const isPL = (a) => a && (a.kind === "expense" || a.kind === "revenue");
    const plFirst = lines.find((l) => isPL(state.accountsById[l.accId]));
    lines.forEach((l) => {
      const a = state.accountsById[l.accId];
      l.biz = isPL(a) ? l.biz || "life" : plFirst ? plFirst.biz || l.biz || "life" : "life";
    });
  }

  // プレビュー：登録するとこう見える、を一覧と同じ形で見せる
  function preview() {
    msg("");
    const date = dateEl.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return msg("日付を入れてください。");
    const built = buildLines();
    if (built.error) return msg(built.error);
    if (meEl.checked && !meWrap.hidden && !isLastDayOfMonth(date)) return msg("「月次決算の仕訳」は、月末の日付のときだけ使えます。日付を月末にするか、チェックを外してください。");
    const lines = built.lines;
    applyBiz(lines);
    const pv = party.getValue();
    const month = monthOf(date);
    const seq = month === state.month ? maxSeq(state.vouchers) + 1 : "自動";
    const vo = {
      id: "preview", month, seq, date, entryDate: ymd(new Date()), late: ymd(new Date()) > date,
      fieldId: field.getValue().id || "", partyId: pv.id || "", _partyName: pv.newName || "", mark: markEl.value, lines
    };
    const d = lines.filter((l) => l.side === "debit").reduce((x, l) => x + l.amount, 0);
    const wd = new Date(date + "T00:00:00").getDay();
    openModal(`<div class="dialog wide" role="dialog" aria-modal="true">
      <h2>プレビュー（この内容で登録します）</h2>
      <p class="note">${esc(fmtMD(date))}（${WD[wd]}）　借方計 ¥${yen(d)} ／ 貸方計 ¥${yen(d)} ✓　${pv.newName ? `※取引先「${esc(pv.newName)}」は新規登録されます　` : ""}${!rememberWrap.hidden && rememberEl.checked ? "※この形を入力パターンとして覚えます" : ""}</p>
      <div class="tablewrap"><table class="tbl prev">
        <thead><tr><th>伝番</th><th>税率</th><th>借方</th><th>貸方</th><th>分野</th><th>取引先</th><th>摘要</th><th class="amt">金額</th><th title="${MARK_ALL}">印</th></tr></thead>
        <tbody>${dayBand(date)}${voucherRows(vo, false)}</tbody></table></div>
      <div class="actions">
        <button type="button" class="sub" id="pv-back">戻って直す</button>
        <button type="button" class="primary" id="pv-ok">この内容で登録</button>
      </div></div>`);
    $("pv-back").addEventListener("click", () => { closeModal(); });
    $("pv-ok").addEventListener("click", () => { closeModal(); save(); });
    $("pv-ok").focus();
  }

  function askPriceChange(rec, total, anchorEl) {
    return new Promise((resolve) => {
      const box = document.createElement("div");
      box.className = "askbox";
      box.innerHTML = `<p><strong>価格改定ですか？</strong>「${esc(rec.name)}」は定額（☆）で ¥${yen(rec.amount)} と登録されていますが、今回は ¥${yen(total)} です。</p>
        <p class="note">「価格改定」を選ぶと、登録額を ¥${yen(total)} に直します（来月からの下書きと月額の合計に反映）。</p>
        <div class="actions"><button type="button" class="primary" data-c="update">価格改定（登録額も更新）</button><button type="button" class="sub" data-c="once">今回だけ違う</button><button type="button" class="sub" data-c="no">戻って直す</button></div>`;
      anchorEl.insertAdjacentElement("afterend", box);
      const done = (v) => { document.removeEventListener("keydown", onKey, true); box.remove(); resolve(v); };
      const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } };
      document.addEventListener("keydown", onKey, true);
      box.addEventListener("click", (e) => { const b = e.target.closest("button[data-c]"); if (b) done(b.dataset.c === "no" ? false : b.dataset.c); });
      box.querySelector('[data-c="no"]').focus();
    });
  }

  // 未払費用・買掛金を使うとき：どこへ、いつ払う予定かをたずねる。返り値：日付（YYYY-MM-DD）／""＝あとで決める／null＝やめる
  function askDueDate(date, lines, partyName, anchorEl) {
    return new Promise((resolve) => {
      const [yy, mm] = date.split("-").map(Number), t = new Date(yy, mm + 1, 0); // 翌月末
      const def = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
      const owe = lines.filter((l) => l.side === "credit" && [40, 41].includes((state.accountsById[l.accId] || {}).no));
      const amt = owe.reduce((x, l) => x + l.amount, 0);
      const box = document.createElement("div");
      box.className = "askbox";
      box.innerHTML = `<p><strong>${esc(owe.map((l) => (state.accountsById[l.accId] || {}).name).join("・"))}（${esc(yen(amt))}円）を使います。</strong>内訳を確認してください。</p>
        <p class="note">払う先：${esc(partyName || "（取引先なし）")}／内容：${esc((owe[0] && owe[0].memo) || "（摘要なし）")}</p>
        <label>払う予定の日 <input type="date" id="ad-date" value="${esc(def)}"></label>
        <div class="actions"><button type="button" class="sub" data-c="no">やめる</button><button type="button" class="sub" data-c="later">あとで決める</button><button type="button" class="primary" data-c="ok">この内容で登録</button></div>`;
      anchorEl.insertAdjacentElement("afterend", box);
      box.addEventListener("click", (e) => { const b = e.target.closest("button[data-c]"); if (!b) return; const v = box.querySelector("#ad-date").value; box.remove(); resolve(b.dataset.c === "no" ? null : b.dataset.c === "later" ? "" : v || ""); });
    });
  }

  function askEmptyConfirm(miss, anchorEl) {
    return new Promise((resolve) => {
      const box = document.createElement("div");
      box.className = "askbox";
      box.innerHTML = `<p><strong>${miss.join("・")}が空のままです。</strong>このまま登録しますか？</p>
        ${miss.includes("取引先") && !miss.includes("摘要") ? `<p class="note">取引先を入れておくと、元帳の検索や、取引先ごとの残高（貸借内訳）で使えます。</p>` : ""}
        <div class="actions"><button type="button" class="primary" data-c="no">戻って入力</button><button type="button" class="sub" data-c="yes">このまま登録</button></div>`;
      anchorEl.insertAdjacentElement("afterend", box);
      const done = (v) => { document.removeEventListener("keydown", onKey, true); box.remove(); resolve(v); };
      const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } };
      document.addEventListener("keydown", onKey, true);
      box.addEventListener("click", (e) => { const b = e.target.closest("button[data-c]"); if (b) done(b.dataset.c === "yes"); });
      box.querySelector('[data-c="no"]').focus();
    });
  }

  // 借方と貸方に同じ科目があるときの警告：登録理由を選んで登録する（「その他」なら、どんな組み合わせでも登録できる）
  function askSameAccount(names, pre, anchorEl) {
    return new Promise((resolve) => {
      const box = document.createElement("div");
      box.className = "askbox samebox";
      box.innerHTML = `<p><strong>借方と貸方に、同じ科目（${esc(names.join("・"))}）が入っています。</strong>間違いありませんか？　今回の登録理由を選んでください。</p>
        <div class="samereasons">${SAME_REASONS.map(([k, t]) => `<label><input type="radio" name="samer" value="${k}" ${pre && pre.reason === k ? "checked" : ""}> ${esc(t)}</label>`).join("")}</div>
        <div class="in" id="same-other" ${pre && pre.reason === "other" ? "" : "hidden"}><input type="text" id="same-note" placeholder="理由を書いてください（書かなくても登録できます）" value="${esc((pre && pre.note) || "")}" style="width:100%"></div>
        <p class="note" id="same-msg"></p>
        <div class="actions"><button type="button" class="sub" data-c="no">戻って直す</button><button type="button" class="primary" data-c="yes">この理由で登録</button></div>`;
      anchorEl.insertAdjacentElement("afterend", box);
      const done = (v) => { document.removeEventListener("keydown", onKey, true); box.remove(); resolve(v); };
      const onKey = (ev) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); done(null); } };
      document.addEventListener("keydown", onKey, true);
      box.addEventListener("change", (ev) => { if (ev.target.name === "samer") box.querySelector("#same-other").hidden = ev.target.value !== "other"; });
      box.addEventListener("click", (ev) => {
        const b = ev.target.closest("button[data-c]"); if (!b) return;
        if (b.dataset.c === "no") return done(null);
        const r = box.querySelector('input[name="samer"]:checked');
        if (!r) { box.querySelector("#same-msg").textContent = "理由を選んでください。迷うときは「その他」を選べば、そのまま登録できます。"; return; }
        done({ reason: r.value, note: r.value === "other" ? box.querySelector("#same-note").value.trim() : "" });
      });
    });
  }

  function askDupConfirm(anchorEl) {
    return new Promise((resolve) => {
      const box = document.createElement("div");
      box.className = "askbox";
      box.innerHTML = `<p><strong>前回登録した仕訳と、日付・科目・金額・摘要などがすべて同じです。</strong>このまま登録しますか？</p>
        <div class="actions"><button type="button" class="primary" data-c="no">戻って直す</button><button type="button" class="sub" data-c="yes">このまま登録</button></div>`;
      anchorEl.insertAdjacentElement("afterend", box);
      const done = (v) => { document.removeEventListener("keydown", onKey, true); box.remove(); resolve(v); };
      const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } };
      document.addEventListener("keydown", onKey, true);
      box.addEventListener("click", (e) => { const b = e.target.closest("button[data-c]"); if (b) done(b.dataset.c === "yes"); });
      box.querySelector('[data-c="no"]').focus();
    });
  }

  async function save() {
    msg("");
    const date = dateEl.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return msg("日付を入れてください。");
    const built = buildLines();
    if (built.error) return msg(built.error);
    if (meEl.checked && !meWrap.hidden && !isLastDayOfMonth(date)) return msg("「月次決算の仕訳」は、月末の日付のときだけ使えます。日付を月末にするか、チェックを外してください。");
    const lines = built.lines;
    // 事業/生活：損益の科目の初期値を、その科目の行に付ける。貸借だけの科目は、伝票内の損益の科目に合わせる
    applyBiz(lines);
    const pv = party.getValue();
    const fv = field.getValue().id || "";
    const snap = isEdit ? null : serialize(); // 履歴と「前回と同じ仕訳」のための控え
    if (!isEdit) {
      const h = await loadInputHist();
      if (sameAsLast(h, snap)) {
        saveBtn.disabled = true;
        const go = await askDupConfirm(saveBtn.parentElement);
        saveBtn.disabled = false;
        if (!go) return;
      }
    }
    // 商品券の行に券の指定がないと、貸借内訳の枚数が自動で増減しないので、確かめる
    if (listTickets().length && lines.some((l) => l.accId === a21id() && !l.ticket)
      && !window.confirm("商品券の券が指定されていません。\nこのままだと、貸借内訳の枚数は自動で増減しません。\n\nこのまま登録しますか？（キャンセルを押すと戻って、券と枚数を選べます）")) return;
    // ポイントは、種類（補助科目）がないと貸借内訳が自動で増減しないので、確かめる
    if (lines.some((l) => (state.accountsById[l.accId] || {}).no === 24 && !l.sub)
      && !window.confirm("ポイントの種類（補助科目）が指定されていません。\nこのままだと、貸借内訳は自動で増減しません。\n\nこのまま登録しますか？")) return;
    {
      const miss = [...new Set(lines.filter((l) => !l.sub && ASK_NOS.includes((state.accountsById[l.accId] || {}).no)).map((l) => { const a = state.accountsById[l.accId]; return `${a.no} ${a.name}`; }))];
      if (miss.length && !window.confirm(`${miss.join("・")}の補助科目が指定されていません。\n内訳では「指定なし」になります。\n\nこのまま登録しますか？`)) return;
    }
    // 同じ科目が借方と貸方の両方にあるとき：警告して、登録理由を選ぶ
    let sameRes = null;
    {
      const ds = new Set(lines.filter((l) => l.side === "debit").map((l) => l.accId)), both = [...new Set(lines.filter((l) => l.side === "credit" && ds.has(l.accId)).map((l) => l.accId))];
      if (both.length) {
        const names = both.map((id) => { const a = state.accountsById[id] || {}; return (a.no ? a.no + " " : "") + (a.name || ""); });
        const memos = lines.map((l) => l.memo || "").join(" ");
        const bizDiff = both.some((id) => new Set(lines.filter((l) => l.accId === id).map((l) => l.biz || "life")).size > 1);
        const pre = isEdit && voucher.sameReason ? { reason: voucher.sameReason, note: voucher.sameNote || "" } : /充当/.test(memos) ? { reason: "taxoff" } : /按分/.test(memos) || bizDiff ? { reason: "alloc" } : null;
        saveBtn.disabled = true;
        sameRes = await askSameAccount(names, pre, saveBtn.parentElement);
        saveBtn.disabled = false;
        if (!sameRes) return;
      }
    }
    // 空欄の確認：分野が空、または 売掛金・仮払金・未払費用・借入金 があるのに取引先が空のとき
    {
      const kinds = lines.map((l) => state.accountsById[l.accId]).filter(Boolean);
      const tracked = kinds.some((a) => [20, 22, 41, 45].includes(a.no));
      const hasPL = kinds.some((a) => a.kind === "revenue" || a.kind === "expense");
      const miss = [];
      if (!fv) miss.push("分野");
      // 収益・経費がある取引や、取引先ごとに残高を見る科目がある取引は、取引先と摘要も確認する（現金と銀行の移動などは対象外）
      if ((tracked || hasPL) && !pv.id && !pv.newName) miss.push("取引先");
      if ((tracked || hasPL) && !lines.some((l) => (l.memo || "").trim())) miss.push("摘要");
      if (miss.length) {
        saveBtn.disabled = true;
        const go = await askEmptyConfirm(miss, saveBtn.parentElement);
        saveBtn.disabled = false;
        if (!go) return;
      }
    }
    // ☆（定額）なのに登録額と違う金額なら、価格改定かどうかをたずねる（新規の記帳だけ）
    let priceRec = null, priceUpdate = false;
    if (!isEdit && markEl.value === "☆") {
      const recs = state.recurring || [];
      const rec = (draftRecId && recs.find((r) => r.id === draftRecId)) ||
        (pv.id ? recs.find((r) => r.mark === "☆" && r.partyId === pv.id && r.active !== false) : null);
      const total = lines.filter((l) => l.side === "debit").reduce((x, l) => x + l.amount, 0);
      if (rec && rec.mark === "☆" && rec.amount && total !== rec.amount) {
        saveBtn.disabled = true;
        const ans = await askPriceChange(rec, total, saveBtn.parentElement);
        saveBtn.disabled = false;
        if (!ans) return;
        priceRec = rec; priceUpdate = ans === "update";
      }
    }
    // 締め済みの月に記帳・修正するときは確認する
    {
      const months = [monthOf(date)];
      if (isEdit) months.push(voucher.month);
      saveBtn.disabled = true;
      const go = await askClosedConfirm(months, saveBtn.parentElement);
      saveBtn.disabled = false;
      if (!go) return;
    }
    // 月割り償却で自動で作った仕訳の金額を変えたときは、「今月だけ／来月以降も」をたずねる
    let deprMode = null, newDebit = 0;
    if (isEdit && voucher.auto === "depreciation" && voucher.assetId) {
      const oldDebit = voucher.lines.filter((l) => l.side === "debit").reduce((s, l) => s + l.amount, 0);
      newDebit = lines.filter((l) => l.side === "debit").reduce((s, l) => s + l.amount, 0);
      if (newDebit !== oldDebit && !voucher.lump) {
        saveBtn.disabled = true;
        deprMode = await askDeprChange(voucher, oldDebit, newDebit, saveBtn.parentElement);
        saveBtn.disabled = false;
        if (!deprMode) return;
      }
    }
    // 未払費用・買掛金を使うときは、払う予定の日をたずねる（後払い会社を選んだ分は、会社の締め・支払日から決まる）
    let dueDate = isEdit && voucher.dueDate ? voucher.dueDate : "";
    const oweLine = lines.some((l) => l.side === "credit" && [40, 41].includes((state.accountsById[l.accId] || {}).no));
    if (oweLine && !(!viaWrap.hidden && viaEl.value) && !dueDate) {
      saveBtn.disabled = true;
      const r = await askDueDate(date, lines, party.getValue().newName || ((state.partiesById[party.getValue().id] || {}).name || ""), saveBtn.parentElement);
      saveBtn.disabled = false;
      if (r === null) return;
      dueDate = r;
    }
    const ap = planAsset(lines);
    if (!ap) return;
    saveBtn.disabled = true;
    try {
      let partyId = pv.id || "";
      if (!partyId && pv.newName) {
        partyId = "pty_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        await setDoc(doc(col("parties"), partyId), {
          name: pv.newName, kana: "", fieldIds: fv ? [fv] : [], spot: false, hidden: false, count: 0,
          createdAt: serverTimestamp()
        });
      }
      const month = monthOf(date);
      let seq, entryDate;
      if (isEdit && voucher.month === month) {
        seq = voucher.seq;
        entryDate = voucher.entryDate;
      } else {
        const list = month === state.month ? state.vouchers : await fetchMonthVouchers(month);
        seq = maxSeq(list) + 1;
        entryDate = isEdit ? voucher.entryDate : ymd(new Date());
      }
      const data = {
        month, seq, date, entryDate, late: entryDate > date,
        fieldId: fv, partyId, mark: markEl.value, lines,
        updatedAt: serverTimestamp()
      };
      if (dueDate && oweLine) data.dueDate = dueDate; else if (isEdit && voucher.dueDate) data.dueDate = deleteField();
      if (!isEdit && draftRecId) data.recId = draftRecId;
      if (!meWrap.hidden) { if (meEl.checked) data.kind = "monthend"; else if (isEdit && voucher.kind === "monthend") data.kind = deleteField(); }
      if (!viaWrap.hidden && viaEl.value) data.payVia = viaEl.value; else if (isEdit && voucher.payVia && voucher.kind !== "bnpl") data.payVia = deleteField();
      if (sameRes) { data.sameReason = sameRes.reason; if (sameRes.note) data.sameNote = sameRes.note; else if (isEdit && voucher.sameNote) data.sameNote = deleteField(); }
      else if (isEdit && voucher.sameReason) { data.sameReason = deleteField(); if (voucher.sameNote) data.sameNote = deleteField(); }
      { const sameMonth = isEdit && voucher.month === month;
        if (isBizExpense({ lines, kind: data.kind || (isEdit ? voucher.kind : ""), auto: isEdit ? voucher.auto : "" }) && !(sameMonth && voucher.shoNo)) data.shoNo = await newShoNo(month);
        else if (isEdit && !sameMonth && voucher.shoNo) data.shoNo = deleteField(); } // 証憑番号：事業の経費の伝票に、その月の続きの番号を付ける（付けた番号は変えない）
      let id;
      if (isEdit) id = voucher.id;
      else { id = "v_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); data.createdAt = serverTimestamp(); }
      await setDoc(doc(col("vouchers"), id), data, { merge: true });
      if (ap.asset) {
        try { await setDoc(doc(col("assets"), ap.asset.id), { ...ap.asset.data, voucherId: id, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }); await loadAssets(); }
        catch (err) { console.error("[月割り償却の登録]", err); window.alert("仕訳は記帳できましたが、月割り償却の登録に失敗しました。設定の「月割り償却」から登録してください：" + (err.code || err.message)); }
      }
      if (deprMode) await afterDeprEdit(voucher, newDebit, deprMode);
      if (priceRec && priceUpdate) {
        const nv = lines.filter((l) => l.side === "debit").reduce((x, l) => x + l.amount, 0);
        await setDoc(doc(col("recurring"), priceRec.id), { amount: nv, updatedAt: serverTimestamp() }, { merge: true });
        await loadRecurring();
      }
      const remember = !!(partyId && !rememberWrap.hidden && rememberEl.checked);
      if (partyId) {
        const upd = { lastUsed: date };
        if (!isEdit) upd.count = increment(1);
        if (fv) upd.fieldIds = arrayUnion(fv);
        if (remember) {
          const cur = state.partiesById[partyId];
          upd.patterns = addPattern(cur ? patternsOf(cur) : [], lines, date);
          upd.last = deleteField();
        }
        await updateDoc(doc(col("parties"), partyId), upd);
        await loadParties();
      }
      if (!isEdit && fv) {
        // 学習：この科目でこの分野、この分野でこの取引先、を1回ずつ数える
        const accField = {}, fieldParty = {};
        statAccIds(lines.map((l) => l.accId)).forEach((a) => { accField[a + "__" + fv] = increment(1); });
        if (partyId) fieldParty[fv + "__" + partyId] = increment(1);
        await setDoc(doc(col("meta"), "stats"), { accField, fieldParty }, { merge: true });
        Object.keys(accField).forEach((k) => { state.stats.accField[k] = (state.stats.accField[k] || 0) + 1; });
        Object.keys(fieldParty).forEach((k) => { state.stats.fieldParty[k] = (state.stats.fieldParty[k] || 0) + 1; });
      }
      state.lastDate = date;
      if (monthOf(date) !== state.month && !isEdit) state.month = monthOf(date); // 別の月度に記帳したら、その月度を表示する
      state.touched = { id, isEdit }; // 直前に記帳・修正した仕訳（一覧で色を付ける）
      if (state.tab === "entry") pendingScroll = isEdit ? "top" : getSort().key !== "date" ? "top" : orderDesc() ? "top0" : "bottom"; // 修正は一覧の一番上へ、新規は古い順なら一番下へ・新しい順なら一番上へ
      if (!isEdit) recordInput(lines, fv, date, snap).catch((e) => console.error("[入力の履歴]", e));
      await loadVouchers();
      if (isEdit) { if (onSaved) onSaved(); }
      else {
        resetForNext();
        msg(`登録しました（${month}-${seq}）`);
        if (onSaved) onSaved();
      }
    } catch (err) {
      msg("保存に失敗しました：" + (err.code || err.message));
    } finally {
      saveBtn.disabled = false;
    }
  }

  saveBtn.addEventListener("click", requestSave);
  if (isEdit) {
    q("cancel").addEventListener("click", () => onCancel && onCancel());
    q("copy").addEventListener("click", () => onCopy && onCopy({ ...serialize(), date: ymd(new Date()), recId: "", remember: false }));
    const del = q("delete");
    let armed = null;
    del.addEventListener("click", async () => {
      if (!armed) {
        del.textContent = "もう一度押すと削除します";
        armed = setTimeout(() => { del.textContent = "削除"; armed = null; }, 4000);
        return;
      }
      clearTimeout(armed);
      del.disabled = true;
      if (!(await askClosedConfirm([voucher.month], del.parentElement))) { del.disabled = false; del.textContent = "削除"; armed = null; return; }
      try {
        await updateDoc(doc(col("vouchers"), voucher.id), { deleted: true, deletedAt: Date.now(), updatedAt: serverTimestamp() }); // 完全には消さず「削除済み」にする（30日間は設定から戻せる）
        await loadVouchers();
        if (onDeleted) onDeleted();
      } catch (err) {
        del.disabled = false;
        msg("削除に失敗しました：" + (err.code || err.message));
      }
    });
  }

  // ---------- 登録の前にプレビュー／入力の保持／一時保存 ----------
  const pvreqEl = isEdit ? null : q("pvreq");
  if (pvreqEl) {
    pvreqEl.checked = previewFirstOn();
    pvreqEl.addEventListener("change", () => setPreviewFirst(pvreqEl.checked));
  }
  // 登録の入口：「必ずプレビュー」がオンなら、先にプレビューを開く（登録はプレビューの「この内容で登録」から）
  function requestSave() {
    if (pvreqEl && pvreqEl.checked) preview(); else save();
  }

  function serialize() {
    const pv = party.getValue();
    return {
      date: dateEl.value, debitId: debit.getValue().id || "", creditId: credit.getValue().id || "",
      fieldId: field.getValue().id || "", partyId: pv.id || "", partyNew: pv.newName || "",
      memo: memoEl.value, amount: amountEl.value, tax: taxEl.value, taxTouched,
      biz: bizEl.value, bizTouched, bizAmt: bizAmtEl.value, bizMemo: bizMemoEl.value,
      mark: markEl.value, via: viaEl.value, tk: { ...tk }, sv: { ...sv }, remember: rememberEl.checked, detail, recId: draftRecId || "",
      rows: rows.map((r) => ({ side: r.sideEl.value, accId: r.acc.getValue().id || "", amount: r.amountEl.value, tax: r.taxEl.value, biz: r.bizEl.value, memo: r.memoEl.value, sub: r.sub ? { id: r.sub.id, name: r.sub.name } : null }))
    };
  }
  function restore(s) {
    leaveDetail();
    autoMemo = null;
    dateEl.value = s.date || defaultDate();
    debit.setValue(s.debitId); credit.setValue(s.creditId);
    if (s.fieldId && state.fieldsById[s.fieldId]) field.setValue(s.fieldId); else field.clear();
    if (s.partyId && state.partiesById[s.partyId]) party.setValue(s.partyId);
    else if (s.partyNew) party.setNew(s.partyNew); else party.clear();
    memoEl.value = s.memo || ""; amountEl.value = s.amount || ""; markEl.value = s.mark || "";
    taxEl.value = s.tax || "0"; taxTouched = !!s.taxTouched;
    bizEl.value = s.biz || "life"; bizTouched = !!s.bizTouched; bizAmtEl.value = s.bizAmt || ""; bizMemoEl.value = s.bizMemo || "";
    updateBizUI();
    draftRecId = s.recId || null;
    sv = { debit: null, credit: null, ...(s.sv || {}) };
    tk = s.tk ? { id: s.tk.id || "", qty: s.tk.qty || 0, paid: s.tk.paid || 0 } : { id: "", qty: 0, paid: 0 };
    if (s.detail && (s.rows || []).length) {
      enterDetail(s.rows.map((r) => ({ side: r.side, accId: r.accId, amount: r.amount ? parseAmount(r.amount) : 0, tax: parseInt(r.tax, 10) || 0, memo: r.memo, biz: r.biz, sub: r.sub })));
    }
    updateSub();
    retax();
    updateVia();
    if (s.via && !viaWrap.hidden) viaEl.value = s.via;
    refreshParty(party.getValue(), true);
    rememberEl.checked = s.remember === true;
    updateSeq(); updateCand();
  }
  if (!isEdit) {
    const hold = () => setHeld(serialize());
    ["input", "change", "focusout"].forEach((ev) => root.addEventListener(ev, hold));
    entryApi = { fill: fillDraft, hold, alive: () => root.isConnected, copy: copyIn };
  }

  // 複写：入力欄に写す。入力中のものがあれば、消えないように一時保存へ回す
  async function copyIn(s) {
    let parked = false;
    try { parked = await parkState(serialize()); } catch (err) { msg("入力中の内容を一時保存できなかったので、複写をやめました：" + (err.code || err.message)); return; }
    restore(s); setHeld(serialize()); drawDrafts();
    msg(copyMsg(parked));
    root.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  // 一時保存した仕訳（別の端末でも開ける）
  const draftbar = isEdit ? null : q("draftbar");
  function drawDrafts() {
    if (!draftbar) return;
    const list = draftList || [];
    draftbar.hidden = list.length === 0;
    draftbar.innerHTML = list.length
      ? `<strong>一時保存した仕訳（${list.length}件）</strong>` + list.map((d) => `<span class="dft"><span class="chip">${esc(d.label)}</span><button type="button" class="sub" data-open="${esc(d.id)}">開く</button><button type="button" class="sub" data-del="${esc(d.id)}">削除</button></span>`).join("")
      : "";
  }
  async function parkCurrent() {
    const cur = serialize();
    if (isBlankState(cur)) return false;
    await ensureDrafts();
    draftList.unshift({ id: "d_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), savedAt: Date.now(), label: draftLabel(cur), s: cur });
    await writeDrafts();
    return true;
  }
  if (!isEdit) {
    q("park").addEventListener("click", async () => {
      msg("");
      try {
        if (!(await parkCurrent())) return msg("入力がまだ空です。");
        resetForNext();
        drawDrafts();
        msg("一時保存しました。上の「一時保存した仕訳」から続きを開けます。");
      } catch (err) { msg("一時保存に失敗しました：" + (err.code || err.message)); }
    });
    draftbar.addEventListener("click", async (e) => {
      const ob = e.target.closest("button[data-open]"), db_ = e.target.closest("button[data-del]");
      if (!ob && !db_) return;
      msg("");
      try {
        await ensureDrafts();
        if (db_) {
          draftList = draftList.filter((d) => d.id !== db_.dataset.del);
          await writeDrafts(); drawDrafts(); return;
        }
        const item = draftList.find((d) => d.id === ob.dataset.open);
        if (!item) return;
        const parked = await parkCurrentExcept(item.id); // 入力中のものがあれば、消えないように一時保存へ回す
        draftList = draftList.filter((d) => d.id !== item.id);
        await writeDrafts();
        restore(item.s);
        setHeld(serialize());
        drawDrafts();
        msg(parked ? "入力中だった内容は、一時保存に回しました。" : "一時保存した仕訳を開きました。");
      } catch (err) { msg("失敗しました：" + (err.code || err.message)); }
    });
    ensureDrafts().then(drawDrafts).catch(() => {});
  }
  async function parkCurrentExcept() {
    const cur = serialize();
    if (isBlankState(cur)) return false;
    draftList.unshift({ id: "d_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), savedAt: Date.now(), label: draftLabel(cur), s: cur });
    return true;
  }
  setInitial();
  if (!isEdit && pendingCopyMsg) { msg(pendingCopyMsg); pendingCopyMsg = ""; root.scrollIntoView({ block: "start" }); ensureDrafts().then(drawDrafts).catch(() => {}); }
}

// ---------- 複写 ----------
let pendingCopyMsg = "";
const copyMsg = (parked) => `複写しました（日付は今日）。直すところを直して「登録」を押してください。${parked ? "入力中だった内容は、一時保存に回しました。" : ""}`;
async function parkState(s) {
  if (!s || isBlankState(s)) return false;
  await ensureDrafts();
  draftList.unshift({ id: "d_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), savedAt: Date.now(), label: draftLabel(s), s });
  await writeDrafts();
  return true;
}
// 仕訳を、入力欄の内容の形にする
export function voucherToState(vo) {
  const dl = vo.lines.find((l) => l.side === "debit"), cl = vo.lines.find((l) => l.side === "credit");
  const simple = isSimple(vo) && dl.amount === cl.amount && (dl.tax || 0) === (cl.tax || 0) && (!cl.memo || cl.memo === dl.memo || !dl.memo);
  const pl = vo.lines.find((l) => { const a = state.accountsById[l.accId]; return a && (a.kind === "expense" || a.kind === "revenue"); });
  const tl = vo.lines.find((l) => l.ticket && l.ticket.id);
  return {
    date: ymd(new Date()), debitId: simple ? dl.accId : "", creditId: simple ? cl.accId : "",
    fieldId: vo.fieldId || "", partyId: vo.partyId || "", partyNew: "",
    memo: simple ? dl.memo || cl.memo || "" : "", amount: simple ? String(dl.amount) : "", tax: String(simple ? dl.tax || 0 : 0), taxTouched: true,
    biz: pl && pl.biz === "biz" ? "biz" : "life", bizTouched: true, bizAmt: "", bizMemo: "",
    mark: vo.mark || "", via: vo.kind === "bnpl" ? "" : vo.payVia || "", tk: tl ? { id: tl.ticket.id, qty: tl.ticket.qty || 0, paid: 0 } : { id: "", qty: 0, paid: 0 },
    remember: false, detail: !simple, recId: "",
    rows: simple ? [] : vo.lines.map((l) => ({ side: l.side, accId: l.accId, amount: String(l.amount), tax: String(l.tax || 0), biz: l.biz === "biz" ? "biz" : "life", memo: l.memo || "", sub: l.sub || null })),
    sv: simple ? { debit: dl.sub ? { accId: dl.accId, ...dl.sub } : null, credit: cl.sub ? { accId: cl.accId, ...cl.sub } : null } : null
  };
}
export async function copyToEntry(s) {
  $("error").hidden = true;
  if (state.tab === "entry" && entryApi && entryApi.alive && entryApi.alive()) return entryApi.copy(s);
  let parked = false;
  try { parked = await parkState(getHeld()); } catch (err) { $("error").textContent = "入力中の内容を一時保存できなかったので、複写をやめました：" + (err.code || err.message); $("error").hidden = false; return; }
  setHeld(s);
  pendingCopyMsg = copyMsg(parked);
  document.querySelector('#nav [data-tab="entry"]').click();
}

// 複数の仕訳を、日付を1つ選んで、まとめて複写する
const COPY_SKIP = ["depr", "valuation", "adjust", "alloc", "closing", "carry", "bnpl"];
function copySelected() {
  const all = selectedVouchers().slice().sort((a, b) => (a.date === b.date ? (a.seq || 0) - (b.seq || 0) : a.date < b.date ? -1 : 1));
  if (!all.length) return;
  if (all.length === 1) return void copyToEntry(voucherToState(all[0]));
  const vs = all.filter((v) => !COPY_SKIP.includes(v.kind)), skipped = all.length - vs.length;
  if (!vs.length) { openModal(`<div class="dialog"><h2>複写できません</h2><p>選んだ仕訳は、すべて自動で作られた仕訳です。</p><div class="actions"><button type="button" class="primary" id="cp-x">閉じる</button></div></div>`); $("cp-x").addEventListener("click", closeModal); return; }
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true">
    <h2>${vs.length}件の仕訳を複写します</h2>
    <p><label>記帳する日付 <input type="date" id="cp-date" value="${ymd(new Date())}"></label></p>
    ${skipped ? `<p class="note">自動で作られた仕訳 ${skipped}件は、複写しません。</p>` : ""}
    <p class="note">証憑の画像と、払う予定の日は引き継ぎません。</p>
    <div id="cp-prev"></div>
    <p id="cp-msg" class="note"></p>
    <div class="actions"><button type="button" class="sub" id="cp-cancel">やめる</button><button type="button" class="primary" id="cp-ok">${vs.length}件を記帳する</button></div></div>`);
  const dateEl = $("cp-date");
  const newOne = (v, i, date) => ({
    id: "preview" + i, month: monthOf(date), seq: "自動", date, entryDate: ymd(new Date()), late: ymd(new Date()) > date,
    fieldId: v.fieldId || "", partyId: v.partyId || "", mark: v.mark || "",
    lines: v.lines.map((l) => { const x = { ...l }; delete x._acc; if (x.tax) x.tax = taxFor(x.tax, date, (state.accountsById[x.accId] || {}).no); return x; })
  });
  const draw = () => {
    const date = dateEl.value;
    if (!date) { $("cp-prev").innerHTML = ""; return; }
    $("cp-prev").innerHTML = `<div class="tablewrap" style="max-height:45vh;overflow:auto"><table class="tbl prev">
      <thead><tr><th>伝番</th><th>税率</th><th>借方</th><th>貸方</th><th>分野</th><th>取引先</th><th>摘要</th><th class="amt">金額</th><th title="${MARK_ALL}">印</th></tr></thead>
      <tbody>${dayBand(date)}${vs.map((v, i) => voucherRows(newOne(v, i, date), i % 2 === 1)).join("")}</tbody></table></div>`;
  };
  draw();
  dateEl.addEventListener("change", draw);
  $("cp-cancel").addEventListener("click", closeModal);
  $("cp-ok").addEventListener("click", async () => {
    const date = dateEl.value, m = $("cp-msg");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { m.textContent = "日付を入れてください。"; return; }
    const month = monthOf(date);
    if (isClosed(month) && !window.confirm(`${month}月度は締め済みです。記帳すると、締めたときの残高とずれます。記帳しますか？`)) return;
    $("cp-ok").disabled = true; $("cp-cancel").disabled = true; m.textContent = "記帳しています…";
    try {
      const list = month === state.month ? state.vouchers : await fetchMonthVouchers(month);
      let seq = maxSeq(list), shoNo = 0;
      const batch = writeBatch(db), used = {};
      for (let i = 0; i < vs.length; i++) {
        const v = vs[i], data = newOne(v, i, date);
        delete data.id;
        data.seq = ++seq;
        if (v.payVia) data.payVia = v.payVia;
        if (v.sameReason) { data.sameReason = v.sameReason; if (v.sameNote) data.sameNote = v.sameNote; }
        if (isBizExpense(data)) { shoNo = shoNo ? shoNo + 1 : await newShoNo(month); data.shoNo = shoNo; }
        data.createdAt = serverTimestamp(); data.updatedAt = serverTimestamp();
        batch.set(doc(col("vouchers"), "v_" + Date.now().toString(36) + i.toString(36) + Math.random().toString(36).slice(2, 5)), data);
        if (data.partyId && state.partiesById[data.partyId]) used[data.partyId] = (used[data.partyId] || 0) + 1;
      }
      Object.entries(used).forEach(([pid, n]) => batch.update(doc(col("parties"), pid), { lastUsed: date, count: increment(n) }));
      await batch.commit();
      state.allVouchers = null; state.lastDate = date; state.month = month;
      await loadParties(); await loadVouchers();
      sel.clear(); lastSelId = null;
      closeModal();
      renderEntry();
    } catch (err) {
      console.error("[まとめて複写]", err);
      m.textContent = "失敗しました：" + (err.code || err.message);
      $("cp-ok").disabled = false; $("cp-cancel").disabled = false;
    }
  });
}


// ---------- 入力途中の内容の保持（タブを切り替えても残す）／一時保存／プレビュー必須 ----------
const HELD_KEY = "ledger.entryHeld";
let held = null;
function isBlankState(s) {
  return !s.debitId && !s.creditId && !s.fieldId && !s.partyId && !s.partyNew && !(s.memo || "").trim() && !s.amount && !s.mark &&
    !(s.rows || []).some((r) => r.accId || r.amount || (r.memo || "").trim());
}
function setHeld(s) {
  held = s && !isBlankState(s) ? s : null;
  try { if (held) sessionStorage.setItem(HELD_KEY, JSON.stringify(held)); else sessionStorage.removeItem(HELD_KEY); } catch (e) { /* 保存できなくても動く */ }
}
function getHeld() {
  if (held) return held;
  try { const t = sessionStorage.getItem(HELD_KEY); return t ? JSON.parse(t) : null; } catch (e) { return null; }
}
// 画面を切り替える直前に、入力欄の中身を覚えておく（app.js から呼ぶ）
export function holdEntryForm() {
  if (entryApi && entryApi.alive && entryApi.alive()) entryApi.hold();
}
export function clearHeldEntry() { setHeld(null); }
function previewFirstOn() {
  try { return localStorage.getItem("ledger.previewFirst") === "1"; } catch (e) { return false; }
}
function setPreviewFirst(on) {
  try { localStorage.setItem("ledger.previewFirst", on ? "1" : "0"); } catch (e) { /* 保存できなくても動く */ }
}
let draftList = null;
async function ensureDrafts(force) {
  if (draftList && !force) return;
  try {
    const snap = await getDoc(doc(col("meta"), "entryDrafts"));
    draftList = snap.exists() ? (snap.data().items || []) : [];
  } catch (err) { console.error("[一時保存]", err); draftList = draftList || []; }
}
async function writeDrafts() {
  await setDoc(doc(col("meta"), "entryDrafts"), { items: draftList, updatedAt: serverTimestamp() });
}
function draftLabel(s) {
  const p = s.partyId && state.partiesById[s.partyId] ? hk(state.partiesById[s.partyId].name) : s.partyNew || "";
  const memo = (s.memo || "").trim() || ((s.rows || []).map((r) => (r.memo || "").trim()).find(Boolean) || "");
  const amt = s.detail ? (s.rows || []).filter((r) => r.side === "debit").reduce((x, r) => x + (parseAmount(r.amount) || 0), 0) : parseAmount(s.amount) || 0;
  const md = /^\d{4}-\d{2}-\d{2}$/.test(s.date || "") ? fmtMD(s.date) : "";
  return [md, p || memo || "（未入力）", amt ? "¥" + yen(amt) : ""].filter(Boolean).join("　");
}

// ---------- 画面 ----------
export function renderEntry() {
  const v = $("view");
  if (state.accounts.length === 0) {
    v.innerHTML = `<div class="placeholder">先に「設定」で、科目と分野の初期データを入れてください。</div>`;
    return;
  }
  v.innerHTML = `
    <div id="depr-banner" class="bkbanner" hidden></div>
    <div id="rec-banner" class="bkbanner rcbanner" hidden></div>
    <div id="sales-banner" class="bkbanner rcbanner" hidden></div>
    <div class="monthbar">
      <button type="button" class="navbtn" id="m-prev" aria-label="前の月度">◀</button>
      <h2 id="m-title"></h2>
      <button type="button" class="navbtn" id="m-next" aria-label="次の月度">▶</button>
      <select id="m-jump" title="月度を選んで移動" aria-label="月度を選んで移動">${monthOptions()}</select>
      <span class="spacer"></span>
      <button type="button" class="sub" id="m-print" title="この月度の仕訳一覧をA4で印刷（PDFにも保存できます）">この月度を印刷</button>
    </div>
    <section class="panel">
      <h3><span class="bar"></span>新しい仕訳</h3>
      <div id="entry-form"></div>
    </section>
    <section class="panel nopad">
      <div id="selbar" class="selbar" hidden></div>
      <div class="panel-head">
        <h3><span class="bar"></span><span id="list-title"></span></h3>
        <label class="note" for="list-q">絞り込み</label>
        <input type="search" id="list-q" placeholder="取引先・摘要・金額・科目">
        <button type="button" class="sub" id="adv-toggle"></button>
        <button type="button" class="sub" id="cal-import" title="Googleカレンダーの予定を取り込み、日の帯に出します">予定を取り込む</button>
      </div>
      <p class="note" id="cal-msg" hidden></p>
      <div id="adv-box" class="advbox" hidden></div>
      <div class="listnav" id="nav-top">${listNavHtml()}</div>
      <div id="shobanner" hidden></div>
      <div id="shoview" hidden></div>
      <div class="tablewrap listwrap${stickyOn() ? " fix" : ""}" id="listwrap">
        <table class="tbl">
          <thead><tr>
            <th class="chk"><input type="checkbox" id="sel-all" aria-label="表示中の仕訳をすべて選ぶ" title="表示中をすべて選ぶ／外す"></th><th data-sort="date" data-base="伝番" title="押すと日付の順（古い順・新しい順）">伝番</th><th title="証憑番号（事業の経費）">証憑</th><th>税率</th><th data-sort="debit" data-base="借方" title="押すと借方の科目の順">借方</th><th data-sort="credit" data-base="貸方" title="押すと貸方の科目の順">貸方</th><th data-sort="field" data-base="分野" title="押すと分野の順">分野</th><th data-sort="party" data-base="取引先" title="押すと取引先の順">取引先</th><th data-sort="memo" data-base="摘要" title="押すと摘要の順">摘要</th><th class="amt" data-sort="amount" data-base="金額" title="押すと金額の順">金額</th><th title="${MARK_ALL}">印</th>
          </tr></thead>
          <tbody id="vbody"></tbody>
          <tfoot><tr><th class="chk"></th><th data-sort="date" data-base="伝番">伝番</th><th>証憑</th><th>税率</th><th data-sort="debit" data-base="借方">借方</th><th data-sort="credit" data-base="貸方">貸方</th><th data-sort="field" data-base="分野">分野</th><th data-sort="party" data-base="取引先">取引先</th><th data-sort="memo" data-base="摘要">摘要</th><th class="amt" data-sort="amount" data-base="金額">金額</th><th title="${MARK_ALL}">印</th></tr></tfoot>
        </table>
      </div>
      <div class="listnav" id="nav-bottom">${listNavHtml()}</div>
      <div class="totals" id="totals"></div>
    </section>`;
  $("m-prev").addEventListener("click", () => changeMonth(-1));
  $("m-next").addEventListener("click", () => changeMonth(1));
  $("listwrap").addEventListener("click", (e) => { const th = e.target.closest("th[data-sort]"); if (th) clickSort(th.dataset.sort); });
  $("m-jump").addEventListener("change", (e) => { if (e.target.value) gotoMonth(e.target.value); });
  $("m-print").addEventListener("click", () => window.print());
  $("list-q").addEventListener("input", drawList);
  setupAdv();
  $("cal-import").addEventListener("click", async (e) => {
    const msg = $("cal-msg"); e.target.disabled = true; msg.hidden = false; msg.textContent = "Googleの許可の画面を確認してください…";
    try { const r = await importCalendar(); msg.textContent = `予定を取り込みました（${r.count}件・${r.months}か月分）。`; drawList(); }
    catch (err) { console.error(err); msg.textContent = "取り込めませんでした：" + err.message; }
    e.target.disabled = false;
  });
  document.querySelectorAll(".listnav").forEach((nav) => {
    nav.addEventListener("click", (e) => { const b = e.target.closest("button[data-nav]"); if (b) navGo(b.dataset.nav); });
    nav.addEventListener("change", (e) => {
      if (e.target.matches("select[data-jump]")) { jumpToDate(e.target.value); e.target.value = ""; }
      if (e.target.matches("input[data-sticky]")) setSticky(e.target.checked);
      if (e.target.matches("input[data-shoview]")) { try { localStorage.setItem("ledger.shoView", e.target.checked ? "1" : "0"); } catch {} document.querySelectorAll("input[data-shoview]").forEach((c) => { c.checked = e.target.checked; }); drawList(); return; }
      if (e.target.matches("input[data-nosal]")) { setNoSal(e.target.checked); document.querySelectorAll("input[data-nosal]").forEach((c) => { c.checked = e.target.checked; }); drawList(); }
    });
  });
  $("sel-all").addEventListener("change", (e) => {
    if (e.target.checked) curList.forEach((vo) => sel.add(vo.id)); else curList.forEach((vo) => sel.delete(vo.id));
    drawList();
  });
  $("vbody").addEventListener("click", (e) => {
    const cell = e.target.closest("td.chk");
    if (cell) {
      const id = cell.parentElement.dataset.vid;
      const input = cell.querySelector("input");
      if (!input) return;
      if (e.target !== input) input.checked = !input.checked;
      toggleSel(id, input.checked, e.shiftKey);
      return;
    }
    const tr = e.target.closest("tr[data-vid]");
    if (!tr) return;
    const vo = state.vouchers.find((x) => x.id === tr.dataset.vid);
    if (vo) openEdit(vo);
  });
  mountVoucherForm($("entry-form"), { onSaved: drawList });
  drawList();
  renderDeprBanner($("depr-banner"), async () => { renderEntry(); });
}

// 月度を選んで移動する選択肢（仕訳を始めた月 26.1 から、いまの月度の翌月まで）
function monthOptions() {
  const now = new Date(), end = String(now.getFullYear()).slice(2) + "." + (now.getMonth() + 1);
  const opts = [`<option value="">月度を選ぶ…</option>`];
  let m = shiftMonth(end, 1), n = 0;
  while (n++ < 240) {
    const [yy, mm] = m.split(".");
    opts.push(`<option value="${m}"${m === state.month ? " selected" : ""}>${2000 + parseInt(yy, 10)}年${mm}月度</option>`);
    if (m === "26.1") break;
    m = shiftMonth(m, -1);
  }
  return opts.join("");
}
// 小さなカレンダーで日を押したとき：別の月度でも、その月度に切り替えてから、その日の帯へ移動する
document.addEventListener("ledger-gotodate", async (e) => {
  const date = e.detail && e.detail.date; if (!date || !document.getElementById("vbody")) return;
  try {
    const m = monthOf(date);
    if (m !== state.month) await changeMonth(0, m);
    await new Promise((r) => setTimeout(r, 0));
    jumpToDate(date);
  } catch (err) { console.error(err); }
});
async function gotoMonth(m) {
  const cur = state.month;
  await changeMonth(0, m);
  if (!state.month) state.month = cur;
}
async function changeMonth(delta, to) {
  sel.clear(); lastSelId = null; // 月をまたいだ選択はしない
  state.touched = null; pendingScroll = null; // 別の月度へ移ったら、直前の印は外す
  state.month = to || shiftMonth(state.month, delta);
  state.lastDate = null;
  try {
    await loadVouchers();
  } catch (err) {
    $("error").textContent = "仕訳の読み込みに失敗しました：" + err.code;
    $("error").hidden = false;
  }
  renderEntry();
}

export function openEdit(vo, after, seq) {
  const done = after || renderEntry;
  $("error").hidden = true;
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true">
    <h2>仕訳を修正（${esc(vo.month)}-${esc(vo.seq)}）</h2>
    ${seq ? `<div class="seqbar"><strong>${seq.i}／${seq.n}件目</strong>
      <button type="button" class="sub" id="seq-skip">この仕訳は直さず次へ</button>
      <button type="button" class="sub" id="seq-stop">ここで終了</button></div>` : ""}
    <div id="edit-form"></div></div>`);
  if (seq) {
    $("seq-skip").addEventListener("click", () => { closeModal(); seq.onSkip(); });
    $("seq-stop").addEventListener("click", () => { closeModal(); seq.onStop(); });
  }
  mountVoucherForm($("edit-form"), {
    voucher: vo,
    onSaved: () => { closeModal(); done(); },
    onCancel: () => { closeModal(); if (seq) seq.onStop(); },
    onDeleted: () => { closeModal(); done(); },
    onCopy: (s) => { closeModal(); if (seq) seq.onStop(); copyToEntry(s); }
  });
}

// ---------- 一覧のスクロール操作（手順I1d） ----------
function stickyOn() {
  try { return localStorage.getItem("ledger.stickyHead") !== "0"; } catch (e) { return true; } // 初期値は「固定する」
}
function setSticky(on) {
  try { localStorage.setItem("ledger.stickyHead", on ? "1" : "0"); } catch (e) { /* 保存できなくても動く */ }
  const lw = $("listwrap");
  if (lw) lw.classList.toggle("fix", on);
  document.querySelectorAll("input[data-sticky]").forEach((c) => { c.checked = on; });
}
// 一覧の並び：日付（古い順／新しい順）か、借方・貸方・分野・取引先・摘要・金額。端末に覚える
const SORT_KEY = "ledger.listSort", DATEDIR_KEY = "ledger.listOrder";
const SORTS = { date: "日付", debit: "借方", credit: "貸方", field: "分野", party: "取引先", memo: "摘要", amount: "金額" };
function getSort() {
  try { const o = JSON.parse(localStorage.getItem(SORT_KEY)); if (o && SORTS[o.key]) return { key: o.key, dir: o.dir === "desc" ? "desc" : "asc" }; } catch (e) { /* 初期値へ */ }
  try { return { key: "date", dir: localStorage.getItem(DATEDIR_KEY) === "desc" ? "desc" : "asc" }; } catch (e) { return { key: "date", dir: "asc" }; }
}
function putSort(o) {
  try { localStorage.setItem(SORT_KEY, JSON.stringify(o)); if (o.key === "date") localStorage.setItem(DATEDIR_KEY, o.dir); } catch (e) { /* 保存できなくても動く */ }
}
const orderDesc = () => { const o = getSort(); return o.key === "date" && o.dir === "desc"; };
const orderLabel = () => { const o = getSort(); return o.key === "date" ? (o.dir === "desc" ? "並び順：新しい順 ⇅" : "並び順：古い順 ⇅") : `並び順：${SORTS[o.key]}順${o.dir === "desc" ? "（降順）" : ""} ⇅`; };
function resortTo(o) { putSort(o); drawList(); const env = scrollEnv(); env.top = 0; }
function clickSort(key) { // 見出しを押す：同じ項目なら昇順・降順を入れ替え、別の項目なら切り替える
  const o = getSort();
  resortTo(o.key === key ? { key, dir: o.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "amount" ? "desc" : "asc" });
}
// 並べ替えの材料：k＝並べる値、none＝その項目が空、g＝まとまりの印、label＝帯に出す名前
function sortInfo(vo, key) {
  if (key === "debit" || key === "credit") {
    const l = vo.lines.find((x) => x.side === key), a = l && state.accountsById[l.accId];
    return a ? { k: a.no, g: a.id, label: `${a.no} ${hk(a.name)}` } : { k: 0, none: true, g: "_", label: "（科目なし）" };
  }
  if (key === "field") { const f = state.fieldsById[vo.fieldId]; return f ? { k: f.no, g: f.id, label: `${f.no} ${hk(f.name)}` } : { k: 0, none: true, g: "_", label: "分野なし" }; }
  if (key === "party") { const p = state.partiesById[vo.partyId]; return p ? { k: norm(p.kana || p.name), g: p.id, label: hk(p.name) } : { k: "", none: true, g: "_", label: "取引先なし" }; }
  if (key === "memo") { const m = ((vo.lines.find((l) => (l.memo || "").trim()) || {}).memo || "").trim(); return { k: norm(m), none: !m, g: "" , label: "" }; }
  return { k: vo.lines.filter((l) => l.side === "debit").reduce((t, l) => t + l.amount, 0), g: "", label: "" };
}
const GROUPED = ["debit", "credit", "field", "party"];
function listNavHtml() {
  return `<button type="button" class="sub" data-nav="order" title="一覧の並びを、古い順と新しい順で切り替えます（新しい順なら、直近の仕訳が入力欄のすぐ下に来ます）">${orderLabel()}</button>
    <button type="button" class="sub" data-nav="top">⇈ 一番上へ</button>
    <button type="button" class="sub" data-nav="prev">◀ 前へ</button>
    <button type="button" class="sub" data-nav="next">次へ ▶</button>
    <button type="button" class="sub" data-nav="bottom">一番下へ ⇊</button>
    <select data-jump aria-label="日付を選んで移動"><option value="">日付を選んで移動…</option></select>
    <label class="note"><input type="checkbox" data-sticky ${stickyOn() ? "checked" : ""}> 見出しを固定</label>
    ${noSalBox(getNoSal(), "")}
    <label class="note"><input type="checkbox" data-shoview ${shoViewOn() ? "checked" : ""}> 証憑一覧</label>`;
}
const shoViewOn = () => { try { return localStorage.getItem("ledger.shoView") === "1"; } catch { return false; } };
function drawJumpOptions(list, groups) {
  if (groups) { // 日付の並びでないときは、まとまり（帯）へ移動する
    const o = groups.length ? `<option value="">まとまりを選んで移動…</option>` + groups.map((g, i) => `<option value="g:${i}">${esc(g.label)}（${g.n}件）</option>`).join("") : `<option value="">（この並びでは、日付の移動は使えません）</option>`;
    document.querySelectorAll("select[data-jump]").forEach((s) => { s.innerHTML = o; });
    return;
  }
  const days = [];
  list.forEach((vo) => { const last = days[days.length - 1]; if (last && last.date === vo.date) last.n++; else days.push({ date: vo.date, n: 1 }); });
  const opts = `<option value="">日付を選んで移動…</option>` + days.map((d) => {
    const wd = new Date(d.date + "T00:00:00").getDay();
    return `<option value="${esc(d.date)}">${esc(fmtMD(d.date))}（${WD[wd]}）${d.n}件</option>`;
  }).join("");
  document.querySelectorAll("select[data-jump]").forEach((s) => { s.innerHTML = opts; });
}
// スクロールの部品（見出しを固定しているときは一覧の中、していないときは画面全体を動かす）
function scrollEnv() {
  const lw = $("listwrap");
  const fix = lw.classList.contains("fix");
  const head = lw.querySelector("thead").getBoundingClientRect().height;
  if (fix) {
    return {
      viewH: lw.clientHeight - head, head,
      get top() { return lw.scrollTop; },
      set top(y) { lw.scrollTo({ top: y, behavior: "smooth" }); },
      max: lw.scrollHeight - lw.clientHeight,
      posOf: (tr) => tr.getBoundingClientRect().top - lw.getBoundingClientRect().top + lw.scrollTop - head
    };
  }
  return {
    viewH: window.innerHeight - 40, head: 0,
    get top() { return window.scrollY; },
    set top(y) { window.scrollTo({ top: y, behavior: "smooth" }); },
    max: document.documentElement.scrollHeight - window.innerHeight,
    posOf: (tr) => tr.getBoundingClientRect().top + window.scrollY - 20
  };
}
function navGo(act) {
  if (act === "order") { const o = getSort(); resortTo({ key: "date", dir: o.key === "date" ? (o.dir === "desc" ? "asc" : "desc") : (localStorage.getItem(DATEDIR_KEY) === "desc" ? "desc" : "asc") }); return; }
  const env = scrollEnv();
  const rows = [...document.querySelectorAll("#vbody tr.day, #vbody tr.grp, #vbody tr.v1")]; // 日付・まとまりの帯と、仕訳の先頭行だけを区切りにする
  if (act === "top") { env.top = 0; return; }
  if (act === "bottom") { env.top = env.max; return; }
  const pos = rows.map((r) => env.posOf(r));
  const cur = env.top;
  if (act === "next") {
    const i = pos.findIndex((p) => p > cur + env.viewH - 4); // いま見えている範囲の外にある、最初の行
    env.top = i < 0 ? env.max : Math.max(0, pos[i]);
  } else {
    const goal = cur - env.viewH;
    if (goal <= 0) { env.top = 0; return; }
    const i = pos.findIndex((p) => p >= goal - 2);
    env.top = i < 0 ? 0 : Math.max(0, pos[i]);
  }
}
function jumpToDate(date) {
  if (!date) return;
  if (date.startsWith("g:")) { const tr = document.querySelector(`#vbody tr.grp[data-gi="${date.slice(2)}"]`); if (tr) scrollScroll(tr); return; }
  const tr = document.querySelector(`#vbody tr.day[data-date="${date}"]`);
  if (!tr) return;
  scrollScroll(tr);
}
function scrollScroll(tr) { const env = scrollEnv(); env.top = Math.max(0, env.posOf(tr)); }

// ---------- 選んだ仕訳の一括操作（手順I1b） ----------
let pendingScroll = null;   // 記帳・修正のあと、一覧を動かす向き（"top"＝修正した仕訳を一番上へ／"bottom"＝新規は一番下へ）
const sel = new Set();      // 選んだ仕訳のid（表示中の月度だけ）
let lastSelId = null;       // Shift+クリックの範囲選択の起点
let curList = [];           // いま表示している（絞り込み後の）仕訳

function toggleSel(id, on, shift) {
  if (shift && lastSelId && lastSelId !== id) {
    const a = curList.findIndex((x) => x.id === lastSelId), b = curList.findIndex((x) => x.id === id);
    if (a >= 0 && b >= 0) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      for (let i = lo; i <= hi; i++) { if (on) sel.add(curList[i].id); else sel.delete(curList[i].id); }
    }
  } else if (on) sel.add(id); else sel.delete(id);
  lastSelId = id;
  drawList();
}

function selectedVouchers() {
  return state.vouchers.filter((vo) => sel.has(vo.id));
}

function drawSelBar() {
  const bar = $("selbar");
  if (!bar) return;
  const vs = selectedVouchers();
  const all = $("sel-all");
  if (all) {
    const n = curList.filter((vo) => sel.has(vo.id)).length;
    all.checked = curList.length > 0 && n === curList.length;
    all.indeterminate = n > 0 && n < curList.length;
  }
  if (!vs.length) { bar.hidden = true; bar.innerHTML = ""; return; }
  const total = vs.reduce((s, vo) => s + vo.lines.filter((l) => l.side === "debit").reduce((x, l) => x + l.amount, 0), 0);
  bar.hidden = false;
  bar.innerHTML = `<span><strong>${vs.length}件</strong>を選択中（借方計 ¥${yen(total)}）</span>
    <button type="button" class="sub" id="sel-prev">選んだ分をプレビュー</button>
    <button type="button" class="sub" id="sel-print">選んだ分を印刷</button>
    <button type="button" class="sub" id="sel-copy">複写</button>
    <button type="button" class="sub" id="sel-edit">順に修正</button>
    <button type="button" class="sub" id="sel-bulk">まとめて修正</button>
    <button type="button" class="sub" id="sel-biz">事業にする</button>
    <button type="button" class="sub" id="sel-life">生活にする</button>
    <button type="button" class="danger" id="sel-del">まとめて削除</button>
    <button type="button" class="sub" id="sel-clear">選択を解除</button>`;
  $("sel-clear").addEventListener("click", () => { sel.clear(); lastSelId = null; drawList(); });
  $("sel-prev").addEventListener("click", previewSelected);
  $("sel-print").addEventListener("click", printSelectedOnly);
  $("sel-edit").addEventListener("click", editSelected);
  $("sel-copy").addEventListener("click", copySelected);
  $("sel-bulk").addEventListener("click", () => openBulkEdit(selectedVouchers(), () => { sel.clear(); lastSelId = null; renderEntry(); }, "まとめて修正"));
  $("sel-del").addEventListener("click", deleteSelected);
  $("sel-biz").addEventListener("click", () => retagSelected("biz"));
  $("sel-life").addEventListener("click", () => retagSelected("life"));
}

// 選んだ仕訳の「事業／生活」をまとめて付け替える（直前に自動でバックアップ）
function retagSelected(mode) {
  const vs = selectedVouchers();
  if (!vs.length) return;
  const label = mode === "biz" ? "事業" : "生活";
  const changing = vs.filter((vo) => vo.lines.some((l) => (l.biz === "biz" ? "biz" : "life") !== mode));
  const closed = [...new Set(vs.map((vo) => vo.month))].filter((m) => isClosed(m));
  openModal(`<div class="dialog" role="dialog" aria-modal="true">
    <h2>${vs.length}件の仕訳を「${label}」にします</h2>
    <p class="note">そのうち、いまと違う印になるのは${changing.length}件です。仕訳の中の損益の科目（経費・売上）の印が、すべて「${label}」に変わります。1つの仕訳に事業と生活が混ざっているものも、すべて「${label}」になります。</p>
    <p class="note">金額や科目は変わりません。P/Lの「Ⅰ 事業」と「Ⅳ 生活費」への振り分けだけが変わります。</p>
    <p class="note">実行の直前に、全データのバックアップ（JSONファイル）が自動でダウンロードされます。</p>
    ${closed.length ? `<p class="note"><strong>${esc(closed.join("・"))}月度は締め済みです。</strong>P/Lの振り分けが、締めたときと変わることがあります。</p>` : ""}
    <p id="rt-msg" class="note"></p>
    <div class="actions">
      <button type="button" class="sub" id="rt-cancel">やめる</button>
      <button type="button" class="primary" id="rt-ok">バックアップして「${label}」にする</button>
    </div></div>`);
  $("rt-cancel").addEventListener("click", closeModal);
  $("rt-ok").addEventListener("click", async () => {
    $("rt-ok").disabled = true; $("rt-cancel").disabled = true;
    const m = $("rt-msg");
    try {
      m.textContent = "バックアップを保存しています…";
      await downloadFullBackup("my-ledger-backup-事業生活の付け替え前");
      for (let i = 0; i < vs.length; i += 400) {
        m.textContent = `付け替えています… ${Math.min(i + 400, vs.length)}／${vs.length}`;
        const batch = writeBatch(db);
        vs.slice(i, i + 400).forEach((vo) => batch.update(doc(col("vouchers"), vo.id), {
          lines: vo.lines.map((l) => { const x = { ...l, biz: mode }; delete x._acc; return x; }), updatedAt: serverTimestamp()
        }));
        await batch.commit();
      }
      await loadVouchers();
      sel.clear(); lastSelId = null;
      closeModal();
      renderEntry();
    } catch (err) {
      console.error("[事業/生活の付け替え]", err);
      m.textContent = "失敗しました：" + (err.code || err.message) + "（途中まで付け替わっている可能性があります。一覧を確認してください）";
      $("rt-cancel").disabled = false; $("rt-cancel").textContent = "閉じる";
      loadVouchers().then(drawList).catch(() => {});
    }
  });
}

function previewSelected() {
  const vs = selectedVouchers();
  if (!vs.length) return;
  const d = vs.reduce((s, vo) => s + vo.lines.filter((l) => l.side === "debit").reduce((x, l) => x + l.amount, 0), 0);
  const c = vs.reduce((s, vo) => s + vo.lines.filter((l) => l.side === "credit").reduce((x, l) => x + l.amount, 0), 0);
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true">
    <h2>選んだ仕訳のプレビュー（${vs.length}件）</h2>
    <p class="note">借方計 ¥${yen(d)} ／ 貸方計 ¥${yen(c)} ${d === c ? "一致 ✓" : "不一致 ⚠"}</p>
    <div class="tablewrap"><table class="tbl prev">
      <thead><tr><th>伝番</th><th>税率</th><th>借方</th><th>貸方</th><th>分野</th><th>取引先</th><th>摘要</th><th class="amt">金額</th><th title="${MARK_ALL}">印</th></tr></thead>
      <tbody>${vs.map((vo, i) => (i === 0 || vs[i - 1].date !== vo.date ? dayBand(vo.date) : "") + voucherRows(vo, i % 2 === 1)).join("")}</tbody></table></div>
    <div class="actions"><button type="button" class="primary" id="pv-close">閉じる</button></div></div>`);
  $("pv-close").addEventListener("click", closeModal);
  $("pv-close").focus();
}

function editSelected() {
  const ids = selectedVouchers().map((vo) => vo.id);
  if (!ids.length) return;
  const n = ids.length;
  const finish = () => { sel.clear(); lastSelId = null; renderEntry(); };
  const step = (k) => {
    while (k < n && !state.vouchers.find((x) => x.id === ids[k])) k++; // 月度が変わるなどで見えなくなった分は飛ばす
    if (k >= n) return finish();
    const vo = state.vouchers.find((x) => x.id === ids[k]);
    openEdit(vo, () => step(k + 1), { i: k + 1, n, onSkip: () => step(k + 1), onStop: finish });
  };
  step(0);
}

function deleteSelected() {
  const vs = selectedVouchers();
  if (!vs.length) return;
  const list = vs.slice(0, 12).map((vo) => {
    const t = vo.lines.filter((l) => l.side === "debit").reduce((x, l) => x + l.amount, 0);
    return `<li>${esc(vo.month + "-" + vo.seq)}　${esc(fmtMD(vo.date))}　${esc(hk(partyLabel(vo.partyId)))}　¥${yen(t)}</li>`;
  }).join("");
  openModal(`<div class="dialog" role="dialog" aria-modal="true">
    <h2>${vs.length}件の仕訳を削除します</h2>
    <ul class="dellist">${list}${vs.length > 12 ? `<li>…ほか${vs.length - 12}件</li>` : ""}</ul>
    <p class="note">削除の直前に、全データのバックアップ（JSONファイル）が自動でダウンロードされます。削除した仕訳は30日間、「設定」→「削除した仕訳」から元に戻せます。</p>
    ${isClosed(state.month) ? `<p class="note"><strong>${esc(state.month)}月度は締め済みです。</strong>削除すると、締めたときの残高とずれます。</p>` : ""}
    <p id="dl-msg" class="note"></p>
    <div class="actions">
      <button type="button" class="sub" id="dl-cancel">やめる</button>
      <button type="button" class="danger" id="dl-ok">バックアップして削除する</button>
    </div></div>`);
  $("dl-cancel").addEventListener("click", closeModal);
  $("dl-ok").addEventListener("click", async () => {
    $("dl-ok").disabled = true; $("dl-cancel").disabled = true;
    const m = $("dl-msg");
    try {
      m.textContent = "バックアップを保存しています…";
      await downloadFullBackup("my-ledger-backup-一括削除前");
      const ids = vs.map((vo) => vo.id);
      for (let i = 0; i < ids.length; i += 400) {
        m.textContent = `削除しています… ${Math.min(i + 400, ids.length)}／${ids.length}`;
        const batch = writeBatch(db);
        ids.slice(i, i + 400).forEach((id) => batch.update(doc(col("vouchers"), id), { deleted: true, deletedAt: Date.now(), updatedAt: serverTimestamp() }));
        await batch.commit();
      }
      await loadVouchers();
      sel.clear(); lastSelId = null;
      closeModal();
      renderEntry();
    } catch (err) {
      console.error("[一括削除]", err);
      m.textContent = "失敗しました：" + (err.code || err.message) + "（途中まで削除されている可能性があります。一覧を確認してください）";
      $("dl-cancel").disabled = false; $("dl-cancel").textContent = "閉じる";
      loadVouchers().then(drawList).catch(() => {});
    }
  });
}

function fmtMD(dateStr) {
  return `${parseInt(dateStr.slice(5, 7), 10)}/${parseInt(dateStr.slice(8, 10), 10)}`;
}

// ---------- こだわり検索（表示中の月度の中だけ） ----------
const advNew = () => ({ debit: [], credit: [], fields: [], parties: [], memo: "", min: "", max: "", biz: "all", marks: [], noParty: false, noField: false });
const TINT_KEY = "my-ledger-tint";
const tintOn = () => { try { return localStorage.getItem(TINT_KEY) === "1"; } catch (e) { return false; } };
let adv = advNew(), advOpen = false;
const advCount = () => (adv.debit.length ? 1 : 0) + (adv.credit.length ? 1 : 0) + (adv.fields.length ? 1 : 0) + (adv.parties.length ? 1 : 0) + (adv.memo.trim() ? 1 : 0) + (adv.min !== "" ? 1 : 0) + (adv.max !== "" ? 1 : 0) + (adv.biz !== "all" ? 1 : 0) + (adv.marks.length ? 1 : 0) + (adv.noParty ? 1 : 0) + (adv.noField ? 1 : 0);
const isPL = (l) => { const a = state.accountsById[l.accId]; return !!a && (a.kind === "expense" || a.kind === "revenue"); };
export function advMatchOf(c, vo, accountsById) {
  const lines = vo.lines || [];
  if (c.debit.length && !lines.some((l) => l.side === "debit" && c.debit.includes(l.accId))) return false;
  if (c.credit.length && !lines.some((l) => l.side === "credit" && c.credit.includes(l.accId))) return false;
  if (c.fields.length && !c.fields.includes(vo.fieldId)) return false;
  if (c.parties.length && !c.parties.includes(vo.partyId)) return false;
  const m = norm(c.memo || "").trim();
  if (m && !norm(lines.map((l) => l.memo || "").join(" ")).includes(m)) return false;
  const total = lines.filter((l) => l.side === "debit").reduce((t, l) => t + l.amount, 0);
  const mn = c.min === "" ? null : parseAmount(c.min), mx = c.max === "" ? null : parseAmount(c.max);
  if (mn != null && !isNaN(mn) && total < mn) return false;
  if (mx != null && !isNaN(mx) && total > mx) return false;
  const pl = lines.filter((l) => { const a = accountsById[l.accId]; return a && (a.kind === "expense" || a.kind === "revenue"); });
  if (c.biz === "biz" && !pl.some((l) => l.biz === "biz")) return false;
  if (c.biz === "life" && !pl.some((l) => l.biz !== "biz")) return false;
  if (c.biz === "alloc" && vo.kind !== "alloc") return false;
  if (c.marks.length && !c.marks.includes(vo.mark || "")) return false;
  if (c.noParty && vo.partyId) return false;
  if (c.noField && vo.fieldId) return false;
  return true;
}
// 月末のチェックリストなどから「取引先なし／分野なしだけ」の絞り込みを付けて記帳画面を開く
export function presetBlankFilter(kind) {
  adv = advNew(); if (kind === "party") adv.noParty = true; if (kind === "field") adv.noField = true; advOpen = true;
}
const advMatch = (vo) => advCount() === 0 || advMatchOf(adv, vo, state.accountsById);

function setupAdv() {
  const box = $("adv-box"), tg = $("adv-toggle");
  if (!box || !tg) return;
  if (state.advPreset) { presetBlankFilter(state.advPreset); state.advPreset = null; }
  box.hidden = !advOpen;
  tg.addEventListener("click", () => { advOpen = !advOpen; box.hidden = !advOpen; drawList(); });
  const accOk = (a) => !(a.name.startsWith("（") || a.name === "ー") && !a.hidden;
  const multi = (key, label, getItems, labelOf) => `<div class="adv-c"><label>${label}</label><div class="multi" data-key="${key}"></div></div>`;
  box.innerHTML = `<div class="advgrid">
      ${multi("debit", "借方の科目")}${multi("credit", "貸方の科目")}${multi("fields", "分野")}${multi("parties", "取引先")}
      <div class="adv-c"><label>摘要に含む文字</label><input type="text" id="adv-memo" autocomplete="off"></div>
      <div class="adv-c"><label>金額（以上）</label><input type="text" id="adv-min" inputmode="numeric"></div>
      <div class="adv-c"><label>金額（以下）</label><input type="text" id="adv-max" inputmode="numeric"></div>
      <div class="adv-c"><label>印</label><div class="advmarks">${["☆", "★", "◇", "◆"].map((m) => `<label><input type="checkbox" data-mark="${m}">${m}</label>`).join("")}</div></div>
      <div class="adv-c adv-wide"><label>入っていないもの</label><div class="advmarks"><label><input type="checkbox" id="adv-nop">取引先なし だけ</label><label><input type="checkbox" id="adv-nof">分野なし だけ</label></div></div>
      <div class="adv-c adv-wide"><label>事業／生活</label><div class="advmarks">${[["all", "すべて"], ["biz", "事業"], ["life", "生活"], ["alloc", "按分仕訳だけ"]].map(([v, n]) => `<label><input type="radio" name="adv-biz" value="${v}">${n}</label>`).join("")}<button type="button" class="sub" id="adv-tint"></button></div></div>
      <div class="adv-c adv-end"><span class="note" id="adv-count"></span> <button type="button" class="sub" id="adv-clear">条件をクリア</button></div>
    </div>`;
  const defs = {
    debit: [() => state.accounts.filter(accOk).map((a) => ({ id: a.id, no: a.no, name: a.name, kana: a.kana || "", count: 0, html: accChip(a) })), (id) => { const a = state.accountsById[id]; return a ? `${a.no} ${a.name}` : ""; }],
    fields: [() => state.fields.map((f) => ({ id: f.id, no: f.no, name: f.name, kana: "", count: 0, html: `<span class="fd"><b>${esc(f.no)}</b>${esc(hk(f.name))}</span>` })), (id) => { const f = state.fieldsById[id]; return f ? `${f.no} ${hk(f.name)}` : ""; }],
    parties: [() => state.parties.map((p) => ({ id: p.id, no: null, name: p.name, kana: p.kana || "", count: p.count || 0, spot: !!p.spot, html: `<span class="pn">${esc(hk(p.name))}</span>` })), (id) => { const p = state.partiesById[id]; return p ? hk(p.name) : ""; }]
  };
  defs.credit = defs.debit;
  const draws = [];
  box.querySelectorAll(".multi").forEach((host) => {
    const key = host.dataset.key, [getItems, labelOf] = defs[key];
    host.innerHTML = `<div class="chips"></div><div class="cmb"></div>`;
    const chips = host.querySelector(".chips");
    const draw = () => { chips.innerHTML = adv[key].map((id) => `<span class="chip2">${esc(labelOf(id))}<button type="button" data-rm="${esc(id)}" aria-label="外す">×</button></span>`).join(""); };
    chips.addEventListener("click", (e) => { const b = e.target.closest("[data-rm]"); if (!b) return; adv[key] = adv[key].filter((x) => x !== b.dataset.rm); draw(); drawList(); });
    const cb = createCombo(host.querySelector(".cmb"), { getItems, labelOf, onChange(v) { if (v.id && !adv[key].includes(v.id)) { adv[key].push(v.id); draw(); drawList(); } cb.clear(); }, onEnter() {} });
    draws.push(draw);
  });
  const sync = () => {
    $("adv-memo").value = adv.memo; $("adv-min").value = adv.min; $("adv-max").value = adv.max;
    box.querySelectorAll("[data-mark]").forEach((c) => { c.checked = adv.marks.includes(c.dataset.mark); });
    box.querySelectorAll('input[name="adv-biz"]').forEach((r) => { r.checked = r.value === adv.biz; });
    $("adv-nop").checked = !!adv.noParty; $("adv-nof").checked = !!adv.noField;
    draws.forEach((d) => d());
  };
  const upd = () => { const n = advCount(); $("adv-count").textContent = n ? `条件はすべて満たすものが出ます（${n}件指定中）` : ""; drawList(); };
  $("adv-memo").addEventListener("input", (e) => { adv.memo = e.target.value; upd(); });
  $("adv-min").addEventListener("input", (e) => { adv.min = e.target.value.trim(); upd(); });
  $("adv-max").addEventListener("input", (e) => { adv.max = e.target.value.trim(); upd(); });
  box.addEventListener("change", (e) => {
    if (e.target.matches("[data-mark]")) { adv.marks = [...box.querySelectorAll("[data-mark]:checked")].map((c) => c.dataset.mark); upd(); }
    if (e.target.matches('input[name="adv-biz"]')) { adv.biz = e.target.value; upd(); }
    if (e.target.id === "adv-nop") { adv.noParty = e.target.checked; upd(); }
    if (e.target.id === "adv-nof") { adv.noField = e.target.checked; upd(); }
  });
  $("adv-clear").addEventListener("click", () => { adv = advNew(); sync(); upd(); });
  const tintBtn = $("adv-tint");
  const drawTint = () => { tintBtn.textContent = tintOn() ? "色付け：入（事業＝緑／按分＝紫）" : "事業・按分に色を付ける"; tintBtn.classList.toggle("primary", tintOn()); const vb = $("vbody"); if (vb) vb.classList.toggle("tint", tintOn()); };
  tintBtn.addEventListener("click", () => { try { localStorage.setItem(TINT_KEY, tintOn() ? "0" : "1"); } catch (er) { /* 保存できなくても続ける */ } drawTint(); });
  drawTint();
  sync(); $("adv-count").textContent = advCount() ? `条件はすべて満たすものが出ます（${advCount()}件指定中）` : "";
}

function voucherText(vo) {
  const parts = [];
  vo.lines.forEach((l) => {
    const a = state.accountsById[l.accId];
    parts.push(a ? a.name : "", l.memo, String(l.amount));
  });
  parts.push(partyLabel(vo.partyId), fieldLabel(vo.fieldId));
  return norm(parts.join(" "));
}

// プレビュー用の日付の帯（例：11/12（木））
// 登録前プレビューの表（売上帳簿からも使う）
export function previewTableHtml(vo) {
  return `<div class="tablewrap"><table class="tbl prev">
        <thead><tr><th>伝番</th><th>税率</th><th>借方</th><th>貸方</th><th>分野</th><th>取引先</th><th>摘要</th><th class="amt">金額</th><th title="${MARK_ALL}">印</th></tr></thead>
        <tbody>${dayBand(vo.date)}${voucherRows(vo, false)}</tbody></table></div>`;
}
function dayBand(date) {
  const wd = new Date(date + "T00:00:00").getDay();
  const wdc = wd === 6 ? "sat" : wd === 0 ? "sun" : "";
  return `<tr class="day"><td colspan="9"><div class="dh"><span class="d num">${esc(fmtMD(date))}</span> <span class="wd ${wdc}">${WD[wd]}</span></div></td></tr>`;
}

// 事業と生活が混ざった仕訳（手で分けた按分など）かどうか：損益の行に、事業と生活の両方がある
function bizMix(vo) {
  const pl = vo.lines.filter((l) => ["expense", "revenue"].includes((state.accountsById[l.accId] || {}).kind));
  return pl.length > 1 && pl.some((l) => l.biz === "biz") && pl.some((l) => l.biz !== "biz");
}
function voucherRows(vo, alt, check) {
  const debits = vo.lines.filter((l) => l.side === "debit");
  const credits = vo.lines.filter((l) => l.side === "credit");
  const n = Math.max(debits.length, credits.length);
  const multi = debits.length > 1 || credits.length > 1;
  const total = debits.reduce((s, l) => s + l.amount, 0);
  const firstLine = vo.lines[0] || {};
  const isRev = credits.some((l) => (state.accountsById[l.accId] || {}).kind === "revenue");
  const mixed = bizMix(vo);
  const cls = (vo.kind === "alloc" || mixed ? "alcrow " : vo.lines.some((l) => l.biz === "biz" && ["expense", "revenue"].includes((state.accountsById[l.accId] || {}).kind)) ? "bizrow " : "") + (multi ? "cmp " : "") + (alt ? "alt " : "") + (check && sel.has(vo.id) ? "sel " : "") + (check && state.touched && state.touched.id === vo.id ? "touched" : "");
  // 複合仕訳：行ごとにメモが違うときは、科目の下にその行のメモを出す。全部同じ（または1つだけ）なら、摘要の列に最初の行で1回だけ出す
  const memos = [...new Set(vo.lines.map((l) => (l.memo || "").trim()).filter(Boolean))];
  const perLine = multi && memos.length > 1;
  // 売上の仕訳は、行ごとのメモが違っても「売上M/D」を摘要の欄に出す
  const saleMemo = perLine ? memos.find((m) => /^売上\d{1,2}\/\d{1,2}$/.test(m)) || "" : "";
  const memoCell = (i) => (perLine ? (i === 0 ? saleMemo : "") : multi ? (i === 0 ? memos.join(" ／ ") : "") : [...new Set([debits[i] && debits[i].memo, credits[i] && credits[i].memo].filter(Boolean))].join(" ／ "));
  const chipOf = (l) => {
    const a = l && state.accountsById[l.accId];
    const tag = a && (mixed || vo.kind === "alloc") && ["expense", "revenue"].includes(a.kind) ? (l.biz === "biz" ? ' <span class="chip biz">事業</span>' : ' <span class="chip life">生活</span>') : "";
    const sn = a ? subName(l, a, vo.month) : "";
    return a ? accChip(a) + (sn ? `<span class="subtag">${esc(sn)}</span>` : "") + (multi ? ` <span class="num muted">${yen(l.amount)}</span>` : "") + tag + (perLine && (l.memo || "").trim() && (l.memo || "").trim() !== saleMemo ? `<span class="lm">${esc(hk(l.memo.trim()))}</span>` : "") : "";
  };
  const fd = state.fieldsById[vo.fieldId];
  let html = "";
  for (let i = 0; i < n; i++) {
    const first = i === 0;
    html += `<tr data-vid="${esc(vo.id)}" class="${cls}${first ? " v1" : ""}${i < n - 1 ? " cont" : ""}">
      ${check ? `<td class="chk">${first ? `<input type="checkbox" aria-label="この仕訳を選ぶ"${sel.has(vo.id) ? " checked" : ""}>` : ""}</td>` : ""}
      <td class="num muted ${multi && first ? "first" : ""}">${first ? esc(vo.month + "-" + vo.seq) : ""}</td>
      ${check ? `<td class="num muted">${first && vo.shoNo ? esc(vo.shoNo) + (vo.shoKept ? " ✓" : "") : ""}</td>` : ""}
      <td>${(() => { const l = [debits[i], credits[i]].find((x) => x && x.tax) || {}; return multi || first ? (l.tax ? esc(l.tax) + "%" : "ー") : ""; })()}</td>
      <td>${chipOf(debits[i])}</td>
      <td>${chipOf(credits[i])}</td>
      ${first ? `<td class="mg"${n > 1 ? ` rowspan="${n}"` : ""}>${fd ? `<span class="fd"><b>${esc(fd.no)}</b>${esc(hk(fd.name))}</span>` : ""}</td>
      <td class="mg"${n > 1 ? ` rowspan="${n}"` : ""}>${esc(hk(vo._partyName || partyLabel(vo.partyId)))}</td>` : ""}
      <td class="memo">${esc(hk(memoCell(i)))}${first && vo.late ? ` <span class="chip late">後日記帳 ${esc(fmtMD(vo.entryDate))}</span>` : ""}${first ? kindChip(vo) : ""}${first && mixed && vo.kind !== "alloc" ? ' <span class="chip kind kind-alloc">按分</span>' : ""}${mixed || vo.kind === "alloc" ? "" : (() => { const l = [debits[i], credits[i]].find((x) => x && x.biz === "biz" && ["expense", "revenue"].includes((state.accountsById[x.accId] || {}).kind)); return l ? ' <span class="chip biz">事業</span>' : ""; })()}</td>
      <td class="amt num ${isRev ? "inc" : ""}">${first ? (isRev ? "+" : "") + yen(total) : ""}</td>
      <td class="mk"${first && vo.mark ? ` title="${esc(MARK_TIP[vo.mark] || "")}"` : ""}>${first ? esc(vo.mark || "") : ""}</td>
    </tr>`;
  }
  return html;
}

function drawList() {
  const titleEl = $("list-title");
  if (!titleEl) return;
  ensureCal(state.month).then((got) => { if (got) drawList(); });
  $("m-title").textContent = `${state.month}月度`;
  renderShoBanner($("shobanner"), state.vouchers, state.month, async () => { await loadVouchers(); drawList(); });
  { const sw = $("shoview"), lw = $("listwrap");
    if (sw && lw) {
      if (shoViewOn()) { lw.hidden = true; sw.hidden = false; titleEl.textContent = `${state.month}月度の証憑`; renderShoView(sw, async () => { await loadVouchers(); drawList(); }); return; }
      lw.hidden = false; sw.hidden = true;
    } }
  const qv = norm($("list-q").value).trim();
  // 同じ日の中で、普通の記帳を先に、月次決算の仕訳をあとに並べる（月次決算のあとで普通の記帳を足しても、帯の上に入る）
  const list = state.vouchers.filter((vo) => (!qv || voucherText(vo).includes(qv)) && advMatch(vo)).map((vo, i) => ({ vo, i })).sort((a, b) => (a.vo.date < b.vo.date ? -1 : a.vo.date > b.vo.date ? 1 : (isMonthEndVoucher(a.vo) ? 1 : 0) - (isMonthEndVoucher(b.vo) ? 1 : 0) || a.i - b.i)).map((x) => x.vo);
  const sort = getSort(), desc = sort.dir === "desc", byDate = sort.key === "date";
  let shown = list, groups = null;
  if (byDate) { if (desc) shown = [...list].reverse(); } // 新しい順のときは、日付も日の中の並びも逆にする
  else {
    const idx = new Map(list.map((v, i) => [v, i])), info = new Map(list.map((v) => [v, sortInfo(v, sort.key)]));
    shown = [...list].sort((a, b) => {
      const x = info.get(a), y = info.get(b);
      if (x.none !== y.none) return x.none ? 1 : -1; // 空のものは、昇順でも降順でも最後
      let c = x.k < y.k ? -1 : x.k > y.k ? 1 : 0;
      if (c && desc) c = -c;
      return c || idx.get(a) - idx.get(b); // 同じなら日付順
    });
    if (GROUPED.includes(sort.key)) {
      groups = [];
      shown.forEach((v) => { const i = info.get(v); let g = groups[groups.length - 1]; if (!g || g.g !== i.g) { g = { g: i.g, label: i.label, n: 0, sum: 0 }; groups.push(g); } g.n++; g.sum += v.lines.filter((l) => l.side === "debit").reduce((t, l) => t + l.amount, 0); });
    }
  }
  curList = shown;
  document.querySelectorAll("#listwrap th[data-sort]").forEach((th) => { th.textContent = th.dataset.base + (th.dataset.sort === sort.key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""); });
  let gi = -1;
  document.querySelectorAll('button[data-nav="order"]').forEach((b) => { b.textContent = orderLabel(); });
  let bandDone = false;
  for (const id of [...sel]) if (!state.vouchers.some((x) => x.id === id)) sel.delete(id);
  titleEl.textContent = `${state.month}月度の仕訳  ${list.length}件${qv || advCount() ? `（全${state.vouchers.length}件）` : ""}`;
  { const tg = $("adv-toggle"); if (tg) { const n = advCount(); tg.textContent = `こだわり検索${n ? `（${n}件指定中）` : ""} ${advOpen ? "▲" : "▼"}`; } }
  let html = "";
  let curDate = "";
  let altIdx = 0;
  // 日ごとの支出・収入（内事業）と、月の頭からの累計（絞り込みに関係なく、その月全体で数える）
  const dayAgg = new Map();
  const nsOn = getNoSal();
  state.vouchers.forEach((x) => {
    const g = dayAgg.get(x.date) || { out: 0, outBiz: 0, inc: 0, incBiz: 0, cum: 0, cumBiz: 0 };
    x.lines.forEach((l) => {
      const a = state.accountsById[l.accId];
      if (!a) return;
      if (nsOn && isSalAcc(a)) return;
      if (l.side === "debit" && a.kind === "expense") { g.out += l.amount; if (l.biz === "biz") g.outBiz += l.amount; }
      if (l.side === "credit" && a.kind === "revenue") { g.inc += l.amount; if (l.biz === "biz") g.incBiz += l.amount; }
    });
    dayAgg.set(x.date, g);
  });
  { let c = 0, cb = 0; [...dayAgg.keys()].sort().forEach((d) => { const g = dayAgg.get(d); c += g.inc - g.out; cb += g.incBiz - g.outBiz; g.cum = c; g.cumBiz = cb; }); }
  { const vb = $("vbody"); if (vb) vb.classList.toggle("tint", tintOn()); }
  shown.forEach((vo, vi) => {
    if (groups && (vi === 0 || sortInfo(shown[vi - 1], sort.key).g !== sortInfo(vo, sort.key).g)) {
      const g = groups[++gi];
      html += `<tr class="grp" data-gi="${gi}"><td colspan="11"><div class="dh dh1 gh"><span class="d">${esc(g.label)}</span><span class="note">${g.n}件</span><span class="cum">合計 ¥${yen(g.sum)}</span></div></td></tr>`;
      altIdx = 0;
    }
    if (byDate && vo.date !== curDate) {
      curDate = vo.date;
      const day = list.filter((x) => x.date === curDate);
      const g = dayAgg.get(curDate) || { out: 0, outBiz: 0, inc: 0, incBiz: 0, cum: 0, cumBiz: 0 };
      const net = g.inc - g.out, netBiz = g.incBiz - g.outBiz;
      const wd = new Date(curDate + "T00:00:00").getDay();
      const wdc = wd === 6 ? "sat" : wd === 0 ? "sun" : "";
      const m = (n) => (n < 0 ? `¥-${yen(-n)}` : `¥${yen(n)}`), sg = (n) => (n > 0 ? `+¥${yen(n)}` : n < 0 ? `¥-${yen(-n)}` : "¥0");
      const cl = (n, f, c) => (n < 0 ? `<span class="${c}">${f(n)}</span>` : f(n));
      const incTxt = `収入 ${m(g.inc)}${g.inc > 0 && g.incBiz !== g.inc ? `（内事業 ${m(g.incBiz)}）` : ""}`;
      html += `<tr class="day" data-date="${esc(curDate)}"><td colspan="11"><div class="dh dh1"><span class="d num">${esc(fmtMD(curDate))}</span>
        <span class="wd ${wdc}">${WD[wd]}</span>${bandHtml(curDate)}
        <span>支出 ${m(g.out)}（内事業 ${m(g.outBiz)}）</span>
        <span>${incTxt}</span>
        <span class="note">${day.length}件</span>
        <span>収支 ${cl(net, sg, "hl-neg")}（内事業 ${cl(netBiz, sg, "hl-neg")}）</span>
        <span class="cum">累計収支 ${cl(g.cum, sg, "hl-cneg")}（内事業 ${cl(g.cumBiz, sg, "hl-cneg")}）</span></div></td></tr>`;
      altIdx = 0;
    }
    if (byDate && !bandDone && isMonthEndVoucher(vo)) { bandDone = true; html += `<tr class="mebandrow"><td colspan="11"><div class="meband">── 月次決算 ──</div></td></tr>`; altIdx = 0; }
    html += voucherRows(vo, altIdx % 2 === 1, true);
    altIdx++;
  });
  let totHtml = "";
  if (!list.length) html = `<tr><td colspan="10" class="empty">この月度の仕訳はまだありません。</td></tr>`;
  else if (dayAgg.size) {
    const T = { out: 0, outBiz: 0, inc: 0, incBiz: 0 }; let last = null;
    [...dayAgg.keys()].sort().forEach((d) => { const g = dayAgg.get(d); T.out += g.out; T.outBiz += g.outBiz; T.inc += g.inc; T.incBiz += g.incBiz; last = g; });
    const m = (n) => (n < 0 ? `¥-${yen(-n)}` : `¥${yen(n)}`), sg = (n) => (n > 0 ? `+¥${yen(n)}` : n < 0 ? `¥-${yen(-n)}` : "¥0");
    const cl = (n) => (n < 0 ? `<span class="hl-cneg">${sg(n)}</span>` : sg(n));
    totHtml = `<tr class="mtot"><td colspan="11"><div class="dh dh1 tot"><span class="d">${esc(state.month)}月度 合計${nsOn ? '<span class="note">（給与面を除く）</span>' : ""}</span><span class="note">${state.vouchers.length}件</span>
      <span>支出合計 ${m(T.out)}（内事業 ${m(T.outBiz)}）</span><span>収入合計 ${m(T.inc)}（内事業 ${m(T.incBiz)}）</span>
      <span class="cum">累計収支 ${cl(last.cum)}（内事業 ${cl(last.cumBiz)}）</span></div></td></tr>`;
    html = desc ? totHtml + html : html + totHtml; // 新しい順のときは、月の合計を一番上に
  }
  $("vbody").innerHTML = html;
  if (pendingScroll) {
    const k = pendingScroll; pendingScroll = null;
    requestAnimationFrame(() => {
      const t = state.touched, tr = t && document.querySelector(`#vbody tr.v1[data-vid="${t.id}"]`);
      if (!tr) return;
      const env = scrollEnv();
      if (k === "bottom") env.top = env.max; else if (k === "top0") env.top = 0; else env.top = Math.max(0, env.posOf(tr));
    });
  }
  drawJumpOptions(shown, byDate ? null : groups || []);
  drawSelBar();
  renderRecBanner($("rec-banner"), (d) => { if (entryApi) entryApi.fill(d); });
  renderSalesBanner($("sales-banner")); // 売掛金の入金のお知らせ（売上帳簿の設定があるときだけ）
  let dt = 0, ct = 0;
  state.vouchers.forEach((vo) => vo.lines.forEach((l) => { if (l.side === "debit") dt += l.amount; else ct += l.amount; }));
  renderSideBal();
  renderSideBud();
  $("totals").innerHTML = `<span class="note">この月度の借方合計 ¥${yen(dt)}／貸方合計 ¥${yen(ct)}</span>
    <span class="${dt === ct ? "ok" : "ng"}">${dt === ct ? "一致 ✓" : "不一致 ⚠"}</span>`;
}
