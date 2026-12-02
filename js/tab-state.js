export function readTab(key) {
  try {
    return sessionStorage.getItem("anime-genie:" + key);
  } catch {
    return null;
  }
}

export function rememberTab(key, value) {
  try {
    sessionStorage.setItem("anime-genie:" + key, value);
  } catch {
    // Tab switching still works when browser storage is unavailable.
  }
}
