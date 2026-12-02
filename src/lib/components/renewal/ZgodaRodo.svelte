<script lang="ts">
	import { AlertTriangle } from 'lucide-svelte';
	import { KLAUZULA_URL, RODO_BRAK, ZGODA_RODO_TRESC, ZGODA_RODO_TYTUL } from '$lib/renewals/zgody';
	import { OPCJA, ZNACZNIK } from './klient';

	// Zgoda RODO przy podpisie (APK, ankieta, wniosek): pole domyślnie zaznaczone. Po odznaczeniu klient od razu
	// widzi, że bez tej zgody nie zawrzemy polisy — krok nie przejdzie dalej (walidacja w kroku i na serwerze).
	interface Props {
		zaznaczona: boolean;
		id: string;
	}
	let { zaznaczona = $bindable(true), id }: Props = $props();
</script>

<div data-testid="zgoda-rodo">
	<label class="{OPCJA} {zaznaczona ? 'border-[#2a3b69]/30' : 'border-red-400 bg-red-50/60'}" for={id}>
		<input {id} type="checkbox" bind:checked={zaznaczona} class={ZNACZNIK} aria-describedby={zaznaczona ? undefined : `${id}-brak`} />
		<span>
			<span class="block font-medium text-slate-900">{ZGODA_RODO_TYTUL}</span>
			<span class="mt-0.5 block text-sm text-slate-600">
				{ZGODA_RODO_TRESC}
				<a href={KLAUZULA_URL} target="_blank" rel="noopener noreferrer" class="font-semibold text-rose-700 underline underline-offset-2">Klauzula informacyjna (PDF)</a>
			</span>
		</span>
	</label>
	{#if !zaznaczona}
		<p id="{id}-brak" class="mt-2 flex items-start gap-2 text-sm font-semibold text-red-700" role="alert" data-testid="rodo-brak">
			<AlertTriangle size={18} class="mt-0.5 shrink-0" aria-hidden="true" />
			<span>{RODO_BRAK}</span>
		</p>
	{/if}
</div>
