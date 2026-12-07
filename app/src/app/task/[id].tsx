// Feladat részletei — partnernek (idő, bérköltség, anyag beárazás, számlázás,
// haszon, ajánlat elfogadása) és munkavállalónak (visszaigazolás, ajánlat,
// munkaidő, kész / nem sikerült indokkal+fotóval, anyagköltség fotóval).

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Linking, Pressable } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { Screen, Card, H2, Sub, Body, Btn, Input, KV, Divider, Badge, Empty, Picker, Check } from '../../ui/kit';
import { C, S } from '../../ui/theme';
import { useTable, useRow } from '../../lib/hooks';
import { getCurrentUserId, insertRow, updateRow, queueRpc, softDeleteRow, callRpc } from '../../lib/repo';
import { syncNow } from '../../lib/sync';
import { smartBack } from '../../lib/nav';
import { SessionEditor } from '../../components/SessionEditor';
import { TaskNotes } from '../../components/TaskNotes';
import { openDirections } from '../../lib/maps';
import { ft, hd, hdt, parseAmount } from '../../lib/format';
import { notify, confirmDialog, chooseDialog } from '../../lib/dialogs';
import { pickPhoto, pickPhotos, uploadTaskPhoto, taskPhotoUrl, removeStoragePaths, rotateTaskPhoto, PickedPhoto } from '../../lib/photo';
import { PhotoThumbs } from '../../components/PhotoThumbs';
import { supabase } from '../../lib/supabase';
import { downloadExport } from '../../lib/exportfile';
import { ItemCode, itemCodeLabel, TaskEvent } from '../../lib/types';
import {
  TASK_STATUS_LABEL, taskTiming, taskWageCost, materialTotals, taskProfit, fmtHours, isActiveTask, isOpenForWorker, wname, taskWageShares,
  quotesOf, myQuote, openQuotes, QUOTE_STATUS_LABEL, QUOTE_STATUS_COLOR,
} from '../../lib/tasks';
import {
  WorkerTask, TaskAssignee, TaskMaterial, TaskMaterialPricing, TaskFinance, TaskQuote, WorkSession, Worker, Site, Profile, Attendance, TaskSubtask, TaskNote, AppSettings, TaskPhoto, SiteContact,
} from '../../lib/types';
import { isOverdue, sessionHours, billingDefaults, taskListItems, parseHours, startedHours, pendingOthersAfterDone } from '../../lib/tasks';
import { ContactLine } from '../../components/SiteContacts';
import { todayISO } from '../../lib/format';
import { sectionState, ViewSectionKey } from '../../lib/taskViews';
import { useTaskViews } from '../../lib/taskViewState';
import { TaskViewPicker } from '../../components/TaskViewPicker';
import { UnitPicker } from '../../components/UnitPicker';
import { uncoveredAmount } from '../../lib/moneyText';

/** Összecsukható kártya: a fejlécben egysoros összefoglaló, a részletek koppintásra. */
/** plain: mindig nyitva, összecsukó nyíl és összegzés nélkül (munkavállalói, egyszerű nézet) */
/** viewKey: a sablon nézet jele — ha változik (másik nézet, átállított sablon), a szakasz a sablon szerinti állapotba áll */
/** inline: nem külön kártya, hanem egy kártyán belüli összecsukható rész (nyitva az összegzés nem látszik) */
function Section({ title, summary, defaultOpen = false, accent, plain, openSignal, viewKey, inline, children }: {
  title: string; summary?: string; defaultOpen?: boolean; accent?: boolean; plain?: boolean; openSignal?: number; viewKey?: string; inline?: boolean; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  // a műveletsáv gombja kinyitja a szakaszt (a jel számlálója változik)
  useEffect(() => { if (openSignal) setOpen(true); }, [openSignal]);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    setOpen(defaultOpen);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey]);
  if (plain) {
    return (
      <Card style={accent ? { borderColor: C.primary } : undefined}>
        <Text style={{ fontWeight: '800', fontSize: 16, color: C.text }}>{title}</Text>
        {children}
      </Card>
    );
  }
  const head = (
    <Pressable onPress={() => setOpen(!open)} style={{ flexDirection: 'row', alignItems: 'center', gap: S.sm }}>
      <Text style={{ fontWeight: '800', fontSize: inline ? 14 : 15, color: C.text }}>{title}</Text>
      <Text style={{ flex: 1, color: C.sub, fontSize: 13, textAlign: 'right' }} numberOfLines={1}>{inline && open ? '' : summary ?? ''}</Text>
      <Text style={{ color: C.sub, fontSize: 16 }}>{open ? '▾' : '▸'}</Text>
    </Pressable>
  );
  if (inline) return <View style={{ gap: 6 }}>{head}{open ? children : null}</View>;
  return (
    <Card style={accent ? { borderColor: C.primary } : undefined}>
      {head}
      {open ? children : null}
    </Card>
  );
}

/** Számmező nagy − / + gombokkal (telefonon könnyebb, mint gépelni); a mezőbe írni is lehet */
function NumStep({ label, value, onChange, step = 1, unit }: { label?: string; value: string; onChange: (v: string) => void; step?: number; unit: string }) {
  const n = parseHours(value);
  const fmt = (x: number) => String(Math.round(x * 100) / 100).replace('.', ',');
  return (
    <View style={{ gap: 4 }}>
      {label ? <Sub style={{ fontWeight: '700' }}>{label}</Sub> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: S.sm }}>
        <View style={{ width: 56 }}><Btn title="−" kind="secondary" onPress={() => onChange(fmt(Math.max(0, n - step)))} /></View>
        <View style={{ flex: 1 }}><Input value={value} onChangeText={onChange} keyboardType="numeric" placeholder="0" /></View>
        <Body style={{ minWidth: 62 }}>{unit}</Body>
        <View style={{ width: 56 }}><Btn title="+" kind="secondary" onPress={() => onChange(fmt(n + step))} /></View>
      </View>
    </View>
  );
}

// részfeladatok: egyelőre kikapcsolva a felületen (az adatmodell megmarad)
const SUBTASKS_ENABLED = false;

/** e fölött a munkavállalónak kötelező a számla fotója az anyagköltséghez */
const INVOICE_PHOTO_LIMIT = 100000;

const STATUS_COLOR: Record<string, string> = {
  assigned: '#B7791F', acknowledged: '#2B6CB0', done: '#2F855A', failed: '#C53030', cancelled: '#718096',
};

const hm = (ts: string) => new Date(ts).toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' });

export default function TaskDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const task = useRow<WorkerTask>('worker_tasks', id);
  const allTasks = useTable<WorkerTask>('worker_tasks');
  const assigneesAll = useTable<TaskAssignee>('task_assignees', true).filter((a) => a.task_id === id);
  const assignees = assigneesAll.filter((a) => !a.deleted_at);
  const workers = useTable<Worker>('workers');
  const workPhotos = useTable<TaskPhoto>('task_photos').filter((p) => p.task_id === id);
  const allSiteContacts = useTable<SiteContact>('site_contacts');
  const sites = useTable<Site>('sites');
  const profiles = useTable<Profile>('profiles');
  const allSessions = useTable<WorkSession>('work_sessions');
  const sessions = allSessions.filter((s) => s.task_id === id);
  // folyamat-idővonal: szerveroldali esemény-napló (csak vezetőnek szinkronizálódik)
  const events = useTable<TaskEvent>('task_events').filter((e) => e.task_id === id);
  const materials = useTable<TaskMaterial>('task_materials').filter((m) => m.task_id === id);
  const itemCodes = useTable<ItemCode>('item_codes').sort((a, b) => a.position - b.position || a.code.localeCompare(b.code));
  // csak-partner táblák: munkavállalónál üresek
  const pricing = useTable<TaskMaterialPricing>('task_material_pricing');
  const finance = useTable<TaskFinance>('task_finance').find((f) => f.task_id === id);
  const allQuotes = useTable<TaskQuote>('task_quotes');
  const subtasks = useTable<TaskSubtask>('task_subtasks').filter((s) => s.task_id === id).sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at));
  const [newSub, setNewSub] = useState('');
  // feladat adatainak szerkesztése (vezető) egy űrlapon: cím, kód, részletek, helyszín, cikktörzs, határidő, kiosztás
  const [edit, setEdit] = useState<{ title: string; code: string; details: string; site_id: string | null; sos: boolean; due: string; item_code_id: string | null } | null>(null);
  // a műveletsáv gombjai kinyitják a megfelelő szakaszt
  const [openSig, setOpenSig] = useState({ time: 0, mat: 0 });
  // utólagos rögzítés (a munka már megtörtént): munkaidő felvitele, készre állítás
  const taskNotes = useTable<TaskNote>('task_notes').filter((n) => n.task_id === id);
  const noteCount = taskNotes.length;
  const appSettings = useTable<AppSettings>('app_settings')[0] ?? null;
  const [retroOpen, setRetroOpen] = useState(false);
  const [retroWorker, setRetroWorker] = useState<string | null>(null);
  const [retroDate, setRetroDate] = useState(todayISO());
  const [retroStart, setRetroStart] = useState('07:00');
  const [retroEnd, setRetroEnd] = useState('15:00');
  const [assignQ, setAssignQ] = useState('');
  const assignable = workers.filter((w) => !!w.approved_at && !w.contractor_id).sort((x, y) => x.name.localeCompare(y.name, 'hu'));
  const toggleAssignee = async (w: Worker) => {
    if (!task) return;
    const row = assigneesAll.find((a) => a.worker_id === w.id);
    if (row && !row.deleted_at) {
      if (row.acknowledged_at) {
        const ok = await confirmDialog('Már elfogadta a feladatot',
          `${wname(w)} már elfogadta ezt a feladatot${task.quote_accepted_at ? ' (elfogadott ajánlattal)' : ''}. Ha leveszed, értesítést kap; a rögzített munkaideje és bére megmarad.

Biztosan leveszed?`, 'Levétel', true);
        if (!ok) return;
      }
      softDeleteRow('task_assignees', row.id);
      return;
    }
    // volt már ilyen kiosztás (levették): a régi sort állítjuk vissza — új sor beszúrása az egyediséget sértené
    if (row) updateRow('task_assignees', row.id, { deleted_at: null, acknowledged_at: null, done_at: null });
    else insertRow('task_assignees', { task_id: task.id, worker_id: w.id });
  };
  const [subBusy, setSubBusy] = useState<string | null>(null);
  const [ocrBusy, setOcrBusy] = useState(false);
  // vállalkozó: a feladat szétosztása az emberei között (null = a szerveren lévő állapot)
  const [distWho, setDistWho] = useState<Set<string> | null>(null);
  const [distBusy, setDistBusy] = useState(false);
  const me = getCurrentUserId();
  const myProfile = profiles.find((p) => p.id === me);
  const myWorkerId = myProfile?.worker_id ?? null;
  const isWorker = !!myWorkerId;
  // sablon nézet (csak vezetőnek): melyik szakasz legyen nyitva / csukva / rejtve; a munkavállaló nézete változatlan
  const { active: taskView } = useTaskViews();
  const vs = (key: ViewSectionKey, autoOpen: boolean) => sectionState(isWorker ? null : taskView, key, autoOpen);

  // percenként frissülő „most” a futó munkaidőhöz
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const assigneeWorkers = useMemo(
    () => assignees.map((a) => workers.find((w) => w.id === a.worker_id)).filter(Boolean) as Worker[],
    [assignees, workers],
  );
  const timing = useMemo(() => (task ? taskTiming(task, sessions, now) : null), [task, sessions, now]);
  // bérköltség: a ténylegesen könyvelt bér-sorok (munkaidőből / elfogadott
  // ajánlatból, a szerver számolja) + a még futó munkamenetek előnézete
  // a nap bér-sorának a feladatra eső része (párhuzamos feladatoknál időarányosan)
  const allAttendance = useTable<Attendance>('attendance');
  const wageShares = useMemo(() => taskWageShares(id, allAttendance, allSessions, allTasks), [id, allAttendance, allSessions, allTasks]);
  const wageBooked = useMemo(() => wageShares.reduce((s, x) => s + x.amount, 0), [wageShares]);
  // a futó menet előnézete = költség(minden menet) − költség(lezárt menetek): így a napi díj nem duplázódik,
  // és a futó órák a nap már könyvelt óráival együtt kerekednek
  const wage = useMemo(() => {
    if (!task) return null;
    const open = sessions.filter((s) => !s.ended_at);
    if (open.length === 0) return { total: 0, parts: [] as { worker: Worker; basis: string; amount: number; hours: number }[] };
    const all = taskWageCost(task, assigneeWorkers, sessions, appSettings, now);
    const closed = taskWageCost(task, assigneeWorkers, sessions.filter((s) => !!s.ended_at), appSettings, now);
    const parts = all.parts.map((p) => {
      const c = closed.parts.find((x) => x.worker.id === p.worker.id);
      return { ...p, amount: Math.max(0, p.amount - (c?.amount ?? 0)), hours: Math.max(0, p.hours - (c?.hours ?? 0)) };
    }).filter((p) => open.some((s) => s.worker_id === p.worker.id));
    return { total: parts.reduce((s, p) => s + p.amount, 0), parts };
  }, [task, assigneeWorkers, sessions, appSettings, now]);
  const wageTotal = task?.quote_accepted_at && task.quote_amount != null ? Number(task.quote_amount) : wageBooked + (wage?.total ?? 0);
  const mat = useMemo(() => materialTotals(materials, pricing), [materials, pricing]);
  const profit = task && wage ? taskProfit(finance?.invoice_net, wageTotal, materials, pricing) : null;

  // űrlap-állapotok
  const [invoiceStr, setInvoiceStr] = useState<string | null>(null);
  const [resaleDraft, setResaleDraft] = useState<Record<string, string>>({});
  const [quoteAmount, setQuoteAmount] = useState('');
  const [quoteNote, setQuoteNote] = useState('');
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [rejectFor, setRejectFor] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [requestWorker, setRequestWorker] = useState<string | null>(null);
  const [failOpen, setFailOpen] = useState(false);
  const [failReason, setFailReason] = useState('');
  const [failPhotos, setFailPhotos] = useState<PickedPhoto[]>([]);
  const [matOpen, setMatOpen] = useState(false);
  // munkafotó-feltöltés folyamatban (a hookoknak a korai visszatérések ELŐTT kell állniuk)
  const [photoBusy, setPhotoBusy] = useState<'before' | 'after' | null>(null);
  // munkavállaló: saját tétel összegének / megjegyzésének szerkesztése
  const [matEdit, setMatEdit] = useState<{ id: string; amount: string; note: string; reason: string; qty: string; unit: string } | null>(null);
  const [matAmount, setMatAmount] = useState('');
  const [matNote, setMatNote] = useState('');
  const [matReason, setMatReason] = useState('');
  const [matQty, setMatQty] = useState('');
  const [matUnit, setMatUnit] = useState('');
  // mennyiség: üres = 1; egység: üres = db
  const qtyOf = (v: string) => { const n = parseAmount(v); return n > 0 ? n : null; };
  const qtyLabel = (m: TaskMaterial) => `${m.quantity != null ? String(Number(m.quantity)).replace('.', ',') : '1'} ${m.unit?.trim() || 'db'}`;
  // készre jelentés: a megerősítő kártya a „miért tartott ennyi ideig?” mezővel (nem kötelező)
  const [doneAsk, setDoneAsk] = useState(false);
  const [doneNote, setDoneNote] = useState('');
  // elszámolás az ügyfél felé a készre jelentéskor: emberenként munkaóra + kiszállás (a mért időből előtöltve,
  // javítható); ha a feladat több külön munkát sorol fel, a saját időt tételenként kell megadni
  const [bill, setBill] = useState<Record<string, { hours: string; callouts: string }>>({});
  const [itemHours, setItemHours] = useState<Record<number, string>>({});
  const [otherHours, setOtherHours] = useState('');
  // vezető: a jóváhagyott számok javítása
  const [billEdit, setBillEdit] = useState<{ id: string; hours: string; callouts: string } | null>(null);
  const [matPhotos, setMatPhotos] = useState<PickedPhoto[]>([]);
  const [busy, setBusy] = useState(false);
  const [xlsBusy, setXlsBusy] = useState(false);

  if (!task) return <Screen><Empty text={isWorker ? 'Ez a feladat már nem elérhető (törölték, lezárták vagy levettek róla).' : 'Feladat nem található (szinkronizálás folyamatban?)'} /></Screen>;

  const site = sites.find((s) => s.id === task.site_id);
  // a helyszín elérhetőségei (a munkavállalóhoz csak a neki szántak jutnak el)
  const siteContacts = allSiteContacts.filter((c) => c.site_id === task.site_id)
    .sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at));
  const creator = profiles.find((p) => p.id === task.created_by)?.display_name ?? '?';
  const workerName = (wid: string) => wname(workers.find((w) => w.id === wid));
  const myAssignment = assignees.find((a) => a.worker_id === myWorkerId);
  const openSession = sessions.find((s) => !s.ended_at && s.worker_id === myWorkerId);
  // a munkavállalónak a „nem sikerült” feladat is nyitott: folytathatja és készre jelentheti
  const active = isWorker ? isOpenForWorker(task) && !myAssignment?.done_at : isActiveTask(task);
  // több emberes feladat: ki jelentette már készre a saját részét
  const doneCount = assignees.filter((a) => a.done_at).length;
  const partlyDone = isActiveTask(task) && assignees.length > 1 && doneCount > 0 && doneCount < assignees.length;
  // a vezető lezárt (kész / nem sikerült) feladathoz is rögzíthet utólag anyagköltséget, munkaidőt és fotót
  // sablon nézet „szerkesztés nélkül”: a vezető csak megtekint — nincs műveletsáv, szerkesztés, törlés, rögzítés
  const readOnly = !isWorker && !taskView.editable;
  const partnerEdit = !isWorker && task.status !== 'cancelled' && !readOnly;
  /** vezetői műveletek a nyitott feladaton (ajánlat elfogadása, szerkesztés, visszavonás…) */
  const canAct = active && !readOnly;
  // ajánlatok: a napló sorai; munkavállalónál a saját legutóbbi sora számít
  const quoteLog = quotesOf(task.id, allQuotes);
  const mine = myQuote(task.id, myWorkerId, allQuotes);
  const isQuoteTask = task.quote_requested || quoteLog.length > 0;
  // ajánlatkérésnél a munkavállaló nem „fogadja el” a feladatot: ajánlatot ad vagy nem vállalja
  const quoteOpenForMe = !!mine && (mine.status === 'requested' || mine.status === 'submitted');
  // a munkavállaló csak visszaigazolás után indíthat munkát / rögzíthet anyagot
  const acked = !!myAssignment?.acknowledged_at && !quoteOpenForMe;
  // késznek csak akkor jelölhető, ha a munkavállaló el is kezdte (van munkaideje rajta)
  // (a vállalkozó emberei is számítanak — lásd lentebb a crew után)
  const nowISO = () => new Date().toISOString();

  const openPhoto = async (path: string) => {
    const url = await taskPhotoUrl(path);
    if (url) void Linking.openURL(url);
    else notify('Hiba', 'A fotó megnyitásához internet kell.');
  };

  // ---------- munkavállalói műveletek ----------
  const acknowledge = () => {
    if (!myAssignment) return;
    const othersPending = assignees.some((a) => a.id !== myAssignment.id && !a.acknowledged_at);
    queueRpc('worker_task_action', { p_id: task.id, p_action: 'acknowledge' }, [
      { table: 'task_assignees', id: myAssignment.id, patch: { acknowledged_at: nowISO() } },
      ...(othersPending || task.status !== 'assigned' ? [] : [{ table: 'worker_tasks' as const, id: task.id, patch: { status: 'acknowledged', acknowledged_at: nowISO() } }]),
    ]);
    notify('Feladat elfogadva ✅', 'Mostantól indíthatod rajta a munkaidőt.');
  };

  const sendQuote = () => {
    const amount = parseAmount(quoteAmount);
    if (amount <= 0) { notify('Hiba', 'Adj meg ajánlati összeget.'); return; }
    queueRpc('worker_task_action', { p_id: task.id, p_action: 'quote', p_amount: amount, p_reason: quoteNote.trim() || null },
      mine ? [{ table: 'task_quotes', id: mine.id, patch: { amount, note: quoteNote.trim() || null, submitted_at: nowISO(), status: 'submitted' } }] : []);
    setQuoteAmount(''); setQuoteNote('');
    notify('Ajánlat elküldve 💬', 'Visszaigazolásra vár — ha elfogadják, értesítést kapsz, és a feladat a folyamatban lévők közé kerül.');
  };
  const declineQuote = async () => {
    if (!mine) return;
    if (!await confirmDialog('Nem vállalom', 'Jelezzük a vezetőknek, hogy nem vállalod ezt a munkát. A feladat lekerül a listádról.', 'Nem vállalom', true)) return;
    queueRpc('worker_task_action', { p_id: task.id, p_action: 'decline_quote', p_reason: declineReason.trim() || null }, [
      { table: 'task_quotes', id: mine.id, patch: { status: 'declined', decided_at: nowISO(), decision_note: declineReason.trim() || null } },
      ...(myAssignment ? [{ table: 'task_assignees' as const, id: myAssignment.id, patch: { deleted_at: nowISO() } }] : []),
    ]);
    setDeclineOpen(false);
    smartBack();
  };

  // vállalkozó: az embereit is elindíthatja / leállíthatja ezen a feladaton
  const crew = workers.filter((w) => w.contractor_id === myWorkerId);
  // késznek csak akkor jelölhető, ha el is kezdték: a saját vagy (vállalkozónál) az emberei munkaideje
  const startedByMe = sessions.some((s) => s.worker_id === myWorkerId || crew.some((c) => c.id === s.worker_id));
  // szétosztás: kik vannak most ráosztva az embereim közül, és a mentés
  const crewAssigned = new Set(assignees.filter((a) => crew.some((c) => c.id === a.worker_id)).map((a) => a.worker_id));
  const distSel = distWho ?? crewAssigned;
  const distDirty = distWho !== null && (distWho.size !== crewAssigned.size || [...distWho].some((id) => !crewAssigned.has(id)));
  // szétosztás az embereimre — a saját részem készre jelentése után is (amíg a feladat nyitva van)
  const distributionBlock = crew.length > 0 ? (
    <View style={{ gap: 2 }}>
      <Sub style={{ fontWeight: '700' }}>👥 Kire osztod az embereid közül?</Sub>
      <Sub>Akit bejelölsz, megkapja a feladatot: visszaigazolja, dolgozik rajta és le is zárhatja. Ha a kiosztott embereid mind készre jelentik, a feladat kész — neked nem kell külön készre jelentened.</Sub>
      {crew.map((c) => {
        const row = assignees.find((a) => a.worker_id === c.id);
        return (
          <Check key={c.id} checked={distSel.has(c.id)}
            onToggle={() => setDistWho((prev) => { const n = new Set(prev ?? crewAssigned); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })}
            label={`${c.name}${row ? (row.done_at ? ' ✔ kész' : row.acknowledged_at ? ' ✓' : ' ⏳ visszaigazolásra vár') : ''}`} />
        );
      })}
      {distDirty ? <Btn title={distBusy ? 'Mentés…' : 'Szétosztás mentése'} small disabled={distBusy} onPress={() => void saveDistribution()} /> : null}
    </View>
  ) : null;
  const saveDistribution = async () => {
    setDistBusy(true);
    try {
      await callRpc('contractor_assign_task', { p_task: task.id, p_workers: [...distSel] });
      await syncNow();
      setDistWho(null);
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      notify('Nem sikerült', /Failed to fetch|NetworkError|Load failed/i.test(msg) ? 'A szétosztáshoz internet kell — próbáld újra, ha van térerő.' : msg);
    } finally { setDistBusy(false); }
  };
  // Egy helyszínen több feladat is futhat egyszerre; MÁSIK munkaterületen futó munkaidőt viszont
  // itt lezárjuk és ide váltunk (különben a szerver elutasítja az indítást).
  const elsewhere = (ids: (string | null)[]) => allSessions.filter((s) => !s.ended_at && !s.deleted_at && s.task_id !== task.id && (s.site_id ?? null) !== (task.site_id ?? null) && ids.includes(s.worker_id));
  // indítás: alapból én (vállalkozónál személyenkénti gombbal az emberei is)
  // Daniel szabálya (2026-12-03): mindenki a saját munkaidejét indítja és állítja le — a vállalkozó az embereiét nem
  const startWork = async () => {
    const ids = [myWorkerId!];
    const other = elsewhere(ids);
    if (other.length) {
      const t0 = other[0].task_id ? allTasks.find((x) => x.id === other[0].task_id) : undefined;
      const where = t0 ? `${t0.code ? `${t0.code} · ` : ''}${t0.title}`.slice(0, 80) : (sites.find((x) => x.id === other[0].site_id)?.name ?? 'másik helyen');
      if (!await confirmDialog('Átváltasz erre a feladatra?', `Most itt fut a munkaidő: ${where}\n\nEz másik munkaterületen van. Ha átváltasz, az ott most lezárul, és itt indul tovább.`, 'Átváltok')) return;
    }
    const t = nowISO();
    other.forEach((s) => updateRow('work_sessions', s.id, { ended_at: t }));
    for (const id of ids) {
      if (sessions.some((s) => s.worker_id === id && !s.ended_at)) continue;
      insertRow('work_sessions', { worker_id: id, task_id: task.id, site_id: task.site_id, started_at: t, ended_at: null, note: null });
    }
  };
  // leállítás: mindenki (alap), vagy csak a megadott emberek
  const stopWork = () => {
    if (openSession) updateRow('work_sessions', openSession.id, { ended_at: nowISO() });
  };

  // több emberes feladat: csak a saját részem lesz kész; a feladat akkor, ha mindenki kész. Vállalkozónál
  // a fiók nélküli embereié is (ők maguk nem tudják jelenteni) — akinek van saját fiókja, az maga jelenti
  const doneMineIds = () => new Set<string>([myWorkerId!, ...crew.filter((c) => !profiles.some((p) => p.worker_id === c.id)).map((c) => c.id)]);
  // Daniel szabálya: ha a vállalkozó kiosztotta a feladatot az embereinek, az ő saját sora nem tartja nyitva —
  // amikor az emberei készre jelentették, a feladat kész (a vállalkozó része a kiosztással kész, óra nélkül)
  const myBossId = workers.find((w) => w.id === myWorkerId)?.contractor_id ?? null;
  const doneOthers = () => pendingOthersAfterDone(assignees, doneMineIds(), myBossId);
  // ---- elszámolás az ügyfél felé (a bért NEM érinti: az a mért munkaidőből számolódik) ----
  const listItems = taskListItems(task.title, task.details);
  const donePeople = () => { const mine = doneMineIds(); return assignees.filter((a) => mine.has(a.worker_id) && !a.done_at); };
  const openDone = () => {
    const b: Record<string, { hours: string; callouts: string }> = {};
    for (const a of donePeople()) {
      const d = billingDefaults(task.id, a.worker_id, allSessions);
      b[a.worker_id] = { hours: String(d.hours), callouts: String(d.callouts) };
    }
    setBill(b); setItemHours({}); setOtherHours(''); setDoneAsk(true);
  };
  const closeDone = () => { setDoneAsk(false); setDoneNote(''); };
  // tételes bontás csak a saját időmre (az embereimnél fejenként egy összeg)
  const itemsMode = listItems.length > 0;
  const myItems = itemsMode
    ? [...listItems.map((label, i) => ({ label, hours: parseHours(itemHours[i] ?? '') })), { label: 'Egyéb munka', hours: parseHours(otherHours) }].filter((x) => x.hours > 0)
    : [];
  const itemsSum = myItems.reduce((a, x) => a + x.hours, 0);
  const billOf = (wid: string) => ({
    hours: itemsMode && wid === myWorkerId ? startedHours(itemsSum) : startedHours(parseHours(bill[wid]?.hours ?? '')),
    callouts: Math.min(99, Math.round(parseHours(bill[wid]?.callouts ?? ''))),
  });
  // 4 óránál hosszabb munkánál kötelező a részletes leírás (a mért vagy a megadott idő alapján)
  const longWork = () => donePeople().some((a) => billOf(a.worker_id).hours > 4 || billingDefaults(task.id, a.worker_id, allSessions).actual > 4);
  const hoursText = (h: number) => `${String(Math.round(h * 100) / 100).replace('.', ',')} óra`;
  const billText = (a: TaskAssignee) => `${hoursText(Number(a.bill_hours ?? 0))} · ${Number(a.bill_callouts ?? 0)} kiszállás`;

  const markDone = async () => {
    if (busy) return;
    const mineIds = doneMineIds();
    const others = doneOthers();
    const people = donePeople();
    const note = doneNote.trim() || null;
    if (itemsMode && itemsSum <= 0) { notify('Hiányzik az idő', 'Írd be, melyik munka mennyi ideig tartott (elég azoknál, amiket te csináltál).'); return; }
    if (myWorkerId && people.some((a) => a.worker_id === myWorkerId) && billOf(myWorkerId).hours <= 0) { notify('Hiányzik a munkaóra', 'Add meg, hány órát dolgoztál ezen a feladaton.'); return; }
    if (longWork() && (note ?? '').length < 20) {
      notify('Részletes leírás kell', '4 óránál hosszabb munkánál írd le részletesen: mit csináltál pontosan, és miért tartott ennyi ideig.');
      return;
    }
    // összeg a leírásban vagy a saját megjegyzésben, amit a rögzített anyagköltség nem fed le: rákérdezünk, mielőtt kész lesz
    {
      const mineMats = materials.filter((m) => m.worker_id && mineIds.has(m.worker_id)).map((m) => Number(m.amount));
      const fromNote = uncoveredAmount([note], mineMats);
      const amount = fromNote ?? uncoveredAmount(taskNotes.filter((n) => n.created_by === me).map((n) => n.body), mineMats);
      if (amount != null && await confirmDialog('Anyagköltség hiányzik?',
        `${fromNote != null ? 'A leírásban' : 'A megjegyzésedben'} összeg szerepel (${ft(amount)}), ${mineMats.length ? 'ami nincs a rögzített anyagköltségeid között' : 'de anyagköltséget nem rögzítettél ehhez a feladathoz'}. Ha te vetted az anyagot, előbb rögzítsd — csak úgy kerül be az elszámolásba.`,
        '📦 Anyagköltséget rögzítek', false, 'Nem költség — kész')) {
        setDoneAsk(false); setMatOpen(true); setOpenSig((x) => ({ ...x, mat: x.mat + 1 }));
        if (!matAmount) setMatAmount(String(amount));
        return;
      }
    }
    // csak a saját munkaidőm áll le (az embereim a sajátjukat maguk kezelik)
    if (openSession) updateRow('work_sessions', openSession.id, { ended_at: nowISO() });
    const t = nowISO();
    const parts = people.map((a) => ({
      worker_id: a.worker_id, ...billOf(a.worker_id),
      ...(itemsMode && a.worker_id === myWorkerId ? { items: myItems } : {}),
    }));
    queueRpc('worker_task_action', { p_id: task.id, p_action: 'done', p_reason: note, p_parts: parts }, [
      ...people.map((a) => {
        const p = parts.find((x) => x.worker_id === a.worker_id)!;
        return { table: 'task_assignees' as const, id: a.id, patch: { done_at: t, done_note: note, bill_hours: p.hours, bill_callouts: p.callouts, bill_items: (p as any).items ?? null, bill_confirmed_at: t } };
      }),
      // a vállalkozóm sora is késznek számít, ha már csak az tartaná nyitva a feladatot (lásd pendingOthersAfterDone)
      ...(others.length ? [] : assignees.filter((a) => a.worker_id === myBossId && !a.done_at).map((a) => ({ table: 'task_assignees' as const, id: a.id, patch: { done_at: t } }))),
      ...(others.length ? [] : [{ table: 'worker_tasks' as const, id: task.id, patch: { status: 'done', done_at: t } }]),
    ]);
    closeDone();
    if (others.length) { notify('A te részed kész ✔', 'A feladat akkor zárul le, ha mindenki készre jelentette.'); smartBack(); }
  };
  // vezető: a jóváhagyott (vagy még ki nem töltött) elszámolási számok javítása
  const saveBillEdit = () => {
    if (!billEdit) return;
    updateRow('task_assignees', billEdit.id, { bill_hours: startedHours(parseHours(billEdit.hours)), bill_callouts: Math.min(99, Math.round(parseHours(billEdit.callouts))) });
    setBillEdit(null);
  };

  const submitFail = async () => {
    if (failReason.trim().length < 3) { notify('Kötelező indoklás', 'Írd le, miért nem tudtad megcsinálni a feladatot.'); return; }
    setBusy(true);
    const paths: string[] = [];
    let fails = 0;
    for (const ph of failPhotos) {
      try { paths.push(await uploadTaskPhoto(ph.base64, `${task.id}/fail`)); } catch { fails++; }
    }
    if (fails) notify('Fotó', `${fails} fotót nem sikerült feltölteni (internet?) — az indoklás nélkülük megy.`);
    setBusy(false);
    if (openSession) stopWork();
    const prevPaths = task.fail_photo_paths?.length ? task.fail_photo_paths : task.fail_photo_path ? [task.fail_photo_path] : [];
    queueRpc('worker_task_action', { p_id: task.id, p_action: 'fail', p_reason: failReason.trim(), p_photo_paths: paths }, [
      { table: 'worker_tasks', id: task.id, patch: { status: 'failed', done_at: nowISO(), fail_reason: failReason.trim(), fail_photo_path: paths[0] ?? task.fail_photo_path ?? null, fail_photo_paths: [...prevPaths, ...paths] } },
    ]);
    // az űrlap ürül: ismételt jelentésnél ne menjenek fel újra ugyanazok a fotók
    setFailOpen(false); setFailReason(''); setFailPhotos([]);
  };

  const submitMaterial = async () => {
    const amount = parseAmount(matAmount);
    if (amount <= 0) { notify('Hiba', 'Adj meg összeget.'); return; }
    if (isWorker && amount > INVOICE_PHOTO_LIMIT && matPhotos.length === 0) { notify('Számla fotó kell', '100 000 Ft feletti anyagköltséghez kötelező a számla fotója.'); return; }
    setBusy(true);
    try {
      const paths: string[] = [];
      for (const ph of matPhotos) paths.push(await uploadTaskPhoto(ph.base64, `${task.id}/material`));
      insertRow('task_materials', { task_id: task.id, worker_id: isWorker ? myWorkerId : (retroWorker ?? assignees[0]?.worker_id ?? null), amount, note: matNote.trim() || null, reason: matReason.trim() || null, quantity: qtyOf(matQty), unit: matUnit.trim() || null, photo_path: paths[0] ?? null, photo_paths: paths });
      setMatOpen(false); setMatAmount(''); setMatNote(''); setMatReason(''); setMatQty(''); setMatUnit(''); setMatPhotos([]);
      notify('Anyagköltség rögzítve 📦', `${ft(amount)}${paths.length ? ` · ${paths.length} fotóval` : ''}.`);
    } catch {
      notify('Hiba', 'A fotó feltöltéséhez internet kell — próbáld újra kapcsolattal.');
    } finally {
      setBusy(false);
    }
  };

  // ---------- partneri műveletek ----------
  const retroLocal = (date: string, hm: string) => {
    const m = hm.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !m) return null;
    const d = new Date(`${date}T${String(m[1]).padStart(2, '0')}:${m[2]}:00`);
    if (isNaN(d.getTime())) return null;
    // ne „guruljon át” a hibás dátum (pl. 02-31 → 03-03)
    if (d.getFullYear() !== Number(date.slice(0, 4)) || d.getMonth() + 1 !== Number(date.slice(5, 7)) || d.getDate() !== Number(date.slice(8, 10))) return null;
    if (Number(m[1]) > 23) return null;
    return d.toISOString();
  };
  const addRetroSession = () => {
    const wid = retroWorker ?? assignees[0]?.worker_id ?? null;
    if (!wid) { notify('Kinek?', 'Válaszd ki, ki dolgozott — előbb oszd ki a feladatot (Kiosztva · Módosít).'); return; }
    if (!task.site_id) { notify('Helyszín kell', 'Állíts be helyszínt a feladathoz (✏️ Szerkesztés).'); return; }
    const s0 = retroLocal(retroDate, retroStart); const e0 = retroLocal(retroDate, retroEnd);
    if (!s0 || !e0) { notify('Hiba', 'Dátum ÉÉÉÉ-HH-NN, idők ÓÓ:PP formában.'); return; }
    if (e0 <= s0) { notify('Hiba', 'A befejezés a kezdés után kell legyen.'); return; }
    if (new Date(e0).getTime() - new Date(s0).getTime() > 16 * 3.6e6) { notify('Hiba', 'Legfeljebb 16 óra egy menet.'); return; }
    insertRow('work_sessions', { worker_id: wid, site_id: task.site_id, task_id: task.id, started_at: s0, ended_at: e0 });
    const asg = assignees.find((x) => x.worker_id === wid);
    if (asg && !asg.acknowledged_at) updateRow('task_assignees', asg.id, { acknowledged_at: nowISO() });
    notify('Munkaidő rögzítve ⏱', `${workerName(wid)} · ${hd(retroDate)} ${retroStart}–${retroEnd}. A bér automatikusan képződik (megkezdett órák).`);
  };
  // nem sikerült feladat vezetői lezárása: nem tudták megoldani — a munkavállalónál eltűnik
  const closeFailed = async () => {
    if (!await confirmDialog('Lezárás', 'A feladat „nem sikerült” állapotban lezárul: a munkavállaló már nem látja és nem folytathatja. Később újranyitható. Rendben?', 'Lezárás', true)) return;
    sessions.filter((x) => !x.ended_at).forEach((x) => updateRow('work_sessions', x.id, { ended_at: nowISO() }));
    updateRow('worker_tasks', task.id, { closed_at: nowISO() });
    notify('Lezárva ⛔', 'A feladat nem sikerültként lezárva.');
  };

  const markDoneByPartner = async () => {
    if (assignees.length === 0 && !await confirmDialog('Nincs kiosztva', 'A feladat senkihez sincs rendelve. Így is késznek jelölöd?', 'Kész')) return;
    if (assignees.length > 0 && !await confirmDialog('Készre állítás', `A feladat késznek lesz jelölve (${assignees.map((x) => workerName(x.worker_id)).join(', ')}). Rendben?`, 'Kész')) return;
    assignees.filter((x) => !x.acknowledged_at).forEach((x) => updateRow('task_assignees', x.id, { acknowledged_at: nowISO() }));
    // ha még fut rajta munkaidő, azt is lezárjuk (különben nyitva maradna egy lezárt feladaton)
    sessions.filter((x) => !x.ended_at).forEach((x) => updateRow('work_sessions', x.id, { ended_at: nowISO() }));
    updateRow('worker_tasks', task.id, { status: 'done', done_at: nowISO() });
    notify('Kész ✔', 'A feladat lezárva. Ha ajánlatos volt, a bér az elfogadott ajánlat; egyébként a rögzített munkaidő alapján.');
  };
  const saveInvoice = () => {
    const v = (invoiceStr ?? '').trim();
    const val = v ? parseAmount(v) : null;
    if (finance) updateRow('task_finance', finance.id, { invoice_net: val });
    else insertRow('task_finance', { task_id: task.id, invoice_net: val });
    setInvoiceStr(null);
  };
  const saveResale = (m: TaskMaterial) => {
    const v = parseAmount(resaleDraft[m.id] ?? '');
    const existing = mat.priceOf(m);
    if (existing) updateRow('task_material_pricing', existing.id, { resale_net: v, resale_by: me, resale_at: nowISO() });
    else insertRow('task_material_pricing', { material_id: m.id, resale_net: v, resale_by: me, resale_at: nowISO() });
    setResaleDraft((d) => { const n = { ...d }; delete n[m.id]; return n; });
  };
  const acceptQuote = async (q: TaskQuote) => {
    const who = workerName(q.worker_id);
    const others = openQuotes(task.id, allQuotes).filter((o) => o.id !== q.id);
    if (!await confirmDialog('Ajánlat elfogadása',
      `${who}: ${ft(q.amount ?? 0)} — ettől kezdve ez a feladat bérköltsége. ${who} feladata ezzel elfogadottnak számít, és kezdheti a munkát.${others.length ? `\n\nA többi nyitott ajánlatkérés (${others.map((o) => workerName(o.worker_id)).join(', ')}) elutasításra kerül.` : ''}`,
      'Elfogadom')) return;
    queueRpc('accept_task_quote', { p_id: q.id }, [
      { table: 'task_quotes', id: q.id, patch: { status: 'accepted', decided_at: nowISO(), decided_by: me } },
      { table: 'worker_tasks', id: task.id, patch: { quote_amount: q.amount, quote_note: q.note, quote_accepted_at: nowISO(), quote_accepted_by: me } },
      ...others.map((o) => ({ table: 'task_quotes' as const, id: o.id, patch: { status: 'rejected', decided_at: nowISO(), decision_note: 'másik ajánlatot fogadtak el' } })),
    ]);
  };
  const rejectQuote = (q: TaskQuote) => {
    queueRpc('reject_task_quote', { p_id: q.id, p_reason: rejectReason.trim() || null }, [
      { table: 'task_quotes', id: q.id, patch: { status: 'rejected', decided_at: nowISO(), decided_by: me, decision_note: rejectReason.trim() || null } },
    ]);
    setRejectFor(null); setRejectReason('');
    notify('Ajánlat elutasítva', 'A munkavállaló értesítést kap. Kérhetsz új ajánlatot tőle vagy mástól.');
  };
  const requestQuote = async (wid: string) => {
    if (openQuotes(task.id, allQuotes).some((q) => q.worker_id === wid)) { notify('Már van nyitott ajánlatkérés', `${workerName(wid)} még nem válaszolt az előző kérésre.`); return; }
    try {
      await callRpc('request_task_quote', { p_task: task.id, p_worker: wid });
      void syncNow();
      setRequestWorker(null);
      notify('Ajánlatkérés kiküldve 💬', `${workerName(wid)} értesítést kapott.`);
    } catch (e: any) {
      notify('Hiba', String(e?.message ?? e));
    }
  };
  // kész (vagy visszavont) feladat visszaküldése a munkavállalóhoz: újra futó állapot, a munkavállaló
  // megint látja és folytathatja; a már könyvelt bér és anyag megmarad
  const reopenTask = async () => {
    const names = assignees.map((x) => workerName(x.worker_id)).join(', ');
    if (!await confirmDialog('Készre jelentés visszavonása', `A feladat visszakerül a munkavállalóhoz${names ? ` (${names})` : ''}: újra futó állapotba kerül, ő értesítést kap és folytathatja. A rögzített munkaidő és anyagköltség megmarad. Rendben?`, 'Visszavonom', true)) return;
    const allAck = assignees.length > 0 && assignees.every((x) => x.acknowledged_at);
    // újranyitva megint elszámolásra vár → a „feltöltve” jelölés lekerül (a szerver is így állítja)
    updateRow('worker_tasks', task.id, { status: allAck ? 'acknowledged' : 'assigned', done_at: null, closed_at: null, uploaded_at: null, uploaded_by: null });
    // mindenkinél újra nyitva (a szerver is így állítja)
    assignees.filter((x) => x.done_at).forEach((x) => updateRow('task_assignees', x.id, { done_at: null }));
    notify('Újranyitva ↩', 'A feladat újra a munkavállalónál van.');
  };

  const cancelTask = async () => {
    if (!await confirmDialog('Feladat visszavonása', 'A feladat lezárul „visszavont” állapottal. A rajta futó munkaidő lezárul.', 'Visszavonás', true)) return;
    sessions.filter((x) => !x.ended_at).forEach((x) => updateRow('work_sessions', x.id, { ended_at: nowISO() }));
    updateRow('worker_tasks', task.id, { status: 'cancelled' });
  };

  const materialPhotos = (m: TaskMaterial) => (m.photo_paths?.length ? m.photo_paths : m.photo_path ? [m.photo_path] : []);
  const canEditMaterial = (m: TaskMaterial) => (isWorker ? active && m.worker_id === myWorkerId : !readOnly);

  // ---------- részfeladatok ----------
  const toggleSub = async (s: TaskSubtask) => {
    if (s.done_at) { updateRow('task_subtasks', s.id, { done_at: null, done_by: null }); return; }
    if (s.photo_required && (s.photo_paths ?? []).length === 0) {
      notify('Fotó kell', 'Ehhez a lépéshez fotó kötelező — készíts egyet a 📷 gombbal, utána pipálható.');
      return;
    }
    updateRow('task_subtasks', s.id, { done_at: nowISO(), done_by: me });
  };
  const addSubPhoto = async (s: TaskSubtask) => {
    const fromCamera = await confirmDialog('Fotó a lépéshez', 'Honnan?', 'Kamera');
    const list = await pickPhotos(fromCamera);
    if (!list.length) return;
    setSubBusy(s.id);
    try {
      const paths: string[] = [];
      for (const ph of list) paths.push(await uploadTaskPhoto(ph.base64, `${task.id}/sub`));
      updateRow('task_subtasks', s.id, { photo_paths: [...(s.photo_paths ?? []), ...paths] });
    } catch {
      notify('Hiba', 'A fotó feltöltéséhez internet kell.');
    } finally {
      setSubBusy(null);
    }
  };
  const addSubtask = () => {
    const v = newSub.trim();
    if (!v) return;
    insertRow('task_subtasks', { task_id: task.id, title: v, position: subtasks.length, photo_required: false, photo_paths: [], done_at: null, done_by: null, created_by: me });
    setNewSub('');
  };

  // ---------- anyagköltség: összeg felismerése a blokk fotójából ----------
  const recognizeMaterial = async () => {
    if (!matPhotos.length) { notify('Fotó kell', 'Előbb fotózd le a blokkot / számlát.'); return; }
    setOcrBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('receipt-ocr', { body: { image_base64: matPhotos[0].base64, media_type: 'image/jpeg' } });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      if (data?.gross_amount) setMatAmount(String(Math.round(Number(data.gross_amount))));
      if (data?.merchant && !matNote) setMatNote(String(data.merchant));
      notify('Felismerés kész', data?.gross_amount ? `Összeg: ${ft(Number(data.gross_amount))} — ellenőrizd, és javítsd, ha kell.` : 'Az összeget nem sikerült kiolvasni — írd be kézzel.');
    } catch (e: any) {
      notify('Felismerés nem sikerült', String(e?.message ?? 'Írd be kézzel az összeget.'));
    } finally {
      setOcrBusy(false);
    }
  };

  const deleteMaterial = async (m: TaskMaterial) => {
    if (!await confirmDialog('Anyagköltség törlése', `${ft(m.amount)}${m.note ? ` — ${m.note}` : ''}\n\nA hozzá tartozó fotók is törlődnek a tárolóból.`, 'Törlés', true)) return;
    void removeStoragePaths('tasks', materialPhotos(m));
    softDeleteRow('task_materials', m.id);
  };

  // a feladat összefoglalója Excelben (helyszín, kód, munkaóra, bér, kiszállás, anyagköltség)
  const exportSummary = async (layout?: 'settlement') => {
    if (layout === 'settlement' && Number(appSettings?.out_hourly_rate ?? 0) <= 0) {
      notify('Hiányzik az órabér', 'Add meg az ügyfél felé számlázott órabért a Beállítások › Díjak részben — elég egyszer, utána az elszámolás mindig azzal számol.');
      return;
    }
    setXlsBusy(true);
    try {
      // elszámolásnál a kimenő órabér / kiszállási díj a Beállításokból (a szerver tölti ki)
      await downloadExport(layout ? { mode: 'tasks', task_id: task.id, layout } : { mode: 'tasks', task_id: task.id });
    } catch (e: any) {
      notify('Export hiba', 'Az exporthoz internetkapcsolat kell.\n' + String(e?.message ?? e));
    } finally {
      setXlsBusy(false);
    }
  };

  // karbantartási munkalap PDF a munkavállalók által rögzített adatokból (kód, dátum, munkaidő, munkálatok, anyagok, megjegyzések)
  const exportWorksheet = async () => {
    setXlsBusy(true);
    try { await downloadExport({ mode: 'worksheet', task_id: task.id }); }
    catch (e: any) { notify('Export hiba', 'Az exporthoz internetkapcsolat kell.\n' + String(e?.message ?? e)); }
    finally { setXlsBusy(false); }
  };

  const deleteTask = async () => {
    if (!await confirmDialog('Feladat törlése', 'A feladat és minden hozzá tartozó fotó (kiadott, nem sikerült, anyagköltség) törlődik. Ez nem vonható vissza.', 'Törlés', true)) return;
    const paths = [
      ...(task.photo_paths ?? []),
      ...(task.fail_photo_paths?.length ? task.fail_photo_paths : task.fail_photo_path ? [task.fail_photo_path] : []),
      ...materials.flatMap(materialPhotos),
      ...workPhotos.map((p) => p.path),
    ];
    void removeStoragePaths('tasks', paths);
    // a futó munkaidő lezárul (a munkavállaló a törölt feladatot már nem éri el, nem tudná leállítani)
    sessions.filter((x) => !x.ended_at).forEach((x) => updateRow('work_sessions', x.id, { ended_at: nowISO() }));
    materials.forEach((m) => softDeleteRow('task_materials', m.id));
    workPhotos.forEach((ph) => softDeleteRow('task_photos', ph.id));
    softDeleteRow('worker_tasks', task.id);
    smartBack();
  };

  // ---------- munkafotók (előtte / utána) ----------
  const addWorkPhotos = async (kind: 'before' | 'after') => {
    const fromCamera = await chooseDialog(kind === 'before' ? 'Előtte fotó' : 'Utána fotó', 'Honnan töltöd fel?', '📷 Kamera', false, '🖼 Galéria');
    if (fromCamera === null) return; // az ablak mellé koppintott: se kamera, se galéria
    const list = await pickPhotos(fromCamera);
    if (list.length === 0) return;
    setPhotoBusy(kind);
    try {
      for (const ph of list) {
        const path = await uploadTaskPhoto(ph.base64, `${task.id}/${kind}`);
        insertRow('task_photos', { task_id: task.id, worker_id: isWorker ? myWorkerId : null, kind, path });
      }
    } catch {
      notify('Hiba', 'A fotó feltöltéséhez internet kell — próbáld újra kapcsolattal.');
    } finally {
      setPhotoBusy(null);
    }
  };
  const removeWorkPhoto = async (path: string) => {
    const row = workPhotos.find((p) => p.path === path);
    if (!row) return;
    if (!await confirmDialog('Fotó törlése', 'Törlöd ezt a fotót?', 'Törlés', true)) return;
    softDeleteRow('task_photos', row.id);
    void removeStoragePaths('tasks', [path]);
  };

  // ---------- feltöltött fotók forgatása (90°): az elforgatott kép új fájlként megy fel, a rekordban kicseréljük ----------
  const rotateWorkPhoto = async (path: string, clockwise: boolean) => {
    const row = workPhotos.find((p) => p.path === path);
    if (!row) return;
    const np = await rotateTaskPhoto(path, clockwise);
    if (isWorker) {
      // a munkavállaló a fotó útvonalát nem írhatja át (szerveroldali őr) — új sor + a régi törlése
      insertRow('task_photos', { task_id: task.id, worker_id: myWorkerId, kind: row.kind, path: np });
      softDeleteRow('task_photos', row.id);
    } else {
      updateRow('task_photos', row.id, { path: np });
    }
    void removeStoragePaths('tasks', [path]);
    return np;
  };
  const rotateMaterialPhoto = async (m: TaskMaterial, path: string, clockwise: boolean) => {
    const np = await rotateTaskPhoto(path, clockwise);
    const list = materialPhotos(m).map((p) => (p === path ? np : p));
    updateRow('task_materials', m.id, { photo_paths: list, photo_path: list[0] ?? null });
    void removeStoragePaths('tasks', [path]);
    return np;
  };
  const rotateBriefPhoto = async (path: string, clockwise: boolean) => {
    const np = await rotateTaskPhoto(path, clockwise);
    updateRow('worker_tasks', task.id, { photo_paths: (task.photo_paths ?? []).map((p) => (p === path ? np : p)) });
    void removeStoragePaths('tasks', [path]);
    return np;
  };

  // anyagköltség egy fotójának törlése (vezető): a tétel megmarad, csak a kép kerül ki
  const removeMaterialPhoto = async (m: TaskMaterial, path: string) => {
    const rest = materialPhotos(m).filter((p) => p !== path);
    if (isWorker && rest.length === 0 && Number(m.amount) > INVOICE_PHOTO_LIMIT) { notify('Számla fotó kell', '100 000 Ft feletti tételen legalább egy számlafotónak maradnia kell.'); return; }
    if (!await confirmDialog('Fotó törlése', 'Törlöd ezt a fotót az anyagköltségről? A tétel megmarad.', 'Törlés', true)) return;
    updateRow('task_materials', m.id, { photo_paths: rest, photo_path: rest[0] ?? null });
    void removeStoragePaths('tasks', [path]);
  };

  const removeTaskPhoto = async (path: string) => {
    if (!await confirmDialog('Fotó törlése', 'Törlöd ezt a fotót a feladatról?', 'Törlés', true)) return;
    updateRow('worker_tasks', task.id, { photo_paths: (task.photo_paths ?? []).filter((p) => p !== path) });
    supabase.storage.from('tasks').remove([path]).catch(() => {});
  };

  const addTaskPhoto = async () => {
    const fromCamera = await confirmDialog('Fotó csatolása', 'Honnan?', 'Kamera');
    const p = await pickPhoto(fromCamera);
    if (!p) return;
    setBusy(true);
    try {
      const path = await uploadTaskPhoto(p.base64, `${task.id}/brief`);
      updateRow('worker_tasks', task.id, { photo_paths: [...(task.photo_paths ?? []), path] });
    } catch {
      notify('Hiba', 'A fotó feltöltéséhez internet kell.');
    } finally {
      setBusy(false);
    }
  };

  const pick = async (fromCamera: boolean, target: 'fail' | 'mat') => {
    const list = await pickPhotos(fromCamera);
    if (list.length === 0) return;
    if (target === 'fail') setFailPhotos((ps) => [...ps, ...list]); else setMatPhotos((ps) => [...ps, ...list]);
  };

  // szakaszok (a sorrend szerep szerint más: a munkavállalónál megjegyzések → fotók/anyag, a vezetőnél anyag → megjegyzések → ajánlatok)
  const quotesView = vs('quotes', isQuoteTask && !task.quote_accepted_at);
  const quotesPartnerBlock = !isWorker && (isQuoteTask || active) && !quotesView.hidden ? (
        <Section title="💬 Ajánlatok" accent={openQuotes(task.id, allQuotes).length > 0}
          defaultOpen={quotesView.open} viewKey={quotesView.viewKey}
          summary={task.quote_accepted_at ? `elfogadva ${ft(task.quote_amount ?? 0)}`
            : openQuotes(task.id, allQuotes).length ? `${openQuotes(task.id, allQuotes).filter((q) => q.status === 'submitted').length} ajánlat · ${openQuotes(task.id, allQuotes).filter((q) => q.status === 'requested').length} kérés nyitva`
            : quoteLog.length ? 'nincs nyitott kérés' : 'nem ajánlatkérős'}>
          {quoteLog.length === 0 ? <Sub>Még nem kértél ajánlatot ehhez a feladathoz.</Sub> : null}
          {quoteLog.map((q) => (
            <View key={q.id} style={{ gap: 3, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: C.border }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: S.sm }}>
                <Body style={{ fontWeight: '700', flex: 1 }}>{workerName(q.worker_id)}</Body>
                <Badge text={QUOTE_STATUS_LABEL[q.status]} color={QUOTE_STATUS_COLOR[q.status]} />
              </View>
              <Sub>Kérés: {hdt(q.requested_at)}{q.requested_by ? ` · ${profiles.find((p) => p.id === q.requested_by)?.display_name ?? ''}` : ''}</Sub>
              {q.submitted_at ? <Body>Ajánlat: <Text style={{ fontWeight: '800' }}>{ft(q.amount ?? 0)}</Text>{q.note ? ` — ${q.note}` : ''} <Text style={{ color: C.sub, fontSize: 12 }}>({hdt(q.submitted_at)})</Text></Body> : null}
              {q.decided_at ? <Sub>{q.status === 'accepted' ? '✅ Elfogadva' : q.status === 'declined' ? '✋ Nem vállalja' : '✖ Elutasítva'} {hdt(q.decided_at)}{q.decision_note ? ` — ${q.decision_note}` : ''}{q.decided_by && q.status !== 'declined' ? ` · ${profiles.find((p) => p.id === q.decided_by)?.display_name ?? ''}` : ''}</Sub> : null}
              {q.status === 'submitted' && canAct ? (
                rejectFor === q.id ? (
                  <View style={{ gap: S.sm }}>
                    <Input label="Indok (opcionális, a munkavállaló látja)" value={rejectReason} onChangeText={setRejectReason} placeholder="pl. túl drága" />
                    <View style={{ flexDirection: 'row', gap: S.sm }}>
                      <View style={{ flex: 1 }}><Btn title="Mégse" kind="ghost" small onPress={() => setRejectFor(null)} /></View>
                      <View style={{ flex: 1 }}><Btn title="Elutasítás" kind="danger" small onPress={() => rejectQuote(q)} /></View>
                    </View>
                  </View>
                ) : (
                  <View style={{ flexDirection: 'row', gap: S.sm }}>
                    <View style={{ flex: 1 }}><Btn title="Elutasítás" kind="ghost" small onPress={() => { setRejectFor(q.id); setRejectReason(''); }} /></View>
                    <View style={{ flex: 2 }}><Btn title="Ajánlat elfogadása ✅" small onPress={() => void acceptQuote(q)} /></View>
                  </View>
                )
              ) : null}
              {q.status === 'requested' && canAct ? (
                <Btn title="Kérés visszavonása" kind="ghost" small onPress={() => { setRejectReason(''); rejectQuote(q); }} />
              ) : null}
              {(q.status === 'declined' || q.status === 'rejected') && canAct && !task.quote_accepted_at && !openQuotes(task.id, allQuotes).some((o) => o.worker_id === q.worker_id) ? (
                <Btn title={`↻ Új ajánlatkérés: ${workerName(q.worker_id)}`} kind="secondary" small onPress={() => void requestQuote(q.worker_id)} />
              ) : null}
            </View>
          ))}
          {canAct && !task.quote_accepted_at ? (
            <View style={{ gap: S.sm, paddingTop: 4 }}>
              <Sub>Új ajánlatkérés — bárkitől, akár ugyanattól az embertől is:</Sub>
              <View style={{ flexDirection: 'row', gap: S.sm, alignItems: 'flex-end' }}>
                <View style={{ flex: 1 }}>
                  <Picker items={workers.filter((w) => !!w.approved_at).sort((a, b) => wname(a).localeCompare(wname(b), 'hu'))}
                    selectedId={requestWorker} getId={(w) => w.id} getLabel={(w) => wname(w)} onSelect={setRequestWorker} placeholder="Válassz munkavállalót…" />
                </View>
                <Btn title="Ajánlatot kérek 💬" small disabled={!requestWorker} onPress={() => requestWorker && void requestQuote(requestWorker)} />
              </View>
            </View>
          ) : null}
        </Section>
      ) : null;
  // kész (csak olvasható) feladatnál a munkavállalónak az üres részek nem jelennek meg
  const notesView = vs('notes', isWorker || noteCount > 0);
  const notesBlock = (isWorker && (!acked || (!active && noteCount === 0))) || notesView.hidden ? null : (
      <Section title="📝 Megjegyzések" summary={noteCount ? `${noteCount} db` : 'nincs'} defaultOpen={notesView.open} viewKey={notesView.viewKey} plain={isWorker}>
        <TaskNotes taskId={task.id} isWorker={isWorker} canWrite={isWorker ? !!myAssignment && acked && active : !readOnly}
          onMoneyHint={isWorker && !!myAssignment && active ? (amount) => { setMatOpen(true); if (!matAmount) setMatAmount(String(amount)); } : undefined} />
      </Section>
      );
  // a rejtett szakasz is megjelenik, ha a műveletsáv „+ Anyag” gombjával épp rögzíteni akar
  const matView = vs('materials', isWorker);
  const materialsBlock = (isWorker && (!acked || (!active && materials.length === 0 && workPhotos.length === 0))) || (matView.hidden && !(matOpen && partnerEdit)) ? null : (
      <Section title={isWorker ? '📷 Fotók és anyagköltség' : '📦 Anyagköltség és munkafotók'} defaultOpen={matView.open || (matView.hidden && matOpen && partnerEdit)} viewKey={matView.viewKey} plain={isWorker} openSignal={openSig.mat}
        summary={materials.length ? `${materials.length} tétel · ${ft(mat.cost)}${!isWorker && mat.unpriced.length ? ` · ${mat.unpriced.length} beárazandó` : ''}` : 'nincs'}>
        {/* munkafotók: előtte / utána — ugyanitt, külön menüpont nélkül */}
        {(['before', 'after'] as const).map((kind) => {
          const list = workPhotos.filter((p) => p.kind === kind);
          const canAdd = isWorker ? active && !!myAssignment : partnerEdit;
          if (!canAdd && list.length === 0) return null;
          return (
            <View key={kind} style={{ gap: 4 }}>
              <Text style={{ fontWeight: '700', color: C.text }}>{kind === 'before' ? '📷 Előtte' : '📷 Utána'}{list.length ? ` (${list.length})` : ''}</Text>
              <PhotoThumbs paths={list.map((p) => p.path)}
                onRemoveRemote={(isWorker ? active && list.every((p) => p.worker_id === myWorkerId) : partnerEdit) ? (ph) => void removeWorkPhoto(ph) : undefined}
                onRotateRemote={(isWorker ? active && list.every((p) => p.worker_id === myWorkerId) : true) ? rotateWorkPhoto : undefined} />
              {canAdd ? <Btn title={photoBusy === kind ? 'Feltöltés…' : kind === 'before' ? '📷 Előtte fotó feltöltése' : '📷 Utána fotó feltöltése'}
                kind="secondary" small={!isWorker} disabled={photoBusy !== null} onPress={() => void addWorkPhotos(kind)} /> : null}
            </View>
          );
        })}
        <Divider />
        <Text style={{ fontWeight: '700', color: C.text }}>📦 Anyagköltség</Text>
        {materials.length === 0 && !isWorker ? <Sub>Nincs rögzített anyagköltség.</Sub> : null}
        {materials.map((m) => (
          <View key={m.id} style={{ gap: 4, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: C.border }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Body style={{ fontWeight: '700' }}>{ft(m.amount)}{m.note ? ` — ${m.note}` : ''} · {qtyLabel(m)}</Body>
              {!isWorker && !readOnly ? <Btn title="🗑️" kind="ghost" small onPress={() => void deleteMaterial(m)} /> : null}
            </View>
            {m.reason ? <Sub>💬 Miért ennyi: {m.reason}</Sub> : null}
            <PhotoThumbs paths={materialPhotos(m)} onRemoveRemote={canEditMaterial(m) ? (ph) => void removeMaterialPhoto(m, ph) : undefined}
              onRotateRemote={(isWorker ? canEditMaterial(m) : true) ? (ph, cw) => rotateMaterialPhoto(m, ph, cw) : undefined} />
            <Sub>{m.worker_id ? workerName(m.worker_id) : creator} · {hdt(m.created_at)}</Sub>
            {isWorker && canEditMaterial(m) ? (
              matEdit?.id === m.id ? (
                <View style={{ gap: S.sm }}>
                  <Input label="Összeg (Ft)" value={matEdit.amount} onChangeText={(v) => setMatEdit({ ...matEdit, amount: v })} keyboardType="numeric" />
                  <Input label="Mi ez?" value={matEdit.note} onChangeText={(v) => setMatEdit({ ...matEdit, note: v })} />
                  <View style={{ flexDirection: 'row', gap: S.sm }}>
                    <View style={{ flex: 1 }}><Input label="Mennyiség" value={matEdit.qty} onChangeText={(v) => setMatEdit({ ...matEdit, qty: v })} keyboardType="numeric" placeholder="1" /></View>
                    <View style={{ flex: 1 }}><UnitPicker value={matEdit.unit} onChange={(v) => setMatEdit({ ...matEdit, unit: v })} placeholder="db" /></View>
                  </View>
                  <Input label="Miért ennyibe került? (nem kötelező)" value={matEdit.reason} onChangeText={(v) => setMatEdit({ ...matEdit, reason: v })} />
                  <View style={{ flexDirection: 'row', gap: S.sm }}>
                    <View style={{ flex: 1 }}><Btn title="Mégse" kind="ghost" small onPress={() => setMatEdit(null)} /></View>
                    <View style={{ flex: 2 }}><Btn title="Mentés" small disabled={parseAmount(matEdit.amount) <= 0} onPress={() => {
                      if (parseAmount(matEdit.amount) > INVOICE_PHOTO_LIMIT && materialPhotos(m).length === 0) { notify('Számla fotó kell', '100 000 Ft feletti anyagköltséghez kötelező a számla fotója.'); return; }
                      updateRow('task_materials', m.id, { amount: parseAmount(matEdit.amount), note: matEdit.note.trim() || null, reason: matEdit.reason.trim() || null, quantity: qtyOf(matEdit.qty), unit: matEdit.unit.trim() || null });
                      setMatEdit(null);
                    }} /></View>
                  </View>
                </View>
              ) : (
                <Btn title="✏️ Összeg / megjegyzés módosítása" kind="ghost" small onPress={() => setMatEdit({ id: m.id, amount: String(m.amount), note: m.note ?? '', reason: m.reason ?? '', qty: m.quantity != null ? String(Number(m.quantity)) : '', unit: m.unit ?? '' })} />
              )
            ) : null}
            {readOnly ? (
              <Sub>{mat.priceOf(m)
                ? <>Továbbszámlázva: <Text style={{ fontWeight: '700', color: C.text }}>{ft(mat.priceOf(m)!.resale_net)}</Text> · haszon {ft(Number(mat.priceOf(m)!.resale_net) - Number(m.amount))}</>
                : 'Továbbszámlázás: még nincs beárazva'}</Sub>
            ) : !isWorker ? (
              mat.priceOf(m) && resaleDraft[m.id] === undefined ? (
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Sub>Továbbszámlázva: <Text style={{ fontWeight: '700', color: C.text }}>{ft(mat.priceOf(m)!.resale_net)}</Text> · haszon {ft(Number(mat.priceOf(m)!.resale_net) - Number(m.amount))}</Sub>
                  <Btn title="Módosít" kind="ghost" small onPress={() => setResaleDraft((d) => ({ ...d, [m.id]: String(mat.priceOf(m)!.resale_net) }))} />
                </View>
              ) : (
                <View style={{ flexDirection: 'row', gap: S.sm, alignItems: 'flex-end' }}>
                  <View style={{ flex: 1 }}>
                    <Input label="Mennyiért számlázod tovább? (Ft) *" value={resaleDraft[m.id] ?? ''} onChangeText={(v) => setResaleDraft((d) => ({ ...d, [m.id]: v }))} keyboardType="numeric" placeholder="beárazandó" />
                  </View>
                  <Btn title="Mentés" small onPress={() => saveResale(m)} disabled={!resaleDraft[m.id]} />
                </View>
              )
            ) : null}
          </View>
        ))}
        {materials.length > 0 ? (
          <KV k="Anyag összesen (beszerzés)" v={ft(mat.cost)} strong />
        ) : null}
        {(isWorker ? !!myAssignment && active : partnerEdit) ? (
          !matOpen ? (
            <Btn title={isWorker ? '📦 Anyagot vettem — költség rögzítése' : '+ Anyagköltség hozzáadása'} kind="secondary" onPress={() => setMatOpen(true)} />
          ) : (
            <View style={{ gap: S.sm }}>
              <Input label="Összeg (Ft) *" value={matAmount} onChangeText={setMatAmount} keyboardType="numeric" placeholder="pl. 12 500" />
              <Input label="Mi ez?" value={matNote} onChangeText={setMatNote} placeholder="pl. csemperagasztó" />
              <View style={{ flexDirection: 'row', gap: S.sm }}>
                <View style={{ flex: 1 }}><Input label="Mennyiség" value={matQty} onChangeText={setMatQty} keyboardType="numeric" placeholder="pl. 2" /></View>
                <View style={{ flex: 1 }}><UnitPicker value={matUnit} onChange={setMatUnit} placeholder="db / méter / zsák" /></View>
              </View>
              <Input label="Miért ennyibe került? (nem kötelező)" value={matReason} onChangeText={setMatReason} placeholder="pl. csak a drágább volt kapható, sürgős volt" />
              <Sub>{isWorker ? 'Számla / blokk fotója — 100 000 Ft felett kötelező; több kép is csatolható:' : 'Számla / blokk fotója (vezetőnél nem kötelező):'}</Sub>
              <View style={{ flexDirection: 'row', gap: S.sm }}>
                <View style={{ flex: 1 }}><Btn title="📷 Fotó" kind="ghost" small onPress={() => void pick(true, 'mat')} /></View>
                <View style={{ flex: 1 }}><Btn title="🖼 Galéria" kind="ghost" small onPress={() => void pick(false, 'mat')} /></View>
              </View>
              {matPhotos.length ? <PhotoThumbs local={matPhotos} onRemoveLocal={(i) => setMatPhotos((ps) => ps.filter((_, j) => j !== i))} /> : isWorker && parseAmount(matAmount) > INVOICE_PHOTO_LIMIT ? <Sub style={{ color: C.warning }}>100 000 Ft felett kötelező a számla fotója</Sub> : null}
              {matPhotos.length ? <Btn title={ocrBusy ? 'Felismerés…' : '🤖 Összeg felismerése a fotóból'} kind="ghost" small disabled={ocrBusy} onPress={() => void recognizeMaterial()} /> : null}
              <View style={{ flexDirection: 'row', gap: S.sm }}>
                <View style={{ flex: 1 }}><Btn title="Mégse" kind="ghost" onPress={() => setMatOpen(false)} /></View>
                <View style={{ flex: 1 }}><Btn title={busy ? '…' : 'Rögzítés'} onPress={() => void submitMaterial()} disabled={busy || !matAmount || (isWorker && parseAmount(matAmount) > INVOICE_PHOTO_LIMIT && matPhotos.length === 0)} /></View>
              </View>
            </View>
          )
        ) : null}
      </Section>
      );

  return (
    <Screen>
      <Stack.Screen options={{ title: task.code ? `${task.code} · ${task.title}` : task.title }} />

      {!isWorker ? <TaskViewPicker /> : null}

      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: S.sm }}>
          {active && assignees.length === 0
            ? <Badge text="📋 Kiosztatlan — még senkinek sem szól" color="#6B46C1" />
            : <Badge text={partlyDone ? `Részben kész (${doneCount}/${assignees.length})` : TASK_STATUS_LABEL[task.status]} color={STATUS_COLOR[task.status]} />}
          {task.priority ? <Badge text="🆘 SOS" color={C.danger} /> : null}
          {isQuoteTask && !task.quote_accepted_at ? <Badge text="ajánlatkérés" color={C.primary} /> : null}
          {/* az elfogadott ajánlat összege csak vezetőnek látszik (a szerver sem adja ki másnak); a munkavállaló a sajátját az ajánlat-részben látja */}
          {task.quote_accepted_at && !isWorker ? <Badge text={`ajánlat ${ft(task.quote_amount ?? 0)}`} color={C.success} /> : null}
          {task.due_date && active ? <Badge text={isOverdue(task, todayISO()) ? `⏰ lejárt: ${hd(task.due_date)}` : `📅 ${hd(task.due_date)}`} color={isOverdue(task, todayISO()) ? C.danger : C.sub} /> : null}
        </View>
        {edit && !readOnly ? (
          <View style={{ gap: S.sm }}>
            <Input label="Feladat címe *" value={edit.title} onChangeText={(v) => setEdit({ ...edit, title: v })} />
            <Input label="Kód (hibakód / feladatkód)" value={edit.code} onChangeText={(v) => setEdit({ ...edit, code: v })} autoCapitalize="none" />
            <Input label="Részletek" value={edit.details} onChangeText={(v) => setEdit({ ...edit, details: v })} multiline />
            <Picker label="Helyszín" items={sites.filter((x) => x.status === 'active' || x.id === edit.site_id).sort((x, y) => x.name.localeCompare(y.name, 'hu'))}
              selectedId={edit.site_id} getId={(x) => x.id} getLabel={(x) => `${x.name}${x.address ? ` · ${x.address}` : ''}`}
              onSelect={(sid) => setEdit({ ...edit, site_id: sid })} placeholder="Válassz helyszínt…" allowNull nullLabel="Nincs helyszín" />
            <Picker label="Cikktörzs-kód" items={itemCodes} selectedId={edit.item_code_id} getId={(c) => c.id}
              getLabel={(c) => `${itemCodeLabel(c)} · ${c.group === 'A' ? 'anyagbeszerzés' : 'kivitelezés'}`}
              onSelect={(v) => setEdit({ ...edit, item_code_id: v })} allowNull nullLabel="— nincs kód —" />
            <Input label="Határidő (ÉÉÉÉ-HH-NN, üres = nincs)" value={edit.due} onChangeText={(v) => setEdit({ ...edit, due: v })} placeholder="2026-09-30" />
            <Check checked={edit.sos} onToggle={() => setEdit({ ...edit, sos: !edit.sos })} label="🆘 SOS — sürgős feladat" sub="Kiemelten jelenik meg a munkavállalónál és a listákban." />
            {active ? (
              <View style={{ gap: 4, backgroundColor: C.bg, borderRadius: 8, padding: S.sm }}>
                <Sub style={{ fontWeight: '700' }}>Kiosztva — kinek szóljon a feladat?</Sub>
                <Sub>Az új munkavállaló értesítést kap és elfogadja; a levett munkavállaló is értesül. A pipálás azonnal érvényes.</Sub>
                {assignable.length > 6 ? <Input value={assignQ} onChangeText={setAssignQ} placeholder="Keresés név / szakma szerint…" /> : null}
                {assignable.filter((w) => {
                  const q = assignQ.trim().toLowerCase();
                  return !q || `${w.name} ${w.nickname ?? ''} ${w.trade ?? ''}`.toLowerCase().includes(q) || assignees.some((a) => a.worker_id === w.id);
                }).map((w) => {
                  const row = assignees.find((a) => a.worker_id === w.id);
                  return (
                    <Check key={w.id} checked={!!row} onToggle={() => void toggleAssignee(w)}
                      label={`${wname(w)}${w.is_contractor ? ' 👥' : ''}${row?.acknowledged_at ? ' ✓ elfogadta' : row ? ' ⏳' : ''}`}
                      sub={w.nickname ? `${w.name}${w.trade ? ` · ${w.trade}` : ''}` : (w.trade ?? undefined)} />
                  );
                })}
              </View>
            ) : null}
            <View style={{ flexDirection: 'row', gap: S.sm }}>
              <View style={{ flex: 1 }}><Btn title="Mégse" kind="ghost" small onPress={() => setEdit(null)} /></View>
              <View style={{ flex: 2 }}><Btn title="Mentés" small disabled={!edit.title.trim()} onPress={() => {
                const due = edit.due.trim();
                if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) { notify('Határidő', 'ÉÉÉÉ-HH-NN formában add meg.'); return; }
                updateRow('worker_tasks', task.id, {
                  title: edit.title.trim(), code: edit.code.trim() || null, details: edit.details.trim() || null, site_id: edit.site_id,
                  priority: edit.sos ? 1 : 0, due_date: due || null, item_code_id: edit.item_code_id,
                });
                setEdit(null);
                notify('Mentve ✅', 'A feladat adatai frissültek — a munkavállaló is az újat látja.');
              }} /></View>
            </View>
          </View>
        ) : (
          <>
            <H2>{task.code ? `${task.code} — ` : ''}{task.title}</H2>
            {task.details ? <Body>{task.details}</Body> : null}
          </>
        )}
        <Divider />
        {isWorker ? (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: S.sm }}>
              <Sub style={{ flex: 1 }}>📍 {site ? `${site.name}${site.address ? ` · ${site.address}` : ''}` : 'nincs helyszín'}</Sub>
              {site?.address ? <Btn title="🚗 Útvonal" kind="ghost" small onPress={() => void openDirections(site.address)} /> : null}
            </View>
            {siteContacts.map((c) => <ContactLine key={c.id} c={c} big />)}
            {task.item_code_id && itemCodes.find((c) => c.id === task.item_code_id) ? <Sub>🏷️ {itemCodeLabel(itemCodes.find((c) => c.id === task.item_code_id)!)}</Sub> : null}
            {assignees.length > 1 ? (
              <Sub>Veled együtt: {assignees.filter((x) => x.worker_id !== myWorkerId).map((x) => `${workerName(x.worker_id)} ${x.done_at ? '✔ kész' : x.acknowledged_at ? '✓' : '⏳'}`).join(', ')}</Sub>
            ) : null}
            {task.status === 'failed' ? (
              <View style={{ borderWidth: 1, borderColor: C.warning, borderRadius: S.radiusSm, padding: S.sm, gap: 2 }}>
                <Body style={{ fontWeight: '800' }}>⚠️ Nem sikerültre jelentve: {hdt(task.done_at)}</Body>
                <Sub>A feladat nyitva marad: folytathatod, és ha elkészült, jelöld készre.</Sub>
              </View>
            ) : task.done_at ? <Sub>✔ Készre jelentve: {hdt(task.done_at)}</Sub>
              : myAssignment?.done_at ? <Sub>✔ A te részed kész: {hdt(myAssignment.done_at)} — a többiek még dolgoznak rajta.</Sub> : null}
            {myAssignment?.done_note ? <Sub>💬 Megjegyzésed: {myAssignment.done_note}</Sub> : null}
            {myAssignment?.bill_confirmed_at ? <Sub>🧾 Elszámolásra megadtad: {billText(myAssignment)}</Sub> : null}
          </>
        ) : (
          <>
        {vs('site', true).hidden ? null : (
          <Section inline title="📍 Helyszín és kontakt" defaultOpen={vs('site', true).open} viewKey={vs('site', true).viewKey}
            summary={site ? `${site.name}${siteContacts.length ? ` · ${siteContacts.length} elérhetőség` : ''}` : 'nincs helyszín'}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: S.sm }}>
              <View style={{ flex: 1 }}><KV k="Helyszín" v={site ? `${site.name}${site.address ? ` · ${site.address}` : ''}` : '—'} /></View>
              {site?.address ? <Btn title="🚗" kind="ghost" small onPress={() => void openDirections(site.address)} /> : null}
            </View>
            {siteContacts.map((c) => <ContactLine key={c.id} c={c} showVisibility />)}
          </Section>
        )}
        <KV k="Cikktörzs-kód" v={task.item_code_id && itemCodes.find((c) => c.id === task.item_code_id) ? itemCodeLabel(itemCodes.find((c) => c.id === task.item_code_id)!) : '—'} />
        <KV k="Kiosztva" v={assignees.map((a) => `${workerName(a.worker_id)} ${a.done_at && isActiveTask(task) ? '✔ kész' : a.acknowledged_at ? '✓' : '⏳'}`).join(', ') || '— még senkinek'} />
        {assignees.filter((a) => a.done_note).map((a) => (
          <Sub key={a.id}>💬 {workerName(a.worker_id)}, mit csinált / miért tartott ennyi ideig: {a.done_note}</Sub>
        ))}
        {assignees.length > 0 ? (
          <View style={{ borderWidth: 1, borderColor: C.border, borderRadius: S.radiusSm, padding: S.sm, gap: 4 }}>
            <Body style={{ fontWeight: '800' }}>🧾 Elszámolás az ügyfél felé</Body>
            {assignees.map((a) => {
              const d = billingDefaults(task.id, a.worker_id, allSessions);
              const editing = !readOnly && billEdit?.id === a.id;
              return (
                <View key={a.id} style={{ gap: 4, paddingTop: 4, borderTopWidth: 1, borderTopColor: C.border }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: S.sm }}>
                    <View style={{ flex: 1 }}>
                      <Body>{workerName(a.worker_id)}: {a.bill_hours != null ? billText(a) : `${hoursText(d.hours)} · ${d.callouts} kiszállás`}</Body>
                      <Sub>{a.bill_confirmed_at ? `a munkavállaló megadta: ${hdt(a.bill_confirmed_at)}` : a.bill_hours != null ? 'vezető állította be' : 'még nem adta meg — az Excel a mért időből számol'}
                        {` · mért idő: ${fmtHours(d.actual)}`}</Sub>
                    </View>
                    {partnerEdit && !editing ? <Btn title="✏️" kind="ghost" small
                      onPress={() => setBillEdit({ id: a.id, hours: String(a.bill_hours ?? d.hours).replace('.', ','), callouts: String(a.bill_callouts ?? d.callouts) })} /> : null}
                  </View>
                  {(a.bill_items ?? []).map((it, i) => <Sub key={i}>   ↳ {it.label}: {hoursText(Number(it.hours))}</Sub>)}
                  {editing && billEdit ? (
                    <View style={{ gap: S.sm }}>
                      <View style={{ flexDirection: 'row', gap: S.sm }}>
                        <View style={{ flex: 1 }}><Input label="Munkaóra" value={billEdit.hours} onChangeText={(v) => setBillEdit({ ...billEdit, hours: v })} keyboardType="numeric" /></View>
                        <View style={{ flex: 1 }}><Input label="Kiszállás (alkalom)" value={billEdit.callouts} onChangeText={(v) => setBillEdit({ ...billEdit, callouts: v })} keyboardType="numeric" /></View>
                      </View>
                      <View style={{ flexDirection: 'row', gap: S.sm }}>
                        <View style={{ flex: 1 }}><Btn title="Mégse" kind="ghost" small onPress={() => setBillEdit(null)} /></View>
                        <View style={{ flex: 1 }}><Btn title="Mentés" small onPress={saveBillEdit} /></View>
                      </View>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}
        {partlyDone ? <Sub>✔ kész = a saját részét készre jelentette — a feladat akkor lesz kész, ha mindenki készre jelentette (vagy te lezárod).</Sub> : null}
        {assignees.some((a) => !a.acknowledged_at) ? <Sub>{isQuoteTask ? '⏳ = ajánlatra várunk · ✓ = elfogadott ajánlat' : '⏳ = még nem fogadta el · ✓ = elfogadta'}</Sub> : null}
        {active ? <KV k="Határidő" v={task.due_date ? hd(task.due_date) : 'nincs'} /> : null}
        <KV k="Kiadta" v={`${creator} · ${hdt(task.created_at)}`} />
        {task.done_at ? <KV k={task.status === 'failed' ? (task.closed_at ? '⛔ Nem sikerült — lezárva' : '⚠️ Nem sikerült (a munkavállalónak nyitva marad, folytathatja)') : '✔ Készre jelentve'} v={hdt(task.done_at)} strong /> : null}
        {task.closed_at ? <KV k="Lezárva (nem tudták megoldani)" v={hdt(task.closed_at)} /> : null}
        {canAct && !edit ? (
          <Btn title="✏️ Szerkesztés" kind="ghost" small
            onPress={() => setEdit({ title: task.title, code: task.code ?? '', details: task.details ?? '', site_id: task.site_id ?? null, sos: task.priority > 0, due: task.due_date ?? '', item_code_id: task.item_code_id ?? null })} />
        ) : null}
          </>
        )}
        {(task.photo_paths ?? []).length > 0 || (!isWorker && !readOnly) ? (
          <View style={{ gap: 4 }}>
            <Sub>📷 Fotók a feladathoz{(task.photo_paths ?? []).length ? ` (${task.photo_paths.length})` : ''}</Sub>
            <PhotoThumbs paths={task.photo_paths ?? []}
              onRemoveRemote={!isWorker && canAct ? (ph) => void removeTaskPhoto(ph) : undefined}
              onRotateRemote={!isWorker ? rotateBriefPhoto : undefined} />
          </View>
        ) : null}
        {task.status === 'failed' && task.fail_reason ? (
          <View style={{ backgroundColor: C.dangerBg, padding: S.md, borderRadius: 8, gap: 4 }}>
            <Body style={{ fontWeight: '700', color: C.danger }}>⚠️ Nem sikerült — indok:</Body>
            <Body>{task.fail_reason}</Body>
            <PhotoThumbs paths={task.fail_photo_paths?.length ? task.fail_photo_paths : task.fail_photo_path ? [task.fail_photo_path] : []} />
          </View>
        ) : null}
      </Card>

      {/* ---------- vezető: műveletsáv ---------- */}
      {partnerEdit && !vs('actions', true).hidden ? (
        <Card style={{ borderColor: active ? C.success : C.border, gap: S.sm }}>
          {active ? <Btn title="✔ Feladat lezárása — kész" onPress={() => void markDoneByPartner()} /> : null}
          {task.status === 'failed' && !task.closed_at ? (
            <View style={{ gap: S.sm }}>
              <Sub>A munkavállaló nem sikerültre jelentette; nála nyitva marad, folytathatja. Döntsd el: mégis kész, vagy lezárod, mert nem tudták megoldani.</Sub>
              <View style={{ flexDirection: 'row', gap: S.sm }}>
                <View style={{ flex: 1 }}><Btn title="✔ Mégis kész" onPress={() => void markDoneByPartner()} /></View>
                <View style={{ flex: 1 }}><Btn title="⛔ Lezárás — nem sikerült" kind="danger" onPress={() => void closeFailed()} /></View>
              </View>
            </View>
          ) : null}
          {task.status === 'failed' && task.closed_at ? (
            <Btn title="↩ Újranyitás a munkavállalónak" kind="ghost" small onPress={() => { updateRow('worker_tasks', task.id, { closed_at: null }); notify('Újranyitva', 'A munkavállaló újra látja és folytathatja a feladatot.'); }} />
          ) : null}
          {task.status === 'done' || task.status === 'cancelled' ? (
            <Btn title={task.status === 'cancelled' ? '↩ Újranyitás — vissza a munkavállalóhoz' : '↩ Készre jelentés visszavonása — vissza a munkavállalóhoz'} kind="ghost" small onPress={() => void reopenTask()} />
          ) : null}
          {/* feltöltöttnek jelölés: az elszámolás és a munkalap már felment az ügyfél rendszerébe → a következő exportból kimarad (Daniel, 2026-12-07) */}
          {task.status === 'done' || (task.status === 'failed' && task.closed_at) ? (
            task.uploaded_at ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: S.sm, flexWrap: 'wrap' }}>
                <Text style={{ color: C.primary, fontWeight: '800' }}>📤 Feltöltve az ügyfélnek: {hd(task.uploaded_at)}</Text>
                <Btn title="↩ Jelölés levétele" kind="ghost" small onPress={() => { updateRow('worker_tasks', task.id, { uploaded_at: null, uploaded_by: null }); notify('Jelölés levéve', 'A feladat a következő elszámolás-exportba újra bekerül.'); }} />
              </View>
            ) : (
              <Btn title="📤 Feltöltöttnek jelölöm — már az ügyfél rendszerében van" kind="secondary" small onPress={() => { updateRow('worker_tasks', task.id, { uploaded_at: nowISO(), uploaded_by: getCurrentUserId() }); notify('Jelölve ✔', 'A feladat a következő elszámolás-exportból kimarad (a „Kihagyom” szűrőnél).'); }} />
            )
          ) : null}
          <View style={{ flexDirection: 'row', gap: S.sm }}>
            <View style={{ flex: 1 }}><Btn title="⏱ Munkaidő" kind="secondary" small onPress={() => { setRetroOpen(true); setOpenSig((x) => ({ ...x, time: x.time + 1 })); }} /></View>
            <View style={{ flex: 1 }}><Btn title="+ Anyag" kind="secondary" small onPress={() => { setMatOpen(true); setOpenSig((x) => ({ ...x, mat: x.mat + 1 })); }} /></View>
            {active ? <View style={{ flex: 1 }}><Btn title={busy ? '…' : '📷 Fotó'} kind="secondary" small disabled={busy} onPress={() => void addTaskPhoto()} /></View> : null}
          </View>
          <Sub>{active ? `Akkor is lezárhatod, ha a munkavállaló nem jelentette készre.${sessions.some((x) => !x.ended_at) ? ' A még futó munkaidő is lezárul.' : ''} ` : ''}⏱ munkaidő és + anyag utólag is rögzíthető.</Sub>
        </Card>
      ) : null}

      {/* ---------- vezető: folyamat (idővonal) ---------- */}
      {!isWorker ? (() => {
        const who = (e: TaskEvent) => e.worker_id ? workerName(e.worker_id) : (profiles.find((p) => p.id === e.actor_user_id)?.display_name ?? '');
        const suffix = (e: TaskEvent) => { const w = who(e); return w ? ` — ${w}` : ''; };
        type Item = { at: string; text: string; note?: string | null; photos?: string[]; warn?: boolean };
        const items: Item[] = [];
        for (const e of events) {
          switch (e.kind) {
            case 'created': items.push({ at: e.at, text: `📋 Feladat kiadva${suffix(e)}` }); break;
            case 'assigned': items.push({ at: e.at, text: `👷 Kiosztva: ${who(e)}` }); break;
            case 'unassigned': items.push({ at: e.at, text: `👤 Levéve a feladatról: ${who(e)}` }); break;
            case 'accepted': items.push({ at: e.at, text: `✅ ${who(e)} elfogadta` }); break;
            case 'failed': items.push({ at: e.at, text: `⚠️ Nem sikerült${suffix(e)}`, note: e.note, photos: e.photo_paths, warn: true }); break;
            case 'part_done': items.push({ at: e.at, text: `✔ ${who(e)} készre jelentette a saját részét` }); break;
            case 'done': items.push({ at: e.at, text: `✔ Készre jelentve${suffix(e)}` }); break;
            case 'closed': items.push({ at: e.at, text: `⛔ Lezárva — nem tudták megoldani${suffix(e)}`, warn: true }); break;
            case 'reopened': items.push({ at: e.at, text: `↩ Újranyitva${suffix(e)}` }); break;
            case 'cancelled': items.push({ at: e.at, text: `🚫 Visszavonva${suffix(e)}` }); break;
            case 'quote_requested': items.push({ at: e.at, text: `💬 Ajánlatkérés: ${who(e)}` }); break;
            case 'quote_submitted': items.push({ at: e.at, text: `💬 ${who(e)} ajánlata: ${ft(e.amount ?? 0)}`, note: e.note }); break;
            case 'quote_accepted': items.push({ at: e.at, text: `✅ Ajánlat elfogadva: ${who(e)} · ${ft(e.amount ?? 0)}`, note: e.note }); break;
            case 'quote_rejected': items.push({ at: e.at, text: `✖ Ajánlat elutasítva: ${who(e)}`, note: e.note }); break;
            case 'quote_declined': items.push({ at: e.at, text: `✋ ${who(e)} nem vállalja`, note: e.note }); break;
            default: break;
          }
        }
        for (const x of sessions) {
          items.push({ at: x.started_at, text: `▶ ${workerName(x.worker_id)} elkezdte a munkát` });
          if (x.ended_at) items.push({ at: x.ended_at, text: `⏹ ${workerName(x.worker_id)} befejezte (${fmtHours(sessionHours(x))})` });
        }
        // azonos időbélyegnél (egy műveletsorban) a logikai sorrend: nem sikerült → kész → lezárva
        const rank = (t: string) => (t.startsWith('⚠️') ? 0 : t.startsWith('✔') ? 1 : t.startsWith('⛔') ? 2 : 0);
        items.sort((a, b) => a.at.localeCompare(b.at) || rank(a.text) - rank(b.text));
        const tl = vs('timeline', true);
        if (tl.hidden) return null;
        return (
          <Section title="🧭 Folyamat" defaultOpen={tl.open} viewKey={tl.viewKey} summary={`${items.length} esemény`}>
            {items.length === 0 ? <Sub>Még nincs esemény.</Sub> : null}
            {items.map((it, i) => (
              <View key={i} style={{ flexDirection: 'row', gap: S.sm, paddingVertical: 3, borderTopWidth: i ? 1 : 0, borderTopColor: C.border }}>
                <Sub style={{ width: 118 }}>{hdt(it.at)}</Sub>
                <View style={{ flex: 1, gap: 2 }}>
                  <Body style={it.warn ? { color: C.danger, fontWeight: '700' } : undefined}>{it.text}</Body>
                  {it.note ? <Sub>{it.note}</Sub> : null}
                  {it.photos?.length ? <PhotoThumbs paths={it.photos} /> : null}
                </View>
              </View>
            ))}
          </Section>
        );
      })() : null}

      {/* ---------- munkavállalói műveletek ---------- */}
      {isWorker && myAssignment && active && !quoteOpenForMe && !(isQuoteTask && mine && mine.status !== 'accepted') ? (
        <Card style={{ borderColor: C.accent }}>
          {!myAssignment.acknowledged_at ? (
            <Btn title="Feladat elfogadása ✅" onPress={acknowledge} />
          ) : (
            <>
        {isWorker && myAssignment && active && crew.length > 0 ? distributionBlock : null}
        {isWorker && myAssignment && active && crew.length > 0 ? (
          // vállalkozó: az emberei munkaideje csak látszik — mindenki a sajátját indítja a saját telefonján (Daniel szabálya)
          <View style={{ gap: 2 }}>
            <Sub style={{ fontWeight: '700' }}>⏱ Az embereid ezen a feladaton</Sub>
            {crew.map((c) => {
              const run = sessions.find((x) => !x.ended_at && x.worker_id === c.id);
              return (
                <Sub key={c.id}>{c.name}: {run ? <Text style={{ color: C.success, fontWeight: '700' }}>● dolgozik {hm(run.started_at)} óta</Text> : 'most nem dolgozik rajta'}</Sub>
              );
            })}
            <Sub style={{ fontSize: 11 }}>Mindenki a saját munkaidejét indítja és fejezi be a saját telefonján.</Sub>
          </View>
        ) : null}
        {isWorker && myAssignment && active ? (
          openSession
            ? <Btn title="⏹ Munka befejezése most" kind="danger" onPress={() => stopWork()} />
            : <Btn title="▶ Munka megkezdése most" kind="secondary" onPress={() => void startWork()} />
        ) : null}
              {startedByMe && !doneAsk ? <Btn title="Kész ✔" onPress={openDone} /> : null}
              {startedByMe && doneAsk ? (() => {
                const people = donePeople();
                const mineIds = doneMineIds();
                const myMats = materials.filter((m) => m.worker_id && mineIds.has(m.worker_id));
                const mustExplain = longWork();
                return (
                <View style={{ gap: S.md, borderWidth: 2, borderColor: C.success, borderRadius: S.radiusSm, padding: S.sm }}>
                  <Body style={{ fontWeight: '800', fontSize: 17 }}>{doneOthers().length ? 'A te részed kész' : 'Feladat kész'} — elszámolás</Body>
                  <Sub>Nézd át, és javítsd, ha nem stimmel. Ezekkel a számokkal megy az elszámolás az ügyfélnek.
                    {doneOthers().length ? ` A feladat akkor lesz kész, ha ${doneOthers().map((a) => workerName(a.worker_id)).join(', ')} is készre jelentette.` : ''}</Sub>

                  {people.map((a) => {
                    const isMe = a.worker_id === myWorkerId;
                    const d = billingDefaults(task.id, a.worker_id, allSessions);
                    const b = bill[a.worker_id] ?? { hours: '', callouts: '' };
                    const setB = (patch: Partial<{ hours: string; callouts: string }>) => setBill((x) => ({ ...x, [a.worker_id]: { ...b, ...patch } }));
                    return (
                      <View key={a.id} style={{ gap: S.sm, borderTopWidth: 1, borderTopColor: C.border, paddingTop: S.sm }}>
                        {people.length > 1 ? <Body style={{ fontWeight: '800' }}>{isMe ? 'Én' : workerName(a.worker_id)}</Body> : null}
                        {/* tételes bontásnál a munkavállaló nem látja sem a mért időt, sem a kerekítést (az elszámolás ettől még megkezdett órákkal megy) */}
                        {isMe && itemsMode ? null : <Sub>Az app által mért idő: {fmtHours(d.actual)}{d.hours ? ` (megkezdett órákkal: ${d.hours} óra)` : ''}</Sub>}
                        {isMe && itemsMode ? (
                          <View style={{ gap: S.sm }}>
                            <Body style={{ fontWeight: '700' }}>⏱ Ez a feladat több külön munkából áll. Írd be, melyik mennyi ideig tartott:</Body>
                            {listItems.map((label, i) => (
                              <View key={i} style={{ gap: 4, backgroundColor: C.bg, borderRadius: S.radiusSm, padding: S.sm }}>
                                <Body>{i + 1}. {label}</Body>
                                <NumStep value={itemHours[i] ?? ''} onChange={(v) => setItemHours((x) => ({ ...x, [i]: v }))} step={0.5} unit="óra" />
                              </View>
                            ))}
                            <View style={{ gap: 4, backgroundColor: C.bg, borderRadius: S.radiusSm, padding: S.sm }}>
                              <Body>Egyéb munka (ami nincs a listában)</Body>
                              <NumStep value={otherHours} onChange={setOtherHours} step={0.5} unit="óra" />
                            </View>
                            <Body style={{ fontWeight: '800' }}>Munkaóra összesen: {hoursText(itemsSum)}</Body>
                            <Sub>Amit nem te csináltál, azt hagyd üresen.</Sub>
                          </View>
                        ) : (
                          <NumStep label="⏱ Munkaóra" value={b.hours} onChange={(v) => setB({ hours: v })} unit="óra" />
                        )}
                        <NumStep label="🚗 Kiszállás" value={b.callouts} onChange={(v) => setB({ callouts: v })} unit="alkalom" />
                      </View>
                    );
                  })}

                  <View style={{ gap: 4, borderTopWidth: 1, borderTopColor: C.border, paddingTop: S.sm }}>
                    <Body style={{ fontWeight: '700' }}>📦 Anyag, amit vettél</Body>
                    {myMats.length === 0 ? <Sub>Nem rögzítettél anyagköltséget ehhez a feladathoz.</Sub> : null}
                    {myMats.map((m) => (
                      <View key={m.id} style={{ flexDirection: 'row', gap: S.sm }}>
                        <Body style={{ flex: 1 }}>• {m.note?.trim() || 'Anyag'} — {qtyLabel(m)}</Body>
                        <Body style={{ fontWeight: '700' }}>{ft(Number(m.amount))}</Body>
                      </View>
                    ))}
                    {myMats.length > 1 ? <Body style={{ fontWeight: '800', textAlign: 'right' }}>Összesen: {ft(myMats.reduce((x, m) => x + Number(m.amount), 0))}</Body> : null}
                    <Btn title={myMats.length ? '📦 Hiányzik valami? Anyag rögzítése' : '📦 Vettem anyagot — rögzítem'} kind="ghost" small
                      onPress={() => { setDoneAsk(false); setMatOpen(true); setOpenSig((x) => ({ ...x, mat: x.mat + 1 })); }} />
                  </View>

                  <Input label={mustExplain ? 'Mit csináltál pontosan, és miért tartott ennyi ideig? * (4 óránál hosszabb munkánál kötelező)' : 'Mit csináltál / miért tartott ennyi ideig? (nem kötelező)'}
                    value={doneNote} onChangeText={setDoneNote} multiline
                    placeholder="pl. kicseréltem a csaptelepet és a szifont; a régi csavarok be voltak rozsdásodva, anyagért is el kellett menni" />
                  <View style={{ flexDirection: 'row', gap: S.sm }}>
                    <View style={{ flex: 1 }}><Btn title="Mégse" kind="ghost" onPress={closeDone} /></View>
                    <View style={{ flex: 2 }}><Btn title="Rendben, kész ✔" onPress={() => void markDone()} disabled={busy} /></View>
                  </View>
                </View>
                );
              })() : null}
              {!failOpen ? (
                <Btn title="Nem tudom megcsinálni ⚠️" kind="ghost" small onPress={() => setFailOpen(true)} />
              ) : (
                <View style={{ gap: S.sm }}>
                  <Sub>Kötelező leírni, miért nem sikerült. Több fotót is csatolhatsz.</Sub>
                  <Input label="Indoklás *" value={failReason} onChangeText={setFailReason} multiline placeholder="pl. hiányzik az anyag / nem lehetett bejutni…" />
                  <View style={{ flexDirection: 'row', gap: S.sm }}>
                    <View style={{ flex: 1 }}><Btn title="📷 Fotó" kind="ghost" small onPress={() => void pick(true, 'fail')} /></View>
                    <View style={{ flex: 1 }}><Btn title="🖼 Galéria" kind="ghost" small onPress={() => void pick(false, 'fail')} /></View>
                  </View>
                  <PhotoThumbs local={failPhotos} onRemoveLocal={(i) => setFailPhotos((ps) => ps.filter((_, j) => j !== i))} />
                  <View style={{ flexDirection: 'row', gap: S.sm }}>
                    <View style={{ flex: 1 }}><Btn title="Mégse" kind="ghost" onPress={() => setFailOpen(false)} /></View>
                    <View style={{ flex: 1 }}><Btn title={busy ? '…' : 'Küldés'} kind="danger" onPress={() => void submitFail()} disabled={busy || failReason.trim().length < 3} /></View>
                  </View>
                </View>
              )}
            </>
          )}
        </Card>
      ) : null}

      {(isWorker && (!acked || !timing?.startedAt)) || (vs('time', isWorker).hidden && !(retroOpen && partnerEdit)) ? null : (
      <Section title="⏱ Munkaidő" defaultOpen={vs('time', isWorker).open || (vs('time', isWorker).hidden && retroOpen && partnerEdit)} viewKey={vs('time', isWorker).viewKey} plain={isWorker} openSignal={openSig.time}
        summary={timing?.startedAt ? `${fmtHours(timing.hours)}${timing.running ? ' · ● fut' : timing.finishedAt ? ' · kész' : ''}` : 'még nem kezdték el'}>
        {timing?.startedAt ? (
          <>
            <KV k="Kezdés" v={hdt(timing.startedAt)} />
            <KV k={timing.running ? 'Eddig (fut)' : 'Ledolgozott idő'} v={`${fmtHours(timing.hours)} · ${timing.days} nap`} />
            {/* a munka vége az utolsó munkamenet vége — a készre jelentés ettől független, gyakran későbbi időpont */}
            {!timing.running && sessions.some((x) => x.ended_at) ? (
              <KV k="Munka vége" v={hdt(sessions.reduce((mx, x) => (x.ended_at && x.ended_at > mx ? x.ended_at : mx), ''))} strong />
            ) : null}
            {timing.finishedAt ? <KV k="Készre jelentve" v={hdt(timing.finishedAt)} /> : null}
          </>
        ) : <Sub>Még nem kezdték el.</Sub>}
        {sessions.length > 0 ? (
          <View style={{ gap: 2 }}>
            {[...sessions].sort((a, b) => b.started_at.localeCompare(a.started_at)).slice(0, 10).map((s) => (
              <SessionEditor key={s.id} session={s} label={workerName(s.worker_id)} editable={!isWorker && !readOnly} />
            ))}
          </View>
        ) : null}
        {partnerEdit ? (
          !retroOpen ? (
            <Btn title="🕓 Munkaidő rögzítése utólag" kind="ghost" small onPress={() => setRetroOpen(true)} />
          ) : (
            <View style={{ gap: S.sm, paddingTop: S.sm, borderTopWidth: 1, borderTopColor: C.border }}>
              <Sub style={{ fontWeight: '700' }}>🕓 Utólagos rögzítés — ha a munka már megtörtént</Sub>
              <Sub>Add meg, ki és mennyit dolgozott; a bér a munkaidőből képződik (órabérnél megkezdett órák), ajánlatos feladatnál az elfogadott ajánlat. Több napot is felvihetsz egymás után; a rögzített menetek itt fent látszanak és javíthatók.</Sub>
              {assignees.length === 0
                ? <Sub style={{ color: C.warning }}>Még senkihez sincs rendelve — a „✏️ Szerkesztés” gombbal add meg, ki dolgozott.</Sub>
                : assignees.length > 1
                ? <Picker label="Ki dolgozott?" items={assignees.map((x) => ({ id: x.worker_id, name: workerName(x.worker_id) }))}
                    selectedId={retroWorker ?? assignees[0].worker_id} getId={(x) => x.id} getLabel={(x) => x.name} onSelect={setRetroWorker} placeholder="Válassz…" />
                : <Sub>Munkavállaló: <Text style={{ fontWeight: '700', color: C.text }}>{workerName(assignees[0].worker_id)}</Text></Sub>}
              <View style={{ flexDirection: 'row', gap: S.sm }}>
                <View style={{ flex: 2 }}><Input label="Nap (ÉÉÉÉ-HH-NN)" value={retroDate} onChangeText={setRetroDate} placeholder={todayISO()} /></View>
                <View style={{ flex: 1 }}><Input label="Kezdés" value={retroStart} onChangeText={setRetroStart} placeholder="07:00" /></View>
                <View style={{ flex: 1 }}><Input label="Befejezés" value={retroEnd} onChangeText={setRetroEnd} placeholder="15:00" /></View>
              </View>
              <View style={{ flexDirection: 'row', gap: S.sm }}>
                <View style={{ flex: 1 }}><Btn title="Bezár" kind="ghost" small onPress={() => setRetroOpen(false)} /></View>
                <View style={{ flex: 2 }}><Btn title="⏱ Munkaidő rögzítése" kind="secondary" small disabled={assignees.length === 0} onPress={addRetroSession} /></View>
              </View>
            </View>
          )
        ) : null}
      </Section>
      )}

      {/* ---------- részfeladatok ---------- */}
      {SUBTASKS_ENABLED && (subtasks.length > 0 || (!isWorker && active)) ? (
        <Section title="☑ Részfeladatok" defaultOpen={subtasks.some((s) => !s.done_at)}
          summary={subtasks.length ? `${subtasks.filter((s) => s.done_at).length}/${subtasks.length} kész` : 'nincs'}>
          {subtasks.map((s, i) => (
            <View key={s.id} style={{ gap: 4, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: C.border }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: S.sm }}>
                <Pressable disabled={isWorker ? !acked || !active : !active} onPress={() => void toggleSub(s)} hitSlop={8}
                  style={{ width: 26, height: 26, borderRadius: 6, borderWidth: 2, borderColor: s.done_at ? C.success : C.border, backgroundColor: s.done_at ? C.success : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={{ color: '#fff', fontWeight: '900' }}>{s.done_at ? '✓' : ''}</Text>
                </Pressable>
                <Body style={{ flex: 1, fontWeight: '600', textDecorationLine: s.done_at ? 'line-through' : 'none', color: s.done_at ? C.sub : C.text }}>{i + 1}. {s.title}</Body>
                {s.photo_required ? <Badge text={(s.photo_paths ?? []).length ? '📷 ✓' : '📷 kötelező'} color={(s.photo_paths ?? []).length ? C.success : C.warning} /> : null}
                {(isWorker ? acked && active : active) ? <Btn title={subBusy === s.id ? '…' : '📷'} kind="ghost" small disabled={subBusy === s.id} onPress={() => void addSubPhoto(s)} /> : null}
                {!isWorker && active ? <Btn title="🗑️" kind="ghost" small onPress={() => softDeleteRow('task_subtasks', s.id)} /> : null}
              </View>
              {(s.photo_paths ?? []).length ? <PhotoThumbs paths={s.photo_paths} /> : null}
              {s.done_at ? <Sub style={{ fontSize: 11 }}>kész: {hdt(s.done_at)}{s.done_by ? ` · ${profiles.find((p) => p.id === s.done_by)?.display_name ?? workers.find((w) => w.id === myWorkerId)?.name ?? ''}` : ''}</Sub> : null}
            </View>
          ))}
          {!isWorker && active ? (
            <View style={{ flexDirection: 'row', gap: S.sm, alignItems: 'flex-end' }}>
              <View style={{ flex: 1 }}><Input label="Új lépés" value={newSub} onChangeText={setNewSub} placeholder="pl. Fugázás" /></View>
              <Btn title="+ Hozzáad" kind="secondary" small onPress={addSubtask} disabled={!newSub.trim()} />
            </View>
          ) : null}
          {isWorker && !acked ? <Sub>A lépéseket a feladat elfogadása után tudod pipálni.</Sub> : null}
        </Section>
      ) : null}

      {/* ---------- ajánlat: munkavállaló ---------- */}
      {isWorker && myAssignment && !active && myAssignment.done_at && isOpenForWorker(task) && crew.length > 0 ? (
        <Card style={{ borderColor: C.accent, gap: S.sm }}>
          <Sub>A te részed kész, de a feladat még nyitva van — az embereidre továbbra is rá tudod osztani.</Sub>
          {distributionBlock}
        </Card>
      ) : null}
      {isWorker && mine && active ? (
        <Card style={{ borderColor: C.primary }}>
          <H2>💬 Ajánlat</H2>
          {mine.status === 'requested' ? (
            <>
              <Sub>Ajánlatot kértek tőled erre a munkára. Add meg, mennyiért vállalod — vagy jelezd, ha nem vállalod.</Sub>
              <Input label="Ajánlati ár (Ft)" value={quoteAmount} onChangeText={setQuoteAmount} keyboardType="numeric" placeholder="pl. 120 000" />
              <Input label="Megjegyzés" value={quoteNote} onChangeText={setQuoteNote} placeholder="opcionális (pl. anyag nélkül, 3 nap)" />
              <Btn title="Ajánlat küldése 💬" onPress={sendQuote} disabled={!quoteAmount} />
            </>
          ) : mine.status === 'submitted' ? (
            <>
              <KV k="Ajánlatod" v={ft(mine.amount ?? 0)} strong />
              {mine.note ? <Sub>{mine.note}</Sub> : null}
              <Sub>🕐 Beküldve {hdt(mine.submitted_at ?? mine.updated_at)} — visszaigazolásra vár. Ha elfogadják, a feladat a folyamatban lévők közé kerül.</Sub>
            </>
          ) : mine.status === 'accepted' ? (
            <>
              <KV k="Elfogadott ajánlatod" v={ft(mine.amount ?? 0)} strong />
              <Sub>✅ Elfogadva {hdt(mine.decided_at ?? mine.updated_at)} — a feladat a tiéd, kezdheted.</Sub>
            </>
          ) : (
            <Sub>{mine.status === 'declined' ? '✋ Nem vállaltad ezt a munkát.' : `Az ajánlatkérés lezárult${mine.decision_note ? ` — ${mine.decision_note}` : ''}.`}</Sub>
          )}
          {quoteOpenForMe ? (
            !declineOpen ? (
              <Btn title="Nem vállalom ✋" kind="ghost" onPress={() => setDeclineOpen(true)} />
            ) : (
              <View style={{ gap: S.sm }}>
                <Input label="Miért nem? (opcionális)" value={declineReason} onChangeText={setDeclineReason} placeholder="pl. nincs rá kapacitásom" />
                <View style={{ flexDirection: 'row', gap: S.sm }}>
                  <View style={{ flex: 1 }}><Btn title="Mégse" kind="ghost" onPress={() => setDeclineOpen(false)} /></View>
                  <View style={{ flex: 1 }}><Btn title="Nem vállalom" kind="danger" onPress={() => void declineQuote()} /></View>
                </View>
              </View>
            )
          ) : null}
        </Card>
      ) : null}

      {isWorker ? <>{notesBlock}{materialsBlock}</> : <>{materialsBlock}{notesBlock}{quotesPartnerBlock}</>}

      {/* ---------- partner: pénzügy ---------- */}
      {!isWorker && wage && !vs('finance', true).hidden ? (
        <Section title="💰 Pénzügy" accent defaultOpen={vs('finance', finance?.invoice_net == null).open} viewKey={vs('finance', true).viewKey}
          summary={profit == null ? `bér ${ft(wageTotal)} · nincs kiszámlázott érték` : `haszon ${ft(profit)}`}>
          {task.quote_amount != null && task.quote_accepted_at ? (
            <KV k="Bérköltség (elfogadott ajánlat)" v={ft(wageTotal)} strong />
          ) : (
            <>
              {wageShares.map(({ row: a, share, hours: hrs, actual, dayActual, amount: total, commission: comm, callout }) => {
                // a munkavállaló sora a NEKI járó (közvetítővel csökkentett) díjat mutatja, a közvetítő
                // része külön sorban áll — a kettő együtt a teljes bérköltség; párhuzamos feladatoknál
                // a nap bérének csak az erre a feladatra eső (időarányos) része, a kiszállás egyben a nap első feladatán
                // a sor a munkavállalónak járó összeg, ezért az óradíj is a neki járó (közvetítővel csökkentett) díj
                const netRate = hrs > 0 ? Math.max(0, Math.round(Number(a.applied_rate) - comm / hrs)) : Number(a.applied_rate);
                const basis = a.pay_basis === 'hourly'
                  ? (share < 1 ? `${fmtHours(actual)} → ${hrs} ó × ${ft(netRate)}` : `${hrs} ó × ${ft(netRate)}`)
                  : a.pay_basis === 'daily' ? (Number(a.day_multiplier) === 0 ? 'napi díj máshol elszámolva' : `napi díj ${ft(Number(a.applied_rate))}`) + (share < 1 ? ` · ${fmtHours(actual)} a nap ${fmtHours(dayActual)} munkaidejéből` : '')
                  : (a.pay_basis === 'project' ? 'projektdíj' : 'jelenlét') + (share < 1 ? ` · ${fmtHours(actual)} a nap ${fmtHours(dayActual)} munkaidejéből` : '');
                return (
                  <React.Fragment key={a.id}>
                    <KV
                      k={`${workerName(a.worker_id)} · ${hd(a.work_date)} · ${basis}${callout > 0 ? ` · 🚗 ${ft(callout)}` : ''}${a.paid_at ? ' ✓' : ''}`}
                      v={ft(total - comm)} />
                  </React.Fragment>
                );
              })}
              {wage.parts.filter((p) => p.amount > 0).map((p) => (
                <KV key={`run-${p.worker.id}`} k={`${wname(p.worker)} · épp fut (${fmtHours(p.hours)}, előnézet)`} v={`~${ft(p.amount)}`} />
              ))}
              {wageShares.length === 0 && wage.total === 0 ? <Sub>Még nincs könyvelt bér — a munkaidő lezárásakor képződik.</Sub> : null}
              {wageShares.some((x) => x.share < 1 && x.row.pay_basis === 'hourly') ? <Sub>Aznap ugyanott több feladaton is dolgozott: a feladat bére a rajta töltött megkezdett órák × óradíj, a kiszállási díj a nap első feladatán van.</Sub> : null}
              {wageShares.some((x) => x.share < 1 && x.row.pay_basis !== 'hourly') ? <Sub>Napi díjas munkavállaló, aznap ugyanott több feladaton dolgozott: a napi díj egyszer jár, és a feladatok közt a rajtuk töltött idő arányában oszlik meg.</Sub> : null}
              <KV k="Bérköltség eddig" v={ft(wageTotal)} strong />
            </>
          )}
          <KV k="Anyag beszerzés" v={ft(mat.cost)} />
          <KV k="Anyag továbbszámlázva" v={mat.unpriced.length ? `${ft(mat.resale)} (+${mat.unpriced.length} beárazandó)` : ft(mat.resale)} />
          <Divider />
          {invoiceStr === null || readOnly ? (
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Body>Kiszámlázott érték: <Text style={{ fontWeight: '800' }}>{finance?.invoice_net != null ? ft(finance.invoice_net) : '— nincs megadva'}</Text></Body>
              {readOnly ? null : <Btn title={finance?.invoice_net != null ? 'Módosít' : 'Megad'} kind="ghost" small onPress={() => setInvoiceStr(finance?.invoice_net != null ? String(finance.invoice_net) : '')} />}
            </View>
          ) : (
            <View style={{ flexDirection: 'row', gap: S.sm, alignItems: 'flex-end' }}>
              <View style={{ flex: 1 }}><Input label="Kiszámlázott érték (nettó Ft)" value={invoiceStr} onChangeText={setInvoiceStr} keyboardType="numeric" /></View>
              <Btn title="Mentés" small onPress={saveInvoice} />
            </View>
          )}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
            <Body style={{ fontWeight: '800' }}>Haszon</Body>
            <Text style={{ fontSize: 18, fontWeight: '800', color: profit == null ? C.sub : profit >= 0 ? C.success : C.danger }}>
              {profit == null ? 'add meg a kiszámlázott értéket' : ft(profit)}
            </Text>
          </View>
          <Sub>Haszon = kiszámlázott + továbbszámlázott anyag − bérköltség − anyag beszerzési ára.</Sub>
        </Section>
      ) : null}

      {/* ---------- vezető: ritka műveletek ---------- */}
      {!isWorker && !vs('more', false).hidden ? (
        <Section title="⋯ További műveletek" defaultOpen={vs('more', false).open} viewKey={vs('more', false).viewKey} summary={readOnly ? 'export' : active ? 'export · visszavonás · törlés' : 'export · törlés'}>
          <Btn title={xlsBusy ? 'Készül…' : '📊 Összefoglaló Excelbe'} kind="secondary" small disabled={xlsBusy} onPress={() => void exportSummary()} />
          <Btn title={xlsBusy ? 'Készül…' : '🧾 Elszámolás az ügyfél felé (Excel)'} kind="secondary" small disabled={xlsBusy} onPress={() => void exportSummary('settlement')} />
          <Btn title={xlsBusy ? 'Készül…' : '📋 Karbantartási munkalap (PDF)'} kind="secondary" small disabled={xlsBusy} onPress={() => void exportWorksheet()} />
          {canAct ? <Btn title="Feladat visszavonása" kind="ghost" small onPress={() => void cancelTask()} /> : null}
          {readOnly ? null : <Btn title="🗑️ Feladat törlése" kind="ghost" small onPress={() => void deleteTask()} />}
        </Section>
      ) : null}
    </Screen>
  );
}
