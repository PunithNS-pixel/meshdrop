# MeshDrop native Android application

Native Android Studio project with its own peer, storage and native chat interface. No Termux, embedded browser, cloud account or laptop server required for Android-to-Android use.

## Build the APK
1. Download the branch ZIP from GitHub and extract it, or check out feat/android-native-apk.
2. Open the **android/** directory (not the repository root) in Android Studio.
3. Use JDK 17 and Android SDK Platform 35. Android Gradle Plugin 8.7.3 and the Gradle 8.9 wrapper are included.
4. Allow Gradle sync to finish, then choose Build > Generate App Bundles or APKs > Generate APKs (wording may vary), or execute:
   - macOS/Linux: `cd android && bash gradlew assembleDebug`
   - Windows PowerShell: `cd android; .\gradlew.bat assembleDebug`
5. Output: `android/app/build/outputs/apk/debug/app-debug.apk`.
6. Install the debug APK on two Android 8.0+ devices. For distribution, use Android Studio's Generate Signed Bundle/APK workflow and a private release signing key.

The first build needs Internet access to download Gradle, SDK components and Bouncy Castle. Runtime messaging over a shared LAN does not require WAN access.

## Use the app
- Connect both phones to the same Wi-Fi or a local hotspot. Open MeshDrop and allow notifications if prompted. The peer service starts from the app.
- Send a message in the default public room. This room is not confidential. For protected rooms, generate a secure room code in Settings and enter the identical code on every participating device.
- Automatic discovery uses UDP 8798 and TCP synchronization uses 8799. If discovery is blocked, find the other phone's IPv4 address in Settings and enter it as the manual peer IP (optionally :8799). LAN client isolation must be disabled. Recent sync peer count indicates a completed exchange in the past 30 seconds, not a guaranteed active connection.
- Contacts: exchange public contact cards over a trusted channel, verify both fingerprints, and select the contact before sending private chat. The receiver and sender can decrypt private text. Attachments and SOS are room broadcasts.
- Attachments up to 128 KiB are supported; files are saved explicitly, never executed by MeshDrop.
- Stop the peer via Settings or its foreground notification. Android can still suspend or kill an application under device power policies; background delivery is not guaranteed.
- Do not delete application data if you want to retain your local contact identity/history.

## Android <-> macOS / Windows
Use this same branch on the desktop. Install Node 24 LTS and dependencies with npm ci. Start the optional Android LAN adapter with the existing peer:

macOS:
```sh
MESH_ANDROID_LAN=on npm run peer
```

Windows PowerShell:
```powershell
$env:MESH_ANDROID_LAN="on"
npm run peer
```

Open another terminal and run npm run dev. Use the printed localhost URL.
Use the same public/protected room on the Android and desktop devices. For a protected room set MESH_ROOM_SECRET to the exact same generated code before starting the desktop peer. Do not put secrets into Git or share private keys. Allow Node TCP 8799 and UDP 8798 on private networks only. If discovery fails, enter the desktop LAN IP in Android Settings. Desktop-side manual dialing can also be set using MESH_ANDROID_TARGET=IPv4:8799. Enable one default-port adapter per physical desktop. Desktop libp2p connections and recent Android LAN peers are shown separately.

The Android transport is a LAN history exchange protocol, not a native libp2p implementation. The desktop adapter reuses the signed v3 application messages and existing libp2p history. Android-only devices can exchange history without the desktop.

## Verification gates
- Build APK, launch on two physical Android devices and exchange messages both directions.
- Test public room, wrong-room isolation, private contact cards, SOS, small file integrity and duplicates.
- Disconnect WAN but keep Wi-Fi/hotspot active. Repeat messaging.
- Disconnect receiver, send and save a message, reconnect and verify one recovered copy; repeat with an intermediate peer.
- Stop and restart app; verify identity and history recovery.
- Test phone-to-desktop exchange including private text and receipts.
- Check background/lock-screen behavior on actual devices.

The GitHub Actions workflow builds a debug APK and runs desktop adapter loopback tests, but a successful run and the physical-device tests must be confirmed before calling this release validated.

## Limitations
This is a LAN-based prototype, not a certified emergency service. It does not implement Bluetooth, Wi-Fi Direct, radio mesh or router-independent communication without a shared local network. History is bounded to 500 entries, 24-hour message validity and an 8 MiB Android history budget. Synchronization is best effort. Public room messages and public history are unencrypted; protected room frames/history use AES-GCM with scrypt-derived keys. Private messages use static X25519 and do not provide forward secrecy. Signing keys are stored in app-private preferences, not hardware-backed Keystore. Peer discovery and claimed names are not trusted identities. Signed receipts are claims of remote storage, not human read acknowledgements. Do not use unknown networks for sensitive messages. No production security audit has been performed.
