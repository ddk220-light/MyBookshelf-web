import test from 'node:test';
import assert from 'node:assert/strict';
import discovered from '../data/discovered-catalogs.json' with { type: 'json' };
import { getAllLibraries, getDiscoverableLibraries, getLibraryById, getListedLibraries } from '../services/directory.js';
import { getProvider } from '../services/providers/index.js';
import { createPublicDirectoryService } from './directory.js';
import { createDiscoveryService } from './discovery.js';
import { catalogHandoffFor } from './catalog-handoff.js';

test('every imported inline library has search, durable reopening, and availability methods', () => {
  const directory = createPublicDirectoryService({ respectOfferStatus: false });
  for (const r of discovered.libraries) {
    const entry = getLibraryById(r.directoryId), dto = directory.resolve(r.directoryId), provider = getProvider(entry);
    assert.ok(dto.capabilities.catalogLink, r.directoryId);
    assert.equal('alternateCatalogs' in dto, false);
    assert.equal('baseUrl' in dto, false);
    if (r.publicCatalogSearch.mode === 'inline') {
      assert.ok(dto.capabilities.publicAvailability, r.directoryId);
      const requiredMethods = r.platform === 'libsys'
        ? ['search', 'checkAvailability']
        : ['searchCatalog', 'resolveCatalogRecord', 'checkAvailability'];
      for (const method of requiredMethods) assert.equal(typeof provider?.[method], 'function', r.directoryId + ' ' + method);
    } else {
      assert.equal(provider, null);
      assert.equal(dto.capabilities.publicAvailability, false);
    }
  }
  // Only the 4,147 Indian libraries on the allowlist (server/data/india-catalogs-listed.json)
  // are offered: 1,041 with a verified book and 3,106 e-Granthalaya audit-found
  // (LBSNAA was removed by hand on 19 November 2026: robots.txt; tamilnadu-tkgacm added 12 December 2026;
  // 8 libraries added via the 13 December 2026 >=5-of-25 gate: 5 Koha, 3 LibSys 10).
  // The finder counts all 6,704 Indian entries (after NIT Trichy and IIM Tiruchirappalli became validated LibSys 10 entries).
  // Listed-only discovery preserves exact allowlist counts (4,147 IN + 795 US + 153 other = 5,095),
  // while default comprehensive discovery surfaces all unique discoverable libraries (8,098).
  const listedDiscovery = createDiscoveryService({ entries: getListedLibraries });
  assert.equal(listedDiscovery.search({ country: 'IN' }).total, 4147);
  assert.equal(listedDiscovery.search({ country: 'US' }).total, 212 + 37 + 7 + 15 + 141 + 322 + 10 + 51);
  assert.equal(listedDiscovery.search({}).total, 7089 + 51 + 52 + 532 + 331 + 10 + 51 - 6704 + 4147 - 17 - 167 - 280);
  assert.equal(createDiscoveryService().search({}).total, getDiscoverableLibraries().length);
  assert.equal(createDiscoveryService({ entries: getAllLibraries }).search({}).total, 7089 + 51 + 52 + 532 + 331 + 10 + 51);
  assert.equal(new Set(getAllLibraries().map(r => r.id)).size, getAllLibraries().length);
});

test('duplicate identities resolve to one saved library while known alternate routes retain original IDs', () => {
  assert.equal(getLibraryById('libman:781'), getLibraryById('libman:389'));
  assert.equal(getLibraryById('libman:660'), getLibraryById('libman:530'));
  const ignou = getLibraryById('koha:ignou-ldd');
  assert.equal(ignou.id, 'indcat:indcat-ignu-110068');
  assert.ok(ignou.alternateCatalogs.some(route => route.academicCatalogId === undefined && route.kohaBranchCode === 'LDD'));
});

test('catalog handoff preserves selected VuFind and Koha scopes, including alternate providers', () => {
  const book = { isbn13: '9788173711466', title: 'Wings of Fire' };
  for (const entry of getAllLibraries().filter(r => r.platform === 'vufind' || r.alternateCatalogs?.some(a => a.platform === 'vufind' && a.preferForLookup))) {
    const route = entry.alternateCatalogs?.find(a => a.preferForLookup) || entry;
    if (route.platform !== 'vufind') continue;
    const handoff = catalogHandoffFor({ entry, book }), url = new URL(handoff.catalogUrl);
    assert.equal(url.searchParams.get('lookfor'), book.isbn13);
    assert.ok(url.searchParams.getAll('filter[]').includes(`institution:"${route.vufindInstitution}"`));
    if (route.vufindBuilding) assert.ok(url.searchParams.getAll('filter[]').includes(`building:"${route.vufindBuilding}"`));
  }
  const handoff = catalogHandoffFor({ entry: getLibraryById('koha:ignou-ldd'), book });
  assert.equal(new URL(handoff.catalogUrl).searchParams.get('limit'), 'branch:LDD');
  const goa = catalogHandoffFor({ entry: getLibraryById('koha:goa-dhe-gcc'), book });
  assert.equal(new URL(goa.catalogUrl).searchParams.has('limit'), false);
});
