import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Register from "../screens/Register.tsx";
import { apiFetch } from "../auth.ts";

vi.mock("../components/Header.tsx", () => ({ default: () => null }));
vi.mock("../auth.ts", async importOriginal => ({
  ...(await importOriginal<typeof import("../auth.ts")>()),
  apiFetch: vi.fn(),
}));

const mockApi = vi.mocked(apiFetch);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const VALID = {
  Username: "sam", Email: "sam@umbc.edu",
  Password: "correct-horse-battery", "Confirm Password": "correct-horse-battery",
};

function renderRegister() {
  return render(
    <MemoryRouter initialEntries={["/register"]}>
      <Routes>
        <Route path="/register" element={<Register />} />
        <Route path="/login" element={<p>LOGIN PAGE</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

// Exact-string labels, so "Password" doesn't also match "Confirm Password"
async function submit(overrides: Partial<typeof VALID> = {}) {
  const values = { ...VALID, ...overrides };
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  await userEvent.click(screen.getByRole("button", { name: "Submit" }));
}

beforeEach(() => mockApi.mockReset());

describe("client-side checks (no request is sent)", () => {
  it.each(["Username", "Email", "Password", "Confirm Password"] as const)("requires %s", async field => {
    renderRegister();
    await submit({ [field]: "" });
    expect(screen.getByText("Please fill out all fields.")).toBeInTheDocument();
    expect(mockApi).not.toHaveBeenCalled();
  });

  it.each([11, 129])("rejects a %i-character password", async length => {
    renderRegister();
    const password = "x".repeat(length);
    await submit({ Password: password, "Confirm Password": password });
    expect(screen.getByText("Password must be 12 to 128 characters.")).toBeInTheDocument();
    expect(mockApi).not.toHaveBeenCalled();
  });

  it("rejects mismatched passwords", async () => {
    renderRegister();
    await submit({ "Confirm Password": "something-else-entirely" });
    expect(screen.getByText("Passwords do not match.")).toBeInTheDocument();
    expect(mockApi).not.toHaveBeenCalled();
  });
});

describe("server responses", () => {
  it("creates the account and moves to the login page", async () => {
    mockApi.mockResolvedValue(json({ message: "User created successfully!", user_id: 1, username: "sam" }));
    renderRegister();
    await submit();
    expect(await screen.findByText("LOGIN PAGE")).toBeInTheDocument();
    // confirmPassword stays in the browser
    expect(mockApi).toHaveBeenCalledWith("/users", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ username: "sam", email: "sam@umbc.edu", password: "correct-horse-battery" }),
    }));
  });

  it.each([
    ["email", "Please use your @umbc.edu email address."],
    ["password", "Password must be 12 to 128 characters."],
    ["username", "Username must be 1 to 50 characters."],
    ["something_new", "Please check the form and try again."],
  ])("maps a 422 on %s to a friendly message", async (field, message) => {
    mockApi.mockResolvedValue(json({ detail: [{ loc: ["body", field], msg: "bad", type: "value_error" }] }, 422));
    renderRegister();
    await submit({ Email: "sam@gmail.com" });
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it("shows the server's message for a duplicate email", async () => {
    mockApi.mockResolvedValue(json({ detail: "An account with this email already exists" }, 409));
    renderRegister();
    await submit();
    expect(await screen.findByText("An account with this email already exists")).toBeInTheDocument();
  });

  it("falls back to a generic message when there is no readable detail", async () => {
    mockApi.mockResolvedValue(json({ oops: true }, 500));
    renderRegister();
    await submit();
    expect(await screen.findByText("Registration failed")).toBeInTheDocument();
  });

  it("says so when the server can't be reached", async () => {
    mockApi.mockRejectedValue(new TypeError("Failed to fetch"));
    renderRegister();
    await submit();
    expect(await screen.findByText("Could not reach the server")).toBeInTheDocument();
  });
});
