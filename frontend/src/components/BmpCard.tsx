import "./BmpCard.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { X, Copy, Check, ClipboardList, Navigation, LogIn, Info } from "lucide-react";
import * as reactiveUtils from "@arcgis/core/core/reactiveUtils.js";
import Point from "@arcgis/core/geometry/Point.js";
import { hasRole, useSession } from "../auth.ts";
import type { BmpRecord } from "../data/bmps.ts";
import { FACILITY_DESCRIPTIONS } from "../data/facilityTypes.ts";

type Props = { record: BmpRecord; view: any; onClose: () => void };

const GAP = 14;          // between the BMP and the card's pointer
const EDGE = 12;         // keep the card this far inside the map

// Phones: a bottom sheet instead of a card pinned to the BMP
export const NARROW_QUERY = "(max-width: 640px)";
export function useIsNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

const number = (n: number) => n.toLocaleString("en-US");
const formatDate = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v)
  ? new Date(`${v}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
  : undefined);

// The top and bottom of the BMP's outline, so the card points at its edge, not into it
function edges(record: BmpRecord) {
  const lats = record.shape.flat().map(p => p[1]);
  return { top: Math.max(...lats), bottom: Math.min(...lats) };
}

// Our own info card for a clicked BMP, in place of the ArcGIS popup. On wider screens
// it sits above the BMP (or below, near the top edge) and follows it as the map moves.
export default function BmpCard({ record, view, onClose }: Props) {
  const navigate = useNavigate();
  const session = useSession();
  const narrow = useIsNarrow();
  const card = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; arrow: number; below: boolean; visible: boolean } | null>(null);
  const [copied, setCopied] = useState(false);

  // Follow the BMP as the map pans and zooms
  useLayoutEffect(() => {
    if (narrow || !view) return;
    let frame = 0;
    const { top, bottom } = edges(record);
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const el = card.current;
        if (!el) return;
        const width = view.width, height = view.height;
        const w = el.offsetWidth, h = el.offsetHeight;
        const above = view.toScreen(new Point({ longitude: record.lon, latitude: top }));
        const beneath = view.toScreen(new Point({ longitude: record.lon, latitude: bottom }));
        if (!above || !beneath) return;
        const x = above.x;
        // Above the BMP if it fits, otherwise below it
        const below = above.y - GAP - h < EDGE;
        const y = below ? beneath.y + GAP : above.y - GAP - h;
        const left = Math.min(Math.max(x - w / 2, EDGE), width - w - EDGE);
        const visible = x > 0 && x < width && beneath.y > 0 && above.y < height;
        setPlace({ left, top: y, arrow: Math.min(Math.max(x - left, 20), w - 20), below, visible });
      });
    };
    update();
    const handle = reactiveUtils.watch(() => [view.extent, view.size], update);
    return () => { cancelAnimationFrame(frame); handle.remove(); };
  }, [record, view, narrow]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => setCopied(false), [record]);

  async function copyId() {
    try {
      await navigator.clipboard.writeText(record.trackingNumber);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked (plain-http LAN address): nothing to show, the ID is on screen
    }
  }

  const acres = record.drainageAreaSf ? record.drainageAreaSf / 43_560 : undefined;
  const facts: [string, string | undefined][] = [
    ["MDE SF number", record.sfNumber],
    ["In service since", formatDate(record.mdeClosure)],
    ["Outfall point", record.outfallPoint],
    ["Drainage area", [record.drainageArea, acres && `${acres.toFixed(acres < 10 ? 2 : 1)} acres`].filter(Boolean).join(" · ") || undefined],
    ["ESD volume", record.esdv ? `${number(record.esdv)} ft³` : undefined],
    ["PRF number", record.prfNumber && record.prfNumber !== "Unknown" ? record.prfNumber : undefined],
  ];
  const description = record.facilityType ? FACILITY_DESCRIPTIONS[record.facilityType] : undefined;
  const directions = `https://www.google.com/maps/dir/?api=1&destination=${record.lat},${record.lon}`;
  const report = () => navigate(`/reports/${encodeURIComponent(record.trackingNumber)}`);
  const canReport = hasRole(session, ["staff", "admin"]);

  // Hidden until it has been placed, so it doesn't flash in the corner first
  const style = narrow ? undefined : !place ? { visibility: "hidden" as const } : {
    left: place.left,
    top: place.top,
    visibility: place.visible ? "visible" as const : "hidden" as const,
    ["--arrow-x" as string]: `${place.arrow}px`,
  };
  const placement = narrow ? "sheet" : place?.below ? "below" : "above";

  return (
    <div className="bmp-card-layer">
      <div ref={card} className={`bmp-card ${placement}`} style={style}
        role="dialog" aria-label={`${record.name ?? record.trackingNumber} details`}>
        <div className="bmp-card-head">
          {record.facilityType && <span className="bmp-type">{record.facilityType}</span>}
          <button className="bmp-close" onClick={onClose} aria-label="Close BMP details"><X size={18} /></button>
        </div>
        <h2 className="bmp-name">{record.name ?? record.trackingNumber}</h2>
        <button className="bmp-id" onClick={copyId} title="Copy BMP ID" aria-label={`BMP ID ${record.trackingNumber}. Copy`}>
          {record.trackingNumber} {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied && <span className="bmp-copied">Copied</span>}
        </button>
        {description && <p className="bmp-description">{description}</p>}

        <dl className="bmp-facts">
          {facts.filter(([, v]) => v).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {record.added && (
          <p className="bmp-note"><Info size={14} /> Added in the app{record.added.by ? ` by ${record.added.by}` : ""}, not yet in the GIS data.</p>
        )}

        <div className="bmp-actions">
          {!session ? (
            <button className="bmp-primary" onClick={report}><LogIn size={16} /> Log in to submit a work order</button>
          ) : canReport ? (
            <button className="bmp-primary" onClick={report}><ClipboardList size={16} /> Submit a work order</button>
          ) : (
            <p className="bmp-note">Visitor accounts can't submit work orders. Ask an admin for Staff access.</p>
          )}
          <a className="bmp-secondary" href={directions} target="_blank" rel="noreferrer">
            <Navigation size={16} /> Directions
          </a>
        </div>
      </div>
    </div>
  );
}
