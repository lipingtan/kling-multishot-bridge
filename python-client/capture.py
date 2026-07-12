#!/usr/bin/env python3
"""
Kling AI Request Capture Tool

Usage:
  Step 1: python capture.py start     — Activate capture (keep this terminal open)
  Step 2: Go to kling.ai, use the video generator normally
  Step 3: python capture.py dump      — Dump all captured requests to captures.json
  Step 4: python capture.py watch     — Live watch mode (dumps every 5s)
"""
import sys
import json
import time
import os
from datetime import datetime

sys.path.insert(0, os.path.dirname(__file__))
from kling_client import KlingBridge


def get_bridge():
    bridge = KlingBridge()
    bridge.start_server()
    if not bridge.wait_for_extension(timeout=30):
        print("❌ Extension not connected")
        sys.exit(1)
    return bridge


def cmd_start():
    """Activate capture mode on kling.ai tab."""
    bridge = get_bridge()
    print("\n🎬 Activating capture mode...\n")
    resp = bridge._send_command({"type": "capture_start"}, timeout=15)
    
    if resp.get("success"):
        print("✅ Capture mode activated!")
        print("\n" + "=" * 60)
        print("NOW GO TO KLING.AI AND DO YOUR THING:")
        print("  1. Open video generator")
        print("  2. Type a prompt")
        print("  3. Click Multi-Shot")
        print("  4. Click Generate")
        print("  5. Come back here and run: python capture.py dump")
        print("=" * 60)
        print("\n💡 Keep this terminal open. All /api/ requests are being recorded.")
        print("💡 Chrome console will show [CAPTURE] entries in real-time.\n")
        
        # Keep alive
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            print("\n\nStopping capture server...")
    else:
        print(f"❌ Failed: {resp.get('error')}")
    
    bridge.stop()


def cmd_dump():
    """Dump captured requests to file."""
    bridge = get_bridge()
    print("\n📥 Dumping captured requests...\n")
    resp = bridge._send_command({"type": "capture_dump"}, timeout=15)
    
    if not resp.get("success"):
        print(f"❌ Failed: {resp.get('error')}")
        bridge.stop()
        return
    
    data = resp["data"]
    captures = data.get("captures", [])
    count = data.get("count", 0)
    
    print(f"📊 Capture active: {data.get('active', False)}")
    print(f"📊 Total requests captured: {count}\n")
    
    if count == 0:
        print("No requests captured yet. Make sure you:")
        print("  1. Ran 'python capture.py start' first")
        print("  2. Actually interacted with kling.ai")
        bridge.stop()
        return
    
    # Print summary
    for i, cap in enumerate(captures):
        ts_str = datetime.fromtimestamp(cap["ts"] / 1000).strftime("%H:%M:%S.%f")[:-3]
        method = cap.get("method", "?")
        url = cap.get("url", "?")
        status = cap.get("status", "?")
        print(f"  [{i+1}] {ts_str} {method} {url} → {status}")
    print()
    
    # Save to file
    outpath = os.path.join(os.path.dirname(__file__), "captures.json")
    with open(outpath, "w", encoding="utf-8") as f:
        json.dump(captures, f, indent=2, ensure_ascii=False)
    
    print(f"✅ Saved to: {outpath}")
    print(f"\n💡 Send me this file: {outpath}")
    
    bridge.stop()


def cmd_watch():
    """Live watch mode - dump every 5 seconds."""
    bridge = get_bridge()
    print("\n👁️  Watch mode (Ctrl+C to stop)\n")
    seen = 0
    
    try:
        while True:
            resp = bridge._send_command({"type": "capture_dump"}, timeout=10)
            if resp.get("success"):
                captures = resp["data"].get("captures", [])
                new = captures[seen:]
                for cap in new:
                    ts_str = datetime.fromtimestamp(cap["ts"] / 1000).strftime("%H:%M:%S")
                    method = cap.get("method", "?")
                    url = cap.get("url", "?")
                    status = cap.get("status", "?")
                    print(f"  [{ts_str}] {method} {url} → {status}")
                    
                    # Show POST bodies (these are the interesting ones)
                    if cap.get("body") and method == "POST":
                        print(f"           Body: {cap['body'][:200]}")
                    
                    # Show key headers
                    headers = cap.get("headers", {})
                    interesting = {k: v[:80] for k, v in headers.items()
                                   if k.lower() in ('kww', 'authorization', 'content-type', 'x-csrf-token')}
                    if interesting:
                        print(f"           Headers: {json.dumps(interesting)}")
                
                seen = len(captures)
            time.sleep(3)
    except KeyboardInterrupt:
        print("\n\nStopping...")
    
    bridge.stop()


def cmd_clear():
    """Clear captures on the page."""
    bridge = get_bridge()
    # Re-inject to reset
    resp = bridge._send_command({"type": "capture_start"}, timeout=15)
    if resp.get("success"):
        print("✅ Captures cleared, capture mode re-activated")
    bridge.stop()


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "help"
    
    if cmd == "start":
        cmd_start()
    elif cmd == "dump":
        cmd_dump()
    elif cmd == "watch":
        cmd_watch()
    elif cmd == "clear":
        cmd_clear()
    else:
        print(__doc__)
