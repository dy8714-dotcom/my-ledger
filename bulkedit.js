// 元帳・検索の結果から、選んだ仕訳を「まとめて編集」する
import { state, col, db, loadVouchers, fetchMonthVouchers, isClosed } from "./state.js?v=0.2I73";
import { $, esc, hk, yen, accChip, monthOf, openModal, closeModal, showError } from "./util.js?v=0.2I73";
import { createCombo } from "./combo.js?v=0.2I73";
import { downloadFullBackup } from "./backup.js?v=0.2I73";
import { applyEdits } from "./bulkcore.js?v=0.2I73";
import { isBizExpense, newShoNo } from "./shoken.js?v=0.2I73";
import { doc, writeBatch, serverTimestamp, deleteField } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const isBlank = (a) => a.name.startsWith("（") || a.name === "ー";
const accName = (id) => { const a = state.accountsById[id]; return a ? `${a.no} ${a.name}` : "?"; };
const ptyName = (id) => hk((state.partiesById[id] || {}).name || "（なし）");
const fldName = (id) => { const f = state.fieldsById[id]; return f ? `${f.no} ${hk(f.name)}` : "（なし）"; };
const sideName = { debit: "借方", credit: "貸方" };

export function openBulkEdit(vs, onDone, title = "まとめて編集") {
  // 選んだ仕訳に出てくる科目（借方・貸方別）を数える
  const cnt = new Map();
  vs.forEach((v) => { const seen = new Set(); (v.lines || []).forEach((l) => { const k = l.side + "|" + l.accId; if (!seen.has(k)) { seen.add(k); cnt.set(k, (cnt.get(k) || 0) + 1); } }); });
  const fromOpts = [...cnt.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => { const [s, id] = k.split("|"); return `<option value="${esc(k)}">${sideName[s]}の ${esc(accName(id))}（${n}件）</option>`; }).join("");
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true">
    <h2>${vs.length}件の仕訳を${title}</h2>
    <p class="note">変えたい項目だけ入れてください。空のままの項目は、そのままです。「内容を確認」で、変わる前と後を見てから実行します。</p>
    <div class="bk-grid" style="display:grid;grid-template-columns:150px 1fr;gap:8px 10px;align-items:center">
      <label>日付をすべて</label><div><input type="date" id="bk-date"> <span class="note">（変えないときは空）</span></div>
      <label>科目を付け替える</label>
      <div><select id="bk-from"><option value="">（付け替えない）</option>${fromOpts}</select> → <span id="bk-acc" style="display:inline-block;min-width:260px"></span></div>
      <label>取引先をすべて</label><div id="bk-pty"></div>
      <label>分野をすべて</label><div id="bk-fld"></div>
      <label>摘要</label><div><select id="bk-mm"><option value="replace">すべてこれに置き換える</option><option value="prepend">先頭に付け足す</option><option value="append">末尾に付け足す</option></select> <input type="text" id="bk-memo" size="28" placeholder="（変えないときは空）"></div>
      <label>事業／生活</label><div><select id="bk-biz"><option value="">（変えない）</option><option value="biz">経費・売上の明細をすべて「事業」にする</option><option value="life">経費・売上の明細をすべて「生活」にする</option></select></div>
      <label>税率をすべて</label><div><select id="bk-tax"><option value="">（変えない）</option><option value="0">ー（なし）</option><option value="1">1%</option><option value="8">8%</option><option value="10">10%</option></select></div>
      <label>印をすべて</label><div><select id="bk-mark"><option value="">（変えない）</option><option value="none">印を外す</option><option>☆</option><option>★</option><option>◆</option><option>◇</option></select></div>
    </div>
    <div id="bk-prev" style="margin-top:12px"></div>
    <div class="actions">
      <button type="button" class="sub" id="bk-cancel">やめる</button>
      <button type="button" class="primary" id="bk-check">内容を確認</button>
    </div></div>`);
  const accs = state.accounts.filter((a) => !isBlank(a) && !a.hidden);
  const cAcc = createCombo($("bk-acc"), { getItems: () => accs.map((a) => ({ id: a.id, no: a.no, name: a.name, kana: a.kana || "", count: 0, html: accChip(a) })), labelOf: (id) => accName(id), onChange() {}, onEnter() {} });
  const cPty = createCombo($("bk-pty"), { getItems: () => state.parties.map((p) => ({ id: p.id, no: null, name: p.name, kana: p.kana || "", count: p.count || 0, spot: !!p.spot, html: `<span class="pn">${esc(hk(p.name))}</span>` })), labelOf: ptyName, onChange() {}, onEnter() {} });
  const cFld = createCombo($("bk-fld"), { getItems: () => state.fields.map((f) => ({ id: f.id, no: f.no, name: f.name, kana: "", count: 0, html: `<span class="fd"><b>${esc(f.no)}</b>${esc(hk(f.name))}</span>` })), labelOf: fldName, onChange() {}, onEnter() {} });
  $("bk-cancel").addEventListener("click", closeModal);
  $("bk-check").addEventListener("click", () => {
    const from = $("bk-from").value, to = cAcc.getValue().id;
    if (from && !to) { $("bk-prev").innerHTML = `<p class="warnbadge">付け替える先の科目を選んでください。</p>`; return; }
    const memoText = $("bk-memo").value;
    const edits = {
      accFrom: from ? { side: from.split("|")[0], accId: from.split("|")[1] } : null, accTo: from ? to : null,
      partyId: cPty.getValue().id || null, fieldId: cFld.getValue().id || null,
      memo: memoText ? { mode: $("bk-mm").value, text: memoText } : null, biz: $("bk-biz").value || null,
      date: $("bk-date").value || null, tax: $("bk-tax").value === "" ? null : Number($("bk-tax").value), mark: $("bk-mark").value || null
    };
    if (!edits.accFrom && !edits.partyId && !edits.fieldId && !edits.memo && !edits.biz && !edits.date && edits.tax === null && !edits.mark) { $("bk-prev").innerHTML = `<p class="warnbadge">変える項目が1つも入っていません。</p>`; return; }
    const plan = vs.map((v) => ({ orig: v, ...applyEdits(v, edits, state.accountsById, isClosed) }));
    const ok = plan.filter((p) => !p.skip), skipped = plan.filter((p) => p.skip);
    const extra = (v) => `${edits.date ? " ／ " + v.date : ""}${edits.tax !== null ? " ／ 税率" + ((v.lines[0] || {}).tax || 0) + "%" : ""}${edits.mark ? " ／ 印" + (v.mark || "なし") : ""}`;
    const sum = (v) => `${(v.lines || []).filter((l) => l.side === "debit").map((l) => accName(l.accId)).join("・")} ／ ${ptyName(v.partyId)} ／ ${fldName(v.fieldId)} ／ ${(v.lines.find((l) => l.memo) || {}).memo || ""}`;
    const after = (p) => `${p.v.lines.filter((l) => l.side === "debit").map((l) => accName(l.accId)).join("・")} ／ ${ptyName(p.v.partyId)} ／ ${fldName(p.v.fieldId)} ／ ${(p.v.lines.find((l) => l.memo) || {}).memo || ""}`;
    $("bk-prev").innerHTML = `
      <div class="warnbadge">${ok.length}件が変わります${skipped.length ? `（${skipped.length}件はとばします）` : ""}</div>
      <div style="max-height:260px;overflow:auto;margin-top:6px"><table class="tbl"><thead><tr><th>伝番</th><th>いま（借方科目／取引先／分野／摘要）</th><th>変更後</th><th>変わる項目</th></tr></thead><tbody>
      ${ok.slice(0, 60).map((p) => `<tr><td>${esc(p.orig.month + "-" + p.orig.seq)}</td><td>${esc(sum(p.orig) + extra(p.orig))}</td><td>${esc(after(p) + extra(p.v))}</td><td>${esc(p.changed.join("・"))}</td></tr>`).join("")}
      ${ok.length > 60 ? `<tr><td colspan="4" class="note">ほか ${ok.length - 60}件</td></tr>` : ""}
      </tbody></table></div>
      ${skipped.length ? `<details style="margin-top:6px"><summary class="note">とばす ${skipped.length}件の理由</summary><ul>${skipped.slice(0, 40).map((p) => `<li>${esc(p.orig.month + "-" + p.orig.seq)}：${esc(p.skip)}</li>`).join("")}</ul></details>` : ""}
      <p class="note"><strong>この操作は、選んだ仕訳をまとめて書き換えます。</strong>実行の直前に、全データのバックアップ（JSONファイル）が自動でダウンロードされます。按分や月末の評価替えが済んでいる月は、あとで作り直しが必要になることがあります。</p>
      <p id="bk-msg" class="note"></p>
      <div class="actions"><button type="button" class="primary" id="bk-run"${ok.length ? "" : " disabled"}>バックアップして ${ok.length}件を書き換える</button></div>`;
    const run = $("bk-run");
    if (run) run.addEventListener("click", async () => {
      if (!window.confirm(`${ok.length}件の仕訳をまとめて書き換えます。よろしいですか？`)) return;
      run.disabled = true; $("bk-cancel").disabled = true;
      const m = $("bk-msg");
      try {
        m.textContent = "バックアップを保存しています…";
        await downloadFullBackup("my-ledger-backup-まとめて編集前");
        // 日付を変える分：月度が変わる仕訳は、移る先の月の続きの伝番・証憑番号にする
        const moves = new Map(), next = {};
        for (const p of ok.slice().sort((a, b) => (a.orig.date === b.orig.date ? (a.orig.seq || 0) - (b.orig.seq || 0) : a.orig.date < b.orig.date ? -1 : 1))) {
          if (p.v.date === p.orig.date) continue;
          const month = monthOf(p.v.date);
          const u = { date: p.v.date, late: (p.orig.entryDate || "") > p.v.date };
          if (month !== p.orig.month) {
            if (!next[month]) {
              const list = await fetchMonthVouchers(month);
              next[month] = { seq: Math.max(list.maxSeqAll || 0, list.reduce((x, v) => Math.max(x, v.seq || 0), 0)), sho: (await newShoNo(month)) - 1 };
            }
            u.month = month; u.seq = ++next[month].seq;
            if (isBizExpense({ ...p.orig, lines: p.v.lines })) u.shoNo = ++next[month].sho;
            else if (p.orig.shoNo) u.shoNo = deleteField();
          }
          moves.set(p.orig.id, u);
        }
        for (let i = 0; i < ok.length; i += 400) {
          m.textContent = `書き換えています… ${Math.min(i + 400, ok.length)}／${ok.length}`;
          const batch = writeBatch(db);
          ok.slice(i, i + 400).forEach((p) => { const u = { lines: p.v.lines, updatedAt: serverTimestamp(), ...(moves.get(p.orig.id) || {}) }; if (p.v.partyId !== p.orig.partyId) u.partyId = p.v.partyId; if (p.v.fieldId !== p.orig.fieldId) u.fieldId = p.v.fieldId; if (p.v.mark !== (p.orig.mark || "")) u.mark = p.v.mark; batch.update(doc(col("vouchers"), p.orig.id), u); });
          await batch.commit();
        }
        state.allVouchers = null; await loadVouchers();
        closeModal(); onDone && onDone(ok.length);
      } catch (err) {
        console.error("[まとめて編集]", err);
        m.textContent = "失敗しました：" + (err.code || err.message) + "（途中まで変わっている可能性があります。元帳を開き直して確認してください）";
        $("bk-cancel").disabled = false;
        state.allVouchers = null;
      }
    });
  });
}
