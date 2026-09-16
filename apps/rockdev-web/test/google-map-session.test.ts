import { afterEach, describe, expect, it, vi } from "vitest";
import { GoogleMapSession } from "../src/google-map-session.js";
import type { GoogleMapElement, GoogleMaps3DLibrary } from "../src/google-maps-loader.js";

function fixture() {
  vi.useFakeTimers();
  let resolve!: (library: GoogleMaps3DLibrary) => void;
  let reject!: (error: Error) => void;
  const load = vi.fn(() => new Promise<GoogleMaps3DLibrary>((yes, no) => { resolve = yes; reject = no; }));
  const element = Object.assign(new EventTarget(), { remove: vi.fn() }) as unknown as GoogleMapElement;
  const create = vi.fn(() => element), attach = vi.fn(), onFailure = vi.fn(), onLoading = vi.fn();
  const session = new GoogleMapSession({ load, create, attach, onFailure, onLoading });
  return { session, load, create, attach, element, onFailure, onLoading,
    resolve: () => resolve({} as GoogleMaps3DLibrary), reject: () => reject(new Error("quota")) };
}
afterEach(() => vi.useRealTimers());

describe("one Google map load per mounted workspace", () => {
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
