# Naviq

**Naviq** is an independent AI-powered browser automation platform built as a Chrome Extension (Manifest V3). It is designed to let users provide natural-language instructions so an AI agent can autonomously interact with websites, navigate pages, extract information, fill forms, recover from errors, and complete workflows with human approval.

> **Current Status:** Phase 1 Complete — Chrome Extension foundation, dark-theme popup UI, stateless Manifest V3 background service worker, and Chrome tab creation integration.

## Project Structure

```text
naviq/
├── extension/
│   ├── public/
│   │   └── manifest.json           # Chrome Extension Manifest V3 configuration
│   ├── src/
│   │   ├── background/
│   │   │   ├── serviceWorker.js    # MV3 background service worker (stateless message router)
│   │   │   └── tabManager.js       # Reusable Chrome tab creation & validation module
│   │   ├── components/
│   │   │   ├── Header.jsx          # Popup header with live status indicator
│   │   │   └── Footer.jsx          # Popup footer with version label
│   │   ├── popup/
│   │   │   ├── Popup.jsx           # Main popup UI and background messaging client
│   │   │   └── popup.css           # Tailwind CSS v4 entry & dark base styles
│   │   ├── shared/
│   │   │   └── messages.js         # Shared message types & { success, data, error } helpers
│   │   ├── assets/
│   │   └── main.jsx                # React entry point
│   ├── index.html                  # Popup HTML entry point
│   ├── package.json
│   └── vite.config.js              # Multi-entry Vite build (popup + unhashed service worker)
├── .gitignore
└── README.md
```

## Architecture Overview

- **Popup UI (`src/popup/Popup.jsx`):** React + Tailwind CSS interface (`380px` wide) managing `ready`, `opening`, `success`, and `error` states. Validates non-empty task instructions and prevents duplicate submissions while a request is in flight.
- **Shared Messaging Contract (`src/shared/messages.js`):** Defines `MESSAGE_TYPES.OPEN_BROWSER_TAB` and standardizes all popup-to-background responses to `{ success, data, error }`.
- **Background Service Worker (`src/background/serviceWorker.js`):** Independent of React and stateless across Chrome MV3 wakeups. Validates incoming runtime messages, handles async Chrome API calls, and returns structured responses.
- **Tab Management (`src/background/tabManager.js`):** Validates `http`/`https` URLs, coalesces concurrent in-flight tab creation calls, and invokes `chrome.tabs.create` without requiring the broad `"tabs"` permission.

## Prerequisites

- **Node.js** (v18+ recommended; verified with v24.12.0)
- **npm** (v9+ recommended; verified with v11.6.2)
- **Google Chrome** (or any Chromium-based browser supporting Manifest V3)

## Installation

Install dependencies inside `extension/`:

```bash
cd extension
npm install
```

## Development & Production Build

Run the Vite development server for rapid popup UI iteration:

```bash
cd extension
npm run dev
```

Run the production build to generate extension-compatible files in `extension/dist/`:

```bash
cd extension
npm run build
```

## Loading the Extension in Chrome

1. Run `npm run build` inside `extension/` to generate `extension/dist/`.
2. Open Google Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select `extension/dist` (`d:\naviq\extension\dist`).
5. Pin **Naviq** from the Extensions toolbar menu and click its icon to open the popup.
6. To inspect background logs, click **service worker** on the Naviq card in `chrome://extensions`.

## Current Capabilities

- Manifest V3 Chrome Extension with zero extra permissions requested.
- Dark-themed React + Tailwind CSS popup UI with live status indicator (`Ready`, `Opening browser`, `Browser opened`, `Failed to open`).
- Task instruction input with empty-input validation and duplicate-click protection.
- Popup-to-background runtime messaging using a consistent `{ success, data, error }` envelope.
- Opening a new Chrome tab (`https://www.google.com`) via `chrome.tabs.create` and returning the created tab ID and URL.

## Features Not Implemented Yet

- AI/LLM integration (Gemini or other models) and autonomous agent loop.
- Content scripts, DOM extraction, and webpage action execution.
- Backend API and MongoDB persistence.
- Settings panel functionality (currently a visual placeholder) and custom extension icons.
