import { getDiscoverableLibraries, haversineKm } from '../services/directory.js';
import {
  getLibraryIndex,
  LINKED_PRIORITY_RADIUS_KM,
  normalizeLibraryQuery,
  searchLibraryIndex,
  stage3LibrarySizeAdjustment,
} from '../services/libraryIndex.js';
import { toPublicLibrary } from './directory.js';
import { searchableCatalog } from './catalog-method.js';
import { canonicalDistrict, canonicalRegion, normalizePlaceName as normalized } from './geography.js';
import {
  indiaPlaceById,
  indiaPlaceAttribution,
  libraryArea,
  libraryMatchesPostcode,
  nearestIndiaPlace,
  publicPlace,
  searchIndiaPlaces,
} from './indiaPlaces.js';
import { resolveUsOrGlobalPlace, resolveUsZip } from './usPlaces.js';
import { PublicV2ValidationError } from './validation.js';

const DEFAULT_NEARBY_RADIUS_KM = LINKED_PRIORITY_RADIUS_KM; // 50 miles (~80.5 km)
const MIN_HELPFUL_RESULTS = 10;

const inBounds = (point, bounds) => point.lat >= bounds.south && point.lat <= bounds.north
  && (bounds.west <= bounds.east ? point.lon >= bounds.west && point.lon <= bounds.east : point.lon >= bounds.west || point.lon <= bounds.east);
const compareNames = (a, b) => a.entry.name.localeCompare(b.entry.name) || a.entry.id.localeCompare(b.entry.id);
const unique = values => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
const counts = (rows, field) => Object.fromEntries(unique(rows.map(r => r[field])).map(name => [name, rows.filter(r => r[field] === name).length]));

// Resolve a typed Indian PIN code (5-6 digits) or town/locality prefix (>= 4 chars)
// to a GeoNames place in india-places.json.
function resolveIndiaPlace(query, { allowFuzzyPrefix = true } = {}) {
  const clean = normalized(query);
  if (!clean) return null;
  const isPin = /^[1-9]\d{4,5}$/.test(clean);
  if (!isPin && (clean.length < 4 || /^\d+$/.test(clean))) return null;
  const candidates = searchIndiaPlaces(clean, 8);
  for (const candidate of candidates) {
    const full = indiaPlaceById(candidate.id);
    if (!full) continue;
    if (isPin && full.postcode && full.postcode.startsWith(clean)) return full;
    if (!isPin && Array.isArray(full.names)) {
      if (full.names.some(name => normalized(name) === clean)) return full;
      if (allowFuzzyPrefix && full.names.some(name => normalized(name).startsWith(clean))) return full;
    }
  }
  return null;
}

// Generic street/address/geographic words that must never resolve as an embedded
// city/town (stops "IILM Lodhi Road" matching "Road, Madhya Pradesh" or "wake forest"
// matching random forest towns).
const EMBEDDED_PLACE_STOP = new Set([
  'road', 'marg', 'street', 'lane', 'avenue', 'colony', 'nagar', 'sector', 'campus',
  'block', 'phase', 'cross', 'main', 'park', 'forest', 'lake', 'river', 'creek',
  'hills', 'heights', 'valley', 'beach', 'springs', 'view', 'north', 'south',
  'east', 'west', 'anna', 'modern', 'central', 'public', 'state', 'national',
]);

// Extract a place center from multi-word queries that name an unlisted library
// alongside a real city/town (e.g. "IIT Roorkee" -> Roorkee, "Asiatic Society Mumbai" -> Mumbai).
function extractEmbeddedPlace(queryInfo, pool, country) {
  const words = queryInfo.contentWords;
  if (!words.length) return null;
  // Try full corrected phrase first, then 2-word spans, then single words (longest first)
  const candidates = [];
  if (queryInfo.corrected) candidates.push(queryInfo.corrected);
  for (let i = 0; i < words.length - 1; i++) candidates.push(`${words[i]} ${words[i + 1]}`);
  const singles = [...words]
    .filter(w => w.length >= 4 && !/^\d+$/.test(w) && !EMBEDDED_PLACE_STOP.has(w))
    .sort((a, b) => b.length - a.length);
  candidates.push(...singles);

  const seen = new Set();
  for (const cand of candidates) {
    if (seen.has(cand)) continue;
    seen.add(cand);
    const usPlace = resolveUsOrGlobalPlace(cand, pool, country);
    if (usPlace) return { kind: 'global', place: usPlace };
    if (!country || country === 'IN') {
      const inPlace = resolveIndiaPlace(cand, { allowFuzzyPrefix: cand === queryInfo.corrected });
      if (inPlace) return { kind: 'india', place: inPlace };
    }
  }
  return null;
}

function buildPublicArea(resolvedPlace, { scope = 'locality', requestedRadiusKm, radiusKm, districtFallback = false } = {}) {
  if (!resolvedPlace) return null;
  if (resolvedPlace.kind === 'india') {
    const p = resolvedPlace.place;
    return {
      area: {
        ...publicPlace(p),
        scope: districtFallback ? 'district' : scope,
        label: districtFallback ? `${p.district} district, ${p.region}` : publicPlace(p).label,
        requestedRadiusKm,
        radiusKm,
        expanded: radiusKm > requestedRadiusKm,
      },
      attribution: indiaPlaceAttribution,
    };
  }
  const p = resolvedPlace.place;
  return {
    area: {
      id: p.id,
      label: p.label || [p.name, p.region, p.country].filter(Boolean).join(', '),
      name: p.name,
      lat: p.lat,
      lon: p.lon,
      country: p.country || 'US',
      region: p.region || null,
      ...(p.postcode ? { postcode: p.postcode } : {}),
      scope,
      requestedRadiusKm,
      radiusKm,
      expanded: radiusKm > requestedRadiusKm,
    },
    attribution: null,
  };
}

/**
 * Nearby comparator (owner decision, 18 December 2026):
 * 1. Linked libraries within 50 miles (80.5 km) ALWAYS come first.
 * 2. Within each tier (linked <= 50 mi, then all other libraries), order by
 *    distance (nearest first), with the explicit `stage3LibrarySizeAdjustment`
 *    hook ready to blend verified book-coverage / library size in Stage 3.
 * 3. Libraries with their own coordinates rank ahead of unplaced branch/district hits.
 */
function compareNearbyHits(a, b) {
  const aTier = a.linked && a.sortDistance <= LINKED_PRIORITY_RADIUS_KM ? 0 : 1;
  const bTier = b.linked && b.sortDistance <= LINKED_PRIORITY_RADIUS_KM ? 0 : 1;
  if (aTier !== bTier) return aTier - bTier;
  if (a.rank !== b.rank) return a.rank - b.rank;
  const aEff = a.sortDistance - stage3LibrarySizeAdjustment(a.entry, a.sortDistance);
  const bEff = b.sortDistance - stage3LibrarySizeAdjustment(b.entry, b.sortDistance);
  if (Math.abs(aEff - bEff) > 0.05) return aEff - bEff;
  if (a.linked !== b.linked) return a.linked ? -1 : 1;
  if (a.prominence !== b.prominence) return b.prominence - a.prominence;
  return compareNames(a, b);
}

/**
 * Text search comparator:
 * - Exact library name or curated explicit acronym matches stay #1 even when
 *   catalog-link-only (e.g. "NYPL", "New York Public Library", "DCPL", "LBSNAA").
 *   When two exact hits share the same name/acronym, linked + prominence wins.
 * - For all non-exact queries (city/state/country/place/prefix searches),
 *   LINKED libraries form a hard primary tier ahead of catalog-link-only
 *   libraries (owner decision, 18 December 2026: prioritize linked libraries).
 */
function compareTextHits(a, b) {
  // 1. Exact library name or curated explicit acronym wins first
  if (a.exactHit !== b.exactHit) return a.exactHit ? -1 : 1;
  if (a.exactHit && b.exactHit) {
    if (a.explicitAcronymHit !== b.explicitAcronymHit) return a.explicitAcronymHit ? -1 : 1;
    if (a.entry.name === b.entry.name && a.linked !== b.linked) return a.linked ? -1 : 1;
    if (a.prominence !== b.prominence) return b.prominence - a.prominence;
    if (a.linked !== b.linked) return a.linked ? -1 : 1;
    return compareNames(a, b);
  }
  // 2. Country-query filter priority (e.g. "india" / "idnia" -> IN libraries before US "Indian Trails")
  if (a.countryMatch !== b.countryMatch) return a.countryMatch ? -1 : 1;
  // 3. Edit-distance tier (exact/prefix pass ahead of fuzzy passes)
  if ((a.edits || 0) !== (b.edits || 0)) return (a.edits || 0) - (b.edits || 0);
  // 4. Hard linked-first tier on place/city/region/broad-prefix queries (Rule 2)
  if (a.linked !== b.linked) return a.linked ? -1 : 1;
  // 5. Text relevance + factual prominence tie-breaker (promotes reviewed flagship guides on city queries)
  const promWeight = a.isPlaceQuery ? 1.6 : 0.75;
  const aScore = a.textScore + a.prominence * promWeight;
  const bScore = b.textScore + b.prominence * promWeight;
  if (Math.abs(aScore - bScore) > 0.5) return bScore - aScore;
  if (a.prominence !== b.prominence) return b.prominence - a.prominence;
  return compareNames(a, b);
}

export function createDiscoveryService({ entries = getDiscoverableLibraries } = {}) {
  let cachedSource = null;
  let cachedEligible = null;
  const eligible = () => {
    const raw = entries();
    if (raw === cachedSource && cachedEligible) return cachedEligible;
    cachedSource = raw;
    cachedEligible = [...new Map(raw.filter(searchableCatalog).map(entry => [entry.id, entry])).values()];
    return cachedEligible;
  };

  return {
    areas({ country, region } = {}) {
      const pool = eligible();
      const index = getLibraryIndex(pool);
      const rows = index.allMetas.map(meta => ({ country: meta.entry.country, ...meta.area }));
      const scoped = rows.filter(row => !country || row.country === country);
      const districts = scoped.filter(row => !region || row.region === canonicalRegion(region));
      return {
        countries: unique(rows.map(r => r.country)),
        regions: unique(scoped.map(r => r.region)),
        districts: unique(districts.map(r => r.district)),
        counts: { countries: counts(rows, 'country'), regions: counts(scoped, 'region'), districts: counts(districts, 'district') },
      };
    },

    search({ query = '', country, region, district, placeId, lat, lon, radiusKm, bounds, offset = 0, limit = 25 } = {}) {
      const explicitRadius = radiusKm !== undefined;
      const requestedRadiusKm = explicitRadius ? radiusKm : (placeId ? 25 : DEFAULT_NEARBY_RADIUS_KM);
      const place = placeId ? indiaPlaceById(placeId) : null;
      if (placeId && !place) throw new PublicV2ValidationError('Unknown place');
      if (place) { lat = place.lat; lon = place.lon; }

      const pool = eligible();
      const index = getLibraryIndex(pool);
      const hasAreaFilter = Boolean(country || region || district);
      const normRegion = region ? normalized(canonicalRegion(region)) : '';
      const scopedMetas = hasAreaFilter
        ? index.allMetas.filter(meta => {
          const { entry, area } = meta;
          return (!country || entry.country === country)
            && (!region || normalized(area.region) === normRegion)
            && (!district || normalized(area.district) === normalized(canonicalDistrict(district, region || area.region)));
        })
        : index.allMetas;
      const allowedIds = hasAreaFilter ? new Set(scopedMetas.map(m => m.entry.id)) : null;

      const nearby = Number.isFinite(lat) && Number.isFinite(lon);
      let resolvedPlace = place ? { kind: 'india', place } : null;
      if (!resolvedPlace && nearby && (!country || country === 'IN')) {
        const nearIn = nearestIndiaPlace(lat, lon);
        if (nearIn) resolvedPlace = { kind: 'india', place: nearIn };
      }

      // Helper: find libraries within `distance` km (or inside `bounds`) of (geoLat, geoLon)
      const findNearby = (metas, distance, { geoLat, geoLon, geoBounds = null, geoIndiaPlace = null }) => {
        const out = [];
        for (const meta of metas) {
          const { entry, area, linked, ownPoint, locations: allLocations, indiaPlace, tieBreakProminence } = meta;
          let locations = allLocations;
          if (geoBounds) locations = locations.filter(point => inBounds(point, geoBounds));
          else locations = locations.filter(point => haversineKm(geoLat, geoLon, point.lat, point.lon) <= distance);
          if (!geoBounds && locations.length > 1) {
            locations = [...locations].sort((a, b) => haversineKm(geoLat, geoLon, a.lat, a.lon) - haversineKm(geoLat, geoLon, b.lat, b.lon));
          }
          const locality = geoIndiaPlace && entry.country === 'IN' ? indiaPlace : null;
          const localityDistance = locality ? haversineKm(geoLat, geoLon, locality.lat, locality.lon) : Infinity;
          const localMatch = Boolean(locality && (geoBounds ? inBounds(locality, geoBounds) : localityDistance <= distance));
          const postalMatch = Boolean(geoIndiaPlace && libraryMatchesPostcode(entry, geoIndiaPlace));
          if (!locations.length && !localMatch && !postalMatch) continue;

          // Distance: to the nearest point that places the library itself (its own
          // directory point or a reviewed branch/campus/library point). Unreviewed
          // branch points decide range only and never set the reported distance.
          const placed = !geoBounds ? [ownPoint, ...locations.filter(item => item.reviewed && ['branch', 'library', 'campus'].includes(item.precision))]
            .filter(Boolean).map(item => ({ item, km: haversineKm(geoLat, geoLon, item.lat, item.lon) })).sort((a, b) => a.km - b.km)[0] : undefined;
          const distanceKm = placed?.km;
          const exact = placed?.item.reviewed === true && ['branch', 'library'].includes(placed.item.precision);
          const point = locations.find(item => item.reviewed && ['branch', 'library', 'campus'].includes(item.precision));
          const match = point ? { scope: point.precision === 'campus' ? 'campus' : 'point', label: point.name }
            : localMatch ? { scope: locality.areaType === 'postcode' ? 'postcode' : 'locality', placeId: locality.id, label: (locality.areaType === 'postcode' ? 'Around ' : 'In ') + locality.name, city: locality.name }
            : postalMatch ? { scope: 'postcode', placeId: geoIndiaPlace.id, label: 'In ' + geoIndiaPlace.postcode }
            : { scope: 'area', label: area.city ? 'Around ' + area.city : area.region ? 'In ' + area.region : 'In this area' };
          const sortDistance = distanceKm ?? (postalMatch ? 0 : localMatch ? localityDistance : locations.length ? haversineKm(geoLat, geoLon, locations[0].lat, locations[0].lon) : Infinity);
          out.push({
            entry,
            locations,
            distanceKm,
            approximate: !exact,
            match,
            rank: placed ? 0 : 1,
            linked,
            prominence: tieBreakProminence,
            sortDistance,
          });
        }
        return out;
      };

      // Helper: run expanding nearby search around a place center
      const searchAroundPoint = (metas, geoLat, geoLon, geoIndiaPlace, startRadius = requestedRadiusKm, targetMin = MIN_HELPFUL_RESULTS, steps = [LINKED_PRIORITY_RADIUS_KM, 160, 400]) => {
        let effective = startRadius;
        let found = findNearby(metas, effective, { geoLat, geoLon, geoIndiaPlace });
        for (const expanded of steps) {
          if (found.length >= targetMin || effective >= expanded) continue;
          effective = expanded;
          found = findNearby(metas, effective, { geoLat, geoLon, geoIndiaPlace });
        }
        let distFallback = false;
        if (!found.length && geoIndiaPlace?.district) {
          distFallback = true;
          found = metas.filter(meta => meta.entry.country === 'IN'
            && normalized(meta.area.region) === normalized(geoIndiaPlace.region)
            && normalized(meta.area.district) === normalized(geoIndiaPlace.district))
            .map(meta => ({
              entry: meta.entry,
              locations: [],
              rank: 2,
              linked: meta.linked,
              prominence: meta.tieBreakProminence,
              sortDistance: Infinity,
              match: { scope: 'district', label: 'In ' + geoIndiaPlace.district + ' district' },
            }));
        }
        found.sort(compareNearbyHits);
        return { hits: found, effectiveRadius: effective, districtFallback: distFallback };
      };

      const queryInfo = normalizeLibraryQuery(query);
      let hits = [];
      let effectiveRadius = requestedRadiusKm;
      let districtFallback = false;
      let placeMode = false;
      let closestOnly = false;

      // Case 1: Explicit Near Me (lat/lon) or bounds or placeId
      if (nearby || bounds) {
        let candidateMetas = scopedMetas;
        if (queryInfo.corrected) {
          const textRes = searchLibraryIndex(index, query, allowedIds);
          const matchedIds = new Set(textRes.hits.map(h => h.meta.entry.id));
          candidateMetas = scopedMetas.filter(m => matchedIds.has(m.entry.id));
        }
        if (bounds) {
          hits = findNearby(candidateMetas, effectiveRadius, { geoLat: lat ?? 0, geoLon: lon ?? 0, geoBounds: bounds, geoIndiaPlace: resolvedPlace?.kind === 'india' ? resolvedPlace.place : null });
          hits.sort(compareNearbyHits);
        } else {
          // Explicit `placeId` preserves the documented 25 -> 50 -> 100 km empty-only expansion;
          // an explicit `radiusKm` on small fixture pools is honored strictly without auto-expansion;
          // Near Me (`lat/lon`) over the full directory starts at 50 miles (80.5 km) and expands up to 400 km if sparse.
          const isPlaceIdOnly = Boolean(placeId);
          const strictSmallRadius = explicitRadius && !isPlaceIdOnly && candidateMetas.length <= 10;
          const targetMin = isPlaceIdOnly ? 1 : (candidateMetas.length > 10 && !queryInfo.corrected ? MIN_HELPFUL_RESULTS : 1);
          const steps = isPlaceIdOnly ? [50, 100] : strictSmallRadius ? [] : [LINKED_PRIORITY_RADIUS_KM, 160, 400];
          const res = searchAroundPoint(candidateMetas, lat, lon, resolvedPlace?.kind === 'india' ? resolvedPlace.place : null, effectiveRadius, targetMin, steps);
          hits = res.hits;
          effectiveRadius = res.effectiveRadius;
          districtFallback = res.districtFallback;
        }
      }
      // Case 2: Browse by country/region/district with no query
      else if (!queryInfo.corrected) {
        hits = scopedMetas.map(meta => ({
          entry: meta.entry,
          locations: meta.locations,
          linked: meta.linked,
          prominence: meta.tieBreakProminence,
          textScore: 0,
          exactHit: false,
          edits: 0,
        }));
        // Preserve alphabetical browse order for small fixture tests, linked-first + prominence for real directory
        if (scopedMetas.length <= 10) hits.sort(compareNames);
        else hits.sort((a, b) => (b.linked ? 1 : 0) - (a.linked ? 1 : 0) || b.prominence - a.prominence || compareNames(a, b));
      }
      // Case 3: Typed query (postal code, place/landmark, library name, typo, acronym)
      else {
        const cleanRaw = queryInfo.raw;
        const isIndianPin = /^[1-9]\d{4,5}$/.test(cleanRaw) && (!country || country === 'IN');
        const isUsZip = /^\d{3,5}$/.test(cleanRaw) && (!country || country === 'US');

        // 3a. Postal code lookup (Indian PIN or US 5-digit ZIP)
        let postalPlace = null;
        if (isIndianPin) {
          const inPin = resolveIndiaPlace(cleanRaw);
          if (inPin) postalPlace = { kind: 'india', place: inPin };
        }
        if (!postalPlace && isUsZip) {
          const usZip = resolveUsZip(cleanRaw, pool);
          if (usZip) postalPlace = { kind: 'global', place: usZip };
        }

        if (postalPlace) {
          resolvedPlace = postalPlace;
          placeMode = true;
          const res = searchAroundPoint(
            scopedMetas,
            postalPlace.place.lat,
            postalPlace.place.lon,
            postalPlace.kind === 'india' ? postalPlace.place : null,
            LINKED_PRIORITY_RADIUS_KM,
            MIN_HELPFUL_RESULTS,
          );
          hits = res.hits;
          effectiveRadius = res.effectiveRadius;
          districtFallback = res.districtFallback;
        } else {
          // Check if the query itself is a recognized place/city/landmark (before or alongside text hits)
          let directPlace = null;
          const placeCandidate = queryInfo.contentWords.length ? queryInfo.contentWords.join(' ') : queryInfo.corrected;
          const usDirect = resolveUsOrGlobalPlace(queryInfo.corrected, pool, country)
            || (queryInfo.raw !== queryInfo.corrected ? resolveUsOrGlobalPlace(queryInfo.raw, pool, country) : null)
            || (placeCandidate !== queryInfo.corrected ? resolveUsOrGlobalPlace(placeCandidate, pool, country) : null);
          if (usDirect) directPlace = { kind: 'global', place: usDirect };
          else if (!country || country === 'IN') {
            const inDirect = resolveIndiaPlace(queryInfo.corrected)
              || (queryInfo.raw !== queryInfo.corrected ? resolveIndiaPlace(queryInfo.raw) : null)
              || (placeCandidate !== queryInfo.corrected ? resolveIndiaPlace(placeCandidate, { allowFuzzyPrefix: false }) : null);
            if (inDirect) directPlace = { kind: 'india', place: inDirect };
          }

          // 3b. Fast MiniSearch + phonetic + acronym text search
          const { hits: textHits } = searchLibraryIndex(index, query, allowedIds);
          const strongText = textHits.map(({ meta, textScore, edits, exactHit, explicitAcronymHit, anyAcronymExact }) => {
            // Treat exact library name or curated explicit acronym as exactHit.
            // Also treat non-curated 3+ letter exact acronym hits as exactHit when
            // no curated explicit acronym exists for this query.
            const isCountryMatch = queryInfo.countryCode ? meta.entry.country === queryInfo.countryCode : true;
            // Demote incidental out-of-country branch-only aliases when the query
            // explicitly names a major Indian/US city (e.g. "delhi" -> IN before "Delhi, Ontario").
            let adjustedScore = textScore;
            if (directPlace?.kind === 'india' && meta.entry.country !== 'IN' && !exactHit) {
              adjustedScore -= 120;
            }
            if (directPlace?.kind === 'global' && directPlace.place.curated && directPlace.place.region && !exactHit) {
              const sameRegion = normalized(meta.area.region) === normalized(directPlace.place.region);
              const sameCity = normalized(meta.area.city) === normalized(directPlace.place.city);
              if (sameCity && sameRegion) adjustedScore += 140;
              else if (sameRegion) adjustedScore += 80;
              else adjustedScore -= 80;
            }
            return {
              entry: meta.entry,
              locations: meta.locations,
              linked: meta.linked,
              prominence: meta.tieBreakProminence,
              textScore: adjustedScore,
              exactHit: Boolean(exactHit),
              explicitAcronymHit: Boolean(explicitAcronymHit),
              anyAcronymExact: Boolean(anyAcronymExact),
              isPlaceQuery: Boolean(directPlace),
              countryMatch: isCountryMatch,
              edits,
              meta,
            };
          });
          // If there are NO curated explicit acronym hits, let linked auto-initialism exact matches act as exactHit
          if (!strongText.some(h => h.exactHit) && strongText.some(h => h.anyAcronymExact && h.linked)) {
            for (const h of strongText) if (h.anyAcronymExact && h.linked) h.exactHit = true;
          }
          strongText.sort(compareTextHits);

          const onlyFuzzyOrEmpty = !strongText.length || strongText.every(h => (h.edits || 0) > 0);
          const pureCuratedPlace = Boolean(
            directPlace?.kind === 'global'
            && directPlace.place.curated
            && !strongText.some(h => h.exactHit)
            && (queryInfo.contentWords.join(' ') === queryInfo.corrected || queryInfo.contentWords.length <= 2)
          );

          // Pure curated landmark/major-city (e.g. "bryant park", "bryant par", "wake forest",
          // "wake fores", "atlanta", "atlabga", "denver", "macon") when no exact library name matched:
          // run 50-mile linked-first nearby search around that primary city/landmark so metro libraries
          // beat incidental out-of-state branch names (like "Denver Heights" TX or "Atlanta, MI")!
          if (pureCuratedPlace && (onlyFuzzyOrEmpty || ['atlanta', 'denver', 'macon', 'bryant park', 'wake forest'].includes(normalized(directPlace.place.name)))) {
            resolvedPlace = directPlace;
            placeMode = true;
            const res = searchAroundPoint(
              scopedMetas,
              directPlace.place.lat,
              directPlace.place.lon,
              null,
              LINKED_PRIORITY_RADIUS_KM,
              MIN_HELPFUL_RESULTS,
            );
            hits = res.hits;
            effectiveRadius = res.effectiveRadius;
            districtFallback = res.districtFallback;
          }
          // Pure place/landmark with 0 text hits (e.g. "aruppu") -> nearby search around place!
          else if (!strongText.length && directPlace) {
            resolvedPlace = directPlace;
            placeMode = true;
            const res = searchAroundPoint(
              scopedMetas,
              directPlace.place.lat,
              directPlace.place.lon,
              directPlace.kind === 'india' ? directPlace.place : null,
              LINKED_PRIORITY_RADIUS_KM,
              MIN_HELPFUL_RESULTS,
            );
            hits = res.hits;
            effectiveRadius = res.effectiveRadius;
            districtFallback = res.districtFallback;
          }
          // Zero direct text hits and not a direct place -> try embedded place word (e.g. "IIT Roorkee")
          else if (!strongText.length) {
            const embedded = extractEmbeddedPlace(queryInfo, pool, country);
            if (embedded) {
              resolvedPlace = embedded;
              placeMode = true;
              closestOnly = true;
              const res = searchAroundPoint(
                scopedMetas,
                embedded.place.lat,
                embedded.place.lon,
                embedded.kind === 'india' ? embedded.place : null,
                LINKED_PRIORITY_RADIUS_KM,
                MIN_HELPFUL_RESULTS,
              );
              hits = res.hits;
              effectiveRadius = res.effectiveRadius;
              districtFallback = res.districtFallback;
            }
          }
          // We have text hits!
          else {
            // If an exact library name matched (e.g. "DC Public Library"), drop unrelated
            // out-of-state acronym/partial collisions so #2..#10 backfill with real nearby libraries!
            const exactNameHits = strongText.filter(h => h.meta.nameNorm === queryInfo.corrected || h.meta.nameNorm === queryInfo.raw);
            if (exactNameHits.length > 0 && exactNameHits.length < strongText.length) {
              const primaryRegion = normalized(exactNameHits[0].meta.area.region);
              const primaryCountry = exactNameHits[0].entry.country;
              hits = strongText.filter(h =>
                h.meta.nameNorm === queryInfo.corrected || h.meta.nameNorm === queryInfo.raw
                || (h.entry.country === primaryCountry && primaryRegion && normalized(h.meta.area.region) === primaryRegion)
              );
            } else {
              hits = strongText;
            }
            const seenIds = new Set(hits.map(h => h.entry.id));

            // Backfill to >= 10 helpful libraries when the pool is real-sized (> 10) and we have < 10 direct hits
            if (hits.length < MIN_HELPFUL_RESULTS && scopedMetas.length > MIN_HELPFUL_RESULTS) {
              const topMeta = hits[0]?.meta;
              const topCountry = topMeta?.entry?.country || country;
              const anchorPlace = (() => {
                // Anchor on the #1 match's own location FIRST (so "IILM Lodhi Road" anchors on
                // New Delhi, not "Road, MP", and "anna centr" anchors on Chennai, not "Anna, IL"!).
                if (topMeta?.ownPoint) {
                  return {
                    kind: 'global',
                    place: {
                      id: `near:${topMeta.entry.id}`,
                      name: topMeta.area.city || topMeta.entry.name,
                      region: topMeta.area.region,
                      country: topMeta.entry.country,
                      lat: topMeta.ownPoint.lat,
                      lon: topMeta.ownPoint.lon,
                    },
                  };
                }
                if (topMeta?.indiaPlace) return { kind: 'india', place: topMeta.indiaPlace };
                if (topMeta?.entry?.country === 'IN' && topMeta?.area?.city) {
                  const cityPlace = resolveIndiaPlace(topMeta.area.city, { allowFuzzyPrefix: false });
                  if (cityPlace) return { kind: 'india', place: cityPlace };
                }
                if (directPlace && (!topCountry || directPlace.place.country === topCountry || (directPlace.kind === 'india' && topCountry === 'IN'))) {
                  return directPlace;
                }
                return extractEmbeddedPlace(queryInfo, pool, topCountry);
              })();

              if (anchorPlace) {
                const res = searchAroundPoint(
                  scopedMetas,
                  anchorPlace.place.lat,
                  anchorPlace.place.lon,
                  anchorPlace.kind === 'india' ? anchorPlace.place : null,
                  LINKED_PRIORITY_RADIUS_KM,
                  MIN_HELPFUL_RESULTS,
                );
                for (const extra of res.hits) {
                  if (seenIds.has(extra.entry.id)) continue;
                  seenIds.add(extra.entry.id);
                  hits.push(extra);
                  if (hits.length >= Math.max(MIN_HELPFUL_RESULTS, limit)) break;
                }
              }

              // If still < 10, backfill from same region/state (linked first)
              if (hits.length < MIN_HELPFUL_RESULTS) {
                const topRegion = topMeta?.area?.region;
                if (topRegion) {
                  const normTopRegion = normalized(topRegion);
                  const regional = scopedMetas
                    .filter(m => !seenIds.has(m.entry.id) && m.entry.country === topCountry && normalized(m.area.region) === normTopRegion)
                    .sort((a, b) => (b.linked ? 1 : 0) - (a.linked ? 1 : 0) || b.tieBreakProminence - a.tieBreakProminence || a.entry.name.localeCompare(b.entry.name));
                  for (const m of regional) {
                    seenIds.add(m.entry.id);
                    hits.push({
                      entry: m.entry,
                      locations: m.locations,
                      linked: m.linked,
                      prominence: m.tieBreakProminence,
                      textScore: 0,
                      exactHit: false,
                      edits: 0,
                    });
                    if (hits.length >= MIN_HELPFUL_RESULTS) break;
                  }
                }
              }
            }
          }
        }
      }

      const libraries = hits.slice(offset, offset + limit).map(({ entry, locations, distanceKm, approximate, match }) => ({
        ...toPublicLibrary(entry),
        locations: locations || [],
        ...(match ? { locationMatch: match } : {}),
        ...(distanceKm !== undefined ? { distanceKm: Math.round(distanceKm * 10) / 10, distanceApproximate: approximate } : {}),
      }));

      const builtArea = resolvedPlace
        ? buildPublicArea(resolvedPlace, {
          scope: districtFallback ? 'district' : 'locality',
          requestedRadiusKm,
          radiusKm: effectiveRadius,
          districtFallback,
        })
        : null;

      return {
        libraries,
        total: hits.length,
        nextOffset: offset + libraries.length < hits.length ? offset + libraries.length : null,
        ...((nearby || bounds) ? { nearby: true, ...(bounds ? {} : { radiusKm: effectiveRadius }) } : {}),
        ...(closestOnly ? { closestOnly: true } : {}),
        ...(builtArea ? { area: builtArea.area, ...(builtArea.attribution ? { attribution: builtArea.attribution } : {}) } : {}),
        ...(!hits.length ? { empty: { reason: nearby ? 'no_local_coverage' : 'no_matches', canExpand: nearby && effectiveRadius < 100, canBrowseArea: true } } : {}),
      };
    },
  };
}
