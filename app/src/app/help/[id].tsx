// Élő segítség — vezetői oldal: a munkavállaló képernyője élőben (azt látjuk, amit ő a telefonján), rámutatás
// („ide koppints” — nála piros kör), rövid üzenet a képernyőjére, befejezés. Telefonon hívjátok egymást közben.
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, Platform, Pressable } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Screen, Card, Sub, Btn, Input } from '../../ui/kit';
import { C, S } from '../../ui/theme';
import { useRow, useTable } from '../../lib/hooks';
import { updateRow, getCurrentUserId } from '../../lib/repo';
import { hdt } from '../../lib/format';
import { wname } from '../../lib/tasks';
import { confirmDialog } from '../../lib/dialogs';
import { HelpSession, Worker } from '../../lib/types';
import { openViewer, Viewer } from '../../lib/helpView';

export default function HelpScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const s = useRow<HelpSession>('help_sessions', id);
  const workers = useTable<Worker>('workers');
  const w = workers.find((x) => x.id === s?.worker_id);
  const boxRef = useRef<View>(null);
  const viewer = useRef<Viewer | null>(null);
  const [meta, setMeta] = useState<{ w: number; h: number } | null>(null);
  const [status, setStatus] = useState('Kapcsolódás…');
  const [boxW, setBoxW] = useState(0);
  const [msg, setMsg] = useState('');
  const [pointMode, setPointMode] = useState(false);
  const [lastAt, setLastAt] = useState(0);
  const ended = s?.status === 'ended';
  const web = Platform.OS === 'web';

  useEffect(() => {
    if (!id || !web || ended) return;
    const el = boxRef.current as unknown as HTMLElement | null;
    if (!el) return;
    viewer.current = openViewer(id, el, { onMeta: (mw, mh) => setMeta({ w: mw, h: mh }), onStatus: setStatus, onEvent: () => setLastAt(Date.now()) });
    return () => { viewer.current?.close(); viewer.current = null; };
  }, [id, ended, web]);

  // a felvett képernyő (pl. 390×844) kicsinyítve, hogy a dobozba férjen
  const scale = meta && boxW ? Math.min(1, boxW / meta.w) : 1;
  useEffect(() => {
    if (!web) return;
    const el = boxRef.current as unknown as HTMLElement | null;
    const wrap = el?.firstElementChild as HTMLElement | null;
    if (wrap) { wrap.style.transform = `scale(${scale})`; wrap.style.transformOrigin = '0 0'; }
  }, [scale, meta, status, web]);

  const endIt = async () => {
    if (!id) return;
    if (!await confirmDialog('Élő segítség befejezése', 'A munkavállaló képernyőjének megosztása leáll nála is.', 'Befejezés')) return;
    viewer.current?.end();
    updateRow('help_sessions', id, { status: 'ended', ended_at: new Date().toISOString(), ended_by: getCurrentUserId() });
  };
  const onPoint = (e: any) => {
    const ne = e?.nativeEvent ?? {};
    const px = Number(ne.locationX ?? ne.offsetX ?? 0) / scale, py = Number(ne.locationY ?? ne.offsetY ?? 0) / scale;
    viewer.current?.point(Math.round(px), Math.round(py), msg.trim() || undefined);
    setPointMode(false);
  };

  return (
    <Screen>
      <Card>
        <Text style={{ fontWeight: '900', fontSize: 18, color: C.text }}>🆘 {w ? wname(w) : '…'}</Text>
        <Sub>{s ? `kérte: ${hdt(s.created_at)} · ${ended ? 'befejezve' : s.status === 'active' ? 'megosztás fut' : 'még nem kapcsolódott'}` : 'Betöltés…'}</Sub>
        <Sub>{ended ? 'A megosztás véget ért.' : status}{!ended && lastAt ? ` · utolsó frissítés ${new Date(lastAt).toLocaleTimeString('hu-HU')}` : ''}</Sub>
        {!web ? <Sub>Az élő kép a böngészős appban nézhető (ktg.szakify.hu).</Sub> : null}
      </Card>
      {!ended && web ? (
        <View style={{ gap: S.sm }}>
          <View style={{ flexDirection: 'row', gap: S.sm, flexWrap: 'wrap' }}>
            <Btn title={pointMode ? '👉 Koppints a képre…' : '👉 Mutatok neki'} kind={pointMode ? 'primary' : 'secondary'} small onPress={() => setPointMode((v) => !v)} />
            <Btn title="🔄 Kép újra" kind="ghost" small onPress={() => viewer.current?.rejoin()} />
            <Btn title="⛔ Befejezés" kind="danger" small onPress={() => void endIt()} />
          </View>
          <View style={{ flexDirection: 'row', gap: S.sm, alignItems: 'flex-end' }}>
            <View style={{ flex: 1 }}><Input label="Üzenet a képernyőjére" value={msg} onChangeText={setMsg} placeholder="pl. Nyomd meg a zöld Kezdi gombot" /></View>
            <Btn title="📣 Küld" small disabled={!msg.trim()} onPress={() => { viewer.current?.say(msg.trim()); setMsg(''); }} />
          </View>
          <Sub>{pointMode ? 'Koppints a képen arra a helyre, amit mutatni akarsz — nála ott piros kör jelenik meg (az üzenet szövegével, ha írtál).' : 'A kép azt mutatja, amit ő lát a telefonján. Hívd fel telefonon, és közben irányítsd.'}</Sub>
          <View
            style={{ width: '100%', height: meta ? Math.round(meta.h * scale) : 320, backgroundColor: '#111', borderRadius: S.radiusSm, overflow: 'hidden' }}
            onLayout={(e) => setBoxW(e.nativeEvent.layout.width)}
          >
            <View ref={boxRef} style={{ position: 'absolute', left: 0, top: 0, width: meta ? meta.w : '100%', height: meta ? meta.h : '100%' }} />
            {pointMode ? <Pressable style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, cursor: 'crosshair' } as any} onPress={onPoint} /> : null}
          </View>
        </View>
      ) : null}
    </Screen>
  );
}
