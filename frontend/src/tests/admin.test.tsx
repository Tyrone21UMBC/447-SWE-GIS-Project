import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Admin from "../screens/Admin.tsx";
import { apiFetch } from "../auth.ts";

vi.mock("../components/Header.tsx", () => ({ default: () => null }));
vi.mock("../components/BmpInventory.tsx", () => ({ default: () => null }));
// Stand-in for the modal: shows what Admin passes it, and lets a test call its callbacks
vi.mock("../components/WorkOrdersModal.tsx", async () => {
  const { useState } = await import("react");
  return {
    default: ({ orders, initialTab, onClose, onStatusChange }: any) => {
      const [error, setError] = useState("");
      return (
        <div role="dialog">
          <p>tab:{initialTab}</p>
          <p>orders:{orders.length}</p>
          {error && <p>modal error: {error}</p>}
          <button onClick={() => onStatusChange(orders[0], "completed").catch((e: Error) => setError(e.message))}>
            Complete first
          </button>
          <button onClick={onClose}>Close modal</button>
        </div>
      );
    },
    StatusPill: ({ status }: { status: string }) => <span data-testid="pill">{status}</span>,
    formatDate: (iso: string) => `on ${iso.slice(0, 10)}`,
  };
});
vi.mock("../auth.ts", async importOriginal => ({
  ...(await importOriginal<typeof import("../auth.ts")>()),
  apiFetch: vi.fn(),
}));

const mockApi = vi.mocked(apiFetch);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

// Deliberately unsorted, with the backend's inconsistent role casing
const USERS = [
  { id: 3, username: "vic", email: "vic@umbc.edu", role: "VISITOR" },
  { id: 1, username: "dana", email: "dana@umbc.edu", role: "admin" },
  { id: 2, username: "sam", email: "sam@umbc.edu", role: "STAFF" },
];
const order = (id: number, status = "pending", extra: object = {}) => ({
  id, bmp_id: `11-SF-000${id}-1`, bmp_name: `Pond ${id}`, filename: "r.pdf", drive_url: `http://drive.test/${id}`,
  status, submitted_by: "sam", created_at: `2026-11-0${id}T12:00:00Z`, updated_at: `2026-11-0${id}T12:00:00Z`, ...extra,
});
const ORDERS = [order(1, "pending"), order(2, "pending"), order(3, "in_progress"), order(4, "completed")];

type Setup = {
  users?: unknown; usersStatus?: number; usersError?: Error;
  me?: unknown; orders?: unknown; ordersStatus?: number; ordersPending?: boolean;
  patch?: (path: string, init: RequestInit) => Response | Promise<Response>;
};
function serve(o: Setup = {}) {
  mockApi.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === "PATCH") return o.patch ? o.patch(path, init) : json({}, 500);
    if (path === "/users") {
      if (o.usersError) throw o.usersError;
      return json(o.users ?? USERS, o.usersStatus ?? 200);
    }
    if (path === "/users/me") return json(o.me ?? { id: 1 });
    if (path === "/work-orders") {
      if (o.ordersPending) return new Promise<Response>(() => {});
      return json(o.orders ?? ORDERS, o.ordersStatus ?? 200);
    }
    throw new Error(`unexpected request to ${path}`);
  });
}

const select = (name: string) => screen.getByLabelText(`Role for ${name}`) as HTMLSelectElement;
const chip = (label: string, count: number | string) => screen.getByRole("button", { name: new RegExp(`^${label}\\s*${count}$`) });
const tile = (label: string) => screen.getByText(label).closest("button")!;
const loaded = async () => { await screen.findByLabelText("Role for dana"); };

beforeEach(() => {
  mockApi.mockReset();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("work order tiles and recent list", () => {
  it("count orders by status", async () => {
    serve();
    render(<Admin />);
    await waitFor(() => expect(tile("Total work orders")).toBeEnabled());
    expect(tile("Total work orders")).toHaveTextContent(/^4Total work orders$/);
    expect(tile("Pending")).toHaveTextContent(/^2Pending$/);
    expect(tile("In progress")).toHaveTextContent(/^1In progress$/);
    expect(tile("Completed")).toHaveTextContent(/^1Completed$/);
  });

  it("are disabled and show dashes until the orders arrive", () => {
    serve({ ordersPending: true });
    render(<Admin />);
    expect(tile("Pending")).toBeDisabled();
    expect(tile("Pending")).toHaveTextContent(/^–Pending$/);
    expect(screen.getByText(/Loading work orders/)).toBeInTheDocument();
  });

  it("show an error instead of the list when the orders fail to load", async () => {
    serve({ ordersStatus: 500 });
    render(<Admin />);
    expect(await screen.findByText("Could not load work orders.")).toBeInTheDocument();
    expect(tile("Pending")).toBeDisabled();
  });

  it("show the empty message when there are no orders", async () => {
    serve({ orders: [] });
    render(<Admin />);
    expect(await screen.findByText(/No work orders yet/)).toBeInTheDocument();
  });

  it("recent list shows only the five newest, with fallbacks for missing names", async () => {
    serve({ orders: [order(1), order(2, "pending", { bmp_name: null }), order(3, "pending", { bmp_name: null, bmp_id: null, submitted_by: null }),
                     order(4), order(5), order(6)] });
    render(<Admin />);
    await screen.findByText("Pond 1");
    expect(screen.getAllByTestId("pill")).toHaveLength(5);
    expect(screen.queryByText("Pond 5")).toBeInTheDocument();
    expect(screen.queryByText("Pond 6")).not.toBeInTheDocument();
    expect(screen.getByText("11-SF-0002-1")).toBeInTheDocument();            // no name: falls back to the BMP ID
    expect(screen.getByText("No BMP selected")).toBeInTheDocument();         // neither
    expect(screen.getByText(/by deleted user/)).toBeInTheDocument();
    expect(screen.getByText(/on 2026-11-01 by sam/)).toBeInTheDocument();
  });
});

describe("work order modal", () => {
  it.each([
    ["Total work orders", "recent"],
    ["Pending", "active"],
    ["In progress", "active"],
    ["Completed", "completed"],
  ])("the %s tile opens the %s tab", async (label, tab) => {
    serve();
    const user = userEvent.setup();
    render(<Admin />);
    await waitFor(() => expect(tile(label)).toBeEnabled());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(tile(label));
    expect(screen.getByText(`tab:${tab}`)).toBeInTheDocument();
    expect(screen.getByText("orders:4")).toBeInTheDocument();
  });

  it("'View all work orders' opens the recent tab, and the modal can close", async () => {
    serve();
    const user = userEvent.setup();
    render(<Admin />);
    await screen.findByText("Pond 1");
    await user.click(screen.getByRole("button", { name: "View all work orders" }));
    expect(screen.getByText("tab:recent")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close modal" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("a status change is sent to the server and updates the counts", async () => {
    serve({ patch: () => json({ ...ORDERS[0], status: "completed" }) });
    const user = userEvent.setup();
    render(<Admin />);
    await waitFor(() => expect(tile("Pending")).toBeEnabled());
    await user.click(tile("Pending"));
    await user.click(screen.getByRole("button", { name: "Complete first" }));

    await waitFor(() => expect(tile("Completed")).toHaveTextContent(/^2Completed$/));
    expect(tile("Pending")).toHaveTextContent(/^1Pending$/);
    expect(mockApi).toHaveBeenCalledWith("/work-orders/1", expect.objectContaining({
      method: "PATCH", body: JSON.stringify({ status: "completed" }),
    }));
  });

  it("a failed status change is passed back to the modal and changes nothing", async () => {
    serve({ patch: () => json({ detail: "Work order not found" }, 404) });
    const user = userEvent.setup();
    render(<Admin />);
    await waitFor(() => expect(tile("Pending")).toBeEnabled());
    await user.click(tile("Pending"));
    await user.click(screen.getByRole("button", { name: "Complete first" }));

    expect(await screen.findByText("modal error: Work order not found")).toBeInTheDocument();
    expect(tile("Pending")).toHaveTextContent(/^2Pending$/);
  });
});

describe("user list", () => {
  it("is sorted by username with roles normalized, and counted per role", async () => {
    serve();
    render(<Admin />);
    await loaded();
    expect(screen.getAllByLabelText(/^Role for /).map(s => s.getAttribute("aria-label")))
      .toEqual(["Role for dana", "Role for sam", "Role for vic"]);
    expect(select("dana").value).toBe("admin");
    expect(select("sam").value).toBe("staff");
    expect(select("vic").value).toBe("visitor");
    expect(chip("All", 3)).toBeInTheDocument();
    expect(chip("Admins", 1)).toBeInTheDocument();
    expect(chip("Staff", 1)).toBeInTheDocument();
    expect(chip("Visitors", 1)).toBeInTheDocument();
  });

  it("marks you and locks your own role", async () => {
    serve({ me: { id: 1 } });
    render(<Admin />);
    await loaded();
    expect(screen.getByText("you")).toBeInTheDocument();
    await waitFor(() => expect(select("dana")).toBeDisabled());
    expect(select("dana")).toHaveAttribute("title", "You can't change your own role");
    expect(select("sam")).toBeEnabled();
  });

  it("filters by role chip and clears with All", async () => {
    serve();
    const user = userEvent.setup();
    render(<Admin />);
    await loaded();
    await user.click(chip("Staff", 1));
    expect(chip("Staff", 1)).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Staff only")).toBeInTheDocument();
    expect(screen.getAllByLabelText(/^Role for /)).toHaveLength(1);
    expect(select("sam")).toBeInTheDocument();

    await user.click(chip("All", 3));
    expect(screen.queryByText("Staff only")).not.toBeInTheDocument();
    expect(screen.getAllByLabelText(/^Role for /)).toHaveLength(3);
  });

  it("searches by name or email, ignoring case", async () => {
    serve();
    const user = userEvent.setup();
    render(<Admin />);
    await loaded();
    const search = screen.getByPlaceholderText("Search name or email");

    await user.type(search, "SAM");
    expect(screen.getAllByLabelText(/^Role for /).map(s => s.getAttribute("aria-label"))).toEqual(["Role for sam"]);

    await user.clear(search);
    await user.type(search, "vic@");
    expect(screen.getAllByLabelText(/^Role for /).map(s => s.getAttribute("aria-label"))).toEqual(["Role for vic"]);

    await user.clear(search);
    await user.type(search, "zzz");
    expect(screen.getByText("No users match.")).toBeInTheDocument();
  });

  it.each([
    ["a 403", { usersStatus: 403 }, "Only admins can see the user list."],
    ["a server error", { usersStatus: 500 }, "Could not load users."],
    ["a network failure", { usersError: new TypeError("Failed to fetch") }, "Could not reach the server"],
  ] as [string, Setup, string][])("shows a message for %s", async (_label, setup, message) => {
    serve(setup);
    render(<Admin />);
    expect(await screen.findByText(message)).toBeInTheDocument();
  });
});

describe("changing a role", () => {
  it("asks first, then saves, updates the row and counts, and says so", async () => {
    serve({ patch: () => json({ id: 3, username: "vic", email: "vic@umbc.edu", role: "STAFF" }) });
    const user = userEvent.setup();
    render(<Admin />);
    await loaded();
    await user.selectOptions(select("vic"), "staff");

    expect(window.confirm).toHaveBeenCalledWith("Change vic from Visitor to Staff?");
    expect(await screen.findByRole("status")).toHaveTextContent("vic is now Staff.");
    expect(mockApi).toHaveBeenCalledWith("/users/3/role", expect.objectContaining({
      method: "PATCH", body: JSON.stringify({ role: "staff" }),
    }));
    expect(select("vic").value).toBe("staff");
    expect(chip("Staff", 2)).toBeInTheDocument();
    expect(chip("Visitors", 0)).toBeInTheDocument();
  });

  it("does nothing when you cancel the confirmation", async () => {
    vi.mocked(window.confirm).mockReturnValue(false);
    serve();
    const user = userEvent.setup();
    render(<Admin />);
    await loaded();
    await user.selectOptions(select("vic"), "staff");

    expect(mockApi.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(select("vic").value).toBe("visitor");
  });

  it.each([
    ["the server's message", () => json({ detail: "You can't change your own role" }, 400), "You can't change your own role"],
    ["a generic message when the detail isn't text", () => json({ detail: [{ msg: "bad" }] }, 422), "Could not change the role"],
  ] as [string, () => Response, string][])("shows %s on failure and keeps the old role", async (_label, patch, message) => {
    serve({ patch });
    const user = userEvent.setup();
    render(<Admin />);
    await loaded();
    await user.selectOptions(select("vic"), "admin");

    expect(await screen.findByRole("status")).toHaveTextContent(message);
    expect(select("vic").value).toBe("visitor");
  });

  it("says so when the server can't be reached", async () => {
    serve({ patch: () => { throw new TypeError("Failed to fetch"); } });
    const user = userEvent.setup();
    render(<Admin />);
    await loaded();
    await user.selectOptions(select("vic"), "staff");
    expect(await screen.findByRole("status")).toHaveTextContent("Could not reach the server");
  });

  it("locks every dropdown while a change is being saved", async () => {
    let release!: (r: Response) => void;
    serve({ patch: () => new Promise<Response>(resolve => { release = resolve; }) });
    const user = userEvent.setup();
    render(<Admin />);
    await loaded();
    await user.selectOptions(select("vic"), "staff");
    await waitFor(() => expect(select("sam")).toBeDisabled());

    release(json({ id: 3, username: "vic", email: "vic@umbc.edu", role: "STAFF" }));
    await waitFor(() => expect(select("sam")).toBeEnabled());
  });
});
