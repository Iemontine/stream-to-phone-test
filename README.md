# iPhone Data Streaming Tutorial

Testing streaming HTTPS-secured (gyro) data from an iPhone to a server and viewing it on other devices.

## Installation

```pwsh
# In PowerShell (Windows)
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install --upgrade pip
pip install -r requirements.txt
```

## Run the server

```pwsh
uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
```
- `--host 0.0.0.0` makes the server reachable from other devices on your network.

### Serve HTTPS with ngrok (required for HTTPS-level iOS access)

iOS will only show the motion/gyroscope permission dialog when the page is loaded over
**HTTPS** (or from `http://localhost`). Browsing directly to
`http://192.168.x.x:8000` from your iPhone will always return "Permission denied". 
Use ngrok to expose the app securely:

1. **Install ngrok**
   ```pwsh
   winget install ngrok -s msstore
   ```

2. **Restart PowerShell** so the new `ngrok.exe` is on PATH, then authenticate (from
   <https://dashboard.ngrok.com/get-started/your-authtoken>):
   ```pwsh
   ngrok config add-authtoken <your-token>
   ```

3. **Run your FastAPI server** in one terminal (HTTP is fine):
   ```pwsh
   uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
   ```

4. **Start the HTTPS tunnel** in a second terminal:
   ```pwsh
   ngrok http 8000
   ```
   ngrok prints a forwarding URL like `https://your-id.ngrok.io`. This is the address you must
   open on your iPhone and any viewer devices.

## Connect your devices

1. Confirm you have both terminals running:
   ```pwsh
   # Terminal A
   uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload

   # Terminal B
   ngrok http 8000
   ```
   Copy the HTTPS forwarding address from ngrok (e.g. `https://your-id.ngrok.io`).

2. On the iPhone, open Safari and visit the copied `https://*.ngrok.io` URL.
   Safari will see a secure context, so the motion permission dialog can appear.

3. When the page loads, tap **"Stream from this device"**. Safari will ask for motion access—tap **Allow**.

4. On any other device (including the hosting computer), open the same HTTPS URL and choose **"Watch a stream"** to view the live data.