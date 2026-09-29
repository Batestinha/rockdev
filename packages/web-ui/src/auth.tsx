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
        setState({ kind: "ANONYMOUS" });
        return;
      }
      if (!response.ok) {
        throw new Error(`session request failed (${response.status})`);
      }
      setState({ kind: "AUTHENTICATED", session: (await response.json()) as BrowserSession });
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
          <Button type="primary" icon={<LogIn size={17} />} href={loginUrl()}>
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
