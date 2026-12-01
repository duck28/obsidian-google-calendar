# Google Cloud Setup Guide (Google Auth Platform)

This document explains in detail how to configure Google Cloud for **Google Calendar Sidebar** using the Google Cloud Console's **Google Auth platform** UI.

---

## 1. Create or Select a Google Cloud Project

1. Open [Google Cloud Console](https://console.cloud.google.com/).
2. Click the project selector dropdown in the top navigation bar.
3. Click **New Project**, enter a name (e.g., `Obsidian Google Calendar`), and click **Create**.
4. Make sure the new project is selected in the top bar.

---

## 2. Enable the Google Calendar API

1. Open **APIs & Services → Library** (or go directly to [APIs Library](https://console.cloud.google.com/apis/library)).
2. Search for **Google Calendar API**.
3. Click **Google Calendar API** and then click **Enable**.

You can verify it is enabled under **APIs & Services → Enabled APIs & services** (`calendar-json.googleapis.com`).

---

## 3. Configure Google Auth Platform

Google Cloud organizes OAuth consent and client settings under **Google Auth platform** (`https://console.cloud.google.com/auth/overview`).

### A. Branding (App Information)
- **URL:** **Google Auth platform → Branding**
- **App name:** `Obsidian Google Calendar`
- **User support email:** Your Google email address
- **Developer contact information:** Your Google email address

### B. Audience (User Type & Test Users)
- **URL:** **Google Auth platform → Audience**
- **User type:** `External` (available to any Google account; `Internal` is only for Google Workspace organizations)
- **Publishing status:** `Testing`
  - Keeping the app in **Testing** avoids Google's app verification review process, which is unnecessary for personal use.
  - **Important:** While in Testing mode, **only explicitly listed Test users** can authenticate.
- **Test users:** Add your Google email address under **Test users → Add users**.

### C. Data Access (OAuth Scopes)
- **URL:** **Google Auth platform → Data Access**
- Click **Add or remove scopes** and add:
  - `https://www.googleapis.com/auth/calendar.readonly` — *See and download any calendar you can access using your Google Calendar*
  - `https://www.googleapis.com/auth/calendar.events` — *View and edit events on all your calendars* (required for creating and deleting events directly from Obsidian)
- Click **Update** and **Save**.

---

## 4. Create the Desktop OAuth 2.0 Client

- **URL:** **Google Auth platform → Clients** (`https://console.cloud.google.com/auth/clients`)
1. Click **Create client**.
2. Set **Application type** to **Desktop app**.
   - *Why Desktop app?* Desktop OAuth clients automatically allow loopback redirects to `http://127.0.0.1:<port>/callback` on any ephemeral port, which is how the Obsidian plugin receives the OAuth authorization code locally without needing a static redirect URI or external server.
3. Set **Name** to `Obsidian Desktop` (or any label you prefer).
4. Click **Create**.
5. Copy the **Client ID** and **Client Secret** from the confirmation dialog (you can also view or download the JSON anytime from the **Clients** page).

> **Security note:** Never commit your **Client Secret** or `data.json` (which stores your OAuth tokens) to a public Git repository. `.gitignore` in this repo already excludes `data.json`.

---

## 5. Managing or Revoking Access Later

- **View / rotate client secret:** Go to **Google Auth platform → Clients → Obsidian Desktop**.
- **Revoke plugin access from your Google Account:** Visit [Google Account Permissions](https://myaccount.google.com/permissions) and remove **Obsidian Google Calendar**, or click **Disconnect** inside the Obsidian plugin settings.
- **Refresh token expiry in Testing mode:** For External apps in **Testing** status, Google expires refresh tokens after **7 days**. When that happens, click **Disconnect** and **Connect to Google Calendar** in Obsidian settings to re-authorize, or publish the app to Production if you want long-lived tokens (note: publishing with sensitive scopes shows an "unverified app" warning unless verified, though you can still click *Advanced → Go to app* for personal use).
