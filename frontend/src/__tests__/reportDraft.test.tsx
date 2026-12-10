// FUNCTION: unsent checklists survive leaving the Reports page (src/components/reportDraft.ts),
// and the site address comes from the inspector's location (src/components/siteAddress.ts)
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDraft, draftKey, loadDraft, saveDraft, unsentReportPath } from "../components/reportDraft.ts";
import { useSiteAddress } from "../components/siteAddress.ts";
import type { Photo } from "../components/photos.ts";
import type { BmpRecord } from "../data/bmps.ts";
import { json, loginAs, resetSession, stubApi } from "./helpers.tsx";

const photo = (id: string): Photo =>
  ({ id, name: `${id}.jpg`, caption: "", jpeg: new Uint8Array(10), width: 4, height: 3, url: `blob:${id}` });

beforeEach(() => {
  resetSession();
  sessionStorage.clear();
  loginAs("staff", "Sam Staff");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

describe("report drafts", () => {
  it("keeps answers and photos per person and BMP", () => {
    saveDraft(draftKey("A"), { "p1-t6": "Hilltop Cir" }, [photo("one")]);
    expect(loadDraft(draftKey("A"))).toMatchObject({ values: { "p1-t6": "Hilltop Cir" }, photoCount: 1 });
    expect(loadDraft(draftKey("A"))!.photos.map(p => p.id)).toEqual(["one"]);
    expect(loadDraft(draftKey("B"))).toBeNull();

    loginAs("staff", "Someone Else");
    expect(loadDraft(draftKey("A"))).toBeNull();
  });

  it("answers survive a reload; photos don't, but the draft remembers how many there were", () => {
    const key = draftKey("A");
    saveDraft(key, { "p1-n36": "Clogged inlet" }, [photo("one"), photo("two")]);
    const stored = JSON.parse(sessionStorage.getItem(key)!);
    expect(stored).toMatchObject({ values: { "p1-n36": "Clogged inlet" }, photoCount: 2 });
    expect(JSON.stringify(stored)).not.toContain("blob:");
  });

  it("is gone once cleared, and frees its photos unless they are still on screen", () => {
    saveDraft(draftKey("A"), { x: true }, [photo("one")]);
    clearDraft(draftKey("A"), false);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    expect(loadDraft(draftKey("A"))).toBeNull();

    saveDraft(draftKey("B"), { x: true }, [photo("two")]);
    clearDraft(draftKey("B"));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:two");
  });

  it("is dropped when the person logs out, so the next person on the tablet doesn't see it", () => {
    saveDraft(draftKey("A"), { x: true }, [photo("one")]);
    resetSession();
    loginAs("staff", "Sam Staff");
    expect(loadDraft(draftKey("A"))).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:one");
  });

  it("sends the Reports tab back to the checklist left unsent", () => {
    expect(unsentReportPath()).toBe("/reports");
    saveDraft(draftKey(""), { x: true }, []);         // no BMP picked: plain /reports is right
    expect(unsentReportPath()).toBe("/reports");
    saveDraft(draftKey("12-AB-0001-1"), { x: true }, []);
    expect(unsentReportPath()).toBe("/reports/12-AB-0001-1");
  });
});

describe("site address", () => {
  const BMP = { lat: 39.2555, lon: -76.7115 } as BmpRecord;
  const geocoded = (label: string) => json({ address: { LongLabel: `${label}, USA` } });
  let secure: PropertyDescriptor | undefined;

  function placeDevice(position: { lat: number; lon: number; accuracy?: number } | null) {
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (ok: PositionCallback, fail: PositionErrorCallback) => position
          ? ok({ coords: { latitude: position.lat, longitude: position.lon, accuracy: position.accuracy ?? 10 } } as GeolocationPosition)
          : fail({ code: 1 } as GeolocationPositionError),
      },
    });
  }
  // The geocoder is called with lon,lat
  const lookups = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.map(c => new URL(String(c[0])).searchParams.get("location"));

  beforeEach(() => { secure = Object.getOwnPropertyDescriptor(window, "isSecureContext"); });
  afterEach(() => {
    if (secure) Object.defineProperty(window, "isSecureContext", secure);
    else delete (window as { isSecureContext?: boolean }).isSecureContext;
  });

  function stubGeocoder(label: string) {
    const fn = vi.fn(async () => geocoded(label));
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  it("uses the inspector's location when they are at the BMP", async () => {
    placeDevice({ lat: 39.2556, lon: -76.7116, accuracy: 12 });
    const fetchMock = stubGeocoder("Hilltop Cir, Baltimore, MD, 21250");
    const { result } = renderHook(() => useSiteAddress(BMP));
    await waitFor(() => expect(result.current.status).toBe("done"));
    expect(result.current).toMatchObject({ address: "Hilltop Cir, Baltimore, MD, 21250", source: "device", accuracy: 12 });
    expect(lookups(fetchMock)).toEqual(["-76.7116,39.2556"]);
  });

  it("uses the BMP's location when the inspector is far away (filling it in at the office)", async () => {
    placeDevice({ lat: 39.30, lon: -76.60 });
    const fetchMock = stubGeocoder("Patapsco Hall, Catonsville, MD");
    const { result } = renderHook(() => useSiteAddress(BMP));
    await waitFor(() => expect(result.current.status).toBe("done"));
    expect(result.current.source).toBe("bmp");
    expect(lookups(fetchMock)).toEqual(["-76.7115,39.2555"]);
  });

  it("uses the BMP's location when location access is denied", async () => {
    placeDevice(null);
    stubGeocoder("Patapsco Hall, Catonsville, MD");
    const { result } = renderHook(() => useSiteAddress(BMP));
    await waitFor(() => expect(result.current.status).toBe("done"));
    expect(result.current).toMatchObject({ address: "Patapsco Hall, Catonsville, MD", source: "bmp" });
  });

  it("fails quietly when the geocoder can't be reached, so the inspector types it in", async () => {
    placeDevice(null);
    stubApi({});
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const { result } = renderHook(() => useSiteAddress(BMP));
    await waitFor(() => expect(result.current.status).toBe("failed"));
    expect(result.current.address).toBeNull();
  });
});
