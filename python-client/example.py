#!/usr/bin/env python3
"""
Example: Generate a multi-shot video using Kling AI Bridge.

Prerequisites:
1. Chrome extension installed and enabled
2. kling.ai tab open and logged in
3. Extension popup shows "Connected & Running"
4. pip install websockets
"""

import sys
import time
import json

# Add parent directory to path
sys.path.insert(0, '.')
from kling_client import KlingBridge, KlingMultiShotGenerator


def example_simple_test():
    """Test 1: Simple connection test."""
    print("=" * 60)
    print("TEST 1: Connection Test")
    print("=" * 60)

    bridge = KlingBridge()
    bridge.start_server()

    if not bridge.wait_for_extension(timeout=30):
        print("❌ Extension not connected. Exiting.")
        return

    # Ping
    print("\n📡 Pinging extension...")
    if bridge.ping():
        print("✅ Extension is responsive!")
    else:
        print("❌ Extension not responding")
        return

    # Get page state
    print("\n📄 Getting page state...")
    state = bridge.get_state()
    print(f"   URL: {state.get('url', 'N/A')}")
    print(f"   Model: {state.get('model', 'N/A')}")
    print(f"   Prompt: {state.get('prompt', 'N/A')}")
    print(f"   Generate enabled: {state.get('generateEnabled', 'N/A')}")

    # Test API call
    print("\n👤 Getting user info...")
    try:
        result = bridge.api_call("GET", "/api/user/profile_and_features")
        if result.get("data", {}).get("status") == 200:
            user = result["data"]["data"]["userProfile"]
            print(f"   ✅ User: {user['userName']} (ID: {user['userId']})")
        else:
            print(f"   ⚠️  {json.dumps(result)[:200]}")
    except Exception as e:
        print(f"   ❌ {e}")

    bridge.stop()


def example_multishot():
    """Test 2: Generate a multi-shot video."""
    print("=" * 60)
    print("TEST 2: Multi-Shot Video Generation")
    print("=" * 60)

    generator = KlingMultiShotGenerator()

    if not generator.connect(timeout=30):
        print("❌ Extension not connected.")
        return

    # Verify user
    print("\n👤 Verifying user...")
    try:
        user_info = generator.check_user_info()
        print(f"   ✅ Logged in as: {user_info['data']['data']['userProfile']['userName']}")
    except:
        print("   ⚠️  Could not verify user, continuing anyway...")

    # Generate
    result = generator.generate_multishot(
        prompt=(
            "A cinematic journey through a neon-lit cyberpunk city at night. "
            "Flying cars zoom past towering skyscrapers with holographic advertisements. "
            "A lone figure in a glowing jacket walks through rain-soaked streets."
        ),
        model="VIDEO 3.0",
        resolution="720p",
        aspect_ratio="16:9",
        audio=True,
        wait=True,
        max_wait=600,
    )

    print("\n" + "=" * 60)
    if result.get("success") and result.get("videoUrl"):
        print(f"🎉 SUCCESS! Video URL: {result['videoUrl']}")
    elif result.get("success"):
        print(f"✅ Task created: {result.get('taskId')}")
        print(f"   Status: {result.get('status', 'unknown')}")
    else:
        print(f"❌ Failed: {result.get('error', 'Unknown error')}")

    generator.close()


def example_custom_shots():
    """Test 3: Generate with custom shot list."""
    print("=" * 60)
    print("TEST 3: Custom Multi-Shot Generation")
    print("=" * 60)

    shots = [
        {"prompt": "Wide establishing shot of a mountain range at dawn, golden light", "duration": 5},
        {"prompt": "Close-up of an eagle soaring above the peaks", "duration": 3},
        {"prompt": "Tracking shot through a misty forest, sunbeams filtering through trees", "duration": 5},
        {"prompt": "A serene alpine lake reflecting the mountains, perfectly still water", "duration": 5},
    ]

    generator = KlingMultiShotGenerator()

    if not generator.connect(timeout=30):
        return

    result = generator.generate_custom_multishot(
        shots=shots,
        resolution="720p",
        aspect_ratio="16:9",
        wait=True,
        max_wait=600,
    )

    print("\n" + "=" * 60)
    if result.get("videoUrl"):
        print(f"🎉 Video URL: {result['videoUrl']}")
    else:
        print(f"Result: {json.dumps(result, indent=2)}")

    generator.close()


def example_check_task():
    """Check status of an existing task."""
    print("=" * 60)
    print("Check Task Status")
    print("=" * 60)

    task_id = input("Enter task ID: ").strip()
    if not task_id:
        return

    bridge = KlingBridge()
    bridge.start_server()

    if not bridge.wait_for_extension(timeout=30):
        return

    result = bridge.api_call("GET", f"/api/task/status?taskId={task_id}")
    print(f"\n📊 Task Status:")
    print(json.dumps(result, indent=2, ensure_ascii=False)[:1000])

    bridge.stop()


if __name__ == "__main__":
    print("\n🎬 Kling Multi-Shot Bridge - Examples\n")
    print("  1. Connection test")
    print("  2. Generate multi-shot video (AI storyboard)")
    print("  3. Generate custom multi-shot video")
    print("  4. Check task status")
    print("  0. Exit\n")

    choice = input("Select: ").strip()

    if choice == "1":
        example_simple_test()
    elif choice == "2":
        example_multishot()
    elif choice == "3":
        example_custom_shots()
    elif choice == "4":
        example_check_task()
    else:
        print("Bye!")
