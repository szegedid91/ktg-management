-- Élő segítség (Daniel kérése, 2026-12-02): a munkavállaló a kezdőlapon segítséget kér, a vezetők értesítést
-- kapnak, és az appban élőben látják a munkavállaló képernyőjét (amit ő lát az appban), rá tudnak mutatni egy
-- helyre, és rövid üzenetet tudnak a képernyőjére küldeni. A képernyő tartalma NEM megy adatbázisba: a
-- munkavállaló böngészője a Supabase Realtime „help:<id>” csatornán sugározza (rrweb), amíg be nem fejezi.
-- Ez a tábla csak a kérést és az állapotát tartja (requested → active → ended); az azonosító a csatorna neve,
-- amit csak a vezetők (és maga a kérő) látnak.
create table if not exists public.help_sessions (
  id uuid primary key default gen_random_uuid(),
  worker_id uuid not null references public.workers(id) on delete cascade,
  status text not null default 'requested' check (status in ('requested', 'active', 'ended')),
  note text check (note is null or char_length(note) <= 500),
  ended_at timestamptz,
  ended_by uuid references public.profiles(id) on delete set null,
  created_by uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists help_sessions_worker_idx on public.help_sessions(worker_id, created_at desc);
create index if not exists help_sessions_updated_idx on public.help_sessions(updated_at);

drop trigger if exists trg_touch_help_sessions on public.help_sessions;
create trigger trg_touch_help_sessions before insert or update on public.help_sessions
  for each row execute function public.fn_touch_updated_at();

alter table public.help_sessions enable row level security;
revoke all on public.help_sessions from public, anon, authenticated;
grant select, insert, update on public.help_sessions to authenticated;

drop policy if exists hs_select on public.help_sessions;
create policy hs_select on public.help_sessions for select to authenticated
  using (public.fn_is_partner() or created_by = (select auth.uid()));
drop policy if exists hs_insert on public.help_sessions;
create policy hs_insert on public.help_sessions for insert to authenticated
  with check (created_by = (select auth.uid()) and worker_id = public.fn_my_worker_id());
drop policy if exists hs_update on public.help_sessions;
create policy hs_update on public.help_sessions for update to authenticated
  using (public.fn_is_partner() or created_by = (select auth.uid()))
  with check (public.fn_is_partner() or created_by = (select auth.uid()));

-- az értesítés fajtái közé az 'help' (élő segítségkérés) is bekerül
alter table public.notification_queue drop constraint if exists notification_queue_kind_check;
alter table public.notification_queue add constraint notification_queue_kind_check check (kind = any (array['comment'::text, 'big_expense'::text, 'weekly'::text, 'overdue'::text, 'share_change'::text, 'site_deleted'::text, 'task'::text, 'material'::text, 'worker_joined'::text, 'worker_approved'::text, 'worker_rejected'::text, 'task_due'::text, 'timesheet'::text, 'schedule'::text, 'reminder'::text, 'chat'::text, 'help'::text]));

-- a vezetők értesítése (push is) a kérésről
create or replace function public.fn_notify_help_requested()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  select coalesce(nickname, name) into v_name from public.workers where id = new.worker_id;
  perform public.fn_notify_partners('help', 'Élő segítséget kér 🆘',
    coalesce(v_name, 'Egy munkavállaló') || ' segítséget kér az appban — nyisd meg, és élőben látod a képernyőjét. Hívd fel közben telefonon.',
    jsonb_build_object('help_id', new.id, 'worker_id', new.worker_id));
  return new;
end $$;
revoke all on function public.fn_notify_help_requested() from public, anon, authenticated;
drop trigger if exists trg_notify_help_requested on public.help_sessions;
create trigger trg_notify_help_requested after insert on public.help_sessions
  for each row execute function public.fn_notify_help_requested();

do $$ begin
  execute 'alter publication supabase_realtime add table public.help_sessions';
exception when duplicate_object then null; end $$;
