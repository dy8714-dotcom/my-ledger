// 記帳欄の履歴・よく使うのプルダウンと、設定タブの管理画面
import { state, col } from "./state.js?v=0.2I36";
import { $, esc, yen, hk, parseAmount } from "./util.js?v=0.2I36";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { normHist, addHistory, memoItems, amtItems, toggleFav, addFav, removeHist, moveFav, CAP } from "./inputhist.js?v=0.2I36";

export async function loadInputHist() {
  if (state.inputHist) return state.inputHist;
  try { const sn = await getDoc(doc(col("meta"), "inputHist")); state.inputHist = normHist(sn.exists() ? sn.data() : null); } catch (e) { console.error("[入力の履歴]", e); state.inputHist = normHist(null); }
  return state.inputHist;
}
export async function saveInputHist() {
  const h = state.inputHist; if (!h) return;
  try { await setDoc(doc(col("meta"), "inputHist"), { memoHist: h.memoHist, memoFav: h.memoFav, amtHist: h.amtHist, amtFav: h.amtFav, last: h.last || null, updatedAt: serverTimestamp() }); }
  catch (e) { console.error("[入力の履歴の保存]", e); }
}
// 登録したとき：履歴に入れ、「前回と同じ仕訳」用の控えを残す
export async function recordInput(lines, fieldId, date, snap) {
  const h = await loadInputHist();
  const amount = lines.filter((l) => l.side === "debit").reduce((t, l) => t + l.amount, 0);
  addHistory(h, { fieldId, memos: lines.map((l) => l.memo), amount, date });
  h.last = JSON.parse(JSON.stringify(snap));
  await saveInputHist();
}

const fmtD = (d) => (d ? `${parseInt(d.slice(5, 7), 10)}/${parseInt(d.slice(8, 10), 10)}` : "");
const fieldLabel = (fid) => { const f = state.fieldsById[fid]; return f ? `${f.no} ${hk(f.name)}` : fid === "_" || !fid ? "分野なし" : fid; };

// kind: "memo"｜"amt"。ctx = { fid(): 今の分野id, pick(x) }
export function attachHist(inEl, kind, ctx) {
  inEl.style.position = "relative";
  const bar = document.createElement("div"); bar.className = "hbar no-print";
  bar.innerHTML = `<button type="button" class="hbtn" data-w="hist" tabindex="-1">履歴 ▾</button><button type="button" class="hbtn" data-w="fav" tabindex="-1">よく使う ▾</button>`;
  const dd = document.createElement("div"); dd.className = "hdd"; dd.hidden = true;
  inEl.appendChild(bar); inEl.appendChild(dd);
  let open = "";
  const close = () => { open = ""; dd.hidden = true; bar.querySelectorAll(".hbtn").forEach((b) => b.classList.remove("on")); };
  async function draw() {
    const h = await loadInputHist(), fid = kind === "memo" ? ctx.fid() : "";
    const items = kind === "memo" ? memoItems(h, fid, open) : amtItems(h, open);
    const head = open === "hist" ? (kind === "memo" ? (fid ? `分野「${esc(fieldLabel(fid))}」の履歴` : "全分野の履歴") : "金額の履歴") + `（新しい順・${CAP}件まで）` : (kind === "memo" && fid ? `分野「${esc(fieldLabel(fid))}」のよく使う` : "よく使う");
    dd.innerHTML = `<div class="hh">${head}</div>` + (items.length ? items.map((e, i) => `<div class="hr" data-i="${i}"><span class="t">${esc(kind === "amt" ? yen(e.x) : e.x)}</span>${e.d ? `<small>${fmtD(e.d)}</small>` : ""}<button type="button" class="hi${e.fav ? " st" : ""}" data-a="star" title="${e.fav ? "よく使うから外す" : "よく使うに入れる"}" tabindex="-1">${e.fav ? "★" : "☆"}</button>${open === "hist" ? `<button type="button" class="hi" data-a="del" title="履歴から消す" tabindex="-1">×</button>` : ""}</div>`).join("") : `<div class="hr"><span class="t note">${open === "hist" ? "まだありません。登録すると、ここに貯まります。" : "まだありません。履歴の☆を押すと入ります。"}</span></div>`);
    dd._items = items;
  }
  bar.addEventListener("click", async (e) => {
    const b = e.target.closest(".hbtn"); if (!b) return;
    if (open === b.dataset.w) return close();
    open = b.dataset.w; bar.querySelectorAll(".hbtn").forEach((x) => x.classList.toggle("on", x === b));
    dd.hidden = false; await draw();
  });
  dd.addEventListener("click", async (e) => {
    const row = e.target.closest(".hr[data-i]"); if (!row) return;
    const it = (dd._items || [])[+row.dataset.i]; if (!it) return;
    const a = e.target.closest("button[data-a]"), h = await loadInputHist();
    if (a && a.dataset.a === "star") { toggleFav(h, kind, it.fid || (kind === "memo" ? ctx.fid() : ""), it.x); await saveInputHist(); return draw(); }
    if (a && a.dataset.a === "del") { removeHist(h, kind, it.fid || (kind === "memo" ? ctx.fid() : ""), it.x); await saveInputHist(); return draw(); }
    ctx.pick(it.x); close();
  });
  document.addEventListener("mousedown", (e) => { if (!dd.hidden && !inEl.contains(e.target)) close(); });
  inEl.addEventListener("keydown", (e) => { if (e.key === "Escape" && !dd.hidden) { e.stopPropagation(); close(); } });
  return { close };
}

// ---- 設定タブ：入力の履歴とよく使う ----
const ih = () => (state.ihs = state.ihs || { kind: "memo", fid: "" });
export async function renderInputHistSettings() {
  const body = $("settings-body"), s = ih(), h = await loadInputHist();
  const fids = [...new Set([...Object.keys(h.memoHist), ...Object.keys(h.memoFav)])];
  const fs = state.fields.filter((f) => fids.includes(f.id) || f.id === s.fid).sort((a, b) => a.no - b.no);
  if (s.kind === "memo" && !s.fid) s.fid = fids.includes("_") ? "_" : (fs[0] ? fs[0].id : "_");
  const favs = s.kind === "memo" ? (h.memoFav[s.fid] || []) : h.amtFav;
  const hist = s.kind === "memo" ? (h.memoHist[s.fid] || []) : h.amtHist;
  const show = (x) => (s.kind === "amt" ? yen(x) : esc(x));
  body.innerHTML = `<section class="panel"><h3>入力の履歴とよく使う</h3>
    <p class="note">記帳欄の「履歴」「よく使う」に出る内容です。登録したときに、履歴へ自動で貯まります（摘要は分野ごと、金額は全体で、それぞれ${CAP}件まで）。</p>
    <div class="seg" id="ih-kind">${[["memo", "摘要"], ["amt", "金額"]].map(([k, n]) => `<button type="button" data-k="${k}" class="${s.kind === k ? "on" : ""}">${n}</button>`).join("")}</div>
    ${s.kind === "memo" ? ` <label>分野 <select id="ih-fid">${[`<option value="_"${s.fid === "_" ? " selected" : ""}>分野なし</option>`, ...state.fields.slice().sort((a, b) => a.no - b.no).map((f) => `<option value="${esc(f.id)}"${s.fid === f.id ? " selected" : ""}>${esc(f.no + " " + hk(f.name))}${fids.includes(f.id) ? "" : "（なし）"}</option>`)].join("")}</select></label>` : ""}
    <h4>よく使う（${favs.length}件）</h4>
    <table class="tbl" style="min-width:0"><tbody>${favs.map((x, i) => `<tr data-x="${esc(String(x))}"><td>${show(x)}</td><td class="amt"><button type="button" class="sub" data-a="up"${i === 0 ? " disabled" : ""} aria-label="上へ">↑</button> <button type="button" class="sub" data-a="down"${i === favs.length - 1 ? " disabled" : ""} aria-label="下へ">↓</button> <button type="button" class="sub" data-a="unfav">外す</button></td></tr>`).join("") || `<tr><td class="empty">まだありません。</td></tr>`}</tbody></table>
    <div style="margin-top:6px"><input type="text" id="ih-new" placeholder="${s.kind === "amt" ? "金額を入れて追加" : "摘要を入れて追加"}" inputmode="${s.kind === "amt" ? "numeric" : "text"}"> <button type="button" class="sub" id="ih-add">よく使うに追加</button></div>
    <h4>履歴（${hist.length}件）<button type="button" class="sub" id="ih-clear" style="margin-left:10px">この履歴をすべて消す</button></h4>
    <table class="tbl" style="min-width:0"><tbody>${hist.map((e) => `<tr data-x="${esc(String(e.x))}"><td>${show(e.x)}</td><td>${esc(fmtD(e.d))}</td><td class="amt"><button type="button" class="sub" data-a="${favs.includes(e.x) ? "unfav" : "fav"}">${favs.includes(e.x) ? "★ 外す" : "☆ よく使うへ"}</button> <button type="button" class="sub" data-a="del">消す</button></td></tr>`).join("") || `<tr><td class="empty">まだありません。</td></tr>`}</tbody></table></section>`;
  const again = () => renderInputHistSettings();
  $("ih-kind").onclick = (e) => { const b = e.target.closest("button[data-k]"); if (b) { s.kind = b.dataset.k; again(); } };
  if ($("ih-fid")) $("ih-fid").onchange = (e) => { s.fid = e.target.value; again(); };
  const val = (tr) => (s.kind === "amt" ? Number(tr.dataset.x) : tr.dataset.x);
  const fid = () => (s.kind === "memo" ? s.fid : "");
  body.onclick = async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.id === "ih-add") {
      const raw = $("ih-new").value.trim(); if (!raw) return;
      const x = s.kind === "amt" ? parseAmount(raw) : raw; if (s.kind === "amt" && !(x > 0)) return;
      addFav(h, s.kind, fid(), x); await saveInputHist(); return again();
    }
    if (b.id === "ih-clear") { if (s.kind === "amt") h.amtHist = []; else h.memoHist[s.fid] = []; await saveInputHist(); return again(); }
    const tr = b.closest("tr[data-x]"); if (!tr || !b.dataset.a) return;
    const x = val(tr), a = b.dataset.a;
    if (a === "up") moveFav(h, s.kind, fid(), x, -1); else if (a === "down") moveFav(h, s.kind, fid(), x, 1);
    else if (a === "fav" || a === "unfav") toggleFav(h, s.kind, fid(), x);
    else if (a === "del") removeHist(h, s.kind, fid(), x);
    await saveInputHist(); again();
  };
}
