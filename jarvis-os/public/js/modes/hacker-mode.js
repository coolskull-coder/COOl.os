// Jarvis OS — Hacker Mode Definition & OpenUltron Red Neural Orb + HUD
import { hackerAiBridge } from './hacker-ai-bridge.js';

let dockEl = null;
let hudEl = null;
let orbBtnEl = null;
let outputEl = null;
let inputEl = null;

function ensureUltronUi() {
  if (typeof document === 'undefined' || dockEl) return;

  dockEl = document.createElement('div');
  dockEl.id = 'ultron-orb-dock';
  dockEl.className = 'ultron-orb-dock';
  dockEl.setAttribute('aria-label', 'OpenUltron Assistant');

  hudEl = document.createElement('section');
  hudEl.id = 'ultron-hud-panel';
  hudEl.className = 'ultron-hud-panel';
  hudEl.setAttribute('aria-label', 'Ultron Tactical HUD');
  hudEl.setAttribute('hidden', '');

  const header = document.createElement('div');
  header.className = 'ultron-hud-header';
  const title = document.createElement('span');
  title.className = 'ultron-hud-title';
  title.textContent = 'ULTRON // HACKER HUD';
  const badge = document.createElement('span');
  badge.className = 'ultron-safety-badge';
  badge.textContent = 'SAFE GUARD: NO AUTO-INPUT';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn btn-sm';
  closeBtn.textContent = 'Hide';
  closeBtn.addEventListener('click', () => hudEl.setAttribute('hidden', ''));
  header.append(title, badge, closeBtn);

  outputEl = document.createElement('pre');
  outputEl.id = 'ultron-hud-output';
  outputEl.className = 'ultron-hud-output';
  outputEl.textContent = 'Ultron Orb active. Voice/Text HUD ready (OmniRoute jarvis-free / Ollama / Custom Jarvis Bridge).';

  const form = document.createElement('form');
  form.id = 'ultron-hud-form';
  form.className = 'ultron-hud-form';
  inputEl = document.createElement('input');
  inputEl.id = 'ultron-hud-input';
  inputEl.type = 'text';
  inputEl.className = 'input';
  inputEl.placeholder = 'Ask Ultron or Custom Jarvis...';
  const sendBtn = document.createElement('button');
  sendBtn.type = 'submit';
  sendBtn.className = 'btn btn-primary btn-sm';
  sendBtn.textContent = 'Send';
  form.append(inputEl, sendBtn);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = inputEl.value.trim();
    if (!q) return;
    inputEl.value = '';
    orbBtnEl?.setAttribute('data-state', 'thinking');
    outputEl.textContent = `> ${q}\n[Ultron thinking...]`;
    const res = await hackerAiBridge.ask(q);
    orbBtnEl?.setAttribute('data-state', 'ready');
    outputEl.textContent = `> ${q}\n[${res.source}]\n${res.text}`;
  });

  hudEl.append(header, outputEl, form);

  orbBtnEl = document.createElement('button');
  orbBtnEl.id = 'ultron-orb-btn';
  orbBtnEl.type = 'button';
  orbBtnEl.className = 'ultron-orb-btn';
  orbBtnEl.setAttribute('data-state', 'ready');
  orbBtnEl.setAttribute('aria-label', 'Toggle Ultron HUD');
  orbBtnEl.title = 'OpenUltron Neural Orb (Click for HUD)';
  const core = document.createElement('span');
  core.className = 'ultron-orb-core';
  core.setAttribute('aria-hidden', 'true');
  orbBtnEl.appendChild(core);

  orbBtnEl.addEventListener('click', () => {
    if (hudEl.hasAttribute('hidden')) {
      hudEl.removeAttribute('hidden');
      inputEl?.focus();
    } else {
      hudEl.setAttribute('hidden', '');
    }
  });

  dockEl.append(hudEl, orbBtnEl);
  document.body.appendChild(dockEl);
}

export const HACKER_MODE_DEFINITION = {
  id: 'hacker',
  label: 'Hacker Mode',
  shortLabel: 'HACKER',
  description: 'Tactical phosphor terminal workspace with OpenUltron Neural Orb & Custom Jarvis AI Bridge',
  onActivate() {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.workspaceProfile = 'terminal-hud';
      ensureUltronUi();
      dockEl?.removeAttribute('hidden');
    }
  },
  onDeactivate() {
    if (typeof document !== 'undefined' && document.documentElement) {
      delete document.documentElement.dataset.workspaceProfile;
      hudEl?.setAttribute('hidden', '');
      dockEl?.setAttribute('hidden', '');
    }
  }
};
