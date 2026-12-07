-- Feladat „feltöltöttnek” jelölése (Daniel kérése, 2026-12-07): a vezető megjelöli, hogy a kész feladat elszámolása
-- és munkalapja már felment az ügyfél rendszerébe — ezeket az elszámolás-exportnál ki lehet hagyni, hogy ne töltsük le
-- (és ne küldjük el) újra. Csak vezető állíthatja; a munkavállaló a saját feladatát frissítheti, de ezt a két mezőt nem.
alter table public.worker_tasks
  add column if not exists uploaded_at timestamptz,
  add column if not exists uploaded_by uuid references auth.users(id) on delete set null;

create index if not exists worker_tasks_uploaded_idx on public.worker_tasks (uploaded_at) where uploaded_at is not null;

create or replace function public.fn_guard_task_uploaded()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.uploaded_at is distinct from old.uploaded_at or new.uploaded_by is distinct from old.uploaded_by then
    -- auth.uid() nélkül (service role, szerveroldali munka) átmegy; bejelentkezett munkavállaló nem
    if auth.uid() is not null and not public.fn_is_partner() then
      raise exception 'A feltöltött jelölést csak vezető állíthatja.' using errcode = '42501';
    end if;
    if new.uploaded_at is not null and new.uploaded_by is null then new.uploaded_by := auth.uid(); end if;
    if new.uploaded_at is null then new.uploaded_by := null; end if;
  end if;
  -- újranyitás (kész → nyitott): a jelölés lekerül, mert a feladat megint elszámolásra vár
  if old.status = 'done' and new.status <> 'done' and new.uploaded_at is not null and new.uploaded_at is not distinct from old.uploaded_at then
    new.uploaded_at := null; new.uploaded_by := null;
  end if;
  return new;
end $$;

drop trigger if exists trg_task_uploaded_guard on public.worker_tasks;
create trigger trg_task_uploaded_guard before update on public.worker_tasks
  for each row execute function public.fn_guard_task_uploaded();

-- az app a worker_tasks_v nézetből olvas (sync READ_SOURCE): az új mezők a nézetbe is kellenek — csak vezetőnek, a
-- munkavállaló nem látja (nála null); a tombstone-ágban is null. (A 20261005000106 nézet + két oszlop a végén.)
create or replace view public.worker_tasks_v
with (security_barrier = true, security_invoker = false) as
with me as (select public.fn_is_partner() as partner, public.fn_my_worker_id() as wid, public.fn_my_visible_task_ids() as vis,
                   (select worker_done_visible_days from public.app_settings where id = 1) as days)
select t.id, t.worker_id, t.site_id, t.code, t.title, t.details, t.status, t.acknowledged_at, t.done_at,
       t.fail_reason, t.fail_photo_path, t.created_by, t.created_at,
       case when me.partner then t.updated_at else greatest(t.updated_at, mine.updated_at) end as updated_at, t.deleted_at,
       t.quote_requested,
       case when me.partner then t.quote_amount end as quote_amount,
       case when me.partner then t.quote_note end as quote_note,
       case when me.partner then t.quote_submitted_at end as quote_submitted_at,
       t.quote_accepted_at,
       case when me.partner then t.quote_accepted_by end as quote_accepted_by,
       t.photo_paths, t.fail_photo_paths, t.priority, t.due_date, t.overdue_notified_at,
       t.item_code_id, t.closed_at,
       case when me.partner then t.uploaded_at end as uploaded_at,
       case when me.partner then t.uploaded_by end as uploaded_by
from public.worker_tasks t cross join me
left join public.task_assignees mine on not me.partner and mine.task_id = t.id and mine.worker_id = me.wid
where me.partner or t.id = any(me.vis)
union all
select t.id, null::uuid, null::uuid, null::text, ''::text, null::text, 'cancelled'::text, null::timestamptz, null::timestamptz,
       null::text, null::text, t.created_by, t.created_at,
       greatest(t.updated_at, a.updated_at, coalesce(t.deleted_at, a.deleted_at, t.updated_at),
                case when a.done_at + make_interval(days => me.days) < now() then a.done_at + make_interval(days => me.days) end) as updated_at,
       greatest(t.updated_at, a.updated_at, coalesce(t.deleted_at, a.deleted_at, t.updated_at),
                case when a.done_at + make_interval(days => me.days) < now() then a.done_at + make_interval(days => me.days) end) as deleted_at,
       false, null::numeric, null::text, null::timestamptz, null::timestamptz, null::uuid,
       '{}'::text[], '{}'::text[], 0::smallint, null::date, null::timestamptz, null::uuid, null::timestamptz,
       null::timestamptz, null::uuid
from public.worker_tasks t cross join me
join public.task_assignees a on a.task_id = t.id and a.worker_id = me.wid
where not me.partner and me.wid is not null and not (t.id = any(me.vis));
