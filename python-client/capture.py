#!/usr/bin/env python3
"""
Kling AI Request Capture Tool

Single-terminal interactive mode:
  python capture.py

Then follow the prompts. No need for two terminals.
"""
import sys
import json
import time
import os
from datetime import datetime

sys.path.insert(0, os.path.dirname(__file__))
from kling_client import KlingBridge


def main():
    bridge = KlingBridge()
    bridge.start_server()

    if not bridge.wait_for_extension(timeout=30):
        print("❌ Extension not connected")
        bridge.stop()
        return

    # Activate capture mode
    print("\n🎬 Activating capture mode...\n")
    resp = bridge._send_command({"type": "capture_start"}, timeout=15)

    if not resp.get("success"):
        print(f"❌ Failed to start capture: {resp.get('error')}")
        bridge.stop()
        return

    print("✅ Capture mode activated!")
    print("=" * 60)
    print("NOW GO TO KLING.AI AND DO YOUR THING:")
    print("  1. Open video generator")
    print("  2. Type a prompt")
    print("  3. Click Multi-Shot")
    print("  4. Click Generate")
    print("=" * 60)
    print()
    print("Commands (type and press Enter):")
    print("  d or dump   — Dump all captured requests to captures.json")
    print("  s or status — Show how many requests captured so far")
    print("  w or watch  — Live watch mode (auto-refresh)")
    print("  c or clear  — Clear captures and restart")
    print("  q or quit   — Exit")
    print()

    last_count = 0

    while True:
        try:
            cmd = input("capture> ").strip().lower()
        except (EOFError, KeyboardInterrupt):
            break

        if cmd in ("q", "quit", "exit"):
            break

        elif cmd in ("s", "status"):
            resp = bridge._send_command({"type": "capture_dump"}, timeout=10)
            if resp.get("success"):
                count = resp["data"].get("count", 0)
                active = resp["data"].get("active", False)
                print(f"  Active: {active} | Total captured: {count}")
            else:
                print(f"  ❌ {resp.get('error')}")

        elif cmd in ("d", "dump"):
            resp = bridge._send_command({"type": "capture_dump"}, timeout=15)
            if not resp.get("success"):
                print(f"  ❌ {resp.get('error')}")
                continue

            data = resp["data"]
            captures = data.get("captures", [])
            count = len(captures)

            print(f"\n📊 Total requests captured: {count}\n")

            if count == 0:
                print("  No requests yet. Go use kling.ai first!\n")
                continue

            # Print summary table
            for i, cap in enumerate(captures):
                ts_str = datetime.fromtimestamp(cap["ts"] / 1000).strftime("%H:%M:%S.%f")[:-3]
                method = cap.get("method", "?")
                url = cap.get("url", "?")
                status = cap.get("status", "?")
                print(f"  [{i+1}] {ts_str} {method} {url} → {status}")

            # Save to file
            outpath = os.path.join(os.path.dirname(__file__), "captures.json")
            with open(outpath, "w", encoding="utf-8") as f:
                json.dump(captures, f, indent=2, ensure_ascii=False)

            print(f"\n✅ Saved {count} captures to: {outpath}")
            print(f"💡 Send me this file!\n")

        elif cmd in ("w", "watch"):
            print("\n👁️  Live watch (Ctrl+C to stop)\n")
            seen = 0
            try:
                while True:
                    resp = bridge._send_command({"type": "capture_dump"}, timeout=10)
                    if resp.get("success"):
                        captures = resp["data"].get("captures", [])
                        for cap in captures[seen:]:
                            ts_str = datetime.fromtimestamp(cap["ts"] / 1000).strftime("%H:%M:%S")
                            method = cap.get("method", "?")
                            url = cap.get("url", "?")
                            status = cap.get("status", "?")
                            print(f"  [{ts_str}] {method} {url} → {status}")

                            # Show POST bodies
                            if cap.get("body") and method in ("POST", "PUT"):
                                print(f"           📦 Body: {cap['body'][:300]}")

                            # Show interesting headers
                            headers = cap.get("headers", {})
                            interesting_headers = {}
                            for k, v in headers.items():
                                kl = k.lower()
                                if kl in ("kww", "authorization", "content-type",
                                          "x-csrf-token", "kwfv1", "kwssectoken"):
                                    interesting_headers[k] = v[:100]
                            if interesting_headers:
                                print(f"           📋 Headers: {json.dumps(interesting_headers)}")

                        seen = len(captures)
                    time.sleep(2)
            except KeyboardInterrupt:
                print("\n  Stopped watching.\n")

        elif cmd in ("c", "clear"):
            resp = bridge._send_command({"type": "capture_start"}, timeout=15)
            if resp.get("success"):
                print("  ✅ Captures cleared, capture re-activated\n")
            else:
                print(f"  ❌ {resp.get('error')}")

        elif cmd == "":
            continue

        else:
            print(f"  Unknown command: {cmd}")
            print("  Available: d(ump), s(tatus), w(atch), c(lear), q(uit)")

    print("\nStopping...")
    bridge.stop()
    print("Bye!")


if __name__ == "__main__":
    main()
