type ConsoleKind = "participant" | "deployment";

// Each app initializes its own browser session before rendering Foundation.
let headers: Record<string, string> | undefined;
export function configureFoundationUI(kind: ConsoleKind) {
  const participant = kind === "participant";
  const key = participant ? "participant-session" : "graphene-session";
  const fragment = window.location.hash.slice(1);
  const token =
    new URLSearchParams(fragment).get("session") ||
    (participant ? fragment : "");
  if (/^[a-f0-9]{64}$/.test(token)) {
    sessionStorage.setItem(key, token);
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + window.location.search,
    );
  }
  const session = sessionStorage.getItem(key);
  headers = participant
    ? { Authorization: "Bearer " + (session ?? "") }
    : { "X-Local-Session": session ?? "" };
  return session;
}

export async function request<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  if (!headers) throw Error("Foundation session has not been configured");
  const response = await fetch("/api" + path, {
    ...init,
    headers: {
      ...headers,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  if (!response.ok) {
    const value = await response
      .json()
      .catch(() => ({ error: "Local dashboard unavailable" }));
    throw Error(value.error || "Request failed");
  }
  return response.json();
}
