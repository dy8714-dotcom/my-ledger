// 本帳簿（手順J1）：仕訳帳・総勘定元帳・試算表・科目の対応表・償却資産・期首繰越
import { state, col, loadAllVouchers, loadAssets } from "./state.js?v=0.2I13f";
import { $, esc, yen, openModal, closeModal, showError } from "./util.js?v=0.2I13f";
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { EXP_ROWS, DEFAULT_CUSTOM, MAX_CUSTOM, MISC, REV_ROWS, NONE, FIRST_YEAR, DEFAULT_MAP, DEFAULT_OPEN, TREAT, BS_ORDER,
  customRows, expenseRows, plOf, salesDetail, deprTable, bsOf, circOf, kindOf, treatOf, defaultTreat, deprOfYear, isBizAsset, rowFor, computeYear, ledgerOf, buildEntries } from "./honchocore.js?v=0.2I13f";

const SUBS = [["journal", "仕訳帳"], ["ledger", "総勘定元帳"], ["trial", "試算表"], ["pl", "損益計算書"], ["forms", "決算書（入力用）"], ["map", "科目の対応表"], ["assets", "償却資産"], ["open", "期首繰越"]];

export async function loadHoncho() {
  const snap = await getDoc(doc(col("meta"), "honcho"));
  const d = snap.exists() ? snap.data() : {};
  state.honcho = { map: d.map || {}, overrides: d.overrides || {}, rules: d.rules || [], custom: d.custom || DEFAULT_CUSTOM.slice(), openings: d.openings || {}, assetExpRow: d.assetExpRow || "消耗品費", checked: d.checked || {} };
  return state.honcho;
}
async function saveHoncho() {
  await setDoc(doc(col("meta"), "honcho"), { ...state.honcho, updatedAt: serverTimestamp() });
}

const ctxOf = (list) => ({ cfg: state.honcho, vouchers: list, accountsById: state.accountsById, partiesById: state.partiesById, assets: state.assets });
const num = (n) => (n === 0 ? `<span class="muted">0</span>` : yen(n));

export async function renderHoncho() {
  const h = (state.hc = state.hc || { year: new Date().getFullYear() < FIRST_YEAR ? FIRST_YEAR : new Date().getFullYear(), sub: "journal", month: "all", acc: "" });
  $("view").innerHTML = `<div class="placeholder">本帳簿を組み立てています…</div>`;
  let list;
  try {
    if (!state.honcho) await loadHoncho();
    list = await loadAllVouchers();
  } catch (err) { showError("本帳簿の読み込みに失敗しました：" + (err.code || err.message)); return; }
  if (state.tab !== "honcho") return;
  const years = [];
  for (let y = FIRST_YEAR; y <= Math.max(new Date().getFullYear(), FIRST_YEAR); y++) years.push(y);
  const res = computeYear(h.year, ctxOf(list));
  const gapOk = res.gap === 0 && res.totalDr === res.totalCr;
  $("view").innerHTML = `
    <div class="monthbar">
      <h2 style="min-width:120px">本帳簿</h2>
      <select id="hc-year">${years.map((y) => `<option value="${y}"${y === h.year ? " selected" : ""}>${y}年</option>`).join("")}</select>
      <span class="note">マイ帳簿の「事業」印の明細から自動で作ります。マイ帳簿の仕訳は変わりません。</span>
      <span class="spacer"></span>
      <span class="${gapOk ? "okbadge" : "warnbadge"}" id="hc-ok">${gapOk ? "貸借一致 ✓" : `貸借が合いません（差額 ¥${yen(Math.abs(res.gap) || Math.abs(res.totalDr - res.totalCr))}）`}</span>
      <span class="okbadge">事業所得（暫定） ¥${yen(res.net)}</span>
    </div>
    <div class="subtabs" id="hc-subs">${SUBS.map(([k, n]) => `<button type="button" data-sub="${k}" class="${h.sub === k ? "active" : ""}">${n}</button>`).join("")}</div>
    <div id="hc-body"></div>`;
  $("hc-year").addEventListener("change", (e) => { h.year = +e.target.value; renderHoncho(); });
  $("hc-subs").addEventListener("click", (e) => { const b = e.target.closest("button[data-sub]"); if (b) { h.sub = b.dataset.sub; renderHoncho(); } });
  const body = $("hc-body");
  ({ journal: drawJournal, ledger: drawLedger, trial: drawTrial, pl: drawPL, forms: drawForms, map: drawMap, assets: drawAssets, open: drawOpen })[h.sub](body, res, list);
}


const chkBox = (src) => `<input type="checkbox" data-chk="${esc(src)}"${(state.honcho.checked || {})[src] ? " checked" : ""}>`;
// 確認済みの印と「経費に入れる」の切り替え（仕訳帳・元帳で共通）
function wireChecks(root) {
  const cfg = state.honcho;
  root.querySelectorAll("input[data-chk]").forEach((c) => c.addEventListener("change", async () => {
    cfg.checked = { ...(cfg.checked || {}) };
    if (c.checked) cfg.checked[c.dataset.chk] = true; else delete cfg.checked[c.dataset.chk];
    try { await saveHoncho(); } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); }
  }));
  root.querySelectorAll("input[data-inc]").forEach((c) => c.addEventListener("change", async () => {
    cfg.overrides = { ...(cfg.overrides || {}) };
    cfg.overrides[c.dataset.inc] = NONE; // 外す
    try { await saveHoncho(); } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); return; }
    renderHoncho();
  }));
  root.querySelectorAll("button[data-back]").forEach((b) => b.addEventListener("click", async () => {
    cfg.overrides = { ...(cfg.overrides || {}) }; delete cfg.overrides[b.dataset.back];
    try { await saveHoncho(); } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); return; }
    renderHoncho();
  }));
}
function excludedPanel(res) {
  const ex = res.excluded || [];
  if (!ex.length) return "";
  return `<section class="panel nopad" style="margin-top:12px"><div class="panel-head"><h3><span class="bar"></span>本帳簿から外した明細（${ex.length}件）</h3><span class="note">経費に入れず、事業主貸・事業主借で処理しています。</span></div>
    <div class="tablewrap"><table class="tbl hc"><tbody>${ex.map((e) => `<tr><td style="width:56px">${esc(e.date.slice(5).replace("-", "/"))}</td><td>${esc(e.name)}</td><td class="r num">${yen(e.amount)}</td><td class="note">${esc([e.party, e.memo].filter(Boolean).join(" ／ "))}</td><td style="width:90px"><button type="button" class="sub" data-back="${esc(e.src)}">戻す</button></td></tr>`).join("")}</tbody></table></div></section>`;
}


const bulkBar = () => `<button type="button" class="sub" id="hc-chkall">表示中をすべて確認済みにする</button><button type="button" class="sub" id="hc-chknone">確認を外す</button>
  <label class="note"><input type="checkbox" id="hc-unchk"${state.hc.unchk ? " checked" : ""}> 未確認だけ表示</label>`;
function wireBulk(root, redraw) {
  const cfg = state.honcho;
  const set = async (on) => {
    cfg.checked = { ...(cfg.checked || {}) };
    root.querySelectorAll("input[data-chk]").forEach((c) => { if (on) cfg.checked[c.dataset.chk] = true; else delete cfg.checked[c.dataset.chk]; });
    try { await saveHoncho(); } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); return; }
    redraw();
  };
  const a = root.querySelector("#hc-chkall"), b = root.querySelector("#hc-chknone"), u = root.querySelector("#hc-unchk");
  if (a) a.addEventListener("click", () => set(true));
  if (b) b.addEventListener("click", () => set(false));
  if (u) u.addEventListener("change", () => { state.hc.unchk = u.checked; redraw(); });
}

// ---------- 仕訳帳 ----------
function drawJournal(body, res, list) {
  const h = state.hc, cfg = state.honcho;
  const months = [["all", "1年分"], ...Array.from({ length: 12 }, (_, i) => [String(i + 1), `${i + 1}月`])];
  const es = res.entries.filter((e) => (h.month === "all" || +e.date.slice(5, 7) === +h.month)
    && (!h.unchk || e.lines.some((l) => l.src && !(cfg.checked || {})[l.src])));
  const rows = es.map((e) => {
    const drs = e.lines.filter((l) => l.side === "debit"), crs = e.lines.filter((l) => l.side === "credit");
    const n = Math.max(drs.length, crs.length);
    const memo = [e.title, e.party, ...new Set(e.lines.map((l) => l.memo).filter(Boolean))].filter(Boolean).join(" ／ ");
    let html = "";
    for (let i = 0; i < n; i++) {
      const d = drs[i], c = crs[i];
      const chg = [d, c].find((l) => l && l.src);
      html += `<tr class="${i === 0 ? "first" : ""}"><td>${i === 0 ? esc(e.date.slice(5).replace("-", "/")) : ""}</td>
        <td>${d ? lname(d) : ""}</td><td class="r num">${d ? yen(d.amount) : ""}</td>
        <td>${c ? lname(c) : ""}</td><td class="r num">${c ? yen(c.amount) : ""}</td>
        <td class="note">${i === 0 ? esc(memo) : ""}</td>
        <td style="text-align:center">${chg ? chkBox(chg.src) : ""}</td><td style="text-align:center">${chg ? `<input type="checkbox" data-inc="${esc(chg.src)}" checked>` : ""}</td>
        <td>${chg ? `<button type="button" class="sub" data-chg="${esc(chg.src)}" data-acc="${chg.accNo}" data-party="${esc(e.partyId || "")}" data-row="${esc(chg.name)}">科目変更</button>` : ""}</td></tr>`;
    }
    return html;
  }).join("");
  body.innerHTML = `<div class="monthbar"><div class="seg" id="hc-month">${months.map(([k, n]) => `<button type="button" data-m="${k}" class="${h.month === k ? "on" : ""}">${n}</button>`).join("")}</div>
      ${bulkBar()}<button type="button" class="sub" id="hc-csv-j">CSV</button>
      <span class="note">${es.length}件。「事業主借・事業主貸」は、生活の口座・現金とのやり取りを受ける科目です（自動）。</span></div>
    <section class="panel nopad"><div class="tablewrap"><table class="tbl hc">
      <thead><tr><th style="width:56px">日付</th><th>借方科目</th><th class="r">金額</th><th>貸方科目</th><th class="r">金額</th><th>摘要</th><th style="width:46px" title="目で見て確認した印">確認</th><th style="width:60px" title="外すと、決算書の経費に入れず、事業主貸・事業主借で処理します">経費に入れる</th><th style="width:90px"></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="9" class="empty">この期間の仕訳はありません。</td></tr>`}</tbody></table></div></section>${excludedPanel(res)}`;
  $("hc-month").addEventListener("click", (e) => { const b = e.target.closest("button[data-m]"); if (b) { h.month = b.dataset.m; drawJournal(body, res, list); } });
  body.querySelectorAll("button[data-chg]").forEach((b) => b.addEventListener("click", () => openChange(b.dataset)));
  wireChecks(body); wireBulk(body, () => drawJournal(body, res, list));
  $("hc-csv-j").addEventListener("click", () => {
    const out = [["日付", "借方科目", "借方金額", "貸方科目", "貸方金額", "摘要"]];
    es.forEach((e) => { const drs = e.lines.filter((l) => l.side === "debit"), crs = e.lines.filter((l) => l.side === "credit"); for (let i = 0; i < Math.max(drs.length, crs.length); i++) out.push([e.date, drs[i] ? drs[i].name : "", drs[i] ? drs[i].amount : "", crs[i] ? crs[i].name : "", crs[i] ? crs[i].amount : "", i === 0 ? [e.title, e.party].filter(Boolean).join(" ") : ""]); });
    downloadCsv(`仕訳帳_${h.year}.csv`, out);
  });
  function lname(l) { return `${esc(l.name)}${l.how === "line" ? ` <span class="tag">変更済み</span>` : l.how === "rule" ? ` <span class="tag">取引先ルール</span>` : l.how === "fallback" ? ` <span class="tag warn">未対応の科目</span>` : ""}`; }
}

// 明細の科目を、本帳簿だけで変える
function openChange(d) {
  const cfg = state.honcho;
  const acc = state.accounts.find((a) => a.no === +d.acc);
  const isRev = acc && acc.kind === "revenue";
  const opts = (isRev ? REV_ROWS : expenseRows(cfg)).concat([NONE]);
  const party = d.party && state.partiesById[d.party] ? state.partiesById[d.party].name : "";
  openModal(`<div class="dialog" role="dialog" aria-modal="true"><h2>決算書の科目を変える</h2>
    <p class="note">本帳簿の中だけの変更です。マイ帳簿の仕訳・科目は変わりません。</p>
    <p>いまの科目：<b>${esc(d.row)}</b>（マイ帳簿の科目：${esc(acc ? acc.name : "")}）</p>
    <label>変更後<select id="hc-newrow">${opts.map((o) => `<option value="${esc(o)}"${o === d.row ? " selected" : ""}>${o === NONE ? "本帳簿に入れない（事業主貸・事業主借で処理）" : esc(o)}</option>`).join("")}</select></label>
    <div style="margin:10px 0"><label><input type="radio" name="hc-scope" value="line" checked> この明細だけ</label><br>
      ${party ? `<label><input type="radio" name="hc-scope" value="rule"> 「${esc(acc.name)}」×「${esc(party)}」は、今後もずっとこの科目にする</label>` : `<span class="note">取引先が入っていない明細は「この明細だけ」になります。</span>`}</div>
    <div class="actions"><button type="button" class="sub" id="hc-cx">やめる</button><button type="button" class="primary" id="hc-ok2">変更する</button></div></div>`);
  $("hc-cx").onclick = closeModal;
  $("hc-ok2").onclick = async () => {
    const row = $("hc-newrow").value;
    const scope = (document.querySelector('input[name="hc-scope"]:checked') || {}).value || "line";
    if (scope === "rule") {
      cfg.rules = (cfg.rules || []).filter((r) => !(r.accNo === +d.acc && r.partyId === d.party));
      cfg.rules.push({ accNo: +d.acc, partyId: d.party, row });
    } else {
      cfg.overrides = { ...(cfg.overrides || {}), [d.chg]: row };
    }
    try { await saveHoncho(); } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); return; }
    closeModal(); renderHoncho();
  };
}

// ---------- 総勘定元帳 ----------
const ALL_EXP = "__allexp";
function ledgerTable(name, res, cfg, unchk) {
  const L = ledgerOf(name, res, cfg);
  const items = L.items.filter((i) => !unchk || !i.src || !(cfg.checked || {})[i.src]);
  const closing = L.items.length ? L.items[L.items.length - 1].bal : L.open;
  return `<section class="panel nopad" style="margin-bottom:12px"><div class="panel-head"><h3><span class="bar"></span>${esc(name)}</h3><span class="note">${L.side === "debit" ? "借方に増える科目" : "貸方に増える科目"}・期末残高 ¥${yen(closing)}</span></div>
    <div class="tablewrap"><table class="tbl hc"><thead><tr><th style="width:56px">日付</th><th>相手の科目</th><th>摘要</th><th class="r">借方</th><th class="r">貸方</th><th class="r">残高</th><th style="width:46px">確認</th><th style="width:60px">経費に入れる</th></tr></thead><tbody>
      <tr class="sub"><td></td><td colspan="4">期首</td><td class="r num">${yen(L.open)}</td><td></td><td></td></tr>
      ${items.map((i) => `<tr><td>${esc(i.date.slice(5).replace("-", "/"))}</td><td>${esc(i.other)}</td><td class="note">${esc([i.party, i.memo].filter(Boolean).join(" ／ "))}</td><td class="r num">${i.side === "debit" ? yen(i.amount) : ""}</td><td class="r num">${i.side === "credit" ? yen(i.amount) : ""}</td><td class="r num">${yen(i.bal)}</td><td style="text-align:center">${i.src ? chkBox(i.src) : ""}</td><td style="text-align:center">${i.src ? `<input type="checkbox" data-inc="${esc(i.src)}" checked>` : ""}</td></tr>`).join("") || `<tr><td colspan="8" class="empty">動きはありません。</td></tr>`}
      </tbody></table></div></section>`;
}
function drawLedger(body, res) {
  const h = state.hc, cfg = state.honcho;
  const exps = expenseRows(cfg).filter((n) => res.rows.some((r) => r.name === n && (r.dr || r.cr)));
  const names = [...new Set([...BS_ORDER.filter((n) => res.rows.some((r) => r.name === n)), ...res.rows.filter((r) => r.kind === "revenue").map((r) => r.name), ...exps])];
  if (h.acc !== ALL_EXP && !names.includes(h.acc)) h.acc = names[0] || "";
  const shown = h.acc === ALL_EXP ? exps : h.acc ? [h.acc] : [];
  body.innerHTML = `<div class="monthbar"><label>科目 <select id="hc-acc"><option value="${ALL_EXP}"${h.acc === ALL_EXP ? " selected" : ""}>（経費をすべて、科目ごとに並べる）</option>${names.map((n) => `<option${n === h.acc ? " selected" : ""}>${esc(n)}</option>`).join("")}</select></label>
      ${bulkBar()}</div>${shown.map((n) => ledgerTable(n, res, cfg, h.unchk)).join("") || `<p class="note">動きのある科目がありません。</p>`}`;
  $("hc-acc").addEventListener("change", (e) => { h.acc = e.target.value; drawLedger(body, res); });
  wireChecks(body); wireBulk(body, () => drawLedger(body, res));
}


// 診断：その年の明細の「事業／生活」の付き方を数える（本帳簿に拾われない理由を探すため）
function diagHtml(list, year, open) {
  const ys = String(year);
  const cnt = {}; let nv = 0, nl = 0, kinds = {};
  const accCnt = {};
  (list || []).forEach((v) => {
    if (!v.date || v.date.slice(0, 4) !== ys) return;
    nv++; kinds[v.kind || "(通常)"] = (kinds[v.kind || "(通常)"] || 0) + 1;
    (v.lines || []).forEach((l) => {
      const a = state.accountsById[l.accId];
      if (!a) { cnt["科目なし"] = (cnt["科目なし"] || 0) + 1; return; }
      nl++;
      const k = (a.kind === "expense" ? "経費" : a.kind === "revenue" ? "収益" : "資産・負債") + " ／ biz=" + JSON.stringify(l.biz);
      cnt[k] = (cnt[k] || 0) + 1;
      if (a.kind === "expense") { const t = (accCnt[a.no + " " + a.name] = accCnt[a.no + " " + a.name] || { biz: 0, other: 0 }); if (l.biz === "biz") t.biz++; else t.other++; }
    });
  });
  const rows = Object.entries(cnt).sort().map(([k, n]) => `<tr><td>${esc(k)}</td><td class="r num">${n}</td></tr>`).join("");
  const arows = Object.entries(accCnt).sort().map(([k, t]) => `<tr><td>${esc(k)}</td><td class="r num">${t.biz}</td><td class="r num">${t.other}</td></tr>`).join("");
  return `<details style="margin:10px 0"${open ? " open" : ""}><summary class="note">診断（${year}年：伝票 ${nv}件・明細 ${nl}行）</summary>
    <section class="panel nopad" style="max-width:640px"><table class="tbl hc"><thead><tr><th>明細の種類 ／ 事業・生活の値</th><th class="r">行数</th></tr></thead><tbody>${rows}</tbody></table></section>
    <section class="panel nopad" style="max-width:640px;margin-top:8px"><table class="tbl hc"><thead><tr><th>経費の科目</th><th class="r">事業</th><th class="r">事業でない</th></tr></thead><tbody>${arows || `<tr><td colspan="3" class="empty">経費の明細がありません</td></tr>`}</tbody></table></section>
    <p class="note">伝票の種類：${esc(Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join("、"))}</p></details>`;
}

// ---------- 損益計算書（決算書1ページ目の形） ----------
function drawPL(body, res, list) {
  const cfg = state.honcho, P = plOf(res, cfg);
  const r = (n, v, cls) => `<tr class="${cls || ""}"><td>${esc(n)}</td><td class="r num">${yen(v)}</td></tr>`;
  const left = P.fixed.slice(0, 9), mid = P.fixed.slice(9);
  const cs = P.custom;
  body.innerHTML = `<p class="note">事業用の売上と経費だけの損益計算書です。決算書の1ページ目と同じ並びで、金額は本帳簿（外した明細を除く）から計算しています。</p>
    <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px;align-items:start">
    <section class="panel nopad"><div class="tablewrap"><table class="tbl hc"><thead><tr><th>科目</th><th class="r">金額（円）</th></tr></thead><tbody>
      ${r("① 売上（収入）金額（雑収入を含む）", P.income, "sub")}
      ${r("　売上", P.sales)}${r("　雑収入", P.misc)}
      ${r("⑦ 差引金額（①−⑥）　※仕入はなし", P.income, "sub")}
      <tr class="grp"><td colspan="2">経費（⑧〜）</td></tr>
      ${P.fixed.map((x) => r(x.name, x.amt)).join("")}
      ${cs.map((x) => r(x.name + "（空欄行）", x.amt)).join("")}
      ${r(MISC, P.zappi)}
      ${r("㉜ 経費 計", P.expTotal, "sub")}
      ${r("㉝ 差引金額（⑦−㉜）＝ 青色申告特別控除前の所得金額", P.net, "tot")}
      ${r("㊹ 青色申告特別控除額（上限65万円）", P.deduction)}
      ${r("㊺ 所得金額（㊸−㊹）", P.taxable, "tot")}
    </tbody></table></div></section>
    <section class="panel nopad"><div class="tablewrap"><table class="tbl hc"><thead><tr><th>月</th><th class="r">売上（収入）金額</th></tr></thead><tbody>
      ${P.monthly.map((v, i) => r(`${i + 1}月`, v)).join("")}${r("計", P.monthly.reduce((a, b) => a + b, 0), "sub")}
    </tbody></table></div></section></div>
    ${P.expTotal === 0 ? `<div class="warnbadge" style="margin:10px 0;display:block">経費の合計が0円です。下の「診断」で、マイ帳簿の事業印の付き方を確認してください。</div>` : ""}
    ${diagHtml(list, state.hc.year, P.expTotal === 0)}
    <p class="note">空欄行は ${cs.length} / ${MAX_CUSTOM} 行を使っています。経費の合計が思ったより少ないときは、仕訳帳・元帳で「経費に入れる」から外した明細がないか、マイ帳簿で「事業」印が付いているかを見てください。</p>`;
}

// ---------- 試算表 ----------
function drawTrial(body, res) {
  const cfg = state.honcho;
  const row = (r) => `<tr><td>${esc(r.name)}</td><td class="r num">${num(r.open)}</td><td class="r num">${num(r.dr)}</td><td class="r num">${num(r.cr)}</td><td class="r num" style="font-weight:700">${num(r.bal)}</td></tr>`;
  const grp = (title, rs) => rs.length ? `<tr class="grp"><td colspan="5">${title}</td></tr>${rs.map(row).join("")}` : "";
  const byOrder = (names) => names.map((n) => res.rows.find((r) => r.name === n)).filter(Boolean);
  const exp = expenseRows(cfg).map((n) => res.rows.find((r) => r.name === n)).filter(Boolean);
  const assets = byOrder(["売掛金", "その他の預金", "工具器具備品", "車両運搬具", "ソフトウェア", "一括償却資産", "事業主貸"]);
  const liab = byOrder(["未払費用", "事業主借", "元入金"]);
  const rev = REV_ROWS.map((n) => res.rows.find((r) => r.name === n)).filter(Boolean);
  const gapOk = res.gap === 0 && res.totalDr === res.totalCr;
  body.innerHTML = `<section class="panel nopad"><div class="tablewrap"><table class="tbl hc"><thead><tr><th>科目</th><th class="r">期首</th><th class="r">借方</th><th class="r">貸方</th><th class="r">残高</th></tr></thead><tbody>
    ${grp("資産・事業主貸", assets)}${grp("負債・資本", liab)}${grp("収益（売上）", rev)}${grp("経費（決算書の行）", exp)}
    <tr class="sub"><td>収益 − 経費（事業所得・青色申告特別控除前）</td><td></td><td></td><td></td><td class="r num" style="font-weight:700">${yen(res.net)}</td></tr>
    <tr class="${gapOk ? "sub" : "tot"}"><td>貸借の確認：資産 − （負債・資本 ＋ 所得）</td><td></td><td class="r num">${yen(res.totalDr)}</td><td class="r num">${yen(res.totalCr)}</td><td class="r num">${res.gap === 0 ? "一致 ✓" : yen(res.gap)}</td></tr>
    </tbody></table></div></section>
    <p class="note">2025年分の決算書との見比べ：経費の計は ¥489,070、事業所得は ¥339,246 でした。</p>`;
}


// ---------- 決算書（入力用）：4ページ分の数字。クリックでコピー ----------
const cp = (v) => `<span class="cp" data-cp="${Math.round(v)}" title="クリックで数字をコピー">${yen(Math.round(v))}</span>`;
function drawForms(body, res) {
  const cfg = state.honcho, y = state.hc.year, P = plOf(res, cfg), SD = salesDetail(res), DT = deprTable(y, state.assets, state.accountsById), B = bsOf(res, cfg);
  const T = (head, rows) => `<section class="panel nopad" style="margin-bottom:14px"><div class="panel-head"><h3><span class="bar"></span>${head}</h3></div><div class="tablewrap"><table class="tbl hc"><tbody>${rows}</tbody></table></div></section>`;
  const R = (label, v, cls) => `<tr class="${cls || ""}"><td>${label}</td><td class="r num" style="width:150px">${typeof v === "number" ? cp(v) : v}</td></tr>`;
  const fx = P.fixed.map((x) => R(`${circOf(x.name)} ${esc(x.name)}`, x.amt));
  const cs = [...P.custom.map((x, i) => R(`${25 + i} ${esc(x.name)}（空欄行）`, x.amt)), ...Array.from({ length: MAX_CUSTOM - P.custom.length }, (_, i) => R(`${25 + P.custom.length + i} （空欄）`, "<span class=\"muted\">―</span>"))];
  const p1 = T(`1ページ目：損益計算書（${y}年1月1日〜12月31日）`, [
    R("① 売上（収入）金額（雑収入を含む）", P.income, "sub"), R("⑦ 差引金額", P.income), ...fx, ...cs, R("31 雑費", P.zappi), R("32 経費 計", P.expTotal, "sub"),
    R("33 差引金額（青色申告特別控除前の所得金額）", P.net, "tot"), R("43 青色申告特別控除前の所得金額", P.net), R("44 青色申告特別控除額", P.deduction), R("45 所得金額", P.taxable, "tot")].join(""));
  const p2 = T("2ページ目：月別売上（収入）金額・青色申告特別控除額の計算", [
    ...P.monthly.map((v, i) => R(`${i + 1}月　売上（収入）金額`, v)), R("計", P.monthly.reduce((a, b) => a + b, 0), "sub"),
    R("⑦ 青色申告特別控除前の所得金額", P.net), R("⑧ 65万円と⑥のいずれか少ない方の金額（不動産所得なし）", Math.min(650000, Math.max(0, P.net))), R("⑨ 青色申告特別控除額", P.deduction, "tot")].join(""));
  const p3a = T("3ページ目：売上（収入）金額の明細", [
    ...SD.top.map(([n, v]) => R(esc(n), v)), R("上記以外の売上先の計（雑収入を含む）", SD.other), R("計", SD.total, "sub")].join(""));
  const p3b = DT.length ? `<section class="panel nopad" style="margin-bottom:14px"><div class="panel-head"><h3><span class="bar"></span>3ページ目：減価償却費の計算</h3></div><div class="tablewrap"><table class="tbl hc"><thead><tr><th>名称</th><th>取得年月</th><th class="r">取得価額</th><th class="r">償却の基礎</th><th>方法</th><th class="r">耐用年数</th><th class="r">償却率</th><th class="r">期間(月)</th><th class="r">本年分の償却費</th><th class="r">事業専用割合</th><th class="r">必要経費算入額</th><th class="r">未償却残高</th></tr></thead><tbody>${DT.map((d) => `<tr><td>${esc(d.name)}</td><td>${d.ym}</td><td class="r num">${cp(d.cost)}</td><td class="r num">${cp(d.base)}</td><td>${d.method}</td><td class="r num">${d.life}</td><td class="r num">${d.rate}</td><td class="r num">${d.months}</td><td class="r num">${cp(d.dep)}</td><td class="r num">${d.ratio}%</td><td class="r num">${cp(d.expense)}</td><td class="r num">${cp(d.remain)}</td></tr>`).join("")}</tbody></table></div></section>` : T("3ページ目：減価償却費の計算", `<tr><td class="note">税法で償却する資産はありません。</td></tr>`);
  const bs = (n, o, e) => `<tr><td>${esc(n)}</td><td class="r num" style="width:130px">${o === null ? "" : cp(o)}</td><td class="r num" style="width:130px">${e === null ? "" : cp(e)}</td></tr>`;
  const p4 = `<section class="panel nopad" style="margin-bottom:14px"><div class="panel-head"><h3><span class="bar"></span>4ページ目：貸借対照表（${y}年1月1日・12月31日）</h3></div><div class="tablewrap"><table class="tbl hc"><thead><tr><th>資産の部</th><th class="r">期首</th><th class="r">期末</th></tr></thead><tbody>
    ${B.A.filter((r) => r.open || r.end || ["現金", "その他の預金", "売掛金"].includes(r.name)).map((r) => bs(r.name, r.open, r.end)).join("")}${bs("事業主貸", null, B.kashi)}<tr class="sub"><td>合計</td><td class="r num">${cp(B.aOpen)}</td><td class="r num">${cp(B.aEnd)}</td></tr></tbody>
    <thead><tr><th>負債・資本の部</th><th class="r">期首</th><th class="r">期末</th></tr></thead><tbody>
    ${B.L.map((r) => bs(r.name, r.open, r.end)).join("")}${bs("事業主借", null, B.kari)}${bs("元入金", B.jin.open, B.jin.end)}${bs("青色申告特別控除前の所得金額", null, B.net)}<tr class="${B.aOpen === B.lOpen && B.aEnd === B.lEnd ? "sub" : "tot"}"><td>合計${B.aOpen === B.lOpen && B.aEnd === B.lEnd ? "（資産と一致 ✓）" : "（資産と合いません）"}</td><td class="r num">${cp(B.lOpen)}</td><td class="r num">${cp(B.lEnd)}</td></tr></tbody></table></div></section>`;
  body.innerHTML = `<div class="monthbar"><span class="note">申告書作成コーナーに入力する数字を、決算書の並びで出しています。数字をクリックするとコピーできます。</span><span class="spacer"></span><button type="button" class="sub" id="hc-csv-forms">CSVで保存</button></div>${p1}${p2}${p3a}${p3b}${p4}`;
  body.querySelectorAll(".cp").forEach((c) => c.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(c.dataset.cp); c.classList.add("copied"); setTimeout(() => c.classList.remove("copied"), 700); } catch (e) { showError("コピーできませんでした。数字を選んでコピーしてください。"); }
  }));
  $("hc-csv-forms").addEventListener("click", () => {
    const rows = [["項目", "金額"], ...P.fixed.map((x) => [x.name, x.amt]), ...P.custom.map((x) => [x.name, x.amt]), ["雑費", P.zappi], ["経費計", P.expTotal], ["売上（収入）金額", P.income], ["青色申告特別控除前の所得金額", P.net], ["青色申告特別控除額", P.deduction], ["所得金額", P.taxable]];
    downloadCsv(`決算書_${y}.csv`, rows);
  });
}
function downloadCsv(name, rows) {
  const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const blob = new Blob(["\ufeff" + rows.map((r) => r.map(q).join(",")).join("\r\n")], { type: "text/csv" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- 科目の対応表 ----------
function drawMap(body, res, list) {
  const cfg = state.honcho;
  const used = {};
  (list || []).forEach((v) => {
    if (!v.date || v.date.slice(0, 4) !== String(state.hc.year) || v.deleted) return;
    (v.lines || []).forEach((l) => { if (l.biz === "biz") used[l.accId] = (used[l.accId] || 0) + 1; });
  });
  const accs = state.accounts.filter((a) => (a.kind === "expense" || a.kind === "revenue") && !a.hidden);
  const showAcc = (a) => used[a.id] || DEFAULT_MAP[a.no] || (cfg.map || {})[a.no];
  const cur = (a) => (cfg.map || {})[a.no] || DEFAULT_MAP[a.no] || (a.kind === "revenue" ? "雑収入" : MISC);
  const sel = (a) => {
    const opts = (a.kind === "revenue" ? REV_ROWS : expenseRows(cfg)).concat([NONE]);
    return `<select data-acc="${a.no}">${opts.map((o) => `<option value="${esc(o)}"${o === cur(a) ? " selected" : ""}>${o === NONE ? "対象外（事業主貸・借）" : esc(o)}</option>`).join("")}</select>`;
  };
  const tr = (a) => `<tr><td>${a.no} ${esc(a.name)}</td><td>${sel(a)}${!DEFAULT_MAP[a.no] && !(cfg.map || {})[a.no] ? ` <span class="tag warn">未設定（${a.kind === "revenue" ? "雑収入" : MISC}）</span>` : ""}</td><td class="r num note">${used[a.id] ? `${used[a.id]}明細` : ""}</td></tr>`;
  const main = accs.filter(showAcc), rest = accs.filter((a) => !showAcc(a));
  const cs = customRows(cfg);
  body.innerHTML = `<p class="note">マイ帳簿の科目が、決算書のどの行になるかを決めます。ここを変えても、毎日の記帳・マイ帳簿の集計は変わりません（決算書の経費だけが変わります）。</p>
    <section class="panel nopad"><div class="tablewrap"><table class="tbl hc"><thead><tr><th style="width:36%">マイ帳簿の科目</th><th>決算書の行</th><th class="r">${state.hc.year}年の事業印</th></tr></thead><tbody>${main.map(tr).join("")}</tbody></table></div></section>
    ${rest.length ? `<details style="margin:10px 0"><summary class="note">その他の科目（事業印の明細がまだない）</summary><div class="tablewrap"><table class="tbl hc"><tbody>${rest.map(tr).join("")}</tbody></table></div></details>` : ""}
    <section class="panel" style="padding:10px 14px;margin-top:12px"><h3 style="margin:0 0 6px">決算書の空欄行（最大${MAX_CUSTOM}行・いま${cs.length}行）</h3>
      <div id="hc-custom">${cs.map((c, i) => `<input data-ci="${i}" value="${esc(c)}" style="width:170px;margin-right:6px">`).join("")}
      ${cs.length < MAX_CUSTOM ? `<button type="button" class="sub" id="hc-addrow">＋行を足す</button>` : ""}</div>
      <p class="note">名前を直すと、対応表と変更済みの明細も新しい名前に付け替わります。</p></section>
    ${(cfg.rules || []).length ? `<section class="panel" style="padding:10px 14px;margin-top:12px"><h3 style="margin:0 0 6px">取引先ごとのルール</h3>${cfg.rules.map((r, i) => `<div>${esc((state.accounts.find((a) => a.no === r.accNo) || {}).name || r.accNo)} × ${esc((state.partiesById[r.partyId] || {}).name || "")} → <b>${esc(r.row)}</b> <button type="button" class="sub" data-delrule="${i}">解除</button></div>`).join("")}</section>` : ""}`;
  body.querySelectorAll("select[data-acc]").forEach((s) => s.addEventListener("change", async () => {
    cfg.map = { ...(cfg.map || {}), [s.dataset.acc]: s.value };
    await persist();
  }));
  body.querySelectorAll("input[data-ci]").forEach((inp) => inp.addEventListener("change", async () => {
    const i = +inp.dataset.ci, old = cs[i], nv = inp.value.trim();
    if (!nv || nv === old || expenseRows(cfg).includes(nv) || REV_ROWS.includes(nv)) { inp.value = old; return; }
    cfg.custom = cs.map((c, k) => (k === i ? nv : c));
    const ren = (x) => (x === old ? nv : x);
    cfg.map = Object.fromEntries(Object.entries(cfg.map || {}).map(([k, v]) => [k, ren(v)]));
    cfg.overrides = Object.fromEntries(Object.entries(cfg.overrides || {}).map(([k, v]) => [k, ren(v)]));
    cfg.rules = (cfg.rules || []).map((r) => ({ ...r, row: ren(r.row) }));
    // 既定の対応で空欄行を指していた分も、名前を付け替える
    Object.entries(DEFAULT_MAP).forEach(([k, v]) => { if (v === old && !(cfg.map || {})[k]) cfg.map[k] = nv; });
    await persist();
  }));
  const add = $("hc-addrow");
  if (add) add.addEventListener("click", async () => {
    let n = "新しい行", k = 1;
    while (expenseRows(cfg).includes(n)) n = "新しい行" + ++k;
    cfg.custom = [...cs, n]; await persist();
  });
  body.querySelectorAll("button[data-delrule]").forEach((b) => b.addEventListener("click", async () => { cfg.rules.splice(+b.dataset.delrule, 1); await persist(); }));
  async function persist() {
    try { await saveHoncho(); } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); return; }
    renderHoncho();
  }
}

// ---------- 償却資産 ----------
function drawAssets(body) {
  const y = state.hc.year, cfg = state.honcho;
  const list = (state.assets || []).filter((a) => isBizAsset(a, state.accountsById));
  const tr = (a) => {
    const t = treatOf(a), pre = (a.acquiredDate || "") < `${FIRST_YEAR}-01-01`;
    const d = deprOfYear(a, t, y);
    return `<tr><td>${esc(a.name)}</td><td>${esc(a.acquiredDate || "")}</td><td class="r num">${yen(a.amount || 0)}</td>
      <td>${pre ? `<span class="note">対象外（${FIRST_YEAR}年より前の取得分は、2025年までの決算書の扱い）</span>` : `<select data-as="${a.id}">${Object.entries(TREAT).map(([k, n]) => `<option value="${k}"${k === t ? " selected" : ""}>${n}${k === defaultTreat(a) ? "（初期値）" : ""}</option>`).join("")}</select>`}</td>
      <td>${!pre && t === "depreciate" ? `<input data-life="${a.id}" value="${a.usefulLife || 5}" inputmode="numeric" style="width:44px">年` : ""}</td>
      <td class="r num">${pre ? "" : yen(t === "expense" ? ((a.acquiredDate || "").slice(0, 4) === String(y) ? a.amount : 0) : d)}</td></tr>`;
  };
  body.innerHTML = `<p class="note">事業用の償却資産について、青色申告での扱いを選びます。初期値は、30万円未満は「取得年に全額経費」、30万円以上は「税法で償却」です。月割り償却の仕訳（マイ帳簿）は、本帳簿には出しません。</p>
    <section class="panel nopad"><div class="tablewrap"><table class="tbl hc"><thead><tr><th>品名</th><th>取得日</th><th class="r">取得額</th><th>本帳簿での扱い</th><th>耐用年数</th><th class="r">${y}年の経費</th></tr></thead><tbody>
      ${list.map(tr).join("") || `<tr><td colspan="6" class="empty">事業用の償却資産はありません。</td></tr>`}</tbody></table></div></section>
    <p class="note">30万円未満の「取得年に全額経費」（青色申告の特例）は、1年の合計が300万円までです。耐用年数は、パソコンなどは4〜5年、自社で使うソフトは5年が目安です（申告前に確認してください）。</p>`;
  body.querySelectorAll("select[data-as]").forEach((s) => s.addEventListener("change", async () => { await saveAsset(s.dataset.as, { taxTreatment: s.value }); }));
  body.querySelectorAll("input[data-life]").forEach((s) => s.addEventListener("change", async () => {
    const n = Math.max(1, parseInt(s.value, 10) || 5); await saveAsset(s.dataset.life, { usefulLife: n }); }));
}
async function saveAsset(id, patch) {
  try { await updateDoc(doc(col("assets"), id), { ...patch, updatedAt: serverTimestamp() }); }
  catch (err) { showError("保存できませんでした：" + (err.code || err.message)); return; }
  const a = state.assets.find((x) => x.id === id); if (a) Object.assign(a, patch);
  renderHoncho();
}

// ---------- 期首繰越 ----------
function drawOpen(body, res) {
  const y = state.hc.year, cfg = state.honcho;
  const manual = !!(cfg.openings || {})[y];
  const o = res.open;
  const F = [["売掛金", "売掛金（Uber・Rocket Now）"], ["その他の預金", "その他の預金（名古屋）"], ["未払費用", "未払費用"], ["元入金", "元入金"]];
  const gap = (o.売掛金 || 0) + (o.その他の預金 || 0) - (o.未払費用 || 0) - (o.元入金 || 0);
  body.innerHTML = `<p class="note">${y}年1月1日の残高です。${y === FIRST_YEAR ? "2025年分の決算書（令和7年分）の期末の数字です。" : manual ? "手で入れた数字を使っています。" : "前の年の期末から自動で引き継いでいます。"}</p>
    <section class="panel" style="padding:12px 16px;max-width:560px"><table class="tbl"><tbody>
      ${F.map(([k, n]) => `<tr><td>${n}</td><td class="r"><input data-op="${k}" value="${o[k] || 0}" inputmode="numeric" style="width:120px;text-align:right" ${y === FIRST_YEAR || manual ? "" : "disabled"}></td></tr>`).join("")}
      <tr class="sub"><td>借方 − 貸方</td><td class="r num">${gap === 0 ? "一致 ✓" : yen(gap)}</td></tr></tbody></table>
      ${y === FIRST_YEAR || manual ? `<div class="actions"><button type="button" class="primary" id="hc-opsave">保存する</button></div>` : `<div class="actions"><button type="button" class="sub" id="hc-opmanual">手で入れ直す</button></div>`}
    </section>
    <p class="note">「その他の預金」は名古屋の口座です。2026年も事業の資産として持ち続け、入出金はすべて本帳簿に入ります（旧シートと同じ扱い）。</p>
    <p class="note">元入金 ＝ 前年の元入金 ＋ 所得 ＋ 事業主借 − 事業主貸 で求めます（2025年：24,934 ＋ 339,246 ＋ 520,929 − 863,565 ＝ 21,544）。</p>`;
  const sv = $("hc-opsave");
  if (sv) sv.addEventListener("click", async () => {
    const out = {};
    body.querySelectorAll("input[data-op]").forEach((i) => { const n = parseInt(String(i.value).replace(/[^\d-]/g, ""), 10) || 0; if (n) out[i.dataset.op] = n; });
    cfg.openings = { ...(cfg.openings || {}), [y]: out };
    try { await saveHoncho(); } catch (err) { showError("保存できませんでした：" + (err.code || err.message)); return; }
    renderHoncho();
  });
  const mn = $("hc-opmanual");
  if (mn) mn.addEventListener("click", async () => { cfg.openings = { ...(cfg.openings || {}), [y]: { ...o } }; await saveHoncho(); renderHoncho(); });
}
