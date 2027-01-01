// 貸借の内訳を補助科目で管理する（手順J60）：残高の計算、過去の分の割り当て、金融資産・その他銀行の割り当てと月末の実際の残高
import { state, col, db, isClosed, loadVouchers } from "./state.js?v=0.2I72";
import { $, esc, yen, ymd, openModal, closeModal } from "./util.js?v=0.2I72";
import { doc, getDoc, setDoc, writeBatch, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { listFor, activeFor, subName } from "./subcore.js?v=0.2I72";
import { postAdjust, adjId } from "./balance.js?v=0.2I72";
import { postEval, evalId } from "./monthend.js?v=0.2I72";

export const ACT_NOS = [18, 26, 27, 28, 29, 30]; // 月末に実際の残高（評価額）を入れて合わせる科目
export const ASK_NOS = [18, 22, 26, 27, 28, 29, 30]; // 記帳で補助科目がないときに確かめる科目
const idx = (m) => { const [y, mm] = String(m).split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
const keyOf = (i) => String(Math.floor(i / 12)).padStart(2, "0") + "." + ((i % 12) + 1);
const endDate = (m) => { const [y, mm] = m.split(".").map(Number); return `${2000 + y}-${String(mm).padStart(2, "0")}-${String(new Date(2000 + y, mm, 0).getDate()).padStart(2, "0")}`; };
const num = (t) => { const s = String(t || "").replace(/[，,\s]/g, "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248)); return s === "" ? 0 : Number(s); };

// 名前が一覧にあれば、その補助科目として数える（取引先「Uber」→補助科目「Uber」など）
const BY_NAME = [20, 39, 40, 41]; // 取引先や後払い会社の名前が、そのまま補助科目になる科目
const inList = (no, name) => (BY_NAME.includes(no) && name && listFor(no).some((s) => s.name === name) ? name : "");
const partyName = (id, parties) => ((parties || state.parties || []).find((p) => p.id === id) || {}).name || "";
export function itemName(l, acc, v, parties) {
  const via = v.payVia ? ((state.bnpl || []).find((b) => b.id === v.payVia) || {}).name : "";
  return subName(l, acc, v.month) || inList(acc.no, via) || inList(acc.no, partyName(v.partyId, parties));
}
export const openingName = (o, no, parties) => (o.sub ? (listFor(no).find((s) => s.id === o.sub.id) || o.sub).name : inList(no, partyName(o.partyId, parties)));

export const allocOf = (no, openings = state.openings || []) => openings.filter((o) => o.key === "sb" + no);

// X月末の、補助科目ごとの残高 { 名前（指定なしは ""）: 金額 }。excludeId の仕訳は数えない
// 割り当て（sb）は「補助科目がない分を、どの補助科目に振り分けるか」の金額。記帳した行は、いつの月でもそのまま数える
export function subBalances(list, acc, X, openings = state.openings || [], parties, excludeId) {
  const by = {}, base = allocOf(acc.no, openings), sign = acc.kind === "asset" ? 1 : -1;
  list.forEach((v) => {
    if (v.deleted || v.id === excludeId || idx(v.month) > X) return;
    (v.lines || []).forEach((l) => { if (l.accId !== acc.id) return; const n = itemName(l, acc, v, parties); by[n] = (by[n] || 0) + (l.side === "debit" ? 1 : -1) * sign * (l.amount || 0); });
  });
  if (base.length && X >= idx(base[0].month)) base.forEach((o) => { const n = openingName(o, acc.no, parties); by[n] = (by[n] || 0) + (o.amount || 0); by[""] = (by[""] || 0) - (o.amount || 0); });
  return by;
}
const total = (by) => Object.values(by).reduce((s, x) => s + x, 0);

const saveOpenings = async (items) => { await setDoc(doc(col("meta"), "openings"), { items, baseMonth: state.baseMonth || null, updatedAt: Date.now() }); state.openings = items; };
const options = (no, cur) => `<option value="">（指定しない）</option>` + activeFor(no).map((s) => `<option value="${esc(s.id)}"${s.name === cur ? " selected" : ""}>${esc(s.name)}</option>`).join("");
const pickOf = (no, id) => { const s = listFor(no).find((x) => x.id === id); return s ? { id: s.id, name: s.name } : null; };
const close = () => { $("modal").onclick = null; $("modal").oninput = null; $("modal").onchange = null; closeModal(); };

// 過去の「指定なし」の分に、補助科目を付ける（金額は変わらないので、仕訳は増えない）
export function openAssign(acc, list, X, fromIdx, redraw) {
  const rows = [];
  (state.openings || []).forEach((o, i) => { if (o.key === "p" + acc.no && o.amount && !openingName(o, acc.no)) rows.push({ op: i, date: "基準月末の内訳", party: partyName(o.partyId), memo: o.label || "", amt: o.amount }); });
  list.forEach((v) => {
    const mi = idx(v.month);
    if (v.deleted || mi > X || mi <= fromIdx) return;
    (v.lines || []).forEach((l, li) => { if (l.accId === acc.id && !itemName(l, acc, v)) rows.push({ v, li, date: v.date, party: partyName(v.partyId), memo: l.memo || (v.lines.find((x) => x.memo) || {}).memo || "", amt: (l.side === "debit" ? 1 : -1) * (acc.kind === "asset" ? 1 : -1) * l.amount }); });
  });
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true" style="max-width:860px;width:96vw">
    <h2>補助科目を割り当てる　${esc(acc.no + " " + acc.name)}</h2>
    <p class="note">「指定なし」の${rows.length}件です。金額や仕訳は変わりません。返済・回収の行には、元と同じ補助科目を選ぶと相殺されます。</p>
    <p><label class="note">まとめて選ぶ <select id="as-all">${options(acc.no, "")}</select></label></p>
    <div class="tablewrap" style="max-height:50vh;overflow:auto"><table class="tbl mtbl"><thead><tr><th>日付</th><th>取引先</th><th>摘要</th><th class="r">増減</th><th>補助科目</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr><td>${esc(r.date)}</td><td>${esc(r.party)}</td><td>${esc(r.memo)}</td><td class="r num">${yen(r.amt)}</td><td><select data-i="${i}">${options(acc.no, "")}</select></td></tr>`).join("")}
    </tbody></table></div><p class="note" id="sb-msg"></p>
    <div class="actions"><button type="button" class="sub" id="sb-cancel">やめる</button><button type="button" class="primary" id="sb-ok">割り当てて保存</button></div></div>`);
  $("as-all").onchange = (e) => document.querySelectorAll("#modal select[data-i]").forEach((s) => { s.value = e.target.value; });
  $("sb-cancel").onclick = close;
  $("sb-ok").onclick = async () => {
    const picks = [...document.querySelectorAll("#modal select[data-i]")].map((s) => ({ r: rows[+s.dataset.i], sub: pickOf(acc.no, s.value) })).filter((x) => x.sub);
    if (!picks.length) return ($("sb-msg").textContent = "補助科目を選んでください。");
    $("sb-ok").disabled = true; $("sb-msg").textContent = "保存中…";
    try {
      const byV = new Map(), items = (state.openings || []).slice();
      picks.forEach(({ r, sub }) => {
        if (r.op !== undefined) { items[r.op] = { ...items[r.op], sub }; return; }
        const lines = byV.get(r.v.id) || r.v.lines.slice();
        lines[r.li] = { ...lines[r.li], sub }; byV.set(r.v.id, lines);
      });
      const ent = [...byV];
      for (let i = 0; i < ent.length; i += 400) {
        const batch = writeBatch(db);
        ent.slice(i, i + 400).forEach(([id, lines]) => batch.update(doc(col("vouchers"), id), { lines, updatedAt: serverTimestamp() }));
        await batch.commit();
      }
      if (picks.some((x) => x.r.op !== undefined)) await saveOpenings(items);
      state.allVouchers = null; await loadVouchers();
      close(); redraw();
    } catch (err) { console.error("[補助科目の割り当て]", err); $("sb-ok").disabled = false; $("sb-msg").textContent = "保存に失敗しました：" + (err.code || err.message); }
  };
}

// 今の残高を、補助科目に割り当てる（初回。やり直しもできる。仕訳は増えない）
export function openAllocate(acc, list, X, redraw) {
  const by = subBalances(list, acc, X), bal = total(by), had = allocOf(acc.no).length > 0;
  const names = [...new Set([...activeFor(acc.no).map((s) => s.name), ...Object.keys(by).filter((n) => n && by[n])])];
  const init = {};
  if (had) Object.assign(init, by);
  else if (acc.no === 18) { // これまでの「月末の内訳」があれば、最初から入れる
    const old = (state.snapshots || []).filter((o) => o.key === "s18" && idx(o.month) <= X);
    const m = old.map((o) => idx(o.month)).sort((a, b) => b - a)[0];
    old.filter((o) => idx(o.month) === m && o.amount).forEach((o) => { const n = names.find((x) => o.label.startsWith(x.replace("銀行", ""))) || ""; if (n) init[n] = (init[n] || 0) + o.amount; });
  }
  openModal(`<div class="dialog" role="dialog" aria-modal="true" style="max-width:560px">
    <h2>残高を補助科目に割り当てる　${esc(acc.no + " " + acc.name)}</h2>
    <p class="note">${esc(keyOf(X))}月度末の残高 <strong>¥${yen(bal)}</strong> を分けます。仕訳は増えません。合計が残高と同じになると保存できます。</p>
    <table class="tbl mtbl"><thead><tr><th>補助科目</th><th>金額（円）</th></tr></thead><tbody>
    ${names.map((n) => `<tr><td>${esc(n)}</td><td><input type="text" inputmode="numeric" class="al-amt" data-n="${esc(n)}" value="${init[n] ? init[n] : ""}" style="width:140px;text-align:right"></td></tr>`).join("")}
    </tbody></table><p class="note" id="sb-msg"></p>
    <div class="actions"><button type="button" class="sub" id="sb-cancel">やめる</button><button type="button" class="primary" id="sb-ok">この内訳で保存</button></div></div>`);
  const read = () => [...document.querySelectorAll("#modal .al-amt")].map((el) => ({ n: el.dataset.n, amt: num(el.value) }));
  const show = () => { const s = read().reduce((t, r) => t + r.amt, 0); $("sb-msg").textContent = `入力の合計 ¥${yen(s)}　残り ¥${yen(bal - s)}`; $("sb-ok").disabled = s !== bal; };
  $("modal").oninput = show; show();
  $("sb-cancel").onclick = close;
  $("sb-ok").onclick = async () => {
    const tagged = subBalances(list, acc, X, []); // 割り当てを除いた、記帳の行だけの残高
    const vals = read().map((r) => ({ n: r.n, amt: r.amt - (tagged[r.n] || 0) })).filter((r) => r.amt);
    const items = (vals.length ? vals : [{ n: names[0], amt: 0 }]).map((r) => { const s = listFor(acc.no).find((x) => x.name === r.n); return { key: "sb" + acc.no, sub: s ? { id: s.id, name: s.name } : { id: "n_" + r.n, name: r.n }, amount: r.amt, month: keyOf(X) }; });
    $("sb-ok").disabled = true;
    try { await saveOpenings([...(state.openings || []).filter((o) => o.key !== "sb" + acc.no), ...items]); close(); redraw(); }
    catch (err) { $("sb-ok").disabled = false; $("sb-msg").textContent = "保存に失敗しました：" + (err.code || err.message); }
  };
}

const pair = (no) => (no === 18 ? [49, 75] : no === 26 ? [80, 81] : [82, 83]);
// 差額の仕訳の行：補助科目ごとの増減。科目全体の増減だけが、収益・費用（評価益・評価損）になる
export function actualLines(acc, diffs) {
  const other = (no) => (state.accounts.find((a) => a.no === no) || {}).id;
  const memo = acc.no === 18 ? "残高合わせ（補助科目ごと）" : `評価替え ${acc.no}${acc.name}（補助科目ごと）`;
  const mk = (side, accId, amount, sub) => ({ side, accId, amount, tax: 0, memo, tags: [], biz: "life", ...(sub ? { sub } : {}) });
  const lines = diffs.filter((d) => d.diff).map((d) => mk(d.diff > 0 ? "debit" : "credit", acc.id, Math.abs(d.diff), d.sub));
  const net = diffs.reduce((s, d) => s + d.diff, 0);
  if (net) lines.push(mk(net > 0 ? "credit" : "debit", other(pair(acc.no)[net > 0 ? 0 : 1]), Math.abs(net), null));
  return lines.length ? lines : null;
}

// 月末の実際の残高（評価額）を補助科目ごとに入れて、差額を記帳する
export function openActual(acc, list, X, redraw) {
  const month = keyOf(X), date = endDate(month), id = acc.no === 18 ? adjId(acc.id, month, date) : evalId(acc.id, month);
  const existing = list.find((v) => v.id === id && !v.deleted) || null;
  const book = subBalances(list, acc, X, undefined, undefined, id), now = subBalances(list, acc, X);
  if (now[""]) return window.alert("「指定なし」の分があります。先に「残高を割り当てる」で補助科目に分けてください。");
  const names = [...new Set([...activeFor(acc.no).map((s) => s.name), ...Object.keys(now).filter((n) => now[n]), ...Object.keys(book).filter((n) => book[n])])];
  openModal(`<div class="dialog" role="dialog" aria-modal="true" style="max-width:640px">
    <h2>月末の実際の残高　${esc(acc.no + " " + acc.name)}　${esc(month)}月度末</h2>
    <p class="note">${acc.no === 18 ? "通帳やアプリの残高" : "証券会社・取引所のアプリの評価額"}を入れます。${existing ? "この月は記帳済みです。直すと、前の仕訳が置き換わります。" : ""}</p>
    <table class="tbl mtbl"><thead><tr><th>補助科目</th><th class="r">帳簿の残高</th><th>実際の残高</th><th class="r">差額</th></tr></thead><tbody>
    ${names.map((n) => `<tr data-n="${esc(n)}"><td>${esc(n)}</td><td class="r num">${yen(book[n] || 0)}</td><td><input type="text" inputmode="numeric" class="ac-amt" value="${now[n] || 0}" style="width:130px;text-align:right"></td><td class="r num ac-diff"></td></tr>`).join("")}
    </tbody></table><p class="note" id="sb-msg"></p>
    <div class="actions"><button type="button" class="sub" id="sb-cancel">やめる</button><button type="button" class="primary" id="sb-ok">プレビュー</button></div></div>`);
  const read = () => [...document.querySelectorAll("#modal tr[data-n]")].map((tr) => { const n = tr.dataset.n, actual = num(tr.querySelector(".ac-amt").value), s = listFor(acc.no).find((x) => x.name === n); return { tr, n, actual, diff: actual - (book[n] || 0), sub: s ? { id: s.id, name: s.name } : { id: "n_" + n, name: n } }; });
  const show = () => { const r = read(); r.forEach((x) => { x.tr.querySelector(".ac-diff").textContent = Number.isFinite(x.diff) ? (x.diff > 0 ? "+" : x.diff < 0 ? "−" : "") + yen(Math.abs(x.diff)) : "?"; }); const a = r.reduce((s, x) => s + x.actual, 0), d = r.reduce((s, x) => s + x.diff, 0); $("sb-msg").textContent = `実際の合計 ¥${yen(a)}　科目全体の差額 ${d > 0 ? "+" : d < 0 ? "−" : ""}¥${yen(Math.abs(d))}（この分が${acc.no === 18 ? "雑収入・雑費" : "評価益・評価損"}になります）`; };
  $("modal").oninput = show; show();
  $("sb-cancel").onclick = close;
  $("sb-ok").onclick = async () => {
    const r = read();
    if (r.some((x) => !Number.isFinite(x.actual))) return ($("sb-msg").textContent = "数字で入れてください。");
    if (isClosed(month) && !window.confirm(`${month}月度は締め済みです。記帳すると、締めたときの残高とずれます。続けますか？`)) return;
    const lines = actualLines(acc, r), value = r.reduce((s, x) => s + x.actual, 0), bookTotal = total(book);
    $("sb-ok").disabled = true; $("sb-msg").textContent = "記帳しています…";
    try {
      let made;
      if (acc.no === 18) made = await postAdjust([{ acc, existing, lines, diff: value - bookTotal, actual: value }], month, date);
      else made = await postEval([{ acc, value, book: bookTotal, exId: id, existing, lines }], month, date, true);
      if (made === null) { $("sb-ok").disabled = false; $("sb-msg").textContent = ""; return; }
      close(); redraw(true);
    } catch (err) { console.error("[月末の実際の残高]", err); $("sb-ok").disabled = false; $("sb-msg").textContent = "失敗しました：" + (err.code || err.message); }
  };
}
