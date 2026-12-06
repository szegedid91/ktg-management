-- Egy munka sorszámán (code) csak egy élő feladat lehet (Daniel kérése, 2026-12-06): ugyanazt a sorszámot kétszer
-- kiadták (1141335, 1499330, 1582743, 1585124), és a dupla a lista, a számlálók és az ügyfél-elszámolás szintjén is
-- zavart okozott. Trigger (nem unique index), mert a meglévő duplák megmaradhatnak; új beszúrásnál és a sorszám
-- átírásánál ellenőriz, kis- / nagybetűtől és szóközöktől függetlenül. A törölt (deleted_at) feladat nem számít.
create or replace function public.fn_task_code_unique()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_other record;
begin
  if new.code is null or btrim(new.code) = '' or new.deleted_at is not null then return new; end if;
  if tg_op = 'UPDATE' and old.code is not distinct from new.code and old.deleted_at is not distinct from new.deleted_at then return new; end if;
  select t.id, t.title, t.status, t.created_at into v_other from public.worker_tasks t
   where t.id <> new.id and t.deleted_at is null and lower(btrim(t.code)) = lower(btrim(new.code))
   order by t.created_at limit 1;
  if found then
    raise exception 'Ezzel a sorszámmal (%) már van feladat: „%” (kiadva %, %). Ugyanarra a sorszámra nem adható ki másik feladat — nyisd meg a meglévőt, vagy ha az le van zárva, nyisd újra.',
      btrim(new.code), left(v_other.title, 60), to_char(v_other.created_at at time zone 'Europe/Budapest', 'YYYY.MM.DD.'),
      case v_other.status when 'done' then 'kész' when 'failed' then 'nem sikerült' when 'cancelled' then 'visszavonva' when 'assigned' then 'kiadva' else 'folyamatban' end;
  end if;
  return new;
end $$;
revoke all on function public.fn_task_code_unique() from public, anon, authenticated;
drop trigger if exists trg_task_code_unique on public.worker_tasks;
create trigger trg_task_code_unique before insert or update of code, deleted_at on public.worker_tasks
  for each row execute function public.fn_task_code_unique();
