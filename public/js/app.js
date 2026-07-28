// Socket.IO Connection
const API_BASE = (window.location.origin && window.location.origin.startsWith('http')) ? '' : 'http://localhost:3000';
const socket = (typeof io !== 'undefined') ? io(API_BASE) : null;

// Chart Instances
let speedChart, accelChart, bpmChart;
const MAX_CHART_POINTS = 40;

// Application State
let isRunning = false;
let currentMode = 'firebase';
let activeSplits = [];

// Initialize Dashboard & Charts on DOM Load
document.addEventListener('DOMContentLoaded', () => {
  initCharts();
  setupSocketListeners();
  checkStatus();
});

// Setup Chart.js Charts for Light Theme
function initCharts() {
  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 300 },
    scales: {
      x: {
        grid: { color: 'rgba(0, 0, 0, 0.05)' },
        ticks: { color: '#475569', font: { family: 'JetBrains Mono', size: 10 } }
      },
      y: {
        grid: { color: 'rgba(0, 0, 0, 0.05)' },
        ticks: { color: '#475569', font: { family: 'JetBrains Mono', size: 10 } }
      }
    },
    plugins: {
      legend: {
        labels: { color: '#0f172a', font: { family: 'Outfit', size: 12, weight: 'bold' } }
      }
    }
  };

  // 1. Velocity & Speed Chart
  const ctxSpeed = document.getElementById('speedChart').getContext('2d');
  speedChart = new Chart(ctxSpeed, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        { label: 'Speed (m/s)', data: [], borderColor: '#0284c7', borderWidth: 2.5, tension: 0.3, fill: false },
        { label: 'VX', data: [], borderColor: '#0d9488', borderWidth: 1.5, borderDash: [4, 4], tension: 0.3 },
        { label: 'VY', data: [], borderColor: '#ea580c', borderWidth: 1.5, borderDash: [4, 4], tension: 0.3 },
        { label: 'VZ', data: [], borderColor: '#7c3aed', borderWidth: 1.5, borderDash: [4, 4], tension: 0.3 }
      ]
    },
    options: chartOptions
  });

  // 2. Acceleration & G-Force Chart
  const ctxAccel = document.getElementById('accelChart').getContext('2d');
  accelChart = new Chart(ctxAccel, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        { label: 'G-Force (G)', data: [], borderColor: '#e11d48', borderWidth: 2.5, tension: 0.3 },
        { label: 'AX', data: [], borderColor: '#0284c7', borderWidth: 1.5, tension: 0.3 },
        { label: 'AY', data: [], borderColor: '#d97706', borderWidth: 1.5, tension: 0.3 },
        { label: 'AZ', data: [], borderColor: '#9333ea', borderWidth: 1.5, tension: 0.3 }
      ]
    },
    options: chartOptions
  });

  // 3. Heart Rate Timeline Chart
  const ctxBpm = document.getElementById('bpmChart').getContext('2d');
  bpmChart = new Chart(ctxBpm, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        { 
          label: 'BPM', 
          data: [], 
          borderColor: '#e11d48', 
          backgroundColor: 'rgba(225, 29, 72, 0.08)', 
          borderWidth: 2.5, 
          tension: 0.4, 
          fill: true 
        },
        { 
          label: 'Avg BPM', 
          data: [], 
          borderColor: '#d97706', 
          borderWidth: 1.5, 
          borderDash: [5, 5], 
          tension: 0.2 
        }
      ]
    },
    options: {
      ...chartOptions,
      scales: {
        ...chartOptions.scales,
        y: {
          ...chartOptions.scales.y,
          min: 40,
          max: 200
        }
      }
    }
  });
}

// Socket.IO Real-Time Telemetry Handler
function setupSocketListeners() {
  socket.on('connect', () => {
    updateConnectionStatus(true, 'Connected');
  });

  socket.on('disconnect', () => {
    updateConnectionStatus(false, 'Disconnected');
  });

  socket.on('init', (data) => {
    if (data.mode) {
      document.getElementById('modeSelect').value = data.mode;
      currentMode = data.mode;
    }
    if (data.splits) {
      activeSplits = data.splits;
      renderSplitsTable(activeSplits);
    }
    if (data.history && data.history.length > 0) {
      data.history.forEach(entry => addDataToCharts(entry, entry.gForce));
    }
  });

  socket.on('telemetry', (packet) => {
    updateDashboardUI(packet.sensor, packet.analytics, packet.runDuration);
    addDataToCharts(packet.sensor, packet.analytics.gForce);
    if (packet.splits) {
      activeSplits = packet.splits;
      renderSplitsTable(activeSplits);
    }
  });

  socket.on('modeChange', (data) => {
    currentMode = data.mode;
    document.getElementById('modeSelect').value = data.mode;
  });

  socket.on('splitLap', (data) => {
    activeSplits = data.allSplits;
    renderSplitsTable(activeSplits);
  });

  socket.on('reset', () => {
    resetCharts();
  });

  socket.on('telemetryAlert', (data) => {
    const alertBanner = document.getElementById('alertBanner');
    const alertMsg = document.getElementById('alertMessage');
    alertMsg.innerText = data.message;
    alertBanner.classList.remove('hidden');
  });
}

// Update UI Telemetry Values
function updateDashboardUI(sensor, analytics, runDuration) {
  // Speed & Velocity
  document.getElementById('speedVal').innerText = sensor.speed.toFixed(2);
  document.getElementById('maxSpeedVal').innerText = sensor.maxSpeed.toFixed(2) + ' m/s';
  document.getElementById('avgSpeedVal').innerText = sensor.avgSpeed.toFixed(2) + ' m/s';
  document.getElementById('vxVal').innerText = sensor.vx.toFixed(2);
  document.getElementById('vyVal').innerText = sensor.vy.toFixed(2);
  document.getElementById('vzVal').innerText = sensor.vz.toFixed(2);

  // Heart Rate
  document.getElementById('bpmVal').innerText = sensor.bpm.toFixed(1);
  document.getElementById('avgBpmVal').innerText = sensor.avgBpm;
  
  const hrPill = document.getElementById('hrZonePill');
  hrPill.innerText = analytics.hrZone;
  hrPill.style.background = analytics.hrZoneColor;

  document.getElementById('intensityBar').style.width = analytics.intensityScore + '%';

  // Acceleration & G-Force
  document.getElementById('gForceVal').innerText = analytics.gForce.toFixed(2);
  document.getElementById('peakGVal').innerText = analytics.peakGForce.toFixed(2) + ' G';
  document.getElementById('jerkVal').innerText = analytics.jerk.toFixed(2) + ' m/s³';
  document.getElementById('axVal').innerText = sensor.ax.toFixed(2);
  document.getElementById('ayVal').innerText = sensor.ay.toFixed(2);
  document.getElementById('azVal').innerText = sensor.az.toFixed(2);

  // Run Duration & Distance
  document.getElementById('intensityScore').innerText = analytics.intensityScore;
  document.getElementById('distVal').innerHTML = analytics.estimatedDistance.toFixed(1) + ' <small>m</small>';
  document.getElementById('kcalVal').innerHTML = analytics.caloriesBurned.toFixed(1) + ' <small>kcal</small>';

  // Format MM:SS Run Timer
  const mins = String(Math.floor(runDuration / 60)).padStart(2, '0');
  const secs = String(runDuration % 60).padStart(2, '0');
  document.getElementById('runTimer').innerText = `${mins}:${secs}`;

  // Update Run Buttons & Status
  updateRunState(sensor.started);

  // Alert Handler
  const alertBanner = document.getElementById('alertBanner');
  const alertMsg = document.getElementById('alertMessage');
  if (analytics.alerts && analytics.alerts.length > 0) {
    alertMsg.innerText = analytics.alerts[0].message;
    alertBanner.classList.remove('hidden');
  } else {
    alertBanner.classList.add('hidden');
  }
}

// Add Data Sample to Dynamic Charts
function addDataToCharts(sensor, gForce) {
  const timeLabel = new Date(sensor.timestamp || Date.now()).toLocaleTimeString([], { hour12: false, minute: '2-digit', second: '2-digit' });

  // 1. Speed Chart
  speedChart.data.labels.push(timeLabel);
  speedChart.data.datasets[0].data.push(sensor.speed);
  speedChart.data.datasets[1].data.push(sensor.vx);
  speedChart.data.datasets[2].data.push(sensor.vy);
  speedChart.data.datasets[3].data.push(sensor.vz);

  // 2. Acceleration Chart
  accelChart.data.labels.push(timeLabel);
  accelChart.data.datasets[0].data.push(gForce);
  accelChart.data.datasets[1].data.push(sensor.ax);
  accelChart.data.datasets[2].data.push(sensor.ay);
  accelChart.data.datasets[3].data.push(sensor.az);

  // 3. Heart Rate Chart
  bpmChart.data.labels.push(timeLabel);
  bpmChart.data.datasets[0].data.push(sensor.bpm);
  bpmChart.data.datasets[1].data.push(sensor.avgBpm);

  // Cap points to prevent memory lag
  [speedChart, accelChart, bpmChart].forEach(chart => {
    if (chart.data.labels.length > MAX_CHART_POINTS) {
      chart.data.labels.shift();
      chart.data.datasets.forEach(ds => ds.data.shift());
    }
    chart.update('none');
  });
}

// Clear Chart Canvas Data
function resetCharts() {
  [speedChart, accelChart, bpmChart].forEach(chart => {
    chart.data.labels = [];
    chart.data.datasets.forEach(ds => ds.data = []);
    chart.update();
  });
  activeSplits = [];
  renderSplitsTable([]);
}

// Render Split Laps Table
function renderSplitsTable(splits) {
  const tbody = document.getElementById('splitsTableBody');
  const counterVal = document.getElementById('splitsCountVal');
  const counterHeader = document.getElementById('splitHeaderCounter');

  counterVal.innerText = `${splits.length} Laps`;
  counterHeader.innerText = `${splits.length} Laps`;

  if (!splits || splits.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No splits recorded yet. Press <b>SPLIT LAP</b> during run.</td></tr>`;
    return;
  }

  tbody.innerHTML = splits.map(s => {
    const splitMins = String(Math.floor(s.splitDuration / 60)).padStart(2, '0');
    const splitSecs = String(s.splitDuration % 60).padStart(2, '0');
    const totalMins = String(Math.floor(s.totalDuration / 60)).padStart(2, '0');
    const totalSecs = String(s.totalDuration % 60).padStart(2, '0');

    return `
      <tr>
        <td><b style="color:var(--primary-accent)">Lap ${s.lap}</b></td>
        <td>${splitMins}:${splitSecs}</td>
        <td>${s.splitDistance.toFixed(1)} m</td>
        <td>${s.lapPace.toFixed(2)} m/s</td>
        <td>${totalMins}:${totalSecs}</td>
        <td>${s.avgBpm} BPM</td>
        <td>${s.gForce.toFixed(2)} G</td>
      </tr>
    `;
  }).join('');
}

// Update Run Button & Status Pill
function updateRunState(started) {
  isRunning = started;
  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  const splitBtn = document.getElementById('splitBtn');
  const statusEl = document.getElementById('runStatusText');

  if (started) {
    startBtn.classList.add('hidden');
    stopBtn.classList.remove('hidden');
    splitBtn.classList.remove('hidden');
    statusEl.innerText = 'RUNNING';
    statusEl.className = 'value-highlight running';
  } else {
    startBtn.classList.remove('hidden');
    stopBtn.classList.add('hidden');
    splitBtn.classList.add('hidden');
    statusEl.innerText = 'READY';
    statusEl.className = 'value-highlight ready';
  }
}

// Connection Badge Update
function updateConnectionStatus(connected, text) {
  const textEl = document.getElementById('statusText');
  const badge = document.getElementById('connectionStatus');
  textEl.innerText = `${text} (${currentMode.toUpperCase()})`;
  if (connected) {
    badge.style.borderColor = '#00ff99';
  } else {
    badge.style.borderColor = '#ff2a6d';
  }
}

// API Action Functions
async function startRun() {
  try {
    const res = await fetch(`${API_BASE}/api/start`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      updateRunState(true);
      resetCharts();
    }
  } catch (err) {
    console.error('Failed to start run:', err);
  }
}

async function recordSplit() {
  try {
    const res = await fetch(`${API_BASE}/api/split`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      activeSplits = data.splits;
      renderSplitsTable(activeSplits);
    }
  } catch (err) {
    console.error('Failed to record split:', err);
  }
}

async function stopRun() {
  try {
    const res = await fetch(`${API_BASE}/api/stop`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      updateRunState(false);
      alert(`Run Saved to Firebase! Duration: ${data.summary.duration}s, Distance: ${data.summary.distance.toFixed(1)}m, Max Speed: ${data.summary.maxSpeed.toFixed(2)}m/s`);
    }
  } catch (err) {
    console.error('Failed to stop run:', err);
  }
}

async function resetSession() {
  if (confirm('Are you sure you want to reset all current metrics and session data back to zero?')) {
    try {
      const res = await fetch(`${API_BASE}/api/reset`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        resetCharts();
        updateRunState(false);
        document.getElementById('speedVal').innerText = '0.00';
        document.getElementById('bpmVal').innerText = '0.0';
        document.getElementById('gForceVal').innerText = '0.00';
        document.getElementById('distVal').innerHTML = '0.0 <small>m</small>';
        document.getElementById('kcalVal').innerHTML = '0.0 <small>kcal</small>';
        document.getElementById('runTimer').innerText = '00:00';
      }
    } catch (err) {
      console.error('Failed to reset session:', err);
    }
  }
}

async function changeDataMode(mode) {
  currentMode = mode;
  try {
    await fetch(`${API_BASE}/api/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode })
    });
    updateConnectionStatus(true, 'Connected');
  } catch (err) {
    console.error('Failed to change mode:', err);
  }
}

// -------------------------------------------------------------
// FIREBASE HISTORY MODAL & VIEWER
// -------------------------------------------------------------
function openHistoryModal() {
  document.getElementById('historyModal').classList.remove('hidden');
  fetchFirebaseHistory();
}

function closeHistoryModal() {
  document.getElementById('historyModal').classList.add('hidden');
}

async function fetchFirebaseHistory() {
  const tbody = document.getElementById('firebaseHistoryBody');
  tbody.innerHTML = `<tr class="empty-row"><td colspan="8">Loading historical sessions from Firebase Cloud...</td></tr>`;

  try {
    const res = await fetch(`${API_BASE}/api/firebase-history`);
    const data = await res.json();

    if (!data.sessions || data.sessions.length === 0) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="8">No saved run sessions found in Firebase.</td></tr>`;
      return;
    }

    tbody.innerHTML = data.sessions.map(s => {
      const dateStr = s.date ? new Date(s.date).toLocaleString() : s.id;
      const durationMins = String(Math.floor((s.duration || 0) / 60)).padStart(2, '0');
      const durationSecs = String((s.duration || 0) % 60).padStart(2, '0');
      const splitsCount = (s.splits && Array.isArray(s.splits)) ? s.splits.length : 0;

      return `
        <tr>
          <td><b style="color:var(--text-main)">${dateStr}</b></td>
          <td>${durationMins}:${durationSecs}</td>
          <td>${(s.distance || 0).toFixed(1)} m</td>
          <td>${(s.maxSpeed || 0).toFixed(2)} m/s</td>
          <td>${Math.round(s.avgBpm || 0)} BPM</td>
          <td>${(s.peakGForce || 0).toFixed(2)} G</td>
          <td><span class="zone-pill" style="background:#1e293b; color:var(--secondary-accent);">${splitsCount} Laps</span></td>
          <td>
            <button class="btn btn-stop btn-sm" onclick="deleteHistorySession('${s.id}')">
              <i class="fa-solid fa-trash"></i> Delete
            </button>
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="8" style="color:var(--danger-accent);">Error loading Firebase history: ${err.message}</td></tr>`;
  }
}

async function deleteHistorySession(sessionId) {
  if (confirm(`Delete session ${sessionId} permanently from Firebase?`)) {
    try {
      const res = await fetch(`${API_BASE}/api/firebase-history/${sessionId}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        fetchFirebaseHistory();
      }
    } catch (err) {
      console.error('Failed to delete session:', err);
    }
  }
}

function exportCSV() {
  window.location.href = `${API_BASE}/api/export/csv`;
}

async function checkStatus() {
  try {
    const res = await fetch(`${API_BASE}/api/status`);
    const data = await res.json();
    currentMode = data.mode;
    document.getElementById('modeSelect').value = data.mode;
    updateConnectionStatus(true, 'Connected');
  } catch (err) {
    updateConnectionStatus(false, 'Server Offline');
  }
}
