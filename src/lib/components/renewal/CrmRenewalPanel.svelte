<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { sb } from '$lib/supabase';
	import Badge from '$lib/components/Badge.svelte';
	import CrmRenewalBadge from './CrmRenewalBadge.svelte';
	import { ctxToast } from '$lib/stores/ctxmenu.svelte';
	import { askConfirm } from '$lib/stores/confirm.svelte';
	import { downloadStoredFile, openStoredFile } from '$lib/utils/storageLink';
	import { bezUkosnikow } from '$lib/pobieranie';
	import PobierzPlik from '$lib/components/PobierzPlik.svelte';
	import {
		APK_ODMOWA_TRESC, APK_ODPOWIEDZI, APK_PYTANIA, LICZBA_OSOB, OCHRONA_PRAWNA_SKLADKA, OSWIADCZENIE_ANKIETY,
		RODZAJE_GABINETU, formatSuma, formatZl, okresOdDaty, opisZalacznika, sumaZeSkladki, wycenaNowej, wycenaWniosku,
		type Ankieta, type Apk, type RodzajWniosku
	} from '$lib/renewals/program';
	import { ADRES_TESTOWY, etykietaDecyzji, type LinkWniosku, type OdnowienieUtworzone, type TrybWyslania } from '$lib/renewals/staffApi';
	import LinkDlaKlienta from './LinkDlaKlienta.svelte';
	import { appState } from '$lib/stores/app.svelte';
	import type { Policy, RenewalEvent, RenewalRow } from '$lib/types/database';
	import {
		ANKIETA_PDF,
		czyLinkDziala,
		fmtData,
		fmtDataCzas,
		folderWniosku,
		opisPrzegladarki,
		opisZdarzenia,
		otworzPdfApk,
		pobierzPdfApk,
		utworzPdfAnkiety,
		wariantDecyzji,
		wywolajApi
	} from './crmRenewals';
	import { ZGODA_RODO_TYTUL, ZGODA_TYTUL } from '$lib/renewals/zgody';
	import type { ZakresPodpisu, ZrodloPodpisu } from '$lib/renewals/podpis';
	import { ChevronDown, Copy, FileText, Paperclip, Ban, History, Link2, Mail } from 'lucide-svelte';

	// Panel wniosku w CRM — dwa zastosowania:
	//  - karta polisy (policy): odnowienie certyfikatu z programu OC beauty,
	//  - karta klienta (klientId, rodzaj 'nowa'): wniosek o pierwszą polisę klienta bez certyfikatu.
	// Podpisy klienta (pod APK, pod wnioskiem i pod ankietą ERGO Hestia) z serwera — ze sprawdzeniem, czy treść
	// w bazie jest nadal ta, którą podpisał. Podpis pod ankietą może być tym samym podpisem co pod APK (wybór klienta).
	type PodpisPanelu = {
		zakres: ZakresPodpisu;
		zrodlo: ZrodloPodpisu;
		png: string;
		podpisano_at: string;
		ip: string | null;
		user_agent: string | null;
		skrot_tresci: string;
		skrot_podpisu: string;
		zgodny: boolean;
	};

	// Etykieta podpisu w panelu (zakres, odmowa APK, źródło podpisu pod ankietą).
	function etykietaPodpisu(p: PodpisPanelu, r: RenewalRow): string {
		switch (p.zakres) {
			case 'apk':
				return r.apk_odmowa ? 'Podpis pod odmową APK i zgodami' : 'Podpis pod analizą potrzeb i zgodami';
			case 'wniosek':
				return 'Podpis pod wnioskiem';
			case 'ankieta':
				return p.zrodlo === 'apk' ? 'Podpis pod ankietą ERGO Hestia (ten sam co pod APK — wybór klienta)' : 'Podpis pod ankietą ERGO Hestia';
		}
	}
	const ALT_PODPISU: Record<ZakresPodpisu, string> = { apk: 'APK', wniosek: 'wnioskiem', ankieta: 'ankietą' };

	interface Props {
		/** Certyfikat (odnowienie). Przy pierwszej polisie pusty. */
		policy?: Policy | null;
		/** Klient (pierwsza polisa, rodzaj 'nowa'). */
		klientId?: string | null;
		rodzaj?: RodzajWniosku;
		/** E-mail klienta z kartoteki — tylko do komunikatu po wysyłce. */
		email?: string | null;
		/** Polisa ma już następczynię w CRM — nowego wniosku nie wysyłamy. */
		odnowiona?: boolean;
		/** Pierwsza polisa: przyciski wysyłki w nagłówku panelu (karta klienta nie ma menu „Odnów polisę”). */
		przyciski?: boolean;
		/** Telefon klienta z kartoteki — „Wyślij SMS” z krótkim linkiem do wniosku. */
		telefon?: string | null;
	}
	let { policy = null, klientId = null, rodzaj = 'odnowienie', email = null, odnowiona = false, przyciski = false, telefon = null }: Props = $props();

	const BUCKET = 'renewal-files';
	const nowa = $derived(rodzaj === 'nowa');
	const tenantId = $derived(policy?.tenant_id ?? appState.profile?.tenant_id ?? '');

	let renewals = $state<RenewalRow[]>([]);
	let events = $state<RenewalEvent[]>([]);
	// false, dopóki tabela nie odpowie — przed migracją (albo przy błędzie) panel się nie pokazuje.
	let dostepne = $state(false);
	let blad = $state('');
	// Link z ostatniego utworzenia/kopiowania — w bazie go nie ma (podpis zna tylko serwer).
	let link = $state('');
	// Krótki link do SMS-a (/w/<kod>) i ważność linku — do treści SMS-a.
	let krotki = $state<string | null>(null);
	let waznyDo = $state<string | null>(null);
	// Wniosek pokazanego linku i czy firma wysyła SMS-y przez SMSAPI.
	let linkWniosku = $state<string | null>(null);
	let smsapi = $state(false);
	let pracuje = $state<'' | TrybWyslania | 'kopiuj' | 'anuluj'>('');
	let apkOpen = $state(false);
	let ankietaOpen = $state(false);
	let zdarzeniaOpen = $state(false);
	let historiaOpen = $state(false);
	let podpisyOpen = $state(false);
	let podpisy = $state<PodpisPanelu[]>([]);
	let podpisyBlad = $state('');
	// PDF ankiety w magazynie (ankieta.pdf): 'nieznany', gdy magazyn nie odpowiedział — przycisk i tak jest.
	let plikAnkiety = $state<'jest' | 'brak' | 'nieznany' | null>(null);

	const latest = $derived(renewals[0] ?? null);
	// Starsze wnioski (ankieta bez NIP) mają ankietę na ostatniej stronie PDF wniosku, bez osobnego pliku.
	const ankietaWPdfWniosku = $derived(!!latest?.ankieta && !('nip' in latest.ankieta));
	// Przy złożeniu PDF ankiety nie powstał (blad_pdf_ankiety) — przy ankiecie do podpisu odręcznego biuro wysyła ją
	// klientowi samo; przy podpisanej elektronicznie podpis jest w CRM (błąd do zgłoszenia, nie prośba do klienta).
	// Także bez zdarzenia błędu, gdy od złożenia minęło 10 minut (praca w tle mogła się urwać bez wpisu w dzienniku).
	const brakPdfAnkiety = $derived(
		!!latest?.ankieta &&
			plikAnkiety === 'brak' &&
			!ankietaWPdfWniosku &&
			latest.status === 'zlozony' &&
			(events.some((e) => e.zdarzenie === 'blad_pdf_ankiety') || (!!latest.zlozono_at && Date.now() - Date.parse(latest.zlozono_at) > 10 * 60_000))
	);
	let tworzeniePdfAnkiety = $state(false);
	async function utworzPdfAnkietyTeraz() {
		if (!latest || tworzeniePdfAnkiety) return;
		tworzeniePdfAnkiety = true;
		const b = await utworzPdfAnkiety(latest.id);
		tworzeniePdfAnkiety = false;
		if (b) pokazBlad(b);
		else plikAnkiety = 'jest';
	}
	const starsze = $derived(renewals.slice(1));
	// Tryb testowy firmy (SAAS Admin) albo wniosek utworzony w tym trybie (ma zapisany adres testowy).
	const trybTestowy = $derived(appState.tenantFeatures?.odnowienia_test === true);
	const wniosekTestowy = $derived(latest?.email?.trim().toLowerCase() === ADRES_TESTOWY);
	// Klucz tego, co panel pokazuje (polisa albo klient) — zmiana przeładowuje listę.
	const klucz = $derived(nowa ? `k:${klientId ?? ''}` : `p:${policy?.id ?? ''}`);

	// Odpowiedzi spóźnione po zmianie polisy/klienta (nawigacja między kartami) są pomijane.
	let zapytanie = 0;
	async function zaladuj(dla = klucz) {
		const nr = ++zapytanie;
		try {
			let q = sb.from('crm_renewals').select('*');
			q = nowa ? q.eq('klient_id', klientId ?? '').is('polisa_id', null) : q.eq('polisa_id', policy?.id ?? '');
			const { data, error } = await q.order('created_at', { ascending: false });
			if (nr !== zapytanie || dla !== klucz) return;
			if (error) {
				dostepne = false;
				renewals = [];
				events = [];
				return;
			}
			renewals = (data ?? []) as RenewalRow[];
			plikAnkiety = null;
			podpisy = [];
			podpisyBlad = '';
			dostepne = true;
			const r = renewals[0];
			if (!r) {
				events = [];
				return;
			}
			if (r.podpis_apk_at || r.podpis_wniosku_at || r.podpis_ankiety_at) {
				wywolajApi<{ podpisy: PodpisPanelu[] }>('POST', '/api/renewals/podpisy', { id: r.id }).then((w) => {
					if (nr !== zapytanie) return;
					if (w.ok) podpisy = w.data.podpisy ?? [];
					else podpisyBlad = w.message;
				});
			}
			const { data: ev, error: e2 } = await sb
				.from('crm_renewal_events')
				.select('*')
				.eq('renewal_id', r.id)
				.order('at', { ascending: true });
			if (nr !== zapytanie) return;
			events = e2 ? [] : ((ev ?? []) as RenewalEvent[]);
			const plik = r.ankieta ? await sprawdzPlikAnkiety(r) : null;
			if (nr !== zapytanie) return;
			plikAnkiety = plik;
		} catch {
			if (nr === zapytanie) dostepne = false;
		}
	}

	// Jak karta klienta: przycisk „PDF ankiety” tylko, gdy plik jest w folderze wniosku.
	async function sprawdzPlikAnkiety(r: RenewalRow): Promise<'jest' | 'brak' | 'nieznany'> {
		try {
			const { data, error } = await sb.storage.from(BUCKET).list(folderWniosku(r), { search: ANKIETA_PDF, limit: 10 });
			if (error) return 'nieznany';
			return (data ?? []).some((f) => f.name === ANKIETA_PDF) ? 'jest' : 'brak';
		} catch {
			return 'nieznany';
		}
	}

	$effect(() => {
		const dla = klucz;
		untrack(() => {
			blad = '';
			link = '';
			zaladuj(dla);
		});
	});

	// ClipboardItem z obietnicą pozwala Safari zapisać schowek mimo oczekiwania na serwer.
	async function zapiszDoSchowka(tekst: Promise<string>) {
		if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
			try {
				await navigator.clipboard.write([
					new ClipboardItem({ 'text/plain': tekst.then((t) => new Blob([t], { type: 'text/plain' })) })
				]);
				return;
			} catch {
				// niżej druga próba zwykłym zapisem tekstu
			}
		}
		await navigator.clipboard.writeText(await tekst);
	}

	async function kopiujDoSchowka(tekst: Promise<string>): Promise<boolean> {
		try {
			await zapiszDoSchowka(tekst);
			return true;
		} catch {
			return false;
		}
	}

	/** Nowy wniosek: e-mail do klienta albo sam link. Karta polisy woła z menu „Odnów polisę”, karta klienta — z przycisków. */
	export async function utworz(tryb: TrybWyslania) {
		if (pracuje) return;
		blad = '';
		pracuje = tryb;
		try {
			// Serwer odrzuca wysyłkę, gdy ekran pokazuje tryb testowy, a firma ma go już wyłączony.
			const body = { ...(nowa ? { klient_id: klientId } : { polisa_id: policy?.id }), tryb, oczekiwany_test: trybTestowy };
			let w = await wywolajApi<OdnowienieUtworzone>('POST', '/api/renewals', body);
			if (!w.ok && w.status === 409 && !w.aktywny && tenantId) {
				const { data: t } = await sb.from('crm_tenants').select('features').eq('id', tenantId).maybeSingle();
				const f = (t as { features?: Record<string, boolean> | null } | null)?.features;
				if (t) appState.tenantFeatures = f ?? {};
			}
			if (!w.ok && w.status === 409 && w.aktywny) {
				const tak = await askConfirm({
					title: nowa ? 'Ten klient ma już aktywny wniosek o pierwszą polisę.' : 'Ten certyfikat ma już aktywny wniosek.',
					message: 'Utworzyć nowy i unieważnić poprzedni link?',
					detail: 'Poprzedni link przestanie działać od razu.',
					confirmLabel: 'Utwórz nowy',
					cancelLabel: 'Zostaw obecny'
				});
				if (!tak) return;
				w = await wywolajApi<OdnowienieUtworzone>('POST', '/api/renewals', { ...body, zastap: true });
			}
			if (!w.ok) {
				blad = w.message;
				return;
			}
			link = w.data.link ?? '';
			krotki = w.data.krotki_link ?? null;
			waznyDo = w.data.wazny_do ?? null;
			linkWniosku = w.data.id;
			smsapi = w.data.sms === true;
			if (tryb === 'email') {
				if (w.data.wyslano)
					ctxToast(
						w.data.test
							? `TEST: wniosek wysłany na adres testowy ${w.data.adres ?? ADRES_TESTOWY}`
							: email ? `Wysłano wniosek na adres ${email}` : 'Wysłano wniosek do klienta'
					);
				else blad = 'Wniosek utworzony, ale e-mail nie został wysłany. Skopiuj link poniżej i przekaż go klientowi.';
			} else if (link) {
				const ok = await kopiujDoSchowka(Promise.resolve(krotki || link));
				ctxToast(ok ? 'Skopiowano link do wniosku' : 'Link utworzony — skopiuj go poniżej');
			}
			await zaladuj();
		} finally {
			pracuje = '';
		}
	}

	async function kopiujLink(r: RenewalRow) {
		if (pracuje) return;
		blad = '';
		pracuje = 'kopiuj';
		const linkP = wywolajApi<LinkWniosku>('POST', '/api/renewals/link', { id: r.id }).then((w) => {
			if (!w.ok) throw new Error(w.message);
			if (!w.data.link) throw new Error('Serwer nie zwrócił linku.');
			return w.data;
		});
		try {
			// Kopiujemy krótki link (pasuje i do e-maila, i do SMS-a); pełny zostaje pod spodem.
			const ok = await kopiujDoSchowka(linkP.then((d) => d.krotki_link || d.link));
			try {
				const d = await linkP;
				link = d.link;
				krotki = d.krotki_link;
				waznyDo = d.wazny_do;
				linkWniosku = d.id;
				smsapi = d.sms === true;
			} catch (e) {
				blad = (e as Error).message;
				return;
			}
			ctxToast(ok ? 'Skopiowano link do wniosku' : 'Nie udało się skopiować — link jest poniżej');
		} finally {
			pracuje = '';
		}
	}

	async function anuluj(r: RenewalRow) {
		if (pracuje) return;
		const tak = await askConfirm({
			title: nowa ? 'Anulować wniosek o pierwszą polisę?' : 'Anulować wniosek o odnowienie?',
			message: 'Link wysłany klientowi przestanie działać.',
			detail: nowa ? 'Nowy wniosek wyślesz przyciskiem „Wyślij link”.' : 'Nowy wniosek wyślesz z menu „Odnów polisę”.',
			confirmLabel: 'Anuluj wniosek',
			cancelLabel: 'Wróć'
		});
		if (!tak) return;
		blad = '';
		pracuje = 'anuluj';
		try {
			const w = await wywolajApi<{ ok: true }>('DELETE', '/api/renewals', { id: r.id });
			if (!w.ok) {
				blad = w.message;
				return;
			}
			link = '';
			ctxToast('Wniosek anulowany');
			await zaladuj();
		} finally {
			pracuje = '';
		}
	}

	async function otworzPlik(path: string | null, nazwa: string) {
		blad = '';
		try {
			await openStoredFile(BUCKET, path);
		} catch (e) {
			blad = `Nie udało się otworzyć: ${nazwa}. ${(e as { message?: string })?.message ?? ''}`.trim();
		}
	}

	// „Pobierz”: plik trafia na dysk pod czytelną nazwą — PDF-y z numerem polisy, załączniki pod nazwą od klienta.
	const dopisekNazwy = $derived(policy?.nr_polisy ? ` ${bezUkosnikow(policy.nr_polisy)}` : '');
	const nazwaPdf = (rodzaj: 'Wniosek' | 'APK' | 'Ankieta', dzien?: string | null) => `${rodzaj}${dopisekNazwy}${dzien ? ` ${dzien.slice(0, 10)}` : ''}.pdf`;
	const pokazBlad = (t: string) => (blad = t);
	// Ikona „Pobierz” doklejona do przycisku „Otwórz” (jedna grupa: lewy otwiera, prawy pobiera).
	const pobierzObokCls = 'inline-flex items-center -ml-px text-xs border border-line rounded-r-lg px-2 py-1.5 text-slate-600 bg-white hover:bg-slate-50 disabled:opacity-50';

	// ---------- Opisy odpowiedzi klienta ----------

	// Oświadczenie o odmowie APK w brzmieniu, które klient zaznaczył (dziennik); dla starszych wpisów bieżąca treść.
	function trescOdmowy(r: RenewalRow): string {
		if (r.id !== latest?.id) return APK_ODMOWA_TRESC;
		const t = events.filter((e) => e.zdarzenie === 'apk_odmowa').at(-1)?.szczegoly?.tresc;
		return typeof t === 'string' && t ? t : APK_ODMOWA_TRESC;
	}

	const etykieta = (mapa: Record<string, string>, klucz: string | null | undefined) => (klucz ? mapa[klucz] ?? klucz : '—');
	const takNie = (v: string | null | undefined) => (v === 'tak' ? 'tak' : v === 'nie' ? 'nie' : '—');
	const rodzajeNazwy = (r: string[] | null | undefined) =>
		(r ?? []).map((k) => RODZAJE_GABINETU.find((x) => x.key === k)?.nazwa ?? k).join(', ') || '—';
	const osobyNazwa = (k: string | null | undefined) => (k ? LICZBA_OSOB.find((x) => x.key === k)?.nazwa ?? k : '—');

	type Wiersz = { k: string; v: string | string[] };

	function zmiany(r: RenewalRow): Wiersz[] {
		const w = r.wniosek;
		if (!w) return [];
		if (w.decyzja === 'nie') return [{ k: 'Powód rezygnacji', v: w.nie_powod || 'nie podano' }];
		const z = w.zmiany;
		if ((w.decyzja !== 'zmiany' && w.decyzja !== 'nowa') || !z) return [];
		const out: Wiersz[] = [];
		// Pierwsza polisa: dane firmy i początek ochrony podane przez klienta.
		const n = w.decyzja === 'nowa' ? w.nowa : null;
		if (n) {
			const okres = okresOdDaty(n.ochrona_od);
			out.push({ k: 'Ubezpieczający', v: `${n.firma.nazwa} · NIP ${n.firma.nip}${n.firma.regon ? ` · REGON ${n.firma.regon}` : ''}` });
			out.push({ k: 'Adres gabinetu', v: `${n.firma.ulica}, ${n.firma.kod} ${n.firma.miasto}` });
			out.push({ k: 'Kontakt', v: `${n.firma.email} · ${n.firma.telefon}` });
			out.push({ k: 'Okres ubezpieczenia', v: `${fmtData(okres.od)} – ${fmtData(okres.do)}` });
		}
		if (z.wyzsza_suma) {
			out.push({ k: 'Suma gwarancyjna', v: `${formatSuma(z.wyzsza_suma)}${r.suma ? ` (obecnie ${formatSuma(r.suma)})` : ''}` });
		}
		if (z.ochrona_prawna) out.push({ k: 'Ochrona prawna', v: `tak — klauzula 7, +${OCHRONA_PRAWNA_SKLADKA} zł rocznie` });
		else if (n) out.push({ k: 'Ochrona prawna', v: 'nie' });
		if (z.adres) out.push({ k: 'Nowy adres działalności', v: `${z.adres.ulica}, ${z.adres.kod} ${z.adres.miasto}` });
		if (z.nowe_zabiegi?.length) out.push({ k: 'Nowe zabiegi', v: z.nowe_zabiegi });
		if (z.zabiegi_ankieta?.length) out.push({ k: 'Zabiegi wymagające ankiety', v: z.zabiegi_ankieta });
		if (r.ankieta?.inne_zabiegi?.trim()) out.push({ k: 'Inne zabiegi do oceny ryzyka (ankieta)', v: r.ankieta.inne_zabiegi.trim() });
		if (z.rodzaje?.length) out.push({ k: z.zmiana_dzialalnosci ? 'Działalność od nowego okresu (zabiegi z innej listy)' : 'Rodzaj działalności', v: rodzajeNazwy(z.rodzaje) });
		if (z.osoby) out.push({ k: 'Osoby wykonujące zabiegi', v: osobyNazwa(z.osoby) });
		if (z.inne) out.push({ k: n ? 'Uwagi klienta' : 'Inne zmiany', v: z.inne });
		return out;
	}

	// Składka po odnowieniu (albo pierwszej polisy): zapisana przez serwer albo „do wyceny”, gdy taryfa jej nie wyznacza.
	function skladka(r: RenewalRow): { kwota: string; opis: string } | null {
		const w = r.wniosek;
		if (r.status !== 'zlozony' || !w || w.decyzja === 'nie') return null;
		let wycena: ReturnType<typeof wycenaWniosku> = null;
		try {
			wycena = w.decyzja === 'nowa' ? wycenaNowej(w, r.apk) : wycenaWniosku(w, r.apk, r.skladka, false, r.suma != null ? Number(r.suma) : sumaZeSkladki(r.skladka != null ? Number(r.skladka) : null));
		} catch {
			wycena = null;
		}
		if (r.skladka_nowa != null) {
			const opis = wycena?.rodzaj === 'kwota' ? wycena.opis : w.decyzja === 'bez_zmian' ? 'bez zmian' : '';
			return { kwota: formatZl(Number(r.skladka_nowa)), opis };
		}
		if (wycena?.rodzaj === 'indywidualna') return { kwota: 'do wyceny', opis: wycena.powod };
		if (!wycena && r.skladka != null) return { kwota: formatZl(Number(r.skladka)), opis: 'bez zmian' };
		return { kwota: 'do wyceny', opis: '' };
	}

	function apkWiersze(a: Apk): Wiersz[] {
		return [
			{ k: APK_PYTANIA.rodzaje, v: rodzajeNazwy(a.rodzaje) },
			{ k: APK_PYTANIA.osoby, v: osobyNazwa(a.osoby) },
			// Pytania o szkody i zabiegi spoza list były tylko w starszych APK.
			...(a.szkody ? [{ k: APK_PYTANIA.szkody, v: takNie(a.szkody) + (a.szkody === 'tak' && a.szkody_opis ? ` — ${a.szkody_opis}` : '') }] : []),
			...(a.spoza_listy ? [{ k: APK_PYTANIA.spoza_listy, v: takNie(a.spoza_listy) + (a.spoza_listy === 'tak' && a.spoza_listy_opis ? ` — ${a.spoza_listy_opis}` : '') }] : []),
			// Oczekiwana suma i priorytet — tylko starsze APK (dziś sumę wybiera się we wniosku).
			...(a.suma_oczekiwana ? [{ k: APK_PYTANIA.suma_oczekiwana, v: etykieta(APK_ODPOWIEDZI.suma_oczekiwana, a.suma_oczekiwana) }] : []),
			{ k: APK_PYTANIA.ochrona_prawna, v: etykieta(APK_ODPOWIEDZI.ochrona_prawna, a.ochrona_prawna) },
			{ k: APK_PYTANIA.szkolenia, v: takNie(a.szkolenia) },
			{ k: APK_PYTANIA.inne_ubezpieczenia, v: (a.inne_ubezpieczenia ?? []).map((x) => etykieta(APK_ODPOWIEDZI.inne_ubezpieczenia, x)).join(', ') || '—' },
			...(a.priorytet ? [{ k: APK_PYTANIA.priorytet, v: etykieta(APK_ODPOWIEDZI.priorytet, a.priorytet) }] : []),
			{ k: APK_PYTANIA.uwagi, v: a.uwagi || '—' }
		];
	}

	function ankietaWiersze(a: Ankieta): Wiersz[] {
		return [
			{ k: 'Ubezpieczający', v: a.ubezpieczajacy || '—' },
			{ k: 'Ubezpieczony', v: a.ubezpieczony || '—' },
			{ k: 'Data rozpoczęcia działalności', v: a.data_rozpoczecia || '—' },
			{ k: 'Liczba zatrudnionych osób', v: a.liczba_zatrudnionych || '—' },
			// NIP, REGON i inne zabiegi — tylko w nowszych ankietach.
			{ k: 'NIP', v: a.nip || '—' },
			{ k: 'REGON', v: a.regon || '—' },
			{ k: 'Szkodowość z ostatnich 3 lat', v: a.szkodowosc || '—' },
			{ k: 'Inne zabiegi wymagające oceny ryzyka', v: a.inne_zabiegi || '—' },
			{ k: 'Od jak dawna zabiegi są wykonywane w gabinecie', v: a.jak_dlugo || '—' },
			{ k: 'Klienci podpisują formularz zgody na zabieg', v: takNie(a.zgoda_klientow) }
		];
	}

	const rozmiar = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

	function kroki(r: RenewalRow): { label: string; at: string | null; uwaga?: boolean }[] {
		return [
			{ label: 'Wysłano', at: r.wyslano_at },
			{ label: 'Otwarto', at: r.otwarto_at },
			{ label: r.apk_odmowa ? 'APK — odmowa' : r.apk_at ? (r.podpis_apk_at ? 'APK — podpisana' : 'APK — wypełniona') : 'APK', at: r.apk_at, uwaga: r.apk_odmowa },
			{ label: r.podpis_wniosku_at ? (r.podpis_ankiety_at ? 'Złożono i podpisano (z ankietą)' : 'Złożono i podpisano') : 'Złożono', at: r.zlozono_at },
			{ label: 'Przypomniano', at: r.przypomniano_at }
		];
	}

	const przyciskCls =
		'inline-flex items-center gap-1.5 text-xs border border-line rounded-lg px-2.5 py-1.5 text-slate-600 bg-white hover:bg-slate-50 disabled:opacity-50';
	const tytul = $derived(nowa ? 'Wniosek o pierwszą polisę — program OC beauty' : 'Wniosek o odnowienie — program OC beauty');
</script>

{#snippet wiersze(lista: Wiersz[])}
	<dl class="divide-y divide-line-soft text-sm">
		{#each lista as w}
			<div class="grid grid-cols-1 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-6 gap-y-0.5 py-1.5">
				<dt class="text-slate-500">{w.k}</dt>
				<dd class="text-slate-800">
					{#if Array.isArray(w.v)}
						<ul class="list-disc pl-4 space-y-0.5">
							{#each w.v as x}<li>{x}</li>{/each}
						</ul>
					{:else}
						{w.v}
					{/if}
				</dd>
			</div>
		{/each}
	</dl>
{/snippet}

{#snippet rozwijany(tytul: string, otwarty: boolean, przelacz: () => void, tresc: Snippet)}
	<div class="border border-line rounded-lg overflow-hidden">
		<button
			type="button"
			onclick={przelacz}
			aria-expanded={otwarty}
			class="w-full flex items-center gap-2 px-3 py-2 bg-slate-50 text-left text-xs font-semibold text-slate-600 uppercase tracking-wide hover:bg-slate-100"
		>
			{tytul}
			<ChevronDown size={14} class="ml-auto text-slate-400 transition-transform {otwarty ? 'rotate-180' : ''}" />
		</button>
		{#if otwarty}
			<div class="px-3 py-2">{@render tresc()}</div>
		{/if}
	</div>
{/snippet}

{#if blad}
	<div class="mb-3 flex items-start gap-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert" data-testid="renewal-error">
		<span class="flex-1">{blad}</span>
		<button type="button" onclick={() => (blad = '')} class="text-red-400 hover:text-red-700" aria-label="Zamknij">✕</button>
	</div>
{/if}

{#if link}
	<div class="mb-3">
		<LinkDlaKlienta {link} {krotki} {waznyDo} {telefon} {nowa} renewalId={linkWniosku} {smsapi} onsms={(_, przezApi) => { if (przezApi) void zaladuj(); }} onzamknij={() => { link = ''; krotki = null; }} />
	</div>
{/if}

{#if dostepne}
	<div class="bg-white border border-line rounded-xl shadow-sm overflow-hidden mb-5" data-testid="renewal-panel">
		<div class="px-5 py-3 border-b border-line-soft bg-slate-50 flex flex-wrap items-center gap-3">
			<p class="text-sm font-semibold text-slate-700">{tytul}</p>
			{#if trybTestowy || wniosekTestowy}
				<span class="text-xs font-semibold uppercase tracking-wide text-amber-800 bg-amber-100 border border-amber-300 rounded px-2 py-0.5" data-testid="renewal-test-mode">
					{trybTestowy ? `Tryb testowy — e-maile idą na ${ADRES_TESTOWY}, nie do klienta` : 'Wniosek testowy'}
				</span>
			{/if}
			{#if latest}
				<CrmRenewalBadge status={latest.status} rodzaj={latest.rodzaj} />
			{/if}
			{#if pracuje === 'email' || pracuje === 'link'}
				<span class="text-xs text-slate-400">{pracuje === 'email' ? 'Wysyłanie nowego wniosku…' : 'Tworzenie nowego linku…'}</span>
			{/if}
			<div class="ml-auto flex flex-wrap items-center gap-2">
				{#if przyciski && (!latest || !czyLinkDziala(latest.status))}
					<!-- Pierwsza polisa: nowy link, gdy nie ma aktywnego (aktywny — „Kopiuj link”; zastąpienie przez menu klienta). -->
					<button type="button" onclick={() => utworz('email')} disabled={!!pracuje} class="inline-flex items-center gap-1.5 text-xs rounded-lg px-2.5 py-1.5 bg-accent text-white font-semibold hover:bg-accent-hover disabled:opacity-50" data-testid="nowa-email">
						<Mail size={12} /> Wyślij link e-mailem
					</button>
					<button type="button" onclick={() => utworz('link')} disabled={!!pracuje} class={przyciskCls} data-testid="nowa-link">
						<Link2 size={12} /> Utwórz link
					</button>
				{/if}
				{#if latest}
					{#if czyLinkDziala(latest.status)}
						<button type="button" onclick={() => kopiujLink(latest!)} disabled={!!pracuje} class={przyciskCls}>
							<Copy size={12} /> {pracuje === 'kopiuj' ? 'Kopiowanie…' : 'Kopiuj link'}
						</button>
					{/if}
					{#if latest.apk_at}
						<!-- PDF APK powstaje od razu po APK; starszym wnioskom serwer tworzy go przy pierwszym otwarciu. -->
						<span class="inline-flex">
							<button
								type="button"
								onclick={async () => {
									blad = '';
									blad = await otworzPdfApk(latest!.id);
								}}
								class="{przyciskCls} rounded-r-none"
								data-testid="renewal-pdf-apk"
							>
								<FileText size={12} /> PDF APK
							</button>
							<PobierzPlik ikona class={pobierzObokCls} nazwa="PDF APK" pobierz={() => pobierzPdfApk(latest!.id, nazwaPdf('APK'))} onblad={pokazBlad} />
						</span>
					{/if}
					{#if latest.pdf_path}
						<span class="inline-flex">
							<button type="button" onclick={() => otworzPlik(latest!.pdf_path, 'PDF wniosku')} class="{przyciskCls} rounded-r-none">
								<FileText size={12} /> PDF wniosku
							</button>
							<PobierzPlik ikona class={pobierzObokCls} nazwa="PDF wniosku" pobierz={() => downloadStoredFile(BUCKET, latest!.pdf_path, nazwaPdf('Wniosek'))} onblad={pokazBlad} />
						</span>
					{/if}
					{#if latest.ankieta && (plikAnkiety === 'jest' || plikAnkiety === 'nieznany')}
						<!-- Ankieta Ergo Hestii: osobny PDF do podpisu klienta, ten sam folder co wniosek. -->
						<span class="inline-flex">
							<button type="button" onclick={() => otworzPlik(`${folderWniosku(latest!)}/${ANKIETA_PDF}`, 'PDF ankiety')} class="{przyciskCls} rounded-r-none" data-testid="renewal-pdf-ankiety">
								<FileText size={12} /> PDF ankiety
							</button>
							<PobierzPlik ikona class={pobierzObokCls} nazwa="PDF ankiety" pobierz={() => downloadStoredFile(BUCKET, `${folderWniosku(latest!)}/${ANKIETA_PDF}`, nazwaPdf('Ankieta'))} onblad={pokazBlad} />
						</span>
					{:else if brakPdfAnkiety}
						<span class="text-xs font-semibold text-red-700" data-testid="renewal-brak-pdf-ankiety">PDF ankiety nie powstał</span>
						<button type="button" onclick={utworzPdfAnkietyTeraz} disabled={tworzeniePdfAnkiety} class={przyciskCls} data-testid="renewal-utworz-pdf-ankiety">
							<FileText size={12} /> {tworzeniePdfAnkiety ? 'Tworzenie…' : 'Utwórz PDF ankiety'}
						</button>
					{/if}
					{#if czyLinkDziala(latest.status)}
						<button
							type="button"
							onclick={() => anuluj(latest!)}
							disabled={!!pracuje}
							class="inline-flex items-center gap-1.5 text-xs border border-red-200 rounded-lg px-2.5 py-1.5 text-red-600 bg-white hover:bg-red-50 disabled:opacity-50"
						>
							<Ban size={12} /> {pracuje === 'anuluj' ? 'Anulowanie…' : 'Anuluj wniosek'}
						</button>
					{/if}
				{/if}
			</div>
		</div>

		{#if !latest}
			<p class="px-5 py-4 text-sm text-slate-500">
				{#if pracuje}
					Tworzenie wniosku…
				{:else if nowa}
					Klient nie dostał jeszcze linku do APK i wniosku o pierwszą polisę. Wyślij go e-mailem albo utwórz link do przekazania (np. SMS-em){email ? '' : ' — klient nie ma adresu e-mail, więc tylko link'}. Link jest ważny 30 dni.
				{:else if odnowiona}
					Polisa jest już odnowiona w CRM — wniosek nie jest potrzebny.
				{:else}
					Nie wysłano jeszcze wniosku. Wyślij go klientowi z menu „Odnów polisę”{email ? '' : ' (klient nie ma adresu e-mail — utwórz link i przekaż go sam)'}.
				{/if}
			</p>
		{:else}
			{@const r = latest}
			{@const listaZmian = zmiany(r)}
			{@const sk = skladka(r)}
			<div class="p-5 space-y-4">
				<!-- Przebieg -->
				<ol class="grid grid-cols-2 sm:grid-cols-5 gap-2" data-testid="renewal-timeline">
					{#each kroki(r) as k}
						<li class="rounded-lg border px-3 py-2 {k.at ? (k.uwaga ? 'border-amber-200 bg-amber-50' : 'border-emerald-200 bg-emerald-50') : 'border-line bg-white'}">
							<p class="text-xs font-semibold uppercase tracking-wide {k.at ? (k.uwaga ? 'text-amber-700' : 'text-emerald-700') : 'text-slate-400'}">{k.label}</p>
							<p class="text-xs {k.at ? 'text-slate-800' : 'text-slate-400'}">{fmtDataCzas(k.at)}</p>
						</li>
					{/each}
				</ol>
				<p class="text-xs text-slate-500">
					Utworzono {fmtDataCzas(r.created_at)}{r.email ? ` · e-mail: ${r.email}` : ''}
					{#if czyLinkDziala(r.status)} · link ważny do {fmtData(r.wazny_do)}{/if}
					{#if r.suma != null} · suma: {formatSuma(Number(r.suma))}{/if}
					{#if r.skladka != null} · składka: {formatZl(Number(r.skladka))}{/if}
				</p>

				<!-- Decyzja klienta -->
				{#if r.decyzja}
					<div class="rounded-lg border border-line p-4 space-y-3" data-testid="renewal-decision">
						<div class="flex flex-wrap items-center gap-3">
							<span class="text-xs font-semibold text-slate-500 uppercase tracking-wide">Decyzja klienta</span>
							<Badge variant={wariantDecyzji(r.decyzja)}>{etykietaDecyzji(r.decyzja, r.rodzaj)}</Badge>
							{#if r.zlozono_at}<span class="text-xs text-slate-400">{fmtDataCzas(r.zlozono_at)}</span>{/if}
							{#if sk}
								<span class="ml-auto text-sm text-slate-600" data-testid="renewal-premium">
									{nowa ? 'Składka:' : 'Nowa składka:'}
									<strong class={sk.kwota === 'do wyceny' ? 'text-amber-700' : 'text-slate-900'}>{sk.kwota}</strong>
									{#if sk.opis}<span class="block text-xs text-slate-400 text-right">{sk.opis}</span>{/if}
								</span>
							{/if}
						</div>
						{#if listaZmian.length}
							{@render wiersze(listaZmian)}
						{/if}
					</div>
				{/if}

				<!-- Załączniki od klienta -->
				{#if r.zalaczniki?.length}
					<div data-testid="renewal-attachments">
						<p class="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1.5">Załączniki ({r.zalaczniki.length})</p>
						<ul class="divide-y divide-line-soft border border-line rounded-lg">
							{#each r.zalaczniki as z (z.id)}
								<li class="flex items-center gap-3 px-3 py-2 text-sm">
									<Paperclip size={13} class="text-slate-400 shrink-0" />
									<div class="min-w-0 flex-1">
										<button type="button" onclick={() => otworzPlik(z.path, z.nazwa)} class="text-blue-700 hover:underline truncate max-w-full text-left">
											{z.nazwa}
										</button>
										<p class="text-xs text-slate-400">
											{opisZalacznika(z, r.wniosek?.zmiany?.wykonawcy)} · {rozmiar(z.rozmiar)}{z.at ? ` · ${fmtDataCzas(z.at)}` : ''}
										</p>
									</div>
									<PobierzPlik nazwa={z.nazwa} pobierz={() => downloadStoredFile(BUCKET, z.path, z.nazwa)} onblad={pokazBlad} />
								</li>
							{/each}
						</ul>
					</div>
				{/if}

				<!-- APK, ankieta, dziennik -->
				{#if r.apk || r.apk_odmowa}
					{#snippet apkTresc()}
						{#if r.apk_odmowa}
							<p class="text-sm text-slate-700">{trescOdmowy(r)}</p>
							<p class="text-xs text-slate-400 mt-1">Odmowa złożona {fmtDataCzas(r.apk_at)}.</p>
						{:else if r.apk}
							{@render wiersze(apkWiersze(r.apk))}
							<p class="text-xs text-slate-400 mt-1">
								Wypełniona {fmtDataCzas(r.apk_at)}{r.apk.oswiadczenie ? ' · klient potwierdził zgodność informacji z prawdą' : ''}{r.podpis_apk_at ? ' · podpisana elektronicznie' : ''}.
							</p>
						{/if}
					{/snippet}
					{@render rozwijany(r.apk_odmowa ? 'APK — odmowa wypełnienia' : 'Odpowiedzi APK', apkOpen, () => (apkOpen = !apkOpen), apkTresc)}
				{/if}

				<!-- Podpisy klienta (APK ze zgodami, wniosek, ankieta), zgoda RODO i zgody marketingowe -->
				{#if r.zgody || r.podpis_apk_at || r.podpis_wniosku_at || r.podpis_ankiety_at}
					{#snippet podpisyTresc()}
						{#if r.zgody}
							<p class="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Zgody marketingowe</p>
							<dl class="text-sm divide-y divide-line-soft" data-testid="renewal-zgody">
								{#each [['email', r.zgody.email], ['sms', r.zgody.sms]] as [k, v] (k)}
									<div class="flex items-center gap-3 py-1.5">
										<dt class="text-slate-500 flex-1">{ZGODA_TYTUL[k as 'email' | 'sms']}</dt>
										<dd><Badge variant={v ? 'success' : 'neutral'}>{v ? 'zgoda' : 'brak zgody'}</Badge></dd>
									</div>
								{/each}
							</dl>
							<p class="text-xs text-slate-400 mt-1">Odpowiedzi z {fmtDataCzas(r.zgody.at ?? r.podpis_apk_at)} (wersja treści {r.zgody.wersja}), podpisane razem z APK. Pełne brzmienie zgód jest w PDF APK i w rejestrze zgód.</p>
						{/if}
						{#if r.zgody?.rodo || r.wniosek?.zgoda_rodo}
							{@const rodo = (r.zgody?.rodo ?? r.wniosek?.zgoda_rodo)!}
							<div class="flex items-center gap-3 py-1.5 mt-2 text-sm" data-testid="renewal-rodo">
								<span class="text-slate-500 flex-1">{ZGODA_RODO_TYTUL}</span>
								<Badge variant="success">zgoda</Badge>
							</div>
							<p class="text-xs text-slate-400">
								{r.zgody?.rodo ? 'Podpisana razem z APK' : 'Zaznaczona przy wysłaniu wniosku'}{r.ankieta?.zgoda_rodo ? ' i ponownie przy podpisie ankiety' : ''} (wersja {rodo.wersja}): „{rodo.tresc}”
							</p>
						{/if}
						{#if podpisyBlad}
							<p class="text-sm text-red-700 mt-3">{podpisyBlad}</p>
						{:else if podpisy.length}
							<ul class="mt-3 space-y-3" data-testid="renewal-podpisy">
								{#each podpisy as p (p.zakres)}
									<li class="flex flex-wrap items-start gap-4 border border-line rounded-lg p-3">
										<img src={p.png} alt="Podpis klienta pod {ALT_PODPISU[p.zakres]}" class="h-16 w-40 object-contain bg-white border border-line-soft rounded" />
										<div class="min-w-0 flex-1 text-sm">
											<p class="font-medium text-slate-800">{etykietaPodpisu(p, r)}</p>
											<p class="text-xs text-slate-500">{fmtDataCzas(p.podpisano_at)}{p.ip ? ` · IP ${p.ip}` : ''}{p.user_agent ? ` · ${opisPrzegladarki(p.user_agent)}` : ''}</p>
											<p class="mt-1">
												<Badge variant={p.zgodny ? 'success' : 'error'}>{p.zgodny ? 'treść zgodna z podpisaną' : 'treść zmieniona po podpisie'}</Badge>
											</p>
											<p class="mt-1 font-mono text-[10px] text-slate-400 break-all" title="SHA-256 podpisanej treści · SHA-256 obrazu podpisu">{p.skrot_tresci.slice(0, 16)}… · {p.skrot_podpisu.slice(0, 16)}…</p>
										</div>
									</li>
								{/each}
							</ul>
						{:else if r.podpis_apk_at || r.podpis_wniosku_at || r.podpis_ankiety_at}
							<p class="text-sm text-slate-400 mt-3">Wczytywanie podpisów…</p>
						{/if}
						<p class="text-xs text-slate-400 mt-3">Zwykły podpis elektroniczny (eIDAS): obraz podpisu, przebieg ruchu ręki, czas, IP i skrót podpisanej treści. Ślad dowodowy widzą tylko pracownicy firmy.</p>
					{/snippet}
					{@render rozwijany(`Podpisy klienta i zgody${podpisy.length ? ` (${podpisy.length})` : ''}`, podpisyOpen, () => (podpisyOpen = !podpisyOpen), podpisyTresc)}
				{/if}

				{#if r.ankieta}
					{#snippet ankietaTresc()}
						{@const a = r.ankieta!}
						{#if r.podpis_ankiety_at}
							<p class="text-sm font-medium text-emerald-700 mb-2" data-testid="renewal-ankieta-podpisana">
								Podpisana elektronicznie {fmtDataCzas(r.podpis_ankiety_at)}{podpisy.find((p) => p.zakres === 'ankieta')?.zrodlo === 'apk' ? ' — ten sam podpis co pod APK (wybór klienta)' : ''}. Podpis jest w PDF ankiety i w sekcji „Podpisy klienta”.
							</p>
						{:else if r.status === 'zlozony' && !ankietaWPdfWniosku}
							<p class="text-xs text-slate-500 mb-2">Ankieta do podpisu odręcznego — klient odsyła podpisany skan.</p>
						{/if}
						{#if brakPdfAnkiety}
							<p class="text-sm font-semibold text-red-700 mb-2">
								{r.podpis_ankiety_at
									? 'PDF podpisanej ankiety nie powstał przy złożeniu wniosku — podpis klienta jest w CRM. Kliknij „Utwórz PDF ankiety” i wyślij PDF klientowi (nie proś o podpis odręczny).'
									: 'PDF ankiety nie powstał przy złożeniu wniosku — kliknij „Utwórz PDF ankiety” i wyślij klientowi ankietę do podpisu (odpowiedzi klienta poniżej).'}
							</p>
						{:else if ankietaWPdfWniosku}
							<p class="text-xs text-slate-500 mb-2">Wniosek sprzed osobnego PDF ankiety — ankieta jest na ostatniej stronie PDF wniosku.</p>
						{/if}
						{@render wiersze(ankietaWiersze(a))}
						{#if a.osoby?.length}
							<p class="text-xs font-semibold text-slate-500 uppercase tracking-wide mt-3 mb-1">Osoby wykonujące zabiegi</p>
							<ul class="space-y-1.5 text-sm">
								{#each a.osoby as o}
									<li class="border border-line-soft rounded-md px-2.5 py-1.5">
										<p class="font-medium text-slate-800">{o.imie_nazwisko}</p>
										<p class="text-xs text-slate-500">Kwalifikacje: {o.kwalifikacje}</p>
										<p class="text-xs text-slate-500">Doświadczenie: {o.doswiadczenie}</p>
									</li>
								{/each}
							</ul>
						{/if}
						{#if a.oswiadczenie}
							<p class="text-xs text-slate-400 mt-2">Klient złożył oświadczenie: „{a.oswiadczenie_tresc || OSWIADCZENIE_ANKIETY}”</p>
						{/if}
						{#if a.zgoda_rodo}
							<p class="text-xs text-slate-400 mt-1">Zgoda RODO zaznaczona przy podpisie ankiety (wersja {a.zgoda_rodo.wersja}).</p>
						{/if}
					{/snippet}
					{@render rozwijany('Ankieta Ergo Hestii (zabiegi wymagające oceny ryzyka)', ankietaOpen, () => (ankietaOpen = !ankietaOpen), ankietaTresc)}
				{/if}

				{#if events.length}
					{#snippet zdarzeniaTresc()}
						<table class="w-full text-sm">
							<thead>
								<tr class="text-xs font-semibold text-slate-500 uppercase tracking-wide text-left">
									<th class="py-1 pr-3">Zdarzenie</th>
									<th class="py-1 pr-3">Kiedy</th>
									<th class="py-1">IP</th>
								</tr>
							</thead>
							<tbody>
								{#each events as e (e.id)}
									<tr class="border-t border-line-soft" title={e.user_agent ?? ''}>
										<td class="py-1.5 pr-3 text-slate-800">{opisZdarzenia(e)}</td>
										<td class="py-1.5 pr-3 text-slate-600 whitespace-nowrap">{fmtDataCzas(e.at)}</td>
										<td class="py-1.5 text-slate-500 font-mono text-xs">{e.ip ?? '—'}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					{/snippet}
					{@render rozwijany(`Dziennik zdarzeń (${events.length})`, zdarzeniaOpen, () => (zdarzeniaOpen = !zdarzeniaOpen), zdarzeniaTresc)}
				{/if}
			</div>
		{/if}

		{#if starsze.length}
			<div class="border-t border-line-soft">
				<button
					type="button"
					onclick={() => (historiaOpen = !historiaOpen)}
					aria-expanded={historiaOpen}
					class="w-full flex items-center gap-2 px-5 py-2.5 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide hover:bg-slate-50"
				>
					<History size={13} /> Historia ({starsze.length})
					<ChevronDown size={14} class="ml-auto text-slate-400 transition-transform {historiaOpen ? 'rotate-180' : ''}" />
				</button>
				{#if historiaOpen}
					<ul class="divide-y divide-line-soft border-t border-line-soft" data-testid="renewal-history">
						{#each starsze as h (h.id)}
							<li class="flex flex-wrap items-center gap-3 px-5 py-2 text-sm">
								<span class="text-slate-500 w-24">{fmtData(h.created_at)}</span>
								<CrmRenewalBadge status={h.status} rodzaj={h.rodzaj} />
								{#if h.decyzja}<Badge variant={wariantDecyzji(h.decyzja)}>{etykietaDecyzji(h.decyzja, h.rodzaj)}</Badge>{/if}
								<span class="text-xs text-slate-400">
									wysłano {fmtData(h.wyslano_at)}{h.zlozono_at ? ` · złożono ${fmtData(h.zlozono_at)}` : ''}
								</span>
								{#if h.pdf_path}
									<span class="inline-flex ml-auto">
										<button type="button" onclick={() => otworzPlik(h.pdf_path, 'PDF wniosku')} class="{przyciskCls} rounded-r-none">
											<FileText size={12} /> PDF
										</button>
										<PobierzPlik ikona class={pobierzObokCls} nazwa="PDF wniosku" pobierz={() => downloadStoredFile(BUCKET, h.pdf_path, nazwaPdf('Wniosek', h.zlozono_at ?? h.wyslano_at))} onblad={pokazBlad} />
									</span>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
	</div>
{/if}
