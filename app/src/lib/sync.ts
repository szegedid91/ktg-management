// Szinkronmotor: outbox feltolása + változások lehúzása updated_at kurzorral.
// Fut: app-induláskor, előtérbe kerüléskor, minden írás után és 30 mp-enként.

import { supabase, ensureFreshSession } from './supabase';
import { store, OutboxOp, opRowIds } from './store';
import { logError, errInfo, flushErrlog, setErrlogUser } from './errlog';
import { SYNC_TABLES, SyncTable } from './types';
import { notify } from './dialogs';

let syncing = false;
let runAgain = false; // írás érkezett futó szinkron közben → a végén újrafutunk
let timer: ReturnType<typeof setInterval> | null = null;
const statusListeners = new Set<(s: SyncStatus) => void>();

export interface SyncStatus {
  syncing: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  pendingOps: number;
  failedOps: number;
}

const status: SyncStatus = { syncing: false, lastSyncAt: null, lastError: null, pendingOps: 0, failedOps: 0 };

function notifyStatus() {
  status.pendingOps = store.outboxSize();
  status.failedOps = store.getFailed().length;
  statusListeners.forEach((l) => l({ ...status }));
}

export function subscribeSyncStatus(l: (s: SyncStatus) => void): () => void {
  statusListeners.add(l);
  l({ ...status });
  return () => statusListeners.delete(l);
}

/** Hálózati hiba (offline) vs. szerver által elutasított művelet megkülönböztetése */
function isNetworkError(err: any): boolean {
  const msg = String(err?.message ?? err ?? '');
  // „Load failed”: az iOS Safari hálózati hibája (pl. az app a háttérbe került kérés közben)
  return /network|fetch|timeout|abort|Failed to fetch|Load failed|ERR_/i.test(msg);
}

/** Végleges üzleti elutasítás (RLS, constraint, trigger, séma) — nincs értelme
 *  újrapróbálni. Minden más (5xx, rate limit, kapcsolat, lejárt token) átmeneti. */
function isRejection(err: any): boolean {
  const code = String(err?.code ?? '');
  // PG hibaosztályok: 22 adathiba, 23 constraint, 42 jogosultság/séma,
  // P0 raise exception; PGRST1xx/2xx a PostgREST kérés-/sémahibái
  // (PGRST0xx kapcsolati, PGRST3xx JWT hibák: átmenetiek)
  return /^(22|23|42|P0)/.test(code) || /^PGRST[12]/.test(code);
}

/** Néhány táblát maszkoló nézeten át olvasunk (a profilok érzékeny
 *  oszlopai csak a sajátnál / partnernek látszanak; a jelenlét és a munkavállalók
 *  pénzadatai munkavállalói fióknak egyáltalán nem mennek le). */
const READ_SOURCE: Partial<Record<SyncTable, string>> = { profiles: 'profiles_v', workers: 'workers_v', attendance: 'attendance_v', worker_tasks: 'worker_tasks_v' };
const sourceOf = (table: SyncTable) => READ_SOURCE[table] ?? table;

/** Elutasított művelet visszagörgetése: az érintett sorok szerver-állapotának
 *  visszatöltése, hogy az optimista lokális változat ne ragadjon bent. */
async function rollbackOp(op: OutboxOp): Promise<void> {
  const targets: { table: SyncTable; id: string }[] = [];
  if (op.kind === 'upsert' && op.table && op.row) targets.push({ table: op.table, id: String(op.row.id) });
  if (op.kind === 'update' && op.table && op.id) targets.push({ table: op.table, id: op.id });
  if (op.kind === 'rpc' && op.touched?.length) targets.push(...op.touched);
  if (op.kind === 'rpc' && !op.touched?.length) {
    const table: SyncTable = op.fn === 'mark_invoice_paid' ? 'invoices'
      : op.fn === 'delete_site' ? 'sites'
      : op.fn === 'worker_task_action' ? 'worker_tasks'
      : (op.fn === 'accept_task_quote' || op.fn === 'reject_task_quote') ? 'task_quotes'
      : 'attendance';
    const ids: string[] = op.args?.p_ids ?? (op.args?.p_id ? [op.args.p_id] : []);
    ids.forEach((id) => targets.push({ table, id }));
  }
  for (const t of targets) {
    try {
      const { data, error } = await supabase.from(sourceOf(t.table)).select('*').eq('id', t.id).maybeSingle();
      if (error) continue; // offline vagy átmeneti — a következő pull rendezi
      if (data) store.putServer(t.table, data as any);
      else store.removeLocal(t.table, t.id); // a szerver el sem fogadta a beszúrást
    } catch {
      // nem kritikus — a lista frissítésnél helyreáll
    }
  }
}

/** Az elutasított művelet naplózható kivonata (érzékeny mezők és nagy tartalom nélkül). */
function opSummary(op: OutboxOp): Record<string, any> {
  const clean = (o: any) => {
    if (!o || typeof o !== 'object') return o;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(o)) {
      if (/bank|password|token|secret|email|phone|name|note|body|address|iban|tax/i.test(k)) continue;
      out[k] = typeof v === 'string' && v.length > 200 ? `${v.slice(0, 200)}…` : v;
    }
    return out;
  };
  return { kind: op.kind, table: op.table, id: op.id, fn: op.fn, row: clean(op.row), patch: clean(op.patch), args: clean(op.args) };
}

async function pushOp(op: OutboxOp): Promise<'done' | 'offline' | 'rejected'> {
  try {
    if (op.kind === 'upsert') {
      const { error } = await supabase.from(op.table!).upsert(op.row!);
      if (error) throw error;
    } else if (op.kind === 'update') {
      // a módosított sort visszakérjük: ha a szerver 0 sort módosított (jogosultsági szabály szűrte ki, vagy
      // a sor már nincs), az eddig CSENDBEN veszett el — a készüléken az új érték maradt, a szerveren a régi
      const { data, error } = await supabase.from(op.table!).update(op.patch!).eq('id', op.id!).select('id');
      if (error) throw error;
      if (!data || data.length === 0) {
        throw Object.assign(new Error('A szerver nem engedte a módosítást (nincs rá jogosultságod, vagy a tétel már nem létezik).'), { code: '42501' });
      }
    } else {
      const { error } = await supabase.rpc(op.fn!, op.args ?? {});
      if (error) throw error;
    }
    return 'done';
  } catch (err: any) {
    const what = op.kind === 'rpc' ? `rpc ${op.fn}` : `${op.kind} ${op.table}`;
    if (isRejection(err)) {
      const code = String(err?.code ?? '');
      const msg = String(err?.message ?? err);
      // jogosultsági hiba (42501): lehet, hogy a kérés lejárt tokennel, névtelenül ment ki (lásd
      // ensureFreshSession) — ilyenkor a „nincs jogosultság” NEM a szerver döntése a műveletről. A műveletet
      // ezért csak akkor tekintjük elutasítottnak, ha érvényes belépéssel, másodszor is ugyanezt kapjuk;
      // addig a sorban marad (különben a munkavállaló offline rögzített adata elveszne).
      if (code === '42501' || /permission denied|row-level security/i.test(msg)) {
        const session = await ensureFreshSession();
        if (!session) return 'offline';
        if (!op.authRetried) { store.markOpAuthRetry(op.opId); return 'offline'; }
      }
      store.markOpError(op.opId, msg, code);
      // a „már lezárt / már elfogadott” elutasítást csendben kezeljük (isStaleRejection) — nem hiba, nem naplózzuk
      if (!STALE_RE.test(msg)) logError('sync-rejected', `${what}: ${msg}`, { ...errInfo(err), op: opSummary(op) });
      return 'rejected';
    }
    // hálózati vagy átmeneti szerverhiba → az op a sorban marad, retry később
    if (!isNetworkError(err)) {
      // szerver-oldali (nem hálózati) átmeneti hiba: számoljuk; sok egymás utáni után a művelet a
      // „sikertelen” listába kerül, hogy ne tartsa fel örökre a mögötte állókat (a UI bannert mutat)
      const n = store.bumpOpAttempt(op.opId, String(err?.message ?? err));
      logError('sync-retry', `${what}: ${String(err?.message ?? err)}`, { ...errInfo(err), attempt: n, op: opSummary(op) });
      if (n >= 30) return 'rejected';
    }
    return 'offline';
  }
}

/** Olyan elutasítás, amit a felhasználó nem tud „megjavítani”: a szerver sora időközben továbblépett
 *  (lezárt munkaidő, már elfogadott / lezárt feladat) — az elavult helyi művelet eldobható. */
const STALE_RE = /Lezárt munkamenet már nem módosítható|már le van zárva|már elfogadták/i;
function isStaleRejection(op: OutboxOp): boolean {
  return STALE_RE.test(String(op.lastError ?? ''));
}

/** Üzleti elutasítás: a szerver szabálya (P0001), egyediség / megszorítás (23xxx) vagy jogosultság (42501)
 *  tiltotta — ezen az újrapróbálás nem segít, a felhasználónak az adatot kell másképp rögzítenie. */
function isBusinessRejection(op: OutboxOp): boolean {
  return /^(P0|23|42501)/.test(String(op.lastCode ?? ''));
}

/** Egyszeri takarítás (2026-10-16): a korábban „sikertelen” listában ragadt, üzleti okból elutasított
 *  műveletek (pl. átfedő munkaidő) a sávban hetekig ott maradtak, és az „Újrapróbálás” újra és újra
 *  ugyanazt a hibát adta — ezeket eldobjuk, a szerver állapotát visszatöltjük. */
async function cleanupStaleFailed(): Promise<void> {
  const MARK = 'failed-cleanup-2026-10-16';
  if (store.getCursor('failed:cleanup') === MARK) return;
  const failed = store.getFailed();
  for (const op of failed) { store.discardFailed(op.opId); await rollbackOp(op); }
  store.setCursor('failed:cleanup', MARK);
  if (failed.length) notify('Elutasított módosítások törölve', `${failed.length} korábban elutasított módosítás kikerült a sorból (pl. ütköző munkaidő). A szerver szerinti állapot áll vissza; ha valamelyik mégis kell, rögzítsd újra.`);
}

async function pushOutbox(): Promise<boolean> {
  for (const op of store.peekOutbox()) {
    const result = await pushOp(op);
    if (result === 'offline') {
      // a sor eleje elakadt: a lehúzás ettől függetlenül megy (a függő sorokat a tükör védi)
      status.lastError = op.attempts && op.attempts >= 3 ? `Egy művelet nem megy fel (${op.attempts}. próba): ${op.lastError ?? ''}`.trim() : status.lastError;
      return false;
    }
    if (result === 'done') store.removeOp(op.opId);
    if (result === 'rejected') {
      if (op.kind === 'upsert' && op.table === 'work_sessions' && /csak most indítható/i.test(String(op.lastError ?? ''))) {
        // késve (napokkal később) szinkronizált offline munkaidő: a szerver nem fogad el visszadátumozott indítást —
        // a kimaradt időszakot jelentjük, a vezetők értesítést kapnak, és kézzel rögzítik
        const r = op.row as any;
        await Promise.resolve(supabase.rpc('report_missed_session', { p_site: r.site_id ?? null, p_task: r.task_id ?? null, p_started: r.started_at, p_ended: r.ended_at ?? null }))
          .catch(() => {});
        store.removeOp(op.opId);
        await rollbackOp(op);
        status.lastError = 'Egy korábbi munkaidőd nem rögzült (a készülék késve szinkronizált) — a vezető értesítést kapott, és kézzel rögzíti.';
        continue;
      }
      if (isStaleRejection(op)) {
        // a szerver állapota már „előrébb jár” (pl. a vezető közben lezárta a munkaidőt): a helyi
        // módosításnak nincs értelme — csendben eldobjuk és a szerver sorát töltjük vissza (nincs banner,
        // nincs végtelen „Újrapróbálás”)
        store.removeOp(op.opId);
        await rollbackOp(op);
        continue;
      }
      if (isBusinessRejection(op)) {
        // üzleti szabály / megszorítás / jogosultság: az újrapróbálás ugyanígy bukna — a módosítást
        // eldobjuk, a szerver állapotát visszatöltjük, és EGYSZER, érthetően szólunk (nincs beragadó sáv)
        store.removeOp(op.opId);
        await rollbackOp(op);
        // a feladatot a vezető időközben törölte (a szerver „nem található”-val utasít el): ezt mondjuk ki, ne
        // általános hibát — a törlésről külön értesítés is jön (fn_notify_task_deleted)
        if (/A feladat nem található/i.test(String(op.lastError ?? ''))) {
          notify('A feladatot időközben törölték', 'A vezető törölte a feladatot, ezért a rá vonatkozó módosításod (pl. kész, munkaidő, anyag) nem került mentésre. Részletek az értesítéseknél.');
          continue;
        }
        notify('A szerver nem fogadta el a módosítást', `${op.lastError ?? ''}\n\nA módosítás nem került mentésre, a korábbi állapot maradt. Ha mégis kell, nézd meg az ütköző tételt, és próbáld újra.`);
        continue;
      }
      // technikai hiba (séma, kérés): sikertelen listába kerül (a UI bannert mutat), az optimista lokális
      // állapotot visszagörgetjük
      store.moveOpToFailed(op.opId);
      status.lastError = op.lastError ?? 'Egy műveletet a szerver elutasított.';
      await rollbackOp(op);
    }
  }
  return true;
}

/** A profiloknak nincs „törölve” jelölése: a Supabase-ben törölt fiók sora
 *  egyszerűen eltűnik, amiről a növekményes lehúzás nem értesül. Ezért a
 *  profilokat minden körben összevetjük a szerver teljes listájával, és ami
 *  ott már nincs, azt helyben is töröljük (a tábla kicsi, ez olcsó). */
async function reconcileProfiles(): Promise<void> {
  await reconcileTable('profiles');
}

/** Egy tábla helyi tükrének összevetése a szerver azonosító-listájával: ami a
 *  szerveren már fizikailag nincs (végleges takarítás, vagy a jogosultság
 *  megszűnt), az helyben is eltűnik. A növekményes lehúzás ezt nem látja. */
async function reconcileTable(table: SyncTable): Promise<void> {
  const alive = new Set<string>();
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase.from(sourceOf(table)).select('id').order('id').range(from, from + page - 1);
    if (error || !data) return; // offline / átmeneti hiba: most nem törlünk semmit
    data.forEach((r: any) => alive.add(String(r.id)));
    if (data.length < page) break;
  }
  const pendingIds = new Set(store.peekOutbox().flatMap((op) => opRowIds(op, table)));
  for (const row of store.getAll(table) as any[]) {
    const id = String(row.id);
    if (!alive.has(id) && !pendingIds.has(id)) store.removeLocal(table, id);
  }
}

let lastFullReconcile = 0;
const RECONCILE_EVERY_MS = 10 * 60_000;

/** Minden tábla egyeztetése — app-induláskor, majd 10 percenként. */
async function reconcileAll(): Promise<void> {
  if (Date.now() - lastFullReconcile < RECONCILE_EVERY_MS) return;
  lastFullReconcile = Date.now();
  for (const table of SYNC_TABLES) {
    if (table === 'profiles') continue; // minden körben megy
    await reconcileTable(table);
  }
}

// egyszeri teljes újratöltés egy táblára (a jel változásakor): pl. a worker_tasks_v mostantól
// „törölve” jelzést ad a törölt / levett feladathoz — a régen szinkronizált, elavult példányokat
// csak a kurzor visszaállításával lehet lecserélni a készüléken
// 2026-10-05: az utólag (régebbi feladatra) kiosztott feladat sora nem jött le a munkavállalóhoz — a szerver
// javítása mellé egyszeri teljes újratöltés kell, hogy a már kimaradt feladatok is megérkezzenek
// 2026-10-06: a profilok új „aktív” jelzőt kaptak (chat megemlítés-ajánló) — a régen letöltött, azóta nem
// változott profilsorokban ez hiányzik, ezért egyszer teljesen újratöltjük őket
const RESYNC_MARKS: Partial<Record<SyncTable, string>> = {
  worker_tasks: 'assign-2026-10-05', task_assignees: 'assign-2026-10-05', task_subtasks: 'assign-2026-10-05', task_notes: 'assign-2026-10-05',
  profiles: 'mentionable-2026-10-07',
  // 2026-10-11: a más vezető által rögzített tételek módosítása eddig csendben bukhatott (a készüléken az
  // új érték maradt) — az érintett táblák egyszeri teljes újratöltése helyreállítja a szerver állapotát
  sites: 'rls-2026-10-11', external_people: 'rls-2026-10-11', equipment: 'rls-2026-10-11', equipment_moves: 'rls-2026-10-11',
  expense_categories: 'rls-2026-10-11', expenses: 'rls-2026-10-11', expense_photos: 'rls-2026-10-11',
  invoices: 'rls-2026-10-11', attendance: 'rls-2026-10-11', settlements: 'rls-2026-10-11',
};

/** Munkavállalónál újonnan láthatóvá vált feladatok (most osztották rá / visszarakták): a hozzájuk tartozó
 *  régebbi sorok (a többi kiosztott, a lépések, a megjegyzések) időbélyege nem változott, a növekményes
 *  lehúzás nem hozná le őket — ezeket feladat szerint, célzottan kérjük le. */
const TASK_DEP_TABLES: SyncTable[] = ['task_assignees', 'task_subtasks', 'task_notes'];
async function pullTaskDeps(taskIds: string[], gen: number): Promise<void> {
  for (let i = 0; i < taskIds.length; i += 100) {
    const chunk = taskIds.slice(i, i + 100);
    for (const table of TASK_DEP_TABLES) {
      const { data, error } = await supabase.from(sourceOf(table)).select('*').in('task_id', chunk).range(0, 4999);
      if (error) throw error;
      if (store.generation !== gen) return;
      if (data?.length) store.putManyLocal(table, data as any[], true);
    }
  }
}

async function pullTable(table: SyncTable, userId?: string): Promise<void> {
  const gen = store.generation; // kijelentkezés/fiókváltás közben megszakad
  const mark = RESYNC_MARKS[table];
  const needFull = !!mark && store.getCursor(`${table}:mark`) !== mark;
  const cursor = needFull ? '1970-01-01T00:00:00Z' : store.getCursor(table);
  // 60 mp átfedés: az updated_at a tranzakció KEZDETE, a commit később jöhet — egy hosszabb művelet
  // sora különben kimaradhatna, ha a kurzor már túlszaladt rajta (az újratöltés idempotens upsert)
  const since = new Date(Math.max(0, new Date(cursor).getTime() - 60_000)).toISOString();
  const page = 1000;
  let maxTs = cursor;
  let lastTs: string | null = null;
  let lastId: string | null = null;
  // munkavállalónál: mely feladatok jelentek meg most (eddig nem voltak meg helyben, vagy töröltként álltak)
  const appeared: string[] = [];
  const trackAppeared = table === 'worker_tasks' && !!userId && cursor !== '1970-01-01T00:00:00Z'
    && !!(store.getAll('profiles') as any[]).find((p) => p.id === userId)?.worker_id;
  for (;;) {
    // (updated_at, id) szerinti keyset-lapozás: offset helyett az utolsó sor után folytatjuk, így a
    // lapozás közben módosuló sorok sem tolnak el semmit
    let q = supabase.from(sourceOf(table)).select('*');
    q = lastTs && lastId
      ? q.or(`updated_at.gt.${lastTs},and(updated_at.eq.${lastTs},id.gt.${lastId})`)
      : q.gte('updated_at', since);
    const { data, error } = await q.order('updated_at', { ascending: true }).order('id', { ascending: true }).range(0, page - 1);
    if (error) throw error;
    if (store.generation !== gen) return; // közben törölték a tárat: nem írunk vissza
    if (!data || data.length === 0) break;
    if (trackAppeared) {
      for (const r of data as any[]) {
        if (r.deleted_at) continue;
        const local = store.get(table, String(r.id)) as any;
        if (!local || local.deleted_at) appeared.push(String(r.id));
      }
    }
    store.putManyLocal(table, data as any[], true);
    const last = data[data.length - 1] as any;
    lastTs = String(last.updated_at); lastId = String(last.id);
    if (lastTs > maxTs) maxTs = lastTs;
    if (data.length < page) break;
  }
  if (store.generation !== gen) return;
  // előbb a függő sorok: ha ez megszakad (hálózat), a kurzor nem lép, és a következő körben újra megpróbáljuk
  if (appeared.length) await pullTaskDeps([...new Set(appeared)], gen);
  if (store.generation !== gen) return;
  if (maxTs !== cursor) store.setCursor(table, maxTs);
  if (needFull && mark) store.setCursor(`${table}:mark`, mark);
}

// A munkavállaló kész feladatainak időablaka (vezetői beállítás, alap 35 nap). Ha a vezető átállítja
// (vagy a készülék még nem ismeri), a feladatokhoz kötött táblákat egyszer teljesen újratöltjük: a
// korábban eltűnt, most újra látható feladatok és a lépéseik / megjegyzéseik régi időbélyegűek, a
// növekményes lehúzás nem hozná le őket.
const DONE_WINDOW_TABLES: SyncTable[] = ['worker_tasks', 'task_assignees', 'task_subtasks', 'task_notes'];
const DONE_WINDOW_EVERY_MS = 2 * 60_000;
let doneWindowChecked = { at: 0, gen: -1 };

/** Hány napig látja a munkavállaló a kész feladatait (a legutóbbi szinkron szerint). */
export function workerDoneDays(): number {
  const n = Number(store.getCursor('done_window:days'));
  return Number.isFinite(n) ? n : 35;
}

async function checkDoneWindow(userId: string): Promise<void> {
  if (doneWindowChecked.gen === store.generation && Date.now() - doneWindowChecked.at < DONE_WINDOW_EVERY_MS) return;
  const gen = store.generation;
  const { data, error } = await Promise.resolve(supabase.rpc('fn_worker_done_window')).catch((e: any) => ({ data: null, error: e }));
  if (error || !data || store.generation !== gen) return; // offline / régi szerver: marad minden, ahogy volt
  doneWindowChecked = { at: Date.now(), gen };
  const mark = String((data as any).changed_at ?? '');
  const days = String(Number((data as any).days ?? 35));
  if (store.getCursor('done_window:days') !== days) store.setCursor('done_window:days', days);
  if (store.getCursor('done_window:mark') === mark) return;
  // vezetőnél nincs időablak (mindent lát): nála csak a jelet jegyezzük fel
  const isWorker = !!(store.getAll('profiles') as any[]).find((p) => p.id === userId)?.worker_id;
  if (isWorker) for (const t of DONE_WINDOW_TABLES) store.setCursor(t, '1970-01-01T00:00:00Z');
  store.setCursor('done_window:mark', mark);
}

let current: Promise<void> | null = null;

/** A folyamatban lévő szinkron vége (kijelentkezésnél megvárjuk). */
export function waitIdle(): Promise<void> { return current ?? Promise.resolve(); }

/** Kijelentkezés előtt: csak a függő műveletek feltolása — lehúzás és
 *  egyeztetés nélkül, legfeljebb timeoutMs-ig várva. (A teljes szinkron
 *  minden táblát lehúzott és egyeztetett, ettől volt lassú a kilépés.) */
export async function flushOutbox(timeoutMs = 4000): Promise<void> {
  const work = (async () => {
    await waitIdle();
    if (store.outboxSize() === 0) return;
    current = (async () => { try { await pushOutbox(); } catch { /* offline: a sor a tárban marad, de kilépéskor törlődik */ } })()
      .finally(() => { current = null; });
    await current;
  })();
  await Promise.race([work, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
}

export function syncNow(): Promise<void> {
  if (current) { runAgain = true; return current; }
  current = runSync().finally(() => { current = null; });
  return current;
}

/** egymás utáni „permission denied” lehúzási hibák száma (az első csendes újrapróbálás) */
let permDeniedStreak = 0;

async function runSync(): Promise<void> {
  // a zárat azonnal (szinkron módon) fogjuk: két egyidejű hívás ne futtassa kétszer az outboxot
  syncing = true;
  await store.whenLoaded(); // a diszk-állapot betöltése előtt nem szinkronizálunk
  // lejárt vagy perceken belül lejáró token (a háttérben nyugvó böngésző nem frissítette): előbb frissítünk.
  // Ha nincs érvényes belépés (nincs bejelentkezve, vagy a token lejárt és a frissítés most nem sikerült),
  // ez a kör kimarad: a kérések névtelenül mennének ki, a szerver „permission denied”-del felelne, és a
  // sorban álló műveletek tévesen elutasítottnak látszanának. A következő kör (30 mp) újrapróbálja.
  const fresh = await ensureFreshSession();
  if (!fresh) { syncing = false; return; }
  const sess = { session: fresh };
  const gen = store.generation;

  status.syncing = true;
  notifyStatus();
  try {
    await cleanupStaleFailed();
    const pushed = await pushOutbox();
    // a lehúzás akkor is fut, ha egy művelet elakadt (átmeneti szerverhiba): a többi adat frissüljön;
    // a függő sorokat a tükör nem írja felül. Ha tényleg offline vagyunk, a lehúzás hálózati hibával áll meg.
    {
      await checkDoneWindow(sess.session.user.id);
      for (const table of SYNC_TABLES) {
        await pullTable(table, sess.session.user.id);
        if (table === 'profiles') await reconcileProfiles();
      }
      if (store.generation !== gen) return;
      await reconcileAll();
      status.lastSyncAt = new Date().toISOString();
      permDeniedStreak = 0;
      if (pushed) status.lastError = null;
      // a naplózó a felhasználó nevével jelent (e-mail nélkül); a helyben várakozó hibák is most mennek fel
      setErrlogUser((store.getAll('profiles') as any[]).find((p) => p.id === sess.session.user.id)?.display_name ?? null);
      void flushErrlog();
      // régi, olvasott értesítések ne duzzasszák a lokális tárat
      const cutoff = new Date(Date.now() - 30 * 864e5).toISOString();
      store.prune('notification_queue', (r) => !!r.read_at && String(r.read_at) < cutoff);
      // függő push-értesítések kiküldése (legfeljebb percenként)
      import('./push').then((m) => m.drainPushQueue()).catch(() => {});
    }
  } catch (err: any) {
    const code = String(err?.code ?? '');
    if (code === 'PGRST303' || /JWT expired/i.test(String(err?.message ?? ''))) {
      // lejárt token menet közben: frissítünk és hamarosan újra próbáljuk — ez nem hiba, nem naplózzuk
      await supabase.auth.refreshSession().catch(() => {});
      runAgain = true;
    } else if ((code === '42501' || /permission denied/i.test(String(err?.message ?? ''))) && permDeniedStreak++ === 0) {
      // „permission denied” a lehúzásnál: jellemzően a token a kör közben járt le, és egy kérés névtelenül
      // ment ki — frissítünk és újrapróbáljuk; csak akkor naplózzuk, ha rögtön utána megismétlődik
      await ensureFreshSession();
      runAgain = true;
    } else {
      status.lastError = isNetworkError(err) ? null : String(err?.message ?? err);
      if (!isNetworkError(err)) logError('sync', String(err?.message ?? err), errInfo(err));
    }
  } finally {
    syncing = false;
    status.syncing = false;
    notifyStatus();
    if (runAgain) {
      runAgain = false;
      void syncNow(); // közben új írás érkezett — azonnal feltoljuk
    }
  }
}

export function startSyncLoop() {
  if (timer) return;
  timer = setInterval(() => { void syncNow(); }, 30_000);
  void syncNow();
}

export function stopSyncLoop() {
  if (timer) { clearInterval(timer); timer = null; }
}
