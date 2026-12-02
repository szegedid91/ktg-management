// Élő segítség — vezetői néző, NATÍV: az élő kép csak a böngészős appban nézhető (lásd helpView.web.ts).
export type Viewer = { close(): void; point(x: number, y: number, text?: string): void; say(text: string): void; end(): void; rejoin(): void };
export function openViewer(_id: string, _root: unknown, _cb: { onMeta: (w: number, h: number) => void; onStatus: (s: string) => void; onEvent?: () => void }): Viewer | null {
  return null;
}
