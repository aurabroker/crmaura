import { json, error } from '@sveltejs/kit';
import { getAdminClient } from '$lib/server/auth';
import {
	BUCKET,
	czyAktywny,
	czyNowa,
	daneKlienta,
	dzisWarszawa,
	klientZadania,
	odnowieniePoKluczu,
	opObecnie,
	sumaObecna,
	usunSierotyPlikow,
	widok,
	zapiszZWersja,
	zapiszZdarzenie,
	type RenewalRow
} from '$lib/server/renewals';
import { poApk, poZlozeniu } from '$lib/server/renewalFlow';
import {
	APK_ODMOWA_TRESC,
	OSWIADCZENIE_ANKIETY,
	TYPY_ZALACZNIKOW,
	ID_WYKONAWCY,
	ZALACZNIKI_MAX,
	ZALACZNIKI_MAX_LACZNIE,
	ZALACZNIK_MAX_BAJTOW,
	ZALACZNIK_TYPY_MIME,
	brakiDokumentow,
	czyZabieg,
	zabiegAnkietyAktualny,
	zabiegiWniosku,
	waliduj_ankiete,
	waliduj_apk,
	waliduj_wniosek,
	waliduj_wniosek_nowy,
	wycenaNowej,
	wycenaWniosku,
	type Ankieta,
	type TypZalacznika
} from '$lib/renewals/program';
import type { OdpowiedzPodpisApk, OdpowiedzZalacznikUrl, OdpowiedzZloz } from '$lib/renewals/api';
import { PODPIS_APK_BRAK, PODPIS_BRAK_APK, PODPIS_BRAK_WNIOSKU, type ZakresPodpisu, type ZrodloPodpisu } from '$lib/renewals/podpis';
import { FORMULARZ_ZAKTUALIZOWANY, RODO_BRAK, migawkaZgod, rodoZZadania, walidujZgody, zgodaRodo, type Zgody } from '$lib/renewals/zgody';
import {
	podpisZBazyDoKopii,
	pobierzPodpis,
	skrotDla,
	sprawdzPodpis,
	sprawdzPodpisAnkiety,
	zapiszPodpis,
	type PodpisSprawdzony
} from '$lib/server/podpis';
import { zapiszZgodeRodo, zapiszZgody } from '$lib/server/zgody';
import type { Klient } from '$lib/server/renewals';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RequestHandler } from './$types';

// Strona klienta /odnowienie/[klucz]. Klient nie ma konta: jedynym uprawnieniem jest podpisany klucz
// z linku. Wszystko, co przychodzi, jest sprawdzane tymi samymi regułami co na stronie (program.ts).

const nieznany = () => json({ stan: 'nieznany' });

export const GET: RequestHandler = async ({ params, request, getClientAddress }) => {
	const admin = getAdminClient();
	const r = await odnowieniePoKluczu(admin, params.klucz);
	if (!r) return nieznany();

	// Pierwsze otwarcie: zapis czasu, IP i przeglądarki.
	if (czyAktywny(r) && !r.otwarto_at) {
		const teraz = new Date().toISOString();
		await admin
			.from('crm_renewals')
			.update({ otwarto_at: teraz, ...(r.status === 'utworzony' || r.status === 'wyslany' ? { status: 'otwarty' } : {}), updated_at: teraz })
			.eq('id', r.id)
			.in('status', ['utworzony', 'wyslany', 'otwarty', 'apk'])
			.is('otwarto_at', null);
		await zapiszZdarzenie(admin, r, 'otwarcie', klientZadania(request, getClientAddress));
		if (r.status === 'utworzony' || r.status === 'wyslany') r.status = 'otwarty';
	}
	// NIP i REGON z kartoteki — podpowiedź w ankiecie Ergo Hestii (tylko dla aktywnego wniosku).
	const klient = czyAktywny(r) ? await daneKlienta(admin, r) : null;
	return json(widok(r, klient), { headers: { 'cache-control': 'no-store' } });
};

const blad = (status: number, message: string, bledy?: string[]) => json({ message, ...(bledy ? { bledy } : {}) }, { status });

// Podpis klienta zapisujemy PRZED zmianą wniosku (skrót z treści, która zaraz zostanie zapisana) — bez
// zapisanego podpisu APK ani wniosek nie powstają. Po zapisie liczymy skrót jeszcze raz z wiersza z bazy
// (jsonb może znormalizować zapis) i w razie różnicy poprawiamy go w podpisie.
async function podpisPrzed(
	admin: SupabaseClient,
	r: RenewalRow,
	zakres: ZakresPodpisu,
	p: PodpisSprawdzony,
	skrot: string,
	kto: Klient,
	teraz: string,
	zrodlo: ZrodloPodpisu = 'wlasny'
): Promise<boolean> {
	try {
		await zapiszPodpis(admin, r, zakres, p, skrot, kto, teraz, zrodlo);
		return true;
	} catch (e) {
		console.error('renewals: podpis nie zapisany:', (e as Error)?.message ?? e);
		await zapiszZdarzenie(admin, r, 'blad_podpisu', kto, { zakres, blad: String((e as Error)?.message ?? e).slice(0, 300) });
		return false;
	}
}
async function podpisPo(
	admin: SupabaseClient,
	zapisany: RenewalRow,
	zakres: ZakresPodpisu,
	p: PodpisSprawdzony,
	skrot: string,
	kto: Klient,
	teraz: string,
	zrodlo: ZrodloPodpisu = 'wlasny'
): Promise<string> {
	const zBazy = await skrotDla(zakres, zapisany);
	if (zBazy !== skrot) await zapiszPodpis(admin, zapisany, zakres, p, zBazy, kto, teraz, zrodlo).catch((e) => console.error('renewals: poprawka skrótu podpisu:', (e as Error)?.message ?? e));
	return zBazy;
}
// Te same zgody marketingowe i już podpisana zgoda RODO (APK sprzed zgody RODO podpisujemy ponownie, ze zgodą).
const teSameZgody = (r: RenewalRow, z: Zgody) => r.zgody?.email === z.email && r.zgody?.sms === z.sms && r.zgody?.rodo?.zgoda === true;
const BLAD_PODPISU = 'Nie udało się zapisać podpisu. Spróbuj ponownie.';

// Zgoda RODO z żądania: błędy do listy „wszystko naraz” (brak zgody albo strona sprzed zmiany bez tego pola).
const bledyRodo = (body: Record<string, unknown>, pole = 'rodo'): string[] => {
	const z = rodoZZadania(body, pole);
	return z === 'tak' ? [] : z === 'stara_strona' ? [FORMULARZ_ZAKTUALIZOWANY] : [RODO_BRAK];
};

// Praca po odpowiedzi (PDF, e-maile): na Cloudflare przez waitUntil, lokalnie — czekamy.
async function wTle(event: Parameters<RequestHandler>[0], praca: Promise<unknown>, opis: string) {
	const dalej = praca.catch((e) => console.error(`renewals: ${opis}:`, (e as Error)?.message ?? e));
	const ctx = (event.platform as { context?: { waitUntil(p: Promise<unknown>): void } } | undefined)?.context;
	if (ctx?.waitUntil) ctx.waitUntil(dalej);
	else await dalej;
}

export const POST: RequestHandler = async (event) => {
	const { params, request, getClientAddress } = event;
	const admin = getAdminClient();
	const r = await odnowieniePoKluczu(admin, params.klucz);
	if (!r) return blad(404, 'Ten link jest nieprawidłowy.');
	if (r.status === 'zlozony') return blad(409, 'Wniosek został już złożony.');
	if (!czyAktywny(r)) return blad(410, 'Ten link jest już nieaktywny.');

	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== 'object') return blad(400, 'Nieprawidłowe dane.');
	const kto = klientZadania(request, getClientAddress);

	switch (body.akcja) {
		case 'apk': {
			const w = waliduj_apk(body.apk);
			const zgody = walidujZgody(body.zgody);
			const pod = await sprawdzPodpis(body.podpis, PODPIS_BRAK_APK);
			// Bez zgody RODO nie zawieramy polisy — APK nie zostaje zapisana, klient dostaje komunikat.
			const rodo = bledyRodo(body);
			// Wszystkie braki naraz: odpowiedzi, zgoda RODO i podpis.
			if (!w.ok || !pod.ok || rodo.length) return blad(400, 'Uzupełnij analizę potrzeb.', [...(w.ok ? [] : w.bledy), ...rodo, ...(pod.ok ? [] : [pod.blad])]);
			// Te same odpowiedzi i zgody, już podpisane — nic nie zmieniamy i nie wysyłamy drugi raz PDF.
			if (r.apk_at && !r.apk_odmowa && r.podpis_apk_at && JSON.stringify(r.apk) === JSON.stringify(w.value) && teSameZgody(r, zgody)) return json(widok(r));
			const teraz = new Date().toISOString();
			const nowe: Partial<RenewalRow> = {
				apk: w.value,
				apk_odmowa: false,
				apk_at: teraz,
				zgody: migawkaZgod(zgody, teraz, true),
				podpis_apk_at: teraz,
				...(r.status !== 'apk' ? { status: 'apk' } : {})
			};
			const skrot = await skrotDla('apk', { ...r, ...nowe });
			if (!(await podpisPrzed(admin, r, 'apk', pod.podpis, skrot, kto, teraz))) return blad(500, BLAD_PODPISU);
			const zapisany = await zapiszZWersja(admin, r, nowe);
			if (!zapisany) return blad(409, 'Wniosek zmienił się w międzyczasie — odśwież stronę.');
			const skrotZBazy = await podpisPo(admin, zapisany, 'apk', pod.podpis, skrot, kto, teraz);
			await zapiszZgody(admin, zapisany, zgody, kto, teraz);
			await zapiszZgodeRodo(admin, zapisany, kto, teraz, 'odnowienie');
			await zapiszZdarzenie(admin, r, 'apk', kto, { podpis: pod.podpis.skrotPodpisu, skrot_tresci: skrotZBazy, zgody, rodo: true });
			// PDF APK od razu do klienta (osobny dokument; wniosek przyjdzie drugim e-mailem).
			await wTle(event, poApk(event, admin, zapisany, kto, { aktualizacja: !!r.apk_at }), 'po APK');
			return json(widok(zapisany));
		}

		case 'apk_odmowa': {
			if (body.potwierdzenie !== true) return blad(400, 'Potwierdź odmowę wypełnienia APK.');
			const zgody = walidujZgody(body.zgody);
			const pod = await sprawdzPodpis(body.podpis, PODPIS_BRAK_APK);
			const rodo = bledyRodo(body);
			if (!pod.ok || rodo.length) return blad(400, rodo.length ? 'Zaznacz zgodę RODO.' : 'Podpisz odmowę.', [...rodo, ...(pod.ok ? [] : [pod.blad])]);
			if (r.apk_at && r.apk_odmowa && r.podpis_apk_at && teSameZgody(r, zgody)) return json(widok(r));
			const teraz = new Date().toISOString();
			const nowe: Partial<RenewalRow> = {
				apk: null,
				apk_odmowa: true,
				apk_at: teraz,
				zgody: migawkaZgod(zgody, teraz, true),
				podpis_apk_at: teraz,
				...(r.status !== 'apk' ? { status: 'apk' } : {})
			};
			const skrot = await skrotDla('apk', { ...r, ...nowe });
			if (!(await podpisPrzed(admin, r, 'apk', pod.podpis, skrot, kto, teraz))) return blad(500, BLAD_PODPISU);
			const zapisany = await zapiszZWersja(admin, r, nowe);
			if (!zapisany) return blad(409, 'Wniosek zmienił się w międzyczasie — odśwież stronę.');
			const skrotZBazy = await podpisPo(admin, zapisany, 'apk', pod.podpis, skrot, kto, teraz);
			await zapiszZgody(admin, zapisany, zgody, kto, teraz);
			await zapiszZgodeRodo(admin, zapisany, kto, teraz, 'odnowienie');
			await zapiszZdarzenie(admin, r, 'apk_odmowa', kto, { tresc: APK_ODMOWA_TRESC, podpis: pod.podpis.skrotPodpisu, skrot_tresci: skrotZBazy, zgody, rodo: true });
			await wTle(event, poApk(event, admin, zapisany, kto, { aktualizacja: !!r.apk_at }), 'po odmowie APK');
			return json(widok(zapisany));
		}

		case 'zalacznik_url': {
			const typ = body.typ as TypZalacznika;
			const nazwa = typeof body.nazwa === 'string' ? body.nazwa.trim().slice(0, 150) : '';
			const rozmiar = Number(body.rozmiar);
			const mime = typeof body.mime === 'string' ? body.mime.toLowerCase() : '';
			if (typeof typ !== 'string' || !Object.hasOwn(TYPY_ZALACZNIKOW, typ)) return blad(400, 'Nieprawidłowy rodzaj załącznika.');
			if (!nazwa) return blad(400, 'Brak nazwy pliku.');
			if (!Number.isFinite(rozmiar) || rozmiar <= 0 || rozmiar > ZALACZNIK_MAX_BAJTOW) return blad(400, 'Plik może mieć najwyżej 10 MB.');
			if (!ZALACZNIK_TYPY_MIME.includes(mime)) return blad(400, 'Dozwolone są pliki PDF i zdjęcia (JPG, PNG, WEBP, HEIC).');
			if ((r.zalaczniki ?? []).length >= ZALACZNIKI_MAX) return blad(400, `Można dodać najwyżej ${ZALACZNIKI_MAX} plików.`);
			const lacznie = (r.zalaczniki ?? []).reduce((a, z) => a + (Number(z.rozmiar) || 0), 0);
			if (lacznie + rozmiar > ZALACZNIKI_MAX_LACZNIE) return blad(400, 'Przekroczono łączny limit plików (60 MB). Usuń niepotrzebne pliki albo zmniejsz zdjęcia.');
			// Dyplom należy do osoby, certyfikat — do osoby i jej zabiegu.
			const osoba = typeof body.osoba === 'string' && ID_WYKONAWCY.test(body.osoba) ? body.osoba : null;
			// Otwarta karta ze stroną sprzed Aneksu nr 5 wysyła dawną nazwę zabiegu — zapisujemy obecną.
			const nazwaZabiegu = typeof body.zabieg === 'string' ? zabiegAnkietyAktualny(body.zabieg) : null;
			const zabieg = czyZabieg(nazwaZabiegu) ? nazwaZabiegu : null;
			const osoba_nazwa = osoba && typeof body.osoba_nazwa === 'string' ? body.osoba_nazwa.trim().slice(0, 200) || null : null;
			if ((typ === 'dyplom' || typ === 'certyfikat') && !osoba) return blad(400, 'Wskaż osobę, do której należy dokument.');
			if (typ === 'certyfikat' && !zabieg) return blad(400, 'Wskaż zabieg, którego dotyczy certyfikat.');

			const id = crypto.randomUUID();
			const bezpieczna = nazwa.normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').slice(-80) || 'plik';
			const path = `${r.tenant_id}/${r.id}/${id}-${bezpieczna}`;
			const { data: podpis, error: e } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
			if (e || !podpis) return blad(500, 'Nie udało się przygotować wysyłki pliku. Spróbuj ponownie.');

			const zalacznik = { id, path, typ, nazwa, rozmiar, mime, osoba: typ === 'dyplom' || typ === 'certyfikat' ? osoba : null, osoba_nazwa: typ === 'dyplom' || typ === 'certyfikat' ? osoba_nazwa : null, zabieg: typ === 'certyfikat' ? zabieg : null, at: new Date().toISOString() };
			// Lista w jsonb: zapis z kontrolą wersji, z ponowieniem przy równoległym dodawaniu plików.
			let biezacy: RenewalRow | null = r;
			for (let proba = 0; proba < 4 && biezacy; proba++) {
				const zapisany = await zapiszZWersja(admin, biezacy, { zalaczniki: [...(biezacy.zalaczniki ?? []), zalacznik] });
				if (zapisany) {
					const odp: OdpowiedzZalacznikUrl = { id, path: podpis.path, token: podpis.token, zalacznik: { id, typ, nazwa, rozmiar, mime, osoba: zalacznik.osoba, osoba_nazwa: zalacznik.osoba_nazwa, zabieg: zalacznik.zabieg } };
					return json(odp);
				}
				const { data } = await admin.from('crm_renewals').select('*').eq('id', r.id).maybeSingle();
				biezacy = data as RenewalRow | null;
				if (biezacy && (biezacy.zalaczniki ?? []).length >= ZALACZNIKI_MAX) return blad(400, `Można dodać najwyżej ${ZALACZNIKI_MAX} plików.`);
				if (biezacy && (biezacy.zalaczniki ?? []).reduce((a, z) => a + (Number(z.rozmiar) || 0), 0) + rozmiar > ZALACZNIKI_MAX_LACZNIE) {
					return blad(400, 'Przekroczono łączny limit plików (60 MB). Usuń niepotrzebne pliki albo zmniejsz zdjęcia.');
				}
			}
			return blad(409, 'Nie udało się zapisać pliku — spróbuj ponownie.');
		}

		case 'zalacznik_usun': {
			const id = typeof body.id === 'string' ? body.id : '';
			let biezacy: RenewalRow | null = r;
			for (let proba = 0; proba < 4 && biezacy; proba++) {
				const z = (biezacy.zalaczniki ?? []).find((x) => x.id === id);
				if (!z) return json(widok(biezacy));
				const zapisany = await zapiszZWersja(admin, biezacy, { zalaczniki: biezacy.zalaczniki.filter((x) => x.id !== id) });
				if (zapisany) {
					await admin.storage.from(BUCKET).remove([z.path]);
					return json(widok(zapisany));
				}
				const { data } = await admin.from('crm_renewals').select('*').eq('id', r.id).maybeSingle();
				biezacy = data as RenewalRow | null;
			}
			return blad(409, 'Nie udało się usunąć pliku — spróbuj ponownie.');
		}

		// Podgląd podpisu spod APK do pytania w kroku ankiety: sam obraz (przebieg ruchu ręki widzą tylko pracownicy).
		case 'podpis_apk_podglad': {
			const p = r.podpis_apk_at ? await pobierzPodpis(admin, r.id, 'apk') : null;
			const odp: OdpowiedzPodpisApk = { png: p ? `data:image/png;base64,${p.png}` : null, podpisano_at: p?.podpisano_at ?? null };
			return json(odp, { headers: { 'cache-control': 'no-store' } });
		}

		case 'zloz': {
			if (!r.apk_at) return blad(400, 'Najpierw wypełnij analizę potrzeb (APK) albo zaznacz odmowę jej wypełnienia.');
			const apk = r.apk_odmowa ? null : r.apk;
			// Pierwsza polisa: inne reguły (firma, początek ochrony, suma obowiązkowa); reszta drogi ta sama.
			const nowa = czyNowa(r);
			const w = nowa ? waliduj_wniosek_nowy(body.wniosek, apk, { dzis: dzisWarszawa() }) : waliduj_wniosek(body.wniosek, apk);
			if (!w.ok) return blad(400, 'Popraw wniosek.', w.bledy);
			const pod = await sprawdzPodpis(body.podpis, PODPIS_BRAK_WNIOSKU);
			if (!pod.ok) return blad(400, 'Podpisz wniosek.', [pod.blad]);
			const wniosek = w.value;
			// APK podpisana przed dodaniem zgody RODO: klient zaznacza zgodę przy wysłaniu wniosku (migawka w treści
			// podpisanej pod wnioskiem). Bez niej nie zawieramy polisy.
			const rodoZApk = r.zgody?.rodo?.zgoda === true;
			if (!rodoZApk) {
				const rodo = bledyRodo(body);
				if (rodo.length) return blad(400, 'Zaznacz zgodę RODO.', rodo);
				wniosek.zgoda_rodo = zgodaRodo();
			}
			if (!nowa) {
				// Klauzula ochrony prawnej, którą certyfikat już ma, nie jest zmianą ani dopłatą.
				if (wniosek.zmiany && opObecnie(r)) wniosek.zmiany.ochrona_prawna = false;
				// Nowa suma — dowolny wariant programu poza obecnym (strona nie pozwala wybrać obecnej, serwer sprawdza sam).
				const nowaSuma = wniosek.zmiany?.wyzsza_suma;
				const suma = sumaObecna(r);
				if (nowaSuma != null && suma != null && nowaSuma === suma) {
					return blad(400, 'Popraw wniosek.', ['Nowa suma gwarancyjna jest taka sama jak obecna — wybierz inną albo odznacz „Inna suma gwarancyjna”.']);
				}
			}

			// Pliki, które naprawdę są w magazynie (nieudane wysyłki odpadają).
			// Rozmiar bierzemy z magazynu, nie z deklaracji klienta.
			const { data: pliki } = await admin.storage.from(BUCKET).list(`${r.tenant_id}/${r.id}`, { limit: 1000 });
			const rozmiary = new Map((pliki ?? []).map((p) => [p.name, Number((p.metadata as { size?: number } | null)?.size ?? 0)]));
			// Dokumenty osób, których już nie ma we wniosku (albo zabiegów, których nie wykonują), odpadają.
			const wykonawcy = wniosek.zmiany?.wykonawcy ?? [];
			const zalaczniki = (r.zalaczniki ?? [])
				.filter((z) => rozmiary.has(z.path.split('/').pop() ?? ''))
				.map((z) => ({ ...z, rozmiar: rozmiary.get(z.path.split('/').pop() ?? '') || z.rozmiar }))
				.filter((z) => {
					if (z.typ !== 'dyplom' && z.typ !== 'certyfikat') return true;
					const w = wykonawcy.find((x) => x.id === z.osoba);
					return !!w && (z.typ === 'dyplom' || (!!z.zabieg && w.zabiegi.includes(z.zabieg)));
				});
			if (zalaczniki.reduce((a, z) => a + (Number(z.rozmiar) || 0), 0) > ZALACZNIKI_MAX_LACZNIE) {
				return blad(400, 'Przekroczono łączny limit plików (60 MB). Usuń niepotrzebne pliki albo zmniejsz zdjęcia.');
			}
			if (zabiegiWniosku(wniosek.zmiany).length) {
				const braki = brakiDokumentow(wykonawcy, zalaczniki);
				if (braki.length) return blad(400, 'Dołącz brakujące dokumenty.', braki);
			}

			let ankieta: Ankieta | null = null;
			// Podpis pod ankietą: własny albo ten sam co pod APK (kopia wiersza 'apk' z bazy w tej chwili).
			let podpisAnkiety: { zrodlo: ZrodloPodpisu; podpis: PodpisSprawdzony } | null = null;
			if (wniosek.zmiany?.zabiegi_ankieta.length) {
				// Strona otwarta przed dodaniem NIP do ankiety (stary kod w przeglądarce nie ma tego pola) —
				// klient nie poprawi tego w swoim formularzu, więc prosimy o odświeżenie (szkic odpowiedzi zostaje).
				const surowa = body.ankieta;
				if (surowa && typeof surowa === 'object' && !('nip' in surowa)) {
					return blad(400, 'Formularz ankiety został zaktualizowany. Odśwież stronę (wpisane odpowiedzi zostaną zachowane), uzupełnij NIP w kroku „Ankieta Ergo Hestii” i wyślij wniosek ponownie.');
				}
				const a = waliduj_ankiete(body.ankieta);
				// Strona sprzed podpisu ankiety (brak pola podpis_ankiety): ankieta do podpisu odręcznego, jak dotąd.
				const elektronicznie = 'podpis_ankiety' in body;
				// Wszystkie braki naraz: odpowiedzi, zgoda RODO i podpis pod ankietą.
				const bledyAnkiety = a.ok ? [] : [...a.bledy];
				if (elektronicznie) {
					bledyAnkiety.push(...bledyRodo(body, 'rodo_ankieta'));
					const pa = await sprawdzPodpisAnkiety(body.podpis_ankiety);
					if (!pa.ok) bledyAnkiety.push(pa.blad);
					else if (pa.wybor.zrodlo === 'wlasny') podpisAnkiety = { zrodlo: 'wlasny', podpis: pa.wybor.podpis };
					else {
						const zApk = r.podpis_apk_at ? await pobierzPodpis(admin, r.id, 'apk') : null;
						if (zApk) podpisAnkiety = { zrodlo: 'apk', podpis: podpisZBazyDoKopii(zApk) };
						else bledyAnkiety.push(PODPIS_APK_BRAK);
					}
				}
				if (!a.ok || bledyAnkiety.length) return blad(400, 'Uzupełnij ankietę Ergo Hestii.', bledyAnkiety);
				// Ankieta podpisana elektronicznie: brzmienie oświadczenia i zgoda RODO z tej chwili (część podpisanej treści).
				ankieta = podpisAnkiety ? { ...a.value, oswiadczenie_tresc: OSWIADCZENIE_ANKIETY, zgoda_rodo: zgodaRodo() } : a.value;
			}

			const wycena = nowa
				? wycenaNowej(wniosek, apk)
				: wycenaWniosku(wniosek, apk, r.skladka != null ? Number(r.skladka) : null, opObecnie(r), sumaObecna(r));
			const skladka_nowa =
				wniosek.decyzja === 'nie' ? null
				: wycena?.rodzaj === 'kwota' ? wycena.kwota
				: wycena?.rodzaj === 'indywidualna' ? null
				: r.skladka;

			// Podpisy pod wnioskiem i pod ankietą przed złożeniem (skróty z treści, która zaraz zostanie zapisana).
			const teraz = new Date().toISOString();
			const doSkrotu = { ...r, decyzja: wniosek.decyzja, wniosek, ankieta, zalaczniki, skladka_nowa };
			const skrot = await skrotDla('wniosek', doSkrotu);
			const skrotAnkiety = podpisAnkiety ? await skrotDla('ankieta', doSkrotu) : null;
			if (!(await podpisPrzed(admin, r, 'wniosek', pod.podpis, skrot, kto, teraz))) return blad(500, BLAD_PODPISU);
			if (podpisAnkiety && skrotAnkiety && !(await podpisPrzed(admin, r, 'ankieta', podpisAnkiety.podpis, skrotAnkiety, kto, teraz, podpisAnkiety.zrodlo))) {
				return blad(500, BLAD_PODPISU);
			}

			// Zajęcie wniosku: drugie złożenie (podwójne kliknięcie, druga karta) dostaje 409.
			const { data: zlozony } = await admin
				.from('crm_renewals')
				.update({
					status: 'zlozony',
					decyzja: wniosek.decyzja,
					wniosek,
					ankieta,
					zalaczniki,
					skladka_nowa,
					zlozono_at: teraz,
					podpis_wniosku_at: teraz,
					...(podpisAnkiety ? { podpis_ankiety_at: teraz } : {}),
					updated_at: teraz
				})
				.eq('id', r.id)
				.in('status', ['utworzony', 'wyslany', 'otwarty', 'apk'])
				.gt('wazny_do', teraz)
				.select('*')
				.maybeSingle();
			if (!zlozony) return blad(409, 'Wniosek został już złożony albo link wygasł.');
			const skrotZBazy = await podpisPo(admin, zlozony as RenewalRow, 'wniosek', pod.podpis, skrot, kto, teraz);
			const skrotAnkietyZBazy =
				podpisAnkiety && skrotAnkiety ? await podpisPo(admin, zlozony as RenewalRow, 'ankieta', podpisAnkiety.podpis, skrotAnkiety, kto, teraz, podpisAnkiety.zrodlo) : null;
			// Zgoda RODO: przy wniosku (APK sprzed zgody RODO) i przy podpisie ankiety — rejestr i karta klienta.
			if (wniosek.zgoda_rodo) await zapiszZgodeRodo(admin, zlozony as RenewalRow, kto, teraz, 'odnowienie');
			if (podpisAnkiety) await zapiszZgodeRodo(admin, zlozony as RenewalRow, kto, teraz, 'ankieta');
			await zapiszZdarzenie(admin, r, 'zlozenie', kto, {
				decyzja: wniosek.decyzja,
				podpis: pod.podpis.skrotPodpisu,
				skrot_tresci: skrotZBazy,
				...(podpisAnkiety ? { podpis_ankiety: { zrodlo: podpisAnkiety.zrodlo, podpis: podpisAnkiety.podpis.skrotPodpisu, skrot_tresci: skrotAnkietyZBazy } } : {}),
				...(wniosek.zgoda_rodo ? { rodo: true } : {})
			});

			// PDF, e-maile i zadanie idą w tle (Cloudflare: waitUntil), żeby klient nie czekał na wysyłkę.
			await wTle(event, Promise.all([poZlozeniu(event, admin, zlozony as RenewalRow, kto), usunSierotyPlikow(admin, zlozony as RenewalRow)]), 'po złożeniu');
			const odp: OdpowiedzZloz = { ok: true, decyzja: wniosek.decyzja, skladka_nowa, wycena_indywidualna: wycena?.rodzaj === 'indywidualna' };
			return json(odp);
		}

		default:
			throw error(400, { message: 'Nieznane działanie.' });
	}
};
