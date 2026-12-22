// 「取り込み前の月度」：シート時代に評価替え・残高合わせを済ませた月（表示だけで、データは書き込まない）
export const PRE_LAST = "26.11";
const key = (m) => { const [y, mm] = String(m).split("."); return (+y) * 100 + (+mm); };
export const isPre = (m) => key(m) <= key(PRE_LAST);
const WARN_KEY = "ledger.preEvalWarn";
export const warnOn = () => { try { return localStorage.getItem(WARN_KEY) === "1"; } catch (e) { return false; } };
export const setWarn = (on) => { try { localStorage.setItem(WARN_KEY, on ? "1" : "0"); } catch (e) { /* 続ける */ } };
// 評価替え（評価益・評価損 80〜85）の行をもつ仕訳が、その月度にあるか
export function evalFound(all, month, accByNo) {
  const ids = new Set([80, 81, 82, 83, 84, 85].map((n) => accByNo(n)).filter(Boolean).map((a) => a.id));
  return all.some((v) => v.month === month && !v.deleted && (v.lines || []).some((l) => ids.has(l.accId)));
}
export function preBannerHtml(month, found, sub) {
  const warn = warnOn();
  return `<div class="askbox" id="me-pre"><p><strong>${month}月度は「取り込み前の月度」です。</strong>シートの時代に${sub === "adjust" ? "残高合わせ" : "評価替え"}は済んでいるため、このサイトには記録がありません（${PRE_LAST}までの月度）。月次締めでは「済み」として数えます。${found ? "" : "<br>⚠ この月度には評価益・評価損の仕訳が見つかりません。"}</p>
  <label class="note"><input type="checkbox" id="pre-warn"${warn ? " checked" : ""}> 評価替えの仕訳が見つからない月は、月次締めで⚠にする</label></div>`;
}
