// Élő segítség — munkavállalói oldal, NATÍV: a képernyő-megosztás csak a böngészős (web) appban van
// (lásd helpShare.web.ts). Itt minden művelet üres, a gomb magyarázó üzenetet ad.
export const helpShareSupported = false;
export async function startSharing(_id: string, _onEnded?: () => void): Promise<boolean> { return false; }
export function stopSharing(): void {}
export function sharingId(): string | null { return null; }
