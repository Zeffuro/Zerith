import type { AuthoredReadReference } from '../runtime/authoredReadReference';

export type ReadAnalyticsConfig = Readonly<{ routes: readonly ReadAnalyticsRoute[] }>;
export type ReadAnalyticsRoute = Readonly<{ ending: AuthoredReadReference; id: string; label: string; required?: readonly AuthoredReadReference[] }>;
