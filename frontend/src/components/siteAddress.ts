// The checklist's "Site Address", from where the inspector is standing. If their location
// isn't available (permission denied, no GPS, or a plain-http address, where browsers block it)
// or they are clearly not at the BMP (filling the form in at the office), the BMP's own
// location on the map is used instead.
import { useCallback, useEffect, useState } from 'react';
import type { BmpRecord } from '../data/bmps.ts';

const GEOCODER = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode';
const NEAR_BMP_M = 250;   // farther than this from the BMP, the inspector isn't on site

export type SiteAddress = {
  address: string | null;
  source: 'device' | 'bmp' | null;
  accuracy?: number;      // m, for a device location
  status: 'locating' | 'done' | 'failed';
};

type LatLon = { lat: number; lon: number };

function distanceM(a: LatLon, b: LatLon) {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6_371_000;
}

function devicePosition(): Promise<GeolocationPosition | null> {
  if (!window.isSecureContext || !navigator.geolocation) return Promise.resolve(null);
  return new Promise(resolve => navigator.geolocation.getCurrentPosition(resolve, () => resolve(null),
    { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 }));
}

// e.g. "Patapsco Hall, Catonsville, MD" or "Hilltop Cir, Baltimore, MD, 21250"
export async function addressAt({ lat, lon }: LatLon): Promise<string | null> {
  const res = await fetch(`${GEOCODER}?f=json&langCode=en&location=${lon},${lat}`);
  const body = await res.json();
  const label: string | undefined = body.address?.LongLabel;
  return label ? label.replace(/, USA$/, '') : null;
}

export function useSiteAddress(record: BmpRecord | null) {
  const [site, setSite] = useState<SiteAddress>({ address: null, source: null, status: 'locating' });
  const [attempt, setAttempt] = useState(0);
  const lat = record?.lat, lon = record?.lon;

  useEffect(() => {
    let cancelled = false;
    setSite(s => ({ ...s, status: 'locating' }));
    (async () => {
      const position = await devicePosition();
      const here = position && { lat: position.coords.latitude, lon: position.coords.longitude };
      const bmp = lat !== undefined && lon !== undefined ? { lat, lon } : null;
      const onSite = here && (!bmp || distanceM(here, bmp) <= NEAR_BMP_M);
      const spot = onSite ? here : bmp;
      if (!spot) {
        if (!cancelled) setSite({ address: null, source: null, status: 'failed' });
        return;
      }
      try {
        const address = await addressAt(spot);
        if (cancelled) return;
        setSite(address
          ? { address, source: onSite ? 'device' : 'bmp', accuracy: onSite ? position!.coords.accuracy : undefined, status: 'done' }
          : { address: null, source: null, status: 'failed' });
      } catch {
        if (!cancelled) setSite({ address: null, source: null, status: 'failed' });
      }
    })();
    return () => { cancelled = true; };
  }, [lat, lon, attempt]);

  const retry = useCallback(() => setAttempt(n => n + 1), []);
  return { ...site, retry };
}
