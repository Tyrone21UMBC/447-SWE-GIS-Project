import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, type InitialEntry } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Login from "../screens/Login.tsx";
import { apiFetch, getSession, setSession } from "../auth.ts";

vi.mock("../components/Header.tsx", () => ({ default: () => null }));
// Real session store, fake network
vi.mock("../auth.ts", async importOriginal => ({
  ...(await importOriginal<typeof import("../auth.ts")>()),
  apiFetch: vi.fn(),
}));

const mockApi = vi.mocked(apiFetch);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function renderLogin(entry: InitialEntry = "/login") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/" element={<p>MAP PAGE</p>} />
        <Route path="/admin" element={<p>ADMIN PAGE</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

// The labels in Login.tsx have htmlFor but the inputs have no id, so find the inputs by type.
// (Adding id="Email" / id="Password" to the inputs fixes that for screen readers too.)
async function submit(email: string | null = "a@umbc.edu", password: string | null = "secret-password") {
  const form = screen.getByRole("button", { name: "Submit" }).closest("form")!;
  if (email) fireEvent.change(form.querySelector('input[type="email"]')!, { target: { value: email } });
  if (password) fireEvent.change(form.querySelector('input[type="password"]')!, { target: { value: password } });
  await userEvent.click(screen.getByRole("button", { name: "Submit" }));
}

beforeEach(() => {
  mockApi.mockReset();
  setSession(null);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("Login", () => {
  it("asks for both fields before calling the server", async () => {
    renderLogin();
    await submit("a@umbc.edu", null);
    expect(screen.getByText("Please fill out all fields.")).toBeInTheDocument();
    expect(mockApi).not.toHaveBeenCalled();
  });

  it("shows the server's message on a 401", async () => {
    mockApi.mockResolvedValue(json({ detail: "Invalid email or password" }, 401));
    renderLogin();
    await submit();
    expect(await screen.findByText("Invalid email or password")).toBeInTheDocument();
    expect(getSession()).toBeNull();
  });

  it("shows the lockout message on a 429", async () => {
    mockApi.mockResolvedValue(json({ detail: "Too many attempts. Try again in 15 minute(s)." }, 429));
    renderLogin();
    await submit();
    expect(await screen.findByText(/Too many attempts/)).toBeInTheDocument();
  });

  it("falls back to a generic message for 422 validation lists", async () => {
    mockApi.mockResolvedValue(json({ detail: [{ loc: ["body", "email"], msg: "too long" }] }, 422));
    renderLogin();
    await submit();
    expect(await screen.findByText("Invalid email or password")).toBeInTheDocument();
  });

  it("says so when the server can't be reached", async () => {
    mockApi.mockRejectedValue(new TypeError("Failed to fetch"));
    renderLogin();
    await submit();
    expect(await screen.findByText("Could not reach the server")).toBeInTheDocument();
  });

  it("logs in: posts the credentials, stores the session (role lowercased), opens the map", async () => {
    mockApi.mockResolvedValue(json({ access_token: "abc", token_type: "bearer", username: "sam", role: "STAFF" }));
    renderLogin();
    await submit();

    expect(await screen.findByText("MAP PAGE")).toBeInTheDocument();
    expect(mockApi).toHaveBeenCalledWith("/login", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ email: "a@umbc.edu", password: "secret-password" }),
    }));
    expect(getSession()).toEqual({ token: "abc", username: "sam", role: "staff" });
  });

  it("returns to the page that needed the login", async () => {
    mockApi.mockResolvedValue(json({ access_token: "abc", token_type: "bearer", username: "dana", role: "admin" }));
    renderLogin({ pathname: "/login", state: { from: { pathname: "/admin", search: "?tab=orders" } } });
    await submit();
    expect(await screen.findByText("ADMIN PAGE")).toBeInTheDocument();
  });

  it("links to registration", () => {
    renderLogin();
    expect(screen.getByRole("link", { name: "Register here" })).toHaveAttribute("href", "/register");
  });
});
