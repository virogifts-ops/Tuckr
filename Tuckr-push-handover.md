# Tuckr push notifications: handover

Give this file to another assistant that can deploy to Cloudflare. It is self-contained.

## What Tuckr is

A bedtime-streak web app (single `index.html`, vanilla JS, localStorage). It is hosted on GitHub Pages from the repo `virogifts-ops/Tuckr` (branch `main`). The user is on iPhone, in London (Europe/London), and uses it as a Home Screen web app.

## Goal

Reminders must arrive as real iPhone notifications when the app is fully closed. This works through Web Push with a Cloudflare Worker that runs every minute.

## Current state

- The app already subscribes to push, then syncs the user's schedule to the Worker.
- The Worker `tuckr-push` is deployed at `https://tuckr-push.virogifts.workers.dev`. The app already points at this address.
- The Worker code is in the repo at `worker/src/index.js`. It encrypts payloads with RFC 8291 (aes128gcm) and signs with VAPID. The VAPID keys are generated on first use and stored in KV.
- Config is in `worker/wrangler.toml`:
  - name `tuckr-push`
  - KV binding `TUCKR`, id `edbe40570dfe4395aff43ee3fa8c206f` (namespace `tuckr-push`)
  - cron `* * * * *`
  - `workers_dev = true`

## The problem

In the app, Settings, then "Send a test notification", shows:

> Server could not deliver (status 400)

Apple's push service is rejecting the push with HTTP 400. Nothing arrives on the phone. The subscription exists, `/vapid` works, and `/sync` works.

The encryption function matches the RFC 8291 Appendix A test vector exactly, so I don't think the encryption is the problem.

## What needs doing

1. **Get Apple's rejection reason.** The latest `worker/src/index.js` returns the push service's response body in the `/test` response as `detail`. It also returns the endpoint host. If the deployed Worker is the older version, redeploy the file from the repo. Then run:
   `POST https://tuckr-push.virogifts.workers.dev/test` with JSON `{"id":"<the id in the phone's localStorage key tukr.pid>"}`.
   Or tap "Send a test notification" in the app, which shows the reason in the toast.
2. **Fix the cause.** Likely suspects, in order:
   - VAPID `sub` claim. It is currently `mailto:push@tuckr.app`. Try a real `mailto:` address or an `https:` URL. Set it with the Worker variable `VAPID_SUBJECT`.
   - VAPID JWT shape and expiry (`aud`, `exp` of 12 hours, ES256 raw r||s signature).
   - Request headers. Currently `Content-Encoding: aes128gcm`, `TTL: 3600`, `Urgency: high`, `Content-Type: application/octet-stream`. Try dropping `Urgency` or changing `TTL`.
   - A subscription made with a different VAPID key than the one the Worker now signs with. If so, the user must turn "Reminders when closed" off and on in the app.
3. **Check the Worker has both** the KV binding `TUCKR` and the cron trigger `* * * * *`. The cron is what sends scheduled reminders.
4. **Deploy.** Run `npx wrangler deploy` from the `worker/` folder, or use the Cloudflare dashboard (Workers & Pages, `tuckr-push`, Edit code).
5. **Test on the phone.**
   - Open Tuckr from the Home Screen icon (iOS only supports push for Home Screen web apps).
   - In Settings, turn "Reminders when closed" off and on, and allow notifications.
   - Tap "Send a test notification". It should arrive within seconds.
6. **Check scheduled reminders** (this is the real goal). They are sent by the every-minute cron.
   - The wind-down reminder fires at bedtime minus the wind-down minutes. With a bedtime of 23:00 and 30 minutes of wind-down, that is 22:30.
   - The shower reminder fires at the chosen shower time.

## Files in the repo

- `worker/src/index.js`: the Worker (HTTP routes `/vapid`, `/sync`, `/test`, `/unsubscribe`, plus the `scheduled` handler)
- `worker/wrangler.toml`: the Worker config
- `.github/workflows/deploy-worker.yml`: optional GitHub Actions deploy. It needs the repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, which are not set. Its only run failed for that reason.
- `index.html`: the app. Search for `pushEnable`, `pushSync`, `pushTest` and `PUSH_API`.
- `sw.js`: the service worker (push and notification click handlers)

## Security

Never paste API tokens into a chat. Put them straight into GitHub secrets or Cloudflare.
