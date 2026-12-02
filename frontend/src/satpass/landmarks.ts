export interface Landmark {
  name: string;
  lat: number;
  lon: number;
  kind: 'city' | 'port';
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

  port('Jiwani', 25.05, 61.75, 6, 2_000_000),
  majorPort('Gwadar', 25.13, 62.33),
  port('Pasni', 25.26, 63.47, 6, 2_000_000),
  port('Ormara', 25.21, 64.64, 6, 2_000_000),
  majorPort('Karachi Port', 24.84, 66.98),
  port('Port Qasim', 24.77, 67.35, 4, 6_000_000),
  port('Kandla', 23.03, 70.22, 4, 6_000_000),
  port('Mundra', 22.74, 69.71, 4, 6_000_000),
  port('Porbandar', 21.64, 69.6, 5, 4_000_000),
  port('Pipavav', 20.92, 71.51, 5, 4_000_000),
  port('Hazira', 21.1, 72.63, 5, 4_000_000),
  majorPort('Mumbai Port', 18.93, 72.84),
  port('Nhava Sheva', 18.95, 72.95, 5, 4_000_000),
  port('Mormugao', 15.41, 73.8, 4, 6_000_000),
  port('New Mangalore', 12.92, 74.82, 5, 4_000_000),
  majorPort('Kochi', 9.97, 76.27),
  port('Tuticorin', 8.76, 78.18, 5, 4_000_000),
  majorPort('Chennai Port', 13.1, 80.3),
  port('Krishnapatnam', 14.25, 80.13, 5, 4_000_000),
  port('Kakinada', 16.98, 82.28, 5, 4_000_000),
  majorPort('Visakhapatnam', 17.69, 83.28),
  port('Dhamra', 20.81, 86.96, 5, 4_000_000),
  port('Paradip', 20.27, 86.68, 4, 6_000_000),
  port('Haldia', 22.03, 88.1, 4, 6_000_000),
  majorPort('Kolkata Port', 22.55, 88.32),
  port('Port Blair', 11.67, 92.74, 3, 12_000_000),
];
