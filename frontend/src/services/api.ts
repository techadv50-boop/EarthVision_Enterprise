import axios from 'axios';

declare module 'axios' {
  export interface AxiosRequestConfig {
    skipAuthRedirect?: boolean;
  }
}

const API_BASE = '/api/v1';

const api = axios.create({
  baseURL: API_BASE,
  headers: { 'Content-Type': 'application/json' },
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    delete config.headers['Content-Type'];
  }
  return config;
});

let refreshPromise: Promise<string> | null = null;

function refreshAccessToken(refreshToken: string): Promise<string> {
  if (!refreshPromise) {
    refreshPromise = axios
      .post(`${API_BASE}/auth/refresh`, { refresh_token: refreshToken })
      .then(({ data }) => {
        localStorage.setItem('access_token', data.access_token);
        localStorage.setItem('refresh_token', data.refresh_token);
        return data.access_token as string;
      })
      .catch((refreshError: { response?: { status?: number } }) => {
        if (refreshError.response?.status === 401) {
          localStorage.removeItem('access_token');
          localStorage.removeItem('refresh_token');
          if (!window.location.pathname.startsWith('/login')) {
            window.location.href = '/login';
          }
        }
        throw refreshError;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config as
      | (typeof error.config & { _retry?: boolean; skipAuthRedirect?: boolean })
      | undefined;
    if (!original || error.response?.status !== 401 || original._retry || original.skipAuthRedirect) {
      return Promise.reject(error);
    }
    original._retry = true;
    const refreshToken = localStorage.getItem('refresh_token');
    if (!refreshToken) {
      localStorage.removeItem('access_token');
      if (!window.location.pathname.startsWith('/login')) {
        window.location.href = '/login';
      }
      return Promise.reject(error);
    }
    const access = await refreshAccessToken(refreshToken);
    original.headers = original.headers ?? {};
    original.headers.Authorization = `Bearer ${access}`;
    return api(original);
  }
);

export default api;

export const authApi = {
  login: (username: string, password: string) =>
    api.post('/auth/login', { username, password }, { skipAuthRedirect: true, timeout: 15000 }),
  register: (data: { email: string; username: string; password: string; full_name?: string }) =>
    api.post('/auth/register', data),
  me: () => api.get('/auth/me'),
  resetPassword: (email: string, master_password: string, new_password: string) =>
    api.post('/auth/reset-password', { email, master_password, new_password }),
};

export interface TleResult {
  name: string;
  norad_id?: number | null;
  line1: string;
  line2: string;
}

export interface SavedSatellite {
  id: number;
  name: string;
  norad_id?: number | null;
  tle_line1: string;
  tle_line2: string;
  color?: string | null;
  created_at: string;
}

export interface AoiLayerSummary {
  id: number;
  name: string;
  original_filename: string;
  name_field?: string | null;
  feature_count: number;
  created_at?: string | null;
}

export interface AoiLayerFeature {
  id: string;
  name: string;
}

export interface AoiLayerDetail extends AoiLayerSummary {
  features: AoiLayerFeature[];
}

export const aoiLayerApi = {
  list: () => api.get<AoiLayerSummary[]>('/aoi-layers'),
  get: (id: number) => api.get<AoiLayerDetail>(`/aoi-layers/${id}`),
  geojson: (id: number) => api.get<GeoJSON.FeatureCollection>(`/aoi-layers/${id}/geojson`),
  create: (file: File, name = '') => {
    const fd = new FormData();
    fd.append('file', file);
    if (name.trim()) fd.append('name', name.trim());
    return api.post<AoiLayerSummary>('/aoi-layers', fd);
  },
  remove: (id: number) => api.delete(`/aoi-layers/${id}`),
  exportAoi: (id: number, featureIds: string[]) =>
    api.post<Blob>(`/aoi-layers/${id}/export-aoi`, { feature_ids: featureIds }, { responseType: 'blob' }),
  download: (id: number) => api.get<Blob>(`/aoi-layers/${id}/download`, { responseType: 'blob' }),
};

export const satelliteApi = {
  fetch: (q: string) => api.get<TleResult[]>('/satellites/fetch', { params: { q }, timeout: 10000 }),
  list: () => api.get<SavedSatellite[]>('/satellites'),
  refresh: () => api.post<SavedSatellite[]>('/satellites/refresh'),
  add: (data: {
    name: string;
    line1: string;
    line2: string;
    norad_id?: number | null;
    color?: string | null;
  }) => api.post<SavedSatellite>('/satellites', data),
  remove: (id: number) => api.delete(`/satellites/${id}`),
};

export const geoApi = {
  search: (q: string) => api.get('/geo/search', { params: { q } }),
  reverse: (longitude: number, latitude: number) =>
    api.get('/geo/reverse', { params: { longitude, latitude } }),
  bookmarks: {
    list: () => api.get('/geo/bookmarks'),
    create: (data: Record<string, unknown>) => api.post('/geo/bookmarks', data),
    delete: (id: number) => api.delete(`/geo/bookmarks/${id}`),
  },
  aoi: {
    list: () => api.get('/geo/aoi'),
    create: (data: Record<string, unknown>) => api.post('/geo/aoi', data),
    delete: (id: number) => api.delete(`/geo/aoi/${id}`),
  },
  measure: (geojson: string | Record<string, unknown>) =>
    api.post('/geo/measure', { geojson }),
};

export const imageryApi = {
  search: (data: Record<string, unknown>) => api.post('/imagery/search', data),
  download: (
    scene_id: string,
    collection: string,
    extras?: {
      footprint_geojson?: string;
      product_id?: string;
      cloud_cover?: number;
      acquisition_date?: string;
      metadata?: Record<string, unknown>;
    },
  ) => api.post('/imagery/download', { scene_id, collection, ...extras }),
  cached: () => api.get('/imagery/cached'),
  footprints: () => api.get('/imagery/footprints'),
  copernicus: {
    authUrl: () => api.get('/imagery/copernicus/auth-url'),
    callback: (code: string) => api.post('/imagery/copernicus/callback', { code }),
    status: () => api.get('/imagery/copernicus/status'),
  },
};

export const analyticsApi = {
  computeIndex: (data: Record<string, unknown>) => api.post('/analytics/index', data),
  timeSeries: (data: Record<string, unknown>) => api.post('/analytics/time-series', data),
  histogram: (jobId: number) => api.get(`/analytics/histogram/${jobId}`),
  classify: (data: Record<string, unknown>) => api.post('/analytics/classify', data),
  changeDetection: (data: Record<string, unknown>) => api.post('/analytics/change-detection', data),
  detectWater: (data: Record<string, unknown>) => api.post('/analytics/detect/water', data),
  detectFlood: (data: Record<string, unknown>) => api.post('/analytics/detect/flood', data),
  detectBuilding: (data: Record<string, unknown>) => api.post('/analytics/detect/building', data),
  detectRoad: (data: Record<string, unknown>) => api.post('/analytics/detect/road', data),
  detectUrban: (data: Record<string, unknown>) => api.post('/analytics/detect/urban', data),
  jobs: () => api.get('/analytics/jobs'),
  report: (data: Record<string, unknown>) => api.post('/analytics/report', data),
  downloadReport: (filePath: string) =>
    api.get('/analytics/report/download', {
      params: { file_path: filePath },
      responseType: 'blob',
    }),
};

export const rasterApi = {
  upload: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return api.post('/raster/upload', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  info: (filePath: string) => api.get(`/raster/info/${encodeURIComponent(filePath)}`),
  convertCog: (filePath: string) =>
    api.post('/raster/convert-cog', null, { params: { file_path: filePath } }),
  importGeojson: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return api.post('/raster/import/geojson', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  importShapefile: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return api.post('/raster/import/shapefile', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  exportGeojson: (geojson: Record<string, unknown>, filename = 'export.geojson') =>
    api.post('/raster/export/geojson', geojson, {
      params: { filename },
      responseType: 'blob',
    }),
  exportShapefile: (geojson: Record<string, unknown>, filename = 'export.zip') =>
    api.post('/raster/export/shapefile', geojson, {
      params: { filename },
      responseType: 'blob',
    }),
};

export const adminApi = {
  stats: () => api.get('/admin/stats'),
  users: () => api.get('/admin/users'),
  roles: () => api.get('/admin/roles'),
  createUser: (data: Record<string, unknown>) => api.post('/admin/users', data),
  updateUser: (id: number, data: Record<string, unknown>) => api.patch(`/admin/users/${id}`, data),
  deleteUser: (id: number) => api.delete(`/admin/users/${id}`),
  projects: {
    list: () => api.get('/admin/projects'),
    create: (data: Record<string, unknown>) => api.post('/admin/projects', data),
  },
  subscription: () => api.get('/admin/subscription'),
  apiKeys: {
    list: () => api.get('/admin/api-keys'),
    create: (name: string) => api.post('/admin/api-keys', { name }),
    revoke: (id: number) => api.delete(`/admin/api-keys/${id}`),
  },
};

export const configApi = {
  health: () => axios.get('/api/health'),
  config: () => axios.get('/api/config'),
};

export const citationApi = {
  journals: {
    list: () => api.get('/journals'),
    get: (id: number) => api.get(`/journals/${id}`),
    create: (data: Record<string, unknown>) => api.post('/journals', data),
    update: (id: number, data: Record<string, unknown>) => api.patch(`/journals/${id}`, data),
    remove: (id: number) => api.delete(`/journals/${id}`),
    volumes: (id: number) => api.get(`/journals/${id}/volumes`),
    issues: (id: number, volume: number) => api.get(`/journals/${id}/volumes/${volume}/issues`),
    articles: (id: number, volume: number, issue: number) =>
      api.get(`/journals/${id}/volumes/${volume}/issues/${issue}/articles`),
    uploadPapers: (id: number, files: File[]) => {
      const form = new FormData();
      files.forEach((f) => form.append('files', f));
      return api.post(`/journals/${id}/papers`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
    },
    uploadText: (id: number, data: Record<string, unknown>) =>
      api.post(`/journals/${id}/papers-text`, data),
    crawl: (id: number, archive_url: string) => api.post(`/journals/${id}/crawl`, { archive_url }),
    latestCrawl: (id: number) => api.get(`/journals/${id}/latest-crawl`),
    allIssues: (id: number) => api.get(`/journals/${id}/issues`),
    syncCitations: (id: number) => api.post(`/journals/${id}/sync-citations`),
  },
  crawlJob: (id: number) => api.get(`/crawl-jobs/${id}`),
  cancelCrawl: (id: number) => api.post(`/crawl-jobs/${id}/cancel`),
  downloadCrawl: (id: number, issue_urls: string[]) =>
    api.post(`/crawl-jobs/${id}/download`, { issue_urls }),
  patchArticle: (id: number, data: Record<string, unknown>) => api.patch(`/articles/${id}`, data),
  syncArticle: (id: number) => api.post(`/articles/${id}/sync-citations`),
  syncIssue: (id: number) => api.post(`/issues/${id}/sync-citations`),
  manuscripts: {
    list: () => api.get('/manuscripts'),
    get: (id: number) => api.get(`/manuscripts/${id}`),
    upload: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return api.post('/manuscripts', form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
    },
    suggest: (id: number) => api.post(`/manuscripts/${id}/suggest`),
    export: (id: number) =>
      api.get(`/manuscripts/${id}/export`, { responseType: 'blob' }),
    remove: (id: number) => api.delete(`/manuscripts/${id}`),
  },
  patchSuggestion: (id: number, status: string) => api.patch(`/suggestions/${id}`, { status }),
  searchArchive: (params: Record<string, string | number | undefined>) =>
    api.get('/archive/search', { params }),
  getArticle: (id: number) => api.get(`/articles/${id}`),
};
