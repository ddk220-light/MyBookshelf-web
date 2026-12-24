import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiscoveryService } from './discovery.js';
import { parseDiscovery } from './validation.js';
import { getAllLibraries } from '../services/directory.js';

const row = (id, extra = {}) => ({ id: `koha:${id}`, name: `Library ${id}`, platform: 'koha',
  catalogUrl: 'https://catalog.example.test/', country: 'IN', region: 'Assam', district: 'Bongaigaon', ...extra });

test('unsupported listings are excluded before filtering and pagination', () => {
  const entries = [row('unsupported', { platform: 'catalog', catalogUrl: null }), row('one'), row('two'), row('three')];
  const service = createDiscoveryService({ entries: () => entries });
  const first = service.search({ country: 'IN', region: 'Assam', district: 'Bongaigaon', limit: 2 });
  assert.equal(first.total, 3); assert.equal(first.nextOffset, 2);
  assert.deepEqual(first.libraries.map(l => l.id), ['koha:one', 'koha:three']);
  assert.equal(service.search({ offset: 2, limit: 2 }).nextOffset, null);
});
test('nearby excludes unreviewed points, bounds distance, and orders closest first', () => {
  const entries = [row('far', { lat: 26, lon: 91, nearbyEligible: true, addressScope: 'campus' }), row('near', { lat: 26.01, lon: 91, nearbyEligible: true, addressScope: 'campus' }),
    row('unknown', { lat: 26.02, lon: 91 }), row('outside', { lat: 12, lon: 80, nearbyEligible: true })];
  const page = createDiscoveryService({ entries: () => entries }).search({ lat: 26.01, lon: 91 });
  assert.deepEqual(page.libraries.map(l => l.id), ['koha:near', 'koha:far']);
  assert.equal(page.libraries[0].distanceKm, 0);
  assert.equal(page.libraries[0].distanceApproximate, true);
});
test('name search matches aliases and locality words in any order', () => {
  const service = createDiscoveryService({ entries: () => [row('one', { name: 'Université Library', searchAliases: ['ABC College'] })] });
  assert.equal(service.search({ query: 'Assam ABC' }).total, 1);
  assert.equal(service.search({ query: 'Universite' }).total, 1);
});
test('discovery validates coordinate pairs and pagination', () => {
  for (const invalid of [{ lat: 10 }, { lat: 91, lon: 80 }, { lat: '26', lon: 80 }, { offset: -1 }, { limit: 26 }]) assert.throws(() => parseDiscovery(invalid));
});
test('network methods admit unsampled members, while research-only listings stay out', () => {
  const entries = getAllLibraries();
  const kvs = entries.find(l => l.egranthalayaCluster === 'KVS3');
  assert.ok(kvs?.publicCatalogMethodValidated);
  // Method eligibility is about the whole directory; the hidden list is a separate step.
  const service = createDiscoveryService({ entries: getAllLibraries });
  assert.ok(service.search({ query: kvs.name }).libraries.some(l => l.id === kvs.id));
  assert.ok(service.search({ country: 'IN' }).total > 5000);
  assert.equal(entries.filter(l => l.egranthalayaCluster === 'UPSC').length, 0);
});
test('near me gives each library with its own point a distance, nearest first; unreviewed branch points never set the distance', () => {
  const us = (id, extra) => ({ id: `bc:${id}`, name: `Library ${id}`, platform: 'bc', slug: id, catalogUrl: `https://${id}.bibliocommons.com`, country: 'US', region: 'California', ...extra });
  const entries = [
    // A branch geocoded from its name into the city next door (as Hayward's "Main Library" is).
    us('hayward', { lat: 37.669, lon: -122.081, branches: [{ name: 'Main Library', lat: 37.7792, lon: -122.4158 }, { name: 'Weekes', lat: 37.64, lon: -122.08 }] }),
    us('sfpl', { lat: 37.779, lon: -122.416, branches: [{ name: 'MAIN', lat: 37.7792, lon: -122.4158 }, { name: 'Mission', lat: 37.7505, lon: -122.4185 }] }),
    // No point of its own: in range by a branch point, after the others and without a distance.
    us('nopoint', { branches: [{ name: 'Downtown', lat: 37.78, lon: -122.41 }] }),
  ];
  const page = createDiscoveryService({ entries: () => entries }).search({ lat: 37.7793, lon: -122.4193 });
  assert.deepEqual(page.libraries.map(l => [l.id, l.distanceKm, l.distanceApproximate]), [
    ['bc:sfpl', 0.3, true], ['bc:hayward', 32.2, true], ['bc:nopoint', undefined, undefined]]);
  const reviewed = createDiscoveryService({ entries: () => [us('sfpl', { lat: 37.779, lon: -122.416, branches: [{ name: 'Mission', lat: 37.7505, lon: -122.4185, locationReviewed: true }] })] })
    .search({ lat: 37.7505, lon: -122.4185 });
  assert.deepEqual([reviewed.libraries[0].distanceKm, reviewed.libraries[0].distanceApproximate], [0, false]);
});

test('fuzzy fallback recovers real-user library typos without matching unrelated gibberish', () => {
  const service = createDiscoveryService();
  // Real December typos from usage_events against the live listed directory:
  const anna = service.search({ query: 'anna centrary library' });
  assert.ok(anna.libraries.some(l => l.id === 'koha:anna-centenary-library'), 'anna centrary library');
  const maitland = service.search({ query: 'maitland peblic' });
  assert.ok(maitland.libraries.some(l => /maitland/i.test(l.name)), 'maitland peblic');
  const saurashtra = service.search({ query: 'saurasthra' });
  assert.ok(saurashtra.libraries.some(l => /saurashtra/i.test(l.name)), 'saurasthra');
  // Concatenated two-word typo ("moderdoon library" -> "Modern Doon Library"):
  const custom = createDiscoveryService({ entries: () => [row('doon', { name: 'Modern Doon Library', region: 'Uttarakhand', city: 'Dehradun' })] });
  assert.deepEqual(custom.search({ query: 'moderdoon library' }).libraries.map(l => l.id), ['koha:doon']);
  // Truly missing / nonsense queries still return 0 results:
  assert.equal(service.search({ query: 'asiatic society' }).total, 0);
  assert.equal(service.search({ query: 'qzxvbn wrrtplk' }).total, 0);
});

test('Indian PIN code and town prefix fall back to india-places.json area search', () => {
  const service = createDiscoveryService();
  const pin = service.search({ query: '600063' });
  assert.ok(pin.total > 0, '600063 PIN returns nearby libraries');
  assert.equal(pin.area?.postcode, '600063');
  const town = service.search({ query: 'aruppu' });
  assert.ok(town.total > 0, 'aruppu resolves to Aruppukkottai area');
  assert.match(town.area?.name || '', /aruppukkottai/i);
});

test('50-mile linked-first priority ranks linked nearby ahead of closer unlinked, and surfaces unlinked when no linked library is within 50 miles', async () => {
  const { stage3LibrarySizeAdjustment } = await import('../services/libraryIndex.js');
  assert.equal(stage3LibrarySizeAdjustment({}, 10), 0);

  const us = (id, extra) => ({
    id, name: id, country: 'US', region: 'TestState', catalogUrl: 'https://catalog.example.test/',
    nearbyEligible: true, addressScope: 'library', ...extra,
  });
  // Synthetic fixture: `unlinked-close` is 1 km away, `linked-within-50` is 30 km away, `linked-beyond-50` is 120 km away.
  const entries = [
    us('catalog:unlinked-close', { platform: 'catalog', lat: 40.005, lon: -74.0 }),
    us('bc:linked-within-50', { platform: 'bc', lat: 40.27, lon: -74.0 }),
    us('bc:linked-beyond-50', { platform: 'bc', lat: 41.08, lon: -74.0 }),
  ];
  const service = createDiscoveryService({ entries: () => entries });
  const near = service.search({ lat: 40.0, lon: -74.0, radiusKm: 150 });
  // Linked within 50mi (30km) comes FIRST, then unlinked close (0.6km), then linked beyond 50mi (120km) by distance!
  assert.deepEqual(near.libraries.map(l => l.id), ['bc:linked-within-50', 'catalog:unlinked-close', 'bc:linked-beyond-50']);

  // When NO linked library is within 50mi, unlinked close library shows at #1!
  const noLinkedNearby = createDiscoveryService({ entries: () => [entries[0], entries[2]] });
  const farOnly = noLinkedNearby.search({ lat: 40.0, lon: -74.0, radiusKm: 150 });
  assert.deepEqual(farOnly.libraries.map(l => l.id), ['catalog:unlinked-close', 'bc:linked-beyond-50']);
});

test('comprehensive finder recovers US ZIPs, acronyms, landmarks, aliases, and mid-typing typos', () => {
  const service = createDiscoveryService();
  assert.equal(service.search({ query: 'NYPL' }).libraries[0].id, 'vega:_itw_nypl');
  assert.equal(service.search({ query: 'NYPL' }).libraries[0].capabilities.publicAvailability, false);
  assert.equal(service.search({ query: 'Gandhi Smriti Library, LBSNAA' }).libraries[0].id, 'koha:lbsnaa-gandhi-smriti');
  assert.equal(service.search({ query: 'Gandhi Smriti Library, LBSNAA' }).libraries[0].capabilities.publicAvailability, false);
  assert.equal(service.search({ query: 'IITB' }).libraries[0].id, 'indcat:indcat-iitb-400076');
  assert.equal(service.search({ query: 'maitland peb' }).libraries[0].id, 'tlc:maitland');
  assert.equal(service.search({ query: 'gujarati vidhyao' }).libraries[0].id, 'indcat:indcat-gjvl-380014');
  assert.ok(service.search({ query: '07936' }).total >= 10, 'US ZIP 07936');
  assert.ok(service.search({ query: '90245' }).total >= 10, 'US ZIP 90245');
  assert.ok(service.search({ query: 'bryant park' }).total >= 10, 'Bryant Park landmark');
  assert.ok(service.search({ query: 'Bombay' }).total >= 10, 'Old city name Bombay -> Mumbai');
  assert.ok(service.search({ query: 'Madras' }).total >= 10, 'Old city name Madras -> Chennai');
});
