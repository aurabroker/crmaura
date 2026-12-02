<script lang="ts">
	import { tick } from 'svelte';
	import { AlertTriangle, Send } from 'lucide-svelte';
	import type { OdpowiedzZloz } from '$lib/renewals/api';
	import { etykietaDecyzji } from '$lib/renewals/staffApi';
	import { LICZBA_OSOB, OCHRONA_PRAWNA_SKLADKA, RODZAJE_GABINETU, formatSuma, waliduj_ankiete, type Ankieta } from '$lib/renewals/program';
	import { PODPIS_BRAK_WNIOSKU } from '$lib/renewals/podpis';
	import { RODO_BRAK } from '$lib/renewals/zgody';
	import Bledy from './Bledy.svelte';
	import PolePodpisu from './PolePodpisu.svelte';
	import WycenaInfo from './WycenaInfo.svelte';
	import ZgodaRodo from './ZgodaRodo.svelte';
	import { BTN_CZERWONY, BTN_DRUGI, BTN_GLOWNY, BTN_LINK, KARTA, NAGLOWEK, fmtData, wyslij } from './klient';
	import type { Krok, Odnowienie } from './stan.svelte';

	// Krok końcowy: przegląd odpowiedzi i wysłanie wniosku. Rezygnacja wymaga drugiego potwierdzenia.
	interface Props {
		s: Odnowienie;
		onidz: (k: Krok) => void;
		onwyslano: () => void;
	}
	let { s, onidz, onwyslano }: Props = $props();

	const w = $derived(s.widok);
	const z = $derived(s.wniosek.zmiany);
	const koniecOchrony = $derived(w.okres_obecny.do ? fmtData(w.okres_obecny.do) : 'z końcem obecnego okresu ubezpieczenia');

	let zajety = $state(false);
	let message = $state('');
	let bledy = $state<string[]>([]);
	let potwierdzRezygnacje = $state(false);
	let potwierdzEl = $state<HTMLDivElement | null>(null);

	const nowa = $derived(s.nowa);
	const firma = $derived(s.wniosek.nowa?.firma ?? null);
	const zmianyOpis = $derived.by(() => {
		if (!z) return [] as string[];
		const l: string[] = [];
		if (z.wyzsza_suma) l.push(`${nowa ? 'Suma gwarancyjna' : 'Nowa suma gwarancyjna'}: ${formatSuma(z.wyzsza_suma)}`);
		if (nowa) l.push(z.ochrona_prawna ? `Klauzula ochrony prawnej: tak (+${OCHRONA_PRAWNA_SKLADKA} zł/rok)` : 'Klauzula ochrony prawnej: nie');
		else if (z.ochrona_prawna) l.push(`Klauzula ochrony prawnej (+${OCHRONA_PRAWNA_SKLADKA} zł/rok)`);
		if (z.adres) l.push(`Nowy adres działalności: ${z.adres.ulica}, ${z.adres.kod} ${z.adres.miasto}`);
		if (z.nowe_zabiegi.length) l.push(`Nowe zabiegi z list programu: ${z.nowe_zabiegi.join(', ')}`);
		if (z.zabiegi_ankieta.length) l.push(`Zabiegi wymagające ankiety: ${z.zabiegi_ankieta.join(', ')}`);
		if (z.inne.trim()) l.push(`${nowa ? 'Uwagi' : 'Inne'}: ${z.inne.trim()}`);
		if (z.rodzaje.length) {
			const nazwy = z.rodzaje.map((r) => RODZAJE_GABINETU.find((x) => x.key === r)?.nazwa ?? r).join(', ');
			l.push(z.zmiana_dzialalnosci ? `Działalność od nowego okresu (zabiegi z innej listy programu): ${nazwy}` : `Działalność: ${nazwy}`);
		}
		if (z.osoby) l.push(`Osoby wykonujące zabiegi: ${LICZBA_OSOB.find((o) => o.key === z.osoby)?.nazwa ?? z.osoby}`);
		return l;
	});

	// Ostatnie sprawdzenie całości tymi samymi regułami co serwer; przy brakach — link do kroku.
	function sprawdzWszystko(): { bledy: string[]; krok: Krok | null; ankieta: Ankieta | null; wniosek: ReturnType<Odnowienie['sprawdzWniosek']> } {
		const wn = s.sprawdzWniosek();
		if (!s.apkGotowa) return { bledy: ['Wypełnij analizę potrzeb (APK) albo świadomie odmów jej wypełnienia.'], krok: 'apk', ankieta: null, wniosek: wn };
		if (!s.sprawdzWniosek(false).ok) return { bledy: wn.ok ? [] : wn.bledy, krok: 'wniosek', ankieta: null, wniosek: wn };
		if (s.potrzebneDokumenty) {
			const braki = s.sprawdzKwalifikacje();
			if (braki.length) return { bledy: braki, krok: 'kwalifikacje', ankieta: null, wniosek: wn };
		}
		if (!wn.ok) return { bledy: wn.bledy, krok: 'wniosek', ankieta: null, wniosek: wn };
		if (!s.potrzebnaAnkieta) return { bledy: [], krok: null, ankieta: null, wniosek: wn };
		// Ankieta: odpowiedzi, zgoda RODO i podpis pod ankietą (wszystko w kroku ankiety).
		const braki = [...s.sprawdzAnkiete(), ...s.sprawdzPodpisAnkiety()];
		if (braki.length) return { bledy: braki, krok: 'ankieta', ankieta: null, wniosek: wn };
		const a = waliduj_ankiete(s.ankieta);
		return { bledy: [], krok: null, ankieta: a.ok ? a.value : null, wniosek: wn };
	}

	let krokZBledem = $state<Krok | null>(null);
	let bladPodpisu = $state('');
	// APK podpisana przed dodaniem zgody RODO: zgoda zaznaczana tutaj, przy wysłaniu wniosku.
	const rodoPrzyWniosku = $derived(!s.rodoApk);

	async function wyslijWniosek() {
		message = '';
		bledy = [];
		bladPodpisu = '';
		krokZBledem = null;
		const spr = sprawdzWszystko();
		// Wszystkie braki naraz: odpowiedzi w krokach, zgoda RODO i podpis pod wnioskiem.
		const brakPodpisu = !s.podpisWniosku;
		const brakRodo = rodoPrzyWniosku && !s.rodoWniosek;
		if (brakPodpisu) bladPodpisu = PODPIS_BRAK_WNIOSKU;
		if (spr.bledy.length || !spr.wniosek.ok || brakPodpisu || brakRodo) {
			bledy = [...spr.bledy, ...(brakRodo ? [RODO_BRAK] : []), ...(brakPodpisu ? [PODPIS_BRAK_WNIOSKU] : [])];
			krokZBledem = spr.krok;
			potwierdzRezygnacje = false;
			return;
		}
		// Rezygnacja: najpierw wyraźne „na pewno?”, dopiero drugie kliknięcie wysyła.
		if (s.decyzja === 'nie' && !potwierdzRezygnacje) {
			potwierdzRezygnacje = true;
			await tick();
			potwierdzEl?.focus();
			potwierdzEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
			return;
		}
		zajety = true;
		const podpisAnkiety = s.potrzebnaAnkieta ? s.podpisAnkietyDoWyslania() : null;
		const r = await wyslij<OdpowiedzZloz>(s.klucz, {
			akcja: 'zloz',
			wniosek: spr.wniosek.value,
			ankieta: s.potrzebnaAnkieta ? spr.ankieta : null,
			podpis: s.podpisWniosku!,
			// Przy ankiecie pole idzie zawsze (także puste — serwer odpowie brakiem podpisu): brak pola serwer
			// traktuje jak stronę sprzed podpisu ankiety (ścieżka papierowa).
			...(s.potrzebnaAnkieta ? { podpis_ankiety: podpisAnkiety, rodo_ankieta: s.rodoAnkieta } : {}),
			...(rodoPrzyWniosku ? { rodo: s.rodoWniosek } : {})
		});
		zajety = false;
		if (!r.ok) {
			// Odpowiedzi zostają w formularzu — klient poprawia i wysyła ponownie.
			message = r.message;
			bledy = r.bledy;
			potwierdzRezygnacje = false;
			return;
		}
		s.wynik = r.data;
		onwyslano();
	}
</script>

{#snippet wiersz(etykieta: string, krok: Krok | null)}
	<div class="flex items-center justify-between gap-3">
		<dt class="text-sm font-semibold uppercase tracking-wide text-slate-500">{etykieta}</dt>
		{#if krok}
			<button type="button" class={BTN_LINK} aria-label="Zmień: {etykieta}" onclick={() => onidz(krok)}>Zmień</button>
		{/if}
	</div>
{/snippet}

<section class={KARTA} aria-labelledby="krok-naglowek">
	<h2 id="krok-naglowek" tabindex="-1" class={NAGLOWEK}>Podsumowanie</h2>
	<p class="mt-2 text-slate-600">Sprawdź odpowiedzi przed wysłaniem. Po wysłaniu wniosku nie można go już zmienić przez ten link.</p>

	<dl class="mt-6 space-y-5" data-testid="podsumowanie">
		<div>
			{@render wiersz('Ubezpieczenie', nowa && s.decyzja === 'nowa' ? 'wniosek' : null)}
			<dd class="mt-1 text-slate-900">
				{#if nowa && firma && s.decyzja === 'nowa'}
					{firma.nazwa}{#if firma.nip}, NIP {firma.nip}{/if}
					<span class="block text-sm text-slate-600">{firma.ulica}, {firma.kod} {firma.miasto} · {firma.email} · {firma.telefon}</span>
					<span class="block text-sm text-slate-600">Okres ubezpieczenia: {fmtData(s.okresNowy.od)} – {fmtData(s.okresNowy.do)}</span>
				{:else if nowa}
					{w.klient}
					<span class="block text-sm text-slate-600">Pierwsza polisa OC gabinetu w programie</span>
				{:else}
					{w.klient}{#if w.nr_polisy}, certyfikat {w.nr_polisy}{/if}
					<span class="block text-sm text-slate-600">Nowy okres: {fmtData(w.okres_nowy.od)} – {fmtData(w.okres_nowy.do)}</span>
				{/if}
			</dd>
		</div>

		<div>
			{@render wiersz('Analiza potrzeb (APK)', 'apk')}
			<dd class="mt-1 text-slate-900">
				{s.apkOdmowa ? 'Świadomie odmówiono wypełnienia APK' : s.apkZapisana ? 'Wypełniona' : 'Nie wypełniono'}
			</dd>
		</div>

		<div>
			{@render wiersz('Decyzja', 'wniosek')}
			<dd class="mt-1 text-lg font-semibold {s.decyzja === 'nie' ? 'text-red-800' : 'text-[#2a3b69]'}">
				{s.decyzja ? etykietaDecyzji(s.decyzja, w.rodzaj) : '—'}
			</dd>
			{#if zmianyOpis.length}
				<dd class="mt-2">
					<ul class="list-disc space-y-1 pl-5 text-sm text-slate-800">
						{#each zmianyOpis as l, i (i)}<li class="break-words">{l}</li>{/each}
					</ul>
				</dd>
			{/if}
			{#if s.decyzja === 'nie' && s.niePowod.trim()}
				<dd class="mt-2 text-sm text-slate-700">Powód: {s.niePowod.trim()}</dd>
			{/if}
		</div>

		{#if s.decyzja === 'zmiany' || (s.decyzja === 'nowa' && s.wycena)}
			<div>
				{@render wiersz('Składka', null)}
				<dd class="mt-2"><WycenaInfo wycena={s.wycena} skladkaObecna={w.skladka} indywidualna={w.polisa_indywidualna} /></dd>
			</div>
		{/if}

		{#if s.potrzebneDokumenty}
			<div>
				{@render wiersz('Osoby i dokumenty', 'kwalifikacje')}
				<dd class="mt-1">
					<ul class="space-y-1 text-sm text-slate-800" data-testid="podsumowanie-osoby">
						{#each s.wykonawcy as w (w.id)}
							{@const dok = s.zalaczniki.filter((z) => z.osoba === w.id).length}
							<li class="break-words">
								<strong>{w.imie_nazwisko || '—'}</strong>: {w.zabiegi.filter((z) => s.zabiegiZgloszone.includes(z)).join(', ') || '—'}
								<span class="text-slate-500">· dokumenty: {dok}</span>
							</li>
						{/each}
					</ul>
				</dd>
			</div>
		{/if}

		{#if s.potrzebnaAnkieta}
			<div>
				{@render wiersz('Ankieta Ergo Hestii', 'ankieta')}
				<dd class="mt-1 text-slate-900" data-testid="podsumowanie-ankieta">
					<span class="block">NIP: {s.ankieta.nip.trim() || '—'} · REGON: {s.ankieta.regon.trim() || '—'}</span>
					Osoby wykonujące zabiegi: {s.ankieta.osoby.filter((o) => o.imie_nazwisko.trim()).length}, załączniki: {s.zalaczniki.length}
					{#if s.ankieta.inne_zabiegi.trim()}
						<span class="block break-words text-sm text-slate-700">Inne zabiegi: {s.ankieta.inne_zabiegi.trim()}</span>
					{/if}
					<span class="block text-sm text-slate-700" data-testid="podsumowanie-podpis-ankiety">
						Podpis pod ankietą: {s.zrodloPodpisuAnkiety === 'apk'
							? 'ten sam co pod APK'
							: s.zrodloPodpisuAnkiety === 'wlasny' && s.podpisAnkietyAktualny
								? 'złożony osobno'
								: 'brak — wróć do ankiety'}
					</span>
					<span class="block text-sm text-slate-600">PDF ankiety z podpisem przyjdzie e-mailem razem z wnioskiem.</span>
				</dd>
			</div>
		{/if}
	</dl>

	{#if s.decyzja === 'nie'}
		<div class="mt-6 rounded-2xl border-2 border-red-600 bg-red-50 p-4">
			<p class="flex items-start gap-3 font-semibold text-red-800">
				<AlertTriangle size={22} class="mt-0.5 shrink-0" aria-hidden="true" />
				<span>
					{#if nowa}Zapiszemy, że nie wnioskujesz o ubezpieczenie OC gabinetu w programie.{:else}Uwaga: ochrona ubezpieczeniowa wygaśnie {koniecOchrony}. Od tego dnia gabinet nie ma ubezpieczenia OC.{/if}
				</span>
			</p>
		</div>
	{/if}

	<!-- APK podpisana przed dodaniem zgody RODO: zgoda tutaj, domyślnie zaznaczona (część treści wniosku). -->
	{#if rodoPrzyWniosku}
		<div class="mt-6">
			<ZgodaRodo bind:zaznaczona={s.rodoWniosek} id="rodo-wniosek" />
		</div>
	{/if}

	<!-- Podpis pod wnioskiem (albo rezygnacją): obejmuje decyzję, zmiany, ankietę i załączniki — trafia do PDF wniosku. -->
	<div class="mt-6">
		<PolePodpisu
			wartosc={s.podpisWniosku}
			onzmiana={(p) => {
				s.podpisWniosku = p;
				if (p) bladPodpisu = '';
			}}
			tytul={s.decyzja === 'nie' ? 'Podpis pod rezygnacją' : 'Podpis pod wnioskiem'}
			przycisk={s.decyzja === 'nie' ? 'Podpisz rezygnację' : 'Podpisz wniosek'}
			blad={bladPodpisu}
		/>
		<p class="mt-2 text-xs text-slate-500">Podpis elektroniczny trafi do PDF wniosku razem z datą, godziną i skrótem podpisanej treści.</p>
	</div>

	<Bledy {message} {bledy} />
	{#if krokZBledem}
		<button type="button" class="{BTN_LINK} mt-2" onclick={() => krokZBledem && onidz(krokZBledem)}>Przejdź do kroku z brakami</button>
	{/if}

	{#if potwierdzRezygnacje}
		<div
			bind:this={potwierdzEl}
			tabindex="-1"
			role="group"
			aria-labelledby="potwierdz-nie-tytul"
			class="mt-6 rounded-2xl border-2 border-red-700 bg-white p-5 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
			data-testid="potwierdz-nie"
		>
			<p id="potwierdz-nie-tytul" class="text-lg font-bold text-red-800">{nowa ? 'Na pewno rezygnujesz z ubezpieczenia?' : 'Na pewno rezygnujesz z odnowienia?'}</p>
			<p class="mt-1 text-slate-700">
				{#if nowa}Po wysłaniu zapiszemy rezygnację — gabinet pozostanie bez ubezpieczenia OC w programie.{:else}Po wysłaniu ochrona wygaśnie {koniecOchrony} i gabinet zostanie bez ubezpieczenia OC.{/if}
			</p>
			<div class="mt-4 flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
				<button type="button" class={BTN_DRUGI} onclick={() => (potwierdzRezygnacje = false)}>Nie, wracam</button>
				<button type="button" class={BTN_CZERWONY} disabled={zajety} onclick={wyslijWniosek}>
					{zajety ? 'Wysyłanie…' : nowa ? 'Tak, rezygnuję z ubezpieczenia' : 'Tak, rezygnuję z odnowienia'}
				</button>
			</div>
		</div>
	{:else}
		<div class="mt-8 flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
			<button type="button" class={BTN_DRUGI} onclick={() => onidz(s.kroki[s.kroki.length - 2])}>Wstecz</button>
			<button type="button" class={s.decyzja === 'nie' ? BTN_CZERWONY : BTN_GLOWNY} disabled={zajety} onclick={wyslijWniosek}>
				<Send size={18} aria-hidden="true" />
				{zajety ? 'Wysyłanie…' : s.decyzja === 'nie' ? 'Wyślij rezygnację' : 'Wyślij wniosek'}
			</button>
		</div>
	{/if}
</section>
