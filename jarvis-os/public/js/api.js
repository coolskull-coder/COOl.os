// Jarvis OS — REST & SSE API Client

export class ApiError extends Error {
  constructor(message, status, code, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code || 'API_ERROR';
    this.data = data;
  }
}

async function parseBody(res) {
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    return res.json();
  }
  return res.text();
}

export async function requestJson(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined && typeof options.body !== 'string') {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, {
    ...options,
    headers,
    body: options.body !== undefined && typeof options.body !== 'string'
      ? JSON.stringify(options.body)
      : options.body
  });
  const payload = await parseBody(res);
  if (!res.ok) {
    const msg = (payload && typeof payload === 'object' && payload.error) || res.statusText || 'Request failed';
    const code = (payload && typeof payload === 'object' && payload.code) || 'HTTP_ERROR';
    throw new ApiError(msg, res.status, code, payload);
  }
  return payload;
}

export async function requestText(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  if (!res.ok) {
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    throw new ApiError(
      (parsed && parsed.error) || res.statusText || 'Request failed',
      res.status,
      (parsed && parsed.code) || 'HTTP_ERROR',
      parsed
    );
  }
  return text;
}

export function unwrapList(data, key) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data[key])) return data[key];
  if (data && Array.isArray(data.items)) return data.items;
  return [];
}

export const api = {
  // System & Privacy & Accessibility
  getHealth: () => requestJson('/api/health'),
  getSystemHealth: () => requestJson('/api/system/health'),
  getOsSolutions: () => requestJson('/api/system/os-solutions'),
  getPrivacyAudit: () => requestJson('/api/system/privacy-audit'),
  updatePrivacy: (patch) => requestJson('/api/system/privacy', { method: 'PATCH', body: patch }),
  getAccessibility: () => requestJson('/api/system/accessibility'),
  updateAccessibility: (patch) => requestJson('/api/system/accessibility', { method: 'PATCH', body: patch }),

  // External Apps
  listApps: () => requestJson('/api/apps'),
  registerApp: (body) => requestJson('/api/apps', { method: 'POST', body }),
  deleteApp: (id) => requestJson(`/api/apps/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  launchApp: (id, body = {}) => requestJson(`/api/apps/${encodeURIComponent(id)}/launch`, { method: 'POST', body }),
  listAppRuns: (id) => requestJson(`/api/apps/${encodeURIComponent(id)}/runs`),
  getAppRun: (runId) => requestJson(`/api/apps/runs/${encodeURIComponent(runId)}`),
  stopAppRun: (runId) => requestJson(`/api/apps/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST', body: {} }),

  // Automation
  executeAutomation: (prompt, context = {}) => requestJson('/api/automation/execute', { method: 'POST', body: { prompt, context } }),
  listAutomationRuns: () => requestJson('/api/automation/runs'),

  // AI Providers, Local Models & Training
  listProviders: () => requestJson('/api/ai/providers'),
  addProvider: (body) => requestJson('/api/ai/providers', { method: 'POST', body }),
  updateProvider: (id, patch) => requestJson(`/api/ai/providers/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  deleteProvider: (id) => requestJson(`/api/ai/providers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  routeAi: (body) => requestJson('/api/ai/route', { method: 'POST', body }),

  listLocalModels: () => requestJson('/api/ai/local-models'),
  installLocalModel: (body) => requestJson('/api/ai/local-models/install', { method: 'POST', body }),
  loadLocalModel: (id, body = {}) => requestJson(`/api/ai/local-models/${encodeURIComponent(id)}/load`, { method: 'POST', body }),
  unloadLocalModel: (id) => requestJson(`/api/ai/local-models/${encodeURIComponent(id)}/unload`, { method: 'POST', body: {} }),
  inferLocalModel: (id, body) => requestJson(`/api/ai/local-models/${encodeURIComponent(id)}/infer`, { method: 'POST', body }),

  listDatasets: () => requestJson('/api/ai/datasets'),
  createDataset: (body) => requestJson('/api/ai/datasets', { method: 'POST', body }),
  listTrainingJobs: () => requestJson('/api/ai/training/jobs'),
  startTrainingJob: (body) => requestJson('/api/ai/training/jobs', { method: 'POST', body }),
  getTrainingJob: (id) => requestJson(`/api/ai/training/jobs/${encodeURIComponent(id)}`),
  pauseTrainingJob: (id) => requestJson(`/api/ai/training/jobs/${encodeURIComponent(id)}/pause`, { method: 'POST', body: {} }),
  resumeTrainingJob: (id) => requestJson(`/api/ai/training/jobs/${encodeURIComponent(id)}/resume`, { method: 'POST', body: {} }),
  cancelTrainingJob: (id) => requestJson(`/api/ai/training/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} }),

  // Dev
  listDevFiles: () => requestJson('/api/dev/files'),
  readDevFile: (filePath) => requestJson(`/api/dev/file?path=${encodeURIComponent(filePath)}`),
  writeDevFile: (filePath, content) => requestJson('/api/dev/file', { method: 'PUT', body: { path: filePath, content } }),
  deleteDevFile: (filePath) => requestJson(`/api/dev/file?path=${encodeURIComponent(filePath)}`, { method: 'DELETE' }),
  runDevFile: (filePath, mode = 'run') => requestJson('/api/dev/run', { method: 'POST', body: { path: filePath, mode } }),
  diagnosticsDevFile: (filePath) => requestJson('/api/dev/diagnostics', { method: 'POST', body: { path: filePath } }),

  // Designer
  listArtboards: () => requestJson('/api/designer/artboards'),
  createArtboard: (body) => requestJson('/api/designer/artboards', { method: 'POST', body }),
  updateArtboard: (id, body) => requestJson(`/api/designer/artboards/${encodeURIComponent(id)}`, { method: 'PUT', body }),
  generatePreset: (id, body) => requestJson(`/api/designer/artboards/${encodeURIComponent(id)}/preset`, { method: 'POST', body }),
  exportArtboard: (id, format = 'svg') => requestText(`/api/designer/artboards/${encodeURIComponent(id)}/export?format=${encodeURIComponent(format)}`),

  // Office
  listDocs: () => requestJson('/api/office/docs'),
  saveDoc: (body) => requestJson('/api/office/docs', { method: 'POST', body }),
  exportDoc: (id, format = 'md') => requestText(`/api/office/docs/${encodeURIComponent(id)}/export?format=${encodeURIComponent(format)}`),
  listSheets: () => requestJson('/api/office/sheets'),
  saveSheet: (body) => requestJson('/api/office/sheets', { method: 'POST', body }),
  evaluateSheet: (cells) => requestJson('/api/office/sheets/evaluate', { method: 'POST', body: { cells } }),
  exportSheet: (id, format = 'csv') => format === 'json'
    ? requestJson(`/api/office/sheets/${encodeURIComponent(id)}/export?format=json`)
    : requestText(`/api/office/sheets/${encodeURIComponent(id)}/export?format=${encodeURIComponent(format)}`),

  // Security
  listSecurityTargets: () => requestJson('/api/security/targets'),
  registerSecurityTarget: (body) => requestJson('/api/security/targets', { method: 'POST', body }),
  scanPorts: (body) => requestJson('/api/security/scan-ports', { method: 'POST', body }),
  auditHeaders: (body) => requestJson('/api/security/audit-headers', { method: 'POST', body }),
  inspectCrypto: (body) => requestJson('/api/security/inspect-crypto', { method: 'POST', body }),
  listSecurityReports: () => requestJson('/api/security/reports'),
  saveSecurityReport: (body) => requestJson('/api/security/report', { method: 'POST', body }),

  // Autonomous Manager & Phone Companion
  listAgents: () => requestJson('/api/agents'),
  listMissions: () => requestJson('/api/manager/missions'),
  submitMission: (body) => requestJson('/api/manager/missions', { method: 'POST', body }),
  createMission: (body) => requestJson('/api/manager/missions', { method: 'POST', body }),
  pauseMission: (id) => requestJson(`/api/manager/missions/${encodeURIComponent(id)}/pause`, { method: 'POST', body: {} }),
  resumeMission: (id) => requestJson(`/api/manager/missions/${encodeURIComponent(id)}/resume`, { method: 'POST', body: {} }),
  cancelMission: (id) => requestJson(`/api/manager/missions/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} }),
  getCompanionStatus: () => requestJson('/api/companion/status'),
  pairCompanion: (body) => requestJson('/api/companion/pair', { method: 'POST', body }),
  notifyCompanion: (body) => requestJson('/api/companion/notify', { method: 'POST', body }),
  prepareFailover: (body = {}) => requestJson('/api/companion/failover', { method: 'POST', body }),
  getLatestFailover: () => requestJson('/api/companion/failover/latest'),

  // AI Permission & Payment/Personal Data Vault
  getVaultState: () => requestJson('/api/vault/state'),
  updateVaultConfig: (patch) => requestJson('/api/vault/config', { method: 'PATCH', body: patch }),
  evaluateVaultAction: (body) => requestJson('/api/vault/evaluate', { method: 'POST', body }),
  resolveVaultPermission: (idOrBody, decision) => {
    const body = typeof idOrBody === 'object' && idOrBody !== null ? idOrBody : { id: idOrBody, decision };
    return requestJson('/api/vault/resolve', { method: 'POST', body });
  },
  redactVaultText: (textOrBody) => {
    const body = typeof textOrBody === 'string' ? { text: textOrBody } : (textOrBody || {});
    return requestJson('/api/vault/redact', { method: 'POST', body });
  },

  // 4-Split Multi-OS Desk & Persona Modes
  getMultiosCapabilities: () => requestJson('/api/multios/capabilities'),
  getMultiosState: () => requestJson('/api/multios/state'),
  updateMultiosState: (patch) => requestJson('/api/multios/state', { method: 'PATCH', body: patch }),
  execMultiosCommand: (body) => requestJson('/api/multios/exec', { method: 'POST', body }),
  getMultiosHistory: () => requestJson('/api/multios/history')
};

export function subscribeEvents(handlers = {}) {
  const source = new EventSource('/api/events');
  const eventNames = [
    'connected',
    'automation:step',
    'training:progress',
    'app:output',
    'app:exit',
    'privacy:event',
    'manager:mission',
    'companion:event',
    'vault:config_updated',
    'vault:blocked',
    'vault:permission_requested',
    'vault:permission_resolved',
    'multios:state_changed'
  ];

  for (const name of eventNames) {
    source.addEventListener(name, (event) => {
      if (typeof handlers[name] === 'function') {
        try {
          const data = event.data ? JSON.parse(event.data) : {};
          handlers[name](data);
        } catch {
          handlers[name](event.data);
        }
      }
    });
  }

  source.addEventListener('error', (err) => {
    if (typeof handlers.error === 'function') {
      handlers.error(err);
    }
  });

  return () => source.close();
}
