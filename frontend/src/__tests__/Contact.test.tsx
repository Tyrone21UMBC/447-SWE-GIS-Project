// FUNCTION: the Contact page (src/screens/Contact.tsx): office hours in campus time and the report call-to-action
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Contact from "../screens/Contact.tsx";
import { loginAs, resetSession } from "./helpers.tsx";

vi.mock("../components/Header.tsx", () => ({ default: () => null }));

// Time is frozen with an explicit UTC instant. Winter: Eastern = UTC-5. Summer (DST): UTC-4.
function renderAt(utc: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(utc));
  return render(<MemoryRouter><Contact /></MemoryRouter>);
}

beforeEach(resetSession);
afterEach(() => vi.useRealTimers());

describe("open / closed badge", () => {
  it.each([
    ["Mon 10:00 ET (winter)", "2026-12-07T15:00:00Z", "Open now"],
    ["Mon 08:29 ET, one minute before opening", "2026-12-07T13:29:00Z", "Closed now"],
    ["Mon 08:30 ET, opening time", "2026-12-07T13:30:00Z", "Open now"],
    ["Mon 16:29 ET, last open minute", "2026-12-07T21:29:00Z", "Open now"],
    ["Mon 16:30 ET, closing time", "2026-12-07T21:30:00Z", "Closed now"],
    ["Fri 12:00 ET", "2026-12-11T17:00:00Z", "Open now"],
    ["Saturday midday", "2026-12-05T17:00:00Z", "Closed now"],
    ["Sunday midday", "2026-12-06T17:00:00Z", "Closed now"],
    ["Mon 08:30 EDT (summer)", "2026-07-06T12:30:00Z", "Open now"],
    ["Mon 08:29 EDT (summer)", "2026-07-06T12:29:00Z", "Closed now"],
    ["Mon 16:29 EDT (summer)", "2026-07-06T20:29:00Z", "Open now"],
    ["Mon 16:30 EDT (summer)", "2026-07-06T20:30:00Z", "Closed now"],
  ])("%s -> %s", (_label, utc, expected) => {
    renderAt(utc);
    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(expected === "Open now" ? "Closed now" : "Open now")).not.toBeInTheDocument();
  });

  it("uses campus time, not the viewer's (the suite runs in Pacific/Auckland)", () => {
    // 03:00 Tuesday in Auckland is still Monday 09:00 in Baltimore
    renderAt("2026-12-07T14:00:00Z");
    expect(screen.getByText("Open now")).toBeInTheDocument();
    expect(screen.getByText("Monday").closest("tr")).toHaveStyle({ fontWeight: "700" });
  });
});

describe("hours table", () => {
  it("lists all seven days; weekends are closed", () => {
    renderAt("2026-12-07T15:00:00Z");
    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(7);
    expect(within(rows[0]).getByText("Closed")).toBeInTheDocument();       // Sunday
    expect(within(rows[6]).getByText("Closed")).toBeInTheDocument();       // Saturday
    for (const i of [1, 2, 3, 4, 5]) expect(within(rows[i]).getByText("8:30 am – 4:30 pm")).toBeInTheDocument();
  });

  it("highlights only today's row", () => {
    renderAt("2026-12-09T15:00:00Z");   // Wednesday
    const bold = screen.getAllByRole("row").filter(r => (r as HTMLElement).style.fontWeight === "700");
    expect(bold).toHaveLength(1);
    expect(bold[0]).toHaveTextContent("Wednesday");
  });
});

describe("contact details", () => {
  it("has a tappable phone number", () => {
    renderAt("2026-12-07T15:00:00Z");
    expect(screen.getByRole("link", { name: "410-455-3219" })).toHaveAttribute("href", "tel:+14104553219");
  });

  it("shows the address and a directions link that opens in a new tab", () => {
    renderAt("2026-12-07T15:00:00Z");
    expect(screen.getByText("1000 Hilltop Circle")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Get directions" });
    expect(link.getAttribute("href")).toContain("google.com/maps");
    expect(link.getAttribute("href")).toContain(encodeURIComponent("1000 Hilltop Circle"));
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noreferrer"));
  });
});

describe("'Reporting a problem' card depends on who is looking", () => {
  it("logged out: asks for a Staff login and links to /login", () => {
    renderAt("2026-12-07T15:00:00Z");
    expect(screen.getByText(/Log in with a Staff account/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
  });

  it("visitor: says a Staff account is needed, and offers the map", () => {
    loginAs("visitor");
    renderAt("2026-12-07T15:00:00Z");
    expect(screen.getByText(/Work orders need a Staff account; ask an admin/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the map" })).toHaveAttribute("href", "/");
  });

  it.each(["staff", "admin"] as const)("%s: plain instructions, no warnings", role => {
    loginAs(role);
    renderAt("2026-12-07T15:00:00Z");
    expect(screen.queryByText(/Log in with a Staff account/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Work orders need a Staff account/)).not.toBeInTheDocument();
    expect(screen.getByText(/the BMP on the map, click it, and choose/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the map" })).toBeInTheDocument();
  });
});
