/* Zugangs-Token der Handy-Seiten (/tanken, /konto, /fest).
   Die App auf dem iPhone-Home-Bildschirm hat einen eigenen Speicher, getrennt von Safari. Deshalb steht
   das Token immer auch in der Adresse: „Zum Home-Bildschirm“ übernimmt es dann in die App. */
const oldKey = (key) => `${key}:old`;
const replaced = (key) => {
  try { return JSON.parse(localStorage.getItem(oldKey(key))) || []; } catch { return []; }
};
const isApp = () => window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
const showInAddress = (token) => window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${token}`);

export function storePhoneToken(key, token) {
  const previous = localStorage.getItem(key);
  const old = [...replaced(key), previous].filter((t) => t && t !== token).slice(-10);
  localStorage.setItem(oldKey(key), JSON.stringify(old));
  localStorage.setItem(key, token);
  showInAddress(token);
}

export function readPhoneToken(key) {
  const fromLink = window.location.hash.slice(1);
  // Das Symbol auf dem Home-Bildschirm behält sein altes Token: ein inzwischen neu gescanntes gilt weiter
  if (fromLink && !(isApp() && replaced(key).includes(fromLink))) storePhoneToken(key, fromLink);
  const token = localStorage.getItem(key) || "";
  if (token) showInAddress(token);
  return token;
}
