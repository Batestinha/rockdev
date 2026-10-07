import { Component, type ErrorInfo, type ReactNode } from "react";

const GOOGLE_3D_RENDER_FAILURE = "Google 3D could not render this map. Continue in 2D.";

/** Keeps a Google custom-element failure inside the map instead of unmounting RockDev. */
export class GoogleMapErrorBoundary extends Component<{
  children: ReactNode;
  onFailure: (message: string) => void;
}, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown, information: ErrorInfo): void {
    // SDK errors can contain credential-bearing URLs. Keep diagnostics generic.
    console.error("Google 3D render failure");
    this.props.onFailure(GOOGLE_3D_RENDER_FAILURE);
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
