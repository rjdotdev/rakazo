#!/usr/bin/env bash
set -uo pipefail
out=test-report/mobile-screenshots
mkdir -p "$out"
adb install -r apps/mobile/android/app/build/outputs/apk/release/app-release.apk
adb logcat -c
adb logcat > "$out/android.log" &
adb shell dumpsys package com.google.android.webview | grep versionName | head -2 > "$out/webview.txt"
shot() { adb exec-out screencap -p > "$out/$1.png"; }
adb shell monkey -p com.rakazo.app -c android.intent.category.LAUNCHER 1
sleep 15; shot 1-15s
sleep 30; shot 2-45s
adb shell input swipe 700 900 350 920 600; sleep 9; shot 3-sideways
adb shell input swipe 540 1000 540 600 600; sleep 9; shot 4-up
adb shell input swipe 540 600 540 1100 600; sleep 9; shot 5-down
adb shell input tap 540 700; sleep 3; shot 6-tap
sleep 5
exit 0
