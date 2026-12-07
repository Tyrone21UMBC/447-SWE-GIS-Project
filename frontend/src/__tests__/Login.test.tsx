// FUNCTION: logging in (src/screens/Login.tsx), using the real auth.ts and a stubbed network
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Login from "../screens/Login.tsx";
import { getSession } from "../auth.ts";
import { Where, bodyOf, json, networkDown, resetSession, stubApi } from "./helpers.tsx";

vi.mock("../screens/AuthLayout.tsx", () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

function renderLogin(state?: object) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: "/login", state }]}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function submit(email = "jane@umbc.edu", password = "password123") {
  const user = userEvent.setup();
  if (email) await user.type(screen.getByLabelText("UMBC email"), email);
  if (password) await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Log in" }));
}

beforeEach(resetSession);

describe("rendering", () => {
  it("shows the form", () => {
    renderLogin();
    expect(screen.getByRole("heading", { name: "Welcome back" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/register");
  });

  it("shows the 'account is ready' banner and prefills the email after registering", () => {
    renderLogin({ registered: true, email: "new@umbc.edu" });
    expect(screen.getByRole("status")).toHaveTextContent("Your account is ready");
    expect(screen.getByLabelText("UMBC email")).toHaveValue("new@umbc.edu");
  });

  it.each([
    ["/reports/12-AB-0001-1", "Log in to open the inspection checklist."],
    ["/reports", "Log in to open the inspection checklist."],
    ["/admin", "Log in to open the Admin dashboard."],
  ])("explains why a login is needed when sent here from %s", (pathname, text) => {
    renderLogin({ from: { pathname, search: "" } });
    expect(screen.getByRole("status")).toHaveTextContent(text);
  });

  it("shows no banner for a page it has no name for", () => {
    renderLogin({ from: { pathname: "/somewhere", search: "" } });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("toggles password visibility", async () => {
    renderLogin();
    const user = userEvent.setup();
    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(password).toHaveAttribute("type", "password");
  });
});

describe("validation", () => {
  it.each([["", ""], ["jane@umbc.edu", ""], ["", "password123"]])("blocks an empty field (%j, %j)", async (email, password) => {
    const fetchMock = stubApi({});
    renderLogin();
    await submit(email, password);
    expect(screen.getByRole("alert")).toHaveTextContent("Enter your email and password.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("successful login", () => {
  const reply = { access_token: "abc", token_type: "bearer", username: "Jane", role: "STAFF" };

  it("posts the trimmed email and password", async () => {
    const fetchMock = stubApi({ "POST /login": reply });
    renderLogin();
    await submit("  jane@umbc.edu ", "password123");
    await screen.findByTestId("where");
    expect(bodyOf(fetchMock.mock.calls[0])).toEqual({ email: "jane@umbc.edu", password: "password123" });
  });

  it("stores the session with a lower-cased role and goes to the map", async () => {
    stubApi({ "POST /login": reply });
    renderLogin();
    await submit();
    expect(await screen.findByTestId("where")).toHaveTextContent(/^\/$/);
    expect(getSession()).toEqual({ token: "abc", username: "Jane", role: "staff" });
  });

  it("returns to the page that required the login, keeping its query string", async () => {
    stubApi({ "POST /login": reply });
    renderLogin({ from: { pathname: "/reports/12-AB-0001-1", search: "?x=1" } });
    await submit();
    expect(await screen.findByTestId("where")).toHaveTextContent("/reports/12-AB-0001-1?x=1");
  });

  it("disables the button while the request is running", async () => {
    let release!: () => void;
    stubApi({ "POST /login": () => new Promise<Response>(r => { release = () => r(json(reply)); }) });
    renderLogin();
    await submit();
    const button = screen.getByRole("button", { name: /Logging in/ });
    expect(button).toBeDisabled();
    release();
    await screen.findByTestId("where");
  });
});

describe("failed login", () => {
  it("shows the server's message for a wrong password", async () => {
    stubApi({ "POST /login": json({ detail: "Invalid email or password" }, 401) });
    renderLogin();
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid email or password");
    expect(getSession()).toBeNull();
  });

  it("shows the lock-out message from a 429", async () => {
    stubApi({ "POST /login": json({ detail: "Too many attempts. Try again in 15 minute(s)." }, 429) });
    renderLogin();
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many attempts. Try again in 15 minute(s).");
  });

  it("falls back to a generic message for 422 validation errors (detail is a list)", async () => {
    stubApi({ "POST /login": json({ detail: [{ loc: ["body", "email"], msg: "too long" }] }, 422) });
    renderLogin();
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid email or password");
  });

  it("falls back to a generic message when the error body is not JSON", async () => {
    stubApi({ "POST /login": new Response("Bad gateway", { status: 502 }) });
    renderLogin();
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid email or password");
  });

  it("says so when the server cannot be reached, and re-enables the button", async () => {
    stubApi({ "POST /login": networkDown });
    renderLogin();
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server");
    await waitFor(() => expect(screen.getByRole("button", { name: "Log in" })).toBeEnabled());
  });

  it("replaces the 'account is ready' banner with the error", async () => {
    stubApi({ "POST /login": json({ detail: "Invalid email or password" }, 401) });
    renderLogin({ registered: true, email: "new@umbc.edu" });
    await submit("", "wrong-password");
    await screen.findByRole("alert");
    expect(screen.queryByText(/Your account is ready/)).not.toBeInTheDocument();
  });
});
