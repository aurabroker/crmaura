import type { SupabaseClient } from '@supabase/supabase-js';
// Importy względne (z rozszerzeniem): moduł testowany przez node --test, bez aliasu $lib.
import {
	LIMITY_PODPISU,
	PODPIS_ANKIETY_WYBOR,
	PODPIS_BRAK_ANKIETY,
	PODPIS_ZA_KROTKI,
	wystarczajacyPodpis,
	type Podpis,
	type Punkt,
	type ZakresPodpisu,
	type ZrodloPodpisu
} from '../renewals/podpis.ts';
import { APK_ODMOWA_TRESC } from '../renewals/program.ts';
import type { Klient, RenewalRow } from '$lib/server/renewals';

// Podpis klienta po stronie serwera: sprawdzenie, skróty SHA-256 i zapis (crm_renewal_podpisy).
//
// Obraz pochodzi z przeglądarki klienta, więc traktujemy go jak niezaufany: tylko PNG (sygnatura i wymiary
// z bloku IHDR), ograniczony rozmiar, punkty jako liczby w zakresie, ta sama reguła „to podpis, a nie kropka”
// co na stronie. Skrót treści wiąże podpis z tym, co klient widział: APK (albo odmowa) ze zgodami, wniosek
// z ankietą i załącznikami, a przy zabiegach z ankietą — osobno ankieta ERGO Hestia (odpowiedzi, zabiegi,
// osoby, dokumenty, oświadczenie i zgoda RODO). Zgodność można sprawdzić w każdej chwili tą samą funkcją (skrotDla).

export type PodpisSprawdzony = Podpis & { pngBase64: string; skrotPodpisu: string };

const OSWIADCZENIE_APK = 'Oświadczam, że podane informacje są zgodne z prawdą.';

function base64NaBajty(b64: string): Uint8Array | null {
	try {
		const bin = atob(b64);
		const wynik = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) wynik[i] = bin.charCodeAt(i);
		return wynik;
	} catch {
		return null;
	}
}

export async function sha256(dane: string | Uint8Array): Promise<string> {
	const bajty = typeof dane === 'string' ? new TextEncoder().encode(dane) : dane;
	const skrot = await crypto.subtle.digest('SHA-256', new Uint8Array(bajty));
	return [...new Uint8Array(skrot)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** JSON z kluczami w stałej kolejności — ta sama treść z bazy daje ten sam skrót. */
export function kanon(v: unknown): string {
	return JSON.stringify(uporzadkuj(v));
}
function uporzadkuj(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(uporzadkuj);
	if (v && typeof v === 'object') {
		return Object.fromEntries(
			Object.keys(v as Record<string, unknown>)
				.sort()
				.filter((k) => (v as Record<string, unknown>)[k] !== undefined)
				.map((k) => [k, uporzadkuj((v as Record<string, unknown>)[k])])
		);
	}
	return v;
}

const liczba = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const punktOk = (p: unknown): p is Punkt =>
	Array.isArray(p) && p.length === 4 && p.every(liczba) && p[0] >= -0.05 && p[0] <= 1.05 && p[1] >= -0.05 && p[1] <= 1.05 && p[2] >= 0 && p[3] >= 0 && p[3] <= 1;

/** Sprawdza podpis z żądania klienta. Komunikat błędu jest dla klienta (po polsku). */
export async function sprawdzPodpis(dane: unknown, brakTekst: string): Promise<{ ok: true; podpis: PodpisSprawdzony } | { ok: false; blad: string }> {
	const brak = { ok: false as const, blad: brakTekst };
	if (!dane || typeof dane !== 'object') return brak;
	const { png, punkty, proporcje } = dane as Record<string, unknown>;
	if (typeof png !== 'string' || png.length > LIMITY_PODPISU.pngZnakow + 30) return brak;
	if (!liczba(proporcje) || proporcje <= 0.5 || proporcje >= 10) return brak;
	if (!Array.isArray(punkty) || !punkty.length || punkty.length > LIMITY_PODPISU.kresek) return brak;
	if (!punkty.every((k) => Array.isArray(k) && k.length > 0 && k.every(punktOk))) return brak;
	const kreski = punkty as Punkt[][];
	if (kreski.flat().length > LIMITY_PODPISU.punktow) return { ok: false, blad: 'Podpis jest zbyt złożony — podpisz się jeszcze raz.' };
	if (!wystarczajacyPodpis(kreski, proporcje)) return { ok: false, blad: PODPIS_ZA_KROTKI };

	const pngBase64 = png.replace(/^data:image\/png;base64,/, '').replace(/\s/g, '');
	const bajty = base64NaBajty(pngBase64);
	// PNG: sygnatura 8 bajtów, potem blok IHDR z szerokością i wysokością.
	const sygnatura = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	if (!bajty || bajty.length < 33 || sygnatura.some((b, i) => bajty[i] !== b)) return brak;
	const dv = new DataView(bajty.buffer, bajty.byteOffset, bajty.byteLength);
	const szer = dv.getUint32(16);
	const wys = dv.getUint32(20);
	if (szer < 50 || wys < 20 || szer > 2400 || wys > 1200) return brak;

	return { ok: true, podpis: { png, punkty: kreski, proporcje, pngBase64, skrotPodpisu: await sha256(bajty) } };
}

// ---------- Treść do skrótu: to, co klient widział w chwili podpisu ----------

type DoApk = Pick<RenewalRow, 'id' | 'klient_nazwa' | 'nr_polisy' | 'apk' | 'apk_odmowa' | 'zgody'>;
type DoWniosku = Pick<RenewalRow, 'id' | 'klient_nazwa' | 'nr_polisy' | 'decyzja' | 'wniosek' | 'ankieta' | 'zalaczniki' | 'skladka_nowa'>;

export function trescApk(r: DoApk): string {
	return kanon({
		zakres: 'apk',
		wniosek: r.id,
		klient: r.klient_nazwa,
		certyfikat: r.nr_polisy,
		apk: r.apk_odmowa ? null : r.apk,
		apk_odmowa: r.apk_odmowa,
		odmowa_tresc: r.apk_odmowa ? APK_ODMOWA_TRESC : null,
		oswiadczenie: r.apk_odmowa ? null : OSWIADCZENIE_APK,
		zgody: r.zgody ?? null
	});
}

export function trescWniosku(r: DoWniosku): string {
	return kanon({
		zakres: 'wniosek',
		wniosek: r.id,
		klient: r.klient_nazwa,
		certyfikat: r.nr_polisy,
		decyzja: r.decyzja,
		tresc: r.wniosek,
		ankieta: r.ankieta,
		zalaczniki: (r.zalaczniki ?? []).map((z) => ({ id: z.id, typ: z.typ, nazwa: z.nazwa, rozmiar: Number(z.rozmiar) || 0 })),
		skladka_nowa: r.skladka_nowa == null ? null : Number(r.skladka_nowa)
	});
}

// Ankieta ERGO Hestia (osobny dokument dla ubezpieczyciela): to, co klient widział w kroku ankiety. Brzmienie
// oświadczenia i zgoda RODO są w samej ankiecie (migawka zapisana przez serwer przy podpisie), więc późniejsza
// zmiana tekstów w programie nie zmienia skrótu starych podpisów. Dokumenty: dyplomy i certyfikaty osób oraz
// wzory zgód na zabieg (pozostałe pliki nie są częścią ankiety).
type DoAnkiety = Pick<RenewalRow, 'id' | 'klient_nazwa' | 'nr_polisy' | 'program' | 'wniosek' | 'ankieta' | 'zalaczniki'>;
const ZALACZNIKI_ANKIETY = new Set(['dyplom', 'certyfikat', 'zgoda']);

export function trescAnkiety(r: DoAnkiety): string {
	const zm = r.wniosek?.zmiany;
	return kanon({
		zakres: 'ankieta',
		wniosek: r.id,
		klient: r.klient_nazwa,
		certyfikat: r.nr_polisy,
		program: r.program,
		zabiegi: zm?.zabiegi_ankieta ?? [],
		wykonawcy: (zm?.wykonawcy ?? []).map((w) => ({ id: w.id, imie_nazwisko: w.imie_nazwisko, zabiegi: w.zabiegi })),
		ankieta: r.ankieta,
		zalaczniki: (r.zalaczniki ?? [])
			.filter((z) => ZALACZNIKI_ANKIETY.has(z.typ))
			.map((z) => ({ id: z.id, typ: z.typ, nazwa: z.nazwa, rozmiar: Number(z.rozmiar) || 0, osoba: z.osoba ?? null, zabieg: z.zabieg ?? null }))
	});
}

export const skrotApk = (r: DoApk) => sha256(trescApk(r));
export const skrotWniosku = (r: DoWniosku) => sha256(trescWniosku(r));
export const skrotAnkiety = (r: DoAnkiety) => sha256(trescAnkiety(r));

/** Skrót treści dla zakresu podpisu — jedna droga dla zapisu, poprawki po zapisie i sprawdzenia w CRM. */
export function skrotDla(zakres: ZakresPodpisu, r: DoApk & DoWniosku & DoAnkiety): Promise<string> {
	switch (zakres) {
		case 'apk':
			return skrotApk(r);
		case 'wniosek':
			return skrotWniosku(r);
		case 'ankieta':
			return skrotAnkiety(r);
		default: {
			const nieznany: never = zakres;
			throw new Error(`Nieznany zakres podpisu: ${String(nieznany)}`);
		}
	}
}

// ---------- Podpis pod ankietą: własny albo ten sam co pod APK ----------

export type WyborPodpisuAnkiety = { zrodlo: 'apk' } | { zrodlo: 'wlasny'; podpis: PodpisSprawdzony };

/** Pole podpis_ankiety z żądania złożenia: wybór źródła i (przy własnym) sprawdzony podpis. */
export async function sprawdzPodpisAnkiety(dane: unknown): Promise<{ ok: true; wybor: WyborPodpisuAnkiety } | { ok: false; blad: string }> {
	const zrodlo = dane && typeof dane === 'object' ? (dane as Record<string, unknown>).zrodlo : null;
	if (zrodlo === 'apk') return { ok: true, wybor: { zrodlo: 'apk' } };
	if (zrodlo !== 'wlasny') return { ok: false, blad: PODPIS_ANKIETY_WYBOR };
	const pod = await sprawdzPodpis((dane as Record<string, unknown>).podpis, PODPIS_BRAK_ANKIETY);
	return pod.ok ? { ok: true, wybor: { zrodlo: 'wlasny', podpis: pod.podpis } } : pod;
}

/** Podpis spod APK z bazy jako podpis do wstawienia pod ankietą (ten sam obraz, przebieg ruchu i skrót obrazu). */
export const podpisZBazyDoKopii = (p: PodpisZBazy): PodpisSprawdzony => ({
	png: `data:image/png;base64,${p.png}`,
	punkty: p.punkty,
	proporcje: Number(p.proporcje),
	pngBase64: p.png,
	skrotPodpisu: p.skrot_podpisu
});

// ---------- Zapis i odczyt ----------

export type PodpisZBazy = {
	zakres: ZakresPodpisu;
	png: string; // base64 bez przedrostka data:
	punkty: Punkt[][];
	proporcje: number;
	podpisano_at: string;
	ip: string | null;
	user_agent: string | null;
	skrot_tresci: string;
	skrot_podpisu: string;
	// 'apk' — podpis pod ankietą wstawiony spod APK na życzenie klienta; inaczej 'wlasny'.
	zrodlo: ZrodloPodpisu;
};

/**
 * Jeden podpis na zakres i wniosek (poprawiona APK = nowy podpis nadpisuje poprzedni). Rzuca przy błędzie zapisu.
 * Źródło zapisujemy tylko przy ankiecie (APK i wniosek mają zawsze podpis własny — domyślna wartość w bazie).
 */
export async function zapiszPodpis(
	admin: SupabaseClient,
	r: Pick<RenewalRow, 'id' | 'tenant_id'>,
	zakres: ZakresPodpisu,
	podpis: PodpisSprawdzony,
	skrotTresci: string,
	kto: Klient,
	podpisanoAt: string,
	zrodlo: ZrodloPodpisu = 'wlasny'
) {
	const { error } = await admin.from('crm_renewal_podpisy').upsert(
		{
			renewal_id: r.id,
			tenant_id: r.tenant_id,
			zakres,
			png: podpis.pngBase64,
			punkty: podpis.punkty,
			proporcje: podpis.proporcje,
			podpisano_at: podpisanoAt,
			ip: kto.ip,
			user_agent: kto.ua?.slice(0, 400) ?? null,
			skrot_tresci: skrotTresci,
			skrot_podpisu: podpis.skrotPodpisu,
			...(zakres === 'ankieta' ? { zrodlo } : {})
		},
		{ onConflict: 'renewal_id,zakres' }
	);
	if (error) throw new Error(`Nie udało się zapisać podpisu: ${error.message}`);
}

export async function pobierzPodpisy(admin: SupabaseClient, renewalId: string): Promise<PodpisZBazy[]> {
	const { data, error } = await admin
		.from('crm_renewal_podpisy')
		.select('zakres, png, punkty, proporcje, podpisano_at, ip, user_agent, skrot_tresci, skrot_podpisu, zrodlo')
		.eq('renewal_id', renewalId);
	if (error) {
		console.error('renewals: odczyt podpisów:', error.message);
		return [];
	}
	return (data ?? []) as PodpisZBazy[];
}

export async function pobierzPodpis(admin: SupabaseClient, renewalId: string, zakres: ZakresPodpisu): Promise<PodpisZBazy | null> {
	return (await pobierzPodpisy(admin, renewalId)).find((p) => p.zakres === zakres) ?? null;
}

/** Do PDF: obraz jako data URL, data, skrót i źródło (podpis spod APK wstawiony pod ankietą). */
export const podpisDoPdf = (p: PodpisZBazy | null) =>
	p ? { png: `data:image/png;base64,${p.png}`, podpisano_at: p.podpisano_at, skrot_tresci: p.skrot_tresci, zrodlo: p.zrodlo ?? 'wlasny' } : null;
export type PodpisPdf = ReturnType<typeof podpisDoPdf>;
