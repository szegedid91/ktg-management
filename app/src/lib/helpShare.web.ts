// Élő segítség — munkavállalói oldal (web): a képernyő tartalmát (az app DOM-ját) az rrweb veszi fel, és a
// Supabase Realtime „help:<id>” csatornán sugározzuk a vezetőnek. Nem kép megy, hanem a DOM változásai, ezért
// kicsi és gyors; a vezető ugyanazt látja, amit a munkavállaló. A vezető „ide koppints” jelzést (piros kör) és
// rövid üzenetet tud a képernyőre küldeni. A megosztás a Befejezem gombbal (vagy a vezető által) áll le.
import { record } from 'rrweb';
import type { eventWithTime } from '@rrweb/types';
import { supabase } from './supabase';

export const helpShareSupported = true;
/** egy üzenet max. mérete (karakter): a Supabase broadcast korlátja 256 KB (ingyenes) / 3 MB (Pro) */
const CHUNK = 100_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Chan = ReturnType<typeof supabase.channel>;
type Active = {
  id: string; chan: Chan; stopRec?: () => void; onEnded?: () => void;
  buf: eventWithTime[]; flushT: ReturnType<typeof setTimeout> | null; seq: number; out: object[]; pumping: boolean;
};
let active: Active | null = null;

export function sharingId(): string | null { return active?.id ?? null; }

export async function startSharing(id: string, onEnded?: () => void): Promise<boolean> {
  if (active?.id === id) { active.onEnded = onEnded; return true; }
  stopSharing();
  const chan = supabase.channel(`help:${id}`, { config: { broadcast: { self: false } } });
  const a: Active = { id, chan, onEnded, buf: [], flushT: null, seq: 0, out: [], pumping: false };
  active = a;
  chan
    .on('broadcast', { event: 'join' }, () => { try { record.takeFullSnapshot(true); } catch { /* nincs futó felvétel */ } })
    .on('broadcast', { event: 'point' }, ({ payload }: any) => showPointer(payload))
    .on('broadcast', { event: 'say' }, ({ payload }: any) => showToast(String(payload?.text ?? '')))
    .on('broadcast', { event: 'end' }, () => { const cb = a.onEnded; stopSharing(); cb?.(); });
  const ok = await new Promise<boolean>((res) => {
    const t = setTimeout(() => res(false), 15_000);
    chan.subscribe((status) => {
      if (status === 'SUBSCRIBED') { clearTimeout(t); res(true); }
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') { clearTimeout(t); res(false); }
    });
  });
  if (!ok || active !== a) { if (active === a) stopSharing(); return false; }
  a.stopRec = record({
    emit: (e) => { a.buf.push(e); if (!a.flushT) a.flushT = setTimeout(() => flush(a), 250); },
    // egérmozgás nem kell (telefonon nincs is), görgetés és beírás ritkítva — a sávszélesség kímélésére
    sampling: { mousemove: false, scroll: 200, input: 'last' },
    inlineStylesheet: true,
    recordCanvas: false,
    collectFonts: false,
    // 2 percenként teljes kép: ha a vezető később lép be, vagy kimaradt valami, magától helyreáll
    checkoutEveryNms: 120_000,
  });
  return true;
}

export function stopSharing(): void {
  const a = active;
  if (!a) return;
  active = null;
  try { a.stopRec?.(); } catch { /* már leállt */ }
  if (a.flushT) clearTimeout(a.flushT);
  a.buf = []; a.out = [];
  void supabase.removeChannel(a.chan);
  removeOverlay('help-pointer'); removeOverlay('help-toast');
}

/** az összegyűlt események kiküldése darabolva (seq: csomag sorszáma, part/parts: darab) */
function flush(a: Active) {
  a.flushT = null;
  if (active !== a || !a.buf.length) return;
  const data = JSON.stringify(a.buf);
  a.buf = [];
  const seq = ++a.seq;
  const parts = Math.max(1, Math.ceil(data.length / CHUNK));
  for (let i = 0; i < parts; i++) a.out.push({ seq, part: i, parts, data: data.slice(i * CHUNK, (i + 1) * CHUNK) });
  if (!a.pumping) void pump(a);
}

async function pump(a: Active) {
  a.pumping = true;
  try {
    while (active === a && a.out.length) {
      // ha nagyon lemaradtunk (gyenge net), a régit eldobjuk, és teljes képet küldünk helyette
      if (a.out.length > 300) { a.out = []; a.buf = []; try { record.takeFullSnapshot(true); } catch { /* nincs felvétel */ } continue; }
      let r = 'error';
      try { r = await a.chan.send({ type: 'broadcast', event: 'rr', payload: a.out[0] }); } catch { r = 'error'; }
      if (r === 'rate limited') { await sleep(600); continue; }
      a.out.shift();
      await sleep(120); // legfeljebb ~8 üzenet/mp (a kliens korlátja 10/mp)
    }
  } finally { a.pumping = false; }
}

// ---- a vezető jelzései a munkavállaló képernyőjén (sima DOM, a React fán kívül) ----
function removeOverlay(id: string) { document.getElementById(id)?.remove(); }

function showPointer(p: any) {
  const x = Number(p?.x), y = Number(p?.y);
  if (!isFinite(x) || !isFinite(y)) return;
  removeOverlay('help-pointer');
  const el = document.createElement('div');
  el.id = 'help-pointer';
  el.style.cssText = `position:fixed;left:${x - 28}px;top:${y - 28}px;width:56px;height:56px;border-radius:50%;border:5px solid #e53935;box-shadow:0 0 0 4px rgba(229,57,53,.35);z-index:2147483000;pointer-events:none;`;
  el.animate([{ transform: 'scale(.7)', opacity: 1 }, { transform: 'scale(1.35)', opacity: .35 }], { duration: 900, iterations: Infinity, direction: 'alternate' });
  document.body.appendChild(el);
  const text = String(p?.text ?? '').trim();
  if (text) showToast(text);
  setTimeout(() => el.remove(), 8000);
}

function showToast(text: string) {
  if (!text) return;
  removeOverlay('help-toast');
  const el = document.createElement('div');
  el.id = 'help-toast';
  el.textContent = `📣 ${text}`;
  el.style.cssText = 'position:fixed;left:50%;bottom:92px;transform:translateX(-50%);max-width:92vw;background:#1e293b;color:#fff;font:700 20px/1.3 system-ui,sans-serif;padding:14px 18px;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.35);z-index:2147483001;pointer-events:none;text-align:center;';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 10_000);
}
