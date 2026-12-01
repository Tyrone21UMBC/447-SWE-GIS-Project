import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  API_URL, apiFetch, getSession, hasRole, logout, refreshSession, setSession, toRole, useSession,
  type Session,
} from "../auth.ts";

const staff: Session = { token: "tok-1", username: "sam", role: "staff" };
const reply = (body: unknown = {}, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setSession(null);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("roles", () => {
  it("toRole lowercases the backend's inconsistently cased values", () => {
    expect(toRole("STAFF")).toBe("staff");
    expect(toRole("admin")).toBe("admin");
    expect(toRole("VISITOR")).toBe("visitor");
  });

  it("hasRole needs a session and, if given, a matching role", () => {
    expect(hasRole(null)).toBe(false);
    expect(hasRole(null, ["staff"])).toBe(false);
    expect(hasRole(staff)).toBe(true);
    expect(hasRole(staff, ["staff", "admin"])).toBe(true);
    expect(hasRole(staff, ["admin"])).toBe(false);
    expect(hasRole({ ...staff, role: "visitor" }, ["staff", "admin"])).toBe(false);
  });
});

describe("session store", () => {
  it("setSession persists, notifies subscribers, and clears", () => {
    const { result } = renderHook(() => useSession());
    expect(result.current).toBeNull();

    act(() => setSession(staff));
    expect(result.current).toEqual(staff);
    expect(JSON.parse(localStorage.getItem("session")!)).toEqual(staff);

    act(() => setSession(null));
    expect(result.current).toBeNull();
    expect(localStorage.getItem("session")).toBeNull();
  });

  it("follows a login or logout in another tab", () => {
    const { result } = renderHook(() => useSession());
    act(() => {
      localStorage.setItem("session", JSON.stringify(staff));
      window.dispatchEvent(new StorageEvent("storage", { key: "session" }));
    });
    expect(result.current).toEqual(staff);

    act(() => {
      localStorage.removeItem("session");
      window.dispatchEvent(new StorageEvent("storage", { key: "session" }));
    });
    expect(result.current).toBeNull();
  });

  it("ignores storage events for other keys", () => {
    const { result } = renderHook(() => useSession());
    act(() => {
      localStorage.setItem("session", JSON.stringify(staff));
      window.dispatchEvent(new StorageEvent("storage", { key: "something-else" }));
    });
    expect(result.current).toBeNull();
  });

  it("logs out when another tab clears all storage", () => {
    setSession(staff);
    const { result } = renderHook(() => useSession());
    act(() => {
      localStorage.clear();
      window.dispatchEvent(new StorageEvent("storage", { key: null }));
    });
    expect(result.current).toBeNull();
  });
});

describe("on startup", () => {
  const fresh = async () => {
    vi.resetModules();
    return import("../auth.ts");
  };

  it("restores a stored session", async () => {
    localStorage.setItem("session", JSON.stringify(staff));
    expect((await fresh()).getSession()).toEqual(staff);
  });

  it("ignores corrupt or tokenless data", async () => {
    localStorage.setItem("session", "{not json");
    expect((await fresh()).getSession()).toBeNull();
    localStorage.setItem("session", JSON.stringify({ username: "sam", role: "staff" }));
    expect((await fresh()).getSession()).toBeNull();
  });

  it("removes the legacy 'user' key", async () => {
    localStorage.setItem("user", "old");
    await fresh();
    expect(localStorage.getItem("user")).toBeNull();
  });
});

describe("apiFetch", () => {
  it("calls the backend with the bearer token and keeps the caller's headers", async () => {
    setSession(staff);
    fetchMock.mockImplementation(async () => reply());
    await apiFetch("/bmps", { headers: { "X-Test": "1" } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${API_URL}/bmps`);
    expect((init.headers as Headers).get("Authorization")).toBe("Bearer tok-1");
    expect((init.headers as Headers).get("X-Test")).toBe("1");
  });

  it("sends no Authorization header when logged out", async () => {
    fetchMock.mockImplementation(async () => reply());
    await apiFetch("/bmps");
    expect((fetchMock.mock.calls[0][1].headers as Headers).has("Authorization")).toBe(false);
  });

  it("a 401 logs the user out", async () => {
    setSession(staff);
    fetchMock.mockImplementation(async () => reply({}, 401));
    await apiFetch("/users/me");
    expect(getSession()).toBeNull();
  });

  it("a 403 does not", async () => {
    setSession(staff);
    fetchMock.mockImplementation(async () => reply({}, 403));
    await apiFetch("/users");
    expect(getSession()).toEqual(staff);
  });

  it("a 401 for an old token doesn't undo a newer login", async () => {
    setSession(staff);
    fetchMock.mockImplementation(async () => {
      setSession({ ...staff, token: "tok-2" });   // logged in again while the request was out
      return reply({}, 401);
    });
    await apiFetch("/users/me");
    expect(getSession()?.token).toBe("tok-2");
  });
});

describe("logout", () => {
  it("revokes the token on the server and clears the session", async () => {
    setSession(staff);
    fetchMock.mockImplementation(async () => reply(null, 204));
    await logout();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${API_URL}/logout`);
    expect(init.method).toBe("POST");
    expect((init.headers as Headers).get("Authorization")).toBe("Bearer tok-1");
    expect(getSession()).toBeNull();
  });

  it("still logs out locally when the server is unreachable", async () => {
    setSession(staff);
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await logout();
    expect(getSession()).toBeNull();
  });
});

describe("refreshSession", () => {
  it("does nothing without a session", async () => {
    await refreshSession();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("takes the current role from the server", async () => {
    setSession({ ...staff, role: "visitor" });
    fetchMock.mockImplementation(async () => reply({ id: 1, email: "a@umbc.edu", role: "STAFF" }));
    await refreshSession();
    expect(fetchMock.mock.calls[0][0]).toBe(`${API_URL}/users/me`);
    expect(getSession()).toEqual(staff);
  });

  it("applies a demotion", async () => {
    setSession({ ...staff, role: "admin" });
    fetchMock.mockImplementation(async () => reply({ role: "VISITOR" }));
    await refreshSession();
    expect(getSession()?.role).toBe("visitor");
  });

  it("logs out when the stored token has expired", async () => {
    setSession(staff);
    fetchMock.mockImplementation(async () => reply({ detail: "Could not validate credentials" }, 401));
    await refreshSession();
    expect(getSession()).toBeNull();
  });

  it("keeps the session when the server is unreachable", async () => {
    setSession(staff);
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await refreshSession();
    expect(getSession()).toEqual(staff);
  });

  it("doesn't overwrite a login that happened meanwhile", async () => {
    setSession(staff);
    fetchMock.mockImplementation(async () => {
      setSession({ ...staff, token: "tok-2" });
      return reply({ role: "ADMIN" });
    });
    await refreshSession();
    expect(getSession()).toEqual({ ...staff, token: "tok-2" });
  });
});
