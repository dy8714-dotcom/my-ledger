// 印刷の整備（I6d）：どの画面でも、ブラウザの「印刷」（Ctrl+P）でA4にきれいに出す
import { $ } from "./util.js?v=0.2I73";
import { state } from "./state.js?v=0.2I73";

const TAB = { entry: "記帳", trial: "試算表", bs: "B/S（貸借対照表）", pl: "P/L（損益計算書）", cf: "C/F（キャッシュフロー）", annual: "年間の表", breakdown: "貸借内訳", ledger: "元帳・検索", monthend: "月末", settings: "設定" };
let selOnly = false;

// 記帳画面：チェックを付けた仕訳だけを印刷する
export function printSelectedOnly() { selOnly = true; window.print(); }

function head() {
  let h = $("printhead");
  if (!h) {
    h = document.createElement("div");
    h.id = "printhead";
    $("view").parentNode.insertBefore(h, $("view"));
  }
  return h;
}

// 元帳は「行ごとの格子」なので、印刷のときだけ見出しが毎ページ付く表に作り替える
function ledgerTable() {
  const grid = $("lg-grid");
  if (!grid) return;
  // 一覧を折りたたんでいるとき・小計だけを印刷するときは、一覧の表を作らない
  if (document.body.classList.contains("lg-only-sub") || document.querySelector("#lg-result.lgfold")) return;
  const cells = (r) => [...r.children].map((c) => {
    const m = /span(\d)/.exec(c.className);
    return `<td class="${c.className.replace(/\bspan\d\b/g, "").trim()}"${m ? ` colspan="${m[1]}"` : ""}>${c.innerHTML}</td>`;
  }).join("");
  const rows = (id) => [...$(id).querySelectorAll(".lgr")].map((r) => `<tr class="${r.className.replace(/\b(lgr|lgh|alt)\b/g, "").trim()}">${cells(r)}</tr>`).join("");
  const empty = $("lg-body").querySelector(".lgempty");
  let box = $("lg-ptable");
  if (!box) {
    box = document.createElement("div");
    box.id = "lg-ptable";
    grid.parentNode.parentNode.insertBefore(box, grid.parentNode.nextSibling);
  }
  box.innerHTML = `<table class="ptbl"><thead>${rows("lg-head").replace(/<td/g, "<th").replace(/<\/td>/g, "</th>")}</thead>` +
    `<tbody>${rows("lg-body")}${rows("lg-foot")}</tbody></table>${empty ? `<p class="note">${empty.textContent}</p>` : ""}`;
}

function selectedOnly() {
  const body = $("vbody");
  if (!body) return;
  document.body.classList.add("printsel");
  let day = null, any = false;
  const flush = () => { if (day) day.classList.toggle("pnone", !any); };
  [...body.querySelectorAll("tr")].forEach((tr) => {
    if (tr.classList.contains("day")) { flush(); day = tr; any = false; }
    else if (tr.classList.contains("sel")) any = true;
  });
  flush();
}

// B/S・P/L・C/F：A4横・白黒で1枚に収める
function statementPage(view) {
  document.body.classList.add("stprint");
  let st = document.getElementById("print-orient");
  if (!st) { st = document.createElement("style"); st.id = "print-orient"; document.head.appendChild(st); }
  st.textContent = "@page { size: A4 landscape; margin: 8mm; }";
  if (view.querySelector("input[data-nosal]:checked")) head().firstChild.textContent += "（給与面を除く）";
  // 行数が多いとき（内訳を開いたときなど）は、縮小して1枚に収める（1行はおよそ4mm、使える高さはおよそ182mm）
  const count = (q) => view.querySelectorAll(q).length;
  let mm = 0;
  if (state.tab === "bs") {
    const secs = view.querySelectorAll(".stgrid section");
    const L = secs[0] ? secs[0].querySelectorAll("tr").length * 4 + 6 : 0;
    const R = [...secs].slice(1).reduce((s, x) => s + x.querySelectorAll("tr").length * 4 + 7, 0);
    mm = Math.max(L, R);
  } else if (state.tab === "pl") {
    mm = Math.max(0, ...[...view.querySelectorAll(".plprint table")].map((t) => t.querySelectorAll("tr").length * 4));
  } else mm = count(".cft tr, .tbl.cft tr") * 4 || count(".tbl tr") * 4;
  if (mm > 182) view.style.zoom = Math.max(0.6, 182 / mm).toFixed(3);
}

window.addEventListener("beforeprint", () => {
  const view = $("view");
  view.dataset.tab = state.tab || "";
  const t = view.querySelector("h2");
  const sub = selOnly ? "（選んだ仕訳だけ）" : "";
  const d = new Date();
  const today = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  head().innerHTML = `<span><b>マイ帳簿サイト</b>　${TAB[state.tab] || ""}${t ? "　" + t.textContent : ""}${sub}</span><span>印刷日 ${today}</span>`;
  if (view.dataset.orient === "landscape" && state.tab === "annual") {
    // 年間の表は13列あるので、この表だけ A4 横向きにする
    let st = document.getElementById("print-orient");
    if (!st) { st = document.createElement("style"); st.id = "print-orient"; document.head.appendChild(st); }
    st.textContent = "@page { size: A4 landscape; margin: 10mm 8mm; }";
    // 行数が多いときは、1枚に収まるように縮小する（1行はおよそ3.4mm、使える高さはおよそ168mm）
    const tb = view.querySelector(".tbl.an");
    if (tb) {
      const R = tb.querySelectorAll("tbody tr").length;
      const z = Math.min(1, 168 / (R * 3.4 + 10));
      if (z < 1) { tb.style.zoom = z.toFixed(3); }
    }
  }
  if (["bs", "pl", "cf"].includes(state.tab)) statementPage(view);
  if (state.tab === "ledger") ledgerTable();
  if (state.tab === "entry" && selOnly) selectedOnly();
});

window.addEventListener("afterprint", () => {
  const o = document.getElementById("print-orient");
  if (o) o.remove();
  document.body.classList.remove("stprint");
  $("view").style.zoom = "";
  const an = document.querySelector(".tbl.an");
  if (an) { an.style.zoom = ""; }
  selOnly = false;
  document.body.classList.remove("printsel");
  document.querySelectorAll("tr.pnone").forEach((tr) => tr.classList.remove("pnone"));
  const b = $("lg-ptable");
  if (b) b.innerHTML = "";
});
