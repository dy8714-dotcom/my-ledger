// 仕訳を作る前の共通プレビュー（手順J62）。分野と取引先を確かめて、直してから登録する
import { state, col, db, loadAllVouchers, loadParties } from "./state.js?v=0.2I72";
import { esc, hk } from "./util.js?v=0.2I72";
import { previewTableHtml } from "./entry.js?v=0.2I72";
import { doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

// 科目・金額・補助科目がすべて同じなら、同じ仕訳
const full = (lines) => (lines || []).map((l) => [l.side, l.accId, l.amount, (l.sub && l.sub.id) || "", l.biz === "biz" ? "b" : ""].join(":")).sort().join("|");
export const sameEntry = (old, lines, date) => !!old && !old.deleted && old.date === date && full(old.lines) === full(lines);
const sig = (v, side) => (v.lines || []).filter((l) => !side || l.side === side).map((l) => l.side[0] + l.accId).sort().join();
// 同じ形の仕訳で、いちばん最近に使った分野・取引先を、初めの値にする
export function fillDefaults(v, history) {
  if (v.fieldId && v.partyId) return;
  const past = (history || []).filter((x) => !x.deleted && x.id !== v.id).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const tests = [(x) => sig(x) === sig(v), (x) => sig(x, "debit") === sig(v, "debit"), (x) => v.kind && x.kind === v.kind];
  ["fieldId", "partyId"].forEach((k) => {
    if (v[k]) return;
    for (const t of tests) { const hit = past.find((x) => x[k] && t(x)); if (hit) { v[k] = hit[k]; return; } }
  });
}

const partyOf = (name) => (state.parties || []).find((p) => p.name === name) || (state.parties || []).find((p) => hk(p.name) === hk(name));
async function newParty(name, fieldId) {
  const id = "pty_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  await setDoc(doc(col("parties"), id), { name, kana: "", fieldIds: fieldId ? [fieldId] : [], spot: false, hidden: false, count: 0, createdAt: serverTimestamp() });
  await loadParties();
  return id;
}

// vouchers：これから登録する仕訳（分野・取引先は、ここで書き換える）。「この内容で登録」なら true
// fixed：分野・取引先を画面で直させない（手入力の記帳）。cancels：取り消される仕訳の説明
export async function askPost(vouchers, { fixed = false, cancels = [], note = "" } = {}) {
  if (!vouchers.length && !cancels.length) return true;
  let twins = [];
  if (!fixed) {
    let history = state.allVouchers;
    if (!history) { try { history = await loadAllVouchers(); } catch (e) { history = []; } }
    vouchers.forEach((v) => fillDefaults(v, history));
    // 同じ日・同じ科目と金額の仕訳が、もうある（別の仕訳として、2回目になる）
    twins = vouchers.map((v) => (history || []).find((x) => x.id !== v.id && sameEntry(x, v.lines, v.date) && (!v.partyId || x.partyId === v.partyId))).filter(Boolean);
  }
  const draft = vouchers.map((v) => ({ fieldId: v.fieldId || "", party: v._partyName || ((state.partiesById || {})[v.partyId] || {}).name || "" }));
  const table = (v, i) => {
    const p = fixed ? null : partyOf(draft[i].party);
    return previewTableHtml({ ...v, id: v.id || "preview" + i, deleted: false, ...(fixed ? {} : { fieldId: draft[i].fieldId, partyId: p ? p.id : "", _partyName: p ? "" : draft[i].party }) });
  };
  const fields = (i) => `<option value="">選んでください</option>` + state.fields.map((f) => `<option value="${esc(f.id)}"${f.id === draft[i].fieldId ? " selected" : ""}>${esc(f.no)} ${esc(hk(f.name))}</option>`).join("");
  const el = document.createElement("div");
  el.id = "postcheck";
  el.innerHTML = `<div class="dialog wide" role="dialog" aria-modal="true"><h2>プレビュー（この内容で登録します）</h2>
    <p class="note">まだ登録していません。${vouchers.length}件${fixed ? "" : "。分野と取引先は、ここで直せます（新しい取引先の名前を打つと、登録するときに追加します）"}</p>
    ${note ? `<div class="note">${note}</div>` : ""}
    ${cancels.length ? `<div class="askbox"><p>次の仕訳は<strong>取り消します</strong>：${cancels.map(esc).join("、")}</p></div>` : ""}
    ${vouchers.map((v, i) => `<div class="pcitem" data-i="${i}">${fixed ? "" : `<div class="pcedit"><label>分野 <select data-pf="${i}">${fields(i)}</select></label><label>取引先 <input type="text" data-pp="${i}" list="pc-parties" value="${esc(draft[i].party)}" autocomplete="off"></label></div>`}<div class="pctable">${table(v, i)}</div></div>`).join("")}
    ${fixed ? "" : `<datalist id="pc-parties">${(state.parties || []).filter((p) => !p.hidden).map((p) => `<option value="${esc(p.name)}"></option>`).join("")}</datalist>`}
    ${twins.length ? `<div class="askbox"><p><strong class="ng">⚠ 同じ内容の仕訳が、もう登録されています（${twins.map((x) => esc(`${x.month}-${x.seq}`)).join("、")}）。</strong>このまま登録すると、2回分になります。</p><label class="pctwin"><input type="checkbox" data-twin> 別の取引なので、もう1件登録する</label></div>` : ""}
    <p class="dlg-error" hidden></p>
    <div class="actions"><button type="button" class="sub" data-pc="back">戻って直す</button><button type="button" class="primary" data-pc="ok">この内容で登録</button></div></div>`;
  document.body.appendChild(el);
  return new Promise((resolve) => {
    let busy = false;
    const done = (r) => { el.remove(); resolve(r); };
    const err = (t) => { const e = el.querySelector(".dlg-error"); e.textContent = t; e.hidden = !t; };
    const redraw = (e) => {
      const d = e.target.dataset || {}, i = d.pf !== undefined ? +d.pf : d.pp !== undefined ? +d.pp : -1;
      if (i < 0) return;
      if (d.pf !== undefined) draft[i].fieldId = e.target.value; else draft[i].party = e.target.value.trim();
      el.querySelector(`.pcitem[data-i="${i}"] .pctable`).innerHTML = table(vouchers[i], i);
      err("");
    };
    el.addEventListener("input", redraw);
    el.addEventListener("change", redraw);
    el.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") done(false); });
    el.querySelector('[data-pc="back"]').addEventListener("click", () => done(false));
    el.querySelector('[data-pc="ok"]').addEventListener("click", async () => {
      if (busy) return;
      const tw = el.querySelector("[data-twin]");
      if (tw && !tw.checked) return err("同じ内容の仕訳があります。本当にもう1件登録するときだけ、上のチェックを入れてください。");
      if (!fixed) {
        const n = draft.findIndex((x) => !x.fieldId || !x.party);
        if (n >= 0) return err(`${n + 1}件目の${draft[n].fieldId ? "取引先" : "分野"}が空欄です。入れてください。`);
        busy = true;
        try {
          for (let i = 0; i < vouchers.length; i++) {
            const p = partyOf(draft[i].party);
            vouchers[i].fieldId = draft[i].fieldId;
            vouchers[i].partyId = p ? p.id : await newParty(draft[i].party, draft[i].fieldId);
          }
        } catch (e) { busy = false; return err("取引先の追加に失敗しました：" + (e.code || e.message)); }
      }
      done(true);
    });
    el.querySelector('[data-pc="ok"]').focus();
  });
}
