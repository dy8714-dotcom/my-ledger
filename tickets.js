// 商品券の台帳（手順I12a）：券の台帳 tickets、記帳との連動（line.ticket）、月末の内訳の自動計算
import { state, col, loadAllVouchers } from "./state.js?v=0.2I66";
import { $, esc, yen, openModal, closeModal, showError } from "./util.js?v=0.2I66";
import { setDoc, doc } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const idxOf = (m) => { const [y, mm] = m.split(".").map((x) => parseInt(x, 10)); return y * 12 + (mm - 1); };
const accByNo = (no) => (state.accounts || []).find((a) => a.no === no);
const num = (t) => parseInt(String(t || "").replace(/[,，\s¥円]/g, "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)), 10) || 0;

export const TICKET_BASE = "26.11"; // 手で確定した内訳の基準月
export const listTickets = (all) => (state.tickets || []).filter((t) => all || t.active !== false);
export const ticketById = (id) => (state.tickets || []).find((t) => t.id === id) || null;
export const ticketByName = (name) => (state.tickets || []).find((t) => t.name === name) || null;

export async function saveTickets(items) {
  await setDoc(doc(col("meta"), "tickets"), { items, updatedAt: Date.now() });
  state.tickets = items;
}

// 券の指定つきの仕訳から、券ごとの増減（枚数）。fromIdx より後〜toIdx まで
export function ticketDeltas(list, fromIdx, toIdx) {
  const a21 = accByNo(21);
  const out = {}, unspec = [];
  if (!a21) return { out, unspec };
  list.forEach((v) => {
    if (v.deleted) return;
    const mi = idxOf(v.month);
    if (mi <= fromIdx || mi > toIdx) return;
    (v.lines || []).forEach((l) => {
      if (l.accId !== a21.id) return;
      if (l.ticket && l.ticket.id) {
        const q = l.ticket.qty || 0;
        out[l.ticket.id] = (out[l.ticket.id] || 0) + (l.side === "debit" ? q : -q);
      } else unspec.push({ v, l });
    });
  });
  return { out, unspec };
}

// 手で保存した月末の内訳のうち、month 以前でいちばん新しい月（基準）
export function basisMonth(month, snaps = state.snapshots || []) {
  const ms = [...new Set(snaps.filter((o) => o.key === "s21" && ((o.qty || 0) > 0 || o.amount)).map((o) => o.month))].filter((m) => idxOf(m) <= idxOf(month)).sort((a, b) => idxOf(b) - idxOf(a));
  return ms[0] || null;
}

// month 末の内訳の初期値：基準の内訳 ＋ 基準より後の券つき仕訳の増減。戻り値 { rows, unspec, basis }
export function prefillRows(list, month, snaps = state.snapshots || []) {
  const basis = basisMonth(month, snaps);
  if (!basis) return { rows: [], unspec: [], basis: null };
  const base = snaps.filter((o) => o.key === "s21" && o.month === basis);
  const map = new Map(); // key: ticketId か "L:ラベル"
  base.forEach((o) => {
    const t = o.ticketId ? ticketById(o.ticketId) : ticketByName(o.label);
    const k = t ? t.id : "L:" + o.label;
    const price = o.price !== undefined ? o.price : t ? t.faceValue : 0;
    const cur = map.get(k) || { label: t ? t.name : o.label, price, qty: 0, ticketId: t ? t.id : "" };
    cur.qty += o.qty || 0; map.set(k, cur);
  });
  const { out, unspec } = ticketDeltas(list, idxOf(basis), idxOf(month));
  // 基準の月のうち、内訳を保存した後の券つきの記帳も足す（保存した時点の増減は seen に控えてある）
  const seen = (base.find((o) => o.seen) || {}).seen;
  if (seen) {
    const now = ticketDeltas(list, idxOf(basis) - 1, idxOf(basis)).out;
    new Set([...Object.keys(now), ...Object.keys(seen)]).forEach((id) => {
      const d = (now[id] || 0) - (seen[id] || 0);
      if (d) out[id] = (out[id] || 0) + d;
    });
  }
  Object.keys(out).forEach((id) => {
    const t = ticketById(id);
    const cur = map.get(id) || { label: t ? t.name : "（不明な券）", price: t ? t.faceValue : 0, qty: 0, ticketId: id };
    cur.qty += out[id]; map.set(id, cur);
  });
  const rows = [...map.values()].filter((r) => r.qty !== 0).map((r) => ({ ...r, amount: r.price * r.qty }));
  return { rows, unspec, basis };
}

// ---------- 設定の画面「商品券」 ----------
export async function renderTickets() {
  const host = $("settings-body");
  host.innerHTML = `<section class="panel"><p class="note">読み込んでいます…</p></section>`;
  let list;
  try { list = await loadAllVouchers(); } catch (err) { host.innerHTML = ""; showError("読み込みに失敗しました：" + (err.code || err.message)); return; }
  draw(host, list);
}

function draw(host, list) {
  const ts = listTickets(true);
  const partyName = (id) => ((state.parties || []).find((p) => p.id === id) || {}).name || "？";
  const lastMonth = [...new Set((state.snapshots || []).filter((o) => o.key === "s21").map((o) => o.month))].sort((a, b) => idxOf(b) - idxOf(a))[0];
  const { out } = ticketDeltas(list, idxOf(TICKET_BASE), 9999);
  const labels = [...new Set((state.snapshots || []).filter((o) => o.key === "s21" && !o.ticketId && o.label).map((o) => o.label))];
  host.innerHTML = `<section class="panel"><h3><span class="bar"></span>商品券の台帳</h3>
    <p class="note">券の種類を一度登録しておくと、記帳で券と枚数を選ぶだけで、金額が入り、月末の内訳の枚数も自動で増減します。券はいつも額面で持ちます。安く買った差額は 84 商品評価益、失効・紛失は 85 商品評価損です。</p>
    <div class="tablewrap"><table class="tbl mtbl"><thead><tr><th>券の名前</th><th class="amt">額面（1枚）</th><th>使える取引先</th><th class="amt">${esc(TICKET_BASE)}月末以降の増減（枚）</th><th></th></tr></thead><tbody>
    ${ts.map((t) => `<tr><td>${esc(t.name)}${t.active === false ? ` <span class="muted">（使わない）</span>` : ""}</td><td class="amt num">${yen(t.faceValue || 0)}</td><td>${(t.partyIds || []).map((p) => esc(partyName(p))).join("、") || "—"}</td><td class="amt num">${out[t.id] || 0}</td><td><button type="button" data-edit="${esc(t.id)}">直す</button></td></tr>`).join("") || `<tr><td colspan="5" class="muted">まだありません。</td></tr>`}
    </tbody></table></div>
    <div class="actions" style="justify-content:flex-start"><button type="button" id="tk-add">券を追加</button>${labels.length ? `<button type="button" id="tk-map">月末の内訳の名前を台帳に対応づける（${labels.length}件）</button>` : ""}</div>
    ${lastMonth ? `<p class="note">月末の内訳の最新：${esc(lastMonth)}月度末。券の指定がない商品券の仕訳は、月末の内訳の画面に「券の指定なし」として出ます。</p>` : ""}</section>`;
  $("tk-add").addEventListener("click", () => editTicket(host, list, null));
  const mp = $("tk-map"); if (mp) mp.addEventListener("click", () => mapDialog(host, list, labels));
  host.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => editTicket(host, list, ticketById(b.dataset.edit))));
}

function editTicket(host, list, t) {
  const v = t || { name: "", faceValue: 0, partyIds: [], active: true };
  const parties = (state.parties || []).filter((p) => !p.hidden).sort((a, b) => String(a.name).localeCompare(String(b.name), "ja"));
  openModal(`<div class="dialog" role="dialog" aria-modal="true"><h3>${t ? "券を直す" : "券を追加"}</h3>
    <div class="vgrid" style="grid-template-columns:1fr 1fr;gap:8px">
      <div class="in"><label>券の名前</label><input type="text" id="tk-name" value="${esc(v.name)}"></div>
      <div class="in"><label>額面（1枚の金額）</label><input type="text" inputmode="numeric" id="tk-face" value="${v.faceValue || ""}" style="text-align:right"></div>
      <div class="in" style="grid-column:1/-1"><label>使える取引先（複数選べます。空なら全部）</label><select id="tk-parties" multiple size="6" style="width:100%">${parties.map((p) => `<option value="${esc(p.id)}"${(v.partyIds || []).includes(p.id) ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select></div>
      <div class="in"><label><input type="checkbox" id="tk-act" ${v.active !== false ? "checked" : ""}> 使う</label></div></div>
    <p class="note" id="tk-msg"></p>
    <div class="actions"><button type="button" class="sub" id="tk-cancel">やめる</button><button type="button" class="primary" id="tk-save">保存</button></div></div>`);
  $("tk-cancel").addEventListener("click", closeModal);
  $("tk-save").addEventListener("click", async () => {
    const name = $("tk-name").value.trim(), face = num($("tk-face").value);
    if (!name) return ($("tk-msg").textContent = "券の名前を入れてください。");
    if (!(face > 0)) return ($("tk-msg").textContent = "額面は1円以上で入れてください。");
    if ((state.tickets || []).some((x) => x.name === name && (!t || x.id !== t.id))) return ($("tk-msg").textContent = "同じ名前の券がすでにあります。");
    const item = { id: t ? t.id : "tk_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4), name, faceValue: face, partyIds: [...$("tk-parties").selectedOptions].map((o) => o.value), active: $("tk-act").checked };
    try {
      await saveTickets(t ? state.tickets.map((x) => (x.id === t.id ? item : x)) : [...(state.tickets || []), item]);
      closeModal(); draw(host, list);
    } catch (err) { $("tk-msg").textContent = "保存に失敗しました：" + (err.code || err.message); }
  });
}

// 今ある月末の内訳の名前を、台帳へ1回だけ対応づける
function mapDialog(host, list, labels) {
  const price = (lb) => { const o = (state.snapshots || []).filter((x) => x.key === "s21" && x.label === lb && x.price).sort((a, b) => idxOf(b.month) - idxOf(a.month))[0]; return o ? o.price : 0; };
  const opts = (lb) => { const same = ticketByName(lb); return `<option value="new">新しい券として登録</option>${listTickets(true).map((t) => `<option value="${esc(t.id)}"${same && same.id === t.id ? " selected" : ""}>${esc(t.name)}（${yen(t.faceValue)}）</option>`).join("")}<option value="skip">対応づけない</option>`; };
  openModal(`<div class="dialog" role="dialog" aria-modal="true" style="max-width:720px;width:96vw"><h3>月末の内訳の名前を台帳に対応づける</h3>
    <p class="note">今の月末の内訳にある名前ごとに、台帳のどの券にあたるかを選びます。「新しい券として登録」は、最近の1枚の金額を額面にして台帳へ登録します（あとで直せます）。</p>
    <table class="tbl mtbl"><thead><tr><th>内訳の名前</th><th class="amt">最近の1枚の金額</th><th>台帳の券</th></tr></thead><tbody>
    ${labels.map((lb, i) => `<tr><td>${esc(lb)}</td><td class="amt num">${yen(price(lb))}</td><td><select data-i="${i}">${opts(lb)}</select></td></tr>`).join("")}</tbody></table>
    <p class="note" id="mp-msg"></p>
    <div class="actions"><button type="button" class="sub" id="mp-cancel">やめる</button><button type="button" class="primary" id="mp-save">対応づける</button></div></div>`);
  $("mp-cancel").addEventListener("click", closeModal);
  $("mp-save").addEventListener("click", async () => {
    try {
      const tickets = [...(state.tickets || [])], pick = {};
      document.querySelectorAll("#modal select[data-i]").forEach((s) => {
        const lb = labels[+s.dataset.i];
        if (s.value === "skip") return;
        if (s.value === "new") {
          let t = tickets.find((x) => x.name === lb);
          if (!t) { t = { id: "tk_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4) + s.dataset.i, name: lb, faceValue: price(lb) || 1, partyIds: [], active: true }; tickets.push(t); }
          pick[lb] = t.id;
        } else pick[lb] = s.value;
      });
      const snaps = (state.snapshots || []).map((o) => (o.key === "s21" && !o.ticketId && pick[o.label] ? { ...o, ticketId: pick[o.label] } : o));
      await saveTickets(tickets);
      await setDoc(doc(col("meta"), "snapshots"), { items: snaps, updatedAt: Date.now() });
      state.snapshots = snaps;
      closeModal(); draw(host, list);
    } catch (err) { $("mp-msg").textContent = "保存に失敗しました：" + (err.code || err.message); }
  });
}
