// 給与外税金支払（自分で納付）：住民税・固定資産税など。税の種類ごとに、年度・期・もとの納期限（月末）を持つ。納めたら記帳する
import { askPost } from "./confirm.js?v=0.2I72";
import { state, col, db, fetchMonthVouchers, loadVouchers, loadParties, loadAllVouchers, isClosed } from "./state.js?v=0.2I72";
import { $, esc, yen, ymd, monthOf, showError, openModal, closeModal } from "./util.js?v=0.2I72";
import { taxSheetHtml, printPages } from "./salprint.js?v=0.2I72";
import { isBizExpense, newShoNo } from "./shoken.js?v=0.2I72";
import { offReason, shiftBusiness } from "./holidays.js?v=0.2I72";
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const pad = (n) => String(n).padStart(2, "0");
const lastDom = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const accByNo = (no) => state.accounts.find((a) => a.no === no);
const rid = () => "tk_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);

// 税の種類。periods: 各期の「もとの納期限（その月の末日）」の月。y=1 は翌年。fyStart=年度の始まりの月
export const DEFAULT_KINDS = [
  { id: "res", name: "住民税", bizPct: 0, fyStart: 6, periods: [{ m: 6, y: 0 }, { m: 8, y: 0 }, { m: 10, y: 0 }, { m: 1, y: 1 }] },
  { id: "fixed", name: "固定資産税", bizPct: 100, fyStart: 4, periods: [{ m: 4, y: 0 }, { m: 7, y: 0 }, { m: 12, y: 0 }, { m: 2, y: 1 }] }
];
// 年度 Y の各期。もとの納期限＝月末。土日祝・年末年始にあたるときは、次の平日（後ろへずらす）。給与の月＝もとの月
export function periodsOfKind(kind, Y) {
  return kind.periods.map((pd, i) => {
    const yy = Y + (pd.m < kind.fyStart ? 1 : 0), base = `${yy}-${pad(pd.m)}-${pad(lastDom(yy, pd.m))}`;
    const why = offReason(base);
    const due = why ? shiftBusiness(base, "next") : base;
    return { n: i + 1, base, due, why, salYm: base.slice(0, 7), note: why ? `（${pd.m}/${lastDom(yy, pd.m)}が${why}にあたるので、次の平日）` : "" };
  });
}
export const periodsOf = (Y) => periodsOfKind(DEFAULT_KINDS[0], Y); // 住民税（これまでの呼び方）
// 年税額を4期に分ける（2期め以降は100円単位、端数は第1期）。期数が4以外のときは均等割り
export function splitTotal(total, k = 4) {
  const t = Math.round(total || 0);
  if (k === 4) { const o = Math.floor(t / 4 / 100) * 100; return [t - o * 3, o, o, o]; }
  const o = Math.floor(t / k / 100) * 100; return [t - o * (k - 1), ...Array(k - 1).fill(o)];
}
export const fiscalYearOf = (date, fyStart = 6) => { const y = parseInt(date.slice(0, 4), 10), m = parseInt(date.slice(5, 7), 10); return m >= fyStart ? y : y - 1; };
export const daysTo = (from, to) => Math.round((Date.UTC(...to.split("-").map((x, i) => (i === 1 ? +x - 1 : +x))) - Date.UTC(...from.split("-").map((x, i) => (i === 1 ? +x - 1 : +x)))) / 86400000);
const fyLabel = (k, Y) => k.fyStart === 1 ? `${Y}年度（${Y}年1月〜12月）` : `${Y}年度（${Y}年${k.fyStart}月〜${Y + 1}年${k.fyStart - 1}月）`;

// 納付の仕訳（1期ごと、またはまとめて）。picks: [{n, amount}]
export function buildTaxVoucher(Y, picks, date, bankId, kind = DEFAULT_KINDS[0]) {
  const tax = accByNo(94), kou = accByNo(77), total = picks.reduce((x, p) => x + p.amount, 0);
  const fld = state.fields.find((f) => f.no === 66);
  const legacy = kind.id === "res", nm = kind.name;
  const pct = Math.max(0, Math.min(100, Number(kind.bizPct) || 0));
  const lines = [];
  picks.forEach((p) => {
    const memo = `${nm} ${Y}年度 第${p.n}期`, biz = kou ? Math.round(p.amount * pct / 100) : 0, life = p.amount - biz;
    if (biz > 0) lines.push({ side: "debit", accId: kou.id, amount: biz, tax: 0, memo, tags: [], biz: "biz" }); // 事業の分：77 租税公課
    if (life > 0) lines.push({ side: "debit", accId: tax.id, amount: life, tax: 0, memo, tags: [], biz: "life" }); // 生活の分：94 税金
  });
  const label = picks.length > 1 ? `${nm} ${Y}年度 第${picks.map((p) => p.n).join("・")}期` : `${nm} ${Y}年度 第${picks[0].n}期`;
  const offs = picks.map((p) => Math.max(0, Math.min(p.amount, Math.round(Number(p.offset) || 0)))), offTotal = offs.reduce((x, y) => x + y, 0);
  // 充当（過誤納金・還付金で払う分）：現金は動かないので、94 税金の貸方で相殺する
  const full = offTotal > 0 && offTotal === total; // 全額充当：口座の行がなく、簡易入力の1つの摘要で出るよう、全部の行を同じ摘要にする
  if (full) lines.forEach((l) => { l.memo = `${label} 過誤納金の充当`; });
  if (offTotal > 0) lines.push({ side: "credit", accId: tax.id, amount: offTotal, tax: 0, memo: `${label} 過誤納金の充当`, tags: [], biz: "life" });
  if (total - offTotal > 0) lines.push({ side: "credit", accId: bankId, amount: total - offTotal, tax: 0, memo: label, tags: [], biz: "life" });
  return {
    id: legacy ? `jtax_${Y}_p${picks.map((p) => p.n).join("")}` : `xtax_${kind.id}_${Y}_p${picks.map((p) => p.n).join("")}`,
    v: { month: monthOf(date), date, fieldId: fld ? fld.id : "", partyId: "", mark: "", batchId: legacy ? `jtax-${Y}` : `xtax-${kind.id}-${Y}`, ...(offTotal > 0 ? { sameReason: "taxoff" } : {}), lines }
  };
}
// 事業に関わる税の科目（77 租税公課）。まだ「（予備）」のままなら、この名前に直す
export async function ensureTaxAccount() {
  const a = accByNo(77);
  if (!a || !String(a.name || "").startsWith("（予備）")) return;
  const patch = { name: "租税公課", kana: "そぜいこうか", category: "経費", note: "事業に関わる税（固定資産税・固定資産取得税など）", biz: "biz" };
  await updateDoc(doc(col("accounts"), a.id), patch);
  Object.assign(a, patch);
}

// ---------- データ ----------
// 住民税は、これまでどおり meta/residentTax（years）。ほかの税と、税の種類の設定は meta/extTax（kinds, data）
let LEG = { years: {} }, EXT = { kinds: null, data: {} }, KID = "res", Y = 0, MSG = "", LOADED = false;
const kinds = () => {
  const ks = EXT.kinds && EXT.kinds.length ? EXT.kinds : DEFAULT_KINDS;
  const out = ks.map((k) => ({ ...k, fyStart: k.id === "fixed" && k.fyStart === 1 ? 4 : k.fyStart, bizPct: k.bizPct === undefined ? (k.id === "fixed" ? 100 : 0) : k.bizPct }));
  DEFAULT_KINDS.forEach((d) => { if (!out.some((k) => k.id === d.id)) out.push({ ...d }); });
  return out;
};
const kindOf = (id) => kinds().find((k) => k.id === id) || kinds()[0];
const bankOptions = (sel) => state.accounts.filter((a) => a.no >= 0 && a.no <= 19 && !a.hidden).map((a) => `<option value="${a.id}"${a.id === sel ? " selected" : ""}>${esc(a.no + " " + a.name)}</option>`).join("");
const blank = (k) => ({ total: 0, periods: k.periods.map((_, i) => ({ n: i + 1, amount: 0, paidDate: "", accId: "", voucherId: "", salYm: "", offset: 0 })) });
function recOf(kid, y, create = true) {
  const k = kindOf(kid);
  const years = kid === "res" ? LEG.years : ((EXT.data[kid] = EXT.data[kid] || {}));
  let r = years[y];
  if (!r) { if (!create) return null; r = years[y] = blank(k); }
  while (r.periods.length < k.periods.length) r.periods.push({ n: r.periods.length + 1, amount: 0, paidDate: "", accId: "", voucherId: "", salYm: "", offset: 0 });
  return r;
}
const yrec = () => recOf(KID, Y);
const saveAll = async (kid) => {
  if (kid === "res") await setDoc(doc(col("meta"), "residentTax"), LEG);
  await setDoc(doc(col("meta"), "extTax"), { kinds: kinds(), data: EXT.data, updatedAt: serverTimestamp() });
};
const save = () => saveAll(KID);
async function loadTaxData() {
  const [a, b] = await Promise.all([getDoc(doc(col("meta"), "residentTax")), getDoc(doc(col("meta"), "extTax"))]);
  LEG = a.exists() ? { years: {}, ...a.data() } : { years: {} };
  if (!LEG.years) LEG.years = {};
  const e = b.exists() ? b.data() : {};
  EXT = { kinds: e.kinds || null, data: e.data || {} };
  LOADED = true;
}

// 給与シミュレーション用：その月（YM＝"2026-12"）の給与から払う税（金額が入っている期）。paid なら納付済み
export async function loadTaxPlan(YM) {
  if (!LOADED) await loadTaxData();
  const out = [];
  kinds().forEach((k) => {
    const y0 = parseInt(YM.slice(0, 4), 10);
    [y0 - 1, y0].forEach((yy) => {
      const years = k.id === "res" ? LEG.years : (EXT.data[k.id] || {});
      const r = years[yy]; if (!r) return;
      periodsOfKind(k, yy).forEach((d) => {
        const p = r.periods[d.n - 1]; if (!p) return;
        const sy = p.salYm || d.salYm;
        const off = Math.max(0, Math.min(Number(p.amount) || 0, Number(p.offset) || 0)), cash = (Number(p.amount) || 0) - off;
        if (sy !== YM || !(cash > 0)) return;
        out.push({ kindId: k.id, kindName: k.name, Y: yy, n: d.n, amount: cash, full: Number(p.amount), offset: off, due: d.due, baseDue: d.base, paid: !!p.voucherId, paidDate: p.paidDate || "", voucherId: p.voucherId || "" });
      });
    });
  });
  return out;
}

export async function renderTax(host) {
  host.innerHTML = `<p class="note">読み込んでいます…</p>`;
  try { await loadTaxData(); await ensureTaxAccount(); }
  catch (err) { host.innerHTML = ""; showError("読み込みに失敗しました：" + (err.code || err.message)); return; }
  if (!kinds().some((k) => k.id === KID)) KID = "res";
  const k = kindOf(KID);
  if (!Y) Y = fiscalYearOf(ymd(new Date()), k.fyStart);
  draw(host);
}

function draw(host) {
  const K = kindOf(KID), R = yrec(), ps = periodsOfKind(K, Y), today = ymd(new Date());
  const defBank = (accByNo(12) || {}).id || "";
  const paid = R.periods.filter((p) => p.voucherId).reduce((x, p) => x + (Number(p.amount) || 0), 0);
  const left = R.periods.filter((p) => !p.voucherId).reduce((x, p) => x + (Number(p.amount) || 0), 0);
  const offAll = R.periods.reduce((x, p) => x + Math.min(Number(p.amount) || 0, Number(p.offset) || 0), 0);
  const offDone = R.periods.filter((p) => p.voucherId).reduce((x, p) => x + Math.min(Number(p.amount) || 0, Number(p.offset) || 0), 0);
  const refund = Number(R.refund) || 0;
  const md = (s) => `${parseInt(s.slice(5, 7), 10)}/${parseInt(s.slice(8, 10), 10)}`;
  const rows = ps.map((d) => {
    const p = R.periods[d.n - 1], done = !!p.voucherId;
    const dt = daysTo(today, d.due);
    const st = done ? `<span class="chip biz">記帳済み</span>` : !(p.amount > 0) ? `<span class="muted">金額なし</span>` : dt < 0 ? `<span class="chip late">期限を${-dt}日過ぎています</span>` : dt <= 14 ? `<span class="chip soon">あと${dt}日</span>` : `<span class="muted">あと${dt}日</span>`;
    return `<tr><td>${done || !(p.amount > 0) ? "" : `<input type="checkbox" data-pick="${d.n}">`}</td><td>第${d.n}期</td><td class="due">${esc(d.due)}<div class="note">${esc(d.note)}</div></td>
      <td class="amt"><input type="text" inputmode="numeric" data-amt="${d.n}" value="${p.amount || ""}" ${done ? "disabled" : ""} style="width:76px;text-align:right"></td>
      <td class="amt"><input type="text" inputmode="numeric" data-off="${d.n}" value="${p.offset || ""}" placeholder="0" ${done ? "disabled" : ""} style="width:68px;text-align:right"></td>
      <td class="amt" data-cash="${d.n}">${p.amount > 0 ? "¥" + yen(Math.max(0, p.amount - Math.min(p.amount, p.offset || 0))) : ""}</td>
      <td><input type="month" data-sal="${d.n}" value="${esc(p.salYm || d.salYm)}" ${done ? "disabled" : ""} style="width:116px"></td>
      <td><input type="date" data-date="${d.n}" value="${esc(done ? p.paidDate : p.paidDate || today)}" ${done ? "disabled" : ""} style="width:128px"></td>
      <td><select data-acc="${d.n}" ${done ? "disabled" : ""} style="max-width:116px">${bankOptions(p.accId || defBank)}</select></td><td class="stc">${st}<div>${done ? `<button type="button" data-undo="${d.n}">取り消す</button>` : p.amount > 0 ? `<button type="button" data-pay="${d.n}">記帳する</button>` : ""}</div></td></tr>`;
  }).join("");
  const kchips = kinds().map((k) => `<button type="button" data-kind="${esc(k.id)}" style="cursor:pointer;padding:4px 14px;border-radius:16px;${k.id === KID ? "background:#2b3a55;color:#fff;border:1px solid #2b3a55" : "background:#fff;color:#2b3a55;border:1px solid #2b3a55"}">${esc(k.name)}</button>`).join(" ");
  host.innerHTML = `<div class="toolbar"><b>税の種類：</b>${kchips} <button type="button" id="rt-newkind">＋追加</button> <button type="button" id="rt-kcfg">この税の設定</button> <button type="button" class="sub" id="rt-print" title="すべての税の種類を上下に並べて、A4横1枚で印刷します（PDFにも保存できます）">まとめて印刷（A4横）</button></div>
  <div class="toolbar"><span class="note">事業の割合：${K.bizPct || 0}％（${K.bizPct ? "その割合の分を 77 租税公課＝事業の経費にします" : "すべて 94 税金＝生活にします"}）</span></div>
  <div class="toolbar"><label>年度 <select id="rt-y">${[Y - 1, Y, Y + 1].map((y) => `<option value="${y}"${y === Y ? " selected" : ""}>${esc(fyLabel(K, y))}</option>`).join("")}</select></label>
    <label>年税額 <input type="text" inputmode="numeric" id="rt-total" value="${R.total || ""}" style="width:110px;text-align:right"></label><button type="button" id="rt-split">${K.periods.length}期に分ける</button>
    <span class="note">通知書の金額を、各期に直接入れてもかまいません</span></div>
  <div class="toolbar"><label>還付金で充当できる総額 <input type="text" inputmode="numeric" id="rt-refund" value="${R.refund || ""}" placeholder="0" style="width:110px;text-align:right"></label>
    <span class="note">充当済み ¥${yen(offDone)}／入力中を含む ¥${yen(offAll)}／<b${refund && offAll > refund ? ' style="color:#b00020"' : ""}>残り ¥${yen(refund - offAll)}</b>${refund && offAll > refund ? "（充当が総額を超えています）" : ""}</span></div>
  <div class="tablewrap rtwrap"><table class="tbl rtt" style="min-width:0"><thead><tr><th></th><th>期</th><th>納期限（実際）</th><th class="amt">納付額（総額）</th><th class="amt">うち充当</th><th class="amt">口座から</th><th>給与の月</th><th>納付日</th><th>払った口座</th><th>状態</th></tr></thead><tbody>${rows}</tbody></table></div>
  <div class="toolbar" style="justify-content:space-between"><span>納付済み ¥${yen(paid)}（うち充当 ¥${yen(offDone)}）　／　残り ¥${yen(left)}</span><button type="button" id="rt-bulk">チェックした期をまとめて記帳</button></div>
  <p class="note">「もとの納期限」は月末で固定です。土日祝・年末年始にあたるときは、「納期限（実際）」を次の平日（後ろ）にしてあります（もとの日は、日付の下に小さく出ます）（市の通知書と違うときは、納付日の欄は自由に入れられます）。「給与の月」は、給与シミュレーションのその月の「渡す元から払うもの」に、この期が並ぶ月です（初期値はもとの納期限の月）。まとめて払うときは、期にチェックを付けて「まとめて記帳」を押します（納付日と口座は、いちばん上にチェックした期のものです）。事業の割合が0％でない税は、その割合の分を「77 租税公課」（事業の経費）、残りを「94 税金」（生活）にして記帳します。</p>
  <p class="note" id="rt-msg">${esc(MSG)}</p>`;
  host.querySelectorAll("[data-kind]").forEach((b) => b.addEventListener("click", () => { KID = b.dataset.kind; Y = fiscalYearOf(ymd(new Date()), kindOf(KID).fyStart); MSG = ""; draw(host); }));
  $("rt-kcfg").addEventListener("click", () => kindForm(host, KID));
  $("rt-print").addEventListener("click", printAllTax);
  $("rt-newkind").addEventListener("click", () => kindForm(host, ""));
  $("rt-y").addEventListener("change", (e) => { Y = parseInt(e.target.value, 10); MSG = ""; draw(host); });
  const total = $("rt-total");
  total.addEventListener("change", async () => { R.total = parseN(total.value); await save(); });
  $("rt-split").addEventListener("click", async () => {
    if (R.periods.some((p) => p.voucherId)) { MSG = "記帳済みの期があるので、分け直せません。各期の金額を直接直してください。"; draw(host); return; }
    R.total = parseN(total.value); splitTotal(R.total, K.periods.length).forEach((a, i) => { R.periods[i].amount = a; });
    await save(); MSG = ""; draw(host);
  });
  host.querySelectorAll("[data-amt]").forEach((i) => i.addEventListener("change", async () => { const p = R.periods[+i.dataset.amt - 1]; p.amount = parseN(i.value); if ((p.offset || 0) > p.amount) p.offset = p.amount; await save(); draw(host); }));
  $("rt-refund").addEventListener("change", async (e) => { R.refund = parseN(e.target.value); await save(); draw(host); });
  host.querySelectorAll("[data-off]").forEach((i) => i.addEventListener("change", async () => { const n = +i.dataset.off, p = R.periods[n - 1]; p.offset = Math.max(0, Math.min(Number(p.amount) || 0, parseN(i.value))); await save(); draw(host); }));
  host.querySelectorAll("[data-sal]").forEach((i) => i.addEventListener("change", async () => { const n = +i.dataset.sal, d = ps[n - 1]; R.periods[n - 1].salYm = i.value && i.value !== d.salYm ? i.value : ""; await save(); draw(host); }));
  host.querySelectorAll("[data-pay]").forEach((b) => b.addEventListener("click", () => pay(host, [+b.dataset.pay], +b.dataset.pay)));
  $("rt-bulk").addEventListener("click", () => {
    const ns = [...host.querySelectorAll("[data-pick]")].filter((c) => c.checked).map((c) => +c.dataset.pick);
    if (!ns.length) { $("rt-msg").textContent = "まとめて払う期にチェックを付けてください。"; return; }
    pay(host, ns, ns[0]);
  });
  host.querySelectorAll("[data-undo]").forEach((b) => b.addEventListener("click", () => undo(host, +b.dataset.undo)));
}
const parseN = (s) => { const n = Number(String(s).replace(/[,，\s¥円]/g, "")); return Number.isFinite(n) ? Math.round(n) : 0; };

// 税の種類の設定（名前・年度の始まり・各期のもとの納期限の月）。id が空なら新しく作る
function kindForm(host, id) {
  const base = id ? kindOf(id) : { id: "", name: "", bizPct: 100, fyStart: 4, periods: [{ m: 4, y: 0 }, { m: 7, y: 0 }, { m: 12, y: 0 }, { m: 2, y: 1 }] };
  const K = { ...base, periods: base.periods.map((p) => ({ ...p })) };
  const mopt = (v) => Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}"${i + 1 === v ? " selected" : ""}>${i + 1}月</option>`).join("");
  const drawF = () => {
    openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>${id ? "税の設定" : "税の種類を追加"}</h2>
      <label>名前 <input type="text" id="kf-name" value="${esc(K.name)}" placeholder="例：自動車税" size="20"></label>
      <label style="margin-left:12px">事業の割合 <input type="text" inputmode="numeric" id="kf-pct" value="${K.bizPct || 0}" size="3" style="text-align:right">％</label>
      <label style="margin-left:12px">年度の始まり <select id="kf-fy">${mopt(K.fyStart)}</select></label>
      <table class="tbl" style="min-width:0;margin-top:8px"><thead><tr><th>期</th><th>もとの納期限（その月の末日）</th><th>年度の中では</th><th></th></tr></thead><tbody>
      ${K.periods.map((p, i) => `<tr><td>第${i + 1}期</td><td><select data-pm="${i}">${mopt(p.m)}</select></td><td class="note">${p.m < K.fyStart ? "翌年" : "同じ年"}</td><td><button type="button" data-pd="${i}">削除</button></td></tr>`).join("")}</tbody></table>
      <button type="button" class="sub" id="kf-add">期を追加</button>
      <p class="note">事業の割合：記帳するとき、その割合の分を「77 租税公課（事業の経費）」、残りを「94 税金（生活）」にします（住民税のような個人の税は0％）。年度の始まりの月より前の月は、自動で翌年になります（例：年度が6月はじまりなら、1月は翌年の1月）。土日祝・年末年始にあたる日は、実際の納期限が次の平日になります。記帳済みの期がある年度は、期を減らさないでください。</p>
      <p id="kf-msg" class="note"></p>
      <div class="actions">${id && !DEFAULT_KINDS.some((d) => d.id === id) ? `<button type="button" class="sub" id="kf-del">この税を消す</button>` : ""}<button type="button" class="sub" id="kf-x">閉じる</button><button type="button" class="primary" id="kf-ok">保存</button></div></div>`);
    const grab = () => {
      K.name = $("kf-name").value; K.fyStart = +$("kf-fy").value; K.bizPct = Math.max(0, Math.min(100, parseN($("kf-pct").value)));
      document.querySelectorAll("[data-pm]").forEach((s) => { K.periods[+s.dataset.pm].m = +s.value; });
    };
    $("kf-x").addEventListener("click", closeModal);
    $("kf-fy").addEventListener("change", () => { grab(); drawF(); });
    document.querySelectorAll("[data-pm]").forEach((s) => s.addEventListener("change", () => { grab(); drawF(); }));
    $("kf-add").addEventListener("click", () => { grab(); K.periods.push({ m: Math.max(1, Math.min(12, K.fyStart)), y: 0 }); drawF(); });
    document.querySelectorAll("[data-pd]").forEach((b) => b.addEventListener("click", () => { grab(); if (K.periods.length > 1) K.periods.splice(+b.dataset.pd, 1); drawF(); }));
    const del = $("kf-del");
    if (del) del.addEventListener("click", async () => {
      if (!window.confirm(`「${K.name}」を消します。記帳した仕訳は残ります。よろしいですか？`)) return;
      EXT.kinds = kinds().filter((k) => k.id !== id); delete EXT.data[id]; KID = "res";
      try { await saveAll("x"); closeModal(); draw(host); } catch (err) { $("kf-msg").textContent = "保存できませんでした：" + (err.code || err.message); }
    });
    $("kf-ok").addEventListener("click", async () => {
      grab();
      if (!K.name.trim()) { $("kf-msg").textContent = "名前を入れてください。"; return; }
      const next = { ...K, name: K.name.trim(), id: id || rid() };
      const list = kinds();
      EXT.kinds = id ? list.map((k) => (k.id === id ? next : k)) : [...list, next];
      KID = next.id;
      try { await saveAll(KID); closeModal(); Y = fiscalYearOf(ymd(new Date()), next.fyStart); draw(host); } catch (err) { $("kf-msg").textContent = "保存できませんでした：" + (err.code || err.message); }
    });
  };
  drawF();
}

// 印刷（控え）：いま見ている年度の、すべての税の種類を上下に並べて、A4横1枚に
export function taxPrintData(Yr = Y) {
  const today = ymd(new Date()), nmAcc = (id) => { const a = state.accountsById[id]; return a ? a.no + " " + a.name : ""; };
  const ks = kinds().map((K) => {
    const R = recOf(K.id, Yr, false) || blank(K), ps = periodsOfKind(K, Yr);
    const paid = R.periods.filter((p) => p.voucherId).reduce((x, p) => x + (Number(p.amount) || 0), 0);
    const left = R.periods.filter((p) => !p.voucherId).reduce((x, p) => x + (Number(p.amount) || 0), 0);
    const offAll = R.periods.reduce((x, p) => x + Math.min(Number(p.amount) || 0, Number(p.offset) || 0), 0);
    const offDone = R.periods.filter((p) => p.voucherId).reduce((x, p) => x + Math.min(Number(p.amount) || 0, Number(p.offset) || 0), 0);
    const refund = Number(R.refund) || 0, tot = R.periods.reduce((x, p) => x + (Number(p.amount) || 0), 0);
    const head = `${fyLabel(K, Yr)}　事業の割合 ${K.bizPct || 0}%　年税額 ¥${yen(R.total || tot)}${refund ? `　還付金で充当できる総額 ¥${yen(refund)}（残り ¥${yen(refund - offAll)}）` : ""}　納付済み ¥${yen(paid)}${offDone ? `（うち充当 ¥${yen(offDone)}）` : ""}／残り ¥${yen(left)}`;
    return { name: K.name, head, rows: ps.map((d) => { const p = R.periods[d.n - 1], amount = Number(p.amount) || 0, off = Math.max(0, Math.min(amount, Number(p.offset) || 0));
      return { n: d.n, due: d.due, note: d.note ? d.note.replace(/^（|）$/g, "") : "", amount, offset: off, cash: amount - off, sal: (p.salYm || d.salYm).replace(/^(\d{4})-(\d{2})$/, (m0, y, m) => `${y}年${+m}月`),
        paid: p.voucherId ? (p.paidDate || "").replace(/-/g, "/") : "", acc: p.voucherId && p.accId ? nmAcc(p.accId) : "", status: p.voucherId ? "記帳済み" : amount > 0 ? "未納" : "" }; }) };
  });
  return { title: `給与外税金の納付　${Yr}年度`, left: "住民税・固定資産税など、自分で納める税の控え", kinds: ks, today,
    note: "もとの納期限は月末で固定。土日祝・年末年始にあたるときは、「納期限（実際）」を次の平日にしています。「給与の月」は、給与シミュレーションの「渡す元から払うもの」に、その期が並ぶ月です。事業の割合が0%でない税は、その割合の分を「77 租税公課」（事業の経費）、残りを「94 税金」（生活）にして記帳します。「うち充当」は、還付金・過誤納金で払った分で、口座からは出ません。" };
}
function printAllTax() { printPages([taxSheetHtml(taxPrintData())], "landscape"); }

// 取引先（税の名前そのもの：「住民税」「固定資産税」）。なければ作る
async function ensureTaxParty(name) {
  const f = (state.parties || []).find((p) => p.name === name);
  if (f) return f.id;
  const id = "pty_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), fld = state.fields.find((x) => x.no === 66);
  await setDoc(doc(col("parties"), id), { name, kana: "", fieldIds: fld ? [fld.id] : [], spot: false, hidden: false, count: 0, createdAt: serverTimestamp() });
  await loadParties();
  return id;
}

async function pay(host, ns, lead) {
  const K = kindOf(KID), R = yrec(), msg = $("rt-msg");
  const date = host.querySelector(`[data-date="${lead}"]`).value, accId = host.querySelector(`[data-acc="${lead}"]`).value;
  const picks = ns.map((n) => { const amount = parseN(host.querySelector(`[data-amt="${n}"]`).value); return { n, amount, offset: Math.max(0, Math.min(amount, parseN(host.querySelector(`[data-off="${n}"]`).value))) }; }).filter((p) => p.amount > 0);
  if (!date) { msg.textContent = "納付日を入れてください。"; return; }
  if (!picks.length) { msg.textContent = "納付額を入れてください。"; return; }
  const cashTotal = picks.reduce((x, p) => x + p.amount - p.offset, 0);
  if (cashTotal > 0 && !accId) { msg.textContent = "口座から払う額があるので、払った口座を選んでください。"; return; }
  if (isClosed(monthOf(date))) { msg.textContent = `${monthOf(date)}は締めてあります。月末の画面で締めを外してから記帳してください。`; return; }
  const { id, v } = buildTaxVoucher(Y, picks, date, accId, K);
  const nm = (l) => { const a = state.accountsById[l.accId]; return a ? a.no + " " + a.name : ""; };
  const side = (sd) => v.lines.filter((l) => l.side === sd).map((l) => `<div>${esc(nm(l))}　<b>¥${yen(l.amount)}</b><div class="note">${esc(l.memo || "")}</div></div>`).join("");
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h2>納付を記帳（${esc(K.name)}）</h2>
    <p class="note">${esc(date)}　取引先：${esc(K.name)}　分野：66 税金・社会保険　${picks.map((p) => "第" + p.n + "期").join("・")}　総額 ¥${yen(picks.reduce((x, p) => x + p.amount, 0))}${cashTotal < picks.reduce((x, p) => x + p.amount, 0) ? `　うち充当 ¥${yen(picks.reduce((x, p) => x + p.offset, 0))}（現金は動きません）` : ""}</p>
    <table class="tbl" style="min-width:0"><thead><tr><th>借方</th><th>貸方</th></tr></thead><tbody><tr><td>${side("debit")}</td><td>${side("credit")}</td></tr></tbody></table>
    <p id="tx-msg" class="note"></p>
    <div class="actions"><button type="button" class="sub" id="tx-x">閉じる</button><button type="button" class="primary" id="tx-ok">プレビュー</button></div></div>`);
  $("tx-x").addEventListener("click", closeModal);
  $("tx-ok").addEventListener("click", async () => {
    try {
      $("tx-ok").disabled = true;
      v.partyId = await ensureTaxParty(K.name);
      if (!(await askPost([v]))) { $("tx-ok").disabled = false; return; }
      const list = await fetchMonthVouchers(v.month);
      const today = ymd(new Date());
      const shoNo = isBizExpense(v) ? await newShoNo(v.month) : 0;
      await setDoc(doc(col("vouchers"), id), { ...v, ...(shoNo ? { shoNo } : {}), seq: Math.max(list.maxSeqAll || 0, ...list.map((x) => x.seq || 0)) + 1, entryDate: today, late: today > date, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      picks.forEach((p) => { const r = R.periods[p.n - 1]; r.amount = p.amount; r.offset = p.offset; r.paidDate = date; r.accId = cashTotal > 0 ? accId : ""; r.voucherId = id; });
      await save();
      state.allVouchers = null; await loadVouchers();
      closeModal();
      MSG = `記帳しました（${K.name}・${date}・${picks.map((p) => "第" + p.n + "期").join("・")}・総額¥${yen(picks.reduce((x, p) => x + p.amount, 0))}${picks.some((p) => p.offset) ? `（充当¥${yen(picks.reduce((x, p) => x + p.offset, 0))}・口座から¥${yen(cashTotal)}）` : ""}）。`;
      draw(host);
    } catch (err) { console.error("[給与外税金]", err); $("tx-ok").disabled = false; showError("記帳に失敗しました：" + (err.code || err.message)); }
  });
}

async function undo(host, n) {
  const R = yrec(), p = R.periods[n - 1];
  const same = R.periods.filter((q) => q.voucherId === p.voucherId);
  if (!window.confirm(`${same.length > 1 ? "まとめて記帳した" + same.map((q) => "第" + q.n + "期").join("・") + "を" : "第" + n + "期の記帳を"}取り消します。よろしいですか？（記帳画面のごみ箱に入ります）`)) return;
  try {
    await updateDoc(doc(col("vouchers"), p.voucherId), { deleted: true, deletedAt: Date.now(), updatedAt: serverTimestamp() });
    same.forEach((q) => { q.voucherId = ""; q.paidDate = ""; });
    await save(); state.allVouchers = null; await loadVouchers();
    MSG = "取り消しました。"; draw(host);
  } catch (err) { console.error("[給与外税金]", err); showError("取り消しに失敗しました：" + (err.code || err.message)); }
}
