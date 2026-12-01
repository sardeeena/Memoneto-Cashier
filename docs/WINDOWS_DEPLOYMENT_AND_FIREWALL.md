# MOMENTO — Windows Deployment, LAN Networking & Firewall Guide

This guide covers deploying **MOMENTO** on the primary Windows cashier workstation (`apps/desktop` + `apps/local-server` + Next.js web interface) and connecting café tablets, waiter devices, and kitchen displays over private café Wi-Fi/LAN.

---

## 1. Persistent Windows Data Locations

When packaged or executed through Electron (`apps/desktop`), MOMENTO never stores SQLite databases, backups, or logs inside temporary application directories or ASAR bundles. All persistent operational data lives under `%APPDATA%\MOMENTO`:

- **SQLite Database**: `%APPDATA%\MOMENTO\data\momento.sqlite`
- **Encrypted Backups**: `%APPDATA%\MOMENTO\backups`
- **Redacted Runtime Logs**: `%APPDATA%\MOMENTO\logs\momento-desktop.log`

To override paths for advanced setups, pass `MOMENTO_DB_PATH` and `MOMENTO_BACKUP_DIR` via environment configuration before starting the desktop/server process.

---

## 2. LAN Mode vs. Localhost-Only Mode

By default (`MOMENTO_NETWORK_MODE=localhost`), the local server binds strictly to `127.0.0.1:4000` so only the cashier PC can reach it.

To enable café tablets, waiters, and kitchen displays on the private café LAN:

1. Set `MOMENTO_NETWORK_MODE=lan` (and optionally `MOMENTO_LOCAL_SERVER_HOST=0.0.0.0` or the cashier PC's static RFC-1918 LAN IP such as `192.168.1.50`).
2. Restrict client subnets with `MOMENTO_ALLOWED_SUBNETS=192.168.1.0/24` (defaults to RFC-1918 private ranges `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`). Public internet hosts/IPs are rejected at startup and per-request.
3. Require explicit Admin approval for newly registering LAN devices by setting `MOMENTO_REQUIRE_DEVICE_APPROVAL=true`.
4. Open **Admin → LAN Connectivity & Device Authorization** to view the cashier server URLs (`http://<LAN-IP>:3000` and `http://<LAN-IP>:4000`) and approve or revoke café tablets/KDS screens.

> **Security Warning:** Never configure port forwarding on your café router to expose ports `3000` or `4000` to the public internet.

---

## 3. Windows Defender Firewall Configuration (Private Café Network Only)

Ensure the cashier Windows PC's café Wi-Fi/Ethernet interface is set to **Private network** (not Public), and isolate guest Wi-Fi on a separate router VLAN/subnet that cannot route to the cashier subnet.

Run the following PowerShell commands as **Administrator** on the Windows cashier workstation:

```powershell
# 1. Verify active network profile is Private
Get-NetConnectionProfile

# 2. Allow inbound LAN HTTP/WebSocket traffic ONLY on Private network profiles for your café subnet
New-NetFirewallRule `
  -DisplayName "MOMENTO Local Web UI (LAN Private)" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 3000 `
  -Action Allow `
  -Profile Private `
  -RemoteAddress 192.168.1.0/24

New-NetFirewallRule `
  -DisplayName "MOMENTO Local API & WebSocket (LAN Private)" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 4000 `
  -Action Allow `
  -Profile Private `
  -RemoteAddress 192.168.1.0/24

# 3. Explicitly block Public profile access (guest Wi-Fi / untrusted networks)
New-NetFirewallRule `
  -DisplayName "MOMENTO Block Public Networks" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 3000,4000 `
  -Action Block `
  -Profile Public
```

Adjust `192.168.1.0/24` to match your actual café LAN subnet and assign a DHCP reservation / static IP to the Windows cashier PC.

---

## 4. Packaging the Windows Desktop Installer (`.exe`)

From the repository root on a Windows build host (or via the `windows-desktop-package` GitHub Actions job):

```bash
npm ci
npm run build
npm --prefix apps/desktop ci
npm --prefix apps/desktop run package:win
```

Output installers are written to `apps/desktop/release/` using `apps/desktop/electron-builder.yml`.

---

## 5. Offline Owner Credential Recovery

MOMENTO enforces single-time Owner initialization (`setup_guard`) and blocks any unauthenticated HTTP password/PIN reset endpoints. If the Owner forgets their password or PIN while offline, run the local CLI directly on the cashier PC (requires physical OS access):

```bash
npm run recover-owner -- \
  --username owner \
  --password "NewStrongPassword123!" \
  --pin 8492 \
  --db "C:\Users\<CashierUser>\AppData\Roaming\MOMENTO\data\momento.sqlite"
```

This hashes the new credentials with scrypt, revokes all active sessions for that Owner account, and appends an immutable `OWNER_CREDENTIALS_RECOVERED` audit log entry.

---

## 6. Windows USB Thermal Printer Verification

ESC/POS formatting (including `ESC t 0x16` PC864 Arabic codepage selection) and Windows printer dispatch adapters are included. Before enabling automatic drawer kick or unattended kitchen auto-printing on a new printer model, run a test print from **Admin → Printers** on the target Windows workstation and confirm physical receipt legibility and cash-drawer pulse behavior (`hardwareVerified` remains `false` until physically verified).
