import { json, error } from '@sveltejs/kit';
import { requireAuth } from '$lib/server/auth';
import { ZAKRESY_PODPISU } from '$lib/renewals/podpis';
import { pobierzPodpisy, skrotDla } from '$lib/server/podpis';
import type { RenewalRow } from '$lib/server/renewals';
import type { RequestHandler } from './$types';

// Podpisy klienta pod wnioskiem (karta polisy i karta klienta w CRM): obraz, czas, IP, przeglądarka, źródło
// i zgodność — czy treść APK / wniosku / ankiety w bazie jest nadal taka, jak w chwili podpisu (ten sam skrót SHA-256).
// Podpis pod ankietą bez podpis_ankiety_at to ślad nieudanej próby złożenia (wniosek poszedł ścieżką papierową
// albo nie został złożony) — nie pokazujemy go jako podpisu.
// POST { id } — id wniosku z firmy pracownika.
export const POST: RequestHandler = async ({ request }) => {
	const { profile, admin } = await requireAuth(request);
	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	const { data } = await admin.from('crm_renewals').select('*').eq('id', String(body?.id ?? '')).eq('tenant_id', profile.tenant_id).maybeSingle();
	if (!data) throw error(404, { message: 'Nie znaleziono wniosku.' });
	const r = data as RenewalRow;
	const podpisy = (await pobierzPodpisy(admin, r.id)).filter((p) => p.zakres !== 'ankieta' || !!r.podpis_ankiety_at);
	const skroty = new Map(await Promise.all(podpisy.map(async (p) => [p.zakres, await skrotDla(p.zakres, r)] as const)));
	return json({
		podpisy: podpisy
			.sort((a, b) => ZAKRESY_PODPISU.indexOf(a.zakres) - ZAKRESY_PODPISU.indexOf(b.zakres))
			.map((p) => ({
				zakres: p.zakres,
				zrodlo: p.zrodlo ?? 'wlasny',
				png: `data:image/png;base64,${p.png}`,
				podpisano_at: p.podpisano_at,
				ip: p.ip,
				user_agent: p.user_agent,
				skrot_tresci: p.skrot_tresci,
				skrot_podpisu: p.skrot_podpisu,
				zgodny: p.skrot_tresci === skroty.get(p.zakres)
			})),
		zgody: r.zgody ?? null
	});
};
