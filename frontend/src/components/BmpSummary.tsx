import { Suspense, lazy } from 'react';
import type { CSSProperties } from 'react';
import { NavLink } from 'react-router';
import { MapPin, Maximize2 } from 'lucide-react';
import type { BmpRecord } from '../data/bmps.ts';

const MiniMap = lazy(() => import('./MiniMap.tsx'));

type Props = { record: BmpRecord; records: BmpRecord[] };

const isoDate = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v)
  ? new Date(`${v}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  : undefined);

// Card above the checklist: which BMP this report is about, and where it is
export default function BmpSummary({ record, records }: Props) {
  const details: [string, string | undefined][] = [
    ['Facility type', record.facilityType],
    ['MDE SF number', record.sfNumber],
    ['In service since', isoDate(record.mdeClosure)],
    ['Outfall / drainage area', [record.outfallPoint, record.drainageArea].filter(Boolean).join(' / ') || undefined],
  ];
  const mapLink = `/?bmp=${encodeURIComponent(record.trackingNumber)}`;

  return (
    <section style={summaryStyles.card} aria-label="BMP being inspected">
      <div style={summaryStyles.info}>
        <span style={summaryStyles.eyebrow}>Inspection report for</span>
        <h1 style={summaryStyles.name}>{record.name ?? record.trackingNumber}</h1>
        <span style={summaryStyles.id}>{record.trackingNumber}</span>
        <dl style={summaryStyles.details}>
          {details.filter(([, v]) => v).map(([label, value]) => (
            <div key={label}>
              <dt style={summaryStyles.dt}>{label}</dt>
              <dd style={summaryStyles.dd}>{value}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div style={summaryStyles.mapWrap}>
        <Suspense fallback={<div style={summaryStyles.mapLoading}><MapPin size={22} /></div>}>
          {/* key: a different BMP gets a fresh map */}
          <MiniMap key={record.trackingNumber} record={record} records={records} />
        </Suspense>
        {/* Covers the map: one tap opens the full map there, and the page still scrolls over it */}
        <NavLink to={mapLink} style={summaryStyles.mapLink} aria-label={`Open ${record.trackingNumber} on the full map`}>
          <span style={summaryStyles.mapBadge}><Maximize2 size={14} /> Open in map</span>
        </NavLink>
      </div>
    </section>
  );
}

const summaryStyles: Record<string, CSSProperties> = {
  card: {
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: '990px',              // the checklist's width on a wide screen
    display: 'flex',
    flexWrap: 'wrap',
    gap: '20px',
    margin: '20px 0 16px',
    padding: '18px',
    borderRadius: '12px',
    borderTop: '4px solid #f7cc0d',
    backgroundColor: '#fff',
    boxShadow: '0 1px 4px rgba(0, 0, 0, 0.14)',
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    color: '#111827',
  },
  info: {
    flex: '1 1 300px',
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: '4px',
  },
  eyebrow: {
    color: '#6b7280',
    fontSize: '12px',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
  },
  name: {
    margin: 0,
    fontSize: '24px',
    lineHeight: 1.2,
  },
  id: {
    padding: '2px 10px',
    borderRadius: '9999px',
    backgroundColor: '#111',
    color: '#f7cc0d',
    fontSize: '13px',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
  },
  details: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
    gap: '10px 20px',
    width: '100%',
    margin: '12px 0 0',
  },
  dt: {
    color: '#6b7280',
    fontSize: '12px',
  },
  dd: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 500,
  },
  mapWrap: {
    position: 'relative',
    flex: '0 1 320px',
    minWidth: '240px',
    height: '190px',
    marginLeft: 'auto',
    borderRadius: '10px',
    overflow: 'hidden',
    backgroundColor: '#e5e7eb',
  },
  mapLoading: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    color: '#9ca3af',
  },
  mapLink: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    padding: '8px',
    textDecoration: 'none',
  },
  mapBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    marginBottom: '14px',           // clear of the map's attribution line
    padding: '5px 10px',
    borderRadius: '9999px',
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    color: '#fff',
    fontSize: '13px',
    fontWeight: 600,
  },
};
