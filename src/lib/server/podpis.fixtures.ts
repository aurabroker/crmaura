// Realistyczne wiersze crm_renewals do testów skrótów podpisów (podpis.test.ts).
// Kształt jak z bazy: jsonb (apk, zgody, wniosek, ankieta, zalaczniki) i liczby z numeric jako tekst.

export const WIERSZ_APK = {
	id: '6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f',
	klient_nazwa: 'Gabinet Kosmetologii Anna Nowak',
	nr_polisy: '472000123456',
	apk: {
		rodzaje: ['kosmetyczny'],
		osoby: '2-5',
		ochrona_prawna: 'tak',
		szkolenia: 'tak',
		inne_ubezpieczenia: ['brak'],
		uwagi: 'Gabinet na parterze',
		oswiadczenie: true
	},
	apk_odmowa: false,
	zgody: {
		email: true,
		sms: false,
		wersja: '2026-10',
		teksty: { email: 'Treść zgody e-mail', sms: 'Treść zgody SMS' },
		at: '2026-11-20T10:15:00.000Z'
	}
} as const;

export const WIERSZ_APK_ODMOWA = {
	...WIERSZ_APK,
	apk: null,
	apk_odmowa: true
} as const;

// Sprzed zgód marketingowych (zgody: null).
export const WIERSZ_APK_BEZ_ZGOD = { ...WIERSZ_APK, zgody: null } as const;

export const ANKIETA = {
	ubezpieczajacy: 'Gabinet Kosmetologii Anna Nowak',
	ubezpieczony: 'Gabinet Kosmetologii Anna Nowak',
	data_rozpoczecia: '2019-03-01',
	liczba_zatrudnionych: '3',
	nip: '5260250274',
	regon: '',
	szkodowosc: 'brak',
	inne_zabiegi: '',
	jak_dlugo: 'od 2021 r.',
	zgoda_klientow: 'tak',
	osoby: [{ imie_nazwisko: 'Anna Nowak', kwalifikacje: 'Kosmetologia, WUM 2015', doswiadczenie: '5 lat' }],
	oswiadczenie: true
} as const;

export const WIERSZ_WNIOSKU = {
	id: WIERSZ_APK.id,
	klient_nazwa: WIERSZ_APK.klient_nazwa,
	nr_polisy: WIERSZ_APK.nr_polisy,
	decyzja: 'zmiany',
	wniosek: {
		decyzja: 'zmiany',
		zmiany: {
			wyzsza_suma: null,
			ochrona_prawna: false,
			adres: null,
			nowe_zabiegi: [],
			zabiegi_ankieta: ['Zabiegi z użyciem toksyny botulinowej'],
			inne: '',
			rodzaje: [],
			osoby: null,
			zmiana_dzialalnosci: false,
			wykonawcy: [{ id: 'w1', imie_nazwisko: 'Anna Nowak', zabiegi: ['Zabiegi z użyciem toksyny botulinowej'] }]
		},
		nie_powod: '',
		potwierdzenie_nie: false
	},
	ankieta: ANKIETA,
	zalaczniki: [
		{ id: 'z1', path: 't/r/z1-dyplom.pdf', typ: 'dyplom', nazwa: 'dyplom.pdf', rozmiar: '204800', mime: 'application/pdf', osoba: 'w1', osoba_nazwa: 'Anna Nowak', zabieg: null, at: '2026-11-20T10:20:00.000Z' },
		{ id: 'z2', path: 't/r/z2-cert.jpg', typ: 'certyfikat', nazwa: 'cert.jpg', rozmiar: 512000, mime: 'image/jpeg', osoba: 'w1', osoba_nazwa: 'Anna Nowak', zabieg: 'Zabiegi z użyciem toksyny botulinowej', at: '2026-11-20T10:21:00.000Z' },
		{ id: 'z3', path: 't/r/z3-zgoda.pdf', typ: 'zgoda', nazwa: 'wzor-zgody.pdf', rozmiar: 10240, mime: 'application/pdf', osoba: null, osoba_nazwa: null, zabieg: null, at: '2026-11-20T10:22:00.000Z' }
	],
	skladka_nowa: null
} as const;

// Odnowienie bez zmian: bez ankiety i załączników, składka z numeric jako tekst.
export const WIERSZ_WNIOSKU_BEZ_ZMIAN = {
	...WIERSZ_WNIOSKU,
	decyzja: 'bez_zmian',
	wniosek: { decyzja: 'bez_zmian', zmiany: null, nie_powod: '', potwierdzenie_nie: false },
	ankieta: null,
	zalaczniki: [],
	skladka_nowa: '590.00'
} as const;
