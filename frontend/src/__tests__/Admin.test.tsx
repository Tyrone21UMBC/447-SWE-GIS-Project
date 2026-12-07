// FUNCTION: the Admin dashboard (src/screens/Admin.tsx): user list, role changes, work-order tiles
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Admin from "../screens/Admin.tsx";
import { bodyOf, json, loginAs, networkDown, resetSession, stubApi } from "./helpers.tsx";

vi.mock("../components/Header.tsx", () => ({ default: () => null }));
vi.mock("../components/BmpInventory.tsx", () => ({ default: () => <div data-testid="inventory" /> }));
// A tiny stand-in for the modal: shows which tab opened and lets a test trigger a status change.
vi.mock("../components/WorkOrdersModal.tsx", async () => {
  const { useState } = await import("react");
  return {
    default: ({ orders, initialTab, onClose, onStatusChange }: any) => {
      const [error, setError] = useState("");
      return (
        <div role="dialog" data-tab={initialTab} data-count={orders.length}>
          <button onClick={onClose}>close modal</button>
          <button onClick={() => onStatusChange(orders[0], "completed").catch((e: Error) => setError(e.message))}>
            complete first
          </button>
          {error && <p data-testid="modal-error">{error}</p>}
        </div>
      );
    },
    StatusPill: ({ status }: any) => <span data-testid="pill">{status}</span>,
    formatDate: (d: string) => `on ${d}`,
  };
});

const USERS = [
  { id: 1, username: "Zed Zimmer", email: "zed@umbc.edu", role: "VISITOR" },
  { id: 2, username: "Amy Admin", email: "amy@umbc.edu", role: "admin" },
  { id: 3, username: "Bob Builder", email: "bob@umbc.edu", role: "STAFF" },
];
const order = (id: number, status: string, extra = {}) => ({
  id, bmp_id: "12-AB-0001-1", bmp_name: "North Pond", filename: "x.pdf", drive_url: "https://d/x",
  status, submitted_by: "Bob Builder", created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", ...extra,
});
const ORDERS = [order(10, "pending"), order(11, "in_progress"), order(12, "completed"), order(13, "pending")];

function setup(overrides: Record<string, unknown> = {}) {
  return stubApi({
    "GET /users": USERS,
    "GET /users/me": { id: 2, email: "amy@umbc.edu", role: "admin" },
    "GET /work-orders": ORDERS,
    ...overrides,
  });
}

const rowFor = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;
const roleSelect = (name: string) => screen.getByLabelText(`Role for ${name}`) as HTMLSelectElement;
const tile = (label: string) => screen.getByText(label, { selector: "span" }).closest("button") as HTMLElement;

beforeEach(() => {
  resetSession();
  loginAs("admin");
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("loading the dashboard", () => {
  it("lists users alphabetically with their roles", async () => {
    setup();
    render(<Admin />);
    await screen.findByText("Amy Admin");
    const names = screen.getAllByRole("row").slice(1).map(r => r.querySelector("td")!.textContent);
    expect(names.map(n => n!.slice(0, 3))).toEqual(["Amy", "Bob", "Zed"]);
    expect(roleSelect("Amy Admin").value).toBe("admin");
    expect(roleSelect("Bob Builder").value).toBe("staff");      // "STAFF" from the API is normalised
    expect(roleSelect("Zed Zimmer").value).toBe("visitor");
  });

  it("marks the signed-in admin 'you' and locks their own role", async () => {
    setup();
    render(<Admin />);
    await screen.findByText("Amy Admin");
    expect(within(rowFor("Amy Admin")).getByText("you")).toBeInTheDocument();
    expect(roleSelect("Amy Admin")).toBeDisabled();
    expect(roleSelect("Bob Builder")).toBeEnabled();
  });

  it("shows role counts", async () => {
    setup();
    render(<Admin />);
    await screen.findByText("Amy Admin");
    expect(screen.getByRole("button", { name: /^All\s*3$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Admins\s*1$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Staff\s*1$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Visitors\s*1$/ })).toBeInTheDocument();
  });

  it("shows loading text first", () => {
    stubApi({
      "GET /users": () => new Promise<Response>(() => {}),
      "GET /users/me": () => new Promise<Response>(() => {}),
      "GET /work-orders": () => new Promise<Response>(() => {}),
    });
    render(<Admin />);
    expect(screen.getByText("Loading users…")).toBeInTheDocument();
    expect(screen.getByText("Loading work orders…")).toBeInTheDocument();
    expect(tile("Pending")).toBeDisabled();
  });

  it.each([
    [403, "Only admins can see the user list."],
    [500, "Could not load users."],
  ])("user list failing with %i", async (status, message) => {
    setup({ "GET /users": json({ detail: "x" }, status) });
    render(<Admin />);
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it("user list: server unreachable", async () => {
    setup({ "GET /users": networkDown });
    render(<Admin />);
    expect(await screen.findByText("Could not reach the server")).toBeInTheDocument();
  });

  it("work orders failing do not break the user list", async () => {
    setup({ "GET /work-orders": json({}, 500) });
    render(<Admin />);
    expect(await screen.findByText("Could not load work orders.")).toBeInTheDocument();
    expect(await screen.findByText("Amy Admin")).toBeInTheDocument();
  });
});

describe("filtering users", () => {
  it("by name or email, case-insensitively", async () => {
    setup();
    render(<Admin />);
    await screen.findByText("Amy Admin");
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText("Search name or email"), "  BOB@");
    expect(screen.getByText("Bob Builder")).toBeInTheDocument();
    expect(screen.queryByText("Amy Admin")).not.toBeInTheDocument();
  });

  it("shows 'No users match.' when nothing fits", async () => {
    setup();
    render(<Admin />);
    await screen.findByText("Amy Admin");
    await userEvent.setup().type(screen.getByPlaceholderText("Search name or email"), "nobody");
    expect(screen.getByText("No users match.")).toBeInTheDocument();
  });

  it("by role chip, and back to All", async () => {
    setup();
    render(<Admin />);
    await screen.findByText("Amy Admin");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Visitors/ }));
    expect(screen.getByText("Zed Zimmer")).toBeInTheDocument();
    expect(screen.queryByText("Bob Builder")).not.toBeInTheDocument();
    expect(screen.getByText("Visitors only")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Visitors/ })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: /^All/ }));
    expect(screen.getByText("Bob Builder")).toBeInTheDocument();
  });
});

describe("changing a role", () => {
  it("asks for confirmation, sends the new role, updates the row and confirms", async () => {
    const fetchMock = setup({ "PATCH /users/1/role": { id: 1, username: "Zed Zimmer", email: "zed@umbc.edu", role: "STAFF" } });
    render(<Admin />);
    await screen.findByText("Zed Zimmer");
    await userEvent.setup().selectOptions(roleSelect("Zed Zimmer"), "staff");
    expect(window.confirm).toHaveBeenCalledWith("Change Zed Zimmer from Visitor to Staff?");
    expect(await screen.findByRole("status")).toHaveTextContent("Zed Zimmer is now Staff.");
    expect(roleSelect("Zed Zimmer").value).toBe("staff");
    const call = fetchMock.mock.calls.find(c => String(c[0]).endsWith("/users/1/role"))!;
    expect(call[1].method).toBe("PATCH");
    expect(bodyOf(call)).toEqual({ role: "staff" });
    expect(new Headers(call[1].headers).get("Authorization")).toBe("Bearer tok-123");
  });

  it("does nothing when the admin cancels the confirmation", async () => {
    vi.mocked(window.confirm).mockReturnValue(false);
    const fetchMock = setup();
    render(<Admin />);
    await screen.findByText("Zed Zimmer");
    await userEvent.setup().selectOptions(roleSelect("Zed Zimmer"), "staff");
    expect(fetchMock.mock.calls.some(c => String(c[0]).includes("/role"))).toBe(false);
    expect(roleSelect("Zed Zimmer").value).toBe("visitor");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows the server's reason when it refuses, and leaves the row alone", async () => {
    setup({ "PATCH /users/1/role": json({ detail: "User not found" }, 404) });
    render(<Admin />);
    await screen.findByText("Zed Zimmer");
    await userEvent.setup().selectOptions(roleSelect("Zed Zimmer"), "admin");
    expect(await screen.findByRole("status")).toHaveTextContent("User not found");
    expect(roleSelect("Zed Zimmer").value).toBe("visitor");
  });

  it("uses a generic message when the error has no detail", async () => {
    setup({ "PATCH /users/1/role": new Response("boom", { status: 500 }) });
    render(<Admin />);
    await screen.findByText("Zed Zimmer");
    await userEvent.setup().selectOptions(roleSelect("Zed Zimmer"), "admin");
    expect(await screen.findByRole("status")).toHaveTextContent("Could not change the role");
  });

  it("says when the server cannot be reached", async () => {
    setup({ "PATCH /users/1/role": networkDown });
    render(<Admin />);
    await screen.findByText("Zed Zimmer");
    await userEvent.setup().selectOptions(roleSelect("Zed Zimmer"), "admin");
    expect(await screen.findByRole("status")).toHaveTextContent("Could not reach the server");
  });

  it("locks every other dropdown while one change is saving", async () => {
    let release!: () => void;
    setup({ "PATCH /users/1/role": () => new Promise<Response>(r => { release = () => r(json({ role: "STAFF" })); }) });
    render(<Admin />);
    await screen.findByText("Zed Zimmer");
    await userEvent.setup().selectOptions(roleSelect("Zed Zimmer"), "staff");
    expect(roleSelect("Bob Builder")).toBeDisabled();
    release();
    await waitFor(() => expect(roleSelect("Bob Builder")).toBeEnabled());
  });
});

describe("work orders", () => {
  it("counts them on the tiles", async () => {
    setup();
    render(<Admin />);
    await waitFor(() => expect(tile("Total work orders")).toHaveTextContent("4"));
    expect(tile("Pending")).toHaveTextContent("2");
    expect(tile("In progress")).toHaveTextContent("1");
    expect(tile("Completed")).toHaveTextContent("1");
  });

  it("shows an empty-state message", async () => {
    setup({ "GET /work-orders": [] });
    render(<Admin />);
    expect(await screen.findByText(/No work orders yet/)).toBeInTheDocument();
  });

  it("lists only the five most recent, with fallbacks for missing data", async () => {
    const many = [
      order(1, "pending", { bmp_name: null, bmp_id: "ID-ONLY" }),
      order(2, "pending", { bmp_name: null, bmp_id: null }),
      order(3, "pending", { submitted_by: null }),
      order(4, "pending"), order(5, "pending"), order(6, "pending", { bmp_name: "Sixth" }),
    ];
    setup({ "GET /work-orders": many });
    render(<Admin />);
    expect(await screen.findByText("ID-ONLY")).toBeInTheDocument();
    expect(screen.getByText("No BMP selected")).toBeInTheDocument();
    expect(screen.getByText(/by deleted user/)).toBeInTheDocument();
    expect(screen.queryByText("Sixth")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("pill")).toHaveLength(5);
  });

  it.each([["Total work orders", "recent"], ["Pending", "active"], ["In progress", "active"], ["Completed", "completed"]])(
    "the %s tile opens the %s tab", async (label, tab) => {
      setup();
      render(<Admin />);
      await waitFor(() => expect(tile(label)).toBeEnabled());
      await userEvent.setup().click(tile(label));
      expect(screen.getByRole("dialog")).toHaveAttribute("data-tab", tab);
    });

  it("'View all work orders' opens the modal and it can be closed", async () => {
    setup();
    render(<Admin />);
    await screen.findByText("Amy Admin");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "View all work orders" }));
    expect(screen.getByRole("dialog")).toHaveAttribute("data-count", "4");
    await user.click(screen.getByRole("button", { name: "close modal" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("a status change is sent and the tiles update from the server's reply", async () => {
    const fetchMock = setup({ "PATCH /work-orders/10": order(10, "completed") });
    render(<Admin />);
    await waitFor(() => expect(tile("Pending")).toHaveTextContent("2"));
    const user = userEvent.setup();
    await user.click(tile("Total work orders"));
    await user.click(screen.getByRole("button", { name: "complete first" }));
    await waitFor(() => expect(tile("Pending")).toHaveTextContent("1"));
    expect(tile("Completed")).toHaveTextContent("2");
    const call = fetchMock.mock.calls.find(c => String(c[0]).endsWith("/work-orders/10"))!;
    expect(call[1].method).toBe("PATCH");
    expect(bodyOf(call)).toEqual({ status: "completed" });
  });

  it("a refused status change is reported to the modal and the list stays as it was", async () => {
    setup({ "PATCH /work-orders/10": json({ detail: "Work order not found" }, 404) });
    render(<Admin />);
    await waitFor(() => expect(tile("Pending")).toHaveTextContent("2"));
    const user = userEvent.setup();
    await user.click(tile("Total work orders"));
    await user.click(screen.getByRole("button", { name: "complete first" }));
    expect(await screen.findByTestId("modal-error")).toHaveTextContent("Work order not found");
    expect(tile("Pending")).toHaveTextContent("2");
  });
});

it("embeds the BMP inventory", async () => {
  setup();
  render(<Admin />);
  expect(await screen.findByTestId("inventory")).toBeInTheDocument();
});
