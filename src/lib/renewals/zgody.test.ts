import test from 'node:test';
import assert from 'node:assert/strict';
import { FORMULARZ_ZAKTUALIZOWANY, RODO_BRAK, WERSJA_RODO, ZGODA_RODO_TRESC, rodoZZadania, zgodaRodo } from './zgody.ts';

test('zgoda RODO z żądania: true — zgoda, brak pola — strona sprzed zmiany, inne wartości — brak zgody', () => {
	assert.equal(rodoZZadania({ rodo: true }), 'tak');
	assert.equal(rodoZZadania({}), 'stara_strona');
	assert.equal(rodoZZadania({ rodo: false }), 'nie');
	assert.equal(rodoZZadania({ rodo: 'true' }), 'nie');
	assert.equal(rodoZZadania({ rodo: null }), 'nie');
	assert.equal(rodoZZadania({ rodo_ankieta: true }, 'rodo_ankieta'), 'tak');
	assert.equal(rodoZZadania({ rodo: true }, 'rodo_ankieta'), 'stara_strona');
});

test('migawka zgody RODO: brzmienie i wersja; komunikat dla klienta mówi, że bez zgody nie zawrzemy polisy', () => {
	assert.deepEqual(zgodaRodo(), { zgoda: true, wersja: WERSJA_RODO, tresc: ZGODA_RODO_TRESC });
	assert.match(RODO_BRAK, /nie możemy zawrzeć polisy/);
	assert.match(FORMULARZ_ZAKTUALIZOWANY, /Odśwież stronę/);
});
