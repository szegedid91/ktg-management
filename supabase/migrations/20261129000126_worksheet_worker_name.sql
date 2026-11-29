-- Munkalap: a „Munkavégző neve” mezőbe a vezetők által megadott (cég)név (2026-11-29, Daniel kérése) — ha ki van
-- töltve, MINDEN karbantartási munkalapra ez kerül a munkavállaló neve helyett. Beállítások › Díjak › „Elszámolás
-- az ügyfél felé”, az órabér mellett.
alter table public.app_settings add column if not exists worksheet_worker_name text;
-- a tábla oszloponként van kiadva
grant select (worksheet_worker_name), insert (worksheet_worker_name), update (worksheet_worker_name) on public.app_settings to authenticated;
