// 売上帳簿（手順I11j）：売上の記帳（売掛金・前受金・小口現金の自動振り分け）／売掛金の入金／前受金の精算／取引先ごとの設定
import { isBizExpense, newShoNo } from "./shoken.js?v=0.2I66";
import { state, col, loadAllVouchers, loadVouchers, fetchMonthVouchers } from "./state.js?v=0.2I66";
import { $, esc, yen, hk, parseAmount, ymd, monthOf, WD, accChip, openModal, closeModal } from "./util.js?v=0.2I66";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { partyBalancesAuto, partyBalances } from "./settle.js?v=0.2I66";
import { shiftBusiness, holidayName, isYearEnd } from "./holidays.js?v=0.2I66";
import { askClosedConfirm } from "./monthend.js?v=0.2I66";
import { previewTableHtml } from "./entry.js?v=0.2I66";

const accByNo = (no) => state.accounts.find((a) => a.no === no);
const fmtMD = (d) => `${parseInt(d.slice(5, 7), 10)}/${parseInt(d.slice(8, 10), 10)}`;
const dowOf = (d) => new Date(d + "T00:00:00Z").getUTCDay();
export const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

// ---------- 売上の振り分け（売掛金・前受金・小口現金） ----------
// 順番：①受け取った現金で売上を埋める → ②足りなければ前受金で埋める → ③それでも足りない分が新しい売掛金
//       ④現金が売上より多ければ、余りで売掛金を回収 → ⑤それでも余れば前受金にする
export function splitSale({ sales, cash, ar, prepaid }) {
  const S = Math.max(0, sales || 0), C = Math.max(0, cash || 0), A = Math.max(0, ar || 0), P = Math.max(0, prepaid || 0);
  const cashForSale = Math.min(C, S);
  let rem = S - cashForSale;
  const useP = Math.min(P, rem); rem -= useP;
  const newAR = rem;
  const E = C - cashForSale;
  const recA = Math.min(E, A);
  const newP = E - recA;
  return { S, C, cashForSale, useP, newAR, E, recA, newP };
}
export function labelOfSplit(sp) {
  let n, t;
  if (sp.E > 0) {
    if (sp.recA > 0) { n = "④"; t = "売上＋売掛金の回収" + (sp.newP > 0 ? "＋前受金" : ""); }
    else { n = "③"; t = "売上＋前受金（現金受取過剰分）"; }
  } else if (sp.C === 0) { n = "①"; t = "全額売掛金"; }
  else if (sp.newAR > 0 || sp.useP > 0) { n = "②"; t = "一部は現金・残りは売掛金"; }
  else { n = "③"; t = "現金売上"; }
  return `パターン${n}：${t}` + (sp.useP > 0 ? `（前受金 ¥${yen(sp.useP)} を相殺）` : "");
}
// 振り分けから、仕訳の行を作る（no は科目の番号）
export function saleLines(sp, date) {
  const md = fmtMD(date);
  const L = [];
  if (sp.C > 0) L.push({ side: "debit", no: 1, amount: sp.C, biz: "biz", memo: "" });
  if (sp.useP > 0) L.push({ side: "debit", no: 39, amount: sp.useP, biz: "biz", memo: "前受金の相殺" });
  if (sp.newAR > 0) L.push({ side: "debit", no: 20, amount: sp.newAR, biz: "biz", memo: "" });
  if (sp.S > 0) L.push({ side: "credit", no: 48, amount: sp.S, biz: "biz", memo: `売上${md}` });
  if (sp.recA > 0) L.push({ side: "credit", no: 20, amount: sp.recA, biz: "biz", memo: "売掛金回収" });
  if (sp.newP > 0) L.push({ side: "credit", no: 39, amount: sp.newP, biz: "biz", memo: "現金受取過剰分" });
  return L;
}

// ---------- 取引先ごとの設定（締め・入金） ----------
let SET = null; // { items:[{partyId, closeDow, payType, payN, bankNo, cash}], skipKeys:[] }
const DOW_NAME = WD;
export const DEFAULT_RULES = [
  { re: /uber|ウーバー|ｳｰﾊﾞｰ/i, rule: { closeDow: 0, payType: "days", payN: 2, bankNo: 11, cash: true } },
  { re: /rocket|ロケット|ﾛｹｯﾄ/i, rule: { closeDow: 2, payType: "week", payN: 3, bankNo: 11, cash: false } }
];
export function defaultSettings() {
  const items = [];
  DEFAULT_RULES.forEach(({ re, rule }) => {
    const p = state.parties.find((x) => re.test(x.name || "") || re.test(x.kana || ""));
    if (p && !items.some((i) => i.partyId === p.id)) items.push({ partyId: p.id, ...rule });
  });
  return { items, skipKeys: [] };
}
export async function loadSalesSettings(force) {
  if (SET && !force) return SET;
  try {
    const snap = await getDoc(doc(col("meta"), "salesSettings"));
    SET = snap.exists() ? { items: [], skipKeys: [], ...snap.data() } : null;
    // Rocket Now の前の初期設定（火曜締め・3営業日後）は、正しい決まり（金曜、祝日があれば翌週月曜）に読み替える
    if (SET) SET.items = SET.items.map((it) => (it.closeDow === 2 && it.payType === "bizdays" && it.payN === 3 && DEFAULT_RULES[1].re.test((state.partiesById[it.partyId] || {}).name || "") ? { ...it, payType: "week" } : it));
  } catch (err) { console.error("[売上帳簿の設定]", err); SET = null; }
  return SET || { items: [], skipKeys: [], _none: true };
}
async function writeSettings() {
  await setDoc(doc(col("meta"), "salesSettings"), { items: SET.items, skipKeys: SET.skipKeys || [], updatedAt: serverTimestamp() });
}
export function resetSalesSettingsCache() { SET = null; }

// 締め日の直近（today以前で、締めの曜日の日）
export function latestClose(item, today) {
  let d = today;
  for (let i = 0; i < 8; i++) { if (dowOf(d) === item.closeDow) return d; d = addDays(d, -1); }
  return today;
}
// 入金日：締め日から payN日後（days）／payN営業日後（bizdays）。休みなら次の営業日
// week：締め日の payN 日後（火曜締めなら金曜）。締めの翌日〜その日に祝日・年末年始があれば、翌週の月曜（休みなら次の営業日）
export function payDateOf(item, close) {
  if (item.payType === "week") {
    for (let i = 1; i <= (item.payN || 0); i++) {
      const d = addDays(close, i);
      if (holidayName(d) || isYearEnd(d)) return shiftBusiness(addDays(close, (item.payN || 0) + 3), "next");
    }
    return shiftBusiness(addDays(close, item.payN || 0), "next");
  }
  if (item.payType === "bizdays") {
    let d = close;
    for (let i = 0; i < (item.payN || 0); i++) d = shiftBusiness(addDays(d, 1), "next");
    return d;
  }
  return shiftBusiness(addDays(close, item.payN || 0), "next");
}
const upTo = (list, date) => list.filter((v) => !v.deleted && v.date <= date);
// 取引先ごとの残高（基準月の扱いは settle.js の partyBalancesAuto と同じ）
// 基準月の中の日付（例：基準月が11月度で、11/29の締め時点）を聞かれたら、基準月末の内訳から、その日より後の仕訳の分を引き戻して答える
export function balancesByParty(list, no, date) {
  const bm = state.baseMonth, ops = (state.openings || []).filter((o) => o.key === "p" + no && o.partyId);
  if (bm && ops.length && monthIdx(monthOf(date)) <= monthIdx(bm)) {
    const by = {};
    ops.forEach((o) => { by[o.partyId] = (by[o.partyId] || 0) + (o.amount || 0); });
    const after = partyBalances(list.filter((v) => !v.deleted && v.date > date && monthIdx(v.month) <= monthIdx(bm)), no, { baseMonth: null, openings: [] });
    Object.keys(after).forEach((k) => { if (k) by[k] = (by[k] || 0) - after[k]; });
    return by;
  }
  return partyBalancesAuto(upTo(list, date), no);
}
export function balanceOf(list, no, partyId, date) {
  return balancesByParty(list, no, date)[partyId] || 0;
}
// 売掛金を「締めた分（前の週まで・入金待ち）」と「今週の分」に分ける。今週＝date より前の締め日の翌日〜date
export function splitAR(list, item, date) {
  const prevClose = latestClose(item, addDays(date, -1));
  let curClose = date;
  for (let i = 0; i < 7 && dowOf(curClose) !== item.closeDow; i++) curClose = addDays(curClose, 1);
  const ar = accByNo(20);
  const banks = new Set(state.accounts.filter((a) => a.category === "現金・預金" && a.no !== 1).map((a) => a.id));
  let inWeek = 0;
  list.forEach((v) => {
    if (v.deleted || v.partyId !== item.partyId || !(v.date > prevClose && v.date <= date)) return;
    if (v.payKey || (v.lines || []).some((l) => l.side === "debit" && banks.has(l.accId))) return; // 入金の仕訳は、締めた分の回収
    (v.lines || []).forEach((l) => { if (ar && l.accId === ar.id) inWeek += (l.side === "debit" ? 1 : -1) * (l.amount || 0); });
  });
  const total = balanceOf(list, 20, item.partyId, date);
  const current = Math.max(0, Math.min(inWeek, total));
  return { total, current, closed: total - current, prevClose, curClose };
}
// 科目全体の残高（試算表と同じ：取引先が付いていない分も含む）
export function totalBalance(list, no, date) {
  const a = accByNo(no); if (!a) return 0;
  const sign = a.kind === "asset" ? 1 : -1;
  return upTo(list, date).reduce((s, v) => s + (v.lines || []).filter((l) => l.accId === a.id).reduce((x, l) => x + (l.side === "debit" ? 1 : -1) * sign * (l.amount || 0), 0), 0);
}
// 売上額（48 売上の貸方−借方）：今月（月度）と今年。partyId を空にすると全体
export function salesTotals(list, partyId, date) {
  const a = accByNo(48); if (!a) return { month: 0, year: 0 };
  const month = monthOf(date), year = date.slice(0, 4);
  let m = 0, y = 0;
  list.forEach((v) => {
    if (v.deleted || v.date > date || (partyId && v.partyId !== partyId)) return;
    const amt = (v.lines || []).filter((l) => l.accId === a.id).reduce((x, l) => x + (l.side === "credit" ? 1 : -1) * (l.amount || 0), 0);
    if (!amt) return;
    if (v.date.slice(0, 4) === year) y += amt;
    if (v.month === month) m += amt;
  });
  return { month: m, year: y };
}
const partyName = (id) => hk((state.partiesById[id] || {}).name || "（削除された取引先）");

// 入金の予定：取引先ごとに、直近の締め日・入金日・予定額・記帳済みかどうか
export function dueList(list, items, today, skipKeys = []) {
  return items.map((it) => {
    const close = latestClose(it, today);
    const key = `${it.partyId}:${close}`;
    const done = list.some((v) => !v.deleted && v.payKey === key);
    const skipped = skipKeys.includes(key);
    return { item: it, partyId: it.partyId, name: partyName(it.partyId), close, pay: payDateOf(it, close), key, done, skipped, expected: balanceOf(list, 20, it.partyId, close) };
  });
}

// ---------- 仕訳を書き込む ----------
const maxSeq = (list) => list.reduce((m, v) => Math.max(m, Number(v.seq) || 0), 0);
async function writeVoucher({ date, partyId, lines, extra = {} }) {
  const month = monthOf(date);
  const list = month === state.month ? state.vouchers : await fetchMonthVouchers(month);
  const seq = maxSeq(list) + 1;
  const fd = state.fields.find((f) => f.no === 61);
  const id = "v_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const today = ymd(new Date());
  const data = {
    month, seq, date, entryDate: today, late: today > date, fieldId: fd ? fd.id : "", partyId: partyId || "", mark: "",
    lines: lines.map((l) => ({ side: l.side, accId: accByNo(l.no).id, amount: l.amount, tax: l.tax || 0, memo: l.memo || "", tags: [], biz: l.biz || "biz" })),
    src: "sales", ...extra, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  };
  if (isBizExpense(data) && !extra.shoNo) data.shoNo = await newShoNo(month);
  await setDoc(doc(col("vouchers"), id), data, { merge: true });
  state.allVouchers = null;
  await loadVouchers();
  return `${month}-${seq}`;
}
const sumSide = (L, side) => L.filter((l) => l.side === side).reduce((s, l) => s + (l.amount || 0), 0);
const accLabelNo = (no) => { const a = accByNo(no); return a ? `${a.no} ${hk(a.name)}` : String(no); };
function previewOn() { try { return localStorage.getItem("ledger.previewFirst") === "1"; } catch (e) { return false; } }
function setPreviewOn(on) { try { localStorage.setItem("ledger.previewFirst", on ? "1" : "0"); } catch (e) { /* 保存できなくても動く */ } }

// 登録前のプレビュー（modal）：記帳画面と同じ表（伝番・借方・貸方・分野・取引先・摘要・金額）。ok のとき true を返す
function showPreview({ date, partyId, lines }) {
  return new Promise((resolve) => {
    const fd = state.fields.find((f) => f.no === 61);
    const month = monthOf(date);
    const today = ymd(new Date());
    const vo = {
      id: "preview", month, seq: month === state.month ? maxSeq(state.vouchers) + 1 : "自動", date, entryDate: today, late: today > date,
      fieldId: fd ? fd.id : "", partyId: partyId || "", mark: "",
      lines: lines.map((l) => ({ side: l.side, accId: accByNo(l.no).id, amount: l.amount, tax: l.tax || 0, memo: l.memo || "", biz: l.biz || "biz" }))
    };
    const d = sumSide(lines, "debit");
    openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>プレビュー（この内容で登録します）</h2>
      <p class="note">${esc(fmtMD(date))}（${WD[dowOf(date)]}）　借方計 ¥${yen(d)} ／ 貸方計 ¥${yen(d)} ✓</p>
      ${previewTableHtml(vo)}
      <div class="actions"><button type="button" class="sub" id="spv-back">戻って直す</button><button type="button" class="primary" id="spv-ok">この内容で登録</button></div></div>`);
    $("spv-back").addEventListener("click", () => { closeModal(); resolve(false); });
    $("spv-ok").addEventListener("click", () => { closeModal(); resolve(true); });
    $("spv-ok").focus();
  });
}

// ---------- 取引先ごとの残高をそろえる（基準月末の内訳を、売掛金と前受金について登録する） ----------
const monthIdx = (m) => { const [y, mm] = String(m).split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
export function balanceAtBase(list, no) {
  const a = accByNo(no); if (!a) return 0;
  const base = monthIdx(state.baseMonth || "26.11"), sign = a.kind === "asset" ? 1 : -1;
  return list.filter((v) => !v.deleted && monthIdx(v.month) <= base).reduce((s, v) => s + (v.lines || []).filter((l) => l.accId === a.id).reduce((x, l) => x + (l.side === "debit" ? 1 : -1) * sign * (l.amount || 0), 0), 0);
}
function openSetup(list, done) {
  const base = state.baseMonth || "26.11";
  const defs = [{ no: 20, name: "売掛金" }, { no: 39, name: "前受金" }];
  const parties = SET.items.map((i) => i.partyId);
  const sect = defs.map((d) => {
    const target = balanceAtBase(list, d.no);
    const have = (state.openings || []).filter((o) => o.key === "p" + d.no && o.partyId);
    const init = (pid, i) => (have.length ? (have.find((o) => o.partyId === pid) || {}).amount || 0 : i === 0 ? Math.max(target, 0) : 0);
    return { ...d, target, rows: parties.map((pid, i) => ({ pid, amt: init(pid, i) })) };
  });
  openModal(`<div class="dialog" role="dialog" aria-modal="true" style="max-width:600px"><h2>取引先ごとの残高をそろえる</h2>
    <p class="note">基準月（${esc(base)}月度）の終わりに、実際に残っている売掛金と前受金を、取引先ごとに入れます。ここを登録すると、これ以前の仕訳の取引先は数えず、この金額から数え始めます。貸借内訳の「基準月末の内訳を登録」と同じものです。</p>
    ${sect.map((c) => `<h3 style="margin:14px 0 4px">${esc(c.name)}（${esc(base)}月度末の残高 ¥${yen(c.target)}）</h3>
      <table class="tbl" style="min-width:0"><tbody>${c.rows.map((r) => `<tr><td>${esc(partyName(r.pid))}</td><td><input type="text" inputmode="numeric" class="amt" style="width:140px;text-align:right" data-no="${c.no}" data-pid="${esc(r.pid)}" value="${r.amt || 0}"></td></tr>`).join("")}</tbody></table>
      <p class="note" data-rest="${c.no}"></p>`).join("")}
    <p class="note" id="su-msg"></p>
    <div class="actions"><button type="button" class="sub" id="su-cancel">閉じる</button><button type="button" class="primary" id="su-save">保存</button></div></div>`);
  const sums = () => sect.forEach((c) => {
    const t = [...document.querySelectorAll(`#modal input[data-no="${c.no}"]`)].reduce((x, el) => x + (parseAmount(el.value) || 0), 0);
    const rest = c.target - t;
    document.querySelector(`#modal [data-rest="${c.no}"]`).textContent = `入力した合計 ¥${yen(t)}　／　残り ¥${yen(rest)}${rest === 0 ? " ✓" : "（取引先なしのまま残ります）"}`;
  });
  sums();
  $("modal").oninput = sums;
  $("su-cancel").addEventListener("click", () => { $("modal").oninput = null; closeModal(); });
  $("su-save").addEventListener("click", async () => {
    $("su-save").disabled = true; $("su-msg").textContent = "保存中…";
    try {
      const items = [];
      document.querySelectorAll("#modal input[data-no]").forEach((el) => { const amt = parseAmount(el.value) || 0; if (amt) items.push({ key: "p" + el.dataset.no, partyId: el.dataset.pid, label: "", amount: amt }); });
      const all = [...(state.openings || []).filter((o) => o.key !== "p20" && o.key !== "p39"), ...items];
      await setDoc(doc(col("meta"), "openings"), { items: all, baseMonth: state.baseMonth || null, updatedAt: Date.now() });
      state.openings = all;
      $("modal").oninput = null; closeModal(); done();
    } catch (err) { $("su-save").disabled = false; $("su-msg").textContent = "保存に失敗しました：" + (err.code || err.message); }
  });
}

// 売上帳簿の一時保存
let SDRAFTS = null;
async function ensureSalesDrafts() {
  if (SDRAFTS) return;
  try { const snap = await getDoc(doc(col("meta"), "salesDrafts")); SDRAFTS = snap.exists() ? (snap.data().items || []) : []; }
  catch (err) { console.error("[売上帳簿の一時保存]", err); SDRAFTS = []; }
}
async function writeSalesDrafts() { await setDoc(doc(col("meta"), "salesDrafts"), { items: SDRAFTS, updatedAt: serverTimestamp() }); }

// ---------- 画面 ----------
let STAB = "sale";
let PENDING = ""; // お知らせから来たとき、強調する入金のキー
export function presetSalesPay(key) { STAB = "pay"; PENDING = key || ""; }
const TABS = [["sale", "売上を記帳"], ["pay", "売掛金の入金"], ["pre", "前受金の精算"], ["set", "取引先の設定"]];
const tabsHtml = () => `<div class="subtabs">${TABS.map(([k, n]) => `<button type="button" data-st="${k}" class="${STAB === k ? "active" : ""}">${n}</button>`).join("")}</div>`;

export async function renderSales() {
  const host = $("view");
  if (state.accounts.length === 0) { host.innerHTML = `<div class="placeholder">先に「設定」で、科目と分野の初期データを入れてください。</div>`; return; }
  host.innerHTML = `${tabsHtml()}<div id="sb-body"><p class="note">読み込み中…</p></div>`;
  host.querySelectorAll("button[data-st]").forEach((b) => b.addEventListener("click", () => { STAB = b.dataset.st; PENDING = ""; renderSales(); }));
  await loadSalesSettings();
  if (!SET) {
    SET = defaultSettings();
    if (SET.items.length) { try { await writeSettings(); } catch (err) { console.error("[売上帳簿の設定の保存]", err); } }
  }
  const body = $("sb-body");
  if (STAB === "sale") return renderSale(body);
  if (STAB === "pay") return renderPay(body);
  if (STAB === "pre") return renderPre(body);
  return renderSet(body);
}

function noPartyHtml() {
  return `<div class="placeholder">まだ売上の取引先が設定されていません。「取引先の設定」で、Uber や Rocket Now などを追加してください。</div>`;
}

// ----- 売上を記帳 -----
async function renderSale(body) {
  if (!SET.items.length) { body.innerHTML = noPartyHtml(); return; }
  const today = ymd(new Date());
  const opts = SET.items.map((it) => `<option value="${esc(it.partyId)}">${esc(partyName(it.partyId))}</option>`).join("");
  body.innerHTML = `<section class="panel"><h3><span class="bar"></span>売上を記帳</h3>
    <div class="draftbar" id="sb-drafts" hidden></div>
    <div class="sgrid">
      <div class="in"><label>日付</label><input type="date" id="sb-date" value="${esc(today)}"></div>
      <div class="in"><label>取引先</label><select id="sb-party">${opts}</select></div>
      <div class="in"><label>売上額</label><input type="text" inputmode="numeric" id="sb-sales" class="amt" autocomplete="off"></div>
      <div class="in" id="sb-cashwrap"><label>受け取った現金</label><input type="text" inputmode="numeric" id="sb-cash" class="amt" autocomplete="off"></div>
    </div>
    <div id="sb-bal" class="tablewrap" style="margin-top:10px"></div>
    <div class="sbox"><div class="shead"><strong>自動で振り分けた仕訳</strong> <span class="chip" id="sb-pat"></span></div>
      <div class="lcols"><div class="lcol"><h4>借方</h4><div id="sb-d"></div><div class="ltot"><span>借方計</span><b class="num" id="sb-dt">¥0</b></div></div>
      <div class="lcol"><h4>貸方</h4><div id="sb-c"></div><div class="ltot"><span>貸方計</span><b class="num" id="sb-ct">¥0</b></div></div></div>
      <p class="note">金額は、直接直せます（売上額や現金を変えると、振り分けをやり直します）。分野は「61 収入」が入ります。</p></div>
    <div class="vactions"><button type="button" class="primary" id="sb-save">登録</button><button type="button" class="sub" id="sb-preview">プレビュー</button><button type="button" class="sub" id="sb-park" title="入力途中の内容を、あとで続きから入力できるように保存します">一時保存</button>
      <label class="remember"><input type="checkbox" id="sb-pvreq"> 登録の前に、必ずプレビューを見る</label><span class="vmsg" id="sb-msg"></span></div></section>`;
  const q = (id) => $(id);
  q("sb-pvreq").checked = previewOn();
  q("sb-pvreq").addEventListener("change", () => setPreviewOn(q("sb-pvreq").checked));
  let plan = [], bal = { ar: 0, prepaid: 0 }, seqNo = 0, edited = false, allList = [];
  const itemOf = () => SET.items.find((i) => i.partyId === q("sb-party").value) || SET.items[0];
  const msg = (m) => { q("sb-msg").textContent = m || ""; };

  function drawLines() {
    const row = (l, i) => `<div class="ln"><span>${esc(accLabelNo(l.no))}<small>${l.biz === "biz" ? "事業" : "生活"}${l.memo ? "・" + esc(l.memo) : ""}</small></span><input type="text" inputmode="numeric" class="amt" data-i="${i}" value="${l.amount}" aria-label="金額"></div>`;
    q("sb-d").innerHTML = plan.map((l, i) => (l.side === "debit" ? row(l, i) : "")).join("") || `<p class="note">ー</p>`;
    q("sb-c").innerHTML = plan.map((l, i) => (l.side === "credit" ? row(l, i) : "")).join("") || `<p class="note">ー</p>`;
    updTot();
  }
  function updTot() {
    const d = sumSide(plan, "debit"), c = sumSide(plan, "credit");
    q("sb-dt").textContent = "¥" + yen(d); q("sb-ct").textContent = "¥" + yen(c);
    q("sb-dt").style.color = q("sb-ct").style.color = d === c && d > 0 ? "" : "var(--text-danger)";
  }
  function recompute() {
    const it = itemOf();
    q("sb-cashwrap").hidden = it.cash === false;
    const sales = parseAmount(q("sb-sales").value) || 0, cash = it.cash === false ? 0 : parseAmount(q("sb-cash").value) || 0;
    const sp = splitSale({ sales, cash, ar: bal.ar, prepaid: bal.prepaid });
    plan = saleLines(sp, q("sb-date").value || today);
    edited = false;
    q("sb-pat").textContent = sales + cash > 0 ? labelOfSplit(sp) : "売上額と現金を入れてください";
    drawLines();
  }
  async function refreshBal() {
    const my = ++seqNo;
    const list = await loadAllVouchers();
    if (my !== seqNo) return;
    allList = list;
    const pid = q("sb-party").value, date = q("sb-date").value || today;
    const arBy = balancesByParty(list, 20, date), prBy = balancesByParty(list, 39, date);
    bal = { ar: splitAR(list, itemOf(), date).current, prepaid: prBy[pid] || 0 }; // 現金で回収するのは今週の分だけ。前受金は週をまたいで持ち越す
    const known = SET.items.map((i) => i.partyId);
    const rest = (by, no) => totalBalance(list, no, date) - known.reduce((x, k) => x + (by[k] || 0), 0);
    const arRest = rest(arBy, 20), prRest = rest(prBy, 39);
    const splits = SET.items.map((it) => splitAR(list, it, date));
    const sumOf = (k) => splits.reduce((x, s) => x + s[k], 0);
    const sm = (d) => `<div class="note">${d}</div>`;
    const row = (label, closed, ar, pr, st, sel) => `<tr${sel ? ' class="sel"' : ""}><td>${label}</td><td class="amt num">${closed}</td><td class="amt num">${ar}</td><td class="amt num">${yen(pr)}</td><td class="amt num">${st ? yen(st.month) : ""}</td><td class="amt num">${st ? yen(st.year) : ""}</td></tr>`;
    const tot = salesTotals(list, "", date);
    q("sb-bal").innerHTML = `<table class="tbl" style="min-width:0"><thead><tr><th>${esc(fmtMD(date))} 時点</th><th class="amt">締めた分の売掛金<br>（入金待ち）</th><th class="amt">今週の売掛金</th><th class="amt">前受金</th><th class="amt">今月（${esc(monthOf(date))}月度）の売上</th><th class="amt">今年（${esc(date.slice(0, 4))}年）の売上</th></tr></thead><tbody>
      ${SET.items.map((it, i) => {
        const s = splits[i];
        const key = `${it.partyId}:${s.prevClose}`;
        const canPay = s.closed > 0 && s.prevClose === latestClose(it, today) && !list.some((v) => !v.deleted && v.payKey === key);
        const closedCell = yen(s.closed) + (s.closed ? sm(`〜${fmtMD(s.prevClose)}締め／入金 ${fmtMD(payDateOf(it, s.prevClose))}（${WD[dowOf(payDateOf(it, s.prevClose))]}）`) : "") + (canPay ? `<button type="button" class="sub small" data-pay="${esc(key)}">入金を記帳</button>` : "");
        const curCell = yen(s.current) + sm(`${fmtMD(addDays(s.prevClose, 1))}〜${fmtMD(s.curClose)}／入金 ${fmtMD(payDateOf(it, s.curClose))}（${WD[dowOf(payDateOf(it, s.curClose))]}）`);
        return row(esc(partyName(it.partyId)), closedCell, curCell, prBy[it.partyId] || 0, salesTotals(list, it.partyId, date), it.partyId === pid);
      }).join("")}
      ${arRest || prRest ? row(`<span class="note">取引先なし・その他</span>`, yen(arRest), "", prRest, null, false) : ""}
      <tr class="sum"><td><strong>合計</strong></td><td class="amt num"><strong>${yen(sumOf("closed") + arRest)}</strong></td><td class="amt num"><strong>${yen(sumOf("current"))}</strong></td><td class="amt num"><strong>${yen(totalBalance(list, 39, date))}</strong></td><td class="amt num"><strong>${yen(tot.month)}</strong></td><td class="amt num"><strong>${yen(tot.year)}</strong></td></tr></tbody></table>
      ${arRest || prRest ? `<p class="note">「取引先なし・その他」は、取引先が付いていない（または別の取引先の）残高です。試算表の合計と合わせてあります。<button type="button" class="sub" id="sb-setup">取引先ごとの残高をそろえる</button>（基準月末の内訳を、ここで登録できます）</p>` : ""}`;
    q("sb-bal").querySelectorAll("button[data-pay]").forEach((b) => b.addEventListener("click", () => { presetSalesPay(b.dataset.pay); renderSales(); }));
    if (q("sb-setup")) q("sb-setup").addEventListener("click", () => openSetup(list, () => renderSales()));
    recompute();
  }
  ["sb-sales", "sb-cash"].forEach((id) => q(id).addEventListener("input", recompute));
  q("sb-party").addEventListener("change", refreshBal);
  q("sb-date").addEventListener("change", refreshBal);
  body.addEventListener("input", (e) => {
    const t = e.target; if (!t.matches || !t.matches("input[data-i]")) return;
    plan[Number(t.dataset.i)].amount = parseAmount(t.value) || 0; edited = true; updTot();
  });

  function check() {
    const date = q("sb-date").value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { msg("日付を入れてください。"); return null; }
    const lines = plan.filter((l) => l.amount > 0);
    if (!lines.length) { msg("売上額か現金を入れてください。"); return null; }
    const d = sumSide(lines, "debit"), c = sumSide(lines, "credit");
    if (d !== c) { msg(`借方計と貸方計が一致しません（差額 ¥${yen(Math.abs(d - c))}）。`); return null; }
    const tax = (accByNo(48) || {}).tax || 10; // 売上は消費税10%（科目に税率の設定がなくても10%）。小口現金・売掛金などは0（表示は「ー」）
    return { date, lines: lines.map((l) => (l.no === 48 ? { ...l, tax } : l)) };
  }
  async function register(skipPreview) {
    msg("");
    const ck = check(); if (!ck) return;
    const pid = q("sb-party").value;
    if (!skipPreview && q("sb-pvreq").checked) { if (!(await showPreview({ date: ck.date, partyId: pid, lines: ck.lines }))) return; }
    q("sb-save").disabled = true;
    try {
      if (!(await askClosedConfirm([monthOf(ck.date)], q("sb-save").parentElement))) return;
      const label = await writeVoucher({ date: ck.date, partyId: pid, lines: ck.lines });
      q("sb-sales").value = ""; q("sb-cash").value = "";
      await refreshBal();
      msg(`登録しました（${label}）`);
    } catch (err) { msg("登録に失敗しました：" + (err.code || err.message)); }
    finally { q("sb-save").disabled = false; }
  }
  // 一時保存（別の端末でも開ける）
  const drawDrafts = () => {
    const bar = q("sb-drafts"), list = SDRAFTS || [];
    bar.hidden = list.length === 0;
    bar.innerHTML = list.length ? `<strong>一時保存した売上（${list.length}件）</strong>` + list.map((d) => `<span class="dft"><span class="chip">${esc(d.label)}</span><button type="button" class="sub" data-open="${esc(d.id)}">開く</button><button type="button" class="sub" data-del="${esc(d.id)}">削除</button></span>`).join("") : "";
  };
  const snapshot = () => ({ date: q("sb-date").value, partyId: q("sb-party").value, sales: q("sb-sales").value, cash: q("sb-cash").value, amounts: edited ? plan.map((l) => l.amount) : null });
  const isBlank = (x) => !(x.sales || "").trim() && !(x.cash || "").trim();
  const labelOf = (x) => [/^\d{4}-\d{2}-\d{2}$/.test(x.date || "") ? fmtMD(x.date) : "", partyName(x.partyId), parseAmount(x.sales) ? "売上¥" + yen(parseAmount(x.sales)) : "", parseAmount(x.cash) ? "現金¥" + yen(parseAmount(x.cash)) : ""].filter(Boolean).join("　");
  const addDraft = (x) => SDRAFTS.unshift({ id: "sd_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), savedAt: Date.now(), label: labelOf(x), s: x });
  await ensureSalesDrafts(); drawDrafts();
  q("sb-park").addEventListener("click", async () => {
    msg(""); const x = snapshot();
    if (isBlank(x)) return msg("入力がまだ空です。");
    try {
      addDraft(x); await writeSalesDrafts();
      q("sb-sales").value = ""; q("sb-cash").value = ""; recompute(); drawDrafts();
      msg("一時保存しました。上の「一時保存した売上」から続きを開けます。");
    } catch (err) { SDRAFTS.shift(); msg("一時保存に失敗しました：" + (err.code || err.message)); }
  });
  q("sb-drafts").addEventListener("click", async (e) => {
    const ob = e.target.closest("button[data-open]"), db_ = e.target.closest("button[data-del]");
    if (!ob && !db_) return;
    msg("");
    try {
      if (db_) { SDRAFTS = SDRAFTS.filter((d) => d.id !== db_.dataset.del); await writeSalesDrafts(); drawDrafts(); return; }
      const item = SDRAFTS.find((d) => d.id === ob.dataset.open); if (!item) return;
      const cur = snapshot(), parked = !isBlank(cur);
      if (parked) addDraft(cur); // 入力中のものは、消えないように一時保存に回す
      SDRAFTS = SDRAFTS.filter((d) => d.id !== item.id);
      await writeSalesDrafts();
      const x = item.s;
      if (SET.items.some((i) => i.partyId === x.partyId)) q("sb-party").value = x.partyId;
      q("sb-date").value = x.date || today; q("sb-sales").value = x.sales || ""; q("sb-cash").value = x.cash || "";
      await refreshBal();
      if (x.amounts && x.amounts.length === plan.length) { plan.forEach((l, i) => { l.amount = x.amounts[i]; }); edited = true; drawLines(); }
      drawDrafts();
      msg(parked ? "入力中だった内容は、一時保存に回しました。" : "一時保存した売上を開きました。");
    } catch (err) { msg("失敗しました：" + (err.code || err.message)); }
  });
  q("sb-save").addEventListener("click", () => register(false));
  q("sb-preview").addEventListener("click", async () => {
    msg(""); const ck = check(); if (!ck) return;
    if (await showPreview({ date: ck.date, partyId: q("sb-party").value, lines: ck.lines })) register(true);
  });
  [q("sb-sales"), q("sb-cash")].forEach((el) => el.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); register(false); } }));
  await refreshBal();
  q("sb-sales").focus();
}

// ----- 売掛金の入金 -----
const bankAccounts = () => state.accounts.filter((a) => a.kind === "asset" && a.category === "現金・預金").sort((a, b) => a.no - b.no);
const bankOptions = (sel) => bankAccounts().map((a) => `<option value="${a.no}"${a.no === sel ? " selected" : ""}>${esc(a.no + " " + hk(a.name))}</option>`).join("");
const diffOptions = (sel) => state.accounts.filter((a) => a.kind === "expense" || a.kind === "revenue").sort((a, b) => a.no - b.no).map((a) => `<option value="${a.no}"${a.no === sel ? " selected" : ""}>${esc(a.no + " " + hk(a.name))}</option>`).join("");

async function renderPay(body) {
  if (!SET.items.length) { body.innerHTML = noPartyHtml(); return; }
  const today = ymd(new Date());
  const list = await loadAllVouchers();
  const dues = dueList(list, SET.items, today, SET.skipKeys || []);
  body.innerHTML = `<section class="panel"><h3><span class="bar"></span>売掛金の入金</h3>
    <p class="note">締め日の時点の売掛金が、入金予定の金額です。実際の入金額が違うときは、金額を直すと差額の行が入ります。</p>
    <div id="pay-list">${dues.map((d, i) => payCard(d, i)).join("")}</div></section>`;
  dues.forEach((d, i) => wirePay(d, i, list));
}
function payCard(d, i) {
  const it = d.item;
  const head = `<strong>${esc(d.name)}</strong>　締め ${esc(fmtMD(d.close))}（${WD[dowOf(d.close)]}）→ 入金 ${esc(fmtMD(d.pay))}（${WD[dowOf(d.pay)]}）　予定 ¥${yen(d.expected)}`;
  const cls = "pcard" + (PENDING === d.key ? " hi" : "");
  if (d.done) return `<div class="${cls}" data-i="${i}">${head}　<span class="chip" style="background:var(--bg-success)">記帳済み ✓</span></div>`;
  if (d.skipped) return `<div class="${cls}" data-i="${i}">${head}　<span class="chip">今回は記帳しない</span></div>`;
  if (d.expected <= 0) return `<div class="${cls}" data-i="${i}">${head}　<span class="note">売掛金がないので、入金はありません</span></div>`;
  return `<div class="${cls}" data-i="${i}">${head}
    <div class="sgrid" style="margin-top:8px">
      <div class="in"><label>入金日</label><input type="date" data-f="date" value="${esc(d.pay)}"></div>
      <div class="in"><label>実際の入金額</label><input type="text" inputmode="numeric" data-f="amt" class="amt" value="${d.expected}"></div>
      <div class="in"><label>入金先の口座</label><select data-f="bank">${bankOptions(it.bankNo || 11)}</select></div>
      <div class="in" data-f="diffwrap" hidden><label>差額の扱い</label><select data-f="mode"><option value="acc">科目に入れる（手数料など）</option><option value="keep">売掛金に残す（まだ入金されていない分）</option></select><select data-f="diffacc" style="margin-top:4px"></select></div>
    </div>
    <p class="note" data-f="diffnote"></p>
    <div class="vactions"><button type="button" class="primary" data-f="ok">記帳する</button><button type="button" class="sub" data-f="skip">今回は記帳しない</button><span class="vmsg" data-f="msg"></span></div></div>`;
}
function payLines(expected, actual, bankNo, diffNo, date, keep) {
  // keep：実際の入金が予定より少ないとき、差額は売掛金に残す（まだ入金されていない分）
  if (keep && actual < expected) return [{ side: "debit", no: bankNo, amount: actual, biz: "biz", memo: "売掛金回収" }, { side: "credit", no: 20, amount: actual, biz: "biz", memo: "売掛金回収" }];
  const L = [{ side: "debit", no: bankNo, amount: actual, biz: "biz", memo: "売掛金回収" }, { side: "credit", no: 20, amount: expected, biz: "biz", memo: "売掛金回収" }];
  const diff = actual - expected;
  if (diff < 0) L.push({ side: "debit", no: diffNo, amount: -diff, biz: "biz", memo: "入金の差額" });
  if (diff > 0) L.push({ side: "credit", no: diffNo, amount: diff, biz: "biz", memo: "入金の差額" });
  return L;
}
function wirePay(d, i, list) {
  const card = document.querySelector(`#pay-list .pcard[data-i="${i}"]`);
  if (!card) return;
  const f = (k) => card.querySelector(`[data-f="${k}"]`);
  if (!f("ok")) return;
  const upd = () => {
    const actual = parseAmount(f("amt").value) || 0, diff = actual - d.expected;
    f("diffwrap").hidden = diff === 0;
    const keep = diff < 0 && f("mode").value === "keep";
    f("mode").hidden = diff > 0; f("diffacc").hidden = keep;
    if (diff !== 0) {
      const want = diff < 0 ? 75 : 49;
      if (!f("diffacc").innerHTML || Number(f("diffacc").dataset.dir) !== Math.sign(diff)) { f("diffacc").innerHTML = diffOptions(want); f("diffacc").dataset.dir = String(Math.sign(diff)); }
    }
    f("diffnote").textContent = diff === 0 ? "" : keep ? `予定より ¥${yen(-diff)} 少ない入金です。差額は、売掛金に残ります。` : diff < 0 ? `予定より ¥${yen(-diff)} 少ない入金です。差額は、選んだ科目の借方に入ります。` : `予定より ¥${yen(diff)} 多い入金です。差額は、選んだ科目の貸方に入ります。`;
  };
  f("amt").addEventListener("input", upd); f("mode").addEventListener("change", upd);
  f("skip").addEventListener("click", async () => {
    SET.skipKeys = [...(SET.skipKeys || []), d.key];
    try { await writeSettings(); renderSales(); } catch (err) { f("msg").textContent = "失敗しました：" + (err.code || err.message); }
  });
  f("ok").addEventListener("click", async () => {
    f("msg").textContent = "";
    const date = f("date").value, actual = parseAmount(f("amt").value) || 0;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { f("msg").textContent = "入金日を入れてください。"; return; }
    if (!(actual > 0)) { f("msg").textContent = "入金額を入れてください。"; return; }
    const diffNo = Number(f("diffacc").value) || 75;
    const lines = payLines(d.expected, actual, Number(f("bank").value), diffNo, date, f("mode").value === "keep");
    if (previewOn() && !(await showPreview({ date, partyId: d.partyId, lines }))) return;
    f("ok").disabled = true;
    try {
      if (!(await askClosedConfirm([monthOf(date)], f("ok").parentElement))) { f("ok").disabled = false; return; }
      await writeVoucher({ date, partyId: d.partyId, lines, extra: { payKey: d.key } });
      renderSales();
    } catch (err) { f("msg").textContent = "登録に失敗しました：" + (err.code || err.message); f("ok").disabled = false; }
  });
  upd();
}

// ----- 前受金の精算 -----
async function renderPre(body) {
  const today = ymd(new Date());
  const list = await loadAllVouchers();
  const by = balancesByParty(list, 39, today);
  const rows = Object.keys(by).filter((k) => k && by[k] > 0).map((k) => ({ partyId: k, amt: by[k] })).sort((a, b) => b.amt - a.amt);
  body.innerHTML = `<section class="panel"><h3><span class="bar"></span>前受金の精算</h3>
    <p class="note">現金を売上より多く受け取って、前受金が残っている取引先です。次の売上で相殺されるまで残ります。返すときは、ここで精算します（借方 前受金／貸方 預金）。</p>
    ${rows.length ? rows.map((r, i) => `<div class="pcard" data-i="${i}"><strong>${esc(partyName(r.partyId))}</strong>　前受金 ¥${yen(r.amt)}
      <div class="sgrid" style="margin-top:8px"><div class="in"><label>精算日</label><input type="date" data-f="date" value="${esc(today)}"></div>
      <div class="in"><label>精算する金額</label><input type="text" inputmode="numeric" data-f="amt" class="amt" value="${r.amt}"></div>
      <div class="in"><label>預金の口座</label><select data-f="bank">${bankOptions(10)}</select></div></div>
      <div class="vactions"><button type="button" class="primary" data-f="ok">精算する</button><span class="vmsg" data-f="msg"></span></div></div>`).join("") : `<p>前受金が残っている取引先はありません ✓</p>`}</section>`;
  rows.forEach((r, i) => {
    const card = body.querySelector(`.pcard[data-i="${i}"]`);
    const f = (k) => card.querySelector(`[data-f="${k}"]`);
    f("ok").addEventListener("click", async () => {
      f("msg").textContent = "";
      const date = f("date").value, amt = parseAmount(f("amt").value) || 0;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { f("msg").textContent = "精算日を入れてください。"; return; }
      if (!(amt > 0 && amt <= r.amt)) { f("msg").textContent = `金額は、1円以上、前受金の残高（¥${yen(r.amt)}）以下で入れてください。`; return; }
      const lines = [{ side: "debit", no: 39, amount: amt, biz: "biz", memo: "現金受取過剰分精算" }, { side: "credit", no: Number(f("bank").value), amount: amt, biz: "biz", memo: "現金受取過剰分精算" }];
      if (previewOn() && !(await showPreview({ date, partyId: r.partyId, lines }))) return;
      f("ok").disabled = true;
      try {
        if (!(await askClosedConfirm([monthOf(date)], f("ok").parentElement))) { f("ok").disabled = false; return; }
        await writeVoucher({ date, partyId: r.partyId, lines });
        renderSales();
      } catch (err) { f("msg").textContent = "登録に失敗しました：" + (err.code || err.message); f("ok").disabled = false; }
    });
  });
}

// ----- 取引先の設定 -----
async function renderSet(body) {
  const items = SET.items;
  const partyOpts = state.parties.filter((p) => !p.hidden && !items.some((i) => i.partyId === p.id)).sort((a, b) => String(a.name).localeCompare(String(b.name), "ja")).map((p) => `<option value="${esc(p.id)}">${esc(hk(p.name))}</option>`).join("");
  body.innerHTML = `<section class="panel"><h3><span class="bar"></span>取引先の設定（締めと入金）</h3>
    <p class="note">売上の取引先ごとに、締めの曜日と、入金までの日数を決めます。入金日が休みのときは、次の営業日にします。</p>
    <div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>取引先</th><th>締めの曜日</th><th>入金は締めから</th><th>入金先の口座</th><th>現金の受け取り</th><th></th></tr></thead><tbody>
    ${items.map((it, i) => `<tr data-i="${i}"><td>${esc(partyName(it.partyId))}</td>
      <td><select data-f="dow">${DOW_NAME.map((n, d) => `<option value="${d}"${d === it.closeDow ? " selected" : ""}>${n}曜日</option>`).join("")}</select></td>
      <td><input type="text" inputmode="numeric" data-f="n" class="amt" style="width:56px" value="${it.payN}"> <select data-f="type"><option value="days"${it.payType === "days" ? " selected" : ""}>日後</option><option value="bizdays"${it.payType === "bizdays" ? " selected" : ""}>営業日後</option><option value="week"${it.payType === "week" ? " selected" : ""}>日後（祝日があれば翌週月曜）</option></select></td>
      <td><select data-f="bank">${bankOptions(it.bankNo || 11)}</select></td>
      <td><select data-f="cash"><option value="1"${it.cash !== false ? " selected" : ""}>ある</option><option value="0"${it.cash === false ? " selected" : ""}>ない（すべて売掛金）</option></select></td>
      <td><button type="button" class="sub" data-f="del">外す</button></td></tr>`).join("") || `<tr><td colspan="6" class="empty">まだありません</td></tr>`}
    </tbody></table></div>
    <div class="vactions"><select id="st-add">${partyOpts}</select><button type="button" class="sub" id="st-addbtn">取引先を追加</button><button type="button" class="primary" id="st-save">設定を保存</button><span class="vmsg" id="st-msg"></span></div></section>`;
  const msg = (m) => { $("st-msg").textContent = m || ""; };
  const readRows = () => items.forEach((it, i) => {
    const tr = body.querySelector(`tr[data-i="${i}"]`); if (!tr) return;
    const f = (k) => tr.querySelector(`[data-f="${k}"]`);
    it.closeDow = Number(f("dow").value); it.payN = Math.max(0, parseAmount(f("n").value) || 0); it.payType = f("type").value;
    it.bankNo = Number(f("bank").value); it.cash = f("cash").value === "1";
  });
  body.querySelectorAll('[data-f="del"]').forEach((b) => b.addEventListener("click", async () => {
    readRows(); items.splice(Number(b.closest("tr").dataset.i), 1);
    try { await writeSettings(); renderSales(); } catch (err) { msg("失敗しました：" + (err.code || err.message)); }
  }));
  $("st-addbtn").addEventListener("click", async () => {
    const pid = $("st-add").value; if (!pid) return msg("追加できる取引先がありません。");
    readRows(); items.push({ partyId: pid, closeDow: 0, payType: "days", payN: 2, bankNo: 11, cash: true });
    try { await writeSettings(); renderSales(); } catch (err) { msg("失敗しました：" + (err.code || err.message)); }
  });
  $("st-save").addEventListener("click", async () => {
    readRows();
    try { await writeSettings(); msg("保存しました"); } catch (err) { msg("保存に失敗しました：" + (err.code || err.message)); }
  });
}

// ---------- 記帳画面の上の「入金のお知らせ」 ----------
export async function renderSalesBanner(el) {
  if (!el) return;
  el.hidden = true; el.innerHTML = "";
  try {
    const s = await loadSalesSettings();
    if (!s || !s.items || !s.items.length) return;
    const list = await loadAllVouchers();
    const today = ymd(new Date());
    // 見ている月度に関係するものだけ：入金日がその月度のもの、または今月度で入金日を過ぎてまだ記帳していないもの
    const cur = monthOf(today), viewM = state.month;
    const todo = dueList(list, s.items, today, s.skipKeys || []).filter((d) => !d.done && !d.skipped && d.expected > 0)
      .filter((d) => monthOf(d.pay) === viewM || (viewM === cur && d.pay <= today));
    if (!todo.length || !$("view") || !el.isConnected) return;
    el.hidden = false;
    el.className = "bkbanner rcbanner";
    el.innerHTML = `<details open><summary><strong>売掛金の入金</strong>　未記帳 ${todo.length}件</summary>
      <table class="tbl" style="min-width:0;margin-top:6px"><tbody>${todo.map((d, i) => `<tr><td>${esc(d.name)}</td><td class="num">${esc(fmtMD(d.pay))}（${WD[dowOf(d.pay)]}）</td><td class="amt num">¥${yen(d.expected)}</td>
        <td class="sub2">${esc(fmtMD(d.close))}（${WD[dowOf(d.close)]}）の締め時点の売掛金</td><td>${d.pay > today ? "予定" : "入金日です"}</td><td><button type="button" class="sub" data-i="${i}">記帳する</button></td></tr>`).join("")}</tbody></table></details>`;
    el.querySelectorAll("button[data-i]").forEach((b) => b.addEventListener("click", () => {
      presetSalesPay(todo[Number(b.dataset.i)].key);
      const tab = document.querySelector('#nav [data-tab="sales"]'); if (tab) tab.click();
    }));
  } catch (err) { console.error("[入金のお知らせ]", err); }
}
