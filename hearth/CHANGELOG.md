# Changelog

## 1.8.1
- Fixes the phone app getting stuck on "Opening Hearth…" when Hearth runs on the phone by itself.
- Ask Hearth: long suggestions no longer push the bottom tabs off a phone's screen

## 1.8.0 — on your phone, and encrypted
- **Make a Home Assistant backup before updating.** Your database is encrypted the first time 1.8 starts, and older versions can't open it afterwards
- **The whole database is now encrypted**, not only logins and receipts. The key is `hearth.key`, which Home Assistant backups include
- **The Hearth phone app can run by itself with no server**, encrypted and offline. It can copy everything from here: set a port on the Configuration tab, then choose **Copy from my Hearth server** in the app
- Backups hold everything and can be restored into an empty Hearth

## 1.7.0 — AI on your phone
- The **Hearth phone app** can download AI models and run them on the phone, offline: Google AI Edge and GGUF (PocketPal) models. Ask Hearth and other AI features use it when Ollama isn't available, or always if you prefer
- **Ask offline** when Hearth can't be reached, with an optional encrypted summary on the phone (off by default)
- Needs the 1.7.0 phone app and a port set on this add-on's Configuration tab. It doesn't work inside the Home Assistant app

## 1.6.0 — apps and installers
- **Desktop apps** for macOS, Windows and Linux with everything included — no Node.js or anything else to install. A setup wizard offers: just this computer, this computer and your phone, a household server that starts with the computer, connecting to another Hearth, Docker, or Home Assistant
- **Phone and tablet app** for iPhone, iPad and Android: connect once by scanning a QR code, then it opens your Hearth straight away; switch between Hearths from the menu
- **Settings → Phones & devices** shows the addresses and QR codes for connecting phones
- `hearth-server` command for running Hearth as a service (systemd, launchd, Windows service), installing it in Docker or Home Assistant, and resetting a forgotten password
- One Docker image (`ghcr.io/shotgn16/hearth`) for Docker and the Home Assistant add-on
- The server is now made of feature modules that can be added or removed — see the customising guide

## 1.5.0 — security
- Encryption at rest (AES-256-GCM) for bank feed access, mailbox passwords, Microsoft sign-in tokens, Home Assistant / ntfy tokens, calendar logins and receipt files; existing data is encrypted automatically on first start. Key kept in `hearth.key` (or `HEARTH_SECRET_KEY`)
- Sign-ins stored only as hashes; 30-day sliding sign-in; changing a password signs out other devices; **Sign out other devices** button
- Backups are downloaded encrypted with a passphrase you choose
- Receipt files open without putting your sign-in in a link, inside a sandbox; only PDFs and pictures open in the browser
- Strict Content Security Policy and other security headers; API responses are never cached; your phone no longer keeps an offline copy of your financial data
- Slows down password guessing; bank setup tokens must use HTTPS
- New **Settings → App settings & security** panel showing what's protected and where you're signed in

## 1.4.0
- All settings now live inside Hearth: **Settings → App settings** (time zone, Home Assistant sensors and sign-in, log detail) and **Settings → Local AI** (Ollama address and models). The add-on's Configuration tab only has the optional network port. Your existing choices are carried over automatically
- Stability: a failure in a background job (bank sync, alerts, sensors) is logged instead of stopping the app, so Hearth no longer crash-loops after importing unusual bank data
- The bank connections screen no longer shows calendar switches by mistake, and explains connecting Synci step by step
- Bank feeds: pending payments without a date, odd amounts and very old dates are handled; the first import no longer runs workflows or large-payment alerts for every historical payment

## 1.3.1
- Bank feeds (SimpleFIN, including Synci for UK banks): history is fetched in 90-day steps as SimpleFIN requires, reaching back up to about 2 years on the first import and stopping when history runs out
- Clearer messages for a used or expired setup token, and the connection is kept if the first import fails so "Sync now" can retry without a new token
- Supports SimpleFIN protocol v2 (bank names and error messages)

## 1.3.0
- Outlook.com, Hotmail and Microsoft 365 mailboxes: sign in with Microsoft through your own Entra app registration (device-code sign-in that works inside the HA panel); receipts are read through Microsoft Graph with read-only access
- On-premises Exchange mailboxes through Exchange Web Services (NTLM or Basic)
- Outlook / Microsoft 365 calendars copied locally through the same Microsoft sign-in
- Mailbox folders show their names, and the mailbox list shows the account type and sign-in state

## 1.2.0
- Home Assistant now downloads a ready-made image instead of building Hearth on your machine
- Email receipts: connect mailboxes over IMAP; Hearth finds receipts, invoices and bills (including PDF attachments), reads totals, references and items, and matches each to a bill, bank payment, account and month. Everything waits in an approval queue — approve, change the match, or dismiss; approvals are remembered per sender and can be undone
- Regular payments tracker: set payment dates; This month checklist ticked off automatically when payments come out, or marked paid/skipped by hand; late-payment alerts; Ongoing / Cancelling / Paused / Ended (with last payment) / Not recurring; by-category view; 12-month history grid; add your own regular payments; alerts when something charges after you ended it
- Unexpected costs: flag them, see a typical month and what to put aside, suggestions for likely ones, budgets that count only (or leave out) unexpected costs
- Work expenses: To claim → Claimed → Paid back with claim references, repayment matching, CSV export for claims, reminders
- Quick notes recognise work expenses and unexpected costs; new workflow actions; the assistant can look up the tracker, unexpected costs and work expenses
- Fixed duplicate actions when a screen re-rendered

## 1.1.0
- Removed browser device recognition and browser push notifications; notifications now go to Home Assistant notify services (your phones via the HA app), ntfy and Hearth's in-app inbox
- Home Assistant add-on: sidebar panel via ingress with automatic sign-in as your HA user
- Notifications through HA notify services, HA calendar entities as a calendar source, `sensor.hearth_*` entities, workflow actions to fire HA events and call HA services
- Local AI assistant rebuilt: looks up your data with tool calling, streams answers, keeps conversations, proposes actions you confirm
- Per-task models (chat, fast, vision), context window, keep-alive and house rules settings
- Receipt scanning, smart search ("coffee over £5 in September"), describe-a-workflow, AI monthly reviews, budget suggestions, subscription review, event cost estimates
- AI categorisations are reviewable, acceptable in one tap, or undoable; AI activity log

## 1.0.0
- First release
