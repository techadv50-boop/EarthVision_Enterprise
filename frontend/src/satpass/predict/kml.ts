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
    const outer = child(poly, 'outerboundaryis');
    const nodes = outer ? all(outer, 'coordinates') : all(poly, 'coordinates').slice(0, 1);
    const ring = closeRing(parseCoords(nodes.map((node) => node.textContent || '').join(' ')));
    if (ring.length >= 4) found.push({ type: 'Polygon', coordinates: [ring] });
  }
  for (const ringNode of owned(pm, 'linearring')) {
    if (ancestorIs(ringNode, pm, 'polygon')) continue;
    const ring = closeRing(parseCoords(all(ringNode, 'coordinates').map((node) => node.textContent || '').join(' ')));
    if (ring.length >= 4) found.push({ type: 'Polygon', coordinates: [ring] });
  }
  if (!found.some((geometry) => geometry.type === 'Polygon')) {
    for (const box of [...owned(pm, 'latlonbox'), ...owned(pm, 'latlonaltbox')]) {
      if (ancestorIs(box, pm, 'region')) continue;
      const north = numberChild(box, 'north');
      const south = numberChild(box, 'south');
      const east = numberChild(box, 'east');
      const west = numberChild(box, 'west');
      if (north == null || south == null || east == null || west == null) continue;
      found.push(boxPolygon(north, south, east, west));
    }
    for (const quad of owned(pm, 'latlonquad')) {
      const ring = closeRing(parseCoords(all(quad, 'coordinates').map((node) => node.textContent || '').join(' ')));
      if (ring.length >= 4) found.push({ type: 'Polygon', coordinates: [ring] });
    }
  }
  return found;
}

function numberChild(el: Element, name: string): number | null {
  const node = child(el, name);
  if (!node) return null;
  const value = Number((node.textContent || '').trim());
  return Number.isFinite(value) ? value : null;
}

function ancestorIs(node: Element, stop: Element, name: string): boolean {
  let parent = node.parentElement;
  while (parent && parent !== stop) {
    if (localName(parent) === name) return true;
    parent = parent.parentElement;
  }
  return false;
}

function boxPolygon(north: number, south: number, east: number, west: number): GeoJSON.Polygon {
  return {
    type: 'Polygon',
    coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
  };
}

/** KML written by Earth often hides the area in a LatLonBox, or breaks XML with HTML in the description. */
function relaxKml(text: string): string {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/&nbsp;|&#160;|&#x0*a0;/gi, ' ')
    .replace(/<(?:description|snippet|BalloonStyle)\b[^>]*>[\s\S]*?<\/(?:description|snippet|BalloonStyle)>/gi, '')
    .replace(/&(?!(?:amp|lt|gt|quot|apos|#)\b)/g, '&amp;');
}

function featuresFromXml(text: string): GeoJSON.Feature[] {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (!doc.documentElement || localName(doc.documentElement) === 'parsererror') return [];
  const root = doc.documentElement;
  const placemarks = all(root, 'placemark');
  const overlays = [...all(root, 'groundoverlay'), ...all(root, 'photooverlay')].filter((node) => {
    let parent = node.parentElement;
    while (parent) {
      if (localName(parent) === 'placemark') return false;
      parent = parent.parentElement;
    }
    return true;
  });
  const hosts = placemarks.length || overlays.length ? [...placemarks, ...overlays] : [root];
  const features: GeoJSON.Feature[] = [];
  for (const host of hosts) {
    const name = child(host, 'name')?.textContent?.trim() || '';
    for (const geometry of geometriesFromPlacemark(host)) {
      features.push({ type: 'Feature', properties: { name }, geometry });
    }
  }
  return features;
}

function tagBlocks(text: string, tag: string): { body: string; index: number }[] {
  const re = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'gi');
  return [...text.matchAll(re)].map((match) => ({ body: match[1], index: match.index ?? 0 }));
}

function insideRegion(text: string, index: number): boolean {
  const before = text.slice(0, index);
  const opens = before.match(/<(?:\w+:)?Region\b/gi)?.length ?? 0;
  const closes = before.match(/<\/(?:\w+:)?Region>/gi)?.length ?? 0;
  return opens > closes;
}

function nameNear(text: string, index: number): string {
  const prev = text.slice(Math.max(0, index - 600), index);
  const names = [...prev.matchAll(/<(?:\w+:)?name\b[^>]*>([^<]*)<\/(?:\w+:)?name>/gi)];
  return names[names.length - 1]?.[1]?.trim() || '';
}

/** Last resort when the file is not well-formed XML but still has KML tags. */
function featuresFromLoose(text: string): GeoJSON.Feature[] {
  const features: GeoJSON.Feature[] = [];
  const push = (index: number, geometry: GeoJSON.Geometry) => {
    features.push({ type: 'Feature', properties: { name: nameNear(text, index) }, geometry });
  };
  for (const block of tagBlocks(text, 'Polygon')) {
    const ring = closeRing(parseCoords(block.body));
    if (ring.length >= 4) push(block.index, { type: 'Polygon', coordinates: [ring] });
  }
  if (!features.some((feature) => feature.geometry.type === 'Polygon')) {
    for (const block of tagBlocks(text, 'LinearRing')) {
      const ring = closeRing(parseCoords(block.body));
      if (ring.length >= 4) push(block.index, { type: 'Polygon', coordinates: [ring] });
    }
  }
  for (const block of tagBlocks(text, 'LineString')) {
    const line = parseCoords(block.body);
    if (line.length >= 2) push(block.index, { type: 'LineString', coordinates: line });
  }
  for (const block of tagBlocks(text, 'Point')) {
    const point = parseCoords(block.body)[0];
    if (point) push(block.index, { type: 'Point', coordinates: point });
  }
  if (!features.some((feature) => feature.geometry.type === 'Polygon')) {
    for (const tag of ['LatLonBox', 'LatLonAltBox', 'LatLonQuad']) {
      for (const block of tagBlocks(text, tag)) {
        if (insideRegion(text, block.index)) continue;
        if (tag === 'LatLonQuad') {
          const ring = closeRing(parseCoords(block.body));
          if (ring.length >= 4) push(block.index, { type: 'Polygon', coordinates: [ring] });
          continue;
        }
        const pick = (name: string) => {
          const match = block.body.match(new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>\\s*(-?\\d+(?:\\.\\d+)?)`, 'i'));
          return match ? Number(match[1]) : NaN;
        };
        const north = pick('north');
        const south = pick('south');
        const east = pick('east');
        const west = pick('west');
        if ([north, south, east, west].every(Number.isFinite)) push(block.index, boxPolygon(north, south, east, west));
      }
    }
  }
  return features;
}

export function parseKmlToGeoJSON(kmlText: string): GeoJSON.FeatureCollection {
  const fromXml = featuresFromXml(relaxKml(kmlText));
  const features = fromXml.length ? fromXml : featuresFromLoose(kmlText);
  return { type: 'FeatureCollection', features };
}

function zipNumber(bytes: Uint8Array, offset: number, size: 2 | 4): number {
  if (size === 2) return bytes[offset] | (bytes[offset + 1] << 8);
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** Pull every .kml member out of a KMZ (or a .kml file that is really a zip). */
export async function kmlTextsFromZip(bytes: Uint8Array): Promise<string[]> {
  let eocd = -1;
  const min = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const count = zipNumber(bytes, eocd + 10, 2);
  let offset = zipNumber(bytes, eocd + 16, 4);
  const entries: { name: string; method: number; size: number; local: number }[] = [];
  for (let i = 0; i < count && offset + 46 <= bytes.length; i += 1) {
    if (zipNumber(bytes, offset, 4) !== 0x02014b50) break;
    const method = zipNumber(bytes, offset + 10, 2);
    const size = zipNumber(bytes, offset + 20, 4);
    const nameLen = zipNumber(bytes, offset + 28, 2);
    const extraLen = zipNumber(bytes, offset + 30, 2);
    const commentLen = zipNumber(bytes, offset + 32, 2);
    const local = zipNumber(bytes, offset + 42, 4);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    entries.push({ name, method, size, local });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  const kml = entries.filter((entry) => entry.name.toLowerCase().endsWith('.kml') && !entry.name.endsWith('/'));
  kml.sort((a, b) => Number(b.name.toLowerCase().endsWith('doc.kml')) - Number(a.name.toLowerCase().endsWith('doc.kml')));
  const texts: string[] = [];
  for (const entry of kml) {
    if (zipNumber(bytes, entry.local, 4) !== 0x04034b50) continue;
    const nameLen = zipNumber(bytes, entry.local + 26, 2);
    const extraLen = zipNumber(bytes, entry.local + 28, 2);
    const start = entry.local + 30 + nameLen + extraLen;
    const compressed = bytes.slice(start, start + entry.size);
    const raw = entry.method === 0 ? compressed : entry.method === 8 ? await inflateRaw(compressed) : null;
    if (raw) texts.push(decodeKmlBytes(raw));
  }
  return texts;
}

export async function kmlBytesToGeoJSON(bytes: Uint8Array): Promise<GeoJSON.FeatureCollection> {
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const features: GeoJSON.Feature[] = [];
    for (const text of await kmlTextsFromZip(bytes)) features.push(...parseKmlToGeoJSON(text).features);
    return { type: 'FeatureCollection', features };
  }
  return parseKmlToGeoJSON(decodeKmlBytes(bytes));
}
