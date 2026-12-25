// ふるさと納税の目安と住民税の見込み（名古屋市）。数字はすべて概算。保存は meta/furusato の「年ごとの入力」だけ
import { col } from "./state.js?v=0.2I60";
import { esc, yen, showError } from "./util.js?v=0.2I60";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

// 税のルール（2026年12月に確認）。year は所得があった年。改正があれば、ここに年の分岐を足す（過去の年は変えない）
export function rulesFor(year) {
  return {
    salaryMin: year <= 2027 ? 740000 : 690000, // 給与所得控除の最低額（74万は2026・2027年だけ）
    city: 0.077, pref: 0.02, cityAdj: 0.04, prefAdj: 0.01, // 名古屋市（市民税5%減税後）
    cityFlat: 2800, prefFlat: 1500, forest: 1000, basic: 430000,
    itBasic: (inc) => (year <= 2027 ? (inc <= 4890000 ? 1040000 : inc <= 6550000 ? 670000 : 620000) : (inc <= 1320000 ? 990000 : 620000))
  };
}
export function salaryIncome(pay, year) {
  if (pay <= 2200000) return Math.max(0, pay - Math.max(rulesFor(year).salaryMin, pay > 1900000 ? Math.floor(pay * 0.3) + 80000 : 0));
  const a = Math.floor(pay / 4000) * 1000;
  if (pay < 3600000) return a * 2.8 - 80000;
  if (pay < 6600000) return Math.round(a * 3.2 - 440000);
  if (pay < 8500000) return Math.floor(pay * 0.9) - 1100000;
  return pay - 1950000;
}
const up = Math.ceil;
const newLife = (p, t) => (p <= t[0] ? p : p <= t[1] ? up(p / 2 + t[0] / 2) : p <= t[2] ? up(p / 4 + t[3]) : t[4]);
// 生命保険料控除。kind="res"（住民税）か "it"（所得税）
export function lifeDeduction({ lifeNew = 0, lifeOld = 0, lifeCare = 0 }, kind) {
  const res = kind === "res";
  const NEW = res ? [12000, 32000, 56000, 14000, 28000] : [20000, 40000, 80000, 20000, 40000];
  const n = newLife(lifeNew, NEW), c = newLife(lifeCare, NEW);
  const o = res ? (lifeOld <= 15000 ? lifeOld : lifeOld <= 40000 ? up(lifeOld / 2 + 7500) : lifeOld <= 70000 ? up(lifeOld / 4 + 17500) : 35000)
    : (lifeOld <= 25000 ? lifeOld : lifeOld <= 50000 ? up(lifeOld / 2 + 12500) : lifeOld <= 100000 ? up(lifeOld / 4 + 25000) : 50000);
  const general = Math.max(n, o, Math.min(NEW[4], n + o));
  return Math.min(res ? 70000 : 120000, general + c);
}
const BR = [[1950000, 0.05, 0], [3300000, 0.1, 97500], [6950000, 0.2, 427500], [9000000, 0.23, 636000], [18000000, 0.33, 1536000], [40000000, 0.4, 2796000], [Infinity, 0.45, 4796000]];
const floor1000 = (n) => Math.floor(Math.max(0, n) / 1000) * 1000;
function incomeTax(income, ded) {
  const t = floor1000(income - ded), [, r, s] = BR.find((b) => t < b[0]), base = t * r - s;
  return Math.floor((base + Math.floor(base * 0.021)) / 100) * 100;
}
// x：{year, salary（給与所得）, social, lifeNew, lifeOld, lifeCare, spouse（0/380000/480000）, bizNet, itDed（所得税の控除合計。省略可）, donation}
export function calc(x) {
  const R = rulesFor(x.year);
  const blue = Math.min(650000, Math.max(0, x.bizNet)), biz = x.bizNet - blue;
  const income = Math.max(0, x.salary + biz);
  const spouseRes = !x.spouse ? 0 : x.spouse >= 480000 ? 380000 : 330000;
  const life = lifeDeduction(x, "res");
  const ded = x.social + life + spouseRes + R.basic;
  const taxable = floor1000(income - ded);
  const persons = x.spouse ? 2 : 1;
  const exempt = income <= 350000 * persons + 100000 + (persons > 1 ? 320000 : 0);
  const diff = 50000 + (x.spouse ? (x.spouse >= 480000 ? 100000 : 50000) : 0);
  const base = taxable <= 2000000 ? Math.min(diff, taxable) : Math.max(diff - (taxable - 2000000), 50000);
  const city = exempt ? 0 : Math.max(0, Math.floor(taxable * R.city - base * R.cityAdj));
  const pref = exempt ? 0 : Math.max(0, Math.floor(taxable * R.pref - base * R.prefAdj));
  const levy = city + pref;
  const flat = R.cityFlat + R.prefFlat + R.forest;
  const annual = Math.floor((city + R.cityFlat) / 100) * 100 + Math.floor((pref + R.prefFlat) / 100) * 100 + R.forest;
  const t = taxable - diff, rate = t < 0 ? 0 : BR.find((b) => t < b[0])[1];
  const special = 0.9 - rate * 1.021;
  const limit = levy > 0 ? Math.floor((levy * 0.2 / special + 2000) / 100) * 100 : 0;
  const itDed = x.itDed !== undefined ? x.itDed : x.social + lifeDeduction(x, "it") + (x.spouse || 0) + R.itBasic(income);
  const it = incomeTax(income, itDed);
  const D = x.donation || 0, over = Math.max(0, D - 2000);
  const resCut = Math.min(levy, Math.ceil(Math.min(over, income * 0.3) * 0.1 + Math.min(over * special, levy * 0.2)));
  const itCut = it - incomeTax(income, itDed + Math.min(over, Math.max(0, income * 0.4 - 2000)));
  return { blue, biz, income, life, spouseRes, ded, taxable, city, pref, levy, flat, annual, limit, it, itDed,
    resCut, itCut, self: D ? D - resCut - itCut : 0 };
}

const num = (s) => {
  const t = String(s).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[,，\s¥]/g, "").replace(/[−ー－]/g, "-");
  return /^-?\d+$/.test(t) ? Number(t) : undefined;
};
const INPUTS = [["pay", "給与の支払金額（年）"], ["social", "社会保険料（年）"], ["bizNet", "事業の利益（控除の前）"], ["lifeNew", "新生命保険料（支払額）"], ["lifeOld", "旧生命保険料（支払額）"], ["lifeCare", "介護医療保険料（支払額）"], ["donation", "寄付する（した）金額"]];

// 返り値の update(d) は、源泉徴収票の欄の数字が変わったときに呼ぶ
export async function mountFurusato(host, year, { gs, ledger, bizNet }) {
  let f = {}, prev = {};
  try {
    const [a, b] = await Promise.all([getDoc(doc(col("meta"), "furusato")), getDoc(doc(col("meta"), "gensen"))]);
    f = { ...((a.exists() && ((a.data() || {}).years || {})[year]) || {}) };
    prev = (b.exists() && ((b.data() || {}).years || {})[year - 1]) || {};
  } catch (e) { console.error("[ふるさと納税] 読み込み", e); }
  let d = gs;
  if (!host.isConnected) return { update() {} };
  host.innerHTML = `<section class="panel" id="fr">
    <h3><span class="bar"></span>ふるさと納税の目安と住民税の見込み（${year}年分・名古屋市）</h3>
    <p class="note">空欄は、薄い字の数字（源泉徴収票、なければ帳簿）を使います。秋の仮計算では、年の見込みの金額を入れてください。</p>
    <div class="salg" style="max-width:420px">${INPUTS.map(([k, l]) => `<label>${l}</label><input type="text" inputmode="numeric" data-fr="${k}" value="${f[k] === undefined ? "" : yen(f[k])}">`).join("")}
      <label>配偶者控除</label><select id="fr-spouse"><option value="">自動</option><option value="380000">あり</option><option value="0">なし</option></select></div>
    <div class="toolbar"><button type="button" class="primary" id="fr-save">入力を保存</button><span class="note" id="fr-msg"></span></div>
    <div id="fr-out"></div></section>`;
  const sel = host.querySelector("#fr-spouse");
  sel.value = f.spouse === undefined ? "" : String(f.spouse);
  const auto = () => ({
    pay: d.pay !== undefined ? d.pay : ledger.pay, social: d.social !== undefined ? d.social : ledger.social, bizNet: bizNet === null ? 0 : bizNet,
    lifeNew: d.lifeNew ?? prev.lifeNew ?? 0, lifeOld: d.lifeOld ?? prev.lifeOld ?? 0, lifeCare: d.lifeCare ?? prev.lifeCare ?? 0,
    spouse: d.spouse ?? (d.pay !== undefined ? 0 : prev.spouse ?? 0), donation: 0
  });
  const draw = () => {
    const a = auto(), v = {};
    INPUTS.forEach(([k]) => { v[k] = f[k] !== undefined ? f[k] : a[k]; host.querySelector(`[data-fr="${k}"]`).placeholder = yen(a[k]); });
    v.spouse = f.spouse !== undefined ? f.spouse : a.spouse;
    const cert = d.after !== undefined && f.pay === undefined;
    const salary = cert ? d.after : salaryIncome(v.pay, year);
    const sameCert = cert && d.dedTotal !== undefined && ["social", "lifeNew", "lifeOld", "lifeCare", "spouse"].every((k) => f[k] === undefined);
    const base = { year, salary, social: v.social, lifeNew: v.lifeNew, lifeOld: v.lifeOld, lifeCare: v.lifeCare, spouse: v.spouse, itDed: sameCert ? d.dedTotal : undefined };
    const A = calc({ ...base, bizNet: 0, donation: v.donation }), B = calc({ ...base, bizNet: v.bizNet, donation: v.donation });
    const sg = (n) => (n < 0 ? "−" + yen(-n) : yen(n));
    const row = (l, x, y, strong) => `<tr><td>${strong ? `<strong>${l}</strong>` : l}</td>${[x, y].map((n) => `<td class="amt num">${strong ? `<strong>${sg(n)}</strong>` : sg(n)}</td>`).join("")}</tr>`;
    let h = `<div class="tablewrap" style="margin-top:8px;max-width:520px"><table class="tbl" style="min-width:0"><thead><tr><th>項目</th><th class="amt">給与だけ</th><th class="amt">給与＋事業</th></tr></thead><tbody>
      ${row("給与所得", salary, salary)}${row("事業所得（青色申告特別控除の後）", 0, B.biz)}${row("合計の所得", A.income, B.income)}
      ${row("住民税の所得控除の合計", A.ded, B.ded)}${row("住民税の課税所得", A.taxable, B.taxable)}
      ${row("市民税の所得割（調整控除の後）", A.city, B.city)}${row("県民税の所得割（調整控除の後）", A.pref, B.pref)}${row("均等割と森林環境税", A.flat, B.flat)}
      ${row(`住民税の年額（${year + 1}年6月から）`, A.annual, B.annual, true)}<tr><td><strong>寄付した後の住民税</strong>${v.donation > 0 ? `（寄付 ${yen(v.donation)}円）` : ""}</td>${[A, B].map((c) => `<td class="amt num">${v.donation > 0 ? `<strong>${yen(Math.floor((c.annual - c.resCut) / 100) * 100)}</strong>` : "—"}</td>`).join("")}</tr>
      ${row("所得税の見込み（寄付の前）", A.it, B.it)}
      ${row("ふるさと納税の上限の目安", A.limit, B.limit, true)}</tbody></table></div>
      <p class="note">住民税の控除の内訳：社会保険料 ${yen(v.social)}＋生命保険料 ${yen(B.life)}＋配偶者 ${yen(B.spouseRes)}＋基礎 ${yen(rulesFor(year).basic)}。</p>`;
    if (v.bizNet < 650000) h += `<p class="note">事業の利益があと ${yen(650000 - v.bizNet)}円を超えるまでは、青色申告の控除で事業所得は0円のままです。</p>`;
    if (v.donation > 0) h += `<p class="${v.donation > B.limit ? "warnbadge" : "note"}">寄付 ${yen(v.donation)}円の場合：住民税が約${yen(B.resCut)}円、所得税が約${yen(B.itCut)}円減り、自己負担は約${yen(B.self)}円です。返礼品は${yen(Math.floor(v.donation * 0.3))}円相当まで。${v.donation > B.limit ? "上限の目安を超えています。" : ""}</p>`;
    if (sameCert && d.dedTotal !== (d.social || 0) + (d.life || 0) + (d.spouse || 0) + (d.basic || 0)) h += `<p class="warnbadge">源泉徴収票に、ここで計算していない控除があります。住民税の見込みはずれます。</p>`;
    if (d.pay === undefined && f.pay === undefined) h += `<p class="warnbadge">源泉徴収票がまだないので、給与は帳簿の今までの合計です。年の見込みを入れてください。</p>`;
    if (bizNet === null && f.bizNet === undefined) h += `<p class="warnbadge">本帳簿の利益を読み込めなかったので、0円で計算しています。</p>`;
    h += `<p class="note">目安です（2026年12月に確認した税のルール）。寄付は12月31日までに支払い、確定申告に含めます。正式な住民税は、翌年6月の通知で確認してください。</p>`;
    host.querySelector("#fr-out").innerHTML = h;
  };
  const msg = (t) => { host.querySelector("#fr-msg").textContent = t; };
  host.querySelectorAll("[data-fr]").forEach((i) => i.addEventListener("input", () => {
    const n = num(i.value); if (n === undefined) delete f[i.dataset.fr]; else f[i.dataset.fr] = n;
    draw(); msg("まだ保存していません。");
  }));
  sel.addEventListener("change", () => { if (sel.value === "") delete f.spouse; else f.spouse = Number(sel.value); draw(); msg("まだ保存していません。"); });
  host.querySelector("#fr-save").addEventListener("click", async () => {
    try { await setDoc(doc(col("meta"), "furusato"), { years: { [year]: f }, updatedAt: serverTimestamp() }, { mergeFields: [`years.${year}`, "updatedAt"] }); msg("保存しました。"); }
    catch (err) { showError("保存できませんでした：" + (err.code || err.message)); }
  });
  draw();
  return { update(next) { d = next; draw(); } };
}
