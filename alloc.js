// 按分（手順I12b）：生活の経費のうち事業にあたる分を、科目×月で1件の仕訳（種別：按分）にして移す
import { askPost, sameEntry } from "./confirm.js?v=0.2I73";
import { closeMeta, closePartyId } from "./closemeta.js?v=0.2I73";
import { state, col, db, loadAllVouchers, loadVouchers, fetchMonthVouchers, loadAllocRules, loadParties, isClosed } from "./state.js?v=0.2I73";
import { $, esc, yen, hk, ymd, parseAmount, shiftMonth, openModal, closeModal, showError } from "./util.js?v=0.2I73";
import { doc, setDoc, updateDoc, writeBatch, deleteField, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { previewTableHtml } from "./entry.js?v=0.2I73";

const accByNo = (no) => state.accounts.find((a) => a.no === no);
export const ALLOC_CANDIDATES = [71, 56, 68]; // 通信費・車両費・ソフト・AI利用料
const idxOf = (m) => { const [y, mm] = m.split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
const lastDayOf = (m) => { const [y, mm] = m.split(".").map((x) => parseInt(x, 10)); return `${2000 + y}-${String(mm).padStart(2, "0")}-${String(new Date(2000 + y, mm, 0).getDate()).padStart(2, "0")}`; };
export const allocVid = (no, month) => `alloc-${no}-${month}`;
export const FIRST_MONTH = "26.1";
const rid = () => "ar_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

export const allocAccNos = () => (state.allocAccs || []).map((id) => (state.accountsById[id] || {}).no).filter((n) => n !== undefined);
const partyName = (id) => (id ? ((state.partiesById || {})[id] || {}).name || "（削除された取引先）" : "（取引先なし）");

// ---------- ルール ----------
// その月に有効なルール（科目・取引先・摘要の語が合うもの）。摘要の語ありを優先
export function ruleFor(accId, partyId, memo, month) {
  const act = (state.allocRules || []).filter((r) => r.accId === accId && (r.partyId || "") === (partyId || "") && (!r.from || idxOf(r.from) <= idxOf(month)) && (!r.to || idxOf(r.to) >= idxOf(month)));
  const kw = act.filter((r) => r.keyword && (memo || "").includes(r.keyword));
  return kw[0] || act.find((r) => !r.keyword) || null;
}
export const ratioOf = (rule, month) => {
  if (!rule) return null;
  const o = rule.overrides && rule.overrides[month];
  return o !== undefined && o !== null ? o : rule.ratio;
};

// ---------- 計算 ----------
// その月の、科目ごとの「生活」の明細を、取引先（と摘要の語）ごとにまとめる
export function groupsFor(list, accId, month) {
  const by = new Map();
  list.forEach((v) => {
    if (v.deleted || v.month !== month || v.kind === "alloc") return;
    (v.lines || []).forEach((l) => {
      if (l.accId !== accId || (l.biz === "biz")) return;
      const memo = l.memo || "";
      const rule = ruleFor(accId, v.partyId || "", memo, month);
      const key = (v.partyId || "") + "|" + (rule && rule.keyword ? rule.id : "");
      const g = by.get(key) || { partyId: v.partyId || "", rule: rule && rule.keyword ? rule : null, amount: 0, n: 0 };
      g.amount += (l.side === "debit" ? 1 : -1) * (l.amount || 0); g.n++;
      by.set(key, g);
    });
  });
  const out = [...by.values()].filter((g) => g.amount !== 0);
  out.forEach((g) => {
    const rule = g.rule || ruleFor(accId, g.partyId, "", month);
    const baseRule = g.rule || ((state.allocRules || []).filter((r) => r.accId === accId && (r.partyId || "") === g.partyId && !r.keyword && (!r.from || idxOf(r.from) <= idxOf(month)) && (!r.to || idxOf(r.to) >= idxOf(month)))[0] || null);
    g.rule = baseRule;
    g.ratio = ratioOf(baseRule, month);           // null = 未決定
    g.biz = g.ratio === null ? 0 : Math.round(g.amount * g.ratio / 100);
  });
  return out.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

// 1科目×1か月の按分仕訳の中身。事業にする額がなければ null
export function planAlloc(list, acc, month) {
  const gs = groupsFor(list, acc.id, month);
  const biz = gs.filter((g) => g.biz > 0);
  const total = biz.reduce((s, g) => s + g.biz, 0);
  if (!total) return { lines: null, groups: gs, total: 0, undecided: gs.filter((g) => g.ratio === null) };
  const lines = biz.map((g) => ({ side: "debit", accId: acc.id, amount: g.biz, tax: 0, memo: `${partyName(g.partyId)}${g.rule && g.rule.keyword ? "（" + g.rule.keyword + "）" : ""} ${g.ratio}%（対象額¥${yen(g.amount)}）`, tags: [], biz: "biz" }));
  lines.push({ side: "credit", accId: acc.id, amount: total, tax: 0, memo: `按分 ${acc.name}`, tags: [], biz: "life" });
  return { lines, groups: gs, total, undecided: gs.filter((g) => g.ratio === null) };
}

const sumSide = (L, s) => L.filter((l) => l.side === s).reduce((a, l) => a + l.amount, 0);
// その月度の按分が済んでいるか（月次締め用）。{ ok, todo:[文] }
export function allocStatus(list, month) {
  const todo = [], items = [];
  (state.allocAccs || []).forEach((id) => {
    const acc = state.accountsById[id]; if (!acc || acc.hidden) return;
    const p = planAlloc(list, acc, month), ex = list.find((v) => v.id === allocVid(acc.no, month) && !v.deleted);
    let msg = "";
    if (p.undecided.length) msg = `割合が未決定 ${p.undecided.length}件`;
    else if (p.lines && (!ex || sumSide(ex.lines, "credit") !== p.total)) msg = "仕訳が未作成か、金額が変わっています";
    else if (!p.lines && ex) msg = "不要な按分仕訳が残っています";
    if (!msg) return;
    const label = `${acc.no} ${hk(acc.name)}`;
    todo.push(`${label}（${msg}）`);
    // sig：確認済みにしたあとで中身が変わったら、もう一度出すための目印
    items.push({ accId: id, label, msg, sig: [msg, p.total, p.undecided.reduce((t, g) => t + g.amount, 0), ex ? sumSide(ex.lines, "credit") : 0].join("|") });
  });
  return { ok: todo.length === 0, todo, items };
}

// ---------- ルールの保存 ----------
async function saveRules(rules, extra = {}) {
  const data = { items: rules, accIds: state.allocAccs || [], updatedAt: Date.now(), ...extra };
  await setDoc(doc(col("meta"), "allocRules"), data, { merge: true });
  state.allocRules = rules;
}
const prevM = (m) => shiftMonth(m, -1);
// 割合を決める。scope: "once" = この月だけ／"forever" = 今後ずっと（この月から）。ratio が null なら未決定に戻す
export function applyRatio(rules, { accId, partyId, keyword = "", ratio, scope, month }) {
  const rs = rules.map((r) => ({ ...r, overrides: { ...(r.overrides || {}) } }));
  const same = (r) => r.accId === accId && (r.partyId || "") === (partyId || "") && (r.keyword || "") === keyword;
  const R = rs.find((r) => same(r) && (!r.from || idxOf(r.from) <= idxOf(month)) && (!r.to || idxOf(r.to) >= idxOf(month)));
  if (scope === "once") {
    if (R) { if (ratio === null) delete R.overrides[month]; else R.overrides[month] = ratio; }
    else if (ratio !== null) rs.push({ id: rid(), accId, partyId: partyId || "", keyword, ratio, from: month, to: month, note: "", overrides: {} });
    return rs;
  }
  if (ratio === null) return rs;
  if (R) {
    if (R.from === month || !R.from) { R.ratio = ratio; delete R.overrides[month]; if (!R.from) R.from = ""; }
    else { R.to = prevM(month); rs.push({ id: rid(), accId, partyId: partyId || "", keyword, ratio, from: month, to: null, note: "", overrides: {} }); }
  } else rs.push({ id: rid(), accId, partyId: partyId || "", keyword, ratio, from: month, to: null, note: "", overrides: {} });
  return rs;
}

// ---------- 仕訳の登録 ----------
export async function postAlloc(items, month) {
  return postAllocMany([{ items, month }]);
}
// 複数の月度をまとめて、1回のプレビューで確認して登録する
export async function postAllocMany(groups) {
  // items: [{acc, lines|null, existing}]
  const today = ymd(new Date());
  const fd = state.fields.find((f) => f.no === 68);
  const queue = [], msgs = [], cancels = [];
  for (const { items, month } of groups) {
    const date = lastDayOf(month);
    const cur = month === state.month ? state.vouchers : await fetchMonthVouchers(month);
    let seqBase = Math.max(cur.maxSeqAll || 0, ...cur.map((v) => Number(v.seq) || 0), 0);
    for (const it of items) {
      const ref = doc(col("vouchers"), allocVid(it.acc.no, month));
      if (it.lines && sameEntry(it.existing, it.lines, date)) {
        msgs.push(`${it.acc.no}${hk(it.acc.name)}：登録済みと同じ（そのまま）`);
      } else if (it.lines) {
        const seq = it.existing ? it.existing.seq : ++seqBase;
        const meta = await closeMeta({ kind: "alloc", lines: it.lines }, it.existing);
        queue.push([ref, { month, seq, date, entryDate: today, late: today > date, ...meta, mark: "", kind: "alloc", batchId: `alloc-${month}`, sameReason: "alloc", lines: it.lines, deleted: deleteField(), deletedAt: deleteField(), updatedAt: serverTimestamp(), ...(it.existing ? {} : { createdAt: serverTimestamp() }) }]);
        msgs.push(`${it.acc.no}${hk(it.acc.name)} ¥${yen(sumSide(it.lines, "credit"))}（${month}-${seq}）`);
      } else if (it.existing) {
        queue.push([ref, null]);
        cancels.push(`${month}月度 ${it.acc.no} ${hk(it.acc.name)}の按分`);
        msgs.push(`${it.acc.no}${hk(it.acc.name)}：按分なし（前の仕訳を取り消し）`);
      }
    }
  }
  if (!(await askPost(queue.filter((q) => q[1]).map((q) => q[1]), { cancels }))) return null;
  for (let i = 0; i < queue.length; i += 400) {
    const batch = writeBatch(db);
    queue.slice(i, i + 400).forEach(([ref, data]) => batch.set(ref, data || { deleted: true, deletedAt: Date.now(), updatedAt: serverTimestamp() }, { merge: true }));
    await batch.commit();
  }
  state.allVouchers = null; await loadVouchers();
  return msgs;
}

// ---------- 画面 ----------
const me = () => (state.me = state.me || { month: state.month, date: "" });
export async function renderAlloc(view) {
  const month = me().month;
  view.innerHTML = `<p class="note">読み込み中…</p>`;
  let all;
  try { all = await loadAllVouchers(); } catch (err) { view.innerHTML = ""; showError("読み込みに失敗しました：" + (err.code || err.message)); return; }
  const accs = (state.allocAccs || []).map((id) => state.accountsById[id]).filter((a) => a && !a.hidden);
  const cand = state.accounts.filter((a) => a.kind === "expense" && !a.hidden);
  const plans = accs.map((a) => ({ acc: a, ...planAlloc(all, a, month), existing: all.find((v) => v.id === allocVid(a.no, month) && !v.deleted) || null }));
  let idx = 0;
  const rowsHtml = plans.map((p) => `<h4 style="margin:14px 0 4px">${esc(p.acc.no)} ${esc(hk(p.acc.name))}${p.existing ? ` <span class="chip biz">仕訳あり ${esc(p.existing.month)}-${p.existing.seq}</span>` : ""}</h4>
    <div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>取引先</th><th>摘要の語</th><th class="amt">生活の額</th><th class="amt">事業の割合（%）</th><th>範囲</th><th class="amt">事業にする額</th><th>状態</th></tr></thead><tbody>
    ${p.groups.map((g) => { const i = idx++; return `<tr data-i="${i}" data-acc="${esc(p.acc.id)}" data-party="${esc(g.partyId)}" data-kw="${esc(g.rule && g.rule.keyword ? g.rule.keyword : "")}">
      <td>${esc(hk(partyName(g.partyId)))}</td><td>${g.rule && g.rule.keyword ? esc(g.rule.keyword) : `<button type="button" class="sub" data-split="${i}">語で分ける</button>`}</td>
      <td class="amt num">${yen(g.amount)}</td>
      <td class="amt"><input type="text" inputmode="numeric" data-ratio="${i}" style="width:64px;text-align:right" value="${g.ratio === null ? "" : g.ratio}" placeholder="未決定"></td>
      <td><select data-scope="${i}"><option value="forever">今後ずっと</option><option value="once">この月だけ</option></select></td>
      <td class="amt num" data-biz="${i}">${g.ratio === null ? "" : yen(g.biz)}</td>
      <td>${g.ratio === null ? `<span class="chip late">未決定</span>` : g.ratio === 0 ? `<span class="chip">生活と決定</span>` : `<span class="chip biz">事業 ${g.ratio}%</span>`}</td></tr>`; }).join("") || `<tr><td colspan="7" class="muted">この月度の「生活」の明細はありません。</td></tr>`}
    </tbody></table></div>
    ${p.lines ? `<div style="margin-top:6px"><span class="note">作られる仕訳：</span>${previewTableHtml({ id: "pv" + p.acc.no, month, seq: "自動", date: lastDayOf(month), entryDate: ymd(new Date()), late: false, fieldId: (state.fields.find((f) => f.no === 68) || {}).id || "", partyId: closePartyId({ kind: "alloc", lines: p.lines }), mark: "", lines: p.lines })}</div>` : ""}`).join("");
  view.innerHTML = `
    <div class="monthbar"><button type="button" class="navbtn" id="al-prev" aria-label="前の月度">◀</button><h2>${esc(month)}月度の按分</h2><button type="button" class="navbtn" id="al-next" aria-label="次の月度">▶</button></div>
    <section class="panel"><h3><span class="bar"></span>按分する科目</h3>
      <p class="note">生活と事業が混ざる科目を選びます。割合は、科目の中の取引先ごと（必要なら摘要の語ごと）に決めます。決めていない取引先は「未決定」で、全額が生活のままです。</p>
      <div id="al-cfg" style="display:flex;flex-wrap:wrap;gap:6px 14px;padding:4px 0">${ALLOC_CANDIDATES.map(accByNo).filter(Boolean).map((a) => `<label><input type="checkbox" data-id="${esc(a.id)}" ${(state.allocAccs || []).includes(a.id) ? "checked" : ""}> ${esc(a.no)} ${esc(hk(a.name))}</label>`).join("")}</div>
      <details><summary class="note">ほかの経費科目も選ぶ</summary><div style="display:flex;flex-wrap:wrap;gap:6px 14px;padding:6px 0">${cand.filter((a) => !ALLOC_CANDIDATES.includes(a.no)).map((a) => `<label><input type="checkbox" data-id="${esc(a.id)}" ${(state.allocAccs || []).includes(a.id) ? "checked" : ""}> ${esc(a.no)} ${esc(hk(a.name))}</label>`).join("")}</div></details></section>
    <section class="panel"><h3><span class="bar"></span>取引先ごとの事業の割合</h3>
      ${accs.length ? rowsHtml : `<p class="note">上で、按分する科目を選んでください。</p>`}
      <p class="note" id="al-msg"></p>
      <div class="actions" style="justify-content:flex-start"><button type="button" class="sub" id="al-save">割合を保存</button><button type="button" class="primary" id="al-post">${esc(month)}月度の按分仕訳を作る（作り直す）</button><button type="button" class="sub" id="al-past">${esc(FIRST_MONTH.replace(".", "年") + "月")}からの過去分を一覧で見る</button></div>
      <p class="note">仕訳は科目×月で1件、分野「68」・種別「按分」、月末の日付で入ります。借方（事業）は取引先ごとの行、貸方（生活）は合計1行です。作り直すと上書きされます。</p></section>`;
  $("al-prev").addEventListener("click", () => { me().month = shiftMonth(month, -1); renderAlloc(view); });
  $("al-next").addEventListener("click", () => { me().month = shiftMonth(month, 1); renderAlloc(view); });
  view.querySelectorAll("#al-cfg input, details input").forEach((c) => c.addEventListener("change", async () => {
    const ids = [...view.querySelectorAll("input[data-id]")].filter((x) => x.checked).map((x) => x.dataset.id);
    try { state.allocAccs = ids; await saveRules(state.allocRules || []); renderAlloc(view); } catch (err) { showError("保存に失敗しました：" + (err.code || err.message)); }
  }));
  const msg = (t) => { const m = $("al-msg"); if (m) m.textContent = t; };
  view.querySelectorAll("button[data-split]").forEach((b) => b.addEventListener("click", () => splitDialog(view, b.closest("tr"), month)));
  // 入力しながら、事業にする額を出す
  view.addEventListener("input", (e) => {
    const i = e.target.dataset && e.target.dataset.ratio; if (i === undefined) return;
    const g = plans.flatMap((p) => p.groups)[+i], t = e.target.value.trim(), r = t === "" ? null : Math.min(100, Math.max(0, parseAmount(t)));
    view.querySelector(`[data-biz="${i}"]`).textContent = r === null ? "" : yen(Math.round(g.amount * r / 100));
  });
  const collect = () => [...view.querySelectorAll("tr[data-i]")].map((tr) => {
    const i = tr.dataset.i, t = tr.querySelector(`[data-ratio="${i}"]`).value.trim();
    return { accId: tr.dataset.acc, partyId: tr.dataset.party, keyword: tr.dataset.kw, ratio: t === "" ? null : Math.min(100, Math.max(0, parseAmount(t))), scope: tr.querySelector(`[data-scope="${i}"]`).value };
  });
  const saveAll = async () => {
    let rules = state.allocRules || [];
    const g = plans.flatMap((p) => p.groups);
    const asked = [];
    collect().forEach((c, i) => {
      if (c.ratio === g[i].ratio) return;
      rules = applyRatio(rules, { ...c, month });
      if (c.ratio === 100 && !c.keyword && c.partyId && !(state.partiesById[c.partyId] || {}).bizDefault) asked.push(c.partyId);
    });
    await saveRules(rules);
    for (const pid of [...new Set(asked)]) {
      if (window.confirm(`「${partyName(pid)}」の初期値を「事業」にしますか？\n記帳でこの取引先を選ぶと、事業/生活が自動で「事業」になります。`)) {
        await updateDoc(doc(col("parties"), pid), { bizDefault: "biz" }); await loadParties();
      }
    }
  };
  $("al-save").addEventListener("click", async () => { try { await saveAll(); await renderAlloc(view); const m = $("al-msg"); if (m) m.textContent = "割合を保存しました。"; } catch (err) { msg("保存に失敗しました：" + (err.code || err.message)); } });
  $("al-post").addEventListener("click", async () => {
    try {
      await saveAll();
      const all2 = await loadAllVouchers();
      const items = accs.map((a) => ({ acc: a, ...planAlloc(all2, a, month), existing: all2.find((v) => v.id === allocVid(a.no, month) && !v.deleted) || null })).filter((p) => p.lines || p.existing);
      const und = accs.reduce((s, a) => s + planAlloc(all2, a, month).undecided.length, 0);
      if (!items.length) { msg(und ? `割合が未決定のため、作る仕訳がありません（未決定 ${und}件）。` : "作る仕訳がありません。"); return; }
      if (und && !window.confirm(`割合が未決定の取引先が${und}件あります。未決定は生活のままです。続けますか？`)) return;
      if (isClosed(month) && !window.confirm(`${month}月度は「締め済み」です。ここに仕訳を作ると、締めた時の残高とずれます。続けますか？`)) return;
      const ms = await postAlloc(items, month);
      if (ms === null) return;
      await renderAlloc(view); const m = $("al-msg"); if (m) m.textContent = (ms.every((t) => t.includes("そのまま")) ? "新しく登録するものはありません（同じ内容は、二重に登録しません）。" : "登録しました。") + ms.join("　");
    } catch (err) { console.error("[按分]", err); msg("失敗しました：" + (err.code || err.message)); }
  });
  $("al-past").addEventListener("click", () => pastDialog(view, all));
}

// 取引先の中を、摘要の語で分ける
function splitDialog(view, tr, month) {
  const accId = tr.dataset.acc, partyId = tr.dataset.party;
  openModal(`<div class="dialog" role="dialog" aria-modal="true"><h3>摘要の語で分ける</h3>
    <p class="note">${esc(hk(partyName(partyId)))} の明細のうち、摘要にこの語を含むものだけ、別の割合にします（語ありのルールが優先されます）。</p>
    <div class="vgrid" style="grid-template-columns:1fr 1fr;gap:8px"><div class="in"><label>摘要の語</label><input type="text" id="sp-kw"></div>
    <div class="in"><label>事業の割合（%）</label><input type="text" inputmode="numeric" id="sp-ratio" style="text-align:right"></div>
    <div class="in"><label>範囲</label><select id="sp-scope"><option value="forever">今後ずっと</option><option value="once">この月だけ</option></select></div></div>
    <p class="note" id="sp-msg"></p><div class="actions"><button type="button" class="sub" id="sp-cancel">やめる</button><button type="button" class="primary" id="sp-ok">決める</button></div></div>`);
  $("sp-cancel").addEventListener("click", closeModal);
  $("sp-ok").addEventListener("click", async () => {
    const kw = $("sp-kw").value.trim(), t = $("sp-ratio").value.trim();
    if (!kw) return ($("sp-msg").textContent = "摘要の語を入れてください。");
    if (t === "") return ($("sp-msg").textContent = "割合を入れてください。");
    try { await saveRules(applyRatio(state.allocRules || [], { accId, partyId, keyword: kw, ratio: Math.min(100, Math.max(0, parseAmount(t))), scope: $("sp-scope").value, month })); closeModal(); renderAlloc(view); }
    catch (err) { $("sp-msg").textContent = "保存に失敗しました：" + (err.code || err.message); }
  });
}

// 2026年1月からの過去分：月×取引先の一覧で割合を直してから、まとめて作る
function pastDialog(view, all) {
  const nowM = state.month, accs = (state.allocAccs || []).map((id) => state.accountsById[id]).filter((a) => a && !a.hidden);
  const rows = [];
  for (let m = FIRST_MONTH; idxOf(m) <= idxOf(nowM); m = shiftMonth(m, 1)) {
    accs.forEach((a) => groupsFor(all, a.id, m).forEach((g) => rows.push({ month: m, acc: a, g })));
  }
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true" style="max-width:900px;width:96vw"><h3>過去分の按分（${esc(FIRST_MONTH)}月度〜${esc(nowM)}月度）</h3>
    <p class="note">月×取引先ごとの割合です。月ごとに直せます（直すと、その月だけの割合になります）。空欄は未決定で、生活のままです。「作る」を押すと、割合の入っている月の按分仕訳を作ります。</p>
    <div class="tablewrap" style="max-height:55vh;overflow:auto"><table class="tbl" style="min-width:0"><thead><tr><th>月度</th><th>科目</th><th>取引先</th><th class="amt">生活の額</th><th class="amt">割合（%）</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr><td>${esc(r.month)}</td><td>${esc(r.acc.no)} ${esc(hk(r.acc.name))}</td><td>${esc(hk(partyName(r.g.partyId)))}${r.g.rule && r.g.rule.keyword ? `（${esc(r.g.rule.keyword)}）` : ""}</td><td class="amt num">${yen(r.g.amount)}</td><td class="amt"><input type="text" inputmode="numeric" data-pr="${i}" style="width:64px;text-align:right" value="${r.g.ratio === null ? "" : r.g.ratio}"></td></tr>`).join("") || `<tr><td colspan="5" class="muted">対象の明細はありません。</td></tr>`}
    </tbody></table></div>
    <p class="note" id="pa-msg"></p>
    <div class="actions"><button type="button" class="sub" id="pa-cancel">閉じる</button><button type="button" class="primary" id="pa-ok">割合を保存して、プレビュー</button></div></div>`);
  $("pa-cancel").addEventListener("click", closeModal);
  $("pa-ok").addEventListener("click", async () => {
    try {
      let rules = state.allocRules || [];
      rows.forEach((r, i) => {
        const t = document.querySelector(`[data-pr="${i}"]`).value.trim(), ratio = t === "" ? null : Math.min(100, Math.max(0, parseAmount(t)));
        if (ratio !== r.g.ratio) rules = applyRatio(rules, { accId: r.acc.id, partyId: r.g.partyId, keyword: r.g.rule && r.g.rule.keyword ? r.g.rule.keyword : "", ratio, scope: "once", month: r.month });
      });
      await saveRules(rules);
      const all2 = await loadAllVouchers(), months = [...new Set(rows.map((r) => r.month))];
      if (months.some(isClosed) && !window.confirm("締め済みの月が含まれます。仕訳を作ると、締めた時の残高とずれます。続けますか？")) return;
      let n = 0;
      const groups = [];
      for (const m of months) {
        const items = accs.map((a) => ({ acc: a, ...planAlloc(all2, a, m), existing: all2.find((v) => v.id === allocVid(a.no, m) && !v.deleted) || null })).filter((p) => p.lines || p.existing);
        if (items.length) { groups.push({ items, month: m }); n += items.length; }
      }
      if ((await postAllocMany(groups)) === null) return;
      closeModal(); await renderAlloc(view); const mm = $("al-msg"); if (mm) mm.textContent = `過去分の按分仕訳を${n}件、作りました（作り直しを含む）。`;
    } catch (err) { console.error("[按分 過去分]", err); $("pa-msg").textContent = "失敗しました：" + (err.code || err.message); }
  });
}
