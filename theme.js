const KEY = "linknixTheme";
const allowed = new Set(["linknix", "lava", "jungle"]);
export const validTheme = value => allowed.has(value) ? value : "linknix";
export function applyTheme(value) {
  const theme = validTheme(value);
  document.documentElement.dataset.theme = theme;
  return theme;
}
export async function readTheme() {
  const result = await chrome.storage.local.get(KEY);
  return validTheme(result[KEY]);
}
export async function storeTheme(value) {
  await chrome.storage.local.set({ [KEY]: validTheme(value) });
}
export function watchTheme() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[KEY]) applyTheme(changes[KEY].newValue);
  });
}
