// 設定「取引パターン」：取引先ごとの入力パターンを、一覧・削除・あらかじめ登録できる
import { state, col, loadParties } from "./state.js?v=0.2I71";
import { $, esc, hk } from "./util.js?v=0.2I71";
import { doc, updateDoc, deleteField, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { patternsOf, sortPatterns, describePattern, sigOf } from "./patterns.js?v=0.2I71";

const ui = { open: null, adding: false };

// 取引先のパターンを丸ごと書き換える（記帳欄の×からも使う）
export async function savePatterns(partyId, list) {
  await updateDoc(doc(col("parties"), partyId), { patterns: list.map((x) => ({ sig: x.sig, lines: x.lines, uses: x.uses || 0, last: x.last || "" })), last: deleteField(), updatedAt: serverTimestamp() });
  await loadParties();
}

export function renderPatSettings() {
  const body = $("settings-body");
  const rows = state.parties.filter((p) => !p.hidden).map((p) => ({ p, pats: sortPatterns(patternsOf(p)) }))
    .filter((r) => r.pats.length || ui.open === r.p.id)
    .sort((a, b) => String(a.p.kana || a.p.name).localeCompare(String(b.p.kana || b.p.name), "ja"));
  const accs = state.accounts.filter((a) => !a.hidden).sort((a, b) => a.no - b.no);
  const accOpts = accs.map((a) => `<option value="${esc(a.id)}">${a.no} ${esc(a.name)}</option>`).join("");
  const parties = state.parties.filter((p) => !p.hidden).sort((a, b) => String(a.kana || a.name).localeCompare(String(b.kana || b.name), "ja"));
  body.innerHTML = `<section class="panel"><h3>取引先ごとの入力パターン</h3>
    <p class="note">記帳で「この形を入力パターンとして覚える」にチェックして登録すると、ここに貯まります。記帳欄の取引先を選ぶと、そのパターンのボタンが出て、押すと科目・税率・摘要が入ります。不要なものは「削除」で消せます。</p>
    <div class="toolbar"><button type="button" class="sub" id="ps-addtoggle">${ui.adding ? "追加をやめる" : "＋ パターンをあらかじめ登録する"}</button></div>
    ${ui.adding ? `<div class="panel" id="ps-form"><div class="row">
      <label>取引先<select id="ps-party">${parties.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label>
      <label>借方<select id="ps-d">${accOpts}</select></label>
      <label>貸方<select id="ps-c">${accOpts}</select></label>
      <label>税率<select id="ps-tax"><option value="0">ー</option><option value="10">10%</option><option value="8">8%</option><option value="1">1%</option></select></label>
      <label>摘要（なくても可）<input type="text" id="ps-memo" size="22"></label>
      <button type="button" id="ps-add">登録</button></div>
      <p class="note">借方・貸方が1科目ずつの形を登録できます（複合の形は、記帳で覚えさせてください）。税率は、売上などの科目の側に付きます。</p>
      <p class="note" id="ps-err" style="color:#b00020" hidden></p></div>` : ""}
    ${rows.length ? rows.map(({ p, pats }) => `<div class="patgrp"><strong>${esc(p.name)}</strong>
      ${pats.map((pt, i) => `<div class="patrow"><span>${esc(describePattern(pt))}</span><span class="note">${esc(pt.uses || 0)}回</span>
        <button type="button" class="sub small" data-del="${esc(p.id)}" data-i="${i}">削除</button></div>`).join("")}</div>`).join("")
      : `<p class="note">まだ覚えているパターンはありません。</p>`}
  </section>`;
  $("ps-addtoggle").onclick = () => { ui.adding = !ui.adding; renderPatSettings(); };
  const add = $("ps-add");
  if (add) {
    // 既定：借方=小口現金、貸方=売上 のような初期値は置かず、先頭の科目を選んでおく
    add.onclick = async () => {
      const err = $("ps-err"); err.hidden = true;
      const pid = $("ps-party").value, d = $("ps-d").value, c = $("ps-c").value, tax = parseInt($("ps-tax").value, 10) || 0;
      if (!pid) { err.textContent = "取引先を選んでください。"; err.hidden = false; return; }
      if (d === c) { err.textContent = "借方と貸方が同じ科目です。"; err.hidden = false; return; }
      const da = state.accountsById[d], ca = state.accountsById[c];
      // 税率は収益・費用などの側に付ける（資産・負債の側は「ー」）
      const taxSide = (a) => a && ["revenue", "expense"].includes(a.kind);
      const lines = [{ side: "debit", accId: d, tax: taxSide(da) ? tax : 0, memo: "" }, { side: "credit", accId: c, tax: taxSide(ca) ? tax : 0, memo: "" }];
      const memo = $("ps-memo").value.trim();
      if (memo) lines.forEach((l) => { l.memo = memo; });
      const p = state.partiesById[pid], cur = patternsOf(p), sig = sigOf(lines);
      if (cur.some((x) => x.sig === sig)) { err.textContent = "同じ科目の組み合わせが、すでに登録されています。"; err.hidden = false; return; }
      try { await savePatterns(pid, [...cur, { sig, lines, uses: 0, last: "" }]); ui.adding = false; ui.open = pid; renderPatSettings(); }
      catch (e) { err.textContent = "保存に失敗しました：" + (e.code || e.message); err.hidden = false; }
    };
  }
  body.onclick = async (e) => {
    const b = e.target.closest("[data-del]"); if (!b) return;
    const p = state.partiesById[b.dataset.del]; if (!p) return;
    const cur = sortPatterns(patternsOf(p)); cur.splice(parseInt(b.dataset.i, 10), 1);
    b.disabled = true;
    try { await savePatterns(p.id, cur); } catch (err) { alert("削除に失敗しました：" + (err.code || err.message)); }
    renderPatSettings();
  };
}
