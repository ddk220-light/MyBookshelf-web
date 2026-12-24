// Offline US/global place, state, ZIP/ZIP3 and landmark search-center lookup.
// Resolves user queries (e.g. "07936", "90245", "Austin TX", "Bryant Park",
// "San Diego", "Fayetteville") to a search center ONLY — never invents or
// publishes library coordinates.
import { normalizePlaceName } from './geography.js';

export const US_STATE_BY_CODE = Object.freeze({
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California',
  CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
});

export const US_CODE_BY_STATE = Object.freeze(
  Object.fromEntries(Object.entries(US_STATE_BY_CODE).map(([code, name]) => [normalizePlaceName(name), code]))
);

// Compact static US 3-digit ZIP prefix centers (fallback when exact 5-digit ZIP
// isn't extracted from directory addresses). Covers major US metro & regional prefixes.
const US_ZIP3_CENTERS = Object.freeze({
  '010': ['Springfield', 'Massachusetts', 42.10, -72.59], '021': ['Boston', 'Massachusetts', 42.36, -71.06],
  '022': ['Boston', 'Massachusetts', 42.36, -71.06], '024': ['Newton', 'Massachusetts', 42.34, -71.21],
  '029': ['Providence', 'Rhode Island', 41.82, -71.41], '030': ['Nashua', 'New Hampshire', 42.77, -71.47],
  '031': ['Manchester', 'New Hampshire', 42.99, -71.45], '041': ['Portland', 'Maine', 43.66, -70.26],
  '054': ['Burlington', 'Vermont', 44.48, -73.21], '061': ['Hartford', 'Connecticut', 41.76, -72.68],
  '065': ['New Haven', 'Connecticut', 41.31, -72.93], '069': ['Stamford', 'Connecticut', 41.05, -73.54],
  '070': ['Newark', 'New Jersey', 40.74, -74.17], '071': ['Newark', 'New Jersey', 40.74, -74.17],
  '073': ['Jersey City', 'New Jersey', 40.73, -74.08], '074': ['Paterson', 'New Jersey', 40.92, -74.17],
  '076': ['Hackensack', 'New Jersey', 40.89, -74.04], '077': ['Red Bank', 'New Jersey', 40.35, -74.07],
  '078': ['Dover', 'New Jersey', 40.88, -74.56], '079': ['East Hanover', 'New Jersey', 40.82, -74.37],
  '080': ['Cherry Hill', 'New Jersey', 39.93, -75.03], '085': ['Princeton', 'New Jersey', 40.35, -74.66],
  '088': ['Edison', 'New Jersey', 40.52, -74.41], '089': ['New Brunswick', 'New Jersey', 40.49, -74.45],
  '100': ['New York', 'New York', 40.75, -73.99], '101': ['New York', 'New York', 40.75, -73.98],
  '102': ['New York', 'New York', 40.71, -74.01], '103': ['Staten Island', 'New York', 40.58, -74.15],
  '104': ['Bronx', 'New York', 40.85, -73.87], '105': ['White Plains', 'New York', 41.03, -73.76],
  '107': ['Yonkers', 'New York', 40.93, -73.90], '110': ['Queens', 'New York', 40.74, -73.71],
  '111': ['Long Island City', 'New York', 40.75, -73.94], '112': ['Brooklyn', 'New York', 40.68, -73.94],
  '113': ['Flushing', 'New York', 40.76, -73.83], '114': ['Jamaica', 'New York', 40.70, -73.80],
  '115': ['Mineola', 'New York', 40.75, -73.64], '117': ['Huntington', 'New York', 40.87, -73.43],
  '122': ['Albany', 'New York', 42.65, -73.76], '132': ['Syracuse', 'New York', 43.05, -76.15],
  '142': ['Buffalo', 'New York', 42.89, -78.88], '146': ['Rochester', 'New York', 43.16, -77.61],
  '152': ['Pittsburgh', 'Pennsylvania', 40.44, -80.00], '190': ['Upper Darby', 'Pennsylvania', 39.96, -75.26],
  '191': ['Philadelphia', 'Pennsylvania', 39.95, -75.17], '198': ['Wilmington', 'Delaware', 39.74, -75.55],
  '200': ['Washington', 'District of Columbia', 38.90, -77.04], '201': ['Reston', 'Virginia', 38.96, -77.36],
  '207': ['College Park', 'Maryland', 38.99, -76.94], '208': ['Bethesda', 'Maryland', 38.98, -77.09],
  '209': ['Silver Spring', 'Maryland', 38.99, -77.03], '212': ['Baltimore', 'Maryland', 39.29, -76.61],
  '220': ['Fairfax', 'Virginia', 38.85, -77.31], '221': ['McLean', 'Virginia', 38.93, -77.18],
  '222': ['Arlington', 'Virginia', 38.88, -77.10], '223': ['Alexandria', 'Virginia', 38.80, -77.05],
  '232': ['Richmond', 'Virginia', 37.54, -77.44], '275': ['Cary', 'North Carolina', 35.79, -78.78],
  '276': ['Raleigh', 'North Carolina', 35.78, -78.64], '277': ['Durham', 'North Carolina', 35.99, -78.90],
  '282': ['Charlotte', 'North Carolina', 35.23, -80.84], '283': ['Fayetteville', 'North Carolina', 35.05, -78.88],
  '294': ['Charleston', 'South Carolina', 32.78, -79.93], '296': ['Greenville', 'South Carolina', 34.85, -82.40],
  '300': ['Marietta', 'Georgia', 33.95, -84.55], '303': ['Atlanta', 'Georgia', 33.75, -84.39],
  '322': ['Jacksonville', 'Florida', 30.33, -81.66], '327': ['Maitland', 'Florida', 28.63, -81.36],
  '328': ['Orlando', 'Florida', 28.54, -81.38], '330': ['Hollywood', 'Florida', 26.01, -80.15],
  '331': ['Miami', 'Florida', 25.76, -80.19], '333': ['Fort Lauderdale', 'Florida', 26.12, -80.14],
  '334': ['West Palm Beach', 'Florida', 26.71, -80.05], '336': ['Tampa', 'Florida', 27.95, -82.46],
  '352': ['Birmingham', 'Alabama', 33.52, -86.80], '372': ['Nashville', 'Tennessee', 36.16, -86.78],
  '381': ['Memphis', 'Tennessee', 35.15, -90.05], '402': ['Louisville', 'Kentucky', 38.25, -85.76],
  '430': ['Dublin', 'Ohio', 40.10, -83.11], '432': ['Columbus', 'Ohio', 39.96, -83.00],
  '441': ['Cleveland', 'Ohio', 41.50, -81.69], '452': ['Cincinnati', 'Ohio', 39.10, -84.51],
  '462': ['Indianapolis', 'Indiana', 39.77, -86.16], '481': ['Ann Arbor', 'Michigan', 42.28, -83.74],
  '482': ['Detroit', 'Michigan', 42.33, -83.05], '495': ['Grand Rapids', 'Michigan', 42.96, -85.67],
  '503': ['Des Moines', 'Iowa', 41.59, -93.62], '532': ['Milwaukee', 'Wisconsin', 43.04, -87.91],
  '537': ['Madison', 'Wisconsin', 43.07, -89.40], '551': ['Saint Paul', 'Minnesota', 44.95, -93.09],
  '554': ['Minneapolis', 'Minnesota', 44.98, -93.27], '581': ['Fargo', 'North Dakota', 46.88, -96.79],
  '600': ['Evanston', 'Illinois', 42.05, -87.69], '601': ['Schaumburg', 'Illinois', 42.03, -88.08],
  '602': ['Evanston', 'Illinois', 42.05, -87.69], '604': ['Oak Lawn', 'Illinois', 41.72, -87.75],
  '605': ['Naperville', 'Illinois', 41.75, -88.15], '606': ['Chicago', 'Illinois', 41.88, -87.63],
  '631': ['St. Louis', 'Missouri', 38.63, -90.20], '641': ['Kansas City', 'Missouri', 39.10, -94.58],
  '681': ['Omaha', 'Nebraska', 41.26, -95.93], '701': ['New Orleans', 'Louisiana', 29.95, -90.07],
  '722': ['Little Rock', 'Arkansas', 34.75, -92.29], '727': ['Fayetteville', 'Arkansas', 36.06, -94.16],
  '731': ['Oklahoma City', 'Oklahoma', 35.47, -97.52], '741': ['Tulsa', 'Oklahoma', 36.15, -95.99],
  '750': ['Plano', 'Texas', 33.02, -96.70], '752': ['Dallas', 'Texas', 32.78, -96.80],
  '761': ['Fort Worth', 'Texas', 32.76, -97.33], '770': ['Houston', 'Texas', 29.76, -95.37],
  '774': ['Katy', 'Texas', 29.79, -95.82], '782': ['San Antonio', 'Texas', 29.42, -98.49],
  '786': ['Round Rock', 'Texas', 30.51, -97.68], '787': ['Austin', 'Texas', 30.27, -97.74],
  '800': ['Aurora', 'Colorado', 39.73, -104.83], '802': ['Denver', 'Colorado', 39.74, -104.99],
  '803': ['Boulder', 'Colorado', 40.02, -105.27], '841': ['Salt Lake City', 'Utah', 40.76, -111.89],
  '850': ['Phoenix', 'Arizona', 33.45, -112.07], '852': ['Scottsdale', 'Arizona', 33.49, -111.93],
  '857': ['Tucson', 'Arizona', 32.22, -110.97], '871': ['Albuquerque', 'New Mexico', 35.08, -106.65],
  '891': ['Las Vegas', 'Nevada', 36.17, -115.14], '900': ['Los Angeles', 'California', 34.05, -118.24],
  '902': ['El Segundo', 'California', 33.92, -118.42], '904': ['Santa Monica', 'California', 34.02, -118.49],
  '908': ['Long Beach', 'California', 33.77, -118.19], '911': ['Pasadena', 'California', 34.15, -118.14],
  '913': ['Woodland Hills', 'California', 34.17, -118.61], '917': ['Pomona', 'California', 34.06, -117.75],
  '920': ['Carlsbad', 'California', 33.16, -117.35], '921': ['San Diego', 'California', 32.72, -117.16],
  '926': ['Irvine', 'California', 33.68, -117.83], '928': ['Anaheim', 'California', 33.84, -117.91],
  '940': ['San Mateo', 'California', 37.56, -122.33], '941': ['San Francisco', 'California', 37.78, -122.42],
  '943': ['Palo Alto', 'California', 37.44, -122.14], '944': ['San Mateo', 'California', 37.56, -122.33],
  '945': ['Fremont', 'California', 37.55, -121.99], '946': ['Oakland', 'California', 37.80, -122.27],
  '947': ['Berkeley', 'California', 37.87, -122.27], '950': ['Santa Clara', 'California', 37.35, -121.96],
  '951': ['San Jose', 'California', 37.34, -121.89], '958': ['Sacramento', 'California', 38.58, -121.49],
  '968': ['Honolulu', 'Hawaii', 21.31, -157.86], '972': ['Portland', 'Oregon', 45.52, -122.68],
  '980': ['Bellevue', 'Washington', 47.61, -122.20], '981': ['Seattle', 'Washington', 47.61, -122.33],
  '984': ['Tacoma', 'Washington', 47.25, -122.44], '995': ['Anchorage', 'Alaska', 61.22, -149.90],
});

// High-traffic US/global landmarks, shorthand city names & nicknames.
const LANDMARKS_AND_ALIASES = Object.freeze({
  'bryant park': { name: 'Bryant Park', city: 'New York', region: 'New York', country: 'US', lat: 40.7536, lon: -73.9832 },
  'manhattan': { name: 'Manhattan', city: 'New York', region: 'New York', country: 'US', lat: 40.7580, lon: -73.9855 },
  'nyc': { name: 'New York', city: 'New York', region: 'New York', country: 'US', lat: 40.7536, lon: -73.9832 },
  'new york city': { name: 'New York', city: 'New York', region: 'New York', country: 'US', lat: 40.7536, lon: -73.9832 },
  'brooklyn': { name: 'Brooklyn', city: 'Brooklyn', region: 'New York', country: 'US', lat: 40.6720, lon: -73.9681 },
  'queens': { name: 'Queens', city: 'Queens', region: 'New York', country: 'US', lat: 40.7077, lon: -73.7949 },
  'sf': { name: 'San Francisco', city: 'San Francisco', region: 'California', country: 'US', lat: 37.7793, lon: -122.4193 },
  'san francisco': { name: 'San Francisco', city: 'San Francisco', region: 'California', country: 'US', lat: 37.7793, lon: -122.4193 },
  'bay area': { name: 'San Francisco Bay Area', city: 'San Francisco', region: 'California', country: 'US', lat: 37.65, lon: -122.25 },
  'silicon valley': { name: 'Silicon Valley', city: 'San Jose', region: 'California', country: 'US', lat: 37.37, lon: -122.04 },
  'la': { name: 'Los Angeles', city: 'Los Angeles', region: 'California', country: 'US', lat: 34.0507, lon: -118.2551 },
  'dc': { name: 'Washington, DC', city: 'Washington', region: 'District of Columbia', country: 'US', lat: 38.8981, lon: -77.0243 },
  'washington dc': { name: 'Washington, DC', city: 'Washington', region: 'District of Columbia', country: 'US', lat: 38.8981, lon: -77.0243 },
  'philly': { name: 'Philadelphia', city: 'Philadelphia', region: 'Pennsylvania', country: 'US', lat: 39.9585, lon: -75.1712 },
  'nola': { name: 'New Orleans', city: 'New Orleans', region: 'Louisiana', country: 'US', lat: 29.9511, lon: -90.0715 },
  'vegas': { name: 'Las Vegas', city: 'Las Vegas', region: 'Nevada', country: 'US', lat: 36.1716, lon: -115.1391 },
  'dfw': { name: 'Dallas-Fort Worth', city: 'Dallas', region: 'Texas', country: 'US', lat: 32.82, lon: -97.05 },
  'san diego': { name: 'San Diego', city: 'San Diego', region: 'California', country: 'US', lat: 32.7157, lon: -117.1611 },
  'fayetteville': { name: 'Fayetteville', city: 'Fayetteville', region: 'Arkansas', country: 'US', lat: 36.0626, lon: -94.1574 },
  'atlanta': { name: 'Atlanta', city: 'Atlanta', region: 'Georgia', country: 'US', lat: 33.7490, lon: -84.3880 },
  'chicago': { name: 'Chicago', city: 'Chicago', region: 'Illinois', country: 'US', lat: 41.8781, lon: -87.6298 },
  'seattle': { name: 'Seattle', city: 'Seattle', region: 'Washington', country: 'US', lat: 47.6067, lon: -122.3325 },
  'austin': { name: 'Austin', city: 'Austin', region: 'Texas', country: 'US', lat: 30.2666, lon: -97.7517 },
  'miami': { name: 'Miami', city: 'Miami', region: 'Florida', country: 'US', lat: 25.7617, lon: -80.1918 },
  'boston': { name: 'Boston', city: 'Boston', region: 'Massachusetts', country: 'US', lat: 42.3493, lon: -71.0785 },
  'houston': { name: 'Houston', city: 'Houston', region: 'Texas', country: 'US', lat: 29.7590, lon: -95.3694 },
  'dallas': { name: 'Dallas', city: 'Dallas', region: 'Texas', country: 'US', lat: 32.7767, lon: -96.7970 },
  'denver': { name: 'Denver', city: 'Denver', region: 'Colorado', country: 'US', lat: 39.7372, lon: -104.9882 },
  'macon': { name: 'Macon', city: 'Macon', region: 'Georgia', country: 'US', lat: 32.8407, lon: -83.6324 },
  'wake forest': { name: 'Wake Forest', city: 'Wake Forest', region: 'North Carolina', country: 'US', lat: 35.9799, lon: -78.5097 },
  'toronto': { name: 'Toronto', city: 'Toronto', region: 'Ontario', country: 'CA', lat: 43.6532, lon: -79.3832 },
  'vancouver': { name: 'Vancouver', city: 'Vancouver', region: 'British Columbia', country: 'CA', lat: 49.2827, lon: -123.1207 },
  'tokyo': { name: 'Tokyo', city: 'Tokyo', region: 'Tokyo', country: 'JP', lat: 35.6762, lon: 139.6503 },
});

const US_ZIP_RE = /\b(\d{5})(?:-\d{4})?\b/;
const indexCache = new WeakMap();

/** Build a lightweight offline index of US/global ZIPs and cities from the directory's own coordinates. */
export function buildUsPlaceIndex(entries) {
  const cached = indexCache.get(entries);
  if (cached) return cached;

  const zip5 = new Map();
  const zip3Sums = new Map();
  const cityRegions = new Map();
  const cityOnly = new Map();

  for (const entry of entries) {
    if (!entry || entry.country === 'IN') continue;
    if (!Number.isFinite(entry.lat) || !Number.isFinite(entry.lon)) continue;
    const country = entry.country || 'US';
    const region = entry.region || null;
    const city = entry.city || null;

    if (city) {
      const cKey = normalizePlaceName(city);
      const rKey = region ? normalizePlaceName(region) : '';
      const addCentroid = (map, key) => {
        if (!key) return;
        const cur = map.get(key) || { name: city, city, region, country, latSum: 0, lonSum: 0, count: 0 };
        cur.latSum += entry.lat;
        cur.lonSum += entry.lon;
        cur.count += 1;
        map.set(key, cur);
      };
      if (rKey) {
        addCentroid(cityRegions, `${cKey}|${rKey}`);
        const code = US_CODE_BY_STATE[rKey];
        if (code) addCentroid(cityRegions, `${cKey}|${code.toLowerCase()}`);
      }
      addCentroid(cityOnly, cKey);
    }

    if (country === 'US') {
      const addrSources = [entry.address, entry.evidence?.identity?.address, ...(entry.branches || []).map(b => b.address)].filter(Boolean);
      for (const addr of addrSources) {
        const m = US_ZIP_RE.exec(String(addr));
        if (!m) continue;
        const code5 = m[1];
        if (!zip5.has(code5)) {
          zip5.set(code5, { id: `us:zip:${code5}`, postcode: code5, name: code5, city, region, country: 'US', lat: entry.lat, lon: entry.lon });
        }
        const prefix3 = code5.slice(0, 3);
        const cur = zip3Sums.get(prefix3) || { city, region, latSum: 0, lonSum: 0, count: 0 };
        cur.latSum += entry.lat;
        cur.lonSum += entry.lon;
        cur.count += 1;
        zip3Sums.set(prefix3, cur);
      }
    }
  }

  const finalize = (item) => ({
    id: `place:${normalizePlaceName(item.name)}:${normalizePlaceName(item.region || item.country)}`,
    name: item.name,
    city: item.city,
    region: item.region,
    country: item.country,
    lat: item.latSum / item.count,
    lon: item.lonSum / item.count,
    count: item.count,
  });

  const citiesByKey = new Map();
  for (const [key, item] of cityRegions) citiesByKey.set(key, finalize(item));
  const citiesByName = new Map();
  for (const [key, item] of cityOnly) citiesByName.set(key, finalize(item));

  const idx = { zip5, zip3Sums, citiesByKey, citiesByName };
  indexCache.set(entries, idx);
  return idx;
}

/** Resolve a 5-digit US ZIP code (or 3-digit US ZIP prefix like "079") offline to a search center. */
export function resolveUsZip(query, entries) {
  const clean = String(query || '').trim();
  if (!/^\d{3,5}$/.test(clean)) return null;
  const idx = buildUsPlaceIndex(entries);
  if (clean.length === 5) {
    const exact = idx.zip5.get(clean);
    if (exact) {
      return {
        ...exact,
        label: [exact.postcode, exact.city, exact.region, 'US'].filter(Boolean).join(', '),
      };
    }
  }
  const prefix3 = clean.slice(0, 3);
  const staticHit = US_ZIP3_CENTERS[prefix3];
  if (staticHit) {
    const [city, region, lat, lon] = staticHit;
    return {
      id: `us:zip:${clean}`,
      postcode: clean,
      name: clean,
      city,
      region,
      country: 'US',
      lat,
      lon,
      label: `${clean}, ${city}, ${region}, US`,
    };
  }
  const derived = idx.zip3Sums.get(prefix3);
  if (derived) {
    return {
      id: `us:zip:${clean}`,
      postcode: clean,
      name: clean,
      city: derived.city,
      region: derived.region,
      country: 'US',
      lat: derived.latSum / derived.count,
      lon: derived.lonSum / derived.count,
      label: [clean, derived.city, derived.region, 'US'].filter(Boolean).join(', '),
    };
  }
  return null;
}

/** Resolve a US/global landmark, city, or "City ST" / "City State" query offline. */
export function resolveUsOrGlobalPlace(query, entries, countryFilter = null) {
  if (countryFilter === 'IN') return null;
  const clean = normalizePlaceName(query);
  if (!clean) return null;

  if (/^\d{5}$/.test(clean) && (!countryFilter || countryFilter === 'US')) {
    return resolveUsZip(clean, entries);
  }

  const landmark = LANDMARKS_AND_ALIASES[clean];
  if (landmark && (!countryFilter || landmark.country === countryFilter)) {
    return {
      id: `place:${clean}`,
      ...landmark,
      curated: true,
      label: [...new Set([landmark.name, landmark.region, landmark.country].filter(Boolean))].join(', '),
    };
  }

  // Prefix match on curated multi-word landmarks/cities (e.g. "bryant par" -> Bryant Park, "wake fores" -> Wake Forest)
  if (clean.length >= 6 && clean.includes(' ')) {
    for (const [key, item] of Object.entries(LANDMARKS_AND_ALIASES)) {
      if (!key.includes(' ') || !key.startsWith(clean)) continue;
      if (countryFilter && item.country !== countryFilter) continue;
      return {
        id: `place:${key}`,
        ...item,
        curated: true,
        label: [...new Set([item.name, item.region, item.country].filter(Boolean))].join(', '),
      };
    }
  }

  const idx = buildUsPlaceIndex(entries);
  const words = clean.split(' ').filter(Boolean);
  if (words.length >= 2) {
    // Check trailing 2-letter US state code (e.g. "austin tx", "san diego ca")
    const last = words[words.length - 1];
    const upper = last.toUpperCase();
    if (US_STATE_BY_CODE[upper]) {
      const cityPart = words.slice(0, -1).join(' ');
      const exactCR = idx.citiesByKey.get(`${cityPart}|${last}`);
      if (exactCR && (!countryFilter || exactCR.country === countryFilter)) {
        return { ...exactCR, label: [exactCR.city, exactCR.region, exactCR.country].filter(Boolean).join(', ') };
      }
      const lm = LANDMARKS_AND_ALIASES[cityPart];
      if (lm && (!countryFilter || lm.country === countryFilter)) {
        return { id: `place:${clean}`, ...lm, label: [lm.city, lm.region, lm.country].filter(Boolean).join(', ') };
      }
    }
    // Check trailing full US state name (e.g. "austin texas")
    for (const splitAt of [words.length - 1, words.length - 2]) {
      if (splitAt <= 0) continue;
      const statePart = words.slice(splitAt).join(' ');
      if (US_CODE_BY_STATE[statePart]) {
        const cityPart = words.slice(0, splitAt).join(' ');
        const exactCR = idx.citiesByKey.get(`${cityPart}|${statePart}`);
        if (exactCR && (!countryFilter || exactCR.country === countryFilter)) {
          return { ...exactCR, label: [exactCR.city, exactCR.region, exactCR.country].filter(Boolean).join(', ') };
        }
      }
    }
  }

  const byCity = idx.citiesByName.get(clean);
  if (byCity && (!countryFilter || byCity.country === countryFilter)) {
    return { ...byCity, label: [byCity.city, byCity.region, byCity.country].filter(Boolean).join(', ') };
  }

  return null;
}
