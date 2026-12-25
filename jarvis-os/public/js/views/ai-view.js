// Jarvis OS — AI Providers, Local Models & Training Workspace View
import { api, unwrapList } from '../api.js';

export function createAiView({ a11y, onProviderStatus }) {
  const providerListEl = document.getElementById('ai-provider-list');
  const preferredSelectEl = document.getElementById('ai-route-preferred');
  const routePromptEl = document.getElementById('ai-route-prompt');
  const routeStrategyEl = document.getElementById('ai-route-strategy');
  const routeRunBtn = document.getElementById('ai-route-run-btn');
  const routeResultEl = document.getElementById('ai-route-result');
  const addProviderForm = document.getElementById('ai-add-provider-form');
  const refreshBtn = document.getElementById('ai-refresh-btn');

  const ramBudgetLabel = document.getElementById('ai-ram-budget-label');
  const installModelForm = document.getElementById('ai-install-model-form');
  const modelNameInput = document.getElementById('ai-model-name-input');
  const modelRamInput = document.getElementById('ai-model-ram-input');
  const localModelsListEl = document.getElementById('ai-local-models-list');
  const localInferOutputEl = document.getElementById('ai-local-infer-output');

  const startTrainingForm = document.getElementById('ai-start-training-form');
  const trainNameInput = document.getElementById('ai-train-name');
  const trainDatasetSelect = document.getElementById('ai-train-dataset');
  const trainMethodSelect = document.getElementById('ai-train-method');
  const trainBaseInput = document.getElementById('ai-train-base');
  const trainRankInput = document.getElementById('ai-train-rank');
  const trainStepsInput = document.getElementById('ai-train-steps');
  const trainingJobsListEl = document.getElementById('ai-training-jobs-list');

  let providers = [];
  let jobs = [];

  function renderProviders() {
    if (!providerListEl) return;
    providerListEl.textContent = '';

    if (preferredSelectEl) {
      const currentVal = preferredSelectEl.value;
      preferredSelectEl.textContent = '';
      const autoOpt = document.createElement('option');
      autoOpt.value = '';
      autoOpt.textContent = 'Auto-select by strategy';
      preferredSelectEl.appendChild(autoOpt);
      for (const p of providers) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = `${p.name} (${p.region} · ${p.tier})`;
        preferredSelectEl.appendChild(opt);
      }
      if (currentVal) preferredSelectEl.value = currentVal;
    }

    const activeDefault = providers.find((p) => p.enabled && p.healthStatus !== 'open') || providers[0];
    if (activeDefault && typeof onProviderStatus === 'function') {
      onProviderStatus(activeDefault.id || activeDefault.name);
    }

    for (const p of providers) {
      const card = document.createElement('div');
      card.className = 'timeline-item';
      card.setAttribute('data-provider-id', p.id);

      const header = document.createElement('div');
      header.className = 'timeline-item-header';

      const title = document.createElement('span');
      title.className = 'timeline-title';
      title.textContent = `${p.name} (${p.model})`;

      const badges = document.createElement('div');
      badges.className = 'row-wrap';

      const regionPill = document.createElement('span');
      regionPill.className = 'pill';
      regionPill.textContent = `${p.region} · ${p.tier}`;

      const healthPill = document.createElement('span');
      healthPill.className = 'pill';
      const health = p.healthStatus || 'ready';
      healthPill.textContent = p.enabled ? health : 'disabled';
      if (p.enabled && (health === 'healthy' || health === 'ready')) healthPill.classList.add('pill-ok');
      else if (p.enabled && health === 'degraded') healthPill.classList.add('pill-warn');
      else if (p.enabled && health === 'open') healthPill.classList.add('pill-danger');

      badges.append(regionPill, healthPill);
      header.append(title, badges);

      const meta = document.createElement('div');
      meta.className = 'timeline-detail';
      const maskedKey = p.hasApiKey ? (p.apiKeyMasked || 'configured') : 'no-key';
      const lat = typeof p.lastLatencyMs === 'number' ? `${p.lastLatencyMs}ms` : 'n/a';
      meta.textContent = `id=${p.id} · kind=${p.kind} · priority=${p.priority} · cost=$${p.costPer1k ?? 0}/1k · latency=${lat} · key=${maskedKey}`;

      const actions = document.createElement('div');
      actions.className = 'row-wrap';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn btn-sm';
      toggleBtn.textContent = p.enabled ? 'Disable' : 'Enable';
      toggleBtn.addEventListener('click', async () => {
        try {
          await api.updateProvider(p.id, { enabled: !p.enabled });
          await refreshProviders();
          a11y.announce(`${p.name} ${p.enabled ? 'disabled' : 'enabled'}.`, 'polite');
        } catch (err) {
          a11y.announce(`Provider update failed: ${err.message}`, 'assertive');
        }
      });
      actions.appendChild(toggleBtn);

      if (!p.isBuiltin) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger btn-sm';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', async () => {
          try {
            await api.deleteProvider(p.id);
            await refreshProviders();
            a11y.announce(`Deleted provider ${p.name}.`, 'polite');
          } catch (err) {
            a11y.announce(`Delete failed: ${err.message}`, 'assertive');
          }
        });
        actions.appendChild(delBtn);
      }

      card.append(header, meta, actions);
      providerListEl.appendChild(card);
    }
  }

  function renderLocalModels(data) {
    const models = unwrapList(data, 'models');
    const budget = data?.ramBudgetMb ?? 8192;
    const allocated = data?.allocatedRamMb ?? 0;
    if (ramBudgetLabel) {
      ramBudgetLabel.textContent = `RAM: ${allocated} / ${budget} MB`;
    }
    if (!localModelsListEl) return;
    localModelsListEl.textContent = '';

    for (const m of models) {
      const card = document.createElement('div');
      card.className = 'timeline-item';

      const header = document.createElement('div');
      header.className = 'timeline-item-header';

      const title = document.createElement('span');
      title.className = 'timeline-title mono';
      title.textContent = `${m.name} (${m.quantization})`;

      const statusPill = document.createElement('span');
      statusPill.className = 'pill';
      statusPill.textContent = m.status;
      if (m.status === 'loaded') statusPill.classList.add('pill-ok');

      header.append(title, statusPill);

      const meta = document.createElement('div');
      meta.className = 'timeline-detail';
      meta.textContent = `${m.params_b ?? m.paramsB ?? '?'}B · ${m.ram_mb ?? m.ramMb} MB RAM · runtime=${m.runtime}`;

      const actions = document.createElement('div');
      actions.className = 'row-wrap';

      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'btn btn-sm';
      loadBtn.textContent = m.status === 'loaded' ? 'Unload' : 'Load';
      loadBtn.addEventListener('click', async () => {
        try {
          if (m.status === 'loaded') {
            await api.unloadLocalModel(m.id);
          } else {
            await api.loadLocalModel(m.id, { autoUnload: true });
          }
          await refreshLocalModels();
          a11y.announce(`Model ${m.name} ${m.status === 'loaded' ? 'unloaded' : 'loaded'}.`, 'polite');
        } catch (err) {
          if (localInferOutputEl) localInferOutputEl.textContent = `Model action error: ${err.message}`;
          a11y.announce(`Model error: ${err.message}`, 'assertive');
        }
      });

      const inferBtn = document.createElement('button');
      inferBtn.type = 'button';
      inferBtn.className = 'btn btn-primary btn-sm';
      inferBtn.textContent = 'Infer';
      inferBtn.addEventListener('click', async () => {
        try {
          const prompt = routePromptEl?.value || 'Confirm local model readiness.';
          const res = await api.inferLocalModel(m.id, { prompt, autoLoad: true });
          if (localInferOutputEl) localInferOutputEl.textContent = JSON.stringify(res, null, 2);
          await refreshLocalModels();
          a11y.announce(`Local inference completed on ${m.name}.`, 'polite');
        } catch (err) {
          if (localInferOutputEl) localInferOutputEl.textContent = `Inference error: ${err.message}`;
        }
      });

      actions.append(loadBtn, inferBtn);
      card.append(header, meta, actions);
      localModelsListEl.appendChild(card);
    }
  }

  function renderTrainingJobs() {
    if (!trainingJobsListEl) return;
    trainingJobsListEl.textContent = '';

    if (jobs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'small-note';
      empty.textContent = 'No training jobs yet. Start a LoRA/SFT workflow above.';
      trainingJobsListEl.appendChild(empty);
      return;
    }

    for (const job of jobs) {
      const card = document.createElement('div');
      card.className = 'timeline-item';

      const header = document.createElement('div');
      header.className = 'timeline-item-header';

      const title = document.createElement('span');
      title.className = 'timeline-title';
      title.textContent = `${job.name} (${job.method})`;

      const statusPill = document.createElement('span');
      statusPill.className = 'pill';
      statusPill.textContent = job.status;
      if (job.status === 'completed') statusPill.classList.add('pill-ok');
      else if (job.status === 'running') statusPill.classList.add('pill-warn');
      else if (job.status === 'failed' || job.status === 'cancelled') statusPill.classList.add('pill-danger');

      header.append(title, statusPill);

      const cur = job.currentStep ?? job.current_step ?? 0;
      const tot = Math.max(1, job.totalSteps ?? job.total_steps ?? 1);
      const pct = Math.min(100, Math.round((cur / tot) * 100));

      const progress = document.createElement('progress');
      progress.className = 'progress-bar';
      progress.max = 100;
      progress.value = pct;

      const metrics = job.metrics || (() => {
        try {
          return job.metrics_json ? JSON.parse(job.metrics_json) : {};
        } catch {
          return {};
        }
      })();

      const detail = document.createElement('div');
      detail.className = 'timeline-detail';
      const loss = metrics.loss !== undefined ? Number(metrics.loss).toFixed(4) : 'n/a';
      const ppl = metrics.perplexity !== undefined ? Number(metrics.perplexity).toFixed(2) : 'n/a';
      const ckpt = job.checkpointPath || job.checkpoint_path || '';
      detail.textContent = `step ${cur}/${tot} (${pct}%) · loss=${loss} · ppl=${ppl}${ckpt ? ` · ckpt=${ckpt}` : ''}`;

      const actions = document.createElement('div');
      actions.className = 'row-wrap';
      if (job.status === 'running') {
        const pauseBtn = document.createElement('button');
        pauseBtn.type = 'button';
        pauseBtn.className = 'btn btn-sm';
        pauseBtn.textContent = 'Pause';
        pauseBtn.addEventListener('click', async () => {
          await api.pauseTrainingJob(job.id);
          await refreshTraining();
        });
        actions.appendChild(pauseBtn);
      } else if (job.status === 'paused') {
        const resumeBtn = document.createElement('button');
        resumeBtn.type = 'button';
        resumeBtn.className = 'btn btn-sm';
        resumeBtn.textContent = 'Resume';
        resumeBtn.addEventListener('click', async () => {
          await api.resumeTrainingJob(job.id);
          await refreshTraining();
        });
        actions.appendChild(resumeBtn);
      }

      if (job.status === 'running' || job.status === 'paused') {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-danger btn-sm';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', async () => {
          await api.cancelTrainingJob(job.id);
          await refreshTraining();
        });
        actions.appendChild(cancelBtn);
      }

      card.append(header, progress, detail, actions);
      trainingJobsListEl.appendChild(card);
    }
  }

  async function refreshProviders() {
    const data = await api.listProviders();
    providers = unwrapList(data, 'providers');
    renderProviders();
  }

  async function refreshLocalModels() {
    const data = await api.listLocalModels();
    renderLocalModels(data);
  }

  async function refreshTraining() {
    const [dsData, jobsData] = await Promise.all([api.listDatasets(), api.listTrainingJobs()]);
    const datasets = unwrapList(dsData, 'datasets');
    if (trainDatasetSelect) {
      const prev = trainDatasetSelect.value;
      trainDatasetSelect.textContent = '';
      for (const ds of datasets) {
        const opt = document.createElement('option');
        opt.value = ds.id;
        opt.textContent = `${ds.name} (${ds.sampleCount ?? ds.sample_count ?? 0} samples)`;
        trainDatasetSelect.appendChild(opt);
      }
      if (prev) trainDatasetSelect.value = prev;
    }
    jobs = unwrapList(jobsData, 'jobs');
    renderTrainingJobs();
  }

  async function refresh() {
    try {
      await Promise.all([refreshProviders(), refreshLocalModels(), refreshTraining()]);
    } catch (err) {
      if (routeResultEl) routeResultEl.textContent = `AI workspace load error: ${err.message}`;
    }
  }

  async function runRoute() {
    const prompt = (routePromptEl?.value || '').trim();
    if (!prompt) {
      a11y.announce('Enter a prompt to route.', 'assertive');
      return;
    }
    const strategy = routeStrategyEl?.value || 'priority';
    const preferredProviderId = preferredSelectEl?.value || null;
    if (routeRunBtn) routeRunBtn.disabled = true;

    try {
      const res = await api.routeAi({ prompt, strategy, preferredProviderId });
      if (routeResultEl) routeResultEl.textContent = JSON.stringify(res, null, 2);
      if (typeof onProviderStatus === 'function') {
        onProviderStatus(res.providerName || res.selectedProviderId || 'local-jarvis-core');
      }
      await refreshProviders();
      a11y.announce(`AI routed via ${res.providerName || res.selectedProviderId}.`, 'polite');
    } catch (err) {
      if (routeResultEl) routeResultEl.textContent = `Routing failed: ${err.message}`;
      a11y.announce(`AI routing failed: ${err.message}`, 'assertive');
    } finally {
      if (routeRunBtn) routeRunBtn.disabled = false;
    }
  }

  function handleTrainingProgress(payload) {
    if (!payload || !payload.jobId) return;
    const idx = jobs.findIndex((j) => j.id === payload.jobId);
    if (idx >= 0) {
      jobs[idx] = {
        ...jobs[idx],
        status: payload.status,
        currentStep: payload.currentStep,
        totalSteps: payload.totalSteps,
        checkpointPath: payload.checkpointPath || jobs[idx].checkpointPath,
        metrics: {
          loss: payload.loss,
          perplexity: payload.perplexity,
          gradNorm: payload.gradNorm,
          samplesPerSec: payload.samplesPerSec
        }
      };
      renderTrainingJobs();
    } else {
      refreshTraining().catch(() => {});
    }
  }

  function init() {
    refreshBtn?.addEventListener('click', refresh);
    routeRunBtn?.addEventListener('click', runRoute);

    addProviderForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const formData = new FormData(addProviderForm);
      const body = {
        name: String(formData.get('name') || '').trim(),
        kind: String(formData.get('kind') || 'custom'),
        baseUrl: String(formData.get('baseUrl') || '').trim(),
        model: String(formData.get('model') || '').trim(),
        tier: String(formData.get('tier') || 'custom'),
        region: String(formData.get('region') || 'GLOBAL'),
        priority: Number(formData.get('priority') || 50),
        costPer1k: Number(formData.get('costPer1k') || 0),
        apiKey: String(formData.get('apiKey') || '').trim() || undefined,
        enabled: true
      };
      try {
        await api.addProvider(body);
        addProviderForm.reset();
        await refreshProviders();
        a11y.announce(`Added AI provider ${body.name}.`, 'polite');
      } catch (err) {
        if (routeResultEl) routeResultEl.textContent = `Add provider failed: ${err.message}`;
        a11y.announce(`Add provider failed: ${err.message}`, 'assertive');
      }
    });

    installModelForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = (modelNameInput?.value || '').trim();
      const ramMb = Number(modelRamInput?.value || 1024);
      if (!name) return;
      try {
        await api.installLocalModel({ name, ramMb });
        if (modelNameInput) modelNameInput.value = '';
        await refreshLocalModels();
        a11y.announce(`Installed local model ${name}.`, 'polite');
      } catch (err) {
        if (localInferOutputEl) localInferOutputEl.textContent = `Install error: ${err.message}`;
      }
    });

    startTrainingForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await api.startTrainingJob({
          name: trainNameInput?.value || 'jarvis-lora-adapt',
          datasetId: trainDatasetSelect?.value,
          method: trainMethodSelect?.value || 'LoRA',
          baseModel: trainBaseInput?.value || 'sarvam-2b-q4_k_m',
          loraRank: Number(trainRankInput?.value || 16),
          totalSteps: Number(trainStepsInput?.value || 10)
        });
        await refreshTraining();
        a11y.announce('Started AI training workflow.', 'polite');
      } catch (err) {
        if (routeResultEl) routeResultEl.textContent = `Training start failed: ${err.message}`;
      }
    });
  }

  return {
    init,
    refresh,
    save: refresh,
    runPrimary: runRoute,
    handleTrainingProgress
  };
}
