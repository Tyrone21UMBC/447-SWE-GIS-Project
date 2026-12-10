// Buttons that take the map to each area Facilities Management looks after. South Campus
// and Spring Grove have few or no BMPs yet, so without these they are easy to miss.
import type { CSSProperties } from 'react';
import { MapPin } from 'lucide-react';
import { AREAS } from '../data/bmps.ts';

export default function AreaJump({ view }: { view: any }) {
  return (
    <div role="group" aria-label="Go to area" style={areaStyles.bar}>
      <MapPin size={16} aria-hidden="true" style={{ flexShrink: 0, color: '#f7cc0d' }} />
      {AREAS.map(a => (
        <button key={a.id} style={areaStyles.button}
          onClick={() => view.goTo({ center: [a.lon, a.lat], scale: a.scale }).catch(() => {})}>
          {a.label}
        </button>
      ))}
    </div>
  );
}

const areaStyles: Record<string, CSSProperties> = {
  bar: {
    position: 'fixed',
    left: '15px',
    bottom: '30px',            // above the map's attribution line
    zIndex: 10,
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    maxWidth: 'calc(100vw - 30px)',
    padding: '6px 8px',
    borderRadius: '12px',
    backgroundColor: 'rgba(17, 17, 17, 0.9)',
    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.3)',
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  },
  button: {
    minHeight: '36px',
    padding: '6px 12px',
    border: '1px solid #4b5563',
    borderRadius: '8px',
    backgroundColor: 'transparent',
    color: '#fff',
    font: 'inherit',
    fontSize: '14px',
    fontWeight: 600,
    cursor: 'pointer',
  },
};
