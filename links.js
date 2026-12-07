// 口座リンク：現金・預金の各口座に、ネットバンキング（Web）とアプリへのリンクを登録して、選んで開く
// 保存先 meta/links = { items: { 科目ID: { web, app } }, shown: [科目ID…], free: [{name, web, group}] }。URLだけを保存します（口座番号・暗証番号は入れない）
import { state, col } from "./state.js?v=0.2I31";
import { esc, hk, openModal, closeModal, showError } from "./util.js?v=0.2I31";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const isBlank = (a) => a.name.startsWith("（") || a.name === "ー";
import { cleanUrl, okWeb, okApp, toRows, fromRows, groupFree } from "./linkscore.js?v=0.2I31";
export { cleanUrl, okWeb, okApp };

export async function loadLinks() {
  const s = await getDoc(doc(col("meta"), "links"));
  state.linksData = s.exists() ? s.data() : {};
  state.links = state.linksData.items || {};
  return state.links;
}
async function saveLinks() { await setDoc(doc(col("meta"), "links"), { ...state.linksData, updatedAt: serverTimestamp() }); }

const accounts = () => state.accounts.filter((a) => a.category === "現金・預金" && !isBlank(a) && !a.hidden);

export async function openLinks(edit = false, work = null) {
  try { if (!state.linksData) await loadLinks(); } catch (err) { showError("リンクを読み込めませんでした：" + (err.code || err.message)); return; }
  const accs = accounts(), nameOf = (id) => { const a = state.accountsById[id]; return a ? a.name : id; };
  const W = work || toRows(state.linksData, accs);
  const opts = (sel) => `<option value=""></option>` + accs.map((a) => `<option value="${esc(a.id)}"${a.id === sel ? " selected" : ""}>${esc(a.no)} ${esc(hk(a.name))}</option>`).join("");
  const btn = (kind, label, url) => url ? `<a class="sub lkbtn" href="${esc(url)}"${kind === "web" ? ' target="_blank" rel="noopener noreferrer"' : ""}>${label}</a>` : `<span class="note">${label}（未登録）</span>`;
  const view = () => `<table class="tbl" style="min-width:0"><thead><tr><th>口座</th><th>ネットバンキング</th><th>アプリ</th></tr></thead><tbody>${W.accRows.map((r) => `<tr><td>${esc(hk(nameOf(r.accId)))}</td><td>${btn("web", "ネットバンキング", r.web)}</td><td>${btn("app", "アプリ", r.app)}</td></tr>`).join("") || `<tr><td colspan="3" class="note">登録がありません。</td></tr>`}</tbody></table>
    ${groupFree(W.free).map((g) => `<h3 style="font-size:14px;margin:14px 0 4px">${esc(g.name)}</h3><table class="tbl" style="min-width:0"><tbody>${g.rows.map((f) => `<tr><td>${esc(f.name)}</td><td style="text-align:right">${btn("web", "開く", f.web)}</td></tr>`).join("")}</tbody></table>`).join("")}`;
  const groups = [...new Set(W.free.map((f) => f.group))];
  const editView = () => `<h3 style="font-size:14px;margin:4px 0">口座・ペイ</h3>
    <table class="tbl" style="min-width:0"><thead><tr><th>表示する口座</th><th>ネットバンキング</th><th>アプリ</th><th></th></tr></thead><tbody>${W.accRows.map((r, i) => `<tr><td><select data-ar="${i}">${opts(r.accId)}</select></td><td><input type="text" data-aw="${i}" value="${esc(r.web)}" placeholder="https://" size="34"></td><td><input type="text" data-aa="${i}" value="${esc(r.app)}" placeholder="例：paypay://" size="22"></td><td><button type="button" class="sub" data-adel="${i}" aria-label="削除">削除</button></td></tr>`).join("")}</tbody></table>
    <button type="button" class="sub" id="lk-addacc">口座の行を追加</button>
    <h3 style="font-size:14px;margin:16px 0 4px">自由なリンク（口座と関係のないサイト）</h3>
    <datalist id="lk-groups">${groups.map((g) => `<option value="${esc(g)}">`).join("")}</datalist>
    <table class="tbl" style="min-width:0"><thead><tr><th>名前</th><th>アドレス（https://）</th><th>グループ</th><th></th></tr></thead><tbody>${W.free.map((f, i) => `<tr><td><input type="text" data-fn="${i}" value="${esc(f.name)}" size="20"></td><td><input type="text" data-fw="${i}" value="${esc(f.web)}" placeholder="https://" size="30"></td><td><input type="text" data-fg="${i}" value="${esc(f.group)}" list="lk-groups" size="12"></td><td><button type="button" class="sub" data-fdel="${i}" aria-label="削除">削除</button></td></tr>`).join("")}</tbody></table>
    <button type="button" class="sub" id="lk-addfree">リンクを追加</button>`;
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true">
    <h2>リンク集</h2>
    ${edit ? `<p class="note">口座の行は、表示する口座を選び直せます（現金の行を別の銀行やペイに変える、など）。ネットバンキングは https:// で始まるアドレス、アプリは「アプリを開くためのリンク」（例：Apple ウォレットは shoebox://）を入れます。保存するのはアドレスだけで、口座番号やパスワードは入れないでください。</p>
      <p class="note">アプリのリンクが分からないときは、iPhone の「ショートカット」アプリで「Appを開く」のショートカットを作り、shortcuts://run-shortcut?name=ショートカット名 を入れる方法があります。</p>` : `<p class="note">開きたい方を選んでください。スマホではアプリ、パソコンではネットバンキングを使うことが多いと思います。</p>`}
    <div style="max-height:62vh;overflow:auto">${edit ? editView() : view()}</div>
    <p id="lk-msg" class="note"></p>
    <div class="actions">
      <button type="button" class="sub" id="lk-close">閉じる</button>
      ${edit ? `<button type="button" class="primary" id="lk-save">保存</button>` : `<button type="button" class="sub" id="lk-edit">登録・変更</button>`}
    </div></div>`);
  document.getElementById("lk-close").addEventListener("click", closeModal);
  const ed = document.getElementById("lk-edit"); if (ed) ed.addEventListener("click", () => openLinks(true));
  if (!edit) return;
  const grab = () => {
    const g = (sel, i) => { const e = document.querySelector(`[${sel}="${i}"]`); return e ? e.value : ""; };
    W.accRows.forEach((r, i) => { r.accId = g("data-ar", i); r.web = g("data-aw", i); r.app = g("data-aa", i); });
    W.free.forEach((f, i) => { f.name = g("data-fn", i); f.web = g("data-fw", i); f.group = g("data-fg", i); });
  };
  const again = () => { grab(); openLinks(true, W); };
  document.getElementById("lk-addacc").addEventListener("click", () => { grab(); W.accRows.push({ accId: "", web: "", app: "" }); openLinks(true, W); });
  document.getElementById("lk-addfree").addEventListener("click", () => { grab(); W.free.push({ name: "", web: "", group: groups[groups.length - 1] || "その他" }); openLinks(true, W); });
  document.querySelectorAll("[data-adel]").forEach((b) => b.addEventListener("click", () => { grab(); W.accRows.splice(+b.dataset.adel, 1); openLinks(true, W); }));
  document.querySelectorAll("[data-fdel]").forEach((b) => b.addEventListener("click", () => { grab(); W.free.splice(+b.dataset.fdel, 1); openLinks(true, W); }));
  document.getElementById("lk-save").addEventListener("click", async () => {
    grab();
    const r = fromRows(W.accRows, W.free, nameOf);
    if (r.error) { document.getElementById("lk-msg").textContent = r.error; return; }
    try { state.linksData = { items: r.items, shown: r.shown, free: r.free }; state.links = r.items; await saveLinks(); openLinks(false); } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); }
  });
}
