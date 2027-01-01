// 給与シミュレーション（給与タブの中）：給与 → 通勤手当を除く → 渡す元の額 → 払うもの → 生活費支給 → 残り（ゼロが正解）
// 保存先 meta/salarySim = { months:{ "2026-12":{vals,recover,exVals,irr:[{id,name,amount,date,mode,debitAccId,bankId,voucherId}]} }, extras:[{id,name,amount}], useLoans }
import { askPost } from "./confirm.js?v=0.2I71";
import { salarySheetHtml, simSheetHtml, printPages } from "./salprint.js?v=0.2I71";
import { state, col, loadAllVouchers, fetchMonthVouchers, loadVouchers, isClosed } from "./state.js?v=0.2I71";
import { $, esc, yen, ymd, monthOf, openModal, closeModal, showError } from "./util.js?v=0.2I71";
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { loadCfg, balance25, lastDayOfPrevMonth, defaultPayDate, applySalarySim } from "./salary.js?v=0.2I71";
import { loadLoans } from "./payments.js?v=0.2I71";
import { payIn } from "./loancore.js?v=0.2I71";
import { loanPaidMap } from "./paycore.js?v=0.2I71";
import { simulateSalary, lastSaved } from "./salarysimcore.js?v=0.2I71";
import { loadTaxPlan } from "./residenttax.js?v=0.2I71";
import { isCash } from "./cashflow.js?v=0.2I71";

let YM = "";
const rid = () => "ex_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
const keyOfYm = (ym) => `${ym.slice(2, 4)}.${parseInt(ym.slice(5, 7), 10)}`;
const accByNo = (no) => state.accounts.find((a) => a.no === no);
const md = (d) => (d ? `${parseInt(d.slice(5, 7), 10)}/${parseInt(d.slice(8, 10), 10)}` : "");
const N = (x) => Math.round(Number(String(x ?? "").replace(/[^0-9-]/g, "")) || 0);

export async function loadSim() {
  const s = await getDoc(doc(col("meta"), "salarySim"));
  state.salarySim = s.exists() ? s.data() : {};
  state.salarySim.months = state.salarySim.months || {};
  state.salarySim.extras = state.salarySim.extras || [];
  if (state.salarySim.useLoans === undefined) state.salarySim.useLoans = true;
  return state.salarySim;
}
const saveSim = () => setDoc(doc(col("meta"), "salarySim"), { ...state.salarySim, updatedAt: serverTimestamp() });

// 実際に記帳した給与（その月に払われた、賞与でない給与の仕訳）から、数字を取り出す
export function actualSalary(list, ym, commuteLabel) {
  const v = list.find((x) => !x.deleted && x.kind === "salary" && (x.date || "").slice(0, 7) === ym && !/^bonus/.test(x.id || ""));
  if (!v) return null;
  let net = 0, ded = 0, commute = 0;
  (v.lines || []).forEach((l) => {
    const a = state.accountsById[l.accId]; if (!a) return;
    if (isCash(a) && l.side === "debit") net += l.amount;
    if ((a.no === 94 || a.no === 95)) ded += l.side === "debit" ? l.amount : -l.amount;
    if (l.side === "credit" && (a.no === 25 || a.no === 49) && (/通勤手当/.test(l.memo || "") || (commuteLabel && (l.memo || "").startsWith(commuteLabel)))) commute += l.amount;
  });
  return { id: v.id, date: v.date, net, ded, pay: net + ded, commute, base: net - commute, v };
}
// 生活費支給（76）の仕訳：その月に払ったもの
export function actualLife(list, ym) {
  const a = accByNo(76); if (!a) return { amount: 0, dates: [] };
  let amount = 0; const dates = [];
  list.forEach((v) => {
    if (v.deleted || (v.date || "").slice(0, 7) !== ym) return;
    (v.lines || []).forEach((l) => { if (l.accId === a.id && l.side === "debit") { amount += l.amount; if (!dates.includes(v.date)) dates.push(v.date); } });
  });
  return { amount, dates: dates.sort() };
}

// 記帳済みの給与の仕訳から、項目ごとの金額を取り出す（保存した数字がないときの代わり）
function deriveVals(v, items) {
  const vals = {}; let recover = 0;
  items.forEach((it) => {
    let s = 0;
    (v.lines || []).forEach((l) => {
      const m = l.memo || "", hit = m === it.label || m.startsWith(it.label);
      if (it.group === "pay") { if (l.side === "credit" && hit) s += l.amount; }
      else if (l.side === "debit" && hit) s += l.amount; else if (l.side === "credit" && m.startsWith(it.label + "の還付")) s -= l.amount;
    });
    vals[it.key] = s ? String(s) : "";
  });
  (v.lines || []).forEach((l) => { const a = state.accountsById[l.accId]; if (a && a.no === 25 && l.side === "credit") recover += l.amount; });
  return { vals, recover: String(recover) };
}
const chip = (cls, t) => `<span class="chip ${cls}">${esc(t)}</span>`;
const done = (d, extra) => chip("biz", `支払い済み${d ? `（${md(d)}）` : ""}${extra || ""}`);
const wait = (t) => chip("late", t);

export async function renderSalarySim(host) {
  host.innerHTML = `<section class="panel"><p class="note">読み込んでいます…</p></section>`;
  let cfg, list, sim, loans;
  try { [cfg, list, sim, loans] = await Promise.all([loadCfg(), loadAllVouchers(), loadSim(), loadLoans()]); }
  catch (err) { host.innerHTML = ""; showError("読み込めませんでした：" + (err.code || err.message)); return; }
  if (!YM) YM = ymd(new Date()).slice(0, 7);
  const payDate = defaultPayDate(YM, cfg.payDay);
  const [py, pm] = YM.split("-").map(Number), wm = pm === 1 ? 12 : pm - 1;
  const saved = sim.months[YM], base = saved || lastSaved(sim.months, YM) || {};
  const rec0 = balance25(list, lastDayOfPrevMonth(payDate));
  const W = { vals: { ...(base.vals || {}) }, recover: saved && saved.recover !== undefined ? saved.recover : rec0, exVals: { ...(base.exVals || {}) }, irr: saved && saved.irr ? saved.irr.map((x) => ({ ...x })) : [] };
  const items = cfg.items;
  const commuteLabel0 = (items.find((i) => i.commute) || {}).label || "通勤手当";
  const act = actualSalary(list, YM, commuteLabel0), LOCK = !!act;
  if (LOCK) { // 記帳済みの給与は、確定した数字を出す（予定の数字は使わない）
    const d = saved && saved.actual ? { vals: saved.vals || {}, recover: saved.recover !== undefined ? saved.recover : "0" } : deriveVals(act.v, items);
    W.vals = { ...d.vals }; W.recover = d.recover;
  }
  const commuteLabel = (items.find((i) => i.commute) || {}).label || "通勤手当";
  const taxes = await loadTaxPlan(YM).catch(() => []);
  const loanRows = sim.useLoans ? loans.filter((l) => l.deduct).map((l) => ({ id: l.id, name: l.name, amount: payIn(l, keyOfYm(YM)) })).filter((x) => x.amount) : [];
  const paidMap = loanPaidMap(list);
  const life = actualLife(list, YM);
  const compute = () => simulateSalary({ items, vals: W.vals, recover: W.recover, extras: sim.extras, exVals: W.exVals, loanDeduct: loanRows.reduce((s, l) => s + l.amount, 0), taxes, irr: W.irr });
  const row = (it) => `<div class="simrow"><span>${esc(it.label)}</span><input type="text" inputmode="numeric" data-k="${esc(it.key)}" value="${esc(W.vals[it.key] ?? "")}" placeholder="0"${LOCK ? " disabled" : ""}></div>`;
  host.innerHTML = `<section class="panel">
    <div class="actions" style="justify-content:flex-start;flex-wrap:wrap;align-items:center">
      <h3 style="margin:0"><span class="bar"></span>${pm}月${cfg.payDay}日支給（${wm}月分）</h3>
      <input type="month" id="sm-ym" value="${esc(YM)}">
      ${LOCK ? "" : `<button type="button" class="sub" id="sm-copy">前月の数字を写す</button>`}
      <button type="button" class="sub" id="sm-cfg">「給与から引く額」の設定</button>
      <button type="button" class="sub" id="sm-print" title="この画面を、A4縦1枚で印刷します（PDFにも保存できます）">印刷（A4縦）</button>
      <button type="button" class="sub" id="sm-print2" title="1枚目に給与、2枚目にこの画面を、続けて印刷します">給与といっしょに印刷（2枚）</button></div>
    ${act ? `<p class="ok">✓ ${esc(act.date)}に記帳済みです。給与の数字は確定していて、動かせません（記帳画面で給与の仕訳を削除すると、予定の数字に戻せます）</p>` : saved ? "" : `<p class="note">この月の数字はまだ保存していません。前月の数字を初期値にしています。</p>`}
    <div class="gcards">
      <div class="gcard"><h4>${LOCK ? "支給（記帳済み・確定）" : "支給（予定）"}</h4>${items.filter((i) => i.group === "pay").map(row).join("")}
        <div class="simrow"><span>仮払交通費の回収（先月末の残高）</span><input type="text" inputmode="numeric" id="sm-rec" value="${esc(W.recover)}"${LOCK ? " disabled" : ""}></div>
        <div class="simtot"><span>支給額計</span><strong id="sm-pay"></strong></div></div>
      <div class="gcard"><h4>${LOCK ? "控除（記帳済み・確定）" : "控除（予定）"}</h4>${items.filter((i) => i.group === "ded").map(row).join("")}
        <div class="simtot"><span>控除額計</span><strong id="sm-ded"></strong></div></div></div>
    <div class="tablewrap"><table class="tbl" id="sm-flow" style="min-width:0"><thead><tr><th>項目</th><th class="amt">予定</th><th class="amt">実際</th><th>状態</th></tr></thead><tbody id="sm-flowb"></tbody></table></div>
    <p class="note">「予定」は上の入力欄と設定から、「実際」は記帳した仕訳から自動で出ます。手取りから通勤手当（仮払の回収＋雑収入）の全体を除いた額が、家族に渡す元の額です。「渡す元の残り」が0円になれば正解です。</p>
    <p id="sm-msg" class="note"></p>
    <div class="actions" style="justify-content:flex-start"><button type="button" class="primary" id="sm-save">${LOCK ? "追加の引く項目などを保存" : "この月の数字を保存"}</button>${LOCK ? "" : `<button type="button" class="sub" id="sm-apply">給与の入力欄に写す</button>`}</div></section>`;
  let tmr = null;
  const snap = () => ({ vals: W.vals, recover: W.recover, exVals: W.exVals, irr: W.irr, ...(saved && saved.actual ? { actual: saved.actual, date: saved.date } : {}) });
  const auto = () => {
    clearTimeout(tmr);
    tmr = setTimeout(async () => {
      sim.months[YM] = snap();
      try { await saveSim(); const m = $("sm-msg"); if (m) m.textContent = "自動で保存しました。"; } catch (err) { console.error(err); }
    }, 800);
  };
  const upd = () => {
    const r = compute();
    $("sm-pay").textContent = yen(r.pay) + "円"; $("sm-ded").textContent = yen(r.ded) + "円";
    // 実際の合計
    const paidTax = taxes.filter((t) => t.paid).reduce((s, t) => s + t.amount, 0);
    const paidLoan = loanRows.filter((l) => paidMap.get(l.id + "|" + keyOfYm(YM))).reduce((s, l) => s + l.amount, 0);
    const paidIrr = W.irr.filter((x) => x.mode === "voucher" && x.voucherId).reduce((s, x) => s + N(x.amount), 0);
    const paidAct = paidTax + paidLoan + paidIrr;
    const T = (a, b, c, d, cls) => `<tr class="${cls || ""}"><td>${a}</td><td class="amt">${b}</td><td class="amt">${c}</td><td>${d || ""}</td></tr>`;
    const sec = (t) => `<tr class="grp"><td colspan="4">${t}</td></tr>`;
    let h = sec("1. 給与");
    h += T("総支給額", yen(r.pay), act ? yen(act.pay) : "—", act ? done(act.date) : wait("未記帳"));
    h += T("　控除（源泉所得税・社保など）", "−" + yen(r.ded), act ? "−" + yen(act.ded) : "—", act ? chip("biz", "天引き済み") : "");
    h += T("手取り（振込額）", yen(r.net), act ? yen(act.net) : "—", "", "sub");
    h += T(`　通勤手当を除く<div class="note">仮払の回収 ${yen(r.rec)} ＋ 雑収入 ${yen(r.zatsu)}</div>`, "−" + yen(r.commute), act ? "−" + yen(act.commute) : "—", act ? chip("biz", "記帳済み") : "");
    h += T("渡す元の額", yen(r.base), act ? yen(act.base) : "—", "", "sub");
    h += sec("2. 渡す元から払うもの");
    loanRows.forEach((l) => { const p = paidMap.get(l.id + "|" + keyOfYm(YM)); h += T(`借入返済：${esc(l.name)}`, yen(l.amount), p ? yen(l.amount) : "—", p ? done(p.date) : wait("未払い")); });
    taxes.forEach((t) => { h += T(`${esc(t.kindName)} 第${t.n}期<div class="note">納期限 ${esc(md(t.baseDue))}${t.due !== t.baseDue ? ` → ${esc(md(t.due))}` : ""}${t.offset ? `／総額 ${yen(t.full)}、うち充当 ${yen(t.offset)}` : ""}</div>`, yen(t.amount), t.paid ? yen(t.amount) : "—", t.paid ? done(t.paidDate) : `${wait("未払い")} <button type="button" class="sub" data-gotax="1">納付タブへ</button>`); });
    r.exLines.forEach((e) => { h += T(`${esc(e.name)}<div class="note">設定の項目</div>`, `<input type="text" inputmode="numeric" data-x="${esc(e.id)}" value="${esc(W.exVals[e.id] ?? e.amount)}" style="width:90px;text-align:right">`, "—", chip("gy", "画面の数字")); });
    W.irr.forEach((x) => { h += T(`${esc(x.name)}<div class="note">追加の引く項目 <button type="button" class="sub" data-irrdel="${esc(x.id)}">消す</button></div>`, yen(N(x.amount)), x.mode === "voucher" && x.voucherId ? yen(N(x.amount)) : "—", x.mode === "voucher" ? (x.voucherId ? done(x.date, "・仕訳あり") : wait("仕訳なし")) : chip("gy", `画面の数字のみ${x.date ? `（${md(x.date)}）` : ""}`)); });
    h += `<tr><td colspan="4"><button type="button" class="sub" id="sm-irradd">＋ 追加の引く項目を足す</button></td></tr>`;
    h += T("払うものの計", yen(r.deduct), yen(paidAct), "", "sub");
    h += sec("3. 生活費として渡す");
    h += T("生活費支給（76 家計費）", yen(r.family), life.amount ? yen(life.amount) : "—", life.amount ? done(life.dates.join("・").replace(/\d{4}-(\d+)-(\d+)/g, (m0, a, b) => `${+a}/${+b}`)) : `${wait("未記帳")} <button type="button" class="sub" id="sm-life">生活費支給を記帳…</button>`);
    const remPlan = r.family - r.family;
    const remAct = act ? act.base - paidAct - life.amount : null;
    h += T("渡す元の残り（ゼロが正解）", yen(remPlan), remAct === null ? "—" : yen(remAct), remAct === null ? "" : remAct === 0 ? chip("biz", "✓ 手取りを使い切りました") : chip("gy", remAct > 0 ? `あと${yen(remAct)}円` : `${yen(-remAct)}円 払いすぎ`), "sub");
    $("sm-flowb").innerHTML = h;
    $("sm-flowb").querySelectorAll("input[data-x]").forEach((i) => i.addEventListener("input", () => { W.exVals[i.dataset.x] = i.value; auto(); }));
    $("sm-flowb").querySelectorAll("input[data-x]").forEach((i) => i.addEventListener("change", () => upd()));
    $("sm-flowb").querySelectorAll("[data-gotax]").forEach((b) => b.addEventListener("click", () => import("./salary.js?v=0.2I71").then((m) => m.openTaxTab())));
    $("sm-flowb").querySelectorAll("[data-irrdel]").forEach((b) => b.addEventListener("click", () => irrDelete(b.dataset.irrdel)));
    const ia = $("sm-irradd"); if (ia) ia.addEventListener("click", irrForm);
    const lb = $("sm-life"); if (lb) lb.addEventListener("click", () => lifeForm(remAct === null ? r.family : Math.max(remAct, 0)));
  };
  // 追加の引く項目（仕訳を作る／作らない）
  const irrForm = () => {
    const accOpts = (f) => `<option value="">選んでください</option>` + state.accounts.filter((a) => !a.hidden && f(a)).map((a) => `<option value="${a.id}">${esc(a.no + " " + a.name)}</option>`).join("");
    openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>追加の引く項目</h2>
      <p class="note">生活費支給の前に、渡す元から引く項目です（先払いしたものなど）。</p>
      <div style="display:grid;grid-template-columns:110px 1fr;gap:8px 10px;align-items:center">
        <span>名前</span><input type="text" id="ir-name" placeholder="例：先払いした○○">
        <span>金額</span><input type="text" inputmode="numeric" id="ir-amt" placeholder="5000">
        <span>日付</span><input type="date" id="ir-date" value="${esc(ymd(new Date()))}">
        <span>仕訳</span><span><label><input type="radio" name="ir-mode" value="none" checked> 作らない（画面の数字だけ）</label>　<label><input type="radio" name="ir-mode" value="voucher"> 作る</label></span>
        <span class="irv">借方の科目</span><select id="ir-dr" class="irv">${accOpts((a) => !isCash(a))}</select>
        <span class="irv">払った口座</span><select id="ir-bk" class="irv">${accOpts((a) => isCash(a))}</select></div>
      <div id="ir-prev" class="note" style="margin-top:8px"></div>
      <p id="ir-msg" class="note"></p>
      <div class="actions"><button type="button" class="sub" id="ir-x">閉じる</button><button type="button" class="primary" id="ir-ok">追加</button></div></div>`);
    const mode = () => document.querySelector('input[name="ir-mode"]:checked').value;
    const refresh = () => {
      const v = mode() === "voucher";
      document.querySelectorAll(".irv").forEach((e) => { e.style.display = v ? "" : "none"; });
      const dr = state.accountsById[$("ir-dr").value], bk = state.accountsById[$("ir-bk").value], a = N($("ir-amt").value);
      $("ir-prev").textContent = v ? `できる仕訳：借方 ${dr ? dr.no + " " + dr.name : "（科目を選んでください）"} ${yen(a)} ／ 貸方 ${bk ? bk.no + " " + bk.name : "（口座を選んでください）"} ${yen(a)}` : "";
    };
    document.querySelectorAll('input[name="ir-mode"], #ir-dr, #ir-bk, #ir-amt').forEach((e) => { e.addEventListener("input", refresh); e.addEventListener("change", refresh); });
    refresh();
    $("ir-x").addEventListener("click", closeModal);
    $("ir-ok").addEventListener("click", async () => {
      const name = $("ir-name").value.trim(), amount = N($("ir-amt").value), date = $("ir-date").value, m = mode(), dr = $("ir-dr").value, bk = $("ir-bk").value;
      const msg = $("ir-msg");
      if (!name) { msg.textContent = "名前を入れてください。"; return; }
      if (!(amount > 0)) { msg.textContent = "金額を入れてください。"; return; }
      const x = { id: rid(), name, amount, date, mode: m, debitAccId: "", bankId: "", voucherId: "" };
      try {
        if (m === "voucher") {
          if (!date) { msg.textContent = "日付を入れてください。"; return; }
          if (!dr || !bk) { msg.textContent = "借方の科目と、払った口座を選んでください。"; return; }
          if (isClosed(monthOf(date))) { msg.textContent = `${monthOf(date)}は締めてあります。月末の画面で締めを外してから記帳してください。`; return; }
          const month = monthOf(date), lst = await fetchMonthVouchers(month), today = ymd(new Date());
          const id = `irr_${YM}_${x.id}`;
          const data = { month, date, seq: Math.max(lst.maxSeqAll || 0, ...lst.map((v) => v.seq || 0)) + 1, entryDate: today, late: today > date, fieldId: cfg.fieldId || "", partyId: "", mark: "", batchId: `irr-${YM}`,
            lines: [{ side: "debit", accId: dr, amount, tax: 0, memo: name, tags: [], biz: "life" }, { side: "credit", accId: bk, amount, tax: 0, memo: name, tags: [], biz: "life" }], createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
          if (!(await askPost([data]))) return;
          await setDoc(doc(col("vouchers"), id), data);
          x.debitAccId = dr; x.bankId = bk; x.voucherId = id;
          state.allVouchers = null; await loadVouchers();
        }
        W.irr.push(x); sim.months[YM] = snap(); await saveSim();
        closeModal(); renderSalarySim(host);
      } catch (err) { console.error(err); msg.textContent = "保存できませんでした：" + (err.code || err.message); }
    });
  };
  const irrDelete = async (id) => {
    const x = W.irr.find((y) => y.id === id); if (!x) return;
    if (!window.confirm(`「${x.name}」を消します。${x.voucherId ? "記帳した仕訳も取り消します（記帳画面のごみ箱に入ります）。" : ""}よろしいですか？`)) return;
    try {
      if (x.voucherId) { await updateDoc(doc(col("vouchers"), x.voucherId), { deleted: true, deletedAt: Date.now(), updatedAt: serverTimestamp() }); state.allVouchers = null; await loadVouchers(); }
      W.irr = W.irr.filter((y) => y.id !== id); sim.months[YM] = snap(); await saveSim(); renderSalarySim(host);
    } catch (err) { showError("消せませんでした：" + (err.code || err.message)); }
  };
  // 生活費支給の記帳（76 家計費 ／ 預金）。保存の前にプレビューを見せる
  const lifeForm = (amount0) => {
    const bankOpts = state.accounts.filter((a) => isCash(a) && !a.hidden).map((a) => `<option value="${a.id}"${a.no === 12 ? " selected" : ""}>${esc(a.no + " " + a.name)}</option>`).join("");
    openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>生活費支給を記帳</h2>
      <div style="display:grid;grid-template-columns:110px 1fr;gap:8px 10px;align-items:center">
        <span>日付</span><input type="date" id="lf-date" value="${esc(ymd(new Date()).slice(0, 7) === YM ? ymd(new Date()) : payDate)}">
        <span>金額</span><input type="text" inputmode="numeric" id="lf-amt" value="${amount0 > 0 ? amount0 : ""}">
        <span>払った口座</span><select id="lf-bk">${bankOpts}</select></div>
      <table class="tbl" style="min-width:0;margin-top:8px"><thead><tr><th>借方</th><th class="amt">金額</th><th>貸方</th><th class="amt">金額</th></tr></thead><tbody><tr><td>76 家計費（生活費支給）</td><td class="amt" id="lf-a1"></td><td id="lf-b"></td><td class="amt" id="lf-a2"></td></tr></tbody></table>
      <p id="lf-msg" class="note"></p>
      <div class="actions"><button type="button" class="sub" id="lf-x">閉じる</button><button type="button" class="primary" id="lf-ok">プレビュー</button></div></div>`);
    const refresh = () => { const a = N($("lf-amt").value); $("lf-a1").textContent = yen(a); $("lf-a2").textContent = yen(a); const b = state.accountsById[$("lf-bk").value]; $("lf-b").textContent = b ? b.no + " " + b.name : ""; };
    $("lf-amt").addEventListener("input", refresh); $("lf-bk").addEventListener("change", refresh); refresh();
    $("lf-x").addEventListener("click", closeModal);
    $("lf-ok").addEventListener("click", async () => {
      const date = $("lf-date").value, amount = N($("lf-amt").value), bk = $("lf-bk").value, msg = $("lf-msg"), a76 = accByNo(76);
      if (!date) { msg.textContent = "日付を入れてください。"; return; }
      if (!(amount > 0)) { msg.textContent = "金額を入れてください。"; return; }
      if (!a76) { msg.textContent = "76 家計費（生活費支給）の科目が見つかりません。"; return; }
      if (isClosed(monthOf(date))) { msg.textContent = `${monthOf(date)}は締めてあります。月末の画面で締めを外してから記帳してください。`; return; }
      try {
        const month = monthOf(date), lst = await fetchMonthVouchers(month), today = ymd(new Date());
        const id = `lifesup_${date}_${Date.now().toString(36)}`;
        const data = { month, date, seq: Math.max(lst.maxSeqAll || 0, ...lst.map((v) => v.seq || 0)) + 1, entryDate: today, late: today > date, fieldId: cfg.fieldId || "", partyId: "", mark: "", batchId: `lifesup-${YM}`,
          lines: [{ side: "debit", accId: a76.id, amount, tax: 0, memo: `生活費支給（${pm}月分）`, tags: [], biz: "life" }, { side: "credit", accId: bk, amount, tax: 0, memo: `生活費支給（${pm}月分）`, tags: [], biz: "life" }], createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
        if (!(await askPost([data]))) return;
        await setDoc(doc(col("vouchers"), id), data);
        state.allVouchers = null; await loadVouchers();
        closeModal(); renderSalarySim(host);
      } catch (err) { console.error(err); msg.textContent = "記帳できませんでした：" + (err.code || err.message); }
    });
  };
  host.querySelectorAll("input[data-k]").forEach((i) => i.addEventListener("input", () => { W.vals[i.dataset.k] = i.value; upd(); auto(); }));
  $("sm-rec").addEventListener("input", (e) => { W.recover = e.target.value; upd(); auto(); });
  upd();
  $("sm-ym").addEventListener("change", (e) => { if (e.target.value) { YM = e.target.value; renderSalarySim(host); } });
  if ($("sm-copy")) $("sm-copy").addEventListener("click", () => {
    const p = lastSaved(sim.months, YM);
    if (!p) { $("sm-msg").textContent = "保存した前月以前の数字がありません。"; return; }
    sim.months[YM] = { vals: p.vals, exVals: p.exVals, recover: W.recover, irr: W.irr }; renderSalarySim(host);
  });
  // 印刷（控え）：表の中身を、そのまま印刷用の紙に写す（ボタンや入力欄は外す）
  const simSheet = () => {
    const rows = [...$("sm-flowb").querySelectorAll("tr")].map((tr) => {
      const clean = (td) => { const c = td.cloneNode(true); c.querySelectorAll("button").forEach((b) => b.remove()); c.querySelectorAll("input").forEach((i) => i.replaceWith(document.createTextNode(i.value))); return c; };
      const tds = [...tr.children]; if (!tds.length) return null;
      if (tds.length === 1) { const c = clean(tds[0]); return c.textContent.trim() ? { cls: "grp", a: c.innerHTML } : null; }
      const [a, b, c, d] = tds.map(clean);
      return { cls: tr.classList.contains("sub") ? "sub" : "", a: a.innerHTML, b: esc(b.textContent.trim()), c: esc(c.textContent.trim()), d: esc(d.textContent.trim()) };
    }).filter(Boolean);
    return simSheetHtml({ title: `給与シミュレーション　${pm}月${cfg.payDay}日支給（${wm}月分）`, left: act ? `${act.date} に記帳済み（給与は確定）` : "予定の数字（給与は未記帳）", rows,
      note: "「予定」は入力欄と設定から、「実際」は記帳した仕訳から自動で出ます。手取りから通勤手当（仮払の回収＋雑収入）の全体を除いた額が、家族に渡す元の額です。「渡す元の残り」がゼロになれば正解です。" });
  };
  const salarySheetOfAct = () => {
    const v = act.v, nmA = (l) => { const a = state.accountsById[l.accId]; return `${a ? a.no + " " + a.name : "？"}${l.memo ? `（${l.memo}）` : ""}`; };
    const num = (it) => Math.round(Number(W.vals[it.key]) || 0);
    const pay = items.filter((i) => i.group === "pay").map((i) => [i.label, num(i)]); pay.push(["仮払交通費を回収", N(W.recover)]);
    const ded = items.filter((i) => i.group === "ded").map((i) => [i.label, num(i)]);
    const payTot = items.filter((i) => i.group === "pay").reduce((x, i) => x + num(i), 0), dedTot = items.filter((i) => i.group === "ded").reduce((x, i) => x + num(i), 0);
    const bankL = (v.lines || []).filter((l) => l.side === "debit" && state.accountsById[l.accId] && isCash(state.accountsById[l.accId]));
    const ds = (v.lines || []).filter((l) => l.side === "debit"), cs = (v.lines || []).filter((l) => l.side === "credit");
    const dT = ds.reduce((x, l) => x + l.amount, 0), cT = cs.reduce((x, l) => x + l.amount, 0);
    return salarySheetHtml({ title: `${py}年${pm}月 給与`, left: `支給日 ${act.date.replace(/-/g, "/")}`, pay, payTot, ded, dedTot,
      banks: bankL.map((l) => { const a = state.accountsById[l.accId]; return a.no + " " + a.name; }), net: bankL.reduce((x, l) => x + l.amount, 0),
      journal: { debit: ds.map((l) => ({ label: nmA(l), amount: l.amount })), credit: cs.map((l) => ({ label: nmA(l), amount: l.amount })) }, dTot: dT, cTot: cT, balanced: dT === cT && dT > 0 });
  };
  $("sm-print").addEventListener("click", () => printPages([simSheet()], "portrait"));
  $("sm-print2").addEventListener("click", () => {
    if (!act) { $("sm-msg").textContent = "この月の給与がまだ記帳されていません。給与を記帳してから、「給与といっしょに印刷」を押してください。"; return; }
    printPages([salarySheetOfAct(), simSheet()], "portrait");
  });
  $("sm-save").addEventListener("click", async () => {
    sim.months[YM] = snap();
    try { await saveSim(); $("sm-msg").textContent = "保存しました。"; } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); }
  });
  if ($("sm-apply")) $("sm-apply").addEventListener("click", () => {
    if (!window.confirm("この数字を、給与の入力欄に写します。入力済みの欄は上書きされます。よろしいですか？")) return;
    applySalarySim(YM, W.vals);
  });
  $("sm-cfg").addEventListener("click", () => cfgForm(host));
}

function cfgForm(host) {
  const sim = state.salarySim;
  const ex = sim.extras.map((e) => ({ ...e }));
  const draw = () => {
    openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>「給与から引く額」の設定</h2>
      <p class="note">家族に渡す前に、手取りから引く項目を決めます。借入の返済のほかに、先払いした税金など、自由に足せます。月ごとの額は、シミュレーションの画面で直せます（ここは毎月の初期値）。</p>
      <label><input type="checkbox" id="cf-loan"${sim.useLoans ? " checked" : ""}> 借入の返済を自動で入れる（支払い関係タブで「給与から引く」にチェックした借入）</label>
      <h3 style="font-size:14px;margin:12px 0 4px">そのほかの項目</h3>
      <table class="tbl" style="min-width:0"><tbody>${ex.map((e, i) => `<tr><td><input type="text" data-n="${i}" value="${esc(e.name)}" placeholder="名前（例：先払いした税金）" size="24"></td><td><input type="text" inputmode="numeric" data-a="${i}" value="${esc(e.amount)}" placeholder="初期値の額" size="12"></td><td><button type="button" class="sub" data-d="${i}">削除</button></td></tr>`).join("") || `<tr><td class="note">項目はありません。</td></tr>`}</tbody></table>
      <button type="button" class="sub" id="cf-add">項目を追加</button>
      <p id="cf-msg" class="note"></p>
      <div class="actions"><button type="button" class="sub" id="cf-x">閉じる</button><button type="button" class="primary" id="cf-ok">保存</button></div></div>`);
    const grab = () => { ex.forEach((e, i) => { const n = document.querySelector(`[data-n="${i}"]`), a = document.querySelector(`[data-a="${i}"]`); if (n) e.name = n.value; if (a) e.amount = a.value; }); };
    $("cf-x").addEventListener("click", closeModal);
    $("cf-add").addEventListener("click", () => { grab(); ex.push({ id: rid(), name: "", amount: "" }); draw(); });
    document.querySelectorAll("[data-d]").forEach((b) => b.addEventListener("click", () => { grab(); ex.splice(+b.dataset.d, 1); draw(); }));
    $("cf-ok").addEventListener("click", async () => {
      grab();
      if (ex.some((e) => !e.name.trim())) { $("cf-msg").textContent = "名前のない項目があります。"; return; }
      sim.extras = ex.map((e) => ({ id: e.id, name: e.name.trim(), amount: Number(String(e.amount).replace(/[^0-9-]/g, "")) || 0 }));
      sim.useLoans = $("cf-loan").checked;
      try { await saveSim(); closeModal(); renderSalarySim(host); } catch (err) { $("cf-msg").textContent = "保存できませんでした：" + (err.code || err.message); }
    });
  };
  draw();
}
