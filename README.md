# ESP32 Real-Time Data Analytics System

A Node.js real-time data ingestion engine, analytics computer, and live glassmorphism Web Dashboard for the **ESP32 Athlete Monitor** system featuring **MPU9250 6-DOF IMU** (3D Acceleration, Velocity, Speed) and **MAX30105 Heart Rate Sensor**.

---

## 🌟 Key Features

1. **Multi-Source Real-Time Ingestion**:
   - **Firebase Realtime Database Listener**: Stream updates live from `https://heartrate-abde0-default-rtdb.asia-southeast1.firebasedatabase.app/sensor_data/latest` pushed by ESP32.
   - **ESP32 Direct LAN Bridge**: Direct HTTP polling and proxy trigger to ESP32 IP (`http://10.32.144.83/data` & `/start`).
   - **Live Telemetry Simulator**: Built-in realistic motion physics & heartbeat simulator for instant testing without hardware.

2. **Advanced Real-Time Analytics Engine**:
   - **3D Acceleration & G-Force**: Computes vector magnitude $G = \frac{\sqrt{a_x^2 + a_y^2 + a_z^2}}{9.81}$ and peak impact force.
   - **Movement Jerk Rate**: Derivative of acceleration $\frac{\Delta a}{\Delta t}$ measuring movement smoothness/impacts.
   - **Heart Rate Zone Classification**: Automatic grouping into Warmup, Fat Burn, Aerobic, Anaerobic, and Red Line Peak.
   - **Distance & Calorie Estimator**: Real-time integration of resultant speed $\int v\,dt$ and metabolic rate calculations.
   - **Impact & HR Alert System**: Automatic notifications for BPM > 175 or G-Force > 2.5G.

3. **High-Performance Web UI**:
   - Built with **HTML5, CSS3 Glassmorphism theme, Chart.js, and WebSockets (Socket.IO)**.
   - Smooth 500ms streaming charts for Velocity vectors, 3-Axis Acceleration, and Heart Rate timeline.
   - Run controls (`START RUN`, `STOP RUN`, `Export CSV`).

---

## 🏗️ Architecture

```mermaid
graph TD
    subgraph Hardware Layer
        ESP32[ESP32 Microcontroller]
        MPU[MPU9250 IMU] --> ESP32
        MAX[MAX30105 Pulse] --> ESP32
    end

    subgraph Data Sources
        Firebase[Firebase Realtime Database]
        ESP32 -->|Push 500ms| Firebase
        ESP32 -->|HTTP Server /data| LocalNet[Direct LAN]
    end

    subgraph Node.js Backend Server
        NodeServer[server.js - Express & Socket.IO]
        AnalyticsEngine[Analytics & G-Force Engine]
        Simulator[Live Physics Simulator]
        
        Firebase -->|Event Stream| NodeServer
        LocalNet -->|HTTP Poll| NodeServer
        Simulator --> NodeServer
        NodeServer --> AnalyticsEngine
    end

    subgraph User Interface
        WebDash[Glassmorphism Dashboard]
        AnalyticsEngine -->|WebSocket Telemetry| WebDash
        WebDash -->|Trigger /start| NodeServer
    end
```

---

## ⚡ Quick Start

### 1. Prerequisites
- [Node.js](https://nodejs.org/) (v16+ recommended)
- `npm` package manager

### 2. Installation
Clone or open the workspace and install required dependencies:
```bash
npm install
```

### 3. Environment Setup
The project comes pre-configured with the default Firebase Realtime Database URL matching your ESP32 code:
```env
PORT=3000
FIREBASE_DATABASE_URL=https://heartrate-abde0-default-rtdb.asia-southeast1.firebasedatabase.app/
FIREBASE_DATA_PATH=/sensor_data/latest
ESP32_IP=10.32.144.83
DEFAULT_DATA_MODE=simulation
```

### 4. Running the Server
Start the production server:
```bash
npm start
```
Or run in live development mode:
```bash
npm run dev
```

Open your web browser and navigate to:
```
http://localhost:3000
```

---

## 📡 Connecting Your ESP32

Your ESP32 C++ code automatically pushes data to Firebase Realtime Database at `/sensor_data/latest` every 500ms:

```cpp
#define DATABASE_URL "https://heartrate-abde0-default-rtdb.asia-southeast1.firebasedatabase.app/"
```

1. Power on your ESP32 device and connect to Wi-Fi.
2. In the Node.js Web Dashboard, select **Data Mode: Firebase RTDB (Live)** from the header dropdown.
3. Position your athlete at the start line, then press **START RUN** on the Web Dashboard or ESP32 interface.
4. Watch live telemetry stream into the graphs in real-time!

---

## 📂 Project Structure

```
.
├── server.js            # Express & Socket.IO server + Analytics computation engine
├── package.json         # Node.js project metadata & dependencies
├── .env                 # Server configuration & Firebase DB settings
├── .env.example         # Configuration template
├── README.md            # Documentation
└── public/
    ├── index.html       # Web Analytics Dashboard UI
    ├── css/
    │   └── style.css    # Glassmorphism dark-mode styles & responsive layout
    └── js/
        └── app.js       # Client Socket.IO client, Chart.js graphs, & controls
```

---

## 📊 REST API Reference

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/api/status` | `GET` | Returns server health, active mode, and client connections |
| `/api/data` | `GET` | Returns latest raw sensor telemetry & computed analytics |
| `/api/history` | `GET` | Returns session circular history array |
| `/api/mode` | `POST` | Switch mode between `firebase`, `esp32`, or `simulation` |
| `/api/start` | `POST` | Triggers baseline reset and starts run session |
| `/api/stop` | `POST` | Stops run session and returns final summary report |
| `/api/export/csv` | `GET` | Downloads session telemetry log as `.csv` file |

---

## 📜 License
MIT License
