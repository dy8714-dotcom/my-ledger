// 給与・給与シミュレーション・給与外税金の印刷（控え用）。画面とは別に、白黒でも読める「印刷用の紙」を作って印刷する。
// 内容が多いときは、1枚に収まるよう自動で縮小する。PDFに保存するときも、印刷の画面から。
import { esc, yen } from "./util.js?v=0.2I58";

const f = (n) => (Number(n) < 0 ? "-" : "") + yen(Math.abs(Number(n) || 0));
const pdate = () => { const d = new Date(); return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`; };
const mmPx = (x) => (x * 96) / 25.4;

// d = { title, left, pay:[[名前,金額]], payTot, ded:[[名前,金額]], dedTot, banks:[名前], net, journal:{debit:[{label,amount}], credit:[...]}, dTot, cTot, balanced, extra }
export function salarySheetHtml(d) {
  const kv = (a) => a.map(([l, v]) => `<div class="kv"><span>${esc(l)}</span><span>${f(v)}</span></div>`).join("");
  const n = Math.max(d.journal.debit.length, d.journal.credit.length);
  let rows = "";
  for (let i = 0; i < n; i++) {
    const a = d.journal.debit[i], b = d.journal.credit[i];
    rows += `<tr><td>${a ? esc(a.label) : ""}</td><td class="r">${a ? f(a.amount) : ""}</td><td>${b ? esc(b.label) : ""}</td><td class="r">${b ? f(b.amount) : ""}</td></tr>`;
  }
  return `<h5>${esc(d.title)}</h5><div class="sub"><span>${esc(d.left || "")}</span><span>印刷日 ${pdate()}</span></div>
  <div class="g2"><div class="bx"><b>支給</b>${kv(d.pay)}<div class="kv t"><span>給与支給額計</span><span>${f(d.payTot)}</span></div></div>
  <div class="bx"><b>控除</b>${kv(d.ded)}<div class="kv t"><span>控除額計</span><span>${f(d.dedTot)}</span></div></div></div>
  <div class="strip"><span>振込　${esc(d.banks.join("・"))}</span><span class="m">当月支給額　${f(d.net)}</span></div>
  <b class="h6">できる仕訳（1枚・種別：給与）</b>
  <table class="pt fill"><thead><tr><th>借方</th><th class="r">金額</th><th>貸方</th><th class="r">金額</th></tr></thead><tbody>${rows}
  <tr class="tot"><td>借方合計</td><td class="r">${f(d.dTot)}</td><td>貸方合計</td><td class="r">${f(d.cTot)}</td></tr></tbody></table>
  <div class="note8">${d.balanced ? "借方と貸方は合っています。" : "借方と貸方が合っていません。"}${d.extra ? "　" + esc(d.extra) : ""}</div>`;
}

// d = { title, left, rows:[{cls:"grp"|"sub"|"", a:html, b, c, d}], note }。a は表の中の（注意書き付きの）HTML
export function simSheetHtml(d) {
  const body = d.rows.map((r) => r.cls === "grp" ? `<tr class="sec"><td colspan="4">${r.a}</td></tr>` : `<tr class="${r.cls === "sub" ? "bold" : ""}"><td>${r.a}</td><td class="r">${r.b}</td><td class="r">${r.c}</td><td>${r.d}</td></tr>`).join("");
  return `<h5>${esc(d.title)}</h5><div class="sub"><span>${esc(d.left || "")}</span><span>印刷日 ${pdate()}</span></div>
  <table class="pt sim fill"><thead><tr><th>項目</th><th class="r">予定</th><th class="r">実際</th><th>状態</th></tr></thead><tbody>${body}</tbody></table>
  <div class="note8">${esc(d.note || "")}</div>`;
}

// d = { title, left, kinds:[{name, head, rows:[{n,due,note,amount,offset,cash,sal,paid,acc,status}]}], note }
export function taxSheetHtml(d) {
  const blocks = d.kinds.map((k) => `<div class="bx"><b>${esc(k.name)}</b>　<span class="hd">${esc(k.head)}</span>
  <table class="pt"><thead><tr><th>期</th><th>納期限（実際）</th><th class="r">納付額（総額）</th><th class="r">うち充当</th><th class="r">口座から払う額</th><th>給与の月</th><th>納付日</th><th>払った口座</th><th>状態</th></tr></thead><tbody>
  ${k.rows.map((r) => `<tr><td>第${r.n}期</td><td>${esc(r.due)}${r.note ? `<span class="sm"> ${esc(r.note)}</span>` : ""}</td><td class="r">${r.amount ? f(r.amount) : ""}</td><td class="r">${r.offset ? f(r.offset) : ""}</td><td class="r">${r.amount ? f(r.cash) : ""}</td><td>${esc(r.sal)}</td><td>${esc(r.paid)}</td><td>${esc(r.acc)}</td><td>${esc(r.status)}</td></tr>`).join("")}
  </tbody></table></div>`).join("");
  return `<h5>${esc(d.title)}</h5><div class="sub"><span>${esc(d.left || "")}</span><span>印刷日 ${pdate()}</span></div>${blocks}<div class="note8">${esc(d.note || "")}</div>`;
}

let CLEAN = null;
export function cleanupPrint() { if (CLEAN) { CLEAN(); CLEAN = null; } }
// pages: 紙1枚ぶんのHTMLの配列。orient: "portrait"（A4縦）／"landscape"（A4横）。1枚に収まるよう縮小する
export function printPages(pages, orient = "portrait") {
  cleanupPrint();
  const W = mmPx(orient === "portrait" ? 190 : 277), H = mmPx(orient === "portrait" ? 277 : 190) - 6;
  const host = document.createElement("div"); host.id = "psheets"; host.className = "measure";
  host.innerHTML = pages.map((h, i) => `<section class="psheet" style="width:${W}px;height:${H}px"><div class="psin" style="width:${W}px">${h}<div class="psft"><span>マイ帳簿</span><span>${i + 1} / ${pages.length} ページ</span></div></div></section>`).join("");
  document.body.appendChild(host);
  // 縦の紙は、内容が短ければ拡大して、紙いっぱいに使う（上限あり）。内容が多ければ、縮小して1枚に収める
  const maxZ = orient === "portrait" ? 1.4 : 1;
  host.querySelectorAll(".psin").forEach((el) => {
    let z = 1;
    for (let k = 0; k < 10; k++) {
      el.style.width = W / z + "px"; el.style.transform = "none"; el.style.minHeight = "0";
      const h = el.offsetHeight, want = Math.max(0.4, Math.min(maxZ, H / h));
      if (Math.abs(want - z) < 0.003) break;
      z = (z + want) / 2;
    }
    el.style.width = W / z + "px";
    while (z > 0.4 && el.offsetHeight * z > H) { z -= 0.01; el.style.width = W / z + "px"; }
    el.style.transform = z === 1 ? "none" : `scale(${z})`;
    // 余った高さは、表の行を少しずつ広げて、紙の下まで使う（足あとは紙の一番下）
    const extra = H / z - el.offsetHeight - 4, tb = el.querySelector("table.fill");
    if (tb && extra > 0) tb.style.height = tb.offsetHeight + extra + "px";
    el.style.minHeight = H / z + "px";
  });
  const st = document.createElement("style"); st.id = "ps-page"; st.textContent = `@page { size: A4 ${orient}; margin: 10mm; }`;
  document.head.appendChild(st); document.body.classList.add("ps-printing"); host.classList.remove("measure");
  CLEAN = () => { host.remove(); st.remove(); document.body.classList.remove("ps-printing"); };
  window.addEventListener("afterprint", cleanupPrint, { once: true });
  window.print();
}
