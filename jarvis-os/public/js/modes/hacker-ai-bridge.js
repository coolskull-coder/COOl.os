// Jarvis OS — Hacker Mode AI Bridge (OpenUltron + Friend's Customized Jarvis AI Hook)
// Your friend can plug in their custom Jarvis AI via window.JarvisHackerBridge.registerCustomAgent(handler)

import { requestJson } from '../api.js';

const SAFETY_GUARDRAILS = Object.freeze({
  desktopControlDisabled: true, // OpenUltron Step 3 fix: no unapproved keyboard/mouse takeover
  unauthorizedScanDisabled: true, // OpenUltron Step 3 fix: no unauthorized website scanning
  paymentAndPersonalLocked: true
});

let customAgentHandler = null;

export const hackerAiBridge = {
  safety: SAFETY_GUARDRAILS,

  registerCustomAgent(handler) {
    if (typeof handler === 'function') {
      customAgentHandler = handler;
      return true;
    }
    return false;
  },

  hasCustomAgent() {
    return typeof customAgentHandler === 'function';
  },

  async ask(prompt, { preferredProviderId = 'local-jarvis-core' } = {}) {
    const clean = String(prompt || '').trim();
    if (!clean) {
      return { ok: false, source: 'validation', text: 'Enter a command or question for Ultron / Jarvis.' };
    }

    // 1. Use friend's customized Jarvis AI if registered
    if (typeof customAgentHandler === 'function') {
      try {
        const res = await customAgentHandler(clean, { safety: SAFETY_GUARDRAILS });
        return {
          ok: true,
          source: 'custom-jarvis-friend',
          text: typeof res === 'string' ? res : JSON.stringify(res, null, 2)
        };
      } catch (err) {
        return { ok: false, source: 'custom-jarvis-friend', text: `Custom Jarvis error: ${err.message}` };
      }
    }

    // 2. Route through Jarvis OS AI Router (supports OmniRoute jarvis-free, Ollama, Sarvam, Groq, etc. + PII redaction)
    try {
      const routed = await requestJson('/api/ai/route', {
        method: 'POST',
        body: {
          prompt: clean,
          strategy: 'local-first',
          preferredProviderId
        }
      });
      return {
        ok: true,
        source: routed.providerName || routed.providerId || 'ultron-router',
        text: routed.output || routed.reply || routed.text || JSON.stringify(routed)
      };
    } catch (err) {
      return { ok: false, source: 'ultron-router', text: `Ultron router error: ${err.message}` };
    }
  }
};

if (typeof window !== 'undefined') {
  window.JarvisHackerBridge = hackerAiBridge;
}
