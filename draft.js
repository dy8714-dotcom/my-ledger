// 月末タブの入力途中の値（残高合わせ・評価替え）を、この端末に残す（手順J61）
const key = (kind, month) => `ledger.draft.${kind}.${month}`;
const mem = {};
export function loadDraft(kind, month) {
  const k = key(kind, month);
  try { return { ...(mem[k] || {}), ...JSON.parse(localStorage.getItem(k) || "{}") }; } catch (e) { return { ...(mem[k] || {}) }; }
}
const put = (k, o) => { mem[k] = o; try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) { /* 保存できなくても、開いている間は残る */ } };
export function saveDraft(kind, month, id, value) { const o = loadDraft(kind, month); o[id] = value; put(key(kind, month), o); }
export function clearDraft(kind, month, ids) { const o = loadDraft(kind, month); ids.forEach((id) => delete o[id]); put(key(kind, month), o); }
