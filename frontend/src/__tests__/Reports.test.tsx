// FUNCTION: the inspection-checklist page (src/screens/Reports.tsx) and how it picks its BMP
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Reports from "../screens/Reports.tsx";
import { draftKey, saveDraft } from "../components/reportDraft.ts";
import { loginAs, resetSession } from "./helpers.tsx";

// The BMP list is controlled by the test. getBmp is a simplified stand-in for src/data/bmps.ts
// (exact-match lookup): if the real one is more forgiving (case, whitespace), test it in its own file.
const bmps = vi.hoisted(() => ({
  state: { records: [] as { trackingNumber: string; name: string }[], loaded: true },
}));

vi.mock("../data/bmps.ts", () => ({
  useBmps: () => bmps.state,
  getBmp: (id: string | undefined, records: { trackingNumber: string }[]) =>
    id ? records.find(r => r.trackingNumber === id) : undefined,
}));
vi.mock("../components/Header.tsx", () => ({ default: () => null }));
vi.mock("../components/BmpSummary.tsx", () => ({
  default: ({ record }: any) => <div data-testid="summary">{record.name}</div>,
}));
vi.mock("../components/PdfViewer.tsx", () => ({
  default: ({ file, data, draftKey }: any) =>
    <div data-testid="pdf" data-file={file} data-bmp={data?.trackingNumber ?? ""} data-draft={draftKey} />,
}));

const POND = { trackingNumber: "12-AB-0001-1", name: "North Pond" };

const tree = (path: string) => (
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/reports" element={<Reports />} />
      <Route path="/reports/:bmpId" element={<Reports />} />
    </Routes>
  </MemoryRouter>
);
const renderAt = (path: string) => render(tree(path));

beforeEach(() => {
  bmps.state = { records: [POND], loaded: true };
  resetSession();
  sessionStorage.clear();
  loginAs("staff", "Sam Staff");
});

describe("with a BMP in the URL", () => {
  it("shows its summary and hands it to the checklist for prefilling", () => {
    renderAt("/reports/12-AB-0001-1");
    expect(screen.getByTestId("summary")).toHaveTextContent("North Pond");
    expect(screen.getByTestId("pdf")).toHaveAttribute("data-bmp", "12-AB-0001-1");
  });

  it("keeps each BMP's unsent answers apart, using the URL's ID until the BMP loads", () => {
    bmps.state = { records: [], loaded: false };
    renderAt("/reports/12-AB-0001-1");
    expect(screen.getByTestId("pdf")).toHaveAttribute("data-draft", draftKey("12-AB-0001-1"));
  });

  it("uses the CBLP checklist PDF", () => {
    renderAt("/reports/12-AB-0001-1");
    expect(screen.getByTestId("pdf").dataset.file).toBe("/CBLP BMP Checklists_v7_Verification_022023.pdf");
  });

  it("says so when the ID matches no BMP, but still offers the blank checklist", () => {
    renderAt("/reports/99-ZZ-9999-9");
    expect(screen.getByText('No BMP with ID "99-ZZ-9999-9".')).toBeInTheDocument();
    expect(screen.queryByTestId("summary")).not.toBeInTheDocument();
    expect(screen.getByTestId("pdf")).toHaveAttribute("data-bmp", "");
  });

  it("shows 'Loading' while app-added BMPs are still coming from the backend", () => {
    bmps.state = { records: [], loaded: false };
    renderAt("/reports/12-AB-0001-1");
    expect(screen.getByText("Loading BMP…")).toBeInTheDocument();
    expect(screen.queryByText(/No BMP with ID/)).not.toBeInTheDocument();
  });

  it("finds a BMP that arrives after the first render", () => {
    bmps.state = { records: [], loaded: false };
    const view = renderAt("/reports/12-AB-0001-1");
    expect(screen.getByText("Loading BMP…")).toBeInTheDocument();
    bmps.state = { records: [POND], loaded: true };
    view.rerender(tree("/reports/12-AB-0001-1"));
    expect(screen.getByTestId("summary")).toHaveTextContent("North Pond");
    expect(screen.queryByText("Loading BMP…")).not.toBeInTheDocument();
  });
});

describe("without a BMP in the URL", () => {
  it("asks the person to pick one on the map", () => {
    renderAt("/reports");
    expect(screen.getByText("No BMP selected. Pick one on the map to prefill the checklist.")).toBeInTheDocument();
    expect(screen.getByTestId("pdf")).toHaveAttribute("data-bmp", "");
  });

  it("goes back to the checklist the inspector left unsent", () => {
    saveDraft(draftKey("12-AB-0001-1"), { "p1-n36": "Clogged inlet" }, []);
    renderAt("/reports");
    expect(screen.getByTestId("summary")).toHaveTextContent("North Pond");
    expect(screen.getByTestId("pdf")).toHaveAttribute("data-draft", draftKey("12-AB-0001-1"));
  });

  it("does not show 'Loading' just because the list is still loading", () => {
    bmps.state = { records: [], loaded: false };
    renderAt("/reports");
    expect(screen.queryByText("Loading BMP…")).not.toBeInTheDocument();
  });
});
