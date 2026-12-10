// Unsent checklists, so leaving the Reports page (for the map, Admin...) and coming back
// doesn't lose them. Answers and photos stay in memory for this visit; the answers are also
// copied to sessionStorage, so they survive a reload of the tab. Photos are too large for it.
// Drafts belong to the person logged in and are dropped when they log out.
import { getSession, subscribeSession } from '../auth.ts';
import type { Values } from './PdfViewer.tsx';
import type { Photo } from './photos.ts';

export type Draft = {
  values: Values;
  photos: Photo[];
  photoCount: number;   // photos the draft had; more than photos.length after a reload
  savedAt: number;
};

const PREFIX = 'report-draft:';
const drafts = new Map<string, Draft>();

// One draft per person and BMP ('' when no BMP was picked)
export const draftKey = (bmpId: string | undefined) => `${PREFIX}${getSession()?.username ?? ''}:${bmpId ?? ''}`;

export function loadDraft(key: string): Draft | null {
  const kept = drafts.get(key);
  if (kept) return kept;
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    return stored?.values ? { values: stored.values, photos: [], photoCount: stored.photoCount ?? 0, savedAt: stored.savedAt } : null;
  } catch {
    return null;
  }
}

export function saveDraft(key: string, values: Values, photos: Photo[]) {
  const draft = { values, photos, photoCount: photos.length, savedAt: Date.now() };
  drafts.set(key, draft);
  try {
    sessionStorage.setItem(key, JSON.stringify({ values, photoCount: photos.length, savedAt: draft.savedAt }));
  } catch {
    // Storage full or blocked: the draft still lasts until the tab is closed or reloaded
  }
}

// After a report is sent (its photos are still on screen), or the person starts over
export function clearDraft(key: string, freePhotos = true) {
  if (freePhotos) drafts.get(key)?.photos.forEach(p => URL.revokeObjectURL(p.url));
  drafts.delete(key);
  try { sessionStorage.removeItem(key); } catch { /* blocked */ }
}

// Where the header's Reports link goes: back to the checklist that is still being filled in
export function unsentReportPath() {
  const prefix = draftKey('');   // this person's drafts; the BMP ID follows
  const keys = [...drafts.keys()];
  try {
    for (let i = 0; i < sessionStorage.length; i++) keys.push(sessionStorage.key(i)!);
  } catch { /* blocked */ }
  const bmpId = keys.filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)).find(Boolean);
  return bmpId ? `/reports/${encodeURIComponent(bmpId)}` : '/reports';
}

subscribeSession(() => {
  if (getSession()) return;
  drafts.forEach(d => d.photos.forEach(p => URL.revokeObjectURL(p.url)));
  drafts.clear();
  try {
    const keys = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!);
    keys.filter(k => k.startsWith(PREFIX)).forEach(k => sessionStorage.removeItem(k));
  } catch { /* blocked */ }
});
