// client.js – handles WebSocket connection, updates image and telemetry

const img = document.getElementById("frame");
const statusEl = document.getElementById("status");
const statsEl = document.getElementById("stats");
const delaySpan = document.getElementById("delayVal");
const jitterSpan = document.getElementById("jitterVal");
const lossSpan = document.getElementById("lossVal");
const startBtn = document.getElementById('start-btn');
const stopBtn = document.getElementById('stop-btn');

// Sparkline canvases
const delayCanvas = document.getElementById("spark-delay");
const jitterCanvas = document.getElementById("spark-jitter");
const lossCanvas = document.getElementById("spark-loss");
const delayCtx = delayCanvas.getContext("2d");
const jitterCtx = jitterCanvas.getContext("2d");
const lossCtx = lossCanvas.getContext("2d");

let ws;
let currentThrottle = 0;
let currentSteering = 0;
const RAMP_STEP = 5; // units per control cycle

let redrawTimer = null;
const SPARKLINE_HZ = 100; // updates per second

// Auto‑checkpoint settings
const AUTO_CHECKPOINT_INTERVAL = 5000;  // milliseconds between checkpoints
const AUTO_CHECKPOINT_DURATION = 200;    // how long the flag stays true
let autoCheckpointTimer = null;
let autoCheckpointActive = false;

// Keyboard control state
const keys = {
  up: false,
  down: false,
  left: false,
  right: false,
  checkpoint: false
};

function setPlaceholder() {
    img.src = 'data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'100%25\' height=\'100%25\'%3E%3Crect width=\'100%25\' height=\'100%25\' fill=\'%23222\'/%3E%3Ctext x=\'50%25\' y=\'50%25\' font-size=\'20\' fill=\'%23aaa\' text-anchor=\'middle\' dy=\'.3em\'%3ENo Stream%3C/text%3E%3C/svg%3E';
}

function startAutoCheckpoint() {
    if (autoCheckpointTimer) return;
    autoCheckpointTimer = setInterval(() => {
        autoCheckpointActive = true;
        setTimeout(() => {
            autoCheckpointActive = false;
        }, AUTO_CHECKPOINT_DURATION);
    }, AUTO_CHECKPOINT_INTERVAL);
}

function stopAutoCheckpoint() {
    if (autoCheckpointTimer) {
        clearInterval(autoCheckpointTimer);
        autoCheckpointTimer = null;
    }
    autoCheckpointActive = false;
}

function isTypingInInput() {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  return tag === "input" || tag === "textarea";
}

window.addEventListener("keydown", (e) => {
  if (isTypingInInput()) return;

  switch (e.key) {
    case "w":
    case "W":
    case "ArrowUp":
      keys.up = true; e.preventDefault(); break;

    case "s":
    case "S":
    case "ArrowDown":
      keys.down = true; e.preventDefault(); break;

    case "a":
    case "A":
    case "ArrowLeft":
      keys.left = true; e.preventDefault(); break;

    case "d":
    case "D":
    case "ArrowRight":
      keys.right = true; e.preventDefault(); break;

    // checkpoint flag (hold space)
    case " ":
      keys.checkpoint = true; e.preventDefault(); break;
  }
});

window.addEventListener("keyup", (e) => {
  switch (e.key) {
    case "w":
    case "W":
    case "ArrowUp":
      keys.up = false; break;

    case "s":
    case "S":
    case "ArrowDown":
      keys.down = false; break;

    case "a":
    case "A":
    case "ArrowLeft":
      keys.left = false; break;

    case "d":
    case "D":
    case "ArrowRight":
      keys.right = false; break;

    case " ":
      keys.checkpoint = false; break;
  }
});

// Data buffers (last x values)
const MAX_POINTS = 100;
let delayData = [];
let jitterData = [];
let lossData = [];

// FPS averaging over x frames
const FPS_SAMPLE_FRAMES = 30;
let frameCount = 0;
let sumDeltaMs = 0;
let currentFps = 0;

// For delta calculation
let lastTimestamp = performance.now();

// Flag to request redraw
let redrawPending = false;

function drawAllSparklines() {
  redrawPending = false;
  drawSparkline(delayCtx, delayData, "#7aa2f7");
  drawSparkline(jitterCtx, jitterData, "#bb9af7");
  drawSparkline(lossCtx, lossData, "#f7768e");
}

function drawSparkline(ctx, data, color) {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (data.length < 2) return;

  const maxVal = Math.max(...data, 1);
  const stepX = w / (MAX_POINTS - 1);

  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;

  for (let i = 0; i < data.length; i++) {
    const x = i * stepX;
    const y = h - (data[i] / maxVal) * h * 0.8;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function requestRedraw() {
  if (!redrawPending) {
    redrawPending = true;
    requestAnimationFrame(drawAllSparklines);
  }
}

function connect() {
  const wsUrl = `ws://${location.host}`;
  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    statusEl.textContent = "Connected";
    startBtn.disabled = false;    // disable start when connected
    stopBtn.disabled = true;      // stop enabled initially
    setPlaceholder();
  };

  ws.onclose = () => {
    statusEl.textContent = "Disconnected — retrying…";
    startBtn.disabled = true;
    stopBtn.disabled = true;
    setTimeout(connect, 500);
    setPlaceholder();
  };

  ws.onerror = () => {};

  ws.onmessage = (ev) => {
    if (startBtn.disabled){
    const msg = JSON.parse(ev.data);
    if (msg.type !== "frame") return;

    // Time delta for FPS averaging
    const now = performance.now();
    const deltaMs = now - lastTimestamp;
    lastTimestamp = now;

    // Accumulate for average FPS
    frameCount++;
    sumDeltaMs += deltaMs;

    if (frameCount >= FPS_SAMPLE_FRAMES) {
      // Calculate average fps over the samplezzz
      // average fps = (number of frames * 1000) / total ms
      currentFps = (FPS_SAMPLE_FRAMES * 1000) / sumDeltaMs;
      frameCount = 0;
      sumDeltaMs = 0;
      // Update stats display
      statsEl.textContent = `fps: ${currentFps.toFixed(1)}`;
    }

    // Update image
    img.src = `data:image/jpeg;base64,${msg.jpegB64}`;

    // Update metric values
    delaySpan.textContent = msg.delayMs.toFixed(1);
    jitterSpan.textContent = msg.jitter.toFixed(1);
    lossSpan.textContent = msg.loss;

    // Store data for sparklines
    delayData.push(msg.delayMs);
    jitterData.push(msg.jitter);
    lossData.push(parseFloat(msg.loss));

    if (delayData.length > MAX_POINTS) delayData.shift();
    if (jitterData.length > MAX_POINTS) jitterData.shift();
    if (lossData.length > MAX_POINTS) lossData.shift();

    if (!redrawTimer) {
    redrawTimer = setTimeout(() => {
        requestRedraw();
        redrawTimer = null;
    }, 1000 / SPARKLINE_HZ);
}
  }

  };

}

startBtn.addEventListener('click', () => {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ command: 'START' }));
    startBtn.disabled = true;
    stopBtn.disabled = false;
    startControlLoop();
    startAutoCheckpoint();
  }
});

stopBtn.addEventListener('click', () => {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ command: 'STOP' }));
    startBtn.disabled = false;
    stopBtn.disabled = true;
    stopControlLoop();
    stopAutoCheckpoint();
    // Reset graph data
    delayData = [];
    jitterData = [];
    lossData = [];

    // Reset numeric displays
    delaySpan.textContent = "0";
    jitterSpan.textContent = "0";
    lossSpan.textContent = "0";

    // Clear the canvases immediately
    delayCtx.clearRect(0, 0, delayCanvas.width, delayCanvas.height);
    jitterCtx.clearRect(0, 0, jitterCanvas.width, jitterCanvas.height);
    lossCtx.clearRect(0, 0, lossCanvas.width, lossCanvas.height);

    // reset FPS counters 
    frameCount = 0;
    sumDeltaMs = 0;
    statsEl.textContent = 'fps: --'; // clear fps display
    setPlaceholder();
  }
});

connect();

// --- Control sending loop ---
const CONTROL_HZ = 30;
let controlTimer = null;

function clamp100(x) {
  return Math.max(-100, Math.min(100, x));
}

function computeControls() {
    // Determine desired targets based on keys
    let targetThrottle = 0;
    if (keys.up) targetThrottle += 100;
    if (keys.down) targetThrottle -= 100;

    let targetSteering = 0;
    if (keys.left) targetSteering -= 100;
    if (keys.right) targetSteering += 100;

    // Ramp throttle towards target
    if (currentThrottle < targetThrottle) {
        currentThrottle = Math.min(currentThrottle + RAMP_STEP, targetThrottle);
    } else if (currentThrottle > targetThrottle) {
        currentThrottle = Math.max(currentThrottle - RAMP_STEP, targetThrottle);
    }

    // Ramp steering towards target
    if (currentSteering < targetSteering) {
        currentSteering = Math.min(currentSteering + RAMP_STEP, targetSteering);
    } else if (currentSteering > targetSteering) {
        currentSteering = Math.max(currentSteering - RAMP_STEP, targetSteering);
    }

    // Clamp to safe range (though they already are)
    currentThrottle = clamp100(currentThrottle);
    currentSteering = clamp100(currentSteering);

    // Map throttle to both wheels (customize if needed)
    const frontWheel = currentThrottle;
    const backWheel = currentThrottle;

    return {
        frontWheel,
        backWheel,
        steering: currentSteering,
        checkpoint: keys.checkpoint || autoCheckpointActive
    };
}

function sendControls() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  const c = computeControls();
  console.log("Sending control:", c);

  ws.send(JSON.stringify({ type: "control", ...c }));
}

// Start/stop the loop based on stream buttons
function startControlLoop() {
  if (controlTimer) return;
  controlTimer = setInterval(sendControls, 1000 / CONTROL_HZ);
}

function stopControlLoop() {
  if (!controlTimer) return;
  clearInterval(controlTimer);
  controlTimer = null;

  // Send a final "stop" command so car doesn't keep moving
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "control", frontWheel: 0, backWheel: 0, steering: 0, checkpoint: false }));
  }
  currentThrottle = 0;
  currentSteering = 0;
}
