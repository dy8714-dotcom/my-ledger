// 補助科目の保存と、設定の画面（手順J56）
import { state, col } from "./state.js?v=0.2I72";
import { $, esc, hk, showError } from "./util.js?v=0.2I72";
import { setDoc, doc } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { listFor, FOOD_NOS } from "./subcore.js?v=0.2I72";

export async function saveList(no, list) {
  const lists = { ...(state.subLists || {}), [no]: list };
  await setDoc(doc(col("meta"), "subaccounts"), { lists, updatedAt: Date.now() });
  state.subLists = lists;
}

// 名前を足す。同じ名前があればそれを使う（使わないにしていたら戻す）
export async function addSub(no, name, tax = 0) {
  const list = listFor(no).map((s) => ({ ...s }));
  let s = list.find((x) => x.name === name);
  if (s) delete s.hidden;
  else { s = { id: "u" + Date.now().toString(36), name, tax }; list.push(s); }
  await saveList(no, list);
  return s;
}

let curNo = 50;
export function renderSubSettings() {
  const host = $("settings-body");
  const accs = state.accounts.filter((a) => !a.hidden && a.no > 0 && a.name && a.name !== "ー").sort((a, b) => a.no - b.no);
  const list = listFor(curNo), food = FOOD_NOS.includes(curNo);
  const taxSel = (t, attr) => `<select ${attr}><option value="0">指定なし</option><option value="1"${t === 1 ? " selected" : ""}>1%</option><option value="8"${t === 8 ? " selected" : ""}>8%</option><option value="10"${t === 10 ? " selected" : ""}>10%</option></select>`;
  host.innerHTML = `<section class="panel"><h3><span class="bar"></span>補助科目</h3>
    <p class="note">科目の中を、さらに分けて記録するための名前です。「使わない」にすると入力の一覧から消えますが、過去の記録は残ります。</p>
    <p><label>科目 <select id="sb-acc">${accs.map((a) => `<option value="${a.no}"${a.no === curNo ? " selected" : ""}>${a.no} ${esc(hk(a.name))}${listFor(a.no).length ? `（${listFor(a.no).filter((s) => !s.hidden).length}）` : ""}</option>`).join("")}</select></label></p>
    <div class="tablewrap"><table class="tbl mtbl"><thead><tr><th>補助科目</th>${food ? "<th>はじめの税率</th>" : ""}<th>操作</th></tr></thead><tbody>
    ${list.map((s, i) => `<tr data-i="${i}"><td>${esc(s.name)}${s.hidden ? ` <span class="muted">（使わない）</span>` : ""}</td>${food ? `<td>${taxSel(s.tax, "data-tax")}</td>` : ""}<td><button type="button" class="sub" data-op="up">↑</button> <button type="button" class="sub" data-op="down">↓</button> <button type="button" class="sub" data-op="name">名前を変える</button> <button type="button" class="sub" data-op="hide">${s.hidden ? "使う" : "使わない"}</button></td></tr>`).join("") || `<tr><td colspan="3" class="muted">まだありません。</td></tr>`}
    </tbody></table></div>
    <p><input type="text" id="sb-new" placeholder="新しい補助科目の名前"> ${food ? taxSel(8, 'id="sb-tax"') : ""} <button type="button" class="primary" id="sb-add">＋ 追加</button></p></section>`;
  const run = async (fn) => { try { await fn(); renderSubSettings(); } catch (err) { showError("補助科目の保存に失敗しました：" + (err.code || err.message)); } };
  const copy = () => listFor(curNo).map((s) => ({ ...s }));
  $("sb-acc").onchange = (e) => { curNo = Number(e.target.value); renderSubSettings(); };
  $("sb-add").onclick = () => { const n = $("sb-new").value.trim(); if (n) run(() => addSub(curNo, n, $("sb-tax") ? Number($("sb-tax").value) : 0)); };
  host.querySelector("tbody").onclick = (e) => {
    const b = e.target.closest("button[data-op]"); if (!b) return;
    const i = Number(b.closest("tr").dataset.i), l = copy(), op = b.dataset.op;
    if (op === "up" || op === "down") { const j = op === "up" ? i - 1 : i + 1; if (j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; }
    else if (op === "hide") { if (l[i].hidden) delete l[i].hidden; else l[i].hidden = true; }
    else {
      const n = (window.prompt("新しい名前", l[i].name) || "").trim(); if (!n || n === l[i].name) return;
      if (l.some((s) => s.name === n)) return showError("同じ名前があります。");
      l[i].old = [...(l[i].old || []), l[i].name]; l[i].name = n;
    }
    run(() => saveList(curNo, l));
  };
  host.querySelector("tbody").onchange = (e) => {
    if (!e.target.matches("[data-tax]")) return;
    const l = copy(); l[Number(e.target.closest("tr").dataset.i)].tax = Number(e.target.value);
    run(() => saveList(curNo, l));
  };
}
