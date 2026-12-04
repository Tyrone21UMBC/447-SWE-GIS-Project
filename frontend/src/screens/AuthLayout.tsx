import "./Auth.css";
import type { ReactNode } from "react";
import { NavLink } from "react-router";
import { Map as MapIcon, ClipboardCheck, Camera } from "lucide-react";
import Header from "../components/Header.tsx";
import shield from "../../public/umbc-shield.png";
import { BMP_RECORDS } from "../data/bmps.ts";

// The campus's BMP outlines, drawn in gold behind the brand panel: the real data the
// app is about, rather than a stock picture. Built once, thinned to ~1 px per point.
const OUTLINES = (() => {
  const WIDTH = 1000;
  const lons = BMP_RECORDS.flatMap(r => r.shape.flat().map(p => p[0]));
  const lats = BMP_RECORDS.flatMap(r => r.shape.flat().map(p => p[1]));
  const [x0, x1, y0, y1] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  const xScale = WIDTH / (x1 - x0);
  const yScale = xScale / Math.cos(((y0 + y1) / 2) * Math.PI / 180);   // degrees of latitude are longer
  const height = (y1 - y0) * yScale;
  const paths = BMP_RECORDS.flatMap(r => r.shape.map(ring => {
    let last: number[] | null = null;
    const points = ring.map(([lon, lat]) => [(lon - x0) * xScale, (y1 - lat) * yScale])
      .filter(p => {
        const keep = !last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 1;
        if (keep) last = p;
        return keep;
      });
    return `M${points.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("L")}Z`;
  }));
  return { viewBox: `-40 -40 ${WIDTH + 80} ${(height + 80).toFixed(0)}`, d: paths.join("") };
})();

const FEATURES = [
  { icon: MapIcon, text: `All ${BMP_RECORDS.length} campus BMPs on one map` },
  { icon: ClipboardCheck, text: "Checklists prefilled for each BMP" },
  { icon: Camera, text: "Photos attached right on site" },
];

// Split screen shared by Login and Register: the brand panel, and the page's form
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-page">
      <Header />
      <div className="auth-split">
        <aside className="auth-brand" aria-hidden="true">
          <svg className="auth-outlines" viewBox={OUTLINES.viewBox} preserveAspectRatio="xMidYMid slice">
            <path d={OUTLINES.d} />
          </svg>
          <div className="auth-brand-content">
            <div className="auth-logo">
              <img src={shield} alt="" />
              <span>
                <span className="auth-logo-org">UMBC</span>
                <span className="auth-logo-name">Facilities Management</span>
              </span>
            </div>
            <div className="auth-pitch">
              <h2>Campus stormwater, mapped and inspected.</h2>
              <p>Find any BMP on campus, complete its inspection on site, and send the report straight to Facilities Management.</p>
              <ul>
                {FEATURES.map(({ icon: Icon, text }) => (
                  <li key={text}><Icon size={18} /> {text}</li>
                ))}
              </ul>
            </div>
            <span className="auth-footnote">University of Maryland, Baltimore County</span>
          </div>
        </aside>

        <main className="auth-main">
          <div className="auth-form-wrap">
            {/* Phones and narrow tablets hide the brand panel, so the logo moves here */}
            <NavLink to="/" className="auth-mobile-logo">
              <img src={shield} alt="" />
              <span>UMBC Facilities Management</span>
            </NavLink>
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
