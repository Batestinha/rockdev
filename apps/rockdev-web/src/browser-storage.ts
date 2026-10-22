// Accessing the storage property itself can throw when the browser blocks it.
// Preferences are optional; protected offline data uses its own storage checks.
export function browserLocalStorage(): Storage | undefined {
  try { return window.localStorage; } catch { return undefined; }
}
