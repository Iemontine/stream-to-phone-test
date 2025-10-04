const modeCard = document.getElementById("mode-card");
const streamCard = document.getElementById("stream-card");
const modeButtons = document.querySelectorAll(".mode-btn");
const statusBadge = document.getElementById("status-badge");
const modeLabel = document.getElementById("mode-label");
const panelTitle = document.getElementById("panel-title");
const permissionBlock = document.getElementById("permission-block");
const permissionBtn = document.getElementById("permission-btn");
const logContainer = document.getElementById("event-log");
const lastUpdateLabel = document.getElementById("last-update");
const viewerCountLabel = document.getElementById("viewer-count");
const secureBanner = document.getElementById("secure-banner");

const axisEls = Array.from(document.querySelectorAll(".axis"));

let socket = null;
let currentMode = null;
let motionHandler = null;
let healthInterval = null;
let lastSend = 0;
let senderFrameCount = 0;
let viewerFrameCount = 0;
const SEND_INTERVAL_MS = 75;
const ALLOWED_INSECURE_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const deviceLabel = (() => {
  const { userAgent, platform } = navigator;
  return `${platform ?? "device"} • ${userAgent.split("(")[0].trim()}`.slice(0, 80);
})();

function setStatus(text, variant = "default") {
  statusBadge.textContent = text;
  statusBadge.classList.remove("live", "caution");
  if (variant === "live") {
    statusBadge.classList.add("live");
  } else if (variant === "caution") {
    statusBadge.classList.add("caution");
  }
}

function appendLog(message, payload) {
  const entry = document.createElement("div");
  entry.className = "log-entry";
  const time = new Date().toLocaleTimeString();
  entry.innerHTML = `<strong>${time}</strong> — ${message}${
    payload ? ` <code>${JSON.stringify(payload)}</code>` : ""
  }`;
  logContainer.prepend(entry);
  const entries = logContainer.querySelectorAll(".log-entry");
  if (entries.length > 30) {
    logContainer.removeChild(entries[entries.length - 1]);
  }
}

function toggleBanner(element, show) {
  if (!element) return;
  element.classList.toggle("hidden", !show);
}

function insistsOnSecureContext() {
  const host = window.location.hostname;
  const isSecure = window.isSecureContext || ALLOWED_INSECURE_HOSTS.has(host);
  toggleBanner(secureBanner, !isSecure);
  return isSecure;
}

function updateViewerCount() {
  fetch("/health")
    .then((res) => res.json())
    .then((data) => {
      viewerCountLabel.textContent = data.viewers ?? "0";
    })
    .catch(() => {
      /* ignore */
    });
}

function normalise(value) {
  const max = 400; // degrees per second
  const clamped = Math.max(Math.min(value, max), -max);
  return Math.abs(clamped) / max;
}

function renderAxes(data) {
  const map = {
    alpha: data.alpha ?? 0,
    beta: data.beta ?? 0,
    gamma: data.gamma ?? 0,
  };
  axisEls.forEach((axis) => {
    const key = axis.dataset.axis;
    const valueEl = axis.querySelector(".axis-value");
    const fill = axis.querySelector(".axis-fill");
    const magnitude = Math.max(normalise(map[key]), 0.02);

    axis.style.setProperty("--fill", magnitude.toFixed(3));
    axis.classList.toggle("negative", map[key] < 0);

    if (fill) {
      fill.style.transform = `scaleX(${magnitude.toFixed(3)})`;
    }

    valueEl.textContent = `${map[key].toFixed(1)}°/s`;
  });
}

function clearAxes() {
  renderAxes({ alpha: 0, beta: 0, gamma: 0 });
}

function connectWebSocket(mode) {
  if (socket) {
    socket.close(1000, "mode switch");
    socket = null;
  }

  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const url = `${protocol}://${window.location.host}/ws/gyro?role=${mode}&device=${encodeURIComponent(
    deviceLabel
  )}`;
  socket = new WebSocket(url);

  socket.addEventListener("open", () => {
    setStatus("Connected", "live");
    appendLog(`Connected as ${mode}.`);
    updateViewerCount();
    healthInterval = setInterval(updateViewerCount, 5000);
  });

  socket.addEventListener("message", (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === "gyro") {
        renderAxes(data);
        lastUpdateLabel.textContent = new Date(data.timestamp).toLocaleTimeString();
        if (mode === "viewer") {
          viewerFrameCount += 1;
          if (viewerFrameCount % 12 === 0) {
            appendLog("Receiving gyro data", {
              alpha: Number(data.alpha).toFixed(1),
              beta: Number(data.beta).toFixed(1),
              gamma: Number(data.gamma).toFixed(1),
            });
          }
        }
      } else if (data.type === "status" && data.message) {
        appendLog(data.message.split("-").join(" "));
        updateViewerCount();
        if (mode === "viewer") {
          if (data.message === "sender-connected") {
            setStatus("Stream live", "live");
          }
          if (data.message === "sender-disconnected") {
            setStatus("Waiting for stream");
            clearAxes();
          }
        }
      }
    } catch (err) {
      console.warn("Unparseable message", event.data);
    }
  });

  socket.addEventListener("close", (event) => {
    setStatus("Disconnected", "caution");
    appendLog(`Connection closed (${event.code}).`);
    if (healthInterval) {
      clearInterval(healthInterval);
      healthInterval = null;
    }
    if (mode === "sender") {
      stopStreaming();
    }
    socket = null;
  });

  socket.addEventListener("error", () => {
    setStatus("Error", "caution");
    appendLog("WebSocket error");
  });
}

function startStreaming() {
  if (!insistsOnSecureContext()) {
    setStatus("HTTPS required", "caution");
    appendLog(
      "iOS blocks motion sensors on plain HTTP. Enable HTTPS or use a tunneling option (see README)."
    );
    return;
  }

  if (!window.DeviceMotionEvent) {
    appendLog("DeviceMotionEvent not supported on this device.");
    setStatus("Unsupported", "caution");
    return;
  }

  const requestPermission = DeviceMotionEvent.requestPermission?.bind(
    DeviceMotionEvent
  );

  const grantAccess = () => {
    appendLog("Motion permission granted.");
    permissionBlock.classList.add("hidden");
    setStatus("Streaming", "live");

    motionHandler = (event) => {
      const rotation = event.rotationRate || {};
      const now = Date.now();
      if (now - lastSend < SEND_INTERVAL_MS) {
        return;
      }
      lastSend = now;

      const payload = {
        alpha: Number(rotation.alpha || 0),
        beta: Number(rotation.beta || 0),
        gamma: Number(rotation.gamma || 0),
        interval: event.interval,
        timestamp: new Date().toISOString(),
      };

      renderAxes(payload);
      lastUpdateLabel.textContent = new Date(payload.timestamp).toLocaleTimeString();
      senderFrameCount += 1;
      if (senderFrameCount % 10 === 0) {
        appendLog("Streaming gyro frame", {
          alpha: payload.alpha.toFixed(1),
          beta: payload.beta.toFixed(1),
          gamma: payload.gamma.toFixed(1),
        });
      }

      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(payload));
      }
    };

    window.addEventListener("devicemotion", motionHandler);
  };

  if (typeof requestPermission === "function") {
    requestPermission()
      .then((state) => {
        if (state === "granted") {
          grantAccess();
        } else {
          insistsOnSecureContext();
          setStatus("Permission denied", "caution");
          appendLog("Motion permission denied.");
        }
      })
      .catch((error) => {
        console.error(error);
        setStatus("Permission error", "caution");
        appendLog("Motion permission request failed.");
      });
  } else {
    grantAccess();
  }
}

function stopStreaming() {
  if (motionHandler) {
    window.removeEventListener("devicemotion", motionHandler);
    motionHandler = null;
  }
  senderFrameCount = 0;
  setStatus("Offline");
}

function selectMode(mode) {
  currentMode = mode;
  modeCard.classList.add("hidden");
  streamCard.classList.remove("hidden");
  modeLabel.textContent = mode === "sender" ? "Streaming from this device" : "Viewing";
  panelTitle.textContent =
    mode === "sender" ? "Streaming from your iPhone" : "Watching a live stream";
  logContainer.innerHTML = "";
  senderFrameCount = 0;
  viewerFrameCount = 0;
  clearAxes();
  appendLog(`Switched to ${mode} mode.`);

  connectWebSocket(mode);
  updateViewerCount();

  if (mode === "sender") {
    insistsOnSecureContext();
    permissionBlock.classList.remove("hidden");
    permissionBtn.onclick = startStreaming;
  } else {
    permissionBlock.classList.add("hidden");
    setStatus("Waiting for stream");
  }
}

modeButtons.forEach((button) => {
  button.addEventListener("click", () => selectMode(button.dataset.mode));
});

window.addEventListener("beforeunload", () => {
  if (socket) {
    socket.close(1000, "tab closing");
  }
  stopStreaming();
});

// Initialise axes visuals on load
clearAxes();
insistsOnSecureContext();