// 仕訳のまとめて編集（純粋な関数）
// edits = { accFrom:{side,accId}|null, accTo:id|null, partyId:id|null, fieldId:id|null, memo:{mode:"replace"|"prepend"|"append", text}|null, biz:"biz"|"life"|null }
export const AUTO_KINDS = ["depr", "valuation", "adjust", "alloc", "closing", "monthend", "carry", "bnpl"];

// 1本の仕訳に編集を当てる。結果：{ skip: 理由|null, v: 変更後の中身, changed: 項目名の配列 }
export function applyEdits(v, edits, accountsById, isClosedFn) {
  if (AUTO_KINDS.includes(v.kind)) return { skip: "自動で作られた仕訳（種別：" + v.kind + "）", v, changed: [] };
  if (isClosedFn && isClosedFn(v.month)) return { skip: v.month + "月度は締め済み", v, changed: [] };
  const out = { partyId: v.partyId, fieldId: v.fieldId, date: v.date, mark: v.mark || "", lines: (v.lines || []).map((l) => { const x = { ...l }; delete x._acc; return x; }) };
  const changed = new Set();
  if (edits.date && edits.date !== v.date) {
    const to = edits.date.slice(2, 4) + "." + parseInt(edits.date.slice(5, 7), 10);
    if (to !== v.month && isClosedFn && isClosedFn(to)) return { skip: "移す先の" + to + "月度は締め済み", v, changed: [] };
    out.date = edits.date; changed.add("日付");
  }
  if (edits.tax !== null && edits.tax !== undefined) out.lines.forEach((l) => { if ((l.tax || 0) !== edits.tax) { l.tax = edits.tax; changed.add("税率"); } });
  if (edits.mark) {
    const mk = edits.mark === "none" ? "" : edits.mark;
    if (mk !== out.mark) { out.mark = mk; changed.add("印"); }
  }
  if (edits.accFrom && edits.accTo) {
    out.lines.forEach((l) => {
      if (l.side === edits.accFrom.side && l.accId === edits.accFrom.accId && l.accId !== edits.accTo) { l.accId = edits.accTo; delete l.sub; changed.add("科目"); }
    });
  }
  if (edits.partyId && edits.partyId !== v.partyId) { out.partyId = edits.partyId; changed.add("取引先"); }
  if (edits.fieldId && edits.fieldId !== v.fieldId) { out.fieldId = edits.fieldId; changed.add("分野"); }
  if (edits.memo && edits.memo.text) {
    const t = edits.memo.text;
    out.lines.forEach((l) => {
      const cur = l.memo || "";
      const nx = edits.memo.mode === "prepend" ? t + cur : edits.memo.mode === "append" ? cur + t : t;
      if (nx !== cur) { l.memo = nx; changed.add("摘要"); }
    });
  }
  if (edits.biz) {
    out.lines.forEach((l) => {
      const a = accountsById[l.accId];
      if (!a || (a.kind !== "expense" && a.kind !== "revenue")) return;
      if ((l.biz === "biz" ? "biz" : "life") !== edits.biz) { l.biz = edits.biz; changed.add("事業/生活"); }
    });
  }
  return { skip: changed.size ? null : "変わる所がない", v: out, changed: [...changed] };
}
