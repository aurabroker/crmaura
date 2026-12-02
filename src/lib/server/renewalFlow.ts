import type { SupabaseClient } from '@supabase/supabase-js';
import { base64, wyslijEmail, type WynikWysylki, type Zalacznik } from '$lib/server/mail';
import {
	BUCKET,
	PREFIKS_TESTU,
	adresTestowy,
	biuro,
	czyTest,
	dodajDni,
	dzisWarszawa,
	linkDla,
	nadawca,
	ustawieniaFirmy,
	zapiszZdarzenie,
	type Klient,
	type RenewalRow
} from '$lib/server/renewals';
import {
	mailApk,
	mailBiuro,
	mailOchronaWygasla,
	mailOstatniDzien,
	mailPotwierdzenie,
	mailZaproszenie,
	pdfAnkieta,
	pdfApk,
	pdfWniosku,
	opisPodpisuAnkiety,
	sygnalyApk,
	BRAK_PDF_ANKIETY,
	BRAK_PDF_ANKIETY_PODPISANEJ,
	decyzjaTekst,
	opisNowej,
	opisSkladki,
	opisZmian,
	type PodpisAnkietyPdf
} from '$lib/server/renewalDocs';
import { pobierzPodpis, pobierzPodpisy, podpisDoPdf, skrotDla, type PodpisZBazy } from '$lib/server/podpis';
import { formatSuma } from '$lib/renewals/program';
import type { ZrodloPodpisu } from '$lib/renewals/podpis';

type PdfEvent = Parameters<typeof pdfWniosku>[0];

const AKTYWNE = ['utworzony', 'wyslany', 'otwarty', 'apk'];
// Ścieżka PDF analizy potrzeb w magazynie (karta klienta → Załączniki szuka jej pod tą nazwą).
export const sciezkaPdfApk = (r: Pick<RenewalRow, 'tenant_id' | 'id'>) => `${r.tenant_id}/${r.id}/apk.pdf`;
// Limit e-maili z PDF APK na jeden wniosek (poprawki APK) i odstęp między nimi — link nie może służyć
// do zasypywania skrzynki ani wyczerpania limitu wysyłki firmy. PDF w magazynie odświeża się zawsze.
const APK_MAILE_MAKS = 5;
const APK_MAILE_ODSTEP_MS = 60_000;

async function moznaWyslacApk(admin: SupabaseClient, r: RenewalRow): Promise<boolean> {
	const { data } = await admin
		.from('crm_renewal_events')
		.select('at')
		.eq('renewal_id', r.id)
		.in('zdarzenie', ['email_apk', 'blad_email_apk'])
		.order('at', { ascending: false })
		.limit(APK_MAILE_MAKS);
	const wyslane = data ?? [];
	if (wyslane.length >= APK_MAILE_MAKS) return false;
	const ostatni = wyslane[0]?.at ? Date.parse(wyslane[0].at) : 0;
	return Date.now() - ostatni >= APK_MAILE_ODSTEP_MS;
}

// PDF APK do magazynu (upsert). Zwraca bajty albo null przy błędzie (zapisanym w dzienniku).
// Oświadczenie o odmowie w brzmieniu z chwili odmowy (dziennik), nie bieżąca stała z programu.
async function trescOdmowy(admin: SupabaseClient, r: RenewalRow): Promise<string | null> {
	if (!r.apk_odmowa) return null;
	const { data } = await admin
		.from('crm_renewal_events')
		.select('szczegoly')
		.eq('renewal_id', r.id)
		.eq('zdarzenie', 'apk_odmowa')
		.order('at', { ascending: false })
		.limit(1)
		.maybeSingle();
	const t = (data?.szczegoly as { tresc?: unknown } | null)?.tresc;
	return typeof t === 'string' && t ? t : null;
}

async function zapiszPdfApk(event: PdfEvent, admin: SupabaseClient, r: RenewalRow, kto: Klient): Promise<Uint8Array | null> {
	try {
		// Podpis klienta pod APK (wnioski sprzed podpisów go nie mają — PDF powstaje bez bloku podpisu).
		const [tresc, podpis] = await Promise.all([trescOdmowy(admin, r), pobierzPodpis(admin, r.id, 'apk')]);
		const pdf = await pdfApk(event, r, kto, { trescOdmowy: tresc, podpis: podpisDoPdf(podpis) });
		const { error: e } = await admin.storage.from(BUCKET).upload(sciezkaPdfApk(r), pdf, { contentType: 'application/pdf', upsert: true });
		if (e) throw e;
		return pdf;
	} catch (e) {
		console.error('renewals: PDF APK nie powstał:', (e as Error)?.message ?? e);
		await zapiszZdarzenie(admin, r, 'blad_pdf_apk', null, { blad: String((e as Error)?.message ?? e).slice(0, 300) });
		return null;
	}
}

// PDF APK na żądanie z CRM: wnioski złożone przed osobnym PDF APK (do wersji 1.36.0 APK było częścią PDF
// wniosku) albo po błędzie przy APK. IP i przeglądarka z zapisu APK w dzienniku. Bez e-maila do klienta.
// Zwraca ścieżkę pliku albo null, gdy wniosek nie ma APK albo PDF nie powstał (błąd w dzienniku).
export async function pdfApkNaZadanie(event: PdfEvent, admin: SupabaseClient, r: RenewalRow, przez: string): Promise<string | null> {
	if (!r.apk_at) return null;
	const { data: jest } = await admin.storage.from(BUCKET).list(`${r.tenant_id}/${r.id}`, { search: 'apk.pdf', limit: 10 });
	if ((jest ?? []).some((p) => p.name === 'apk.pdf')) return sciezkaPdfApk(r);
	const { data: zapis } = await admin
		.from('crm_renewal_events')
		.select('ip, user_agent')
		.eq('renewal_id', r.id)
		.in('zdarzenie', ['apk', 'apk_odmowa'])
		.order('at', { ascending: false })
		.limit(1)
		.maybeSingle();
	const pdf = await zapiszPdfApk(event, admin, r, { ip: zapis?.ip ?? null, ua: zapis?.user_agent ?? null });
	if (!pdf) return null;
	await zapiszZdarzenie(admin, r, 'pdf_apk_utworzony', null, { przez });
	return sciezkaPdfApk(r);
}

const nazwaPdfApk = (r: RenewalRow) => `APK-${(r.nr_polisy ?? r.id).replace(/[^\w.-]+/g, '_')}.pdf`;

// PDF ankiety Ergo Hestii — osobny dokument do podpisu klienta (karta polisy i karta klienta szukają go pod tą nazwą).
export const sciezkaPdfAnkiety = (r: Pick<RenewalRow, 'tenant_id' | 'id'>) => `${r.tenant_id}/${r.id}/ankieta.pdf`;
const nazwaPdfAnkiety = (r: RenewalRow) => `Ankieta-ERGO-${(r.nr_polisy ?? r.id).replace(/[^\w.-]+/g, '_')}.pdf`;

// PDF ankiety do magazynu (upsert). Zwraca bajty albo null przy błędzie (zapisanym w dzienniku) —
// błąd ankiety nie wstrzymuje e-maila z wnioskiem. Ankieta podpisana elektronicznie bez podpisu (błąd odczytu
// bazy albo skrót niezgodny z treścią) to błąd — PDF bez podpisu nie może pójść do ubezpieczyciela.
async function zapiszPdfAnkiety(event: PdfEvent, admin: SupabaseClient, r: RenewalRow, kto: Klient, podpis: PodpisAnkietyPdf | null): Promise<Uint8Array | null> {
	try {
		const pdf = await pdfAnkieta(event, r, kto, { podpis });
		const { error: e } = await admin.storage.from(BUCKET).upload(sciezkaPdfAnkiety(r), pdf, { contentType: 'application/pdf', upsert: true });
		if (e) throw e;
		return pdf;
	} catch (e) {
		console.error('renewals: PDF ankiety nie powstał:', (e as Error)?.message ?? e);
		await zapiszZdarzenie(admin, r, 'blad_pdf_ankiety', null, { blad: String((e as Error)?.message ?? e).slice(0, 300) });
		return null;
	}
}

// PDF ankiety na żądanie z CRM (przycisk „Utwórz PDF ankiety”): gdy przy złożeniu PDF nie powstał (chwilowy błąd
// magazynu albo bazy). Ta sama droga co po złożeniu: podpis z bazy ze sprawdzeniem skrótu, PDF do magazynu.
// Wnioski sprzed osobnego PDF ankiety (ankieta bez NIP — jest w PDF wniosku) i niezłożone — null.
// Zwraca ścieżkę pliku albo null (błąd w dzienniku). Bez e-maila — PDF wysyła klientowi doradca.
export async function pdfAnkietyNaZadanie(event: PdfEvent, admin: SupabaseClient, r: RenewalRow, przez: string): Promise<string | null> {
	if (!r.ankieta || !('nip' in r.ankieta) || r.status !== 'zlozony') return null;
	const { data: jest } = await admin.storage.from(BUCKET).list(`${r.tenant_id}/${r.id}`, { search: 'ankieta.pdf', limit: 10 });
	if ((jest ?? []).some((p) => p.name === 'ankieta.pdf')) return sciezkaPdfAnkiety(r);
	const podpisy = r.podpis_ankiety_at ? await pobierzPodpisy(admin, r.id) : [];
	const podpis = r.podpis_ankiety_at
		? await podpisAnkietyDoPdf(admin, r, podpisy.find((p) => p.zakres === 'ankieta') ?? null, podpisy.find((p) => p.zakres === 'apk') ?? null)
		: null;
	// Bez IP: PDF ankiety idzie do ubezpieczyciela (pdfAnkieta nie drukuje IP).
	const pdf = await zapiszPdfAnkiety(event, admin, r, { ip: null, ua: null }, podpis);
	if (!pdf) return null;
	await zapiszZdarzenie(admin, r, 'pdf_ankiety_utworzony', null, { przez });
	return sciezkaPdfAnkiety(r);
}

// Historia e-maili klienta (karta klienta → E-maile). Błąd zapisu nie przerywa wysyłki.
// Zapisuje adres, na który e-mail faktycznie poszedł (w trybie testowym — adres testowy).
async function zapiszEmailKlienta(admin: SupabaseClient, r: RenewalRow, adres: string, temat: string, tresc: string, dostawcaId: string | null) {
	const { error: e } = await admin.from('crm_client_emails').insert({
		tenant_id: r.tenant_id,
		klient_id: r.klient_id,
		// Wniosek o pierwszą polisę nie ma jeszcze polisy.
		polisa_ids: r.polisa_id ? [r.polisa_id] : [],
		rodzaj: 'odnowienie',
		adres: adres.slice(0, 320),
		temat: temat.slice(0, 500),
		tresc: tresc.slice(0, 20000),
		dostawca_id: dostawcaId
	});
	if (e) console.error('renewals: historia e-maili:', e.message);
}

// Wysyła klientowi link do wniosku (albo przypomnienie). Status i daty aktualizuje tylko po udanej wysyłce.
export async function wyslijZaproszenie(
	admin: SupabaseClient,
	r: RenewalRow,
	origin: string,
	o: { przypomnienie?: boolean; kto?: string | null } = {}
): Promise<Exclude<WynikWysylki, { ok: true }> | { ok: true; id: string | null; adres: string; test: boolean }> {
	if (!r.email) return { ok: false, status: 400, blad: 'Klient nie ma adresu e-mail.' };
	const firma = await ustawieniaFirmy(admin, r.tenant_id);
	if (!firma?.resend_api_key) return { ok: false, status: 400, blad: 'Firma nie ma klucza Resend (SAAS Admin).' };

	const link = await linkDla(r.id, origin);
	const m = mailZaproszenie(r, link, o.przypomnienie);
	const test = czyTest(firma, r);
	const adres = test ? adresTestowy() : r.email;
	const temat = (test ? PREFIKS_TESTU : '') + m.temat;
	const wynik = await wyslijEmail(firma.resend_api_key, {
		from: nadawca(),
		to: [adres],
		replyTo: biuro(),
		subject: temat,
		html: m.html,
		text: m.tekst
	});
	if (!wynik.ok) {
		await zapiszZdarzenie(admin, r, o.przypomnienie ? 'blad_przypomnienia' : 'blad_wysylki', null, { status: wynik.status, blad: wynik.blad });
		return wynik;
	}
	const teraz = new Date().toISOString();
	const zmiany: Record<string, unknown> = o.przypomnienie
		? { przypomniano_at: teraz }
		: { wyslano_at: teraz, ...(r.status === 'utworzony' ? { status: 'wyslany' } : {}) };
	// Tylko aktywny wniosek: równoległe anulowanie nie zostanie cofnięte.
	await admin.from('crm_renewals').update({ ...zmiany, updated_at: teraz }).eq('id', r.id).in('status', AKTYWNE);
	await zapiszZdarzenie(admin, r, o.przypomnienie ? 'przypomnienie' : 'wyslanie', null, { przez: o.kto ?? 'automat', ...(test ? { test: adres } : {}) });
	// Link do wniosku nie trafia do historii — to jedyne uprawnienie klienta do formularza.
	await zapiszEmailKlienta(admin, r, adres, temat, m.tekst.replace(link, '[link do wniosku]'), wynik.id);
	if (!o.przypomnienie) await wyslanieWLeadzie(admin, r, { kanal: 'email', adres, przez: o.kto, test });
	return { ...wynik, adres, test };
}

// Lead klienta (Sprzedaż): otwarty (nowy / w kontakcie / oferta wysłana) — najnowszy, a bez otwartego — najstarszy.
async function leadKlienta(admin: SupabaseClient, r: Pick<RenewalRow, 'klient_id' | 'tenant_id'>): Promise<{ id: string; status: string } | null> {
	const { data } = await admin.from('crm_prospects').select('id, status, created_at').eq('klient_id', r.klient_id).eq('tenant_id', r.tenant_id).order('created_at', { ascending: false }).limit(20);
	const leady = (data ?? []) as { id: string; status: string }[];
	return leady.find((l) => ['nowy', 'w_kontakcie', 'oferta_wyslana'].includes(l.status)) ?? leady.at(-1) ?? null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Pierwsza polisa wysłana klientowi z CRM (e-mail albo SMS przez SMSAPI) — skądkolwiek (karta leada, karta klienta,
// asystent): wpis w aktywności leada i etap „nowy” → „w kontakcie”, żeby na liście leadów było widać, że klient
// dostał wniosek. Wniosek testowy (adres testowy) — tylko wpis z dopiskiem TEST. Błąd nie przerywa wysyłki (dziennik).
export async function wyslanieWLeadzie(
	admin: SupabaseClient,
	r: Pick<RenewalRow, 'id' | 'tenant_id' | 'klient_id' | 'rodzaj'>,
	o: { kanal: 'email' | 'sms'; adres?: string | null; przez?: string | null; test?: boolean }
) {
	if (r.rodzaj !== 'nowa') return;
	try {
		const lead = await leadKlienta(admin, r);
		if (!lead) return;
		const gdzie = o.adres ? ` (${o.adres})` : '';
		const tresc =
			(o.test ? 'TEST — na adres testowy: ' : '') +
			(o.kanal === 'email'
				? `Wysłano klientowi e-mailem link do APK i wniosku o pierwszą polisę OC${gdzie}.`
				: `Wysłano klientowi SMS (SMSAPI) z linkiem do APK i wniosku o pierwszą polisę OC${gdzie}.`);
		const autor = o.przez && UUID.test(o.przez) ? o.przez : null;
		await admin.from('crm_prospect_activities').insert({ tenant_id: r.tenant_id, prospect_id: lead.id, author_id: autor, typ: 'notatka', tresc });
		if (!o.test && lead.status === 'nowy') {
			await admin.from('crm_prospects').update({ status: 'w_kontakcie', status_zmieniony_at: new Date().toISOString() }).eq('id', lead.id).eq('status', 'nowy');
		}
	} catch (e) {
		console.error('renewals: lead po wysyłce:', (e as Error)?.message ?? e);
		await zapiszZdarzenie(admin, r, 'blad_leada', null, { blad: String((e as Error)?.message ?? e).slice(0, 300) });
	}
}

// Ostrzeżenie o końcu ochrony bez odnowienia: 'ostatni_dzien' (czerwony e-mail z linkiem do wniosku, ważnym
// do północy) albo 'wygasla' (ochrona skończyła się — kontakt z biurem). Tryb testowy jak przy zaproszeniu.
// Zajęcie pola mail_*_at (jednorazowość) robi zadanie dzienne przed wywołaniem.
export type Ostrzezenie = 'ostatni_dzien' | 'wygasla';
export async function wyslijOstrzezenie(
	admin: SupabaseClient,
	r: RenewalRow,
	origin: string,
	rodzaj: Ostrzezenie
): Promise<Exclude<WynikWysylki, { ok: true }> | { ok: true; id: string | null; adres: string; test: boolean }> {
	if (!r.email) return { ok: false, status: 400, blad: 'Klient nie ma adresu e-mail.' };
	const firma = await ustawieniaFirmy(admin, r.tenant_id);
	if (!firma?.resend_api_key) return { ok: false, status: 400, blad: 'Firma nie ma klucza Resend (SAAS Admin).' };
	const link = rodzaj === 'ostatni_dzien' ? await linkDla(r.id, origin) : null;
	const m = link ? mailOstatniDzien(r, link) : mailOchronaWygasla(r);
	const test = czyTest(firma, r);
	const adres = test ? adresTestowy() : r.email;
	const temat = (test ? PREFIKS_TESTU : '') + m.temat;
	const wynik = await wyslijEmail(firma.resend_api_key, { from: nadawca(), to: [adres], replyTo: biuro(), subject: temat, html: m.html, text: m.tekst });
	const zdarzenie = rodzaj === 'ostatni_dzien' ? 'ostrzezenie_ostatni_dzien' : 'ostrzezenie_wygasla';
	if (!wynik.ok) {
		await zapiszZdarzenie(admin, r, `blad_${zdarzenie}`, null, { status: wynik.status, blad: wynik.blad });
		return wynik;
	}
	await zapiszZdarzenie(admin, r, zdarzenie, null, { przez: 'automat', ...(test ? { test: adres } : {}) });
	await zapiszEmailKlienta(admin, r, adres, temat, link ? m.tekst.replace(link, '[link do wniosku]') : m.tekst, wynik.id);
	return { ...wynik, adres, test };
}

// Po APK (albo świadomej odmowie): PDF analizy potrzeb do magazynu i od razu e-mailem do klienta.
// To osobny dokument — wniosek przychodzi drugim e-mailem po złożeniu. Błędy trafiają do dziennika.
export async function poApk(event: PdfEvent, admin: SupabaseClient, r: RenewalRow, kto: Klient, o: { aktualizacja?: boolean } = {}) {
	const pdf = await zapiszPdfApk(event, admin, r, kto);
	if (!pdf || !r.email) return;
	if (!(await moznaWyslacApk(admin, r))) {
		await zapiszZdarzenie(admin, r, 'email_apk_pominiety', null, { powod: 'limit e-maili z APK dla wniosku' });
		return;
	}
	const firma = await ustawieniaFirmy(admin, r.tenant_id);
	if (!firma?.resend_api_key) {
		await zapiszZdarzenie(admin, r, 'blad_email_apk', null, { blad: 'Firma nie ma klucza Resend (SAAS Admin).' });
		return;
	}
	const test = czyTest(firma, r);
	const adres = test ? adresTestowy() : r.email;
	const link = await linkDla(r.id, new URL(event.url).origin);
	const m = mailApk(r, link, o.aktualizacja);
	const temat = (test ? PREFIKS_TESTU : '') + m.temat;
	const nazwa = nazwaPdfApk(r);
	const w = await wyslijEmail(firma.resend_api_key, {
		from: nadawca(),
		to: [adres],
		replyTo: biuro(),
		subject: temat,
		html: m.html,
		text: m.tekst,
		attachments: [{ filename: nazwa, content: base64(pdf), content_type: 'application/pdf' }]
	});
	await zapiszZdarzenie(admin, r, w.ok ? 'email_apk' : 'blad_email_apk', null, w.ok ? (test ? { test: adres } : null) : { status: w.status, blad: w.blad });
	// Link do wniosku nie trafia do historii — to jedyne uprawnienie klienta do formularza.
	if (w.ok) await zapiszEmailKlienta(admin, r, adres, temat, m.tekst.replace(link, '[link do wniosku]'), w.id);
}

// Po złożeniu wniosku: zadanie dla doradcy (najpierw — jest tanie i najważniejsze), PDF wniosku do magazynu,
// e-mail do klienta (z PDF wniosku, a przy zabiegach z ankietą także z osobnym PDF ankiety Ergo Hestii)
// i do biura (same linki do CRM — bez załączników, żeby nie zapychać skrzynki).
// Decyzja jest już zapisana — błędy tutaj trafiają do dziennika, a nie do klienta.
export async function poZlozeniu(event: PdfEvent, admin: SupabaseClient, r: RenewalRow, kto: Klient): Promise<RenewalRow> {
	const firma = await ustawieniaFirmy(admin, r.tenant_id);
	// Tryb testowy: potwierdzenie „dla klienta” i kopia „dla biura” idą na adres testowy.
	const test = czyTest(firma, r);
	const pre = test ? PREFIKS_TESTU : '';
	// Podpisy klienta raz: pod wnioskiem, pod ankietą (i pod APK — data podpisu wstawionego pod ankietą).
	const podpisy = await pobierzPodpisy(admin, r.id);
	const podpis = (z: PodpisZBazy['zakres']) => podpisy.find((p) => p.zakres === z) ?? null;
	const podpisAnkiety = r.podpis_ankiety_at ? await podpisAnkietyDoPdf(admin, r, podpis('ankieta'), podpis('apk')) : null;
	const zrodloAnkiety: ZrodloPodpisu | null = r.podpis_ankiety_at ? (podpis('ankieta')?.zrodlo ?? 'wlasny') : null;
	const zadanie = await zadanieDlaDoradcy(admin, r, test, zrodloAnkiety);

	let pdf: Uint8Array | null = null;
	try {
		pdf = await pdfWniosku(event, r, kto, { podpis: podpisDoPdf(podpis('wniosek')) });
		const path = `${r.tenant_id}/${r.id}/wniosek-odnowienia.pdf`;
		const { error: e } = await admin.storage.from(BUCKET).upload(path, pdf, { contentType: 'application/pdf', upsert: true });
		if (e) throw e;
		await admin.from('crm_renewals').update({ pdf_path: path }).eq('id', r.id);
		r = { ...r, pdf_path: path };
	} catch (e) {
		console.error('renewals: PDF nie powstał:', (e as Error)?.message ?? e);
		await zapiszZdarzenie(admin, r, 'blad_pdf', null, { blad: String((e as Error)?.message ?? e).slice(0, 300) });
	}

	const nazwaPdf = `Wniosek-odnowienia-${(r.nr_polisy ?? r.id).replace(/[^\w.-]+/g, '_')}.pdf`;
	const zalPdf: Zalacznik[] = pdf ? [{ filename: nazwaPdf, content: base64(pdf), content_type: 'application/pdf' }] : [];

	// PDF APK powinien już być (wysłany po APK). Gdy go brak — wniosek sprzed zmian albo błąd przy APK —
	// tworzymy go teraz i dołączamy do potwierdzenia, żeby klient miał APK na trwałym nośniku.
	let apkWZalaczniku = false;
	if (r.apk_at) {
		const { data: jest } = await admin.storage.from(BUCKET).list(`${r.tenant_id}/${r.id}`, { search: 'apk.pdf', limit: 10 });
		if (!(jest ?? []).some((p) => p.name === 'apk.pdf')) {
			const apkPdf = await zapiszPdfApk(event, admin, r, kto);
			if (apkPdf) {
				zalPdf.push({ filename: nazwaPdfApk(r), content: base64(apkPdf), content_type: 'application/pdf' });
				apkWZalaczniku = true;
			}
		}
	}

	// Ankieta Ergo Hestii: osobny PDF (podpisany elektronicznie albo do wydruku i podpisu) — kolejny załącznik
	// potwierdzenia dla klienta. Gdy PDF nie powstanie, doradca dostaje uwagę w zadaniu (i biuro w e-mailu).
	let ankietaWZalaczniku = false;
	if (r.ankieta) {
		const ankietaPdf = await zapiszPdfAnkiety(event, admin, r, kto, podpisAnkiety);
		if (ankietaPdf) {
			zalPdf.push({ filename: nazwaPdfAnkiety(r), content: base64(ankietaPdf), content_type: 'application/pdf' });
			ankietaWZalaczniku = true;
		} else if (zadanie) {
			await admin
				.from('crm_tasks')
				.update({ opis: `${zadanie.opis}\n⚠ ${r.podpis_ankiety_at ? BRAK_PDF_ANKIETY_PODPISANEJ : BRAK_PDF_ANKIETY}` })
				.eq('id', zadanie.id);
		}
	}

	if (firma?.resend_api_key) {
		if (r.email) {
			const m = mailPotwierdzenie(r, apkWZalaczniku, ankietaWZalaczniku);
			const adres = test ? adresTestowy() : r.email;
			const temat = pre + m.temat;
			const w = await wyslijEmail(firma.resend_api_key, { from: nadawca(), to: [adres], replyTo: biuro(), subject: temat, html: m.html, text: m.tekst, attachments: zalPdf });
			await zapiszZdarzenie(admin, r, w.ok ? 'email_klient' : 'blad_email_klient', null, w.ok ? (test ? { test: adres } : null) : { status: w.status, blad: w.blad });
			if (w.ok) await zapiszEmailKlienta(admin, r, adres, temat, m.tekst, w.id);
		}

		// Do biura same linki: pliki (PDF APK, PDF wniosku, PDF ankiety, załączniki klienta) otwiera się w CRM.
		// Pierwsza polisa nie ma karty polisy — wniosek jest na karcie klienta (zakładka APK).
		const crm = new URL(event.url).origin;
		const mb = mailBiuro(
			r,
			{ polisa: r.polisa_id ? `${crm}/policies/${r.polisa_id}` : `${crm}/clients/${r.klient_id}?tab=apk`, klient: `${crm}/clients/${r.klient_id}?tab=zalaczniki` },
			kto,
			ankietaWZalaczniku,
			zrodloAnkiety
		);
		const wb = await wyslijEmail(firma.resend_api_key, {
			from: nadawca(),
			to: [test ? adresTestowy() : biuro()],
			...(r.email ? { replyTo: r.email } : {}),
			subject: pre + mb.temat,
			html: mb.html,
			text: mb.tekst
		});
		await zapiszZdarzenie(admin, r, wb.ok ? 'email_biuro' : 'blad_email_biuro', null, wb.ok ? null : { status: wb.status, blad: wb.blad });
	} else {
		await zapiszZdarzenie(admin, r, 'blad_email_klient', null, { blad: 'Firma nie ma klucza Resend (SAAS Admin).' });
	}
	if (r.rodzaj === 'nowa') await odnotujWLeadzie(admin, r);
	return r;
}

// Pierwsza polisa: lead klienta (Sprzedaż) dostaje wpis o złożonym wniosku, a etap „nowy” / „w kontakcie”
// przechodzi na „oferta wysłana” (lead zamknie się jako „wygrany” sam, gdy klient dostanie polisę).
// Rezygnacja — tylko notatka; etap zostaje decyzją doradcy. Błędy nie przerywają niczego (dziennik).
async function odnotujWLeadzie(admin: SupabaseClient, r: RenewalRow) {
	try {
		const lead = await leadKlienta(admin, r);
		if (!lead) return;
		const n = r.wniosek?.nowa;
		const tresc =
			r.decyzja === 'nie'
				? `Klient zrezygnował z ubezpieczenia (wniosek online)${r.wniosek?.nie_powod ? `: ${r.wniosek.nie_powod}` : '.'}`
				: `Klient złożył wniosek o polisę OC online: suma ${r.wniosek?.zmiany?.wyzsza_suma ? formatSuma(r.wniosek.zmiany.wyzsza_suma) : '—'}, ochrona od ${n?.ochrona_od ?? '—'}, składka ${opisSkladki(r)}.`;
		await admin.from('crm_prospect_activities').insert({ tenant_id: r.tenant_id, prospect_id: lead.id, typ: 'notatka', tresc });
		if (r.decyzja === 'nowa' && ['nowy', 'w_kontakcie'].includes(lead.status)) {
			await admin.from('crm_prospects').update({ status: 'oferta_wyslana', status_zmieniony_at: new Date().toISOString() }).eq('id', lead.id);
		}
	} catch (e) {
		console.error('renewals: lead po wniosku:', (e as Error)?.message ?? e);
		await zapiszZdarzenie(admin, r, 'blad_leada', null, { blad: String((e as Error)?.message ?? e).slice(0, 300) });
	}
}

// Podpis pod ankietą do PDF dla ubezpieczyciela — tylko gdy jego skrót zgadza się z treścią ankiety w bazie
// (np. dwie karty złożyły wniosek naraz i zapisany podpis należy do przegranej). Inaczej null: PDF nie powstanie
// (blad_pdf_ankiety), a w dzienniku zostaje powód.
async function podpisAnkietyDoPdf(admin: SupabaseClient, r: RenewalRow, ankieta: PodpisZBazy | null, apk: PodpisZBazy | null): Promise<PodpisAnkietyPdf | null> {
	if (!ankieta) return null;
	if (ankieta.skrot_tresci !== (await skrotDla('ankieta', r))) {
		await zapiszZdarzenie(admin, r, 'blad_podpisu', null, { zakres: 'ankieta', blad: 'skrót podpisu pod ankietą niezgodny z treścią ankiety w bazie' });
		return null;
	}
	const pdf = podpisDoPdf(ankieta);
	const zApk = ankieta.zrodlo === 'apk';
	return pdf ? { ...pdf, apk_podpisano_at: zApk ? (apk?.podpisano_at ?? null) : null, apk_odmowa: zApk && r.apk_odmowa } : null;
}

// Zwraca id i opis zadania (do dopisania uwag po PDF-ach) albo null, gdy zadanie nie powstało.
async function zadanieDlaDoradcy(admin: SupabaseClient, r: RenewalRow, test: boolean, zrodloAnkiety: ZrodloPodpisu | null): Promise<{ id: string; opis: string } | null> {
	const { data: klient } = await admin.from('crm_clients').select('opiekun_id').eq('id', r.klient_id).maybeSingle();
	const nowa = r.rodzaj === 'nowa';
	const tytul =
		(test ? PREFIKS_TESTU : '') +
		(nowa
			? r.decyzja === 'nie'
				? `Klient rezygnuje z pierwszej polisy — ${r.klient_nazwa}`
				: `Pierwsza polisa: sprawdź wniosek i wystaw certyfikat — ${r.klient_nazwa}`
			: r.decyzja === 'bez_zmian'
				? `Odnowienie bez zmian: wystaw certyfikat — ${r.klient_nazwa}`
				: r.decyzja === 'zmiany'
					? `Odnowienie ze zmianami: sprawdź i potwierdź składkę — ${r.klient_nazwa}`
					: `Klient rezygnuje z odnowienia — ${r.klient_nazwa}`);
	const zmiany = [...(nowa ? opisNowej(r.wniosek) : []), ...opisZmian(r.wniosek, r.apk_odmowa ? null : r.apk, r.ankieta, r.rodzaj)];
	const sygnaly = sygnalyApk(r);
	// Link gaśnie z końcem ochrony, więc to tylko zabezpieczenie (np. wniosek wysłany tuż przed północą).
	const poTerminie = !nowa && !!r.okres_do && !!r.zlozono_at && dzisWarszawa() > r.okres_do;
	const opis = [
		...(test ? [`Wniosek testowy — e-maile z tego wniosku poszły na adres testowy (${adresTestowy()}), nie do klienta.`] : []),
		nowa ? `${decyzjaTekst(r)} (wniosek online o pierwszą polisę w programie OC beauty; składka ${opisSkladki(r)}).` : `${decyzjaTekst(r)} (wniosek online, certyfikat ${r.nr_polisy ?? '—'}).`,
		...(poTerminie ? [`⚠ Wniosek złożony po końcu ochrony (${r.okres_do}) — sprawdź ciągłość ubezpieczenia.`] : []),
		...zmiany.map((z) => `• ${z}`),
		...sygnaly.map((z) => `• ${z}`),
		// PDF ankiety powstaje po zadaniu — tu stan podpisu; brak PDF dopisuje poZlozeniu.
		...(r.ankieta ? [`• Ankieta Ergo Hestii: ${r.podpis_ankiety_at ? `${opisPodpisuAnkiety(r.podpis_ankiety_at, zrodloAnkiety)}.` : 'czekamy na podpisany egzemplarz od klienta.'}`] : []),
		...(r.wniosek?.nie_powod ? [`Powód rezygnacji: ${r.wniosek.nie_powod}`] : [])
	].join('\n');
	const { data: t, error: e } = await admin.from('crm_tasks').insert({
		tenant_id: r.tenant_id,
		klient_id: r.klient_id,
		polisa_id: r.polisa_id,
		// Powiązanie z wnioskiem: pulpit pokazuje alert „klient czeka na ofertę/polisę” i prowadzi z zadania do wniosku.
		renewal_id: r.id,
		typy: ['wniosek'],
		assigned_to: klient?.opiekun_id ?? r.created_by ?? null,
		tytul: tytul.slice(0, 200),
		opis,
		// Pierwsza polisa: klient dopiero czeka na ofertę — odpowiadamy następnego dnia roboczego, nie za dwa.
		termin: dodajDni(dzisWarszawa(), nowa || r.decyzja === 'nie' || poTerminie ? 1 : 2),
		priorytet: poTerminie ? 'pilny' : r.decyzja === 'bez_zmian' && !sygnaly.length ? 'normalny' : 'wysoki',
		// Status jawnie: domyślny w bazie („Oczekujące”) aplikacja nie traktuje jako otwarte zadanie.
		status: 'otwarte'
	}).select('id').single();
	if (e || !t) {
		const blad = e?.message ?? 'brak id zadania';
		console.error('renewals: zadanie nie utworzone:', blad);
		await zapiszZdarzenie(admin, r, 'blad_zadania', null, { blad: blad.slice(0, 300) });
		return null;
	}
	return { id: (t as { id: string }).id, opis };
}
