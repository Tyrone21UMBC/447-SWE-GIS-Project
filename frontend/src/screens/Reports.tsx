import Header from "../components/Header.tsx";
import PdfViewer from "../components/PdfViewer.tsx";
import BmpSummary from "../components/BmpSummary.tsx";
import { useEffect, useState, type CSSProperties } from 'react';
import { Navigate, NavLink, useParams } from 'react-router';
import { AlertTriangle } from 'lucide-react';
import { getBmp, useBmps } from '../data/bmps.ts';
import { apiFetch, useSession } from '../auth.ts';
import { draftKey, unsentReportPath } from '../components/reportDraft.ts';

// Whether reports can reach Google Drive, checked before anyone fills in the checklist
function useDeliveryReady() {
  const [ready, setReady] = useState<boolean | null>(null);
  useEffect(() => {
    apiFetch('/settings/report-delivery/status')
      .then(res => (res.ok ? res.json() : null))
      .then(body => setReady(body ? body.configured : null))
      .catch(() => setReady(null));   // unknown: say nothing, Submit reports any problem
  }, []);
  return ready;
}

function Reports(){
  // App navigates to /reports/<SWM Tracking Number>
  const { bmpId } = useParams();
  const { records, loaded } = useBmps();
  const data = getBmp(bmpId, records);
  const deliveryReady = useDeliveryReady();
  const session = useSession();
  const isAdmin = session?.role === 'admin';
  // While an app-added BMP loads, the URL's ID stands in for it
  const draft = draftKey(data?.trackingNumber ?? bmpId);
  // The Reports tab goes back to a checklist the inspector left unsent
  const unsent = bmpId ? null : unsentReportPath();
  if (unsent && unsent !== '/reports') return <Navigate to={unsent} replace />;
  return (
      <div>
          <Header />
          <div style={reportsStyles.reportsContainer}>
              <style>
                  {`
                      .something * {
                          margin: 0;
                          padding: 0;
                      }
                  `}

              </style>
                <div style={reportsStyles.reportsContent}>
                  {deliveryReady === false && (
                    <div role="alert" style={reportsStyles.notReady}>
                      <AlertTriangle size={20} style={{ flexShrink: 0 }} />
                      <span>
                        <strong>Reports can't be sent yet.</strong> Google Drive isn't connected for this app,
                        so Submit will fail.{' '}
                        {isAdmin
                          ? <>Set it up under <NavLink to="/admin" style={{ color: 'inherit', fontWeight: 600 }}>Report delivery on the Admin page</NavLink>.</>
                          : 'Ask an admin to set up report delivery on the Admin page.'}
                      </span>
                    </div>
                  )}
                  {data ? (
                    <BmpSummary record={data} records={records} />
                  ) : bmpId && !loaded ? (
                    <p>Loading BMP…</p>   // it may be one added in the app, which comes from the backend
                  ) : bmpId ? (
                    <p>No BMP with ID "{bmpId}".</p>
                  ) : (
                    <p>No BMP selected. Pick one on the map to prefill the checklist.</p>
                  )}
                  {/* A new key per BMP starts a fresh checklist (or that BMP's draft) when the BMP changes */}
                  <PdfViewer
                    key={draft}
                    draftKey={draft}
                    file="/CBLP BMP Checklists_v7_Verification_022023.pdf"
                    data={data}
                  />
              </div>
          </div>
      </div>
  );
}



const reportsStyles:Record <string, CSSProperties> = {
    reportsContainer: {
        marginTop: "var(--header-height)",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        // "safe": on screens narrower than the checklist, overflow to the right (scrollable)
        // instead of off the left edge, where it can't be reached
        alignItems: "safe center",
    },
    notReady: {
        boxSizing: "border-box",
        display: "flex",
        alignItems: "flex-start",
        gap: "10px",
        width: "100%",
        maxWidth: "990px",
        marginTop: "16px",
        padding: "12px 16px",
        borderRadius: "10px",
        backgroundColor: "#fffbeb",
        color: "#92400e",
        fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
        fontSize: "15px",
        lineHeight: 1.45,
    },
    reportsNav: {
        backgroundColor: "FF0000",
        color: "#0070AF",
        border: "2px solid #000",
    },
    reportsContent: {
        // Full width so the checklist can size itself to the screen (tablets, phones)
        boxSizing: "border-box",
        width: "100%",
        padding: "0 12px",
        backgroundColor: "#FFFFFF",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "center",
    },
};

export default Reports;
