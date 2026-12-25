// 源泉徴収票の照合（給与の対象月が12月のときだけ出す）：3つの数字の照合・PDFの読み込み・所得税の見込み
// 保存するのは meta/gensen の「年ごとの数字」だけ。PDF そのものや氏名・住所は保存しない
import { state, col, loadAssets } from "./state.js?v=0.2I59";
import { $, esc, yen, showError } from "./util.js?v=0.2I59";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { computeYear } from "./honchocore.js?v=0.2I59";
import { loadHoncho } from "./honcho.js?v=0.2I59";
import { mountFurusato } from "./furusato.js?v=0.2I59";

export const FIELDS = [
  ["pay", "支払金額"], ["social", "社会保険料等の金額"], ["tax", "源泉徴収税額"],
  ["after", "給与所得控除後の金額"], ["dedTotal", "所得控除の額の合計額"],
  ["life", "生命保険料の控除額"], ["spouse", "配偶者控除の額"], ["basic", "基礎控除の額"]
];
// 数字の枠の位置（A4の左上を原点にしたポイント。[左, 右, 上, 下]）
const BOXES = {
  year: [178, 222, 18, 48],
  pay: [142, 253, 157, 190], after: [253, 361, 157, 190], dedTotal: [361, 465, 157, 190], tax: [465, 572, 157, 190],
  spouse: [105, 190, 222, 261], social: [142, 259, 275, 306], life: [259, 361, 275, 306],
  lifeNew: [109, 170, 370, 397], lifeOld: [210, 273, 370, 397], lifeCare: [310, 371, 370, 397],
  basic: [415, 463, 464, 488]
};
// items：[{ s: 文字, x: 中央の横位置, y: 文字の下端（上から） }]
export function parseGensen(items) {
  const out = {};
  Object.entries(BOXES).forEach(([k, [x0, x1, y0, y1]]) => {
    const d = items.filter((t) => t.x >= x0 && t.x < x1 && t.y >= y0 && t.y < y1).sort((a, b) => a.x - b.x).map((t) => t.s).join("")
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[^0-9]/g, "");
    if (d !== "") out[k] = Number(d);
  });
  if (out.year !== undefined && out.year < 100) out.year += 2018; // 令和 → 西暦
  // 読み違いの確認：必須の数字があり、内訳の合計が「所得控除の合計額」を超えないこと
  const need = ["pay", "social", "tax", "after", "dedTotal"].every((k) => out[k] !== undefined);
  const sum = (out.social || 0) + (out.life || 0) + (out.spouse || 0) + (out.basic || 0);
  out.ok = need && out.pay > 0 && out.after <= out.pay && sum <= out.dedTotal;
  return out;
}

const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/";
export async function itemsFromPdf(pdfjs, data) {
  const task = pdfjs.getDocument({ data, cMapUrl: PDFJS + "cmaps/", cMapPacked: true });
  const pdf = await task.promise, page = await pdf.getPage(1), vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const k = 595 / vp.width;
  return tc.items.filter((i) => i.str && i.str.trim()).map((i) => ({ s: i.str, x: (i.transform[4] + i.width / 2) * k, y: (vp.height - i.transform[5]) * k }));
}
async function readPdf(file) {
  const pdfjs = await import(PDFJS + "build/pdf.min.mjs"); // 読み込みボタンを使うときだけ取りに行く
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + "build/pdf.worker.min.mjs";
  return parseGensen(await itemsFromPdf(pdfjs, new Uint8Array(await file.arrayBuffer())));
}

// 帳簿の合計：支給日がその年の、給与の仕訳（90 給与を含む仕訳）
export function ledgerTotals(list, year, accountsById) {
  const months = [];
  const total = { pay: 0, social: 0, tax: 0 };
  list.filter((v) => !v.deleted && v.kind !== "carry" && String(v.date || "").startsWith(String(year)))
    .sort((a, b) => a.date.localeCompare(b.date)).forEach((v) => {
      const no = (l) => (accountsById[l.accId] || {}).no;
      if (!(v.lines || []).some((l) => no(l) === 90)) return;
      const net = (n) => v.lines.filter((l) => no(l) === n).reduce((s, l) => s + (l.side === "debit" ? 1 : -1) * (l.amount || 0), 0);
      const r = { date: v.date, kind: v.kind, id: v.id, pay: -net(90), social: net(95), tax: net(94) };
      months.push(r);
      total.pay += r.pay; total.social += r.social; total.tax += r.tax;
    });
  return { months, total };
}

export const BLUE_MAX = 650000;
const BRACKETS = [[1950000, 0.05, 0], [3300000, 0.1, 97500], [6950000, 0.2, 427500], [9000000, 0.23, 636000], [18000000, 0.33, 1536000], [40000000, 0.4, 2796000], [Infinity, 0.45, 4796000]];
// 給与と事業を合わせた所得税の見込み。bizNet＝本帳簿の利益（青色申告特別控除の前）
export function estimateTax({ after, dedTotal, tax }, bizNet) {
  const blue = Math.min(BLUE_MAX, Math.max(0, bizNet));
  const biz = bizNet - blue;
  const income = Math.max(0, after + biz);
  const taxable = Math.floor(Math.max(0, income - dedTotal) / 1000) * 1000;
  const [, rate, sub] = BRACKETS.find((b) => taxable < b[0]);
  const base = taxable * rate - sub;
  const due = Math.floor((base + Math.floor(base * 0.021)) / 100) * 100;
  return { blue, biz, income, taxable, due, diff: due - (tax || 0) };
}

async function businessNet(year, list) {
  if (!state.honcho) await loadHoncho();
  if (!state.assets || !state.assets.length) await loadAssets();
  return computeYear(year, { cfg: state.honcho, vouchers: list, accountsById: state.accountsById, partiesById: state.partiesById, assets: state.assets }).net;
}

export async function renderGensen(host, year, list, { openVoucher } = {}) {
  let saved = {};
  try { const s = await getDoc(doc(col("meta"), "gensen")); saved = (s.exists() && ((s.data() || {}).years || {})[year]) || {}; }
  catch (e) { console.error("[源泉徴収票] 読み込み", e); }
  let bizNet = null;
  try { bizNet = await businessNet(year, list); } catch (e) { console.error("[源泉徴収票] 本帳簿の利益", e); }
  if (!host.isConnected) return;
  const d = { ...saved };
  const lt = ledgerTotals(list, year, state.accountsById);
  const input = ([k, label]) => `<label>${esc(label)}</label><input type="text" inputmode="numeric" data-gs="${k}" value="${d[k] === undefined ? "" : yen(d[k])}">`;
  host.innerHTML = `<section class="panel" id="gs">
    <h3><span class="bar"></span>源泉徴収票の照合（${year}年分）</h3>
    <div class="toolbar"><button type="button" id="gs-pdfbtn">PDFを読み込む</button><input type="file" id="gs-file" accept="application/pdf" hidden><button type="button" class="primary" id="gs-save">保存</button><span class="note" id="gs-msg"></span></div>
    <p class="note">保存するのは下の数字だけです。PDF・氏名・住所は保存しません。</p>
    <div class="salg" style="max-width:420px">${FIELDS.map(input).join("")}</div>
    <div id="gs-out"></div></section><div id="gs-fr"></div>`;
  let fr = null;
  const msg = (t) => { const m = host.querySelector("#gs-msg"); if (m) m.textContent = t; };
  const read = () => host.querySelectorAll("[data-gs]").forEach((i) => {
    const t = i.value.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[^0-9]/g, "");
    if (t === "") delete d[i.dataset.gs]; else d[i.dataset.gs] = Number(t);
  });
  const out = () => {
    const rows = [["pay", "支払金額"], ["social", "社会保険料等"], ["tax", "源泉徴収税額"]];
    let bad = false;
    const tr = rows.map(([k, label]) => {
      const a = d[k], b = lt.total[k];
      const res = a === undefined ? `<span class="muted">未入力</span>` : a === b ? `<span class="okbadge">一致 ✓</span>` : `<span class="warnbadge">差 ¥${yen(Math.abs(a - b))}</span>`;
      if (a !== undefined && a !== b) bad = true;
      return `<tr><td>${label}</td><td class="amt num">${a === undefined ? "" : yen(a)}</td><td class="amt num">${yen(b)}</td><td>${res}</td></tr>`;
    }).join("");
    let h = `<div class="tablewrap" style="margin-top:8px"><table class="tbl" style="min-width:0"><thead><tr><th>項目</th><th class="amt">源泉徴収票</th><th class="amt">帳簿の合計</th><th>結果</th></tr></thead><tbody>${tr}</tbody></table></div>`;
    h += `<details${bad ? " open" : ""}><summary>月ごとの内訳（帳簿）</summary><div class="tablewrap"><table class="tbl" style="min-width:0"><thead><tr><th>支給日</th><th class="amt">支払金額</th><th class="amt">社会保険料</th><th class="amt">所得税</th><th></th></tr></thead><tbody>${lt.months.map((m, i) => `<tr><td>${esc(m.date.slice(5).replace("-", "/"))}${m.id.startsWith("bonus") ? " 賞与" : ""}</td><td class="amt num">${yen(m.pay)}</td><td class="amt num">${yen(m.social)}</td><td class="amt num">${yen(m.tax)}</td><td><button type="button" class="sub small" data-gsopen="${i}">給与を開く ▶</button></td></tr>`).join("")}</tbody></table></div></details>`;
    if (d.after !== undefined && d.dedTotal !== undefined && bizNet !== null) {
      const e = estimateTax(d, bizNet);
      const row = (l, v, b) => `<tr><td>${b ? `<strong>${l}</strong>` : l}</td><td class="amt num">${b ? `<strong>${v}</strong>` : v}</td></tr>`;
      const sg = (n) => (n < 0 ? "−" + yen(-n) : yen(n));
      h += `<h4 style="margin:14px 0 6px">${year}年の所得税の見込み（給与＋事業）</h4><div class="tablewrap" style="max-width:420px"><table class="tbl" style="min-width:0"><tbody>
        ${row("給与所得控除後の金額", yen(d.after))}${row("事業の利益（本帳簿の暫定）", sg(bizNet))}${row("青色申告特別控除", "−" + yen(e.blue))}
        ${row("合計の所得", yen(e.income))}${row("所得控除の合計", "−" + yen(d.dedTotal))}${row("課税所得（千円未満切り捨て）", yen(e.taxable))}
        ${row("所得税の見込み（復興税込み）", yen(e.due), true)}${row(e.diff > 0 ? "申告で納める見込み" : e.diff < 0 ? "申告で戻る見込み" : "申告で納める・戻る額", yen(Math.abs(e.diff)), true)}</tbody></table></div>
        <p class="note">目安です。条件：青色申告特別控除65万円（e-Tax・期限内の申告）、ほかの収入や追加の控除がないこと。事業の利益は記帳と按分で変わります。住民税は計算が別で、ここには含みません。申告の数字は国税庁の確定申告書作成コーナーで確かめてください。</p>`;
    } else h += `<p class="note">「給与所得控除後の金額」と「所得控除の額の合計額」を入れると、所得税の見込みが出ます。</p>`;
    host.querySelector("#gs-out").innerHTML = h;
    if (fr) fr.update(d);
    host.querySelectorAll("[data-gsopen]").forEach((b) => b.addEventListener("click", () => openVoucher && openVoucher(lt.months[+b.dataset.gsopen])));
  };
  host.querySelectorAll("[data-gs]").forEach((i) => i.addEventListener("input", () => { read(); out(); msg("まだ保存していません。"); }));
  host.querySelector("#gs-pdfbtn").addEventListener("click", () => host.querySelector("#gs-file").click());
  host.querySelector("#gs-file").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0]; if (!file) return;
    msg("読み込んでいます…");
    try {
      const r = await readPdf(file);
      if (!r.ok) { msg("この様式は読み取れませんでした。数字を手で入れてください。"); return; }
      if (r.year !== undefined && r.year !== year) { msg(`これは${r.year}年分です。対象月を${r.year}年12月にして読み込んでください。`); return; }
      FIELDS.forEach(([k]) => { if (r[k] !== undefined) d[k] = r[k]; else delete d[k]; host.querySelector(`[data-gs="${k}"]`).value = r[k] === undefined ? "" : yen(r[k]); });
      ["lifeNew", "lifeOld", "lifeCare"].forEach((k) => { if (r[k] !== undefined) d[k] = r[k]; else delete d[k]; });
      out(); msg("読み取りました。紙（PDF）の数字と見比べてから「保存」を押してください。");
    } catch (err) { console.error("[源泉徴収票] PDF", err); msg("読み込めませんでした。数字を手で入れてください。"); }
    finally { e.target.value = ""; }
  });
  host.querySelector("#gs-save").addEventListener("click", async () => {
    read();
    try { await setDoc(doc(col("meta"), "gensen"), { years: { [year]: d }, updatedAt: serverTimestamp() }, { mergeFields: [`years.${year}`, "updatedAt"] }); msg("保存しました。"); }
    catch (err) { showError("保存できませんでした：" + (err.code || err.message)); }
  });
  out();
  fr = await mountFurusato(host.querySelector("#gs-fr"), year, { gs: d, ledger: lt.total, bizNet });
}
