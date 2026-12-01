import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ExternalLink, Search } from "lucide-react";
import Header from "../components/Header";
import {
  StatusPill,
  STATUSES,
  STATUS_LABELS,
  formatDate,
  type WorkOrder,
  type WorkOrderStatus,
} from "../components/WorkOrdersModal";
import { apiFetch } from "../auth";

const errorMessage = (err: unknown) =>
  err instanceof TypeError ? "Could not reach the server" : err instanceof Error ? err.message : "Could not load inspections";

export default function Inspections() {
  const [orders, setOrders] = useState<WorkOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<WorkOrderStatus | "all">("all");

  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch("/work-orders/mine");
        if (!res.ok) throw new Error(res.status === 403 ? "Only staff and admins can view inspections." : "Could not load inspections.");
        setOrders(await res.json());
      } catch (err) {
        setError(errorMessage(err));
      }
    })();
  }, []);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (orders ?? []).filter(order => {
      if (status !== "all" && order.status !== status) return false;
      if (!needle) return true;
      return [
        order.bmp_name,
        order.bmp_id,
        order.filename,
        order.submitted_by,
        `#${order.id}`,
      ].some(value => value?.toLowerCase().includes(needle));
    });
  }, [orders, query, status]);

  return (
    <div style={styles.page}>
      <Header />
      <main style={styles.main}>
        <h1 style={styles.title}>My inspection history</h1>
        <p style={styles.subtitle}>Submitted reports and their current work-order status.</p>

        <section style={styles.card}>
          <div style={styles.toolbar}>
            <label style={styles.search}>
              <Search size={16} />
              <input
                type="search"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Search BMP or filename"
                style={styles.searchInput}
              />
            </label>
            <select
              value={status}
              onChange={event => setStatus(event.target.value as WorkOrderStatus | "all")}
              style={styles.select}
              aria-label="Filter by status"
            >
              <option value="all">All statuses</option>
              {STATUSES.map(value => <option key={value} value={value}>{STATUS_LABELS[value]}</option>)}
            </select>
          </div>

          {error ? (
            <p role="alert" style={styles.error}>{error}</p>
          ) : !orders ? (
            <p style={styles.muted}>Loading inspections...</p>
          ) : shown.length === 0 ? (
            <p style={styles.empty}>
              {orders.length === 0
                ? "No reports have been submitted from your account yet."
                : "No inspections match these filters."}
            </p>
          ) : (
            <div style={styles.tableWrap}>
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.th}>BMP</th>
                    <th style={styles.th}>Submitted</th>
                    <th style={styles.th}>Status</th>
                    <th style={styles.th}>Report</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(order => (
                    <tr key={order.id}>
                      <td style={styles.td}>
                        <strong>{order.bmp_name ?? order.bmp_id ?? "No BMP selected"}</strong>
                        {order.bmp_id && <span style={styles.meta}>{order.bmp_id}</span>}
                        <span style={styles.meta}>{order.filename}</span>
                      </td>
                      <td style={styles.td}>{formatDate(order.created_at)}</td>
                      <td style={styles.td}><StatusPill status={order.status} /></td>
                      <td style={styles.td}>
                        <a href={order.drive_url} target="_blank" rel="noreferrer" style={styles.link}>
                          Open PDF <ExternalLink size={14} />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  page: { minHeight: "100vh", backgroundColor: "#f3f4f6" },
  main: {
    boxSizing: "border-box",
    maxWidth: "1100px",
    margin: "0 auto",
    marginTop: "var(--header-height)",
    padding: "32px 24px",
  },
  title: { margin: "0 0 4px", fontSize: "30px" },
  subtitle: { margin: "0 0 20px", color: "#4b5563" },
  card: {
    backgroundColor: "#fff",
    borderRadius: "12px",
    borderTop: "4px solid #f7cc0d",
    boxShadow: "0 1px 3px rgba(0, 0, 0, 0.12)",
    padding: "20px",
  },
  toolbar: { display: "flex", gap: "12px", justifyContent: "space-between", marginBottom: "16px" },
  search: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    minWidth: "240px",
    padding: "8px 10px",
    border: "1px solid #d1d5db",
    borderRadius: "8px",
  },
  searchInput: { border: 0, outline: 0, width: "100%", font: "inherit" },
  select: { border: "1px solid #d1d5db", borderRadius: "8px", padding: "8px 10px", backgroundColor: "#fff" },
  tableWrap: { overflowX: "auto" },
  table: { width: "100%", borderCollapse: "collapse", minWidth: "680px" },
  th: { textAlign: "left", padding: "10px", borderBottom: "1px solid #d1d5db", color: "#4b5563", fontSize: "13px" },
  td: { padding: "12px 10px", borderBottom: "1px solid #e5e7eb", verticalAlign: "middle" },
  meta: { display: "block", color: "#6b7280", fontSize: "13px", marginTop: "2px" },
  link: { display: "inline-flex", alignItems: "center", gap: "5px", color: "#1d4ed8", fontWeight: 600, textDecoration: "none" },
  muted: { color: "#6b7280" },
  empty: { padding: "24px 8px", margin: 0, color: "#6b7280" },
  error: { padding: "10px", borderRadius: "8px", backgroundColor: "#fee2e2", color: "#991b1b" },
};
