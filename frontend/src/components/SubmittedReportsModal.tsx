import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { X, ExternalLink, Search } from "lucide-react";

// A submitted inspection report (the backend still calls these work orders: /work-orders).
// Facilities Management asked for no Pending / In progress / Completed status on reports.
export type SubmittedReport = {
  id: number;
  bmp_id: string | null;
  bmp_name: string | null;
  filename: string;
  drive_url: string;
  submitted_by: string | null;
  created_at: string;
  updated_at: string;
};
export type ReportsTab = "recent" | "all";

export const RECENT_DAYS = 30;
export const isRecent = (r: SubmittedReport) => Date.now() - Date.parse(r.created_at) < RECENT_DAYS * 864e5;
const TABS: { id: ReportsTab; label: string; matches: (r: SubmittedReport) => boolean }[] = [
  { id: "recent", label: `Last ${RECENT_DAYS} days`, matches: isRecent },
  { id: "all", label: "All", matches: () => true },
];
const EMPTY: Record<ReportsTab, string> = {
  recent: `No reports were submitted in the last ${RECENT_DAYS} days.`,
  all: "No reports have been submitted yet.",
};

export const formatDate = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

type Props = {
  reports: SubmittedReport[];
  initialTab: ReportsTab;
  onClose: () => void;
};

export default function SubmittedReportsModal({ reports, initialTab, onClose }: Props) {
  const [tab, setTab] = useState(initialTab);
  const [query, setQuery] = useState("");
  const dialog = useRef<HTMLDivElement>(null);

  // Escape closes; the page behind doesn't scroll while the modal is open
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    dialog.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const current = TABS.find(t => t.id === tab)!;
  const q = query.trim().toLowerCase();
  const shown = reports.filter(r => current.matches(r) &&
    (!q || [r.bmp_name, r.bmp_id, r.submitted_by].some(v => v?.toLowerCase().includes(q))));

  return (
    <div style={modalStyles.backdrop} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="reports-title" tabIndex={-1} style={modalStyles.dialog}>
        <div style={modalStyles.header}>
          <h2 id="reports-title" style={modalStyles.title}>Submitted reports</h2>
          <button onClick={onClose} style={modalStyles.close} aria-label="Close"><X size={22} /></button>
        </div>

        <div style={modalStyles.toolbar}>
          <div role="tablist" style={modalStyles.tabs}>
            {TABS.map(t => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                style={{ ...modalStyles.tab, ...(tab === t.id ? modalStyles.tabActive : {}) }}
              >
                {t.label}
                <span style={modalStyles.tabCount}>{reports.filter(t.matches).length}</span>
              </button>
            ))}
          </div>
          <label style={modalStyles.search}>
            <Search size={16} />
            <input type="search" placeholder="BMP or inspector" value={query} aria-label="Search reports"
              onChange={e => setQuery(e.target.value)} style={modalStyles.searchInput} />
          </label>
        </div>

        <div style={modalStyles.body}>
          {shown.length === 0 ? (
            <p style={modalStyles.empty}>{q ? "No reports match." : EMPTY[tab]}</p>
          ) : (
            <table style={modalStyles.table}>
              <thead>
                <tr>
                  <th style={modalStyles.th}>BMP</th>
                  <th style={modalStyles.th}>Submitted</th>
                  <th style={{ ...modalStyles.th, width: "90px" }}>Report</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(r => (
                  <tr key={r.id}>
                    <td style={modalStyles.td}>
                      <div style={{ fontWeight: 600 }}>{r.bmp_name ?? r.bmp_id ?? "No BMP selected"}</div>
                      <div style={modalStyles.sub}>#{r.id}{r.bmp_name && r.bmp_id ? ` · ${r.bmp_id}` : ""}</div>
                    </td>
                    <td style={modalStyles.td}>
                      <div>{formatDate(r.created_at)}</div>
                      <div style={modalStyles.sub}>by {r.submitted_by ?? "deleted user"}</div>
                    </td>
                    <td style={modalStyles.td}>
                      <a href={r.drive_url} target="_blank" rel="noreferrer" style={modalStyles.link}>
                        PDF <ExternalLink size={14} />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

const modalStyles: Record<string, CSSProperties> = {
  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: 10001,                  // above the header
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "16px",
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    color: "#111827",
  },
  dialog: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    width: "100%",
    maxWidth: "920px",
    maxHeight: "calc(100vh - 32px)",
    borderRadius: "12px",
    borderTop: "4px solid #f7cc0d",
    backgroundColor: "#fff",
    boxShadow: "0 20px 40px rgba(0, 0, 0, 0.3)",
    outline: "none",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "18px 24px 8px",
  },
  title: {
    margin: 0,
    fontSize: "22px",
  },
  close: {
    display: "flex",
    padding: "6px",
    border: "none",
    borderRadius: "8px",
    background: "none",
    cursor: "pointer",
  },
  toolbar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: "8px 16px",
    padding: "0 24px",
    borderBottom: "1px solid #e5e7eb",
  },
  tabs: {
    display: "flex",
    gap: "8px",
  },
  search: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    marginBottom: "8px",
    padding: "6px 10px",
    border: "1px solid #d1d5db",
    borderRadius: "8px",
    color: "#6b7280",
  },
  searchInput: {
    width: "180px",
    border: "none",
    outline: "none",
    font: "inherit",
    fontSize: "15px",
  },
  tab: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "10px 6px",
    marginBottom: "-1px",
    border: "none",
    borderBottom: "3px solid transparent",
    background: "none",
    color: "#4b5563",
    font: "inherit",
    fontWeight: 600,
    cursor: "pointer",
  },
  tabActive: {
    borderBottomColor: "#f7cc0d",
    color: "#000",
  },
  tabCount: {
    padding: "1px 8px",
    borderRadius: "9999px",
    backgroundColor: "#f3f4f6",
    fontSize: "13px",
  },
  body: {
    overflow: "auto",
    padding: "8px 24px 20px",
  },
  empty: {
    padding: "32px 0",
    textAlign: "center",
    color: "#6b7280",
  },
  table: {
    width: "100%",
    minWidth: "480px",
    borderCollapse: "collapse",
    fontSize: "15px",
  },
  th: {
    position: "sticky",
    top: 0,
    padding: "10px 8px",
    borderBottom: "2px solid #e5e7eb",
    backgroundColor: "#fff",
    color: "#4b5563",
    fontSize: "13px",
    textAlign: "left",
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  td: {
    padding: "10px 8px",
    borderBottom: "1px solid #f3f4f6",
    verticalAlign: "top",
  },
  sub: {
    color: "#6b7280",
    fontSize: "13px",
  },
  link: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    color: "#0070af",
    fontWeight: 600,
  },
};
