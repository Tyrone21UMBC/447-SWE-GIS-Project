import { vi } from "vitest";
import { useLocation } from "react-router";
import { API_URL, setSession, type Role } from "../auth.ts";

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Handler = unknown | Response | ((init?: RequestInit) => Response | Promise<Response>);

/**
 * Replaces fetch with a router keyed by "METHOD /path" (the API origin is stripped).
 * A plain object becomes a 200 JSON response. Unknown requests fail the test loudly.
 */
export function stubApi(routes: Record<string, Handler>) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(API_URL, "");
    const key = `${(init?.method ?? "GET").toUpperCase()} ${path}`;
    if (!(key in routes)) throw new Error(`Unhandled request in test: ${key}`);
    const handler = routes[key];
    if (typeof handler === "function") return (handler as (i?: RequestInit) => Response)(init);
    return handler instanceof Response ? handler.clone() : json(handler);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

export const networkDown = () => { throw new TypeError("Failed to fetch"); };

/** The body a request was sent with */
export const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));

export const resetSession = () => setSession(null);
export const loginAs = (role: Role, username = "Tester") => setSession({ token: "tok-123", username, role });

/** Renders where the router currently is, so tests can assert on redirects */
export function Where() {
  const l = useLocation();
  return <div data-testid="where" data-state={JSON.stringify(l.state)}>{l.pathname + l.search}</div>;
}
