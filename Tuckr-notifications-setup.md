# Tuckr notifications: setup steps

The app and the push server code are finished. The server (a Cloudflare Worker named `tuckr-push`) just needs deploying. Do the steps in order.

## Part 1: Cloudflare token

1. Open https://dash.cloudflare.com/profile/api-tokens
2. Tap **Create Token**, then **Use template** next to **Edit Cloudflare Workers**.
3. Under Account Resources, pick your account.
4. Tap **Continue to summary**, then **Create Token**.
5. Copy the token now. It is only shown once.

## Part 2: Account ID

1. Open https://dash.cloudflare.com/?to=/:account/workers-and-pages
2. Copy the **Account ID** shown on the right.

## Part 3: Add both to GitHub

1. Open https://github.com/virogifts-ops/Tuckr/settings/secrets/actions
2. Tap **New repository secret**.
   - Name: `CLOUDFLARE_API_TOKEN`
   - Secret: the token from Part 1
3. Tap **New repository secret** again.
   - Name: `CLOUDFLARE_ACCOUNT_ID`
   - Secret: the Account ID from Part 2

Do not paste the token into chat.

## Part 4: Deploy

1. Open https://github.com/virogifts-ops/Tuckr/actions/workflows/deploy-worker.yml
2. Tap **Run workflow**, then the green **Run workflow** button.
3. Wait about a minute for a green tick.
4. Your server address will be `https://tuckr-push.<your-name>.workers.dev`. Find it in Cloudflare under Workers & Pages, then `tuckr-push`.

## Part 5: Turn it on in the app

1. On iPhone, open Tuckr in Safari, then Share, then **Add to Home Screen**. Open it from the Home Screen icon. iOS only sends closed-app notifications to Home Screen apps.
2. Go to Settings, then **Reminder server address**, and paste the address from Part 4.
3. Switch on **Reminders when closed** and allow notifications.
4. Tap **Send a test notification**. It should arrive within a few seconds.

## If something goes wrong

- The deploy fails with "CLOUDFLARE_API_TOKEN": a secret is missing or misspelled in Part 3.
- The test notification doesn't arrive: check that you opened the app from the Home Screen icon, and that notifications are allowed in iOS Settings, then Notifications, then Tuckr.
- Stuck: tell me which step and what you see on screen.
