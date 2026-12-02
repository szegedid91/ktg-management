// Élő segítség — a munkavállaló oldalán mindig jelen lévő elem: ha van nyitott segítségkérésem, elindítja a
// képernyő-megosztást (webes app), és a képernyő alján piros sávot mutat, amiben be lehet fejezni.
// Újratöltés után is magától folytatja, amíg a kérés nyitott (legfeljebb 2 óráig).
import React, { useEffect } from 'react';
import { View, Text } from 'react-native';
import { Btn } from '../ui/kit';
import { C, S } from '../ui/theme';
import { useTable } from '../lib/hooks';
import { getCurrentUserId, updateRow } from '../lib/repo';
import { HelpSession, Profile } from '../lib/types';
import { startSharing, stopSharing, helpShareSupported } from '../lib/helpShare';

const OPEN_MS = 2 * 3600e3;

export function HelpShare() {
  const me = getCurrentUserId();
  const wid = useTable<Profile>('profiles').find((p) => p.id === me)?.worker_id ?? null;
  const sessions = useTable<HelpSession>('help_sessions');
  const mine = wid
    ? sessions.filter((s) => s.worker_id === wid && s.status !== 'ended' && Date.now() - new Date(s.created_at).getTime() < OPEN_MS)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
    : undefined;
  const id = mine?.id ?? null;
  const status = mine?.status ?? null;
  const endIt = (byMe: boolean) => {
    if (!id) return;
    stopSharing();
    updateRow('help_sessions', id, { status: 'ended', ended_at: new Date().toISOString(), ...(byMe ? { ended_by: me } : {}) });
  };
  useEffect(() => {
    if (!id || !helpShareSupported) { stopSharing(); return; }
    let cancelled = false;
    void startSharing(id, () => endIt(false)).then((ok) => {
      if (cancelled) return;
      if (ok && status === 'requested') updateRow('help_sessions', id, { status: 'active' });
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, status]);
  useEffect(() => () => stopSharing(), []);
  if (!id || !helpShareSupported) return null;
  return (
    <View style={{ position: 'fixed' as any, left: 0, right: 0, bottom: 0, zIndex: 1000, backgroundColor: C.danger, paddingHorizontal: S.md, paddingVertical: S.sm, flexDirection: 'row', alignItems: 'center', gap: S.md }}>
      <Text style={{ flex: 1, color: '#fff', fontWeight: '800', fontSize: 15 }}>
        🔴 Élő segítség: a vezető látja a képernyődet{status === 'requested' ? ' (kapcsolódás…)' : ''}
      </Text>
      <Btn title="⛔ Befejezem" kind="secondary" onPress={() => endIt(true)} />
    </View>
  );
}
