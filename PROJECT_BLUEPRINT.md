# NewShooter (`Bin4ry Relay` Self-Hosted v4.1.0) — Complete Project Blueprint & UX Specification

> **Document Scope:** Exhaustive architectural, functional, protocol, algorithmic, and UX blueprint for the entire `NewShooter` repository (`/Users/akashraj/Documents/NewShooter`). Every backend module, core processing engine, multi-protocol proxy tunnel, REST/legacy HTTP endpoint, RFC 6455 WebSocket frame type, Chrome Manifest V3 extension worker/driver, and user interface screen/modal/popover is documented below alongside 32 live UX screenshots saved in [`./docs/screenshots/`](./docs/screenshots/).

---

## Table of Contents

1. [Executive Summary & Project Lineage](#1-executive-summary--project-lineage)
2. [Complete Repository Directory & Module Inventory](#2-complete-repository-directory--module-inventory)
3. [System Architecture & End-to-End Execution Flows](#3-system-architecture--end-to-end-execution-flows)
4. [Complete UX Walkthrough & Visual Screenshot Gallery](#4-complete-ux-walkthrough--visual-screenshot-gallery)
   - [4.1 Authentication & Concurrent Session Eviction (`/Login.php`)](#41-authentication--concurrent-session-eviction-loginphp)
   - [4.2 Primary Relay Control Workspace (`/V3/`)](#42-primary-relay-control-workspace-v3)
   - [4.3 Relay Workspace Modals, Popovers & Embedded Blasters](#43-relay-workspace-modals-popovers--embedded-blasters)
   - [4.4 Custom Tag Manager, Spintax Playground & 63-Tag Catalog (`/V3/tags/`)](#44-custom-tag-manager-spintax-playground--63-tag-catalog-v3tags)
   - [4.5 Files & Headless HTML → PDF / Image Converter Lab (`/V3/files/`)](#45-files--headless-html--pdf--image-converter-lab-v3files)
   - [4.6 GMASS-2 & GMASS-4 Multi-Account Blasters (`/gmass2` & `/gmass4`)](#46-gmass-2--gmass-4-multi-account-blasters-gmass2--gmass4)
   - [4.7 Chrome Manifest V3 Extension Popup, SMS Pool, Settings & Webmail Sidebar](#47-chrome-manifest-v3-extension-popup-sms-pool-settings--webmail-sidebar)
5. [Backend Controller Engineering (`server.js` & `src/server/`)](#5-backend-controller-engineering-serverjs--srcserver)
   - [5.1 HTTP Server, Body Parsers & Complete Endpoint Catalog (`app.js`)](#51-http-server-body-parsers--complete-endpoint-catalog-appjs)
   - [5.2 Persistent State Store, Auth & Data Allocation (`store.js`)](#52-persistent-state-store-auth--data-allocation-storejs)
   - [5.3 Zero-Dependency RFC 6455 WebSocket Hub (`wsHub.js`)](#53-zero-dependency-rfc-6455-websocket-hub-wshubjs)
   - [5.4 Isolated Chromium Profile Orchestrator (`browserManager.js`)](#54-isolated-chromium-profile-orchestrator-browsermanagerjs)
   - [5.5 Dynamic On-the-Fly PKZIP Extension Packer (`extensionPacker.js`)](#55-dynamic-on-the-fly-pkzip-extension-packer-extensionpackerjs)
6. [Core Processing Engines & Proxy Tunneling (`src/core/` & `src/proxy/`)](#6-core-processing-engines--proxy-tunneling-srccore--srcproxy)
   - [6.1 Spintax & 63-Tag Interpolation Engine (`tagEngine.js`)](#61-spintax--63-tag-interpolation-engine-tagenginejs)
   - [6.2 Multi-Delimiter Credential Parser & Human Typing Profiles (`credentials.js`)](#62-multi-delimiter-credential-parser--human-typing-profiles-credentialsjs)
   - [6.3 RFC 6238 TOTP Two-Factor Engine (`totp.js`)](#63-rfc-6238-totp-two-factor-engine-totpjs)
   - [6.4 SMS Phone Verification Pool State Machine (`verificationPool.js`)](#64-sms-phone-verification-pool-state-machine-verificationpooljs)
   - [6.5 Local Headless HTML → PDF / Image Renderer (`pdfConverter.js`)](#65-local-headless-html--pdf--image-renderer-pdfconverterjs)
   - [6.6 Proxy Parser & Ephemeral Loopback `ProxyBridge` (`proxyParser.js` & `proxyBridge.js`)](#66-proxy-parser--ephemeral-loopback-proxybridge-proxyparserjs--proxybridgejs)
7. [Chrome Manifest V3 Extension Deep-Dive (`extension/` & `relay-extension-original/`)](#7-chrome-manifest-v3-extension-deep-dive-extension--relay-extension-original)
   - [7.1 Manifest V3 Configuration & Triple-Channel Dashboard Sync](#71-manifest-v3-configuration--triple-channel-dashboard-sync)
   - [7.2 Background Service Worker, CDP Organic Typing & Window Geometry](#72-background-service-worker-cdp-organic-typing--window-geometry)
   - [7.3 Content Script Drivers (`login`, `gmail`, `outlook`, `yahoo`, `consent`, `gds`, `support`, `drive`)](#73-content-script-drivers-login-gmail-outlook-yahoo-consent-gds-support-drive)
   - [7.4 Architectural Comparison: `extension/` vs `relay-extension-original/`](#74-architectural-comparison-extension-vs-relay-extension-original)
8. [Configuration, Operations, Tracing & 42-Test Suite Specification](#8-configuration-operations-tracing--42-test-suite-specification)

---

## 1. Executive Summary & Project Lineage

**NewShooter** (branded in the UI as **Bin4ry - Relay** `v4.1.0-selfhosted`) is a self-contained, zero-framework multi-account webmail RPA (Robotic Process Automation) controller, proxy-isolated browser orchestrator, dynamic template/spintax engine, local HTML-to-PDF/image renderer, and Manifest V3 Chrome Extension suite.

### Key Capabilities at a Glance
- **Zero External Server Frameworks:** Built entirely on Node.js standard library modules (`node:http`, `node:net`, `node:tls`, `node:crypto`, `node:zlib`, `node:fs`) with **Playwright (`^1.64.1`)** as its sole npm runtime dependency.
- **Multi-Provider Webmail Automation:** Automates login, challenge solving, folder count scraping, and rich-HTML/attachment email dispatch across **Gmail**, **Microsoft Outlook / Live / Office365**, and **Yahoo Mail**.
- **Per-Account Proxy & Profile Isolation:** Launches dedicated persistent Chromium profiles (`.browser_profile/profile_<accountId>`) paired with per-account local loopback `ProxyBridge` servers that translate unauthenticated Chromium HTTP/CONNECT traffic into authenticated upstream **SOCKS5 (RFC 1928/1929)**, **SOCKS4/4a**, or **HTTP/HTTPS Basic Auth** tunnels while blocking WebRTC UDP IP leaks.
- **Automated Multi-Stage Login & Challenge Solving:** Handles Google, Microsoft, and Yahoo authentication flows using Chrome DevTools Protocol (`chrome.debugger` 1.3) humanized keystrokes, built-in **RFC 6238 TOTP** generation, recovery email entry, **SMS OTP pool claiming/polling**, multilingual Google GDS interstitial skipping, Yahoo GDPR consent auto-acceptance, and Captcha pause/notification/resume handling.
- **63-Tag Faker Catalog + Nested Spintax + Custom Tags:** Resolves multi-level `{opt1|opt2|{opt3a|opt3b}}` spintax (while protecting `<style>` CSS blocks), 63 built-in commerce/identity/pricing/date/shipping tags with internally consistent invoice math, `{min-max}` numeric ranges, and custom `random` / `sequential` / `static` tags with cycle detection.
- **Local Document Rendering & Attachment Pipeline:** Converts HTML templates (with optional diagonal watermarks and dynamic `{tags}`) into **A4 PDF**, **PNG**, **JPEG**, or **WEBP** buffers locally via headless Chromium—eliminating external SaaS conversion APIs and the legacy `bin4ry_pdf_bridge` native messaging binary.
- **Dual Dispatch Engines (`RELAY` + `GMASS-2` / `GMASS-4`):** Supports both per-tab allocated pacing (`RELAY` workspace) and round-robin multi-domain high-speed campaign blasting (`GMASS-2` / `GMASS-4` with Pause, Resume, Stop, domain filtering, and PDF HTML attachment generation).
- **100% Backwards Compatibility with Legacy `Relay-EXT`:** Implements legacy PHP route signatures (`/Login.php`, `/V3/relayCommandApi.php`, `/V3/tags/tags.php`, `/V3/relay.php`, `/V3/signal_V6.php`, `/V3/vt/vt.js`, `/V3/vt/c`, `/extension/index.php`) alongside clean modern REST endpoints (`/api/*`) and dual WebSocket protocols.

---

## 2. Complete Repository Directory & Module Inventory

```text
/Users/akashraj/Documents/NewShooter/
├── server.js                              # CLI entrypoint: boots HTTP + WS controller on HOST:PORT (127.0.0.1:8080)
├── package.json                           # CommonJS config; scripts: `npm start`, `npm test`; dep: `playwright`
├── workflow_architecture.md               # Reverse-engineering trace & protocol analysis of 2223.tech
├── trace_runner.js                        # Playwright network/WS/DOM/video tracer used against 2223.tech
├── PROJECT_BLUEPRINT.md                   # This complete architectural & UX blueprint
├── .data/                                 # Runtime persistent storage (auto-created by RelayStore)
│   ├── state.json                         # Atomic JSON database (users, sessions, accounts, tabs, tags, quota)
│   ├── uploads/                           # User-uploaded static attachment files (`file_<id>_<name>`)
│   └── converted/                         # Output directory helper for file-persisted PDF/image conversions
├── .browser_profile/                      # Per-account isolated Chromium userDataDirs (`profile_<accountId>`)
├── src/
│   ├── server/
│   │   ├── app.js                         # (2,003 lines) HTTP router, multipart parser, dispatch scheduler, REST & legacy APIs
│   │   ├── wsHub.js                       # (884 lines) Raw RFC 6455 WebSocket server, agent/dashboard router, CSWSH guard
│   │   ├── store.js                       # (686 lines) RelayStore state persistence, scrypt auth, session eviction, tab/data CRUD
│   │   ├── browserManager.js              # (236 lines) Playwright persistent profile launcher + ProxyBridge + /rpa-bootstrap
│   │   └── extensionPacker.js             # (146 lines) Zero-dependency PKZIP archive builder for `/api/download-extension`
│   ├── core/
│   │   ├── tagEngine.js                   # (410 lines) 63 built-in Faker tags, nested spintax, ranges, custom tag resolver
│   │   ├── credentials.js                 # (237 lines) Bulk credential line parser, Excel HTML table converter, typing profiles
│   │   ├── verificationPool.js            # (203 lines) Phone|URL SMS OTP pool lifecycle (`available`/`in_use`/`verified`/`error`)
│   │   ├── pdfConverter.js                # (118 lines) Headless Playwright HTML -> PDF / PNG / JPEG / WEBP + watermark renderer
│   │   └── totp.js                        # (102 lines) RFC 4648 Base32 decoder & RFC 6238 HMAC-SHA1 TOTP generator
│   └── proxy/
│       ├── proxyBridge.js                 # (713 lines) Local loopback HTTP/CONNECT -> SOCKS5/SOCKS4/HTTP/HTTPS tunnel + IP prober
│       └── proxyParser.js                 # (198 lines) Multi-format proxy string parser, validator, IPv6 bracket & secret redactor
├── public/                                # Self-hosted Web Dashboard Frontend (Vanilla HTML5 + Modern CSS + JS)
│   ├── login.html                         # `/Login.php` Sign-in & concurrent device eviction UI
│   ├── index.html                         # `/V3/` Primary Relay Mailer Control Workspace + 10 native `<dialog>` modals
│   ├── tags.html                          # `/V3/tags/` Custom Tag Manager, Spintax Playground & 63-Tag Catalog
│   ├── files.html                         # `/V3/files/` Attachment File Repository & HTML -> PDF/PNG Preview Lab
│   ├── gmass.html                         # `/gmass2` & `/gmass4` 3-column multi-domain round-robin blaster
│   ├── css/
│   │   ├── theme.css                      # (751 lines) Shared `light-dark()` design tokens, header, dialogs, toasts, ext guide
│   │   ├── relay.css                      # (1,021 lines) `/V3/` sub-bar, 2-col/1-col/reversed workspace, tabs table, WYSIWYG, shoot bar
│   │   └── login.css                      # (271 lines) Radial-grid purple-accented login card & session limit alert styles
│   ├── js/
│   │   ├── common.js                      # (552 lines) `RelayCommon`: theme toggle, toasts, API helpers, extension postMessage/external ping
│   │   ├── relay.js                       # (1,358 lines) `/V3/` state sync, `/ws/dashboard` client, table filters, WYSIWYG, modals, shoot
│   │   ├── tags.js                        # (494 lines) Tag CRUD, DFS circular dependency detector, live playground, category filters
│   │   ├── gmass.js                       # (313 lines) GMASS-2/4 blast/pause/resume/stop, domain filter modal, PDF preview, WS logs
│   │   ├── files.js                       # (132 lines) Base64 file upload/download/delete & `/api/files/convert` live preview
│   │   └── login.js                       # (114 lines) `/V3/vt/c` telemetry beacon, `/api/auth/csrf` fetch, login & `force_evict` submit
│   └── downloads/
│       └── bin4ry-relay-extension.zip     # Static fallback zip (dynamically overridden by `extensionPacker.js`)
├── extension/                             # Modernized Manifest V3 Chrome Extension ("Bin4ry Relay Controller" v4.1.0)
│   ├── manifest.json                      # MV3 manifest: debugger, proxy, webRequestAuthProvider, scripting, 8 content_scripts
│   ├── create-icons.js                    # Zero-dependency raw PNG chunk generator (`IHDR` + `IDAT` + `IEND` + CRC32)
│   ├── icons/                             # `icon16.png`, `icon48.png`, `icon128.png`
│   ├── background/
│   │   └── service-worker.js              # (1,690 lines) WS client, CDP typing/click, tiled/staggered window opener, login queue, proxy auth
│   ├── popup/
│   │   ├── popup.html                     # Standalone `780x680` OS popup window ("Control Browser - BIN4RY")
│   │   ├── popup.js                       # (596 lines) Caret-preserving syntax highlighter, tab controls, SMS pool UI, settings dialog
│   │   └── popup.css                      # (444 lines) Light/dark popup grid, token colors (`.gid-*`), error badges, native dialog
│   ├── lib/
│   │   ├── automation-settings.js         # `chrome.storage.local` settings wrapper & typing speed profiles
│   │   ├── credentials.js                 # Browser-side credential line parser, token segment classifier, table paste converter
│   │   ├── tag-processor.js               # Browser-side lightweight spintax & Faker tag fallback processor
│   │   ├── totp.js                        # Browser-side Web Crypto (`crypto.subtle`) RFC 6238 TOTP generator
│   │   └── verification.js                # Browser-side SMS VerificationPool state manager
│   └── content/
│       ├── dom-utils.js                   # `NewShooterDOM`: Trusted Types HTML policy, organic typing, CDP click, base64 File hydration
│       ├── login-driver.js                # `/rpa-bootstrap` handoff, dashboard `postMessage` bridge, Google/Outlook/Yahoo auth + TOTP + SMS
│       ├── gmail-driver.js                # Gmail inbox observer, folder scraper, 5-stage compose opener, send engine, `#ns-relay-sidebar`
│       ├── outlook-driver.js              # Outlook inbox observer, folder scraper, compact/shortcut `'n'` compose opener, `#ns-relay-sidebar`
│       ├── yahoo-driver.js                # Yahoo inbox observer, folder scraper, compact/shortcut `'m'`/`'c'` compose opener, `#ns-relay-sidebar`
│       ├── accept-consent.js              # Yahoo GUCE / GDPR consent wall auto-acceptor
│       ├── gds-driver.js                  # Google GDS (`gds.google.com`) 18-keyword multilingual prompt skipper
│       ├── support-driver.js              # Google Support (`support.google.com`) account suspension/disablement detector
│       └── drive-driver.js                # Google Drive (`drive.google.com`) `"Anyone with the link"` auto-sharer & URL extractor
├── relay-extension-original/              # Original reference extension ("Tab Manager" v4.0.3) preserved for parity analysis
├── documents/                             # Captured network/WS/DOM traces, screenshots, and `.webm` videos from `2223.tech`
├── docs/screenshots/                      # 32 high-resolution UX screenshots of every page, theme, modal & extension state
└── tests/                                 # 12 Node `node:test` suites (8,518 lines, 42 tests) + `helpers/mockProxies.js`
```

---

## 3. System Architecture & End-to-End Execution Flows

### 3.1 High-Level Component Architecture

```mermaid
flowchart TB
    subgraph OperatorUI["Operator Web UI (public/)"]
        LoginUI["/Login.php - Auth and Session Limit Eviction"]
        RelayUI["/V3/ Relay Workspace - Online Tabs, WYSIWYG and Shoot"]
        TagsUI["/V3/tags/ - Tag Manager, 63 Catalog and Playground"]
        FilesUI["/V3/files/ - Uploads and HTML to PDF/PNG Lab"]
        GmassUI["/gmass2 and /gmass4 - Multi-Domain Blaster"]
    end

    subgraph Controller["Self-Hosted Node.js Controller (src/)"]
        HTTP["HTTP and REST Router (app.js)"]
        WSHub["RFC 6455 WebSocket Hub (wsHub.js)"]
        Store[("RelayStore .data/state.json (store.js)")]
        TagEng["Tag and Spintax Engine (tagEngine.js)"]
        PDFConv["Playwright PDF/Image Engine (pdfConverter.js)"]
        ZipPack["PKZIP Extension Builder (extensionPacker.js)"]
        BM["BrowserManager (browserManager.js)"]
        PB["Per-Account ProxyBridge (127.0.0.1 to SOCKS5/4/HTTP)"]
    end

    subgraph BrowserFleet["Isolated Chromium Profiles and MV3 Extension (extension/)"]
        SW["MV3 Service Worker (service-worker.js + CDP Debugger)"]
        Popup["Standalone Popup Window (Control Browser - BIN4RY)"]
        LoginDrv["login-driver.js + TOTP + SMS Pool"]
        MailDrv["gmail / outlook / yahoo drivers + #ns-relay-sidebar"]
        AuxDrv["accept-consent / gds / support / drive drivers"]
    end

    OperatorUI <-->|"HTTP / JSON / Multipart"| HTTP
    RelayUI <-->|"ws://host/ws/dashboard"| WSHub
    GmassUI <-->|"ws://host/ws/dashboard"| WSHub
    RelayUI <-->|"postMessage and onMessageExternal"| SW

    HTTP <--> Store
    HTTP --> TagEng
    HTTP --> PDFConv
    HTTP --> ZipPack
    HTTP <--> WSHub
    HTTP --> BM
    WSHub <--> Store
    WSHub --> BM

    BM -->|"Spawns per-account tunnel"| PB
    BM -->|"launchPersistentContext + --load-extension"| SW
    PB <-->|"SOCKS5 / SOCKS4 / HTTP CONNECT"| Upstream[("Upstream Proxies and Webmail Providers")]

    SW <-->|"ws://host (Agent Channel)"| WSHub
    Popup <-->|"chrome.runtime.sendMessage"| SW
    SW <-->|"CDP Input.dispatchKeyEvent / tabs.sendMessage"| LoginDrv
    SW <-->|"EXECUTE_DISPATCH / FETCH_FOLDERS"| MailDrv
    SW <--> AuxDrv
```

### 3.2 End-to-End Provisioning, Login & Shoot Dispatch Sequence

```mermaid
sequenceDiagram
    autonumber
    actor Op as Operator
    participant UI as Web Dashboard (/V3/)
    participant Srv as Controller (app.js + wsHub.js)
    participant BM as BrowserManager + ProxyBridge
    participant SW as Extension Service Worker
    participant Tab as Webmail Tab (Content Drivers)

    Op->>UI: Sign in at /Login.php (CSRF + Session Limit Check)
    UI->>Srv: POST /Login.php -> Set-Cookie: relay_sid, PHPSESSID
    UI->>Srv: Upgrade ws://127.0.0.1:8080/ws/dashboard (DASHBOARD_SYNC)

    Op->>UI: Add Account + SOCKS5 Proxy & Click "Launch"
    UI->>Srv: POST /api/accounts/:id/launch
    Srv->>BM: launchAccount(accountId)
    BM->>BM: Start local ProxyBridge (127.0.0.1:ephemeral -> SOCKS5) & probe outbound IP
    BM->>Tab: Open http://127.0.0.1:8080/rpa-bootstrap?rpa_account=...&next=accounts.google.com
    Tab->>SW: BOOTSTRAP_RPA (saves accountId, email, wsUrl)
    SW->>Srv: WS REGISTER_AGENT -> receives REGISTER_SUCCESS (password, recovery, twoFa, settings)
    Tab->>Tab: Redirect cleanly to accounts.google.com (no leaked rpa_* params)

    Tab->>SW: GET_PENDING_LOGIN -> receives credentials
    Tab->>SW: CDP_TYPE / CDP_CLICK (email -> password -> RFC 6238 TOTP / SMS OTP solver)
    Tab->>SW: Arrives at Inbox -> INBOX_READY (scrapes Inbox/Draft/Sent/Spam counts)
    SW->>Srv: WS AGENT_INBOX_READY
    Srv-->>UI: WS TABS_UPDATED (Row status -> Ready, Verified IP + SOCKS5 badge)

    Op->>UI: Load Recipient Data -> Set Data (allocate N/tab) -> Click SHOOT
    UI->>Srv: POST /V3/relayCommandApi.php (action=shoot)
    Srv->>Srv: Resolve Spintax + 63 Faker Tags + Custom Tags + Convert HTML->PDF Attachment
    loop Staggered per-account provider delay (Gmail 3s / Yahoo 5s / Outlook 5s)
        Srv->>SW: WS EXECUTE_DISPATCH (recipientEmail, subject, body, base64 attachments)
        SW->>SW: Restore window if minimized & focus tab
        SW->>Tab: chrome.tabs.sendMessage(EXECUTE_DISPATCH)
        Tab->>Tab: Open Compose (5-stage fallback) -> CDP type To/Subject -> TrustedTypes HTML body -> DataTransfer files -> Click Send
        Tab->>SW: TASK_STATUS_UPDATE (status: SENT)
        SW->>Srv: WS TASK_STATUS_UPDATE
        Srv-->>UI: Increment Sent Today & Broadcast TASK_STATUS_UPDATE
    end
```

---

## 4. Complete UX Walkthrough & Visual Screenshot Gallery

Every screen, theme, popover, modal dialog, and extension interface was captured live from the application and verified in [`./docs/screenshots/`](./docs/screenshots/).

---

### 4.1 Authentication & Concurrent Session Eviction (`/Login.php`)

Implemented in [`public/login.html`](./public/login.html), [`public/css/login.css`](./public/css/login.css), [`public/js/login.js`](./public/js/login.js), and [`src/server/store.js`](./src/server/store.js).

1. **Pre-Auth Telemetry & Single-Use CSRF Exchange:**
   - Navigating to `/` redirects unauthenticated visitors via `302` to `/Login.php`.
   - On load, `login.js` generates a visitor ID (`vid`) and base64 hardware/screen fingerprint (`fp`) and posts a telemetry beacon to `POST /V3/vt/c` (matching `2223.tech` protocol parity), while fetching a cryptographic single-use CSRF token from `GET /api/auth/csrf`.
   - Includes an accessible show/hide password eye button (`#togglePass`, toggling `type="password"` ↔ `type="text"` and `aria-pressed`).

![Clean Sign-In Screen on /Login.php](./docs/screenshots/01_login_page.png)

2. **Granular Authentication Diagnostics (`#loginError`):**
   - Unlike generic login endpoints, `RelayStore.authenticate()` returns specific operator-friendly diagnostics (verified by Regression Test `B11`):
     - Empty username → `"Please enter your username"`
     - Empty password → `"Please enter your password"`
     - Unknown username → `"No account found matching username '<usr>'"`
     - Wrong password → `"Incorrect password entered"`
     - Missing/reused CSRF token → `"Security token expired. Please refresh the page"` (automatically issuing a fresh `csrfToken` in the `401` JSON response so the user can retry immediately without reloading).

![Diagnostic Login Error State on /Login.php](./docs/screenshots/02_login_error_state.png)

3. **Concurrent Device Limit & Oldest-Session Eviction (`#limitBox`):**
   - Each account enforces a configurable concurrency cap (`sessionLimit = 2` active sessions per user; idle sessions older than 24 hours are auto-pruned).
   - When a user signs in while 2 devices are already active, `POST /Login.php` returns `{"status": "limit", "action_required": "limit_reached", "limit": 2, "activeDevices": [...]}`.
   - `#limitBox` displays each active session's parsed OS/browser label (`macOS Chrome`, `Windows Chrome`, `Linux Chrome`, `Headless Chromium`) and IP address, marking which oldest session `— will be signed out`.
   - Clicking **Sign out oldest & continue** (`#limitGo`) re-submits with `force_evict=1`, atomically evicting the oldest session token, issuing `HttpOnly; SameSite=Lax` cookies (`relay_sid` and `PHPSESSID`), and redirecting to `/V3/`.

![Concurrent Session Limit Reached (2/2) Eviction Prompt](./docs/screenshots/03_login_session_limit_eviction.png)

---

### 4.2 Primary Relay Control Workspace (`/V3/`)

Implemented in [`public/index.html`](./public/index.html), [`public/css/theme.css`](./public/css/theme.css), [`public/css/relay.css`](./public/css/relay.css), [`public/js/common.js`](./public/js/common.js), and [`public/js/relay.js`](./public/js/relay.js).

#### Wide Two-Column Desktop Layout — Light Mode & Dark Mode
At desktop widths above `1100px`, `#relayWorkspace` renders a balanced asymmetric two-column grid (`1.16fr` left for **ONLINE TABS** + **DATA Dock**, `0.94fr` right for **COMPOSE** + **TAGS**), bookended by the **Top Navigation Header**, the **Format Conversion & Attachment Sub-Bar**, and the **Bottom Shoot Action Bar**. Notice that even in Dark Mode, the email authoring canvas (`.compose-wysiwyg`) intentionally remains crisp white (`color-scheme: light`) so authored HTML email colors match real recipient rendering, while switching to `</> HTML` opens a dark slate (`#0f172a`) monospace code editor.

![Relay Mailer Control Workspace — Wide Desktop Light Mode](./docs/screenshots/04_wide_relay_dashboard_light.png)

![Relay Mailer Control Workspace — Wide Desktop Dark Mode](./docs/screenshots/05_wide_relay_dashboard_dark.png)

#### Responsive Stacked Layout (`<= 1100px` or `One col` Mode)
Below `1100px` (or when `Layout: One col` is chosen in Shoot Settings), the workspace automatically stacks vertically without horizontal overflow:

![Relay Workspace — Responsive Single-Column Light Mode](./docs/screenshots/04_relay_dashboard_light.png)

![Relay Workspace — Responsive Single-Column Dark Mode](./docs/screenshots/05_relay_dashboard_dark.png)

#### Detailed Breakdown of Every `/V3/` Control Surface

1. **Top Navigation Header (`.site-header`):**
   - **Brand Link:** `Bin4ry - Relay` lightning icon linking to `/V3/`.
   - **Primary Nav Pills:**
     - `RELAY` (`/V3/`) — active workspace.
     - `GMASS-2` (`#gmass2NavBtn`) — opens quick launch popover (`Pop-up here` `Alt+Shift+G` vs `New tab full page` `/gmass2` + `Remember my choice`).
     - `GMASS-4 FASTEST GMASS` (`#gmass4NavBtn`) — opens quick launch popover (`Pop-up here` `Alt+Shift+4` vs `New tab full page` `/gmass4` + `Remember my choice`).
     - `TAGS` (`/V3/tags/`) — Custom Tag Manager & 63-Tag Catalog.
     - `FILES` (`/V3/files/`) — Uploaded files & HTML-to-PDF/Image Converter Lab.
     - `EXTENSION` (`#downloadExtNavBtn`) & `Download Extension` CTA (`#downloadExtBtn`) — triggers instant `.zip` download from `/api/download-extension` and opens the 5-step Chrome installation modal.
     - `LOGOUT` (`/logout`) — destroys server session, clears `relay_sid` & `PHPSESSID` with `Max-Age=0`, closes active `/ws/dashboard` sockets, and redirects to `/Login.php`.
   - **Header Utilities:**
     - **Theme Toggle (`#themeToggle`):** Toggles `light` ↔ `dark` CSS `light-dark()` tokens and persists in `localStorage['color-scheme']`.
     - **Admin Messages (`#chatBtn`):** Displays unread red `#chatBadge` counter and opens the real-time operator notes modal.
     - **Operator Pill (`.user-pill`):** Avatar initial + active username (`admfib7H` / `akashraj`).

2. **Attachment & Format Conversion Sub-Bar (`#subBar`):**
   - `html →` format selector (`#convertFormatSelect`): `Select... / Remove... (html)`, `pdf`, `jpeg`, `png`, `webp`, `tiff`, `bmp`, `heic`.
   - When any non-`html` format is selected, `.convert-extra` inputs appear dynamically:
     - **Filename (`#convertFilename`):** Supports dynamic `{tags}` per recipient (e.g., `statement_{orderno}`).
     - **Watermark (`#convertWatermark`):** Optional diagonal watermark text (e.g., `VERIFIED COPY`).
     - **Test Convert (`#previewConvertBtn`):** Renders the current Compose HTML on the backend via Playwright and shows a toast with the generated file size in KB.
   - **Clear (`#clearConvertBtn`)** & **Save now (`#saveConvertBtn`):** Persists `attachmentConfig` to `RelayStore`.
   - **Right Side:** Live sync indicator (`Synced · just now`), active attachment pills (`Auto → PDF`, `Invoice_Summary_Q4.pdf`), and **Attach Files** (`#attachFilesBtn`).

3. **Online Tabs Panel (`#tabsPanel`):**
   - **Header Telemetry Badges:**
     - `DATA MERGED` pill.
     - `#providerCountBadge`: Live breakdown by provider and login stage (e.g., `Gmail 2 · Outlook 1 · Yahoo 1 · Login Pending 1`).
     - `#totalOpenTabsBadge`: `Tabs: <N>` reporting total open browser tabs discovered directly from the Chrome extension.
     - `#blockedCountBadge`: Red `N Blocked` pill (auto-hidden when `0`).
   - **Toolbar Controls:**
     - `+ Accounts` (`#manageAccountsBtn`): Opens the **Accounts & Per-Account Proxy Manager**.
     - `↻ Re-fetch active tabs` (`#refreshAllBtn`): Runs a 3-stage active scan (`queryExtensionTabs` postMessage/external ping → WebSocket `PING_TABS` → `GET /api/tabs` fallback).
     - `📁` (`#getFoldersAllBtn`): Broadcasts `FETCH_FOLDERS` to scrape live Inbox/Draft/Sent/Spam counts across all open webmail tabs.
     - `↻` (`#reloadTabsBtn`): Prompts confirmation (`RELOAD ALL OPENED TABS?`), reloads online tabs, and **automatically re-launches offline Playwright browser profiles** and queues pending shoots once their inbox arrives!
     - `✕` (`#closeAllTabsBtn`): Stops all managed Playwright browsers, broadcasts `CLOSE_WINDOW` to extension agents, and clears the online tabs table.
     - `⌄` (`.panel-collapse-btn`): Collapses/expands the panel.
   - **Search, Column Visibility & Filter Chips:**
     - Real-time text filter (`#tabSearchInput`) matching email, tab title, provider, or status.
     - `Columns ▾` popover (`#columnsPopover`): Toggles visibility of `#`, `DATA`, `TAB`, `INBOX`, `DRAFT`, `FOLDERS`, `STATUS`, `IP / PROXY`, and `ACTIONS` columns via `.col-hidden--col-*` classes.
     - Toggleable filter pills: `Duplicates (N)`, `Blocked`, `Inactive`, and `Sent > 0`.
   - **10-Column Online Tabs Table (`#onlineTabsTable`):**
     - Color-coded provider badges (`G` red `#ea4335` for Gmail, `O` blue `#0078d4` for Outlook, `Y` purple `#6001d2` for Yahoo, `☁` for iCloud).
     - **Login-Stage Awareness:** Tabs still on `accounts.google.com`, `login.live.com`, or `login.yahoo.com` display a yellow `Login Pending` pill + `[Win X · Tab Y]` metadata, suppress false duplicate warnings, and automatically transition to `Ready` once inbox authentication completes.
     - **IP & Blacklist Inspection:** Every IP cell links directly to `https://mxtoolbox.com/SuperTool.aspx?action=blacklist:<ip>` (checking 100+ DNSBL blacklists) alongside an uppercase proxy protocol badge (`SOCKS5`, `HTTP`) with redacted hover tooltip (`socks5://relay_us:***@198.51.100.42:1080`).
     - **Per-Row Actions:** `★/☆` Pin row, `📁` Fetch folder counts, `↻` Reload (or auto-reopen offline browser + shoot), and `✕` Close tab.
   - **Bottom DATA Allocation Dock (`.data-dock`):**
     - Displays loaded server recipient count (`DATA 12` + `✎` modal trigger).
     - Guided 2-step workflow: `STEP 1 [5] records per tab` → **Set data** (`#setDataBtn` slices `recordsPerTab` emails per active non-blocked tab from `dataList` using a persistent `dataCursor`) + live estimate (`≈ 3/tab · 12 total (4 tabs)`) → `STEP 2 then hit SHOOT`.

4. **Compose Panel, Raw HTML Source Toggle & Tag Hover Card (`#composePanel`):**
   - **Header:** `TEST` split-button (`✎` `#openTestModalBtn` to manage test emails + `TEST` `#fireTestShootBtn` or `Ctrl+Shift+T` to fire immediate test shoot), `Synced` indicator (debounced 350ms auto-save on every edit), and `✦ AI ASSISTANT` (`#aiAssistantBtn`).
   - **Rich-Text Toolbar & Dual Editor:** 14 formatting commands (`Bold`, `Italic`, `Underline`, `Strikethrough`, `Superscript`, `Subscript`, `Bulleted list`, `Numbered list`, `Left`, `Center`, `Right`, `Horizontal rule`, `Link` dialog, `Clear` formatting) + **`</> HTML` Source Mode** (`#toggleSourceBtn`) switching seamlessly between `.compose-wysiwyg` and `.compose-source` while updating live `CHARS` and `WORDS` counters.
   - **Interactive Tags Strip (`.tags-bar`):** Lists custom tags (with inline `✎` quick-edit buttons), `{1-100}` numeric range tag, and all 63 built-in catalog tags. Hovering any chip reveals the floating dark `#tagPreviewCard` (category, key, description, example); clicking inserts the token at the exact caret position in either WYSIWYG or HTML source mode.

![Compose Raw HTML Source Mode & Floating Tag Hover Preview Card](./docs/screenshots/06_relay_html_source_and_tag_hover.png)

5. **Bottom Shoot Action Bar & `SHOOT SETTINGS` Popover (`.relay-action-bar`):**
   - **Left Telemetry:** Live `#actionStatusChip` (`Waiting for tabs...`, `N tab(s) pending login...`, `Ready · N online`, or `Shooting (X/Y)...`), `UPDATED Just now`, `LIMIT 60000`, and `SENT TODAY: 67 / 60000`.
   - **Right Controls:** `Abort` button (`#abortShootBtn`, visible during active shoots), `⚙` Shoot Settings trigger (`#settingsGearBtn`), and animated **`SHOOT`** button (`#sendButton` with progress fill, spinner, checkmark state, unallocated-tab confirmation check, and duplicate-account warning toasts).
   - **`SHOOT SETTINGS` Popover (`#setting-model`):**
     - **Timing (Delay per Message):** Independent range sliders (`1s`–`30s`) for **Gmail** (default `3s`), **Yahoo** (default `5s`), and **Outlook** (default `5s`).
     - **Layout Switcher:** `Two cols` (`two-col`), `One col` (`one-col`), or `Reversed` (`reversed` — swaps Compose to left and Online Tabs to right).
     - **Behaviour:** `Force Start (include blocked / ignore limit)` override checkbox.

![Shoot Settings Popover Open on /V3/](./docs/screenshots/07_relay_shoot_settings_popover.png)

---

### 4.3 Relay Workspace Modals, Popovers & Embedded Blasters

#### 1. Accounts & Per-Account Proxy Manager (`#accountsDialog`)
Allows adding individual accounts (Email, Password, Recovery Email, Base32 2FA Secret, Provider `Gmail`/`Outlook`/`Yahoo`, Proxy string + live **`Test IP`** probe via `/api/proxies/test`) or **Bulk Importing** space/tab/comma/semicolon-delimited credential lines with an optional fallback proxy. Below, the accounts table displays redacted proxy URIs, verified outbound IPs with ping latency in ms, and per-account **`Launch`** / **`Stop`** / **`Check IP`** / **`Delete`** controls.

![Accounts & Per-Account Proxy Manager Modal](./docs/screenshots/08_relay_accounts_proxy_modal.png)

#### 2. Manage Recipient Data (`#dataDialog`)
Uploads newline/comma/semicolon-separated target email lists (`addData`), deduplicates case-insensitively against existing server records, previews the loaded pool (`#loadedData`), and provides **Clear All Server Data** (`deleteData`) which resets both `dataList` and `dataCursor`.

![Manage Recipient Data Modal](./docs/screenshots/09_relay_recipient_data_modal.png)

#### 3. Test Shoot Configuration (`#testDialog`)
Manages dedicated QA/seed addresses (`qa.lead@internal.example`, `audit.preview@internal.example`) used when clicking **TEST** (`#fireTestShootBtn`), **Send Test Now** (`#fireTestFromModalBtn`), or pressing **`Ctrl+Shift+T`** (`Cmd+Shift+T` on macOS). Test shoots evaluate all spintax, Faker tags, custom tags, and PDF/image attachments through the first online sender tab with a fast `300ms` stagger.

![Test Shoot Recipients Modal](./docs/screenshots/10_relay_test_shoot_modal.png)

#### 4. AI Email Assistant (`#aiDialog`)
Generates transactional HTML templates pre-wired with `{spintax|variants}` and `{tags}` (`{company}`, `{name}`, `{refno}`, `{productname}`, `{qty}`, `{grandtotal}`). Uses an external OpenAI-compatible Chat Completions endpoint when `OPENAI_API_KEY` is set in the environment, and automatically falls back to a built-in local HTML/spintax preset generator when offline. Output HTML is sanitized client-side via `DOMParser` (stripping `<script>`, `<iframe>`, `<object>`, `<embed>`, `on*` handlers, and `javascript:` URIs) before previewing and applying to Compose.

![AI Email Assistant Modal with Generated Spintax/Tag Preview](./docs/screenshots/11_relay_ai_assistant_modal.png)

#### 5. Attach Files to Shoot (`#attachDialog`)
Uploads arbitrary files via `FileReader` Base64 encoding to `POST /api/files/upload` (stored on disk in `.data/uploads/`) and binds checked files (`selectedFiles`) to outgoing Relay shoots alongside any auto-converted HTML→PDF/Image attachment.

![Attach Files to Shoot Modal](./docs/screenshots/12_relay_attach_files_modal.png)

#### 6. Admin Messages (`#chatDialog`)
Provides an operator message board (`GET/POST /V3/controller/messagesApi.php`). Opening the drawer marks unread messages as read (`action: 'markRead'`), while posting a new note persists to `RelayStore` and broadcasts `CHAT_UPDATED` over WebSocket to all connected dashboards.

![Admin Messages Operator Chat Modal](./docs/screenshots/13_relay_admin_messages_modal.png)

#### 7. Download Extension & Chrome Unpacked Installation Guide (`#downloadExtDialog`)
Clicking **Download Extension** or **EXTENSION** triggers an immediate download of `bin4ry-relay-extension.zip` (built dynamically in-memory from `./extension/` by `extensionPacker.js`) and opens a 5-step visual walkthrough for loading unpacked extensions at `chrome://extensions` with a one-click **Copy URL** button.

![Download Extension & 5-Step Chrome Installation Guide Modal](./docs/screenshots/14_relay_download_extension_modal.png)

#### 8. GMASS-2 / GMASS-4 Navigation Popover & Embedded Workspace Modal (`#gmass4Popover` & `#gmassModal`)
Clicking **GMASS-2** or **GMASS-4** in the top navigation opens a native HTML Popover offering **Pop-up here** (which mounts `/gmass2?embed=1` or `/gmass4?embed=1` inside an iframe modal `#gmassModal` with its duplicate top nav hidden, without leaving `/V3/`!) or **New tab full page**, plus a persistent **Remember my choice** checkbox (`localStorage['gmass2_pref']` / `localStorage['gmass4_pref']`).

![GMASS-4 Quick Launch Popover on /V3/](./docs/screenshots/15a_relay_gmass_nav_popover.png)

![Embedded GMASS-4 Blaster Modal Inside /V3/](./docs/screenshots/15b_relay_gmass_embedded_modal.png)

---

### 4.4 Custom Tag Manager, Spintax Playground & 63-Tag Catalog (`/V3/tags/`)

Implemented in [`public/tags.html`](./public/tags.html), [`public/js/tags.js`](./public/js/tags.js), and [`src/core/tagEngine.js`](./src/core/tagEngine.js).

1. **Header Telemetry & Live Spintax Playground:**
   - Displays live counts of **Custom Tags**, total **Values**, and the **63 Predefined Catalog** tags.
   - **Live Spintax & Tag Playground (`#spintaxPlayground`):** Evaluates nested `{Hello|Hi} {name}` spintax, `{min-max}` numeric ranges, custom tags, and all 63 catalog tags in real time on every keystroke or via **Evaluate Spintax**.

![Custom Tag Manager — Light Mode & Live Spintax Playground](./docs/screenshots/16_tags_manager_light.png)

2. **DFS Circular Dependency Detection & Complete 63-Tag Catalog:**
   - `tags.js` runs a Depth-First Search (`findCycles()`) across custom tag value references (`{tagA}` → `{tagB}` → `{tagA}`). Whenever a cycle exists, a prominent red **`⚠️ Circular Dependency Detected`** alert banner (`#circularAlert`) displays the exact loop path and highlights offending cards with `.tag-card--error`.
   - Below Custom Tags, all **63 Predefined Catalog Tags** are browsable across **12 Category Filter Pills** (`ALL (63)`, `IDENTITY (8)`, `TONE (2)`, `BUSINESS (4)`, `COMMERCE (7)`, `PRICING (9)`, `PAYMENT (4)`, `DATES (13)`, `SHIPPING (3)`, `SUPPORT (3)`, `LOCATION (5)`, `TECH (3)`, `RANDOM (2)`). Clicking any catalog card inserts that tag directly into the playground.

![Circular Dependency Alert, Highlighted Tag Loop & Full 63-Tag Predefined Catalog](./docs/screenshots/16b_tags_catalog_and_cycle_alert.png)

3. **Custom Tag Cards, Type Cycling & Edit Modal (`#editTagDialog`):**
   - Each custom tag supports 3 resolution modes—**Random** (uniform random pick per email), **Sequential** (round-robin counter across dispatches), and **Static** (first value)—which can be cycled with one click on the card badge or edited via the **Edit Tag** modal (supporting safe tag renaming, type changes, inline `+` value addition, and individual `×` value chip removal).

![Custom Tag Manager — Dark Mode with Edit Tag Modal](./docs/screenshots/17_tags_manager_dark_edit_modal.png)

---

### 4.5 Files & Headless HTML → PDF / Image Converter Lab (`/V3/files/`)

Implemented in [`public/files.html`](./public/files.html), [`public/js/files.js`](./public/js/files.js), and [`src/core/pdfConverter.js`](./src/core/pdfConverter.js).

- **Left Column — Template & Attachment Files:** Upload, inspect file size & MIME type, download (`/api/files/:id/download`), or delete static attachments shared across Relay and GMASS campaigns.
- **Right Column — HTML → PDF / PNG Preview Generation Lab:** Select output format (`PDF (A4)`, `PNG`, `JPEG`, `WEBP`), output filename, optional diagonal watermark text (e.g., `CONFIDENTIAL`), and raw HTML source. Clicking **Convert & Preview** renders the document locally via headless Playwright (`POST /api/files/convert`) and embeds an interactive `<iframe>` (for PDFs) or `<img>` (for PNG/JPEG/WEBP) preview with a direct download button.

![Files & Local HTML-to-PDF/PNG Watermarked Conversion Lab](./docs/screenshots/18_files_converter_page.png)

---

### 4.6 GMASS-2 & GMASS-4 Multi-Account Blasters (`/gmass2` & `/gmass4`)

Implemented in [`public/gmass.html`](./public/gmass.html), [`public/js/gmass.js`](./public/js/gmass.js), and `/api/gmass/*` in [`src/server/app.js`](./src/server/app.js).

- **GMASS-2 (`/gmass2`, "Script · Bin4ry Relay")** and **GMASS-4 (`/gmass4`, "GMASS-4 (Fastest Blaster)")** provide a streamlined 3-column round-robin multi-account campaign blaster:
  1. **Top Control Bar:** Live campaign status pill (`Idle` / `Sending` / `Paused` / `Resumed` / `Stopped` / `Completed`), `STATE [N] · <selected domains>` badge, mutually-exclusive `HTML → PDF` vs `HTML only` checkboxes, inter-message `Delay` (ms), `Watermark`, `Filename` (supports `{tags}`), `From` display name, **Select Domains**, and **Attachment** selector.
  2. **Column 1 (`EMAILS`):** Multi-line target recipient input with live recipient counter.
  3. **Column 2 (`SUBJECT / MESSAGE / PDF HTML`):** Subject line, HTML/spintax message body, and dedicated **PDF HTML (Optional)** template (allowing the email body to be a short note while dynamically rendering a rich personalized HTML invoice into a PDF attachment per recipient!).
  4. **Column 3 (`SENT`):** Real-time WebSocket dispatch log (`GMASS_PROGRESS`) showing `recipient · status (sender)` with a **Show Failed** toggle filter.
  5. **Footer Action Bar:** **Blast**, **Pause** (clears scheduled GMASS timers & broadcasts `ABORT_DISPATCH`), **Resume**, and **Stop**.

![GMASS-2 Three-Column Multi-Account Blaster Workspace](./docs/screenshots/19_gmass2_page.png)

![GMASS-4 Fastest Blaster Workspace with Custom PDF HTML](./docs/screenshots/20a_gmass4_page.png)

- **Select Sender Domains Modal (`#domainsDialog`):** Dynamically extracts unique `@domain` suffixes from authenticated online tabs (e.g., `gmail.com`, `outlook.com`, `yahoo.com`) so campaigns can be restricted to specific sender providers, while surfacing a yellow notice if additional tabs are still in `Login Pending` stage.
- **PDF / HTML Live Preview Modal (`#gmPreviewDialog`):** Renders the `PDF HTML` source inside a sandboxed `srcdoc` preview iframe while simultaneously verifying full Playwright PDF conversion and reporting the exact rendered PDF byte size.

![GMASS Select Sender Domains Modal with Login-Stage Notice](./docs/screenshots/20b_gmass_domains_modal.png)

![GMASS Live PDF / HTML Renderer Preview Modal](./docs/screenshots/20c_gmass_pdf_preview_modal.png)

---

### 4.7 Chrome Manifest V3 Extension Popup, SMS Pool, Settings & Webmail Sidebar

Implemented in [`extension/popup/popup.html`](./extension/popup/popup.html), [`extension/popup/popup.js`](./extension/popup/popup.js), [`extension/popup/popup.css`](./extension/popup/popup.css), [`extension/content/gmail-driver.js`](./extension/content/gmail-driver.js), and [`src/server/app.js`](./src/server/app.js).

#### 1. Standalone Extension Window (`Control Browser - BIN4RY`)
Clicking the extension toolbar icon triggers `chrome.action.onClicked` in `service-worker.js`, opening (or focusing) an independent `780x680` OS popup window (`popup/popup.html`) so it never auto-closes when interacting with browser tabs:
- **Header:** Brand title, live WebSocket connection chip (`Active` / `Standby`), and `↗` pop-out button.
- **`OPEN TABS` Launcher Card:** Select tab count (`1, 3, 4, 5, 7, 9, 15`), adjust **H%** (`10%–100%` screen width) and **V%** (`10%–100%` screen height) sliders, pick provider (`Gmail`, `Outlook`, `Yahoo`), and click **Open** to spawn diagonally staggered or tiled browser windows.
- **`SESSION` Card:** **Open Existing** (re-scans open webmail/login tabs) and **Reorder Tabs** (sorts open mail windows alphabetically by email and tiles/staggers them cleanly below the OS menu bar).
- **`GMAIL IDS` Live Credential Editor:** Caret-preserving `contenteditable` box that color-codes tokens in real time as you type or paste from Excel/Google Sheets:
  - **Blue bold (`.gid-email`):** Account email
  - **Green (`.gid-password`):** Password
  - **Purple (`.gid-recovery`):** Recovery email
  - **Amber (`.gid-2fa`):** Base32 2FA / TOTP secret
  - **Cyan bold (`.gid-proxy`):** Per-account proxy (`socks5://...`, `http://...`, `host:port:user:pass`)
  - **Inline Error Badges (`.error-tag`):** Automatically annotates accounts that hit login challenges (`Captcha` in amber `.gid-err-action`, `Wrong password` in red `.gid-err-fatal`).
  - Includes a live tab-vs-ID match indicator (`4/4 tabs match`), a **Gap between tabs** slider (`3.0s–10.0s`), **Login** (extension-managed sequential login queue), **Isolated Proxy** (delegates `LAUNCH_ISOLATED_ACCOUNTS` over WebSocket to `BrowserManager` on the Node controller for true per-profile SOCKS5 isolation!), `⚙` **Automation Settings**, and a standalone browser proxy bar (`chrome.proxy.settings`).
- **Right-Hand `OPEN TABS` Live List:** Shows provider badge (`M`, `O`, `Y`), email/title, per-tab **Focus (`↗`)**, **Maximize (`⤢`)**, **Reload (`↻`)**, and **Close (`✕`)** buttons, plus batch **Logout All** (sweeps cookies across Google/Microsoft/Yahoo domains and redirects tabs to sign-in) and **Close All**.

![Extension Standalone Window — Control Browser - BIN4RY](./docs/screenshots/21_clean_extension_popup_main.png)

#### 2. Phone Verification SMS Pool Panel (`#verifBody`)
Manages `phone|url` SMS OTP endpoints (`+15125550142|https://sms-gateway.example/api/otp/0142`) with live counters (`TOTAL`, `AVAIL`, `OCCUP`, `VERIF`, `ERRORS`), **Sync**, **Pull**, **Reset Errors**, **Clear**, and a real-time occupation table showing which email claimed each phone number.

![Extension Popup — Phone Verification SMS Pool Panel](./docs/screenshots/22_extension_popup_verification_panel.png)

#### 3. Extension Automation Settings Dialog (`#automationSettingsDialog`)
Configures **Captcha** behavior (`Notify on Captcha`, `Close Tab on Captcha`, `Captcha Timeout (sec)`), **Debugging** (`Disable Tab Close on Error`), **Human-like Typing** (`Slow` / `Normal` / `Fast` / `Instant (CDP InsertText)` + `Randomize Typing Jitter`), **2-Step Verification** (`Max TOTP Retries`), and **Controller WebSocket URL** (`ws://127.0.0.1:8080`).

![Extension Popup — Automation Settings Modal Dialog](./docs/screenshots/23_extension_popup_settings_dialog.png)

#### 4. Injected Floating Webmail Relay Sidebar (`#ns-relay-sidebar`)
Mounted automatically in the bottom-left corner of **Gmail**, **Outlook**, and **Yahoo Mail** once inbox readiness is confirmed. Displays a green status dot + deterministic 6-hex account hash (`ID · d314c9`), persists its collapsed/expanded state in `sessionStorage['ns_sidebar_collapsed']`, and allows standalone ad-hoc single-tab shooting (`RECIPIENTS`, `SUBJECT`, `MESSAGE`, `Start` / `Stop`) even without opening the main dashboard.

![Injected Floating Webmail Relay Sidebar (#ns-relay-sidebar) Expanded Inside Inbox](./docs/screenshots/24_webmail_floating_sidebar.png)

#### 5. Isolated Browser Session Bootstrap Handoff (`/rpa-bootstrap`)
When `BrowserManager.launchAccount()` opens a fresh Chromium profile, it navigates first to `http://127.0.0.1:<port>/rpa-bootstrap?rpa_account=...&rpa_email=...&rpa_ws=...&next=<providerLoginUrl>`. `login-driver.js` intercepts `/rpa-bootstrap`, hands the `rpa_*` parameters to `service-worker.js` via `BOOTSTRAP_RPA`, waits for the WebSocket `REGISTER_SUCCESS` credential handshake, and triggers `window.location.replace(target)`—ensuring `rpa_*` query parameters never leak in `Referer` headers or URL bars to Google, Microsoft, or Yahoo.

![Isolated Browser Bootstrap Handoff Screen (/rpa-bootstrap)](./docs/screenshots/25_rpa_bootstrap_handoff.png)

---


## 5. Backend Controller Engineering (`server.js` & `src/server/`)

### 5.1 HTTP Server, Body Parsers & Complete Endpoint Catalog (`app.js`)

[`server.js`](./server.js) reads `PORT` (default `8080`), `HOST` (default `127.0.0.1`), and `HEADLESS` (`'1'` → `true`), invokes `createServer({ port, headless })` from [`src/server/app.js`](./src/server/app.js), and binds `SIGINT`/`SIGTERM` handlers for clean shutdown of HTTP sockets, WebSocket clients, active dispatch timers, and Playwright browser contexts.

#### Custom Zero-Dependency Request Parsing (`src/server/app.js`)
- **`readRequestBody(req, maxBytes = 10 * 1024 * 1024)`:** Streams raw request chunks into a single `Buffer` with a hard 10 MB payload cap (`413 Payload Too Large` protection).
- **`parseMultipartFormData(rawBuf, boundary)`:** RFC 2046 multipart boundary parser extracting file uploads (`{ filename, contentType, buffer, size, base64 }`) alongside UTF-8 text form fields without `multer` or `busboy`.
- **`parseBodyParams(req)`:** Unified body decoder handling `multipart/form-data`, `application/json`, `application/x-www-form-urlencoded`, and automatic JSON-then-querystring fallback for legacy `fetch` callers that omit `Content-Type`.
- **`parseCookies(req)` & `getAuthSession(req)`:** Accepts either modern `relay_sid` or legacy PHP `PHPSESSID` session cookies (`HttpOnly; Path=/; SameSite=Lax`).

#### Page, Static, Bootstrap & Auth Routes

| Method | Path | Auth | Behavior & Response |
| :--- | :--- | :--- | :--- |
| `GET`/`HEAD` | `/` | Optional | `302` redirect to `/V3/` when authenticated, otherwise `/Login.php`. |
| `GET` | `/Login.php` | Public | Serves [`public/login.html`](./public/login.html) (or `302` → `/V3/` if already signed in). |
| `POST` | `/Login.php` | Public | Validates `usr`/`username`, `pas`/`password`, `csrf_token`/`csrfToken`, `vt_id`, `vt_fp`, and `force_evict`/`evict_oldest`. Returns `200 { status: 'limit', action_required: 'limit_reached', limit, activeDevices }` when concurrent device cap is hit, `401 { status: 'error', error, csrfToken }` on bad credentials/CSRF, or `200 { status: 'ok', redirect: '/V3/', username, evicted }` with `Set-Cookie` for both `relay_sid` and `PHPSESSID`. |
| `GET` | `/api/auth/csrf` | Public | Generates and returns a single-use 24-byte hex CSRF token (`{ ok: true, csrfToken }`). |
| `GET` | `/logout`, `/Logout.php` | Optional | Destroys active session in `store`, closes matching `/ws/dashboard` sockets via `wsHub.closeDashboardSessions(sid)`, clears `relay_sid` and `PHPSESSID` (`Max-Age=0`), and redirects `302` → `/Login.php`. |
| `GET` | `/V3/vt/vt.js` | Public | Serves lightweight visitor telemetry JS setting `window.__VT_READY = true` and posting browser canvas/screen/timezone fingerprint to `/V3/vt/c`. |
| `POST` | `/V3/vt/c` | Public | Appends visitor telemetry event to `store` (`vtEvents`, capped at 200 entries). |
| `GET` | `/rpa-bootstrap` | Public | Serves an isolated HTML handoff screen (`?rpa_account=...&rpa_email=...&rpa_ws=...&next=<url>`). Waits for `login-driver.js` to dispatch the `rpa-bootstrapped` DOM event (with a `900ms` fallback timer) before calling `window.location.replace(next)`, stripping sensitive `rpa_*` query parameters prior to navigating to Google/Microsoft/Yahoo. |
| `GET` | `/V3`, `/V3/` | Session | Serves [`public/index.html`](./public/index.html) (Primary Relay Control Workspace). |
| `GET` | `/V3/tags`, `/V3/tags/` | Session | Serves [`public/tags.html`](./public/tags.html) (Custom Tag Manager & Spintax Playground). |
| `GET` | `/V3/files`, `/V3/files/` | Session | Serves [`public/files.html`](./public/files.html) (Uploaded Files & HTML → PDF/Image Converter Lab). |
| `GET` | `/gmass2`, `/gmass4` | Session | Serves [`public/gmass.html`](./public/gmass.html) (GMASS-2 & GMASS-4 Multi-Account Round-Robin Blaster). |
| `GET` | `/api/download-extension`, `/download-extension`, `/download/extension.zip`, `/downloads/bin4ry-relay-extension.zip` | Public | Dynamically packs `./extension/` into `bin4ry-relay-extension.zip` (`application/zip`) via `buildExtensionZip()`. |
| `GET` | `/css/*`, `/js/*`, `/assets/*`, `/downloads/*` | Public | Path-traversal-guarded static asset server with MIME lookup. |

#### Legacy PHP Controller & Native `Relay-EXT` Compatibility Routes

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET`/`POST` | `/V3/controller/heartbeat.php` | Session keepalive returning `{ ok: true, valid: Boolean, username, ts }`. |
| `GET` | `/V3/controller/updatesApi.php` | Release changelog feed (`version: '4.1.0-selfhosted'` + feature notes). |
| `GET`/`POST` | `/V3/controller/messagesApi.php` | Operator/admin message center (`GET` lists messages + `unreadCount`; `POST` `{ action: 'markRead' }` or `{ text }` broadcasts `CHAT_UPDATED`). |
| `POST` | `/V3/controller/ai/aiPromptsApi.php` | Calls `${OPENAI_BASE_URL \|\| 'https://api.openai.com/v1'}/chat/completions` (`OPENAI_MODEL \|\| 'gpt-4o-mini'`) when `OPENAI_API_KEY` is set; otherwise synthesizes an offline spintax + `{tag}` transactional HTML template (`source: 'local-preset'`). |
| `GET`/`POST`/`DELETE` | `/V3/tags/tags.php` | Legacy custom tag CRUD + 63-entry `predefined` catalog; broadcasts `TAGS_UPDATED` on mutation. |
| `GET`/`POST` | `/V3/relay.php` | Native `Relay-EXT` v4.0.3 handshake returning `{ success: true, status: 'active', wsGateway, tags, version: '4.0.3' }`. |
| `GET`/`POST` | `/V3/signal_V6.php` | Native HTTP fallback for updating tab folder counts (`tabId`, `inbox`, `draft`, `sent`, `spam`) and broadcasting `TAB_UPDATED`. |
| `GET`/`POST` | `/extension/index.php` | Native license check returning `{ success: true, status: 'active', license: 'valid', expires: '2099-12-31' }`. |

#### Unified Mailer Controller (`POST`/`GET /V3/relayCommandApi.php` — All 23 Actions)

| Action (`?action=` or body `action`) | Parameters | Detailed Server Action |
| :--- | :--- | :--- |
| `getDashboard` | — | Returns complete initial state: `username`, `onlineTabs`, `accounts`, `dataCount`, `dataList`, `testEmails`, `shootSettings`, `automationSettings`, `shootQuota`, `attachmentConfig`, `uploadedFiles`, `compose`, `customTags`, `predefinedTags`, `unreadMessages`, `wsClients`. |
| `getShootDetail` | — | Returns `shootSettings`, `shootQuota`, and `onlineTabs`. |
| `saveShootSettings` | `gmail`, `outlook`, `yahoo`, `dailyLimit` | Clamps per-provider pacing delays (`0–3600s`) and updates `dailyLimit`; broadcasts `SETTINGS_UPDATED`. |
| `getData` | — | Returns `{ count, list, raw }` recipient list. |
| `addData` | `emails` / `data`, `append` | Normalizes/deduplicates `@`-valid emails and replaces or appends to `dataList`; broadcasts `DATA_UPDATED`. |
| `deleteData` | — | Clears `dataList` and resets `dataCount: 0` across all `onlineTabs`; broadcasts `DATA_UPDATED`. |
| `allocateData` | — | Evenly slices `dataList` across active `onlineTabs` (`Math.floor(total / n)` + remainder distribution); broadcasts `DATA_ALLOCATED`. |
| `getTestData` / `addTestData` / `deleteTestData` | `email` / `emails` | Lists, adds (multi-line/comma/semicolon bulk supported), or clears seed inbox `testEmails`. |
| `getOnlinetabs` | — | Lists normalized `onlineTabs` with computed `isDup` flags. |
| `refreshTabs` / `pingTabs` / `refreshAllTabs` | — | Broadcasts `PING_TABS` to all connected extension agents so every open webmail/login tab reports live status. |
| `getAttachmentConfig` / `saveAttachmentConfig` | `name`, `format`, `watermark`, `html`, `selectedFiles` | Reads or persists attachment conversion config (`html`, `pdf`, `png`, `jpeg`, `webp`) + selected static upload IDs. |
| `saveCompose` | `senderName`, `subject`, `body`, `isHtml`, `bccMode` | Persists active compose draft in `store`. |
| `getFolders` | `tabKey` | Sends `SCRAPE_FOLDERS` to the target account (or all agents) and returns latest `folders` (`inbox`, `sent`, `spam`, `draft`). |
| `reloadTab` | `tabKey` | **Smart Offline Reopen:** If the linked account has no live Playwright session or WS agent, sets status `'Reopening...'`, queues `accountId` in `pendingShoots`, and calls `browserManager.launchAccount(accountId)` (which auto-fires `attemptShootForTab` upon `AGENT_INBOX_READY`). Otherwise sends `RELOAD_TAB` over WS. |
| `reloadAll` | — | Applies smart reopen to offline account tabs and broadcasts `RELOAD_ALL_TABS` to live agents. |
| `closeTab` / `closeAll` | `tabKey` | Sends `CLOSE_TAB` / `CLOSE_ALL_TABS` to agents, stops managed Playwright contexts if applicable, and removes tab row(s). |
| `pinTab` | `tabKey`, `pinned` | Toggles `pinned` state on tab row and broadcasts `TAB_UPDATED`. |
| `shoot` | `senderName`, `subject`, `body`, `isHtml`, `bccMode`, `forceStart`, `tabKeys` | Executes `dispatchShoot({ isTest: false })` across selected or all active tabs. |
| `testShoot` | `senderName`, `subject`, `body`, `isHtml`, `bccMode`, `testEmails` | Executes `dispatchShoot({ isTest: true })` sending seed `testEmails` via active tabs (`300ms` stagger). |
| `abortShoot` | — | Clears all pending Node `activeShootTimers`, empties `pendingShoots`, broadcasts `ABORT_DISPATCH` to agents, and resets `'Sending...'` tabs to `'Aborted'`. |

#### Modern REST API Endpoints (`/api/*`)

| Endpoint Group | Methods & Routes | Key Capabilities |
| :--- | :--- | :--- |
| **Accounts & Isolated Browser Launch** | `GET/POST /api/accounts`, `GET/PUT/PATCH/DELETE /api/accounts/:id`, `POST /api/accounts/:id/launch`, `POST /api/accounts/:id/stop`, `POST /api/accounts/:id/test-proxy` | Supports single account creation or `{ bulk, defaultProxy }` multi-line credential import via `parseCredentialLines()`; launches/stops Playwright profile + `ProxyBridge`; probes outbound proxy exit IP/country/ISP. |
| **Online Tabs** | `GET/POST/DELETE /api/tabs`, `GET/PUT/PATCH/DELETE /api/tabs/:key`, `POST /api/tabs/:key/reload` | `GET /api/tabs?refresh=1` triggers `PING_TABS`; batch `POST /api/tabs` with `{ tabs, snapshot: true }` deduplicates `tab_<tabId>` keys and prunes stale (>60s) or closed tabs. |
| **Tags & Proxies** | `GET/POST /api/tags`, `GET/PUT/PATCH/DELETE /api/tags/:name`, `POST /api/proxies/test` | REST CRUD for custom tags and standalone syntax + live IP verification for any proxy string. |
| **Files & Local Converter** | `POST /api/convert`, `POST /api/files/convert`, `GET/POST /api/files`, `POST /api/files/upload`, `GET/DELETE /api/files/:id`, `GET /api/files/:id/download` | Headless Playwright HTML → PDF/PNG/JPEG/WEBP conversion (`base64` + byte size) and `.data/uploads/` binary file repository (`multipart/form-data` or JSON base64). |
| **Settings, Shoot & Verification Pool** | `GET/POST/PUT/PATCH /api/settings`, `GET/POST/DELETE /api/shoot`, `POST /api/shoot/abort`, `GET /api/verification`, `POST /api/verification/{sync,clear,reset-errors}` | Unified settings sync, REST campaign trigger/abort, and SMS verification pool management. |
| **GMASS-2 / GMASS-4 Blaster** | `GET /api/gmass`, `POST /api/gmass/config`, `POST /api/gmass/send`, `POST /api/gmass/pause`, `POST /api/gmass/resume`, `POST /api/gmass/stop` | Domain-filtered (`selectedDomains`) round-robin multi-tab dispatcher (`tabs[i % tabs.length]`) with optional per-recipient `pdfHtml` → PDF attachment rendering, configurable `staggerMs`, and live pause/resume/stop queue state. |

---

### 5.2 Persistent State Store, Auth & Data Allocation (`store.js`)

[`src/server/store.js`](./src/server/store.js) implements `RelayStore`, persisting all controller state to `.data/state.json` via crash-safe atomic rename writes (`.data/state.json.<pid>.<timestamp>.tmp` → `fs.renameSync`).

- **Default Provisioned Operator Accounts:**
  1. `NEWSHOOTER_USER` / `NEWSHOOTER_PASS` (defaults to `admfib7H` / `d9tQGJdZ77`, `maxConcurrentSessions: 2`).
  2. `akashraj` / `Akash@15` (`maxConcurrentSessions: 5`, automatically verified/repaired on startup so deterministic E2E/operator credentials always work).
- **Cryptographic Password Hashing & CSRF:** Uses `crypto.scryptSync(password, 16_byte_hex_salt, 64)` verified via constant-time `crypto.timingSafeEqual()`, paired with single-use CSRF tokens (`csrfTokens` map, 1-hour TTL).
- **Concurrent Session Limit & Oldest-Session Eviction:** `authenticate()` prunes expired sessions (24h TTL), counts active sessions for `username`, and if `active.length >= maxLimit`:
  - Returns `{ ok: false, code: 'SESSION_LIMIT', limit, activeDevices }` when `forceEvict` is `false`.
  - Sorts sessions by `createdAt` ascending, deletes the oldest `sid`s, and issues a new 24-byte hex `sid` when `forceEvict` is `true`.
- **Tab Key Canonicalization & Smart Duplicate Detection:** `upsertOnlineTab()` normalizes every tab with a numeric `tabId` onto canonical key `tab_<tabId>` and merges cross-channel updates (`POST /api/tabs` vs WebSocket `PONG_TABS`) so the same browser tab is never duplicated. `listOnlineTabs()` computes `isDup: emailCounts[email] > 1` while excluding `'Login Pending'` / `'unauth'` tabs from false duplicate warnings.

---

### 5.3 Zero-Dependency RFC 6455 WebSocket Hub (`wsHub.js`)

[`src/server/wsHub.js`](./src/server/wsHub.js) implements a full binary RFC 6455 WebSocket server directly over Node's HTTP `upgrade` event:
- **Handshake & CSWSH Protection:** Validates `Origin` via `_isOriginAllowed()` (permitting `chrome-extension://*`, matching `Host` headers, and loopback `127.0.0.1` ↔ `localhost` equivalence on the same port). Dashboard upgrades on `/ws/dashboard` require a valid `relay_sid` or `PHPSESSID` session cookie (`HTTP/1.1 401 Unauthorized` otherwise). Computes `Sec-WebSocket-Accept = base64(sha1(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'))`.
- **Binary Framing Engine:** `decodeFrames()` and `encodeFrame()` support 7-bit (`<126`), 16-bit (`126`), and 64-bit (`127`) payload lengths, 4-byte client XOR unmasking, fragmented continuation frame (`0x0`) reassembly, UTF-8 JSON text frames (`0x1`), Close (`0x8`), Ping (`0x9`), and Pong (`0xA`), plus a 25-second keepalive sweep (`_pingTimer`).

#### WebSocket Protocol Matrix

| Direction | Message `type` | Sender → Receiver | Payload & Handler Behavior |
| :--- | :--- | :--- | :--- |
| Inbound | `REGISTER_AGENT` / `HELLO` | Extension → Server | Registers `accountId`, `email`, `provider`, `tabId`; replies with `REGISTER_SUCCESS` (or native `hello_ack`) bundling account password, `totpSecret`, `recoveryEmail`, and `automationSettings`. |
| Inbound | `PING_TABS` / `REFRESH_TABS` | Dashboard/Popup → Server | Relays `PING_TABS` to every connected extension agent. |
| Inbound | `PONG_TABS` / `TAB_UPDATE` / `TABS_UPDATE` / `TABS_STATUS` | Extension → Server | Syncs full tab snapshot (including `Login Pending`, `Ready`, `Captcha Required`, `Error` states), prunes closed tabs, and broadcasts `TABS_SYNCED` to dashboards. |
| Inbound | `HEARTBEAT` | Extension → Server | Updates `lastSeen` & folder counts for multi-tab arrays or single native `Relay-EXT` tabs; replies with `HEARTBEAT_ACK`. |
| Inbound | `AGENT_INBOX_READY` | Extension → Server | Marks tab `'Ready'`, stores initial `folders`, and triggers `onInboxReady(accountId, tabKey)` to fire queued offline-reopen shoots. |
| Inbound | `PROGRESS` / `RECALL` | Native Ext → Server | Tracks live send progress (`sent/total`) or marks `'Recalled'` on native `Relay-EXT` tabs. |
| Inbound | `TASK_STATUS_UPDATE` / `DISPATCH_RESULT` | Extension → Server | Updates tab status (`Sent` / `Error`), increments `shootQuota.sentToday` on `DISPATCH_COMPLETED`, and broadcasts `DISPATCH_EVENT`. |
| Inbound | `VERIFICATION_STATUS` / `AGENT_ALERT` | Extension → Server | Records Captcha, TOTP, wrong-password, or suspended-account alerts (`isBlocked: true` on fatal errors). |
| Inbound | `LAUNCH_ISOLATED_ACCOUNTS` | Popup → Server | Saves parsed accounts to `store`, launches Playwright isolated profiles via `browserManager`, and replies with `LAUNCH_ISOLATED_ACCOUNTS_RESULT`. |
| Inbound | `SMS_POOL_REQUEST` / `VERIFY` / `ERROR` / `RELEASE` | Extension → Server | Claims, marks verified, flags permanent error, or releases phone numbers in `VerificationPool`. |
| Outbound | `DASHBOARD_SYNC`, `TABS_SYNCED`, `TAB_UPDATED`, `TAB_REMOVED`, `DISPATCH_EVENT`, `GMASS_PROGRESS` | Server → Dashboard | Real-time push events updating `/V3/` and `/gmass2` UI tables, counters, and toasts without polling. |
| Outbound | `EXECUTE_DISPATCH`, `ABORT_DISPATCH`, `PING_TABS`, `RELOAD_TAB`, `CLOSE_TAB`, `SCRAPE_FOLDERS` | Server → Extension | Direct RPA commands routed by `accountId` (or broadcast to all agents). |

---

### 5.4 Isolated Chromium Profile Orchestrator (`browserManager.js`)

[`src/server/browserManager.js`](./src/server/browserManager.js) manages per-account Playwright `chromium.launchPersistentContext` instances:
1. **Dedicated Profile Directory:** Creates `.browser_profile/profile_<accountId>` so cookies, IndexedDB, LocalStorage, and service-worker state are strictly isolated per email account.
2. **Per-Account `ProxyBridge` & IP Probe:** If `account.proxy` is configured (and not `direct`), starts an ephemeral local `ProxyBridge`, verifies outbound connectivity via `probeProxyIp()`, and passes `--proxy-server=http://127.0.0.1:<bridgePort>` to Chromium.
3. **Anti-Leak & Extension Launch Flags:**
   - `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` & `--enforce-webrtc-ip-permission-check` (prevents STUN/WebRTC local IP leaks).
   - `--disable-blink-features=AutomationControlled` + `context.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => undefined }))`.
   - `--disable-extensions-except=<extensionDir>` & `--load-extension=<extensionDir>`.
4. **Clean Bootstrap Navigation:** Navigates initial tab to `http://127.0.0.1:<controllerPort>/rpa-bootstrap?...&next=<providerLoginUrl>` and tears down the `ProxyBridge` automatically when the browser context closes.

---

### 5.5 Dynamic On-the-Fly PKZIP Extension Packer (`extensionPacker.js`)

[`src/server/extensionPacker.js`](./src/server/extensionPacker.js) builds standard PKZIP archives (`bin4ry-relay-extension.zip`) in memory using zero external packages:
- Recursively enumerates `./extension/`, tracks maximum `mtimeMs`, and memoizes `{ mtimeKey, buffer }` so repeat downloads are served instantaneously unless an extension source file changed.
- Compresses each file with `zlib.deflateRawSync()` + `zlib.crc32()`, converts timestamps to MS-DOS date/time bitfields, and concatenates 30-byte Local File Headers (`0x04034b50`), 46-byte Central Directory Headers (`0x02014b50`), and the 22-byte End of Central Directory record (`0x06054b50`).

---

## 6. Core Processing Engines & Proxy Tunneling (`src/core/` & `src/proxy/`)

### 6.1 Spintax & 63-Tag Interpolation Engine (`tagEngine.js`)

[`src/core/tagEngine.js`](./src/core/tagEngine.js) (mirrored for standalone offline extension usage in [`extension/lib/tag-processor.js`](./extension/lib/tag-processor.js)) transforms templates through a deterministic 4-stage pipeline:
1. **CSS `<style>` Block Shielding:** Replaces `<style>...</style>` blocks with `__NEWSHOOTER_STYLE_BLOCK_<i>__` tokens so CSS rules (`body { color: #111; }`) are never corrupted, and ignores curly-brace expressions that do not contain `|`.
2. **Multi-Pass Nested Spintax (`resolveSpintax`):** Evaluates innermost `{optA|optB|{optC1|optC2}}` groups up to 12 passes deep before restoring `<style>` blocks.
3. **Custom Tag & Cycle-Safe Recursive Expansion (`resolveCustomTagValue`):** Evaluates user-defined tags in three modes (`random`, `sequential` using monotonic `tagCounters`, and `static`), recursively expanding nested `{tags}` inside custom tag bodies while tracking a `visited` `Set` to break circular loops (`A → B → A`).
4. **Built-in 63-Tag Faker Catalog & Numeric Ranges:** Generates per-recipient cached values (`cache` shared across `senderName`, `subject`, `body`, and `attachmentHtml` so `{orderno}` or `{grandtotal}` matches everywhere in the same email!), plus `{min-max}` integer ranges (e.g. `{100-999}`) and `{random_digit}` / `{digit}`. Invoice math is internally consistent: `qty` (2–4) × `unitprice` = `subtotal`, `tax` = `8%` of `subtotal`, and `grandtotal` = `subtotal + tax` (capped under `\$400`), while `{city}` and `{state}` share a synchronized index (`Austin, TX`, `Seattle, WA`, etc.).

#### Complete 63 Predefined Tag Catalog (`PREDEFINED_TAG_CATALOG`)

| Category | Count | Tags & Generated Output |
| :--- | :---: | :--- |
| **IDENTITY** | 8 | `{email}` (recipient email), `{user}` (local-part before `@`), `{name}` (random full name), `{firstname}`, `{lastname}`, `{salutation}` (`Mr.`/`Ms.`/`Mrs.`/`Dr.`), `{jobtitle}`, `{senderName}` (From display name) |
| **TONE** | 2 | `{greet}` (`Hi`/`Hello`/`Dear`/`Good day`/`Greetings`), `{closing}` (`Best regards`/`Kind regards`/`Sincerely`/`Thank you`/`Warm regards`/`With appreciation`) |
| **BUSINESS** | 4 | `{company}` (10 corporate names), `{department}` (`Billing`/`Customer Support`/`Technical Support`/`Sales`/`Account Management`), `{supportemail}` (`support@<domain>`), `{website}` (`https://<domain>`) |
| **COMMERCE** | 7 | `{orderno}` (10 digits), `{orderid}` (`Order ID`/`Order #`/...), `{refno}` (6-char uppercase alphanum), `{product}` (`Item`/`Product`/`Service`/...), `{productname}`, `{category}`, `{sku}` (`SKU-XXXXXXXX`) |
| **PRICING** | 9 | `{qty}` (`2`–`4`), `{unitprice}` (`` `$84.50` ``), `{subtotal}` (`qty * unitprice`), `{tax}` (`8%` of subtotal), `{amount}` (`` `$250` ``–`` `$400` ``), `{grandtotal}` (`subtotal + tax`), `{total}` (`Grand Total`/...), `{currency}` (`USD`/`EUR`/`GBP`/`CAD`/`AUD`), `{discount}` (`5%`–`30%`) |
| **PAYMENT** | 4 | `{paymethod}` (`Credit Card`/`Debit Card`/`PayPal`/`Bank Transfer`/`Apple Pay`/`Google Pay`), `{cardlast4}` (4 digits), `{transid}` (`TXN-XXXXXXXXXX`), `{accountno}` (`ACC-XXXXXXXX`) |
| **DATES** | 13 | `{plan}` (`Basic`–`Enterprise`), `{memberid}` (`MBR-XXXXXXX`), `{time}` (`period`/`term`/`duration`/`cycle`), `{renewaldate}` (+30d), `{trialends}` (+7d), `{date}` (short locale), `{longdate}` (long locale), `{tomorrow}` (+1d), `{expiry}` (+30d), `{time24}` (`HH:MM`), `{year}` (`YYYY`), `{rtime}` (`24-48 hours`/...), `{resbytime}` (+1d) |
| **SHIPPING** | 3 | `{tracking}` (12-char alphanum), `{carrier}` (`FedEx`/`UPS`/`USPS`/`DHL`/`OnTrac`), `{estdelivery}` (+7d) |
| **SUPPORT** | 3 | `{ticket}` (`TKT-XXXXXXX`), `{caseno}` (`CASE-XXXXXX`), `{phone}` (`+1 (XXX) 555-XXXX`) |
| **LOCATION** | 5 | `{address}` (street), `{city}` (`Austin`/...), `{state}` (`TX`/...), `{country}`, `{zip}` (5 digits) |
| **TECH** | 3 | `{ip}` (`198.51.100.X`), `{uuid}` (`crypto.randomUUID()`), `{url}` (`https://<domain>/portal`) |
| **RANDOM** | 2 | `{random_digit}` (`0`–`9`), `{1-100}` (any `{min-max}` integer range) |

---

### 6.2 Multi-Delimiter Credential Parser & Human Typing Profiles (`credentials.js`)

[`src/core/credentials.js`](./src/core/credentials.js) (mirrored in [`extension/lib/credentials.js`](./extension/lib/credentials.js)) parses pasted bulk account lists from plain text or Excel/Google Sheets:
- **`convertHtmlTableToPlainText(html)`:** Converts pasted `<table><tr><td>` clipboard markup into tab-separated lines while stripping tags and normalizing `&nbsp;`.
- **`parseCredentialLine(line, defaultProxy)`:** Splits tokens across spaces, tabs, commas, or semicolons (`<email> <password> [<recovery_email>] [<totp_secret...>] [proxy:<spec>|<url>]`), auto-detects provider (`gmail`, `outlook` for `outlook|hotmail|live|msn|office365`, `yahoo` for `yahoo|ymail|rocketmail`), extracts inline proxy specifications (`proxy:...` or `socks5://...` / `http://...`), distinguishes recovery emails (containing `@`) from multi-word Base32 TOTP secrets (joining spaces and uppercasing), and generates deterministic account IDs (`acc_<sha1_10hex>`).
- **`classifyLoginSegments(text)` & `classifyErrorStatus(codeOrMessage)`:** Drives real-time popup syntax token badges and maps runtime errors into `gid-err-fatal` (suspended, disabled, wrong password), `gid-err-action` (captcha, SMS required), or `gid-err-retry` (timeout, proxy/network disconnect).
- **Humanized Typing Profiles (`TYPING_PROFILES` & `computeKeystrokeDelay`):**
  - `slow`: `baseMs: 90`, `jitterMs: 60` (`90ms + random(0..60ms)` per char)
  - `normal`: `baseMs: 40`, `jitterMs: 30`
  - `fast`: `baseMs: 15`, `jitterMs: 15`
  - `instant`: `baseMs: 0`, `jitterMs: 0` (uses single-shot CDP `Input.insertText`)

---

### 6.3 RFC 6238 TOTP Two-Factor Engine (`totp.js`)

[`src/core/totp.js`](./src/core/totp.js) (and WebCrypto-based [`extension/lib/totp.js`](./extension/lib/totp.js)) implements standard Authenticator 6-digit codes without third-party OTP libraries:
1. Extracts `?secret=...` if given a full `otpauth://totp/...` URI; strips whitespace/hyphens and decodes RFC 4648 Base32 (`A–Z`, `2–7`).
2. Computes the 8-byte big-endian time-step counter $\lfloor \text{timestamp}_{\text{ms}} / 1000 / 30 \rfloor$.
3. Computes `HMAC-SHA1(secretBytes, counterBuf)` and applies RFC 4226 dynamic truncation (`offset = digest[19] & 0x0f`, 31-bit big-endian integer $\bmod 10^6$, zero-padded to 6 digits).
4. Exposes `getTotpRemainingSeconds()` so `login-driver.js` can wait for the next 30-second window if a TOTP code was already submitted in the current window or has `<3s` remaining before expiry.

---

### 6.4 SMS Phone Verification Pool State Machine (`verificationPool.js`)

[`src/core/verificationPool.js`](./src/core/verificationPool.js) manages shared SMS OTP numbers formatted as `phone|api_url` (or tab/comma/space-delimited):

```mermaid
stateDiagram-v2
    [*] --> available : syncFromString() / add entry
    available --> in_use : getNextAvailable(accountEmail)
    in_use --> verified : markVerified(phone)
    in_use --> permanent_error : markPermanentError(phone, reason)
    in_use --> available : release(phone) / releaseByEmail(email)
    verified --> available : resetByEmail(email)
    permanent_error --> available : resetPermanentErrors()
```

- **Idempotent Claiming:** Calling `getNextAvailable(email)` when `email` already holds an `in_use` number returns that same entry rather than starving the pool.
- **State-Preserving Sync:** `syncFromString(text)` updates URLs and adds new phone lines while preserving existing `in_use`, `verified`, and `permanent_error` states for unchanged phone numbers.

---

### 6.5 Local Headless HTML → PDF / Image Renderer (`pdfConverter.js`)

[`src/core/pdfConverter.js`](./src/core/pdfConverter.js) renders dynamic HTML into binary attachments via a shared headless Playwright Chromium instance:
- **Diagonal Watermark Injection (`injectWatermark`):** Overlays a fixed, pointer-events-none `rotate(-28deg)` watermark (`56px`, `rgba(0,0,0,0.08)`, `z-index: 2147483647`) across the rendered document when configured.
- **Supported Output Formats (`convertHtml`):**
  - `pdf`: A4 page (`printBackground: true`, `16mm` top/bottom & `14mm` left/right margins) → `application/pdf`.
  - `png`: Full-page screenshot (`850×1100` viewport) → `image/png`.
  - `jpeg` / `jpg`: Full-page JPEG (`quality: 90`) → `image/jpeg`.
  - `webp`: Renders PNG into an in-page HTML5 `<canvas>` and exports `canvas.toDataURL('image/webp', 0.9)` → `image/webp`.

---

### 6.6 Proxy Parser & Ephemeral Loopback `ProxyBridge` (`proxyParser.js` & `proxyBridge.js`)

Chromium natively refuses inline `username:password` credentials on SOCKS5 proxies and triggers modal auth prompts on HTTP proxies unless intercepted. [`src/proxy/proxyParser.js`](./src/proxy/proxyParser.js) and [`src/proxy/proxyBridge.js`](./src/proxy/proxyBridge.js) solve this cleanly at the TCP layer:

```mermaid
flowchart LR
    Chromium["Isolated Chromium Profile (--proxy-server=http://127.0.0.1:ephemeralPort)"]
    Bridge["Local ProxyBridge (127.0.0.1:0 - No Local Auth)"]
    S5["Upstream SOCKS5 / SOCKS5h (RFC 1928 + RFC 1929 Auth)"]
    S4["Upstream SOCKS4 / SOCKS4a (0.0.0.1 Remote Hostname)"]
    HP["Upstream HTTP / HTTPS Proxy (TCP or TLS Basic Auth)"]
    Target["Webmail / IP-API Target (mail.google.com:443)"]

    Chromium -->|"HTTP CONNECT / Plain HTTP (clientReq.pause() backpressure)"| Bridge
    Bridge --> S5 & S4 & HP
    S5 & S4 & HP --> Target
```

- **Accepted Proxy Formats (`parseProxy`):** Full URLs (`http://`, `https://`, `socks4://`, `socks4a://`, `socks5://`, `socks5h://`), colon shorthand (`host:port`, `host:port:user:pass` including passwords containing colons), pipe shorthand (`host|port|user|pass`), bracketed IPv6 (`[::1]:1080:user:pass`), and `direct` / `none`. `redactProxy()` masks credentials in logs and UI responses.
- **Backpressure Safety:** Plain HTTP requests immediately invoke `clientReq.pause()` before dialing the async upstream tunnel so POST bodies are never dropped prior to `clientReq.pipe(upstreamSocket)`.
- **Live Proxy Probing (`probeProxyIp`):** Spins up a temporary `ProxyBridge`, requests `http://ip-api.com/json/?fields=status,query,country,isp,message` through the tunnel, measures latency, and returns `{ ok, ip, country, isp, elapsedMs }`.

---

## 7. Chrome Manifest V3 Extension Deep-Dive (`extension/` & `relay-extension-original/`)

### 7.1 Manifest V3 Configuration & Triple-Channel Dashboard Sync

[`extension/manifest.json`](./extension/manifest.json) (`v4.1.0`) declares:
- **Permissions:** `tabs`, `scripting`, `storage`, `webNavigation`, `debugger`, `alarms`, `windows`, `cookies`, `notifications`, `proxy`, `webRequest`, `webRequestAuthProvider`.
- **Standalone Window Action (`default_popup` Omitted Intentionally):** Clicking the extension toolbar icon fires `chrome.action.onClicked` in [`extension/background/service-worker.js`](./extension/background/service-worker.js), opening (or focusing) `popup/popup.html` inside a persistent `780×680` standalone popup window that stays visible across multi-window tiling and tab switches.
- **Triple-Channel Dashboard-to-Extension Discovery:**
  1. **Direct External / DOM Bridge:** `externally_connectable` allows localhost/`127.0.0.1`/`2223.tech`/tunnel dashboards to call `chrome.runtime.sendMessage(extId, { type: 'GET_OPEN_TABS' })` directly, while `login-driver.js` also announces `BIN4RY_EXTENSION_ANNOUNCE` (`window.postMessage`) on controller pages and relays `BIN4RY_PING_EXTENSION` → `BIN4RY_TABS_RESPONSE`.
  2. **WebSocket Real-Time Bus:** `PING_TABS` ↔ `PONG_TABS` + `HEARTBEAT` every 24 seconds.
  3. **HTTP Snapshot Fallback:** `GET /api/tabs?refresh=1` & `POST /api/tabs`.

---

### 7.2 Background Service Worker, CDP Organic Typing & Window Geometry

[`extension/background/service-worker.js`](./extension/background/service-worker.js) (1,690 lines) is the central MV3 orchestrator:

- **MV3 Ephemeral Worker Resilience:** Persists `accountContext`, `tabAccountMap`, `loginQueue`, and `standaloneProxy` in `chrome.storage.session` / `chrome.storage.local` and schedules `chrome.alarms` (`relay_keepalive` every `0.4` minutes = `24s`, plus `relay_login_queue`) so Chromium service-worker suspension never drops active accounts.
- **Chrome DevTools Protocol (`chrome.debugger` 1.3) Trusted Input:**
  - `cdpClick(tabId, x, y)`: Dispatches `Input.dispatchMouseEvent` (`mouseMoved` → `mousePressed` → `mouseReleased`) producing `event.isTrusted === true` clicks required by Google/Microsoft login forms.
  - `cdpTypeOrganic(tabId, text, speedKey, jitter)`: In `'instant'` mode invokes `Input.insertText`. In `'slow'`/`'normal'`/`'fast'` modes dispatches `rawKeyDown` (**without** `text` property so Chromium does not insert characters twice!), followed by `char` (`text: ch`), followed by `keyUp` with randomized per-keystroke delay.
- **Multi-Window Grid Tiling & Staggering (`openTabsGrid` & `REORDER_TABS`):**
  - Reads screen workArea dimensions and popup `H%` (`horizontalPct`, 20–100%) / `V%` (`verticalPct`, 20–100%).
  - **Diagonal Cascade Mode (`tileMode === false`):** Computes `width = round(screenWidth * H%)`, `height = round(screenHeight * V%)`, and offsets each window `i` by `left = baseX + (i * 36)`, `top = max(48, baseY + (i * 36))` (clamped inside screen bounds, keeping `top >= 48px` below macOS/Windows menu bars).
  - **Grid Tile Mode (`tileMode === true`):** Computes `cols = ceil(sqrt(n))`, `rows = ceil(n / cols)` with a minimum `480px` width per tile so webmail compose toolbars remain functional.
  - **Minimized Window Auto-Restore:** Before sending `EXECUTE_DISPATCH` to a tab, checks `chrome.windows.get(winId)` and restores `'minimized'` windows to `'normal'` without resizing user-configured compact (`480×420`) viewports.
- **Standalone Proxy & `onAuthRequired` Handler:** Applies `chrome.proxy.settings.set({ value: { mode: 'fixed_servers', rules: { singleProxy } } })` and answers `HTTP 407` challenges in `chrome.webRequest.onAuthRequired` (`['asyncBlocking']`, capped at 2 attempts per `requestId` to prevent credential-loop lockups). Clearly warns in the popup if an authenticated SOCKS5 proxy is entered in standalone mode (directing the user to `Launch Isolated Proxy (Controller)` where `ProxyBridge` handles SOCKS5 RFC 1929 auth).

---

### 7.3 Content Script Drivers (`login`, `gmail`, `outlook`, `yahoo`, `consent`, `gds`, `support`, `drive`)

| Content Script | Matched Origins | Key Responsibilities & Selectors |
| :--- | :--- | :--- |
| [`dom-utils.js`](./extension/content/dom-utils.js) | All webmail, login, Drive & localhost origins (`document_start`) | Exposes `window.__newshooterDom`: visibility checks, `waitForSelector`, Trusted Types HTML policy (`newshooter-html`) for strict CSP `innerHTML` injection on Gmail/Outlook, `decodeBase64Files` (`DataTransfer` + `File` attachment injection), and the floating `#ns-relay-sidebar` widget. |
| [`login-driver.js`](./extension/content/login-driver.js) | `accounts.google.com`, `login.live.com`, `login.microsoftonline.com`, `login.yahoo.com`, localhost/`2223.tech` | Bridges dashboard `window.postMessage`, intercepts `/rpa-bootstrap`, and runs state-machine login loops:<br>• **Google:** `#identifierId` → `input[name="Passwd"]` → `#totpPin` (waits out same-30s window collisions, retries up to `maxTotpRetries`) → `#knowledge-preregistered-email-response` / `[data-challengetype="12"]` recovery email → `#phoneNumberId` SMS pool claim + 24× `FETCH_SMS_OTP` polling → Captcha detection/notification/timeout/resume.<br>• **Microsoft:** `#i0116` → `#i0118` → `#idTxtBx_SAOTCC_OTC` TOTP → `#idSIButton9` Stay Signed In.<br>• **Yahoo:** `#login-username` → `#login-passwd` → post-login prompt dismissal. |
| [`gmail-driver.js`](./extension/content/gmail-driver.js) | `mail.google.com` | Decouples `announceReady` from compose-button visibility so `480×420` compact windows register immediately; scrapes Inbox/Sent/Drafts/Spam badges; detects *"You have reached a limit for sending mail"*; opens compose via 5-stage small-window fallback (`[gh="cm"]` → `.z0 div[role="button"]` → `[aria-label="Compose"]` → main menu drawer toggle → keyboard shortcut `'c'` / `#compose` hash) **without mutating `document.body.style.zoom`**; fills To/BCC, Subject, TrustedHTML body, `input[type="file"]` attachments, and clicks Send. |
| [`outlook-driver.js`](./extension/content/outlook-driver.js) | `outlook.live.com`, `outlook.office.com`, `outlook.office365.com` | Announces inbox readiness across wide and narrow viewports; scrapes folder counts; opens compose via standard button, icon-only compact button, navigation drawer reveal, or keyboard shortcut `'n'`; populates recipient pills (`Enter` commit), subject, rich HTML body, attachments, and clicks Send. |
| [`yahoo-driver.js`](./extension/content/yahoo-driver.js) | `mail.yahoo.com` | Announces readiness on `[data-test-id="compose-button"]` or folder list; scrapes counts; triggers compose via button, compact header icon, `#mail-app-component` navigation toggle, or `'n'`/`'m'` shortcut; injects HTML + attachments and dispatches. |
| [`accept-consent.js`](./extension/content/accept-consent.js) | `consent.yahoo.com`, `guce.yahoo.com` | Two-step auto-acceptor for Yahoo GDPR/OAuth walls (`#mail-accept-all-2` → `.done-button`, `button[name="agree"]`, `.accept-all`). |
| [`gds-driver.js`](./extension/content/gds-driver.js) | `gds.google.com`, `myaccount.google.com` | Auto-skips Google Device Setup / recovery / passkey interstitials across **18 localized labels** (`Not now`, `Skip`, `Cancel`, `Remind me later`, `Jetzt nicht`, `Überspringen`, `Plus tard`, `Ignorer`, `Ahora no`, `Omitir`, `Agora não`, `Pular`, `後で`, `スキップ`). |
| [`support-driver.js`](./extension/content/support-driver.js) | `support.google.com`, `accounts.google.com` | Detects account disabled/suspended help redirects (`accounts/answer/40695`, *"Your Google Account has been disabled"*) and emits fatal `VERIFICATION_STATUS` (`account_suspended`) so the tab is immediately flagged `isBlocked` on the dashboard. |
| [`drive-driver.js`](./extension/content/drive-driver.js) | `drive.google.com`, `docs.google.com` | Handles `DRIVE_AUTO_SHARE`: opens the Share dialog, switches *"Restricted"* access to *"Anyone with the link"*, extracts the shareable URL (`https://drive.google.com/file/d/...` or `docs.google.com/...`), and clicks Done. |

---

### 7.4 Architectural Comparison: `extension/` vs `relay-extension-original/`

The repository preserves the original commercial reference extension in [`relay-extension-original/`](./relay-extension-original/) (`v4.0.3`, titled `"Tab Manager"`) alongside the clean-room modernized [`extension/`](./extension/) (`v4.1.0`, `"NewShooter Relay Automation"`):

| Dimension | Legacy `relay-extension-original/` (v4.0.3) | Modern `extension/` + Node Controller (v4.1.0) |
| :--- | :--- | :--- |
| **Code Maintainability** | Heavily minified/obfuscated mega-bundles (`srv.js` 395 KB, `outlook_srv.js` 252 KB, `uploadFile.js` 193 KB, `background.js` 122 KB, `manage.js` 107 KB). | Clean, modular, readable ES2022 modules across `background/`, `popup/`, `lib/`, and 9 focused `content/` drivers. |
| **Backend Dependency** | Hardcoded to remote PHP SaaS (`https://2223.tech` + `RELAY_TOKEN` SHA-256 license checks in `license.js`). | 100% self-hosted Node.js controller (`127.0.0.1:8080`) with full backwards compatibility for legacy `Relay-EXT` v4.0.3 clients (`/V3/relay.php`, `/extension/index.php`). |
| **PDF / Image Conversion** | Required an OS-specific external binary installed via Chrome `nativeMessaging` (`bin4ry_pdf_bridge` in `pdfBridgeContent.js` / `pdfBridgePage.js`). | Built directly into Node via headless Playwright (`src/core/pdfConverter.js`), supporting PDF, PNG, JPEG, and WEBP with watermarks out of the box. |
| **Per-Account Proxy Isolation** | Shared single browser profile; could not isolate cookies or authenticate per-tab SOCKS5 proxies cleanly. | Dedicated `.browser_profile/profile_<id>` per account + local `ProxyBridge` translating SOCKS5/4a/HTTP/HTTPS auth + WebRTC UDP leak blocking. |
| **Small-Window Shooting** | Mutated `document.body.style.zoom` and forced window resizes, causing viewport flicker and broken clicks. | Zero CSS zoom mutations and zero forced browser resizes; uses 5-stage compact selector + drawer + keyboard shortcut fallbacks verified at `480×420`. |
| **Google Drive Link Sharing** | Included experimental MAIN-world chunked Drive upload & `driveNativeHost.js` (`script/drive/uploadFile.js`, `attachmentModel.js`, `driveAuthBridge.js`). | Streamlined `drive-driver.js` (`DRIVE_AUTO_SHARE` modal automation) + direct base64 `DataTransfer` file attachments on Gmail/Outlook/Yahoo. |
| **CDP Keystroke Accuracy** | Passed `text` inside `rawKeyDown` alongside `char`, causing duplicate character insertion on certain Chromium builds. | `rawKeyDown` omits `text` and pairs cleanly with `char` + `keyUp`, verified by single-character CDP regression tests. |

---

## 8. Configuration, Operations, Tracing & 42-Test Suite Specification

### Environment Variables & Default Credentials

| Variable / Credential | Default Value | Purpose |
| :--- | :--- | :--- |
| `PORT` | `8080` | HTTP + WebSocket listener port for `server.js`. |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` if exposing over LAN/tunnel). |
| `HEADLESS` | `0` (`false`) | Set `HEADLESS=1` to launch managed account browsers headlessly. |
| `NEWSHOOTER_USER` / `NEWSHOOTER_PASS` | `admfib7H` / `d9tQGJdZ77` | Primary default operator login (`maxConcurrentSessions: 2`). |
| Secondary Built-in Login | `akashraj` / `Akash@15` | Secondary pre-seeded operator login (`maxConcurrentSessions: 5`). |
| `OPENAI_API_KEY` | *(unset — uses offline preset)* | Enables live LLM template generation in `/V3/controller/ai/aiPromptsApi.php`. |
| `OPENAI_BASE_URL` / `OPENAI_MODEL` | `https://api.openai.com/v1` / `gpt-4o-mini` | OpenAI-compatible API endpoint and model override for AI Email Assistant. |

### CLI Commands

```bash
# 1. Start the self-hosted Relay Controller on http://127.0.0.1:8080
npm start

# 2. Regenerate extension PNG icons (16x16, 48x48, 128x128) if branding changes
node extension/create-icons.js

# 3. Run the entire 12-file / 42-test automated suite (Unit + Integration + Live Playwright E2E)
npm test
```

### Forensic Reverse-Engineering Artifacts (`trace_runner.js` & `documents/`)
- [`trace_runner.js`](./trace_runner.js) is the standalone Playwright forensic capture harness originally used to record HTTP calls, WebSocket upgrades, DOM snapshots, and `.webm` session videos from `https://2223.tech/Login.php` and `/V3/`.
- [`documents/`](./documents/) stores those reference artifacts (`network_trace.json`, `websocket_trace.json`, `dom_inspection.json`, `sendButton.raw.js`, `testShoot.raw.js`, `session_recording.webm`) documented in [`workflow_architecture.md`](./workflow_architecture.md).

### Complete Automated Test Suite Specification (`tests/` — 12 Suites, 42 Tests)

All tests use Node's built-in `node:test` runner plus [`tests/helpers/mockProxies.js`](./tests/helpers/mockProxies.js) (which spins up real local RFC 1928/1929 SOCKS5 and HTTP `CONNECT` proxy servers with auth verification and per-proxy connection counters):

| Test File | Test Cases | Coverage Summary |
| :--- | :---: | :--- |
| [`tests/unit.test.js`](./tests/unit.test.js) | 6 | `proxyParser` (URL/shorthand/IPv6/redaction), `ProxyBridge` (authenticated SOCKS5 & HTTP tunneling + bad-auth rejection), `totp` (RFC 6238 test vectors), `credentials` (Excel table paste, segment/error classifiers, typing jitter), `tagEngine` (nested spintax, `<style>` protection, all 63 tags, ranges, circular custom tag guard), `VerificationPool` lifecycle. |
| [`tests/integration.test.js`](./tests/integration.test.js) | 3 | Login auth + concurrent session eviction, tags/data APIs + WS `EXECUTE_DISPATCH` + Playwright HTML → PDF/PNG conversion, offline tab smart reopen (`browserManager` → `AGENT_INBOX_READY` → auto-shoot), and PKZIP `/api/download-extension` integrity. |
| [`tests/native-relay-ext.test.js`](./tests/native-relay-ext.test.js) | 1 | Legacy `Relay-EXT` v4.0.3 `/V3/relay.php`, `/extension/index.php`, `HELLO` → `hello_ack`, single-tab `HEARTBEAT`, `PROGRESS`, `RECALL`, and `/V3/signal_V6.php`. |
| [`tests/tab-sync-dashboard.test.js`](./tests/tab-sync-dashboard.test.js) | 4 | Login-stage (`Login Pending`) tab ingestion, cross-channel deduplication (`POST /api/tabs` + `PONG_TABS`), consolidated refresh UI & `Tabs: N` badge, and live Playwright `chrome.runtime.onMessageExternal` sync. |
| [`tests/small-window-drivers.test.js`](./tests/small-window-drivers.test.js) | 1 | Live Playwright verification of `480×420` compact-viewport compose fallbacks, decoupled `announceReady`, and `#ns-relay-sidebar` parity across Gmail, Outlook, and Yahoo. |
| [`tests/e2e-shooter-window-modes.test.js`](./tests/e2e-shooter-window-modes.test.js) | 3 | End-to-end shooting in both `1280×800` large windows and `480×420` small windows across Gmail, Outlook, and Yahoo confirming zero unwanted browser resizing. |
| [`tests/meeting-bugs-regression.test.js`](./tests/meeting-bugs-regression.test.js) | 8 | Regression locks for `B01`–`B24`: login error differentiation, `Max-Age=0` dual-cookie logout + WS teardown, diagonal `base + i*36` window stagger, compact compose triggers, dynamic tag + attachment `sentToday` increment, `PING_TABS` real-time transition, standalone popup window launch, and login-stage discovery. |
| [`tests/e2e-all-features-api.test.js`](./tests/e2e-all-features-api.test.js) | 4 | Session concurrency & device eviction, dynamic ZIP integrity, full CRUD across `/api/accounts`, `/api/tabs`, `/api/tags`, `/api/files`, `/api/settings`, `/api/shoot`, and WebSocket CSWSH origin security. |
| [`tests/e2e-all-features-webui.test.js`](./tests/e2e-all-features-webui.test.js) | 1 | Comprehensive browser walkthrough of `/V3/tags/`, `/V3/files/`, `/gmass2`, spintax live preview, and light/dark theme persistence. |
| [`tests/e2e-all-features-extension.test.js`](./tests/e2e-all-features-extension.test.js) | 6 | Standalone popup launch via `chrome.action.onClicked`, `#automationSettingsDialog` storage persistence, bulk table paste & error badges, standalone `onAuthRequired` proxy auth, batch Reorder/Reload/Logout/Maximize (`⤢`), and real-time quota chip updates. |
| [`tests/e2e-all-features-drivers.test.js`](./tests/e2e-all-features-drivers.test.js) | 1 *(10 subtests)* | Live Chromium driver subtests: Gmail/Outlook/Yahoo multi-step login + TOTP, wrong-password fatal banner, `support-driver` suspended account detection, `VerificationPool` SMS OTP challenge, `drive-driver` link sharing, `gds-driver` auto-skip, and `accept-consent` on `consent.yahoo.com` & `guce.yahoo.com`. |
| [`tests/e2e.test.js`](./tests/e2e.test.js) | 6 | Full-system E2E suite: Web UI + Dark/Light + Shoot, dual Chromium profiles over two distinct authenticated SOCKS5 proxies verifying cookie/IP/WebRTC isolation + TOTP login, CDP single-char typing + Captcha wait/resume + SMS rotation + cookie logout, GMASS-2 pause/HTML-only, all 7 content drivers, and cross-origin `localhost` vs `127.0.0.1` isolated proxy launch. |

### Architectural & UX Observation Note
- **Extension Popup `[hidden]` Attribute Specificity (`extension/popup/popup.css`):** While [`public/css/theme.css`](./public/css/theme.css) explicitly enforces `[hidden] { display: none !important; }`, [`extension/popup/popup.css`](./extension/popup/popup.css) defines `.verif-body { display: flex; flex-direction: column; gap: 6px; }` without a `[hidden] { display: none !important; }` reset rule. Consequently, Chromium's user-agent `[hidden]` style is overridden by `.verif-body`'s author `display: flex`, keeping the Phone Verification body expanded by default inside `popup.html` at initial render before toggling (captured below in `21_extension_popup_main.png`). Adding `[hidden] { display: none !important; }` to `popup.css` restores default-collapsed toggle parity whenever desired.

![Extension Popup Initial Default Render Showing Expanded .verif-body](./docs/screenshots/21_extension_popup_main.png)
