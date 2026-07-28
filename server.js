require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

// Firebase Admin Modular Imports
const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'DELETE']
  }
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Environment Variables & Configuration
const PORT = process.env.PORT || 3000;
const FIREBASE_DATABASE_URL = (process.env.FIREBASE_DATABASE_URL || 'https://heartrate-abde0-default-rtdb.asia-southeast1.firebasedatabase.app/').replace(/\/$/, '');
const FIREBASE_DATA_PATH = process.env.FIREBASE_DATA_PATH || '/sensor_data/latest';
const FIREBASE_HISTORY_PATH = '/sensor_data/history';
const ESP32_IP = process.env.ESP32_IP || '10.32.144.83';
let currentMode = process.env.DEFAULT_DATA_MODE || 'firebase';

// Initialize Firebase Admin with serviceAccountKey.json
const serviceAccountPath = path.join(__dirname, 'serviceAccountKey.json');
let adminApp = null;
let db = null;

if (fs.existsSync(serviceAccountPath)) {
  try {
    const serviceAccount = require(serviceAccountPath);
    if (getApps().length === 0) {
      adminApp = initializeApp({
        credential: cert(serviceAccount),
        databaseURL: FIREBASE_DATABASE_URL
      });
    } else {
      adminApp = getApps()[0];
    }
    db = getDatabase(adminApp);
    console.log('[Firebase Admin] Successfully authenticated with serviceAccountKey.json!');
  } catch (err) {
    console.error('[Firebase Admin] Error initializing serviceAccountKey.json:', err.message);
  }
} else {
  console.log('[Firebase Admin] serviceAccountKey.json not found, using REST fallback');
}

// Session & Analytics State
const analyticsState = {
  sessionId: null,
  started: false,
  startTime: null,
  runDuration: 0, // seconds
  currentData: {
    ax: 0, ay: 0, az: 0,
    vx: 0, vy: 0, vz: 0,
    speed: 0, maxSpeed: 0, avgSpeed: 0,
    bpm: 0, avgBpm: 0,
    started: false,
    timestamp: Date.now()
  },
  computedAnalytics: {
    gForce: 0,
    peakGForce: 0,
    jerk: 0,
    estimatedDistance: 0,
    caloriesBurned: 0,
    hrZone: 'Warmup',
    hrZoneColor: '#eab308',
    intensityScore: 0,
    alerts: []
  },
  splits: [], // Active session split laps
  lastSplitTime: 0,
  lastSplitDistance: 0,
  history: [],
  maxHistoryLength: parseInt(process.env.MAX_HISTORY_RECORDINGS, 10) || 500
};

// -------------------------------------------------------------
// ANALYTICS COMPUTATION ENGINE
// -------------------------------------------------------------
let prevAcc = { ax: 0, ay: 0, az: 0 };
let prevTimestamp = Date.now();

function processAnalytics(rawSensor) {
  if (!rawSensor) return;
  const now = Date.now();
  const dt = Math.max((now - prevTimestamp) / 1000, 0.05); // seconds
  prevTimestamp = now;

  // Extract raw payload fields
  const ax = parseFloat(rawSensor.ax) || 0;
  const ay = parseFloat(rawSensor.ay) || 0;
  const az = parseFloat(rawSensor.az) || 0;
  const vx = parseFloat(rawSensor.vx) || 0;
  const vy = parseFloat(rawSensor.vy) || 0;
  const vz = parseFloat(rawSensor.vz) || 0;
  const speed = parseFloat(rawSensor.speed) || 0;
  const maxSpeed = parseFloat(rawSensor.maxSpeed) || 0;
  const avgSpeed = parseFloat(rawSensor.avgSpeed) || 0;
  const bpm = parseFloat(rawSensor.bpm) || 0;
  const avgBpm = parseFloat(rawSensor.avgBpm) || 0;
  const started = Boolean(rawSensor.started);

  // 1. Calculate G-Force magnitude relative to 1G earth gravity reference
  const rawMagnitude = Math.sqrt(ax * ax + ay * ay + az * az);
  const gForce = parseFloat((rawMagnitude / 9.81).toFixed(2));
  if (gForce > analyticsState.computedAnalytics.peakGForce) {
    analyticsState.computedAnalytics.peakGForce = gForce;
  }

  // 2. Movement Jerk (rate of acceleration change m/s^3)
  const dAx = ax - prevAcc.ax;
  const dAy = ay - prevAcc.ay;
  const dAz = az - prevAcc.az;
  const jerk = parseFloat((Math.sqrt(dAx * dAx + dAy * dAy + dAz * dAz) / dt).toFixed(2));
  prevAcc = { ax, ay, az };

  // 3. Heart Rate Zone Classification
  let hrZone = 'Resting';
  let hrZoneColor = '#94a3b8';
  if (bpm >= 175) {
    hrZone = 'Red Line (Peak)';
    hrZoneColor = '#ef4444';
  } else if (bpm >= 150) {
    hrZone = 'Anaerobic';
    hrZoneColor = '#f97316';
  } else if (bpm >= 125) {
    hrZone = 'Aerobic';
    hrZoneColor = '#10b981';
  } else if (bpm >= 100) {
    hrZone = 'Fat Burn';
    hrZoneColor = '#06b6d4';
  } else if (bpm > 40) {
    hrZone = 'Warmup';
    hrZoneColor = '#eab308';
  }

  // 4. Run Duration & Distance Integration
  if (started) {
    if (!analyticsState.started) {
      analyticsState.started = true;
      analyticsState.startTime = now;
      analyticsState.sessionId = `session_${now}`;
      analyticsState.computedAnalytics.peakGForce = gForce;
      analyticsState.computedAnalytics.estimatedDistance = 0;
      analyticsState.computedAnalytics.caloriesBurned = 0;
      analyticsState.splits = [];
      analyticsState.lastSplitTime = 0;
      analyticsState.lastSplitDistance = 0;
    }
    analyticsState.runDuration = Math.floor((now - analyticsState.startTime) / 1000);
    analyticsState.computedAnalytics.estimatedDistance += speed * dt;

    const met = 1.0 + (speed * 1.5) + (bpm > 100 ? (bpm - 100) * 0.05 : 0);
    const kcalInc = (0.0175 * met * 70 * (dt / 60));
    analyticsState.computedAnalytics.caloriesBurned += kcalInc;
  } else {
    analyticsState.started = false;
  }

  // 5. Alert Trigger Engine
  const alerts = [];
  if (bpm > 175) {
    alerts.push({ type: 'warning', message: `High Heart Rate Alert: ${bpm.toFixed(1)} BPM!` });
  }
  if (gForce > 2.5) {
    alerts.push({ type: 'danger', message: `High G-Force Impact: ${gForce} G detected!` });
  }

  // Update State Objects
  analyticsState.currentData = {
    ax, ay, az,
    vx, vy, vz,
    speed, maxSpeed, avgSpeed,
    bpm, avgBpm,
    started,
    timestamp: now
  };

  analyticsState.computedAnalytics = {
    gForce,
    peakGForce: analyticsState.computedAnalytics.peakGForce,
    jerk,
    estimatedDistance: parseFloat(analyticsState.computedAnalytics.estimatedDistance.toFixed(1)),
    caloriesBurned: parseFloat(analyticsState.computedAnalytics.caloriesBurned.toFixed(1)),
    hrZone,
    hrZoneColor,
    intensityScore: Math.min(100, Math.round((speed * 10) + (bpm / 2))),
    alerts
  };

  // Push into circular history buffer
  const sampleEntry = {
    ...analyticsState.currentData,
    gForce,
    jerk,
    hrZone,
    runDuration: analyticsState.runDuration
  };

  analyticsState.history.push(sampleEntry);
  if (analyticsState.history.length > analyticsState.maxHistoryLength) {
    analyticsState.history.shift();
  }

  // Broadcast real-time packet via WebSockets to all dashboard instances
  io.emit('telemetry', {
    sensor: analyticsState.currentData,
    analytics: analyticsState.computedAnalytics,
    runDuration: analyticsState.runDuration,
    splits: analyticsState.splits,
    mode: currentMode
  });
}

// -------------------------------------------------------------
// INGESTION DRIVERS (Firebase, ESP32 Direct, Simulator)
// -------------------------------------------------------------

let firebaseInterval = null;
let lastFbErrorLogged = 0;
let dbRef = null;

function startFirebaseIngestion() {
  stopAllIngestion();

  if (db) {
    console.log(`[Firebase Admin] Real-time listening to ${FIREBASE_DATABASE_URL}${FIREBASE_DATA_PATH}`);
    try {
      dbRef = db.ref(FIREBASE_DATA_PATH);
      dbRef.on('value', (snapshot) => {
        const val = snapshot.val();
        if (val) {
          processAnalytics(val);
        }
      }, (err) => {
        console.error('[Firebase Admin] Listener error:', err.message);
      });
    } catch (err) {
      console.error('[Firebase Admin] Exception during setup:', err.message);
    }
    return;
  }

  // REST API Fallback if Service Account is absent
  const authToken = process.env.FIREBASE_AUTH_TOKEN || '';
  console.log(`[Firebase REST] Polling ${FIREBASE_DATABASE_URL}${FIREBASE_DATA_PATH}`);
  
  const fetchFirebaseData = async () => {
    try {
      let url = `${FIREBASE_DATABASE_URL}${FIREBASE_DATA_PATH}.json`;
      if (authToken) {
        url += `?auth=${authToken}`;
      }
      const response = await axios.get(url, { timeout: 3000 });
      if (response.data) {
        processAnalytics(response.data);
      }
    } catch (err) {
      const now = Date.now();
      const isAuthError = err.response && (err.response.status === 401 || err.response.status === 403);
      
      if (isAuthError) {
        io.emit('telemetryAlert', {
          type: 'danger',
          message: 'Firebase Permission Denied! Update your Firebase RTDB Rules to allow read access (".read": true), or set FIREBASE_AUTH_TOKEN in .env.'
        });
      }

      if (now - lastFbErrorLogged > 10000) {
        lastFbErrorLogged = now;
        if (isAuthError) {
          console.warn(`[Firebase Engine] 401/403 Permission Denied: Firebase RTDB rules require read permission.`);
        } else {
          console.warn(`[Firebase Engine] Fetch warning: ${err.message}`);
        }
      }
    }
  };

  fetchFirebaseData();
  firebaseInterval = setInterval(fetchFirebaseData, 500);
}

// Stop all drivers
function stopAllIngestion() {
  if (dbRef) {
    dbRef.off();
    dbRef = null;
  }
  if (firebaseInterval) clearInterval(firebaseInterval);
  if (esp32Interval) clearInterval(esp32Interval);
  if (simInterval) clearInterval(simInterval);
  firebaseInterval = null;
  esp32Interval = null;
  simInterval = null;
}

// Driver 2: ESP32 Direct LAN Polling
let esp32Interval = null;
function startESP32Ingestion() {
  stopAllIngestion();
  console.log(`[ESP32 Direct] Connecting to http://${ESP32_IP}/data`);

  const fetchESP32Data = async () => {
    try {
      const response = await axios.get(`http://${ESP32_IP}/data`, { timeout: 2000 });
      if (response.data) {
        processAnalytics(response.data);
      }
    } catch (err) {
      console.warn(`[ESP32 Direct] Connection failed to ${ESP32_IP}: ${err.message}`);
    }
  };

  fetchESP32Data();
  esp32Interval = setInterval(fetchESP32Data, 500);
}

// Driver 3: Live Telemetry Physics Simulator
let simInterval = null;
let simTime = 0;
let simStarted = false;
let simVx = 0, simVy = 0, simVz = 0;
let simMaxSpeed = 0, simTotalSpeed = 0, simCount = 0;
let simBpm = 72;

function startSimulationIngestion() {
  stopAllIngestion();
  console.log('[Simulator Engine] Running realistic athletic motion simulation...');

  simInterval = setInterval(() => {
    simTime += 0.5;

    let ax = 0, ay = 0, az = 0;
    if (simStarted) {
      const strideFreq = 2.8; // Hz
      ax = Math.sin(simTime * Math.PI * strideFreq) * 2.2 + (Math.random() - 0.5) * 0.4;
      ay = Math.cos(simTime * Math.PI * strideFreq) * 1.5 + (Math.random() - 0.5) * 0.3;
      az = Math.sin(simTime * Math.PI * strideFreq * 0.5) * 0.8;

      simVx += ax * 0.5 * 0.4;
      simVy += ay * 0.5 * 0.4;
      simVz += az * 0.5 * 0.2;

      simVx = Math.min(Math.max(simVx, 0), 5.5);
      simVy *= 0.8;
      simVz *= 0.8;

      const speed = Math.sqrt(simVx * simVx + simVy * simVy + simVz * simVz);
      if (speed > simMaxSpeed) simMaxSpeed = speed;
      simTotalSpeed += speed;
      simCount++;

      simBpm = Math.min(182, simBpm + Math.random() * 2.5);
    } else {
      ax = (Math.random() - 0.5) * 0.08;
      ay = (Math.random() - 0.5) * 0.08;
      az = (Math.random() - 0.5) * 0.08;
      simVx = 0; simVy = 0; simVz = 0;
      simBpm = Math.max(68, simBpm - 1.2);
    }

    const currentSpeed = Math.sqrt(simVx * simVx + simVy * simVy + simVz * simVz);
    const avgSpeed = simCount > 0 ? simTotalSpeed / simCount : 0;

    const payload = {
      ax: parseFloat(ax.toFixed(2)),
      ay: parseFloat(ay.toFixed(2)),
      az: parseFloat(az.toFixed(2)),
      vx: parseFloat(simVx.toFixed(2)),
      vy: parseFloat(simVy.toFixed(2)),
      vz: parseFloat(simVz.toFixed(2)),
      speed: parseFloat(currentSpeed.toFixed(2)),
      maxSpeed: parseFloat(simMaxSpeed.toFixed(2)),
      avgSpeed: parseFloat(avgSpeed.toFixed(2)),
      bpm: parseFloat(simBpm.toFixed(1)),
      avgBpm: Math.round(simBpm),
      started: simStarted
    };

    processAnalytics(payload);
  }, 500);
}

function initIngestion(mode) {
  currentMode = mode;
  if (mode === 'firebase') {
    startFirebaseIngestion();
  } else if (mode === 'esp32') {
    startESP32Ingestion();
  } else {
    startSimulationIngestion();
  }
}

// -------------------------------------------------------------
// HELPER: Save session data to Firebase Realtime Database
// -------------------------------------------------------------
async function saveSessionToFirebase(sessionData) {
  const sId = sessionData.sessionId || `session_${Date.now()}`;
  if (db) {
    try {
      await db.ref(`${FIREBASE_HISTORY_PATH}/${sId}`).set(sessionData);
      console.log(`[Firebase Admin] Saved session ${sId} to Firebase!`);
      return { success: true, id: sId };
    } catch (err) {
      console.error('[Firebase Admin] Save session failed:', err.message);
    }
  } else {
    try {
      const authToken = process.env.FIREBASE_AUTH_TOKEN || '';
      let url = `${FIREBASE_DATABASE_URL}${FIREBASE_HISTORY_PATH}/${sId}.json`;
      if (authToken) url += `?auth=${authToken}`;
      await axios.put(url, sessionData);
      console.log(`[Firebase REST] Saved session ${sId} to Firebase!`);
      return { success: true, id: sId };
    } catch (err) {
      console.error('[Firebase REST] Save session failed:', err.message);
    }
  }
  return { success: false };
}

// -------------------------------------------------------------
// REST API ENDPOINTS
// -------------------------------------------------------------

app.get('/api/status', (req, res) => {
  res.json({
    status: 'online',
    mode: currentMode,
    firebaseUrl: FIREBASE_DATABASE_URL,
    usingServiceAccount: Boolean(db),
    esp32Ip: ESP32_IP,
    started: analyticsState.started,
    runDuration: analyticsState.runDuration,
    splitsCount: analyticsState.splits.length,
    clientsConnected: io.engine.clientsCount
  });
});

app.post('/api/mode', (req, res) => {
  const { mode } = req.body;
  if (['firebase', 'esp32', 'simulation'].includes(mode)) {
    initIngestion(mode);
    io.emit('modeChange', { mode });
    return res.json({ success: true, mode });
  }
  res.status(400).json({ error: 'Invalid mode. Choose firebase, esp32, or simulation.' });
});

// START RUN
app.post('/api/start', async (req, res) => {
  const now = Date.now();
  analyticsState.started = true;
  analyticsState.startTime = now;
  analyticsState.sessionId = `session_${now}`;
  analyticsState.computedAnalytics.estimatedDistance = 0;
  analyticsState.computedAnalytics.caloriesBurned = 0;
  analyticsState.computedAnalytics.peakGForce = 0;
  analyticsState.splits = [];
  analyticsState.lastSplitTime = 0;
  analyticsState.lastSplitDistance = 0;
  analyticsState.history = [];

  if (currentMode === 'simulation') {
    simStarted = true;
    simTime = 0;
    simVx = 0; simVy = 0; simVz = 0;
    simMaxSpeed = 0; simTotalSpeed = 0; simCount = 0;
  } else if (currentMode === 'esp32') {
    try {
      await axios.get(`http://${ESP32_IP}/start`, { timeout: 3000 });
    } catch (err) {
      console.error(`[ESP32 Direct] Failed to send /start to ESP32: ${err.message}`);
    }
  } else if (currentMode === 'firebase') {
    if (db) {
      try {
        await db.ref(FIREBASE_DATA_PATH).update({ started: true });
      } catch (err) {
        console.error('[Firebase Admin] Error writing start flag:', err.message);
      }
    } else {
      try {
        await axios.patch(`${FIREBASE_DATABASE_URL}${FIREBASE_DATA_PATH}.json`, { started: true });
      } catch (err) {
        console.warn(`[Firebase REST] Failed to write start flag: ${err.message}`);
      }
    }
  }

  io.emit('sessionStart', { sessionId: analyticsState.sessionId });
  res.json({ success: true, started: true, sessionId: analyticsState.sessionId });
});

// SPLIT LAP RECORDING
app.post('/api/split', async (req, res) => {
  if (!analyticsState.started) {
    return res.status(400).json({ error: 'No active run to record a split lap.' });
  }

  const lapIndex = analyticsState.splits.length + 1;
  const totalSecs = analyticsState.runDuration;
  const splitDuration = totalSecs - analyticsState.lastSplitTime;
  analyticsState.lastSplitTime = totalSecs;

  const totalDist = analyticsState.computedAnalytics.estimatedDistance;
  const splitDistance = parseFloat((totalDist - analyticsState.lastSplitDistance).toFixed(1));
  analyticsState.lastSplitDistance = totalDist;

  const lapPace = splitDuration > 0 ? parseFloat((splitDistance / splitDuration).toFixed(2)) : 0;

  const splitLap = {
    lap: lapIndex,
    splitDuration,
    splitDistance,
    lapPace,
    totalDuration: totalSecs,
    totalDistance: totalDist,
    avgBpm: analyticsState.currentData.avgBpm,
    speed: analyticsState.currentData.speed,
    gForce: analyticsState.computedAnalytics.gForce,
    timestamp: Date.now()
  };

  analyticsState.splits.push(splitLap);

  // Save splits to Firebase in real-time
  if (db) {
    db.ref(`${FIREBASE_DATA_PATH}/splits`).set(analyticsState.splits);
  }

  io.emit('splitLap', { lap: splitLap, allSplits: analyticsState.splits });
  res.json({ success: true, lap: splitLap, splits: analyticsState.splits });
});

// STOP RUN & SAVE SESSION TO FIREBASE
app.post('/api/stop', async (req, res) => {
  simStarted = false;
  analyticsState.started = false;

  const sessionSummary = {
    sessionId: analyticsState.sessionId || `session_${Date.now()}`,
    date: new Date().toISOString(),
    duration: analyticsState.runDuration,
    maxSpeed: analyticsState.currentData.maxSpeed,
    avgSpeed: analyticsState.currentData.avgSpeed,
    peakGForce: analyticsState.computedAnalytics.peakGForce,
    distance: analyticsState.computedAnalytics.estimatedDistance,
    calories: analyticsState.computedAnalytics.caloriesBurned,
    avgBpm: analyticsState.currentData.avgBpm,
    splits: analyticsState.splits,
    samplesCount: analyticsState.history.length
  };

  // Automatically save completed session to Firebase History node!
  await saveSessionToFirebase(sessionSummary);

  if (db) {
    db.ref(FIREBASE_DATA_PATH).update({ started: false });
  }

  io.emit('sessionStop', { summary: sessionSummary });
  res.json({ success: true, started: false, summary: sessionSummary });
});

// RESET SESSION & METRICS
app.post('/api/reset', async (req, res) => {
  simStarted = false;
  analyticsState.started = false;
  analyticsState.runDuration = 0;
  analyticsState.startTime = null;
  analyticsState.sessionId = null;
  analyticsState.splits = [];
  analyticsState.lastSplitTime = 0;
  analyticsState.lastSplitDistance = 0;
  analyticsState.history = [];
  analyticsState.computedAnalytics = {
    gForce: 0,
    peakGForce: 0,
    jerk: 0,
    estimatedDistance: 0,
    caloriesBurned: 0,
    hrZone: 'Resting',
    hrZoneColor: '#94a3b8',
    intensityScore: 0,
    alerts: []
  };

  analyticsState.currentData = {
    ax: 0, ay: 0, az: 0,
    vx: 0, vy: 0, vz: 0,
    speed: 0, maxSpeed: 0, avgSpeed: 0,
    bpm: 0, avgBpm: 0,
    started: false,
    timestamp: Date.now()
  };

  if (db) {
    db.ref(FIREBASE_DATA_PATH).set({
      ax: 0, ay: 0, az: 0,
      vx: 0, vy: 0, vz: 0,
      speed: 0, maxSpeed: 0, avgSpeed: 0,
      bpm: 0, avgBpm: 0,
      started: false
    });
  }

  io.emit('reset', { success: true });
  res.json({ success: true, message: 'Session and metrics reset back to zero.' });
});

// LATEST SENSOR & ANALYTICS DATA
app.get('/api/data', (req, res) => {
  res.json({
    sensor: analyticsState.currentData,
    analytics: analyticsState.computedAnalytics,
    runDuration: analyticsState.runDuration,
    splits: analyticsState.splits,
    mode: currentMode
  });
});

// CURRENT RUN HISTORY SAMPLES
app.get('/api/history', (req, res) => {
  res.json({
    count: analyticsState.history.length,
    history: analyticsState.history,
    splits: analyticsState.splits
  });
});

// GET ALL HISTORICAL SESSIONS STORED IN FIREBASE
app.get('/api/firebase-history', async (req, res) => {
  if (db) {
    try {
      const snapshot = await db.ref(FIREBASE_HISTORY_PATH).once('value');
      const data = snapshot.val() || {};
      const sessionsArray = Object.keys(data).map(key => ({
        id: key,
        ...data[key]
      })).sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
      return res.json({ success: true, count: sessionsArray.length, sessions: sessionsArray });
    } catch (err) {
      console.error('[Firebase Admin] Error fetching history:', err.message);
    }
  }

  // REST Fallback
  try {
    const authToken = process.env.FIREBASE_AUTH_TOKEN || '';
    let url = `${FIREBASE_DATABASE_URL}${FIREBASE_HISTORY_PATH}.json`;
    if (authToken) url += `?auth=${authToken}`;
    const response = await axios.get(url);
    const data = response.data || {};
    const sessionsArray = Object.keys(data).map(key => ({
      id: key,
      ...data[key]
    })).sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
    res.json({ success: true, count: sessionsArray.length, sessions: sessionsArray });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch history from Firebase', details: err.message });
  }
});

// DELETE A SESSION FROM FIREBASE HISTORY
app.delete('/api/firebase-history/:id', async (req, res) => {
  const sessionId = req.params.id;
  if (db) {
    try {
      await db.ref(`${FIREBASE_HISTORY_PATH}/${sessionId}`).remove();
      return res.json({ success: true, message: `Session ${sessionId} deleted from Firebase.` });
    } catch (err) {
      console.error('[Firebase Admin] Delete session error:', err.message);
    }
  }

  try {
    const authToken = process.env.FIREBASE_AUTH_TOKEN || '';
    let url = `${FIREBASE_DATABASE_URL}${FIREBASE_HISTORY_PATH}/${sessionId}.json`;
    if (authToken) url += `?auth=${authToken}`;
    await axios.delete(url);
    res.json({ success: true, message: `Session ${sessionId} deleted from Firebase.` });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete session', details: err.message });
  }
});

// EXPORT SESSION DATA AS CSV
app.get('/api/export/csv', (req, res) => {
  const headers = ['Timestamp', 'RunDuration_s', 'AX', 'AY', 'AZ', 'VX', 'VY', 'VZ', 'Speed', 'MaxSpeed', 'BPM', 'AvgBPM', 'GForce', 'Jerk', 'HRZone'];
  const rows = analyticsState.history.map(h => [
    new Date(h.timestamp).toISOString(),
    h.runDuration || 0,
    h.ax, h.ay, h.az,
    h.vx, h.vy, h.vz,
    h.speed, h.maxSpeed,
    h.bpm, h.avgBpm,
    h.gForce, h.jerk,
    `"${h.hrZone}"`
  ]);

  const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  res.header('Content-Type', 'text/csv');
  res.attachment(`athlete_telemetry_${Date.now()}.csv`);
  res.send(csvContent);
});

// Socket.IO Connection Event
io.on('connection', (socket) => {
  console.log(`[WebSocket] Client connected: ${socket.id}`);
  socket.emit('init', {
    sensor: analyticsState.currentData,
    analytics: analyticsState.computedAnalytics,
    runDuration: analyticsState.runDuration,
    splits: analyticsState.splits,
    mode: currentMode,
    history: analyticsState.history.slice(-50)
  });

  socket.on('disconnect', () => {
    console.log(`[WebSocket] Client disconnected: ${socket.id}`);
  });
});

// Start Server
initIngestion(currentMode);

server.listen(PORT, () => {
  console.log(`=======================================================`);
  console.log(`  ESP32 Athlete Monitor - Real-Time Analytics Server  `);
  console.log(`=======================================================`);
  console.log(` Server running on http://localhost:3000`);
  console.log(` Ingestion Mode: ${currentMode.toUpperCase()}`);
  console.log(` Service Account: ${db ? 'CONNECTED (serviceAccountKey.json)' : 'NOT USED'}`);
  console.log(` Firebase URL  : ${FIREBASE_DATABASE_URL}`);
  console.log(`=======================================================`);
});
