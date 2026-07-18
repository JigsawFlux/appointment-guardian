'use strict';

const API_BASE = window.location.port === '3000' ? 'http://localhost:3001' : '';

let toastTimer = null;
let queuePollTimer = null;

// ── Tab navigation ────────────────────────────────────────────────────────────
function activateTab(name) {
  document.querySelectorAll('.tab-btn').forEach(b => {
    const active = b.dataset.tab === name;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active);
  });
  document.querySelectorAll('.tab-panel').forEach(p => {
    const active = p.id === `tab-${name}`;
    p.classList.toggle('active', active);
    p.hidden = !active;
  });
  if (name === 'queue') loadQueue();
  if (name === 'all')   loadAll();
}

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => activateTab(btn.dataset.tab));
});

// ── Queue tab ─────────────────────────────────────────────────────────────────
document.getElementById('refreshQueue').addEventListener('click', loadQueue);

async function loadQueue() {
  const el = document.getElementById('queueContent');
  try {
    const appointments = await apiFetch('GET', '/api/appointments/queue');
    const badge = document.getElementById('queueBadge');
    badge.textContent = appointments.length;
    badge.hidden = appointments.length === 0;

    if (!appointments.length) {
      el.innerHTML = '<p class="empty-state">No appointments in queue — all clear.</p>';
      return;
    }
    el.innerHTML = `<div class="card-grid">${appointments.map(renderApptCard).join('')}</div>`;
    bindCardActions(el);
  } catch (err) {
    el.innerHTML = `<p class="empty-state">Failed to load: ${esc(err.message)}</p>`;
  }
}

// ── All appointments tab ──────────────────────────────────────────────────────
document.getElementById('refreshAll').addEventListener('click', loadAll);
document.getElementById('statusFilter').addEventListener('change', loadAll);

async function loadAll() {
  const el = document.getElementById('allContent');
  const status = document.getElementById('statusFilter').value;
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  try {
    const appointments = await apiFetch('GET', `/api/appointments${qs}`);
    if (!appointments.length) {
      el.innerHTML = '<p class="empty-state">No appointments found.</p>';
      return;
    }
    el.innerHTML = `
      <div class="data-table-wrap">
        <table class="data-table">
          <thead><tr>
            <th>Specialty</th>
            <th>Scheduled</th>
            <th>Phone</th>
            <th>Status</th>
            <th></th>
          </tr></thead>
          <tbody>
            ${appointments.map(a => `
              <tr>
                <td><strong>${esc(a.specialty ?? '—')}</strong></td>
                <td style="white-space:nowrap;font-size:.82rem">${formatDate(a.scheduled_at)}</td>
                <td style="font-size:.82rem">${maskPhone(a.patient_phone)}</td>
                <td><span class="status-badge status-${esc(a.status)}">${esc(a.status)}</span></td>
                <td><button class="btn-ghost btn-sm" data-action="detail" data-id="${esc(a.id)}">View</button></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>`;
    bindCardActions(el);
  } catch (err) {
    el.innerHTML = `<p class="empty-state">Failed to load: ${esc(err.message)}</p>`;
  }
}

// ── Card rendering ────────────────────────────────────────────────────────────
function renderApptCard(a) {
  const date = formatDate(a.scheduled_at);
  const reminderPreview = a.reminder_text
    ? `<div class="appt-reminder">${esc(a.reminder_text)}</div>`
    : '';

  const actions = buildActions(a);

  return `
    <div class="appt-card" data-id="${esc(a.id)}">
      <div class="appt-card-left">
        <div class="appt-specialty">${esc(a.specialty ?? 'Outpatient')}</div>
        <div class="appt-meta">${date} · ${maskPhone(a.patient_phone)} · ${esc(a.patient_language)}</div>
        ${reminderPreview}
      </div>
      <div class="appt-card-right">
        <span class="status-badge status-${esc(a.status)}">${esc(a.status)}</span>
        <div class="appt-actions">${actions}</div>
      </div>
    </div>`;
}

function buildActions(a) {
  const buttons = [];
  buttons.push(`<button class="btn-ghost btn-sm" data-action="detail" data-id="${esc(a.id)}">Detail</button>`);

  if (['REMINDER_QUEUED', 'AWAITING_RESPONSE', 'CHANGE_REQUESTED', 'HELP_REQUESTED', 'TASK_OPEN'].includes(a.status)) {
    buttons.push(`<button class="btn-primary btn-sm" data-action="confirm" data-id="${esc(a.id)}">Confirm</button>`);
    buttons.push(`<button class="btn-danger btn-sm" data-action="cancel" data-id="${esc(a.id)}">Cancel</button>`);
  }

  if (a.status === 'NON_RESPONSE') {
    buttons.push(`<button class="btn-danger btn-sm" data-action="dna" data-id="${esc(a.id)}">Mark DNA</button>`);
    buttons.push(`<button class="btn-primary btn-sm" data-action="confirm" data-id="${esc(a.id)}">Confirm</button>`);
  }

  if (['REMINDER_QUEUED', 'AWAITING_RESPONSE'].includes(a.status)) {
    buttons.push(`<button class="btn-secondary btn-sm" data-action="sim-help" data-id="${esc(a.id)}">Sim: Help</button>`);
    buttons.push(`<button class="btn-secondary btn-sm" data-action="sim-change" data-id="${esc(a.id)}">Sim: Change</button>`);
  }

  return buttons.join('');
}

function bindCardActions(container) {
  container.querySelectorAll('[data-action]').forEach(el => {
    el.addEventListener('click', async () => {
      const action = el.dataset.action;
      const id = el.dataset.id;
      await handleAction(action, id);
    });
  });
}

async function handleAction(action, id) {
  try {
    switch (action) {
      case 'detail':
        await openDetail(id);
        break;
      case 'confirm':
        await apiFetch('POST', `/api/appointments/${id}/confirm`);
        showToast('Appointment confirmed');
        refreshCurrentTab();
        break;
      case 'cancel':
        if (!confirm('Mark this appointment as cancelled?')) return;
        await apiFetch('POST', `/api/appointments/${id}/cancel`);
        showToast('Appointment cancelled');
        refreshCurrentTab();
        break;
      case 'dna':
        if (!confirm('Mark as Did Not Attend (DNA)?')) return;
        await apiFetch('POST', `/api/appointments/${id}/dna`);
        showToast('Marked as DNA');
        refreshCurrentTab();
        break;
      case 'sim-help':
        await apiFetch('POST', `/api/appointments/${id}/simulate-reply`, { intent: 'help' });
        showToast('Simulated: patient needs help — task created');
        refreshCurrentTab();
        break;
      case 'sim-change':
        await apiFetch('POST', `/api/appointments/${id}/simulate-reply`, { intent: 'change' });
        showToast('Simulated: patient wants to change date');
        refreshCurrentTab();
        break;
    }
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

// ── Appointment detail modal ──────────────────────────────────────────────────
async function openDetail(id) {
  const modal = document.getElementById('detailModal');
  const body  = document.getElementById('modalContent');
  const title = document.getElementById('modalTitle');

  body.innerHTML = '<p style="padding:1rem">Loading…</p>';
  modal.hidden = false;

  try {
    const a = await apiFetch('GET', `/api/appointments/${id}`);
    title.textContent = `${a.specialty} — ${formatDate(a.scheduled_at)}`;

    const messagesHtml = (a.messages || []).map(m => `
      <li>
        <span class="msg-${m.direction}">${m.direction === 'inbound' ? '← Patient' : '→ System'}</span>
        <span>${esc(m.content)}</span>
        <span class="msg-time">${relTime(m.sent_at)}</span>
      </li>`).join('') || '<li style="color:var(--text-muted)">No messages</li>';

    const tasksHtml = (a.tasks || []).map(t => `
      <li>
        <span>${esc(t.task_type)}</span>
        ${t.barrier_type ? `<span>Barrier: ${esc(t.barrier_type)}</span>` : ''}
        ${t.routing_target ? `<span>→ ${esc(t.routing_target)}</span>` : ''}
        <span class="status-badge status-${esc(t.status)}">${esc(t.status)}</span>
      </li>`).join('') || '<li style="color:var(--text-muted)">No tasks</li>';

    const auditHtml = (a.audit || []).slice(-10).reverse().map(e => `
      <li>
        <span class="msg-time">${relTime(e.created_at)}</span>
        <span>${esc(e.event_type)}</span>
        <span style="color:var(--text-muted)">${esc(e.actor)}</span>
      </li>`).join('') || '<li style="color:var(--text-muted)">No audit events</li>';

    body.innerHTML = `
      <div style="margin-bottom:.5rem">
        <span class="status-badge status-${esc(a.status)}">${esc(a.status)}</span>
        <span style="font-size:.8rem;color:var(--text-muted);margin-left:.5rem">
          ${maskPhone(a.patient_phone)} · ${esc(a.patient_language)}
        </span>
      </div>
      ${a.reminder_text ? `
        <div class="modal-section">
          <h4>Reminder Text (queued)</h4>
          <div class="appt-reminder">${esc(a.reminder_text)}</div>
        </div>` : ''}
      <div class="modal-section">
        <h4>Messages</h4>
        <ul>${messagesHtml}</ul>
      </div>
      <div class="modal-section">
        <h4>Tasks</h4>
        <ul>${tasksHtml}</ul>
      </div>
      <div class="modal-section">
        <h4>Audit Log (last 10)</h4>
        <ul>${auditHtml}</ul>
      </div>`;
  } catch (err) {
    body.innerHTML = `<p class="empty-state">Failed: ${esc(err.message)}</p>`;
  }
}

document.getElementById('modalClose').addEventListener('click', closeModal);
document.getElementById('modalBackdrop').addEventListener('click', closeModal);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

function closeModal() {
  document.getElementById('detailModal').hidden = true;
}

// ── Connectivity ──────────────────────────────────────────────────────────────
async function checkConnectivity() {
  const dot   = document.getElementById('syncDot');
  const label = document.getElementById('syncLabel');
  dot.className = 'sync-dot checking';
  label.textContent = '…';
  try {
    const status = await apiFetch('GET', '/api/status');
    dot.className = 'sync-dot online';
    const fhirOk = status.fhir?.reachable;
    label.textContent = fhirOk ? 'Online' : 'Online (FHIR offline)';
  } catch {
    dot.className = 'sync-dot offline';
    label.textContent = 'Offline';
  }
}

// ── Auto-refresh ──────────────────────────────────────────────────────────────
function startPolling() {
  clearInterval(queuePollTimer);
  queuePollTimer = setInterval(() => {
    if (document.getElementById('tab-queue').classList.contains('active')) {
      loadQueue();
    }
  }, 30_000);
}

function refreshCurrentTab() {
  const active = document.querySelector('.tab-btn.active');
  if (active?.dataset.tab === 'queue') loadQueue();
  if (active?.dataset.tab === 'all')   loadAll();
}

// ── API helper ────────────────────────────────────────────────────────────────
async function apiFetch(method, path, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(API_BASE + path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ── Utilities ─────────────────────────────────────────────────────────────────
function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}

function relTime(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 60_000)     return 'just now';
  if (ms < 3_600_000)  return `${Math.floor(ms / 60_000)}m ago`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h ago`;
  return `${Math.floor(ms / 86_400_000)}d ago`;
}

function formatDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit',
  });
}

function maskPhone(phone) {
  if (!phone) return '—';
  return phone.length > 6
    ? phone.slice(0, 3) + '•••' + phone.slice(-3)
    : '•••••';
}

function showToast(msg, duration = 3500) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, duration);
}

// ── Service Worker ────────────────────────────────────────────────────────────
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(err => {
    console.warn('[SW] Registration failed:', err);
  });
}

// ── Init ──────────────────────────────────────────────────────────────────────
checkConnectivity();
loadQueue();
startPolling();
setInterval(checkConnectivity, 60_000);
