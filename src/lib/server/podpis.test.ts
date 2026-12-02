import test from 'node:test';
import assert from 'node:assert/strict';
import { kanon, skrotAnkiety, skrotApk, skrotDla, skrotWniosku, sprawdzPodpisAnkiety, trescAnkiety } from './podpis.ts';
import { WIERSZ_APK, WIERSZ_APK_BEZ_ZGOD, WIERSZ_APK_ODMOWA, WIERSZ_WNIOSKU, WIERSZ_WNIOSKU_BEZ_ZMIAN } from './podpis.fixtures.ts';
import { migawkaZgod, zgodaRodo } from '../renewals/zgody.ts';
import { odciskAnkiety, PODPIS_ANKIETY_WYBOR, PODPIS_BRAK_ANKIETY } from '../renewals/podpis.ts';

// Skróty „golden”: wartości policzone kodem sprzed podpisu ankiety i zgody RODO. Panel CRM liczy skrót
// z bieżącego wiersza i porównuje z zapisanym przy podpisie — każda zmiana treści skrótu dla starych wierszy
// przestawiłaby wszystkie historyczne podpisy na „treść zmieniona po podpisie”.
const w = (x: unknown) => x as never;

test('skrót APK starych wierszy się nie zmienia (APK, odmowa, bez zgód)', async () => {
	assert.equal(await skrotApk(w(WIERSZ_APK)), '72767ce904abbcc6d83476a58be5a17c4a62807c083bf1d161198387a86c00a3');
	assert.equal(await skrotApk(w(WIERSZ_APK_ODMOWA)), 'a95758766d47eeb64677167a2f64a8cbb5b8ddbddef434819129159c9db863ed');
	assert.equal(await skrotApk(w(WIERSZ_APK_BEZ_ZGOD)), '86bf3634ee4e18464d2557e3c2df16ada79db820a228e9239eae067ca8264a2d');
});

test('skrót wniosku starych wierszy się nie zmienia (z ankietą i bez zmian)', async () => {
	assert.equal(await skrotWniosku(w(WIERSZ_WNIOSKU)), 'ebc1b98bf247c85f9b1f6e6ee38fda01a2c8a69303c1d2b987739fe3a7ae0baa');
	assert.equal(await skrotWniosku(w(WIERSZ_WNIOSKU_BEZ_ZMIAN)), '9eeb51c0f4a53055768e541039d102c8fa66576ba584c0a417be0c385db592d1');
});

test('kanon: kolejność kluczy i pola undefined nie zmieniają treści', () => {
	assert.equal(kanon({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: undefined } }), kanon({ a: { d: [1, { x: 1, y: 2 }] }, b: 1 }));
});

// ---------- Podpis pod ankietą ERGO Hestia ----------

const zPodpisem = (zmiany: Record<string, unknown> = {}) =>
	({
		...WIERSZ_WNIOSKU,
		program: 'Program Ubezpieczenia OC nr WA50/003353/24/A',
		ankieta: { ...WIERSZ_WNIOSKU.ankieta, oswiadczenie_tresc: 'Oświadczam…', zgoda_rodo: zgodaRodo() },
		...zmiany
	}) as never;

test('skrót ankiety: ta sama treść z innym porządkiem kluczy i rozmiarem jako tekst daje ten sam skrót', async () => {
	const a = zPodpisem();
	const b = JSON.parse(JSON.stringify(a));
	b.ankieta = Object.fromEntries(Object.entries(b.ankieta).reverse());
	b.zalaczniki = b.zalaczniki.map((z: Record<string, unknown>) => ({ ...z, rozmiar: String(z.rozmiar) }));
	assert.equal(await skrotAnkiety(a), await skrotAnkiety(b as never));
});

test('skrót ankiety zależy od odpowiedzi, osób, zabiegów, dokumentów ankiety i zgody RODO — nie od pliku „inny”', async () => {
	const baza = await skrotAnkiety(zPodpisem());
	const w = WIERSZ_WNIOSKU as unknown as { ankieta: Record<string, unknown>; zalaczniki: Record<string, unknown>[]; wniosek: { zmiany: Record<string, unknown> } };
	assert.notEqual(await skrotAnkiety(zPodpisem({ ankieta: { ...w.ankieta, szkodowosc: 'jedna szkoda w 2024' } })), baza);
	assert.notEqual(await skrotAnkiety(zPodpisem({ zalaczniki: w.zalaczniki.filter((z) => z.typ !== 'dyplom') })), baza);
	assert.notEqual(
		await skrotAnkiety(zPodpisem({ wniosek: { ...w.wniosek, zmiany: { ...w.wniosek.zmiany, zabiegi_ankieta: ['Zabiegi laserowe'] } } })),
		baza
	);
	assert.notEqual(await skrotAnkiety(zPodpisem({ ankieta: { ...w.ankieta } })), baza, 'bez migawki RODO i oświadczenia to inna treść');
	const inny = { id: 'z9', path: 't/r/z9.pdf', typ: 'inny', nazwa: 'inny.pdf', rozmiar: 1, mime: 'application/pdf', osoba: null, osoba_nazwa: null, zabieg: null, at: '' };
	assert.equal(await skrotAnkiety(zPodpisem({ zalaczniki: [...w.zalaczniki, inny] })), baza);
});

test('skrót ankiety jest inny niż skrót wniosku, a skrotDla rozdziela zakresy', async () => {
	const r = zPodpisem();
	assert.notEqual(await skrotAnkiety(r), await skrotDla('wniosek', r));
	assert.equal(await skrotDla('ankieta', r), await skrotAnkiety(r));
	assert.equal(await skrotDla('apk', WIERSZ_APK as never), await skrotApk(WIERSZ_APK as never));
	assert.match(trescAnkiety(r), /"zakres":"ankieta"/);
});

test('APK ze zgodą RODO: migawka zgód z RODO zmienia treść APK, bez RODO zostaje jak dawniej', async () => {
	const at = WIERSZ_APK.zgody.at;
	const stara = migawkaZgod({ email: true, sms: false }, at);
	assert.equal('rodo' in stara, false);
	const zRodo = migawkaZgod({ email: true, sms: false }, at, true);
	assert.deepEqual(zRodo.rodo, zgodaRodo());
	assert.notEqual(await skrotApk({ ...WIERSZ_APK, zgody: zRodo } as never), await skrotApk({ ...WIERSZ_APK, zgody: stara } as never));
});

test('wybór podpisu pod ankietą: ten sam co pod APK, brak wyboru, własny bez podpisu, własny poprawny', async () => {
	assert.deepEqual(await sprawdzPodpisAnkiety({ zrodlo: 'apk' }), { ok: true, wybor: { zrodlo: 'apk' } });
	assert.deepEqual(await sprawdzPodpisAnkiety(null), { ok: false, blad: PODPIS_ANKIETY_WYBOR });
	assert.deepEqual(await sprawdzPodpisAnkiety({ zrodlo: 'cos' }), { ok: false, blad: PODPIS_ANKIETY_WYBOR });
	assert.deepEqual(await sprawdzPodpisAnkiety({ zrodlo: 'wlasny' }), { ok: false, blad: PODPIS_BRAK_ANKIETY });

	// PNG 1000×400: sygnatura i blok IHDR (serwer czyta tylko nagłówek), kreska przez pół pola.
	const png = new Uint8Array(33);
	png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
	new DataView(png.buffer).setUint32(16, 1000);
	new DataView(png.buffer).setUint32(20, 400);
	const b64 = btoa(String.fromCharCode(...png));
	const punkty = [Array.from({ length: 20 }, (_, i) => [0.1 + i * 0.03, 0.5, i * 10, 0.5])];
	const w = await sprawdzPodpisAnkiety({ zrodlo: 'wlasny', podpis: { png: `data:image/png;base64,${b64}`, punkty, proporcje: 2.5 } });
	assert.equal(w.ok, true);
	if (w.ok && w.wybor.zrodlo === 'wlasny') {
		assert.equal(w.wybor.podpis.pngBase64, b64);
		assert.match(w.wybor.podpis.skrotPodpisu, /^[0-9a-f]{64}$/);
	}
});

test('odcisk ankiety w przeglądarce: oświadczenie i kolejność kluczy bez znaczenia, zmiana odpowiedzi lub dokumentu — nowy odcisk', () => {
	const baza = {
		ankieta: { ubezpieczony: 'A', szkodowosc: 'brak', oswiadczenie: true },
		zabiegi: ['Zabiegi laserowe'],
		wykonawcy: [{ id: 'w1', imie_nazwisko: 'Anna Nowak ', zabiegi: ['Zabiegi laserowe'] }],
		zalaczniki: [{ id: 'z1' }]
	};
	const o = odciskAnkiety(baza);
	assert.equal(odciskAnkiety({ ...baza, ankieta: { oswiadczenie: false, szkodowosc: 'brak', ubezpieczony: 'A' } }), o);
	assert.notEqual(odciskAnkiety({ ...baza, ankieta: { ...baza.ankieta, szkodowosc: 'szkoda' } }), o);
	assert.notEqual(odciskAnkiety({ ...baza, zalaczniki: [] }), o);
	assert.notEqual(odciskAnkiety({ ...baza, wykonawcy: [{ ...baza.wykonawcy[0], imie_nazwisko: 'Ewa' }] }), o);
});
