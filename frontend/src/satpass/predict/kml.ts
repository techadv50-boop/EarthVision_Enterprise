export const KML_PARSE_ERROR = 'Could not parse KML. Try a GeoJSON/shapefile, or a simpler KML.';

export function decodeKmlBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes).replace(/^\uFEFF/, '');
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes).replace(/^\uFEFF/, '');
  }
  return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
}

const PAIR = /(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*,\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

/** Parse KML coordinates. Accepts "lon,lat", "lon, lat, alt", and newline-separated tuples. */
function parseCoords(text: string): number[][] {
  const out: number[][] = [];
  const source = text.replace(/^\uFEFF/, '');
  for (const match of source.matchAll(PAIR)) {
    const lon = Number(match[1]);
    const lat = Number(match[2]);
    if (Number.isFinite(lon) && Number.isFinite(lat)) out.push([lon, lat]);
  }
  if (out.length) return out;
  const nums = source.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)?.map(Number) ?? [];
  const step = nums.length >= 3 && nums.length % 3 === 0 ? 3 : 2;
  for (let i = 0; i + 1 < nums.length; i += step) {
    if (Number.isFinite(nums[i]) && Number.isFinite(nums[i + 1])) out.push([nums[i], nums[i + 1]]);
  }
  return out;
}

function localName(el: Element): string {
  return (el.localName || el.tagName || '').replace(/^.*:/, '').toLowerCase();
}

function child(el: Element, name: string): Element | undefined {
  return [...el.children].find((c) => localName(c) === name);
}

function all(el: Element, name: string): Element[] {
  return [...el.getElementsByTagName('*')].filter((c) => localName(c) === name) as Element[];
}

/** Elements of this kind that belong to `root`, not to a placemark nested inside it. */
function owned(root: Element, name: string): Element[] {
  return all(root, name).filter((node) => {
    let parent = node.parentElement;
    while (parent && parent !== root) {
      if (localName(parent) === 'placemark') return false;
      parent = parent.parentElement;
    }
    return true;
  });
}

function closeRing(ring: number[][]): number[][] {
  if (ring.length < 3) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
  return ring;
}

function geometriesFromPlacemark(pm: Element): GeoJSON.Geometry[] {
  const found: GeoJSON.Geometry[] = [];
  for (const point of owned(pm, 'point')) {
    const c = parseCoords(child(point, 'coordinates')?.textContent || all(point, 'coordinates')[0]?.textContent || '');
    if (c[0]) found.push({ type: 'Point', coordinates: c[0] });
  }
  for (const line of owned(pm, 'linestring')) {
    const c = parseCoords(child(line, 'coordinates')?.textContent || all(line, 'coordinates')[0]?.textContent || '');
    if (c.length >= 2) found.push({ type: 'LineString', coordinates: c });
  }
  for (const track of [...owned(pm, 'track'), ...owned(pm, 'multitrack')]) {
    const fromCoord = all(track, 'coord')
      .map((node) => (node.textContent || '').trim().split(/[\s,]+/).map(Number))
      .filter((p) => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
      .map((p) => [p[0], p[1]]);
    const c = fromCoord.length >= 2 ? fromCoord : parseCoords(track.textContent || '');
    if (c.length >= 2) found.push({ type: 'LineString', coordinates: c });
  }
  for (const poly of owned(pm, 'polygon')) {
    const outer = child(poly, 'outerboundaryis') || poly;
    const ring = closeRing(parseCoords(all(outer, 'coordinates')[0]?.textContent || ''));
    if (ring.length >= 4) found.push({ type: 'Polygon', coordinates: [ring] });
  }
  return found;
}

export function parseKmlToGeoJSON(kmlText: string): GeoJSON.FeatureCollection {
  const doc = new DOMParser().parseFromString(kmlText.replace(/^\uFEFF/, ''), 'text/xml');
  if (!doc.documentElement || localName(doc.documentElement) === 'parsererror') {
    return { type: 'FeatureCollection', features: [] };
  }
  const features: GeoJSON.Feature[] = [];
  const placemarks = all(doc.documentElement, 'placemark');
  const hosts = placemarks.length ? placemarks : [doc.documentElement];
  for (const pm of hosts) {
    const name = child(pm, 'name')?.textContent?.trim() || '';
    for (const geometry of geometriesFromPlacemark(pm)) {
      features.push({ type: 'Feature', properties: { name }, geometry });
    }
  }
  return { type: 'FeatureCollection', features };
}
