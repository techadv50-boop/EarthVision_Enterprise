import { isCitationAdmin, type User } from '@/store/authStore';

export const SATPASS_FEATURES = [
  { id: 'track', label: 'Track' },
  { id: 'predict', label: 'Predict' },
  { id: 'watch', label: 'Who is overhead' },
  { id: 'history', label: 'History' },
  { id: 'imagery', label: 'Imagery orbits' },
] as const;

export type SatPassFeature = (typeof SATPASS_FEATURES)[number]['id'];

export function featureBlocked(user: User | null | undefined, feature: SatPassFeature): boolean {
  if (!user || isCitationAdmin(user)) return false;
  return (user.blocked_features || []).includes(feature);
}

export const FEATURE_BLOCKED_NOTE =
  'This function is restricted on your account. The dashboard stays open, but the estimation does not run.';
