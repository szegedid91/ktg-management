-- Mindenki a saját munkaidejét indítja és állítja le (Daniel szabálya, 2026-12-03): a vállalkozó az embereinek
-- munkaidejét nem indíthatja és nem zárhatja le — eddig a work_sessions beszúrás / módosítás az emberei sorára is
-- engedett volt (fn_my_worker_ids). A vezetők (partnerek) továbbra is bármit rögzíthetnek. A látás (select) marad:
-- a vállalkozó látja, hogy az emberei dolgoznak-e.
drop policy if exists ws_insert on public.work_sessions;
create policy ws_insert on public.work_sessions for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and (
      public.fn_is_partner()
      or (
        worker_id = public.fn_my_worker_id()
        and (task_id is null or exists (
          select 1 from public.task_assignees a
          where a.task_id = work_sessions.task_id and a.worker_id = public.fn_my_worker_id()
            and a.deleted_at is null and a.acknowledged_at is not null and a.done_at is null))
      )
    )
  );
drop policy if exists ws_update on public.work_sessions;
create policy ws_update on public.work_sessions for update to authenticated
  using (public.fn_is_partner() or worker_id = public.fn_my_worker_id())
  with check (public.fn_is_partner() or worker_id = public.fn_my_worker_id());
