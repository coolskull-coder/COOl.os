// Jarvis OS — Offline-Safe Voice / Text Quick Actions Bar
import { requestJson } from './api.js';

export function createQuickActionsBar({ onExecuted, onClientDirective, a11y, api: customApi } = {}) {
  let rootEl = null;
  let formEl = null;
  let inputEl = null;
  let runBtnEl = null;
  let micBtnEl = null;
  let statusEl = null;
  let recognition = null;
  let listening = false;
  let micAvailable = false;

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function callParse(text) {
    if (typeof customApi?.parseQuickAction === 'function') {
      return customApi.parseQuickAction(text);
    }
    return requestJson('/api/daily/quick-actions/parse', {
      method: 'POST',
      body: { text }
    });
  }

  async function checkMicCapability() {
    try {
      const SpeechRec =
        typeof window !== 'undefined'
          ? window.SpeechRecognition || window.webkitSpeechRecognition
          : null;
      if (!SpeechRec) return { available: false, reason: 'SpeechRecognition unavailable; using local text bar.' };

      const policyAllows =
        typeof document !== 'undefined' &&
        document.featurePolicy &&
        typeof document.featurePolicy.allowsFeature === 'function'
          ? document.featurePolicy.allowsFeature('microphone')
          : false;

      if (!policyAllows) {
        return { available: false, reason: 'Microphone disabled by Permissions-Policy; local text mode active.' };
      }

      const privacy = await requestJson('/api/system/privacy-audit').catch(() => null);
      const settings = privacy?.settings || {};
      if (settings.airGapMode || !settings.telemetryEnabled) {
        return { available: false, reason: 'Zero-Telemetry / Air-Gap mode active; using offline text parser.' };
      }

      if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        const perm = await navigator.permissions.query({ name: 'microphone' });
        if (perm.state !== 'granted') {
          return { available: false, reason: 'Microphone permission not granted; using local text parser.' };
        }
      }

      return { available: true, reason: 'Local dictation ready.' };
    } catch {
      return { available: false, reason: 'Local text quick actions active.' };
    }
  }

  async function runText(rawText) {
    const text = String(rawText || '').trim();
    if (!text) {
      if (statusEl) statusEl.textContent = 'Enter a quick action (e.g. "set timer 5m", "volume 50", "snap left").';
      return null;
    }
    if (runBtnEl) runBtnEl.disabled = true;
    try {
      const res = await callParse(text);
      if (statusEl) {
        statusEl.textContent = res.message || (res.handled ? 'Quick action executed.' : 'No quick action matched.');
        statusEl.dataset.handled = res.handled ? 'true' : 'false';
      }
      if (res.handled) {
        if (res.clientDirective && res.clientDirective.type !== 'none' && typeof onClientDirective === 'function') {
          await onClientDirective(res.clientDirective, res);
        }
        if (typeof onExecuted === 'function') {
          await onExecuted(res);
        }
        a11y?.announce?.(res.message || 'Quick action executed.', 'polite');
      }
      return res;
    } catch (err) {
      if (statusEl) statusEl.textContent = `Quick action error: ${err.message}`;
      a11y?.announce?.(`Quick action error: ${err.message}`, 'assertive');
      return null;
    } finally {
      if (runBtnEl) runBtnEl.disabled = false;
    }
  }

  function buildDom() {
    if (rootEl || typeof document === 'undefined') return rootEl;

    rootEl = makeEl('div', 'card stack-sm');
    rootEl.id = 'quick-actions-bar';
    rootEl.setAttribute('data-mic-state', 'checking');

    const header = makeEl('div', 'row-between');
    header.appendChild(makeEl('span', 'field-label', 'Quick Actions (Offline Deterministic Parser)'));
    const chips = makeEl('span', 'small-note mono', 'timer 5m | alarm 07:30 | volume 50 | snap left | workspace 2');
    header.appendChild(chips);

    formEl = makeEl('form', 'row-wrap');
    formEl.id = 'quick-actions-form';

    inputEl = document.createElement('input');
    inputEl.type = 'text';
    inputEl.id = 'quick-actions-input';
    inputEl.className = 'input';
    inputEl.placeholder = 'Type quick action: "set timer 5m", "mute", "dnd on", "open clock"...';
    inputEl.setAttribute('aria-label', 'Quick action command');

    runBtnEl = makeEl('button', 'btn btn-primary btn-sm', 'Run Action');
    runBtnEl.type = 'submit';
    runBtnEl.id = 'quick-actions-run-btn';

    micBtnEl = makeEl('button', 'btn btn-sm', 'Dictate (Offline Text Fallback)');
    micBtnEl.type = 'button';
    micBtnEl.id = 'quick-actions-mic-btn';
    micBtnEl.disabled = true;

    formEl.append(inputEl, runBtnEl, micBtnEl);

    statusEl = makeEl('div', 'small-note mono', 'Local text quick actions ready.');
    statusEl.id = 'quick-actions-status';

    rootEl.append(header, formEl, statusEl);

    formEl.addEventListener('submit', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await runText(inputEl.value);
    });

    micBtnEl.addEventListener('click', () => {
      if (!micAvailable) return;
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec) return;
      if (listening && recognition) {
        recognition.stop();
        listening = false;
        micBtnEl.textContent = 'Dictate';
        return;
      }
      try {
        recognition = new SpeechRec();
        recognition.continuous = false;
        recognition.interimResults = false;
        recognition.onresult = (ev) => {
          const transcript = ev?.results?.[0]?.[0]?.transcript || '';
          if (transcript && inputEl) {
            inputEl.value = transcript;
            void runText(transcript);
          }
        };
        recognition.onerror = () => {
          listening = false;
          micBtnEl.textContent = 'Dictate (Text Fallback)';
        };
        recognition.onend = () => {
          listening = false;
          micBtnEl.textContent = 'Dictate';
        };
        listening = true;
        micBtnEl.textContent = 'Stop Listening';
        recognition.start();
      } catch {
        listening = false;
        micBtnEl.disabled = true;
      }
    });

    void checkMicCapability().then((cap) => {
      micAvailable = cap.available;
      if (rootEl) rootEl.setAttribute('data-mic-state', cap.available ? 'ready' : 'text-fallback');
      if (micBtnEl) {
        micBtnEl.disabled = !cap.available;
        micBtnEl.textContent = cap.available ? 'Dictate' : 'Text Mode';
      }
      if (statusEl) statusEl.textContent = cap.reason;
    });

    return rootEl;
  }

  function mount(containerEl) {
    const el = buildDom();
    if (containerEl && el && el.parentElement !== containerEl) {
      containerEl.appendChild(el);
    }
    return el;
  }

  function focus() {
    inputEl?.focus();
  }

  function destroy() {
    if (recognition && listening) {
      try {
        recognition.stop();
      } catch {
        // ignore
      }
    }
    listening = false;
    recognition = null;
  }

  return {
    get element() {
      return buildDom();
    },
    mount,
    focus,
    runText,
    destroy
  };
}
