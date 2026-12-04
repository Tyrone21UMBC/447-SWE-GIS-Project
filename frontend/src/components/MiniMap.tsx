// Small satellite map on the Reports page showing where the BMP is. Display only:
// BmpSummary lays a link over it, so it never traps scrolling on a phone or tablet.
// Loaded on demand (React.lazy), so the checklist doesn't wait for ArcGIS.
import { useEffect, useRef } from 'react';
import '@arcgis/map-components/dist/components/arcgis-map'
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer.js'
import Graphic from '@arcgis/core/Graphic.js'
import Polygon from '@arcgis/core/geometry/Polygon.js'
import Point from '@arcgis/core/geometry/Point.js'
import { createBmpLayer } from '../map/bmpLayer.ts'
import type { BmpRecord } from '../data/bmps.ts'

type Props = { record: BmpRecord; records: BmpRecord[] };

// A map pin whose tip sits on the BMP (the path is drawn tip-down, so it's lifted by half its size)
const PIN = {
  type: 'simple-marker' as const,
  path: 'M12 0C7 0 3 4 3 9c0 6.8 9 15 9 15s9-8.2 9-15c0-5-4-9-9-9zm0 5.5a3.5 3.5 0 110 7 3.5 3.5 0 010-7z',
  size: 34,
  yoffset: 17,
  color: '#e11d48',
  outline: { color: '#fff', width: 1.5 },
};
const OUTLINE = {
  type: 'simple-fill' as const,
  color: [247, 204, 13, 0.45],
  outline: { color: '#f7cc0d', width: 3 },
};

export default function MiniMap({ record, records }: Props) {
  const mapRef = useRef<any>(null);

  useEffect(() => {
    const el = mapRef.current;
    if (!el) return;
    let done = false;
    const ready = () => {
      const view = el.view;
      if (!view?.map || done) return;
      done = true;
      view.popupEnabled = false;
      // Not too close, so even a 10 m BMP shows its surroundings
      view.constraints = { maxScale: 600, rotationEnabled: false };
      const shape = new Polygon({ rings: record.shape, spatialReference: { wkid: 4326 } });
      // The other BMPs faintly, this one bright with a pin
      const others = createBmpLayer(records.filter(r => r.trackingNumber !== record.trackingNumber));
      others.opacity = 0.45;
      const highlight = new GraphicsLayer({
        graphics: [
          new Graphic({ geometry: shape, symbol: OUTLINE }),
          new Graphic({ geometry: new Point({ latitude: record.lat, longitude: record.lon }), symbol: PIN }),
        ],
      });
      view.map.addMany([others, highlight]);
      view.goTo(shape.extent!.clone().expand(4), { animate: false }).catch(() => {});
    };
    el.addEventListener('arcgisViewReadyChange', ready);
    ready();
    return () => el.removeEventListener('arcgisViewReadyChange', ready);
    // Built once per BMP; BmpSummary remounts the map when the BMP changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <arcgis-map
      ref={mapRef}
      basemap="hybrid"
      center={`${record.lon},${record.lat}`}
      scale={1500}
      style={{ display: 'block', width: '100%', height: '100%' }}
    />
  );
}
