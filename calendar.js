// Googleカレンダーの予定を、日の帯に出す。ボタンを押したときだけGoogleから取り込み、帳簿のデータ（Firestore）に保存する。
// 普段はGoogleに問い合わせない。保存した予定を読むだけ（月ごとに1つ）。
import { col } from "./state.js?v=0.2I59";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { requestToken } from "./drive.js?v=0.2I59";
import { esc } from "./util.js?v=0.2I59";

export const CAL_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
const FLAG = "ledger.calImported";
const cache = new Map(); // "2026-12" -> { byDate: {"2026-12-22": [{t,s}]}, at: Date|null }
const ymOf = (month) => { const [y, m] = String(month).split("."); return `${2000 + (+y)}-${String(+m).padStart(2, "0")}`; };
const pad = (n) => String(n).padStart(2, "0");
const dstr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// 予定（Google形式）→ [{d:"2026-12-22", t:"09:00"|"", s:"出勤日"}]。終日の複数日の予定は、日ごとに展開する
export function toEvents(items) {
  const out = [];
  (items || []).forEach((it) => {
    if (!it || it.status === "cancelled" || !it.start) return;
    const s = (it.summary || "（無題）").trim();
    if (it.start.date) {
      const a = new Date(it.start.date + "T00:00:00"), z = new Date((it.end && it.end.date ? it.end.date : it.start.date) + "T00:00:00");
      let any = false;
      for (let d = new Date(a), n = 0; d < z && n < 62; d.setDate(d.getDate() + 1), n++) { out.push({ d: dstr(d), t: "", s }); any = true; }
      if (!any) out.push({ d: it.start.date, t: "", s });
    } else if (it.start.dateTime) {
      const dt = new Date(it.start.dateTime);
      out.push({ d: dstr(dt), t: `${pad(dt.getHours())}:${pad(dt.getMinutes())}`, s });
    }
  });
  return out;
}
export const groupByMonth = (evs) => { const m = {}; evs.forEach((e) => { (m[e.d.slice(0, 7)] = m[e.d.slice(0, 7)] || []).push({ d: e.d, t: e.t, s: e.s }); }); return m; };

// 保存した予定を読む（月ごとに1回だけ。読めたら true）
export const ensureCal = (month) => ensureCalYm(ymOf(month));
export async function ensureCalYm(ym) {
  if (cache.has(ym)) return false;
  cache.set(ym, { byDate: {}, at: null });
  try {
    const snap = await getDoc(doc(col("meta"), "cal_" + ym));
    if (snap.exists()) { const d = snap.data(); setMonth(ym, d.events || [], d.updatedAt); return (d.events || []).length > 0; }
  } catch (e) { cache.delete(ym); }
  return false;
}
function setMonth(ym, events, at) {
  const byDate = {};
  events.forEach((e) => { (byDate[e.d] = byDate[e.d] || []).push({ t: e.t || "", s: e.s }); });
  Object.values(byDate).forEach((a) => a.sort((x, y) => (x.t || "").localeCompare(y.t || "")));
  cache.set(ym, { byDate, at: at && at.toDate ? at.toDate() : at ? new Date(at) : null });
}
export const eventsOf = (date) => ((cache.get(date.slice(0, 7)) || {}).byDate || {})[date] || [];
export const importedAt = (month) => (cache.get(ymOf(month)) || {}).at || null;

// 日の帯に出す小さな表示（長いときは「…」で省略される。全文はマウスを載せると出る）
export function bandHtml(date) {
  const ev = eventsOf(date);
  if (!ev.length) return "";
  const txt = ev.map((e) => (e.t ? e.t + " " : "") + e.s).join(" ／ ");
  const work = ev.every((e) => /出勤/.test(e.s));
  return `<span class="cev${work ? " work" : ""}" title="${esc(txt)}">${esc(txt)}</span>`;
}

// 取り込む範囲：初回は今年の1月から、2回目以降は今月から。どちらも3か月先の月末まで
export function importRange(today = new Date()) {
  let first = false; try { first = localStorage.getItem(FLAG) !== "1"; } catch (e) { /* 続ける */ }
  const from = first ? new Date(2026, 0, 1) : new Date(today.getFullYear(), today.getMonth(), 1);
  const to = new Date(today.getFullYear(), today.getMonth() + 4, 1); // 3か月先の翌月1日（含まない）
  return { from, to, first };
}
const rfc = (d) => d.toISOString();
async function fetchAll(token, from, to) {
  const items = []; let pageToken = "";
  for (let n = 0; n < 20; n++) {
    const u = "https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=2500&timeMin=" + encodeURIComponent(rfc(from)) + "&timeMax=" + encodeURIComponent(rfc(to)) + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
    const r = await fetch(u, { headers: { Authorization: "Bearer " + token } });
    if (!r.ok) {
      let m = ""; try { m = (await r.json()).error.message; } catch (e) { /* 本文なし */ }
      throw new Error(r.status === 403 ? "Googleカレンダーを読む設定がまだのようです（" + m + "）" : `Googleカレンダーのエラー（${r.status}）${m ? "：" + m : ""}`);
    }
    const j = await r.json(); items.push(...(j.items || [])); pageToken = j.nextPageToken || ""; if (!pageToken) break;
  }
  return items;
}
export async function importCalendar() {
  const { from, to } = importRange();
  const token = await requestToken(CAL_SCOPE);
  const evs = toEvents(await fetchAll(token, from, to));
  const by = groupByMonth(evs);
  const yms = []; for (let d = new Date(from); d < to; d.setMonth(d.getMonth() + 1)) yms.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
  for (const ym of yms) {
    const events = (by[ym] || []).sort((a, b) => (a.d + a.t).localeCompare(b.d + b.t));
    await setDoc(doc(col("meta"), "cal_" + ym), { events, updatedAt: serverTimestamp() });
    setMonth(ym, events, new Date());
  }
  try { localStorage.setItem(FLAG, "1"); } catch (e) { /* 続ける */ }
  return { months: yms.length, count: evs.length };
}

// ---------- 小さな月のカレンダー（記帳画面の横の予算パネルの上） ----------
const MC_KEY = "ledger.miniCal";
export const miniCalHidden = () => { try { return localStorage.getItem(MC_KEY) === "0"; } catch (e) { return false; } };
export const setMiniCalHidden = (h) => { try { localStorage.setItem(MC_KEY, h ? "0" : "1"); } catch (e) { /* 続ける */ } };
export const shiftYm = (ym, d) => { const [y, m] = ym.split("-").map(Number); const t = new Date(y, m - 1 + d, 1); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}`; };
export const ymToMonth = (ym) => { const [y, m] = ym.split("-").map(Number); return `${String(y).slice(2)}.${m}`; };
export function miniCalHtml(ym, todayStr) {
  const [y, m] = ym.split("-").map(Number);
  const first = new Date(y, m - 1, 1), n = new Date(y, m, 0).getDate(), lead = first.getDay();
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push("<td class=\"o\"></td>");
  for (let d = 1; d <= n; d++) {
    const ds = `${ym}-${pad(d)}`, ev = eventsOf(ds);
    const dot = ev.length ? `<i class="dt${ev.every((e) => /出勤/.test(e.s)) ? "" : " b"}"></i>` : "";
    cells.push(`<td data-sd="cal-day" data-date="${ds}" class="${ds === todayStr ? "t" : ""}" title="${esc(ev.map((e) => (e.t ? e.t + " " : "") + e.s).join(" ／ "))}"><span class="n">${d}</span>${dot}</td>`);
  }
  const rows = []; for (let i = 0; i < cells.length; i += 7) rows.push(`<tr>${cells.slice(i, i + 7).join("")}</tr>`);
  return `<div class="mcal"><div class="mch"><button type="button" class="sub" data-sd="cal-prev" aria-label="前の月">◀</button><strong>${y}年${m}月</strong><button type="button" class="sub" data-sd="cal-next" aria-label="次の月">▶</button><button type="button" class="sub" data-sd="cal-hide">隠す</button></div>
    <table class="cal"><thead><tr><th class="sun">日</th><th>月</th><th>火</th><th>水</th><th>木</th><th>金</th><th class="sat">土</th></tr></thead><tbody>${rows.join("")}</tbody></table>
    <div class="note"><span style="color:#2f9e78">●</span> 出勤日　<span style="color:#d98a1c">●</span> それ以外の予定　日を押すとその日へ</div></div>`;
}
