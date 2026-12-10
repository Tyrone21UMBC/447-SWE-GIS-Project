// 1. Modified this import to include useRef and useEffect
import { useRef, useEffect, useState, useCallback } from 'react';
import { useSearchParams } from 'react-router';
// Register only the ArcGIS web components this view uses. Each import
// self-registers its custom element (e.g. <arcgis-map>).
import '@arcgis/map-components/dist/components/arcgis-map'
import '@arcgis/map-components/dist/components/arcgis-zoom'
import '@arcgis/map-components/dist/components/arcgis-home'
import '@arcgis/map-components/dist/components/arcgis-search'
import '@arcgis/map-components/dist/components/arcgis-expand'
import '@arcgis/map-components/dist/components/arcgis-legend'
import '@arcgis/map-components/dist/components/arcgis-layer-list'

// added later
import '@arcgis/map-components/dist/components/arcgis-basemap-gallery';
import '@arcgis/map-components/dist/components/arcgis-basemap-toggle';

import Header from './components/Header'
import Basemap from '@arcgis/core/Basemap.js'
import LocalBasemapsSource from '@arcgis/core/widgets/BasemapGallery/support/LocalBasemapsSource.js'
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer.js'
import Graphic from '@arcgis/core/Graphic.js'
import Polygon from '@arcgis/core/geometry/Polygon.js'
import BmpCard, { useIsNarrow } from './components/BmpCard.tsx'
import { getBmp, useBmps, type BmpRecord } from './data/bmps.ts'
import { BMP_LAYER_ID, createBmpLayer, mapBounds } from './map/bmpLayer.ts'
import AreaJump from './components/AreaJump.tsx'

// import for the CSS styling format
import type { CSSProperties } from "react";

// No web map: its layers were all hidden anyway, and loading it cost ~20 extra requests.
// (UMBC Stormwater Design & Construction Base Map, item 697b78c682614eee9fc1e94c1c5a9af5)
const UMBC_CENTER = '-76.7115,39.2555';
const UMBC_SCALE = 9000;
// A short basemap list: the default gallery downloads all ~35 Esri basemaps (~1.5 MB) on load
const BASEMAPS = new LocalBasemapsSource({
  basemaps: ['streets-night-vector', 'satellite', 'hybrid', 'topo-vector', 'gray-vector'].map(id => Basemap.fromId(id)!),
});
// Stylesheets format for styles
// Styling objects as opposed to styling files 
const appStyles: CSSProperties = {
  display: "block",
  width: "100%",
  height: "calc(100vh - var(--header-height))",
  marginTop: "var(--header-height)",
};
// The selected BMP: a white outline over the usual gold, so it stands out on any basemap
const SELECTED = {
  type: 'simple-fill' as const,
  color: [247, 204, 13, 0.55],
  outline: { color: '#fff', width: 3 },
};

function App() {
  // 2. Added ref to grab the arcgis-map DOM node safely
  const mapRef = useRef<any>(null);
  // SWM Tracking Number of the clicked BMP
  const [selectedBMP, setSelectedBMP] = useState<string | null>(null);
  const closeCard = useCallback(() => setSelectedBMP(null), []);
  const narrow = useIsNarrow();
  const selection = useRef(new GraphicsLayer({ id: 'bmp-selection', title: 'Selected BMP', listMode: 'hide' }));
  // GIS BMPs right away; ones added in the app when they arrive from the backend
  const { records } = useBmps();
  const recordsRef = useRef(records);
  recordsRef.current = records;
  const layerRecords = useRef<BmpRecord[] | null>(null);   // what the map layer was built from
  const [viewReady, setViewReady] = useState(false);
  // /?bmp=<SWM Tracking Number> opens the map on that BMP (the Admin page links here)
  const focus = useSearchParams()[0].get('bmp');
  const focused = useRef<string | null>(null);
  // 3. Added useEffect hook to manage layer visibility configurations on map load
  useEffect(() => {
    const mapElement = mapRef.current;
    if (!mapElement) return;

    const handleViewReady = () => {
      const view = mapElement.view;

      if (view && view.map) {
        // Keep the view on the areas Facilities Management looks after (main campus, South
        // Campus, Spring Grove): panning stops at their edge, zooming out at about all of them
        view.constraints = { geometry: mapBounds(recordsRef.current), minScale: 30000, maxScale: 500, rotationEnabled: false };

        // Our BmpCard replaces the ArcGIS popup
        view.popupEnabled = false;

        if (!view.map.findLayerById(BMP_LAYER_ID)) {
          // Index 0: under the selection outline, which is added on top
          view.map.add(createBmpLayer(recordsRef.current), 0);
          layerRecords.current = recordsRef.current;
        }
        if (!view.map.findLayerById('bmp-selection')) view.map.add(selection.current);

        // Detect clicks/touches on our BMPs
        mapElement._clickHandle?.remove();
        const clickHandle = view.on("click", async (event: any) => {
          // Looked up per click: the layer is rebuilt when BMPs are added
          const response = await view.hitTest(event, { include: [view.map.findLayerById(BMP_LAYER_ID)] });
          const hit = response.results.find((r: any) => r.type === "graphic");
          setSelectedBMP(hit ? hit.graphic.attributes.trackingNumber : null);
        });

        // Store the handle so it can be removed later
        mapElement._clickHandle = clickHandle;
        setViewReady(true);
      }
    };

    mapElement.addEventListener(
      "arcgisViewReadyChange",
      handleViewReady
    );

    return () => {
      mapElement.removeEventListener(
        "arcgisViewReadyChange",
        handleViewReady
      );

      if (mapElement._clickHandle) {
        mapElement._clickHandle.remove();
      }
    };
  }, []);

  // Rebuild the layer when the list changes (app-added BMPs arrived, or one was added)
  useEffect(() => {
    const view = mapRef.current?.view;
    if (!viewReady || !view || layerRecords.current === records) return;
    const old = view.map.findLayerById(BMP_LAYER_ID);
    if (old) view.map.remove(old);
    view.map.add(createBmpLayer(records), 0);
    layerRecords.current = records;
    view.constraints = { ...view.constraints, geometry: mapBounds(records) };
  }, [records, viewReady]);

  // Zoom to and select the BMP in the URL, once it's in the list
  useEffect(() => {
    const record = getBmp(focus ?? undefined, records);
    const view = mapRef.current?.view;
    if (!viewReady || !view || !record || focused.current === record.trackingNumber) return;
    focused.current = record.trackingNumber;
    view.goTo({ center: [record.lon, record.lat], scale: 1500 }).catch(() => {});
    setSelectedBMP(record.trackingNumber);
  }, [focus, records, viewReady]);


  
  // Outline the selected BMP
  const selected = getBmp(selectedBMP ?? undefined, records);
  useEffect(() => {
    selection.current.removeAll();
    if (selected) {
      selection.current.add(new Graphic({
        geometry: new Polygon({ rings: selected.shape, spatialReference: { wkid: 4326 } }),
        symbol: SELECTED,
      }));
    }
  }, [selected]);

  // Phones: the card is a sheet over the bottom of the map, so keep the BMP above it
  useEffect(() => {
    const view = mapRef.current?.view;
    if (!viewReady || !view) return;
    view.padding = { ...view.padding, bottom: narrow && selected ? Math.round(window.innerHeight * 0.45) : 0 };
    if (narrow && selected) view.goTo({ center: [selected.lon, selected.lat] }).catch(() => {});
  }, [narrow, selected, viewReady]);

  // 1. Add a ref for the search component near mapRef:
  const searchRef = useRef<any>(null);

  // 2. Configure sources and listen for selections once the map view is ready:
  useEffect(() => {
    const searchEl = searchRef.current;
    const view = mapRef.current?.view;
    if (!viewReady || !searchEl || !view) return;

    const bmpLayer = view.map.findLayerById(BMP_LAYER_ID);

    // Point the search bar directly at your BMP feature layer
    if (bmpLayer) {
      searchEl.includeDefaultSourcesDisabled = true; // Optional: hides global address results
      // A picked result opens our BmpCard (below), not the ArcGIS popup and marker
      searchEl.popupDisabled = true;
      searchEl.resultGraphicDisabled = true;
      searchEl.sources = [
        {
          layer: bmpLayer,
          searchFields: ["trackingNumber", "name"], // Match attribute names in bmpLayer.ts
          displayField: "trackingNumber",
          exactMatch: false,
          outFields: ["*"],
          name: "Campus BMPs",
          placeholder: "Search BMP tracking # or name",
        },
      ];
    }

    // Read the selected result and compare it against your records list
    const handleSelectResult = (event: any) => {
      const selectedFeature = event.detail?.result?.feature;
      const trackingNum =
        selectedFeature?.attributes?.trackingNumber || event.detail?.result?.name;

      const matchedBmp = getBmp(trackingNum, recordsRef.current);
      if (matchedBmp) {
        setSelectedBMP(matchedBmp.trackingNumber);
      }
    };

    searchEl.addEventListener("arcgisSelectResult", handleSelectResult);
    return () => {
      searchEl.removeEventListener("arcgisSelectResult", handleSelectResult);
    };
    // records: the BMP layer is rebuilt when BMPs are added, so point the search at the new one
  }, [viewReady, records]);



  return (
    <>
      <nav>
        <Header />

          {/* 4. Added ref={mapRef} right here into your arcgis-map tag */}
          {/* <arcgis-map ref={mapRef} item-id={WEB_MAP_ITEM_ID} style={appStyles} basemap="arcgis/navigation-night"> */}
          <arcgis-map ref={mapRef} style={appStyles} basemap="streets-night-vector" center={UMBC_CENTER} scale={UMBC_SCALE}>
            <arcgis-zoom slot="top-left"></arcgis-zoom>
            {/*<arcgis-home slot="top-left"></arcgis-home>}*/}
            <arcgis-search ref={searchRef} id="search-bar-input" slot="top-right"></arcgis-search>
            {/* The Basemap Gallery filter hidden inside an expand button */}
            <arcgis-expand slot="top-right">
              <arcgis-basemap-gallery source={BASEMAPS}></arcgis-basemap-gallery>
            </arcgis-expand>

            <arcgis-expand slot="top-right">
              <arcgis-legend></arcgis-legend>
            </arcgis-expand>
            {/* 
            <arcgis-expand slot="top-right">
              <arcgis-layer-list></arcgis-layer-list>
            </arcgis-expand> */}

          </arcgis-map>
      
          {viewReady && <AreaJump view={mapRef.current.view} />}

          {/* Replaces the ArcGIS popup; its buttons include Create a report */}
          {selected && viewReady && (
            <BmpCard record={selected} view={mapRef.current.view} onClose={closeCard} />
          )}
        </nav>
    </>
  )
}

export default App
