-- Törölt feladat nyoma a munkavállalónál (Daniel kérése, 2026-12-02): ha a vezető töröl egy feladatot, a rá kiosztott
-- (fiókkal rendelkező) munkavállalók értesítést kapnak, hogy a feladat törölve lett — eddig a feladat csendben eltűnt
-- a listájukból, és a rá vonatkozó függő módosításuk „szinkronhibaként” bukott el.
-- A trigger neve szándékosan „trg_zzz_…”: a trg_zz_notification_cleanup_task (ami a törölt feladat korábbi értesítéseit
-- takarítja) UTÁN fut, különben ezt az értesítést is törölné.
create or replace function public.fn_notify_task_deleted()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record; v_site text; v_who text;
begin
  if new.deleted_at is not null and old.deleted_at is null then
    select name into v_site from public.sites where id = new.site_id;
    select coalesce(p.display_name, 'A vezető') into v_who from public.profiles p where p.id = auth.uid();
    for r in select distinct p.id as profile_id
               from public.task_assignees a join public.profiles p on p.worker_id = a.worker_id
              where a.task_id = new.id and a.deleted_at is null
    loop
      insert into public.notification_queue (kind, recipient, title, body, payload)
      values ('task', r.profile_id, 'Feladat törölve 🗑️',
              coalesce(v_who, 'A vezető') || ' törölte a feladatot: ' || coalesce(new.code || ' — ', '') || new.title
              || coalesce(' · ' || v_site, '') || '. A feladat lekerült a listádról; a rajta rögzített munkaidőd megmarad.',
              jsonb_build_object('task_id', new.id, 'deleted', true));
    end loop;
  end if;
  return new;
end $$;
revoke all on function public.fn_notify_task_deleted() from public, anon, authenticated;
drop trigger if exists trg_zzz_notify_task_deleted on public.worker_tasks;
create trigger trg_zzz_notify_task_deleted after update of deleted_at on public.worker_tasks
  for each row execute function public.fn_notify_task_deleted();
