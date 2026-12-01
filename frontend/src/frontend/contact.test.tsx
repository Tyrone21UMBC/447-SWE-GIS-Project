import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Contact from "../screens/Contact.tsx";
import { setSession, type Role } from "../auth.ts";

vi.mock("../../src/components/Header.tsx", () => ({ default: () => null }));

const renderContact = () => render(<MemoryRouter><Contact /></MemoryRouter>);
const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });   // only the clock; leave timers alone
  vi.setSystemTime(new Date(iso));
};

beforeEach(() => setSession(null));
afterEach(() => vi.useRealTimers());

describe("Open now / Closed now (campus time, Mon-Fri 8:30 am - 4:30 pm)", () => {
  // Winter is EST (UTC-5), summer EDT (UTC-4). 2026-12-02 is a Wednesday.
  it.each([
    ["Wednesday 10:00 am", "2026-12-02T15:00:00Z", "Open now"],
    ["Wednesday 8:29 am, a minute before opening", "2026-12-02T13:29:00Z", "Closed now"],
    ["Wednesday 8:30 am, opening time", "2026-12-02T13:30:00Z", "Open now"],
    ["Wednesday 4:29 pm", "2026-12-02T21:29:00Z", "Open now"],
    ["Wednesday 4:30 pm, closing time", "2026-12-02T21:30:00Z", "Closed now"],
    ["Saturday noon", "2026-12-05T17:00:00Z", "Closed now"],
    ["Sunday noon", "2026-12-06T17:00:00Z", "Closed now"],
    ["a summer Wednesday 10:00 am (daylight time)", "2026-07-01T14:00:00Z", "Open now"],
    ["a summer Wednesday 8:00 am (daylight time)", "2026-07-01T12:00:00Z", "Closed now"],
  ])("%s -> %s", (_label, iso, badge) => {
    at(iso);
    renderContact();
    expect(screen.getByText(badge)).toBeInTheDocument();
    expect(screen.queryByText(badge === "Open now" ? "Closed now" : "Open now")).not.toBeInTheDocument();
  });

  it("highlights today's row only", () => {
    at("2026-12-02T15:00:00Z");
    renderContact();
    expect(screen.getByText("Wednesday").closest("tr")).toHaveStyle({ fontWeight: "700" });
    expect(screen.getByText("Thursday").closest("tr")).not.toHaveStyle({ fontWeight: "700" });
  });

  it("lists weekday hours and marks the weekend closed", () => {
    renderContact();
    expect(screen.getAllByText("8:30 am – 4:30 pm")).toHaveLength(5);
    expect(screen.getByText("Saturday").closest("tr")).toHaveTextContent("Closed");
    expect(screen.getByText("Sunday").closest("tr")).toHaveTextContent("Closed");
  });
});

describe("contact details", () => {
  it("has a tap-to-call link and a directions link", () => {
    renderContact();
    expect(screen.getByRole("link", { name: "410-455-3219" })).toHaveAttribute("href", "tel:+14104553219");
    const directions = screen.getByRole("link", { name: "Get directions" });
    expect(directions.getAttribute("href")).toContain("google.com/maps");
    expect(directions).toHaveAttribute("target", "_blank");
  });
});

describe("reporting instructions by role", () => {
  it("logged out: tells them to log in with a Staff account", () => {
    renderContact();
    expect(screen.getByText(/Log in with a Staff account/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
  });

  it("visitor: says reports need a Staff account", () => {
    setSession({ token: "t", username: "v", role: "visitor" });
    renderContact();
    expect(screen.getByText(/Reports need a Staff account; ask an admin/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the map" })).toHaveAttribute("href", "/");
  });

  it.each(["staff", "admin"] as Role[])("%s: gets the plain instructions", role => {
    setSession({ token: "t", username: "u", role });
    renderContact();
    expect(screen.queryByText(/Staff account/)).not.toBeInTheDocument();
    expect(screen.getByText(/the BMP on the map, click it/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the map" })).toHaveAttribute("href", "/");
  });
});
