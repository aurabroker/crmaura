-- ============================================================
-- Wersja w bazie: 20261202144540 (zastosowana na produkcji 02.12.2026 przez MCP; nazwa pliku = wersja w bazie).
-- Podpis klienta pod ankietą ERGO Hestia (Indywidualna Ocena Ryzyka) i zgoda RODO z formularza online.
--
-- crm_renewal_podpisy.zakres  + 'ankieta' — podpis pod ankietą; skrot_tresci liczony z treści ankiety
--                             (server/podpis.ts: trescAnkiety), osobno od podpisu pod wnioskiem.
-- crm_renewal_podpisy.zrodlo  'wlasny' — klient podpisał się w tym miejscu; 'apk' — klient wybrał wstawienie
--                             pod ankietą tego samego podpisu, który złożył pod APK (obraz i przebieg ruchu
--                             skopiowane z wiersza 'apk' w chwili złożenia wniosku). Stare wiersze: 'wlasny'.
-- crm_renewals.podpis_ankiety_at  czas podpisu pod ankietą (null — ankieta bez podpisu elektronicznego:
--                             wnioski sprzed tej zmiany, ścieżka papierowa: wydruk, podpis, skan).
-- crm_zgody.kanal             + 'rodo' — zgoda na przetwarzanie danych osobowych, zaznaczana przy podpisie APK
--                             i przy podpisie ankiety (zrodlo 'odnowienie' / 'ankieta'); stan bieżący na kliencie
--                             w crm_clients.rodo_zgoda / rodo_data / rodo_kanal ('formularz online').
-- Zmiany tylko dodają możliwości: stary kod działa z nową bazą (najpierw migracja, potem kod).
-- ============================================================

alter table public.crm_renewals
  add column if not exists podpis_ankiety_at timestamptz;

alter table public.crm_renewal_podpisy drop constraint if exists crm_renewal_podpisy_zakres_check;
alter table public.crm_renewal_podpisy
  add constraint crm_renewal_podpisy_zakres_check check (zakres in ('apk', 'wniosek', 'ankieta'));

alter table public.crm_renewal_podpisy
  add column if not exists zrodlo text not null default 'wlasny';
alter table public.crm_renewal_podpisy drop constraint if exists crm_renewal_podpisy_zrodlo_check;
alter table public.crm_renewal_podpisy
  add constraint crm_renewal_podpisy_zrodlo_check check (zrodlo in ('wlasny', 'apk'));

alter table public.crm_zgody drop constraint if exists crm_zgody_kanal_check;
alter table public.crm_zgody
  add constraint crm_zgody_kanal_check check (kanal in ('email', 'sms', 'rodo'));

-- Weryfikacja:
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conrelid in ('public.crm_renewal_podpisy'::regclass, 'public.crm_zgody'::regclass) and contype = 'c';
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name in ('crm_renewals', 'crm_renewal_podpisy')
--      and column_name in ('podpis_ankiety_at', 'zrodlo');
--
-- ROLLBACK (najpierw usunąć wiersze, które nowe ograniczenia odrzucą):
--   delete from public.crm_renewal_podpisy where zakres = 'ankieta';
--   delete from public.crm_zgody where kanal = 'rodo';
--   alter table public.crm_renewal_podpisy drop constraint if exists crm_renewal_podpisy_zakres_check;
--   alter table public.crm_renewal_podpisy add constraint crm_renewal_podpisy_zakres_check check (zakres in ('apk', 'wniosek'));
--   alter table public.crm_renewal_podpisy drop constraint if exists crm_renewal_podpisy_zrodlo_check;
--   alter table public.crm_renewal_podpisy drop column if exists zrodlo;
--   alter table public.crm_zgody drop constraint if exists crm_zgody_kanal_check;
--   alter table public.crm_zgody add constraint crm_zgody_kanal_check check (kanal in ('email', 'sms'));
--   alter table public.crm_renewals drop column if exists podpis_ankiety_at;
