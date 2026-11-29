import bundledSchools from '../../data/schools.json';
import type { School, Coordinates, SchoolType, Medium } from '../types/school';
import { computeStraightLineDistance } from './distance';

const API_URL = '/api/schools';
const bundledSchoolList = bundledSchools as School[];

export const ST_CECILIA_REFERENCE: Coordinates = { lat: 7.71171, lng: 81.6947487 };

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init?: RequestInit,
  timeoutMs = 4000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(input, { ...init, signal: controller.signal });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

export interface SchoolFetchStatus {
  schools: School[];
  curatedListOk: boolean;
  liveOsmOk: boolean;
}

const NO_GRADE_ONE_PATTERNS: RegExp[] = [
  /\bpreschool\b/i,
  /\bpre-school\b/i,
  /\bpre\s*school\b/i,
  /\bnursery\b/i,
  /\bkindergarten\b/i,
  /\bcreche\b/i,
  /\bdaycare\b/i,
  /\bday\s*care\b/i,
  /\bplayschool\b/i,
  /\bplay\s*school\b/i,
  /\btoddler\b/i,
  /early\s*childhood/i,
];

const BOYS_ONLY_PATTERNS: RegExp[] = [
  /\bboys?\b/i,
  /\bmen'?s?\b/i,
  /\bmale\b/i,
  /\bhindu\s+college\b/i,
  /\bst\.?\s*michael'?s?\s+college\b/i,
  /\bmethodist\s+central\s+college\b/i,
];

const NON_GOVERNMENT_OR_NON_SCHOOL_PATTERNS: RegExp[] = [
  /\bprivate\b/i,
  /\bacadem(?:y|ic)\b/i,
  /\binternational\b/i,
  /\btuition\b/i,
  /\btutoring\b/i,
  /\bcoaching\b/i,
  /\btraining\b/i,
  /\bclub\b/i,
  /\binstitute\b/i,
  /\b(education|zonal education)\s+office\b/i,
];

const KNOWN_OSM_SCHOOL_ALIASES = [
  {
    pattern: /\bst\.?\s*cecilia'?s?\s+(convent|college\s*\(national school\))/i,
    censusName: "St. Cecilia's Girls' College",
  },
  {
    pattern: /\banaipanthi\b.*\b(rkm|girls?)\b/i,
    censusName: 'ANAIPANTHY HINDU LADIES COLLEGE',
  },
  {
    pattern: /\bvivekananda\s+girls?\s+school\b/i,
    censusName: "BATTICALOA VIVEKANADA LADIES' COLLEGE KALLADY UPPODAI",
  },
  {
    pattern: /\bsakthi\s+vidyalaya\b/i,
    censusName: 'KALLADY VELOOR SRI SHAKTHI VIDYALAYAM KALLADY VELOOR',
  },
  {
    pattern: /\bkallady mugaththuwaram vipulanantha viddiyalam\b/i,
    censusName: 'KALLADY MUGATHUWARAM VIPULANANDA VIDYALAYAM',
  },
  {
    pattern: /\bputhumugathuwaram st\.?\s*ignatius vidyalayam\b/i,
    censusName: 'PUTHUMUHATHUWARAM ST. IGNATIOUS VIDYALAYAM DUTCHBAR',
  },
  {
    pattern: /\bsevastiyan\s+school\b/i,
    censusName: 'ST. SEBESTIAN TAMIL VIDYALAYAM SEBESTIAN STREET',
  },
  {
    pattern: /\bkottamunai\s+k\.?v\b/i,
    censusName: 'KODDAIMUNAI KANISHTA VIDYALAYAM RAILWAY STATION ROAD',
  },
  {
    pattern: /\burani saraswathi vidyalaya\b/i,
    censusName: 'URANI SARASWATHY VIDYALAYAM PERIYA URANY',
  },
  {
    pattern: /\bkokkaddicholai\s+r\.?\s*k\.?\s*m\.?\s*v\.?\b/i,
    censusName: 'KOKKADDICHCHOLAI R.K.M VIDYALAYAM',
  },
  {
    pattern: /\bmamangeswarar school\b/i,
    censusName: 'SRI MAMANGESWARAR VIDYALAYAM MAMANGAM',
  },
] as const;

function schoolNameTokens(name: string): string[] {
  const genericWords = new Set([
    'academy', 'college', 'government', 'high', 'maha', 'school', 'sri', 'st',
    'tamil', 'vidyalaya', 'vidyalayam',
  ]);
  return normalizeSchoolName(name)
    .split(' ')
    .filter((word) => word.length >= 4 && !genericWords.has(word));
}

function tokenSimilarity(first: string, second: string): number {
  const previous = Array.from({ length: second.length + 1 }, (_, index) => index);
  for (let row = 1; row <= first.length; row++) {
    let diagonal = previous[0];
    previous[0] = row;
    for (let column = 1; column <= second.length; column++) {
      const above = previous[column];
      previous[column] = Math.min(
        previous[column] + 1,
        previous[column - 1] + 1,
        diagonal + (first[row - 1] === second[column - 1] ? 0 : 1)
      );
      diagonal = above;
    }
  }
  return 1 - previous[second.length] / Math.max(first.length, second.length);
}

function findCensusSchoolMatch(name: string): School | undefined {
  const alias = KNOWN_OSM_SCHOOL_ALIASES.find(({ pattern }) => pattern.test(name));
  if (alias) {
    return bundledSchoolList.find((school) => school.name === alias.censusName);
  }

  const normalizedName = normalizeSchoolName(name);
  const exactMatches = bundledSchoolList.filter(
    (school) => normalizeSchoolName(school.name) === normalizedName
  );
  if (exactMatches.length === 1) return exactMatches[0];

  const queryTokens = schoolNameTokens(name);
  if (queryTokens.length < 2) return undefined;

  const candidates = bundledSchoolList.map((school) => {
    const remainingTokens = schoolNameTokens(school.name);
    let matches = 0;
    for (const queryToken of queryTokens) {
      let bestIndex = -1;
      let bestSimilarity = 0;
      remainingTokens.forEach((candidateToken, index) => {
        const similarity = tokenSimilarity(queryToken, candidateToken);
        if (similarity > bestSimilarity) {
          bestSimilarity = similarity;
          bestIndex = index;
        }
      });
      if (bestSimilarity >= 0.8 && bestIndex !== -1) {
        matches++;
        remainingTokens.splice(bestIndex, 1);
      }
    }
    return { school, score: matches / queryTokens.length, matches };
  })
    .filter(({ score, matches }) => score >= 0.75 && matches >= 2)
    .sort((first, second) => second.score - first.score);

  if (
    candidates.length === 0 ||
    (candidates.length > 1 && candidates[0].score - candidates[1].score < 0.15)
  ) return undefined;

  return candidates[0].school;
}

function isConfirmedBoysOnly(
  tags: Record<string, string>,
  name: string,
  school?: School
): boolean {
  const gender = (tags.gender || tags['school:gender'] || school?.gender || '').toLowerCase();
  return (
    BOYS_ONLY_PATTERNS.some((pattern) => pattern.test(name)) ||
    ['male', 'boys', 'boy', 'male-only', 'boys-only'].includes(gender)
  );
}

function hasNoGradeOneEvidence(
  tags: Record<string, string>,
  name: string,
  school?: School
): boolean {
  if (school?.hasGrade1 === false) return true;
  if (
    tags.preschool === 'yes' ||
    tags.nursery === 'yes' ||
    tags.amenity === 'kindergarten' ||
    ['preschool', 'nursery', 'kindergarten'].includes((tags.school || '').toLowerCase()) ||
    tags['isced:level'] === '0' ||
    NO_GRADE_ONE_PATTERNS.some((pattern) => pattern.test(name))
  ) return true;

  const gradeText = tags.grades || tags['school:grades'] || tags.grade;
  if (!gradeText) return false;
  const grades = [...gradeText.matchAll(/\d+/g)].map(([, grade]) => Number(grade));
  return grades.length > 0 && !grades.includes(1);
}

function hasGovernmentSchoolEvidence(
  tags: Record<string, string>,
  school?: School
): boolean {
  const governmentValue = tags.government?.toLowerCase().trim() || '';
  if (['no', 'false', 'private', 'independent'].includes(governmentValue)) return false;

  const source = school?.source?.toLowerCase() || '';
  if (
    school?.id === 'sch-001' ||
    source.includes('moe provincial schools census') ||
    source.includes('national school outside moe provincial census scope')
  ) return true;

  const ownership = [
    tags.government,
    tags['operator:type'],
    tags['school:ownership'],
    tags.ownership,
    tags.operator,
    tags.owner,
  ].filter(Boolean).join(' ').toLowerCase().replace(/[-_]+/g, ' ');

  if (/\b(private|independent|non government)\b/.test(ownership)) return false;
  const officialSource = [tags.source, tags['source:website']].filter(Boolean).join(' ');
  if (/\bmoe\.gov\.lk\b/i.test(officialSource)) return true;
  return (
    governmentValue === 'yes' ||
    /\b(government|public|state|provincial|municipal|local authority|ministry of education|department of education)\b/.test(ownership)
  );
}

function isNonGovernmentOrNonSchoolFacility(
  tags: Record<string, string>,
  name: string
): boolean {
  const facilityDetails = [
    name,
    tags.name || '',
    tags['name:en'] || '',
    tags.description || '',
    tags.operator || '',
    tags.ownership || '',
    tags['school:ownership'] || '',
    tags['operator:type'] || '',
  ].join(' ');

  return NON_GOVERNMENT_OR_NON_SCHOOL_PATTERNS.some((pattern) =>
    pattern.test(facilityDetails)
  );
}

function inferSchoolGender(
  tags: Record<string, string>,
  name: string,
  school?: School
): School['gender'] {
  if (school?.gender) return school.gender;
  const gender = (tags.gender || tags['school:gender'] || '').toLowerCase();
  if (['male', 'boys', 'boy', 'male-only', 'boys-only'].includes(gender)) return 'Boys';
  if (['female', 'girls', 'girl', 'women', 'ladies'].includes(gender)) return 'Girls';
  if (['mixed', 'co-ed', 'coeducational', 'co-educational'].includes(gender)) return 'Mixed';
  if (/\b(girls?|ladies|women|female)\b/i.test(name)) return 'Girls';
  if (/\b(mixed|co[\s-]?ed(?:ucational)?)\b/i.test(name)) return 'Mixed';
  return undefined;
}

function inferHasGradeOne(
  tags: Record<string, string>,
  name: string,
  school?: School
): boolean | undefined {
  if (school?.hasGrade1 !== undefined) return school.hasGrade1;
  if (hasNoGradeOneEvidence(tags, name)) return false;
  const gradeText = tags.grades || tags['school:grades'] || tags.grade;
  if (!gradeText) return undefined;
  return [...gradeText.matchAll(/\d+/g)].some(([, grade]) => Number(grade) === 1);
}

function isEligibleCuratedSchool(school: School): boolean {
  if (school.isApproximate) return false;
  if (school.gender !== 'Girls' && school.gender !== 'Mixed') return false;
  if (isConfirmedBoysOnly({}, school.name, school)) return false;
  if (hasNoGradeOneEvidence({}, school.name, school)) return false;
  const source = school.source?.toLowerCase() || '';
  return (
    school.id === 'sch-001' ||
    source.includes('moe provincial schools census') ||
    source.includes('national school outside moe provincial census scope')
  );
}

export function isEligibleGovernmentSchool(
  tags: Record<string, string>,
  rawName: string
): boolean {
  const combined = [
    rawName,
    tags.name || '',
    tags['name:en'] || '',
    tags['name:ta'] || '',
    tags['name:si'] || '',
    tags.description || '',
  ].join(' ');

  const schoolMetadata = findCensusSchoolMatch(rawName);
  if (isNonGovernmentOrNonSchoolFacility(tags, combined)) return false;
  if (!hasGovernmentSchoolEvidence(tags, schoolMetadata)) return false;
  if (isConfirmedBoysOnly(tags, combined, schoolMetadata)) return false;
  if (hasNoGradeOneEvidence(tags, combined, schoolMetadata)) return false;
  const gender = inferSchoolGender(tags, combined, schoolMetadata);
  if (gender !== 'Girls' && gender !== 'Mixed') return false;

  const hasSchoolTag = tags.amenity === 'school' || tags.education === 'school' || tags.school === 'yes';
  const hasSchoolName = /\b(school|college|vidyalaya|vidyalayam|vidyalaya|maha\s+vidyalaya)\b/i.test(rawName);
  if ((!hasSchoolTag && !hasSchoolName) || (!hasSchoolName && !schoolMetadata)) return false;

  return true;
}

function inferSchoolType(name: string): SchoolType {
  const lower = name.toLowerCase();
  if (
    lower.includes('national') ||
    lower.includes('college') ||
    lower.includes('maha vidyalaya') ||
    lower.includes('central college')
  ) return '1AB';
  if (lower.includes('vidyalaya')) return '1C';
  if (lower.includes('primary') || lower.includes('junior')) return 'Type3';
  return 'Type2';
}

function inferMediums(tags: Record<string, string>): Medium[] {
  const name = (tags.name || '').toLowerCase();
  const nameTa = tags['name:ta'];
  const nameSi = tags['name:si'];
  const mediums: Medium[] = [];

  if (nameTa || name.includes('tamil') || name.includes('hindu') || name.includes('muslim') || /[\u0B80-\u0BFF]/.test(tags.name || '')) {
    mediums.push('Tamil');
  }
  if (nameSi || name.includes('sinhala') || name.includes('buddhist') || /[\u0D80-\u0DFF]/.test(tags.name || '')) {
    mediums.push('Sinhala');
  }

  mediums.push('English');

  if (mediums.length === 1 && mediums[0] === 'English') {
    mediums.unshift('Tamil', 'Sinhala');
  }

  return mediums;
}

function normalizeSchoolName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[&'’.,()\-/]/g, ' ')
    .replace(/\b(vidyalayam|vidyalaya|college|school|m\.v\.)\b/g, ' ')
    .replace(/\b(office|administration|admin|main|old|new|asraf|assembly|multi purpose|multipurpose|hall|building|block|campus|ground|toilet|canteen)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasSignificantNameOverlap(first: School, second: School): boolean {
  const firstName = normalizeSchoolName(first.name);
  const secondName = normalizeSchoolName(second.name);
  if (firstName.includes(secondName) || secondName.includes(firstName)) return true;
  const firstWords = new Set(firstName.split(' ').filter(Boolean));
  const secondWords = new Set(secondName.split(' ').filter(Boolean));
  const sharedWords = [...firstWords].filter((word) => secondWords.has(word)).length;
  return sharedWords / Math.max(firstWords.size, secondWords.size) > 0.6;
}

function isDuplicateSchoolRecord(first: School, second: School): boolean {
  const distance = computeStraightLineDistance(first, second);
  if (!hasSignificantNameOverlap(first, second)) return false;
  // Curated schools have precise coordinates; OSM schools are approximate.
  // Use a tighter threshold when comparing curated-to-curated.
  if (first.isLiveOsm && second.isLiveOsm) return distance <= 1000;
  if (first.isLiveOsm || second.isLiveOsm) return distance <= 300;
  return distance <= 150;
}

export async function fetchOsmSchoolsNear(
  location: Coordinates,
  radiusMeters: number
): Promise<{ schools: School[]; ok: boolean }> {
  const searchRadius = Math.max(radiusMeters, 200);

  try {
      const response = await fetchWithTimeout(
        '/api/osm-schools',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lat: location.lat, lng: location.lng, radius: searchRadius }),
        },
        70000
      );
      if (!response.ok) {
        console.error(`Live OSM API returned ${response.status}`);
        return { schools: [], ok: false };
      }

      const data = await response.json();
      const elements: OverpassElement[] = data.elements || [];
      const osmSchools: School[] = [];

      for (const el of elements) {
        const lat = el.lat ?? el.center?.lat;
        const lng = el.lon ?? el.center?.lon;
        const tags = el.tags || {};
        const rawName = tags['name:en'] || tags.name || tags['name:ta'] || tags['name:si'];
        if (!lat || !lng || !rawName) continue;
        const distanceFromSearch = computeStraightLineDistance(location, { lat, lng });
        if (distanceFromSearch > searchRadius) continue;
        const schoolMetadata = findCensusSchoolMatch(rawName);
        if (!isEligibleGovernmentSchool(tags, rawName)) continue;

        const street = tags['addr:street'] || tags['addr:place'] || '';
        const city = tags['addr:city'] || tags['addr:district'] || tags['addr:suburb'] || '';
        const address =
          schoolMetadata?.address ||
          [street, city].filter(Boolean).join(', ') ||
          `${rawName}, Sri Lanka`;

        const school: School = {
          id: schoolMetadata?.id || `osm-${el.type}-${el.id}`,
          name: schoolMetadata?.name || rawName,
          nameLocal: tags['name:ta'] || (tags.name !== rawName ? tags.name : undefined),
          address,
          lat,
          lng,
          medium: schoolMetadata?.medium || inferMediums(tags),
          type: schoolMetadata?.type || inferSchoolType(rawName),
          zone: schoolMetadata?.zone || tags['addr:district'] || 'Regional Education Zone',
          gender: inferSchoolGender(tags, rawName, schoolMetadata),
          yearSpan: schoolMetadata?.yearSpan,
          hasGrade1: inferHasGradeOne(tags, rawName, schoolMetadata),
          source: schoolMetadata?.source || 'OpenStreetMap mapped school location',
          contactPhone: tags.phone || tags['contact:phone'],
          isLiveOsm: true,
        };

        const osmDuplicate = osmSchools.find((existing) => isDuplicateSchoolRecord(existing, school));
        if (!osmDuplicate) {
          osmSchools.push(school);
        } else {
          console.warn(`Discarded duplicate live school: ${school.name} matches ${osmDuplicate.name}`);
        }
      }

      return { schools: osmSchools, ok: true };
  } catch (error) {
    console.error('Live OSM request failed:', error);
    return { schools: [], ok: false };
  }
}

export async function fetchSchools(
  nearLocation?: Coordinates,
  radiusMeters: number = 2000
): Promise<SchoolFetchStatus> {
  const schoolsMap = new Map<string, School>();
  let curatedListOk = false;
  let liveOsmOk = !nearLocation;

  // Prefer the API, but always have the bundled school list available offline.
  try {
    let staticSchools = bundledSchoolList;
    try {
      const res = await fetchWithTimeout(API_URL, undefined, 4000);
      if (!res.ok) throw new Error(`School API returned ${res.status}`);
      staticSchools = await res.json();
    } catch (err) {
      console.warn('API schools fetch failed; using bundled school data:', err);
    }

    curatedListOk = true;
    for (const s of staticSchools) {
      if (!schoolsMap.has(s.id) && isEligibleCuratedSchool(s)) {
        if (nearLocation) {
          const dist = computeStraightLineDistance(nearLocation, { lat: s.lat, lng: s.lng });
          if (dist > radiusMeters && s.id !== 'sch-001') continue;
        }
        schoolsMap.set(s.id, s);
      }
    }
  } catch (err) {
    console.error('Unable to load curated schools from API or bundled data:', err);
  }

  if (!schoolsMap.has('sch-001')) {
    schoolsMap.set('sch-001', {
      id: 'sch-001',
      name: "St. Cecilia's Girls' College",
      address: 'PM6V+MVQ, Mahilady Rd, Batticaloa, Sri Lanka',
      ...ST_CECILIA_REFERENCE,
      medium: ['Tamil', 'English'],
      type: '1AB',
      zone: 'Batticaloa',
      yearSpan: 'Grade 1-13',
      hasGrade1: true,
      gender: 'Girls',
      source: 'official school reference',
    });
  }

  // OSM is enrichment for schools not yet present in the generated census data.
  if (nearLocation) {
    try {
      const liveResult = await fetchOsmSchoolsNear(nearLocation, radiusMeters);
      liveOsmOk = liveResult.ok;
      for (const s of liveResult.schools) {
        // Check against ALL existing schools (curated + already-added OSM) to prevent duplicates
        const allExisting = Array.from(schoolsMap.values());
        const isDuplicate = allExisting.some((existing) => isDuplicateSchoolRecord(existing, s));
        if (isDuplicate) {
          console.log(`OSM duplicate skipped: ${s.name}`);
          continue;
        }
        if (!schoolsMap.has(s.id)) {
          schoolsMap.set(s.id, s);
        }
      }
    } catch (err) {
      console.warn('OSM enrichment skipped:', err);
    }
  }

  return {
    schools: Array.from(schoolsMap.values()),
    curatedListOk,
    liveOsmOk,
  };
}
