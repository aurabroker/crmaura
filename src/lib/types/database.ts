import type { Apk, Ankieta, Decyzja, RodzajWniosku, TypZalacznika, Wniosek } from '$lib/renewals/program';
import type { StatusOdnowienia } from '$lib/renewals/api';

export type Role = 'ADMIN GOD' | 'ADMIN BROKER' | 'BOARD' | 'ADMINISTRACJA' | 'BROKER';

export interface Profile {
	id: string;
	tenant_id: string;
	email: string;
	imie_nazwisko: string | null;
	rola: Role;
	stanowisko: string | null;
	ma_zespol: boolean | null;
	pesel: string | null;
	/** Konto bez logowania (np. „Centrala” — domyślny opiekun polis). */
	wirtualny?: boolean;
	/** Domyślny adres CC brokera/agenta dla zgłoszeń wysyłanych do TU (np. wyrejestrowanie pojazdu). */
	email_cc_zgloszenia?: string | null;
}

export interface Tenant {
	id: string;
	nazwa: string;
	created_at?: string;
}

export interface Client {
	id: string;
	tenant_id: string;
	opiekun_id: string | null;
	typ: 'firma' | 'osoba';
	nazwa: string;
	nazwa_skrocona: string | null;
	ulica: string | null;
	nip: string | null;
	pesel: string | null;
	regon: string | null;
	krs: string | null;
	email: string | null;
	telefon: string | null;
	auth_user_id?: string | null;
	rodo_zgoda: boolean;
	rodo_data: string | null;
	rodo_kanal: string | null;
	/** Zgody marketingowe (ostatnia odpowiedź klienta, np. z formularza odnowienia); null = nigdy nie pytano. */
	zgoda_email?: boolean | null;
	zgoda_email_at?: string | null;
	zgoda_sms?: boolean | null;
	zgoda_sms_at?: string | null;
	gwarancje?: boolean;
	/** Identyfikator firmy w BEAUTY (synchronizacja sync-beauty-companies); unikalny w firmie. */
	beauty_id?: number | string | null;
	/** Identyfikatory BEAUTY duplikatów scalonych z tym klientem (synchronizacja traktuje je jak ten rekord). */
	beauty_ids_scalone?: number[] | null;
	/** Klient z branży beauty oznaczony ręcznie (program OC Beauty Razem): linki do APK i wniosku o pierwszą polisę, grupa Beauty na liście. */
	segment_beauty?: boolean;
	/** Zbiorowe uzupełnianie z GUS: kiedy sprawdzono, wynik i dane z rejestru REGON. */
	gus_sprawdzono_at?: string | null;
	gus_wynik?: 'uzupelniono' | 'bez_zmian' | 'nie_znaleziono' | 'zakonczona' | 'zly_nip' | null;
	gus_dane?: { nazwa?: string | null; regon?: string | null; typ?: string | null; adres?: string | null; wojewodztwo?: string | null; data_zakonczenia?: string | null } | null;
	/** false = klient nieaktywny (zakończył działalność, zrezygnował): lista chowa go domyślnie, odnowienia go pomijają. */
	aktywny?: boolean;
	nieaktywny_od?: string | null;
	nieaktywny_powod?: string | null;
	nieaktywny_notatka?: string | null;
	nieaktywny_at?: string | null;
	nieaktywny_przez?: string | null;
	created_at?: string;
}

export interface ClientContact {
	id: string;
	tenant_id: string;
	klient_id: string;
	imie_nazwisko: string;
	stanowisko: string | null;
	telefon: string | null;
	email: string | null;
	notatki: string | null;
	created_at?: string;
}

export interface Insurer {
	id: string;
	tenant_id: string;
	nazwa: string;
	skrot: string | null;
	dzial: 'Majątkowy' | 'Życiowy';
	ulica: string | null;
	nip: string | null;
	krs: string | null;
	/** Adresy w TU do zgłoszeń wyrejestrowania pojazdu (główny i drugi). */
	email_wyrej_1?: string | null;
	email_wyrej_2?: string | null;
}

export interface InsurerBranch {
	id: string;
	tenant_id: string;
	tu_id: string;
	nazwa: string;
	adres: string | null;
	telefon: string | null;
	email: string | null;
	created_at?: string;
}

export interface InsurerContact {
	id: string;
	tenant_id: string;
	tu_id: string;
	branch_id: string | null;
	imie_nazwisko: string;
	stanowisko: string | null;
	telefon: string | null;
	email: string | null;
	notatki: string | null;
	created_at?: string;
	crm_insurer_branches?: { nazwa: string } | null;
}

/** Pozycja ryzyka odczytana z polisy (suma ubezpieczenia i składka cząstkowa). */
export interface PolicyRisk {
	sekcja: string;
	przedmiot: string;
	suma: number | null;
	skladka?: number | null;
}

/** Parametry z pliku polisy bez własnych kolumn w crm_policies. */
export interface PolicyImportData {
	zrodlo?: { ubezpieczyciel?: string; produkt?: string; plik?: string; data?: string };
	ryzyka?: PolicyRisk[];
	konto_do_wplat?: string | null;
	owu?: string | null;
	/** Pozostałe pola: klauzule, franszyzy, miejsca ubezpieczenia, agent… */
	dodatkowe?: Record<string, string>;
}

export type TypUmowy = 'jednostkowa' | 'generalna';
export type UgPodtyp = 'flota' | 'gwarancje' | 'cpm' | 'car_ear' | 'oc_beauty' | 'beauty_tax' | 'nnw';

export interface Policy {
	id: string;
	tenant_id: string;
	klient_id: string;
	tu_id: string;
	nr_polisy: string;
	rodzaj: string;
	przedmiot: string | null;
	data_od: string;
	data_do: string;
	ilosc_rat: string;
	daty_rat: string | null;
	kwoty_rat: string | null;
	skladka_przypisana: number;
	skladka_zainkasowana: number;
	prowizja_pct: number;
	prowizja_przypisana: number;
	prowizja_zainkasowana: number;
	typ_umowy: TypUmowy;
	ug_podtyp: UgPodtyp | null;
	ug_default_prowizja_pct: number | null;
	parent_id: string | null;
	skladka_zaliczkowa: number;
	data_zawarcia: string | null;
	rozliczenie_status: string | null;
	rozliczenie_kwota_tu: number | null;
	rozliczenie_plik: string | null;
	deleted_at: string | null;
	deletion_reason: string | null;
	tu_contact_id: string | null;
	rozliczaj_platnosci: boolean | null;
	/** Nie wysyłaj klientowi informacji o płatnościach: bez przypomnień o ratach, bez składki i terminu w e-mailu z polisą (np. Leadenhall — składka w CRM bez opłat dystrybucyjnych). */
	bez_info_platnosci?: boolean;
	renewal_of: string | null;
	pojazd_id: string | null;
	ubezpieczony_id: string | null;
	ug_limit: number | null;
	gwarancja_typ: string | null;
	gwarancja_beneficjent_nazwa: string | null;
	gwarancja_beneficjent_nip: string | null;
	gwarancja_kontrakt: string | null;
	gwarancja_stawka_pct: number | null;
	leasing_id: string | null;
	nr_umowy_leasingowej: string | null;
	/** Parametry odczytane z pliku polisy — wypełniane tylko przez import z PDF. */
	dane_importu: PolicyImportData | null;
	/** Suma gwarancyjna (zł). Kolumna z migracji odnowień — przed nią klucza nie ma w wierszu. */
	suma_gwarancyjna: number | null;
	/** Zakończenie decyzją: pierwszy dzień bez ochrony (od dnia — podana data; koniec okresu — dzień po data_do). Sama data oznacza „nie odnawiamy”. */
	zakonczona_od?: string | null;
	zakonczenie_tryb?: 'od_dnia' | 'koniec_okresu' | null;
	zakonczenie_powod?: string | null;
	zakonczenie_notatka?: string | null;
	zakonczono_at?: string | null;
	zakonczono_przez?: string | null;
	created_at?: string;
	crm_clients?: { nazwa: string } | null;
	ubezpieczony?: { nazwa: string } | null;
	crm_insurers?: { nazwa: string; skrot: string | null } | null;
	crm_insurer_contacts?: { imie_nazwisko: string; stanowisko: string | null; crm_insurer_branches?: { nazwa: string } | null } | null;
	crm_vehicles?: { nr_rejestracyjny: string | null; marka_model: string; vin: string | null } | null;
	crm_leasings?: { nazwa: string } | null;
}

/** Plik od klienta dołączony do wniosku o odnowienie (bucket renewal-files). */
export interface RenewalAttachment {
	id: string;
	path: string;
	typ: TypZalacznika;
	nazwa: string;
	rozmiar: number;
	mime: string;
	at: string;
}

/**
 * Wniosek o odnowienie certyfikatu OC beauty (crm_renewals). Pola polisy to stan z chwili
 * utworzenia linku; zapisuje wyłącznie serwer, panel tylko czyta.
 */
export interface RenewalRow {
	id: string;
	tenant_id: string;
	/** Pierwsza polisa (rodzaj 'nowa') nie ma certyfikatu — polisa_id puste. */
	polisa_id: string | null;
	/** odnowienie certyfikatu albo pierwsza polisa klienta bez certyfikatu. */
	rodzaj: RodzajWniosku;
	klient_id: string;
	status: StatusOdnowienia;
	decyzja: Decyzja | null;
	email: string | null;
	nr_polisy: string | null;
	tu_nazwa: string | null;
	program: string | null;
	klient_nazwa: string | null;
	suma: number | null;
	skladka: number | null;
	okres_od: string | null;
	okres_do: string | null;
	apk: Apk | null;
	apk_odmowa: boolean;
	wniosek: Wniosek | null;
	ankieta: Ankieta | null;
	zalaczniki: RenewalAttachment[];
	skladka_nowa: number | null;
	pdf_path: string | null;
	wyslano_at: string | null;
	otwarto_at: string | null;
	apk_at: string | null;
	zlozono_at: string | null;
	przypomniano_at: string | null;
	wazny_do: string;
	created_by: string | null;
	created_at: string;
	updated_at: string;
	/**
	 * Zgody marketingowe i zgoda RODO podpisane razem z APK (odpowiedzi, wersja, brzmienie) i czasy podpisów klienta.
	 * podpis_ankiety_at: podpis pod ankietą ERGO Hestia (null — ankieta do podpisu odręcznego albo bez ankiety).
	 */
	zgody?: { email: boolean; sms: boolean; wersja: string; teksty?: Record<string, string>; at?: string; rodo?: { zgoda: true; wersja: string; tresc: string } } | null;
	podpis_apk_at?: string | null;
	podpis_wniosku_at?: string | null;
	podpis_ankiety_at?: string | null;
}

/**
 * Skrót wniosku o odnowienie do list w CRM (pulpit, zakładka APK): bez odpowiedzi klienta (apk, wniosek,
 * ankieta, załączniki), które są potrzebne tylko na karcie polisy i karcie klienta.
 */
export type WniosekOdnowienia = Pick<
	RenewalRow,
	| 'id' | 'tenant_id' | 'polisa_id' | 'rodzaj' | 'klient_id' | 'status' | 'decyzja' | 'email' | 'nr_polisy' | 'klient_nazwa'
	| 'okres_do' | 'apk_at' | 'apk_odmowa' | 'pdf_path' | 'wyslano_at' | 'otwarto_at' | 'zlozono_at' | 'przypomniano_at'
	| 'wazny_do' | 'created_at' | 'podpis_apk_at' | 'podpis_wniosku_at'
>;

/** Wpis dziennika wniosku (crm_renewal_events): otwarcie, APK, decyzja — z IP i przeglądarką. */
export interface RenewalEvent {
	id: number;
	renewal_id: string;
	tenant_id: string;
	zdarzenie: string;
	at: string;
	ip: string | null;
	user_agent: string | null;
	szczegoly: Record<string, unknown> | null;
}

/**
 * Wniosek o dodanie pojazdu z importu polisy. Powstaje, gdy dokument nie niesie
 * numeru rejestracyjnego — bez niego pojazdu nie da się zapisać w kartotece.
 */
export interface VehicleRequest {
	id: string;
	tenant_id: string;
	klient_id: string;
	polisa_id: string | null;
	nr_rejestracyjny: string | null;
	vin: string | null;
	marka_model: string | null;
	rok_produkcji: number | null;
	rodzaj_pojazdu: string | null;
	pojemnosc_silnika: number | null;
	moc: number | null;
	ladownosc: number | null;
	/** Pojazd specjalny / wolnobieżny: zamiast tablic numer nadwozia/ramy albo silnika. */
	nr_nadwozia?: string | null;
	nr_silnika?: string | null;
	bez_rejestracji?: boolean;
	zrodlo: string | null;
	status: 'oczekuje' | 'zaakceptowany' | 'odrzucony';
	powod: string | null;
	pojazd_id: string | null;
	created_by: string | null;
	created_at?: string;
	rozpatrzony_przez: string | null;
	rozpatrzony_at: string | null;
}

export interface Leasing {
	id: string;
	tenant_id: string;
	nazwa: string;
	nip: string | null;
	adres: string | null;
	created_at?: string;
}

export interface PolicyAnnex {
	id: string;
	tenant_id: string;
	polisa_id: string;
	nr_aneksu: string;
	typ: 'korekta' | 'doubezpieczenie' | 'zmiana_zakresu' | 'inne';
	data_aneksu: string;
	opis: string | null;
	delta_skladka: number;
	delta_prowizja: number;
	new_data_do: string | null;
	new_skladka_przypisana: number | null;
	new_prowizja_pct: number | null;
	created_at?: string;
}

export interface Claim {
	id: string;
	tenant_id: string;
	klient_id: string;
	polisa_id: string | null;
	tu_id: string | null;
	nr_szkody: string | null;
	data_szkody: string;
	opis_szkody: string | null;
	wartosc_roszczenia: number | null;
	status: string;
	created_at?: string;
	crm_clients?: { nazwa: string } | null;
	crm_policies?: { nr_polisy: string } | null;
}

/**
 * POJAZD WYKORZYSTYWANY — flagi użytkowania ze zrzutu Cumulus (Hestia); brak klucza = „nie”.
 * Etykiety i kolejność: UZYTKOWANIE_FLAGI w $lib/hestia/pojazd.
 */
export interface VehicleUsage {
	zastepczy_aso?: boolean;
	wynajem_dlugoterminowy?: boolean;
	kurier?: boolean;
	adr?: boolean;
	jazdy_probne?: boolean;
	nauka_jazdy?: boolean;
	woz_interwencyjny?: boolean;
	leasing?: boolean;
	rac?: boolean;
	taxi?: boolean;
	jazdy_testowe?: boolean;
}

/**
 * Pojazd w kartotece. Warunek bezwzględny (CHECK crm_vehicles_identyfikacja_chk): VIN i numer
 * rejestracyjny; pojazd niepodlegający rejestracji (bez_rejestracji) — VIN, numer nadwozia/ramy albo
 * numer silnika. Pola zaszeregowania pochodzą z układu Cumulus (Hestia) i decydują o składce.
 */
export interface Vehicle {
	id: string;
	tenant_id: string;
	klient_id: string;
	/** Puste tylko dla pojazdu niepodlegającego rejestracji. */
	nr_rejestracyjny: string | null;
	marka_model: string;
	vin: string | null;
	rok_produkcji: number | null;
	rodzaj_pojazdu: string | null;
	moc: number | null;
	pojemnosc_silnika: number | null;
	ladownosc: number | null;
	/** KALKULACYJNY RODZAJ POJAZDU (Cumulus) — podstawa zaszeregowania i składki. */
	rodzaj_kalkulacyjny?: string | null;
	/** RODZAJ REJESTROWY — jak w dowodzie rejestracyjnym. */
	rodzaj_rejestrowy?: string | null;
	typ_pojazdu?: string | null;
	nr_nadwozia?: string | null;
	nr_silnika?: string | null;
	/** stała / tymczasowa / zabytkowa / indywidualna / brak */
	rodzaj_tablic?: string | null;
	data_pierwszej_rejestracji?: string | null;
	liczba_miejsc?: number | null;
	uzytkowanie?: VehicleUsage | null;
	/** Pojazd specjalny / wolnobieżny niepodlegający rejestracji. */
	bez_rejestracji?: boolean;
	/** Data zgłoszenia wyrejestrowania do TU (ostatniego). */
	wyrejestrowany_at?: string | null;
	created_at?: string;
}

/** Zgłoszenie wyrejestrowania pojazdu wysłane do TU (crm_vehicle_deregistrations) — ślad przy kliencie. */
export interface VehicleDeregistration {
	id: string;
	tenant_id: string;
	klient_id: string;
	pojazd_id: string | null;
	polisa_id: string | null;
	tu_id: string | null;
	powod: 'sprzedaz' | 'zlomowanie' | 'kradziez' | 'inne';
	data_zdarzenia: string | null;
	tresc: string | null;
	/** Migawka pojazdu z chwili zgłoszenia. */
	pojazd_opis: string | null;
	adresaci: string[];
	cc: string[];
	nadawca: string | null;
	temat: string | null;
	/** Dowody wyrejestrowania w buckecie „wyrejestrowania”. */
	zalaczniki: { nazwa: string; sciezka: string; rozmiar: number; typ: string }[];
	status: 'wyslane' | 'blad';
	resend_id: string | null;
	blad: string | null;
	wyslal_id: string | null;
	wyslal_nazwa: string | null;
	created_at: string;
}

export interface ApkLog {
	id: string;
	tenant_id: string;
	polisa_id: string;
	czy_podpisane: boolean;
	data_podpisu: string | null;
	crm_policies?: { nr_polisy: string; crm_clients?: { nazwa: string } | null } | null;
}

export interface PolicyPayment {
	id: string;
	tenant_id: string;
	polisa_id: string;
	nr_raty: number;
	data_platnosci: string;
	kwota: number;
	status: 'Oczekująca' | 'Opłacona' | 'Zaległa' | 'Częściowo opłacona';
	data_oplacenia: string | null;
	notatka: string | null;
	nota_id: string | null;
	prowizja_z_noty: number | null;
	powod: string | null;
	created_at?: string;
	crm_policies?: { nr_polisy: string; crm_clients?: { nazwa: string } | null } | null;
}

export interface CrmNota {
	id: string;
	tenant_id: string;
	numer_noty: string;
	tu_skrot: string | null;
	data_zestawienia: string | null;
	data_importu: string;
	razem_skladka: number | null;
	razem_prowizja: number | null;
	pozycji_count: number | null;
	created_at?: string;
}

export interface Prospect {
	id: string;
	tenant_id: string;
	nazwa: string;
	nip: string | null;
	adres: string | null;
	telefon: string | null;
	email: string | null;
	branza: string | null;
	notatki: string | null;
	zatrudnienie: number | null;
	broker_id: string | null;
	status: string;
	ubez_zycie?: 'maja' | 'nie_maja' | null;
	ubez_zycie_opis?: string | null;
	ubez_medyczne?: 'maja' | 'nie_maja' | null;
	ubez_medyczne_opis?: string | null;
	ubez_flota?: 'maja' | 'nie_maja' | null;
	ubez_flota_opis?: string | null;
	ubez_majatek?: 'maja' | 'nie_maja' | null;
	ubez_majatek_opis?: string | null;
	ubez_gwarancje?: 'maja' | 'nie_maja' | null;
	ubez_gwarancje_opis?: string | null;
	ubez_inne?: 'maja' | 'nie_maja' | null;
	ubez_inne_opis?: string | null;
	created_at?: string;
	crm_profiles?: { imie_nazwisko: string | null } | null;
	/** Lead firmy z kartoteki — dane firmy (nazwa, NIP, kontakt) bierzemy z klienta. */
	klient_id?: string | null;
	/** Kody: oc, tax, utrata_dochodu, zdrowie, grupowe, konsultacja, inne ($lib/sprzedaz). */
	zainteresowania?: string[];
	przychod?: string | null;
	zrodlo?: string | null;
	data_zgloszenia?: string | null;
	ostatnie_zgloszenie_at?: string | null;
	liczba_zgloszen?: number;
	status_zmieniony_at?: string | null;
	crm_clients?: { nazwa: string; nazwa_skrocona: string | null; nip: string | null; email: string | null; telefon: string | null; opiekun_id: string | null } | null;
}

export interface CommissionSettlement {
	id: string;
	tenant_id: string;
	broker_id: string;
	miesiac: string;
	kwota_przypisana: number;
	kwota_rozliczona: number;
	status: string;
	zamkniete_at: string | null;
	created_at?: string;
}

export interface PolicyBroker {
	id: string;
	tenant_id: string;
	polisa_id: string;
	broker_id: string;
	rola: 'akwizycja' | 'obsługa' | 'opiekun';
	udzial_pct: number;
	created_at?: string;
	crm_profiles?: { imie_nazwisko: string | null; email: string } | null;
}

export interface ApkForm {
	id: string;
	tenant_id: string | null;
	klient_id: string | null;
	ref_number: string;
	client_name: string;
	advisor_name: string | null;
	form_date: string;
	mode: 'client' | 'advisor';
	status: 'draft' | 'submitted';
	form_data: Record<string, unknown>;
	submitted_at: string | null;
	pdf_url: string | null;
	client_declined: boolean;
	client_declined_reason: string | null;
	created_at: string;
	updated_at: string;
	crm_clients?: { nazwa: string; nazwa_skrocona: string | null } | null;
	apk_tokens?: { token: string; status: string; used_at: string | null; expires_at?: string | null }[] | null;
}

export interface ApkToken {
	id: string;
	tenant_id: string | null;
	token: string;
	form_id: string | null;
	advisor_name: string | null;
	status: 'pending' | 'used' | 'expired';
	created_at: string;
	expires_at: string;
	used_at: string | null;
}

export interface CrmAlert {
	id: string;
	tenant_id: string;
	typ: 'prowizja_rozjazd' | 'ujemna_prowizja' | 'aneks_wymagany';
	polisa_id: string | null;
	nr_polisy: string | null;
	opis: string;
	resolved: boolean;
	resolved_at: string | null;
	created_at?: string;
}

export interface CrmTask {
	id: string;
	tenant_id: string;
	created_by: string;
	assigned_to: string | null;
	klient_id: string | null;
	polisa_id: string | null;
	prospect_id: string | null;
	/** Wniosek online (crm_renewals), z którego powstało zadanie — odnowienie albo pierwsza polisa. */
	renewal_id?: string | null;
	extra_assignees?: string[];
	typy?: string[];
	czas_trwania_dni?: number | null;
	postep_pct?: number;
	zakonczone_at?: string | null;
	tytul: string;
	opis: string | null;
	termin: string | null;
	godzina?: string | null;
	priorytet: 'niski' | 'normalny' | 'wysoki' | 'pilny';
	status: 'otwarte' | 'w_toku' | 'zakonczone' | 'anulowane';
	created_at?: string;
	updated_at?: string;
	crm_clients?: { nazwa: string } | null;
	crm_policies?: { nr_polisy: string } | null;
	crm_prospects?: { nazwa: string } | null;
	assigned_profile?: { imie_nazwisko: string | null; email: string } | null;
}

export interface CrmTaskHistory {
  id: string;
  tenant_id: string;
  task_id: string;
  tytul_zadania: string | null;
  zmiana: string;
  stary_status: string | null;
  nowy_status: string | null;
  autor_id: string | null;
  klient_id: string | null;
  prospect_id: string | null;
  created_at: string;
  crm_profiles?: { imie_nazwisko: string | null } | null;
}

// ─────────────────────────────────────────────────────────────
// Gwarancje ubezpieczeniowe (moduł bond_*) — osobny schemat
// ─────────────────────────────────────────────────────────────

// Podmiot (firma) korzystający z gwarancji — powiązany z CRM przez crm_client_id / crm_tenant_id
export interface BondTenant {
	bond_id: string;
	bond_nazwa: string;
	bond_slug: string;
	bond_aktywny: boolean | null;
	bond_nip: string | null;
	bond_regon: string | null;
	bond_krs: string | null;
	crm_tenant_id: string | null;
	crm_client_id: string | null;
	bond_created_at?: string | null;
}

// Umowa Limitowa (UL) z danym TU dla danego podmiotu
export interface BondInsurer {
	bond_id: string;
	bond_tenant_id: string;
	bond_nazwa: string;            // nazwa TU
	bond_nip: string | null;
	bond_ul_nr: string | null;
	bond_ul_data_od: string | null;
	bond_ul_data_do: string | null;
	bond_limit: number | null;
	bond_stawka_bazowa: number | null;
	bond_skladka_min: number | null;
	bond_stawka_negocjowana: boolean | null;
	bond_created_at?: string | null;
}

// Pojedyncza gwarancja
export interface Bond {
	bond_id: string;
	bond_tenant_id: string;
	bond_insurer_id: string | null;
	bond_nr: string;
	bond_rodzaj: string;           // WADIUM | NWK | UWU | ZAL
	bond_kontrakt: string;
	bond_inwestor: string | null;
	bond_beneficjent: string | null;
	bond_data_od: string;
	bond_data_do: string;
	bond_suma: number;
	bond_stawka: number | null;
	bond_skladka: number | null;
	bond_bez_limitu: boolean | null;
	bond_stawka_override: boolean | null;
	/** Polisa CRM założona dla tej gwarancji (składka, rata, prowizja) — $lib/gwarancje. */
	crm_policy_id?: string | null;
	bond_created_at?: string | null;
	// joiny
	bond_insurers?: { bond_nazwa: string; bond_ul_nr: string | null } | null;
	bond_tenants?: { bond_nazwa: string } | null;
}

// Słownik TU (globalny)
export interface BondTuDict {
	id: string;
	name: string;
	short_name: string | null;
	nip: string | null;
	krs: string | null;
	is_active: boolean | null;
}

// Widok wykorzystania limitu UL
export interface BondLimitView {
	bond_insurer_id: string | null;
	bond_tenant_id: string | null;
	bond_insurer_nazwa: string | null;
	bond_limit: number | null;
	bond_zaangazowane: number | null;
	bond_wolny_limit: number | null;
}

// Wpis dziennika audytu
export interface BondAuditLog {
	id: number;
	occurred_at: string;
	actor_id: string | null;
	actor_role: string | null;
	operation: 'INSERT' | 'UPDATE' | 'DELETE';
	table_name: string;
	record_id: string | null;
	old_data: Record<string, unknown> | null;
	new_data: Record<string, unknown> | null;
}

export type Database = Record<string, unknown>;
