import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../auth.ts", () => ({ apiFetch: vi.fn() }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const noContent = () => new Response(null, { status: 204 });

const apiBmp = {
  id: 7, tracking_number: "99-SF-0001-1", name: "Rain Garden", facility_type: "Bioretention",
  sf_number: null, outfall_point: null, drainage_area: "DA-1", in_service: "2021-03-04",
  lat: 39.255, lon: -76.71, created_by: "dana", created_at: "2026-11-30T12:00:00Z",
};
const newBmp = { tracking_number: "99-SF-0001-1", name: "Rain Garden", facility_type: "Bioretention", lat: 39.255, lon: -76.71 };

// The module keeps shared state (the added BMPs, a load-once flag), so every test gets a fresh copy
async function load() {
  vi.resetModules();
  const auth = await import("../auth.ts");
  const bmps = await import("../data/bmps.ts");
  const apiFetch = vi.mocked(auth.apiFetch);
  apiFetch.mockReset();
  return { apiFetch, ...bmps };
}

describe("patterns (same rules as the backend)", () => {
  it("tracking numbers", async () => {
    const { TRACKING_NUMBER_PATTERN: p } = await load();
    for (const ok of ["11-SF-0048-02", "11-SF-0048-2", "11-SF-0048-2B"]) expect(p.test(ok), ok).toBe(true);
    for (const bad of ["11-sf-0048-02", "11-SF-48-02", "11-SF-0048-02-X", "", "ABC"]) expect(p.test(bad), bad).toBe(false);
  });

  it("SF numbers", async () => {
    const { SF_NUMBER_PATTERN: p } = await load();
    expect(p.test("11-SF-0048")).toBe(true);
    expect(p.test("11-SF-0048-02")).toBe(false);
  });
});

describe("getBmp", () => {
  it("finds a GIS BMP, ignoring surrounding whitespace", async () => {
    const { getBmp, BMP_RECORDS } = await load();
    const gis = BMP_RECORDS[0];
    expect(getBmp(gis.trackingNumber)).toBe(gis);
    expect(getBmp(`  ${gis.trackingNumber} `)).toBe(gis);
  });

  it("returns null for missing, blank or unknown IDs", async () => {
    const { getBmp } = await load();
    expect(getBmp(undefined)).toBeNull();
    expect(getBmp("")).toBeNull();
    expect(getBmp("   ")).toBeNull();
    expect(getBmp("00-XX-0000-0")).toBeNull();
  });
});

describe("useBmps", () => {
  it("starts with the GIS BMPs, then adds the ones stored by the backend", async () => {
    const b = await load();
    b.apiFetch.mockResolvedValue(json([apiBmp]));
    const { result } = renderHook(() => b.useBmps());
    expect(result.current.loaded).toBe(false);
    expect(result.current.records).toBe(b.BMP_RECORDS);

    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.records).toHaveLength(b.BMP_RECORDS.length + 1);
    expect(b.apiFetch).toHaveBeenCalledWith("/bmps");

    const added = b.getBmp("99-SF-0001-1", result.current.records)!;
    expect(added).toMatchObject({
      name: "Rain Garden", facilityType: "Bioretention", drainageArea: "DA-1",
      mdeClosure: "2021-03-04", lat: 39.255, lon: -76.71,
      added: { id: 7, by: "dana", at: "2026-11-30T12:00:00Z" },
    });
    expect(added.sfNumber).toBeUndefined();   // null from the API becomes undefined
  });

  it("draws an added BMP as a small closed octagon around its point", async () => {
    const b = await load();
    b.apiFetch.mockResolvedValue(json([apiBmp]));
    const { result } = renderHook(() => b.useBmps());
    await waitFor(() => expect(result.current.loaded).toBe(true));

    const [ring] = b.getBmp("99-SF-0001-1", result.current.records)!.shape;
    expect(ring).toHaveLength(9);
    expect(ring[0]).toEqual(ring[8]);
    for (const [lon, lat] of ring) {
      expect(Math.abs(lon - apiBmp.lon)).toBeLessThan(1e-4);   // about 6 m
      expect(Math.abs(lat - apiBmp.lat)).toBeLessThan(1e-4);
    }
  });

  it("the geodatabase wins when both have an ID", async () => {
    const b = await load();
    const gis = b.BMP_RECORDS[0];
    b.apiFetch.mockResolvedValue(json([{ ...apiBmp, tracking_number: gis.trackingNumber, name: "Duplicate" }]));
    const { result } = renderHook(() => b.useBmps());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.records).toHaveLength(b.BMP_RECORDS.length);
    expect(b.getBmp(gis.trackingNumber, result.current.records)).toBe(gis);
  });

  it("loads from the backend once, however many components use it", async () => {
    const b = await load();
    b.apiFetch.mockResolvedValue(json([apiBmp]));
    renderHook(() => b.useBmps());
    const second = renderHook(() => b.useBmps());
    await waitFor(() => expect(second.result.current.loaded).toBe(true));
    expect(b.apiFetch).toHaveBeenCalledTimes(1);
  });

  it("still shows the GIS BMPs when the request fails, and retries on the next page", async () => {
    const b = await load();
    b.apiFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const first = renderHook(() => b.useBmps());
    await waitFor(() => expect(first.result.current.loaded).toBe(true));
    expect(first.result.current.records).toBe(b.BMP_RECORDS);
    first.unmount();

    b.apiFetch.mockResolvedValueOnce(json([apiBmp]));
    const second = renderHook(() => b.useBmps());
    await waitFor(() => expect(second.result.current.records).toHaveLength(b.BMP_RECORDS.length + 1));
    expect(b.apiFetch).toHaveBeenCalledTimes(2);
  });

  it("treats an error status like a failure", async () => {
    const b = await load();
    b.apiFetch.mockResolvedValue(json({ detail: "boom" }, 500));
    const { result } = renderHook(() => b.useBmps());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.records).toBe(b.BMP_RECORDS);
  });
});

describe("addBmp", () => {
  it("posts the BMP, returns it as a record, and adds it to the shared list", async () => {
    const b = await load();
    b.apiFetch.mockResolvedValue(json(apiBmp, 201));
    const record = await b.addBmp(newBmp);

    expect(b.apiFetch).toHaveBeenCalledWith("/bmps", expect.objectContaining({
      method: "POST", body: JSON.stringify(newBmp),
    }));
    expect(record.trackingNumber).toBe("99-SF-0001-1");
    expect(b.getBmp("99-SF-0001-1")).toBe(record);
  });

  it("throws the server's message, e.g. for a duplicate ID", async () => {
    const b = await load();
    b.apiFetch.mockResolvedValue(json({ detail: "A BMP with ID 99-SF-0001-1 already exists" }, 409));
    await expect(b.addBmp(newBmp)).rejects.toThrow("A BMP with ID 99-SF-0001-1 already exists");
    expect(b.getBmp("99-SF-0001-1")).toBeNull();
  });

  it("uses a generic message when the detail isn't text (422 lists)", async () => {
    const b = await load();
    b.apiFetch.mockResolvedValue(json({ detail: [{ loc: ["body", "lat"], msg: "out of range" }] }, 422));
    await expect(b.addBmp(newBmp)).rejects.toThrow("Could not add the BMP");
  });
});

describe("deleteBmp", () => {
  it("refuses GIS BMPs without calling the server", async () => {
    const b = await load();
    await expect(b.deleteBmp(b.BMP_RECORDS[0])).rejects.toThrow(/geodatabase/);
    expect(b.apiFetch).not.toHaveBeenCalled();
  });

  it("deletes an added BMP on the server and from the list", async () => {
    const b = await load();
    b.apiFetch.mockResolvedValueOnce(json(apiBmp, 201));
    const record = await b.addBmp(newBmp);

    b.apiFetch.mockResolvedValueOnce(noContent());
    await b.deleteBmp(record);
    expect(b.apiFetch).toHaveBeenLastCalledWith("/bmps/7", { method: "DELETE" });
    expect(b.getBmp("99-SF-0001-1")).toBeNull();
  });

  it("treats 404 as already deleted", async () => {
    const b = await load();
    b.apiFetch.mockResolvedValueOnce(json(apiBmp, 201));
    const record = await b.addBmp(newBmp);
    b.apiFetch.mockResolvedValueOnce(json({ detail: "BMP not found" }, 404));
    await b.deleteBmp(record);
    expect(b.getBmp("99-SF-0001-1")).toBeNull();
  });

  it("keeps the BMP and throws when the server refuses", async () => {
    const b = await load();
    b.apiFetch.mockResolvedValueOnce(json(apiBmp, 201));
    const record = await b.addBmp(newBmp);
    b.apiFetch.mockResolvedValueOnce(json({ detail: "Admin access required" }, 403));
    await expect(b.deleteBmp(record)).rejects.toThrow("Admin access required");
    expect(b.getBmp("99-SF-0001-1")).toBe(record);
  });
});
