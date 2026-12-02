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

/** Cities, plus the major ports on the Pakistan and India coasts. */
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

  // Harbor dots sit on the Natural Earth 110m shoreline drawn by the map.
  // Published harbor coordinates fall in the water or inland of that coarse coast.
  majorPort('Gwadar', 25.117, 62.339),
  majorPort('Karachi Port', 24.831, 66.979),
  majorPort('Porbandar', 21.664, 69.622),
  majorPort('Mumbai', 18.946, 72.878),
  majorPort('Goa', 15.461, 73.882),
  station('Hansa', 15.38, 74.05),
  majorPort('Karwar', 14.892, 74.259),
  majorPort('Kochi', 9.964, 76.241),
  station('Rajali', 13.073, 79.678),
  majorPort('Chennai', 13.079, 80.285),
  majorPort('Visakhapatnam', 17.732, 83.264),
  majorPort('Rambilli', 17.491, 82.914),
  majorPort('Kolkata', 21.7, 88.21),
];
