import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { Send, CheckCircle2, AlertTriangle, XCircle, FolderOpen, ExternalLink, Loader2, Share2 } from "lucide-react";
import { apiFetch } from "../auth.ts";

// GET /settings/report-delivery: the secret itself never comes back, only that one is set
type Delivery = {
  source: "app" | "env" | null;     // shared app settings, this server's .env, or nothing
  url_preview: string | null;
  folder_url: string | null;
  env_available: boolean;
  updated_by: string | null;
  updated_at: string | null;
};

const SCRIPT_URL = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;

const message = (err: unknown, fallback: string) =>
  err instanceof TypeError ? "Could not reach the server" : err instanceof Error ? err.message : fallback;

async function request(path: string, init?: RequestInit) {
  const res = await apiFetch(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = typeof body.detail === "string" ? body.detail
      : Array.isArray(body.detail) ? String(body.detail[0]?.msg ?? "").replace(/^Value error, /, "") : "";
    throw new Error(detail || "Something went wrong");
  }
  return body;
}

// Admin dashboard card: where submitted reports go. Saved in the shared database,
// so every teammate's backend sends reports to the same Google Drive folder.
export default function ReportDeliverySettings() {
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState<"save" | "share" | "test" | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; link?: string } | null>(null);

  useEffect(() => {
    request("/settings/report-delivery")
      .then((d: Delivery) => { setDelivery(d); setFolder(d.folder_url ?? ""); setEditing(d.source === null && !d.env_available); })
      .catch(err => setLoadError(message(err, "Could not load the report settings")));
  }, []);

  async function run(kind: "save" | "share" | "test", action: () => Promise<void>) {
    setBusy(kind);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setNotice({ ok: false, text: message(err, "Something went wrong") });
    } finally {
      setBusy(null);
    }
  }

  const share = () => run("share", async () => {
    setDelivery(await request("/settings/report-delivery/share-env", { method: "POST" }));
    setNotice({ ok: true, text: "Shared. Your teammates can now send reports from their own computers." });
  });

  const test = () => run("test", async () => {
    const r = await request("/settings/report-delivery/test", { method: "POST" });
    setNotice({ ok: true, text: `Test report ${r.filename} was saved in Google Drive.`, link: r.drive_url });
  });

  const urlProblem = url.trim() && !SCRIPT_URL.test(url.trim())
    ? "Paste the Web app URL from Apps Script. It looks like https://script.google.com/macros/s/…/exec" : null;
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (urlProblem) return;
    run("save", async () => {
      const d: Delivery = await request("/settings/report-delivery", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() || null, secret: secret || null, folder_url: folder.trim() }),
      });
      setDelivery(d);
      setUrl("");
      setSecret("");
      setEditing(false);
      setNotice({ ok: true, text: "Saved for the whole team. Send a test report to check it works." });
    });
  };

  if (loadError) {
    return <section style={deliveryStyles.card}><p style={{ ...deliveryStyles.notice, ...deliveryStyles.noticeError }}>{loadError}</p></section>;
  }
  if (!delivery) return null;

  const status = delivery.source === "app"
    ? { icon: CheckCircle2, tone: deliveryStyles.ok, title: "Connected for the whole team",
        text: `Everyone's reports go to the same Google Drive folder.${delivery.updated_by ? ` Set by ${delivery.updated_by}${delivery.updated_at ? ` on ${new Date(delivery.updated_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : ""}.` : ""}` }
    : delivery.source === "env"
    ? { icon: AlertTriangle, tone: deliveryStyles.warn, title: "Only this computer can send reports",
        text: "This backend reads the Apps Script settings from its own .env file, which isn't shared, so your teammates' reports fail. Share the settings to fix it." }
    : { icon: XCircle, tone: deliveryStyles.bad, title: "Not set up: reports can't be sent",
        text: "Connect the Google Apps Script that saves reports to Drive." };
  const StatusIcon = status.icon;

  return (
    <section style={deliveryStyles.card}>
      <div style={deliveryStyles.header}>
        <h2 style={deliveryStyles.title}><Send size={20} /> Report delivery</h2>
        {delivery.source && (
          <button style={deliveryStyles.secondary} onClick={test} disabled={busy !== null}>
            {busy === "test" ? <Loader2 size={16} className="delivery-spin" /> : <Send size={16} />} Send test report
          </button>
        )}
      </div>

      <div style={{ ...deliveryStyles.status, ...status.tone }}>
        <StatusIcon size={20} style={{ flexShrink: 0 }} />
        <div style={{ flex: 1 }}>
          <strong>{status.title}</strong>
          <p style={{ margin: "2px 0 0" }}>{status.text}</p>
        </div>
        {delivery.source === "env" && delivery.env_available && (
          <button style={deliveryStyles.primary} onClick={share} disabled={busy !== null}>
            {busy === "share" ? <Loader2 size={16} className="delivery-spin" /> : <Share2 size={16} />} Share with the team
          </button>
        )}
      </div>

      {notice && (
        <p role="status" style={{ ...deliveryStyles.notice, ...(notice.ok ? deliveryStyles.noticeOk : deliveryStyles.noticeError) }}>
          {notice.text}{notice.link && <> <a href={notice.link} target="_blank" rel="noreferrer" style={deliveryStyles.link}>Open it <ExternalLink size={12} /></a></>}
        </p>
      )}

      <dl style={deliveryStyles.facts}>
        <div>
          <dt style={deliveryStyles.dt}>Apps Script</dt>
          <dd style={deliveryStyles.dd}>{delivery.url_preview ?? "Not set"}</dd>
        </div>
        <div>
          <dt style={deliveryStyles.dt}>Reports folder</dt>
          <dd style={deliveryStyles.dd}>
            {delivery.folder_url
              ? <a href={delivery.folder_url} target="_blank" rel="noreferrer" style={deliveryStyles.link}><FolderOpen size={14} /> Open in Google Drive</a>
              : "Not set"}
          </dd>
        </div>
      </dl>

      <style>{'@keyframes delivery-spin { to { transform: rotate(360deg) } } .delivery-spin { animation: delivery-spin 1s linear infinite }'}</style>
      {!editing ? (
        <button style={deliveryStyles.linkButton} onClick={() => setEditing(true)}>
          {delivery.source ? "Change settings" : "Enter settings by hand"}
        </button>
      ) : (
        <form onSubmit={save} style={deliveryStyles.form} noValidate>
          <label style={deliveryStyles.field}>
            <span style={deliveryStyles.label}>Apps Script web app URL</span>
            {/* Not a login form: keep password managers from filling in the admin's email and password */}
            <input type="url" name="apps-script-url" autoComplete="off" data-1p-ignore data-lpignore="true"
              value={url} onChange={e => setUrl(e.target.value)} disabled={busy !== null}
              placeholder={delivery.url_preview ? "Leave blank to keep the current one" : "https://script.google.com/macros/s/…/exec"}
              style={{ ...deliveryStyles.input, ...(urlProblem ? deliveryStyles.inputInvalid : {}) }} aria-invalid={!!urlProblem} />
            <span style={urlProblem ? deliveryStyles.error : deliveryStyles.hint}>
              {urlProblem ?? "In Apps Script: Deploy → Manage deployments → copy the Web app URL."}
            </span>
          </label>
          <label style={deliveryStyles.field}>
            <span style={deliveryStyles.label}>Secret</span>
            <input type="password" name="apps-script-secret" value={secret} onChange={e => setSecret(e.target.value)} disabled={busy !== null}
              autoComplete="new-password" data-1p-ignore data-lpignore="true"
              placeholder={delivery.url_preview ? "Leave blank to keep the current one" : "The secret the script checks"} style={deliveryStyles.input} />
            <span style={deliveryStyles.hint}>Stays on the server. It's never shown again, even to admins.</span>
          </label>
          <label style={deliveryStyles.field}>
            <span style={deliveryStyles.label}>Reports folder link (optional)</span>
            <input type="url" name="reports-folder" autoComplete="off" data-1p-ignore data-lpignore="true"
              value={folder} onChange={e => setFolder(e.target.value)} disabled={busy !== null}
              placeholder="https://drive.google.com/drive/folders/…" style={deliveryStyles.input} />
            <span style={deliveryStyles.hint}>Teammates need this folder shared with them in Google Drive to open the reports.</span>
          </label>
          <div style={deliveryStyles.formButtons}>
            {delivery.source && <button type="button" style={deliveryStyles.secondary} onClick={() => { setEditing(false); setUrl(""); setSecret(""); }}>Cancel</button>}
            <button type="submit" style={deliveryStyles.primary} disabled={busy !== null}>
              {busy === "save" && <Loader2 size={16} className="delivery-spin" />} Save for the team
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

const button: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "6px",
  padding: "9px 14px",
  borderRadius: "10px",
  font: "inherit",
  fontSize: "14px",
  fontWeight: 600,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const deliveryStyles: Record<string, CSSProperties> = {
  card: {
    boxSizing: "border-box",
    marginTop: "24px",
    padding: "20px 24px",
    borderRadius: "12px",
    borderTop: "4px solid #f7cc0d",
    backgroundColor: "#fff",
    boxShadow: "0 1px 3px rgba(0, 0, 0, 0.12)",
  },
  header: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
  },
  title: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    margin: 0,
    fontSize: "19px",
  },
  status: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "12px",
    marginTop: "14px",
    padding: "12px 14px",
    borderRadius: "10px",
    fontSize: "14px",
    lineHeight: 1.45,
  },
  ok: { backgroundColor: "#f0fdf4", color: "#166534" },
  warn: { backgroundColor: "#fffbeb", color: "#92400e" },
  bad: { backgroundColor: "#fef2f2", color: "#991b1b" },
  notice: {
    margin: "12px 0 0",
    padding: "8px 12px",
    borderRadius: "8px",
    fontSize: "14px",
  },
  noticeOk: { backgroundColor: "#dcfce7", color: "#166534" },
  noticeError: { backgroundColor: "#fee2e2", color: "#991b1b" },
  facts: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
    gap: "12px 24px",
    margin: "16px 0 8px",
  },
  dt: {
    color: "#6b7280",
    fontSize: "12px",
  },
  dd: {
    margin: "2px 0 0",
    fontSize: "14px",
    overflowWrap: "anywhere",
  },
  link: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    color: "inherit",
    fontWeight: 600,
  },
  linkButton: {
    padding: 0,
    border: "none",
    background: "none",
    color: "#0070af",
    font: "inherit",
    fontSize: "14px",
    textDecoration: "underline",
    cursor: "pointer",
  },
  form: {
    display: "grid",
    gap: "14px",
    marginTop: "10px",
    paddingTop: "14px",
    borderTop: "1px solid #f3f4f6",
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: "5px",
  },
  label: {
    fontSize: "14px",
    fontWeight: 600,
  },
  input: {
    boxSizing: "border-box",
    width: "100%",
    padding: "9px 11px",
    border: "1px solid #d1d5db",
    borderRadius: "8px",
    font: "inherit",
    fontSize: "15px",
  },
  inputInvalid: {
    borderColor: "#dc2626",
    boxShadow: "0 0 0 1px #dc2626",
  },
  hint: {
    color: "#6b7280",
    fontSize: "13px",
  },
  error: {
    color: "#b91c1c",
    fontSize: "13px",
  },
  formButtons: {
    display: "flex",
    justifyContent: "flex-end",
    gap: "10px",
  },
  primary: {
    ...button,
    border: "none",
    backgroundColor: "#111",
    color: "#f7cc0d",
  },
  secondary: {
    ...button,
    border: "1px solid #d1d5db",
    backgroundColor: "#fff",
    color: "#111",
  },
};
