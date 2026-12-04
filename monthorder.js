// 月次締めの順番（画面に依存しない部分）。月のキーは "26.11" の形
export const mIdx = (m) => { const [y, mm] = String(m).split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
export const mKey = (i) => `${Math.floor(i / 12)}.${(i % 12) + 1}`;
export function rangeMonths(a, b) { const out = []; for (let i = mIdx(a); i <= mIdx(b); i++) out.push(mKey(i)); return out; }

// その月を締める前に、先に締めておくべき月（古い順）
export function closeBlockers(month, closed, first) {
  if (mIdx(month) <= mIdx(first)) return [];
  return rangeMonths(first, mKey(mIdx(month) - 1)).filter((m) => !closed.has(m));
}
// その月の締めを解く前に、先に解くべき月（新しい順）
export function reopenBlockers(month, closed) {
  return [...closed].filter((m) => mIdx(m) > mIdx(month)).sort((p, q) => mIdx(q) - mIdx(p));
}
// 指定月まで（それより新しい締め済みの月も含めて）を新しい順に解く計画
export function reopenPlan(month, closed) {
  return [...closed].filter((m) => mIdx(m) >= mIdx(month)).sort((p, q) => mIdx(q) - mIdx(p));
}
// first から last まで、古い順に締める計画。missOf(m) が空でない月で止まる
export function closePlan(closed, first, last, missOf) {
  const toClose = [];
  if (mIdx(last) < mIdx(first)) return { toClose, stopAt: null, reason: [] };
  for (const m of rangeMonths(first, last)) {
    if (closed.has(m)) continue;
    const miss = missOf(m);
    if (miss.length) return { toClose, stopAt: m, reason: miss };
    toClose.push(m);
  }
  return { toClose, stopAt: null, reason: [] };
}
