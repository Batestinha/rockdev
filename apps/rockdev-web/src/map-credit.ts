const escapeHtml=(value:string)=>value.replace(/[&<>"']/gu,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
export const OSM_CREDIT_HTML='© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
/** Compact text attribution is permitted when space is limited. The ion
 * Google image has no CORP header and cannot load inside our isolated editor.
 * Replace only that known logo, retaining all provider/data/license credits. */
export function cesiumCreditHtml(html:string){
  return html.replace(/<img\b[^>]*\bsrc\s*=\s*(["'])https:\/\/assets\.ion\.cesium\.com\/google-credit\.png\1[^>]*>/giu,
    '<span class="cesium-google-credit">Google Maps</span>');
}
export function mapCreditHtml(credit:{text:string;url:string}){
  if(credit.url==='https://www.openstreetmap.org/copyright'&&credit.text==='© OpenStreetMap contributors')return OSM_CREDIT_HTML;
  if(!/^https?:\/\//u.test(credit.url))return escapeHtml(credit.text);
  return `<a href="${escapeHtml(credit.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(credit.text)}</a>`;
}
