# Naviq

**Naviq** is an independent AI-powered browser automation platform built as a Chrome Extension (Manifest V3). It is designed to let users provide natural-language instructions so an AI agent can autonomously interact with websites, navigate pages, extract information, fill forms, recover from errors, and complete workflows with human approval.

> **Current Status:** Phase 1, Prompt 1.1 — Chrome Extension foundation initialized (React, Vite, Tailwind CSS, Manifest V3).

## Prerequisites

- **Node.js** (v18+ recommended; verified with v24.12.0)
- **npm** (v9+ recommended; verified with v11.6.2)
- **Google Chrome** (or any Chromium-based browser supporting Manifest V3)

## Installation

Install the extension dependencies from the `extension/` directory:

```bash
cd extension
npm install
```

## Development

Run the Vite development server for rapid UI iteration on the popup:

```bash
cd extension
npm run dev
```

> Note: Loading the extension in Chrome requires the compiled `dist/` directory produced by the production build command.

## Production Build

Generate the extension-compatible build in `extension/dist/`:

```bash
cd extension
npm run build
```

This outputs:
- `extension/dist/manifest.json`
- `extension/dist/index.html`
- `extension/dist/background/serviceWorker.js` (unhashed for reliable Manifest V3 registration)
- `extension/dist/assets/` (bundled React & CSS assets)

## Loading the Extension in Chrome

1. Run `npm run build` inside `extension/` to generate `extension/dist/`.
2. Open Google Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** using the toggle in the top-right corner.
4. Click **Load unpacked**.
5. Select the `extension/dist` folder (`d:\naviq\extension\dist`).
6. Pin **Naviq** from the Chrome Extensions toolbar menu and click its icon to open the popup.
# Naviq
