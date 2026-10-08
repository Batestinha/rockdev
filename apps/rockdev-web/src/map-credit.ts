const escapeHtml=(value:string)=>value.replace(/[&<>"']/gu,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
export const OSM_CREDIT_HTML='© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
export function mapCreditHtml(credit:{text:string;url:string}){
  if(credit.url==='https://www.openstreetmap.org/copyright'&&credit.text==='© OpenStreetMap contributors')return OSM_CREDIT_HTML;
  if(!/^https?:\/\//u.test(credit.url))return escapeHtml(credit.text);
  return `<a href="${escapeHtml(credit.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(credit.text)}</a>`;
}
