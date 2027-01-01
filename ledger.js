// 元帳・検索（条件で絞り込み、科目を1つ選ぶと残高を積み上げて表示）
import { subName } from "./subcore.js?v=0.2I72";
import { kindOf, KINDS, kindChip } from "./kinds.js?v=0.2I72";
import { state, col, loadAllVouchers } from "./state.js?v=0.2I72";
import { $, esc, norm, hk, yen, parseAmount, WD, accChip, showError } from "./util.js?v=0.2I72";
import { createCombo } from "./combo.js?v=0.2I72";
import { openEdit } from "./entry.js?v=0.2I72";
import { openBulkEdit } from "./bulkedit.js?v=0.2I72";
import { doc, getDoc, setDoc } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const isBlank = (a) => a.name.startsWith("（") || a.name === "ー";
const idxOf = (m) => { const [y, mm] = m.split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
const keyOf = (idx) => String(Math.floor(idx / 12)).padStart(2, "0") + "." + ((idx % 12) + 1);
const ymToKey = (v) => keyOf((parseInt(v.slice(0, 4), 10) - 2000) * 12 + parseInt(v.slice(5, 7), 10) - 1);
const keyToYm = (k) => { const i = idxOf(k); return `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`; };
const todayKey = () => { const d = new Date(); return String(d.getFullYear()).slice(2) + "." + (d.getMonth() + 1); };
const isBS = (a) => a && (a.kind === "asset" || a.kind === "liability" || a.kind === "equity");
const MARKS = [["☆", "☆"], ["★", "★"], ["◇", "◇"], ["◆", "◆"], ["late", "後日記帳"], ["multi", "複合仕訳"]];

export const defaultCond = () => ({
  accounts: [], side: "both", period: "month", fromM: todayKey(), toM: todayKey(), dateFrom: "", dateTo: "",
  min: "", max: "", fields: [], parties: [], memo: "", biz: [], tax: [], marks: [], kinds: []
});

// ---------- 絞り込みの計算（画面なしで試験できるように分けてある） ----------
function rangeOf(c) {
  if (c.period === "all") return { lo: -Infinity, hi: Infinity, dFrom: "", dTo: "" };
  if (c.period === "year") { const t = idxOf(todayKey()); const s = t - (t % 12); return { lo: s, hi: s + 11, dFrom: "", dTo: "" }; }
  if (c.period === "custom") {
    if (c.dateFrom || c.dateTo) return { lo: -Infinity, hi: Infinity, dFrom: c.dateFrom, dTo: c.dateTo };
    const a = idxOf(c.fromM), b = idxOf(c.toM);
    return { lo: Math.min(a, b), hi: Math.max(a, b), dFrom: "", dTo: "" };
  }
  const t = idxOf(todayKey()) - (c.period === "last" ? 1 : 0);
  return { lo: t, hi: t, dFrom: "", dTo: "" };
}

const byTime = (x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : idxOf(x.month) - idxOf(y.month) || x.seq - y.seq);
const isMulti = (v) => !(v.lines.filter((l) => l.side === "debit").length === 1 && v.lines.filter((l) => l.side === "credit").length === 1);

export function runSearch(all, c, accountsById) {
  const r = rangeOf(c);
  const inPeriod = (v) => {
    if (r.dFrom || r.dTo) return (!r.dFrom || v.date >= r.dFrom) && (!r.dTo || v.date <= r.dTo);
    const i = idxOf(v.month);
    return i >= r.lo && i <= r.hi;
  };
  const memoQ = norm(c.memo || "").trim();
  const min = parseAmount(c.min), max = parseAmount(c.max);
  const amountOk = (n) => (!(min > 0) || n >= min) && (!(max > 0) || n <= max);
  const voucherOk = (v) => {
    if (c.fields.length && !c.fields.includes(v.fieldId)) return false;
    if (c.parties.length && !c.parties.includes(v.partyId)) return false;
    if (memoQ && !norm(v.lines.map((l) => l.memo || "").join(" ")).includes(memoQ)) return false;
    if (c.biz.length && !v.lines.some((l) => c.biz.includes(l.biz))) return false;
    if (c.tax.length && !v.lines.some((l) => c.tax.includes(String(l.tax || 0)))) return false;
    if ((c.kinds || []).length && !c.kinds.includes(kindOf(v))) return false;
    if (c.marks.length) {
      const hit = c.marks.some((m) => (m === "late" ? v.late : m === "multi" ? isMulti(v) : v.mark === m));
      if (!hit) return false;
    }
    return true;
  };
  const sorted = [...all].sort(byTime);
  const vs = sorted.filter((v) => inPeriod(v) && voucherOk(v));
  const accSet = new Set(c.accounts);
  let rows, opening = null;
  if (accSet.size) {
    rows = [];
    vs.forEach((v) => v.lines.forEach((l, i) => {
      if (!accSet.has(l.accId)) return;
      if (c.side === "debit" && l.side !== "debit") return;
      if (c.side === "credit" && l.side !== "credit") return;
      if (!amountOk(l.amount)) return;
      rows.push({ v, l, i });
    }));
    if (accSet.size === 1) {
      // 残高の積み上げ：貸借の科目は期間より前から、損益の科目は期間の初めから
      const accId = c.accounts[0], a = accountsById[accId];
      const sign = a && a.side === "credit" ? -1 : 1;
      let bal = 0;
      const balAt = new Map();
      let started = false;
      sorted.forEach((v) => {
        const inP = inPeriod(v);
        if (!inP && !isBS(a)) return;
        if (!inP && r.dFrom === "" && idxOf(v.month) > r.hi) return;
        if (r.dTo && v.date > r.dTo) return;
        if (inP && !started) { started = true; opening = bal; }
        v.lines.forEach((l, i) => {
          if (l.accId !== accId) return;
          bal += (l.side === "debit" ? l.amount : -l.amount) * sign;
          balAt.set(v.id + ":" + i, bal);
        });
      });
      if (opening === null) opening = bal;
      rows.forEach((x) => { x.bal = balAt.get(x.v.id + ":" + x.i); });
    }
  } else {
    rows = vs.map((v) => ({ v, total: v.lines.filter((l) => l.side === "debit").reduce((s, l) => s + l.amount, 0) }))
      .filter((x) => amountOk(x.total));
  }
  return { rows, opening, ledgerMode: accSet.size > 0, single: accSet.size === 1 };
}

// ---------- 小計：月別・取引先別・科目別・分野別・科目×取引先（全体・事業・生活） ----------
// 金額は科目の向きに合わせた差し引き（費用・資産＝借方−貸方、収益・負債＝貸方−借方）。
// 科目を選んでいないときは費用だけ。事業／生活に分けるのは収益と費用の行。売掛金（20）は事業として扱う。
export function crossSum(res, accountsById) {
  const lines = [];
  res.rows.forEach((x) => (res.ledgerMode ? [x.l] : x.v.lines).forEach((l) => {
    const a = accountsById[l.accId];
    if (!a || x.v.kind === "carry") return;
    if (!res.ledgerMode && a.kind !== "expense") return;
    const pl = a.kind === "expense" || a.kind === "revenue";
    const scope = pl ? (l.biz === "biz" ? "biz" : "life") : a.no === 20 ? "biz" : "";
    const debitSide = a.side !== "credit";
    lines.push({ accId: a.id, month: x.v.month, fieldId: x.v.fieldId || "", partyId: x.v.partyId || "", scope, pl, no: a.no, v: x.v, memo: l.memo || "", amt: (l.side === "debit" ? l.amount : -l.amount) * (debitSide ? 1 : -1), debitSide });
  }));
  const blank = (id) => ({ id, n: 0, all: 0, biz: 0, life: 0, by: {}, lines: [] });
  const add = (g, l) => {
    g.n++; g.lines.push(l); g.all += l.amt; if (l.scope) g[l.scope] += l.amt;
    const c = g.by[l.accId] || (g.by[l.accId] = { all: 0, biz: 0, life: 0 });
    c.all += l.amt; if (l.scope) c[l.scope] += l.amt;
  };
  const group = (key) => {
    const m = new Map();
    lines.forEach((l) => { let g = m.get(l[key]); if (!g) m.set(l[key], (g = blank(l[key]))); add(g, l); });
    return [...m.values()].sort((a, b) => b.all - a.all);
  };
  const total = blank("");
  lines.forEach((l) => add(total, l));
  // 列の出し方：収益・費用があれば3列。売掛金だけなら事業の1列。ほかの資産・負債だけなら全体の1列
  const scopes = lines.some((l) => l.pl) ? ["all", "biz", "life"] : lines.length && lines.every((l) => l.no === 20) ? ["biz"] : ["all"];
  const monthIdx = (m) => { const [y, mm] = String(m).split(".").map(Number); return y * 12 + mm; };
  return {
    month: group("month").sort((a, b) => monthIdx(a.id) - monthIdx(b.id)),
    party: group("partyId"), field: group("fieldId"),
    account: group("accId").sort((a, b) => ((accountsById[a.id] || {}).no || 0) - ((accountsById[b.id] || {}).no || 0)),
    total, scopes, mixed: new Set(lines.map((l) => l.debitSide)).size > 1
  };
}

// ---------- 保存した検索 ----------
const SEED_SEARCHES = () => {
  const uber = state.parties.find((p) => norm(p.name) === "uber");
  const exp = state.accounts.filter((a) => a.kind === "expense").map((a) => a.id);
  return [
    { id: "s_uber", name: "Uber売上 全期間", cond: { ...defaultCond(), period: "all", accounts: state.accountsById.acc_48 ? ["acc_48"] : [], parties: uber ? [uber.id] : [] } },
    { id: "s_over10k", name: "1万円以上の支出", cond: { ...defaultCond(), period: "all", accounts: exp, side: "debit", min: "10000" } }
  ];
};

async function loadSaved() {
  if (state.savedSearches) return;
  try {
    const snap = await getDoc(doc(col("meta"), "searches"));
    if (snap.exists() && Array.isArray(snap.data().list)) state.savedSearches = snap.data().list;
    else { state.savedSearches = SEED_SEARCHES(); await persistSaved(); }
  } catch (err) {
    state.savedSearches = SEED_SEARCHES();
  }
}
async function persistSaved() {
  await setDoc(doc(col("meta"), "searches"), { list: state.savedSearches });
}

// ---------- 画面 ----------
export async function renderLedger() {
  $("view").innerHTML = `<div class="placeholder">読み込み中…</div>`;
  let all;
  try { all = await loadAllVouchers(); await loadSaved(); }
  catch (err) { showError("読み込みに失敗しました：" + (err.code || err.message)); return; }
  if (state.tab !== "ledger") return;
  if (!state.lg) state.lg = { cond: defaultCond(), mode: "none" };
  if (!state.lg.cond) state.lg.cond = defaultCond(); // B/S・P/L・試算表から先に来たときの保険
  const L = state.lg;
  if (L.preset) {
    const p = L.preset; L.preset = null;
    L.backTo = p.back || null; // 残高合わせから来たときだけ、戻るボタンを出す
    L.cond = { ...defaultCond(), accounts: [p.accountId], side: p.side || "both", period: "custom", fromM: p.fromM, toM: p.toM };
  }
  drawScreen(all);
}

function drawScreen(all) {
  const L = state.lg;
  setTimeout(() => { const b = document.getElementById("lg-back"); if (b) b.addEventListener("click", () => { state.me = state.me || {}; state.me.month = L.backTo.month; state.me.sub = "adjust"; L.backTo = null; document.querySelector('#nav [data-tab="monthend"]').click(); }); }, 0);
  const C = () => L.cond;
  const savedOpts = () => `<option value="">保存した検索…</option>` + state.savedSearches.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  $("view").innerHTML = `
    <div class="lgbox panel">
      <div class="lgrow">
        ${L.backTo ? `<button type="button" class="sub" id="lg-back">← 残高合わせに戻る</button>` : ""}
        <label>期間 <select id="lg-period"><option value="month">今月</option><option value="last">先月</option><option value="year">今年</option><option value="all">全期間</option><option value="custom">月度・日付を指定</option></select></label>
        <button type="button" class="sub" id="lg-last">先月</button>
        <span id="lg-custom" hidden>
          <input type="month" id="lg-fromM"> 〜 <input type="month" id="lg-toM">
          　または日付 <input type="date" id="lg-dFrom"> 〜 <input type="date" id="lg-dTo">
        </span>
        <span class="spacer"></span>
        <select id="lg-saved">${savedOpts()}</select>
        <input type="text" id="lg-name" placeholder="検索の名前" size="14">
        <button type="button" class="sub" id="lg-save">保存</button>
        <button type="button" class="sub" id="lg-up" title="上へ">↑</button>
        <button type="button" class="sub" id="lg-down" title="下へ">↓</button>
        <button type="button" class="sub" id="lg-rename">名前変更</button>
        <button type="button" class="danger" id="lg-del">削除</button>
      </div>
      <div class="lggrid">
        <div class="in"><label>科目（複数選べます）</label><div id="lg-acc" class="multi"></div>
          <select id="lg-side"><option value="both">借方でも貸方でも</option><option value="debit">借方だけ</option><option value="credit">貸方だけ</option></select></div>
        <div class="in"><label>分野</label><div id="lg-fld" class="multi"></div></div>
        <div class="in"><label>取引先</label><div id="lg-pty" class="multi"></div></div>
        <div class="in"><label>金額（同じ金額を入れるとちょうど）</label>
          <div class="amtrange"><input type="text" id="lg-min" inputmode="numeric" placeholder="以上"> 〜 <input type="text" id="lg-max" inputmode="numeric" placeholder="以下"></div></div>
        <div class="in"><label>摘要の文字</label><input type="text" id="lg-memo" autocomplete="off"></div>
        <div class="in"><label>区分・税率</label><div class="checks" id="lg-chk1">
          <label><input type="checkbox" data-g="biz" value="biz">事業</label><label><input type="checkbox" data-g="biz" value="life">生活</label>
          <label><input type="checkbox" data-g="tax" value="0">税なし</label><label><input type="checkbox" data-g="tax" value="1">1%</label><label><input type="checkbox" data-g="tax" value="8">8%</label><label><input type="checkbox" data-g="tax" value="10">10%</label></div></div>
        <div class="in"><label>種別</label><div class="checks" id="lg-chk3">${KINDS.map(([k, n]) => `<label><input type="checkbox" data-g="kinds" value="${k}">${esc(n)}</label>`).join("")}</div></div>
        <div class="in"><label>印</label><div class="checks" id="lg-chk2">${MARKS.map(([v, n]) => `<label><input type="checkbox" data-g="marks" value="${esc(v)}">${esc(n)}</label>`).join("")}</div></div>
      </div>
      <div class="lgrow"><button type="button" class="sub" id="lg-clear">条件をクリア</button>
        <span class="note">同じ条件の中で複数選ぶと「どれか」、違う条件どうしは「すべて満たす」です。</span><span class="spacer"></span>
        <label class="note">小計 <select id="lg-sub"><option value="none">なし</option><option value="month">月別</option><option value="party">取引先別</option><option value="account">科目別</option><option value="field">分野別</option><option value="cross">科目×取引先</option></select></label>
        <button type="button" class="sub" id="lg-jump" hidden>小計へ ↓</button>
        <button type="button" class="sub" id="lg-csv">CSV</button><button type="button" class="sub" id="lg-print">印刷</button></div>
      <p id="lg-msg" class="note"></p>
    </div>
    <div class="panel nopad" id="lg-result"><div class="panel-head"><h3><span class="bar"></span><span id="lg-title">結果</span></h3><button type="button" class="sub small" id="lg-toggle"></button></div>
      <div id="lg-bulk" class="lgrow" style="padding:6px 12px"></div>
      <div class="lgscroll"><div class="lgtable" id="lg-grid"><div id="lg-head"></div><div id="lg-body"></div><div id="lg-foot"></div></div></div>
      <div id="lg-subtotal"></div></div>
    <button type="button" class="sub lgtop" id="lg-top">一番上へ ↑</button>`;

  // --- 科目・分野・取引先のチップ入力 ---
  const labelAcc = (id) => { const a = state.accountsById[id]; return a ? `${a.no} ${a.name}` : ""; };
  const labelFld = (id) => { const f = state.fieldsById[id]; return f ? `${f.no} ${hk(f.name)}` : ""; };
  const labelPty = (id) => { const p = state.partiesById[id]; return p ? hk(p.name) : ""; };
  // 分野を選んでいるときは、その分野の仕訳で実際に使われた取引先だけを候補にする
  const partiesForFields = () => {
    const fs = C().fields;
    if (!fs.length) return state.parties;
    const used = new Set(all.filter((v) => fs.includes(v.fieldId) && v.partyId).map((v) => v.partyId));
    return state.parties.filter((p) => used.has(p.id));
  };
  const multiDefs = [
    ["lg-acc", "accounts", labelAcc, () => state.accounts.filter((a) => !isBlank(a)).map((a) => ({ id: a.id, no: a.no, name: a.name, kana: a.kana || "", count: 0, html: accChip(a) }))],
    ["lg-fld", "fields", labelFld, () => state.fields.map((f) => ({ id: f.id, no: f.no, name: f.name, kana: "", count: 0, html: `<span class="fd"><b>${esc(f.no)}</b>${esc(hk(f.name))}</span>` }))],
    ["lg-pty", "parties", labelPty, () => partiesForFields().map((p) => ({ id: p.id, no: null, name: p.name, kana: p.kana || "", count: p.count || 0, spot: !!p.spot, html: `<span class="pn">${esc(hk(p.name))}</span>` }))]
  ];
  const chipDraws = [];
  multiDefs.forEach(([hid, key, labelOf, getItems]) => {
    const host = $(hid);
    host.innerHTML = `<div class="chips"></div><div class="cmb"></div>`;
    const chipsEl = host.querySelector(".chips");
    const draw = () => {
      chipsEl.innerHTML = C()[key].map((id) => `<span class="chip2">${esc(labelOf(id))}<button type="button" data-rm="${esc(id)}" aria-label="外す">×</button></span>`).join("");
    };
    chipsEl.addEventListener("click", (e) => {
      const b = e.target.closest("[data-rm]");
      if (!b) return;
      C()[key] = C()[key].filter((x) => x !== b.dataset.rm);
      draw(); update();
    });
    const cb = createCombo(host.querySelector(".cmb"), {
      getItems, labelOf,
      onChange(v) { if (v.id && !C()[key].includes(v.id)) { C()[key].push(v.id); draw(); update(); } cb.clear(); },
      onEnter() {}
    });
    chipDraws.push(draw);
  });

  // --- 他の入力欄 ---
  const bindVal = (id, key, ev = "input") => $(id).addEventListener(ev, (e) => { C()[key] = e.target.value; update(); });
  bindVal("lg-side", "side", "change"); bindVal("lg-min", "min"); bindVal("lg-max", "max"); bindVal("lg-memo", "memo");
  bindVal("lg-dFrom", "dateFrom", "change"); bindVal("lg-dTo", "dateTo", "change");
  $("lg-period").addEventListener("change", (e) => { C().period = e.target.value; syncControls(); update(); });
  $("lg-last").addEventListener("click", () => { C().period = "last"; syncControls(); update(); });
  $("lg-fromM").addEventListener("change", (e) => { if (e.target.value) { C().fromM = ymToKey(e.target.value); update(); } });
  $("lg-toM").addEventListener("change", (e) => { if (e.target.value) { C().toM = ymToKey(e.target.value); update(); } });
  document.querySelectorAll(".checks input").forEach((cb) => cb.addEventListener("change", () => {
    const g = cb.dataset.g;
    C()[g] = [...document.querySelectorAll(`.checks input[data-g="${g}"]:checked`)].map((x) => x.value);
    update();
  }));
  $("lg-sub").addEventListener("change", (e) => { L.mode = e.target.value; update(); });
  $("lg-clear").addEventListener("click", () => { L.cond = defaultCond(); $("lg-name").value = ""; $("lg-saved").value = ""; syncControls(); update(); });
  $("lg-print").addEventListener("click", () => window.print());

  function syncControls() {
    const c = C();
    $("lg-period").value = c.period;
    $("lg-custom").hidden = c.period !== "custom";
    $("lg-fromM").value = keyToYm(c.fromM); $("lg-toM").value = keyToYm(c.toM);
    $("lg-dFrom").value = c.dateFrom; $("lg-dTo").value = c.dateTo;
    $("lg-side").value = c.side; $("lg-min").value = c.min; $("lg-max").value = c.max; $("lg-memo").value = c.memo;
    document.querySelectorAll(".checks input").forEach((cb) => { cb.checked = (c[cb.dataset.g] || []).includes(cb.value); });
    $("lg-sub").value = L.mode;
    chipDraws.forEach((d) => d());
  }

  // --- 保存した検索 ---
  const refreshSaved = (selId) => { $("lg-saved").innerHTML = savedOpts(); $("lg-saved").value = selId || ""; };
  const msgSaved = (m) => { $("lg-msg").textContent = m || ""; };
  $("lg-saved").addEventListener("change", (e) => {
    const s = state.savedSearches.find((x) => x.id === e.target.value);
    if (!s) return;
    L.cond = { ...defaultCond(), ...JSON.parse(JSON.stringify(s.cond)) };
    $("lg-name").value = s.name;
    syncControls(); update();
  });
  const save = async (fn) => {
    try { await persistSaved(); fn && fn(); } catch (err) { msgSaved("保存に失敗しました：" + (err.code || err.message)); }
  };
  $("lg-save").addEventListener("click", async () => {
    const name = $("lg-name").value.trim();
    if (!name) return msgSaved("検索の名前を入れてから「保存」を押してください。");
    const cond = JSON.parse(JSON.stringify(C()));
    const hit = state.savedSearches.find((s) => s.name === name);
    let id;
    if (hit) { hit.cond = cond; id = hit.id; } else { id = "s_" + Date.now().toString(36); state.savedSearches.push({ id, name, cond }); }
    await save(() => { refreshSaved(id); msgSaved(hit ? `「${name}」を上書きしました。` : `「${name}」を保存しました。`); });
  });
  $("lg-rename").addEventListener("click", async () => {
    const s = state.savedSearches.find((x) => x.id === $("lg-saved").value);
    const name = $("lg-name").value.trim();
    if (!s) return msgSaved("名前を変える検索を、上の一覧から選んでください。");
    if (!name) return msgSaved("新しい名前を入れてください。");
    s.name = name;
    await save(() => { refreshSaved(s.id); msgSaved("名前を変えました。"); });
  });
  $("lg-del").addEventListener("click", async () => {
    const id = $("lg-saved").value;
    const s = state.savedSearches.find((x) => x.id === id);
    if (!s) return msgSaved("削除する検索を、上の一覧から選んでください。");
    state.savedSearches = state.savedSearches.filter((x) => x.id !== id);
    await save(() => { refreshSaved(""); $("lg-name").value = ""; msgSaved(`「${s.name}」を削除しました。`); });
  });
  const move = async (d) => {
    const i = state.savedSearches.findIndex((x) => x.id === $("lg-saved").value);
    const j = i + d;
    if (i < 0 || j < 0 || j >= state.savedSearches.length) return;
    [state.savedSearches[i], state.savedSearches[j]] = [state.savedSearches[j], state.savedSearches[i]];
    await save(() => refreshSaved(state.savedSearches[j].id));
  };
  $("lg-up").addEventListener("click", () => move(-1));
  $("lg-down").addEventListener("click", () => move(1));

  // --- 結果 ---
  let last = null;
  function counterpart(v, l) {
    const opp = v.lines.filter((x) => x.side !== l.side);
    const ids = [...new Set(opp.map((x) => x.accId))];
    if (ids.length === 1 && state.accountsById[ids[0]]) return accChip(state.accountsById[ids[0]]);
    const tip = opp.map((x) => `${(state.accountsById[x.accId] || {}).name || "?"} ${yen(x.amount)}`).join("、");
    return `<span class="ac" title="${esc(tip)}">諸口</span>`;
  }
  const accsOf = (v, side) => [...new Set(v.lines.filter((l) => l.side === side).map((l) => l.accId))]
    .map((id) => state.accountsById[id]).filter(Boolean).map((a) => accChip(a)).join(" ");
  const memoOf = (v, l) => hk(l ? l.memo || "" : [...new Set(v.lines.map((x) => x.memo).filter(Boolean))].join(" ／ "));
  const dateCell = (v) => { const d = new Date(v.date + "T00:00:00"); return `${parseInt(v.date.slice(5, 7), 10)}/${parseInt(v.date.slice(8, 10), 10)}<span class="wd ${d.getDay() === 6 ? "sat" : d.getDay() === 0 ? "sun" : ""}">${WD[d.getDay()]}</span>`; };

  function update() {
    const res = runSearch(all, C(), state.accountsById);
    last = res;
    const { rows, ledgerMode, single } = res;
    const LIMIT = 1000;
    const shown = rows.slice(0, LIMIT);
    const c = (html, cls = "") => `<div class="${cls}">${html}</div>`;
    const sel = (L.sel = L.sel || new Set());
    const allIds = [...new Set(rows.map((x) => x.v.id))];
    const chk = (v) => c(`<input type="checkbox" class="lg-ck" data-ck="${esc(v.id)}"${sel.has(v.id) ? " checked" : ""} aria-label="選ぶ">`, "ck");
    const common = (v) => c(esc(v.month + "-" + v.seq), "num muted");
    const rest = (v, l) => c(v.fieldId && state.fieldsById[v.fieldId] ? `<span class="fd"><b>${esc(state.fieldsById[v.fieldId].no)}</b>${esc(hk(state.fieldsById[v.fieldId].name))}</span>` : "") +
      c(esc(hk((state.partiesById[v.partyId] || {}).name || ""))) + c((() => { const sn = l ? subName(l, state.accountsById[l.accId], v.month) : ""; return sn ? `<span class="subtag">${esc(sn)}</span> ` : ""; })() + esc(memoOf(v, l)) + (v.late ? ' <span class="chip late">後日記帳</span>' : "") + kindChip(v), "memo");
    let cols, head, body, foot;
    const n = rows.length;
    if (ledgerMode) {
      cols = single ? "34px 100px 100px minmax(170px,1.3fr) minmax(120px,1fr) minmax(110px,1fr) minmax(140px,1.4fr) 100px 100px 110px"
        : "34px 100px 100px minmax(170px,1.3fr) minmax(120px,1fr) minmax(110px,1fr) minmax(140px,1.4fr) 100px 100px";
      head = c(`<input type="checkbox" id="lg-ckall" aria-label="すべて選ぶ">`, "ck") + ["日付", "伝番", "相手科目", "分野", "取引先", "摘要"].map((t) => c(t)).join("") + c("借方", "r") + c("貸方", "r") + (single ? c("残高", "r") : "");
      body = (single ? `<div class="lgr open">${c("")}${c("月初（期間の初め）残高", "r span8")}${c(yen(res.opening), "r num")}</div>` : "") +
        shown.map((x, k) => `<div class="lgr ${k % 2 ? "alt" : ""}" data-vid="${esc(x.v.id)}">${chk(x.v)}${c(dateCell(x.v))}${common(x.v)}${c(counterpart(x.v, x.l))}${rest(x.v, x.l)}` +
          c(x.l.side === "debit" ? yen(x.l.amount) : "", "r num") + c(x.l.side === "credit" ? yen(x.l.amount) : "", "r num") + (single ? c(yen(x.bal), "r num b") : "") + `</div>`).join("");
      const d = rows.reduce((sum, x) => sum + (x.l.side === "debit" ? x.l.amount : 0), 0);
      const cr = rows.reduce((sum, x) => sum + (x.l.side === "credit" ? x.l.amount : 0), 0);
      foot = `<div class="lgr tot">${c("")}${c(`${n}件　平均 ¥${yen(n ? Math.round((d + cr) / n) : 0)}`, "span6")}${c(yen(d), "r num")}${c(yen(cr), "r num")}${single ? c(yen(shown.length ? rows[rows.length - 1].bal : res.opening), "r num") : ""}</div>`;
    } else {
      cols = "34px 100px 100px minmax(170px,1.4fr) minmax(170px,1.4fr) minmax(120px,1fr) minmax(110px,1fr) minmax(140px,1.4fr) 110px";
      head = c(`<input type="checkbox" id="lg-ckall" aria-label="すべて選ぶ">`, "ck") + ["日付", "伝番", "借方", "貸方", "分野", "取引先", "摘要"].map((t) => c(t)).join("") + c("金額", "r");
      body = shown.map((x, k) => `<div class="lgr ${k % 2 ? "alt" : ""}" data-vid="${esc(x.v.id)}">${chk(x.v)}${c(dateCell(x.v))}${common(x.v)}${c(accsOf(x.v, "debit"))}${c(accsOf(x.v, "credit"))}${rest(x.v, null)}${c(yen(x.total), "r num")}</div>`).join("");
      const t = rows.reduce((sum, x) => sum + x.total, 0);
      foot = `<div class="lgr tot">${c("")}${c(`${n}件　平均 ¥${yen(n ? Math.round(t / n) : 0)}`, "span7")}${c(yen(t), "r num")}</div>`;
    }
    if (!shown.length) body += `<div class="lgempty">条件に合う仕訳はありません。</div>`;
    $("lg-grid").style.setProperty("--cols", cols);
    $("lg-head").innerHTML = `<div class="lgr lgh">${head}</div>`;
    $("lg-body").innerHTML = body;
    $("lg-foot").innerHTML = foot;
    drawBulk(allIds);
    $("lg-title").textContent = `結果　${n}件${n > LIMIT ? `（先頭の${LIMIT}件を表示）` : ""}`;

    drawSub();
  }

  const SCOPE_NAME = { all: "全体", biz: "事業", life: "生活" };
  // 小計は、上の「事業／生活」のチェックに関係なく、全体・事業・生活を比べる
  function drawSub() {
    const sub = $("lg-subtotal");
    $("lg-jump").hidden = L.mode === "none";
    if (L.mode === "none") { sub.innerHTML = ""; return; }
    const res = C().biz.length ? runSearch(all, { ...C(), biz: [] }, state.accountsById) : last;
    const s = crossSum(res, state.accountsById);
    subData = s;
    sub.innerHTML = subHtml(s, L.mode, res.ledgerMode);
  }
  let subData = null;
  const MODE_NAME = { month: "月別", party: "取引先別", account: "科目別", field: "分野別", cross: "科目×取引先" };
  const accName = (id) => (state.accountsById[id] || {}).name || "？";
  const nameOf = {
    month: (id) => id + "月度", account: accName,
    field: (id) => (state.fieldsById[id] || {}).name || "（分野なし）",
    party: (id) => (state.partiesById[id] || {}).name || "（取引先なし）"
  };
  const sg = (v) => (v < 0 ? "−" + yen(-v) : yen(v));
  const openSet = () => (L.open = L.open || new Set());
  const sortOf = (mode) => (L.sort = L.sort || {})[mode] || { key: mode === "account" || mode === "month" ? "name" : mode === "cross" ? "total" : "all", dir: mode === "account" || mode === "month" ? 1 : -1 };
  // 見出しで並べ替え。名前の列は、科目＝番号順、月度＝月の順、分野＝番号順、取引先＝名前順
  function sorted(list, mode, val) {
    const { key, dir } = sortOf(mode);
    const kind = mode === "cross" ? "party" : mode;
    const no = (o) => +(o && o.no) || 0;
    const byName = (a, b) => kind === "account" ? no(state.accountsById[a.id]) - no(state.accountsById[b.id])
      : kind === "field" ? no(state.fieldsById[a.id]) - no(state.fieldsById[b.id])
      : kind === "month" ? a.mi - b.mi
      : nameOf.party(a.id).localeCompare(nameOf.party(b.id), "ja");
    list.forEach((g, i) => { g.mi = i; }); // 月別は月の順で渡ってくる
    return [...list].sort((a, b) => (key === "name" ? byName(a, b) : val(a, key) - val(b, key)) * dir || byName(a, b));
  }
  const th = (mode, key, label, cls = "") => {
    const c = sortOf(mode);
    return `<th class="${cls}"><button type="button" class="sth" data-sort="${key}">${label}${c.key === key ? (c.dir > 0 ? " ▲" : " ▼") : ""}</button></th>`;
  };
  // 開いた明細。押すとその仕訳を開く
  function detail(list, mode, span) {
    return [...list].sort((a, b) => (a.v.date < b.v.date ? -1 : a.v.date > b.v.date ? 1 : (+a.v.seq || 0) - (+b.v.seq || 0))).map((l) => {
      const p = l.partyId ? nameOf.party(l.partyId) : "";
      const what = [mode === "account" || mode === "cross" ? "" : accName(l.accId), mode === "party" || mode === "cross" ? "" : p, l.memo].filter(Boolean).join("　");
      return `<tr class="dt" data-vid="${esc(l.v.id)}"><td colspan="${span}"><div><span>${parseInt(l.v.date.slice(5, 7), 10)}/${parseInt(l.v.date.slice(8, 10), 10)}</span><span>${esc(hk(what))}</span><span>${l.scope ? SCOPE_NAME[l.scope] : ""}</span><span class="num">${sg(l.amt)}</span></div></td></tr>`;
    }).join("");
  }
  const opener = (key, label, cls = "") => `<td class="${cls}"><button type="button" class="opn" data-open="${esc(key)}" aria-expanded="${openSet().has(key)}"><i>${openSet().has(key) ? "▾ " : "▸ "}</i>${esc(hk(label))}</button></td>`;
  function subHead(mode, scopeText) {
    const months = [...new Set(subData.month.map((g) => g.id))];
    const c = sortOf(mode);
    const label = { name: mode === "account" || mode === "field" ? "番号" : mode === "month" ? "月" : "名前", n: "件数", all: "全体", biz: "事業", life: "生活", total: "合計" }[c.key];
    return `<div class="subhead">${MODE_NAME[mode]}の小計　${months.length ? months[0] + "月度" + (months.length > 1 ? "〜" + months[months.length - 1] + "月度" : "") : ""}${scopeText}　並び：${label}${c.dir > 0 ? "（小さい順）" : "（大きい順）"}</div>`;
  }
  function subHtml(s, mode, ledgerMode) {
    if (!s.total.n) return `<p class="note" style="margin:12px 16px">${ledgerMode ? "小計にする行がありません。" : "費用の行がありません。科目を選ぶと、その科目を集計します。"}</p>`;
    let notes = ledgerMode ? "" : "科目を選んでいないので、費用だけを集計しています。";
    if (s.mixed) notes += "収益・負債と費用・資産が混ざっています。合計は単純に足した数字なので、科目ごとに見てください。";
    const cross = mode === "cross";
    const btn = (a, t) => `<button type="button" class="sub small" data-all="${a}">${t}</button>`;
    let tools = "", head, body, tot, sc = "";
    if (cross) {
      sc = s.scopes.includes(L.scope) ? L.scope : s.scopes[0];
      if (s.scopes.length > 1) tools = `<div class="seg">${s.scopes.map((k) => `<button type="button" data-scope="${k}" class="${k === sc ? "on" : ""}">${SCOPE_NAME[k]}</button>`).join("")}</div>`;
      tools += btn("0", "すべて閉じる") + btn("1", "科目まで開く") + btn("2", "明細まで開く");
    } else tools = btn("1", "すべて開く") + btn("0", "すべて閉じる");
    tools = `<div class="subtools no-print">${tools}<span class="spacer"></span><button type="button" class="sub small" data-print="1">小計を印刷</button></div>`;
    const note = notes ? `<p class="note" style="margin:8px 16px 0">${notes}</p>` : "";
    if (cross) {
      const inScope = (l) => sc === "all" || l.scope === sc;
      const sumOf = (ls) => ls.reduce((t, l) => t + l.amt, 0);
      const parties = s.party.map((g) => { const ls = g.lines.filter(inScope); return { id: g.id, lines: ls, n: ls.length, total: sumOf(ls) }; }).filter((g) => g.n);
      if (!parties.length) return tools + `<p class="note" style="margin:12px 16px">${SCOPE_NAME[sc]}の行はありません。</p>`;
      head = th(mode, "name", "取引先") + th(mode, "n", "件数", "r") + th(mode, "total", `合計（${SCOPE_NAME[sc]}）`, "r");
      body = sorted(parties, mode, (g, k) => g[k]).map((p) => {
        const key = "cross|" + p.id;
        let h = `<tr class="grp">${opener(key, nameOf.party(p.id))}<td class="r num">${p.n}</td><td class="r num b">${sg(p.total)}</td></tr>`;
        if (!openSet().has(key)) return h;
        s.account.forEach((a) => {
          const ls = p.lines.filter((l) => l.accId === a.id);
          if (!ls.length) return;
          const k2 = key + "|" + a.id;
          h += `<tr class="acc">${opener(k2, accName(a.id), "ind")}<td class="r num">${ls.length}</td><td class="r num">${sg(sumOf(ls))}</td></tr>`;
          if (openSet().has(k2)) h += detail(ls, mode, 3);
        });
        return h;
      }).join("");
      const all = parties.reduce((t, p) => t + p.total, 0), n = parties.reduce((t, p) => t + p.n, 0);
      tot = `<td>合計</td><td class="r num">${n}</td><td class="r num">${sg(all)}</td>`;
    } else {
      const pctOn = (mode === "account" || mode === "field") && !s.mixed && s.scopes[0] === "all" && s.total.all > 0;
      const span = 2 + s.scopes.length + (pctOn ? 1 : 0);
      const pct = (v) => (pctOn ? `<td class="r num">${Math.round(v / s.total.all * 100)}%</td>` : "");
      const money = (g) => s.scopes.map((k) => `<td class="r num">${sg(g[k])}</td>`).join("");
      head = th(mode, "name", { month: "月度", party: "取引先", account: "科目", field: "分野" }[mode]) + th(mode, "n", "件数", "r") + s.scopes.map((k) => th(mode, k, SCOPE_NAME[k], "r")).join("") + (pctOn ? th(mode, "pct", "割合", "r") : "");
      body = sorted(s[mode], mode, (g, k) => g[k === "pct" ? "all" : k]).map((g) => {
        const key = mode + "|" + g.id;
        return `<tr class="grp">${opener(key, nameOf[mode](g.id))}<td class="r num">${g.n}</td>${money(g)}${pct(g.all)}</tr>` + (openSet().has(key) ? detail(g.lines, mode, span) : "");
      }).join("");
      tot = `<td>合計</td><td class="r num">${s.total.n}</td>${money(s.total)}${pct(s.total.all)}`;
    }
    return `${tools}${note}${subHead(mode, cross ? "　区分：" + SCOPE_NAME[sc] : "")}<div class="lgsubwrap"><table class="subt${cross ? " cross" : ""}"><thead><tr>${head}</tr></thead><tbody>${body}<tr class="tot">${tot}</tr></tbody></table></div>`;
  }
  // 開く段の数。0＝閉じる、1＝1段、2＝科目×取引先の明細まで
  function openAll(level) {
    const set = openSet(), mode = L.mode;
    [...set].forEach((k) => { if (k.startsWith(mode + "|")) set.delete(k); });
    if (level) subData[mode === "cross" ? "party" : mode].forEach((g) => {
      set.add(mode + "|" + g.id);
      if (level > 1) Object.keys(g.by).forEach((a) => set.add(mode + "|" + g.id + "|" + a));
    });
    drawSub();
  }
  function printSub() {
    // A4縦1枚はおよそ45行
    const pages = Math.ceil(($("lg-subtotal").querySelectorAll(".subt tr").length + 3) / 45);
    if (pages >= 5 && !window.confirm(`印刷すると、およそ${pages}枚になります。印刷しますか？`)) return;
    document.body.classList.add("lg-only-sub");
    window.addEventListener("afterprint", () => document.body.classList.remove("lg-only-sub"), { once: true });
    window.print();
  }
  $("lg-subtotal").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) {
      const d = b.dataset;
      if (d.scope) L.scope = d.scope;
      else if (d.sort) {
        const c = sortOf(L.mode);
        L.sort[L.mode] = { key: d.sort, dir: c.key === d.sort ? -c.dir : d.sort === "name" ? 1 : -1 };
      } else if (d.open) { const set = openSet(); if (!set.delete(d.open)) set.add(d.open); }
      else if (d.all) return openAll(+d.all);
      else if (d.print) return printSub();
      return drawSub();
    }
    const tr = e.target.closest("tr.dt");
    const v = tr && all.find((x) => x.id === tr.dataset.vid);
    if (v) openEdit(v, () => { const y = window.scrollY; renderLedger().then(() => window.scrollTo(0, y)); });
  });

  // --- 結果の一覧の折りたたみ（端末ごとに覚える） ---
  const FOLD = "lg-fold";
  let folded = false;
  try { folded = localStorage.getItem(FOLD) === "1"; } catch (e) { /* 保存できない端末では開いた状態 */ }
  function applyFold() {
    $("lg-result").classList.toggle("lgfold", folded);
    $("lg-toggle").textContent = folded ? "▸ 一覧を開く" : "▾ 一覧を折りたたむ";
    $("lg-toggle").setAttribute("aria-expanded", String(!folded));
  }
  $("lg-toggle").addEventListener("click", () => { folded = !folded; try { localStorage.setItem(FOLD, folded ? "1" : "0"); } catch (e) { /* 覚えないだけ */ } applyFold(); });
  $("lg-jump").addEventListener("click", () => { const el = $("lg-subtotal"); if (el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "start" }); });
  $("lg-top").addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
  applyFold();

  // --- 選んでまとめて編集 ---
  const curIds = () => [...new Set((last ? last.rows : []).map((x) => x.v.id))];
  const selIds = () => { const s = (L.sel = L.sel || new Set()); return curIds().filter((id) => s.has(id)); };
  function drawBulk(allIds) {
    const k = selIds().length;
    $("lg-bulk").innerHTML = `<span class="note"><b>${k}</b>件を選んでいます（結果 ${allIds.length}件）</span>
      <button type="button" class="sub" id="lg-selall">全部チェック</button><button type="button" class="sub" id="lg-selnone">全部外す</button>
      <button type="button" class="sub" id="lg-seq"${k ? "" : " disabled"}>順番に編集</button>
      <button type="button" class="primary" id="lg-bulkedit"${k ? "" : " disabled"}>まとめて編集</button>`;
    const ca = $("lg-ckall");
    if (ca) { ca.checked = k > 0 && k === allIds.length; ca.indeterminate = k > 0 && k < allIds.length; }
  }
  const refreshChecks = () => { document.querySelectorAll("#lg-body .lg-ck").forEach((b) => { b.checked = L.sel.has(b.dataset.ck); }); drawBulk(curIds()); };
  const setAll = (on) => { const s = (L.sel = L.sel || new Set()); curIds().forEach((id) => on ? s.add(id) : s.delete(id)); refreshChecks(); };
  $("lg-bulk").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.id === "lg-selall") setAll(true);
    else if (b.id === "lg-selnone") setAll(false);
    else if (b.id === "lg-seq") {
      const ids = selIds(), n = ids.length;
      const finish = () => renderLedger();
      const step = (i) => {
        while (i < n && !all.find((x) => x.id === ids[i])) i++;
        if (i >= n) return finish();
        openEdit(all.find((x) => x.id === ids[i]), () => step(i + 1), { i: i + 1, n, onSkip: () => step(i + 1), onStop: finish });
      };
      step(0);
    } else if (b.id === "lg-bulkedit") {
      const ids = new Set(selIds());
      openBulkEdit(all.filter((v) => ids.has(v.id)), (cnt) => { L.sel = new Set(); renderLedger().then(() => { $("lg-msg").textContent = `${cnt}件を書き換えました。`; }); });
    }
  });
  $("lg-head").addEventListener("change", (e) => { if (e.target.id === "lg-ckall") setAll(e.target.checked); });
  $("lg-body").addEventListener("change", (e) => {
    const b = e.target.closest("[data-ck]"); if (!b) return;
    const s = (L.sel = L.sel || new Set());
    if (b.checked) s.add(b.dataset.ck); else s.delete(b.dataset.ck);
    drawBulk(curIds());
  });
  $("lg-body").addEventListener("click", (e) => {
    if (e.target.closest(".ck")) return; // チェック欄では編集画面を開かない
    const tr = e.target.closest("[data-vid]");
    if (!tr) return;
    const v = all.find((x) => x.id === tr.dataset.vid);
    if (v) openEdit(v, () => renderLedger());
  });
  $("lg-csv").addEventListener("click", () => {
    if (!last) return;
    const q = (x) => `"${String(x).replace(/"/g, '""')}"`;
    const acc = (id) => (state.accountsById[id] || {}).name || "";
    const out = [];
    if (last.ledgerMode) {
      out.push(["日付", "伝番", "相手科目", "分野", "取引先", "摘要", "借方", "貸方"].map(q).join(","));
      last.rows.forEach((x) => out.push([x.v.date, x.v.month + "-" + x.v.seq, q([...new Set(x.v.lines.filter((l) => l.side !== x.l.side).map((l) => acc(l.accId)))].join("・")),
        q((state.fieldsById[x.v.fieldId] || {}).name || ""), q((state.partiesById[x.v.partyId] || {}).name || ""), q(x.l.memo || ""),
        x.l.side === "debit" ? x.l.amount : "", x.l.side === "credit" ? x.l.amount : ""].join(",")));
    } else {
      out.push(["日付", "伝番", "借方", "貸方", "分野", "取引先", "摘要", "金額"].map(q).join(","));
      last.rows.forEach((x) => out.push([x.v.date, x.v.month + "-" + x.v.seq,
        q([...new Set(x.v.lines.filter((l) => l.side === "debit").map((l) => acc(l.accId)))].join("・")),
        q([...new Set(x.v.lines.filter((l) => l.side === "credit").map((l) => acc(l.accId)))].join("・")),
        q((state.fieldsById[x.v.fieldId] || {}).name || ""), q((state.partiesById[x.v.partyId] || {}).name || ""),
        q(memoOf(x.v, null)), x.total].join(",")));
    }
    const blob = new Blob(["﻿" + out.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "元帳・検索.csv";
    document.body.appendChild(a); a.click(); a.remove();
  });

  syncControls();
  update();
}
