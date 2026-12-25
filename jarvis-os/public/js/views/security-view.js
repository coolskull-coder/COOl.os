// Jarvis OS — Authorized Ethical Security Suite View
import { api, unwrapList } from '../api.js';

export function createSecurityView({ a11y }) {
  const authorizedCheck = document.getElementById('sec-authorized-check');
  const scanHostInput = document.getElementById('sec-scan-host');
  const scanPortsInput = document.getElementById('sec-scan-ports');
  const auditUrlInput = document.getElementById('sec-audit-url');
  const addTargetForm = document.getElementById('sec-add-target-form');
  const newTargetHostInput = document.getElementById('sec-new-target-host');
  const newTargetLabelInput = document.getElementById('sec-new-target-label');
  const targetsListEl = document.getElementById('sec-targets-list');

  const cryptoForm = document.getElementById('sec-crypto-form');
  const cryptoModeSelect = document.getElementById('sec-crypto-mode');
  const cryptoInput = document.getElementById('sec-crypto-input');

  const statusPill = document.getElementById('sec-status-pill');
  const outputEl = document.getElementById('sec-output');
  const reportsListEl = document.getElementById('sec-reports-list');

  const auditBtn = document.getElementById('sec-audit-btn');
  const scanBtn = document.getElementById('sec-scan-btn');
  const saveReportBtn = document.getElementById('sec-save-report-btn');

  let lastPortScan = null;
  let lastHeaderAudit = null;
  let lastCryptoFindings = null;

  function setStatus(text, variant = '') {
    if (!statusPill) return;
    statusPill.textContent = text;
    statusPill.className = 'pill';
    if (variant) statusPill.classList.add(`pill-${variant}`);
  }

  function renderTargets(targets) {
    if (!targetsListEl) return;
    targetsListEl.textContent = '';
    for (const target of targets) {
      const li = document.createElement('li');
      li.className = 'timeline-item';
      const header = document.createElement('div');
      header.className = 'timeline-item-header';
      const host = document.createElement('span');
      host.className = 'mono';
      host.textContent = `${target.host} (${target.label || 'authorized'})`;
      const pill = document.createElement('span');
      pill.className = target.authorized ? 'pill pill-ok' : 'pill pill-danger';
      pill.textContent = target.authorized ? 'authorized' : 'blocked';
      header.append(host, pill);
      li.appendChild(header);
      targetsListEl.appendChild(li);
    }
  }

  function renderReports(reports) {
    if (!reportsListEl) return;
    reportsListEl.textContent = '';
    if (reports.length === 0) {
      const li = document.createElement('li');
      li.className = 'small-note';
      li.textContent = 'No saved security audit reports yet.';
      reportsListEl.appendChild(li);
      return;
    }
    for (const report of reports) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'list-item-btn';
      const left = document.createElement('span');
      left.textContent = report.target || report.id;
      const right = document.createElement('span');
      right.className = 'muted';
      right.textContent = report.created_at || report.createdAt || '';
      btn.append(left, right);
      btn.addEventListener('click', () => {
        if (outputEl) {
          outputEl.textContent = report.markdown_report || report.markdownReport || JSON.stringify(report, null, 2);
        }
      });
      li.appendChild(btn);
      reportsListEl.appendChild(li);
    }
  }

  async function refresh() {
    if (auditUrlInput && !auditUrlInput.value) {
      auditUrlInput.value = window.location.origin;
    }
    try {
      const [targetsData, reportsData] = await Promise.all([
        api.listSecurityTargets(),
        api.listSecurityReports()
      ]);
      renderTargets(unwrapList(targetsData, 'targets'));
      renderReports(unwrapList(reportsData, 'reports'));
    } catch (err) {
      if (outputEl) outputEl.textContent = `Security load error: ${err.message}`;
    }
  }

  async function runHeaderAudit() {
    const url = (auditUrlInput?.value || window.location.origin).trim();
    const authorized = Boolean(authorizedCheck?.checked);
    try {
      setStatus('auditing', 'warn');
      const res = await api.auditHeaders({ url, authorized });
      lastHeaderAudit = res;
      setStatus(`score ${res.score}/${res.maxScore}`, res.score === res.maxScore ? 'ok' : 'warn');
      if (outputEl) outputEl.textContent = JSON.stringify(res, null, 2);
      a11y.announce(`Header audit completed: score ${res.score} of ${res.maxScore}.`, 'polite');
    } catch (err) {
      setStatus(err.code || 'blocked', 'danger');
      if (outputEl) outputEl.textContent = `Header audit failed (${err.code || err.status}): ${err.message}`;
      a11y.announce(`Header audit failed: ${err.message}`, 'assertive');
    }
  }

  async function runPortScan() {
    const host = (scanHostInput?.value || '127.0.0.1').trim();
    const ports = (scanPortsInput?.value || '80,443,3000,4170,8080')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
    const authorized = Boolean(authorizedCheck?.checked);

    try {
      setStatus('scanning', 'warn');
      const res = await api.scanPorts({ host, ports, authorized });
      lastPortScan = res;
      const openCount = Array.isArray(res.openPorts) ? res.openPorts.length : 0;
      setStatus(`${openCount} open / ${res.scannedCount} scanned`, 'ok');
      if (outputEl) outputEl.textContent = JSON.stringify(res, null, 2);
      a11y.announce(`Port scan on ${host} completed: ${openCount} open ports.`, 'polite');
    } catch (err) {
      setStatus(err.code || 'blocked', 'danger');
      if (outputEl) outputEl.textContent = `Port scan failed (${err.code || err.status}): ${err.message}`;
      a11y.announce(`Port scan failed: ${err.message}`, 'assertive');
    }
  }

  async function runCryptoInspect() {
    const mode = cryptoModeSelect?.value || 'password';
    const input = cryptoInput?.value || '';
    try {
      const res = await api.inspectCrypto({ mode, input });
      lastCryptoFindings = res;
      setStatus(`crypto:${mode}`, 'ok');
      if (outputEl) outputEl.textContent = JSON.stringify(res, null, 2);
      a11y.announce(`Crypto inspection (${mode}) completed.`, 'polite');
    } catch (err) {
      setStatus('error', 'danger');
      if (outputEl) outputEl.textContent = `Crypto inspection error: ${err.message}`;
    }
  }

  async function saveReport() {
    const target = (scanHostInput?.value || auditUrlInput?.value || '127.0.0.1').trim();
    try {
      const res = await api.saveSecurityReport({
        target,
        portScan: lastPortScan,
        headerAudit: lastHeaderAudit,
        cryptoFindings: lastCryptoFindings
      });
      setStatus('report saved', 'ok');
      if (outputEl) {
        outputEl.textContent = res.markdownReport || res.markdown_report || JSON.stringify(res, null, 2);
      }
      await refresh();
      a11y.announce(`Saved security audit report for ${target}.`, 'polite');
    } catch (err) {
      setStatus('error', 'danger');
      if (outputEl) outputEl.textContent = `Report save error: ${err.message}`;
    }
  }

  function init() {
    auditBtn?.addEventListener('click', runHeaderAudit);
    scanBtn?.addEventListener('click', runPortScan);
    saveReportBtn?.addEventListener('click', saveReport);

    addTargetForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const host = (newTargetHostInput?.value || '').trim();
      const label = (newTargetLabelInput?.value || 'Authorized Target').trim();
      if (!host) return;
      try {
        await api.registerSecurityTarget({ host, label, authorized: true });
        if (newTargetHostInput) newTargetHostInput.value = '';
        if (newTargetLabelInput) newTargetLabelInput.value = '';
        await refresh();
        a11y.announce(`Authorized target ${host}.`, 'polite');
      } catch (err) {
        if (outputEl) outputEl.textContent = `Authorize target failed: ${err.message}`;
      }
    });

    cryptoForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      runCryptoInspect();
    });
  }

  return {
    init,
    refresh,
    save: saveReport,
    runPrimary: runHeaderAudit
  };
}
