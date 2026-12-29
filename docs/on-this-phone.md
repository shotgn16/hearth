# Hearth on your phone, with no server

[← Documentation](../README.md#documentation)

The Hearth app for Android, iPhone and iPad can run all of Hearth by itself. Your data is stored on the phone, encrypted, and everything works with no server and no internet. Or it can connect to a Hearth server, where the data stays on the server. You choose, and can switch between them.

(On a computer, **Just me, on this computer** in the [desktop app](install/README.md) does the same.)

| | On this phone | Connected to a server |
|---|---|---|
| Where the data is | On the phone | On the server |
| Works with no connection | Yes | Only [Ask offline](phone-ai.md#away-from-home-or-with-no-signal) |
| Shared with your household | No, one phone only | Yes |
| Bank sync, Outlook, price checks | While Hearth is open | Day and night |

## Setting it up

1. [Install the app](install/phones-and-tablets.md) and tap **Use Hearth on this phone**.
2. Choose how to begin:
   - **Start fresh**
   - **Copy from my Hearth server**: brings everything across, including history, budgets, receipts and bank connections
   - **Restore a backup**: a `.hearth` file from Hearth 1.8 or newer
3. Choose a password (10 characters or more). **It can't be reset**, so keep it somewhere safe.
4. Make a backup: **Settings → Your data**.

Then switch on fingerprint or face unlock in **Settings → This phone**.

### Copying from a server

The server needs Hearth 1.8 or newer. Be on your home Wi-Fi, enter the server's address (e.g. `192.168.1.20:8484`), and sign in as an admin. For Home Assistant, first set a port on the add-on's **Configuration → Network** page. The copy itself is encrypted for your phone alone, but your sign-in crosses your network as it does when you connect normally, so only do this on a network you trust.

It's a one-time copy. The server isn't changed, and **the two don't stay in step afterwards**. Home Assistant and ntfy notifications aren't brought across, so you don't get everything twice. If you stop using one of them, disconnect its bank feed.

## How it's protected

- Everything, receipts included, is encrypted with AES-256-GCM before it's written to the phone. The key is random and unique to your phone.
- That key is itself locked with your password (stretched with scrypt, which makes guessing slow). With fingerprint, face or screen-lock unlocking, a second copy is locked by the phone's secure hardware.
- Hearth locks itself 5 minutes after you leave it (you can change this), and the key is wiped from memory.
- The data is left out of Google and iCloud backups.
- Saved logins, such as your bank feed, are encrypted a second time inside.

What encryption can't do: protect you if someone knows your password or phone PIN, or if the phone itself has been hacked.

## If you lose the phone, or forget the password

**The phone has the only copy.** Nobody can recover it for you. Save a backup somewhere else regularly (**Settings → Your data**). Hearth reminds you once a month. To start again, install the app on a new phone and choose **Restore a backup**.

Uninstalling the app deletes the data. Make a backup first.

## What's different on a phone

- **AI** uses a [model on the phone](phone-ai.md). You can also add an Ollama address for when you're at home.
- **Mailboxes:** Outlook.com and Microsoft 365 work. Other mailboxes (IMAP) and your own Exchange server need a Hearth server.
- **Background jobs** (bank sync, email, price checks, alerts) run while Hearth is open, and catch up when you open it.
- **Notifications** appear on Hearth's bell. It can't alert you while it's closed.

Next: [AI on your phone](phone-ai.md)
