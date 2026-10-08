import { afterEach, describe, expect, it, vi } from "vitest";
import { GoogleMapSession } from "../src/google-map-session.js";
import type { GoogleMapElement, GoogleMaps3DLibrary } from "../src/google-maps-loader.js";

function fixture(authorize?: () => Promise<void>) {
  vi.useFakeTimers();
  let resolve!: (library: GoogleMaps3DLibrary) => void;
  let reject!: (error: Error) => void;
  const load = vi.fn(() => new Promise<GoogleMaps3DLibrary>((yes, no) => { resolve = yes; reject = no; }));
  const element = Object.assign(new EventTarget(), { remove: vi.fn() }) as unknown as GoogleMapElement;
  const create = vi.fn(() => element), attach = vi.fn(), onFailure = vi.fn(), onLoading = vi.fn();
  const session = new GoogleMapSession({ load, create, attach, onFailure, onLoading, ...(authorize ? { authorize } : {}) });
  return { session, load, create, attach, element, onFailure, onLoading,
    resolve: () => resolve({} as GoogleMaps3DLibrary), reject: () => reject(new Error("quota")) };
}
afterEach(() => vi.useRealTimers());

describe("one Google map load per mounted workspace", () => {
  it("waits for one server allowance and reuses it with the retained map", async () => {
    let allow!: () => void;
    const authorize = vi.fn(() => new Promise<void>(resolve => { allow = resolve; }));
    const f = fixture(authorize); f.session.setActive(true); f.resolve(); await Promise.resolve();
    expect(authorize).toHaveBeenCalledTimes(1); expect(f.create).not.toHaveBeenCalled();
    f.session.setActive(false); f.session.setActive(true);
    allow(); await Promise.resolve(); expect(f.create).toHaveBeenCalledTimes(1);
    f.element.dispatchEvent(Object.assign(new Event("gmp-steadychange"), { isSteady: true }));
    for (let i = 0; i < 10; i++) { f.session.setActive(false); f.session.setActive(true); }
    expect(authorize).toHaveBeenCalledTimes(1); f.session.dispose();
  });
  it("abandons a late allowance while hidden and requests a fresh one on return", async () => {
    let allow!: () => void;
    const authorize = vi.fn(() => new Promise<void>(resolve => { allow = resolve; }));
    const f = fixture(authorize); f.session.setActive(true); f.resolve(); await Promise.resolve();
    f.session.setActive(false); allow(); await Promise.resolve();
    expect(f.create).not.toHaveBeenCalled();
    f.session.setActive(true); expect(authorize).toHaveBeenCalledTimes(2);
    allow(); await Promise.resolve(); expect(f.create).toHaveBeenCalledTimes(1); f.session.dispose();
  });
  it("refuses map creation after the usage limit is reached without automatic retries", async () => {
    const authorize = vi.fn().mockRejectedValue(new Error("Daily 3D limit reached"));
    const f = fixture(authorize); f.session.setActive(true); f.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.onFailure).toHaveBeenCalledWith("Daily 3D limit reached", "UNKNOWN_ERROR");
    f.session.setActive(false); f.session.setActive(true);
    expect(authorize).toHaveBeenCalledTimes(1); expect(f.create).not.toHaveBeenCalled(); f.session.dispose();
  });
  it.each(["logout", "timeout"])("cannot use an allowance received after %s", async reason => {
    let allow!: () => void;
    const f = fixture(() => new Promise<void>(resolve => { allow = resolve; }));
    f.session.setActive(true); f.resolve(); await Promise.resolve();
    if (reason === "logout") f.session.dispose(); else await vi.advanceTimersByTimeAsync(20_000);
    allow(); await Promise.resolve(); expect(f.create).not.toHaveBeenCalled(); f.session.dispose();
  });
  it("gives the initial scene its own bounded time after a slow script load", async () => {
    const f = fixture(); f.session.setActive(true);
    await vi.advanceTimersByTimeAsync(15_000); f.resolve(); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.create).toHaveBeenCalledTimes(1); expect(f.onFailure).not.toHaveBeenCalled();
    f.element.dispatchEvent(Object.assign(new Event("gmp-steadychange"), { isSteady: true }));
    await vi.advanceTimersByTimeAsync(30_000); expect(f.onFailure).not.toHaveBeenCalled(); f.session.dispose();
  });
  it("ends an initial scene that never becomes steady without a second admission", async () => {
    const authorize = vi.fn().mockResolvedValue(undefined), f = fixture(authorize);
    f.session.setActive(true); f.resolve(); await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(29_999); expect(f.onFailure).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(f.onFailure).toHaveBeenCalledTimes(1);
    f.element.dispatchEvent(Object.assign(new Event("gmp-steadychange"), { isSteady: true }));
    f.session.setActive(false); f.session.setActive(true);
    expect(f.onFailure).toHaveBeenCalledTimes(1); expect(authorize).toHaveBeenCalledTimes(1);
    expect(f.create).toHaveBeenCalledTimes(1); f.session.dispose();
  });

  it("does not load until explicitly active; rapid toggles share the pending load", async () => {
    const f = fixture();
    f.session.setActive(false); expect(f.load).not.toHaveBeenCalled();
    f.session.setActive(true); f.session.setActive(false); f.session.setActive(true);
    expect(f.load).toHaveBeenCalledTimes(1);
    f.resolve(); await Promise.resolve();
    expect(f.create).toHaveBeenCalledTimes(1);
    f.element.dispatchEvent(Object.assign(new Event("gmp-steadychange"), { isSteady: true }));
    for (let i = 0; i < 10; i++) { f.session.setActive(false); f.session.setActive(true); }
    await vi.advanceTimersByTimeAsync(21_000);
    expect(f.create).toHaveBeenCalledTimes(1); expect(f.attach).toHaveBeenCalledTimes(1);
    expect(f.onFailure).not.toHaveBeenCalled();
    f.session.dispose(); expect(f.element.remove).toHaveBeenCalledTimes(1);
  });

  it("does not create or show a map if switched off during script loading", async () => {
    const f = fixture(); f.session.setActive(true); f.session.setActive(false);
    f.resolve(); await Promise.resolve();
    expect(f.create).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(21_000); expect(f.onFailure).not.toHaveBeenCalled();
    f.session.setActive(true); expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.load).toHaveBeenCalledTimes(1); f.session.dispose();
  });

  it("cannot resurrect a map after logout during initialization", async () => {
    const f = fixture(); f.session.setActive(true); f.session.dispose();
    f.resolve(); await Promise.resolve();
    f.session.setActive(true); expect(f.create).not.toHaveBeenCalled();
    expect(f.onFailure).not.toHaveBeenCalled();
  });

  it.each(["network", "map", "timeout", "authorization"])("fails once for %s without automatic reloads", async failure => {
    const f = fixture(); f.session.setActive(true);
    if (failure === "network") f.reject();
    else if (failure === "timeout") await vi.advanceTimersByTimeAsync(20_000);
    else { f.resolve(); await Promise.resolve();
      if (failure === "map") f.element.dispatchEvent(new Event("gmp-error"));
      else f.session.fail("Authorization failed"); }
    await Promise.resolve(); await Promise.resolve();
    f.session.setActive(false); f.session.setActive(true);
    f.resolve(); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(21_000);
    expect(f.onFailure).toHaveBeenCalledTimes(1); expect(f.load).toHaveBeenCalledTimes(1);
    if (failure === "timeout" || failure === "network") expect(f.create).not.toHaveBeenCalled();
    f.session.dispose();
  });
});
