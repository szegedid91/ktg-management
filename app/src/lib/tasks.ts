import { localDateISO } from './format';
// Feladat-számítások a lokális tükörből: munkaidő, bérköltség (idő- vagy
// ajánlat-alapú), anyagköltség/továbbszámlázás, haszon.

import { TaskMaterial, TaskMaterialPricing, TaskQuote, TaskStatus, Worker, WorkerTask, WorkSession, AppSettings, Attendance } from './types';

/** Munkavállaló megjelenített neve: becenév, ha van. */
export function wname(w: { name: string; nickname?: string | null } | undefined | null): string {
  if (!w) return '?';
  return w.nickname?.trim() ? w.nickname.trim() : w.name;
}

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  assigned: 'Kiadva — elfogadásra vár',
  acknowledged: 'Elfogadva — folyamatban',
  done: 'Kész',
  failed: 'Nem sikerült',
  cancelled: 'Visszavonva',
};

export function isActiveTask(t: WorkerTask): boolean {
  return t.status === 'assigned' || t.status === 'acknowledged';
}

/** A munkavállalónak nyitott feladat: a futók és a „nem sikerült” is — az utóbbi
 *  folytatható és készre jelenthető (pl. aznap nem volt eszköz); csak a kész és
 *  a visszavont tűnik el neki. */
export function isOpenForWorker(t: WorkerTask): boolean {
  return isActiveTask(t) || (t.status === 'failed' && !t.closed_at);
}

/** Nem sikerültre jelentett, még el nem döntött feladat: a vezető teendője (kész / lezárás) */
export function isFailedOpen(t: WorkerTask): boolean {
  return t.status === 'failed' && !t.closed_at;
}

/** Kifizetetlen bér-sor, amiben a munkavállalónak tényleg jár pénz
 *  (a 0 Ft-os / csak jelenlét sorok nem számítanak) — minden képernyő ezt használja */
export function unpaidWorkerPart(a: { pay_basis: string; paid_at: string | null; amount: number | string; commission_amount: number | string }): number {
  if (a.pay_basis === 'presence' || a.paid_at) return 0;
  const part = Number(a.amount) - Number(a.commission_amount);
  return part > 0 ? part : 0;
}

/** Kifizetett nap eltérése: a kifizetéskor rögzített összeg − a mostani (újraszámolt) járandóság.
 *  Pozitív = túlfizetés (a következő kifizetésből levonandó), negatív = pótlandó hiány. */
export function paidDiff(a: { paid_at: string | null; paid_amount?: number | null; amount: number | string; commission_amount: number | string }): number {
  if (!a.paid_at || a.paid_amount == null) return 0;
  return Math.round(Number(a.paid_amount) - (Number(a.amount) - Number(a.commission_amount)));
}

/** Lejárt határidő (aktív feladatnál) */
export function isOverdue(t: WorkerTask, today: string): boolean {
  return isActiveTask(t) && !!t.due_date && t.due_date < today;
}

/** Hét kezdete (hétfő) ISO dátumból */
export function weekStartISO(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  const dow = (d.getDay() + 6) % 7; // 0 = hétfő
  d.setDate(d.getDate() - dow);
  return d.toISOString().slice(0, 10);
}

// ---------- ajánlatok ----------
export const QUOTE_STATUS_LABEL: Record<TaskQuote['status'], string> = {
  requested: 'ajánlatra vár', submitted: 'elfogadásra vár', accepted: 'elfogadva',
  rejected: 'elutasítva', declined: 'nem vállalja',
};
export const QUOTE_STATUS_COLOR: Record<TaskQuote['status'], string> = {
  requested: '#B7791F', submitted: '#2B6CB0', accepted: '#2F855A', rejected: '#C53030', declined: '#718096',
};

/** A feladat ajánlat-sorai (legfrissebb elöl). */
export function quotesOf(taskId: string, quotes: TaskQuote[]): TaskQuote[] {
  return quotes.filter((q) => q.task_id === taskId).sort((a, b) => b.requested_at.localeCompare(a.requested_at));
}

/** Egy munkavállaló legutóbbi ajánlat-sora a feladathoz (ha volt kérés). */
export function myQuote(taskId: string, workerId: string | null | undefined, quotes: TaskQuote[]): TaskQuote | null {
  if (!workerId) return null;
  return quotesOf(taskId, quotes).find((q) => q.worker_id === workerId) ?? null;
}

/** Nyitott (ajánlatra váró / beküldött) sorok a feladathoz. */
export function openQuotes(taskId: string, quotes: TaskQuote[]): TaskQuote[] {
  return quotesOf(taskId, quotes).filter((q) => q.status === 'requested' || q.status === 'submitted');
}

/** Rövid állapotcímke listákhoz. Munkavállalónál a sajátja, partnernél az
 *  összesítés (hány ajánlat vár visszaigazolásra / kire várunk). */
export function quoteLabel(task: WorkerTask, quotes: TaskQuote[], myWorkerId?: string | null): string | null {
  if (!task.quote_requested && !quotes.some((q) => q.task_id === task.id)) return null;
  if (task.quote_accepted_at) return null; // elfogadva → normál állapot
  if (myWorkerId) {
    const q = myQuote(task.id, myWorkerId, quotes);
    if (!q) return null;
    if (q.status === 'requested') return 'ajánlatkérés';
    if (q.status === 'submitted') return 'visszaigazolásra vár';
    return QUOTE_STATUS_LABEL[q.status];
  }
  // normál (nem ajánlatos) vagy már folyamatban lévő feladatnál a régi, lezárt
  // ajánlat-sorok szövege nem takarhatja el a valódi állapotot
  if (!task.quote_requested || task.status === 'acknowledged') return null;
  const open = openQuotes(task.id, quotes);
  const submitted = open.filter((q) => q.status === 'submitted');
  if (submitted.length === 1) return `ajánlat ${fmtFt(submitted[0].amount ?? 0)} · elfogadásra vár`;
  if (submitted.length > 1) return `${submitted.length} ajánlat elfogadásra vár`;
  if (open.length > 0) return 'ajánlatra vár';
  const all = quotesOf(task.id, quotes);
  if (all.length > 0) return all.every((q) => q.status === 'declined') ? 'nem vállalták — kérj új ajánlatot' : 'ajánlat elutasítva — kérj újat';
  return 'ajánlatra vár';
}

function fmtFt(n: number): string {
  return `${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} Ft`;
}

/** Egy munkamenet hossza órában (nyitottnál mostanáig). */
export function sessionHours(s: WorkSession, now = Date.now()): number {
  const start = new Date(s.started_at).getTime();
  const end = s.ended_at ? new Date(s.ended_at).getTime() : now;
  return Math.max(0, (end - start) / 3_600_000);
}

/** Több munkamenet együttes ideje ÁTFEDÉS NÉLKÜL (párhuzamos feladatoknál egy óra csak egyszer
 *  számít — a szerver is így számol bért). */
export function unionHours(list: WorkSession[], now = Date.now()): number {
  const iv = list.map((s) => [new Date(s.started_at).getTime(), s.ended_at ? new Date(s.ended_at).getTime() : now] as [number, number])
    .filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0; let curS = -1; let curE = -1;
  for (const [a, b] of iv) {
    if (curE < 0 || a > curE) { if (curE >= 0) total += curE - curS; curS = a; curE = b; }
    else if (b > curE) curE = b;
  }
  if (curE >= 0) total += curE - curS;
  return total / 3_600_000;
}

export function fmtHours(h: number): string {
  const totalMin = Math.round(h * 60);
  const hh = Math.floor(totalMin / 60);
  const mm = totalMin % 60;
  return hh > 0 ? `${hh} ó ${mm} p` : `${mm} p`;
}

/** Az ügyfél felé elszámolandó adatok ELŐTÖLTÉSE egy munkavállalóra egy feladaton, a mért munkaidőből:
 *  - hours: megkezdett órák, NAPONKÉNT felfelé kerekítve (Daniel szabálya);
 *  - actual: a ténylegesen ledolgozott idő (óra), kerekítés nélkül;
 *  - callouts: ahány napon aznap azon a helyszínen ez volt az első feladata (egy kiszállás / nap / helyszín).
 *  `workerSessions`: a munkavállaló ÖSSZES munkamenete (más feladatoké is — a „nap első feladata” ebből derül ki). */
export function billingDefaults(taskId: string, workerId: string, workerSessions: WorkSession[], now = Date.now()): { hours: number; actual: number; callouts: number } {
  const mine = workerSessions.filter((s) => s.worker_id === workerId && !(s as any).deleted_at);
  const onTask = mine.filter((s) => s.task_id === taskId);
  const days = new Map<string, WorkSession[]>();
  for (const s of onTask) { const d = localDateISO(s.started_at); days.set(d, [...(days.get(d) ?? []), s]); }
  let hours = 0; let actual = 0; let callouts = 0;
  for (const [d, list] of days) {
    const h = unionHours(list, now);
    if (h <= 0) continue;
    actual += h;
    hours += Math.ceil(Math.round(h * 1e4) / 1e4);
    const siteId = list[0].site_id;
    const first = mine.filter((s) => s.site_id === siteId && localDateISO(s.started_at) === d)
      .sort((a, b) => a.started_at.localeCompare(b.started_at))[0];
    if (first && first.task_id === taskId) callouts += 1;
  }
  return { hours, actual, callouts };
}

/** A feladat szövegében FELSOROLT külön munkák (gondolatjeles / pontozott lista), pl.
 *  „Sziasztok, - szegőléc feljött - lámpa leszakadt - lefolyó szétesett” → 3 tétel.
 *  Legalább két elválasztó kell (egyetlen „A - B” cím nem felsorolás); ha nincs felsorolás, üres tömb —
 *  ilyenkor a feladat egy egységként számol el. A bevezető („Sziasztok,”, „…az alábbiakat kérem:”) nem tétel. */
export function taskListItems(title: string, details?: string | null): string[] {
  const src = [title ?? '', details ?? ''].filter((x) => x.trim()).join('\n');
  // sor eleji gondolatjel / pont → egységes elválasztó; sortörés, tabulátor → szóköz
  const split = (x: string) => (' ' + x.replace(/(^|[\r\n])[ \t]*[–—•*·][ \t]*/g, '$1 - ').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim())
    .split(/\s[-•]\s+|\s-(?=[A-ZÁÉÍÓÖŐÚÜŰ])/);
  const parts = split(src);
  if (parts.length < 3) return [];
  const clean = (x: string) => x.trim().replace(/^[\s.,;:–—-]+|[\s.,;:–—-]+$/g, '').trim();
  const head = parts[0].trim();
  // a cím önmagában (ha a felsorolás a részletekben van) fejléc, nem tétel
  const titleIsHeading = !!(details ?? '').trim() && split(title ?? '').length === 1;
  const headIsIntro = titleIsHeading || head.length < 12 || /[:,]$/.test(head) || /alábbi|következő|felsorolt|sziasztok|kedves|tisztelt|üdv/i.test(head);
  const items = (headIsIntro ? parts.slice(1) : parts).map(clean).filter((x) => x.length >= 4)
    .map((x) => (x.length > 140 ? x.slice(0, 139).trimEnd() + '…' : x));
  return items.length >= 2 ? items.slice(0, 20) : [];
}

/** óraszám beviteli mezőből („1,5”, „2”, „ 3 óra”) — hibás / üres érték 0 */
export function parseHours(v: string): number {
  const n = Number(String(v ?? '').replace(',', '.').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 999) : 0;
}
/** megkezdett óra: minden megkezdett óra teljes óra */
export const startedHours = (h: number) => (h > 0 ? Math.ceil(Math.round(h * 1e4) / 1e4) : 0);

/** Nem órabéres (pl. napi díjas) tételnél a ledolgozott idő szövege, ha a szerver rögzítette: „ · 3 ó 45 p munkaidő”.
 *  Csak tájékoztatás — a bér napi díj marad. */
export function workedSuffix(a: { pay_basis: string; worked_hours?: number | null }): string {
  const h = Number(a.worked_hours ?? 0);
  return a.pay_basis !== 'hourly' && a.pay_basis !== 'presence' && h > 0 ? ` · ${fmtHours(h)} munkaidő` : '';
}

export interface TaskTiming {
  startedAt: string | null;
  finishedAt: string | null;
  /** összes ledolgozott idő órában (nyitott menet mostanáig) */
  hours: number;
  /** naptári napok száma, amikor dolgoztak rajta */
  days: number;
  running: boolean;
}

export function taskTiming(task: WorkerTask, sessions: WorkSession[], now = Date.now()): TaskTiming {
  const own = sessions.filter((s) => s.task_id === task.id);
  const startedAt = own.length
    ? own.reduce((min, s) => (s.started_at < min ? s.started_at : min), own[0].started_at)
    : null;
  const hours = own.reduce((sum, s) => sum + sessionHours(s, now), 0);
  const days = new Set(own.map((s) => localDateISO(s.started_at))).size;
  const running = own.some((s) => !s.ended_at);
  const finishedAt = task.done_at ?? null;
  return { startedAt, finishedAt, hours, days, running };
}

/** Bérköltség: elfogadott ajánlat → az ajánlat; különben a munkavállaló
 *  elszámolási módja szerint idő-alapú (óra / nap / projekt). */
export function taskWageCost(
  task: WorkerTask, assigneeWorkers: Worker[], sessions: WorkSession[], settings?: AppSettings | null, now = Date.now(),
): { total: number; parts: { worker: Worker; basis: string; amount: number; hours: number }[] } {
  if (task.quote_amount != null && task.quote_accepted_at) {
    return { total: Number(task.quote_amount), parts: [] };
  }
  // díj a szerverrel egyezően: saját díj, különben a céges/magánszemély alapdíj
  const rateOf = (w: Worker, k: 'hourly' | 'daily' | 'project'): number => {
    const own = (w as any)[`${k}_rate`];
    if (own != null && own !== '') return Number(own);
    return settings ? Number((settings as any)[`${w.worker_type}_${k}_rate`] ?? 0) : 0;
  };
  // fn_worker_auto_basis: a beállított mód, ha van hozzá díj; különben napi, különben óra, különben projekt
  const basisOf = (w: Worker): 'hourly' | 'daily' | 'project' => {
    const pref = (w.default_pay_basis ?? 'hourly') as 'hourly' | 'daily' | 'project';
    if (pref === 'hourly' && rateOf(w, 'hourly') > 0) return 'hourly';
    if (pref === 'daily' && rateOf(w, 'daily') > 0) return 'daily';
    if (pref === 'project' && rateOf(w, 'project') > 0) return 'project';
    if (rateOf(w, 'hourly') > 0) return 'hourly';
    if (rateOf(w, 'daily') > 0) return 'daily';
    return 'project';
  };
  const parts = assigneeWorkers.map((w) => {
    const own = sessions.filter((s) => s.task_id === task.id && s.worker_id === w.id);
    const hours = own.reduce((sum, s) => sum + sessionHours(s, now), 0);
    // megkezdett órák naponként és építkezésenként (a szerver így kerekít)
    const byDay = new Map<string, number>();
    for (const s of own) {
      const k = `${localDateISO(s.started_at)}|${s.site_id ?? ''}`;
      byDay.set(k, (byDay.get(k) ?? 0) + sessionHours(s, now));
    }
    const wholeHours = [...byDay.values()].reduce((sum, h) => sum + Math.ceil(Math.round(h * 1e4) / 1e4), 0);
    const days = new Set(own.map((s) => localDateISO(s.started_at))).size;
    const basis = basisOf(w);
    let amount = 0;
    if (basis === 'hourly') amount = wholeHours * rateOf(w, 'hourly');
    else if (basis === 'daily') amount = days * rateOf(w, 'daily');
    else amount = own.length > 0 ? rateOf(w, 'project') : 0;
    return { worker: w, basis, amount: Math.round(amount), hours };
  });
  return { total: parts.reduce((s, p) => s + p.amount, 0), parts };
}

/** Anyag összesítés; a beárazás külön (csak-partner) táblából jön. */
export function materialTotals(materials: TaskMaterial[], pricing: TaskMaterialPricing[] = []) {
  const priceOf = (m: TaskMaterial) => pricing.find((p) => p.material_id === m.id) ?? null;
  const cost = materials.reduce((s, m) => s + Number(m.amount), 0);
  const priced = materials.filter((m) => priceOf(m));
  const unpriced = materials.filter((m) => !priceOf(m));
  const resale = priced.reduce((s, m) => s + Number(priceOf(m)!.resale_net), 0);
  return { cost, resale, unpriced, priced, priceOf };
}

/** A nap bér-sorának (munkavállaló × helyszín × nap) a feladatra eső része. A bér napra és
 *  helyszínre egyben képződik; ha aznap ugyanott több feladaton is dolgozott (párhuzamos
 *  feladatok), órabérnél a feladat bére = a rajta töltött megkezdett órák × óradíj (a feladatok
 *  összege így meghaladhatja a nap tényleges bérét), napi/projektdíjnál időarányos rész. Az elfogadott
 *  ajánlatos feladat menetei nem számítanak (azt az ajánlat fizeti). A kézzel rögzített nap
 *  teljes egészében a rajta megjelölt feladaté. A kiszállási díj (helyszínenként naponta egyszer)
 *  nem oszlik meg: teljes egészében az aznap ott elsőként kezdett feladaté. */
export type TaskWageShare = {
  row: Attendance; share: number;
  /** a feladat elszámolt órái (több feladatnál: a rajta töltött megkezdett órák) */ hours: number;
  /** a feladaton aznap ott ténylegesen töltött idő (óra) */ actual: number;
  /** a nap elszámolt órái */ dayHours: number;
  /** aznap ott a feladatokon töltött összes tényleges idő (óra) — a napi/projektdíj ennek arányában oszlik */ dayActual: number;
  /** ez volt-e aznap ott az első feladat (a kiszállási díjat ez viseli) */ first: boolean;
  amount: number; commission: number; callout: number;
};
export function taskWageShares(taskId: string, attendance: Attendance[], sessions: WorkSession[], tasks: WorkerTask[]): TaskWageShare[] {
  const quoted = new Set(tasks.filter((t) => t.quote_accepted_at).map((t) => t.id));
  const closed = sessions.filter((s) => s.ended_at && !s.deleted_at);
  const key = (w: string, site: string | null, day: string) => `${w}|${site ?? ''}|${day}`;
  // a feladat menetei által érintett napok
  const days = new Set(closed.filter((s) => s.task_id === taskId).map((s) => key(s.worker_id, s.site_id, localDateISO(s.started_at))));
  const out: TaskWageShare[] = [];
  for (const a of attendance) {
    if (a.deleted_at) continue;
    const k = key(a.worker_id, a.site_id, a.work_date);
    let share = 0, actual = 0, dayActual = 0, first = a.task_id === taskId;
    if (a.source !== 'session') share = a.task_id === taskId ? 1 : 0;
    else if (a.task_id === taskId || days.has(k)) {
      const ds = closed.filter((s) => key(s.worker_id, s.site_id, localDateISO(s.started_at)) === k && !(s.task_id && quoted.has(s.task_id)));
      // feladatonként az átfedő meneteket egyesítjük (egy véletlenül kétszer rögzített időszak ne számítson duplán);
      // a nap összes ideje = a feladatok idejének összege (párhuzamos feladatoknál mindegyik a saját idejével)
      const byTask = new Map<string, WorkSession[]>();
      for (const x of ds) { const g = x.task_id ?? `none:${x.id}`; byTask.set(g, [...(byTask.get(g) ?? []), x]); }
      const total = [...byTask.values()].reduce((x, list) => x + unionHours(list) * 3600000, 0);
      const mine = unionHours(byTask.get(taskId) ?? []) * 3600000;
      share = total > 0 ? mine / total : (a.task_id === taskId ? 1 : 0);
      actual = mine / 3600000;
      dayActual = total / 3600000;
      // a kiszállási díj a napra egyszer jár: az aznap ott elsőként kezdett feladat viseli
      const earliest = ds.slice().sort((x, y) => x.started_at.localeCompare(y.started_at))[0];
      first = earliest ? earliest.task_id === taskId : a.task_id === taskId;
    }
    if (share <= 0) continue;
    const calloutFee = Number(a.callout_fee ?? 0);
    const callout = share >= 1 || first ? calloutFee : 0;
    const dayHours = Number(a.hours ?? 0);
    if (share < 1 && a.pay_basis === 'hourly' && dayHours > 0) {
      // órabéres, több feladat aznap ugyanott: a feladat bére = a rajta töltött MEGKEZDETT órák × óradíj
      // (Daniel szabálya: minden megkezdett óra egy óra), a közvetítő része ugyanilyen arányban
      const taskHours = Math.max(1, Math.ceil(Math.round(actual * 10000) / 10000));
      const rate = a.applied_rate != null ? Number(a.applied_rate) : (Number(a.amount) - calloutFee) / dayHours;
      out.push({ row: a, share, hours: taskHours, actual, dayHours, dayActual, first,
        amount: Math.round(taskHours * rate) + callout, commission: Math.round(Number(a.commission_amount ?? 0) * taskHours / dayHours), callout });
      continue;
    }
    const r = (n: number) => Math.round(n * share);
    out.push({ row: a, share, hours: Math.round(dayHours * share * 100) / 100, actual, dayHours, dayActual, first,
      amount: r(Number(a.amount) - calloutFee) + callout, commission: r(Number(a.commission_amount ?? 0)), callout });
  }
  return out.sort((x, y) => x.row.work_date.localeCompare(y.row.work_date));
}

/** Haszon = kiszámlázott + továbbszámlázott anyag − bér − anyag beszerzési ár */
export function taskProfit(invoiceNet: number | null | undefined, wage: number, materials: TaskMaterial[], pricing: TaskMaterialPricing[]): number | null {
  if (invoiceNet == null) return null;
  const m = materialTotals(materials, pricing);
  return Number(invoiceNet) + m.resale - wage - m.cost;
}

/**
 * Többemberes feladat készre jelentésekor: kik tartják még nyitva a feladatot a most készre jelentetteken kívül.
 * Daniel szabálya: ha egy vállalkozó kiosztotta a feladatot az embereinek, a vállalkozó saját sora nem tartja
 * nyitva — amikor a kiosztott emberei mind készre jelentették, a feladat kész (a szerver a vállalkozó sorát is
 * késznek jelöli, munkaóra nélkül, így az ügyfél-elszámolásban nem duplázódik az órájuk).
 */
export function pendingOthersAfterDone<A extends { worker_id: string; done_at?: string | null }>(
  assignees: A[], mineIds: Set<string>, myBossId: string | null | undefined,
): A[] {
  return assignees.filter((a) => !mineIds.has(a.worker_id) && !a.done_at && a.worker_id !== (myBossId ?? null));
}
