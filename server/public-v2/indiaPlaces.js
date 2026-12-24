import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { haversineKm } from '../services/directory.js';
import { canonicalDistrict, canonicalRegion, normalizePlaceName } from './geography.js';

const DATA_PATH = fileURLToPath(new URL('../data/india-places.json', import.meta.url));
export const indiaPlaceAttribution = { label: 'GeoNames', url: 'https://www.geonames.org/' };

// Loaded lazily so endpoints that never touch Indian place search (such as
// /holdings/check or /books/search) avoid parsing 5 MB JSON and hashing 20,609
// postcodes on every serverless cold start.
let rawIndex = null;
let placesState = null;
let postalLocalities = null;
const postcodeCache = new Map();

function loadIndex() {
  if (!rawIndex) rawIndex = JSON.parse(readFileSync(DATA_PATH, 'utf8'));
  return rawIndex;
}

function loadPlaces() {
  if (placesState) return placesState;
  const index = loadIndex();
  const places = index.places.map(row => Object.fromEntries(index.columns.map((key, i) => [key, row[i]])));
  const byId = new Map(places.map(place => [place.id, place]));
  const searchable = places.map(place => ({
    place,
    names: place.names.map(normalizePlaceName),
    admin: normalizePlaceName([place.district, place.region, 'India'].join(' ')),
  }));
  // Published city/district lookup for Indian libraries added or enriched in
  // india-library-regions.json after india-places.json was built (never from
  // library name). Only unambiguous matches are returned.
  const byCityRegion = new Map();
  const byCityDistrictRegion = new Map();
  const addMatch = (map, key, place) => {
    const existing = map.get(key);
    if (existing === undefined) map.set(key, place);
    else if (existing !== place) map.set(key, null);
  };
  for (const place of places) {
    const regionKey = normalizePlaceName(place.region);
    const districtKey = normalizePlaceName(place.district);
    for (const rawName of place.names) {
      const nameKey = normalizePlaceName(rawName);
      if (!nameKey || !regionKey) continue;
      addMatch(byCityRegion, `${nameKey}|${regionKey}`, place);
      if (districtKey) addMatch(byCityDistrictRegion, `${nameKey}|${districtKey}|${regionKey}`, place);
    }
  }
  placesState = { places, byId, searchable, byCityRegion, byCityDistrictRegion };
  return placesState;
}

function loadPostalLocalities() {
  if (postalLocalities) return postalLocalities;
  const index = loadIndex();
  const map = new Map();
  for (const binding of Object.values(index.libraries)) {
    if (!binding.placeId) continue;
    for (const code of binding.postcodes || []) {
      const key = code + ':' + normalizePlaceName(binding.region);
      if (!map.has(key)) map.set(key, new Set());
      map.get(key).add(binding.placeId);
    }
  }
  postalLocalities = map;
  return map;
}

function materializePostcode(row) {
  const [code, region, district, lat, lon, names] = row;
  const cacheKey = `${code}:${region}:${district}`;
  const cached = postcodeCache.get(cacheKey);
  if (cached) return cached;
  const id = `geonames:postcode:${code}:${createHash('sha256').update(region + ':' + district).digest('hex').slice(0, 12)}`;
  const place = { id, name: code, postcode: code, region, district, lat, lon, names, population: 0 };
  // Some postal downloads use district centroids. A unique locality corroborated by
  // published library addresses is a better area center, still never a destination point.
  const associated = loadPostalLocalities().get(code + ':' + normalizePlaceName(region));
  if (associated?.size === 1) {
    const locality = loadPlaces().byId.get([...associated][0]);
    if (locality) { place.lat = locality.lat; place.lon = locality.lon; place.locality = locality.name; }
  }
  postcodeCache.set(cacheKey, place);
  return place;
}

export function indiaPlaceById(id) {
  if (typeof id !== 'string' || !id) return null;
  if (id.startsWith('geonames:postcode:')) {
    const code = id.split(':')[2];
    if (!code) return null;
    for (const row of loadIndex().postcodes) {
      if (row[0] !== code) continue;
      const place = materializePostcode(row);
      if (place.id === id) return place;
    }
    return null;
  }
  return loadPlaces().byId.get(id) || null;
}

export function publicPlace(place) {
  return { id: place.id, label: [...new Set([place.name, place.locality, place.district, place.region, 'India'].filter(Boolean))].join(', '),
    name: place.name, lat: place.lat, lon: place.lon, country: 'IN', region: place.region, district: place.district,
    ...(place.regionId ? { regionId: place.regionId, districtId: place.districtId } : {}),
    ...(place.postcode ? { postcode: place.postcode } : {}), attribution: indiaPlaceAttribution };
}

export function searchIndiaPlaces(query, limit = 8) {
  const normalized = normalizePlaceName(query);
  if (/^\d{3,6}$/.test(normalized)) {
    const matches = [];
    for (const row of loadIndex().postcodes) {
      if (!row[0].startsWith(normalized)) continue;
      matches.push(publicPlace(materializePostcode(row)));
      if (matches.length >= limit) break;
    }
    return matches;
  }
  const words = normalized.split(' ');
  return loadPlaces().searchable.flatMap(({ place, names, admin }) => {
    if (!names.some(name => name.includes(words[0])) || !words.every(word => names.some(name => name.includes(word)) || admin.includes(word))) return [];
    return [{ place, score: names.includes(normalized) ? 3 : names.some(name => name.startsWith(normalized)) ? 2 : 1 }];
  }).sort((a, b) => b.score - a.score || b.place.population - a.place.population || a.place.id.localeCompare(b.place.id))
    .slice(0, limit).map(({ place }) => publicPlace(place));
}

export function nearestIndiaPlace(lat, lon) {
  if (lat < 5 || lat > 38 || lon < 67 || lon > 99) return null;
  let best = null, distance = Infinity;
  for (const place of loadPlaces().places) {
    const km = haversineKm(lat, lon, place.lat, place.lon);
    if (km < distance) { best = place; distance = km; }
  }
  return distance <= 100 ? best : null;
}

export function libraryArea(entry) {
  if (entry.country !== 'IN') return { city: entry.city, region: entry.region, district: entry.district };
  const binding = loadIndex().libraries[entry.id];
  return { city: binding?.city || entry.city, region: canonicalRegion(binding?.region || entry.region),
    district: canonicalDistrict(binding?.district || entry.district, binding?.region || entry.region), placeId: binding?.placeId };
}

const PIN_IN_TEXT = /\b([1-9]\d{5})\b/g;
const INDCAT_PIN = /_([1-9]\d{5})$/;
const inferredPlaceCache = new WeakMap();

function entryPostcodes(entry, binding) {
  const codes = new Set(binding?.postcodes || []);
  if (typeof entry.address === 'string') {
    for (const match of entry.address.matchAll(PIN_IN_TEXT)) codes.add(match[1]);
  }
  if (typeof entry.indcatInstitutionCode === 'string') {
    const match = INDCAT_PIN.exec(entry.indcatInstitutionCode);
    if (match) codes.add(match[1]);
  }
  return codes;
}

export function indiaLibraryPlace(entry) {
  if (!entry || entry.country !== 'IN') return null;
  const binding = loadIndex().libraries[entry.id];
  if (binding?.placeId) return loadPlaces().byId.get(binding.placeId) || null;
  // Entries explicitly bound as district-only keep their district semantics.
  if (binding?.basis === 'published_district') return null;
  if (inferredPlaceCache.has(entry)) return inferredPlaceCache.get(entry);
  let resolved = null;
  const city = entry.city && typeof entry.city === 'string' ? normalizePlaceName(entry.city) : '';
  const region = canonicalRegion(entry.region);
  const regionKey = region ? normalizePlaceName(region) : '';
  if (city && regionKey) {
    const state = loadPlaces();
    const district = canonicalDistrict(entry.district, region);
    const districtKey = district ? normalizePlaceName(district) : '';
    resolved = (districtKey ? state.byCityDistrictRegion.get(`${city}|${districtKey}|${regionKey}`) : null)
      || state.byCityRegion.get(`${city}|${regionKey}`) || null;
  }
  inferredPlaceCache.set(entry, resolved);
  return resolved;
}

export function libraryMatchesPostcode(entry, place) {
  if (!place?.postcode || entry?.country !== 'IN') return false;
  const binding = loadIndex().libraries[entry.id];
  const region = canonicalRegion(binding?.region || entry.region);
  if (!region || normalizePlaceName(region) !== normalizePlaceName(place.region)) return false;
  return entryPostcodes(entry, binding).has(place.postcode);
}
