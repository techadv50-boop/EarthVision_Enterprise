export interface Landmark {
  name: string;
  lat: number;
  lon: number;
  kind: 'city' | 'port' | 'station';
  /** Leaflet zoom where the name first appears. */
  minZoom: number;
  /** Cesium camera distance, in meters, beyond which the name hides. */
  maxDistance: number;
}

const city = (name: string, lat: number, lon: number, minZoom: number, maxDistance: number): Landmark => ({
  name,
  lat,
  lon,
  kind: 'city',
  minZoom,
  maxDistance,
});

/** A port named on the wide view of Pakistan and India. */
const port = (name: string, lat: number, lon: number, minZoom = 4, maxDistance = 8_000_000): Landmark => ({
  name,
  lat,
  lon,
  kind: 'port',
  minZoom,
  maxDistance,
});

/** The coastline names that stay readable on the opening view. */
const majorPort = (name: string, lat: number, lon: number): Landmark => port(name, lat, lon, 0, 22_000_000);

/** A naval air station. The mark stays on land, inland of the drawn shore. */
const station = (name: string, lat: number, lon: number): Landmark => ({
  name,
  lat,
  lon,
  kind: 'station',
  minZoom: 0,
  maxDistance: 22_000_000,
});

/** Cities, plus the named ports on the India coast and two naval air stations. */
export const LANDMARKS: Landmark[] = [
  city('London', 51.51, -0.13, 0, 22_000_000),
  city('Paris', 48.86, 2.35, 0, 22_000_000),
  city('Cairo', 30.04, 31.24, 0, 22_000_000),
  city('Istanbul', 41.01, 28.98, 0, 22_000_000),
  city('Moscow', 55.75, 37.62, 0, 22_000_000),
  city('Tehran', 35.69, 51.39, 0, 22_000_000),
  city('Riyadh', 24.71, 46.68, 0, 22_000_000),
  city('Dubai', 25.2, 55.27, 0, 22_000_000),
  city('Beijing', 39.9, 116.41, 0, 22_000_000),
  city('Tokyo', 35.68, 139.69, 0, 22_000_000),
  city('Singapore', 1.35, 103.82, 0, 22_000_000),
  city('Jakarta', -6.21, 106.85, 0, 22_000_000),
  city('Sydney', -33.87, 151.21, 0, 22_000_000),
  city('New York', 40.71, -74.01, 0, 22_000_000),
  city('Washington', 38.91, -77.04, 2, 8_000_000),
  city('Los Angeles', 34.05, -118.24, 0, 22_000_000),
  city('Sao Paulo', -23.55, -46.63, 0, 22_000_000),
  city('Lagos', 6.52, 3.38, 0, 22_000_000),
  city('Nairobi', -1.29, 36.82, 0, 22_000_000),

  city('Islamabad', 33.69, 73.04, 2, 8_000_000),
  city('Lahore', 31.52, 74.36, 3, 5_000_000),
  city('Peshawar', 34.02, 71.58, 3, 5_000_000),
  city('Quetta', 30.18, 67.0, 3, 5_000_000),
  city('Multan', 30.2, 71.47, 3, 5_000_000),
  city('Karachi', 24.86, 67.01, 5, 3_000_000),
  city('Delhi', 28.61, 77.21, 0, 22_000_000),
  city('Jaipur', 26.91, 75.79, 3, 5_000_000),
  city('Ahmedabad', 23.02, 72.57, 3, 5_000_000),
  city('Lucknow', 26.85, 80.95, 3, 5_000_000),
  city('Mumbai', 19.08, 72.88, 5, 3_000_000),
  city('Hyderabad', 17.39, 78.49, 3, 5_000_000),
  city('Bengaluru', 12.97, 77.59, 3, 5_000_000),
  city('Chennai', 13.09, 80.27, 5, 3_000_000),
  city('Kolkata', 22.57, 88.36, 5, 3_000_000),
  city('Srinagar', 34.08, 74.8, 3, 5_000_000),

  // Dots are placed on the Natural Earth 110m shoreline this map draws.
  // A published harbor often falls in the water or inland of that coarse line,
  // so each port is the nearest point on the drawn shore, nudged onto the land
  // side of the stroke. The name may move; the dot stays on this coordinate.
  // Pakistan coast, west to east. Same shoreline the map draws.
  majorPort('Gwadar', 25.11, 62.33),
  majorPort('Karachi Port', 24.824, 67.004),
  // India, west coast, north to south.
  majorPort('Porbandar', 21.686, 69.642),
  majorPort('Mumbai', 18.964, 72.905),
  majorPort('Goa', 15.48, 73.905),
  majorPort('Karwar', 14.911, 74.283),
  majorPort('Kochi', 9.97, 76.27),
  // East coast. Kolkata's river is not drawn, so the dot is the Hooghly mouth.
  majorPort('Chennai', 13.077, 80.255),
  majorPort('Visakhapatnam', 17.76, 83.25),
  majorPort('Rambilli', 17.46, 82.811),
  majorPort('Kolkata', 21.719, 88.139),
  // INS Hansa (Dabolim) and INS Rajali (Arakkonam). Both stay inland of the drawn shore.
  station('Hansa', 15.45, 74.02),
  station('Rajali', 13.073, 79.678),
];
