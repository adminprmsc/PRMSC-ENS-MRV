/** Tehsil Manager Operator (ADMIN) portal paths. */
export const TEHSIL_BASE = "/tehsil" as const;

export const tehsilRoutes = {
  dashboard: TEHSIL_BASE,
  onboardOperator: `${TEHSIL_BASE}/onboard-operator`,
  /** View and edit which water systems each tubewell operator may log (in your tehsil). */
  operatorAssignments: `${TEHSIL_BASE}/operator-assignments`,
  waterSystems: `${TEHSIL_BASE}/water-systems`,
  waterSystemView: (systemId: string) =>
    `${TEHSIL_BASE}/water-systems/${encodeURIComponent(systemId)}/view`,
  calibrationCertificates: `${TEHSIL_BASE}/calibration-certificates`,
  waterSubmissions: `${TEHSIL_BASE}/submissions`,
  waterSubmissionDetails: (id: string) =>
    `${TEHSIL_BASE}/submissions/${encodeURIComponent(id)}/details`,
  waterForm: `${TEHSIL_BASE}/water-form`,
  waterFormEdit: (waterSystemKey: string) =>
    `${TEHSIL_BASE}/water-form/${encodeURIComponent(waterSystemKey)}/edit`,
  waterData: `${TEHSIL_BASE}/water-data`,
  solarSites: `${TEHSIL_BASE}/solar-sites`,
  solarSiteView: (systemId: string) =>
    `${TEHSIL_BASE}/solar-sites/${encodeURIComponent(systemId)}/view`,
  solarSiteEdit: (systemId: string) =>
    `${TEHSIL_BASE}/solar-sites/${encodeURIComponent(systemId)}/edit`,
  solarForm: `${TEHSIL_BASE}/solar-form`,
  solarEnergy: `${TEHSIL_BASE}/solar-energy-data`,
  /** Create a new monthly log (form never pre-fills an existing month). */
  solarEnergyAdd: `${TEHSIL_BASE}/solar-energy-data/add`,
  /** Edit a single monthly solar log by its `solar_energy_logging_monthly` id */
  solarEnergyEdit: (recordId: string) =>
    `${TEHSIL_BASE}/solar-energy-data/${encodeURIComponent(recordId)}`,
  // solarSubmissions: `${TEHSIL_BASE}/solar-submissions`,
  /** Tubewell daily + solar monthly logging compliance (tehsil manager). */
  loggingCompliance: `${TEHSIL_BASE}/logging-compliance`,
  /** Water-only compliance view (tehsil manager). */
  waterLoggingCompliance: `${TEHSIL_BASE}/logging-compliance/water`,
  /** Solar-only compliance view (tehsil manager). */
  solarLoggingCompliance: `${TEHSIL_BASE}/logging-compliance/solar`,
  /** Aggregated monthly logs across all registered solar sites (tehsil manager). */
  solarMonthlyLogging: `${TEHSIL_BASE}/solar-monthly-logging`,
  solarMonthlyLogEdit: (recordId: string) =>
    `${TEHSIL_BASE}/solar-monthly-logging/${encodeURIComponent(recordId)}/edit`,
  waterAlerts: `${TEHSIL_BASE}/water-alerts`,
  /** Manager Operations overrides on entries in this tehsil (read-only). */
  changeHistory: `${TEHSIL_BASE}/change-history`,
  /** Villages, settlements and population for the manager's tehsils. */
  geography: `${TEHSIL_BASE}/geography`,
  submissionReview: (id: string) => `${TEHSIL_BASE}/review/${id}`,
} as const;

/** MRV COO & Manager Operations — organization-wide KPI. */
export const HQ_DASHBOARD = "/hq";

export const hqRoutes = {
  dashboard: HQ_DASHBOARD,
  sitesProgress: `${HQ_DASHBOARD}/sites`,
  sitesTechInfo: `${HQ_DASHBOARD}/sites-technical-info`,
  attention: `${HQ_DASHBOARD}/attention`,
  deleteRequests: `${HQ_DASHBOARD}/delete-requests`,
  /** Rejected / deleted approved entries (Manager Operations overrides). */
  changeHistory: `${HQ_DASHBOARD}/change-history`,
  /** Publish the operator app and share its download link. */
  mobileApp: `${HQ_DASHBOARD}/mobile-app`,
  /** Villages, settlements and population for assigned tehsils. */
  geography: `${HQ_DASHBOARD}/geography`,
  waterAnalysis: `${HQ_DASHBOARD}/water`,
  solarAnalysis: `${HQ_DASHBOARD}/solar`,
  waterSystem: (id: string) =>
    `${HQ_DASHBOARD}/water-systems/${encodeURIComponent(id)}`,
  solarSite: (id: string) =>
    `${HQ_DASHBOARD}/solar-sites/${encodeURIComponent(id)}`,
  waterSubmissionDetails: (id: string) =>
    `${HQ_DASHBOARD}/submissions/${encodeURIComponent(id)}`,
  solarRecordDetails: (id: string) =>
    `${HQ_DASHBOARD}/solar-records/${encodeURIComponent(id)}`,
} as const;

/** Public pages (no sign-in) */
export const publicRoutes = {
  /** Operator app download: shared with the team, so never change it. */
  mobileApp: "/app",
} as const;

/** Public auth flows */
export const authRoutes = {
  login: "/login",
  forgotPassword: "/forgot-password",
  resetPassword: "/reset-password",
} as const;

/** Release notes & feature training (all portal roles). */
export const releaseRoutes = {
  whatsNew: "/whats-new",
  note: (id: string) => `/whats-new#${encodeURIComponent(id)}`,
} as const;

/** Authenticated account flows (all portal roles) */
export const accountRoutes = {
  changePassword: "/account/change-password",
  settings: "/account/settings",
} as const;

/** Platform administrator */
export const adminRoutes = {
  users: "/admin/users",
  locations: "/admin/locations",
  geography: "/admin/geography",
} as const;

/** Training center — guides for all portal roles; videos restricted on page. */
export const TRAINING_BASE = "/training" as const;

export const trainingRoutes = {
  hub: TRAINING_BASE,
  guide: (slug: string) =>
    `${TRAINING_BASE}/guides/${encodeURIComponent(slug)}`,
  videos: `${TRAINING_BASE}/videos`,
} as const;
