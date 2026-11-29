import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchSchools, isEligibleGovernmentSchool, ST_CECILIA_REFERENCE } from '../src/lib/schools.ts';
import { computeStraightLineDistance, fetchDrivingDistances } from '../src/lib/distance.ts';
import { fetchNearbyOsmElements } from '../api/osm-schools-data.ts';

async function main() {
  const nativeFetch = globalThis.fetch;
  // 1. Load data
  const data = JSON.parse(readFileSync('./data/schools.json', 'utf8'));
  const sourceSchools = JSON.parse(readFileSync('./scripts/schools-source.json', 'utf8'));
  console.log('1. Total schools in data:', data.length);
  const verifiedLocationMismatches = sourceSchools
    .filter((school: any) => school.verified_location)
    .filter((school: any) => {
      const appSchool = data.find((entry: any) => entry.name === school.name);
      return (
        !appSchool ||
        appSchool.isApproximate ||
        appSchool.lat !== school.verified_location.lat ||
        appSchool.lng !== school.verified_location.lng
      );
    });
  assert.deepEqual(
    verifiedLocationMismatches,
    [],
    'Every source-verified location must match a precise bundled school pin'
  );
  console.log(
    `1a. ${sourceSchools.filter((school: any) => school.verified_location).length} verified source locations match precise app pins`
  );

  // 2. Verify key schools are present
  const hindu = data.find((s: any) => s.name === 'HINDU COLLEGE');
  assert.ok(hindu, 'HINDU COLLEGE should be present');
  console.log('2. HINDU COLLEGE present:', hindu.name, '| Type:', hindu.type, '| Grade 1:', hindu.hasGrade1);

  const stjoseph = data.find((s: any) => s.name === "ST. JOSEPH'S COLLEGE");
  assert.ok(stjoseph, "ST. JOSEPH'S COLLEGE should be present");
  console.log('3. ST. JOSEPH\'S COLLEGE present:', stjoseph.name, '| Type:', stjoseph.type);

  const stcecilia = data.find((s: any) => s.id === 'sch-001');
  assert.ok(stcecilia, 'sch-001 should exist');
  console.log('4. sch-001:', stcecilia.name);

  const alighar = data.find((s: any) => s.name === 'ALIGHAR CENTRAL COLLEGE');
  assert.ok(alighar, 'Alighar Central College should be present');
  assert.equal(alighar.gender, 'Mixed', 'Alighar Central College is co-educational');
  assert.equal(alighar.isApproximate, false, 'Alighar Central College should use its verified map pin');
  assert.deepEqual(
    { lat: alighar.lat, lng: alighar.lng },
    { lat: 7.7777595, lng: 81.6036397 },
    'Alighar Central College should match its Eravur map listing'
  );
  console.log('4a. Alighar Central College included with its verified Eravur location');

  // 3. Mock fetch to return our full school list
  globalThis.fetch = async () => new Response(JSON.stringify(data), { status: 200 });

  // 4. Test fetchSchools
  const result = await fetchSchools(ST_CECILIA_REFERENCE, 1200);
  console.log('5. fetchSchools returned', result.schools.length, 'schools');
  assert.ok(
    result.schools.every((school: any) => !/hindu college|st\.?\s*michael'?s? college|methodist central college/i.test(school.name)),
    'Known boys schools should not appear in results'
  );
  assert.ok(
    result.schools.some((school: any) => school.name === "VINCENT GIRLS' HIGH SCHOOL"),
    'Precisely mapped Vincent Girls High School should appear inside the 1200m circle'
  );
  assert.ok(result.schools.every((school: any) => !school.isApproximate), 'Approximate locations should not be shown');
  assert.ok(
    result.schools.every((school: any) => school.gender === 'Girls' || school.gender === 'Mixed'),
    'Only girls and mixed schools should appear in results'
  );
  assert.ok(
    result.schools.every((school: any) =>
      school.id === 'sch-001' ||
      computeStraightLineDistance(ST_CECILIA_REFERENCE, school) <= 1000
    ),
    'Schools should be inside the St. Cecilia reference circle'
  );
  console.log('6. Only precisely located schools inside the reference circle are shown');

  globalThis.fetch = async () => { throw new Error('Simulated school API outage'); };
  const offlineResult = await fetchSchools(ST_CECILIA_REFERENCE, 1200);
  assert.equal(offlineResult.curatedListOk, true, 'Bundled school data should load when the API fails');
  assert.ok(
    offlineResult.schools.every((school: any) => !/hindu college|st\.?\s*michael'?s? college|methodist central college/i.test(school.name)),
    'Bundled results must also exclude known boys schools during an API outage'
  );
  assert.ok(
    offlineResult.schools.some((school: any) => school.name === "VINCENT GIRLS' HIGH SCHOOL"),
    'Bundled results should include the mapped girls school during an API outage'
  );
  console.log('6a. Bundled school data remains available and excludes boys schools when the API is offline');

  const batticaloaRadius = computeStraightLineDistance(
    ST_CECILIA_REFERENCE,
    { lat: 7.717, lng: 81.700 }
  );
  const batticaloaResult = await fetchSchools(ST_CECILIA_REFERENCE, batticaloaRadius);
  assert.deepEqual(
    batticaloaResult.schools.map((school: any) => school.id),
    ['sch-001', 'school-014', 'school-015', 'school-319'],
    'At the Batticaloa fallback radius, include only precisely mapped schools actually inside the circle'
  );
  console.log(
    `7. Batticaloa fallback radius ${Math.round(batticaloaRadius)}m shows St. Cecilia's, Anaipanthi Hindu Ladies, Arasady Pillayar Kanishta, and Vincent Girls' High School`
  );

  // 5. Verify no duplicates between curated and OSM
  const curated = result.schools.filter((s: any) => !s.isLiveOsm);
  const osm = result.schools.filter((s: any) => s.isLiveOsm);
  console.log('8. Curated:', curated.length, '| OSM:', osm.length);

  // Check for name-based duplicates
  const names = new Set<string>();
  let duplicates = 0;
  for (const s of result.schools) {
    if (names.has(s.name.toLowerCase())) {
      duplicates++;
      console.log('   DUPLICATE:', s.name);
    }
    names.add(s.name.toLowerCase());
  }
  assert.equal(duplicates, 0, 'No duplicate schools should exist');
  console.log('9. No duplicates found:', duplicates === 0);

  // 6. Test distance calculation
  const dist = computeStraightLineDistance({ lat: 0, lng: 0 }, { lat: 0, lng: 0 });
  assert.equal(dist, 0);
  const dist2 = computeStraightLineDistance({ lat: 0, lng: 0 }, { lat: 0, lng: 1 });
  assert.ok(Math.abs(dist2 - 111195) < 100);
  console.log('10. Distance calculation correct');

  // 7. Test driving distance with OSRM failure (estimate labeling)
  globalThis.fetch = async () => { throw new Error('Simulated routing outage'); };
  const testSchools = [{
    ...data[0],
    straightLineDistance: 1000,
    withinRadius: true,
    distanceBand: 'Within 1 km',
  }];
  const routed = await fetchDrivingDistances({ lat: 7.7, lng: 81.7 }, testSchools);
  assert.equal(routed[0].isEstimate, true, 'Should be marked as estimate');
  assert.equal(routed[0].drivingDistance, 1280, 'Should be 1.28x straight-line');
  console.log('11. Estimate flag:', routed[0].isEstimate, '| Distance:', routed[0].drivingDistanceText);

  // 8. Test OSM eligibility
  const eligible = isEligibleGovernmentSchool(
    { amenity: 'school', 'operator:type': 'public' },
    'Test Girls School'
  );
  assert.equal(eligible, true, 'Government girls schools should be eligible without gender tags');
  assert.equal(
    isEligibleGovernmentSchool(
      { amenity: 'school', 'operator:type': 'government' },
      'Government Mixed School'
    ),
    true,
    'Government mixed schools should be eligible without gender tags'
  );
  assert.equal(
    isEligibleGovernmentSchool(
      { amenity: 'school', 'operator:type': 'government' },
      'Unclassified Government School'
    ),
    false,
    'Government schools with unknown gender must not be included'
  );
  assert.equal(
    isEligibleGovernmentSchool({ amenity: 'school' }, 'Kallady Mugaththuwaram Vipulanantha Viddiyalam'),
    true,
    'Transliterated live school names should match their MoE census record'
  );
  assert.equal(
    isEligibleGovernmentSchool({ amenity: 'school' }, 'Vivekananda Girls School'),
    true,
    'Known local girls school aliases should resolve to Grade 1 census metadata'
  );
  assert.equal(
    isEligibleGovernmentSchool({ amenity: 'school', gender: 'male' }, 'Kallady Mugaththuwaram Vipulanantha Viddiyalam'),
    false,
    'Live gender tags identifying a boys school should be excluded'
  );
  assert.equal(
    isEligibleGovernmentSchool({ amenity: 'school' }, 'Unspecified School'),
    false,
    'Unclassified schools without evidence of government ownership must be excluded'
  );
  assert.equal(
    isEligibleGovernmentSchool(
      { amenity: 'school', source: 'https://moe.gov.lk', gender: 'mixed' },
      'Kudiyiruppu Kalaimagal Maha Vidyalayam'
    ),
    true,
    'Schools mapped from the Ministry of Education source should be included'
  );
  assert.equal(
    isEligibleGovernmentSchool({ amenity: 'school' }, 'BT/Kokkaddicholai R.K.M.V'),
    true,
    'Kokkaddicholai R.K.M.V should resolve to its MoE census record'
  );
  assert.equal(
    isEligibleGovernmentSchool(
      { amenity: 'school', 'operator:type': 'government' },
      'Unspecified Girls School'
    ),
    true,
    'Government schools with unknown grade metadata should remain included'
  );
  assert.equal(
    isEligibleGovernmentSchool(
      { amenity: 'school', 'operator:type': 'government', grades: '2-13' },
      'Grade Two School'
    ),
    false,
    'Schools explicitly starting after Grade 1 should be excluded'
  );
  assert.equal(
    isEligibleGovernmentSchool(
      { amenity: 'school', 'operator:type': 'government' },
      'Nursery School'
    ),
    false,
    'Schools explicitly identified as nursery-only should be excluded'
  );
  assert.equal(
    isEligibleGovernmentSchool(
      { amenity: 'school', 'operator:type': 'government' },
      'Pre School'
    ),
    false,
    'Schools explicitly identified as pre-schools should be excluded'
  );
  assert.equal(
    isEligibleGovernmentSchool(
      { amenity: 'school', 'operator:type': 'private' },
      'Unknown International School'
    ),
    false,
    'Private and international schools must not be included'
  );
  assert.equal(
    isEligibleGovernmentSchool(
      { amenity: 'school', 'operator:type': 'private' },
      'Batticaloa Private Academy'
    ),
    false,
    'Private academies must not be included'
  );
  assert.equal(
    isEligibleGovernmentSchool({ amenity: 'school', government: 'no' }, 'Unknown School'),
    false,
    'Schools explicitly tagged as non-government must not be included'
  );
  assert.equal(
    isEligibleGovernmentSchool({ amenity: 'school' }, 'Batticaloa Tuition Center'),
    false,
    'Tuition centers must not be included'
  );
  assert.equal(
    isEligibleGovernmentSchool(
      { amenity: 'school', operator: 'Ministry of Education' },
      'Batticaloa Zonal Education Office'
    ),
    false,
    'Education offices and other facilities are not schools'
  );
  assert.equal(
    isEligibleGovernmentSchool({ amenity: 'school' }, 'Bt/ Anaipanthi RKM Girls Maha Vidyalayam'),
    true
  );
  assert.equal(isEligibleGovernmentSchool({ amenity: 'school' }, 'sevastiyan school'), true);
  assert.equal(isEligibleGovernmentSchool({ amenity: 'school' }, 'Bt/Kottamunai K.V'), true);
  console.log('12. Live results require government evidence and exclude confirmed boys/no-Grade-1 schools');
  for (const name of ['Hindu College', "St. Michael's College", 'Methodist Central College']) {
    assert.equal(
      isEligibleGovernmentSchool({ amenity: 'school' }, name),
      false,
      `${name} should be excluded as a boys school`
    );
  }
  console.log('13. Named boys schools are excluded from live OSM results');

  const originalFetch = globalThis.fetch;
  const osmMapFixture = `
    <osm>
      <node id="1" lat="7.71" lon="81.69"/>
      <node id="2" lat="7.72" lon="81.69"/>
      <node id="3" lat="7.72" lon="81.70"/>
      <way id="42">
        <nd ref="1"/><nd ref="2"/><nd ref="3"/>
        <tag k="amenity" v="school"/>
        <tag k="name" v="Girls &amp; Mixed School"/>
      </way>
    </osm>
  `;
  let failedTileFixtureCount = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname.includes('overpass')) {
      return new Response('Overpass unavailable', { status: 503 });
    }
    if (url.hostname === 'api.openstreetmap.org') {
      return new Response(osmMapFixture, { status: 200 });
    }
    throw new Error(`Unexpected request to ${url.hostname}`);
  };
  try {
    const fallbackElements = await fetchNearbyOsmElements(ST_CECILIA_REFERENCE, 1200);
    const mappedSchool = fallbackElements.find((element) => element.id === 42);
    assert.equal(mappedSchool?.tags.name, 'Girls & Mixed School');
    assert.ok(mappedSchool?.center, 'OSM map fallback should compute a center for mapped school ways');
    console.log('14. OpenStreetMap map fallback works when all Overpass endpoints fail');
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname.includes('overpass')) {
      return new Response('Overpass unavailable', { status: 503 });
    }
    if (url.hostname === 'api.openstreetmap.org') {
      failedTileFixtureCount += 1;
      if (failedTileFixtureCount === 1) {
        return new Response('One OSM tile unavailable', { status: 503 });
      }
      return new Response(osmMapFixture, { status: 200 });
    }
    throw new Error(`Unexpected request to ${url.hostname}`);
  };
  try {
    const partialFallback = await fetchNearbyOsmElements(ST_CECILIA_REFERENCE, 2300);
    assert.ok(
      partialFallback.some((element) => element.id === 42),
      'Successful map tiles should still provide schools when another tile fails'
    );
    console.log('14a. Successful OSM map tiles remain available when another tile fails');
  } finally {
    globalThis.fetch = originalFetch;
  }

  let extendedFallbackTileCount = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname.includes('overpass')) {
      return new Response('Overpass unavailable', { status: 503 });
    }
    if (url.hostname === 'api.openstreetmap.org') {
      extendedFallbackTileCount += 1;
      return new Response(osmMapFixture, { status: 200 });
    }
    throw new Error(`Unexpected request to ${url.hostname}`);
  };
  try {
    const extendedFallback = await fetchNearbyOsmElements(ST_CECILIA_REFERENCE, 4000);
    assert.ok(
      extendedFallback.some((element) => element.id === 42),
      'OSM map fallback must remain available when Overpass fails beyond 3 km'
    );
    assert.ok(
      extendedFallbackTileCount > 1,
      'A larger radius must query enough map tiles to cover the full search area'
    );
    console.log('14b. OpenStreetMap map fallback covers radii above 3 km');
  } finally {
    globalThis.fetch = originalFetch;
  }

  const largeRadiusOverpassQueries: string[] = [];
  const managedOverpassPaths: string[] = [];
  const originalOverpassApiKey = process.env.OVERPASS_CH_API_KEY;
  process.env.OVERPASS_CH_API_KEY = 'test-api-key';
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === 'api.overpass.ch') {
      managedOverpassPaths.push(url.pathname);
      largeRadiusOverpassQueries.push(url.searchParams.get('data') || '');
      return new Response(JSON.stringify({ elements: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected request to ${url.hostname}`);
  };
  try {
    await fetchNearbyOsmElements(ST_CECILIA_REFERENCE, 100000);
    const uniqueQueries = [...new Set(largeRadiusOverpassQueries)];
    assert.equal(uniqueQueries.length, 1, 'Managed large-radius searches should use one query');
    assert.equal(managedOverpassPaths.length, 1, 'A managed search should use one request to respect its free-tier concurrency limit');
    assert.ok(
      managedOverpassPaths.every((path) => path === '/v1/test-api-key/interpreter'),
      'The managed API key should be used only in server-side Overpass requests'
    );
    assert.match(
      uniqueQueries[0],
      /nwr\["amenity"="school"\]\(-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+\)/,
      'A 100 km search must use a full-radius Overpass bounding box'
    );
    const bounds = uniqueQueries.map((query) =>
      query.match(/nwr\["amenity"="school"\]\(([^)]+)\)/)?.[1].split(',').map(Number)
    );
    assert.ok(bounds.every((box) => box?.length === 4), 'Each query should include numeric bounding coordinates');
    const allBounds = bounds as number[][];
    assert.ok(
      Math.min(...allBounds.map((box) => box[0])) < ST_CECILIA_REFERENCE.lat - 0.8 &&
      Math.max(...allBounds.map((box) => box[2])) > ST_CECILIA_REFERENCE.lat + 0.8,
      'The combined live queries must extend beyond the old 25 km cap to cover 100 km'
    );
    console.log('14c. Live Overpass queries preserve a 100 km search radius');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalOverpassApiKey === undefined) {
      delete process.env.OVERPASS_CH_API_KEY;
    } else {
      process.env.OVERPASS_CH_API_KEY = originalOverpassApiKey;
    }
  }

  const liveSchoolFixtures = [
    { type: 'way', id: 1, center: { lat: 7.7117, lon: 81.695 }, tags: { amenity: 'school', name: "St.Cecilia's Convent" } },
    { type: 'way', id: 2, center: { lat: 7.7093, lon: 81.6942 }, tags: { amenity: 'school', name: 'Bt/ Anaipanthi RKM Girls Maha Vidyalayam' } },
    { type: 'way', id: 3, center: { lat: 7.7059, lon: 81.713 }, tags: { amenity: 'school', name: 'Vivekananda Girls School' } },
    { type: 'way', id: 4, center: { lat: 7.7094, lon: 81.7152 }, tags: { amenity: 'school', name: 'Sakthi Vidyalaya' } },
    { type: 'way', id: 5, center: { lat: 7.7255, lon: 81.712 }, tags: { amenity: 'school', name: 'Puthumugathuwaram St. Ignatius Vidyalayam' } },
    { type: 'way', id: 6, center: { lat: 7.7204, lon: 81.7042 }, tags: { amenity: 'school', name: 'sevastiyan school' } },
    { type: 'way', id: 7, center: { lat: 7.724, lon: 81.698 }, tags: { amenity: 'school', name: 'Bt\\Kottamunai K.V' } },
    { type: 'way', id: 8, center: { lat: 7.7321, lon: 81.6786 }, tags: { amenity: 'school', name: 'Urani Saraswathi Vidyalaya' } },
    { type: 'way', id: 9, center: { lat: 7.7354, lon: 81.6937 }, tags: { amenity: 'school', name: 'Mamangeswarar School' } },
    { type: 'way', id: 10, center: { lat: 7.7206, lon: 81.698 }, tags: { amenity: 'school', name: 'Hindu College' } },
    { type: 'way', id: 11, center: { lat: 7.7185, lon: 81.7128 }, tags: { amenity: 'school', name: 'Kallady Mugaththuwaram Vipulanantha Viddiyalam' } },
    { type: 'way', id: 13, center: { lat: 7.7062, lon: 81.7151 }, tags: { amenity: 'school', name: 'Shivananda Vidyalaya', 'operator:type': 'public' } },
    { type: 'way', id: 14, center: { lat: 7.7263, lon: 81.693 }, tags: { amenity: 'school', name: 'Zahira Vidyalaya', 'operator:type': 'public' } },
    { type: 'way', id: 15, center: { lat: 7.7146, lon: 81.6967 }, tags: { amenity: 'school', name: 'Unclassified Community School', gender: 'mixed', 'operator:type': 'public' } },
    { type: 'way', id: 16, center: { lat: 7.7147, lon: 81.6968 }, tags: { amenity: 'school', name: 'Unknown International School', 'operator:type': 'private' } },
    { type: 'way', id: 17, center: { lat: 7.7148, lon: 81.6969 }, tags: { amenity: 'school', name: 'Nursery School', 'operator:type': 'public' } },
    { type: 'way', id: 18, center: { lat: 7.7149, lon: 81.697 }, tags: { amenity: 'school', name: 'Grade Two School', grades: '2-13', 'operator:type': 'public' } },
    { type: 'way', id: 19, center: { lat: 7.7212, lon: 81.6962 }, tags: { amenity: 'school', name: 'School Outside Circle', 'operator:type': 'public' } },
    { type: 'way', id: 20, center: { lat: 8.15, lon: 81.6962 }, tags: { amenity: 'school', name: 'Distant Community School', gender: 'mixed', 'operator:type': 'public' } },
    { type: 'way', id: 21, center: { lat: 8.62, lon: 81.6962 }, tags: { amenity: 'school', name: 'School Outside 100 km Circle', 'operator:type': 'public' } },
    { type: 'way', id: 22, center: { lat: 7.715, lon: 81.697 }, tags: { amenity: 'school', name: 'Batticaloa Tuition Center' } },
    { type: 'way', id: 23, center: { lat: 7.7151, lon: 81.6971 }, tags: { amenity: 'school', name: 'Youth Club' } },
  ];
  let requestedLiveRadius: number | undefined;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === '/api/schools') return new Response(JSON.stringify(data), { status: 200 });
    if (url === '/api/osm-schools') {
      requestedLiveRadius = JSON.parse(String(init?.body || '{}')).radius;
      return new Response(JSON.stringify({ elements: liveSchoolFixtures }), { status: 200 });
    }
    throw new Error(`Unexpected request to ${url}`);
  };
  try {
    const liveResult = await fetchSchools(ST_CECILIA_REFERENCE, 3000);
    const liveNames = new Set(liveResult.schools.map((school) => school.name));
    for (const name of [
      "ANAIPANTHY HINDU LADIES COLLEGE",
      "BATTICALOA VIVEKANADA LADIES' COLLEGE KALLADY UPPODAI",
      'KALLADY VELOOR SRI SHAKTHI VIDYALAYAM KALLADY VELOOR',
      'KALLADY MUGATHUWARAM VIPULANANDA VIDYALAYAM',
      'PUTHUMUHATHUWARAM ST. IGNATIOUS VIDYALAYAM DUTCHBAR',
      'ST. SEBESTIAN TAMIL VIDYALAYAM SEBESTIAN STREET',
      'KODDAIMUNAI KANISHTA VIDYALAYAM RAILWAY STATION ROAD',
      'URANI SARASWATHY VIDYALAYAM PERIYA URANY',
      'SRI MAMANGESWARAR VIDYALAYAM MAMANGAM',
    ]) {
      assert.ok(liveNames.has(name), `Live OSM locations should match girls/mixed census school ${name}`);
    }
    assert.ok(
      !liveResult.schools.some((school) => /hindu college|st\.?\s*michael'?s? college/i.test(school.name)),
      'Girls/mixed reconciliation must still exclude named boys schools'
    );
    assert.ok(
      !liveResult.schools.some((school) =>
        school.name === 'Shivananda Vidyalaya' || school.name === 'Zahira Vidyalaya'
      ),
      'Live schools with unknown gender must be excluded'
    );
    assert.ok(
      !liveResult.schools.some((school) =>
        /unknown international school|tuition center|youth club/i.test(school.name)
      ),
      'Private schools, tuition centers, and clubs must not appear in live results'
    );
    assert.ok(
      !liveResult.schools.some((school) => school.name === 'Zonal Education office'),
      'Education offices must not appear as schools'
    );
    assert.ok(
      !liveResult.schools.some((school) => /nursery school|grade two school/i.test(school.name)),
      'Schools with explicit no-Grade-1 evidence must be excluded'
    );
    assert.ok(
      liveResult.schools.some((school) =>
        school.name === 'KALLADY VELOOR SRI SHAKTHI VIDYALAYAM KALLADY VELOOR' &&
        school.id === 'school-019' &&
        school.gender === 'Mixed' &&
        school.hasGrade1 === true
      ),
      'Sakthi Vidyalaya must resolve to its correct Grade 1 mixed Kallady census school'
    );
    assert.equal(liveResult.liveOsmOk, true);
    console.log('15. Live map locations reconcile to the named girls/mixed census schools');

    const shortRadiusResult = await fetchSchools(ST_CECILIA_REFERENCE, 750);
    assert.deepEqual(
      shortRadiusResult.schools.map((school) => school.id).sort(),
      ['osm-way-15', 'sch-001', 'school-014', 'school-319'],
      'At a 750m St. Cecilia circle, include verified government schools and exclude private schools and schools outside its exact boundary'
    );
    console.log('16. Verified girls and mixed schools inside the unchanged 750m circle are included');

    const hundredKmResult = await fetchSchools(ST_CECILIA_REFERENCE, 100000);
    assert.equal(requestedLiveRadius, 100000, 'The live API must receive the full home-derived 100 km radius');
    assert.ok(
      hundredKmResult.schools.some((school) => school.name === 'Distant Community School'),
      'Mapped eligible schools within 100 km must remain in the search results'
    );
    assert.ok(
      !hundredKmResult.schools.some((school) => school.name === 'School Outside 100 km Circle'),
      'Mapped schools beyond the 100 km circle must still be excluded'
    );
    console.log('17. A 100 km live search preserves the full radius and exact boundary');
  } finally {
    globalThis.fetch = nativeFetch;
  }

  console.log('');
  console.log('ALL CHECKS PASSED!');
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err.message);
  process.exit(1);
});