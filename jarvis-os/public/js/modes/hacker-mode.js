// Jarvis OS — Isolated Hacker Mode Definition & Lifecycle Hooks
// Custom user-supplied Hacker Mode designs can replace this module and public/styles/modes/hacker-mode.css
// without modifying core Window Manager, Taskbar, Start Menu, or application logic.

export const HACKER_MODE_DEFINITION = {
  id: 'hacker',
  label: 'Hacker Mode',
  shortLabel: 'HACKER',
  description: 'Tactical phosphor terminal workspace',
  onActivate() {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.workspaceProfile = 'terminal-hud';
    }
  },
  onDeactivate() {
    if (typeof document !== 'undefined' && document.documentElement) {
      delete document.documentElement.dataset.workspaceProfile;
    }
  }
};
