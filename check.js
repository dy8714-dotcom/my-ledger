// 仕訳チェックの画面（月末タブ）。「問題なし」の印は meta/checkOk に保存
import { state, col, loadAllVouchers, loadVouchers } from "./state.js?v=0.2I31";
import { $, esc, showError } from "./util.js?v=0.2I31";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { checkMonth, SEV } from "./checkcore.js?v=0.2I31";

export async function renderCheck(view) {
  const me = state.me, month = me.month;
  view.innerHTML = `<p class="note">読み込み中…</p>`;
  let all, okDoc;
  try { all = await loadAllVouchers(); const s = await getDoc(doc(col("meta"), "checkOk")); okDoc = s.exists() ? (s.data().items || {}) : {}; }
  catch (err) { view.innerHTML = ""; showError("読み込めませんでした：" + (err.code || err.message)); return; }
  const oks = new Set(okDoc[month] || []);
  const found = checkMonth(all, month, state.accountsById);
  const todo = found.filter((f) => !oks.has(f.key));
  const row = (f) => { const done = oks.has(f.key); return `<tr class="${done ? "done" : ""}"><td><span class="chip ${f.sev === "high" ? "late" : f.sev === "mid" ? "" : "biz"}">${SEV[f.sev]}</span></td><td>${f.seq !== "" ? "#" + esc(f.seq) : ""}</td><td>${esc(f.text)}<div class="note">${esc(f.why)}</div></td><td>${f.vid ? `<button type="button" class="sub" data-open="${esc(f.vid)}">開く</button>` : ""} <button type="button" class="sub" data-ok="${esc(f.key)}">${done ? "戻す" : "問題なし"}</button></td></tr>`; };
  view.innerHTML = `<div class="monthbar"><button type="button" class="navbtn" id="ck-prev" aria-label="前の月度">◀</button><h2>${esc(month)}月度の仕訳チェック</h2><button type="button" class="navbtn" id="ck-next" aria-label="次の月度">▶</button></div>
    <section class="panel"><p>要確認 <strong>${todo.length}</strong> 件　確認済み ${found.length - todo.length} 件</p>
      <p class="note">ルールで「怪しい」ものを拾っただけです。正しい仕訳が出ることもあり、出なかったから正しいとも限りません。確認して問題なければ「問題なし」を押してください。</p>
      ${found.length ? `<div class="tablewrap"><table class="tbl" style="min-width:0"><tbody>${found.map(row).join("")}</tbody></table></div>` : `<p class="ok">✓ 怪しい仕訳は見つかりませんでした。</p>`}</section>`;
  $("ck-prev").addEventListener("click", () => { const [y, m] = month.split(".").map(Number), i = y * 12 + m - 2; me.month = `${Math.floor(i / 12)}.${(i % 12) + 1}`; renderCheck(view); });
  $("ck-next").addEventListener("click", () => { const [y, m] = month.split(".").map(Number), i = y * 12 + m; me.month = `${Math.floor(i / 12)}.${(i % 12) + 1}`; renderCheck(view); });
  view.querySelectorAll("button[data-ok]").forEach((b) => b.addEventListener("click", async () => {
    const k = b.dataset.ok, set = new Set(oks);
    if (set.has(k)) set.delete(k); else set.add(k);
    b.disabled = true;
    try { await setDoc(doc(col("meta"), "checkOk"), { items: { [month]: [...set] }, updatedAt: serverTimestamp() }, { merge: true }); renderCheck(view); }
    catch (err) { b.disabled = false; showError("保存できませんでした：" + (err.code || err.message)); }
  }));
  view.querySelectorAll("button[data-open]").forEach((b) => b.addEventListener("click", async () => {
    state.month = month;
    try { await loadVouchers(); } catch (err) { console.error(err); }
    state.touched = { id: b.dataset.open, isEdit: true };
    document.querySelector('#nav [data-tab="entry"]').click();
  }));
}
