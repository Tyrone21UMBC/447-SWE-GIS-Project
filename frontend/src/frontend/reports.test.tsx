import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Reports from "../screens/Reports.tsx";

const mockUseBmps = vi.hoisted(() => vi.fn());

vi.mock("../components/Header.tsx", () => ({ default: () => null }));
// react-pdf needs a canvas and a worker; the page only passes it the selected BMP
vi.mock("../components/PdfViewer.tsx", () => ({
  default: ({ data }: { data: { trackingNumber: string } | null }) =>
    <div data-testid="pdf">{data?.trackingNumber ?? "none"}</div>,
}));
// Real getBmp, fake list
vi.mock("../data/bmps.ts", async importOriginal => ({
  ...(await importOriginal<typeof import("../data/bmps.ts")>()),
  useBmps: mockUseBmps,
}));

const bmp = (trackingNumber: string, name?: string) => ({ trackingNumber, name, lat: 39.25, lon: -76.71, shape: [] });

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/reports" element={<Reports />} />
        <Route path="/reports/:bmpId" element={<Reports />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => mockUseBmps.mockReset());

describe("Reports", () => {
  it("shows the selected BMP and hands it to the checklist", () => {
    mockUseBmps.mockReturnValue({ records: [bmp("11-SF-0048-02", "Pond A")], loaded: true });
    renderAt("/reports/11-SF-0048-02");
    expect(screen.getByRole("heading", { name: "Pond A (11-SF-0048-02)" })).toBeInTheDocument();
    expect(screen.getByTestId("pdf")).toHaveTextContent("11-SF-0048-02");
  });

  it("uses the tracking number as the title when the BMP has no name", () => {
    mockUseBmps.mockReturnValue({ records: [bmp("11-SF-0048-02")], loaded: true });
    renderAt("/reports/11-SF-0048-02");
    expect(screen.getByRole("heading", { name: "11-SF-0048-02 (11-SF-0048-02)" })).toBeInTheDocument();
  });

  it("says it's loading while an unknown ID might still arrive from the backend", () => {
    mockUseBmps.mockReturnValue({ records: [], loaded: false });
    renderAt("/reports/99-SF-0001-1");
    expect(screen.getByText(/Loading BMP/)).toBeInTheDocument();
    expect(screen.getByTestId("pdf")).toHaveTextContent("none");
  });

  it("says when no BMP has that ID", () => {
    mockUseBmps.mockReturnValue({ records: [bmp("11-SF-0048-02")], loaded: true });
    renderAt("/reports/99-SF-0001-1");
    expect(screen.getByText('No BMP with ID "99-SF-0001-1".')).toBeInTheDocument();
    expect(screen.getByTestId("pdf")).toHaveTextContent("none");
  });

  it("asks you to pick a BMP when none is in the URL", () => {
    mockUseBmps.mockReturnValue({ records: [bmp("11-SF-0048-02")], loaded: true });
    renderAt("/reports");
    expect(screen.getByText(/No BMP selected/)).toBeInTheDocument();
    expect(screen.getByTestId("pdf")).toHaveTextContent("none");
  });
});
