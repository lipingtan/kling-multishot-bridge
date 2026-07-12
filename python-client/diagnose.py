#!/usr/bin/env python3
"""
Diagnostic: dump all relevant DOM elements from kling.ai to find correct selectors.
Run this while on https://kling.ai video generator page.
"""
import sys, json
sys.path.insert(0, '.')
from kling_client import KlingBridge

bridge = KlingBridge()
bridge.start_server()

if not bridge.wait_for_extension(timeout=30):
    print("Extension not connected")
    sys.exit(1)

# Send a diagnostic command
resp = bridge._send_command({
    "type": "ui_action",
    "payload": {"action": "diagnose"}
}, timeout=30)

print("\n" + "=" * 60)
print("DOM DIAGNOSTICS")
print("=" * 60)
print(json.dumps(resp, indent=2, ensure_ascii=False)[:5000])

bridge.stop()
