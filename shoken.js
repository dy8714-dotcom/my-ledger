// 証憑番号：事業の経費の伝票に、月ごとに1から、記載順（seq）で番号を付ける。番号だけを持つ（画像は持たない）。
// 付けた番号は変えない（欠番はそのまま）。削除した伝票・事業でなくなった伝票の番号は「欠番」として証憑一覧に出す。
import { state, col, db, isClosed } from "./state.js?v=0.2I59";
import { $, esc, yen, hk, showError } from "./util.js?v=0.2I59";
import { doc, getDocs, query, where, writeBatch, updateDoc, deleteField, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const NOT_RECEIPT = ["alloc", "monthend", "adjust", "valuation", "depr"]; // 領収書のない（決算の）仕訳
// 事業の経費の伝票か（借方に、事業の印の付いた経費の科目がある）
export function isBizExpense(v) {
  if (!v || v.deleted || v.auto || NOT_RECEIPT.includes(v.kind)) return false;
  return (v.lines || []).some((l) => l.side === "debit" && l.biz === "biz" && (state.accountsById[l.accId] || {}).kind === "expense");
}
const seqOf = (v) => (typeof v.seq === "number" ? v.seq : 0);

// その月度の仕訳を、削除済みも含めて全部取る（番号の欠番を数えるため）
export async function fetchMonthRaw(month) {
  const snap = await getDocs(query(col("vouchers"), where("month", "==", month)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}
// 次に振る番号（削除済みを含めた最大＋1。使い回さない）
export const nextNo = (raw) => raw.reduce((m, v) => Math.max(m, Number(v.shoNo) || 0), 0) + 1;
export async function newShoNo(month) { return nextNo(await fetchMonthRaw(month)); }

// まだ番号のない事業の経費の伝票に、記載順（seq）で続きの番号を振る計画
export function planAssign(raw) {
  let n = nextNo(raw);
  return raw.filter((v) => isBizExpense(v) && !v.shoNo).sort((a, b) => seqOf(a) - seqOf(b)).map((v) => ({ id: v.id, no: n++ }));
}
// 1から振り直す計画（事業の経費の伝票を記載順に1..n。ほかの伝票に残る番号は外す）
export function planRenumber(raw) {
  const live = raw.filter(isBizExpense).sort((a, b) => seqOf(a) - seqOf(b));
  const set = live.map((v, i) => ({ id: v.id, no: i + 1 }));
  const ids = new Set(live.map((v) => v.id));
  const clear = raw.filter((v) => !ids.has(v.id) && v.shoNo).map((v) => v.id);
  return { set, clear };
}

async function commit(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db);
    ops.slice(i, i + 400).forEach(([id, data]) => b.update(doc(col("vouchers"), id), { ...data, updatedAt: serverTimestamp() }));
    await b.commit();
  }
}
export async function assignMissing(month) {
  if (isClosed(month)) throw new Error("この月度は締めてあります。月末の画面で締めを外してから行ってください。");
  const plan = planAssign(await fetchMonthRaw(month));
  await commit(plan.map((p) => [p.id, { shoNo: p.no }]));
  return plan.length;
}
export async function renumberMonth(month) {
  if (isClosed(month)) throw new Error("この月度は締めてあります。月末の画面で締めを外してから行ってください。");
  const { set, clear } = planRenumber(await fetchMonthRaw(month));
  await commit([...set.map((p) => [p.id, { shoNo: p.no, shoKept: deleteField() }]), ...clear.map((id) => [id, { shoNo: deleteField(), shoKept: deleteField() }])]);
  return set.length;
}

// ---------- 証憑一覧（記帳画面の「証憑一覧」チェックで出る） ----------
const accNames = (v, side) => [...new Set((v.lines || []).filter((l) => l.side === side).map((l) => (state.accountsById[l.accId] || {}).name || ""))].join("・");
const memoOf = (v) => [...new Set((v.lines || []).map((l) => (l.memo || "").trim()).filter(Boolean))].join(" ／ ");
let TOKEN = 0, LASTMSG = "";
export async function renderShoView(host, onChange) {
  const my = ++TOKEN, month = state.month;
  host.innerHTML = `<p class="note" style="padding:12px">読み込んでいます…</p>`;
  let raw;
  try { raw = await fetchMonthRaw(month); } catch (err) { host.innerHTML = ""; showError("証憑の読み込みに失敗しました：" + (err.code || err.message)); return; }
  if (my !== TOKEN) return;
  const numbered = raw.filter((v) => v.shoNo).sort((a, b) => a.shoNo - b.shoNo);
  const missing = planAssign(raw).length, live = numbered.filter(isBizExpense), kept = live.filter((v) => v.shoKept).length;
  const closed = isClosed(month);
  const rows = numbered.map((v) => {
    const biz = isBizExpense(v);
    if (!biz) return `<tr class="shoomit"><td class="num">${esc(v.shoNo)}</td><td class="muted">${esc((v.date || "").slice(5).replace("-", "/"))}</td><td colspan="3" class="muted">欠番（${v.deleted ? "削除した伝票" : "事業の経費ではなくなりました"}）</td><td></td></tr>`;
    const amt = (v.lines || []).filter((l) => l.side === "debit").reduce((s, l) => s + l.amount, 0);
    return `<tr><td class="num"><b>${esc(v.shoNo)}</b></td><td>${esc((v.date || "").slice(5).replace("-", "/"))}</td><td>${esc(accNames(v, "debit"))}</td><td>${esc(hk(memoOf(v)))}</td><td class="amt num">${yen(amt)}</td>
      <td style="text-align:center"><input type="checkbox" data-kept="${esc(v.id)}" ${v.shoKept ? "checked" : ""} aria-label="原本を保管した"></td></tr>`;
  }).join("");
  host.innerHTML = `<div class="toolbar" style="padding:8px 12px">
      <b>${esc(month)}月度の証憑</b><span class="note">${live.length}件／原本を保管 ${kept}件／未保管 ${live.length - kept}件</span>
      <button type="button" class="sub" id="sho-assign" ${missing ? "" : "disabled"}>未付番に番号を付ける（${missing}件）</button>
      <button type="button" class="sub" id="sho-renum" title="紙に書いた番号とずれるので、月を締める前の整理にだけ使ってください">この月の番号を振り直す</button>
      <span class="note" id="sho-msg">${esc(LASTMSG)}</span></div>
    <div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>番号</th><th>日付</th><th>科目</th><th>摘要</th><th class="amt">金額</th><th>原本を保管</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="6" class="empty">この月度には、事業の経費の証憑がまだありません。</td></tr>`}</tbody></table></div>
    <p class="note" style="padding:4px 12px">番号は事業の経費の伝票を保存すると自動で付きます（記載順、月ごとに1から）。付けた番号は変わらず、削除した伝票の番号は欠番として残ります。領収書の裏には、月と番号（例：12月 3）を書いてください。</p>`;
  LASTMSG = "";
  const msg = $("sho-msg");
  const run = async (fn) => { try { await fn(); await onChange(); } catch (err) { console.error("[証憑]", err); msg.textContent = err.message || String(err); } };
  host.querySelectorAll("[data-kept]").forEach((c) => c.addEventListener("change", () => run(async () => {
    await updateDoc(doc(col("vouchers"), c.dataset.kept), c.checked ? { shoKept: true, updatedAt: serverTimestamp() } : { shoKept: deleteField(), updatedAt: serverTimestamp() });
  })));
  $("sho-assign").addEventListener("click", () => run(async () => { const n = await assignMissing(month); LASTMSG = `${n}件に番号を付けました。`; }));
  $("sho-renum").addEventListener("click", () => {
    if (closed) { msg.textContent = "この月度は締めてあります。月末の画面で締めを外してから行ってください。"; return; }
    if (!window.confirm(`${month}月度の証憑番号を、1から振り直します。\n\n・領収書の裏にすでに書いた番号とずれます\n・「原本を保管した」のチェックも外れます\n・削除した伝票の欠番もなくなります\n\nよろしいですか？`)) return;
    run(async () => { const n = await renumberMonth(month); LASTMSG = `${n}件を振り直しました。`; });
  });
}

// ---------- 記帳画面の上の「未付番」のお知らせ（案B：勝手に書き込まず、1回のクリックで付ける） ----------
export const SHO_START = "26.12"; // この月度から後だけ知らせる（取り込んだ過去の月度では知らせない）
const mkey = (m) => { const [y, mm] = String(m).split("."); return (+y) * 100 + (+mm); };
export function unnumbered(list) { return (list || []).filter((v) => isBizExpense(v) && !v.shoNo); }
export function renderShoBanner(host, list, month, onChange) {
  if (!host) return;
  const n = mkey(month) >= mkey(SHO_START) ? unnumbered(list).length : 0;
  if (!n) { host.hidden = true; host.innerHTML = ""; return; }
  host.hidden = false;
  host.innerHTML = `<div class="askbox"><p><strong>証憑番号が付いていない事業の経費が${n}件あります。</strong>記帳の順（伝番の順）に、続きの番号を付けます。<button type="button" class="primary small" id="sb-go">番号を付ける（${n}件）</button> <span class="note" id="sb-msg"></span></p></div>`;
  host.querySelector("#sb-go").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try { await assignMissing(month); await onChange(); } catch (err) { e.target.disabled = false; host.querySelector("#sb-msg").textContent = err.message || ("失敗しました：" + (err.code || "")); }
  });
}
