// 給与シミュレーション（給与タブの中）：手取り → 給与から引く額 → 家族に渡す額。仕訳は作らず、画面に数字を出すだけ
// 保存先 meta/salarySim = { months:{ "2026-12":{vals,recover,exVals} }, extras:[{id,name,amount}], useLoans }
import { state, col, loadAllVouchers } from "./state.js?v=0.2I35";
import { $, esc, yen, ymd, openModal, closeModal, showError } from "./util.js?v=0.2I35";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { loadCfg, balance25, lastDayOfPrevMonth, defaultPayDate, applySalarySim } from "./salary.js?v=0.2I35";
import { loadLoans } from "./payments.js?v=0.2I35";
import { deductForMonth } from "./loancore.js?v=0.2I35";
import { simulateSalary, lastSaved } from "./salarysimcore.js?v=0.2I35";

let YM = "";
const rid = () => "ex_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
const keyOfYm = (ym) => `${ym.slice(2, 4)}.${parseInt(ym.slice(5, 7), 10)}`;

export async function loadSim() {
  const s = await getDoc(doc(col("meta"), "salarySim"));
  state.salarySim = s.exists() ? s.data() : {};
  state.salarySim.months = state.salarySim.months || {};
  state.salarySim.extras = state.salarySim.extras || [];
  if (state.salarySim.useLoans === undefined) state.salarySim.useLoans = true;
  return state.salarySim;
}
const saveSim = () => setDoc(doc(col("meta"), "salarySim"), { ...state.salarySim, updatedAt: serverTimestamp() });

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
  const W = { vals: { ...(base.vals || {}) }, recover: saved && saved.recover !== undefined ? saved.recover : rec0, exVals: { ...(base.exVals || {}) } };
  const items = cfg.items;
  const compute = () => simulateSalary({ items, vals: W.vals, recover: W.recover, extras: sim.extras, exVals: W.exVals, loanDeduct: sim.useLoans ? deductForMonth(loans, keyOfYm(YM)) : 0 });
  const row = (it) => `<div class="simrow"><span>${esc(it.label)}</span><input type="text" inputmode="numeric" data-k="${esc(it.key)}" value="${esc(W.vals[it.key] ?? "")}" placeholder="0"></div>`;
  const loanRows = sim.useLoans ? loans.filter((l) => l.deduct).map((l) => ({ name: l.name, amount: deductForMonth([l], keyOfYm(YM)) })).filter((x) => x.amount) : [];
  host.innerHTML = `<section class="panel">
    <div class="actions" style="justify-content:flex-start;flex-wrap:wrap;align-items:center">
      <h3 style="margin:0"><span class="bar"></span>${pm}月${cfg.payDay}日支給（${wm}月分）</h3>
      <input type="month" id="sm-ym" value="${esc(YM)}">
      <button type="button" class="sub" id="sm-copy">前月の数字を写す</button>
      <button type="button" class="sub" id="sm-cfg">「給与から引く額」の設定</button></div>
    ${saved && saved.actual ? `<p class="ok">✓ ${esc(saved.date || "")}に記帳した、実際の給与の数字です（この画面で直すと「シミュレーション」の数字になります）</p>` : saved ? "" : lastSaved(sim.months, YM) ? `<p class="note">前に保存した月の数字を、初期値として出しています。直すと自動で保存されます。</p>` : ""}
    <div class="gcards">
      <div class="gcard"><h4>支給</h4>${items.filter((i) => i.group === "pay").map(row).join("")}
        <div class="simrow"><span>仮払交通費の回収（先月末の残高）</span><input type="text" inputmode="numeric" id="sm-rec" value="${esc(W.recover)}"></div>
        <div class="simtot"><span>支給額計</span><strong id="sm-pay"></strong></div></div>
      <div class="gcard"><h4>控除</h4>${items.filter((i) => i.group === "ded").map(row).join("")}
        <div class="simtot"><span>控除額計</span><strong id="sm-ded"></strong></div></div>
      <div class="gcard"><h4>給与から引く額</h4>
        ${loanRows.map((l) => `<div class="simrow"><span>${esc(l.name)}（借入の返済）</span><strong>${yen(l.amount)}</strong></div>`).join("")}
        ${sim.extras.map((e) => `<div class="simrow"><span>${esc(e.name)}</span><input type="text" inputmode="numeric" data-x="${esc(e.id)}" value="${esc(W.exVals[e.id] ?? e.amount)}"></div>`).join("")}
        ${!loanRows.length && !sim.extras.length ? `<p class="note">引く項目がありません。上の「設定」から追加できます。</p>` : ""}
        <div class="simtot"><span>引く額の計</span><strong id="sm-dd"></strong></div></div></div>
    <div class="gcards">
      <div class="gcard"><span class="note">手取り（振込額）</span><strong id="sm-net" style="font-size:22px"></strong></div>
      <div class="gcard"><span class="note">給与から引く額</span><strong id="sm-dd2" style="font-size:22px"></strong></div>
      <div class="gcard" style="background:#e8f0fe"><span class="note">家族に渡す額（生活費）</span><strong id="sm-fam" style="font-size:22px"></strong></div></div>
    <p class="note">手取りから「給与から引く額」を引いた残りを、全額家族に渡す前提です。画面に数字を出すだけで、仕訳は作りません。借入の返済は、支払い関係タブで「給与から引く」にチェックした借入の${pm}月分が自動で入ります。</p>
    <p id="sm-msg" class="note"></p>
    <div class="actions" style="justify-content:flex-start"><button type="button" class="primary" id="sm-save">この月の数字を保存</button><button type="button" class="sub" id="sm-apply">給与の入力欄に写す</button></div></section>`;
  let tmr = null;
  const auto = () => {
    clearTimeout(tmr);
    tmr = setTimeout(async () => {
      sim.months[YM] = { vals: W.vals, recover: W.recover, exVals: W.exVals };
      try { await saveSim(); const m = $("sm-msg"); if (m) m.textContent = "自動で保存しました。"; } catch (err) { console.error(err); }
    }, 800);
  };
  const upd = () => {
    const r = compute();
    $("sm-pay").textContent = yen(r.pay) + "円"; $("sm-ded").textContent = yen(r.ded) + "円";
    $("sm-dd").textContent = yen(r.deduct) + "円"; $("sm-dd2").textContent = "−" + yen(r.deduct) + "円";
    $("sm-net").textContent = yen(r.net) + "円"; $("sm-fam").textContent = yen(r.family) + "円";
  };
  host.querySelectorAll("input[data-k]").forEach((i) => i.addEventListener("input", () => { W.vals[i.dataset.k] = i.value; upd(); auto(); }));
  host.querySelectorAll("input[data-x]").forEach((i) => i.addEventListener("input", () => { W.exVals[i.dataset.x] = i.value; upd(); auto(); }));
  $("sm-rec").addEventListener("input", (e) => { W.recover = e.target.value; upd(); auto(); });
  upd();
  $("sm-ym").addEventListener("change", (e) => { if (e.target.value) { YM = e.target.value; renderSalarySim(host); } });
  $("sm-copy").addEventListener("click", () => {
    const p = lastSaved(sim.months, YM);
    if (!p) { $("sm-msg").textContent = "保存した前月以前の数字がありません。"; return; }
    sim.months[YM] = { ...p, recover: W.recover }; renderSalarySim(host);
  });
  $("sm-save").addEventListener("click", async () => {
    sim.months[YM] = { vals: W.vals, recover: W.recover, exVals: W.exVals };
    try { await saveSim(); $("sm-msg").textContent = "保存しました。"; } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); }
  });
  $("sm-apply").addEventListener("click", () => {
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
