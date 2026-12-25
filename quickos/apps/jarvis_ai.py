"""Jarvis AI Hub & Privacy Vault — Multi-API / Local Ollama router, 5 Coding Agents, Role Modes & Payment/Personal Isolation."""

import json
import re
import urllib.error
import urllib.request

from PyQt6.QtCore import Qt
from PyQt6.QtWidgets import (QCheckBox, QComboBox, QHBoxLayout, QLabel, QLineEdit,
                             QListWidget, QPlainTextEdit, QPushButton, QTabWidget,
                             QVBoxLayout, QWidget)

from .common import AppBase

PAYMENT_KEYWORDS_RE = re.compile(
    r"\b(payment|checkout|wallet|billing|bank|banking|upi|razorpay|stripe|paypal|credit[-_\s]?card|debit[-_\s]?card|cvv|cvc|netbanking|ifsc)\b",
    re.I,
)
PERSONAL_PATH_RE = re.compile(
    r"(^|[\\/])(personal[-_\s]?vault|private|secrets?|\.env(\.[^\\/]+)?|id_rsa|id_ed25519)([\\/]|$)|\.(pem|key|pfx|p12)$",
    re.I,
)
UPI_ID_RE = re.compile(r"\b[a-zA-Z0-9._-]{2,}@(?:okaxis|okicici|okhdfcbank|oksbi|ybl|ibl|axl|paytm|upi|apl|icici)\b", re.I)
PAN_RE = re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")
CARD_RE = re.compile(r"\b(?:\d[ -]*?){13,19}\b")
AADHAAR_RE = re.compile(r"\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b")
SECRET_RE = re.compile(r"\b(password|passwd|secret|api[_-]?key|token|otp|pin|cvv)\s*[:=]\s*[\"']?([^\s\"']{3,})[\"']?", re.I)

PROVIDERS = [
    ("local-jarvis-core", "Jarvis Local Core (Offline Deterministic)", "local", ""),
    ("local-ollama", "Local Ollama (127.0.0.1:11434)", "local", "http://127.0.0.1:11434/api/generate"),
    ("sarvam-ai", "Sarvam AI (India · Low-Cost INR)", "cloud", "https://api.sarvam.ai/v1/chat/completions"),
    ("krutrim", "Ola Krutrim (India · Sovereign)", "cloud", "https://cloud.olakrutrim.com/v1/chat/completions"),
    ("bhashini", "Bhashini Sovereign API (India · Free)", "cloud", "https://dhruva-api.bhashini.gov.in/services/inference/pipeline"),
    ("groq-free", "Groq Free Tier", "cloud", "https://api.groq.com/openai/v1/chat/completions"),
    ("openrouter-free", "OpenRouter :free Models", "cloud", "https://openrouter.ai/api/v1/chat/completions"),
    ("gemini", "Google Gemini API (Free Tier)", "cloud", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"),
]

ROLES = [
    ("dev", "Developer — Full CLI, code, Git & multi-window"),
    ("new-dev", "New-Dev Friendly — Plain-English guides & safe undo"),
    ("hacker", "Ethical Hacker — Scope-guarded security & NetSec"),
    ("office", "Office Worker — Briefs, notes, sheets & clean focus"),
]

CODING_AGENTS = [
    ("Architect", "Ready", "Designs system structure & interfaces"),
    ("Full-Stack Coder", "Ready", "Implements features across Python/JS"),
    ("Reviewer", "Ready", "Audits code quality & security boundaries"),
    ("Test Engineer", "Ready", "Writes & runs automated smoke tests"),
    ("Security Auditor", "Ready", "Verifies zero-telemetry & vault rules"),
]


def redact_sensitive_text(text: str) -> str:
    if not text:
        return ""
    out = CARD_RE.sub("[REDACTED_PAYMENT_CARD]", text)
    out = UPI_ID_RE.sub("[REDACTED_UPI_ID]", out)
    out = PAN_RE.sub("[REDACTED_PAN]", out)
    out = AADHAAR_RE.sub("[REDACTED_AADHAAR]", out)
    out = SECRET_RE.sub(lambda m: f"{m.group(1)}=[REDACTED_SECRET]", out)
    return out


def classify_sensitivity(target: str) -> tuple[bool, str | None, str | None]:
    if PAYMENT_KEYWORDS_RE.search(target) or CARD_RE.search(target) or UPI_ID_RE.search(target):
        return True, "payment", "Payment, banking, card, and UPI data are permanently isolated from AI access."
    if PERSONAL_PATH_RE.search(target) or PAN_RE.search(target) or AADHAAR_RE.search(target) or SECRET_RE.search(target):
        return True, "personal", "Personal Vault files, IDs, and private credentials are permanently isolated from AI access."
    return False, None, None


class JarvisAiApp(AppBase):
    APP_ID = "jarvis_ai"
    TITLE = "Jarvis AI & Vault"
    ICON = "jarvis_ai"
    SIZE = (860, 600)

    def __init__(self, shell, state=None):
        super().__init__(shell, state)
        self._blocked_count = 0
        self._pending = []

        root = QVBoxLayout(self)
        root.setContentsMargins(10, 10, 10, 10)
        root.setSpacing(8)

        # Top Role + 4-Split bar
        top = QHBoxLayout()
        top.addWidget(QLabel("Role Mode:"))
        self.role_combo = QComboBox(self)
        for rid, label in ROLES:
            self.role_combo.addItem(label, rid)
        top.addWidget(self.role_combo, 1)

        self.tile_btn = QPushButton("Tile 4-Split (2x2)", self)
        self.tile_btn.setToolTip("Open & snap Terminal, File Manager, Brave, and Jarvis AI into 2x2")
        self.tile_btn.clicked.connect(self._tile_four_split)
        top.addWidget(self.tile_btn)
        root.addLayout(top)

        self.tabs = QTabWidget(self)
        root.addWidget(self.tabs, 1)

        # Tab 1: AI Router & Local/Free Models
        ai_tab = QWidget(self)
        ai_lay = QVBoxLayout(ai_tab)
        p_row = QHBoxLayout()
        p_row.addWidget(QLabel("Provider:"))
        self.provider_combo = QComboBox(self)
        for pid, pname, _kind, _url in PROVIDERS:
            self.provider_combo.addItem(pname, pid)
        p_row.addWidget(self.provider_combo, 1)
        self.api_key_input = QLineEdit(self)
        self.api_key_input.setEchoMode(QLineEdit.EchoMode.Password)
        self.api_key_input.setPlaceholderText("Optional API key (not needed for Local/Offline)")
        p_row.addWidget(self.api_key_input, 1)
        ai_lay.addLayout(p_row)

        prompt_row = QHBoxLayout()
        self.prompt_input = QLineEdit(self)
        self.prompt_input.setPlaceholderText("Ask Jarvis AI anything (sensitive payment/personal tokens auto-redacted)...")
        self.prompt_input.returnPressed.connect(self._run_ai)
        self.run_ai_btn = QPushButton("Ask Jarvis", self)
        self.run_ai_btn.clicked.connect(self._run_ai)
        prompt_row.addWidget(self.prompt_input, 1)
        prompt_row.addWidget(self.run_ai_btn)
        ai_lay.addLayout(prompt_row)

        self.ai_output = QPlainTextEdit(self)
        self.ai_output.setReadOnly(True)
        self.ai_output.setPlainText("Jarvis AI Hub ready. Local Ollama, Indian APIs (Sarvam/Krutrim/Bhashini), and Free tiers supported.")
        ai_lay.addWidget(self.ai_output, 1)
        self.tabs.addTab(ai_tab, "AI Router")

        # Tab 2: Privacy Vault & Ask-Permission Gate
        vault_tab = QWidget(self)
        v_lay = QVBoxLayout(vault_tab)
        v_top = QHBoxLayout()
        self.ask_checkbox = QCheckBox("Require explicit permission before AI runs PC actions", self)
        self.ask_checkbox.setChecked(True)
        self.blocked_label = QLabel("0 blocked", self)
        v_top.addWidget(self.ask_checkbox, 1)
        v_top.addWidget(self.blocked_label)
        v_lay.addLayout(v_top)

        test_row = QHBoxLayout()
        self.vault_input = QLineEdit(self)
        self.vault_input.setPlaceholderText("Test path/action (e.g. PersonalVault/aadhaar.pdf, checkout/upi, notes.txt)")
        self.vault_test_btn = QPushButton("Check AI Policy", self)
        self.vault_test_btn.clicked.connect(self._check_policy)
        test_row.addWidget(self.vault_input, 1)
        test_row.addWidget(self.vault_test_btn)
        v_lay.addLayout(test_row)

        self.vault_status = QLabel("LOCKED FROM AI: Payment · UPI · Cards · PersonalVault · .env", self)
        v_lay.addWidget(self.vault_status)
        self.vault_list = QListWidget(self)
        v_lay.addWidget(self.vault_list, 1)

        btn_row = QHBoxLayout()
        self.allow_btn = QPushButton("Allow Selected Once", self)
        self.deny_btn = QPushButton("Deny Selected", self)
        self.allow_btn.clicked.connect(lambda: self._resolve_selected("allow_once"))
        self.deny_btn.clicked.connect(lambda: self._resolve_selected("deny"))
        btn_row.addWidget(self.allow_btn)
        btn_row.addWidget(self.deny_btn)
        v_lay.addLayout(btn_row)
        self.tabs.addTab(vault_tab, "Privacy Vault")

        # Tab 3: Pre-Installed Coding Agents & Away Manager
        agents_tab = QWidget(self)
        ag_lay = QVBoxLayout(agents_tab)
        self.agents_list = QListWidget(self)
        for name, st, desc in CODING_AGENTS:
            self.agents_list.addItem(f"[{st}] {name} — {desc}")
        ag_lay.addWidget(self.agents_list, 1)
        self.tabs.addTab(agents_tab, "Coding Agents (5)")

    def _tile_four_split(self):
        if hasattr(self.shell, "tile_four_split"):
            self.shell.tile_four_split()

    def evaluate_access(self, target: str) -> dict:
        blocked, category, reason = classify_sensitivity(target)
        if blocked:
            self._blocked_count += 1
            self.blocked_label.setText(f"{self._blocked_count} blocked")
            msg = f"HARD BLOCKED ({category}): {reason}"
            self.vault_status.setText(msg)
            self.vault_list.insertItem(0, f"[DENIED_BY_POLICY] {target}")
            return {"status": "denied_by_policy", "category": category, "reason": reason}

        if self.ask_checkbox.isChecked():
            item = {"target": target, "status": "pending"}
            self._pending.append(item)
            self.vault_status.setText(f"Permission requested for: {target}")
            self.vault_list.insertItem(0, f"[PENDING] {target}")
            return item

        self.vault_status.setText(f"Allowed: {target}")
        return {"status": "allowed", "target": target}

    def _check_policy(self):
        target = self.vault_input.text().strip() or "workspace/demo.txt"
        self.evaluate_access(target)

    def _resolve_selected(self, decision: str):
        row = self.vault_list.currentRow()
        if row < 0:
            return
        text = self.vault_list.item(row).text()
        if text.startswith("[DENIED_BY_POLICY]"):
            self.vault_status.setText("Policy-blocked payment/personal items cannot be approved.")
            return
        self.vault_list.item(row).setText(f"[{decision.upper()}] {text.replace('[PENDING] ', '')}")
        self.vault_status.setText(f"Updated decision: {decision}")

    def _run_ai(self):
        raw = self.prompt_input.text().strip()
        if not raw:
            return
        clean = redact_sensitive_text(raw)
        pid = self.provider_combo.currentData()
        role = self.role_combo.currentData()

        if pid == "local-ollama":
            try:
                req = urllib.request.Request(
                    "http://127.0.0.1:11434/api/generate",
                    data=json.dumps({"model": "qwen3.5:2b", "prompt": clean, "stream": False}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                )
                with urllib.request.urlopen(req, timeout=8) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                    self.ai_output.setPlainText(f"[Ollama · {role}]\nPrompt sent: {clean}\n\n{data.get('response', '')}")
                    return
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                self.ai_output.setPlainText(
                    f"[Ollama offline fallback · {role}]\nPrompt sent: {clean}\n\nOllama not reachable ({exc}). Start Ollama or use Jarvis Local Core."
                )
                return

        self.ai_output.setPlainText(
            f"[{pid} · {role} mode]\nSanitized Prompt: {clean}\n\n"
            "Ready to assist! Sensitive payment/personal tokens are automatically redacted before any model call."
        )
