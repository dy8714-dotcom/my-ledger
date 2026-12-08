// 予算タブ：月ごとの状況／予算の設定（meta/budget）
import { state, col, fetchMonthVouchers, loadAllVouchers } from "./state.js?v=0.2I33";
import { $, esc, yen, hk, ymd, parseAmount, shiftMonth, showError } from "./util.js?v=0.2I33";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { buildBudget, pastUsage, normCfg, budgetOf, totalBudget, MODES, daysIn, expenseVouchers } from "./budgetcore.js?v=0.2I33";

export async function loadBudget() {
  if (state.budget) return state.budget;
  try { const sn = await getDoc(doc(col("meta"), "budget")); state.budget = normCfg(sn.exists() ? sn.data() : null); } catch (e) { console.error("[予算の読み込み]", e); state.budget = normCfg(null); }
  return state.budget;
}
let saveT = null;
export function saveBudget() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    const c = state.budget;
    setDoc(doc(col("meta"), "budget"), { items: c.items, total: c.total, excluded: c.excluded, topN: c.topN, updatedAt: serverTimestamp() })
      .then(() => { const n = $("bd-saved"); if (n) n.textContent = "保存しました"; })
      .catch((e) => showError("予算を保存できませんでした：" + (e.code || e.message)));
  }, 250);
  document.dispatchEvent(new Event("ledger-budget")); // 記帳画面のミニ表示を更新
}
export const flushBudgetSave = () => saveT; // テスト用

const curMonth = () => { const d = new Date(); return String(d.getFullYear()).slice(2) + "." + (d.getMonth() + 1); };
const monLab = (m) => { const [y, mm] = m.split(".").map((x) => parseInt(x, 10)); return `20${y}年${mm}月`; };
const accLab = (a) => `${a.no} ${hk(a.name)}`;
const bd = () => (state.bd = state.bd || { view: "status", month: curMonth(), open: {} });

export function barHtml(r) {
  const w = Math.max(0, Math.min(100, r.pct === null ? 0 : r.pct));
  const col = r.st === "ng" ? "#c0262d" : r.st === "wn" ? "#d09a1f" : "#2f9461";
  return `<div class="bdtr"><div class="bdfl" style="width:${w}%;background:${col}"></div>${r.el > 0 && !r.past ? `<div class="bdmk" style="left:${Math.round(r.paceAt * 1000) / 10}%"></div>` : ""}</div>`;
}
const badge = (r) => (r.label ? `<span class="bdbg ${r.st}">${esc(r.label)}</span>` : "");
const sgn = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + yen(Math.abs(n));

const mn = (m) => parseInt(m.split(".")[1], 10) + "月";
const rng = (m) => { const [y, mm] = m.split("."); return `${y}.${mm}`; };
function pastHtml(pu, p) {
  const lab = ["先月", "先々月", "先々々月"];
  return `<div class="bdpast">${p.m.map((v, i) => `<div>${lab[i]}（${mn(pu.keys[i])}）<b>${yen(v)}</b></div>`).join("")}<div>1年平均（${rng(pu.range[0])}〜${rng(pu.range[1])}）<b>${yen(p.avg)}</b></div></div>`;
}
function rowCard(name, r, pastBlock = "") {
  const f = (l, v, cls = "") => `<div>${l}<b class="${cls}">${v}</b></div>`;
  return `<div class="bdcard"><div class="bdh"><span class="n">${esc(name)}</span>${badge(r)}</div>${barHtml(r)}
    <div class="bdmt">${f("予算", yen(r.budget))}${f(`使った額（${r.pct}%）`, yen(r.spent))}${f(r.past ? "残り" : "今日までの目安", r.past ? sgn(r.rest) : yen(r.target))}${r.past ? f("最終", r.rest < 0 ? "超過" : "予算内", r.rest < 0 ? "ng" : "") : f("月末の予測", r.proj === null ? "—" : `${yen(r.proj)}（${sgn(r.proj - r.budget)}）`, r.st === "ng" ? "ng" : "")}</div>
    ${r.past ? "" : `<div class="bdsub">残り ${yen(r.rest)}${r.perDayLeft !== null ? ` ・ 1日あたり ${yen(r.perDayLeft)}` : ""}${r.avg !== null ? ` ・ ここまでの1日平均 ${yen(r.avg)}` : ""}</div>`}${pastBlock}</div>`;
}

async function drawStatus(vs) {
  const b = bd(), cfg = state.budget, today = ymd(new Date());
  const res = buildBudget(cfg, vs, state.accountsById, b.month, today);
  let all = [];
  try { all = await loadAllVouchers(); } catch (e) { console.error("[過去の使用額]", e); }
  const pu = pastUsage(cfg, all, state.accountsById, b.month, shiftMonth);
  const t = res.total;
  const cards = t.hasBudget
    ? `<div class="bdsum">${[["生活費全体の予算", yen(t.budget), ""], ["ここまでに使った額", yen(t.spent), ""], [t.past ? "残り" : "今日までの目安", t.past ? sgn(t.rest) : yen(t.target), ""], [t.past ? "結果" : "月末の予測", t.past ? (t.rest < 0 ? "超過" : "予算内") : t.proj === null ? "—" : yen(t.proj), t.st === "ng" ? "ng" : ""]].map(([l, v, c]) => `<div><span>${l}</span><b class="${c}">${v}</b></div>`).join("")}</div>${t.past ? "" : `<p class="bdsub" style="margin:-4px 0 12px">全体の残り ${yen(t.rest)}${t.perDayLeft !== null ? ` ・ 1日あたり ${yen(t.perDayLeft)}` : ""}${t.avg !== null ? ` ・ ここまでの1日平均 ${yen(t.avg)}` : ""}</p>`}${`<div class="bdcard" style="margin-top:-2px"><div class="bdh"><span class="n">生活費全体の過去</span></div>${pastHtml(pu, pu.total)}</div>`}`
    : `<p class="note">「予算の設定」で、生活費全体の予算を入れると、ここに合計が出ます。使った額は ${yen(t.spent)} 円です。</p>`;
  const exList = expenseVouchers(vs, state.accountsById, cfg).slice(0, 40);
  const nEx = Object.keys(cfg.excluded).filter((id) => vs.some((v) => v.id === id)).length;
  const vlab = (v) => { const p = state.partiesById[v.partyId]; const m = (v.lines.find((l) => l.memo) || {}).memo || ""; return esc(hk([p ? p.name : "", m].filter(Boolean).join(" "))) || "（メモなし）"; };
  $("bd-body").innerHTML = `${cards}
    ${res.items.length ? res.items.map((r) => rowCard(accLab(r.acc), r, pastHtml(pu, pu.of(r.acc.id)))).join("") : `<p class="note">予算を決めた科目はまだありません。「予算の設定」で科目を追加してください。</p>`}
    <section class="panel"><h3 class="bdh3">使った額の多い科目（上位${cfg.topN}）<span class="note">　予算を決めていない科目の、${esc(MODES.find((m) => m[0] === (cfg.total.mode || "life"))[1])}の分です</span></h3>
      <table class="tbl bdtop"><tbody>${res.top.map((x) => `<tr><td>${esc(accLab(x.acc))}</td><td class="amt">${yen(x.spent)}</td></tr>`).join("") || `<tr><td class="empty">この月はまだありません。</td></tr>`}</tbody></table></section>
    <details class="panel bdex"${nEx ? " open" : ""}><summary>臨時の支出を予算から除く（${nEx}件を除外中）</summary>
      <p class="note">自転車の修理代のように、いつもの生活費と違う支出は、チェックを入れると予算の計算（全体・科目とも）から外れます。記帳そのものは変わりません。</p>
      <table class="tbl bdtop"><tbody>${exList.map(({ v, amt, excluded }) => `<tr><td><input type="checkbox" data-ex="${esc(v.id)}"${excluded ? " checked" : ""} aria-label="予算から除く"></td><td>${esc(v.date.slice(5).replace("-", "/").replace(/\/0/, "/"))}</td><td>${vlab(v)}</td><td class="amt">${yen(amt)}</td></tr>`).join("") || `<tr><td class="empty">対象の記帳がありません。</td></tr>`}</tbody></table></details>
    <p class="note">黒い線は「今日までの目安」（予算 × 経過日数 ÷ ${daysIn(b.month)}日）です。月末の予測は「使った額 ÷ 経過日数 × ${daysIn(b.month)}日」で、月の前半は大きく振れるので、ペースを確かめる参考として見てください。</p>`;
}

function ovHtml(key, ovs, month) {
  const ks = Object.keys(ovs).sort((a, c) => (a < c ? -1 : 1));
  const opts = Array.from({ length: 14 }, (_, i) => shiftMonth(curMonth(), i - 1));
  return `<div class="bdov">${ks.map((k) => `<span class="bdovi">${esc(monLab(k))} <input class="am" data-ov="${esc(key)}" data-m="${esc(k)}" value="${yen(ovs[k])}" inputmode="numeric"> <button type="button" class="sub" data-ovdel="${esc(key)}" data-m="${esc(k)}" aria-label="削除">×</button></span>`).join("") || `<span class="note">月ごとの変更はありません。</span>`}
    <span class="bdovadd"><select data-ovm="${esc(key)}">${opts.map((m) => `<option value="${m}"${m === month ? " selected" : ""}>${esc(monLab(m))}</option>`).join("")}</select> <input class="am" data-ovv="${esc(key)}" placeholder="金額" inputmode="numeric"> <button type="button" class="sub" data-ovadd="${esc(key)}">この月だけ変更</button></span></div>`;
}
const modeSeg = (key, mode) => `<span class="seg bdseg">${MODES.map(([k, n]) => `<button type="button" data-mode="${esc(key)}" data-v="${k}" class="${mode === k ? "on" : ""}">${n}</button>`).join("")}</span>`;

function drawSettings() {
  const b = bd(), cfg = state.budget, used = new Set(cfg.items.map((x) => x.accId));
  const free = state.accounts.filter((a) => a.kind === "expense" && !used.has(a.id) && !a.hidden).sort((x, y) => x.no - y.no);
  const rows = cfg.items.map((it, i) => {
    const a = state.accountsById[it.accId], key = String(i), nOv = Object.keys(it.overrides).length;
    return `<tr><td>${a ? esc(accLab(a)) : "（科目が見つかりません）"}</td>
      <td class="r">${it.perDay ? `<span class="note">1日</span> <input class="am" data-f="daily" data-i="${i}" value="${yen(it.daily)}" inputmode="numeric"><div class="note">月 ${yen(budgetOf({ ...it, overrides: {} }, b.month))} 円（${daysIn(b.month)}日の月）</div>` : `<input class="am" data-f="amount" data-i="${i}" value="${yen(it.amount)}" inputmode="numeric">`}</td>
      <td><label class="note"><input type="checkbox" data-f="perDay" data-i="${i}"${it.perDay ? " checked" : ""}> 1日あたりで決める</label></td>
      <td>${modeSeg(key, it.mode)}</td>
      <td><label class="note"><input type="checkbox" data-f="inTotal" data-i="${i}"${it.inTotal !== false ? " checked" : ""}> 全体に含める</label></td>
      <td><button type="button" class="sub" data-opn="${i}">月ごとの変更${nOv ? `（${nOv}）` : ""}</button> <button type="button" class="sub" data-del="${i}" aria-label="この科目を外す">外す</button></td></tr>
      ${b.open[key] ? `<tr><td colspan="6">${ovHtml(key, it.overrides, b.month)}</td></tr>` : ""}`;
  }).join("");
  const tn = Object.keys(cfg.total.overrides).length;
  $("bd-body").innerHTML = `<section class="panel"><h3 class="bdh3">生活費全体の予算</h3>
    <table class="tbl bdset"><tbody><tr><td>生活費全体</td><td class="r"><input class="am" data-f="tamount" value="${yen(cfg.total.amount)}" inputmode="numeric"></td><td>${modeSeg("t", cfg.total.mode)}</td><td><button type="button" class="sub" data-opn="t">月ごとの変更${tn ? `（${tn}）` : ""}</button></td></tr>
    ${b.open.t ? `<tr><td colspan="4">${ovHtml("t", cfg.total.overrides, b.month)}</td></tr>` : ""}</tbody></table>
    <p class="note">費用の科目すべてが対象です。含めたくない科目は、下の表で「全体に含める」を外してください。臨時の支出は、「月ごとの状況」で個別に外せます。</p></section>
    <section class="panel"><h3 class="bdh3">科目ごとの予算</h3>
    <div class="tablewrap"><table class="tbl bdset" style="min-width:860px"><thead><tr><th>科目</th><th class="r">毎月の予算</th><th></th><th>数える範囲</th><th></th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="6" class="empty">まだありません。下から科目を追加してください。</td></tr>`}</tbody></table></div>
    <div class="bdadd"><select id="bd-add">${free.map((a) => `<option value="${esc(a.id)}">${esc(accLab(a))}</option>`).join("")}</select> <button type="button" class="primary" id="bd-addbtn">科目を追加</button> <span id="bd-saved" class="note"></span></div>
    <p class="note">「数える範囲」は、事業と生活に分けた記帳のうち、どちらを予算に数えるかです。標準は生活の分だけです。変更はすぐ保存されます。</p></section>`;
}

export async function renderBudget() {
  const b = bd();
  const view = $("view");
  view.innerHTML = `<div class="toolbar"><button type="button" class="navbtn" id="bd-prev" aria-label="前の月">◀</button><strong class="bdmon">${esc(monLab(b.month))}の予算</strong><button type="button" class="navbtn" id="bd-next" aria-label="次の月">▶</button><button type="button" class="sub" id="bd-now">今月</button><span class="spacer"></span>
    <div class="seg" id="bd-view">${[["status", "月ごとの状況"], ["set", "予算の設定"]].map(([k, n]) => `<button type="button" data-v="${k}" class="${b.view === k ? "on" : ""}">${n}</button>`).join("")}</div></div><div id="bd-body"></div>`;
  try { await loadBudget(); } catch (e) { /* 空の設定で続ける */ }
  const go = () => renderBudget();
  $("bd-prev").onclick = () => { b.month = shiftMonth(b.month, -1); go(); };
  $("bd-next").onclick = () => { b.month = shiftMonth(b.month, 1); go(); };
  $("bd-now").onclick = () => { b.month = curMonth(); go(); };
  $("bd-view").onclick = (e) => { const x = e.target.closest("button[data-v]"); if (x) { b.view = x.dataset.v; go(); } };
  const body = $("bd-body"), cfg = state.budget;
  if (b.view === "set") {
    drawSettings();
    const redraw = () => drawSettings();
    const num = (s) => { const n = parseAmount(String(s).trim() === "" ? "0" : s); return Number.isNaN(n) ? null : n; };
    body.onchange = (e) => {
      const t = e.target, i = t.dataset.i !== undefined ? +t.dataset.i : null, f = t.dataset.f;
      if (f === "tamount") { const n = num(t.value); if (n === null) return redraw(); cfg.total.amount = n; saveBudget(); return redraw(); }
      if (f === "perDay") { cfg.items[i].perDay = t.checked; if (t.checked && !cfg.items[i].daily) cfg.items[i].daily = Math.round(cfg.items[i].amount / 30); saveBudget(); return redraw(); }
      if (f === "inTotal") { cfg.items[i].inTotal = t.checked; saveBudget(); return; }
      if (f === "amount" || f === "daily") { const n = num(t.value); if (n === null) return redraw(); cfg.items[i][f] = n; saveBudget(); return redraw(); }
      if (t.dataset.ov !== undefined) { const n = num(t.value); const ovs = t.dataset.ov === "t" ? cfg.total.overrides : cfg.items[+t.dataset.ov].overrides; if (n === null) return redraw(); ovs[t.dataset.m] = n; saveBudget(); return redraw(); }
    };
    body.onclick = (e) => {
      const t = e.target.closest("button, input"); if (!t) return;
      const d = t.dataset;
      if (d.mode !== undefined) { if (d.mode === "t") cfg.total.mode = d.v; else cfg.items[+d.mode].mode = d.v; saveBudget(); return redraw(); }
      if (d.opn !== undefined) { b.open[d.opn] = !b.open[d.opn]; return redraw(); }
      if (d.del !== undefined) { cfg.items.splice(+d.del, 1); b.open = {}; saveBudget(); return redraw(); }
      if (d.ovdel !== undefined) { const ovs = d.ovdel === "t" ? cfg.total.overrides : cfg.items[+d.ovdel].overrides; delete ovs[d.m]; saveBudget(); return redraw(); }
      if (d.ovadd !== undefined) {
        const key = d.ovadd, m = body.querySelector(`select[data-ovm="${key}"]`).value, n = num(body.querySelector(`input[data-ovv="${key}"]`).value);
        if (n === null || n === 0) { showError("変更する月の金額を入れてください。"); return; }
        showError(""); (key === "t" ? cfg.total.overrides : cfg.items[+key].overrides)[m] = n; saveBudget(); return redraw();
      }
      if (t.id === "bd-addbtn") {
        const id = $("bd-add").value; if (!id) return;
        cfg.items.push({ accId: id, amount: 0, mode: "life", perDay: false, daily: 0, overrides: {}, inTotal: true }); saveBudget(); return redraw();
      }
    };
  } else {
    let vs = [];
    try { vs = await fetchMonthVouchers(b.month); } catch (e) { showError("記帳を読み込めませんでした：" + (e.code || e.message)); }
    await drawStatus(vs);
    body.onchange = (e) => {
      const id = e.target.dataset.ex; if (!id) return;
      if (e.target.checked) cfg.excluded[id] = true; else delete cfg.excluded[id];
      saveBudget(); drawStatus(vs);
    };
    body.onclick = null;
  }
}
