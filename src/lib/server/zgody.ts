import type { SupabaseClient } from '@supabase/supabase-js';
import { RODO_KANAL_ONLINE, WERSJA_RODO, WERSJA_ZGOD, ZGODA_RODO_TRESC, ZGODY, type Zgody } from '$lib/renewals/zgody';
import { czyTest, ustawieniaFirmy, type Klient, type RenewalRow } from '$lib/server/renewals';

// Rejestr zgód marketingowych (crm_zgody) i stan bieżący na kliencie (crm_clients.zgoda_*).
// Każde podpisanie APK zapisuje odpowiedź na każdą zgodę (także „nie”) z dokładnym brzmieniem, IP i przeglądarką;
// odznaczona zgoda, która wcześniej była udzielona, to jej wycofanie — stan na kliencie zawsze odzwierciedla
// ostatnią odpowiedź. Błąd zapisu nie przerywa obsługi APK (trafia do dziennika serwera).

export async function zapiszZgody(admin: SupabaseClient, r: Pick<RenewalRow, 'id' | 'tenant_id' | 'klient_id'>, zgody: Zgody, kto: Klient, at: string) {
	const { error: e1 } = await admin.from('crm_zgody').insert(
		ZGODY.map((z) => ({
			tenant_id: r.tenant_id,
			klient_id: r.klient_id,
			kanal: z.kanal,
			zgoda: zgody[z.kanal],
			tresc: z.tresc,
			wersja: WERSJA_ZGOD,
			zrodlo: 'odnowienie',
			renewal_id: r.id,
			podpisany: true,
			ip: kto.ip,
			user_agent: kto.ua?.slice(0, 400) ?? null,
			at
		}))
	);
	if (e1) console.error('renewals: rejestr zgód:', e1.message);
	const { error: e2 } = await admin
		.from('crm_clients')
		.update({ zgoda_email: zgody.email, zgoda_email_at: at, zgoda_sms: zgody.sms, zgoda_sms_at: at })
		.eq('id', r.klient_id)
		.eq('tenant_id', r.tenant_id);
	if (e2) console.error('renewals: zgody na kliencie:', e2.message);
}

const dzienWarszawa = (iso: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(new Date(iso));

// Zgoda RODO z formularza (przy podpisie APK, ankiety albo — gdy APK podpisano przed zgodą RODO — przy wniosku):
// wpis w rejestrze z brzmieniem i wersją oraz stan na karcie klienta („RODO: zgoda formularz online · data”).
// zrodlo: 'odnowienie' (APK i wniosek) albo 'ankieta'. Błąd zapisu nie przerywa obsługi (dziennik serwera).
// Wniosek testowy (tryb testowy firmy albo adres testowy) przechodzi pracownik, nie klient — bez zapisu zgody
// w rejestrze i na karcie prawdziwego klienta (migawka zgody zostaje w treści testowego wniosku).
export async function zapiszZgodeRodo(
	admin: SupabaseClient,
	r: Pick<RenewalRow, 'id' | 'tenant_id' | 'klient_id' | 'email'>,
	kto: Klient,
	at: string,
	zrodlo: 'odnowienie' | 'ankieta'
) {
	if (czyTest(await ustawieniaFirmy(admin, r.tenant_id), r)) return;
	const { error: e1 } = await admin.from('crm_zgody').insert({
		tenant_id: r.tenant_id,
		klient_id: r.klient_id,
		kanal: 'rodo',
		zgoda: true,
		tresc: ZGODA_RODO_TRESC,
		wersja: WERSJA_RODO,
		zrodlo,
		renewal_id: r.id,
		podpisany: true,
		ip: kto.ip,
		user_agent: kto.ua?.slice(0, 400) ?? null,
		at
	});
	if (e1) console.error('renewals: rejestr zgody RODO:', e1.message);
	const { error: e2 } = await admin
		.from('crm_clients')
		.update({ rodo_zgoda: true, rodo_data: dzienWarszawa(at), rodo_kanal: RODO_KANAL_ONLINE })
		.eq('id', r.klient_id)
		.eq('tenant_id', r.tenant_id);
	if (e2) console.error('renewals: zgoda RODO na kliencie:', e2.message);
}
