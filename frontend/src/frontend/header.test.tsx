import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Header from "../components/Header.tsx";
import { getSession, setSession, type Role } from "../auth.ts";

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}
const renderAt = (path = "/") =>
  render(<MemoryRouter initialEntries={[path]}><Header /><Where /></MemoryRouter>);

const login = (role: Role, username = "sam.jones") => setSession({ token: "tok", username, role });
const navLinks = () =>
  within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link").map(a => a.textContent?.trim());

beforeEach(() => setSession(null));
afterEach(() => vi.unstubAllGlobals());

describe("nav links by role", () => {
  it("logged out: Map and Contact, plus Log in / Create account", () => {
    renderAt();
    expect(navLinks()).toEqual(["Map", "Contact"]);
    expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
    expect(screen.getByRole("link", { name: "Create account" })).toHaveAttribute("href", "/register");
    expect(screen.queryByRole("button", { name: /sam/ })).not.toBeInTheDocument();
  });

  it.each([
    ["visitor", ["Map", "Contact"]],
    ["staff", ["Map", "Reports", "Contact"]],
    ["admin", ["Map", "Reports", "Admin", "Contact"]],
  ] as [Role, string[]][])("%s sees %j", (role, expected) => {
    login(role);
    renderAt();
    expect(navLinks()).toEqual(expected);
  });
});

describe("account menu", () => {
  it("shows initials, opens with the name and role badge, closes on Escape", async () => {
    login("staff");
    const user = userEvent.setup();
    renderAt();
    expect(screen.getByText("SJ")).toBeInTheDocument();

    const button = screen.getByRole("button", { name: "sam.jones" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(within(screen.getByRole("menu")).getByText("Staff")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("closes when you click elsewhere", async () => {
    login("admin");
    const user = userEvent.setup();
    renderAt();
    await user.click(screen.getByRole("button", { name: "sam.jones" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.click(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("Log out revokes the token, clears the session and goes to the map", async () => {
    login("admin");
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderAt("/admin");

    await user.click(screen.getByRole("button", { name: "sam.jones" }));
    await user.click(screen.getByRole("menuitem", { name: /log out/i }));

    await waitFor(() => expect(getSession()).toBeNull());
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/logout$/);
    expect((fetchMock.mock.calls[0][1]!.headers as Headers).get("Authorization")).toBe("Bearer tok");
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/"));
    expect(screen.getByRole("link", { name: "Log in" })).toBeInTheDocument();
  });
});

describe("phone menu", () => {
  it("opens, lists the same links, and closes after navigating", async () => {
    login("staff");
    const user = userEvent.setup();
    renderAt();
    expect(document.getElementById("mobile-menu")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open menu" }));
    const mobile = document.getElementById("mobile-menu")!;
    expect(screen.getByRole("button", { name: "Close menu" })).toHaveAttribute("aria-expanded", "true");
    expect(within(mobile).getAllByRole("link").map(a => a.textContent?.trim())).toEqual(["Map", "Reports", "Contact"]);

    await user.click(within(mobile).getByRole("link", { name: "Contact" }));
    expect(screen.getByTestId("where").textContent).toBe("/contact");
    expect(document.getElementById("mobile-menu")).toBeNull();
  });
});
