-- Vállalkozó kiosztott feladata: ha az emberei (akikre szétosztotta) mind készre jelentették, a feladat kész —
-- a vállalkozó saját sora nem tartja nyitva, hanem a kiosztással késznek számít (Daniel kérése, 2026-12-02).
-- Egyúttal: a vállalkozó sorára nem kerül munkaóra, így az ügyfél-elszámolásban nem duplázódik az embere órája.
-- A teljes függvény újradefiniálva (a korábbi migrációk szövegcserével módosították).
CREATE OR REPLACE FUNCTION public.worker_task_action(p_id uuid, p_action text, p_reason text DEFAULT NULL::text, p_photo_path text DEFAULT NULL::text, p_amount numeric DEFAULT NULL::numeric, p_photo_paths text[] DEFAULT NULL::text[], p_parts jsonb DEFAULT NULL::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_wid uuid := public.fn_my_worker_id();
  v_task public.worker_tasks%rowtype;
  v_me public.task_assignees%rowtype;
  v_name text;
  v_pending integer;
  v_paths text[];
  v_q public.task_quotes%rowtype;
  v_boss uuid;
begin
  if auth.uid() is null then raise exception 'Bejelentkezés szükséges.'; end if;
  select * into v_task from public.worker_tasks
  where id = p_id and deleted_at is null for update;
  if not found then raise exception 'A feladat nem található.'; end if;
  if v_wid is not null then
    select * into v_me from public.task_assignees where task_id = p_id and worker_id = v_wid and deleted_at is null;
  end if;
  if v_wid is null or v_me.id is null then
    raise exception 'Ez a feladat nem hozzád tartozik.';
  end if;

  select coalesce(nickname, name) into v_name from public.workers where id = v_wid;
  select * into v_q from public.task_quotes
  where task_id = p_id and worker_id = v_wid and deleted_at is null
  order by (status in ('requested', 'submitted')) desc, requested_at desc, created_at desc limit 1;

  if p_action in ('acknowledge', 'quote') and (v_task.closed_at is not null or v_task.status in ('done', 'cancelled')) then
    raise exception 'Ez a feladat már le van zárva.';
  end if;
  if p_action = 'acknowledge' then
    if v_me.acknowledged_at is not null then return; end if;
    if v_task.quote_requested and not public.fn_is_crew_member() and (v_q.id is null or v_q.status <> 'accepted') then
      raise exception 'Ajánlatkérésnél nem kell elfogadni a feladatot — adj ajánlatot, vagy jelezd, hogy nem vállalod.';
    end if;
    update public.task_assignees set acknowledged_at = coalesce(acknowledged_at, now())
    where task_id = p_id and worker_id = v_wid;
    select count(*) into v_pending from public.task_assignees
    where task_id = p_id and deleted_at is null and acknowledged_at is null;
    if v_pending = 0 and v_task.status = 'assigned' then
      update public.worker_tasks set status = 'acknowledged', acknowledged_at = now() where id = p_id;
    end if;
    insert into public.notification_queue (kind, recipient, title, body, payload)
    values ('task', v_task.created_by, 'Feladat elfogadva ✅',
            coalesce(v_name, 'A munkavállaló') || ' elfogadta a feladatot: ' || v_task.title,
            jsonb_build_object('task_id', p_id));

  elsif p_action = 'quote' then
    if p_amount is null or p_amount <= 0 then raise exception 'Adj meg ajánlati összeget.'; end if;
    if p_amount > 999999999 then raise exception 'Túl nagy ajánlati összeg.'; end if;
    if v_q.id is not null and v_q.status = 'accepted' then
      raise exception 'Az ajánlatodat már elfogadták.';
    end if;
    if v_q.id is not null and v_q.submitted_at > now() - interval '1 minute' then
      raise exception 'Az ajánlatot az imént küldted el — várj egy percet a módosítással.';
    end if;
    if v_q.id is null or v_q.status not in ('requested', 'submitted') then
      insert into public.task_quotes (task_id, worker_id, requested_by)
      values (p_id, v_wid, v_task.created_by) returning * into v_q;
    end if;
    update public.task_quotes
    set amount = p_amount, note = nullif(trim(coalesce(p_reason, '')), ''),
        submitted_at = now(), status = 'submitted'
    where id = v_q.id;
    perform public.fn_notify_partners('task', 'Ajánlat érkezett 💬',
      coalesce(v_name, 'A munkavállaló') || ' ajánlata: ' || trim(to_char(p_amount, 'FM999 999 999'))
      || ' Ft — ' || v_task.title || ' (fogadd el vagy utasítsd el az appban)',
      jsonb_build_object('task_id', p_id));

  elsif p_action = 'decline_quote' then
    if v_q.id is null or v_q.status not in ('requested', 'submitted') then
      raise exception 'Nincs nyitott ajánlatkérésed ehhez a feladathoz.';
    end if;
    update public.task_quotes
    set status = 'declined', decided_at = now(), decided_by = auth.uid(),
        decision_note = nullif(trim(coalesce(p_reason, '')), '')
    where id = v_q.id;
    update public.task_assignees set deleted_at = now()
    where task_id = p_id and worker_id = v_wid and deleted_at is null;
    perform public.fn_notify_partners('task', 'Nem vállalja ✋',
      coalesce(v_name, 'A munkavállaló') || ' nem vállalja: ' || v_task.title
      || coalesce(' — ' || nullif(trim(coalesce(p_reason, '')), ''), '')
      || ' (kérhetsz új ajánlatot az appban)',
      jsonb_build_object('task_id', p_id));

  elsif p_action in ('done', 'fail') then
    if v_task.status not in ('assigned', 'acknowledged', 'failed') or v_task.closed_at is not null then
      raise exception 'Ez a feladat már le van zárva.';
    end if;
    if v_q.id is not null and v_q.status in ('requested', 'submitted') then
      raise exception 'Előbb az ajánlatkérést kell lezárni (ajánlat vagy nem vállalom).';
    end if;
    if v_me.acknowledged_at is null then
      raise exception 'Előbb fogadd el a feladatot.';
    end if;
    if p_action = 'done' then
      if not exists (select 1 from public.work_sessions
                     where task_id = p_id and worker_id = any(public.fn_my_worker_ids()) and deleted_at is null) then
        raise exception 'A feladat akkor jelölhető késznek, ha előtte elindítottad rajta a munkát.';
      end if;
      -- a saját részem; vállalkozónál azoké az embereké is, akiknek nincs saját fiókjuk (ők maguk nem tudják jelenteni)
      update public.task_assignees a set done_at = now(), done_note = nullif(trim(coalesce(p_reason, '')), '')
      where a.task_id = p_id and a.deleted_at is null and a.done_at is null
        and (a.worker_id = v_wid or (a.worker_id = any(public.fn_my_worker_ids())
             and not exists (select 1 from public.profiles p where p.worker_id = a.worker_id)));
      -- elszámolás az ügyfél felé: csak azoknak a sora írható, akiknek a részét ez a hívás készre jelentheti
      if p_parts is not null and jsonb_typeof(p_parts) = 'array' then
        update public.task_assignees a
           set bill_hours = least(greatest(coalesce((x.v->>'hours')::numeric, 0), 0), 999),
               bill_callouts = least(greatest(coalesce((x.v->>'callouts')::integer, 0), 0), 99),
               bill_items = case when jsonb_typeof(x.v->'items') = 'array' and jsonb_array_length(x.v->'items') between 1 and 30
                                      and length((x.v->'items')::text) <= 6000 then x.v->'items' else null end,
               bill_confirmed_at = now()
          from jsonb_array_elements(p_parts) as x(v)
         where a.task_id = p_id and a.deleted_at is null
           and a.worker_id::text = x.v->>'worker_id'
           and (a.worker_id = v_wid or (a.worker_id = any(public.fn_my_worker_ids())
                and not exists (select 1 from public.profiles p2 where p2.worker_id = a.worker_id)));
      end if;
      -- Daniel szabálya: ha a vállalkozó kiosztotta a feladatot az embereinek, a feladat akkor kész, amikor ők
      -- készre jelentették — a vállalkozó saját sora nem tartja nyitva (az ő része a kiosztással kész, óra nélkül,
      -- így az elszámolásban sem duplázódik az embere által megadott munkaóra)
      select w.contractor_id into v_boss from public.workers w where w.id = v_wid;
      if v_boss is not null and not exists (select 1 from public.task_assignees a
                                            where a.task_id = p_id and a.deleted_at is null and a.done_at is null
                                              and a.worker_id <> v_boss) then
        update public.task_assignees a set done_at = now()
        where a.task_id = p_id and a.deleted_at is null and a.done_at is null and a.worker_id = v_boss;
      end if;
      select count(*) into v_pending from public.task_assignees
      where task_id = p_id and deleted_at is null and done_at is null;
      if v_pending = 0 then
        update public.worker_tasks
        set status = 'done', done_at = now(), acknowledged_at = coalesce(acknowledged_at, now())
        where id = p_id;
        insert into public.notification_queue (kind, recipient, title, body, payload)
        values ('task', v_task.created_by, 'Feladat elkészült ✔️',
                coalesce(v_name, 'A munkavállaló') || ' elkészült: ' || v_task.title || coalesce(' — ' || nullif(trim(coalesce(p_reason, '')), ''), ''),
                jsonb_build_object('task_id', p_id));
      else
        insert into public.notification_queue (kind, recipient, title, body, payload)
        values ('task', v_task.created_by, 'Részben kész ✔',
                coalesce(v_name, 'A munkavállaló') || ' a saját részével elkészült: ' || v_task.title
                || ' — még ' || v_pending || ' fő dolgozik rajta' || coalesce(' · ' || nullif(trim(coalesce(p_reason, '')), ''), ''),
                jsonb_build_object('task_id', p_id));
      end if;
    else
      if p_reason is null or length(trim(p_reason)) < 3 then
        raise exception 'Kötelező megindokolni, miért nem sikerült a feladat.';
      end if;
      v_paths := coalesce(p_photo_paths, case when p_photo_path is null then '{}'::text[] else array[p_photo_path] end);
      update public.worker_tasks
      set status = 'failed', done_at = now(), fail_reason = trim(p_reason),
          fail_photo_path = coalesce(v_paths[1], fail_photo_path),
          fail_photo_paths = (select coalesce(array_agg(x), '{}') from unnest(coalesce(fail_photo_paths, '{}') || v_paths) x),
          acknowledged_at = coalesce(acknowledged_at, now())
      where id = p_id;
      insert into public.notification_queue (kind, recipient, title, body, payload)
      values ('task', v_task.created_by, 'Feladat nem sikerült ⚠️ (nyitva marad)',
              coalesce(v_name, 'A munkavállaló') || ': ' || v_task.title
              || ' — indok: ' || trim(p_reason)
              || case when cardinality(v_paths) > 0 then ' (' || cardinality(v_paths) || ' fotó)' else '' end,
              jsonb_build_object('task_id', p_id));
    end if;
  else
    raise exception 'Ismeretlen művelet.';
  end if;
end;
$function$
