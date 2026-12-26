export const byId = id => document.getElementById(id);

export async function request(type, fields = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...fields });
  if (!response?.ok) throw new Error(response?.error || "The extension could not complete the request.");
  return response.value;
}
