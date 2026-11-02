import {afterExplorerReady,prepareShellInBackground,ensureOfflineShell} from '@topomare/rockexplorer/map/offline-preparation';
// Only a bound on a stuck update: a slow phone connection or an older worker
// finishing its last download can legitimately take minutes.
const UPDATE_TIMEOUT_MS = 180_000;
const UPDATE_CHECK_INTERVAL_MS = 60_000;
const listeners = new Set<() => void>();
let updateAvailable = false;
let registration: Promise<ServiceWorkerRegistration> | undefined;
let stop: (() => void) | undefined;
let updating: Promise<void> | undefined;

function announceUpdate(): void {
  updateAvailable = true;
  for (const listener of listeners) listener();
}

export function subscribeToRockdevApplicationUpdates(listener: () => void): () => void {
  listeners.add(listener);
  if (updateAvailable) listener();
  return () => { listeners.delete(listener); };
}

function registerApplication(): Promise<ServiceWorkerRegistration> {
  if (!registration) {
    registration = navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((value) => {
        const replacesControlledWorker = (worker: ServiceWorker) =>
          (value.active !== null && value.active !== worker) ||
          (navigator.serviceWorker.controller !== null && navigator.serviceWorker.controller !== worker);
        const observeInstaller = () => {
          const worker = value.installing;
          if (!worker) return;
          const changed = () => {
            if (worker.state === "installed" && replacesControlledWorker(worker)) announceUpdate();
            if (["installed", "activated", "redundant"].includes(worker.state)) worker.removeEventListener("statechange", changed);
          };
          worker.addEventListener("statechange", changed);
          changed();
        };
        value.addEventListener("updatefound", observeInstaller);
        observeInstaller();
        // A first install can briefly be waiting in Firefox while this tab is
        // still uncontrolled. It is an update only if another worker exists.
        if (value.waiting && replacesControlledWorker(value.waiting)) announceUpdate();
        prepareShellInBackground(value);
        return value;
      }).catch((error: unknown) => { registration = undefined; throw error; });
  }
  return registration;
}

// Install once outside React's render lifecycle. Finding or activating a worker
// never reloads a tab: the user may have an unsaved form or a field queue in use.
export function initializeRockdevApplicationUpdates(): () => void {
  if (stop) return stop;
  if (!("serviceWorker" in navigator)) return () => undefined;
  let lastCheck = -Infinity;
  let checking = false;
  let hadController = navigator.serviceWorker.controller !== null;
  const controlled = () => {
    if (hadController) announceUpdate();
    hadController = navigator.serviceWorker.controller !== null;
  };
  const check = () => {
    if (!navigator.onLine || document.visibilityState !== "visible" || checking
      || Date.now() - lastCheck < UPDATE_CHECK_INTERVAL_MS) return;
    checking = true;
    lastCheck = Date.now();
    void registerApplication().then((value) => value.update()).catch(() => undefined)
      .finally(() => { checking = false; });
  };
  navigator.serviceWorker.addEventListener("controllerchange", controlled);
  window.addEventListener("online", check);
  document.addEventListener("visibilitychange", check);
  const interval = window.setInterval(check, UPDATE_CHECK_INTERVAL_MS);
  const stopInitial=afterExplorerReady(check);
  stop = () => {
    stopInitial();
    window.clearInterval(interval);
    navigator.serviceWorker.removeEventListener("controllerchange", controlled);
    window.removeEventListener("online", check);
    document.removeEventListener("visibilitychange", check);
    stop = undefined;
  };
  return stop;
}

function activateWorker(value: ServiceWorkerRegistration, signal: AbortSignal): Promise<void> {
  const worker = value.installing ?? value.waiting ?? value.active;
  if (!worker) return Promise.reject(new Error("Rockdev could not install its update. Try again while online."));
  return new Promise((resolve, reject) => {
    let requested = false;
    const cleanup = () => {
      worker.removeEventListener("statechange", changed);
      navigator.serviceWorker.removeEventListener("controllerchange", changed);
      signal.removeEventListener("abort", aborted);
    };
    const aborted = () => { cleanup(); reject(signal.reason); };
    const changed = () => {
      if (signal.aborted) { aborted(); return; }
      if (worker.state === "redundant") {
        cleanup(); reject(new Error("Rockdev could not install its update. Try again while online."));
      } else if (worker.state === "activated" && navigator.serviceWorker.controller === worker) {
        cleanup(); resolve();
      } else if (worker.state === "installed" && !requested) {
        requested = true;
        worker.postMessage({ type: "SKIP_WAITING" });
      }
    };
    signal.addEventListener("abort", aborted, { once: true });
    worker.addEventListener("statechange", changed);
    navigator.serviceWorker.addEventListener("controllerchange", changed);
    changed();
  });
}

// Explicit user action only. Do not unregister workers or clear browser storage:
// those operations can destroy retained field work and downloaded map packs.
export function updateRockdevApplication(): Promise<void> {
  if (updating) return updating;
  if (!navigator.onLine) return Promise.reject(new Error("Connect to the internet to update Rockdev. Your saved field work is preserved."));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error("Rockdev could not finish downloading its update. Try again while online. Your saved field work is preserved.");
      controller.abort(error);
      reject(error);
    }, UPDATE_TIMEOUT_MS);
  });
  const update = async () => {
    if ("serviceWorker" in navigator) {
      const value = await registerApplication();
      controller.signal.throwIfAborted();
      await value.update();
      controller.signal.throwIfAborted();
      await activateWorker(value, controller.signal);
    }
    controller.signal.throwIfAborted();
    window.location.reload();
  };
  updating = Promise.race([update(), timeout]).catch((error: unknown) => {
    updating = undefined;
    if (controller.signal.aborted) throw controller.signal.reason;
    throw new Error("Rockdev could not download its update. Try again while online. Your saved field work is preserved.", { cause: error });
  }).finally(() => { clearTimeout(timer); });
  return updating;
}

export async function prepareOfflineApplication(){
  if(import.meta.env.PROD&&'serviceWorker' in navigator)await ensureOfflineShell(await registerApplication());
}
