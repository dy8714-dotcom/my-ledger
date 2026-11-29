// 精算の引き当て（手順I11h）：記帳画面に「残っている取引先と残高」を出す／貸借内訳で取引先を付け替える
import { state, col, db, loadVouchers } from "./state.js?v=0.2I11k";
import { $, esc, yen, hk, openModal, closeModal, showError } from "./util.js?v=0.2I11k";
import { doc, writeBatch, serverTimestamp, deleteField } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { downloadFullBackup } from "./backup.js?v=0.2I11k";

const idxOf = (m) => { const [y, mm] = m.split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
const accByNo = (no) => state.accounts.find((a) => a.no === no);
// 精算しそうな側：貸方が 売掛金・仮払金・仮払交通費、借方が 仮受金・前受金・未払費用
export const SETTLE_CREDIT = [20, 22, 25], SETTLE_DEBIT = [38, 39, 41];

// 科目 no の、取引先ごとの残高（資産は借方−貸方、負債は貸方−借方）。基準月より前の履歴は数えず、期首の内訳を足す
export function partyBalances(list, no, { baseMonth = state.baseMonth || null, openings = state.openings || [] } = {}) {
  const a = accByNo(no); if (!a) return {};
  const sign = a.kind === "asset" ? 1 : -1, baseIdx = baseMonth ? idxOf(baseMonth) : null, by = {};
  list.forEach((v) => {
    if (v.deleted) return;
    if (baseIdx !== null && idxOf(v.month) <= baseIdx) return;
    (v.lines || []).forEach((l) => {
      if (l.accId !== a.id) return;
      const k = no === 41 && v.payVia ? "via:" + v.payVia : v.partyId || "";
      by[k] = (by[k] || 0) + (l.side === "debit" ? 1 : -1) * sign * (l.amount || 0);
    });
  });
  openings.filter((o) => o.key === "p" + no && o.partyId).forEach((o) => { by[o.partyId] = (by[o.partyId] || 0) + (o.amount || 0); });
  return by;
}
// 売上帳簿用：その科目の「基準月末の内訳」をまだ登録していないときは、基準月で切らずに、取引先が付いた仕訳をすべて数える
export function partyBalancesAuto(list, no) {
  const hasOpen = (state.openings || []).some((o) => o.key === "p" + no && o.partyId);
  return partyBalances(list, no, hasOpen ? {} : { baseMonth: null });
}
// 前受金が残っている取引先：[{partyId, name, amt}]（月末チェック・売上帳簿用）
export function prepaidList(list, date = "9999-12-31") {
  const by = partyBalancesAuto(list.filter((v) => !v.deleted && v.date <= date), 39);
  return Object.keys(by).filter((k) => k && by[k] > 0).map((k) => ({ partyId: k, name: (state.partiesById[k] || {}).name || "（削除された取引先）", amt: by[k] })).sort((x, y) => y.amt - x.amt);
}
// 記帳画面の候補：[{no, accName, rows:[{partyId, name, amt}]}]。nos は選ばれている科目の番号
export function candidates(list, nos) {
  return [...new Set(nos)].map((no) => {
    const a = accByNo(no), by = partyBalances(list, no);
    const rows = Object.keys(by).filter((k) => k && !k.startsWith("via:") && by[k] > 0).map((k) => ({ partyId: k, name: (state.partiesById[k] || {}).name || "（削除された取引先）", amt: by[k] })).sort((x, y) => y.amt - x.amt);
    return { no, accName: a ? a.name : "", rows };
  }).filter((c) => c.rows.length);
}
export const relevantNos = (debitNos, creditNos) => [...new Set([...creditNos.filter((n) => SETTLE_CREDIT.includes(n)), ...debitNos.filter((n) => SETTLE_DEBIT.includes(n))])];

// ---- 貸借内訳の「取引先を付け替える」 ----
// 科目 no の仕訳を、取引先（または後払い会社）ごとに分ける
export function reassignGroups(list, no) {
  const a = accByNo(no), baseIdx = state.baseMonth ? idxOf(state.baseMonth) : null, g = {};
  list.forEach((v) => {
    if (v.deleted || (baseIdx !== null && idxOf(v.month) <= baseIdx)) return;
    const ls = (v.lines || []).filter((l) => l.accId === a.id); if (!ls.length) return;
    const k = no === 41 && v.payVia ? "via:" + v.payVia : v.partyId || "";
    (g[k] = g[k] || []).push({ v, amt: ls.reduce((x, l) => x + (l.side === "debit" ? 1 : -1) * l.amount, 0) });
  });
  return g;
}
const nameOfKey = (k) => (k === "" ? "（取引先なし）" : k.startsWith("via:") ? "後払い：" + (((state.bnpl || []).find((b) => b.id === k.slice(4)) || {}).name || "？") : hk((state.partiesById[k] || {}).name || "（削除された取引先）"));

export function openReassign(no, list, done) {
  const a = accByNo(no); if (!a) return;
  const groups = reassignGroups(list, no);
  const keys = Object.keys(groups).sort((x, y) => (x === "" ? -1 : y === "" ? 1 : nameOfKey(x).localeCompare(nameOfKey(y), "ja")));
  const targets = [...state.parties].sort((x, y) => String(x.name).localeCompare(String(y.name), "ja")).map((p) => `<option value="${esc(p.id)}">${esc(hk(p.name))}</option>`).join("")
    + (no === 41 ? (state.bnpl || []).filter((b) => b.active !== false).map((b) => `<option value="via:${esc(b.id)}">後払い：${esc(b.name)}</option>`).join("") : "");
  let src = keys.includes("") ? "" : keys[0] || "";
  openModal(`<div class="dialog wide" role="dialog" aria-modal="true"><h3>${esc(a.no + " " + a.name)} の取引先を付け替える</h3>
    <div class="toolbar"><label>付け替える仕訳の今の取引先 <select id="ra-src">${keys.map((k) => `<option value="${esc(k)}">${esc(nameOfKey(k))}（${groups[k].length}件）</option>`).join("")}</select></label></div>
    <div class="tablewrap" style="max-height:260px;overflow:auto"><table class="tbl mtbl"><thead><tr><th><input type="checkbox" id="ra-all" title="全部選ぶ"></th><th>日付</th><th>借方</th><th>貸方</th><th>摘要</th><th class="amt">この科目の金額</th></tr></thead><tbody id="ra-rows"></tbody></table></div>
    <div class="toolbar"><label>付け替える先 <select id="ra-to"><option value="">選んでください</option>${targets}</select></label></div>
    <p class="note">金額や科目は変わらず、取引先だけが変わります（1枚の仕訳に複数の行があるときは、仕訳ぜんたいの取引先が変わります）。直前に、全データのバックアップを自動で保存します。</p>
    <p class="note" id="ra-msg"></p>
    <div class="actions"><button type="button" class="sub" id="ra-cancel">やめる</button><button type="button" class="primary" id="ra-go">バックアップして付け替える</button></div></div>`);
  const nm = (id) => { const x = state.accountsById[id]; return x ? `${x.no} ${hk(x.name)}` : "？"; };
  const drawRows = () => {
    const rows = (groups[src] || []).slice().sort((x, y) => (x.v.date || "").localeCompare(y.v.date || ""));
    $("ra-rows").innerHTML = rows.map(({ v, amt }) => `<tr><td><input type="checkbox" data-id="${esc(v.id)}"></td><td>${esc((v.date || "").slice(5).replace("-", "/"))}</td><td>${(v.lines || []).filter((l) => l.side === "debit").map((l) => esc(nm(l.accId))).join("、")}</td><td>${(v.lines || []).filter((l) => l.side === "credit").map((l) => esc(nm(l.accId))).join("、")}</td><td>${esc((v.lines || []).map((l) => l.memo).find((m) => m) || "")}</td><td class="amt num">${amt < 0 ? "−" : ""}${yen(Math.abs(amt))}</td></tr>`).join("") || `<tr><td colspan="6" class="muted">仕訳がありません。</td></tr>`;
    $("ra-all").checked = false;
  };
  $("ra-src").value = src; drawRows();
  $("ra-src").addEventListener("change", (e) => { src = e.target.value; drawRows(); });
  $("ra-all").addEventListener("change", (e) => $("ra-rows").querySelectorAll("input[data-id]").forEach((c) => { c.checked = e.target.checked; }));
  $("ra-cancel").addEventListener("click", closeModal);
  $("ra-go").addEventListener("click", async () => {
    const msg = $("ra-msg"), ids = [...$("ra-rows").querySelectorAll("input[data-id]")].filter((c) => c.checked).map((c) => c.dataset.id), to = $("ra-to").value;
    if (!ids.length) { msg.textContent = "付け替える仕訳を選んでください。"; return; }
    if (!to) { msg.textContent = "付け替える先を選んでください。"; return; }
    if (!window.confirm(`${ids.length}件の取引先を「${nameOfKey(to.startsWith("via:") ? to : to)}」に付け替えます。先にバックアップを保存します。よろしいですか？`)) return;
    $("ra-go").disabled = true;
    try {
      msg.textContent = "バックアップを保存しています…";
      await downloadFullBackup("my-ledger-backup-取引先付け替え前");
      const byId = Object.fromEntries((groups[src] || []).map((x) => [x.v.id, x.v]));
      for (let i = 0; i < ids.length; i += 400) {
        const b = writeBatch(db);
        ids.slice(i, i + 400).forEach((id) => {
          const v = byId[id];
          const upd = to.startsWith("via:") ? { payVia: to.slice(4) } : { partyId: to, ...(v && v.payVia && no === 41 ? { payVia: deleteField() } : {}) };
          b.update(doc(col("vouchers"), id), { ...upd, updatedAt: serverTimestamp() });
        });
        await b.commit();
      }
      state.allVouchers = null; await loadVouchers(); closeModal(); if (done) done();
    } catch (err) {
      console.error("[取引先の付け替え]", err); $("ra-go").disabled = false;
      msg.textContent = "失敗しました：" + (err.code || err.message) + "（途中まで変わっている可能性があります。開き直して確認してください）"; state.allVouchers = null;
    }
  });
}
