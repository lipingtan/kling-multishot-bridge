#!/usr/bin/env python3
"""
Kling Multi-Shot Bridge - Python Client

Connects to the Chrome extension via WebSocket, sends commands to execute
API calls and UI actions on kling.ai.

Usage:
    from kling_client import KlingBridge

    bridge = KlingBridge()
    bridge.wait_for_extension()

    # GET request (no signing needed)
    result = bridge.api_call('GET', '/api/user/profile_and_features')

    # UI: input prompt
    bridge.ui_action('input_prompt', text='A sunset over mountains')

    # UI: click Multi-Shot
    bridge.ui_action('click_multishot', custom=False)

    # UI: click Generate
    result = bridge.ui_action('click_generate')
    task_id = result['data']['taskId']

    # Wait for result
    result = bridge.ui_action('wait_for_result', taskId=task_id, maxWait=600)
"""

import json
import time
import uuid
import asyncio
import threading
from websockets.sync.server import serve as ws_serve
from typing import Optional, Dict, Any, List


class KlingBridge:
    """
    Bridge to communicate with the Kling AI Chrome extension.

    Starts a WebSocket server on localhost:8765.
    The Chrome extension connects to this server and receives commands.
    """

    def __init__(self, host: str = "localhost", port: int = 8765):
        self.host = host
        self.port = port
        self.ws_server = None
        self.connection = None
        self.pending_requests: Dict[str, threading.Event] = {}
        self.responses: Dict[str, dict] = {}
        self._lock = threading.Lock()

    def start_server(self):
        """Start the WebSocket server (non-blocking, runs in background thread)."""
        self.ws_server = ws_serve(self._handle_connection, self.host, self.port)
        server_thread = threading.Thread(target=self.ws_server.serve_forever, daemon=True)
        server_thread.start()
        print(f"✅ WebSocket server started on ws://{self.host}:{self.port}")
        print("   Waiting for Chrome extension to connect...")

    def _handle_connection(self, websocket):
        """Handle incoming WebSocket connection from the Chrome extension."""
        print(f"🔌 Chrome extension connected!")
        self.connection = websocket

        try:
            for message in websocket:
                data = json.loads(message)

                if data.get("type") == "hello":
                    print(f"   Extension says hello at {data.get('timestamp')}")
                    continue

                if data.get("type") == "response":
                    request_id = data.get("requestId")
                    if request_id:
                        with self._lock:
                            self.responses[request_id] = data
                            event = self.pending_requests.get(request_id)
                            if event:
                                event.set()
        except Exception as e:
            print(f"❌ Connection error: {e}")
        finally:
            self.connection = None
            print("🔌 Chrome extension disconnected")

    def wait_for_extension(self, timeout: int = 60):
        """Wait until the Chrome extension connects."""
        print(f"⏳ Waiting for Chrome extension (timeout: {timeout}s)...")
        start = time.time()
        while time.time() - start < timeout:
            if self.connection:
                print("✅ Chrome extension connected!")
                return True
            time.sleep(0.5)

        print("❌ Timeout waiting for Chrome extension.")
        print("   Make sure:")
        print("   1. The Chrome extension is loaded")
        print("   2. A kling.ai tab is open and you're logged in")
        print("   3. The extension popup shows 'Connected & Running'")
        return False

    def _send_command(self, command: dict, timeout: int = 60, retries: int = 3) -> dict:
        """Send a command to the extension and wait for response.

        Handles connection drops by retrying if the connection is lost
        mid-command (extension will reconnect automatically).
        """
        last_error = None
        for attempt in range(retries):
            # Wait for a live connection (handles reconnection gap)
            waited = 0
            while not self.connection and waited < 10:
                time.sleep(0.3)
                waited += 0.3

            if not self.connection:
                last_error = RuntimeError("Chrome extension not connected.")
                continue

            request_id = str(uuid.uuid4())
            command["requestId"] = request_id

            event = threading.Event()
            with self._lock:
                self.pending_requests[request_id] = event

            try:
                self.connection.send(json.dumps(command))
            except Exception as e:
                with self._lock:
                    self.pending_requests.pop(request_id, None)
                last_error = e
                # Connection likely dead, wait for reconnection
                time.sleep(1)
                continue

            if not event.wait(timeout=timeout):
                with self._lock:
                    self.pending_requests.pop(request_id, None)
                last_error = TimeoutError(f"Command timed out ({timeout}s): {command.get('type')}")
                # Connection might have dropped; retry after brief wait
                time.sleep(1)
                continue

            with self._lock:
                response = self.responses.pop(request_id, {})
                self.pending_requests.pop(request_id, None)

            return response

        raise last_error or RuntimeError("Failed to send command after retries")

    # ============================================================
    # High-level API
    # ============================================================

    def ping(self) -> bool:
        """Check if the extension is connected and responsive."""
        try:
            resp = self._send_command({"type": "ping"}, timeout=10)
            return resp.get("success", False)
        except:
            return False

    def api_call(self, method: str, path: str, body: Optional[dict] = None) -> dict:
        """
        Execute an API call on kling.ai through the extension.
        The request will be automatically signed by Kling's interceptors.

        Args:
            method: HTTP method ('GET' or 'POST')
            path: API path (e.g., '/api/task/price')
            body: Request body for POST requests

        Returns:
            Response dict with 'status' and 'data' keys
        """
        payload = {"method": method, "path": path}
        if body:
            payload["body"] = body

        resp = self._send_command({
            "type": "api_call",
            "payload": payload
        }, timeout=120)

        if not resp.get("success"):
            raise RuntimeError(f"API call failed: {resp.get('error', 'Unknown error')}")

        return resp["data"]

    def ui_action(self, action: str, **kwargs) -> dict:
        """
        Execute a UI action on the kling.ai page.

        Supported actions:
        - 'click_multishot': custom=False for Multi-Shot, custom=True for Custom Multi-Shot
        - 'input_prompt': text='your prompt'
        - 'click_generate': Click the Generate button (returns taskId)
        - 'get_page_state': Get current page state
        - 'wait_for_result': taskId='xxx', maxWait=600
        - 'set_settings': settings={resolution, aspectRatio, ...}
        """
        payload = {"action": action, **kwargs}

        resp = self._send_command({
            "type": "ui_action",
            "payload": payload
        }, timeout=kwargs.get("maxWait", 600) + 30 if action == "wait_for_result" else 120)

        if not resp.get("success"):
            raise RuntimeError(f"UI action failed: {resp.get('error', 'Unknown error')}")

        return resp["data"]

    def get_state(self) -> dict:
        """Get the current state of the Kling page."""
        resp = self._send_command({"type": "get_state"}, timeout=30)
        return resp.get("data", {})

    def stop(self):
        """Shut down the WebSocket server."""
        if self.ws_server:
            self.ws_server.shutdown()
            print("✅ WebSocket server stopped")


# ============================================================
# Convenience: full multi-shot generation workflow
# ============================================================

class KlingMultiShotGenerator:
    """High-level convenience class for generating multi-shot videos."""

    def __init__(self):
        self.bridge = KlingBridge()
        self.bridge.start_server()

    def connect(self, timeout: int = 60) -> bool:
        """Wait for the Chrome extension to connect."""
        return self.bridge.wait_for_extension(timeout)

    def generate_multishot(
        self,
        prompt: str,
        model: str = "VIDEO 3.0",
        resolution: str = "720p",
        aspect_ratio: str = "16:9",
        audio: bool = True,
        wait: bool = True,
        max_wait: int = 600,
    ) -> dict:
        """
        Generate a multi-shot video using AI auto-storyboarding.

        Args:
            prompt: The main prompt describing the video
            model: Model version
            resolution: Resolution ('720p', '1080p', '4K')
            aspect_ratio: Aspect ratio ('16:9', '1:1', '9:16')
            audio: Enable native audio
            wait: Wait for the result
            max_wait: Maximum wait time in seconds

        Returns:
            Result dict with taskId and optionally videoUrl
        """
        print(f"\n🎬 Generating multi-shot video...")
        print(f"   Prompt: {prompt[:60]}...")
        print(f"   Model: {model}, Resolution: {resolution}, Ratio: {aspect_ratio}")

        # 1. Input prompt
        print("   📝 Inputting prompt...")
        self.bridge.ui_action("input_prompt", text=prompt)

        # 2. Click Multi-Shot
        print("   🎬 Activating Multi-Shot...")
        self.bridge.ui_action("click_multishot", custom=False)

        # 3. Set settings
        if resolution or aspect_ratio:
            print(f"   ⚙️  Setting parameters...")
            settings = {}
            if resolution:
                settings["resolution"] = resolution
            if aspect_ratio:
                settings["aspectRatio"] = aspect_ratio
            self.bridge.ui_action("set_settings", settings=settings)

        # 4. Click Generate
        print("   🚀 Clicking Generate...")
        gen_result = self.bridge.ui_action("click_generate")
        task_id = gen_result.get("taskId")

        if not task_id:
            return {"success": False, "error": "Failed to get task ID", "raw": gen_result}

        print(f"   ✅ Task submitted! ID: {task_id}")

        # 5. Wait for result
        if wait:
            print(f"   ⏳ Waiting for result (max {max_wait}s)...")
            result = self.bridge.ui_action(
                "wait_for_result", taskId=task_id, maxWait=max_wait
            )
            return {"success": True, "taskId": task_id, **result}

        return {"success": True, "taskId": task_id}

    def generate_custom_multishot(
        self,
        shots: List[dict],
        model: str = "VIDEO 3.0",
        resolution: str = "720p",
        aspect_ratio: str = "16:9",
        wait: bool = True,
        max_wait: int = 600,
    ) -> dict:
        """
        Generate a custom multi-shot video with individual shot prompts.

        Args:
            shots: List of shot dicts: [{"prompt": "...", "duration": 5}, ...]
            model: Model version
            resolution: Resolution
            aspect_ratio: Aspect ratio
            wait: Wait for result
            max_wait: Max wait seconds

        Returns:
            Result dict
        """
        # Combine all shot prompts into one master prompt with shot markers
        # Kling's Custom Multi-Shot uses a structured editor, but the simplest
        # approach is to use the prompt with shot separators
        combined_prompt = "\n\n".join([
            f"Shot {i+1}: {shot['prompt']}" for i, shot in enumerate(shots)
        ])

        print(f"\n🎬 Generating custom multi-shot ({len(shots)} shots)...")
        return self.generate_multishot(
            prompt=combined_prompt,
            model=model,
            resolution=resolution,
            aspect_ratio=aspect_ratio,
            wait=wait,
            max_wait=max_wait,
        )

    def check_user_info(self) -> dict:
        """Check current user info (tests API connection)."""
        return self.bridge.api_call("GET", "/api/user/profile_and_features")

    def check_task_status(self, task_id: str) -> dict:
        """Check the status of a task."""
        return self.bridge.api_call("GET", f"/api/task/status?taskId={task_id}")

    def close(self):
        """Shut down."""
        self.bridge.stop()
