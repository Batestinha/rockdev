/** Release a response that the caller will not read, including failed fallbacks. */
export async function discardResponseBody(response: Response): Promise<void> {
  // Unread fetch bodies can retain browser request resources and stall later
  // low-priority requests, including an explicit service-worker update.
  try { await response.body?.cancel(); }
  catch { /* An aborted or already consumed body has nothing left to release. */ }
}
