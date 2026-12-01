# Google Calendar Sidebar (Obsidian Plugin)

Connect Obsidian directly to your Google Calendar using your own Google Cloud OAuth 2.0 credentials—no third-party backend required.

## Features

- **Direct OAuth 2.0 + PKCE**: Uses a temporary local loopback server (`127.0.0.1`) on desktop and stores tokens locally in Obsidian's `data.json`.
- **Sidebar Agenda View**: Displays today's and upcoming events grouped by day, with calendar color accents, a live `NOW` badge for ongoing meetings, and expandable event details.
- **Create & Delete Events Directly**: Add timed or all-day events (with calendar selection, location, attendees, and description) from the sidebar header, per-day `+` buttons, or the **Create event** command, and delete events directly from expanded event cards.
- **Wake-from-Sleep & Manual Reconnect**: Automatically refreshes tokens and events when your computer wakes from sleep or regains network connectivity, with manual **Reconnect** buttons in the sidebar, error banners, settings, and Command Palette.
- **Quick Actions**: Join Google Meet links, open events directly in Google Calendar, or copy an event as Markdown.
- **Multi-Calendar Support**: Fetch your Google Calendar list in settings and toggle which calendars appear in the sidebar.
- **Auto-Refresh**: Configurable background refresh interval.

---

## Privacy & Network Usage

- **Direct Google connections only**: All network requests go directly from Obsidian to Google's official endpoints (`https://accounts.google.com`, `https://oauth2.googleapis.com`, and `https://www.googleapis.com/calendar/v3`). No third-party relay server, analytics, or telemetry is used.
- **Local OAuth loopback server**: During interactive sign-in only, the plugin starts a temporary local HTTP listener on `127.0.0.1` to receive the OAuth 2.0 + PKCE callback and immediately closes it afterward (this is why `isDesktopOnly` is `true`).
- **Local credential storage**: Your OAuth Client ID, Client Secret, and tokens are stored locally in your vault's plugin `data.json` file and are never sent to any party other than Google's OAuth token/revoke endpoints.
- **No vault note access**: The plugin does not read, index, or upload your Obsidian notes.

---

## Setup Guide

### Part 1: Google Cloud Console Setup

Because this plugin connects directly from your desktop to Google's API without a shared third-party server, you need your own free Google Cloud OAuth 2.0 credentials. (See [docs/google-cloud-setup.md](docs/google-cloud-setup.md) for a detailed screen-by-screen walkthrough and notes on token lifetimes.)

1. **Create a Project**
   - Go to [Google Cloud Console](https://console.cloud.google.com/).
   - Open the project selector at the top and click **New Project**.
   - Name it (e.g., `Obsidian Google Calendar`) and click **Create**, then select it.

2. **Enable the Google Calendar API**
   - Navigate to **APIs & Services → Library**.
   - Search for **Google Calendar API**, open it, and click **Enable**.

3. **Configure Google Auth Platform (OAuth Consent Screen)**
   - Navigate to **Google Auth platform** (or **APIs & Services → OAuth consent screen**).
   - If not yet configured, click **Get Started**:
     - **App Information**: Enter an App name (e.g., `Obsidian Google Calendar`) and your User support email.
     - **Audience**: Choose **External** (unless you are on a Google Workspace org and want Internal-only).
     - **Contact Information**: Enter your email address.
     - Finish and click **Create**.
   - **Data Access (Scopes)**:
     - Go to **Data Access → Add or remove scopes**.
     - Add `https://www.googleapis.com/auth/calendar.readonly` and `https://www.googleapis.com/auth/calendar.events` and save.
   - **Audience (Test Users)**:
     - While the app is in **Testing** publishing status, only listed test users can sign in.
     - Go to **Audience → Test users → Add users** and add your Google email address.

4. **Create a Desktop OAuth 2.0 Client**
   - Go to **Clients** (or **APIs & Services → Credentials → Create Credentials → OAuth client ID**).
   - Set **Application type** to **Desktop app**.
   - Name it (e.g., `Obsidian Desktop`) and click **Create**.
   - Copy the generated **Client ID** and **Client Secret**.

---

### Part 2: Build the Plugin

Requires [Node.js](https://nodejs.org/) (v18+ recommended).

```bash
npm install
npm run build
```

This type-checks the TypeScript source and bundles `main.js` in the project root.

For active development with file watching:

```bash
npm run dev
```

---

### Part 3: Install into Your Obsidian Vault

#### Option A: Community Plugins or GitHub Releases
1. Install **Google Calendar Sidebar** from Obsidian's **Settings → Community plugins → Browse** (once listed), or download `main.js`, `manifest.json`, and `styles.css` from the latest release at [GitHub Releases](https://github.com/duck28/obsidian-google-calendar/releases).

#### Option B: Manual Build Installation
1. Open your Obsidian vault folder and navigate to `.obsidian/plugins/` (create the `plugins` folder if it does not exist).
2. Create a folder named `google-calendar-sidebar`:
   ```text
   <YourVault>/.obsidian/plugins/google-calendar-sidebar/
   ```
3. Copy these three files from the project root into that folder:
   - `manifest.json`
   - `main.js`
   - `styles.css`
4. In Obsidian, open **Settings → Community plugins**:
   - Turn off Restricted Mode if prompted.
   - Click the **Reload** icon next to Installed plugins (or restart Obsidian).
   - Enable **Google Calendar Sidebar**.

---

### Part 4: Connect Your Google Account

1. In Obsidian, open **Settings → Google Calendar Sidebar**.
2. Paste your **Client ID** and **Client Secret** from Part 1.
3. Click **Connect to Google Calendar**.
4. Your default browser will open Google's sign-in and consent screen:
   - If you see a *"Google hasn't verified this app"* warning (normal for personal apps in Testing mode), click **Continue**.
   - Grant calendar read and event management permissions.
   - Once redirected to `http://127.0.0.1:<port>/callback`, you can close the browser tab and return to Obsidian.
   - *(Upgrading from a read-only version)*: Click **Reconnect** in plugin settings once so Google issues a token with event management permission.
5. *(Optional)* Click **Fetch Calendars** in settings to choose which calendars to display, and adjust **Days ahead**, **Auto-refresh interval**, and **24-hour time format**.
6. Click the **Calendar** icon in Obsidian's left ribbon (or run **Google Calendar Sidebar: Open sidebar** from the Command Palette) to view your agenda.

---

## Troubleshooting

- **`Error 403: access_denied` during login**: Your app is in Testing mode and your Google email is not listed under **Google Auth platform → Audience → Test users**. Add your email there and retry.
- **`redirect_uri_mismatch`**: Make sure your OAuth Client in Google Cloud Console has **Application type = Desktop app** (not Web application), which allows loopback `127.0.0.1` redirects on any ephemeral port.
- **Token expired / invalid_grant**: Click **Disconnect** in plugin settings, then **Connect to Google Calendar** again to issue a fresh refresh token.
