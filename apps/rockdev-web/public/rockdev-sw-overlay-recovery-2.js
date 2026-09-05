self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([
    self.clients.claim(),
    self.clients.matchAll({ type: "window", includeUncontrolled: true }),
  ]).then(([, windows]) => {
    // Navigation during Firefox's activate event can fail with a protocol error.
    // Queue it as the next task, after this worker has reached "activated".
    setTimeout(() => {
      Promise.all(windows.map(async (client) => {
        try {
          await client.navigate(client.url);
        } catch {
          // A window may close while activation is in progress.
        }
      })).catch(() => undefined);
    }, 0);
  }));
});
