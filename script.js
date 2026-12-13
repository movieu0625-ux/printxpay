// PrintXpay frontend (SQLite-backed backend)
const API_BASE = '';

function defaultConfig() {
  return {
    paperSize: 'A4',
    printType: 'bw',
    sides: 'single',
    orientation: 'portrait',
    copies: 1,
    pageRange: ''
  };
}

const state = {
  sessionId: localStorage.getItem('currentSessionId') || null,
  session: null,
  files: [],
  config: defaultConfig(),
  token: null
};

async function apiFetch(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: options.body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error ? `${data.error}${data.details ? `: ${data.details}` : ''}` : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data;
}

function formatMoney(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '₹0.00';
  return `₹${n.toFixed(2)}`;
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function setSessionBadge(sessionId) {
  document.getElementById('sessionIdDisplay').textContent = sessionId || '';
}

async function ensureSession() {
  // Try existing session
  if (state.sessionId) {
    try {
      const s = await apiFetch(`/api/session/${encodeURIComponent(state.sessionId)}`);
      state.session = s.session;
      state.files = s.files || [];
      state.config = s.config
        ? {
            paperSize: s.config.paper_size,
            printType: s.config.print_type,
            sides: s.config.sides,
            orientation: s.config.orientation,
            copies: s.config.copies,
            pageRange: s.config.page_range
          }
        : defaultConfig();
      state.token = s.token || null;
      setSessionBadge(state.sessionId);

      if (state.session?.status === 'expired') {
        throw new Error('Session expired');
      }
      return;
    } catch (_) {
      // Fall through to create a fresh session
    }
  }

  const created = await apiFetch('/api/upload/request', { method: 'POST', body: JSON.stringify({}) });
  state.sessionId = created.sessionId;
  localStorage.setItem('currentSessionId', state.sessionId);
  setSessionBadge(state.sessionId);

  const s = await apiFetch(`/api/session/${encodeURIComponent(state.sessionId)}`);
  state.session = s.session;
  state.files = s.files || [];
  state.config = s.config
    ? {
        paperSize: s.config.paper_size,
        printType: s.config.print_type,
        sides: s.config.sides,
        orientation: s.config.orientation,
        copies: s.config.copies,
        pageRange: s.config.page_range
      }
    : defaultConfig();
  state.token = s.token || null;
}

async function refreshSession() {
  if (!state.sessionId) return;
  const s = await apiFetch(`/api/session/${encodeURIComponent(state.sessionId)}`);
  state.session = s.session;
  state.files = s.files || [];
  state.config = s.config
    ? {
        paperSize: s.config.paper_size,
        printType: s.config.print_type,
        sides: s.config.sides,
        orientation: s.config.orientation,
        copies: s.config.copies,
        pageRange: s.config.page_range
      }
    : state.config || defaultConfig();
  state.token = s.token || null;
}

// ==================== UI STATE ====================
let currentTab = 'upload';
const sections = {
  upload: document.getElementById('upload-section'),
  preview: document.getElementById('preview-section'),
  configure: document.getElementById('configure-section'),
  payment: document.getElementById('payment-section'),
  token: document.getElementById('token-section')
};
const tabs = document.querySelectorAll('.tab');

function getTotalPages() {
  return (state.files || []).reduce((sum, file) => sum + (Number(file.pages) || 0), 0);
}

function calculateTotal() {
  const totalPages = getTotalPages();
  const rate = state.config.printType === 'bw' ? 2 : 5;
  return totalPages * (Number(state.config.copies) || 1) * rate;
}

function updateFileListUI(files) {
  const fileListDiv = document.getElementById('fileList');
  const uploadNextBtn = document.getElementById('uploadNextBtn');

  if (files.length > 0) {
    fileListDiv.classList.remove('hidden');
    uploadNextBtn.disabled = false;
    let html = '<h3 style="margin-bottom: 15px;">Uploaded Files</h3>';
    files.forEach((file) => {
      const mb = (Number(file.file_size || 0) / 1024 / 1024).toFixed(2);
      html += `
        <div class="file-item">
          <div class="file-info">
            <div class="file-icon">📄</div>
            <div class="file-details">
              <h4>${file.file_name}</h4>
              <p>${file.pages} pages • ${mb} MB</p>
            </div>
          </div>
          <div class="file-remove" onclick="removeFile('${file.id}')">✕</div>
        </div>
      `;
    });
    fileListDiv.innerHTML = html;
  } else {
    fileListDiv.classList.add('hidden');
    uploadNextBtn.disabled = true;
    fileListDiv.innerHTML = '';
  }
}

function updatePreviewUI() {
  const totalPages = getTotalPages();
  document.getElementById('previewStats').textContent = `Preview Documents · ${state.files.length} files · ${totalPages} total pages`;

  let gridHtml = '';
  state.files.forEach((file) => {
    gridHtml += `
      <div class="preview-card">
        <div class="preview-thumb">📄 Preview</div>
        <h4 style="margin-bottom: 5px;">${file.file_name}</h4>
        <p style="color: #6c757d;">${file.pages} pages</p>
      </div>
    `;
  });
  document.getElementById('previewGrid').innerHTML = gridHtml;
}

function applyConfigToUI() {
  const cfg = state.config || defaultConfig();

  document.querySelectorAll('[data-paper]').forEach((el) => {
    if (el.dataset.paper === cfg.paperSize) el.classList.add('selected');
    else el.classList.remove('selected');
  });
  document.querySelectorAll('[data-print]').forEach((el) => {
    if (el.dataset.print === cfg.printType) el.classList.add('selected');
    else el.classList.remove('selected');
  });
  document.querySelectorAll('[data-sided]').forEach((el) => {
    if (el.dataset.sided === cfg.sides) el.classList.add('selected');
    else el.classList.remove('selected');
  });
  document.querySelectorAll('[data-orientation]').forEach((el) => {
    if (el.dataset.orientation === cfg.orientation) el.classList.add('selected');
    else el.classList.remove('selected');
  });

  document.getElementById('copies').value = cfg.copies;
  document.getElementById('pageRange').value = cfg.pageRange || '';
}

function updatePrice() {
  const totalPages = getTotalPages();
  const rate = state.config.printType === 'bw' ? 2 : 5;
  const copies = Number(state.config.copies) || 1;
  const total = totalPages * copies * rate;

  document.getElementById('breakupText').textContent = `${totalPages} pages × ${copies} copies × ₹${rate}`;
  document.getElementById('breakupAmount').textContent = formatMoney(total);
  document.getElementById('estimatedTotal').textContent = formatMoney(total);
  document.getElementById('payNowAmount').textContent = formatMoney(total);
  document.getElementById('payLaterAmount').textContent = formatMoney(total);
}

function statusToUI(token) {
  if (!token) return { message: '', subtext: '', badge: '', badgeClass: 'token-status' };
  if (token.expired) {
    return {
      message: 'Token Expired',
      subtext: 'This token is no longer valid. Please generate a new token.',
      badge: 'Status: Expired',
      badgeClass: 'token-status status-pending'
    };
  }
  if (token.status === 'paid') {
    return {
      message: 'Payment Successful!',
      subtext: 'Your print job is ready. Use the token below at any PrintXpay booth.',
      badge: 'Status: Paid',
      badgeClass: 'token-status status-paid'
    };
  }
  if (token.status === 'pay_later_pending') {
    return {
      message: 'Token Generated',
      subtext: 'Pay at the booth within 24 hours to start printing.',
      badge: 'Status: Pending Payment',
      badgeClass: 'token-status status-pending'
    };
  }
  if (token.status === 'printing') {
    return {
      message: 'Printing Started',
      subtext: 'Your job is currently printing.',
      badge: 'Status: Printing',
      badgeClass: 'token-status status-paid'
    };
  }
  if (token.status === 'completed') {
    return {
      message: 'Printing Completed',
      subtext: 'Your job has been printed successfully.',
      badge: 'Status: Completed',
      badgeClass: 'token-status status-paid'
    };
  }
  return {
    message: 'Token Status',
    subtext: 'Use this token at a PrintXpay booth.',
    badge: `Status: ${token.status}`,
    badgeClass: 'token-status status-pending'
  };
}

function updateTokenPage() {
  if (!state.token) {
    showTab('upload');
    return;
  }

  document.getElementById('tokenCode').textContent = state.token.id;
  const expiryDate = new Date(state.token.expires_at);
  document.getElementById('tokenExpiry').textContent = `Valid until: ${expiryDate.toLocaleString()}`;
  document.getElementById('tokenSessionId').textContent = state.sessionId;
  document.getElementById('tokenAmount').textContent = formatMoney(state.token.amount);

  const ui = statusToUI(state.token);
  document.getElementById('tokenMessage').textContent = ui.message;
  document.getElementById('tokenSubtext').textContent = ui.subtext;
  const statusEl = document.getElementById('tokenStatus');
  statusEl.textContent = ui.badge;
  statusEl.className = ui.badgeClass;
}

function canNavigateTo(tabName) {
  if (tabName === 'upload') return true;
  if (tabName === 'preview') return state.files.length > 0;
  if (tabName === 'configure') return state.files.length > 0;
  if (tabName === 'payment') return state.files.length > 0;
  if (tabName === 'token') return state.token != null;
  return false;
}

window.showTab = function showTab(tabName) {
  if (!canNavigateTo(tabName)) {
    alert('Please complete the previous steps first.');
    return;
  }

  if (tabName === 'preview') updatePreviewUI();
  if (tabName === 'configure') updatePrice();
  if (tabName === 'payment') updatePrice();
  if (tabName === 'token') updateTokenPage();

  Object.values(sections).forEach((section) => section.classList.add('hidden'));
  sections[tabName].classList.remove('hidden');

  tabs.forEach((tab) => {
    tab.classList.remove('active');
    if (tab.dataset.tab === tabName) tab.classList.add('active');
    tab.style.cursor = canNavigateTo(tab.dataset.tab) ? 'pointer' : 'not-allowed';
  });

  currentTab = tabName;
};

tabs.forEach((tab) => {
  tab.addEventListener('click', () => window.showTab(tab.dataset.tab));
});

// ---------- API-backed actions ----------
async function uploadFiles(fileList) {
  await ensureSession();
  const form = new FormData();
  form.append('sessionId', state.sessionId);
  for (const f of fileList) form.append('files', f, f.name);

  await apiFetch('/api/upload/complete', { method: 'POST', body: form });
  await refreshSession();
  updateFileListUI(state.files);
  updatePrice();
}

window.removeFile = async function removeFile(fileId) {
  try {
    await apiFetch(`/api/file/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
    await refreshSession();
    updateFileListUI(state.files);
    updatePreviewUI();
    updatePrice();
  } catch (err) {
    alert(err.message);
  }
};

async function saveConfigToServer() {
  await apiFetch('/api/config/save', {
    method: 'POST',
    body: JSON.stringify({
      sessionId: state.sessionId,
      config: {
        paper_size: state.config.paperSize,
        print_type: state.config.printType,
        sides: state.config.sides,
        orientation: state.config.orientation,
        copies: state.config.copies,
        page_range: state.config.pageRange
      }
    })
  });
}

const saveConfigDebounced = debounce(async () => {
  try {
    if (!state.sessionId) return;
    await saveConfigToServer();
  } catch (_) {
    // best-effort; UI still works
  }
}, 300);

function updateConfigFromUI() {
  state.config.paperSize = document.querySelector('[data-paper].selected')?.dataset.paper || 'A4';
  state.config.printType = document.querySelector('[data-print].selected')?.dataset.print || 'bw';
  state.config.sides = document.querySelector('[data-sided].selected')?.dataset.sided || 'single';
  state.config.orientation = document.querySelector('[data-orientation].selected')?.dataset.orientation || 'portrait';
  state.config.copies = Number.parseInt(document.getElementById('copies').value, 10) || 1;
  state.config.pageRange = document.getElementById('pageRange').value || '';
  saveConfigDebounced();
}

async function processPayment(mode) {
  if (state.files.length === 0) {
    alert('Please upload files first.');
    window.showTab('upload');
    return;
  }

  try {
    await saveConfigToServer();
  } catch (_) {
    // proceed anyway
  }

  const amount = calculateTotal();

  if (mode === 'now') {
    const config = await apiFetch('/api/payment/config');
    const order = await apiFetch('/api/payment/create-order', {
      method: 'POST',
      body: JSON.stringify({ sessionId: state.sessionId, amount })
    });

    if (!window.Razorpay) {
      throw new Error('Razorpay Checkout could not load. Please try again.');
    }

    const options = {
      key: config.keyId || order.keyId,
      amount: order.amount,
      currency: order.currency,
      name: 'PrintXpay',
      description: 'Printing payment',
      order_id: order.orderId,
      prefill: {},
      theme: { color: '#667eea' },
      handler: async (response) => {
        try {
          const verified = await apiFetch('/api/payment/verify', {
            method: 'POST',
            body: JSON.stringify({
              sessionId: state.sessionId,
              amount,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_order_id: response.razorpay_order_id,
              razorpay_signature: response.razorpay_signature
            })
          });
          state.token = verified.token;
          window.showTab('token');
        } catch (err) {
          alert(`Payment verification failed: ${err.message}`);
          window.showTab('payment');
        }
      },
      modal: {
        ondismiss: () => {
          alert('Payment cancelled or incomplete. No token was generated.');
          window.showTab('payment');
        }
      }
    };

    const checkout = new window.Razorpay(options);
    checkout.on('payment.failed', (response) => {
      alert(`Payment failed: ${response.error?.description || 'Please try again.'}`);
      window.showTab('payment');
    });
    checkout.open();
    return;
  }

  const data = await apiFetch('/api/token/generate', {
    method: 'POST',
    body: JSON.stringify({ sessionId: state.sessionId, amount, mode })
  });

  state.token = data.token;
  window.showTab('token');
}

document.getElementById('payNowOption').addEventListener('click', () => {
  processPayment('now').catch((err) => {
    alert(err.message);
    window.showTab('payment');
  });
});

document.getElementById('payLaterOption').addEventListener('click', () => {
  processPayment('later').catch((err) => {
    alert(err.message);
    window.showTab('payment');
  });
});

window.checkStatus = async function checkStatus() {
  try {
    if (!state.token?.id) return alert('No token found for this session.');
    const data = await apiFetch(`/api/token/${encodeURIComponent(state.token.id)}`);
    state.token = data.token;
    updateTokenPage();
    alert(`Current token status: ${state.token.status}${state.token.expired ? ' (expired)' : ''}`);
  } catch (err) {
    alert(err.message);
  }
};

window.downloadReceipt = function downloadReceipt() {
  const totalPages = getTotalPages();
  const receipt = [
    'PrintXpay Receipt',
    `Session: ${state.sessionId}`,
    `Token: ${state.token?.id || 'N/A'}`,
    `Token Status: ${state.token?.status || 'N/A'}`,
    `Amount: ${formatMoney(state.token?.amount ?? calculateTotal())}`,
    `Files: ${state.files.length}`,
    `Pages: ${totalPages}`,
    `Config: ${JSON.stringify(state.config)}`
  ].join('\n');

  const blob = new Blob([receipt], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `printxpay-receipt-${state.sessionId}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
};

window.resetAndStart = async function resetAndStart() {
  localStorage.removeItem('currentSessionId');
  location.reload();
};

// ---------- Event listeners ----------
const dropZone = document.getElementById('dropZone');
const fileInput = document.getElementById('fileInput');

dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.style.borderColor = '#667eea';
  dropZone.style.background = '#f0f3ff';
});
dropZone.addEventListener('dragleave', () => {
  dropZone.style.borderColor = '#dee2e6';
  dropZone.style.background = '#f8f9fa';
});
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.style.borderColor = '#dee2e6';
  dropZone.style.background = '#f8f9fa';
  uploadFiles(e.dataTransfer.files).catch((err) => alert(err.message));
});
fileInput.addEventListener('change', (e) => {
  uploadFiles(e.target.files).catch((err) => alert(err.message));
});

document.querySelectorAll('.config-option').forEach((option) => {
  option.addEventListener('click', function onClick() {
    const parent = this.parentElement;
    parent.querySelectorAll('.config-option').forEach((opt) => opt.classList.remove('selected'));
    this.classList.add('selected');
    updateConfigFromUI();
    updatePrice();
  });
});

document.getElementById('copies').addEventListener('input', () => {
  updateConfigFromUI();
  updatePrice();
});

document.getElementById('pageRange').addEventListener('input', () => {
  updateConfigFromUI();
});

document.getElementById('uploadNextBtn').addEventListener('click', () => window.showTab('preview'));

// ---------- Initial load ----------
(async function init() {
  try {
    await ensureSession();
    setSessionBadge(state.sessionId);

    updateFileListUI(state.files);
    applyConfigToUI();
    updatePrice();

    if (state.token) {
      window.showTab('token');
    } else {
      window.showTab('upload');
    }

    if (state.session?.expires_at) {
      const exp = new Date(state.session.expires_at).getTime();
      if (Number.isFinite(exp) && exp <= Date.now()) {
        alert('Your session has expired (24 hours). A new session will be created on next action.');
      }
    }
  } catch (err) {
    alert(`Failed to initialize: ${err.message}`);
  }
})();

