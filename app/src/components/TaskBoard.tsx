// Feladat-tábla sok feladathoz: állapot-számlálók (egyben szűrők), keresés,
// helyszín/munkavállaló szűrő, lista vagy helyszín szerinti csoportosítás,
// lapozás — telefonon is átlátható 100+ nyitott feladatnál.

import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import { Sub, Btn, Input, Picker, Segmented } from '../ui/kit';
import { C, S } from '../ui/theme';
import { useTable } from '../lib/hooks';
import { usePref, setPref } from '../lib/prefs';
import { isActiveTask, isFailedOpen, wname, openQuotes, isOverdue } from '../lib/tasks';
import { todayISO, localDateISO, addDaysISO } from '../lib/format';
import { TaskRow, STATUS_COLOR, UNASSIGNED_COLOR } from './TaskRow';
import {
  WorkerTask, TaskAssignee, TaskMaterial, TaskPhoto, TaskMaterialPricing, TaskQuote, WorkSession, Worker, Site,
} from '../lib/types';

export type BoardFilter = 'active' | 'unassigned' | 'assigned' | 'acknowledged' | 'running' | 'unpriced' | 'priority' | 'quote' | 'overdue' | 'done' | 'done_uploaded' | 'done_pending' | 'failed' | 'failed_closed' | 'all';
type Filter = BoardFilter;
const PAGE = 25;

function Chip({ label, count, color, on, onPress }: { label: string; count: number; color?: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={{
      flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999,
      backgroundColor: on ? C.primary : C.chipBg, borderWidth: color && !on ? 1 : 0, borderColor: color ?? 'transparent',
    }}>
      <Text style={{ fontSize: 12, fontWeight: '700', color: on ? '#fff' : C.text }}>{label}</Text>
      {count >= 0 ? <Text style={{ fontSize: 12, fontWeight: '800', color: on ? '#fff' : (color ?? C.sub) }}>{count}</Text> : null}
    </Pressable>
  );
}

export function TaskBoard({ tasks, includeClosed = false, initialFilter = 'active' }: { tasks: WorkerTask[]; includeClosed?: boolean; initialFilter?: BoardFilter }) {
  const assignees = useTable<TaskAssignee>('task_assignees');
  const materials = useTable<TaskMaterial>('task_materials');
  const pricing = useTable<TaskMaterialPricing>('task_material_pricing');
  const sessions = useTable<WorkSession>('work_sessions');
  const workers = useTable<Worker>('workers');
  const sites = useTable<Site>('sites');
  const quotes = useTable<TaskQuote>('task_quotes');
  const photos = useTable<TaskPhoto>('task_photos');
  const hasOpenQuote = (t: WorkerTask) => openQuotes(t.id, quotes).length > 0;

  const [filter, setFilterRaw] = useState<Filter>(initialFilter);
  const [q, setQ] = useState('');
  // ha ugyanarra a (már megnyitott) képernyőre más szűrővel érkezünk (pl. kezdőlapi csempe), a szűrő kövesse
  useEffect(() => { setFilterRaw(initialFilter); setLimit(PAGE); }, [initialFilter]);
  // állapot-szűrő választásakor a keresőszöveg törlődik: kereséskor minden állapotban keresünk, ezért
  // bent felejtett keresőszöveg mellett a szűrőgombok hatástalannak tűntek
  const setFilter = (f: Filter) => { setFilterRaw(f); setQ(''); };
  const [siteId, setSiteId] = useState<string | null>(null);
  const [workerId, setWorkerId] = useState<string | null>(null);
  // vállalkozóra szűrve az emberei pluszban hozzáadhatók (Daniel kérése): kinek mennyi van kiosztva
  const [crewIds, setCrewIds] = useState<Set<string>>(new Set());
  useEffect(() => { setCrewIds(new Set()); }, [workerId]);
  // Lista / Helyszín szerint: az utoljára használt elrendezés megmarad (készüléken, fiókonként)
  const view: 'list' | 'site' = usePref('taskboard:view') === 'site' ? 'site' : 'list';
  const setView = (v: 'list' | 'site') => setPref('taskboard:view', v);
  // időszak-szűrő: a kész / nem sikerült feladatnál a lezárás, egyébként a kiadás napja szerint (helyi nap)
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [dateOpen, setDateOpen] = useState(false);
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const dFrom = ISO.test(dateFrom.trim()) ? dateFrom.trim() : null;
  const dTo = ISO.test(dateTo.trim()) ? dateTo.trim() : null;
  // kész: a készre jelentés napja; nem sikerült: a vezetői lezárás napja (ha van), különben a jelentésé
  const taskDay = (t: WorkerTask) => localDateISO(t.status === 'done' && t.done_at ? t.done_at : t.status === 'failed' && (t.closed_at ?? t.done_at) ? (t.closed_at ?? t.done_at)! : t.created_at);
  const quick = (days: number | null) => {
    if (days === null) { setDateFrom(''); setDateTo(''); }
    else { setDateFrom(days === 0 ? todayISO() : addDaysISO(todayISO(), -days)); setDateTo(todayISO()); }
    setLimit(PAGE);
  };
  const [limit, setLimit] = useState(PAGE);

  const running = useMemo(() => new Set(sessions.filter((s) => !s.ended_at && s.task_id).map((s) => s.task_id as string)), [sessions]);
  const unpricedTaskIds = useMemo(() => new Set(materials.filter((m) => !pricing.some((p) => p.material_id === m.id)).map((m) => m.task_id)), [materials, pricing]);
  const assigneesOf = (t: WorkerTask) => assignees.filter((a) => a.task_id === t.id);

  // a chipek számai a helyszín / ember / időszak szűrővel EGYÜTT számolnak (Daniel: szűrés után is az összeset írta) —
  // csak az állapot-chip és a keresés marad ki belőle, így a szám azt mutatja, hány feladat jön a chipre koppintva
  const inBase = (t: WorkerTask) => (!siteId || t.site_id === siteId)
    && (!(dFrom || dTo) || ((d) => (!dFrom || d >= dFrom) && (!dTo || d <= dTo))(taskDay(t)));
  const selWorker = workerId ? workers.find((w) => w.id === workerId) : undefined;
  const crew = workerId ? workers.filter((w) => w.contractor_id === workerId).sort((a, b) => wname(a).localeCompare(wname(b), 'hu')) : [];
  const whoIds = workerId ? new Set<string>([workerId, ...crewIds]) : null;
  const inScope = (t: WorkerTask) => inBase(t) && (!whoIds || assigneesOf(t).some((a) => whoIds.has(a.worker_id)));
  // az állapot-chip szabálya (a lista és a számlálók ugyanezt használják)
  const statusOk = (t: WorkerTask): boolean => {
    switch (filter) {
      case 'active': return isActiveTask(t);
      case 'unassigned': return isActiveTask(t) && assigneesOf(t).length === 0;
      case 'assigned': return t.status === 'assigned' && assigneesOf(t).length > 0;
      case 'acknowledged': return t.status === 'acknowledged';
      case 'running': return running.has(t.id);
      case 'unpriced': return unpricedTaskIds.has(t.id);
      case 'priority': return isActiveTask(t) && t.priority > 0;
      case 'quote': return isActiveTask(t) && hasOpenQuote(t);
      case 'overdue': return isOverdue(t, todayISO());
      case 'done': return t.status === 'done';
      // feltöltve: a vezető jelölte, hogy az elszámolás már az ügyfél rendszerében van; feltöltetlen: kész, de még nem ment fel
      case 'done_uploaded': return t.status === 'done' && !!t.uploaded_at;
      case 'done_pending': return t.status === 'done' && !t.uploaded_at;
      case 'failed': return isFailedOpen(t);
      case 'failed_closed': return t.status === 'failed' && !!t.closed_at;
      default: return true;
    }
  };
  const FILTER_LABEL: Record<Filter, string> = { active: 'aktív', unassigned: 'kiosztatlan', assigned: 'elfogadásra váró', acknowledged: 'folyamatban lévő', running: 'futó', unpriced: 'beárazandó', priority: 'SOS', quote: 'ajánlatos', overdue: 'késő', done: 'kész', done_uploaded: 'kész · feltöltve', done_pending: 'kész · feltöltetlen', failed: 'nem sikerült (nyitva)', failed_closed: 'nem sikerült (lezárva)', all: '' };
  // kinek mennyi van kiosztva: az illetőre kiosztott feladatok a KIVÁLASZTOTT állapot-chip szerint (helyszín / időszak
  // szűrővel, az ember-szűrő nélkül) — így a szám ugyanazt mutatja, amit a lista ad, ha rákoppintasz (Daniel: 46 vs 50 zavaró volt)
  const countOf = (wid: string) => tasks.filter((t) => inBase(t) && statusOk(t) && assigneesOf(t).some((a) => a.worker_id === wid)).length;
  const scoped = tasks.filter(inScope);
  const active = scoped.filter(isActiveTask);
  const counts = {
    active: active.length,
    unassigned: active.filter((t) => assigneesOf(t).length === 0).length,
    assigned: active.filter((t) => t.status === 'assigned' && assigneesOf(t).length > 0).length,
    acknowledged: active.filter((t) => t.status === 'acknowledged').length,
    running: active.filter((t) => running.has(t.id)).length,
    unpriced: scoped.filter((t) => unpricedTaskIds.has(t.id)).length,
    priority: active.filter((t) => t.priority > 0).length,
    quote: active.filter(hasOpenQuote).length,
    overdue: active.filter((t) => isOverdue(t, todayISO())).length,
    done: scoped.filter((t) => t.status === 'done').length,
    done_uploaded: scoped.filter((t) => t.status === 'done' && !!t.uploaded_at).length,
    done_pending: scoped.filter((t) => t.status === 'done' && !t.uploaded_at).length,
    failed: scoped.filter(isFailedOpen).length,
    failed_closed: scoped.filter((t) => t.status === 'failed' && !!t.closed_at).length,
    all: scoped.length,
  };

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return tasks
      // kereséskor minden állapotban keresünk — a kész feladat kódjára is legyen találat
      .filter((t) => (needle ? true : statusOk(t)))
      .filter(inScope)
      .filter((t) => {
        if (!needle) return true;
        const names = assigneesOf(t).map((a) => wname(workers.find((w) => w.id === a.worker_id))).join(' ');
        const site = sites.find((s) => s.id === t.site_id)?.name ?? '';
        return `${t.code ?? ''} ${t.title} ${t.details ?? ''} ${names} ${site}`.toLowerCase().includes(needle);
      })
      // rögzítés dátuma szerint, a legfrissebb elöl (az SOS csak kiemelést kap, nem sorrendet)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, filter, q, siteId, workerId, crewIds, dFrom, dTo, assignees, running, unpricedTaskIds, workers, sites, quotes]);

  const row = (t: WorkerTask, showSite = true) => (
    <TaskRow key={t.id} task={t} assignees={assigneesOf(t)} materials={materials.filter((m) => m.task_id === t.id)}
      pricing={pricing} quotes={quotes} workers={workers} sites={sites} running={running.has(t.id)} showSite={showSite}
      photos={photos.filter((p) => p.task_id === t.id)} />
  );

  const shown = filtered.slice(0, limit);
  const siteName = (id: string | null) => (id ? sites.find((s) => s.id === id)?.name ?? 'Ismeretlen helyszín' : 'Helyszín nélkül');
  const groups = view === 'site'
    ? Array.from(new Set(shown.map((t) => t.site_id ?? ''))).map((sid) => ({
        sid, name: siteName(sid || null), items: shown.filter((t) => (t.site_id ?? '') === sid),
      })).sort((a, b) => a.name.localeCompare(b.name, 'hu'))
    : [];

  return (
    <View style={{ gap: S.sm }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <Chip label="Aktív" count={counts.active} on={filter === 'active'} onPress={() => { setFilter('active'); setLimit(PAGE); }} />
        {counts.unassigned > 0 ? <Chip label="📋 Kiosztatlan" count={counts.unassigned} color={UNASSIGNED_COLOR} on={filter === 'unassigned'} onPress={() => { setFilter('unassigned'); setLimit(PAGE); }} /> : null}
        <Chip label="Elfogadásra vár" count={counts.assigned} color={STATUS_COLOR.assigned} on={filter === 'assigned'} onPress={() => { setFilter('assigned'); setLimit(PAGE); }} />
        <Chip label="Folyamatban" count={counts.acknowledged} color={STATUS_COLOR.acknowledged} on={filter === 'acknowledged'} onPress={() => { setFilter('acknowledged'); setLimit(PAGE); }} />
        <Chip label="● Fut a munka" count={counts.running} color={C.success} on={filter === 'running'} onPress={() => { setFilter('running'); setLimit(PAGE); }} />
        {counts.priority > 0 ? <Chip label="🆘 SOS" count={counts.priority} color={C.danger} on={filter === 'priority'} onPress={() => { setFilter('priority'); setLimit(PAGE); }} /> : null}
        {counts.quote > 0 ? <Chip label="💬 Ajánlat" count={counts.quote} color={C.primary} on={filter === 'quote'} onPress={() => { setFilter('quote'); setLimit(PAGE); }} /> : null}
        {counts.overdue > 0 ? <Chip label="⏰ Késik" count={counts.overdue} color={C.danger} on={filter === 'overdue'} onPress={() => { setFilter('overdue'); setLimit(PAGE); }} /> : null}
        {counts.unpriced > 0 ? <Chip label="📦 Beárazandó" count={counts.unpriced} color={C.warning} on={filter === 'unpriced'} onPress={() => { setFilter('unpriced'); setLimit(PAGE); }} /> : null}
        {includeClosed ? (
          <>
            <Chip label="Kész" count={counts.done} color={STATUS_COLOR.done} on={filter === 'done'} onPress={() => { setFilter('done'); setLimit(PAGE); }} />
            {counts.done_uploaded > 0 ? <Chip label="📤 Feltöltve" count={counts.done_uploaded} color={C.primary} on={filter === 'done_uploaded'} onPress={() => { setFilter('done_uploaded'); setLimit(PAGE); }} /> : null}
            {counts.done_uploaded > 0 ? <Chip label="Kész · feltöltetlen" count={counts.done_pending} color={STATUS_COLOR.done} on={filter === 'done_pending'} onPress={() => { setFilter('done_pending'); setLimit(PAGE); }} /> : null}
            <Chip label="Nem sikerült · nyitva" count={counts.failed} color={STATUS_COLOR.failed} on={filter === 'failed'} onPress={() => { setFilter('failed'); setLimit(PAGE); }} />
            {counts.failed_closed > 0 ? <Chip label="Nem sikerült · lezárva" count={counts.failed_closed} color={STATUS_COLOR.failed} on={filter === 'failed_closed'} onPress={() => { setFilter('failed_closed'); setLimit(PAGE); }} /> : null}
            <Chip label="Mind" count={counts.all} on={filter === 'all'} onPress={() => { setFilter('all'); setLimit(PAGE); }} />
          </>
        ) : null}
      </View>

      <Input value={q} onChangeText={(v) => { setQ(v); setLimit(PAGE); }} placeholder="🔍 Keresés: kód, cím, ember, helyszín…" autoCapitalize="none" />

      <View style={{ flexDirection: 'row', gap: S.sm }}>
        <View style={{ flex: 1 }}>
          <Picker items={[...sites].sort((a, b) => a.name.localeCompare(b.name, 'hu'))} selectedId={siteId}
            getId={(s) => s.id} getLabel={(s) => s.name} onSelect={(id) => { setSiteId(id); setLimit(PAGE); }}
            placeholder="Minden helyszín" allowNull nullLabel="Minden helyszín" />
        </View>
        <View style={{ flex: 1 }}>
          <Picker items={[...workers].sort((a, b) => wname(a).localeCompare(wname(b), 'hu'))} selectedId={workerId}
            getId={(w) => w.id} getLabel={(w) => wname(w)} onSelect={(id) => { setWorkerId(id); setLimit(PAGE); }}
            placeholder="Minden ember" allowNull nullLabel="Minden ember" />
        </View>
      </View>

      {selWorker && crew.length > 0 ? (
        <View style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <Sub style={{ marginRight: 4 }}>👥 {wname(selWorker)} ({countOf(selWorker.id)}{FILTER_LABEL[filter] ? ` ${FILTER_LABEL[filter]}` : ''}) emberei:</Sub>
            {crew.map((c) => (
              <Chip key={c.id} label={wname(c)} count={countOf(c.id)} on={crewIds.has(c.id)}
                onPress={() => { setCrewIds((prev) => { const n = new Set(prev); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; }); setLimit(PAGE); }} />
            ))}
            {crew.length > 1 ? (
              <Chip label={crewIds.size === crew.length ? 'Egyik sem' : 'Mind'} count={-1} on={false}
                onPress={() => { setCrewIds(crewIds.size === crew.length ? new Set() : new Set(crew.map((c) => c.id))); setLimit(PAGE); }} />
            ) : null}
          </View>
          <Sub style={{ fontSize: 11 }}>A szám: hány {FILTER_LABEL[filter] || 'összes'} feladat van az illetőre kiosztva (a fenti chip szerint). Koppintásra az ő feladatai is bekerülnek a listába.</Sub>
        </View>
      ) : null}

      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <Sub style={{ marginRight: 4 }}>📅 Időszak:</Sub>
          <Chip label="Mind" count={-1} on={!dFrom && !dTo} onPress={() => quick(null)} />
          <Chip label="Ma" count={-1} on={!!dFrom && dFrom === todayISO() && dTo === todayISO()} onPress={() => quick(0)} />
          <Chip label="7 nap" count={-1} on={dFrom === addDaysISO(todayISO(), -7) && dTo === todayISO()} onPress={() => quick(7)} />
          <Chip label="30 nap" count={-1} on={dFrom === addDaysISO(todayISO(), -30) && dTo === todayISO()} onPress={() => quick(30)} />
          <Chip label={dateOpen ? 'Egyéni ▾' : 'Egyéni ▸'} count={-1} on={dateOpen} onPress={() => setDateOpen(!dateOpen)} />
        </View>
        {dateOpen ? (
          <View style={{ flexDirection: 'row', gap: S.sm }}>
            <View style={{ flex: 1 }}><Input label="Dátumtól (ÉÉÉÉ-HH-NN)" value={dateFrom} onChangeText={(v) => { setDateFrom(v); setLimit(PAGE); }} placeholder="2026-09-01" /></View>
            <View style={{ flex: 1 }}><Input label="Dátumig" value={dateTo} onChangeText={(v) => { setDateTo(v); setLimit(PAGE); }} placeholder="2026-09-30" /></View>
          </View>
        ) : null}
        {dFrom || dTo ? <Sub style={{ fontSize: 11 }}>Kész / nem sikerült feladatnál a lezárás napja, egyébként a kiadás napja szerint.</Sub> : null}
      </View>

      {q.trim() || siteId || workerId || dFrom || dTo ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, backgroundColor: C.chipBg, borderRadius: S.radiusSm, padding: 8 }}>
          <Text style={{ flex: 1, fontSize: 12, color: C.text }}>
            Szűkítve: {[q.trim() ? `keresés „${q.trim()}”` : '', siteId ? siteName(siteId) : '', workerId ? [wname(selWorker), ...crew.filter((c) => crewIds.has(c.id)).map(wname)].join(' + ') : '', dFrom || dTo ? `időszak ${dFrom ?? '…'} – ${dTo ?? '…'}` : ''].filter(Boolean).join(' · ')}
          </Text>
          <Btn title="✕ Szűkítés törlése" kind="ghost" small onPress={() => { setQ(''); setSiteId(null); setWorkerId(null); setCrewIds(new Set()); setDateFrom(''); setDateTo(''); setLimit(PAGE); }} />
        </View>
      ) : null}

      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Sub>{filtered.length} feladat{q.trim() ? ' · keresés minden állapotban' : ''}{filtered.length > shown.length ? ` (${shown.length} látszik)` : ''}</Sub>
        <Segmented options={[{ value: 'list', label: 'Lista' }, { value: 'site', label: 'Helyszín szerint' }]} value={view} onChange={setView} />
      </View>

      {filtered.length === 0 ? <Sub>Nincs a szűrésnek megfelelő feladat.</Sub> : null}

      {view === 'list'
        ? <View style={{ gap: 6 }}>{shown.map((t) => row(t))}</View>
        : groups.map((g) => (
            <View key={g.sid || 'none'} style={{ gap: 6 }}>
              <Text style={{ fontWeight: '800', color: C.text, marginTop: 4 }}>🏗️ {g.name} ({g.items.length})</Text>
              {g.items.map((t) => row(t, false))}
            </View>
          ))}

      {filtered.length > shown.length ? (
        <Btn title={`Több mutatása (${filtered.length - shown.length} további)`} kind="ghost" onPress={() => setLimit(limit + 50)} />
      ) : null}
    </View>
  );
}
