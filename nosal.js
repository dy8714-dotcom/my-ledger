// 「給与面を除く」：給与と、給与から出ていくお金（税金・社会保険・借入返済・生活費支給）を数字から外す
// 除く科目：76 家計費（生活費支給）／90 給与／94 税金／95 社会保険料／44〜47 借入金
const KEY = "ledger.noSal";
export const SAL_NOS = [76, 90, 94, 95];
export const DEBT_NOS = [44, 45, 46, 47];
export const isSalAcc = (a) => !!a && (SAL_NOS.includes(a.no) || DEBT_NOS.includes(a.no));
export function getNoSal() { try { return localStorage.getItem(KEY) !== "0"; } catch (e) { return true; } } // 既定は「除く」
export function setNoSal(on) { try { localStorage.setItem(KEY, on ? "1" : "0"); } catch (e) { /* 保存できなくても続ける */ } }
export const noSalBox = (on, id = "nosal") => `<label class="note nosal" title="給与・税金・社会保険・借入返済・生活費支給（76）を除いた数字にします">
  <input type="checkbox" ${id ? `id="${id}"` : ""} data-nosal ${on ? "checked" : ""}> 給与面を除く</label>`;
