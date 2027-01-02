// 年間の表（I9b）：1月〜12月を横に並べた P/L・試算表（損益）・C/F。印刷は横向き
import { state, loadAllVouchers } from "./state.js?v=0.2I73";
import { $, esc, yen, showError } from "./util.js?v=0.2I73";
import { CATEGORIES } from "./seed.js?v=0.2I73";
import { computeTrial } from "./trial.js?v=0.2I73";
import { plCalc, bsAt, ASSET_CATS, LIAB_CATS } from "./statements.js?v=0.2I73";
import { computeCF, CF_ROWS, cashBalance } from "./cashflow.js?v=0.2I73";
import { simulateYear, simulateMonth, loadSimCtx, MODES } from "./simulator.js?v=0.2I73";

const STAGES = [
  [1, "Ⅰ 事業"], [2, "Ⅱ 給与・その他の収入"], [3, "Ⅲ 税金・社会保険"], [4, "Ⅴ 生活費"], [5, "Ⅵ 評価・特別損益"]
];
const GROUPS = [["op", "営業CF（日々のお金の出入り）", "営業CF 計"], ["inv", "投資CF（証券・仮想通貨・固定資産）", "投資CF 計"], ["fin", "財務CF（借入・返済）", "財務CF 計"]];
const VIEWS = [["pl", "年間P/L"], ["tb", "年間試算表（損益）"], ["cf", "年間C/F"], ["bs", "年間B/S（月末残高）"], ["sim", "シミュレーション"], ["simm", "月別の予定"]];

const num = (n) => (n === 0 ? `<span class="muted">・</span>` : (n < 0 ? "-" : "") + yen(Math.abs(n)));
const yr = () => { if (!state.an) state.an = { year: null, view: "pl", scope: "all", mode: "confirmed" }; if (!state.an.year) state.an.year = parseInt(state.month.split(".")[0], 10); return state.an; };
const mIdx = (y, m) => y * 12 + m; // m = 0..11

export async function renderAnnual() {
  $("view").innerHTML = `<div class="placeholder">1年分を計算しています…</div>`;
  let list;
  try { list = await loadAllVouchers(); }
  catch (err) { showError("仕訳の読み込みに失敗しました：" + (err.code || err.message)); return; }
  if (state.tab !== "annual") return;
  if (yr().view === "sim" || yr().view === "simm") { try { state.simCtx = await loadSimCtx(list); } catch (err) { showError("予定の読み込みに失敗しました：" + (err.code || err.message)); } }
  draw(list);
}

// 12か月＋合計の行を作る。vals は 12個の数、total は合計欄（省略時は合計）
function row(label, vals, cls, total, extra) {
  const tot = total === undefined ? vals.reduce((s, x) => s + x, 0) : total;
  return { label, vals, tot, cls: cls || "", extra: extra || "" };
}
const rowHtml = (r) => `<tr class="${r.cls}"><td class="an-l">${r.extra}${esc(r.label)}</td>${r.vals.map((v) => `<td class="r num">${num(v)}</td>`).join("")}<td class="r num an-t">${num(r.tot)}</td></tr>`;
const grpHtml = (t) => `<tr class="grp"><td colspan="14">${esc(t)}</td></tr>`;

function buildPL(list, y, scope) {
  const cols = []; for (let m = 0; m < 12; m++) cols.push(plCalc(list, state.accountsById, mIdx(y, m), mIdx(y, m), scope));
  const rows = [];
  const itemRows = (st, kind) => {
    const ids = new Set(); cols.forEach((c) => Object.keys(c.items[st]).forEach((k) => ids.add(k)));
    const sg = st === 5 && kind === "expense" ? -1 : 1; // 評価・特別損益は、損をマイナスで表す
    return [...ids].map((id) => state.accountsById[id]).filter((a) => a && (!kind || a.kind === kind)).sort((a, b) => a.no - b.no)
      .map((a) => row(`${a.no} ${a.name}`, cols.map((c) => (c.items[st][a.id] ? c.items[st][a.id].amt * sg : 0)), "")).filter((r) => r.vals.some((x) => x));
  };
  const t = (k) => cols.map((c) => c.t[k]);
  rows.push(grpHtml(STAGES[0][1])); rows.push(...itemRows(1, "revenue").map(rowHtml)); rows.push(rowHtml(row("売上 計", t("rev1"), "sub"))); rows.push(...itemRows(1, "expense").map(rowHtml)); rows.push(rowHtml(row("事業の経費 計", t("exp1"), "sub"))); rows.push(rowHtml(row("事業利益", t("p1"), "sub")));
  rows.push(grpHtml(STAGES[1][1])); rows.push(...itemRows(2).map(rowHtml)); rows.push(rowHtml(row("税引前の収入 計（Ⅰ＋Ⅱ）", t("pre"), "sub")));
  rows.push(grpHtml(STAGES[2][1])); rows.push(...itemRows(3).map(rowHtml)); const fam = (r) => r.label.startsWith("76 ");
  rows.push(grpHtml("Ⅳ 家計費（生活費支給）")); rows.push(...itemRows(4).filter(fam).map(rowHtml)); rows.push(rowHtml(row("手取り（Ⅰ＋Ⅱ−Ⅲ−Ⅳ）", t("take"), "sub")));
  rows.push(grpHtml(STAGES[3][1])); rows.push(...itemRows(4).filter((r) => !fam(r)).map(rowHtml)); rows.push(rowHtml(row("生活費 計", t("life"), "sub"))); rows.push(rowHtml(row("貯蓄・投資に回せた額", t("save"), "sub")));
  rows.push(grpHtml(STAGES[4][1])); rows.push(...itemRows(5, "revenue").map(rowHtml)); rows.push(...itemRows(5, "expense").map(rowHtml)); rows.push(rowHtml(row("当期の純損益", t("net"), "tot")));
  return { rows, csv: null };
}

function buildTB(list, y, scope) {
  const cols = []; for (let m = 0; m < 12; m++) {
    const lst = scope === "all" ? list : list.map((v) => ({ ...v, lines: (v.lines || []).filter((l) => { const a = state.accountsById[l.accId]; return a && (a.kind === "revenue" || a.kind === "expense") && ((l.biz === "biz") === (scope === "biz")); }) }));
    cols.push(computeTrial(lst, state.accountsById, mIdx(y, m), mIdx(y, m)).rows);
  }
  const rows = [];
  let rev = new Array(12).fill(0), exp = new Array(12).fill(0);
  [["revenue", "収益"], ["expense", "経費"]].forEach(([kind, kn]) => {
    rows.push(grpHtml(kn));
    CATEGORIES.forEach((cat) => {
      const accs = Object.values(state.accountsById).filter((a) => a.kind === kind && a.category === cat).sort((a, b) => a.no - b.no);
      const rs = accs.map((a) => row(`${a.no} ${a.name}`, cols.map((c) => (c[a.id] ? c[a.id].bal : 0)))).filter((r) => r.vals.some((x) => x));
      if (!rs.length) return;
      rows.push(`<tr class="grp2"><td colspan="14">${esc(cat)}</td></tr>`);
      rows.push(...rs.map(rowHtml));
      const sums = cols.map((_, i) => rs.reduce((s, r) => s + r.vals[i], 0));
      rows.push(rowHtml(row(cat + " 計", sums, "sub")));
      sums.forEach((v, i) => { if (kind === "revenue") rev[i] += v; else exp[i] += v; });
    });
    rows.push(rowHtml(row(kn + " 合計", kind === "revenue" ? rev : exp, "sub")));
  });
  rows.push(rowHtml(row("収益 − 経費（純損益）", rev.map((v, i) => v - exp[i]), "tot")));
  return { rows };
}

function buildCF(list, y) {
  const res = []; for (let m = 0; m < 12; m++) res.push(computeCF(list, state.accountsById, mIdx(y, m), mIdx(y, m)));
  const end = []; const start = [];
  const prevEnd = cashBalance(list, state.accountsById, mIdx(y, 0) - 1);
  for (let m = 0; m < 12; m++) { end.push(cashBalance(list, state.accountsById, mIdx(y, m))); start.push(m === 0 ? prevEnd : end[m - 1]); }
  const rows = [];
  rows.push(rowHtml(row("月初の現金・預金", start, "sub", start[0])));
  GROUPS.forEach(([g, title, sumLabel]) => {
    rows.push(grpHtml(title));
    CF_ROWS.filter((r) => r.group === g).forEach((r) => {
      const rr = row(r.label, res.map((x) => x.rows[r.key].total));
      if (rr.vals.some((v) => v)) rows.push(rowHtml(rr));
    });
    rows.push(rowHtml(row(sumLabel, res.map((x) => x.g[g]), "sub")));
  });
  rows.push(rowHtml(row("お金の増減（営業＋投資＋財務）", res.map((x) => x.net), "sub")));
  rows.push(rowHtml(row("開始残高の登録（元入金の仕訳）", res.map((x) => x.opening))));
  rows.push(rowHtml(row("月末の現金・預金", end, "tot", end[11])));
  const diff = res.map((x, i) => start[i] + x.net + x.opening - end[i]);
  const ok = diff.every((d) => d === 0);
  rows.push(`<tr class="${ok ? "sub" : "tot"}"><td class="an-l">残高の突き合わせ（月初＋増減＋開始残高−月末）</td><td colspan="13" class="r">${ok ? "毎月 一致 ✓" : "合わない月があります：" + diff.map((d, i) => d ? `${i + 1}月 ${yen(d)}` : "").filter(Boolean).join("、")}</td></tr>`);
  return { rows };
}

function buildBS(list, y) {
  const bs = []; for (let m = 0; m < 12; m++) bs.push(bsAt(list, state.accountsById, mIdx(y, m)));
  const accs = state.accounts.filter((a) => !a.hidden);
  const rows = [];
  const last = (r) => ({ ...r, tot: r.vals[11] });
  const mk = (label, f, cls) => last(row(label, bs.map(f), cls));
  const items = (cat, kind) => accs.filter((a) => a.category === cat && a.kind === kind).sort((p, q) => p.no - q.no)
    .map((a) => last(row(`${a.no} ${a.name}`, bs.map((b) => b.bal[a.id] || 0)))).filter((r) => r.vals.some((v) => v));
  const part = (cats, kind) => cats.forEach((cat) => {
    const rs = items(cat, kind); if (!rs.length) return;
    rows.push(grpHtml(cat)); rows.push(...rs.map(rowHtml));
    rows.push(rowHtml(last(row(cat + " 計", bs.map((_, i) => rs.reduce((s, r) => s + r.vals[i], 0)), "sub"))));
  });
  part(ASSET_CATS, "asset"); rows.push(rowHtml(mk("資産 合計", (b) => b.A, "tot")));
  part(LIAB_CATS, "liability"); rows.push(rowHtml(mk("負債 合計", (b) => b.L, "tot")));
  rows.push(grpHtml("純資産"));
  accs.filter((a) => a.kind === "equity").sort((p, q) => p.no - q.no).forEach((a) => {
    const sg = a.no === 91 ? -1 : 1; const r = last(row(`${a.no} ${a.name}`, bs.map((b) => (b.bal[a.id] || 0) * sg)));
    if (r.vals.some((v) => v)) rows.push(rowHtml(r));
  });
  rows.push(rowHtml(mk("前期までの損益（繰越）", (b) => b.prev)));
  rows.push(rowHtml(mk("当期純損益（その年の1月〜）", (b) => b.cur)));
  rows.push(rowHtml(mk("純資産 合計", (b) => b.eq, "tot")));
  rows.push(rowHtml(mk("負債 ＋ 純資産 合計", (b) => b.L + b.eq, "tot")));
  const ok = bs.every((b) => b.gap === 0);
  rows.push(`<tr class="${ok ? "sub" : "tot"}"><td class="an-l">資産 − 負債 − 純資産</td><td colspan="13" class="r">${ok ? "毎月 一致 ✓" : "合わない月：" + bs.map((b, i) => b.gap ? `${i + 1}月 ${yen(b.gap)}` : "").filter(Boolean).join("、")}</td></tr>`);
  return { rows };
}

// シミュレーション：実績の月は記帳済みの数字、これからの月は予定の数字
function buildSim(list, y, mode) {
  const ctx = { ...state.simCtx, list, accountsById: state.accountsById, mode };
  const ms = simulateYear(ctx, y).months;
  const fut = (name) => ms.map((m) => (m.actual ? 0 : m.lines[name] || 0));
  const rows = [];
  rows.push(`<tr class="sub"><td class="an-l">区分</td>${ms.map((m) => `<td class="r">${m.actual ? "実績" : "予定"}</td>`).join("")}<td></td></tr>`);
  const ln = (label, vals) => { if (vals.some((v) => v)) rows.push(rowHtml(row(label, vals))); };
  rows.push(grpHtml("収入"));
  ln("事業の入金予定（売掛金）", fut("事業の入金予定（売掛金）")); ln("事業収入（平均）", fut("事業収入（平均）")); ln("給与の手取り", fut("給与の手取り"));
  rows.push(rowHtml(row("収入 計（実績の月は、記帳した収入の合計）", ms.map((m) => m.income), "sub")));
  rows.push(grpHtml("支出"));
  ln("家族へ渡す生活費", fut("家族へ渡す生活費")); ln("給与から引く額（住民税など）", fut("給与から引く額（住民税など）")); ln("事業の定期支払い", fut("事業の定期支払い"));
  ln("未払費用・買掛金の支払い", fut("未払費用・買掛金の支払い")); ln("後払いの引き落とし", fut("後払いの引き落とし")); ln("事業の経費（平均）", fut("事業の経費（平均）"));
  rows.push(rowHtml(row("支出 計（実績の月は、記帳した費用の合計）", ms.map((m) => m.expense), "sub")));
  rows.push(rowHtml(row("借入金の返済", ms.map((m) => m.loan))));
  rows.push(rowHtml(row("現預金の増減", ms.map((m) => m.delta), "sub")));
  rows.push(rowHtml(row("月末の現預金", ms.map((m) => m.end), "tot", ms[11].end)));
  const notes = ms.filter((m) => m.note).map((m) => `${m.key}：${m.note}`);
  const cmp = MODES.map(([k, n]) => `${n}：${yen(simulateYear({ ...ctx, mode: k }, y).months[11].end)}円`).join("　／　");
  return { rows, extra: `<p class="note">年末の現預金の見込み（事業の見方を変えた場合）　${esc(cmp)}</p>${notes.length ? `<p class="note">⚠ ${esc(notes.join("、"))}（給与シミュレーションに数字を保存してください）</p>` : ""}<p class="note">灰色の「実績」は記帳済みの数字、「予定」は、給与シミュレーション・借入の返済・未払費用・後払い・事業の定期支払いなど、分かっているものから出した数字です。実績の月の「現預金の増減」は、資産の購入などを含む実際の増減なので、収入・支出・返済の計算と合わないことがあります。</p>` };
}

const SAFE_KEY = "ledger.simSafe";
const safeLine = () => { try { return parseInt(localStorage.getItem(SAFE_KEY), 10) || 0; } catch (e) { return 0; } };
const md = (d) => `${parseInt(d.slice(5, 7), 10)}/${parseInt(d.slice(8, 10), 10)}`;
const todayIdxOf = () => { const t = state.simCtx && state.simCtx.today ? state.simCtx.today : new Date().toISOString().slice(0, 10); return parseInt(t.slice(2, 4), 10) * 12 + parseInt(t.slice(5, 7), 10) - 1; };

// 月別の予定：その月の入金・支払いを日付順に並べ、残高の移り変わりと、足りなくなる日の警告を出す
function drawMonthly(list) {
  const a = yr();
  if (a.sm === undefined || a.sm === null) a.sm = todayIdxOf();
  const idx = a.sm, y = Math.floor(idx / 12), m = (idx % 12) + 1;
  const ctx = { ...state.simCtx, list, accountsById: state.accountsById, mode: a.mode };
  const sl = safeLine();
  const r = simulateMonth(ctx, idx, sl);
  let body;
  if (r.actual) body = `<p class="note">${2000 + y}年${m}月は過去の月です。実績は、「シミュレーション」の表や、記帳・C/Fで見られます。</p>`;
  else {
    const warn = r.short.length
      ? `<div class="smwarn ng">${r.short.map((s) => `${md(s.from)}〜${md(s.to)} は、現預金が足りなくなる見込みです（最も少ない日：${md(s.minDate)}、${yen(s.min)}円）。`).join("　")}${r.items.some((x) => x.bal >= 0 && x.date > r.short[r.short.length - 1].from) && !r.short.some((s) => s.to === ctxLast(idx)) ? "その後の入金で戻ります。" : ""}</div>`
      : sl > 0 && r.min.bal < sl ? `<div class="smwarn wn">マイナスにはなりませんが、${md(r.min.date)} に残高が ${yen(r.min.bal)}円まで減ります（安全ライン ${yen(sl)}円を下回ります）。</div>`
      : `<div class="smwarn ok">この月は、現預金が足りなくなる日はない見込みです。</div>`;
    body = `${warn}
      <div class="smsum"><div><span>${r.cur ? "今日の現預金" : "月初の現預金"}</span><b>${yen(r.start)}円</b></div><div><span>月末（${m}/${new Date(2000 + y, m, 0).getDate()}）の見込み</span><b>${yen(r.end)}円</b></div><div><span>一番少なくなる日</span><b class="${r.min.bal < 0 ? "neg" : ""}">${md(r.min.date)}　${yen(r.min.bal)}円</b></div>
        <div><span>安全ライン（空なら使わない）</span><b><input type="text" inputmode="numeric" id="sm-safe" value="${sl ? yen(sl) : ""}" placeholder="なし" style="width:110px;text-align:right"> 円</b></div></div>
      <section class="panel nopad"><div class="tablewrap"><table class="tbl smt"><thead><tr><th>日付</th><th>内容</th><th>区分</th><th class="r">入金</th><th class="r">支払い</th><th class="r">残高</th></tr></thead><tbody>
        <tr class="smst"><td>${r.cur ? md(ctx.today) : `${m}/1`}</td><td>${r.cur ? "今日までの実績（現預金）" : "月初の現預金（前の月からの続き）"}</td><td></td><td></td><td></td><td class="r">${yen(r.start)}</td></tr>
        ${r.items.map((x) => `<tr class="${x.neg ? "ng" : x.low ? "lo" : ""}"><td>${md(x.date)}</td><td>${esc(x.name)}</td><td><span class="smty">${esc(x.type)}</span></td><td class="r">${x.kind === "in" ? yen(x.amount) : ""}</td><td class="r">${x.kind !== "in" ? yen(x.amount) : ""}</td><td class="r${x.neg ? " neg" : ""}">${yen(x.bal)}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">この月の予定はありません。</td></tr>`}
      </tbody></table></div></section>
      ${r.note ? `<p class="note">⚠ ${esc(r.note)}（給与シミュレーションに数字を保存してください）</p>` : ""}
      <p class="note">同じ日は、入金を先に数えます。赤い行は残高がマイナスになる日、黄色い行は安全ラインを下回る日です。${a.mode === "confirmed" ? "" : "事業の収入と経費の平均は、日付が決まらないので、月末の1行にまとめています。"}年間の表と同じ材料から出しています。</p>`;
  }
  $("view").innerHTML = `
    <div class="monthbar">
      <button type="button" class="navbtn" id="sm-prev" aria-label="前の月">◀</button>
      <h2 style="min-width:230px">${2000 + y}年${m}月のお金の予定</h2>
      <button type="button" class="navbtn" id="sm-next" aria-label="次の月">▶</button>
      <button type="button" class="sub" id="sm-now">今月</button>
      <span class="spacer"></span>
      <div class="seg" id="an-view">${VIEWS.map(([k, n]) => `<button type="button" data-v="${k}" class="${a.view === k ? "on" : ""}">${n}</button>`).join("")}</div>
      <div class="seg" id="an-mode">${MODES.map(([k, n]) => `<button type="button" data-m="${k}" class="${a.mode === k ? "on" : ""}">${n}</button>`).join("")}</div>
    </div>${body}`;
  $("view").dataset.orient = "portrait";
  $("sm-prev").onclick = () => { a.sm--; draw(list); };
  $("sm-next").onclick = () => { a.sm++; draw(list); };
  $("sm-now").onclick = () => { a.sm = todayIdxOf(); draw(list); };
  $("an-view").onclick = (e) => { const b = e.target.closest("button[data-v]"); if (b) { a.view = b.dataset.v; draw(list); } };
  $("an-mode").onclick = (e) => { const b = e.target.closest("button[data-m]"); if (b) { a.mode = b.dataset.m; draw(list); } };
  const sf = $("sm-safe");
  if (sf) sf.onchange = () => { const n = parseInt(String(sf.value).normalize("NFKC").replace(/[^\d]/g, ""), 10) || 0; try { localStorage.setItem(SAFE_KEY, String(n)); } catch (e) { /* 保存できなくても動く */ } draw(list); };
}
const ctxLast = (idx) => { const y = 2000 + Math.floor(idx / 12), m = (idx % 12) + 1; return `${y}-${String(m).padStart(2, "0")}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`; };

function draw(list) {
  const a = yr();
  if (a.view === "simm") return drawMonthly(list);
  const y = a.year;
  const built = a.view === "sim" ? buildSim(list, y, a.mode) : a.view === "pl" ? buildPL(list, y, a.scope) : a.view === "tb" ? buildTB(list, y, a.scope) : a.view === "cf" ? buildCF(list, y) : buildBS(list, y);
  const scoped = a.view === "pl" || a.view === "tb";
  const title = VIEWS.find((v) => v[0] === a.view)[1];
  $("view").innerHTML = `
    <div class="monthbar">
      <button type="button" class="navbtn" id="an-prev" aria-label="前の年">◀</button>
      <h2 id="an-title" style="min-width:150px">${2000 + y}年 ${esc(title)}</h2>
      <button type="button" class="navbtn" id="an-next" aria-label="次の年">▶</button>
      <span class="spacer"></span>
      <div class="seg" id="an-view">${VIEWS.map(([k, n]) => `<button type="button" data-v="${k}" class="${a.view === k ? "on" : ""}">${n}</button>`).join("")}</div>
      ${a.view === "sim" ? `<div class="seg" id="an-mode">${MODES.map(([k, n]) => `<button type="button" data-m="${k}" class="${a.mode === k ? "on" : ""}">${n}</button>`).join("")}</div>` : ""}
      ${scoped ? `<div class="seg" id="an-scope">${[["all", "全体"], ["biz", "事業だけ"], ["life", "生活だけ"]].map(([k, n]) => `<button type="button" data-s="${k}" class="${a.scope === k ? "on" : ""}">${n}</button>`).join("")}</div>` : ""}
      <button type="button" class="sub" id="an-csv">CSV</button>
      <button type="button" class="sub" id="an-print">印刷（横向き）</button>
    </div>
    <section class="panel nopad"><div class="tablewrap"><table class="tbl an">
      <thead><tr><th class="an-l">${esc(title)}</th>${Array.from({ length: 12 }, (_, i) => `<th class="r"${a.view === "sim" ? ` data-sm="${i}" title="押すと、この月の日ごとの予定を見られます" style="cursor:pointer"` : ""}>${i + 1}月</th>`).join("")}<th class="r">${a.view === "cf" ? "年 合計" : a.view === "bs" ? "年末" : "合計"}</th></tr></thead>
      <tbody>${built.rows.join("")}</tbody></table></div></section>
    ${built.extra || ""}
    <p class="note">${a.view === "sim" ? "" : a.view === "bs" ? "各月の月末時点の残高です。右端の「年末」は12月末の残高です。" : a.view === "cf" ? "月末の現金・預金の「合計」欄は、その年の12月末の残高です。" : "金額は、収益はプラス・経費もプラスで表します（P/Lの見方と同じです）。"}　数字がない（・）月は動きがありません。</p>`;
  $("view").dataset.orient = "landscape";
  $("an-prev").addEventListener("click", () => { a.year--; draw(list); });
  $("an-next").addEventListener("click", () => { a.year++; draw(list); });
  document.querySelectorAll("th[data-sm]").forEach((th) => { th.onclick = () => { a.sm = y * 12 + (+th.dataset.sm); a.view = "simm"; draw(list); }; });
  $("an-view").addEventListener("click", async (e) => { const b = e.target.closest("button[data-v]"); if (!b) return; a.view = b.dataset.v; if ((a.view === "sim" || a.view === "simm") && !state.simCtx) { try { state.simCtx = await loadSimCtx(list); } catch (err) { showError("予定の読み込みに失敗しました：" + (err.code || err.message)); return; } } draw(list); });
  if (a.view === "sim") $("an-mode").addEventListener("click", (e) => { const b = e.target.closest("button[data-m]"); if (b) { a.mode = b.dataset.m; draw(list); } });
  if (scoped) $("an-scope").addEventListener("click", (e) => { const b = e.target.closest("button[data-s]"); if (b) { a.scope = b.dataset.s; draw(list); } });
  $("an-print").addEventListener("click", () => window.print());
  $("an-csv").addEventListener("click", () => {
    const q = (x) => `"${String(x).replace(/"/g, '""')}"`;
    const out = [[title, ...Array.from({ length: 12 }, (_, i) => `${i + 1}月`), "合計"].map(q).join(",")];
    document.querySelectorAll(".tbl.an tbody tr").forEach((tr) => {
      if (tr.classList.contains("grp") || tr.classList.contains("grp2")) { out.push(q(tr.textContent.trim())); return; }
      const tds = [...tr.children].map((c) => c.textContent.trim().replace(/,/g, "").replace("・", "0"));
      out.push(tds.map((x, i) => (i === 0 ? q(x) : x)).join(","));
    });
    const blob = new Blob(["﻿" + out.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const l = document.createElement("a");
    l.href = URL.createObjectURL(blob);
    l.download = `年間_${title}_${2000 + y}.csv`;
    document.body.appendChild(l); l.click(); l.remove();
  });
}
