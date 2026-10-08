import {GoogleMapsError, type GoogleMapElement, type GoogleMaps3DLibrary } from "./google-maps-loader.js";
import type {Google3DObservation} from '@topomare/rockdev-contracts';

/** Owns one billable map for the entire mounted workspace, including hidden tabs. */
export class GoogleMapSession {
  private active = false;
  private disposed = false;
  private failed = false;
  private ready = false;
  private pending = false;
  private authorizing = false;
  private library: GoogleMaps3DLibrary | undefined;
  private map: GoogleMapElement | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly options: {
    load: () => Promise<GoogleMaps3DLibrary>;
    authorize?: () => Promise<void>;
    create: (library: GoogleMaps3DLibrary) => GoogleMapElement;
    attach: (map: GoogleMapElement, library: GoogleMaps3DLibrary) => void;
    onLoading: (loading: boolean) => void;
    onFailure: (message: string,result?:Google3DObservation['result']) => void;
    timeoutMs?: number;
    renderTimeoutMs?: number;
  }) {}

  setActive(active: boolean): void {
    this.active = active;
    clearTimeout(this.timer);
    if (!active || this.disposed || this.failed || this.ready) return;
    this.options.onLoading(true);
    this.armTimeout();
    if (this.map || this.pending) return;
    if (this.library) { this.initialize(); return; }
    this.pending = true;
    void this.options.load().then(library => {
      this.pending = false;
      this.library = library;
      if (this.active) this.initialize();
    }).catch((error:unknown) => this.fail("Google 3D is unavailable. Check the connection, browser, API key or daily quota. Continue in 2D.",
      error instanceof GoogleMapsError?error.result:'UNKNOWN_ERROR'));
  }

  private initialize(): void {
    if (!this.active || this.disposed || this.failed || this.map || !this.library || this.authorizing) return;
    if (!this.options.authorize) { this.createMap(); return; }
    this.authorizing = true;
    void this.options.authorize().then(() => {
      this.authorizing = false;
      // An allowance is consumed even if the start was abandoned. Do not carry
      // unused permissions across hidden tabs, days, logout or an expired start.
      if (this.active) this.createMap();
    }).catch((error: unknown) => {
      this.authorizing = false;
      this.fail(error instanceof Error ? error.message : "Rockdev could not check its 3D usage limit. Continue in 2D.");
    });
  }

  private createMap(): void {
    if (!this.active || this.disposed || this.failed || this.map || !this.library) return;
    try {
      const map = this.options.create(this.library);
      this.map = map;
      map.addEventListener("gmp-error", this.onError);
      map.addEventListener("gmp-steadychange", this.onSteady);
      this.options.attach(map, this.library);
      // Script loading and admission must not consume the first scene budget.
      this.armTimeout();
    } catch { this.onError(); }
  }
  private armTimeout(): void {
    clearTimeout(this.timer);
    if (!this.active || this.disposed || this.failed || this.ready) return;
    const milliseconds = this.map
      ? this.options.renderTimeoutMs ?? this.options.timeoutMs ?? 30_000
      : this.options.timeoutMs ?? 20_000;
    this.timer = setTimeout(() => this.fail("Google 3D took too long to load. Continue in 2D."), milliseconds);
  }
  private onError = (): void => this.fail("Google 3D could not start. Check browser support, authorization or Google usage limits. Continue in 2D.");
  private onSteady = (event: Event): void => {
    if (!(event as Event & { isSteady?: boolean }).isSteady || this.failed || this.disposed) return;
    this.ready = true;
    clearTimeout(this.timer);
    this.options.onLoading(false);
  };
  fail(message: string,result:Google3DObservation['result']='UNKNOWN_ERROR'): void {
    if (this.disposed || this.failed) return;
    this.failed = true;
    clearTimeout(this.timer);
    this.options.onLoading(false);
    this.options.onFailure(message,result);
  }
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.map?.removeEventListener("gmp-error", this.onError);
    this.map?.removeEventListener("gmp-steadychange", this.onSteady);
    this.map?.remove();
    this.map = undefined;
  }
}
