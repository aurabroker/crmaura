import { error } from '@sveltejs/kit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { env } from '$env/dynamic/private';
import { EMAIL_RE } from '$lib/server/mail';
import type { WidokOdnowienia, Zalacznik } from '$lib/renewals/api';
import { ADRES_TESTOWY } from '$lib/renewals/staffApi';
import {
	NOWY_LINK_DNI,
	PROGRAM_NAZWA,
	UBEZPIECZYCIEL,
	nazwaUbezpieczyciela,
	ochronaPrawnaWSkladce,
	okresOdDaty,
	polisaIndywidualna,
	sumaZeSkladki,
	zakresOchronyOd,
	type Apk,
	type Ankieta,
	type Firma,
	type RodzajWniosku,
	type Wniosek
} from '$lib/renewals/program';
import type { MigawkaZgod } from '$lib/renewals/zgody';
import { losowyKod } from '$lib/renewals/sms';
import { adresLinkow } from '$lib/adresCrm';

// Odnowienia polis OC beauty — logika serwera wspólna dla trasy klienta (/api/odnowienie/[klucz]),
// panelu CRM (/api/renewals) i zadania dziennego (/api/cron/renewals). Wszystko działa kluczem
// service_role, więc każda funkcja sama pilnuje firmy (tenant_id) i stanu wniosku.

export const BUCKET = 'renewal-files';
export const DNI_PRZED_KONCEM = 45;
export const DNI_DO_PRZYPOMNIENIA = 7;
const AKTYWNE = ['utworzony', 'wyslany', 'otwarty', 'apk'] as const;

export type RenewalRow = {
	id: string;
	tenant_id: string;
	// Pierwsza polisa (rodzaj 'nowa') nie ma certyfikatu — polisa_id puste, okres_obecny i składka też.
	polisa_id: string | null;
	rodzaj: RodzajWniosku;
	klient_id: string;
	status: string;
	decyzja: string | null;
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
	zalaczniki: (Zalacznik & { path: string; at: string })[];
	skladka_nowa: number | null;
	pdf_path: string | null;
	wyslano_at: string | null;
	otwarto_at: string | null;
	apk_at: string | null;
	zlozono_at: string | null;
	przypomniano_at: string | null;
	wazny_do: string;
	created_by: string | null;
	updated_at: string;
	// Zgody marketingowe podpisane razem z APK (migawka z brzmieniem) i czasy podpisów klienta.
	zgody: MigawkaZgod | null;
	podpis_apk_at: string | null;
	podpis_wniosku_at: string | null;
	// Podpis pod ankietą ERGO Hestia (własny albo wstawiony spod APK); null — ankieta do podpisu odręcznego.
	podpis_ankiety_at?: string | null;
	// Ostrzeżenia o końcu ochrony bez odnowienia (zadanie dzienne): ostatni dzień i dzień po wygaśnięciu.
	mail_ostatni_dzien_at?: string | null;
	mail_wygasla_at?: string | null;
	// Kod krótkiego linku do SMS-a (/w/<kod>), nadawany przy pierwszej prośbie (krotkiLinkDla).
	kod_krotki?: string | null;
};

// ---------- Link: /odnowienie/<id>.<podpis> ----------
// Podpis HMAC liczy tylko serwer; w bazie nie ma nic, co pozwala go odtworzyć. Ten sam link
// można więc wysłać ponownie (przypomnienie), a nowy wniosek ma nowy identyfikator i nowy link.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const enc = new TextEncoder();

function sekretLinku(): string {
	const s = env.RENEWAL_LINK_SECRET || env.SUPABASE_SERVICE_ROLE_KEY;
	if (!s) throw error(500, 'Brak konfiguracji serwera');
	return s;
}

async function podpis(id: string): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey('raw', enc.encode(sekretLinku()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const pelny = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`crm-odnowienie:v1:${id}`)));
	return pelny.slice(0, 16);
}

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function kluczDla(id: string): Promise<string> {
	return `${id}.${b64url(await podpis(id))}`;
}

// Zwraca id odnowienia, gdy klucz jest prawdziwy; inaczej null (bez ujawniania powodu).
export async function sprawdzKlucz(klucz: string): Promise<string | null> {
	const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{22})$/.exec(klucz ?? '');
	if (!m || !UUID.test(m[1])) return null;
	const oczekiwany = b64url(await podpis(m[1]));
	if (oczekiwany.length !== m[2].length) return null;
	let roznica = 0;
	for (let i = 0; i < oczekiwany.length; i++) roznica |= oczekiwany.charCodeAt(i) ^ m[2].charCodeAt(i);
	return roznica === 0 ? m[1] : null;
}

// Linki dla klienta prowadzą na portal: CRM działa pod adresem *.pages.dev (tam też woła pg_cron), a klient
// dostaje adres portal.beautypolisa.eu — ten sam w e-mailu z automatu, z karty CRM i w SMS-ie.
export const PORTAL = 'https://portal.beautypolisa.eu';
export const originKlienta = (url: URL): string => (url.hostname.endsWith('.pages.dev') ? PORTAL : url.origin);

/**
 * Baza linków dla klientów firmy: adres CRM firmy (crm_tenants.adres_crm, np. https://crm2.auraconsulting.pl),
 * a bez niego — originKlienta. Link nie zależy od adresu, pod którym pracownik się zalogował.
 */
export async function originFirmy(admin: SupabaseClient, tenantId: string, url: URL): Promise<string> {
	const { data } = await admin.from('crm_tenants').select('adres_crm').eq('id', tenantId).maybeSingle();
	return adresLinkow((data as { adres_crm?: string | null } | null)?.adres_crm, url);
}

/** Jak originFirmy, z pamięcią na czas jednego żądania (zadanie dzienne przechodzi przez wnioski wielu firm). */
export function originyFirm(admin: SupabaseClient, url: URL): (tenantId: string) => Promise<string> {
	const m = new Map<string, Promise<string>>();
	return (tenantId) => {
		let o = m.get(tenantId);
		if (!o) {
			o = originFirmy(admin, tenantId, url);
			m.set(tenantId, o);
		}
		return o;
	};
}

export function bazaLinku(origin: string): string {
	return (env.RENEWAL_LINK_BASE || origin).replace(/\/$/, '');
}

export async function linkDla(id: string, origin: string): Promise<string> {
	return `${bazaLinku(origin)}/odnowienie/${await kluczDla(id)}`;
}

// Krótki link do SMS-a: <portal>/w/<kod> przekierowuje na pełny link (trasa /w/[kod]). Kod nadajemy przy
// pierwszej prośbie i nie zmieniamy go — kolejne kopiowanie daje ten sam adres. Kolizja kodu (unikalny
// indeks) to tylko kolejne losowanie. null, gdy kodu nie udało się zapisać (wtedy zostaje pełny link).
export async function krotkiLinkDla(admin: SupabaseClient, r: Pick<RenewalRow, 'id'> & { kod_krotki?: string | null }, origin: string): Promise<string | null> {
	let kod = r.kod_krotki ?? null;
	for (let proba = 0; !kod && proba < 3; proba++) {
		const { data, error: e } = await admin
			.from('crm_renewals')
			.update({ kod_krotki: losowyKod() })
			.eq('id', r.id)
			.is('kod_krotki', null)
			.select('kod_krotki')
			.maybeSingle();
		if (data?.kod_krotki) kod = data.kod_krotki;
		else if (!e) {
			// Kod nadało w międzyczasie inne żądanie.
			const { data: obecny } = await admin.from('crm_renewals').select('kod_krotki').eq('id', r.id).maybeSingle();
			kod = obecny?.kod_krotki ?? null;
			break;
		}
	}
	return kod ? `${bazaLinku(origin)}/w/${kod}` : null;
}

// ---------- Daty (czas polski) ----------

export function dzisWarszawa(dni = 0): string {
	return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(new Date(Date.now() + dni * 86_400_000));
}

export function dodajDni(data: string, dni: number): string {
	const d = new Date(`${data}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + dni);
	return d.toISOString().slice(0, 10);
}

// Nowy okres: od dnia po końcu obecnej polisy, na 12 miesięcy.
export function nowyOkres(okresDo: string): { od: string; do: string } {
	const od = dodajDni(okresDo, 1);
	const d = new Date(`${od}T12:00:00Z`);
	d.setUTCFullYear(d.getUTCFullYear() + 1);
	d.setUTCDate(d.getUTCDate() - 1);
	return { od, do: d.toISOString().slice(0, 10) };
}

// Koniec dnia w Warszawie (z uwzględnieniem czasu letniego) jako znacznik UTC.
export function koniecDniaWarszawa(data: string): string {
	const poludnie = new Date(`${data}T12:00:00Z`);
	const godzWarszawa = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', hour: '2-digit', hourCycle: 'h23' }).format(poludnie));
	const przesuniecie = godzWarszawa - 12;
	return new Date(Date.parse(`${data}T23:59:59Z`) - przesuniecie * 3_600_000).toISOString();
}

// ---------- Polisa w programie OC beauty ----------

export type PolisaProgramu = {
	id: string;
	tenant_id: string;
	klient_id: string;
	nr_polisy: string | null;
	data_od: string | null;
	data_do: string;
	skladka_przypisana: number | null;
	suma_gwarancyjna: number | null;
	program_nr: string;
	tu_nazwa: string | null;
	klient: { id: string; nazwa: string; email: string | null; opiekun_id: string | null };
};

// Wczytuje certyfikat z programu OC beauty (umowa generalna ug_podtyp = oc_beauty) i sprawdza,
// czy można dla niego otworzyć wniosek o odnowienie. Rzuca 400/404 z komunikatem dla pracownika.
export async function polisaProgramu(admin: SupabaseClient, tenantId: string, polisaId: string): Promise<PolisaProgramu> {
	if (!UUID.test(polisaId ?? '')) throw error(400, { message: 'Nieprawidłowa polisa.' });
	const { data: p, error: e1 } = await admin
		.from('crm_policies')
		.select('id, tenant_id, klient_id, nr_polisy, data_od, data_do, skladka_przypisana, suma_gwarancyjna, parent_id, deleted_at, zakonczona_od, crm_insurers(nazwa)')
		.eq('id', polisaId)
		.eq('tenant_id', tenantId)
		.maybeSingle();
	if (e1) throw error(500, { message: 'Nie udało się wczytać polisy.' });
	if (!p || p.deleted_at) throw error(404, { message: 'Nie znaleziono polisy.' });
	// Decyzja „zakończ polisę” (wypowiedzenie albo brak odnowienia) zamyka drogę do wniosku — także automatowi.
	if (p.zakonczona_od) throw error(400, { message: 'Polisa została zakończona — nie podlega odnowieniu. Cofnij zakończenie na karcie polisy, jeśli to pomyłka.' });
	if (!p.parent_id) throw error(400, { message: 'Wniosek o odnowienie dotyczy certyfikatów z programu OC beauty.' });

	const { data: ug } = await admin
		.from('crm_policies')
		.select('nr_polisy, typ_umowy, ug_podtyp, tenant_id')
		.eq('id', p.parent_id)
		.maybeSingle();
	if (!ug || ug.tenant_id !== tenantId || ug.typ_umowy !== 'generalna' || ug.ug_podtyp !== 'oc_beauty') {
		throw error(400, { message: 'Wniosek o odnowienie dotyczy certyfikatów z programu OC beauty.' });
	}
	if (!p.data_do) throw error(400, { message: 'Polisa nie ma daty końca ochrony.' });

	const { data: nastepca } = await admin
		.from('crm_policies')
		.select('id')
		.eq('renewal_of', p.id)
		.is('deleted_at', null)
		.limit(1);
	if (nastepca?.length) throw error(400, { message: 'Ta polisa została już odnowiona w CRM.' });

	const { data: klient } = await admin
		.from('crm_clients')
		.select('id, nazwa, email, opiekun_id, tenant_id, aktywny')
		.eq('id', p.klient_id)
		.maybeSingle();
	if (!klient || klient.tenant_id !== tenantId) throw error(400, { message: 'Polisa nie ma klienta.' });
	if (klient.aktywny === false) throw error(400, { message: 'Klient jest nieaktywny (zakończył działalność) — wniosek o odnowienie nie zostanie utworzony.' });

	const insurer = Array.isArray(p.crm_insurers) ? p.crm_insurers[0] : p.crm_insurers;
	// Numer programu bez dopisku roku („WA50/003353/24/A_2026” → „WA50/003353/24/A”).
	const programNr = String(ug.nr_polisy ?? '').replace(/_\d{4}$/, '');
	return {
		id: p.id,
		tenant_id: p.tenant_id,
		klient_id: p.klient_id,
		nr_polisy: p.nr_polisy,
		data_od: p.data_od,
		data_do: p.data_do,
		skladka_przypisana: p.skladka_przypisana,
		suma_gwarancyjna: p.suma_gwarancyjna,
		program_nr: programNr,
		tu_nazwa: (insurer as { nazwa?: string } | null)?.nazwa ?? null,
		klient: { id: klient.id, nazwa: klient.nazwa, email: EMAIL_RE.test(klient.email ?? '') ? klient.email!.trim() : null, opiekun_id: klient.opiekun_id }
	};
}

// Tworzy wniosek (status „utworzony”). Gdy polisa ma aktywny wniosek: przy `zastap` unieważnia go,
// inaczej rzuca 409 { aktywny: true }.
export async function utworzOdnowienie(
	admin: SupabaseClient,
	p: PolisaProgramu,
	// przez: kto utworzył wniosek, gdy nie pracownik (np. 'asystent_ai'); domyślnie 'automat'.
	o: { zastap?: boolean; utworzyl?: string | null; przez?: string }
): Promise<RenewalRow> {
	const { data: aktywne } = await admin
		.from('crm_renewals')
		.select('id, status')
		.eq('polisa_id', p.id)
		.not('status', 'in', '(wygasl,anulowany)');
	if (aktywne?.length) {
		if (!o.zastap) throw error(409, { message: 'Ta polisa ma już aktywny wniosek o odnowienie.', aktywny: true } as App.Error);
		for (const a of aktywne) {
			await admin.from('crm_renewals').update({ status: 'anulowany', updated_at: new Date().toISOString() }).eq('id', a.id);
			await zapiszZdarzenie(admin, { id: a.id, tenant_id: p.tenant_id }, 'anulowanie', null, { powod: 'zastąpiony nowym wnioskiem', przez: o.utworzyl ?? null });
		}
	}

	// Link jest ważny do końca obecnej ochrony (dzień przed odnowieniem) — nie dłużej.
	const wazny_do = koniecDniaWarszawa(p.data_do);
	if (Date.parse(wazny_do) <= Date.now()) {
		throw error(400, { message: 'Ochrona z tego certyfikatu już się skończyła — wniosku online nie da się wysłać. Odnów polisę ręcznie.' });
	}
	const test = trybTestowy(await ustawieniaFirmy(admin, p.tenant_id));

	const { data, error: e } = await admin
		.from('crm_renewals')
		.insert({
			tenant_id: p.tenant_id,
			polisa_id: p.id,
			klient_id: p.klient_id,
			status: 'utworzony',
			email: test ? adresTestowy() : p.klient.email,
			nr_polisy: p.nr_polisy,
			tu_nazwa: p.tu_nazwa,
			program: `Program Ubezpieczenia OC nr ${p.program_nr}`,
			klient_nazwa: p.klient.nazwa,
			suma: p.suma_gwarancyjna,
			skladka: p.skladka_przypisana,
			okres_od: p.data_od,
			okres_do: p.data_do,
			wazny_do,
			created_by: o.utworzyl ?? null
		})
		.select('*')
		.single();
	if (e || !data) {
		if (e?.code === '23505') throw error(409, { message: 'Ta polisa ma już aktywny wniosek o odnowienie.', aktywny: true } as App.Error);
		throw error(500, { message: 'Nie udało się utworzyć wniosku.' });
	}
	await zapiszZdarzenie(admin, data, 'utworzenie', null, { przez: o.przez ?? o.utworzyl ?? 'automat' });
	if (test) await zapiszZdarzenie(admin, data, 'tryb_testowy', null, { adres: adresTestowy() });
	return data as RenewalRow;
}

// ---------- Pierwsza polisa: klient bez certyfikatu ----------

export type KlientDoWniosku = {
	id: string;
	tenant_id: string;
	nazwa: string;
	email: string | null;
	opiekun_id: string | null;
	firma: Firma;
};

// Klient z kartoteki, dla którego pracownik wysyła link do APK i wniosku o pierwszą polisę. Dane firmy
// trafiają do formularza jako podpowiedź (klient je poprawia). Rzuca 400/404 z komunikatem dla pracownika.
export async function klientDoWniosku(admin: SupabaseClient, tenantId: string, klientId: string): Promise<KlientDoWniosku> {
	if (!UUID.test(klientId ?? '')) throw error(400, { message: 'Nieprawidłowy klient.' });
	const { data: k, error: e } = await admin
		.from('crm_clients')
		.select('id, tenant_id, nazwa, nip, regon, ulica, email, telefon, opiekun_id, aktywny')
		.eq('id', klientId)
		.eq('tenant_id', tenantId)
		.maybeSingle();
	if (e) throw error(500, { message: 'Nie udało się wczytać klienta.' });
	if (!k) throw error(404, { message: 'Nie znaleziono klienta.' });
	if ((k as { aktywny?: boolean }).aktywny === false) throw error(400, { message: 'Klient jest nieaktywny (zakończył działalność) — przywróć aktywność na karcie klienta, zanim wyślesz wniosek.' });
	// „ul. Bolkowska 2A/28, 01-466 Warszawa” → ulica, kod, miejscowość (gdy adres jest w jednym polu).
	const adres = String(k.ulica ?? '').trim();
	const m = /^(.*?),?\s*(\d{2}-\d{3})\s+(.+)$/.exec(adres);
	const cyfry = (v: unknown) => (typeof v === 'string' ? v.replace(/\D/g, '') : '');
	const email = EMAIL_RE.test(k.email ?? '') ? k.email!.trim() : null;
	return {
		id: k.id,
		tenant_id: k.tenant_id,
		nazwa: k.nazwa,
		email,
		opiekun_id: k.opiekun_id,
		firma: {
			nazwa: k.nazwa ?? '',
			nip: cyfry(k.nip).length === 10 ? cyfry(k.nip) : '',
			regon: [9, 14].includes(cyfry(k.regon).length) ? cyfry(k.regon) : '',
			ulica: m ? m[1].trim() : adres,
			kod: m ? m[2] : '',
			miasto: m ? m[3].trim() : '',
			email: email ?? '',
			telefon: String(k.telefon ?? '').trim()
		}
	};
}

// Tworzy wniosek o pierwszą polisę (status „utworzony”, link ważny 30 dni). Gdy klient ma aktywny taki
// wniosek: przy `zastap` unieważnia go, inaczej rzuca 409 { aktywny: true }.
export async function utworzNowyWniosek(
	admin: SupabaseClient,
	k: KlientDoWniosku,
	o: { zastap?: boolean; utworzyl?: string | null; przez?: string }
): Promise<RenewalRow> {
	const { data: aktywne } = await admin
		.from('crm_renewals')
		.select('id, status')
		.eq('klient_id', k.id)
		.is('polisa_id', null)
		.not('status', 'in', '(wygasl,anulowany)');
	if (aktywne?.length) {
		if (!o.zastap) throw error(409, { message: 'Ten klient ma już aktywny wniosek o pierwszą polisę.', aktywny: true } as App.Error);
		for (const a of aktywne) {
			await admin.from('crm_renewals').update({ status: 'anulowany', updated_at: new Date().toISOString() }).eq('id', a.id);
			await zapiszZdarzenie(admin, { id: a.id, tenant_id: k.tenant_id }, 'anulowanie', null, { powod: 'zastąpiony nowym wnioskiem', przez: o.utworzyl ?? null });
		}
	}
	const test = trybTestowy(await ustawieniaFirmy(admin, k.tenant_id));
	const { data, error: e } = await admin
		.from('crm_renewals')
		.insert({
			tenant_id: k.tenant_id,
			polisa_id: null,
			rodzaj: 'nowa',
			klient_id: k.id,
			status: 'utworzony',
			email: test ? adresTestowy() : k.email,
			nr_polisy: null,
			tu_nazwa: UBEZPIECZYCIEL,
			program: PROGRAM_NAZWA,
			klient_nazwa: k.nazwa,
			suma: null,
			skladka: null,
			okres_od: null,
			okres_do: null,
			wazny_do: koniecDniaWarszawa(dzisWarszawa(NOWY_LINK_DNI)),
			created_by: o.utworzyl ?? null
		})
		.select('*')
		.single();
	if (e || !data) {
		if (e?.code === '23505') throw error(409, { message: 'Ten klient ma już aktywny wniosek o pierwszą polisę.', aktywny: true } as App.Error);
		throw error(500, { message: 'Nie udało się utworzyć wniosku.' });
	}
	await zapiszZdarzenie(admin, data, 'utworzenie', null, { przez: o.przez ?? o.utworzyl ?? 'pracownik', rodzaj: 'nowa' });
	if (test) await zapiszZdarzenie(admin, data, 'tryb_testowy', null, { adres: adresTestowy() });
	return data as RenewalRow;
}

export const czyNowa = (r: Pick<RenewalRow, 'rodzaj'>) => r.rodzaj === 'nowa';

// Nowy okres ubezpieczenia: po odnowieniu — od dnia po końcu certyfikatu; przy pierwszej polisie — od dnia,
// który klient wskazał we wniosku (przed złożeniem: od jutra, orientacyjnie).
export function okresNowyWniosku(r: Pick<RenewalRow, 'rodzaj' | 'okres_do' | 'wniosek'>): { od: string; do: string } {
	if (r.rodzaj === 'nowa') return okresOdDaty(r.wniosek?.nowa?.ochrona_od || dzisWarszawa(1));
	return nowyOkres(r.okres_do ?? dzisWarszawa());
}

// ---------- Dziennik zdarzeń ----------

export type Klient = { ip: string | null; ua: string | null };

export function klientZadania(request: Request, getClientAddress?: () => string): Klient {
	let ip = request.headers.get('cf-connecting-ip');
	if (!ip && getClientAddress) {
		try {
			ip = getClientAddress();
		} catch {
			ip = null;
		}
	}
	return { ip: ip?.slice(0, 64) ?? null, ua: request.headers.get('user-agent')?.slice(0, 500) ?? null };
}

export async function zapiszZdarzenie(
	admin: SupabaseClient,
	r: { id: string; tenant_id: string },
	zdarzenie: string,
	kto: Klient | null,
	szczegoly: Record<string, unknown> | null = null
) {
	const { error: e } = await admin.from('crm_renewal_events').insert({
		renewal_id: r.id,
		tenant_id: r.tenant_id,
		zdarzenie,
		ip: kto?.ip ?? null,
		user_agent: kto?.ua ?? null,
		szczegoly
	});
	if (e) console.error(`renewals: zdarzenie ${zdarzenie} nie zapisane: ${e.message}`);
}

// ---------- Wczytanie po kluczu (strona klienta) ----------

export async function odnowieniePoKluczu(admin: SupabaseClient, klucz: string): Promise<RenewalRow | null> {
	const id = await sprawdzKlucz(klucz);
	if (!id) return null;
	const { data } = await admin.from('crm_renewals').select('*').eq('id', id).maybeSingle();
	if (!data) return null;
	const r = data as RenewalRow;
	// Link po terminie gaśnie przy pierwszym użyciu (i w zadaniu dziennym).
	if ((AKTYWNE as readonly string[]).includes(r.status) && Date.parse(r.wazny_do) < Date.now()) {
		await admin.from('crm_renewals').update({ status: 'wygasl', updated_at: new Date().toISOString() }).eq('id', r.id).in('status', [...AKTYWNE]);
		r.status = 'wygasl';
	}
	if ((AKTYWNE as readonly string[]).includes(r.status) && (await anulujNieaktualny(admin, r))) r.status = 'anulowany';
	return r;
}

// Certyfikat odnowiony w CRM inną drogą (polisa z renewal_of) albo usunięty: wniosek online jest
// nieaktualny — anulujemy go, żeby klient nie składał wniosku i nie dostawał przypomnień.
export async function anulujNieaktualny(admin: SupabaseClient, r: Pick<RenewalRow, 'id' | 'tenant_id' | 'polisa_id'>): Promise<boolean> {
	// Wniosek o pierwszą polisę nie ma certyfikatu, który mógłby się zdezaktualizować.
	if (!r.polisa_id) return false;
	const [{ data: nastepca }, { data: polisa }] = await Promise.all([
		admin.from('crm_policies').select('id').eq('renewal_of', r.polisa_id).is('deleted_at', null).limit(1),
		admin.from('crm_policies').select('id, deleted_at').eq('id', r.polisa_id).maybeSingle()
	]);
	const powod = nastepca?.length ? 'polisa odnowiona w CRM' : !polisa || polisa.deleted_at ? 'polisa usunięta' : null;
	if (!powod) return false;
	const { data } = await admin
		.from('crm_renewals')
		.update({ status: 'anulowany', updated_at: new Date().toISOString() })
		.eq('id', r.id)
		.in('status', [...AKTYWNE])
		.select('id');
	if (data?.length) await zapiszZdarzenie(admin, r, 'anulowanie', null, { powod, przez: 'automat' });
	return true;
}

// Ochrona z certyfikatu kończy się (albo skończyła) bez kontynuacji: polisa nadal w CRM, niezakończona decyzją,
// klient aktywny i nie ma następczyni — ani odnowienia w CRM (renewal_of), ani innego certyfikatu klienta
// w programie OC beauty, który trwa dłużej (np. nowy certyfikat dodany bez powiązania z poprzednim).
// Tylko wtedy klient dostaje ostrzeżenie „ochrona kończy się dziś” albo „ochrona wygasła”.
export async function bezKontynuacji(admin: SupabaseClient, r: Pick<RenewalRow, 'tenant_id' | 'polisa_id' | 'okres_do'>): Promise<boolean> {
	if (!r.polisa_id || !r.okres_do) return false;
	const { data: p } = await admin
		.from('crm_policies')
		.select('id, klient_id, data_do, deleted_at, zakonczona_od')
		.eq('id', r.polisa_id)
		.eq('tenant_id', r.tenant_id)
		.maybeSingle();
	if (!p || p.deleted_at || p.zakonczona_od || p.data_do !== r.okres_do) return false;
	const [{ data: klient }, { data: nastepca }, { data: umowy }] = await Promise.all([
		admin.from('crm_clients').select('aktywny').eq('id', p.klient_id).maybeSingle(),
		admin.from('crm_policies').select('id').eq('renewal_of', p.id).is('deleted_at', null).limit(1),
		admin.from('crm_policies').select('id').eq('tenant_id', r.tenant_id).eq('typ_umowy', 'generalna').eq('ug_podtyp', 'oc_beauty').is('deleted_at', null)
	]);
	if (!klient || klient.aktywny === false || nastepca?.length) return false;
	const ugIds = (umowy ?? []).map((u) => u.id);
	if (!ugIds.length) return true;
	const { data: dalszy } = await admin
		.from('crm_policies')
		.select('id')
		.eq('tenant_id', r.tenant_id)
		.eq('klient_id', p.klient_id)
		.in('parent_id', ugIds)
		.neq('id', p.id)
		.is('deleted_at', null)
		.gt('data_do', p.data_do)
		.limit(1);
	return !dalszy?.length;
}

export const czyAktywny = (r: RenewalRow) => (AKTYWNE as readonly string[]).includes(r.status);

// Pliki w folderze wniosku, których nie ma na liście załączników (usunięte z listy albo wgrane
// jednorazowym adresem po złożeniu) — kasujemy, żeby nie zostawały w magazynie bez śladu w CRM.
export async function usunSierotyPlikow(admin: SupabaseClient, r: Pick<RenewalRow, 'id' | 'tenant_id' | 'zalaczniki'>): Promise<number> {
	const folder = `${r.tenant_id}/${r.id}`;
	const { data: pliki } = await admin.storage.from(BUCKET).list(folder, { limit: 1000 });
	// Pliki generowane przez serwer (PDF wniosku, PDF APK i PDF ankiety Ergo Hestii) zostają zawsze.
	const zostaja = new Set([...(r.zalaczniki ?? []).map((z) => z.path.split('/').pop()), 'wniosek-odnowienia.pdf', 'apk.pdf', 'ankieta.pdf']);
	const sieroty = (pliki ?? []).filter((p) => p.id && !zostaja.has(p.name)).map((p) => `${folder}/${p.name}`);
	if (sieroty.length) await admin.storage.from(BUCKET).remove(sieroty);
	return sieroty.length;
}

// Obecna suma gwarancyjna: z polisy, a gdy jej brak — odczytana ze składki (tylko jednoznacznie).
export const sumaObecna = (r: Pick<RenewalRow, 'suma' | 'skladka'>): number | null =>
	r.suma != null ? Number(r.suma) : sumaZeSkladki(r.skladka != null ? Number(r.skladka) : null);
// Czy obecny certyfikat ma już ochronę prawną (składka = stawka z tabeli + 92 zł).
export const opObecnie = (r: Pick<RenewalRow, 'suma' | 'skladka'>): boolean =>
	ochronaPrawnaWSkladce(r.skladka != null ? Number(r.skladka) : null, sumaObecna(r));

// NIP i REGON klienta z kartoteki do podpowiedzi w ankiecie: same cyfry, tylko w poprawnej długości
// (NIP 10, REGON 9 albo 14) — „PL 526-025-02-74” → „5260250274”, śmieci → null.
// Zgody: bieżący stan z kartoteki (null, gdy nigdy nie pytano) — formularz pokazuje go, dopóki klient nie podpisze APK.
// Pierwsza polisa: także dane firmy do podpowiedzi we wniosku (nazwa, adres, e-mail, telefon).
export type DaneKlienta = { nip: string | null; regon: string | null; zgody: { email: boolean; sms: boolean } | null; firma: Firma | null };
export async function daneKlienta(admin: SupabaseClient, r: Pick<RenewalRow, 'klient_id' | 'tenant_id' | 'rodzaj'>): Promise<DaneKlienta> {
	const { data } = await admin.from('crm_clients').select('nip, regon, tenant_id, zgoda_email, zgoda_sms').eq('id', r.klient_id).maybeSingle();
	if (!data || data.tenant_id !== r.tenant_id) return { nip: null, regon: null, zgody: null, firma: null };
	const cyfry = (v: unknown) => (typeof v === 'string' ? v.replace(/\D/g, '') : '');
	const nip = cyfry(data.nip);
	const regon = cyfry(data.regon);
	const zgody = data.zgoda_email == null && data.zgoda_sms == null ? null : { email: data.zgoda_email === true, sms: data.zgoda_sms === true };
	const firma = r.rodzaj === 'nowa' ? await klientDoWniosku(admin, r.tenant_id, r.klient_id).then((k) => k.firma).catch(() => null) : null;
	return { nip: nip.length === 10 ? nip : null, regon: regon.length === 9 || regon.length === 14 ? regon : null, zgody, firma };
}

export function widok(r: RenewalRow, klient: DaneKlienta | null = null): WidokOdnowienia {
	if (r.status === 'anulowany') return { stan: 'anulowany' };
	if (r.status === 'wygasl') return { stan: 'wygasl' };
	if (r.status === 'zlozony') {
		return { stan: 'zlozony', rodzaj: r.rodzaj ?? 'odnowienie', klient: r.klient_nazwa ?? '', nr_polisy: r.nr_polisy, decyzja: r.decyzja as 'bez_zmian', zlozono_at: r.zlozono_at ?? '' };
	}
	const nowa = r.rodzaj === 'nowa';
	return {
		stan: 'aktywny',
		rodzaj: r.rodzaj ?? 'odnowienie',
		status: r.status as 'otwarty',
		klient: r.klient_nazwa ?? '',
		nr_polisy: r.nr_polisy,
		ubezpieczyciel: nazwaUbezpieczyciela(r.tu_nazwa),
		program: r.program,
		suma: nowa ? null : sumaObecna(r),
		skladka: nowa ? null : r.skladka,
		polisa_indywidualna: !nowa && polisaIndywidualna(r),
		okres_obecny: { od: r.okres_od, do: r.okres_do },
		okres_nowy: okresNowyWniosku(r),
		wazny_do: r.wazny_do,
		apk_wypelniona: !!r.apk_at && !r.apk_odmowa,
		apk_odmowa: r.apk_odmowa,
		ochrona_prawna_obecnie: opObecnie(r),
		apk: r.apk_odmowa ? null : r.apk,
		zalaczniki: (r.zalaczniki ?? []).map(({ id, typ, nazwa, rozmiar, mime, osoba, osoba_nazwa, zabieg }) => ({
			id, typ, nazwa, rozmiar, mime, osoba: osoba ?? null, osoba_nazwa: osoba_nazwa ?? null, zabieg: zabieg ?? null
		})),
		nip: klient?.nip ?? null,
		regon: klient?.regon ?? null,
		zgody: r.zgody ? { email: r.zgody.email === true, sms: r.zgody.sms === true } : (klient?.zgody ?? null),
		podpis_apk_at: r.podpis_apk_at ?? null,
		rodo_apk: r.zgody?.rodo?.zgoda === true,
		firma: nowa ? (klient?.firma ?? null) : null,
		ochrona_od: nowa ? zakresOchronyOd(dzisWarszawa()) : null
	};
}

// Zapis z kontrolą wersji (updated_at): dwa równoległe żądania klienta nie nadpiszą sobie zmian.
export async function zapiszZWersja(
	admin: SupabaseClient,
	r: RenewalRow,
	zmiany: Partial<RenewalRow>
): Promise<RenewalRow | null> {
	const { data } = await admin
		.from('crm_renewals')
		.update({ ...zmiany, updated_at: new Date().toISOString() })
		.eq('id', r.id)
		.eq('updated_at', r.updated_at)
		.in('status', [...AKTYWNE])
		.select('*')
		.maybeSingle();
	return (data as RenewalRow) ?? null;
}

export async function ustawieniaFirmy(admin: SupabaseClient, tenantId: string) {
	const { data } = await admin.from('crm_tenants').select('id, nazwa, resend_api_key, features').eq('id', tenantId).maybeSingle();
	return data as { id: string; nazwa: string; resend_api_key: string | null; features: Record<string, boolean> | null } | null;
}

// SMSAPI firmy (token czyta tylko serwer). SMS do klienta wychodzi, gdy firma ma token i wniosek nie jest testowy.
export async function smsFirmy(admin: SupabaseClient, tenantId: string): Promise<{ token: string | null; nadawca: string | null; features: Record<string, boolean> | null }> {
	const { data } = await admin.from('crm_tenants').select('smsapi_token, sms_nadawca, features').eq('id', tenantId).maybeSingle();
	const t = data as { smsapi_token: string | null; sms_nadawca: string | null; features: Record<string, boolean> | null } | null;
	return { token: t?.smsapi_token ?? null, nadawca: t?.sms_nadawca ?? null, features: t?.features ?? null };
}
export async function smsDostepny(admin: SupabaseClient, r: Pick<RenewalRow, 'tenant_id' | 'email'>): Promise<boolean> {
	const f = await smsFirmy(admin, r.tenant_id);
	return !!f.token && !czyTest({ features: f.features }, r);
}

export const nadawca = () => env.RENEWAL_EMAIL_FROM || 'BeautyPolisa <odnowienia@beautypolisa.eu>';
export const biuro = () => env.RENEWAL_OFFICE_EMAIL || 'odnowienia@auraexpert.pl';

// Tryb testowy (moduł „odnowienia_test” w SAAS Admin): każdy e-mail odnowień — do klienta i do biura —
// trafia na adres testowy, z dopiskiem [TEST] w temacie. Wniosek utworzony w trybie testowym ma
// adres testowy zapisany zamiast adresu klienta, więc nie napisze do klienta także po wyłączeniu trybu.
export const adresTestowy = () => env.RENEWAL_TEST_EMAIL || ADRES_TESTOWY;
export const trybTestowy = (firma: { features?: Record<string, boolean> | null } | null) => firma?.features?.odnowienia_test === true;
// Wniosek jest testowy, gdy firma ma włączony tryb albo wniosek powstał w trybie testowym (adres testowy).
export const czyTest = (firma: { features?: Record<string, boolean> | null } | null, r: Pick<RenewalRow, 'email'>) =>
	trybTestowy(firma) || (!!r.email && r.email.trim().toLowerCase() === adresTestowy().trim().toLowerCase());
export const PREFIKS_TESTU = '[TEST] ';

/** Wniosek założony w trybie testowym — zamiast adresu klienta ma zapisany adres testowy. */
export const wniosekTestowy = (email: string | null | undefined) =>
	!!email && email.trim().toLowerCase() === adresTestowy().trim().toLowerCase();

/**
 * Które certyfikaty automat pomija, a które może zaprosić mimo istniejącego wniosku.
 * Prawdziwy wniosek (także anulowany albo wygasły) blokuje automat — ponowne zaproszenie to decyzja
 * doradcy. Wniosek testowy nie blokuje: klient go nie widział, więc po wyłączeniu trybu testowego
 * automat zastępuje go prawdziwym (`tylkoTestowe` → utworzOdnowienie z `zastap`).
 */
/**
 * Certyfikaty z wnioskiem, które automat ma zostawić doradcy (maWniosek), i te z samymi wnioskami testowymi,
 * które automat zastępuje prawdziwym linkiem (tylkoTestowe). Wniosek testowy anulowany przez pracownika
 * to już decyzja doradcy („odnowienie ręczne”) — blokuje automat jak prawdziwy wniosek.
 */
export function podzielWnioski(wnioski: { polisa_id: string | null; email: string | null; status?: string | null }[]) {
	const maWniosek = new Set<string>();
	const testowe = new Set<string>();
	// Wnioski o pierwszą polisę (bez certyfikatu) nie dotyczą automatu odnowień.
	for (const w of wnioski) if (w.polisa_id) (wniosekTestowy(w.email) && w.status !== 'anulowany' ? testowe : maWniosek).add(w.polisa_id);
	const tylkoTestowe = new Set([...testowe].filter((id) => !maWniosek.has(id)));
	return { maWniosek, tylkoTestowe };
}
