// Élő segítség — vezetői néző (web): a „help:<id>” csatornán érkező rrweb-eseményeket élőben lejátssza a megadott
// DOM-elembe (iframe), és a vezető jelzéseit (mutatás, üzenet, befejezés) küldi a munkavállalónak.
import { Replayer, EventType } from 'rrweb';
import type { eventWithTime } from '@rrweb/types';
import { supabase } from './supabase';

export type Viewer = { close(): void; point(x: number, y: number, text?: string): void; say(text: string): void; end(): void; rejoin(): void };

export function openViewer(id: string, root: HTMLElement, cb: { onMeta: (w: number, h: number) => void; onStatus: (s: string) => void; onEvent?: () => void }): Viewer {
  const chan = supabase.channel(`help:${id}`, { config: { broadcast: { self: false } } });
  let replayer: Replayer | null = null;
  let meta: eventWithTime | null = null;
  const packets = new Map<number, { parts: number; got: Map<number, string> }>();

  const feed = (events: eventWithTime[]) => {
    for (const e of events) {
      if (e.type === EventType.Meta) { meta = e; cb.onMeta(Number((e.data as any).width), Number((e.data as any).height)); }
      if (!replayer) {
        // az első teljes képig (Meta + FullSnapshot) nincs mit lejátszani
        if (e.type !== EventType.FullSnapshot || !meta) continue;
        root.innerHTML = '';
        replayer = new Replayer([meta, e], { root, liveMode: true, mouseTail: false, UNSAFE_replayCanvas: false, showWarning: false, speed: 1 });
        replayer.startLive(e.timestamp);
        cb.onStatus('Élő kép');
        continue;
      }
      try { replayer.addEvent(e); } catch { /* egy hibás esemény ne állítsa le a nézőt */ }
    }
    cb.onEvent?.();
  };

  chan
    .on('broadcast', { event: 'rr' }, ({ payload }: any) => {
      const seq = Number(payload?.seq), part = Number(payload?.part), parts = Number(payload?.parts);
      if (!isFinite(seq) || !isFinite(part) || !isFinite(parts)) return;
      const slot = packets.get(seq) ?? { parts, got: new Map<number, string>() };
      packets.set(seq, slot);
      slot.got.set(part, String(payload?.data ?? ''));
      if (slot.got.size >= slot.parts) {
        packets.delete(seq);
        let s = '';
        for (let i = 0; i < slot.parts; i++) s += slot.got.get(i) ?? '';
        try { feed(JSON.parse(s)); } catch { /* csonka csomag: a következő teljes kép helyreállítja */ }
      }
      for (const k of [...packets.keys()]) if (k < seq - 50) packets.delete(k);
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') { cb.onStatus('Kapcsolódva — várjuk a képet…'); void chan.send({ type: 'broadcast', event: 'join', payload: {} }); }
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') cb.onStatus('Kapcsolódási hiba — próbáld újra (Kép újra).');
    });

  return {
    close() { try { replayer?.pause(); } catch { /* már leállt */ } replayer = null; root.innerHTML = ''; void supabase.removeChannel(chan); },
    point(x, y, text) { void chan.send({ type: 'broadcast', event: 'point', payload: { x, y, text: text ?? '' } }); },
    say(text) { void chan.send({ type: 'broadcast', event: 'say', payload: { text } }); },
    end() { void chan.send({ type: 'broadcast', event: 'end', payload: {} }); },
    rejoin() { void chan.send({ type: 'broadcast', event: 'join', payload: {} }); },
  };
}
