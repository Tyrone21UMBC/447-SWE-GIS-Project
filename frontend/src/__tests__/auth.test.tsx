// FUNCTION: client-side session handling (src/auth.ts)
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = { token: "tok-1", username: "Una", role: "staff" as const };
const fetchMock = vi.fn();

// auth.ts reads localStorage and registers listeners when it loads, so every test gets a fresh copy
async function load(prepare?: () => void) {
  vi.resetModules();
  localStorage.clear();
  prepare?.();
  return import("../auth.ts");
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

describe("toRole / hasRole", () => {
  it("lower-cases the backend's inconsistently cased roles", async () => {
    const { toRole } = await load();
    expect(toRole("admin")).toBe("admin");
    expect(toRole("STAFF")).toBe("staff");
    expect(toRole("VISITOR")).toBe("visitor");
  });

  it("checks a session against allowed roles", async () => {
    const { hasRole } = await load();
    expect(hasRole(null, ["admin"])).toBe(false);
    expect(hasRole(null)).toBe(false);
    expect(hasRole(SESSION)).toBe(true);                       // any logged-in user
    expect(hasRole(SESSION, ["staff", "admin"])).toBe(true);
    expect(hasRole(SESSION, ["admin"])).toBe(false);
    expect(hasRole({ ...SESSION, role: "visitor" }, ["staff", "admin"])).toBe(false);
  });
});

describe("session storage", () => {
  it("starts logged out", async () => {
    const { getSession } = await load();
    expect(getSession()).toBeNull();
  });

  it("restores a stored session after a reload", async () => {
    const { getSession } = await load(() => localStorage.setItem("session", JSON.stringify(SESSION)));
    expect(getSession()).toEqual(SESSION);
  });

  it.each([["corrupt JSON", "{not json"], ["no token", JSON.stringify({ username: "x", role: "admin" })], ["null", "null"]])(
    "ignores a stored session with %s", async (_label, raw) => {
      const { getSession } = await load(() => localStorage.setItem("session", raw));
      expect(getSession()).toBeNull();
    });

  it("removes the legacy 'user' key left by the old login", async () => {
    await load(() => localStorage.setItem("user", "old"));
    expect(localStorage.getItem("user")).toBeNull();
  });

  it("setSession persists, notifies and clears", async () => {
    const { setSession, getSession } = await load();
    setSession(SESSION);
    expect(JSON.parse(localStorage.getItem("session")!)).toEqual(SESSION);
    expect(getSession()).toEqual(SESSION);
    setSession(null);
    expect(localStorage.getItem("session")).toBeNull();
    expect(getSession()).toBeNull();
  });

  it("useSession re-renders when the session changes", async () => {
    const { setSession, useSession } = await load();
    const { result } = renderHook(() => useSession());
    expect(result.current).toBeNull();
    act(() => setSession(SESSION));
    expect(result.current).toEqual(SESSION);
    act(() => setSession(null));
    expect(result.current).toBeNull();
  });

  it("follows a login or logout in another tab", async () => {
    const { getSession, useSession } = await load();
    const { result } = renderHook(() => useSession());
    act(() => {
      localStorage.setItem("session", JSON.stringify(SESSION));
      window.dispatchEvent(new StorageEvent("storage", { key: "session" }));
    });
    expect(getSession()).toEqual(SESSION);
    expect(result.current).toEqual(SESSION);
    act(() => {
      localStorage.removeItem("session");
      window.dispatchEvent(new StorageEvent("storage", { key: "session" }));
    });
    expect(result.current).toBeNull();
  });

  it("ignores storage events for unrelated keys", async () => {
    const { setSession, getSession } = await load();
    setSession(SESSION);
    localStorage.removeItem("session");
    window.dispatchEvent(new StorageEvent("storage", { key: "something-else" }));
    expect(getSession()).toEqual(SESSION);
  });
});

describe("apiFetch", () => {
  it("sends the bearer token when logged in", async () => {
    const { apiFetch, setSession, API_URL } = await load();
    setSession(SESSION);
    fetchMock.mockResolvedValue(new Response("{}"));
    await apiFetch("/users/me");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${API_URL}/users/me`);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok-1");
  });

  it("sends no Authorization header when logged out", async () => {
    const { apiFetch } = await load();
    fetchMock.mockResolvedValue(new Response("{}"));
    await apiFetch("/bmps");
    expect(new Headers(fetchMock.mock.calls[0][1].headers).has("Authorization")).toBe(false);
  });

  it("keeps the caller's own headers and options", async () => {
    const { apiFetch, setSession } = await load();
    setSession(SESSION);
    fetchMock.mockResolvedValue(new Response("{}"));
    await apiFetch("/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const init = fetchMock.mock.calls[0][1];
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
  });

  it("drops the session when the server answers 401 (expired or revoked)", async () => {
    const { apiFetch, setSession, getSession } = await load();
    setSession(SESSION);
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
    const res = await apiFetch("/users/me");
    expect(res.status).toBe(401);
    expect(getSession()).toBeNull();
  });

  it("does not log out someone who logged in again while the request was in flight", async () => {
    const { apiFetch, setSession, getSession } = await load();
    setSession(SESSION);
    const newer = { ...SESSION, token: "tok-2" };
    fetchMock.mockImplementation(async () => { setSession(newer); return new Response(null, { status: 401 }); });
    await apiFetch("/users/me");
    expect(getSession()).toEqual(newer);
  });

  it.each([403, 404, 500])("keeps the session on a %i", async status => {
    const { apiFetch, setSession, getSession } = await load();
    setSession(SESSION);
    fetchMock.mockResolvedValue(new Response(null, { status }));
    await apiFetch("/users");
    expect(getSession()).toEqual(SESSION);
  });

  it("does not touch a logged-out state on 401 (e.g. a failed login)", async () => {
    const { apiFetch, getSession } = await load();
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
    await expect(apiFetch("/login")).resolves.toBeTruthy();
    expect(getSession()).toBeNull();
  });
});

describe("logout", () => {
  it("revokes the token on the server and clears the session", async () => {
    const { logout, setSession, getSession } = await load();
    setSession(SESSION);
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await logout();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/logout$/);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok-1");
    expect(getSession()).toBeNull();
  });

  it("logs out locally even when the server is unreachable", async () => {
    const { logout, setSession, getSession } = await load();
    setSession(SESSION);
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await logout();
    expect(getSession()).toBeNull();
  });
});

describe("refreshSession (runs at startup)", () => {
  it("does nothing when logged out", async () => {
    const { refreshSession } = await load();
    await refreshSession();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("picks up a role an admin changed, keeping token and username", async () => {
    const { refreshSession, setSession, getSession } = await load();
    setSession({ ...SESSION, role: "visitor" });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: 1, email: "u@umbc.edu", role: "STAFF" })));
    await refreshSession();
    expect(getSession()).toEqual({ token: "tok-1", username: "Una", role: "staff" });
  });

  it("logs out when the stored token has expired", async () => {
    const { refreshSession, setSession, getSession } = await load();
    setSession(SESSION);
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
    await refreshSession();
    expect(getSession()).toBeNull();
  });

  it("keeps the session when the server is unreachable", async () => {
    const { refreshSession, setSession, getSession } = await load();
    setSession(SESSION);
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await refreshSession();
    expect(getSession()).toEqual(SESSION);
  });

  it("does not overwrite a login that happened while it was waiting", async () => {
    const { refreshSession, setSession, getSession } = await load();
    setSession(SESSION);
    const newer = { token: "tok-2", username: "Other", role: "admin" as const };
    fetchMock.mockImplementation(async () => { setSession(newer); return new Response(JSON.stringify({ role: "VISITOR" })); });
    await refreshSession();
    expect(getSession()).toEqual(newer);
  });
});
