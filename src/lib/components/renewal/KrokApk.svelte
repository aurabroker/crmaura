<script lang="ts">
	import { tick } from 'svelte';
	import { CheckCircle2, Info, Pencil } from 'lucide-svelte';
	import {
		APK_ODMOWA_TRESC,
		APK_ODPOWIEDZI,
		APK_PYTANIA,
		LICZBA_OSOB,
		LUKI_OCHRONY,
		LUKI_OCHRONY_WU,
		RODZAJE_GABINETU,
		waliduj_apk,
		type Apk
	} from '$lib/renewals/program';
	import type { WidokOdnowienia } from '$lib/renewals/api';
	import { PODPIS_BRAK_APK } from '$lib/renewals/podpis';
	import { KLAUZULA_INFORMACYJNA, KLAUZULA_URL, RODO_BRAK, ZGODY, ZGODY_UWAGA } from '$lib/renewals/zgody';
	import Bledy from './Bledy.svelte';
	import PolePodpisu from './PolePodpisu.svelte';
	import ZgodaRodo from './ZgodaRodo.svelte';
	import { BTN_DRUGI, BTN_GLOWNY, BTN_LINK, INP, KARTA, LEGENDA, NAGLOWEK, OPCJA, ZNACZNIK, fmtDataGodzina, fokusNaglowka, wyslij } from './klient';
	import { pustaApk, type ApkForm, type Odnowienie } from './stan.svelte';

	// Krok 1: analiza potrzeb (APK) dla OC gabinetu albo świadoma odmowa jej wypełnienia.
	// Zapisana APK pokazuje się jako skrót z „Popraw” — klient może ją zmienić aż do wysłania wniosku.
	// Razem z APK (albo odmową) klient zaznacza zgodę RODO (domyślnie zaznaczoną — bez niej nie zawieramy
	// polisy), odpowiada na zgody marketingowe i podpisuje całość palcem, rysikiem albo myszą; poprawka APK
	// wymaga nowego podpisu (podpis obejmuje treść).
	interface Props {
		s: Odnowienie;
		ondalej: () => void;
		onwstecz: () => void;
	}
	let { s, ondalej, onwstecz }: Props = $props();

	type PoleRadio = 'osoby' | 'ochrona_prawna' | 'szkolenia';
	type Inne = Apk['inne_ubezpieczenia'][number];

	const TAK_NIE: [string, string][] = [['tak', 'tak'], ['nie', 'nie']];
	const OSOBY = LICZBA_OSOB.map((o): [string, string] => [o.key, o.nazwa]);
	const OCHRONA = Object.entries(APK_ODPOWIEDZI.ochrona_prawna);
	const INNE = Object.entries(APK_ODPOWIEDZI.inne_ubezpieczenia) as [Inne, string][];

	let zajety = $state(false);
	let message = $state('');
	let bledy = $state<string[]>([]);
	let odmowaOtwarta = $state(false);
	let odmowaPotw = $state(false);
	let zapisanoTeraz = $state(false);
	let bladPodpisu = $state('');
	const zgodyDoWyslania = () => ({ email: s.zgody.email === true, sms: s.zgody.sms === true });

	// „Nie mam innych” wyklucza pozostałe odpowiedzi.
	function przelaczInne(k: Inne, on: boolean) {
		let l = s.apkForm.inne_ubezpieczenia.filter((x) => x !== k);
		if (on) l = k === 'brak' ? ['brak'] : [...l.filter((x) => x !== 'brak'), k];
		s.apkForm.inne_ubezpieczenia = l;
	}

	function wyczysc() {
		message = '';
		bledy = [];
		bladPodpisu = '';
	}

	// Po zapisie podpis jest zużyty (obejmuje zapisaną treść); czas podpisu z odpowiedzi serwera.
	// Nowy podpis pod APK = nowy podgląd przy pytaniu o podpis pod ankietą.
	function poZapisie(data: WidokOdnowienia) {
		s.podpisApk = null;
		s.podpisApkAt = data.stan === 'aktywny' && data.podpis_apk_at ? data.podpis_apk_at : new Date().toISOString();
		if (data.stan === 'aktywny' && data.zgody) s.zgody = { email: data.zgody.email === true, sms: data.zgody.sms === true };
		s.rodoApk = data.stan === 'aktywny' ? data.rodo_apk === true : true;
		s.podgladApk = null;
	}

	async function zapisz() {
		wyczysc();
		const w = waliduj_apk(s.apkForm);
		// Wszystkie braki naraz: odpowiedzi, zgoda RODO i podpis.
		if (!s.podpisApk) bladPodpisu = PODPIS_BRAK_APK;
		if (!w.ok || !s.podpisApk || !s.rodo) {
			bledy = [...(w.ok ? [] : w.bledy), ...(s.rodo ? [] : [RODO_BRAK]), ...(s.podpisApk ? [] : [PODPIS_BRAK_APK])];
			return;
		}
		zajety = true;
		const r = await wyslij<WidokOdnowienia>(s.klucz, { akcja: 'apk', apk: w.value, zgody: zgodyDoWyslania(), rodo: s.rodo, podpis: s.podpisApk });
		zajety = false;
		if (!r.ok) {
			message = r.message;
			bledy = r.bledy;
			return;
		}
		s.apkZapisana = w.value;
		s.apkOdmowa = false;
		s.apkEdycja = false;
		poZapisie(r.data);
		zapisanoTeraz = true;
		fokusNaglowka();
	}

	async function zapiszOdmowe() {
		wyczysc();
		if (!s.podpisApk) bladPodpisu = PODPIS_BRAK_APK;
		if (!odmowaPotw || !s.podpisApk || !s.rodo) {
			bledy = [
				...(odmowaPotw ? [] : ['Zaznacz, że świadomie odmawiasz wypełnienia analizy potrzeb.']),
				...(s.rodo ? [] : [RODO_BRAK]),
				...(s.podpisApk ? [] : [PODPIS_BRAK_APK])
			];
			return;
		}
		zajety = true;
		const r = await wyslij<WidokOdnowienia>(s.klucz, { akcja: 'apk_odmowa', potwierdzenie: true, zgody: zgodyDoWyslania(), rodo: s.rodo, podpis: s.podpisApk });
		zajety = false;
		if (!r.ok) {
			message = r.message;
			bledy = r.bledy;
			return;
		}
		// Odpowiedzi z formularza zostają w pamięci — klient może jeszcze zmienić zdanie.
		s.apkOdmowa = true;
		s.apkZapisana = null;
		s.apkEdycja = false;
		odmowaOtwarta = false;
		odmowaPotw = false;
		poZapisie(r.data);
		zapisanoTeraz = true;
		fokusNaglowka();
	}

	let odmowaEl = $state<HTMLDivElement | null>(null);
	async function otworzOdmowe() {
		wyczysc();
		// Podpis pod odmową to inny dokument niż podpis pod APK.
		s.podpisApk = null;
		odmowaOtwarta = true;
		await tick();
		odmowaEl?.focus();
	}

	function zamknijOdmowe() {
		wyczysc();
		s.podpisApk = null;
		odmowaOtwarta = false;
		odmowaPotw = false;
	}

	function popraw() {
		wyczysc();
		zapisanoTeraz = false;
		s.apkEdycja = true;
		s.podpisApk = null;
		odmowaOtwarta = false;
		odmowaPotw = false;
		fokusNaglowka();
	}

	function anulujPoprawki() {
		wyczysc();
		if (s.apkZapisana) s.apkForm = { ...pustaApk(), ...s.apkZapisana };
		s.apkEdycja = false;
		s.podpisApk = null;
		fokusNaglowka();
	}

	const etykieta = (mapa: Record<string, string>, k: string) => mapa[k] ?? k;
	const podsumowanie = $derived.by(() => {
		const a = s.apkZapisana;
		if (!a) return [] as [string, string][];
		const wiersze: [string, string][] = [
			[APK_PYTANIA.rodzaje, a.rodzaje.map((r) => RODZAJE_GABINETU.find((x) => x.key === r)?.nazwa ?? r).join(', ')],
			[APK_PYTANIA.osoby, LICZBA_OSOB.find((o) => o.key === a.osoby)?.nazwa ?? a.osoby],
			// Starsze APK miały jeszcze oczekiwaną sumę i priorytet.
			...(a.suma_oczekiwana ? [[APK_PYTANIA.suma_oczekiwana, etykieta(APK_ODPOWIEDZI.suma_oczekiwana, a.suma_oczekiwana)] as [string, string]] : []),
			[APK_PYTANIA.ochrona_prawna, etykieta(APK_ODPOWIEDZI.ochrona_prawna, a.ochrona_prawna)],
			[APK_PYTANIA.szkolenia, a.szkolenia],
			[APK_PYTANIA.inne_ubezpieczenia, a.inne_ubezpieczenia.map((k) => etykieta(APK_ODPOWIEDZI.inne_ubezpieczenia, k)).join(', ')],
			...(a.priorytet ? [[APK_PYTANIA.priorytet, etykieta(APK_ODPOWIEDZI.priorytet, a.priorytet)] as [string, string]] : [])
		];
		if (a.uwagi) wiersze.push(['Dodatkowe informacje', a.uwagi]);
		return wiersze;
	});
</script>

{#snippet zgodyIPodpis(kontekst: 'apk' | 'odmowa')}
	<!-- Zgoda RODO: domyślnie zaznaczona; odznaczenie — komunikat, że bez niej nie zawrzemy polisy. -->
	<ZgodaRodo bind:zaznaczona={s.rodo} id="rodo-{kontekst}" />
	<!-- Zgody marketingowe: każda osobno, dobrowolna, domyślnie odznaczona; klient podpisuje je razem z APK (albo odmową). -->
	<fieldset class="rounded-xl border border-slate-200 bg-slate-50 p-4" data-testid="zgody-{kontekst}">
		<legend class="px-1 text-base font-semibold text-[#2a3b69]">Zgody marketingowe <span class="font-normal text-slate-500">(dobrowolne)</span></legend>
		<div class="mt-1 space-y-2">
			{#each ZGODY as z (z.kanal)}
				<label class={OPCJA}>
					<input type="checkbox" name="zgoda-{kontekst}-{z.kanal}" bind:checked={s.zgody[z.kanal]} class={ZNACZNIK} />
					<span>
						<span class="block font-medium text-slate-900">{z.tytul}</span>
						<span class="mt-0.5 block text-sm text-slate-600">{z.tresc}</span>
					</span>
				</label>
			{/each}
		</div>
		<p class="mt-3 text-xs text-slate-500">{ZGODY_UWAGA}</p>
		<details class="mt-2 text-xs text-slate-600">
			<summary class="cursor-pointer font-semibold text-[#2a3b69]">Informacja o przetwarzaniu danych (RODO)</summary>
			{#each KLAUZULA_INFORMACYJNA as akapit, i (i)}<p class="mt-2">{akapit}</p>{/each}
			<p class="mt-2"><a href={KLAUZULA_URL} target="_blank" rel="noopener noreferrer" class="underline underline-offset-2">Pełna klauzula informacyjna (PDF)</a></p>
		</details>
	</fieldset>
	<PolePodpisu
		wartosc={s.podpisApk}
		onzmiana={(p) => {
			s.podpisApk = p;
			if (p) bladPodpisu = '';
		}}
		tytul={kontekst === 'odmowa' ? 'Podpis pod odmową i zgodami' : 'Podpis pod analizą potrzeb i zgodami'}
		przycisk={kontekst === 'odmowa' ? 'Podpisz odmowę' : 'Podpisz analizę potrzeb'}
		blad={bladPodpisu}
	/>
{/snippet}

{#snippet radia(pole: PoleRadio, legenda: string, opcje: [string, string][], kolumny = true)}
	<fieldset>
		<legend class={LEGENDA}>{legenda}</legend>
		<div class="grid gap-2 {kolumny ? 'sm:grid-cols-2' : ''}">
			{#each opcje as [wartosc, nazwa] (wartosc)}
				<label class={OPCJA}>
					<input type="radio" name="apk-{pole}" value={wartosc} bind:group={s.apkForm[pole]} class={ZNACZNIK} />
					<span>{nazwa}</span>
				</label>
			{/each}
		</div>
	</fieldset>
{/snippet}

<section class={KARTA} aria-labelledby="krok-naglowek">
	<h2 id="krok-naglowek" tabindex="-1" class={NAGLOWEK}>Analiza potrzeb (APK)</h2>

	{#if !s.apkEdycja && s.apkGotowa}
		<!-- Skrót zapisanej APK albo odmowy -->
		{#if zapisanoTeraz}
			<p class="mt-3 flex items-center gap-2 text-sm font-medium text-emerald-700" role="status">
				<CheckCircle2 size={18} aria-hidden="true" />
				{s.apkOdmowa ? 'Odmowa wypełnienia APK została zapisana.' : 'Analiza potrzeb została zapisana.'} Potwierdzenie (PDF) wysyłamy na Twój adres e-mail.
			</p>
		{/if}
		{#if s.apkOdmowa}
			<div class="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4" data-testid="apk-skrot">
				<p class="font-semibold text-slate-900">Świadomie odmówiono wypełnienia APK</p>
				<p class="mt-1 text-sm text-slate-600">{APK_ODMOWA_TRESC}</p>
			</div>
		{:else}
			<dl class="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200" data-testid="apk-skrot">
				{#each podsumowanie as [pytanie, odp] (pytanie)}
					<div class="px-4 py-2.5 sm:grid sm:grid-cols-2 sm:gap-4">
						<dt class="text-sm text-slate-500">{pytanie}</dt>
						<dd class="text-sm font-medium text-slate-900 break-words">{odp}</dd>
					</div>
				{/each}
			</dl>
		{/if}
		<p class="mt-3 text-sm text-slate-600" data-testid="apk-podpis-info">
			{#if s.podpisApkAt}Podpisano elektronicznie {fmtDataGodzina(s.podpisApkAt)}.{/if}
			{#if s.rodoApk}Zgoda RODO: <strong>tak</strong>.{/if}
			Zgody marketingowe: e-mail — <strong>{s.zgody.email ? 'tak' : 'nie'}</strong>, telefon i SMS — <strong>{s.zgody.sms ? 'tak' : 'nie'}</strong>.
		</p>
		<p class="mt-3 text-sm text-slate-500">Możesz to zmienić aż do wysłania wniosku (poprawka wymaga nowego podpisu).</p>
		<div class="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
			<button type="button" class={BTN_DRUGI} onclick={popraw}><Pencil size={16} aria-hidden="true" /> Popraw</button>
			<button type="button" class={BTN_GLOWNY} onclick={ondalej}>Dalej: wniosek</button>
		</div>
	{:else}
		<p class="mt-2 text-slate-600">
			Kilka pytań o Twój gabinet. Dzięki nim sprawdzimy, czy ubezpieczenie odpowiada Twoim potrzebom. Zajmie to około 2 minut.
		</p>

		<form
			class="mt-6 space-y-7"
			novalidate
			onsubmit={(e) => {
				e.preventDefault();
				zapisz();
			}}
		>
			<fieldset>
				<legend class={LEGENDA}>{APK_PYTANIA.rodzaje} <span class="font-normal text-slate-500">(możesz zaznaczyć kilka)</span></legend>
				<div class="grid gap-2 sm:grid-cols-2">
					{#each RODZAJE_GABINETU as r (r.key)}
						<label class={OPCJA}>
							<input type="checkbox" name="apk-rodzaje" value={r.key} bind:group={s.apkForm.rodzaje} class={ZNACZNIK} />
							<span>{r.nazwa}</span>
						</label>
					{/each}
				</div>
			</fieldset>

			{@render radia('osoby', APK_PYTANIA.osoby, OSOBY)}

			{@render radia('ochrona_prawna', APK_PYTANIA.ochrona_prawna, OCHRONA)}
			{@render radia('szkolenia', APK_PYTANIA.szkolenia, TAK_NIE)}

			<fieldset>
				<legend class={LEGENDA}>{APK_PYTANIA.inne_ubezpieczenia}</legend>
				<div class="grid gap-2 sm:grid-cols-2">
					{#each INNE as [k, nazwa] (k)}
						<label class={OPCJA}>
							<input
								type="checkbox"
								name="apk-inne"
								value={k}
								checked={s.apkForm.inne_ubezpieczenia.includes(k)}
								onchange={(e) => przelaczInne(k, e.currentTarget.checked)}
								class={ZNACZNIK}
							/>
							<span>{nazwa}</span>
						</label>
					{/each}
				</div>
			</fieldset>

			<!-- Czego nie obejmuje OC w programie — informacja, nie pytanie i nie rekomendacja -->
			<div class="rounded-xl border border-[#2a3b69]/20 bg-[#2a3b69]/5 p-4 text-sm" data-testid="luki-ochrony">
				<p class="flex items-center gap-2 font-semibold text-[#2a3b69]"><Info size={18} aria-hidden="true" /> Dobrze wiedzieć: ubezpieczenie OC w programie nie obejmuje m.in.</p>
				<ul class="mt-2 list-disc space-y-1 pl-5 text-slate-800">
					{#each LUKI_OCHRONY as l (l.tekst)}
						<li>
							{l.tekst}{#if l.inne && s.apkForm.inne_ubezpieczenia.includes(l.inne)}<span class="text-emerald-700"> — masz osobne ubezpieczenie</span>{/if}
						</li>
					{/each}
				</ul>
				<p class="mt-2 text-slate-600">{LUKI_OCHRONY_WU} Jeśli potrzebujesz takiej ochrony, napisz do nas — przedstawimy osobną propozycję.</p>
			</div>

			<div>
				<label for="apk-uwagi" class={LEGENDA + ' block'}>{APK_PYTANIA.uwagi}</label>
				<textarea id="apk-uwagi" rows="3" bind:value={s.apkForm.uwagi} class={INP} maxlength="3000"></textarea>
			</div>

			<label class="{OPCJA} border-[#2a3b69]/30">
				<input type="checkbox" bind:checked={s.apkForm.oswiadczenie} class={ZNACZNIK} />
				<span class="font-medium">Oświadczam, że podane informacje są zgodne z prawdą.</span>
			</label>

			{#if !odmowaOtwarta}
				{@render zgodyIPodpis('apk')}
				<Bledy {message} {bledy} />
			{/if}

			<div class="flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
				{#if s.apkGotowa}
					<button type="button" class={BTN_DRUGI} onclick={anulujPoprawki}>Anuluj poprawki</button>
				{:else}
					<button type="button" class={BTN_DRUGI} onclick={onwstecz}>Wstecz</button>
				{/if}
				<button type="submit" class={BTN_GLOWNY} disabled={zajety}>
					{zajety && !odmowaOtwarta ? 'Zapisywanie…' : 'Zapisz analizę potrzeb'}
				</button>
			</div>
		</form>

		<!-- Odmowa APK — wyraźnie oddzielona od formularza -->
		<div class="mt-10 border-t-2 border-dashed border-slate-200 pt-6">
			<h3 class="text-base font-semibold text-slate-900">Nie chcesz wypełniać analizy potrzeb?</h3>
			{#if !odmowaOtwarta}
				<p class="mt-1 text-sm text-slate-600">Możesz świadomie odmówić — wniosek złożysz także bez APK.</p>
				<button type="button" class="{BTN_LINK} mt-2" onclick={otworzOdmowe}>
					Świadomie odmawiam wypełnienia APK
				</button>
			{:else}
				<div id="apk-odmowa" bind:this={odmowaEl} tabindex="-1" class="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-4 focus:outline-none">
					<p class="text-sm text-slate-800">{APK_ODMOWA_TRESC}</p>
					<label class="mt-4 flex items-start gap-3 cursor-pointer min-h-12">
						<input type="checkbox" bind:checked={odmowaPotw} class={ZNACZNIK} />
						<span class="font-medium text-slate-900">Potwierdzam: świadomie odmawiam wypełnienia APK.</span>
					</label>
					<div class="mt-4 space-y-6">
						{@render zgodyIPodpis('odmowa')}
					</div>
					<Bledy {message} {bledy} />
					<div class="mt-4 flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
						<button type="button" class={BTN_DRUGI} onclick={zamknijOdmowe}>
							Jednak wypełnię APK
						</button>
						<button type="button" class={BTN_GLOWNY} disabled={zajety} onclick={zapiszOdmowe}>
							{zajety ? 'Zapisywanie…' : 'Zapisz odmowę'}
						</button>
					</div>
				</div>
			{/if}
		</div>
	{/if}
</section>
