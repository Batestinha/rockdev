import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";

class Worker extends EventTarget {
  state: ServiceWorkerState = "activated";
  postMessage = vi.fn();
  change(state: ServiceWorkerState) { this.state = state; this.dispatchEvent(new Event("statechange")); }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function browser() {
  const active = new Worker();
  const registration = Object.assign(new EventTarget(), {
    active: active as Worker | null,
    waiting: null as Worker | null,
    installing: null as Worker | null,
    update: vi.fn(async () => registration),
    unregister: vi.fn(() => { throw new Error("Must preserve the offline application"); }),
  });
  const serviceWorker = Object.assign(new EventTarget(), {
    controller: active as Worker | null,
    ready:Promise.resolve(registration),
    register: vi.fn(async () => registration),
  });
  const navigator = { serviceWorker, onLine: true };
  const reload = vi.fn();
  const window = Object.assign(new EventTarget(), { location: { reload }, setInterval, clearInterval });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible",querySelector:()=>null });
  vi.stubGlobal("navigator", navigator);
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  return { active, registration, serviceWorker, navigator, reload, window, document };
}

async function settle() { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }

describe("Rockdev application updates", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.resetModules(); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("announces an installed update without activating it or reloading open forms", async () => {
    const state = browser();
    const updates = await import("../src/application-update.js");
    const notify = vi.fn();
    updates.subscribeToRockdevApplicationUpdates(notify);
    updates.initializeRockdevApplicationUpdates();
    expect(state.serviceWorker.register).not.toHaveBeenCalled();
    state.window.dispatchEvent(new Event('rockexplorer:first-useful-map'));
    await settle();
    expect(state.serviceWorker.register).toHaveBeenCalledWith("/sw.js", { scope: "/", updateViaCache: "none" });
    const replacement = new Worker(); replacement.state = "installing";
    state.registration.installing = replacement;
    state.registration.dispatchEvent(new Event("updatefound"));
    state.registration.waiting = replacement;
    replacement.change("installed");
    expect(notify).toHaveBeenCalled();
    expect(replacement.postMessage).not.toHaveBeenCalled();
    expect(state.reload).not.toHaveBeenCalled();
  });

  it("preserves this tab when another tab activates the replacement", async () => {
    const state = browser();
    const updates = await import("../src/application-update.js");
    updates.initializeRockdevApplicationUpdates();
    state.window.dispatchEvent(new Event('rockexplorer:first-useful-map'));
    const notify = vi.fn(); updates.subscribeToRockdevApplicationUpdates(notify);
    state.serviceWorker.controller = new Worker();
    state.serviceWorker.dispatchEvent(new Event("controllerchange"));
    expect(notify).toHaveBeenCalledOnce();
    expect(state.reload).not.toHaveBeenCalled();
  });

  it("does not announce the first installation as an update", async () => {
    const state = browser();
    state.serviceWorker.controller = null; state.registration.active = null;
    const updates = await import("../src/application-update.js");
    const notify = vi.fn(); updates.subscribeToRockdevApplicationUpdates(notify);
    updates.initializeRockdevApplicationUpdates();
    state.window.dispatchEvent(new Event('rockexplorer:first-useful-map'));
    state.serviceWorker.controller = new Worker();
    state.serviceWorker.dispatchEvent(new Event("controllerchange"));
    await settle();
    expect(notify).not.toHaveBeenCalled();
    expect(state.reload).not.toHaveBeenCalled();
  });

  it("does not announce a first worker that is briefly waiting", async () => {
    const state = browser();
    state.serviceWorker.controller = null; state.registration.active = null;
    const first = new Worker(); first.state = "installed";
    state.registration.waiting = first;
    const updates = await import("../src/application-update.js");
    const notify = vi.fn(); updates.subscribeToRockdevApplicationUpdates(notify);
    updates.initializeRockdevApplicationUpdates();
    state.window.dispatchEvent(new Event('rockexplorer:first-useful-map')); await settle();
    expect(notify).not.toHaveBeenCalled();
    state.registration.waiting = null; state.registration.active = first;
    state.serviceWorker.controller = first;
    state.serviceWorker.dispatchEvent(new Event("controllerchange"));
    expect(notify).not.toHaveBeenCalled();
  });

  it("waits for both activation and control, then reloads once for an explicit request", async () => {
    const state = browser();
    const replacement = new Worker(); replacement.state = "installed";
    state.registration.waiting = replacement;
    const updates = await import("../src/application-update.js");
    const first = updates.updateRockdevApplication();
    expect(updates.updateRockdevApplication()).toBe(first);
    await settle();
    expect(replacement.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    state.serviceWorker.controller = replacement;
    state.serviceWorker.dispatchEvent(new Event("controllerchange"));
    expect(state.reload).not.toHaveBeenCalled();
    replacement.change("activated");
    await first;
    expect(state.reload).toHaveBeenCalledOnce();
    await updates.updateRockdevApplication();
    expect(state.reload).toHaveBeenCalledOnce();
    expect(state.registration.unregister).not.toHaveBeenCalled();
  });

  it("waits through an in-progress installation instead of reloading the old shell", async () => {
    const state = browser();
    const replacement = new Worker(); replacement.state = "installing";
    state.registration.installing = replacement;
    const updates = await import("../src/application-update.js");
    const update = updates.updateRockdevApplication(); await settle();
    expect(state.reload).not.toHaveBeenCalled();
    replacement.change("installed");
    expect(replacement.postMessage).toHaveBeenCalledOnce();
    state.serviceWorker.controller = replacement;
    replacement.change("activated");
    await update;
    expect(state.reload).toHaveBeenCalledOnce();
  });

  it("times out without a delayed reload when a blocked network update eventually completes", async () => {
    const state = browser();
    const network = deferred<typeof state.registration>();
    state.registration.update.mockReturnValue(network.promise);
    const updates = await import("../src/application-update.js");
    const update = updates.updateRockdevApplication();
    const outcome = expect(update).rejects.toThrow("could not finish downloading");
    await vi.advanceTimersByTimeAsync(180_000); await outcome;
    network.resolve(state.registration); await settle();
    expect(state.reload).not.toHaveBeenCalled();
  });

  it("times out a waiting worker and removes the late activation reload path", async () => {
    const state = browser();
    const replacement = new Worker(); replacement.state = "installed";
    state.registration.waiting = replacement;
    const updates = await import("../src/application-update.js");
    const update = updates.updateRockdevApplication();
    const outcome = expect(update).rejects.toThrow("could not finish downloading");
    await vi.advanceTimersByTimeAsync(180_000); await outcome;
    state.serviceWorker.controller = replacement; replacement.change("activated");
    state.serviceWorker.dispatchEvent(new Event("controllerchange")); await settle();
    expect(state.reload).not.toHaveBeenCalled();
  });

  it("keeps waiting while an older worker delays activation, then reloads", async () => {
    const state = browser();
    const replacement = new Worker(); replacement.state = "installed";
    state.registration.waiting = replacement;
    const updates = await import("../src/application-update.js");
    let failed = false;
    void updates.updateRockdevApplication().catch(() => { failed = true; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failed).toBe(false); expect(state.reload).not.toHaveBeenCalled();
    state.serviceWorker.controller = replacement; replacement.change("activated");
    state.serviceWorker.dispatchEvent(new Event("controllerchange")); await settle();
    expect(failed).toBe(false); expect(state.reload).toHaveBeenCalledOnce();
  });

  it("can retry a rejected download without unregistering or clearing storage", async () => {
    const state = browser();
    state.registration.update.mockRejectedValueOnce(new Error("network down"));
    const updates = await import("../src/application-update.js");
    await expect(updates.updateRockdevApplication()).rejects.toThrow("Your saved field work is preserved");
    await updates.updateRockdevApplication();
    expect(state.reload).toHaveBeenCalledOnce();
    expect(state.registration.unregister).not.toHaveBeenCalled();
  });

  it("does not attempt to update or reload offline", async () => {
    const state = browser(); state.navigator.onLine = false;
    const updates = await import("../src/application-update.js");
    updates.initializeRockdevApplicationUpdates();
    state.window.dispatchEvent(new Event('rockexplorer:first-useful-map'));
    await expect(updates.updateRockdevApplication()).rejects.toThrow("Connect to the internet");
    expect(state.serviceWorker.register).not.toHaveBeenCalled();
    expect(state.reload).not.toHaveBeenCalled();
  });

  it("checks long-lived visible tabs and reconnection without polling a hidden tab", async () => {
    const state = browser();
    const updates = await import("../src/application-update.js");
    const dispose = updates.initializeRockdevApplicationUpdates();
    state.window.dispatchEvent(new Event('rockexplorer:first-useful-map')); await settle();
    expect(state.registration.update).toHaveBeenCalledOnce();
    state.document.visibilityState = "hidden";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.registration.update).toHaveBeenCalledOnce();
    state.document.visibilityState = "visible";
    state.document.dispatchEvent(new Event("visibilitychange")); await settle();
    expect(state.registration.update).toHaveBeenCalledTimes(2);
    state.window.dispatchEvent(new Event("online")); await settle();
    expect(state.registration.update).toHaveBeenCalledTimes(2);
    dispose(); await vi.advanceTimersByTimeAsync(120_000);
    expect(state.registration.update).toHaveBeenCalledTimes(2);
    expect(state.reload).not.toHaveBeenCalled();
  });

  it("retains the encrypted queue and downloaded map bytes across the explicit update", async () => {
    vi.useRealTimers();
    browser();
    const indexedDB = new IDBFactory(); vi.stubGlobal("indexedDB", indexedDB);
    const open = indexedDB.open("topomare-rockdev-offline-v1", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("queue");
    const database = await new Promise<IDBDatabase>((resolve) => { open.onsuccess = () => resolve(open.result); });
    const encrypted = new Uint8Array([17, 23, 44, 91]);
    const write = database.transaction("queue", "readwrite"); write.objectStore("queue").put(encrypted, "unsynced");
    await new Promise<void>((resolve) => { write.oncomplete = () => resolve(); });
    const maps = new Map([["saved.pmtiles", new Uint8Array([80, 77, 84, 105, 108, 101, 115])]]);
    vi.stubGlobal("caches", { delete: vi.fn(() => { maps.clear(); }) });
    const updates = await import("../src/application-update.js");
    await updates.updateRockdevApplication();
    const read = database.transaction("queue").objectStore("queue").get("unsynced");
    const retained = await new Promise<unknown>((resolve) => { read.onsuccess = () => resolve(read.result); });
    expect(retained).toEqual(encrypted);
    expect(maps.get("saved.pmtiles")).toEqual(new Uint8Array([80, 77, 84, 105, 108, 101, 115]));
    database.close();
  });
});
