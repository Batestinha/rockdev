import { Alert, Button, Result, Spin } from "antd";
import { LogIn, LogOut } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

export interface BrowserSession {
  authenticated: true;
  user: { id: string; displayName: string };
}

type SessionState =
  | { kind: "LOADING" }
  | { kind: "ANONYMOUS" }
  | { kind: "ERROR"; message: string }
  | { kind: "AUTHENTICATED"; session: BrowserSession };

export function csrfToken(): string | undefined {
  const names = ["__Host-topomare-csrf", "topomare_csrf"];
  for (const part of document.cookie.split(";")) {
    const [rawName, ...rawValue] = part.trim().split("=");
    if (rawName && names.includes(rawName)) {
      return decodeURIComponent(rawValue.join("="));
    }
  }
  return undefined;
}

export async function apiRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
    const csrf = csrfToken();
    if (csrf) {
      headers.set("x-topomare-csrf", csrf);
    }
  }
  return fetch(`/api${path}`, { ...init, headers, credentials: "same-origin" });
}

export async function platformRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
    const csrf = csrfToken();
    if (csrf) {
      headers.set("x-topomare-csrf", csrf);
    }
  }
  return fetch(`/platform-api${path}`, { ...init, headers, credentials: "same-origin" });
}

function loginUrl(): string {
  const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return `/platform-api/v1/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
}

// Same contract as the Hub and the other Topomare apps (Platform
// packages/web-ui/src/browser-auth.ts): without a Rockdev session, go straight
// to the Topomare sign-in. Keycloak answers at once when the Topomare session
// is already authenticated, so no "Sign in" click is needed. One attempt per
// tab every two minutes; a repeat 401 inside that window means the sign-in did
// not stick (cookies blocked), and the screen is shown instead of looping.
const autoSignInKey = "topomare-auto-login";
const autoSignInWindowMs = 120_000;

function resetSignInAttempt(): void {
  try { window.sessionStorage.removeItem(autoSignInKey); } catch { /* Storage can be disabled. */ }
}

function autoSignIn(): boolean {
  try {
    const previous = Number(window.sessionStorage.getItem(autoSignInKey));
    if (previous && Date.now() - previous < autoSignInWindowMs) return false;
    window.sessionStorage.setItem(autoSignInKey, String(Date.now()));
  } catch {
    return false;
  }
  window.location.replace(loginUrl());
  return true;
}

export function AuthGate({
  children,
  offlineFallback,
  anonymousExtra,
  labels,
}: {
  children: (session: BrowserSession) => ReactNode;
  offlineFallback?: ReactNode;
  anonymousExtra?: ReactNode;
  labels?: Partial<Record<"checking" | "signInTitle" | "signInDescription" | "signIn" | "sessionError", string>>;
}) {
  const [state, setState] = useState<SessionState>({ kind: "LOADING" });

  const load = useCallback(async () => {
    setState({ kind: "LOADING" });
    try {
      const response = await platformRequest("/v1/auth/session");
      if (response.status === 401) {
        const body = (await response.json().catch(() => ({}))) as { code?: string; error?: string };
        // After an explicit sign-out, stay on the sign-in screen rather than
        // sending the user straight back to the Topomare sign-in.
        const signedOut = body.code === "session_signed_out" || body.error === "session_signed_out";
        if (!signedOut && autoSignIn()) return;
        setState({ kind: "ANONYMOUS" });
        return;
      }
      if (!response.ok) {
        throw new Error(`session request failed (${response.status})`);
      }
      const session = (await response.json()) as BrowserSession;
      resetSignInAttempt();
      setState({ kind: "AUTHENTICATED", session });
    } catch (error) {
      setState({ kind: "ERROR", message: error instanceof Error ? error.message : "Session failed" });
    }
  }, []);

  useEffect(() => void load(), [load]);

  if (state.kind === "LOADING") {
    return <Spin fullscreen tip={labels?.checking ?? "Checking access…"} />;
  }
  if (state.kind === "ANONYMOUS") {
    return (
      <Result
        status="info"
        title={labels?.signInTitle ?? "Sign in to Topomare"}
        subTitle={labels?.signInDescription ?? "Your account determines which applications and records are available."}
        extra={<>
          <Button type="primary" icon={<LogIn size={17} />} href={loginUrl()} onClick={resetSignInAttempt}>
            {labels?.signIn ?? "Sign in"}
          </Button>
          {anonymousExtra ? <div style={{marginTop:12}}>{anonymousExtra}</div> : null}
        </>}
      />
    );
  }
  if (state.kind === "ERROR") {
    return offlineFallback ??
      <Alert type="error" showIcon message={labels?.sessionError ?? "Could not check your session"} description={state.message} />;
  }
  return <>{children(state.session)}</>;
}

export function SignOutButton({label="Sign out"}:{label?:string}) {
  const [busy, setBusy] = useState(false);
  const logout = async () => {
    setBusy(true);
    try {
      const response = await platformRequest("/v1/auth/logout", { method: "POST" });
      if (!response.ok && response.status !== 204) {
        throw new Error(`logout failed (${response.status})`);
      }
      window.location.assign("/");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button icon={<LogOut size={16} />} loading={busy} onClick={() => void logout()}>
      {label}
    </Button>
  );
}
