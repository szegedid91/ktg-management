// Kompakt, egysoros feladat-sor: sok (100+) feladatnál is átlátható telefonon.
// Bal színcsík = állapot; 1. sor kód · cím; 2. sor helyszín · emberek · anyag · fut.

import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { router } from 'expo-router';
import { C, S } from '../ui/theme';
import { ft, todayISO, hd } from '../lib/format';
import { wname, quoteLabel, isOverdue } from '../lib/tasks';
import { WorkerTask, TaskAssignee, TaskMaterial, TaskPhoto, TaskMaterialPricing, TaskQuote, Worker, Site } from '../lib/types';

export const STATUS_COLOR: Record<string, string> = {
  assigned: '#B7791F', acknowledged: '#2B6CB0', done: '#2F855A', failed: '#C53030', cancelled: '#718096',
};
/** kiosztatlan feladat: lila, hogy ne keveredjen az „elfogadásra vár” borostyánnal */
export const UNASSIGNED_COLOR = '#6B46C1';
export const STATUS_SHORT: Record<string, string> = {
  assigned: 'elfogadásra vár', acknowledged: 'folyamatban', done: 'kész', failed: 'nem sikerült', cancelled: 'visszavonva',
};

export function TaskRow({ task, assignees, materials, pricing = [], workers, sites, running, showSite = true, quotes = [], myWorkerId = null, photos = [] }: {
  task: WorkerTask; assignees: TaskAssignee[]; materials: TaskMaterial[]; pricing?: TaskMaterialPricing[];
  workers: Worker[]; sites: Site[]; running?: boolean; showSite?: boolean; quotes?: TaskQuote[]; myWorkerId?: string | null;
  /** munkafotók (előtte/utána) — csak a vezetői listák adják át */
  photos?: TaskPhoto[];
}) {
  // több emberes futó feladatnál jelöljük, ki jelentette már készre a saját részét
  const showPart = assignees.length > 1 && (task.status === 'assigned' || task.status === 'acknowledged');
  const names = assignees.map((a) => wname(workers.find((w) => w.id === a.worker_id)) + (showPart && a.done_at ? ' ✔' : ''));
  const acked = assignees.filter((a) => a.acknowledged_at).length;
  const site = sites.find((s) => s.id === task.site_id);
  const matCost = materials.reduce((s, m) => s + Number(m.amount), 0);
  const unpriced = materials.filter((m) => !pricing.some((p) => p.material_id === m.id)).length;
  // kis jelzők a vezetőnek: van-e csatolt munkafotó, illetve számlafotó az anyagköltségnél
  const photoCount = photos.filter((p) => !p.deleted_at).length;
  const invoiceCount = materials.filter((m) => !m.deleted_at && ((m.photo_paths?.length ?? 0) > 0 || !!m.photo_path)).length;
  const quote = quoteLabel(task, quotes, myWorkerId);
  const overdue = isOverdue(task, todayISO());
  const unassigned = assignees.length === 0 && (task.status === 'assigned' || task.status === 'acknowledged');
  // munkavállalói „Kész” lista: a saját részem kész, de a feladaton a többiek még dolgoznak
  const myPart = myWorkerId && task.status !== 'done' ? assignees.find((a) => a.worker_id === myWorkerId && a.done_at) : undefined;
  const color = myPart ? STATUS_COLOR.done : unassigned ? UNASSIGNED_COLOR : (STATUS_COLOR[task.status] ?? C.sub);
  const status = myPart ? 'a te részed kész' : quote ?? (unassigned ? 'kiosztatlan' : `${STATUS_SHORT[task.status]}${task.status === 'assigned' && assignees.length > 1 ? ` ${acked}/${assignees.length}` : ''}`);
  return (
    <Pressable
      onPress={() => router.push(`/task/${task.id}`)}
      style={({ pressed }) => ({
        backgroundColor: C.card, borderRadius: S.radiusSm, borderWidth: 1, borderColor: C.border,
        borderLeftWidth: 4, borderLeftColor: color, paddingVertical: 6, paddingHorizontal: S.md,
        opacity: pressed ? 0.8 : 1, gap: 1,
      })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text style={{ fontWeight: '700', fontSize: 14, color: C.text, flex: 1 }} numberOfLines={1}>
          {task.priority ? '🆘 ' : ''}{task.code ? `${task.code} · ` : ''}{task.title}
        </Text>
        {photoCount > 0 ? (
          <View accessibilityLabel={`${photoCount} munkafotó`} style={{ backgroundColor: '#2B6CB0', borderRadius: 9, paddingHorizontal: 6, paddingVertical: 1 }}>
            <Text style={{ fontSize: 11, color: '#fff', fontWeight: '800' }}>📷 {photoCount}</Text>
          </View>
        ) : null}
        {invoiceCount > 0 ? (
          <View accessibilityLabel={`${invoiceCount} számla`} style={{ backgroundColor: '#B7791F', borderRadius: 9, paddingHorizontal: 6, paddingVertical: 1 }}>
            <Text style={{ fontSize: 11, color: '#fff', fontWeight: '800' }}>🧾 {invoiceCount}</Text>
          </View>
        ) : null}
        {running ? <Text style={{ fontSize: 11, color: C.success, fontWeight: '800' }}>● fut</Text> : null}
        {!myWorkerId && task.uploaded_at ? <Text style={{ fontSize: 11, color: C.primary, fontWeight: '800' }}>📤 feltöltve</Text> : null}
        {task.due_date && task.status !== 'done' && task.status !== 'cancelled' ? (
          <Text style={{ fontSize: 11, color: overdue ? C.danger : C.sub, fontWeight: overdue ? '800' : '600' }}>
            {overdue ? '⏰ késik' : `📅 ${task.due_date.slice(5).replace('-', '.')}`}
          </Text>
        ) : null}
        <Text style={{ fontSize: 11, color: quote && !myPart ? C.primary : color, fontWeight: '700' }} numberOfLines={1}>{status}</Text>
      </View>
      <Text style={{ fontSize: 12, color: C.sub }} numberOfLines={1}>
        {showSite && site ? `📍 ${site.name} · ` : ''}👷 {names.join(', ') || (unassigned ? 'még nincs kiosztva' : '—')} · {hd(task.created_at)}{task.done_at ? ` · ${task.status === 'failed' ? (task.closed_at ? '⛔ nem sikerült · lezárva' : '⚠️ nem sikerült · nyitva') : '✔ kész'} ${hd(task.done_at)}` : myPart?.done_at ? ` · ✔ kész ${hd(myPart.done_at)}` : ''}
        {matCost > 0 ? ` · 📦 ${ft(matCost)}${unpriced ? ` (${unpriced} beárazandó)` : ''}` : ''}
      </Text>
    </Pressable>
  );
}
