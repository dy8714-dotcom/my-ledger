// 口座リンク：現金・預金の各口座に、ネットバンキング（Web）とアプリへのリンクを登録して、選んで開く
// 保存先 meta/links = { items: { 科目ID: { web, app } } }。URLだけを保存します（口座番号・暗証番号は入れない）
import { state, col } from "./state.js?v=0.2I18";
import { esc, hk, openModal, closeModal, showError } from "./util.js?v=0.2I18";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const isBlank = (a) => a.name.startsWith("（") || a.name === "ー";
export const BAD = /^\s*(javascript|data|vbscript|file|blob):/i;
export function cleanUrl(u) { const s = String(u || "").trim(); return BAD.test(s) ? "" : s; }
// アプリのリンクは「名前:」で始まる形（https でない起動用のもの）も許す。Webは http(s) だけ
export const okWeb = (u) => !u || /^https?:\/\//i.test(u);
export const okApp = (u) => !u || /^[a-z][a-z0-9+.-]*:/i.test(u);

export async function loadLinks() {
  const s = await getDoc(doc(col("meta"), "links"));
  state.links = s.exists() ? (s.data().items || {}) : {};
  return state.links;
}
async function saveLinks() { await setDoc(doc(col("meta"), "links"), { items: state.links, updatedAt: serverTimestamp() }); }

const accounts = () => state.accounts.filter((a) => a.category === "現金・預金" && !isBlank(a) && !a.hidden);

export async function openLinks(edit = false) {
  try { if (!state.links) await loadLinks(); } catch (err) { showError("リンクを読み込めませんでした：" + (err.code || err.message)); return; }
  const L = state.links, accs = accounts();
  const row = (a) => {
    const l = L[a.id] || {};
    const btn = (kind, label, url) => url ? `<a class="sub lkbtn" href="${esc(url)}"${kind === "web" ? ' target="_blank" rel="noopener noreferrer"' : ""}>${label}</a>` : `<span class="note">${label}（未登録）</span>`;
    return edit
      ? `<tr><td>${esc(a.no)} ${esc(hk(a.name))}</td><td><input type="text" data-w="${esc(a.id)}" value="${esc(l.web || "")}" placeholder="https://（ネットバンキングのログイン画面など）" size="40"></td><td><input type="text" data-a="${esc(a.id)}" value="${esc(l.app || "")}" placeholder="例：paypay://" size="26"></td></tr>`
      : `<tr><td>${esc(a.no)} ${esc(hk(a.name))}</td><td>${btn("web", "ネットバンキング", l.web)}</td><td>${btn("app", "アプリ", l.app)}</td></tr>`;
  };
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true">
    <h2>口座リンク</h2>
    ${edit ? `<p class="note">ネットバンキングは https:// で始まるアドレス、アプリは「アプリを開くためのリンク」（例：Apple ウォレットは shoebox://）を入れます。使わない欄は空のままで大丈夫です。保存するのはアドレスだけで、口座番号やパスワードは入れないでください。</p>
      <p class="note">アプリのリンクが分からないときは、iPhone の「ショートカット」アプリで「Appを開く」のショートカットを作り、shortcuts://run-shortcut?name=ショートカット名 を入れる方法があります。</p>` : `<p class="note">開きたい方を選んでください。スマホではアプリ、パソコンではネットバンキングを使うことが多いと思います。</p>`}
    <div style="max-height:62vh;overflow:auto"><table class="tbl" style="min-width:0"><thead><tr><th>口座</th><th>ネットバンキング</th><th>アプリ</th></tr></thead><tbody>${accs.map(row).join("")}</tbody></table></div>
    <p id="lk-msg" class="note"></p>
    <div class="actions">
      <button type="button" class="sub" id="lk-close">閉じる</button>
      ${edit ? `<button type="button" class="primary" id="lk-save">保存</button>` : `<button type="button" class="sub" id="lk-edit">登録・変更</button>`}
    </div></div>`);
  document.getElementById("lk-close").addEventListener("click", closeModal);
  const ed = document.getElementById("lk-edit"); if (ed) ed.addEventListener("click", () => openLinks(true));
  const sv = document.getElementById("lk-save");
  if (sv) sv.addEventListener("click", async () => {
    const next = {}; let bad = "";
    accs.forEach((a) => {
      const w = cleanUrl(document.querySelector(`[data-w="${a.id}"]`).value), p = cleanUrl(document.querySelector(`[data-a="${a.id}"]`).value);
      if (!okWeb(w)) bad = `${a.name} のネットバンキングは http:// か https:// で始めてください。`;
      if (!okApp(p)) bad = `${a.name} のアプリのリンクは「名前:」の形で始めてください。`;
      if (w || p) next[a.id] = { web: w, app: p };
    });
    if (bad) { document.getElementById("lk-msg").textContent = bad; return; }
    // 画面にない口座の登録は残す
    Object.keys(L).forEach((id) => { if (!accs.some((a) => a.id === id)) next[id] = L[id]; });
    try { state.links = next; await saveLinks(); openLinks(false); } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); }
  });
}
