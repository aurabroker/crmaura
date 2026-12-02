import { json, error } from '@sveltejs/kit';
import { requireAuth } from '$lib/server/auth';
import { pdfAnkietyNaZadanie } from '$lib/server/renewalFlow';
import type { RenewalRow } from '$lib/server/renewals';
import type { RequestHandler } from './$types';

// PDF ankiety ERGO Hestia dla panelu CRM. Gdy pliku nie ma (błąd przy złożeniu wniosku), serwer tworzy go teraz
// z zapisanych odpowiedzi i podpisu klienta (ankieta podpisana elektronicznie) albo jako ankietę do podpisu
// odręcznego. Zwraca ścieżkę w buckecie renewal-files.
export const POST: RequestHandler = async (event) => {
	const { profile, admin } = await requireAuth(event.request);
	const body = (await event.request.json().catch(() => null)) as Record<string, unknown> | null;
	const { data } = await admin
		.from('crm_renewals')
		.select('*')
		.eq('id', String(body?.id ?? ''))
		.eq('tenant_id', profile.tenant_id)
		.maybeSingle();
	if (!data) throw error(404, { message: 'Nie znaleziono wniosku.' });
	const r = data as RenewalRow;
	if (!r.ankieta || r.status !== 'zlozony') throw error(400, { message: 'Wniosek nie ma złożonej ankiety.' });
	const path = await pdfAnkietyNaZadanie(event, admin, r, profile.id);
	if (!path) throw error(500, { message: 'Nie udało się utworzyć PDF ankiety — spróbuj ponownie za chwilę (szczegóły w dzienniku wniosku).' });
	return json({ path });
};
