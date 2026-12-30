import { api } from './api';

export type ShapeSearchResult = {
  ok: boolean;
  mode: string;
  bounds: [number, number, number, number];
  geojson: GeoJSON.FeatureCollection;
  count: number;
  message: string;
  formula: string;
  collection?: string | null;
  confidence_min: number;
  map_presentation: string;
  layer_id?: string | null;
};

export type VectorImportResult = {
  ok: boolean;
  geojson: GeoJSON.FeatureCollection;
  feature_count: number;
  format: string;
  message: string;
};

export const shapeSearchService = {
  async importVector(payload: {
    filename: string;
    content_base64: string;
    format?: string;
  }): Promise<VectorImportResult> {
    const { data } = await api.post<VectorImportResult>(
      '/shape-search/import-vector',
      payload,
    );
    return data;
  },

  async run(payload: {
    scene_id: string;
    aoi: GeoJSON.Polygon;
    bbox?: [number, number, number, number];
    template_geojson?: GeoJSON.FeatureCollection | null;
    template_base64?: string;
    template_format?: string;
    template_filename?: string;
    confidence_min?: number;
    max_results?: number;
  }): Promise<ShapeSearchResult> {
    const { data } = await api.post<ShapeSearchResult>('/shape-search/run', payload);
    return data;
  },
};
